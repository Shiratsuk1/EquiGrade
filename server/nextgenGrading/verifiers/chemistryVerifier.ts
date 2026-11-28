import type { FinalAnswerRule, NextGenConflictTrigger } from "../../../shared/types.js";
import type { PhysicsAnswerComparisonStatus } from "../../physicsAnswerEquivalence.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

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

/**
 * Case-sensitive element vs compound disambiguation pairs (e.g. `Co` cobalt vs `CO` carbon monoxide).
 */
const CASE_SENSITIVE_FORMULA_PAIRS: ReadonlyArray<{ upper: string; mixed: string; desc: string }> = [
  { upper: "CO", mixed: "Co", desc: "CO(一氧化碳) 与 Co(钴)" },
  { upper: "HF", mixed: "Hf", desc: "HF(氟化氢) 与 Hf(铪)" },
  { upper: "NO", mixed: "No", desc: "NO(一氧化氮) 与 No(锘)" },
  { upper: "OS", mixed: "Os", desc: "OS 与 Os(锇)" },
  { upper: "CS", mixed: "Cs", desc: "CS 与 Cs(铯)" },
  { upper: "SI", mixed: "Si", desc: "SI 与 Si(硅)" },
  { upper: "PO", mixed: "Po", desc: "PO 与 Po(钋)" },
  { upper: "CL", mixed: "Cl", desc: "CL(非法元素写法) 与 Cl(氯)" },
  { upper: "FE", mixed: "Fe", desc: "FE(非法元素写法) 与 Fe(铁)" },
  { upper: "NA", mixed: "Na", desc: "NA(非法元素写法) 与 Na(钠)" },
  { upper: "MG", mixed: "Mg", desc: "MG(非法元素写法) 与 Mg(镁)" },
  { upper: "AL", mixed: "Al", desc: "AL(非法元素写法) 与 Al(铝)" },
  { upper: "CA", mixed: "Ca", desc: "CA(非法元素写法) 与 Ca(钙)" },
  { upper: "CU", mixed: "Cu", desc: "CU(非法元素写法) 与 Cu(铜)" },
  { upper: "ZN", mixed: "Zn", desc: "ZN(非法元素写法) 与 Zn(锌)" },
  { upper: "MN", mixed: "Mn", desc: "MN(非法元素写法) 与 Mn(锰)" },
  { upper: "BA", mixed: "Ba", desc: "BA(非法元素写法) 与 Ba(钡)" },
  { upper: "AG", mixed: "Ag", desc: "AG(非法元素写法) 与 Ag(银)" },
  { upper: "BR", mixed: "Br", desc: "BR(非法元素写法) 与 Br(溴)" }
];

export interface ChemistryConfusableTypoEntry {
  correct: string;
  wrongForms: readonly string[];
  category: "organic" | "inorganic" | "apparatus" | "operation" | "concept";
}

/**
 * Curriculum-wide high-frequency chemistry confusable typo veto dictionary.
 * Zero-tolerance: if the reference answer contains `correct` and the student writes any of `wrongForms`,
 * the blank is deterministically vetoed (`contradictory`) to prevent VLM semantic washout.
 */
export const CHEMISTRY_CONFUSABLE_TYPO_DICT: readonly ChemistryConfusableTypoEntry[] = [
  // Organic terminology & functional groups
  { correct: "酯化", wrongForms: ["脂化", "旨化", "指化"], category: "organic" },
  { correct: "酯基", wrongForms: ["脂基", "旨基"], category: "organic" },
  { correct: "乙酸乙酯", wrongForms: ["乙酸乙脂", "已酸乙酯", "已酸乙脂"], category: "organic" },
  { correct: "酯", wrongForms: ["脂"], category: "organic" },
  { correct: "苯", wrongForms: ["笨", "本"], category: "organic" },
  { correct: "醛基", wrongForms: ["全基", "酸基", "酸机"], category: "organic" },
  { correct: "乙醛", wrongForms: ["乙全", "已醛", "乙权"], category: "organic" },
  { correct: "甲醛", wrongForms: ["甲全", "甲权"], category: "organic" },
  { correct: "羧基", wrongForms: ["酸基", "梭基", "俊基", "骏基"], category: "organic" },
  { correct: "羟基", wrongForms: ["羟机", "轻基", "经基", "氢氧基"], category: "organic" },
  { correct: "羰基", wrongForms: ["碳基", "炭基", "糖基"], category: "organic" },
  { correct: "醚键", wrongForms: ["迷键", "谜键", "米键"], category: "organic" },
  { correct: "碳碳双键", wrongForms: ["炭炭双键", "碳碳双建"], category: "organic" },
  { correct: "碳碳三键", wrongForms: ["炭炭三键", "碳碳三建", "碳碳叁建"], category: "organic" },
  { correct: "加成反应", wrongForms: ["家成反应", "加城反应"], category: "organic" },
  { correct: "取代反应", wrongForms: ["取带反应", "取待反应"], category: "organic" },
  { correct: "消去反应", wrongForms: ["削去反应", "消取反应", "硝去反应"], category: "organic" },
  { correct: "缩聚反应", wrongForms: ["缩具反应", "宿聚反应"], category: "organic" },
  { correct: "银镜反应", wrongForms: ["银境反应", "银静反应"], category: "organic" },
  { correct: "酰胺基", wrongForms: ["酰氨", "洗胺基"], category: "organic" },
  { correct: "烯烃", wrongForms: ["稀烃", "烯经", "稀经"], category: "organic" },
  { correct: "炔烃", wrongForms: ["缺烃", "决烃", "炔经"], category: "organic" },
  { correct: "烷烃", wrongForms: ["完烃", "院烃", "烷经"], category: "organic" },
  { correct: "同分异构体", wrongForms: ["同分异构提", "同分已构体"], category: "organic" },

  // Inorganic substances & indicators
  { correct: "铵盐", wrongForms: ["氨盐", "安盐"], category: "inorganic" },
  { correct: "铵根", wrongForms: ["氨根", "安根"], category: "inorganic" },
  { correct: "氯化铵", wrongForms: ["氯化氨", "绿化铵", "绿化氨"], category: "inorganic" },
  { correct: "碳酸氢铵", wrongForms: ["碳酸氢氨", "炭酸化铵"], category: "inorganic" },
  { correct: "硫酸铵", wrongForms: ["硫酸氨"], category: "inorganic" },
  { correct: "氨气", wrongForms: ["铵气", "安气"], category: "inorganic" },
  { correct: "氨水", wrongForms: ["铵水", "安水"], category: "inorganic" },
  { correct: "酚酞", wrongForms: ["份酞", "酚肽", "粉酞", "分酞", "芬酞", "酚太"], category: "inorganic" },
  { correct: "溴水", wrongForms: ["臭水", "嗅水"], category: "inorganic" },
  { correct: "液溴", wrongForms: ["液臭", "夜溴"], category: "inorganic" },
  { correct: "溴化银", wrongForms: ["臭化银", "嗅化银"], category: "inorganic" },
  { correct: "高锰酸钾", wrongForms: ["高猛酸钾", "高锰酸甲", "高猛酸甲"], category: "inorganic" },
  { correct: "重铬酸钾", wrongForms: ["重格酸钾", "重铬酸甲"], category: "inorganic" },
  { correct: "活性炭", wrongForms: ["活性碳"], category: "inorganic" },
  { correct: "硅酸", wrongForms: ["桂酸", "贵酸"], category: "inorganic" },
  { correct: "二氧化硅", wrongForms: ["二氧化桂", "二氧化贵"], category: "inorganic" },
  { correct: "氯气", wrongForms: ["绿气", "录气"], category: "inorganic" },
  { correct: "钠", wrongForms: ["纳", "呐"], category: "inorganic" },
  { correct: "镁", wrongForms: ["美", "煤"], category: "inorganic" },
  { correct: "钡", wrongForms: ["贝", "倍"], category: "inorganic" },
  { correct: "蓝色", wrongForms: ["兰色", "篮色"], category: "inorganic" },
  { correct: "褪色", wrongForms: ["退色", "腿色"], category: "inorganic" },

  // Apparatus & glassware
  { correct: "坩埚", wrongForms: ["甘锅", "坩锅", "甘埚", "柑埚", "钳埚"], category: "apparatus" },
  { correct: "长颈漏斗", wrongForms: ["长劲漏斗", "长径漏斗", "长颈露斗", "长颈陋斗"], category: "apparatus" },
  { correct: "分液漏斗", wrongForms: ["分夜漏斗", "分液露斗", "分液陋斗"], category: "apparatus" },
  { correct: "锥形瓶", wrongForms: ["椎形瓶", "推形瓶", "雏形瓶", "维形瓶"], category: "apparatus" },
  { correct: "研钵", wrongForms: ["研体", "研林", "研本", "言钵"], category: "apparatus" },
  { correct: "石棉网", wrongForms: ["石绵网", "石锦网"], category: "apparatus" },
  { correct: "冷凝管", wrongForms: ["冷疑管", "拎凝管"], category: "apparatus" },
  { correct: "球形冷凝管", wrongForms: ["求形冷凝管", "球型冷凝管"], category: "apparatus" },
  { correct: "酸式滴定管", wrongForms: ["酸式底定管", "酸氏滴定管"], category: "apparatus" },
  { correct: "碱式滴定管", wrongForms: ["减式滴定管", "捡式滴定管", "碱氏滴定管"], category: "apparatus" },
  { correct: "布氏漏斗", wrongForms: ["步氏漏斗", "布式漏斗"], category: "apparatus" },
  { correct: "三颈烧瓶", wrongForms: ["三劲烧瓶", "三径烧瓶"], category: "apparatus" },
  { correct: "容量瓶", wrongForms: ["溶量瓶", "熔量瓶"], category: "apparatus" },

  // Operations & concepts
  { correct: "蒸馏", wrongForms: ["蒸溜", "蒸留", "争馏"], category: "operation" },
  { correct: "分馏", wrongForms: ["分溜", "分留"], category: "operation" },
  { correct: "萃取", wrongForms: ["萃聚", "卒取", "萃去", "碎取"], category: "operation" },
  { correct: "渗析", wrongForms: ["渗折", "参析", "甚析"], category: "operation" },
  { correct: "盐析", wrongForms: ["盐折", "言析"], category: "operation" },
  { correct: "过滤", wrongForms: ["过虑", "过绿"], category: "operation" },
  { correct: "灼烧", wrongForms: ["约烧", "酌烧", "着烧"], category: "operation" },
  { correct: "熔融", wrongForms: ["溶融", "容融", "熔溶"], category: "operation" },
  { correct: "溶解", wrongForms: ["融解", "容解"], category: "operation" },
  { correct: "焰色试验", wrongForms: ["烟色试验", "炎色试验", "验色试验"], category: "operation" },
  { correct: "焰色反应", wrongForms: ["烟色反应", "炎色反应", "验色反应"], category: "operation" },
  { correct: "催化剂", wrongForms: ["推化剂", "催话剂", "摧化剂"], category: "concept" },
  { correct: "原电池", wrongForms: ["园电池", "源电池"], category: "concept" },
  { correct: "电解池", wrongForms: ["电介池", "电节池"], category: "concept" },
  { correct: "中和反应", wrongForms: ["中合反应"], category: "concept" },
  { correct: "饱和", wrongForms: ["抱和", "保和"], category: "concept" },
  { correct: "漂白", wrongForms: ["飘白", "票白"], category: "concept" }
];

export interface ParsedChemicalSpecies {
  raw: string;
  coefficient: number;
  canonicalFormula: string;
  atoms: Record<string, number>;
  charge: number;
  state?: "s" | "l" | "g" | "aq";
  gasArrow: boolean;
  precipitateArrow: boolean;
}

export interface ParsedEnthalpyChange {
  raw: string;
  valueKjPerMol: number;
  hasExplicitSign: boolean;
  hasPerMolUnit: boolean;
  unitRaw: string;
}

export interface ParsedChemistryEquation {
  reversible: boolean;
  arrowRaw: string;
  conditions: string[];
  reactants: ParsedChemicalSpecies[];
  products: ParsedChemicalSpecies[];
  leftAtoms: Record<string, number>;
  rightAtoms: Record<string, number>;
  leftCharge: number;
  rightCharge: number;
  atomsBalanced: boolean;
  chargeBalanced: boolean;
  atomImbalances: string[];
  enthalpy?: ParsedEnthalpyChange;
  hasAllAggregationStates: boolean;
}

export interface ChemistryTypoVetoResult {
  vetoed: boolean;
  matchedCorrect?: string;
  matchedWrong?: string;
  reason?: string;
}

export interface OrganicStructureAuditResult {
  valid: boolean;
  valenceViolations: string[];
  orientationViolations: string[];
  missingDiagramFeatures: string[];
  reason: string;
}

export interface ChemistryVerificationResult {
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  atomsBalanced?: boolean;
  chargeBalanced?: boolean;
  conditionsMatched?: boolean;
  gasPrecipitateMatched?: boolean;
  thermochemicalMatched?: boolean;
  typoVetoed?: boolean;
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
    .replace(/\\(?:quad|qquad|,|;|:|!)/g, " ")
    .trim();

  // Convert unicode super/subscripts carefully before stripping wrappers
  s = s
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (seq) => `^{${[...seq].map((c) => SUPERSCRIPT_MAP[c] ?? c).join("")}}`)
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, (seq) => `_${[...seq].map((c) => SUBSCRIPT_MAP[c] ?? c).join("")}`);

  const ceOuter = /^\\ce\s*\{([\s\S]+)\}$/.exec(s);
  if (ceOuter) {
    s = ceOuter[1]!.trim();
  }
  for (let i = 0; i < 3; i += 1) {
    s = s
      .replace(/\\ce\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, "$1")
      .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1");
  }
  return s.trim();
}

/**
 * Extracts trailing thermochemical enthalpy change `\Delta H = -571.6 kJ/mol` (or `ΔH = +180 kJ·mol^{-1}`).
 */
export function extractEnthalpyClause(raw: string): { equationBody: string; enthalpy?: ParsedEnthalpyChange } {
  const s = unwrapCeAndText(raw);
  const deltaHPattern = /(?:[;；,，\s]+)(?:\\Delta|Δ|△)\s*H(?:\s*_\s*\{?[A-Za-z0-9]+\}?)?\s*=\s*([+-]?)\s*(\d+(?:\.\d+)?)\s*(.*)$/i;
  const match = deltaHPattern.exec(s);
  if (!match) {
    return { equationBody: s };
  }

  const equationBody = s.slice(0, match.index).replace(/[;；,，\s]+$/, "").trim();
  const signStr = match[1] ?? "";
  const mag = Number(match[2]!);
  const unitRaw = (match[3] ?? "").trim();

  if (!Number.isFinite(mag)) {
    return { equationBody: s };
  }

  const hasExplicitSign = signStr === "+" || signStr === "-";
  const signedVal = signStr === "-" ? -mag : mag;

  const compactUnit = unitRaw
    .replace(/\\(?:cdot|times)\b/g, "·")
    .replace(/\s+/g, "")
    .replace(/[{}^]/g, "");

  const hasKj = /^kJ/i.test(compactUnit);
  const hasJOnly = /^J/i.test(compactUnit) && !hasKj;
  const hasPerMolUnit = /(?:\/mol|mol-1|·mol-1|∙mol-1)/i.test(compactUnit);

  let valueKjPerMol = signedVal;
  if (hasJOnly) {
    valueKjPerMol = signedVal / 1000;
  }

  return {
    equationBody,
    enthalpy: {
      raw: match[0].trim(),
      valueKjPerMol,
      hasExplicitSign,
      hasPerMolUnit: hasPerMolUnit && (hasKj || hasJOnly),
      unitRaw
    }
  };
}

function normalizeConditionTokens(rawConditions: string[]): string[] {
  const tokens: string[] = [];
  for (const raw of rawConditions) {
    const cleaned = raw
      .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\\Delta\b|\\triangle\b|△|Δ/g, "加热")
      .trim();
    if (!cleaned) continue;

    const pieces = cleaned.split(/[,，、;；\s+]+/).map((p) => p.trim()).filter(Boolean);
    for (const p of pieces) {
      if (p === "高温高压") {
        tokens.push("high_temp", "high_pressure");
      } else if (/^(?:加热|微热|水浴加热|Δ|△)$/.test(p)) {
        tokens.push(p === "水浴加热" ? "water_bath_heat" : "heat");
      } else if (/^高温$/.test(p)) {
        tokens.push("high_temp");
      } else if (/^高压$/.test(p)) {
        tokens.push("high_pressure");
      } else if (/^(?:点燃|燃烧)$/.test(p)) {
        tokens.push("ignite");
      } else if (/^(?:通电|电解)$/.test(p)) {
        tokens.push("electrolysis");
      } else if (/^光照$/.test(p)) {
        tokens.push("light");
      } else if (/^放电$/.test(p)) {
        tokens.push("discharge");
      } else if (/^催化剂$/.test(p)) {
        tokens.push("catalyst");
      } else {
        tokens.push(p.toLowerCase());
      }
    }
  }
  return [...new Set(tokens)].sort();
}

function splitEquationArrow(s: string): {
  left: string;
  right: string;
  reversible: boolean;
  arrowRaw: string;
  conditions: string[];
} | null {
  // Reversible arrows with optional conditions (e.g. `\xrightleftharpoons[below]{above}`, `<=>[above][below]`, `⇌(条件)`)
  const reversiblePatterns: Array<{ regex: RegExp; extractConds: (m: RegExpExecArray) => string[] }> = [
    {
      regex: /\\xrightleftharpoons(?:\s*\[([^\]]*)\])?\s*\{([^}]*)\}/,
      extractConds: (m) => [m[1] ?? "", m[2] ?? ""]
    },
    {
      regex: /(?:\\rightleftharpoons|<=>|<->|⇌|⇄)(?:\[([^\]]*)\])?(?:\[([^\]]*)\])?(?:\s*[（(]\s*([^）)]+)\s*[）)])?/,
      extractConds: (m) => [m[1] ?? "", m[2] ?? "", m[3] ?? ""]
    }
  ];

  for (const { regex, extractConds } of reversiblePatterns) {
    const m = regex.exec(s);
    if (m) {
      return {
        left: s.slice(0, m.index).trim(),
        right: s.slice(m.index + m[0].length).trim(),
        reversible: true,
        arrowRaw: m[0],
        conditions: normalizeConditionTokens(extractConds(m))
      };
    }
  }

  // Irreversible arrows / equals with optional conditions
  // Note: `[cond]` is only matched when directly attached (no space) to an arrow (`->[cond]` / `\rightarrow[cond]`),
  // never after `= ` so coordination complex products like `= [Al(OH)4]-` are never swallowed as conditions.
  const irrevPatterns: Array<{ regex: RegExp; extractConds: (m: RegExpExecArray) => string[] }> = [
    {
      regex: /\\(?:xrightarrow|xlongequal)(?:\s*\[([^\]]*)\])?\s*\{([^}]*)\}/,
      extractConds: (m) => [m[1] ?? "", m[2] ?? ""]
    },
    {
      regex: /\\overset\s*\{([^}]*)\}\s*\{(?:===|==|=|\\rightarrow|\\longrightarrow|→)\}/,
      extractConds: (m) => [m[1] ?? ""]
    },
    {
      regex: /(?:\\rightarrow\b|\\longrightarrow\b|\\to\b|->|=>|→)(?:\[([^\]]*)\])?(?:\[([^\]]*)\])?(?:\s*[（(]\s*([^）)]+)\s*[）)])?/,
      extractConds: (m) => {
        const paren = m[3] ?? "";
        const validParen = /^(?:s|l|g|aq)$/i.test(paren.trim()) ? "" : paren;
        return [m[1] ?? "", m[2] ?? "", validParen];
      }
    },
    {
      regex: /(?:===|==|=)(?:\s*[（(]\s*([^）)]+)\s*[）)])?/,
      extractConds: (m) => {
        const paren = m[1] ?? "";
        const validParen = /^(?:s|l|g|aq)$/i.test(paren.trim()) ? "" : paren;
        return [validParen];
      }
    }
  ];

  for (const { regex, extractConds } of irrevPatterns) {
    const m = regex.exec(s);
    if (m) {
      let consumedLen = m[0].length;
      const conds = extractConds(m);
      const parenRaw = m[3] ?? (m.length === 2 ? m[1] : undefined);
      // If `(` matched a state marker like `(g)` immediately after `=`, don't consume it
      if (parenRaw && /^(?:s|l|g|aq)$/i.test(parenRaw.trim())) {
        const parenIdx = m[0].lastIndexOf("(");
        if (parenIdx > 0) consumedLen = parenIdx;
      }
      return {
        left: s.slice(0, m.index).trim(),
        right: s.slice(m.index + consumedLen).trim(),
        reversible: false,
        arrowRaw: s.slice(m.index, m.index + consumedLen),
        conditions: normalizeConditionTokens(conds)
      };
    }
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
    if (seg === "e") continue;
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

  // Detect gas / precipitate markers before stripping
  const gasArrow = /\\uparrow\b|↑/.test(s);
  const precipitateArrow = /\\downarrow\b|↓/.test(s);
  s = s.replace(/\\(?:uparrow|downarrow)\b|[↑↓]/g, "").trim();

  // Extract trailing physical state `(s)`, `(l)`, `(g)`, `(aq)`
  let state: "s" | "l" | "g" | "aq" | undefined;
  const stateMatch = /\(\s*(s|l|g|aq)\s*\)$/.exec(s);
  if (stateMatch) {
    state = stateMatch[1] as "s" | "l" | "g" | "aq";
    s = s.slice(0, stateMatch.index).trim();
  }

  // Extract leading stoichiometric coefficient (integer, decimal, or fraction `\frac{1}{2}` / `1/2`)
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

  // Extract trailing ionic charge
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
      // Bare mhchem charge suffix without `^`:
      // - For monatomic ion like `Fe2+`, `Mn2+`, `Al3+`, `S2-`, allow `\d+[+-]` as charge.
      // - For polyatomic ion like `MnO4-`, `NH4+`, `NO3-`, trailing digits belong to atom subscripts, so only strip single `[+-]`.
      const monatomicMultiCharge = /^([A-Z][a-z]?)(\d+[+-])$/.exec(s);
      if (monatomicMultiCharge && VALID_ELEMENTS.has(monatomicMultiCharge[1]!)) {
        const parsedCharge = parseChargeToken(monatomicMultiCharge[2]!);
        if (parsedCharge !== null) {
          charge = parsedCharge;
          s = monatomicMultiCharge[1]!;
        }
      } else {
        const singleSign = /^(.*?)([+-])$/.exec(s);
        if (singleSign && singleSign[1]!.trim()) {
          charge = singleSign[2] === "+" ? 1 : -1;
          s = singleSign[1]!.trim();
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
      gasArrow,
      precipitateArrow,
      ...(state ? { state } : {})
    };
  }

  const atoms = parseFormulaAtomCounts(s);
  if (!atoms || Object.keys(atoms).length === 0) return null;

  const cleanFormula = s.replace(/[_{}\s]/g, "");
  const chargeTag = charge === 0
    ? ""
    : charge > 0
      ? `^${charge === 1 ? "+" : `${charge}+`}`
      : `^${charge === -1 ? "-" : `${Math.abs(charge)}-`}`;

  return {
    raw,
    coefficient,
    canonicalFormula: `${cleanFormula}${chargeTag}`,
    atoms,
    charge,
    gasArrow,
    precipitateArrow,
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
  const { equationBody, enthalpy } = extractEnthalpyClause(raw);
  if (!equationBody) return null;

  const split = splitEquationArrow(equationBody);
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
  const allSpecies = [...reactants, ...products];
  const hasAllAggregationStates = allSpecies.every((sp) => sp.canonicalFormula === "e^-" || sp.state !== undefined);

  return {
    reversible: split.reversible,
    arrowRaw: split.arrowRaw,
    conditions: split.conditions,
    reactants,
    products,
    leftAtoms: left.atoms,
    rightAtoms: right.atoms,
    leftCharge: left.charge,
    rightCharge: right.charge,
    atomsBalanced,
    chargeBalanced,
    atomImbalances,
    hasAllAggregationStates,
    ...(enthalpy ? { enthalpy } : {})
  };
}

function compareSideSpecies(
  studentSide: readonly ParsedChemicalSpecies[],
  refSide: readonly ParsedChemicalSpecies[],
  options?: { enforceStates?: boolean }
): { matched: boolean; ratio?: number; reason: string } {
  const refByKey = new Map<string, { coeff: number; state?: string }>();
  for (const sp of refSide) {
    const prev = refByKey.get(sp.canonicalFormula);
    refByKey.set(sp.canonicalFormula, {
      coeff: (prev?.coeff ?? 0) + sp.coefficient,
      state: sp.state ?? prev?.state
    });
  }
  const stuByKey = new Map<string, { coeff: number; state?: string }>();
  for (const sp of studentSide) {
    const prev = stuByKey.get(sp.canonicalFormula);
    stuByKey.set(sp.canonicalFormula, {
      coeff: (prev?.coeff ?? 0) + sp.coefficient,
      state: sp.state ?? prev?.state
    });
  }
  if (stuByKey.size !== refByKey.size) {
    return { matched: false, reason: "物质/离子种类与参考方程式不一致" };
  }

  let ratio: number | undefined;
  for (const [key, refInfo] of refByKey.entries()) {
    const stuInfo = stuByKey.get(key);
    if (!stuInfo) {
      return { matched: false, reason: `缺少物种 ${key}` };
    }
    if (options?.enforceStates && refInfo.state && stuInfo.state !== refInfo.state) {
      return {
        matched: false,
        reason: `物种 ${key} 聚集状态不一致（学生 (${stuInfo.state ?? "未标注"}) vs 参考 (${refInfo.state})）`
      };
    }
    const currRatio = stuInfo.coeff / refInfo.coeff;
    if (ratio === undefined) {
      ratio = currRatio;
    } else if (Math.abs(currRatio - ratio) > 1e-6) {
      return { matched: false, reason: `物种 ${key} 化学计量比与参考方程式不成比例` };
    }
  }
  return { matched: true, ratio, reason: "物种与计量比一致" };
}

function checkGasAndPrecipitateMarkers(
  stuProducts: readonly ParsedChemicalSpecies[],
  refProducts: readonly ParsedChemicalSpecies[]
): { ok: boolean; reason?: string } {
  const refHasAnyMarker = refProducts.some((p) => p.gasArrow || p.precipitateArrow);
  if (!refHasAnyMarker) return { ok: true };

  const stuByKey = new Map<string, ParsedChemicalSpecies>();
  for (const p of stuProducts) stuByKey.set(p.canonicalFormula, p);

  for (const refP of refProducts) {
    const stuP = stuByKey.get(refP.canonicalFormula);
    if (!stuP) continue;
    if (refP.gasArrow && !stuP.gasArrow) {
      return { ok: false, reason: `生成物 ${refP.canonicalFormula} 缺少气体符号 ↑` };
    }
    if (refP.precipitateArrow && !stuP.precipitateArrow) {
      return { ok: false, reason: `生成物 ${refP.canonicalFormula} 缺少沉淀符号 ↓` };
    }
  }
  return { ok: true };
}

/**
 * Checks whether a chemistry text/term answer hits a high-frequency confusable typo veto
 * or omits a mandatory volumetric specification (e.g. `250 mL 容量瓶` written as bare `容量瓶`).
 */
export function checkChemistryTypoVeto(studentRaw: string, referenceRaw: string): ChemistryTypoVetoResult {
  const stu = studentRaw.normalize("NFKC").replace(/\s+/g, "");
  const ref = referenceRaw.normalize("NFKC").replace(/\s+/g, "");
  if (!stu || !ref) return { vetoed: false };

  // 1. High-frequency confusable typo dictionary veto
  for (const entry of CHEMISTRY_CONFUSABLE_TYPO_DICT) {
    if (!ref.includes(entry.correct)) continue;
    for (const wrong of entry.wrongForms) {
      if (stu.includes(wrong) && !stu.includes(entry.correct)) {
        return {
          vetoed: true,
          matchedCorrect: entry.correct,
          matchedWrong: wrong,
          reason: `命中化学高频错别字一票否决词库：将“${entry.correct}”误写为“${wrong}”`
        };
      }
    }
  }

  // 2. Volumetric glassware specification check (e.g. `250 mL 容量瓶` / `100mL容量瓶` / `10 mL 量筒`)
  const refSpecMatch = /(\d+(?:\.\d+)?)\s*(?:mL|ml|L)\s*(容量瓶|量筒|移液管|滴定管)/.exec(ref);
  if (refSpecMatch) {
    const apparatus = refSpecMatch[2]!;
    const requiredVol = refSpecMatch[1]!;
    if (stu.includes(apparatus)) {
      const stuSpecMatch = /(\d+(?:\.\d+)?)\s*(?:mL|ml|L)/.exec(stu);
      if (!stuSpecMatch) {
        return {
          vetoed: true,
          matchedCorrect: `${requiredVol}mL${apparatus}`,
          matchedWrong: apparatus,
          reason: `定量仪器“${apparatus}”未注明规格（参考要求 ${requiredVol} mL）`
        };
      }
      if (Math.abs(Number(stuSpecMatch[1]!) - Number(requiredVol)) > 1e-6) {
        return {
          vetoed: true,
          matchedCorrect: `${requiredVol}mL${apparatus}`,
          matchedWrong: `${stuSpecMatch[1]}mL${apparatus}`,
          reason: `定量仪器“${apparatus}”规格不符（学生 ${stuSpecMatch[1]} vs 参考 ${requiredVol}）`
        };
      }
    }
  }

  return { vetoed: false };
}

/**
 * Checks element-symbol case errors on standalone formulas or short answers (e.g. `Co` vs `CO`, `naCl` vs `NaCl`).
 */
export function detectElementCaseError(studentRaw: string, referenceRaw: string): string | null {
  const stuClean = unwrapCeAndText(studentRaw).replace(/[\s_{}^]/g, "");
  const refClean = unwrapCeAndText(referenceRaw).replace(/[\s_{}^]/g, "");
  if (!stuClean || !refClean || stuClean === refClean) return null;

  if (stuClean.toLowerCase() === refClean.toLowerCase()) {
    for (const pair of CASE_SENSITIVE_FORMULA_PAIRS) {
      if (
        (refClean.includes(pair.upper) && stuClean.includes(pair.mixed))
        || (refClean.includes(pair.mixed) && stuClean.includes(pair.upper))
      ) {
        return `元素符号大小写混淆：${pair.desc}（学生 ${stuClean} vs 参考 ${refClean}）`;
      }
    }
    return `化学符号大小写错误（学生 "${stuClean}" vs 参考 "${refClean}"）`;
  }
  return null;
}

/**
 * Audits condensed organic structural formulas for carbon tetravalence violations and functional group orientation traps,
 * and optionally checks structured diagram observations (benzene ring vs cyclohexane, carbon skeleton length, etc.).
 */
export function auditOrganicStructureFormula(params: {
  studentFormula: string;
  referenceFormula?: string;
  diagramObservation?: string;
}): OrganicStructureAuditResult {
  const valenceViolations: string[] = [];
  const orientationViolations: string[] = [];
  const missingDiagramFeatures: string[] = [];

  const formula = unwrapCeAndText(params.studentFormula).replace(/\s+/g, "");
  const ref = params.referenceFormula ? unwrapCeAndText(params.referenceFormula).replace(/\s+/g, "") : "";

  if (formula) {
    // 1. Functional group spelling & orientation traps
    if (/(?:-COH$|\bCOH\b)/.test(formula) && (!ref || ref.includes("CHO"))) {
      orientationViolations.push("醛基误写为 -COH（规范连接应为 -CHO）");
    }
    if (/^OH-/.test(formula) && (!ref || /^HO-/.test(ref))) {
      orientationViolations.push("左侧羟基连接原子朝向反转（OH- 应写为 HO- 以表示氧原子与碳成键）");
    }
    if (/^NO_?2-/.test(formula) && (!ref || /^O_?2N-/.test(ref))) {
      orientationViolations.push("左侧硝基连接原子朝向反转（NO2- 应写为 O2N- 以表示氮原子与碳成键）");
    }
    if (/-O-NO(?![A-Za-z0-9])/.test(formula) && ref.includes("NO2")) {
      orientationViolations.push("硝基(-NO2)误写为亚硝酸酯基(-O-NO)");
    }

    // 2. Carbon tetravalence checks on condensed chain tokens
    // Normalize subscripts: `CH_3` -> `CH3`
    const flat = formula.replace(/_\{?(\d+)\}?/g, "$1");
    // Tokenize linear chain segments separated by `-`, `=`, `≡` / `\equiv`
    const normalizedBonds = flat.replace(/\\equiv/g, "≡");
    const chainTokenRegex = /(^|[-=≡])(CH\d*)(?=$|[-=≡])/g;
    let m: RegExpExecArray | null;
    while ((m = chainTokenRegex.exec(normalizedBonds)) !== null) {
      const leftBondChar = m[1]!;
      const group = m[2]!;
      const afterIdx = m.index + m[0].length;
      const rightBondChar = afterIdx < normalizedBonds.length ? normalizedBonds[afterIdx]! : "";

      const bondOrder = (ch: string): number => (ch === "≡" ? 3 : ch === "=" ? 2 : ch === "-" ? 1 : 0);
      const hCountStr = group.slice(2);
      const hCount = hCountStr === "" ? 1 : Number(hCountStr);
      const totalBonds = hCount + bondOrder(leftBondChar) + bondOrder(rightBondChar);

      // Only flag definite over-valence (>4) or impossible single-group CH5+
      if (totalBonds > 4) {
        valenceViolations.push(`碳原子超四价违规：片段 "${leftBondChar}${group}${rightBondChar}" 成键数=${totalBonds}（违背碳四价规律）`);
      }
    }
    // Check explicit `CH4` bonded to anything via `-`, `=`, `≡`
    if (/CH4[-=≡]|[-=≡]CH4/.test(normalizedBonds)) {
      valenceViolations.push("碳原子超四价违规：CH4 已饱和不可再与碳链成键");
    }
    // Check explicit ester directionality mismatch when both are simple esters with identical molecular formula
    if (ref) {
      const refFlat = ref.replace(/_\{?(\d+)\}?/g, "$1");
      if (flat.includes("COO") && refFlat.includes("COO")) {
        const stuEster = /^(.+?)COO(.+)$/.exec(flat);
        const refEster = /^(.+?)COO(.+)$/.exec(refFlat);
        if (stuEster && refEster) {
          const stuAcylAtoms = parseFormulaAtomCounts(stuEster[1]!.replace(/-/g, ""));
          const stuAlkoxyAtoms = parseFormulaAtomCounts(stuEster[2]!.replace(/-/g, ""));
          const refAcylAtoms = parseFormulaAtomCounts(refEster[1]!.replace(/-/g, ""));
          const refAlkoxyAtoms = parseFormulaAtomCounts(refEster[2]!.replace(/-/g, ""));
          const sameAtomMap = (a: Record<string, number> | null, b: Record<string, number> | null): boolean => {
            if (!a || !b) return false;
            const ka = Object.keys(a).sort();
            const kb = Object.keys(b).sort();
            return ka.length === kb.length && ka.every((k, idx) => k === kb[idx] && a[k] === b[k]);
          };
          if (
            sameAtomMap(stuAcylAtoms, refAlkoxyAtoms)
            && sameAtomMap(stuAlkoxyAtoms, refAcylAtoms)
            && !sameAtomMap(stuAcylAtoms, stuAlkoxyAtoms)
          ) {
            orientationViolations.push(`酯基(-COO-)左右连接方向反转（学生 ${stuEster[1]}-COO-${stuEster[2]} vs 参考 ${refEster[1]}-COO-${refEster[2]}）`);
          }
        }
      }
    }
  }

  // 3. Diagram observation checklist check (for visual_diagram skeletal / ring structures)
  if (params.diagramObservation) {
    const obs = params.diagramObservation;
    if (/缺.*苯环圆圈|漏画.*圆圈|写成环己烷/.test(obs)) {
      missingDiagramFeatures.push("苯环缺少内部圆圈或共轭双键（误画为环己烷）");
    }
    if (/碳数.*少|碳数.*多|漏数.*碳|多画.*碳/.test(obs)) {
      missingDiagramFeatures.push("碳骨架拐点/碳原子计数与参考结构不符");
    }
    if (/五价碳|超四价|多氢|少氢/.test(obs)) {
      valenceViolations.push("结构观测报告存在碳原子成键数违反四价");
    }
  }

  const allIssues = [...valenceViolations, ...orientationViolations, ...missingDiagramFeatures];
  return {
    valid: allIssues.length === 0,
    valenceViolations,
    orientationViolations,
    missingDiagramFeatures,
    reason: allIssues.length === 0
      ? "有机结构简式满足碳四价与官能团连接方向规范"
      : allIssues.join("；")
  };
}

export function verifyChemistryEquation(studentRaw: string, referenceRaw: string): ChemistryVerificationResult {
  const caseErr = detectElementCaseError(studentRaw, referenceRaw);
  const stuEq = parseChemistryEquation(studentRaw);
  const refEq = parseChemistryEquation(referenceRaw);
  if (!refEq) {
    return { status: "no_match", reason: "参考答案不是可解析的化学方程式" };
  }
  if (!stuEq) {
    return {
      status: "contradictory",
      reason: caseErr ?? "学生作答未能解析为合法化学方程式（请检查元素大小写、化学式或反应箭头）",
      atomsBalanced: false,
      chargeBalanced: false
    };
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
      reason: `离子/电极方程式电荷不守恒（左侧净电荷 ${stuEq.leftCharge} vs 右侧净电荷 ${stuEq.rightCharge}）`,
      atomsBalanced: true,
      chargeBalanced: false
    };
  }
  if (stuEq.reversible !== refEq.reversible) {
    return {
      status: "contradictory",
      reason: refEq.reversible
        ? "参考答案为可逆反应/弱电解质电离或水解（需使用可逆号 ⇌），学生误写为单向箭头/等号"
        : "参考答案为不可逆反应，学生误写为可逆号 ⇌",
      atomsBalanced: true,
      chargeBalanced: true
    };
  }

  const isThermochemical = Boolean(refEq.enthalpy);

  // Thermochemical state check
  if (isThermochemical && !stuEq.hasAllAggregationStates) {
    return {
      status: "contradictory",
      reason: "热化学方程式缺少物质聚集状态标注 (s)/(l)/(g)/(aq)",
      atomsBalanced: true,
      chargeBalanced: true,
      thermochemicalMatched: false
    };
  }

  const leftCmp = compareSideSpecies(stuEq.reactants, refEq.reactants, { enforceStates: isThermochemical });
  if (!leftCmp.matched) {
    return {
      status: "contradictory",
      reason: `反应物不匹配：${leftCmp.reason}`,
      atomsBalanced: true,
      chargeBalanced: true
    };
  }
  const rightCmp = compareSideSpecies(stuEq.products, refEq.products, { enforceStates: isThermochemical });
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

  const coeffRatio = leftCmp.ratio ?? 1;

  // Thermochemical ΔH proportional scaling & sign/unit check
  if (isThermochemical && refEq.enthalpy) {
    if (!stuEq.enthalpy) {
      return {
        status: "contradictory",
        reason: "热化学方程式缺少 ΔH 焓变项",
        atomsBalanced: true,
        chargeBalanced: true,
        thermochemicalMatched: false
      };
    }
    if (!stuEq.enthalpy.hasExplicitSign) {
      return {
        status: "contradictory",
        reason: "热化学方程式 ΔH 缺少明确正负号（必须标明 + 或 -）",
        atomsBalanced: true,
        chargeBalanced: true,
        thermochemicalMatched: false
      };
    }
    if (!stuEq.enthalpy.hasPerMolUnit) {
      return {
        status: "contradictory",
        reason: `热化学方程式 ΔH 单位不规范（学生 "${stuEq.enthalpy.unitRaw || "缺失"}"，须为 kJ·mol⁻¹ / kJ/mol）`,
        atomsBalanced: true,
        chargeBalanced: true,
        thermochemicalMatched: false
      };
    }
    const expectedDeltaH = refEq.enthalpy.valueKjPerMol * coeffRatio;
    const tol = Math.max(0.05, Math.abs(expectedDeltaH) * 1e-3);
    if (Math.abs(stuEq.enthalpy.valueKjPerMol - expectedDeltaH) > tol) {
      const signFlipped = Math.abs(stuEq.enthalpy.valueKjPerMol + expectedDeltaH) <= tol;
      return {
        status: "contradictory",
        reason: signFlipped
          ? `热化学方程式 ΔH 正负号相反（学生 ${stuEq.enthalpy.valueKjPerMol} vs 期望 ${expectedDeltaH} kJ/mol）`
          : `热化学方程式 ΔH 数值未与化学计量系数成比例（系数比 ${coeffRatio}，学生 ΔH=${stuEq.enthalpy.valueKjPerMol} vs 期望 ${expectedDeltaH} kJ/mol）`,
        atomsBalanced: true,
        chargeBalanced: true,
        thermochemicalMatched: false
      };
    }
  } else if (Math.abs(coeffRatio - 1) > 1e-6) {
    return {
      status: "contradictory",
      reason: `化学计量系数未化为最简整数比（为参考系数的 ${coeffRatio} 倍）`,
      atomsBalanced: true,
      chargeBalanced: true
    };
  }

  // Reaction conditions check (only enforced when reference explicitly specifies conditions)
  if (refEq.conditions.length > 0) {
    const stuCondSet = new Set(stuEq.conditions);
    const missingConds = refEq.conditions.filter((c) => !stuCondSet.has(c));
    if (missingConds.length > 0) {
      return {
        status: "contradictory",
        reason: `缺少必要反应条件：${missingConds.join("、")}`,
        atomsBalanced: true,
        chargeBalanced: true,
        conditionsMatched: false
      };
    }
  }

  // Gas / precipitate arrow check (only enforced when reference marks ↑ or ↓)
  const gpCheck = checkGasAndPrecipitateMarkers(stuEq.products, refEq.products);
  if (!gpCheck.ok) {
    return {
      status: "contradictory",
      reason: gpCheck.reason!,
      atomsBalanced: true,
      chargeBalanced: true,
      gasPrecipitateMatched: false
    };
  }

  return {
    status: "equivalent",
    reason: isThermochemical
      ? "热化学方程式原子守恒、聚集状态完整且 ΔH 随计量系数等比例等价"
      : "化学方程式原子守恒、电荷守恒、反应条件与气体沉淀符号完全等价",
    atomsBalanced: true,
    chargeBalanced: true,
    conditionsMatched: true,
    gasPrecipitateMatched: true,
    ...(isThermochemical ? { thermochemicalMatched: true } : {})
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

    // 0. High-frequency chemistry typo & volumetric specification veto
    const typo = checkChemistryTypoVeto(trimmed, refText);
    if (typo.vetoed) {
      firstContradiction ??= {
        status: "contradictory",
        reason: typo.reason!,
        typoVetoed: true,
        matchedRuleIndex: i
      };
      continue;
    }

    // 1. Reaction / ionic / electrode / thermochemical equation check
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

    // 2. Condensed organic structural formula valence & orientation check
    if (/CH[1-4]?[-=≡]|-CHO|-COOH|-COO-|-OH|-NO2/.test(trimmed) || /CH[1-4]?[-=≡]|-CHO|-COOH|-COO-|-OH|-NO2/.test(refText)) {
      const orgAudit = auditOrganicStructureFormula({ studentFormula: trimmed, referenceFormula: refText });
      if (!orgAudit.valid) {
        firstContradiction ??= {
          status: "contradictory",
          reason: orgAudit.reason,
          matchedRuleIndex: i
        };
        continue;
      }
    }

    // 3. Standalone chemical formula / ion check (strict case-sensitive: `Co` != `CO`)
    // Guard: never hijack multi-choice option letter sets like `BC`, `BF`, `CF`, `BCF` as chemical formulas!
    const refCompactChoiceCheck = unwrapCeAndText(refText).replace(/\s+/g, "");
    const looksLikeMultiChoiceLetters =
      /^[A-G]{2,7}$/.test(refCompactChoiceCheck)
      && new Set(refCompactChoiceCheck.split("")).size === refCompactChoiceCheck.length;
    const refSpecies = looksLikeMultiChoiceLetters ? null : parseChemicalSpecies(unwrapCeAndText(refText));
    if (refSpecies) {
      const caseErr = detectElementCaseError(trimmed, refText);
      const stuSpecies = parseChemicalSpecies(unwrapCeAndText(trimmed));
      if (
        stuSpecies
        && stuSpecies.canonicalFormula === refSpecies.canonicalFormula
        && Math.abs(stuSpecies.coefficient - refSpecies.coefficient) <= 1e-6
      ) {
        return {
          status: "equivalent",
          reason: `化学式与参考答案 ${refText} 严格匹配`,
          atomsBalanced: true,
          chargeBalanced: true,
          matchedRuleIndex: i
        };
      }
      if (caseErr) {
        firstContradiction ??= {
          status: "contradictory",
          reason: caseErr,
          matchedRuleIndex: i
        };
        continue;
      }
      if (stuSpecies) {
        firstContradiction ??= {
          status: "contradictory",
          reason: `化学式 ${stuSpecies.canonicalFormula} 与参考答案 ${refSpecies.canonicalFormula} 不一致`,
          matchedRuleIndex: i
        };
      }
      continue;
    }

    // 4. Exact normalized Chinese chemistry terminology / apparatus literal match
    const normStu = trimmed.normalize("NFKC").replace(/[\s。，、.;；]/g, "");
    const normRef = refText.normalize("NFKC").replace(/[\s。，、.;；]/g, "");
    if (/[\u4e00-\u9fa5]/.test(normRef) && normStu === normRef) {
      return {
        status: "equivalent",
        reason: `化学专业术语与参考答案“${refText}”严格一致`,
        matchedRuleIndex: i
      };
    }
  }

  return firstContradiction ?? {
    status: "no_match",
    reason: "未识别为化学方程式、化学式或高频错别字命中项"
  };
}

function verifyChemistryAtomicAnswer(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
  const result = verifyChemistryAnswerAgainstRules(input.studentExpr, input.rules);
  if (result.status === "no_match") {
    return null;
  }

  const allCandidates = [...new Set([input.studentExpr, ...(input.ambiguousCandidates ?? [])].map((c) => c.trim()).filter(Boolean))];
  const matchingCandidates: string[] = [];
  const nonMatchingCandidates: string[] = [];

  for (const cand of allCandidates) {
    const cRes = verifyChemistryAnswerAgainstRules(cand, input.rules);
    if (cRes.status === "equivalent") {
      matchingCandidates.push(cand);
    } else if (cRes.status === "contradictory") {
      nonMatchingCandidates.push(cand);
    }
  }

  const extraConflictTriggers: NextGenConflictTrigger[] = [];
  const advisoryNotes: string[] = [];
  let vetoReason: string | undefined;

  if (matchingCandidates.length > 0 && nonMatchingCandidates.length > 0) {
    extraConflictTriggers.push("score_sensitive_ambiguity");
    advisoryNotes.push("化学候选存在正误分歧（疑似元素大小写/偏旁错字/可逆号歧义），须经 4x 微距复核");
  }
  if (
    result.typoVetoed
    || result.atomsBalanced === false
    || result.chargeBalanced === false
    || result.thermochemicalMatched === false
    || result.conditionsMatched === false
    || result.gasPrecipitateMatched === false
  ) {
    vetoReason = result.reason;
  }

  const digestParts = [`[化学确定性校验] ${result.status} — ${result.reason}`];
  if (matchingCandidates.length > 0) digestParts.push(`匹配标答 [${matchingCandidates.join(", ")}]`);
  if (nonMatchingCandidates.length > 0) digestParts.push(`不匹配 [${nonMatchingCandidates.join(", ")}]`);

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
      promptDigest: digestParts.join("；")
    },
    ...(extraConflictTriggers.length > 0 ? { extraConflictTriggers } : {}),
    ...(vetoReason ? { vetoReason } : {}),
    ...(advisoryNotes.length > 0 ? { advisoryNotes } : {})
  };
}

function auditChemistrySubjectiveResponse(input: SubjectivePointAuditInput): SubjectivePointAuditOutput | null {
  const text = input.studentTranscription.trim();
  if (!text) return null;

  const findings: SubjectivePointAuditFinding[] = [];
  const extraReviewReasons: string[] = [];
  const extraConflictTriggers: NextGenConflictTrigger[] = [];

  if (input.gradingParadigm === "visual_diagram") {
    const refFormula = input.subquestion.finalAnswers[0]?.expression
      ?? input.subquestion.scorePoints[0]?.expected;
    const orgAudit = auditOrganicStructureFormula({
      studentFormula: text,
      referenceFormula: refFormula,
      diagramObservation: text
    });
    if (!orgAudit.valid) {
      findings.push({
        kind: "diagram_feature_missing",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason: `有机结构/图示审计异常：${orgAudit.reason}`,
        requiresHumanReview: true,
        conflictTrigger: "judge_uncertain_or_risk"
      });
      extraReviewReasons.push(`小问 ${input.subquestion.title} 有机结构存在四价或官能团朝向异常`);
      extraConflictTriggers.push("judge_uncertain_or_risk");
    }
  } else if (input.gradingParadigm === "point_matching") {
    for (const sp of input.subquestion.scorePoints) {
      const typo = checkChemistryTypoVeto(text, `${sp.title} ${sp.expected}`);
      if (typo.vetoed) {
        findings.push({
          kind: "custom_audit",
          subquestionId: input.subquestion.id,
          pointId: sp.id,
          severity: "warning",
          reason: typo.reason!
        });
      }
    }
  }

  if (findings.length === 0) return null;
  return {
    findings,
    ...(extraReviewReasons.length > 0 ? { extraReviewReasons } : {}),
    ...(extraConflictTriggers.length > 0 ? { extraConflictTriggers } : {})
  };
}

export const chemistryVerifierPlugin: SubjectVerifierPlugin = {
  subject: "chemistry",
  displayName: "化学",
  verifyAtomicAnswer: verifyChemistryAtomicAnswer,
  auditSubjectiveResponse: auditChemistrySubjectiveResponse
};

export default chemistryVerifierPlugin;
