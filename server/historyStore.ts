import { mkdir, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type {
  AnswerSourceContext,
  GradingArtifact,
  GradingHistoryRecord,
  GradingRecordAuditDetail,
  GradingResult,
  GradingTemplateDetail,
  GradingTemplateSummary,
  HistoryOverviewResponse,
  HumanReviewRecord,
  Rubric,
  SiteSubmissionRecord,
  TemplateImageStorageKind
} from "../shared/types.js";
import { isPlaceholderMaterialText } from "../shared/rubricTitle.js";
import { atomicWriteFile, statWithRetry } from "./jsonFileCache.js";
import { pipelineFixtureQuestion, pipelineFixtureReference, pipelineFixtureRubric } from "./pipelineFixtureData.js";
import { deleteGradingArtifacts, saveGradingArtifacts, type GradingArtifactSource } from "./gradingArtifactStore.js";
import { flushPersistedLogs, getOperationModelCalls, logEvent, releaseOperationModelCalls } from "./systemLog.js";
import {
  countCurrentGradingResults,
  matchesStoredRecordId,
  migrateHistoryDatabase,
  migrateLegacyRubric,
  normalizeLegacyReviewState,
  normalizeUploadedFileName,
  shouldDeleteAnswerAsset,
  type StoredAsset,
  type StoredHistoryRecord,
  type StoredTemplate
} from "./historyPayloadCodec.js";
import {
  HistorySqliteStore,
  type SqliteRecoveryResult,
  type SqliteStorageHealthReport
} from "./historySqliteStore.js";
import { hasLegacyJsonHistory } from "./historyMigration.js";

export {
  countCurrentGradingResults,
  matchesStoredRecordId,
  migrateHistoryDatabase,
  migrateLegacyRubric,
  normalizeLegacyReviewState,
  normalizeUploadedFileName,
  shouldDeleteAnswerAsset
};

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
  sqlite?: SqliteStorageHealthReport;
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

export interface HistoryRecordRow {
  record: GradingHistoryRecord;
  templateId: string;
  templateTitle: string;
  templateBuiltIn?: boolean;
  templateUpdatedAt?: string;
  /** 当次评分标准快照；旧记录缺失时回退到模板当前版本，保证详情页可展示评分依据。 */
  rubric: Rubric;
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
  questionImages?: ReturnType<typeof publicAssetSnapshot>[];
  referenceImages?: ReturnType<typeof publicAssetSnapshot>[];
  imageStorageKind?: TemplateImageStorageKind;
  rubric: Rubric;
  records: AnalyticsTemplateRecordSnapshot[];
}

function publicAssetSnapshot(asset: { id: string; fileName: string; mimeType: string; url: string }) {
  return asset;
}

const dataDirectory = process.env.APP_DATA_DIR
  ? path.resolve(process.env.APP_DATA_DIR)
  : path.resolve(".data");
const assetsDirectory = path.join(dataDirectory, "history-assets");
const legacyDatabasePath = path.join(dataDirectory, "history.json");

const sqliteStore = new HistorySqliteStore(dataDirectory);
let mutationQueue: Promise<unknown> = Promise.resolve();

export const PIPELINE_FIXTURE_TEMPLATE_ID = "00000000-0000-4000-8000-000000000001";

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

/** 刷新异步热备（优雅退出与测试收尾前调用）。 */
export async function flushHistoryShardBackups(): Promise<void> {
  await sqliteStore.flushBackup();
}

/** 立即创建一份已校验的 SQLite 热备文件（供测试及维护脚本使用）。 */
export async function createHistorySqliteBackupNow(): Promise<void> {
  await sqliteStore.createBackupNow();
}

/** 彻底释放 SQLite 文件句柄并排空异步备份（Windows 下清理临时目录或退出进程前必调）。 */
export async function closeHistoryStore(options?: { flushBackup?: boolean }): Promise<void> {
  await sqliteStore.close(options);
}

/** 兼容旧单测诊断钩子：SQLite WAL 无分片文件缓存，常驻为 0（<= 16）。 */
export function getShardCacheSizeForTests(): number {
  return 0;
}

export async function getHistoryRevision(): Promise<string> {
  return sqliteStore.getRevision();
}

export async function getHistoryOverview(): Promise<HistoryOverviewResponse> {
  return sqliteStore.getOverview();
}

/** 检查 SQLite 历史数据库完整性与备份健康度（保持既有返回结构向后兼容）。 */
export async function inspectHistoryStorageHealth(): Promise<HistoryStorageHealthReport> {
  const sqliteHealth = sqliteStore.inspectHealth();
  const degradedShards: HistoryShardHealthItem[] = sqliteHealth.sqliteHealthy
    ? []
    : [{
        templateId: "sqlite",
        templateTitle: "history.sqlite",
        shardPath: sqliteStore.sqlitePath,
        error: sqliteHealth.degradedReason ?? sqliteHealth.integrityCheck,
        hasValidBackup: sqliteHealth.hasBackup || sqliteHealth.hasLegacyJsonBackup,
        backupRecordCount: sqliteHealth.recordCount
      }];

  return {
    indexHealthy: sqliteHealth.sqliteHealthy,
    totalTemplates: sqliteHealth.templateCount,
    inlineTemplatesPendingMigration: 0,
    degradedShards,
    sqlite: sqliteHealth
  };
}

/** 隔离损坏的 SQLite 库文件并优先从热备或原地只读 JSON 无损恢复。 */
export async function quarantineAndRecoverCorruptedDatabase(
  options?: { allowEmptyFallback?: boolean }
): Promise<SqliteRecoveryResult> {
  return mutate(async () => sqliteStore.recoverCorruptedDatabase(options));
}

/** 兼容旧分片恢复接口：委托至 SQLite 坏库取证隔离与备份恢复闭环。 */
export async function quarantineAndRecoverCorruptedShard(
  templateId: string,
  options?: { allowEmptyFallback?: boolean }
): Promise<ShardRecoveryResult> {
  const recovered = await quarantineAndRecoverCorruptedDatabase(options);
  return {
    templateId,
    status: recovered.status === "recovered_from_legacy_json" ? "recovered_from_backup" : recovered.status,
    restoredRecordCount: recovered.restoredRecordCount,
    ...(recovered.quarantinedPath ? { quarantinedPath: recovered.quarantinedPath } : {})
  };
}

/**
 * 兼容旧单体迁移入口：首次触发 SQLite 打开即自动完成旧版 JSON（单体/分片）的原子无损迁移，
 * 且原地只读保留原 `history.json` / `history-records/*.json` 作为安全备份。
 */
export async function migrateMonolithicHistoryToShards(): Promise<MonolithicMigrationResult> {
  return mutate(async () => {
    const hadSqliteBefore = existsSync(sqliteStore.sqlitePath);
    const hadLegacy = hasLegacyJsonHistory(dataDirectory);
    const indexStatBefore = await statWithRetry(legacyDatabasePath).catch(() => undefined);
    const indexBytesBefore = indexStatBefore ? Number(indexStatBefore.size) : 0;

    // 触发初始化与自动迁移（已迁移则为幂等 no-op）
    const health = sqliteStore.inspectHealth();
    const sqliteStatAfter = await statWithRetry(sqliteStore.sqlitePath).catch(() => undefined);
    const indexBytesAfter = sqliteStatAfter ? Number(sqliteStatAfter.size) : indexBytesBefore;

    if (hadSqliteBefore || !hadLegacy) {
      return {
        migratedTemplates: 0,
        migratedRecords: 0,
        indexBytesBefore,
        indexBytesAfter
      };
    }

    return {
      migratedTemplates: health.templateCount,
      migratedRecords: health.recordCount,
      backupPath: existsSync(legacyDatabasePath) ? legacyDatabasePath : undefined,
      indexBytesBefore,
      indexBytesAfter
    };
  });
}

export async function ensurePipelineFixtureTemplate(): Promise<GradingTemplateSummary> {
  return mutate(async () => {
    const existing = sqliteStore.getTemplateRawMeta(PIPELINE_FIXTURE_TEMPLATE_ID);
    if (existing) {
      if (!existing.builtIn || existing.rubric.version >= pipelineFixtureRubric.version) {
        const list = sqliteStore.listTemplates();
        const summary = list.find((t) => t.id === existing.id);
        if (summary) return summary;
      }
      return sqliteStore.upgradeBuiltInTemplate({
        id: existing.id,
        title: "网页自动改卷测试 · 竖直圆轨道",
        totalScore: pipelineFixtureRubric.totalScore,
        questionText: pipelineFixtureQuestion,
        referenceText: pipelineFixtureReference,
        rubric: JSON.parse(JSON.stringify({ ...pipelineFixtureRubric, status: "locked" })) as Rubric,
        imageStorageKind: "figures_only",
        updatedAt: new Date().toISOString()
      });
    }

    const now = new Date().toISOString();
    return sqliteStore.insertTemplate({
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
      position: "append"
    });
  });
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

      const summary = sqliteStore.insertTemplate({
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
        position: "prepend"
      });

      logEvent(input.operationId, "storage", "template_saved", "评分标准已保存，后续仍可修改", {
        templateId: id,
        title: summary.title,
        questionImages: questionImages.length,
        referenceImages: referenceImages.length,
        imageStorageKind
      }, "success", "progress");
      return summary;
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
    const template = sqliteStore.getTemplateRawMeta(input.templateId, { allowAutoRecover: false });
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
      sqliteStore.updateTemplateMaterialsInDb({
        templateId: template.id,
        questionText: nextQuestionText,
        referenceText: nextReferenceText,
        rubric: nextRubric,
        questionImages: nextQuestionImages,
        updatedAt: new Date().toISOString()
      });

      await Promise.all(
        removedAssets.map((asset) =>
          rm(path.join(assetsDirectory, template.id, asset.diskName), { force: true }).catch(() => {})
        )
      );

      logEvent(input.operationId, "storage", "template_materials_updated", "已更新题目参考文字与纯题图，旧版全页截图已清理", {
        templateId: template.id,
        figures: nextQuestionImages.length,
        removedLegacyAssets: removedAssets.length
      }, "success", "progress");

      const detail = sqliteStore.getTemplateDetail(template.id, { includeRecords: "full" });
      if (!detail) throw new Error("更新模板材料后读取失败");
      return detail;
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
    const template = sqliteStore.getTemplateRawMeta(input.templateId, { allowAutoRecover: false });
    if (!template) throw new Error("找不到要修改的评分标准");
    if (template.builtIn) throw new Error("内置测试评分标准不能修改");
    if (input.rubric.questionType !== template.rubric.questionType) {
      throw new Error("题型保存后不可修改，请新建评分标准");
    }
    if (input.rubric.version !== template.rubric.version) {
      throw new Error(`评分标准已在其他位置更新为 v${template.rubric.version}，请刷新后再修改`);
    }
    const previousRubric = structuredClone(template.rubric);
    const nextVersion = template.rubric.version + 1;
    const nextRubric: Rubric = structuredClone({ ...input.rubric, version: nextVersion, status: "saved" });
    const { summary, existingRecordCount } = sqliteStore.updateTemplateRubricInDb({
      templateId: template.id,
      previousRubric,
      nextRubric,
      updatedAt: new Date().toISOString()
    });
    logEvent(input.operationId, "storage", "template_updated", "评分标准修改已保存为新版本", {
      templateId: summary.id,
      version: nextVersion,
      existingRecords: existingRecordCount
    }, "success", "progress");
    return summary;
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
    const template = sqliteStore.getTemplateRawMeta(input.templateId, { allowAutoRecover: false });
    if (!template) throw new Error("找不到当前批改模板，无法保存历史记录");
    const modelCalls = structuredClone(getOperationModelCalls(input.operationId));
    const answerHash = createHash("sha256").update(input.answerImage.buffer).digest("hex");
    const duplicateOfResultId = sqliteStore.findDuplicateResultId(
      input.templateId,
      input.result.studentId,
      input.rubricSnapshot.version,
      answerHash
    );
    const persistedResult = structuredClone(
      duplicateOfResultId
        ? { ...input.result, duplicateOfResultId }
        : input.result
    );
    let artifacts: GradingArtifact[] | undefined;
    let answerImage: StoredAsset | undefined;
    try {
      artifacts = input.artifactSource
        ? await saveGradingArtifacts({ result: persistedResult, source: input.artifactSource, modelCalls })
        : undefined;
      answerImage = await saveAsset(template.id, input.answerImage, "answer");
      const now = new Date().toISOString();
      const newRecord: StoredHistoryRecord = {
        id: crypto.randomUUID(),
        createdAt: now,
        answerImage,
        result: persistedResult,
        rubricSnapshot: structuredClone(input.rubricSnapshot),
        modelCalls,
        ...(artifacts ? { artifacts: structuredClone(artifacts) } : {}),
        ...(input.sourceContext ? { sourceContext: structuredClone(input.sourceContext) } : {}),
        siteSubmission: input.siteSubmission ? structuredClone(input.siteSubmission) : { status: "not_submitted" },
        humanReview: { status: "unreviewed" }
      };
      sqliteStore.insertRecord(template.id, newRecord, now);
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
      ...(duplicateOfResultId ? { duplicateOf: duplicateOfResultId } : {})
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
  const lookup = sqliteStore.getRegradeRecordLookup(templateId, resultId);
  if (!lookup) return null;
  const { template, record } = lookup;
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
    studentId: record.studentId,
    fileName: normalizeUploadedFileName(record.answerImage.fileName),
    mimeType: record.answerImage.mimeType,
    imageBuffer: await readFile(path.join(assetsDirectory, template.id, record.answerImage.diskName)),
    previousResultId: record.resultId,
    ocrAudit: structuredClone(record.ocrAudit)
  };
}

export async function getTemplateGradingContext(templateId: string): Promise<{
  rubric: Rubric;
  questionText: string;
  referenceText: string;
  questionImages: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
  referenceImages: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
} | null> {
  const template = sqliteStore.getTemplateRawMeta(templateId);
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
    const lookup = sqliteStore.getRegradeRecordLookup(input.templateId, input.sourceResultId, { allowAutoRecover: false });
    if (!lookup || lookup.record.resultId !== input.sourceResultId) {
      throw new Error("找不到要重判的历史批改记录");
    }
    const { template, record: sourceRecord } = lookup;
    const modelCalls = structuredClone(getOperationModelCalls(input.operationId));
    const persistedResult = structuredClone(input.result);
    let artifacts: GradingArtifact[] | undefined;
    try {
      artifacts = input.artifactSource
        ? await saveGradingArtifacts({ result: persistedResult, source: input.artifactSource, modelCalls })
        : undefined;
      const now = new Date().toISOString();
      const newRecord: StoredHistoryRecord = {
        id: crypto.randomUUID(),
        createdAt: now,
        answerImage: structuredClone(sourceRecord.answerImage),
        result: persistedResult,
        rubricSnapshot: structuredClone(sourceRecord.rubricSnapshot ?? template.rubric),
        modelCalls,
        ...(artifacts ? { artifacts: structuredClone(artifacts) } : {}),
        ...(sourceRecord.sourceContext ? { sourceContext: structuredClone(sourceRecord.sourceContext) } : {}),
        siteSubmission: { status: "not_submitted" },
        humanReview: { status: "unreviewed" }
      };
      sqliteStore.insertRecord(template.id, newRecord, now);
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
  return sqliteStore.listTemplates();
}

export async function deleteTemplates(templateIds: string[]): Promise<{ deletedTemplates: number; deletedRecords: number }> {
  return mutate(async () => {
    const result = sqliteStore.deleteTemplates(templateIds);
    await Promise.all(
      result.deletedTemplateIds.map((tplId) =>
        rm(path.join(assetsDirectory, tplId), { recursive: true, force: true }).catch(() => undefined)
      )
    );
    if (result.artifactResultIds.length > 0) {
      await deleteGradingArtifacts(result.artifactResultIds);
    }
    return {
      deletedTemplates: result.deletedTemplateIds.length,
      deletedRecords: result.deletedRecords
    };
  });
}

export async function deleteGradingRecords(recordIds: string[]): Promise<{ deletedRecords: number; deletedAssets: number }> {
  return mutate(async () => {
    const result = sqliteStore.deleteGradingRecords(recordIds);
    if (result.assetsToDelete.length > 0) {
      await Promise.all(
        result.assetsToDelete.map(({ templateId, diskName }) =>
          rm(path.join(assetsDirectory, templateId, diskName), { force: true }).catch(() => undefined)
        )
      );
    }
    if (result.artifactResultIds.length > 0) {
      await deleteGradingArtifacts(result.artifactResultIds);
    }
    return {
      deletedRecords: result.deletedRecords,
      deletedAssets: result.assetsToDelete.length
    };
  });
}

export async function getTemplate(
  id: string,
  options?: { includeRecords?: "full" | "summary" | "none" }
): Promise<GradingTemplateDetail | null> {
  return sqliteStore.getTemplateDetail(id, options);
}

/**
 * 聚合历史记录列表（按批改时间倒序）。
 * 当 limit <= 0 时返回全量记录；指定正数时按该上限截取（最大 10,000）。
 */
export async function listGradingRecords(limit = 0, summaryOnly = false): Promise<HistoryRecordRow[]> {
  return sqliteStore.queryRecordsSnapshot({ limit, summaryOnly }).records;
}

/** The response revision always describes exactly the returned snapshot. */
export async function getHistoryRecordsSnapshot(
  limit: number,
  summaryOnly: boolean,
  recordId?: string,
  options?: {
    offset?: number;
    templateId?: string;
    lightDetail?: boolean;
    dedupeRubrics?: boolean;
  }
): Promise<{
  records: HistoryRecordRow[];
  revision: string;
  totalAvailable: number;
  rubricsByTemplateId?: Record<string, Rubric>;
}> {
  return sqliteStore.queryRecordsSnapshot({
    limit,
    offset: options?.offset,
    summaryOnly,
    recordId,
    templateId: options?.templateId,
    lightDetail: options?.lightDetail,
    dedupeRubrics: options?.dedupeRubrics
  });
}

/** HTTP 列表摘要路径专用的 revision 感知预序列化缓存输出。 */
export async function getSerializedHttpHistoryRecordsSummary(options: {
  limit: number;
  offset: number;
  templateId?: string;
  dedupeRubrics: boolean;
}): Promise<string> {
  return sqliteStore.getSerializedHttpSummaryList(options);
}

/** 按记录 id 或结果 id 精确查找一条历史记录（O(1) SQLite 索引直查）。 */
export async function findGradingRecord(
  recordId: string,
  options?: { lightDetail?: boolean }
): Promise<HistoryRecordRow | null> {
  const found = sqliteStore.findRecordRow(recordId, options);
  return found?.row ?? null;
}

export async function getGradingRecordModelCalls(recordId: string): Promise<GradingHistoryRecord["modelCalls"] | null> {
  return sqliteStore.getModelCalls(recordId);
}

/** HTTP `/model-calls` 透传专用：记录不存在返回 `null`（404），存在但无调用返回 `"[]"`（200）。 */
export async function getGradingRecordModelCallsRawJson(recordId: string): Promise<string | null> {
  return sqliteStore.getModelCallsRawJson(recordId);
}

export async function getGradingRecordAuditDetail(recordId: string): Promise<GradingRecordAuditDetail | null> {
  return sqliteStore.getAuditDetail(recordId);
}

export async function getGradingRecordArtifacts(recordId: string): Promise<GradingArtifact[] | null> {
  return sqliteStore.getArtifacts(recordId);
}

/** 记录或更新目标站点真实写分与提交校验结果（仅在站点校验后写入，不修改 AI 判分或人工复核状态）。 */
export async function updateHistoryRecordSiteSubmission(input: {
  recordId: string;
  submission: SiteSubmissionRecord;
}): Promise<HistoryRecordRow | null> {
  return mutate(async () => sqliteStore.updateSiteSubmission(input.recordId, input.submission));
}

/** 更新本机人工复核记录（建议修正分、存疑小问、复核意见及教师人工确认改分标记）。严禁修改站点真实提交分数或 AI 计算分数。 */
export async function updateHistoryRecordHumanReview(input: {
  recordId: string;
  review: Omit<HumanReviewRecord, "reviewedAt" | "manualSiteEditConfirmedAt"> & {
    confirmManualSiteEdit?: boolean;
  };
}): Promise<HistoryRecordRow | null> {
  return mutate(async () => sqliteStore.updateHumanReview(input.recordId, input.review));
}

export function resolveAssetPath(templateId: string, diskName: string): string | null {
  if (!/^[a-f0-9-]+$/i.test(templateId) || !/^[a-z]+-[a-f0-9-]+\.[a-z0-9]+$/i.test(diskName)) return null;
  const resolved = path.resolve(assetsDirectory, templateId, diskName);
  const expectedParent = `${path.resolve(assetsDirectory, templateId)}${path.sep}`;
  return resolved.startsWith(expectedParent) ? resolved : null;
}

/** 面向学情统计引擎的高速只读快照访问，SQLite 热表直出并免除重型 modelCalls 读取开销。 */
export async function listTemplatesForAnalytics(): Promise<{
  revision: string;
  templates: AnalyticsTemplateSnapshot[];
}> {
  return sqliteStore.listTemplatesForAnalytics();
}

export async function getTemplateForAnalytics(templateId: string): Promise<{
  revision: string;
  template: AnalyticsTemplateSnapshot;
} | null> {
  return sqliteStore.getTemplateForAnalytics(templateId);
}
