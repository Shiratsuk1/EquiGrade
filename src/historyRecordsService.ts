import type {
  GradingHistoryRecord,
  GradingTemplateDetail,
  GradingTemplateSummary,
  ModelCallHistoryEntry,
  PaddleOcrAudit,
  Rubric
} from "../shared/types";
import { isRecordPendingHumanReview } from "../shared/gradingPlatform";
import { api, authorizedFetch } from "./api";
import { isAnswerImageDecoded, prepareAnswerImage } from "./answerImage";
import { collectSupersededRecordIds, type HistoryStatsInputRow } from "./historyStats";
import type { HistoryRecordDetailRow } from "./HumanReviewPanel";
import { RecordDetailCache, type DetailState } from "./recordDetailCache";

/**
 * Structural compatibility types aligned with backend SQLite WAL API contract (#7/#9).
 * Kept local so frontend-perf never touches shared/types.ts (owned by storage-arch).
 */
export type LightHistoryRecord = GradingHistoryRecord & {
  hasCachedOcrReplay?: boolean;
  hasHeavyAudit?: boolean;
  artifactCount?: number;
};

export type LightTemplateDetail = GradingTemplateDetail & {
  recordCount?: number;
};

export interface HistoryOverviewPayload {
  revision: string;
  totalRecords: number;
  effectiveRecords: number;
  pendingReviewCount: number;
  completedCount: number;
  failedCount: number;
  templateCount: number;
}

export interface GradingRecordAuditDetailPayload {
  recordId: string;
  resultId: string;
  hasCachedOcrReplay: boolean;
  ocrAudit?: PaddleOcrAudit;
  responsesAgentRawResponses?: {
    rounds: Array<{ round: number; rawResponse: string }>;
    localReviewRawResponse?: string;
    independentVerifierRawResponse?: string;
  };
}

export interface HistoryRecordsApiPayload {
  records: HistoryStatsInputRow[];
  revision?: string;
  total?: number;
  totalAvailable?: number;
  rubricsByTemplateId?: Record<string, Rubric>;
}

export interface CachedHistoryListSnapshot {
  revision: string;
  rows: HistoryStatsInputRow[];
  templates: GradingTemplateSummary[];
  loadedAt: number;
}

export interface HistoryUpdatedEventDetail {
  recordId?: string;
  templateId?: string;
  kind?: "review" | "site_submission" | "regrade" | "grade" | "delete";
  updatedRow?: HistoryRecordDetailRow;
  revision?: string;
}

const HEAVY_PAYLOAD_LRU_CAPACITY = 30;
const RECORD_DETAIL_CACHE_CAPACITY = 60;

class BoundedLru<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly capacity: number) {}

  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  delete(key: K): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

let cachedOverview: HistoryOverviewPayload | null = null;
let cachedHistoryList: CachedHistoryListSnapshot | null = null;
let inFlightListLoad: Promise<{ changed: boolean; snapshot: CachedHistoryListSnapshot }> | null = null;
let navigationOrderRecords: GradingHistoryRecord[] | null = null;
let cachedHistoryDerivedKey: { rows: HistoryStatsInputRow[]; templates: GradingTemplateSummary[] } | null = null;
let cachedHistoryDerivedValue: unknown = null;

/**
 * Memoizes expensive derived HistoryPage indexes across route unmounts/remounts
 * whenever the underlying cached (rows, templates) references are unchanged.
 */
export function getOrComputeHistoryDerived<T>(
  rows: HistoryStatsInputRow[],
  templates: GradingTemplateSummary[],
  compute: () => T
): T {
  if (
    cachedHistoryDerivedKey &&
    cachedHistoryDerivedKey.rows === rows &&
    cachedHistoryDerivedKey.templates === templates
  ) {
    return cachedHistoryDerivedValue as T;
  }
  const value = compute();
  cachedHistoryDerivedKey = { rows, templates };
  cachedHistoryDerivedValue = value;
  return value;
}

const modelCallsCache = new BoundedLru<string, ModelCallHistoryEntry[]>(HEAVY_PAYLOAD_LRU_CAPACITY);
const auditDetailCache = new BoundedLru<string, GradingRecordAuditDetailPayload | null>(HEAVY_PAYLOAD_LRU_CAPACITY);

const detailListeners = new Set<(state: DetailState<HistoryRecordDetailRow>) => void>();
let sharedRecordDetailCache: RecordDetailCache<HistoryRecordDetailRow> | null = null;

/** Hydrate deduplicated rubrics so rows of the same template share a single Rubric reference. */
export function hydrateHistoryListRows(payload: HistoryRecordsApiPayload): HistoryStatsInputRow[] {
  const rubricsByTemplateId = payload.rubricsByTemplateId;
  return (payload.records ?? []).map((row) => ({
    record: row.record,
    templateId: row.templateId,
    templateTitle: row.templateTitle,
    templateBuiltIn: row.templateBuiltIn,
    templateUpdatedAt: row.templateUpdatedAt,
    rubric: row.rubric ?? rubricsByTemplateId?.[row.templateId]
  }));
}

export function isCachedOcrReplayAvailable(record: GradingHistoryRecord): boolean {
  if (record.result.gradingPipeline !== "large_question") return false;
  const lightRecord = record as LightHistoryRecord;
  if (typeof lightRecord.hasCachedOcrReplay === "boolean") {
    return lightRecord.hasCachedOcrReplay;
  }
  return Boolean(record.result.ocrAudit?.rawJsonl?.trim());
}

export function hasRecordHeavyAudit(record: GradingHistoryRecord): boolean {
  const lightRecord = record as LightHistoryRecord;
  if (typeof lightRecord.hasHeavyAudit === "boolean") {
    return lightRecord.hasHeavyAudit;
  }
  return Boolean(record.result.ocrAudit || record.result.responsesAgentAudit);
}

export function resolveRecordArtifactCount(record: GradingHistoryRecord): number {
  const lightRecord = record as LightHistoryRecord;
  if (typeof lightRecord.artifactCount === "number" && Number.isFinite(lightRecord.artifactCount)) {
    return Math.max(0, lightRecord.artifactCount);
  }
  return record.artifacts?.length ?? 0;
}

export function resolveTemplateRecordCount(template: GradingTemplateDetail): number {
  const withCount = template as LightTemplateDetail;
  if (typeof withCount.recordCount === "number" && Number.isFinite(withCount.recordCount)) {
    return withCount.recordCount;
  }
  return template.records.length;
}

/** Merge lazily loaded heavy audit fields back into a light record without mutating the cached copy. */
export function mergeAuditDetailIntoRecord(
  record: GradingHistoryRecord,
  detail: GradingRecordAuditDetailPayload | null | undefined
): GradingHistoryRecord {
  if (!detail) return record;
  let nextResult = record.result;
  let changed = false;

  if (detail.ocrAudit) {
    nextResult = {
      ...nextResult,
      ocrAudit: detail.ocrAudit
    };
    changed = true;
  }

  if (detail.responsesAgentRawResponses && nextResult.responsesAgentAudit) {
    const rawMap = new Map(
      (detail.responsesAgentRawResponses.rounds ?? []).map((item) => [item.round, item.rawResponse])
    );
    const prevAudit = nextResult.responsesAgentAudit;
    const nextRounds = prevAudit.rounds.map((round) => {
      const rawResponse = rawMap.get(round.round);
      return rawResponse !== undefined ? { ...round, rawResponse } : round;
    });
    const nextLocalReview =
      prevAudit.localReview && detail.responsesAgentRawResponses.localReviewRawResponse !== undefined
        ? { ...prevAudit.localReview, rawResponse: detail.responsesAgentRawResponses.localReviewRawResponse }
        : prevAudit.localReview;
    const nextVerifier =
      prevAudit.independentVerifier && detail.responsesAgentRawResponses.independentVerifierRawResponse !== undefined
        ? {
            ...prevAudit.independentVerifier,
            rawResponse: detail.responsesAgentRawResponses.independentVerifierRawResponse
          }
        : prevAudit.independentVerifier;

    nextResult = {
      ...nextResult,
      responsesAgentAudit: {
        ...prevAudit,
        rounds: nextRounds,
        ...(nextLocalReview ? { localReview: nextLocalReview } : {}),
        ...(nextVerifier ? { independentVerifier: nextVerifier } : {})
      }
    };
    changed = true;
  }

  if (!changed) return record;
  return {
    ...record,
    result: nextResult
  };
}

export async function fetchHistoryRevision(signal?: AbortSignal): Promise<string> {
  const payload = await api<{ revision: string }>("/api/history-revision", {
    signal,
    cache: "no-store"
  });
  return payload.revision;
}

export function getCachedHistoryOverview(): HistoryOverviewPayload | null {
  return cachedOverview;
}

/**
 * Lightweight badge/overview fetch using GET /api/history-overview.
 * Gracefully degrades to /api/history-records summary count on HTTP 404 (legacy server).
 */
export async function fetchHistoryOverview(options?: {
  signal?: AbortSignal;
  force?: boolean;
}): Promise<HistoryOverviewPayload> {
  const signal = options?.signal;
  if (cachedOverview && !options?.force) {
    try {
      const revision = await fetchHistoryRevision(signal);
      if (revision === cachedOverview.revision) {
        return cachedOverview;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }

  const response = await authorizedFetch("/api/history-overview", {
    signal,
    cache: "no-store"
  });

  if (response.status === 404) {
    // Graceful backward compatibility with servers that predate /api/history-overview.
    const data = await api<HistoryRecordsApiPayload>("/api/history-records?limit=0&summary=true&dedupeRubrics=1", {
      signal,
      cache: "no-store"
    });
    const rows = hydrateHistoryListRows(data);
    const superseded = collectSupersededRecordIds(rows);
    const effective = rows.filter((row) => !superseded.has(row.record.id));
    const pendingReviewCount = effective.filter((row) => isRecordPendingHumanReview(row.record)).length;
    const failedCount = effective.filter((row) => row.record.result.status === "failed").length;
    const completedCount = effective.length - pendingReviewCount - failedCount;
    const templateIds = new Set(rows.map((row) => row.templateId).filter(Boolean));
    const fallback: HistoryOverviewPayload = {
      revision: data.revision ?? "",
      totalRecords: rows.length,
      effectiveRecords: effective.length,
      pendingReviewCount,
      completedCount: Math.max(0, completedCount),
      failedCount,
      templateCount: templateIds.size
    };
    cachedOverview = fallback;
    return fallback;
  }

  const body = (await response.json().catch(() => ({}))) as Partial<HistoryOverviewPayload> & { error?: string };
  if (!response.ok) {
    throw new Error(body.error || `请求失败：${response.status}`);
  }
  const overview: HistoryOverviewPayload = {
    revision: String(body.revision ?? ""),
    totalRecords: Number(body.totalRecords ?? 0),
    effectiveRecords: Number(body.effectiveRecords ?? 0),
    pendingReviewCount: Number(body.pendingReviewCount ?? 0),
    completedCount: Number(body.completedCount ?? 0),
    failedCount: Number(body.failedCount ?? 0),
    templateCount: Number(body.templateCount ?? 0)
  };
  cachedOverview = overview;
  return overview;
}

export function getCachedHistoryList(): CachedHistoryListSnapshot | null {
  return cachedHistoryList;
}

/**
 * Revision-aware history list loader shared by HistoryPage and RecordPage.
 * Avoids transferring 1,895 rows when revision is unchanged and deduplicates concurrent loads.
 */
export async function loadHistoryListIfChanged(options?: {
  signal?: AbortSignal;
  force?: boolean;
}): Promise<{ changed: boolean; snapshot: CachedHistoryListSnapshot }> {
  const signal = options?.signal;
  if (cachedHistoryList && !options?.force) {
    try {
      const revision = await fetchHistoryRevision(signal);
      if (revision && revision === cachedHistoryList.revision) {
        return { changed: false, snapshot: cachedHistoryList };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }

  if (inFlightListLoad) {
    if (!signal) return inFlightListLoad;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      inFlightListLoad!.then(
        (result) => {
          signal.removeEventListener("abort", onAbort);
          resolve(result);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        }
      );
    });
  }

  const loadPromise = (async () => {
    const [recordsPayload, templates] = await Promise.all([
      api<HistoryRecordsApiPayload>("/api/history-records?limit=0&summary=true&dedupeRubrics=1", {
        cache: "no-store"
      }),
      api<GradingTemplateSummary[]>("/api/templates", {
        cache: "no-store"
      }).catch(() => [] as GradingTemplateSummary[])
    ]);

    const rows = hydrateHistoryListRows(recordsPayload);
    const snapshot: CachedHistoryListSnapshot = {
      revision: recordsPayload.revision ?? `ts:${Date.now()}`,
      rows,
      templates,
      loadedAt: Date.now()
    };
    cachedHistoryList = snapshot;
    return { changed: true, snapshot };
  })();

  inFlightListLoad = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (inFlightListLoad === loadPromise) {
      inFlightListLoad = null;
    }
  }
}

export function setHistoryNavigationOrder(records: GradingHistoryRecord[]): void {
  navigationOrderRecords = records;
}

export function getHistoryNavigationOrder(): GradingHistoryRecord[] {
  if (navigationOrderRecords && navigationOrderRecords.length > 0) {
    return navigationOrderRecords;
  }
  if (cachedHistoryList && cachedHistoryList.rows.length > 0) {
    return cachedHistoryList.rows.map((row) => row.record);
  }
  return [];
}

/** Update a single record inside cached list and navigation order in-place after review/edit. */
export function patchCachedHistoryRecord(
  updatedRecord: GradingHistoryRecord,
  options?: {
    revision?: string;
    templateId?: string;
    templateTitle?: string;
    rubric?: Rubric;
  }
): boolean {
  let patchedInList = false;
  if (cachedHistoryList) {
    const idx = cachedHistoryList.rows.findIndex((row) => row.record.id === updatedRecord.id);
    if (idx >= 0) {
      const nextRows = [...cachedHistoryList.rows];
      nextRows[idx] = {
        ...nextRows[idx]!,
        record: updatedRecord,
        ...(options?.templateTitle ? { templateTitle: options.templateTitle } : {}),
        ...(options?.rubric ? { rubric: options.rubric } : {})
      };
      const nextRevision =
        options?.revision && cachedHistoryList.revision
          ? options.revision
          : cachedHistoryList.revision;
      cachedHistoryList = {
        ...cachedHistoryList,
        rows: nextRows,
        revision: nextRevision,
        loadedAt: Date.now()
      };
      patchedInList = true;
    } else if (options?.templateId) {
      const existingTemplateRow = cachedHistoryList.rows.find((row) => row.templateId === options.templateId);
      const insertedRow: HistoryStatsInputRow = {
        record: updatedRecord,
        templateId: options.templateId,
        templateTitle: options.templateTitle ?? existingTemplateRow?.templateTitle ?? "",
        templateBuiltIn: existingTemplateRow?.templateBuiltIn,
        templateUpdatedAt: existingTemplateRow?.templateUpdatedAt,
        rubric: options.rubric ?? existingTemplateRow?.rubric
      };
      const nextRows = [insertedRow, ...cachedHistoryList.rows];
      const nextRevision =
        options?.revision && cachedHistoryList.revision
          ? options.revision
          : cachedHistoryList.revision;
      cachedHistoryList = {
        ...cachedHistoryList,
        rows: nextRows,
        revision: nextRevision,
        loadedAt: Date.now()
      };
      patchedInList = true;
    }
  }
  if (navigationOrderRecords) {
    const idx = navigationOrderRecords.findIndex((item) => item.id === updatedRecord.id);
    if (idx >= 0) {
      const nextOrder = [...navigationOrderRecords];
      nextOrder[idx] = updatedRecord;
      navigationOrderRecords = nextOrder;
    }
  }
  cachedOverview = null;
  return patchedInList;
}

/**
 * Incrementally refresh a single record via `/api/history-records?recordId=...&light=1`
 * and patch the cached list + revision in-place without re-downloading the full library.
 */
export async function refreshSingleHistoryRecord(
  recordId: string,
  signal?: AbortSignal
): Promise<{ updated: boolean; snapshot: CachedHistoryListSnapshot | null; row: HistoryRecordDetailRow | null }> {
  const controller = signal ? null : new AbortController();
  const activeSignal = signal ?? controller!.signal;
  const { row, revision } = await fetchRecordDetailLight(recordId, activeSignal);
  primeSharedRecordDetail(row, revision);
  return {
    updated: Boolean(cachedHistoryList),
    snapshot: cachedHistoryList,
    row
  };
}

/**
 * Incrementally refresh only one template's records via `/api/history-records?templateId=...`
 * and splice them into the cached full list without re-downloading unrelated templates.
 */
export async function refreshTemplateHistoryRecords(
  templateId: string,
  signal?: AbortSignal
): Promise<{ updated: boolean; snapshot: CachedHistoryListSnapshot | null }> {
  if (!cachedHistoryList) {
    return { updated: false, snapshot: null };
  }
  const payload = await api<HistoryRecordsApiPayload>(
    `/api/history-records?templateId=${encodeURIComponent(templateId)}&summary=true&dedupeRubrics=1`,
    { signal, cache: "no-store" }
  );
  const freshTemplateRows = hydrateHistoryListRows(payload);
  const keptOtherRows = cachedHistoryList.rows.filter((row) => row.templateId !== templateId);
  const mergedRows = [...freshTemplateRows, ...keptOtherRows].sort((a, b) =>
    b.record.createdAt.localeCompare(a.record.createdAt)
  );
  cachedHistoryList = {
    ...cachedHistoryList,
    rows: mergedRows,
    revision: payload.revision ?? cachedHistoryList.revision,
    loadedAt: Date.now()
  };
  cachedOverview = null;
  return { updated: true, snapshot: cachedHistoryList };
}

export async function fetchRecordDetailLight(
  id: string,
  signal: AbortSignal
): Promise<{ row: HistoryRecordDetailRow; revision: string }> {
  const data = await api<{ records: HistoryRecordDetailRow[]; revision: string }>(
    `/api/history-records?recordId=${encodeURIComponent(id)}&light=1`,
    { signal, cache: "no-store" }
  );
  const row = data.records[0];
  if (!row || (row.record.id !== id && row.record.result.id !== id)) {
    throw new Error("找不到该批改记录");
  }
  return { row, revision: data.revision };
}

export function getSharedRecordDetailCache(): RecordDetailCache<HistoryRecordDetailRow> {
  if (!sharedRecordDetailCache) {
    sharedRecordDetailCache = new RecordDetailCache<HistoryRecordDetailRow>(
      {
        revision: (signal) => fetchHistoryRevision(signal),
        load: (id, signal) => fetchRecordDetailLight(id, signal),
        prepare: (row, signal) => prepareAnswerImage(row.record.answerImage.url, signal),
        isPrepared: (row) => !row.record.answerImage.url || isAnswerImageDecoded(row.record.answerImage.url),
        publish: (state) => {
          for (const listener of detailListeners) {
            listener(state);
          }
        }
      },
      { capacity: RECORD_DETAIL_CACHE_CAPACITY, maxPrefetchConcurrency: 2 }
    );
  }
  return sharedRecordDetailCache;
}

export function subscribeSharedRecordDetail(
  listener: (state: DetailState<HistoryRecordDetailRow>) => void
): () => void {
  detailListeners.add(listener);
  return () => {
    detailListeners.delete(listener);
  };
}

export function prefetchRecordDetail(id: string | undefined | null): void {
  if (!id) return;
  getSharedRecordDetailCache().prefetch([id]);
}

export function prefetchAdjacentRecordDetails(ids: ReadonlyArray<string | undefined | null>): void {
  getSharedRecordDetailCache().prefetch(ids);
}

export function primeSharedRecordDetail(row: HistoryRecordDetailRow, revision?: string): void {
  const effectiveRevision = revision ?? row.revision;
  getSharedRecordDetailCache().prime(row.record.id, row, effectiveRevision);
  patchCachedHistoryRecord(row.record, {
    revision: effectiveRevision,
    templateId: row.templateId,
    templateTitle: row.templateTitle,
    rubric: row.rubric
  });
}

export function getCachedModelCalls(recordId: string): ModelCallHistoryEntry[] | undefined {
  return modelCallsCache.get(recordId);
}

export function evictCachedModelCalls(recordId: string): void {
  modelCallsCache.delete(recordId);
}

export async function fetchRecordModelCalls(
  recordId: string,
  signal?: AbortSignal
): Promise<ModelCallHistoryEntry[]> {
  const cached = modelCallsCache.get(recordId);
  if (cached !== undefined) return cached;
  const calls = await api<ModelCallHistoryEntry[]>(
    `/api/history-records/${encodeURIComponent(recordId)}/model-calls`,
    { signal, cache: "no-store" }
  );
  if (!signal?.aborted) {
    modelCallsCache.set(recordId, calls);
  }
  return calls;
}

export function getCachedAuditDetail(recordId: string): GradingRecordAuditDetailPayload | null | undefined {
  return auditDetailCache.get(recordId);
}

export function evictCachedAuditDetail(recordId: string): void {
  auditDetailCache.delete(recordId);
}

/**
 * On-demand heavy audit loader for /api/history-records/:id/audit-detail.
 * Returns null gracefully on 404 (legacy server without split audit endpoint).
 */
export async function fetchRecordAuditDetail(
  recordId: string,
  signal?: AbortSignal
): Promise<GradingRecordAuditDetailPayload | null> {
  const cached = auditDetailCache.get(recordId);
  if (cached !== undefined) return cached;

  const response = await authorizedFetch(
    `/api/history-records/${encodeURIComponent(recordId)}/audit-detail`,
    { signal, cache: "no-store" }
  );
  if (response.status === 404) {
    if (!signal?.aborted) {
      auditDetailCache.set(recordId, null);
    }
    return null;
  }
  const body = (await response.json().catch(() => ({}))) as GradingRecordAuditDetailPayload & { error?: string };
  if (!response.ok) {
    throw new Error(body.error || `重型审计读取失败：${response.status}`);
  }
  if (!signal?.aborted) {
    auditDetailCache.set(recordId, body);
  }
  return body;
}

export function invalidateHistoryServiceCaches(
  recordId?: string,
  options?: { keepDisplayed?: boolean }
): void {
  cachedOverview = null;
  if (recordId) {
    modelCallsCache.delete(recordId);
    auditDetailCache.delete(recordId);
    sharedRecordDetailCache?.invalidate(recordId, options);
    if (cachedHistoryList) {
      cachedHistoryList = { ...cachedHistoryList, revision: "" };
    }
  } else {
    cachedHistoryList = null;
    navigationOrderRecords = null;
    modelCallsCache.clear();
    auditDetailCache.clear();
    sharedRecordDetailCache?.invalidate(undefined, options);
  }
}

/** Test-only reset helper. */
export function resetHistoryRecordsServiceForTests(): void {
  cachedOverview = null;
  cachedHistoryList = null;
  inFlightListLoad = null;
  navigationOrderRecords = null;
  cachedHistoryDerivedKey = null;
  cachedHistoryDerivedValue = null;
  modelCallsCache.clear();
  auditDetailCache.clear();
  detailListeners.clear();
  sharedRecordDetailCache?.cancel({ silent: true });
  sharedRecordDetailCache = null;
}
