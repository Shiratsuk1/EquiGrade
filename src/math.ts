import katex from "katex";
import "katex/contrib/mhchem";
import { decodeSafeLatexTokens, SAFE_LATEX_BACKSLASH_TOKEN } from "../shared/formulaProtocol";

const MATH_FUNC_WORDS = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "log", "exp", "sqrt", "lim", "max", "min", "mod", "ln"]);

function looksLikeEnglishProsePhrase(text: string): boolean {
  // Hyphenated English compound words such as `well-known`, `up-to-date`, `state-of-the-art`
  if (/\b[A-Za-z]{2,}-[A-Za-z]{2,}\b/.test(text)) return true;
  // Multi-word English prose (2+ alphabetic words of length >= 3 that are not math functions)
  const proseWords = (text.match(/\b[A-Za-z]{3,}\b/g) ?? []).filter(
    (word) => !MATH_FUNC_WORDS.has(word.toLowerCase())
  );
  if (proseWords.length >= 2) return true;
  // Common English section/numbering labels like `Part 2`, `Unit 3`, `Step 1`, `Question 4`
  if (/^(?:[A-Za-z]{2,}\s+\d+(?:\.\d+)?(?:\s+[A-Za-z0-9-]+)*)$/.test(text)) return true;
  return false;
}

function isMathIntervalOrNumericSet(text: string): boolean {
  // e.g. `(-1, 3]`, `[-1, 3]`, `(-\infty, 2)`, `{1, -2}`
  const intervalPattern = /^[(\[]\s*[+-]?(?:\d+(?:\.\d+)?|\\infty|∞)\s*,\s*[+-]?(?:\d+(?:\.\d+)?|\\infty|∞)\s*[)\]]$/;
  if (intervalPattern.test(text)) return true;
  const numericSetPattern = /^\{\s*[+-]?\d+(?:\.\d+)?(?:\s*,\s*[+-]?\d+(?:\.\d+)?)+\s*\}$/;
  return numericSetPattern.test(text);
}

export function isLikelyFormula(value: string, options?: { autoDetectInlineFormula?: boolean }): boolean {
  const text = value.trim();
  if (!text) return false;

  // Explicit LaTeX commands or legacy safe backslash tokens are always formulas
  if (text.includes(SAFE_LATEX_BACKSLASH_TOKEN) || /\\[a-zA-Z]+/.test(text)) {
    return true;
  }

  if (options?.autoDetectInlineFormula === false) {
    return false;
  }

  // Strong mathematical operators (always math unless prose guard applies below)
  if (/[=^_<>√]/.test(text)) {
    return true;
  }

  // Explicit mathematical intervals or numeric sets such as `(-1, 3]` or `{1, -2}`
  if (isMathIntervalOrNumericSet(text)) {
    return true;
  }

  // Guard ordinary English phrases & hyphenated words (e.g. `Part 2`, `well-known`, `Part 2 well-known`, `and/or`)
  if (looksLikeEnglishProsePhrase(text)) {
    return false;
  }

  // `+` or `*` operators, or mathematical `/` (excluding English word slashes like `and/or`, `he/she`)
  if (/[+*]/.test(text)) return true;
  if (text.includes("/") && !/^[A-Za-z]{2,}\s*\/\s*[A-Za-z]{2,}$/.test(text)) return true;

  // Single-letter variable with adjacent digit (e.g. `v0`, `R1`, `H2O`, `2m`, `3gR`, `10 N`),
  // strictly excluding English ordinals (`1st`, `2nd`, `3rd`, `4th`) and multi-letter words followed by space + digit (`Part 2`).
  if (/(?<![A-Za-z])[A-Za-z]\d/.test(text)) return true;
  const digitLetterMatch = /\d\s*([A-Za-z]+)/.exec(text);
  if (digitLetterMatch) {
    const suffix = digitLetterMatch[1]!;
    if (/^(?:st|nd|rd|th)$/i.test(suffix)) return false;
    // Allow short physics/math/chemistry tokens (e.g. `2m`, `3gR`, `10Hz`, `5mol`, `2H2O`), reject long English words
    if (suffix.length <= 3) return true;
  }

  return false;
}

function readBalancedGroup(value: string, start: number, open: string, close: string): { content: string; end: number } | null {
  if (value[start] !== open) return null;
  let depth = 0;
  for (let index = start; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\" && index + 1 < value.length) {
      index += 1;
      continue;
    }
    if (character === open) depth += 1;
    if (character === close) {
      depth -= 1;
      if (depth === 0) return { content: value.slice(start + 1, index), end: index + 1 };
    }
  }
  return null;
}

function normalizeRootNotation(value: string): string {
  let output = "";
  let index = 0;

  while (index < value.length) {
    const isLatexRoot = value.startsWith("\\sqrt", index);
    const isAsciiRoot = value.startsWith("sqrt", index)
      && (index === 0 || !/[A-Za-z]/.test(value[index - 1] ?? ""));
    const isUnicodeRoot = value[index] === "√";
    if (!isLatexRoot && !isAsciiRoot && !isUnicodeRoot) {
      output += value[index];
      index += 1;
      continue;
    }

    const commandLength = isUnicodeRoot ? 1 : isLatexRoot ? 5 : 4;
    let cursor = index + commandLength;
    while (/\s/.test(value[cursor] ?? "")) cursor += 1;

    let optionalIndex = "";
    if (isLatexRoot && value[cursor] === "[") {
      const group = readBalancedGroup(value, cursor, "[", "]");
      if (group) {
        optionalIndex = `[${group.content}]`;
        cursor = group.end;
        while (/\s/.test(value[cursor] ?? "")) cursor += 1;
      }
    }

    const group = value[cursor] === "(" || value[cursor] === "{"
      ? readBalancedGroup(value, cursor, value[cursor], value[cursor] === "(" ? ")" : "}")
      : null;
    if (group) {
      output += `\\sqrt${optionalIndex}{${group.content}}`;
      index = group.end;
      continue;
    }

    // Support a bare single-token radicand (`sqrt x`, `√v_0`, `√v_{0}`) without
    // consuming the following equation operator or punctuation.
    const atom = value.slice(cursor).match(/^[A-Za-z0-9](?:[_^](?:\{[^}]+\}|[A-Za-z0-9]+))?/);
    if (atom) {
      output += `\\sqrt${optionalIndex}{${atom[0]}}`;
      index = cursor + atom[0].length;
      continue;
    }

    output += value.slice(index, index + commandLength);
    index += commandLength;
  }

  return output;
}

function restoreDamagedLatexCommands(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\r(?=\s*(?:ightleftharpoons|ightarrow|ight|angle|ho|vert|Vert|mathrm|m)\b)/g, "\\r")
    .replace(/\f(?=\s*(?:rac|orall)\b)/g, "\\f")
    .replace(/\t(?=\s*(?:ext|imes|heta|au|an|riangle|op|o)\b)/g, "\\t")
    .replace(/\u0008(?=\s*(?:egin|ig|eta|ar|inom|oldsymbol|mod|ullet)\b)/g, "\\b")
    .replace(/\n(?=\s*(?:eq|abla|ot|u)\b)/g, "\\n")
    // A model that double-serializes JSON often emits `\\frac`. Collapse
    // only the command prefix; preserve `\\` line-breaks in aligned math.
    .replace(/(^|[^\\])\\{2}(?=[A-Za-z])/g, (_, prefix: string) => `${prefix}\\`);
}

function normalizeMhchemBody(body: string): string {
  // Models frequently emit standard LaTeX arrows inside `\ce{...}` (e.g. `\ce{A \rightleftharpoons B}`
  // or `\ce{A \to B}`), whereas KaTeX's mhchem expects `<=>` / `->`.
  return body
    .replace(/\\rightleftharpoons\b/g, "<=>")
    .replace(/\\(?:rightarrow|longrightarrow|to)\b/g, "->")
    .replace(/⇌|⇄/g, "<=>")
    .replace(/→/g, "->");
}

function protectBalancedCommandGroups(
  value: string,
  commands: readonly string[],
  protectedGroups: string[]
): string {
  let out = "";
  let cursor = 0;

  while (cursor < value.length) {
    if (value[cursor] === "\\") {
      let matchedCmd: string | null = null;
      for (const cmd of commands) {
        if (
          value.startsWith(`\\${cmd}`, cursor)
          && !/[A-Za-z]/.test(value[cursor + 1 + cmd.length] ?? "")
        ) {
          matchedCmd = cmd;
          break;
        }
      }
      if (matchedCmd) {
        let braceStart = cursor + 1 + matchedCmd.length;
        while (/\s/.test(value[braceStart] ?? "")) braceStart += 1;
        if (value[braceStart] === "{") {
          const group = readBalancedGroup(value, braceStart, "{", "}");
          if (group) {
            const fullMatch = matchedCmd === "ce"
              ? `\\ce{${normalizeMhchemBody(group.content)}}`
              : value.slice(cursor, group.end);
            const idx = protectedGroups.push(fullMatch) - 1;
            out += `__FORMULA_PROTECTED_${idx}__`;
            cursor = group.end;
            continue;
          }
        }
      }
    }
    out += value[cursor];
    cursor += 1;
  }

  return out;
}

export function normalizeLatex(value: string): string {
  let formula = decodeSafeLatexTokens(value).trim()
    .replace(/^```(?:latex|tex)?\s*/i, "")
    .replace(/\s*```$/, "");

  // Vision models can JSON-decode LaTeX control sequences into control
  // characters (for example `\\right` becoming CR + `ight`). Restore the
  // known command prefixes before rendering.
  formula = restoreDamagedLatexCommands(formula)
    .replace(/\n\s*(?=ight\b)/g, "\\r");

  const delimiterPairs: Array<[string, string]> = [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]];
  for (const [start, end] of delimiterPairs) {
    const inner = formula.slice(start.length, -end.length);
    const hasNestedDelimiter = start.includes("$") && inner.includes("$");
    if (formula.startsWith(start) && formula.endsWith(end) && formula.length > start.length + end.length && !hasNestedDelimiter) {
      formula = formula.slice(start.length, -end.length).trim();
      break;
    }
  }

  // A truncated OCR fraction can lose the closing brace immediately before
  // a `\right` delimiter (never match `\rightleftharpoons` or `\rightarrow`).
  const rightMatch = /\\right(?![A-Za-z])/.exec(formula);
  if (rightMatch) {
    const rightIndex = rightMatch.index;
    const prefix = formula.slice(0, rightIndex);
    const openBraces = (prefix.match(/{/g) ?? []).length;
    const closeBraces = (prefix.match(/}/g) ?? []).length;
    if (openBraces > closeBraces) {
      formula = `${prefix}${"}".repeat(openBraces - closeBraces)}${formula.slice(rightIndex)}`;
    }
  }

  // Normalize powers before slash fractions so `v²/R` becomes a real
  // fraction instead of leaving `/R` as literal text.
  formula = formula
    .replace(/²/g, "^{2}")
    .replace(/³/g, "^{3}")
    .replace(/₀/g, "_{0}")
    .replace(/₁/g, "_{1}")
    .replace(/₂/g, "_{2}")
    .replace(/₃/g, "_{3}")
    .replace(/₄/g, "_{4}")
    .replace(/₅/g, "_{5}")
    .replace(/₆/g, "_{6}")
    .replace(/₇/g, "_{7}")
    .replace(/₈/g, "_{8}")
    .replace(/₉/g, "_{9}");

  // OCR frequently drops the backslash from `sqrt(...)`, or emits a
  // parenthesized radicand after `\\sqrt`. Convert both forms first so a
  // following `/n` can be normalized into a stacked fraction.
  formula = normalizeRootNotation(formula);

  // Protect chemistry (`\ce{...}`, `\pu{...}`) and textual/unit groups BEFORE
  // fraction / operator rewrites so chemical arrows, charges, and unit slashes
  // remain intact for KaTeX + mhchem.
  const protectedGroups: string[] = [];
  formula = protectBalancedCommandGroups(
    formula,
    ["ce", "pu", "mathrm", "text", "textbf", "textrm", "textit", "textsf", "texttt"],
    protectedGroups
  );

  // Model answers often append a bare unit such as `m/s` after the expression.
  // Keep that slash as a unit separator; a mathematical `U/I`-style quotient
  // is still handled by the fraction rules below.
  const unitToken = String.raw`(?:[fpnumkMGT]?m|s|min|h|Hz|N|J|W|Pa|V|A|K|mol|L|Ω)`;
  const bareUnitSlashPattern = new RegExp(
    `(?<![A-Za-z\\\\])(${unitToken}\\s*\\/\\s*${unitToken}(?:\\s*\\^\\s*\\{?\\d+\\}?)?)(?![A-Za-z])`,
    "g"
  );
  formula = formula.replace(bareUnitSlashPattern, (match) => {
    const normalizedUnit = match.replace(/\s*\/\s*/g, "/");
    const index = protectedGroups.push(`\\mathrm{${normalizedUnit}}`) - 1;
    return `__FORMULA_PROTECTED_${index}__`;
  });

  // Convert parenthesized and simple atom fractions to real LaTeX fractions.
  formula = formula.replace(/\(([^()\n]+)\)\s*\/\s*\(([^()\n]+)\)/g, "\\frac{$1}{$2}");
  formula = formula.replace(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/g, "\\frac{$1}{$2}");
  // Keep the match inside the current mathematical atom. The previous broad
  // pattern could start at the `s` in `\\sqrt{gR/3}` and turn the command
  // itself into a fraction. A plain identifier is sufficient here; indexed
  // and powered atoms are handled by the more specific pattern below.
  const compoundIdentifier = String.raw`[A-Za-z][A-Za-z0-9]*`;
  const compoundPattern = new RegExp(`(?<![A-Za-z\\\\])(${compoundIdentifier})\\s*/\\s*(${compoundIdentifier}|\\d+(?:\\.\\d+)?)`, "g");
  formula = formula.replace(compoundPattern, "\\frac{$1}{$2}");
  const fractionSymbol = String.raw`(?:[A-Za-z](?:_\{[^{}]+\}|_[A-Za-z0-9]+|\^\{[^{}]+\}|\^[A-Za-z0-9]+)?|[A-Za-z0-9]+|\d+(?:\.\d+)?)`;
  const fractionAtom = String.raw`(?:\\sqrt\{[^{}]+\}|${fractionSymbol})`;
  const fractionPattern = new RegExp(`(${fractionAtom})\\s*/\\s*(${fractionAtom})`, "g");
  formula = formula.replace(fractionPattern, "\\frac{$1}{$2}");

  formula = formula.replace(/__FORMULA_PROTECTED_(\d+)__/g, (_, index: string) => protectedGroups[Number(index)] ?? "");

  return formula
    .replace(/＝/g, "=")
    .replace(/×/g, "\\times ")
    .replace(/·/g, "\\cdot ")
    .replace(/\*/g, "\\cdot ")
    .replace(/□/g, "\\square")
    .replace(/◻/g, "\\square");
}

const FORMULA_HTML_CACHE_LIMIT = 512;
const formulaHtmlCache = new Map<string, string | null>();

export function renderFormulaHtml(value: string, displayMode = false): string | null {
  const cacheKey = `${displayMode ? "1" : "0"}\u0000${value}`;
  if (formulaHtmlCache.has(cacheKey)) {
    const cached = formulaHtmlCache.get(cacheKey)!;
    formulaHtmlCache.delete(cacheKey);
    formulaHtmlCache.set(cacheKey, cached);
    return cached;
  }
  let rendered: string | null;
  try {
    rendered = katex.renderToString(normalizeLatex(value), {
      displayMode,
      throwOnError: true,
      strict: "ignore",
      trust: false,
      output: "htmlAndMathml"
    });
  } catch {
    rendered = null;
  }
  formulaHtmlCache.set(cacheKey, rendered);
  if (formulaHtmlCache.size > FORMULA_HTML_CACHE_LIMIT) {
    const oldestKey = formulaHtmlCache.keys().next().value;
    if (oldestKey !== undefined) {
      formulaHtmlCache.delete(oldestKey);
    }
  }
  return rendered;
}

function unwrapLatexUnitWrapper(rawUnit: string): string {
  let current = decodeSafeLatexTokens(rawUnit).trim().replace(/^\$+|\$+$/g, "").trim();
  for (let pass = 0; pass < 4; pass += 1) {
    const cmdPrefix = /^\\(?:mathrm|text(?:rm|bf|sf|it|tt|normal)?|rm)\s*/.exec(current);
    if (cmdPrefix) {
      const rest = current.slice(cmdPrefix[0].length).trim();
      if (rest.startsWith("{")) {
        const group = readBalancedGroup(rest, 0, "{", "}");
        if (group && group.end === rest.length) {
          current = group.content.trim();
          continue;
        }
      } else if (cmdPrefix[0].startsWith("\\rm") && rest) {
        current = rest;
        continue;
      }
    }
    if (current.startsWith("{")) {
      const group = readBalancedGroup(current, 0, "{", "}");
      if (group && group.end === current.length) {
        current = group.content.trim();
        continue;
      }
    }
    break;
  }
  return current;
}

export function formulaWithUnit(expression: string, unit?: string): string {
  if (!unit) return expression;
  const cleanUnit = unwrapLatexUnitWrapper(unit);
  if (!cleanUnit) return expression;
  const canonicalizeUnit = (value: string) => decodeSafeLatexTokens(value)
    .replaceAll("²", "^2")
    .replaceAll("³", "^3")
    .replaceAll("⁰", "^0")
    .replaceAll("¹", "^1")
    .replaceAll("⁴", "^4")
    .replaceAll("⁵", "^5")
    .replaceAll("⁶", "^6")
    .replaceAll("⁷", "^7")
    .replaceAll("⁸", "^8")
    .replaceAll("⁹", "^9")
    .replaceAll("\\mathrm", "")
    .replaceAll("\\text", "")
    .replaceAll("\\rm", "")
    .replaceAll("\\;", "")
    .replaceAll("\\,", "")
    .replaceAll(" ", "")
    .replaceAll("{", "")
    .replaceAll("}", "")
    .replaceAll("$", "")
    .replaceAll("^", "")
    .replaceAll("_", "")
    .replaceAll("\\", "");
  const canonicalUnit = canonicalizeUnit(cleanUnit);
  if (canonicalUnit && canonicalizeUnit(expression).endsWith(canonicalUnit)) return expression;
  const safeUnit = cleanUnit.replace(/([%#&])/g, "\\$1");
  return `${expression}\\;\\mathrm{${safeUnit}}`;
}

const INLINE_GREEK_NAMES: Record<string, string> = {
  alpha: "\\alpha",
  beta: "\\beta",
  gamma: "\\gamma",
  delta: "\\delta",
  Delta: "\\Delta",
  theta: "\\theta",
  lambda: "\\lambda",
  mu: "\\mu",
  omega: "\\omega",
  Omega: "\\Omega",
  phi: "\\phi",
  rho: "\\rho",
  sigma: "\\sigma",
  tau: "\\tau"
};

/**
 * 将中文标题中裸露的单字母物理量下标（如 `弹簧原长l_0`、`初速度v_0`）与希腊字母英文名（如 `圆心角theta`）
 * 包装为行内 `$...$` 公式，供 `<MathText />` 渲染出标准物理排版，同时绝不误伤内部标识符。
 */
export function prettifyInlinePhysicsLabel(value: string): string {
  const text = decodeSafeLatexTokens(value || "").trim();
  if (!text || text.includes("$") || text.includes("\\(")) return text;
  let formatted = text.replace(
    /(?<![A-Za-z0-9_\\])([A-Za-z])_(\{[A-Za-z0-9+-]+\}|[A-Za-z0-9])(?![A-Za-z0-9_])/g,
    (_, base: string, sub: string) => `$${base}_${sub}$`
  );
  formatted = formatted.replace(
    /(?<![A-Za-z\\])(alpha|beta|gamma|delta|Delta|theta|lambda|mu|omega|Omega|phi|rho|sigma|tau)(?:_(\{[A-Za-z0-9+-]+\}|[A-Za-z0-9]))?(?![A-Za-z])/g,
    (full, greek: string, sub?: string) => {
      const mapped = INLINE_GREEK_NAMES[greek];
      if (!mapped) return full;
      return sub ? `$${mapped}_${sub}$` : `$${mapped}$`;
    }
  );
  return formatted;
}
