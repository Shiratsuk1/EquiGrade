import type { FinalAnswerRule, SubjectId, SubquestionRubric } from "../../shared/types.js";
import { comparePhysicsAnswer, type PhysicsAnswerComparisonStatus } from "../physicsAnswerEquivalence.js";
import { verifyChemistryAnswerAgainstRules, verifyExtendedChoiceOrBooleanAgainstRules } from "./chemistryVerifier.js";
import { verifyMathExpressionAgainstRules } from "./mathExpressionVerifier.js";
import { compareSymbolicExpressionsByProbing, parseSymbolicPhysicsExpression } from "./symbolicEvaluator.js";
import { comparePhysicalUnitValues, parsePhysicalUnitExpression } from "./unitDimensions.js";
import type {
  SymbolicPrecheckSummary,
  SymbolicPrecisionRelation,
  SymbolicValueRelation
} from "./types.js";

function normalizeChoiceSet(raw: string): string | null {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .toUpperCase();
  if (!cleaned || !/^[A-F]{1,6}$/.test(cleaned)) return null;
  return [...new Set(cleaned.split(""))].sort().join("");
}

interface RadicalTerm {
  sign: -1 | 0 | 1;
  /** Exact rational square-free representation: sign * sqrt(numerator / denominator) */
  squaredNumerator: bigint;
  squaredDenominator: bigint;
}

function bigintGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x === 0n ? 1n : x;
}

function parsePositiveInt(token: string | undefined): bigint | null {
  if (!token || !/^\d+$/.test(token)) return null;
  const val = BigInt(token);
  return val >= 0n ? val : null;
}

function hasMultiPartTupleDelimiter(raw: string): boolean {
  const normalized = raw
    .normalize("NFKC")
    .replace(/\\(?:quad|;|,|:|!)/g, " ")
    .trim();
  if (!normalized) return false;
  if (/[,，;；、]/.test(normalized)) return true;
  if (/\$\s+\$/.test(normalized)) return true;
  const withoutMathDelims = normalized
    .replace(/\$/g, " ")
    .trim();
  // Detect two distinct whitespace-separated numeric/radical/fraction tokens (e.g. "4  4\sqrt{2}")
  return /(?:\d|\})\s+(?=[+-]?\d|\\sqrt|√|\\frac)/.test(withoutMathDelims);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripTrailingUnitForTuplePart(part: string, ruleUnit?: string): string {
  let s = part
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:quad|;|,|:)/g, " ")
    .trim();
  if (s.includes("=")) {
    s = s.slice(s.lastIndexOf("=") + 1).trim();
  }
  s = s.replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1").trim();
  if (ruleUnit) {
    const cleanUnit = ruleUnit
      .normalize("NFKC")
      .replace(/\$/g, "")
      .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\s+/g, "")
      .trim();
    if (cleanUnit) {
      const pattern = new RegExp(`\\s*${[...cleanUnit].map(escapeRegExp).join("\\s*")}\\s*$`);
      const stripped = s.replace(pattern, "").trim();
      if (stripped && stripped !== s) {
        s = stripped;
      }
    }
  }
  // Also strip common trailing SI composite units on pure numeric/radical parts (e.g. "4 m/s", "4\sqrt{2}m/s")
  s = s.replace(/\s*(?:m\/s\^2|m\/s|cm\/s|km\/h|m\/min|N\/m|kg\/m\^3|J·s)\s*$/, "").trim();
  return s;
}

function splitTupleExpressionParts(raw: string): string[] {
  const normalized = raw
    .normalize("NFKC")
    .replace(/\\(?:quad|;|,|:|!)/g, " ")
    .trim();
  if (!hasMultiPartTupleDelimiter(raw)) return [];
  if (/[,，;；、]/.test(normalized)) {
    return normalized.split(/[,，;；、]+/).map((p) => p.trim()).filter(Boolean);
  }
  if (/\$\s+\$/.test(normalized)) {
    return normalized
      .split(/\$\s+\$/)
      .map((p) => p.replace(/\$/g, "").trim())
      .filter(Boolean);
  }
  const cleaned = normalized
    .replace(/\$/g, " ")
    .replace(/\\(?:quad|;|,|:)/g, " ")
    .trim();
  return cleaned
    .split(/\s+(?=[+-]?\d|\\sqrt|√|\\frac)/)
    .map((p) => p.trim())
    .filter(Boolean);
}

type CanonicalDirection =
  | "left"
  | "right"
  | "up"
  | "down"
  | "cw"
  | "ccw"
  | "inward"
  | "outward"
  | "up_slope"
  | "down_slope";

const DIRECTION_RULES: ReadonlyArray<{ pattern: RegExp; dir: CanonicalDirection }> = [
  { pattern: /(?:沿斜面向上|斜向上)/, dir: "up_slope" },
  { pattern: /(?:沿斜面向下|斜向下)/, dir: "down_slope" },
  { pattern: /(?:垂直纸面向里|向里)/, dir: "inward" },
  { pattern: /(?:垂直纸面向外|向外)/, dir: "outward" },
  { pattern: /(?:顺时针|\bclockwise\b)/i, dir: "cw" },
  { pattern: /(?:逆时针|\bcounterclockwise\b)/i, dir: "ccw" },
  { pattern: /(?:水平向左|向左|左方|左侧|\bleft\b)/i, dir: "left" },
  { pattern: /(?:水平向右|向右|右方|右侧|\bright\b)/i, dir: "right" },
  { pattern: /(?:竖直向上|向上|上方|上侧|\bup\b)/i, dir: "up" },
  { pattern: /(?:竖直向下|向下|下方|下侧|\bdown\b)/i, dir: "down" }
];

function extractTrailingDirectionAndClean(raw: string): { body: string; direction?: CanonicalDirection } {
  let body = raw.trim();
  let direction: CanonicalDirection | undefined;

  // Check trailing parenthesized or comma-separated or \text{}/\mathrm{} direction suffix
  const suffixPatterns = [
    /^(.*?)(?:[，,;；\s]*[（(]\s*(?:方向\s*[:：]?\s*)?([^（）()]+)\s*[）)])\s*$/,
    /^(.*?)(?:[，,;；]\s*(?:方向\s*[:：]?\s*)?([^\d\\$]+))\s*$/,
    /^(.*?)(?:\\[,;:!\s]*\\(?:text|textrm|mathrm)\s*\{\s*(?:方向\s*[:：]?\s*)?([^{}]+)\s*\})\s*$/,
    /^(.*?)(?:\s+(?:方向\s*[:：]?\s*)?(?:水平向左|水平向右|竖直向上|竖直向下|沿斜面向上|沿斜面向下|垂直纸面向里|垂直纸面向外|顺时针|逆时针|向左|向右|向上|向下|left|right|up|down))\s*$/i
  ];

  for (const sp of suffixPatterns) {
    const m = sp.exec(body);
    if (!m) continue;
    const candidateDirText = m[2] ?? m[0].slice(m[1]!.length);
    const matchedRule = DIRECTION_RULES.find((r) => r.pattern.test(candidateDirText));
    if (matchedRule && m[1]!.trim()) {
      direction = matchedRule.dir;
      body = m[1]!.replace(/\\[,;:!]$/, "").trim();
      break;
    }
  }

  return { body, ...(direction ? { direction } : {}) };
}

function extractTrailingUnitFromTail(tailRaw: string): { unit?: string; valid: boolean } {
  const cleanedTail = tailRaw
    .replace(/\\(?:quad|qquad|,|;|:|!)/g, " ")
    .replace(/\\(?:mathrm|text|textrm|operatorname)\s*\{([^{}]*)\}/g, "$1")
    .trim();
  if (!cleanedTail) return { valid: true };
  // Never swallow arithmetic operators, digits, comparison signs, or tolerance markers as a unit!
  if (/^[+\-/*×·∙^=~～±\d]|^\\(?:times|cdot|pm|mp|sqrt|frac|dfrac|tfrac)\b|^[eE][+-]?\d/.test(cleanedTail)) {
    return { valid: false };
  }
  const parsed = parsePhysicalUnitExpression(cleanedTail);
  if (!parsed) return { valid: false };
  return { unit: parsed.normalized, valid: true };
}

interface ParsedRadicalWithMeta {
  term: RadicalTerm;
  unit?: string;
  direction?: CanonicalDirection;
}

function parseExactRadicalWithMeta(raw: string): ParsedRadicalWithMeta | null {
  if (hasMultiPartTupleDelimiter(raw)) return null;

  let working = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|displaystyle|textstyle)\b/g, "")
    .replace(/[−–—﹣]/g, "-")
    .trim();
  if (!working) return null;

  // 1. Extract explicit trailing direction phrase BEFORE touching text wrappers
  const dirExtracted = extractTrailingDirectionAndClean(working);
  working = dirExtracted.body;
  const direction = dirExtracted.direction;

  // 2. Extract explicit trailing unit (either wrapped in \mathrm{}/\text{} or whitespace-separated valid SI unit)
  let unit: string | undefined;
  const wrappedUnitMatch = /^(.*?)(?:\\[,;:!\s]*|\s*)\\(?:mathrm|text|textrm|operatorname)\s*\{([^{}]+)\}\s*$/.exec(working);
  if (wrappedUnitMatch && wrappedUnitMatch[1]!.trim() && !/[_^]$/.test(wrappedUnitMatch[1]!.trim())) {
    const unitCandidate = wrappedUnitMatch[2]!.trim();
    const parsedUnit = parsePhysicalUnitExpression(unitCandidate);
    if (parsedUnit) {
      unit = parsedUnit.normalized;
      working = wrappedUnitMatch[1]!.replace(/\\[,;:!]$/, "").trim();
    } else {
      // Unknown \mathrm{}/\text{} wrapper (e.g. prose or non-unit text): refuse to strip blindly!
      return null;
    }
  } else {
    const bareUnitMatch = /^(.*?)(?:\s+|\\[,;:!]\s*)([A-Za-zμµΩ][A-Za-zμµΩ0-9/^·⋅*{}+-]*)\s*$/.exec(working);
    if (bareUnitMatch && bareUnitMatch[1]!.trim() && !/\\$/.test(bareUnitMatch[1]!.trim())) {
      const parsedUnit = parsePhysicalUnitExpression(bareUnitMatch[2]!);
      if (parsedUnit) {
        unit = parsedUnit.normalized;
        working = bareUnitMatch[1]!.replace(/\\[,;:!]$/, "").trim();
      }
    }
  }

  // Reject any leftover unstripped \mathrm{} / \text{} inside radical expressions
  if (/\\(?:mathrm|text|textrm)\s*\{/.test(working)) {
    return null;
  }

  let s = working.replace(/\\(?:quad|qquad|,|;|:|!)/g, "").trim();
  if (!s) return null;
  if (s.includes("=")) {
    s = s.slice(s.lastIndexOf("=") + 1).trim();
  }
  let sign: -1 | 1 = 1;
  if (s.startsWith("-")) {
    sign = -1;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }
  if (!s) return null;

  // Step A: Flatten \frac / \sqrt / √(\d+) FIRST so `√2×2` becomes `sqrt(2)×2` instead of `√22`
  for (let i = 0; i < 3; i += 1) {
    s = s
      .replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, "($1)/($2)")
      .replace(/\\sqrt\s*\{([^{}]+)\}/g, "sqrt($1)")
      .replace(/√\s*\{([^{}]+)\}/g, "sqrt($1)")
      .replace(/√\s*\(([^()]+)\)/g, "sqrt($1)")
      .replace(/√(\d+)/g, "sqrt($1)");
  }

  // Step B: Normalize multiplication operators to `*` (NEVER delete them blindly)
  s = s
    .replace(/\\(?:times|cdot)\b|[×·∙*]/g, "*")
    .replace(/\s+/g, "")
    .trim();

  if (!s.includes("sqrt(")) return null;

  const patterns: Array<{
    regex: RegExp;
    build: (m: RegExpExecArray) => { coeffNum: bigint; coeffDen: bigint; radNum: bigint; radDen: bigint } | null;
  }> = [
    // e.g. 4sqrt(2), 4*sqrt(2), sqrt(32)
    {
      regex: /^(\d+)?\*?sqrt\((\d+)\)$/,
      build: (m) => {
        const c = m[1] ? parsePositiveInt(m[1]) : 1n;
        const r = parsePositiveInt(m[2]);
        if (c === null || r === null) return null;
        return { coeffNum: c, coeffDen: 1n, radNum: r, radDen: 1n };
      }
    },
    // e.g. sqrt(2)*4 (right-hand factor)
    {
      regex: /^sqrt\((\d+)\)\*(\d+)$/,
      build: (m) => {
        const r = parsePositiveInt(m[1]);
        const c = parsePositiveInt(m[2]);
        if (c === null || r === null) return null;
        return { coeffNum: c, coeffDen: 1n, radNum: r, radDen: 1n };
      }
    },
    // e.g. 2sqrt(10)/5, (2*sqrt(10))/(5) — slash `/` is MANDATORY
    {
      regex: /^\(?(\d+)?\*?sqrt\((\d+)\)\)?\/\(?(\d+)\)?$/,
      build: (m) => {
        const c = m[1] ? parsePositiveInt(m[1]) : 1n;
        const r = parsePositiveInt(m[2]);
        const d = parsePositiveInt(m[3]);
        if (c === null || r === null || d === null || d === 0n) return null;
        return { coeffNum: c, coeffDen: d, radNum: r, radDen: 1n };
      }
    },
    // e.g. (sqrt(10)*2)/(5) or sqrt(10)*2/5
    {
      regex: /^\(?sqrt\((\d+)\)\*(\d+)\)?\/\(?(\d+)\)?$/,
      build: (m) => {
        const r = parsePositiveInt(m[1]);
        const c = parsePositiveInt(m[2]);
        const d = parsePositiveInt(m[3]);
        if (c === null || r === null || d === null || d === 0n) return null;
        return { coeffNum: c, coeffDen: d, radNum: r, radDen: 1n };
      }
    },
    // e.g. (2)/(5)sqrt(10) or 2/5*sqrt(10)
    {
      regex: /^\(?(\d+)\)?\/\(?(\d+)\)?\*?sqrt\((\d+)\)$/,
      build: (m) => {
        const c = parsePositiveInt(m[1]);
        const d = parsePositiveInt(m[2]);
        const r = parsePositiveInt(m[3]);
        if (c === null || d === null || d === 0n || r === null) return null;
        return { coeffNum: c, coeffDen: d, radNum: r, radDen: 1n };
      }
    },
    // e.g. sqrt(10)*(2)/(5)
    {
      regex: /^sqrt\((\d+)\)\*\(?(\d+)\)?\/\(?(\d+)\)?$/,
      build: (m) => {
        const r = parsePositiveInt(m[1]);
        const c = parsePositiveInt(m[2]);
        const d = parsePositiveInt(m[3]);
        if (c === null || d === null || d === 0n || r === null) return null;
        return { coeffNum: c, coeffDen: d, radNum: r, radDen: 1n };
      }
    },
    // e.g. coeff * sqrt(a/b) or sqrt((a)/(b))
    {
      regex: /^(\d+)?\*?sqrt\(\(?(\d+)\)?\/\(?(\d+)\)?\)$/,
      build: (m) => {
        const c = m[1] ? parsePositiveInt(m[1]) : 1n;
        const rn = parsePositiveInt(m[2]);
        const rd = parsePositiveInt(m[3]);
        if (c === null || rn === null || rd === null || rd === 0n) return null;
        return { coeffNum: c, coeffDen: 1n, radNum: rn, radDen: rd };
      }
    },
    // e.g. sqrt(a/b)*coeff
    {
      regex: /^sqrt\(\(?(\d+)\)?\/\(?(\d+)\)?\)\*(\d+)$/,
      build: (m) => {
        const rn = parsePositiveInt(m[1]);
        const rd = parsePositiveInt(m[2]);
        const c = parsePositiveInt(m[3]);
        if (c === null || rn === null || rd === null || rd === 0n) return null;
        return { coeffNum: c, coeffDen: 1n, radNum: rn, radDen: rd };
      }
    }
  ];

  for (const { regex, build } of patterns) {
    const match = regex.exec(s);
    if (!match) continue;
    const parts = build(match);
    if (!parts) continue;
    const sqNum = parts.coeffNum * parts.coeffNum * parts.radNum;
    const sqDen = parts.coeffDen * parts.coeffDen * parts.radDen;
    if (sqNum === 0n) {
      return {
        term: { sign: 0, squaredNumerator: 0n, squaredDenominator: 1n },
        ...(unit ? { unit } : {}),
        ...(direction ? { direction } : {})
      };
    }
    const g = bigintGcd(sqNum, sqDen);
    return {
      term: {
        sign,
        squaredNumerator: sqNum / g,
        squaredDenominator: sqDen / g
      },
      ...(unit ? { unit } : {}),
      ...(direction ? { direction } : {})
    };
  }
  return null;
}

/**
 * Canonicalizes common high-school physics exact radical / fraction forms such as:
 * `4\sqrt{2}`, `2\sqrt{8}`, `\sqrt{32}`, `\frac{2\sqrt{10}}{5}`, `\frac{2}{5}\sqrt{10}`, `2√5/3`, `√2×2`
 * into an exact reduced rational square `(sign, num^2 * rad_num, den^2 * rad_den)`.
 */
export function parseExactRadicalValue(raw: string): RadicalTerm | null {
  return parseExactRadicalWithMeta(raw)?.term ?? null;
}

interface NumericFormatSpec {
  literal: string;
  decimalPlaces: number;
  sigFigs: number;
  numericValue: number;
  isScientific: boolean;
  unit?: string;
  direction?: CanonicalDirection;
}

function computePrecisionStats(numLiteral: string): { decimalPlaces: number; sigFigs: number } {
  const dotIdx = numLiteral.indexOf(".");
  const decimalPlaces = dotIdx >= 0 ? numLiteral.length - dotIdx - 1 : 0;
  const digitsOnly = dotIdx >= 0
    ? numLiteral.replace(".", "").replace(/^0+/, "")
    : numLiteral.replace(/^0+/, "");
  const sigFigs = digitsOnly.length || 1;
  return { decimalPlaces, sigFigs };
}

function extractNumericFormatSpec(raw: string): NumericFormatSpec | null {
  if (hasMultiPartTupleDelimiter(raw)) return null;
  let cleaned = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|displaystyle|textstyle)\b/g, "")
    .replace(/[−–—﹣⁻]/g, "-")
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => String("⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(ch)))
    .trim();
  if (!cleaned) return null;
  if (cleaned.includes("=")) {
    cleaned = cleaned.slice(cleaned.lastIndexOf("=") + 1).trim();
  }
  if (!cleaned) return null;

  const dirExtracted = extractTrailingDirectionAndClean(cleaned);
  cleaned = dirExtracted.body;
  const direction = dirExtracted.direction;

  // 1a. Scientific notation: `a × 10^n`, `a \cdot 10^{n}`, `a x 10^-3`, `a * 10**n`
  const sciMatch = /^([+-]?)(\d+(?:\.\d+)?)\s*(?:\\times|\\cdot|×|·|x|X|\*)\s*10(?:\s*\^\s*\{\s*([+-]?\d+)\s*\}|\s*\^\s*([+-]?\d+)|\s*\*\*\s*([+-]?\d+)|([+-]\d+))(.*)$/.exec(cleaned);
  if (sciMatch) {
    const signStr = sciMatch[1] ?? "";
    const mantissa = sciMatch[2]!;
    const expStr = sciMatch[3] ?? sciMatch[4] ?? sciMatch[5] ?? sciMatch[6];
    const tail = sciMatch[7] ?? "";
    if (!expStr) return null;
    const tailCheck = extractTrailingUnitFromTail(tail);
    if (!tailCheck.valid) return null;
    const exp = Number(expStr);
    const signedMantissa = Number(`${signStr}${mantissa}`);
    if (!Number.isFinite(signedMantissa) || !Number.isFinite(exp)) return null;
    const { decimalPlaces, sigFigs } = computePrecisionStats(mantissa);
    return {
      literal: mantissa,
      decimalPlaces,
      sigFigs,
      numericValue: signedMantissa * (10 ** exp),
      isScientific: true,
      ...(tailCheck.unit ? { unit: tailCheck.unit } : {}),
      ...(direction ? { direction } : {})
    };
  }

  // 1b. E-notation scientific notation: `3.2e-19`, `2.5E+3 J`
  const eSciMatch = /^([+-]?)(\d+(?:\.\d+)?)[eE]([+-]?\d+)(.*)$/.exec(cleaned);
  if (eSciMatch) {
    const signStr = eSciMatch[1] ?? "";
    const mantissa = eSciMatch[2]!;
    const expStr = eSciMatch[3]!;
    const tail = eSciMatch[4] ?? "";
    const tailCheck = extractTrailingUnitFromTail(tail);
    if (!tailCheck.valid) return null;
    const exp = Number(expStr);
    const signedMantissa = Number(`${signStr}${mantissa}`);
    if (!Number.isFinite(signedMantissa) || !Number.isFinite(exp)) return null;
    const { decimalPlaces, sigFigs } = computePrecisionStats(mantissa);
    return {
      literal: mantissa,
      decimalPlaces,
      sigFigs,
      numericValue: signedMantissa * (10 ** exp),
      isScientific: true,
      ...(tailCheck.unit ? { unit: tailCheck.unit } : {}),
      ...(direction ? { direction } : {})
    };
  }

  // 2. Finite scalar with optional verified physical unit (strictly rejecting arithmetic tails like `-100`, `/2`, `·10^`, `e-3`)
  const scalarMatch = /^([+-]?)(\d+(?:\.\d+)?)(.*)$/.exec(cleaned);
  if (scalarMatch) {
    const signStr = scalarMatch[1] ?? "";
    const numLiteral = scalarMatch[2]!;
    const tail = scalarMatch[3] ?? "";
    const tailCheck = extractTrailingUnitFromTail(tail);
    if (!tailCheck.valid) return null;
    const numericValue = Number(`${signStr}${numLiteral}`);
    if (!Number.isFinite(numericValue)) return null;
    const { decimalPlaces, sigFigs } = computePrecisionStats(numLiteral);
    return {
      literal: numLiteral,
      decimalPlaces,
      sigFigs,
      numericValue,
      isScientific: false,
      ...(tailCheck.unit ? { unit: tailCheck.unit } : {}),
      ...(direction ? { direction } : {})
    };
  }

  return null;
}

interface ToleranceIntervalSpec {
  low: number;
  high: number;
  decimalPlaces: number;
  sigFigs: number;
  unit?: string;
  direction?: CanonicalDirection;
}

/**
 * Parses reference answer tolerance intervals such as `2.50~2.54`, `2.50～2.54`, `2.52±0.02`, `2.52\pm0.02`.
 * Distinguishes tolerance intervals from signed dual roots (`±3`) via explicit center + `< 15%` relative tolerance ratio.
 */
function parseToleranceIntervalSpec(raw: string): ToleranceIntervalSpec | null {
  let cleaned = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|displaystyle|textstyle)\b/g, "")
    .replace(/[−–—﹣]/g, "-")
    .trim();
  if (!cleaned) return null;
  if (cleaned.includes("=")) {
    cleaned = cleaned.slice(cleaned.lastIndexOf("=") + 1).trim();
  }
  const dirExtracted = extractTrailingDirectionAndClean(cleaned);
  cleaned = dirExtracted.body;
  const direction = dirExtracted.direction;

  // Form 1: `center ± tol` or `center \pm tol` (must have non-zero center and tol / |center| < 15% to distinguish from ±3 dual root)
  const pmMatch = /^([+-]?\d+(?:\.\d+)?)\s*(?:±|\\pm\b)\s*(\d+(?:\.\d+)?)(.*)$/.exec(cleaned);
  if (pmMatch) {
    const centerLiteral = pmMatch[1]!;
    const center = Number(centerLiteral);
    const tol = Number(pmMatch[2]!);
    const tailCheck = extractTrailingUnitFromTail(pmMatch[3] ?? "");
    if (!tailCheck.valid || !Number.isFinite(center) || !Number.isFinite(tol) || center === 0 || tol <= 0) {
      return null;
    }
    if (tol / Math.abs(center) >= 0.15) {
      return null;
    }
    const { decimalPlaces, sigFigs } = computePrecisionStats(centerLiteral.replace(/^[+-]/, ""));
    return {
      low: center - tol,
      high: center + tol,
      decimalPlaces,
      sigFigs,
      ...(tailCheck.unit ? { unit: tailCheck.unit } : {}),
      ...(direction ? { direction } : {})
    };
  }

  // Form 2: `low ~ high` or `low ～ high`
  const rangeMatch = /^([+-]?\d+(?:\.\d+)?)\s*[~～]\s*([+-]?\d+(?:\.\d+)?)(.*)$/.exec(cleaned);
  if (rangeMatch) {
    const lowLiteral = rangeMatch[1]!;
    const highLiteral = rangeMatch[2]!;
    const low = Number(lowLiteral);
    const high = Number(highLiteral);
    const tailCheck = extractTrailingUnitFromTail(rangeMatch[3] ?? "");
    if (!tailCheck.valid || !Number.isFinite(low) || !Number.isFinite(high) || low >= high) {
      return null;
    }
    const { decimalPlaces, sigFigs } = computePrecisionStats(lowLiteral.replace(/^[+-]/, ""));
    return {
      low,
      high,
      decimalPlaces,
      sigFigs,
      ...(tailCheck.unit ? { unit: tailCheck.unit } : {}),
      ...(direction ? { direction } : {})
    };
  }

  return null;
}

export function countSignificantFigures(raw: string): number | null {
  const spec = extractNumericFormatSpec(raw);
  if (spec) return spec.sigFigs;
  const tolSpec = parseToleranceIntervalSpec(raw);
  return tolSpec ? tolSpec.sigFigs : null;
}

export interface SingleExpressionEvaluation {
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  valueRelation: SymbolicValueRelation;
  precisionRelation: SymbolicPrecisionRelation;
  matchedRuleIndex?: number;
}

function classifyNumericValueMatchWithPrecision(
  studentRaw: string,
  studentSpec: NumericFormatSpec,
  rule: FinalAnswerRule,
  refSpec: Pick<NumericFormatSpec, "decimalPlaces" | "sigFigs" | "isScientific">,
  options?: { crossUnitConverted?: boolean; matchedRuleIndex?: number }
): SingleExpressionEvaluation {
  const policy = rule.precisionPolicy ?? "auto_from_context";
  const sameDecimals = studentSpec.decimalPlaces === refSpec.decimalPlaces;
  const sameSigFigs = studentSpec.sigFigs === refSpec.sigFigs;
  const crossFormat = studentSpec.isScientific !== refSpec.isScientific || Boolean(options?.crossUnitConverted);
  const matchedMeta = options?.matchedRuleIndex !== undefined ? { matchedRuleIndex: options.matchedRuleIndex } : {};

  if (crossFormat ? (sameSigFigs && policy !== "strict_decimals") : (sameDecimals && sameSigFigs)) {
    return {
      ...matchedMeta,
      status: "equivalent",
      reason: crossFormat
        ? `数值与有效数字精度（有效数字 ${studentSpec.sigFigs} 位）与参考答案 ${rule.expression} 等价`
        : `数值与小数/有效数字精度（小数 ${studentSpec.decimalPlaces} 位，有效数字 ${studentSpec.sigFigs} 位）均与参考答案 ${rule.expression} 完全一致`,
      valueRelation: "exact_equal",
      precisionRelation: "exact_match"
    };
  }

  if (policy === "value_only") {
    return {
      ...matchedMeta,
      status: "equivalent",
      reason: `数值与参考答案 ${rule.expression} 相等（当前契约 precisionPolicy=value_only 不限尾零位数）`,
      valueRelation: "exact_equal",
      precisionRelation: "not_applicable"
    };
  }

  if (policy === "strict_decimals" && !sameDecimals) {
    return {
      ...matchedMeta,
      status: "contradictory",
      reason: `数值大小与 ${rule.expression} 相等，但违背锁定的小数位数要求（学生小数 ${studentSpec.decimalPlaces} 位 vs 标答小数 ${refSpec.decimalPlaces} 位）`,
      valueRelation: "exact_equal",
      precisionRelation: "trailing_zero_or_sigfig_mismatch"
    };
  }

  if (policy === "strict_sigfigs" && !sameSigFigs) {
    return {
      ...matchedMeta,
      status: "contradictory",
      reason: `数值大小与 ${rule.expression} 相等，但违背锁定的有效数字位数要求（学生 ${studentSpec.sigFigs} 位 vs 标答 ${refSpec.sigFigs} 位）`,
      valueRelation: "exact_equal",
      precisionRelation: "trailing_zero_or_sigfig_mismatch"
    };
  }

  if (policy === "strict_decimals" || policy === "strict_sigfigs") {
    return {
      ...matchedMeta,
      status: "equivalent",
      reason: `数值与指定精度契约（${policy}）均满足参考答案 ${rule.expression}`,
      valueRelation: "exact_equal",
      precisionRelation: "exact_match"
    };
  }

  // Legacy rubric or `auto_from_context`: NEVER blindly stamp `equivalent` when trailing-zero / sig-fig format differs!
  // Emit objective fact separation so Stage 2 adjudicates strictly from physics stem context (instrument reading vs pure theory).
  return {
    ...matchedMeta,
    status: "no_match",
    reason: `数值大小恒等（${studentRaw.trim()} == ${rule.expression}），但小数位/有效数字精度不一致（学生小数 ${studentSpec.decimalPlaces} 位·有效数字 ${studentSpec.sigFigs} 位 vs 标答小数 ${refSpec.decimalPlaces} 位·有效数字 ${refSpec.sigFigs} 位）；须按题干物理语境自主裁定：凡实验仪器测量读数（毫米刻度尺/卡尺/电表等）或固定小数位实验数据表对应量必须判 incorrect，仅纯理论计算且题干未限位数时可判 correct`,
    valueRelation: "exact_equal",
    precisionRelation: "trailing_zero_or_sigfig_mismatch"
  };
}

export function evaluateSingleExpressionAgainstRules(
  expression: string,
  finalAnswers: readonly FinalAnswerRule[],
  options?: {
    subject?: SubjectId;
    choiceDomainPattern?: string;
    mathAnswerKind?: SubquestionRubric["mathAnswerKind"];
  }
): SingleExpressionEvaluation {
  const trimmed = expression.trim();
  if (!trimmed || finalAnswers.length === 0) {
    return {
      status: "no_match",
      reason: "有效转录为空或标准未配置最终答案",
      valueRelation: "unparsed",
      precisionRelation: "not_applicable"
    };
  }

  // -2. Multi-subject deterministic verifiers (never weakens legacy physics single-value guardrails)
  const subject = options?.subject;
  if (subject === "chemistry") {
    const chemResult = verifyChemistryAnswerAgainstRules(trimmed, finalAnswers);
    if (chemResult.status !== "no_match") {
      return {
        status: chemResult.status,
        reason: chemResult.reason,
        valueRelation: chemResult.status === "equivalent" ? "exact_equal" : "unequal",
        precisionRelation: "not_applicable",
        ...(chemResult.matchedRuleIndex !== undefined ? { matchedRuleIndex: chemResult.matchedRuleIndex } : {})
      };
    }
  }

  if (subject === "math" || options?.mathAnswerKind) {
    const mathResult = verifyMathExpressionAgainstRules(trimmed, finalAnswers, {
      mathAnswerKind: options?.mathAnswerKind
    });
    if (mathResult.status !== "no_match") {
      return {
        status: mathResult.status,
        reason: mathResult.reason,
        valueRelation: mathResult.status === "equivalent" ? "exact_equal" : "unequal",
        precisionRelation: "not_applicable",
        ...(mathResult.matchedRuleIndex !== undefined ? { matchedRuleIndex: mathResult.matchedRuleIndex } : {})
      };
    }
  }

  // -1. Extended choice (`A-G`) and boolean (`T/F`) domain verification when configured or non-physics
  if (options?.choiceDomainPattern || (subject && subject !== "physics")) {
    const extChoice = verifyExtendedChoiceOrBooleanAgainstRules(trimmed, finalAnswers, {
      choiceDomainPattern: options?.choiceDomainPattern,
      allowExtendedChoiceG: subject === "english" || subject === "chemistry" || subject === "biology" || subject === "chinese"
    });
    if (extChoice) {
      return {
        status: extChoice.status,
        reason: extChoice.reason,
        valueRelation: extChoice.status === "equivalent" ? "exact_equal" : "unequal",
        precisionRelation: "not_applicable",
        ...(extChoice.matchedRuleIndex !== undefined ? { matchedRuleIndex: extChoice.matchedRuleIndex } : {})
      };
    }
  }

  // 0. Multi-part tuple comparison (for legacy merged multi-blank subquestions such as "$4$  $4\sqrt{2}$" vs "$v_0=4\mathrm{m/s}$, $v=4\sqrt{2}\mathrm{m/s}$")
  const studentParts = splitTupleExpressionParts(trimmed);
  if (studentParts.length >= 2) {
    for (const rule of finalAnswers) {
      const refParts = splitTupleExpressionParts(rule.expression);
      if (refParts.length !== studentParts.length) continue;
      const partResults = studentParts.map((sPart, idx) => {
        const cleanSPart = stripTrailingUnitForTuplePart(sPart, rule.unit);
        const cleanRPart = stripTrailingUnitForTuplePart(refParts[idx]!, rule.unit);
        return evaluateSingleExpressionAgainstRules(cleanSPart, [{
          ...rule,
          expression: cleanRPart
        }]);
      });
      if (partResults.every((r) => r.status === "equivalent")) {
        return {
          status: "equivalent",
          reason: `多空组合各分量均与参考答案 (${rule.expression}) 精确匹配`,
          valueRelation: "exact_equal",
          precisionRelation: "exact_match"
        };
      }
      if (partResults.some((r) => r.status === "contradictory")) {
        const mismatchIdx = partResults.findIndex((r) => r.status === "contradictory");
        return {
          status: "contradictory",
          reason: `多空组合第 ${mismatchIdx + 1} 项与参考答案不一致：${partResults[mismatchIdx]!.reason}`,
          valueRelation: "unequal",
          precisionRelation: "not_applicable"
        };
      }
      if (partResults.every((r) => r.valueRelation === "exact_equal") && partResults.some((r) => r.precisionRelation === "trailing_zero_or_sigfig_mismatch")) {
        const gap = partResults.find((r) => r.precisionRelation === "trailing_zero_or_sigfig_mismatch")!;
        return {
          status: "no_match",
          reason: gap.reason,
          valueRelation: "exact_equal",
          precisionRelation: "trailing_zero_or_sigfig_mismatch"
        };
      }
    }
  }

  // 1. Choice letter set exact match (order-insensitive, e.g. BD == DB)
  const studentChoice = normalizeChoiceSet(trimmed);
  if (studentChoice) {
    for (const rule of finalAnswers) {
      const refChoice = normalizeChoiceSet(rule.expression);
      if (refChoice) {
        if (studentChoice === refChoice) {
          return {
            status: "equivalent",
            reason: `选项集合与参考答案 ${refChoice} 完全一致`,
            valueRelation: "exact_equal",
            precisionRelation: "not_applicable"
          };
        }
        return {
          status: "contradictory",
          reason: `选项集合 ${studentChoice} 与参考答案 ${refChoice} 不一致`,
          valueRelation: "unequal",
          precisionRelation: "not_applicable"
        };
      }
    }
  }

  // 2. Exact radical canonicalization (e.g. 2\sqrt{8} === 4\sqrt{2}) with direction & unit validation
  const studentRadicalMeta = parseExactRadicalWithMeta(trimmed);
  if (studentRadicalMeta) {
    const studentRadical = studentRadicalMeta.term;
    let sawRefRadical = false;
    let bestRadicalMismatch: SingleExpressionEvaluation | null = null;
    for (let ruleIdx = 0; ruleIdx < finalAnswers.length; ruleIdx += 1) {
      const rule = finalAnswers[ruleIdx]!;
      const refRadicalMeta = parseExactRadicalWithMeta(rule.expression);
      if (!refRadicalMeta) continue;
      sawRefRadical = true;
      const refRadical = refRadicalMeta.term;

      // Reject direction conflicts immediately
      if (
        studentRadicalMeta.direction
        && refRadicalMeta.direction
        && studentRadicalMeta.direction !== refRadicalMeta.direction
      ) {
        bestRadicalMismatch = bestRadicalMismatch ?? {
          status: "contradictory",
          reason: `根式方向词冲突（${studentRadicalMeta.direction} vs ${refRadicalMeta.direction}）`,
          valueRelation: "unequal",
          precisionRelation: "not_applicable",
          matchedRuleIndex: ruleIdx
        };
        continue;
      }

      const sUnit = studentRadicalMeta.unit;
      const rUnit = refRadicalMeta.unit ?? (rule.unit?.trim() ? normalizeUnitToken(rule.unit) : undefined);

      // Compare units when both sides provide explicit units
      if (sUnit && rUnit) {
        const sFloat = Math.sqrt(Number(studentRadical.squaredNumerator) / Number(studentRadical.squaredDenominator));
        const rFloat = Math.sqrt(Number(refRadical.squaredNumerator) / Number(refRadical.squaredDenominator));
        const unitCmp = comparePhysicalUnitValues(sFloat, sUnit, rFloat, rUnit);
        if (unitCmp.status === "dimension_mismatch") {
          bestRadicalMismatch = bestRadicalMismatch ?? {
            status: "contradictory",
            reason: `根式单位量纲冲突：${unitCmp.reason}`,
            valueRelation: "unequal",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
          continue;
        }
        if (unitCmp.status === "equivalent") {
          if (studentRadical.sign === refRadical.sign) {
            return {
              status: "equivalent",
              reason: `根式与单位换算后与参考答案 ${rule.expression} 精确恒等`,
              valueRelation: "exact_equal",
              precisionRelation: "not_applicable",
              matchedRuleIndex: ruleIdx
            };
          }
          const magOnly = rule.signPolicy === "magnitude_only";
          return {
            status: magOnly ? "equivalent" : "convention_unclear",
            reason: `根式绝对值与 ${rule.expression} 相等，但正负号相反`,
            valueRelation: magOnly ? "exact_equal" : "sign_inverted",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
        }
        continue;
      }

      if (
        studentRadical.squaredNumerator === refRadical.squaredNumerator
        && studentRadical.squaredDenominator === refRadical.squaredDenominator
      ) {
        if (studentRadical.sign === refRadical.sign) {
          return {
            status: "equivalent",
            reason: `根式化简后与参考答案 ${rule.expression} 精确恒等`,
            valueRelation: "exact_equal",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
        }
        const magOnly = rule.signPolicy === "magnitude_only";
        return {
          status: magOnly ? "equivalent" : "convention_unclear",
          reason: `根式绝对值与 ${rule.expression} 相等，但正负号相反`,
          valueRelation: magOnly ? "exact_equal" : "sign_inverted",
          precisionRelation: "not_applicable",
          matchedRuleIndex: ruleIdx
        };
      }
    }
    if (bestRadicalMismatch) {
      return bestRadicalMismatch;
    }
    if (sawRefRadical) {
      return {
        status: "contradictory",
        reason: `根式化简值 (${trimmed}) 与参考答案根式不相等`,
        valueRelation: "unequal",
        precisionRelation: "not_applicable"
      };
    }
  }

  // 3. Finite scalar, scientific-notation, unit-conversion & tolerance-interval comparison
  const studentSpec = extractNumericFormatSpec(trimmed);
  if (studentSpec) {
    let sawComparableNumericRef = false;
    let bestPrecisionGapMatch: SingleExpressionEvaluation | null = null;
    let bestSignOrConventionMatch: SingleExpressionEvaluation | null = null;
    let bestUnitOrDirMismatch: SingleExpressionEvaluation | null = null;

    for (let ruleIdx = 0; ruleIdx < finalAnswers.length; ruleIdx += 1) {
      const rule = finalAnswers[ruleIdx]!;
      const ruleUnitClean = rule.unit?.trim() ? normalizeUnitToken(rule.unit) : undefined;

      // 3a. Reference tolerance interval (e.g. `2.50~2.54`, `2.52±0.02`)
      const tolSpec = parseToleranceIntervalSpec(rule.expression);
      if (tolSpec) {
        sawComparableNumericRef = true;
        if (studentSpec.direction && tolSpec.direction && studentSpec.direction !== tolSpec.direction) {
          bestUnitOrDirMismatch = bestUnitOrDirMismatch ?? {
            status: "contradictory",
            reason: `方向词与参考区间答案冲突（${studentSpec.direction} vs ${tolSpec.direction}）`,
            valueRelation: "unequal",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
          continue;
        }
        const sUnit = studentSpec.unit;
        const rUnit = tolSpec.unit ?? ruleUnitClean;
        let scaledStudentVal = studentSpec.numericValue;
        let crossUnitConverted = false;
        if (sUnit && rUnit) {
          const parsedS = parsePhysicalUnitExpression(sUnit);
          const parsedR = parsePhysicalUnitExpression(rUnit);
          if (parsedS && parsedR) {
            const cmp = comparePhysicalUnitValues(1, sUnit, 1, rUnit);
            if (cmp.status === "dimension_mismatch") {
              bestUnitOrDirMismatch = bestUnitOrDirMismatch ?? {
                status: "contradictory",
                reason: cmp.reason,
                valueRelation: "unequal",
                precisionRelation: "not_applicable",
                matchedRuleIndex: ruleIdx
              };
              continue;
            }
            if (cmp.scaleRatio !== undefined) {
              scaledStudentVal = studentSpec.numericValue * cmp.scaleRatio;
              crossUnitConverted = Math.abs(cmp.scaleRatio - 1) > 1e-9;
            }
          } else if (sUnit !== rUnit) {
            continue;
          }
        }
        const tolEps = Math.max(1e-9, (tolSpec.high - tolSpec.low) * 1e-6);
        if (scaledStudentVal >= tolSpec.low - tolEps && scaledStudentVal <= tolSpec.high + tolEps) {
          if (crossUnitConverted && rule.precisionPolicy === "strict_decimals") {
            bestPrecisionGapMatch = bestPrecisionGapMatch ?? {
              status: "no_match",
              reason: `单位换算后数值落入参考误差区间 (${rule.expression})，但题目严格限定小数位/原单位规范，请由判分模型结合题干裁定`,
              valueRelation: "exact_equal",
              precisionRelation: "trailing_zero_or_sigfig_mismatch",
              matchedRuleIndex: ruleIdx
            };
            continue;
          }
          const evaluated = classifyNumericValueMatchWithPrecision(
            trimmed,
            studentSpec,
            rule,
            { decimalPlaces: tolSpec.decimalPlaces, sigFigs: tolSpec.sigFigs, isScientific: false },
            { crossUnitConverted, matchedRuleIndex: ruleIdx }
          );
          if (evaluated.status === "equivalent") return evaluated;
          bestPrecisionGapMatch = bestPrecisionGapMatch ?? evaluated;
        }
        continue;
      }

      // 3b. Single scalar / scientific reference value
      const refSpec = extractNumericFormatSpec(rule.expression);
      if (!refSpec) continue;
      sawComparableNumericRef = true;

      if (studentSpec.direction && refSpec.direction && studentSpec.direction !== refSpec.direction) {
        bestUnitOrDirMismatch = bestUnitOrDirMismatch ?? {
          status: "contradictory",
          reason: `数值方向词与参考答案冲突（${studentSpec.direction} vs ${refSpec.direction}）`,
          valueRelation: "unequal",
          precisionRelation: "not_applicable",
          matchedRuleIndex: ruleIdx
        };
        continue;
      }

      const sUnit = studentSpec.unit;
      const rUnit = refSpec.unit ?? ruleUnitClean;
      let isValueEqual = false;
      let isSignInverted = false;
      let crossUnitConverted = false;

      if (sUnit && rUnit) {
        const unitCmp = comparePhysicalUnitValues(studentSpec.numericValue, sUnit, refSpec.numericValue, rUnit);
        if (unitCmp.status === "dimension_mismatch") {
          bestUnitOrDirMismatch = bestUnitOrDirMismatch ?? {
            status: "contradictory",
            reason: unitCmp.reason,
            valueRelation: "unequal",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
          continue;
        }
        if (unitCmp.status === "unparseable_unit") {
          if (sUnit !== rUnit) {
            bestUnitOrDirMismatch = bestUnitOrDirMismatch ?? {
              status: "contradictory",
              reason: `单位不一致且无法换算（${sUnit} vs ${rUnit}）`,
              valueRelation: "unequal",
              precisionRelation: "not_applicable",
              matchedRuleIndex: ruleIdx
            };
            continue;
          }
          const relDiff = refSpec.numericValue === 0
            ? Math.abs(studentSpec.numericValue)
            : Math.abs(studentSpec.numericValue - refSpec.numericValue) / Math.abs(refSpec.numericValue);
          isValueEqual = (studentSpec.isScientific || refSpec.isScientific)
            ? relDiff < 1e-6
            : Math.abs(studentSpec.numericValue - refSpec.numericValue) <= 1e-9;
        } else if (unitCmp.status === "equivalent") {
          isValueEqual = true;
          crossUnitConverted = unitCmp.scaleRatio !== undefined && Math.abs(unitCmp.scaleRatio - 1) > 1e-9;
        } else {
          // Check sign inversion under same dimension
          const invCmp = comparePhysicalUnitValues(-studentSpec.numericValue, sUnit, refSpec.numericValue, rUnit);
          if (invCmp.status === "equivalent" && refSpec.numericValue !== 0) {
            isSignInverted = true;
            crossUnitConverted = invCmp.scaleRatio !== undefined && Math.abs(invCmp.scaleRatio - 1) > 1e-9;
          }
        }
      } else {
        const relDiff = refSpec.numericValue === 0
          ? Math.abs(studentSpec.numericValue)
          : Math.abs(studentSpec.numericValue - refSpec.numericValue) / Math.abs(refSpec.numericValue);
        isValueEqual = (studentSpec.isScientific || refSpec.isScientific)
          ? relDiff < 1e-6
          : Math.abs(studentSpec.numericValue - refSpec.numericValue) <= 1e-9;
        if (!isValueEqual && refSpec.numericValue !== 0) {
          const relSum = Math.abs(studentSpec.numericValue + refSpec.numericValue) / Math.abs(refSpec.numericValue);
          isSignInverted = (studentSpec.isScientific || refSpec.isScientific)
            ? relSum < 1e-6
            : Math.abs(studentSpec.numericValue + refSpec.numericValue) <= 1e-9;
        }
      }

      if (isValueEqual) {
        if (crossUnitConverted && rule.precisionPolicy === "strict_decimals") {
          bestPrecisionGapMatch = bestPrecisionGapMatch ?? {
            status: "no_match",
            reason: `单位换算后物理量值相等（${trimmed} == ${rule.expression}），但题目严格限定小数位/原单位规范，请由判分模型结合题干裁定`,
            valueRelation: "exact_equal",
            precisionRelation: "trailing_zero_or_sigfig_mismatch",
            matchedRuleIndex: ruleIdx
          };
          continue;
        }
        const evaluated = classifyNumericValueMatchWithPrecision(trimmed, studentSpec, rule, refSpec, {
          crossUnitConverted,
          matchedRuleIndex: ruleIdx
        });
        if (evaluated.status === "equivalent") {
          return evaluated;
        }
        bestPrecisionGapMatch = bestPrecisionGapMatch ?? evaluated;
      } else if (isSignInverted) {
        if (rule.signPolicy === "magnitude_only") {
          const evaluated = classifyNumericValueMatchWithPrecision(trimmed, studentSpec, rule, refSpec, {
            crossUnitConverted,
            matchedRuleIndex: ruleIdx
          });
          if (evaluated.status === "equivalent") return evaluated;
          bestPrecisionGapMatch = bestPrecisionGapMatch ?? evaluated;
        } else if (rule.signPolicy === "fixed_convention" || rule.signPolicy === "physically_signed") {
          bestSignOrConventionMatch = bestSignOrConventionMatch ?? {
            status: "contradictory",
            reason: `数值绝对值与 ${rule.expression} 相等，但正负号相反且评分标准要求固定符号约定`,
            valueRelation: "sign_inverted",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
        } else {
          bestSignOrConventionMatch = bestSignOrConventionMatch ?? {
            status: "convention_unclear",
            reason: `数值绝对值与 ${rule.expression} 相等，但正负号相反`,
            valueRelation: "sign_inverted",
            precisionRelation: "not_applicable",
            matchedRuleIndex: ruleIdx
          };
        }
      }
    }

    if (bestPrecisionGapMatch) {
      return bestPrecisionGapMatch;
    }
    if (bestSignOrConventionMatch) {
      return bestSignOrConventionMatch;
    }
    if (bestUnitOrDirMismatch) {
      return bestUnitOrDirMismatch;
    }
    if (sawComparableNumericRef) {
      return {
        status: "contradictory",
        reason: studentSpec.isScientific
          ? `科学计数法数值 (${trimmed}) 与参考答案数值不等`
          : `纯数值 ${trimmed} 与参考答案数值不相等`,
        valueRelation: "unequal",
        precisionRelation: "not_applicable"
      };
    }
  }

  // 4. Delegate to physics answer equivalence engine, guarding against trailing-zero erasure (`normalizeDecimal`)
  const baseComparison = comparePhysicsAnswer({
    studentAnswer: trimmed,
    finalAnswers
  });
  if (baseComparison.status === "equivalent" && studentSpec) {
    const matchedIdx = baseComparison.matchedAnswerIndex ?? 0;
    const matchedRule = finalAnswers[matchedIdx] ?? finalAnswers[0];
    const refSpec = matchedRule ? extractNumericFormatSpec(matchedRule.expression) : null;
    if (matchedRule && refSpec) {
      const precisionChecked = classifyNumericValueMatchWithPrecision(trimmed, studentSpec, matchedRule, refSpec);
      if (precisionChecked.status !== "equivalent") {
        return precisionChecked;
      }
    }
  }

  // Guard against `comparePhysicsAnswer`'s case-insensitive `.toLowerCase()` equating distinct symbols (e.g. `Mg` vs `mg`, `IR` vs `Ir`)
  if (baseComparison.status === "equivalent" && !studentSpec) {
    const matchedIdx = baseComparison.matchedAnswerIndex ?? 0;
    const matchedRule = finalAnswers[matchedIdx] ?? finalAnswers[0];
    if (matchedRule) {
      const { studentExpr, refExpr, stripOptionalCompositeUnit } = alignSymbolicUnitSuffixes(trimmed, matchedRule);
      const sParsed = parseSymbolicPhysicsExpression(studentExpr, stripOptionalCompositeUnit);
      const rParsed = parseSymbolicPhysicsExpression(refExpr, false);
      if (sParsed && rParsed && sParsed.activeVars.size > 0 && rParsed.activeVars.size > 0) {
        const sameCaseVars =
          sParsed.activeVars.size === rParsed.activeVars.size
          && [...sParsed.activeVars].every((v) => rParsed.activeVars.has(v));
        if (!sameCaseVars) {
          return {
            status: "no_match",
            reason: `物理量符号集合不一致（[${[...sParsed.activeVars].join(", ")}] vs [${[...rParsed.activeVars].join(", ")}]），区分大小写与下标后不得直接判等价`,
            valueRelation: "unparsed",
            precisionRelation: "not_applicable"
          };
        }
      }
    }
  }

  if (baseComparison.status === "no_match") {
    let bestSignInverted: SingleExpressionEvaluation | null = null;
    let bestContradictory: SingleExpressionEvaluation | null = null;

    for (const rule of finalAnswers) {
      const { studentExpr, refExpr, stripOptionalCompositeUnit } = alignSymbolicUnitSuffixes(trimmed, rule);

      const probeVerdict = compareSymbolicExpressionsByProbing(
        studentExpr,
        refExpr,
        stripOptionalCompositeUnit
      );
      if (probeVerdict === "equivalent") {
        return {
          status: "equivalent",
          reason: `多点无理采样与符号解析确认与参考答案 (${rule.expression}) 代数恒等`,
          valueRelation: "exact_equal",
          precisionRelation: "not_applicable"
        };
      }
      if (probeVerdict === "sign_inverted") {
        if (rule.signPolicy === "magnitude_only") {
          return {
            status: "equivalent",
            reason: `代数大小与参考答案 (${rule.expression}) 恒等（signPolicy=magnitude_only 不限正负号）`,
            valueRelation: "exact_equal",
            precisionRelation: "not_applicable"
          };
        }
        bestSignInverted = bestSignInverted ?? {
          status: "convention_unclear",
          reason: `代数绝对值与参考答案 (${rule.expression}) 恒等，但正负号相反`,
          valueRelation: "sign_inverted",
          precisionRelation: "not_applicable"
        };
        continue;
      }
      if (probeVerdict === "contradictory") {
        bestContradictory = bestContradictory ?? {
          status: "contradictory",
          reason: `相同物理符号集下多点采样值与参考答案 (${rule.expression}) 显著不等`,
          valueRelation: "unequal",
          precisionRelation: "not_applicable"
        };
        continue;
      }

      const studentCanon = canonicalizeCommutativeSymbolicFormula(studentExpr, stripOptionalCompositeUnit);
      const refCanon = canonicalizeCommutativeSymbolicFormula(refExpr, false);
      if (studentCanon && refCanon && studentCanon === refCanon) {
        return {
          status: "equivalent",
          reason: "符号因子交换律与复合单位规范化后与参考答案代数恒等",
          valueRelation: "exact_equal",
          precisionRelation: "not_applicable"
        };
      }
    }

    if (bestSignInverted) {
      return bestSignInverted;
    }
    if (bestContradictory) {
      return bestContradictory;
    }
  }

  return {
    status: baseComparison.status,
    reason: baseComparison.reason,
    valueRelation: baseComparison.status === "equivalent"
      ? "exact_equal"
      : baseComparison.status === "contradictory"
        ? "unequal"
        : baseComparison.status === "convention_unclear"
          ? "sign_inverted"
          : "unparsed",
    precisionRelation: baseComparison.status === "equivalent" ? "exact_match" : "not_applicable"
  };
}

function normalizeUnitToken(unitRaw: string): string {
  return unitRaw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\[,;:!\s]/g, "")
    .replace(/\s+/g, "")
    .trim();
}

function stripExplicitTrailingUnitWrapper(expr: string): { body: string; unit: string } | null {
  const m = /^(.*?)\\?(?:,\s*|;\s*|\s+)?\\(?:mathrm|text|textrm)\s*\{([^{}]+)\}\s*$/u.exec(expr.trim());
  if (!m) return null;
  const body = m[1]!.replace(/\\[,;:!]$/, "").trim();
  const unit = normalizeUnitToken(m[2]!);
  if (!body || !unit || /[_\^]$/.test(body)) return null;
  return { body, unit };
}

function isRuleUnitPreprinted(rule: FinalAnswerRule): boolean {
  const meta = `${rule.label ?? ""} ${rule.signConvention ?? ""}`;
  return /(?:预印|已印|括号外|已给出单位|preprinted)/i.test(meta);
}

function alignSymbolicUnitSuffixes(
  studentRaw: string,
  rule: FinalAnswerRule
): { studentExpr: string; refExpr: string; stripOptionalCompositeUnit: boolean } {
  const explicitRuleUnit = rule.unit?.trim() ? normalizeUnitToken(rule.unit) : "";
  const studentWrapped = stripExplicitTrailingUnitWrapper(studentRaw);
  const refWrapped = stripExplicitTrailingUnitWrapper(rule.expression);

  if (explicitRuleUnit) {
    if (studentWrapped && studentWrapped.unit === explicitRuleUnit) {
      return { studentExpr: studentWrapped.body, refExpr: rule.expression, stripOptionalCompositeUnit: false };
    }
    return { studentExpr: studentRaw, refExpr: rule.expression, stripOptionalCompositeUnit: false };
  }

  if (refWrapped) {
    if (studentWrapped && studentWrapped.unit === refWrapped.unit) {
      return { studentExpr: studentWrapped.body, refExpr: refWrapped.body, stripOptionalCompositeUnit: false };
    }
    // Only strip reference unit when student omitted unit AND rubric explicitly marks the unit as preprinted.
    if (!studentWrapped && isRuleUnitPreprinted(rule)) {
      return { studentExpr: studentRaw, refExpr: refWrapped.body, stripOptionalCompositeUnit: false };
    }
    return { studentExpr: studentRaw, refExpr: rule.expression, stripOptionalCompositeUnit: false };
  }

  return {
    studentExpr: studentRaw,
    refExpr: rule.expression,
    stripOptionalCompositeUnit: true
  };
}

function sortMultiplicativeFactors(inner: string): string {
  // Only canonicalize pure products of symbolic factors (no +, -, =, / at this level)
  if (/[+\-=/(),]/.test(inner)) return inner;
  const trigOrLogBoundFactor =
    "\\\\(?:arcsin|arccos|arctan|sin|cos|tan|cot|sec|csc|ln|log|exp)(?:\\^\\{[^{}]+\\}|\\^[A-Za-z0-9])?(?:\\{[^{}]+\\}|\\d+(?:\\.\\d+)?(?:\\^?\\\\circ|°)?|\\\\[A-Za-z]+(?:_\\{[^{}]+\\}|_[A-Za-z0-9])?(?:\\^\\{[^{}]+\\}|\\^[A-Za-z0-9])?|[A-Za-z](?:_\\{[^{}]+\\}|_[A-Za-z0-9])?(?:\\^\\{[^{}]+\\}|\\^[A-Za-z0-9])?)";
  const atomFactor =
    "\\\\[A-Za-z]+(?:_\\{[^{}]+\\}|_[A-Za-z0-9])?(?:\\^\\{[^{}]+\\}|\\^[A-Za-z0-9])?|\\d+(?:\\.\\d+)?|[A-Za-z](?:_\\{[^{}]+\\}|_[A-Za-z0-9])?(?:\\^\\{[^{}]+\\}|\\^[A-Za-z0-9])?";
  const tokenRegex = new RegExp(`${trigOrLogBoundFactor}|${atomFactor}`, "g");
  const tokens = inner.match(tokenRegex);
  if (!tokens || tokens.join("") !== inner) return inner;
  const bareOperator = /^\\(?:arcsin|arccos|arctan|sin|cos|tan|cot|sec|csc|ln|log|exp)(?:\^.*)?$/;
  if (tokens.some((t) => bareOperator.test(t))) return inner;
  return [...tokens].sort().join("*");
}

function canonicalizeCommutativeSymbolicFormula(raw: string, stripOptionalCompositeUnit: boolean): string | null {
  let s = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\left|\\right|\\displaystyle/g, "")
    .replace(/\\(?:quad|;|,|:|!|\s)/g, " ")
    .trim();
  if (!s) return null;
  if (s.includes("=")) {
    s = s.slice(s.lastIndexOf("=") + 1).trim();
  }
  if (stripOptionalCompositeUnit) {
    // Strip trailing composite SI unit on pure symbolic formulas when rubric omitted unit (e.g. "\sqrt{\mu_0 g x_0}\ \mathrm{m/s}")
    s = s.replace(/(?<![_^])\s*\\(?:mathrm|text|textrm)\s*\{\s*(?:m\/s\^2|m\/s|rad\/s|N\/m|N\/C|V\/m|m\^2\/s|kg\/m\^3)\s*\}\s*$/i, "").trim();
    s = s.replace(/\s+(?:m\/s\^2|m\/s|rad\/s)\s*$/i, "").trim();
  }
  s = s
    .replace(/μ/g, "\\mu ")
    .replace(/θ/g, "\\theta ")
    .replace(/ω/g, "\\omega ")
    .replace(/α/g, "\\alpha ")
    .replace(/β/g, "\\beta ")
    .replace(/γ/g, "\\gamma ")
    .replace(/φ|ϕ|\\varphi\b/g, "\\phi ")
    .replace(/ε|ϵ|\\varepsilon\b/g, "\\epsilon ")
    .replace(/Δ/g, "\\Delta ")
    .replace(/π/g, "\\pi ")
    .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\cdot|\\times|[·×*]/g, "")
    .replace(/\s+/g, "")
    .replace(/_\{([A-Za-z0-9])\}/g, "_$1")
    .replace(/\^\{([A-Za-z0-9])\}/g, "^$1");
  // Must contain at least one symbolic physics variable (not pure numbers)
  if (!/[A-Za-z]|\\[A-Za-z]+/.test(s)) return null;

  s = s
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, (_m, inner: string) => `sqrt(${sortMultiplicativeFactors(inner)})`)
    .replace(/√\s*\{([^{}]+)\}/g, (_m, inner: string) => `sqrt(${sortMultiplicativeFactors(inner)})`)
    .replace(/√\s*\(([^()]+)\)/g, (_m, inner: string) => `sqrt(${sortMultiplicativeFactors(inner)})`)
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_m, num: string, den: string) => `frac(${sortMultiplicativeFactors(num)},${sortMultiplicativeFactors(den)})`);

  if (!/[+\-=/()]/.test(s)) {
    return sortMultiplicativeFactors(s);
  }
  return s;
}

function sanitizeCandidateExpression(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  // Strip trailing parenthetical meta-commentary such as "W=48\,\mathrm{m}（单位字形候选）"
  s = s.replace(/[（(][^（）()]*(?:候选|模糊|不清|存疑|可能|假说|连笔|视觉|备选)[^（）()]*[）)]\s*$/u, "").trim();
  if (!s) return null;
  // Reject explanatory natural-language sentences placed into ambiguousCandidates by mistake
  if (
    s.length > 10
    && /(?:读作|候选|假说|模糊|不清|存疑|划除|作废|未采信|连笔|右侧|左侧|首行|末行|重描|局部|未见|暂按)/u.test(s)
  ) {
    return null;
  }
  return s;
}

export function runSymbolicPrecheckForSubquestion(params: {
  subquestion: SubquestionRubric;
  effectiveExpression: string;
  ambiguousCandidates: readonly string[];
  subject?: SubjectId;
}): SymbolicPrecheckSummary {
  const { subquestion, effectiveExpression, ambiguousCandidates, subject } = params;
  const rules = subquestion.finalAnswers;
  const evalOptions = {
    ...(subject ? { subject } : {}),
    ...(subquestion.choiceDomainPattern ? { choiceDomainPattern: subquestion.choiceDomainPattern } : {}),
    ...(subquestion.mathAnswerKind ? { mathAnswerKind: subquestion.mathAnswerKind } : {})
  };
  const primary = evaluateSingleExpressionAgainstRules(effectiveExpression, rules, evalOptions);

  const matchedRule = primary.matchedRuleIndex !== undefined
    ? rules[primary.matchedRuleIndex]
    : rules[0];
  const primaryRefSigFigs = matchedRule ? countSignificantFigures(matchedRule.expression) : null;
  const observedSigFigs = effectiveExpression.trim() ? countSignificantFigures(effectiveExpression) : null;
  const sigFigsSatisfied = primaryRefSigFigs !== null && observedSigFigs !== null
    ? primaryRefSigFigs === observedSigFigs
    : null;

  const matchingCandidates: string[] = [];
  const nonMatchingCandidates: string[] = [];
  const sanitizedExtras = ambiguousCandidates
    .map((item) => sanitizeCandidateExpression(item))
    .filter((item): item is string => Boolean(item));
  const uniqueCandidates = [...new Set(
    [effectiveExpression.trim(), ...sanitizedExtras]
      .filter(Boolean)
  )];

  for (const candidate of uniqueCandidates) {
    let evalRes = evaluateSingleExpressionAgainstRules(candidate, rules, evalOptions);
    if (evalRes.status !== "equivalent") {
      // Strip leading physics symbol prefix ONLY when starting with a letter/LaTeX symbol followed by explicit '=', whitespace, or ellipsis ('…' / '..+')
      // Never swallow leading digits/decimals/radical coefficients (e.g. "25", "12.5", "10", "2\sqrt{3}").
      const strippedPrefix = candidate
        .replace(
          /^(?:\\[A-Za-z]+|[A-Za-z])(?:_\{[A-Za-z0-9]+\}|_[A-Za-z0-9]|[A-Za-z0-9']{0,4})*(?:\s*=\s*(?:(?:…|\.{2,})\s*)?|\s+(?:(?:…|\.{2,})\s*)?|(?:…|\.{2,})\s*)(?=[+-]?\d|\\frac|\\sqrt|√)/,
          ""
        )
        .trim();
      if (strippedPrefix && strippedPrefix !== candidate) {
        const strippedEval = evaluateSingleExpressionAgainstRules(strippedPrefix, rules, evalOptions);
        if (strippedEval.status === "equivalent") {
          evalRes = strippedEval;
        }
      }
    }
    if (evalRes.status === "equivalent") {
      matchingCandidates.push(candidate);
    } else {
      nonMatchingCandidates.push(candidate);
    }
  }

  const sigFigNote = sigFigsSatisfied === null
    ? "有效数字位数：未形成纯数值对比或按题干自行核对"
    : sigFigsSatisfied
      ? `有效数字位数一致（${observedSigFigs} 位）`
      : `有效数字位数不一致（盲读为 ${observedSigFigs} 位，参考答案为 ${primaryRefSigFigs} 位；请严格结合题干实验读数/有效数字要求裁决）`;

  const candidateNote = uniqueCandidates.length > 1
    ? `；视觉假说束等价分流：匹配标答 [${matchingCandidates.join(", ") || "无"}] / 不匹配 [${nonMatchingCandidates.join(", ") || "无"}]`
    : "";

  return {
    subquestionId: subquestion.id,
    effectiveExpression,
    effectiveMatchStatus: primary.status,
    effectiveReason: primary.reason,
    valueRelation: primary.valueRelation,
    precisionRelation: primary.precisionRelation,
    significantFiguresExpected: primaryRefSigFigs,
    significantFiguresObserved: observedSigFigs,
    significantFiguresSatisfied: sigFigsSatisfied,
    matchingCandidates,
    nonMatchingCandidates,
    promptDigest: `[${subquestion.id}] 盲读有效式="${effectiveExpression || "(空)"}" -> 符号预检=${primary.status} [数值关系=${primary.valueRelation}, 精度关系=${primary.precisionRelation}]（${primary.reason}）；${sigFigNote}${candidateNote}`
  };
}
