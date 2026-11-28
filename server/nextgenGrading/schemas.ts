import { z } from "zod";
import type { GradingParadigm } from "../../shared/types.js";

const DEFAULT_ZERO_BOX: [number, number, number, number] = [0, 0, 0, 0];

const clampNorm = (v: number) => Math.max(0, Math.min(1000, v));

const normalizedBoxSchema = z.tuple([
  z.number().transform(clampNorm),
  z.number().transform(clampNorm),
  z.number().transform(clampNorm),
  z.number().transform(clampNorm)
]);

const namedBoxObjectSchema = z.object({
  xmin: z.number().transform(clampNorm),
  ymin: z.number().transform(clampNorm),
  xmax: z.number().transform(clampNorm),
  ymax: z.number().transform(clampNorm)
});

const aliasBoxObjectSchema = z.object({
  x1: z.number().transform(clampNorm),
  y1: z.number().transform(clampNorm),
  x2: z.number().transform(clampNorm),
  y2: z.number().transform(clampNorm)
});

const nullableBoxToZeroSchema = z
  .union([normalizedBoxSchema, namedBoxObjectSchema, aliasBoxObjectSchema])
  .nullish()
  .transform((v): [number, number, number, number] => {
    if (!v) return DEFAULT_ZERO_BOX;
    if (Array.isArray(v)) return v;
    if ("xmin" in v) return [v.xmin, v.ymin, v.xmax, v.ymax];
    return [v.x1, v.y1, v.x2, v.y2];
  });

const emptyStringFallback = z
  .string()
  .nullish()
  .transform((v) => v ?? "");

const stringArrayFallback = z
  .array(z.string())
  .nullish()
  .transform((v) => v ?? []);

const normalizedConfidenceSchema = z.preprocess((val) => {
  if (typeof val === "number" && Number.isFinite(val) && val > 1 && val <= 100) {
    return val / 100;
  }
  return val;
}, z.number().min(0).max(1)).catch(0.5);

const EMPTY_INK_SEGMENT_VALUES = new Set([
  "",
  "[]",
  "null",
  "none",
  "n/a",
  "无",
  "暂无",
  "未发现"
]);

function fallbackInkSegment(text: string, index: number) {
  return {
    segmentId: `model-segment-${index + 1}`,
    layer: "active",
    text,
    latex: "",
    box: DEFAULT_ZERO_BOX,
    visualNote: "模型将墨迹段落返回为文本，已保留原始观测"
  };
}

function normalizeInkSegmentsInput(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];

  if (Array.isArray(value)) {
    return value.flatMap((item, index) => {
      if (typeof item === "string") return fallbackInkSegment(item, index);
      if (item === null || item === undefined) return [];
      if (typeof item !== "object") return fallbackInkSegment(String(item), index);

      const raw = item as Record<string, unknown>;
      for (const key of ["segments", "items", "data", "values"]) {
        if (key in raw) return normalizeInkSegmentsInput(raw[key]);
      }
      const hasSegmentFields = [
        "segmentId", "id", "layer", "type", "status", "text", "content", "transcription",
        "latex", "formula", "box", "pixelRegion", "normalizedBox", "visualNote", "note"
      ].some((key) => key in raw);
      if (!hasSegmentFields) return [];
      const text = raw.text ?? raw.content ?? raw.transcription ?? "";
      const latex = raw.latex ?? raw.formula ?? "";
      const layer = raw.layer ?? raw.type ?? raw.status;
      const box = raw.box ?? raw.normalizedBox ?? raw.pixelRegion;
      const normalizedBox = Array.isArray(box) && box.length === 4 && box.every((coordinate) => typeof coordinate === "number" && Number.isFinite(coordinate))
        ? box
        : DEFAULT_ZERO_BOX;
      const segmentId = String(raw.segmentId ?? raw.id ?? `model-segment-${index + 1}`).trim();
      return {
        segmentId: segmentId || `model-segment-${index + 1}`,
        layer: typeof layer === "string" ? layer : "marginal_draft",
        text: text === null || text === undefined ? "" : String(text),
        latex: latex === null || latex === undefined ? "" : String(latex),
        box: normalizedBox,
        visualNote: String(raw.visualNote ?? raw.note ?? "")
      };
    });
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (EMPTY_INK_SEGMENT_VALUES.has(trimmed.toLowerCase())) return [];

    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return normalizeInkSegmentsInput(parsed);
      if (parsed && typeof parsed === "object") return normalizeInkSegmentsInput(parsed);
    } catch {
      return [fallbackInkSegment(trimmed, 0)];
    }

    return [fallbackInkSegment(trimmed, 0)];
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["segments", "items", "data", "values"]) {
      if (key in record) return normalizeInkSegmentsInput(record[key]);
    }
    return normalizeInkSegmentsInput([value]);
  }

  return [];
}

const DEFAULT_STRUCTURE_SLOTS = {
  kind: "plain" as const,
  signOrDirection: "",
  primaryValueOrMantissa: "",
  radicandOrNumerator: "",
  exponentOrDenominator: "",
  unit: "",
  diagramObservation: ""
};

const normalizedBoxJsonSchema = {
  type: "array",
  items: { type: "number" },
  minItems: 4,
  maxItems: 4
} as const;

const namedBoxJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["xmin", "ymin", "xmax", "ymax"],
  properties: {
    xmin: { type: "number" },
    ymin: { type: "number" },
    xmax: { type: "number" },
    ymax: { type: "number" }
  }
} as const;

const inkSegmentsJsonSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["layer", "text", "visualNote"],
    properties: {
      layer: {
        type: "string",
        enum: ["active", "struck_out", "overwritten", "marginal_draft", "printed_artifact"]
      },
      text: { type: "string" },
      visualNote: { type: "string" }
    }
  }
} as const;

const directInkSegmentsJsonSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["segmentId", "layer", "text", "visualNote"],
    properties: {
      segmentId: { type: "string" },
      layer: {
        type: "string",
        enum: ["active", "struck_out", "overwritten", "marginal_draft", "printed_artifact"]
      },
      text: { type: "string" },
      visualNote: { type: "string" }
    }
  }
} as const;

function normalizeInkLayer(raw: string): "active" | "struck_out" | "overwritten" | "marginal_draft" | "printed_artifact" {
  const s = raw.trim().toLowerCase();
  if (["active", "active_ink", "handwritten", "handwritten_ink", "student_ink"].includes(s)) return "active";
  if (["struck_out", "crossed_out", "crossed-out", "crossed", "deleted", "deleted_ink"].includes(s)) return "struck_out";
  if (["overwritten", "overwrite", "rewritten"].includes(s)) return "overwritten";
  if (["marginal_draft", "draft", "draft_work", "margin_draft"].includes(s)) return "marginal_draft";
  if (["printed_artifact", "printed", "printed_text", "question_text"].includes(s)) return "printed_artifact";
  return "marginal_draft";
}

function normalizeVisualClarity(raw: unknown): "crystal_clear" | "legible_cursive" | "heavy_alteration" | "severely_degraded" {
  if (typeof raw !== "string") return "legible_cursive";
  const s = raw.trim().toLowerCase();
  if (s === "crystal_clear" || s === "clear" || s === "high") return "crystal_clear";
  if (s === "legible_cursive" || s === "legible" || s === "cursive" || s === "medium" || s === "moderate") return "legible_cursive";
  if (s === "heavy_alteration" || s === "altered" || s === "messy" || s === "struck_out") return "heavy_alteration";
  if (s === "severely_degraded" || s === "illegible" || s === "unreadable" || s === "low" || s === "blurred") return "severely_degraded";
  return "legible_cursive";
}

export const nextgenInkSegmentSchema = z.object({
  segmentId: z.string().trim().min(1).optional().default("seg_1"),
  layer: z.string().transform(normalizeInkLayer),
  text: emptyStringFallback,
  latex: emptyStringFallback,
  box: nullableBoxToZeroSchema,
  visualNote: emptyStringFallback
});

const rawStructureSlotsObjectSchema = z.object({
  kind: z
    .enum(["plain", "radical", "fraction", "scientific_notation", "equation_derivation", "choice_set", "diagram"])
    .catch("plain"),
  signOrDirection: emptyStringFallback,
  primaryValueOrMantissa: emptyStringFallback,
  radicandOrNumerator: emptyStringFallback,
  exponentOrDenominator: emptyStringFallback,
  unit: emptyStringFallback,
  diagramObservation: emptyStringFallback
});

export const nextgenStructureSlotsSchema = rawStructureSlotsObjectSchema
  .nullish()
  .transform((v) => v ?? { ...DEFAULT_STRUCTURE_SLOTS });

export const nextgenBlindRegionSchema = z.object({
  subquestionId: z.string().trim().min(1),
  printedSlotBox: nullableBoxToZeroSchema,
  hasHandwrittenInk: z.boolean().default(false),
  inkBoundingBox: nullableBoxToZeroSchema,
  presence: z.enum(["no_effective_answer", "probable_answer", "confirmed_answer", "unreadable_answer", "image_unreliable"]),
  inkSegments: z.preprocess(normalizeInkSegmentsInput, z.array(nextgenInkSegmentSchema)),
  structureSlots: rawStructureSlotsObjectSchema.nullish(),
  effectiveTranscription: emptyStringFallback,
  ambiguousCandidates: stringArrayFallback,
  visualClarity: z.unknown().transform(normalizeVisualClarity),
  confidence: normalizedConfidenceSchema
}).transform((region) => ({
  ...region,
  structureSlots: region.structureSlots ?? {
    ...DEFAULT_STRUCTURE_SLOTS,
    primaryValueOrMantissa: region.effectiveTranscription.trim()
  }
}));

export const nextgenBlindPerceptionSchema = z.object({
  isSheetEntirelyBlank: z.boolean().default(false),
  regions: z.array(nextgenBlindRegionSchema)
});

export type NextGenBlindPerception = z.infer<typeof nextgenBlindPerceptionSchema>;
export type NextGenBlindRegion = z.infer<typeof nextgenBlindRegionSchema>;

export const nextgenBlindPerceptionJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["isSheetEntirelyBlank", "regions"],
  properties: {
    isSheetEntirelyBlank: { type: "boolean" },
    regions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subquestionId",
          "printedSlotBox",
          "hasHandwrittenInk",
          "inkBoundingBox",
          "presence",
          "inkSegments",
          "effectiveTranscription",
          "ambiguousCandidates",
          "visualClarity",
          "confidence"
        ],
        properties: {
          subquestionId: { type: "string" },
          printedSlotBox: namedBoxJsonSchema,
          hasHandwrittenInk: { type: "boolean" },
          inkBoundingBox: namedBoxJsonSchema,
          presence: {
            type: "string",
            enum: ["no_effective_answer", "probable_answer", "confirmed_answer", "unreadable_answer", "image_unreliable"]
          },
          inkSegments: inkSegmentsJsonSchema,
          effectiveTranscription: { type: "string" },
          ambiguousCandidates: { type: "array", items: { type: "string" } },
          visualClarity: {
            type: "string",
            enum: ["crystal_clear", "legible_cursive", "heavy_alteration", "severely_degraded"]
          },
          confidence: { type: "number" }
        }
      }
    }
  }
} as const;

export const nextgenPointDecisionSchema = z.object({
  pointId: z.string().trim().min(1),
  status: z.enum(["satisfied", "not_satisfied", "not_present", "unreadable"]),
  hasPartialScore: z.boolean().default(false),
  awardedScore: z.number().nonnegative().nullish().transform((v) => v ?? 0),
  evidenceSegmentIds: stringArrayFallback,
  evidenceQuote: emptyStringFallback,
  reason: emptyStringFallback,
  confidence: normalizedConfidenceSchema,
  requiresReview: z.boolean().default(false),
  reviewReason: emptyStringFallback
});

export const nextgenAppliedDeductionSchema = z.object({
  ruleId: z.string().trim().min(1),
  evidenceSegmentIds: stringArrayFallback,
  reason: emptyStringFallback,
  confidence: normalizedConfidenceSchema
});

const DEFAULT_CONSTRAINT_CHECKS = {
  mathematicalEquivalence: "not_applicable" as const,
  significantFigures: "not_required" as const,
  unitAndDirection: "not_required" as const
};

const constraintChecksObjectSchema = z.object({
  mathematicalEquivalence: z.enum(["matched", "mismatched", "uncertain", "not_applicable"]).catch("not_applicable"),
  significantFigures: z.enum(["satisfied", "violated", "not_required", "uncertain"]).catch("not_required"),
  unitAndDirection: z.enum(["satisfied", "violated", "convention_unclear", "not_required"]).catch("not_required")
});

const riskFlagEnum = z.enum(["none", "crop_truncated", "ambiguous_glyph", "alteration_conflict", "illegible_handwriting"]);

const constraintChecksFallback = constraintChecksObjectSchema
  .nullish()
  .transform((v) => v ?? { ...DEFAULT_CONSTRAINT_CHECKS });

const riskFlagsFallback = z
  .array(riskFlagEnum)
  .nullish()
  .transform((arr): Array<z.infer<typeof riskFlagEnum>> => (!arr || arr.length === 0 ? ["none"] : arr));

const pointDecisionsFallback = z
  .array(nextgenPointDecisionSchema)
  .nullish()
  .transform((v) => v ?? []);

const appliedDeductionsFallback = z
  .array(nextgenAppliedDeductionSchema)
  .nullish()
  .transform((v) => v ?? []);

export const nextgenBandAssessmentSchema = z.object({
  selectedBandId: emptyStringFallback,
  estimatedWordCount: z.number().nonnegative().nullish().transform((v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)),
  missingTitle: z.boolean().nullish().transform((v) => (typeof v === "boolean" ? v : undefined)),
  typoCount: z.number().nonnegative().nullish().transform((v) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined)),
  offTopic: z.boolean().nullish().transform((v) => (typeof v === "boolean" ? v : undefined)),
  offTopicSeverity: z.enum(["none", "partial", "severe"]).nullish().transform((v) => v ?? undefined),
  thesisSummary: emptyStringFallback,
  structureOutline: emptyStringFallback,
  highlightQuotes: stringArrayFallback
});

export type NextGenBandAssessment = z.infer<typeof nextgenBandAssessmentSchema>;

const bandAssessmentJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "selectedBandId",
    "estimatedWordCount",
    "missingTitle",
    "typoCount",
    "offTopic",
    "offTopicSeverity",
    "thesisSummary",
    "structureOutline",
    "highlightQuotes"
  ],
  properties: {
    selectedBandId: { type: "string" },
    estimatedWordCount: { type: "number" },
    missingTitle: { type: "boolean" },
    typoCount: { type: "number" },
    offTopic: { type: "boolean" },
    offTopicSeverity: { type: "string", enum: ["none", "partial", "severe"] },
    thesisSummary: { type: "string" },
    structureOutline: { type: "string" },
    highlightQuotes: { type: "array", items: { type: "string" } }
  }
} as const;

const optionalBandAssessmentSchema = nextgenBandAssessmentSchema
  .nullable()
  .transform((v) => v ?? undefined)
  .optional();

export const nextgenSubquestionEvaluationSchema = z.object({
  subquestionId: z.string().trim().min(1),
  cropObservedAnswer: emptyStringFallback,
  agreesWithStage1Blind: z.boolean().default(true),
  stage1OverrideEvidence: emptyStringFallback,
  referencedActiveSegmentIds: stringArrayFallback,
  finalAnswerStatus: z.enum(["correct", "incorrect", "missing", "uncertain"]),
  constraintChecks: constraintChecksFallback,
  riskFlags: riskFlagsFallback,
  reason: emptyStringFallback,
  confidence: normalizedConfidenceSchema,
  pointDecisions: pointDecisionsFallback,
  appliedDeductions: appliedDeductionsFallback,
  bandAssessment: optionalBandAssessmentSchema
});

export const nextgenRubricEvaluationSchema = z.object({
  evaluations: z.array(nextgenSubquestionEvaluationSchema)
});

export type NextGenRubricEvaluation = z.infer<typeof nextgenRubricEvaluationSchema>;
export type NextGenSubquestionEvaluation = z.infer<typeof nextgenSubquestionEvaluationSchema>;

const constraintChecksJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["mathematicalEquivalence", "significantFigures", "unitAndDirection"],
  properties: {
    mathematicalEquivalence: {
      type: "string",
      enum: ["matched", "mismatched", "uncertain", "not_applicable"]
    },
    significantFigures: {
      type: "string",
      enum: ["satisfied", "violated", "not_required", "uncertain"]
    },
    unitAndDirection: {
      type: "string",
      enum: ["satisfied", "violated", "convention_unclear", "not_required"]
    }
  }
} as const;

const riskFlagsJsonSchema = {
  type: "array",
  minItems: 1,
  items: {
    type: "string",
    enum: ["none", "crop_truncated", "ambiguous_glyph", "alteration_conflict", "illegible_handwriting"]
  }
} as const;

const pointDecisionsJsonSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: [
      "pointId",
      "status",
      "hasPartialScore",
      "awardedScore",
      "evidenceSegmentIds",
      "evidenceQuote",
      "reason",
      "confidence",
      "requiresReview",
      "reviewReason"
    ],
    properties: {
      pointId: { type: "string" },
      status: {
        type: "string",
        enum: ["satisfied", "not_satisfied", "not_present", "unreadable"]
      },
      hasPartialScore: { type: "boolean" },
      awardedScore: { type: "number" },
      evidenceSegmentIds: { type: "array", items: { type: "string" } },
      evidenceQuote: { type: "string" },
      reason: { type: "string" },
      confidence: { type: "number" },
      requiresReview: { type: "boolean" },
      reviewReason: { type: "string" }
    }
  }
} as const;

const appliedDeductionsJsonSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["ruleId", "evidenceSegmentIds", "reason", "confidence"],
    properties: {
      ruleId: { type: "string" },
      evidenceSegmentIds: { type: "array", items: { type: "string" } },
      reason: { type: "string" },
      confidence: { type: "number" }
    }
  }
} as const;

export const nextgenRubricEvaluationJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["evaluations"],
  properties: {
    evaluations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subquestionId",
          "cropObservedAnswer",
          "agreesWithStage1Blind",
          "stage1OverrideEvidence",
          "referencedActiveSegmentIds",
          "finalAnswerStatus",
          "constraintChecks",
          "riskFlags",
          "reason",
          "confidence",
          "pointDecisions",
          "appliedDeductions"
        ],
        properties: {
          subquestionId: { type: "string" },
          cropObservedAnswer: { type: "string" },
          agreesWithStage1Blind: { type: "boolean" },
          stage1OverrideEvidence: { type: "string" },
          referencedActiveSegmentIds: { type: "array", items: { type: "string" } },
          finalAnswerStatus: {
            type: "string",
            enum: ["correct", "incorrect", "missing", "uncertain"]
          },
          constraintChecks: constraintChecksJsonSchema,
          riskFlags: riskFlagsJsonSchema,
          reason: { type: "string" },
          confidence: { type: "number" },
          pointDecisions: pointDecisionsJsonSchema,
          appliedDeductions: appliedDeductionsJsonSchema
        }
      }
    }
  }
} as const;

export const nextgenDirectSubquestionEvaluationSchema = z.object({
  subquestionId: z.string().trim().min(1),
  printedSlotBox: nullableBoxToZeroSchema,
  hasHandwrittenInk: z.boolean().default(false),
  inkBoundingBox: nullableBoxToZeroSchema,
  presence: z.enum(["no_effective_answer", "probable_answer", "confirmed_answer", "unreadable_answer", "image_unreliable"]),
  inkSegments: z.preprocess(normalizeInkSegmentsInput, z.array(nextgenInkSegmentSchema)),
  observedAnswer: emptyStringFallback,
  ambiguousCandidates: stringArrayFallback,
  visualClarity: z.unknown().transform(normalizeVisualClarity),
  finalAnswerStatus: z.enum(["correct", "incorrect", "missing", "uncertain"]),
  constraintChecks: constraintChecksFallback,
  riskFlags: riskFlagsFallback,
  reason: emptyStringFallback,
  confidence: normalizedConfidenceSchema,
  pointDecisions: pointDecisionsFallback,
  appliedDeductions: appliedDeductionsFallback,
  bandAssessment: optionalBandAssessmentSchema
});

export const nextgenDirectEvaluationSchema = z.object({
  isSheetEntirelyBlank: z.boolean().default(false),
  evaluations: z.array(nextgenDirectSubquestionEvaluationSchema)
});

export type NextGenDirectSubquestionEvaluation = z.infer<typeof nextgenDirectSubquestionEvaluationSchema>;
export type NextGenDirectEvaluation = z.infer<typeof nextgenDirectEvaluationSchema>;

export const nextgenDirectEvaluationJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["isSheetEntirelyBlank", "evaluations"],
  properties: {
    isSheetEntirelyBlank: { type: "boolean" },
    evaluations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subquestionId",
          "printedSlotBox",
          "hasHandwrittenInk",
          "inkBoundingBox",
          "presence",
          "inkSegments",
          "observedAnswer",
          "ambiguousCandidates",
          "visualClarity",
          "finalAnswerStatus",
          "constraintChecks",
          "riskFlags",
          "reason",
          "confidence",
          "pointDecisions",
          "appliedDeductions"
        ],
        properties: {
          subquestionId: { type: "string" },
          printedSlotBox: namedBoxJsonSchema,
          hasHandwrittenInk: { type: "boolean" },
          inkBoundingBox: namedBoxJsonSchema,
          presence: {
            type: "string",
            enum: ["no_effective_answer", "probable_answer", "confirmed_answer", "unreadable_answer", "image_unreliable"]
          },
          inkSegments: directInkSegmentsJsonSchema,
          observedAnswer: { type: "string" },
          ambiguousCandidates: { type: "array", items: { type: "string" } },
          visualClarity: {
            type: "string",
            enum: ["crystal_clear", "legible_cursive", "heavy_alteration", "severely_degraded"]
          },
          finalAnswerStatus: {
            type: "string",
            enum: ["correct", "incorrect", "missing", "uncertain"]
          },
          constraintChecks: constraintChecksJsonSchema,
          riskFlags: riskFlagsJsonSchema,
          reason: { type: "string" },
          confidence: { type: "number" },
          pointDecisions: pointDecisionsJsonSchema,
          appliedDeductions: appliedDeductionsJsonSchema
        }
      }
    }
  }
} as const;

export const nextgenCharacterForensicSchema = z.object({
  glyphPosition: z.number().int().min(1).catch(1),
  hasProtrudingStrikeLine: z.boolean().default(false),
  strikeDirection: z
    .enum(["none", "diagonal_tl_br", "diagonal_tr_bl", "horizontal", "vertical", "scribble"])
    .catch("none"),
  matchesSameStudentBaseline: z.boolean().default(false),
  underlyingGlyph: emptyStringFallback,
  verdict: z.enum(["active", "struck_out", "overwritten", "noise"]).catch("active")
});

export type NextGenCharacterForensic = z.infer<typeof nextgenCharacterForensicSchema>;

export const nextgenConflictArbiterItemSchema = z.object({
  subquestionId: z.string().trim().min(1),
  characterForensics: z.array(nextgenCharacterForensicSchema).nullish().transform((v) => v ?? []),
  resolvedExpression: emptyStringFallback,
  confirmedActiveSegmentIds: stringArrayFallback,
  finalAnswerStatus: z.enum(["correct", "incorrect", "missing", "uncertain"]),
  constraintChecks: constraintChecksFallback,
  visualForensicSummary: emptyStringFallback,
  confidence: normalizedConfidenceSchema,
  requiresHumanReview: z.boolean().default(false),
  reviewReason: emptyStringFallback,
  pointDecisions: pointDecisionsFallback,
  appliedDeductions: appliedDeductionsFallback,
  bandAssessment: optionalBandAssessmentSchema
});

export const nextgenConflictArbiterSchema = z.object({
  resolutions: z.array(nextgenConflictArbiterItemSchema)
});

export type NextGenConflictArbiter = z.infer<typeof nextgenConflictArbiterSchema>;
export type NextGenConflictArbiterItem = z.infer<typeof nextgenConflictArbiterItemSchema>;

export const nextgenConflictArbiterJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["resolutions"],
  properties: {
    resolutions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subquestionId",
          "characterForensics",
          "resolvedExpression",
          "confirmedActiveSegmentIds",
          "finalAnswerStatus",
          "constraintChecks",
          "visualForensicSummary",
          "confidence",
          "requiresHumanReview",
          "reviewReason",
          "pointDecisions",
          "appliedDeductions"
        ],
        properties: {
          subquestionId: { type: "string" },
          characterForensics: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: [
                "glyphPosition",
                "hasProtrudingStrikeLine",
                "strikeDirection",
                "matchesSameStudentBaseline",
                "underlyingGlyph",
                "verdict"
              ],
              properties: {
                glyphPosition: { type: "number" },
                hasProtrudingStrikeLine: { type: "boolean" },
                strikeDirection: {
                  type: "string",
                  enum: ["none", "diagonal_tl_br", "diagonal_tr_bl", "horizontal", "vertical", "scribble"]
                },
                matchesSameStudentBaseline: { type: "boolean" },
                underlyingGlyph: { type: "string" },
                verdict: {
                  type: "string",
                  enum: ["active", "struck_out", "overwritten", "noise"]
                }
              }
            }
          },
          resolvedExpression: { type: "string" },
          confirmedActiveSegmentIds: { type: "array", items: { type: "string" } },
          finalAnswerStatus: {
            type: "string",
            enum: ["correct", "incorrect", "missing", "uncertain"]
          },
          constraintChecks: constraintChecksJsonSchema,
          visualForensicSummary: { type: "string" },
          confidence: { type: "number" },
          requiresHumanReview: { type: "boolean" },
          reviewReason: { type: "string" },
          pointDecisions: nextgenRubricEvaluationJsonSchema.properties.evaluations.items.properties.pointDecisions,
          appliedDeductions: appliedDeductionsJsonSchema
        }
      }
    }
  }
} as const;

export function buildNextGenRubricEvaluationJsonSchema(paradigm?: GradingParadigm): Record<string, unknown> {
  if (paradigm !== "rubric_band_essay") {
    return nextgenRubricEvaluationJsonSchema;
  }
  const baseItem = nextgenRubricEvaluationJsonSchema.properties.evaluations.items;
  return {
    ...nextgenRubricEvaluationJsonSchema,
    properties: {
      evaluations: {
        type: "array",
        items: {
          ...baseItem,
          required: [...baseItem.required, "bandAssessment"],
          properties: {
            ...baseItem.properties,
            bandAssessment: bandAssessmentJsonSchema
          }
        }
      }
    }
  };
}

export function buildNextGenDirectEvaluationJsonSchema(paradigm?: GradingParadigm): Record<string, unknown> {
  if (paradigm !== "rubric_band_essay") {
    return nextgenDirectEvaluationJsonSchema;
  }
  const baseItem = nextgenDirectEvaluationJsonSchema.properties.evaluations.items;
  return {
    ...nextgenDirectEvaluationJsonSchema,
    properties: {
      ...nextgenDirectEvaluationJsonSchema.properties,
      evaluations: {
        type: "array",
        items: {
          ...baseItem,
          required: [...baseItem.required, "bandAssessment"],
          properties: {
            ...baseItem.properties,
            bandAssessment: bandAssessmentJsonSchema
          }
        }
      }
    }
  };
}

export function buildNextGenConflictArbiterJsonSchema(paradigm?: GradingParadigm): Record<string, unknown> {
  if (paradigm !== "rubric_band_essay") {
    return nextgenConflictArbiterJsonSchema;
  }
  const baseItem = nextgenConflictArbiterJsonSchema.properties.resolutions.items;
  return {
    ...nextgenConflictArbiterJsonSchema,
    properties: {
      resolutions: {
        type: "array",
        items: {
          ...baseItem,
          required: [...baseItem.required, "bandAssessment"],
          properties: {
            ...baseItem.properties,
            bandAssessment: bandAssessmentJsonSchema
          }
        }
      }
    }
  };
}
