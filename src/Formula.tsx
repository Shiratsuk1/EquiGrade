import { useMemo } from "react";
import { unescapeAnalyticsLineBreaks } from "../shared/analyticsProse";
import { splitFormulaTextBlocks, type FormulaTextBlock } from "../shared/formulaProtocol";
import { getSubjectPack, type SubjectId } from "../shared/subjectPacks";
import { isLikelyFormula, renderFormulaHtml } from "./math";

type MathTextPart = FormulaTextBlock;

function containsCjk(value: string) {
  return /[\u3400-\u9fff\u3040-\u30ff]/.test(value);
}

function removeLatexTextBlocks(value: string) {
  return value.replace(/\\(?:ce|pu|text(?:bf|rm|it|sf|tt|normal)?)\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
}

function canRenderAsWholeFormula(value: string, autoDetectInlineFormula = true) {
  const text = value.trim();
  if (!text || text.length > 1600 || !isLikelyFormula(text, { autoDetectInlineFormula })) return false;
  // Chinese labels inside \text{...} or \ce{...} are valid LaTeX. Only reject prose
  // when Chinese remains outside a LaTeX group. Raw Chinese subscripts such as
  // `S_{刹3}` are accepted by KaTeX and must stay one formula.
  const withoutFormulaGroups = removeLatexTextBlocks(text).replace(/\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  return !containsCjk(withoutFormulaGroups) && Boolean(renderFormulaHtml(text));
}

function canRenderAsMixedFormula(value: string, autoDetectInlineFormula = true) {
  const text = value.trim();
  if (!isLikelyFormula(text, { autoDetectInlineFormula })) return false;
  const hasStrongMathSignal = /\\[a-zA-Z]+|[=^_+*/<>]|√|^[(\[].*,.*[)\]]$|\{\s*[+-]?\d|(?<![A-Za-z])[A-Za-z]\d|\d\s*[a-z](?![a-z]{2,})/.test(text);
  return hasStrongMathSignal && canRenderAsWholeFormula(text, autoDetectInlineFormula);
}

function restoreProtectedText(value: string, protectedBlocks: string[]) {
  return value.replace(/\uE000(\d+)\uE001/g, (_, index: string) => protectedBlocks[Number(index)] ?? "");
}

function appendFormulaCandidate(
  parts: MathTextPart[],
  value: string,
  protectedBlocks: string[],
  autoDetectInlineFormula: boolean
) {
  if (!value) return;
  const restored = restoreProtectedText(value, protectedBlocks);
  const leading = restored.match(/^\s*/)?.[0] ?? "";
  const trailing = restored.match(/\s*$/)?.[0] ?? "";
  const core = restored.slice(leading.length, restored.length - trailing.length);

  if (leading) parts.push({ type: "text", value: leading });
  if (core) {
    parts.push(canRenderAsMixedFormula(core, autoDetectInlineFormula)
      ? { type: "math", value: core, display: false }
      : { type: "text", value: core });
  }
  if (trailing) parts.push({ type: "text", value: trailing });
}

function splitMixedFormulaText(value: string, autoDetectInlineFormula: boolean): MathTextPart[] {
  const protectedBlocks: string[] = [];
  const masked = value.replace(/\\(?:ce|pu|text(?:bf|rm|it|sf|tt|normal)?)\{(?:[^{}]|\{[^{}]*\})*\}/g, (match) => {
    const index = protectedBlocks.push(match) - 1;
    return `\uE000${index}\uE001`;
  });
  const parts: MathTextPart[] = [];
  const boundaryPattern = /([\u3400-\u9fff\u3040-\u30ff]+|[，。；：、！？]|[;:])/g;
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
    appendFormulaCandidate(parts, masked.slice(cursor, index), protectedBlocks, autoDetectInlineFormula);
    parts.push({ type: "text", value: restoreProtectedText(match[0], protectedBlocks) });
    cursor = index + match[0].length;
  }
  appendFormulaCandidate(parts, masked.slice(cursor), protectedBlocks, autoDetectInlineFormula);

  return parts.length ? parts : [{ type: "text", value }];
}

export function Formula({ value, display = false, auto = false, className = "", subject, autoDetectInlineFormula }: {
  value: string;
  display?: boolean;
  auto?: boolean;
  className?: string;
  subject?: SubjectId;
  autoDetectInlineFormula?: boolean;
}) {
  const safeValue = typeof value === "string" ? value : "";
  const effectiveAutoDetect = autoDetectInlineFormula ?? (subject ? getSubjectPack(subject).rendererPolicy.autoDetectInlineFormula : true);
  const shouldRender = !auto || isLikelyFormula(safeValue, { autoDetectInlineFormula: effectiveAutoDetect });
  const html = useMemo(
    () => shouldRender ? renderFormulaHtml(safeValue, display) : null,
    [display, shouldRender, safeValue]
  );

  if (!shouldRender) return <span className={className}>{safeValue}</span>;
  if (!html) return <code className={`formula-fallback ${className}`} title="公式解析失败，已显示原文"><span className="formula-fallback-label">原文</span><span>{safeValue}</span></code>;

  return <span
    className={`formula-rendered${display ? " display" : ""}${className ? ` ${className}` : ""}`}
    aria-label={safeValue}
    title={safeValue}
    dangerouslySetInnerHTML={{ __html: html }}
  />;
}

export function MathText({ value, className = "", formulaByDefault = false, subject, autoDetectInlineFormula }: {
  value: string;
  className?: string;
  formulaByDefault?: boolean;
  subject?: SubjectId;
  autoDetectInlineFormula?: boolean;
}) {
  const safeValue = typeof value === "string" ? value : "";
  const effectiveAutoDetect = autoDetectInlineFormula ?? (subject ? getSubjectPack(subject).rendererPolicy.autoDetectInlineFormula : true);
  const { wholeFormula, parts } = useMemo(() => {
    const normalizedValue = unescapeAnalyticsLineBreaks(safeValue);
    const explicitBlocks = splitFormulaTextBlocks(normalizedValue);
    const hasExplicitFormula = explicitBlocks.some((block) => block.type === "math");
    if (formulaByDefault && !hasExplicitFormula && canRenderAsWholeFormula(normalizedValue, effectiveAutoDetect)) {
      return { wholeFormula: normalizedValue, parts: [] as MathTextPart[] };
    }
    const nextParts = explicitBlocks.flatMap<MathTextPart>((block) => {
      if (block.type === "math" || !formulaByDefault) return [block];
      return splitMixedFormulaText(block.value, effectiveAutoDetect);
    });
    return { wholeFormula: null as string | null, parts: nextParts };
  }, [safeValue, formulaByDefault, effectiveAutoDetect]);

  if (wholeFormula !== null) {
    return <span className={`math-text math-format-deterministic${className ? ` ${className}` : ""}`}><Formula value={wholeFormula} display /></span>;
  }

  return <span className={`math-text math-format-deterministic${className ? ` ${className}` : ""}`}>{parts.map((part, index) => {
    if (part.type === "math") return <Formula key={index} value={part.value} display={part.display} />;
    return <span className="math-text-copy" key={index}>{part.value}</span>;
  })}</span>;
}

export function MaterialFormulaPreview({ text }: { text: string }) {
  const safeText = typeof text === "string" ? text : "";
  if ((!safeText.includes("$") && !safeText.includes("\\(") && !safeText.includes("\\[")) || !splitFormulaTextBlocks(safeText).some((block) => block.type === "math")) return null;
  return <details className="material-formula-preview">
    <summary>查看公式排版</summary>
    <MathText value={safeText} />
  </details>;
}
