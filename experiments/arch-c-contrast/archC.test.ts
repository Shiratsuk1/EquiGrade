import { describe, expect, it } from "vitest";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import { buildStage1CohortFingerprints } from "./stage1Fingerprint.js";
import { selectContrastivePairs } from "./stage2Pairer.js";
import { backProjectDiagnosesToCohort } from "./stage4BackProjector.js";
import type { ContrastiveMicroDiagnosis } from "./types.js";

function makeRecord(params: {
  id: string;
  score1p1: number;
  score1p2: number;
  score2p1: number;
  score2p2: number;
  ans1?: string;
  ans2?: string;
  lines?: Array<{ id: string; text: string; status?: "active" | "uncertain" }>;
  blank2?: boolean;
  unreadable2?: boolean;
}): AnalyticsTemplateRecordSnapshot {
  const sq1Score = params.score1p1 + params.score1p2;
  const sq2Score = params.score2p1 + params.score2p2;
  const total = sq1Score + sq2Score;
  return {
    id: params.id,
    createdAt: "2026-11-20T10:00:00.000Z",
    answerImageUrl: `/api/history-assets/test/${params.id}.jpg`,
    result: {
      id: `res-${params.id}`,
      studentId: `stu-${params.id}`,
      fileName: `${params.id}.jpg`,
      score: total,
      maxScore: 10,
      status: params.unreadable2 ? "needs_review" : "completed",
      reviewReasons: [],
      modelName: "test-model",
      rubricVersion: 1,
      metrics: {
        ruleCoverage: 1,
        evidenceTraceability: 1,
        autoDecisionRate: 1,
        ambiguityRate: 0,
        durationMs: 100
      },
      evidence: {
        lines: (params.lines ?? [
          { id: "l1", text: "由动能定理 qU = 1/2 m v^2", status: "active" },
          { id: "l2", text: "qvB = mv^2/R", status: "active" }
        ]).map((l) => ({
          id: l.id,
          text: l.text,
          status: l.status ?? "active",
          confidence: l.status === "uncertain" ? 0.3 : 0.95
        })),
        finalAnswers: [],
        ambiguities: []
      },
      subquestions: [
        {
          id: "1",
          title: "第(1)问",
          score: sq1Score,
          maxScore: 4,
          finalAnswerStatus: sq1Score === 4 ? "correct" : "incorrect",
          answerPresence: "confirmed_answer",
          studentFinalAnswer: params.ans1 ?? (sq1Score === 4 ? "v=2m/s" : "v=4m/s"),
          decisions: [
            {
              subquestionId: "1",
              pointId: "P1",
              status: params.score1p1 === 2 ? "satisfied" : "not_satisfied",
              confidence: 0.95,
              awardedScore: params.score1p1,
              maxScore: 2,
              evidenceLineIds: ["l1"],
              reason: params.score1p1 === 2 ? "公式正确" : "动能定理系数漏写1/2"
            },
            {
              subquestionId: "1",
              pointId: "P2",
              status: params.score1p2 === 2 ? "satisfied" : "not_satisfied",
              confidence: 0.95,
              awardedScore: params.score1p2,
              maxScore: 2,
              evidenceLineIds: ["l1"],
              reason: params.score1p2 === 2 ? "结果正确" : "开方计算失误"
            }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "第(2)问",
          score: sq2Score,
          maxScore: 6,
          finalAnswerStatus: params.blank2
            ? "missing"
            : params.unreadable2
              ? "uncertain"
              : sq2Score === 6
                ? "correct"
                : "incorrect",
          answerPresence: params.blank2 ? "no_effective_answer" : "confirmed_answer",
          studentFinalAnswer: params.blank2 ? "" : (params.ans2 ?? (sq2Score === 6 ? "R=0.5m" : "R=1.0m")),
          decisions: [
            {
              subquestionId: "2",
              pointId: "P3",
              status: params.blank2
                ? "not_present"
                : params.unreadable2
                  ? "unreadable"
                  : params.score2p1 === 3
                    ? "satisfied"
                    : "not_satisfied",
              confidence: params.unreadable2 ? 0.2 : 0.95,
              awardedScore: params.score2p1,
              maxScore: 3,
              evidenceLineIds: ["l2"],
              reason: params.score2p1 === 3 ? "洛伦兹力方程正确" : "半径几何关系错将直径当半径"
            },
            {
              subquestionId: "2",
              pointId: "P4",
              status: params.blank2
                ? "not_present"
                : params.unreadable2
                  ? "unreadable"
                  : params.score2p2 === 3
                    ? "satisfied"
                    : "not_satisfied",
              confidence: params.unreadable2 ? 0.2 : 0.95,
              awardedScore: params.score2p2,
              maxScore: 3,
              evidenceLineIds: ["l2"],
              reason: params.score2p2 === 3 ? "结果正确" : "终值错误"
            }
          ],
          deductions: []
        }
      ]
    }
  };
}

function makeFixtureTemplate(records: AnalyticsTemplateRecordSnapshot[]): AnalyticsTemplateSnapshot {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "带电粒子在磁场中偏转测试题",
    builtIn: false,
    createdAt: "2026-11-20T09:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    questionText: "已知粒子经电压 U 加速后进入匀强磁场 B，求(1)速度 v；(2)偏转半径 R。",
    referenceText: "(1) qU = 1/2 m v^2 => v=2m/s; (2) qvB = mv^2/R => R=0.5m",
    rubric: {
      title: "带电粒子偏转",
      recognizedQuestionText: "",
      version: 1,
      status: "saved",
      questionType: "large",
      totalScore: 10,
      warnings: [],
      subquestions: [
        {
          id: "1",
          title: "第(1)问",
          maxScore: 4,
          finalAnswerPolicy: "process_required",
          finalAnswers: [{ expression: "2", unit: "m/s" }],
          scorePoints: [
            { id: "P1", title: "动能定理列式", description: "qU=1/2mv^2", score: 2, type: "formula", expected: "qU=\\frac{1}{2}mv^2" },
            { id: "P2", title: "速度结果", description: "v=2m/s", score: 2, type: "result", expected: "2\\mathrm{m/s}" }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "第(2)问",
          maxScore: 6,
          finalAnswerPolicy: "process_required",
          finalAnswers: [{ expression: "0.5", unit: "m" }],
          scorePoints: [
            { id: "P3", title: "洛伦兹力与几何半径", description: "qvB=mv^2/R", score: 3, type: "formula", expected: "qvB=\\frac{mv^2}{R}" },
            { id: "P4", title: "半径结果", description: "R=0.5m", score: 3, type: "result", expected: "0.5\\mathrm{m}" }
          ],
          deductions: []
        }
      ]
    },
    records
  };
}

describe("Arch-C deterministic stages (Stage 1, Stage 2, Stage 4A)", () => {
  it("extracts vectors, selects all 4 contrastive pair types, and back-projects deterministically", () => {
    const records: AnalyticsTemplateRecordSnapshot[] = [
      // Perfect script (10/10)
      makeRecord({ id: "r01", score1p1: 2, score1p2: 2, score2p1: 3, score2p2: 3 }),
      // Near-perfect (7/10, lost P4 only -> loss 3)
      makeRecord({ id: "r02", score1p1: 2, score1p2: 2, score2p1: 3, score2p2: 0, ans2: "R=1.0m" }),
      // Same-score divergent A: 4/10 -> aced (1), failed (2)
      makeRecord({ id: "r03", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0, ans2: "R=2.0m" }),
      // Same-score divergent B: 5/10 (diff=1) -> failed (1), got P3+P1
      makeRecord({ id: "r04", score1p1: 2, score1p2: 0, score2p1: 3, score2p2: 0, ans1: "v=4m/s", ans2: "R=1.0m" }),
      // Same-score divergent C: 4/10 -> failed (1), got P3 (3) + partial -> let's make 6/10 vs 6/10 too
      makeRecord({ id: "r05", score1p1: 0, score1p2: 0, score2p1: 3, score2p2: 3, ans1: "v=1m/s" }),
      makeRecord({ id: "r06", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0, ans2: "R=2.0m" }),
      makeRecord({ id: "r07", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0, ans2: "R=2.0m" }),
      makeRecord({ id: "r08", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0, ans2: "R=2.0m" }),
      // Blank on (2) - should be excluded from active misconception count
      makeRecord({ id: "r09", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0, blank2: true }),
      // Unreadable on (2) - should be excluded from active misconception count
      makeRecord({ id: "r10", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0, unreadable2: true, ans2: "" })
    ];

    const stage1 = buildStage1CohortFingerprints(makeFixtureTemplate(records));
    expect(stage1.effectiveCount).toBe(10);
    expect(stage1.stepSchema.map((s) => s.stepKey)).toEqual(["1::P1", "1::P2", "2::P3", "2::P4"]);
    expect(stage1.fingerprints[0]!.strategyTags).toContain("动能定理");

    const stage2 = selectContrastivePairs(stage1);
    expect(stage2.pairCountsByType.same_score_divergent).toBeGreaterThanOrEqual(1);
    expect(stage2.pairCountsByType.near_perfect_ceiling).toBeGreaterThanOrEqual(1);
    expect(stage2.pairCountsByType.boundary_watershed).toBeGreaterThanOrEqual(1);
    expect(stage2.pairCountsByType.cross_item_transfer).toBeGreaterThanOrEqual(1);

    const transferPair = stage2.selectedPairs.find((p) => p.pairType === "cross_item_transfer")!;
    const mockDiag: ContrastiveMicroDiagnosis = {
      pairId: transferPair.pairId,
      pairType: "cross_item_transfer",
      pairTypeLabel: transferPair.pairTypeLabel,
      anchorRecordId: transferPair.anchor.recordId,
      anchorAnonymousCode: transferPair.anchor.anonymousCode,
      contrastRecordId: transferPair.contrast.recordId,
      contrastAnonymousCode: transferPair.contrast.anonymousCode,
      abstained: false,
      evidenceSufficiency: "sufficient",
      divergenceSubquestionId: "2",
      divergenceStepKey: "2::P3",
      divergenceStepLabel: "洛伦兹力与几何半径",
      anchorVisibleEvidence: ["qU = 1/2 m v^2"],
      contrastVisibleEvidence: ["R=2.0m"],
      divergenceMechanism: "第(1)问掌握动能定理，第(2)问几何半径关系错误",
      divergenceNature: "deep_mental_model_gap",
      surfaceVsDeepExplanation: "属于深层几何图景模型缺陷而非简单算术失误。",
      cognitiveThresholdOrTrap: "直径与半径几何约束混淆",
      backProjectionPredicate: {
        targetSubquestionIds: ["2"],
        requiredFailedSteps: ["2::P3"],
        requiredSatisfiedSteps: ["1::P1", "1::P2"],
        observedWrongPatterns: ["R=2.0m"],
        requireAttemptedNotBlank: true,
        predicateSummary: "第(1)问满分但第(2)问几何半径列式失误"
      },
      classroomSideBySide: {
        projectionTitle: "从加速到偏转：几何半径失灵诊断",
        anchorDisplayLabel: "第(1)问满分过程",
        contrastDisplayLabel: "第(2)问错解过程",
        guidingQuestions: ["为什么同一张卷子第(1)问全对，第(2)问半径错了一倍？"],
        boardContrastLatex: "R = \\frac{d}{2} \\quad \\text{vs} \\quad R = d"
      },
      scopeCaveat: "待 Stage 4 回扫确认全班普及度",
      verificationNotes: []
    };

    const patterns = backProjectDiagnosesToCohort({
      stage1,
      stage2,
      diagnoses: [mockDiag]
    });
    expect(patterns).toHaveLength(1);
    // r03, r06, r07, r08 matched (4 active scripts); r09 blank excluded, r10 unreadable excluded!
    expect(patterns[0]!.affectedCount).toBe(4);
    expect(patterns[0]!.affectedRecordIds).toEqual(["r03", "r06", "r07", "r08"]);
    expect(patterns[0]!.backProjectionAudit.excludedBlankCount).toBe(1);
    expect(patterns[0]!.backProjectionAudit.excludedUncertainCount).toBe(1);
    // Since N=10 < 15, small-sample guard caps scopeTier at "subgroup_cluster" (never "cohort_wide")
    expect(patterns[0]!.scopeTier).toBe("subgroup_cluster");
    expect(patterns[0]!.counterexampleRecordIds).toContain("r01");
  });

  it("skips near_perfect_ceiling cleanly when no perfect script exists (never forces bogus pairs)", () => {
    const records: AnalyticsTemplateRecordSnapshot[] = [
      makeRecord({ id: "a1", score1p1: 2, score1p2: 2, score2p1: 0, score2p2: 0 }),
      makeRecord({ id: "a2", score1p1: 0, score1p2: 0, score2p1: 3, score2p2: 0 })
    ];
    const stage1 = buildStage1CohortFingerprints(makeFixtureTemplate(records));
    const stage2 = selectContrastivePairs(stage1);
    expect(stage2.pairCountsByType.near_perfect_ceiling).toBe(0);
    expect(stage2.skippedPairTypes.some((s) => s.pairType === "near_perfect_ceiling")).toBe(true);
  });
});
