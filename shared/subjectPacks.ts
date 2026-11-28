/**
 * Backward-compatible facade for modular Pika SubjectPack registry.
 * Existing imports (`shared/subjectPacks.js` or `../shared/subjectPacks`) continue
 * working with 100% API compatibility.
 */
export {
  DEFAULT_SUBJECT_ID,
  GRADE_LEVELS,
  GRADING_PARADIGMS,
  PAPER_STYLES,
  SCORING_AGGREGATIONS,
  SUBJECT_IDS
} from "./subjectPacks/types.js";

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
} from "./subjectPacks/types.js";

export { PHYSICS_SUBJECT_PACK } from "./subjectPacks/packs/physics.js";
export { MATH_SUBJECT_PACK } from "./subjectPacks/packs/math.js";
export { CHEMISTRY_SUBJECT_PACK } from "./subjectPacks/packs/chemistry.js";
export { BIOLOGY_SUBJECT_PACK } from "./subjectPacks/packs/biology.js";
export { CHINESE_SUBJECT_PACK } from "./subjectPacks/packs/chinese.js";
export { ENGLISH_SUBJECT_PACK } from "./subjectPacks/packs/english.js";
export { HISTORY_SUBJECT_PACK } from "./subjectPacks/packs/history.js";
export { POLITICS_SUBJECT_PACK } from "./subjectPacks/packs/politics.js";
export { GEOGRAPHY_SUBJECT_PACK } from "./subjectPacks/packs/geography.js";

export {
  SUBJECT_PACKS,
  getSubjectPack,
  isSubjectId,
  listSubjectPacks,
  normalizeGradingParadigm,
  registerSubjectPack,
  registerSubjectPacks,
  resetSubjectPackRegistryForTests,
  resolveRubricProfile
} from "./subjectPacks/registry.js";
