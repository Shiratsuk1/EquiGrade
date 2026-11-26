import type { FinalAnswerRule } from "../../shared/types.js";
import type { PhysicsAnswerComparisonStatus } from "../physicsAnswerEquivalence.js";

const VALID_ELEMENTS = new Set([
  "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
  "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar",
  "K", "Ca", "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn", "Ga", "Ge", "As", "Se", "Br", "Kr",
  "Rb", "Sr", "Y", "Zr", "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn", "Sb", "Te", "I", "Xe",
  "Cs", "Ba", "La", "Ce", "Pr", "Nd", "Pm", "Sm", "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb", "Lu",
  "Hf", "Ta", "W", "Re", "Os", "Ir", "Pt", "Au", "Hg", "Tl", "Pb", "Bi", "Po", "At", "Rn",
  "Fr", "Ra", "Ac", "Th", "Pa", "U", "Np", "Pu", "Am", "Cm", "Bk", "Cf", "Es", "Fm", "Md", "No", "Lr",
  "Rf", "Db", "Sg", "Bh", "Hs", "Mt", "Ds", "Rg", "Cn", "Nh", "Fl", "Mc", "Lv", "Ts", "Og"
]);

export interface ParsedChemicalSpecies {
  raw: string;
  coefficient: number;
  canonicalFormula: string;
  atoms: Record<string, number>;
  charge: number;
  state?: "s" | "l" | "g" | "aq";
}

export interface ParsedChemistryEquation {
  reversible: boolean;
  reactants: ParsedChemicalSpecies[];
  products: ParsedChemicalSpecies[];
  leftAtoms: Record<string, number>;
  rightAtoms: Record<string, number>;
  leftCharge: number;
  rightCharge: number;
  atomsBalanced: boolean;
  chargeBalanced: boolean;
  atomImbalances: string[];
}

export interface ChemistryVerificationResult {
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  atomsBalanced?: boolean;
  chargeBalanced?: boolean;
  matchedRuleIndex?: number;
}

const SUBSCRIPT_MAP: Record<string, string> = {
  "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4",
  "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9"
};

const SUPERSCRIPT_MAP: Record<string, string> = {
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
  "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
  "⁺": "+", "⁻": "-"
};

function unwrapCeAndText(raw: string): string {
  let s = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[＋]/g, "+")
    .trim();

  // Convert unicode super/subscripts carefully before stripping wrappers
  s = s
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (seq) => `^{${[...seq].map((c) => SUPERSCRIPT_MAP[c] ?? c).join("")}}`)
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, (seq) => `_${[...seq].map((c) => SUBSCRIPT_MAP[c] ?? c).join("")}`);

  // Unwrap outer \ce{...} if it covers the whole expression
  const ceOuter = /^\\ce\s*\{([\s\S]+)\}$/.exec(s);
  if (ceOuter) {
    s = ceOuter[1]!.trim();
  }
  // Unwrap inline \ce{...} / \mathrm{...} / \text{...} segments
  for (let i = 0; i < 3; i += 1) {
    s = s
      .replace(/\\ce\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, "$1")
      .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1");
  }
  return s.trim();
}

function splitEquationArrow(s: string): { left: string; right: string; reversible: boolean } | null {
  // Check reversible arrows first
  const reversiblePattern = /\\rightleftharpoons(?:\s*\[[^\]]*\])*|\\xrightleftharpoons(?:\s*\[[^\]]*\])*\s*\{[^}]*\}|<=>|<->|⇌|⇄/;
  const revMatch = reversiblePattern.exec(s);
  if (revMatch) {
    return {
      left: s.slice(0, revMatch.index).trim(),
      right: s.slice(revMatch.index + revMatch[0].length).trim(),
      reversible: true
    };
  }

  // Check irreversible arrows / equation signs (including condition decorators)
  const irrevPattern = /\\(?:xrightarrow|xlongequal)(?:\s*\[[^\]]*\])*\s*\{[^}]*\}|\\(?:rightarrow|longrightarrow|to)\b(?:\s*\[[^\]]*\])*|->|=>|→|===|==|=/;
  const irrevMatch = irrevPattern.exec(s);
  if (irrevMatch) {
    return {
      left: s.slice(0, irrevMatch.index).trim(),
      right: s.slice(irrevMatch.index + irrevMatch[0].length).trim(),
      reversible: false
    };
  }

  return null;
}

/**
 * Splits a reaction side on `+` separators that represent distinct species,
 * NOT ion charges such as `Fe^{3+}`, `H+`, `NH4+`, `Cu2+`.
 */
function splitSpeciesOnSide(side: string): string[] {
  const parts: string[] = [];
  let depthBrace = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let start = 0;

  for (let i = 0; i < side.length; i += 1) {
    const ch = side[i]!;
    if (ch === "{") depthBrace += 1;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "[") depthBracket += 1;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);

    if (ch === "+" && depthBrace === 0 && depthParen === 0 && depthBracket === 0) {
      const before = side.slice(start, i);
      const after = side.slice(i + 1);
      // Treat `+` as a species separator ONLY when:
      // 1) preceded by whitespace (e.g. `2H2 + O2` or `H+ + OH-`), OR
      // 2) preceded by a closed charge brace `}` and followed by another species (e.g. `H^{+}+OH^{-}`), OR
      // 3) followed by whitespace and a species (and NOT immediately preceded by `^` or bare ion digit like `Fe2+`)
      const prevChar = i > 0 ? side[i - 1]! : "";
      const nextChar = i + 1 < side.length ? side[i + 1]! : "";
      const isChargeInCaret = prevChar === "^";
      const isBareIonChargeAtEnd =
        !isChargeInCaret
        && /[A-Za-z0-9)\]]/.test(prevChar)
        && (nextChar === "" || /\s/.test(nextChar))
        && /^\s*\+/.test(after);
      const isSpeciesSeparator =
        !isChargeInCaret
        && !isBareIonChargeAtEnd
        && (
          (/\s$/.test(before) && /^\s*\S/.test(after))
          || (prevChar === "}" && /^\s*[0-9A-Za-z[(]/.test(after))
          || (/\s/.test(nextChar) && !/[A-Za-z0-9)\]]$/.test(before))
          || (/[A-Za-z0-9)\]]$/.test(before) && /^[0-9A-Z[(]/.test(after) && !/^\d*[+-]/.test(after))
        );
      if (isSpeciesSeparator) {
        parts.push(before.trim());
        start = i + 1;
      }
    }
  }
  parts.push(side.slice(start).trim());
  return parts.filter(Boolean);
}

function parseFormulaAtomCounts(formula: string): Record<string, number> | null {
  // Handle hydrate / adduct dot notation: `CuSO4·5H2O` or `CuSO4*5H2O`
  const segments = formula.split(/(?:\\cdot\b|[·∙•*])/).map((seg) => seg.trim()).filter(Boolean);
  if (segments.length === 0) return null;

  const total: Record<string, number> = {};

  for (const segment of segments) {
    let seg = segment;
    let segMultiplier = 1;
    const leadNum = /^(\d+)\s*(.+)$/.exec(seg);
    if (leadNum) {
      segMultiplier = Number(leadNum[1]!);
      seg = leadNum[2]!.trim();
    }

    // Pure electron species: `e`
    if (seg === "e") {
      continue;
    }

    const counts = parseSingleSegmentAtoms(seg);
    if (!counts) return null;
    for (const [el, count] of Object.entries(counts)) {
      total[el] = (total[el] ?? 0) + count * segMultiplier;
    }
  }

  return total;
}

function parseSingleSegmentAtoms(seg: string): Record<string, number> | null {
  const stack: Array<Record<string, number>> = [{}];
  let i = 0;

  const readSubscript = (): number => {
    if (i < seg.length && seg[i] === "_") {
      i += 1;
      if (seg[i] === "{") {
        const close = seg.indexOf("}", i + 1);
        if (close < 0) return NaN;
        const numStr = seg.slice(i + 1, close).trim();
        i = close + 1;
        return /^\d+$/.test(numStr) ? Number(numStr) : NaN;
      }
    }
    const m = /^\d+/.exec(seg.slice(i));
    if (!m) return 1;
    i += m[0].length;
    return Number(m[0]);
  };

  while (i < seg.length) {
    const ch = seg[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(" || ch === "[") {
      stack.push({});
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]") {
      if (stack.length <= 1) return null;
      i += 1;
      const mult = readSubscript();
      if (!Number.isFinite(mult) || mult <= 0) return null;
      const group = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      for (const [el, cnt] of Object.entries(group)) {
        parent[el] = (parent[el] ?? 0) + cnt * mult;
      }
      continue;
    }
    if (/[A-Z]/.test(ch)) {
      let sym = ch;
      if (i + 1 < seg.length && /[a-z]/.test(seg[i + 1]!) && VALID_ELEMENTS.has(ch + seg[i + 1]!)) {
        sym = ch + seg[i + 1]!;
        i += 2;
      } else if (VALID_ELEMENTS.has(ch)) {
        i += 1;
      } else {
        return null;
      }
      const mult = readSubscript();
      if (!Number.isFinite(mult) || mult <= 0) return null;
      const top = stack[stack.length - 1]!;
      top[sym] = (top[sym] ?? 0) + mult;
      continue;
    }
    return null;
  }

  if (stack.length !== 1) return null;
  return stack[0]!;
}

function parseChargeToken(token: string): number | null {
  const clean = token.replace(/\s+/g, "");
  if (!clean) return 0;
  if (clean === "+") return 1;
  if (clean === "-") return -1;
  const numSign = /^(\d+)([+-])$/.exec(clean);
  if (numSign) {
    const mag = Number(numSign[1]!);
    return numSign[2] === "+" ? mag : -mag;
  }
  const signNum = /^([+-])(\d+)$/.exec(clean);
  if (signNum) {
    const mag = Number(signNum[2]!);
    return signNum[1] === "+" ? mag : -mag;
  }
  return null;
}

export function parseChemicalSpecies(raw: string): ParsedChemicalSpecies | null {
  let s = raw.trim();
  if (!s) return null;

  // Strip gas/precipitate arrows
  s = s.replace(/\\(?:uparrow|downarrow)\b|[↑↓]/g, "").trim();

  // Extract trailing physical state `(s)`, `(l)`, `(g)`, `(aq)`
  let state: "s" | "l" | "g" | "aq" | undefined;
  const stateMatch = /\(\s*(s|l|g|aq)\s*\)$/.exec(s);
  if (stateMatch) {
    state = stateMatch[1] as "s" | "l" | "g" | "aq";
    s = s.slice(0, stateMatch.index).trim();
  }

  // Extract leading stoichiometric coefficient (integer or fraction `\frac{1}{2}` / `1/2`)
  let coefficient = 1;
  const fracCoeff = /^\\(?:d|t)?frac\s*\{(\d+)\}\s*\{(\d+)\}\s*(.+)$/.exec(s);
  if (fracCoeff) {
    const num = Number(fracCoeff[1]!);
    const den = Number(fracCoeff[2]!);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
    coefficient = num / den;
    s = fracCoeff[3]!.trim();
  } else {
    const slashCoeff = /^(\d+)\s*\/\s*(\d+)\s*(.+)$/.exec(s);
    if (slashCoeff) {
      const num = Number(slashCoeff[1]!);
      const den = Number(slashCoeff[2]!);
      if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
      coefficient = num / den;
      s = slashCoeff[3]!.trim();
    } else {
      const intCoeff = /^(\d+(?:\.\d+)?)\s*(.+)$/.exec(s);
      if (intCoeff) {
        coefficient = Number(intCoeff[1]!);
        s = intCoeff[2]!.trim();
      }
    }
  }
  if (!Number.isFinite(coefficient) || coefficient <= 0 || !s) return null;

  // Extract trailing ionic charge (`^{2+}`, `^-`, `^2+`, or mhchem-style bare `2+`, `3-`, `+`, `-`)
  let charge = 0;
  const caretBracedCharge = /\^\s*\{([^{}]+)\}$/.exec(s);
  if (caretBracedCharge) {
    const parsedCharge = parseChargeToken(caretBracedCharge[1]!);
    if (parsedCharge === null) return null;
    charge = parsedCharge;
    s = s.slice(0, caretBracedCharge.index).trim();
  } else {
    const caretBareCharge = /\^\s*(\d*[+-]|[+-]\d*)$/.exec(s);
    if (caretBareCharge) {
      const parsedCharge = parseChargeToken(caretBareCharge[1]!);
      if (parsedCharge === null) return null;
      charge = parsedCharge;
      s = s.slice(0, caretBareCharge.index).trim();
    } else {
      // Bare mhchem charge suffix like `Fe2+`, `SO4^2-`, `OH-`, `H+`, `e-`
      const bareCharge = /^(.*?)(\d+[+-]|[+-])$/.exec(s);
      if (bareCharge && bareCharge[1]!.trim()) {
        const body = bareCharge[1]!.trim();
        const suffix = bareCharge[2]!;
        const parsedCharge = parseChargeToken(suffix);
        if (parsedCharge !== null) {
          charge = parsedCharge;
          s = body;
        }
      }
    }
  }

  // Handle pure electron `e-`
  if (s === "e" && charge === -1) {
    return {
      raw,
      coefficient,
      canonicalFormula: "e^-",
      atoms: {},
      charge: -1,
      ...(state ? { state } : {})
    };
  }

  const atoms = parseFormulaAtomCounts(s);
  if (!atoms || Object.keys(atoms).length === 0) return null;

  // Canonicalize species key (formula without braces/underscores + charge)
  const cleanFormula = s.replace(/[_{}\s]/g, "");
  const chargeTag = charge === 0 ? "" : charge > 0 ? `^${charge === 1 ? "+" : `${charge}+`}` : `^${charge === -1 ? "-" : `${Math.abs(charge)}-`}`;

  return {
    raw,
    coefficient,
    canonicalFormula: `${cleanFormula}${chargeTag}`,
    atoms,
    charge,
    ...(state ? { state } : {})
  };
}

function sumSideAtomsAndCharge(speciesList: readonly ParsedChemicalSpecies[]): {
  atoms: Record<string, number>;
  charge: number;
} {
  const atoms: Record<string, number> = {};
  let charge = 0;
  for (const sp of speciesList) {
    for (const [el, count] of Object.entries(sp.atoms)) {
      atoms[el] = (atoms[el] ?? 0) + count * sp.coefficient;
    }
    charge += sp.charge * sp.coefficient;
  }
  return { atoms, charge };
}

export function parseChemistryEquation(raw: string): ParsedChemistryEquation | null {
  const cleaned = unwrapCeAndText(raw);
  if (!cleaned) return null;

  const split = splitEquationArrow(cleaned);
  if (!split || !split.left || !split.right) return null;

  const leftParts = splitSpeciesOnSide(split.left);
  const rightParts = splitSpeciesOnSide(split.right);
  if (leftParts.length === 0 || rightParts.length === 0) return null;

  const reactants: ParsedChemicalSpecies[] = [];
  for (const part of leftParts) {
    const parsed = parseChemicalSpecies(part);
    if (!parsed) return null;
    reactants.push(parsed);
  }

  const products: ParsedChemicalSpecies[] = [];
  for (const part of rightParts) {
    const parsed = parseChemicalSpecies(part);
    if (!parsed) return null;
    products.push(parsed);
  }

  const left = sumSideAtomsAndCharge(reactants);
  const right = sumSideAtomsAndCharge(products);
  const allElements = new Set([...Object.keys(left.atoms), ...Object.keys(right.atoms)]);
  const atomImbalances: string[] = [];

  for (const el of [...allElements].sort()) {
    const l = left.atoms[el] ?? 0;
    const r = right.atoms[el] ?? 0;
    if (Math.abs(l - r) > 1e-6) {
      atomImbalances.push(`${el}(左=${l}, 右=${r})`);
    }
  }

  const atomsBalanced = atomImbalances.length === 0;
  const chargeBalanced = Math.abs(left.charge - right.charge) <= 1e-6;

  return {
    reversible: split.reversible,
    reactants,
    products,
    leftAtoms: left.atoms,
    rightAtoms: right.atoms,
    leftCharge: left.charge,
    rightCharge: right.charge,
    atomsBalanced,
    chargeBalanced,
    atomImbalances
  };
}

function compareSideSpecies(
  studentSide: readonly ParsedChemicalSpecies[],
  refSide: readonly ParsedChemicalSpecies[]
): { matched: boolean; ratio?: number; reason: string } {
  if (studentSide.length !== refSide.length) {
    return { matched: false, reason: "物种数量与参考方程式不一致" };
  }
  const refByKey = new Map<string, number>();
  for (const sp of refSide) {
    refByKey.set(sp.canonicalFormula, (refByKey.get(sp.canonicalFormula) ?? 0) + sp.coefficient);
  }
  const stuByKey = new Map<string, number>();
  for (const sp of studentSide) {
    stuByKey.set(sp.canonicalFormula, (stuByKey.get(sp.canonicalFormula) ?? 0) + sp.coefficient);
  }
  if (stuByKey.size !== refByKey.size) {
    return { matched: false, reason: "物质/离子种类与参考方程式不一致" };
  }
  let ratio: number | undefined;
  for (const [key, refCoeff] of refByKey.entries()) {
    const stuCoeff = stuByKey.get(key);
    if (stuCoeff === undefined) {
      return { matched: false, reason: `缺少物种 ${key}` };
    }
    const currRatio = stuCoeff / refCoeff;
    if (ratio === undefined) {
      ratio = currRatio;
    } else if (Math.abs(currRatio - ratio) > 1e-6) {
      return { matched: false, reason: `物种 ${key} 化学计量比与参考方程式不成比例` };
    }
  }
  return { matched: true, ratio, reason: "物种与计量比一致" };
}

export function verifyChemistryEquation(studentRaw: string, referenceRaw: string): ChemistryVerificationResult {
  const stuEq = parseChemistryEquation(studentRaw);
  const refEq = parseChemistryEquation(referenceRaw);
  if (!refEq) {
    return { status: "no_match", reason: "参考答案不是可解析的化学方程式" };
  }
  if (!stuEq) {
    return { status: "contradictory", reason: "学生作答未能解析为合法化学方程式", atomsBalanced: false, chargeBalanced: false };
  }

  if (!stuEq.atomsBalanced) {
    return {
      status: "contradictory",
      reason: `化学方程式原子不守恒（未配平）：${stuEq.atomImbalances.join("、")}`,
      atomsBalanced: false,
      chargeBalanced: stuEq.chargeBalanced
    };
  }
  if (!stuEq.chargeBalanced) {
    return {
      status: "contradictory",
      reason: `离子方程式电荷不守恒（左侧净电荷 ${stuEq.leftCharge} vs 右侧净电荷 ${stuEq.rightCharge}）`,
      atomsBalanced: true,
      chargeBalanced: false
    };
  }
  if (stuEq.reversible !== refEq.reversible) {
    return {
      status: "contradictory",
      reason: refEq.reversible
        ? "参考答案为可逆反应（需使用可逆号 ⇌），学生误写为单向箭头/等号"
        : "参考答案为不可逆反应，学生误写为可逆号 ⇌",
      atomsBalanced: true,
      chargeBalanced: true
    };
  }

  const leftCmp = compareSideSpecies(stuEq.reactants, refEq.reactants);
  if (!leftCmp.matched) {
    return {
      status: "contradictory",
      reason: `反应物不匹配：${leftCmp.reason}`,
      atomsBalanced: true,
      chargeBalanced: true
    };
  }
  const rightCmp = compareSideSpecies(stuEq.products, refEq.products);
  if (!rightCmp.matched) {
    return {
      status: "contradictory",
      reason: `生成物不匹配：${rightCmp.reason}`,
      atomsBalanced: true,
      chargeBalanced: true
    };
  }
  if (leftCmp.ratio !== undefined && rightCmp.ratio !== undefined && Math.abs(leftCmp.ratio - rightCmp.ratio) > 1e-6) {
    return {
      status: "contradictory",
      reason: "左右两侧化学计量比例不一致",
      atomsBalanced: true,
      chargeBalanced: true
    };
  }
  if (leftCmp.ratio !== undefined && Math.abs(leftCmp.ratio - 1) > 1e-6) {
    return {
      status: "contradictory",
      reason: `化学计量系数未化为最简整数比（为参考系数的 ${leftCmp.ratio} 倍）`,
      atomsBalanced: true,
      chargeBalanced: true
    };
  }

  return {
    status: "equivalent",
    reason: "化学方程式原子守恒、电荷守恒且物种与最简计量系数完全等价",
    atomsBalanced: true,
    chargeBalanced: true
  };
}

export function verifyChemistryAnswerAgainstRules(
  studentExpression: string,
  rules: readonly FinalAnswerRule[]
): ChemistryVerificationResult {
  const trimmed = studentExpression.trim();
  if (!trimmed || rules.length === 0) {
    return { status: "no_match", reason: "化学作答或参考答案为空" };
  }

  let firstContradiction: ChemistryVerificationResult | null = null;
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    const refText = rule.expression.trim();
    if (!refText) continue;

    // 1. Reaction equation check
    if (parseChemistryEquation(refText)) {
      const res = verifyChemistryEquation(trimmed, refText);
      if (res.status === "equivalent") {
        return { ...res, matchedRuleIndex: i };
      }
      if (res.status === "contradictory") {
        firstContradiction ??= { ...res, matchedRuleIndex: i };
      }
      continue;
    }

    // 2. Standalone chemical formula / ion check (strict case-sensitive: `Co` != `CO`)
    const refSpecies = parseChemicalSpecies(unwrapCeAndText(refText));
    if (refSpecies) {
      const stuSpecies = parseChemicalSpecies(unwrapCeAndText(trimmed));
      if (stuSpecies && stuSpecies.canonicalFormula === refSpecies.canonicalFormula && Math.abs(stuSpecies.coefficient - refSpecies.coefficient) <= 1e-6) {
        return {
          status: "equivalent",
          reason: `化学式与参考答案 ${refText} 严格匹配`,
          atomsBalanced: true,
          chargeBalanced: true,
          matchedRuleIndex: i
        };
      }
      if (stuSpecies) {
        firstContradiction ??= {
          status: "contradictory",
          reason: `化学式 ${stuSpecies.canonicalFormula} 与参考答案 ${refSpecies.canonicalFormula} 不一致`,
          matchedRuleIndex: i
        };
      }
    }
  }

  return firstContradiction ?? {
    status: "no_match",
    reason: "未识别为化学方程式或化学式结构"
  };
}

export interface ExtendedChoiceBooleanResult {
  kind: "choice" | "boolean";
  canonical: string;
}

/**
 * Normalizes extended choice letters (`A-G`, e.g. English 7-choose-5 or multi-choice)
 * and boolean true/false answers (`T/F`, `True/False`, `对/错`, `✓/✗`).
 */
export function normalizeExtendedChoiceOrBoolean(
  raw: string,
  options?: { choiceDomainPattern?: string; allowExtendedChoiceG?: boolean }
): ExtendedChoiceBooleanResult | null {
  const trimmed = raw
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .trim();
  if (!trimmed) return null;

  const upper = trimmed.toUpperCase();

  // Boolean domain (`T/F`, `True/False`, `对/错`, `正确/错误`, `✓/✗`, `√/×`)
  if (/^(?:T|TRUE|对|正确|✓|✔|√)$/.test(upper)) {
    return { kind: "boolean", canonical: "T" };
  }
  if (/^(?:F|FALSE|错|错误|✗|✘|×)$/.test(upper)) {
    // Note: bare single letter `F` can also be a choice option when choice pattern includes F;
    // callers disambiguate using the reference rule's domain.
    return { kind: "boolean", canonical: "F" };
  }

  // Choice domain: custom regex or extended `[A-G]{1,7}`
  if (options?.choiceDomainPattern) {
    try {
      const pattern = new RegExp(options.choiceDomainPattern, "i");
      if (pattern.test(upper)) {
        const canonical = /^[A-Z]+$/.test(upper)
          ? [...new Set(upper.split(""))].sort().join("")
          : upper;
        return { kind: "choice", canonical };
      }
    } catch {
      // Fall through to safe default
    }
  }

  const maxRegex = options?.allowExtendedChoiceG ? /^[A-G]{1,7}$/ : /^[A-F]{1,6}$/;
  if (maxRegex.test(upper)) {
    return {
      kind: "choice",
      canonical: [...new Set(upper.split(""))].sort().join("")
    };
  }

  return null;
}

export function verifyExtendedChoiceOrBooleanAgainstRules(
  studentExpression: string,
  rules: readonly FinalAnswerRule[],
  options?: { choiceDomainPattern?: string; allowExtendedChoiceG?: boolean }
): { status: PhysicsAnswerComparisonStatus; reason: string; matchedRuleIndex?: number } | null {
  const cleanedStudent = studentExpression
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .trim();
  if (!cleanedStudent || rules.length === 0) return null;

  // Detect whether reference rules are boolean T/F domain
  const isBooleanRule = (expr: string): "T" | "F" | null => {
    const u = expr.normalize("NFKC").replace(/[\s.。()（）[\]{}$\\]/g, "").toUpperCase();
    if (/^(?:T|TRUE|对|正确|✓|✔|√)$/.test(u)) return "T";
    if (/^(?:F|FALSE|错|错误|✗|✘|×)$/.test(u)) return "F";
    return null;
  };

  const refBooleans = rules.map((r) => isBooleanRule(r.expression));
  const looksLikeBooleanDomain =
    refBooleans.every((b) => b !== null)
    && (
      refBooleans.includes("T")
      || /^(?:TRUE|FALSE|对|错|正确|错误|✓|✔|√|✗|✘|×)$/i.test(rules[0]!.expression.trim())
      || Boolean(options?.choiceDomainPattern && /T\|F|TRUE\|FALSE|对\|错/i.test(options.choiceDomainPattern))
    );

  if (looksLikeBooleanDomain) {
    const stuBool = isBooleanRule(cleanedStudent);
    if (!stuBool) {
      return { status: "contradictory", reason: `判断题作答 "${studentExpression.trim()}" 不在 T/F 合法域内` };
    }
    const idx = refBooleans.findIndex((b) => b === stuBool);
    if (idx >= 0) {
      return { status: "equivalent", reason: `判断题作答 (${stuBool}) 与参考答案一致`, matchedRuleIndex: idx };
    }
    return { status: "contradictory", reason: `判断题作答 (${stuBool}) 与参考答案 (${refBooleans[0]}) 相反` };
  }

  // Extended choice domain (`A-G` or custom `choiceDomainPattern`)
  const allowG = Boolean(options?.allowExtendedChoiceG || (options?.choiceDomainPattern && /G/i.test(options.choiceDomainPattern)));
  const normalizeChoice = (expr: string): string | null => {
    const u = expr.normalize("NFKC").replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "").toUpperCase();
    if (!u) return null;
    if (options?.choiceDomainPattern) {
      try {
        if (!new RegExp(options.choiceDomainPattern, "i").test(u)) return null;
        return /^[A-Z]+$/.test(u) ? [...new Set(u.split(""))].sort().join("") : u;
      } catch {
        // Fallback below
      }
    }
    const pat = allowG ? /^[A-G]{1,7}$/ : /^[A-F]{1,6}$/;
    if (!pat.test(u)) return null;
    return [...new Set(u.split(""))].sort().join("");
  };

  const refChoices = rules.map((r) => normalizeChoice(r.expression));
  if (refChoices.every((c) => c !== null)) {
    const stuChoice = normalizeChoice(cleanedStudent);
    if (!stuChoice) return null;
    const idx = refChoices.findIndex((c) => c === stuChoice);
    if (idx >= 0) {
      return { status: "equivalent", reason: `选项集合 (${stuChoice}) 与参考答案完全一致`, matchedRuleIndex: idx };
    }
    return { status: "contradictory", reason: `选项集合 (${stuChoice}) 与参考答案 (${refChoices[0]}) 不一致` };
  }

  return null;
}
