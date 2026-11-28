import { resolveRubricProfile } from "../../shared/subjectPacks.js";
import {
  PHYSICS_COMPETENCY_LABELS,
  type CohortAnalyticsL1Report,
  type CohortCommonWeaknessItem,
  type CrossSubquestionDependencyEdge,
  type DeepCohortDiagnosisV3,
  type DeepDiagnosisAbstentionItem,
  type DeepDiagnosisContrastPair,
  type DeepDiagnosisEvidenceAnchor,
  type DeepDiagnosisHiddenSubgroup,
  type DeepDiagnosisReliabilityLevel,
  type DeepDiagnosisStratifiedIntervention,
  type DeepDiagnosisVerifiedFinding,
  type PhysicsCompetencyKey
} from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import {
  normalizeCjkScriptsInLatex,
  sanitizeAnalyticsProse,
  sanitizeShortTagDisplay,
  wrapUndelimitedLatexInProse
} from "../learningAnalyticsProse.js";
import {
  extractRichRecordProfiles,
  formatReadableSubqLabel,
  type RichRecordProfile
} from "./deterministicProber.js";

// ============================================================================
// Text Sanitization & Zero-Leak Guard (UX Gate 1 + D3 Anti-Fluff)
// ============================================================================

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SITE_HASH_ID_RE = /\b(?:zhixue|ruiya|mock|web|page|task)[:：_-][a-f0-9]{6,}\b/gi;
const STANDALONE_HEX_HASH_RE = /(?<![A-Za-z0-9\\])[a-f0-9]{8,}(?![A-Za-z0-9])/gi;
const OVERGENERALIZING_PHRASES_RE =
  /全班普遍|大多数学生都|绝大多数(?:同学|学生)|班级整体规律|普遍规律|全年级共性|系统性规律|显著反映出全班/g;
const STRONG_CAUSAL_PHRASES_RE =
  /直接导致了第|必然导致|根本原因在于第|因果关系明确|由此必然引发/g;

const DOMAIN_SKILL_SLUG_MAP: Readonly<Record<string, string>> = {
  energy_conservation_modeling: "能量守恒与系统建模",
  elastic_collision_condition_judgment: "弹性碰撞与二次碰撞判据",
  newton_second_law_kinematics: "牛顿第二定律与运动学联立",
  score_path_divergence: "同分异因路径分化",
  final_result_units_coefficient: "结果表达式量纲与系数核验",
  momentum_conservation_modeling: "动量守恒建模与对象界定",
  kinematics_equation_application: "运动学公式与位移联立",
  circular_motion_dynamics: "圆周运动向心力动力学分析",
  work_energy_theorem: "动能定理与变力做功分析",
  projectile_motion_analysis: "平抛运动分解与几何约束",
  experiment_reading_sigfigs: "实验读数与有效数字规范",
  experiment_graph_fitting: "实验作图与图像斜率截距",
  experiment_error_and_procedure: "实验原理与操作条件判据",
  nuclear_reaction_conservation: "核反应方程与半衰期计算",
  ideal_gas_thermodynamics: "理想气体状态变化与热力学定律"
};

const PURE_FLUFF_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/物理建模与代数计算错误/g, "关键规律列式与后续化简分叉"],
  [/综合应用能力不足/g, "多步关联条件衔接不足"],
  [/知识点掌握不全面/g, "特定环节边界条件遗漏"],
  [/解题规范性欠缺/g, "有效数字与符号书写规范失分"],
  [/加强(?:相关)?(?:题目|习题|专项)?练习[，,。.]?/g, ""],
  [/多做(?:同类|相关|类似)?(?:练习|题目|习题)[，,。.]?/g, ""],
  [/(?:注意|认真|仔细|细致|强化)(?:读题|审题)[，,。.]?/g, ""],
  [/(?:夯实|巩固|打牢|强化)(?:学科)?基础(?:知识)?[，,。.]?/g, ""],
  [/举一反三[，,。.]?/g, ""],
  [/查漏补缺[，,。.]?/g, ""],
  [/避免(?:今后|下次|以后)?(?:犯|出现)?类似错误[，,。.]?/g, ""],
  [/(?:粗心大意|马虎大意|不够细心|不够认真)[，,。.]?/g, ""],
  [/首轮识别为[“"][^”"]*[”"][；;，,]?\s*/g, ""],
  [/局部视觉复核确认[^。；\n]*[。；]?\s*/g, ""],
  [/\b2-?Medoid\b|K-?Medoids?/gi, "同分路径分群"],
  [/列联表/g, "跨问交叉统计"],
  [/可靠度\s*high\b/gi, "高可靠度"],
  [/可靠度\s*moderate\b/gi, "中等可靠度"],
  [/可靠度\s*low\b/gi, "低可靠度"],
  [/可靠度\s*insufficient\b/gi, "样本不足"],
  [/可靠度\s*robust\b/gi, "高可靠度"]
];

function sanitizeOutsideMathBlocks(text: string, transformPlain: (plain: string) => string): string {
  // Preserve `$...$` and `$$...$$` segments untouched while scrubbing internal tokens from plain prose
  const parts = text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? normalizeCjkScriptsInLatex(part) : transformPlain(part)))
    .join("");
}

export function sanitizeDomainSkillTag(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const mapped = DOMAIN_SKILL_SLUG_MAP[trimmed.toLowerCase()];
  if (mapped) return mapped;
  const cleaned = sanitizeShortTagDisplay(trimmed);
  // Never expose unmapped pure ASCII snake_case slugs to teachers (UX Gate 1)
  if (/^[a-z0-9_ -]+$/i.test(cleaned) && cleaned.includes("_")) {
    return undefined;
  }
  return cleaned || undefined;
}

export function calibratePhysicsCompetencyKey(
  item: Pick<CohortCommonWeaknessItem, "competencyKey" | "specificWeaknessTitle" | "evidenceSummary" | "teachingPrescription">
): PhysicsCompetencyKey {
  const haystack = `${item.specificWeaknessTitle} ${item.evidenceSummary} ${item.teachingPrescription}`;
  const isSuspiciousDefault =
    (item.competencyKey === "non_origin_kinematics" && !/非起点|逐差|打点计时器|闪光照片|频闪/.test(haystack))
    || (item.competencyKey === "experiment_condition_judgment" && !/实验|器材|操作|多选|选项|干扰项|游标|弹簧|平抛轨迹|打点/.test(haystack));
  if (isSuspiciousDefault) {
    if (/有效数字|估读|尾零|分度值|刻度/.test(haystack)) return "instrument_sigfigs_and_reading";
    if (/量纲|单位|数量级|倍率|cm|mm|10\^/.test(haystack)) return "unit_scale_and_dimension";
    if (/图像|斜率|截距|面积|作图|描点/.test(haystack)) return "graph_physics_translation";
    if (/正负|极性|方向|反号|负号|符号/.test(haystack)) return "sign_direction_and_polarity";
    if (/实验|器材|操作|多选|选项|干扰项/.test(haystack)) return "experiment_condition_judgment";
    if (/空白|留白|时间分配|未结题|停笔/.test(haystack)) return "exam_pacing_and_blank";
    if (/能量|动量|碰撞|受力|隔离|牛顿|几何|向心力|圆弧|传送带|摆动|平抛|约束/.test(haystack)) return "geometry_and_coupling";
    if (/化简|代数|系数|极值|半衰期|核反应|方程|算术|分数/.test(haystack)) return "symbolic_algebra_and_extrema";
  }
  return item.competencyKey;
}

export function sanitizeDeepDiagnosisText(
  raw: string | undefined | null,
  options?: { softenGeneralization?: boolean; softenCausality?: boolean; enableFormulaWrap?: boolean }
): string {
  if (!raw) return "";
  let text = String(raw).trim();
  if (!text) return "";

  text = normalizeCjkScriptsInLatex(text)
    .replace(RAW_UUID_RE, "某匿名样本")
    .replace(SITE_HASH_ID_RE, "某匿名样本")
    .replace(STANDALONE_HEX_HASH_RE, (m) => (/^\d+$/.test(m) ? m : "某匿名样本"))
    .replace(/第\s*[（(]\s*sub_(\d+)(?:_(\d+))?\s*[)）]\s*问?/gi, (_m, a: string, b?: string) => (b ? `第(${a})问第${b}空` : `第(${a})问`))
    .replace(/\bsub_(\d+)(?:_(\d+))?\b/gi, (_m, a: string, b?: string) => (b ? `第(${a})问第${b}空` : `第(${a})问`))
    .replace(/\bpt_(\d+)(?:_(\d+))?\b/gi, (_m, a: string, b?: string) => (b ? `步骤 ${a}-${b}` : `步骤 ${a}`))
    .replace(/(?<=学生|该生|同学|答卷)[，,、\s]*它(?=们?需要|在|的|把|将|写|漏|错)/g, "该生");

  for (const [re, rep] of PURE_FLUFF_REPLACEMENTS) {
    text = text.replace(re, rep);
  }

  // Scrub internal aliases (`S02`, `S42`, `F1`/`F5`), raw step codes (`2_3`, `1_2`, `3_1`),
  // and stray English snake_case identifiers ONLY outside `$...$` math blocks!
  text = sanitizeOutsideMathBlocks(text, (plain) =>
    plain
      .replace(/(?<![A-Za-z0-9\\])S(\d{2,3})(?![A-Za-z0-9_])/g, "样本 #$1")
      .replace(/(?<![A-Za-z0-9\\])F([1-9]\d?)(?=(?:\s|[，。；：:、)）\]】]|与|和|中|的))/g, "发现 $1")
      .replace(/(?<![A-Za-z0-9\\])(\d)_(\d)(?![A-Za-z0-9_])/g, "第($1)问第$2步")
      .replace(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g, (slug) => {
        if (DOMAIN_SKILL_SLUG_MAP[slug]) return DOMAIN_SKILL_SLUG_MAP[slug]!;
        // Preserve short physics/math subscript variables like v_y, v_x, v_0, y_a, a_1, f_2
        if (slug.length < 6 || !/(?:[a-z]{3,}_[a-z]{2,}|[a-z]{2,}_[a-z]{3,})/.test(slug)) {
          return slug;
        }
        return "";
      })
      .replace(/(?:样本\s*){2,}#/g, "样本 #")
      .replace(/(?:跨问){2,}/g, "跨问")
  );

  if (options?.softenGeneralization) {
    text = text.replace(OVERGENERALIZING_PHRASES_RE, "当前已观测到的部分个案中");
  }
  if (options?.softenCausality) {
    text = text.replace(STRONG_CAUSAL_PHRASES_RE, "在统计上与以下现象共同出现，但不构成必然因果：");
  }

  // Run standard analytics prose pipeline (handles literal `\n`, leaked keys/enums, and `$...$` math wrapping)
  text = sanitizeAnalyticsProse(text);
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([，。；：、！？])/g, "$1")
    .replace(/([，。；：、]){2,}/g, "$1")
    .trim();
}

export function sanitizeQuoteForDisplay(rawQuote: string | undefined | null): string {
  if (!rawQuote) return "";
  const cleaned = normalizeCjkScriptsInLatex(String(rawQuote).trim())
    .replace(/\\n(?=[A-Za-z0-9\s（(【\u3400-\u9fff])/g, "；")
    .replace(/\r?\n+/g, "；")
    .trim();
  if (!cleaned) return "";
  if (/\\[A-Za-z]+|[_^]/.test(cleaned) && !cleaned.includes("$")) {
    return wrapUndelimitedLatexInProse(cleaned);
  }
  return cleaned;
}

export function buildCleanGeneralizationPolicy(
  sampleCount: number,
  reliabilityLevel: DeepDiagnosisReliabilityLevel,
  rawPolicy?: string
): string {
  const cleaned = rawPolicy ? sanitizeDeepDiagnosisText(rawPolicy, { softenGeneralization: sampleCount < 15 }) : "";
  const hasRealChineseSentence = /[\u3400-\u9fff]{6,}/.test(cleaned) && !/^[a-z0-9_ -]+$/i.test(cleaned);
  if (hasRealChineseSentence && sampleCount >= 8) {
    return cleaned;
  }
  if (sampleCount < 8 || reliabilityLevel === "insufficient") {
    return `当前有效答卷仅 ${sampleCount} 份，统计效力不足；以下分析仅限已观察到的个案卷面现象，严禁外推为全体学生共性结论。`;
  }
  if (sampleCount < 15 || reliabilityLevel === "low_sample_exploratory") {
    return `当前有效答卷共 ${sampleCount} 份（小样本范围），结论严格限定在已核验的局部学生范围，不宜直接推断大群体趋势。`;
  }
  return `基于 ${sampleCount} 份有效答卷的全量统计与卷面证据核验，所有占比均按实际参评有效分母口径计算。`;
}

/**
 * Idempotent read-time / persistence sanitizer for DeepCohortDiagnosisV3:
 * guarantees zero English snake_case leaks, zero internal Sxx/Fxx/2_3 tokens, and clean KaTeX-safe quotes.
 */
export function sanitizeDeepDiagnosisObject(dd: DeepCohortDiagnosisV3): DeepCohortDiagnosisV3 {
  const n = dd.sampleScopeAssessment.sampleCount;
  const softenGeneralization = n < 15;
  const cleanText = (s: string | undefined) => sanitizeDeepDiagnosisText(s, { softenGeneralization });

  return {
    ...dd,
    sampleScopeAssessment: {
      ...dd.sampleScopeAssessment,
      generalizationPolicy: buildCleanGeneralizationPolicy(
        n,
        dd.sampleScopeAssessment.reliabilityLevel,
        dd.sampleScopeAssessment.generalizationPolicy
      ),
      ...(dd.sampleScopeAssessment.honestBoundaryNote
        ? { honestBoundaryNote: cleanText(dd.sampleScopeAssessment.honestBoundaryNote) }
        : {})
    },
    openingEntryPoint: cleanText(dd.openingEntryPoint),
    verifiedFindings: dd.verifiedFindings.map((f) => {
      const cleanTag = sanitizeDomainSkillTag(f.domainSkillTag);
      return {
        ...f,
        title: cleanText(f.title),
        ...(cleanTag ? { domainSkillTag: cleanTag } : { domainSkillTag: undefined }),
        denominatorLabel: cleanText(f.denominatorLabel),
        claim: cleanText(f.claim),
        mechanismAnalysis: cleanText(f.mechanismAnalysis),
        ...(f.surfaceVsDeepDistinction ? { surfaceVsDeepDistinction: cleanText(f.surfaceVsDeepDistinction) } : {}),
        counterexamplesOrLimits: cleanText(f.counterexamplesOrLimits),
        evidenceAnchors: f.evidenceAnchors.map((a) => ({
          ...a,
          quote: sanitizeQuoteForDisplay(a.quote),
          ...(a.note ? { note: cleanText(a.note) } : {})
        }))
      };
    }),
    hiddenSubgroups: dd.hiddenSubgroups.map((sg) => ({
      ...sg,
      label: cleanText(sg.label),
      scoreRangeDescription: cleanText(sg.scoreRangeDescription),
      distinguishingMechanism: cleanText(sg.distinguishingMechanism),
      ...(sg.stratifiedStrategy ? { stratifiedStrategy: cleanText(sg.stratifiedStrategy) } : {}),
      ...(sg.representativeAnchors
        ? {
            representativeAnchors: sg.representativeAnchors.map((a) => ({
              ...a,
              quote: sanitizeQuoteForDisplay(a.quote),
              ...(a.note ? { note: cleanText(a.note) } : {})
            }))
          }
        : {})
    })),
    contrastPairs: dd.contrastPairs.map((cp) => ({
      ...cp,
      title: cleanText(cp.title),
      roleA: sanitizeShortTagDisplay(cp.roleA),
      roleB: sanitizeShortTagDisplay(cp.roleB),
      quoteA: sanitizeQuoteForDisplay(cp.quoteA),
      quoteB: sanitizeQuoteForDisplay(cp.quoteB),
      divergenceSummary: cleanText(cp.divergenceSummary),
      teachingPrompt: cleanText(cp.teachingPrompt),
      ...(cp.counterexampleHint ? { counterexampleHint: cleanText(cp.counterexampleHint) } : {})
    })),
    lectureSteps: dd.lectureSteps.map((st) => ({
      ...st,
      title: cleanText(st.title),
      classroomQuestion: cleanText(st.classroomQuestion),
      boardAction: cleanText(st.boardAction)
    })),
    stratifiedInterventions: dd.stratifiedInterventions.map((inv) => ({
      ...inv,
      targetGroupLabel: cleanText(inv.targetGroupLabel),
      targetMechanism: cleanText(inv.targetMechanism),
      interventionGoal: cleanText(inv.interventionGoal),
      variantTaskPrompt: cleanText(inv.variantTaskPrompt),
      expectedCheck: cleanText(inv.expectedCheck),
      ...(inv.referenceSolution ? { referenceSolution: cleanText(inv.referenceSolution) } : {})
    })),
    abstentionsAndLimitations: dd.abstentionsAndLimitations.map((abs) => ({
      ...abs,
      topic: cleanText(abs.topic),
      reason: cleanText(abs.reason)
    }))
  };
}

export { PHYSICS_COMPETENCY_LABELS };

// ============================================================================
// Quote Grounding Verifier (matches groundingAudit.ts D1 rules)
// ============================================================================

function normalizeForQuoteCheck(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|displaystyle|mathrm|text|textrm|textbf|quad|qquad|,|;|!)/g, "")
    .replace(/\\cdot/g, "")
    .replace(/\\times/g, "*")
    .replace(/[×·]/g, "*")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[\s{}()（）[\]「」『』""''，,。.;；:：]/g, "");
}

function tokenizeQuote(raw: string): string[] {
  const norm = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$/g, " ")
    .replace(/\\(?:left|right|displaystyle|mathrm|text|textrm|quad|qquad)/g, " ")
    .replace(/[，,。.;；:：()（）[\]{}「」『』""'']/g, " ");
  return (norm.match(/\\[a-z]+|[a-z0-9_]+|[\u4e00-\u9fff]{1,2}/g) ?? []).filter((t) => t.length >= 1);
}

export function isQuoteGroundedInProfile(
  quote: string,
  profile: RichRecordProfile,
  subquestionId: string
): boolean {
  const qNorm = normalizeForQuoteCheck(quote);
  if (!qNorm) return false;

  const subqCorpus = profile.corpusBySubq[subquestionId] ?? "";
  const fullCorpus = profile.fullCorpus;
  const sNorm = normalizeForQuoteCheck(subqCorpus);
  const fNorm = normalizeForQuoteCheck(fullCorpus);

  if (qNorm.length >= 2 && (sNorm.includes(qNorm) || fNorm.includes(qNorm))) {
    return true;
  }

  const sq = profile.subquestions[subquestionId];
  if (/^(?:未作答|未动笔空白|空白|无作答|未写出|缺失|blank|missing)$/.test(qNorm)) {
    return Boolean(sq?.isPureBlank || sq?.finalAnswerStatus === "missing");
  }

  const qTokens = tokenizeQuote(quote);
  if (qTokens.length === 0) return false;
  const corpusSet = new Set(tokenizeQuote(`${subqCorpus} ${fullCorpus}`));
  let hit = 0;
  for (const tok of qTokens) {
    if (corpusSet.has(tok) || fNorm.includes(tok)) hit += 1;
  }
  const ratio = hit / qTokens.length;
  const threshold = qTokens.length <= 3 ? 0.66 : 0.52;
  return ratio >= threshold;
}

function resolveGroundedQuote(
  rawQuote: string,
  profile: RichRecordProfile,
  subquestionId: string
): string {
  const trimmed = rawQuote.trim();
  if (trimmed && isQuoteGroundedInProfile(trimmed, profile, subquestionId)) {
    return trimmed;
  }
  const sq = profile.subquestions[subquestionId];
  if (sq?.bestVerbatimQuote) return sq.bestVerbatimQuote;
  const anySq = Object.values(profile.subquestions).find((s) => s.bestVerbatimQuote && !s.isPureBlank);
  return anySq?.bestVerbatimQuote ?? "未动笔空白";
}

function hydrateAnchorFromProfile(
  raw: DeepDiagnosisEvidenceAnchor,
  profile: RichRecordProfile,
  validSubqIds: ReadonlySet<string>,
  fallbackSubqId: string,
  softenGeneralization: boolean
): DeepDiagnosisEvidenceAnchor {
  const sqId = validSubqIds.has(raw.subquestionId)
    ? raw.subquestionId
    : profile.subquestions[fallbackSubqId]
      ? fallbackSubqId
      : Object.keys(profile.subquestions)[0] ?? fallbackSubqId;
  const sq = profile.subquestions[sqId];
  const groundedQuote = resolveGroundedQuote(raw.quote, profile, sqId);

  return {
    recordId: profile.recordId,
    resultId: profile.resultId,
    anonymousCode: profile.anonymousCode,
    subquestionId: sqId,
    ...(raw.pointId ? { pointId: raw.pointId } : {}),
    quote: groundedQuote,
    studentTotalScore: profile.totalScore,
    totalMaxScore: profile.totalMaxScore,
    subquestionScore: sq?.score ?? 0,
    subquestionMaxScore: sq?.maxScore ?? profile.totalMaxScore,
    role: raw.role ?? "supporting",
    ...(raw.note ? { note: sanitizeDeepDiagnosisText(raw.note, { softenGeneralization }) } : {}),
    ...(sq?.cropImageUrl ? { cropImageUrl: sq.cropImageUrl } : {}),
    fullImageUrl: profile.answerImageUrl,
    ...(sq?.focusBoxNormalized ? { focusBoxNormalized: sq.focusBoxNormalized } : {})
  };
}

// ============================================================================
// Stage 4 Deterministic Anti-Hallucination Hydration Gate
// ============================================================================

export function runDeepDiagnosisEvidenceGate(params: {
  template: AnalyticsTemplateSnapshot;
  l1: CohortAnalyticsL1Report;
  profiles: readonly RichRecordProfile[];
  dependencies: readonly CrossSubquestionDependencyEdge[];
  rawDeepDiagnosis: DeepCohortDiagnosisV3;
  fallbackContrastPairs: readonly DeepDiagnosisContrastPair[];
  falsifiedCount?: number;
}): {
  deepDiagnosis: DeepCohortDiagnosisV3;
  filteredAnchorCount: number;
} {
  const { template, l1, profiles, dependencies, rawDeepDiagnosis, fallbackContrastPairs, falsifiedCount = 0 } = params;
  const profileById = new Map(profiles.map((p) => [p.recordId, p]));
  const validSubqIds = new Set(template.rubric.subquestions.map((s) => s.id));
  const validPointIds = new Set(template.rubric.subquestions.flatMap((s) => s.scorePoints.map((pt) => pt.id)));
  const evalCountBySubq = new Map(l1.subquestions.map((s) => [s.subquestionId, s.evaluatedSampleCount || l1.sampleCount]));
  const n = l1.sampleCount;
  const rubricProfile = resolveRubricProfile(template.rubric);
  const enableFormulaWrap = rubricProfile.subjectPack.rendererPolicy.autoDetectInlineFormula;

  const isTinySample = n < 8;
  const isSmallSample = n >= 8 && n < 15;
  const softenGeneralization = n < 15;
  let filteredAnchorCount = 0;

  // 1. Calibrate sampleScopeAssessment deterministically
  const qualitySignals = l1.sampleQualitySignals;
  let reliabilityLevel: DeepDiagnosisReliabilityLevel;
  if (n === 0 || qualitySignals?.reliabilityTier === "insufficient") {
    reliabilityLevel = "insufficient";
  } else if (isTinySample) {
    reliabilityLevel = "low_sample_exploratory";
  } else if (isSmallSample || qualitySignals?.reliabilityTier === "low") {
    reliabilityLevel = "low_sample_exploratory";
  } else if (qualitySignals?.reliabilityTier === "moderate" || n < 25) {
    reliabilityLevel = "moderate";
  } else {
    reliabilityLevel = "robust";
  }

  const defaultPolicy = isTinySample
    ? `当前有效答卷仅 ${n} 份，统计效力不足；以下分析仅限已观察到的个案卷面现象，严禁外推为全体学生共性结论。`
    : isSmallSample
      ? `当前有效答卷共 ${n} 份（小样本范围），结论严格限定在已核验的局部学生范围，不宜直接推断大群体趋势。`
      : `基于 ${n} 份有效答卷的全量统计与卷面证据核验，所有占比均按实际参评有效分母口径计算。`;

  const sampleScopeAssessment = {
    sampleCount: n,
    reliabilityLevel,
    generalizationPolicy:
      isTinySample
        ? defaultPolicy
        : sanitizeDeepDiagnosisText(rawDeepDiagnosis.sampleScopeAssessment?.generalizationPolicy || defaultPolicy, {
            softenGeneralization,
            enableFormulaWrap
          }),
    ...(qualitySignals?.teacherCautionNotes.length
      ? { honestBoundaryNote: qualitySignals.teacherCautionNotes.join(" ") }
      : rawDeepDiagnosis.sampleScopeAssessment?.honestBoundaryNote
        ? {
            honestBoundaryNote: sanitizeDeepDiagnosisText(rawDeepDiagnosis.sampleScopeAssessment.honestBoundaryNote, {
              softenGeneralization,
              enableFormulaWrap
            })
          }
        : {})
  };

  // Map independent edges for spurious-causality guard
  const independentEdgePairs = new Set(
    dependencies
      .filter((e) => !e.isZeroVariance && e.relationKind === "decoupled_or_independent")
      .flatMap((e) => [`${e.fromId}|${e.toId}`, `${e.toId}|${e.fromId}`])
  );

  const extraAbstentions: DeepDiagnosisAbstentionItem[] = [];

  // 2. Verify, hydrate, and guard every finding
  const verifiedFindings: DeepDiagnosisVerifiedFinding[] = [];
  for (let idx = 0; idx < (rawDeepDiagnosis.verifiedFindings ?? []).length; idx += 1) {
    const f = rawDeepDiagnosis.verifiedFindings[idx]!;
    const subquestionIds = (f.subquestionIds ?? []).filter((id) => validSubqIds.has(id));
    const safeSubqIds = subquestionIds.length > 0
      ? subquestionIds
      : [template.rubric.subquestions[0]?.id ?? "1"];
    const scorePointIds = (f.scorePointIds ?? []).filter((id) => validPointIds.has(id));

    // Filter affectedRecordIds strictly to valid effective records
    const validAffectedIds = [...new Set((f.affectedRecordIds ?? []).filter((id) => profileById.has(id)))];
    filteredAnchorCount += (f.affectedRecordIds ?? []).length - validAffectedIds.length;

    // Hydrate anchors & enforce real scores + grounded quotes
    const hydratedAnchors: DeepDiagnosisEvidenceAnchor[] = [];
    const seenAnchorKeys = new Set<string>();
    for (const rawAnchor of f.evidenceAnchors ?? []) {
      const prof = profileById.get(rawAnchor.recordId);
      if (!prof) {
        filteredAnchorCount += 1;
        continue;
      }
      const hydrated = hydrateAnchorFromProfile(rawAnchor, prof, validSubqIds, safeSubqIds[0]!, softenGeneralization);
      const aKey = `${hydrated.recordId}:${hydrated.subquestionId}:${hydrated.role}`;
      if (seenAnchorKeys.has(aKey)) continue;
      seenAnchorKeys.add(aKey);
      hydratedAnchors.push(hydrated);
    }

    // Backfill at least 1 real anchor from validAffectedIds if LLM omitted anchors on a non-abstained finding
    if (hydratedAnchors.length === 0 && validAffectedIds.length > 0) {
      const firstProf = profileById.get(validAffectedIds[0]!);
      if (firstProf) {
        const sqId = safeSubqIds[0]!;
        const sq = firstProf.subquestions[sqId];
        hydratedAnchors.push({
          recordId: firstProf.recordId,
          resultId: firstProf.resultId,
          anonymousCode: firstProf.anonymousCode,
          subquestionId: sqId,
          quote: sq?.bestVerbatimQuote ?? "卷面记录见评分明细",
          studentTotalScore: firstProf.totalScore,
          totalMaxScore: firstProf.totalMaxScore,
          subquestionScore: sq?.score ?? 0,
          subquestionMaxScore: sq?.maxScore ?? firstProf.totalMaxScore,
          role: "supporting",
          ...(sq?.cropImageUrl ? { cropImageUrl: sq.cropImageUrl } : {}),
          fullImageUrl: firstProf.answerImageUrl,
          ...(sq?.focusBoxNormalized ? { focusBoxNormalized: sq.focusBoxNormalized } : {})
        });
      }
    }

    // Exact denominator calibration
    const denominatorCount =
      safeSubqIds.length === 1
        ? evalCountBySubq.get(safeSubqIds[0]!) ?? n
        : n;
    const isSplitDenom = safeSubqIds.length === 1 && denominatorCount > 0 && denominatorCount < n;
    const denominatorLabel = isSplitDenom
      ? `${formatReadableSubqLabel(template.rubric.subquestions.find((s) => s.id === safeSubqIds[0])?.title, safeSubqIds[0]!)}有效参评卷（${denominatorCount} 份）`
      : `全批有效答卷（${denominatorCount} 份）`;

    let verdict = f.verdict;
    let scope = f.scope;
    let confidence = f.confidence;
    let category = f.category;
    let counterexamplesOrLimits = f.counterexamplesOrLimits || "";

    // Bound reportedAffectedCount truthfully — never exceed denominatorCount, and if we have explicit verified IDs avoid unjustified inflation
    let reportedAffectedCount = Math.min(
      denominatorCount,
      Math.max(validAffectedIds.length, Number.isFinite(f.reportedAffectedCount) ? Math.round(f.reportedAffectedCount) : validAffectedIds.length)
    );
    // Guard against Arch-C's over-broad count inflation when verified sample list is small vs huge claim without subgroup/cohort justification
    if (validAffectedIds.length > 0 && validAffectedIds.length < 15 && reportedAffectedCount > denominatorCount) {
      reportedAffectedCount = validAffectedIds.length;
    }

    // Hard Guard 1: Tiny sample (N < 8)
    if (isTinySample) {
      verdict = "insufficient_evidence";
      scope = "individual_case";
      confidence = confidence === "abstain" ? "abstain" : "low";
      counterexamplesOrLimits = `${counterexamplesOrLimits} 当前有效样本仅 ${n} 份，以下仅限个案观察，严禁外推为全体学生共性结论。`.trim();
    } else if (isSmallSample && verdict === "confirmed") {
      verdict = "refined";
      if (scope === "cohort") scope = "subgroup";
      if (confidence === "high") confidence = "medium";
    }

    // Hard Guard 2: Rare case on large cohort (N >= 30, count <= 2)
    if (n >= 30 && reportedAffectedCount <= 2 && scope === "cohort") {
      scope = "individual_case";
      if (verdict === "confirmed") verdict = "insufficient_evidence";
      if (confidence === "high") confidence = "low";
    }

    // Hard Guard 3: Noise / pure-blank dominance on affected records
    if (validAffectedIds.length > 0 && category !== "insufficient_evidence") {
      const noisyCount = validAffectedIds.filter((id) => {
        const p = profileById.get(id)!;
        return p.isNoisy || p.isPureBlankSheet;
      }).length;
      if (noisyCount / validAffectedIds.length > 0.5) {
        verdict = "insufficient_evidence";
        scope = "insufficient_evidence";
        confidence = "abstain";
        category = "insufficient_evidence";
        counterexamplesOrLimits = `受影响样本中 ${noisyCount}/${validAffectedIds.length} 份属字迹难辨、涂改存疑或整卷空白，已按实证原则弃权，不强行归因为深层概念错误。`;
        extraAbstentions.push({
          topic: sanitizeDeepDiagnosisText(f.title),
          reason: counterexamplesOrLimits,
          affectedRecordIds: validAffectedIds.filter((id) => {
            const p = profileById.get(id)!;
            return p.isNoisy || p.isPureBlankSheet;
          }),
          sampleSizeWarning: isTinySample
        });
      }
    }

    // Hard Guard 4: Spurious causality check against Fisher/Phi independent pairs
    let hitsIndependentPair = false;
    if (safeSubqIds.length >= 2) {
      for (let i = 0; i < safeSubqIds.length; i += 1) {
        for (let j = i + 1; j < safeSubqIds.length; j += 1) {
          if (independentEdgePairs.has(`${safeSubqIds[i]}|${safeSubqIds[j]}`)) {
            hitsIndependentPair = true;
          }
        }
      }
    }
    if (hitsIndependentPair && (f.blindspotType === "cross_step_propagation" || STRONG_CAUSAL_PHRASES_RE.test(f.claim + f.mechanismAnalysis))) {
      verdict = verdict === "confirmed" ? "refined" : verdict;
      counterexamplesOrLimits = `${counterexamplesOrLimits} 精确列联表检验显示两问在当前批次呈统计独立（非必然因果传导），请作为各自独立的讲评切入点处理。`.trim();
    }

    // Hard Guard 5: Full-score-only anchor cannot be tagged as `supporting` for an error claim
    const cleanedAnchors = hydratedAnchors.map((a) => {
      if (a.role === "supporting" && a.subquestionMaxScore > 0 && a.subquestionScore >= a.subquestionMaxScore - 1e-6) {
        return { ...a, role: "counterexample" as const };
      }
      return a;
    });

    verifiedFindings.push({
      findingId: f.findingId || `VF-${String(idx + 1).padStart(2, "0")}`,
      title: sanitizeDeepDiagnosisText(f.title, { softenGeneralization, softenCausality: hitsIndependentPair, enableFormulaWrap }),
      verdict,
      scope,
      confidence,
      category,
      blindspotType: f.blindspotType ?? "standard_weakness",
      ...(f.domainSkillTag ? { domainSkillTag: sanitizeShortTagDisplay(f.domainSkillTag) } : {}),
      subquestionIds: safeSubqIds,
      scorePointIds,
      reportedAffectedCount,
      denominatorCount: Math.max(1, denominatorCount),
      denominatorLabel,
      affectedRecordIds: validAffectedIds,
      claim: sanitizeDeepDiagnosisText(f.claim, { softenGeneralization, softenCausality: hitsIndependentPair, enableFormulaWrap }),
      mechanismAnalysis: sanitizeDeepDiagnosisText(f.mechanismAnalysis, {
        softenGeneralization,
        softenCausality: hitsIndependentPair,
        enableFormulaWrap
      }),
      ...(f.surfaceVsDeepDistinction
        ? {
            surfaceVsDeepDistinction: sanitizeDeepDiagnosisText(f.surfaceVsDeepDistinction, {
              softenGeneralization,
              enableFormulaWrap
            })
          }
        : {}),
      evidenceAnchors: cleanedAnchors,
      counterexamplesOrLimits: sanitizeDeepDiagnosisText(
        counterexamplesOrLimits || "仅限已核验卷面证据覆盖群体，空白及存疑样本不纳入本机理归因。",
        { softenGeneralization, enableFormulaWrap }
      )
    });
  }

  // If all scripts achieved full score and no error findings were produced (e.g. tiny all-full cohort),
  // attach 1 honest mastery-boundary record with real positive anchors so D1 traceability stays 100% grounded without fabricating weaknesses.
  if (verifiedFindings.length === 0 && n > 0 && l1.fullScoreCount === n && profiles.length > 0) {
    const firstSq = template.rubric.subquestions[0];
    const sqId = firstSq?.id ?? "1";
    const positiveAnchors: DeepDiagnosisEvidenceAnchor[] = profiles.slice(0, 2).map((p) => {
      const sq = p.subquestions[sqId] ?? Object.values(p.subquestions)[0];
      return {
        recordId: p.recordId,
        resultId: p.resultId,
        anonymousCode: p.anonymousCode,
        subquestionId: sq?.subquestionId ?? sqId,
        quote: sanitizeQuoteForDisplay(sq?.bestVerbatimQuote || "作答正确") || "作答正确",
        studentTotalScore: p.totalScore,
        totalMaxScore: p.totalMaxScore,
        subquestionScore: sq?.score ?? p.totalScore,
        subquestionMaxScore: sq?.maxScore ?? p.totalMaxScore,
        role: "contrast_positive",
        note: "全员满分实证参照，未检出失分误区"
      };
    });
    verifiedFindings.push({
      findingId: "VF-01",
      title: `当前 ${n} 份有效答卷全员满分，未检出失分薄弱点`,
      verdict: "insufficient_evidence",
      scope: "insufficient_evidence",
      confidence: "abstain",
      category: "insufficient_evidence",
      blindspotType: "other",
      subquestionIds: template.rubric.subquestions.map((s) => s.id),
      scorePointIds: [],
      reportedAffectedCount: 0,
      denominatorCount: n,
      denominatorLabel: `全批有效答卷（${n} 份）`,
      affectedRecordIds: [],
      claim: `当前批次 ${n} 份有效答卷全部获得满分（${l1.totalScore}/${l1.totalScore} 分），卷面未暴露任何失分模式。`,
      mechanismAnalysis: `因全部样本均已正确达成全部得分点且样本量仅 ${n} 份，依实证原则不编造假设性错因，仅保留满分卷面作正面参照。`,
      evidenceAnchors: positiveAnchors,
      counterexamplesOrLimits: `样本量仅 ${n} 份且方差为 0，仅反映已交卷学生达成情况，严禁外推为全体学生共性结论。`
    });
  }

  // 3. Verify and hydrate hiddenSubgroups
  const hiddenSubgroups: DeepDiagnosisHiddenSubgroup[] = [];
  for (let idx = 0; idx < (rawDeepDiagnosis.hiddenSubgroups ?? []).length; idx += 1) {
    const sg = rawDeepDiagnosis.hiddenSubgroups[idx]!;
    const validIds = [...new Set((sg.recordIds ?? []).filter((id) => profileById.has(id)))];
    filteredAnchorCount += (sg.recordIds ?? []).length - validIds.length;
    if (validIds.length === 0) continue;

    const firstSqId = template.rubric.subquestions[0]?.id ?? "1";
    const repAnchors: DeepDiagnosisEvidenceAnchor[] = validIds.slice(0, 3).map((id) => {
      const p = profileById.get(id)!;
      const sq = p.subquestions[firstSqId] ?? Object.values(p.subquestions)[0];
      return {
        recordId: p.recordId,
        resultId: p.resultId,
        anonymousCode: p.anonymousCode,
        subquestionId: sq?.subquestionId ?? firstSqId,
        quote: sq?.bestVerbatimQuote ?? "",
        studentTotalScore: p.totalScore,
        totalMaxScore: p.totalMaxScore,
        subquestionScore: sq?.score ?? 0,
        subquestionMaxScore: sq?.maxScore ?? p.totalMaxScore,
        role: "supporting",
        ...(sq?.cropImageUrl ? { cropImageUrl: sq.cropImageUrl } : {}),
        fullImageUrl: p.answerImageUrl,
        ...(sq?.focusBoxNormalized ? { focusBoxNormalized: sq.focusBoxNormalized } : {})
      };
    });

    hiddenSubgroups.push({
      subgroupId: sg.subgroupId || `SG-${String(idx + 1).padStart(2, "0")}`,
      label: sanitizeDeepDiagnosisText(sg.label, { softenGeneralization, enableFormulaWrap }),
      ...(sg.subgroupKind ? { subgroupKind: sg.subgroupKind } : {}),
      scoreRangeDescription: sanitizeDeepDiagnosisText(sg.scoreRangeDescription, { enableFormulaWrap }),
      recordIds: validIds,
      anonymousCodes: validIds.map((id) => profileById.get(id)!.anonymousCode),
      reportedCount: validIds.length,
      distinguishingMechanism: sanitizeDeepDiagnosisText(sg.distinguishingMechanism, {
        softenGeneralization,
        enableFormulaWrap
      }),
      ...(sg.contrastsWithSubgroupId ? { contrastsWithSubgroupId: sg.contrastsWithSubgroupId } : {}),
      ...(sg.stratifiedStrategy
        ? { stratifiedStrategy: sanitizeDeepDiagnosisText(sg.stratifiedStrategy, { softenGeneralization, enableFormulaWrap }) }
        : {}),
      representativeAnchors: repAnchors
    });
  }

  // 4. Verify and hydrate contrastPairs (STRICTLY recordIdA !== recordIdB + real scores + real crops + grounded quotes)
  const contrastPairs: DeepDiagnosisContrastPair[] = [];
  const seenContrastKeys = new Set<string>();
  const sourcePairs = [
    ...(rawDeepDiagnosis.contrastPairs ?? []),
    ...fallbackContrastPairs
  ];

  for (const cp of sourcePairs) {
    if (contrastPairs.length >= 6) break;
    if (!cp.recordIdA || !cp.recordIdB || cp.recordIdA === cp.recordIdB) {
      filteredAnchorCount += 1;
      continue;
    }
    const profA = profileById.get(cp.recordIdA);
    const profB = profileById.get(cp.recordIdB);
    if (!profA || !profB) {
      filteredAnchorCount += 1;
      continue;
    }
    const sqId = validSubqIds.has(cp.subquestionId)
      ? cp.subquestionId
      : Object.keys(profA.subquestions)[0] ?? template.rubric.subquestions[0]?.id ?? "1";
    const key = `${[profA.recordId, profB.recordId].sort().join("|")}::${sqId}`;
    if (seenContrastKeys.has(key)) continue;
    seenContrastKeys.add(key);

    const sqA = profA.subquestions[sqId] ?? Object.values(profA.subquestions)[0];
    const sqB = profB.subquestions[sqId] ?? Object.values(profB.subquestions)[0];
    if (!sqA || !sqB) continue;

    contrastPairs.push({
      pairId: cp.pairId || `CP-${contrastPairs.length + 1}`,
      contrastKind: cp.contrastKind ?? "error_vs_exemplar",
      title: sanitizeDeepDiagnosisText(cp.title, { softenGeneralization, enableFormulaWrap }),
      subquestionId: sqId,
      ...(cp.pointId && validPointIds.has(cp.pointId) ? { pointId: cp.pointId } : {}),
      recordIdA: profA.recordId,
      anonymousCodeA: profA.anonymousCode,
      roleA: sanitizeShortTagDisplay(cp.roleA || "对照样本甲"),
      quoteA: resolveGroundedQuote(cp.quoteA, profA, sqId),
      scoreA: profA.totalScore,
      subquestionScoreA: sqA.score,
      subquestionMaxScore: sqA.maxScore,
      totalMaxScore: profA.totalMaxScore,
      ...(sqA.cropImageUrl ? { cropImageUrlA: sqA.cropImageUrl } : {}),
      fullImageUrlA: profA.answerImageUrl,
      ...(sqA.focusBoxNormalized ? { focusBoxNormalizedA: sqA.focusBoxNormalized } : {}),
      recordIdB: profB.recordId,
      anonymousCodeB: profB.anonymousCode,
      roleB: sanitizeShortTagDisplay(cp.roleB || "对照样本乙"),
      quoteB: resolveGroundedQuote(cp.quoteB, profB, sqId),
      scoreB: profB.totalScore,
      subquestionScoreB: sqB.score,
      ...(sqB.cropImageUrl ? { cropImageUrlB: sqB.cropImageUrl } : {}),
      fullImageUrlB: profB.answerImageUrl,
      ...(sqB.focusBoxNormalized ? { focusBoxNormalizedB: sqB.focusBoxNormalized } : {}),
      divergenceSummary: sanitizeDeepDiagnosisText(cp.divergenceSummary, { softenGeneralization, enableFormulaWrap }),
      teachingPrompt: sanitizeDeepDiagnosisText(cp.teachingPrompt, { softenGeneralization, enableFormulaWrap }),
      ...(cp.counterexampleHint
        ? { counterexampleHint: sanitizeDeepDiagnosisText(cp.counterexampleHint, { softenGeneralization, enableFormulaWrap }) }
        : {})
    });
  }

  // 5. Sanitize lectureSteps & stratifiedInterventions
  const validFindingIds = new Set(verifiedFindings.map((f) => f.findingId));
  const validPairIds = new Set(contrastPairs.map((p) => p.pairId));

  const lectureSteps = (rawDeepDiagnosis.lectureSteps ?? []).map((st, idx) => ({
    order: idx + 1,
    title: sanitizeDeepDiagnosisText(st.title, { softenGeneralization, enableFormulaWrap }),
    minutes: Math.max(1, Math.min(30, Number(st.minutes) || 4)),
    priority: st.priority ?? "moderate",
    targetFindingIds: (st.targetFindingIds ?? []).filter((id) => validFindingIds.has(id)),
    ...(st.contrastPairIds?.length
      ? { contrastPairIds: st.contrastPairIds.filter((id) => validPairIds.has(id)) }
      : {}),
    contrastExampleRecordIds: [...new Set((st.contrastExampleRecordIds ?? []).filter((id) => profileById.has(id)))],
    classroomQuestion: sanitizeDeepDiagnosisText(st.classroomQuestion, { softenGeneralization, enableFormulaWrap }),
    boardAction: sanitizeDeepDiagnosisText(st.boardAction, { softenGeneralization, enableFormulaWrap })
  }));

  const stratifiedInterventions: DeepDiagnosisStratifiedIntervention[] = (rawDeepDiagnosis.stratifiedInterventions ?? []).map((inv) => ({
    ...(inv.tierKind ? { tierKind: inv.tierKind } : {}),
    targetGroupLabel: sanitizeDeepDiagnosisText(inv.targetGroupLabel, { softenGeneralization, enableFormulaWrap }),
    targetMechanism: sanitizeDeepDiagnosisText(inv.targetMechanism, { softenGeneralization, enableFormulaWrap }),
    targetRecordIds: [...new Set((inv.targetRecordIds ?? []).filter((id) => profileById.has(id)))],
    interventionGoal: sanitizeDeepDiagnosisText(inv.interventionGoal, { softenGeneralization, enableFormulaWrap }),
    variantTaskPrompt: sanitizeDeepDiagnosisText(inv.variantTaskPrompt, { enableFormulaWrap }),
    expectedCheck: sanitizeDeepDiagnosisText(inv.expectedCheck, { enableFormulaWrap }),
    ...(inv.referenceSolution
      ? { referenceSolution: sanitizeDeepDiagnosisText(inv.referenceSolution, { enableFormulaWrap }) }
      : {})
  }));

  // 6. Merge abstentions & limitations (dedup by topic)
  const abstentionsMap = new Map<string, DeepDiagnosisAbstentionItem>();
  for (const abs of [...(rawDeepDiagnosis.abstentionsAndLimitations ?? []), ...extraAbstentions]) {
    const topic = sanitizeDeepDiagnosisText(abs.topic, { enableFormulaWrap });
    if (!topic) continue;
    const validIds = [...new Set((abs.affectedRecordIds ?? []).filter((id) => profileById.has(id)))];
    if (!abstentionsMap.has(topic)) {
      abstentionsMap.set(topic, {
        topic,
        reason: sanitizeDeepDiagnosisText(abs.reason, { enableFormulaWrap }),
        affectedRecordIds: validIds,
        sampleSizeWarning: Boolean(abs.sampleSizeWarning || isTinySample)
      });
    }
  }
  if (isTinySample && abstentionsMap.size === 0) {
    abstentionsMap.set("小样本统计外推边界", {
      topic: "小样本统计外推边界",
      reason: `当前批次仅含 ${n} 份有效答卷，统计效力不足，严禁将个案失误外推为全体学生共性结论。`,
      affectedRecordIds: profiles.map((p) => p.recordId),
      sampleSizeWarning: true
    });
  }
  if (qualitySignals && qualitySignals.noiseRecordCount > 0 && (qualitySignals.noiseRecordCount / Math.max(1, n) >= 0.15 || qualitySignals.noiseRecordCount >= 4)) {
    const noiseTopic = "识别存疑与涂改卷面弃权说明";
    if (!abstentionsMap.has(noiseTopic)) {
      abstentionsMap.set(noiseTopic, {
        topic: noiseTopic,
        reason: `共 ${qualitySignals.noiseRecordCount}/${n} 份答卷存在字迹涂抹、低置信识别或待复核标记，不将其纳入概念误区统计，建议任课教师抽检原图核定。`,
        affectedRecordIds: qualitySignals.noiseRecordIds,
        sampleSizeWarning: false
      });
    }
  }

  const deepDiagnosis: DeepCohortDiagnosisV3 = {
    version: 3,
    subjectId: rubricProfile.subject,
    gradingParadigm: rubricProfile.gradingParadigm,
    sampleScopeAssessment,
    openingEntryPoint: sanitizeDeepDiagnosisText(rawDeepDiagnosis.openingEntryPoint, {
      softenGeneralization,
      enableFormulaWrap
    }),
    verifiedFindings,
    hiddenSubgroups,
    contrastPairs,
    lectureSteps,
    stratifiedInterventions,
    abstentionsAndLimitations: [...abstentionsMap.values()],
    engineMeta: {
      architectureId: "equigrade-deep-diagnosis-v3",
      stagesRun: rawDeepDiagnosis.engineMeta?.stagesRun ?? [
        "stage1_deterministic_prober",
        "stage2_contrastive_pairer",
        "stage3_hypothesis_active_falsifier",
        "stage4_playbook_evidence_gate"
      ],
      falsifiedCount,
      filteredAnchorCount
    }
  };

  return { deepDiagnosis: sanitizeDeepDiagnosisObject(deepDiagnosis), filteredAnchorCount };
}

// ============================================================================
// Deterministic Parallel-Class Slice Projection (Zero LLM Re-Run!)
// ============================================================================

export function projectDeepDiagnosisToSlice(params: {
  deepDiagnosis: DeepCohortDiagnosisV3;
  template: AnalyticsTemplateSnapshot;
  sliceL1: CohortAnalyticsL1Report;
  sliceEffectiveRecords: readonly AnalyticsTemplateRecordSnapshot[];
}): DeepCohortDiagnosisV3 {
  const { deepDiagnosis, template, sliceL1, sliceEffectiveRecords } = params;
  const sliceIdSet = new Set(sliceEffectiveRecords.map((r) => r.id));
  const evalCountBySubq = new Map(sliceL1.subquestions.map((s) => [s.subquestionId, s.evaluatedSampleCount || sliceL1.sampleCount]));
  const n = sliceL1.sampleCount;

  const { profiles } = extractRichRecordProfiles(template, sliceEffectiveRecords);
  const profileById = new Map(profiles.map((p) => [p.recordId, p]));

  const reliabilityLevel: DeepDiagnosisReliabilityLevel =
    n === 0 || sliceL1.sampleQualitySignals?.reliabilityTier === "insufficient"
      ? "insufficient"
      : n < 15 || sliceL1.sampleQualitySignals?.reliabilityTier === "low"
        ? "low_sample_exploratory"
        : n < 25 || sliceL1.sampleQualitySignals?.reliabilityTier === "moderate"
          ? "moderate"
          : "robust";

  const verifiedFindings: DeepDiagnosisVerifiedFinding[] = [];
  for (const f of deepDiagnosis.verifiedFindings) {
    const projectedIds = f.affectedRecordIds.filter((id) => sliceIdSet.has(id));
    const projectedAnchors = f.evidenceAnchors
      .filter((a) => sliceIdSet.has(a.recordId))
      .map((a) => {
        const p = profileById.get(a.recordId);
        return p ? { ...a, anonymousCode: p.anonymousCode } : a;
      });
    // Keep finding if it has surviving members in this class slice or is an abstention/insufficient_evidence note
    if (projectedIds.length === 0 && projectedAnchors.length === 0 && f.affectedRecordIds.length > 0) {
      continue;
    }
    const denom =
      f.subquestionIds.length === 1
        ? evalCountBySubq.get(f.subquestionIds[0]!) ?? n
        : n;
    verifiedFindings.push({
      ...f,
      verdict: n < 8 ? "insufficient_evidence" : f.verdict,
      scope: n < 8 ? "individual_case" : f.scope,
      reportedAffectedCount: projectedIds.length,
      denominatorCount: Math.max(1, denom),
      denominatorLabel: `本班有效参评卷（${Math.max(1, denom)} 份）`,
      affectedRecordIds: projectedIds,
      evidenceAnchors: projectedAnchors
    });
  }

  const hiddenSubgroups: DeepDiagnosisHiddenSubgroup[] = [];
  for (const sg of deepDiagnosis.hiddenSubgroups) {
    const projectedIds = sg.recordIds.filter((id) => sliceIdSet.has(id));
    if (projectedIds.length === 0) continue;
    hiddenSubgroups.push({
      ...sg,
      recordIds: projectedIds,
      anonymousCodes: projectedIds.map((id) => profileById.get(id)?.anonymousCode ?? id),
      reportedCount: projectedIds.length,
      representativeAnchors: (sg.representativeAnchors ?? []).filter((a) => sliceIdSet.has(a.recordId))
    });
  }

  const contrastPairs = deepDiagnosis.contrastPairs.filter(
    (cp) => sliceIdSet.has(cp.recordIdA) && sliceIdSet.has(cp.recordIdB) && cp.recordIdA !== cp.recordIdB
  );

  const survivingFindingIds = new Set(verifiedFindings.map((f) => f.findingId));
  const survivingPairIds = new Set(contrastPairs.map((p) => p.pairId));

  const lectureSteps = deepDiagnosis.lectureSteps.map((st) => ({
    ...st,
    targetFindingIds: st.targetFindingIds.filter((id) => survivingFindingIds.has(id)),
    ...(st.contrastPairIds ? { contrastPairIds: st.contrastPairIds.filter((id) => survivingPairIds.has(id)) } : {}),
    contrastExampleRecordIds: st.contrastExampleRecordIds.filter((id) => sliceIdSet.has(id))
  }));

  const stratifiedInterventions = deepDiagnosis.stratifiedInterventions.map((inv) => ({
    ...inv,
    targetRecordIds: inv.targetRecordIds.filter((id) => sliceIdSet.has(id))
  }));

  const abstentionsAndLimitations = deepDiagnosis.abstentionsAndLimitations.map((abs) => ({
    ...abs,
    affectedRecordIds: abs.affectedRecordIds.filter((id) => sliceIdSet.has(id)),
    sampleSizeWarning: abs.sampleSizeWarning || n < 8
  }));

  return {
    ...deepDiagnosis,
    sampleScopeAssessment: {
      sampleCount: n,
      reliabilityLevel,
      generalizationPolicy:
        n < 8
          ? `当前所选分班切片仅含 ${n} 份有效答卷，统计效力不足，仅作局部个案观察，严禁外推全班。`
          : `当前已按所选平行班切片（${n} 份有效答卷）对全年级深度诊断执行精确成员投影与人数重算。`,
      ...(sliceL1.sampleQualitySignals?.teacherCautionNotes.length
        ? { honestBoundaryNote: sliceL1.sampleQualitySignals.teacherCautionNotes.join(" ") }
        : {})
    },
    verifiedFindings,
    hiddenSubgroups,
    contrastPairs,
    lectureSteps,
    stratifiedInterventions,
    abstentionsAndLimitations,
    engineMeta: {
      architectureId: deepDiagnosis.engineMeta?.architectureId ?? "equigrade-deep-diagnosis-v3",
      stagesRun: deepDiagnosis.engineMeta?.stagesRun ?? [],
      falsifiedCount: deepDiagnosis.engineMeta?.falsifiedCount,
      filteredAnchorCount: deepDiagnosis.engineMeta?.filteredAnchorCount,
      isSliceProjected: true
    }
  };
}
