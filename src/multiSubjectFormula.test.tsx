import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Formula, MaterialFormulaPreview, MathText, hasDetectableFormulaSignal } from "./Formula";
import { isLikelyFormula, renderFormulaHtml } from "./math";

describe("G5 multi-subject formula rendering (mhchem, math intervals/sets, English prose protection)", () => {
  it("renders chemistry equations with KaTeX mhchem without raw backslashes or fallbacks", () => {
    const combustionHtml = renderFormulaHtml(String.raw`\ce{2H2 + O2 -> 2H2O}`);
    expect(combustionHtml).toBeTruthy();
    expect(combustionHtml).toContain("katex-html");
    const combustionVisual = (combustionHtml ?? "").split('<span class="katex-html"')[1] ?? "";
    expect(combustionVisual).not.toContain("\\ce");
    expect(combustionVisual).toContain("x-arrow");

    const reversibleHtml = renderFormulaHtml(String.raw`\ce{CH3COOH <=> CH3COO- + H+}`);
    expect(reversibleHtml).toBeTruthy();
    expect(reversibleHtml).toContain("katex-html");
    expect((reversibleHtml ?? "").split('<span class="katex-html"')[1] ?? "").not.toContain("\\ce");

    const latexArrowInsideCeHtml = renderFormulaHtml(String.raw`\ce{CH3COOH \rightleftharpoons CH3COO- + H+}`);
    expect(latexArrowInsideCeHtml).toBeTruthy();
    expect(latexArrowInsideCeHtml).toContain("katex-html");
    expect((latexArrowInsideCeHtml ?? "").split('<span class="katex-html"')[1] ?? "").not.toContain("\\rightleftharpoons");

    const sulfuricHtml = renderFormulaHtml(String.raw`\ce{H2SO4}`);
    expect(sulfuricHtml).toBeTruthy();
    expect((sulfuricHtml ?? "").split('<span class="katex-html"')[1] ?? "").not.toContain("\\ce");
  });

  it("renders math intervals, unions, and sets cleanly via KaTeX", () => {
    const intervalHtml = renderFormulaHtml(String.raw`(-1, 3] \cup [5, +\infty)`);
    expect(intervalHtml).toBeTruthy();
    expect(intervalHtml).toContain("katex-html");

    const setHtml = renderFormulaHtml(String.raw`\{1, -2\}`);
    expect(setHtml).toBeTruthy();
    expect(setHtml).toContain("katex-html");
  });

  it("does not misclassify English phrases or hyphenated words as math formulas (zero space-eating)", () => {
    expect(isLikelyFormula("Part 2")).toBe(false);
    expect(isLikelyFormula("well-known")).toBe(false);
    expect(isLikelyFormula("Part 2 well-known")).toBe(false);
    expect(isLikelyFormula("and/or")).toBe(false);
    expect(isLikelyFormula("Unit 3 is a well-known topic")).toBe(false);
    expect(isLikelyFormula("1st place")).toBe(false);

    // Physics / math formulas continue to be detected
    expect(isLikelyFormula("v0")).toBe(true);
    expect(isLikelyFormula("2m")).toBe(true);
    expect(isLikelyFormula("(-1, 3]")).toBe(true);
    expect(isLikelyFormula(String.raw`\ce{H2SO4}`)).toBe(true);

    const englishMarkup = renderToStaticMarkup(
      createElement(MathText, { value: "Part 2 well-known", formulaByDefault: true })
    );
    expect(englishMarkup).toContain("Part 2 well-known");
    expect(englishMarkup).not.toContain("katex");
    expect(englishMarkup).not.toContain("formula-fallback");

    const englishSubjectMarkup = renderToStaticMarkup(
      createElement(Formula, { value: "Part 2 well-known", auto: true, subject: "english" })
    );
    expect(englishSubjectMarkup).toContain("Part 2 well-known");
    expect(englishSubjectMarkup).not.toContain("katex");
  });

  it("renders mixed English prose, math intervals/sets, and chemistry equations together seamlessly", () => {
    const markup = renderToStaticMarkup(
      createElement(MathText, {
        value: String.raw`Part 2 well-known: 反应 $\ce{2H2 + O2 -> 2H2O}$ 与平衡 $\ce{CH3COOH <=> CH3COO- + H+}$，区间 $(-1, 3]$、集合 $\{1, -2\}$`,
        formulaByDefault: true
      })
    );
    expect(markup).toContain("Part 2 well-known");
    expect(markup).toContain("katex-html");
    expect(markup).not.toContain("formula-fallback");
  });

  it("handles null/malformed formula inputs safely and previews \\(...\\) and \\[...\\] delimiters", () => {
    const nullFormula = renderToStaticMarkup(
      createElement(Formula, { value: null as unknown as string, auto: true })
    );
    expect(nullFormula).toBe('<span class=""></span>');

    const nullMathText = renderToStaticMarkup(
      createElement(MathText, { value: undefined as unknown as string, formulaByDefault: true })
    );
    expect(nullMathText).toContain("math-text");

    const malformed = renderToStaticMarkup(
      createElement(Formula, { value: String.raw`\frac{1}{` })
    );
    expect(malformed).toContain("formula-fallback");

    const parenPreview = renderToStaticMarkup(
      createElement(MaterialFormulaPreview, { text: String.raw`当速度为 \(v_0 = \sqrt{2gh}\) 时` })
    );
    expect(parenPreview).toContain("material-formula-preview");
    expect(parenPreview).toContain("katex-html");

    const bracketPreview = renderToStaticMarkup(
      createElement(MaterialFormulaPreview, { text: String.raw`\[F = ma\]` })
    );
    expect(bracketPreview).toContain("material-formula-preview");
    expect(bracketPreview).toContain("katex-html");
  });

  it("detects common bare formulas without forcing $ delimiters while protecting humanities/plain prose", () => {
    expect(hasDetectableFormulaSignal("学生列式 F = ma 且 v_0^2 = 2gh，动能写成 1/2 mv^2")).toBe(true);
    expect(hasDetectableFormulaSignal("速度应为 √(2gR)，角度 α = 30°")).toBe(true);
    expect(hasDetectableFormulaSignal("反应 2H2 + O2 -> 2H2O 漏配平")).toBe(true);
    expect(hasDetectableFormulaSignal("动量守恒求得 v_共 = 2 m/s")).toBe(true);
    expect(hasDetectableFormulaSignal("该生字迹工整，结论正确，维持原分。")).toBe(false);
    expect(hasDetectableFormulaSignal("Part 2 well-known essay on 2026-11-29", "english")).toBe(false);
    expect(hasDetectableFormulaSignal("学生答对了核心观点", "chinese")).toBe(false);

    const barePreview = renderToStaticMarkup(
      createElement(MaterialFormulaPreview, {
        text: "步骤正确：F = ma，v_0^2 = 2gh，补记 2 分",
        defaultOpen: true,
        summaryLabel: "实时公式预览"
      })
    );
    expect(barePreview).toContain("material-formula-preview");
    expect(barePreview).toContain("实时公式预览");
    expect(barePreview).toContain("katex-html");
  });
});
