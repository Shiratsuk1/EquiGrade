import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelConfigInput, Rubric } from "../../shared/types.js";

vi.mock("../../server/modelClient.js", () => ({
  callStructured: vi.fn(),
  resolveReviewModelConfig: (cfg: ModelConfigInput) => cfg
}));

import { callStructured } from "../../server/modelClient.js";
import { preprocessStudentAnswerImage } from "../../server/imagePreprocess.js";
import { gradeWithNextGenPipeline } from "../../server/nextgenGrading/index.js";
import { clearBatchSlotPriorCacheForTests } from "../../server/nextgenGrading/visualComposer.js";
import { beginOperation, releaseOperationModelCalls } from "../../server/systemLog.js";
import { ABLATION_PRESET_ORDER } from "./ablationPresets.js";
import { runAblationBenchmark } from "./ablationRunner.js";

const projectRoot = path.resolve(import.meta.dirname, "..", "..");

const mockModelConfig: ModelConfigInput = {
  name: "Mock Ablation VLM",
  baseUrl: "https://example.invalid/v1",
  apiKey: "sk-mock-never-sent",
  visionModel: "mock-vlm",
  textModel: "mock-vlm",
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

const sampleSmallRubric: Rubric = {
  title: "牛顿定律小题",
  recognizedQuestionText: "(1) 选出正确选项；(2) 求比值",
  version: 1,
  status: "saved",
  questionType: "small",
  totalScore: 4,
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
    }
  ]
};

async function makeDummyImageBuffer(): Promise<Buffer> {
  return sharp({
    create: { width: 640, height: 120, channels: 3, background: { r: 252, g: 252, b: 250 } }
  })
    .png()
    .toBuffer();
}

describe("6-group ablation dry-run pipeline, JSONL resume cache, and CLI", () => {
  let tempDir = "";

  beforeEach(async () => {
    vi.mocked(callStructured).mockReset();
    clearBatchSlotPriorCacheForTests();
    tempDir = await mkdtemp(path.join(os.tmpdir(), "equigrade-ablation-test-"));
  });

  afterEach(async () => {
    if (tempDir && existsSync(tempDir)) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("runs all 6 ablation presets offline in dry-run mode, generates all artifacts, and hits JSONL cache on resume", async () => {
    const outDir = path.join(tempDir, "run-1");
    const cachePath = path.join(tempDir, "shared-cache.jsonl");

    const first = await runAblationBenchmark({
      projectRoot,
      presets: [...ABLATION_PRESET_ORDER],
      useSynthetic: true,
      syntheticCount: 12,
      dryRun: true,
      seed: 101,
      temperature: 0,
      bootstrapIterations: 1000,
      outDir,
      cachePath,
      resume: true,
      quiet: true
    });

    // Zero external model API calls in dry-run
    expect(callStructured).not.toHaveBeenCalled();
    expect(first.executedCount).toBe(6 * 12);
    expect(first.resumedCount).toBe(0);
    expect(first.evaluation.presets.map((p) => p.preset)).toEqual([...ABLATION_PRESET_ORDER]);
    expect(first.evaluation.pairwiseComparisons.length).toBe(5);

    for (const p of [
      first.reportMarkdownPath,
      first.summaryJsonPath,
      first.detailsCsvPath,
      first.riskCoverageSvgPath,
      first.riskCoverageHtmlPath,
      first.cachePath
    ]) {
      expect(existsSync(p)).toBe(true);
    }

    const md = await readFile(first.reportMarkdownPath, "utf8");
    expect(md).toContain("B1: Single-Pass VLM");
    expect(md).toContain("B2: OCR/HMER + LLM");
    expect(md).toContain("Ours: Full NextGen");
    expect(md).toContain("Wilcoxon");
    expect(md).toContain("Risk–Coverage Curve");

    const csv = await readFile(first.detailsCsvPath, "utf8");
    const csvLines = csv.trim().split(/\r?\n/);
    expect(csvLines.length).toBe(1 + 6 * 12);

    const svg = await readFile(first.riskCoverageSvgPath, "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("Risk–Coverage Curve");
    expect((svg.match(/<path /g) ?? []).length).toBe(6);

    const html = await readFile(first.riskCoverageHtmlPath, "utf8");
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<svg");

    // Second run with the same JSONL cache must resume 100% of records with identical metrics
    const second = await runAblationBenchmark({
      projectRoot,
      presets: [...ABLATION_PRESET_ORDER],
      useSynthetic: true,
      syntheticCount: 12,
      dryRun: true,
      seed: 101,
      temperature: 0,
      bootstrapIterations: 1000,
      outDir: path.join(tempDir, "run-2"),
      cachePath,
      resume: true,
      quiet: true
    });

    expect(second.executedCount).toBe(0);
    expect(second.resumedCount).toBe(6 * 12);
    expect(second.evaluation.presets.map((p) => p.qwk)).toEqual(first.evaluation.presets.map((p) => p.qwk));
  });

  it("executes scripts/benchmark-nextgen.mjs --dry-run --synthetic cleanly as a CLI subprocess", async () => {
    const cliOutDir = path.join(tempDir, "cli-dry-run");
    const proc = spawnSync(
      process.execPath,
      [
        path.join(projectRoot, "scripts", "benchmark-nextgen.mjs"),
        "--dry-run",
        "--synthetic",
        "--synthetic-count",
        "10",
        "--bootstrap",
        "200",
        "--seed",
        "77",
        "--out-dir",
        cliOutDir
      ],
      {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 60_000
      }
    );

    expect(proc.status).toBe(0);
    expect(existsSync(path.join(cliOutDir, "ablation-report.md"))).toBe(true);
    expect(existsSync(path.join(cliOutDir, "ablation-summary.json"))).toBe(true);
    expect(existsSync(path.join(cliOutDir, "ablation-details.csv"))).toBe(true);
    expect(existsSync(path.join(cliOutDir, "risk-coverage-curve.svg"))).toBe(true);
    expect(existsSync(path.join(cliOutDir, "risk-coverage-curve.html"))).toBe(true);
    expect(existsSync(path.join(cliOutDir, "ablation-cache.jsonl"))).toBe(true);
  });
});

describe("NextGen read-only ablation switches (mocked callStructured, zero live API calls)", () => {
  beforeEach(() => {
    vi.mocked(callStructured).mockReset();
    clearBatchSlotPriorCacheForTests();
  });

  async function runPipelineWithMock(
    ablation: Parameters<typeof gradeWithNextGenPipeline>[1]["ablation"]
  ) {
    const imageBuffer = await makeDummyImageBuffer();
    const preparation = await preprocessStudentAnswerImage({ imageBuffer, mimeType: "image/png" });
    const studentImage = {
      mimeType: preparation.mimeType,
      base64: preparation.buffer.toString("base64"),
      label: "test"
    };
    const opId = beginOperation("grading", "ablation-unit", "nextgen_blind_perception");
    try {
      return await gradeWithNextGenPipeline(
        mockModelConfig,
        {
          id: "ablation-unit-1",
          studentId: "S-UNIT",
          fileName: "unit.png",
          mimeType: "image/png",
          imageBuffer,
          rubric: sampleSmallRubric,
          ablation
        },
        opId,
        { preparation, studentImage, modelImages: [studentImage] },
        {
          preprocessedStudentAnswer: {
            buffer: preparation.buffer,
            mimeType: preparation.mimeType,
            fileName: "preprocessed.png"
          },
          questionImages: [],
          referenceImages: [],
          rubric: sampleSmallRubric
        }
      );
    } finally {
      releaseOperationModelCalls(opId);
    }
  }

  it("A1 (leakReferenceToStage1) exposes reference answers to Stage 1 while default Full keeps zero-prior isolation", async () => {
    const stage1Payload = {
      isSheetEntirelyBlank: false,
      regions: [
        {
          subquestionId: "1",
          printedSlotBox: [20, 100, 300, 900],
          hasHandwrittenInk: true,
          inkBoundingBox: [40, 150, 260, 850],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "s1", layer: "active", text: "BC", latex: "BC", box: [40, 150, 260, 850], visualNote: "" }],
          effectiveTranscription: "BC",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.96
        },
        {
          subquestionId: "2",
          printedSlotBox: [340, 100, 620, 900],
          hasHandwrittenInk: true,
          inkBoundingBox: [360, 150, 580, 850],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [360, 150, 580, 850], visualNote: "" }],
          effectiveTranscription: "4",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.96
        }
      ]
    };
    const stage2Payload = {
      evaluations: [
        {
          subquestionId: "1",
          cropObservedAnswer: "BC",
          agreesWithStage1Blind: true,
          stage1OverrideEvidence: "",
          referencedActiveSegmentIds: ["s1"],
          finalAnswerStatus: "incorrect",
          constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
          riskFlags: ["none"],
          reason: "BC != BD",
          confidence: 0.95,
          pointDecisions: [],
          appliedDeductions: []
        }
      ]
    };

    // Default (undefined ablation): Stage 1 prompt must NOT leak reference answer "BD"
    vi.mocked(callStructured)
      .mockResolvedValueOnce({ data: stage1Payload, durationMs: 100, outputMode: "json_schema" })
      .mockResolvedValueOnce({ data: stage2Payload, durationMs: 100, outputMode: "json_schema" });

    await runPipelineWithMock(undefined);
    const defaultStage1Prompt = vi.mocked(callStructured).mock.calls[0]![1].prompt;
    expect(defaultStage1Prompt).not.toContain("BD");

    // A1 (leakReferenceToStage1: true): Stage 1 prompt explicitly exposes reference answers
    vi.mocked(callStructured).mockReset();
    vi.mocked(callStructured)
      .mockResolvedValueOnce({ data: stage1Payload, durationMs: 100, outputMode: "json_schema" })
      .mockResolvedValueOnce({ data: stage2Payload, durationMs: 100, outputMode: "json_schema" });

    await runPipelineWithMock({ preset: "A1", leakReferenceToStage1: true });
    const a1Stage1Prompt = vi.mocked(callStructured).mock.calls[0]![1].prompt;
    expect(a1Stage1Prompt).toContain("BD");
    expect(a1Stage1Prompt).toContain("A1 (w/o Zero-Prior)");
  });

  it("A2 (disableInkLayering) collapses struck_out ink layers into flat single-layer transcription", async () => {
    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          regions: [
            {
              subquestionId: "1",
              printedSlotBox: [20, 100, 300, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [40, 150, 260, 850],
              presence: "confirmed_answer",
              inkSegments: [
                { segmentId: "s1_del", layer: "struck_out", text: "BD", latex: "BD", box: [40, 150, 120, 850], visualNote: "crossed" },
                { segmentId: "s1_act", layer: "active", text: "BC", latex: "BC", box: [130, 150, 260, 850], visualNote: "active" }
              ],
              effectiveTranscription: "BC",
              ambiguousCandidates: [],
              visualClarity: "legible_cursive",
              confidence: 0.9
            },
            {
              subquestionId: "2",
              printedSlotBox: [340, 100, 620, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [360, 150, 580, 850],
              presence: "confirmed_answer",
              inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [360, 150, 580, 850], visualNote: "" }],
              effectiveTranscription: "4",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              confidence: 0.96
            }
          ]
        },
        durationMs: 100,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          evaluations: [
            {
              subquestionId: "1",
              cropObservedAnswer: "BC",
              agreesWithStage1Blind: true,
              stage1OverrideEvidence: "",
              referencedActiveSegmentIds: ["1_flat_1"],
              finalAnswerStatus: "incorrect",
              constraintChecks: { mathematicalEquivalence: "mismatched", significantFigures: "not_required", unitAndDirection: "not_required" },
              riskFlags: ["none"],
              reason: "incorrect",
              confidence: 0.9,
              pointDecisions: [],
              appliedDeductions: []
            }
          ]
        },
        durationMs: 100,
        outputMode: "json_schema"
      });

    const result = await runPipelineWithMock({ preset: "A2", disableInkLayering: true });
    const sq1Audit = result.nextgenAudit?.subquestions.find((s) => s.subquestionId === "1");
    expect(sq1Audit?.stage1Blind.inkSegments.length).toBe(1);
    expect(sq1Audit?.stage1Blind.inkSegments[0]?.layer).toBe("active");
    expect(sq1Audit?.stage1Blind.structureSlots.kind).toBe("plain");
  });

  it("A3 (disableReconcilerAndSymbolic) bypasses anti-washout conflict escalation and Stage 3 arbiter", async () => {
    vi.mocked(callStructured)
      .mockResolvedValueOnce({
        data: {
          isSheetEntirelyBlank: false,
          regions: [
            {
              subquestionId: "1",
              printedSlotBox: [20, 100, 300, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [40, 150, 260, 850],
              presence: "no_effective_answer",
              inkSegments: [
                { segmentId: "s1_del", layer: "struck_out", text: "BD", latex: "BD", box: [40, 150, 260, 850], visualNote: "crossed out" }
              ],
              effectiveTranscription: "",
              ambiguousCandidates: [],
              visualClarity: "heavy_alteration",
              confidence: 0.9
            },
            {
              subquestionId: "2",
              printedSlotBox: [340, 100, 620, 900],
              hasHandwrittenInk: true,
              inkBoundingBox: [360, 150, 580, 850],
              presence: "confirmed_answer",
              inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [360, 150, 580, 850], visualNote: "" }],
              effectiveTranscription: "4",
              ambiguousCandidates: [],
              visualClarity: "crystal_clear",
              confidence: 0.96
            }
          ]
        },
        durationMs: 100,
        outputMode: "json_schema"
      })
      .mockResolvedValueOnce({
        data: {
          evaluations: [
            {
              subquestionId: "1",
              cropObservedAnswer: "BD",
              agreesWithStage1Blind: false,
              stage1OverrideEvidence: "washed out struck ink",
              referencedActiveSegmentIds: ["s1_del"],
              finalAnswerStatus: "correct",
              constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
              riskFlags: ["none"],
              reason: "model falsely washed out struck ink",
              confidence: 0.92,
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
              reason: "correct",
              confidence: 0.96,
              pointDecisions: [],
              appliedDeductions: []
            }
          ]
        },
        durationMs: 100,
        outputMode: "json_schema"
      });

    const result = await runPipelineWithMock({ preset: "A3", disableReconcilerAndSymbolic: true });
    // Stage 3 arbiter is NOT called; Stage 2's washout verdict is accepted raw
    expect(callStructured).toHaveBeenCalledTimes(2);
    expect(result.nextgenAudit?.arbiterSubquestionIds).toEqual([]);
    expect(result.score).toBe(4);
  });

  it("B1 (singlePassDirect) completes in 1 direct VLM call without triggering Stage 3 arbiter", async () => {
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: {
        isSheetEntirelyBlank: false,
        evaluations: [
          {
            subquestionId: "1",
            printedSlotBox: [20, 100, 300, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [40, 150, 260, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s1", layer: "active", text: "BD", latex: "BD", box: [40, 150, 260, 850], visualNote: "" }],
            observedAnswer: "BD",
            ambiguousCandidates: ["BC"],
            visualClarity: "heavy_alteration",
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["ambiguous_glyph"],
            reason: "single pass direct",
            confidence: 0.55,
            pointDecisions: [],
            appliedDeductions: []
          },
          {
            subquestionId: "2",
            printedSlotBox: [340, 100, 620, 900],
            hasHandwrittenInk: true,
            inkBoundingBox: [360, 150, 580, 850],
            presence: "confirmed_answer",
            inkSegments: [{ segmentId: "s2", layer: "active", text: "4", latex: "4", box: [360, 150, 580, 850], visualNote: "" }],
            observedAnswer: "4",
            ambiguousCandidates: [],
            visualClarity: "crystal_clear",
            finalAnswerStatus: "correct",
            constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
            riskFlags: ["none"],
            reason: "single pass direct",
            confidence: 0.95,
            pointDecisions: [],
            appliedDeductions: []
          }
        ]
      },
      durationMs: 120,
      outputMode: "json_schema"
    });

    const result = await runPipelineWithMock({ preset: "B1", singlePassDirect: true, disableReconcilerAndSymbolic: true });
    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(result.nextgenAudit?.blindPerceptionBypassed).toBe(true);
    expect(result.nextgenAudit?.arbiterSubquestionIds).toEqual([]);
    expect(result.score).toBe(4);
  });
});
