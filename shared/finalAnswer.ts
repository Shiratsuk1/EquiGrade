import { decodeSafeLatexTokens } from "./formulaProtocol.js";

export interface CombineFinalAnswerOptions {
  format?: "plain" | "latex";
}

function stripOuterUnitWrapper(raw: string): string {
  let out = raw.trim().replace(/^\$+|\$+$/g, "").trim();
  const wrapped = /^\\(?:mathrm|text|textrm|rm)\s*\{((?:[^{}]|\{[^{}]*\})*)\}$/.exec(out);
  if (wrapped) {
    out = wrapped[1]!.trim();
  }
  return out;
}

function normalizeUnitSurface(value: string): string {
  let out = decodeSafeLatexTokens(value)
    .replaceAll("⁻¹", "^-1")
    .replaceAll("⁻²", "^-2")
    .replaceAll("⁻³", "^-3")
    .replaceAll("²", "^2")
    .replaceAll("³", "^3")
    .replaceAll("⁰", "^0")
    .replaceAll("¹", "^1")
    .replaceAll("⁴", "^4")
    .replaceAll("⁵", "^5")
    .replaceAll("⁶", "^6")
    .replaceAll("⁷", "^7")
    .replaceAll("⁸", "^8")
    .replaceAll("⁹", "^9");

  // Unwrap \mathrm{...} / \text{...} / \textrm{...} / \rm{...} while preserving inner characters
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(/\\(?:mathrm|text|textrm|rm)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, "$1");
    if (next === out) break;
    out = next;
  }

  return out
    .replace(/\^\{([+-]?[A-Za-z0-9]+)\}/g, "^$1")
    .replace(/\\[,;!\s]+/g, "")
    .replace(/[\s$]+/g, "");
}

function hasTrailingUnit(cleanExpression: string, bareUnit: string): boolean {
  const expectedUnit = normalizeUnitSurface(bareUnit);
  if (!expectedUnit) return false;

  // 1. Explicit trailing LaTeX unit wrapper like `3mg\;\mathrm{N}` or `a_1=6\mathrm{m/s^{2}}`
  const explicitWrappedMatch = /\\(?:mathrm|text|textrm|rm)\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\$?$/.exec(cleanExpression);
  if (explicitWrappedMatch) {
    const wrappedInner = normalizeUnitSurface(explicitWrappedMatch[1]!);
    if (wrappedInner === expectedUnit) {
      const beforeWrapped = cleanExpression
        .slice(0, explicitWrappedMatch.index)
        .replace(/(?:\\[,;!\s]+|\s+)+$/, "");
      if (beforeWrapped.length > 0 && !/[_/\\]$/.test(beforeWrapped)) {
        return true;
      }
    }
  }

  // 2. Plain / un-wrapped suffix check with strict boundary guard:
  //    Never treat `10cm` as ending with `m`, `3mg` as ending with `g`,
  //    `F_N` as ending with `N`, or `2\pi r/T` as ending with `T`.
  const normExpr = normalizeUnitSurface(cleanExpression);
  if (normExpr.length <= expectedUnit.length || !normExpr.endsWith(expectedUnit)) {
    return false;
  }
  const before = normExpr.slice(0, normExpr.length - expectedUnit.length);
  return /[\d.)}\]]$/.test(before);
}

/**
 * Combines a rubric expression and optional unit without duplicating a unit already present.
 * Uses strict boundary checks so symbolic suffixes (`10cm`, `3mg`, `F_N`, `2\pi r/T`) are never
 * mistaken for an existing unit.
 */
export function combineFinalAnswerExpression(
  expression: string,
  unit?: string,
  options: CombineFinalAnswerOptions = {}
): string {
  const cleanExpression = decodeSafeLatexTokens(expression).trim();
  const cleanUnit = decodeSafeLatexTokens(unit ?? "").trim();
  if (!cleanUnit) return cleanExpression;

  const bareUnit = stripOuterUnitWrapper(cleanUnit);
  if (!bareUnit) return cleanExpression;

  if (hasTrailingUnit(cleanExpression, bareUnit)) {
    return cleanExpression;
  }

  if (options.format === "latex") {
    return `${cleanExpression}\\;\\mathrm{${bareUnit}}`;
  }
  return `${cleanExpression} ${cleanUnit}`.trim();
}

export function combineFinalAnswerTexts(
  answers: Array<{ expression: string; unit?: string }>,
  options?: CombineFinalAnswerOptions
): string[] {
  return answers
    .map((answer) => combineFinalAnswerExpression(answer.expression, answer.unit, options))
    .filter(Boolean);
}
