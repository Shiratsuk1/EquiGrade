import { describe, expect, it } from "vitest";
import {
  collectSupersededRecordIds,
  hasConfirmedManualScoreOverride,
  resolveEffectiveTotalScore,
  selectEffectiveRecords,
  type VersionChainRecordLike
} from "./recordVersionChain.js";

function makeRec(overrides: {
  id: string;
  resultId?: string;
  score?: number;
  status?: "completed" | "needs_review" | "failed";
  previousResultId?: string;
  duplicateOfResultId?: string;
  createdAt?: string;
  answerImageSha256?: string;
  pageKey?: string;
  isSimulated?: boolean;
  humanReview?: VersionChainRecordLike["humanReview"];
}): VersionChainRecordLike {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? "2026-11-20T08:00:00.000Z",
    ...(overrides.answerImageSha256 ? { answerImageSha256: overrides.answerImageSha256 } : {}),
    ...(overrides.pageKey !== undefined || overrides.isSimulated !== undefined
      ? { sourceContext: { pageKey: overrides.pageKey, isSimulated: overrides.isSimulated } }
      : {}),
    ...(overrides.humanReview ? { humanReview: overrides.humanReview } : {}),
    result: {
      id: overrides.resultId ?? `res-${overrides.id}`,
      score: overrides.score ?? 5,
      status: overrides.status ?? "completed",
      previousResultId: overrides.previousResultId,
      duplicateOfResultId: overrides.duplicateOfResultId
    }
  };
}

describe("recordVersionChain: single source of truth for version chains and effective scores", () => {
  it("preserves v1(completed) when v2(failed) regrade fails (prevents P0 record evaporation)", () => {
    const v1 = makeRec({ id: "rec-v1", resultId: "res-1", score: 8, status: "completed", createdAt: "2026-11-20T08:00:00Z" });
    const v2Fail = makeRec({
      id: "rec-v2",
      resultId: "res-2",
      score: 0,
      status: "failed",
      previousResultId: "res-1",
      createdAt: "2026-11-20T08:05:00Z"
    });

    expect([...collectSupersededRecordIds([v1, v2Fail])]).toEqual([]);

    const selection = selectEffectiveRecords([v1, v2Fail]);
    expect(selection.effectiveRecords.map((r) => r.id)).toEqual(["rec-v1"]);
    expect(selection.supersededCount).toBe(0);
    expect(selection.failedCount).toBe(1);
    expect(selection.effectiveRecords.length + selection.supersededCount + selection.failedCount).toBe(2);
  });

  it("supersedes BOTH v1 and intermediate v2(failed) when v3(completed) finishes the chain", () => {
    const v1 = makeRec({ id: "rec-v1", resultId: "res-1", score: 4, status: "completed", createdAt: "2026-11-20T08:00:00Z" });
    const v2Fail = makeRec({
      id: "rec-v2",
      resultId: "res-2",
      score: 0,
      status: "failed",
      previousResultId: "res-1",
      createdAt: "2026-11-20T08:05:00Z"
    });
    const v3 = makeRec({
      id: "rec-v3",
      resultId: "res-3",
      score: 10,
      status: "completed",
      previousResultId: "res-2",
      createdAt: "2026-11-20T08:10:00Z"
    });

    const superseded = collectSupersededRecordIds([v1, v2Fail, v3]);
    expect([...superseded].sort()).toEqual(["rec-v1", "rec-v2"]);

    const selection = selectEffectiveRecords([v1, v2Fail, v3]);
    expect(selection.effectiveRecords.map((r) => r.id)).toEqual(["rec-v3"]);
    expect(selection.supersededCount).toBe(2);
    expect(selection.failedCount).toBe(0);
  });

  it("handles cyclic previousResultId pointers without infinite recursion", () => {
    const a = makeRec({ id: "rec-a", resultId: "res-a", previousResultId: "res-b", status: "completed" });
    const b = makeRec({ id: "rec-b", resultId: "res-b", previousResultId: "res-a", status: "completed" });
    const superseded = collectSupersededRecordIds([a, b]);
    expect(superseded.has("rec-a")).toBe(true);
    expect(superseded.has("rec-b")).toBe(true);
  });

  it("deduplicates duplicateOfResultId, answerImageSha256, and non-simulated pageKey keeping newest non-failed", () => {
    const orig = makeRec({ id: "rec-orig", resultId: "res-orig", score: 4, createdAt: "2026-11-20T08:00:00Z" });
    const dupNewer = makeRec({
      id: "rec-dup",
      resultId: "res-dup",
      duplicateOfResultId: "res-orig",
      score: 6,
      createdAt: "2026-11-20T08:10:00Z"
    });
    const dupFailed = makeRec({
      id: "rec-dup-fail",
      resultId: "res-dup-fail",
      duplicateOfResultId: "res-orig",
      score: 0,
      status: "failed",
      createdAt: "2026-11-20T08:20:00Z"
    });
    const shaOld = makeRec({ id: "rec-sha-1", answerImageSha256: "abc123", score: 2, createdAt: "2026-11-20T08:01:00Z" });
    const shaNew = makeRec({ id: "rec-sha-2", answerImageSha256: "abc123", score: 8, createdAt: "2026-11-20T08:02:00Z" });
    const pgOld = makeRec({ id: "rec-pg-1", pageKey: "zhixue:p1", score: 3, createdAt: "2026-11-20T08:03:00Z" });
    const pgNew = makeRec({ id: "rec-pg-2", pageKey: "zhixue:p1", score: 9, createdAt: "2026-11-20T08:04:00Z" });
    const simA = makeRec({ id: "rec-sim-1", pageKey: "sim-slot-1", isSimulated: true, score: 5, createdAt: "2026-11-20T08:05:00Z" });
    const simB = makeRec({ id: "rec-sim-2", pageKey: "sim-slot-1", isSimulated: true, score: 7, createdAt: "2026-11-20T08:06:00Z" });

    const sel = selectEffectiveRecords([orig, dupNewer, dupFailed, shaOld, shaNew, pgOld, pgNew, simA, simB]);
    expect(sel.effectiveRecords.map((r) => r.id)).toEqual([
      "rec-sha-2",
      "rec-pg-2",
      "rec-sim-1",
      "rec-sim-2",
      "rec-dup"
    ]);
    expect(sel.supersededCount).toBe(3); // rec-orig, rec-sha-1, rec-pg-1
    expect(sel.failedCount).toBe(1); // rec-dup-fail
  });

  it("resolves effective total score ONLY for manual_site_edit_confirmed with finite suggestedScore", () => {
    const unreviewed = makeRec({ id: "r1", score: 6 });
    expect(hasConfirmedManualScoreOverride(unreviewed)).toBe(false);
    expect(resolveEffectiveTotalScore(unreviewed)).toBe(6);

    const suggestedOnly = makeRec({
      id: "r2",
      score: 6,
      humanReview: { status: "suggested_change", suggestedScore: 8 }
    });
    expect(hasConfirmedManualScoreOverride(suggestedOnly)).toBe(false);
    expect(resolveEffectiveTotalScore(suggestedOnly)).toBe(6);

    const confirmedNoNumber = makeRec({
      id: "r3",
      score: 6,
      humanReview: { status: "manual_site_edit_confirmed", suggestedScore: Number.NaN }
    });
    expect(hasConfirmedManualScoreOverride(confirmedNoNumber)).toBe(false);
    expect(resolveEffectiveTotalScore(confirmedNoNumber)).toBe(6);

    const confirmedValid = makeRec({
      id: "r4",
      score: 6,
      humanReview: { status: "manual_site_edit_confirmed", suggestedScore: 9 }
    });
    expect(hasConfirmedManualScoreOverride(confirmedValid)).toBe(true);
    expect(resolveEffectiveTotalScore(confirmedValid)).toBe(9);
  });
});
