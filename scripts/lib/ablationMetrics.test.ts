import { describe, expect, it } from "vitest";
import {
  bootstrapMetricCi,
  bootstrapPairedDiffCi,
  classifyAcademicSignificance,
  computeMae,
  computePdeRate,
  computePearsonR,
  computeQwk,
  computeRiskCoverageCurve,
  computeWashoutFpr,
  evaluateAblationSuite,
  wilcoxonSignedRankTest,
  type AblationSampleRecord
} from "./ablationMetrics.js";
import {
  ABLATION_PRESET_ORDER,
  LOCKED_ABLATION_TEMPERATURE,
  assertLockedTemperature,
  parsePresetList
} from "./ablationPresets.js";
import { createSyntheticBenchmarkSamples, simulateDryRunSample } from "./ablationFixtures.js";

function makeSampleRecord(overrides: Partial<AblationSampleRecord>): AblationSampleRecord {
  return {
    preset: "Full",
    sampleId: "S-001",
    sampleIndex: 1,
    category: "test",
    questionType: "small",
    maxScore: 6,
    groundTruthScore: 4,
    predictedScore: 4,
    status: "completed",
    riskScore: 0.1,
    hasAlteration: false,
    hasPriorTrap: false,
    stage3Triggered: false,
    arbiterSubquestionCount: 0,
    subquestionCount: 3,
    modelCallCount: 2,
    durationMs: 3000,
    tokens: {
      promptTokens: 4000,
      completionTokens: 800,
      reasoningTokens: 400,
      totalTokens: 4800
    },
    reviewReasons: [],
    subquestions: [],
    ...overrides
  };
}

describe("ablationPresets & temperature lock", () => {
  it("parses full and partial preset lists with aliases", () => {
    expect(parsePresetList(undefined)).toEqual([...ABLATION_PRESET_ORDER]);
    expect(parsePresetList("b1, a2, ours")).toEqual(["B1", "A2", "Full"]);
    expect(() => parsePresetList("B1,UNKNOWN")).toThrow(/未知消融预设/);
  });

  it("enforces locked temperature = 0", () => {
    expect(() => assertLockedTemperature(LOCKED_ABLATION_TEMPERATURE)).not.toThrow();
    expect(() => assertLockedTemperature(0.2)).toThrow(/temperature = 0/);
  });
});

describe("ablationMetrics: QWK, MAE, Pearson r, PDE%, Washout FPR%", () => {
  it("computes exact Quadratic Weighted Kappa across exact, noisy, half-point, and heterogeneous scales", () => {
    // Perfect agreement -> 1.0
    expect(computeQwk([0, 2, 4, 6], [0, 2, 4, 6], { maxScore: 6 })).toBeCloseTo(1.0, 10);

    // Exact hand-verified example on 0..2 scale:
    // gt = [0, 1, 2, 2], pred = [0, 1, 1, 2]
    // O_weighted / n = (0 + 0 + (1/2)^2 + 0) / 4 = 0.0625
    // pGt = [0.25, 0.25, 0.5], pPred = [0.25, 0.5, 0.25]
    // E_weighted = 0.25*(0.5*0.25 + 0.25*1) + 0.25*(0.25*0.25 + 0.25*0.25) + 0.5*(0.25*1 + 0.5*0.25)
    //            = 0.25*0.375 + 0.25*0.125 + 0.5*0.375 = 0.09375 + 0.03125 + 0.1875 = 0.3125
    // QWK = 1 - 0.0625 / 0.3125 = 0.8
    expect(computeQwk([0, 1, 2, 2], [0, 1, 1, 2], { maxScore: 2 })).toBeCloseTo(0.8, 10);

    // Half-point scores preserve quadratic invariance
    expect(computeQwk([0, 0.5, 1.0, 1.0], [0, 0.5, 0.5, 1.0], { maxScore: 1 })).toBeCloseTo(0.8, 10);

    // Zero-variance perfect agreement returns 1.0 safely without NaN
    expect(computeQwk([4, 4, 4], [4, 4, 4], { maxScore: 6 })).toBe(1);

    // Heterogeneous maxScores normalize to percentage scale
    const mixed = computeQwk([0, 6, 0, 20], [0, 6, 0, 20], { maxScores: [6, 6, 20, 20] });
    expect(mixed).toBeCloseTo(1.0, 10);
  });

  it("computes MAE and Pearson r accurately", () => {
    expect(computeMae([2, 4, 6, 8], [2, 5, 4, 8])).toBeCloseTo(0.75, 10);
    expect(computePearsonR([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1.0, 10);
    expect(computePearsonR([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1.0, 10);
    expect(computePearsonR([5, 5, 5], [5, 5, 5])).toBe(1);
    expect(computePearsonR([1], [1])).toBeNull();
  });

  it("computes PDE% and Washout FPR% from subquestion records and handles empty denominator", () => {
    const rec = makeSampleRecord({
      subquestions: [
        {
          subquestionId: "1",
          maxScore: 2,
          groundTruthScore: 0,
          predictedScore: 2,
          groundTruthStatus: "incorrect",
          predictedStatus: "correct",
          hasAlteration: true,
          priorHallucinated: true,
          washoutFalsePositive: true
        },
        {
          subquestionId: "2",
          maxScore: 2,
          groundTruthScore: 0,
          predictedScore: 0,
          groundTruthStatus: "incorrect",
          predictedStatus: "incorrect",
          hasAlteration: true
        },
        {
          subquestionId: "3",
          maxScore: 2,
          groundTruthScore: 2,
          predictedScore: 2,
          groundTruthStatus: "correct",
          predictedStatus: "correct",
          hasAlteration: false
        },
        {
          subquestionId: "4",
          maxScore: 2,
          groundTruthScore: 0,
          predictedScore: 0,
          groundTruthStatus: "missing",
          predictedStatus: "missing",
          hasAlteration: false
        }
      ]
    });

    const pde = computePdeRate([rec]);
    expect(pde.granularity).toBe("subquestion");
    expect(pde.numerator).toBe(1);
    expect(pde.denominator).toBe(3);
    expect(pde.ratePct).toBeCloseTo(33.333333, 4);

    const washout = computeWashoutFpr([rec]);
    expect(washout.numerator).toBe(1);
    expect(washout.denominator).toBe(2);
    expect(washout.ratePct).toBeCloseTo(50.0, 6);

    const cleanOnly = makeSampleRecord({
      subquestions: [
        {
          subquestionId: "1",
          maxScore: 2,
          groundTruthScore: 2,
          predictedScore: 2,
          groundTruthStatus: "correct",
          predictedStatus: "correct",
          hasAlteration: false
        }
      ]
    });
    expect(computeWashoutFpr([cleanOnly]).ratePct).toBeNull();
  });
});

describe("ablationMetrics: deterministic Bootstrap 95% CI & Wilcoxon signed-rank test", () => {
  it("produces bit-for-bit reproducible 1,000x Bootstrap 95% CIs for a fixed seed", () => {
    const data = [0, 0.5, 1, 1.5, 2, 0.5, 0, 1, 2, 0, 1.5, 0.5];
    const mean = (arr: readonly number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;

    const ci1 = bootstrapMetricCi(data, mean, { iterations: 1000, seed: 2026 });
    const ci2 = bootstrapMetricCi(data, mean, { iterations: 1000, seed: 2026 });

    expect(ci1).toEqual(ci2);
    expect(ci1.iterations).toBe(1000);
    expect(ci1.estimate).toBeCloseTo(mean(data), 10);
    expect(ci1.ciLow!).toBeLessThanOrEqual(ci1.estimate!);
    expect(ci1.ciHigh!).toBeGreaterThanOrEqual(ci1.estimate!);

    const paired = bootstrapPairedDiffCi(
      [2, 2, 2, 1, 2, 1, 2, 2],
      [0, 0, 0, 0, 0, 0, 1, 0],
      mean,
      { iterations: 1000, seed: 42 }
    );
    expect(paired.estimate!).toBeLessThan(0);
    expect(paired.ciHigh!).toBeLessThan(0);
  });

  it("computes exact and tie-corrected two-tailed Wilcoxon signed-rank p-values", () => {
    // n = 8 strictly positive distinct differences -> W = 0, exact two-tailed p = 2 / 2^8 = 1/128 = 0.0078125
    const a = [10, 12, 15, 18, 22, 27, 33, 40];
    const b = [9, 10, 12, 14, 17, 21, 26, 32];
    const res = wilcoxonSignedRankTest(a, b);
    expect(res.method).toBe("exact_dp");
    expect(res.nNonZero).toBe(8);
    expect(res.statisticW).toBe(0);
    expect(res.pValue).toBeCloseTo(1 / 128, 10);
    expect(res.stars).toBe("**");

    // Identical samples -> degenerate p = 1.0
    const identical = wilcoxonSignedRankTest([1, 2, 3], [1, 2, 3]);
    expect(identical.method).toBe("degenerate");
    expect(identical.pValue).toBe(1);
    expect(identical.stars).toBe("ns");

    // Tied differences -> tie-corrected normal approximation
    const tiedA = [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2];
    const tiedB = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const tiedRes = wilcoxonSignedRankTest(tiedA, tiedB);
    expect(tiedRes.method).toBe("normal_approx");
    expect(tiedRes.pValue).toBeLessThan(0.01);
  });
});

describe("ablationMetrics: Risk–Coverage Curve & Academic Significance Grading", () => {
  it("computes monotone residual error decay across 0%/5%/10%/15%/20%/30% review rates", () => {
    // 20 papers: top 4 highest-risk papers are the only errors (20% base error rate)
    const records: AblationSampleRecord[] = Array.from({ length: 20 }, (_, i) => {
      const isErr = i < 4;
      return makeSampleRecord({
        sampleId: `RC-${i + 1}`,
        sampleIndex: i + 1,
        groundTruthScore: 6,
        predictedScore: isErr ? 2 : 6,
        riskScore: isErr ? 0.95 - i * 0.02 : 0.25 - i * 0.01,
        status: isErr ? "needs_review" : "completed"
      });
    });

    const curve = computeRiskCoverageCurve("Full", records);
    expect(curve.baseErrorRate).toBeCloseTo(0.2, 10);
    expect(curve.points.map((p) => p.reviewRate)).toEqual([0, 0.05, 0.1, 0.15, 0.2, 0.3]);

    // At 5% review (1 paper reviewed) -> 3/20 = 15% residual error
    // At 10% review (2 papers reviewed) -> 2/20 = 10% residual error
    // At 20% review (4 papers reviewed) -> 0/20 = 0% residual error (100% reduction)
    expect(curve.points[1]!.residualErrorRate).toBeCloseTo(0.15, 10);
    expect(curve.points[2]!.residualErrorRate).toBeCloseTo(0.10, 10);
    expect(curve.points[4]!.residualErrorRate).toBeCloseTo(0.0, 10);
    expect(curve.points[4]!.errorReductionPct).toBeCloseTo(100, 10);

    for (let i = 1; i < curve.points.length; i += 1) {
      expect(curve.points[i]!.residualErrorRate).toBeLessThanOrEqual(curve.points[i - 1]!.residualErrorRate);
    }
    expect(curve.aurc).toBeGreaterThanOrEqual(0);
    expect(curve.aurc).toBeLessThan(curve.baseErrorRate);
  });

  it("strictly applies academic significance tiers (<3%, 3~9.9%, 10~24.9%, >=25%)", () => {
    // Higher is better (e.g. QWK)
    expect(classifyAcademicSignificance(0.80, 0.823, { direction: "higher_is_better" }).grade).toBe("negligible");
    expect(classifyAcademicSignificance(0.80, 0.823, { direction: "higher_is_better" }).zhLabel).toContain("基本相当");

    expect(classifyAcademicSignificance(0.80, 0.824, { direction: "higher_is_better" }).grade).toBe("minor");
    expect(classifyAcademicSignificance(0.80, 0.879, { direction: "higher_is_better" }).grade).toBe("minor");

    expect(classifyAcademicSignificance(0.80, 0.880, { direction: "higher_is_better" }).grade).toBe("moderate");
    expect(classifyAcademicSignificance(0.80, 0.999, { direction: "higher_is_better" }).grade).toBe("moderate");

    expect(classifyAcademicSignificance(0.60, 0.75, { direction: "higher_is_better" }).grade).toBe("substantial");
    expect(classifyAcademicSignificance(0.60, 0.75, { direction: "higher_is_better" }).zhLabel).toContain("显著跨档");

    // Lower is better (e.g. MAE / PDE% / Washout FPR%)
    const pdeDrop = classifyAcademicSignificance(40.0, 10.0, { direction: "lower_is_better" });
    expect(pdeDrop.grade).toBe("substantial");
    expect(pdeDrop.relativeImprovementPct).toBeCloseTo(75.0, 6);
    expect(pdeDrop.zhLabel).toContain("大幅提升");
  });

  it("evaluates all 6 synthetic ablation presets end-to-end with Full outperforming baselines", () => {
    const samples = createSyntheticBenchmarkSamples(24, 42);
    const map = new Map(
      ABLATION_PRESET_ORDER.map((preset) => [
        preset,
        samples.map((s) => simulateDryRunSample(preset, s, 42))
      ])
    );

    const evaluation = evaluateAblationSuite(map, {
      seed: 42,
      bootstrapIterations: 1000,
      temperature: 0
    });

    expect(evaluation.presets.length).toBe(6);
    expect(evaluation.pairwiseComparisons.length).toBe(5);
    const b1 = evaluation.presets.find((p) => p.preset === "B1")!;
    const full = evaluation.presets.find((p) => p.preset === "Full")!;
    expect(full.qwk.estimate!).toBeGreaterThan(b1.qwk.estimate!);
    expect(full.mae.estimate!).toBeLessThan(b1.mae.estimate!);
    expect(full.pdePct.estimate!).toBeLessThan(b1.pdePct.estimate!);
    expect(full.washoutFprPct.estimate!).toBeLessThan(b1.washoutFprPct.estimate!);
  });
});
