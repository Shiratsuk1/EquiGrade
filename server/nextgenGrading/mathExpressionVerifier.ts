import type { FinalAnswerRule, MathAnswerKind } from "../../shared/types.js";
import type { PhysicsAnswerComparisonStatus } from "../physicsAnswerEquivalence.js";
import { compareSymbolicExpressionsByProbing, evaluateConstantSymbolicExpression } from "./symbolicEvaluator.js";

export interface MathVerificationResult {
  status: PhysicsAnswerComparisonStatus;
  kind: "interval" | "set" | "tuple" | "inequality" | "none";
  reason: string;
  matchedRuleIndex?: number;
}

export interface NormalizedInterval {
  low: number; // -Infinity allowed
  high: number; // +Infinity allowed
  lowInclusive: boolean;
  highInclusive: boolean;
}

const EPS = 1e-9;

function stripMathDelimiters(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|bigl|bigr|Bigl|Bigr|displaystyle|textstyle)\b/g, "")
    .replace(/\\(?:quad|qquad|,|;|:|!)/g, " ")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[＋]/g, "+")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/【/g, "[")
    .replace(/】/g, "]")
    .replace(/，/g, ",")
    .replace(/；/g, ";")
    .replace(/\{/g, "{")
    .replace(/\}/g, "}")
    .replace(/\\\{/g, "{")
    .replace(/\\\}/g, "}")
    .trim();
}

function splitTopLevel(input: string, delimiterRegex: RegExp): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "[") depthBracket += 1;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "{") depthBrace += 1;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);

    if (depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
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

/**
 * Evaluates a constant mathematical scalar expression (including fractions, radicals, pi, e, and ±infinity).
 * Returns null if the expression contains unresolved symbolic variables or cannot be parsed.
 */
export function evaluateMathScalar(raw: string): number | null {
  const s = stripMathDelimiters(raw).trim();
  if (!s) return null;

  const compact = s.replace(/\s+/g, "");
  if (/^(?:\+)?(?:\\infty|∞|inf|infinity)$/i.test(compact)) return Infinity;
  if (/^-(?:\\infty|∞|inf|infinity)$/i.test(compact)) return -Infinity;

  // Replace Euler's constant `e` only when standalone (not inside `\exp` or scientific notation)
  const withEuler = s.replace(/(?<![A-Za-z0-9_\\])e(?![A-Za-z0-9_])/g, `(${Math.E})`);
  return evaluateConstantSymbolicExpression(withEuler);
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
    .replace(/\\in\b/g, " in ")
    .replace(/\\mathbb\s*\{R\}/g, "R")
    .replace(/ℝ/g, "R")
    .trim();
}

function parseSingleInequalityClause(raw: string): NormalizedInterval[] | null {
  let s = normalizeInequalityOperators(raw);
  if (!s) return null;

  // Handle universal real set: `R`, `x in R`
  if (/^(?:[A-Za-z]\s+in\s+)?R$/.test(s)) {
    return [{ low: -Infinity, high: Infinity, lowInclusive: false, highInclusive: false }];
  }

  // Handle `x != c`
  const neqMatch = /^[A-Za-z]\s*!=\s*(.+)$/.exec(s) ?? /^(.+)\s*!=\s*[A-Za-z]$/.exec(s);
  if (neqMatch) {
    const val = evaluateMathScalar(neqMatch[1]!);
    if (val === null || !Number.isFinite(val)) return null;
    return [
      { low: -Infinity, high: val, lowInclusive: false, highInclusive: false },
      { low: val, high: Infinity, lowInclusive: false, highInclusive: false }
    ];
  }

  // Handle chained inequality: `a < x <= b` or `b >= x > a`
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
      if (leftVal > rightVal + EPS) return null;
      return [{
        low: leftVal,
        high: rightVal,
        lowInclusive: op1 === "<=" && Number.isFinite(leftVal),
        highInclusive: op2 === "<=" && Number.isFinite(rightVal)
      }];
    }
    if (rightVal > leftVal + EPS) return null;
    return [{
      low: rightVal,
      high: leftVal,
      lowInclusive: op2 === ">=" && Number.isFinite(rightVal),
      highInclusive: op1 === ">=" && Number.isFinite(leftVal)
    }];
  }

  // Handle conjunction: `x > -1 且 x <= 3` / `x > -1 and x <= 3`
  const andParts = splitTopLevel(s, /^(?:且|and|&&|\\land\b)/i);
  if (andParts.length === 2) {
    const first = parseSingleInequalityClause(andParts[0]!);
    const second = parseSingleInequalityClause(andParts[1]!);
    if (first && second && first.length === 1 && second.length === 1) {
      return intersectIntervalPair(first[0]!, second[0]!);
    }
    return null;
  }

  // Handle simple `x op c`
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

  // Handle simple `c op x`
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

  // Handle single equality inside union (e.g. `x = 1` or `x = 2`)
  const eqMatch = /^[A-Za-z]\s*=\s*(.+)$/.exec(s);
  if (eqMatch) {
    const val = evaluateMathScalar(eqMatch[1]!);
    if (val === null || !Number.isFinite(val)) return null;
    return [{ low: val, high: val, lowInclusive: true, highInclusive: true }];
  }

  return null;
}

function intersectIntervalPair(a: NormalizedInterval, b: NormalizedInterval): NormalizedInterval[] | null {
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

function canonicalizeIntervals(rawIntervals: NormalizedInterval[]): NormalizedInterval[] {
  if (rawIntervals.length === 0) return [];
  const sorted = [...rawIntervals].sort((a, b) => {
    if (a.low !== b.low) return a.low - b.low;
    if (a.lowInclusive !== b.lowInclusive) return a.lowInclusive ? -1 : 1;
    if (a.high !== b.high) return a.high - b.high;
    return a.highInclusive ? 1 : -1;
  });

  const merged: NormalizedInterval[] = [sorted[0]!];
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
 * set-builder inequalities (`\{x \mid -1 < x \le 3\}`), or bare inequalities (`-1 < x \le 3`, `x \ge 2`).
 */
export function parseMathIntervalUnion(raw: string): NormalizedInterval[] | null {
  let s = stripMathDelimiters(raw);
  if (!s) return null;

  // Unwrap set-builder notation: `{x | -1 < x <= 3}` or `{x \in R | ...}`
  const setBuilder = /^\{\s*[A-Za-z](?:\s*(?:\\in|∈)\s*(?:\\mathbb\{R\}|ℝ|R))?\s*(?:\||\\mid\b|:)\s*(.+)\s*\}$/.exec(s);
  if (setBuilder) {
    s = setBuilder[1]!.trim();
  }

  // Strip optional leading domain label such as `x \in (-1, 3]`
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
    if (ineq && ineq.length > 0) {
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
): { equal: boolean; reason: string } {
  if (student.length !== reference.length) {
    return {
      equal: false,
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
        reason: `区间第 ${i + 1} 段端点数值不一致`
      };
    }
    if (s.lowInclusive !== r.lowInclusive) {
      return {
        equal: false,
        reason: `区间左端点开闭不一致（学生 ${formatEndpoint(s.low, s.lowInclusive, "low")} vs 参考 ${formatEndpoint(r.low, r.lowInclusive, "low")}）`
      };
    }
    if (s.highInclusive !== r.highInclusive) {
      return {
        equal: false,
        reason: `区间右端点开闭不一致（学生 ${formatEndpoint(s.high, s.highInclusive, "high")} vs 参考 ${formatEndpoint(r.high, r.highInclusive, "high")}）`
      };
    }
  }
  return { equal: true, reason: "数学区间与端点开闭状态完全等价" };
}

/**
 * Parses unordered solution sets such as `{1, -2}`, `\{-2, 1\}`, `x=1 或 x=-2`, `x_1=1, x_2=-2`, `x=\pm 2`.
 */
export function parseMathUnorderedSet(raw: string): string[] | null {
  const s = stripMathDelimiters(raw);
  if (!s) return null;

  // Reject set-builder inequalities (handled by interval parser)
  if (/^\{\s*[A-Za-z].*(?:\||\\mid\b|:)/.test(s)) return null;

  // Form 1: Explicit braces `{a, b, ...}`
  const braceMatch = /^\{(.+)\}$/.exec(s);
  if (braceMatch) {
    const items = splitTopLevel(braceMatch[1]!, /^[,;]/);
    return items.length >= 1 ? items : null;
  }

  // Form 2: `x = \pm a` or `\pm a`
  const pmMatch = /^(?:[A-Za-z](?:_\{?[A-Za-z0-9]+\}?)?\s*=\s*)?(?:\\pm|±)\s*(.+)$/.exec(s);
  if (pmMatch) {
    const mag = pmMatch[1]!.trim();
    if (mag && !/[<>≤≥,;]/.test(mag)) {
      return [mag, `-(${mag})`];
    }
  }

  // Form 3: Explicit multi-root equations or disjunctions (`x=1 或 x=-2`, `x_1=1, x_2=-2`, `1 或 -2`)
  const parts = splitTopLevel(s, /^(?:或|\bor\b|[,;])/i);
  if (parts.length >= 2) {
    // Do not hijack bracketed intervals/tuples like `(-1, 3]` or `(2, -3)`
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

export function compareUnorderedMathSets(studentRaw: readonly string[], referenceRaw: readonly string[]): { equal: boolean; reason: string } {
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
  // Strip optional vector/point prefix: `\vec{a} = (2, -3)`, `a = (2, -3)`, `P(2, -3)`, `P=(2, -3)`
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

export function compareOrderedMathTuples(student: readonly string[], reference: readonly string[]): { equal: boolean; reason: string } {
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

function isLikelyTupleRule(ruleText: string, explicitKind?: MathAnswerKind): boolean {
  if (explicitKind === "tuple") return true;
  if (explicitKind === "interval" || explicitKind === "inequality" || explicitKind === "set") return false;
  const tuple = parseOrderedMathTuple(ruleText);
  if (!tuple) return false;
  if (tuple.hasExplicitTuplePrefix || tuple.elements.length >= 3) return true;
  // If 2-tuple has low >= high (e.g. `(3, -1)` or `(2, 2)`), it cannot be a valid non-empty open interval
  const v0 = evaluateMathScalar(tuple.elements[0]!);
  const v1 = evaluateMathScalar(tuple.elements[1]!);
  if (v0 !== null && v1 !== null && v0 >= v1 - EPS) return true;
  return false;
}

function hasIntervalOrInequalitySignal(text: string): boolean {
  const s = stripMathDelimiters(text);
  return /[\[\]]|\\infty|∞|\\cup|∪|[<>≤≥]|\\(?:le|leq|ge|geq|leqslant|geqslant|neq|ne)\b|\{\s*[A-Za-z].*(?:\||\\mid)/.test(s);
}

/**
 * Deterministic verifier for mathematics structured answers:
 * - Open/closed intervals & inequalities (strictly differentiating `(` vs `[`)
 * - Unordered sets & multi-root answers (`{1, -2}` == `{-2, 1}`)
 * - Ordered coordinate / vector tuples (`(2, -3)` != `(-3, 2)`)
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

    // 1. Ordered tuple check (explicit hint, vector/point prefix, >=3D, or non-interval 2D like `(3, -1)`)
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

    // 2. Unordered set / multi-root check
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
      // Single root written when multi-root set is required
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

    // 3. Interval / inequality check (with strict open/closed endpoint distinction)
    const shouldTryInterval =
      options?.mathAnswerKind === "interval"
      || options?.mathAnswerKind === "inequality"
      || hasIntervalOrInequalitySignal(refText)
      || hasIntervalOrInequalitySignal(trimmed);
    if (shouldTryInterval) {
      const refIntervals = parseMathIntervalUnion(refText);
      if (refIntervals) {
        const stuIntervals = parseMathIntervalUnion(trimmed);
        if (stuIntervals) {
          const cmp = compareIntervalUnions(stuIntervals, refIntervals);
          const kind = /[<>≤≥]|\\(?:le|leq|ge|geq)\b/.test(refText) ? "inequality" : "interval";
          if (cmp.equal) {
            return { status: "equivalent", kind, reason: cmp.reason, matchedRuleIndex: i };
          }
          firstContradiction ??= { status: "contradictory", kind, reason: cmp.reason, matchedRuleIndex: i };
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
  }

  return firstContradiction ?? {
    status: "no_match",
    kind: "none",
    reason: "未识别为数学区间、集合、有序元组或不等式结构，回退至通用符号预检"
  };
}
