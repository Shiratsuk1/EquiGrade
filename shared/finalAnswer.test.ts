import { describe, expect, it } from "vitest";
import { combineFinalAnswerExpression, combineFinalAnswerTexts } from "./finalAnswer.js";

describe("final answer display text", () => {
  it("does not duplicate a unit already contained in the expression", () => {
    expect(combineFinalAnswerExpression(String.raw`a_1=6\mathrm{m/s^{2}}`, "m/s^2")).toBe(String.raw`a_1=6\mathrm{m/s^{2}}`);
    expect(combineFinalAnswerExpression("L=9m", "m")).toBe("L=9m");
    expect(combineFinalAnswerExpression(String.raw`3mg\;\mathrm{N}`, "N")).toBe(String.raw`3mg\;\mathrm{N}`);
    expect(combineFinalAnswerTexts([{ expression: "v=2", unit: "m/s" }])).toEqual(["v=2 m/s"]);
  });

  it("enforces strict unit boundary checks and never mistakes symbolic suffixes for existing units", () => {
    expect(combineFinalAnswerExpression("10cm", "m")).toBe("10cm m");
    expect(combineFinalAnswerExpression("3mg", "g")).toBe("3mg g");
    expect(combineFinalAnswerExpression("F_N", "N")).toBe("F_N N");
    expect(combineFinalAnswerExpression(String.raw`2\pi r/T`, "T")).toBe(String.raw`2\pi r/T T`);
  });

  it("supports optional latex format mode cleanly", () => {
    expect(combineFinalAnswerExpression("4", String.raw`\mathrm{m/s}`, { format: "latex" })).toBe(
      String.raw`4\;\mathrm{m/s}`
    );
    expect(combineFinalAnswerExpression("14", "N", { format: "latex" })).toBe(String.raw`14\;\mathrm{N}`);
    expect(combineFinalAnswerExpression("F_N", "N", { format: "latex" })).toBe(String.raw`F_N\;\mathrm{N}`);
    expect(combineFinalAnswerExpression(String.raw`4\;\mathrm{m/s}`, String.raw`\mathrm{m/s}`, { format: "latex" })).toBe(
      String.raw`4\;\mathrm{m/s}`
    );
  });
});
