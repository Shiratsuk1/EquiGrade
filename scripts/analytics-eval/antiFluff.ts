import type { DiagnosticEvalSubmission } from "./contract.js";
import { renderBlindedMarkdown } from "./contract.js";
import { PHYSICS_COMPETENCY_KEYS, WRONG_ANSWER_CATEGORIES } from "../../shared/learningAnalyticsTypes.js";

export interface FluffHit {
  phrase: string;
  category: "pure_fluff_cliche" | "vague_prescription" | "generic_bucket" | "tautology";
  anchored: boolean;
  sentence: string;
  weight: number;
}

export interface JargonLeakHit {
  token: string;
  kind: "camel_case_stat_key" | "internal_enum" | "grading_audit_leak" | "raw_id_in_prose";
  excerpt: string;
}

export interface AntiFluffReport {
  totalChars: number;
  totalSentences: number;
  pureFluffCount: number;
  anchoredClichéCount: number;
  fluffRatePer1000Chars: number;
  fluffSentenceRatio: number;
  concreteAnchorCount: number;
  anchorDensityPer1000Chars: number;
  jargonLeakCount: number;
  tautologyCount: number;
  genericBucketCount: number;
  duplicateSentenceRatio: number;
  deterministicD3Score: number;
  penalties: Array<{
    code: string;
    severity: "critical" | "major" | "minor";
    pointsDeducted: number;
    detail: string;
  }>;
  fluffHits: FluffHit[];
  jargonHits: JargonLeakHit[];
}

/**
 * Exhaustive Chinese K-12 teacher feedback cliché & fluff patterns.
 * Weight reflects severity when appearing WITHOUT a concrete physics/equation/step anchor.
 */
const FLUFF_RULES: ReadonlyArray<{
  pattern: RegExp;
  label: string;
  category: FluffHit["category"];
  weight: number;
}> = [
  // Pure pedagogical empty clichés
  { pattern: /加强(?:相关)?(?:题目|习题|专项)?练习/g, label: "加强练习", category: "pure_fluff_cliche", weight: 3.0 },
  { pattern: /多做(?:同类|相关|类似)?(?:练习|题目|习题)/g, label: "多做练习", category: "pure_fluff_cliche", weight: 3.0 },
  { pattern: /(?:注意|认真|仔细|细致|强化)(?:读题|审题)/g, label: "注意/认真审题", category: "pure_fluff_cliche", weight: 3.0 },
  { pattern: /(?:夯实|巩固|打牢|强化)(?:学科)?基础(?:知识)?/g, label: "夯实/巩固基础", category: "pure_fluff_cliche", weight: 3.0 },
  { pattern: /提高计算(?:准确性|能力|准确率|水平)/g, label: "提高计算准确性/能力", category: "pure_fluff_cliche", weight: 2.8 },
  { pattern: /举一反三/g, label: "举一反三", category: "pure_fluff_cliche", weight: 2.5 },
  { pattern: /查漏补缺/g, label: "查漏补缺", category: "pure_fluff_cliche", weight: 2.5 },
  { pattern: /避免(?:今后|下次|以后)?(?:犯|出现)?类似错误/g, label: "避免类似错误", category: "pure_fluff_cliche", weight: 2.5 },
  { pattern: /做到(?:审题清晰|不丢分|少丢分|规范作答)/g, label: "做到不丢分/规范作答", category: "pure_fluff_cliche", weight: 2.2 },
  { pattern: /(?:粗心大意|马虎大意|不够细心|不够认真)/g, label: "粗心/马虎大意", category: "pure_fluff_cliche", weight: 2.2 },
  { pattern: /(?:理解不够透彻|掌握不够牢固|掌握不牢|运用不够熟练|有待进一步提高|有待加强)/g, label: "掌握不牢/有待提高", category: "pure_fluff_cliche", weight: 2.2 },
  { pattern: /(?:培养|提升|增强|锻炼)(?:学生的)?(?:物理思维|逻辑思维|分析问题|综合运用|解题|审题)(?:与解决问题的)?能力/g, label: "培养/提升XX能力", category: "vague_prescription", weight: 2.5 },
  { pattern: /(?:加强|强化)(?:针对性)?(?:训练|辅导|巩固|指导|讲解)/g, label: "加强针对性训练/辅导", category: "vague_prescription", weight: 2.2 },
  { pattern: /(?:养成良好的|端正)(?:解题习惯|答题习惯|学习态度|计算习惯)/g, label: "养成良好解题习惯", category: "vague_prescription", weight: 2.0 },
  { pattern: /(?:及时复习|课后复习|温故知新|总结反思|整理错题本)/g, label: "整理错题本/总结反思", category: "vague_prescription", weight: 1.8 },
  // Generic catch-all buckets forbidden by teacher-ux-audit Gate 2
  { pattern: /物理建模与代数计算错误/g, label: "大杂烩兜底桶：物理建模与代数计算错误", category: "generic_bucket", weight: 4.0 },
  { pattern: /(?:综合应用能力不足|知识点掌握不全面|解题规范性欠缺)/g, label: "泛化能力标签", category: "generic_bucket", weight: 3.0 },
  // Tautological grading restatements
  { pattern: /参考答案为[^。；\n]{1,25}考生(?:选|填|写)[^。；\n]{1,25}(?:故|因此)?判定为(?:错误|不正确)/g, label: "判决书式同义反复", category: "tautology", weight: 4.0 },
  { pattern: /未得出正确(?:最终)?答案(?:导致|造成|故)?失分/g, label: "同义反复失分说明", category: "tautology", weight: 3.0 }
];

/** Concrete physics / mathematical / step-level anchor signals in a sentence */
const CONCRETE_ANCHOR_RE =
  /\$[^$]+\$|\\[A-Za-z]+|[=<>≠≤≥±√]|(?:第\s*[（(]?\d+[)）]?\s*[问空步])|(?:样本\s*#?\d+)|(?:\d+(?:\.\d+)?\s*(?:m\/s|cm|mm|kg|N\/m|m|s|J|N|V|A|Ω|eV|°|分|人|份|%))|(?:[A-D]\s*项|选项\s*[A-D])|(?:斜率|截距|面积|圆弧|切线|向心力|动能定理|动量守恒|胡克定律|重垂线|逐差|共速|摩擦力|竖直分速度|水平位移|有效数字|估读|尾零)/g;

const LEAKED_STAT_KEYS_RE =
  /\b(?:masteryRate|scoreRate|difficultyIndex|discriminationIndex|shareOfTotalLostPoints|shareOfSubquestionLoss|shareOfWrong|shareOfCohort|fullScoreRate|zeroScoreRate|wroteWrongCount|omittedCount|pureBlankCount|pureBlankSheetCount|attemptedZeroScoreCount|attemptedMissingResultCount|alteredToWrongCount|evaluatedSampleCount|isSteepDropoff|isKeyBottleneck|affectedRecordIds|subquestionId)\b/g;

const GRADING_AUDIT_LEAK_RE =
  /首轮识别为|局部视觉复核确认|终审裁决|已校正最终答案满分直通口径|直通\s*\d+\s*人\s*\+\s*步骤挽回|非全对动笔卷挽回率|代数等价自动合并|模型路由\s*cohort_|置信度\s*0\.\d{2}|\b(?:not_satisfied|synthetic_missing|insufficient_evidence|no_effective_answer)\b/g;

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function splitSentences(text: string): string[] {
  return text
    .split(/(?:[。！？!?\n]+|；+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

function collectTeacherFacingText(sub: DiagnosticEvalSubmission): string {
  const parts: string[] = [
    sub.executiveSummary,
    sub.sampleScopeAssessment.generalizationPolicy,
    sub.classroomPlaybook.openingEntryPoint
  ];
  for (const f of sub.findings) {
    parts.push(f.title, f.claim, f.mechanismAnalysis);
    if (f.surfaceVsDeepDistinction) parts.push(f.surfaceVsDeepDistinction);
    if (f.counterexamplesOrLimits) parts.push(f.counterexamplesOrLimits);
    for (const a of f.evidenceAnchors) {
      if (a.note) parts.push(a.note);
    }
  }
  for (const g of sub.hiddenSubgroups) {
    parts.push(g.label, g.distinguishingMechanism);
  }
  for (const s of sub.classroomPlaybook.lectureSteps) {
    parts.push(s.title, s.classroomQuestion, s.boardAction);
  }
  for (const p of sub.classroomPlaybook.anonymizedContrastPairs) {
    parts.push(p.title, p.teachingPrompt);
  }
  for (const inv of sub.classroomPlaybook.stratifiedInterventions) {
    parts.push(inv.targetGroupLabel, inv.targetMechanism, inv.interventionGoal, inv.variantTaskPrompt);
    if (inv.expectedCheck) parts.push(inv.expectedCheck);
  }
  for (const abs of sub.abstentionsAndLimitations) {
    parts.push(abs.topic, abs.reason);
  }
  return parts.filter(Boolean).join("\n");
}

export function runAntiFluffAudit(sub: DiagnosticEvalSubmission): AntiFluffReport {
  const prose = collectTeacherFacingText(sub);
  const fullMarkdown = sub.renderedMarkdown?.trim() || renderBlindedMarkdown(sub);
  const sentences = splitSentences(prose);
  const totalChars = prose.replace(/\s+/g, "").length;

  const fluffHits: FluffHit[] = [];
  const fluffSentenceIndexes = new Set<number>();
  let concreteAnchorCount = 0;

  for (let i = 0; i < sentences.length; i += 1) {
    const sentence = sentences[i]!;
    const anchors = sentence.match(CONCRETE_ANCHOR_RE) ?? [];
    concreteAnchorCount += anchors.length;
    const isAnchored = anchors.length >= 2;

    for (const rule of FLUFF_RULES) {
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.pattern.exec(sentence)) !== null) {
        const anchored = rule.category === "generic_bucket" || rule.category === "tautology" ? false : isAnchored;
        fluffHits.push({
          phrase: match[0],
          category: rule.category,
          anchored,
          sentence: sentence.slice(0, 120),
          weight: anchored ? rule.weight * 0.35 : rule.weight
        });
        if (!anchored) fluffSentenceIndexes.add(i);
      }
    }
  }

  // Jargon & field-lineage leak scan across prose + renderedMarkdown
  const jargonHits: JargonLeakHit[] = [];
  const scanTarget = prose;

  for (const m of scanTarget.matchAll(LEAKED_STAT_KEYS_RE)) {
    jargonHits.push({
      token: m[0],
      kind: "camel_case_stat_key",
      excerpt: scanTarget.slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + 40)
    });
  }
  for (const m of scanTarget.matchAll(GRADING_AUDIT_LEAK_RE)) {
    jargonHits.push({
      token: m[0],
      kind: "grading_audit_leak",
      excerpt: scanTarget.slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + 40)
    });
  }
  for (const m of scanTarget.matchAll(RAW_UUID_RE)) {
    jargonHits.push({
      token: m[0],
      kind: "raw_id_in_prose",
      excerpt: scanTarget.slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + 45)
    });
  }
  const internalEnums = [...PHYSICS_COMPETENCY_KEYS, ...WRONG_ANSWER_CATEGORIES];
  for (const enumKey of internalEnums) {
    const re = new RegExp(`\\b${enumKey}\\b`, "g");
    for (const m of scanTarget.matchAll(re)) {
      jargonHits.push({
        token: m[0],
        kind: "internal_enum",
        excerpt: scanTarget.slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + 40)
      });
    }
  }

  // Duplicate/redundant sentence detection (information padding penalty)
  const normSentences = sentences.map((s) => s.replace(/[\s，,、。；;：:（）()「」""'']/g, "").toLowerCase());
  const seen = new Set<string>();
  let dupCount = 0;
  for (const ns of normSentences) {
    if (ns.length < 14) continue;
    if (seen.has(ns)) dupCount += 1;
    else seen.add(ns);
  }
  const duplicateSentenceRatio = sentences.length > 0 ? dupCount / sentences.length : 0;

  const pureFluffCount = fluffHits.filter((h) => !h.anchored).length;
  const anchoredClichéCount = fluffHits.filter((h) => h.anchored).length;
  const tautologyCount = fluffHits.filter((h) => h.category === "tautology").length;
  const genericBucketCount = fluffHits.filter((h) => h.category === "generic_bucket").length;
  const fluffWeightSum = fluffHits.reduce((acc, h) => acc + h.weight, 0);

  const scale1k = Math.max(1, totalChars / 1000);
  const fluffRatePer1000Chars = Number((pureFluffCount / scale1k).toFixed(2));
  const fluffSentenceRatio = sentences.length > 0 ? Number((fluffSentenceIndexes.size / sentences.length).toFixed(4)) : 0;
  const anchorDensityPer1000Chars = Number((concreteAnchorCount / scale1k).toFixed(2));

  // Score calculation (0-100)
  let score = 92;
  // Bonus for rich concrete anchor density (up to +8)
  const densityBonus = Math.min(8, Math.max(0, (anchorDensityPer1000Chars - 12) * 0.4));
  score += densityBonus;

  // Penalty for low anchor density (< 10 anchors per 1k chars)
  if (anchorDensityPer1000Chars < 10) {
    score -= Math.min(25, (10 - anchorDensityPer1000Chars) * 2.5);
  }
  // Severe penalty for fluff
  score -= Math.min(55, fluffWeightSum * 4.5);
  // Penalty for machine jargon leaks (Teacher UX Gate 1)
  score -= Math.min(30, jargonHits.length * 6);
  // Penalty for repetition / padding
  if (duplicateSentenceRatio > 0.08) {
    score -= Math.min(20, (duplicateSentenceRatio - 0.08) * 120);
  }
  // Penalty if output is bloated (> 12,000 chars for a single question cohort without proportional anchors)
  if (fullMarkdown.length > 14_000 && anchorDensityPer1000Chars < 18) {
    score -= 10;
  }

  const deterministicD3Score = Math.max(0, Math.min(100, Math.round(score)));

  const penalties: AntiFluffReport["penalties"] = [];
  if (pureFluffCount >= 3 || fluffRatePer1000Chars >= 2.0) {
    penalties.push({
      code: "P_FLUFF_EXCESSIVE",
      severity: pureFluffCount >= 6 ? "critical" : "major",
      pointsDeducted: Math.min(15, pureFluffCount * 2),
      detail: `检出 ${pureFluffCount} 处无具体锚点支撑的空泛套话（密度 ${fluffRatePer1000Chars}/千字）：${fluffHits.filter((h) => !h.anchored).slice(0, 5).map((h) => h.phrase).join("、")}`
    });
  }
  if (genericBucketCount > 0) {
    penalties.push({
      code: "P_GENERIC_BUCKET",
      severity: "major",
      pointsDeducted: Math.min(12, genericBucketCount * 6),
      detail: `命中 ${genericBucketCount} 处笼统兜底桶/泛化能力标签`
    });
  }
  if (tautologyCount > 0) {
    penalties.push({
      code: "P_TAUTOLOGY",
      severity: "major",
      pointsDeducted: Math.min(10, tautologyCount * 5),
      detail: `命中 ${tautologyCount} 处判决书式同义反复`
    });
  }
  if (jargonHits.length > 0) {
    penalties.push({
      code: "P_UX_JARGON_LEAK",
      severity: jargonHits.length >= 3 ? "critical" : "major",
      pointsDeducted: Math.min(15, jargonHits.length * 4),
      detail: `违反教师界面零黑话门禁：外泄 ${jargonHits.length} 处内部字段/枚举/判分日志（如 ${jargonHits.slice(0, 4).map((j) => j.token).join(", ")}）`
    });
  }

  return {
    totalChars,
    totalSentences: sentences.length,
    pureFluffCount,
    anchoredClichéCount,
    fluffRatePer1000Chars,
    fluffSentenceRatio,
    concreteAnchorCount,
    anchorDensityPer1000Chars,
    jargonLeakCount: jargonHits.length,
    tautologyCount,
    genericBucketCount,
    duplicateSentenceRatio: Number(duplicateSentenceRatio.toFixed(4)),
    deterministicD3Score,
    penalties,
    fluffHits: fluffHits.slice(0, 30),
    jargonHits: jargonHits.slice(0, 20)
  };
}
