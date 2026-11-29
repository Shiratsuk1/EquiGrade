export const HISTORY_SORT_LABELS = {
  time_desc: "批改时间（最新优先）",
  time_asc: "批改时间（最早优先）",
  score_desc: "得分（从高到低）",
  score_asc: "得分（从低到高）",
  duration_desc: "批改耗时（从长到短）",
  duration_asc: "批改耗时（从短到长）"
} as const;

export type HistorySortOption = keyof typeof HISTORY_SORT_LABELS;

function isRecordedDuration(durationMs: number | null | undefined): durationMs is number {
  return durationMs != null && Number.isFinite(durationMs) && durationMs >= 0;
}

export function formatHistoryDuration(durationMs: number | null | undefined): string {
  return isRecordedDuration(durationMs)
    ? `${(durationMs / 1000).toFixed(1)} 秒`
    : "—";
}

export function compareHistoryDurations(
  a: number | null | undefined,
  b: number | null | undefined,
  sortOption: "duration_asc" | "duration_desc"
): number {
  const unknown = sortOption === "duration_asc" ? Infinity : -Infinity;
  const left = isRecordedDuration(a) ? a : unknown;
  const right = isRecordedDuration(b) ? b : unknown;
  if (left === right) return 0;
  return sortOption === "duration_asc" ? left - right : right - left;
}
export type HistoryStatusOption = "all" | "high_risk" | "needs_review" | "completed" | "failed";
export type HistoryScorePreset =
  | "all"
  | "full"
  | "zero"
  | "partial"
  | "band_excellent"
  | "band_good"
  | "band_pass"
  | "band_weak"
  | "custom";
export type HistoryTimeOption = "all" | "today" | "24h" | "3d" | "7d";

export type HistoryFilterState = {
  query: string;
  showFilters: boolean;
  templateFilter: string;
  statusFilter: HistoryStatusOption;
  scorePreset: HistoryScorePreset;
  customMinScore: string;
  customMaxScore: string;
  timeFilter: HistoryTimeOption;
  sortOption: HistorySortOption;
  includeSuperseded?: boolean;
  page: number;
  pageSize: number;
};

export const HISTORY_FILTER_STORAGE_KEY = "hengzhun.historyFilterState";
export const HISTORY_PAGE_SIZES = [25, 50, 100] as const;

const STATUS_OPTIONS: readonly HistoryStatusOption[] = ["all", "high_risk", "needs_review", "completed", "failed"];
const SCORE_PRESETS: readonly HistoryScorePreset[] = [
  "all",
  "full",
  "zero",
  "partial",
  "band_excellent",
  "band_good",
  "band_pass",
  "band_weak",
  "custom"
];
const TIME_OPTIONS: readonly HistoryTimeOption[] = ["all", "today", "24h", "3d", "7d"];
const SORT_OPTIONS: readonly HistorySortOption[] = Object.keys(HISTORY_SORT_LABELS) as HistorySortOption[];

export function matchesHistoryScorePreset(
  score: number,
  maxScore: number,
  preset: HistoryScorePreset,
  resultStatus?: string
): boolean {
  if (preset === "all") return true;
  if (resultStatus === "failed") return false;
  if (preset === "custom") return true;
  if (preset === "full") return maxScore > 0 && Math.abs(score - maxScore) < 1e-6;
  if (preset === "zero") return score <= 0;
  if (preset === "partial") return score > 0 && (maxScore <= 0 || score < maxScore - 1e-6);
  if (maxScore <= 0) return false;
  const rate = Math.max(0, Math.min(1, score / maxScore));
  if (preset === "band_excellent") return rate >= 0.85 - 1e-6;
  if (preset === "band_good") return rate >= 0.7 - 1e-6 && rate < 0.85 - 1e-6;
  if (preset === "band_pass") return rate >= 0.6 - 1e-6 && rate < 0.7 - 1e-6;
  if (preset === "band_weak") return rate < 0.6 - 1e-6;
  return true;
}

export function formatHistoryScorePresetLabel(
  preset: HistoryScorePreset,
  customMinScore = "",
  customMaxScore = ""
): string {
  switch (preset) {
    case "full":
      return "满分";
    case "zero":
      return "零分";
    case "partial":
      return "有扣分";
    case "band_excellent":
      return "优秀档 (≥85%)";
    case "band_good":
      return "良好档 (70%–84.9%)";
    case "band_pass":
      return "及格档 (60%–69.9%)";
    case "band_weak":
      return "待强化档 (<60%)";
    case "custom":
      return `${customMinScore || 0}~${customMaxScore || "不限"}分`;
    default:
      return "全部得分";
  }
}

export const DEFAULT_HISTORY_FILTER_STATE: HistoryFilterState = {
  query: "",
  showFilters: false,
  templateFilter: "all",
  statusFilter: "all",
  scorePreset: "all",
  customMinScore: "",
  customMaxScore: "",
  timeFilter: "all",
  sortOption: "time_desc",
  page: 1,
  pageSize: 50
};

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function normalizeHistoryFilterState(raw: unknown): HistoryFilterState {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_HISTORY_FILTER_STATE };
  const record = raw as Record<string, unknown>;
  const pageRaw = typeof record.page === "number" ? record.page : Number(record.page);
  const pageSizeRaw = typeof record.pageSize === "number" ? record.pageSize : Number(record.pageSize);
  return {
    query: typeof record.query === "string" ? record.query : DEFAULT_HISTORY_FILTER_STATE.query,
    showFilters: typeof record.showFilters === "boolean" ? record.showFilters : DEFAULT_HISTORY_FILTER_STATE.showFilters,
    templateFilter: typeof record.templateFilter === "string" && record.templateFilter.trim() ? record.templateFilter : DEFAULT_HISTORY_FILTER_STATE.templateFilter,
    statusFilter: isOneOf(record.statusFilter, STATUS_OPTIONS) ? record.statusFilter : DEFAULT_HISTORY_FILTER_STATE.statusFilter,
    scorePreset: isOneOf(record.scorePreset, SCORE_PRESETS) ? record.scorePreset : DEFAULT_HISTORY_FILTER_STATE.scorePreset,
    customMinScore: typeof record.customMinScore === "string" ? record.customMinScore : DEFAULT_HISTORY_FILTER_STATE.customMinScore,
    customMaxScore: typeof record.customMaxScore === "string" ? record.customMaxScore : DEFAULT_HISTORY_FILTER_STATE.customMaxScore,
    timeFilter: isOneOf(record.timeFilter, TIME_OPTIONS) ? record.timeFilter : DEFAULT_HISTORY_FILTER_STATE.timeFilter,
    sortOption: isOneOf(record.sortOption, SORT_OPTIONS) ? record.sortOption : DEFAULT_HISTORY_FILTER_STATE.sortOption,
    ...(record.includeSuperseded === true ? { includeSuperseded: true } : {}),
    page: Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : DEFAULT_HISTORY_FILTER_STATE.page,
    pageSize: (HISTORY_PAGE_SIZES as readonly number[]).includes(pageSizeRaw) ? pageSizeRaw : DEFAULT_HISTORY_FILTER_STATE.pageSize
  };
}

const HISTORY_FILTER_QUERY_KEYS = [
  "q",
  "tpl",
  "status",
  "score",
  "min",
  "max",
  "time",
  "sort",
  "superseded",
  "page",
  "size",
  "filters"
] as const;

export function hasHistoryFilterQueryParams(search: string): boolean {
  const params = new URLSearchParams(search);
  return HISTORY_FILTER_QUERY_KEYS.some((key) => params.has(key));
}

export function serializeHistoryFiltersToSearchParams(
  state: HistoryFilterState,
  baseSearch = ""
): URLSearchParams {
  const normalized = normalizeHistoryFilterState(state);
  const params = new URLSearchParams(baseSearch);
  for (const key of HISTORY_FILTER_QUERY_KEYS) {
    params.delete(key);
  }
  params.delete("review");
  params.delete("template");

  if (normalized.query) params.set("q", normalized.query);
  if (normalized.templateFilter !== DEFAULT_HISTORY_FILTER_STATE.templateFilter) {
    params.set("tpl", normalized.templateFilter);
  }
  if (normalized.statusFilter !== DEFAULT_HISTORY_FILTER_STATE.statusFilter) {
    params.set("status", normalized.statusFilter);
  }
  if (normalized.scorePreset !== DEFAULT_HISTORY_FILTER_STATE.scorePreset) {
    params.set("score", normalized.scorePreset);
  }
  if (normalized.customMinScore.trim() !== "") {
    params.set("min", normalized.customMinScore.trim());
  }
  if (normalized.customMaxScore.trim() !== "") {
    params.set("max", normalized.customMaxScore.trim());
  }
  if (normalized.timeFilter !== DEFAULT_HISTORY_FILTER_STATE.timeFilter) {
    params.set("time", normalized.timeFilter);
  }
  if (normalized.sortOption !== DEFAULT_HISTORY_FILTER_STATE.sortOption) {
    params.set("sort", normalized.sortOption);
  }
  if (normalized.includeSuperseded) {
    params.set("superseded", "1");
  }
  if (normalized.page !== DEFAULT_HISTORY_FILTER_STATE.page) {
    params.set("page", String(normalized.page));
  }
  if (normalized.pageSize !== DEFAULT_HISTORY_FILTER_STATE.pageSize) {
    params.set("size", String(normalized.pageSize));
  }
  if (normalized.showFilters) {
    params.set("filters", "1");
  }
  return params;
}

export function parseHistoryFiltersFromSearch(
  search: string,
  fallback: HistoryFilterState = DEFAULT_HISTORY_FILTER_STATE
): HistoryFilterState {
  const params = new URLSearchParams(search);
  const base = normalizeHistoryFilterState(fallback);
  if (!hasHistoryFilterQueryParams(search)) {
    return base;
  }
  const hasMinOrMax = params.has("min") || params.has("max");
  const rawScore = params.get("score");
  const raw: Record<string, unknown> = {
    query: params.get("q") ?? DEFAULT_HISTORY_FILTER_STATE.query,
    showFilters: params.get("filters") === "1" || params.get("filters") === "true",
    templateFilter: params.get("tpl") ?? DEFAULT_HISTORY_FILTER_STATE.templateFilter,
    statusFilter: params.get("status") ?? DEFAULT_HISTORY_FILTER_STATE.statusFilter,
    scorePreset: rawScore ?? (hasMinOrMax ? "custom" : DEFAULT_HISTORY_FILTER_STATE.scorePreset),
    customMinScore: params.get("min") ?? DEFAULT_HISTORY_FILTER_STATE.customMinScore,
    customMaxScore: params.get("max") ?? DEFAULT_HISTORY_FILTER_STATE.customMaxScore,
    timeFilter: params.get("time") ?? DEFAULT_HISTORY_FILTER_STATE.timeFilter,
    sortOption: params.get("sort") ?? DEFAULT_HISTORY_FILTER_STATE.sortOption,
    includeSuperseded: params.get("superseded") === "1" || params.get("superseded") === "true",
    page: params.has("page") ? Number(params.get("page")) : DEFAULT_HISTORY_FILTER_STATE.page,
    pageSize: params.has("size") ? Number(params.get("size")) : DEFAULT_HISTORY_FILTER_STATE.pageSize
  };
  return normalizeHistoryFilterState(raw);
}

export function buildHistoryRouteWithFilters(
  state: HistoryFilterState,
  options?: { electron?: boolean; pathname?: string; hash?: string }
): string {
  const pathname = options?.pathname ?? "/history";
  const params = serializeHistoryFiltersToSearchParams(state, options?.electron ? "electron=1" : "");
  const query = params.toString();
  const hash = options?.hash ?? "";
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

export function buildRecordRouteWithHistoryFilters(
  recordId: string,
  state: HistoryFilterState,
  options?: { electron?: boolean }
): string {
  return buildHistoryRouteWithFilters(state, {
    electron: options?.electron,
    pathname: `/history/${encodeURIComponent(recordId)}`
  });
}

export function hasReviewPendingParam(search: string): boolean {
  return new URLSearchParams(search).get("review") === "pending";
}

export function getTemplateParam(search: string): string | null {
  const raw = new URLSearchParams(search).get("template");
  return raw && raw.trim() ? raw.trim() : null;
}

export function stripReviewPendingFromSearch(pathname: string, search: string, hash = ""): string | null {
  const params = new URLSearchParams(search);
  const hadReview = params.get("review") === "pending";
  const hadTemplate = params.has("template");
  if (!hadReview && !hadTemplate) return null;
  if (hadReview) params.delete("review");
  if (hadTemplate) params.delete("template");
  const nextSearch = params.toString();
  return `${pathname}${nextSearch ? `?${nextSearch}` : ""}${hash}`;
}

export function readHistoryFilterState(
  storage: Pick<Storage, "getItem"> | undefined | null,
  search = ""
): HistoryFilterState {
  let restored = { ...DEFAULT_HISTORY_FILTER_STATE };
  if (storage) {
    try {
      const saved = storage.getItem(HISTORY_FILTER_STORAGE_KEY);
      if (saved) {
        restored = normalizeHistoryFilterState(JSON.parse(saved));
      }
    } catch {
      restored = { ...DEFAULT_HISTORY_FILTER_STATE };
    }
  }
  const hasStructuredQuery = hasHistoryFilterQueryParams(search);
  if (hasStructuredQuery) {
    restored = parseHistoryFiltersFromSearch(search, restored);
  }
  const templateOverride = getTemplateParam(search);
  const reviewPending = hasReviewPendingParam(search);
  if (templateOverride || reviewPending) {
    return {
      ...restored,
      ...(templateOverride ? { templateFilter: templateOverride } : {}),
      ...(reviewPending ? { statusFilter: "needs_review" as const } : {}),
      page: 1
    };
  }
  return restored;
}

export function writeHistoryFilterState(
  storage: Pick<Storage, "setItem"> | undefined | null,
  state: HistoryFilterState
): void {
  if (!storage) return;
  try {
    storage.setItem(HISTORY_FILTER_STORAGE_KEY, JSON.stringify(normalizeHistoryFilterState(state)));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

export function hasActiveHistoryFilters(state: HistoryFilterState): boolean {
  return state.templateFilter !== "all"
    || state.statusFilter !== "all"
    || state.scorePreset !== "all"
    || state.customMinScore.trim() !== ""
    || state.customMaxScore.trim() !== ""
    || state.timeFilter !== "all"
    || state.sortOption !== "time_desc"
    || Boolean(state.includeSuperseded);
}

/** 仅当存在除顶部评分标准卡片以外的细分条件时返回 true，避免单选卡片多撑出一行重复标签 */
export function hasSubFiltersBeyondTemplate(state: HistoryFilterState): boolean {
  return state.statusFilter !== "all"
    || state.scorePreset !== "all"
    || state.customMinScore.trim() !== ""
    || state.customMaxScore.trim() !== ""
    || state.timeFilter !== "all"
    || state.sortOption !== "time_desc"
    || Boolean(state.includeSuperseded);
}

/** 仅当筛选与排序折叠面板内部的专属条件生效时才点亮「筛选与排序 ●」按钮 */
export function hasActiveDrawerHistoryFilters(state: HistoryFilterState): boolean {
  return state.statusFilter === "high_risk"
    || state.statusFilter === "failed"
    || state.scorePreset === "custom"
    || state.customMinScore.trim() !== ""
    || state.customMaxScore.trim() !== ""
    || state.timeFilter !== "all"
    || state.sortOption !== "time_desc"
    || Boolean(state.includeSuperseded);
}

const PAGE_RESET_KEYS: ReadonlyArray<keyof HistoryFilterState> = [
  "query",
  "templateFilter",
  "statusFilter",
  "scorePreset",
  "customMinScore",
  "customMaxScore",
  "timeFilter",
  "sortOption",
  "includeSuperseded",
  "pageSize"
];

export function patchHistoryFilters(
  current: HistoryFilterState,
  patch: Partial<HistoryFilterState>
): HistoryFilterState {
  const hasValidPagePatch = typeof patch.page === "number" && Number.isFinite(patch.page);
  const resetsPage = !hasValidPagePatch && PAGE_RESET_KEYS.some((key) => key in patch && patch[key] !== current[key]);
  const next: HistoryFilterState = {
    ...current,
    ...patch,
    page: hasValidPagePatch ? Math.max(1, Math.floor(patch.page!)) : resetsPage ? 1 : current.page
  };
  if (!next.includeSuperseded) {
    delete next.includeSuperseded;
  }
  return next;
}

export function resetHistoryFilters(
  current: HistoryFilterState,
  options?: { clearQuery?: boolean }
): HistoryFilterState {
  const next: HistoryFilterState = {
    ...current,
    query: options?.clearQuery ? "" : current.query,
    templateFilter: "all",
    statusFilter: "all",
    scorePreset: "all",
    customMinScore: "",
    customMaxScore: "",
    timeFilter: "all",
    sortOption: "time_desc",
    page: 1
  };
  delete next.includeSuperseded;
  return next;
}
