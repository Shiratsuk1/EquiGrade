import { describe, expect, it } from "vitest";
import {
  DEFAULT_HISTORY_FILTER_STATE,
  HISTORY_FILTER_STORAGE_KEY,
  buildHistoryRouteWithFilters,
  buildRecordRouteWithHistoryFilters,
  compareHistoryDurations,
  formatHistoryDuration,
  formatHistoryScorePresetLabel,
  getTemplateParam,
  hasActiveDrawerHistoryFilters,
  hasActiveHistoryFilters,
  hasHistoryFilterQueryParams,
  hasReviewPendingParam,
  hasSubFiltersBeyondTemplate,
  matchesHistoryScorePreset,
  normalizeHistoryFilterState,
  parseHistoryFiltersFromSearch,
  patchHistoryFilters,
  readHistoryFilterState,
  resetHistoryFilters,
  stripReviewPendingFromSearch,
  writeHistoryFilterState,
  type HistoryFilterState
} from "./historyFilters";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    }
  };
}

describe("history filter state persistence", () => {
  it("restores saved filter state across unmounts and preserves pagination", () => {
    const storage = createMemoryStorage();
    const state: HistoryFilterState = {
      query: "张三",
      showFilters: true,
      templateFilter: "tpl-physics-1",
      statusFilter: "high_risk",
      scorePreset: "custom",
      customMinScore: "2",
      customMaxScore: "8",
      timeFilter: "3d",
      sortOption: "score_asc",
      page: 3,
      pageSize: 25
    };

    writeHistoryFilterState(storage, state);
    expect(readHistoryFilterState(storage, "?electron=1")).toEqual(state);
  });

  it("falls back safely when storage contains malformed JSON or invalid enum values", () => {
    const broken = createMemoryStorage({ [HISTORY_FILTER_STORAGE_KEY]: "{not-json" });
    expect(readHistoryFilterState(broken)).toEqual(DEFAULT_HISTORY_FILTER_STATE);

    const invalidFields = createMemoryStorage({
      [HISTORY_FILTER_STORAGE_KEY]: JSON.stringify({
        query: 123,
        showFilters: "yes",
        templateFilter: "",
        statusFilter: "invalid_status",
        scorePreset: "invalid_preset",
        timeFilter: "100y",
        sortOption: "random",
        page: 0,
        pageSize: 999
      })
    });
    expect(readHistoryFilterState(invalidFields)).toEqual(DEFAULT_HISTORY_FILTER_STATE);
  });

  it("ignores storage read/write exceptions in restricted environments", () => {
    const failingStorage = {
      getItem() { throw new Error("blocked"); },
      setItem() { throw new Error("quota"); }
    };
    expect(() => writeHistoryFilterState(failingStorage, DEFAULT_HISTORY_FILTER_STATE)).not.toThrow();
    expect(readHistoryFilterState(failingStorage)).toEqual(DEFAULT_HISTORY_FILTER_STATE);
  });

  it("applies review=pending override without discarding unrelated filters and strips only review param", () => {
    const storage = createMemoryStorage();
    writeHistoryFilterState(storage, {
      ...DEFAULT_HISTORY_FILTER_STATE,
      templateFilter: "tpl-2",
      statusFilter: "completed",
      page: 4
    });

    expect(hasReviewPendingParam("?electron=1&review=pending")).toBe(true);
    expect(hasReviewPendingParam("?electron=1")).toBe(false);

    expect(readHistoryFilterState(storage, "?electron=1&review=pending")).toEqual({
      ...DEFAULT_HISTORY_FILTER_STATE,
      templateFilter: "tpl-2",
      statusFilter: "needs_review",
      page: 1
    });

    expect(stripReviewPendingFromSearch("/history", "?electron=1&review=pending", "#top")).toBe("/history?electron=1#top");
    expect(stripReviewPendingFromSearch("/history", "?review=pending")).toBe("/history");
    expect(stripReviewPendingFromSearch("/history", "?electron=1")).toBeNull();

    expect(getTemplateParam("?template=tpl-99&electron=1")).toBe("tpl-99");
    expect(readHistoryFilterState(storage, "?template=tpl-99&electron=1")).toEqual({
      ...DEFAULT_HISTORY_FILTER_STATE,
      templateFilter: "tpl-99",
      statusFilter: "completed",
      page: 1
    });
    expect(stripReviewPendingFromSearch("/history", "?template=tpl-99&electron=1")).toBe("/history?electron=1");
  });
});

describe("score preset and proficiency band matching", () => {
  it("matches exact score bands consistently with statistical boundaries", () => {
    expect(matchesHistoryScorePreset(10, 10, "full")).toBe(true);
    expect(matchesHistoryScorePreset(9.5, 10, "full")).toBe(false);
    expect(matchesHistoryScorePreset(0, 10, "zero")).toBe(true);
    expect(matchesHistoryScorePreset(5, 10, "partial")).toBe(true);
    expect(matchesHistoryScorePreset(10, 10, "partial")).toBe(false);

    expect(matchesHistoryScorePreset(8.5, 10, "band_excellent")).toBe(true);
    expect(matchesHistoryScorePreset(8.4, 10, "band_excellent")).toBe(false);
    expect(matchesHistoryScorePreset(8.4, 10, "band_good")).toBe(true);
    expect(matchesHistoryScorePreset(7.0, 10, "band_good")).toBe(true);
    expect(matchesHistoryScorePreset(6.5, 10, "band_pass")).toBe(true);
    expect(matchesHistoryScorePreset(5.9, 10, "band_weak")).toBe(true);

    expect(formatHistoryScorePresetLabel("band_excellent")).toBe("优秀档 (≥85%)");
    expect(formatHistoryScorePresetLabel("band_weak")).toBe("待强化档 (<60%)");
  });
});

describe("history filter state transitions", () => {
  it("resets page to 1 when filters or sort change, but preserves page when toggling panel", () => {
    const onPageThree: HistoryFilterState = {
      ...DEFAULT_HISTORY_FILTER_STATE,
      statusFilter: "completed",
      page: 3
    };

    const toggledPanel = patchHistoryFilters(onPageThree, { showFilters: true });
    expect(toggledPanel.showFilters).toBe(true);
    expect(toggledPanel.page).toBe(3);

    const changedStatus = patchHistoryFilters(onPageThree, { statusFilter: "needs_review" });
    expect(changedStatus.statusFilter).toBe("needs_review");
    expect(changedStatus.page).toBe(1);

    const changedSameStatus = patchHistoryFilters(onPageThree, { statusFilter: "completed" });
    expect(changedSameStatus.page).toBe(3);

    const changedPage = patchHistoryFilters(onPageThree, { page: 5 });
    expect(changedPage.page).toBe(5);

    // Non-finite page patch (NaN / Infinity) must never poison pagination
    const nanPage = patchHistoryFilters(onPageThree, { page: Number.NaN });
    expect(nanPage.page).toBe(3);
    const infPage = patchHistoryFilters(onPageThree, { page: Number.POSITIVE_INFINITY, statusFilter: "needs_review" });
    expect(infPage.page).toBe(1);
  });

  it("tracks active filters and resets them cleanly", () => {
    expect(hasActiveHistoryFilters(DEFAULT_HISTORY_FILTER_STATE)).toBe(false);
    expect(hasActiveHistoryFilters({ ...DEFAULT_HISTORY_FILTER_STATE, showFilters: true, query: "abc" })).toBe(false);
    expect(hasActiveHistoryFilters({ ...DEFAULT_HISTORY_FILTER_STATE, statusFilter: "high_risk" })).toBe(true);
    expect(hasActiveHistoryFilters({ ...DEFAULT_HISTORY_FILTER_STATE, sortOption: "score_desc" })).toBe(true);
    expect(hasActiveHistoryFilters({ ...DEFAULT_HISTORY_FILTER_STATE, customMinScore: "4" })).toBe(true);

    const active: HistoryFilterState = {
      query: "王五",
      showFilters: true,
      templateFilter: "tpl-1",
      statusFilter: "failed",
      scorePreset: "partial",
      customMinScore: "1",
      customMaxScore: "9",
      timeFilter: "7d",
      sortOption: "time_asc",
      page: 2,
      pageSize: 100
    };

    expect(resetHistoryFilters(active)).toEqual({
      ...DEFAULT_HISTORY_FILTER_STATE,
      query: "王五",
      showFilters: true,
      pageSize: 100,
      page: 1
    });

    expect(resetHistoryFilters(active, { clearQuery: true })).toEqual({
      ...DEFAULT_HISTORY_FILTER_STATE,
      query: "",
      showFilters: true,
      pageSize: 100,
      page: 1
    });
  });

  it("normalizes partial inputs", () => {
    expect(normalizeHistoryFilterState(null)).toEqual(DEFAULT_HISTORY_FILTER_STATE);
    expect(normalizeHistoryFilterState({ page: 2.7, pageSize: "25", includeSuperseded: true })).toEqual({
      ...DEFAULT_HISTORY_FILTER_STATE,
      includeSuperseded: true,
      page: 1,
      pageSize: 25
    });

    const templateOnly = patchHistoryFilters(DEFAULT_HISTORY_FILTER_STATE, { templateFilter: "tpl-a" });
    expect(hasActiveHistoryFilters(templateOnly)).toBe(true);
    expect(hasSubFiltersBeyondTemplate(templateOnly)).toBe(false);
    expect(hasActiveDrawerHistoryFilters(templateOnly)).toBe(false);

    const withSuperseded = patchHistoryFilters(templateOnly, { includeSuperseded: true });
    expect(hasSubFiltersBeyondTemplate(withSuperseded)).toBe(true);
    expect(hasActiveDrawerHistoryFilters(withSuperseded)).toBe(true);
    expect(matchesHistoryScorePreset(0, 10, "zero", "failed")).toBe(false);
    expect(formatHistoryScorePresetLabel("band_good")).toBe("良好档 (70%–84.9%)");
  });
});

describe("grading duration in history", () => {
  it.each(["duration_asc", "duration_desc"] as const)("persists %s and resets pagination", (sortOption) => {
    const storage = createMemoryStorage();
    const state = patchHistoryFilters({ ...DEFAULT_HISTORY_FILTER_STATE, page: 3 }, { sortOption });
    writeHistoryFilterState(storage, state);
    expect(readHistoryFilterState(storage)).toMatchObject({ sortOption, page: 1 });
    expect(hasActiveDrawerHistoryFilters(state)).toBe(true);
  });

  it("sorts by milliseconds, puts unknown durations last, and preserves recorded zero", () => {
    const durations = [undefined, 11049, 0, 11001, 200];
    expect([...durations].sort((a, b) => compareHistoryDurations(a, b, "duration_asc")))
      .toEqual([0, 200, 11001, 11049, undefined]);
    expect([...durations].sort((a, b) => compareHistoryDurations(a, b, "duration_desc")))
      .toEqual([11049, 11001, 200, 0, undefined]);
    for (const direction of ["duration_asc", "duration_desc"] as const) {
      expect(compareHistoryDurations(null, 0, direction)).toBeGreaterThan(0);
      expect(compareHistoryDurations(0, NaN, direction)).toBeLessThan(0);
      expect(compareHistoryDurations(undefined, -1, direction)).toBe(0);
      expect(compareHistoryDurations(11001, 11001, direction)).toBe(0);
    }
    expect(formatHistoryDuration(11049)).toBe("11.0 秒");
    expect(formatHistoryDuration(0)).toBe("0.0 秒");
    expect(formatHistoryDuration(undefined)).toBe("—");
  });
});

describe("history filter URL query round-trip", () => {
  it("serializes and restores search, template, score range, sort, and page across list <-> record routes", () => {
    const state: HistoryFilterState = {
      query: "张三",
      showFilters: true,
      templateFilter: "tpl-physics-2",
      statusFilter: "needs_review",
      scorePreset: "custom",
      customMinScore: "3",
      customMaxScore: "9.5",
      timeFilter: "7d",
      sortOption: "score_asc",
      includeSuperseded: true,
      page: 4,
      pageSize: 25
    };

    const historyUrl = buildHistoryRouteWithFilters(state, { electron: true });
    expect(historyUrl).toContain("/history?");
    expect(historyUrl).toContain("electron=1");
    expect(historyUrl).toContain("tpl=tpl-physics-2");
    expect(historyUrl).toContain("page=4");
    expect(historyUrl).toContain("min=3");
    expect(historyUrl).toContain("max=9.5");

    const recordUrl = buildRecordRouteWithHistoryFilters("rec-101", state, { electron: true });
    expect(recordUrl.startsWith("/history/rec-101?")).toBe(true);
    const search = recordUrl.slice(recordUrl.indexOf("?"));
    expect(hasHistoryFilterQueryParams(search)).toBe(true);
    expect(parseHistoryFiltersFromSearch(search)).toEqual(state);

    // Even without sessionStorage, readHistoryFilterState restores full query params including page
    expect(readHistoryFilterState(undefined, search)).toEqual(state);
    // Clean default state keeps URL concise
    expect(buildHistoryRouteWithFilters(DEFAULT_HISTORY_FILTER_STATE, { electron: true })).toBe("/history?electron=1");
  });
});
