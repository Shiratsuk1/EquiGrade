export const SUBJECT_IDS = [
  "physics",
  "math",
  "chemistry",
  "biology",
  "chinese",
  "english",
  "history",
  "politics",
  "geography"
] as const;

export type SubjectId = typeof SUBJECT_IDS[number];
export const DEFAULT_SUBJECT_ID: SubjectId = "physics";

export const GRADE_LEVELS = ["middle", "high", "university"] as const;
export type GradeLevel = typeof GRADE_LEVELS[number];

export const GRADING_PARADIGMS = [
  "atomic_blank",
  "stepwise_derivation",
  "point_matching",
  "visual_diagram",
  "rubric_band_essay"
] as const;

export type GradingParadigm = typeof GRADING_PARADIGMS[number];

export const SCORING_AGGREGATIONS = [
  "sum_points",
  "any_k_cap",
  "best_of_paths",
  "band_matrix"
] as const;

export type ScoringAggregation = typeof SCORING_AGGREGATIONS[number];

export const PAPER_STYLES = [
  "blank",
  "lined",
  "grid_800",
  "four_line_english"
] as const;

export type PaperStyle = typeof PAPER_STYLES[number];

export type SubjectVerifierStrategy =
  | "physics_symbolic"
  | "math_expression"
  | "chemistry_equation"
  | "strict_literal"
  | "semantic_keypoint";

export interface SubjectRendererPolicy {
  enableMhchem: boolean;
  autoDetectInlineFormula: boolean;
}

export interface SubjectVerifierPolicy {
  strategy: SubjectVerifierStrategy;
  defaultChoiceDomainPattern: string;
  supportsIntervalAndSet: boolean;
  supportsChemistryConservation: boolean;
  caseSensitiveLiteral: boolean;
}

export interface PikaStagePromptAxioms {
  /** Stage 1 zero-prior blind perception discipline axiom (concise, <= 200 chars). */
  stage1Blind?: string;
  /** Stage 2 / Direct-First rubric judge discipline axiom (concise, <= 350 chars). */
  stage2Judge?: string;
  /** Stage 3 high-res forensic arbiter discipline axiom (concise, <= 250 chars). */
  stage3Arbiter?: string;
  /** Rubric structuring & refinement discipline axiom. */
  rubricBuild?: string;
}

export interface PikaConfusableCharacterEntry {
  /** Standard correct term or character (first-principles domain term, never an exam-specific answer patch). */
  correct: string;
  /** Common wrong or confusable student writings. */
  confusables: readonly string[];
  /** Concise visual/forensic note for micro-crop inspection. */
  note?: string;
}

export interface PikaWordCountRule {
  minWords: number;
  /** Margin around minWords triggering `word_count_threshold_audit` (e.g. +-20 chars or +-5 words). */
  auditMarginWords?: number;
  stepWords?: number;
  deductPerStep?: number;
  floorCapWords?: number;
  floorCapMaxScore?: number;
  unit: "cjk_chars" | "english_words";
}

export interface PikaCurriculumModule {
  id: string;
  label: string;
  keywords: readonly string[];
}

export interface SubjectPack {
  id: SubjectId;
  displayName: string;
  supportedParadigms: readonly GradingParadigm[];
  defaultParadigmByQuestionType: {
    small: GradingParadigm;
    large: GradingParadigm;
  };
  defaultFinalAnswerPolicy: "full_credit" | "process_required";
  defaultScoringAggregation: ScoringAggregation;
  promptAxiomsByParadigm: Partial<Record<GradingParadigm, string>>;
  rendererPolicy: SubjectRendererPolicy;
  verifierPolicy: SubjectVerifierPolicy;
}

export interface PikaSubjectPack extends SubjectPack {
  /** Modular Pika pack contract version. */
  packVersion: "pika_v1";
  /** Concise first-principles core discipline axiom (1-2 sentences, zero exam-specific patches). */
  coreAxiom: string;
  /** Optional stage-scoped prompt blocks indexed by grading paradigm (assembled per subject, never cross-injected). */
  stageAxiomsByParadigm?: Partial<Record<GradingParadigm, PikaStagePromptAxioms>>;
  /** Default answer sheet paper style by paradigm (used by visualComposer for grid/four-line handling). */
  defaultPaperStyleByParadigm?: Partial<Record<GradingParadigm, PaperStyle>>;
  /** High-frequency domain confusable characters/terms dictionary. */
  confusableCharacters?: readonly PikaConfusableCharacterEntry[];
  /** Controlled equivalence groups (e.g. UK/US spelling pairs or controlled CJK variants). */
  controlledEquivalents?: readonly (readonly string[])[];
  /** Curriculum module boundaries (e.g. politics textbook modules, history periods). */
  curriculumModules?: readonly PikaCurriculumModule[];
  /** Default essay word-count threshold configs keyed by task profile (e.g. "essay_800", "application_15", "continuation_25"). */
  defaultWordCountRules?: Partial<Record<string, PikaWordCountRule>>;
  /** Subject-specific keywords identifying visual_diagram subquestions when paradigm is inferred. */
  diagramKeywords?: readonly string[];
  /** Default literal matching strictness for atomic blanks. */
  defaultLiteralPolicy?: "strict_literal" | "semantic_or_math" | "case_sensitive_literal";
  /** Whether choice diagonal strike-through filter must be disabled for non-choice slots. */
  disableChoiceSlashFilterForNonChoice?: boolean;
}

export interface ResolvedRubricProfile {
  subject: SubjectId;
  gradeLevel: GradeLevel;
  gradingParadigm: GradingParadigm;
  subjectPack: PikaSubjectPack;
  isExplicitMultiSubject: boolean;
}
