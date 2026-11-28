import { describe, expect, it } from "vitest";
import {
  SAFE_LATEX_BACKSLASH_TOKEN,
  SAFE_LATEX_PROTOCOL_INSTRUCTION,
  decodeSafeLatexTokens,
  findDamagedLatexControlPath,
  hasUnsafeLatexJsonEscape,
  repairLatexJsonEscapes,
  splitFormulaTextBlocks
} from "./formulaProtocol.js";

describe("safe formula protocol", () => {
  it("keeps SAFE_LATEX_PROTOCOL_INSTRUCTION compact (<=130 chars) with all four core constraints", () => {
    expect(SAFE_LATEX_PROTOCOL_INSTRUCTION.length).toBeLessThanOrEqual(130);
    expect(SAFE_LATEX_PROTOCOL_INSTRUCTION).toContain("LaTeX");
    expect(SAFE_LATEX_PROTOCOL_INSTRUCTION).toContain("双反斜杠");
    expect(SAFE_LATEX_PROTOCOL_INSTRUCTION).toContain("$...$");
    expect(SAFE_LATEX_PROTOCOL_INSTRUCTION).toContain("$$...$$");
    expect(SAFE_LATEX_PROTOCOL_INSTRUCTION).toContain("expression");
  });

  it("decodes safe backslash tokens recursively after JSON parsing", () => {
    const decoded = decodeSafeLatexTokens({
      text: `$${SAFE_LATEX_BACKSLASH_TOKEN}frac{1}{2}mv^2$`,
      nested: [{ latex: `${SAFE_LATEX_BACKSLASH_TOKEN}sqrt{gR}` }]
    });
    expect(decoded).toEqual({
      text: String.raw`$\frac{1}{2}mv^2$`,
      nested: [{ latex: String.raw`\sqrt{gR}` }]
    });
  });

  it("detects single JSON escapes that would corrupt LaTeX commands", () => {
    expect(hasUnsafeLatexJsonEscape(String.raw`{"latex":"\right)"}`)).toBe(true);
    expect(hasUnsafeLatexJsonEscape(String.raw`{"latex":"\\right)"}`)).toBe(false);
    expect(hasUnsafeLatexJsonEscape(`{"latex":"${SAFE_LATEX_BACKSLASH_TOKEN}right)"}`)).toBe(false);
  });

  it("repairs model-produced raw LaTeX backslashes locally before JSON parsing", () => {
    const raw = String.raw`{"latex":"\frac{1}{2} + \sqrt{2gh}","text":"换行\\n保留"}`;
    const repaired = repairLatexJsonEscapes(raw);
    expect(repaired.repaired).toBe(true);
    expect(JSON.parse(repaired.json)).toEqual({ latex: String.raw`\frac{1}{2} + \sqrt{2gh}`, text: String.raw`换行\n保留` });
    expect(repairLatexJsonEscapes(String.raw`{"latex":"\\frac{1}{2}"}`).repaired).toBe(false);
  });

  it("detects control-character damage after parsing", () => {
    expect(findDamagedLatexControlPath({ latex: "x=" + "\f" + "rac{1}{2}" })).toBe("$model.latex");
    expect(findDamagedLatexControlPath({ text: "第一行\n第二行" })).toBeNull();
  });

  it("keeps complete inline and display formulas as indivisible blocks", () => {
    const blocks = splitFormulaTextBlocks(String.raw`由能量守恒 $E_k=\frac{1}{2}mv^2$，得到：$$v=\sqrt{2gh}$$`);
    expect(blocks).toEqual([
      { type: "text", value: "由能量守恒 " },
      { type: "math", value: String.raw`E_k=\frac{1}{2}mv^2`, display: false },
      { type: "text", value: "，得到：" },
      { type: "math", value: String.raw`v=\sqrt{2gh}`, display: true }
    ]);
  });

  it("does not partially consume an unmatched formula", () => {
    const source = String.raw`公式 $\frac{1}{2}mv^2 未闭合，后面保持原样`;
    expect(splitFormulaTextBlocks(source)).toEqual([{ type: "text", value: source }]);
  });

  it("repairs physics LaTeX commands via JSON string state machine without breaking valid \\nnot escapes", () => {
    const raw = String.raw`{"latex":"\to \tfrac{1}{2} \tilde{x} \bot \bm{F} \rm{m} \mu \omega \cdot \left( \sin\theta + \cos\theta \right) \vec{v} \dfrac{a}{b}","note":"line1\nnot matching"}`;
    const repaired = repairLatexJsonEscapes(raw);
    expect(repaired.repaired).toBe(true);
    const parsed = JSON.parse(repaired.json) as { latex: string; note: string };
    expect(parsed.latex).toBe(String.raw`\to \tfrac{1}{2} \tilde{x} \bot \bm{F} \rm{m} \mu \omega \cdot \left( \sin\theta + \cos\theta \right) \vec{v} \dfrac{a}{b}`);
    expect(parsed.note).toBe("line1\nnot matching");
  });

  it("skips $$ when searching for a closing inline $ delimiter and still parses following $$...$$ blocks", () => {
    const source = String.raw`未闭合 $a + b 接着独立公式 $$c = d$$`;
    expect(splitFormulaTextBlocks(source)).toEqual([
      { type: "text", value: "未闭合 $a + b 接着独立公式 " },
      { type: "math", value: "c = d", display: true }
    ]);
  });
});
