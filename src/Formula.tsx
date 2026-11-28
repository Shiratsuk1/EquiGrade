import { Fragment, useMemo, type ReactNode } from "react";
import { unescapeAnalyticsLineBreaks } from "../shared/analyticsProse";
import {
  splitFormulaTextBlocks,
  tokenizeFormulaText,
  type FormulaToken
} from "../shared/formulaProtocol";
import {
  parseRichFormulaAst,
  type RichBlockNode,
  type RichInlineNode
} from "../shared/richFormulaAst";
import { getSubjectPack, type SubjectId } from "../shared/subjectPacks";
import { isLikelyFormula, renderFormulaHtml, renderFormulaResult } from "./math";

type InlineSegment =
  | { type: "text"; value: string }
  | { type: "math"; value: string; display: boolean }
  | { type: "math-pending"; value: string; display: boolean; raw: string }
  | { type: "code"; value: string; fenced: boolean; lang?: string };

function containsCjk(value: string): boolean {
  return /[\u3400-\u9fff\u3040-\u30ff]/.test(value);
}

function removeLatexTextBlocks(value: string): string {
  return value.replace(/\\(?:ce|pu|mathrm|text(?:bf|rm|it|sf|tt|up|normal)?)\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
}

function canRenderAsWholeFormula(value: string, autoDetectInlineFormula = true): boolean {
  const text = value.trim();
  if (!text || text.length > 2400 || !isLikelyFormula(text, { autoDetectInlineFormula })) return false;
  // Chinese labels inside \text{...}, \ce{...}, or subscripts like `S_{刹3}` are valid LaTeX.
  const withoutFormulaGroups = removeLatexTextBlocks(text).replace(/\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  return !containsCjk(withoutFormulaGroups) && Boolean(renderFormulaHtml(text));
}

function canRenderAsMixedFormula(value: string, autoDetectInlineFormula = true): boolean {
  const text = value.trim();
  if (!isLikelyFormula(text, { autoDetectInlineFormula })) return false;
  const hasStrongMathSignal = /\\[a-zA-Z]+|[=^_+*/<>]|√|^[(\[].*,.*[)\]]$|\{\s*[+-]?\d|(?<![A-Za-z])[A-Za-z]\d|\d\s*[a-z](?![a-z]{2,})/.test(text);
  return hasStrongMathSignal && canRenderAsWholeFormula(text, autoDetectInlineFormula);
}

const SNAKE_CASE_IDENTIFIER_GLOBAL_RE = /\b[A-Za-z][A-Za-z0-9]{1,}(?:_[A-Za-z0-9]{2,})+\b/g;

function hasConservativeUnwrappedLatexSignal(core: string): boolean {
  if (!core) return false;
  if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(core)) return false;
  if (/^(?:https?:\/\/|file:\/\/|[A-Za-z]:\\)/.test(core)) return false;
  const withoutIdentifiers = core.replace(SNAKE_CASE_IDENTIFIER_GLOBAL_RE, "");
  if (/\\[A-Za-z]+/.test(withoutIdentifiers)) return true;
  return /(?:(?<![A-Za-z0-9_])[A-Za-z\u0391-\u03C9]|\d+|[)\]}])[_^](?:\{[^{}]+\}|[+-]?[A-Za-z0-9])/.test(withoutIdentifiers);
}

function restoreProtectedText(value: string, protectedBlocks: string[]): string {
  return value.replace(/\uE000(\d+)\uE001/g, (_, index: string) => protectedBlocks[Number(index)] ?? "");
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

function appendFormulaCandidate(
  parts: InlineSegment[],
  value: string,
  protectedBlocks: string[],
  autoDetectInlineFormula: boolean,
  conservativeOnly: boolean
): void {
  if (!value) return;
  const restored = restoreProtectedText(value, protectedBlocks);
  const leading = restored.match(/^\s*/)?.[0] ?? "";
  const trailing = restored.match(/\s*$/)?.[0] ?? "";
  let core = restored.slice(leading.length, restored.length - trailing.length);
  let prefix = leading;
  let suffix = trailing;

  if (conservativeOnly) {
    // Peel list/option markers (`A. `, `(1) `) and trailing ASCII punctuation before testing unwrapped LaTeX
    const leadMarker = /^(?:(?:\([1-9]\d*\)(?![*/^]))|[①②③④⑤⑥⑦⑧]|[A-D][.、．]\s+)/.exec(core);
    if (leadMarker) {
      prefix += leadMarker[0];
      core = core.slice(leadMarker[0].length);
    }
    const trailPunct = /[,.;:?!]+$/.exec(core);
    if (trailPunct) {
      suffix = `${trailPunct[0]}${suffix}`;
      core = core.slice(0, core.length - trailPunct[0].length);
    }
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
  }

  if (prefix) parts.push({ type: "text", value: prefix });
  if (core) {
    const shouldUpgrade = conservativeOnly
      ? hasConservativeUnwrappedLatexSignal(core) && Boolean(renderFormulaHtml(core, false))
      : canRenderAsMixedFormula(core, autoDetectInlineFormula);
    parts.push(shouldUpgrade
      ? { type: "math", value: core, display: false }
      : { type: "text", value: core });
  }
  if (suffix) parts.push({ type: "text", value: suffix });
}

function splitMixedFormulaText(
  value: string,
  autoDetectInlineFormula: boolean,
  conservativeOnly = false
): InlineSegment[] {
  const protectedBlocks: string[] = [];
  const masked = value.replace(
    /\\(?:ce|pu|mathrm|text(?:bf|rm|it|sf|tt|up|normal)?)\{(?:[^{}]|\{[^{}]*\})*\}/g,
    (match) => {
      const index = protectedBlocks.push(match) - 1;
      return `\uE000${index}\uE001`;
    }
  );
  const parts: InlineSegment[] = [];
  const boundaryPattern = conservativeOnly
    ? /([\u3400-\u9fff\u3040-\u30ff]+|[，。；：、！？“”‘’「」『』【】（）《》—…]|\r?\n)/g
    : /([\u3400-\u9fff\u3040-\u30ff]+|[，。；：、！？]|[;:])/g;
  let cursor = 0;
  let braceScanPos = 0;
  let braceDepth = 0;

  for (const match of masked.matchAll(boundaryPattern)) {
    const index = match.index ?? 0;
    while (braceScanPos < index) {
      const ch = masked[braceScanPos];
      if (ch === "\\" && braceScanPos + 1 < index) {
        braceScanPos += 2;
        continue;
      }
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      braceScanPos += 1;
    }
    if (braceDepth > 0) continue;
    appendFormulaCandidate(
      parts,
      masked.slice(cursor, index),
      protectedBlocks,
      autoDetectInlineFormula,
      conservativeOnly
    );
    parts.push({ type: "text", value: restoreProtectedText(match[0], protectedBlocks) });
    cursor = index + match[0].length;
  }
  appendFormulaCandidate(
    parts,
    masked.slice(cursor),
    protectedBlocks,
    autoDetectInlineFormula,
    conservativeOnly
  );

  return parts.length ? parts : [{ type: "text", value }];
}

export interface FormulaProps {
  value: string;
  display?: boolean;
  auto?: boolean;
  className?: string;
  subject?: SubjectId;
  autoDetectInlineFormula?: boolean;
  /** When true, unclosed/incomplete streaming math renders softly instead of fallback chrome */
  streaming?: boolean;
}

export function Formula({
  value,
  display = false,
  auto = false,
  className = "",
  subject,
  autoDetectInlineFormula,
  streaming = false
}: FormulaProps) {
  const safeValue = typeof value === "string" ? value : "";
  const effectiveAutoDetect =
    autoDetectInlineFormula ?? (subject ? getSubjectPack(subject).rendererPolicy.autoDetectInlineFormula : true);
  const shouldRender = !auto || isLikelyFormula(safeValue, { autoDetectInlineFormula: effectiveAutoDetect });
  const result = useMemo(
    () => (shouldRender ? renderFormulaResult(safeValue, display) : null),
    [display, shouldRender, safeValue]
  );

  if (!shouldRender) return <span className={className}>{safeValue}</span>;

  if (!result?.html) {
    if (streaming) {
      return (
        <span className={`formula-streaming-tail${display ? " display" : ""}${className ? ` ${className}` : ""}`}>
          {safeValue}
        </span>
      );
    }
    return (
      <span
        className={`formula-fallback${display ? " display" : ""}${className ? ` ${className}` : ""}`}
        title={safeValue}
        aria-label={safeValue}
      >
        {result?.fallbackText ?? safeValue}
      </span>
    );
  }

  return (
    <span
      className={`formula-rendered${display ? " display" : ""}${className ? ` ${className}` : ""}`}
      aria-label={safeValue}
      title={safeValue}
      dangerouslySetInnerHTML={{ __html: result.html }}
    />
  );
}

function renderRichInlineNodes(
  nodes: RichInlineNode[],
  opts: {
    inline: boolean;
    streaming: boolean;
    detectUnwrappedLatex: boolean;
    effectiveAutoDetect: boolean;
  },
  keyPrefix = "in"
): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "newline":
        return opts.inline ? <span key={key}> </span> : <br key={key} />;
      case "code":
        return <code key={key} className="formula-inline-code">{node.value}</code>;
      case "math":
        return <Formula key={key} value={node.value} display={opts.inline ? false : node.display} />;
      case "math-pending":
        return (
          <span key={key} className={`formula-streaming-tail${!opts.inline && node.display ? " display" : ""}`}>
            {node.raw}
          </span>
        );
      case "strong":
        return <strong key={key}>{renderRichInlineNodes(node.children, opts, key)}</strong>;
      case "em":
        return <em key={key}>{renderRichInlineNodes(node.children, opts, key)}</em>;
      case "del":
        return <del key={key}>{renderRichInlineNodes(node.children, opts, key)}</del>;
      case "link":
        return (
          <a key={key} className="rich-formula-link" href={node.href} target="_blank" rel="noreferrer noopener">
            {renderRichInlineNodes(node.children, opts, key)}
          </a>
        );
      case "text": {
        if (opts.detectUnwrappedLatex && hasConservativeUnwrappedLatexSignal(node.value)) {
          const segments = splitMixedFormulaText(node.value, opts.effectiveAutoDetect, true);
          return (
            <Fragment key={key}>
              {segments.map((seg, sIdx) =>
                seg.type === "math"
                  ? <Formula key={`${key}-u-${sIdx}`} value={seg.value} display={false} />
                  : <span key={`${key}-u-${sIdx}`} className="math-text-copy">{seg.value}</span>
              )}
            </Fragment>
          );
        }
        return <span key={key} className="math-text-copy">{node.value}</span>;
      }
    }
  });
}

function renderRichBlocks(
  blocks: RichBlockNode[],
  opts: {
    inline: boolean;
    streaming: boolean;
    detectUnwrappedLatex: boolean;
    effectiveAutoDetect: boolean;
  },
  keyPrefix = "blk"
): ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (block.type) {
      case "hr":
        return <hr key={key} className="rich-formula-hr" />;
      case "heading":
        return (
          <div
            key={key}
            className={`rich-formula-heading rich-formula-h${block.level}`}
            role="heading"
            aria-level={block.level}
          >
            {renderRichInlineNodes(block.children, opts, key)}
          </div>
        );
      case "math-block":
        if (block.pending) {
          return (
            <div key={key} className="formula-streaming-tail display">
              {block.raw}
            </div>
          );
        }
        return (
          <div key={key} className="rich-formula-math-block">
            <Formula value={block.value} display streaming={opts.streaming} />
          </div>
        );
      case "code-block":
        return (
          <pre key={key} className="rich-formula-code-block" data-lang={block.lang || undefined}>
            <code>{block.value}</code>
          </pre>
        );
      case "blockquote":
        return (
          <blockquote key={key} className="rich-formula-blockquote">
            {renderRichBlocks(block.children, opts, key)}
          </blockquote>
        );
      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        return (
          <ListTag
            key={key}
            className="rich-formula-list"
            start={block.ordered && block.start !== 1 ? block.start : undefined}
          >
            {block.items.map((itemNodes, iIdx) => (
              <li key={`${key}-li-${iIdx}`}>
                {renderRichInlineNodes(itemNodes, opts, `${key}-li-${iIdx}`)}
              </li>
            ))}
          </ListTag>
        );
      }
      case "table":
        return (
          <div key={key} className="rich-formula-table-wrap">
            <table className="rich-formula-table">
              <thead>
                <tr>
                  {block.headers.map((cell, cIdx) => (
                    <th key={`${key}-th-${cIdx}`} style={block.alignments[cIdx] ? { textAlign: block.alignments[cIdx]! } : undefined}>
                      {renderRichInlineNodes(cell, { ...opts, inline: true }, `${key}-th-${cIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={`${key}-tr-${rIdx}`}>
                    {row.map((cell, cIdx) => (
                      <td key={`${key}-td-${rIdx}-${cIdx}`} style={block.alignments[cIdx] ? { textAlign: block.alignments[cIdx]! } : undefined}>
                        {renderRichInlineNodes(cell, { ...opts, inline: true }, `${key}-td-${rIdx}-${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "paragraph":
        return (
          <p key={key} className="rich-formula-p">
            {renderRichInlineNodes(block.children, opts, key)}
          </p>
        );
    }
  });
}

export interface RichFormulaTextProps {
  value: string;
  className?: string;
  subject?: SubjectId;
  streaming?: boolean;
  inline?: boolean;
  detectUnwrappedLatex?: boolean;
  autoDetectInlineFormula?: boolean;
}

/**
 * Formula-first unified Markdown + LaTeX + Streaming renderer.
 * Protects all formulas and code blocks before Markdown parsing so `_`, `*`, `\\`, `|`, and `<>`
 * never collide with Markdown formatting or HTML/JSX.
 */
export function RichFormulaText({
  value,
  className = "",
  subject,
  streaming = false,
  inline = false,
  detectUnwrappedLatex = true,
  autoDetectInlineFormula
}: RichFormulaTextProps) {
  const safeValue = typeof value === "string" ? value : "";
  const effectiveAutoDetect =
    autoDetectInlineFormula ?? (subject ? getSubjectPack(subject).rendererPolicy.autoDetectInlineFormula : true);

  const blocks = useMemo(() => {
    const normalizedValue = unescapeAnalyticsLineBreaks(safeValue);
    return parseRichFormulaAst(normalizedValue, { streaming });
  }, [safeValue, streaming]);

  const opts = {
    inline,
    streaming,
    detectUnwrappedLatex,
    effectiveAutoDetect
  };

  if (inline) {
    return (
      <span className={`math-text math-format-deterministic rich-formula-inline${className ? ` ${className}` : ""}`}>
        {blocks.map((block, idx) => (
          <Fragment key={`il-${idx}`}>
            {idx > 0 ? " " : null}
            {block.type === "paragraph" || block.type === "heading"
              ? renderRichInlineNodes(block.children, opts, `il-${idx}`)
              : block.type === "math-block"
                ? block.pending
                  ? <span className="formula-streaming-tail">{block.raw}</span>
                  : <Formula value={block.value} display={false} streaming={streaming} />
                : block.type === "code-block"
                  ? <code className="formula-inline-code">{block.value}</code>
                  : null}
          </Fragment>
        ))}
      </span>
    );
  }

  return (
    <div className={`math-text math-format-deterministic rich-formula-md${className ? ` ${className}` : ""}`}>
      {renderRichBlocks(blocks, opts)}
    </div>
  );
}

export interface MathTextProps {
  value: string;
  className?: string;
  formulaByDefault?: boolean;
  subject?: SubjectId;
  autoDetectInlineFormula?: boolean;
  /** Enable safe formula-first Markdown + LaTeX rendering (default false for backward compatibility) */
  markdown?: boolean;
  /** Streaming mode: softly renders trailing unclosed delimiters without error chrome */
  streaming?: boolean;
  /** Conservatively upgrade unwrapped explicit LaTeX commands/subscripts even when formulaByDefault is false */
  detectUnwrappedLatex?: boolean;
}

export function MathText({
  value,
  className = "",
  formulaByDefault = false,
  subject,
  autoDetectInlineFormula,
  markdown = false,
  streaming = false,
  detectUnwrappedLatex = false
}: MathTextProps) {
  const safeValue = typeof value === "string" ? value : "";
  const effectiveAutoDetect =
    autoDetectInlineFormula ?? (subject ? getSubjectPack(subject).rendererPolicy.autoDetectInlineFormula : true);

  if (markdown) {
    return (
      <RichFormulaText
        value={safeValue}
        className={className}
        subject={subject}
        streaming={streaming}
        detectUnwrappedLatex={detectUnwrappedLatex}
        autoDetectInlineFormula={effectiveAutoDetect}
      />
    );
  }

  const { wholeFormula, parts } = useMemo(() => {
    const normalizedValue = unescapeAnalyticsLineBreaks(safeValue);
    const tokens: FormulaToken[] = tokenizeFormulaText(normalizedValue, { streaming });
    const hasExplicitSpecial = tokens.some(
      (token) => token.type === "math" || token.type === "math-pending" || token.type === "code"
    );
    if (formulaByDefault && !hasExplicitSpecial && canRenderAsWholeFormula(normalizedValue, effectiveAutoDetect)) {
      return { wholeFormula: normalizedValue, parts: [] as InlineSegment[] };
    }

    const nextParts = tokens.flatMap<InlineSegment>((token) => {
      if (token.type === "math") {
        return [{ type: "math", value: token.value, display: token.display }];
      }
      if (token.type === "math-pending") {
        return [{ type: "math-pending", value: token.value, display: token.display, raw: token.raw }];
      }
      if (token.type === "code") {
        return [{ type: "code", value: token.value, fenced: token.fenced, lang: token.lang }];
      }
      if (formulaByDefault) {
        return splitMixedFormulaText(token.value, effectiveAutoDetect, false);
      }
      if (detectUnwrappedLatex) {
        return splitMixedFormulaText(token.value, effectiveAutoDetect, true);
      }
      return [{ type: "text", value: token.value }];
    });
    return { wholeFormula: null as string | null, parts: nextParts };
  }, [safeValue, formulaByDefault, effectiveAutoDetect, streaming, detectUnwrappedLatex]);

  if (wholeFormula !== null) {
    return (
      <span className={`math-text math-format-deterministic${className ? ` ${className}` : ""}`}>
        <Formula value={wholeFormula} display streaming={streaming} />
      </span>
    );
  }

  return (
    <span className={`math-text math-format-deterministic${className ? ` ${className}` : ""}`}>
      {parts.map((part, index) => {
        if (part.type === "math") {
          return <Formula key={index} value={part.value} display={part.display} />;
        }
        if (part.type === "math-pending") {
          return (
            <span key={index} className={`formula-streaming-tail${part.display ? " display" : ""}`}>
              {part.raw}
            </span>
          );
        }
        if (part.type === "code") {
          return part.fenced
            ? <pre key={index} className="rich-formula-code-block"><code>{part.value}</code></pre>
            : <code key={index} className="formula-inline-code">{part.value}</code>;
        }
        return <span className="math-text-copy" key={index}>{part.value}</span>;
      })}
    </span>
  );
}

export function MaterialFormulaPreview({ text, subject }: { text: string; subject?: SubjectId }) {
  const safeText = typeof text === "string" ? text : "";
  const hasFormulaSignal =
    safeText.includes("$")
    || safeText.includes("\\(")
    || safeText.includes("\\[")
    || /\\(?:frac|dfrac|sqrt|ce|pu|begin|sum|int|lim|vec|overrightarrow)\b/.test(safeText);
  if (!hasFormulaSignal) return null;

  const hasMathBlocks = splitFormulaTextBlocks(safeText).some((block) => block.type === "math");
  const hasExplicitLatex = /\\(?:frac|dfrac|sqrt|ce|pu|begin|sum|int|lim|vec|overrightarrow)\b/.test(safeText);
  if (!hasMathBlocks && !hasExplicitLatex) return null;

  return (
    <details className="material-formula-preview">
      <summary>查看公式排版</summary>
      <MathText value={safeText} subject={subject} detectUnwrappedLatex />
    </details>
  );
}
