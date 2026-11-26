import { isRecordPendingHumanReview } from "../shared/gradingPlatform";
import type { GradingHistoryRecord, SubquestionResult } from "../shared/types";

type ReviewRecord = Pick<GradingHistoryRecord, "id" | "result" | "humanReview">;

/** Presentation state follows the teacher's latest review, not the original AI flag. */
export function teacherRecordStatus(record: ReviewRecord): "pending" | "completed" | "failed" {
  if (record.result.status === "failed") return "failed";
  return isRecordPendingHumanReview(record) ? "pending" : "completed";
}

export function summarizeTeacherRecords(records: readonly ReviewRecord[]) {
  return records.reduce((summary, record) => {
    summary[teacherRecordStatus(record)]++;
    return summary;
  }, { total: records.length, pending: 0, completed: 0, failed: 0 });
}

/** Continue in list order, wrapping once; never offer the currently open record. */
export function nextPendingReview(records: readonly ReviewRecord[], currentId: string): string | undefined {
  const current = records.findIndex((record) => record.id === currentId);
  for (let step = 1; step <= records.length; step++) {
    const record = records[(current + step) % records.length];
    if (record.id !== currentId && teacherRecordStatus(record) === "pending") return record.id;
  }
  return undefined;
}

/** The first viewport names deductions; full evidence remains in the question's disclosure. */
export function subquestionDeductionOverview(
  question: Pick<SubquestionResult, "score" | "maxScore" | "decisions">,
  points?: ReadonlyMap<string, { title: string }>
) {
  // Correct final answers can receive full credit despite individual process decisions.
  const deductions = question.score >= question.maxScore ? [] : question.decisions.filter((point) => point.awardedScore < point.maxScore);
  return {
    count: deductions.length,
    labels: deductions.slice(0, 2).map((point) => points?.get(point.pointId)?.title.trim() || `评分点 ${point.pointId}`),
    remaining: Math.max(0, deductions.length - 2)
  };
}
