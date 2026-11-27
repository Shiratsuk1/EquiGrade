import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../shared/types.js";
import {
  detectTeacherReviewTriggers,
  isSheetConfirmedBlankByStage1,
  reconcileNextGenGrading
} from "./inkReconciler.js";
import type { NextGenBlindRegion, NextGenDirectSubquestionEvaluation, NextGenSubquestionEvaluation } from "./schemas.js";

const sq2: SubquestionRubric = {
  id: "2",
  title: "(2)",
  maxScore: 2,
  finalAnswerPolicy: "full_credit",
  finalAnswers: [{ expression: "4" }],
  scorePoints: [{ id: "P2", title: "(2)", description: "", score: 2, type: "result", expected: "4" }],
  deductions: []
};

const sampleRubric: Rubric = {
  title: "测试小题",
  recognizedQuestionText: "填空",
  version: 1,
  status: "locked",
  questionType: "small",
  totalScore: 2,
  warnings: [],
  subquestions: [sq2]
};

function emptySlots() {
  return {
    kind: "plain" as const,
    signOrDirection: "",
    primaryValueOrMantissa: "",
    radicandOrNumerator: "",
    exponentOrDenominator: "",
    unit: "",
    diagramObservation: ""
  };
}

describe("NextGen inkReconciler", () => {
  it("requests S3 only for uncertainty and risks reported by the grading model", () => {
    const teacher: NextGenDirectSubquestionEvaluation = {
      subquestionId: "2",
      printedSlotBox: [0, 0, 150, 150],
      inkBoundingBox: [0, 0, 150, 150],
      hasHandwrittenInk: true,
      presence: "confirmed_answer",
      visualClarity: "crystal_clear",
      reason: "物理含义等价",
      constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "satisfied" },
      appliedDeductions: [],
      finalAnswerStatus: "correct",
      confidence: 0.74,
      riskFlags: ["none"],
      observedAnswer: "v_B = -v_0/7（向左）, v_C = 4v_0/7（向右）, 不会发生第二次碰撞",
      ambiguousCandidates: ["v_C = 4v_0/7"],
      inkSegments: [{ segmentId: "S8", layer: "struck_out", text: "已划除的草稿", latex: "", box: [0, 0, 0, 0], visualNote: "清晰" }],
      pointDecisions: []
    };
    expect(detectTeacherReviewTriggers(teacher, "large")).toEqual([]);
    expect(detectTeacherReviewTriggers(undefined, "large")).toEqual([]);
    expect(detectTeacherReviewTriggers({ ...teacher, finalAnswerStatus: "uncertain" }, "large"))
      .toEqual(["judge_uncertain_or_risk"]);
    expect(detectTeacherReviewTriggers({ ...teacher, riskFlags: ["crop_truncated"] }, "large"))
      .toEqual(["crop_truncation"]);
  });

  it("never treats empty regions [] or struck-out student ink as a blank sheet", () => {
    // Localization failure (`regions: []`) must return false!
    expect(
      isSheetConfirmedBlankByStage1(sampleRubric, {
        isSheetEntirelyBlank: true,
        regions: []
      })
    ).toBe(false);

    // Sheet where student wrote "40" and crossed it out is NOT a blank fast-exit sheet
    expect(
      isSheetConfirmedBlankByStage1(sampleRubric, {
        isSheetEntirelyBlank: false,
        regions: [{
          subquestionId: "2",
          printedSlotBox: [300, 100, 600, 900],
          hasHandwrittenInk: true,
          inkBoundingBox: [340, 200, 480, 800],
          presence: "no_effective_answer",
          inkSegments: [{
            segmentId: "s_del",
            layer: "struck_out",
            text: "40",
            latex: "40",
            box: [340, 200, 480, 800],
            visualNote: "横线划除"
          }],
          structureSlots: emptySlots(),
          effectiveTranscription: "",
          ambiguousCandidates: [],
          visualClarity: "heavy_alteration",
          confidence: 0.9
        }]
      })
    ).toBe(false);

    // Genuine untouched blank sheet with only printed underline artifact returns true
    expect(
      isSheetConfirmedBlankByStage1(sampleRubric, {
        isSheetEntirelyBlank: true,
        regions: [{
          subquestionId: "2",
          printedSlotBox: [300, 100, 600, 900],
          hasHandwrittenInk: false,
          inkBoundingBox: [0, 0, 0, 0],
          presence: "no_effective_answer",
          inkSegments: [{
            segmentId: "p1",
            layer: "printed_artifact",
            text: "(2) ____",
            latex: "",
            box: [300, 750, 600, 820],
            visualNote: "印刷下划线"
          }],
          structureSlots: emptySlots(),
          effectiveTranscription: "",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.99
        }]
      })
    ).toBe(true);
  });

  it("maps [0,0,0,0] segments onto inkRowBands", () => {
    const sqLarge: SubquestionRubric = {
      id: "1",
      title: "第(1)问",
      maxScore: 5,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "\\frac{mg}{q}" }],
      scorePoints: [{ id: "P1", title: "结果", description: "", score: 5, type: "result", expected: "mg/q" }],
      deductions: []
    };
    const largeRubricOne: Rubric = {
      title: "大题测试",
      recognizedQuestionText: "求 E",
      version: 1,
      status: "locked",
      questionType: "large",
      totalScore: 5,
      warnings: [],
      subquestions: [sqLarge]
    };
    const region: NextGenBlindRegion = {
      subquestionId: "1",
      printedSlotBox: [50, 100, 500, 450],
      hasHandwrittenInk: true,
      inkBoundingBox: [50, 100, 500, 450],
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "l1", layer: "active", text: "qE = mg", latex: "qE=mg", box: [0, 0, 0, 0], visualNote: "" },
        { segmentId: "l2", layer: "active", text: "解得场强 E = mg/q（方向竖直向上）", latex: "E=\\frac{mg}{q}", box: [0, 0, 0, 0], visualNote: "" }
      ],
      structureSlots: emptySlots(),
      effectiveTranscription: "E=\\frac{mg}{q}（方向竖直向上）",
      ambiguousCandidates: [],
      visualClarity: "crystal_clear",
      confidence: 0.96
    };
    const stage2Eval: NextGenSubquestionEvaluation = {
      subquestionId: "1",
      cropObservedAnswer: "\\frac{mg}{q}",
      agreesWithStage1Blind: true,
      stage1OverrideEvidence: "",
      referencedActiveSegmentIds: ["l2"],
      finalAnswerStatus: "correct",
      constraintChecks: {
        mathematicalEquivalence: "matched",
        significantFigures: "not_required",
        unitAndDirection: "satisfied"
      },
      riskFlags: ["none"],
      reason: "结果与方向均正确",
      confidence: 0.98,
      pointDecisions: [
        { pointId: "P1", status: "satisfied", hasPartialScore: false, awardedScore: 5, evidenceSegmentIds: ["l2"], evidenceQuote: "E=mg/q", reason: "正确", confidence: 0.98, requiresReview: false, reviewReason: "" }
      ],
      appliedDeductions: []
    };

    const reconciled = reconcileNextGenGrading({
      rubric: largeRubricOne,
      imageWidth: 1000,
      imageHeight: 800,
      blindPerception: { isSheetEntirelyBlank: false, regions: [region] },
      crops: new Map([
        [
          "1",
          {
            subquestionId: "1",
            title: "第(1)问",
            cropAudit: {
              subquestionId: "1",
              title: "第(1)问",
              artifactFileName: "nextgen-crop-1.webp",
              sourceBox: [50, 100, 500, 450] as [number, number, number, number],
              usedBatchPriorFallback: false,
              pixelBox: { left: 50, top: 80, width: 450, height: 280 },
              upscaleFactor: 1,
              outputWidth: 450,
              outputHeight: 280
            },
            cropBuffer: Buffer.alloc(0),
            cropImage: { mimeType: "image/webp", base64: "" },
            inkRowBands: [
              [60, 110, 260, 32],
              [60, 210, 340, 36]
            ]
          }
        ]
      ]),
      stage2Map: new Map([["1", stage2Eval]]),
      conflictsBySubquestion: new Map([["1", []]]),
      stage3Map: new Map()
    });

    expect(reconciled.evidence.lines).toHaveLength(2);
    expect(reconciled.evidence.lines[0]?.region).toEqual([60, 110, 260, 32]);
    expect(reconciled.evidence.lines[1]?.region).toEqual([60, 210, 340, 36]);
  });

  it("does not resurrect Stage 1 transcription after the teacher confirms a missing answer", () => {
    const sub21Region: NextGenBlindRegion = {
      subquestionId: "2",
      printedSlotBox: [340, 50, 510, 760],
      hasHandwrittenInk: true,
      inkBoundingBox: [340, 50, 510, 760],
      presence: "probable_answer",
      inkSegments: [
        { segmentId: "seg_2_1", layer: "active", text: "13", latex: "13", box: [0, 0, 0, 0], visualNote: "中部斜笔穿插叠压" }
      ],
      structureSlots: {
        kind: "plain",
        signOrDirection: "",
        primaryValueOrMantissa: "13",
        radicandOrNumerator: "",
        exponentOrDenominator: "",
        unit: "",
        diagramObservation: ""
      },
      effectiveTranscription: "13",
      ambiguousCandidates: ["13", "15", "B"],
      visualClarity: "heavy_alteration",
      confidence: 0.45
    };
    const reconciledMissing = reconcileNextGenGrading({
      rubric: sampleRubric,
      imageWidth: 942,
      imageHeight: 73,
      blindPerception: { isSheetEntirelyBlank: false, regions: [sub21Region] },
      crops: new Map(),
      stage2Map: new Map([["2", {
        subquestionId: "2",
        cropObservedAnswer: "",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "斜线贯穿划除作废",
        referencedActiveSegmentIds: [],
        finalAnswerStatus: "missing",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "全空划除作废清空",
        confidence: 0.95,
        pointDecisions: [],
        appliedDeductions: []
      }]]),
      conflictsBySubquestion: new Map([["2", []]]),
      stage3Map: new Map()
    });
    expect(reconciledMissing.finalAnswerJudgements[0]?.status).toBe("missing");
    expect(reconciledMissing.finalAnswerJudgements[0]?.studentAnswer).toBe("");
    expect(reconciledMissing.finalAnswerJudgements[0]?.answerPresence).toBe("no_effective_answer");
    expect(reconciledMissing.decisions[0]?.status).toBe("not_present");
  });

  it("respects Stage 3 authority and preserves large process points", () => {
    // 1. isSheetConfirmedBlankByStage1 requires isSheetEntirelyBlank===true and region.confidence >= 0.85
    const blankRegion = {
      subquestionId: "2",
      printedSlotBox: [300, 100, 600, 900] as [number, number, number, number],
      hasHandwrittenInk: false,
      inkBoundingBox: [0, 0, 0, 0] as [number, number, number, number],
      presence: "no_effective_answer" as const,
      inkSegments: [],
      structureSlots: emptySlots(),
      effectiveTranscription: "",
      ambiguousCandidates: [],
      visualClarity: "crystal_clear" as const,
      confidence: 0.80
    };
    expect(isSheetConfirmedBlankByStage1(sampleRubric, { isSheetEntirelyBlank: true, regions: [blankRegion] })).toBe(false);
    expect(isSheetConfirmedBlankByStage1(sampleRubric, { isSheetEntirelyBlank: false, regions: [{ ...blankRegion, confidence: 0.99 }] })).toBe(false);

    // 2. Symmetric anti_washout when Stage 1 saw zero active ink (even with discardedSegments = []) yet Stage 2 claims correct
    // 5. Stage 3 arbiter verdict for small question is NEVER silently overturned by local symbolic recheck
    const reconciledSmallWithS3 = reconcileNextGenGrading({
      rubric: sampleRubric,
      imageWidth: 900,
      imageHeight: 120,
      blindPerception: { isSheetEntirelyBlank: false, regions: [{ ...blankRegion, hasHandwrittenInk: true, presence: "confirmed_answer", effectiveTranscription: "4", confidence: 0.9 }] },
      crops: new Map(),
      stage2Map: new Map(),
      conflictsBySubquestion: new Map([["2", ["stroke_alteration_audit"]]]),
      stage3Map: new Map([["2", {
        subquestionId: "2",
        characterForensics: [],
        resolvedExpression: "4",
        confirmedActiveSegmentIds: [],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "violated" },
        visualForensicSummary: "仲裁确认单位错误判错",
        confidence: 0.95,
        requiresHumanReview: false,
        reviewReason: "",
        pointDecisions: [],
        appliedDeductions: []
      }]])
    });
    expect(reconciledSmallWithS3.finalAnswerJudgements[0]?.status).toBe("incorrect");

    // 6. Large question with Stage 1 missed blank but Stage 2/3 substantive pointDecisions preserves process score & prioritizes s3 deductions
    const largeSqWithDed: SubquestionRubric = {
      id: "L1",
      title: "第(1)问",
      maxScore: 6,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "10" }],
      scorePoints: [
        { id: "LP1", title: "牛顿第二定律", description: "F=ma", score: 3, type: "formula", expected: "F=ma" },
        { id: "LP2", title: "结果", description: "10", score: 3, type: "result", expected: "10" }
      ],
      deductions: [{ id: "D1", reason: "缺单位", deduct: 1, exclusiveGroup: "unit" }]
    };
    const largeRubricWithDed: Rubric = {
      ...sampleRubric,
      questionType: "large",
      totalScore: 6,
      subquestions: [largeSqWithDed]
    };
    const reconciledLarge = reconcileNextGenGrading({
      rubric: largeRubricWithDed,
      imageWidth: 800,
      imageHeight: 900,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [{ ...blankRegion, subquestionId: "L1", confidence: 0.9 }]
      },
      crops: new Map(),
      stage2Map: new Map([["L1", {
        subquestionId: "L1",
        cropObservedAnswer: "",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "卷面可见 F=ma",
        referencedActiveSegmentIds: [],
        finalAnswerStatus: "missing",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "列出公式未写最终结果",
        confidence: 0.92,
        pointDecisions: [
          { pointId: "LP1", status: "satisfied", hasPartialScore: false, awardedScore: 3, evidenceSegmentIds: [], evidenceQuote: "F=ma", reason: "公式正确", confidence: 0.94, requiresReview: false, reviewReason: "" },
          { pointId: "LP2", status: "not_present", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: [], evidenceQuote: "", reason: "未写结果", confidence: 0.94, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: [{ ruleId: "D1", evidenceSegmentIds: [], reason: "Stage 2 误扣单位分", confidence: 0.8 }]
      }]]),
      conflictsBySubquestion: new Map([["L1", ["low_confidence_review"]]]),
      stage3Map: new Map([["L1", {
        subquestionId: "L1",
        characterForensics: [],
        resolvedExpression: "",
        confirmedActiveSegmentIds: [],
        finalAnswerStatus: "missing",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        visualForensicSummary: "仲裁确认过程式正确且撤销单位扣分",
        confidence: 0.95,
        requiresHumanReview: false,
        reviewReason: "",
        pointDecisions: [
          { pointId: "LP1", status: "satisfied", hasPartialScore: false, awardedScore: 3, evidenceSegmentIds: [], evidenceQuote: "F=ma", reason: "公式正确", confidence: 0.96, requiresReview: false, reviewReason: "" },
          { pointId: "LP2", status: "not_present", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: [], evidenceQuote: "", reason: "未写结果", confidence: 0.96, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: []
      }]])
    });
    expect(reconciledLarge.finalAnswerJudgements[0]?.answerPresence).toBe("probable_answer");
    expect(reconciledLarge.decisions.find((d) => d.pointId === "LP1")?.status).toBe("satisfied");
    expect(reconciledLarge.appliedDeductions).toEqual([]);
  });
});
