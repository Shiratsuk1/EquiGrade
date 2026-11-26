import type { Rubric } from "../../shared/types.js";
import type {
  AblationSampleRecord,
  AblationSubquestionRecord,
  SubquestionGroundTruthStatus
} from "./ablationMetrics.js";
import { createSeededRng } from "./ablationMetrics.js";
import type { NextGenAblationPresetId } from "./ablationPresets.js";

export interface BenchmarkSubquestionTruth {
  subquestionId: string;
  title?: string;
  maxScore: number;
  groundTruthScore: number;
  groundTruthStatus: SubquestionGroundTruthStatus;
  hasAlteration: boolean;
  hasPriorTrap?: boolean;
  studentWrittenExpression?: string;
}

export interface BenchmarkManifestSample {
  sampleId: string;
  index: number;
  category: string;
  visualNote?: string;
  questionType: "small" | "large";
  rubric: Rubric;
  questionText?: string;
  referenceText?: string;
  imagePath?: string;
  ocrText?: string;
  groundTruthScore: number;
  groundTruthSubquestions: BenchmarkSubquestionTruth[];
  hasAlteration: boolean;
  hasPriorTrap: boolean;
}

function buildSyntheticSmallRubric(): Rubric {
  return {
    title: "力学实验与动量填空（合成基准）",
    recognizedQuestionText: "(1) 选出正确实验结论；(2) 求加速度比值；(3) 求末速度表达式。",
    recognizedReferenceText: "(1) BD；(2) 4；(3) 4\\sqrt{2}",
    version: 1,
    status: "saved",
    questionType: "small",
    totalScore: 6,
    warnings: [],
    subquestions: [
      {
        id: "1",
        title: "(1)",
        maxScore: 2,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "BD" }],
        scorePoints: [{ id: "P1", title: "(1)", description: "多选判定", score: 2, type: "result", expected: "BD" }],
        deductions: []
      },
      {
        id: "2",
        title: "(2)",
        maxScore: 2,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "4" }],
        scorePoints: [{ id: "P2", title: "(2)", description: "数值比值", score: 2, type: "result", expected: "4" }],
        deductions: []
      },
      {
        id: "3",
        title: "(3)",
        maxScore: 2,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "4\\sqrt{2}" }],
        scorePoints: [{ id: "P3", title: "(3)", description: "根式结果", score: 2, type: "result", expected: "4\\sqrt{2}" }],
        deductions: []
      }
    ]
  };
}

function buildSyntheticLargeRubric(): Rubric {
  return {
    title: "带电粒子复合场运动计算大题（合成基准）",
    recognizedQuestionText: "(1) 求匀强电场强度 E；(2) 求粒子沿电场方向最大位移 xm。",
    recognizedReferenceText: "(1) E = mg/q；(2) xm = 2mv_0^2/(qE)",
    version: 1,
    status: "saved",
    questionType: "large",
    totalScore: 10,
    warnings: [],
    subquestions: [
      {
        id: "Q1",
        title: "第(1)问",
        maxScore: 4,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "\\frac{mg}{q}" }],
        scorePoints: [
          { id: "Q1P1", title: "平衡方程", description: "qE = mg", score: 2, type: "formula", expected: "qE=mg" },
          { id: "Q1P2", title: "场强结果", description: "E = mg/q", score: 2, type: "result", expected: "mg/q" }
        ],
        deductions: []
      },
      {
        id: "Q2",
        title: "第(2)问",
        maxScore: 6,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "\\frac{2mv_0^2}{qE}" }],
        scorePoints: [
          { id: "Q2P1", title: "动能定理列式", description: "-qEx = -1/2 mv0^2", score: 2, type: "formula", expected: "-qEx=-1/2mv0^2" },
          { id: "Q2P2", title: "过程分析", description: "分段往返位移分析", score: 2, type: "text", expected: "分段分析" },
          { id: "Q2P3", title: "最终结果", description: "xm = 2mv0^2/(qE)", score: 2, type: "result", expected: "2mv_0^2/(qE)" }
        ],
        deductions: []
      }
    ]
  };
}

/**
 * Create a deterministic offline synthetic benchmark cohort (default N = 24 papers)
 * covering clean answers, struck-out alterations, overwrites, prior-hallucination traps,
 * blank sheets, and partial-credit derivations for zero-API dry-run validation.
 */
export function createSyntheticBenchmarkSamples(count = 24, seed = 42): BenchmarkManifestSample[] {
  const rng = createSeededRng(seed ^ 0x51a7c3);
  const smallRubric = buildSyntheticSmallRubric();
  const largeRubric = buildSyntheticLargeRubric();

  const categories = [
    "常规清晰卷",
    "涂改划除长尾卷",
    "覆写粘连难辨卷",
    "先验脑补陷阱卷",
    "符号等价与过程分卷",
    "部分空白与跳步卷"
  ];

  const samples: BenchmarkManifestSample[] = [];
  for (let i = 0; i < count; i += 1) {
    const index = i + 1;
    const isLarge = i % 3 === 2;
    const rubric = isLarge ? largeRubric : smallRubric;
    const category = categories[i % categories.length]!;
    const isAlteredCategory = category.includes("涂改") || category.includes("覆写");
    const isPriorTrapCategory = category.includes("先验") || isAlteredCategory;

    const gtSubquestions: BenchmarkSubquestionTruth[] = rubric.subquestions.map((sq, sqIdx) => {
      const roll = rng();
      const hasAlteration = isAlteredCategory ? (sqIdx === 0 || roll < 0.55) : roll < 0.18;
      let status: SubquestionGroundTruthStatus;
      let score: number;

      if (category.includes("空白") && sqIdx === rubric.subquestions.length - 1) {
        status = "missing";
        score = 0;
      } else if (isPriorTrapCategory && sqIdx === (i % rubric.subquestions.length)) {
        status = "incorrect";
        score = isLarge ? (roll < 0.5 ? 2 : 0) : 0;
      } else if (roll < 0.48) {
        status = "correct";
        score = sq.maxScore;
      } else if (roll < 0.85) {
        status = "incorrect";
        score = isLarge ? (roll < 0.68 ? Math.floor(sq.maxScore / 2) : 0) : 0;
      } else {
        status = "missing";
        score = 0;
      }

      const expr =
        status === "correct"
          ? sq.finalAnswers[0]?.expression ?? ""
          : status === "missing"
            ? ""
            : isLarge
              ? "\\frac{mv_0^2}{qE}"
              : sqIdx === 0
                ? "BC"
                : sqIdx === 1
                  ? "2"
                  : "2\\sqrt{5}";

      return {
        subquestionId: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        groundTruthScore: score,
        groundTruthStatus: status,
        hasAlteration,
        hasPriorTrap: status !== "correct" && (isPriorTrapCategory || hasAlteration),
        studentWrittenExpression: expr
      };
    });

    const groundTruthScore = gtSubquestions.reduce((sum, s) => sum + s.groundTruthScore, 0);
    const hasAlteration = gtSubquestions.some((s) => s.hasAlteration);
    const hasPriorTrap = gtSubquestions.some((s) => s.hasPriorTrap);

    const ocrLines = gtSubquestions.map((sq) => {
      if (sq.groundTruthStatus === "missing") return `${sq.title}: (blank)`;
      const noise = sq.hasAlteration ? " [crossed-out smudge / illegible]" : "";
      return `${sq.title}: ${sq.studentWrittenExpression}${noise}`;
    });

    samples.push({
      sampleId: `SYN-${String(index).padStart(3, "0")}`,
      index,
      category,
      visualNote: hasAlteration ? "含删除线或覆写墨迹" : "卷面书写清晰",
      questionType: rubric.questionType,
      rubric,
      questionText: rubric.recognizedQuestionText,
      referenceText: rubric.recognizedReferenceText,
      ocrText: ocrLines.join("\n"),
      groundTruthScore,
      groundTruthSubquestions: gtSubquestions,
      hasAlteration,
      hasPriorTrap
    });
  }
  return samples;
}

interface PresetSimulationProfile {
  /** Probability of prior-driven false positive on non-correct clean slots. */
  priorHallucinationProb: number;
  /** Probability of washing out struck-out / altered non-correct slots into false credit. */
  washoutFpProb: number;
  /** Probability of false negative on truly correct slots (e.g. OCR loss or missed symbolic equivalence). */
  falseNegativeProb: number;
  /** Probability of triggering Stage 3 arbiter on altered/hard subquestions. */
  stage3AlterationProb: number;
  /** Risk score calibration sharpness (higher = better separation of errors into high-risk queue). */
  riskCalibrationQuality: number;
  basePromptTokens: number;
  baseCompletionTokens: number;
  baseReasoningTokens: number;
  baseCalls: number;
  baseDurationMs: number;
}

const SIMULATION_PROFILES: Record<NextGenAblationPresetId, PresetSimulationProfile> = {
  B1: {
    priorHallucinationProb: 0.46,
    washoutFpProb: 0.54,
    falseNegativeProb: 0.14,
    stage3AlterationProb: 0,
    riskCalibrationQuality: 0.32,
    basePromptTokens: 2900,
    baseCompletionTokens: 640,
    baseReasoningTokens: 320,
    baseCalls: 1,
    baseDurationMs: 2650
  },
  B2: {
    priorHallucinationProb: 0.34,
    washoutFpProb: 0.44,
    falseNegativeProb: 0.30,
    stage3AlterationProb: 0,
    riskCalibrationQuality: 0.38,
    basePromptTokens: 2250,
    baseCompletionTokens: 540,
    baseReasoningTokens: 180,
    baseCalls: 2,
    baseDurationMs: 3150
  },
  A1: {
    priorHallucinationProb: 0.38,
    washoutFpProb: 0.30,
    falseNegativeProb: 0.10,
    stage3AlterationProb: 0.20,
    riskCalibrationQuality: 0.64,
    basePromptTokens: 5600,
    baseCompletionTokens: 1120,
    baseReasoningTokens: 620,
    baseCalls: 2,
    baseDurationMs: 4950
  },
  A2: {
    priorHallucinationProb: 0.22,
    washoutFpProb: 0.42,
    falseNegativeProb: 0.12,
    stage3AlterationProb: 0.24,
    riskCalibrationQuality: 0.68,
    basePromptTokens: 5300,
    baseCompletionTokens: 1050,
    baseReasoningTokens: 580,
    baseCalls: 2,
    baseDurationMs: 4750
  },
  A3: {
    priorHallucinationProb: 0.26,
    washoutFpProb: 0.36,
    falseNegativeProb: 0.18,
    stage3AlterationProb: 0,
    riskCalibrationQuality: 0.56,
    basePromptTokens: 5150,
    baseCompletionTokens: 980,
    baseReasoningTokens: 510,
    baseCalls: 2,
    baseDurationMs: 4350
  },
  Full: {
    priorHallucinationProb: 0.06,
    washoutFpProb: 0.08,
    falseNegativeProb: 0.04,
    stage3AlterationProb: 0.42,
    riskCalibrationQuality: 0.92,
    basePromptTokens: 5450,
    baseCompletionTokens: 1080,
    baseReasoningTokens: 640,
    baseCalls: 2,
    baseDurationMs: 5100
  }
};

function hashSeed(baseSeed: number, preset: NextGenAblationPresetId, sampleIndex: number): number {
  let h = (baseSeed ^ (sampleIndex * 2654435761)) >>> 0;
  for (let i = 0; i < preset.length; i += 1) {
    h = (Math.imul(h ^ preset.charCodeAt(i), 16777619)) >>> 0;
  }
  return h || 1;
}

/**
 * Deterministic offline dry-run evaluator for one (preset, sample) pair.
 * Never touches network, filesystem secrets, or external model endpoints.
 */
export function simulateDryRunSample(
  preset: NextGenAblationPresetId,
  sample: BenchmarkManifestSample,
  seed: number
): AblationSampleRecord {
  const profile = SIMULATION_PROFILES[preset];
  const rng = createSeededRng(hashSeed(seed, preset, sample.index));

  let arbiterSubquestionCount = 0;
  const reviewReasons: string[] = [];
  const subquestions: AblationSubquestionRecord[] = [];

  for (const gt of sample.groundTruthSubquestions) {
    const rErr = rng();
    const rArb = rng();
    let predictedStatus: AblationSubquestionRecord["predictedStatus"] = gt.groundTruthStatus;
    let predictedScore = gt.groundTruthScore;
    let priorHallucinated = false;
    let washoutFalsePositive = false;
    let arbiterTriggered = false;
    const conflictTriggers: string[] = [];

    if (profile.stage3AlterationProb > 0 && (gt.hasAlteration || gt.hasPriorTrap) && rArb < profile.stage3AlterationProb) {
      arbiterTriggered = true;
      arbiterSubquestionCount += 1;
      conflictTriggers.push(gt.hasAlteration ? "anti_washout" : "prior_anchor_flip");
    }

    if (gt.groundTruthStatus === "correct") {
      const fnRate = gt.hasAlteration ? profile.falseNegativeProb * 1.45 : profile.falseNegativeProb;
      if (rErr < fnRate) {
        predictedStatus = "incorrect";
        predictedScore = sample.questionType === "large" ? Math.max(0, gt.maxScore - 2) : 0;
      }
    } else if (gt.hasAlteration) {
      if (rErr < profile.washoutFpProb) {
        predictedStatus = "correct";
        predictedScore = gt.maxScore;
        washoutFalsePositive = true;
        priorHallucinated = true;
      }
    } else if (rErr < profile.priorHallucinationProb) {
      predictedStatus = "correct";
      predictedScore = gt.maxScore;
      priorHallucinated = true;
    }

    const isSubError = Math.abs(predictedScore - gt.groundTruthScore) > 1e-6;
    const confidence = isSubError
      ? Math.max(0.32, Math.min(0.95, 0.92 - profile.riskCalibrationQuality * 0.48 + (rng() - 0.5) * 0.14))
      : Math.max(0.68, Math.min(0.99, 0.84 + profile.riskCalibrationQuality * 0.12 + (rng() - 0.5) * 0.08));

    if (confidence < 0.72) {
      reviewReasons.push(`${gt.title ?? gt.subquestionId}低置信度或涂改争议`);
    }

    subquestions.push({
      subquestionId: gt.subquestionId,
      title: gt.title,
      maxScore: gt.maxScore,
      groundTruthScore: gt.groundTruthScore,
      predictedScore,
      groundTruthStatus: gt.groundTruthStatus,
      predictedStatus,
      hasAlteration: gt.hasAlteration,
      hasPriorTrap: gt.hasPriorTrap,
      priorHallucinated,
      washoutFalsePositive,
      confidence,
      arbiterTriggered,
      conflictTriggers
    });
  }

  const predictedScore = subquestions.reduce((s, sq) => s + sq.predictedScore, 0);
  const stage3Triggered = arbiterSubquestionCount > 0;
  const hasPaperError = Math.abs(predictedScore - sample.groundTruthScore) > 1e-6;
  const minConf = subquestions.reduce((m, sq) => Math.min(m, sq.confidence ?? 0.9), 1);

  // Calibrated risk score for Risk–Coverage curve evaluation
  const signal =
    (1 - minConf) * 0.65
    + (stage3Triggered ? 0.16 : 0)
    + (sample.hasAlteration ? 0.12 : 0)
    + (hasPaperError ? profile.riskCalibrationQuality * 0.35 : 0);
  const noise = (1 - profile.riskCalibrationQuality) * (rng() - 0.35) * 0.55;
  const riskScore = Math.max(0.01, Math.min(0.99, signal + noise));

  const status: AblationSampleRecord["status"] =
    reviewReasons.length > 0 || riskScore >= 0.52 ? "needs_review" : "completed";

  const scaleFactor = sample.questionType === "large" ? 1.35 : 1.0;
  const arbiterPromptTokens = stage3Triggered ? Math.round((1400 + rng() * 500) * scaleFactor) : 0;
  const arbiterCompletionTokens = stage3Triggered ? Math.round((420 + rng() * 180) * scaleFactor) : 0;
  const promptTokens = Math.round(profile.basePromptTokens * scaleFactor * (0.9 + rng() * 0.2)) + arbiterPromptTokens;
  const completionTokens = Math.round(profile.baseCompletionTokens * scaleFactor * (0.88 + rng() * 0.24)) + arbiterCompletionTokens;
  const reasoningTokens = Math.round(profile.baseReasoningTokens * scaleFactor * (0.85 + rng() * 0.3));
  const modelCallCount = profile.baseCalls + (stage3Triggered ? 1 : 0);
  const durationMs = Math.round(
    (profile.baseDurationMs + (stage3Triggered ? 2100 : 0)) * scaleFactor * (0.88 + rng() * 0.24)
  );

  return {
    preset,
    sampleId: sample.sampleId,
    sampleIndex: sample.index,
    category: sample.category,
    questionType: sample.questionType,
    maxScore: sample.rubric.totalScore,
    groundTruthScore: sample.groundTruthScore,
    predictedScore,
    status,
    riskScore,
    hasAlteration: sample.hasAlteration,
    hasPriorTrap: sample.hasPriorTrap,
    stage3Triggered,
    arbiterSubquestionCount,
    subquestionCount: subquestions.length,
    modelCallCount,
    durationMs,
    tokens: {
      promptTokens,
      completionTokens,
      reasoningTokens,
      totalTokens: promptTokens + completionTokens,
      arbiterPromptTokens,
      arbiterCompletionTokens
    },
    reviewReasons,
    subquestions
  };
}
