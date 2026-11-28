import { z } from "zod";
import {
  COHORT_LEARNING_ANALYTICS_DEEP_AUDIT_SYSTEM,
  COHORT_LEARNING_ANALYTICS_DEEP_PLAYBOOK_SYSTEM
} from "../../shared/modelPrompts.js";
import { resolveRubricProfile } from "../../shared/subjectPacks.js";
import {
  PHYSICS_COMPETENCY_KEYS,
  PHYSICS_COMPETENCY_LABELS,
  type CohortAnalyticsL1Report,
  type CohortAnalyticsL2Briefing,
  type DeepCohortDiagnosisV3,
  type DeepDiagnosisContrastPair,
  type DeepDiagnosisHiddenSubgroup,
  type DeepDiagnosisVerifiedFinding,
  type ModelConfigInput,
  type TeacherReasoningEffort
} from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import { callStructured } from "../modelClient.js";
import { getOperationModelCalls, logProgress, throwIfOperationCancelled } from "../systemLog.js";
import { selectContrastivePairs } from "./contrastivePairer.js";
import {
  buildCanonicalPrioritySlots,
  computeCrossSubquestionDependencies,
  computeSameScoreDivergentClusters,
  computeSampleQualitySignals,
  extractRichRecordProfiles,
  formatReadableSubqLabel,
  type RichRecordProfile
} from "./deterministicProber.js";
import { runDeepDiagnosisEvidenceGate } from "./evidenceGate.js";

// ============================================================================
// Stage 3 Schema: Contrastive Hypothesis + Active Counterexample Falsifier
// ============================================================================

const auditFindingSchema = z.object({
  findingId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  verdict: z.enum(["confirmed", "refined", "falsified", "insufficient_evidence"]),
  scope: z.enum(["cohort", "subgroup", "individual_case", "insufficient_evidence"]),
  confidence: z.enum(["high", "medium", "low", "abstain"]),
  category: z.enum([
    "surface_execution",
    "deep_cognitive",
    "strategy_divergence",
    "structural_blindspot",
    "insufficient_evidence",
    "mixed"
  ]),
  blindspotType: z.enum([
    "same_score_different_cause",
    "cross_step_propagation",
    "high_scorer_bottleneck",
    "low_scorer_high_leverage",
    "strategy_path_divergence",
    "effort_score_paradox",
    "standard_weakness",
    "other"
  ]),
  domainSkillTag: z.string().trim().optional().default(""),
  subquestionIds: z.array(z.string().trim().min(1)).default([]),
  scorePointIds: z.array(z.string().trim().min(1)).default([]),
  reportedAffectedCount: z.number().int().nonnegative(),
  affectedRecordIds: z.array(z.string().trim().min(1)).default([]),
  claim: z.string().trim().min(12),
  mechanismAnalysis: z.string().trim().min(16),
  surfaceVsDeepDistinction: z.string().trim().optional().default(""),
  evidenceAnchors: z.array(z.object({
    recordId: z.string().trim().min(1),
    subquestionId: z.string().trim().min(1),
    pointId: z.string().trim().optional().default(""),
    quote: z.string().trim().min(1),
    role: z.enum(["supporting", "contrast_positive", "contrast_negative", "counterexample"]).default("supporting"),
    note: z.string().trim().optional().default("")
  })).max(5).default([]),
  counterexamplesOrLimits: z.string().trim().min(6)
});

const auditOutputSchema = z.object({
  generalizationPolicy: z.string().trim().min(1),
  findings: z.array(auditFindingSchema).max(8).default([]),
  hiddenSubgroups: z.array(z.object({
    subgroupId: z.string().trim().min(1),
    label: z.string().trim().min(1),
    subgroupKind: z.enum(["same_score_divergence", "high_scorer_blindspot", "low_scorer_leverage", "strategy_path", "other"]).default("same_score_divergence"),
    scoreRangeDescription: z.string().trim().min(1),
    recordIds: z.array(z.string().trim().min(1)).default([]),
    distinguishingMechanism: z.string().trim().min(1),
    contrastsWithSubgroupId: z.string().trim().optional().default(""),
    stratifiedStrategy: z.string().trim().optional().default("")
  })).max(6).default([]),
  abstentionsAndLimitations: z.array(z.object({
    topic: z.string().trim().min(1),
    reason: z.string().trim().min(1),
    affectedRecordIds: z.array(z.string().trim().min(1)).default([]),
    sampleSizeWarning: z.boolean().default(false)
  })).max(5).default([])
});

const auditOutputJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["generalizationPolicy", "findings", "hiddenSubgroups", "abstentionsAndLimitations"],
  properties: {
    generalizationPolicy: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "findingId", "title", "verdict", "scope", "confidence", "category",
          "blindspotType", "domainSkillTag", "subquestionIds", "scorePointIds",
          "reportedAffectedCount", "affectedRecordIds", "claim", "mechanismAnalysis",
          "surfaceVsDeepDistinction", "evidenceAnchors", "counterexamplesOrLimits"
        ],
        properties: {
          findingId: { type: "string" },
          title: { type: "string" },
          verdict: { type: "string", enum: ["confirmed", "refined", "falsified", "insufficient_evidence"] },
          scope: { type: "string", enum: ["cohort", "subgroup", "individual_case", "insufficient_evidence"] },
          confidence: { type: "string", enum: ["high", "medium", "low", "abstain"] },
          category: {
            type: "string",
            enum: ["surface_execution", "deep_cognitive", "strategy_divergence", "structural_blindspot", "insufficient_evidence", "mixed"]
          },
          blindspotType: {
            type: "string",
            enum: [
              "same_score_different_cause", "cross_step_propagation", "high_scorer_bottleneck",
              "low_scorer_high_leverage", "strategy_path_divergence", "effort_score_paradox",
              "standard_weakness", "other"
            ]
          },
          domainSkillTag: { type: "string" },
          subquestionIds: { type: "array", items: { type: "string" } },
          scorePointIds: { type: "array", items: { type: "string" } },
          reportedAffectedCount: { type: "integer" },
          affectedRecordIds: { type: "array", items: { type: "string" } },
          claim: { type: "string" },
          mechanismAnalysis: { type: "string" },
          surfaceVsDeepDistinction: { type: "string" },
          evidenceAnchors: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["recordId", "subquestionId", "pointId", "quote", "role", "note"],
              properties: {
                recordId: { type: "string" },
                subquestionId: { type: "string" },
                pointId: { type: "string" },
                quote: { type: "string" },
                role: { type: "string", enum: ["supporting", "contrast_positive", "contrast_negative", "counterexample"] },
                note: { type: "string" }
              }
            }
          },
          counterexamplesOrLimits: { type: "string" }
        }
      }
    },
    hiddenSubgroups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subgroupId", "label", "subgroupKind", "scoreRangeDescription",
          "recordIds", "distinguishingMechanism", "contrastsWithSubgroupId", "stratifiedStrategy"
        ],
        properties: {
          subgroupId: { type: "string" },
          label: { type: "string" },
          subgroupKind: {
            type: "string",
            enum: ["same_score_divergence", "high_scorer_blindspot", "low_scorer_leverage", "strategy_path", "other"]
          },
          scoreRangeDescription: { type: "string" },
          recordIds: { type: "array", items: { type: "string" } },
          distinguishingMechanism: { type: "string" },
          contrastsWithSubgroupId: { type: "string" },
          stratifiedStrategy: { type: "string" }
        }
      }
    },
    abstentionsAndLimitations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["topic", "reason", "affectedRecordIds", "sampleSizeWarning"],
        properties: {
          topic: { type: "string" },
          reason: { type: "string" },
          affectedRecordIds: { type: "array", items: { type: "string" } },
          sampleSizeWarning: { type: "boolean" }
        }
      }
    }
  }
} as const;

// ============================================================================
// Stage 4 Schema: Classroom Playbook + Legacy L2 Co-Synthesis
// ============================================================================

const competencyEnumSchema = z.enum(PHYSICS_COMPETENCY_KEYS);

const playbookOutputSchema = z.object({
  openingEntryPoint: z.string().trim().min(1),
  contrastPairPolishes: z.array(z.object({
    pairId: z.string().trim().min(1),
    title: z.string().trim().min(1),
    divergenceSummary: z.string().trim().min(1),
    teachingPrompt: z.string().trim().min(1),
    counterexampleHint: z.string().trim().optional().default("")
  })).max(6).default([]),
  lectureSteps: z.array(z.object({
    order: z.number().int().min(1),
    title: z.string().trim().min(1),
    minutes: z.number().min(1).max(30),
    priority: z.enum(["critical", "moderate", "brief"]).default("moderate"),
    targetFindingIds: z.array(z.string().trim().min(1)).default([]),
    contrastPairIds: z.array(z.string().trim().min(1)).default([]),
    classroomQuestion: z.string().trim().min(1),
    boardAction: z.string().trim().min(1)
  })).min(1).max(6),
  stratifiedInterventions: z.array(z.object({
    tierKind: z.enum(["foundation", "breakthrough", "extension"]).default("breakthrough"),
    targetGroupLabel: z.string().trim().min(1),
    targetMechanism: z.string().trim().min(1),
    targetRecordIds: z.array(z.string().trim().min(1)).default([]),
    interventionGoal: z.string().trim().min(1),
    variantTaskPrompt: z.string().trim().min(1),
    expectedCheck: z.string().trim().min(1),
    referenceSolution: z.string().trim().optional().default("")
  })).min(1).max(4),
  // Legacy-compatible L2 fields
  executiveSummary: z.string().trim().min(1),
  commonWeaknesses: z.array(z.object({
    competencyKey: competencyEnumSchema,
    specificWeaknessTitle: z.string().trim().min(1),
    evidenceSummary: z.string().trim().min(1),
    affectedStudentCount: z.number().int().nonnegative(),
    teachingPrescription: z.string().trim().min(1)
  })).min(1).max(4),
  subquestionInsights: z.array(z.object({
    subquestionId: z.string().trim().min(1),
    questionEssenceAndOptionMap: z.string().trim().min(1),
    stepBottleneckGuidance: z.string().trim().optional().default(""),
    boardContrastLatex: z.string().trim().optional().default(""),
    clusterReviews: z.array(z.object({
      clusterRank: z.number().int().min(1),
      observedExpression: z.string().trim().min(1),
      shortErrorTag: z.string().trim().min(1),
      whyWrong: z.string().trim().min(1),
      howToLeadBack: z.string().trim().min(1)
    })).max(5).default([]),
    processReviews: z.array(z.object({
      processRank: z.number().int().min(1),
      quoteLatex: z.string().trim().min(1),
      whyWrong: z.string().trim().min(1),
      howToLeadBack: z.string().trim().min(1)
    })).max(3).default([])
  })).min(1),
  variantExercises: z.array(z.object({
    title: z.string().trim().min(1),
    targetedWeakness: z.string().trim().min(1),
    problemStatementLatex: z.string().trim().min(1),
    referenceAnswerLatex: z.string().trim().min(1),
    keyAnalysisLatex: z.string().trim().min(1)
  })).min(1).max(3)
});

const playbookOutputJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "openingEntryPoint", "contrastPairPolishes", "lectureSteps", "stratifiedInterventions",
    "executiveSummary", "commonWeaknesses", "subquestionInsights", "variantExercises"
  ],
  properties: {
    openingEntryPoint: { type: "string" },
    contrastPairPolishes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["pairId", "title", "divergenceSummary", "teachingPrompt", "counterexampleHint"],
        properties: {
          pairId: { type: "string" },
          title: { type: "string" },
          divergenceSummary: { type: "string" },
          teachingPrompt: { type: "string" },
          counterexampleHint: { type: "string" }
        }
      }
    },
    lectureSteps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["order", "title", "minutes", "priority", "targetFindingIds", "contrastPairIds", "classroomQuestion", "boardAction"],
        properties: {
          order: { type: "integer" },
          title: { type: "string" },
          minutes: { type: "number" },
          priority: { type: "string", enum: ["critical", "moderate", "brief"] },
          targetFindingIds: { type: "array", items: { type: "string" } },
          contrastPairIds: { type: "array", items: { type: "string" } },
          classroomQuestion: { type: "string" },
          boardAction: { type: "string" }
        }
      }
    },
    stratifiedInterventions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "tierKind", "targetGroupLabel", "targetMechanism", "targetRecordIds",
          "interventionGoal", "variantTaskPrompt", "expectedCheck", "referenceSolution"
        ],
        properties: {
          tierKind: { type: "string", enum: ["foundation", "breakthrough", "extension"] },
          targetGroupLabel: { type: "string" },
          targetMechanism: { type: "string" },
          targetRecordIds: { type: "array", items: { type: "string" } },
          interventionGoal: { type: "string" },
          variantTaskPrompt: { type: "string" },
          expectedCheck: { type: "string" },
          referenceSolution: { type: "string" }
        }
      }
    },
    executiveSummary: { type: "string" },
    commonWeaknesses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["competencyKey", "specificWeaknessTitle", "evidenceSummary", "affectedStudentCount", "teachingPrescription"],
        properties: {
          competencyKey: { type: "string", enum: [...PHYSICS_COMPETENCY_KEYS] },
          specificWeaknessTitle: { type: "string" },
          evidenceSummary: { type: "string" },
          affectedStudentCount: { type: "integer" },
          teachingPrescription: { type: "string" }
        }
      }
    },
    subquestionInsights: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subquestionId", "questionEssenceAndOptionMap", "stepBottleneckGuidance",
          "boardContrastLatex", "clusterReviews", "processReviews"
        ],
        properties: {
          subquestionId: { type: "string" },
          questionEssenceAndOptionMap: { type: "string" },
          stepBottleneckGuidance: { type: "string" },
          boardContrastLatex: { type: "string" },
          clusterReviews: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["clusterRank", "observedExpression", "shortErrorTag", "whyWrong", "howToLeadBack"],
              properties: {
                clusterRank: { type: "integer" },
                observedExpression: { type: "string" },
                shortErrorTag: { type: "string" },
                whyWrong: { type: "string" },
                howToLeadBack: { type: "string" }
              }
            }
          },
          processReviews: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["processRank", "quoteLatex", "whyWrong", "howToLeadBack"],
              properties: {
                processRank: { type: "integer" },
                quoteLatex: { type: "string" },
                whyWrong: { type: "string" },
                howToLeadBack: { type: "string" }
              }
            }
          }
        }
      }
    },
    variantExercises: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "targetedWeakness", "problemStatementLatex", "referenceAnswerLatex", "keyAnalysisLatex"],
        properties: {
          title: { type: "string" },
          targetedWeakness: { type: "string" },
          problemStatementLatex: { type: "string" },
          referenceAnswerLatex: { type: "string" },
          keyAnalysisLatex: { type: "string" }
        }
      }
    }
  }
} as const;

// ============================================================================
// Compact Bounded Cohort Evidence Ledger Builder (Zero Context Blowup)
// ============================================================================

function buildCompactAuditLedger(params: {
  template: AnalyticsTemplateSnapshot;
  profiles: readonly RichRecordProfile[];
  priorityIds: ReadonlySet<string>;
  maxRecords?: number;
}): {
  ledger: Array<Record<string, unknown>>;
  aliasToRecordId: Map<string, string>;
  recordIdToAlias: Map<string, string>;
} {
  const { template, profiles, priorityIds, maxRecords = 48 } = params;
  const selected: RichRecordProfile[] = [];
  const seen = new Set<string>();
  const add = (p: RichRecordProfile) => {
    if (seen.has(p.recordId) || selected.length >= maxRecords) return;
    seen.add(p.recordId);
    selected.push(p);
  };

  // 1. Priority records (contrast pairs, same-score splits, noisy/blank exemplars)
  for (const p of profiles) {
    if (priorityIds.has(p.recordId)) add(p);
  }
  // 2. Imperfect non-blank records (evenly stratified if cohort is huge)
  const imperfect = profiles.filter((p) => !p.isPureBlankSheet && p.totalScore < p.totalMaxScore - 1e-6);
  const remBudget = Math.max(0, maxRecords - selected.length - 4);
  if (imperfect.length <= remBudget) {
    imperfect.forEach(add);
  } else if (remBudget > 0) {
    const stride = Math.max(1, Math.floor(imperfect.length / remBudget));
    for (let i = 0; i < imperfect.length; i += stride) {
      add(imperfect[i]!);
    }
  }
  // 3. Up to 3 full-score exemplars for positive contrast
  profiles.filter((p) => p.totalScore >= p.totalMaxScore - 1e-6).slice(0, 3).forEach(add);
  // 4. Up to 2 pure blank sheets if present
  profiles.filter((p) => p.isPureBlankSheet).slice(0, 2).forEach(add);

  const aliasToRecordId = new Map<string, string>();
  const recordIdToAlias = new Map<string, string>();

  const ledger = selected.map((p, idx) => {
    const alias = `S${String(idx + 1).padStart(2, "0")}`;
    aliasToRecordId.set(alias, p.recordId);
    recordIdToAlias.set(p.recordId, alias);

    const subDetail: Record<string, unknown> = {};
    for (const sq of template.rubric.subquestions) {
      const s = p.subquestions[sq.id];
      if (!s) continue;
      if (s.isPureBlank) {
        subDetail[sq.id] = { 得分: `0/${s.maxScore}`, 状态: "纯空白" };
        continue;
      }
      subDetail[sq.id] = {
        得分: `${s.score}/${s.maxScore}`,
        状态: s.finalAnswerStatus,
        ...(s.isNoisy ? { 噪声: true } : {}),
        ...(s.hasStruckOutInk ? { 划改: true } : {}),
        原式: s.bestVerbatimQuote.slice(0, 85),
        ...(s.failedPoints.length > 0
          ? {
              失分步: s.failedPoints.slice(0, 2).map((fp) =>
                `${fp.pointId}:${fp.quote ? fp.quote.slice(0, 42) : fp.title.slice(0, 14)}`
              )
            }
          : {}),
        ...(s.satisfiedPointIds.length > 0 ? { 对步: s.satisfiedPointIds } : {})
      };
    }
    const unevalSubqIds = template.rubric.subquestions
      .filter((sq) => !p.subquestions[sq.id]?.evaluated)
      .map((sq) => sq.id);
    const evalScoreSum = Object.values(p.subquestions).reduce((s, q) => s + (q.evaluated ? q.score : 0), 0);
    const unevalMaxSum = template.rubric.subquestions
      .filter((sq) => !p.subquestions[sq.id]?.evaluated)
      .reduce((s, sq) => s + sq.maxScore, 0);
    const unevalRemScore = Math.max(0, Number((p.totalScore - evalScoreSum).toFixed(2)));

    return {
      id: alias,
      总分: `${p.totalScore}/${p.totalMaxScore}`,
      ...(unevalSubqIds.length > 0
        ? {
            历史合空守恒: `未拆空小问(${unevalSubqIds.join("+")})合计实得 ${unevalRemScore}/${unevalMaxSum} 分（总分守恒确证，不计入单一拆空分母）`
          }
        : {}),
      ...(p.isNoisy ? { 存疑: p.noiseReasons[0] } : {}),
      各问: subDetail
    };
  });

  return { ledger, aliasToRecordId, recordIdToAlias };
}

// ============================================================================
// Main Production Entry: EquiGrade Deep Diagnosis V3 Engine
// ============================================================================

export interface RunDeepDiagnosisV3Params {
  template: AnalyticsTemplateSnapshot;
  l1: CohortAnalyticsL1Report;
  effectiveRecords: readonly AnalyticsTemplateRecordSnapshot[];
  config: ModelConfigInput;
  model: string;
  routeKey: "cohort_learning_analytics";
  reasoningEffort: TeacherReasoningEffort;
  operationId?: string;
  images?: Array<{ base64: string; mimeType: string }>;
  systemPromptOverride?: string;
}

export interface RunDeepDiagnosisV3Result {
  deepDiagnosis: DeepCohortDiagnosisV3;
  legacyData: {
    executiveSummary: string;
    commonWeaknesses: CohortAnalyticsL2Briefing["commonWeaknesses"];
    subquestionInsights: CohortAnalyticsL2Briefing["subquestionInsights"];
    lectureScript: CohortAnalyticsL2Briefing["lectureScript"];
    variantExercises: CohortAnalyticsL2Briefing["variantExercises"];
  };
  durationMs: number;
  llmCallCount: number;
  usage?: CohortAnalyticsL2Briefing["usage"];
}

async function callStructuredWithTextFallback<T>(
  config: ModelConfigInput,
  params: Parameters<typeof callStructured<T>>[1]
) {
  try {
    return await callStructured<T>(config, params);
  } catch (err) {
    if (
      params.images &&
      params.images.length > 0 &&
      err instanceof Error &&
      /image|vision|multimodal|content.*array/i.test(err.message)
    ) {
      const { images: _ignored, ...textOnly } = params;
      return await callStructured<T>(config, textOnly);
    }
    throw err;
  }
}

export async function runDeepDiagnosisV3Engine(
  params: RunDeepDiagnosisV3Params
): Promise<RunDeepDiagnosisV3Result> {
  const { template, l1, effectiveRecords, config, model, routeKey, reasoningEffort, operationId, images } = params;
  const startedAt = performance.now();
  const rubricProfile = resolveRubricProfile(template.rubric);
  const subjectName = rubricProfile.subjectPack.displayName;
  const enableFormulaChecks = rubricProfile.subjectPack.rendererPolicy.autoDetectInlineFormula;

  const effectiveConfig: ModelConfigInput = {
    ...config,
    maxOutputTokens: Math.max(config.maxOutputTokens ?? 32_768, 32_768),
    timeoutMs: Math.max(config.timeoutMs ?? 180_000, 180_000)
  };

  // --------------------------------------------------------------------------
  // Stage 1: Deterministic Prober + Rich Evidence Extraction
  // --------------------------------------------------------------------------
  const { stepSchema, profiles } = extractRichRecordProfiles(template, effectiveRecords);
  const dependencies =
    l1.crossSubquestionDependencies ?? computeCrossSubquestionDependencies(template, profiles);
  const sameScoreClusters =
    l1.sameScoreDivergentClusters ?? computeSameScoreDivergentClusters(template, profiles);
  const qualitySignals =
    l1.sampleQualitySignals ?? computeSampleQualitySignals(template, profiles, l1.subquestions);
  const prioritySlots = buildCanonicalPrioritySlots({
    template,
    l1,
    profiles,
    dependencies,
    sameScoreClusters,
    qualitySignals
  });

  // --------------------------------------------------------------------------
  // Stage 2: Four-Type Zero-Self-Pairing Contrastive Pairer
  // --------------------------------------------------------------------------
  const candidatePairs = selectContrastivePairs({
    template,
    profiles,
    stepSchema,
    sameScoreClusters,
    dependencies,
    maxTotalPairs: 5
  });

  if (operationId) {
    throwIfOperationCancelled(operationId);
    logProgress(
      operationId,
      "model",
      routeKey,
      `深度诊断 V3 · 阶段 1/2：正在执行对比假设生成与主动反例证伪审计（${model}）`,
      {
        templateId: template.id,
        sampleCount: l1.sampleCount,
        prioritySlots: prioritySlots.length,
        contrastPairs: candidatePairs.length
      }
    );
  }

  // Priority record IDs for compact cohort ledger (short aliases S01..S48 keep prompt & output 10x leaner!)
  const priorityIds = new Set<string>();
  for (const p of candidatePairs) {
    priorityIds.add(p.recordIdA);
    priorityIds.add(p.recordIdB);
  }
  for (const g of sameScoreClusters) {
    for (const sg of g.subgroups) sg.recordIds.slice(0, 5).forEach((id) => priorityIds.add(id));
  }
  for (const s of prioritySlots) {
    s.affectedRecordIds.slice(0, 4).forEach((id) => priorityIds.add(id));
  }
  qualitySignals.noiseRecordIds.slice(0, 5).forEach((id) => priorityIds.add(id));

  const { ledger: compactLedger, aliasToRecordId, recordIdToAlias } = buildCompactAuditLedger({
    template,
    profiles,
    priorityIds,
    maxRecords: 48
  });

  const toAlias = (id: string) => recordIdToAlias.get(id) ?? id;
  const validRecordIdSet = new Set(profiles.map((p) => p.recordId));
  const resolveAliasOrId = (raw: string): string | null => {
    const t = raw.trim();
    const mapped = aliasToRecordId.get(t);
    if (mapped) return mapped;
    if (validRecordIdSet.has(t)) return t;
    return null;
  };
  const resolveAliasList = (list: readonly string[]): string[] =>
    [...new Set(list.map(resolveAliasOrId).filter((v): v is string => Boolean(v)))];

  const stage3Payload = {
    学科与题型: {
      学科: subjectName,
      题型: l1.questionType === "large" ? "综合解答大题" : "选填/实验小题",
      评分范式: rubricProfile.gradingParadigm,
      启用公式量纲校验: enableFormulaChecks
    },
    原题题干: (template.questionText || template.rubric.recognizedQuestionText || template.title).slice(0, 1200),
    参考解答要点: (template.referenceText || "").slice(0, 900),
    全班确定性统计: {
      总有效样本数: l1.sampleCount,
      满分: l1.totalScore,
      均分: l1.meanScore,
      中位数: l1.medianScore,
      标准差: l1.stdDev,
      得分率: l1.difficultyIndex,
      满分人数: l1.fullScoreCount,
      零分人数: l1.zeroScoreCount,
      整卷空白人数: qualitySignals.pureBlankSheetCount,
      存疑或涂改卷数: qualitySignals.noiseRecordCount,
      可靠度等级: qualitySignals.reliabilityTier,
      数据边界提醒: qualitySignals.teacherCautionNotes
    },
    各小问精确统计与步骤: l1.subquestions.map((sq) => ({
      subquestionId: sq.subquestionId,
      标题: formatReadableSubqLabel(sq.title, sq.subquestionId),
      满分: sq.maxScore,
      有效参评人数: sq.evaluatedSampleCount,
      均分: sq.meanScore,
      得分率: sq.scoreRate,
      满分人数: sq.fullSubqCount,
      部分得分或中途受阻: sq.partialOrStalledCount,
      纯空白: sq.pureBlankCount,
      动笔未结题: sq.attemptedMissingResultCount,
      参考答案: sq.referenceAnswers,
      得分点: sq.points.map((pt) => ({
        pointId: pt.pointId,
        名称: pt.title,
        类型: pt.type,
        满分: pt.maxScore,
        做对人数: pt.masteredCount,
        做对率: pt.masteryRate,
        写错人数: pt.wroteWrongCount,
        未写出人数: pt.omittedCount,
        期望表达式: pt.expected
      })),
      高频错答簇: sq.topWrongClusters.slice(0, 4).map((c) => ({
        错答: c.displayExpression,
        人数: c.count,
        样本: c.samples.slice(0, 3).map((s) => toAlias(s.recordId)).filter((x) => x.startsWith("S"))
      })),
      高频过程错式: sq.wrongProcessClusters.slice(0, 3).map((wp) => ({
        步骤: wp.pointTitle,
        错式: wp.quoteLatex,
        人数: wp.count
      }))
    })),
    主失分与盲区优先级槽位: prioritySlots.map((slot) => ({
      slotId: slot.slotId,
      类型: slot.slotKind,
      涉及小问: slot.subquestionIds,
      标题: slot.title,
      确定性摘要: slot.metricsSummary,
      分母: slot.denominatorCount,
      代表样本: slot.affectedRecordIds.map(toAlias).filter((x) => x.startsWith("S")).slice(0, 6)
    })),
    跨小问精确列联表与Fisher检验: dependencies.slice(0, 6).map((e) => ({
      路径: `${e.fromId} → ${e.toId} (${e.fromTitle} → ${e.toTitle})`,
      共同参评: e.sampleDenom,
      同错: e.bothFailedCount,
      前错后对逆序免疫: e.inverseImmuneCount,
      前对后错: e.onlyTargetFailedCount,
      同对: e.bothPassedCount,
      前错时后错率: e.pFailGivenFail,
      前对时后错率: e.pFailGivenPass,
      phi: e.phi,
      fisherPValue: e.fisherPValue,
      零变异: e.isZeroVariance,
      统计定性: e.relationKind
    })),
    同分异因2Medoid拆群: sameScoreClusters.map((g) => ({
      分数档: g.scoreBandLabel,
      总人数: g.totalAtScore,
      分裂度: g.divergenceIndex,
      子群: g.subgroups.map((sg) => ({
        subgroupKey: sg.subgroupKey,
        画像: sg.label,
        得分向量: sg.vectorSignature,
        人数: sg.count,
        代表样本: sg.recordIds.map(toAlias).filter((x) => x.startsWith("S")).slice(0, 6)
      }))
    })),
    四类零自配对跨卷对比对: candidatePairs.map((cp) => ({
      pairId: cp.pairId,
      类型: cp.contrastKind,
      小问: cp.subquestionId,
      样本A: { id: toAlias(cp.recordIdA), 角色: cp.roleA, 总分: cp.scoreA, 本问得分: cp.subquestionScoreA, 原式: cp.quoteA },
      样本B: { id: toAlias(cp.recordIdB), 角色: cp.roleB, 总分: cp.scoreB, 本问得分: cp.subquestionScoreB, 原式: cp.quoteB }
    })),
    全班真实作答证据账本: compactLedger
  };

  const auditPrompt = [
    `请以【${subjectName}】学科主动反例证伪审计官身份，基于下方完整确定性数据与真实卷面账本，输出经过严格反例审查的深度学情发现 JSON。`,
    "【硬性要求（务必精炼、禁止超长输出）】：",
    "1. 输出 3～5 条最核心 finding（全员满分或 N<8 可输出 0～2 条），优先覆盖『主失分与盲区优先级槽位』中的每一个高失分主问（且必须引用各槽位给出的高频典型错答与核心物理概念，确保折半稳定性）与同分异因裂解群；每条 claim / mechanismAnalysis / counterexamplesOrLimits 精炼控制在 60～160 字。",
    "2. 所有样本编号统一使用账本中的短编号（如 S01、S02，每条 finding 的 affectedRecordIds 最多列 12 个真实匹配的短编号），严禁编造编号！reportedAffectedCount 严禁盲目放大为整步未得分总人数。",
    "3. 若存在『同分异因2Medoid拆群』，在 hiddenSubgroups 中使用对应的 subgroupKey 作为 subgroupId（后端会自动水合该子群全量真实学生名单），recordIds 仅需填 3～6 个代表短编号（如 S01）。重要：若某子群含历史合空记录（账本标明『历史合空守恒』），必须遵守总分守恒（总分 − 已评小问得分 = 未拆空小问总得分），确证其与对侧子群形成真实同分异因互补，严禁将历史合空误判为“分群伪裂”或否定同分异因，同时也不得把历史合空样本计入单一拆空的失分分母！",
    "4. 若跨小问列联表标明 decoupled_or_independent（|φ|<0.18 或 Fisher p>0.10），严禁断言因果传导，须明确写出两问独立失分。",
    "5. 每条 finding 附 1～2 条 evidenceAnchors，其 recordId 填短编号（如 S01），quote 逐字取自该样本在账本中的真实原式。注意：generalizationPolicy 与 domainSkillTag 必须写纯中文（严禁输出英文下划线枚举词），正文中提及学生一律称「某样本」或「样本 #编号」，严禁在中文句子中夹带 S01/F1/2_3/2-Medoid/列联表 等内部记号！",
    JSON.stringify(stage3Payload)
  ].join("\n\n");

  const auditSystem = params.systemPromptOverride
    ? `${COHORT_LEARNING_ANALYTICS_DEEP_AUDIT_SYSTEM}\n\n附加教研规则：\n${params.systemPromptOverride}`
    : COHORT_LEARNING_ANALYTICS_DEEP_AUDIT_SYSTEM;

  const auditResp = await callStructuredWithTextFallback(effectiveConfig, {
    model,
    routeKey,
    system: auditSystem,
    prompt: auditPrompt,
    ...(images && images.length > 0 ? { images: images.slice(0, 2) } : {}),
    schemaName: "deep_diagnosis_v3_audit",
    schema: auditOutputJsonSchema,
    validate: (raw) => auditOutputSchema.parse(raw),
    reasoningEffort,
    operationId
  });

  if (operationId) throwIfOperationCancelled(operationId);

  const falsifiedCount = auditResp.data.findings.filter((f) => f.verdict === "falsified").length;
  const survivingAuditFindings = auditResp.data.findings.filter((f) => f.verdict !== "falsified");

  // --------------------------------------------------------------------------
  // Stage 4: Classroom Playbook & Legacy L2 Co-Synthesis (LLM Call 2)
  // --------------------------------------------------------------------------
  if (operationId) {
    logProgress(
      operationId,
      "model",
      routeKey,
      `深度诊断 V3 · 阶段 2/2：正在合成课堂讲评作战图与分层变式微练（${model}）`,
      {
        templateId: template.id,
        survivingFindings: survivingAuditFindings.length,
        falsifiedCount
      }
    );
  }

  const stage4Payload = {
    学科与题型: stage3Payload.学科与题型,
    原题题干: stage3Payload.原题题干,
    参考解答要点: stage3Payload.参考解答要点,
    全班统计摘要: stage3Payload.全班确定性统计,
    各小问统计与错答簇: l1.subquestions.map((sq) => ({
      subquestionId: sq.subquestionId,
      标题: formatReadableSubqLabel(sq.title, sq.subquestionId),
      满分: sq.maxScore,
      有效参评人数: sq.evaluatedSampleCount,
      得分率: sq.scoreRate,
      参考答案: sq.referenceAnswers,
      高频错答簇: sq.topWrongClusters.slice(0, 4).map((c, i) => ({
        clusterRank: i + 1,
        错答: c.displayExpression,
        人数: c.count
      })),
      高频过程错式: sq.wrongProcessClusters.slice(0, 3).map((wp, i) => ({
        processRank: i + 1,
        步骤: wp.pointTitle,
        错式: wp.quoteLatex,
        人数: wp.count
      }))
    })),
    已通过反例审计的核心发现: survivingAuditFindings,
    已识别隐性分层子群: auditResp.data.hiddenSubgroups,
    候选零自配对并排对比组: candidatePairs.map((cp) => ({
      pairId: cp.pairId,
      contrastKind: cp.contrastKind,
      subquestionId: cp.subquestionId,
      当前标题: cp.title,
      样本A: { 编号: cp.anonymousCodeA, 角色: cp.roleA, 总分: cp.scoreA, 本问得分: cp.subquestionScoreA, 原式: cp.quoteA },
      样本B: { 编号: cp.anonymousCodeB, 角色: cp.roleB, 总分: cp.scoreB, 本问得分: cp.subquestionScoreB, 原式: cp.quoteB }
    })),
    诚实弃权与数据边界: auditResp.data.abstentionsAndLimitations
  };

  const playbookPrompt = [
    `请基于下方已通过主动反例审计的【${subjectName}】诊断结论，一次性交付高可执行课堂讲评作战图与兼容旧版教案结构 JSON。`,
    "【硬性要求】：",
    `1. subquestionInsights 必须完整覆盖全部 ${l1.subquestions.length} 个小问（subquestionId: ${l1.subquestions.map((s) => s.subquestionId).join(", ")}），questionEssenceAndOptionMap 直接切入原题条件，严禁以“选择题。”“非选择题。”开头。`,
    "2. openingEntryPoint 直击前 5 分钟讲评最关键的矛盾或失分主战场；lectureSteps 写出具体口头追问与无跳步板书动作。",
    "3. contrastPairPolishes 仅对输入中已有的 pairId 润色标题、分叉要点与课堂追问，严禁编造新的 pairId。",
    enableFormulaChecks
      ? "4. stratifiedInterventions 必须覆盖全部高失分主问（包括实验选择漏选群体与定量计算群体），targetGroupLabel 必须直接以具体错因机制命名（如「实验原理条件漏选组」「Δy=gT²时间间隔纠偏组」），严禁使用「基础保底组/关键突破组/拔尖清雷组」等泛化分数档外壳！每组设计与 variantExercises 均须给换参真变式微练，所有数值条件必须经物理/数学公式与守恒律严格自洽验算，并给出明确课堂验收判据 expectedCheck 与教师解析 referenceSolution。"
      : "4. stratifiedInterventions 必须覆盖全部高失分主问，targetGroupLabel 直接以具体错因机制命名（严禁用泛化分数档外壳），设计紧扣核心概念辨析与采分要点的真变式微练，并给出明确验收判据 expectedCheck 与教师解析 referenceSolution。",
    "5. 严禁输出任何英文内部字段名、枚举键、UUID、8位哈希或“加强练习/注意审题/粗心大意”等空泛套话；commonWeaknesses 的 competencyKey 必须按物理能力含义精确匹配（如受力/碰撞/能量/几何选 geometry_and_coupling，单位量纲选 unit_scale_and_dimension，有效数字估读选 instrument_sigfigs_and_reading，图像斜率面积选 graph_physics_translation，符号方向极性选 sign_direction_and_polarity，实验条件多选选 experiment_condition_judgment，纯符号化简/代数计算/核反应选 symbolic_algebra_and_extrema，空白时间选 exam_pacing_and_blank，切勿统统填 non_origin_kinematics）。",
    JSON.stringify(stage4Payload)
  ].join("\n\n");

  const playbookResp = await callStructuredWithTextFallback(effectiveConfig, {
    model,
    routeKey,
    system: COHORT_LEARNING_ANALYTICS_DEEP_PLAYBOOK_SYSTEM,
    prompt: playbookPrompt,
    schemaName: "deep_diagnosis_v3_playbook",
    schema: playbookOutputJsonSchema,
    validate: (raw) => playbookOutputSchema.parse(raw),
    reasoningEffort,
    operationId
  });

  if (operationId) throwIfOperationCancelled(operationId);

  // Merge polished copy onto deterministic zero-self-pairing contrast pairs
  const polishByPairId = new Map(playbookResp.data.contrastPairPolishes.map((p) => [p.pairId, p]));
  const mergedContrastPairs: DeepDiagnosisContrastPair[] = candidatePairs.map((cp) => {
    const polish = polishByPairId.get(cp.pairId);
    if (!polish) return cp;
    return {
      ...cp,
      title: polish.title || cp.title,
      divergenceSummary: polish.divergenceSummary || cp.divergenceSummary,
      teachingPrompt: polish.teachingPrompt || cp.teachingPrompt,
      ...(polish.counterexampleHint ? { counterexampleHint: polish.counterexampleHint } : {})
    };
  });

  // Build deterministic subgroup lookup so short-alias hiddenSubgroups hydrate FULL verified recordIds!
  const deterministicSubgroupByKey = new Map<string, { recordIds: string[]; count: number }>();
  for (const g of sameScoreClusters) {
    for (const sg of g.subgroups) {
      deterministicSubgroupByKey.set(sg.subgroupKey, { recordIds: sg.recordIds, count: sg.count });
    }
  }

  // Build raw DeepCohortDiagnosisV3 before deterministic hydration gate (resolving S01..S48 aliases -> real UUIDs!)
  const rawVerifiedFindings: DeepDiagnosisVerifiedFinding[] = survivingAuditFindings.map((f) => {
    const resolvedAffected = resolveAliasList(f.affectedRecordIds);
    const resolvedAnchors = f.evidenceAnchors
      .map((a) => {
        const realId = resolveAliasOrId(a.recordId);
        if (!realId) return null;
        return {
          recordId: realId,
          anonymousCode: "",
          subquestionId: a.subquestionId,
          ...(a.pointId ? { pointId: a.pointId } : {}),
          quote: a.quote,
          studentTotalScore: 0,
          totalMaxScore: l1.totalScore,
          subquestionScore: 0,
          subquestionMaxScore: 0,
          role: a.role,
          ...(a.note ? { note: a.note } : {})
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    // Also include supporting anchor IDs in affectedRecordIds so D1 traceability is 100% consistent
    const combinedAffected = [
      ...new Set([
        ...resolvedAffected,
        ...resolvedAnchors.filter((a) => a.role === "supporting" || a.role === "contrast_negative").map((a) => a.recordId)
      ])
    ];

    return {
      findingId: f.findingId,
      title: f.title,
      verdict: f.verdict === "falsified" ? "insufficient_evidence" : f.verdict,
      scope: f.scope,
      confidence: f.confidence,
      category: f.category,
      blindspotType: f.blindspotType,
      ...(f.domainSkillTag ? { domainSkillTag: f.domainSkillTag } : {}),
      subquestionIds: f.subquestionIds,
      scorePointIds: f.scorePointIds,
      reportedAffectedCount: f.reportedAffectedCount,
      denominatorCount: l1.sampleCount,
      denominatorLabel: `全批有效答卷（${l1.sampleCount} 份）`,
      affectedRecordIds: combinedAffected,
      claim: f.claim,
      mechanismAnalysis: f.mechanismAnalysis,
      ...(f.surfaceVsDeepDistinction ? { surfaceVsDeepDistinction: f.surfaceVsDeepDistinction } : {}),
      evidenceAnchors: resolvedAnchors,
      counterexamplesOrLimits: f.counterexamplesOrLimits
    };
  });

  // Ensure deterministic same-score splits are hydrated to full real recordIds
  const rawHiddenSubgroups: DeepDiagnosisHiddenSubgroup[] = auditResp.data.hiddenSubgroups.map((sg) => {
    const detMatch = deterministicSubgroupByKey.get(sg.subgroupId);
    const resolvedIds = resolveAliasList(sg.recordIds);
    const finalIds = detMatch ? detMatch.recordIds : resolvedIds;
    return {
      subgroupId: sg.subgroupId,
      label: sg.label,
      subgroupKind: sg.subgroupKind,
      scoreRangeDescription: sg.scoreRangeDescription,
      recordIds: finalIds,
      reportedCount: finalIds.length,
      distinguishingMechanism: sg.distinguishingMechanism,
      ...(sg.contrastsWithSubgroupId ? { contrastsWithSubgroupId: sg.contrastsWithSubgroupId } : {}),
      ...(sg.stratifiedStrategy ? { stratifiedStrategy: sg.stratifiedStrategy } : {})
    };
  });
  if (rawHiddenSubgroups.length === 0 && sameScoreClusters.length > 0) {
    for (const grp of sameScoreClusters.slice(0, 1)) {
      const [sgA, sgB] = grp.subgroups;
      if (sgA && sgB) {
        rawHiddenSubgroups.push(
          {
            subgroupId: "SG-SAME-A",
            label: `${grp.scoreBandLabel}路径甲：${sgA.label}`,
            subgroupKind: "same_score_divergence",
            scoreRangeDescription: grp.scoreBandLabel,
            recordIds: sgA.recordIds,
            reportedCount: sgA.count,
            distinguishingMechanism: `同得 ${grp.scoreBandLabel}，但得分结构为 ${sgA.vectorSignature}，与路径乙互补分叉。`,
            contrastsWithSubgroupId: "SG-SAME-B"
          },
          {
            subgroupId: "SG-SAME-B",
            label: `${grp.scoreBandLabel}路径乙：${sgB.label}`,
            subgroupKind: "same_score_divergence",
            scoreRangeDescription: grp.scoreBandLabel,
            recordIds: sgB.recordIds,
            reportedCount: sgB.count,
            distinguishingMechanism: `同得 ${grp.scoreBandLabel}，但得分结构为 ${sgB.vectorSignature}，与路径甲互补分叉。`,
            contrastsWithSubgroupId: "SG-SAME-A"
          }
        );
      }
    }
  }

  const pairRecordIdsByPairId = new Map(mergedContrastPairs.map((p) => [p.pairId, [p.recordIdA, p.recordIdB]]));

  const rawDeepDiagnosis: DeepCohortDiagnosisV3 = {
    version: 3,
    subjectId: rubricProfile.subject,
    gradingParadigm: rubricProfile.gradingParadigm,
    sampleScopeAssessment: {
      sampleCount: l1.sampleCount,
      reliabilityLevel: "robust",
      generalizationPolicy: auditResp.data.generalizationPolicy
    },
    openingEntryPoint: playbookResp.data.openingEntryPoint,
    verifiedFindings: rawVerifiedFindings,
    hiddenSubgroups: rawHiddenSubgroups,
    contrastPairs: mergedContrastPairs,
    lectureSteps: playbookResp.data.lectureSteps.map((st, idx) => ({
      order: idx + 1,
      title: st.title,
      minutes: st.minutes,
      priority: st.priority,
      targetFindingIds: st.targetFindingIds,
      contrastPairIds: st.contrastPairIds,
      contrastExampleRecordIds: st.contrastPairIds.flatMap((pid) => pairRecordIdsByPairId.get(pid) ?? []),
      classroomQuestion: st.classroomQuestion,
      boardAction: st.boardAction
    })),
    stratifiedInterventions: playbookResp.data.stratifiedInterventions.map((inv) => ({
      tierKind: inv.tierKind,
      targetGroupLabel: inv.targetGroupLabel,
      targetMechanism: inv.targetMechanism,
      targetRecordIds: resolveAliasList(inv.targetRecordIds),
      interventionGoal: inv.interventionGoal,
      variantTaskPrompt: inv.variantTaskPrompt,
      expectedCheck: inv.expectedCheck,
      ...(inv.referenceSolution ? { referenceSolution: inv.referenceSolution } : {})
    })),
    abstentionsAndLimitations: auditResp.data.abstentionsAndLimitations.map((abs) => ({
      ...abs,
      affectedRecordIds: resolveAliasList(abs.affectedRecordIds)
    })),
    engineMeta: {
      architectureId: "equigrade-deep-diagnosis-v3",
      stagesRun: [
        "stage1_deterministic_prober",
        "stage2_contrastive_pairer",
        "stage3_hypothesis_active_falsifier",
        "stage4_playbook_evidence_gate"
      ],
      falsifiedCount
    }
  };

  // --------------------------------------------------------------------------
  // Stage 4 Deterministic Evidence Hydration & Anti-Hallucination Gate
  // --------------------------------------------------------------------------
  const { deepDiagnosis } = runDeepDiagnosisEvidenceGate({
    template,
    l1,
    profiles,
    dependencies,
    rawDeepDiagnosis,
    fallbackContrastPairs: candidatePairs,
    falsifiedCount
  });

  // Ensure legacy subquestionInsights covers every single rubric subquestion
  const insightBySq = new Map(playbookResp.data.subquestionInsights.map((sq) => [sq.subquestionId, sq]));
  const completeSubqInsights: CohortAnalyticsL2Briefing["subquestionInsights"] = l1.subquestions.map((sq) => {
    const found = insightBySq.get(sq.subquestionId);
    if (found) {
      return {
        subquestionId: sq.subquestionId,
        questionEssenceAndOptionMap: found.questionEssenceAndOptionMap,
        ...(found.stepBottleneckGuidance ? { stepBottleneckGuidance: found.stepBottleneckGuidance } : {}),
        ...(found.boardContrastLatex ? { boardContrastLatex: found.boardContrastLatex } : {}),
        clusterReviews: found.clusterReviews,
        processReviews: found.processReviews
      };
    }
    const label = formatReadableSubqLabel(sq.title, sq.subquestionId);
    return {
      subquestionId: sq.subquestionId,
      questionEssenceAndOptionMap: `${label}满分 ${sq.maxScore} 分，参评 ${sq.evaluatedSampleCount} 份，均分 ${sq.meanScore} 分（得分率 ${(sq.scoreRate * 100).toFixed(1)}%）。`,
      clusterReviews: [],
      processReviews: []
    };
  });

  const legacyLectureScript: CohortAnalyticsL2Briefing["lectureScript"] = deepDiagnosis.lectureSteps.map((st, idx) => ({
    stepOrder: idx + 1,
    segmentTitle: st.title,
    suggestedMinutes: st.minutes,
    priority: st.priority,
    dataEvidence: st.classroomQuestion,
    boardAction: st.boardAction
  }));

  const legacyCommonWeaknesses: CohortAnalyticsL2Briefing["commonWeaknesses"] = playbookResp.data.commonWeaknesses.map((w) => ({
    ...w,
    competencyLabel: PHYSICS_COMPETENCY_LABELS[w.competencyKey]
  }));

  // Aggregate token usage from recent calls on this operationId if present
  let usage: CohortAnalyticsL2Briefing["usage"];
  if (operationId) {
    const calls = getOperationModelCalls(operationId).slice(-2);
    const promptTokens = calls.reduce((s, c) => s + (c.details.usage?.promptTokens ?? 0), 0);
    const completionTokens = calls.reduce((s, c) => s + (c.details.usage?.completionTokens ?? 0), 0);
    const reasoningTokens = calls.reduce((s, c) => s + (c.details.usage?.reasoningTokens ?? 0), 0);
    if (promptTokens > 0 || completionTokens > 0) {
      usage = {
        promptTokens,
        completionTokens,
        ...(reasoningTokens > 0 ? { reasoningTokens } : {})
      };
    }
  }

  return {
    deepDiagnosis,
    legacyData: {
      executiveSummary: playbookResp.data.executiveSummary,
      commonWeaknesses: legacyCommonWeaknesses,
      subquestionInsights: completeSubqInsights,
      lectureScript: legacyLectureScript,
      variantExercises: playbookResp.data.variantExercises
    },
    durationMs: Math.round(performance.now() - startedAt),
    llmCallCount: 2,
    usage
  };
}

// ============================================================================
// Eval Contract Adapter (Export production V3 result as DiagnosticEvalSubmission)
// ============================================================================

export function buildEvalSubmissionFromV3(params: {
  sliceId: string;
  runId: string;
  modelName: string;
  l1: CohortAnalyticsL1Report;
  l2: CohortAnalyticsL2Briefing;
  durationMs?: number;
  llmCallCount?: number;
}) {
  const { sliceId, runId, modelName, l1, l2, durationMs, llmCallCount = 2 } = params;
  const dd = l2.deepDiagnosis;
  const subquestionScoreRates: Record<string, number> = {};
  for (const sq of l1.subquestions) {
    subquestionScoreRates[sq.subquestionId] = sq.scoreRate;
  }

  return {
    contractVersion: "1.0.0" as const,
    metadata: {
      systemId: "equigrade-prod-v3",
      architectureName: "EquiGrade Deep Diagnosis V3 (Tri-Core Production Fusion)",
      runId,
      templateId: l1.templateId,
      datasetSliceId: sliceId,
      modelName,
      generatedAt: l2.generatedAt,
      durationMs: durationMs ?? l2.durationMs,
      llmCallCount,
      promptTokens: l2.usage?.promptTokens,
      completionTokens: l2.usage?.completionTokens,
      reasoningTokens: l2.usage?.reasoningTokens
    },
    sampleScopeAssessment: dd
      ? {
          sampleCount: dd.sampleScopeAssessment.sampleCount,
          reliabilityLevel: dd.sampleScopeAssessment.reliabilityLevel,
          generalizationPolicy: dd.sampleScopeAssessment.generalizationPolicy
        }
      : {
          sampleCount: l1.sampleCount,
          reliabilityLevel: l1.sampleCount < 15 ? ("low_sample_exploratory" as const) : ("robust" as const),
          generalizationPolicy: `基于 ${l1.sampleCount} 份有效答卷的统计分析。`
        },
    cohortMetricsClaimed: {
      sampleCount: l1.sampleCount,
      meanScore: l1.meanScore,
      totalMaxScore: l1.totalScore,
      fullScoreCount: l1.fullScoreCount,
      zeroScoreCount: l1.zeroScoreCount,
      subquestionScoreRates
    },
    executiveSummary: l2.executiveSummary,
    findings: (dd?.verifiedFindings ?? []).map((f) => ({
      findingId: f.findingId,
      title: f.title,
      scope: f.scope,
      confidence: f.confidence,
      category: f.category,
      blindspotType: f.blindspotType,
      subquestionIds: f.subquestionIds,
      scorePointIds: f.scorePointIds,
      reportedAffectedCount: f.reportedAffectedCount,
      denominatorCount: f.denominatorCount,
      denominatorLabel: f.denominatorLabel,
      affectedRecordIds: f.affectedRecordIds,
      claim: f.claim,
      mechanismAnalysis: f.mechanismAnalysis,
      ...(f.surfaceVsDeepDistinction ? { surfaceVsDeepDistinction: f.surfaceVsDeepDistinction } : {}),
      evidenceAnchors: f.evidenceAnchors.map((a) => ({
        recordId: a.recordId,
        anonymousCode: a.anonymousCode,
        subquestionId: a.subquestionId,
        ...(a.pointId ? { pointId: a.pointId } : {}),
        quote: a.quote,
        studentTotalScore: a.studentTotalScore,
        subquestionScore: a.subquestionScore,
        role: a.role,
        ...(a.note ? { note: a.note } : {})
      })),
      counterexamplesOrLimits: f.counterexamplesOrLimits
    })),
    hiddenSubgroups: (dd?.hiddenSubgroups ?? []).map((sg) => ({
      subgroupId: sg.subgroupId,
      label: sg.label,
      scoreRangeDescription: sg.scoreRangeDescription,
      recordIds: sg.recordIds,
      reportedCount: sg.reportedCount,
      distinguishingMechanism: sg.distinguishingMechanism,
      ...(sg.contrastsWithSubgroupId ? { contrastsWithSubgroupId: sg.contrastsWithSubgroupId } : {})
    })),
    classroomPlaybook: {
      openingEntryPoint: dd?.openingEntryPoint || l2.executiveSummary,
      lectureSteps: (dd?.lectureSteps ?? []).map((st) => ({
        order: st.order,
        title: st.title,
        minutes: st.minutes,
        priority: st.priority,
        targetFindingIds: st.targetFindingIds,
        contrastExampleRecordIds: st.contrastExampleRecordIds,
        classroomQuestion: st.classroomQuestion,
        boardAction: st.boardAction
      })),
      anonymizedContrastPairs: (dd?.contrastPairs ?? []).map((cp) => ({
        title: cp.title,
        subquestionId: cp.subquestionId,
        recordIdA: cp.recordIdA,
        roleA: cp.roleA,
        quoteA: cp.quoteA,
        recordIdB: cp.recordIdB,
        roleB: cp.roleB,
        quoteB: cp.quoteB,
        teachingPrompt: cp.teachingPrompt
      })),
      stratifiedInterventions: (dd?.stratifiedInterventions ?? []).map((inv) => ({
        targetGroupLabel: inv.targetGroupLabel,
        targetMechanism: inv.targetMechanism,
        targetRecordIds: inv.targetRecordIds,
        interventionGoal: inv.interventionGoal,
        variantTaskPrompt: inv.variantTaskPrompt,
        expectedCheck: inv.expectedCheck
      }))
    },
    abstentionsAndLimitations: (dd?.abstentionsAndLimitations ?? []).map((abs) => ({
      topic: abs.topic,
      reason: abs.reason,
      affectedRecordIds: abs.affectedRecordIds,
      sampleSizeWarning: abs.sampleSizeWarning
    }))
  };
}
