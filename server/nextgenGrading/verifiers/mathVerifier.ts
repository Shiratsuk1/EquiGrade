import type { FinalAnswerRule, MathAnswerKind, NextGenConflictTrigger, ScorePoint } from "../../../shared/types.js";
import type { PhysicsAnswerComparisonStatus } from "../../physicsAnswerEquivalence.js";
import { compareSymbolicExpressionsByProbing, evaluateConstantSymbolicExpression } from "../symbolicEvaluator.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

export interface MathVerificationResult {
  status: PhysicsAnswerComparisonStatus;
  kind: "interval" | "set" | "tuple" | "inequality" | "periodic" | "equation" | "empty_set" | "none";
  reason: string;
  matchedRuleIndex?: number;
  missingIntegerConstraint?: boolean;
  bracketFlipDetected?: boolean;
}

export interface NormalizedInterval {
  low: number; // -Infinity allowed
  high: number; // +Infinity allowed
  lowInclusive: boolean;
  highInclusive: boolean;
}

export interface ParsedPeriodicBranch {
  period: number;
  offset: number;
}

export interface ParsedPeriodicSolution {
  kind: "point_set" | "interval";
  branches?: ParsedPeriodicBranch[];
  interval?: {
    period: number;
    lowOffset: number;
    width: number;
    lowInclusive: boolean;
    highInclusive: boolean;
  };
  hasIntegerConstraint: boolean;
  paramVar: string;
}

export interface MathProofPremiseAudit {
  conclusionOnlyDetected: boolean;
  requiresStrictProcessAudit: boolean;
  missingPremises: string[];
  satisfiedPremises: string[];
  detectedTheoremFamilies: string[];
  auditNotes: string;
}

const EPS = 1e-8;

function stripMathDelimiters(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|bigl|bigr|Bigl|Bigr|biggl|biggr|displaystyle|textstyle)\b/g, "")
    .replace(/\\(?:quad|qquad|,|;|:|!)/g, " ")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[＋]/g, "+")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/【/g, "[")
    .replace(/】/g, "]")
    .replace(/，/g, ",")
    .replace(/；/g, ";")
    .replace(/\\\{/g, "{")
    .replace(/\\\}/g, "}")
    .replace(/\\(?:mathrm|text|textrm|mathbf)\s*\{([^{}]*)\}/g, "$1")
    .trim();
}

function splitTopLevel(input: string, delimiterRegex: RegExp): string[] {
  const parts: string[] = [];
  // Track `(`/`[` and `)`/`]` together so half-open intervals like `(-\infty, 1]` return to depth 0 at `]`
  let depthGroup = 0;
  let depthBrace = 0;
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === "(" || ch === "[") depthGroup += 1;
    else if (ch === ")" || ch === "]") depthGroup = Math.max(0, depthGroup - 1);
    else if (ch === "{") depthBrace += 1;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);

    if (depthGroup === 0 && depthBrace === 0) {
      const slice = input.slice(i);
      const m = delimiterRegex.exec(slice);
      if (m && m.index === 0) {
        parts.push(input.slice(start, i).trim());
        i += m[0].length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function preprocessExtendedMathScalars(s: string): string {
  let expr = s;

  // Replace `\lg` (base-10 log) -> `\log`
  expr = expr.replace(/\\lg\b/g, "\\log");

  // Replace `\log_{base}{arg}`, `\log_{base}(arg)`, `\log_base(arg)`, `\log_base arg` with `(\ln(arg)/\ln(base))`
  for (let iter = 0; iter < 4; iter += 1) {
    const next = expr
      .replace(
        /\\log\s*_\s*\{([^{}]+)\}\s*(?:\{([^{}]+)\}|\(([^()]+)\)|(\d+(?:\.\d+)?))/g,
        (_m, base, g1, g2, g3) => `(\\ln(${g1 ?? g2 ?? g3})/\\ln(${base}))`
      )
      .replace(
        /\\log\s*_\s*(\d+)\s*(?:\{([^{}]+)\}|\(([^()]+)\)|(\d+(?:\.\d+)?))/g,
        (_m, base, g1, g2, g3) => `(\\ln(${g1 ?? g2 ?? g3})/\\ln(${base}))`
      )
      .replace(
        /\blog\s*_\s*\{?(\d+(?:\.\d+)?)\}?\s*(?:\(([^()]+)\)|(\d+(?:\.\d+)?))/g,
        (_m, base, g1, g2) => `(\\ln(${g1 ?? g2})/\\ln(${base}))`
      );
    if (next === expr) break;
    expr = next;
  }

  // Evaluate standalone `|expr|` absolute values when inner expression is constant
  for (let iter = 0; iter < 4; iter += 1) {
    const next = expr.replace(/\|([^|]+)\|/g, (full, inner: string) => {
      const val = evaluateMathScalar(inner);
      return val !== null && Number.isFinite(val) ? `(${Math.abs(val)})` : full;
    });
    if (next === expr) break;
    expr = next;
  }

  // Replace Euler's constant `e` only when standalone (not inside `\exp` or scientific notation)
  expr = expr.replace(/(?<![A-Za-z0-9_\\])e(?![A-Za-z0-9_])/g, `(${Math.E})`);
  return expr;
}

/**
 * Evaluates a constant mathematical scalar expression (including fractions, radicals, pi, e, logs, abs, and ±infinity).
 * Returns null if the expression contains unresolved symbolic variables or cannot be parsed.
 */
export function evaluateMathScalar(raw: string): number | null {
  const s = stripMathDelimiters(raw).trim();
  if (!s) return null;

  const compact = s.replace(/\s+/g, "");
  if (/^(?:\+)?(?:\\infty|∞|inf|infinity)$/i.test(compact)) return Infinity;
  if (/^-(?:\\infty|∞|inf|infinity)$/i.test(compact)) return -Infinity;

  const prepared = preprocessExtendedMathScalars(s);
  return evaluateConstantSymbolicExpression(prepared);
}

function areScalarOrSymbolicEqual(leftRaw: string, rightRaw: string): boolean {
  const leftNum = evaluateMathScalar(leftRaw);
  const rightNum = evaluateMathScalar(rightRaw);
  if (leftNum !== null && rightNum !== null) {
    if (!Number.isFinite(leftNum) || !Number.isFinite(rightNum)) {
      return leftNum === rightNum;
    }
    return Math.abs(leftNum - rightNum) <= EPS * Math.max(1, Math.abs(leftNum), Math.abs(rightNum));
  }
  const probe = compareSymbolicExpressionsByProbing(leftRaw, rightRaw, false);
  return probe === "equivalent";
}

function isEmptySetNotation(raw: string): boolean {
  const compact = stripMathDelimiters(raw).replace(/\s+/g, "");
  return /^(?:\\varnothing|\\emptyset|∅|\{\}|无解)$/.test(compact);
}

function parseSingleBracketInterval(raw: string): NormalizedInterval | null {
  const s = stripMathDelimiters(raw).trim();
  const m = /^([(\[])(.+)([)\]])$/.exec(s);
  if (!m) return null;
  const openCh = m[1]!;
  const body = m[2]!.trim();
  const closeCh = m[3]!;
  const parts = splitTopLevel(body, /^,/);
  if (parts.length !== 2) return null;

  const low = evaluateMathScalar(parts[0]!);
  const high = evaluateMathScalar(parts[1]!);
  if (low === null || high === null) return null;
  if (low === Infinity || high === -Infinity) return null;
  if (low > high + EPS) return null;

  const lowInclusive = openCh === "[" && Number.isFinite(low);
  const highInclusive = closeCh === "]" && Number.isFinite(high);
  if (Math.abs(low - high) <= EPS && !(lowInclusive && highInclusive)) {
    return null;
  }

  return { low, high, lowInclusive, highInclusive };
}

function normalizeInequalityOperators(raw: string): string {
  return stripMathDelimiters(raw)
    .replace(/\\(?:le|leq|leqslant)\b/g, "<=")
    .replace(/\\(?:ge|geq|geqslant)\b/g, ">=")
    .replace(/\\(?:ne|neq)\b/g, "!=")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/≠/g, "!=")
    .replace(/\\lt\b/g, "<")
    .replace(/\\gt\b/g, ">")
    .replace(/\\in\b|∈/g, " in ")
    .replace(/\\mathbb\s*\{R\}/g, "R")
    .replace(/ℝ/g, "R")
    .trim();
}

function intersectIntervalPair(a: NormalizedInterval, b: NormalizedInterval): NormalizedInterval[] {
  let low: number;
  let lowInclusive: boolean;
  if (a.low > b.low + EPS) {
    low = a.low;
    lowInclusive = a.lowInclusive;
  } else if (b.low > a.low + EPS) {
    low = b.low;
    lowInclusive = b.lowInclusive;
  } else {
    low = a.low;
    lowInclusive = a.lowInclusive && b.lowInclusive;
  }

  let high: number;
  let highInclusive: boolean;
  if (a.high < b.high - EPS) {
    high = a.high;
    highInclusive = a.highInclusive;
  } else if (b.high < a.high - EPS) {
    high = b.high;
    highInclusive = b.highInclusive;
  } else {
    high = a.high;
    highInclusive = a.highInclusive && b.highInclusive;
  }

  if (low > high + EPS) return [];
  if (Math.abs(low - high) <= EPS && !(lowInclusive && highInclusive)) return [];
  return [{ low, high, lowInclusive, highInclusive }];
}

function intersectIntervalUnions(
  left: readonly NormalizedInterval[],
  right: readonly NormalizedInterval[]
): NormalizedInterval[] {
  const result: NormalizedInterval[] = [];
  for (const a of left) {
    for (const b of right) {
      result.push(...intersectIntervalPair(a, b));
    }
  }
  return canonicalizeIntervals(result);
}

function subtractPointFromIntervals(intervals: readonly NormalizedInterval[], pt: number): NormalizedInterval[] {
  const out: NormalizedInterval[] = [];
  for (const iv of intervals) {
    if (pt < iv.low - EPS || pt > iv.high + EPS) {
      out.push(iv);
      continue;
    }
    if (Math.abs(pt - iv.low) <= EPS) {
      if (Math.abs(iv.high - iv.low) > EPS) {
        out.push({ low: iv.low, high: iv.high, lowInclusive: false, highInclusive: iv.highInclusive });
      }
      continue;
    }
    if (Math.abs(pt - iv.high) <= EPS) {
      out.push({ low: iv.low, high: iv.high, lowInclusive: iv.lowInclusive, highInclusive: false });
      continue;
    }
    out.push(
      { low: iv.low, high: pt, lowInclusive: iv.lowInclusive, highInclusive: false },
      { low: pt, high: iv.high, lowInclusive: false, highInclusive: iv.highInclusive }
    );
  }
  return canonicalizeIntervals(out);
}

function parseSingleInequalityClause(raw: string): NormalizedInterval[] | null {
  const s = normalizeInequalityOperators(raw);
  if (!s) return null;

  // Universal real set: `R`, `x in R`
  if (/^(?:[A-Za-z]\s+in\s+)?R$/.test(s)) {
    return [{ low: -Infinity, high: Infinity, lowInclusive: false, highInclusive: false }];
  }

  // Real set minus finite excluded points: `R \setminus \{0, 1\}` or `R - {0}`
  const setMinusMatch = /^R\s*(?:\\setminus|-)\s*\{(.+)\}$/.exec(s);
  if (setMinusMatch) {
    const excluded = splitTopLevel(setMinusMatch[1]!, /^[,;]/);
    let current: NormalizedInterval[] = [{ low: -Infinity, high: Infinity, lowInclusive: false, highInclusive: false }];
    for (const ex of excluded) {
      const val = evaluateMathScalar(ex);
      if (val === null || !Number.isFinite(val)) return null;
      current = subtractPointFromIntervals(current, val);
    }
    return current;
  }

  // Conjunction: `x > -1 且 x <= 3`, `x != 1 且 x != 2`, `x >= 0 and x != 1`
  const andParts = splitTopLevel(s, /^(?:且|\band\b|&&|\\land\b|\\cap\b|∩)/i);
  if (andParts.length >= 2) {
    let acc: NormalizedInterval[] | null = null;
    for (const part of andParts) {
      const parsed = parseSingleBracketInterval(part)
        ? [parseSingleBracketInterval(part)!]
        : parseSingleInequalityClause(part);
      if (!parsed) return null;
      acc = acc === null ? parsed : intersectIntervalUnions(acc, parsed);
    }
    return acc;
  }

  // `x != c`
  const neqMatch = /^[A-Za-z]\s*!=\s*(.+)$/.exec(s) ?? /^(.+)\s*!=\s*[A-Za-z]$/.exec(s);
  if (neqMatch) {
    const val = evaluateMathScalar(neqMatch[1]!);
    if (val === null || !Number.isFinite(val)) return null;
    return [
      { low: -Infinity, high: val, lowInclusive: false, highInclusive: false },
      { low: val, high: Infinity, lowInclusive: false, highInclusive: false }
    ];
  }

  // Chained inequality: `a < x <= b` or `b >= x > a`
  const chained = /^(.+?)\s*(<=|>=|<|>)\s*([A-Za-z])\s*(<=|>=|<|>)\s*(.+)$/.exec(s);
  if (chained) {
    const leftVal = evaluateMathScalar(chained[1]!);
    const op1 = chained[2]!;
    const op2 = chained[4]!;
    const rightVal = evaluateMathScalar(chained[5]!);
    if (leftVal === null || rightVal === null) return null;

    const bothAsc = (op1 === "<" || op1 === "<=") && (op2 === "<" || op2 === "<=");
    const bothDesc = (op1 === ">" || op1 === ">=") && (op2 === ">" || op2 === ">=");
    if (!bothAsc && !bothDesc) return null;

    if (bothAsc) {
      if (leftVal > rightVal + EPS) return [];
      const lowInc = op1 === "<=" && Number.isFinite(leftVal);
      const highInc = op2 === "<=" && Number.isFinite(rightVal);
      if (Math.abs(leftVal - rightVal) <= EPS && !(lowInc && highInc)) return [];
      return [{ low: leftVal, high: rightVal, lowInclusive: lowInc, highInclusive: highInc }];
    }
    if (rightVal > leftVal + EPS) return [];
    const lowInc = op2 === ">=" && Number.isFinite(rightVal);
    const highInc = op1 === ">=" && Number.isFinite(leftVal);
    if (Math.abs(rightVal - leftVal) <= EPS && !(lowInc && highInc)) return [];
    return [{ low: rightVal, high: leftVal, lowInclusive: lowInc, highInclusive: highInc }];
  }

  // Simple `x op c`
  const simpleLeft = /^[A-Za-z]\s*(<=|>=|<|>)\s*(.+)$/.exec(s);
  if (simpleLeft) {
    const op = simpleLeft[1]!;
    const bound = evaluateMathScalar(simpleLeft[2]!);
    if (bound === null || !Number.isFinite(bound)) return null;
    if (op === "<" || op === "<=") {
      return [{ low: -Infinity, high: bound, lowInclusive: false, highInclusive: op === "<=" }];
    }
    return [{ low: bound, high: Infinity, lowInclusive: op === ">=", highInclusive: false }];
  }

  // Simple `c op x`
  const simpleRight = /^(.+?)\s*(<=|>=|<|>)\s*[A-Za-z]$/.exec(s);
  if (simpleRight) {
    const bound = evaluateMathScalar(simpleRight[1]!);
    const op = simpleRight[2]!;
    if (bound === null || !Number.isFinite(bound)) return null;
    if (op === "<" || op === "<=") {
      return [{ low: bound, high: Infinity, lowInclusive: op === "<=", highInclusive: false }];
    }
    return [{ low: -Infinity, high: bound, lowInclusive: false, highInclusive: op === ">=" }];
  }

  // Single equality inside union (e.g. `x = 1`)
  const eqMatch = /^[A-Za-z]\s*=\s*(.+)$/.exec(s);
  if (eqMatch) {
    const val = evaluateMathScalar(eqMatch[1]!);
    if (val === null || !Number.isFinite(val)) return null;
    return [{ low: val, high: val, lowInclusive: true, highInclusive: true }];
  }

  return null;
}

function canonicalizeIntervals(rawIntervals: NormalizedInterval[]): NormalizedInterval[] {
  if (rawIntervals.length === 0) return [];
  const sorted = [...rawIntervals].sort((a, b) => {
    if (a.low !== b.low) return a.low - b.low;
    if (a.lowInclusive !== b.lowInclusive) return a.lowInclusive ? -1 : 1;
    if (a.high !== b.high) return a.high - b.high;
    return a.highInclusive ? 1 : -1;
  });

  const merged: NormalizedInterval[] = [{ ...sorted[0]! }];
  for (let i = 1; i < sorted.length; i += 1) {
    const curr = sorted[i]!;
    const prev = merged[merged.length - 1]!;
    const overlaps =
      curr.low < prev.high - EPS
      || (Math.abs(curr.low - prev.high) <= EPS && (prev.highInclusive || curr.lowInclusive));
    if (overlaps) {
      if (curr.high > prev.high + EPS) {
        prev.high = curr.high;
        prev.highInclusive = curr.highInclusive;
      } else if (Math.abs(curr.high - prev.high) <= EPS) {
        prev.highInclusive = prev.highInclusive || curr.highInclusive;
      }
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

/**
 * Parses interval expressions (`(-1, 3]`, `(-\infty, 1) \cup [2, +\infty)`),
 * set-builder inequalities (`\{x \mid -1 < x \le 3\}`), bare inequalities (`-1 < x \le 3`, `x \ge 2`),
 * set differences (`R \setminus \{0\}`), or empty set (`\varnothing`).
 */
export function parseMathIntervalUnion(raw: string): NormalizedInterval[] | null {
  let s = stripMathDelimiters(raw);
  if (!s) return null;

  if (isEmptySetNotation(s)) {
    return [];
  }

  // Unwrap set-builder notation: `{x | -1 < x <= 3}` or `{x \in R | ...}`
  const setBuilder = /^\{\s*[A-Za-z](?:\s*(?:\\in|∈)\s*(?:\\mathbb\{R\}|ℝ|R))?\s*(?:\||\\mid\b|:|\\colon\b)\s*(.+)\s*\}$/.exec(s);
  if (setBuilder) {
    s = setBuilder[1]!.trim();
  }

  // Strip optional leading membership prefix: `x \in (-1, 3]`
  const memberPrefix = /^[A-Za-z]\s*(?:\\in|∈)\s*(.+)$/.exec(s);
  if (memberPrefix && /[(\[]/.test(memberPrefix[1]!)) {
    s = memberPrefix[1]!.trim();
  }

  // Split union clauses by `\cup`, `∪`, `或`, `or`, `\lor`, `;`
  const unionParts = splitTopLevel(s, /^(?:\\cup\b|∪|\\lor\b|或|\bor\b|;)/i);
  if (unionParts.length === 0) return null;

  const intervals: NormalizedInterval[] = [];
  for (const part of unionParts) {
    const bracket = parseSingleBracketInterval(part);
    if (bracket) {
      intervals.push(bracket);
      continue;
    }
    const ineq = parseSingleInequalityClause(part);
    if (ineq !== null) {
      intervals.push(...ineq);
      continue;
    }
    return null;
  }

  return canonicalizeIntervals(intervals);
}

function formatEndpoint(val: number, inclusive: boolean, side: "low" | "high"): string {
  const bracket = side === "low" ? (inclusive ? "[" : "(") : (inclusive ? "]" : ")");
  const label = val === -Infinity ? "-∞" : val === Infinity ? "+∞" : String(val);
  return side === "low" ? `${bracket}${label}` : `${label}${bracket}`;
}

export function compareIntervalUnions(
  student: readonly NormalizedInterval[],
  reference: readonly NormalizedInterval[]
): { equal: boolean; bracketFlipDetected: boolean; reason: string } {
  if (student.length !== reference.length) {
    return {
      equal: false,
      bracketFlipDetected: false,
      reason: `数学区间分段数量不一致（学生 ${student.length} 段 vs 参考 ${reference.length} 段）`
    };
  }
  for (let i = 0; i < student.length; i += 1) {
    const s = student[i]!;
    const r = reference[i]!;
    const lowEqual = (!Number.isFinite(s.low) || !Number.isFinite(r.low))
      ? s.low === r.low
      : Math.abs(s.low - r.low) <= EPS * Math.max(1, Math.abs(s.low), Math.abs(r.low));
    const highEqual = (!Number.isFinite(s.high) || !Number.isFinite(r.high))
      ? s.high === r.high
      : Math.abs(s.high - r.high) <= EPS * Math.max(1, Math.abs(s.high), Math.abs(r.high));

    if (!lowEqual || !highEqual) {
      return {
        equal: false,
        bracketFlipDetected: false,
        reason: `区间第 ${i + 1} 段端点数值不一致`
      };
    }
    if (s.lowInclusive !== r.lowInclusive) {
      return {
        equal: false,
        bracketFlipDetected: true,
        reason: `区间左端点开闭不一致（学生 ${formatEndpoint(s.low, s.lowInclusive, "low")} vs 参考 ${formatEndpoint(r.low, r.lowInclusive, "low")}）`
      };
    }
    if (s.highInclusive !== r.highInclusive) {
      return {
        equal: false,
        bracketFlipDetected: true,
        reason: `区间右端点开闭不一致（学生 ${formatEndpoint(s.high, s.highInclusive, "high")} vs 参考 ${formatEndpoint(r.high, r.highInclusive, "high")}）`
      };
    }
  }
  return { equal: true, bracketFlipDetected: false, reason: "数学区间与端点开闭状态完全等价" };
}

/**
 * Parses unordered solution sets such as `{1, -2}`, `\{-2, 1\}`, `x=1 或 x=-2`, `x_1=1, x_2=-2`, `x=\pm 2`, `0, \pm 1`.
 */
export function parseMathUnorderedSet(raw: string): string[] | null {
  const s = stripMathDelimiters(raw);
  if (!s) return null;

  // Reject set-builder inequalities or periodic sets
  if (/^\{\s*[A-Za-z].*(?:\||\\mid\b|:|\\colon\b)/.test(s)) return null;
  if (/\\mathbb\s*\{Z\}|∈\s*Z|\\in\s*Z|为整数/.test(s)) return null;

  // Form 1: Explicit braces `{a, b, ...}`
  const braceMatch = /^\{(.+)\}$/.exec(s);
  if (braceMatch) {
    const items = splitTopLevel(braceMatch[1]!, /^[,;]/);
    if (items.length < 1) return null;
    const expanded: string[] = [];
    for (const it of items) {
      const pmInner = /^(?:\\pm|±)\s*(.+)$/.exec(it);
      if (pmInner) {
        expanded.push(pmInner[1]!.trim(), `-(${pmInner[1]!.trim()})`);
      } else {
        expanded.push(it);
      }
    }
    return expanded;
  }

  // Form 2: `x = \pm a` or `\pm a`
  const pmMatch = /^(?:[A-Za-z](?:_\{?[A-Za-z0-9]+\}?)?\s*=\s*)?(?:\\pm|±)\s*(.+)$/.exec(s);
  if (pmMatch) {
    const mag = pmMatch[1]!.trim();
    if (mag && !/[<>≤≥,;]/.test(mag)) {
      return [mag, `-(${mag})`];
    }
  }

  // Form 3: Explicit multi-root equations or disjunctions (`x=1 或 x=-2`, `x_1=1, x_2=-2`, `0, \pm 1`)
  const parts = splitTopLevel(s, /^(?:或|\bor\b|[,;])/i);
  if (parts.length >= 2) {
    if (/^[(\[]/.test(s) && /[)\]]$/.test(s)) return null;
    const roots: string[] = [];
    for (const part of parts) {
      if (/[<>≤≥]/.test(part)) return null;
      const eq = /^[A-Za-z](?:_\{?[A-Za-z0-9]+\}?)?\s*=\s*(.+)$/.exec(part);
      const expr = eq ? eq[1]!.trim() : part.trim();
      if (!expr) return null;
      const pmInner = /^(?:\\pm|±)\s*(.+)$/.exec(expr);
      if (pmInner) {
        roots.push(pmInner[1]!.trim(), `-(${pmInner[1]!.trim()})`);
      } else {
        roots.push(expr);
      }
    }
    return roots.length >= 2 ? roots : null;
  }

  return null;
}

function deduplicateMathElements(items: readonly string[]): string[] {
  const unique: string[] = [];
  for (const item of items) {
    if (!unique.some((existing) => areScalarOrSymbolicEqual(existing, item))) {
      unique.push(item);
    }
  }
  return unique;
}

export function compareUnorderedMathSets(
  studentRaw: readonly string[],
  referenceRaw: readonly string[]
): { equal: boolean; reason: string } {
  const student = deduplicateMathElements(studentRaw);
  const reference = deduplicateMathElements(referenceRaw);
  if (student.length !== reference.length) {
    return {
      equal: false,
      reason: `集合/多解元素个数不一致（学生 ${student.length} 个 vs 参考 ${reference.length} 个）`
    };
  }
  const used = new Set<number>();
  for (const sItem of student) {
    let matchedIdx = -1;
    for (let i = 0; i < reference.length; i += 1) {
      if (used.has(i)) continue;
      if (areScalarOrSymbolicEqual(sItem, reference[i]!)) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx < 0) {
      return {
        equal: false,
        reason: `集合/多解元素 "${sItem}" 未匹配参考解集`
      };
    }
    used.add(matchedIdx);
  }
  return { equal: true, reason: "数学集合/无序多解元素与参考答案完全等价" };
}

/**
 * Parses ordered coordinate/vector tuples such as `(2, -3)`, `(1, 2, 3)`, `\vec{a} = (2, -3)`, `P(2, -3)`.
 */
export function parseOrderedMathTuple(raw: string): { elements: string[]; hasExplicitTuplePrefix: boolean } | null {
  let s = stripMathDelimiters(raw);
  if (!s) return null;

  let hasExplicitTuplePrefix = false;
  const vecPrefix = /^(?:(?:\\(?:vec|overrightarrow|mathbf|boldsymbol)\s*\{?[A-Za-z0-9_]+\}?|[A-Za-z](?:_\{?[A-Za-z0-9]+\}?)?)\s*=\s*|[A-Z](?:_\{?[A-Za-z0-9]+\}?)?\s*)(?=\()/.exec(s);
  if (vecPrefix) {
    hasExplicitTuplePrefix = true;
    s = s.slice(vecPrefix[0].length).trim();
  }

  if (!s.startsWith("(") || !s.endsWith(")")) return null;
  const inner = s.slice(1, -1).trim();
  const elements = splitTopLevel(inner, /^,/);
  if (elements.length < 2) return null;
  if (elements.some((el) => /\\infty|∞/.test(el))) return null;

  return { elements, hasExplicitTuplePrefix };
}

export function compareOrderedMathTuples(
  student: readonly string[],
  reference: readonly string[]
): { equal: boolean; reason: string } {
  if (student.length !== reference.length) {
    return {
      equal: false,
      reason: `有序坐标维度不一致（学生 ${student.length} 维 vs 参考 ${reference.length} 维）`
    };
  }
  for (let i = 0; i < student.length; i += 1) {
    if (!areScalarOrSymbolicEqual(student[i]!, reference[i]!)) {
      return {
        equal: false,
        reason: `有序坐标第 ${i + 1} 分量不一致（学生 ${student[i]} vs 参考 ${reference[i]}）`
      };
    }
  }
  return { equal: true, reason: "有序坐标/向量元组各分量按序精确等价" };
}

function substituteIntegerParam(expr: string, paramVar: string, val: number): string {
  const re = new RegExp(`(?<![A-Za-z\\\\_])${paramVar}(?![A-Za-z0-9_])`, "g");
  return expr.replace(re, `(${val})`);
}

function evaluateLinearPeriodicExpr(expr: string, paramVar: string): { slope: number; offset: number } | null {
  const v0 = evaluateMathScalar(substituteIntegerParam(expr, paramVar, 0));
  const v1 = evaluateMathScalar(substituteIntegerParam(expr, paramVar, 1));
  const v2 = evaluateMathScalar(substituteIntegerParam(expr, paramVar, 2));
  if (v0 === null || v1 === null || v2 === null) return null;
  if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) return null;

  const d1 = v1 - v0;
  const d2 = v2 - v1;
  if (Math.abs(d2 - d1) > 1e-6 * Math.max(1, Math.abs(d1))) return null;
  if (Math.abs(d1) <= 1e-9) return null;

  return { slope: d1, offset: v0 };
}

function positiveMod(val: number, period: number): number {
  const r = ((val % period) + period) % period;
  return Math.abs(r - period) <= 1e-7 * Math.max(1, period) ? 0 : r;
}

/**
 * Parses periodic trigonometric general solutions & periodic monotonic intervals:
 * - `2k\pi + \frac{\pi}{6}, k \in \mathbb{Z}`
 * - `k\pi \pm \frac{\pi}{6} (k \in Z)`
 * - `2k\pi + \frac{\pi}{6} 或 2k\pi + \frac{5\pi}{6}, k \in \mathbb{Z}`
 * - `[2k\pi - \frac{\pi}{3}, 2k\pi + \frac{\pi}{6}], k \in \mathbb{Z}`
 */
export function parsePeriodicMathSolution(raw: string): ParsedPeriodicSolution | null {
  let s = stripMathDelimiters(raw);
  if (!s) return null;

  // Unwrap set-builder: `{x | x = 2k\pi + \pi/6, k \in Z}`
  const setBuilder = /^\{\s*[A-Za-z]\s*(?:\||\\mid\b|:|\\colon\b)\s*(.+)\s*\}$/.exec(s);
  if (setBuilder) {
    s = setBuilder[1]!.trim();
  }

  // Extract trailing integer constraint: `, k \in \mathbb{Z}`, `(k \in Z)`, `k为整数`, `, n \in \mathbf{Z}`
  let hasIntegerConstraint = false;
  let paramVar: string | null = null;

  const intConstraintPatterns = [
    /[,;(\s]*([knmt])\s*(?:\\in|∈)\s*(?:\\mathbb\s*\{Z\}|\\mathbf\s*\{Z\}|ℤ|Z)\s*\)?\s*$/i,
    /[,;(\s]*([knmt])\s*为整数\s*\)?\s*$/i
  ];
  for (const pat of intConstraintPatterns) {
    const m = pat.exec(s);
    if (m) {
      hasIntegerConstraint = true;
      paramVar = m[1]!;
      s = s.slice(0, m.index).replace(/[,;\s]+$/, "").trim();
      break;
    }
  }

  if (!paramVar) {
    // Infer integer parameter `k` or `n` if expression explicitly contains `k\pi`, `\pi k`, `k*`, `360°k`, etc.
    const inferMatch = /(?<![A-Za-z\\])([kn])(?=\s*(?:\\pi|π|\*|·|°|$|[+\-/\s)\],]))/.exec(s);
    if (!inferMatch) return null;
    paramVar = inferMatch[1]!;
  }

  // Strip optional leading `x \in `
  const mem = /^[A-Za-z]\s*(?:\\in|∈)\s*(.+)$/.exec(s);
  if (mem) {
    s = mem[1]!.trim();
  }

  // Case 1: Periodic interval `[2k\pi - \pi/3, 2k\pi + \pi/6]`
  const ivMatch = /^([(\[])(.+)([)\]])$/.exec(s);
  if (ivMatch) {
    const parts = splitTopLevel(ivMatch[2]!.trim(), /^,/);
    if (parts.length !== 2) return null;
    const lowLin = evaluateLinearPeriodicExpr(parts[0]!, paramVar);
    const highLin = evaluateLinearPeriodicExpr(parts[1]!, paramVar);
    if (!lowLin || !highLin) return null;
    if (Math.abs(lowLin.slope - highLin.slope) > 1e-6 * Math.max(1, Math.abs(lowLin.slope))) return null;
    const period = Math.abs(lowLin.slope);
    const width = highLin.offset - lowLin.offset;
    if (width < -EPS || width > period + EPS) return null;
    return {
      kind: "interval",
      interval: {
        period,
        lowOffset: positiveMod(lowLin.offset, period),
        width,
        lowInclusive: ivMatch[1] === "[",
        highInclusive: ivMatch[3] === "]"
      },
      hasIntegerConstraint,
      paramVar
    };
  }

  // Case 2: Periodic point set (possibly multi-branch union or containing `±`)
  const rawBranches = splitTopLevel(s, /^(?:\\cup\b|∪|或|\bor\b|[,;])/i);
  if (rawBranches.length === 0) return null;

  const branches: ParsedPeriodicBranch[] = [];
  for (const rb of rawBranches) {
    let body = rb.replace(/^[A-Za-z]\s*=\s*/, "").trim();
    if (!body) return null;

    // Expand `A ± B` into two branches `A + B` and `A - B`
    const pmIdx = body.search(/\\pm\b|±/);
    const expandedBodies: string[] = [];
    if (pmIdx >= 0) {
      const mPm = /\\pm\b|±/.exec(body)!;
      const before = body.slice(0, pmIdx);
      const after = body.slice(pmIdx + mPm[0].length);
      expandedBodies.push(`${before}+${after}`, `${before}-${after}`);
    } else {
      expandedBodies.push(body);
    }

    for (const eb of expandedBodies) {
      const lin = evaluateLinearPeriodicExpr(eb, paramVar);
      if (!lin) return null;
      const period = Math.abs(lin.slope);
      branches.push({ period, offset: positiveMod(lin.offset, period) });
    }
  }

  return branches.length > 0
    ? { kind: "point_set", branches, hasIntegerConstraint, paramVar }
    : null;
}

function expandPeriodicResidues(branches: readonly ParsedPeriodicBranch[], commonPeriod: number): number[] | null {
  const residues: number[] = [];
  for (const b of branches) {
    const ratio = commonPeriod / b.period;
    const mult = Math.round(ratio);
    if (mult < 1 || mult > 24 || Math.abs(ratio - mult) > 1e-5) {
      return null;
    }
    for (let r = 0; r < mult; r += 1) {
      residues.push(positiveMod(b.offset + r * b.period, commonPeriod));
    }
  }
  residues.sort((a, b) => a - b);
  const dedup: number[] = [];
  for (const x of residues) {
    if (dedup.length === 0 || Math.abs(x - dedup[dedup.length - 1]!) > 1e-6 * Math.max(1, commonPeriod)) {
      dedup.push(x);
    }
  }
  return dedup;
}

export function comparePeriodicSolutions(
  student: ParsedPeriodicSolution,
  reference: ParsedPeriodicSolution
): { equal: boolean; missingIntegerConstraint: boolean; bracketFlipDetected: boolean; reason: string } {
  if (student.kind !== reference.kind) {
    return {
      equal: false,
      missingIntegerConstraint: false,
      bracketFlipDetected: false,
      reason: "周期解形态不一致（点解集 vs 周期区间）"
    };
  }

  if (student.kind === "interval" && reference.kind === "interval" && student.interval && reference.interval) {
    const s = student.interval;
    const r = reference.interval;
    const periodMatch = Math.abs(s.period - r.period) <= 1e-6 * Math.max(1, r.period);
    if (!periodMatch) {
      return {
        equal: false,
        missingIntegerConstraint: false,
        bracketFlipDetected: false,
        reason: `周期区间周期不一致（学生周期 ${s.period.toFixed(4)} vs 参考周期 ${r.period.toFixed(4)}）`
      };
    }
    const lowDiff = Math.min(
      Math.abs(s.lowOffset - r.lowOffset),
      Math.abs(Math.abs(s.lowOffset - r.lowOffset) - r.period)
    );
    const widthDiff = Math.abs(s.width - r.width);
    if (lowDiff > 1e-5 * Math.max(1, r.period) || widthDiff > 1e-5 * Math.max(1, r.period)) {
      return {
        equal: false,
        missingIntegerConstraint: false,
        bracketFlipDetected: false,
        reason: "周期区间端点位置或区间长度与参考答案不一致"
      };
    }
    if (s.lowInclusive !== r.lowInclusive || s.highInclusive !== r.highInclusive) {
      return {
        equal: false,
        missingIntegerConstraint: false,
        bracketFlipDetected: true,
        reason: "周期区间端点开闭括号 () vs [] 与参考答案不一致"
      };
    }
    if (reference.hasIntegerConstraint && !student.hasIntegerConstraint) {
      return {
        equal: false,
        missingIntegerConstraint: true,
        bracketFlipDetected: false,
        reason: `周期区间缺少整数约束声明（如 ${student.paramVar} ∈ Z）`
      };
    }
    return {
      equal: true,
      missingIntegerConstraint: false,
      bracketFlipDetected: false,
      reason: "周期区间（含周期平移等价与端点开闭）完全等价"
    };
  }

  if (student.branches && reference.branches) {
    const maxP = Math.max(...student.branches.map((b) => b.period), ...reference.branches.map((b) => b.period));
    const multipliers = [1, 2, 3, 4, 6, 12];
    let commonPeriod: number | null = null;
    let stuRes: number[] | null = null;
    let refRes: number[] | null = null;

    for (const m of multipliers) {
      const candidate = maxP * m;
      const sr = expandPeriodicResidues(student.branches, candidate);
      const rr = expandPeriodicResidues(reference.branches, candidate);
      if (sr && rr) {
        commonPeriod = candidate;
        stuRes = sr;
        refRes = rr;
        break;
      }
    }

    if (!commonPeriod || !stuRes || !refRes) {
      return {
        equal: false,
        missingIntegerConstraint: false,
        bracketFlipDetected: false,
        reason: "周期解的周期与参考答案不可通约（周期错误）"
      };
    }

    const tol = 1e-5 * Math.max(1, commonPeriod);
    const sameSet =
      stuRes.length === refRes.length
      && stuRes.every((val, idx) => Math.abs(val - refRes[idx]!) <= tol);

    if (!sameSet) {
      return {
        equal: false,
        missingIntegerConstraint: false,
        bracketFlipDetected: false,
        reason: "周期解集合（周期或初相残余类）与参考答案不一致"
      };
    }

    if (reference.hasIntegerConstraint && !student.hasIntegerConstraint) {
      return {
        equal: false,
        missingIntegerConstraint: true,
        bracketFlipDetected: false,
        reason: `周期通解缺少整数约束声明（如 ${student.paramVar} ∈ Z）`
      };
    }

    return {
      equal: true,
      missingIntegerConstraint: false,
      bracketFlipDetected: false,
      reason: "周期通解集合与参考答案完全等价"
    };
  }

  return {
    equal: false,
    missingIntegerConstraint: false,
    bracketFlipDetected: false,
    reason: "周期解未能比对"
  };
}

/**
 * Checks whether two implicit algebraic equations `L1 = R1` and `L2 = R2` (e.g. lines or conics like
 * `\frac{x^2}{4} + \frac{y^2}{3} = 1` vs `3x^2 + 4y^2 = 12`) are equivalent up to a non-zero constant scalar factor.
 */
export function compareImplicitEquations(
  studentRaw: string,
  referenceRaw: string
): "equivalent" | "contradictory" | "no_match" {
  const stu = stripMathDelimiters(studentRaw);
  const ref = stripMathDelimiters(referenceRaw);
  const stuEq = stu.split("=");
  const refEq = ref.split("=");
  if (stuEq.length !== 2 || refEq.length !== 2) return "no_match";
  if (!stuEq[0]!.trim() || !stuEq[1]!.trim() || !refEq[0]!.trim() || !refEq[1]!.trim()) return "no_match";

  // Extract variable letters (excluding LaTeX command names)
  const extractVars = (s: string): string[] => {
    const noCmds = s.replace(/\\[A-Za-z]+/g, " ");
    const matches = noCmds.match(/(?<![A-Za-z])[xyztuv](?![A-Za-z])/g) ?? [];
    return [...new Set(matches)].sort();
  };
  const stuVars = extractVars(stu);
  const refVars = extractVars(ref);
  if (stuVars.length < 2 || stuVars.join(",") !== refVars.join(",")) return "no_match";

  const stuF = `(${stuEq[0]!.trim()})-(${stuEq[1]!.trim()})`;
  const refG = `(${refEq[0]!.trim()})-(${refEq[1]!.trim()})`;

  const probeCoords: ReadonlyArray<readonly number[]> = [
    [1.3719, 2.7183, 3.1415, 1.9123, 2.4142, 4.1231],
    [2.6180, 1.4142, 1.7321, 3.3166, 1.6180, 2.2361],
    [3.8729, 4.2426, 2.8284, 1.2345, 3.6055, 1.8123],
    [-1.5123, 2.3456, -2.1111, 1.7777, -1.9191, 2.6666],
    [4.4721, -1.7320, 1.2909, -2.4494, 2.1213, -1.6180],
    [-2.7182, -3.1415, 2.5123, 3.7123, -1.3141, 1.5151]
  ];

  const ratios: number[] = [];
  for (const pt of probeCoords) {
    let fSub = stuF;
    let gSub = refG;
    stuVars.forEach((v, idx) => {
      const re = new RegExp(`(?<![A-Za-z\\\\_])${v}(?![A-Za-z0-9_])`, "g");
      const valStr = `(${pt[idx % pt.length]!})`;
      fSub = fSub.replace(re, valStr);
      gSub = gSub.replace(re, valStr);
    });
    const fv = evaluateMathScalar(fSub);
    const gv = evaluateMathScalar(gSub);
    if (fv === null || gv === null || !Number.isFinite(fv) || !Number.isFinite(gv) || Math.abs(gv) < 1e-9) {
      return "no_match";
    }
    ratios.push(fv / gv);
  }

  const baseRatio = ratios[0]!;
  if (Math.abs(baseRatio) < 1e-9) return "contradictory";
  const allConstant = ratios.every((r) => Math.abs(r - baseRatio) / Math.max(1e-9, Math.abs(baseRatio)) < 1e-6);
  return allConstant ? "equivalent" : "contradictory";
}

function isLikelyTupleRule(ruleText: string, explicitKind?: MathAnswerKind): boolean {
  if (explicitKind === "tuple") return true;
  if (explicitKind === "interval" || explicitKind === "inequality" || explicitKind === "set") return false;
  const tuple = parseOrderedMathTuple(ruleText);
  if (!tuple) return false;
  if (tuple.hasExplicitTuplePrefix || tuple.elements.length >= 3) return true;
  const v0 = evaluateMathScalar(tuple.elements[0]!);
  const v1 = evaluateMathScalar(tuple.elements[1]!);
  if (v0 !== null && v1 !== null && v0 >= v1 - EPS) return true;
  return false;
}

function hasIntervalOrInequalitySignal(text: string): boolean {
  const s = stripMathDelimiters(text);
  return /[\[\]]|\\infty|∞|\\cup|∪|[<>≤≥]|\\(?:le|leq|ge|geq|leqslant|geqslant|neq|ne|varnothing|emptyset|setminus)\b|∅|\{\s*[A-Za-z].*(?:\||\\mid|:|\\colon)/.test(s);
}

/**
 * Detects whether visual ambiguous candidates flip open/closed interval brackets (e.g. `(-1, 3]` vs `[-1, 3]`),
 * signaling that Stage 3 4x macro visual arbitration is mandatory.
 */
export function detectIntervalBracketAmbiguity(
  effectiveExpression: string,
  ambiguousCandidates: readonly string[],
  rules: readonly FinalAnswerRule[]
): boolean {
  const all = [effectiveExpression, ...ambiguousCandidates].filter(Boolean);
  if (all.length < 2) return false;

  const statuses = all.map((cand) => verifyMathExpressionAgainstRules(cand, rules));
  const hasEquiv = statuses.some((r) => r.status === "equivalent");
  const hasBracketFlip = statuses.some((r) => r.bracketFlipDetected);
  return hasEquiv && hasBracketFlip;
}

/**
 * Deterministic verifier for mathematics structured answers:
 * - Empty set (`\varnothing` / `∅` / `无解`)
 * - Periodic general solutions & periodic intervals (`2k\pi + \pi/6, k \in Z`)
 * - Open/closed intervals & inequalities (strictly differentiating `(` vs `[`, supporting `R \setminus \{0\}` & multi-clause `且`)
 * - Unordered sets & multi-root answers (`{1, -2}` == `{-2, 1}`, `0, \pm 1`)
 * - Ordered coordinate / vector tuples (`(2, -3)` != `(-3, 2)`)
 * - Implicit linear / conic equations (`\frac{x^2}{4}+\frac{y^2}{3}=1` == `3x^2+4y^2=12`)
 */
export function verifyMathExpressionAgainstRules(
  studentExpression: string,
  rules: readonly FinalAnswerRule[],
  options?: { mathAnswerKind?: MathAnswerKind }
): MathVerificationResult {
  const trimmed = studentExpression.trim();
  if (!trimmed || rules.length === 0) {
    return { status: "no_match", kind: "none", reason: "数学表达式或参考答案为空" };
  }

  let firstContradiction: MathVerificationResult | null = null;

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    const refText = rule.expression.trim();
    if (!refText) continue;

    // 0. Empty set check
    if (isEmptySetNotation(refText)) {
      if (isEmptySetNotation(trimmed)) {
        return { status: "equivalent", kind: "empty_set", reason: "空集/无解与参考答案一致", matchedRuleIndex: i };
      }
      firstContradiction ??= {
        status: "contradictory",
        kind: "empty_set",
        reason: `参考答案为空集 (${refText})，学生作答非空集`,
        matchedRuleIndex: i
      };
      continue;
    }

    // 1. Periodic trigonometric general solutions & periodic intervals
    const refPeriodic = parsePeriodicMathSolution(refText);
    if (refPeriodic) {
      const stuPeriodic = parsePeriodicMathSolution(trimmed);
      if (stuPeriodic) {
        const cmp = comparePeriodicSolutions(stuPeriodic, refPeriodic);
        if (cmp.equal) {
          return { status: "equivalent", kind: "periodic", reason: cmp.reason, matchedRuleIndex: i };
        }
        firstContradiction ??= {
          status: "contradictory",
          kind: "periodic",
          reason: cmp.reason,
          missingIntegerConstraint: cmp.missingIntegerConstraint,
          bracketFlipDetected: cmp.bracketFlipDetected,
          matchedRuleIndex: i
        };
        continue;
      }
      firstContradiction ??= {
        status: "contradictory",
        kind: "periodic",
        reason: `参考答案为周期通解 (${refText})，学生作答缺少周期参数或格式不匹配`,
        matchedRuleIndex: i
      };
      continue;
    }

    // 2. Ordered tuple check (explicit hint, vector/point prefix, >=3D, or non-interval 2D like `(3, -1)`)
    const treatAsTuple = isLikelyTupleRule(refText, options?.mathAnswerKind);
    if (treatAsTuple) {
      const refTuple = parseOrderedMathTuple(refText);
      const stuTuple = parseOrderedMathTuple(trimmed);
      if (refTuple && stuTuple) {
        const cmp = compareOrderedMathTuples(stuTuple.elements, refTuple.elements);
        if (cmp.equal) {
          return { status: "equivalent", kind: "tuple", reason: cmp.reason, matchedRuleIndex: i };
        }
        firstContradiction ??= { status: "contradictory", kind: "tuple", reason: cmp.reason, matchedRuleIndex: i };
        continue;
      }
      if (refTuple && !stuTuple) {
        firstContradiction ??= {
          status: "contradictory",
          kind: "tuple",
          reason: `参考答案为有序坐标元组 (${refText})，但学生作答格式不匹配`,
          matchedRuleIndex: i
        };
        continue;
      }
    }

    // 3. Unordered set / multi-root check
    const refSet = options?.mathAnswerKind === "interval" || options?.mathAnswerKind === "inequality"
      ? null
      : parseMathUnorderedSet(refText);
    if (refSet) {
      const stuSet = parseMathUnorderedSet(trimmed);
      if (stuSet) {
        const cmp = compareUnorderedMathSets(stuSet, refSet);
        if (cmp.equal) {
          return { status: "equivalent", kind: "set", reason: cmp.reason, matchedRuleIndex: i };
        }
        firstContradiction ??= { status: "contradictory", kind: "set", reason: cmp.reason, matchedRuleIndex: i };
        continue;
      }
      const singleVal = evaluateMathScalar(trimmed.replace(/^[A-Za-z]\s*=\s*/, ""));
      if (singleVal !== null && refSet.length > 1) {
        firstContradiction ??= {
          status: "contradictory",
          kind: "set",
          reason: `参考答案为多解集合（共 ${refSet.length} 个解），学生仅给出单个值`,
          matchedRuleIndex: i
        };
        continue;
      }
    }

    // 4. Interval / inequality check (with strict open/closed endpoint distinction)
    const shouldTryInterval =
      options?.mathAnswerKind === "interval"
      || options?.mathAnswerKind === "inequality"
      || hasIntervalOrInequalitySignal(refText)
      || hasIntervalOrInequalitySignal(trimmed);
    if (shouldTryInterval) {
      const refIntervals = parseMathIntervalUnion(refText);
      if (refIntervals !== null) {
        const stuIntervals = parseMathIntervalUnion(trimmed);
        if (stuIntervals !== null) {
          const cmp = compareIntervalUnions(stuIntervals, refIntervals);
          const kind = /[<>≤≥]|\\(?:le|leq|ge|geq)\b/.test(refText) ? "inequality" : "interval";
          if (cmp.equal) {
            return { status: "equivalent", kind, reason: cmp.reason, matchedRuleIndex: i };
          }
          firstContradiction ??= {
            status: "contradictory",
            kind,
            reason: cmp.reason,
            bracketFlipDetected: cmp.bracketFlipDetected,
            matchedRuleIndex: i
          };
          continue;
        }
        firstContradiction ??= {
          status: "contradictory",
          kind: "interval",
          reason: `参考答案为区间/不等式 (${refText})，学生作答未构成等价区间`,
          matchedRuleIndex: i
        };
        continue;
      }
    }

    // 5. Implicit algebraic / conic equation check (e.g. `x^2/4 + y^2/3 = 1` vs `3x^2 + 4y^2 = 12`)
    if (refText.includes("=") && trimmed.includes("=")) {
      const eqVerdict = compareImplicitEquations(trimmed, refText);
      if (eqVerdict === "equivalent") {
        return {
          status: "equivalent",
          kind: "equation",
          reason: "代数/曲线方程在非零常数倍缩放下完全等价",
          matchedRuleIndex: i
        };
      }
      if (eqVerdict === "contradictory") {
        firstContradiction ??= {
          status: "contradictory",
          kind: "equation",
          reason: `代数/曲线方程与参考方程 (${refText}) 不等价`,
          matchedRuleIndex: i
        };
        continue;
      }
    }
  }

  return firstContradiction ?? {
    status: "no_match",
    kind: "none",
    reason: "未识别为数学区间、集合、周期解、有序元组或曲线方程结构，回退至通用符号预检"
  };
}

/**
 * Audits mathematical proof transcriptions (`finalAnswerPolicy: "process_required"`) for:
 * 1. Conclusion-only short-circuit attempts (copying stem conclusion without reasoning chain)
 * 2. Missing declared `ScorePoint.requiredPremises`
 * 3. Canonical theorem-family prerequisite completeness (line-plane parallel/perpendicular, induction, coordinate frame)
 */
export function auditMathProofPremises(params: {
  studentLines: readonly string[];
  scorePoints: readonly ScorePoint[];
  expectedConclusion?: string;
}): MathProofPremiseAudit {
  const nonEmptyLines = params.studentLines.map((l) => l.trim()).filter(Boolean);
  const fullText = nonEmptyLines.join("\n").normalize("NFKC");

  const satisfiedPremises: string[] = [];
  const missingPremises: string[] = [];
  const detectedTheoremFamilies: string[] = [];

  // 1. Detect conclusion-only copy-paste (<= 1 short substantive line matching conclusion with no reasoning connectors)
  const hasReasoningSteps =
    nonEmptyLines.length >= 2
    || /因为|∵|由|设|连接|取|建系|求导|f'\(|归纳|假设|代入|联立|同理|又/.test(fullText);
  const conclusionOnlyDetected = nonEmptyLines.length > 0 && !hasReasoningSteps;

  // 2. Check explicit `ScorePoint.requiredPremises`
  const allPremises = params.scorePoints.flatMap((sp) => sp.requiredPremises ?? []);
  for (const premise of allPremises) {
    const tokens = premise
      .normalize("NFKC")
      .split(/[、,，;；\s+]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    const hit =
      fullText.includes(premise.normalize("NFKC"))
      || (tokens.length > 0 && tokens.some((tok) => fullText.includes(tok)));
    if (hit) {
      satisfiedPremises.push(premise);
    } else {
      missingPremises.push(premise);
    }
  }

  // 3. Canonical first-principles theorem-family prerequisite audit (when rubric points mention the theorem family)
  const rubricCorpus = params.scorePoints.map((sp) => `${sp.title} ${sp.description} ${sp.expected}`).join(" ");

  if (/线面平行|平行于平面|\/\/\s*平面|\\parallel\s*平面/.test(rubricCorpus)) {
    detectedTheoremFamilies.push("line_plane_parallel");
    const hasNotInPlane = /⊄|\\not\s*\\subset|\\nsubseteq|不在平面|平面外/.test(fullText);
    const hasInPlane = /⊂|\\subset|\\subseteq|在平面.*内|平面内/.test(fullText);
    const hasLineParallel = /\/\/|∥|\\parallel|平行/.test(fullText);
    if (!hasNotInPlane) missingPremises.push("线面平行前置条件：线在面外 (⊄)");
    if (!hasInPlane) missingPremises.push("线面平行前置条件：线在面内 (⊂)");
    if (!hasLineParallel) missingPremises.push("线面平行前置条件：两直线平行 (∥)");
  }

  if (/线面垂直|垂直于平面|⊥\s*平面|\\perp\s*平面/.test(rubricCorpus)) {
    detectedTheoremFamilies.push("line_plane_perpendicular");
    const hasIntersection = /∩|\\cap|相交/.test(fullText);
    const hasInPlane = /⊂|\\subset|\\subseteq|在平面.*内|平面内/.test(fullText);
    if (!hasIntersection) missingPremises.push("线面垂直前置条件：平面内两条直线相交 (∩)");
    if (!hasInPlane) missingPremises.push("线面垂直前置条件：两相交直线均在平面内 (⊂)");
  }

  if (/数学归纳法/.test(rubricCorpus)) {
    detectedTheoremFamilies.push("mathematical_induction");
    const hasBaseCase = /n\s*=\s*\d+(?!\s*[+\-])/.test(fullText) || /当\s*n\s*=\s*\d+/.test(fullText);
    const hasInductiveHyp = /假设.*n\s*=\s*k|n\s*=\s*k\s*时/.test(fullText);
    const hasInductiveStep = /n\s*=\s*k\s*\+\s*1/.test(fullText);
    if (!hasBaseCase) missingPremises.push("数学归纳法前置条件：n=n₀ 奠基验证");
    if (!hasInductiveHyp) missingPremises.push("数学归纳法前置条件：n=k 归纳假设");
    if (!hasInductiveStep) missingPremises.push("数学归纳法前置条件：n=k+1 归纳递推");
  }

  const dedupMissing = [...new Set(missingPremises)];
  const requiresStrictProcessAudit = conclusionOnlyDetected || dedupMissing.length > 0;

  const notes: string[] = [];
  if (conclusionOnlyDetected) {
    notes.push("检测到疑似仅抄写待证结论而无推理步骤（严禁终值短路给满分）");
  }
  if (dedupMissing.length > 0) {
    notes.push(`证明链疑似缺失前置条件：${dedupMissing.join("；")}`);
  }

  return {
    conclusionOnlyDetected,
    requiresStrictProcessAudit,
    missingPremises: dedupMissing,
    satisfiedPremises,
    detectedTheoremFamilies,
    auditNotes: notes.length > 0 ? notes.join("；") : "证明前置条件初检未见明显漏项"
  };
}

function buildMathPromptDigest(params: {
  effectiveExpression: string;
  result: MathVerificationResult;
  matchingCandidates: readonly string[];
  nonMatchingCandidates: readonly string[];
}): string {
  const parts = [`[数学确定性校验:${params.result.kind}] ${params.result.status} — ${params.result.reason}`];
  if (params.matchingCandidates.length > 0) {
    parts.push(`匹配标答 [${params.matchingCandidates.join(", ")}]`);
  }
  if (params.nonMatchingCandidates.length > 0) {
    parts.push(`不匹配 [${params.nonMatchingCandidates.join(", ")}]`);
  }
  return parts.join("；");
}

function verifyMathAtomicAnswer(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
  const result = verifyMathExpressionAgainstRules(input.studentExpr, input.rules, {
    mathAnswerKind: input.subquestion.mathAnswerKind
  });
  if (result.status === "no_match") {
    return null;
  }

  const allCandidates = [...new Set([input.studentExpr, ...(input.ambiguousCandidates ?? [])].map((c) => c.trim()).filter(Boolean))];
  const matchingCandidates: string[] = [];
  const nonMatchingCandidates: string[] = [];

  for (const cand of allCandidates) {
    const cRes = verifyMathExpressionAgainstRules(cand, input.rules, {
      mathAnswerKind: input.subquestion.mathAnswerKind
    });
    if (cRes.status === "equivalent") {
      matchingCandidates.push(cand);
    } else if (cRes.status === "contradictory") {
      nonMatchingCandidates.push(cand);
    }
  }

  const extraConflictTriggers: NextGenConflictTrigger[] = [];
  const advisoryNotes: string[] = [];
  let vetoReason: string | undefined;

  const hasBracketAmbiguity = detectIntervalBracketAmbiguity(
    input.studentExpr,
    input.ambiguousCandidates ?? [],
    input.rules
  );
  if (hasBracketAmbiguity || (matchingCandidates.length > 0 && nonMatchingCandidates.length > 0)) {
    extraConflictTriggers.push("score_sensitive_ambiguity");
    if (hasBracketAmbiguity) {
      advisoryNotes.push("候选集中存在开闭括号 () vs [] 翻转歧义，必须经 4x 微距仲裁确认区间端点");
    }
  }
  if (result.missingIntegerConstraint) {
    vetoReason = result.reason;
    advisoryNotes.push("周期解缺少 k∈Z 整数约束声明");
  } else if (result.bracketFlipDetected) {
    vetoReason = result.reason;
  }

  return {
    summary: {
      subquestionId: input.subquestion.id,
      effectiveExpression: input.studentExpr.trim(),
      effectiveMatchStatus: result.status,
      effectiveReason: result.reason,
      valueRelation: result.status === "equivalent" ? "exact_equal" : "unequal",
      precisionRelation: "not_applicable",
      significantFiguresExpected: null,
      significantFiguresObserved: null,
      significantFiguresSatisfied: null,
      matchingCandidates,
      nonMatchingCandidates,
      promptDigest: buildMathPromptDigest({
        effectiveExpression: input.studentExpr.trim(),
        result,
        matchingCandidates,
        nonMatchingCandidates
      })
    },
    ...(extraConflictTriggers.length > 0 ? { extraConflictTriggers } : {}),
    ...(vetoReason ? { vetoReason } : {}),
    ...(advisoryNotes.length > 0 ? { advisoryNotes } : {})
  };
}

function auditMathSubjectiveResponse(input: SubjectivePointAuditInput): SubjectivePointAuditOutput | null {
  if (input.gradingParadigm !== "stepwise_derivation") return null;
  const isProofContext =
    input.subquestion.finalAnswerPolicy === "process_required"
    || input.subquestion.scorePoints.some((sp) => sp.pointKind === "proof_step" || (sp.requiredPremises && sp.requiredPremises.length > 0));
  if (!isProofContext) return null;

  const lines = input.studentTranscription.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const audit = auditMathProofPremises({
    studentLines: lines,
    scorePoints: input.subquestion.scorePoints
  });
  if (!audit.requiresStrictProcessAudit) return null;

  const findings: SubjectivePointAuditFinding[] = [];
  const extraReviewReasons: string[] = [];
  const extraConflictTriggers: NextGenConflictTrigger[] = [];

  const anySatisfiedProofPoint = input.pointDecisions.some((d) => d.status === "satisfied" && d.awardedScore > 0);

  if (audit.conclusionOnlyDetected) {
    findings.push({
      kind: "proof_premise_missing",
      subquestionId: input.subquestion.id,
      severity: anySatisfiedProofPoint ? "review_required" : "warning",
      reason: "证明题仅检测到结论句而缺少有效推导过程（严禁终值满分短路）",
      requiresHumanReview: anySatisfiedProofPoint,
      ...(anySatisfiedProofPoint ? { conflictTrigger: "judge_uncertain_or_risk" as NextGenConflictTrigger } : {})
    });
    if (anySatisfiedProofPoint) {
      extraReviewReasons.push(`小问 ${input.subquestion.title} 疑似仅抄写待证结论却获步骤分，需复核`);
      extraConflictTriggers.push("judge_uncertain_or_risk");
    }
  }

  for (const missing of audit.missingPremises) {
    findings.push({
      kind: "proof_premise_missing",
      subquestionId: input.subquestion.id,
      severity: "warning",
      reason: `缺失证明前置条件：${missing}`
    });
  }

  return {
    findings,
    ...(extraReviewReasons.length > 0 ? { extraReviewReasons } : {}),
    ...(extraConflictTriggers.length > 0 ? { extraConflictTriggers } : {})
  };
}

export const mathVerifierPlugin: SubjectVerifierPlugin = {
  subject: "math",
  displayName: "数学",
  verifyAtomicAnswer: verifyMathAtomicAnswer,
  auditSubjectiveResponse: auditMathSubjectiveResponse
};

export default mathVerifierPlugin;
