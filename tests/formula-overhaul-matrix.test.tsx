import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  decodeSafeLatexTokens,
  findDamagedLatexControlPath,
  hasUnsafeLatexJsonEscape,
  repairLatexJsonEscapes,
  SAFE_LATEX_BACKSLASH_TOKEN,
  splitFormulaTextBlocks
} from "../shared/formulaProtocol";
import {
  formulaWithUnit,
  isLikelyFormula,
  normalizeLatex,
  prettifyInlinePhysicsLabel,
  renderFormulaHtml
} from "../src/math";
import { Formula, MaterialFormulaPreview, MathText, RichFormulaText } from "../src/Formula";
import { truncateMathSafeProse, unescapeAnalyticsLineBreaks } from "../shared/analyticsProse";
import { wrapUndelimitedLatexInProse } from "../server/learningAnalyticsProse";
import {
  ChalkboardFormula,
  PedagogicalMathProse,
  splitChalkboardLines,
  tokenizePedagogicalProse
} from "../src/analytics/PedagogicalMathProse";
import { findInvalidFormulaPath } from "../server/formulaValidation";

function extractVisualHtml(html: string): string {
  const parts = html.split('<span class="katex-html"');
  return parts.length > 1 ? parts.slice(1).join('<span class="katex-html"') : html;
}

function stripTags(html: string): string {
  return html
    .replace(/<math[\s\S]*?<\/math>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");
}

function assertCleanKatexRender(latex: string, displayMode = false) {
  const html = renderFormulaHtml(latex, displayMode);
  expect(html, `KaTeX failed to render: ${latex}`).toBeTruthy();
  expect(html!, `Missing katex-html for: ${latex}`).toContain("katex-html");
  expect(html!, `KaTeX error span found for: ${latex}`).not.toContain("katex-error");
  return html!;
}

function renderMathTextMarkup(
  value: string,
  opts?: { formulaByDefault?: boolean; subject?: "physics" | "math" | "chemistry" | "english" }
): string {
  return renderToStaticMarkup(
    createElement(MathText, {
      value,
      formulaByDefault: opts?.formulaByDefault ?? false,
      subject: opts?.subject
    })
  );
}

function renderPedagogicalMarkup(
  value: string,
  opts?: { inline?: boolean; preferFormulaWhenPure?: boolean }
): string {
  return renderToStaticMarkup(
    createElement(PedagogicalMathProse, {
      value,
      inline: opts?.inline ?? false,
      preferFormulaWhenPure: opts?.preferFormulaWhenPure ?? false
    })
  );
}

describe("1. Mathematics Complex Formula Matrix", () => {
  it("renders multi-level nested fractions and continued fractions cleanly", () => {
    const cases = [
      String.raw`\dfrac{1}{1+\frac{1}{x}}`,
      String.raw`\dfrac{1}{1+\frac{1}{x+\frac{1}{x^2+1}}}`,
      String.raw`\cfrac{1}{1+\cfrac{1}{2+\cfrac{1}{3}}}`,
      String.raw`\frac{\frac{a}{b}+\frac{c}{d}}{\frac{a}{b}-\frac{c}{d}}`
    ];
    for (const expr of cases) {
      assertCleanKatexRender(expr, true);
    }
  });

  it("renders nested radicals and nth-roots including ASCII/Unicode mixed roots", () => {
    assertCleanKatexRender(String.raw`\sqrt[3]{\sqrt{x^2+1}}`);
    assertCleanKatexRender(String.raw`\sqrt[n]{a^n + b^n}`);
    // Nested Unicode/ASCII roots must recursively normalize inner roots too
    const nestedUnicode = normalizeLatex("√(√(x^2+1)+2)");
    expect(nestedUnicode).toBe(String.raw`\sqrt{\sqrt{x^2+1}+2}`);
    assertCleanKatexRender(nestedUnicode);

    const nestedAscii = normalizeLatex("sqrt(sqrt(x^2+1)/2)");
    expect(nestedAscii).not.toContain("sqrt(");
    assertCleanKatexRender(nestedAscii);
  });

  it("renders integrals, multiple integrals, summations, products, and limits", () => {
    const cases = [
      String.raw`\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}`,
      String.raw`\iint_D (x^2+y^2)\,\mathrm{d}x\,\mathrm{d}y`,
      String.raw`\oint_L \vec{E}\cdot\mathrm{d}\vec{l} = -\frac{\mathrm{d}\Phi_B}{\mathrm{d}t}`,
      String.raw`\sum_{k=1}^{n} \frac{1}{k(k+1)} = 1 - \frac{1}{n+1}`,
      String.raw`\prod_{i=1}^{n} \left(1 + \frac{1}{i}\right) = n + 1`,
      String.raw`\lim_{x \to 0} \frac{\sin x}{x} = 1`
    ];
    for (const expr of cases) {
      assertCleanKatexRender(expr, true);
    }
  });

  it("renders piecewise cases and pmatrix/bmatrix/vmatrix including tight \\\\ before variables", () => {
    const standardCases = [
      String.raw`f(x)=\begin{cases} x^2+1, & x \ge 0 \\ -x+1, & x < 0 \end{cases}`,
      String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`,
      String.raw`\begin{bmatrix} a_{11} & a_{12} \\ a_{21} & a_{22} \end{bmatrix}`,
      String.raw`\begin{vmatrix} x & y & 1 \\ x_1 & y_1 & 1 \\ x_2 & y_2 & 1 \end{vmatrix} = 0`
    ];
    for (const expr of standardCases) {
      assertCleanKatexRender(expr, true);
    }

    // Adversarial: `\\` immediately followed by a single variable letter (no space) inside matrix/cases
    // Must NOT collapse `\\c` into `\c` (invalid TeX command)!
    const tightMatrix = String.raw`\begin{pmatrix} a & b \\c & d \end{pmatrix}`;
    expect(normalizeLatex(tightMatrix)).not.toContain("\\c");
    assertCleanKatexRender(tightMatrix, true);

    const tightCases = String.raw`f(x)=\begin{cases}x+1, & x>0\\x-1, & x\le 0\end{cases}`;
    expect(normalizeLatex(tightCases)).not.toContain("\\x");
    assertCleanKatexRender(tightCases, true);
  });

  it("renders intervals, sets, full Greek alphabet, complex scripts, and nested \\left/\\right", () => {
    const cases = [
      String.raw`(-\infty, -1] \cup (2, +\infty)`,
      String.raw`\{x \in \mathbb{R} \mid x^2 - 3x + 2 \le 0\}`,
      String.raw`\alpha,\beta,\gamma,\delta,\epsilon,\varepsilon,\zeta,\eta,\theta,\vartheta,\iota,\kappa,\lambda,\mu,\nu,\xi,\pi,\rho,\sigma,\tau,\upsilon,\phi,\varphi,\chi,\psi,\omega`,
      String.raw`\Gamma,\Delta,\Theta,\Lambda,\Xi,\Pi,\Sigma,\Upsilon,\Phi,\Psi,\Omega`,
      String.raw`a_{n+1}^{(k)} = \sum_{j=0}^{k} \binom{k}{j} a_{n+j}`,
      String.raw`\left[ 1 + \left( \frac{a+b}{c+d} \right)^2 \right]^{\frac{1}{2}}`,
      String.raw`\left| \vec{a} \times \vec{b} \right| = |\vec{a}|\cdot|\vec{b}|\sin\theta`,
      String.raw`\left\| \mathbf{x} - \mathbf{y} \right\|_2`
    ];
    for (const expr of cases) {
      assertCleanKatexRender(expr, false);
    }
  });

  it("preserves LaTeX asterisks in starred environments, conjugate/dual superscripts, and \\operatorname*", () => {
    // `*` must NOT be blindly rewritten to `\cdot ` inside `\begin{aligned*}`, `f^*(x)`, or `\operatorname*{argmin}`
    const alignedStar = String.raw`\begin{aligned*} y &= x^2 + 1 \\ y' &= 2x \end{aligned*}`;
    expect(normalizeLatex(alignedStar)).toContain("aligned*");
    assertCleanKatexRender(alignedStar, true);

    const dualStar = String.raw`f^*(x) = \sup_{y} \{x \cdot y - f(y)\}`;
    expect(normalizeLatex(dualStar)).toContain("f^*");
    assertCleanKatexRender(dualStar, false);

    const operatorStar = String.raw`\operatorname*{argmin}_{x \in \mathbb{R}} (x - \mu)^2`;
    expect(normalizeLatex(operatorStar)).toContain("\\operatorname*");
    assertCleanKatexRender(operatorStar, true);
  });
});

describe("2. Physics Symbols, Vectors, Calculus & Units Matrix", () => {
  it("renders physics vectors, derivatives, EM/optics/thermo symbols, and CJK subscripts", () => {
    const cases = [
      String.raw`\vec{F} = m\vec{a}`,
      String.raw`\overrightarrow{AB} + \overrightarrow{BC} = \overrightarrow{AC}`,
      String.raw`\vec{F}_{\text{合}} = q(\vec{E} + \vec{v} \times \vec{B})`,
      String.raw`\frac{\mathrm{d}v}{\mathrm{d}t} = a`,
      String.raw`\frac{\partial^2 u}{\partial t^2} = c^2 \frac{\partial^2 u}{\partial x^2}`,
      String.raw`R_{\text{总}} = 12\,\Omega,\quad \Phi = BS\cos 30^\circ`,
      String.raw`\Delta E_k = \frac{1}{2}mv^2 - \frac{1}{2}mv_0^2`,
      String.raw`S_{刹3} = (2\sqrt{14}+9)\,\mathrm{m}`
    ];
    for (const expr of cases) {
      assertCleanKatexRender(expr, false);
    }
  });

  it("preserves compound physical units without corrupting slashes into stacked fractions", () => {
    assertCleanKatexRender(String.raw`3.0\times 10^8\,\mathrm{m/s}`);
    assertCleanKatexRender(String.raw`p = 4.5\,\mathrm{kg\cdot m/s}`);
    assertCleanKatexRender(String.raw`a = 9.8\,\mathrm{m/s^2}`);

    // Bare units with kg/m^3 or g/cm^3 or N/m should stay inline unit slashes, not \frac{kg}{m^3}
    const density = normalizeLatex(String.raw`\rho = 1.0\times 10^3 kg/m^3`);
    expect(density).not.toContain(String.raw`\frac{kg}{m^3}`);
    assertCleanKatexRender(density);

    const speedWithUnit = formulaWithUnit(String.raw`3.0\times 10^8`, "m/s");
    assertCleanKatexRender(speedWithUnit);
    const momentumWithUnit = formulaWithUnit("12.5", String.raw`\mathrm{kg\cdot m/s}`);
    assertCleanKatexRender(momentumWithUnit);
  });

  it("prettifies inline physics labels without corrupting multi-letter identifiers", () => {
    expect(prettifyInlinePhysicsLabel("初速度v_0与圆心角theta")).toBe(String.raw`初速度$v_0$与圆心角$\theta$`);
    expect(prettifyInlinePhysicsLabel("snake_case_id")).toBe("snake_case_id");
  });
});

describe("3. Chemistry (\\ce & \\pu) Complex Equations Matrix", () => {
  it("renders chemical equations, equilibrium arrows, ions, precipitates, gases, conditions, organics, and isotopes", () => {
    const cases = [
      String.raw`\ce{2H2 + O2 ->[\text{点燃}] 2H2O}`,
      String.raw`\ce{N2 + 3H2 <=>[\text{高温、高压}][\text{催化剂}] 2NH3}`,
      String.raw`\ce{CH3COOH \rightleftharpoons CH3COO- + H+}`,
      String.raw`\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}`,
      String.raw`\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}`,
      String.raw`\ce{CaCO3 + 2H+ -> Ca^{2+} + H2O + CO2 ^}`,
      String.raw`\ce{CH3-CH=CH-CH3 + Br2 -> CH3-CHBr-CHBr-CH3}`,
      String.raw`\ce{^{235}_{92}U + ^{1}_{0}n -> ^{141}_{56}Ba + ^{92}_{36}Kr + 3^{1}_{0}n}`,
      String.raw`\pu{123.4 kJ/mol}`,
      String.raw`\pu{9.8 m/s^2}`
    ];
    for (const expr of cases) {
      const html = assertCleanKatexRender(expr, false);
      const visual = extractVisualHtml(html);
      expect(visual).not.toContain("\\ce");
      expect(visual).not.toContain("\\pu");
      expect(visual).not.toContain("\\rightleftharpoons");
    }
  });

  it("renders unwrapped \\ce{...} with Chinese conditions inside PedagogicalMathProse without splitting", () => {
    const prose = String.raw`实验制取氧气反应 \ce{2KClO3 ->[\ce{MnO2}][\text{加热}] 2KCl + 3O2 ^} 中，催化反应焓变为 \pu{-89.4 kJ/mol}。`;
    const markup = renderPedagogicalMarkup(prose);
    expect(markup).toContain("katex-html");
    expect(markup).not.toContain("formula-fallback");
    expect(markup).not.toContain("katex-error");
    expect(stripTags(markup)).not.toContain("\\ce{");
    expect(stripTags(markup)).not.toContain("\\pu{");
  });
});

describe("4. Multiline Derivations & Chalkboard Contrast Matrix", () => {
  it("renders aligned, gather, and multiline derivations without mangling newline-led variables", () => {
    const alignedWithU = [
      String.raw`\begin{aligned}`,
      String.raw`v_0 &= 2\,\mathrm{m/s} \\`,
      String.raw`u &= v_0 + at \\`,
      String.raw`eq_1 &: x = v_0 t + \frac{1}{2}at^2`,
      String.raw`\end{aligned}`
    ].join("\n");
    // `\n` followed by `u` or `eq` in multiline math MUST NOT be turned into `\nu` or `\neq`!
    const normalized = normalizeLatex(alignedWithU);
    expect(normalized).not.toContain("\\nu");
    expect(normalized).not.toContain("\\neq_1");
    assertCleanKatexRender(alignedWithU, true);

    const gatherExpr = String.raw`\begin{gather} E = mc^2 \\ p = \gamma mv \end{gather}`;
    assertCleanKatexRender(gatherExpr, true);
  });

  it("handles real production OCR multiline \\\\ followed immediately by variable names", () => {
    // Mined directly from real `.data/history-records/b8670dcb` OCR output
    const ocrLatex = String.raw`\text{解:(1) } \frac{1}{2}\mu_0 x_0 m g = \frac{1}{2}m v_B^2 - \frac{1}{2}m \cdot 2\mu_0 g x_0\\v_B = \sqrt{3g\mu_0 x_0}`;
    const normalized = normalizeLatex(ocrLatex);
    expect(normalized).not.toContain("\\v_B");
    assertCleanKatexRender(ocrLatex, true);
  });

  it("splits chalkboard \\[4pt] contrast formulas cleanly while keeping \\begin{cases}/\\begin{aligned} intact", () => {
    const simpleBoard = String.raw`\text{错：}\frac12mv_B^2=\frac12mv_0^2+W_f\\[4pt]\text{对：}-W_f=\frac12mv_B^2-\frac12mv_0^2`;
    const lines = splitChalkboardLines(simpleBoard);
    expect(lines).toHaveLength(2);
    const simpleMarkup = renderToStaticMarkup(createElement(ChalkboardFormula, { value: simpleBoard }));
    expect(simpleMarkup).toContain("katex-html");
    expect(simpleMarkup).not.toContain("formula-fallback");

    // Adversarial: chalkboard contrast containing a `cases` block with internal `\\`
    const boardWithCases = String.raw`\text{分段函数：}f(x)=\begin{cases} x^2, & x \ge 0 \\ -x, & x < 0 \end{cases}\\[4pt]\text{结论：}f(-2)=2`;
    const casesLines = splitChalkboardLines(boardWithCases);
    expect(casesLines).toHaveLength(2);
    const casesMarkup = renderToStaticMarkup(createElement(ChalkboardFormula, { value: boardWithCases }));
    expect(casesMarkup).toContain("katex-html");
    expect(casesMarkup).not.toContain("formula-fallback");
    expect(casesMarkup).not.toContain("katex-error");
  });
});

describe("5. Markdown & Syntax Conflict Adversarial Matrix", () => {
  it("protects inline code and fenced code blocks from being parsed as LaTeX formulas", () => {
    const inlineCode = "在模板中使用 `$a+b$` 表示行内公式，实际结果应为 $a+b=3$。";
    const blocks = splitFormulaTextBlocks(inlineCode);
    const mathValues = blocks.filter((b) => b.type === "math").map((b) => b.value);
    expect(mathValues).toEqual(["a+b=3"]);

    const fencedCode = "示例：\n```tex\n$x^2 + y^2 = r^2$\n$$\\frac{1}{2}mv^2$$\n```\n正文公式：$E = mc^2$";
    const fencedBlocks = splitFormulaTextBlocks(fencedCode);
    const fencedMath = fencedBlocks.filter((b) => b.type === "math").map((b) => b.value);
    expect(fencedMath).toEqual(["E = mc^2"]);
  });

  it("handles underscores, asterisks, pipes/absolute values, and angle brackets safely", () => {
    const underscored = "已知 $a_1 + a_2 = b_1 + b_2$ 且 $x_{i,j} = y_{i,j}$。";
    const underscoredMarkup = renderMathTextMarkup(underscored);
    expect(underscoredMarkup).toContain("katex-html");
    expect(underscoredMarkup).not.toContain("formula-fallback");

    const tableWithAbs = [
      "| 物理量 | 公式 |",
      "| --- | --- |",
      "| 速率 | $|v| = \\sqrt{v_x^2 + v_y^2}$ |",
      "| 模长 | $\\|\\vec{a}\\| \\ge 0$ |"
    ].join("\n");
    const tableBlocks = splitFormulaTextBlocks(tableWithAbs);
    const tableMath = tableBlocks.filter((b) => b.type === "math").map((b) => b.value);
    expect(tableMath).toEqual([
      String.raw`|v| = \sqrt{v_x^2 + v_y^2}`,
      String.raw`\|\vec{a}\| \ge 0`
    ]);
    const tableMarkup = renderMathTextMarkup(tableWithAbs);
    expect(tableMarkup).toContain("katex-html");
    expect(tableMarkup).not.toContain("formula-fallback");

    const angleAndXss = "当 $x < y$ 且 $y > z$ 时，不要执行 <script>alert(1)</script> 注入。";
    const angleMarkup = renderMathTextMarkup(angleAndXss);
    expect(angleMarkup).toContain("katex-html");
    expect(angleMarkup).not.toContain("<script>");
    expect(angleMarkup).not.toContain("formula-fallback");
  });

  it("keeps escaped dollar \\$ literal without breaking following real math", () => {
    const escapedDollar = String.raw`商品售价 \$100，满足利润公式 $P = R - C$。`;
    const blocks = splitFormulaTextBlocks(escapedDollar);
    const mathValues = blocks.filter((b) => b.type === "math").map((b) => b.value);
    expect(mathValues).toEqual(["P = R - C"]);
  });
});

describe("6. Currency & Plain-Text Anti-False-Positive Matrix", () => {
  it("never pairs currency symbols ($10, $5.50 ~ $12.80, $100) as inline math delimiters", () => {
    const currencyOnly = [
      "单价 $10",
      "区间 $5.50 ~ $12.80 之间",
      "价格 $100 美元，预算 $200 美元"
    ];
    for (const sample of currencyOnly) {
      const blocks = splitFormulaTextBlocks(sample);
      expect(blocks.some((b) => b.type === "math"), `Currency misparsed as math: ${sample}`).toBe(false);
      const markup = renderMathTextMarkup(sample);
      expect(markup).not.toContain("katex-html");
      expect(markup).not.toContain("formula-fallback");
    }

    // Currency BEFORE a genuine formula on the SAME line must not hijack the formula's opening `$`!
    const mixedCurrencyAndMath = "票价 $10 美元，动能公式 $E_k = \\frac{1}{2}mv^2$。";
    const mixedBlocks = splitFormulaTextBlocks(mixedCurrencyAndMath);
    expect(mixedBlocks.filter((b) => b.type === "math")).toEqual([
      { type: "math", value: String.raw`E_k = \frac{1}{2}mv^2`, display: false }
    ]);
    const mixedMarkup = renderMathTextMarkup(mixedCurrencyAndMath);
    expect(mixedMarkup).toContain("$10");
    expect(mixedMarkup).toContain("katex-html");
    expect(mixedMarkup).not.toContain("formula-fallback");
  });

  it("never misclassifies plain prose, snake_case identifiers, dates, ordinals, ratios, or prose units as formulas", () => {
    const nonFormulaSamples = [
      "Part 2",
      "Unit 3",
      "well-known",
      "and/or",
      "snake_case_id",
      "max_retry_count",
      "1st",
      "2nd",
      "3rd",
      "2026/11/28",
      "2026-11-28",
      "3/4",
      "20 N/m"
    ];
    for (const sample of nonFormulaSamples) {
      expect(isLikelyFormula(sample), `Plain text misclassified as formula: ${sample}`).toBe(false);
    }

    const prose = "日期 2026/11/28，Part 2 (Unit 3) well-known and/or snake_case_id，1st/2nd/3rd，比例 3/4，劲度系数 20 N/m。";
    const markup = renderMathTextMarkup(prose, { formulaByDefault: true });
    expect(markup).not.toContain("katex-html");
    expect(markup).not.toContain("formula-fallback");
    expect(stripTags(markup)).toContain("2026/11/28");
    expect(stripTags(markup)).toContain("snake_case_id");
    expect(stripTags(markup)).toContain("20 N/m");
  });
});

describe("7. JSON Serialization, Control-Character Damage & Malformed Recovery Matrix", () => {
  it("repairs raw model JSON single-backslash escapes across math, physics, and chemistry commands", () => {
    const rawJson = String.raw`{"math":"\to \times \theta \frac{1}{2} \forall \beta \begin{cases} a \\ b \end{cases} \neq \nabla \cup \cap","phys":"\vec{F} \overrightarrow{AB} \mathrm{kg\cdot m/s} \Omega \Phi \Delta","chem":"\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^} \rightleftharpoons \rightarrow \pu{100 kJ/mol}","prose":"第一行\n第二行\nnot latex"}`;
    expect(hasUnsafeLatexJsonEscape(rawJson)).toBe(true);
    const repaired = repairLatexJsonEscapes(rawJson);
    expect(repaired.repaired).toBe(true);
    const parsed = JSON.parse(repaired.json) as Record<string, string>;
    expect(parsed.math).toContain("\\to");
    expect(parsed.math).toContain("\\times");
    expect(parsed.math).toContain("\\theta");
    expect(parsed.math).toContain("\\frac{1}{2}");
    expect(parsed.math).toContain("\\forall");
    expect(parsed.math).toContain("\\beta");
    expect(parsed.math).toContain("\\begin{cases}");
    expect(parsed.math).toContain("\\neq");
    expect(parsed.math).toContain("\\nabla");
    expect(parsed.chem).toContain("\\ce{2KClO3");
    expect(parsed.chem).toContain("\\rightleftharpoons");
    expect(parsed.chem).toContain("\\rightarrow");
    expect(parsed.prose).toBe("第一行\n第二行\nnot latex");
  });

  it("restores all control-character damaged LaTeX commands (\\t, \\r, \\f, \\b, \\n) without data loss", () => {
    const damagedCases: Array<[string, string]> = [
      ["\to", String.raw`\to`],
      ["\times", String.raw`\times`],
      ["\theta", String.raw`\theta`],
      ["\textbf{重点}", String.raw`\textbf{重点}`],
      ["\textrm{m/s}", String.raw`\textrm{m/s}`],
      ["\tfrac{1}{2}", String.raw`\tfrac{1}{2}`],
      ["\tilde{x}", String.raw`\tilde{x}`],
      ["\rightleftharpoons", String.raw`\rightleftharpoons`],
      ["\rightarrow", String.raw`\rightarrow`],
      ["\rbrace", String.raw`\rbrace`],
      ["\rceil", String.raw`\rceil`],
      ["\rfloor", String.raw`\rfloor`],
      ["\frac{1}{2}", String.raw`\frac{1}{2}`],
      ["\forall x", String.raw`\forall x`],
      ["\beta", String.raw`\beta`],
      ["\b" + String.raw`egin{pmatrix}1\\2\end{pmatrix}`, String.raw`\begin{pmatrix}1\\2\end{pmatrix}`],
      ["\boxed{42}", String.raw`\boxed{42}`],
      ["\bot", String.raw`\bot`],
      ["\bm{F}", String.raw`\bm{F}`],
      ["\bigl(x\bigr)", String.raw`\bigl(x\bigr)`],
      ["a\neq b", String.raw`a\neq b`],
      ["\n" + String.raw`abla\cdot\vec{E}`, String.raw`\nabla\cdot\vec{E}`]
    ];

    for (const [damaged, expected] of damagedCases) {
      expect(findDamagedLatexControlPath(damaged), `Damaged control char not detected for ${expected}`).toBe("$model");
      const restored = normalizeLatex(damaged);
      expect(restored, `Failed to restore damaged command for ${expected}`).toBe(expected);
    }
  });

  it("decodes legacy [[LATEX_BS]] tokens and repairs unclosed braces gracefully", () => {
    const legacy = decodeSafeLatexTokens(`$${SAFE_LATEX_BACKSLASH_TOKEN}frac{1}{2}mv_0^2$`);
    expect(legacy).toBe(String.raw`$\frac{1}{2}mv_0^2$`);

    // Unclosed braces in Formula must not throw
    for (const malformed of [String.raw`\frac{1}{2`, String.raw`\sqrt{x+1`, String.raw`\left(\frac{a}{b}`]) {
      const markup = renderToStaticMarkup(createElement(Formula, { value: malformed }));
      expect(markup).toBeTruthy();
      expect(markup).not.toContain("katex-error");
    }
  });

  it("recovers gracefully from real production truncated-formula comments mined from .data", () => {
    // Mined directly from production `.data/history-records/bba96338` (15 records affected)
    const realBrokenComment =
      String.raw`本卷总分 5/12 分：(1) 得 3/4 分（所求位移 $d$ 结果错误，未得 $\frac{5v_0^2}{49\mu…）；(2) 得 2/4 分（虽列出求第二次共速时间的运动学方程，但未解出时间及共速速度 $v_2$）；(3) 未作答（0/4 分）。`;
    const markup = renderMathTextMarkup(realBrokenComment);
    expect(markup).not.toContain("katex-error");
    // The valid `$d$` and `$v_2$` must still render properly and `(2) 得 2/4 分` must NOT be swallowed into a broken math fallback!
    const text = stripTags(markup);
    expect(text).toContain("(2) 得 2/4 分");
    expect(markup).toContain("katex-html");
    const blocks = splitFormulaTextBlocks(realBrokenComment);
    const swallowedProse = blocks.some((b) => b.type === "math" && b.value.includes("得 2/4 分"));
    expect(swallowedProse, "Unclosed truncated formula swallowed the following Chinese sentence!").toBe(false);
  });

  it("handles literal \\n line breaks between formulas in analytics transcripts (mined from #13 visual baseline)", () => {
    const literalNewlineTranscript = String.raw`v_y = \sqrt{\frac{\mu_0 g}{2}}\nv_x = \sqrt{v_C^2 - v_y^2}\n\cos\theta = \frac{1}{2}`;
    const markup = renderPedagogicalMarkup(literalNewlineTranscript);
    expect(markup).toContain("katex-html");
    expect(markup).not.toContain("katex-error");
    expect(markup).not.toContain("formula-fallback");
    expect(stripTags(markup)).not.toContain("\\sqrt{");
    expect(stripTags(markup)).not.toContain("\\cos\\theta");
  });
});

describe("8. Streaming Chunk Extreme Boundary Matrix (1..5 char increments)", () => {
  const fullStreamText = [
    "【AI 逐帧讲解】由机械能守恒得行内公式 $v_0 = \\sqrt{2gR}$，售价仅 $100，代码 `$a+b$` 原样保留。",
    "多行推导如下：",
    "$$\\begin{aligned}",
    "E_k &= \\frac{1}{2}mv^2 \\\\",
    "\\Delta E_k &= W_{\\text{合}}",
    "\\end{aligned}$$",
    "化学配平反应：$\\ce{2KClO3 ->[\\ce{MnO2}][\\Delta] 2KCl + 3O2 ^}$，",
    "以及圆括号行内 \\(a_{n+1}^{(k)}\\) 和方括号独立公式：",
    "\\[\\int_0^{+\\infty} e^{-x}\\,\\mathrm{d}x = 1\\]"
  ].join("\n");

  it("never throws, never renders red KaTeX errors, and never drops prose on ANY 1-char streaming prefix", () => {
    for (let len = 1; len <= fullStreamText.length; len += 1) {
      const prefix = fullStreamText.slice(0, len);

      const blocks = splitFormulaTextBlocks(prefix);
      expect(blocks.length, `Empty blocks at streaming len=${len}`).toBeGreaterThan(0);

      const mathTextMarkup = renderMathTextMarkup(prefix);
      expect(mathTextMarkup, `katex-error in MathText at streaming len=${len}`).not.toContain("katex-error");
      expect(mathTextMarkup, `formula-fallback flashed in MathText at streaming len=${len} (prefix tail: ${JSON.stringify(prefix.slice(-24))})`).not.toContain("formula-fallback");

      const pedMarkup = renderPedagogicalMarkup(prefix);
      expect(pedMarkup, `katex-error in PedagogicalMathProse at streaming len=${len}`).not.toContain("katex-error");
      expect(pedMarkup, `formula-fallback flashed in PedagogicalMathProse at streaming len=${len}`).not.toContain("formula-fallback");

      // Leading plain prose must remain visible once emitted
      if (len >= 12) {
        expect(stripTags(mathTextMarkup)).toContain("【AI 逐帧讲解】");
      }
    }
  });

  it("handles 2/3/5-char streaming chunks and reaches 100% accurate final render when closed", () => {
    for (const step of [2, 3, 5]) {
      for (let len = step; len < fullStreamText.length; len += step) {
        const prefix = fullStreamText.slice(0, len);
        expect(() => splitFormulaTextBlocks(prefix)).not.toThrow();
        const tokens = tokenizePedagogicalProse(prefix);
        expect(tokens.length).toBeGreaterThan(0);
      }
    }

    const finalBlocks = splitFormulaTextBlocks(fullStreamText);
    const mathBlocks = finalBlocks.filter((b) => b.type === "math");
    // Expect all 5 genuine formulas: $v_0=...$, $$aligned$$, $\ce{...}$, \(a_{n+1}^{(k)}\), \[\int...\]
    // Currency $100 and inline code `$a+b$` must NOT be in mathBlocks!
    expect(mathBlocks).toHaveLength(5);

    const finalMarkup = renderMathTextMarkup(fullStreamText);
    expect(finalMarkup).toContain("katex-html");
    expect(finalMarkup).not.toContain("katex-error");
    expect(finalMarkup).not.toContain("formula-fallback");
    expect(stripTags(finalMarkup)).toContain("$100");
    expect(stripTags(finalMarkup)).toContain("$a+b$");

    const previewMarkup = renderToStaticMarkup(createElement(MaterialFormulaPreview, { text: fullStreamText }));
    expect(previewMarkup).toContain("material-formula-preview");
    expect(previewMarkup).toContain("katex-html");
    expect(previewMarkup).not.toContain("formula-fallback");
  });

  it("keeps already-closed formulas rendered while trailing unclosed $ / $$ / \\begin{aligned} / \\ce streams char-by-char", () => {
    const cleanStream = [
      "第一步 $v_0 = \\sqrt{2gR}$ 完成。",
      "第二步：$$\\begin{aligned} a &= \\frac{F}{m} \\\\ s &= \\frac{1}{2}at^2 \\end{aligned}$$",
      "第三步：$\\ce{Fe^{3+} + 3OH- -> Fe(OH)3 v}$。"
    ].join("\n");
    const firstFormulaClosedAt = cleanStream.indexOf("完成。") + 3;

    for (let len = 1; len <= cleanStream.length; len += 1) {
      const prefix = cleanStream.slice(0, len);
      const markup = renderMathTextMarkup(prefix);
      expect(markup, `katex-error at len=${len}`).not.toContain("katex-error");
      expect(markup, `formula-fallback at len=${len}`).not.toContain("formula-fallback");
      if (len >= firstFormulaClosedAt) {
        expect(markup, `First closed formula lost while streaming len=${len}`).toContain("katex-html");
      }
    }
  });

  it("validates server formula payloads without false positives on currency, code spans, or \\ce/\\pu", () => {
    const inlineCode = "`$a+b$`";
    const payload = {
      question: String.raw`单价 $5.50 ~ $12.80，代码 ${inlineCode}，公式 $\ce{2KClO3 ->[\ce{MnO2}][\Delta] 2KCl + 3O2 ^}$ 与 $\pu{123 kJ/mol}$`
    };
    expect(findInvalidFormulaPath(payload)).toBeNull();
  });

  it("never misparses English phrases, and/or, dates, units, or snake_case_id inside PedagogicalMathProse or server wrapUndelimitedLatexInProse (#23/#31)", () => {
    const cases = [
      "背景说明中的货币 $10、$5.50 ~ $12.80、代码 `$a+b$`、Part 2 / Unit 3 / well-known / snake_case_id / 2026/11/28 / 20 N/m 均须原样清晰呈现。",
      "【综合压测题】（满分 20 分，日期 2026/11/28，Part 2 · Unit 3 · well-known · and/or · snake_case_id）",
      "验证代码 `$a+b$` 以及 Part 2 / Unit 3 / well-known / and/or / snake_case_id / 2026/11/28 / 3/4 / 20 N/m 的无污染混排。"
    ];
    for (const sample of cases) {
      const wrapped = wrapUndelimitedLatexInProse(sample);
      expect(wrapped, `wrapUndelimitedLatexInProse erroneously wrapped plain prose in $...$: ${wrapped}`).not.toContain("$Part 2");
      const markup = renderPedagogicalMarkup(wrapped);
      expect(markup, `PedagogicalMathProse misparsed prose as KaTeX: ${sample}`).not.toContain("katex-html");
      expect(markup).not.toContain("katex-error");
      expect(markup).not.toContain("formula-fallback");
      const plain = stripTags(markup);
      expect(plain).toContain("Part 2");
      expect(plain).toContain("Unit 3");
      expect(plain).toContain("well-known");
      expect(plain).toContain("snake_case_id");
    }
  });

  it("unescapes literal \\n before uppercase single-letter physics variables like \\nR-R\\cos\\theta (#31 tail #2)", () => {
    const rawFrom1b74 = String.raw`h_m-h_c=\frac{1}{2}gt_1^2\nR-R\cos\theta=h_c`;
    const unescaped = unescapeAnalyticsLineBreaks(rawFrom1b74);
    expect(unescaped).toContain("\nR-R\\cos\\theta=h_c");

    const markup = renderPedagogicalMarkup(rawFrom1b74);
    expect(markup).toContain("katex-html");
    expect(markup).not.toContain("katex-error");
    expect(markup).not.toContain("formula-fallback");
    const plain = stripTags(markup);
    expect(plain).not.toContain("\\frac");
    expect(plain).not.toContain("\\cos\\theta");
    expect(plain).not.toContain("\\nR");
  });
});

describe("9. RichFormulaText Markdown + GFM Table + XSS + Streaming Matrix", () => {
  it("renders Markdown headings, bold/italic, lists, GFM tables with $|v|$ and $\\|\\vec{a}\\|$, and blocks XSS", () => {
    const md = [
      "### 重点推导",
      "由 **动能定理** 与 _机械能守恒_，标识符 snake_case_id 不被斜体化，安全链接 [文档](https://example.com) 与非法链接 [点我](javascript:alert(1))。",
      "",
      "| 物理量 | 公式 | 备注 |",
      "| :--- | :---: | ---: |",
      "| 速率 | $|v| = \\sqrt{v_x^2 + v_y^2}$ | 预算 $5.50 ~ $12.80 |",
      "| 模长 | $\\|\\vec{a}\\| \\ge 0$ | 代码 `$a+b$` |",
      "",
      "- 化学平衡：$\\ce{CH3COOH <=> CH3COO- + H+}$",
      "- 核反应：$\\ce{^{235}_{92}U + ^{1}_{0}n -> ^{141}_{56}Ba + ^{92}_{36}Kr + 3^{1}_{0}n}$",
      "",
      "```latex",
      "$x^2 + y^2 = r^2$",
      "```"
    ].join("\n");

    const markup = renderToStaticMarkup(createElement(RichFormulaText, { value: md }));
    expect(markup).toContain('role="heading" aria-level="3"');
    expect(markup).toContain("rich-formula-h3");
    expect(markup).toMatch(/<strong>.*动能定理.*<\/strong>/);
    expect(markup).toMatch(/<em>.*机械能守恒.*<\/em>/);
    expect(markup).toContain("<table");
    expect(markup).toContain("katex-html");
    expect(markup).not.toContain("katex-error");
    expect(markup).not.toContain("formula-fallback");
    expect(markup).toContain('href="https://example.com"');
    expect(markup).not.toMatch(/href=["']javascript:/i);
    // GFM table must preserve 3 columns per row without splitting on `|v|` or `\|\vec{a}\|`!
    const bodyRows = markup.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0] ?? "";
    expect(bodyRows.match(/<td\b/g)?.length).toBe(6);
    // Code span and fenced code block stay literal code
    expect(markup).toContain("<code class=\"formula-inline-code\">$a+b$</code>");
    expect(markup).toContain("$x^2 + y^2 = r^2$");
    // snake_case_id must not be italicized
    expect(markup).not.toContain("<em>case</em>");
  });

  it("renders RichFormulaText smoothly under streaming={true} across every 1-char frame without red errors", () => {
    const streamMd = [
      "**步骤 1**：由 $E_k = \\frac{1}{2}mv^2$ 可得：",
      "$$\\begin{aligned} v_0 &= \\sqrt{2gR} \\\\ a &= \\frac{F}{m} \\end{aligned}$$",
      "反应式 $\\ce{2KClO3 ->[\\ce{MnO2}][\\Delta] 2KCl + 3O2 ^}$ 完成。"
    ].join("\n");

    for (let len = 1; len <= streamMd.length; len += 1) {
      const prefix = streamMd.slice(0, len);
      const markup = renderToStaticMarkup(createElement(RichFormulaText, { value: prefix, streaming: true }));
      expect(markup, `katex-error in RichFormulaText streaming len=${len}`).not.toContain("katex-error");
      expect(markup, `formula-fallback in RichFormulaText streaming len=${len}`).not.toContain("formula-fallback");
    }

    const finalMarkup = renderToStaticMarkup(createElement(RichFormulaText, { value: streamMd, streaming: false }));
    expect(finalMarkup).toContain("katex-html");
    expect(finalMarkup).not.toContain("formula-streaming-tail");
    expect(finalMarkup).not.toContain("formula-fallback");
  });

  it("truncates prose safely without slicing inside \\(...\\), \\[...\\], $...$, or $$...$$", () => {
    const withParen = String.raw`第一步求出速度 \(v_0 = \sqrt{\frac{2gR}{3}}\)，然后代入能量方程。`;
    const cutParen = truncateMathSafeProse(withParen, 20);
    expect(cutParen.includes("\\(")).toBe(cutParen.includes("\\)"));

    const withBracket = String.raw`由公式 \[\int_0^{+\infty} e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}\] 得出结论。`;
    const cutBracket = truncateMathSafeProse(withBracket, 22);
    expect(cutBracket.includes("\\[")).toBe(cutBracket.includes("\\]"));
  });
});
