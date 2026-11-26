import { describe, expect, it } from "vitest";
import { computeQuadraticWeightedKappa } from "./eval-grading-loss.js";

describe("Evolution Psychometric & Loss Utilities", () => {
  it("computes QWK = 1.0 on identical ordinal score bins", () => {
    const bins = [0, 2, 5, 8, 10, 10, 0, 4];
    expect(computeQuadraticWeightedKappa(bins, bins, 11)).toBe(1);
  });

  it("penalizes large quadratic score errors far more than 1-bin deviations", () => {
    const yTrue = [0, 2, 5, 8, 10];
    const slightOff = [1, 2, 5, 7, 10];
    const severeWashout = [10, 10, 5, 0, 0];
    const qwkSlight = computeQuadraticWeightedKappa(yTrue, slightOff, 11);
    const qwkSevere = computeQuadraticWeightedKappa(yTrue, severeWashout, 11);
    expect(qwkSlight).toBeGreaterThan(0.9);
    expect(qwkSevere).toBeLessThan(0.1);
  });
});
