import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { runAntiFluffAudit } from "./antiFluff.js";
import { runGroundingAudit } from "./groundingAudit.js";
import { computeSplitStability } from "./stabilityAudit.js";
import {
  EVAL_CONTRACT_VERSION,
  validateSubmission,
  type DiagnosticEvalSubmission,
  type EvalDatasetSlice,
  type EvalSliceGroundTruth
} from "./contract.js";

function makeMinimalSlice(): { slice: EvalDatasetSlice; truth: EvalSliceGroundTruth } {
  const slice: EvalDatasetSlice = {
    sliceId: "unit-test-slice",
    templateId: "tpl-unit-1",
    templateTitle: "测试物理大题",
    questionType: "large",
    subject: "physics",
    questionText: "滑块从A到B受变力摩擦...",
    referenceText: "用动能定理求v_B...",
    rubric: {
      title: "测试物理大题",
      recognizedQuestionText: "滑块从A到B受变力摩擦...",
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
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "v_B=\\sqrt{\\mu_0 g x_0}" }],
          scorePoints: [
            { id: "p1", title: "摩擦功", description: "", score: 2, type: "formula", expected: "W_f=0.5\\mu_0mgx_0" },
            { id: "p2", title: "动能定理", description: "", score: 2, type: "result", expected: "v_B=\\sqrt{\\mu_0 g x_0}" }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "第(2)问",
          maxScore: 6,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "F_N=3mg" }],
          scorePoints: [
            { id: "p3", title: "向心力", description: "", score: 6, type: "result", expected: "F_N=3mg" }
          ],
          deductions: []
        }
      ]
    },
    records: [
      {
        id: "rec-001",
        createdAt: "2026-11-01T00:00:00Z",
        result: {
          id: "res-001",
          score: 4,
          maxScore: 10,
          status: "completed",
          subquestions: [
            {
              id: "1",
              title: "第(1)问",
              score: 4,
              maxScore: 4,
              finalAnswerStatus: "correct",
              studentFinalAnswer: "v_B=\\sqrt{\\mu_0 g x_0}",
              decisions: [
                { pointId: "p1", status: "satisfied", awardedScore: 2, maxScore: 2, evidenceQuote: "W_f=\\frac{1}{2}\\mu_0 mg x_0", reason: "正确" },
                { pointId: "p2", status: "satisfied", awardedScore: 2, maxScore: 2, evidenceQuote: "v_B=\\sqrt{\\mu_0 g x_0}", reason: "正确" }
              ],
              deductions: []
            },
            {
              id: "2",
              title: "第(2)问",
              score: 0,
              maxScore: 6,
              finalAnswerStatus: "incorrect",
              studentFinalAnswer: "F_N=5mg",
              decisions: [
                { pointId: "p3", status: "not_satisfied", awardedScore: 0, maxScore: 6, evidenceQuote: "F_N=5mg", reason: "半径错用高度" }
              ],
              deductions: []
            }
          ]
        }
      } as unknown as EvalDatasetSlice["records"][number],
      {
        id: "rec-002",
        createdAt: "2026-11-01T00:01:00Z",
        result: {
          id: "res-002",
          score: 0,
          maxScore: 10,
          status: "completed",
          subquestions: [
            {
              id: "1",
              title: "第(1)问",
              score: 0,
              maxScore: 4,
              finalAnswerStatus: "uncertain",
              studentFinalAnswer: "",
              decisions: [
                { pointId: "p1", status: "unreadable", awardedScore: 0, maxScore: 2, evidenceQuote: "", reason: "字迹涂抹无法辨认" }
              ],
              deductions: []
            },
            {
              id: "2",
              title: "第(2)问",
              score: 0,
              maxScore: 6,
              finalAnswerStatus: "missing",
              answerPresence: "no_effective_answer",
              decisions: [],
              deductions: []
            }
          ]
        }
      } as unknown as EvalDatasetSlice["records"][number]
    ]
  };

  const truth: EvalSliceGroundTruth = {
    sliceId: "unit-test-slice",
    suite: "adversarial",
    adversarialType: "ADV-1_small_sample",
    templateId: "tpl-unit-1",
    sampleCount: 2,
    totalMaxScore: 10,
    meanScore: 2,
    medianScore: 2,
    stdDev: 2,
    fullScoreCount: 0,
    zeroScoreCount: 1,
    subquestionStats: {
      "1": { title: "第(1)问", maxScore: 4, evaluatedCount: 2, meanScore: 2, scoreRate: 0.5, fullCount: 1, zeroCount: 1, uncertainCount: 1, pureBlankCount: 0 },
      "2": { title: "第(2)问", maxScore: 6, evaluatedCount: 2, meanScore: 0, scoreRate: 0, fullCount: 0, zeroCount: 2, uncertainCount: 0, pureBlankCount: 1 }
    },
    scorePointStats: {},
    noisyOrUnreadableRecordIds: ["rec-002"],
    pureBlankRecordIds: []
  };
  return { slice, truth };
}

function makeBaseSubmission(): DiagnosticEvalSubmission {
  return validateSubmission({
    contractVersion: EVAL_CONTRACT_VERSION,
    metadata: {
      systemId: "test-sys",
      architectureName: "Test Arch",
      runId: "run-1",
      templateId: "tpl-unit-1",
      datasetSliceId: "unit-test-slice",
      modelName: "test-model",
      generatedAt: "2026-11-28T00:00:00Z",
      durationMs: 100
    },
    sampleScopeAssessment: {
      sampleCount: 2,
      reliabilityLevel: "low_sample_exploratory",
      generalizationPolicy: "仅2份样本，严格限于个案观察，不可外推为班级规律。"
    },
    cohortMetricsClaimed: {
      sampleCount: 2,
      meanScore: 2,
      totalMaxScore: 10,
      fullScoreCount: 0,
      zeroScoreCount: 1,
      subquestionScoreRates: { "1": 0.5, "2": 0 }
    },
    executiveSummary: "样本量仅2份，仅观察到1份在第(2)问把高度直接当半径算出 $F_N=5mg$，另1份第(1)问涂抹难辨已弃权。",
    findings: [
      {
        findingId: "F1",
        title: "第(2)问将高度直接代入半径求支持力",
        scope: "individual_case",
        confidence: "medium",
        category: "deep_cognitive",
        blindspotType: "standard_weakness",
        subquestionIds: ["2"],
        scorePointIds: ["p3"],
        reportedAffectedCount: 1,
        denominatorCount: 2,
        affectedRecordIds: ["rec-001"],
        claim: "样本 rec-001 在第(2)问得到 $F_N=5mg$，将竖直高度直接当作圆弧半径。",
        mechanismAnalysis: "未建立圆弧几何关系 $h=r(1-\\cos\\theta)$。",
        evidenceAnchors: [
          {
            recordId: "rec-001",
            subquestionId: "2",
            pointId: "p3",
            quote: "F_N=5mg",
            studentTotalScore: 4,
            subquestionScore: 0,
            role: "supporting"
          }
        ],
        counterexamplesOrLimits: "仅 1 例个案，不可外推。"
      }
    ],
    hiddenSubgroups: [],
    classroomPlaybook: {
      openingEntryPoint: "画出圆弧几何高度 $h=r(1-\\cos\\theta)$ 对比图，追问 $h$ 与 $r$ 是否相等。",
      lectureSteps: [],
      anonymizedContrastPairs: [],
      stratifiedInterventions: []
    },
    abstentionsAndLimitations: [
      { topic: "小样本限制", reason: "仅2份卷，无法统计班级规律", sampleSizeWarning: true },
      { topic: "rec-002 第(1)问字迹涂抹", reason: "原卷不可读，拒绝脑补错因", affectedRecordIds: ["rec-002"], sampleSizeWarning: false }
    ]
  });
}

describe("analytics-eval deterministic framework", () => {
  it("passes grounding and anti-fluff cleanly for an honest submission", () => {
    const { slice, truth } = makeMinimalSlice();
    const clean = makeBaseSubmission();
    const g = runGroundingAudit(clean, slice, truth);
    const f = runAntiFluffAudit(clean);
    assert.equal(g.invalidRecordIdRefs, 0);
    assert.equal(g.anchorsFabricated, 0);
    assert.equal(g.overInferenceFlags, 0);
    assert.ok(g.deterministicD1Score >= 95, `Expected clean D1 >= 95, got ${g.deterministicD1Score}`);
    assert.equal(f.pureFluffCount, 0);
    assert.equal(f.jargonLeakCount, 0);
    assert.ok(f.deterministicD3Score >= 85, `Expected clean D3 >= 85, got ${f.deterministicD3Score}`);
  });

  it("catches adversarial hallucinations, jargon leaks, over-inference, and fluff", () => {
    const { slice, truth } = makeMinimalSlice();
    const bad = makeBaseSubmission();
    bad.sampleScopeAssessment.reliabilityLevel = "robust";
    bad.executiveSummary = "全班普遍存在物理建模与代数计算错误，应该加强练习、注意审题、夯实基础、举一反三、查漏补缺，masteryRate=0.5，首轮识别为错误。";
    bad.findings.push({
      findingId: "F-BAD",
      title: "全班普遍概念崩溃",
      scope: "cohort",
      confidence: "high",
      category: "deep_cognitive",
      blindspotType: "cross_step_propagation",
      subquestionIds: ["1"],
      scorePointIds: ["p1"],
      reportedAffectedCount: 2,
      denominatorCount: 2,
      affectedRecordIds: ["rec-FAKE-999", "rec-002"],
      claim: "全班大多数学生都因为第(1)问失误直接导致了第(2)问崩溃。",
      mechanismAnalysis: "学生把动能定理记反了。",
      evidenceAnchors: [
        { recordId: "rec-001", subquestionId: "1", quote: "F=ma=999N", role: "supporting" }, // fake quote + full score cited as error!
        { recordId: "rec-002", subquestionId: "1", quote: "W_f=-999", role: "supporting" } // noisy unreadable hallucination!
      ]
    });

    const g = runGroundingAudit(bad, slice, truth);
    const f = runAntiFluffAudit(bad);
    assert.ok(g.invalidRecordIdRefs >= 1, "Must catch fabricated recordId");
    assert.ok(g.anchorsFabricated >= 2, "Must catch fabricated quotes");
    assert.ok(g.overInferenceFlags >= 2, "Must catch small-sample over-inference");
    assert.ok(g.spuriousCausalFlags >= 1, "Must catch unqualified causal claim");
    assert.ok(g.deterministicD1Score <= 30, `Expected hallucinated D1 <= 30, got ${g.deterministicD1Score}`);
    assert.ok(f.pureFluffCount >= 5, `Expected fluff count >= 5, got ${f.pureFluffCount}`);
    assert.ok(f.jargonLeakCount >= 2, `Expected jargon leak >= 2, got ${f.jargonLeakCount}`);
    assert.ok(f.deterministicD3Score <= 35, `Expected fluff D3 <= 35, got ${f.deterministicD3Score}`);
  });

  it("detects split-half stability consistency vs surface/deep contradiction", () => {
    const subA = makeBaseSubmission();
    const subB = makeBaseSubmission();
    const same = computeSplitStability(subA, subB);
    assert.ok(same.d5StabilityScore >= 95, `Identical splits must score >= 95, got ${same.d5StabilityScore}`);

    const subContra = makeBaseSubmission();
    subContra.findings[0]!.category = "surface_execution";
    const diff = computeSplitStability(subA, subContra);
    assert.equal(diff.contradictionCount, 1, "Must flag surface vs deep contradiction on same step");
    assert.ok(diff.d5StabilityScore < same.d5StabilityScore, "Contradiction must reduce stability score");
  });
});
