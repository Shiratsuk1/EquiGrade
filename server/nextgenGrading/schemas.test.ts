import { describe, expect, it } from "vitest";
import { validateStrictJsonSchema } from "../agyAcpClient.js";
import {
  nextgenBlindPerceptionJsonSchema,
  nextgenBlindPerceptionSchema,
  nextgenConflictArbiterJsonSchema,
  nextgenConflictArbiterSchema,
  nextgenDirectEvaluationJsonSchema,
  nextgenDirectEvaluationSchema,
  nextgenInkSegmentSchema,
  nextgenRubricEvaluationJsonSchema,
  nextgenRubricEvaluationSchema
} from "./schemas.js";

const baseRegion = {
  subquestionId: "1",
  printedSlotBox: [0, 0, 0, 0],
  hasHandwrittenInk: false,
  inkBoundingBox: [0, 0, 0, 0],
  presence: "no_effective_answer",
  structureSlots: {
    kind: "plain",
    signOrDirection: "",
    primaryValueOrMantissa: "",
    radicandOrNumerator: "",
    exponentOrDenominator: "",
    unit: "",
    diagramObservation: ""
  },
  effectiveTranscription: "",
  ambiguousCandidates: [],
  visualClarity: "legible_cursive",
  confidence: 0.9
};

function parseRegion(inkSegments: unknown) {
  return nextgenBlindPerceptionSchema.parse({
    isSheetEntirelyBlank: false,
    regions: [{ ...baseRegion, inkSegments }]
  }).regions[0];
}

describe("NextGen blind perception provider normalization", () => {
  it("treats Gemini empty-string inkSegments as an empty list", () => {
    expect(parseRegion("").inkSegments).toEqual([]);
    expect(parseRegion("[]").inkSegments).toEqual([]);
  });

  it("parses a serialized segment list without discarding the segments", () => {
    const region = parseRegion(JSON.stringify([
      {
        segmentId: "s1",
        layer: "active",
        text: "v=at",
        latex: "v=at",
        box: [0, 0, 0, 0],
        visualNote: ""
      }
    ]));

    expect(region.inkSegments).toHaveLength(1);
    expect(region.inkSegments[0]?.text).toBe("v=at");
  });

  it("retains a non-empty plain-text segment as auditable active ink", () => {
    const region = parseRegion("学生写有公式，但未形成最终答案");

    expect(region.inkSegments).toHaveLength(1);
    expect(region.inkSegments[0]?.layer).toBe("active");
    expect(region.inkSegments[0]?.text).toBe("学生写有公式，但未形成最终答案");
  });

  it("normalizes Gemini segment aliases and treats unclassified ink conservatively", () => {
    const region = parseRegion([{
      id: "s1",
      type: "handwritten",
      content: "F=ma",
      formula: "F=ma",
      normalizedBox: [10, 20, 30, 40]
    }]);

    expect(region.inkSegments).toEqual([expect.objectContaining({
      segmentId: "s1",
      layer: "active",
      text: "F=ma",
      latex: "F=ma",
      box: [10, 20, 30, 40]
    })]);

    expect(parseRegion([{ text: "x=1" }]).inkSegments[0]?.layer).toBe("marginal_draft");
    expect(parseRegion([{ segmentId: "s2", layer: "uncategorized", text: "x=1" }]).inkSegments[0]?.layer).toBe("marginal_draft");
    expect(parseRegion([{}]).inkSegments).toEqual([]);
  });

  it("parses named {xmin,ymin,xmax,ymax} boxes alongside legacy array boxes and supports Stage 3 characterForensics", () => {
    const parsedBlind = nextgenBlindPerceptionSchema.parse({
      isSheetEntirelyBlank: false,
      regions: [
        {
          ...baseRegion,
          subquestionId: "1",
          printedSlotBox: { xmin: -20, ymin: 45, xmax: 320, ymax: 120 },
          inkBoundingBox: { xmin: 110, ymin: 50, xmax: 1050, ymax: 110 },
          inkSegments: []
        },
        {
          ...baseRegion,
          subquestionId: "2",
          printedSlotBox: [30, 720, 210, 790],
          inkBoundingBox: [75, 725, 140, 775],
          inkSegments: []
        }
      ]
    });

    expect(parsedBlind.regions[0]?.printedSlotBox).toEqual([0, 45, 320, 120]);
    expect(parsedBlind.regions[0]?.inkBoundingBox).toEqual([110, 50, 1000, 110]);
    expect(parsedBlind.regions[1]?.printedSlotBox).toEqual([30, 720, 210, 790]);

    const arbiterWithForensics = nextgenConflictArbiterSchema.parse({
      resolutions: [
        {
          subquestionId: "1",
          characterForensics: [
            {
              glyphPosition: 1,
              hasProtrudingStrikeLine: false,
              strikeDirection: "none",
              matchesSameStudentBaseline: true,
              underlyingGlyph: "A",
              verdict: "active"
            },
            {
              glyphPosition: 2,
              hasProtrudingStrikeLine: true,
              strikeDirection: "diagonal_tl_br",
              matchesSameStudentBaseline: false,
              underlyingGlyph: "B",
              verdict: "struck_out"
            }
          ],
          resolvedExpression: "A",
          confirmedActiveSegmentIds: ["1"],
          finalAnswerStatus: "incorrect",
          visualForensicSummary: "第二字母被左上至右下斜线划除",
          confidence: 0.96,
          requiresHumanReview: false,
          reviewReason: "",
          pointDecisions: []
        },
        {
          subquestionId: "2",
          resolvedExpression: "20",
          confirmedActiveSegmentIds: ["1"],
          finalAnswerStatus: "correct",
          visualForensicSummary: "清晰无划除",
          confidence: 0.99,
          requiresHumanReview: false,
          reviewReason: "",
          pointDecisions: []
        }
      ]
    });

    expect(arbiterWithForensics.resolutions[0]?.characterForensics).toHaveLength(2);
    expect(arbiterWithForensics.resolutions[0]?.characterForensics[1]?.verdict).toBe("struck_out");
    expect(arbiterWithForensics.resolutions[1]?.characterForensics).toEqual([]);
  });

  it("parses compact NextGen schemas omitting box, latex, segmentId, structureSlots, and constraintChecks", () => {
    const compactBlind = nextgenBlindPerceptionSchema.parse({
      isSheetEntirelyBlank: false,
      regions: [
        {
          subquestionId: "sub_1",
          printedSlotBox: { xmin: 112, ymin: 100, xmax: 288, ymax: 780 },
          hasHandwrittenInk: true,
          inkBoundingBox: { xmin: 155, ymin: 165, xmax: 237, ymax: 855 },
          presence: "confirmed_answer",
          inkSegments: [
            { layer: "active", text: "BD", visualNote: "清晰大写字母" }
          ],
          effectiveTranscription: "BD",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.96
        }
      ]
    });

    const reg = compactBlind.regions[0]!;
    expect(reg.inkSegments[0]?.segmentId).toBe("model-segment-1");
    expect(reg.inkSegments[0]?.box).toEqual([0, 0, 0, 0]);
    expect(reg.inkSegments[0]?.latex).toBe("");
    expect(reg.structureSlots.primaryValueOrMantissa).toBe("BD");
  });

  it("satisfies both strict ACP JSON Schema and Zod v4 parser on all four NextGen wire contracts", () => {
    const blindWirePayload = {
      isSheetEntirelyBlank: false,
      regions: [
        {
          subquestionId: "sub_1",
          printedSlotBox: { xmin: 100, ymin: 120, xmax: 300, ymax: 780 },
          hasHandwrittenInk: true,
          inkBoundingBox: { xmin: 140, ymin: 160, xmax: 230, ymax: 740 },
          presence: "confirmed_answer",
          inkSegments: [{ layer: "active", text: "BD", visualNote: "手写清晰" }],
          effectiveTranscription: "BD",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.96
        }
      ]
    };
    expect(validateStrictJsonSchema(blindWirePayload, nextgenBlindPerceptionJsonSchema)).toEqual([]);
    expect(nextgenBlindPerceptionSchema.parse(blindWirePayload).regions[0]?.structureSlots.primaryValueOrMantissa).toBe("BD");

    const directWirePayload = {
      isSheetEntirelyBlank: false,
      evaluations: [
        {
          subquestionId: "sub_1",
          printedSlotBox: { xmin: 100, ymin: 120, xmax: 300, ymax: 780 },
          hasHandwrittenInk: true,
          inkBoundingBox: { xmin: 140, ymin: 160, xmax: 230, ymax: 740 },
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "S1", layer: "active", text: "BD", visualNote: "手写清晰" }],
          observedAnswer: "BD",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          finalAnswerStatus: "correct",
          constraintChecks: {
            mathematicalEquivalence: "matched",
            significantFigures: "not_required",
            unitAndDirection: "not_required"
          },
          riskFlags: ["none"],
          reason: "作答与参考答案完全一致",
          confidence: 0.97,
          pointDecisions: [],
          appliedDeductions: []
        }
      ]
    };
    expect(validateStrictJsonSchema(directWirePayload, nextgenDirectEvaluationJsonSchema)).toEqual([]);
    const parsedDirect = nextgenDirectEvaluationSchema.parse(directWirePayload);
    expect(parsedDirect.evaluations[0]?.inkSegments[0]?.segmentId).toBe("S1");
    expect(parsedDirect.evaluations[0]?.constraintChecks).toEqual({
      mathematicalEquivalence: "matched",
      significantFigures: "not_required",
      unitAndDirection: "not_required"
    });
    expect(parsedDirect.evaluations[0]?.appliedDeductions).toEqual([]);

    const extraFieldDirectPayload = {
      ...directWirePayload,
      evaluations: [
        {
          ...directWirePayload.evaluations[0]!,
          unexpectedExtraField: true
        }
      ]
    };
    expect(validateStrictJsonSchema(extraFieldDirectPayload, nextgenDirectEvaluationJsonSchema).length).toBeGreaterThan(0);

    const judgeWirePayload = {
      evaluations: [
        {
          subquestionId: "sub_1",
          cropObservedAnswer: "15",
          agreesWithStage1Blind: true,
          stage1OverrideEvidence: "",
          referencedActiveSegmentIds: ["model-segment-1"],
          finalAnswerStatus: "correct",
          constraintChecks: {
            mathematicalEquivalence: "matched",
            significantFigures: "satisfied",
            unitAndDirection: "not_required"
          },
          riskFlags: ["none"],
          reason: "有效数字与答案均正确",
          confidence: 0.95,
          pointDecisions: [],
          appliedDeductions: []
        }
      ]
    };
    expect(validateStrictJsonSchema(judgeWirePayload, nextgenRubricEvaluationJsonSchema)).toEqual([]);
    expect(nextgenRubricEvaluationSchema.parse(judgeWirePayload).evaluations[0]?.subquestionId).toBe("sub_1");

    const arbiterWirePayload = {
      resolutions: [
        {
          subquestionId: "sub_2",
          characterForensics: [
            {
              glyphPosition: 1,
              hasProtrudingStrikeLine: false,
              strikeDirection: "none",
              matchesSameStudentBaseline: true,
              underlyingGlyph: "15",
              verdict: "active"
            }
          ],
          resolvedExpression: "15",
          confirmedActiveSegmentIds: ["model-segment-1"],
          finalAnswerStatus: "correct",
          constraintChecks: {
            mathematicalEquivalence: "matched",
            significantFigures: "satisfied",
            unitAndDirection: "not_required"
          },
          visualForensicSummary: "清晰有效数字",
          confidence: 0.96,
          requiresHumanReview: false,
          reviewReason: "",
          pointDecisions: [],
          appliedDeductions: []
        }
      ]
    };
    expect(validateStrictJsonSchema(arbiterWirePayload, nextgenConflictArbiterJsonSchema)).toEqual([]);
    const parsedArbiter = nextgenConflictArbiterSchema.parse(arbiterWirePayload);
    expect(parsedArbiter.resolutions[0]?.resolvedExpression).toBe("15");
    expect(parsedArbiter.resolutions[0]?.constraintChecks.significantFigures).toBe("satisfied");
    expect(parsedArbiter.resolutions[0]?.appliedDeductions).toEqual([]);

    // Percentage confidence normalization (95 -> 0.95) and conservative fallback (0.5) on invalid values
    const normalizedConf = nextgenBlindPerceptionSchema.parse({
      isSheetEntirelyBlank: false,
      regions: [
        { ...baseRegion, subquestionId: "1", inkSegments: [], confidence: 95 },
        { ...baseRegion, subquestionId: "2", inkSegments: [], confidence: 150 }
      ]
    });
    expect(normalizedConf.regions[0]?.confidence).toBeCloseTo(0.95, 6);
    expect(normalizedConf.regions[1]?.confidence).toBe(0.5);

    const standaloneSegment = nextgenInkSegmentSchema.parse({
      layer: "active",
      text: "BD",
      visualNote: "无涂改"
    });
    expect(standaloneSegment).toEqual({
      segmentId: "seg_1",
      layer: "active",
      text: "BD",
      latex: "",
      box: [0, 0, 0, 0],
      visualNote: "无涂改"
    });
  });
});
