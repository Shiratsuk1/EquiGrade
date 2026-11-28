import katex from "katex";
import "katex/contrib/mhchem";
import { decodeSafeLatexTokens, splitFormulaTextBlocks, tokenizeFormulaText } from "../shared/formulaProtocol.js";
import {
  extractSafeLatexProcessQuote,
  sanitizeShortTagDisplay,
  stripAuditDisclaimerJargon,
  stripModelBoilerplatePrefix,
  translateLeakedAnalyticsKeysAndEnums,
  truncateMathSafeProse,
  unescapeAnalyticsLineBreaks
} from "../shared/analyticsProse.js";

export {
  extractSafeLatexProcessQuote,
  sanitizeShortTagDisplay,
  stripAuditDisclaimerJargon,
  stripModelBoilerplatePrefix,
  translateLeakedAnalyticsKeysAndEnums,
  truncateMathSafeProse,
  unescapeAnalyticsLineBreaks
};

const STANDALONE_ASCII_GREEK_RE =
  /(?<![\\A-Za-z])(theta|alpha|beta|gamma|Delta|delta|mu|omega|Omega|lambda|sigma|varphi|varepsilon)(?![A-Za-z])/g;

const STANDALONE_ASCII_GREEK_TEST_RE =
  /(?<![\\A-Za-z])(?:theta|alpha|beta|gamma|Delta|delta|mu|omega|Omega|lambda|sigma|varphi|varepsilon)(?![A-Za-z])/;

const STANDALONE_ASCII_TRIG_RE =
  /(?<![\\A-Za-z])(sin|cos|tan)(?=\s*(?:\(|\\[A-Za-z]))/g;

/**
 * Protects plain-text numeric division with ordinary units (e.g. `0.40m / 0.1s`, `0.1 N / 0.005 m`)
 * so that prose ratios are never wrapped into `$...$` or turned into deformed fractions like `0.40\frac{m}{0.1}s`.
 */
const PLAIN_UNIT_TOKEN =
  String.raw`(?:cm|mm|km|m|ms|s|mg|kg|g|mN|kN|N|mJ|kJ|J|mW|kW|W|mV|kV|V|mA|A|Hz|kHz|MHz|Pa|kPa|eV|mol|K)`;
const PLAIN_UNIT_DIVISION_RE = new RegExp(
  `(?<![\\\\A-Za-z_])\\d+(?:\\.\\d+)?\\s*${PLAIN_UNIT_TOKEN}\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*${PLAIN_UNIT_TOKEN}(?![A-Za-z_^])`,
  "g"
);

const LATEX_TEXT_GROUP_RE =
  /\\(?:ce|pu|text|textbf|textrm|textit|textsf|texttt|textup|textnormal|mathrm)\s*\{(?:[^{}]|\{[^{}]*\})*\}/g;

const SNAKE_CASE_IDENTIFIER_RE = /\b[A-Za-z][A-Za-z0-9]{1,}(?:_[A-Za-z0-9]{2,})+\b/g;

const PROSE_SPLIT_BOUNDARY_RE =
  /(\r?\n|\uE200\d+\uE201|[\u3400-\u9fff\u3040-\u30ff]+|[，。；：、！？“”‘’「」『』【】（）《》—…①②③④⑤⑥⑦⑧⑨⑩]+|(?<!\\);|\*\*+|`+)/g;

const EXPLICIT_MATH_TRIGGER_RE =
  /\\[A-Za-z]+|(?:(?<![A-Za-z0-9_])[A-Za-z\u0391-\u03C9]|\d+|[)\]}])\s*[_^]\s*(?:\{[^{}]+\}|[+-]?[A-Za-z0-9\\])/u;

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

function hasBalancedBraces(str: string): boolean {
  let depth = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === "\\" && i + 1 < str.length) {
      i += 1;
      continue;
    }
    if (str[i] === "{") depth += 1;
    else if (str[i] === "}") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function canKatexParseInline(candidate: string): boolean {
  if (!hasBalancedBraces(candidate)) return false;
  const probe = candidate
    .replace(/²/g, "^{2}")
    .replace(/³/g, "^{3}")
    .replace(/×/g, "\\times ")
    .replace(/·/g, "\\cdot ")
    .replace(/\*/g, "\\cdot ");
  try {
    katex.renderToString(probe, {
      displayMode: false,
      throwOnError: true,
      strict: "ignore",
      trust: false
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Converts bare CJK subscripts/superscripts such as `v_共`, `v_{共}`, `F_合`, `m_物`
 * into KaTeX-safe `v_{\text{共}}`, `F_{\text{合}}`, `m_{\text{物}}` so KaTeX never fails parsing
 * and `wrapUndelimitedLatexInProse` never leaves raw LaTeX unwrapped.
 */
export function normalizeCjkScriptsInLatex(text: string): string {
  if (!text) return text;
  return text
    .replace(/([_^])\{\s*([\u3400-\u9fff]{1,6})\s*\}/g, "$1{\\text{$2}}")
    .replace(/([_^])([\u3400-\u9fff]{1,3})/g, "$1{\\text{$2}}");
}

function normalizeAsciiMathInsideCandidate(core: string): string {
  const masked: string[] = [];
  const working = normalizeCjkScriptsInLatex(core).replace(LATEX_TEXT_GROUP_RE, (match) => {
    const idx = masked.push(match) - 1;
    return `\uE150${idx}\uE151`;
  });
  const transformed = working
    .replace(STANDALONE_ASCII_GREEK_RE, "\\$1")
    .replace(STANDALONE_ASCII_TRIG_RE, "\\$1")
    .replace(/_(AB|BC|CD|AC|OA|OB|OC|By|Bx|Ay|Ax|Cy|Cx|min|max)(?![A-Za-z0-9])/g, "_{$1}");
  return transformed.replace(/\uE150(\d+)\uE151/g, (_m, idxStr: string) => masked[Number(idxStr)] ?? "");
}

function hasMathOrGreekSignal(value: string): boolean {
  const withoutIdentifiers = value.replace(SNAKE_CASE_IDENTIFIER_RE, "");
  return EXPLICIT_MATH_TRIGGER_RE.test(withoutIdentifiers) || STANDALONE_ASCII_GREEK_TEST_RE.test(withoutIdentifiers);
}

function wrapSingleMathCandidateSegment(rawSeg: string): string {
  if (!rawSeg || !hasMathOrGreekSignal(rawSeg)) {
    return rawSeg;
  }

  let start = 0;
  let end = rawSeg.length;

  // Peel leading whitespace, list/option prefixes, and unmatched opening parens
  let changed = true;
  while (changed && start < end) {
    changed = false;
    const slice = rawSeg.slice(start, end);

    const wsMatch = /^\s+/.exec(slice);
    if (wsMatch) {
      start += wsMatch[0].length;
      changed = true;
      continue;
    }

    const listMarkerMatch = /^(?:[A-F]\s*[.、．)]\s+|\(\d+\)\s+|\d+\s*[.、．)]\s+|[-•]\s+)/.exec(slice);
    if (listMarkerMatch) {
      start += listMarkerMatch[0].length;
      changed = true;
      continue;
    }

    const leadPunctMatch = /^[,.:;!?~/=]+/.exec(slice);
    if (leadPunctMatch) {
      // Preserve leading `-` or `+` for signed formulas like `-W_f=\Delta E_k`, only strip non-unary punctuation
      start += leadPunctMatch[0].length;
      changed = true;
      continue;
    }

    if (countUnescapedChar(slice, "(") > countUnescapedChar(slice, ")")) {
      const unmatchedOpenMatch = /^[A-Za-z0-9_]*\(/.exec(slice);
      if (unmatchedOpenMatch) {
        start += unmatchedOpenMatch[0].length;
        changed = true;
        continue;
      }
    }
    if (slice.startsWith("[") && countUnescapedChar(slice, "[") > countUnescapedChar(slice, "]")) {
      start += 1;
      changed = true;
    }
  }

  // Peel trailing whitespace, prose punctuation, unmatched closing delimiters, and unambiguous length/freq unit suffixes after numbers
  changed = true;
  while (changed && start < end) {
    changed = false;
    const slice = rawSeg.slice(start, end);

    const trailWsMatch = /\s+$/.exec(slice);
    if (trailWsMatch) {
      end -= trailWsMatch[0].length;
      changed = true;
      continue;
    }

    const trailPunctMatch = /(?<!\\)[,.:;!?~=]+$/.exec(slice);
    if (trailPunctMatch) {
      end -= trailPunctMatch[0].length;
      changed = true;
      continue;
    }

    if (slice.endsWith(")") && countUnescapedChar(slice, ")") > countUnescapedChar(slice, "(")) {
      end -= 1;
      changed = true;
      continue;
    }
    if (slice.endsWith("]") && countUnescapedChar(slice, "]") > countUnescapedChar(slice, "[")) {
      end -= 1;
      changed = true;
      continue;
    }
    if (slice.endsWith("}") && countUnescapedChar(slice, "}") > countUnescapedChar(slice, "{")) {
      end -= 1;
      changed = true;
      continue;
    }

    // Only peel multi-letter SI units after a digit/brace (never `mg`, `m`, `g`, `s`, `N` after symbolic letters like `f=\mu mg`)
    const unambiguousNumericUnitMatch = /(?<=[\d}])(\s+(?:cm|mm|km|ms|kg|Hz|kHz|MHz|kPa|eV))$/.exec(slice);
    if (unambiguousNumericUnitMatch) {
      const candidateWithoutUnit = slice.slice(0, slice.length - unambiguousNumericUnitMatch[1]!.length);
      if (hasMathOrGreekSignal(candidateWithoutUnit)) {
        end -= unambiguousNumericUnitMatch[1]!.length;
        changed = true;
      }
    }
  }

  const rawCore = rawSeg.slice(start, end);
  if (!rawCore) return rawSeg;

  // Escape ASCII Greek words & trig functions ONLY inside the candidate core;
  // if KaTeX validation fails, return the untouched `rawSeg` without leaking raw `\theta` / `\sigma`.
  const normalizedCore = normalizeAsciiMathInsideCandidate(rawCore);
  const normalizedWithoutIdentifiers = normalizedCore.replace(SNAKE_CASE_IDENTIFIER_RE, "");
  if (!normalizedCore || !EXPLICIT_MATH_TRIGGER_RE.test(normalizedWithoutIdentifiers)) {
    return rawSeg;
  }
  if (!canKatexParseInline(normalizedCore)) {
    return rawSeg;
  }

  return `${rawSeg.slice(0, start)}$${normalizedCore}$${rawSeg.slice(end)}`;
}

function processPlainProseChunkForMath(chunk: string): string {
  if (!chunk) return chunk;

  // 1. Protect plain numeric unit-division ratios (e.g. `0.40m / 0.1s`, `0.1 N / 0.005 m`)
  const protectedDivisions: string[] = [];
  let working = chunk.replace(PLAIN_UNIT_DIVISION_RE, (match) => {
    const idx = protectedDivisions.push(match) - 1;
    return `\uE200${idx}\uE201`;
  });

  // 2. Mask `\text{...}` / `\mathrm{...}` groups so CJK/punctuation inside them does not split the math span
  const maskedTexGroups: string[] = [];
  working = working.replace(LATEX_TEXT_GROUP_RE, (match) => {
    const idx = maskedTexGroups.push(match) - 1;
    return `\uE100${idx}\uE101`;
  });

  const restoreTexGroups = (s: string) =>
    s.replace(/\uE100(\d+)\uE101/g, (_m, idxStr: string) => maskedTexGroups[Number(idxStr)] ?? "");
  const restoreDivisions = (s: string) =>
    s.replace(/\uE200(\d+)\uE201/g, (_m, idxStr: string) => protectedDivisions[Number(idxStr)] ?? "");

  // 3. Split by prose boundaries (newlines, CJK text/punctuation, protected unit-divisions)
  const parts = working.split(PROSE_SPLIT_BOUNDARY_RE);
  const processed = parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        return restoreDivisions(restoreTexGroups(part));
      }
      const restored = restoreTexGroups(part);
      return wrapSingleMathCandidateSegment(restored);
    })
    .join("");

  return restoreDivisions(processed);
}

/**
 * Wraps undelimited inline LaTeX expressions (commands like `\frac`, `\sqrt`, `\mu`, `\theta`
 * or sub/superscripts like `v_B`, `x_0`, `10^{-2}`, `10^k`, `gT^2`) in `$...$` while leaving
 * existing `$...$`/`$$...$$` blocks and plain unit ratios (`0.40m / 0.1s`, `20 N/m`, `A/B/C/D`) untouched.
 */
export function wrapUndelimitedLatexInProse(text: string): string {
  if (!text) return text;
  const decoded = normalizeCjkScriptsInLatex(decodeSafeLatexTokens(text)).replace(
    /(\$[^$\n]+?)\$\$([^$\n]+?\$)/g,
    "$1$ $2"
  );
  const tokens = tokenizeFormulaText(decoded);
  return tokens
    .map((tok) => {
      if (tok.type === "math") {
        const braced = normalizeCjkScriptsInLatex(tok.value).replace(
          /_(AB|BC|CD|AC|OA|OB|OC|By|Bx|Ay|Ax|Cy|Cx|min|max)(?![A-Za-z0-9])/g,
          "_{$1}"
        );
        return tok.display ? `$$${braced}$$` : `$${braced}$`;
      }
      if (tok.type === "code" || tok.type === "math-pending") {
        return tok.raw;
      }
      return processPlainProseChunkForMath(tok.value);
    })
    .reduce((acc, part) => (acc.endsWith("$") && part.startsWith("$") ? `${acc} ${part}` : `${acc}${part}`), "");
}

function wrapBareCjkInLatexLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return "";

  // Protect existing `\text*{...}` and `\mathrm{...}` groups from double-wrapping
  const protectedGroups: string[] = [];
  const masked = trimmed.replace(LATEX_TEXT_GROUP_RE, (match) => {
    const idx = protectedGroups.push(match) - 1;
    return `\uE300${idx}\uE301`;
  });

  // Wrap contiguous runs of CJK characters and adjacent fullwidth CJK punctuation into `\text{...}`
  const wrapped = masked.replace(
    /[\u3400-\u9fff\u3040-\u30ff，。；：、！？“”‘’「」『』【】（）—…]+/g,
    (run) => `\\text{${run}}`
  );

  return wrapped.replace(/\uE300(\d+)\uE301/g, (_m, idxStr: string) => protectedGroups[Number(idxStr)] ?? "");
}

/**
 * Normalizes `boardContrastLatex` for clean display-mode KaTeX rendering:
 * 1. Strips outer `$$...$$` / `$...$` delimiters and joins multi-block `$$A$$ $$B$$` or multi-line strings with `\\[4pt]`;
 * 2. Wraps bare Chinese character runs outside `\text{...}` / `\mathrm{...}` into `\text{...}`.
 */
export function normalizeBoardContrastLatex(latex: string): string {
  const decoded = decodeSafeLatexTokens(latex)
    .replace(/\\n(?!(?:eq|u|abla|ot|atural|less|gtr|i|mid|parallel|sim|cong|approx|ewline|otin|otsubset)\b)/g, "\n")
    .trim();
  if (!decoded) return "";

  const blocks = splitFormulaTextBlocks(decoded);
  const hasMathBlocks = blocks.some((b) => b.type === "math");
  let rawLines: string[] = [];

  if (hasMathBlocks) {
    const nonWsTextBlocks = blocks.filter((b) => b.type === "text" && b.value.trim().length > 0);
    if (nonWsTextBlocks.length === 0) {
      // Pure `$$A$$ $$B$$` or `$A$`
      rawLines = blocks
        .filter((b) => b.type === "math")
        .map((b) => b.value.trim())
        .filter(Boolean);
    } else {
      // Mixed inline text + `$math$` on lines
      const joined = blocks.map((b) => b.value).join("");
      rawLines = joined.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
    }
  } else {
    rawLines = decoded.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  }

  // Further split existing `\\[4pt]` or `\\` line breaks so each logical board row is normalized cleanly
  const normalizedRows: string[] = [];
  for (const rawLine of rawLines) {
    const subRows = rawLine
      .split(/\\\\(?:\s*\[\s*\d+\s*(?:pt|px|em|ex|mm)\s*\])?/g)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const row of subRows) {
      const cleanedRow = wrapBareCjkInLatexLine(row.replace(/^\$+|\$+$/g, "").trim());
      if (cleanedRow) normalizedRows.push(cleanedRow);
    }
  }

  return normalizedRows.join("\\\\[4pt]");
}

/**
 * Normalizes score-point step titles (e.g. `求出圆心角theta` -> `求出圆心角$\theta$`, `弹簧原长l_0` -> `弹簧原长$l_0$`).
 */
export function normalizeStepTitleDisplay(title: string): string {
  if (!title) return title;
  return wrapUndelimitedLatexInProse(translateLeakedAnalyticsKeysAndEnums(title.trim()));
}

/**
 * Full industrial sanitizer for teacher-facing L2/L1 physics analytics prose fields:
 * 1. Unescapes literal `\n` before option/numbered lines (including `\nE.`);
 * 2. Strips leading question-type boilerplate (`非选择题。`, `计算题：`, etc.) and leaked audit disclaimers;
 * 3. Translates leaked camelCase keys, 0..1 ratios, and English enum identifiers into Chinese;
 * 4. Wraps undelimited LaTeX formulas in `$...$` while strictly preserving plain unit divisions like `0.40m / 0.1s`.
 */
export function sanitizeAnalyticsProse(text: string): string {
  if (!text) return text;
  const unescaped = unescapeAnalyticsLineBreaks(decodeSafeLatexTokens(text));
  const withoutBoilerplate = stripAuditDisclaimerJargon(stripModelBoilerplatePrefix(unescaped));
  const translated = translateLeakedAnalyticsKeysAndEnums(withoutBoilerplate);
  return wrapUndelimitedLatexInProse(translated);
}
