import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type {
  AnswerSourceContext,
  GradingArtifact,
  GradingHistoryRecord,
  GradingRecordAuditDetail,
  GradingResult,
  GradingTemplateDetail,
  GradingTemplateSummary,
  HumanReviewRecord,
  ModelCallHistoryEntry,
  Rubric,
  SiteSubmissionRecord,
  TemplateImageStorageKind
} from "../shared/types.js";
import { isRecordPendingHumanReview } from "../shared/gradingPlatform.js";
import { collectSupersededRecordIds, selectEffectiveRecords } from "../shared/recordVersionChain.js";
import {
  applyHistorySqlitePragmas,
  hasLegacyJsonHistory,
  HISTORY_SQLITE_SCHEMA_VERSION,
  initializeHistorySqliteSchema,
  migrateLegacyJsonToSqliteFile,
  toSqliteSafePath
} from "./historyMigration.js";
import {
  buildAuditDetailResponse,
  buildSummaryArtifactsProjection,
  countCurrentGradingResults,
  hashRubricSnapshot,
  migrateLegacyRubric,
  normalizeLegacyReviewState,
  normalizeUploadedFileName,
  publicAsset,
  rehydrateFullResult,
  splitRecordPayloads,
  toTemplateSummaryFromMeta,
  type HeavyPayloadColumns,
  type LegacyRubric,
  type StoredAsset,
  type StoredHistoryRecord
} from "./historyPayloadCodec.js";
import { logEvent } from "./systemLog.js";

export interface SqliteHistoryOverview {
  revision: string;
  totalRecords: number;
  effectiveRecords: number;
  pendingReviewCount: number;
  completedCount: number;
  failedCount: number;
  templateCount: number;
}

export interface SqliteHistoryRecordRow {
  record: GradingHistoryRecord;
  templateId: string;
  templateTitle: string;
  templateBuiltIn?: boolean;
  templateUpdatedAt?: string;
  rubric: Rubric;
}

export interface SqliteHistoryRecordsQueryResult {
  records: SqliteHistoryRecordRow[];
  revision: string;
  totalAvailable: number;
  rubricsByTemplateId?: Record<string, Rubric>;
}

export interface SqliteAnalyticsRecordRow {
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

export interface SqliteAnalyticsTemplateRow {
  id: string;
  title: string;
  builtIn: boolean;
  createdAt: string;
  updatedAt: string;
  questionText: string;
  referenceText: string;
  questionImages: ReturnType<typeof publicAsset>[];
  referenceImages: ReturnType<typeof publicAsset>[];
  imageStorageKind?: TemplateImageStorageKind;
  rubric: Rubric;
  records: SqliteAnalyticsRecordRow[];
}

export interface SqliteStorageHealthReport {
  sqliteHealthy: boolean;
  integrityCheck: string;
  templateCount: number;
  recordCount: number;
  hasBackup: boolean;
  hasLegacyJsonBackup: boolean;
  degradedReason?: string;
}

export interface SqliteRecoveryResult {
  status: "healthy" | "recovered_from_backup" | "recovered_from_legacy_json" | "quarantined_reset";
  restoredTemplateCount: number;
  restoredRecordCount: number;
  quarantinedPath?: string;
}

interface TemplateDbRow {
  id: string;
  sort_order: number;
  title: string;
  question_type: string;
  total_score: number;
  built_in: number;
  created_at: string;
  updated_at: string;
  question_text: string;
  reference_text: string;
  rubric_json: string;
  question_images_json: string;
  reference_images_json: string;
  image_storage_kind: string | null;
  grading_count: number;
  record_count: number;
}

interface RecordSummaryJoinRow {
  id: string;
  seq: number;
  template_id: string;
  created_at: string;
  answer_image_json: string;
  source_context_json: string | null;
  site_submission_json: string | null;
  human_review_json: string | null;
  artifacts_json: string | null;
  artifact_count: number;
  model_call_count: number;
  has_ocr_raw_jsonl: number;
  has_heavy_audit: number;
  summary_result_json: string;
  template_title: string;
  template_built_in: number;
  template_updated_at: string;
  template_rubric_json: string;
}

interface RecordDetailJoinRow {
  id: string;
  seq: number;
  template_id: string;
  result_id: string;
  created_at: string;
  answer_image_json: string;
  rubric_snapshot_hash: string | null;
  source_context_json: string | null;
  site_submission_json: string | null;
  human_review_json: string | null;
  artifacts_json: string | null;
  artifact_count: number;
  model_call_count: number;
  has_ocr_raw_jsonl: number;
  has_heavy_audit: number;
  detail_result_json: string;
  ocr_raw_jsonl?: string | null;
  ocr_markdown_text?: string | null;
  heavy_audit_json?: string | null;
  template_title: string;
  template_built_in: number;
  template_updated_at: string;
  template_rubric_json: string;
}

interface RecordSingleTemplateRow {
  id: string;
  seq: number;
  result_id: string;
  created_at: string;
  answer_image_disk_name: string;
  answer_image_sha256: string | null;
  answer_image_json: string;
  rubric_snapshot_hash: string | null;
  source_context_json: string | null;
  site_submission_json: string | null;
  human_review_json: string | null;
  artifacts_json: string | null;
  artifact_count: number;
  model_call_count: number;
  has_ocr_raw_jsonl: number;
  has_heavy_audit: number;
  summary_result_json?: string;
  detail_result_json?: string;
  ocr_raw_jsonl?: string | null;
  ocr_markdown_text?: string | null;
  heavy_audit_json?: string | null;
}

const BACKUP_DEBOUNCE_MS = 1_500;

function isSqliteCorruptionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|malformed/i.test(message);
}

function parseTemplateRubric(rubricJson: string): Rubric {
  return migrateLegacyRubric(JSON.parse(rubricJson) as LegacyRubric);
}

function parseStoredAssets(json: string): StoredAsset[] {
  const parsed = JSON.parse(json) as StoredAsset[];
  return Array.isArray(parsed) ? parsed : [];
}

function parseOptionalJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  return JSON.parse(raw) as T;
}

function verifySqliteFileHealthy(filePath: string): { ok: boolean; reason: string; templateCount: number; recordCount: number } {
  if (!existsSync(filePath)) {
    return { ok: false, reason: "file_missing", templateCount: 0, recordCount: 0 };
  }
  let checkDb: DatabaseSync | null = null;
  try {
    checkDb = new DatabaseSync(toSqliteSafePath(filePath), { readOnly: true });
    const qc = checkDb.prepare("PRAGMA quick_check(1)").get() as { quick_check?: string } | undefined;
    if (qc?.quick_check !== "ok") {
      return { ok: false, reason: qc?.quick_check ?? "quick_check_failed", templateCount: 0, recordCount: 0 };
    }
    const meta = checkDb.prepare("SELECT value FROM history_meta WHERE key = 'schema_version'").get() as { value?: string } | undefined;
    if (!meta?.value) {
      return { ok: false, reason: "missing_schema_version", templateCount: 0, recordCount: 0 };
    }
    const templateCount = (checkDb.prepare("SELECT COUNT(*) AS cnt FROM templates").get() as { cnt: number }).cnt;
    const recordCount = (checkDb.prepare("SELECT COUNT(*) AS cnt FROM records").get() as { cnt: number }).cnt;
    return { ok: true, reason: "ok", templateCount, recordCount };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      templateCount: 0,
      recordCount: 0
    };
  } finally {
    try {
      checkDb?.close();
    } catch {
      // Ignore close error during verification.
    }
  }
}

export class HistorySqliteStore {
  readonly dataDirectory: string;
  readonly sqlitePath: string;
  readonly backupDirectory: string;
  readonly backupSqlitePath: string;
  readonly quarantineDirectory: string;

  private db: DatabaseSync | null = null;
  private initialized = false;
  private readonly ephemeralHandles: boolean;
  private rubricSnapshotCache = new Map<string, Rubric>();
  private overviewCache: SqliteHistoryOverview | null = null;
  private httpSummaryListCache: { key: string; revision: string; payload: string } | null = null;
  private backupTimer: ReturnType<typeof setTimeout> | null = null;
  private backupInFlight: Promise<void> | null = null;
  private backupPending = false;
  private closing = false;
  private writeBlockedDueToCorruption = false;

  constructor(dataDirectory: string) {
    this.dataDirectory = path.resolve(dataDirectory);
    this.sqlitePath = path.join(this.dataDirectory, "history.sqlite");
    this.backupDirectory = path.join(this.dataDirectory, "history-backups");
    this.backupSqlitePath = path.join(this.backupDirectory, "history.sqlite.bak");
    this.quarantineDirectory = path.join(this.dataDirectory, "history-quarantine");
    // Vitest 临时目录在 finally 中直接 rmSync 而不调用 closeHistoryStore()，Windows 下需操作后即释放句柄；
    // 生产运行态（Electron / API 服务）始终保持常驻 WAL 连接与 32 MiB 页缓存以获取亚毫秒读延迟。
    this.ephemeralHandles = Boolean(process.env.VITEST);
  }

  private fileStamp(): string {
    const statPart = (filePath: string): string => {
      try {
        const s = statSync(filePath, { bigint: true });
        return `${s.size}:${s.mtimeNs}`;
      } catch {
        return "0:0";
      }
    };
    return `${statPart(this.sqlitePath)}|${statPart(`${this.sqlitePath}-wal`)}`;
  }

  private invalidateMemoryCaches(): void {
    this.overviewCache = null;
    this.httpSummaryListCache = null;
  }

  private closeDatabaseHandleOnly(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors during recovery/teardown.
      }
      this.db = null;
    }
    this.rubricSnapshotCache.clear();
    this.invalidateMemoryCaches();
  }

  /**
   * 彻底清空异步备份并释放 SQLite 文件句柄（Windows 下清理临时目录或进程退出前必须调用）。
   */
  async close(options?: { flushBackup?: boolean }): Promise<void> {
    this.closing = true;
    if (this.backupTimer) {
      clearTimeout(this.backupTimer);
      this.backupTimer = null;
    }
    if (options?.flushBackup) {
      await this.flushBackup();
    } else {
      this.backupPending = false;
      if (this.backupInFlight) {
        await this.backupInFlight.catch(() => undefined);
      }
    }
    if (this.db) {
      try {
        this.db.exec("PRAGMA wal_checkpoint(PASSIVE);");
      } catch {
        // Ignore checkpoint error on teardown.
      }
    }
    this.closeDatabaseHandleOnly();
    this.closing = false;
  }

  private quarantineCorruptedFiles(): string {
    mkdirSync(this.quarantineDirectory, { recursive: true });
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const quarantinedBase = path.join(this.quarantineDirectory, `history.${stamp}.corrupt.sqlite`);
    if (existsSync(this.sqlitePath)) {
      renameSync(this.sqlitePath, quarantinedBase);
    }
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${this.sqlitePath}${suffix}`;
      if (existsSync(sidecar)) {
        try {
          renameSync(sidecar, `${quarantinedBase}${suffix}`);
        } catch {
          rmSync(sidecar, { force: true });
        }
      }
    }
    return quarantinedBase;
  }

  private tryOpenVerifiedConnection(): DatabaseSync {
    mkdirSync(this.dataDirectory, { recursive: true });

    const needsMigrationCheck = !existsSync(this.sqlitePath) || statSync(this.sqlitePath).size === 0;
    if (needsMigrationCheck && hasLegacyJsonHistory(this.dataDirectory)) {
      migrateLegacyJsonToSqliteFile(this.dataDirectory, this.sqlitePath);
    }

    const db = new DatabaseSync(toSqliteSafePath(this.sqlitePath));
    try {
      applyHistorySqlitePragmas(db);
      const qc = db.prepare("PRAGMA quick_check(1)").get() as { quick_check?: string } | undefined;
      if (qc?.quick_check !== "ok") {
        throw new Error(`SQLITE_CORRUPT: PRAGMA quick_check returned ${qc?.quick_check ?? "unknown"}`);
      }
      initializeHistorySqliteSchema(db);
      const existingVersion = db.prepare("SELECT value FROM history_meta WHERE key = 'schema_version'").get() as { value?: string } | undefined;
      if (!existingVersion?.value) {
        const upsertMeta = db.prepare("INSERT OR IGNORE INTO history_meta (key, value) VALUES (?, ?)");
        db.exec("BEGIN IMMEDIATE;");
        try {
          upsertMeta.run("schema_version", String(HISTORY_SQLITE_SCHEMA_VERSION));
          upsertMeta.run("db_epoch", randomUUID());
          upsertMeta.run("revision", "1");
          upsertMeta.run("record_seq", "0");
          db.exec("COMMIT;");
        } catch (metaError) {
          try {
            db.exec("ROLLBACK;");
          } catch {
            // Ignore rollback error.
          }
          throw metaError;
        }
      }
      this.writeBlockedDueToCorruption = false;
      this.initialized = true;
      return db;
    } catch (error) {
      try {
        db.close();
      } catch {
        // Ignore close error.
      }
      throw error;
    }
  }

  private openConnectionWithRecovery(options?: { allowAutoRecover?: boolean; readOnlyIfReady?: boolean }): DatabaseSync {
    const allowAutoRecover = options?.allowAutoRecover ?? true;
    const tryOpen = (): DatabaseSync => {
      if (options?.readOnlyIfReady && this.initialized && existsSync(this.sqlitePath)) {
        const ro = new DatabaseSync(toSqliteSafePath(this.sqlitePath), { readOnly: true });
        try {
          ro.exec("PRAGMA busy_timeout = 5000;");
          return ro;
        } catch (error) {
          try {
            ro.close();
          } catch {
            // Ignore.
          }
          throw error;
        }
      }
      return this.tryOpenVerifiedConnection();
    };

    try {
      return tryOpen();
    } catch (error) {
      if (!isSqliteCorruptionError(error)) {
        throw error;
      }
      this.writeBlockedDueToCorruption = true;
      if (!allowAutoRecover) {
        throw new Error(`历史数据库 history.sqlite 损坏，已中止写入以防覆盖历史数据：${error instanceof Error ? error.message : String(error)}`);
      }
      const recovered = this.recoverCorruptedDatabaseSync({ allowEmptyFallback: false });
      if (recovered.status === "recovered_from_backup" || recovered.status === "recovered_from_legacy_json") {
        return this.tryOpenVerifiedConnection();
      }
      throw error;
    }
  }

  private withDb<T>(
    mode: "read" | "write",
    fn: (db: DatabaseSync) => T,
    options?: { allowAutoRecover?: boolean }
  ): T {
    const allowAutoRecover = options?.allowAutoRecover ?? true;
    const executeOnce = (canRetryAfterRecover: boolean): T => {
      if (!this.ephemeralHandles) {
        if (!this.db) {
          this.db = this.openConnectionWithRecovery({ allowAutoRecover });
        }
        try {
          return fn(this.db);
        } catch (error) {
          if (!isSqliteCorruptionError(error)) throw error;
          this.closeDatabaseHandleOnly();
          this.writeBlockedDueToCorruption = true;
          if (!allowAutoRecover) {
            throw new Error(`历史数据库 history.sqlite 损坏，已中止写入以防覆盖历史数据：${error instanceof Error ? error.message : String(error)}`);
          }
          if (canRetryAfterRecover) {
            const recovered = this.recoverCorruptedDatabaseSync({ allowEmptyFallback: false });
            if (recovered.status === "recovered_from_backup" || recovered.status === "recovered_from_legacy_json") {
              return executeOnce(false);
            }
          }
          throw error;
        }
      }

      const db = this.openConnectionWithRecovery({
        allowAutoRecover,
        readOnlyIfReady: mode === "read"
      });
      try {
        return fn(db);
      } catch (error) {
        if (!isSqliteCorruptionError(error)) throw error;
        try {
          db.close();
        } catch {
          // Ignore close error on corrupt DB.
        }
        this.writeBlockedDueToCorruption = true;
        if (!allowAutoRecover) {
          throw new Error(`历史数据库 history.sqlite 损坏，已中止写入以防覆盖历史数据：${error instanceof Error ? error.message : String(error)}`);
        }
        if (canRetryAfterRecover) {
          const recovered = this.recoverCorruptedDatabaseSync({ allowEmptyFallback: false });
          if (recovered.status === "recovered_from_backup" || recovered.status === "recovered_from_legacy_json") {
            return executeOnce(false);
          }
        }
        throw error;
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close error in ephemeral test mode.
        }
      }
    };

    return executeOnce(true);
  }

  private recoverCorruptedDatabaseSync(options?: { allowEmptyFallback?: boolean }): SqliteRecoveryResult {
    this.closeDatabaseHandleOnly();

    if (existsSync(this.sqlitePath)) {
      const check = verifySqliteFileHealthy(this.sqlitePath);
      if (check.ok) {
        this.writeBlockedDueToCorruption = false;
        return {
          status: "healthy",
          restoredTemplateCount: check.templateCount,
          restoredRecordCount: check.recordCount
        };
      }
    }

    const quarantinedPath = existsSync(this.sqlitePath) ? this.quarantineCorruptedFiles() : undefined;

    // 1. 优先从热备 history-backups/history.sqlite.bak 恢复
    if (existsSync(this.backupSqlitePath)) {
      const backupCheck = verifySqliteFileHealthy(this.backupSqlitePath);
      if (backupCheck.ok) {
        const staging = `${this.sqlitePath}.${randomUUID()}.restore`;
        let src: DatabaseSync | null = null;
        try {
          src = new DatabaseSync(toSqliteSafePath(this.backupSqlitePath), { readOnly: true });
          // 复制备份文件到目标路径（使用纯 fs copy 避免异步 backup 阻塞同步恢复）
          src.close();
          src = null;
          copyFileSync(this.backupSqlitePath, staging);
          renameSync(staging, this.sqlitePath);
          this.writeBlockedDueToCorruption = false;
          logEvent(
            "system",
            "storage",
            "sqlite_recovered_from_backup",
            `history.sqlite 损坏已隔离并从自动热备无损恢复（${backupCheck.templateCount} 个模板，${backupCheck.recordCount} 条记录）`,
            { quarantinedPath, templateCount: backupCheck.templateCount, recordCount: backupCheck.recordCount },
            "warning"
          );
          return {
            status: "recovered_from_backup",
            restoredTemplateCount: backupCheck.templateCount,
            restoredRecordCount: backupCheck.recordCount,
            quarantinedPath
          };
        } catch {
          try {
            src?.close();
          } catch {
            // Ignore.
          }
          rmSync(staging, { force: true });
        }
      }
    }

    // 2. 次选从原地只读保留的旧版 JSON 备份无损重建
    if (hasLegacyJsonHistory(this.dataDirectory)) {
      const migrated = migrateLegacyJsonToSqliteFile(this.dataDirectory, this.sqlitePath);
      if (migrated.migrated) {
        this.writeBlockedDueToCorruption = false;
        logEvent(
          "system",
          "storage",
          "sqlite_recovered_from_legacy_json",
          `history.sqlite 损坏已隔离并从只读 JSON 备份重建（${migrated.templateCount} 个模板，${migrated.recordCount} 条记录）`,
          { quarantinedPath, templateCount: migrated.templateCount, recordCount: migrated.recordCount },
          "warning"
        );
        return {
          status: "recovered_from_legacy_json",
          restoredTemplateCount: migrated.templateCount,
          restoredRecordCount: migrated.recordCount,
          quarantinedPath
        };
      }
    }

    if (!options?.allowEmptyFallback) {
      throw new Error(
        `history.sqlite 损坏且已隔离至 ${quarantinedPath ?? this.quarantineDirectory}，但未找到可用热备或 JSON 备份，已中止空库重置`
      );
    }

    const freshDb = this.tryOpenVerifiedConnection();
    freshDb.close();
    this.writeBlockedDueToCorruption = false;
    logEvent(
      "system",
      "storage",
      "sqlite_quarantined_reset",
      "history.sqlite 损坏且无可用备份，已隔离坏库并初始化空库恢复写入能力",
      { quarantinedPath },
      "warning"
    );
    return {
      status: "quarantined_reset",
      restoredTemplateCount: 0,
      restoredRecordCount: 0,
      quarantinedPath
    };
  }

  /** 异步防抖热备（基于 node:sqlite 原生 online backup API，绝不阻塞主写路径）。 */
  private scheduleAsyncBackup(): void {
    if (this.closing) return;
    this.backupPending = true;
    // 测试临时目录模式下不挂后台定时器，避免与 finally rmSync 竞争；显式 flushBackup / createBackupNow 时落盘。
    if (this.ephemeralHandles) return;
    if (this.backupInFlight || this.backupTimer) return;
    this.backupTimer = setTimeout(() => {
      this.backupTimer = null;
      void this.drainAsyncBackup();
    }, BACKUP_DEBOUNCE_MS);
    this.backupTimer.unref?.();
  }

  private drainAsyncBackup(): Promise<void> {
    if (this.backupInFlight) return this.backupInFlight;
    if (!this.backupPending) return Promise.resolve();
    if (!this.ephemeralHandles && !this.db) return Promise.resolve();

    const run = (async () => {
      while (this.backupPending && !this.closing) {
        this.backupPending = false;
        let tempDb: DatabaseSync | null = null;
        const dbRef = this.db ?? (existsSync(this.sqlitePath) ? (tempDb = this.tryOpenVerifiedConnection()) : null);
        if (!dbRef) break;
        const staging = `${this.backupSqlitePath}.${randomUUID().slice(0, 8)}.tmp`;
        try {
          if (!existsSync(this.dataDirectory)) break;
          mkdirSync(this.backupDirectory, { recursive: true });
          await backup(dbRef, toSqliteSafePath(staging));
          const verified = verifySqliteFileHealthy(staging);
          if (verified.ok) {
            renameSync(staging, this.backupSqlitePath);
          } else {
            rmSync(staging, { force: true });
          }
        } catch {
          rmSync(staging, { force: true });
        } finally {
          if (tempDb) {
            try {
              tempDb.close();
            } catch {
              // Ignore.
            }
          }
        }
      }
    })().finally(() => {
      if (this.backupInFlight === run) {
        this.backupInFlight = null;
      }
    });

    this.backupInFlight = run;
    return run;
  }

  async flushBackup(): Promise<void> {
    if (this.backupTimer) {
      clearTimeout(this.backupTimer);
      this.backupTimer = null;
    }
    if (this.backupInFlight) {
      await this.backupInFlight.catch(() => undefined);
    }
    if (this.backupPending && (this.db || (this.ephemeralHandles && existsSync(this.sqlitePath)))) {
      const wasClosing = this.closing;
      this.closing = false;
      await this.drainAsyncBackup().catch(() => undefined);
      this.closing = wasClosing;
    }
  }

  /** 立即同步落盘一份已校验的 SQLite 热备（用于测试与关键节点）。 */
  async createBackupNow(): Promise<void> {
    this.withDb("read", () => undefined);
    this.backupPending = true;
    if (this.backupTimer) {
      clearTimeout(this.backupTimer);
      this.backupTimer = null;
    }
    if (this.backupInFlight) {
      await this.backupInFlight.catch(() => undefined);
    }
    await this.drainAsyncBackup();
  }

  private bumpRevisionInTransaction(db: DatabaseSync): string {
    const row = db.prepare("SELECT value FROM history_meta WHERE key = 'revision'").get() as { value?: string } | undefined;
    const nextRev = (Number(row?.value ?? "0") || 0) + 1;
    db.prepare("INSERT OR REPLACE INTO history_meta (key, value) VALUES ('revision', ?)").run(String(nextRev));
    return String(nextRev);
  }

  private allocateRecordSeqInTransaction(db: DatabaseSync): number {
    const row = db.prepare("SELECT value FROM history_meta WHERE key = 'record_seq'").get() as { value?: string } | undefined;
    const nextSeq = (Number(row?.value ?? "0") || 0) + 1;
    db.prepare("INSERT OR REPLACE INTO history_meta (key, value) VALUES ('record_seq', ?)").run(String(nextSeq));
    return nextSeq;
  }

  private recomputeTemplateCountsInTransaction(db: DatabaseSync, templateId: string): { gradingCount: number; recordCount: number } {
    const rows = db.prepare(
      "SELECT result_id, previous_result_id FROM records WHERE template_id = ?"
    ).all(templateId) as Array<{ result_id: string; previous_result_id: string | null }>;
    const gradingCount = countCurrentGradingResults(
      rows.map((r) => ({ id: r.result_id, previousResultId: r.previous_result_id ?? undefined }))
    );
    const recordCount = rows.length;
    db.prepare(
      "UPDATE templates SET grading_count = ?, record_count = ? WHERE id = ?"
    ).run(gradingCount, recordCount, templateId);
    return { gradingCount, recordCount };
  }

  private ensureRubricSnapshotInTransaction(db: DatabaseSync, rubric: Rubric): string {
    const { hash, json } = hashRubricSnapshot(rubric);
    db.prepare("INSERT OR IGNORE INTO rubric_snapshots (hash, rubric_json) VALUES (?, ?)").run(hash, json);
    return hash;
  }

  private loadRubricSnapshotByHash(db: DatabaseSync, hash: string | null): Rubric | undefined {
    if (!hash) return undefined;
    const cached = this.rubricSnapshotCache.get(hash);
    if (cached) return structuredClone(cached);
    const row = db.prepare("SELECT rubric_json FROM rubric_snapshots WHERE hash = ?").get(hash) as { rubric_json?: string } | undefined;
    if (!row?.rubric_json) return undefined;
    const parsed = parseTemplateRubric(row.rubric_json);
    if (this.rubricSnapshotCache.size > 256) {
      this.rubricSnapshotCache.clear();
    }
    this.rubricSnapshotCache.set(hash, parsed);
    return structuredClone(parsed);
  }

  private loadRubricSnapshotsMap(db: DatabaseSync): Map<string, Rubric> {
    const rows = db.prepare("SELECT hash, rubric_json FROM rubric_snapshots").all() as Array<{ hash: string; rubric_json: string }>;
    const map = new Map<string, Rubric>();
    for (const row of rows) {
      const cached = this.rubricSnapshotCache.get(row.hash);
      if (cached) {
        map.set(row.hash, cached);
      } else {
        const parsed = parseTemplateRubric(row.rubric_json);
        this.rubricSnapshotCache.set(row.hash, parsed);
        map.set(row.hash, parsed);
      }
    }
    return map;
  }

  private runInTransaction<T>(fn: (db: DatabaseSync) => T): T {
    if (this.writeBlockedDueToCorruption) {
      throw new Error("历史数据库处于损坏保护状态，已中止写入以防覆盖历史数据");
    }
    return this.withDb("write", (db) => {
      db.exec("BEGIN IMMEDIATE;");
      try {
        const result = fn(db);
        this.bumpRevisionInTransaction(db);
        db.exec("COMMIT;");
        this.invalidateMemoryCaches();
        this.scheduleAsyncBackup();
        return result;
      } catch (error) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback failure.
        }
        throw error;
      }
    }, { allowAutoRecover: false });
  }

  private readRevisionFromDb(db: DatabaseSync): string {
    const metaRows = db.prepare(
      "SELECT key, value FROM history_meta WHERE key IN ('db_epoch', 'revision')"
    ).all() as Array<{ key: string; value: string }>;
    let epoch = "default";
    let rev = "0";
    for (const row of metaRows) {
      if (row.key === "db_epoch") epoch = row.value;
      if (row.key === "revision") rev = row.value;
    }
    if (this.ephemeralHandles) {
      return `sqlite:${epoch}:${rev}:${this.fileStamp()}`;
    }
    const dv = db.prepare("PRAGMA data_version").get() as { data_version?: number } | undefined;
    return `sqlite:${epoch}:${rev}:${dv?.data_version ?? 0}`;
  }

  getRevision(): string {
    return this.withDb("read", (db) => this.readRevisionFromDb(db));
  }

  getOverview(): SqliteHistoryOverview {
    return this.withDb("read", (db) => {
      const revision = this.readRevisionFromDb(db);
      if (this.overviewCache?.revision === revision) {
        return { ...this.overviewCache };
      }
      const templateCount = (db.prepare("SELECT COUNT(*) AS cnt FROM templates").get() as { cnt: number }).cnt;
      const rows = db.prepare(`
        SELECT id, template_id, result_id, previous_result_id, duplicate_of_result_id,
               created_at, answer_image_sha256, score, status, review_reasons_count,
               source_context_json, human_review_json
        FROM records
        ORDER BY created_at DESC, seq DESC
      `).all() as Array<{
        id: string;
        template_id: string;
        result_id: string;
        previous_result_id: string | null;
        duplicate_of_result_id: string | null;
        created_at: string;
        answer_image_sha256: string | null;
        score: number;
        status: GradingResult["status"];
        review_reasons_count: number;
        source_context_json: string | null;
        human_review_json: string | null;
      }>;

      const byTemplate = new Map<string, Array<{
        id: string;
        createdAt: string;
        answerImageSha256?: string;
        sourceContext?: AnswerSourceContext;
        humanReview?: HumanReviewRecord;
        result: {
          id: string;
          score: number;
          status: GradingResult["status"];
          reviewReasons: string[];
          previousResultId?: string;
          duplicateOfResultId?: string;
        };
      }>>();

      for (const row of rows) {
        let bucket = byTemplate.get(row.template_id);
        if (!bucket) {
          bucket = [];
          byTemplate.set(row.template_id, bucket);
        }
        bucket.push({
          id: row.id,
          createdAt: row.created_at,
          ...(row.answer_image_sha256 ? { answerImageSha256: row.answer_image_sha256 } : {}),
          ...(row.source_context_json ? { sourceContext: JSON.parse(row.source_context_json) as AnswerSourceContext } : {}),
          ...(row.human_review_json ? { humanReview: JSON.parse(row.human_review_json) as HumanReviewRecord } : {}),
          result: {
            id: row.result_id,
            score: row.score,
            status: row.status,
            reviewReasons: row.review_reasons_count > 0 ? ["pending"] : [],
            ...(row.previous_result_id ? { previousResultId: row.previous_result_id } : {}),
            ...(row.duplicate_of_result_id ? { duplicateOfResultId: row.duplicate_of_result_id } : {})
          }
        });
      }

      let pendingReviewCount = 0;
      let completedCount = 0;
      let failedCount = 0;
      let effectiveRecords = 0;

      for (const templateRecords of byTemplate.values()) {
        const supersededIds = collectSupersededRecordIds(templateRecords);
        const effectiveSelection = selectEffectiveRecords(templateRecords);
        effectiveRecords += effectiveSelection.effectiveRecords.length;

        for (const rec of templateRecords) {
          if (supersededIds.has(rec.id)) continue;
          if (rec.result.status === "failed") {
            failedCount += 1;
          } else if (isRecordPendingHumanReview(rec as unknown as Pick<GradingHistoryRecord, "result" | "humanReview">)) {
            pendingReviewCount += 1;
          } else {
            completedCount += 1;
          }
        }
      }

      const overview: SqliteHistoryOverview = {
        revision,
        totalRecords: rows.length,
        effectiveRecords,
        pendingReviewCount,
        completedCount,
        failedCount,
        templateCount
      };
      this.overviewCache = overview;
      return { ...overview };
    });
  }

  inspectHealth(): SqliteStorageHealthReport {
    const hasBackup = existsSync(this.backupSqlitePath);
    const hasLegacyJsonBackup = hasLegacyJsonHistory(this.dataDirectory);
    try {
      return this.withDb("write", (db) => {
        const qc = db.prepare("PRAGMA quick_check(1)").get() as { quick_check?: string } | undefined;
        const integrity = qc?.quick_check ?? "unknown";
        const templateCount = (db.prepare("SELECT COUNT(*) AS cnt FROM templates").get() as { cnt: number }).cnt;
        const recordCount = (db.prepare("SELECT COUNT(*) AS cnt FROM records").get() as { cnt: number }).cnt;
        return {
          sqliteHealthy: integrity === "ok",
          integrityCheck: integrity,
          templateCount,
          recordCount,
          hasBackup,
          hasLegacyJsonBackup,
          ...(integrity !== "ok" ? { degradedReason: integrity } : {})
        };
      }, { allowAutoRecover: false });
    } catch (error) {
      return {
        sqliteHealthy: false,
        integrityCheck: "error",
        templateCount: 0,
        recordCount: 0,
        hasBackup,
        hasLegacyJsonBackup,
        degradedReason: error instanceof Error ? error.message : String(error)
      };
    }
  }

  recoverCorruptedDatabase(options?: { allowEmptyFallback?: boolean }): SqliteRecoveryResult {
    return this.recoverCorruptedDatabaseSync(options);
  }

  private templateRowToSummary(row: TemplateDbRow): GradingTemplateSummary {
    const questionImages = parseStoredAssets(row.question_images_json);
    const referenceImages = parseStoredAssets(row.reference_images_json);
    const rubricMeta = (() => {
      try {
        const parsed = JSON.parse(row.rubric_json) as Partial<Pick<Rubric, "subject" | "gradingParadigm" | "paperStyle">>;
        return {
          subject: parsed.subject,
          gradingParadigm: parsed.gradingParadigm,
          paperStyle: parsed.paperStyle
        };
      } catch {
        return {};
      }
    })();
    return toTemplateSummaryFromMeta({
      id: row.id,
      title: row.title,
      questionType: (row.question_type === "small" ? "small" : "large"),
      subject: rubricMeta.subject,
      gradingParadigm: rubricMeta.gradingParadigm,
      paperStyle: rubricMeta.paperStyle,
      totalScore: row.total_score,
      builtIn: row.built_in === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      gradingCount: row.grading_count,
      questionImages,
      referenceImages,
      imageStorageKind: (row.image_storage_kind as TemplateImageStorageKind | null) ?? undefined
    });
  }

  listTemplates(): GradingTemplateSummary[] {
    return this.withDb("read", (db) => {
      const rows = db.prepare(`
        SELECT id, sort_order, title, question_type, total_score, built_in,
               created_at, updated_at, question_text, reference_text,
               rubric_json, question_images_json, reference_images_json,
               image_storage_kind, grading_count, record_count
        FROM templates
        ORDER BY sort_order ASC
      `).all() as unknown as TemplateDbRow[];
      return rows.map((row) => this.templateRowToSummary(row));
    });
  }

  getTemplateRawMeta(templateId: string, options?: { allowAutoRecover?: boolean }): {
    id: string;
    title: string;
    totalScore: number;
    builtIn: boolean;
    createdAt: string;
    updatedAt: string;
    questionText: string;
    referenceText: string;
    rubric: Rubric;
    questionImages: StoredAsset[];
    referenceImages: StoredAsset[];
    imageStorageKind?: TemplateImageStorageKind;
    gradingCount: number;
    recordCount: number;
  } | null {
    return this.withDb("read", (db) => {
      const row = db.prepare(`
        SELECT id, sort_order, title, question_type, total_score, built_in,
               created_at, updated_at, question_text, reference_text,
               rubric_json, question_images_json, reference_images_json,
               image_storage_kind, grading_count, record_count
        FROM templates
        WHERE id = ?
      `).get(templateId) as TemplateDbRow | undefined;
      if (!row) return null;
      return {
        id: row.id,
        title: row.title,
        totalScore: row.total_score,
        builtIn: row.built_in === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        questionText: row.question_text,
        referenceText: row.reference_text,
        rubric: parseTemplateRubric(row.rubric_json),
        questionImages: parseStoredAssets(row.question_images_json),
        referenceImages: parseStoredAssets(row.reference_images_json),
        imageStorageKind: (row.image_storage_kind as TemplateImageStorageKind | null) ?? undefined,
        gradingCount: row.grading_count,
        recordCount: row.record_count
      };
    }, options);
  }

  getTemplateDetail(
    templateId: string,
    options?: { includeRecords?: "full" | "summary" | "none" }
  ): GradingTemplateDetail | null {
    return this.withDb("read", (db) => {
      const tplRow = db.prepare(`
        SELECT id, sort_order, title, question_type, total_score, built_in,
               created_at, updated_at, question_text, reference_text,
               rubric_json, question_images_json, reference_images_json,
               image_storage_kind, grading_count, record_count
        FROM templates
        WHERE id = ?
      `).get(templateId) as TemplateDbRow | undefined;
      if (!tplRow) return null;

      const summary = this.templateRowToSummary(tplRow);
      const rubric = parseTemplateRubric(tplRow.rubric_json);
      const questionImages = parseStoredAssets(tplRow.question_images_json).map(publicAsset);
      const referenceImages = parseStoredAssets(tplRow.reference_images_json).map(publicAsset);
      const includeMode = options?.includeRecords ?? "full";

      if (includeMode === "none") {
        return {
          ...summary,
          questionText: tplRow.question_text,
          referenceText: tplRow.reference_text,
          rubric,
          questionImages,
          referenceImages,
          records: [],
          recordCount: tplRow.record_count
        };
      }

      if (includeMode === "summary") {
        const recRows = db.prepare(`
          SELECT id, seq, result_id, created_at, answer_image_disk_name, answer_image_sha256,
                 answer_image_json, rubric_snapshot_hash, source_context_json, site_submission_json,
                 human_review_json, artifacts_json, artifact_count, model_call_count, has_ocr_raw_jsonl,
                 has_heavy_audit, summary_result_json
          FROM records
          WHERE template_id = ?
          ORDER BY seq DESC
        `).all(templateId) as unknown as RecordSingleTemplateRow[];

        const records = recRows.map((rec) => this.buildSummaryPublicRecord({
          id: rec.id,
          createdAt: rec.created_at,
          answerImageJson: rec.answer_image_json,
          sourceContextJson: rec.source_context_json,
          siteSubmissionJson: rec.site_submission_json,
          humanReviewJson: rec.human_review_json,
          artifactsJson: rec.artifacts_json,
          artifactCount: rec.artifact_count,
          omitArtifacts: false,
          modelCallCount: rec.model_call_count,
          hasOcrRawJsonl: rec.has_ocr_raw_jsonl,
          hasHeavyAudit: rec.has_heavy_audit,
          summaryResultJson: rec.summary_result_json!
        }));
        return {
          ...summary,
          questionText: tplRow.question_text,
          referenceText: tplRow.reference_text,
          rubric,
          questionImages,
          referenceImages,
          records,
          recordCount: tplRow.record_count
        };
      }

      const recRows = db.prepare(`
        SELECT r.id, r.seq, r.result_id, r.created_at, r.answer_image_disk_name, r.answer_image_sha256,
               r.answer_image_json, r.rubric_snapshot_hash, r.source_context_json, r.site_submission_json,
               r.human_review_json, r.artifacts_json, r.artifact_count, r.model_call_count, r.has_ocr_raw_jsonl,
               r.has_heavy_audit, r.detail_result_json,
               hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json
        FROM records r
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        WHERE r.template_id = ?
        ORDER BY r.seq DESC
      `).all(templateId) as unknown as RecordSingleTemplateRow[];

      const records = recRows.map((rec) => this.buildDetailPublicRecord(db, {
        id: rec.id,
        createdAt: rec.created_at,
        answerImageJson: rec.answer_image_json,
        rubricSnapshotHash: rec.rubric_snapshot_hash,
        sourceContextJson: rec.source_context_json,
        siteSubmissionJson: rec.site_submission_json,
        humanReviewJson: rec.human_review_json,
        artifactsJson: rec.artifacts_json,
        artifactCount: rec.artifact_count,
        modelCallCount: rec.model_call_count,
        hasOcrRawJsonl: rec.has_ocr_raw_jsonl,
        hasHeavyAudit: rec.has_heavy_audit,
        detailResultJson: rec.detail_result_json!,
        heavy: {
          ocr_raw_jsonl: rec.ocr_raw_jsonl ?? null,
          ocr_markdown_text: rec.ocr_markdown_text ?? null,
          heavy_audit_json: rec.heavy_audit_json ?? null
        }
      }, false));

      return {
        ...summary,
        questionText: tplRow.question_text,
        referenceText: tplRow.reference_text,
        rubric,
        questionImages,
        referenceImages,
        records,
        recordCount: tplRow.record_count
      };
    });
  }

  private buildSummaryPublicRecord(input: {
    id: string;
    createdAt: string;
    answerImageJson: string;
    sourceContextJson: string | null;
    siteSubmissionJson: string | null;
    humanReviewJson: string | null;
    artifactsJson: string | null;
    artifactCount: number;
    omitArtifacts: boolean;
    modelCallCount: number;
    hasOcrRawJsonl: number;
    hasHeavyAudit: number;
    summaryResultJson: string;
  }): GradingHistoryRecord {
    const answerImage = publicAsset(JSON.parse(input.answerImageJson) as StoredAsset);
    const artifacts = input.omitArtifacts
      ? undefined
      : buildSummaryArtifactsProjection(parseOptionalJson<GradingArtifact[]>(input.artifactsJson));
    const sourceContext = parseOptionalJson<AnswerSourceContext>(input.sourceContextJson);
    const siteSubmission = parseOptionalJson<SiteSubmissionRecord>(input.siteSubmissionJson);
    const humanReview = parseOptionalJson<HumanReviewRecord>(input.humanReviewJson);
    const result = JSON.parse(input.summaryResultJson) as GradingResult;
    return {
      id: input.id,
      createdAt: input.createdAt,
      answerImage,
      result,
      modelCallCount: input.modelCallCount,
      artifactCount: input.artifactCount,
      ...(artifacts !== undefined ? { artifacts } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {}),
      ...(siteSubmission !== undefined ? { siteSubmission } : {}),
      ...(humanReview !== undefined ? { humanReview } : {}),
      hasCachedOcrReplay: input.hasOcrRawJsonl === 1,
      hasHeavyAudit: input.hasHeavyAudit === 1
    };
  }

  private buildDetailPublicRecord(
    db: DatabaseSync,
    input: {
      id: string;
      createdAt: string;
      answerImageJson: string;
      rubricSnapshotHash: string | null;
      sourceContextJson: string | null;
      siteSubmissionJson: string | null;
      humanReviewJson: string | null;
      artifactsJson: string | null;
      artifactCount: number;
      modelCallCount: number;
      hasOcrRawJsonl: number;
      hasHeavyAudit: number;
      detailResultJson: string;
      heavy?: HeavyPayloadColumns | null;
    },
    lightDetail: boolean
  ): GradingHistoryRecord {
    const answerImage = publicAsset(JSON.parse(input.answerImageJson) as StoredAsset);
    const rawDetailResult = JSON.parse(input.detailResultJson) as GradingResult;
    const hydratedResult = lightDetail ? rawDetailResult : rehydrateFullResult(rawDetailResult, input.heavy);
    const normalizedResult = normalizeLegacyReviewState({
      ...hydratedResult,
      fileName: normalizeUploadedFileName(hydratedResult.fileName)
    });
    const rubricSnapshot = this.loadRubricSnapshotByHash(db, input.rubricSnapshotHash);
    const artifacts = parseOptionalJson<GradingArtifact[]>(input.artifactsJson);
    const sourceContext = parseOptionalJson<AnswerSourceContext>(input.sourceContextJson);
    const siteSubmission = parseOptionalJson<SiteSubmissionRecord>(input.siteSubmissionJson);
    const humanReview = parseOptionalJson<HumanReviewRecord>(input.humanReviewJson);

    return {
      id: input.id,
      createdAt: input.createdAt,
      answerImage,
      result: normalizedResult,
      ...(rubricSnapshot ? { rubricSnapshot } : {}),
      modelCallCount: input.modelCallCount,
      artifactCount: artifacts?.length ?? input.artifactCount,
      ...(artifacts !== undefined ? { artifacts } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {}),
      ...(siteSubmission !== undefined ? { siteSubmission } : {}),
      ...(humanReview !== undefined ? { humanReview } : {}),
      hasCachedOcrReplay: input.hasOcrRawJsonl === 1,
      hasHeavyAudit: input.hasHeavyAudit === 1
    };
  }

  findRecordRow(
    recordId: string,
    options?: { lightDetail?: boolean }
  ): { row: SqliteHistoryRecordRow; revision: string } | null {
    return this.withDb("read", (db) => {
      const revision = this.readRevisionFromDb(db);
      const lightDetail = options?.lightDetail === true;
      const sql = lightDetail
        ? `
          SELECT r.id, r.seq, r.template_id, r.result_id, r.created_at, r.answer_image_json,
                 r.rubric_snapshot_hash, r.source_context_json, r.site_submission_json,
                 r.human_review_json, r.artifacts_json, r.artifact_count, r.model_call_count,
                 r.has_ocr_raw_jsonl, r.has_heavy_audit, r.detail_result_json,
                 t.title AS template_title, t.built_in AS template_built_in,
                 t.updated_at AS template_updated_at, t.rubric_json AS template_rubric_json
          FROM records r
          INNER JOIN templates t ON t.id = r.template_id
          WHERE r.id = ? OR r.result_id = ?
          ORDER BY r.seq DESC
          LIMIT 1
        `
        : `
          SELECT r.id, r.seq, r.template_id, r.result_id, r.created_at, r.answer_image_json,
                 r.rubric_snapshot_hash, r.source_context_json, r.site_submission_json,
                 r.human_review_json, r.artifacts_json, r.artifact_count, r.model_call_count,
                 r.has_ocr_raw_jsonl, r.has_heavy_audit, r.detail_result_json,
                 hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json,
                 t.title AS template_title, t.built_in AS template_built_in,
                 t.updated_at AS template_updated_at, t.rubric_json AS template_rubric_json
          FROM records r
          INNER JOIN templates t ON t.id = r.template_id
          LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
          WHERE r.id = ? OR r.result_id = ?
          ORDER BY r.seq DESC
          LIMIT 1
        `;

      const row = db.prepare(sql).get(recordId, recordId) as RecordDetailJoinRow | undefined;
      if (!row) return null;

      const record = this.buildDetailPublicRecord(db, {
        id: row.id,
        createdAt: row.created_at,
        answerImageJson: row.answer_image_json,
        rubricSnapshotHash: row.rubric_snapshot_hash,
        sourceContextJson: row.source_context_json,
        siteSubmissionJson: row.site_submission_json,
        humanReviewJson: row.human_review_json,
        artifactsJson: row.artifacts_json,
        artifactCount: row.artifact_count,
        modelCallCount: row.model_call_count,
        hasOcrRawJsonl: row.has_ocr_raw_jsonl,
        hasHeavyAudit: row.has_heavy_audit,
        detailResultJson: row.detail_result_json,
        heavy: lightDetail
          ? null
          : {
              ocr_raw_jsonl: row.ocr_raw_jsonl ?? null,
              ocr_markdown_text: row.ocr_markdown_text ?? null,
              heavy_audit_json: row.heavy_audit_json ?? null
            }
      }, lightDetail);

      const templateRubric = parseTemplateRubric(row.template_rubric_json);
      const effectiveRubric = record.rubricSnapshot ? structuredClone(record.rubricSnapshot) : templateRubric;

      return {
        revision,
        row: {
          record,
          templateId: row.template_id,
          templateTitle: row.template_title,
          templateBuiltIn: row.template_built_in === 1,
          templateUpdatedAt: row.template_updated_at,
          rubric: effectiveRubric
        }
      };
    });
  }

  /**
   * 专为 HTTP 列表摘要路径提供的预序列化 JSON 字符串缓存：
   * 命中同 `revision` 时零解析/零序列化直接透传，同时不影响 TS 调用方的对象隔离性。
   */
  getSerializedHttpSummaryList(options: {
    limit: number;
    offset: number;
    templateId?: string;
    dedupeRubrics: boolean;
  }): string {
    const revision = this.getRevision();
    const cacheKey = `${options.templateId ?? "*"}|${options.limit}|${options.offset}|${options.dedupeRubrics ? 1 : 0}`;
    if (
      this.httpSummaryListCache
      && this.httpSummaryListCache.revision === revision
      && this.httpSummaryListCache.key === cacheKey
    ) {
      return this.httpSummaryListCache.payload;
    }

    const result = this.queryRecordsSnapshot({
      limit: options.limit,
      offset: options.offset,
      summaryOnly: true,
      templateId: options.templateId,
      dedupeRubrics: options.dedupeRubrics
    });

    const serializedBody = options.dedupeRubrics
      ? JSON.stringify({
          records: result.records.map(({ rubric: _omitted, ...rest }) => rest),
          revision: result.revision,
          total: result.records.length,
          totalAvailable: result.totalAvailable,
          rubricsByTemplateId: result.rubricsByTemplateId ?? {}
        })
      : JSON.stringify({
          records: result.records,
          revision: result.revision,
          total: result.records.length,
          totalAvailable: result.totalAvailable
        });

    this.httpSummaryListCache = { key: cacheKey, revision: result.revision, payload: serializedBody };
    return serializedBody;
  }

  queryRecordsSnapshot(options: {
    limit: number;
    offset?: number;
    summaryOnly: boolean;
    recordId?: string;
    templateId?: string;
    lightDetail?: boolean;
    dedupeRubrics?: boolean;
  }): SqliteHistoryRecordsQueryResult {
    if (options.recordId) {
      const found = this.findRecordRow(options.recordId, { lightDetail: options.lightDetail });
      if (!found) {
        return { records: [], revision: this.getRevision(), totalAvailable: 0 };
      }
      return {
        records: [found.row],
        revision: found.revision,
        totalAvailable: 1
      };
    }

    return this.withDb("read", (db) => {
      const revision = this.readRevisionFromDb(db);
      const limit = options.limit > 0 ? Math.min(options.limit, 10_000) : 0;
      const offset = Math.max(0, options.offset ?? 0);
      const hasTemplateFilter = Boolean(options.templateId);
      const whereClause = hasTemplateFilter ? "WHERE r.template_id = ?" : "";
      const countParams = hasTemplateFilter ? [options.templateId!] : [];

      const totalAvailable = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM records r ${whereClause}`).get(...countParams) as { cnt: number }
      ).cnt;

      const paginationClause = limit > 0
        ? "LIMIT ? OFFSET ?"
        : offset > 0
          ? "LIMIT -1 OFFSET ?"
          : "";
      const queryParams: Array<string | number> = [...countParams];
      if (limit > 0) {
        queryParams.push(limit, offset);
      } else if (offset > 0) {
        queryParams.push(offset);
      }

      if (options.summaryOnly) {
        const omitArtifacts = options.dedupeRubrics === true;
        const rows = db.prepare(`
          SELECT r.id, r.seq, r.template_id, r.created_at, r.answer_image_json,
                 r.source_context_json, r.site_submission_json, r.human_review_json,
                 ${omitArtifacts ? "NULL AS artifacts_json" : "r.artifacts_json"},
                 r.artifact_count, r.model_call_count, r.has_ocr_raw_jsonl, r.has_heavy_audit,
                 r.summary_result_json,
                 t.title AS template_title, t.built_in AS template_built_in,
                 t.updated_at AS template_updated_at, t.rubric_json AS template_rubric_json
          FROM records r
          INNER JOIN templates t ON t.id = r.template_id
          ${whereClause}
          ORDER BY r.created_at DESC, r.seq DESC
          ${paginationClause}
        `).all(...queryParams) as unknown as RecordSummaryJoinRow[];

        const rubricsByTemplateId: Record<string, Rubric> = {};
        const parsedTemplateRubrics = new Map<string, Rubric>();
        const mapped: SqliteHistoryRecordRow[] = rows.map((row) => {
          let tplRubric = parsedTemplateRubrics.get(row.template_id);
          if (!tplRubric) {
            tplRubric = parseTemplateRubric(row.template_rubric_json);
            parsedTemplateRubrics.set(row.template_id, tplRubric);
            rubricsByTemplateId[row.template_id] = tplRubric;
          }
          return {
            record: this.buildSummaryPublicRecord({
              id: row.id,
              createdAt: row.created_at,
              answerImageJson: row.answer_image_json,
              sourceContextJson: row.source_context_json,
              siteSubmissionJson: row.site_submission_json,
              humanReviewJson: row.human_review_json,
              artifactsJson: row.artifacts_json,
              artifactCount: row.artifact_count,
              omitArtifacts,
              modelCallCount: row.model_call_count,
              hasOcrRawJsonl: row.has_ocr_raw_jsonl,
              hasHeavyAudit: row.has_heavy_audit,
              summaryResultJson: row.summary_result_json
            }),
            templateId: row.template_id,
            templateTitle: row.template_title,
            templateBuiltIn: row.template_built_in === 1,
            templateUpdatedAt: row.template_updated_at,
            rubric: options.dedupeRubrics ? tplRubric : structuredClone(tplRubric)
          };
        });

        return {
          records: mapped,
          revision,
          totalAvailable,
          ...(options.dedupeRubrics ? { rubricsByTemplateId } : {})
        };
      }

      const rows = db.prepare(`
        SELECT r.id, r.seq, r.template_id, r.result_id, r.created_at, r.answer_image_json,
               r.rubric_snapshot_hash, r.source_context_json, r.site_submission_json,
               r.human_review_json, r.artifacts_json, r.artifact_count, r.model_call_count,
               r.has_ocr_raw_jsonl, r.has_heavy_audit, r.detail_result_json,
               hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json,
               t.title AS template_title, t.built_in AS template_built_in,
               t.updated_at AS template_updated_at, t.rubric_json AS template_rubric_json
        FROM records r
        INNER JOIN templates t ON t.id = r.template_id
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        ${whereClause}
        ORDER BY r.created_at DESC, r.seq DESC
        ${paginationClause}
      `).all(...queryParams) as unknown as RecordDetailJoinRow[];

      const parsedTemplateRubrics = new Map<string, Rubric>();
      const mapped: SqliteHistoryRecordRow[] = rows.map((row) => {
        let tplRubric = parsedTemplateRubrics.get(row.template_id);
        if (!tplRubric) {
          tplRubric = parseTemplateRubric(row.template_rubric_json);
          parsedTemplateRubrics.set(row.template_id, tplRubric);
        }
        const record = this.buildDetailPublicRecord(db, {
          id: row.id,
          createdAt: row.created_at,
          answerImageJson: row.answer_image_json,
          rubricSnapshotHash: row.rubric_snapshot_hash,
          sourceContextJson: row.source_context_json,
          siteSubmissionJson: row.site_submission_json,
          humanReviewJson: row.human_review_json,
          artifactsJson: row.artifacts_json,
          artifactCount: row.artifact_count,
          modelCallCount: row.model_call_count,
          hasOcrRawJsonl: row.has_ocr_raw_jsonl,
          hasHeavyAudit: row.has_heavy_audit,
          detailResultJson: row.detail_result_json,
          heavy: {
            ocr_raw_jsonl: row.ocr_raw_jsonl ?? null,
            ocr_markdown_text: row.ocr_markdown_text ?? null,
            heavy_audit_json: row.heavy_audit_json ?? null
          }
        }, false);

        return {
          record,
          templateId: row.template_id,
          templateTitle: row.template_title,
          templateBuiltIn: row.template_built_in === 1,
          templateUpdatedAt: row.template_updated_at,
          rubric: record.rubricSnapshot ? structuredClone(record.rubricSnapshot) : structuredClone(tplRubric)
        };
      });

      return { records: mapped, revision, totalAvailable };
    });
  }

  /**
   * 严分「记录不存在 → null（HTTP 404）」与「记录存在但无调用 → "[]"（HTTP 200）」。
   */
  getModelCallsRawJson(recordId: string): string | null {
    return this.withDb("read", (db) => {
      const row = db.prepare(`
        SELECT r.id, hp.model_calls_json
        FROM records r
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        WHERE r.id = ? OR r.result_id = ?
        ORDER BY r.seq DESC
        LIMIT 1
      `).get(recordId, recordId) as { id: string; model_calls_json: string | null } | undefined;
      if (!row) return null;
      return row.model_calls_json ?? "[]";
    });
  }

  getModelCalls(recordId: string): ModelCallHistoryEntry[] | null {
    const raw = this.getModelCallsRawJson(recordId);
    if (raw === null) return null;
    return JSON.parse(raw) as ModelCallHistoryEntry[];
  }

  getArtifacts(recordId: string): GradingArtifact[] | null {
    return this.withDb("read", (db) => {
      const row = db.prepare(`
        SELECT id, artifacts_json
        FROM records
        WHERE id = ? OR result_id = ?
        ORDER BY seq DESC
        LIMIT 1
      `).get(recordId, recordId) as { id: string; artifacts_json: string | null } | undefined;
      if (!row) return null;
      return row.artifacts_json ? (JSON.parse(row.artifacts_json) as GradingArtifact[]) : [];
    });
  }

  getAuditDetail(recordId: string): GradingRecordAuditDetail | null {
    return this.withDb("read", (db) => {
      const row = db.prepare(`
        SELECT r.id, r.result_id, r.has_ocr_raw_jsonl, r.detail_result_json,
               hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json
        FROM records r
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        WHERE r.id = ? OR r.result_id = ?
        ORDER BY r.seq DESC
        LIMIT 1
      `).get(recordId, recordId) as {
        id: string;
        result_id: string;
        has_ocr_raw_jsonl: number;
        detail_result_json: string;
        ocr_raw_jsonl: string | null;
        ocr_markdown_text: string | null;
        heavy_audit_json: string | null;
      } | undefined;
      if (!row) return null;

      return buildAuditDetailResponse({
        recordId: row.id,
        resultId: row.result_id,
        hasOcrRawJsonl: row.has_ocr_raw_jsonl === 1,
        detailResult: JSON.parse(row.detail_result_json) as GradingResult,
        heavy: {
          ocr_raw_jsonl: row.ocr_raw_jsonl,
          ocr_markdown_text: row.ocr_markdown_text,
          heavy_audit_json: row.heavy_audit_json
        }
      });
    });
  }

  getRegradeRecordLookup(
    templateId: string,
    resultOrRecordId: string,
    options?: { allowAutoRecover?: boolean }
  ): {
    template: NonNullable<ReturnType<HistorySqliteStore["getTemplateRawMeta"]>>;
    record: {
      id: string;
      resultId: string;
      studentId: string;
      answerImage: StoredAsset;
      rubricSnapshot?: Rubric;
      sourceContext?: AnswerSourceContext;
      ocrAudit?: GradingResult["ocrAudit"];
    };
  } | null {
    const template = this.getTemplateRawMeta(templateId, options);
    if (!template) return null;
    return this.withDb("read", (db) => {
      const row = db.prepare(`
        SELECT r.id, r.result_id, r.student_id, r.answer_image_json, r.rubric_snapshot_hash,
               r.source_context_json, r.detail_result_json,
               hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json
        FROM records r
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        WHERE r.template_id = ? AND (r.result_id = ? OR r.id = ?)
        ORDER BY r.seq DESC
        LIMIT 1
      `).get(templateId, resultOrRecordId, resultOrRecordId) as {
        id: string;
        result_id: string;
        student_id: string;
        answer_image_json: string;
        rubric_snapshot_hash: string | null;
        source_context_json: string | null;
        detail_result_json: string;
        ocr_raw_jsonl: string | null;
        ocr_markdown_text: string | null;
        heavy_audit_json: string | null;
      } | undefined;
      if (!row) return null;

      const fullResult = rehydrateFullResult(JSON.parse(row.detail_result_json) as GradingResult, {
        ocr_raw_jsonl: row.ocr_raw_jsonl,
        ocr_markdown_text: row.ocr_markdown_text,
        heavy_audit_json: row.heavy_audit_json
      });

      return {
        template,
        record: {
          id: row.id,
          resultId: row.result_id,
          studentId: row.student_id,
          answerImage: JSON.parse(row.answer_image_json) as StoredAsset,
          rubricSnapshot: this.loadRubricSnapshotByHash(db, row.rubric_snapshot_hash),
          sourceContext: parseOptionalJson<AnswerSourceContext>(row.source_context_json),
          ocrAudit: fullResult.ocrAudit
        }
      };
    });
  }

  findDuplicateResultId(templateId: string, studentId: string, rubricVersion: number, answerHash: string): string | undefined {
    return this.withDb("read", (db) => {
      const row = db.prepare(`
        SELECT result_id
        FROM records
        WHERE template_id = ? AND student_id = ? AND rubric_version = ? AND answer_image_sha256 = ?
        ORDER BY seq DESC
        LIMIT 1
      `).get(templateId, studentId, rubricVersion, answerHash) as { result_id?: string } | undefined;
      return row?.result_id;
    });
  }

  insertTemplate(input: {
    id: string;
    title: string;
    totalScore: number;
    builtIn: boolean;
    createdAt: string;
    updatedAt: string;
    questionText: string;
    referenceText: string;
    rubric: Rubric;
    questionImages: StoredAsset[];
    referenceImages: StoredAsset[];
    imageStorageKind?: TemplateImageStorageKind;
    position: "prepend" | "append";
  }): GradingTemplateSummary {
    return this.runInTransaction((db) => {
      const bounds = db.prepare("SELECT MIN(sort_order) AS min_ord, MAX(sort_order) AS max_ord FROM templates").get() as {
        min_ord: number | null;
        max_ord: number | null;
      };
      const sortOrder = input.position === "prepend"
        ? (bounds.min_ord !== null ? bounds.min_ord - 1 : 0)
        : (bounds.max_ord !== null ? bounds.max_ord + 1 : 1);

      const migratedRubric = migrateLegacyRubric(input.rubric as LegacyRubric);
      db.prepare(`
        INSERT INTO templates (
          id, sort_order, title, question_type, total_score, built_in,
          created_at, updated_at, question_text, reference_text,
          rubric_json, question_images_json, reference_images_json,
          image_storage_kind, grading_count, record_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
      `).run(
        input.id,
        sortOrder,
        input.title,
        migratedRubric.questionType,
        input.totalScore,
        input.builtIn ? 1 : 0,
        input.createdAt,
        input.updatedAt,
        input.questionText,
        input.referenceText,
        JSON.stringify(migratedRubric),
        JSON.stringify(input.questionImages),
        JSON.stringify(input.referenceImages),
        input.imageStorageKind ?? null
      );

      return toTemplateSummaryFromMeta({
        id: input.id,
        title: input.title,
        questionType: migratedRubric.questionType,
        subject: migratedRubric.subject,
        gradingParadigm: migratedRubric.gradingParadigm,
        paperStyle: migratedRubric.paperStyle,
        totalScore: input.totalScore,
        builtIn: input.builtIn,
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
        gradingCount: 0,
        questionImages: input.questionImages,
        referenceImages: input.referenceImages,
        imageStorageKind: input.imageStorageKind
      });
    });
  }

  upgradeBuiltInTemplate(input: {
    id: string;
    title: string;
    totalScore: number;
    questionText: string;
    referenceText: string;
    rubric: Rubric;
    imageStorageKind: TemplateImageStorageKind;
    updatedAt: string;
  }): GradingTemplateSummary {
    return this.runInTransaction((db) => {
      const migratedRubric = migrateLegacyRubric(input.rubric as LegacyRubric);
      db.prepare("DELETE FROM records WHERE template_id = ?").run(input.id);
      db.prepare(`
        UPDATE templates
        SET title = ?, total_score = ?, question_type = ?, question_text = ?, reference_text = ?,
            rubric_json = ?, image_storage_kind = ?, updated_at = ?, grading_count = 0, record_count = 0
        WHERE id = ?
      `).run(
        input.title,
        input.totalScore,
        migratedRubric.questionType,
        input.questionText,
        input.referenceText,
        JSON.stringify(migratedRubric),
        input.imageStorageKind,
        input.updatedAt,
        input.id
      );
      const updated = db.prepare("SELECT * FROM templates WHERE id = ?").get(input.id) as unknown as TemplateDbRow;
      return this.templateRowToSummary(updated);
    });
  }

  updateTemplateMaterialsInDb(input: {
    templateId: string;
    questionText: string;
    referenceText: string;
    rubric: Rubric;
    questionImages: StoredAsset[];
    updatedAt: string;
  }): void {
    this.runInTransaction((db) => {
      const migratedRubric = migrateLegacyRubric(input.rubric as LegacyRubric);
      db.prepare(`
        UPDATE templates
        SET question_text = ?, reference_text = ?, rubric_json = ?,
            question_images_json = ?, reference_images_json = '[]',
            image_storage_kind = 'figures_only', updated_at = ?
        WHERE id = ?
      `).run(
        input.questionText,
        input.referenceText,
        JSON.stringify(migratedRubric),
        JSON.stringify(input.questionImages),
        input.updatedAt,
        input.templateId
      );
    });
  }

  updateTemplateRubricInDb(input: {
    templateId: string;
    previousRubric: Rubric;
    nextRubric: Rubric;
    updatedAt: string;
  }): { summary: GradingTemplateSummary; existingRecordCount: number } {
    return this.runInTransaction((db) => {
      const prevHash = this.ensureRubricSnapshotInTransaction(db, input.previousRubric);
      db.prepare(`
        UPDATE records
        SET rubric_snapshot_hash = ?
        WHERE template_id = ? AND rubric_snapshot_hash IS NULL
      `).run(prevHash, input.templateId);

      const migratedNext = migrateLegacyRubric(input.nextRubric as LegacyRubric);
      db.prepare(`
        UPDATE templates
        SET title = ?, total_score = ?, rubric_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        migratedNext.title,
        migratedNext.totalScore,
        JSON.stringify(migratedNext),
        input.updatedAt,
        input.templateId
      );

      const row = db.prepare("SELECT * FROM templates WHERE id = ?").get(input.templateId) as unknown as TemplateDbRow;
      return {
        summary: this.templateRowToSummary(row),
        existingRecordCount: row.record_count
      };
    });
  }

  insertRecord(templateId: string, record: StoredHistoryRecord, updatedAt: string): void {
    this.runInTransaction((db) => {
      const seq = this.allocateRecordSeqInTransaction(db);
      const rubricSnapshotHash = record.rubricSnapshot
        ? this.ensureRubricSnapshotInTransaction(db, record.rubricSnapshot)
        : null;
      const split = splitRecordPayloads(record);

      db.prepare(`
        INSERT INTO records (
          id, seq, template_id, result_id, previous_result_id, duplicate_of_result_id,
          created_at, student_id, file_name, score, max_score, status,
          model_name, grading_pipeline, rubric_version, duration_ms,
          answer_image_disk_name, answer_image_sha256, answer_image_json,
          rubric_snapshot_hash, source_context_json, site_submission_json,
          human_review_json, artifacts_json, artifact_count, review_reasons_count, model_call_count,
          has_ocr_raw_jsonl, has_heavy_audit, summary_result_json, detail_result_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.id,
        seq,
        templateId,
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
        db.prepare(`
          INSERT INTO record_heavy_payloads (
            record_id, model_calls_json, ocr_raw_jsonl, ocr_markdown_text, heavy_audit_json
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          record.id,
          split.modelCallsJson,
          split.ocrRawJsonl,
          split.ocrMarkdownText,
          split.heavyAuditJson
        );
      }

      db.prepare("UPDATE templates SET updated_at = ? WHERE id = ?").run(updatedAt, templateId);
      this.recomputeTemplateCountsInTransaction(db, templateId);
    });
  }

  updateSiteSubmission(recordId: string, submission: SiteSubmissionRecord): SqliteHistoryRecordRow | null {
    const updatedRecordId = this.runInTransaction((db) => {
      const existing = db.prepare(`
        SELECT id, template_id FROM records WHERE id = ? OR result_id = ? ORDER BY seq DESC LIMIT 1
      `).get(recordId, recordId) as { id: string; template_id: string } | undefined;
      if (!existing) return null;

      const now = new Date().toISOString();
      const persistedSubmission: SiteSubmissionRecord = {
        ...structuredClone(submission),
        submittedAt: submission.submittedAt ?? now
      };

      db.prepare("UPDATE records SET site_submission_json = ? WHERE id = ?").run(
        JSON.stringify(persistedSubmission),
        existing.id
      );
      db.prepare("UPDATE templates SET updated_at = ? WHERE id = ?").run(now, existing.template_id);
      return existing.id;
    });

    if (!updatedRecordId) return null;
    const found = this.findRecordRow(updatedRecordId, { lightDetail: false });
    return found?.row ?? null;
  }

  updateHumanReview(
    recordId: string,
    review: Omit<HumanReviewRecord, "reviewedAt" | "manualSiteEditConfirmedAt"> & {
      confirmManualSiteEdit?: boolean;
    }
  ): SqliteHistoryRecordRow | null {
    const updatedRecordId = this.runInTransaction((db) => {
      const existing = db.prepare(`
        SELECT id, template_id, max_score, human_review_json
        FROM records
        WHERE id = ? OR result_id = ?
        ORDER BY seq DESC
        LIMIT 1
      `).get(recordId, recordId) as {
        id: string;
        template_id: string;
        max_score: number;
        human_review_json: string | null;
      } | undefined;
      if (!existing) return null;

      const prevReview = parseOptionalJson<HumanReviewRecord>(existing.human_review_json);
      const now = new Date().toISOString();
      const maxScore = existing.max_score;
      const sanitizedSuggestedScore = typeof review.suggestedScore === "number" && Number.isFinite(review.suggestedScore)
        ? Math.min(maxScore, Math.max(0, Math.round(review.suggestedScore * 2) / 2))
        : undefined;
      const status = review.confirmManualSiteEdit
        ? "manual_site_edit_confirmed"
        : review.status === "manual_site_edit_confirmed"
          ? (sanitizedSuggestedScore !== undefined ? "suggested_change" : "confirmed_ai")
          : review.status;
      const manualSiteEditConfirmedAt = status === "manual_site_edit_confirmed"
        ? (prevReview?.manualSiteEditConfirmedAt ?? now)
        : undefined;

      const nextReview: HumanReviewRecord = {
        status,
        ...(sanitizedSuggestedScore !== undefined ? { suggestedScore: sanitizedSuggestedScore } : {}),
        ...(review.flaggedSubquestionIds?.length ? { flaggedSubquestionIds: [...new Set(review.flaggedSubquestionIds)] } : {}),
        ...(review.reviewNote?.trim() ? { reviewNote: review.reviewNote.trim().slice(0, 2000) } : {}),
        reviewedAt: now,
        ...(manualSiteEditConfirmedAt ? { manualSiteEditConfirmedAt } : {})
      };

      db.prepare("UPDATE records SET human_review_json = ? WHERE id = ?").run(
        JSON.stringify(nextReview),
        existing.id
      );
      db.prepare("UPDATE templates SET updated_at = ? WHERE id = ?").run(now, existing.template_id);
      return existing.id;
    });

    if (!updatedRecordId) return null;
    const found = this.findRecordRow(updatedRecordId, { lightDetail: false });
    return found?.row ?? null;
  }

  deleteTemplates(templateIds: string[]): {
    deletedTemplateIds: string[];
    deletedRecords: number;
    artifactResultIds: string[];
  } {
    const uniqueIds = [...new Set(templateIds)];
    if (uniqueIds.length === 0) {
      return { deletedTemplateIds: [], deletedRecords: 0, artifactResultIds: [] };
    }
    return this.runInTransaction((db) => {
      const placeholders = uniqueIds.map(() => "?").join(", ");
      const targets = db.prepare(
        `SELECT id, title, built_in FROM templates WHERE id IN (${placeholders})`
      ).all(...uniqueIds) as Array<{ id: string; title: string; built_in: number }>;

      const protectedTpl = targets.find((tpl) => tpl.built_in === 1);
      if (protectedTpl) {
        throw new Error(`内置评分标准“${protectedTpl.title}”不能删除`);
      }
      if (targets.length === 0) {
        return { deletedTemplateIds: [], deletedRecords: 0, artifactResultIds: [] };
      }

      const targetIds = targets.map((t) => t.id);
      const targetPlaceholders = targetIds.map(() => "?").join(", ");
      const recRows = db.prepare(
        `SELECT result_id FROM records WHERE template_id IN (${targetPlaceholders})`
      ).all(...targetIds) as Array<{ result_id: string }>;

      db.prepare(`DELETE FROM templates WHERE id IN (${targetPlaceholders})`).run(...targetIds);

      return {
        deletedTemplateIds: targetIds,
        deletedRecords: recRows.length,
        artifactResultIds: recRows.map((r) => r.result_id)
      };
    });
  }

  deleteGradingRecords(recordIds: string[]): {
    deletedRecords: number;
    assetsToDelete: Array<{ templateId: string; diskName: string }>;
    artifactResultIds: string[];
  } {
    const uniqueIds = [...new Set(recordIds)];
    if (uniqueIds.length === 0) {
      return { deletedRecords: 0, assetsToDelete: [], artifactResultIds: [] };
    }
    return this.runInTransaction((db) => {
      const placeholders = uniqueIds.map(() => "?").join(", ");
      const matched = db.prepare(`
        SELECT id, template_id, result_id, answer_image_disk_name
        FROM records
        WHERE id IN (${placeholders}) OR result_id IN (${placeholders})
      `).all(...uniqueIds, ...uniqueIds) as Array<{
        id: string;
        template_id: string;
        result_id: string;
        answer_image_disk_name: string;
      }>;

      if (matched.length === 0) {
        return { deletedRecords: 0, assetsToDelete: [], artifactResultIds: [] };
      }

      const deleteIds = matched.map((m) => m.id);
      const deletePlaceholders = deleteIds.map(() => "?").join(", ");
      db.prepare(`DELETE FROM records WHERE id IN (${deletePlaceholders})`).run(...deleteIds);

      const affectedTemplateIds = new Set(matched.map((m) => m.template_id));
      const now = new Date().toISOString();
      const assetsToDelete: Array<{ templateId: string; diskName: string }> = [];
      const seenAssetKeys = new Set<string>();

      for (const item of matched) {
        const assetKey = `${item.template_id}:${item.answer_image_disk_name}`;
        if (seenAssetKeys.has(assetKey)) continue;
        seenAssetKeys.add(assetKey);
        const remainingRef = db.prepare(
          "SELECT 1 FROM records WHERE template_id = ? AND answer_image_disk_name = ? LIMIT 1"
        ).get(item.template_id, item.answer_image_disk_name);
        if (!remainingRef) {
          assetsToDelete.push({ templateId: item.template_id, diskName: item.answer_image_disk_name });
        }
      }

      for (const tplId of affectedTemplateIds) {
        db.prepare("UPDATE templates SET updated_at = ? WHERE id = ?").run(now, tplId);
        this.recomputeTemplateCountsInTransaction(db, tplId);
      }

      return {
        deletedRecords: matched.length,
        assetsToDelete,
        artifactResultIds: matched.map((m) => m.result_id)
      };
    });
  }

  private buildAnalyticsTemplate(
    tplRow: TemplateDbRow,
    recRows: RecordSingleTemplateRow[],
    rubricSnapshots: Map<string, Rubric>
  ): SqliteAnalyticsTemplateRow {
    const rubric = parseTemplateRubric(tplRow.rubric_json);
    const questionImages = parseStoredAssets(tplRow.question_images_json).map(publicAsset);
    const referenceImages = parseStoredAssets(tplRow.reference_images_json).map(publicAsset);

    const records: SqliteAnalyticsRecordRow[] = recRows.map((rec) => {
      const answerImage = JSON.parse(rec.answer_image_json) as StoredAsset;
      const fullResult = rehydrateFullResult(JSON.parse(rec.detail_result_json!) as GradingResult, {
        ocr_raw_jsonl: rec.ocr_raw_jsonl ?? null,
        ocr_markdown_text: rec.ocr_markdown_text ?? null,
        heavy_audit_json: rec.heavy_audit_json ?? null
      });
      return {
        id: rec.id,
        createdAt: rec.created_at,
        answerImageUrl: answerImage.url,
        answerImageSha256: answerImage.sha256,
        answerImageDiskName: answerImage.diskName,
        result: normalizeLegacyReviewState(fullResult),
        rubricSnapshot: rec.rubric_snapshot_hash ? rubricSnapshots.get(rec.rubric_snapshot_hash) : undefined,
        artifacts: parseOptionalJson<GradingArtifact[]>(rec.artifacts_json),
        sourceContext: parseOptionalJson<AnswerSourceContext>(rec.source_context_json),
        humanReview: parseOptionalJson<HumanReviewRecord>(rec.human_review_json)
      };
    });

    return {
      id: tplRow.id,
      title: tplRow.title,
      builtIn: tplRow.built_in === 1,
      createdAt: tplRow.created_at,
      updatedAt: tplRow.updated_at,
      questionText: tplRow.question_text,
      referenceText: tplRow.reference_text,
      questionImages,
      referenceImages,
      imageStorageKind: (tplRow.image_storage_kind as TemplateImageStorageKind | null) ?? undefined,
      rubric,
      records
    };
  }

  listTemplatesForAnalytics(): { revision: string; templates: SqliteAnalyticsTemplateRow[] } {
    return this.withDb("read", (db) => {
      const revision = this.readRevisionFromDb(db);
      const templateRows = db.prepare(`
        SELECT id, sort_order, title, question_type, total_score, built_in,
               created_at, updated_at, question_text, reference_text,
               rubric_json, question_images_json, reference_images_json,
               image_storage_kind, grading_count, record_count
        FROM templates
        ORDER BY sort_order ASC
      `).all() as unknown as TemplateDbRow[];

      const rubricSnapshots = this.loadRubricSnapshotsMap(db);
      const allRecordRows = db.prepare(`
        SELECT r.id, r.seq, r.template_id, r.result_id, r.created_at,
               r.answer_image_disk_name, r.answer_image_sha256, r.answer_image_json,
               r.rubric_snapshot_hash, r.source_context_json, r.site_submission_json,
               r.human_review_json, r.artifacts_json, r.artifact_count, r.model_call_count,
               r.has_ocr_raw_jsonl, r.has_heavy_audit, r.detail_result_json,
               hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json
        FROM records r
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        ORDER BY r.seq DESC
      `).all() as unknown as Array<RecordSingleTemplateRow & { template_id: string }>;

      const recordsByTemplate = new Map<string, RecordSingleTemplateRow[]>();
      for (const rec of allRecordRows) {
        let bucket = recordsByTemplate.get(rec.template_id);
        if (!bucket) {
          bucket = [];
          recordsByTemplate.set(rec.template_id, bucket);
        }
        bucket.push(rec);
      }

      return {
        revision,
        templates: templateRows.map((tpl) => this.buildAnalyticsTemplate(tpl, recordsByTemplate.get(tpl.id) ?? [], rubricSnapshots))
      };
    });
  }

  getTemplateForAnalytics(templateId: string): { revision: string; template: SqliteAnalyticsTemplateRow } | null {
    return this.withDb("read", (db) => {
      const revision = this.readRevisionFromDb(db);
      const tplRow = db.prepare(`
        SELECT id, sort_order, title, question_type, total_score, built_in,
               created_at, updated_at, question_text, reference_text,
               rubric_json, question_images_json, reference_images_json,
               image_storage_kind, grading_count, record_count
        FROM templates
        WHERE id = ?
      `).get(templateId) as TemplateDbRow | undefined;
      if (!tplRow) return null;

      const rubricSnapshots = this.loadRubricSnapshotsMap(db);
      const recRows = db.prepare(`
        SELECT r.id, r.seq, r.result_id, r.created_at,
               r.answer_image_disk_name, r.answer_image_sha256, r.answer_image_json,
               r.rubric_snapshot_hash, r.source_context_json, r.site_submission_json,
               r.human_review_json, r.artifacts_json, r.artifact_count, r.model_call_count,
               r.has_ocr_raw_jsonl, r.has_heavy_audit, r.detail_result_json,
               hp.ocr_raw_jsonl, hp.ocr_markdown_text, hp.heavy_audit_json
        FROM records r
        LEFT JOIN record_heavy_payloads hp ON hp.record_id = r.id
        WHERE r.template_id = ?
        ORDER BY r.seq DESC
      `).all(templateId) as unknown as RecordSingleTemplateRow[];

      return {
        revision,
        template: this.buildAnalyticsTemplate(tplRow, recRows, rubricSnapshots)
      };
    });
  }
}
