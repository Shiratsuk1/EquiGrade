export interface RawScorePoint {
  id: string;
  title: string;
  description?: string;
  score: number;
  type: "formula" | "substitution" | "result" | "text" | string;
  expected?: string;
  alternativeMethods?: string[];
  acceptedEquivalents?: string[];
}

export interface RawSubquestionRubric {
  id: string;
  title: string;
  maxScore: number;
  finalAnswers: Array<{ expression: string; unit?: string; label?: string }>;
  scorePoints: RawScorePoint[];
}

export interface RawDecision {
  pointId: string;
  status: string;
  awardedScore: number;
  maxScore: number;
  reason?: string;
  evidenceQuote?: string;
  evidenceLineIds?: string[];
  confidence?: number;
  decisionSource?: string;
}

export interface RawSubquestionResult {
  id: string;
  title?: string;
  score: number;
  maxScore: number;
  finalAnswerStatus: "correct" | "incorrect" | "missing" | "uncertain" | string;
  answerPresence?: string;
  finalAnswerReason?: string;
  finalAnswerConfidence?: number;
  finalAnswerEvidenceLineIds?: string[];
  studentFinalAnswer?: string;
  referenceFinalAnswer?: string;
  decisions?: RawDecision[];
}

export interface NormalizedTranscriptLine {
  lineId: string;
  originalId: string;
  subquestionId?: string;
  text: string;
  status: "active" | "crossed_out" | "uncertain";
  confidence?: number;
}

export interface NormalizedSubquestionRecord {
  subquestionId: string;
  score: number;
  maxScore: number;
  finalAnswerStatus: string;
  answerPresence: string;
  studentFinalAnswer: string;
  finalAnswerReason: string;
  finalAnswerConfidence: number;
  isPureBlank: boolean;
  hasStruckOutInk: boolean;
  hasHeavyAlteration: boolean;
  visualClarity: string;
  decisions: RawDecision[];
  transcriptSnippets: string[];
  transcriptCharCount: number;
}

export interface NormalizedStudentRecord {
  recordId: string;
  resultId: string;
  anonymousCode: string;
  createdAt: string;
  totalScore: number;
  totalMaxScore: number;
  scoreRate: number;
  status: string;
  requiresHumanReview: boolean;
  pipeline: string;
  subquestions: Record<string, NormalizedSubquestionRecord>;
  allActiveLines: NormalizedTranscriptLine[];
  totalTranscriptChars: number;
  struckOutLineCount: number;
  uncertainLineCount: number;
  lowConfidenceSubqCount: number;
  teacherSummary: string;
}

export interface LoadedTemplateCohort {
  templateId: string;
  title: string;
  questionType: "large" | "small";
  subject: string;
  totalScore: number;
  questionText: string;
  referenceText: string;
  subquestions: RawSubquestionRubric[];
  rawRecordCount: number;
  supersededCount: number;
  failedCount: number;
  effectiveRecords: NormalizedStudentRecord[];
}

// ============================================================================
// Stage 1: Statistical Anomaly & Residual Prober Types
// ============================================================================

export type AnomalySignalType =
  | "bimodal_or_polarized_distribution"
  | "inverse_failure_paradox"
  | "conditional_step_cliff"
  | "cross_subq_coupling"
  | "alternative_path_bypass"
  | "effort_score_divergence"
  | "alteration_hesitation_trap"
  | "same_score_divergent_profiles"
  | "dominant_wrong_cluster"
  | "noise_confounder_alert";

export interface AnomalySignal {
  signalId: string;
  signalType: AnomalySignalType;
  severity: "high" | "medium" | "low";
  subquestionIds: string[];
  pointIds: string[];
  title: string;
  statisticalSummary: string;
  metrics: Record<string, number | string | boolean>;
  /** Exact recordIds exhibiting this anomaly */
  affectedRecordIds: string[];
  /** Exact anonymousCodes exhibiting this anomaly */
  affectedAnonymousCodes: string[];
  /** Exact recordIds serving as contrast / baseline (e.g. passed step A and B, or matched score with different errors) */
  contrastRecordIds: string[];
  /** Built-in statistical caveats / confounders already flagged by Stage 1 */
  confounderFlags: string[];
}

export interface DataQualityProfile {
  sampleCount: number;
  powerTier: "sufficient" | "moderate" | "small_sample" | "tiny_sample";
  canGeneralizeCohortWide: boolean;
  overallUnreadableOrUncertainRate: number;
  heavyAlterationRate: number;
  lowConfidenceRecordCount: number;
  pendingReviewCount: number;
  pureBlankSheetCount: number;
  meanScore: number;
  medianScore: number;
  stdDev: number;
  bimodalityCoefficient: number | null;
  subquestionQuality: Array<{
    subquestionId: string;
    title: string;
    evaluatedCount: number;
    maxScore: number;
    meanScore: number;
    scoreRate: number;
    fullCount: number;
    partialCount: number;
    zeroCount: number;
    pureBlankCount: number;
    attemptedZeroCount: number;
    uncertainOrUnreadableCount: number;
    heavyAlterationCount: number;
    topWrongAnswers: Array<{
      expression: string;
      count: number;
      recordIds: string[];
    }>;
  }>;
}

export interface Stage1ProbeResult {
  templateId: string;
  templateTitle: string;
  questionType: "large" | "small";
  totalScore: number;
  dataQuality: DataQualityProfile;
  signals: AnomalySignal[];
}

// ============================================================================
// Stage 2: Falsifiable Cognitive Hypothesis Generator Types
// ============================================================================

export type HypothesisCategory =
  | "mental_model_confusion"
  | "subgroup_bifurcation"
  | "boundary_or_condition_omission"
  | "prerequisite_bridge_collapse"
  | "cross_question_propagation_vs_cooccurrence"
  | "high_scorer_blindspot"
  | "representation_or_symbol_swap"
  | "execution_or_algebra_bottleneck";

export interface CognitiveHypothesis {
  hypothesisId: string;
  linkedSignalIds: string[];
  subquestionIds: string[];
  targetGroupDescription: string;
  category: HypothesisCategory;
  /** Clear falsifiable claim about the underlying cognitive mechanism */
  claim: string;
  /** The specific wrong mental model hypothesized to generate the observed errors */
  proposedMentalModel: string;
  /** Concrete script-level evidence pattern expected IF the hypothesis is true */
  expectedSupportingEvidence: string;
  /** Explicit observable condition that FALSIFIES or narrows the hypothesis */
  falsificationCriterion: string;
  /** Competing surface / benign alternative explanations that Stage 3 MUST actively test */
  competingAlternativeExplanations: string[];
  /** Candidate recordIds selected for initial motivation (subset; Stage 3 audits full cohort) */
  initialSeedRecordIds: string[];
}

export interface Stage2HypothesisResult {
  hypotheses: CognitiveHypothesis[];
  modelUsed: string;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
}

// ============================================================================
// Stage 3: Evidence Interrogation & Adversarial Falsifier Types
// ============================================================================

export type HypothesisVerdict =
  | "CONFIRMED"
  | "REFINED"
  | "FALSIFIED"
  | "INSUFFICIENT_EVIDENCE";

export interface ScriptEvidenceAnchor {
  recordId: string;
  anonymousCode: string;
  subquestionId: string;
  role: "supporting" | "counterexample" | "alternative_explanation" | "noise_confounder";
  studentScoreText: string;
  verbatimQuote: string;
  interpretation: string;
}

export interface AlternativeExplanationAudit {
  explanation: string;
  kind: "algebraic_slip" | "ocr_or_legibility_noise" | "blank_or_time_pressure" | "small_sample_chance" | "other_misconception" | "rubric_artifact";
  matchedRecordIds: string[];
  matchedCount: number;
  assessment: string;
}

export interface FalsificationVerdictRecord {
  hypothesisId: string;
  verdict: HypothesisVerdict;
  confidenceScore: number; // 0..1 calibrated confidence
  /** Final refined claim (if REFINED or CONFIRMED) or reason for rejection (if FALSIFIED / INSUFFICIENT_EVIDENCE) */
  adjudicatedClaim: string;
  /** Explicit scope boundary: exact cohort/subgroup to which this finding applies */
  scopeBoundary: string;
  /** Verified supporting records from full-cohort interrogation (deterministic IDs validated against real data) */
  supportingRecordIds: string[];
  supportingCount: number;
  /** Verified counterexamples that contradict or narrow the original hypothesis */
  counterexampleRecordIds: string[];
  counterexampleCount: number;
  /** Exact denominator over which support rate is defined */
  denominatorCount: number;
  denominatorLabel: string;
  /** Explicit accounting of competing surface/noise explanations */
  alternativeExplanations: AlternativeExplanationAudit[];
  /** Concrete verbatim evidence anchors (both supporting AND counterexamples!) */
  evidenceAnchors: ScriptEvidenceAnchor[];
  /** Why this verdict was reached (explicit falsification reasoning) */
  verdictRationale: string;
  /** Teacher caution: who should NOT be lumped into this conceptual reteach group */
  exclusionWarningForTeacher: string;
}

export interface Stage3FalsificationResult {
  verdicts: FalsificationVerdictRecord[];
  confirmedCount: number;
  refinedCount: number;
  falsifiedCount: number;
  insufficientEvidenceCount: number;
  /** Deterministic audit stats checking every cited recordId against ground truth */
  citationAudit: {
    totalCitedRecordIds: number;
    validRecordIds: number;
    invalidRecordIdsRemoved: string[];
    hallucinationRate: number;
  };
  modelUsed: string;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
}

// ============================================================================
// Stage 4: Mental-Model Shift & Classroom Prescription Types
// ============================================================================

export interface MentalModelShiftPrescription {
  prescriptionId: string;
  sourceHypothesisId: string;
  verdict: "CONFIRMED" | "REFINED";
  subquestionIds: string[];
  title: string;
  /** Verified student count & exact cohort denominator */
  affectedCount: number;
  denominatorCount: number;
  affectedAnonymousCodes: string[];
  affectedRecordIds: string[];
  /** Student's current faulty mental model */
  currentFaultyMentalModel: string;
  /** Target correct physical/cognitive model */
  targetMentalModel: string;
  /** Classroom cognitive conflict demo using REAL anonymous script contrast */
  cognitiveConflictDemo: {
    setupPrompt: string;
    faultyScriptQuote: string;
    faultyAnonymousCode: string;
    faultyRecordId: string;
    contrastScriptQuote: string;
    contrastAnonymousCode: string;
    contrastRecordId: string;
    conflictQuestionForClass: string;
    boardContrastLatex: string;
  };
  /** Step-by-step modeling bridge */
  correctModelingPath: string[];
  /** Explicit exclusion note from Stage 3 falsification */
  counterexampleAndExclusionNote: string;
  /** Tiered micro-drills */
  tieredMicroDrills: Array<{
    tier: "remedial_floor" | "core_concept_fix" | "transfer_challenge";
    targetSubgroup: string;
    problemLatex: string;
    expectedAnswerLatex: string;
    diagnosticCheck: string;
  }>;
}

export interface Stage4PrescriptionResult {
  executiveSummary: string;
  sampleScopeStatement: string;
  dataQualityCaveats: string[];
  prescriptions: MentalModelShiftPrescription[];
  rejectedOrWithheldHypothesesSummary: Array<{
    hypothesisId: string;
    originalClaim: string;
    verdict: "FALSIFIED" | "INSUFFICIENT_EVIDENCE";
    whyRejected: string;
  }>;
  lecturePacingPlan: Array<{
    stepOrder: number;
    minutes: number;
    segmentTitle: string;
    targetSubgroup: string;
    priority: "critical" | "moderate" | "brief";
    classroomAction: string;
    linkedPrescriptionIds: string[];
  }>;
  modelUsed: string;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
}

// ============================================================================
// Full Arch-B Run Artifact (includes Ablation Support)
// ============================================================================

export type ArchBMode = "full_hypo_falsify" | "ablation_no_falsifier" | "ablation_no_anomaly_prober";

export interface ArchBRunArtifact {
  engine: "arch-b-hypothesis-falsification";
  version: "1.0.0";
  mode: ArchBMode;
  generatedAt: string;
  templateId: string;
  templateTitle: string;
  questionType: "large" | "small";
  sampleCount: number;
  modelConfig: {
    endpointName: string;
    model: string;
    reasoningEffort?: string;
  };
  stage1: Stage1ProbeResult;
  stage2: Stage2HypothesisResult;
  stage3: Stage3FalsificationResult;
  stage4: Stage4PrescriptionResult;
  totalDurationMs: number;
  totalTokens: {
    promptTokens: number;
    completionTokens: number;
  };
}
