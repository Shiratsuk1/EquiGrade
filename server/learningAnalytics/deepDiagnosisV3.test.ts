import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  CohortAnalyticsL2Briefing,
  DeepCohortDiagnosisV3,
  Rubric,
  SubquestionResult
} from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import {
  buildWrongAnswerClusterKey,
  computeCohortAnalyticsL1,
  readCachedL2Briefing
} from "../learningAnalytics.js";
import { generateClassMisconceptionDeck } from "../reports/classMisconceptionDeck.js";
import { generateStudentDiagnosisReport } from "../reports/studentDiagnosisReport.js";
import { selectContrastivePairs } from "./contrastivePairer.js";
import {
  computeCrossSubquestionDependencies,
  computeSameScoreDivergentClusters,
  computeSampleQualitySignals,
  extractRichRecordProfiles,
  fisherExactTwoSided
} from "./deterministicProber.js";
import {
  projectDeepDiagnosisToSlice,
  runDeepDiagnosisEvidenceGate,
  sanitizeDeepDiagnosisText
} from "./evidenceGate.js";

function makeTwoSubqRubric(): Rubric {
  return {
    title: "板块与碰撞综合测试题",
    recognizedQuestionText: "质量为 m 的物块在木板上滑行并与弹性物块碰撞。",
    version: 1,
    status: "saved",
    questionType: "large",
    totalScore: 10,
    warnings: [],
    subquestions: [
      {
        id: "1",
        title: "(1) 共速时间与相对位移",
        maxScore: 5,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "t = \\frac{5v_0}{7\\mu g}, d = \\frac{5v_0^2}{49\\mu g}" }],
        scorePoints: [
          { id: "1-1", title: "动量守恒方程", description: "", score: 2, type: "formula", expected: "5mv_0 = 7mv_1" },
          { id: "1-2", title: "加速度与位移求解", description: "", score: 3, type: "result", expected: "d = \\frac{5v_0^2}{49\\mu g}" }
        ],
        deductions: []
      },
      {
        id: "2",
        title: "(2) 弹性正碰后速度",
        maxScore: 5,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "v_{B1}=-\\frac{1}{7}v_0, v_{C1}=\\frac{4}{7}v_0" }],
        scorePoints: [
          { id: "2-1", title: "碰撞动量与机械能守恒", description: "", score: 3, type: "formula", expected: "2mv_1 = 2mv_{B1} + 3mv_{C1}" },
          { id: "2-2", title: "碰后速度数值求解", description: "", score: 2, type: "result", expected: "v_{B1}=-\\frac{1}{7}v_0" }
        ],
        deductions: []
      }
    ]
  };
}

function makeRecord(params: {
  id: string;
  studentId?: string;
  s1Score: number;
  s2Score: number;
  s1Ans?: string;
  s2Ans?: string;
  s1Quote?: string;
  s2Quote?: string;
  noisy?: boolean;
  blank?: boolean;
  createdAt?: string;
}): AnalyticsTemplateRecordSnapshot {
  const s1Blank = Boolean(params.blank);
  const s2Blank = Boolean(params.blank);
  const sq1: SubquestionResult = {
    id: "1",
    title: "(1)",
    score: params.s1Score,
    maxScore: 5,
    finalAnswerStatus: s1Blank ? "missing" : params.noisy ? "uncertain" : params.s1Score === 5 ? "correct" : "incorrect",
    answerPresence: s1Blank ? "no_effective_answer" : "confirmed_answer",
    studentFinalAnswer: s1Blank ? "" : (params.s1Ans ?? (params.s1Score === 5 ? "t=5v_0/(7\\mu g), d=5v_0^2/(49\\mu g)" : "d=t\\cdot a")),
    finalAnswerConfidence: params.noisy ? 0.55 : 0.96,
    decisions: [
      {
        subquestionId: "1",
        pointId: "1-1",
        status: s1Blank ? "not_present" : params.s1Score >= 2 ? "satisfied" : "not_satisfied",
        decisionSource: "model",
        awardedScore: params.s1Score >= 2 ? 2 : 0,
        maxScore: 2,
        evidenceLineIds: [],
        evidenceQuote: params.s1Quote ?? (params.s1Score >= 2 ? "5mv_0 = 7mv_1" : "f = \\mu 5mg = ma"),
        reason: "",
        confidence: params.noisy ? 0.5 : 0.95,
        requiresReview: Boolean(params.noisy)
      },
      {
        subquestionId: "1",
        pointId: "1-2",
        status: s1Blank ? "not_present" : params.noisy ? "unreadable" : params.s1Score === 5 ? "satisfied" : "not_satisfied",
        decisionSource: "model",
        awardedScore: params.s1Score === 5 ? 3 : 0,
        maxScore: 3,
        evidenceLineIds: [],
        evidenceQuote: params.s1Quote ?? (params.s1Score === 5 ? "d = \\frac{5v_0^2}{49\\mu g}" : "d = t \\cdot a"),
        reason: "",
        confidence: params.noisy ? 0.5 : 0.95,
        requiresReview: Boolean(params.noisy)
      }
    ],
    deductions: []
  };

  const sq2: SubquestionResult = {
    id: "2",
    title: "(2)",
    score: params.s2Score,
    maxScore: 5,
    finalAnswerStatus: s2Blank ? "missing" : params.noisy ? "uncertain" : params.s2Score === 5 ? "correct" : "incorrect",
    answerPresence: s2Blank ? "no_effective_answer" : "confirmed_answer",
    studentFinalAnswer: s2Blank ? "" : (params.s2Ans ?? (params.s2Score === 5 ? "v_{B1}=-\\frac{1}{7}v_0, v_{C1}=\\frac{4}{7}v_0" : "v_{B1}=+\\frac{1}{7}v_0")),
    finalAnswerConfidence: params.noisy ? 0.55 : 0.96,
    decisions: [
      {
        subquestionId: "2",
        pointId: "2-1",
        status: s2Blank ? "not_present" : params.s2Score >= 3 ? "satisfied" : "not_satisfied",
        decisionSource: "model",
        awardedScore: params.s2Score >= 3 ? 3 : 0,
        maxScore: 3,
        evidenceLineIds: [],
        evidenceQuote: params.s2Quote ?? (params.s2Score >= 3 ? "2mv_1 = 2mv_{B1} + 3mv_{C1}" : "7mv_1 = 7mv_{B1} + 3mv_{C1}"),
        reason: "",
        confidence: params.noisy ? 0.5 : 0.95,
        requiresReview: Boolean(params.noisy)
      },
      {
        subquestionId: "2",
        pointId: "2-2",
        status: s2Blank ? "not_present" : params.noisy ? "unreadable" : params.s2Score === 5 ? "satisfied" : "not_satisfied",
        decisionSource: "model",
        awardedScore: params.s2Score === 5 ? 2 : 0,
        maxScore: 2,
        evidenceLineIds: [],
        evidenceQuote: params.s2Quote ?? (params.s2Score === 5 ? "v_{B1}=-\\frac{1}{7}v_0" : "v_{B1}=+\\frac{1}{7}v_0"),
        reason: "",
        confidence: params.noisy ? 0.5 : 0.95,
        requiresReview: Boolean(params.noisy)
      }
    ],
    deductions: []
  };

  return {
    id: params.id,
    createdAt: params.createdAt ?? "2026-11-28T08:00:00.000Z",
    answerImageUrl: `/api/history-assets/tpl/${params.id}.png`,
    result: {
      id: `res-${params.id}`,
      studentId: params.studentId ?? `张三_${params.id}`,
      fileName: `${params.id}.png`,
      score: params.s1Score + params.s2Score,
      maxScore: 10,
      status: params.noisy ? "needs_review" : "completed",
      reviewReasons: params.noisy ? ["字迹涂改存疑"] : [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [sq1, sq2],
      metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 500 },
      modelName: "deepseek-v4.1-flash",
      rubricVersion: 1
    }
  };
}

function makeTemplate(records: AnalyticsTemplateRecordSnapshot[]): AnalyticsTemplateSnapshot {
  return {
    id: "tpl-v3-test",
    title: "板块与碰撞综合测试题",
    builtIn: false,
    createdAt: "2026-11-28T07:00:00.000Z",
    updatedAt: "2026-11-28T09:00:00.000Z",
    questionText: "质量为 m 的物块在木板上滑行并与弹性物块碰撞。",
    referenceText: "按动量守恒与弹性碰撞方程联立求解。",
    rubric: makeTwoSubqRubric(),
    records
  };
}

describe("EquiGrade Deep Diagnosis V3 — Tri-Core Production Engine", () => {
  it("fixes multi-variable equation collision in buildWrongAnswerClusterKey while preserving single-variable behavior", () => {
    const rubric = makeTwoSubqRubric();
    const sq1 = rubric.subquestions[0]!;
    const sq2 = rubric.subquestions[1]!;

    // Multi-variable: different first variable MUST NOT collide even when second variable is identical
    const k1 = buildWrongAnswerClusterKey("t = \\frac{5v_0}{7\\mu g}, d = \\frac{5v_0^2}{49\\mu g}", sq1);
    const k2 = buildWrongAnswerClusterKey("t = \\frac{2v_0}{7\\mu g}, d = \\frac{5v_0^2}{49\\mu g}", sq1);
    expect(k1).not.toBe(k2);
    expect(k1.startsWith("multi:")).toBe(true);

    // Multi-variable sign flip on first variable must stay distinct
    const v1 = buildWrongAnswerClusterKey("v_{B1} = +\\frac{1}{7}v_0, v_{C1} = \\frac{4}{7}v_0", sq2);
    const v2 = buildWrongAnswerClusterKey("v_{B1} = -\\frac{1}{7}v_0, v_{C1} = \\frac{4}{7}v_0", sq2);
    expect(v1).not.toBe(v2);

    // Single-variable equation preserves exact legacy LHS-stripped behavior
    const single1 = buildWrongAnswerClusterKey("v_B = \\sqrt{3\\mu_0 g x_0}", sq1);
    const single2 = buildWrongAnswerClusterKey("\\sqrt{3g\\mu_0 x_0}", sq1);
    expect(single1).toBe(single2);
  });

  it("computes exact two-sided Fisher test with zero-variance protection and detects exact 8/8/8/8 independence", () => {
    // ADV-4 exact 8/8/8/8 table -> phi = 0, fisher p = 1.0
    expect(fisherExactTwoSided(8, 8, 8, 8)).toBe(1);
    // Zero variance margins -> safe p = 1.0, no NaN
    expect(fisherExactTwoSided(0, 0, 10, 10)).toBe(1);
    expect(fisherExactTwoSided(12, 0, 0, 0)).toBe(1);

    const records: AnalyticsTemplateRecordSnapshot[] = [];
    for (let i = 0; i < 8; i += 1) records.push(makeRecord({ id: `ff-${i}`, s1Score: 0, s2Score: 0 }));
    for (let i = 0; i < 8; i += 1) records.push(makeRecord({ id: `fp-${i}`, s1Score: 0, s2Score: 5 }));
    for (let i = 0; i < 8; i += 1) records.push(makeRecord({ id: `pf-${i}`, s1Score: 5, s2Score: 0 }));
    for (let i = 0; i < 8; i += 1) records.push(makeRecord({ id: `pp-${i}`, s1Score: 5, s2Score: 5 }));

    const tpl = makeTemplate(records);
    const l1 = computeCohortAnalyticsL1(tpl, "rev-indep");
    expect(l1.subjectId).toBe("physics");
    expect(l1.gradingParadigm).toBe("stepwise_derivation");
    expect(l1.crossSubquestionDependencies).toHaveLength(1);
    const edge = l1.crossSubquestionDependencies![0]!;
    expect(edge.phi).toBe(0);
    expect(edge.fisherPValue).toBe(1);
    expect(edge.isZeroVariance).toBe(false);
    expect(edge.relationKind).toBe("decoupled_or_independent");
    expect(edge.inverseImmuneCount).toBe(8);

    // Zero-variance cohort (all full score)
    const allFull = makeTemplate(
      [1, 2, 3, 4].map((i) => makeRecord({ id: `full-${i}`, s1Score: 5, s2Score: 5 }))
    );
    const { profiles: fullProfiles } = extractRichRecordProfiles(allFull, allFull.records);
    const zeroEdges = computeCrossSubquestionDependencies(allFull, fullProfiles);
    expect(zeroEdges[0]!.isZeroVariance).toBe(true);
    expect(zeroEdges[0]!.phi).toBe(0);
    expect(zeroEdges[0]!.fisherPValue).toBe(1);
    expect(zeroEdges[0]!.relationKind).toBe("zero_variance");
  });

  it("discovers same-score 2-Medoid divergent clusters and builds strictly non-self-paired contrast pairs", () => {
    const records: AnalyticsTemplateRecordSnapshot[] = [];
    // 10 students score 5/10 via (5, 0)
    for (let i = 0; i < 10; i += 1) {
      records.push(makeRecord({ id: `gA-${i}`, s1Score: 5, s2Score: 0, s2Quote: "7mv_1 = 7mv_{B1} + 3mv_{C1}" }));
    }
    // 10 students score 5/10 via (0, 5)
    for (let i = 0; i < 10; i += 1) {
      records.push(makeRecord({ id: `gB-${i}`, s1Score: 0, s2Score: 5, s1Quote: "f = \\mu 5mg = ma" }));
    }
    // 4 full score exemplars + 4 low scorers
    for (let i = 0; i < 4; i += 1) records.push(makeRecord({ id: `full-${i}`, s1Score: 5, s2Score: 5 }));
    for (let i = 0; i < 4; i += 1) records.push(makeRecord({ id: `low-${i}`, s1Score: 2, s2Score: 0 }));

    const tpl = makeTemplate(records);
    const { stepSchema, profiles } = extractRichRecordProfiles(tpl, records);
    const sameScore = computeSameScoreDivergentClusters(tpl, profiles);
    expect(sameScore.length).toBeGreaterThanOrEqual(1);
    expect(sameScore[0]!.scoreValue).toBe(5);
    expect(sameScore[0]!.subgroups).toHaveLength(2);
    expect(sameScore[0]!.subgroups[0]!.count).toBe(10);
    expect(sameScore[0]!.subgroups[1]!.count).toBe(10);

    const deps = computeCrossSubquestionDependencies(tpl, profiles);
    const pairs = selectContrastivePairs({
      template: tpl,
      profiles,
      stepSchema,
      sameScoreClusters: sameScore,
      dependencies: deps
    });
    expect(pairs.length).toBeGreaterThanOrEqual(2);
    for (const cp of pairs) {
      expect(cp.recordIdA).not.toBe(cp.recordIdB);
      expect(cp.quoteA.length).toBeGreaterThan(0);
      expect(cp.quoteB.length).toBeGreaterThan(0);
    }
    expect(pairs.some((p) => p.contrastKind === "same_score_divergence")).toBe(true);
  });

  it("enforces D1 evidence gate: strips fabricated IDs, hydrates real scores/quotes, guards tiny samples/noise/spurious causality, and scrubs jargon", () => {
    // Tiny sample (N=4) with 2 noisy records + 1 fake ID + 1 self-pair + leaked jargon
    const records = [
      makeRecord({ id: "r1", s1Score: 2, s2Score: 0, s1Quote: "d = t \\cdot a" }),
      makeRecord({ id: "r2", s1Score: 5, s2Score: 5 }),
      makeRecord({ id: "r3", s1Score: 0, s2Score: 0, noisy: true }),
      makeRecord({ id: "r4", s1Score: 0, s2Score: 0, noisy: true })
    ];
    const tpl = makeTemplate(records);
    const l1 = computeCohortAnalyticsL1(tpl, "rev-tiny");
    const { profiles } = extractRichRecordProfiles(tpl, records);
    const deps = computeCrossSubquestionDependencies(tpl, profiles);
    const signals = computeSampleQualitySignals(tpl, profiles, l1.subquestions);
    expect(signals.reliabilityTier).toBe("insufficient");
    expect(signals.noiseRecordCount).toBe(2);

    const rawDeep: DeepCohortDiagnosisV3 = {
      version: 3,
      sampleScopeAssessment: {
        sampleCount: 999,
        reliabilityLevel: "robust",
        generalizationPolicy: "全班普遍存在概念误区，zhixue:abcd1234 暴露 deep_cognitive 问题"
      },
      openingEntryPoint: "请看 12345678-1234-1234-1234-1234567890ab，注意审题，加强练习。",
      verifiedFindings: [
        {
          findingId: "VF-1",
          title: "全班普遍在 sub_1 失分",
          verdict: "confirmed",
          scope: "cohort",
          confidence: "high",
          category: "deep_cognitive",
          blindspotType: "standard_weakness",
          subquestionIds: ["1"],
          scorePointIds: ["1-2"],
          reportedAffectedCount: 99,
          denominatorCount: 99,
          denominatorLabel: "错的分母",
          affectedRecordIds: ["r1", "FAKE_ID_999"],
          claim: "全班普遍写错位移公式",
          mechanismAnalysis: "物理建模与代数计算错误导致失分",
          evidenceAnchors: [
            {
              recordId: "r1",
              anonymousCode: "FAKE",
              subquestionId: "1",
              quote: "COMPLETELY_HALLUCINATED_FORMULA_XYZ",
              studentTotalScore: 0,
              totalMaxScore: 10,
              subquestionScore: 0,
              subquestionMaxScore: 5,
              role: "supporting"
            },
            {
              recordId: "NON_EXISTENT",
              anonymousCode: "X",
              subquestionId: "1",
              quote: "a=b",
              studentTotalScore: 0,
              totalMaxScore: 10,
              subquestionScore: 0,
              subquestionMaxScore: 5,
              role: "supporting"
            }
          ],
          counterexamplesOrLimits: "无"
        }
      ],
      hiddenSubgroups: [],
      contrastPairs: [
        // Self-pair MUST be dropped!
        {
          pairId: "BAD-SELF",
          contrastKind: "tier_watershed",
          title: "非法自配对",
          subquestionId: "1",
          recordIdA: "r1",
          anonymousCodeA: "A",
          roleA: "错",
          quoteA: "d=ta",
          scoreA: 2,
          subquestionScoreA: 2,
          subquestionMaxScore: 5,
          totalMaxScore: 10,
          recordIdB: "r1",
          anonymousCodeB: "A",
          roleB: "对",
          quoteB: "d=ta",
          scoreB: 2,
          subquestionScoreB: 2,
          divergenceSummary: "self",
          teachingPrompt: "self"
        }
      ],
      lectureSteps: [],
      stratifiedInterventions: [],
      abstentionsAndLimitations: []
    };

    const { deepDiagnosis, filteredAnchorCount } = runDeepDiagnosisEvidenceGate({
      template: tpl,
      l1,
      profiles,
      dependencies: deps,
      rawDeepDiagnosis: rawDeep,
      fallbackContrastPairs: []
    });

    expect(filteredAnchorCount).toBeGreaterThanOrEqual(3);
    expect(deepDiagnosis.sampleScopeAssessment.sampleCount).toBe(4);
    expect(deepDiagnosis.sampleScopeAssessment.reliabilityLevel).toBe("insufficient");
    expect(deepDiagnosis.contrastPairs).toHaveLength(0);

    const f1 = deepDiagnosis.verifiedFindings[0]!;
    // Tiny sample MUST downgrade verdict/scope/confidence & hydrate real scores/quotes
    expect(f1.verdict).toBe("insufficient_evidence");
    expect(f1.scope).toBe("individual_case");
    expect(f1.affectedRecordIds).toEqual(["r1"]);
    expect(f1.denominatorCount).toBe(4);
    expect(f1.evidenceAnchors).toHaveLength(1);
    expect(f1.evidenceAnchors[0]!.studentTotalScore).toBe(2);
    expect(f1.evidenceAnchors[0]!.subquestionScore).toBe(2);
    expect(f1.evidenceAnchors[0]!.quote).not.toContain("COMPLETELY_HALLUCINATED");
    expect(f1.evidenceAnchors[0]!.quote).toContain("d = t");

    // Zero UUID / hash / jargon / cliché leaks
    const joinedText = [
      deepDiagnosis.openingEntryPoint,
      deepDiagnosis.sampleScopeAssessment.generalizationPolicy,
      f1.title,
      f1.claim,
      f1.mechanismAnalysis
    ].join("\n");
    expect(joinedText).not.toMatch(/12345678-1234|zhixue:|deep_cognitive|sub_1|物理建模与代数计算错误|全班普遍/);
    expect(sanitizeDeepDiagnosisText("same_score_divergence 与 fisherPValue")).not.toMatch(/same_score_divergence|fisherPValue/);
  });

  it("projects deepDiagnosis deterministically onto parallel-class batch slices", () => {
    const records = [
      makeRecord({ id: "c1-a", s1Score: 2, s2Score: 0, createdAt: "2026-11-28T08:00:00.000Z" }),
      makeRecord({ id: "c1-b", s1Score: 5, s2Score: 5, createdAt: "2026-11-28T08:05:00.000Z" }),
      makeRecord({ id: "c2-a", s1Score: 0, s2Score: 5, createdAt: "2026-11-28T14:00:00.000Z" }),
      makeRecord({ id: "c2-b", s1Score: 0, s2Score: 5, createdAt: "2026-11-28T14:05:00.000Z" })
    ];
    const fullTpl = makeTemplate(records);
    const sliceTpl = makeTemplate(records.slice(0, 2));
    const sliceL1 = computeCohortAnalyticsL1(sliceTpl, "rev-slice");

    const fullDeep: DeepCohortDiagnosisV3 = {
      version: 3,
      sampleScopeAssessment: { sampleCount: 4, reliabilityLevel: "moderate", generalizationPolicy: "全年级" },
      openingEntryPoint: "切入点",
      verifiedFindings: [
        {
          findingId: "VF-1",
          title: "第(1)问卡点",
          verdict: "confirmed",
          scope: "subgroup",
          confidence: "medium",
          category: "deep_cognitive",
          blindspotType: "standard_weakness",
          subquestionIds: ["1"],
          scorePointIds: ["1-2"],
          reportedAffectedCount: 3,
          denominatorCount: 4,
          denominatorLabel: "全批",
          affectedRecordIds: ["c1-a", "c2-a", "c2-b"],
          claim: "第(1)问位移公式失误",
          mechanismAnalysis: "把匀加速位移错写成 t*a",
          evidenceAnchors: [],
          counterexamplesOrLimits: "边界"
        }
      ],
      hiddenSubgroups: [
        {
          subgroupId: "SG-1",
          label: "一班受阻组",
          scoreRangeDescription: "2/10",
          recordIds: ["c1-a", "c2-a"],
          reportedCount: 2,
          distinguishingMechanism: "机理"
        }
      ],
      contrastPairs: [
        {
          pairId: "CP-1",
          contrastKind: "tier_watershed",
          title: "一班内部对照",
          subquestionId: "1",
          recordIdA: "c1-a",
          anonymousCodeA: "样本 #001",
          roleA: "错",
          quoteA: "d=ta",
          scoreA: 2,
          subquestionScoreA: 2,
          subquestionMaxScore: 5,
          totalMaxScore: 10,
          recordIdB: "c1-b",
          anonymousCodeB: "样本 #002",
          roleB: "满分",
          quoteB: "d=5v_0^2/(49\\mu g)",
          scoreB: 10,
          subquestionScoreB: 5,
          divergenceSummary: "对照",
          teachingPrompt: "追问"
        },
        {
          pairId: "CP-2",
          contrastKind: "same_score_divergence",
          title: "跨班对照（切到一班后应过滤）",
          subquestionId: "1",
          recordIdA: "c1-a",
          anonymousCodeA: "样本 #001",
          roleA: "错",
          quoteA: "d=ta",
          scoreA: 2,
          subquestionScoreA: 2,
          subquestionMaxScore: 5,
          totalMaxScore: 10,
          recordIdB: "c2-a",
          anonymousCodeB: "样本 #003",
          roleB: "二班",
          quoteB: "f=5mg",
          scoreB: 5,
          subquestionScoreB: 0,
          divergenceSummary: "跨班",
          teachingPrompt: "跨班"
        }
      ],
      lectureSteps: [],
      stratifiedInterventions: [],
      abstentionsAndLimitations: []
    };

    const projected = projectDeepDiagnosisToSlice({
      deepDiagnosis: fullDeep,
      template: sliceTpl,
      sliceL1,
      sliceEffectiveRecords: sliceTpl.records
    });

    expect(projected.engineMeta?.isSliceProjected).toBe(true);
    expect(projected.sampleScopeAssessment.sampleCount).toBe(2);
    expect(projected.verifiedFindings[0]!.affectedRecordIds).toEqual(["c1-a"]);
    expect(projected.verifiedFindings[0]!.reportedAffectedCount).toBe(1);
    expect(projected.verifiedFindings[0]!.denominatorCount).toBe(2);
    expect(projected.hiddenSubgroups[0]!.recordIds).toEqual(["c1-a"]);
    expect(projected.contrastPairs).toHaveLength(1);
    expect(projected.contrastPairs[0]!.pairId).toBe("CP-1");
    void fullTpl;
  });

  it("injects V3 deepDiagnosis into commercial studentDiagnosisReport & classMisconceptionDeck with zero PII/jargon leaks", async () => {
    const recA = makeRecord({ id: "stu-a", studentId: "林小明_2026001", s1Score: 2, s2Score: 0 });
    const recB = makeRecord({ id: "stu-b", studentId: "王小红_2026002", s1Score: 5, s2Score: 5 });
    const tpl = makeTemplate([recA, recB]);

    const v3Briefing: CohortAnalyticsL2Briefing = {
      schemaVersion: 3,
      templateId: tpl.id,
      generatedAt: "2026-11-28T10:00:00.000Z",
      basedOnSampleCount: 2,
      basedOnRevision: "rev-test",
      modelName: "deepseek-v4.1-flash",
      routeKey: "cohort_learning_analytics",
      durationMs: 1200,
      executiveSummary: "测试摘要",
      commonWeaknesses: [],
      subquestionInsights: [],
      lectureScript: [],
      variantExercises: [],
      deepDiagnosis: {
        version: 3,
        sampleScopeAssessment: { sampleCount: 2, reliabilityLevel: "low_sample_exploratory", generalizationPolicy: "边界说明" },
        openingEntryPoint: "前5分钟切入",
        verifiedFindings: [
          {
            findingId: "VF-1",
            title: "位移公式量纲错写成时间乘加速度",
            verdict: "confirmed",
            scope: "subgroup",
            confidence: "high",
            category: "deep_cognitive",
            blindspotType: "same_score_different_cause",
            subquestionIds: ["1"],
            scorePointIds: ["1-2"],
            reportedAffectedCount: 1,
            denominatorCount: 2,
            denominatorLabel: "全批",
            affectedRecordIds: ["stu-a"],
            claim: "该生将匀加速位移公式误写为 $d = t \\cdot a$",
            mechanismAnalysis: "把速度公式与位移公式混用，未补齐 $\\frac{1}{2}at^2$ 系数与平方项。",
            surfaceVsDeepDistinction: "属于公式结构记忆错位而非纯算术笔误",
            evidenceAnchors: [],
            counterexamplesOrLimits: "已排除纯空白卷"
          }
        ],
        hiddenSubgroups: [
          {
            subgroupId: "SG-1",
            label: "建模起步对但运动学公式错位组",
            scoreRangeDescription: "2/10 分",
            recordIds: ["stu-a"],
            reportedCount: 1,
            distinguishingMechanism: "动量守恒正确但位移漏平方",
            stratifiedStrategy: "先做 2 分钟量纲快检训练"
          }
        ],
        contrastPairs: [
          {
            pairId: "CP-1",
            contrastKind: "near_miss_vs_full",
            title: "位移公式错位 vs 满分规范对照",
            subquestionId: "1",
            recordIdA: "stu-a",
            anonymousCodeA: "样本 #001",
            roleA: "错例卷",
            quoteA: "d = t \\cdot a",
            scoreA: 2,
            subquestionScoreA: 2,
            subquestionMaxScore: 5,
            totalMaxScore: 10,
            recordIdB: "stu-b",
            anonymousCodeB: "样本 #002",
            roleB: "满分卷",
            quoteB: "d = \\frac{5v_0^2}{49\\mu g}",
            scoreB: 10,
            subquestionScoreB: 5,
            divergenceSummary: "左侧漏掉时间平方项，右侧严格满足长度量纲。",
            teachingPrompt: "请检验林小明_2026001式子两侧量纲是否一致？",
            counterexampleHint: "即使加速度算对，漏平方仍必失分"
          }
        ],
        lectureSteps: [],
        stratifiedInterventions: [
          {
            tierKind: "breakthrough",
            targetGroupLabel: "运动学公式纠偏组",
            targetMechanism: "位移公式量纲错位",
            targetRecordIds: ["stu-a"],
            interventionGoal: "用单位量纲法逐项复核位移表达式",
            variantTaskPrompt: "若初速度改为 $2v_0$，求共速阶段木板位移 $d'$。",
            expectedCheck: "必须写出平方项且单位化简为米"
          }
        ],
        abstentionsAndLimitations: []
      }
    };

    const stuReport = await generateStudentDiagnosisReport(tpl, {
      recordId: "stu-a",
      l2Briefing: v3Briefing,
      imageResolver: async () => ({ missing: true })
    });
    const sheet = stuReport.model.sheets[0]!;
    expect(sheet.overallDiagnosis).toContain("建模起步对但运动学公式错位组");
    expect(sheet.subquestions[0]!.summaryReason).toContain("位移公式量纲错写成时间乘加速度");
    expect(sheet.improvementSteps.join("\n")).toContain("分层变式微练");
    expect(stuReport.html).not.toMatch(/deep_cognitive|same_score_different_cause|verifiedFindings/);

    const deck = await generateClassMisconceptionDeck(tpl, {
      l2Briefing: v3Briefing,
      imageResolver: async () => ({ missing: true })
    });
    const contrastSlide = deck.model.focusSlides.find((s) => s.kind === "contrast");
    expect(contrastSlide).toBeDefined();
    expect(contrastSlide!.slideId).toBe("deep-contrast-1");
    expect(contrastSlide!.teachingBridge).toContain("反例辨析");
    // Zero PII leak: student real name MUST be scrubbed from deck HTML!
    expect(deck.html).not.toContain("林小明");
    expect(deck.html).not.toContain("王小红");
    expect(deck.html).not.toContain("2026001");
  });

  it("reads both legacy schemaVersion 2 and new schemaVersion 3 L2 caches cleanly", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "equigrade-l2-compat-"));
    const prevDataDir = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tmpDir;
    try {
      const cacheDir = path.join(tmpDir, "learning-analytics");
      const { mkdir } = await import("node:fs/promises");
      await mkdir(cacheDir, { recursive: true });

      const v2Id = "aaaa0002-0000-4000-8000-000000000002";
      const v3Id = "aaaa0003-0000-4000-8000-000000000003";
      const v2Payload = {
        schemaVersion: 2,
        templateId: v2Id,
        generatedAt: "2026-11-20T00:00:00.000Z",
        basedOnSampleCount: 10,
        basedOnRevision: "rev-2",
        modelName: "deepseek-v4.1-flash",
        routeKey: "cohort_learning_analytics",
        durationMs: 100,
        executiveSummary: "旧版摘要",
        commonWeaknesses: [],
        subquestionInsights: [],
        lectureScript: [],
        variantExercises: []
      };
      const v3Payload = { ...v2Payload, schemaVersion: 3, templateId: v3Id };
      await writeFile(path.join(cacheDir, `${v2Id}.json`), JSON.stringify(v2Payload), "utf8");
      await writeFile(path.join(cacheDir, `${v3Id}.json`), JSON.stringify(v3Payload), "utf8");

      const readV2 = await readCachedL2Briefing(v2Id);
      const readV3 = await readCachedL2Briefing(v3Id);
      expect(readV2?.schemaVersion).toBe(2);
      expect(readV3?.schemaVersion).toBe(3);
    } finally {
      if (prevDataDir === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = prevDataDir;
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("eliminates all UI-verifier P0/P1 regressions: snake_case slugs, Sxx/Fxx/2_3 tokens, 终审裁决/incorrect, CJK LaTeX subscripts, and competencyKey calibration", async () => {
    const { renderOfflineMathHtml } = await import("../reports/reportCommon.js");
    const {
      buildCleanGeneralizationPolicy,
      calibratePhysicsCompetencyKey,
      sanitizeDeepDiagnosisObject,
      sanitizeDomainSkillTag
    } = await import("./evidenceGate.js");

    // 1. Generalization policy slug & domainSkillTag
    const policy = buildCleanGeneralizationPolicy(247, "robust", "cohort_only_when_n_ge_8_and_evidence_confirmed");
    expect(policy).not.toContain("cohort_only");
    expect(policy).toContain("247");
    expect(sanitizeDomainSkillTag("energy_conservation_modeling")).toBe("能量守恒与系统建模");
    expect(sanitizeDomainSkillTag("final_result_units_coefficient")).toBe("结果表达式量纲与系数核验");
    expect(sanitizeDomainSkillTag("unknown_unmapped_slug")).toBeUndefined();

    // 2. Internal tokens (F5, S42, 2_3, 2-Medoid, 列联表, 可靠度high, 终审裁决, incorrect)
    const messy =
      "F5 涉及 S42 在 2_3 步失分，2-Medoid 与列联表显示可靠度high；终审裁决(本空参考答案及评分标准明确要求为“BD”，故终审裁决判定为错误（incorrect）。)";
    const cleaned = sanitizeDeepDiagnosisText(messy);
    expect(cleaned).not.toMatch(/\b(?:F5|S42|2_3|2-Medoid|high|incorrect)\b/);
    expect(cleaned).not.toContain("终审裁决");
    expect(cleaned).not.toContain("列联表");
    expect(cleaned).toContain("样本 #42");
    expect(cleaned).toContain("第(2)问第3步");

    // 3. CJK subscripts (`v_共`, `m_{\mathrm{A}}v_共`) & literal `\n` & `14\mathrm{N}` in offline report HTML
    const mathSamples = [
      String.raw`d = S_2 = \frac{1}{2}v_共 t`,
      String.raw`m_{\mathrm{A}}v_共 = 7m v_1`,
      String.raw`\frac{7}{2}mv_共2`,
      String.raw`摩擦力为 14\mathrm{N}\na=\mu g`
    ];
    for (const raw of mathSamples) {
      const html = renderOfflineMathHtml(raw);
      // Strip <annotation> tags (which legitimately store KaTeX TeX source) and verify zero bare TeX remains in visible HTML
      const visibleHtml = html.replace(/<annotation[\s\S]*?<\/annotation>/g, "");
      expect(visibleHtml).not.toMatch(/\\frac|\\mu|\\mathrm|\\sqrt|\\n/);
      expect(html).toContain("<math");
    }

    // 4. competencyKey calibration
    expect(
      calibratePhysicsCompetencyKey({
        competencyKey: "non_origin_kinematics",
        specificWeaknessTitle: "总能量守恒漏C碰后动能",
        evidenceSummary: "能量守恒漏项",
        teachingPrescription: "核对碰撞与能量"
      })
    ).toBe("geometry_and_coupling");
    expect(
      calibratePhysicsCompetencyKey({
        competencyKey: "non_origin_kinematics",
        specificWeaknessTitle: "结果层漏量纲与单位",
        evidenceSummary: "单位换算错误",
        teachingPrescription: "做量纲检验"
      })
    ).toBe("unit_scale_and_dimension");

    // 5. sanitizeDeepDiagnosisObject cleans nested domainSkillTag & quotes
    const dirtyV3: DeepCohortDiagnosisV3 = {
      version: 3,
      sampleScopeAssessment: {
        sampleCount: 50,
        reliabilityLevel: "robust",
        generalizationPolicy: "cohort_only_when_n_ge_8_and_evidence_confirmed"
      },
      openingEntryPoint: "2-Medoid 与 S02 暴露 1_2 问题",
      verifiedFindings: [
        {
          findingId: "F1",
          title: "能量漏项",
          verdict: "confirmed",
          scope: "cohort",
          confidence: "high",
          category: "deep_cognitive",
          blindspotType: "standard_weakness",
          domainSkillTag: "score_path_divergence",
          subquestionIds: ["1"],
          scorePointIds: [],
          reportedAffectedCount: 10,
          denominatorCount: 50,
          denominatorLabel: "全批",
          affectedRecordIds: [],
          claim: "S42 在 3_1 写错",
          mechanismAnalysis: "漏项",
          evidenceAnchors: [
            {
              recordId: "r1",
              anonymousCode: "样本 #001",
              subquestionId: "1",
              quote: String.raw`d = \frac{1}{2}v_共 t`,
              studentTotalScore: 5,
              totalMaxScore: 10,
              subquestionScore: 2,
              subquestionMaxScore: 5,
              role: "supporting"
            }
          ],
          counterexamplesOrLimits: "边界"
        }
      ],
      hiddenSubgroups: [],
      contrastPairs: [],
      lectureSteps: [],
      stratifiedInterventions: [],
      abstentionsAndLimitations: []
    };
    const cleanedV3 = sanitizeDeepDiagnosisObject(dirtyV3);
    expect(cleanedV3.sampleScopeAssessment.generalizationPolicy).not.toContain("cohort_only");
    expect(cleanedV3.verifiedFindings[0]!.domainSkillTag).toBe("同分异因路径分化");
    expect(cleanedV3.verifiedFindings[0]!.evidenceAnchors[0]!.quote).toContain(String.raw`\text{共}`);
    expect(cleanedV3.openingEntryPoint).not.toContain("2-Medoid");

    // 6. Preserve short physics subscript tokens (v_y, v_x, v_0) while cleaning duplicated prefixes and slugs
    const physicsCleaned = sanitizeDeepDiagnosisText(
      "样本 样本 #020 在 第(sub_1)问 出现跨问跨问传导，应先求 v_y = gt 再合成 v = √(v_0² + v_y²)，非 deep_cognitive。"
    );
    expect(physicsCleaned).toContain("v_y");
    expect(physicsCleaned).toContain("v_0");
    expect(physicsCleaned).not.toContain("样本 样本");
    expect(physicsCleaned).not.toContain("第(sub_1)问");
    expect(physicsCleaned).not.toContain("跨问跨问");
    expect(physicsCleaned).not.toContain("deep_cognitive");
  });

  it("computes exact total-score conservation denominator across all historically unsplit subquestions", () => {
    const rubric: Rubric = {
      title: "平抛三空历史合空测试",
      recognizedQuestionText: "研究平抛运动实验题",
      version: 1,
      status: "saved",
      questionType: "small",
      subject: "physics",
      totalScore: 6,
      warnings: [],
      subquestions: [
        {
          id: "sub_1",
          title: "(1)",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "BD" }],
          scorePoints: [{ id: "sp_1", title: "选项", description: "", score: 2, type: "result", expected: "BD" }],
          deductions: []
        },
        {
          id: "sub_2_1",
          title: "(2)第1空",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "4" }],
          scorePoints: [{ id: "sp_2_1", title: "初速度", description: "", score: 2, type: "result", expected: "4" }],
          deductions: []
        },
        {
          id: "sub_2_2",
          title: "(2)第2空",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "4\\sqrt{2}" }],
          scorePoints: [{ id: "sp_2_2", title: "B点速度", description: "", score: 2, type: "result", expected: "4\\sqrt{2}" }],
          deductions: []
        }
      ]
    };
    const makeSmallSq = (
      id: string,
      title: string,
      pointId: string,
      score: number,
      ans: string
    ): SubquestionResult => ({
      id,
      title,
      score,
      maxScore: 2,
      finalAnswerStatus: score === 2 ? "correct" : "incorrect",
      answerPresence: "confirmed_answer",
      studentFinalAnswer: ans,
      finalAnswerConfidence: 0.96,
      decisions: [
        {
          subquestionId: id,
          pointId,
          status: score === 2 ? "satisfied" : "not_satisfied",
          decisionSource: "model",
          awardedScore: score,
          maxScore: 2,
          evidenceLineIds: [],
          evidenceQuote: ans,
          reason: "",
          confidence: 0.96,
          requiresReview: false
        }
      ],
      deductions: []
    });

    const records: AnalyticsTemplateRecordSnapshot[] = [];
    // Group A (6 records): total 2/6, only sub_1 evaluated (2/2), sub_2_1 & sub_2_2 unsplit (0/4 conserved)
    for (let i = 0; i < 6; i += 1) {
      records.push({
        id: `hist-A-${i}`,
        createdAt: "2026-11-28T00:00:00Z",
        answerImageUrl: `/img/a-${i}.png`,
        result: {
          id: `res-A-${i}`,
          studentId: `A${i}`,
          fileName: `a-${i}.png`,
          score: 2,
          maxScore: 6,
          status: "completed",
          reviewReasons: [],
          evidence: { lines: [], finalAnswers: [], ambiguities: [] },
          subquestions: [makeSmallSq("sub_1", "(1)", "sp_1", 2, "BD")],
          metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 300 },
          modelName: "deepseek-v4.1-flash",
          rubricVersion: 1
        }
      });
    }
    // Group B (6 records): total 2/6, sub_1=0, sub_2_1=2, sub_2_2=0
    for (let i = 0; i < 6; i += 1) {
      records.push({
        id: `split-B-${i}`,
        createdAt: "2026-11-28T00:00:00Z",
        answerImageUrl: `/img/b-${i}.png`,
        result: {
          id: `res-B-${i}`,
          studentId: `B${i}`,
          fileName: `b-${i}.png`,
          score: 2,
          maxScore: 6,
          status: "completed",
          reviewReasons: [],
          evidence: { lines: [], finalAnswers: [], ambiguities: [] },
          subquestions: [
            makeSmallSq("sub_1", "(1)", "sp_1", 0, "D"),
            makeSmallSq("sub_2_1", "(2)第1空", "sp_2_1", 2, "4"),
            makeSmallSq("sub_2_2", "(2)第2空", "sp_2_2", 0, "2\\sqrt{5}")
          ],
          metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 300 },
          modelName: "deepseek-v4.1-flash",
          rubricVersion: 1
        }
      });
    }
    const tpl: AnalyticsTemplateSnapshot = {
      id: "tpl-hist-conservation",
      title: "平抛三空历史合空测试",
      builtIn: false,
      createdAt: "2026-11-28T00:00:00Z",
      updatedAt: "2026-11-28T00:00:00Z",
      questionText: "研究平抛运动实验题",
      referenceText: "(1) BD; (2) 4; 4\\sqrt{2}",
      rubric,
      records
    };
    const { profiles } = extractRichRecordProfiles(tpl, records);
    const sameScore = computeSameScoreDivergentClusters(tpl, profiles);
    expect(sameScore).toHaveLength(1);
    const histSubgroup = sameScore[0]!.subgroups.find((sg) => sg.label.includes("总分守恒确证失分"));
    expect(histSubgroup).toBeDefined();
    expect(histSubgroup!.label).toContain("0/4 分");
  });
});
