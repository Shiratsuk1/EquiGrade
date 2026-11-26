import { describe, expect, it } from "vitest";
import type { GradingHistoryRecord, HumanReviewStatus, SubquestionResult } from "../shared/types";
import {
  cleanRecordDisplayTitle,
  formatSubquestionShortLabel,
  formatTeacherPointCode,
  sanitizeTeacherCopy,
  stripRawFingerprintClue
} from "./HumanReviewPanel";
import { nextPendingReview, subquestionDeductionOverview, summarizeTeacherRecords, teacherRecordStatus } from "./teacherWorkspace";

function record(id: string, status: "completed" | "needs_review" | "failed" = "completed", review?: HumanReviewStatus): GradingHistoryRecord {
  return { id, result: { status, reviewReasons: [] }, ...(review ? { humanReview: { status: review } } : {}) } as unknown as GradingHistoryRecord;
}

describe("teacher review workspace", () => {
  it("removes confirmed and manually corrected records from the pending queue", () => {
    expect(teacherRecordStatus(record("a", "needs_review", "confirmed_ai"))).toBe("completed");
    expect(teacherRecordStatus(record("b", "needs_review", "manual_site_edit_confirmed"))).toBe("completed");
    expect(teacherRecordStatus(record("c", "completed", "suggested_change"))).toBe("pending");
  });
  it("separates failed grading from completed and pending review", () => {
    expect(summarizeTeacherRecords([record("a"), record("b", "needs_review"), record("c", "failed"), record("d", "needs_review", "confirmed_ai")])).toEqual({ total: 4, pending: 1, completed: 2, failed: 1 });
    expect(summarizeTeacherRecords([])).toEqual({ total: 0, pending: 0, completed: 0, failed: 0 });
  });
  it("finds the next pending answer and wraps without reopening the current answer", () => {
    const records = [record("a", "needs_review"), record("b"), record("c", "needs_review")];
    expect(nextPendingReview(records, "a")).toBe("c");
    expect(nextPendingReview(records, "c")).toBe("a");
    expect(nextPendingReview(records, "unknown")).toBe("a");
    expect(nextPendingReview([record("a", "needs_review")], "a")).toBeUndefined();
    expect(nextPendingReview([], "a")).toBeUndefined();
  });
  it("skips an already reviewed answer and retains a saved suggestion until site correction is confirmed", () => {
    const records = [record("a"), record("b", "needs_review", "confirmed_ai"), record("c", "completed", "suggested_change"), record("d", "failed")];
    expect(nextPendingReview(records, "a")).toBe("c");
    records[2] = record("c", "completed", "manual_site_edit_confirmed");
    expect(nextPendingReview(records, "a")).toBeUndefined();
  });
});

describe("compact deduction overview", () => {
  const question = (score: number, awards: number[]) => ({ score, maxScore: 6, decisions: awards.map((awardedScore, i) => ({ pointId: `p${i}`, awardedScore, maxScore: 2 })) }) as Pick<SubquestionResult, "score" | "maxScore" | "decisions">;
  it("keeps zero and partial awards in the overview and excludes awarded points", () => {
    expect(subquestionDeductionOverview(question(3, [2, 1, 0]), new Map([["p1", {title: "计算时间"}], ["p2", {title: "最终结果"}]]))).toEqual({ count: 2, labels: ["计算时间", "最终结果"], remaining: 0 });
  });
  it("limits summary titles and explicitly reports the remaining deductions", () => {
    expect(subquestionDeductionOverview(question(0, [0, 0, 0]))).toEqual({count: 3, labels: ["评分点 p0", "评分点 p1"], remaining: 1});
  });
  it("does not imply deductions when backend has granted full credit", () => {
    expect(subquestionDeductionOverview(question(6, [0, 0, 0]))).toEqual({count: 0, labels: [], remaining: 0});
  });
  it("handles missing decisions and missing titles without fabricating reasons", () => {
    expect(subquestionDeductionOverview(question(0, []))).toEqual({count: 0, labels: [], remaining: 0});
    expect(subquestionDeductionOverview(question(0, [0]), new Map([["p0", {title: "  "}]]))).toEqual({count: 1, labels: ["评分点 p0"], remaining: 0});
  });
});

describe("teacher copy & label hygiene (Hard Gates 1 & 2)", () => {
  it("strips audit wrappers, English status enums, and tautological boilerplate", () => {
    const raw = "终审裁决(经比对高清局部切片与整页全景图，该空视野完整无截断，考生确切手写作答为“BC”，漏选了必要选项“A”。参考答案为“ABC”，故判定为错误（incorrect）。)";
    const cleaned = sanitizeTeacherCopy(raw);
    expect(cleaned).not.toContain("终审裁决");
    expect(cleaned).not.toContain("incorrect");
    expect(cleaned).toBe("作答为“BC”（标准答案 ABC），漏选了必要选项“A”。");

    expect(
      sanitizeTeacherCopy("首轮已确认该小问最终答案正确，按规则直接满分；本次未执行小分审验。")
    ).toBe("最终结论与标准一致，按规则直接赋满分。");

    expect(
      sanitizeTeacherCopy("初检确认正确并通过本地硬校验: 作答为20，与参考答案一致")
    ).toBe("作答为20，与参考答案一致");
  });

  it("prevents duplicate 第…空 wrapping and hides machine IDs", () => {
    expect(formatSubquestionShortLabel("(2)第1空", "2_1", "small")).toBe("(2)第1空");
    expect(formatSubquestionShortLabel("(1)", "sub_1", "small")).toBe("第(1)空");
    expect(formatTeacherPointCode("sp_1_2", 0, 1)).toBe("1-2");
    expect(formatTeacherPointCode("2_3", 1, 2)).toBe("2-3");
    expect(cleanRecordDisplayTitle("智学网答卷 · zhixue:095144ad")).toBe("智学网答卷（尾号 44ad）");
    expect(stripRawFingerprintClue("第14题(1) · 页面指纹 zhixue:c05700c5")).toBe("第14题(1)");
  });
});
