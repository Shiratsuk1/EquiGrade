import type {
  AnswerPresence,
  DecisionStatus,
  FinalAnswerStatus,
  QuestionType
} from "../../shared/types.js";

export type ContrastivePairType =
  | "same_score_divergent"
  | "near_perfect_ceiling"
  | "boundary_watershed"
  | "cross_item_transfer";

export const CONTRASTIVE_PAIR_TYPE_LABELS: Record<ContrastivePairType, string> = {
  same_score_divergent: "同分异因对",
  near_perfect_ceiling: "临门一脚对",
  boundary_watershed: "梯队分水岭对",
  cross_item_transfer: "跨题迁移对"
};

export interface RubricStepDescriptor {
  index: number;
  stepKey: string; // `${subquestionId}::${pointId}`
  subquestionId: string;
  subquestionTitle: string;
  pointId: string;
  pointTitle: string;
  pointType: "formula" | "substitution" | "result" | "text" | "subquestion_overall";
  maxScore: number;
  expected: string;
  description: string;
}

export interface SubquestionFingerprint {
  subquestionId: string;
  title: string;
  score: number;
  maxScore: number;
  ratio: number;
  finalAnswerStatus: FinalAnswerStatus;
  answerPresence?: AnswerPresence;
  studentFinalAnswer: string;
  finalAnswerReason: string;
  isBlank: boolean;
  isAlteredToWrong: boolean;
  isNoisyOrUnreadable: boolean;
  confidence: number;
  evaluated: boolean;
}

export interface BreakPointEvent {
  subquestionId: string;
  stepKey: string;
  pointId: string;
  pointTitle: string;
  status: DecisionStatus;
  awardedScore: number;
  maxScore: number;
  studentQuote: string;
  gradingReason: string;
}

export interface RedactedEvidenceLine {
  lineId: string;
  text: string;
  status: "active" | "uncertain";
  subquestionId?: string;
}

export interface ScriptFingerprint {
  recordId: string;
  resultId: string;
  anonymousCode: string;
  createdAt: string;
  answerImageUrl: string;
  totalScore: number;
  maxScore: number;
  scoreRatio: number;
  reviewStatus: "completed" | "needs_review" | "failed";
  subquestions: Record<string, SubquestionFingerprint>;
  /** Normalized 0..1 awarded ratio for each descriptor in cohort stepSchema. -1 means subquestion not evaluated in this record. */
  stepVector: number[];
  stepStatusVector: Array<DecisionStatus | "not_evaluated">;
  /** Raw step awarded score per descriptor */
  stepAwardedScores: number[];
  completeness: {
    evaluatedSubquestions: number;
    attemptedSubquestions: number;
    blankSubquestions: number;
    blankRate: number;
    skipStepRate: number;
    ocrUncertaintyRate: number;
    uncertainLineCount: number;
    unreadablePointCount: number;
  };
  strategyTags: string[];
  selectedPaths: Record<string, string>;
  firstBreakPoints: BreakPointEvent[];
  evidenceLines: RedactedEvidenceLine[];
  subquestionEvidenceLineIds: Record<string, string[]>;
  /** Verbatim text strings directly extracted from this record (guaranteed substring match for grounding) */
  verbatimQuotesBySubq: Record<string, string[]>;
  verbatimQuotesAll: string[];
  isNoisyOrIncomplete: boolean;
  noisyEvidenceFlags: string[];
  hasReliableEvidence: boolean;
  evidenceQuality: "high" | "moderate" | "low";
  evidenceQualityReasons: string[];
}

export interface Stage1CohortFingerprintResult {
  templateId: string;
  templateTitle: string;
  questionType: QuestionType;
  rubricVersion: number;
  maxScore: number;
  questionText: string;
  referenceText: string;
  totalRecordsRaw: number;
  supersededCount: number;
  failedCount: number;
  effectiveCount: number;
  stepSchema: RubricStepDescriptor[];
  fingerprints: ScriptFingerprint[];
  summary: {
    meanScore: number;
    medianScore: number;
    stdDev: number;
    minScore: number;
    maxScoreObserved: number;
    fullScoreCount: number;
    zeroScoreCount: number;
    pureBlankCount: number;
    pureBlankRecordIds: string[];
    noisyOrIncompleteCount: number;
    noisyOrIncompleteRecordIds: string[];
    reliableEvidenceCount: number;
    lowEvidenceQualityCount: number;
    highOcrUncertaintyCount: number;
    strategyDistribution: Array<{ tag: string; count: number; rate: number }>;
    subquestionStats: Array<{
      subquestionId: string;
      title: string;
      maxScore: number;
      evaluatedCount: number;
      meanScore: number;
      scoreRate: number;
      fullCount: number;
      zeroCount: number;
      blankCount: number;
      uncertainCount: number;
    }>;
    stepMasteryStats: Array<{
      stepKey: string;
      subquestionId: string;
      pointId: string;
      pointTitle: string;
      maxScore: number;
      evaluatedCount: number;
      satisfiedCount: number;
      failedActiveCount: number;
      unreadableOrInsufficientCount: number;
      masteryRate: number;
    }>;
  };
}

export interface SameScoreSubgroupSplit {
  splitId: string;
  scoreBandLabel: string;
  minScore: number;
  maxScore: number;
  totalBandCount: number;
  interClusterL1Distance: number;
  groupA: {
    label: string;
    recordIds: string[];
    anonymousCodes: string[];
    count: number;
    dominantMasteredStepKeys: string[];
    dominantFailedStepKeys: string[];
    dominantSubqProfile: string;
  };
  groupB: {
    label: string;
    recordIds: string[];
    anonymousCodes: string[];
    count: number;
    dominantMasteredStepKeys: string[];
    dominantFailedStepKeys: string[];
    dominantSubqProfile: string;
  };
}

export interface CrossItemContingencyMetric {
  subqA: string;
  subqB: string;
  jointEvaluatedCount: number;
  bothPassCount: number;
  aPassBFailCount: number;
  aFailBPassCount: number;
  bothFailCount: number;
  phiCoefficient: number;
  pFailBGivenFailA: number;
  pFailBGivenPassA: number;
  riskDifference: number;
  relationClass: "hierarchical_transfer_breakdown" | "positive_coupling" | "negative_tradeoff" | "statistically_independent";
  interpretationNote: string;
}

export interface PairScriptSide {
  recordId: string;
  resultId: string;
  anonymousCode: string;
  roleLabel: string;
  totalScore: number;
  maxScore: number;
  focusSubquestionId?: string;
  subquestionScore?: number;
  subquestionMaxScore?: number;
  strategyTags: string[];
  evidenceQuality: "high" | "moderate" | "low";
  evidenceQualityReasons: string[];
  answerImageUrl: string;
}

export interface ContrastivePair {
  pairId: string;
  pairType: ContrastivePairType;
  pairTypeLabel: string;
  isIntraStudentContrast: boolean;
  anchor: PairScriptSide;
  contrast: PairScriptSide;
  selectionMetrics: {
    scoreDiff: number;
    vectorL1Distance: number;
    vectorCosineDistance: number;
    hammingStepDiffCount: number;
    sharedMasteredStepKeys: string[];
    divergentStepKeys: string[];
    divergentSubquestionIds: string[];
    thresholdName?: string;
    thresholdScore?: number;
    transferBreakdownRate?: number;
    transferPhiCoefficient?: number;
    transferCohortCounts?: {
      passedSource: number;
      passedSourceFailedTarget: number;
      passedBoth: number;
    };
    informationGainScore: number;
  };
  selectionRationale: string;
  pairEvidenceQuality: "high" | "moderate" | "low";
}

export interface SkippedPairTypeNotice {
  pairType: ContrastivePairType;
  pairTypeLabel: string;
  reason: string;
  candidateCount: number;
  thresholdUsed: string;
}

export interface Stage2PairSelectionResult {
  selectedPairs: ContrastivePair[];
  skippedPairTypes: SkippedPairTypeNotice[];
  pairCountsByType: Record<ContrastivePairType, number>;
  sameScoreSplits: SameScoreSubgroupSplit[];
  crossItemContingencies: CrossItemContingencyMetric[];
  thresholdsUsed: {
    passThreshold: number;
    goodThreshold: number;
    empiricalMedianThreshold?: number;
    sameScoreTolerance: number;
    nearPerfectMaxLoss: number;
  };
}

export type DivergenceNature =
  | "surface_execution_slip"
  | "deep_mental_model_gap"
  | "strategy_route_difference"
  | "incomplete_or_abandoned"
  | "evidence_ambiguous";

export interface BackProjectionPredicate {
  targetSubquestionIds: string[];
  requiredFailedSteps: string[];
  requiredSatisfiedSteps: string[];
  observedWrongPatterns: string[];
  requireAttemptedNotBlank: boolean;
  predicateSummary: string;
}

export interface ContrastiveMicroDiagnosis {
  pairId: string;
  pairType: ContrastivePairType;
  pairTypeLabel: string;
  anchorRecordId: string;
  anchorAnonymousCode: string;
  contrastRecordId: string;
  contrastAnonymousCode: string;
  abstained: boolean;
  abstentionReason?: string;
  evidenceSufficiency: "sufficient" | "partial_noisy" | "insufficient";
  divergenceSubquestionId: string;
  divergenceStepKey: string;
  divergenceStepLabel: string;
  anchorVisibleEvidence: string[];
  contrastVisibleEvidence: string[];
  divergenceMechanism: string;
  divergenceNature: DivergenceNature;
  surfaceVsDeepExplanation: string;
  cognitiveThresholdOrTrap: string;
  backProjectionPredicate: BackProjectionPredicate;
  classroomSideBySide: {
    projectionTitle: string;
    anchorDisplayLabel: string;
    contrastDisplayLabel: string;
    guidingQuestions: string[];
    boardContrastLatex: string;
  };
  scopeCaveat: string;
  verificationNotes: string[];
}

export type ScopeTier = "cohort_wide" | "subgroup_cluster" | "isolated_case";

export interface BackProjectedPattern {
  patternId: string;
  sourcePairIds: string[];
  pairType: ContrastivePairType;
  pairTypeLabel: string;
  title: string;
  divergenceSubquestionId: string;
  divergenceStepKey: string;
  divergenceNature: DivergenceNature;
  /** Deterministic cohort-level calibration: detects when matched cohort mixes surface & deep error mechanisms (prevents D5 Half-A/Half-B flips) */
  cohortMechanismMix?: "pure_surface" | "pure_deep" | "mixed" | "unclassified";
  cohortMechanismMixNote?: string;
  surfaceVsDeepExplanation: string;
  cognitiveRootCause: string;
  divergenceMechanism: string;
  affectedRecordIds: string[];
  affectedAnonymousCodes: string[];
  affectedCount: number;
  denominatorCount: number;
  denominatorDefinition: string;
  prevalenceRate: number;
  scopeTier: ScopeTier;
  scopeTierLabel: string;
  counterexampleRecordIds: string[];
  counterexampleAnonymousCodes: string[];
  backProjectionAudit: {
    matchedByStepPredicate: number;
    matchedByPatternFallback: number;
    excludedBlankCount: number;
    excludedUncertainCount: number;
    predicateUsed: string;
  };
  representativePair: {
    anchorRecordId: string;
    anchorAnonymousCode: string;
    anchorScoreText: string;
    anchorEvidenceQuotes: string[];
    contrastRecordId: string;
    contrastAnonymousCode: string;
    contrastScoreText: string;
    contrastEvidenceQuotes: string[];
  };
  classroomSideBySide: ContrastiveMicroDiagnosis["classroomSideBySide"];
}

export interface LayeredTeachingPlaybook {
  executiveSummary: string;
  openingEntryPoint: string;
  hiddenStratificationInsights: Array<{
    insightTitle: string;
    sourcePatternIds: string[];
    evidenceSummary: string;
    affectedCount: number;
    denominatorCount: number;
    scopeTier: ScopeTier;
    pedagogicalAction: string;
  }>;
  sideBySideLectureSequence: Array<{
    stepOrder: number;
    segmentTitle: string;
    suggestedMinutes: number;
    priority: "critical" | "moderate" | "brief";
    sourcePatternId?: string;
    projectionPairSummary: string;
    guidingQuestionChain: string[];
    boardContrastLatex: string;
  }>;
  tieredInterventions: Array<{
    tierName: string;
    sourcePatternId?: string;
    targetStudentCriteria: string;
    estimatedStudentCount: number;
    coreBottleneck: string;
    classroomAction: string;
    variantTaskPrompt: string;
    expectedCheck: string;
  }>;
  variantExercises: Array<{
    title: string;
    targetedPatternId: string;
    targetedCognitiveThreshold: string;
    problemStatementLatex: string;
    referenceAnswerLatex: string;
    keyAnalysisLatex: string;
  }>;
  epistemicGuardrailsReport: {
    skippedPairTypes: string[];
    abstainedPairs: string[];
    isolatedCaseWarnings: string[];
    ocrNoiseCaveats: string[];
    independenceNotices: string[];
  };
}

export type ArchCAblationMode =
  | "full_contrastive"
  | "ablation_no_contrastive_aggregate"
  | "ablation_no_watershed_no_backproj";

export interface ModelCallTelemetry {
  stage: string;
  label: string;
  model: string;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
}

export interface ArchCEngineResult {
  architecture: "arch-c-contrast";
  engineVersion: string;
  ablationMode: ArchCAblationMode;
  generatedAt: string;
  templateId: string;
  templateTitle: string;
  questionType: QuestionType;
  modelName: string;
  totalDurationMs: number;
  modelCalls: ModelCallTelemetry[];
  stage1: Stage1CohortFingerprintResult;
  stage2: Stage2PairSelectionResult;
  stage3: ContrastiveMicroDiagnosis[];
  stage4Patterns: BackProjectedPattern[];
  playbook: LayeredTeachingPlaybook;
}
