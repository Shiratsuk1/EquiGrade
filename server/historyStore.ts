import { mkdir, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import type {
  AnswerSourceContext,
  GradingArtifact,
  GradingHistoryRecord,
  GradingResult,
  GradingTemplateDetail,
  GradingTemplateSummary,
  HumanReviewRecord,
  Rubric,
  SavedAsset,
  SiteSubmissionRecord,
  TemplateImageStorageKind
} from "../shared/types.js";
import { isPlaceholderMaterialText } from "../shared/rubricTitle.js";
import { LOW_CONFIDENCE_THRESHOLD } from "../shared/reviewSignals.js";
import { atomicWriteFile, JsonFileCache, readFileWithRetry, statWithRetry } from "./jsonFileCache.js";
import { demoQuestion, demoReference, demoRubric } from "./demoData.js";
import { pipelineFixtureQuestion, pipelineFixtureReference, pipelineFixtureRubric } from "./pipelineFixtureData.js";
import { deleteGradingArtifacts, saveGradingArtifacts, type GradingArtifactSource } from "./gradingArtifactStore.js";
import { flushPersistedLogs, getOperationModelCalls, logEvent, releaseOperationModelCalls } from "./systemLog.js";

interface StoredAsset extends SavedAsset {
  diskName: string;
  sha256?: string;
}

interface StoredHistoryRecord extends Omit<GradingHistoryRecord, "answerImage" | "modelCallCount" | "modelCalls"> {
  answerImage: StoredAsset;
  modelCalls?: GradingHistoryRecord["modelCalls"];
}

interface StoredTemplate {
  id: string;
  title: string;
  totalScore: number;
  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
  questionText: string;
  referenceText: string;
  rubric: Rubric;
  questionImages: StoredAsset[];
  referenceImages: StoredAsset[];
  imageStorageKind?: TemplateImageStorageKind;
  records: StoredHistoryRecord[];
  /** 按模板拆分的批改记录分片文件相对路径（如 "history-records/<templateId>.json"）。 */
  recordsShardFile?: string;
  /** 分片最近一次落盘时的有效批改数量缓存，用于 listTemplates() 免解析大体积分片快速响应。 */
  cachedGradingCount?: number;
  cachedRecordCount?: number;
  cachedShardSize?: string;
  cachedShardMtimeNs?: string;
}

interface StoredTemplateRecordsShard {
  version: 1;
  templateId: string;
  records: StoredHistoryRecord[];
}

interface HistoryDatabase {
  templates: StoredTemplate[];
}

export interface HistoryShardHealthItem {
  templateId: string;
  templateTitle: string;
  shardPath: string;
  error: string;
  hasValidBackup: boolean;
  backupRecordCount: number;
}

export interface HistoryStorageHealthReport {
  indexHealthy: boolean;
  totalTemplates: number;
  inlineTemplatesPendingMigration: number;
  degradedShards: HistoryShardHealthItem[];
}

export interface ShardRecoveryResult {
  templateId: string;
  status: "healthy" | "recovered_from_backup" | "quarantined_reset";
  restoredRecordCount: number;
  quarantinedPath?: string;
}

export interface MonolithicMigrationResult {
  migratedTemplates: number;
  migratedRecords: number;
  backupPath?: string;
  indexBytesBefore: number;
  indexBytesAfter: number;
}

const dataDirectory = process.env.APP_DATA_DIR
  ? path.resolve(process.env.APP_DATA_DIR)
  : path.resolve(".data");
const assetsDirectory = path.join(dataDirectory, "history-assets");
const recordsShardDirectory = path.join(dataDirectory, "history-records");
const backupsDirectory = path.join(dataDirectory, "history-backups");
const shardBackupsDirectory = path.join(backupsDirectory, "shards");
const quarantineDirectory = path.join(dataDirectory, "history-quarantine");
const databasePath = path.join(dataDirectory, "history.json");
const indexBackupPath = path.join(backupsDirectory, "history.index.bak.json");
/** 内置测试夹具模板在小样本时保持内联，超过上限或普通业务模板一律按模板分片持久化。 */
const BUILTIN_INLINE_RECORDS_LIMIT = 8;
let mutationQueue: Promise<unknown> = Promise.resolve();

export const PIPELINE_FIXTURE_TEMPLATE_ID = "00000000-0000-4000-8000-000000000001";

type LegacyRubric = Omit<Rubric, "questionType"> & { questionType?: Rubric["questionType"] };

/** 在历史存储读取边界补齐新增题型字段，避免业务层反复处理旧数据。 */
export function migrateLegacyRubric(rubric: LegacyRubric): Rubric {
  return { ...rubric, questionType: rubric.questionType ?? "large" };
}

function migrateStoredRecord(record: StoredHistoryRecord): StoredHistoryRecord {
  return {
    ...record,
    rubricSnapshot: record.rubricSnapshot
      ? migrateLegacyRubric(record.rubricSnapshot as LegacyRubric)
      : record.rubricSnapshot
  };
}

export function migrateHistoryDatabase(database: HistoryDatabase): HistoryDatabase {
  return {
    ...database,
    templates: database.templates.map((template) => ({
      ...template,
      rubric: migrateLegacyRubric(template.rubric as LegacyRubric),
      records: (template.records ?? []).map(migrateStoredRecord)
    }))
  };
}

export function normalizeUploadedFileName(value: string): string {
  const bytes = Array.from(value, (character) => character.charCodeAt(0));
  if (!bytes.some((byte) => byte >= 0x80) || bytes.some((byte) => byte > 0xff)) return value;
  const decoded = Buffer.from(bytes).toString("utf8");
  return decoded.includes("\uFFFD") ? value : decoded;
}

export function countCurrentGradingResults(results: Array<Pick<GradingResult, "id" | "previousResultId">>): number {
  const supersededIds = new Set(results.flatMap((result) => result.previousResultId ? [result.previousResultId] : []));
  return results.filter((result) => !supersededIds.has(result.id)).length;
}

export function matchesStoredRecordId(record: { id: string; result: Pick<GradingResult, "id"> }, ids: ReadonlySet<string>): boolean {
  return ids.has(record.id) || ids.has(record.result.id);
}

export function shouldDeleteAnswerAsset(diskName: string, remainingRecords: Array<{ answerImage: Pick<StoredAsset, "diskName"> }>): boolean {
  return !remainingRecords.some((record) => record.answerImage.diskName === diskName);
}

export function normalizeLegacyReviewState(result: GradingResult): GradingResult {
  const staleReasons = new Set<string>();
  let changed = false;
  const subquestions = result.subquestions.map((subquestion) => {
    const decisions = subquestion.decisions.map((decision) => {
      const isClearDecision = decision.status === "satisfied"
        || decision.status === "not_satisfied"
        || decision.status === "not_present"
        || decision.status === "not_required";
      if (!isClearDecision || decision.decisionSource === "synthetic_missing" || !decision.requiresReview) return decision;
      if (decision.reviewReason) staleReasons.add(decision.reviewReason);
      changed = true;
      return { ...decision, requiresReview: false, reviewReason: undefined };
    });
    return {
      ...subquestion,
      decisions,
      processAuditSummary: subquestion.processAuditSummary
        ? { ...subquestion.processAuditSummary, reviewRequired: decisions.filter((decision) => decision.requiresReview).length }
        : subquestion.processAuditSummary
    };
  });
  if (!changed) return result;

  const retainedDecisionReasons = new Set(subquestions.flatMap((subquestion) => subquestion.decisions
    .filter((decision) => decision.requiresReview && decision.reviewReason)
    .map((decision) => decision.reviewReason as string)));
  const reviewReasons = result.reviewReasons.filter((reason) => !staleReasons.has(reason) || retainedDecisionReasons.has(reason));
  const teacherCommentary = result.teacherCommentary
    ? {
        ...result.teacherCommentary,
        reviewItems: result.teacherCommentary.reviewItems.filter((reason) => !staleReasons.has(reason) || retainedDecisionReasons.has(reason))
      }
    : result.teacherCommentary;
  return {
    ...result,
    status: reviewReasons.length ? "needs_review" : "completed",
    reviewReasons,
    subquestions,
    teacherCommentary
  };
}

function safeTemplateStem(templateId: string): string {
  return /^[a-zA-Z0-9._-]+$/.test(templateId) && templateId !== "." && templateId !== ".." && !templateId.includes("..")
    ? templateId
    : createHash("sha256").update(templateId).digest("hex");
}

function defaultRecordsShardRelPath(templateId: string): string {
  return `history-records/${safeTemplateStem(templateId)}.json`;
}

function shardBackupPath(templateId: string): string {
  return path.join(shardBackupsDirectory, `${safeTemplateStem(templateId)}.bak.json`);
}

function resolveRecordsShardPath(templateId: string, shardRelPath?: string): string {
  const resolvedRoot = path.resolve(recordsShardDirectory);
  if (shardRelPath?.trim()) {
    const candidate = path.resolve(dataDirectory, shardRelPath.trim());
    const rel = path.relative(resolvedRoot, candidate);
    if (
      rel
      && !rel.startsWith("..")
      && !path.isAbsolute(rel)
      && !rel.includes(path.sep)
      && !rel.includes("/")
      && path.extname(candidate).toLowerCase() === ".json"
    ) {
      return candidate;
    }
  }
  return path.resolve(dataDirectory, defaultRecordsShardRelPath(templateId));
}

function shouldStoreRecordsInShard(template: Pick<StoredTemplate, "builtIn" | "records">): boolean {
  if (!template.builtIn) return true;
  return template.records.length > BUILTIN_INLINE_RECORDS_LIMIT;
}

function decodeRecordsShard(templateId: string, text: string): StoredTemplateRecordsShard {
  const parsed = JSON.parse(text) as StoredTemplateRecordsShard | StoredHistoryRecord[];
  const rawRecords = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.records)
      ? parsed.records
      : [];
  return {
    version: 1,
    templateId,
    records: rawRecords.map(migrateStoredRecord)
  };
}

const indexCache = new JsonFileCache<HistoryDatabase>(
  databasePath,
  () => ({ templates: [] }),
  (text) => migrateHistoryDatabase(JSON.parse(text) as HistoryDatabase),
  { backupFilePath: indexBackupPath, fsync: false }
);

const SHARD_CACHE_LRU_LIMIT = 16;
const SHARD_ASYNC_BACKUP_MIN_INTERVAL_MS = 1_000;
const shardCaches = new Map<string, { filePath: string; cache: JsonFileCache<StoredTemplateRecordsShard> }>();
const recordTemplateIndex = new Map<string, string>();
const indexedRecordKeysByTemplate = new Map<string, Set<string>>();
let assembledSnapshotCache: { value: HistoryDatabase; revision: string; hasDegradedShard: boolean } | undefined;
let indexRecoveryInFlight: Promise<{ value: HistoryDatabase; revision: string }> | null = null;

function updateRecordTemplateIndex(templateId: string, records: ReadonlyArray<StoredHistoryRecord>): void {
  const previousKeys = indexedRecordKeysByTemplate.get(templateId);
  if (previousKeys) {
    for (const key of previousKeys) {
      if (recordTemplateIndex.get(key) === templateId) {
        recordTemplateIndex.delete(key);
      }
    }
  }
  const nextKeys = new Set<string>();
  for (const record of records) {
    nextKeys.add(record.id);
    recordTemplateIndex.set(record.id, templateId);
    if (record.result?.id) {
      nextKeys.add(record.result.id);
      recordTemplateIndex.set(record.result.id, templateId);
    }
  }
  indexedRecordKeysByTemplate.set(templateId, nextKeys);
}

function clearRecordTemplateIndex(templateId: string): void {
  const previousKeys = indexedRecordKeysByTemplate.get(templateId);
  if (previousKeys) {
    for (const key of previousKeys) {
      if (recordTemplateIndex.get(key) === templateId) {
        recordTemplateIndex.delete(key);
      }
    }
    indexedRecordKeysByTemplate.delete(templateId);
  }
}

async function readIndexSnapshot(): Promise<{ value: HistoryDatabase; revision: string }> {
  try {
    return await indexCache.read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw error;
    }
    const backup = await indexCache.readBackup();
    if (!backup) {
      throw error;
    }
    if (!indexRecoveryInFlight) {
      indexRecoveryInFlight = (async () => {
        const rawCorrupted = await readFileWithRetry(databasePath).catch(() => "");
        const quarantinedPath = path.join(
          quarantineDirectory,
          `history.${Date.now()}-${crypto.randomUUID().slice(0, 8)}.corrupt.json`
        );
        await atomicWriteFile(quarantinedPath, rawCorrupted, { fsync: true }).catch(() => undefined);
        await indexCache.write(backup);
        assembledSnapshotCache = undefined;
        logEvent(
          "system",
          "storage",
          "index_recovered_from_backup",
          "顶层历史索引 history.json 损坏，已隔离坏文件并从自动备份无损恢复",
          {
            quarantinedPath,
            templateCount: backup.templates.length,
            error: error instanceof Error ? error.message : String(error)
          },
          "warning"
        );
        return await indexCache.read();
      })().finally(() => {
        indexRecoveryInFlight = null;
      });
    }
    return await indexRecoveryInFlight;
  }
}

function getShardCache(templateId: string, shardRelPath?: string): JsonFileCache<StoredTemplateRecordsShard> {
  const filePath = resolveRecordsShardPath(templateId, shardRelPath);
  const existing = shardCaches.get(templateId);
  if (existing && existing.filePath === filePath) {
    // Refresh LRU order so recently accessed templates remain warm.
    shardCaches.delete(templateId);
    shardCaches.set(templateId, existing);
    return existing.cache;
  }
  if (existing) {
    existing.cache.close();
    shardCaches.delete(templateId);
  }
  while (shardCaches.size >= SHARD_CACHE_LRU_LIMIT) {
    const oldestKey = shardCaches.keys().next().value;
    if (!oldestKey) break;
    const evicted = shardCaches.get(oldestKey);
    evicted?.cache.close();
    shardCaches.delete(oldestKey);
  }
  const cache = new JsonFileCache<StoredTemplateRecordsShard>(
    filePath,
    () => ({ version: 1, templateId, records: [] }),
    (text) => decodeRecordsShard(templateId, text),
    {
      compact: true,
      backupFilePath: shardBackupPath(templateId),
      fsync: false,
      asyncBackup: true,
      backupMinIntervalMs: SHARD_ASYNC_BACKUP_MIN_INTERVAL_MS
    }
  );
  shardCaches.set(templateId, { filePath, cache });
  return cache;
}

async function closeAndDiscardShardCache(templateId: string): Promise<void> {
  const existing = shardCaches.get(templateId);
  if (!existing) return;
  shardCaches.delete(templateId);
  existing.cache.close({ discardPendingBackup: true });
  await existing.cache.flushBackup();
}

/** Flush all pending async shard mirror backups to disk (useful for clean shutdown & tests). */
export async function flushHistoryShardBackups(): Promise<void> {
  await Promise.all([...shardCaches.values()].map(({ cache }) => cache.flushBackup()));
}

/** Diagnostic helper for unit tests to verify shard cache LRU eviction bounds. */
export function getShardCacheSizeForTests(): number {
  return shardCaches.size;
}

async function hydrateTemplateRecords(
  diskTemplate: StoredTemplate,
  allowDegradedShardRead: boolean
): Promise<{ template: StoredTemplate; shardRevision?: string; degraded: boolean }> {
  // 双向兼容：若顶层 history.json 含有旧版未迁移或外部直接写入的非空内联 records，直接读取内联记录；
  // 若同时存在历史分片，合并去重以防止异常双写场景下静默丢弃分片记录；
  // 否则按模板分片缓存读取 history-records/<templateId>.json，未变更分片直接复用内存缓存免重复 JSON.parse。
  if (diskTemplate.records.length > 0) {
    if (diskTemplate.recordsShardFile) {
      try {
        const shardSnap = await getShardCache(diskTemplate.id, diskTemplate.recordsShardFile).read();
        if (shardSnap.value.records.length > 0) {
          const seenIds = new Set(diskTemplate.records.map((item) => item.id));
          const merged = [
            ...diskTemplate.records,
            ...shardSnap.value.records.filter((item) => !seenIds.has(item.id))
          ];
          updateRecordTemplateIndex(diskTemplate.id, merged);
          return {
            template: { ...diskTemplate, records: merged },
            shardRevision: shardSnap.revision,
            degraded: false
          };
        }
      } catch {
        // Inline records are authoritative when shard is missing/unreadable during legacy fallback.
      }
    }
    updateRecordTemplateIndex(diskTemplate.id, diskTemplate.records);
    return { template: diskTemplate, degraded: false };
  }
  if (!diskTemplate.recordsShardFile) {
    updateRecordTemplateIndex(diskTemplate.id, diskTemplate.records);
    return { template: diskTemplate, degraded: false };
  }
  try {
    const shardSnap = await getShardCache(diskTemplate.id, diskTemplate.recordsShardFile).read();
    updateRecordTemplateIndex(diskTemplate.id, shardSnap.value.records);
    return {
      template: {
        ...diskTemplate,
        records: shardSnap.value.records
      },
      shardRevision: shardSnap.revision,
      degraded: false
    };
  } catch (error) {
    if (!allowDegradedShardRead) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`模板 ${diskTemplate.id} 的历史记录分片读取失败，已中止写入以防覆盖历史数据：${reason}`);
    }
    logEvent(
      "system",
      "storage",
      "shard_read_degraded",
      `模板 ${diskTemplate.id} 分片文件读取异常，已实施单点故障隔离与安全降级`,
      { error: error instanceof Error ? error.message : String(error) },
      "error"
    );
    return {
      template: {
        ...diskTemplate,
        records: []
      },
      shardRevision: "corrupted",
      degraded: true
    };
  }
}

async function readTemplateById(
  templateId: string,
  options: { allowDegradedShardRead: boolean }
): Promise<{
  indexTemplates: StoredTemplate[];
  template: StoredTemplate | null;
  revision: string;
}> {
  const indexSnap = await readIndexSnapshot();
  const diskTemplate = indexSnap.value.templates.find((item) => item.id === templateId);
  if (!diskTemplate) {
    return {
      indexTemplates: indexSnap.value.templates,
      template: null,
      revision: indexSnap.revision
    };
  }
  const hydrated = await hydrateTemplateRecords(diskTemplate, options.allowDegradedShardRead);
  const revision = hydrated.shardRevision !== undefined
    ? `${indexSnap.revision}|shard:${diskTemplate.id}:${hydrated.shardRevision}`
    : indexSnap.revision;
  return {
    indexTemplates: indexSnap.value.templates,
    template: hydrated.template,
    revision
  };
}

/**
 * O(1) indexed lookup for locating the template owning `recordId`.
 * Falls back to per-template scan if the index is cold or the file changed externally,
 * while isolating unrelated corrupted shards from healthy templates.
 */
async function locateRecordTemplate(
  recordId: string,
  options: { allowDegradedShardRead: boolean }
): Promise<{
  indexTemplates: StoredTemplate[];
  template: StoredTemplate;
  recordIndex: number;
} | null> {
  const indexSnap = await readIndexSnapshot();
  const hintedTemplateId = recordTemplateIndex.get(recordId);
  let checkedHintId: string | undefined;

  if (hintedTemplateId) {
    const hintedDisk = indexSnap.value.templates.find((item) => item.id === hintedTemplateId);
    if (hintedDisk) {
      checkedHintId = hintedDisk.id;
      const hydrated = await hydrateTemplateRecords(hintedDisk, options.allowDegradedShardRead);
      const idx = hydrated.template.records.findIndex((item) => item.id === recordId || item.result.id === recordId);
      if (idx >= 0) {
        return {
          indexTemplates: indexSnap.value.templates,
          template: hydrated.template,
          recordIndex: idx
        };
      }
    }
  }

  let firstShardError: Error | undefined;
  for (const diskTemplate of indexSnap.value.templates) {
    if (diskTemplate.id === checkedHintId) continue;
    try {
      const hydrated = await hydrateTemplateRecords(diskTemplate, false);
      const idx = hydrated.template.records.findIndex((item) => item.id === recordId || item.result.id === recordId);
      if (idx >= 0) {
        return {
          indexTemplates: indexSnap.value.templates,
          template: hydrated.template,
          recordIndex: idx
        };
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (!firstShardError) firstShardError = err;
      if (options.allowDegradedShardRead) {
        logEvent(
          "system",
          "storage",
          "shard_read_degraded",
          `模板 ${diskTemplate.id} 分片文件读取异常，已实施单点故障隔离与安全降级`,
          { error: err.message },
          "error"
        );
      }
    }
  }

  if (!options.allowDegradedShardRead && firstShardError) {
    throw firstShardError;
  }
  return null;
}

async function readDatabaseSnapshot(options?: {
  allowDegradedShardRead?: boolean;
}): Promise<{ value: HistoryDatabase; revision: string }> {
  const allowDegradedShardRead = options?.allowDegradedShardRead ?? true;
  const indexSnap = await readIndexSnapshot();
  const shardRevisions: string[] = [];
  const hydratedTemplates: StoredTemplate[] = [];
  let hasDegradedShard = false;

  for (const diskTemplate of indexSnap.value.templates) {
    const hydrated = await hydrateTemplateRecords(diskTemplate, allowDegradedShardRead);
    hydratedTemplates.push(hydrated.template);
    if (hydrated.shardRevision !== undefined) {
      shardRevisions.push(`shard:${diskTemplate.id}:${hydrated.shardRevision}`);
    }
    if (hydrated.degraded) hasDegradedShard = true;
  }

  const revision = shardRevisions.length > 0
    ? `${indexSnap.revision}|${shardRevisions.join("|")}`
    : indexSnap.revision;

  if (
    assembledSnapshotCache?.revision === revision
    && (allowDegradedShardRead || !assembledSnapshotCache.hasDegradedShard)
  ) {
    return assembledSnapshotCache;
  }
  const snapshot = { value: { templates: hydratedTemplates }, revision, hasDegradedShard };
  assembledSnapshotCache = snapshot;
  return snapshot;
}

async function readDatabase(options?: { allowDegradedShardRead?: boolean }): Promise<HistoryDatabase> {
  return (await readDatabaseSnapshot(options)).value;
}

/**
 * 增量持久化模板索引与变更分片：
 * 1. 仅对 dirtyShardTemplateIds 中实际修改了记录的模板（以及顶层残留未迁移内联记录的旧模板）原子写入其独立分片文件；
 * 2. 其余未触碰模板的分片文件零序列化、零写盘；
 * 3. 当传入 hydratedTemplateIds 时，未加载分片的模板保持其在 history.json 上的原有元数据与分片指向，绝不覆写或误删其分片；
 * 4. 顶层 history.json 仅保存数 KB 的模板元数据、分片指针与校验计数缓存。
 */
async function persistDatabaseChanges(
  templates: StoredTemplate[],
  dirtyShardTemplateIds: ReadonlySet<string>,
  hydratedTemplateIds?: ReadonlySet<string>
): Promise<void> {
  const rawIndex = (await readIndexSnapshot()).value;
  const inlineOnDiskIds = new Set(
    rawIndex.templates
      .filter((tpl) => tpl.records.length > 0)
      .map((tpl) => tpl.id)
  );

  const diskTemplates: StoredTemplate[] = [];
  const staleShardPathsToRemove: Array<{ templateId: string; filePath: string }> = [];

  for (const template of templates) {
    const hasInlineToMigrate = inlineOnDiskIds.has(template.id) && shouldStoreRecordsInShard(template);
    if (hydratedTemplateIds && !hydratedTemplateIds.has(template.id) && !hasInlineToMigrate) {
      diskTemplates.push(template);
      continue;
    }
    if (shouldStoreRecordsInShard(template)) {
      const shardRelPath = template.recordsShardFile || defaultRecordsShardRelPath(template.id);
      const shardPath = resolveRecordsShardPath(template.id, shardRelPath);
      const needsShardWrite = dirtyShardTemplateIds.has(template.id)
        || inlineOnDiskIds.has(template.id)
        || !template.recordsShardFile;
      if (needsShardWrite) {
        await getShardCache(template.id, shardRelPath).write({
          version: 1,
          templateId: template.id,
          records: template.records
        });
      }
      updateRecordTemplateIndex(template.id, template.records);
      const shardStats = await statWithRetry(shardPath).catch(() => undefined);
      diskTemplates.push({
        ...template,
        records: [],
        recordsShardFile: shardRelPath,
        cachedGradingCount: countCurrentGradingResults(template.records.map((record) => record.result)),
        cachedRecordCount: template.records.length,
        ...(shardStats ? {
          cachedShardSize: String(shardStats.size),
          cachedShardMtimeNs: String(shardStats.mtimeNs)
        } : {})
      });
    } else {
      if (template.recordsShardFile) {
        staleShardPathsToRemove.push({
          templateId: template.id,
          filePath: resolveRecordsShardPath(template.id, template.recordsShardFile)
        });
      }
      updateRecordTemplateIndex(template.id, template.records);
      const {
        recordsShardFile: _removedShard,
        cachedGradingCount: _removedGradingCount,
        cachedRecordCount: _removedRecordCount,
        cachedShardSize: _removedShardSize,
        cachedShardMtimeNs: _removedShardMtimeNs,
        ...inlineTemplate
      } = template;
      diskTemplates.push(inlineTemplate);
    }
  }

  await indexCache.write({ templates: diskTemplates });
  assembledSnapshotCache = undefined;

  for (const stale of staleShardPathsToRemove) {
    await closeAndDiscardShardCache(stale.templateId);
    await rm(stale.filePath, { force: true }).catch(() => undefined);
    await rm(shardBackupPath(stale.templateId), { force: true }).catch(() => undefined);
  }
}

export async function getHistoryRevision(): Promise<string> {
  const indexSnap = await readIndexSnapshot();
  const shardRevisions: string[] = [];
  for (const template of indexSnap.value.templates) {
    if (template.records.length === 0 && template.recordsShardFile) {
      const shardRev = await getShardCache(template.id, template.recordsShardFile).revision();
      shardRevisions.push(`shard:${template.id}:${shardRev}`);
    }
  }
  return shardRevisions.length > 0
    ? `${indexSnap.revision}|${shardRevisions.join("|")}`
    : indexSnap.revision;
}

/** 扫描顶层索引与所有模板分片的磁盘完整性，返回坏分片及可用自动备份清单。 */
export async function inspectHistoryStorageHealth(): Promise<HistoryStorageHealthReport> {
  const indexSnap = await readIndexSnapshot();
  const degradedShards: HistoryShardHealthItem[] = [];
  let inlineTemplatesPendingMigration = 0;

  for (const diskTemplate of indexSnap.value.templates) {
    if (diskTemplate.records.length > 0 && shouldStoreRecordsInShard(diskTemplate)) {
      inlineTemplatesPendingMigration += 1;
    }
    if (diskTemplate.records.length === 0 && diskTemplate.recordsShardFile) {
      const shardCache = getShardCache(diskTemplate.id, diskTemplate.recordsShardFile);
      try {
        await shardCache.read();
      } catch (error) {
        const backup = await shardCache.readBackup();
        degradedShards.push({
          templateId: diskTemplate.id,
          templateTitle: diskTemplate.title,
          shardPath: resolveRecordsShardPath(diskTemplate.id, diskTemplate.recordsShardFile),
          error: error instanceof Error ? error.message : String(error),
          hasValidBackup: Boolean(backup),
          backupRecordCount: backup?.records.length ?? 0
        });
      }
    }
  }

  return {
    indexHealthy: true,
    totalTemplates: indexSnap.value.templates.length,
    inlineTemplatesPendingMigration,
    degradedShards
  };
}

/**
 * 对损坏分片执行「取证隔离 + 自动备份恢复」闭环：
 * 1. 先将坏分片原样保存至 history-quarantine/ 保留取证，绝不直接销毁；
 * 2. 若 history-backups/shards/ 中存在可解析的自动备份，则原子回写恢复并重建内存索引；
 * 3. 若无有效备份，仅当显式传入 allowEmptyFallback=true 时初始化空分片以解锁写入，否则报错中止。
 */
export async function quarantineAndRecoverCorruptedShard(
  templateId: string,
  options?: { allowEmptyFallback?: boolean }
): Promise<ShardRecoveryResult> {
  return mutate(async () => {
    const indexSnap = await readIndexSnapshot();
    const diskTemplate = indexSnap.value.templates.find((item) => item.id === templateId);
    if (!diskTemplate) {
      throw new Error(`找不到模板 ${templateId}，无法执行分片恢复`);
    }
    if (!diskTemplate.recordsShardFile) {
      return {
        templateId,
        status: "healthy",
        restoredRecordCount: diskTemplate.records.length
      };
    }

    const shardPath = resolveRecordsShardPath(diskTemplate.id, diskTemplate.recordsShardFile);
    const shardCache = getShardCache(diskTemplate.id, diskTemplate.recordsShardFile);
    try {
      const healthySnap = await shardCache.read();
      return {
        templateId,
        status: "healthy",
        restoredRecordCount: healthySnap.value.records.length
      };
    } catch {
      // Confirmed corrupted shard; proceed with forensic quarantine and backup recovery.
    }

    const rawCorrupted = await readFileWithRetry(shardPath).catch(() => "");
    const quarantinedPath = path.join(
      quarantineDirectory,
      `${safeTemplateStem(templateId)}.${Date.now()}-${crypto.randomUUID().slice(0, 8)}.corrupt.json`
    );
    await atomicWriteFile(quarantinedPath, rawCorrupted, { fsync: true });

    const backup = await shardCache.readBackup();
    if (backup) {
      await shardCache.write({
        version: 1,
        templateId: diskTemplate.id,
        records: backup.records
      });
      shardCache.invalidate();
      assembledSnapshotCache = undefined;
      updateRecordTemplateIndex(diskTemplate.id, backup.records);
      const shardStats = await statWithRetry(shardPath).catch(() => undefined);
      const nextTemplates = indexSnap.value.templates.map((item) => (
        item.id === diskTemplate.id
          ? {
              ...item,
              cachedGradingCount: countCurrentGradingResults(backup.records.map((record) => record.result)),
              cachedRecordCount: backup.records.length,
              ...(shardStats ? {
                cachedShardSize: String(shardStats.size),
                cachedShardMtimeNs: String(shardStats.mtimeNs)
              } : {})
            }
          : item
      ));
      await indexCache.write({ templates: nextTemplates });
      logEvent(
        "system",
        "storage",
        "shard_recovered_from_backup",
        `模板 ${diskTemplate.id} 坏分片已隔离并从自动备份恢复 ${backup.records.length} 条记录`,
        { templateId, quarantinedPath, restoredRecordCount: backup.records.length },
        "warning"
      );
      return {
        templateId,
        status: "recovered_from_backup",
        restoredRecordCount: backup.records.length,
        quarantinedPath
      };
    }

    if (!options?.allowEmptyFallback) {
      throw new Error(`模板 ${templateId} 的坏分片已隔离至 ${quarantinedPath}，但未找到可用自动备份，已中止空分片重置`);
    }

    await shardCache.write({
      version: 1,
      templateId: diskTemplate.id,
      records: []
    });
    shardCache.invalidate();
    assembledSnapshotCache = undefined;
    updateRecordTemplateIndex(diskTemplate.id, []);
    const shardStats = await statWithRetry(shardPath).catch(() => undefined);
    const nextTemplates = indexSnap.value.templates.map((item) => (
      item.id === diskTemplate.id
        ? {
            ...item,
            cachedGradingCount: 0,
            cachedRecordCount: 0,
            ...(shardStats ? {
              cachedShardSize: String(shardStats.size),
              cachedShardMtimeNs: String(shardStats.mtimeNs)
            } : {})
          }
        : item
    ));
    await indexCache.write({ templates: nextTemplates });
    logEvent(
      "system",
      "storage",
      "shard_quarantined_reset",
      `模板 ${diskTemplate.id} 坏分片无可用备份，已隔离坏文件并初始化空分片以恢复写入能力`,
      { templateId, quarantinedPath },
      "warning"
    );
    return {
      templateId,
      status: "quarantined_reset",
      restoredRecordCount: 0,
      quarantinedPath
    };
  });
}

/**
 * 大体积单体 history.json 安全迁移守卫：
 * 1. 先对原 history.json 落盘 pre-migration 完整备份；
 * 2. 逐模板将内联 records 原子写入独立压缩分片并回读核验记录数一致；
 * 3. 全部分片校验通过后才原子重写瘦身后的顶层 history.json。
 */
export async function migrateMonolithicHistoryToShards(): Promise<MonolithicMigrationResult> {
  return mutate(async () => {
    const indexStatBefore = await statWithRetry(databasePath).catch(() => undefined);
    const indexBytesBefore = indexStatBefore ? Number(indexStatBefore.size) : 0;
    const indexSnap = await readIndexSnapshot();
    const candidates = indexSnap.value.templates.filter(
      (tpl) => tpl.records.length > 0 && shouldStoreRecordsInShard(tpl)
    );
    if (candidates.length === 0) {
      return {
        migratedTemplates: 0,
        migratedRecords: 0,
        indexBytesBefore,
        indexBytesAfter: indexBytesBefore
      };
    }

    const rawBefore = await readFileWithRetry(databasePath);
    const backupPath = path.join(
      backupsDirectory,
      `history.pre-migration.${Date.now()}-${crypto.randomUUID().slice(0, 8)}.bak.json`
    );
    await atomicWriteFile(backupPath, rawBefore, { fsync: true });

    let migratedRecords = 0;
    const migratedTemplatesById = new Map<string, StoredTemplate>();
    const dirtyIds = new Set<string>();

    for (const tpl of candidates) {
      const hydrated = await hydrateTemplateRecords(tpl, false);
      const shardRelPath = tpl.recordsShardFile || defaultRecordsShardRelPath(tpl.id);
      const shardCache = getShardCache(tpl.id, shardRelPath);
      await shardCache.write({
        version: 1,
        templateId: tpl.id,
        records: hydrated.template.records
      });
      // Read-back verification before removing inline records from history.json.
      shardCache.invalidate();
      const verified = await shardCache.read();
      if (verified.value.records.length !== hydrated.template.records.length) {
        throw new Error(`模板 ${tpl.id} 分片迁移回读校验失败（期望 ${hydrated.template.records.length} 条，实际 ${verified.value.records.length} 条），已中止瘦身写入`);
      }
      migratedRecords += hydrated.template.records.length;
      migratedTemplatesById.set(tpl.id, { ...hydrated.template, recordsShardFile: shardRelPath });
      dirtyIds.add(tpl.id);
    }

    const nextTemplates = indexSnap.value.templates.map((tpl) => migratedTemplatesById.get(tpl.id) ?? tpl);
    await persistDatabaseChanges(nextTemplates, new Set(), new Set(dirtyIds));

    const indexStatAfter = await statWithRetry(databasePath).catch(() => undefined);
    const indexBytesAfter = indexStatAfter ? Number(indexStatAfter.size) : 0;
    logEvent(
      "system",
      "storage",
      "monolithic_history_migrated",
      `已完成单体历史账本安全分片迁移（${candidates.length} 个模板，${migratedRecords} 条记录）`,
      {
        migratedTemplates: candidates.length,
        migratedRecords,
        backupPath,
        indexBytesBefore,
        indexBytesAfter
      },
      "success"
    );

    return {
      migratedTemplates: candidates.length,
      migratedRecords,
      backupPath,
      indexBytesBefore,
      indexBytesAfter
    };
  });
}

function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(() => undefined, () => undefined);
  return result;
}

function extensionFor(file: Express.Multer.File): string {
  const fromName = path.extname(file.originalname).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  if (file.mimetype === "image/png") return ".png";
  if (file.mimetype === "image/webp") return ".webp";
  return ".jpg";
}

async function saveAsset(templateId: string, file: Express.Multer.File, prefix: string): Promise<StoredAsset> {
  const directory = path.join(assetsDirectory, templateId);
  await mkdir(directory, { recursive: true });
  const id = crypto.randomUUID();
  const diskName = `${prefix}-${id}${extensionFor(file)}`;
  await atomicWriteFile(path.join(directory, diskName), file.buffer, { fsync: false });
  return {
    id,
    fileName: normalizeUploadedFileName(file.originalname),
    mimeType: file.mimetype,
    diskName,
    url: `/api/history-assets/${templateId}/${diskName}`,
    sha256: createHash("sha256").update(file.buffer).digest("hex")
  };
}

function toSummary(template: StoredTemplate, gradingCountOverride?: number): GradingTemplateSummary {
  return {
    id: template.id,
    title: template.title,
    questionType: template.rubric.questionType,
    totalScore: template.totalScore,
    builtIn: Boolean(template.builtIn),
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
    gradingCount: gradingCountOverride ?? countCurrentGradingResults(template.records.map((record) => record.result)),
    questionImageCount: template.questionImages.length,
    referenceImageCount: template.referenceImages.length,
    imageStorageKind: template.imageStorageKind ?? (template.referenceImages.length === 0 && template.questionImages.length === 0 ? "figures_only" : "legacy_full_pages")
  };
}

export function resolveTemplateGradingText(
  template: Pick<StoredTemplate, "questionText" | "referenceText" | "rubric">
): { questionText: string; referenceText: string } {
  const rawQuestion = template.questionText.trim();
  const questionText = rawQuestion && !isPlaceholderMaterialText(rawQuestion)
    ? rawQuestion
    : (template.rubric.recognizedQuestionText?.trim() || rawQuestion);
  const rawReference = template.referenceText.trim();
  const referenceText = rawReference && !isPlaceholderMaterialText(rawReference)
    ? rawReference
    : (template.rubric.recognizedReferenceText?.trim() || rawReference);
  return { questionText, referenceText };
}

function removeInvalidUnitClaim(value: string): string {
  return value.replace(/(?:，|,)?\s*且未(?:标注|写)单位(?=[。；,，]|$)/g, "");
}

function migratePipelineFixtureResult(result: GradingResult): GradingResult {
  const subquestions = result.subquestions.map((subquestion) => {
    const score = Math.max(0, Math.min(
      subquestion.maxScore,
      subquestion.decisions.reduce((sum, decision) => sum + decision.awardedScore, 0)
    ));
    return {
      ...subquestion,
      score,
      maximumPossibleScore: score,
      finalAnswerReason: subquestion.finalAnswerReason
        ? removeInvalidUnitClaim(subquestion.finalAnswerReason)
        : subquestion.finalAnswerReason,
      deductions: [],
      auditDeductions: []
    };
  });
  const score = subquestions.reduce((sum, subquestion) => sum + subquestion.score, 0);
  const teacherCommentary = result.teacherCommentary
    ? {
        ...result.teacherCommentary,
        overallComment: removeInvalidUnitClaim(result.teacherCommentary.overallComment),
        strengths: result.teacherCommentary.strengths.map(removeInvalidUnitClaim),
        lostPoints: result.teacherCommentary.lostPoints.map((item) => ({
          ...item,
          reason: removeInvalidUnitClaim(item.reason)
        })),
        auditConcerns: result.teacherCommentary.auditConcerns.map((item) => ({
          ...item,
          reason: removeInvalidUnitClaim(item.reason)
        })),
        reviewItems: result.teacherCommentary.reviewItems.map(removeInvalidUnitClaim)
      }
    : result.teacherCommentary;
  return {
    ...result,
    score,
    maximumPossibleScore: score,
    rubricVersion: demoRubric.version,
    reviewReasons: result.reviewReasons.map(removeInvalidUnitClaim),
    subquestions,
    teacherCommentary
  };
}

export async function ensurePipelineFixtureTemplate(): Promise<GradingTemplateSummary> {
  return mutate(async () => {
    const { indexTemplates, template: existing } = await readTemplateById(PIPELINE_FIXTURE_TEMPLATE_ID, {
      allowDegradedShardRead: false
    });
    if (existing) {
      if (!existing.builtIn || existing.rubric.version >= pipelineFixtureRubric.version) return toSummary(existing);
      const updated: StoredTemplate = {
        ...existing,
        title: "网页自动改卷测试 · 竖直圆轨道",
        totalScore: pipelineFixtureRubric.totalScore,
        questionText: pipelineFixtureQuestion,
        referenceText: pipelineFixtureReference,
        rubric: JSON.parse(JSON.stringify({ ...pipelineFixtureRubric, status: "locked" })) as Rubric,
        imageStorageKind: "figures_only",
        records: [],
        updatedAt: new Date().toISOString()
      };
      const nextTemplates = indexTemplates.map((item) => item.id === existing.id ? updated : item);
      await persistDatabaseChanges(nextTemplates, new Set([existing.id]), new Set([existing.id]));
      return toSummary(updated);
    }

    const now = new Date().toISOString();
    const template: StoredTemplate = {
      id: PIPELINE_FIXTURE_TEMPLATE_ID,
      title: "网页自动改卷测试 · 竖直圆轨道",
      totalScore: pipelineFixtureRubric.totalScore,
      builtIn: true,
      createdAt: now,
      updatedAt: now,
      questionText: pipelineFixtureQuestion,
      referenceText: pipelineFixtureReference,
      rubric: JSON.parse(JSON.stringify({ ...pipelineFixtureRubric, status: "locked" })) as Rubric,
      questionImages: [],
      referenceImages: [],
      imageStorageKind: "figures_only",
      records: []
    };
    await persistDatabaseChanges([...indexTemplates, template], new Set([template.id]), new Set([template.id]));
    return toSummary(template);
  });
}

function publicAsset(asset: StoredAsset): SavedAsset {
  const { diskName: _diskName, sha256: _sha256, ...publicFields } = asset;
  return { ...publicFields, fileName: normalizeUploadedFileName(publicFields.fileName) };
}

export async function saveTemplate(input: {
  questionText: string;
  referenceText: string;
  rubric: Rubric;
  questionImages: Express.Multer.File[];
  referenceImages: Express.Multer.File[];
  imageStorageKind?: TemplateImageStorageKind;
  operationId: string;
}): Promise<GradingTemplateSummary> {
  return mutate(async () => {
    const indexSnap = await readIndexSnapshot();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    let questionImages: StoredAsset[] = [];
    let referenceImages: StoredAsset[] = [];
    try {
      questionImages = await Promise.all(input.questionImages.map((file) => saveAsset(id, file, "question")));
      referenceImages = await Promise.all(input.referenceImages.map((file) => saveAsset(id, file, "reference")));
      const resolvedText = resolveTemplateGradingText({
        questionText: input.questionText,
        referenceText: input.referenceText,
        rubric: input.rubric
      });
      const imageStorageKind: TemplateImageStorageKind =
        input.imageStorageKind ?? (referenceImages.length === 0 ? "figures_only" : "legacy_full_pages");
      const nextRubric: Rubric = structuredClone({
        ...input.rubric,
        status: "saved",
        ...(resolvedText.questionText ? { recognizedQuestionText: resolvedText.questionText } : {}),
        ...(resolvedText.referenceText ? { recognizedReferenceText: resolvedText.referenceText } : {})
      });
      const template: StoredTemplate = {
        id,
        title: nextRubric.title,
        totalScore: nextRubric.totalScore,
        builtIn: false,
        createdAt: now,
        updatedAt: now,
        questionText: resolvedText.questionText,
        referenceText: resolvedText.referenceText,
        rubric: nextRubric,
        questionImages,
        referenceImages,
        imageStorageKind,
        records: [],
        recordsShardFile: defaultRecordsShardRelPath(id)
      };
      await persistDatabaseChanges([template, ...indexSnap.value.templates], new Set([id]), new Set([id]));
      logEvent(input.operationId, "storage", "template_saved", "评分标准已保存，后续仍可修改", {
        templateId: id,
        title: template.title,
        questionImages: questionImages.length,
        referenceImages: referenceImages.length,
        imageStorageKind
      }, "success", "progress");
      return toSummary(template);
    } catch (error) {
      if (questionImages.length > 0 || referenceImages.length > 0) {
        await rm(path.join(assetsDirectory, id), { recursive: true, force: true }).catch(() => undefined);
      }
      throw error;
    }
  });
}

export async function updateTemplateMaterials(input: {
  templateId: string;
  questionText: string;
  referenceText: string;
  keepFigureIds: string[];
  newFigureImages: Express.Multer.File[];
  operationId: string;
}): Promise<GradingTemplateDetail> {
  return mutate(async () => {
    const { indexTemplates, template } = await readTemplateById(input.templateId, {
      allowDegradedShardRead: false
    });
    if (!template) throw new Error("找不到要更新材料的评分标准");
    if (template.builtIn) throw new Error("内置测试评分标准不能修改材料");

    const keepSet = new Set(input.keepFigureIds);
    const keptFigures = template.questionImages.filter((img) => keepSet.has(img.id));
    const removedAssets = [
      ...template.questionImages.filter((img) => !keepSet.has(img.id)),
      ...template.referenceImages
    ];
    let savedNewFigures: StoredAsset[] = [];
    try {
      savedNewFigures = await Promise.all(
        input.newFigureImages.map((file) => saveAsset(template.id, file, "question"))
      );
      const nextQuestionImages = [...keptFigures, ...savedNewFigures];
      const nextQuestionText = input.questionText.trim();
      const nextReferenceText = input.referenceText.trim();
      const nextRubric: Rubric = structuredClone({
        ...template.rubric,
        ...(nextQuestionText ? { recognizedQuestionText: nextQuestionText } : {}),
        ...(nextReferenceText ? { recognizedReferenceText: nextReferenceText } : {})
      });
      const updatedTemplate: StoredTemplate = {
        ...template,
        questionText: nextQuestionText,
        referenceText: nextReferenceText,
        rubric: nextRubric,
        questionImages: nextQuestionImages,
        referenceImages: [],
        imageStorageKind: "figures_only",
        updatedAt: new Date().toISOString()
      };
      const nextTemplates = indexTemplates.map((item) => item.id === template.id ? updatedTemplate : item);
      await persistDatabaseChanges(nextTemplates, new Set(), new Set([template.id]));
      await Promise.all(
        removedAssets.map((asset) =>
          rm(path.join(assetsDirectory, template.id, asset.diskName), { force: true }).catch(() => {})
        )
      );
      logEvent(input.operationId, "storage", "template_materials_updated", "已更新题目参考文字与纯题图，旧版全页截图已清理", {
        templateId: updatedTemplate.id,
        figures: nextQuestionImages.length,
        removedLegacyAssets: removedAssets.length
      }, "success", "progress");
      return {
        ...toSummary(updatedTemplate),
        questionText: updatedTemplate.questionText,
        referenceText: updatedTemplate.referenceText,
        rubric: structuredClone(updatedTemplate.rubric),
        questionImages: updatedTemplate.questionImages.map(publicAsset),
        referenceImages: updatedTemplate.referenceImages.map(publicAsset),
        records: updatedTemplate.records.map(toPublicHistoryRecord)
      };
    } catch (error) {
      if (savedNewFigures.length > 0) {
        await Promise.all(
          savedNewFigures.map((asset) =>
            rm(path.join(assetsDirectory, template.id, asset.diskName), { force: true }).catch(() => undefined)
          )
        );
      }
      throw error;
    }
  });
}

export async function updateTemplateRubric(input: {
  templateId: string;
  rubric: Rubric;
  operationId: string;
}): Promise<GradingTemplateSummary> {
  return mutate(async () => {
    const { indexTemplates, template } = await readTemplateById(input.templateId, {
      allowDegradedShardRead: false
    });
    if (!template) throw new Error("找不到要修改的评分标准");
    if (template.builtIn) throw new Error("内置测试评分标准不能修改");
    if (input.rubric.questionType !== template.rubric.questionType) {
      throw new Error("题型保存后不可修改，请新建评分标准");
    }
    if (input.rubric.version !== template.rubric.version) {
      throw new Error(`评分标准已在其他位置更新为 v${template.rubric.version}，请刷新后再修改`);
    }
    const previousRubric = structuredClone(template.rubric);
    let recordsMutated = false;
    const nextRecords = template.records.map((record) => {
      if (record.rubricSnapshot) return record;
      recordsMutated = true;
      return { ...record, rubricSnapshot: structuredClone(previousRubric) };
    });
    const nextVersion = template.rubric.version + 1;
    const nextRubric: Rubric = structuredClone({ ...input.rubric, version: nextVersion, status: "saved" });
    const updatedTemplate: StoredTemplate = {
      ...template,
      rubric: nextRubric,
      title: nextRubric.title,
      totalScore: nextRubric.totalScore,
      updatedAt: new Date().toISOString(),
      records: nextRecords
    };
    const nextTemplates = indexTemplates.map((item) => item.id === template.id ? updatedTemplate : item);
    await persistDatabaseChanges(
      nextTemplates,
      recordsMutated ? new Set([template.id]) : new Set(),
      new Set([template.id])
    );
    logEvent(input.operationId, "storage", "template_updated", "评分标准修改已保存为新版本", {
      templateId: updatedTemplate.id,
      version: nextVersion,
      existingRecords: updatedTemplate.records.length
    }, "success", "progress");
    return toSummary(updatedTemplate);
  });
}

export async function saveGradingRecord(input: {
  templateId: string;
  answerImage: Express.Multer.File;
  result: GradingResult;
  rubricSnapshot: Rubric;
  operationId: string;
  artifactSource?: GradingArtifactSource;
  sourceContext?: AnswerSourceContext;
  siteSubmission?: SiteSubmissionRecord;
}): Promise<void> {
  await mutate(async () => {
    const { indexTemplates, template } = await readTemplateById(input.templateId, {
      allowDegradedShardRead: false
    });
    if (!template) throw new Error("找不到当前批改模板，无法保存历史记录");
    const modelCalls = structuredClone(getOperationModelCalls(input.operationId));
    const answerHash = createHash("sha256").update(input.answerImage.buffer).digest("hex");
    const duplicateOf = template.records.find((record) =>
      record.result.studentId === input.result.studentId
      && record.rubricSnapshot?.version === input.rubricSnapshot.version
      && record.answerImage.sha256 === answerHash
    );
    const persistedResult = structuredClone(
      duplicateOf
        ? { ...input.result, duplicateOfResultId: duplicateOf.result.id }
        : input.result
    );
    let artifacts: GradingArtifact[] | undefined;
    let answerImage: StoredAsset | undefined;
    try {
      artifacts = input.artifactSource
        ? await saveGradingArtifacts({ result: persistedResult, source: input.artifactSource, modelCalls })
        : undefined;
      answerImage = await saveAsset(template.id, input.answerImage, "answer");
      const newRecord: StoredHistoryRecord = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        answerImage,
        result: persistedResult,
        rubricSnapshot: structuredClone(input.rubricSnapshot),
        modelCalls,
        ...(artifacts ? { artifacts: structuredClone(artifacts) } : {}),
        ...(input.sourceContext ? { sourceContext: structuredClone(input.sourceContext) } : {}),
        siteSubmission: input.siteSubmission ? structuredClone(input.siteSubmission) : { status: "not_submitted" },
        humanReview: { status: "unreviewed" }
      };
      const updatedTemplate: StoredTemplate = {
        ...template,
        updatedAt: new Date().toISOString(),
        records: [newRecord, ...template.records]
      };
      const nextTemplates = indexTemplates.map((item) => item.id === template.id ? updatedTemplate : item);
      await persistDatabaseChanges(nextTemplates, new Set([template.id]), new Set([template.id]));
    } catch (error) {
      if (answerImage) {
        await rm(path.join(assetsDirectory, template.id, answerImage.diskName), { force: true }).catch(() => undefined);
      }
      if (artifacts) {
        await deleteGradingArtifacts([persistedResult.id]).catch(() => undefined);
      }
      throw error;
    }
    releaseOperationModelCalls(input.operationId);
    logEvent(input.operationId, "storage", "grading_record_saved", "学生答卷与批改结果已写入历史记录", {
      templateId: template.id,
      studentId: persistedResult.studentId,
      score: persistedResult.score,
      maxScore: persistedResult.maxScore,
      modelCalls: modelCalls.length,
      artifacts: artifacts?.length ?? 0,
      ...(duplicateOf ? { duplicateOf: duplicateOf.result.id } : {})
    }, "success", "completed");
    await flushPersistedLogs();
  });
}

export async function getRegradeContext(templateId: string, resultId: string): Promise<{
  rubric: Rubric;
  questionText: string;
  referenceText: string;
  questionImages: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
  referenceImages: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
  studentId: string;
  fileName: string;
  mimeType: string;
  imageBuffer: Buffer;
  previousResultId: string;
  ocrAudit?: GradingResult["ocrAudit"];
} | null> {
  const { template } = await readTemplateById(templateId, { allowDegradedShardRead: true });
  const record = template?.records.find((item) => item.result.id === resultId || item.id === resultId);
  if (!template || !record) return null;
  const loadTemplateImage = async (asset: StoredAsset) => ({
    fileName: normalizeUploadedFileName(asset.fileName),
    mimeType: asset.mimeType,
    buffer: await readFile(path.join(assetsDirectory, template.id, asset.diskName))
  });
  const resolvedText = resolveTemplateGradingText({
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: record.rubricSnapshot ?? template.rubric
  });
  return {
    rubric: structuredClone(record.rubricSnapshot ?? template.rubric),
    questionText: resolvedText.questionText,
    referenceText: resolvedText.referenceText,
    questionImages: template.imageStorageKind === "figures_only"
      ? await Promise.all(template.questionImages.map(loadTemplateImage))
      : [],
    referenceImages: [],
    studentId: record.result.studentId,
    fileName: normalizeUploadedFileName(record.answerImage.fileName),
    mimeType: record.answerImage.mimeType,
    imageBuffer: await readFile(path.join(assetsDirectory, template.id, record.answerImage.diskName)),
    previousResultId: record.result.id,
    ocrAudit: structuredClone(record.result.ocrAudit)
  };
}

export async function getTemplateGradingContext(templateId: string): Promise<{
  rubric: Rubric;
  questionText: string;
  referenceText: string;
  questionImages: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
  referenceImages: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
} | null> {
  const indexSnap = await readIndexSnapshot();
  const template = indexSnap.value.templates.find((item) => item.id === templateId);
  if (!template) return null;
  const loadImage = async (asset: StoredAsset) => ({
    fileName: normalizeUploadedFileName(asset.fileName),
    mimeType: asset.mimeType,
    buffer: await readFile(path.join(assetsDirectory, template.id, asset.diskName))
  });
  const resolvedText = resolveTemplateGradingText(template);
  return {
    rubric: structuredClone(template.rubric),
    questionText: resolvedText.questionText,
    referenceText: resolvedText.referenceText,
    questionImages: template.imageStorageKind === "figures_only"
      ? await Promise.all(template.questionImages.map(loadImage))
      : [],
    referenceImages: []
  };
}

export async function saveRegradedRecord(input: {
  templateId: string;
  sourceResultId: string;
  result: GradingResult;
  operationId: string;
  artifactSource?: GradingArtifactSource;
}): Promise<void> {
  await mutate(async () => {
    const { indexTemplates, template } = await readTemplateById(input.templateId, {
      allowDegradedShardRead: false
    });
    const sourceRecord = template?.records.find((item) => item.result.id === input.sourceResultId);
    if (!template || !sourceRecord) throw new Error("找不到要重判的历史批改记录");
    const modelCalls = structuredClone(getOperationModelCalls(input.operationId));
    const persistedResult = structuredClone(input.result);
    let artifacts: GradingArtifact[] | undefined;
    try {
      artifacts = input.artifactSource
        ? await saveGradingArtifacts({ result: persistedResult, source: input.artifactSource, modelCalls })
        : undefined;
      const newRecord: StoredHistoryRecord = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        answerImage: structuredClone(sourceRecord.answerImage),
        result: persistedResult,
        rubricSnapshot: structuredClone(sourceRecord.rubricSnapshot ?? template.rubric),
        modelCalls,
        ...(artifacts ? { artifacts: structuredClone(artifacts) } : {}),
        ...(sourceRecord.sourceContext ? { sourceContext: structuredClone(sourceRecord.sourceContext) } : {}),
        siteSubmission: { status: "not_submitted" },
        humanReview: { status: "unreviewed" }
      };
      const updatedTemplate: StoredTemplate = {
        ...template,
        updatedAt: new Date().toISOString(),
        records: [newRecord, ...template.records]
      };
      const nextTemplates = indexTemplates.map((item) => item.id === template.id ? updatedTemplate : item);
      await persistDatabaseChanges(nextTemplates, new Set([template.id]), new Set([template.id]));
    } catch (error) {
      if (artifacts) {
        await deleteGradingArtifacts([persistedResult.id]).catch(() => undefined);
      }
      throw error;
    }
    releaseOperationModelCalls(input.operationId);
    logEvent(input.operationId, "storage", "regraded_record_saved", "重判结果已作为新版本写入历史记录，原结果保持不变", {
      templateId: template.id,
      previousResultId: input.sourceResultId,
      resultId: persistedResult.id,
      studentId: persistedResult.studentId,
      score: persistedResult.score,
      maxScore: persistedResult.maxScore,
      modelCalls: modelCalls.length,
      artifacts: artifacts?.length ?? 0
    }, "success", "completed");
    await flushPersistedLogs();
  });
}

export async function listTemplates(): Promise<GradingTemplateSummary[]> {
  const indexSnap = await readIndexSnapshot();
  const summaries: GradingTemplateSummary[] = [];
  for (const diskTemplate of indexSnap.value.templates) {
    if (
      diskTemplate.records.length === 0
      && diskTemplate.recordsShardFile
      && typeof diskTemplate.cachedGradingCount === "number"
      && diskTemplate.cachedShardSize
      && diskTemplate.cachedShardMtimeNs
    ) {
      const shardPath = resolveRecordsShardPath(diskTemplate.id, diskTemplate.recordsShardFile);
      const shardStats = await statWithRetry(shardPath).catch(() => undefined);
      if (
        shardStats
        && String(shardStats.size) === diskTemplate.cachedShardSize
        && String(shardStats.mtimeNs) === diskTemplate.cachedShardMtimeNs
      ) {
        summaries.push(toSummary(diskTemplate, diskTemplate.cachedGradingCount));
        continue;
      }
    }
    const hydrated = await hydrateTemplateRecords(diskTemplate, true);
    summaries.push(toSummary(hydrated.template));
  }
  return summaries;
}

export async function deleteTemplates(templateIds: string[]): Promise<{ deletedTemplates: number; deletedRecords: number }> {
  return mutate(async () => {
    const ids = new Set(templateIds);
    const indexSnap = await readIndexSnapshot();
    const targetDiskTemplates = indexSnap.value.templates.filter((template) => ids.has(template.id));
    const protectedTemplate = targetDiskTemplates.find((template) => template.builtIn);
    if (protectedTemplate) throw new Error(`内置评分标准“${protectedTemplate.title}”不能删除`);
    if (!targetDiskTemplates.length) return { deletedTemplates: 0, deletedRecords: 0 };

    // Only hydrate shards of templates being deleted (allow degraded read so damaged shards can still be deleted).
    const targets = await Promise.all(
      targetDiskTemplates.map(async (template) => (await hydrateTemplateRecords(template, true)).template)
    );
    const remainingTemplates = indexSnap.value.templates.filter((template) => !ids.has(template.id));
    await persistDatabaseChanges(remainingTemplates, new Set(), new Set());
    await Promise.all(targets.map(async (template) => {
      await closeAndDiscardShardCache(template.id);
      clearRecordTemplateIndex(template.id);
      await rm(resolveRecordsShardPath(template.id, template.recordsShardFile), { force: true });
      await rm(shardBackupPath(template.id), { force: true }).catch(() => undefined);
      await rm(path.join(assetsDirectory, template.id), { recursive: true, force: true });
    }));
    await deleteGradingArtifacts(targets.flatMap((template) => template.records.map((record) => record.result.id)));
    return {
      deletedTemplates: targets.length,
      deletedRecords: targets.reduce((total, template) => total + template.records.length, 0)
    };
  });
}

export async function deleteGradingRecords(recordIds: string[]): Promise<{ deletedRecords: number; deletedAssets: number }> {
  return mutate(async () => {
    const ids = new Set(recordIds);
    if (ids.size === 0) return { deletedRecords: 0, deletedAssets: 0 };
    const indexSnap = await readIndexSnapshot();
    const assetsToDelete: string[] = [];
    const artifactResultIds: string[] = [];
    const dirtyShardIds = new Set<string>();
    const hydratedTemplateIds = new Set<string>();
    const updatedTemplatesById = new Map<string, StoredTemplate>();
    const unmatchedIds = new Set(ids);
    let deletedRecords = 0;

    // 1. Prioritize templates hinted by the in-memory record index to avoid hydrating untouched shards.
    const hintedTemplateIds = new Set<string>();
    for (const id of ids) {
      const templateId = recordTemplateIndex.get(id);
      if (templateId) hintedTemplateIds.add(templateId);
    }

    const inspectTemplate = async (diskTemplate: StoredTemplate) => {
      const hydrated = await hydrateTemplateRecords(diskTemplate, false);
      hydratedTemplateIds.add(diskTemplate.id);
      const removed = hydrated.template.records.filter((record) => matchesStoredRecordId(record, ids));
      if (!removed.length) return;
      for (const record of removed) {
        unmatchedIds.delete(record.id);
        unmatchedIds.delete(record.result.id);
      }
      const removedSet = new Set(removed);
      const remaining = hydrated.template.records.filter((record) => !removedSet.has(record));
      artifactResultIds.push(...removed.map((record) => record.result.id));
      const candidateDiskNames = new Set(removed.map((record) => record.answerImage.diskName));
      for (const diskName of candidateDiskNames) {
        if (shouldDeleteAnswerAsset(diskName, remaining)) {
          assetsToDelete.push(path.join(assetsDirectory, diskTemplate.id, diskName));
        }
      }
      dirtyShardIds.add(diskTemplate.id);
      deletedRecords += removed.length;
      updatedTemplatesById.set(diskTemplate.id, {
        ...hydrated.template,
        records: remaining,
        updatedAt: new Date().toISOString()
      });
    };

    const checkedIds = new Set<string>();
    let firstShardError: Error | undefined;

    for (const diskTemplate of indexSnap.value.templates) {
      if (!hintedTemplateIds.has(diskTemplate.id)) continue;
      checkedIds.add(diskTemplate.id);
      try {
        await inspectTemplate(diskTemplate);
      } catch (error) {
        if (!firstShardError) firstShardError = error instanceof Error ? error : new Error(String(error));
      }
    }

    if (unmatchedIds.size > 0) {
      for (const diskTemplate of indexSnap.value.templates) {
        if (checkedIds.has(diskTemplate.id)) continue;
        try {
          await inspectTemplate(diskTemplate);
          if (unmatchedIds.size === 0) break;
        } catch (error) {
          if (!firstShardError) firstShardError = error instanceof Error ? error : new Error(String(error));
        }
      }
    }

    if (unmatchedIds.size > 0 && firstShardError) {
      throw firstShardError;
    }

    if (!deletedRecords) return { deletedRecords: 0, deletedAssets: 0 };
    const nextTemplates = indexSnap.value.templates.map((template) => updatedTemplatesById.get(template.id) ?? template);
    await persistDatabaseChanges(nextTemplates, dirtyShardIds, hydratedTemplateIds);
    await Promise.all(assetsToDelete.map((assetPath) => rm(assetPath, { force: true })));
    await deleteGradingArtifacts(artifactResultIds);
    return { deletedRecords, deletedAssets: assetsToDelete.length };
  });
}

export async function getTemplate(id: string): Promise<GradingTemplateDetail | null> {
  const { template } = await readTemplateById(id, { allowDegradedShardRead: true });
  if (!template) return null;
  return {
    ...toSummary(template),
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: structuredClone(template.rubric),
    questionImages: template.questionImages.map(publicAsset),
    referenceImages: template.referenceImages.map(publicAsset),
    records: template.records.map(toPublicHistoryRecord)
  };
}

function toPublicHistoryRecord(record: StoredHistoryRecord): GradingHistoryRecord {
  const { modelCalls, ...publicRecord } = record;
  return structuredClone({
    ...publicRecord,
    answerImage: publicAsset(record.answerImage),
    result: normalizeLegacyReviewState({ ...record.result, fileName: normalizeUploadedFileName(record.result.fileName) }),
    modelCallCount: modelCalls?.length ?? 0
  });
}

/** 为列表页提供轻量级投影，剥离巨型 OCR 原文/Markdown/思考日志与完整标准快照，提升列表拉取与解析性能 */
function toSummaryHistoryRecord(record: StoredHistoryRecord): GradingHistoryRecord {
  const { modelCalls, artifacts, result, rubricSnapshot: _rubricSnapshot, ...publicRecord } = record;
  const minimalSubquestions = (result.subquestions || []).map((sq) => ({
    id: sq.id,
    title: sq.title,
    score: sq.score,
    maxScore: sq.maxScore,
    finalAnswerStatus: sq.finalAnswerStatus,
    finalAnswerConfidence: sq.finalAnswerConfidence,
    decisions: (sq.decisions || []).map((d) => ({
      subquestionId: d.subquestionId,
      pointId: d.pointId,
      status: d.status,
      decisionSource: d.decisionSource,
      confidence: d.confidence,
      awardedScore: d.awardedScore,
      maxScore: d.maxScore
    })),
    deductions: []
  }));
  const minimalEvidenceLines = (result.evidence?.lines || [])
    .filter((l) => typeof l.confidence === "number" && l.confidence < LOW_CONFIDENCE_THRESHOLD)
    .map((l) => ({ id: l.id, text: "", confidence: l.confidence, status: l.status }));

  return structuredClone({
    ...publicRecord,
    answerImage: publicAsset(record.answerImage),
    artifacts: artifacts ? artifacts.map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, bytes: a.bytes, category: a.category, url: "" })) : undefined,
    modelCallCount: modelCalls?.length ?? 0,
    result: {
      id: result.id,
      previousResultId: result.previousResultId,
      duplicateOfResultId: result.duplicateOfResultId,
      fileName: normalizeUploadedFileName(result.fileName),
      studentId: result.studentId,
      score: result.score,
      maxScore: result.maxScore,
      status: result.status,
      modelName: result.modelName,
      reviewReasons: result.reviewReasons || [],
      rubricVersion: result.rubricVersion,
      metrics: {
        ruleCoverage: result.metrics?.ruleCoverage ?? 0,
        evidenceTraceability: result.metrics?.evidenceTraceability ?? 0,
        autoDecisionRate: result.metrics?.autoDecisionRate ?? 0,
        ambiguityRate: result.metrics?.ambiguityRate ?? 0,
        durationMs: result.metrics?.durationMs ?? 0
      },
      subquestions: minimalSubquestions as any,
      evidence: { lines: minimalEvidenceLines as any, finalAnswers: [], ambiguities: [] }
    }
  });
}

export interface HistoryRecordRow {
  record: GradingHistoryRecord;
  templateId: string;
  templateTitle: string;
  templateBuiltIn?: boolean;
  templateUpdatedAt?: string;
  /** 当次评分标准快照；旧记录缺失时回退到模板当前版本，保证详情页可展示评分依据。 */
  rubric: Rubric;
}

function historyRecordRows(database: HistoryDatabase, match?: (record: StoredHistoryRecord) => boolean, summaryOnly = false, limit = 0): HistoryRecordRow[] {
  const rows: Array<{ record: StoredHistoryRecord; template: StoredTemplate }> = [];
  for (const template of database.templates) {
    for (const record of template.records) {
      if (!match || match(record)) rows.push({ record, template });
    }
  }
  rows.sort((left, right) => right.record.createdAt.localeCompare(left.record.createdAt));
  const selected = limit > 0 ? rows.slice(0, Math.min(limit, 10000)) : rows;
  return selected.map(({ record, template }) => ({
    record: summaryOnly ? toSummaryHistoryRecord(record) : toPublicHistoryRecord(record),
    templateId: template.id,
    templateTitle: template.title,
    templateBuiltIn: Boolean(template.builtIn),
    templateUpdatedAt: template.updatedAt,
    rubric: structuredClone(summaryOnly ? template.rubric : (record.rubricSnapshot ?? template.rubric))
  }));
}

/** 聚合历史记录列表（按批改时间倒序），避免前端逐个模板拉取详情的 N+1 请求。
 * 当 limit <= 0 时返回全量记录；指定正数时按该上限截取（最大 10,000）。
 */
export async function listGradingRecords(limit = 0, summaryOnly = false): Promise<HistoryRecordRow[]> {
  const database = await readDatabase();
  return historyRecordRows(database, undefined, summaryOnly, limit);
}

/** The response revision always describes exactly the returned snapshot. */
export async function getHistoryRecordsSnapshot(limit: number, summaryOnly: boolean, recordId?: string): Promise<{ records: HistoryRecordRow[]; revision: string }> {
  const { value, revision } = await readDatabaseSnapshot();
  const records = historyRecordRows(value, recordId ? (record) => record.id === recordId || record.result.id === recordId : undefined, summaryOnly, recordId ? 1 : limit);
  return { records, revision };
}

/** 按记录 id 或结果 id 精确查找一条历史记录（优先走 O(1) 内存索引，避免扫描全部大体积分片）。 */
export async function findGradingRecord(recordId: string): Promise<HistoryRecordRow | null> {
  const located = await locateRecordTemplate(recordId, { allowDegradedShardRead: true });
  if (!located) return null;
  const record = located.template.records[located.recordIndex];
  return {
    record: toPublicHistoryRecord(record),
    templateId: located.template.id,
    templateTitle: located.template.title,
    templateBuiltIn: Boolean(located.template.builtIn),
    templateUpdatedAt: located.template.updatedAt,
    rubric: structuredClone(record.rubricSnapshot ?? located.template.rubric)
  };
}

export async function getGradingRecordModelCalls(recordId: string): Promise<GradingHistoryRecord["modelCalls"] | null> {
  const located = await locateRecordTemplate(recordId, { allowDegradedShardRead: true });
  if (!located) return null;
  return structuredClone(located.template.records[located.recordIndex].modelCalls ?? []);
}

export async function getGradingRecordArtifacts(recordId: string): Promise<GradingArtifact[] | null> {
  const located = await locateRecordTemplate(recordId, { allowDegradedShardRead: true });
  if (!located) return null;
  return structuredClone(located.template.records[located.recordIndex].artifacts ?? []);
}

/** 记录或更新目标站点真实写分与提交校验结果（仅在站点校验后写入，不修改 AI 判分或人工复核状态）。 */
export async function updateHistoryRecordSiteSubmission(input: {
  recordId: string;
  submission: SiteSubmissionRecord;
}): Promise<HistoryRecordRow | null> {
  return mutate(async () => {
    const located = await locateRecordTemplate(input.recordId, { allowDegradedShardRead: false });
    if (!located) return null;
    const { indexTemplates, template, recordIndex } = located;
    const record = template.records[recordIndex];
    const updatedRecord: StoredHistoryRecord = {
      ...record,
      siteSubmission: {
        ...structuredClone(input.submission),
        submittedAt: input.submission.submittedAt ?? new Date().toISOString()
      }
    };
    const updatedTemplate: StoredTemplate = {
      ...template,
      updatedAt: new Date().toISOString(),
      records: template.records.map((item, idx) => idx === recordIndex ? updatedRecord : item)
    };
    const nextTemplates = indexTemplates.map((item) => item.id === template.id ? updatedTemplate : item);
    await persistDatabaseChanges(nextTemplates, new Set([template.id]), new Set([template.id]));
    return {
      record: toPublicHistoryRecord(updatedRecord),
      templateId: updatedTemplate.id,
      templateTitle: updatedTemplate.title,
      rubric: structuredClone(updatedRecord.rubricSnapshot ?? updatedTemplate.rubric)
    };
  });
}

/** 更新本机人工复核记录（建议修正分、存疑小问、复核意见及教师人工确认改分标记）。严禁修改站点真实提交分数或 AI 计算分数。 */
export async function updateHistoryRecordHumanReview(input: {
  recordId: string;
  review: Omit<HumanReviewRecord, "reviewedAt" | "manualSiteEditConfirmedAt"> & {
    confirmManualSiteEdit?: boolean;
  };
}): Promise<HistoryRecordRow | null> {
  return mutate(async () => {
    const located = await locateRecordTemplate(input.recordId, { allowDegradedShardRead: false });
    if (!located) return null;
    const { indexTemplates, template, recordIndex } = located;
    const record = template.records[recordIndex];
    const now = new Date().toISOString();
    const maxScore = record.result.maxScore;
    const sanitizedSuggestedScore = typeof input.review.suggestedScore === "number" && Number.isFinite(input.review.suggestedScore)
      ? Math.min(maxScore, Math.max(0, Math.round(input.review.suggestedScore * 2) / 2))
      : undefined;
    const status = input.review.confirmManualSiteEdit
      ? "manual_site_edit_confirmed"
      : input.review.status === "manual_site_edit_confirmed"
        ? (sanitizedSuggestedScore !== undefined ? "suggested_change" : "confirmed_ai")
        : input.review.status;
    const manualSiteEditConfirmedAt = status === "manual_site_edit_confirmed"
      ? (record.humanReview?.manualSiteEditConfirmedAt ?? now)
      : undefined;

    const updatedRecord: StoredHistoryRecord = {
      ...record,
      humanReview: {
        status,
        ...(sanitizedSuggestedScore !== undefined ? { suggestedScore: sanitizedSuggestedScore } : {}),
        ...(input.review.flaggedSubquestionIds?.length ? { flaggedSubquestionIds: [...new Set(input.review.flaggedSubquestionIds)] } : {}),
        ...(input.review.reviewNote?.trim() ? { reviewNote: input.review.reviewNote.trim().slice(0, 2000) } : {}),
        reviewedAt: now,
        ...(manualSiteEditConfirmedAt ? { manualSiteEditConfirmedAt } : {})
      }
    };
    const updatedTemplate: StoredTemplate = {
      ...template,
      updatedAt: now,
      records: template.records.map((item, idx) => idx === recordIndex ? updatedRecord : item)
    };
    const nextTemplates = indexTemplates.map((item) => item.id === template.id ? updatedTemplate : item);
    await persistDatabaseChanges(nextTemplates, new Set([template.id]), new Set([template.id]));
    return {
      record: toPublicHistoryRecord(updatedRecord),
      templateId: updatedTemplate.id,
      templateTitle: updatedTemplate.title,
      rubric: structuredClone(updatedRecord.rubricSnapshot ?? updatedTemplate.rubric)
    };
  });
}

export function resolveAssetPath(templateId: string, diskName: string): string | null {
  if (!/^[a-f0-9-]+$/i.test(templateId) || !/^[a-z]+-[a-f0-9-]+\.[a-z0-9]+$/i.test(diskName)) return null;
  const resolved = path.resolve(assetsDirectory, templateId, diskName);
  const expectedParent = `${path.resolve(assetsDirectory, templateId)}${path.sep}`;
  return resolved.startsWith(expectedParent) ? resolved : null;
}

export interface AnalyticsTemplateRecordSnapshot {
  id: string;
  createdAt: string;
  answerImageUrl: string;
  answerImageSha256?: string;
  answerImageDiskName?: string;
  result: GradingResult;
  rubricSnapshot?: Rubric;
  artifacts?: GradingArtifact[];
  sourceContext?: AnswerSourceContext;
  humanReview?: HumanReviewRecord;
}

export interface AnalyticsTemplateSnapshot {
  id: string;
  title: string;
  builtIn: boolean;
  createdAt: string;
  updatedAt: string;
  questionText: string;
  referenceText: string;
  questionImages?: SavedAsset[];
  referenceImages?: SavedAsset[];
  imageStorageKind?: TemplateImageStorageKind;
  rubric: Rubric;
  records: AnalyticsTemplateRecordSnapshot[];
}

function toAnalyticsTemplateSnapshot(template: StoredTemplate): AnalyticsTemplateSnapshot {
  return {
    id: template.id,
    title: template.title,
    builtIn: Boolean(template.builtIn),
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
    questionText: template.questionText,
    referenceText: template.referenceText,
    questionImages: template.questionImages.map(publicAsset),
    referenceImages: template.referenceImages.map(publicAsset),
    imageStorageKind: template.imageStorageKind,
    rubric: template.rubric,
    records: template.records.map((record) => ({
      id: record.id,
      createdAt: record.createdAt,
      answerImageUrl: record.answerImage.url,
      answerImageSha256: record.answerImage.sha256,
      answerImageDiskName: record.answerImage.diskName,
      result: normalizeLegacyReviewState(record.result),
      rubricSnapshot: record.rubricSnapshot,
      artifacts: record.artifacts,
      sourceContext: record.sourceContext,
      humanReview: record.humanReview
    }))
  };
}

/** 面向学情统计引擎的高速只读快照访问，免除重型 modelCalls 与巨型 OCR 文本深拷贝开销。 */
export async function listTemplatesForAnalytics(): Promise<{
  revision: string;
  templates: AnalyticsTemplateSnapshot[];
}> {
  const { value, revision } = await readDatabaseSnapshot();
  return {
    revision,
    templates: value.templates.map(toAnalyticsTemplateSnapshot)
  };
}

export async function getTemplateForAnalytics(templateId: string): Promise<{
  revision: string;
  template: AnalyticsTemplateSnapshot;
} | null> {
  const { template, revision } = await readTemplateById(templateId, { allowDegradedShardRead: true });
  if (!template) return null;
  return {
    revision,
    template: toAnalyticsTemplateSnapshot(template)
  };
}

