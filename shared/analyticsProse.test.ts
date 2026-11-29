import { describe, expect, it } from "vitest";
import {
  extractSafeLatexProcessQuote,
  sanitizeShortTagDisplay,
  stripAuditDisclaimerJargon,
  stripModelBoilerplatePrefix,
  translateLeakedAnalyticsKeysAndEnums,
  truncateMathSafeProse,
  unescapeAnalyticsLineBreaks
} from "./analyticsProse.js";

import { renderOfflineFormulaHtml } from "./formulaNormalizer.js";

describe("shared/analyticsProse pure prose & math-safe utilities", () => {
  it("converts single-decimal 0.x ratios and leaked camelCase/enum identifiers into Chinese", () => {
    expect(translateLeakedAnalyticsKeysAndEnums("本问得分率 0.5，满分率0.0，做对率为 0.8")).toBe(
      "本问得分率 50.0%，满分率 0.0%，做对率为 80.0%"
    );
    expect(translateLeakedAnalyticsKeysAndEnums("graph_physics_translation")).toBe(
      "函数图像斜率/截距/面积物理转化"
    );
    expect(translateLeakedAnalyticsKeysAndEnums("masteryRate=0.25, wroteWrongCount=18")).toBe(
      "做对率 25.0%, 写错 18 人"
    );
    expect(stripModelBoilerplatePrefix("解答题：本题主要考察动量守恒")).toBe("本题主要考察动量守恒");
    expect(stripAuditDisclaimerJargon("这是另一种口径。另看全班逐卷归纳，5人漏写负号。")).toBe("5人漏写负号。");
  });

  it("unescapes \\nE. option breaks without breaking LaTeX commands like \\neq or \\nu", () => {
    const raw = String.raw`A. 甲\nB. 乙\nC. 丙\nD. 丁\nE. 戊，且 $a \neq 0, \nu = 5\text{Hz}$`;
    const unescaped = unescapeAnalyticsLineBreaks(raw);
    expect(unescaped).toContain("\nE. 戊");
    expect(unescaped).toContain(String.raw`\neq`);
    expect(unescaped).toContain(String.raw`\nu`);
  });

  it("extracts brace-balanced LaTeX process quotes and repairs unbalanced braces cleanly", () => {
    const brokenOpen = String.raw`h_2 = \frac{1}{2`;
    const repairedOpen = extractSafeLatexProcessQuote(brokenOpen, 150);
    expect(repairedOpen).toBe(String.raw`h_2 = \frac{1}{2}`);

    const brokenExtraClose = String.raw`F = ma}} + mg`;
    const repairedClose = extractSafeLatexProcessQuote(brokenExtraClose, 150);
    expect(repairedClose).toBe("F = ma + mg");

    const brokenDollar = String.raw`$v_B = \sqrt{2gR}`;
    const repairedDollar = extractSafeLatexProcessQuote(brokenDollar, 150);
    expect(repairedDollar).not.toContain("$");
    expect(repairedDollar).toContain(String.raw`\sqrt{2gR}`);

    const longNoComma = String.raw`F_N - mg = m \frac{v_B^2}{R} = 2mg + 3mg + 4mg + 5mg + 6mg + 7mg`;
    const cutSoft = extractSafeLatexProcessQuote(longNoComma, 35);
    expect(cutSoft.length).toBeLessThanOrEqual(35);
    expect(cutSoft).toContain(String.raw`\frac{v_B^2}{R}`);
  });

  it("truncates prose without EVER slicing inside $...$, {...}, or LaTeX commands", () => {
    const prose = "学生在计算 $v_B = \\sqrt{\\mu_0 g x_0}$ 时忽略了变摩擦力的线性均值系数。";
    const truncated = truncateMathSafeProse(prose, 22);
    // Count `$` must stay even (never cut inside `$...$`)
    const dollarCount = (truncated.match(/\$/g) ?? []).length;
    expect(dollarCount % 2).toBe(0);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncated).not.toContain("$v_B = \\sqrt");

    const leadingMath = "$v_B = \\sqrt{\\frac{3\\mu_0 g x_0}{2}}$ 是关键步骤";
    const keptSpan = truncateMathSafeProse(leadingMath, 20);
    expect((keptSpan.match(/\$/g) ?? []).length % 2).toBe(0);
    expect(keptSpan).toContain("$v_B = \\sqrt{\\frac{3\\mu_0 g x_0}{2}}$");
  });

  it("sanitizes short tag displays without leaving raw dollar signs, \\mathrm units, or leaked enums", () => {
    expect(sanitizeShortTagDisplay("blank_abandoned类：theta漏写")).toBe("未动笔空白放弃：θ漏写");
    expect(sanitizeShortTagDisplay("same_score_divergence")).toBe("同分异因对照");
    expect(sanitizeShortTagDisplay("deep_cognitive")).toBe("深层概念与建模缺陷");
    expect(sanitizeShortTagDisplay("insufficient_evidence")).toBe("证据不足暂不归因");
    expect(sanitizeShortTagDisplay(String.raw`误算为 $14\mathrm{N}$ 或 14\mathrm{N}`)).toBe("误算为 14 N 或 14 N");
  });

  it("splits multi-line LaTeX line breaks like \\\\[4pt] cleanly in offline MathML export without leaking [4pt]", () => {
    const rendered = renderOfflineFormulaHtml(String.raw`a = \frac{\Delta x}{T^2} \\[4pt] F = ma`);
    expect(rendered).toContain("<br/>");
    expect(rendered).not.toContain("[4pt]");
    expect(rendered).not.toContain("\\\\");
  });

  it("translates Deep Diagnosis V3 internal enums and camelCase keys with zero leaks", () => {
    const leaked =
      "blindspotType=same_score_different_cause，category=surface_execution，verdict=refined，recordId与fisherPValue待核验，needs_review 3份";
    const cleaned = translateLeakedAnalyticsKeysAndEnums(leaked);
    expect(cleaned).not.toMatch(
      /\b(?:same_score_different_cause|surface_execution|blindspotType|recordId|fisherPValue|needs_review|verdict)\b/
    );
    expect(cleaned).toContain("同分异因隐性分层");
    expect(cleaned).toContain("表层执行与规范失误");
    expect(cleaned).toContain("反例修正后确立");
    expect(cleaned).toContain("待人工复核");
  });
});
