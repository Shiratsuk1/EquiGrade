import { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  Columns2,
  Compass,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  Layers,
  Microscope,
  Presentation,
  ShieldAlert,
  Sparkles,
  Target
} from "lucide-react";
import {
  DEEP_DIAGNOSIS_ANCHOR_ROLE_LABELS,
  DEEP_DIAGNOSIS_BLINDSPOT_LABELS,
  DEEP_DIAGNOSIS_CATEGORY_LABELS,
  DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS,
  DEEP_DIAGNOSIS_RELIABILITY_LABELS,
  DEEP_DIAGNOSIS_TIER_LABELS,
  SUBJECT_PACKS,
  type AnalyticsEvidenceSample,
  type CohortAnalyticsL1Report,
  type CohortAnalyticsPayload,
  type CrossSubquestionDependencyEdge,
  type DeepCohortDiagnosisV3,
  type DeepDiagnosisEvidenceAnchor,
  type DeepDiagnosisStratifiedIntervention,
  type DeepDiagnosisVerifiedFinding,
  type SubjectId
} from "../../shared/types";
import {
  formatSubquestionHeading,
  humanizeAnalyticsSchemaLeaks,
  PedagogicalMathProse
} from "./PedagogicalMathProse";
import "./deepDiagnosis.css";

export function isPhysicsSubject(subjectId?: SubjectId): boolean {
  return !subjectId || subjectId === "physics";
}

export function getSubjectDisplayName(subjectId?: SubjectId): string {
  if (!subjectId) return "物理";
  return SUBJECT_PACKS[subjectId]?.displayName ?? "物理";
}

const DOMAIN_SKILL_TAG_LABELS: Readonly<Record<string, string>> = {
  energy_conservation_modeling: "能量守恒与功能关系建模",
  elastic_collision_condition_judgment: "弹性碰撞动量与动能联立判据",
  newton_second_law_kinematics: "牛顿定律与运动学联立分析",
  score_path_divergence: "同分异因失分路径分化",
  final_result_units_coefficient: "终值化简系数与单位规范",
  momentum_conservation_modeling: "动量守恒与多体系统建模",
  work_energy_theorem: "动能定理与变力做功分析",
  circular_motion_critical_condition: "圆周运动临界约束条件",
  projectile_motion_decomposition: "平抛运动正交分解",
  experimental_reading_precision: "实验读数与有效数字规范",
  graph_slope_intercept_translation: "函数图像斜率截距物理转化",
  conveyor_belt_relative_motion: "传送带共速判据与相对位移"
};

const GENERALIZATION_POLICY_LABELS: Readonly<Record<string, string>> = {
  cohort_only_when_n_ge_8_and_evidence_confirmed: "仅对有效样本充足且经卷面实证确立的共性模式作全班讲评定调，零星个案不外推。",
  subgroup_or_case_only: "结论限定在对应分层群体或典型个案范围内，不外推至全班。",
  exploratory_small_sample_only: "当前有效样本偏少，仅作个案观察与针对性辅导参考，严禁外推为全班普遍规律。",
  abstain_insufficient_evidence: "有效作答证据不足，仅如实呈现卷面边界，不作归因外推。"
};

const RELIABILITY_FALLBACK_POLICY: Readonly<Record<DeepCohortDiagnosisV3["sampleScopeAssessment"]["reliabilityLevel"], string>> = {
  robust: "核心结论基于全班充足有效样本与反例核验确立，可直接支撑本班讲评定调。",
  moderate: "核心结论基于当前有效样本核验确立，讲评时聚焦已实证群体。",
  low_sample_exploratory: "当前有效样本偏少，以下发现仅作个案观察参考，不外推为全班普遍规律。",
  insufficient: "有效作答样本不足，仅如实呈现卷面边界，不作归因外推。"
};

function isPureAsciiIdentifier(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u3400-\u9fff]/.test(trimmed)) return false;
  return /^[a-zA-Z0-9]+(?:[_-][a-zA-Z0-9]+)+$/.test(trimmed);
}

/**
 * 前端展示层双保险净词器：
 * 拦截并自然化后端历史缓存中可能残留的纯英文枚举、算法黑话、内部发现/学生代号及裸中文下标。
 */
export function sanitizeDeepDiagnosisDisplayText(raw: string | undefined): string {
  if (!raw) return "";
  let out = humanizeAnalyticsSchemaLeaks(raw);

  // 1. 替换中文物理下标（如 v_共^2 -> v_{\text{共}}^2），避免 KaTeX 渲染失败露出原码
  out = out.replace(
    /([A-Za-z0-9})])_([\u3400-\u9fff]{1,4})(?!\})/g,
    "$1_{\\text{$2}}"
  );

  // 2. 清理算法实现词与可靠度英文残留
  out = out
    .replace(/可靠度\s*high\b/gi, "可靠度高")
    .replace(/可靠度\s*moderate\b/gi, "可靠度适中")
    .replace(/可靠度\s*low\b/gi, "可靠度偏低")
    .replace(/可靠度\s*insufficient\b/gi, "有效证据不足")
    .replace(/2-Medoid|K-Medoids?/gi, "得分向量分群")
    .replace(/列联表标注独立/g, "交叉统计显示两问相对独立")
    .replace(/列联表/g, "交叉统计")
    .replace(/终审裁决\s*[（(][^）)]*[）)]/g, "")
    .replace(/终审裁决/g, "判分核验")
    .replace(/[（(]\s*(?:incorrect|correct|missing|uncertain)\s*[）)]/gi, "");

  // 3. 将内部短代号 S02/S42/S44 -> 样本 #02/#42/#44，F1/F5 -> 发现 1/5（避开物理公式变量）
  out = out
    .replace(/(?<![A-Za-z0-9_\\$])S(\d{2,3})(?![A-Za-z0-9_=^])/g, "样本 #$1")
    .replace(/(?<=置|见|见于|在|与|及|、|（|\(|；|，|。)F([1-9])(?![A-Za-z0-9_=^])/g, "发现 $1");

  // 4. 翻译常见下划线内部标识
  for (const [key, label] of Object.entries(DOMAIN_SKILL_TAG_LABELS)) {
    if (out.includes(key)) {
      out = out.replaceAll(key, label);
    }
  }
  for (const [key, label] of Object.entries(GENERALIZATION_POLICY_LABELS)) {
    if (out.includes(key)) {
      out = out.replaceAll(key, label);
    }
  }

  return out.replace(/[ \t]{2,}/g, " ").trim();
}

export function humanizeDomainSkillTag(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const mapped = DOMAIN_SKILL_TAG_LABELS[trimmed];
  if (mapped) return mapped;
  const humanized = sanitizeDeepDiagnosisDisplayText(trimmed);
  if (!humanized || isPureAsciiIdentifier(humanized)) return "";
  return humanized;
}

export function humanizeGeneralizationPolicy(
  raw: string | undefined,
  reliabilityLevel: DeepCohortDiagnosisV3["sampleScopeAssessment"]["reliabilityLevel"]
): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return RELIABILITY_FALLBACK_POLICY[reliabilityLevel];
  const mapped = GENERALIZATION_POLICY_LABELS[trimmed];
  if (mapped) return mapped;
  if (isPureAsciiIdentifier(trimmed)) {
    return RELIABILITY_FALLBACK_POLICY[reliabilityLevel];
  }
  return sanitizeDeepDiagnosisDisplayText(trimmed);
}

function normalizeForDedup(raw: string): string {
  return raw
    .replace(/答卷|试卷|卷面|样本/g, "样本")
    .replace(/全体学生|全年级|全批|全班|整体/g, "全班")
    .replace(/普遍规律|共性规律|整体规律|共性结论|普遍结论/g, "共性规律")
    .replace(/以下分析|以下发现|以下样本现象|以下现象|以下结论/g, "以下")
    .replace(/仅限已观察到的个案(?:样本)?(?:现象)?|仅作个案观察与针对性辅导参考|仅作个案观察参考|仅作个案参考|仅作个案观察/g, "仅作个案")
    .replace(/严禁外推为|严禁外推至|不外推为|不外推至|不可外推|严禁外推/g, "不外推")
    .replace(/[\s，。；：、,.!！?？()（）“”"'·\-—]+/g, "")
    .toLowerCase();
}

function isGenericSmallSampleCaveat(raw: string): boolean {
  const hasSmallSampleSignal = /(?:有效(?:答卷|样本)仅|样本(?:量)?(?:偏少|较少|偏小|过少|不足)|统计效力不足|小样本)/.test(raw);
  const hasNoExtrapolationSignal = /(?:严禁外推|不宜外推|切勿外推|不外推|不可外推|不宜作为全班|仅作(?:探索性)?个案|仅限.*个案)/.test(raw);
  const hasSpecificDetails = /(?:第\s*[（(]?\d+|拆空|独立计分|空白|存疑|难辨|待核对|涂改)/.test(raw);
  return hasSmallSampleSignal && hasNoExtrapolationSignal && !hasSpecificDetails;
}

function isNearDuplicateNorm(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  if (a.length < 8 || b.length < 8) return false;
  // 数字序列不同（如「第1空」vs「第2空」）绝不误判为重复句
  const numsA = (a.match(/\d+(?:\.\d+)?/g) ?? []).join(",");
  const numsB = (b.match(/\d+(?:\.\d+)?/g) ?? []).join(",");
  if (numsA !== numsB) return false;
  const bigramsOf = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i += 1) {
      set.add(s.slice(i, i + 2));
    }
    return set;
  };
  const setA = bigramsOf(a);
  const setB = bigramsOf(b);
  let overlap = 0;
  for (const bg of setA) {
    if (setB.has(bg)) overlap += 1;
  }
  const union = setA.size + setB.size - overlap;
  return union > 0 && overlap / union >= 0.58;
}

function splitAtomicNotes(raw: string): string[] {
  return raw
    .split(/(?<=。)\s+|\r?\n+/)
    .map((part) => sanitizeDeepDiagnosisDisplayText(part))
    .filter(Boolean);
}

function pct(rate: number | null | undefined, digits = 0): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

function normalizeAnonKey(raw: string | undefined): string {
  return (raw ?? "").replace(/\s+/g, "").trim();
}

function isRealRecordId(recordId: string | undefined): boolean {
  if (!recordId) return false;
  const trimmed = recordId.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return false;
  }
  return true;
}

export interface RealSampleLookup {
  byRecordAndSubq: Map<string, AnalyticsEvidenceSample>;
  byRecordId: Map<string, AnalyticsEvidenceSample>;
  byUrl: Map<string, AnalyticsEvidenceSample>;
  byAnonAndSubq: Map<string, AnalyticsEvidenceSample>;
  byAnon: Map<string, AnalyticsEvidenceSample>;
}

/**
 * 从 L1 实测样本池与 V3 锚点中建立真实样本索引，杜绝点击原卷切片时伪造 `score: 0` 假样本。
 */
export function buildRealSampleLookup(
  payload: Pick<CohortAnalyticsPayload, "l1" | "l2"> | null | undefined
): RealSampleLookup {
  const byRecordAndSubq = new Map<string, AnalyticsEvidenceSample>();
  const byRecordId = new Map<string, AnalyticsEvidenceSample>();
  const byUrl = new Map<string, AnalyticsEvidenceSample>();
  const byAnonAndSubq = new Map<string, AnalyticsEvidenceSample>();
  const byAnon = new Map<string, AnalyticsEvidenceSample>();

  if (!payload?.l1) {
    return { byRecordAndSubq, byRecordId, byUrl, byAnonAndSubq, byAnon };
  }

  const register = (sample: AnalyticsEvidenceSample, subquestionId?: string) => {
    const anonKey = normalizeAnonKey(sample.anonymousCode);
    if (sample.recordId) {
      if (subquestionId && !byRecordAndSubq.has(`${sample.recordId}::${subquestionId}`)) {
        byRecordAndSubq.set(`${sample.recordId}::${subquestionId}`, sample);
      }
      if (!byRecordId.has(sample.recordId)) {
        byRecordId.set(sample.recordId, sample);
      }
    }
    if (sample.cropImageUrl && !byUrl.has(sample.cropImageUrl)) {
      byUrl.set(sample.cropImageUrl, sample);
    }
    if (sample.fullImageUrl && !byUrl.has(sample.fullImageUrl)) {
      byUrl.set(sample.fullImageUrl, sample);
    }
    if (anonKey) {
      if (subquestionId && !byAnonAndSubq.has(`${anonKey}::${subquestionId}`)) {
        byAnonAndSubq.set(`${anonKey}::${subquestionId}`, sample);
      }
      if (!byAnon.has(anonKey)) {
        byAnon.set(anonKey, sample);
      }
    }
  };

  for (const sq of payload.l1.subquestions) {
    for (const cluster of sq.topWrongClusters) {
      for (const sample of cluster.samples) register(sample, sq.subquestionId);
    }
    for (const wp of sq.wrongProcessClusters) {
      for (const sample of wp.samples) register(sample, sq.subquestionId);
    }
    for (const sample of sq.exemplarSamples) register(sample, sq.subquestionId);
    for (const approach of sq.solutionApproaches ?? []) {
      for (const sample of approach.samples) register(sample, sq.subquestionId);
    }
  }

  for (const group of payload.l1.sameScoreDivergentClusters ?? []) {
    for (const sg of group.subgroups) {
      for (const sample of sg.representativeSamples ?? []) {
        register(sample);
      }
    }
  }

  return { byRecordAndSubq, byRecordId, byUrl, byAnonAndSubq, byAnon };
}

export function resolveRealSampleFromAnchor(
  anchor: DeepDiagnosisEvidenceAnchor,
  l1: CohortAnalyticsL1Report,
  lookup: RealSampleLookup
): AnalyticsEvidenceSample {
  const sq = l1.subquestions.find((item) => item.subquestionId === anchor.subquestionId);
  const anonKey = normalizeAnonKey(anchor.anonymousCode);
  const matched =
    lookup.byRecordAndSubq.get(`${anchor.recordId}::${anchor.subquestionId}`)
    ?? lookup.byRecordId.get(anchor.recordId)
    ?? (anchor.cropImageUrl ? lookup.byUrl.get(anchor.cropImageUrl) : undefined)
    ?? (anchor.fullImageUrl ? lookup.byUrl.get(anchor.fullImageUrl) : undefined)
    ?? (anonKey ? lookup.byAnonAndSubq.get(`${anonKey}::${anchor.subquestionId}`) : undefined)
    ?? (anonKey ? lookup.byAnon.get(anonKey) : undefined);

  const subqMax = Number.isFinite(anchor.subquestionMaxScore) && anchor.subquestionMaxScore > 0
    ? anchor.subquestionMaxScore
    : (matched?.subquestionMaxScore || sq?.maxScore || l1.totalScore);
  const totalMax = Number.isFinite(anchor.totalMaxScore) && anchor.totalMaxScore > 0
    ? anchor.totalMaxScore
    : (matched?.totalMaxScore || l1.totalScore);
  const subqScore = Number.isFinite(anchor.subquestionScore)
    ? anchor.subquestionScore
    : (matched?.subquestionScore ?? 0);
  const totalScore = Number.isFinite(anchor.studentTotalScore)
    ? anchor.studentTotalScore
    : (matched?.totalScore ?? subqScore);

  return {
    recordId: anchor.recordId || matched?.recordId || "",
    resultId: anchor.resultId || matched?.resultId || anchor.recordId,
    anonymousCode: anchor.anonymousCode || matched?.anonymousCode || "匿名样本",
    totalScore,
    totalMaxScore: totalMax,
    subquestionScore: subqScore,
    subquestionMaxScore: subqMax,
    observedExpression: anchor.quote || matched?.observedExpression || "",
    confidence: matched?.confidence ?? 1,
    cropImageUrl: anchor.cropImageUrl || matched?.cropImageUrl,
    fullImageUrl: anchor.fullImageUrl || matched?.fullImageUrl || anchor.cropImageUrl || "",
    focusBoxNormalized: anchor.focusBoxNormalized ?? matched?.focusBoxNormalized,
    isAlternativeMethod: matched?.isAlternativeMethod,
    solutionApproachTag: matched?.solutionApproachTag,
    solutionApproachHighlight: matched?.solutionApproachHighlight
  };
}

/**
 * 为卷面证据切片点击还原真实学生得分与切图元数据（彻底修复原先硬编码 `score: 0` 假样本 Bug）。
 */
export function resolveRealSampleFromEvidencePhoto(params: {
  photoUrl: string;
  label: string;
  quote: string;
  subquestionId?: string;
  l1: CohortAnalyticsL1Report;
  lookup: RealSampleLookup;
  deepDiagnosis?: DeepCohortDiagnosisV3;
}): AnalyticsEvidenceSample {
  const { photoUrl, label, quote, subquestionId, l1, lookup, deepDiagnosis } = params;
  const anonKey = normalizeAnonKey(label);

  const fromLookup =
    lookup.byUrl.get(photoUrl)
    ?? (subquestionId && anonKey ? lookup.byAnonAndSubq.get(`${anonKey}::${subquestionId}`) : undefined)
    ?? (anonKey ? lookup.byAnon.get(anonKey) : undefined);

  if (fromLookup) {
    return {
      ...fromLookup,
      cropImageUrl: photoUrl || fromLookup.cropImageUrl,
      observedExpression: quote || fromLookup.observedExpression
    };
  }

  // 再查 V3 深度诊断锚点与对比对（携带真实学生得分）
  if (deepDiagnosis) {
    for (const f of deepDiagnosis.verifiedFindings) {
      for (const anchor of f.evidenceAnchors) {
        if (
          (anchor.cropImageUrl && anchor.cropImageUrl === photoUrl)
          || (anchor.fullImageUrl && anchor.fullImageUrl === photoUrl)
          || (anonKey && normalizeAnonKey(anchor.anonymousCode) === anonKey && (!subquestionId || anchor.subquestionId === subquestionId))
        ) {
          const resolved = resolveRealSampleFromAnchor(anchor, l1, lookup);
          return {
            ...resolved,
            cropImageUrl: photoUrl || resolved.cropImageUrl,
            fullImageUrl: resolved.fullImageUrl || photoUrl
          };
        }
      }
    }
    for (const pair of deepDiagnosis.contrastPairs) {
      if (
        (pair.cropImageUrlA && pair.cropImageUrlA === photoUrl)
        || (pair.fullImageUrlA && pair.fullImageUrlA === photoUrl)
        || (anonKey && normalizeAnonKey(pair.anonymousCodeA) === anonKey)
      ) {
        return {
          recordId: pair.recordIdA,
          resultId: pair.recordIdA,
          anonymousCode: pair.anonymousCodeA,
          totalScore: pair.scoreA,
          totalMaxScore: pair.totalMaxScore || l1.totalScore,
          subquestionScore: pair.subquestionScoreA,
          subquestionMaxScore: pair.subquestionMaxScore,
          observedExpression: quote || pair.quoteA,
          confidence: 1,
          cropImageUrl: photoUrl || pair.cropImageUrlA,
          fullImageUrl: pair.fullImageUrlA || photoUrl
        };
      }
      if (
        (pair.cropImageUrlB && pair.cropImageUrlB === photoUrl)
        || (pair.fullImageUrlB && pair.fullImageUrlB === photoUrl)
        || (anonKey && normalizeAnonKey(pair.anonymousCodeB) === anonKey)
      ) {
        return {
          recordId: pair.recordIdB,
          resultId: pair.recordIdB,
          anonymousCode: pair.anonymousCodeB,
          totalScore: pair.scoreB,
          totalMaxScore: pair.totalMaxScore || l1.totalScore,
          subquestionScore: pair.subquestionScoreB,
          subquestionMaxScore: pair.subquestionMaxScore,
          observedExpression: quote || pair.quoteB,
          confidence: 1,
          cropImageUrl: photoUrl || pair.cropImageUrlB,
          fullImageUrl: pair.fullImageUrlB || photoUrl
        };
      }
    }
  }

  const sq = subquestionId
    ? l1.subquestions.find((item) => item.subquestionId === subquestionId)
    : undefined;
  return {
    recordId: photoUrl,
    resultId: photoUrl,
    anonymousCode: label || "原卷切片",
    totalScore: 0,
    totalMaxScore: l1.totalScore,
    subquestionScore: 0,
    subquestionMaxScore: sq?.maxScore ?? l1.totalScore,
    observedExpression: quote,
    confidence: 1,
    cropImageUrl: photoUrl,
    fullImageUrl: photoUrl
  };
}

function formatSubquestionRef(l1: CohortAnalyticsL1Report, subquestionId: string): string {
  const idx = l1.subquestions.findIndex((sq) => sq.subquestionId === subquestionId);
  if (idx >= 0) {
    const h = formatSubquestionHeading(l1.subquestions[idx]!.title, idx);
    return h.badge;
  }
  return formatSubquestionHeading(subquestionId, 0).badge;
}

function findingCardToneClass(finding: DeepDiagnosisVerifiedFinding): string {
  if (finding.category === "deep_cognitive") return "is-deep";
  if (finding.category === "surface_execution") return "is-surface";
  if (finding.category === "structural_blindspot" || finding.category === "strategy_divergence") {
    return "is-structural";
  }
  return "";
}

function categoryBadgeTone(category: DeepDiagnosisVerifiedFinding["category"]): string {
  switch (category) {
    case "deep_cognitive":
      return "tone-indigo";
    case "surface_execution":
      return "tone-amber";
    case "structural_blindspot":
    case "strategy_divergence":
      return "tone-emerald";
    case "insufficient_evidence":
      return "tone-slate";
    default:
      return "tone-rose";
  }
}

function anchorRoleTone(role: DeepDiagnosisEvidenceAnchor["role"]): string {
  if (role === "contrast_positive") return "is-positive";
  if (role === "contrast_negative") return "is-negative";
  if (role === "counterexample") return "is-counter";
  return "";
}

function dependencyRelationBadge(kind: CrossSubquestionDependencyEdge["relationKind"]): {
  label: string;
  tone: string;
} {
  switch (kind) {
    case "strong_propagation_candidate":
      return { label: "疑似跨问传导", tone: "tone-rose" };
    case "inverse_immune_notable":
      return { label: "逆序免疫显著", tone: "tone-emerald" };
    case "decoupled_or_independent":
      return { label: "两问基本解耦", tone: "tone-slate" };
    default:
      return { label: "单侧零变异", tone: "tone-slate" };
  }
}

/**
 * 学情定调与可靠度边界条：
 * - 正常大样本且无噪声/拆空迁移/弃权警示时保持极简隐身，不抢首屏主次；
 * - 小样本、存疑/噪声卷、拆空口径变更或存在诚实弃权项时，以克制学术风格明确告知数据外推边界。
 */
export function SampleReliabilityStrip({
  l1,
  deepDiagnosis
}: {
  l1: CohortAnalyticsL1Report;
  deepDiagnosis?: DeepCohortDiagnosisV3;
}) {
  const scope = deepDiagnosis?.sampleScopeAssessment;
  const signals = l1.sampleQualitySignals;

  const isLowReliability =
    scope?.reliabilityLevel === "low_sample_exploratory"
    || scope?.reliabilityLevel === "insufficient"
    || signals?.reliabilityTier === "low"
    || signals?.reliabilityTier === "insufficient"
    || l1.sampleCount < 10;

  const policyText = scope
    ? humanizeGeneralizationPolicy(scope.generalizationPolicy, scope.reliabilityLevel)
    : "";
  const normalizedPolicy = normalizeForDedup(policyText);
  const policyCoversSmallSample = isLowReliability && isGenericSmallSampleCaveat(policyText);

  const cautionNotes: string[] = [];
  const cautionNorms: string[] = [];
  const pushUniqueNote = (rawNote: string) => {
    for (const sentence of splitAtomicNotes(rawNote)) {
      const norm = normalizeForDedup(sentence);
      if (!norm) continue;
      if (policyCoversSmallSample && isGenericSmallSampleCaveat(sentence)) {
        continue;
      }
      if (normalizedPolicy && isNearDuplicateNorm(normalizedPolicy, norm)) {
        continue;
      }
      if (cautionNorms.some((existing) => isNearDuplicateNorm(existing, norm))) {
        continue;
      }
      cautionNotes.push(sentence);
      cautionNorms.push(norm);
    }
  };

  if (scope?.honestBoundaryNote?.trim()) {
    pushUniqueNote(scope.honestBoundaryNote);
  }
  for (const note of signals?.schemaMigrationNotes ?? []) {
    pushUniqueNote(note);
  }
  for (const note of signals?.teacherCautionNotes ?? []) {
    pushUniqueNote(note);
  }

  const hasSignals = Boolean(
    isLowReliability
    || (signals && (signals.noiseRecordCount > 0 || signals.needsReviewCount > 0 || signals.schemaMigratedSubqIds.length > 0))
    || cautionNotes.length > 0
  );

  if (!hasSignals) return null;

  const reliabilityText = scope
    ? (DEEP_DIAGNOSIS_RELIABILITY_LABELS[scope.reliabilityLevel]
      ?? (isLowReliability ? "小样本探索 · 仅作个案参考，严禁外推全班" : "样本边界与口径提示"))
    : signals?.reliabilityTier === "insufficient"
      ? "有效证据不足 · 仅如实呈现卷面边界"
      : signals?.reliabilityTier === "low" || l1.sampleCount < 10
        ? "小样本探索 · 仅作个案参考，严禁外推全班"
        : "样本边界与口径提示";

  return (
    <aside
      className={`dd-reliability-strip ${isLowReliability ? "is-caution" : ""}`}
      aria-label="样本可靠度与数据边界提示"
    >
      <div className="dd-reliability-head">
        <span className="dd-reliability-title">
          {isLowReliability ? <ShieldAlert size={15} /> : <AlertCircle size={15} />}
          <span>{reliabilityText}</span>
        </span>
        <div className="dd-reliability-meta">
          <span className="dd-meta-chip">有效样本 {scope?.sampleCount ?? l1.sampleCount} 份</span>
          {signals && signals.noiseRecordCount > 0 && (
            <span className="dd-meta-chip">存疑/难辨 {signals.noiseRecordCount} 份</span>
          )}
          {signals && signals.needsReviewCount > 0 && (
            <span className="dd-meta-chip">待核对 {signals.needsReviewCount} 份</span>
          )}
          {signals && signals.pureBlankSheetCount > 0 && (
            <span className="dd-meta-chip">整卷空白 {signals.pureBlankSheetCount} 份</span>
          )}
        </div>
      </div>

      {policyText && (
        <p className="dd-reliability-policy">
          <PedagogicalMathProse value={policyText} />
        </p>
      )}

      {cautionNotes.length > 0 && (
        <ul className="dd-reliability-notes">
          {cautionNotes.map((note, idx) => (
            <li key={idx}>
              <PedagogicalMathProse value={note} inline />
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

function StratifiedInterventionCard({
  item,
  index
}: {
  item: DeepDiagnosisStratifiedIntervention;
  index: number;
}) {
  const [showSolution, setShowSolution] = useState(false);
  const tierLabel = item.tierKind ? DEEP_DIAGNOSIS_TIER_LABELS[item.tierKind] : `分层处方 ${index + 1}`;
  const tierTone =
    item.tierKind === "foundation"
      ? "tone-amber"
      : item.tierKind === "extension"
        ? "tone-emerald"
        : "tone-indigo";

  return (
    <article className="dd-intervention-card">
      <div className="dd-intervention-head">
        <div className="dd-intervention-title">
          <span className={`dd-badge ${tierTone}`}>{tierLabel}</span>
          <h4>
            <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.targetGroupLabel)} inline />
          </h4>
        </div>
        {(item.expectedCheck || item.referenceSolution) && (
          <button
            type="button"
            className="desktop-secondary-action"
            onClick={() => setShowSolution((v) => !v)}
          >
            {showSolution ? <EyeOff size={13} /> : <Eye size={13} />}
            {showSolution ? "收起验收门槛与解析" : "展开验收门槛与参考解析"}
          </button>
        )}
      </div>

      <p className="dd-intervention-meta">
        <strong>靶向机制：</strong>
        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.targetMechanism)} inline />
        {" · "}
        <strong>矫正目标：</strong>
        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.interventionGoal)} inline />
      </p>

      <div className="dd-intervention-task">
        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.variantTaskPrompt)} />
      </div>

      {showSolution && (item.expectedCheck || item.referenceSolution) && (
        <div className="dd-intervention-check">
          {item.expectedCheck && (
            <div>
              <strong>课堂验收门槛：</strong>
              <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.expectedCheck)} />
            </div>
          )}
          {item.referenceSolution && (
            <div>
              <strong>参考解答与要点：</strong>
              <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.referenceSolution)} />
            </div>
          )}
        </div>
      )}
    </article>
  );
}

/**
 * 旧版 V2 缓存克制升级提示条：
 * 当已加载的 L2 讲评尚无 V3 深度诊断时，以克制学术风格引导教师一键重新生成升级。
 */
export function LegacyV2UpgradeBanner({
  isViewingArchivedVersion = false,
  hasLatestV3 = false,
  generating = false,
  sampleCount,
  onUpgrade,
  onReturnLatest
}: {
  isViewingArchivedVersion?: boolean;
  hasLatestV3?: boolean;
  generating?: boolean;
  sampleCount: number;
  onUpgrade: () => void;
  onReturnLatest?: () => void;
}) {
  return (
    <aside className="dd-legacy-upgrade-banner" role="status" aria-label="旧版讲评缓存升级提示">
      <div className="dd-legacy-upgrade-copy">
        <Sparkles size={15} />
        <div>
          <strong>
            {isViewingArchivedVersion
              ? "当前正在查看旧版 V2 历史讲评缓存"
              : "当前为旧版 V2 讲评缓存，可一键升级为深度诊断 V3"}
          </strong>
          <span>
            {isViewingArchivedVersion && hasLatestV3
              ? "该历史快照不含同分异因隐性分层、跨问关联核验与按错因机制分层微练，可随时切回最新版 V3。"
              : "重新生成后将补充同分异因隐性分层、跨小问失分关联核验与按错因机制分层的换参微练。"}
          </span>
        </div>
      </div>
      <div className="dd-legacy-upgrade-actions">
        {isViewingArchivedVersion && hasLatestV3 && onReturnLatest ? (
          <button
            type="button"
            className="desktop-secondary-action"
            onClick={onReturnLatest}
          >
            切回最新版 V3
          </button>
        ) : (
          <button
            type="button"
            className="desktop-save-button"
            disabled={generating || sampleCount === 0}
            onClick={onUpgrade}
          >
            <Sparkles size={13} />
            {generating ? "正在升级生成 V3…" : "一键升级为深度诊断 V3"}
          </button>
        )}
      </div>
    </aside>
  );
}

const DEFAULT_VISIBLE_FINDINGS = 2;
const DEFAULT_VISIBLE_ANCHORS = 2;
const DEFAULT_VISIBLE_PAIRS = 2;

export function DeepDiagnosisView({
  l1,
  deepDiagnosis,
  sampleLookup,
  onInspectAnchor,
  onInspectSample,
  onOpenContrastPair
}: {
  l1: CohortAnalyticsL1Report;
  deepDiagnosis?: DeepCohortDiagnosisV3;
  sampleLookup: RealSampleLookup;
  onInspectAnchor?: (anchor: DeepDiagnosisEvidenceAnchor, finding: DeepDiagnosisVerifiedFinding) => void;
  onInspectSample?: (sample: AnalyticsEvidenceSample) => void;
  onOpenContrastPair?: (pairId: string, subquestionId: string) => void;
}) {
  const [expandAllDeep, setExpandAllDeep] = useState(false);
  const [showAllFindings, setShowAllFindings] = useState(false);
  const [showAllPairs, setShowAllPairs] = useState(false);
  const [expandedAnchorFindings, setExpandedAnchorFindings] = useState<Set<string>>(() => new Set());

  const meaningfulDeps = useMemo(
    () => (l1.crossSubquestionDependencies ?? []).filter((edge) => !edge.isZeroVariance && edge.sampleDenom > 0),
    [l1.crossSubquestionDependencies]
  );

  const sameScoreGroups = l1.sameScoreDivergentClusters ?? [];
  const hiddenSubgroups = deepDiagnosis?.hiddenSubgroups ?? [];

  // 合并「隐性分层」与「同分异因实测拆解」：将已纳入隐性分层的同分异因群指标并入对应卡片，仅保留未覆盖的实测拆解
  const { subgroupDivergenceById, unmatchedSameScoreGroups } = useMemo(() => {
    const byId = new Map<string, { scoreBandLabel: string; divergenceIndex: number; totalAtScore: number }>();
    const coveredGroupIndices = new Set<number>();

    for (const sg of hiddenSubgroups) {
      const sgId = sg.subgroupId || "";
      const sgRangeNums: string[] = Array.from((sg.scoreRangeDescription || "").match(/\d+(?:\.\d+)?/g) ?? []);
      sameScoreGroups.forEach((group, gIdx) => {
        const keyMatched = group.subgroups.some((sub) => sub.subgroupKey && sub.subgroupKey === sgId);
        const bandNums: string[] = Array.from(group.scoreBandLabel.match(/\d+(?:\.\d+)?/g) ?? []);
        const bandMatched =
          sgRangeNums.length > 0
          && bandNums.length > 0
          && bandNums.every((n) => sgRangeNums.includes(n));
        if (keyMatched || bandMatched) {
          coveredGroupIndices.add(gIdx);
          if (sgId && !byId.has(sgId)) {
            byId.set(sgId, {
              scoreBandLabel: group.scoreBandLabel,
              divergenceIndex: group.divergenceIndex,
              totalAtScore: group.totalAtScore
            });
          }
        }
      });
    }

    const unmatched = hiddenSubgroups.length > 0
      ? sameScoreGroups.filter((_group, gIdx) => !coveredGroupIndices.has(gIdx))
      : sameScoreGroups;
    return { subgroupDivergenceById: byId, unmatchedSameScoreGroups: unmatched };
  }, [hiddenSubgroups, sameScoreGroups]);

  const validContrastPairs = useMemo(
    () => (deepDiagnosis?.contrastPairs ?? []).filter(
      (pair) => Boolean(pair.recordIdA && pair.recordIdB && pair.recordIdA !== pair.recordIdB)
    ),
    [deepDiagnosis?.contrastPairs]
  );

  const verifiedFindings = deepDiagnosis?.verifiedFindings ?? [];
  const hasFindings = verifiedFindings.length > 0;
  const hasSubgroups = hiddenSubgroups.length > 0 || unmatchedSameScoreGroups.length > 0;
  const hasContrastPairs = validContrastPairs.length > 0;
  const hasInterventions = Boolean(deepDiagnosis?.stratifiedInterventions?.length);
  const hasAbstentions = Boolean(deepDiagnosis?.abstentionsAndLimitations?.length);
  const hasOpening = Boolean(deepDiagnosis?.openingEntryPoint?.trim());

  const hasCollapsibleContent = Boolean(
    verifiedFindings.length > DEFAULT_VISIBLE_FINDINGS
    || validContrastPairs.length > DEFAULT_VISIBLE_PAIRS
    || (hasFindings && (hasSubgroups || meaningfulDeps.length > 0 || hasInterventions || hasAbstentions))
  );

  if (!hasFindings && !hasSubgroups && !meaningfulDeps.length && !hasContrastPairs && !hasInterventions && !hasAbstentions) {
    return null;
  }

  const renderFindingCard = (finding: DeepDiagnosisVerifiedFinding, fIdx: number) => {
    const denom = Math.max(1, finding.denominatorCount);
    const shareText = pct(finding.reportedAffectedCount / denom, 0);
    const subqTags = finding.subquestionIds.map((id) => formatSubquestionRef(l1, id));
    const cleanSkillTag = humanizeDomainSkillTag(finding.domainSkillTag);
    const findingKey = finding.findingId || `finding-${fIdx}`;
    const secondaryBadge =
      subqTags.length > 0
        ? { label: `涉及 ${subqTags.join(" / ")}`, tone: "tone-indigo" }
        : finding.blindspotType && finding.blindspotType !== "standard_weakness" && finding.blindspotType !== "other"
          ? { label: DEEP_DIAGNOSIS_BLINDSPOT_LABELS[finding.blindspotType], tone: "tone-slate" }
          : cleanSkillTag
            ? { label: cleanSkillTag, tone: "tone-slate" }
            : null;

    const allAnchors = finding.evidenceAnchors.slice(0, 4);
    const anchorsExpanded = expandAllDeep || expandedAnchorFindings.has(findingKey);
    const visibleAnchors = anchorsExpanded ? allAnchors : allAnchors.slice(0, DEFAULT_VISIBLE_ANCHORS);
    const hiddenAnchorCount = Math.max(0, allAnchors.length - visibleAnchors.length);

    return (
      <article key={findingKey} className={`dd-finding-card ${findingCardToneClass(finding)}`}>
        <div className="dd-finding-top">
          <div className="dd-finding-title-col">
            <div className="dd-finding-badges">
              <span className={`dd-badge ${categoryBadgeTone(finding.category)}`}>
                {DEEP_DIAGNOSIS_CATEGORY_LABELS[finding.category]}
              </span>
              {secondaryBadge && (
                <span className={`dd-badge ${secondaryBadge.tone}`}>
                  {secondaryBadge.label}
                </span>
              )}
            </div>
            <h4>
              <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.title)} inline />
            </h4>
          </div>

          <div className="dd-finding-metric">
            <strong>
              {finding.reportedAffectedCount} / {finding.denominatorCount} 人
            </strong>
            <span>
              {finding.denominatorLabel ? `${sanitizeDeepDiagnosisDisplayText(finding.denominatorLabel)} · ` : ""}
              占 {shareText}
            </span>
          </div>
        </div>

        <p className="dd-finding-claim">
          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.claim)} />
        </p>

        <p className="dd-finding-mechanism">
          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.mechanismAnalysis)} />
        </p>

        {finding.surfaceVsDeepDistinction && (
          <div className="dd-distinction-bar">
            <strong>表层失误 vs 深层机制：</strong>
            <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.surfaceVsDeepDistinction)} inline />
          </div>
        )}

        {finding.counterexamplesOrLimits && (
          <p className="dd-limits-note">
            <strong>反例与适用边界：</strong>
            <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.counterexamplesOrLimits)} inline />
          </p>
        )}

        {allAnchors.length > 0 && (
          <div className="dd-anchors-wrap">
            <div className="dd-anchors-header">
              <span className="dd-anchors-label">
                卷面实证（{finding.evidenceAnchors.length} 份）
              </span>
              {allAnchors.length > DEFAULT_VISIBLE_ANCHORS && (
                <button
                  type="button"
                  className="dd-inline-toggle"
                  onClick={() => {
                    setExpandedAnchorFindings((prev) => {
                      const next = new Set(prev);
                      if (next.has(findingKey)) next.delete(findingKey);
                      else next.add(findingKey);
                      return next;
                    });
                  }}
                >
                  {anchorsExpanded ? "收起多余样本" : `展开其余 ${hiddenAnchorCount} 份`}
                </button>
              )}
            </div>
            <div className="dd-anchors-grid">
              {visibleAnchors.map((anchor, aIdx) => {
                const realSample = resolveRealSampleFromAnchor(anchor, l1, sampleLookup);
                const hasImage = Boolean(realSample.cropImageUrl || realSample.fullImageUrl);
                const subqBadge = formatSubquestionRef(l1, anchor.subquestionId);
                const hasRecordLink = isRealRecordId(realSample.recordId);
                return (
                  <div key={`${anchor.recordId}-${aIdx}`} className="dd-anchor-item">
                    <div>
                      <div className="dd-anchor-head">
                        <span className="dd-anchor-ident">
                          <span>{realSample.anonymousCode}</span>
                          <span className={`dd-anchor-role ${anchorRoleTone(anchor.role)}`}>
                            {DEEP_DIAGNOSIS_ANCHOR_ROLE_LABELS[anchor.role]}
                          </span>
                        </span>
                        <span className="dd-anchor-score">
                          {subqBadge} {realSample.subquestionScore}/{realSample.subquestionMaxScore}分 · 总 {realSample.totalScore}/{realSample.totalMaxScore}分
                        </span>
                      </div>
                      {anchor.quote && (
                        <div className="dd-anchor-quote">
                          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(anchor.quote)} inline />
                        </div>
                      )}
                      {anchor.note && (
                        <p className="dd-anchor-note">
                          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(anchor.note)} inline />
                        </p>
                      )}
                    </div>
                    {(hasImage || hasRecordLink) && (
                      <div className="dd-anchor-actions">
                        {hasImage && onInspectAnchor ? (
                          <button
                            type="button"
                            className="dd-anchor-btn"
                            onClick={() => onInspectAnchor(anchor, finding)}
                          >
                            <Presentation size={12} />
                            投屏查看原卷切片
                          </button>
                        ) : hasImage && onInspectSample ? (
                          <button
                            type="button"
                            className="dd-anchor-btn"
                            onClick={() => onInspectSample(realSample)}
                          >
                            <Presentation size={12} />
                            投屏查看原卷切片
                          </button>
                        ) : (
                          <span />
                        )}
                        {hasRecordLink && (
                          <a
                            className="dd-anchor-record-link"
                            href={`/history/${encodeURIComponent(realSample.recordId)}?electron=1`}
                            title={`查看 ${realSample.anonymousCode} 完整批改记录`}
                          >
                            完整原卷
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </article>
    );
  };

  const renderContrastPairCard = (pair: DeepCohortDiagnosisV3["contrastPairs"][number], idx: number) => {
    const kindLabel = DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS[pair.contrastKind];
    const isDivergent = pair.contrastKind === "same_score_divergence" || pair.contrastKind === "cross_question_transfer";
    const subqBadge = formatSubquestionRef(l1, pair.subquestionId);
    const hasCounterexample = Boolean(pair.counterexampleHint?.trim());
    return (
      <article key={pair.pairId || idx} className="dd-contrast-card">
        <div>
          <div className="dd-contrast-head">
            <span className={`dd-badge ${isDivergent ? "tone-indigo" : "tone-amber"}`}>
              {subqBadge} · {kindLabel}
            </span>
            <h4>
              <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.title)} inline />
            </h4>
          </div>

          <div className="dd-contrast-sides" style={{ marginTop: 10 }}>
            <div className="dd-contrast-side">
              <div className="dd-contrast-side-top">
                <strong>{pair.anonymousCodeA}</strong>
                <span>本问 {pair.subquestionScoreA}/{pair.subquestionMaxScore}分</span>
              </div>
              <span className="dd-contrast-side-role">
                <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.roleA)} inline />
              </span>
              <div className="dd-contrast-side-quote">
                <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.quoteA)} inline />
              </div>
            </div>
            <div className="dd-contrast-side">
              <div className="dd-contrast-side-top">
                <strong>{pair.anonymousCodeB}</strong>
                <span>本问 {pair.subquestionScoreB}/{pair.subquestionMaxScore}分</span>
              </div>
              <span className="dd-contrast-side-role">
                <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.roleB)} inline />
              </span>
              <div className="dd-contrast-side-quote">
                <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.quoteB)} inline />
              </div>
            </div>
          </div>
        </div>

        <p className="dd-contrast-prompt">
          <strong>分叉要点：</strong>
          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.divergenceSummary)} inline />
          <br />
          <strong>课堂追问：</strong>
          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.teachingPrompt)} inline />
        </p>

        {onOpenContrastPair && (
          <div className={`dd-contrast-foot ${hasCounterexample ? "" : "is-action-only"}`}>
            {hasCounterexample && (
              <span className="dd-subsec-note">
                <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.counterexampleHint)} inline />
              </span>
            )}
            <button
              type="button"
              className="dd-anchor-btn"
              onClick={() => onOpenContrastPair(pair.pairId, pair.subquestionId)}
            >
              <Columns2 size={12} />
              启动同屏对比
            </button>
          </div>
        )}
      </article>
    );
  };

  const primaryFindings = verifiedFindings.slice(0, DEFAULT_VISIBLE_FINDINGS);
  const secondaryFindings = verifiedFindings.slice(DEFAULT_VISIBLE_FINDINGS);
  const primaryPairs = validContrastPairs.slice(0, DEFAULT_VISIBLE_PAIRS);
  const secondaryPairs = validContrastPairs.slice(DEFAULT_VISIBLE_PAIRS);
  const subgroupCount = hiddenSubgroups.length + unmatchedSameScoreGroups.length;

  return (
    <section id="handout-sec-deep-diagnosis" className="handout-chapter dd-section" aria-label="深度认知诊断与分层讲评洞察">
      <header className="handout-chapter-head dd-chapter-head">
        <h2>深度认知诊断与隐性分层洞察</h2>
        {hasCollapsibleContent && (
          <button
            type="button"
            className="desktop-secondary-action dd-expand-all-btn"
            onClick={() => {
              const next = !expandAllDeep;
              setExpandAllDeep(next);
              setShowAllFindings(next);
              setShowAllPairs(next);
            }}
          >
            {expandAllDeep ? <EyeOff size={13} /> : <Eye size={13} />}
            {expandAllDeep ? "切回讲台精简视图" : "展开全部深度板块"}
          </button>
        )}
      </header>

      {hasOpening && deepDiagnosis && (
        <div className="dd-opening-lead">
          <span className="dd-opening-kicker">
            <Sparkles size={13} />
            前 5 分钟讲评破局切入点
          </span>
          <p>
            <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(deepDiagnosis.openingEntryPoint)} />
          </p>
        </div>
      )}

      {/* 1. 核心认知发现（讲台优先：默认展示前 2 项，其余折叠） */}
      {hasFindings && deepDiagnosis && (
        <div className="dd-subsec">
          <div className="dd-subsec-head">
            <h3>
              <Microscope size={15} />
              核心认知发现（{verifiedFindings.length} 项）
            </h3>
          </div>

          <div className="dd-findings-stack">
            {primaryFindings.map((finding, fIdx) => renderFindingCard(finding, fIdx))}
          </div>

          {secondaryFindings.length > 0 && (
            <details
              className="dd-more-fold"
              open={expandAllDeep || showAllFindings}
              onToggle={(event) => setShowAllFindings(event.currentTarget.open)}
            >
              <summary className="dd-more-fold-summary">
                <span>
                  {expandAllDeep || showAllFindings
                    ? `收起其余 ${secondaryFindings.length} 项次要发现`
                    : `展开其余 ${secondaryFindings.length} 项认知发现`}
                </span>
                <ChevronDown size={14} className="dd-fold-chevron" />
              </summary>
              <div className="dd-findings-stack dd-more-fold-body">
                {secondaryFindings.map((finding, offset) =>
                  renderFindingCard(finding, DEFAULT_VISIBLE_FINDINGS + offset)
                )}
              </div>
            </details>
          )}
        </div>
      )}

      {/* 2. 课堂精选并排对比投屏组（讲台高频动作，默认露前 2 组） */}
      {hasContrastPairs && deepDiagnosis && (
        <div className="dd-subsec">
          <div className="dd-subsec-head">
            <h3>
              <Columns2 size={15} />
              课堂精选并排对比投屏组（{validContrastPairs.length} 组）
            </h3>
          </div>

          <div className="dd-contrast-grid">
            {primaryPairs.map((pair, idx) => renderContrastPairCard(pair, idx))}
          </div>

          {secondaryPairs.length > 0 && (
            <details
              className="dd-more-fold"
              open={expandAllDeep || showAllPairs}
              onToggle={(event) => setShowAllPairs(event.currentTarget.open)}
            >
              <summary className="dd-more-fold-summary">
                <span>
                  {expandAllDeep || showAllPairs
                    ? `收起其余 ${secondaryPairs.length} 组对照`
                    : `展开其余 ${secondaryPairs.length} 组并排对照`}
                </span>
                <ChevronDown size={14} className="dd-fold-chevron" />
              </summary>
              <div className="dd-contrast-grid dd-more-fold-body">
                {secondaryPairs.map((pair, offset) =>
                  renderContrastPairCard(pair, DEFAULT_VISIBLE_PAIRS + offset)
                )}
              </div>
            </details>
          )}
        </div>
      )}

      {/* 3. 隐性分层与同分异因路径（已合并去重，默认折叠减轻讲台首屏负担） */}
      {hasSubgroups && (
        <details className="dd-fold-sec" open={expandAllDeep || !hasFindings}>
          <summary className="dd-fold-summary">
            <span className="dd-fold-title">
              <Layers size={15} />
              隐性分层与同分异因路径（{subgroupCount} 组）
            </span>
            <ChevronDown size={15} className="dd-fold-chevron" />
          </summary>

          <div className="dd-fold-body">
            {hiddenSubgroups.length > 0 && (
              <div className="dd-subgroups-grid">
                {hiddenSubgroups.map((sg, idx) => {
                  const matchedDiv = sg.subgroupId ? subgroupDivergenceById.get(sg.subgroupId) : undefined;
                  return (
                    <article key={sg.subgroupId || idx} className="dd-subgroup-card">
                      <div>
                        <div className="dd-subgroup-head">
                          <h4>
                            <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.label)} inline />
                          </h4>
                          <span className="dd-subgroup-count">{sg.reportedCount} 人</span>
                        </div>
                        <div className="dd-subgroup-range">
                          分数段：<PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.scoreRangeDescription)} inline />
                          {matchedDiv ? ` · 路径分裂度 ${pct(matchedDiv.divergenceIndex, 0)}` : ""}
                        </div>
                      </div>

                      <p className="dd-subgroup-mech">
                        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.distinguishingMechanism)} />
                      </p>

                      {sg.stratifiedStrategy && (
                        <p className="dd-subgroup-strategy">
                          <strong>针对策略：</strong>
                          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.stratifiedStrategy)} inline />
                        </p>
                      )}

                      {sg.representativeAnchors && sg.representativeAnchors.length > 0 && onInspectSample && (
                        <div className="dd-anchor-actions">
                          {sg.representativeAnchors.slice(0, 2).map((anchor, aIdx) => {
                            const realSample = resolveRealSampleFromAnchor(anchor, l1, sampleLookup);
                            if (!realSample.cropImageUrl && !realSample.fullImageUrl) return null;
                            return (
                              <button
                                key={`${anchor.recordId}-${aIdx}`}
                                type="button"
                                className="dd-anchor-btn"
                                onClick={() => onInspectSample(realSample)}
                              >
                                <Presentation size={12} />
                                查看 {realSample.anonymousCode}（{realSample.totalScore}/{realSample.totalMaxScore}分）
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            {unmatchedSameScoreGroups.length > 0 && (
              <div className="dd-findings-stack">
                {unmatchedSameScoreGroups.slice(0, 2).map((group, gIdx) => (
                  <div key={`${group.scoreBandLabel}-${gIdx}`} className="dd-same-score-box">
                    <div className="dd-same-score-head">
                      <strong>
                        同分异因实测拆解：{group.scoreBandLabel}（共 {group.totalAtScore} 人）
                      </strong>
                      <span className="dd-subsec-note">
                        路径分裂度 {pct(group.divergenceIndex, 0)}
                      </span>
                    </div>
                    <div className="dd-same-score-paths">
                      {group.subgroups.slice(0, 3).map((sub, sIdx) => (
                        <div key={sub.subgroupKey || sIdx} className="dd-same-score-path">
                          <div className="dd-same-score-path-top">
                            <strong>
                              <PedagogicalMathProse value={sub.label} inline />
                            </strong>
                            <span>{sub.count} 人</span>
                          </div>
                          {sub.representativeSamples && sub.representativeSamples[0] && onInspectSample && (
                            <button
                              type="button"
                              className="dd-anchor-btn"
                              onClick={() => onInspectSample(sub.representativeSamples![0]!)}
                            >
                              <Presentation size={12} />
                              投屏 {sub.representativeSamples[0].anonymousCode}（总 {sub.representativeSamples[0].totalScore}/{sub.representativeSamples[0].totalMaxScore}分）
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>
      )}

      {/* 4. 跨小问失分关联与逆序免疫对照（默认折叠，按需展开） */}
      {meaningfulDeps.length > 0 && (
        <details className="dd-fold-sec" open={expandAllDeep || !hasFindings}>
          <summary className="dd-fold-summary">
            <span className="dd-fold-title">
              <GitBranch size={15} />
              跨小问失分关联与逆序免疫对照（{Math.min(4, meaningfulDeps.length)} 组）
            </span>
            <ChevronDown size={15} className="dd-fold-chevron" />
          </summary>

          <div className="dd-fold-body">
            <div className="dd-dep-list">
              {meaningfulDeps.slice(0, 4).map((edge, idx) => {
                const fromLabel = formatSubquestionRef(l1, edge.fromId);
                const toLabel = formatSubquestionRef(l1, edge.toId);
                const badge = dependencyRelationBadge(edge.relationKind);
                return (
                  <div key={`${edge.fromId}-${edge.toId}-${idx}`} className="dd-dep-row">
                    <div className="dd-dep-link-title">
                      <span>{fromLabel}</span>
                      <ArrowRight size={13} />
                      <span>{toLabel}</span>
                      <span className={`dd-badge ${badge.tone}`}>{badge.label}</span>
                    </div>
                    <div className="dd-dep-bars">
                      <div className="dd-dep-bar-line">
                        <span>前问失分时后问失分</span>
                        <div className="dd-dep-track">
                          <i className="is-fail" style={{ width: `${Math.max(3, Math.round(edge.pFailGivenFail * 100))}%` }} />
                        </div>
                        <strong>{pct(edge.pFailGivenFail, 0)}</strong>
                      </div>
                      <div className="dd-dep-bar-line">
                        <span>前问满分时后问失分</span>
                        <div className="dd-dep-track">
                          <i className="is-pass" style={{ width: `${Math.max(3, Math.round(edge.pFailGivenPass * 100))}%` }} />
                        </div>
                        <strong>{pct(edge.pFailGivenPass, 0)}</strong>
                      </div>
                    </div>
                    <div className="dd-dep-immune">
                      <div>双问同失 {edge.bothFailedCount} 人</div>
                      <div>
                        前错后对免疫 <strong>{edge.inverseImmuneCount} 人</strong>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </details>
      )}

      {/* 5. 按错因机制分层的干预处方与换参变式微练（默认折叠，按需展开） */}
      {hasInterventions && deepDiagnosis && (
        <details className="dd-fold-sec" open={expandAllDeep || !hasFindings}>
          <summary className="dd-fold-summary">
            <span className="dd-fold-title">
              <Target size={15} />
              按错因机制分层教学处方与换参变式微练（{deepDiagnosis.stratifiedInterventions.length} 组）
            </span>
            <ChevronDown size={15} className="dd-fold-chevron" />
          </summary>

          <div className="dd-fold-body">
            <div className="dd-interventions-stack">
              {deepDiagnosis.stratifiedInterventions.map((inv, idx) => (
                <StratifiedInterventionCard key={`${inv.targetGroupLabel}-${idx}`} item={inv} index={idx} />
              ))}
            </div>
          </div>
        </details>
      )}

      {/* 6. 数据边界与不予过度外推说明（默认折叠，按需展开） */}
      {hasAbstentions && deepDiagnosis && (
        <details className="dd-fold-sec dd-abstentions-fold" open={expandAllDeep || !hasFindings}>
          <summary className="dd-fold-summary">
            <span className="dd-fold-title">
              <Compass size={14} />
              数据边界与不予过度外推说明（{deepDiagnosis.abstentionsAndLimitations.length} 项）
            </span>
            <ChevronDown size={15} className="dd-fold-chevron" />
          </summary>
          <div className="dd-fold-body">
            <aside className="dd-abstentions-box" aria-label="证据边界与诚实留白说明">
              <ul className="dd-abstentions-list">
                {deepDiagnosis.abstentionsAndLimitations.map((item, idx) => (
                  <li key={idx}>
                    <strong>
                      <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.topic)} inline />
                    </strong>
                    {item.sampleSizeWarning ? "（样本偏少）" : ""}：
                    <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.reason)} inline />
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        </details>
      )}
    </section>
  );
}
