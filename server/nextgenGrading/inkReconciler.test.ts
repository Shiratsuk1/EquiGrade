import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../shared/types.js";
import {
  buildExactMatchFastExitArtifacts,
  detectDirectModeEscalations,
  detectSubquestionConflicts,
  isSheetConfirmedBlankByStage1,
  isSheetConfirmedExactFullCreditByStage1,
  reconcileNextGenGrading
} from "./inkReconciler.js";
import type { NextGenBlindRegion, NextGenDirectSubquestionEvaluation, NextGenSubquestionEvaluation } from "./schemas.js";
import { runSymbolicPrecheckForSubquestion } from "./symbolicPrecheck.js";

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

  it("triggers anti_washout when Stage 2 resurrects a struck-out segment", () => {
    const stage1Region: NextGenBlindRegion = {
      subquestionId: "2",
      printedSlotBox: [300, 100, 600, 900],
      hasHandwrittenInk: true,
      inkBoundingBox: [320, 150, 550, 850],
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "seg_crossed", layer: "struck_out", text: "40", latex: "40", box: [320, 200, 420, 800], visualNote: "双横线划掉" },
        { segmentId: "seg_active", layer: "active", text: "1", latex: "1", box: [440, 200, 500, 800], visualNote: "保留作答" }
      ],
      structureSlots: emptySlots(),
      effectiveTranscription: "1",
      ambiguousCandidates: [],
      visualClarity: "legible_cursive",
      confidence: 0.91
    };
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sq2,
      effectiveExpression: "1",
      ambiguousCandidates: []
    });
    const stage2Eval: NextGenSubquestionEvaluation = {
      subquestionId: "2",
      cropObservedAnswer: "4",
      agreesWithStage1Blind: false,
      stage1OverrideEvidence: "疑似写了 4",
      referencedActiveSegmentIds: ["seg_crossed"],
      finalAnswerStatus: "correct",
      constraintChecks: {
        mathematicalEquivalence: "matched",
        significantFigures: "not_required",
        unitAndDirection: "not_required"
      },
      riskFlags: ["none"],
      reason: "判对",
      confidence: 0.88,
      pointDecisions: [],
      appliedDeductions: []
    };

    const triggers = detectSubquestionConflicts({
      subquestion: sq2,
      questionType: "small",
      stage1Region,
      precheck,
      stage2Eval
    });

    expect(triggers).toContain("anti_washout");
    expect(triggers).toContain("prior_anchor_flip");
  });

  it("triggers prior_anchor_flip when crystal-clear wrong blind reading is flipped to correct, and emits zero triggers on clear wrong consensus", () => {
    const sq10: SubquestionRubric = {
      ...sq2,
      finalAnswers: [{ expression: "10" }]
    };
    const clearZeroRegion: NextGenBlindRegion = {
      subquestionId: "2",
      printedSlotBox: [300, 100, 600, 900],
      hasHandwrittenInk: true,
      inkBoundingBox: [380, 200, 460, 800],
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "seg0", layer: "active", text: "0", latex: "0", box: [380, 200, 460, 800], visualNote: "独立圆圈0" }
      ],
      structureSlots: emptySlots(),
      effectiveTranscription: "0",
      ambiguousCandidates: [],
      visualClarity: "crystal_clear",
      confidence: 0.95
    };
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sq10,
      effectiveExpression: "0",
      ambiguousCandidates: []
    });

    // Case A: Stage 2 hallucinates "10" under reference prior -> triggers prior_anchor_flip
    const flippedTriggers = detectSubquestionConflicts({
      subquestion: sq10,
      questionType: "small",
      stage1Region: clearZeroRegion,
      precheck,
      stage2Eval: {
        subquestionId: "2",
        cropObservedAnswer: "10",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "把左边的点看成1",
        referencedActiveSegmentIds: ["seg0"],
        finalAnswerStatus: "correct",
        constraintChecks: {
          mathematicalEquivalence: "matched",
          significantFigures: "not_required",
          unitAndDirection: "not_required"
        },
        riskFlags: ["none"],
        reason: "等于10",
        confidence: 0.85,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(flippedTriggers).toEqual(["prior_anchor_flip"]);

    // Case B: Stage 2 agrees it's "0" and marks incorrect cleanly -> 0 triggers (fast 2-call completion!)
    const consensusWrongTriggers = detectSubquestionConflicts({
      subquestion: sq10,
      questionType: "small",
      stage1Region: clearZeroRegion,
      precheck,
      stage2Eval: {
        subquestionId: "2",
        cropObservedAnswer: "0",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["seg0"],
        finalAnswerStatus: "incorrect",
        constraintChecks: {
          mathematicalEquivalence: "mismatched",
          significantFigures: "not_required",
          unitAndDirection: "not_required"
        },
        riskFlags: ["none"],
        reason: "学生作答为 0，与参考答案 10 不符",
        confidence: 0.97,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(consensusWrongTriggers).toEqual([]);
  });

  it("unconditionally escalates score-sensitive visual hypothesis beams even when Stage 2 claims high confidence", () => {
    const sqPolar: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 1,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "3.3\\times 10^{-19}" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 1, type: "result", expected: "3.3\\times 10^{-19}" }],
      deductions: []
    };
    const beamRegion: NextGenBlindRegion = {
      subquestionId: "1",
      printedSlotBox: [290, 410, 510, 820],
      hasHandwrittenInk: true,
      inkBoundingBox: [320, 440, 505, 700],
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "a1", layer: "active", text: "3.3×10^-9", latex: "3.3\\times10^{-9}", box: [430, 450, 505, 700], visualNote: "紧凑上标" }
      ],
      structureSlots: {
        kind: "scientific_notation",
        signOrDirection: "",
        primaryValueOrMantissa: "3.3",
        radicandOrNumerator: "",
        exponentOrDenominator: "-9",
        unit: "",
        diagramObservation: ""
      },
      effectiveTranscription: "3.3×10^-9",
      ambiguousCandidates: ["3.3×10^-9", "3.3×10^-19"],
      visualClarity: "legible_cursive",
      confidence: 0.85
    };
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sqPolar,
      effectiveExpression: beamRegion.effectiveTranscription,
      ambiguousCandidates: beamRegion.ambiguousCandidates
    });

    const triggers = detectSubquestionConflicts({
      subquestion: sqPolar,
      questionType: "small",
      stage1Region: beamRegion,
      precheck,
      stage2Eval: {
        subquestionId: "1",
        cropObservedAnswer: "3.3×10^-9",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["a1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: {
          mathematicalEquivalence: "mismatched",
          significantFigures: "satisfied",
          unitAndDirection: "not_required"
        },
        riskFlags: ["none"],
        reason: "上标读作-9",
        confidence: 0.99,
        pointDecisions: [],
        appliedDeductions: []
      }
    });

    expect(triggers).toContain("score_sensitive_ambiguity");
  });

  it("ignores pure delimiter and spacing formatting differences between Stage 1 and Stage 2", () => {
    const sqTuple: SubquestionRubric = {
      id: "sub_2",
      title: "(2)",
      maxScore: 4,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "$v_0 = 4\\mathrm{m/s}$, $v = 4\\sqrt{2}\\mathrm{m/s}$", unit: "\\mathrm{m/s}", signPolicy: "magnitude_only" }],
      scorePoints: [{ id: "P2", title: "(2)", description: "", score: 4, type: "result", expected: "4, 4\\sqrt{2}" }],
      deductions: []
    };
    const region: NextGenBlindRegion = {
      subquestionId: "sub_2",
      printedSlotBox: [340, 120, 726, 836],
      hasHandwrittenInk: true,
      inkBoundingBox: [396, 123, 654, 836],
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "a1", layer: "active", text: "4", latex: "4", box: [396, 123, 423, 658], visualNote: "" },
        { segmentId: "a2", layer: "active", text: "4√2", latex: "4\\sqrt{2}", box: [571, 151, 654, 836], visualNote: "" }
      ],
      structureSlots: emptySlots(),
      effectiveTranscription: "$4$  $4\\sqrt{2}$",
      ambiguousCandidates: [],
      visualClarity: "legible_cursive",
      confidence: 0.97
    };
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sqTuple,
      effectiveExpression: region.effectiveTranscription,
      ambiguousCandidates: []
    });

    const triggers = detectSubquestionConflicts({
      subquestion: sqTuple,
      questionType: "small",
      stage1Region: region,
      precheck,
      stage2Eval: {
        subquestionId: "sub_2",
        cropObservedAnswer: "4,\\;4\\sqrt{2}",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["a1", "a2"],
        finalAnswerStatus: "correct",
        constraintChecks: {
          mathematicalEquivalence: "matched",
          significantFigures: "not_required",
          unitAndDirection: "not_required"
        },
        riskFlags: ["none"],
        reason: "两空均正确",
        confidence: 0.99,
        pointDecisions: [],
        appliedDeductions: []
      }
    });

    expect(triggers).toEqual([]);
  });

  it("does not trigger false prior_anchor_flip on large questions when Stage 2 agrees with Stage 1 blind reading, and maps [0,0,0,0] segments onto inkRowBands", () => {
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
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sqLarge,
      effectiveExpression: region.effectiveTranscription,
      ambiguousCandidates: []
    });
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

    const triggers = detectSubquestionConflicts({
      subquestion: sqLarge,
      questionType: "large",
      stage1Region: region,
      precheck,
      stage2Eval
    });
    expect(triggers).toEqual([]);

    const reconciled = reconcileNextGenGrading({
      rubric: largeRubricOne,
      imageWidth: 1000,
      imageHeight: 800,
      blindPerception: { isSheetEntirelyBlank: false, regions: [region] },
      prechecks: new Map([["1", precheck]]),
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

  it("triggers prior_anchor_flip even when Stage 1 blind confidence is low (<0.78) and skips redundant missing-answer consensus arbitration on large questions", () => {
    const sqElectrode: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 1,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "阳极" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 1, type: "result", expected: "阳极" }],
      deductions: []
    };
    const lowConfBlind: NextGenBlindRegion = {
      subquestionId: "1",
      printedSlotBox: [40, 100, 300, 480],
      hasHandwrittenInk: true,
      inkBoundingBox: [80, 120, 260, 460],
      presence: "probable_answer",
      inkSegments: [{ segmentId: "s1", layer: "active", text: "向左", latex: "", box: [0, 0, 0, 0], visualNote: "" }],
      structureSlots: emptySlots(),
      effectiveTranscription: "向左",
      ambiguousCandidates: [],
      visualClarity: "legible_cursive",
      confidence: 0.72
    };
    const precheckElectrode = runSymbolicPrecheckForSubquestion({
      subquestion: sqElectrode,
      effectiveExpression: "向左",
      ambiguousCandidates: []
    });

    const flipTriggers = detectSubquestionConflicts({
      subquestion: sqElectrode,
      questionType: "small",
      stage1Region: lowConfBlind,
      precheck: precheckElectrode,
      stage2Eval: {
        subquestionId: "1",
        cropObservedAnswer: "阳极",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "疑似阳极",
        referencedActiveSegmentIds: ["s1"],
        finalAnswerStatus: "correct",
        constraintChecks: {
          mathematicalEquivalence: "matched",
          significantFigures: "not_required",
          unitAndDirection: "not_required"
        },
        riskFlags: ["none"],
        reason: "判对",
        confidence: 0.85,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(flipTriggers).toContain("prior_anchor_flip");

    // Large subquestion where both Stage 1 & Stage 2 agree no final answer was written (`missing`) despite struck-out steps
    const sqLargeIncomplete: SubquestionRubric = {
      id: "2",
      title: "第(2)问",
      maxScore: 7,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "3mg" }],
      scorePoints: [{ id: "2-1", title: "向心力", description: "", score: 2, type: "formula", expected: "F_N-mg=mv^2/R" }],
      deductions: []
    };
    const incompleteRegion: NextGenBlindRegion = {
      subquestionId: "2",
      printedSlotBox: [10, 400, 900, 900],
      hasHandwrittenInk: true,
      inkBoundingBox: [10, 400, 900, 900],
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "2-1", layer: "active", text: "F_N - mg = mv_B^2/R", latex: "F_N-mg=\\frac{mv_B^2}{R}", box: [0, 0, 0, 0], visualNote: "" },
        { segmentId: "2-2", layer: "struck_out", text: "h=...", latex: "", box: [0, 0, 0, 0], visualNote: "划除" }
      ],
      structureSlots: emptySlots(),
      effectiveTranscription: "",
      ambiguousCandidates: [],
      visualClarity: "heavy_alteration",
      confidence: 0.68
    };
    const missingPrecheck = runSymbolicPrecheckForSubquestion({
      subquestion: sqLargeIncomplete,
      effectiveExpression: "",
      ambiguousCandidates: []
    });
    const missingConsensusTriggers = detectSubquestionConflicts({
      subquestion: sqLargeIncomplete,
      questionType: "large",
      stage1Region: incompleteRegion,
      precheck: missingPrecheck,
      stage2Eval: {
        subquestionId: "2",
        cropObservedAnswer: "",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["2-1"],
        finalAnswerStatus: "missing",
        constraintChecks: {
          mathematicalEquivalence: "not_applicable",
          significantFigures: "not_required",
          unitAndDirection: "not_required"
        },
        riskFlags: ["none"],
        reason: "未得出最终结果，给过程分",
        confidence: 0.92,
        pointDecisions: [
          { pointId: "2-1", status: "satisfied", hasPartialScore: false, awardedScore: 2, evidenceSegmentIds: ["2-1"], evidenceQuote: "F_N-mg=mv_B^2/R", reason: "正确", confidence: 0.95, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: []
      }
    });
    expect(missingConsensusTriggers).toEqual([]);
  });

  it("grants Stage 1 exact-match fast exit only when all small subquestions are crystal-clear, unaltered, and 100% precision-exact", () => {
    const fastRubric: Rubric = {
      title: "实验与动力学小题",
      recognizedQuestionText: "(1) 读数；(2) 动能表达式",
      version: 1,
      status: "locked",
      questionType: "small",
      totalScore: 4,
      warnings: [],
      subquestions: [
        {
          id: "1",
          title: "(1)",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "3.00", unit: "cm" }],
          scorePoints: [{ id: "P1", title: "(1)", description: "", score: 2, type: "result", expected: "3.00" }],
          deductions: []
        },
        {
          id: "2",
          title: "(2)",
          maxScore: 2,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "\\frac{1}{2}mv_0^2" }],
          scorePoints: [{ id: "P2", title: "(2)", description: "", score: 2, type: "result", expected: "0.5mv_0^2" }],
          deductions: []
        }
      ]
    };

    const makePerception = (
      ans1: string,
      opts?: {
        clarity?: NextGenBlindRegion["visualClarity"];
        conf?: number;
        struckOut?: boolean;
        candidates?: string[];
        diagram?: boolean;
      }
    ) => ({
      isSheetEntirelyBlank: false,
      regions: [
        {
          subquestionId: "1",
          printedSlotBox: [50, 100, 420, 900] as [number, number, number, number],
          hasHandwrittenInk: true,
          inkBoundingBox: [90, 180, 320, 820] as [number, number, number, number],
          presence: "confirmed_answer" as const,
          inkSegments: [
            ...(opts?.struckOut
              ? [{ segmentId: "del1", layer: "struck_out" as const, text: "3.10", latex: "3.10", box: [90, 180, 180, 820] as [number, number, number, number], visualNote: "划除" }]
              : []),
            { segmentId: "act1", layer: "active" as const, text: ans1, latex: ans1, box: [200, 180, 320, 820] as [number, number, number, number], visualNote: "" }
          ],
          structureSlots: { ...emptySlots(), ...(opts?.diagram ? { kind: "diagram" as const } : {}) },
          effectiveTranscription: ans1,
          ambiguousCandidates: opts?.candidates ?? [],
          visualClarity: opts?.clarity ?? "crystal_clear",
          confidence: opts?.conf ?? 0.96
        },
        {
          subquestionId: "2",
          printedSlotBox: [500, 100, 920, 900] as [number, number, number, number],
          hasHandwrittenInk: true,
          inkBoundingBox: [540, 180, 860, 820] as [number, number, number, number],
          presence: "confirmed_answer" as const,
          inkSegments: [
            { segmentId: "act2", layer: "active" as const, text: "0.5mv_0^2", latex: "0.5mv_0^2", box: [540, 180, 860, 820] as [number, number, number, number], visualNote: "" }
          ],
          structureSlots: emptySlots(),
          effectiveTranscription: "0.5mv_0^2",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear" as const,
          confidence: 0.95
        }
      ]
    });

    const computePrechecks = (perception: ReturnType<typeof makePerception>, rubricOverride = fastRubric) =>
      new Map(
        rubricOverride.subquestions.map((sq) => {
          const r = perception.regions.find((reg) => reg.subquestionId === sq.id)!;
          return [
            sq.id,
            runSymbolicPrecheckForSubquestion({
              subquestion: sq,
              effectiveExpression: r.effectiveTranscription,
              ambiguousCandidates: r.ambiguousCandidates
            })
          ];
        })
      );

    // Exact clear match on both blanks -> allowed!
    const clearExact = makePerception("3.00");
    const clearPrechecks = computePrechecks(clearExact);
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, clearExact, clearPrechecks)).toBe(true);

    const fastArtifacts = buildExactMatchFastExitArtifacts({
      rubric: fastRubric,
      imageWidth: 1000,
      imageHeight: 200,
      blindPerception: clearExact,
      prechecks: clearPrechecks,
      crops: new Map()
    });
    expect(fastArtifacts.finalAnswerJudgements.every((j) => j.status === "correct")).toBe(true);
    expect(fastArtifacts.subquestionAudits.every((a) => a.resolutionStage === "stage1_exact_match_fast_exit")).toBe(true);
    expect(fastArtifacts.evidence.lines).toHaveLength(2);

    // Trailing-zero mismatch ("3" vs "3.00", even if precisionPolicy="value_only") -> blocked!
    const valueOnlyRubric: Rubric = {
      ...fastRubric,
      subquestions: [
        {
          ...fastRubric.subquestions[0]!,
          finalAnswers: [{ expression: "3.00", precisionPolicy: "value_only" }]
        },
        fastRubric.subquestions[1]!
      ]
    };
    const missingZeros = makePerception("3");
    expect(isSheetConfirmedExactFullCreditByStage1(valueOnlyRubric, missingZeros, computePrechecks(missingZeros, valueOnlyRubric))).toBe(false);

    // Any struck-out ink, cursive clarity, low confidence (<0.90), ambiguous candidates, diagram slot, or large question -> blocked!
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, makePerception("3.00", { struckOut: true }), clearPrechecks)).toBe(false);
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, makePerception("3.00", { clarity: "legible_cursive" }), clearPrechecks)).toBe(false);
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, makePerception("3.00", { conf: 0.89 }), clearPrechecks)).toBe(false);
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, makePerception("3.00", { candidates: ["3.08"] }), clearPrechecks)).toBe(false);
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, makePerception("3.00", { diagram: true }), clearPrechecks)).toBe(false);
    expect(isSheetConfirmedExactFullCreditByStage1({ ...fastRubric, questionType: "large" }, clearExact, clearPrechecks)).toBe(false);

    // Local cropEmptyOrMisaligned or suspectedStrikeThrough also blocks Stage 1 fast exit!
    const suspectedCrops = new Map([
      [
        "1",
        {
          subquestionId: "1",
          title: "(1)",
          cropAudit: {
            subquestionId: "1",
            title: "(1)",
            sourceBox: [50, 100, 420, 900] as [number, number, number, number],
            pixelBox: { left: 50, top: 20, width: 370, height: 160 },
            upscaleFactor: 2,
            outputWidth: 740,
            outputHeight: 320,
            usedBatchPriorFallback: false,
            artifactFileName: "c1.webp",
            suspectedStrikeThrough: true
          },
          cropBuffer: Buffer.alloc(0),
          cropImage: { mimeType: "image/webp", base64: "" }
        }
      ]
    ]);
    expect(isSheetConfirmedExactFullCreditByStage1(fastRubric, clearExact, clearPrechecks, suspectedCrops)).toBe(false);
  });

  it("triggers crop_truncation on machine-detected empty crops and stroke_alteration_audit under Stage 1/2 consensus", () => {
    const choiceSq: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 1,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "ABC" }],
      scorePoints: [{ id: "1-1", title: "(1)", description: "", score: 1, type: "result", expected: "ABC" }],
      deductions: []
    };

    const makeRegion = (transcription: string): NextGenBlindRegion => ({
      subquestionId: "1",
      printedSlotBox: [100, 50, 280, 120],
      hasHandwrittenInk: true,
      inkBoundingBox: [120, 60, 240, 110],
      presence: "confirmed_answer",
      inkSegments: [{ segmentId: "1", layer: "active", text: transcription, latex: transcription, box: [0, 0, 0, 0], visualNote: "" }],
      structureSlots: { ...emptySlots(), kind: "choice_set", primaryValueOrMantissa: transcription },
      effectiveTranscription: transcription,
      ambiguousCandidates: [],
      visualClarity: "crystal_clear",
      confidence: 1
    });

    const makeEval = (observed: string): NextGenSubquestionEvaluation => ({
      subquestionId: "1",
      cropObservedAnswer: observed,
      agreesWithStage1Blind: true,
      stage1OverrideEvidence: "",
      referencedActiveSegmentIds: ["1"],
      finalAnswerStatus: "incorrect",
      constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
      riskFlags: ["none"],
      reason: "consensus",
      confidence: 0.99,
      pointDecisions: [],
      appliedDeductions: []
    });

    // 1. Machine empty crop overrides Stage 2 riskFlags: ["none"]
    const emptyTriggers = detectSubquestionConflicts({
      subquestion: choiceSq,
      questionType: "small",
      stage1Region: makeRegion("AB"),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "AB", ambiguousCandidates: [] }),
      stage2Eval: makeEval("AB"),
      cropAudit: {
        subquestionId: "1",
        title: "(1)",
        sourceBox: [700, 50, 900, 800],
        pixelBox: { left: 650, top: 20, width: 200, height: 300 },
        upscaleFactor: 1,
        outputWidth: 200,
        outputHeight: 300,
        usedBatchPriorFallback: false,
        artifactFileName: "c1.webp",
        foregroundInkPixels: 2,
        cropEmptyOrMisaligned: true
      }
    });
    expect(emptyTriggers).toContain("crop_truncation");

    // 2. Choice-set domain violation ("A&") triggers stroke_alteration_audit even with Stage 1/2 consensus
    const domainTriggers = detectSubquestionConflicts({
      subquestion: choiceSq,
      questionType: "small",
      stage1Region: makeRegion("A&"),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "A&", ambiguousCandidates: [] }),
      stage2Eval: makeEval("A&")
    });
    expect(domainTriggers).toContain("stroke_alteration_audit");

    // 3. Pixel suspectedStrikeThrough triggers stroke_alteration_audit even when Stage 1/2 agree "AB" with confidence 1.0
    const pixelTriggers = detectSubquestionConflicts({
      subquestion: choiceSq,
      questionType: "small",
      stage1Region: makeRegion("AB"),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "AB", ambiguousCandidates: [] }),
      stage2Eval: makeEval("AB"),
      cropAudit: {
        subquestionId: "1",
        title: "(1)",
        sourceBox: [100, 50, 280, 120],
        pixelBox: { left: 90, top: 20, width: 200, height: 60 },
        upscaleFactor: 3,
        outputWidth: 600,
        outputHeight: 180,
        usedBatchPriorFallback: false,
        artifactFileName: "c1.webp",
        foregroundInkPixels: 420,
        suspectedStrikeThrough: true
      }
    });
    expect(pixelTriggers).toContain("stroke_alteration_audit");
  });

  it("triggers stroke_alteration_audit on low-confidence heavy_alteration even without explicit discardedSegments, and never resurrects Stage 1 on missing consensus", () => {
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
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sq2,
      effectiveExpression: "13",
      ambiguousCandidates: ["13", "15", "B"]
    });
    const triggers = detectSubquestionConflicts({
      subquestion: sq2,
      questionType: "small",
      stage1Region: sub21Region,
      precheck,
      stage2Eval: {
        subquestionId: "2",
        cropObservedAnswer: "13",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["seg_2_1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "同分早停跳过",
        confidence: 0.92,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(triggers).toContain("stroke_alteration_audit");

    const reconciledMissing = reconcileNextGenGrading({
      rubric: sampleRubric,
      imageWidth: 942,
      imageHeight: 73,
      blindPerception: { isSheetEntirelyBlank: false, regions: [sub21Region] },
      prechecks: new Map([["2", precheck]]),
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

  it("escalates only low-confidence, risk-flagged, contradictory, or illegal-choice-domain slots in Direct-First mode", () => {
    const choiceSq: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "BD" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 2, type: "result", expected: "BD" }],
      deductions: []
    };

    const makeDirectEval = (overrides: Partial<NextGenDirectSubquestionEvaluation> = {}): NextGenDirectSubquestionEvaluation => ({
      subquestionId: "1",
      printedSlotBox: [50, 100, 300, 900],
      hasHandwrittenInk: true,
      inkBoundingBox: [70, 150, 260, 850],
      presence: "confirmed_answer",
      inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [0, 0, 0, 0], visualNote: "" }],
      observedAnswer: "BD",
      ambiguousCandidates: [],
      visualClarity: "legible_cursive",
      finalAnswerStatus: "correct",
      constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
      riskFlags: ["none"],
      reason: "清晰正确",
      confidence: 0.96,
      pointDecisions: [],
      appliedDeductions: [],
      ...overrides
    });

    // Clean high-confidence slot -> zero Stage 3 escalations
    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval(),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "BD", ambiguousCandidates: [] })
    })).toEqual([]);

    // Visible heavy alteration with >= 0.85 confidence & riskFlags=["none"] -> zero Stage 3 escalations
    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval({
        visualClarity: "heavy_alteration",
        confidence: 0.88,
        riskFlags: ["none"],
        finalAnswerStatus: "incorrect",
        observedAnswer: "A"
      }),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "A", ambiguousCandidates: [] })
    })).toEqual([]);

    // Low-confidence (< 0.85) -> low_confidence_review
    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval({ confidence: 0.72, finalAnswerStatus: "incorrect", observedAnswer: "B" }),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "B", ambiguousCandidates: [] })
    })).toContain("low_confidence_review");

    // Non-[A-F] illusion character in choice slot -> stroke_alteration_audit
    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval({ confidence: 0.91, finalAnswerStatus: "incorrect", observedAnswer: "B/" }),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "B/", ambiguousCandidates: [] })
    })).toContain("stroke_alteration_audit");

    // Claimed correct while symbolic precheck says contradictory -> prior_anchor_flip
    expect(detectDirectModeEscalations({
      subquestion: sq2,
      questionType: "small",
      directEval: makeDirectEval({ subquestionId: "2", observedAnswer: "5", finalAnswerStatus: "correct", confidence: 0.95 }),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: sq2, effectiveExpression: "5", ambiguousCandidates: [] })
    })).toContain("prior_anchor_flip");

    // Direct-First cropEmptyOrMisaligned triggers crop_truncation, but suspectedStrikeThrough alone does NOT force Stage 3
    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval(),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "BD", ambiguousCandidates: [] }),
      cropAudit: {
        subquestionId: "1",
        title: "(1)",
        sourceBox: [50, 100, 300, 900],
        pixelBox: { left: 50, top: 10, width: 250, height: 80 },
        upscaleFactor: 2,
        outputWidth: 500,
        outputHeight: 160,
        usedBatchPriorFallback: false,
        artifactFileName: "c1.webp",
        cropEmptyOrMisaligned: true
      }
    })).toContain("crop_truncation");

    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval(),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "BD", ambiguousCandidates: [] }),
      cropAudit: {
        subquestionId: "1",
        title: "(1)",
        sourceBox: [50, 100, 300, 900],
        pixelBox: { left: 50, top: 10, width: 250, height: 80 },
        upscaleFactor: 2,
        outputWidth: 500,
        outputHeight: 160,
        usedBatchPriorFallback: false,
        artifactFileName: "c1.webp",
        suspectedStrikeThrough: true
      }
    })).toEqual([]);

    // Direct-First all-struck-out segments claiming correct triggers anti_washout
    expect(detectDirectModeEscalations({
      subquestion: choiceSq,
      questionType: "small",
      directEval: makeDirectEval({
        inkSegments: [{ segmentId: "s_del", layer: "struck_out", text: "BD", latex: "BD", box: [0, 0, 0, 0], visualNote: "已划除" }],
        finalAnswerStatus: "correct",
        observedAnswer: "BD",
        confidence: 0.95
      }),
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: choiceSq, effectiveExpression: "BD", ambiguousCandidates: [] })
    })).toContain("anti_washout");
  });

  it("enforces symmetric blank/anti-washout/reverse-anchor gates, protects diagram prose, respects Stage 3 authority, and preserves large process points", () => {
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
    const zeroInkTriggers = detectSubquestionConflicts({
      subquestion: sq2,
      questionType: "small",
      stage1Region: { ...blankRegion, confidence: 0.92 },
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: sq2, effectiveExpression: "", ambiguousCandidates: [] }),
      stage2Eval: {
        subquestionId: "2",
        cropObservedAnswer: "4",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "疑似4",
        referencedActiveSegmentIds: [],
        finalAnswerStatus: "correct",
        constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "判对",
        confidence: 0.9,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(zeroInkTriggers).toContain("anti_washout");

    // 3. Symmetric reverse prior_anchor_flip when high-confidence Stage 1 matched rubric (`equivalent`) yet Stage 2 rejected
    const reverseFlipTriggers = detectSubquestionConflicts({
      subquestion: sq2,
      questionType: "small",
      stage1Region: {
        ...blankRegion,
        hasHandwrittenInk: true,
        presence: "confirmed_answer",
        inkSegments: [{ segmentId: "s1", layer: "active", text: "4", latex: "4", box: [0, 0, 0, 0], visualNote: "" }],
        effectiveTranscription: "4",
        confidence: 0.92
      },
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: sq2, effectiveExpression: "4", ambiguousCandidates: [] }),
      stage2Eval: {
        subquestionId: "2",
        cropObservedAnswer: "4",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["s1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "误判错",
        confidence: 0.9,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(reverseFlipTriggers).toContain("prior_anchor_flip");

    // 4. Diagram subquestion by rubric title avoids false prior_anchor_flip when Stage 1/2 wording differs
    const diagSq: SubquestionRubric = {
      id: "d1",
      title: "(2) 描点作图",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "过原点倾斜直线" }],
      scorePoints: [{ id: "PD", title: "作图", description: "描点连线", score: 2, type: "result", expected: "直线" }],
      deductions: []
    };
    const diagTriggers = detectSubquestionConflicts({
      subquestion: diagSq,
      questionType: "small",
      stage1Region: {
        ...blankRegion,
        subquestionId: "d1",
        hasHandwrittenInk: true,
        presence: "confirmed_answer",
        inkSegments: [{ segmentId: "s1", layer: "active", text: "画了直线", latex: "", box: [0, 0, 0, 0], visualNote: "" }],
        effectiveTranscription: "画了一条直线",
        confidence: 0.94
      },
      precheck: runSymbolicPrecheckForSubquestion({ subquestion: diagSq, effectiveExpression: "画了一条直线", ambiguousCandidates: [] }),
      stage2Eval: {
        subquestionId: "d1",
        cropObservedAnswer: "过原点直线",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["s1"],
        finalAnswerStatus: "correct",
        constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "直线趋势符合容差",
        confidence: 0.95,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(diagTriggers).toEqual([]);

    // 5. Stage 3 arbiter verdict for small question is NEVER silently overturned by local symbolic recheck
    const reconciledSmallWithS3 = reconcileNextGenGrading({
      rubric: sampleRubric,
      imageWidth: 900,
      imageHeight: 120,
      blindPerception: { isSheetEntirelyBlank: false, regions: [{ ...blankRegion, hasHandwrittenInk: true, presence: "confirmed_answer", effectiveTranscription: "4", confidence: 0.9 }] },
      prechecks: new Map([["2", runSymbolicPrecheckForSubquestion({ subquestion: sq2, effectiveExpression: "4", ambiguousCandidates: [] })]]),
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
      prechecks: new Map([["L1", runSymbolicPrecheckForSubquestion({ subquestion: largeSqWithDed, effectiveExpression: "", ambiguousCandidates: [] })]]),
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

  it("skips false prior_anchor_flip when Stage 1 and Stage 2 are mathematically equivalent without alteration, but preserves alteration escalation", () => {
    const subq: SubquestionRubric = {
      id: "q1",
      title: "第(1)空",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "\\frac{1}{2}" }],
      scorePoints: [],
      deductions: []
    };
    const cleanRegion: NextGenBlindRegion = {
      subquestionId: "q1",
      printedSlotBox: [100, 100, 200, 300],
      inkBoundingBox: [110, 110, 190, 290],
      hasHandwrittenInk: true,
      presence: "confirmed_answer",
      inkSegments: [{ segmentId: "s1", layer: "active", text: "1/2", latex: "\\frac{1}{2}", box: [0, 0, 0, 0], visualNote: "" }],
      effectiveTranscription: "\\frac{1}{2}",
      ambiguousCandidates: [],
      structureSlots: { ...emptySlots(), kind: "fraction", primaryValueOrMantissa: "1" },
      visualClarity: "crystal_clear",
      confidence: 0.95
    };
    const cleanTriggers = detectSubquestionConflicts({
      questionType: "small",
      subquestion: subq,
      stage1Region: cleanRegion,
      stage2Eval: {
        subquestionId: "q1",
        cropObservedAnswer: "1/2",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["s1"],
        finalAnswerStatus: "correct",
        constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "等价",
        confidence: 0.95,
        pointDecisions: [],
        appliedDeductions: []
      },
      precheck: runSymbolicPrecheckForSubquestion({
        subquestion: subq,
        effectiveExpression: cleanRegion.effectiveTranscription,
        ambiguousCandidates: cleanRegion.ambiguousCandidates
      })
    });
    expect(cleanTriggers).not.toContain("prior_anchor_flip");

    const alteredRegion: NextGenBlindRegion = {
      subquestionId: "q1",
      printedSlotBox: [100, 100, 200, 300],
      inkBoundingBox: [110, 110, 190, 290],
      hasHandwrittenInk: true,
      presence: "confirmed_answer",
      inkSegments: [
        { segmentId: "s1", layer: "struck_out", text: "0.5", latex: "0.5", box: [0, 0, 0, 0], visualNote: "划掉" }
      ],
      effectiveTranscription: "0.8",
      ambiguousCandidates: [],
      structureSlots: { ...emptySlots(), kind: "plain", primaryValueOrMantissa: "0.8" },
      visualClarity: "heavy_alteration",
      confidence: 0.85
    };
    const alteredTriggers = detectSubquestionConflicts({
      questionType: "small",
      subquestion: subq,
      stage1Region: alteredRegion,
      stage2Eval: {
        subquestionId: "q1",
        cropObservedAnswer: "0.5",
        agreesWithStage1Blind: false,
        stage1OverrideEvidence: "复活",
        referencedActiveSegmentIds: ["s1"],
        finalAnswerStatus: "correct",
        constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "改判",
        confidence: 0.9,
        pointDecisions: [],
        appliedDeductions: []
      },
      precheck: runSymbolicPrecheckForSubquestion({
        subquestion: subq,
        effectiveExpression: alteredRegion.effectiveTranscription,
        ambiguousCandidates: alteredRegion.ambiguousCandidates
      })
    });
    expect(alteredTriggers).toContain("anti_washout");
    expect(alteredTriggers).toContain("prior_anchor_flip");
  });
});
