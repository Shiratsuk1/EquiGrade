import type {
  FinalAnswerRule,
  GradingParadigm,
  NextGenConflictTrigger,
  Rubric,
  SubjectId,
  SubquestionRubric
} from "../../../shared/types.js";
import type { SymbolicPrecheckSummary } from "../types.js";

export interface AtomicAnswerVerifyInput {
  subject: SubjectId;
  gradingParadigm: GradingParadigm;
  studentExpr: string;
  ambiguousCandidates?: readonly string[];
  rules: readonly FinalAnswerRule[];
  subquestion: SubquestionRubric;
  questionText?: string;
}

export interface AtomicAnswerVerifyOutput {
  /** Standard comparison summary compatible with NextGen precheck. */
  summary: SymbolicPrecheckSummary;
  /** Optional extra conflict triggers to escalate to Stage 3 micro-crop arbitration. */
  extraConflictTriggers?: NextGenConflictTrigger[];
  /** Optional deterministic veto note (e.g. confusable character typo or conservation failure). */
  vetoReason?: string;
  /** Optional concise structured advisory notes passed to Stage 2/3 prompt (non-binding facts). */
  advisoryNotes?: string[];
}

export interface SubjectivePointDecisionSnapshot {
  pointId: string;
  status: "satisfied" | "not_satisfied" | "not_present" | "unreadable";
  awardedScore: number;
  hasPartialScore: boolean;
  evidenceQuote: string;
  reason: string;
  confidence: number;
  requiresReview: boolean;
  reviewReason: string;
}

export interface SubjectiveBandAssessmentSnapshot {
  selectedBandId?: string;
  estimatedWordCount?: number;
  missingTitle?: boolean;
  typoCount?: number;
  offTopic?: boolean;
  offTopicSeverity?: "none" | "partial" | "severe";
}

export interface SubjectivePointAuditInput {
  subject: SubjectId;
  gradingParadigm: GradingParadigm;
  subquestion: SubquestionRubric;
  rubric: Rubric;
  /** Stage 1 or Direct-First transcribed student answer text for this subquestion. */
  studentTranscription: string;
  /** Question stem text (for anti-verbatim-copy, module boundary checks, etc.). */
  questionText?: string;
  /** Model's per-point decisions before final score calculation. */
  pointDecisions: readonly SubjectivePointDecisionSnapshot[];
  /** Optional essay/band metadata reported by Stage 2 / Direct Judge. */
  bandAssessment?: SubjectiveBandAssessmentSnapshot;
}

export type SubjectiveAuditFindingKind =
  | "keypoint_hallucination"
  | "module_boundary_violation"
  | "verbatim_copy_warning"
  | "value_redline_review"
  | "causal_chain_gap"
  | "word_count_boundary"
  | "band_inconsistency"
  | "diagram_feature_missing"
  | "proof_premise_missing"
  | "custom_audit";

export interface SubjectivePointAuditFinding {
  kind: SubjectiveAuditFindingKind;
  subquestionId: string;
  pointId?: string;
  severity: "info" | "warning" | "review_required" | "cap_score";
  reason: string;
  /** Optional trigger to append to conflictTriggers. */
  conflictTrigger?: NextGenConflictTrigger;
  /** Optional forced human review flag (e.g. politics value redline). */
  requiresHumanReview?: boolean;
  /** Optional deterministic subquestion score cap (e.g. missing thesis / missing control group). */
  capMaxScore?: number;
  /** Optional point-level score cap (e.g. classical Chinese fluency capped to 0 when 0 keywords hit). */
  pointScoreCap?: { pointId: string; maxScore: number };
}

export interface SubjectivePointAuditOutput {
  findings: SubjectivePointAuditFinding[];
  /** Optional deterministic word/character count computed from studentTranscription. */
  computedWordCount?: number;
  /** Optional extra review reasons surfaced to GradingResult.reviewReasons. */
  extraReviewReasons?: string[];
  /** Optional extra conflict triggers surfaced to NextGenSubquestionAudit.conflictTriggers. */
  extraConflictTriggers?: NextGenConflictTrigger[];
}

export interface SubjectVerifierPlugin {
  readonly subject: SubjectId;
  readonly displayName: string;
  /**
   * Deterministic atomic blank / choice / formula / equation / spelling / literal verifier.
   * Return null if this plugin defers to default handling.
   */
  verifyAtomicAnswer?: (
    input: AtomicAnswerVerifyInput
  ) => AtomicAnswerVerifyOutput | null;
  /**
   * Deterministic subjective / proof / keypoint / essay / diagram auditor.
   * Runs after Stage 2 (or Direct Judge) to detect hallucinations, module violations,
   * verbatim copying, value redlines, word count boundaries, causal chain gaps, etc.
   */
  auditSubjectiveResponse?: (
    input: SubjectivePointAuditInput
  ) => SubjectivePointAuditOutput | null;
}
