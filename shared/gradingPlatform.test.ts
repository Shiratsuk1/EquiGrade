import { describe, expect, it } from "vitest";
import {
  EXPERIMENTAL_AND_TEST_ADAPTERS,
  OFFICIAL_SOURCE_ADAPTERS,
  PLANNED_FUTURE_SOURCES,
  ZHIXUE_SOURCE_CAPABILITIES,
  formatRecordTaskLabel,
  getEffectiveHumanReview,
  getEffectiveSiteSubmission,
  getSourceAdapterDescriptor,
  inferSourceContextFromRecord,
  isOfficialAdapter,
  isRecordPendingHumanReview
} from "./gradingPlatform.js";
import { OFFICIAL_START_URL_PRESETS } from "./startUrl.js";
import type { GradingHistoryRecord } from "./types.js";

function makeRecord(overrides: Partial<GradingHistoryRecord> = {}): GradingHistoryRecord {
  return {
    id: "rec-1",
    createdAt: "2026-11-16T00:00:00.000Z",
    answerImage: {
      id: "asset-1",
      fileName: "0123456789abcdef.png",
      mimeType: "image/png",
      url: "/assets/answer.png"
    },
    modelCallCount: 1,
    result: {
      id: "res-1",
      studentId: "网页答卷 zhixue:c05700c5",
      fileName: "answer.png",
      score: 14,
      maxScore: 20,
      status: "completed",
      rubricVersion: 1,
      modelName: "gpt-test",
      metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1000 },
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [],
      reviewReasons: []
    },
    ...overrides
  };
}

describe("gradingPlatform capabilities & boundaries", () => {
  it("keeps zhixue-grading as the sole official platform with strict boundaries", () => {
    expect(OFFICIAL_SOURCE_ADAPTERS).toHaveLength(1);
    expect(OFFICIAL_SOURCE_ADAPTERS[0]?.id).toBe("zhixue-grading");
    expect(OFFICIAL_START_URL_PRESETS.map((preset) => preset.id)).toEqual(["zhixue"]);

    expect(ZHIXUE_SOURCE_CAPABILITIES.supportsStudentIdentity).toBe(false);
    expect(ZHIXUE_SOURCE_CAPABILITIES.supportsPostReviewWriteBack).toBe(false);
    expect(ZHIXUE_SOURCE_CAPABILITIES.supportsSegmentWriteBack).toBe(false);
    expect(ZHIXUE_SOURCE_CAPABILITIES.supportsSkip).toBe(false);
    expect(ZHIXUE_SOURCE_CAPABILITIES.supportsAutoSubmit).toBe(true);
    expect(ZHIXUE_SOURCE_CAPABILITIES.supportsMarkExcellent).toBe(true);
  });

  it("never marks Ruiya, generic, mock, or planned sources as official", () => {
    expect(isOfficialAdapter("zhixue-grading")).toBe(true);
    expect(isOfficialAdapter("ruiya-grading")).toBe(false);
    expect(isOfficialAdapter("mock-grading")).toBe(false);
    expect(isOfficialAdapter("generic-data-attributes")).toBe(false);
    expect(isOfficialAdapter("pdf-bundle")).toBe(false);
    expect(EXPERIMENTAL_AND_TEST_ADAPTERS.find((a) => a.id === "ruiya-grading")?.supportTier).toBe("experimental_unverified");
    expect(PLANNED_FUTURE_SOURCES.every((source) => source.supportTier === "planned")).toBe(true);
  });

  it("formats non-PII task clues without fabricating student identity", () => {
    const inferred = inferSourceContextFromRecord(makeRecord());
    expect(inferred.adapterId).toBe("zhixue-grading");
    expect(inferred.pageKey).toBe("zhixue:c05700c5");

    const label = formatRecordTaskLabel(makeRecord({
      sourceContext: {
        sourceType: "web_adapter",
        adapterId: "zhixue-grading",
        pageKey: "zhixue:c05700c5",
        questionLabel: "第14题(1)",
        markingProgressCompleted: 12,
        markingProgressTotal: 150
      }
    }), 3);
    expect(label.title).toBe("智学网答卷 #3");
    expect(label.clue).toContain("第14题(1)");
    expect(label.clue).toContain("阅卷进度 12/150");
    expect(label.clue).toContain("页面指纹 zhixue:c05700c5");
  });

  it("never claims site submission when missing and tracks human review state cleanly", () => {
    const legacy = makeRecord();
    expect(getEffectiveSiteSubmission(legacy).status).toBe("not_submitted");
    expect(getEffectiveHumanReview(legacy).status).toBe("unreviewed");

    const needsReview = makeRecord({
      result: { ...makeRecord().result, status: "needs_review", reviewReasons: ["字迹涂改"] }
    });
    expect(isRecordPendingHumanReview(needsReview)).toBe(true);
    expect(isRecordPendingHumanReview({ ...needsReview, humanReview: { status: "confirmed_ai" } })).toBe(false);
    expect(isRecordPendingHumanReview({ ...needsReview, humanReview: { status: "suggested_change", suggestedScore: 16 } })).toBe(true);
    expect(isRecordPendingHumanReview({ ...needsReview, humanReview: { status: "manual_site_edit_confirmed", suggestedScore: 16 } })).toBe(false);
    expect(getSourceAdapterDescriptor("zhixue-grading").capabilities.supportsPostReviewWriteBack).toBe(false);

    // Failed records must NEVER be counted as pending human review even with reviewReasons or suggested_change
    const failedRec = makeRecord({
      result: { ...makeRecord().result, status: "failed", reviewReasons: ["模型超时"] },
      humanReview: { status: "suggested_change", suggestedScore: 10 }
    });
    expect(isRecordPendingHumanReview(failedRec)).toBe(false);
  });

  it("does not misclassify real exam filenames like '高三一模模拟考' as simulated and aligns local-images supportTier", () => {
    const realMockExam = makeRecord({
      result: {
        ...makeRecord().result,
        studentId: "高三一模模拟考_01",
        fileName: "高三物理模拟考_答卷1.png"
      }
    });
    const ctx = inferSourceContextFromRecord(realMockExam);
    expect(ctx.isSimulated).toBe(false);
    expect(ctx.adapterId).toBe("local-images");
    expect(ctx.supportTier).toBe(getSourceAdapterDescriptor("local-images").supportTier);

    const actualSimulated = makeRecord({
      result: {
        ...makeRecord().result,
        studentId: "模拟测试卷 #1",
        fileName: "mock_sheet_1.png"
      }
    });
    const simCtx = inferSourceContextFromRecord(actualSimulated);
    expect(simCtx.isSimulated).toBe(true);
    expect(simCtx.adapterId).toBe("mock-grading");
  });
});
