import type { ProductCompliancePolicy, ProductMode, ResolvedProductMode } from "./productMode.js";
import type { GradeLevel, GradingParadigm, PaperStyle, ScoringAggregation, SubjectId } from "./subjectPacks.js";
export {
  DEFAULT_SUBJECT_ID,
  GRADE_LEVELS,
  GRADING_PARADIGMS,
  PAPER_STYLES,
  PHYSICS_SUBJECT_PACK,
  SCORING_AGGREGATIONS,
  SUBJECT_IDS,
  SUBJECT_PACKS,
  getSubjectPack,
  isSubjectId,
  listSubjectPacks,
  normalizeGradingParadigm,
  registerSubjectPack,
  registerSubjectPacks,
  resetSubjectPackRegistryForTests,
  resolveRubricProfile
} from "./subjectPacks.js";
export type {
  GradeLevel,
  GradingParadigm,
  PaperStyle,
  PikaConfusableCharacterEntry,
  PikaCurriculumModule,
  PikaStagePromptAxioms,
  PikaSubjectPack,
  PikaWordCountRule,
  ResolvedRubricProfile,
  ScoringAggregation,
  SubjectId,
  SubjectPack,
  SubjectRendererPolicy,
  SubjectVerifierPolicy,
  SubjectVerifierStrategy
} from "./subjectPacks.js";

export type DecisionStatus = "satisfied" | "not_satisfied" | "not_present" | "unreadable" | "insufficient_evidence" | "not_required";
export type FinalAnswerStatus = "correct" | "incorrect" | "missing" | "uncertain";
/** Whether the image contains a meaningful student-written answer. */
export type AnswerPresence = "no_effective_answer" | "probable_answer" | "confirmed_answer" | "unreadable_answer" | "image_unreliable";
export type ScoringDisposition = "awarded" | "partially_awarded" | "not_awarded" | "awarded_by_visual_review" | "not_awarded_by_visual_review" | "not_deducted_by_final_answer" | "not_deducted_by_score_floor" | "uncertain_no_deduction" | "capped_by_any_k_rule" | "not_selected_alternative_path";
export type DecisionSource = "model" | "normalized_uncertain" | "synthetic_missing" | "final_answer_authority" | "large_question_point_review" | "unreadable_local_review" | "local_numeric_review" | "visual_local_review" | "small_question_risk_guard";

export const DEFAULT_UNREADABLE_REVIEW_THRESHOLD = 2;
export const DEFAULT_MODEL_TIMEOUT_MS = 300_000;
export const TEACHER_REASONING_EFFORTS = ["low", "medium", "high"] as const;
export type TeacherReasoningEffort = typeof TEACHER_REASONING_EFFORTS[number];
export const DEFAULT_TEACHER_REASONING_EFFORT: TeacherReasoningEffort = "low";

export function normalizeTeacherReasoningEffort(value: unknown): TeacherReasoningEffort | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "low" || normalized === "disabled" || normalized === "off" || normalized === "minimal" || normalized === "none") {
    return "low";
  }
  if (normalized === "medium") {
    return "medium";
  }
  if (normalized === "high" || normalized === "xhigh" || normalized === "max" || normalized === "ultra") {
    return "high";
  }
  return undefined;
}
/** Responses Agent 的多模态长上下文请求默认使用低推理，避免兼容网关采用过重的隐式默认预算。 */
export const DEFAULT_RESPONSES_AGENT_REASONING_EFFORT: TeacherReasoningEffort = "low";
export const DEFAULT_REVIEW_REASONING_EFFORT: TeacherReasoningEffort = "low";
export const MAX_MODEL_SYSTEM_PROMPT_LENGTH = 20_000;
/** @deprecated 旧版批改模式字段已废弃，仅保留用于历史账本与旧配置反序列化兼容，禁止再做改动或调用老链路。 */
export const GRADING_MODES = ["vision_direct", "evidence_pipeline"] as const;
export type GradingMode = typeof GRADING_MODES[number];
export const DEFAULT_GRADING_MODE: GradingMode = "vision_direct";
/** @deprecated 旧版大题工作流选择字段已废弃（staged / responses_agent 均已退役禁止调用），仅保留用于历史配置兼容。 */
export const LARGE_QUESTION_WORKFLOWS = ["staged", "responses_agent"] as const;
export type LargeQuestionWorkflow = typeof LARGE_QUESTION_WORKFLOWS[number];
export const DEFAULT_LARGE_QUESTION_WORKFLOW: LargeQuestionWorkflow = "staged";
/** 批改引擎代际。`"stable"` 旧版分阶段链路已正式废弃禁止调用，保留字面量仅用于兼容旧配置与历史记录；运行时一律强制收敛至 `"nextgen"`。 */
export const GRADING_WORKFLOW_VERSIONS = ["stable", "nextgen"] as const;
export type GradingWorkflowVersion = typeof GRADING_WORKFLOW_VERSIONS[number];
export const DEFAULT_GRADING_WORKFLOW_VERSION: GradingWorkflowVersion = "nextgen";
/** @deprecated 旧版分阶段版面引擎字段已废弃，仅保留用于历史配置兼容。 */
export const STAGED_LAYOUT_ENGINES = ["paddleocr", "model_native"] as const;
export type StagedLayoutEngine = typeof STAGED_LAYOUT_ENGINES[number];
export const DEFAULT_STAGED_LAYOUT_ENGINE: StagedLayoutEngine = "model_native";
export const DEFAULT_RESPONSES_AGENT_TIMEOUT_MS = 300_000;
export const DEFAULT_RESPONSES_AGENT_MAX_OUTPUT_TOKENS = 12_000;
export const DEFAULT_RESPONSES_AGENT_MAX_TOOL_ROUNDS = 3;
export const DEFAULT_RESPONSES_AGENT_MAX_REGIONS = 6;
export const QUESTION_TYPES = ["large", "small"] as const;
export type QuestionType = typeof QUESTION_TYPES[number];
export const DEFAULT_QUESTION_TYPE: QuestionType = "large";

/**
 * Stable names for every model/API call in the grading system.  The route is
 * deliberately separate from the model name so the UI can change a service
 * without changing the grading workflow itself.
 */
export const MODEL_ROUTE_KEYS = [
  "rubric_structure_vision",
  "rubric_structure_text",
  "rubric_refinement",
  "cohort_learning_analytics",
  "history_answer_annotation",
  "history_annotation_synthesis",
  "nextgen_blind_perception",
  "nextgen_rubric_judge",
  "nextgen_conflict_arbiter",
  "large_question_answer_triage",
  "large_question_layout_detection",
  "large_question_responses_agent",
  "large_question_visual_review",
  "large_question_point_review",
  "small_question_blank_layout",
  "small_question_blind_transcription",
  "small_question_skeptic_assessment",
  "small_question_escalated_review",
  "small_question_reconstruction",
  "small_question_grading_vision",
  "small_question_grading_text",
  "legacy_direct_visual_grading",
  "legacy_evidence_extraction",
  "legacy_final_answer",
  "legacy_process_review",
  "legacy_unreadable_review",
  "legacy_numeric_review"
] as const;
export type ModelRouteKey = typeof MODEL_ROUTE_KEYS[number];
export type ModelRouteEndpoint = "teacher" | "review";
export const MODEL_SYSTEM_PROMPT_MODES = ["append", "replace"] as const;
export type ModelSystemPromptMode = typeof MODEL_SYSTEM_PROMPT_MODES[number];

export const AGY_CLI_BASE_URL = "agy-cli://local";

export function isAgyCliBaseUrl(value: string | undefined | null): boolean {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return (
      parsed.protocol === "agy-cli:"
      && !parsed.username
      && !parsed.password
      && (host === "local" || host === "acp")
    );
  } catch {
    return false;
  }
}

export interface NamedModelEndpointInput {
  id: string;
  name: string;
  baseUrl: string;
  apiKey?: string;
  defaultModel?: string;
}

export interface PublicNamedModelEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel?: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
}

export interface ModelRouteConfig {
  endpoint: ModelRouteEndpoint;
  /** Optional ID referencing an entry in `ModelConfigInput.customEndpoints`. Overrides `endpoint` when matched. */
  customEndpointId?: string;
  model: string;
  reasoningEffort?: TeacherReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  maxOutputTokens?: number;
  /** Optional per-step prompt adjustment; an empty value keeps the built-in prompt. */
  systemPrompt?: string;
  systemPromptMode?: ModelSystemPromptMode;
}

export interface PaddleOcrConfigInput {
  jobUrl?: string;
  model?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  useDocOrientationClassify?: boolean;
  useDocUnwarping?: boolean;
  useChartRecognition?: boolean;
}

/** Configuration for the opt-in stateless Responses Agent large-question path. */
export interface ResponsesAgentConfigInput {
  baseUrl: string;
  apiKey?: string;
  model: string;
  reasoningEffort?: TeacherReasoningEffort;
  timeoutMs: number;
  maxOutputTokens: number;
  /** Maximum Responses turns that contain local-inspection tool calls. */
  maxToolRounds: number;
  /** Maximum unique normalized local regions returned to the model. */
  maxRegions: number;
  /** Extra semantic-risk escalation. Mandatory evidence and score safety checks are never disabled. */
  backendGuardrailsEnabled: boolean;
  /** The independent high-risk verifier is optional and never changes scores. */
  independentVerifierEnabled: boolean;
  verifierBaseUrl?: string;
  verifierApiKey?: string;
  verifierModel?: string;
  verifierReasoningEffort?: TeacherReasoningEffort;
}

/**
 * Describes how a signed physical quantity is interpreted when comparing a
 * student's final answer with a rubric answer.  The field is optional on
 * purpose: rubrics written by older releases remain valid and are handled
 * conservatively by the semantic comparator.
 */
export const FINAL_ANSWER_SIGN_POLICIES = [
  "unspecified",
  "fixed_convention",
  "direction_dependent",
  "role_reversal",
  "magnitude_only",
  "physically_signed"
] as const;
export type FinalAnswerSignPolicy = typeof FINAL_ANSWER_SIGN_POLICIES[number];

export const FINAL_ANSWER_PRECISION_POLICIES = [
  "auto_from_context",
  "value_only",
  "strict_sigfigs",
  "strict_decimals"
] as const;
export type FinalAnswerPrecisionPolicy = typeof FINAL_ANSWER_PRECISION_POLICIES[number];

export interface FinalAnswerRule {
  expression: string;
  unit?: string;
  label?: string;
  /** How signs in this answer should be interpreted; absent for legacy rules. */
  signPolicy?: FinalAnswerSignPolicy;
  /** How trailing zeros / decimal places / significant figures are enforced; absent or auto_from_context for legacy rules. */
  precisionPolicy?: FinalAnswerPrecisionPolicy;
  /** The declared positive direction, e.g. "向右为正" or "x轴正方向向右". */
  positiveDirection?: string;
  /** The physical quantity/agent described by the answer, e.g. "外力对系统做功". */
  subject?: string;
  /** Optional explanation of what the sign means in this rubric. */
  signConvention?: string;
}

export const SCORE_POINT_KINDS = [
  "formula",
  "substitution",
  "result",
  "text",
  "proof_step",
  "keypoint",
  "diagram_feature",
  "rubric_dimension"
] as const;
export type ScorePointKind = typeof SCORE_POINT_KINDS[number];

export interface ScorePoint {
  id: string;
  title: string;
  description: string;
  score: number;
  type: "formula" | "substitution" | "result" | "text";
  expected: string;
  commonResponses?: string[];
  alternativeMethods?: string[];
  acceptedEquivalents?: string[];
  /** Optional multi-subject fine-grained point kind (e.g. proof_step, keypoint, diagram_feature, rubric_dimension). */
  pointKind?: ScorePointKind;
  /** Optional mutually exclusive solution-path identifier for `best_of_paths` aggregation. */
  pathId?: string;
  /** Optional prerequisite conditions for proof steps (e.g. line-plane parallelism premises). */
  requiredPremises?: string[];
  /** Optional curriculum module boundary (e.g. politics/history module scope). */
  requiredModuleScope?: string;
  /** Optional evidence origin requirement for humanities (from_material / from_knowledge / combined). */
  sourceRequirement?: "from_material" | "from_knowledge" | "combined";
  /** Optional anti-verbatim-copy flag for history material summarization points. */
  antiVerbatimCopy?: boolean;
  /** Optional dual-layer binding flag (textbook principle + material analysis) for politics. */
  dualLayerBinding?: boolean;
}

export interface DeductionRule {
  id: string;
  reason: string;
  deduct: number;
  exclusiveGroup: string;
}

export interface AlternativeSolutionPath {
  pathId: string;
  title: string;
  scorePointIds: string[];
}

export interface BandDefinition {
  bandId: string;
  label: string;
  minScore: number;
  maxScore: number;
  criteriaSummary: string;
  anchorDescriptors?: string[];
}

export interface GlobalDeductionRule {
  id: string;
  kind: "word_count_shortfall" | "missing_title" | "typo_per_char" | "off_topic_cap" | "custom";
  description: string;
  params?: Record<string, number | string | boolean>;
  maxDeduct?: number;
}

export type MathAnswerKind = "scalar" | "interval" | "set" | "tuple" | "inequality";

export interface SubquestionRubric {
  id: string;
  title: string;
  maxScore: number;
  finalAnswerPolicy: "full_credit" | "process_required";
  finalAnswers: FinalAnswerRule[];
  scorePoints: ScorePoint[];
  deductions: DeductionRule[];
  /** Multi-subject aggregation mode; defaults to "sum_points" for legacy physics rubrics. */
  scoringAggregation?: ScoringAggregation;
  /** Maximum number of distinct points counted under `any_k_cap` aggregation. */
  pointCapCount?: number;
  /** Mutually exclusive solution paths evaluated under `best_of_paths` aggregation. */
  alternativePaths?: AlternativeSolutionPath[];
  /** Band definitions for `band_matrix` essay/rubric scoring. */
  bandDefinitions?: BandDefinition[];
  /** Global deduction rules (word count, missing title, typos) for `band_matrix` scoring. */
  globalDeductions?: GlobalDeductionRule[];
  /** Literal matching strictness policy for language/terminology blanks. */
  literalMatchPolicy?: "strict_literal" | "semantic_or_math" | "case_sensitive_literal";
  /** Optional custom choice/boolean regex pattern (e.g. "^[A-G]{1,7}$" or "^(T|F)$"). */
  choiceDomainPattern?: string;
  /** Optional math answer structure hint for deterministic local verification. */
  mathAnswerKind?: MathAnswerKind;
  /** Optional curriculum module scope requirement (e.g. politics/history). */
  requiredModuleScope?: string;
  /** Optional answer sheet paper style override (e.g. grid_800 / four_line_english). */
  paperStyle?: PaperStyle;
  /** Optional rubric-level controlled variant whitelist (e.g. acceptable CJK variant characters). */
  controlledVariantWhitelist?: string[][];
}

export type TemplateImageStorageKind = "figures_only" | "legacy_full_pages";

export interface Rubric {
  title: string;
  recognizedQuestionText: string;
  recognizedReferenceText?: string;
  version: number;
  /** `locked` is accepted only for templates created by older releases. */
  status: "draft" | "saved" | "locked";
  questionType: QuestionType;
  /** Optional subject identifier; omitted legacy templates default to "physics". */
  subject?: SubjectId;
  /** Optional grade level; omitted legacy templates default to "high". */
  gradeLevel?: GradeLevel;
  /** Optional L1 grading paradigm; omitted legacy templates derive from questionType. */
  gradingParadigm?: GradingParadigm;
  /** Optional answer sheet paper style (e.g. grid_800 / four_line_english). */
  paperStyle?: PaperStyle;
  /** Optional teacher-calibrated anchor essay/subjective benchmark samples. */
  anchorCalibrationSamples?: Array<{
    sampleId: string;
    targetBandOrScore: string;
    rationale: string;
  }>;
  totalScore: number;
  subquestions: SubquestionRubric[];
  warnings: string[];
}

export interface ExtractedDocumentImage {
  fileName: string;
  mimeType: string;
  base64: string;
}

export interface ExtractedDocumentResult {
  text: string;
  warnings: string[];
  images: ExtractedDocumentImage[];
}

export interface ParsedExamPaperQuestion {
  questionNumber: number;
  sectionTitle?: string;
  questionType: QuestionType;
  inferredTotalScore?: number;
  inferredPerBlankScore?: number;
  detectedSubject?: SubjectId;
  detectedParadigm?: GradingParadigm;
  detectedPaperStyle?: PaperStyle;
  questionText: string;
  referenceText: string;
  hasReferenceAnswer: boolean;
  figures: ExtractedDocumentImage[];
  warnings: string[];
}

export interface ParsedExamPaperResult {
  fileName: string;
  paperTitle?: string;
  detectedSubject?: SubjectId;
  availableQuestionNumbers: number[];
  requestedQuestionNumbers: number[];
  missingQuestionNumbers: number[];
  questions: ParsedExamPaperQuestion[];
  warnings: string[];
}

export interface PaperBatchImportItemOverride {
  questionNumber: number;
  questionType?: QuestionType;
  expectedTotalScore?: number;
  subject?: SubjectId | "auto";
  gradingParadigm?: GradingParadigm | "auto";
  paperStyle?: PaperStyle;
  questionText?: string;
  referenceText?: string;
}

export interface PaperBatchImportItemResult {
  questionNumber: number;
  status: "imported" | "failed";
  template?: GradingTemplateSummary;
  error?: string;
  warnings: string[];
}

export interface PaperBatchImportResult {
  fileName: string;
  requestedQuestionNumbers: number[];
  missingQuestionNumbers: number[];
  importedCount: number;
  failedCount: number;
  items: PaperBatchImportItemResult[];
  warnings: string[];
}

export interface ExtractedQuestionFigure extends ExtractedDocumentImage {
  id: string;
  label: string;
  sourceImageIndex: number;
  box: [number, number, number, number];
}

export interface StructuredRubricResult extends Rubric {
  extractedFigures?: ExtractedQuestionFigure[];
}

export interface AnswerLine {
  id: string;
  text: string;
  latex?: string;
  region?: [number, number, number, number];
  status: "active" | "crossed_out" | "uncertain";
  confidence: number;
  alternatives?: string[];
}

export interface FinalAnswerEvidence {
  subquestionId: string;
  lineId: string;
  expression: string;
  unit?: string;
  confidence: number;
}

export interface AnswerEvidence {
  lines: AnswerLine[];
  finalAnswers: FinalAnswerEvidence[];
  ambiguities: Array<{
    lineId?: string;
    reason: string;
    scoreImpact: "none" | "possible" | "certain";
  }>;
}

export interface StudentAnswerReconstruction {
  lines: AnswerLine[];
  ambiguities: Array<{
    lineId?: string;
    reason: string;
    scoreImpact: "none" | "possible" | "certain";
  }>;
  status: "clear" | "review";
  reviewReasons: string[];
}

export interface SmallQuestionBlankCropAudit {
  subquestionId: string;
  title: string;
  coordinate: [number, number, number, number] | null;
  hasAnswer: boolean;
  artifactFileName?: string;
  cropWidth?: number;
  cropHeight?: number;
}

export interface SmallQuestionBlankRecognitionAudit {
  subquestionId: string;
  blindTranscriber: {
    extractedAnswer: string;
    confidence: number;
    rawText?: string;
  };
  skepticAssessor: {
    extractedAnswer: string;
    status: FinalAnswerStatus;
    confidence: number;
    issues: string[];
    reason: string;
    riskPoints?: string[];
  };
  comparisonStatus: "consensus" | "discrepancy";
  escalatedReview?: {
    finalExtractedAnswer: string;
    status: FinalAnswerStatus;
    confidence: number;
    visualAnalysis: string;
    resolutionReason: string;
    riskPoints?: string[];
  };
  finalStatus: FinalAnswerStatus;
  finalAnswer: string;
  finalConfidence: number;
  finalRiskPoints?: string[];
  decisionSource: "consensus_ab" | "escalated_review_c" | "local_rule_override" | "blank_missing" | "skeptic_direct";
}

export interface SmallQuestionAudit {
  pipeline: "staged_vision_crops";
  layoutDurationMs: number;
  dualRecognitionDurationMs: number;
  escalatedReviewDurationMs: number;
  crops: SmallQuestionBlankCropAudit[];
  recognitions: SmallQuestionBlankRecognitionAudit[];
}

export interface PaddleOcrAudit {
  provider: "paddleocr" | "model_native";
  model: string;
  jobId: string;
  /** Indicates whether the audit came from PaddleOCR or a controlled replay. */
  source?: "live" | "cached_replay";
  rawJsonl: string;
  markdownText: string;
  durationMs: number;
  /** Dimensions reported by PaddleOCR for the image used by the job. */
  imageWidth?: number;
  imageHeight?: number;
  /** Stable, page-ordered projection of layout_det_res.boxes. */
  layoutBlocks?: PaddleOcrLayoutBlock[];
}

export interface PaddleOcrLayoutBlock {
  blockId: string;
  pageIndex: number;
  label: string;
  score: number;
  coordinate: [number, number, number, number];
  polygonPoints: Array<[number, number]>;
  order: number | null;
}

/** Teacher-verified transcription aligned to PaddleOCR's visual blocks. */
export interface OcrTranscriptionLine extends AnswerLine {
  blockId: string;
  blockLabel: string;
  ocrScore: number;
}

export interface OcrTranscription {
  lines: OcrTranscriptionLine[];
  blockCount: number;
  verifiedBlockCount: number;
  missingBlockIds: string[];
}

export interface DirectVisualReviewPlanItem {
  reviewId: string;
  blockId: string;
  criterionId: string;
  target: string;
  recognized: string;
  candidates: string[];
  reason: string;
  scoreEffect: Record<string, number>;
}

export interface DirectVisualReviewResult {
  reviewId: string;
  result: string;
  certainty: "clear" | "uncertain" | "insufficient_visual_evidence";
  finalAnswerStatus?: FinalAnswerStatus;
  reason: string;
}

export interface DirectVisualReviewAudit {
  reviewRequired: boolean;
  reviewItems: DirectVisualReviewPlanItem[];
  results: DirectVisualReviewResult[];
  initialScore: number;
  initialSubquestionScores: Array<{ subquestionId: string; score: number; maxScore: number }>;
  finalScore?: number;
  durationMs: number;
}

export type StudentAnswerImagePreprocessMode = "off" | "enhanced" | "dual";

export interface StudentAnswerImagePreprocessAudit {
  provider: "sharp";
  mode: StudentAnswerImagePreprocessMode;
  applied: boolean;
  inputMimeType: string;
  outputMimeType: string;
  inputBytes: number;
  outputBytes: number;
  width?: number;
  height?: number;
  geometryPreserved: boolean;
  operations: string[];
  fallbackReason?: string;
}

export interface ResponsesAgentImageAudit {
  inputMimeType: string;
  outputMimeType: "image/webp";
  inputBytes: number;
  outputBytes: number;
  width?: number;
  height?: number;
  quality: 90;
  grayscale: boolean;
  geometryPreserved: boolean;
  operations: string[];
  fallbackReason?: string;
}

export interface ResponsesAgentRegionAudit {
  regionId: string;
  kind: "tile" | "region";
  normalizedRegion: [number, number, number, number];
  pixelRegion: [number, number, number, number];
  imageSha256: string;
  mimeType: "image/webp";
  artifactFileName?: string;
  sourceToolCallIds: string[];
}

export interface ResponsesAgentToolCallAudit {
  callId?: string;
  /** Normalized audit category. Unknown provider/tool names must never be
   * presented as one of the supported inspection tools. */
  name: "inspect_page_tiles" | "inspect_page_region" | "unknown";
  /** Original function name when the provider returned an unsupported tool. */
  requestedName?: string;
  arguments: Record<string, unknown>;
  status: "completed" | "rejected" | "failed" | "deduplicated";
  resultSummary: string;
  regions: ResponsesAgentRegionAudit[];
  durationMs: number;
}

export interface ResponsesAgentRoundAudit {
  round: number;
  responseId?: string;
  status?: string;
  durationMs: number;
  outputItemTypes: string[];
  functionCallIds: string[];
  toolCalls: ResponsesAgentToolCallAudit[];
  rawResponse?: string;
}

export interface ResponsesAgentVerifierConflict {
  subquestionId: string;
  pointId?: string;
  kind: "final_answer" | "score_point" | "evidence";
  primaryStatus: string;
  verifierStatus: string;
  evidenceLineIds: string[];
  reason: string;
}

/** Independent, fresh-context high-risk review. It is advisory only and can
 * never alter the score produced by the teacher Agent or the backend engine. */
export interface ResponsesAgentVerifierAudit {
  status: "completed" | "failed" | "not_needed";
  model: string;
  baseUrl: string;
  responseId?: string;
  durationMs: number;
  verdict?: "agree" | "conflict" | "uncertain";
  reviewRequired: boolean;
  summary?: string;
  conflicts: ResponsesAgentVerifierConflict[];
  rawResponse?: string;
  error?: string;
}

/** Mandatory targeted visual recheck for an uncertain or unauditable primary
 * Responses Agent judgement. Unlike the optional verifier, this audit records
 * the recheck that may be applied back to the score-bearing judgement. */
export interface ResponsesAgentLocalReviewAudit {
  status: "completed" | "failed" | "not_needed";
  model: string;
  baseUrl: string;
  responseId?: string;
  durationMs: number;
  targetKeys: string[];
  reviewedKeys: string[];
  cropCount: number;
  cropArtifactFileNames: string[];
  results: Array<{
    key: string;
    subquestionId: string;
    pointId?: string;
    status: string;
    confidence: number;
    requiresReview: boolean;
  }>;
  rawResponse?: string;
  error?: string;
}

export interface ResponsesAgentAudit {
  provider: "openai_responses";
  workflow: "responses_agent";
  store: false;
  model: string;
  baseUrl: string;
  startedAt: string;
  durationMs: number;
  maxToolRounds: number;
  maxRegions: number;
  rounds: ResponsesAgentRoundAudit[];
  inputImages: Array<{
    label?: string;
    mimeType: "image/webp";
    sha256: string;
    bytes: number;
    role: "student" | "question" | "reference" | "grid";
    audit?: ResponsesAgentImageAudit;
    artifactFileName?: string;
  }>;
  transcriptionLineCount: number;
  finalAnswerCount: number;
  finalBasis: string[];
  reviewReasons: string[];
  /** Opaque provider reasoning item contents, if returned; never displayed as plaintext reasoning. */
  reasoningItemCount?: number;
  /** Backend-enforced local visual recheck for uncertain/unauditable items. */
  localReview?: ResponsesAgentLocalReviewAudit;
  independentVerifier?: ResponsesAgentVerifierAudit;
}

export interface RubricDecision {
  subquestionId: string;
  pointId: string;
  status: DecisionStatus;
  evidenceLineIds: string[];
  evidenceQuote: string;
  reason: string;
  confidence: number;
  requiresReview: boolean;
  reviewReason?: string;
  /** Teacher-provided partial score for a point with explicit sub-scores. */
  awardedScore?: number;
  scoringDisposition?: ScoringDisposition;
  decisionSource?: DecisionSource;
  uncertainScore?: number;
}

export interface AppliedDeduction {
  subquestionId: string;
  ruleId: string;
  evidenceLineIds: string[];
  reason: string;
  confidence: number;
}

export interface FinalAnswerJudgement {
  subquestionId: string;
  status: FinalAnswerStatus;
  /** Kept separate from correctness so scanner artifacts cannot become “blurry answers”. */
  answerPresence?: AnswerPresence;
  evidenceLineIds: string[];
  studentAnswer: string;
  referenceAnswer: string;
  reason: string;
  confidence: number;
  decisionSource?: "teacher_model" | "unreadable_local_review" | "local_numeric_review" | "visual_local_review";
}

export interface AnswerPresenceAudit {
  classification: AnswerPresence;
  confidence: number;
  candidateRegions: Array<{
    region?: [number, number, number, number];
    reason: "connected_strokes" | "character_cluster" | "formula_structure" | "isolated_artifact" | "background_shadow" | "edge_shadow";
  }>;
  artifactReasons: string[];
}

export interface TeacherCommentaryLossPoint {
  subquestionId: string;
  pointId: string;
  scoreLost: number;
  reason: string;
  evidenceLineIds: string[];
}

export interface TeacherCommentaryAuditConcern {
  subquestionId: string;
  pointId?: string;
  kind: "confirmed_issue" | "uncertain_evidence";
  reason: string;
  evidenceLineIds: string[];
}

export interface TeacherCommentary {
  overallComment: string;
  strengths: string[];
  lostPoints: TeacherCommentaryLossPoint[];
  auditConcerns: TeacherCommentaryAuditConcern[];
  reviewItems: string[];
  basedOnDecisionIds: string[];
  status: "completed" | "fallback";
  modelName?: string;
  version: string;
}

export interface ProcessAuditSummary {
  totalPoints: number;
  satisfied: number;
  notSatisfied: number;
  uncertain: number;
  notPresent?: number;
  unreadable?: number;
  reviewRequired: number;
}

export type FinalAnswerDecisionSource =
  | "teacher_model"
  | "missing_teacher_judgement"
  | "unreadable_local_review"
  | "local_numeric_review"
  | "visual_local_review"
  | "consensus_ab"
  | "escalated_review_c"
  | "local_rule_override"
  | "blank_missing"
  | "skeptic_direct";

export interface SubquestionBandAssessment {
  subquestionId: string;
  selectedBandId?: string;
  estimatedWordCount?: number;
  missingTitle?: boolean;
  typoCount?: number;
  offTopic?: boolean;
  offTopicSeverity?: "none" | "partial" | "severe";
  thesisSummary?: string;
  structureOutline?: string;
  highlightQuotes?: string[];
}

export interface AppliedGlobalDeduction {
  ruleId: string;
  kind: GlobalDeductionRule["kind"];
  deductedScore: number;
  reason: string;
}

export interface SubquestionBandResult {
  selectedBandId?: string;
  selectedBandLabel?: string;
  expectedRange?: [number, number];
  rawScoreBeforeGlobalDeductions: number;
  bandConsistent: boolean;
  inconsistencyReason?: string;
  wordCountCapApplied?: number;
  offTopicCapApplied?: number;
  appliedGlobalDeductions: AppliedGlobalDeduction[];
}

export interface SubquestionResult {
  id: string;
  title: string;
  score: number;
  maxScore: number;
  maximumPossibleScore?: number;
  uncertainScore?: number;
  finalAnswerStatus: FinalAnswerStatus;
  answerPresence?: AnswerPresence;
  finalAnswerReason?: string;
  finalAnswerConfidence?: number;
  finalAnswerDecisionSource?: FinalAnswerDecisionSource;
  finalAnswerEvidenceLineIds?: string[];
  studentFinalAnswer?: string;
  referenceFinalAnswer?: string;
  processAuditSummary?: ProcessAuditSummary;
  scoringAggregation?: ScoringAggregation;
  selectedPathId?: string;
  pathScores?: Array<{ pathId: string; title: string; score: number; selected: boolean }>;
  anyKCapApplied?: { capCount?: number; awardedPointCount: number; cappedPointIds: string[] };
  bandResult?: SubquestionBandResult;
  decisions: Array<RubricDecision & { awardedScore: number; maxScore: number }>;
  deductions: Array<AppliedDeduction & { deductedScore: number; scoringDisposition?: ScoringDisposition }>;
  auditDeductions?: Array<AppliedDeduction & { deductedScore: number; scoringDisposition: ScoringDisposition }>;
}

export type NextGenInkLayer = "active" | "struck_out" | "overwritten" | "marginal_draft" | "printed_artifact";
export type NextGenVisualClarity = "crystal_clear" | "legible_cursive" | "heavy_alteration" | "severely_degraded";
export type NextGenRiskFlag = "none" | "crop_truncated" | "ambiguous_glyph" | "alteration_conflict" | "illegible_handwriting";
export type NextGenConflictTrigger =
  | "anti_washout"
  | "prior_anchor_flip"
  | "score_sensitive_ambiguity"
  | "crop_truncation"
  | "judge_uncertain_or_risk"
  | "stroke_alteration_audit"
  | "low_confidence_review"
  | "keypoint_hallucination_audit"
  | "band_score_inconsistency"
  | "word_count_threshold_audit";

export interface NextGenInkSegmentAudit {
  segmentId: string;
  layer: NextGenInkLayer;
  text: string;
  latex: string;
  normalizedBox: [number, number, number, number];
  pixelRegion: [number, number, number, number];
  visualNote: string;
}

export interface NextGenStructureSlots {
  kind: "plain" | "radical" | "fraction" | "scientific_notation" | "equation_derivation" | "choice_set" | "diagram";
  signOrDirection: string;
  primaryValueOrMantissa: string;
  radicandOrNumerator: string;
  exponentOrDenominator: string;
  unit: string;
  diagramObservation: string;
}

export interface NextGenCropAudit {
  subquestionId: string;
  title: string;
  sourceBox: [number, number, number, number];
  printedSlotBox?: [number, number, number, number];
  inkBoundingBox?: [number, number, number, number];
  pixelBox: { left: number; top: number; width: number; height: number };
  upscaleFactor: number;
  outputWidth: number;
  outputHeight: number;
  usedBatchPriorFallback: boolean;
  artifactFileName: string;
  expandedArtifactFileName?: string;
  foregroundInkPixels?: number;
  cropEmptyOrMisaligned?: boolean;
  autoRecoveredFromMisalignment?: boolean;
  suspectedStrikeThrough?: boolean;
  strikeThroughMetrics?: {
    componentCount: number;
    maxDiagonalCoverageY: number;
    maxDiagonalCoverageX: number;
    maxCrossRatio: number;
    dominantDirection?: "diagonal_tl_br" | "diagonal_tr_bl" | "scribble";
  };
  calibrationArtifactFileName?: string;
}

export interface NextGenSubquestionAudit {
  subquestionId: string;
  stage1Blind: {
    presence: AnswerPresence;
    effectiveTranscription: string;
    ambiguousCandidates: string[];
    visualClarity: NextGenVisualClarity;
    confidence: number;
    structureSlots: NextGenStructureSlots;
    inkSegments: NextGenInkSegmentAudit[];
  };
  symbolicPrecheck?: {
    effectiveMatchStatus: "equivalent" | "contradictory" | "convention_unclear" | "no_match";
    effectiveReason: string;
    matchingCandidates: string[];
    nonMatchingCandidates: string[];
  };
  stage2Judge?: {
    cropObservedAnswer: string;
    agreesWithStage1Blind: boolean;
    stage1OverrideEvidence: string;
    referencedActiveSegmentIds: string[];
    finalAnswerStatus: FinalAnswerStatus;
    riskFlags: NextGenRiskFlag[];
    confidence: number;
    reason: string;
  };
  conflictTriggers: NextGenConflictTrigger[];
  stage3Arbiter?: {
    resolvedExpression: string;
    finalAnswerStatus: FinalAnswerStatus;
    confidence: number;
    requiresHumanReview: boolean;
    visualForensicSummary: string;
  };
  verifierAudit?: {
    subject: SubjectId;
    findings: Array<{ kind: string; severity: string; pointId?: string; reason: string }>;
    computedWordCount?: number;
  };
  bandAssessment?: SubquestionBandAssessment;
  resolutionStage: "stage1_blank_fast_exit" | "stage1_exact_match_fast_exit" | "stage1_direct_judge" | "stage2_consensus" | "stage3_arbiter";
}

export interface NextGenGradingAudit {
  engineVersion: "nextgen_v1" | "nextgen_v2";
  questionType: QuestionType;
  subject?: SubjectId;
  gradingParadigm?: GradingParadigm;
  paperStyle?: PaperStyle;
  blindPerceptionBypassed?: boolean;
  anchorMapArtifactFileName?: string;
  stage1DurationMs: number;
  visualComposeDurationMs: number;
  stage2DurationMs: number;
  stage3DurationMs: number;
  stage1Model: string;
  stage2Model?: string;
  stage3Model?: string;
  fastBlankExit: boolean;
  fastFullCreditExit?: boolean;
  arbiterSubquestionIds: string[];
  crops: NextGenCropAudit[];
  subquestions: NextGenSubquestionAudit[];
}

export interface GradingResult {
  id: string;
  studentId: string;
  fileName: string;
  score: number;
  maxScore: number;
  maximumPossibleScore?: number;
  /** Whether every score-affecting judgement is determinate enough for automatic write-back. */
  scoreResolved?: boolean;
  scoreResolutionReasons?: string[];
  status: "completed" | "needs_review" | "failed";
  reviewReasons: string[];
  evidence: AnswerEvidence;
  subquestions: SubquestionResult[];
  metrics: {
    ruleCoverage: number;
    evidenceTraceability: number;
    autoDecisionRate: number;
    ambiguityRate: number;
    durationMs: number;
  };
  modelName: string;
  gradingMode?: GradingMode;
  gradingPipeline?: "large_question" | "small_question_ocr" | "large_question_responses_agent" | "small_question_staged" | "nextgen_small" | "nextgen_large";
  ocrAudit?: PaddleOcrAudit;
  /** Full OCR-block transcription after one teacher-model verification pass. */
  ocrTranscription?: OcrTranscription;
  directVisualReviewAudit?: DirectVisualReviewAudit;
  imagePreprocessAudit?: StudentAnswerImagePreprocessAudit;
  answerPresenceAudit?: AnswerPresenceAudit;
  responsesAgentAudit?: ResponsesAgentAudit;
  smallQuestionAudit?: SmallQuestionAudit;
  nextgenAudit?: NextGenGradingAudit;
  rubricVersion: number;
  gradingEngineVersion?: string;
  teacherJudgementVersion?: string;
  reviewPolicy?: {
    unreadableScoreThreshold: number;
    unreadableAffectedScore: number;
    unreadableReviewTriggered: boolean;
  };
  teacherCommentary?: TeacherCommentary;
  previousResultId?: string;
  duplicateOfResultId?: string;
  regradedAt?: string;
  regradeReason?: string;
}

export interface ModelConfigInput {
  name: string;
  baseUrl: string;
  apiKey?: string;
  visionModel: string;
  textModel: string;
  reviewBaseUrl?: string;
  reviewApiKey?: string;
  reviewModel?: string;
  timeoutMs: number;
  maxRetries: number;
  maxConcurrency: number;
  maxOutputTokens: number;
  unreadableReviewThreshold: number;
  gradingMode?: GradingMode;
  /** Unified grading workflow generation selector ("stable" default vs "nextgen" SOTA). */
  gradingWorkflowVersion?: GradingWorkflowVersion;
  /** New large-question selector; legacy gradingMode remains for compatibility. */
  largeQuestionWorkflow?: LargeQuestionWorkflow;
  /** Layout detection engine for the staged large-question workflow. Defaults to "model_native". */
  stagedLayoutEngine?: StagedLayoutEngine;
  teacherReasoningEffort?: TeacherReasoningEffort;
  reviewReasoningEffort?: TeacherReasoningEffort;
  /** Per-call API/model and parameter overrides. Omitted values inherit globals. */
  modelRoutes?: Partial<Record<ModelRouteKey, ModelRouteConfig>>;
  /** Additional user-defined OpenAI-compatible API endpoints for multi-provider routing. */
  customEndpoints?: NamedModelEndpointInput[];
  /** PaddleOCR transport settings; the access token remains server-side. */
  paddleOcr?: PaddleOcrConfigInput;
  responsesAgent?: ResponsesAgentConfigInput;
  /** 小题复核是否启用盲审 A 与终审 C（默认 true；若关闭则直接采信挑刺 B 结论，绕过 A 与 C） */
  smallQuestionBlindReviewEnabled?: boolean;
  /** NextGen 引擎是否启用第一阶段独立零先验盲审（默认 true；关闭后走一轮直评：直接给评分标准+原卷一轮完成，仅低置信度/存疑空位拉起 Stage 3 复审） */
  nextgenBlindPerceptionEnabled?: boolean;
  /** 产品运行模式：full_internal（默认内部全功能）或 standalone_commercial（对外商业独立合规模式，零第三方网阅注入）。 */
  productMode?: ProductMode;
  /** 对外商业合规开关（disableExternalWebGrading=true 时物理隔离第三方网阅注入与自动提交）。 */
  compliance?: Partial<ProductCompliancePolicy>;
  supportsJsonSchema: boolean;
  supportsJsonObject: boolean;
  supportsBase64Images: boolean;
  enabled: boolean;
}

export interface PublicModelConfig extends Omit<ModelConfigInput, "apiKey" | "reviewApiKey" | "responsesAgent" | "customEndpoints" | "productMode" | "compliance"> {
  id: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  reviewApiKeyMasked: string;
  hasReviewApiKey: boolean;
  productMode: ProductMode;
  compliance: ProductCompliancePolicy;
  resolvedProductMode?: ResolvedProductMode;
  customEndpoints?: PublicNamedModelEndpoint[];
  responsesAgent?: Omit<ResponsesAgentConfigInput, "apiKey" | "verifierApiKey"> & {
    apiKeyMasked: string;
    hasApiKey: boolean;
    verifierApiKeyMasked: string;
    hasVerifierApiKey: boolean;
  };
  updatedAt: string;
}

export type SystemLogLevel = "info" | "warning" | "error" | "success";
export type SystemLogStatus = "started" | "progress" | "completed" | "failed";

export interface ModelCallLogDetails extends Record<string, unknown> {
  kind: "model_call";
  callId?: string;
  model: string;
  routeKey?: ModelRouteKey;
  configuration?: {
    name: string;
    baseUrl: string;
  };
  schemaName: string;
  outputMode: string;
  attempt: number;
  maxAttempts: number;
  durationMs?: number;
  retryDelayMs?: number;
  errorClass?: "transport_failure" | "timeout" | "terminated" | "http_error" | "invalid_json" | "schema_mismatch" | "latex_protocol_error" | "missing_evidence" | "unknown";
  responseHeadersMs?: number;
  firstContentMs?: number;
  streamDurationMs?: number;
  outputChars?: number;
  streamEventCount?: number;
  streamContentMode?: "delta" | "message_snapshot" | "text";
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
    cachedPromptTokens?: number;
  };
  request: {
    systemPrompt: string;
    userPrompt: string;
    images: Array<{
      label?: string;
      mimeType: string;
      bytes: number;
      sha256: string;
    }>;
    responseFormat?: Record<string, unknown>;
    reasoningEffort?: TeacherReasoningEffort;
  };
  response?: {
    status: number;
    raw: string;
    content?: string;
    reasoningContent?: string;
  };
  error?: string;
}

export interface SystemLogEntry {
  id: string;
  operationId: string;
  timestamp: string;
  level: SystemLogLevel;
  status: SystemLogStatus;
  scope: "rubric" | "grading" | "equivalence" | "scoring" | "storage" | "model" | "system";
  step: string;
  message: string;
  details?: Record<string, unknown>;
}

export type ModelCallHistoryEntry = Omit<SystemLogEntry, "scope" | "step" | "details"> & {
  scope: "model";
  step: "model_call";
  details: ModelCallLogDetails;
};

export interface ActiveOperation {
  id: string;
  scope: SystemLogEntry["scope"];
  cancellable: boolean;
  label: string;
  step: string;
  startedAt: string;
  updatedAt: string;
  details?: Record<string, unknown>;
}

export interface SystemLogSnapshot {
  activeOperations: ActiveOperation[];
  entries: SystemLogEntry[];
  serverTime: string;
}

export type LiveModelStreamPhase =
  | "connecting"
  | "headers"
  | "thinking"
  | "streaming"
  | "done"
  | "error"
  | "completed"
  | "failed";

export function isTerminalModelStreamPhase(phase: LiveModelStreamPhase): boolean {
  return phase === "done" || phase === "error" || phase === "completed" || phase === "failed";
}

/** Ephemeral in-memory telemetry for an in-flight model call (never persisted to disk). */
export interface LiveModelStreamTelemetry {
  callId: string;
  operationId: string;
  model: string;
  routeKey?: ModelRouteKey;
  schemaName: string;
  attempt: number;
  maxAttempts: number;
  phase: LiveModelStreamPhase;
  startedAt: string;
  updatedAt: string;
  elapsedMs: number;
  /** Time to first response headers / first byte in milliseconds. */
  ttfbMs?: number;
  headersMs?: number;
  firstContentMs?: number;
  /** Total received stream characters (reasoning + output). */
  receivedChars?: number;
  reasoningChars: number;
  outputChars: number;
  charsPerSec: number;
  imagesCount: number;
  transport?: "chat_completions" | "responses_agent" | "agy_acp";
}

export type SystemLogStreamEvent =
  | {
      kind: "snapshot";
      snapshot: SystemLogSnapshot;
      liveModelStreams: LiveModelStreamTelemetry[];
    }
  | {
      kind: "entry";
      entry: SystemLogEntry;
      activeOperations: ActiveOperation[];
      serverTime: string;
    }
  | {
      kind: "model_stream";
      eventType?: "model_stream_telemetry";
      telemetry: LiveModelStreamTelemetry;
      serverTime: string;
    }
  | {
      kind: "cleared";
      serverTime: string;
    };

export interface SavedAsset {
  id: string;
  fileName: string;
  mimeType: string;
  url: string;
}

export type GradingArtifactCategory = "preprocessed_answer" | "material" | "ocr" | "model" | "result" | "agent_region";

/** 可从历史记录详情直接访问的单次批改产物。 */
export interface GradingArtifact {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  category: GradingArtifactCategory;
  url: string;
}

export interface GradingTemplateSummary {
  id: string;
  title: string;
  questionType: QuestionType;
  subject?: SubjectId;
  gradingParadigm?: GradingParadigm;
  paperStyle?: PaperStyle;
  totalScore: number;
  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
  gradingCount: number;
  questionImageCount: number;
  referenceImageCount: number;
  imageStorageKind?: TemplateImageStorageKind;
}

export interface GradingTemplateDetail extends GradingTemplateSummary {
  questionText: string;
  referenceText: string;
  rubric: Rubric;
  questionImages: SavedAsset[];
  referenceImages: SavedAsset[];
  records: GradingHistoryRecord[];
  /** 模板下原始批改记录总条数（`?includeRecords=0` 轻量模式下仍提供精确计数）。 */
  recordCount?: number;
}

export type SourceType = "web_adapter" | "local_images" | "pdf_bundle" | "proprietary_exam";

export type AdapterSupportTier = "official" | "experimental_unverified" | "test_only" | "planned";

export interface AnswerSourceContext {
  sourceType: SourceType;
  adapterId: string;
  adapterName?: string;
  supportTier?: AdapterSupportTier;
  isSimulated?: boolean;
  pageKey?: string;
  questionLabel?: string;
  markingProgressCompleted?: number;
  markingProgressTotal?: number;
  targetUrl?: string;
}

export type SiteSubmissionStatus = "not_submitted" | "submitted_verified" | "submit_uncertain";

export interface SiteSubmissionRecord {
  status: SiteSubmissionStatus;
  adapterId?: string;
  submittedScore?: number;
  submittedMaxScore?: number;
  markedExcellent?: boolean;
  submittedAt?: string;
  pageKey?: string;
  imageHash?: string;
  verificationSummary?: string;
}

export type HumanReviewStatus =
  | "unreviewed"
  | "confirmed_ai"
  | "suggested_change"
  | "manual_site_edit_confirmed";

export interface HumanReviewRecord {
  status: HumanReviewStatus;
  /** 人工建议修正分数（仅本地复核保存，绝不会自动回写智学网） */
  suggestedScore?: number;
  /** 人工标记为存疑的小问 ID */
  flaggedSubquestionIds?: string[];
  /** 人工复核意见与改分备注 */
  reviewNote?: string;
  /** 本机复核更新时间 */
  reviewedAt?: string;
  /** 教师人工确认已在智学网原生网页手动完成改分的时间（仅可由教师手动勾选确认） */
  manualSiteEditConfirmedAt?: string;
}

export interface GradingHistoryRecord {
  id: string;
  createdAt: string;
  answerImage: SavedAsset;
  result: GradingResult;
  rubricSnapshot?: Rubric;
  modelCallCount: number;
  modelCalls?: ModelCallHistoryEntry[];
  artifacts?: GradingArtifact[];
  /** 批改产物数量（列表瘦身模式 `dedupeRubrics=1` 免传 2.9 MB `artifacts` 数组时用于展示计数）。 */
  artifactCount?: number;
  sourceContext?: AnswerSourceContext;
  siteSubmission?: SiteSubmissionRecord;
  humanReview?: HumanReviewRecord;
  /** 是否存在可复用的同卷原始 PaddleOCR JSONL 审计（轻量详情模式免传输大文本即可判断）。 */
  hasCachedOcrReplay?: boolean;
  /** 是否存在延迟加载的重型原始审计载荷（可通过 `/api/history-records/:id/audit-detail` 按需拉取）。 */
  hasHeavyAudit?: boolean;
}

export interface HistoryOverviewResponse {
  revision: string;
  totalRecords: number;
  effectiveRecords: number;
  pendingReviewCount: number;
  completedCount: number;
  failedCount: number;
  templateCount: number;
}

export interface GradingRecordAuditDetail {
  recordId: string;
  resultId: string;
  hasCachedOcrReplay: boolean;
  ocrAudit?: PaddleOcrAudit;
  responsesAgentRawResponses?: {
    rounds: Array<{ round: number; rawResponse: string }>;
    localReviewRawResponse?: string;
    independentVerifierRawResponse?: string;
  };
}

export interface LocalPipelineAnswer {
  id: string;
  studentId: string;
  fileName: string;
  mimeType: string;
  url: string;
}

export interface LocalPipelineTask {
  id: string;
  templateId: string;
  templateTitle: string;
  totalScore: number;
  createdAt: string;
  answers: LocalPipelineAnswer[];
}

export interface RubricCalibrationProposal {
  summary: string;
  sampleCount: number;
  proposedRubric: Rubric;
  discoveredAlternatives: Array<{
    subquestionId: string;
    subquestionTitle: string;
    pointId?: string;
    studentSampleExpression: string;
    recommendedAddition: string;
  }>;
  precisionLocks: Array<{
    subquestionId: string;
    subquestionTitle: string;
    recommendedPolicy: FinalAnswerPrecisionPolicy;
    rationale: string;
  }>;
}

export * from "./learningAnalyticsTypes.js";

declare module "./learningAnalyticsTypes.js" {
  interface CohortAnalyticsL1Report {
    /** 独立批改失败记录数（与被新版取代的 `supersededCount` 严格分离） */
    failedCount?: number;
    /** 有效参评卷中采用人工已确认原生改分覆盖总分的份数 */
    manualScoreOverrideCount?: number;
  }
}

