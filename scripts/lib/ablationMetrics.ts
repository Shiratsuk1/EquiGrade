import type { NextGenAblationPresetId, TokenPricingConfig } from "./ablationPresets.js";
import { ABLATION_PRESET_ORDER, DEFAULT_TOKEN_PRICING } from "./ablationPresets.js";

export type SubquestionGroundTruthStatus = "correct" | "incorrect" | "missing";

export interface AblationSubquestionRecord {
  subquestionId: string;
  title?: string;
  maxScore: number;
  groundTruthScore: number;
  predictedScore: number;
  groundTruthStatus: SubquestionGroundTruthStatus;
  predictedStatus: "correct" | "incorrect" | "missing" | "uncertain";
  /** True when the student's ink contains strike-out, overwrite, or heavy alteration in this slot. */
  hasAlteration: boolean;
  /** True when this slot is specifically susceptible to reference-answer prior hallucination (e.g. non-correct answer). */
  hasPriorTrap?: boolean;
  /** Optional explicit flag when Stage 1/2 transcription hallucinated toward the reference answer. */
  priorHallucinated?: boolean;
  /** Optional explicit flag when struck-out / discarded ink was washed out into credit. */
  washoutFalsePositive?: boolean;
  confidence?: number;
  arbiterTriggered?: boolean;
  conflictTriggers?: string[];
}

export interface AblationTokenUsage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedPromptTokens?: number;
  totalTokens: number;
  arbiterPromptTokens?: number;
  arbiterCompletionTokens?: number;
}

export interface AblationSampleRecord {
  preset: NextGenAblationPresetId;
  sampleId: string;
  sampleIndex: number;
  category?: string;
  questionType?: "small" | "large";
  maxScore: number;
  groundTruthScore: number;
  predictedScore: number;
  status: "completed" | "needs_review" | "failed";
  /** Deterministic score in [0, 1] where higher means higher review priority. */
  riskScore: number;
  hasAlteration?: boolean;
  hasPriorTrap?: boolean;
  stage3Triggered: boolean;
  arbiterSubquestionCount: number;
  subquestionCount: number;
  modelCallCount: number;
  durationMs: number;
  tokens: AblationTokenUsage;
  reviewReasons: string[];
  subquestions: AblationSubquestionRecord[];
}

export interface BootstrapInterval {
  estimate: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  iterations: number;
  seed: number;
  confidenceLevel: number;
}

export interface WilcoxonSignedRankResult {
  /** Number of non-zero paired differences. */
  nNonZero: number;
  /** Total paired observations. */
  nTotal: number;
  /** W+ sum of ranks for positive differences (sampleA > sampleB). */
  wPositive: number;
  /** W- sum of ranks for negative differences (sampleA < sampleB). */
  wNegative: number;
  /** min(W+, W-). */
  statisticW: number;
  /** Normal approximation z-score (with continuity and tie correction); 0 when degenerate. */
  zScore: number;
  /** Two-tailed p-value in [0, 1]. */
  pValue: number;
  /** Whether exact distribution DP or tie-corrected normal approximation was used. */
  method: "exact_dp" | "normal_approx" | "degenerate";
  /** Academic significance marker: "***", "**", "*", or "ns". */
  stars: "***" | "**" | "*" | "ns";
}

export type AcademicSignificanceGrade =
  | "negligible"   // < 3.0%: 微小差异 / 基本相当
  | "minor"        // 3.0% ~ 9.9%: 小幅领先 / 轻微优势 (或小幅落后)
  | "moderate"     // 10.0% ~ 24.9%: 明显提升 / 较显著差异 (或明显落后)
  | "substantial"; // >= 25.0%: 大幅提升 / 显著跨档 (或大幅落后)

export interface AcademicComparisonResult {
  baselineValue: number | null;
  targetValue: number | null;
  /** targetValue - baselineValue */
  absoluteDelta: number | null;
  /** Signed relative change (%) vs |baselineValue|; positive = improvement along `direction`. */
  relativeImprovementPct: number | null;
  /** Raw signed relative change (%) = (target - baseline) / |baseline| * 100. */
  rawRelativeChangePct: number | null;
  grade: AcademicSignificanceGrade | "unavailable";
  zhLabel: string;
  enLabel: string;
}

export interface RiskCoveragePoint {
  reviewRate: number;
  coverage: number;
  reviewedCount: number;
  autoCount: number;
  /** Error rate among the automatically graded subset (|pred - gt| > tolerance). */
  selectiveErrorRate: number;
  /** MAE among the automatically graded subset. */
  selectiveMae: number;
  /** Effective error rate across the full batch assuming reviewed high-risk samples are corrected to 0 error. */
  residualErrorRate: number;
  /** Effective MAE across the full batch assuming reviewed high-risk samples are corrected to 0 error. */
  residualMae: number;
  /** Relative reduction (%) in full-batch residual error rate compared to 0% review. */
  errorReductionPct: number;
}

export interface RiskCoverageCurveResult {
  preset: NextGenAblationPresetId;
  sampleCount: number;
  baseErrorRate: number;
  baseMae: number;
  /** Area under the selective risk–coverage curve integrated over review rates [0, maxReviewRate] via trapezoidal rule. */
  aurc: number;
  points: RiskCoveragePoint[];
}

export interface PresetMetricsSummary {
  preset: NextGenAblationPresetId;
  sampleCount: number;
  qwk: BootstrapInterval;
  mae: BootstrapInterval;
  normalizedMaePct: BootstrapInterval;
  pearsonR: BootstrapInterval;
  pdePct: BootstrapInterval;
  pdeGranularity: "subquestion" | "sample" | "none";
  washoutFprPct: BootstrapInterval;
  washoutDenominator: number;
  stage3TriggerRatePct: number;
  subquestionStage3TriggerRatePct: number;
  needsReviewRatePct: number;
  avgModelCalls: number;
  avgDurationMs: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  avgReasoningTokens: number;
  avgCachedPromptTokens: number;
  cacheHitRatePct: number;
  avgTotalTokens: number;
  estimatedCostPerPaper: number;
  currency: "CNY" | "USD";
  riskCoverage: RiskCoverageCurveResult;
}

export interface PairwiseAblationComparison {
  baselinePreset: NextGenAblationPresetId;
  targetPreset: NextGenAblationPresetId;
  pairedSampleCount: number;
  qwk: AcademicComparisonResult & { pairedDeltaCi: BootstrapInterval };
  mae: AcademicComparisonResult & { pairedDeltaCi: BootstrapInterval };
  pearsonR: AcademicComparisonResult & { pairedDeltaCi: BootstrapInterval };
  pdePct: AcademicComparisonResult & { pairedDeltaCi: BootstrapInterval };
  washoutFprPct: AcademicComparisonResult & { pairedDeltaCi: BootstrapInterval };
  /** Two-tailed Wilcoxon signed-rank test on per-sample absolute error (|err_baseline| vs |err_target|). */
  absErrorWilcoxon: WilcoxonSignedRankResult;
}

export interface AblationSuiteEvaluation {
  generatedAt: string;
  temperature: number;
  seed: number;
  bootstrapIterations: number;
  confidenceLevel: number;
  pricing: TokenPricingConfig;
  referencePreset: NextGenAblationPresetId;
  presets: PresetMetricsSummary[];
  pairwiseComparisons: PairwiseAblationComparison[];
}

export const DEFAULT_RISK_COVERAGE_REVIEW_RATES: readonly number[] = [
  0, 0.05, 0.1, 0.15, 0.2, 0.3
] as const;

/**
 * Deterministic Mulberry32 PRNG for reproducible Bootstrap resampling and dry-run fixtures.
 */
export function createSeededRng(seed: number): () => number {
  let state = (Math.trunc(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundTo(value: number, digits = 6): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Compute Cohen's Quadratic Weighted Kappa (QWK).
 *
 * - When all items share the same `maxScore`, scores are discretized onto `[0, maxScore * scale]`
 *   where `scale = 2` if half-point increments are present (quadratic weights are strictly invariant
 *   under uniform linear scaling).
 * - When items have heterogeneous `maxScore` values (e.g. mixed 6-point small & 20-point large items),
 *   scores are normalized onto an integer `0..100` percentage scale so QWK remains well-defined.
 */
export function computeQwk(
  groundTruth: readonly number[],
  predicted: readonly number[],
  options: { maxScore?: number; maxScores?: readonly number[]; bins?: number } = {}
): number {
  const n = groundTruth.length;
  if (n === 0 || predicted.length !== n) {
    throw new Error(`computeQwk 需要等长非空数组，收到 groundTruth=${n}, predicted=${predicted.length}`);
  }

  let discreteGt: number[];
  let discretePred: number[];
  let numClasses: number;

  const hasPerSampleMax = Array.isArray(options.maxScores) && options.maxScores.length === n;
  const uniqueMaxScores = hasPerSampleMax
    ? new Set(options.maxScores!.map((m) => roundTo(m, 4)))
    : null;

  if (uniqueMaxScores && uniqueMaxScores.size > 1) {
    const bins = options.bins ?? 100;
    numClasses = bins + 1;
    discreteGt = groundTruth.map((val, i) => {
      const m = options.maxScores![i]!;
      const ratio = m > 0 ? Math.max(0, Math.min(1, val / m)) : 0;
      return Math.round(ratio * bins);
    });
    discretePred = predicted.map((val, i) => {
      const m = options.maxScores![i]!;
      const ratio = m > 0 ? Math.max(0, Math.min(1, val / m)) : 0;
      return Math.round(ratio * bins);
    });
  } else {
    const inferredMax =
      options.maxScore
      ?? (hasPerSampleMax ? options.maxScores![0]! : undefined)
      ?? Math.max(...groundTruth, ...predicted, 1);
    const hasHalfPoints =
      groundTruth.some((v) => Math.abs(v - Math.round(v)) > 1e-6)
      || predicted.some((v) => Math.abs(v - Math.round(v)) > 1e-6);
    const scale = hasHalfPoints ? 2 : 1;
    const maxBin = Math.max(1, Math.round(inferredMax * scale));
    numClasses = maxBin + 1;
    discreteGt = groundTruth.map((v) => Math.max(0, Math.min(maxBin, Math.round(v * scale))));
    discretePred = predicted.map((v) => Math.max(0, Math.min(maxBin, Math.round(v * scale))));
  }

  const histGt = new Array<number>(numClasses).fill(0);
  const histPred = new Array<number>(numClasses).fill(0);
  const denomSpan = (numClasses - 1) * (numClasses - 1);

  let observedWeighted = 0;
  for (let i = 0; i < n; i += 1) {
    const a = discreteGt[i]!;
    const b = discretePred[i]!;
    histGt[a] += 1;
    histPred[b] += 1;
    const diff = a - b;
    observedWeighted += (diff * diff) / denomSpan;
  }
  const observedMean = observedWeighted / n;

  let expectedMean = 0;
  for (let i = 0; i < numClasses; i += 1) {
    if (histGt[i] === 0) continue;
    const pGt = histGt[i]! / n;
    for (let j = 0; j < numClasses; j += 1) {
      if (histPred[j] === 0) continue;
      const pPred = histPred[j]! / n;
      const diff = i - j;
      expectedMean += pGt * pPred * ((diff * diff) / denomSpan);
    }
  }

  if (expectedMean <= 1e-12) {
    return observedMean <= 1e-12 ? 1 : 0;
  }
  const kappa = 1 - observedMean / expectedMean;
  return Math.max(-1, Math.min(1, kappa));
}

export function computeMae(groundTruth: readonly number[], predicted: readonly number[]): number {
  const n = groundTruth.length;
  if (n === 0 || predicted.length !== n) {
    throw new Error(`computeMae 需要等长非空数组，收到 groundTruth=${n}, predicted=${predicted.length}`);
  }
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += Math.abs(predicted[i]! - groundTruth[i]!);
  }
  return sum / n;
}

export function computeNormalizedMaePct(records: readonly AblationSampleRecord[]): number {
  if (records.length === 0) return 0;
  let sum = 0;
  for (const r of records) {
    const denom = r.maxScore > 0 ? r.maxScore : 1;
    sum += (Math.abs(r.predictedScore - r.groundTruthScore) / denom) * 100;
  }
  return sum / records.length;
}

export function computePearsonR(x: readonly number[], y: readonly number[]): number | null {
  const n = x.length;
  if (n < 2 || y.length !== n) return null;

  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < n; i += 1) {
    meanX += x[i]!;
    meanY += y[i]!;
  }
  meanX /= n;
  meanY /= n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = x[i]! - meanX;
    const dy = y[i]! - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX <= 1e-12 || varY <= 1e-12) {
    const exactMatch = x.every((val, i) => Math.abs(val - y[i]!) <= 1e-9);
    return exactMatch ? 1 : 0;
  }
  const r = cov / Math.sqrt(varX * varY);
  return Math.max(-1, Math.min(1, r));
}

/**
 * Compute PDE% (Prior-Driven Error rate, 0~100%).
 *
 * Uses subquestion-level ground truth when available:
 *   denominator = subquestions whose ground truth is NOT correct (`incorrect` or `missing`)
 *                 or explicitly tagged `hasPriorTrap === true` while not correct;
 *   numerator   = those subquestions falsely judged `correct` or explicitly flagged `priorHallucinated`.
 * Falls back to sample-level over-scoring rate on non-full-credit samples when subquestion records are absent.
 */
export function computePdeRate(records: readonly AblationSampleRecord[]): {
  ratePct: number | null;
  numerator: number;
  denominator: number;
  granularity: "subquestion" | "sample" | "none";
} {
  const subquestions = records.flatMap((r) => r.subquestions);
  if (subquestions.length > 0) {
    let numerator = 0;
    let denominator = 0;
    for (const sq of subquestions) {
      const isNonCorrectGt = sq.groundTruthStatus !== "correct" || sq.groundTruthScore < sq.maxScore - 1e-6;
      if (!isNonCorrectGt) continue;
      denominator += 1;
      const isPriorHallucination =
        sq.priorHallucinated === true
        || sq.predictedStatus === "correct"
        || sq.predictedScore >= sq.maxScore - 1e-6;
      if (isPriorHallucination) {
        numerator += 1;
      }
    }
    return {
      ratePct: denominator > 0 ? (numerator / denominator) * 100 : null,
      numerator,
      denominator,
      granularity: denominator > 0 ? "subquestion" : "none"
    };
  }

  let numerator = 0;
  let denominator = 0;
  for (const r of records) {
    if (r.groundTruthScore < r.maxScore - 1e-6) {
      denominator += 1;
      if (r.predictedScore > r.groundTruthScore + 1e-6) {
        numerator += 1;
      }
    }
  }
  return {
    ratePct: denominator > 0 ? (numerator / denominator) * 100 : null,
    numerator,
    denominator,
    granularity: denominator > 0 ? "sample" : "none"
  };
}

/**
 * Compute Washout FPR% (Alteration Washout False Positive Rate, 0~100%).
 *
 * Measures how often struck-out / overwritten / altered slots whose true status is non-correct
 * are falsely washed out into credit. Returns `null` if no altered non-correct slots exist.
 */
export function computeWashoutFpr(records: readonly AblationSampleRecord[]): {
  ratePct: number | null;
  numerator: number;
  denominator: number;
} {
  const subquestions = records.flatMap((r) => r.subquestions);
  if (subquestions.length > 0) {
    let numerator = 0;
    let denominator = 0;
    for (const sq of subquestions) {
      if (!sq.hasAlteration) continue;
      const isNonCorrectGt = sq.groundTruthStatus !== "correct" || sq.groundTruthScore < sq.maxScore - 1e-6;
      if (!isNonCorrectGt) continue;
      denominator += 1;
      const isWashoutFp =
        sq.washoutFalsePositive === true
        || sq.predictedStatus === "correct"
        || sq.predictedScore > sq.groundTruthScore + 1e-6;
      if (isWashoutFp) {
        numerator += 1;
      }
    }
    return {
      ratePct: denominator > 0 ? (numerator / denominator) * 100 : null,
      numerator,
      denominator
    };
  }

  let numerator = 0;
  let denominator = 0;
  for (const r of records) {
    if (!r.hasAlteration) continue;
    if (r.groundTruthScore < r.maxScore - 1e-6) {
      denominator += 1;
      if (r.predictedScore > r.groundTruthScore + 1e-6) {
        numerator += 1;
      }
    }
  }
  return {
    ratePct: denominator > 0 ? (numerator / denominator) * 100 : null,
    numerator,
    denominator
  };
}

export function estimateSampleCost(
  tokens: AblationTokenUsage,
  pricing: TokenPricingConfig = DEFAULT_TOKEN_PRICING
): number {
  const arbiterPrompt = Math.max(0, Math.min(tokens.promptTokens, tokens.arbiterPromptTokens ?? 0));
  const arbiterCompletion = Math.max(0, Math.min(tokens.completionTokens, tokens.arbiterCompletionTokens ?? 0));
  const basePrompt = Math.max(0, tokens.promptTokens - arbiterPrompt);
  const baseCompletion = Math.max(0, tokens.completionTokens - arbiterCompletion);

  const arbiterInRate = pricing.arbiterInputPricePerMillion ?? pricing.inputPricePerMillion;
  const arbiterOutRate = pricing.arbiterOutputPricePerMillion ?? pricing.outputPricePerMillion;

  return (
    (basePrompt / 1_000_000) * pricing.inputPricePerMillion
    + (baseCompletion / 1_000_000) * pricing.outputPricePerMillion
    + (arbiterPrompt / 1_000_000) * arbiterInRate
    + (arbiterCompletion / 1_000_000) * arbiterOutRate
  );
}

function quantile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return NaN;
  if (sortedValues.length === 1) return sortedValues[0]!;
  const pos = (sortedValues.length - 1) * Math.max(0, Math.min(1, p));
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  if (lower === upper) return sortedValues[lower]!;
  const weight = pos - lower;
  return sortedValues[lower]! * (1 - weight) + sortedValues[upper]! * weight;
}

/**
 * Deterministic percentile Bootstrap confidence interval (default B = 1,000, 95% CI).
 */
export function bootstrapMetricCi<T>(
  items: readonly T[],
  metricFn: (sample: readonly T[]) => number | null,
  options: { iterations?: number; seed?: number; confidenceLevel?: number } = {}
): BootstrapInterval {
  const iterations = options.iterations ?? 1000;
  const seed = options.seed ?? 42;
  const confidenceLevel = options.confidenceLevel ?? 0.95;

  const estimate = items.length > 0 ? metricFn(items) : null;
  if (items.length === 0 || estimate === null || !Number.isFinite(estimate)) {
    return {
      estimate: estimate !== null && Number.isFinite(estimate) ? estimate : null,
      ciLow: null,
      ciHigh: null,
      iterations,
      seed,
      confidenceLevel
    };
  }

  const rng = createSeededRng(seed);
  const bootValues: number[] = [];
  const n = items.length;

  for (let b = 0; b < iterations; b += 1) {
    const resample: T[] = new Array(n);
    for (let i = 0; i < n; i += 1) {
      resample[i] = items[Math.floor(rng() * n)]!;
    }
    const val = metricFn(resample);
    if (val !== null && Number.isFinite(val)) {
      bootValues.push(val);
    }
  }

  if (bootValues.length === 0) {
    return { estimate, ciLow: estimate, ciHigh: estimate, iterations, seed, confidenceLevel };
  }

  bootValues.sort((a, b) => a - b);
  const alpha = 1 - confidenceLevel;
  return {
    estimate,
    ciLow: quantile(bootValues, alpha / 2),
    ciHigh: quantile(bootValues, 1 - alpha / 2),
    iterations,
    seed,
    confidenceLevel
  };
}

/**
 * Deterministic paired Bootstrap confidence interval for `metricFn(target) - metricFn(baseline)`.
 */
export function bootstrapPairedDiffCi<T>(
  baselineItems: readonly T[],
  targetItems: readonly T[],
  metricFn: (sample: readonly T[]) => number | null,
  options: { iterations?: number; seed?: number; confidenceLevel?: number } = {}
): BootstrapInterval {
  const n = baselineItems.length;
  if (n === 0 || targetItems.length !== n) {
    return {
      estimate: null,
      ciLow: null,
      ciHigh: null,
      iterations: options.iterations ?? 1000,
      seed: options.seed ?? 42,
      confidenceLevel: options.confidenceLevel ?? 0.95
    };
  }
  const pairedIndices = Array.from({ length: n }, (_, i) => i);
  return bootstrapMetricCi(
    pairedIndices,
    (indices) => {
      const baseSub = indices.map((idx) => baselineItems[idx]!);
      const targetSub = indices.map((idx) => targetItems[idx]!);
      const baseVal = metricFn(baseSub);
      const targetVal = metricFn(targetSub);
      if (baseVal === null || targetVal === null) return null;
      return targetVal - baseVal;
    },
    options
  );
}

/**
 * Abramowitz & Stegun 7.1.26 erf approximation (max error < 1.5e-7) for normal two-tailed p-value.
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1
    - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t)
      * Math.exp(-ax * ax);
  return sign * y;
}

function normalTwoTailedPValue(z: number): number {
  const absZ = Math.abs(z);
  const cdf = 0.5 * (1 + erf(absZ / Math.SQRT2));
  return Math.max(0, Math.min(1, 2 * (1 - cdf)));
}

function formatPStars(pValue: number): "***" | "**" | "*" | "ns" {
  if (pValue < 0.001) return "***";
  if (pValue < 0.01) return "**";
  if (pValue < 0.05) return "*";
  return "ns";
}

/**
 * Exact two-tailed Wilcoxon signed-rank p-value via dynamic programming for n <= 25 with no ties.
 * Ranks are 1..n, total sum = n*(n+1)/2.
 */
function exactWilcoxonTwoTailedP(n: number, wMin: number): number {
  const maxSum = (n * (n + 1)) / 2;
  const target = Math.floor(wMin + 1e-9);
  const dp = new Float64Array(maxSum + 1);
  dp[0] = 1;
  let runningMax = 0;
  for (let rank = 1; rank <= n; rank += 1) {
    runningMax += rank;
    for (let s = runningMax; s >= rank; s -= 1) {
      dp[s] += dp[s - rank]!;
    }
  }
  let tailCount = 0;
  for (let s = 0; s <= Math.min(target, maxSum); s += 1) {
    tailCount += dp[s]!;
  }
  const totalOutcomes = 2 ** n;
  return Math.min(1, (2 * tailCount) / totalOutcomes);
}

/**
 * Paired two-tailed Wilcoxon signed-rank test.
 *
 * Tests the null hypothesis that the median paired difference `sampleA[i] - sampleB[i]` is zero.
 * Drops exact zero differences, assigns midranks to ties, uses exact DP when n <= 25 without ties,
 * and falls back to continuity- and tie-corrected normal approximation otherwise.
 */
export function wilcoxonSignedRankTest(
  sampleA: readonly number[],
  sampleB: readonly number[]
): WilcoxonSignedRankResult {
  const nTotal = sampleA.length;
  if (nTotal !== sampleB.length) {
    throw new Error(`wilcoxonSignedRankTest 需要等长数组，收到 ${nTotal} vs ${sampleB.length}`);
  }

  const diffs: Array<{ sign: 1 | -1; abs: number }> = [];
  for (let i = 0; i < nTotal; i += 1) {
    const d = sampleA[i]! - sampleB[i]!;
    if (Math.abs(d) > 1e-12) {
      diffs.push({ sign: d > 0 ? 1 : -1, abs: Math.abs(d) });
    }
  }

  const n = diffs.length;
  if (n === 0) {
    return {
      nNonZero: 0,
      nTotal,
      wPositive: 0,
      wNegative: 0,
      statisticW: 0,
      zScore: 0,
      pValue: 1,
      method: "degenerate",
      stars: "ns"
    };
  }

  diffs.sort((a, b) => a.abs - b.abs);

  let wPositive = 0;
  let wNegative = 0;
  let tieCorrectionSum = 0;
  let hasTies = false;

  let idx = 0;
  while (idx < n) {
    let end = idx + 1;
    while (end < n && Math.abs(diffs[end]!.abs - diffs[idx]!.abs) <= 1e-12) {
      end += 1;
    }
    const tieCount = end - idx;
    if (tieCount > 1) {
      hasTies = true;
      tieCorrectionSum += tieCount * tieCount * tieCount - tieCount;
    }
    const avgRank = (idx + 1 + end) / 2;
    for (let k = idx; k < end; k += 1) {
      if (diffs[k]!.sign > 0) {
        wPositive += avgRank;
      } else {
        wNegative += avgRank;
      }
    }
    idx = end;
  }

  const statisticW = Math.min(wPositive, wNegative);
  const meanW = (n * (n + 1)) / 4;
  const varianceW = (n * (n + 1) * (2 * n + 1)) / 24 - tieCorrectionSum / 48;
  const sigmaW = varianceW > 1e-12 ? Math.sqrt(varianceW) : 0;
  const continuity = Math.abs(statisticW - meanW) > 0.5 ? 0.5 : 0;
  const zScore = sigmaW > 0 ? (statisticW - meanW + (statisticW < meanW ? continuity : -continuity)) / sigmaW : 0;

  let pValue: number;
  let method: WilcoxonSignedRankResult["method"];

  if (!hasTies && n <= 25) {
    pValue = exactWilcoxonTwoTailedP(n, statisticW);
    method = "exact_dp";
  } else if (sigmaW > 0) {
    pValue = normalTwoTailedPValue(zScore);
    method = "normal_approx";
  } else {
    pValue = 1;
    method = "degenerate";
  }

  return {
    nNonZero: n,
    nTotal,
    wPositive,
    wNegative,
    statisticW,
    zScore,
    pValue,
    method,
    stars: formatPStars(pValue)
  };
}

/**
 * Strictly classify relative difference following academic reporting tiers:
 *   - |rel| < 3.0%        -> negligible ("微小差异 / 基本相当")
 *   - 3.0% <= |rel| < 10% -> minor ("小幅领先 / 轻微优势" or "小幅落后")
 *   - 10% <= |rel| < 25%  -> moderate ("明显提升 / 较显著差异" or "明显落后")
 *   - |rel| >= 25.0%      -> substantial ("大幅提升 / 显著跨档" or "大幅落后")
 */
export function classifyAcademicSignificance(
  baselineValue: number | null,
  targetValue: number | null,
  options: { direction: "higher_is_better" | "lower_is_better" }
): AcademicComparisonResult {
  if (
    baselineValue === null
    || targetValue === null
    || !Number.isFinite(baselineValue)
    || !Number.isFinite(targetValue)
  ) {
    return {
      baselineValue,
      targetValue,
      absoluteDelta: null,
      relativeImprovementPct: null,
      rawRelativeChangePct: null,
      grade: "unavailable",
      zhLabel: "数据缺失",
      enLabel: "N/A"
    };
  }

  const absoluteDelta = targetValue - baselineValue;
  const denom = Math.abs(baselineValue);

  let rawRelativeChangePct: number;
  if (denom <= 1e-12) {
    rawRelativeChangePct = Math.abs(absoluteDelta) <= 1e-12 ? 0 : (absoluteDelta > 0 ? 100 : -100);
  } else {
    rawRelativeChangePct = (absoluteDelta / denom) * 100;
  }

  const relativeImprovementPct =
    options.direction === "higher_is_better" ? rawRelativeChangePct : -rawRelativeChangePct;

  const absPct = Math.abs(relativeImprovementPct);
  const improved = relativeImprovementPct >= 0;
  const eps = 1e-9;

  if (absPct + eps < 3.0) {
    return {
      baselineValue,
      targetValue,
      absoluteDelta,
      relativeImprovementPct,
      rawRelativeChangePct,
      grade: "negligible",
      zhLabel: "微小差异 / 基本相当",
      enLabel: "Negligible / Comparable"
    };
  }
  if (absPct + eps < 10.0) {
    return {
      baselineValue,
      targetValue,
      absoluteDelta,
      relativeImprovementPct,
      rawRelativeChangePct,
      grade: "minor",
      zhLabel: improved ? "小幅领先 / 轻微优势" : "小幅落后",
      enLabel: improved ? "Minor Improvement" : "Minor Regression"
    };
  }
  if (absPct + eps < 25.0) {
    return {
      baselineValue,
      targetValue,
      absoluteDelta,
      relativeImprovementPct,
      rawRelativeChangePct,
      grade: "moderate",
      zhLabel: improved ? "明显提升 / 较显著差异" : "明显落后",
      enLabel: improved ? "Moderate Improvement" : "Moderate Regression"
    };
  }
  return {
    baselineValue,
    targetValue,
    absoluteDelta,
    relativeImprovementPct,
    rawRelativeChangePct,
    grade: "substantial",
    zhLabel: improved ? "大幅提升 / 显著跨档" : "大幅落后 / 显著退化",
    enLabel: improved ? "Substantial Improvement" : "Substantial Regression"
  };
}

/**
 * Compute Risk–Coverage Curve points when reviewing top-k% highest-risk samples.
 *
 * Samples are deterministically ranked by descending `riskScore`, breaking ties by
 * `status === "needs_review"`, `reviewReasons.length`, and `sampleIndex`.
 */
export function computeRiskCoverageCurve(
  preset: NextGenAblationPresetId,
  records: readonly AblationSampleRecord[],
  options: {
    reviewRates?: readonly number[];
    errorTolerance?: number;
  } = {}
): RiskCoverageCurveResult {
  const reviewRates = options.reviewRates ?? DEFAULT_RISK_COVERAGE_REVIEW_RATES;
  const tolerance = options.errorTolerance ?? 1e-6;
  const n = records.length;

  if (n === 0) {
    return {
      preset,
      sampleCount: 0,
      baseErrorRate: 0,
      baseMae: 0,
      aurc: 0,
      points: reviewRates.map((rate) => ({
        reviewRate: rate,
        coverage: roundTo(1 - rate, 4),
        reviewedCount: 0,
        autoCount: 0,
        selectiveErrorRate: 0,
        selectiveMae: 0,
        residualErrorRate: 0,
        residualMae: 0,
        errorReductionPct: 0
      }))
    };
  }

  // Descending risk order: highest-risk samples are routed to human review first
  const sortedByRisk = [...records].sort((a, b) => {
    if (Math.abs(b.riskScore - a.riskScore) > 1e-12) return b.riskScore - a.riskScore;
    const reviewDiff = Number(b.status === "needs_review") - Number(a.status === "needs_review");
    if (reviewDiff !== 0) return reviewDiff;
    if (b.reviewReasons.length !== a.reviewReasons.length) return b.reviewReasons.length - a.reviewReasons.length;
    return a.sampleIndex - b.sampleIndex;
  });

  const isError = (r: AblationSampleRecord) => Math.abs(r.predictedScore - r.groundTruthScore) > tolerance;
  const baseErrors = sortedByRisk.filter(isError).length;
  const baseErrorRate = baseErrors / n;
  const baseMae = sortedByRisk.reduce((s, r) => s + Math.abs(r.predictedScore - r.groundTruthScore), 0) / n;

  const normalizedRates = [...reviewRates].sort((a, b) => a - b);
  const points: RiskCoveragePoint[] = normalizedRates.map((reviewRate) => {
    const clampedRate = Math.max(0, Math.min(1, reviewRate));
    const reviewedCount = clampedRate <= 0 ? 0 : Math.min(n, Math.max(1, Math.round(n * clampedRate)));
    const autoSubset = sortedByRisk.slice(reviewedCount);
    const autoCount = autoSubset.length;

    const remainingErrors = autoSubset.filter(isError).length;
    const remainingAbsErrSum = autoSubset.reduce(
      (sum, r) => sum + Math.abs(r.predictedScore - r.groundTruthScore),
      0
    );

    const selectiveErrorRate = autoCount > 0 ? remainingErrors / autoCount : 0;
    const selectiveMae = autoCount > 0 ? remainingAbsErrSum / autoCount : 0;
    const residualErrorRate = remainingErrors / n;
    const residualMae = remainingAbsErrSum / n;
    const errorReductionPct =
      baseErrorRate > 1e-12 ? ((baseErrorRate - residualErrorRate) / baseErrorRate) * 100 : 0;

    return {
      reviewRate: clampedRate,
      coverage: roundTo(1 - clampedRate, 4),
      reviewedCount,
      autoCount,
      selectiveErrorRate,
      selectiveMae,
      residualErrorRate,
      residualMae,
      errorReductionPct
    };
  });

  // Trapezoidal Area Under Residual-Error Risk Curve over the evaluated review-rate interval
  let aurc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const dx = Math.abs(curr.reviewRate - prev.reviewRate);
    aurc += 0.5 * (prev.residualErrorRate + curr.residualErrorRate) * dx;
  }
  const span = points.length >= 2
    ? Math.abs(points[points.length - 1]!.reviewRate - points[0]!.reviewRate)
    : 1;
  const normalizedAurc = span > 1e-12 ? aurc / span : baseErrorRate;

  return {
    preset,
    sampleCount: n,
    baseErrorRate,
    baseMae,
    aurc: normalizedAurc,
    points
  };
}

function qwkOfRecords(records: readonly AblationSampleRecord[]): number | null {
  if (records.length === 0) return null;
  return computeQwk(
    records.map((r) => r.groundTruthScore),
    records.map((r) => r.predictedScore),
    { maxScores: records.map((r) => r.maxScore) }
  );
}

function maeOfRecords(records: readonly AblationSampleRecord[]): number | null {
  if (records.length === 0) return null;
  return computeMae(
    records.map((r) => r.groundTruthScore),
    records.map((r) => r.predictedScore)
  );
}

function pearsonOfRecords(records: readonly AblationSampleRecord[]): number | null {
  if (records.length < 2) return null;
  return computePearsonR(
    records.map((r) => r.groundTruthScore),
    records.map((r) => r.predictedScore)
  );
}

function pdeOfRecords(records: readonly AblationSampleRecord[]): number | null {
  return computePdeRate(records).ratePct;
}

function washoutOfRecords(records: readonly AblationSampleRecord[]): number | null {
  return computeWashoutFpr(records).ratePct;
}

/**
 * Evaluate all executed ablation presets with deterministic 1,000x Bootstrap 95% CIs,
 * paired Wilcoxon signed-rank tests against the reference preset (`Full` by default),
 * and Risk–Coverage curves.
 */
export function evaluateAblationSuite(
  recordsByPreset: ReadonlyMap<NextGenAblationPresetId, readonly AblationSampleRecord[]>,
  options: {
    seed?: number;
    bootstrapIterations?: number;
    confidenceLevel?: number;
    temperature?: number;
    pricing?: TokenPricingConfig;
    referencePreset?: NextGenAblationPresetId;
    reviewRates?: readonly number[];
  } = {}
): AblationSuiteEvaluation {
  const seed = options.seed ?? 42;
  const bootstrapIterations = options.bootstrapIterations ?? 1000;
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  const temperature = options.temperature ?? 0;
  const pricing = options.pricing ?? DEFAULT_TOKEN_PRICING;
  const orderedPresets = ABLATION_PRESET_ORDER.filter((p) => (recordsByPreset.get(p)?.length ?? 0) > 0);
  const referencePreset: NextGenAblationPresetId =
    options.referencePreset && orderedPresets.includes(options.referencePreset)
      ? options.referencePreset
      : orderedPresets.includes("Full")
        ? "Full"
        : orderedPresets[orderedPresets.length - 1] ?? "Full";

  const presetSummaries: PresetMetricsSummary[] = orderedPresets.map((preset, idx) => {
    const records = recordsByPreset.get(preset)!;
    const presetSeedBase = seed + (idx + 1) * 997;

    const pde = computePdeRate(records);
    const washout = computeWashoutFpr(records);

    const totalSubq = records.reduce((s, r) => s + r.subquestionCount, 0);
    const totalArbiterSubq = records.reduce((s, r) => s + r.arbiterSubquestionCount, 0);
    const stage3PaperCount = records.filter((r) => r.stage3Triggered).length;
    const reviewPaperCount = records.filter((r) => r.status === "needs_review").length;

    const n = records.length;
    const avgModelCalls = records.reduce((s, r) => s + r.modelCallCount, 0) / n;
    const avgDurationMs = records.reduce((s, r) => s + r.durationMs, 0) / n;
    const totalPromptTokens = records.reduce((s, r) => s + r.tokens.promptTokens, 0);
    const totalCachedPromptTokens = records.reduce((s, r) => s + (r.tokens.cachedPromptTokens ?? 0), 0);
    const avgPromptTokens = totalPromptTokens / n;
    const avgCompletionTokens = records.reduce((s, r) => s + r.tokens.completionTokens, 0) / n;
    const avgReasoningTokens = records.reduce((s, r) => s + r.tokens.reasoningTokens, 0) / n;
    const avgCachedPromptTokens = totalCachedPromptTokens / n;
    const cacheHitRatePct = totalPromptTokens > 0 ? (totalCachedPromptTokens / totalPromptTokens) * 100 : 0;
    const avgTotalTokens = records.reduce((s, r) => s + r.tokens.totalTokens, 0) / n;
    const estimatedCostPerPaper = records.reduce((s, r) => s + estimateSampleCost(r.tokens, pricing), 0) / n;

    return {
      preset,
      sampleCount: n,
      qwk: bootstrapMetricCi(records, qwkOfRecords, { iterations: bootstrapIterations, seed: presetSeedBase + 1, confidenceLevel }),
      mae: bootstrapMetricCi(records, maeOfRecords, { iterations: bootstrapIterations, seed: presetSeedBase + 2, confidenceLevel }),
      normalizedMaePct: bootstrapMetricCi(records, computeNormalizedMaePct, { iterations: bootstrapIterations, seed: presetSeedBase + 3, confidenceLevel }),
      pearsonR: bootstrapMetricCi(records, pearsonOfRecords, { iterations: bootstrapIterations, seed: presetSeedBase + 4, confidenceLevel }),
      pdePct: bootstrapMetricCi(records, pdeOfRecords, { iterations: bootstrapIterations, seed: presetSeedBase + 5, confidenceLevel }),
      pdeGranularity: pde.granularity,
      washoutFprPct: bootstrapMetricCi(records, washoutOfRecords, { iterations: bootstrapIterations, seed: presetSeedBase + 6, confidenceLevel }),
      washoutDenominator: washout.denominator,
      stage3TriggerRatePct: (stage3PaperCount / n) * 100,
      subquestionStage3TriggerRatePct: totalSubq > 0 ? (totalArbiterSubq / totalSubq) * 100 : 0,
      needsReviewRatePct: (reviewPaperCount / n) * 100,
      avgModelCalls,
      avgDurationMs,
      avgPromptTokens,
      avgCompletionTokens,
      avgReasoningTokens,
      avgCachedPromptTokens,
      cacheHitRatePct,
      avgTotalTokens,
      estimatedCostPerPaper,
      currency: pricing.currency,
      riskCoverage: computeRiskCoverageCurve(preset, records, { reviewRates: options.reviewRates })
    };
  });

  const pairwiseComparisons: PairwiseAblationComparison[] = [];
  const targetRecords = recordsByPreset.get(referencePreset) ?? [];
  const targetBySampleId = new Map(targetRecords.map((r) => [r.sampleId, r]));

  for (const preset of orderedPresets) {
    if (preset === referencePreset) continue;
    const baseRecords = recordsByPreset.get(preset) ?? [];
    const pairedBase: AblationSampleRecord[] = [];
    const pairedTarget: AblationSampleRecord[] = [];

    for (const baseRec of baseRecords) {
      const match = targetBySampleId.get(baseRec.sampleId);
      if (match) {
        pairedBase.push(baseRec);
        pairedTarget.push(match);
      }
    }

    if (pairedBase.length === 0) continue;

    const pairSeedBase = seed + 10_000 + orderedPresets.indexOf(preset) * 313;
    const baseSummary = presetSummaries.find((s) => s.preset === preset)!;
    const targetSummary = presetSummaries.find((s) => s.preset === referencePreset)!;

    const absErrBase = pairedBase.map((r) => Math.abs(r.predictedScore - r.groundTruthScore));
    const absErrTarget = pairedTarget.map((r) => Math.abs(r.predictedScore - r.groundTruthScore));

    pairwiseComparisons.push({
      baselinePreset: preset,
      targetPreset: referencePreset,
      pairedSampleCount: pairedBase.length,
      qwk: {
        ...classifyAcademicSignificance(baseSummary.qwk.estimate, targetSummary.qwk.estimate, { direction: "higher_is_better" }),
        pairedDeltaCi: bootstrapPairedDiffCi(pairedBase, pairedTarget, qwkOfRecords, {
          iterations: bootstrapIterations,
          seed: pairSeedBase + 1,
          confidenceLevel
        })
      },
      mae: {
        ...classifyAcademicSignificance(baseSummary.mae.estimate, targetSummary.mae.estimate, { direction: "lower_is_better" }),
        pairedDeltaCi: bootstrapPairedDiffCi(pairedBase, pairedTarget, maeOfRecords, {
          iterations: bootstrapIterations,
          seed: pairSeedBase + 2,
          confidenceLevel
        })
      },
      pearsonR: {
        ...classifyAcademicSignificance(baseSummary.pearsonR.estimate, targetSummary.pearsonR.estimate, { direction: "higher_is_better" }),
        pairedDeltaCi: bootstrapPairedDiffCi(pairedBase, pairedTarget, pearsonOfRecords, {
          iterations: bootstrapIterations,
          seed: pairSeedBase + 3,
          confidenceLevel
        })
      },
      pdePct: {
        ...classifyAcademicSignificance(baseSummary.pdePct.estimate, targetSummary.pdePct.estimate, { direction: "lower_is_better" }),
        pairedDeltaCi: bootstrapPairedDiffCi(pairedBase, pairedTarget, pdeOfRecords, {
          iterations: bootstrapIterations,
          seed: pairSeedBase + 4,
          confidenceLevel
        })
      },
      washoutFprPct: {
        ...classifyAcademicSignificance(baseSummary.washoutFprPct.estimate, targetSummary.washoutFprPct.estimate, { direction: "lower_is_better" }),
        pairedDeltaCi: bootstrapPairedDiffCi(pairedBase, pairedTarget, washoutOfRecords, {
          iterations: bootstrapIterations,
          seed: pairSeedBase + 5,
          confidenceLevel
        })
      },
      absErrorWilcoxon: wilcoxonSignedRankTest(absErrBase, absErrTarget)
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    temperature,
    seed,
    bootstrapIterations,
    confidenceLevel,
    pricing,
    referencePreset,
    presets: presetSummaries,
    pairwiseComparisons
  };
}
