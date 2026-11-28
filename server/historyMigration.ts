import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  countCurrentGradingResults,
  hashRubricSnapshot,
  migrateHistoryDatabase,
  migrateLegacyRubric,
  migrateStoredRecord,
  splitRecordPayloads,
  type HistoryDatabase,
  type LegacyRubric,
  type StoredHistoryRecord,
  type StoredTemplate,
  type StoredTemplateRecordsShard
} from "./historyPayloadCodec.js";
import { logEvent } from "./systemLog.js";

export const HISTORY_SQLITE_SCHEMA_VERSION = 1;

/** Windows 下路径接近 MAX_PATH(260) 时为 SQLite Win32 VFS 自动补齐扩展长路径前缀，避免 SQLITE_CANTOPEN(14)。 */
export function toSqliteSafePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (process.platform === "win32" && resolved.length >= 240 && !resolved.startsWith("\\\\?\\")) {
    return resolved.startsWith("\\\\") ? `\\\\?\\UNC\\${resolved.slice(2)}` : `\\\\?\\${resolved}`;
  }
  return resolved;
}

export interface LegacyJsonMigrationSummary {
  migrated: boolean;
  templateCount: number;
  recordCount: number;
  uniqueRubricSnapshots: number;
  degradedShardTemplateIds: string[];
  recoveredFromIndexBackup: boolean;
  durationMs: number;
}

export function initializeHistorySqliteSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS history_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rubric_snapshots (
      hash TEXT PRIMARY KEY,
      rubric_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      sort_order INTEGER NOT NULL,
      title TEXT NOT NULL,
      question_type TEXT NOT NULL,
      total_score REAL NOT NULL,
      built_in INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      question_text TEXT NOT NULL,
      reference_text TEXT NOT NULL,
      rubric_json TEXT NOT NULL,
      question_images_json TEXT NOT NULL,
      reference_images_json TEXT NOT NULL,
      image_storage_kind TEXT,
      grading_count INTEGER NOT NULL DEFAULT 0,
      record_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_templates_sort_order ON templates(sort_order ASC);

    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
      result_id TEXT NOT NULL,
      previous_result_id TEXT,
      duplicate_of_result_id TEXT,
      created_at TEXT NOT NULL,
      student_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      score REAL NOT NULL,
      max_score REAL NOT NULL,
      status TEXT NOT NULL,
      model_name TEXT NOT NULL,
      grading_pipeline TEXT,
      rubric_version INTEGER NOT NULL,
      duration_ms REAL NOT NULL DEFAULT 0,
      answer_image_disk_name TEXT NOT NULL,
      answer_image_sha256 TEXT,
      answer_image_json TEXT NOT NULL,
      rubric_snapshot_hash TEXT REFERENCES rubric_snapshots(hash),
      source_context_json TEXT,
      site_submission_json TEXT,
      human_review_json TEXT,
      artifacts_json TEXT,
      artifact_count INTEGER NOT NULL DEFAULT 0,
      review_reasons_count INTEGER NOT NULL DEFAULT 0,
      model_call_count INTEGER NOT NULL DEFAULT 0,
      has_ocr_raw_jsonl INTEGER NOT NULL DEFAULT 0,
      has_heavy_audit INTEGER NOT NULL DEFAULT 0,
      summary_result_json TEXT NOT NULL,
      detail_result_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_records_template_seq ON records(template_id, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_records_template_created ON records(template_id, created_at DESC, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_records_created ON records(created_at DESC, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_records_result_id ON records(result_id);
    CREATE INDEX IF NOT EXISTS idx_records_template_sha ON records(template_id, student_id, answer_image_sha256);
    CREATE INDEX IF NOT EXISTS idx_records_template_disk ON records(template_id, answer_image_disk_name);
    CREATE INDEX IF NOT EXISTS idx_records_previous_result ON records(previous_result_id);

    CREATE TABLE IF NOT EXISTS record_heavy_payloads (
      record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
      model_calls_json TEXT,
      ocr_raw_jsonl TEXT,
      ocr_markdown_text TEXT,
      heavy_audit_json TEXT
    );
  `);
}

export function applyHistorySqlitePragmas(db: DatabaseSync): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA temp_store = MEMORY;");
  db.exec("PRAGMA cache_size = -32000;");
  db.exec("PRAGMA wal_autocheckpoint = 1000;");
  // Windows 下启用 mmap_size 会持有文件映射句柄导致坏库隔离 rename 或测试清理报 EBUSY/EPERM。
  if (process.platform !== "win32") {
    db.exec("PRAGMA mmap_size = 134217728;");
  }
}

export function safeTemplateStem(templateId: string): string {
  return /^[a-zA-Z0-9._-]+$/.test(templateId) && templateId !== "." && templateId !== ".." && !templateId.includes("..")
    ? templateId
    : createHash("sha256").update(templateId).digest("hex");
}

function resolveRecordsShardPath(dataDirectory: string, templateId: string, shardRelPath?: string): string {
  const resolvedRoot = path.resolve(dataDirectory, "history-records");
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
  return path.resolve(resolvedRoot, `${safeTemplateStem(templateId)}.json`);
}

function shardBackupPath(dataDirectory: string, templateId: string): string {
  return path.join(dataDirectory, "history-backups", "shards", `${safeTemplateStem(templateId)}.bak.json`);
}

function decodeShardRecords(text: string): StoredHistoryRecord[] {
  const parsed = JSON.parse(text) as StoredTemplateRecordsShard | StoredHistoryRecord[];
  const rawRecords = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.records)
      ? parsed.records
      : [];
  return rawRecords.map(migrateStoredRecord);
}

function readLegacyShardRecords(
  dataDirectory: string,
  template: StoredTemplate
): { records: StoredHistoryRecord[]; degraded: boolean; fingerprintParts: string[] } {
  const fingerprintParts: string[] = [];
  const inlineRecords = (template.records ?? []).map(migrateStoredRecord);

  if (!template.recordsShardFile) {
    return { records: inlineRecords, degraded: false, fingerprintParts };
  }

  const shardPath = resolveRecordsShardPath(dataDirectory, template.id, template.recordsShardFile);
  let shardRecords: StoredHistoryRecord[] | null = null;
  let shardDegraded = false;

  if (existsSync(shardPath)) {
    try {
      const info = statSync(shardPath, { bigint: true });
      fingerprintParts.push(`shard:${template.id}:${info.size}:${info.mtimeNs}`);
      shardRecords = decodeShardRecords(readFileSync(shardPath, "utf8"));
    } catch {
      const backupPath = shardBackupPath(dataDirectory, template.id);
      if (existsSync(backupPath)) {
        try {
          shardRecords = decodeShardRecords(readFileSync(backupPath, "utf8"));
          fingerprintParts.push(`shard-bak:${template.id}:${shardRecords.length}`);
        } catch {
          shardDegraded = true;
        }
      } else {
        shardDegraded = true;
      }
    }
  }

  if (inlineRecords.length > 0) {
    if (shardRecords && shardRecords.length > 0) {
      const seen = new Set(inlineRecords.map((item) => item.id));
      const merged = [...inlineRecords, ...shardRecords.filter((item) => !seen.has(item.id))];
      return { records: merged, degraded: false, fingerprintParts };
    }
    return { records: inlineRecords, degraded: false, fingerprintParts };
  }

  if (shardRecords) {
    return { records: shardRecords, degraded: false, fingerprintParts };
  }

  return { records: [], degraded: shardDegraded, fingerprintParts };
}

function readLegacyIndex(dataDirectory: string): {
  database: HistoryDatabase;
  recoveredFromIndexBackup: boolean;
  indexFingerprint: string;
} | null {
  const indexPath = path.join(dataDirectory, "history.json");
  const indexBackupPath = path.join(dataDirectory, "history-backups", "history.index.bak.json");
  const quarantineDirectory = path.join(dataDirectory, "history-quarantine");

  if (existsSync(indexPath)) {
    try {
      const info = statSync(indexPath, { bigint: true });
      const raw = readFileSync(indexPath, "utf8");
      const parsed = migrateHistoryDatabase(JSON.parse(raw) as HistoryDatabase);
      return {
        database: parsed,
        recoveredFromIndexBackup: false,
        indexFingerprint: `index:${info.size}:${info.mtimeNs}`
      };
    } catch (error) {
      if (existsSync(indexBackupPath)) {
        try {
          const rawCorrupted = readFileSync(indexPath, "utf8");
          mkdirSync(quarantineDirectory, { recursive: true });
          const quarantinedPath = path.join(
            quarantineDirectory,
            `history.${Date.now()}-${randomUUID().slice(0, 8)}.corrupt.json`
          );
          writeFileSync(quarantinedPath, rawCorrupted, "utf8");
        } catch {
          // Best-effort forensic copy of unreadable legacy index.
        }
        const backupRaw = readFileSync(indexBackupPath, "utf8");
        const parsed = migrateHistoryDatabase(JSON.parse(backupRaw) as HistoryDatabase);
        logEvent(
          "system",
          "storage",
          "legacy_index_recovered_for_sqlite_migration",
          "旧版 history.json 损坏，已从自动备份恢复并迁移至 SQLite WAL 数据库",
          {
            templateCount: parsed.templates.length,
            error: error instanceof Error ? error.message : String(error)
          },
          "warning"
        );
        return {
          database: parsed,
          recoveredFromIndexBackup: true,
          indexFingerprint: `index-bak:${parsed.templates.length}`
        };
      }
      throw error;
    }
  }

  if (existsSync(indexBackupPath)) {
    const backupRaw = readFileSync(indexBackupPath, "utf8");
    const parsed = migrateHistoryDatabase(JSON.parse(backupRaw) as HistoryDatabase);
    return {
      database: parsed,
      recoveredFromIndexBackup: true,
      indexFingerprint: `index-bak:${parsed.templates.length}`
    };
  }

  return null;
}

export function hasLegacyJsonHistory(dataDirectory: string): boolean {
  return existsSync(path.join(dataDirectory, "history.json"))
    || existsSync(path.join(dataDirectory, "history-backups", "history.index.bak.json"));
}

/**
 * 原子无损迁移旧版 `history.json`（及 `history-records/*.json`）至 SQLite WAL 数据库：
 * 1. 先在临时文件 `history.sqlite.<uuid>.migrating` 中单事务写入全部模板、去重评分标准快照、轻重分离记录与冷载荷；
 * 2. 每个模板的 `records` 按原数组倒序写入以分配递增 `seq`，确保最新记录 `seq` 最大、同毫秒次序与原 JSON 头插 100% 一致；
 * 3. 事务提交后强制执行 `PRAGMA quick_check(1)` 及模板数/总记录数/逐模板记录数全量校验；
 * 4. 校验通过后关闭临时库并原子重命名为 `history.sqlite`；
 * 5. **严禁删除或修改原有 `history.json` 与 `history-records/*.json`**，原地保留为只读安全备份。
 */
export function migrateLegacyJsonToSqliteFile(
  dataDirectory: string,
  targetSqlitePath: string
): LegacyJsonMigrationSummary {
  const startedAt = Date.now();
  const legacy = readLegacyIndex(dataDirectory);
  if (!legacy) {
    return {
      migrated: false,
      templateCount: 0,
      recordCount: 0,
      uniqueRubricSnapshots: 0,
      degradedShardTemplateIds: [],
      recoveredFromIndexBackup: false,
      durationMs: Date.now() - startedAt
    };
  }

  mkdirSync(path.dirname(targetSqlitePath), { recursive: true });
  const stagingPath = `${targetSqlitePath}.mig-${randomUUID().slice(0, 8)}`;
  const degradedShardTemplateIds: string[] = [];
  const fingerprintParts: string[] = [legacy.indexFingerprint];
  const expectedPerTemplateCounts = new Map<string, number>();

  const preparedTemplates: Array<{
    template: StoredTemplate;
    records: StoredHistoryRecord[];
  }> = [];

  for (const rawTemplate of legacy.database.templates) {
    const migratedRubric = migrateLegacyRubric(rawTemplate.rubric as LegacyRubric);
    const hydrated = readLegacyShardRecords(dataDirectory, rawTemplate);
    if (hydrated.degraded) {
      degradedShardTemplateIds.push(rawTemplate.id);
    }
    fingerprintParts.push(...hydrated.fingerprintParts);
    expectedPerTemplateCounts.set(rawTemplate.id, hydrated.records.length);
    preparedTemplates.push({
      template: {
        ...rawTemplate,
        rubric: migratedRubric
      },
      records: hydrated.records
    });
  }

  const db = new DatabaseSync(toSqliteSafePath(stagingPath));
  let totalImportedRecords = 0;
  let uniqueRubricSnapshots = 0;

  try {
    db.exec("PRAGMA journal_mode = DELETE;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA temp_store = MEMORY;");
    initializeHistorySqliteSchema(db);

    const insertMeta = db.prepare("INSERT OR REPLACE INTO history_meta (key, value) VALUES (?, ?)");
    const insertRubricSnapshot = db.prepare("INSERT OR IGNORE INTO rubric_snapshots (hash, rubric_json) VALUES (?, ?)");
    const insertTemplate = db.prepare(`
      INSERT INTO templates (
        id, sort_order, title, question_type, total_score, built_in,
        created_at, updated_at, question_text, reference_text,
        rubric_json, question_images_json, reference_images_json,
        image_storage_kind, grading_count, record_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRecord = db.prepare(`
      INSERT INTO records (
        id, seq, template_id, result_id, previous_result_id, duplicate_of_result_id,
        created_at, student_id, file_name, score, max_score, status,
        model_name, grading_pipeline, rubric_version, duration_ms,
        answer_image_disk_name, answer_image_sha256, answer_image_json,
        rubric_snapshot_hash, source_context_json, site_submission_json,
        human_review_json, artifacts_json, artifact_count, review_reasons_count, model_call_count,
        has_ocr_raw_jsonl, has_heavy_audit, summary_result_json, detail_result_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertHeavy = db.prepare(`
      INSERT INTO record_heavy_payloads (
        record_id, model_calls_json, ocr_raw_jsonl, ocr_markdown_text, heavy_audit_json
      ) VALUES (?, ?, ?, ?, ?)
    `);

    const seenRubricHashes = new Set<string>();
    const seenRecordIds = new Set<string>();
    let seqCounter = 0;

    db.exec("BEGIN IMMEDIATE;");
    try {
      for (let tplIdx = 0; tplIdx < preparedTemplates.length; tplIdx += 1) {
        const { template, records } = preparedTemplates[tplIdx]!;
        const dedupedRecords: StoredHistoryRecord[] = [];
        for (const rec of records) {
          if (seenRecordIds.has(rec.id)) continue;
          seenRecordIds.add(rec.id);
          dedupedRecords.push(rec);
        }
        expectedPerTemplateCounts.set(template.id, dedupedRecords.length);

        const gradingCount = countCurrentGradingResults(dedupedRecords.map((item) => item.result));
        insertTemplate.run(
          template.id,
          tplIdx + 1,
          template.title,
          template.rubric.questionType,
          template.totalScore,
          template.builtIn ? 1 : 0,
          template.createdAt,
          template.updatedAt,
          template.questionText,
          template.referenceText,
          JSON.stringify(template.rubric),
          JSON.stringify(template.questionImages ?? []),
          JSON.stringify(template.referenceImages ?? []),
          template.imageStorageKind ?? null,
          gradingCount,
          dedupedRecords.length
        );

        // 倒序写入保证原 JSON 头插数组 index=0（最新记录）获得最大 seq，同毫秒次序 100% 保真。
        for (let recIdx = dedupedRecords.length - 1; recIdx >= 0; recIdx -= 1) {
          const record = dedupedRecords[recIdx]!;
          seqCounter += 1;
          let rubricSnapshotHash: string | null = null;
          if (record.rubricSnapshot) {
            const hashed = hashRubricSnapshot(record.rubricSnapshot);
            rubricSnapshotHash = hashed.hash;
            if (!seenRubricHashes.has(hashed.hash)) {
              insertRubricSnapshot.run(hashed.hash, hashed.json);
              seenRubricHashes.add(hashed.hash);
            }
          }

          const split = splitRecordPayloads(record);
          insertRecord.run(
            record.id,
            seqCounter,
            template.id,
            record.result.id,
            record.result.previousResultId ?? null,
            record.result.duplicateOfResultId ?? null,
            record.createdAt,
            record.result.studentId,
            record.result.fileName,
            record.result.score,
            record.result.maxScore,
            record.result.status,
            record.result.modelName,
            record.result.gradingPipeline ?? null,
            record.result.rubricVersion,
            record.result.metrics?.durationMs ?? 0,
            record.answerImage.diskName,
            record.answerImage.sha256 ?? null,
            JSON.stringify(record.answerImage),
            rubricSnapshotHash,
            record.sourceContext !== undefined ? JSON.stringify(record.sourceContext) : null,
            record.siteSubmission !== undefined ? JSON.stringify(record.siteSubmission) : null,
            record.humanReview !== undefined ? JSON.stringify(record.humanReview) : null,
            record.artifacts !== undefined ? JSON.stringify(record.artifacts) : null,
            record.artifacts?.length ?? 0,
            record.result.reviewReasons?.length ?? 0,
            split.modelCallCount,
            split.hasOcrRawJsonl,
            split.hasHeavyAudit,
            split.summaryResultJson,
            split.detailResultJson
          );

          if (
            split.modelCallsJson !== null
            || split.ocrRawJsonl !== null
            || split.ocrMarkdownText !== null
            || split.heavyAuditJson !== null
          ) {
            insertHeavy.run(
              record.id,
              split.modelCallsJson,
              split.ocrRawJsonl,
              split.ocrMarkdownText,
              split.heavyAuditJson
            );
          }

          totalImportedRecords += 1;
        }
      }

      uniqueRubricSnapshots = seenRubricHashes.size;
      const legacyFingerprint = createHash("sha256").update(fingerprintParts.join("|")).digest("hex");
      insertMeta.run("schema_version", String(HISTORY_SQLITE_SCHEMA_VERSION));
      insertMeta.run("db_epoch", randomUUID());
      insertMeta.run("revision", "1");
      insertMeta.run("record_seq", String(seqCounter));
      insertMeta.run("migrated_from_json_at", new Date().toISOString());
      insertMeta.run("legacy_json_fingerprint", legacyFingerprint);
      db.exec("COMMIT;");
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure after error.
      }
      throw error;
    }

    // 强制落盘前完整性与逐模板计数校验
    const quickCheck = db.prepare("PRAGMA quick_check(1)").get() as { quick_check?: string } | undefined;
    if (quickCheck?.quick_check !== "ok") {
      throw new Error(`SQLite 迁移完整性校验失败：${quickCheck?.quick_check ?? "unknown"}`);
    }

    const actualTemplates = (db.prepare("SELECT COUNT(*) AS cnt FROM templates").get() as { cnt: number }).cnt;
    if (actualTemplates !== preparedTemplates.length) {
      throw new Error(`SQLite 迁移模板数量校验失败：期望 ${preparedTemplates.length}，实际 ${actualTemplates}`);
    }

    const actualRecords = (db.prepare("SELECT COUNT(*) AS cnt FROM records").get() as { cnt: number }).cnt;
    if (actualRecords !== totalImportedRecords) {
      throw new Error(`SQLite 迁移记录总数校验失败：期望 ${totalImportedRecords}，实际 ${actualRecords}`);
    }

    const perTemplateRows = db.prepare(
      "SELECT template_id, COUNT(*) AS cnt FROM records GROUP BY template_id"
    ).all() as Array<{ template_id: string; cnt: number }>;
    const actualByTemplate = new Map(perTemplateRows.map((row) => [row.template_id, row.cnt]));
    for (const [templateId, expectedCount] of expectedPerTemplateCounts.entries()) {
      const actualCount = actualByTemplate.get(templateId) ?? 0;
      if (actualCount !== expectedCount) {
        throw new Error(`模板 ${templateId} 迁移记录数不一致：期望 ${expectedCount}，实际 ${actualCount}`);
      }
    }

    db.close();

    // 清理可能残留的旧 WAL/SHM 后原子晋升为正式库文件
    rmSync(`${targetSqlitePath}-wal`, { force: true });
    rmSync(`${targetSqlitePath}-shm`, { force: true });
    renameSync(stagingPath, targetSqlitePath);

    const durationMs = Date.now() - startedAt;
    logEvent(
      "system",
      "storage",
      "sqlite_history_migrated",
      `已完成历史账本无损迁移至 SQLite WAL（${preparedTemplates.length} 个模板，${totalImportedRecords} 条记录，耗时 ${durationMs} ms；原 JSON 文件已原地只读保留）`,
      {
        templateCount: preparedTemplates.length,
        recordCount: totalImportedRecords,
        uniqueRubricSnapshots,
        degradedShardCount: degradedShardTemplateIds.length,
        recoveredFromIndexBackup: legacy.recoveredFromIndexBackup,
        durationMs
      },
      degradedShardTemplateIds.length > 0 ? "warning" : "success"
    );

    return {
      migrated: true,
      templateCount: preparedTemplates.length,
      recordCount: totalImportedRecords,
      uniqueRubricSnapshots,
      degradedShardTemplateIds,
      recoveredFromIndexBackup: legacy.recoveredFromIndexBackup,
      durationMs
    };
  } catch (error) {
    try {
      db.close();
    } catch {
      // Ignore close error on failed migration.
    }
    rmSync(stagingPath, { force: true });
    rmSync(`${stagingPath}-wal`, { force: true });
    rmSync(`${stagingPath}-shm`, { force: true });
    throw error;
  }
}
