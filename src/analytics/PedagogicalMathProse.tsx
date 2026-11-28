import { useMemo } from "react";
import {
  translateLeakedAnalyticsKeysAndEnums,
  unescapeAnalyticsLineBreaks
} from "../../shared/analyticsProse";
import { tokenizeFormulaText } from "../../shared/formulaProtocol";
import type { SubjectId } from "../../shared/subjectPacks";
import { Formula, RichFormulaText } from "../Formula";
import { isLikelyFormula, normalizeLatex, renderFormulaHtml } from "../math";

export type PedagogicalToken =
  | { type: "text"; value: string }
  | { type: "math"; value: string; display: boolean }
  | { type: "math-pending"; value: string; display: boolean; raw: string }
  | { type: "code"; value: string; fenced: boolean }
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
    return {
      badge: `${major}-${minor}`,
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
 * 统一复用底层 `normalizeLatex` 将片段内的 Unicode 符号、化学方程式与未加花括号的多字母下标规范化。
 */
export function normalizeInlineFormulaCandidate(rawExpr: string): string {
  return normalizeLatex(rawExpr);
}

const SNAKE_CASE_IDENTIFIER_GLOBAL_RE = /\b[A-Za-z][A-Za-z0-9]{1,}(?:_[A-Za-z0-9]{2,})+\b/g;

/**
 * 严格判定未包裹 $ 的散文切分片段是否应作为行内公式渲染：
 * 仅当剥离 snake_case 标识符后仍包含明确 LaTeX 控制序列（\[a-zA-Z]+）或单字母/希腊数学上下标时触发；
 * 严禁将含 `snake_case_id`、`Part 2 / Unit 3 / well-known / and/or`、`0.40m / 0.1s`、`20 N/m`、`2026/11/28`
 * 的普通散文片段误判为公式！
 */
function hasExplicitUnwrappedLatexSignal(core: string): boolean {
  if (!core) return false;
  if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(core)) return false;
  if (/^(?:https?:\/\/|file:\/\/|[A-Za-z]:\\)/.test(core)) return false;
  const withoutIdentifiers = core.replace(SNAKE_CASE_IDENTIFIER_GLOBAL_RE, "");
  if (/\\[a-zA-Z]+/.test(withoutIdentifiers)) return true;
  // Require a genuine mathematical subscript/superscript (not stray `_` inside multi-letter words)
  return /(?:(?<![A-Za-z0-9_])[A-Za-z\u0391-\u03C9]|\d+|[)\]}])[_^](?:\{[^{}]+\}|[+-]?[A-Za-z0-9])/.test(withoutIdentifiers);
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
    core.endsWith(")")
    && !core.endsWith("\\right)")
    && countUnescapedChar(core, ")") > countUnescapedChar(core, "(")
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
        // 若长片段中混入了特殊字符导致整段 KaTeX 失败，按空白细粒度降级，杜绝裸露反斜杠或红框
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
    /\\(?:ce|pu|text(?:bf|rm|it|sf|tt|up|normal)?|mathrm)\{(?:[^{}]|\{[^{}]*\})*\}/g,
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
 * 将中文多学科教研混排文本解析为安全的文本 / 代码 / 公式 / 换行 Token 序列。
 * 底层完全复用统一词法器 `tokenizeFormulaText` 与三层容错引擎。
 */
export function tokenizePedagogicalProse(
  raw: string,
  options?: { preferFormulaWhenPure?: boolean; streaming?: boolean }
): PedagogicalToken[] {
  if (!raw) return [];
  let text = unescapeAnalyticsLineBreaks(humanizeAnalyticsSchemaLeaks(raw).replace(/\r\n/g, "\n"));

  // 选择题若 A. B. C. D. 挤在同一行，自动拆为独立行以保障阅读清晰度
  if (/(?:^|[\s（(？?。：:])[A][.、．]/.test(text) && /[\s][B][.、．]/.test(text)) {
    text = text.replace(/([^\n])[ \t]+(?=[A-D][.、．]\s*)/g, "$1\n");
  }

  // 若用于标准答案/纯表达式槽位且整体不含中文，优先整式渲染
  if (
    options?.preferFormulaWhenPure
    && !/[\u3400-\u9fff]/.test(text)
    && !text.includes("\n")
    && isLikelyFormula(text)
  ) {
    const prepared = normalizeInlineFormulaCandidate(text);
    if (renderFormulaHtml(prepared, false)) {
      return [{ type: "math", value: prepared, display: false }];
    }
  }

  const lexTokens = tokenizeFormulaText(text, { streaming: options?.streaming });
  const tokens: PedagogicalToken[] = [];

  for (const tok of lexTokens) {
    if (tok.type === "math") {
      const prepared = normalizeInlineFormulaCandidate(tok.value);
      if (renderFormulaHtml(prepared, tok.display)) {
        tokens.push({ type: "math", value: prepared, display: tok.display });
      } else {
        tokens.push(...splitUnwrappedTextBlock(tok.value));
      }
    } else if (tok.type === "math-pending") {
      tokens.push({ type: "math-pending", value: tok.value, display: tok.display, raw: tok.raw });
    } else if (tok.type === "code") {
      tokens.push({ type: "code", value: tok.value, fenced: tok.fenced });
    } else {
      tokens.push(...splitUnwrappedTextBlock(tok.value));
    }
  }

  return tokens;
}

export interface PedagogicalMathProseProps {
  value: string;
  className?: string;
  inline?: boolean;
  preferFormulaWhenPure?: boolean;
  /** 可选开启安全 Markdown + LaTeX 混排渲染 */
  markdown?: boolean;
  /** 可选开启流式输出平滑过渡 */
  streaming?: boolean;
  subject?: SubjectId;
}

/**
 * 专用于中文多学科教研混排段落的高可靠公式+散文渲染组件。
 */
export function PedagogicalMathProse({
  value,
  className = "",
  inline = false,
  preferFormulaWhenPure = false,
  markdown = false,
  streaming = false,
  subject
}: PedagogicalMathProseProps) {
  if (markdown) {
    const humanized = humanizeAnalyticsSchemaLeaks(value ?? "");
    return (
      <RichFormulaText
        value={humanized}
        className={`pedagogical-math-prose${className ? ` ${className}` : ""}`}
        inline={inline}
        streaming={streaming}
        subject={subject}
        detectUnwrappedLatex
      />
    );
  }

  const tokens = useMemo(
    () => tokenizePedagogicalProse(value, { preferFormulaWhenPure, streaming }),
    [value, preferFormulaWhenPure, streaming]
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
        if (tok.type === "math-pending") {
          return (
            <span key={idx} className={`formula-streaming-tail${!inline && tok.display ? " display" : ""}`}>
              {tok.raw}
            </span>
          );
        }
        if (tok.type === "code") {
          return tok.fenced && !inline
            ? <pre key={idx} className="rich-formula-code-block"><code>{tok.value}</code></pre>
            : <code key={idx} className="formula-inline-code">{tok.value}</code>;
        }
        return <span key={idx} className="math-text-copy">{tok.value}</span>;
      })}
    </span>
  );
}

/**
 * 拆解黑板板书对比式（boardContrastLatex）：
 * 剥离外层多余 $$ / \[...\]，自动识别多组 $$...$$ $$...$$ 或 \\[4pt] / \\ 换行，
 * 同时保护 `\begin{cases|pmatrix|bmatrix|vmatrix|matrix|array}...\end{...}` 内部换行不被劈散。
 */
export function splitChalkboardLines(raw: string): string[] {
  if (!raw) return [];
  let normalized = humanizeAnalyticsSchemaLeaks(raw)
    .replace(/\r\n/g, "\n")
    // 将连续并排的 $$...$$ $$...$$ 或 \[...\] \[...\] 拆成独立板书行
    .replace(/\$\$\s*\$\$/g, "\n")
    .replace(/\\\]\s*\\\[/g, "\n");

  // 保护不可拆行的结构化矩阵/分段函数环境
  const protectedEnvs: string[] = [];
  normalized = normalized.replace(
    /\\begin\{(cases|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|array)\}[\s\S]*?\\end\{\1\}/g,
    (match) => {
      const idx = protectedEnvs.push(match) - 1;
      return `\uE400${idx}\uE401`;
    }
  );

  const restore = (line: string) =>
    line.replace(/\uE400(\d+)\uE401/g, (_m, idxStr: string) => protectedEnvs[Number(idxStr)] ?? "");

  const rawLines = normalized
    // 识别 LaTeX 行间换行 \\[4pt] 或 \\（兼容后跟字母变量如 \\[4pt]v_B^2 或 \\\text{正：}，同时不误拆双转义命令如 \\frac）
    .split(/\\\\\s*\[[^\]]*\]|\\\\(?=\s*(?:\\|[^A-Za-z\\]|[A-Za-z](?![A-Za-z])|$))|\n/g)
    .map((line) =>
      restore(line)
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
