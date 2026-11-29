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

export interface BiologyConfusableTypoEntry {
  correct: string;
  wrongForms: readonly string[];
  category: "reagent" | "cell" | "regulation" | "genetics" | "ecology" | "biotech";
}

/**
 * Curriculum-wide high-frequency biology confusable typo veto dictionary.
 * Zero-tolerance: when reference requires `correct` and student writes any `wrongForms`,
 * deterministically veto (`contradictory`) to block VLM semantic washout.
 */
export const BIOLOGY_CONFUSABLE_TYPO_DICT: readonly BiologyConfusableTypoEntry[] = [
  // Reagents & staining
  { correct: "斐林试剂", wrongForms: ["菲林试剂", "非林试剂", "裴林试剂", "斐林试齐"], category: "reagent" },
  { correct: "双缩脲试剂", wrongForms: ["双缩尿试剂", "双缩脉试剂", "双宿脲试剂"], category: "reagent" },
  { correct: "苏丹Ⅲ", wrongForms: ["苏单Ⅲ", "苏单III", "苏丹3号"], category: "reagent" },
  { correct: "健那绿", wrongForms: ["建那绿", "健纳绿", "健那录"], category: "reagent" },
  { correct: "龙胆紫", wrongForms: ["龙但紫", "龙担紫"], category: "reagent" },
  { correct: "卡诺氏液", wrongForms: ["卡若氏液", "卡诺式液"], category: "reagent" },
  { correct: "溴麝香草酚蓝", wrongForms: ["臭麝香草酚蓝", "溴射香草酚蓝", "溴麝香草份蓝"], category: "reagent" },

  // Cell structure & metabolism
  { correct: "拟核", wrongForms: ["拟和", "似核", "疑核", "你核"], category: "cell" },
  { correct: "线粒体", wrongForms: ["线力体", "线立体", "细粒体", "线粒提"], category: "cell" },
  { correct: "类囊体", wrongForms: ["类装体", "类嚷体", "类襄体", "类囊提"], category: "cell" },
  { correct: "类囊体薄膜", wrongForms: ["类装体薄膜", "类襄体薄膜", "类囊体薄摸"], category: "cell" },
  { correct: "叶绿体", wrongForms: ["页绿体", "叶陆体", "叶录体"], category: "cell" },
  { correct: "高尔基体", wrongForms: ["高尔基提", "高而基体"], category: "cell" },
  { correct: "内质网", wrongForms: ["内致网", "内智网", "内脂网"], category: "cell" },
  { correct: "核糖体", wrongForms: ["核塘体", "和糖体", "核堂体"], category: "cell" },
  { correct: "溶酶体", wrongForms: ["融酶体", "容酶体", "溶梅体", "溶霉体"], category: "cell" },
  { correct: "液泡", wrongForms: ["夜泡", "液抱"], category: "cell" },
  { correct: "细胞质基质", wrongForms: ["细胞质机制", "细胞质基脂"], category: "cell" },
  { correct: "磷脂双分子层", wrongForms: ["麟脂双分子层", "林脂双分子层", "磷指双分子层", "磷酸双分子层"], category: "cell" },
  { correct: "磷脂", wrongForms: ["麟脂", "林脂", "磷指", "邻脂"], category: "cell" },
  { correct: "糖蛋白", wrongForms: ["塘蛋白", "堂蛋白"], category: "cell" },
  { correct: "原生质层", wrongForms: ["原声质层", "原生质城", "原生脂层"], category: "cell" },
  { correct: "质壁分离", wrongForms: ["质闭分离", "脂壁分离", "质避分离"], category: "cell" },
  { correct: "协助扩散", wrongForms: ["协组扩散", "协肋扩散"], category: "cell" },
  { correct: "胞吞", wrongForms: ["包吞", "抱吞"], category: "cell" },
  { correct: "胞吐", wrongForms: ["包吐", "抱吐"], category: "cell" },
  { correct: "光合作用", wrongForms: ["光和作用"], category: "cell" },
  { correct: "暗反应", wrongForms: ["安反应", "暗反映"], category: "cell" },
  { correct: "酶", wrongForms: ["梅", "霉"], category: "cell" },

  // Neuro-endocrine-immune & plant hormone regulation
  { correct: "神经递质", wrongForms: ["神经递汁", "神经弟质", "神经地质", "神经第质"], category: "regulation" },
  { correct: "突触", wrongForms: ["突角", "突独", "突触小抱"], category: "regulation" },
  { correct: "突触小泡", wrongForms: ["突触小抱", "突角小泡"], category: "regulation" },
  { correct: "突触间隙", wrongForms: ["突触建隙", "突触间细", "突角间隙"], category: "regulation" },
  { correct: "反射弧", wrongForms: ["反射孤", "反设弧", "反射狐"], category: "regulation" },
  { correct: "效应器", wrongForms: ["效用器", "效应气"], category: "regulation" },
  { correct: "下丘脑", wrongForms: ["下邱脑", "下兵脑", "下岳脑"], category: "regulation" },
  { correct: "垂体", wrongForms: ["锤体", "睡体", "垂提"], category: "regulation" },
  { correct: "胰岛", wrongForms: ["遗岛", "胰鸟", "移岛"], category: "regulation" },
  { correct: "抗利尿激素", wrongForms: ["抗利脲激素", "抗力尿激素"], category: "regulation" },
  { correct: "拮抗", wrongForms: ["结抗", "洁抗", "桔抗", "节抗"], category: "regulation" },
  { correct: "协同", wrongForms: ["协统", "斜同"], category: "regulation" },
  { correct: "浆细胞", wrongForms: ["将细胞", "奖细胞", "酱细胞"], category: "regulation" },
  { correct: "吞噬细胞", wrongForms: ["吞筮细胞", "吞签细胞", "吞齿细胞", "吞食细胞"], category: "regulation" },
  { correct: "抗原", wrongForms: ["抗源", "抗元"], category: "regulation" },
  { correct: "胚芽鞘", wrongForms: ["胚芽梢", "胚芽悄", "胚芽消", "培芽鞘", "胚牙鞘"], category: "regulation" },
  { correct: "极性运输", wrongForms: ["级性运输", "及性运输", "急性运输"], category: "regulation" },
  { correct: "赤霉素", wrongForms: ["赤梅素", "赤霉索", "尺霉素"], category: "regulation" },
  { correct: "脱落酸", wrongForms: ["脱洛酸", "托落酸"], category: "regulation" },
  { correct: "乙烯", wrongForms: ["乙稀", "已烯"], category: "regulation" },

  // Genetics & molecular biology
  { correct: "同源染色体", wrongForms: ["同元染色体", "同原染色体"], category: "genetics" },
  { correct: "联会", wrongForms: ["连会", "联绘"], category: "genetics" },
  { correct: "着丝粒", wrongForms: ["着丝立", "着思粒"], category: "genetics" },
  { correct: "减数分裂", wrongForms: ["减数分列", "碱数分裂"], category: "genetics" },
  { correct: "纯合子", wrongForms: ["纯和子", "纯合字"], category: "genetics" },
  { correct: "杂合子", wrongForms: ["杂和子", "杂合字"], category: "genetics" },
  { correct: "性状分离", wrongForms: ["性装分离", "姓状分离"], category: "genetics" },
  { correct: "转录", wrongForms: ["转路", "转绿"], category: "genetics" },
  { correct: "密码子", wrongForms: ["密吗子", "密马子"], category: "genetics" },
  { correct: "基因重组", wrongForms: ["基因重祖", "基因中组"], category: "genetics" },
  { correct: "易位", wrongForms: ["异位", "移位"], category: "genetics" },

  // Ecology
  { correct: "标记重捕法", wrongForms: ["标记重补法", "标志重补法"], category: "ecology" },
  { correct: "标志重捕法", wrongForms: ["标志重补法", "标记重补法"], category: "ecology" },
  { correct: "环境容纳量", wrongForms: ["环境容量", "环境溶纳量"], category: "ecology" },
  { correct: "群落演替", wrongForms: ["群落演体", "群落演提", "裙落演替"], category: "ecology" },
  { correct: "竞争", wrongForms: ["竟争", "竞挣"], category: "ecology" },
  { correct: "捕食", wrongForms: ["补食", "哺食"], category: "ecology" },
  { correct: "抵抗力稳定性", wrongForms: ["低抗力稳定性", "抵抗立稳定性"], category: "ecology" },
  { correct: "负反馈", wrongForms: ["负反溃", "副反馈"], category: "ecology" },

  // Biotechnology & microbiology
  { correct: "碳源", wrongForms: ["炭源", "碳原"], category: "biotech" },
  { correct: "氮源", wrongForms: ["淡源", "氮原"], category: "biotech" },
  { correct: "琼脂", wrongForms: ["琼指", "琼酯", "穷脂"], category: "biotech" },
  { correct: "稀释涂布平板法", wrongForms: ["稀湿涂布平板法", "稀释途布平板法"], category: "biotech" },
  { correct: "质粒", wrongForms: ["质立", "脂粒"], category: "biotech" },
  { correct: "愈伤组织", wrongForms: ["愈桑组织", "愈伤组识", "愈伤组只"], category: "biotech" },
  { correct: "脱分化", wrongForms: ["脱分话", "托分化"], category: "biotech" },
  { correct: "单克隆抗体", wrongForms: ["单克龙抗体", "单克笼抗体"], category: "biotech" },
  { correct: "胚胎移植", wrongForms: ["胚台移植", "培胎移植"], category: "biotech" }
];

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  "ᴬ": "A", "ᴮ": "B", "ᴰ": "D", "ᴱ": "E", "ᴳ": "G", "ᴴ": "H", "ᴵ": "I",
  "ᴶ": "J", "ᴷ": "K", "ᴸ": "L", "ᴹ": "M", "ᴺ": "N", "ᴼ": "O", "ᴾ": "P",
  "ᴿ": "R", "ᵀ": "T", "ᵁ": "U", "ⱽ": "V", "ᵂ": "W",
  "ᵃ": "a", "ᵇ": "b", "ᶜ": "c", "ᵈ": "d", "ᵉ": "e", "ᶠ": "f", "ᵍ": "g",
  "ʰ": "h", "ⁱ": "i", "ʲ": "j", "ᵏ": "k", "ˡ": "l", "ᵐ": "m", "ⁿ": "n",
  "ᵒ": "o", "ᵖ": "p", "ʳ": "r", "ˢ": "s", "ᵗ": "t", "ᵘ": "u", "ᵛ": "v",
  "ʷ": "w", "ˣ": "x", "ʸ": "y", "ᶻ": "z",
  "⁺": "+", "⁻": "-", "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
  "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9"
};

export interface ParsedGenotype {
  raw: string;
  canonicalKey: string;
  locusTokens: string[];
  linkedNotation: boolean;
}

export interface BiologyTypoVetoResult {
  vetoed: boolean;
  matchedCorrect?: string;
  matchedWrong?: string;
  reason?: string;
}

export interface BiologyVerificationResult {
  status: PhysicsAnswerComparisonStatus;
  kind: "typo_veto" | "genotype" | "cross" | "ratio" | "strict_term" | "none";
  reason: string;
  matchedRuleIndex?: number;
}

export interface BiologyCausalChainAudit {
  matchedNodes: string[];
  missingNodes: string[];
  causalBreaks: string[];
  directionInversions: string[];
  coverageRatio: number;
  auditNotes: string;
}

export interface BiologyExperimentDesignAudit {
  principles: {
    groupingAndNumbering: boolean;
    equalIrrelevantVariables: boolean;
    singleIndependentVariable: boolean;
    controlGroupPresent: boolean;
    observationAndResultConclusionMapping: boolean;
  };
  controlGroupMissingHardGate: boolean;
  satisfiedCount: number;
  missingPrinciples: string[];
  recommendedScoreCapRatio?: number;
  auditNotes: string;
}

export interface BiologyGeneticDiagramAudit {
  presentElements: string[];
  missingElements: string[];
  completenessRatio: number;
  auditNotes: string;
}

function normalizeBiologyInput(raw: string): string {
  let s = raw
    .replace(/[ᴬᴮᴰᴱᴳᴴᴵᴶᴷᴸᴹᴺᴼᴾᴿᵀᵁⱽᵂᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (seq) => {
      const mapped = [...seq].map((ch) => SUPERSCRIPT_CHAR_MAP[ch] ?? ch).join("");
      return `^{${mapped}}`;
    })
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:mathrm|text|textrm|mathit|mathbf)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:quad|qquad|,|;|:|!)/g, " ")
    .trim();
  return s;
}

/**
 * Checks high-frequency biology terminology typos (zero-tolerance veto).
 */
export function checkBiologyTypoVeto(studentRaw: string, referenceRaw: string): BiologyTypoVetoResult {
  const stu = studentRaw.normalize("NFKC").replace(/\s+/g, "");
  const ref = referenceRaw.normalize("NFKC").replace(/\s+/g, "");
  if (!stu || !ref) return { vetoed: false };

  for (const entry of BIOLOGY_CONFUSABLE_TYPO_DICT) {
    if (!ref.includes(entry.correct)) continue;
    for (const wrong of entry.wrongForms) {
      if (stu.includes(wrong) && !stu.includes(entry.correct)) {
        return {
          vetoed: true,
          matchedCorrect: entry.correct,
          matchedWrong: wrong,
          reason: `命中生物高频错别字一票否决词库：将“${entry.correct}”误写为“${wrong}”`
        };
      }
    }
  }
  return { vetoed: false };
}

/**
 * Canonicalizes a single case-sensitive Mendelian / sex-linked / multiple-allele genotype.
 * Preserves case strictly (`A` != `a`, `X^B` != `X^b`, `I^A` != `I^B` != `i`, `X` != `x`).
 * Examples:
 * - `AaX^B X^b` -> `Aa|X^B,X^b` (equivalent to `aAX^bX^B`, strictly NOT equivalent to `AaX^bX^b` or `AAX^BX^b`)
 * - `I^B I^A` -> `I^A,I^B`
 * - `AB/ab` (linked chromosome notation) preserves haplotype pairing (`AB/ab` == `ab/AB` != `Ab/aB`)
 */
export function parseBiologyGenotype(raw: string): ParsedGenotype | null {
  const cleaned = normalizeBiologyInput(raw).replace(/\s+/g, "");
  if (!cleaned) return null;

  // Reject prose, Chinese characters, equations, or cross operators
  if (/[\u4e00-\u9fa5=<>×⊗,:]/.test(cleaned)) return null;

  // Linked chromosome notation: `AB/ab` or `Ab/aB`
  if (cleaned.includes("/")) {
    const halves = cleaned.split("/");
    if (halves.length !== 2 || !halves[0] || !halves[1]) return null;
    if (!/^[A-Za-z0-9^_{}+-]+$/.test(halves[0]) || !/^[A-Za-z0-9^_{}+-]+$/.test(halves[1])) return null;
    if (halves[0].length !== halves[1].length) return null;
    // Canonicalize each haplotype's allele order by locus letter (case-insensitive), then sort the two haplotypes
    const sortHap = (h: string): string =>
      [...h].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b)).join("");
    const pair = [sortHap(halves[0]), sortHap(halves[1])].sort();
    return {
      raw,
      canonicalKey: `LINKED:${pair[0]}/${pair[1]}`,
      locusTokens: pair,
      linkedNotation: true
    };
  }

  // Tokenize alleles:
  // 1) Superscripted chromosome/gene allele: `X^{B}`, `X^b`, `Y^{A}`, `Z^{B}`, `I^{A}`, `A^{+}`
  // 2) Subscripted allele: `A_1`, `a_2`
  // 3) Bare sex chromosome `Y`, `W`, `O` (case-sensitive: uppercase only for sex chromosome!)
  // 4) Bare single-letter allele: `A`, `a`, `B`, `b`, `i`
  const alleles: Array<{ locusKey: string; token: string }> = [];
  let i = 0;

  while (i < cleaned.length) {
    const rest = cleaned.slice(i);

    // Superscripted allele: e.g. `X^{B}`, `X^b`, `I^{A}`, `Z^B`, `Y^b`, `A^+`
    const supMatch = /^([A-Za-z])\^(?:\{([A-Za-z0-9+-]+)\}|([A-Za-z0-9+-]))/.exec(rest);
    if (supMatch) {
      const base = supMatch[1]!;
      const sup = supMatch[2] ?? supMatch[3]!;
      // Group `I^A` / `I^B` with `i` under ABO locus `I_ABO`, sex chromosomes `X`/`Y`/`Z`/`W` under `SEX`
      const locusKey =
        base === "X" || base === "Y" || base === "Z" || base === "W"
          ? "SEX"
          : base === "I"
            ? "ABO_I"
            : `SUP_${base}`;
      alleles.push({ locusKey, token: `${base}^${sup}` });
      i += supMatch[0].length;
      continue;
    }

    // Subscripted allele: e.g. `A_1`, `a_{2}`
    const subMatch = /^([A-Za-z])_(?:\{([A-Za-z0-9]+)\}|([A-Za-z0-9]))/.exec(rest);
    if (subMatch) {
      const base = subMatch[1]!;
      const sub = subMatch[2] ?? subMatch[3]!;
      alleles.push({ locusKey: `AUTO_${base.toLowerCase()}`, token: `${base}_${sub}` });
      i += subMatch[0].length;
      continue;
    }

    // Bare single letter
    const ch = cleaned[i]!;
    if (/[A-Za-z]/.test(ch)) {
      let locusKey: string;
      if (ch === "X" || ch === "Y" || ch === "Z" || ch === "W") {
        locusKey = "SEX";
      } else if (ch === "i" && (cleaned.includes("I^") || cleaned === "ii")) {
        locusKey = "ABO_I";
      } else {
        locusKey = `AUTO_${ch.toLowerCase()}`;
      }
      alleles.push({ locusKey, token: ch });
      i += 1;
      continue;
    }

    // Unknown character inside genotype
    return null;
  }

  if (alleles.length === 0) return null;

  // Reject bare single-letter non-genotype choices (`A`..`G`) and distinct-letter choice sets (`BC`, `BD`, `ACD`)
  // so multiple-choice answers defer cleanly to the choice domain verifier.
  if (alleles.length === 1 && !alleles[0]!.token.includes("^") && !alleles[0]!.token.includes("_")) {
    return null;
  }
  if (/^[A-G]{2,7}$/.test(cleaned) && new Set(cleaned.split("")).size === cleaned.length) {
    return null;
  }

  // Group by locus, sort alleles within each locus (uppercase/dominant before lowercase, `X` before `Y`, `Z` before `W`)
  const byLocus = new Map<string, string[]>();
  for (const a of alleles) {
    const list = byLocus.get(a.locusKey) ?? [];
    list.push(a.token);
    byLocus.set(a.locusKey, list);
  }

  const alleleComparator = (a: string, b: string): number => {
    // Keep X before Y, Z before W, I^ before i, uppercase before lowercase
    const rank = (tok: string): number => {
      if (tok.startsWith("X")) return 1;
      if (tok.startsWith("Y")) return 2;
      if (tok.startsWith("Z")) return 3;
      if (tok.startsWith("W")) return 4;
      if (tok.startsWith("I^")) return 5;
      if (tok === "i") return 6;
      return tok[0]! >= "A" && tok[0]! <= "Z" ? 10 : 20;
    };
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return a < b ? -1 : a > b ? 1 : 0;
  };

  const sortedLoci = [...byLocus.keys()].sort((a, b) => {
    // Autosomes alphabetically first, then ABO, then SEX last
    const order = (k: string) => (k.startsWith("AUTO_") ? 1 : k === "ABO_I" ? 2 : k === "SEX" ? 3 : 4);
    return order(a) - order(b) || a.localeCompare(b);
  });

  const locusTokens = sortedLoci.map((locus) => {
    const list = byLocus.get(locus)!;
    list.sort(alleleComparator);
    return list.join(",");
  });

  return {
    raw,
    canonicalKey: locusTokens.join("|"),
    locusTokens,
    linkedNotation: false
  };
}

function parseGenotypeSet(raw: string): ParsedGenotype[] | null {
  const cleaned = normalizeBiologyInput(raw);
  if (!cleaned) return null;

  // Split multi-genotype alternatives (`AA 或 Aa`, `AA、Aa`, `AA, Aa`)
  const parts = cleaned
    .split(/(?:或|\bor\b|[、,，;；])/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const parsed: ParsedGenotype[] = [];
  for (const part of parts) {
    const g = parseBiologyGenotype(part);
    if (!g) return null;
    parsed.push(g);
  }
  return parsed;
}

function parseGeneticCross(raw: string): { parents: ParsedGenotype[]; directional: boolean; selfCross: boolean } | null {
  const cleaned = normalizeBiologyInput(raw);
  if (!cleaned) return null;

  // Self-cross: `AaBb ⊗` or `AaBb 自交`
  const selfMatch = /^(.+?)\s*(?:⊗|\\otimes\b|自交)$/.exec(cleaned);
  if (selfMatch) {
    const g = parseBiologyGenotype(selfMatch[1]!.replace(/[♀♂()（）]/g, ""));
    if (!g) return null;
    return { parents: [g, g], directional: false, selfCross: true };
  }

  // Hybrid cross: `AaX^B X^b × aaX^b Y`
  const crossParts = cleaned.split(/\s*(?:×|\\times\b)\s*/);
  if (crossParts.length !== 2) return null;

  const hasSexRole = /[♀♂]/.test(cleaned);
  const stripRole = (s: string) => s.replace(/[♀♂()（）]/g, "").trim();
  const p1 = parseBiologyGenotype(stripRole(crossParts[0]!));
  const p2 = parseBiologyGenotype(stripRole(crossParts[1]!));
  if (!p1 || !p2) return null;

  if (hasSexRole) {
    const p1Female = crossParts[0]!.includes("♀");
    const p2Female = crossParts[1]!.includes("♀");
    const parents = p1Female ? [p1, p2] : p2Female ? [p2, p1] : [p1, p2];
    return { parents, directional: true, selfCross: false };
  }

  return { parents: [p1, p2], directional: false, selfCross: false };
}

function parseBiologyRatio(raw: string): number[] | null {
  const cleaned = normalizeBiologyInput(raw).replace(/\s+/g, "");
  if (!cleaned) return null;

  // Multi-part colon ratio: `9:3:3:1`, `1:2:1`, `3：1`
  const colonNormalized = cleaned.replace(/：/g, ":");
  if (!colonNormalized.includes(":")) return null;
  const parts = colonNormalized.split(":");
  if (parts.length < 2) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const sum = nums.reduce((a, b) => a + b, 0);
  if (sum <= 0) return null;
  return nums.map((n) => n / sum);
}

/**
 * Deterministic verifier for biology atomic blanks:
 * 1. High-frequency confusable typo veto (`斐林/菲林`, `拟核/拟和`, `神经递质/神经递汁`...)
 * 2. Case-sensitive genotype & multi-genotype set comparison (`AaX^B X^b` vs `AaX^b X^b`)
 * 3. Genetic cross expression comparison (`AaBb × aabb`, `Aa ⊗`)
 * 4. Phenotypic / genotypic ratio comparison (`9:3:3:1`, `3:1`)
 * 5. Strict literal terminology comparison when case/literal exactness is required
 */
export function verifyBiologyAnswerAgainstRules(
  studentExpression: string,
  rules: readonly FinalAnswerRule[]
): BiologyVerificationResult {
  const trimmed = studentExpression.trim();
  if (!trimmed || rules.length === 0) {
    return { status: "no_match", kind: "none", reason: "生物作答或参考答案为空" };
  }

  let firstContradiction: BiologyVerificationResult | null = null;

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    const refText = rule.expression.trim();
    if (!refText) continue;

    // 1. High-frequency typo veto
    const typo = checkBiologyTypoVeto(trimmed, refText);
    if (typo.vetoed) {
      firstContradiction ??= {
        status: "contradictory",
        kind: "typo_veto",
        reason: typo.reason!,
        matchedRuleIndex: i
      };
      continue;
    }

    // 2. Genetic cross expression
    const refCross = parseGeneticCross(refText);
    if (refCross) {
      const stuCross = parseGeneticCross(trimmed);
      if (!stuCross) {
        firstContradiction ??= {
          status: "contradictory",
          kind: "cross",
          reason: `参考答案为杂交组合 (${refText})，学生作答格式不匹配`,
          matchedRuleIndex: i
        };
        continue;
      }
      const matchDirect =
        stuCross.parents[0]!.canonicalKey === refCross.parents[0]!.canonicalKey
        && stuCross.parents[1]!.canonicalKey === refCross.parents[1]!.canonicalKey;
      const matchSwapped =
        !refCross.directional
        && stuCross.parents[0]!.canonicalKey === refCross.parents[1]!.canonicalKey
        && stuCross.parents[1]!.canonicalKey === refCross.parents[0]!.canonicalKey;
      if (matchDirect || matchSwapped) {
        return {
          status: "equivalent",
          kind: "cross",
          reason: "遗传杂交组合与参考答案完全等价",
          matchedRuleIndex: i
        };
      }
      firstContradiction ??= {
        status: "contradictory",
        kind: "cross",
        reason: `遗传杂交组合不一致（学生 ${trimmed} vs 参考 ${refText}）`,
        matchedRuleIndex: i
      };
      continue;
    }

    // 3. Case-sensitive genotype / multi-genotype set
    const refGenotypes = parseGenotypeSet(refText);
    if (refGenotypes) {
      const stuGenotypes = parseGenotypeSet(trimmed);
      if (!stuGenotypes) {
        firstContradiction ??= {
          status: "contradictory",
          kind: "genotype",
          reason: `参考答案为基因型 (${refText})，学生作答 "${trimmed}" 不是合法基因型表达`,
          matchedRuleIndex: i
        };
        continue;
      }
      const refKeys = [...new Set(refGenotypes.map((g) => g.canonicalKey))].sort();
      const stuKeys = [...new Set(stuGenotypes.map((g) => g.canonicalKey))].sort();
      if (refKeys.length === stuKeys.length && refKeys.every((k, idx) => k === stuKeys[idx])) {
        return {
          status: "equivalent",
          kind: "genotype",
          reason: "基因型（严格区分大小写与性染色体上下标）与参考答案完全等价",
          matchedRuleIndex: i
        };
      }
      // Check if case-only error occurred so diagnostic is razor sharp
      const refLower = refText.replace(/\s+/g, "").toLowerCase();
      const stuLower = trimmed.replace(/\s+/g, "").toLowerCase();
      const caseHint = refLower === stuLower ? "（存在等位基因/性染色体大小写错误）" : "";
      firstContradiction ??= {
        status: "contradictory",
        kind: "genotype",
        reason: `基因型与参考答案不一致${caseHint}（学生 ${trimmed} vs 参考 ${refText}）`,
        matchedRuleIndex: i
      };
      continue;
    }

    // 4. Genetic ratio (`9:3:3:1`, `3:1`)
    const refRatio = parseBiologyRatio(refText);
    if (refRatio) {
      const stuRatio = parseBiologyRatio(trimmed);
      if (stuRatio) {
        const sameLen = stuRatio.length === refRatio.length;
        const exactOrder = sameLen && stuRatio.every((v, idx) => Math.abs(v - refRatio[idx]!) <= 1e-6);
        if (exactOrder) {
          return {
            status: "equivalent",
            kind: "ratio",
            reason: `遗传比例 (${trimmed}) 与参考比例 (${refText}) 完全等价`,
            matchedRuleIndex: i
          };
        }
        firstContradiction ??= {
          status: "contradictory",
          kind: "ratio",
          reason: `遗传比例不一致（学生 ${trimmed} vs 参考 ${refText}）`,
          matchedRuleIndex: i
        };
        continue;
      }
    }

    // 5. Exact normalized Chinese/English biology term match
    const normStu = trimmed.normalize("NFKC").replace(/[\s。，、.;；]/g, "");
    const normRef = refText.normalize("NFKC").replace(/[\s。，、.;；]/g, "");
    if (normStu === normRef) {
      return {
        status: "equivalent",
        kind: "strict_term",
        reason: `生物专业术语与参考答案“${refText}”完全一致`,
        matchedRuleIndex: i
      };
    }
  }

  return firstContradiction ?? {
    status: "no_match",
    kind: "none",
    reason: "未命中基因型、杂交组合、比例或高频错别字规则，交由语义判分审验"
  };
}

const DIRECTIONAL_ANTONYM_PAIRS: ReadonlyArray<[RegExp, RegExp, string]> = [
  [/促进|加速|激活|增强|升高|上升|增加|增多|提高/, /抑制|减缓|阻断|减弱|降低|下降|减少|降低/, "促进/升高 vs 抑制/降低"],
  [/兴奋/, /抑制/, "兴奋 vs 抑制"],
  [/内流/, /外流/, "离子内流 vs 外流"],
  [/去极化/, /超极化/, "去极化 vs 超极化"],
  [/正反馈/, /负反馈/, "正反馈 vs 负反馈"],
  [/显性/, /隐性/, "显性 vs 隐性"],
  [/有氧呼吸/, /无氧呼吸/, "有氧呼吸 vs 无氧呼吸"],
  [/光反应/, /暗反应|碳反应/, "光反应 vs 暗反应"]
];

/**
 * Audits a biology long-sentence mechanism answer against an ordered sequence of causal chain nodes.
 * Detects skipped intermediate signaling/metabolic steps (causal breaks) and regulatory direction inversions.
 */
export function auditBiologyCausalChain(params: {
  studentText: string;
  orderedCausalNodes: ReadonlyArray<{ label: string; keywords: readonly string[] }>;
}): BiologyCausalChainAudit {
  const text = params.studentText.normalize("NFKC");
  const matchedNodes: string[] = [];
  const missingNodes: string[] = [];
  const causalBreaks: string[] = [];
  const directionInversions: string[] = [];

  const matchedFlags: boolean[] = [];

  for (const node of params.orderedCausalNodes) {
    const hit = node.keywords.some((kw) => kw && text.includes(kw));
    matchedFlags.push(hit);
    if (hit) {
      matchedNodes.push(node.label);
    } else {
      missingNodes.push(node.label);
      // Check if student wrote the opposite regulatory direction for this node
      for (const [posRe, negRe, pairDesc] of DIRECTIONAL_ANTONYM_PAIRS) {
        const nodeText = `${node.label} ${node.keywords.join(" ")}`;
        if (posRe.test(nodeText) && negRe.test(text) && !posRe.test(text)) {
          directionInversions.push(`节点“${node.label}”疑似调控方向反转（${pairDesc}）`);
          break;
        }
        if (negRe.test(nodeText) && posRe.test(text) && !negRe.test(text)) {
          directionInversions.push(`节点“${node.label}”疑似调控方向反转（${pairDesc}）`);
          break;
        }
      }
    }
  }

  // Detect internal causal breaks: an intermediate node is missing while a downstream node (conclusion) is present
  for (let i = 0; i < matchedFlags.length; i += 1) {
    if (!matchedFlags[i]) {
      const hasDownstream = matchedFlags.slice(i + 1).some(Boolean);
      if (hasDownstream) {
        causalBreaks.push(`跳过中间因果环节“${params.orderedCausalNodes[i]!.label}”直接给出下游结论`);
      }
    }
  }

  const total = params.orderedCausalNodes.length;
  const coverageRatio = total > 0 ? matchedNodes.length / total : 1;

  const notes: string[] = [];
  if (causalBreaks.length > 0) notes.push(causalBreaks.join("；"));
  if (directionInversions.length > 0) notes.push(directionInversions.join("；"));
  if (missingNodes.length > 0 && causalBreaks.length === 0) {
    notes.push(`缺失因果节点：${missingNodes.join("、")}`);
  }

  return {
    matchedNodes,
    missingNodes,
    causalBreaks,
    directionInversions,
    coverageRatio,
    auditNotes: notes.length > 0 ? notes.join("；") : "长句机理因果链节点覆盖完整"
  };
}

/**
 * Detects whether a biology experimental design uses valid mutual control (`相互对照`)
 * across >= 2 parallel gradient levels (e.g., 0℃/37℃/100℃ temperature series, pH 3/7/11,
 * or multi-concentration / multi-light parallel treatments) without requiring an explicit
 * "空白对照" keyword.
 */
function hasBiologyMutualControlGradient(text: string): boolean {
  if (/(?:不设对照|无需对照|不用对照|没有对照)/.test(text)) {
    return false;
  }

  // Must actually organize parallel groups / comparative treatments, not merely mention numbers in a conclusion.
  const hasParallelGroupSetup =
    /(?:分[为成].*(?:组|份|支|号)|均分|若干组|多组|三组|四组|五组|两组|甲[、,，]?乙|A[、,，]?B|1[、,，]?2|①[、,，]?②|分别(?:置于|放在|处于|在|用|加入|滴加|给予|施加|设置|处理|培养|保温)|各组)/.test(
      text
    );
  if (!hasParallelGroupSetup) {
    return false;
  }

  // 1. Quantitative temperature gradient (>= 2 distinct temperature readings like 0℃, 37℃, 100℃)
  const tempValues = new Set<number>();
  for (const match of text.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:℃|°C|摄氏度)/gi)) {
    const val = Number(match[1]);
    if (Number.isFinite(val)) tempValues.add(val);
  }
  if (tempValues.size >= 2) return true;

  // Qualitative multi-tier temperature comparison (>= 2 tiers among low / normal / high)
  const thermalTiers = [
    /(?:低温|冰水|冰浴|0度)/.test(text),
    /(?:常温|室温|适宜温度|温水|37度)/.test(text),
    /(?:高温|沸水|开水|热水|100度)/.test(text)
  ].filter(Boolean).length;
  if (thermalTiers >= 2) return true;

  // 2. Quantitative pH gradient (>= 2 distinct pH values like pH 3、7、11 or pH=5、pH=7)
  const phValues = new Set<number>();
  for (const match of text.matchAll(/pH\s*(?:分别为|为|等于|=|:|：)?\s*(\d+(?:\.\d+)?(?:\s*[、,，/和与及]\s*\d+(?:\.\d+)?)*)/gi)) {
    for (const numMatch of match[1]!.matchAll(/\d+(?:\.\d+)?/g)) {
      const val = Number(numMatch[0]);
      if (Number.isFinite(val)) phValues.add(val);
    }
  }
  if (phValues.size >= 2) return true;

  // Qualitative pH comparison (>= 2 tiers among acidic / neutral / alkaline)
  const phTiers = [
    /(?:酸性|强酸|稀盐酸|HCl)/.test(text),
    /(?:中性|缓冲液)/.test(text),
    /(?:碱性|强碱|NaOH|氢氧化钠)/.test(text)
  ].filter(Boolean).length;
  if (phTiers >= 2) return true;

  // 3. Explicit multi-level gradient series with parallel group setup
  if (/(?:(?:不同|一系列|多个|多种|若干|设置|配制).*(?:温度|pH|浓度|光照强度|光质|波长|盐度|湿度)梯度|设置.*(?:温度|pH|浓度|光照)梯度)/.test(text)) {
    return true;
  }

  // 4. Quantitative concentration / light intensity series (>= 2 distinct numeric levels sharing the same unit)
  const unitBuckets = new Map<string, Set<number>>();
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(%|mol\/L|mmol\/L|mg\/L|g\/L|μmol\/m2|lx|lux)/gi)) {
    const val = Number(match[1]);
    const unit = match[2]!.toLowerCase();
    if (!Number.isFinite(val)) continue;
    let bucket = unitBuckets.get(unit);
    if (!bucket) {
      bucket = new Set<number>();
      unitBuckets.set(unit, bucket);
    }
    bucket.add(val);
    if (bucket.size >= 2) return true;
  }

  return false;
}

/**
 * Audits biology experimental design answers against the 5 canonical NCEE experimental principles,
 * enforcing a hard gate when the control group is missing (while recognizing valid multi-level mutual control).
 */
export function auditBiologyExperimentDesign(
  studentText: string,
  options?: { requireControlGroup?: boolean }
): BiologyExperimentDesignAudit {
  const text = studentText.normalize("NFKC");
  const requireControl = options?.requireControlGroup ?? true;

  const groupingAndNumbering = /(?:分[为成].*(?:组|份|支)|随机.*均分|平均分[为成]|均分为|甲[、,，]?乙|A[、,，]?B|分组并?编号|若干组|三组|四组|五组)/.test(text);
  const equalIrrelevantVariables = /(?:等量|适量且相等|相同且适宜|生理状况相同|生长状况一致|长势相同|无关变量|同等条件|相同条件|相同时间)/.test(text);
  const mutualControlGradient = hasBiologyMutualControlGradient(text);
  const singleIndependentVariable =
    mutualControlGradient
    || /(?:实验组.*(?:加入|注射|处理|饲喂|施加|光照|温度)|一组.*另一组|甲组.*乙组|A组.*B组|不同(?:浓度|温度|pH|光照)|梯度|分别(?:置于|放在|在|用|加入|滴加|处理|培养))/.test(text);
  const controlGroupPresent =
    mutualControlGradient
    || /(?:对照组|空白对照|自身对照|相互对照|等量生理盐水|等量蒸馏水|等量清水|等量缓冲液|等量溶剂|不做处理|正常条件)/.test(text);
  const observationAndResultConclusionMapping = /(?:测定|观察|记录|检测|统计|比较).*(?:指标|含量|速率|长度|变化|结果|活性|颜色|气泡|沉淀|差异|剩余量|产生量)|若.+则|如果.+说明|预期结果/.test(text);

  const missingPrinciples: string[] = [];
  if (!groupingAndNumbering) missingPrinciples.push("分组编号与随机均分");
  if (!equalIrrelevantVariables) missingPrinciples.push("等量与相同适宜条件控制无关变量");
  if (!singleIndependentVariable) missingPrinciples.push("单一自变量差异处理");
  if (requireControl && !controlGroupPresent) missingPrinciples.push("对照组设置（硬门槛）");
  if (!observationAndResultConclusionMapping) missingPrinciples.push("因变量指标观察及预期结果-结论一一对应");

  const satisfiedCount = 5 - missingPrinciples.length;
  const controlGroupMissingHardGate = requireControl && !controlGroupPresent;
  const recommendedScoreCapRatio = controlGroupMissingHardGate ? 0.5 : undefined;

  const auditNotes = controlGroupMissingHardGate
    ? `触发实验设计对照组缺失硬门槛（建议得分封顶 ≤ 50%）；缺失原则：${missingPrinciples.join("、")}`
    : missingPrinciples.length > 0
      ? `实验设计缺少原则：${missingPrinciples.join("、")}`
      : "实验设计五原则（分组、等量控制、单一变量、对照、结果-结论对应）要素完整";

  return {
    principles: {
      groupingAndNumbering,
      equalIrrelevantVariables,
      singleIndependentVariable,
      controlGroupPresent,
      observationAndResultConclusionMapping
    },
    controlGroupMissingHardGate,
    satisfiedCount,
    missingPrinciples,
    ...(recommendedScoreCapRatio !== undefined ? { recommendedScoreCapRatio } : {}),
    auditNotes
  };
}

/**
 * Audits a genetic diagram (`遗传图解`) transcription or structured diagram observation
 * against the mandatory NCEE scoring elements.
 */
export function auditGeneticDiagramElements(diagramTextOrObservation: string): BiologyGeneticDiagramAudit {
  const text = diagramTextOrObservation.normalize("NFKC");

  const checks: ReadonlyArray<{ key: string; label: string; pattern: RegExp }> = [
    { key: "generation_labels", label: "亲代/子代符号(P、F1/F2)", pattern: /\bP\b|亲代|亲本/i },
    { key: "offspring_label", label: "子代标识(F1/F2)", pattern: /F\s*_?\{?[12]\}?|子一代|子二代|子代/i },
    { key: "cross_and_arrow", label: "杂交/自交符号(×/⊗)与遗传箭头(↓)", pattern: /[×⊗↓→]|\\times|\\otimes|杂交|自交/ },
    { key: "parent_phenotype", label: "亲代表现型标注", pattern: /表现型|表型|高茎|矮茎|红花|白花|正常|患病|显性|隐性|长翅|残翅|灰身|黑身|圆粒|皱粒|黄色|绿色/ },
    { key: "parent_genotype", label: "亲代基因型标注", pattern: /[A-Z][a-z]|[A-Z]{2}|[a-z]{2}|[XZ]\^/ },
    { key: "gametes", label: "配子标注", pattern: /配子|gamete/i },
    { key: "offspring_ratio", label: "子代比例标注", pattern: /\d+\s*[:：]\s*\d+|比例|全部为|均为|100%/ }
  ];

  const presentElements: string[] = [];
  const missingElements: string[] = [];

  for (const c of checks) {
    if (c.pattern.test(text)) {
      presentElements.push(c.label);
    } else {
      missingElements.push(c.label);
    }
  }

  const completenessRatio = checks.length > 0 ? presentElements.length / checks.length : 1;
  const auditNotes = missingElements.length === 0
    ? "遗传图解核心规范要素（P/F1、×/⊗箭头、表现型、基因型、配子、子代比例）均已出现"
    : `遗传图解疑似缺少规范要素：${missingElements.join("、")}`;

  return {
    presentElements,
    missingElements,
    completenessRatio,
    auditNotes
  };
}

function verifyBiologyAtomicAnswer(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
  const result = verifyBiologyAnswerAgainstRules(input.studentExpr, input.rules);
  if (result.status === "no_match") {
    return null;
  }

  const allCandidates = [...new Set([input.studentExpr, ...(input.ambiguousCandidates ?? [])].map((c) => c.trim()).filter(Boolean))];
  const matchingCandidates: string[] = [];
  const nonMatchingCandidates: string[] = [];

  for (const cand of allCandidates) {
    const cRes = verifyBiologyAnswerAgainstRules(cand, input.rules);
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
    advisoryNotes.push("生物候选存在正误分歧（疑似形近错字或基因型大小写/上标歧义），须经 4x 微距复核");
  }
  if (result.kind === "typo_veto" || (result.kind === "genotype" && result.status === "contradictory")) {
    vetoReason = result.reason;
  }

  const digestParts = [`[生物确定性校验:${result.kind}] ${result.status} — ${result.reason}`];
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

function auditBiologySubjectiveResponse(input: SubjectivePointAuditInput): SubjectivePointAuditOutput | null {
  const text = input.studentTranscription.trim();
  if (!text) return null;

  const findings: SubjectivePointAuditFinding[] = [];
  const extraReviewReasons: string[] = [];
  const extraConflictTriggers: NextGenConflictTrigger[] = [];
  const contextCorpus = `${input.rubric.title} ${input.subquestion.title} ${input.questionText ?? ""}`;

  // 1. Genetic diagram mandatory checklist audit
  if (input.gradingParadigm === "visual_diagram" && /遗传图解|图解/.test(contextCorpus)) {
    const diagAudit = auditGeneticDiagramElements(text);
    if (diagAudit.missingElements.length > 0) {
      findings.push({
        kind: "diagram_feature_missing",
        subquestionId: input.subquestion.id,
        severity: "warning",
        reason: diagAudit.auditNotes
      });
    }
  }

  // 2. Experimental design 5-principle & control-group hard gate
  if (
    input.gradingParadigm === "point_matching"
    && /实验思路|实验设计|实验步骤|设计实验|探究实验|验证实验/.test(contextCorpus)
  ) {
    const expAudit = auditBiologyExperimentDesign(text, { requireControlGroup: true });
    if (expAudit.controlGroupMissingHardGate) {
      const capMaxScore = Math.floor(input.subquestion.maxScore * 0.5 * 2) / 2;
      findings.push({
        kind: "custom_audit",
        subquestionId: input.subquestion.id,
        severity: "cap_score",
        reason: expAudit.auditNotes,
        capMaxScore,
        requiresHumanReview: true,
        conflictTrigger: "judge_uncertain_or_risk"
      });
      extraReviewReasons.push(`小问 ${input.subquestion.title} 实验设计缺失对照组，触发封顶上限 ${capMaxScore} 分`);
      extraConflictTriggers.push("judge_uncertain_or_risk");
    } else if (expAudit.missingPrinciples.length > 0) {
      findings.push({
        kind: "custom_audit",
        subquestionId: input.subquestion.id,
        severity: "warning",
        reason: expAudit.auditNotes
      });
    }
  }

  // 3. Long-sentence mechanism causal chain audit & terminology typo check
  if (input.gradingParadigm === "point_matching") {
    for (const sp of input.subquestion.scorePoints) {
      const typo = checkBiologyTypoVeto(text, `${sp.title} ${sp.expected}`);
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

    const chainPoints = input.subquestion.scorePoints.filter((sp) => sp.expected.trim().length >= 3);
    if (chainPoints.length >= 3) {
      const nodes = chainPoints.map((sp) => ({
        label: sp.title || sp.expected.slice(0, 12),
        keywords: sp.expected
          .normalize("NFKC")
          .split(/[，,、;；。→\->\s]+/)
          .map((tok) => tok.trim())
          .filter((tok) => tok.length >= 2)
      }));
      const causalAudit = auditBiologyCausalChain({
        studentText: text,
        orderedCausalNodes: nodes
      });
      if (causalAudit.causalBreaks.length > 0 || causalAudit.directionInversions.length > 0) {
        findings.push({
          kind: "causal_chain_gap",
          subquestionId: input.subquestion.id,
          severity: causalAudit.directionInversions.length > 0 ? "review_required" : "warning",
          reason: causalAudit.auditNotes,
          ...(causalAudit.directionInversions.length > 0 ? { requiresHumanReview: true } : {})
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

export const biologyVerifierPlugin: SubjectVerifierPlugin = {
  subject: "biology",
  displayName: "生物",
  verifyAtomicAnswer: verifyBiologyAtomicAnswer,
  auditSubjectiveResponse: auditBiologySubjectiveResponse
};

export default biologyVerifierPlugin;
