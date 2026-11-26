import { useMemo } from "react";
import {
  translateLeakedAnalyticsKeysAndEnums,
  unescapeAnalyticsLineBreaks
} from "../../shared/analyticsProse";
import { splitFormulaTextBlocks } from "../../shared/formulaProtocol";
import { Formula } from "../Formula";
import { isLikelyFormula, renderFormulaHtml } from "../math";

export type PedagogicalToken =
  | { type: "text"; value: string }
  | { type: "math"; value: string; display: boolean }
  | { type: "newline" };

/**
 * 面向教师展示层的模式枚举与统计键名净化器：
 * 统一复用 shared/analyticsProse.ts 的单点清洗逻辑，避免前后端规则漂移，严守「零机器黑话」红线。
 */
export function humanizeAnalyticsSchemaLeaks(raw: string): string {
  if (!raw) return "";
  return translateLeakedAnalyticsKeysAndEnums(raw).replace(/(\d+)\.0%/g, "$1%");
}

/**
 * 提取干净的小问序号徽章与不重复的主标题，彻底杜绝 sub_1、sub_2_1、2_1 等内部 ID 裸露。
 */
export function formatSubquestionHeading(
  rawTitle: string,
  index0: number
): { badge: string; displayTitle: string } {
  const fallbackBadge = `Q${index0 + 1}`;
  const trimmed = rawTitle.trim();
  if (!trimmed || /^(?:sub[_-]?)?\d+(?:[_-]\d+)*$/i.test(trimmed)) {
    return { badge: fallbackBadge, displayTitle: `第 ${index0 + 1} 小问` };
  }

  // 匹配 "第(1)问..." / "第(2)小问第1空..."
  const cnWrapped = trimmed.match(
    /^第\s*[（(]?(\d+)[)）]?\s*(?:小?问|题)?\s*(?:第\s*(\d+)\s*空|[（(](\d+)[)）]|([①②③④⑤⑥]))?\s*[:：.、．\-—]?\s*(.*)$/
  );
  if (cnWrapped) {
    const major = cnWrapped[1];
    const minor = cnWrapped[2] || cnWrapped[3] || cnWrapped[4] || "";
    const rest = (cnWrapped[5] ?? "").trim();
    const badge = minor
      ? (/^[①②③④⑤⑥]$/.test(minor) ? `(${major})${minor}` : `(${major})-${minor}`)
      : `(${major})`;
    return {
      badge,
      displayTitle: rest || `第 ${major}${minor ? `-${minor}` : ""} 问`
    };
  }

  // 匹配 "(1) xxx" / "（2）① xxx" / "(2)-1 xxx"
  const parenHead = trimmed.match(
    /^[（(](\d+)[)）]\s*(?:[-—·]?\s*(?:[（(](\d+)[)）]|([①②③④⑤⑥])|第\s*(\d+)\s*空|(\d+)(?=[\s:：.、．])))?\s*[:：.、．]?\s*(.*)$/
  );
  if (parenHead) {
    const major = parenHead[1];
    const minor = parenHead[2] || parenHead[3] || parenHead[4] || parenHead[5] || "";
    const rest = (parenHead[6] ?? "").trim();
    const badge = minor
      ? (/^[①②③④⑤⑥]$/.test(minor) ? `(${major})${minor}` : `(${major})-${minor}`)
      : `(${major})`;
    return {
      badge,
      displayTitle: rest || `第 ${major}${minor ? `-${minor}` : ""} 问`
    };
  }

  // 匹配 "2-① xxx" / "2-1 xxx" / "2_1 xxx"
  const compoundNum = trimmed.match(
    /^(?:sub[_-]?)?(\d+)\s*[-_—]\s*([①②③④⑤⑥]|\(\d+\)|\d+)\s*[:：.、．]?\s*(.*)$/i
  );
  if (compoundNum) {
    const major = compoundNum[1];
    const minor = compoundNum[2].replace(/[()]/g, "");
    const rest = (compoundNum[3] ?? "").trim();
    const sep = /^[①②③④⑤⑥]$/.test(minor) ? "-" : "-";
    return {
      badge: `${major}${sep}${minor}`,
      displayTitle: rest || `第 ${major}-${minor} 问`
    };
  }

  // 匹配 "① xxx"
  const circled = trimmed.match(/^([①②③④⑤⑥⑦⑧])\s*[:：.、．]?\s*(.*)$/);
  if (circled) {
    return {
      badge: circled[1],
      displayTitle: (circled[2] ?? "").trim() || `第 ${index0 + 1} 空`
    };
  }

  // 匹配 "1. xxx" / "1、xxx"
  const numbered = trimmed.match(/^(\d+)[.、．]\s*(.*)$/);
  if (numbered) {
    return {
      badge: `(${numbered[1]})`,
      displayTitle: (numbered[2] ?? "").trim() || `第 ${numbered[1]} 问`
    };
  }

  return { badge: fallbackBadge, displayTitle: trimmed };
}

export function formatSubquestionBadge(rawTitle: string, index0: number): string {
  return formatSubquestionHeading(rawTitle, index0).badge;
}

export function formatStepBadge(pointId: string, index0: number): string {
  const cleaned = pointId.trim();
  if (/^\d+(?:-\d+)?$/.test(cleaned)) {
    return `步骤 ${cleaned}`;
  }
  const trailingDigits = cleaned.match(/(\d+(?:[_-]\d+)*)$/);
  if (trailingDigits) {
    return `步骤 ${trailingDigits[1].replaceAll("_", "-")}`;
  }
  return `步骤 ${index0 + 1}`;
}

/**
 * 将片段内的常见物理 Unicode 符号与未加花括号的多字母下标规范化为标准 LaTeX，
 * 同时保护 \text{...} 与 \mathrm{...} 内部文本不被误改。
 */
export function normalizeInlineFormulaCandidate(rawExpr: string): string {
  const protectedGroups: string[] = [];
  let expr = rawExpr.replace(
    /\\(?:text(?:bf|rm|it|sf|tt|normal)?|mathrm)\{(?:[^{}]|\{[^{}]*\})*\}/g,
    (match) => {
      const idx = protectedGroups.push(match) - 1;
      return `\uE010${idx}\uE011`;
    }
  );

  expr = expr
    .replace(/Δ/g, "\\Delta ")
    .replace(/μ/g, "\\mu ")
    .replace(/θ/g, "\\theta ")
    .replace(/α/g, "\\alpha ")
    .replace(/β/g, "\\beta ")
    .replace(/γ/g, "\\gamma ")
    .replace(/ω/g, "\\omega ")
    .replace(/π/g, "\\pi ")
    .replace(/λ/g, "\\lambda ")
    .replace(/ρ/g, "\\rho ")
    .replace(/σ/g, "\\sigma ")
    .replace(/φ/g, "\\phi ")
    .replace(/ε/g, "\\varepsilon ")
    .replace(/η/g, "\\eta ")
    .replace(/(?<!\^\{)\\?°|(?<!\^\{)°/g, "^{\\circ}")
    .replace(/⇒/g, "\\Rightarrow ")
    .replace(/→/g, "\\to ")
    .replace(/∝/g, "\\propto ")
    .replace(/≠/g, "\\neq ")
    .replace(/≤/g, "\\le ")
    .replace(/≥/g, "\\ge ")
    .replace(/±/g, "\\pm ")
    .replace(/÷/g, "\\div ")
    .replace(/½/g, "\\frac{1}{2}")
    // 修正物理量常见的未加花括号双字母大写下标，如 y_BC -> y_{BC}、v_By -> v_{By}
    .replace(/_([A-Z][A-Za-z0-9]{1,2})(?![A-Za-z0-9}])/g, "_{$1}");

  return expr.replace(/\uE010(\d+)\uE011/g, (_m, idx: string) => protectedGroups[Number(idx)] ?? "");
}

/**
 * 严格判定未包裹 $ 的散文切分片段是否应作为行内公式渲染：
 * 仅当包含明确 LaTeX 控制序列（\[a-zA-Z]+）或上下标（[_^]）时触发；
 * 严禁将不含 \ 且不含 _/^ 的普通斜杠文本（如 "0.40m / 0.1s"、"20 N/m"）送入分式渲染！
 */
function hasExplicitUnwrappedLatexSignal(core: string): boolean {
  if (!core) return false;
  // 排除纯英文下划线标识符（如 snake_case）
  if (/^[a-z]{3,}(?:_[a-z]{3,})+$/i.test(core)) return false;
  return /\\[a-zA-Z]+|[_^]/.test(core);
}

function countUnescapedChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === "\\" && i + 1 < str.length) {
      i += 1;
      continue;
    }
    if (str[i] === ch) count += 1;
  }
  return count;
}

function emitUnwrappedSegment(tokens: PedagogicalToken[], segment: string): void {
  if (!segment) return;

  // 1. 剥离前导空白与题号/选项引导符（如 "A. "、"(1) "、"① "），避免选项字母被并入数学斜体
  const leadMatch = segment.match(
    /^(\s*(?:(?:\([1-9]\d*\)(?![*/^]))|[①②③④⑤⑥⑦⑧]|[A-D][.、．]\s+|\b[A-D][.、．](?=\\))?\s*)/
  );
  let prefix = leadMatch?.[1] ?? "";
  let rest = segment.slice(prefix.length);

  // 2. 剥离尾部空白与普通英文句读标点
  const trailMatch = rest.match(/([,.;:?!\s]*)$/);
  let suffix = trailMatch?.[1] ?? "";
  let core = rest.slice(0, rest.length - suffix.length);

  // 3. 平衡因中文标点切分（如 "A(0，10.00\mathrm{cm})"）留下的悬空半括号
  while (core.startsWith("(") && countUnescapedChar(core, "(") > countUnescapedChar(core, ")")) {
    prefix += "(";
    core = core.slice(1);
  }
  while (
    core.endsWith(")") &&
    !core.endsWith("\\right)") &&
    countUnescapedChar(core, ")") > countUnescapedChar(core, "(")
  ) {
    suffix = `)${suffix}`;
    core = core.slice(0, -1);
  }

  if (prefix) tokens.push({ type: "text", value: prefix });

  if (core) {
    if (hasExplicitUnwrappedLatexSignal(core)) {
      const prepared = normalizeInlineFormulaCandidate(core);
      if (renderFormulaHtml(prepared, false)) {
        tokens.push({ type: "math", value: prepared, display: false });
      } else {
        // 若长片段中混入了特殊字符导致整段 KaTeX 失败，按空白细粒度降级，杜绝裸露反斜杠或「原文」红框
        const subParts = core.split(/(\s+)/g);
        if (subParts.length > 1) {
          for (const sp of subParts) {
            if (!sp) continue;
            if (/^\s+$/.test(sp)) {
              tokens.push({ type: "text", value: sp });
            } else if (hasExplicitUnwrappedLatexSignal(sp)) {
              const subPrepared = normalizeInlineFormulaCandidate(sp);
              if (renderFormulaHtml(subPrepared, false)) {
                tokens.push({ type: "math", value: subPrepared, display: false });
              } else {
                tokens.push({ type: "text", value: sp });
              }
            } else {
              tokens.push({ type: "text", value: sp });
            }
          }
        } else {
          tokens.push({ type: "text", value: core });
        }
      }
    } else {
      tokens.push({ type: "text", value: core });
    }
  }

  if (suffix) tokens.push({ type: "text", value: suffix });
}

function splitUnwrappedTextBlock(rawBlock: string): PedagogicalToken[] {
  const protectedGroups: string[] = [];
  const masked = rawBlock.replace(
    /\\(?:text(?:bf|rm|it|sf|tt|normal)?|mathrm)\{(?:[^{}]|\{[^{}]*\})*\}/g,
    (match) => {
      const idx = protectedGroups.push(match) - 1;
      return `\uE000${idx}\uE001`;
    }
  );

  const restore = (val: string) =>
    val.replace(/\uE000(\d+)\uE001/g, (_m, idx: string) => protectedGroups[Number(idx)] ?? "");

  const tokens: PedagogicalToken[] = [];
  const boundaryPattern = /([\u3400-\u9fff\u3040-\u30ff]+|[，。；：、！？“”‘’「」『』【】（）《》—…]|\r?\n)/g;
  let cursor = 0;
  let braceScanPos = 0;
  let braceDepth = 0;

  for (const match of masked.matchAll(boundaryPattern)) {
    const matchIndex = match.index ?? 0;
    while (braceScanPos < matchIndex) {
      if (masked[braceScanPos] === "\\" && braceScanPos + 1 < matchIndex) {
        braceScanPos += 2;
        continue;
      }
      if (masked[braceScanPos] === "{") braceDepth += 1;
      else if (masked[braceScanPos] === "}") braceDepth = Math.max(0, braceDepth - 1);
      braceScanPos += 1;
    }
    if (braceDepth > 0) continue;

    if (matchIndex > cursor) {
      emitUnwrappedSegment(tokens, restore(masked.slice(cursor, matchIndex)));
    }
    const sep = match[0];
    if (sep === "\n" || sep === "\r\n") {
      tokens.push({ type: "newline" });
    } else {
      tokens.push({ type: "text", value: restore(sep) });
    }
    cursor = matchIndex + sep.length;
  }

  if (cursor < masked.length) {
    emitUnwrappedSegment(tokens, restore(masked.slice(cursor)));
  }

  return tokens;
}

/**
 * 将中文物理教研混排文本解析为安全的文本 / 公式 / 换行 Token 序列。
 */
export function tokenizePedagogicalProse(
  raw: string,
  options?: { preferFormulaWhenPure?: boolean }
): PedagogicalToken[] {
  if (!raw) return [];
  let text = unescapeAnalyticsLineBreaks(humanizeAnalyticsSchemaLeaks(raw).replace(/\r\n/g, "\n"));

  // 选择题若 A. B. C. D. 挤在同一行，自动拆为独立行以保障阅读清晰度
  if (/(?:^|[\s（(？?。：:])[A][.、．]/.test(text) && /[\s][B][.、．]/.test(text)) {
    text = text.replace(/([^\n])[ \t]+(?=[A-D][.、．]\s*)/g, "$1\n");
  }

  // 若用于标准答案/纯表达式槽位且整体不含中文，优先整式渲染
  if (
    options?.preferFormulaWhenPure &&
    !/[\u3400-\u9fff]/.test(text) &&
    !text.includes("\n") &&
    isLikelyFormula(text)
  ) {
    const prepared = normalizeInlineFormulaCandidate(text);
    if (renderFormulaHtml(prepared, false)) {
      return [{ type: "math", value: prepared, display: false }];
    }
  }

  const explicitBlocks = splitFormulaTextBlocks(text);
  const tokens: PedagogicalToken[] = [];

  for (const block of explicitBlocks) {
    if (block.type === "math") {
      const prepared = normalizeInlineFormulaCandidate(block.value);
      if (renderFormulaHtml(prepared, block.display)) {
        tokens.push({ type: "math", value: prepared, display: block.display });
      } else {
        tokens.push(...splitUnwrappedTextBlock(block.value));
      }
    } else {
      tokens.push(...splitUnwrappedTextBlock(block.value));
    }
  }

  return tokens;
}

/**
 * 专用于中文物理教研混排段落的高可靠公式+散文渲染组件。
 */
export function PedagogicalMathProse({
  value,
  className = "",
  inline = false,
  preferFormulaWhenPure = false
}: {
  value: string;
  className?: string;
  inline?: boolean;
  preferFormulaWhenPure?: boolean;
}) {
  const tokens = useMemo(
    () => tokenizePedagogicalProse(value, { preferFormulaWhenPure }),
    [value, preferFormulaWhenPure]
  );

  return (
    <span className={`pedagogical-math-prose${className ? ` ${className}` : ""}`}>
      {tokens.map((tok, idx) => {
        if (tok.type === "newline") {
          return inline ? <span key={idx}> </span> : <br key={idx} />;
        }
        if (tok.type === "math") {
          return <Formula key={idx} value={tok.value} display={inline ? false : tok.display} />;
        }
        return <span key={idx} className="math-text-copy">{tok.value}</span>;
      })}
    </span>
  );
}

/**
 * 拆解黑板板书对比式（boardContrastLatex）：
 * 剥离外层多余 $$ / \[...\]，自动识别多组 $$...$$ $$...$$ 或 \\[4pt] / \\ 换行，
 * 逐行清晰渲染在深绿黑板上。
 */
export function splitChalkboardLines(raw: string): string[] {
  if (!raw) return [];
  const normalized = humanizeAnalyticsSchemaLeaks(raw)
    .replace(/\r\n/g, "\n")
    // 将连续并排的 $$...$$ $$...$$ 或 \[...\] \[...\] 拆成独立板书行
    .replace(/\$\$\s*\$\$/g, "\n")
    .replace(/\\\]\s*\\\[/g, "\n");

  const rawLines = normalized
    // 识别 LaTeX 行间换行 \\[4pt] 或 \\（兼容后跟字母变量如 \\[4pt]v_B^2 或 \\\text{正：}，同时不误拆双转义命令如 \\frac）
    .split(/\\\\\s*\[[^\]]*\]|\\\\(?=\s*(?:\\|[^A-Za-z\\]|[A-Za-z](?![A-Za-z])|$))|\n/g)
    .map((line) =>
      line
        .trim()
        .replace(/^\[(?:\s*-?\d+(?:\.\d+)?\s*(?:pt|em|ex|mm|cm|px)\s*)\]\s*/i, "")
        .replace(/^\$\$|\$\$$/g, "")
        .replace(/^\\\[|\\\]$/g, "")
        .replace(/^\$|\$$/g, "")
        .trim()
    )
    .filter(Boolean);

  return rawLines;
}

export function ChalkboardFormula({ value }: { value: string }) {
  const lines = useMemo(() => splitChalkboardLines(value), [value]);
  if (lines.length === 0) return null;

  return (
    <div className="chalkboard-lines">
      {lines.map((line, idx) => {
        const prepared = normalizeInlineFormulaCandidate(line);
        if (renderFormulaHtml(prepared, false)) {
          return (
            <div key={idx} className="chalkboard-line">
              <Formula value={prepared} display={false} />
            </div>
          );
        }
        const cleanedProse = line
          .replace(/\\qquad\b/g, "  ")
          .replace(/\\quad\b/g, " ")
          .replace(/\\[,;!]/g, " ")
          .replace(/\\ /g, " ");
        return (
          <div key={idx} className="chalkboard-line">
            <PedagogicalMathProse value={cleanedProse} />
          </div>
        );
      })}
    </div>
  );
}
