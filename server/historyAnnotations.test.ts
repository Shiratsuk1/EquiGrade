import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelConfigInput, Rubric } from "../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "./historyStore.js";

function makeRubric(): Rubric {
  return {
    title: "15.滑块与传送带综合问题",
    recognizedQuestionText: "滑块以初速度滑上传送带，求加速度与位移。",
    recognizedReferenceText: "(1) a=2m/s^2 (2) x=4m",
    version: 1,
    status: "saved",
    questionType: "large",
    totalScore: 10,
    warnings: [],
    subquestions: [
      {
        id: "1",
        title: "(1) 加速度",
        maxScore: 4,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "2", unit: "m/s^2" }],
        scorePoints: [
          { id: "1-1", title: "牛顿第二定律", description: "", score: 2, type: "formula", expected: "f=ma" },
          { id: "1-2", title: "加速度结果", description: "", score: 2, type: "result", expected: "a=2m/s^2" }
        ],
        deductions: []
      }
    ]
  };
}

function makeTemplate(records: AnalyticsTemplateRecordSnapshot[] = []): AnalyticsTemplateSnapshot {
  const rubric = makeRubric();
  return {
    id: "11111111-2222-3333-4444-555555555555",
    title: rubric.title,
    builtIn: false,
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-20T01:00:00.000Z",
    questionText: rubric.recognizedQuestionText,
    referenceText: rubric.recognizedReferenceText ?? "",
    rubric,
    records
  };
}

function makeConfig(): ModelConfigInput {
  return {
    name: "test",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test-1234567890",
    visionModel: "deepseek-v4.1-flash",
    textModel: "deepseek-v4.1-flash",
    timeoutMs: 60_000,
    maxRetries: 1,
    maxConcurrency: 2,
    maxOutputTokens: 8192,
    unreadableReviewThreshold: 2,
    supportsJsonSchema: true,
    supportsJsonObject: true,
    supportsBase64Images: true,
    enabled: true
  };
}

const tempDirs: string[] = [];
const originalAppDataDir = process.env.APP_DATA_DIR;

afterEach(async () => {
  vi.restoreAllMocks();
  if (originalAppDataDir === undefined) delete process.env.APP_DATA_DIR;
  else process.env.APP_DATA_DIR = originalAppDataDir;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("historyAnnotations: redaction, evidence mapping, validation, and corrupted cache recovery", () => {
  it("redacts 2-character Chinese student names while preserving physics terms and short numbers", async () => {
    const mod = await import("./historyAnnotations.js");
    const rubric = makeRubric();
    const template = makeTemplate();

    const recordWithChineseName: AnalyticsTemplateRecordSnapshot = {
      id: "rec-name",
      createdAt: "2026-11-20T01:00:00.000Z",
      answerImageUrl: "/api/history-assets/tpl/a.png",
      result: {
        id: "res-name",
        studentId: "高三1班_张三_01",
        fileName: "李四.png",
        score: 2,
        maxScore: 10,
        status: "completed",
        reviewReasons: [],
        metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 100 },
        modelName: "test",
        rubricVersion: 1,
        evidence: {
          lines: [
            { id: "e1", text: "张三答：李四记速度和弹簧受力 F=12N，a=2m/s^2", status: "active", confidence: 0.95 }
          ],
          finalAnswers: [],
          ambiguities: []
        },
        subquestions: [
          {
            id: "1",
            title: "(1)",
            score: 2,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "张三写 3",
            finalAnswerEvidenceLineIds: ["e1"],
            decisions: [],
            deductions: []
          }
        ]
      },
      rubricSnapshot: rubric
    };

    const extracted = mod.extractAnnotationRecordInput(template, recordWithChineseName);
    expect(extracted.lines[0]!.text).not.toContain("张三");
    expect(extracted.lines[0]!.text).not.toContain("李四");
    expect(extracted.lines[0]!.text).toContain("[已隐去]");
    expect(extracted.lines[0]!.text).toContain("速度");
    expect(extracted.lines[0]!.text).toContain("弹簧");
    expect(extracted.lines[0]!.text).toContain("12N");
    expect(extracted.subquestions[0]!.studentFinalAnswer).not.toContain("张三");

    // Ensure physics terms used as fileName/studentId (e.g. "速度" / "12") are NOT redacted out of formulas
    const recordPhysicsFilename: AnalyticsTemplateRecordSnapshot = {
      ...recordWithChineseName,
      id: "rec-phys",
      result: {
        ...recordWithChineseName.result,
        id: "res-phys",
        studentId: "12",
        fileName: "速度.png",
        evidence: {
          lines: [
            { id: "e1", text: "速度 v = 12 m/s，弹簧弹力 F = 12 N", status: "active", confidence: 0.95 }
          ],
          finalAnswers: [],
          ambiguities: []
        }
      }
    };
    const extractedPhys = mod.extractAnnotationRecordInput(template, recordPhysicsFilename);
    expect(extractedPhys.lines[0]!.text).toBe("速度 v = 12 m/s，弹簧弹力 F = 12 N");
  });

  it("maps deduplicated evidence.lines aliases to the retained L# and preserves all lines sharing a blockId", async () => {
    const mod = await import("./historyAnnotations.js");
    const rubric = makeRubric();
    const template = makeTemplate();

    // Case 1: duplicate evidence.lines entries with different originalIds -> alias preserved
    const dupLinesRecord: AnalyticsTemplateRecordSnapshot = {
      id: "rec-dup-lines",
      createdAt: "2026-11-20T01:00:00.000Z",
      answerImageUrl: "/api/history-assets/tpl/dup.png",
      result: {
        id: "res-dup-lines",
        studentId: "zhixue:abc",
        fileName: "dup.png",
        score: 2,
        maxScore: 10,
        status: "completed",
        reviewReasons: [],
        metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 100 },
        modelName: "test",
        rubricVersion: 1,
        evidence: {
          lines: [
            { id: "ev-first", text: "F = ma = 4N", region: [10, 20, 100, 30], status: "active", confidence: 0.95 },
            { id: "ev-duplicate", text: "F = ma = 4N", region: [10, 20, 100, 30], status: "active", confidence: 0.92 },
            { id: "missing-audit-1", text: "缺失审验锚点：未写", status: "uncertain", confidence: 0.5 }
          ],
          finalAnswers: [],
          ambiguities: []
        },
        subquestions: [
          {
            id: "1",
            title: "(1)",
            score: 2,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "4N",
            // References the deduplicated second line's originalId!
            finalAnswerEvidenceLineIds: ["ev-duplicate"],
            decisions: [],
            deductions: []
          }
        ]
      },
      rubricSnapshot: rubric
    };

    const extractedDup = mod.extractAnnotationRecordInput(template, dupLinesRecord);
    expect(extractedDup.lines).toHaveLength(1);
    expect(extractedDup.lines[0]!.id).toBe("L1");
    expect(extractedDup.subquestions[0]!.evidenceIds).toEqual(["L1"]);

    // Case 2: multiple OCR lines sharing the same blockId -> BOTH L1 and L2 resolved without overwriting
    const multiLineBlockRecord: AnalyticsTemplateRecordSnapshot = {
      ...dupLinesRecord,
      id: "rec-multiblock",
      result: {
        ...dupLinesRecord.result,
        id: "res-multiblock",
        ocrTranscription: {
          blockCount: 1,
          verifiedBlockCount: 1,
          missingBlockIds: [],
          lines: [
            { id: "ocr-1", blockId: "block-01", blockLabel: "answer", ocrScore: 0.98, text: "f = \\mu mg", status: "active", confidence: 0.98 },
            { id: "ocr-2", blockId: "block-01", blockLabel: "answer", ocrScore: 0.97, text: "a = 2 m/s^2", status: "active", confidence: 0.97 }
          ]
        },
        subquestions: [
          {
            id: "1",
            title: "(1)",
            score: 4,
            maxScore: 4,
            finalAnswerStatus: "correct",
            studentFinalAnswer: "2",
            finalAnswerEvidenceLineIds: ["triage-1-block-01"],
            decisions: [],
            deductions: []
          }
        ]
      }
    };

    const extractedBlock = mod.extractAnnotationRecordInput(template, multiLineBlockRecord);
    expect(extractedBlock.lines.map((l) => l.id)).toEqual(["L1", "L2"]);
    expect(extractedBlock.subquestions[0]!.evidenceIds).toEqual(["L1", "L2"]);
  });

  it("short-circuits with a validation error when effectiveRecords is empty without calling LLM", async () => {
    vi.resetModules();
    const callStructuredMock = vi.fn();
    vi.doMock("./modelClient.js", () => ({ callStructured: callStructuredMock }));
    const mod = await import("./historyAnnotations.js");

    await expect(
      mod.generateHistorySynthesis({
        config: makeConfig(),
        template: makeTemplate([]),
        effectiveRecords: [],
        operationId: "op-empty"
      })
    ).rejects.toThrow(/尚无有效批改记录/);
    expect(callStructuredMock).not.toHaveBeenCalled();
  });

  it("degrades corrupted JSON (SyntaxError) and schema-mismatched (ZodError) cache files to cache miss and regenerates", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hz-hist-ann-"));
    tempDirs.push(tempDir);
    process.env.APP_DATA_DIR = tempDir;

    vi.resetModules();
    const callStructuredMock = vi.fn(async (_cfg: unknown, req: { schemaName: string; validate?: (raw: unknown) => unknown }) => {
      if (req.schemaName === "history_answer_annotation") {
        const raw = {
          comment: "学生列式有误。",
          subquestions: [
            {
              subquestionId: "1",
              status: "wrong",
              lastSupportedStep: "牛顿第二定律",
              firstBreak: "摩擦方向判断错误",
              downstreamEffects: "导致加速度符号错误",
              evidenceIds: ["L1"]
            }
          ]
        };
        return { data: req.validate ? req.validate(raw) : raw, durationMs: 10 };
      }
      const rawSynth = {
        summary: "本批集中错在摩擦方向判断。",
        findings: [
          {
            id: "F01",
            conclusion: "滑动摩擦力方向判反导致加速度出错",
            kind: "within_question",
            denominatorDefinition: "全班有效卷",
            memberCount: 1,
            denominatorCount: 1,
            members: ["样本 #001"],
            denominator: ["ALL_EFFECTIVE"],
            examples: [
              {
                sampleId: "样本 #001",
                evidenceIds: ["L1"],
                interpretation: "写成 f=-ma",
                counterexample: false
              }
            ]
          }
        ]
      };
      return { data: req.validate ? req.validate(rawSynth) : rawSynth, durationMs: 12 };
    });

    vi.doMock("./modelClient.js", () => ({ callStructured: callStructuredMock }));

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mod = await import("./historyAnnotations.js");
    const rubric = makeRubric();
    const record: AnalyticsTemplateRecordSnapshot = {
      id: "rec-corrupt-1",
      createdAt: "2026-11-20T01:00:00.000Z",
      answerImageUrl: "/api/history-assets/tpl/c1.png",
      result: {
        id: "res-corrupt-1",
        studentId: "zhixue:s1",
        fileName: "c1.png",
        score: 0,
        maxScore: 10,
        status: "completed",
        reviewReasons: [],
        metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 100 },
        modelName: "test",
        rubricVersion: 1,
        evidence: {
          lines: [{ id: "line-1", text: "f = -ma", status: "active", confidence: 0.95 }],
          finalAnswers: [],
          ambiguities: []
        },
        subquestions: [
          {
            id: "1",
            title: "(1)",
            score: 0,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "-2",
            finalAnswerEvidenceLineIds: ["line-1"],
            decisions: [],
            deductions: []
          }
        ]
      },
      rubricSnapshot: rubric
    };
    const template = makeTemplate([record]);
    const config = makeConfig();

    // First run to populate cache files
    const first = await mod.generateHistorySynthesis({
      config,
      template,
      effectiveRecords: [record],
      operationId: "op-first"
    });
    expect(first.data.findings).toHaveLength(1);
    expect(callStructuredMock).toHaveBeenCalledTimes(2);

    // Corrupt BOTH the per-record cache (SyntaxError) and synthesis cache (ZodError)
    const folder = path.join(tempDir, "history-annotations", template.id);
    const recordsDir = path.join(folder, "records");
    const { readdir } = await import("node:fs/promises");
    const recFiles = await readdir(recordsDir);
    expect(recFiles.length).toBeGreaterThan(0);
    await writeFile(path.join(recordsDir, recFiles[0]!), "{broken-json", "utf8");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, `synthesis-${first.digest}.json`), JSON.stringify({ wrongField: 123 }), "utf8");
    await writeFile(path.join(folder, `draft-${first.digest}.json`), JSON.stringify({ wrongDraft: true }), "utf8");

    // Second run MUST NOT throw; it warns and regenerates cleanly!
    callStructuredMock.mockClear();
    const second = await mod.generateHistorySynthesis({
      config,
      template,
      effectiveRecords: [record],
      operationId: "op-second"
    });
    expect(second.data.findings).toHaveLength(1);
    expect(callStructuredMock).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalled();
  });
});
