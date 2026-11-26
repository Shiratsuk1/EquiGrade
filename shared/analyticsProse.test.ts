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

  it("sanitizes short tag displays without leaving raw dollar signs or leaked enums", () => {
    expect(sanitizeShortTagDisplay("blank_abandoned类：theta漏写")).toBe("未动笔空白放弃：θ漏写");
  });
});
