import { describe, expect, it } from "vitest";
import {
  buildBatchSliceContext,
  buildContentFingerprint,
  buildWrongAnswerClusterKey,
  classifyFullScoreSolutionApproach,
  classifySubquestionLossCategory,
  clusterRecordsIntoNaturalBatches,
  computeCohortAnalyticsL1,
  computeDHashFromRawGray9x8,
  deduplicateVisualSamples,
  hammingDistance64,
  isOrderOfMagnitudeOrUnitScaleMismatch,
  matchSubquestionIdForScriptStep,
  sliceTemplateByBatchIds
} from "./learningAnalytics.js";
import {
  extractSafeLatexProcessQuote,
  normalizeBoardContrastLatex,
  normalizeStepTitleDisplay,
  sanitizeAnalyticsProse,
  translateLeakedAnalyticsKeysAndEnums,
  wrapUndelimitedLatexInProse
} from "./learningAnalyticsProse.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "./historyStore.js";
import type { GradingResult, Rubric, SubquestionResult, SubquestionRubric } from "../shared/types.js";

function createBaseRubric(): Rubric {
  return {
    title: "测试综合大题",
    recognizedQuestionText: "滑块沿变摩擦水平面运动后进入光滑圆弧轨道。",
    version: 1,
    status: "saved",
    questionType: "large",
    totalScore: 10,
    warnings: [],
    subquestions: [
      {
        id: "1",
        title: "(1) B点速度",
        maxScore: 4,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "\\sqrt{\\mu_0 g x_0}", signPolicy: "magnitude_only" }],
        scorePoints: [
          { id: "1-1", title: "平均摩擦力做功", description: "", score: 2, type: "formula", expected: "W_f = \\frac{1}{2}\\mu_0 mgx_0" },
          { id: "1-2", title: "动能定理联立求解", description: "", score: 2, type: "result", expected: "v_B = \\sqrt{\\mu_0 g x_0}" }
        ],
        deductions: []
      },
      {
        id: "2",
        title: "(2) 轨道支持力",
        maxScore: 6,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "3mg", signPolicy: "magnitude_only" }],
        scorePoints: [
          { id: "2-1", title: "向心力方程", description: "", score: 3, type: "formula", expected: "F_N - mg = m\\frac{v_B^2}{R}" },
          { id: "2-2", title: "几何关系联立", description: "", score: 3, type: "formula", expected: "R - R\\cos\\theta = h" }
        ],
        deductions: []
      }
    ]
  };
}

function makeRecord(params: {
  id: string;
  resultId?: string;
  previousResultId?: string;
  studentId?: string;
  score: number;
  createdAt: string;
  subquestions: SubquestionResult[];
}): AnalyticsTemplateRecordSnapshot {
  const resultId = params.resultId ?? `res-${params.id}`;
  return {
    id: params.id,
    createdAt: params.createdAt,
    answerImageUrl: `/api/history-assets/tpl/answer-${params.id}.png`,
    result: {
      id: resultId,
      previousResultId: params.previousResultId,
      studentId: params.studentId ?? `高三1班_张三_${params.id}`,
      fileName: `${params.id}.png`,
      score: params.score,
      maxScore: 10,
      status: "completed",
      reviewReasons: [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: params.subquestions,
      metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1000 },
      modelName: "deepseek-v4.1-flash",
      rubricVersion: 1
    }
  };
}

describe("learningAnalytics L1 deterministic engine", () => {
  it("handles empty templates cleanly without NaN or division by zero", () => {
    const snapshot: AnalyticsTemplateSnapshot = {
      id: "empty-tpl",
      title: "空模板",
      builtIn: false,
      createdAt: "2026-11-18T00:00:00.000Z",
      updatedAt: "2026-11-18T00:00:00.000Z",
      questionText: "",
      referenceText: "",
      rubric: createBaseRubric(),
      records: []
    };
    const report = computeCohortAnalyticsL1(snapshot, "rev-0");
    expect(report.sampleCount).toBe(0);
    expect(report.meanScore).toBe(0);
    expect(report.difficultyIndex).toBe(0);
    expect(report.discriminationIndex).toBeNull();
    expect(report.discriminationTier).toBe("insufficient_sample");
    expect(report.subquestions).toHaveLength(2);
    expect(report.subquestions[0]?.points[0]?.masteryRate).toBe(0);
  });

  it("excludes superseded regrade history, unifies step mastery, identifies key bottlenecks, and anonymizes samples", () => {
    const rubric = createBaseRubric();
    // Old superseded record (should be excluded!)
    const oldSuperseded = makeRecord({
      id: "rec-old",
      resultId: "res-old",
      score: 0,
      createdAt: "2026-11-18T01:00:00.000Z",
      subquestions: []
    });
    // Regraded replacement: full score via final_answer_authority
    const fullCredit = makeRecord({
      id: "rec-1",
      resultId: "res-1",
      previousResultId: "res-old",
      studentId: "真实姓名_李四_202601",
      score: 10,
      createdAt: "2026-11-18T01:05:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1)",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          answerPresence: "confirmed_answer",
          studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
          decisions: [
            { subquestionId: "1", pointId: "1-1", status: "not_present", decisionSource: "final_answer_authority", awardedScore: 2, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false },
            { subquestionId: "1", pointId: "1-2", status: "not_present", decisionSource: "final_answer_authority", awardedScore: 2, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "(2)",
          score: 6,
          maxScore: 6,
          finalAnswerStatus: "correct",
          answerPresence: "confirmed_answer",
          studentFinalAnswer: "3mg",
          decisions: [
            { subquestionId: "2", pointId: "2-1", status: "not_present", decisionSource: "final_answer_authority", awardedScore: 3, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false },
            { subquestionId: "2", pointId: "2-2", status: "not_present", decisionSource: "final_answer_authority", awardedScore: 3, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false }
          ],
          deductions: []
        }
      ]
    });

    // Partial student A: got 1-1 & 2-1 formula points, failed 1-2 (wrote sqrt(3*mu_0*g*x_0)) and missed 2-2
    const partialA = makeRecord({
      id: "rec-2",
      score: 5,
      createdAt: "2026-11-18T01:10:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1)",
          score: 2,
          maxScore: 4,
          finalAnswerStatus: "incorrect",
          answerPresence: "confirmed_answer",
          studentFinalAnswer: "v_B = \\sqrt{3\\mu_0 g x_0}",
          finalAnswerReason: "动能定理正负号写反",
          decisions: [
            { subquestionId: "1", pointId: "1-1", status: "satisfied", decisionSource: "model", awardedScore: 2, maxScore: 2, evidenceLineIds: [], evidenceQuote: "W_f=0.5\\mu_0 mgx_0", reason: "等效平均力正确", confidence: 0.95, requiresReview: false },
            { subquestionId: "1", pointId: "1-2", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "符号错误", confidence: 0.95, requiresReview: false }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "(2)",
          score: 3,
          maxScore: 6,
          finalAnswerStatus: "missing",
          answerPresence: "confirmed_answer",
          decisions: [
            { subquestionId: "2", pointId: "2-1", status: "satisfied", decisionSource: "model", awardedScore: 3, maxScore: 3, evidenceLineIds: [], evidenceQuote: "F_N-mg=mv^2/R", reason: "向心力正确", confidence: 0.95, requiresReview: false },
            { subquestionId: "2", pointId: "2-2", status: "not_present", decisionSource: "model", awardedScore: 0, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "未写出几何方程", confidence: 0.95, requiresReview: false }
          ],
          deductions: []
        }
      ]
    });

    // Partial student B: commutative variant \sqrt{3g\mu_0 x_0} should merge into same cluster as partialA!
    const partialB = makeRecord({
      id: "rec-3",
      score: 5,
      createdAt: "2026-11-18T01:12:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1)",
          score: 2,
          maxScore: 4,
          finalAnswerStatus: "incorrect",
          answerPresence: "confirmed_answer",
          studentFinalAnswer: "\\sqrt{3g\\mu_0 x_0}",
          finalAnswerReason: "摩擦力做功符号反了",
          decisions: [
            { subquestionId: "1", pointId: "1-1", status: "satisfied", decisionSource: "model", awardedScore: 2, maxScore: 2, evidenceLineIds: [], evidenceQuote: "W_f=0.5\\mu_0 mgx_0", reason: "正确", confidence: 0.9, requiresReview: false },
            { subquestionId: "1", pointId: "1-2", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "结果错", confidence: 0.9, requiresReview: false }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "(2)",
          score: 3,
          maxScore: 6,
          finalAnswerStatus: "incorrect",
          answerPresence: "confirmed_answer",
          studentFinalAnswer: "5mg",
          decisions: [
            { subquestionId: "2", pointId: "2-1", status: "satisfied", decisionSource: "model", awardedScore: 3, maxScore: 3, evidenceLineIds: [], evidenceQuote: "F_N-mg=mv^2/R", reason: "正确", confidence: 0.9, requiresReview: false },
            { subquestionId: "2", pointId: "2-2", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 3, evidenceLineIds: [], evidenceQuote: "h = R\\sin\\theta", reason: "三角函数关系错误", confidence: 0.9, requiresReview: false }
          ],
          deductions: []
        }
      ]
    });

    // Pure blank student C
    const pureBlank = makeRecord({
      id: "rec-4",
      score: 0,
      createdAt: "2026-11-18T01:15:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1)",
          score: 0,
          maxScore: 4,
          finalAnswerStatus: "missing",
          answerPresence: "no_effective_answer",
          decisions: [
            { subquestionId: "1", pointId: "1-1", status: "not_present", decisionSource: "synthetic_missing", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false },
            { subquestionId: "1", pointId: "1-2", status: "not_present", decisionSource: "synthetic_missing", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "(2)",
          score: 0,
          maxScore: 6,
          finalAnswerStatus: "missing",
          answerPresence: "no_effective_answer",
          decisions: [
            { subquestionId: "2", pointId: "2-1", status: "not_present", decisionSource: "synthetic_missing", awardedScore: 0, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false },
            { subquestionId: "2", pointId: "2-2", status: "not_present", decisionSource: "synthetic_missing", awardedScore: 0, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "", confidence: 1, requiresReview: false }
          ],
          deductions: []
        }
      ]
    });

    const snapshot: AnalyticsTemplateSnapshot = {
      id: "tpl-1",
      title: rubric.title,
      builtIn: false,
      createdAt: "2026-11-18T00:00:00.000Z",
      updatedAt: "2026-11-18T02:00:00.000Z",
      questionText: rubric.recognizedQuestionText,
      referenceText: "",
      rubric,
      records: [oldSuperseded, fullCredit, partialA, partialB, pureBlank]
    };

    const report = computeCohortAnalyticsL1(snapshot, "rev-1");
    expect(report.sampleCount).toBe(4);
    expect(report.supersededCount).toBe(1);
    expect(report.pureBlankSheetCount).toBe(1);
    expect(report.attemptedZeroScoreCount).toBe(0);
    expect(report.meanScore).toBe(5);

    // Point 1-1: 1 authority + 2 model satisfied = 3/4 (75%) unified masteredCount!
    const pt11 = report.subquestions[0]!.points[0]!;
    expect(pt11.masteredCount).toBe(3);
    expect(pt11.masteryRate).toBe(0.75);
    expect(pt11.omittedCount).toBe(1);

    // Point 2-1 (75%) vs Point 2-2 (25%): 2-2 is identified as key bottleneck!
    const pt21 = report.subquestions[1]!.points[0]!;
    const pt22 = report.subquestions[1]!.points[1]!;
    expect(pt21.masteryRate).toBe(0.75);
    expect(pt22.masteryRate).toBe(0.25);
    expect(pt21.isKeyBottleneck).toBe(false);
    expect(pt22.isKeyBottleneck).toBe(true);

    // Commutative symbolic wrong answers merged silently into a single cluster of count 2 without exposing variant noise
    const sq1Clusters = report.subquestions[0]!.topWrongClusters;
    expect(sq1Clusters).toHaveLength(1);
    expect(sq1Clusters[0]!.count).toBe(2);
    expect("variantExpressions" in sq1Clusters[0]!).toBe(false);
    expect("sampleReason" in sq1Clusters[0]!).toBe(false);

    // Strict anonymization check: studentId "真实姓名_李四_202601" must NEVER leak into sample cards
    const allSamples = [
      ...report.subquestions.flatMap((sq) => sq.exemplarSamples),
      ...report.subquestions.flatMap((sq) => sq.topWrongClusters.flatMap((c) => c.samples))
    ];
    expect(allSamples.length).toBeGreaterThan(0);
    for (const s of allSamples) {
      expect(s.anonymousCode).toMatch(/^样本 #\d{3}$/);
      expect(s.anonymousCode).not.toContain("李四");
      expect(s.anonymousCode).not.toContain("张三");
    }
  });

  it("accurately classifies choice omission, sigfig trailing zeros, opposite polarity, and radical equivalence", () => {
    const dummyRecord = makeRecord({ id: "r", score: 0, createdAt: "2026-11-18T00:00:00Z", subquestions: [] });

    // 1. Multiple choice omission vs commission
    const choiceRubric = {
      id: "c1",
      title: "(1)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit" as const,
      finalAnswers: [{ expression: "ABC" }],
      scorePoints: [],
      deductions: []
    };
    expect(classifySubquestionLossCategory({
      sqRubric: choiceRubric,
      record: dummyRecord,
      sqResult: { id: "c1", title: "(1)", score: 0, maxScore: 2, finalAnswerStatus: "incorrect", studentFinalAnswer: "AB", decisions: [], deductions: [] }
    })).toBe("choice_omission");
    expect(classifySubquestionLossCategory({
      sqRubric: choiceRubric,
      record: dummyRecord,
      sqResult: { id: "c1", title: "(1)", score: 0, maxScore: 2, finalAnswerStatus: "incorrect", studentFinalAnswer: "ABD", decisions: [], deductions: [] }
    })).toBe("choice_commission");

    // 2. Trailing zeros / significant figures ("3" vs "3.00" and "5\times 10^{14}" vs "5.0\times 10^{14}")
    const rulerRubric = {
      id: "s1",
      title: "原长",
      maxScore: 1,
      finalAnswerPolicy: "full_credit" as const,
      finalAnswers: [{ expression: "3.00", unit: "cm", precisionPolicy: "strict_decimals" as const }],
      scorePoints: [],
      deductions: []
    };
    expect(classifySubquestionLossCategory({
      sqRubric: rulerRubric,
      record: dummyRecord,
      sqResult: { id: "s1", title: "原长", score: 0, maxScore: 1, finalAnswerStatus: "incorrect", studentFinalAnswer: "3", decisions: [], deductions: [] }
    })).toBe("precision_or_sigfigs");
    // "3" and "3.0" must NOT merge into the same cluster key so teachers see exact sigfig error counts
    expect(buildWrongAnswerClusterKey("3", rulerRubric)).not.toBe(buildWrongAnswerClusterKey("3.0", rulerRubric));

    const sciRubric = {
      id: "s2",
      title: "截止频率",
      maxScore: 1,
      finalAnswerPolicy: "full_credit" as const,
      finalAnswers: [{ expression: "5.0\\times 10^{14}", unit: "Hz", precisionPolicy: "strict_sigfigs" as const }],
      scorePoints: [],
      deductions: []
    };
    expect(classifySubquestionLossCategory({
      sqRubric: sciRubric,
      record: dummyRecord,
      sqResult: { id: "s2", title: "截止频率", score: 0, maxScore: 1, finalAnswerStatus: "incorrect", studentFinalAnswer: "5\\times 10^{14}", decisions: [], deductions: [] }
    })).toBe("precision_or_sigfigs");

    // 3. Polarity inversion ("左正右负" vs "左负右正")
    const polarityRubric = {
      id: "p1",
      title: "电源极性",
      maxScore: 1,
      finalAnswerPolicy: "full_credit" as const,
      finalAnswers: [{ expression: "左负右正" }],
      scorePoints: [],
      deductions: []
    };
    expect(classifySubquestionLossCategory({
      sqRubric: polarityRubric,
      record: dummyRecord,
      sqResult: { id: "p1", title: "电源极性", score: 0, maxScore: 1, finalAnswerStatus: "incorrect", studentFinalAnswer: "左正右负", decisions: [], deductions: [] }
    })).toBe("sign_unit_or_direction");

    // 4. Radical equivalence clustering (\frac{4\sqrt{5}}{5} === \frac{4}{5}\sqrt{5})
    const radRubric = {
      id: "r1",
      title: "初速度",
      maxScore: 2,
      finalAnswerPolicy: "full_credit" as const,
      finalAnswers: [{ expression: "4", unit: "m/s" }],
      scorePoints: [],
      deductions: []
    };
    expect(buildWrongAnswerClusterKey("\\frac{4\\sqrt{5}}{5}", radRubric)).toBe(
      buildWrongAnswerClusterKey("\\frac{4}{5}\\sqrt{5}", radRubric)
    );

    // 5. Order-of-magnitude / unit scale / ratio inversion detection
    expect(isOrderOfMagnitudeOrUnitScaleMismatch("0.4", "4")).toBe(true);
    expect(isOrderOfMagnitudeOrUnitScaleMismatch("200", "20")).toBe(true);
    expect(isOrderOfMagnitudeOrUnitScaleMismatch("5.0", "5.0\\times 10^{14}")).toBe(true);
    expect(isOrderOfMagnitudeOrUnitScaleMismatch("2.0", "3.3\\times 10^{-19}")).toBe(true);
    expect(isOrderOfMagnitudeOrUnitScaleMismatch("1:2", "2:1")).toBe(true);
    expect(isOrderOfMagnitudeOrUnitScaleMismatch("3", "4")).toBe(false);
  });

  it("wraps undelimited inline LaTeX without mangling plain unit divisions or double-wrapping existing math", () => {
    const raw =
      "最后用水平匀速v_0=\\Delta x/T=0.40m / 0.1s=4 m/s；先估数量级：0.1 N / 0.005 m约20 N/m，板书“cm化m乘10^{-2}”，保留已有$F=kx$与选项A/B/C/D。";
    const sanitized = sanitizeAnalyticsProse(raw);

    // Plain unit divisions and slash-separated options must never be turned into `或` or wrapped in `$...$`
    expect(sanitized).toContain("0.40m / 0.1s");
    expect(sanitized).toContain("0.1 N / 0.005 m");
    expect(sanitized).toContain("20 N/m");
    expect(sanitized).toContain("A/B/C/D");
    expect(sanitized).not.toContain("0.40m 或 0.1s");
    expect(sanitized).not.toContain("$0.40m / 0.1s$");
    expect(sanitized).not.toContain("$20 N/m$");

    // Undelimited LaTeX commands and sub/superscripts are wrapped cleanly, without double-wrapping `$F=kx$`
    expect(sanitized).toContain("$v_0=\\Delta x/T$");
    expect(sanitized).toContain("$10^{-2}$");
    expect(sanitized).toContain("$F=kx$");
    expect(sanitized).not.toContain("$$F=kx$$");

    // Option lines keep `A. ` outside `$...$`
    expect(wrapUndelimitedLatexInProse("A. \\sqrt{\\mu_0 g x_0}\nB. 2\\sqrt{\\mu_0 g x_0}")).toBe(
      "A. $\\sqrt{\\mu_0 g x_0}$\nB. $2\\sqrt{\\mu_0 g x_0}$"
    );

    // Board contrast strips outer `$$...$$`, joins multi-blocks with `\\[4pt]`, and wraps bare CJK in `\text{...}`
    const board = normalizeBoardContrastLatex(
      "$$竖直悬挂不挂钩码\\quad F=0,\\ l=l_0\\quad \\text{（原长测量）}$$ $$平放桌面\\quad \\Rightarrow D错误$$"
    );
    expect(board).not.toContain("$$");
    expect(board).toContain("\\\\[4pt]");
    expect(board).toContain("\\text{竖直悬挂不挂钩码}");
    expect(board).toContain("\\text{（原长测量）}");
    expect(board).not.toContain("\\text{\\text{");
    expect(board).toContain("\\text{平放桌面}");
    expect(board).toContain("D\\text{错误}");
  });

  it("strips model-ese prefixes, translates leaked camelCase keys and enum identifiers, and normalizes ASCII Greek step titles", () => {
    const leaked =
      "非选择题。主要失分集中在几何联立（instanceCount=226，pointsLost=1195，shareOfTotalLostPoints=0.5809）与blank_abandoned类（masteryRate=0.2804，scoreRate=0.3129，wroteWrongCount=122，omittedCount=148，attemptedStalledNoFinalAnswerCount=165）。";
    const cleaned = sanitizeAnalyticsProse(leaked);

    expect(cleaned.startsWith("非选择题")).toBe(false);
    expect(cleaned).toContain("226 人次");
    expect(cleaned).toContain("累计失 1195 分");
    expect(cleaned).toContain("占总失分 58.1%");
    expect(cleaned).toContain("未动笔空白放弃");
    expect(cleaned).not.toContain("未动笔空白放弃类");
    expect(cleaned).toContain("做对率 28.0%");
    expect(cleaned).toContain("得分率 31.3%");
    expect(cleaned).toContain("写错 122 人");
    expect(cleaned).toContain("未写出 148 人");
    expect(cleaned).toContain("推导中途卡壳未结题 165 人");
    expect(cleaned).not.toMatch(/masteryRate|scoreRate|wroteWrongCount|omittedCount|instanceCount|pointsLost|blank_abandoned/);

    expect(translateLeakedAnalyticsKeysAndEnums('targetedWeakness: "graph_physics_translation"')).toBe(
      "函数图像斜率/截距/面积物理转化"
    );
    expect(normalizeStepTitleDisplay("求出圆心角theta")).toBe("求出圆心角$\\theta$");
  });

  it("enforces strict full-credit and correct final-answer gate on exemplarSamples and prefers localized crops", () => {
    const rubric = createBaseRubric();

    // Wrong / partial-score answer with "平均" or even "另一种解法" in decision reason MUST NEVER enter exemplarSamples
    const wrongWithAltKeyword: AnalyticsTemplateRecordSnapshot = {
      ...makeRecord({
        id: "wrong-alt",
        score: 2,
        createdAt: "2026-11-18T02:00:00.000Z",
        subquestions: [
          {
            id: "1",
            title: "(1)",
            score: 2,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "\\sqrt{3\\mu_0 g x_0}",
            decisions: [
              {
                subquestionId: "1",
                pointId: "1-1",
                status: "satisfied",
                decisionSource: "model",
                awardedScore: 2,
                maxScore: 2,
                evidenceLineIds: [],
                evidenceQuote: "W_f = 0.5\\mu_0 mgx_0",
                reason: "采用另一种解法（平均摩擦力）求功正确",
                confidence: 0.99,
                requiresReview: false
              }
            ],
            deductions: []
          }
        ]
      })
    };

    // Full-score but unlocalized full-sheet record (should be excluded when localized exemplar exists)
    const fullUnlocalized = makeRecord({
      id: "full-no-box",
      score: 4,
      createdAt: "2026-11-18T02:01:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1)",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
          finalAnswerConfidence: 0.99,
          decisions: [
            {
              subquestionId: "1",
              pointId: "1-1",
              status: "satisfied",
              decisionSource: "model",
              awardedScore: 2,
              maxScore: 2,
              evidenceLineIds: [],
              evidenceQuote: "",
              reason: "图像面积与平均力正确",
              confidence: 0.99,
              requiresReview: false
            }
          ],
          deductions: []
        }
      ]
    });

    // Full-score localized record with genuine alternative method
    const fullLocalizedAlt: AnalyticsTemplateRecordSnapshot = {
      ...makeRecord({
        id: "full-crop-alt",
        score: 4,
        createdAt: "2026-11-18T02:02:00.000Z",
        subquestions: [
          {
            id: "1",
            title: "(1)",
            score: 4,
            maxScore: 4,
            finalAnswerStatus: "correct",
            studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
            finalAnswerConfidence: 0.92,
            decisions: [
              {
                subquestionId: "1",
                pointId: "1-1",
                status: "satisfied",
                decisionSource: "model",
                awardedScore: 2,
                maxScore: 2,
                evidenceLineIds: ["line-1"],
                evidenceQuote: "I = \\Delta p",
                reason: "采用替代解法联立求解正确",
                confidence: 0.92,
                requiresReview: false
              }
            ],
            deductions: []
          }
        ]
      }),
      artifacts: [
        {
          id: "art-crop-1",
          fileName: "crop-1.png",
          mimeType: "image/png",
          bytes: 1024,
          category: "agent_region",
          url: "/api/history-assets/tpl/crop-1.png"
        }
      ]
    };
    fullLocalizedAlt.result.imagePreprocessAudit = {
      provider: "sharp",
      mode: "enhanced",
      applied: true,
      inputMimeType: "image/png",
      outputMimeType: "image/png",
      inputBytes: 100,
      outputBytes: 100,
      width: 1000,
      height: 1000,
      geometryPreserved: true,
      operations: []
    };
    fullLocalizedAlt.result.evidence.lines = [
      {
        id: "line-1",
        text: "I = \\Delta p",
        region: [100, 120, 300, 160],
        confidence: 0.95,
        status: "active"
      }
    ];

    const snapshot: AnalyticsTemplateSnapshot = {
      id: "tpl-exemplar",
      title: "正例硬门槛测试",
      builtIn: false,
      createdAt: "2026-11-18T00:00:00.000Z",
      updatedAt: "2026-11-18T03:00:00.000Z",
      questionText: "",
      referenceText: "",
      rubric,
      records: [wrongWithAltKeyword, fullUnlocalized, fullLocalizedAlt]
    };

    const report = computeCohortAnalyticsL1(snapshot, "rev-ex");
    const exemplars = report.subquestions[0]!.exemplarSamples;
    expect(exemplars.map((s) => s.recordId)).toEqual(["full-crop-alt"]);
    expect(exemplars[0]!.isAlternativeMethod).toBe(true);
    expect(exemplars[0]!.focusBoxNormalized).toEqual([100, 120, 400, 280]);
  });

  it("uses true subquestion evaluatedSampleCount denominator for split-blank historical templates", () => {
    const splitRubric: Rubric = {
      title: "研究平抛物体运动实验",
      recognizedQuestionText: "",
      version: 2,
      status: "saved",
      questionType: "small",
      totalScore: 6,
      warnings: [],
      subquestions: [
        {
          id: "sub_1",
          title: "(1)",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "BD" }],
          scorePoints: [{ id: "sp_1", title: "选项判断", description: "", score: 2, type: "result", expected: "BD" }],
          deductions: []
        },
        {
          id: "sub_2_1",
          title: "(2)第1空",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "4", unit: "\\mathrm{m/s}" }],
          scorePoints: [{ id: "sp_2_1", title: "初速度theta", description: "", score: 2, type: "result", expected: "4" }],
          deductions: []
        }
      ]
    };

    // 6 historical records graded BEFORE sub_2 was split into sub_2_1 (only contain sub_1 and legacy sub_2)
    const legacyRecords = Array.from({ length: 6 }, (_, i) =>
      makeRecord({
        id: `leg-${i}`,
        score: 4,
        createdAt: `2026-10-20T00:0${i}:00.000Z`,
        subquestions: [
          { id: "sub_1", title: "(1)", score: 2, maxScore: 2, finalAnswerStatus: "correct", studentFinalAnswer: "BD", decisions: [], deductions: [] },
          { id: "sub_2", title: "(2)", score: 2, maxScore: 4, finalAnswerStatus: "incorrect", studentFinalAnswer: "0.4", decisions: [], deductions: [] }
        ]
      })
    );

    // 4 upgraded records containing sub_2_1: 3 full-score correct + 1 incorrect (0.4)
    const upgradedRecords = [0, 1, 2, 3].map((i) =>
      makeRecord({
        id: `upg-${i}`,
        score: i < 3 ? 4 : 2,
        createdAt: `2026-10-22T00:0${i}:00.000Z`,
        subquestions: [
          { id: "sub_1", title: "(1)", score: 2, maxScore: 2, finalAnswerStatus: "correct", studentFinalAnswer: "BD", decisions: [], deductions: [] },
          {
            id: "sub_2_1",
            title: "(2)第1空",
            score: i < 3 ? 2 : 0,
            maxScore: 2,
            finalAnswerStatus: i < 3 ? "correct" : "incorrect",
            studentFinalAnswer: i < 3 ? "4" : "0.4",
            decisions: [],
            deductions: []
          }
        ]
      })
    );

    const snapshot: AnalyticsTemplateSnapshot = {
      id: "tpl-split",
      title: splitRubric.title,
      builtIn: false,
      createdAt: "2026-10-20T00:00:00.000Z",
      updatedAt: "2026-10-22T01:00:00.000Z",
      questionText: "",
      referenceText: "",
      rubric: splitRubric,
      records: [...legacyRecords, ...upgradedRecords]
    };

    const report = computeCohortAnalyticsL1(snapshot, "rev-split");
    expect(report.sampleCount).toBe(10);

    const sq21 = report.subquestions.find((s) => s.subquestionId === "sub_2_1")!;
    // True denominator is 4 (NOT 10!): 3/4 = 75%, mean = 1.5
    expect(sq21.evaluatedSampleCount).toBe(4);
    expect(sq21.fullSubqCount).toBe(3);
    expect(sq21.partialOrStalledCount).toBe(0);
    expect(sq21.zeroSubqCount).toBe(1);
    expect(sq21.fullSubqCount + sq21.partialOrStalledCount + sq21.zeroSubqCount).toBe(sq21.evaluatedSampleCount);
    expect(sq21.meanScore).toBe(1.5);
    expect(sq21.scoreRate).toBe(0.75);
    expect(sq21.points[0]!.masteryRate).toBe(0.75);
    expect(sq21.points[0]!.omittedCount).toBe(1);
    expect(sq21.points[0]!.title).toBe("初速度$\\theta$");
    expect(sq21.topWrongClusters[0]!.shareOfCohort).toBe(0.25);
    // Parenthesis-free standard unit formatting
    expect(sq21.referenceAnswers).toEqual(["4\\;\\mathrm{m/s}"]);
  });

  it("clusters graph-drawing wrong descriptions semantically and avoids duplicate title or mismatched polarity hints", () => {
    const graphSqRubric: SubquestionRubric = {
      id: "2_1",
      title: "(2)第1空：F-l图像",
      maxScore: 1,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "见图像" }],
      scorePoints: [{ id: "2-1", title: "作出图像", description: "", score: 1, type: "result", expected: "见图像" }],
      deductions: []
    };

    // Origin / intercept errors merge together
    const originKeyA = buildWrongAnswerClusterKey("画出过(0,0)到(3,0.3)的倾斜直线", graphSqRubric);
    const originKeyB = buildWrongAnswerClusterKey("过原点(0, 0)延伸至约(3.5, 0.3)的倾斜线段", graphSqRubric);
    expect(originKeyA).toBe("graph:origin_or_intercept");
    expect(originKeyB).toBe(originKeyA);

    // Freehand bent / polyline errors merge together
    const bentKeyA = buildWrongAnswerClusterKey("作出的图线后半段明显弯曲（非直线）", graphSqRubric);
    const bentKeyB = buildWrongAnswerClusterKey("折线图（徒手折线连接，未拟合为倾斜直线）", graphSqRubric);
    expect(bentKeyA).toBe("graph:bent_or_polyline");
    expect(bentKeyB).toBe(bentKeyA);

    // Incomplete point plotting / incomplete segment errors merge together
    const incKeyA = buildWrongAnswerClusterKey("仅在坐标系中描出两点，未连线画出F-l直线", graphSqRubric);
    const incKeyB = buildWrongAnswerClusterKey("图线仅连接(3.00, 0)至(5.00, 0.4)（未连接至(5.50, 0.5)）", graphSqRubric);
    expect(incKeyA).toBe("graph:incomplete_points_or_line");
    expect(incKeyB).toBe(incKeyA);

    // Scale / slope deviation
    const slopeKey = buildWrongAnswerClusterKey("倾斜直线（连接约(3.0, 0)至(5.1, 0.52)）", graphSqRubric);
    expect(slopeKey).toBe("graph:slope_or_scale_deviation");

    // Verify L1 displayExpression uses concise Chinese cluster label, no duplicated `(2)：(2)` prefix, and context-matched polarity hint
    const photoRubric: Rubric = {
      title: "光电与作图综合测试",
      recognizedQuestionText: "",
      version: 1,
      status: "saved",
      questionType: "small",
      totalScore: 2,
      warnings: [],
      subquestions: [
        graphSqRubric,
        {
          id: "p1",
          title: "(2)",
          maxScore: 1,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "阳极" }],
          scorePoints: [],
          deductions: []
        }
      ]
    };

    const rec1 = makeRecord({
      id: "g1",
      score: 0,
      createdAt: "2026-11-18T00:00:00Z",
      subquestions: [
        { id: "2_1", title: "(2)第1空：F-l图像", score: 0, maxScore: 1, finalAnswerStatus: "incorrect", studentFinalAnswer: "画出过(0,0)到(3,0.3)的倾斜直线", decisions: [], deductions: [] },
        { id: "p1", title: "(2)", score: 0, maxScore: 1, finalAnswerStatus: "incorrect", studentFinalAnswer: "阴极", decisions: [], deductions: [] }
      ]
    });
    const rec2 = makeRecord({
      id: "g2",
      score: 0,
      createdAt: "2026-11-18T00:01:00Z",
      subquestions: [
        { id: "2_1", title: "(2)第1空：F-l图像", score: 0, maxScore: 1, finalAnswerStatus: "incorrect", studentFinalAnswer: "作出的直线过点(0, 0)至(2.5, 0.5)", decisions: [], deductions: [] },
        { id: "p1", title: "(2)", score: 0, maxScore: 1, finalAnswerStatus: "missing", answerPresence: "no_effective_answer", decisions: [], deductions: [] }
      ]
    });

    const report = computeCohortAnalyticsL1(
      {
        id: "tpl-graph-photo",
        title: photoRubric.title,
        builtIn: false,
        createdAt: "2026-11-18T00:00:00Z",
        updatedAt: "2026-11-18T00:05:00Z",
        questionText: "",
        referenceText: "",
        rubric: photoRubric,
        records: [rec1, rec2]
      },
      "rev-gp"
    );

    expect(report.subquestions[0]!.topWrongClusters).toHaveLength(1);
    expect(report.subquestions[0]!.topWrongClusters[0]!.count).toBe(2);
    expect(report.subquestions[0]!.topWrongClusters[0]!.displayExpression).toBe("图线误过原点（错把总长当伸长量）");

    const polarityHint = report.subquestions[1]!.categoryBreakdown.find((c) => c.category === "sign_unit_or_direction")!.specificContextHint;
    expect(polarityHint).toContain("电极极性或电源正负极判反");
    expect(polarityHint).not.toContain("吸放热");

    const blankGlobal = report.lossAttribution.find((x) => x.category === "blank_abandoned")!.specificContextHint;
    expect(blankGlobal).not.toContain("(2)：(2)");
  });

  it("drops missing /api/grading-artifacts/ crop URLs while preserving focusBoxNormalized for lossless SVG zoom", () => {
    const rubric: Rubric = {
      title: "切片缺失降级测试",
      recognizedQuestionText: "",
      version: 1,
      status: "saved",
      questionType: "small",
      totalScore: 2,
      warnings: [],
      subquestions: [
        {
          id: "sub_2_1",
          title: "(2)第1空",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "4" }],
          scorePoints: [],
          deductions: []
        }
      ]
    };

    const rec: AnalyticsTemplateRecordSnapshot = {
      ...makeRecord({
        id: "missing-art-rec",
        resultId: "nonexistent-result-dir-001",
        score: 0,
        createdAt: "2026-11-18T00:00:00Z",
        subquestions: [
          {
            id: "sub_2_1",
            title: "(2)第1空",
            score: 0,
            maxScore: 2,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "0.4",
            decisions: [],
            deductions: []
          }
        ]
      }),
      artifacts: [
        {
          id: "answer-crop-sub_2_1.webp",
          fileName: "sub_2_1.webp",
          mimeType: "image/webp",
          bytes: 2048,
          category: "agent_region",
          url: "/api/grading-artifacts/nonexistent-result-dir-001/answer-crop-sub_2_1.webp"
        }
      ]
    };
    rec.result.smallQuestionAudit = {
      pipeline: "staged_vision_crops",
      layoutDurationMs: 10,
      dualRecognitionDurationMs: 10,
      escalatedReviewDurationMs: 0,
      crops: [
        {
          subquestionId: "sub_2_1",
          title: "(2)第1空",
          coordinate: [210, 420, 490, 560],
          hasAnswer: true,
          artifactFileName: "sub_2_1.webp"
        }
      ],
      recognitions: []
    };

    const report = computeCohortAnalyticsL1(
      {
        id: "tpl-missing-crop",
        title: rubric.title,
        builtIn: false,
        createdAt: "2026-11-18T00:00:00Z",
        updatedAt: "2026-11-18T00:05:00Z",
        questionText: "",
        referenceText: "",
        rubric,
        records: [rec]
      },
      "rev-mc"
    );

    const sample = report.subquestions[0]!.topWrongClusters[0]!.samples[0]!;
    expect(sample.cropImageUrl).toBeUndefined();
    expect(sample.focusBoxNormalized).toEqual([210, 420, 490, 560]);
  });

  it("keeps process equation quotes brace-balanced, avoids mislabeling clear wrong answers, and binds topLoss summary to matching subquestion", () => {
    // 1. Brace-safe LaTeX process quote extraction (never chops inside \frac{3\mu_0 x_0}{16})
    const mediumQuote =
      "h_2 = \\frac{1}{2}gt_2^2 = \\frac{7\\mu_0 x_0}{16}, h_1 = \\frac{1}{2}gt_1^2 = \\frac{3\\mu_0 x_0}{16}";
    expect(extractSafeLatexProcessQuote(mediumQuote, 150)).toBe(mediumQuote);
    expect(extractSafeLatexProcessQuote(mediumQuote, 80)).toBe(
      "h_2 = \\frac{1}{2}gt_2^2 = \\frac{7\\mu_0 x_0}{16}"
    );

    const dummyRecord = makeRecord({ id: "r2", score: 0, createdAt: "2026-11-18T00:00:00Z", subquestions: [] });

    // 2. Clear wrong numeric answer "32" vs "3.00" must NOT be mislabeled precision_or_sigfigs even if reason quotes "保留两位小数"
    const rulerRubric: SubquestionRubric = {
      id: "s1",
      title: "原长",
      maxScore: 1,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "3.00", unit: "cm", precisionPolicy: "strict_decimals" }],
      scorePoints: [],
      deductions: []
    };
    expect(
      classifySubquestionLossCategory({
        sqRubric: rulerRubric,
        record: dummyRecord,
        sqResult: {
          id: "s1",
          title: "原长",
          score: 0,
          maxScore: 1,
          finalAnswerStatus: "incorrect",
          studentFinalAnswer: "32",
          finalAnswerReason: "标准答案为 3.00（需保留两位小数），考生写 32 错误",
          decisions: [],
          deductions: []
        }
      })
    ).not.toBe("precision_or_sigfigs");

    // 3. Clear wrong symbolic final answer with secondary insufficient_evidence decision must NOT be unreadable_or_uncertain or mid_derivation_breakdown
    const baseRubric = createBaseRubric();
    const sq2Rubric = baseRubric.subquestions[1]!;
    const catClearWrong = classifySubquestionLossCategory({
      sqRubric: sq2Rubric,
      record: dummyRecord,
      questionType: "large",
      sqResult: {
        id: "2",
        title: "(2)",
        score: 3,
        maxScore: 6,
        finalAnswerStatus: "incorrect",
        studentFinalAnswer: "\\frac{23}{7}mg",
        decisions: [
          { subquestionId: "2", pointId: "2-1", status: "satisfied", decisionSource: "model", awardedScore: 3, maxScore: 3, evidenceLineIds: [], evidenceQuote: "F_N-mg=mv^2/R", reason: "正确", confidence: 0.95, requiresReview: false },
          { subquestionId: "2", pointId: "2-2", status: "insufficient_evidence", decisionSource: "model", awardedScore: 0, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "未找到正确几何式", confidence: 0.9, requiresReview: false }
        ],
        deductions: []
      }
    });
    expect(catClearWrong).toBe("core_law_misapplied");

    // 4. Primary bottleneck summary links choice_omission to (1), not to unrelated (2)第2空
    const mixedRubric: Rubric = {
      title: "平抛混合题",
      recognizedQuestionText: "",
      version: 1,
      status: "saved",
      questionType: "small",
      totalScore: 4,
      warnings: [],
      subquestions: [
        {
          id: "sub_1",
          title: "(1)",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "BD" }],
          scorePoints: [],
          deductions: []
        },
        {
          id: "sub_2_2",
          title: "(2)第2空",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "5" }],
          scorePoints: [],
          deductions: []
        }
      ]
    };
    const recs = [0, 1, 2].map((i) =>
      makeRecord({
        id: `m-${i}`,
        score: i === 0 ? 0 : 2,
        createdAt: `2026-11-18T00:0${i}:00Z`,
        subquestions: [
          { id: "sub_1", title: "(1)", score: 0, maxScore: 2, finalAnswerStatus: "incorrect", studentFinalAnswer: "B", decisions: [], deductions: [] },
          {
            id: "sub_2_2",
            title: "(2)第2空",
            score: i === 0 ? 0 : 2,
            maxScore: 2,
            finalAnswerStatus: i === 0 ? "missing" : "correct",
            answerPresence: i === 0 ? "no_effective_answer" : "confirmed_answer",
            studentFinalAnswer: i === 0 ? "" : "5",
            decisions: [],
            deductions: []
          }
        ]
      })
    );
    const mixedReport = computeCohortAnalyticsL1(
      {
        id: "tpl-mixed-anchor",
        title: mixedRubric.title,
        builtIn: false,
        createdAt: "2026-11-18T00:00:00Z",
        updatedAt: "2026-11-18T00:10:00Z",
        questionText: "",
        referenceText: "",
        rubric: mixedRubric,
        records: recs
      },
      "rev-ma"
    );
    expect(mixedReport.primaryBottleneckSummary).toContain("(1)");
    expect(mixedReport.primaryBottleneckSummary).not.toContain("(2)第2空");
  });

  it("loadCohortPromptImages only loads figures_only question figures and excludes legacy full screenshots", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { vi } = await import("vitest");

    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hz-l2-figures-"));
    const prevAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tempDir;
    try {
      vi.resetModules();
      const historyStore = await import("./historyStore.js");
      const analyticsMod = await import("./learningAnalytics.js");

      const makeUpload = (name: string, payload: string) => ({
        buffer: Buffer.from(payload),
        originalname: name,
        mimetype: "image/png"
      }) as Express.Multer.File;

      const rubric = createBaseRubric();
      const legacySummary = await historyStore.saveTemplate({
        questionText: "见图片",
        referenceText: "",
        rubric,
        questionImages: [makeUpload("legacy-stem.png", "legacy-stem-bytes")],
        referenceImages: [makeUpload("legacy-ref.png", "legacy-ref-bytes")],
        imageStorageKind: "legacy_full_pages",
        operationId: crypto.randomUUID()
      });
      const figuresSummary = await historyStore.saveTemplate({
        questionText: "滑块沿轨道滑动",
        referenceText: "标准答案见文本",
        rubric,
        questionImages: [makeUpload("track-diagram.png", "pure-figure-bytes")],
        referenceImages: [],
        imageStorageKind: "figures_only",
        operationId: crypto.randomUUID()
      });

      const legacySnap = await historyStore.getTemplateForAnalytics(legacySummary.id);
      const figuresSnap = await historyStore.getTemplateForAnalytics(figuresSummary.id);
      expect(legacySnap).not.toBeNull();
      expect(figuresSnap).not.toBeNull();

      const legacyImages = await analyticsMod.loadCohortPromptImages(legacySnap!.template, true);
      expect(legacyImages).toEqual([]);

      const figureImages = await analyticsMod.loadCohortPromptImages(figuresSnap!.template, true);
      expect(figureImages).toHaveLength(1);
      expect(figureImages[0]!.label).toBe("[题图 1]");
      expect(figureImages[0]!.base64).toBe(Buffer.from("pure-figure-bytes").toString("base64"));

      const payload = await analyticsMod.getTemplateAnalyticsPayload(figuresSummary.id);
      expect(payload?.materials.referenceImages).toEqual([]);
      expect(payload?.materials.questionImages).toHaveLength(1);
      const legacyPayload = await analyticsMod.getTemplateAnalyticsPayload(legacySummary.id);
      expect(legacyPayload?.materials.questionText).toBe(rubric.recognizedQuestionText);
    } finally {
      if (prevAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = prevAppData;
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("deduplicates exact answerImageSha256 and real pageKey records while preserving fixtures without identity keys", () => {
    const rubric = createBaseRubric();
    const mkSubq = (ans: string, score: number): SubquestionResult[] => [
      {
        id: "1",
        title: "(1) B点速度",
        score,
        maxScore: 4,
        finalAnswerStatus: "incorrect",
        studentFinalAnswer: ans,
        decisions: [
          { subquestionId: "1", pointId: "1-1", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "err", confidence: 0.9, requiresReview: false },
          { subquestionId: "1", pointId: "1-2", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "err", confidence: 0.9, requiresReview: false }
        ],
        deductions: []
      }
    ];

    const dupShaOlder = {
      ...makeRecord({ id: "rec-sha-1", score: 0, createdAt: "2026-11-18T01:00:00.000Z", subquestions: mkSubq("20N", 0) }),
      answerImageSha256: "same-sha256-hash"
    };
    const dupShaNewer = {
      ...makeRecord({ id: "rec-sha-2", score: 2, createdAt: "2026-11-18T02:00:00.000Z", subquestions: mkSubq("20N", 2) }),
      answerImageSha256: "same-sha256-hash"
    };
    const dupPageOlder = {
      ...makeRecord({ id: "rec-pg-1", score: 0, createdAt: "2026-11-18T01:30:00.000Z", subquestions: mkSubq("12N", 0) }),
      sourceContext: { sourceType: "web_adapter" as const, adapterId: "zhixue", pageKey: "zhixue:page-99" }
    };
    const dupPageNewer = {
      ...makeRecord({ id: "rec-pg-2", score: 0, createdAt: "2026-11-18T03:00:00.000Z", subquestions: mkSubq("12N", 0) }),
      sourceContext: { sourceType: "web_adapter" as const, adapterId: "zhixue", pageKey: "zhixue:page-99" }
    };
    // 测试样本无 sha256 且无真实 pageKey（含 sim-* 前缀）绝对不能误合并
    const noKeyA = makeRecord({ id: "rec-nokey-a", score: 0, createdAt: "2026-11-18T04:00:00.000Z", subquestions: mkSubq("15N", 0) });
    const noKeyB = {
      ...makeRecord({ id: "rec-nokey-b", score: 0, createdAt: "2026-11-18T04:05:00.000Z", subquestions: mkSubq("15N", 0) }),
      sourceContext: { sourceType: "web_adapter" as const, adapterId: "zhixue", pageKey: "sim-shared-slot" }
    };

    const report = computeCohortAnalyticsL1(
      {
        id: "tpl-dedup",
        title: "去重测试",
        builtIn: false,
        createdAt: "2026-11-18T00:00:00.000Z",
        updatedAt: "2026-11-18T04:05:00.000Z",
        questionText: "题干",
        referenceText: "标答",
        rubric,
        questionImages: [],
        referenceImages: [],
        records: [dupShaOlder, dupShaNewer, dupPageOlder, dupPageNewer, noKeyA, noKeyB]
      },
      "rev-dedup"
    );

    expect(report.sampleCount).toBe(4);
    expect(report.supersededCount).toBe(2);
    const cluster20N = report.subquestions[0]!.topWrongClusters.find((c) => c.displayExpression === "20N");
    expect(cluster20N?.count).toBe(1);
    expect(cluster20N?.samples.map((s) => s.recordId)).toEqual(["rec-sha-2"]);
    const cluster12N = report.subquestions[0]!.topWrongClusters.find((c) => c.displayExpression === "12N");
    expect(cluster12N?.samples.map((s) => s.recordId)).toEqual(["rec-pg-2"]);
    const cluster15N = report.subquestions[0]!.topWrongClusters.find((c) => c.displayExpression === "15N");
    expect(cluster15N?.count).toBe(2);
    expect(cluster15N?.samples).toHaveLength(2);
  });

  it("computes 9x8 dHash reliably and collapses near-duplicate images while keeping distinct ones", async () => {
    // 构造 9x8 垂直梯度条，left > right 应全为 1 -> 0xffff...
    const descendingRaw = new Uint8Array(72);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 9; x++) {
        descendingRaw[y * 9 + x] = 240 - x * 20;
      }
    }
    const hDesc = computeDHashFromRawGray9x8(descendingRaw);
    expect(hDesc).toBe((1n << 64n) - 1n);
    expect(hammingDistance64(hDesc, hDesc)).toBe(0);
    expect(hammingDistance64(0n, hDesc)).toBe(64);
    expect(() => computeDHashFromRawGray9x8(new Uint8Array(10))).toThrow();

    const syntheticSamples = [
      { recordId: "r1", fullImageUrl: "/api/a.png" },
      { recordId: "r2", fullImageUrl: "/api/b.png" },
      { recordId: "r3", fullImageUrl: "/api/c.png" },
      { recordId: "r4", fullImageUrl: "/api/missing-hash.png" }
    ];
    const hashMap = new Map<string, bigint>([
      ["/api/a.png", 0b11111111n],
      ["/api/b.png", 0b11110001n], // 汉明距离 3 <= 8 -> 判定近重复折叠
      ["/api/c.png", 0b11111111n ^ 0xffff_ffffn] // 汉明距离 32 -> 保留
    ]);
    const filtered = deduplicateVisualSamples(syntheticSamples, hashMap, 8);
    expect(filtered.map((s) => s.recordId)).toEqual(["r1", "r3", "r4"]);

    // 真实磁盘 PNG 重编码/微调尺寸测试（模拟 #020 与 #093 同卷不同分辨率）
    const { mkdtemp, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sharpMod = (await import("sharp")).default;
    const { vi } = await import("vitest");

    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hz-dhash-real-"));
    const prevAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tempDir;
    try {
      vi.resetModules();
      const historyStore = await import("./historyStore.js");
      const analyticsMod = await import("./learningAnalytics.js");

      // 制作一张有显著笔画斑块的“试卷图A”及微小缩放版本“试卷图A'”，以及另一张完全不同布局的“试卷图B”
      const mkPatternPng = async (w: number, h: number, variant: "A" | "A_rescaled" | "B") => {
        const buf = Buffer.alloc(w * h * 3, 252);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const drawDark =
              variant === "B"
                ? (x > w * 0.55 && y > h * 0.45 && y < h * 0.85) || ((x + y) % 19 === 0 && y < h * 0.35)
                : (x > Math.floor(w * 0.12) && x < Math.floor(w * 0.48) && y > Math.floor(h * 0.18) && y < Math.floor(h * 0.62));
            if (drawDark) {
              const offset = (y * w + x) * 3;
              buf[offset] = 28;
              buf[offset + 1] = 28;
              buf[offset + 2] = 32;
            }
          }
        }
        return sharpMod(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
      };

      const bufA = await mkPatternPng(180, 120, "A");
      const bufARescaled = await mkPatternPng(192, 128, "A_rescaled");
      const bufB = await mkPatternPng(180, 120, "B");

      const rubric = createBaseRubric();
      const savedTpl = await historyStore.saveTemplate({
        questionText: "视觉去重联调测试",
        referenceText: "3mg",
        rubric,
        questionImages: [],
        referenceImages: [],
        operationId: crypto.randomUUID()
      });

      const mkWrongResult = (id: string): GradingResult => ({
        id: `res-${id}`,
        studentId: `学生_${id}`,
        fileName: `${id}.png`,
        score: 0,
        maxScore: 10,
        status: "completed",
        reviewReasons: [],
        evidence: { lines: [], finalAnswers: [], ambiguities: [] },
        subquestions: [
          {
            id: "1",
            title: "(1) B点速度",
            score: 0,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "7/5 mg",
            decisions: [
              { subquestionId: "1", pointId: "1-1", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "err", confidence: 0.9, requiresReview: false },
              { subquestionId: "1", pointId: "1-2", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "err", confidence: 0.9, requiresReview: false }
            ],
            deductions: []
          }
        ],
        metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 500 },
        modelName: "deepseek-v4.1-flash",
        rubricVersion: 1
      });

      const upload = (name: string, buffer: Buffer) => ({ buffer, originalname: name, mimetype: "image/png" }) as Express.Multer.File;
      await historyStore.saveGradingRecord({
        templateId: savedTpl.id,
        answerImage: upload("a1.png", bufA),
        result: mkWrongResult("a1"),
        rubricSnapshot: rubric,
        operationId: crypto.randomUUID()
      });
      await historyStore.saveGradingRecord({
        templateId: savedTpl.id,
        answerImage: upload("a2.png", bufARescaled),
        result: mkWrongResult("a2"),
        rubricSnapshot: rubric,
        operationId: crypto.randomUUID()
      });
      await historyStore.saveGradingRecord({
        templateId: savedTpl.id,
        answerImage: upload("b1.png", bufB),
        result: mkWrongResult("b1"),
        rubricSnapshot: rubric,
        operationId: crypto.randomUUID()
      });

      const payload = await analyticsMod.getTemplateAnalyticsPayload(savedTpl.id);
      const cluster = payload?.l1.subquestions[0]?.topWrongClusters[0];
      expect(cluster).toBeDefined();
      expect(cluster!.count).toBe(3);
      // 视觉上 A 与 A_rescaled 被折叠，仅保留 A（或 A'）和明显不同的 B -> 共 2 张
      expect(cluster!.samples).toHaveLength(2);
    } finally {
      if (prevAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = prevAppData;
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("extracts concrete cluster evidenceTag/studentProcessTraces (including OCR blockId fallback) and builds quantitative non-boilerplate loss hints", () => {
    const rubric: Rubric = {
      title: "力学多问综合测试",
      recognizedQuestionText: "滑块沿轨道下滑并在粗糙面滑行后平抛。",
      version: 1,
      status: "saved",
      questionType: "large",
      totalScore: 15,
      warnings: [],
      subquestions: [
        {
          id: "1",
          title: "(1)",
          maxScore: 4,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "14", unit: "N" }],
          scorePoints: [
            { id: "1-1", title: "A到B过程动能定理", description: "", score: 2, type: "formula", expected: "mgd(1-\\cos\\theta)=\\frac{1}{2}mv_B^2" },
            { id: "1-2", title: "最低点向心力方程", description: "", score: 1, type: "formula", expected: "F-mg=m\\frac{v_B^2}{d}" },
            { id: "1-3", title: "最大拉力结果", description: "", score: 1, type: "result", expected: "F=14N" }
          ],
          deductions: []
        },
        {
          id: "2",
          title: "(2)",
          maxScore: 4,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "48", unit: "J" }],
          scorePoints: [
            { id: "2-1", title: "滑块匀加速位移", description: "", score: 2, type: "formula", expected: "x_1=5m" },
            { id: "2-2", title: "电动机多做功结果", description: "", score: 2, type: "result", expected: "W=48J" }
          ],
          deductions: []
        },
        {
          id: "3",
          title: "(3)",
          maxScore: 7,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "2\\sqrt{10}m/s" }],
          scorePoints: [
            { id: "3-1", title: "平抛运动水平位移", description: "", score: 2, type: "formula", expected: "x=v_0 t_1" },
            { id: "3-2", title: "落点几何关系", description: "", score: 3, type: "formula", expected: "R^2=x^2+y^2" },
            { id: "3-3", title: "最小速度结果", description: "", score: 2, type: "result", expected: "v_0=2\\sqrt{10}m/s" }
          ],
          deductions: []
        }
      ]
    };

    const mkSubq1Bare = (): SubquestionResult => ({
      id: "1",
      title: "(1)",
      score: 0,
      maxScore: 4,
      finalAnswerStatus: "incorrect",
      studentFinalAnswer: "12N",
      finalAnswerReason: "首轮识别为“12N”；局部视觉复核确认最终答案为“12N”。",
      decisions: [
        { subquestionId: "1", pointId: "1-1", status: "not_present", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "未找到方程", confidence: 0.9, requiresReview: false },
        { subquestionId: "1", pointId: "1-2", status: "not_present", decisionSource: "model", awardedScore: 0, maxScore: 1, evidenceLineIds: [], evidenceQuote: "", reason: "未找到方程", confidence: 0.9, requiresReview: false },
        { subquestionId: "1", pointId: "1-3", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 1, evidenceLineIds: [], evidenceQuote: "12N", reason: "结果错误", confidence: 0.9, requiresReview: false }
      ],
      deductions: []
    });

    const mkSubq1ProcessWrong = (): SubquestionResult => ({
      id: "1",
      title: "(1)",
      score: 1,
      maxScore: 4,
      finalAnswerStatus: "incorrect",
      studentFinalAnswer: "12N",
      decisions: [
        { subquestionId: "1", pointId: "1-1", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "mgd(1-\\cos 37^\\circ)=m\\frac{v_B^2}{d}", reason: "动能表达式写成向心加速度形式且缺系数 1/2", confidence: 0.95, requiresReview: false },
        { subquestionId: "1", pointId: "1-2", status: "satisfied", decisionSource: "model", awardedScore: 1, maxScore: 1, evidenceLineIds: [], evidenceQuote: "F-mg=mv_B^2/d", reason: "向心力方程正确", confidence: 0.95, requiresReview: false },
        { subquestionId: "1", pointId: "1-3", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 1, evidenceLineIds: [], evidenceQuote: "F=12N", reason: "结果错误", confidence: 0.95, requiresReview: false }
      ],
      deductions: []
    });

    const mkSubq1Unsubstituted = (): SubquestionResult => ({
      id: "1",
      title: "(1)",
      score: 3,
      maxScore: 4,
      finalAnswerStatus: "incorrect",
      studentFinalAnswer: "\\frac{7}{5}mg",
      finalAnswerReason: "学生推导到符号式 \\frac{7}{5}mg，未代入数值算出 14N。",
      decisions: [
        { subquestionId: "1", pointId: "1-1", status: "satisfied", decisionSource: "model", awardedScore: 2, maxScore: 2, evidenceLineIds: [], evidenceQuote: "\\frac{1}{2}mv_B^2=mgd(1-\\cos\\theta)", reason: "正确", confidence: 0.95, requiresReview: false },
        { subquestionId: "1", pointId: "1-2", status: "satisfied", decisionSource: "model", awardedScore: 1, maxScore: 1, evidenceLineIds: [], evidenceQuote: "F-mg=mv_B^2/d", reason: "正确", confidence: 0.95, requiresReview: false },
        { subquestionId: "1", pointId: "1-3", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 1, evidenceLineIds: [], evidenceQuote: "\\frac{7}{5}mg", reason: "未代入已知数值求得最终数值 14N", confidence: 0.95, requiresReview: false }
      ],
      deductions: []
    });

    const mkBlankSubq = (id: string, maxScore: number): SubquestionResult => ({
      id,
      title: `(${id})`,
      score: 0,
      maxScore,
      finalAnswerStatus: "missing",
      answerPresence: "no_effective_answer",
      studentFinalAnswer: "",
      decisions: rubric.subquestions.find((s) => s.id === id)!.scorePoints.map((pt) => ({
        subquestionId: id,
        pointId: pt.id,
        status: "not_present" as const,
        decisionSource: "model" as const,
        awardedScore: 0,
        maxScore: pt.score,
        evidenceLineIds: [],
        evidenceQuote: "",
        reason: "未作答",
        confidence: 1,
        requiresReview: false
      })),
      deductions: []
    });

    const recBare = makeRecord({
      id: "r-bare",
      score: 0,
      createdAt: "2026-11-20T01:00:00.000Z",
      subquestions: [mkSubq1Bare(), mkBlankSubq("2", 4), mkBlankSubq("3", 7)]
    });
    const recProc = makeRecord({
      id: "r-proc",
      score: 1,
      createdAt: "2026-11-20T02:00:00.000Z",
      subquestions: [mkSubq1ProcessWrong(), mkBlankSubq("2", 4), mkBlankSubq("3", 7)]
    });
    const recSym = makeRecord({
      id: "r-sym",
      score: 3,
      createdAt: "2026-11-20T03:00:00.000Z",
      subquestions: [mkSubq1Unsubstituted(), mkBlankSubq("2", 4), mkBlankSubq("3", 7)]
    });
    const recOffRubric: AnalyticsTemplateRecordSnapshot = {
      ...makeRecord({
        id: "r-off",
        score: 0,
        createdAt: "2026-11-20T04:00:00.000Z",
        subquestions: [
          mkBlankSubq("1", 4),
          mkBlankSubq("2", 4),
          {
            id: "3",
            title: "(3)",
            score: 0,
            maxScore: 7,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "\\sqrt{74}m/s",
            finalAnswerReason: "首轮识别为“\\sqrt{74}m/s”；局部视觉复核确认最终答案为“\\sqrt{74}m/s”。",
            decisions: [
              { subquestionId: "3", pointId: "3-1", status: "not_present", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "", reason: "未列水平位移", confidence: 0.9, requiresReview: false },
              { subquestionId: "3", pointId: "3-2", status: "not_present", decisionSource: "model", awardedScore: 0, maxScore: 3, evidenceLineIds: [], evidenceQuote: "", reason: "未列几何关系", confidence: 0.9, requiresReview: false },
              { subquestionId: "3", pointId: "3-3", status: "not_satisfied", decisionSource: "model", awardedScore: 0, maxScore: 2, evidenceLineIds: [], evidenceQuote: "\\sqrt{74}m/s", reason: "答案错误", confidence: 0.9, requiresReview: false }
            ],
            deductions: []
          }
        ]
      })
    };
    recOffRubric.result.evidence.finalAnswers = [
      { subquestionId: "3", lineId: "triage-3-block-03", expression: "\\sqrt{74}m/s", confidence: 0.95 }
    ];
    recOffRubric.result.ocrTranscription = {
      blockCount: 1,
      verifiedBlockCount: 1,
      missingBlockIds: [],
      lines: [
        {
          id: "OCR-block-03",
          blockId: "block-03",
          blockLabel: "answer",
          ocrScore: 1,
          text: "(3) L = \\frac{v_2^2-v_B^2}{2a} 解得 v_2 = \\sqrt{74}m/s",
          latex: "(3) L = \\frac{v_2^2-v_B^2}{2a}",
          status: "active",
          confidence: 0.95,
          alternatives: []
        }
      ]
    };

    const report = computeCohortAnalyticsL1(
      {
        id: "tpl-traces",
        title: "作答轨迹实录测试",
        builtIn: false,
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T04:00:00.000Z",
        questionText: rubric.recognizedQuestionText!,
        referenceText: "14N / 48J / 2\\sqrt{10}m/s",
        rubric,
        questionImages: [],
        referenceImages: [],
        records: [recBare, recProc, recSym, recOffRubric]
      },
      "rev-traces"
    );

    const sq1Clusters = report.subquestions[0]!.topWrongClusters;
    const c12N = sq1Clusters.find((c) => c.displayExpression === "12N");
    expect(c12N?.evidenceTag).toBe("偏误：A到B过程动能定理");
    // 含丰富过程证据的 recProc 必须排在仅有最终结论的 recBare 前面
    expect(c12N?.studentProcessTraces?.[0]?.recordId).toBe("r-proc");
    expect(c12N?.studentProcessTraces?.[0]?.matchedSteps).toEqual(["最低点向心力方程"]);
    expect(c12N?.studentProcessTraces?.[0]?.failedSteps[0]?.studentEquation).toContain("v_B^2");
    expect(c12N?.studentProcessTraces?.[1]?.finalAnswerNote).toBeUndefined();

    const cSym = sq1Clusters.find((c) => c.displayExpression === "\\frac{7}{5}mg");
    expect(cSym?.evidenceTag).toBe("未代入已知数值求解");

    const sq3Clusters = report.subquestions[2]!.topWrongClusters;
    const cSqrt74 = sq3Clusters.find((c) => c.displayExpression === "\\sqrt{74}m/s");
    expect(cSqrt74?.evidenceTag).toBe("未切入「平抛运动水平位移」建模");
    expect(cSqrt74?.studentProcessTraces?.[0]?.rawTranscriptSnippet).toContain("v_2^2-v_B^2");

    // 空白失分必须按失分从重到轻覆盖全部失分小问（第(3)问失 21 分排在最前），绝不能出现空泛套话
    const blankGlobal = report.lossAttribution.find((x) => x.category === "blank_abandoned");
    expect(blankGlobal?.specificContextHint).toContain("各问空白（按失分排序）");
    expect(blankGlobal?.specificContextHint).toContain("(3) 3人");
    expect(blankGlobal?.specificContextHint).not.toContain("考场时间不足或审题畏难放弃");
    const pos3 = blankGlobal!.specificContextHint.indexOf("(3)");
    const pos2 = blankGlobal!.specificContextHint.indexOf("(2)");
    expect(pos3).toBeGreaterThan(-1);
    expect(pos3).toBeLessThan(pos2);
  });

  it("prepares stateless L2 prompt packet and validates/normalizes/persists drafts via commitCohortAnalyticsL2Draft", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { vi } = await import("vitest");

    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hz-l2-draft-"));
    const prevAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tempDir;
    try {
      vi.resetModules();
      const historyStore = await import("./historyStore.js");
      const analyticsMod = await import("./learningAnalytics.js");

      const rubric = createBaseRubric();
      const savedTpl = await historyStore.saveTemplate({
        questionText: rubric.recognizedQuestionText ?? "滑块沿变摩擦水平面运动。",
        referenceText: "v_B = \\sqrt{\\mu_0 g x_0}",
        rubric,
        questionImages: [
          { buffer: Buffer.from("fig-bytes"), originalname: "fig.png", mimetype: "image/png" } as Express.Multer.File
        ],
        referenceImages: [],
        imageStorageKind: "figures_only",
        operationId: crypto.randomUUID()
      });

      const answerFile = {
        buffer: Buffer.from("ans-bytes"),
        originalname: "ans.png",
        mimetype: "image/png"
      } as Express.Multer.File;
      await historyStore.saveGradingRecord({
        templateId: savedTpl.id,
        answerImage: answerFile,
        result: makeRecord({
          id: "l2-draft-rec",
          score: 6,
          createdAt: "2026-11-20T00:00:00.000Z",
          subquestions: [
            {
              id: "1",
              title: "(1) B点速度",
              score: 0,
              maxScore: 4,
              finalAnswerStatus: "incorrect",
              studentFinalAnswer: "2\\sqrt{\\mu_0 g x_0}",
              decisions: [],
              deductions: []
            },
            {
              id: "2",
              title: "(2) 轨道支持力",
              score: 6,
              maxScore: 6,
              finalAnswerStatus: "correct",
              studentFinalAnswer: "3mg",
              decisions: [],
              deductions: []
            }
          ]
        }).result,
        rubricSnapshot: rubric,
        operationId: crypto.randomUUID()
      });

      const packet = await analyticsMod.prepareCohortAnalyticsL2Packet(savedTpl.id);
      expect(packet.templateId).toBe(savedTpl.id);
      expect(packet.l1.sampleCount).toBe(1);
      expect(packet.questionImagePaths).toHaveLength(1);
      expect(packet.promptText).toContain("B点速度");

      const committed = await analyticsMod.commitCohortAnalyticsL2Draft({
        templateId: savedTpl.id,
        modelName: "stateless-subagent-sim",
        durationMs: 1200,
        rawData: {
          executiveSummary: "第(1)问卡在变摩擦平均功计算。",
          commonWeaknesses: [
            {
              competencyKey: "geometry_and_coupling",
              specificWeaknessTitle: "变力做功误按恒力代入",
              evidenceSummary: "共 1 人未除以 2",
              affectedStudentCount: 1,
              teachingPrescription: "画 F-x 图像求梯形或三角形面积。"
            }
          ],
          subquestionInsights: [
            {
              subquestionId: "1",
              questionEssenceAndOptionMap: "变摩擦力随位移线性增大，平均摩擦力为末值的一半。",
              stepBottleneckGuidance: "先画 F_f-x 图像再列动能定理。",
              boardContrastLatex: "W_f=-\\frac{1}{2}\\mu_0 mgx_0 \\\\[4pt] \\text{误写 }W_f=-\\mu_0 mgx_0",
              clusterReviews: [
                {
                  clusterRank: 1,
                  observedExpression: "2\\sqrt{\\mu_0 g x_0}",
                  shortErrorTag: "漏乘系数与平均功系数",
                  whyWrong: "未结合变摩擦线性规律取平均值。",
                  howToLeadBack: "用 F-x 图像面积验证平均力。"
                }
              ],
              processReviews: []
            },
            {
              subquestionId: "2",
              questionEssenceAndOptionMap: "最低点由牛顿第二定律联立圆周向心力求解支持力。",
              stepBottleneckGuidance: "注意轨道半径与最低点速度平方的联立消元。",
              boardContrastLatex: "F_N-mg=m\\frac{v_B^2}{R}",
              clusterReviews: [],
              processReviews: []
            }
          ],
          lectureScript: [
            {
              stepOrder: 1,
              segmentTitle: "变摩擦力平均功辨析",
              suggestedMinutes: 5,
              priority: "critical",
              dataEvidence: "第(1)问 1 人未乘平均系数",
              boardAction: "板演 F-x 图像面积法"
            },
            {
              stepOrder: 2,
              segmentTitle: "圆周最低点向心力收尾",
              suggestedMinutes: 3,
              priority: "brief",
              dataEvidence: "第(2)问得分率 100%",
              boardAction: "点明易错矢量方向即可"
            }
          ],
          variantExercises: [
            {
              title: "变摩擦动能定理巩固",
              targetedWeakness: "变力做功线性均值求解",
              problemStatementLatex: "摩擦力 $f=kx$ 随位移线性增大，求位移 $x_0$ 内克服摩擦力做的功。",
              referenceAnswerLatex: "$W=\\frac{1}{2}kx_0^2$",
              keyAnalysisLatex: "作 $f-x$ 图像求三角形面积得 $W=\\frac{1}{2}kx_0^2$。"
            }
          ]
        }
      });

      expect(committed.isL2Stale).toBe(false);
      expect(committed.l2?.modelName).toBe("stateless-subagent-sim");
      expect(committed.l2?.basedOnSampleCount).toBe(1);
      const reloaded = await analyticsMod.readCachedL2Briefing(savedTpl.id);
      expect(reloaded?.templateId).toBe(savedTpl.id);

      await expect(
        analyticsMod.commitCohortAnalyticsL2Draft({
          templateId: savedTpl.id,
          modelName: "stateless-subagent-sim",
          rawData: { executiveSummary: "" }
        })
      ).rejects.toThrow();

      const fetched = await analyticsMod.getTemplateAnalyticsPayload(savedTpl.id);
      expect(fetched?.materials.structuredRubric?.length).toBe(2);
      expect(fetched?.materials.structuredRubric?.[0]?.steps.length).toBeGreaterThan(0);

      const proseMod = await import("./learningAnalyticsProse.js");
      const cleaned = proseMod.sanitizeAnalyticsProse(
        "另看全班逐卷归纳，8 份卷算错位移。这是另一种口径。此处只比较展示的两份卷。整问留白及未逐步记载的满分卷不进入这些分母。"
      );
      expect(cleaned).toContain("8 份卷算错位移");
      expect(cleaned).not.toContain("这是另一种口径");
      expect(cleaned).not.toContain("逐卷归纳");
      expect(cleaned).not.toContain("不进入这些分母");

      // Greek ASCII words must NOT leak raw `\theta` when KaTeX fails on surrounding broken syntax
      const brokenGreek = proseMod.wrapUndelimitedLatexInProse("角 theta + {unbalanced");
      expect(brokenGreek).not.toContain("\\theta");
      expect(brokenGreek).toContain("theta");
    } finally {
      if (prevAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = prevAppData;
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("eliminates histogram [0.5, 0.75) black hole, splits failedCount vs supersededCount, honors confirmed manual overrides, and hashes content fingerprint", () => {
    const rubric = createBaseRubric(); // totalScore = 10
    const mkSimple = (id: string, score: number, extra?: Partial<AnalyticsTemplateRecordSnapshot>): AnalyticsTemplateRecordSnapshot => ({
      ...makeRecord({ id, score, createdAt: `2026-11-22T01:0${id.slice(-1)}:00.000Z`, subquestions: [] }),
      ...extra
    });

    // Include 0.5, 0.6, 1.5, out-of-range -1 / 12, failed regrade pointing to r1, and manual confirmed override
    const r1 = mkSimple("r1", 0.5);
    const r1FailedRegrade: AnalyticsTemplateRecordSnapshot = {
      ...makeRecord({ id: "r1-fail", resultId: "res-r1-fail", previousResultId: "res-r1", score: 0, createdAt: "2026-11-22T01:10:00.000Z", subquestions: [] }),
      result: {
        ...makeRecord({ id: "r1-fail", resultId: "res-r1-fail", previousResultId: "res-r1", score: 0, createdAt: "2026-11-22T01:10:00.000Z", subquestions: [] }).result,
        status: "failed"
      }
    };
    const r2 = mkSimple("r2", 0.6);
    const r3 = mkSimple("r3", 4, {
      humanReview: { status: "manual_site_edit_confirmed", suggestedScore: 10 }
    });
    const r4 = mkSimple("r4", 5, {
      humanReview: { status: "suggested_change", suggestedScore: 9 } // NOT confirmed -> stays 5
    });

    const snapshot: AnalyticsTemplateSnapshot = {
      id: "tpl-hist-fix",
      title: rubric.title,
      builtIn: false,
      createdAt: "2026-11-22T00:00:00.000Z",
      updatedAt: "2026-11-22T02:00:00.000Z",
      questionText: "",
      referenceText: "",
      rubric,
      records: [r1, r1FailedRegrade, r2, r3, r4]
    };

    const report = computeCohortAnalyticsL1(snapshot, "rev-hist-fix");
    // r1 is preserved despite r1FailedRegrade!
    expect(report.sampleCount).toBe(4);
    expect(report.supersededCount).toBe(0);
    expect(report.failedCount).toBe(1);
    expect(report.manualScoreOverrideCount).toBe(1);
    // Effective scores: 0.5, 0.6, 10, 5 -> sum = 16.1, rawMean = 4.025 -> meanScore = 4.03, difficultyIndex = 0.4025 (from rawMean, not 4.03/10=0.403!)
    expect(report.meanScore).toBe(4.03);
    expect(report.difficultyIndex).toBe(0.4025);
    expect(report.fullScoreCount).toBe(1);

    // Histogram sum MUST strictly equal sampleCount (0.5 and 0.6 are NOT dropped!)
    const histSum = report.scoreHistogram.reduce((acc, b) => acc + b.count, 0);
    expect(histSum).toBe(4);

    // Content fingerprint changes when a record's effective score or humanReview status changes
    const fpBefore = buildContentFingerprint(report, [r1, r2, r3, r4]);
    const r4Edited: AnalyticsTemplateRecordSnapshot = {
      ...r4,
      humanReview: { status: "manual_site_edit_confirmed", suggestedScore: 9 }
    };
    const fpAfter = buildContentFingerprint(report, [r1, r2, r3, r4Edited]);
    expect(fpBefore).toMatch(/^v3:n=4:rv=1:h=[a-f0-9]{16}$/);
    expect(fpAfter).not.toBe(fpBefore);

    // Semantic script-to-subquestion matching binds by text instead of array index
    const matched = matchSubquestionIdForScriptStep(
      { segmentTitle: "先攻克第(2)问圆周轨道支持力", dataEvidence: "得分率偏低", boardAction: "板书向心力方程" },
      report.subquestions,
      0
    );
    expect(matched).toBe("2");
  });

  it("extracts and aggregates solutionApproachTag for full-score scripts with lossless heuristic fallback on legacy records", () => {
    const rubric = createBaseRubric();
    const fullMomentum = makeRecord({
      id: "sol-momentum",
      score: 10,
      createdAt: "2026-11-24T08:00:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1) B点速度",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
          decisions: [
            {
              subquestionId: "1",
              pointId: "1-1",
              status: "satisfied",
              decisionSource: "model",
              awardedScore: 2,
              maxScore: 2,
              evidenceLineIds: [],
              evidenceQuote: "F\\Delta t = mv_B - mv_0",
              reason: "采用动量定理替代常规动能方程，思路简洁准确",
              confidence: 0.96,
              requiresReview: false
            },
            {
              subquestionId: "1",
              pointId: "1-2",
              status: "satisfied",
              decisionSource: "model",
              awardedScore: 2,
              maxScore: 2,
              evidenceLineIds: [],
              evidenceQuote: "v_B = \\sqrt{\\mu_0 g x_0}",
              reason: "结果正确",
              confidence: 0.96,
              requiresReview: false
            }
          ],
          deductions: []
        }
      ]
    });

    const fullExplicitTag = makeRecord({
      id: "sol-explicit",
      score: 10,
      createdAt: "2026-11-24T08:02:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1) B点速度",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
          decisions: [
            {
              subquestionId: "1",
              pointId: "1-1",
              status: "satisfied",
              decisionSource: "model",
              awardedScore: 4,
              maxScore: 4,
              evidenceLineIds: [],
              evidenceQuote: "S_{梯形}=x_0",
              reason: "利用图像面积一步求解",
              confidence: 0.95,
              requiresReview: false
            }
          ],
          deductions: [],
          // 模拟带显式字段的新记录
          ...({ solutionApproachTag: "v-t 图像面积巧解" } as Record<string, unknown>)
        } as SubquestionResult
      ]
    });

    const fullStandardLegacy = makeRecord({
      id: "sol-std",
      score: 10,
      createdAt: "2026-11-24T08:05:00.000Z",
      subquestions: [
        {
          id: "1",
          title: "(1) B点速度",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
          decisions: [
            {
              subquestionId: "1",
              pointId: "1-1",
              status: "satisfied",
              decisionSource: "model",
              awardedScore: 2,
              maxScore: 2,
              evidenceLineIds: [],
              evidenceQuote: "W_f = -\\frac{1}{2}\\mu_0 m g x_0",
              reason: "按评分标准列式正确",
              confidence: 0.94,
              requiresReview: false
            },
            {
              subquestionId: "1",
              pointId: "1-2",
              status: "satisfied",
              decisionSource: "model",
              awardedScore: 2,
              maxScore: 2,
              evidenceLineIds: [],
              evidenceQuote: "v_B = \\sqrt{\\mu_0 g x_0}",
              reason: "最终结果正确",
              confidence: 0.94,
              requiresReview: false
            }
          ],
          deductions: []
        }
      ]
    });

    const classifiedMomentum = classifyFullScoreSolutionApproach({
      rec: fullMomentum,
      sqRes: fullMomentum.result.subquestions[0]!,
      sqRubric: rubric.subquestions[0]!,
      questionType: "large"
    });
    expect(classifiedMomentum.label).toBe("动量定理巧解");
    expect(classifiedMomentum.isAlternative).toBe(true);

    const report = computeCohortAnalyticsL1(
      {
        id: "tpl-approaches",
        title: rubric.title,
        builtIn: false,
        createdAt: "2026-11-24T08:00:00.000Z",
        updatedAt: "2026-11-24T08:10:00.000Z",
        questionText: "题干",
        referenceText: "标答",
        rubric,
        records: [fullMomentum, fullExplicitTag, fullStandardLegacy]
      },
      "rev-approaches"
    );

    const sq1 = report.subquestions[0]!;
    expect(sq1.solutionApproaches).toBeDefined();
    expect(sq1.solutionApproaches!.length).toBe(3);
    // 巧解优先排在标准解法之前，绝不被常规大部队埋没
    expect(sq1.solutionApproaches![0]!.isAlternative).toBe(true);
    expect(sq1.solutionApproaches!.map((a) => a.label)).toEqual(
      expect.arrayContaining(["动量定理巧解", "v-t 图像面积巧解"])
    );
    expect(sq1.exemplarSamples[0]!.solutionApproachTag).toBeTruthy();
    expect(sq1.exemplarSamples[0]!.solutionApproachHighlight).toBeTruthy();
  });

  it("clusters records into natural parallel-class batches (>30 min gap), supports custom naming, single/multi-batch slicing, and persistence", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { vi } = await import("vitest");

    const rubric = createBaseRubric();
    const mkRec = (id: string, createdAt: string, score: number) =>
      makeRecord({
        id,
        score,
        createdAt,
        subquestions: [
          {
            id: "1",
            title: "(1) B点速度",
            score: Math.min(4, score),
            maxScore: 4,
            finalAnswerStatus: score >= 4 ? "correct" : "incorrect",
            studentFinalAnswer: score >= 4 ? "\\sqrt{\\mu_0 g x_0}" : "0",
            decisions: [],
            deductions: []
          }
        ]
      });

    // 批次 1：08:00 - 08:15（2 份，高分班）
    // 间隔 45 分钟 (>30 分钟)
    // 批次 2：09:00 - 09:10（2 份，薄弱班）
    // 间隔 60 分钟 (>30 分钟)
    // 批次 3：10:10（1 份）
    const records = [
      mkRec("b1-1", "2026-11-24T00:00:00.000Z", 10),
      mkRec("b1-2", "2026-11-24T00:15:00.000Z", 8),
      mkRec("b2-1", "2026-11-24T01:00:00.000Z", 2),
      mkRec("b2-2", "2026-11-24T01:10:00.000Z", 4),
      mkRec("b3-1", "2026-11-24T02:10:00.000Z", 6)
    ];

    const clusters = clusterRecordsIntoNaturalBatches(records, 30);
    expect(clusters).toHaveLength(3);
    expect(clusters.map((c) => c.records.length)).toEqual([2, 2, 1]);

    const template: AnalyticsTemplateSnapshot = {
      id: "11111111-1111-4111-8111-111111111111",
      title: rubric.title,
      builtIn: false,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T02:15:00.000Z",
      questionText: "",
      referenceText: "",
      rubric,
      records
    };

    const batch1Id = clusters[0]!.batchId;
    const batch2Id = clusters[1]!.batchId;

    const { context, isSubsetSlice } = buildBatchSliceContext({
      template,
      customNames: { [batch1Id]: "高三(1)班", [batch2Id]: "高三(2)班" },
      selectedBatchIds: [batch2Id]
    });
    expect(isSubsetSlice).toBe(true);
    expect(context.activeScopeLabel).toBe("高三(2)班（2 份）");
    expect(context.batches[0]!.label).toBe("高三(1)班");
    expect(context.batches[0]!.meanScore).toBe(9);
    expect(context.batches[1]!.meanScore).toBe(3);

    const slicedSingle = sliceTemplateByBatchIds({
      template,
      customNames: { [batch2Id]: "高三(2)班" },
      batchIds: [batch2Id]
    });
    expect(slicedSingle.slicedTemplate.records).toHaveLength(2);
    const slicedL1 = computeCohortAnalyticsL1(slicedSingle.slicedTemplate, "rev-b2");
    expect(slicedL1.sampleCount).toBe(2);
    expect(slicedL1.meanScore).toBe(3);

    // 合并多班切片（批 1 + 批 2）
    const slicedMulti = sliceTemplateByBatchIds({
      template,
      batchIds: [batch1Id, batch2Id]
    });
    expect(slicedMulti.isSubsetSlice).toBe(true);
    expect(slicedMulti.slicedTemplate.records).toHaveLength(4);
    expect(slicedMulti.batchContext.activeScopeLabel).toContain("已合并 2 个班级批次");

    // 验证自定义班名落盘持久化读写
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hz-batch-labels-"));
    const prevAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tempDir;
    try {
      vi.resetModules();
      const analyticsMod = await import("./learningAnalytics.js");
      await analyticsMod.saveBatchCustomName(template.id, batch1Id, "高三物理强基班");
      const loaded = await analyticsMod.readBatchCustomNames(template.id);
      expect(loaded[batch1Id]).toBe("高三物理强基班");
      // 置空清除自定义班名
      await analyticsMod.saveBatchCustomName(template.id, batch1Id, "");
      const cleared = await analyticsMod.readBatchCustomNames(template.id);
      expect(cleared[batch1Id]).toBeUndefined();
    } finally {
      if (prevAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = prevAppData;
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
