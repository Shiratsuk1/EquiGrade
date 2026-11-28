import { BIOLOGY_SUBJECT_PACK } from "./packs/biology.js";
import { CHEMISTRY_SUBJECT_PACK } from "./packs/chemistry.js";
import { CHINESE_SUBJECT_PACK } from "./packs/chinese.js";
import { ENGLISH_SUBJECT_PACK } from "./packs/english.js";
import { GEOGRAPHY_SUBJECT_PACK } from "./packs/geography.js";
import { HISTORY_SUBJECT_PACK } from "./packs/history.js";
import { MATH_SUBJECT_PACK } from "./packs/math.js";
import { PHYSICS_SUBJECT_PACK } from "./packs/physics.js";
import { POLITICS_SUBJECT_PACK } from "./packs/politics.js";
import {
  DEFAULT_SUBJECT_ID,
  GRADING_PARADIGMS,
  SUBJECT_IDS,
  type GradeLevel,
  type GradingParadigm,
  type PikaSubjectPack,
  type ResolvedRubricProfile,
  type SubjectId
} from "./types.js";

/**
 * Default modular Pika subject packs statically mounted from `shared/subjectPacks/packs/*.ts`.
 * Each pack remains independently replaceable at runtime via `registerSubjectPack(...)`.
 */
const DEFAULT_MODULAR_SUBJECT_PACKS: Readonly<Record<SubjectId, PikaSubjectPack>> = {
  physics: PHYSICS_SUBJECT_PACK,
  math: MATH_SUBJECT_PACK,
  chemistry: CHEMISTRY_SUBJECT_PACK,
  biology: BIOLOGY_SUBJECT_PACK,
  chinese: CHINESE_SUBJECT_PACK,
  english: ENGLISH_SUBJECT_PACK,
  history: HISTORY_SUBJECT_PACK,
  politics: POLITICS_SUBJECT_PACK,
  geography: GEOGRAPHY_SUBJECT_PACK
};

const mutableSubjectPackRegistry: Record<SubjectId, PikaSubjectPack> = {
  ...DEFAULT_MODULAR_SUBJECT_PACKS
};

/**
 * Live read-only view of all registered Pika subject packs.
 * Dynamically reflects packs mounted via `registerSubjectPack(...)`.
 */
export const SUBJECT_PACKS: Readonly<Record<SubjectId, PikaSubjectPack>> = mutableSubjectPackRegistry;

/**
 * Registers or replaces a modular Pika subject pack at runtime.
 */
export function registerSubjectPack(pack: PikaSubjectPack): void {
  mutableSubjectPackRegistry[pack.id] = pack;
}

/**
 * Batch-registers multiple modular Pika subject packs.
 */
export function registerSubjectPacks(packs: readonly PikaSubjectPack[]): void {
  for (const pack of packs) {
    mutableSubjectPackRegistry[pack.id] = pack;
  }
}

/**
 * Restores registry to the 9 default modular Pika packs (for deterministic unit tests).
 */
export function resetSubjectPackRegistryForTests(): void {
  for (const id of SUBJECT_IDS) {
    mutableSubjectPackRegistry[id] = DEFAULT_MODULAR_SUBJECT_PACKS[id];
  }
}

export function isSubjectId(value: unknown): value is SubjectId {
  return typeof value === "string" && (SUBJECT_IDS as readonly string[]).includes(value);
}

export function normalizeGradingParadigm(value: unknown): GradingParadigm | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if ((GRADING_PARADIGMS as readonly string[]).includes(trimmed)) {
    return trimmed as GradingParadigm;
  }
  // Backward-compatible aliases from proposal drafts
  if (trimmed === "rubric_keypoint") return "point_matching";
  if (trimmed === "holistic_banded") return "rubric_band_essay";
  return undefined;
}

export function getSubjectPack(subject?: SubjectId): PikaSubjectPack {
  if (subject && isSubjectId(subject)) {
    return mutableSubjectPackRegistry[subject];
  }
  return mutableSubjectPackRegistry[DEFAULT_SUBJECT_ID];
}

export function listSubjectPacks(): readonly PikaSubjectPack[] {
  return SUBJECT_IDS.map((id) => mutableSubjectPackRegistry[id]);
}

export function resolveRubricProfile(rubric: {
  questionType: "large" | "small";
  subject?: SubjectId;
  gradeLevel?: GradeLevel;
  gradingParadigm?: GradingParadigm;
}): ResolvedRubricProfile {
  const subject: SubjectId = isSubjectId(rubric.subject) ? rubric.subject : DEFAULT_SUBJECT_ID;
  const subjectPack = getSubjectPack(subject);
  const gradeLevel: GradeLevel = rubric.gradeLevel ?? "high";
  const gradingParadigm: GradingParadigm =
    normalizeGradingParadigm(rubric.gradingParadigm)
    ?? subjectPack.defaultParadigmByQuestionType[rubric.questionType];
  const isExplicitMultiSubject =
    rubric.subject !== undefined
    || rubric.gradingParadigm !== undefined
    || rubric.gradeLevel !== undefined;

  return {
    subject,
    gradeLevel,
    gradingParadigm,
    subjectPack,
    isExplicitMultiSubject
  };
}
