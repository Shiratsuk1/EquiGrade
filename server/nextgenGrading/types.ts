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
  QuestionType,
  Rubric
} from "../../shared/types.js";
import type { PhysicsAnswerComparisonStatus } from "../physicsAnswerEquivalence.js";
import type { StudentAnswerImagePreparation } from "../imagePreprocess.js";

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
  QuestionType,
  Rubric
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
