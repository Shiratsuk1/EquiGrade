import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { summarizeGradingReliability } from "../../shared/reviewSignals.js";
import type { ModelConfigInput, Rubric } from "../../shared/types.js";

vi.mock("../modelClient.js", () => ({
  callStructured: vi.fn(),
  resolveReviewModelConfig: (cfg: ModelConfigInput) => cfg
}));

import { callStructured } from "../modelClient.js";
import { gradeStudentAnswer } from "../workflows.js";
import { clearBatchSlotPriorCacheForTests } from "./visualComposer.js";

const nextgenConfig: ModelConfigInput = {
  name: "Gemini 4 Carbon NextGen",
  baseUrl: "https://example.test/v1",
  apiKey: "sk-test-secret",
  visionModel: "gemini-4-carbon",
  textModel: "gemini-4-carbon",
  timeoutMs: 30_000,
  maxRetries: 0,
  maxConcurrency: 2,
  maxOutputTokens: 8192,
  unreadableReviewThreshold: 2,
  gradingMode: "vision_direct",
  gradingWorkflowVersion: "nextgen",
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

const smallRubric: Rubric = {
  title: "动量与能量填空题",
  recognizedQuestionText: "(1) 选出正确项；(2) 求比值；(3) 求速度大小。",
  version: 2,
  status: "locked",
  questionType: "small",
  totalScore: 6,
  warnings: [],
  subquestions: [
    {
      id: "1",
      title: "(1)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "BD" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 2, type: "result", expected: "BD" }],
      deductions: []
    },
    {
      id: "2",
      title: "(2)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "4" }],
      scorePoints: [{ id: "P2", title: "(2)", description: "", score: 2, type: "result", expected: "4" }],
      deductions: []
    },
    {
      id: "3",
      title: "(3)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "4\\sqrt{2}" }],
      scorePoints: [{ id: "P3", title: "(3)", description: "", score: 2, type: "result", expected: "4\\sqrt{2}" }],
      deductions: []
    }
  ]
};

const largeRubric: Rubric = {
  title: "带电粒子在复合场中的运动",
  recognizedQuestionText: "求电场强度 E 与最大位移 xm",
  version: 1,
  status: "locked",
  questionType: "large",
  totalScore: 10,
  warnings: [],
  subquestions: [
    {
      id: "Q1",
      title: "第(1)问",
      maxScore: 4,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "\\frac{mg}{q}" }],
      scorePoints: [
        { id: "Q1P1", title: "平衡方程", description: "qE=mg", score: 2, type: "formula", expected: "qE=mg" },
        { id: "Q1P2", title: "场强结果", description: "E=mg/q", score: 2, type: "result", expected: "E=mg/q" }
      ],
      deductions: []
    },
    {
      id: "Q2",
      title: "第(2)问",
      maxScore: 6,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "\\frac{2mv_0^2}{qE}" }],
      scorePoints: [
        { id: "Q2P1", title: "动能定理列式", description: "列动能定理", score: 2, type: "formula", expected: "-qEx=0-1/2mv0^2" },
        { id: "Q2P2", title: "分段运动分析", description: "往返过程分析（可给部分分）", score: 2, type: "text", expected: "两段位移叠加" },
        { id: "Q2P3", title: "最终位移", description: "xm结果", score: 2, type: "result", expected: "2mv0^2/(qE)" }
      ],
      deductions: []
    }
  ]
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

async function makeStripImage(): Promise<Buffer> {
  return sharp({
    create: { width: 942, height: 73, channels: 3, background: { r: 250, g: 250, b: 248 } }
  }).png().toBuffer();
}

async function makePageImage(): Promise<Buffer> {
  return sharp({
    create: { width: 760, height: 980, channels: 3, background: { r: 252, g: 252, b: 252 } }
  }).png().toBuffer();
}

describe("NextGen E2E grading pipeline", () => {
  beforeEach(() => {
    vi.mocked(callStructured).mockReset();
    clearBatchSlotPriorCacheForTests();
  });

  it("completes confirmed blank sheets in a single Stage 1 model call with 0 resolved points", async () => {
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: true,
        regions: smallRubric.subquestions.map((sq, idx) => ({
          subquestionId: sq.id,
          printedSlotBox: [idx * 300 + 30, 100, idx * 300 + 260, 900],
          hasHandwrittenInk: false,
          inkBoundingBox: [0, 0, 0, 0],
          presence: "no_effective_answer",
          inkSegments: [],
          structureSlots: emptySlots(),
          effectiveTranscription: "",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.99
        }))
      },
      durationMs: 420,
      outputMode: "json_schema"
    });

    const imageBuffer = await makeStripImage();
    const { result, artifactSource } = await gradeStudentAnswer(nextgenConfig, {
      id: "blank-1",
      studentId: "S-BLANK",
      fileName: "blank.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(result.gradingPipeline).toBe("nextgen_small");
    expect(result.score).toBe(0);
    expect(result.maxScore).toBe(6);
    expect(result.scoreResolved).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.nextgenAudit?.fastBlankExit).toBe(true);
    expect(artifactSource.subquestionCrops?.length).toBe(3);
    expect(artifactSource.agentArtifacts?.map((a) => a.fileName)).toEqual([
      "nextgen-anchor-map.webp",
      "nextgen-audit.json"
    ]);
  });

  it("grades clear small-question answers in 2 calls without leaking reference answers to Stage 1", async () => {
    // Stage 1: Blind perception sees DB, 4, 2\sqrt{5}
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [40, 100, 240, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [60, 150, 190, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s1", layer: "active", text: "DB", latex: "DB", box: [60, 150, 190, 850], visualNote: "" }],
            structureSlots: { ...emptySlots(), kind: "choice_set", primaryValueOrMantissa: "DB" },
            effectiveTranscription: "DB",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.97
          },
          {
            subquestionId: "2",
            printedSlotBox: [350, 100, 540, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [390, 150, 450, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [390, 150, 450, 850], visualNote: "" }],
            structureSlots: { ...emptySlots(), primaryValueOrMantissa: "4" },
            effectiveTranscription: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "3",
            printedSlotBox: [670, 100, 910, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [700, 150, 860, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s3", layer: "active", text: "2\\sqrt{5}", latex: "2\\sqrt{5}", box: [700, 150, 860, 850], visualNote: "" }],
            structureSlots: { ...emptySlots(), kind: "radical", primaryValueOrMantissa: "2", radicandOrNumerator: "5" },
            effectiveTranscription: "2\\sqrt{5}",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.94
          }
        ]
      },
      durationMs: 650,
      outputMode: "json_schema"
    });

    // Stage 2: Agrees with Stage 1 (1=correct, 2=correct, 3=incorrect) -> 0 conflicts -> no Stage 3 call!
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        evaluations: [
          {
            subquestionId: "1",
            cropObservedAnswer: "DB",
            agreesWithStage1Blind: true,
            stage1OverrideEvidence: "",
            referencedActiveSegmentIds: ["s1"],
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "DB 与参考答案 BD 选项集合一致",
            confidence: 0.98,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "2",
            cropObservedAnswer: "4",
            agreesWithStage1Blind: true,
            stage1OverrideEvidence: "",
            referencedActiveSegmentIds: ["s2"],
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "数值 4 与参考答案一致",
            confidence: 0.98,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "3",
            cropObservedAnswer: "2\\sqrt{5}",
            agreesWithStage1Blind: true,
            stage1OverrideEvidence: "",
            referencedActiveSegmentIds: ["s3"],
            finalAnswerStatus: "incorrect",
            constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "学生写为 2\\sqrt{5}，不等于 4\\sqrt{2}",
            confidence: 0.95,
            pointDecisions: [],
            appliedDeductions: []
          }
        ]
      },
      durationMs: 710,
      outputMode: "json_schema"
    });

    const imageBuffer = await makeStripImage();
    const { result } = await gradeStudentAnswer(nextgenConfig, {
      id: "small-2call",
      studentId: "S-001",
      fileName: "s001.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric,
      questionText: "机密题干与标答提示 4\\sqrt{2}"
    });

    expect(callStructured).toHaveBeenCalledTimes(2);

    // Zero-Prior Verification: Stage 1 must NEVER see reference answers or questionText!
    const stage1Call = vi.mocked(callStructured).mock.calls[0]![1];
    expect(stage1Call.routeKey).toBe("nextgen_blind_perception");
    expect(stage1Call.prompt).not.toContain("4\\sqrt{2}");
    expect(stage1Call.prompt).not.toContain("BD");
    expect(stage1Call.prompt).not.toContain("机密题干");

    // Stage 2 receives anchor map + ONLY the 1 unlocked subquestion crop (slot 1 & 2 locked by Stage 1 exact match!)
    const stage2Call = vi.mocked(callStructured).mock.calls[1]![1];
    expect(stage2Call.routeKey).toBe("nextgen_rubric_judge");
    expect(stage2Call.images?.length).toBe(2);

    expect(result.score).toBe(4);
    expect(result.maxScore).toBe(6);
    expect(result.status).toBe("completed");
    expect(result.scoreResolved).toBe(true);
    expect(result.nextgenAudit?.arbiterSubquestionIds).toEqual([]);

    const reliability = summarizeGradingReliability(result);
    expect(reliability.level).toBe("reliable");
    expect(reliability.finalAnswers.missingEvidence).toBe(0);
    expect(reliability.pointReviewSubquestions).toBe(0);
  });

  it("escalates anti_washout conflicts to Stage 3 arbiter and blocks false full credit on struck-out answers", async () => {
    // Stage 1: Subquestion 2 has struck-out "40" and active "1"
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [40, 100, 240, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [60, 150, 190, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [60, 150, 190, 850], visualNote: "" }],
            structureSlots: emptySlots(),
            effectiveTranscription: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "2",
            printedSlotBox: [350, 100, 560, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [360, 150, 520, 850],
            presence: "confirmed_answer",
            inkSegments: [
              { segmentId: "s2_del", layer: "struck_out", text: "40", latex: "40", box: [360, 180, 440, 820], visualNote: "横线划掉40" },
              { segmentId: "s2_act", layer: "active", text: "1", latex: "1", box: [460, 180, 510, 820], visualNote: "保留1" }
            ],
            structureSlots: emptySlots(),
            effectiveTranscription: "1",
            ambiguousCandidates: [],
            visualClarity: "legible_cursive",
            confidence: 0.91
          },
          {
            subquestionId: "3",
            printedSlotBox: [670, 100, 910, 900],
            hasHandwrittenInk: false,
            inkBoundingBox: [0, 0, 0, 0],
            presence: "no_effective_answer",
            inkSegments: [],
            structureSlots: emptySlots(),
            effectiveTranscription: "",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.98
          }
        ]
      },
      durationMs: 600,
      outputMode: "json_schema"
    });

    // Stage 2: Falsely washes out "40" into "4" (correct) on subquestion 2!
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        evaluations: [
          {
            subquestionId: "1",
            cropObservedAnswer: "BD",
            agreesWithStage1Blind: true,
            stage1OverrideEvidence: "",
            referencedActiveSegmentIds: ["s1"],
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "正确",
            confidence: 0.97,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "2",
            cropObservedAnswer: "4",
            agreesWithStage1Blind: false,
            stage1OverrideEvidence: "疑似4",
            referencedActiveSegmentIds: ["s2_del"],
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "洗白误判",
            confidence: 0.84,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "3",
            cropObservedAnswer: "",
            agreesWithStage1Blind: true,
            stage1OverrideEvidence: "",
            referencedActiveSegmentIds: [],
            finalAnswerStatus: "missing",
            constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "未作答",
            confidence: 0.99,
            pointDecisions: [],
            appliedDeductions: []
          }
        ]
      },
      durationMs: 620,
      outputMode: "json_schema"
    });

    // Stage 3: Conflict arbiter inspects expanded crop and rejects the washout -> incorrect ("1")
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        resolutions: [
          {
            subquestionId: "2",
            resolvedExpression: "1",
            confirmedActiveSegmentIds: ["s2_act"],
            finalAnswerStatus: "incorrect",
            visualForensicSummary: "40 已被清晰横线穿透作废，右侧唯一有效保留笔迹为 1，不等于参考答案 4。",
            confidence: 0.96,
            requiresHumanReview: false,
            reviewReason: "",
            pointDecisions: []
          }
        ]
      },
      durationMs: 890,
      outputMode: "json_schema"
    });

    const imageBuffer = await makeStripImage();
    const { result, artifactSource } = await gradeStudentAnswer(nextgenConfig, {
      id: "washout-guard",
      studentId: "S-002",
      fileName: "s002.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(3);
    const stage3Call = vi.mocked(callStructured).mock.calls[2]![1];
    expect(stage3Call.routeKey).toBe("nextgen_conflict_arbiter");
    expect(stage3Call.reasoningEffort).toBe("high");
    // De-anchoring verification: Stage 3 receives objective blindObservation & secondPassObservation, NEVER Stage 2's verdict or washout rationale!
    expect(stage3Call.prompt).toContain("blindObservation");
    expect(stage3Call.prompt).toContain("secondPassObservation");
    expect(stage3Call.prompt).not.toContain("洗白误判");
    expect(stage3Call.prompt).not.toContain("疑似4");
    expect(stage3Call.prompt).not.toContain("\"stage2Evaluation\"");

    // Authoritative score is 2/6 (only blank 1 is correct; blank 2 washout was blocked!)
    expect(result.score).toBe(2);
    expect(result.maxScore).toBe(6);
    expect(result.status).toBe("completed");
    expect(result.nextgenAudit?.arbiterSubquestionIds).toEqual(["2"]);
    expect(artifactSource.agentArtifacts?.some((a) => a.fileName === "nextgen-arbiter-2-expanded.webp")).toBe(true);

    const reliability = summarizeGradingReliability(result);
    expect(reliability.level).toBe("reliable");
    expect(reliability.pointReviewSubquestions).toBe(1);
  });

  it("marks needs_review conservatively if Stage 3 arbiter fails instead of silently dropping conflicts", async () => {
    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          regions: smallRubric.subquestions.map((sq) => ({
            subquestionId: sq.id,
            printedSlotBox: [100, 100, 300, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [120, 150, 260, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: `seg_${sq.id}`, layer: "active", text: "0", latex: "0", box: [120, 150, 260, 850], visualNote: "" }],
            structureSlots: emptySlots(),
            effectiveTranscription: "0",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }))
        },
        durationMs: 300,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          evaluations: smallRubric.subquestions.map((sq, idx) => ({
            subquestionId: sq.id,
            cropObservedAnswer: idx === 1 ? "4" : "0",
            agreesWithStage1Blind: idx !== 1,
            stage1OverrideEvidence: idx === 1 ? "疑似4" : "",
            referencedActiveSegmentIds: [`seg_${sq.id}`],
            finalAnswerStatus: idx === 1 ? "correct" : "incorrect",
            constraintChecks: { mathematicalEquivalence: idx === 1 ? "matched" : "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "test",
            confidence: 0.85,
            pointDecisions: [],
            appliedDeductions: []
          }))
        },
        durationMs: 320,
        outputMode: "json_schema"
      })
      .mockRejectedValueOnce(new Error("Gateway 504 timeout"));

    const imageBuffer = await makeStripImage();
    const { result } = await gradeStudentAnswer(nextgenConfig, {
      id: "arbiter-error",
      studentId: "S-ERR",
      fileName: "err.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric
    });

    expect(result.status).toBe("needs_review");
    expect(result.reviewReasons.some((r) => r.includes("prior_anchor_flip"))).toBe(true);
  });

  it("supports large-question NextGen grading with unconditional full credit on correct final answer, partial process credit, auditable absence anchors, and route prompt customization", async () => {
    const customConfig: ModelConfigInput = {
      ...nextgenConfig,
      modelRoutes: {
        nextgen_blind_perception: {
          endpoint: "teacher",
          model: "gemini-4-carbon-pro",
          systemPromptMode: "append",
          systemPrompt: "【本校补充规范：保留下标 m 与 0 的原始区分】"
        }
      }
    };

    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          regions: [
            {
              subquestionId: "Q1",
              printedSlotBox: [50, 40, 950, 420],
              hasHandwrittenInk: true,
              inkBoundingBox: [80, 70, 620, 360],
              presence: "confirmed_answer",
              inkSegments: [
                { segmentId: "q1_l1", layer: "active", text: "E = mg/q", latex: "E=\\frac{mg}{q}", box: [80, 70, 520, 220], visualNote: "跳步直接写出正确结果" }
              ],
              structureSlots: { ...emptySlots(), kind: "fraction", radicandOrNumerator: "mg", exponentOrDenominator: "q" },
              effectiveTranscription: "\\frac{mg}{q}",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              confidence: 0.97
            },
            {
              subquestionId: "Q2",
              printedSlotBox: [50, 450, 950, 950],
              hasHandwrittenInk: true,
              inkBoundingBox: [80, 480, 780, 890],
              presence: "confirmed_answer",
              inkSegments: [
                { segmentId: "q2_l1", layer: "active", text: "-qEx = 0 - 1/2 m v_0^2", latex: "-qEx=0-\\frac{1}{2}mv_0^2", box: [80, 480, 720, 620], visualNote: "" },
                { segmentId: "q2_l2", layer: "active", text: "只算了单程 x = mv_0^2/(2qE)", latex: "x=\\frac{mv_0^2}{2qE}", box: [80, 640, 740, 820], visualNote: "" }
              ],
              structureSlots: { ...emptySlots(), kind: "fraction", radicandOrNumerator: "mv_0^2", exponentOrDenominator: "2qE" },
              effectiveTranscription: "\\frac{mv_0^2}{2qE}",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              confidence: 0.95
            }
          ]
        },
        durationMs: 780,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          evaluations: [
            {
              subquestionId: "Q1",
              cropObservedAnswer: "\\frac{mg}{q}",
              agreesWithStage1Blind: true,
              stage1OverrideEvidence: "",
              referencedActiveSegmentIds: ["q1_l1"],
              // Final answer is correct -> gradingEngine grants unconditional 4/4 even though Q1P1 was skipped!
              finalAnswerStatus: "correct",
              constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "satisfied" },
              riskFlags: ["none"],
              reason: "最终答案 E=mg/q 完全正确",
              confidence: 0.98,
              pointDecisions: [
                { pointId: "Q1P1", status: "not_present", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: [], evidenceQuote: "", reason: "未写平衡方程", confidence: 0.95, requiresReview: false, reviewReason: "" },
                { pointId: "Q1P2", status: "satisfied", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: ["q1_l1"], evidenceQuote: "E=mg/q", reason: "结果正确", confidence: 0.98, requiresReview: false, reviewReason: "" }
              ],
              appliedDeductions: []
            },
            {
              subquestionId: "Q2",
              cropObservedAnswer: "\\frac{mv_0^2}{2qE}",
              agreesWithStage1Blind: true,
              stage1OverrideEvidence: "",
              referencedActiveSegmentIds: ["q2_l2"],
              finalAnswerStatus: "incorrect",
              constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "satisfied" },
              riskFlags: ["none"],
              reason: "漏算往返系数，得 2+1+0 = 3 分",
              confidence: 0.94,
              pointDecisions: [
                { pointId: "Q2P1", status: "satisfied", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: ["q2_l1"], evidenceQuote: "-qEx=0-1/2mv_0^2", reason: "动能定理正确", confidence: 0.96, requiresReview: false, reviewReason: "" },
                { pointId: "Q2P2", status: "not_satisfied", hasPartialScore: true, awardedScore: 1, evidenceSegmentIds: ["q2_l2"], evidenceQuote: "单程位移", reason: "完成单程分析给1分", confidence: 0.92, requiresReview: false, reviewReason: "" },
                { pointId: "Q2P3", status: "not_present", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: [], evidenceQuote: "", reason: "未得出正确总位移", confidence: 0.95, requiresReview: false, reviewReason: "" }
              ],
              appliedDeductions: []
            }
          ]
        },
        durationMs: 840,
        outputMode: "json_schema"
      });

    const pageBuffer = await makePageImage();
    const { result } = await gradeStudentAnswer(customConfig, {
      id: "large-nextgen-1",
      studentId: "S-LARGE-1",
      fileName: "large1.png",
      mimeType: "image/png",
      imageBuffer: pageBuffer,
      rubric: largeRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(2);
    const stage1Cfg = vi.mocked(callStructured).mock.calls[0]![0];
    const stage1Call = vi.mocked(callStructured).mock.calls[0]![1];
    expect(stage1Cfg.maxOutputTokens).toBe(32_768);
    expect(stage1Call.model).toBe("gemini-4-carbon-pro");
    expect(stage1Call.routeKey).toBe("nextgen_blind_perception");
    expect(stage1Call.system).toContain("零先验视觉盲读员");
    // NextGen no longer double-applies applyModelRouteSystemPrompt (delegated solely to modelClient.ts)
    expect(stage1Call.system).not.toContain("【教师模型设置·本步骤追加指令】");

    const stage2Call = vi.mocked(callStructured).mock.calls[1]![1];
    expect(stage2Call.prompt).toContain(
      "【本地确定性满分预检提示：小问 Q1 的零先验盲读表达式已与参考答案精确恒等，核对切图确认无涂改截断后可直接判 finalAnswerStatus=\"correct\" 且 pointDecisions 填 []，无需耗费算力推演中间过程分】"
    );
    expect(stage2Call.prompt).not.toContain("小问 Q2 的零先验盲读表达式已与参考答案精确恒等");
    expect(stage2Call.staticPrefixText).toContain("锁定版本完整评分标准");
    expect(stage2Call.promptCacheKey).toMatch(/^hz_[a-f0-9]{12}_v1_nextgen_rubric_judge$/);

    expect(result.gradingPipeline).toBe("nextgen_large");
    // Q1 = 4 (unconditional full credit from finalAnswer=correct) + Q2 = 3 (2 + 1 partial + 0) = 7 / 10
    expect(result.score).toBe(7);
    expect(result.maxScore).toBe(10);
    expect(result.scoreResolved).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.metrics.autoDecisionRate).toBe(1);
  });

  it("completes crystal-clear exact-match small-question sheets in a single Stage 1 call while preserving full visual replay artifacts", async () => {
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [40, 100, 240, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [60, 150, 190, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s1", layer: "active", text: "DB", latex: "DB", box: [60, 150, 190, 850], visualNote: "" }],
            structureSlots: { ...emptySlots(), kind: "choice_set", primaryValueOrMantissa: "DB" },
            effectiveTranscription: "DB",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.97
          },
          {
            subquestionId: "2",
            printedSlotBox: [350, 100, 540, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [390, 150, 450, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [390, 150, 450, 850], visualNote: "" }],
            structureSlots: { ...emptySlots(), primaryValueOrMantissa: "4" },
            effectiveTranscription: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "3",
            printedSlotBox: [670, 100, 910, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [700, 150, 860, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s3", layer: "active", text: "2\\sqrt{8}", latex: "2\\sqrt{8}", box: [700, 150, 860, 850], visualNote: "" }],
            structureSlots: { ...emptySlots(), kind: "radical", primaryValueOrMantissa: "2", radicandOrNumerator: "8" },
            effectiveTranscription: "2\\sqrt{8}",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.95
          }
        ]
      },
      durationMs: 480,
      outputMode: "json_schema"
    });

    const imageBuffer = await makeStripImage();
    const { result, artifactSource } = await gradeStudentAnswer(nextgenConfig, {
      id: "fast-full-credit-1",
      studentId: "S-FAST-FULL",
      fileName: "fast-full.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(result.gradingPipeline).toBe("nextgen_small");
    expect(result.score).toBe(6);
    expect(result.maxScore).toBe(6);
    expect(result.scoreResolved).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.nextgenAudit?.engineVersion).toBe("nextgen_v2");
    expect(result.nextgenAudit?.fastBlankExit).toBe(false);
    expect(result.nextgenAudit?.fastFullCreditExit).toBe(true);
    expect(result.nextgenAudit?.stage2DurationMs).toBe(0);
    expect(result.nextgenAudit?.stage3DurationMs).toBe(0);
    expect(result.nextgenAudit?.subquestions.every((s) => s.resolutionStage === "stage1_exact_match_fast_exit")).toBe(true);

    // Visual replay artifacts (anchor map + all 3 subquestion crops) must still be 100% preserved!
    expect(artifactSource.subquestionCrops?.length).toBe(3);
    expect(artifactSource.agentArtifacts?.map((a) => a.fileName)).toEqual([
      "nextgen-anchor-map.webp",
      "nextgen-audit.json"
    ]);

    const reliability = summarizeGradingReliability(result);
    expect(reliability.level).toBe("reliable");
    expect(reliability.finalAnswers.missingEvidence).toBe(0);
  });

  it("persists and restores gradingWorkflowVersion in encrypted configStore", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-nextgen-cfg-"));
    const prevAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = tempDir;
    try {
      vi.resetModules();
      const configStore = await import("../configStore.js");
      const saved = await configStore.saveModelConfig(nextgenConfig);
      expect(saved.gradingWorkflowVersion).toBe("nextgen");

      const loaded = await configStore.readModelConfig();
      expect(loaded?.gradingWorkflowVersion).toBe("nextgen");
    } finally {
      if (prevAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = prevAppData;
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("runs Direct-First single-pass grading in 1 model call when all small slots are high-confidence", async () => {
    const directConfig: ModelConfigInput = {
      ...nextgenConfig,
      nextgenBlindPerceptionEnabled: false
    };

    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        evaluations: [
          {
            subquestionId: "1",
            printedSlotBox: [40, 100, 310, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [70, 140, 260, 860],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [0, 0, 0, 0], visualNote: "清晰手写 BD" }],
            observedAnswer: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "手写 BD 与标准答案一致",
            confidence: 0.98,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "2",
            printedSlotBox: [350, 100, 540, 900],
            hasHandwrittenInk: false,
            inkBoundingBox: [0, 0, 0, 0],
            presence: "no_effective_answer",
            inkSegments: [{ segmentId: "s2_struck", layer: "struck_out", text: "13", latex: "", box: [0, 0, 0, 0], visualNote: "双斜线穿出外包络划除作废" }],
            observedAnswer: "",
            ambiguousCandidates: [],
            visualClarity: "legible_cursive",
            finalAnswerStatus: "missing",
            constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "原笔迹已被斜线全部划除未补写，按未作答处理",
            confidence: 0.93,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "3",
            printedSlotBox: [670, 100, 910, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [700, 150, 860, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s3", layer: "active", text: "4\\sqrt{2}", latex: "4\\sqrt{2}", box: [0, 0, 0, 0], visualNote: "清晰根式" }],
            observedAnswer: "4\\sqrt{2}",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "satisfied", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "手写根式与标准答案一致",
            confidence: 0.97,
            pointDecisions: [],
            appliedDeductions: []
          }
        ]
      },
      durationMs: 420,
      outputMode: "json_schema"
    });

    const imageBuffer = await makeStripImage();
    const { result, artifactSource } = await gradeStudentAnswer(directConfig, {
      id: "direct-single-pass-1",
      studentId: "S-DIRECT-1",
      fileName: "direct-1.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(vi.mocked(callStructured).mock.calls[0]?.[1]?.schemaName).toBe("nextgen_direct_evaluation");
    expect(result.score).toBe(4);
    expect(result.maxScore).toBe(6);
    expect(result.reviewReasons).toEqual([]);
    expect(result.subquestions[1]?.finalAnswerStatus).toBe("missing");
    expect(result.subquestions[1]?.studentFinalAnswer).toBe("");
    expect(result.subquestions[1]?.answerPresence).toBe("no_effective_answer");
    expect(result.nextgenAudit?.blindPerceptionBypassed).toBe(true);
    expect(result.nextgenAudit?.stage1DurationMs).toBe(0);
    expect(result.nextgenAudit?.stage3DurationMs).toBe(0);
    expect(result.nextgenAudit?.arbiterSubquestionIds).toEqual([]);
    expect(result.nextgenAudit?.subquestions.every((s) => s.resolutionStage === "stage1_direct_judge")).toBe(true);
    expect(artifactSource.subquestionCrops?.length).toBe(3);
  });

  it("escalates ONLY the low-confidence slot to Stage 3 in Direct-First mode and clears all-struck-out answer", async () => {
    const directConfig: ModelConfigInput = {
      ...nextgenConfig,
      nextgenBlindPerceptionEnabled: false
    };

    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          evaluations: [
            {
              subquestionId: "1",
              printedSlotBox: [40, 100, 310, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [70, 140, 260, 860],
              presence: "confirmed_answer",
              inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [0, 0, 0, 0], visualNote: "清晰 BD" }],
              observedAnswer: "BD",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              finalAnswerStatus: "correct",
              constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
              riskFlags: ["none"],
              reason: "BD 正确",
              confidence: 0.99,
              pointDecisions: [],
              appliedDeductions: []
            },
            {
              subquestionId: "2",
              printedSlotBox: [350, 100, 540, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [380, 120, 480, 860],
              presence: "probable_answer",
              inkSegments: [{ segmentId: "s2", layer: "active", text: "13", latex: "13", box: [0, 0, 0, 0], visualNote: "疑有斜线穿插" }],
              observedAnswer: "13",
              ambiguousCandidates: ["13", "15"],
              visualClarity: "heavy_alteration",
              finalAnswerStatus: "incorrect",
              constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
              riskFlags: ["alteration_conflict"],
              reason: "字迹有穿插涂改，置信度不足",
              confidence: 0.55,
              pointDecisions: [],
              appliedDeductions: []
            },
            {
              subquestionId: "3",
              printedSlotBox: [670, 100, 910, 900],
              hasHandwrittenInk: false,
              inkBoundingBox: [0, 0, 0, 0],
              presence: "no_effective_answer",
              inkSegments: [],
              observedAnswer: "",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              finalAnswerStatus: "missing",
              constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
              riskFlags: ["none"],
              reason: "未作答",
              confidence: 0.99,
              pointDecisions: [],
              appliedDeductions: []
            }
          ]
        },
        durationMs: 410,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          resolutions: [
            {
              subquestionId: "2",
              characterForensics: [
                { glyphPosition: 1, hasProtrudingStrikeLine: true, strikeDirection: "diagonal_tl_br", matchesSameStudentBaseline: false, underlyingGlyph: "B", verdict: "struck_out" }
              ],
              resolvedExpression: "",
              confirmedActiveSegmentIds: [],
              finalAnswerStatus: "missing",
              visualForensicSummary: "微距核验确认全部笔迹被斜线贯穿划除作废，未补写新答案",
              confidence: 0.96,
              requiresHumanReview: false,
              reviewReason: "",
              pointDecisions: []
            }
          ]
        },
        durationMs: 390,
        outputMode: "json_schema"
      });

    const imageBuffer = await makeStripImage();
    const { result } = await gradeStudentAnswer(directConfig, {
      id: "direct-escalated-2",
      studentId: "S-DIRECT-2",
      fileName: "direct-2.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(2);
    expect(vi.mocked(callStructured).mock.calls[1]?.[1]?.schemaName).toBe("nextgen_conflict_arbiter");
    expect(result.score).toBe(2);
    expect(result.nextgenAudit?.blindPerceptionBypassed).toBe(true);
    expect(result.nextgenAudit?.arbiterSubquestionIds).toEqual(["2"]);
    expect(result.nextgenAudit?.subquestions[0]?.resolutionStage).toBe("stage1_direct_judge");
    expect(result.nextgenAudit?.subquestions[1]?.resolutionStage).toBe("stage3_arbiter");
    expect(result.nextgenAudit?.subquestions[2]?.resolutionStage).toBe("stage1_direct_judge");
    expect(result.subquestions[1]?.finalAnswerStatus).toBe("missing");
    expect(result.subquestions[1]?.studentFinalAnswer).toBe("");
    expect(result.subquestions[1]?.answerPresence).toBe("no_effective_answer");
  });

  it("grades large questions in 1 Direct-First call including process points", async () => {
    const directConfig: ModelConfigInput = {
      ...nextgenConfig,
      nextgenBlindPerceptionEnabled: false
    };

    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        evaluations: [
          {
            subquestionId: "Q1",
            printedSlotBox: [50, 80, 900, 380],
            hasHandwrittenInk: true,
            inkBoundingBox: [50, 80, 900, 380],
            presence: "confirmed_answer",
            inkSegments: [
              { segmentId: "q1_l1", layer: "active", text: "qE=mg", latex: "qE=mg", box: [0, 0, 0, 0], visualNote: "平衡方程" },
              { segmentId: "q1_l2", layer: "active", text: "E=mg/q", latex: "\\frac{mg}{q}", box: [0, 0, 0, 0], visualNote: "最终场强" }
            ],
            observedAnswer: "\\frac{mg}{q}",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "satisfied" },
            riskFlags: ["none"],
            reason: "第(1)问完全正确",
            confidence: 0.96,
            pointDecisions: [
              { pointId: "Q1P1", status: "satisfied", hasPartialScore: false, awardedScore: 2, evidenceSegmentIds: ["q1_l1"], evidenceQuote: "qE=mg", reason: "平衡方程正确", confidence: 0.96, requiresReview: false, reviewReason: "" },
              { pointId: "Q1P2", status: "satisfied", hasPartialScore: false, awardedScore: 2, evidenceSegmentIds: ["q1_l2"], evidenceQuote: "E=mg/q", reason: "结果正确", confidence: 0.96, requiresReview: false, reviewReason: "" }
            ],
            appliedDeductions: []
          },
          {
            subquestionId: "Q2",
            printedSlotBox: [50, 420, 920, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [50, 420, 920, 900],
            presence: "confirmed_answer",
            inkSegments: [
              { segmentId: "q2_l1", layer: "active", text: "-qEx=0-1/2mv0^2", latex: "-qEx=0-\\frac{1}{2}mv_0^2", box: [0, 0, 0, 0], visualNote: "动能定理列式" }
            ],
            observedAnswer: "",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            finalAnswerStatus: "missing",
            constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "列出动能定理但未写最终结果",
            confidence: 0.92,
            pointDecisions: [
              { pointId: "Q2P1", status: "satisfied", hasPartialScore: false, awardedScore: 2, evidenceSegmentIds: ["q2_l1"], evidenceQuote: "-qEx=0-1/2mv0^2", reason: "动能定理正确", confidence: 0.94, requiresReview: false, reviewReason: "" },
              { pointId: "Q2P2", status: "not_present", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: ["q2_l1"], evidenceQuote: "", reason: "未写分段分析", confidence: 0.94, requiresReview: false, reviewReason: "" },
              { pointId: "Q2P3", status: "not_present", hasPartialScore: false, awardedScore: 0, evidenceSegmentIds: ["q2_l1"], evidenceQuote: "", reason: "未算出结果", confidence: 0.94, requiresReview: false, reviewReason: "" }
            ],
            appliedDeductions: []
          }
        ]
      },
      durationMs: 650,
      outputMode: "json_schema"
    });

    const imageBuffer = await makePageImage();
    const { result } = await gradeStudentAnswer(directConfig, {
      id: "direct-large-1",
      studentId: "S-DIRECT-LARGE",
      fileName: "direct-large.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: largeRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(result.gradingPipeline).toBe("nextgen_large");
    expect(result.score).toBe(6);
    expect(result.maxScore).toBe(10);
    expect(result.nextgenAudit?.blindPerceptionBypassed).toBe(true);
    expect(result.subquestions[0]?.score).toBe(4);
    expect(result.subquestions[1]?.score).toBe(2);
    expect(result.nextgenAudit?.subquestions.every((s) => s.resolutionStage === "stage1_direct_judge")).toBe(true);
  });

  it("differentially skips locked exact/blank slots in Stage 2 and completes mixed exact+blank sheets in 1 call", async () => {
    // 1) Mixed exact ("BD", "4") + blank ("") small sheet -> 1 call total without Stage 2!
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        regions: [
          {
            subquestionId: "1",
            printedSlotBox: [40, 100, 240, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [60, 150, 190, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "seg_1", layer: "active", text: "BD", visualNote: "清晰" }],
            effectiveTranscription: "BD",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.97
          },
          {
            subquestionId: "2",
            printedSlotBox: [350, 100, 540, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [390, 150, 450, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "seg_2", layer: "active", text: "4", visualNote: "清晰" }],
            effectiveTranscription: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.96
          },
          {
            subquestionId: "3",
            printedSlotBox: [670, 100, 910, 900],
            hasHandwrittenInk: false,
            inkBoundingBox: [0, 0, 0, 0],
            presence: "no_effective_answer",
            inkSegments: [],
            effectiveTranscription: "",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            confidence: 0.99
          }
        ]
      },
      durationMs: 420,
      outputMode: "json_schema"
    });

    const stripBuffer = await makeStripImage();
    const { result: lockedAllResult } = await gradeStudentAnswer(nextgenConfig, {
      id: "delta-all-locked",
      studentId: "S-DELTA-1",
      fileName: "delta-1.png",
      mimeType: "image/png",
      imageBuffer: stripBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(lockedAllResult.score).toBe(4);
    expect(lockedAllResult.nextgenAudit?.stage2DurationMs).toBe(0);
    // 4/6 is NOT full credit, so fastFullCreditExit must be false!
    expect(lockedAllResult.nextgenAudit?.fastFullCreditExit).toBe(false);

    // 2) Differential Stage 2: slot 1 locked ("BD"), slot 3 locked (blank), ONLY slot 2 ("5") sent to Stage 2
    vi.mocked(callStructured).mockReset();
    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          regions: [
            {
              subquestionId: "1",
              printedSlotBox: [40, 100, 240, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [60, 150, 190, 850],
              presence: "confirmed_answer",
              inkSegments: [{ segmentId: "seg_1", layer: "active", text: "BD", visualNote: "清晰" }],
              effectiveTranscription: "BD",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              confidence: 0.97
            },
            {
              subquestionId: "2",
              printedSlotBox: [350, 100, 540, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [390, 150, 450, 850],
              presence: "probable_answer",
              inkSegments: [{ segmentId: "seg_2", layer: "active", text: "5", visualNote: "数字 5" }],
              effectiveTranscription: "5",
              ambiguousCandidates: [],
              visualClarity: "legible_cursive",
              confidence: 0.88
            },
            {
              subquestionId: "3",
              printedSlotBox: [670, 100, 910, 900],
              hasHandwrittenInk: false,
              inkBoundingBox: [0, 0, 0, 0],
              presence: "no_effective_answer",
              inkSegments: [],
              effectiveTranscription: "",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              confidence: 0.99
            }
          ]
        },
        durationMs: 410,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          evaluations: [
            {
              subquestionId: "2",
              cropObservedAnswer: "5",
              agreesWithStage1Blind: true,
              stage1OverrideEvidence: "",
              referencedActiveSegmentIds: ["model-segment-1"],
              finalAnswerStatus: "incorrect",
              constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
              riskFlags: ["none"],
              reason: "5 != 4",
              confidence: 0.95,
              pointDecisions: [],
              appliedDeductions: []
            }
          ]
        },
        durationMs: 310,
        outputMode: "json_schema"
      });

    const { result: deltaResult } = await gradeStudentAnswer(nextgenConfig, {
      id: "delta-partial",
      studentId: "S-DELTA-2",
      fileName: "delta-2.png",
      mimeType: "image/png",
      imageBuffer: stripBuffer,
      rubric: smallRubric
    });

    expect(callStructured).toHaveBeenCalledTimes(2);
    const stage2Call = vi.mocked(callStructured).mock.calls[1]![1];
    // Stage 2 must receive ONLY anchorMapImage + slot 2 crop (2 images total instead of 4)
    expect(stage2Call.images?.length).toBe(2);
    expect(stage2Call.prompt).toContain("待审 subquestionId（2）");
    expect(stage2Call.prompt).toContain("已由 Stage 1 零先验与本地符号预检确定性锁定");
    expect(deltaResult.score).toBe(2);
    expect(deltaResult.subquestions[0]?.finalAnswerStatus).toBe("correct");
    expect(deltaResult.subquestions[1]?.finalAnswerStatus).toBe("incorrect");
    expect(deltaResult.subquestions[2]?.finalAnswerStatus).toBe("missing");
  });

  it("injects recognizedQuestionText/recognizedReferenceText fallback and strips referenceImages in Direct-First and Dual-Stage modes", async () => {
    const figurePng = await makeStripImage();
    const dummyRefBase64 = Buffer.from("LEGACY-FULL-REF-SCREENSHOT-DO-NOT-SEND").toString("base64");
    const figureBase64 = figurePng.toString("base64");
    const testRubric: Rubric = {
      ...smallRubric,
      recognizedQuestionText: "统一转录题干：实验轨道如图",
      recognizedReferenceText: "统一转录答案：(1) BD；(2) 4；(3) 4\\sqrt{2}"
    };

    // 1. Direct-First mode
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        evaluations: [
          { subquestionId: "1", printedSlotBox: [40, 100, 310, 900], hasHandwrittenInk: true, inkBoundingBox: [70, 140, 260, 860], presence: "confirmed_answer", inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [0, 0, 0, 0], visualNote: "清晰" }], observedAnswer: "BD", ambiguousCandidates: [], visualClarity: "crystal_clear", finalAnswerStatus: "correct", constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" }, riskFlags: ["none"], reason: "正确", confidence: 0.99, pointDecisions: [], appliedDeductions: [] },
          { subquestionId: "2", printedSlotBox: [350, 100, 540, 900], hasHandwrittenInk: true, inkBoundingBox: [390, 150, 450, 850], presence: "confirmed_answer", inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [0, 0, 0, 0], visualNote: "清晰" }], observedAnswer: "4", ambiguousCandidates: [], visualClarity: "crystal_clear", finalAnswerStatus: "correct", constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" }, riskFlags: ["none"], reason: "正确", confidence: 0.99, pointDecisions: [], appliedDeductions: [] },
          { subquestionId: "3", printedSlotBox: [670, 100, 910, 900], hasHandwrittenInk: true, inkBoundingBox: [700, 150, 860, 850], presence: "confirmed_answer", inkSegments: [{ segmentId: "s3", layer: "active", text: "4\\sqrt{2}", latex: "4\\sqrt{2}", box: [0, 0, 0, 0], visualNote: "清晰" }], observedAnswer: "4\\sqrt{2}", ambiguousCandidates: [], visualClarity: "crystal_clear", finalAnswerStatus: "correct", constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" }, riskFlags: ["none"], reason: "正确", confidence: 0.99, pointDecisions: [], appliedDeductions: [] }
        ]
      },
      durationMs: 120,
      outputMode: "json_schema"
    });

    const imageBuffer = await makeStripImage();
    await gradeStudentAnswer({ ...nextgenConfig, nextgenBlindPerceptionEnabled: false }, {
      id: "ng-text-fallback-direct",
      studentId: "S-NG-1",
      fileName: "ng-1.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: testRubric,
      questionText: "",
      referenceText: "见图片",
      questionImages: [{ mimeType: "image/png", base64: figureBase64, label: "[题图 1]" }],
      referenceImages: [{ mimeType: "image/png", base64: dummyRefBase64, label: "完整参考答案截图" }]
    });

    const directReq = vi.mocked(callStructured).mock.calls[0]![1];
    // Static question text, reference text, full rubric, and question figures live in staticPrefix* for Prompt Caching
    expect(directReq.staticPrefixText).toContain("统一转录题干：实验轨道如图");
    expect(directReq.staticPrefixText).toContain("统一转录答案：(1) BD；(2) 4；(3) 4\\sqrt{2}");
    expect(directReq.staticPrefixText).not.toContain("见图片");
    expect(directReq.promptCacheKey).toMatch(/^hz_[a-f0-9]{12}_v2_nextgen_rubric_judge_direct$/);
    expect(directReq.staticPrefixImages?.some((img) => img.base64 === figureBase64)).toBe(true);
    expect(directReq.staticPrefixImages?.some((img) => img.base64 === dummyRefBase64)).toBe(false);
    expect(directReq.images?.some((img) => img.base64 === dummyRefBase64)).toBe(false);

    // 2. Dual-Stage mode
    vi.mocked(callStructured).mockReset();
    clearBatchSlotPriorCacheForTests();
    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          regions: [
            { subquestionId: "1", printedSlotBox: [40, 100, 240, 900], hasHandwrittenInk: true, inkBoundingBox: [60, 150, 190, 850], presence: "confirmed_answer", inkSegments: [{ segmentId: "seg_1", layer: "active", text: "BD", visualNote: "清晰" }], effectiveTranscription: "BD", ambiguousCandidates: [], visualClarity: "crystal_clear", confidence: 0.97 },
            { subquestionId: "2", printedSlotBox: [350, 100, 540, 900], hasHandwrittenInk: true, inkBoundingBox: [390, 150, 450, 850], presence: "probable_answer", inkSegments: [{ segmentId: "seg_2", layer: "active", text: "5", visualNote: "数字 5" }], effectiveTranscription: "5", ambiguousCandidates: [], visualClarity: "legible_cursive", confidence: 0.88 },
            { subquestionId: "3", printedSlotBox: [670, 100, 910, 900], hasHandwrittenInk: false, inkBoundingBox: [0, 0, 0, 0], presence: "no_effective_answer", inkSegments: [], effectiveTranscription: "", ambiguousCandidates: [], visualClarity: "crystal_clear", confidence: 0.99 }
          ]
        },
        durationMs: 120,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          evaluations: [
            // Even if Stage 2 erroneously emits an evaluation for locked slot "1", locked Stage 1 decision must win
            { subquestionId: "1", cropObservedAnswer: "A", agreesWithStage1Blind: false, stage1OverrideEvidence: "误覆写", referencedActiveSegmentIds: ["seg_1"], finalAnswerStatus: "incorrect", constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" }, riskFlags: ["none"], reason: "尝试覆写已锁定空位", confidence: 0.9, pointDecisions: [], appliedDeductions: [] },
            { subquestionId: "2", cropObservedAnswer: "5", agreesWithStage1Blind: true, stage1OverrideEvidence: "", referencedActiveSegmentIds: ["model-segment-1"], finalAnswerStatus: "incorrect", constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" }, riskFlags: ["none"], reason: "5 != 4", confidence: 0.95, pointDecisions: [], appliedDeductions: [] }
          ]
        },
        durationMs: 120,
        outputMode: "json_schema"
      });

    const { result: dualResult } = await gradeStudentAnswer(nextgenConfig, {
      id: "ng-text-fallback-dual",
      studentId: "S-NG-2",
      fileName: "ng-2.png",
      mimeType: "image/png",
      imageBuffer,
      rubric: testRubric,
      questionText: "",
      referenceText: "",
      questionImages: [{ mimeType: "image/png", base64: figureBase64, label: "[题图 1]" }],
      referenceImages: [{ mimeType: "image/png", base64: dummyRefBase64, label: "完整参考答案截图" }]
    });

    const stage1Req = vi.mocked(callStructured).mock.calls[0]![1];
    const stage2Req = vi.mocked(callStructured).mock.calls[1]![1];
    // Stage 1 zero-prior blind perception sees ONLY the student sheet (no reference leakage or template figures)
    expect(stage1Req.images?.some((img) => img.base64 === dummyRefBase64)).toBe(false);
    expect(stage2Req.staticPrefixText).toContain("统一转录题干：实验轨道如图");
    expect(stage2Req.staticPrefixText).toContain("统一转录答案：(1) BD；(2) 4；(3) 4\\sqrt{2}");
    expect(stage2Req.promptCacheKey).toMatch(/^hz_[a-f0-9]{12}_v2_nextgen_rubric_judge$/);
    expect(stage2Req.staticPrefixImages?.some((img) => img.base64 === figureBase64)).toBe(true);
    expect(stage2Req.staticPrefixImages?.some((img) => img.base64 === dummyRefBase64)).toBe(false);
    expect(stage2Req.images?.some((img) => img.base64 === dummyRefBase64)).toBe(false);
    // Locked slot 1 stayed "correct" despite Stage 2 attempting to overwrite it
    expect(dualResult.subquestions[0]?.finalAnswerStatus).toBe("correct");
  });
});
