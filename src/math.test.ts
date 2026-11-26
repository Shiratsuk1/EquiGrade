import { describe, expect, it } from "vitest";
import { formulaWithUnit, isLikelyFormula, normalizeLatex, prettifyInlinePhysicsLabel, renderFormulaHtml } from "./math";

describe("formula rendering", () => {
  it("renders common physics LaTeX with accessible MathML", () => {
    const html = renderFormulaHtml(String.raw`\frac{1}{2}mv^2=mgh`);
    expect(html).toContain("katex");
    expect(html).toContain("<math");
  });

  it("normalizes copied delimiters and unicode operators", () => {
    expect(normalizeLatex(String.raw`$F＝m×a$`)).toBe(String.raw`F=m\times a`);
  });

  it("converts slash fractions to stacked LaTeX fractions", () => {
    expect(normalizeLatex(String.raw`1/2mV_1^2=U/I+\sqrt{gR}/3`)).toBe(String.raw`\frac{1}{2}mV_1^2=\frac{U}{I}+\frac{\sqrt{gR}}{3}`);
  });

  it("normalizes OCR sqrt notation and unicode powers before fractions", () => {
    expect(normalizeLatex(String.raw`V_A=sqrt(3gR)/3；V_C=2sqrt(3gR)/3`)).toBe(String.raw`V_A=\frac{\sqrt{3gR}}{3}；V_C=2\frac{\sqrt{3gR}}{3}`);
    expect(normalizeLatex(String.raw`N-mg=mv²/R`)).toBe(String.raw`N-mg=m\frac{v^{2}}{R}`);
  });

  it("does not consume the sqrt command while formatting fractions inside a radicand", () => {
    expect(normalizeLatex(String.raw`√(gR/3)`)).toBe(String.raw`\sqrt{\frac{gR}{3}}`);
    expect(normalizeLatex(String.raw`2√(gR/3)`)).toBe(String.raw`2\sqrt{\frac{gR}{3}}`);
    expect(normalizeLatex(String.raw`√((a+b)/(c+d))`)).toBe(String.raw`\sqrt{\frac{a+b}{c+d}}`);
    expect(normalizeLatex(String.raw`v_A=√(gR/3)，v_C=2√(gR/3)`)).toBe(String.raw`v_A=\sqrt{\frac{gR}{3}}，v_C=2\sqrt{\frac{gR}{3}}`);
  });

  it("keeps unit slashes while rendering Chinese text labels in formulas", () => {
    expect(normalizeLatex(String.raw`v=2\;\mathrm{m/s}`)).toBe(String.raw`v=2\;\mathrm{m/s}`);
    expect(renderFormulaHtml(String.raw`V_{\text{相}}=V_C';a_{\text{相对}}=4\mu g`)).toContain("katex");
  });

  it("repairs double-escaped commands and OCR square placeholders", () => {
    expect(normalizeLatex(String.raw`\\text{碰撞前速度大小}=\\frac{\\sqrt{8gR}}{3}+□`)).toBe(String.raw`\text{碰撞前速度大小}=\frac{\sqrt{8gR}}{3}+\square`);
  });

  it("restores a right command when JSON decoding turns its slash into CR", () => {
    const value = String.raw`\left(x+\frac{R}{\Box` + "\r" + String.raw`ight)`;
    expect(normalizeLatex(value)).toBe(String.raw`\left(x+\frac{R}{\Box}\right)`);
    expect(renderFormulaHtml(value)).toContain("katex");
  });

  it("restores common JSON control-character damage without losing the command letter", () => {
    expect(normalizeLatex("x=" + "\f" + "rac{1}{2}")).toBe(String.raw`x=\frac{1}{2}`);
    expect(normalizeLatex("x=" + "\t" + "ext{速度}")).toBe(String.raw`x=\text{速度}`);
    expect(normalizeLatex("x+" + "\b" + "egin{aligned}")).toBe(String.raw`x+\begin{aligned}`);
    expect(normalizeLatex("x+" + "\n" + "eq")).toBe(String.raw`x+\neq`);
  });

  it("preserves aligned-math line breaks while repairing double-escaped commands", () => {
    const value = String.raw`\\begin{aligned}a&=b\\ c&=d\\end{aligned}`;
    expect(normalizeLatex(value)).toBe(String.raw`\begin{aligned}a&=b\\ c&=d\end{aligned}`);
  });

  it("distinguishes prose from formula candidates", () => {
    expect(isLikelyFormula("根据牛顿第二定律列式")).toBe(false);
    expect(isLikelyFormula(String.raw`N-mg=\frac{mv^2}{R}`)).toBe(true);
  });

  it("formats units without treating them as variables or leaking literal curly braces", () => {
    expect(formulaWithUnit("v=2", "m/s")).toBe(String.raw`v=2\;\mathrm{m/s}`);
    expect(formulaWithUnit("20", String.raw`\mathrm{N/m}`)).toBe(String.raw`20\;\mathrm{N/m}`);
    expect(formulaWithUnit("3.00", String.raw`\mathrm{cm}`)).toBe(String.raw`3.00\;\mathrm{cm}`);
    expect(formulaWithUnit("4", "{m/s}")).toBe(String.raw`4\;\mathrm{m/s}`);
    expect(formulaWithUnit("9.8", String.raw`\mathrm{m/s^{2}}`)).toBe(String.raw`9.8\;\mathrm{m/s^{2}}`);
    const rendered = renderFormulaHtml(formulaWithUnit("20", String.raw`\mathrm{N/m}`)) ?? "";
    expect(rendered).toContain('<span class="mord mathrm">N/m</span>');
    expect(rendered).not.toContain(">\\mathrm<");
    expect(rendered).not.toContain(">{<");
  });

  it("prettifies bare physics subscripts and Greek names in Chinese labels", () => {
    expect(prettifyInlinePhysicsLabel("(2)第3空：弹簧原长l_0")).toBe("(2)第3空：弹簧原长$l_0$");
    expect(prettifyInlinePhysicsLabel("求出圆心角theta")).toBe(String.raw`求出圆心角$\theta$`);
    expect(prettifyInlinePhysicsLabel("动摩擦因数mu_0")).toBe(String.raw`动摩擦因数$\mu_0$`);
  });

  it("does not append a unit that is already present in the expression", () => {
    expect(formulaWithUnit(String.raw`a_1=6\mathrm{m/s^{2}}`, "m/s^2")).toBe(String.raw`a_1=6\mathrm{m/s^{2}}`);
    expect(formulaWithUnit("a_1=6 m/s²", "m/s^2")).toBe("a_1=6 m/s²");
    expect(formulaWithUnit(String.raw`L=9m`, "m")).toBe(String.raw`L=9m`);
  });

  it("renders legacy safe-token formulas at the display boundary", () => {
    expect(renderFormulaHtml("v=[[LATEX_BS]]frac{1}{2}mv^2")).toContain("katex");
  });

  it("keeps a bare final-answer unit slash inline", () => {
    const value = String.raw`v_1=\frac{\sqrt{10}}5 m/s`;
    expect(normalizeLatex(value)).toBe(String.raw`v_1=\frac{\sqrt{10}}5 \mathrm{m/s}`);
    expect(renderFormulaHtml(value)).toContain("katex");
  });

  it("does not strip delimiters around multiple inline formulas as one formula", () => {
    const value = String.raw`$v_A=\sqrt{gR/3}$, $v_C=2\sqrt{gR/3}$`;
    expect(normalizeLatex(value)).toContain("$, $");
  });

  it("renders formula labels containing Chinese subscripts", () => {
    const value = String.raw`S_{刹3}=(2\sqrt{14}+9)\rm m`;
    expect(renderFormulaHtml(value)).toContain("katex");
  });

  it("preserves bare subscripted and superscripted radicands such as √v_0 and √v_{0}", () => {
    expect(normalizeLatex("√v_0")).toBe(String.raw`\sqrt{v_0}`);
    expect(normalizeLatex("√v_{0}+1")).toBe(String.raw`\sqrt{v_{0}}+1`);
    expect(normalizeLatex("sqrt x^2")).toBe(String.raw`\sqrt{x^2}`);
    expect(renderFormulaHtml("√v_0")).toContain("katex");
  });

  it("caches repeated KaTeX renderings safely across inline and display modes", () => {
    const expr = String.raw`E_k=\frac{1}{2}mv_0^2`;
    const inlineFirst = renderFormulaHtml(expr, false);
    const inlineSecond = renderFormulaHtml(expr, false);
    const displayHtml = renderFormulaHtml(expr, true);
    expect(inlineFirst).toBe(inlineSecond);
    expect(inlineFirst).not.toBe(displayHtml);
    expect(displayHtml).toContain("katex-display");
  });
});
