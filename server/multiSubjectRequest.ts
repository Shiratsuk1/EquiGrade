import { z } from "zod";
import {
  GRADING_PARADIGMS,
  PAPER_STYLES,
  SUBJECT_IDS,
  type GradeLevel,
  type GradingParadigm,
  type PaperStyle,
  type QuestionType,
  type SubjectId
} from "../shared/types.js";
import {
  detectSubjectAndParadigm,
  normalizeGradeLevelInput,
  normalizePaperStyleInput,
  normalizeParadigmSelection,
  normalizeSubjectSelection,
  type ParadigmSelection,
  type SubjectSelection
} from "../shared/multiSubjectHelpers.js";

const VALID_SUBJECT_INPUTS = [...SUBJECT_IDS, "auto"] as const;
const VALID_GRADE_LEVEL_INPUTS = [
  "middle",
  "high",
  "university",
  "middle_school",
  "high_school",
  "senior_high",
  "junior_high",
  "college"
] as const;
const VALID_PARADIGM_INPUTS = [
  ...GRADING_PARADIGMS,
  "auto",
  "rubric_keypoint",
  "holistic_banded"
] as const;
const VALID_PAPER_STYLE_INPUTS = [
  ...PAPER_STYLES,
  "plain",
  "diagram_sheet",
  "diagram"
] as const;

export const optionalSubjectSelectionSchema = z
  .string()
  .trim()
  .optional()
  .transform((val, ctx): SubjectSelection | undefined => {
    if (!val) return undefined;
    const normalized = normalizeSubjectSelection(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `不支持的学科参数：${val}（可选：${VALID_SUBJECT_INPUTS.join(" / ")}）`
      });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalGradeLevelSchema = z
  .string()
  .trim()
  .optional()
  .transform((val, ctx): GradeLevel | undefined => {
    if (!val) return undefined;
    const normalized = normalizeGradeLevelInput(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `不支持的学段参数：${val}（可选：${VALID_GRADE_LEVEL_INPUTS.join(" / ")}）`
      });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalParadigmSelectionSchema = z
  .string()
  .trim()
  .optional()
  .transform((val, ctx): ParadigmSelection | undefined => {
    if (!val) return undefined;
    const normalized = normalizeParadigmSelection(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `不支持的评分方式参数：${val}（可选：${VALID_PARADIGM_INPUTS.join(" / ")}）`
      });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalPaperStyleSchema = z
  .string()
  .trim()
  .optional()
  .transform((val, ctx): PaperStyle | undefined => {
    if (!val) return undefined;
    const normalized = normalizePaperStyleInput(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `不支持的答题纸样式参数：${val}（可选：${VALID_PAPER_STYLE_INPUTS.join(" / ")}）`
      });
      return z.NEVER;
    }
    return normalized;
  });

export interface ResolvedStructureMultiSubjectOptions {
  subject?: SubjectId;
  gradeLevel?: GradeLevel;
  gradingParadigm?: GradingParadigm;
  paperStyle?: PaperStyle;
  warnings: string[];
}

/**
 * Resolves optional multi-subject inputs for `/api/rubrics/structure` and batch paper import.
 *
 * Zero-regression guarantee:
 * - When all multi-subject fields are omitted (`undefined`), returns empty options so legacy
 *   clients keep 100% untyped physics default behavior.
 * - When `subject === "auto"`, runs deterministic auto-detection and emits a verification warning.
 */
export function resolveMultiSubjectRequestOptions(input: {
  subject?: SubjectSelection;
  gradeLevel?: GradeLevel;
  gradingParadigm?: ParadigmSelection;
  paperStyle?: PaperStyle;
  questionType: QuestionType;
  questionText?: string;
  referenceText?: string;
  paperTitle?: string;
  sectionTitle?: string;
  fileName?: string;
}): ResolvedStructureMultiSubjectOptions {
  const hasAnyField =
    input.subject !== undefined
    || input.gradeLevel !== undefined
    || input.gradingParadigm !== undefined
    || input.paperStyle !== undefined;

  if (!hasAnyField) {
    return { warnings: [] };
  }

  const warnings: string[] = [];
  let resolvedSubject: SubjectId | undefined;
  let resolvedParadigm: GradingParadigm | undefined;
  let resolvedPaperStyle: PaperStyle | undefined = input.paperStyle;

  if (input.subject === "auto") {
    const detected = detectSubjectAndParadigm({
      questionText: input.questionText,
      referenceText: input.referenceText,
      paperTitle: input.paperTitle,
      sectionTitle: input.sectionTitle,
      fileName: input.fileName,
      questionType: input.questionType
    });
    resolvedSubject = detected.subject;
    if (input.gradingParadigm === undefined || input.gradingParadigm === "auto") {
      resolvedParadigm = detected.gradingParadigm;
    } else {
      resolvedParadigm = input.gradingParadigm;
    }
    if (!resolvedPaperStyle && detected.paperStyle) {
      resolvedPaperStyle = detected.paperStyle;
    }
    if (detected.warning) {
      warnings.push(detected.warning);
    }
  } else {
    resolvedSubject = input.subject;
    if (input.gradingParadigm === "auto") {
      const detected = detectSubjectAndParadigm({
        questionText: input.questionText,
        referenceText: input.referenceText,
        paperTitle: input.paperTitle,
        sectionTitle: input.sectionTitle,
        fileName: input.fileName,
        questionType: input.questionType,
        explicitSubject: resolvedSubject
      });
      resolvedParadigm = detected.gradingParadigm;
      if (!resolvedPaperStyle && detected.paperStyle) {
        resolvedPaperStyle = detected.paperStyle;
      }
    } else {
      resolvedParadigm = input.gradingParadigm;
    }
  }

  return {
    ...(resolvedSubject ? { subject: resolvedSubject } : {}),
    ...(input.gradeLevel ? { gradeLevel: input.gradeLevel } : {}),
    ...(resolvedParadigm ? { gradingParadigm: resolvedParadigm } : {}),
    ...(resolvedPaperStyle ? { paperStyle: resolvedPaperStyle } : {}),
    warnings
  };
}
