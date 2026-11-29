import katex from "katex";
import "katex/contrib/mhchem";
import {
  decodeSafeLatexTokens,
  restoreDamagedLatexCommands,
  SAFE_LATEX_BACKSLASH_TOKEN,
  splitFormulaTextBlocks
} from "./formulaProtocol.js";

const MATH_FUNC_WORDS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
  "sinh", "cosh", "tanh", "log", "exp", "sqrt", "lim", "max", "min", "mod", "ln"
]);

const KATEX_EXTRA_MACROS: Record<string, string> = {
  "\\degree": "^{\\circ}",
  "\\celsius": "^{\\circ}\\mathrm{C}",
  "\\dd": "\\mathrm{d}",
  "\\utilde": "\\underset{\\sim}{#1}",
  "\\overbracket": "\\overline{#1}",
  "\\underbracket": "\\underline{#1}"
};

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

function isSnakeCaseOrIdentifier(text: string): boolean {
  // e.g. `snake_case_id`, `max_score_value`, `MY_CONST_NAME`
  return /^[A-Za-z][A-Za-z0-9]{1,}(?:_[A-Za-z][A-Za-z0-9]{1,})+$/.test(text)
    || /^[A-Z]{2,}(?:_[A-Z0-9]+)+$/.test(text);
}

function isDateOrVersionOrPath(text: string): boolean {
  // Dates: `2026/11/28`, `2026-11-28`
  if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(text)) return true;
  // English ordinals or slash-joined ordinals: `1st`, `2nd`, `3rd`, `1st/2nd/3rd`
  if (/^\d+(?:st|nd|rd|th)(?:\s*\/\s*\d+(?:st|nd|rd|th))*$/i.test(text)) return true;
  // URLs or Windows/Unix paths
  if (/^(?:https?:\/\/|file:\/\/|[A-Za-z]:\\|\/[A-Za-z0-9._-]+\/)/.test(text)) return true;
  // Currency amounts or ranges: `$10`, `$5.50 ~ $12.80`, `$10 - $20`
  if (/^\$\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[-~～—]\s*\$\d+(?:,\d{3})*(?:\.\d+)?)?$/.test(text)) return true;
  return false;
}

function isPlainUnitRatio(text: string): boolean {
  // Plain integer ratios like `3/4`, `5/12`, `0/4` without operators or LaTeX commands
  if (/^\d+\s*\/\s*\d+$/.test(text)) return true;
  // Plain numeric unit divisions like `20 N/m`, `0.40m / 0.1s`
  const unit = String.raw`(?:cm|mm|km|m|ms|min|h|s|mg|kg|g|mN|kN|N|mJ|kJ|J|mW|kW|W|mV|kV|V|mA|A|Hz|kHz|MHz|Pa|kPa|eV|mol|L|mL|K|Ω|℃)`;
  if (new RegExp(`^\\d+(?:\\.\\d+)?\\s*${unit}\\s*\\/\\s*\\d*(?:\\.\\d+)?\\s*${unit}(?:\\^\\d+)?$`).test(text)) {
    return true;
  }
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

  // Reject unambiguous non-formula literals first
  if (isDateOrVersionOrPath(text) || isSnakeCaseOrIdentifier(text) || isPlainUnitRatio(text)) {
    return false;
  }

  // Strong mathematical operators (always math unless snake_case/path caught above)
  if (/[=^<>√≤≥≠≈≡∝∞±∓÷×∫∑∏∂∇]/.test(text)) {
    return true;
  }
  if (text.includes("_") && !isSnakeCaseOrIdentifier(text)) {
    // Allow genuine subscripts like `v_0`, `a_{n+1}`, `S_{刹3}`, `E_k`, reject multi-word snake_case
    if (/(?<![A-Za-z0-9_])(?:[A-Za-z]|[\u0391-\u03C9])_(?:\{[^{}]+\}|[A-Za-z0-9+-]{1,4})(?![A-Za-z0-9_])/.test(text)) {
      return true;
    }
  }

  // Explicit mathematical intervals or numeric sets such as `(-1, 3]` or `{1, -2}`
  if (isMathIntervalOrNumericSet(text)) {
    return true;
  }

  // Guard ordinary English phrases & hyphenated words (e.g. `Part 2`, `well-known`, `and/or`)
  if (looksLikeEnglishProsePhrase(text)) {
    return false;
  }

  // `+` or `*` operators, or mathematical `/` (excluding English word slashes like `and/or`, `he/she`, and dates)
  if (/[+*]/.test(text)) return true;
  if (
    text.includes("/")
    && !/^[A-Za-z]{2,}\s*\/\s*[A-Za-z]{2,}$/.test(text)
    && !/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(text)
  ) {
    return true;
  }

  // Single-letter variable with adjacent digit (e.g. `v0`, `R1`, `H2O`, `2m`, `3gR`, `10 N`),
  // strictly excluding English ordinals (`1st`, `2nd`, `3rd`, `4th`) and multi-letter words followed by space + digit (`Part 2`).
  if (/(?<![A-Za-z])[A-Za-z]\d/.test(text)) return true;
  const digitLetterMatch = /\d\s*([A-Za-z]+)/.exec(text);
  if (digitLetterMatch) {
    const suffix = digitLetterMatch[1]!;
    if (/^(?:st|nd|rd|th)$/i.test(suffix)) return false;
    if (suffix.length <= 3) return true;
  }

  return false;
}

export function readBalancedGroup(
  value: string,
  start: number,
  open: string,
  close: string
): { content: string; end: number } | null {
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
      && (index === 0 || !/[A-Za-z\\]/.test(value[index - 1] ?? ""));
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
      ? readBalancedGroup(value, cursor, value[cursor]!, value[cursor] === "(" ? ")" : "}")
      : null;
    if (group) {
      // Recurse inside radicand to support nested roots like `\sqrt[3]{\sqrt{x^2+1}}` or `√(√(x))`
      const normalizedInner = normalizeRootNotation(group.content);
      output += `\\sqrt${optionalIndex}{${normalizedInner}}`;
      index = group.end;
      continue;
    }

    // Support a bare single-token radicand (`sqrt x`, `√v_0`, `√v_{0}`)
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

export function normalizeMhchemBody(body: string): string {
  // Models frequently emit standard LaTeX or Unicode arrows & gas/precipitate symbols
  // inside `\ce{...}`, whereas KaTeX's mhchem expects `<=>`, `->`, `<-`, `^`, `v`.
  return body
    .replace(/\\xrightleftharpoons\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, "<=>[$2][$1]")
    .replace(/\\xrightleftharpoons\s*\{([^{}]*)\}/g, "<=>[$1]")
    .replace(/\\xrightarrow\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, "->[$2][$1]")
    .replace(/\\xrightarrow\s*\{([^{}]*)\}/g, "->[$1]")
    .replace(/\\xleftarrow\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, "<-[$2][$1]")
    .replace(/\\xleftarrow\s*\{([^{}]*)\}/g, "<-[$1]")
    .replace(/\\rightleftharpoons\b/g, "<=>")
    .replace(/\\(?:rightarrow|longrightarrow|to)\b/g, "->")
    .replace(/\\(?:leftarrow|longleftarrow)\b/g, "<-")
    .replace(/\\uparrow\b/g, " ^")
    .replace(/\\downarrow\b/g, " v")
    .replace(/⇌|⇄|⇆/g, "<=>")
    .replace(/→|⟶/g, "->")
    .replace(/←|⟵/g, "<-")
    .replace(/↑/g, " ^")
    .replace(/↓/g, " v")
    .replace(/Δ/g, "\\Delta ");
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

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
  "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
  "⁺": "+", "⁻": "-"
};

const SUBSCRIPT_CHAR_MAP: Record<string, string> = {
  "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4",
  "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9",
  "₊": "+", "₋": "-"
};

function normalizeUnicodeScriptsAndSymbols(formula: string): string {
  let out = formula
    // Group contiguous Unicode superscripts/subscripts: `v²` -> `v^{2}`, `s⁻¹` -> `s^{-1}`, `x₁₂` -> `x_{12}`
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (run) => `^{${Array.from(run, (c) => SUPERSCRIPT_CHAR_MAP[c] ?? c).join("")}}`)
    .replace(/[₀₁₂₃₄₅₆₇₈₉₊₋]+/g, (run) => `_{${Array.from(run, (c) => SUBSCRIPT_CHAR_MAP[c] ?? c).join("")}}`);

  // Greek letters, math relations, arrows, sets, calculus, geometry
  const unicodeMap: ReadonlyArray<[RegExp, string]> = [
    [/α/g, "\\alpha "], [/β/g, "\\beta "], [/γ/g, "\\gamma "], [/δ/g, "\\delta "],
    [/ε/g, "\\varepsilon "], [/ζ/g, "\\zeta "], [/η/g, "\\eta "], [/θ/g, "\\theta "],
    [/ϑ/g, "\\vartheta "], [/ι/g, "\\iota "], [/κ/g, "\\kappa "], [/λ/g, "\\lambda "],
    [/μ/g, "\\mu "], [/ν/g, "\\nu "], [/ξ/g, "\\xi "], [/π/g, "\\pi "],
    [/ϖ/g, "\\varpi "], [/ρ/g, "\\rho "], [/ϱ/g, "\\varrho "], [/σ/g, "\\sigma "],
    [/ς/g, "\\varsigma "], [/τ/g, "\\tau "], [/υ/g, "\\upsilon "], [/φ/g, "\\varphi "],
    [/ϕ/g, "\\phi "], [/χ/g, "\\chi "], [/ψ/g, "\\psi "], [/ω/g, "\\omega "],
    [/Γ/g, "\\Gamma "], [/Δ/g, "\\Delta "], [/Θ/g, "\\Theta "], [/Λ/g, "\\Lambda "],
    [/Ξ/g, "\\Xi "], [/Π/g, "\\Pi "], [/Σ/g, "\\Sigma "], [/Υ/g, "\\Upsilon "],
    [/Φ/g, "\\Phi "], [/Ψ/g, "\\Psi "], [/Ω/g, "\\Omega "],
    [/℃/g, "^{\\circ}\\mathrm{C}"],
    [/(?<!\^\{)\\?°/g, "^{\\circ}"],
    [/＝/g, "="],
    [/−/g, "-"],
    [/×/g, "\\times "],
    [/[·⋅]/g, "\\cdot "],
    [/÷/g, "\\div "],
    [/±/g, "\\pm "],
    [/∓/g, "\\mp "],
    [/≤/g, "\\le "],
    [/≥/g, "\\ge "],
    [/≠/g, "\\neq "],
    [/≈/g, "\\approx "],
    [/≡/g, "\\equiv "],
    [/∝/g, "\\propto "],
    [/∞/g, "\\infty "],
    [/⇌|⇄|⇆/g, "\\rightleftharpoons "],
    [/⇒/g, "\\Rightarrow "],
    [/⇐/g, "\\Leftarrow "],
    [/⇔/g, "\\Leftrightarrow "],
    [/↔/g, "\\leftrightarrow "],
    [/→/g, "\\to "],
    [/←/g, "\\leftarrow "],
    [/∈/g, "\\in "],
    [/∉/g, "\\notin "],
    [/⊂/g, "\\subset "],
    [/⊃/g, "\\supset "],
    [/⊆/g, "\\subseteq "],
    [/⊇/g, "\\supseteq "],
    [/∪/g, "\\cup "],
    [/∩/g, "\\cap "],
    [/∅/g, "\\emptyset "],
    [/∀/g, "\\forall "],
    [/∃/g, "\\exists "],
    [/∂/g, "\\partial "],
    [/∇/g, "\\nabla "],
    [/∬/g, "\\iint "],
    [/∮/g, "\\oint "],
    [/∫/g, "\\int "],
    [/∑/g, "\\sum "],
    [/∏/g, "\\prod "],
    [/∠/g, "\\angle "],
    [/⊥/g, "\\perp "],
    [/∥/g, "\\parallel "],
    [/∴/g, "\\therefore "],
    [/∵/g, "\\because "],
    [/½/g, "\\frac{1}{2}"],
    [/¼/g, "\\frac{1}{4}"],
    [/¾/g, "\\frac{3}{4}"],
    [/′/g, "'"],
    [/″/g, "''"],
    [/□|◻/g, "\\square"]
  ];

  for (const [pattern, replacement] of unicodeMap) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function repairMissingBracesBeforeRight(formula: string): string {
  let out = formula;
  let searchFrom = 0;
  while (searchFrom < out.length) {
    const rest = out.slice(searchFrom);
    const match = /\\right(?![A-Za-z])/.exec(rest);
    if (!match) break;
    const rightIndex = searchFrom + match.index;
    const prefix = out.slice(0, rightIndex);
    let depth = 0;
    for (let i = 0; i < prefix.length; i += 1) {
      if (prefix[i] === "\\" && i + 1 < prefix.length) {
        i += 1;
        continue;
      }
      if (prefix[i] === "{") depth += 1;
      else if (prefix[i] === "}" && depth > 0) depth -= 1;
    }
    if (depth > 0) {
      const insertion = "}".repeat(depth);
      out = `${prefix}${insertion}${out.slice(rightIndex)}`;
      searchFrom = rightIndex + insertion.length + match[0].length;
    } else {
      searchFrom = rightIndex + match[0].length;
    }
  }
  return out;
}

/**
 * Protects bare physical/chemical units containing `/` (e.g. `m/s`, `m/s^{2}`, `g/cm^{3}`,
 * `kg\cdot m/s`, `N/m`, `mol/L`, `km/h`) from being rewritten into stacked `\frac`.
 * Strictly avoids mistaking symbolic equations such as `a=F/m` or `v=s/t` for units.
 */
function protectBareUnitSlashes(formula: string, protectedGroups: string[]): string {
  // Multi-letter or unambiguous SI/chemistry compound units
  const multiUnit = String.raw`(?:cm|mm|km|dm|nm|μm|ms|min|kg|mg|Hz|kHz|MHz|GHz|kN|mN|kJ|mJ|kW|mW|Pa|kPa|MPa|kV|mV|mA|μA|mol|mmol|mL|eV|MeV|GeV|kWh|rad|deg|kΩ|MΩ|Ω|℃)`;
  const singleOrMultiUnit = String.raw`(?:${multiUnit}|m|s|h|g|N|J|W|V|A|C|K|L)`;
  const powSuffix = String.raw`(?:\s*\^\s*(?:\{[^{}]+\}|[+-]?\d+))?`;

  // 1. Compound prefix with dot-product like `kg\cdot m/s` or `N\cdot m/s`
  let out = formula.replace(
    new RegExp(
      `(?<![A-Za-z\\\\])(${singleOrMultiUnit}\\s*(?:\\\\cdot\\s*|·\\s*)${singleOrMultiUnit}\\s*\\/\\s*${singleOrMultiUnit}${powSuffix})(?![A-Za-z])`,
      "g"
    ),
    (match) => {
      const normalized = match.replace(/\s*\/\s*/g, "/");
      const idx = protectedGroups.push(`\\mathrm{${normalized}}`) - 1;
      return `__FORMULA_PROTECTED_${idx}__`;
    }
  );

  // 2. Any slash where at least one side is a multi-letter/unambiguous unit (e.g. `g/cm^{3}`, `km/h`, `mol/L`, `J/kg`, `m/ms`)
  const multiEitherSide = new RegExp(
    `(?<![A-Za-z\\\\])((?:${multiUnit}\\s*\\/\\s*${singleOrMultiUnit}|${singleOrMultiUnit}\\s*\\/\\s*${multiUnit})${powSuffix})(?![A-Za-z])`,
    "g"
  );
  out = out.replace(multiEitherSide, (match) => {
    const normalized = match.replace(/\s*\/\s*/g, "/");
    const idx = protectedGroups.push(`\\mathrm{${normalized}}`) - 1;
    return `__FORMULA_PROTECTED_${idx}__`;
  });

  // 3. Canonical single-letter physics unit pairs (`m/s`, `N/m`, `N/C`, `V/m`, `J/s`, `J/K`, `W/m`, `C/s`, `g/L`, `A/m`)
  // ONLY when preceded by whitespace, a number, `}`, `)`, or `\;`/`\,` — never after `=` (preserves `a=F/m`, `U/I`, `s/t`).
  const canonicalSinglePairs = String.raw`(?:m\s*\/\s*s|N\s*\/\s*m|N\s*\/\s*C|V\s*\/\s*m|J\s*\/\s*s|J\s*\/\s*K|W\s*\/\s*m|C\s*\/\s*s|C\s*\/\s*m|g\s*\/\s*L|A\s*\/\s*m|K\s*\/\s*m)${powSuffix}`;
  out = out.replace(
    new RegExp(`((?:^|[\\d})\\s]|\\\\[,;:]))(${canonicalSinglePairs})(?![A-Za-z])`, "g"),
    (_full, lead: string, unitMatch: string) => {
      const normalized = unitMatch.replace(/\s*\/\s*/g, "/");
      const idx = protectedGroups.push(`\\mathrm{${normalized}}`) - 1;
      return `${lead}__FORMULA_PROTECTED_${idx}__`;
    }
  );

  return out;
}

export function normalizeLatex(value: string): string {
  // IMPORTANT: Restore JSON control characters (`\t`, `\f`, `\r`, `\b`, `\n`) BEFORE `.trim()`,
  // otherwise leading damaged commands like `"\to"`, `"\frac{1}{2}"`, `"\right"` get stripped by `.trim()`!
  let formula = restoreDamagedLatexCommands(decodeSafeLatexTokens(value)).trim()
    .replace(/^```(?:latex|tex)?\s*/i, "")
    .replace(/\s*```$/, "");

  // Strip balanced outer math delimiters (without stripping when multiple separate inline formulas exist)
  const delimiterPairs: Array<[string, string]> = [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]];
  for (const [start, end] of delimiterPairs) {
    if (formula.startsWith(start) && formula.endsWith(end) && formula.length > start.length + end.length) {
      const inner = formula.slice(start.length, -end.length);
      const hasNestedDelimiter = start.includes("$") && inner.includes("$");
      if (!hasNestedDelimiter) {
        formula = inner.trim();
        break;
      }
    }
  }

  // Repair missing closing braces immediately before `\right`
  formula = repairMissingBracesBeforeRight(formula);

  // Protect `\ce{...}`, `\pu{...}`, `\text*`, `\mathrm`, `\operatorname`, `\begin{...}`, `\end{...}`
  // BEFORE Unicode/slash/asterisk rewrites so environments like `aligned*`, chemical reactions,
  // and textual labels stay 100% intact.
  const protectedGroups: string[] = [];
  formula = protectBalancedCommandGroups(
    formula,
    ["ce", "pu", "mathrm", "text", "textbf", "textrm", "textit", "textsf", "texttt", "textup", "textnormal", "operatorname", "begin", "end"],
    protectedGroups
  );

  // Normalize Unicode powers/subscripts & Greek/math symbols before root & fraction passes
  formula = normalizeUnicodeScriptsAndSymbols(formula);

  // Fix common unbraced two-letter physics subscripts like `v_By` -> `v_{By}`, `y_BC` -> `y_{BC}`
  formula = formula.replace(/_([A-Z][A-Za-z0-9]{1,2})(?![A-Za-z0-9}])/g, "_{$1}");

  // Normalize `sqrt(...)` / `√(...)` / `√v_0` (including nested roots)
  formula = normalizeRootNotation(formula);

  // Protect dates (`2026/11/28`) and chained divisions (`a/b/c`) from slash-to-fraction mangling
  formula = formula.replace(/\b\d{4}\/\d{1,2}\/\d{1,2}\b/g, (dateMatch) => {
    const idx = protectedGroups.push(`\\mathrm{${dateMatch}}`) - 1;
    return `__FORMULA_PROTECTED_${idx}__`;
  });

  // Protect bare physical/chemical unit slashes
  formula = protectBareUnitSlashes(formula, protectedGroups);

  // Convert parenthesized and simple atom fractions to real LaTeX fractions (never breaking chained `a/b/c`,
  // English word slashes like `and/or`, or partial words like `2 / Unit` -> `\frac{2}{U}nit`).
  formula = formula.replace(/(?<!\/\s*)\(([^()\n]+)\)\s*\/\s*\(([^()\n]+)\)(?!\s*\/)/g, "\\frac{$1}{$2}");
  formula = formula.replace(/(?<!\/\s*)(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?!\s*\/)/g, "\\frac{$1}{$2}");

  const ENGLISH_SLASH_WORDS = new Set(["and", "or", "he", "she", "his", "her", "yes", "no", "true", "false", "on", "off", "in", "out", "up", "down", "part", "unit", "step", "well", "known", "snake", "case"]);
  const compoundIdentifier = String.raw`[A-Za-z][A-Za-z0-9]{0,2}`;
  const compoundPattern = new RegExp(
    `(?<![A-Za-z\\\\/])(${compoundIdentifier})\\s*\\/\\s*(${compoundIdentifier}|\\d+(?:\\.\\d+)?)(?![A-Za-z]|\\s*\\/)`,
    "g"
  );
  formula = formula.replace(compoundPattern, (full, left: string, right: string) => {
    if (ENGLISH_SLASH_WORDS.has(left.toLowerCase()) || ENGLISH_SLASH_WORDS.has(right.toLowerCase())) {
      return full;
    }
    return `\\frac{${left}}{${right}}`;
  });

  const fractionSymbol = String.raw`(?:[A-Za-z](?:_\{[^{}]+\}|_[A-Za-z0-9]+|\^\{[^{}]+\}|\^[A-Za-z0-9]+)?|[A-Za-z][A-Za-z0-9]{0,2}|\d+(?:\.\d+)?)`;
  const fractionAtom = String.raw`(?:\\sqrt(?:\[[^\]]+\])?\{[^{}]+\}|${fractionSymbol})`;
  const fractionPattern = new RegExp(`(?<!\\/\\s*)(${fractionAtom})\\s*\\/\\s*(${fractionAtom})(?![A-Za-z]|\\s*\\/)`, "g");
  formula = formula.replace(fractionPattern, (full, left: string, right: string, offset: number, src: string) => {
    if (!/[\\^_]/.test(left) && /[A-Za-z]/.test(src[offset - 1] ?? "")) {
      return full;
    }
    if (ENGLISH_SLASH_WORDS.has(left.toLowerCase()) || ENGLISH_SLASH_WORDS.has(right.toLowerCase())) {
      return full;
    }
    return `\\frac{${left}}{${right}}`;
  });

  // Protect starred LaTeX operator commands (`\operatorname*`, `\lim*`, etc.) from `*` -> `\cdot `
  formula = formula.replace(/\\(?:operatorname|lim|max|min|sup|inf|sum|prod)\*/g, (starredCmd) => {
    const idx = protectedGroups.push(starredCmd) - 1;
    return `__FORMULA_PROTECTED_${idx}__`;
  });

  // Replace standalone multiplication `*` with `\cdot `, preserving `^*`, `^{*}`, `_*`
  formula = formula.replace(/(?<![^_{])\*/g, "\\cdot ");

  // Restore protected command groups
  formula = formula.replace(/__FORMULA_PROTECTED_(\d+)__/g, (_, index: string) => protectedGroups[Number(index)] ?? "");

  // Insert a clean separating space after tight LaTeX line breaks `\\` immediately followed by a letter
  // (e.g. `\\c` -> `\\ c`, `\\v_B` -> `\\ v_B`) so downstream parsers never misread `\\v` as `\v`.
  formula = formula.replace(/(?<!\\)\\\\(?=[A-Za-z])/g, "\\\\ ");

  return formula;
}

function hasTopLevelUnescapedAmpersand(formula: string): boolean {
  let envDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < formula.length; i += 1) {
    const ch = formula[i]!;
    if (ch === "\\") {
      if (formula.startsWith("\\begin{", i)) envDepth += 1;
      else if (formula.startsWith("\\end{", i)) envDepth = Math.max(0, envDepth - 1);
      i += 1;
      continue;
    }
    if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "&" && envDepth === 0 && braceDepth === 0) return true;
  }
  return false;
}

function balanceLeftRightDelimiters(formula: string): string {
  const tokens: Array<{ index: number; length: number; kind: "left" | "right" }> = [];
  const re = /\\(left|right)(?![A-Za-z])/g;
  for (const m of formula.matchAll(re)) {
    if (m.index === undefined) continue;
    tokens.push({ index: m.index, length: m[0].length, kind: m[1] as "left" | "right" });
  }
  if (tokens.length === 0) return formula;

  let depth = 0;
  const strayRights: Array<{ index: number; length: number }> = [];
  for (const tok of tokens) {
    if (tok.kind === "left") {
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
    } else {
      strayRights.push({ index: tok.index, length: tok.length });
    }
  }

  let out = formula;
  for (let i = strayRights.length - 1; i >= 0; i -= 1) {
    const stray = strayRights[i]!;
    out = out.slice(0, stray.index) + out.slice(stray.index + stray.length);
  }
  if (depth > 0) {
    out += "\\right.".repeat(depth);
  }
  return out;
}

function balanceNonEmptyBraces(formula: string): string {
  // Drop stray `}`, and close unclosed `{` ONLY when the open group has actual non-empty content
  // (never silently close truncated empty argument tails like `\frac{1}{`).
  let out = "";
  const openStarts: number[] = [];
  for (let i = 0; i < formula.length; i += 1) {
    const ch = formula[i]!;
    if (ch === "\\" && i + 1 < formula.length) {
      out += ch + formula[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "{") {
      openStarts.push(out.length);
      out += ch;
    } else if (ch === "}") {
      if (openStarts.length > 0) {
        openStarts.pop();
        out += ch;
      }
    } else {
      out += ch;
    }
  }
  if (openStarts.length > 0) {
    // Verify the innermost unclosed brace is non-empty (not a truncated trailing `{`)
    const lastOpen = openStarts[openStarts.length - 1]!;
    const tailContent = out.slice(lastOpen + 1).trim();
    if (tailContent.length > 0) {
      out += "}".repeat(openStarts.length);
    }
  }
  return out;
}

function aggressiveLatexRepairForRetry(normalized: string): string {
  let repaired = normalized
    // Escape unescaped `%` or `#` that frequently break KaTeX (e.g. `50%`, `#1`)
    .replace(/(?<!\\)%/g, "\\%")
    .replace(/(?<!\\)#/g, "\\#")
    // Map KaTeX-unsupported starred sub-environments to their KaTeX equivalents
    .replace(/\\(begin|end)\{(aligned|gathered|cases)\*\}/g, "\\$1{$2}")
    // Replace KaTeX-unsupported legacy commands
    .replace(/\\textcircled\{([^{}]+)\}/g, "\\bigcirc\\!\\text{$1}")
    .replace(/\\rm\s+/g, "\\mathrm ")
    // Strip dangling trailing lone backslash (not `\\`)
    .replace(/(?<!\\)\\$/, "");

  repaired = balanceLeftRightDelimiters(repaired);
  repaired = balanceNonEmptyBraces(repaired);

  // Wrap top-level `&` outside any environment in `aligned`
  if (hasTopLevelUnescapedAmpersand(repaired)) {
    repaired = `\\begin{aligned}${repaired}\\end{aligned}`;
  }
  return repaired;
}

/**
 * Generates clean, human-readable Unicode mathematical text for Tier-3 fallback
 * when an input is genuinely malformed and cannot be compiled by KaTeX even after repair.
 */
export function buildReadableFallbackText(raw: string): string {
  let text = decodeSafeLatexTokens(raw).trim()
    .replace(/^\$\$|\$\$$/g, "")
    .replace(/^\\\[|\\\]$/g, "")
    .replace(/^\\\(|\\\)$/g, "")
    .replace(/^\$|\$$/g, "")
    .trim();

  text = restoreDamagedLatexCommands(text)
    .replace(/\\ce\{([^{}]*)\}/g, (_m, body: string) => normalizeMhchemBody(body))
    .replace(/\\pu\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:text|textbf|textrm|textit|textsf|texttt|mathrm|mathbf|mathit|boldsymbol|bm)\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)")
    .replace(/\\sqrt\{([^{}]+)\}/g, "√($1)")
    .replace(/\\times\b/g, "×")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\div\b/g, "÷")
    .replace(/\\pm\b/g, "±")
    .replace(/\\le(?:q)?\b/g, "≤")
    .replace(/\\ge(?:q)?\b/g, "≥")
    .replace(/\\ne(?:q)?\b/g, "≠")
    .replace(/\\approx\b/g, "≈")
    .replace(/\\infty\b/g, "∞")
    .replace(/\\rightleftharpoons\b/g, "⇌")
    .replace(/\\(?:rightarrow|longrightarrow|to)\b/g, "→")
    .replace(/\\Rightarrow\b/g, "⇒")
    .replace(/\\alpha\b/g, "α").replace(/\\beta\b/g, "β").replace(/\\gamma\b/g, "γ")
    .replace(/\\delta\b/g, "δ").replace(/\\Delta\b/g, "Δ").replace(/\\theta\b/g, "θ")
    .replace(/\\lambda\b/g, "λ").replace(/\\mu\b/g, "μ").replace(/\\pi\b/g, "π")
    .replace(/\\rho\b/g, "ρ").replace(/\\sigma\b/g, "σ").replace(/\\omega\b/g, "ω")
    .replace(/\\Omega\b/g, "Ω").replace(/\\phi\b|\\varphi\b/g, "φ").replace(/\\Phi\b/g, "Φ")
    .replace(/\\left|\\right/g, "")
    .replace(/\\[,;:!]|\\quad\b|\\qquad\b/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  return text || raw.trim();
}

export interface FormulaRenderResult {
  html: string | null;
  normalized: string;
  repaired: boolean;
  fallbackText: string;
}

export interface FormulaRenderOptions {
  displayMode?: boolean;
  output?: "htmlAndMathml" | "html" | "mathml";
}

function tryKatexRender(
  latex: string,
  displayMode: boolean,
  output: "htmlAndMathml" | "html" | "mathml"
): string | null {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      strict: "ignore",
      trust: false,
      output,
      macros: { ...KATEX_EXTRA_MACROS }
    });
  } catch {
    return null;
  }
}

/**
 * Three-tier resilient KaTeX compiler (strictly zero red `.katex-error` output):
 * - Tier 1: normalized LaTeX + mhchem + standard macros (`throwOnError: true`)
 * - Tier 2: structural auto-repair retry (`balanceLeftRight`, non-empty braces, `%`/`#`, top-level `&`)
 * - Tier 3: returns `html: null` with clean readable `fallbackText` for gentle UI rendering.
 */
export function renderFormulaResult(
  value: string,
  options?: FormulaRenderOptions
): FormulaRenderResult {
  const displayMode = Boolean(options?.displayMode);
  const output = options?.output ?? "htmlAndMathml";
  const normalized = normalizeLatex(value);

  // Tier 1
  const tier1 = tryKatexRender(normalized, displayMode, output);
  if (tier1) {
    return {
      html: tier1,
      normalized,
      repaired: false,
      fallbackText: value
    };
  }

  // Tier 2
  const repairedLatex = aggressiveLatexRepairForRetry(normalized);
  if (repairedLatex && repairedLatex !== normalized) {
    const tier2 = tryKatexRender(repairedLatex, displayMode, output);
    if (tier2) {
      return {
        html: tier2,
        normalized: repairedLatex,
        repaired: true,
        fallbackText: value
      };
    }
  }

  // Tier 3 (graceful fallback, never red KaTeX error HTML)
  return {
    html: null,
    normalized,
    repaired: false,
    fallbackText: buildReadableFallbackText(value)
  };
}

function escapeHtmlBasic(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

const OFFLINE_PROTECTED_ENV_RE =
  /\\begin\{(cases|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|array|aligned|gathered)\*?\}[\s\S]*?\\end\{\1\*?\}/g;

const LATEX_LINEBREAK_SPLIT_RE =
  /\\\\\s*\[[^\]]*\]|\\\\(?=\s*(?:\\|[^A-Za-z\\]|[A-Za-z](?![A-Za-z])|$))/g;

function splitLatexLineBreaksSafely(input: string): string[] {
  if (!input.includes("\\\\")) return [input];
  const protectedEnvs: string[] = [];
  const masked = input.replace(OFFLINE_PROTECTED_ENV_RE, (match) => {
    const idx = protectedEnvs.push(match) - 1;
    return `\uE450${idx}\uE451`;
  });
  const restore = (segment: string) =>
    segment.replace(/\uE450(\d+)\uE451/g, (_m, idxStr: string) => protectedEnvs[Number(idxStr)] ?? "");

  return masked
    .split(LATEX_LINEBREAK_SPLIT_RE)
    .map((part) =>
      restore(part)
        .replace(/^\s*\[(?:\s*-?\d+(?:\.\d+)?\s*(?:pt|em|ex|mm|cm|px)\s*)\]\s*/i, "")
        .trim()
    )
    .filter((part) => part.length > 0);
}

function renderOfflineMathExpression(latex: string, displayMode: boolean): string {
  const lines = splitLatexLineBreaksSafely(latex);
  if (lines.length > 1) {
    return lines
      .map((line) => {
        const res = renderFormulaResult(line, { displayMode, output: "mathml" });
        return res.html ?? `<span class="formula-fallback">${escapeHtmlBasic(res.fallbackText)}</span>`;
      })
      .join("<br/>");
  }
  const single = lines[0] ?? latex;
  const res = renderFormulaResult(single, { displayMode, output: "mathml" });
  if (res.html) return res.html;
  return `<span class="formula-fallback">${escapeHtmlBasic(res.fallbackText)}</span>`;
}

/**
 * Shared offline MathML renderer for printable HTML handouts and standalone commercial reports.
 * Supports mhchem (`\ce`/`\pu`), full normalization, Tier-2 repair, multi-line `\\[4pt]` splits,
 * and zero-red-error fallback.
 */
export function renderOfflineFormulaHtml(
  raw: string,
  options?: { preferFormula?: boolean }
): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const looksPureFormula = Boolean(
    options?.preferFormula
    && !/[\u3400-\u9fff]/.test(trimmed)
    && !trimmed.includes("\n")
    && isLikelyFormula(trimmed)
  );
  if (looksPureFormula) {
    return renderOfflineMathExpression(trimmed, false);
  }

  const blocks = splitFormulaTextBlocks(raw);
  return blocks
    .map((block) => {
      if (block.type === "math") {
        return renderOfflineMathExpression(block.value, block.display);
      }
      const textLines = splitLatexLineBreaksSafely(block.value);
      return textLines
        .map((seg) => escapeHtmlBasic(seg).replace(/\r?\n/g, "<br/>"))
        .join("<br/>");
    })
    .join("");
}
