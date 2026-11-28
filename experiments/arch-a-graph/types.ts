import type { QuestionType, SubjectId } from "../../shared/types.js";

/**
 * Arch-A: Graph-Anchored Cognitive Diagnostic Engine
 * Core domain types across all 4 pipeline stages + ablation controls.
 */

export const ERROR_FAMILY_KEYS = [
  "surface_execution",
  "deep_cognitive",
  "non_error_or_abstain"
] as const;
export type ErrorFamily = typeof ERROR_FAMILY_KEYS[number];

export const COGNITIVE_MECHANISM_KEYS = [
  // Surface execution slips (4)
  "calc_algebra_slip",
  "transcription_copy_slip",
  "unit_sign_sigfig_omission",
  "stem_condition_oversight",
  // Deep cognitive & modeling deficits (6)
  "core_concept_confusion",
  "physical_law_misselection",
  "boundary_critical_omission",
  "multi_process_breakdown",
  "math_tool_prerequisite_gap",
  "inefficient_strategy_path",
  // Epistemic abstention & non-error states (3)
  "insufficient_evidence",
  "blank_no_attempt",
  "correct_mastered"
] as const;
export type CognitiveMechanism = typeof COGNITIVE_MECHANISM_KEYS[number];

export interface MechanismMetadata {
  key: CognitiveMechanism;
  family: ErrorFamily;
  labelZh: string;
  shortDescZh: string;
  /** Correctability factor in 0..1 for low-scorer high-leverage score calculation */
  correctabilityFactor: number;
}

export const MECHANISM_METADATA: Record<CognitiveMechanism, MechanismMetadata> = {
  calc_algebra_slip: {
    key: "calc_algebra_slip",
    family: "surface_execution",
    labelZh: "代数化简与数值计算失误",
    shortDescZh: "核心物理方程与建模思路成立，但在联立消元、代入求值或代数变形中算错",
    correctabilityFactor: 0.85
  },
  transcription_copy_slip: {
    key: "transcription_copy_slip",
    family: "surface_execution",
    labelZh: "抄录与符号笔误",
    shortDescZh: "上下行抄写系数、下标、数字或题干给定符号时发生局部笔误",
    correctabilityFactor: 0.90
  },
  unit_sign_sigfig_omission: {
    key: "unit_sign_sigfig_omission",
    family: "surface_execution",
    labelZh: "单位制、正负号或有效数字失范",
    shortDescZh: "数值/原理接近正确，但正负号方向判反、漏换算数量级、漏单位或有效数字/估读尾零违规",
    correctabilityFactor: 0.92
  },
  stem_condition_oversight: {
    key: "stem_condition_oversight",
    family: "surface_execution",
    labelZh: "审题漏读显性条件",
    shortDescZh: "遗漏题干明确给定的物理条件、数值限定或所求物理量口径（如求分力却答合力）",
    correctabilityFactor: 0.82
  },
  core_concept_confusion: {
    key: "core_concept_confusion",
    family: "deep_cognitive",
    labelZh: "核心概念与物理量混淆",
    shortDescZh: "混淆相近物理概念或物理量定义（如总长当伸长量、位移与路程、瞬时与平均、斜率含义误读）",
    correctabilityFactor: 0.65
  },
  physical_law_misselection: {
    key: "physical_law_misselection",
    family: "deep_cognitive",
    labelZh: "学科规律误选或受力/方程漏项",
    shortDescZh: "在当前物理情境下误用不适用定律，或核心动力学/能量/电路方程漏写关键项或对象错位",
    correctabilityFactor: 0.58
  },
  boundary_critical_omission: {
    key: "boundary_critical_omission",
    family: "deep_cognitive",
    labelZh: "建模边界、临界或可行性条件遗漏",
    shortDescZh: "未检验分段条件、临界状态、约束边界或极端几何条件，盲套二级结论导致漏解/错解",
    correctabilityFactor: 0.52
  },
  multi_process_breakdown: {
    key: "multi_process_breakdown",
    family: "deep_cognitive",
    labelZh: "多过程拆解与状态衔接断裂",
    shortDescZh: "能写出局部单段基础式，但无法建立跨阶段速度/位移/时间衔接方程，中途卡死停笔",
    correctabilityFactor: 0.55
  },
  math_tool_prerequisite_gap: {
    key: "math_tool_prerequisite_gap",
    family: "deep_cognitive",
    labelZh: "前置数学、图像或几何工具断层",
    shortDescZh: "物理思路基本明确，但卡在函数图像斜率截距转化、空间几何约束、三角关系或极值数学工具",
    correctabilityFactor: 0.50
  },
  inefficient_strategy_path: {
    key: "inefficient_strategy_path",
    family: "deep_cognitive",
    labelZh: "策略路径低效导致中途失控",
    shortDescZh: "未选用整体法、守恒法或图像面积法等简捷路径，陷入繁琐分段联立导致计算崩盘",
    correctabilityFactor: 0.62
  },
  insufficient_evidence: {
    key: "insufficient_evidence",
    family: "non_error_or_abstain",
    labelZh: "卷面证据不足（拒绝脑补）",
    shortDescZh: "因字迹模糊、OCR 瑕疵、涂改不清或仅有孤立错值无过程，现有卷面证据不足以唯一判定认知根因",
    correctabilityFactor: 0.0
  },
  blank_no_attempt: {
    key: "blank_no_attempt",
    family: "non_error_or_abstain",
    labelZh: "空白未动笔",
    shortDescZh: "该小问完全空白，无任何有效手写笔迹",
    correctabilityFactor: 0.45
  },
  correct_mastered: {
    key: "correct_mastered",
    family: "non_error_or_abstain",
    labelZh: "正确掌握",
    shortDescZh: "该小问或步骤已完整做对并获满分",
    correctabilityFactor: 0.0
  }
};

export type EvidenceSufficiency =
  | "rich_process"
  | "final_answer_only"
  | "noisy_or_uncertain"
  | "blank";

export interface NormalizedTranscriptLine {
  lineId: string;
  originalId: string;
  subquestionId?: string;
  text: string;
  layer: "active" | "struck_out" | "overwritten" | "uncertain";
  confidence?: number;
}

export interface NormalizedStepEvidence {
  pointId: string;
  pointTitle: string;
  pointType: "formula" | "substitution" | "result" | "text";
  maxScore: number;
  awardedScore: number;
  mastered: boolean;
  status: string;
  evidenceQuote: string;
  reason: string;
  confidence: number;
  decisionSource: string;
  expected: string;
}

export interface NormalizedSubquestionRecord {
  subquestionId: string;
  subquestionTitle: string;
  score: number;
  maxScore: number;
  lostPoints: number;
  scoreRate: number;
  finalAnswerStatus: "correct" | "incorrect" | "missing" | "uncertain";
  answerPresence: string;
  studentFinalAnswer: string;
  referenceAnswers: string[];
  finalAnswerReason: string;
  finalAnswerConfidence: number;
  isPureBlank: boolean;
  hasStruckOutAlteration: boolean;
  visualClarity: string;
  riskFlags: string[];
  conflictTriggers: string[];
  evidenceSufficiency: EvidenceSufficiency;
  transcriptLines: NormalizedTranscriptLine[];
  steps: NormalizedStepEvidence[];
  /** Detected solution strategy tag across both full-score and partial/wrong scripts */
  detectedStrategyKey: string;
  detectedStrategyLabel: string;
  /** Compact combined text of student's authentic work for exact substring grounding verification */
  authenticWorkCorpus: string;
}

export interface NormalizedStudentScript {
  recordId: string;
  resultId: string;
  studentCode: string;
  createdAt: string;
  totalScore: number;
  maxScore: number;
  scoreRate: number;
  hasManualOverride: boolean;
  requiresHumanReview: boolean;
  reviewReasons: string[];
  gradingPipeline: string;
  teacherOverallComment: string;
  subquestions: NormalizedSubquestionRecord[];
  /** Ordered vector of normalized subquestion scores (0..1) aligned to rubric.subquestions */
  subqScoreVector: number[];
  /** Ordered vector of normalized rubric-step scores (0..1) aligned to flattened rubric steps */
  stepScoreVector: number[];
  /** Ordered boolean mastery vector aligned to flattened rubric steps */
  stepMasteryVector: boolean[];
  /** Step keys aligned with stepScoreVector ("subqId::pointId") */
  stepKeys: string[];
}

export interface NormalizedRubricStepMeta {
  stepKey: string;
  subquestionId: string;
  subquestionTitle: string;
  pointId: string;
  pointTitle: string;
  pointType: "formula" | "substitution" | "result" | "text";
  maxScore: number;
  expected: string;
  orderIndex: number;
}

export interface NormalizedCohortDataset {
  templateId: string;
  templateTitle: string;
  questionType: QuestionType;
  subject: SubjectId;
  totalScore: number;
  questionText: string;
  referenceText: string;
  rubricVersion: number;
  sampleCount: number;
  supersededCount: number;
  failedCount: number;
  rubricSubquestions: Array<{
    id: string;
    title: string;
    maxScore: number;
    referenceAnswers: string[];
  }>;
  rubricSteps: NormalizedRubricStepMeta[];
  scripts: NormalizedStudentScript[];
  dataQualitySummary: {
    richProcessCount: number;
    finalAnswerOnlyCount: number;
    noisyOrUncertainCount: number;
    blankSubqCount: number;
    totalSubqInstances: number;
    pendingReviewScripts: number;
    alteredToWrongSubqCount: number;
  };
}

// ============================================================================
// Stage 2: Micro-Attribution Coder
// ============================================================================

export interface MicroAttributionRecord {
  attributionId: string;
  recordId: string;
  studentCode: string;
  subquestionId: string;
  stepId: string;
  stepTitle: string;
  family: ErrorFamily;
  mechanism: CognitiveMechanism;
  mechanismLabelZh: string;
  /** Verbatim or grounded excerpt from the student's actual script/decision */
  evidenceQuote: string;
  /** Whether evidenceQuote was deterministically verified against authenticWorkCorpus */
  quoteGrounded: boolean;
  /** Concise mechanism diagnosis strictly bound to observed evidence (<= 80 chars) */
  microDiagnosis: string;
  /** What observable counter-evidence would falsify this attribution */
  falsifiableCheck: string;
  /** Explicit cross-question carry-over evidence if and only if observed on script */
  explicitPropagationFromSubqId?: string;
  explicitPropagationEvidence?: string;
  confidence: number;
  source: "deterministic_fastpath" | "llm_micro_coder" | "ablation_coarse_fallback" | "downgraded_ungrounded";
  pointsLost: number;
}

export interface Stage2Output {
  attributions: MicroAttributionRecord[];
  stats: {
    totalLossCases: number;
    deterministicFastpathCount: number;
    llmCodedCount: number;
    llmCacheHits: number;
    llmCallsMade: number;
    downgradedUngroundedCount: number;
    insufficientEvidenceCount: number;
    surfaceExecutionCount: number;
    deepCognitiveCount: number;
    blankCount: number;
    durationMs: number;
    modelUsed: string;
  };
}

// ============================================================================
// Stage 3: Deterministic Cognitive Graph & Anomaly Mining
// ============================================================================

export type SampleScopeTier = "micro_case_study" | "small_cohort" | "standard_cohort";

export interface CohortEpistemicProfile {
  sampleCount: number;
  scopeTier: SampleScopeTier;
  allowPopulationGeneralization: boolean;
  mandatoryScopeDisclaimer: string;
  meanScore: number;
  medianScore: number;
  stdDev: number;
  minScore: number;
  maxScore: number;
  difficultyIndex: number;
  fullScoreCount: number;
  fullScoreRate: number;
  zeroScoreCount: number;
  pureBlankSheetCount: number;
  noisySubqRate: number;
  insufficientEvidenceRate: number;
  surfaceLossCount: number;
  deepLossCount: number;
  blankLossCount: number;
  abstainLossCount: number;
  surfaceLossPoints: number;
  deepLossPoints: number;
  blankLossPoints: number;
}

export interface MechanismClusterNode {
  clusterId: string;
  subquestionId: string;
  subquestionTitle: string;
  stepId: string;
  stepTitle: string;
  family: ErrorFamily;
  mechanism: CognitiveMechanism;
  mechanismLabelZh: string;
  count: number;
  denominator: number;
  rate: number;
  totalPointsLost: number;
  shareOfTotalLostPoints: number;
  meanConfidence: number;
  affectedRecordIds: string[];
  affectedStudentCodes: string[];
  representativeExamples: Array<{
    recordId: string;
    studentCode: string;
    totalScore: number;
    subquestionScore: number;
    evidenceQuote: string;
    microDiagnosis: string;
    falsifiableCheck: string;
    confidence: number;
  }>;
}

export interface SameScoreDivergentGroup {
  groupId: string;
  scoreBandLabel: string;
  minScore: number;
  maxScore: number;
  totalStudentsInBand: number;
  vectorDivergenceScore: number;
  mechanismJaccardDistance: number;
  subgroups: Array<{
    subgroupLabel: string;
    studentCount: number;
    recordIds: string[];
    studentCodes: string[];
    subqScoreProfile: string;
    dominantFailedSteps: string[];
    dominantMechanisms: Array<{ mechanism: CognitiveMechanism; labelZh: string; count: number }>;
    sampleAnchor: {
      recordId: string;
      studentCode: string;
      totalScore: number;
      subqBreakdown: string;
      evidenceQuote: string;
    };
  }>;
  pedagogicalImplication: string;
}

export type CoFailureRelationType =
  | "explicit_propagation"
  | "prerequisite_dependency"
  | "co_occurrence_only"
  | "spurious_high_base_rate"
  | "insufficient_sample_for_inference";

export interface CoFailureEdge {
  edgeId: string;
  nodeAType: "subquestion" | "step";
  nodeAId: string;
  nodeALabel: string;
  nodeBType: "subquestion" | "step";
  nodeBId: string;
  nodeBLabel: string;
  nTotal: number;
  /** Both A and B failed */
  nBothFail: number;
  /** A failed, B passed */
  nAFailBPass: number;
  /** A passed, B failed */
  nAPassBFail: number;
  /** Both passed */
  nBothPass: number;
  pFailA: number;
  pFailB: number;
  pFailBGivenFailA: number;
  pFailBGivenPassA: number;
  pFailAGivenFailB: number;
  lift: number;
  phiCoefficient: number;
  directionalAsymmetry: number;
  fisherPValue: number;
  explicitPropagationCount: number;
  explicitPropagationRecordIds: string[];
  relationType: CoFailureRelationType;
  cautionNote: string;
  affectedBothRecordIds: string[];
  affectedBothStudentCodes: string[];
}

export interface CeilingBottleneckItem {
  bottleneckId: string;
  highScorerDefinition: string;
  highScorerCount: number;
  subquestionId: string;
  subquestionTitle: string;
  stepId: string;
  stepTitle: string;
  dominantFamily: ErrorFamily;
  dominantMechanism: CognitiveMechanism;
  dominantMechanismLabelZh: string;
  highScorerAffectedCount: number;
  highScorerAffectedRate: number;
  pointsLostAmongHighScorers: number;
  affectedRecordIds: string[];
  affectedStudentCodes: string[];
  representativeQuotes: Array<{ recordId: string; studentCode: string; quote: string; diagnosis: string }>;
}

export interface HighLeverageTargetItem {
  targetId: string;
  lowScorerDefinition: string;
  lowScorerCount: number;
  subquestionId: string;
  subquestionTitle: string;
  stepId: string;
  stepTitle: string;
  stepMaxScore: number;
  lowScorerMasteryRate: number;
  overallMasteryRate: number;
  midTierMasteryRate: number;
  dominantMechanism: CognitiveMechanism;
  dominantMechanismLabelZh: string;
  correctabilityFactor: number;
  leverageIndex: number;
  potentialMeanGainIfFixed: number;
  affectedRecordIds: string[];
  affectedStudentCodes: string[];
  representativeQuotes: Array<{ recordId: string; studentCode: string; quote: string }>;
}

export interface StrategyDivergenceItem {
  subquestionId: string;
  subquestionTitle: string;
  paths: Array<{
    strategyKey: string;
    strategyLabel: string;
    studentCount: number;
    shareOfAttempted: number;
    fullScoreRate: number;
    meanScoreRate: number;
    dominantErrorMechanism?: string;
    representativeRecordIds: string[];
    representativeStudentCodes: string[];
  }>;
  divergenceSummary: string;
}

export interface SubquestionSummaryNode {
  subquestionId: string;
  title: string;
  maxScore: number;
  evaluatedCount: number;
  meanScore: number;
  scoreRate: number;
  fullCount: number;
  partialCount: number;
  zeroCount: number;
  blankCount: number;
  noisyOrUncertainCount: number;
  surfaceLossCount: number;
  deepLossCount: number;
  steps: Array<{
    pointId: string;
    pointTitle: string;
    pointType: string;
    maxScore: number;
    masteredCount: number;
    masteryRate: number;
    failedCount: number;
    omittedCount: number;
    unreadableCount: number;
  }>;
}

export interface Stage3CognitiveGraph {
  epistemicProfile: CohortEpistemicProfile;
  subquestionSummaries: SubquestionSummaryNode[];
  mechanismClusters: MechanismClusterNode[];
  sameScoreDivergences: SameScoreDivergentGroup[];
  coFailureEdges: CoFailureEdge[];
  spuriousCorrelationWarnings: CoFailureEdge[];
  ceilingBottlenecks: CeilingBottleneckItem[];
  highLeverageTargets: HighLeverageTargetItem[];
  strategyDivergences: StrategyDivergenceItem[];
  insufficientEvidenceCases: Array<{
    recordId: string;
    studentCode: string;
    subquestionId: string;
    reason: string;
    visualClarity: string;
    riskFlags: string[];
  }>;
}

// ============================================================================
// Stage 4: Evidence-Gated Synthesis & Deterministic Verification Gate
// ============================================================================

export interface GroundedFindingItem {
  findingId: string;
  category:
    | "surface_vs_deep_mechanism"
    | "same_score_different_cause"
    | "prerequisite_or_cofailure"
    | "high_scorer_ceiling"
    | "low_scorer_high_leverage"
    | "strategy_divergence"
    | "epistemic_abstention";
  title: string;
  subquestionIds: string[];
  errorFamily: ErrorFamily;
  mechanisms: CognitiveMechanism[];
  claimStatement: string;
  evidenceSupport: string;
  affectedCount: number;
  denominator: number;
  affectedRecordIds: string[];
  affectedStudentCodes: string[];
  confidence: number;
  causalClaimLevel: "verified_propagation" | "statistical_prerequisite" | "correlational_only" | "descriptive_only" | "case_observation";
  falsificationOrLimitation: string;
  evidenceAnchors: Array<{
    recordId: string;
    studentCode: string;
    subquestionId: string;
    quote: string;
    role: "primary_error" | "contrast_peer" | "exemplar" | "abstain_noisy";
    annotation: string;
  }>;
}

export interface TeachingPlaybook {
  firstFiveMinutesHook: {
    targetSubquestionId: string;
    openingQuestion: string;
    boardContrastEquationsLatex: string;
    contrastSampleCodes: string[];
    expectedStudentMisconceptionResponse: string;
    teacherPivotScript: string;
  };
  lectureSequence: Array<{
    stepOrder: number;
    minutes: number;
    title: string;
    priority: "critical" | "high" | "targeted";
    groundedDataAnchor: string;
    classroomAction: string;
    probingQuestion: string;
    samplePairCodes: string[];
  }>;
  mechanismStratifiedDrills: Array<{
    drillId: string;
    targetMechanism: CognitiveMechanism;
    targetMechanismLabelZh: string;
    targetCohortDescription: string;
    targetStudentCodes: string[];
    diagnosticContrastNote: string;
    variantProblemLatex: string;
    referenceSolutionLatex: string;
    verificationCheckpoints: string[];
  }>;
}

export interface GateViolation {
  code:
    | "UNKNOWN_RECORD_ID"
    | "UNKNOWN_STUDENT_CODE"
    | "COUNT_MISMATCH"
    | "UNGROUNDED_QUOTE"
    | "FLUFF_PHRASE"
    | "SMALL_SAMPLE_OVERINFERENCE"
    | "SPURIOUS_CAUSAL_OVERCLAIM"
    | "MISSING_ABSTENTION_NOTE"
    | "PERCENTAGE_MISMATCH";
  severity: "error" | "warning";
  location: string;
  detail: string;
  autoRepaired: boolean;
}

export interface VerificationGateAudit {
  gateEnabled: boolean;
  preGateViolationCount: number;
  postGateViolationCount: number;
  repairPassesRun: number;
  fluffHitsBefore: string[];
  fluffHitsAfter: string[];
  overInferenceHitsBefore: string[];
  overInferenceHitsAfter: string[];
  spuriousCausalHitsBefore: string[];
  spuriousCausalHitsAfter: string[];
  entityGroundingRate: number;
  quoteGroundingRate: number;
  numericGroundingRate: number;
  violations: GateViolation[];
}

export interface ArchADiagnosticReport {
  engineId: "arch-a-graph";
  engineVersion: string;
  runMode: string;
  ablationConfig: AblationConfig;
  generatedAt: string;
  templateId: string;
  templateTitle: string;
  questionType: QuestionType;
  subject: SubjectId;
  sampleCount: number;
  epistemicProfile: CohortEpistemicProfile;
  executiveSummary: string;
  surfaceVsDeepBreakdown: {
    summary: string;
    surfaceCount: number;
    deepCount: number;
    blankCount: number;
    insufficientEvidenceCount: number;
    surfaceShareOfAttributedLosses: number;
    deepShareOfAttributedLosses: number;
  };
  findings: GroundedFindingItem[];
  teachingPlaybook: TeachingPlaybook;
  epistemicLimitations: string[];
  verificationAudit: VerificationGateAudit;
  telemetry: {
    totalDurationMs: number;
    stage1DurationMs: number;
    stage2DurationMs: number;
    stage3DurationMs: number;
    stage4DurationMs: number;
    stage2LlmCalls: number;
    stage2CacheHits: number;
    stage4LlmCalls: number;
    modelsUsed: {
      microCoder: string;
      synthesizer: string;
    };
  };
  /** Compact trace of Stage 3 deterministic graph facts for independent red-team verification */
  deterministicGraphSummary: Stage3CognitiveGraph;
}

export interface AblationConfig {
  disableMicroCoder?: boolean;
  disableGraphMining?: boolean;
  disableVerificationGate?: boolean;
  /** Optional deterministic subset of recordIds (for ADV-1..4 or split-half CV) */
  recordIdsFilter?: string[];
  /** Custom label for run tracking */
  runLabel?: string;
}
