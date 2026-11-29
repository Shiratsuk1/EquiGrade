import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GradingHistoryRecord, GradingTemplateDetail, Rubric } from "../shared/types";
import {
  fetchHistoryOverview,
  fetchRecordAuditDetail,
  fetchRecordModelCalls,
  getCachedHistoryList,
  getHistoryNavigationOrder,
  getOrComputeHistoryDerived,
  hydrateHistoryListRows,
  invalidateHistoryServiceCaches,
  isCachedOcrReplayAvailable,
  loadHistoryListIfChanged,
  mergeAuditDetailIntoRecord,
  primeSharedRecordDetail,
  refreshSingleHistoryRecord,
  refreshTemplateHistoryRecords,
  resetHistoryRecordsServiceForTests,
  resolveRecordArtifactCount,
  resolveTemplateRecordCount,
  setHistoryNavigationOrder,
  type LightHistoryRecord,
  type LightTemplateDetail
} from "./historyRecordsService";

function makeRubric(title = "力学大题"): Rubric {
  return {
    title,
    questionType: "large",
    totalScore: 12,
    version: 1,
    status: "saved",
    recognizedQuestionText: "质量为 m 的物块在粗糙斜面上滑动",
    warnings: [],
    subquestions: []
  };
}

function makeRecord(id: string, overrides?: Partial<LightHistoryRecord>): LightHistoryRecord {
  return {
    id,
    createdAt: "2026-11-28T10:00:00.000Z",
    modelCallCount: 0,
    answerImage: {
      id: `img-${id}`,
      fileName: `${id}.png`,
      mimeType: "image/png",
      url: `/api/history-assets/t1/${id}.png`
    },
    result: {
      id: `res-${id}`,
      studentId: `S-${id}`,
      fileName: `${id}.png`,
      score: 10,
      maxScore: 12,
      status: "completed",
      reviewReasons: [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [],
      metrics: {
        ruleCoverage: 1,
        evidenceTraceability: 1,
        autoDecisionRate: 1,
        ambiguityRate: 0,
        durationMs: 1200
      },
      modelName: "gpt-test",
      gradingPipeline: "large_question",
      rubricVersion: 1
    },
    ...overrides
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("historyRecordsService", () => {
  beforeEach(() => {
    resetHistoryRecordsServiceForTests();
    vi.stubGlobal("window", {});
  });

  afterEach(() => {
    resetHistoryRecordsServiceForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("hydrates deduplicated rubricsByTemplateId with shared object references", () => {
    const sharedRubric = makeRubric("高一物理试题");
    const rows = hydrateHistoryListRows({
      revision: "sqlite:e1:1:1",
      rubricsByTemplateId: { "tpl-1": sharedRubric },
      records: [
        { record: makeRecord("r1"), templateId: "tpl-1", templateTitle: "高一物理试题" },
        { record: makeRecord("r2"), templateId: "tpl-1", templateTitle: "高一物理试题" }
      ]
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]!.rubric).toBe(sharedRubric);
    expect(rows[1]!.rubric).toBe(sharedRubric);
  });

  it("uses /api/history-overview and caches by revision, with 404 graceful fallback", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/history-overview") {
        return jsonResponse({
          revision: "rev-1",
          totalRecords: 1895,
          effectiveRecords: 1875,
          pendingReviewCount: 14,
          completedCount: 1861,
          failedCount: 0,
          templateCount: 19
        });
      }
      if (url === "/api/history-revision") {
        return jsonResponse({ revision: "rev-1" });
      }
      return jsonResponse({ error: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = await fetchHistoryOverview();
    expect(first.pendingReviewCount).toBe(14);
    expect(fetchMock).toHaveBeenCalledWith("/api/history-overview", expect.anything());

    // Second call checks /api/history-revision only and skips /api/history-overview when unchanged.
    const second = await fetchHistoryOverview();
    expect(second).toBe(first);
    expect(fetchMock.mock.calls.filter(([u]) => u === "/api/history-overview")).toHaveLength(1);

    // Test 404 graceful degradation on legacy backend.
    resetHistoryRecordsServiceForTests();
    const fallbackFetch = vi.fn(async (url: string) => {
      if (url === "/api/history-overview") return jsonResponse({ error: "Not found" }, 404);
      if (url.startsWith("/api/history-records?")) {
        return jsonResponse({
          revision: "legacy-1",
          records: [
            {
              record: makeRecord("r1", {
                result: { ...makeRecord("r1").result, status: "needs_review" }
              }),
              templateId: "tpl-1",
              templateTitle: "题1"
            }
          ]
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("fetch", fallbackFetch);

    const degraded = await fetchHistoryOverview();
    expect(degraded.pendingReviewCount).toBe(1);
    expect(degraded.totalRecords).toBe(1);
  });

  it("caches history list by revision, skips transfer when unchanged, and deduplicates concurrent loads", async () => {
    let revision = "sqlite:a:1:1";
    let listRequests = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/history-revision") return jsonResponse({ revision });
      if (url === "/api/history-records?limit=0&summary=true&dedupeRubrics=1") {
        listRequests += 1;
        return jsonResponse({
          revision,
          rubricsByTemplateId: { "tpl-1": makeRubric() },
          records: [{ record: makeRecord("r1"), templateId: "tpl-1", templateTitle: "题1" }]
        });
      }
      if (url === "/api/templates") return jsonResponse([]);
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    // Concurrent cold calls share a single HTTP request.
    const [a, b] = await Promise.all([loadHistoryListIfChanged(), loadHistoryListIfChanged()]);
    expect(listRequests).toBe(1);
    expect(a.changed).toBe(true);
    expect(b.snapshot.rows).toBe(a.snapshot.rows);
    expect(getCachedHistoryList()?.revision).toBe(revision);

    // Subsequent call with unchanged revision transfers 0 list rows.
    const c = await loadHistoryListIfChanged();
    expect(c.changed).toBe(false);
    expect(listRequests).toBe(1);

    // Derived cache reuses computed index across remounts when refs are unchanged.
    const computeSpy = vi.fn(() => ({ count: c.snapshot.rows.length }));
    const d1 = getOrComputeHistoryDerived(c.snapshot.rows, c.snapshot.templates, computeSpy);
    const d2 = getOrComputeHistoryDerived(c.snapshot.rows, c.snapshot.templates, computeSpy);
    expect(d1).toBe(d2);
    expect(computeSpy).toHaveBeenCalledTimes(1);

    // Revision bump triggers reload.
    revision = "sqlite:a:2:1";
    const d = await loadHistoryListIfChanged();
    expect(d.changed).toBe(true);
    expect(listRequests).toBe(2);
  });

  it("shares navigation order and supports light flags (hasCachedOcrReplay, artifactCount, recordCount)", () => {
    const r1 = makeRecord("r1", { hasCachedOcrReplay: true, artifactCount: 7 });
    const r2 = makeRecord("r2", { hasCachedOcrReplay: false });
    setHistoryNavigationOrder([r1, r2]);
    expect(getHistoryNavigationOrder().map((item) => item.id)).toEqual(["r1", "r2"]);

    expect(isCachedOcrReplayAvailable(r1)).toBe(true);
    expect(isCachedOcrReplayAvailable(r2)).toBe(false);
    expect(resolveRecordArtifactCount(r1)).toBe(7);
    expect(resolveRecordArtifactCount(r2)).toBe(0);

    const lightTemplate = {
      id: "tpl-1",
      title: "题1",
      createdAt: "",
      updatedAt: "",
      totalScore: 12,
      questionText: "",
      referenceText: "",
      rubric: makeRubric(),
      questionImages: [],
      referenceImages: [],
      questionImageCount: 0,
      referenceImageCount: 0,
      gradingCount: 379,
      records: [],
      recordCount: 379
    } as unknown as LightTemplateDetail;
    expect(resolveTemplateRecordCount(lightTemplate as GradingTemplateDetail)).toBe(379);
  });

  it("lazily fetches and caches model-calls & audit-detail, merges heavy audit fields cleanly, and invalidates on mutation", async () => {
    let modelCallFetches = 0;
    let auditDetailFetches = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/history-records/r1/model-calls") {
        modelCallFetches += 1;
        return jsonResponse([{ id: "mc-1", timestamp: "2026-11-28T10:00:00Z", level: "info", message: "ok", details: {} }]);
      }
      if (url === "/api/history-records/r1/audit-detail") {
        auditDetailFetches += 1;
        return jsonResponse({
          recordId: "r1",
          resultId: "res-r1",
          hasCachedOcrReplay: true,
          ocrAudit: {
            provider: "paddleocr",
            model: "ocr-v1",
            jobId: "j1",
            rawJsonl: "{\"line\":1}",
            markdownText: "# md",
            durationMs: 320
          },
          responsesAgentRawResponses: {
            rounds: [{ round: 1, rawResponse: "{\"round\":1}" }],
            localReviewRawResponse: "{\"local\":1}",
            independentVerifierRawResponse: "{\"verdict\":\"agree\"}"
          }
        });
      }
      if (url === "/api/history-records/r-legacy/audit-detail") {
        return jsonResponse({ error: "Not found" }, 404);
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const calls1 = await fetchRecordModelCalls("r1");
    const calls2 = await fetchRecordModelCalls("r1");
    expect(calls1).toHaveLength(1);
    expect(calls2).toBe(calls1);
    expect(modelCallFetches).toBe(1);

    const audit1 = await fetchRecordAuditDetail("r1");
    const audit2 = await fetchRecordAuditDetail("r1");
    expect(audit2).toBe(audit1);
    expect(auditDetailFetches).toBe(1);

    const baseRecord: GradingHistoryRecord = makeRecord("r1", {
      result: {
        ...makeRecord("r1").result,
        responsesAgentAudit: {
          provider: "openai_responses",
          workflow: "responses_agent",
          store: false,
          model: "gpt",
          baseUrl: "http://localhost",
          startedAt: "",
          durationMs: 100,
          maxToolRounds: 2,
          maxRegions: 4,
          rounds: [{ round: 1, durationMs: 50, outputItemTypes: [], functionCallIds: [], toolCalls: [] }],
          inputImages: [],
          transcriptionLineCount: 0,
          finalAnswerCount: 0,
          finalBasis: [],
          reviewReasons: [],
          localReview: {
            status: "completed",
            model: "gpt",
            baseUrl: "http://localhost",
            durationMs: 10,
            targetKeys: [],
            reviewedKeys: [],
            cropCount: 0,
            cropArtifactFileNames: [],
            results: []
          },
          independentVerifier: {
            status: "completed",
            model: "gpt",
            baseUrl: "http://localhost",
            durationMs: 10,
            reviewRequired: false,
            conflicts: []
          }
        }
      }
    });

    const merged = mergeAuditDetailIntoRecord(baseRecord, audit1);
    expect(merged.result.ocrAudit?.rawJsonl).toBe("{\"line\":1}");
    expect(merged.result.responsesAgentAudit?.rounds[0]?.rawResponse).toBe("{\"round\":1}");
    expect(merged.result.responsesAgentAudit?.localReview?.rawResponse).toBe("{\"local\":1}");
    expect(merged.result.responsesAgentAudit?.independentVerifier?.rawResponse).toBe("{\"verdict\":\"agree\"}");
    // Original cached light record stays untouched.
    expect(baseRecord.result.ocrAudit).toBeUndefined();

    // Legacy 404 gracefully resolves to null.
    await expect(fetchRecordAuditDetail("r-legacy")).resolves.toBeNull();

    // Invalidation clears per-record heavy caches.
    invalidateHistoryServiceCaches("r1");
    await fetchRecordModelCalls("r1");
    expect(modelCallFetches).toBe(2);
  });

  it("increments cached list revision on review prime and refreshes single/template records without full-library refetch", async () => {
    let revision = "sqlite:rev:1";
    let fullListFetches = 0;
    let singleFetches = 0;
    let templateFetches = 0;

    const r1 = makeRecord("r1");
    const r2 = makeRecord("r2");

    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/history-revision") return jsonResponse({ revision });
      if (url === "/api/history-records?limit=0&summary=true&dedupeRubrics=1") {
        fullListFetches += 1;
        return jsonResponse({
          revision,
          rubricsByTemplateId: { "tpl-1": makeRubric("力学1"), "tpl-2": makeRubric("电学2") },
          records: [
            { record: r1, templateId: "tpl-1", templateTitle: "力学1" },
            { record: r2, templateId: "tpl-2", templateTitle: "电学2" }
          ]
        });
      }
      if (url === "/api/templates") return jsonResponse([]);
      if (url === "/api/history-records?recordId=r2&light=1") {
        singleFetches += 1;
        return jsonResponse({
          revision: "sqlite:rev:3",
          records: [{
            record: { ...r2, result: { ...r2.result, score: 11 } },
            templateId: "tpl-2",
            templateTitle: "电学2",
            rubric: makeRubric("电学2")
          }]
        });
      }
      if (url === "/api/history-records?templateId=tpl-1&summary=true&dedupeRubrics=1") {
        templateFetches += 1;
        return jsonResponse({
          revision: "sqlite:rev:4",
          rubricsByTemplateId: { "tpl-1": makeRubric("力学1") },
          records: [
            { record: { ...r1, result: { ...r1.result, score: 12 } }, templateId: "tpl-1", templateTitle: "力学1" }
          ]
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Cold full-list load
    await loadHistoryListIfChanged();
    expect(fullListFetches).toBe(1);

    // 2. Review save primes single record + bumps cached list revision -> returning to list fetches ZERO full list!
    revision = "sqlite:rev:2";
    const reviewedR1: LightHistoryRecord = {
      ...r1,
      humanReview: { status: "suggested_change", suggestedScore: 9, reviewedAt: "2026-11-29T10:00:00.000Z" }
    };
    primeSharedRecordDetail({
      record: reviewedR1,
      templateId: "tpl-1",
      templateTitle: "力学1",
      rubric: makeRubric("力学1"),
      revision: "sqlite:rev:2"
    });
    const afterReview = await loadHistoryListIfChanged();
    expect(afterReview.changed).toBe(false);
    expect(fullListFetches).toBe(1);
    expect(afterReview.snapshot.rows.find((row) => row.record.id === "r1")?.record.humanReview?.suggestedScore).toBe(9);

    // 3. Single-record incremental refresh updates only r2 without full-library refetch
    revision = "sqlite:rev:3";
    const single = await refreshSingleHistoryRecord("r2");
    expect(singleFetches).toBe(1);
    expect(single.snapshot?.rows.find((row) => row.record.id === "r2")?.record.result.score).toBe(11);
    const afterSingle = await loadHistoryListIfChanged();
    expect(afterSingle.changed).toBe(false);
    expect(fullListFetches).toBe(1);

    // 4. Single-template incremental refresh splices only tpl-1 without touching tpl-2 or full-library refetch
    revision = "sqlite:rev:4";
    const tpl = await refreshTemplateHistoryRecords("tpl-1");
    expect(templateFetches).toBe(1);
    expect(tpl.snapshot?.rows.find((row) => row.record.id === "r1")?.record.result.score).toBe(12);
    expect(tpl.snapshot?.rows.find((row) => row.record.id === "r2")?.record.result.score).toBe(11);
    const afterTpl = await loadHistoryListIfChanged();
    expect(afterTpl.changed).toBe(false);
    expect(fullListFetches).toBe(1);
  });
});
