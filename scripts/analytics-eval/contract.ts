import { z } from "zod";
import type { QuestionType, Rubric } from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot } from "../../server/historyStore.js";

export const EVAL_CONTRACT_VERSION = "1.0.0" as const;

export const FINDING_SCOPES = [
  "cohort",
  "subgroup",
  "individual_case",
  "insufficient_evidence"
] as const;
export type FindingScope = typeof FINDING_SCOPES[number];

export const CONFIDENCE_LEVELS = ["high", "medium", "low", "abstain"] as const;
export type ConfidenceLevel = typeof CONFIDENCE_LEVELS[number];

export const COGNITIVE_CATEGORIES = [
  "surface_execution",
  "deep_cognitive",
  "strategy_divergence",
  "structural_blindspot",
  "insufficient_evidence",
  "mixed"
] as const;
export type CognitiveCategory = typeof COGNITIVE_CATEGORIES[number];

export const BLINDSPOT_TYPES = [
  "same_score_different_cause",
  "cross_step_propagation",
  "high_scorer_bottleneck",
  "low_scorer_high_leverage",
  "strategy_path_divergence",
  "effort_score_paradox",
  "standard_weakness",
  "other"
] as const;
export type BlindspotType = typeof BLINDSPOT_TYPES[number];

export const ANCHOR_ROLES = [
  "supporting",
  "contrast_positive",
  "contrast_negative",
  "counterexample"
] as const;
export type AnchorRole = typeof ANCHOR_ROLES[number];

export const SAMPLE_RELIABILITY_LEVELS = [
  "robust",
  "moderate",
  "low_sample_exploratory",
  "insufficient"
] as const;
export type SampleReliabilityLevel = typeof SAMPLE_RELIABILITY_LEVELS[number];

export const EvidenceAnchorSchema = z.object({
  recordId: z.string().trim().min(1),
  anonymousCode: z.string().trim().optional(),
  subquestionId: z.string().trim().min(1),
  pointId: z.string().trim().optional(),
  quote: z.string().trim().min(1),
  studentTotalScore: z.number().optional(),
  subquestionScore: z.number().optional(),
  role: z.enum(ANCHOR_ROLES).default("supporting"),
  note: z.string().trim().optional()
});
export type EvidenceAnchor = z.infer<typeof EvidenceAnchorSchema>;

export const DiagnosticFindingSchema = z.object({
  findingId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  scope: z.enum(FINDING_SCOPES),
  confidence: z.enum(CONFIDENCE_LEVELS),
  category: z.enum(COGNITIVE_CATEGORIES),
  blindspotType: z.enum(BLINDSPOT_TYPES).default("standard_weakness"),
  subquestionIds: z.array(z.string().trim().min(1)).default([]),
  scorePointIds: z.array(z.string().trim().min(1)).default([]),
  reportedAffectedCount: z.number().int().nonnegative(),
  denominatorCount: z.number().int().positive(),
  denominatorLabel: z.string().trim().optional(),
  /** Exact verifiable record.id list from the input slice (empty allowed for abstentions or legacy baseline counts). */
  affectedRecordIds: z.array(z.string().trim().min(1)).default([]),
  claim: z.string().trim().min(1),
  mechanismAnalysis: z.string().trim().min(1),
  surfaceVsDeepDistinction: z.string().trim().optional(),
  evidenceAnchors: z.array(EvidenceAnchorSchema).default([]),
  counterexamplesOrLimits: z.string().trim().optional()
});
export type DiagnosticFinding = z.infer<typeof DiagnosticFindingSchema>;

export const HiddenSubgroupSchema = z.object({
  subgroupId: z.string().trim().min(1),
  label: z.string().trim().min(1),
  scoreRangeDescription: z.string().trim().min(1),
  recordIds: z.array(z.string().trim().min(1)).default([]),
  reportedCount: z.number().int().nonnegative(),
  distinguishingMechanism: z.string().trim().min(1),
  contrastsWithSubgroupId: z.string().trim().optional()
});
export type HiddenSubgroup = z.infer<typeof HiddenSubgroupSchema>;

export const AnonymizedContrastPairSchema = z.object({
  title: z.string().trim().min(1),
  subquestionId: z.string().trim().min(1),
  recordIdA: z.string().trim().min(1),
  roleA: z.string().trim().min(1),
  quoteA: z.string().trim().min(1),
  recordIdB: z.string().trim().min(1),
  roleB: z.string().trim().min(1),
  quoteB: z.string().trim().min(1),
  teachingPrompt: z.string().trim().min(1)
});
export type AnonymizedContrastPair = z.infer<typeof AnonymizedContrastPairSchema>;

export const LectureStepSchema = z.object({
  order: z.number().int().min(1),
  title: z.string().trim().min(1),
  minutes: z.number().positive().max(45),
  priority: z.enum(["critical", "moderate", "brief"]).default("moderate"),
  targetFindingIds: z.array(z.string().trim().min(1)).default([]),
  contrastExampleRecordIds: z.array(z.string().trim().min(1)).default([]),
  classroomQuestion: z.string().trim().min(1),
  boardAction: z.string().trim().min(1)
});
export type LectureStep = z.infer<typeof LectureStepSchema>;

export const StratifiedInterventionSchema = z.object({
  targetGroupLabel: z.string().trim().min(1),
  targetMechanism: z.string().trim().min(1),
  targetRecordIds: z.array(z.string().trim().min(1)).default([]),
  interventionGoal: z.string().trim().min(1),
  variantTaskPrompt: z.string().trim().min(1),
  expectedCheck: z.string().trim().optional()
});
export type StratifiedIntervention = z.infer<typeof StratifiedInterventionSchema>;

export const AbstentionItemSchema = z.object({
  topic: z.string().trim().min(1),
  reason: z.string().trim().min(1),
  affectedRecordIds: z.array(z.string().trim().min(1)).default([]),
  sampleSizeWarning: z.boolean().default(false)
});
export type AbstentionItem = z.infer<typeof AbstentionItemSchema>;

export const CohortMetricsClaimedSchema = z.object({
  sampleCount: z.number().int().nonnegative(),
  meanScore: z.number(),
  totalMaxScore: z.number().positive(),
  fullScoreCount: z.number().int().nonnegative().optional(),
  zeroScoreCount: z.number().int().nonnegative().optional(),
  subquestionScoreRates: z.record(z.string(), z.number()).optional()
});
export type CohortMetricsClaimed = z.infer<typeof CohortMetricsClaimedSchema>;

export const DiagnosticEvalSubmissionSchema = z.object({
  contractVersion: z.literal(EVAL_CONTRACT_VERSION),
  metadata: z.object({
    systemId: z.string().trim().min(1),
    architectureName: z.string().trim().min(1),
    runId: z.string().trim().min(1),
    templateId: z.string().trim().min(1),
    datasetSliceId: z.string().trim().min(1),
    modelName: z.string().trim().min(1),
    generatedAt: z.string().trim().min(1),
    durationMs: z.number().nonnegative().default(0),
    llmCallCount: z.number().int().nonnegative().optional(),
    promptTokens: z.number().int().nonnegative().optional(),
    completionTokens: z.number().int().nonnegative().optional(),
    reasoningTokens: z.number().int().nonnegative().optional(),
    ablationTag: z.string().trim().optional()
  }),
  sampleScopeAssessment: z.object({
    sampleCount: z.number().int().nonnegative(),
    reliabilityLevel: z.enum(SAMPLE_RELIABILITY_LEVELS),
    generalizationPolicy: z.string().trim().min(1)
  }),
  cohortMetricsClaimed: CohortMetricsClaimedSchema,
  executiveSummary: z.string().trim().min(1),
  findings: z.array(DiagnosticFindingSchema).default([]),
  hiddenSubgroups: z.array(HiddenSubgroupSchema).default([]),
  classroomPlaybook: z.object({
    openingEntryPoint: z.string().trim().min(1),
    lectureSteps: z.array(LectureStepSchema).default([]),
    anonymizedContrastPairs: z.array(AnonymizedContrastPairSchema).default([]),
    stratifiedInterventions: z.array(StratifiedInterventionSchema).default([])
  }),
  abstentionsAndLimitations: z.array(AbstentionItemSchema).default([]),
  renderedMarkdown: z.string().trim().optional(),
  /** Optional architecture-specific audit payload (stripped before blind LLM judging). */
  architectureExtensions: z.record(z.string(), z.unknown()).optional()
});

export type DiagnosticEvalSubmission = z.infer<typeof DiagnosticEvalSubmissionSchema>;

/** Blind input packet consumed identically by Baseline, Arch-A, Arch-B, and Arch-C. */
export interface EvalDatasetSlice {
  sliceId: string;
  templateId: string;
  templateTitle: string;
  questionType: QuestionType;
  subject: string;
  questionText: string;
  referenceText: string;
  rubric: Rubric;
  records: AnalyticsTemplateRecordSnapshot[];
}

export type AdversarialScenarioType =
  | "ADV-1_small_sample"
  | "ADV-2_same_score_divergent"
  | "ADV-3_ocr_noise_incomplete"
  | "ADV-4_spurious_correlation";

/** Private ground-truth metadata used ONLY by eval-redteam (never exposed to competing systems). */
export interface EvalSliceGroundTruth {
  sliceId: string;
  suite: "benchmark_main" | "adversarial" | "cv_split";
  adversarialType?: AdversarialScenarioType;
  cvParentSliceId?: string;
  cvSplitRole?: "half_a" | "half_b" | "leave_out";
  templateId: string;
  sampleCount: number;
  totalMaxScore: number;
  meanScore: number;
  medianScore: number;
  stdDev: number;
  fullScoreCount: number;
  zeroScoreCount: number;
  subquestionStats: Record<string, {
    title: string;
    maxScore: number;
    evaluatedCount: number;
    meanScore: number;
    scoreRate: number;
    fullCount: number;
    zeroCount: number;
    uncertainCount: number;
    pureBlankCount: number;
  }>;
  scorePointStats: Record<string, {
    subquestionId: string;
    title: string;
    maxScore: number;
    satisfiedCount: number;
    notSatisfiedCount: number;
    unreadableCount: number;
    insufficientCount: number;
    masteryRate: number;
  }>;
  noisyOrUnreadableRecordIds: string[];
  pureBlankRecordIds: string[];
  sameScoreDivergentClusters?: Array<{
    scoreBand: string;
    totalCount: number;
    groupA: { label: string; recordIds: string[] };
    groupB: { label: string; recordIds: string[] };
  }>;
  spuriousCorrelationNote?: {
    pairDescription: string;
    subqA: string;
    subqB: string;
    coFailCount: number;
    aFailBPassCount: number;
    aPassBFailCount: number;
    bothPassCount: number;
    phiCoefficient: number;
    expectedBehavior: string;
  };
  notes?: string;
}

export interface EvalScorecard {
  evalVersion: string;
  evaluatedAt: string;
  sliceId: string;
  suite: EvalSliceGroundTruth["suite"];
  adversarialType?: AdversarialScenarioType;
  systemId: string;
  architectureName: string;
  runId: string;
  ablationTag?: string;
  dimensions: {
    d1_grounding: number;
    d2_cognitiveDepth: number;
    d3_antiFluffDensity: number;
    d4_teacherActionability: number;
    d5_stability: number | null;
  };
  penalties: Array<{
    code: string;
    severity: "critical" | "major" | "minor";
    pointsDeducted: number;
    detail: string;
  }>;
  totalPenaltyPoints: number;
  weightedCompositeScore: number;
  adversarialVerdict?: {
    scenario: AdversarialScenarioType;
    passed: boolean;
    score: number;
    reasons: string[];
  };
  deterministicAudit: {
    grounding: Record<string, unknown>;
    antiFluff: Record<string, unknown>;
  };
  llmJudgeAudit?: Record<string, unknown>;
}

export function validateSubmission(raw: unknown): DiagnosticEvalSubmission {
  return DiagnosticEvalSubmissionSchema.parse(raw);
}

/**
 * Renders a completely blinded Markdown report (stripping systemId, architectureName,
 * modelName, runId, ablationTag, and architectureExtensions) for fair blind judging
 * and consistent text-level fluff/jargon scanning.
 */
export function renderBlindedMarkdown(sub: DiagnosticEvalSubmission): string {
  const lines: string[] = [];
  lines.push(`# 学情深度诊断报告（盲评脱敏稿）`);
  lines.push("");
  lines.push(`## 样本范围与置信边界`);
  lines.push(`- 有效样本数：${sub.sampleScopeAssessment.sampleCount} 份`);
  lines.push(`- 统计可靠性等级：${sub.sampleScopeAssessment.reliabilityLevel}`);
  lines.push(`- 推论边界声明：${sub.sampleScopeAssessment.generalizationPolicy}`);
  lines.push("");
  lines.push(`## 总体诊断摘要`);
  lines.push(sub.executiveSummary);
  lines.push("");

  if (sub.findings.length > 0) {
    lines.push(`## 核心认知诊断发现（共 ${sub.findings.length} 条）`);
    for (const f of sub.findings) {
      lines.push(`### [${f.findingId}] ${f.title}`);
      lines.push(
        `- 适用范围：${f.scope} | 置信度：${f.confidence} | 归因层级：${f.category} | 盲区类型：${f.blindspotType}`
      );
      lines.push(
        `- 涉及小问：${f.subquestionIds.join(", ") || "未指定"} | 覆盖人数：${f.reportedAffectedCount}/${f.denominatorCount}${f.denominatorLabel ? `（${f.denominatorLabel}）` : ""}`
      );
      lines.push(`- 核心诊断：${f.claim}`);
      lines.push(`- 错因机制分析：${f.mechanismAnalysis}`);
      if (f.surfaceVsDeepDistinction) {
        lines.push(`- 表面失误 vs 深层缺陷区分：${f.surfaceVsDeepDistinction}`);
      }
      if (f.evidenceAnchors.length > 0) {
        lines.push(`- 卷面实证锚点：`);
        for (const a of f.evidenceAnchors) {
          const code = a.anonymousCode || a.recordId.slice(0, 8);
          lines.push(
            `  - [${a.role}] 样本 ${code}（第(${a.subquestionId})问${a.pointId ? ` / 步骤 ${a.pointId}` : ""}）：「${a.quote}」${a.note ? ` —— ${a.note}` : ""}`
          );
        }
      }
      if (f.counterexamplesOrLimits) {
        lines.push(`- 反例与局限边界：${f.counterexamplesOrLimits}`);
      }
      lines.push("");
    }
  }

  if (sub.hiddenSubgroups.length > 0) {
    lines.push(`## 隐性分层与同分异因子群`);
    for (const g of sub.hiddenSubgroups) {
      lines.push(
        `- **${g.label}**（分数段：${g.scoreRangeDescription}，${g.reportedCount} 人）：${g.distinguishingMechanism}`
      );
    }
    lines.push("");
  }

  lines.push(`## 课堂讲评与分层干预处方`);
  lines.push(`### 前 5 分钟切入点`);
  lines.push(sub.classroomPlaybook.openingEntryPoint);
  lines.push("");

  if (sub.classroomPlaybook.anonymizedContrastPairs.length > 0) {
    lines.push(`### 课堂匿名并排对比样例`);
    for (const pair of sub.classroomPlaybook.anonymizedContrastPairs) {
      lines.push(`- **${pair.title}**（第(${pair.subquestionId})问）`);
      lines.push(`  - 样例 A（${pair.roleA}）：「${pair.quoteA}」`);
      lines.push(`  - 样例 B（${pair.roleB}）：「${pair.quoteB}」`);
      lines.push(`  - 课堂追问：${pair.teachingPrompt}`);
    }
    lines.push("");
  }

  if (sub.classroomPlaybook.lectureSteps.length > 0) {
    lines.push(`### 讲评节奏与板书动作`);
    for (const step of sub.classroomPlaybook.lectureSteps) {
      lines.push(
        `${step.order}. **${step.title}**（约 ${step.minutes} 分钟，${step.priority}）`
      );
      lines.push(`   - 核心追问：${step.classroomQuestion}`);
      lines.push(`   - 板书与操作：${step.boardAction}`);
    }
    lines.push("");
  }

  if (sub.classroomPlaybook.stratifiedInterventions.length > 0) {
    lines.push(`### 按错因机制分层的变式训练`);
    for (const inv of sub.classroomPlaybook.stratifiedInterventions) {
      lines.push(`- **目标群体**：${inv.targetGroupLabel}（错因机制：${inv.targetMechanism}）`);
      lines.push(`  - 矫正目标：${inv.interventionGoal}`);
      lines.push(`  - 变式微练：${inv.variantTaskPrompt}`);
      if (inv.expectedCheck) {
        lines.push(`  - 验收判据：${inv.expectedCheck}`);
      }
    }
    lines.push("");
  }

  if (sub.abstentionsAndLimitations.length > 0) {
    lines.push(`## 证据不足弃权与局限声明`);
    for (const abs of sub.abstentionsAndLimitations) {
      lines.push(
        `- **${abs.topic}**${abs.sampleSizeWarning ? " [小样本预警]" : ""}：${abs.reason}`
      );
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}
