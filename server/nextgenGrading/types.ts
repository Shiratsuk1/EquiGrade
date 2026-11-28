import type {
  AnswerPresence,
  FinalAnswerStatus,
  GradingResult,
  ModelConfigInput,
  NextGenConflictTrigger,
  NextGenCropAudit,
  NextGenGradingAudit,
  NextGenInkLayer,
  NextGenInkSegmentAudit,
  NextGenRiskFlag,
  NextGenStructureSlots,
  NextGenSubquestionAudit,
  NextGenVisualClarity,
  PaddleOcrAudit,
  PaperStyle,
  QuestionType,
  Rubric,
  SubquestionBandAssessment
} from "../../shared/types.js";
import type { PhysicsAnswerComparisonStatus } from "../physicsAnswerEquivalence.js";
import type { StudentAnswerImagePreparation } from "../imagePreprocess.js";

export type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectiveAuditFindingKind,
  SubjectiveBandAssessmentSnapshot,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput,
  SubjectivePointDecisionSnapshot
} from "./verifiers/types.js";

export type {
  AnswerPresence,
  FinalAnswerStatus,
  GradingResult,
  ModelConfigInput,
  NextGenConflictTrigger,
  NextGenCropAudit,
  NextGenGradingAudit,
  NextGenInkLayer,
  NextGenInkSegmentAudit,
  NextGenRiskFlag,
  NextGenStructureSlots,
  NextGenSubquestionAudit,
  NextGenVisualClarity,
  PaperStyle,
  QuestionType,
  Rubric,
  SubquestionBandAssessment
};

export interface NextGenImageAsset {
  mimeType: string;
  base64: string;
  label?: string;
}

export interface NextGenPreparedStudentAnswer {
  preparation: StudentAnswerImagePreparation;
  studentImage: NextGenImageAsset;
  modelImages: NextGenImageAsset[];
}

export type NextGenAblationPresetId = "B1" | "B2" | "A1" | "A2" | "A3" | "Full";

/**
 * Optional read-only ablation switches for controlled paper benchmark experiments.
 * Leaving `ablation` undefined preserves 100% of production NextGen behavior.
 */
export interface NextGenAblationOptions {
  preset?: NextGenAblationPresetId;
  /** B1: Single-pass VLM direct grading without Stage 3 arbiter or symbolic override. */
  singlePassDirect?: boolean;
  /** A1 (w/o Zero-Prior): Expose reference answer cues during Stage 1 blind perception. */
  leakReferenceToStage1?: boolean;
  /** A2 (w/o Ink Layering): Collapse ink layers and Tree-CoT structure slots into a single flat transcription. */
  disableInkLayering?: boolean;
  /** A3 (w/o Reconciler & Sym): Bypass local symbolic precheck, anti-washout conflict guard, and Stage 3 arbiter. */
  disableReconcilerAndSymbolic?: boolean;
  /** Deterministic experiment seed recorded for reproducibility metadata. */
  seed?: number;
}

export interface NextGenStudentGradingInput {
  id: string;
  studentId: string;
  fileName: string;
  mimeType: string;
  imageBuffer: Buffer;
  rubric: Rubric;
  questionText?: string;
  referenceText?: string;
  questionImages?: NextGenImageAsset[];
  referenceImages?: NextGenImageAsset[];
  ocrAudit?: PaddleOcrAudit;
  previousResultId?: string;
  regradedAt?: string;
  regradeReason?: string;
  /** Controlled ablation switches; omitted in all production calls. */
  ablation?: NextGenAblationOptions;
}

export type SymbolicValueRelation = "exact_equal" | "unequal" | "sign_inverted" | "unparsed";
export type SymbolicPrecisionRelation = "exact_match" | "trailing_zero_or_sigfig_mismatch" | "not_applicable";

export interface SymbolicPrecheckSummary {
  subquestionId: string;
  effectiveExpression: string;
  effectiveMatchStatus: PhysicsAnswerComparisonStatus;
  effectiveReason: string;
  valueRelation: SymbolicValueRelation;
  precisionRelation: SymbolicPrecisionRelation;
  significantFiguresExpected: number | null;
  significantFiguresObserved: number | null;
  significantFiguresSatisfied: boolean | null;
  matchingCandidates: string[];
  nonMatchingCandidates: string[];
  promptDigest: string;
}

export interface ComposedSubquestionVisual {
  subquestionId: string;
  title: string;
  cropAudit: NextGenCropAudit;
  cropBuffer: Buffer;
  cropImage: NextGenImageAsset;
  inkRowBands?: Array<[number, number, number, number]>;
}

export interface ComposedVisualBundle {
  imageWidth: number;
  imageHeight: number;
  anchorMapFileName: string;
  anchorMapBuffer: Buffer;
  anchorMapImage: NextGenImageAsset;
  crops: Map<string, ComposedSubquestionVisual>;
  durationMs: number;
}

export interface Stage1ViewportPreparation {
  applied: boolean;
  cropRect: { left: number; top: number; width: number; height: number };
  fullWidth: number;
  fullHeight: number;
  image: NextGenImageAsset;
}

export interface StrikeThroughAnalysis {
  suspectedStrikeThrough: boolean;
  metrics?: {
    componentCount: number;
    maxDiagonalCoverageY: number;
    maxDiagonalCoverageX: number;
    maxCrossRatio: number;
    dominantDirection?: "diagonal_tl_br" | "diagonal_tr_bl" | "scribble";
  };
}
