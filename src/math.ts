import { decodeSafeLatexTokens } from "../shared/formulaProtocol";
import {
  buildReadableFallbackText,
  isLikelyFormula,
  normalizeLatex,
  readBalancedGroup,
  renderFormulaResult as renderFormulaResultUncached,
  type FormulaRenderResult
} from "../shared/formulaNormalizer";

export { buildReadableFallbackText, isLikelyFormula, normalizeLatex };
export type { FormulaRenderResult };

const FORMULA_HTML_CACHE_LIMIT = 1024;
const formulaResultCache = new Map<string, FormulaRenderResult>();

export function renderFormulaResult(value: string, displayMode = false): FormulaRenderResult {
  const safeValue = typeof value === "string" ? value : "";
  const cacheKey = `${displayMode ? "1" : "0"}\u0000${safeValue}`;
  if (formulaResultCache.has(cacheKey)) {
    const cached = formulaResultCache.get(cacheKey)!;
    formulaResultCache.delete(cacheKey);
    formulaResultCache.set(cacheKey, cached);
    return cached;
  }
  const rendered = renderFormulaResultUncached(safeValue, {
    displayMode,
    output: "htmlAndMathml"
  });
  formulaResultCache.set(cacheKey, rendered);
  if (formulaResultCache.size > FORMULA_HTML_CACHE_LIMIT) {
    const oldestKey = formulaResultCache.keys().next().value;
    if (oldestKey !== undefined) {
      formulaResultCache.delete(oldestKey);
    }
  }
  return rendered;
}

export function renderFormulaHtml(value: string, displayMode = false): string | null {
  return renderFormulaResult(value, displayMode).html;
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
