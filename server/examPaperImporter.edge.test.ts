import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GradingTemplateSummary, ModelConfigInput, StructuredRubricResult } from "../shared/types.js";
import type { StructuredWordDocument } from "./documentExtractor.js";

const mockCallStructured = vi.fn();
const mockStructureRubric = vi.fn();
const mockSaveTemplate = vi.fn();
const mockReadModelConfig = vi.fn();

vi.mock("./modelClient.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./modelClient.js")>();
  return {
    ...actual,
    callStructured: (...args: unknown[]) => mockCallStructured(...args)
  };
});

vi.mock("./workflows.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workflows.js")>();
  return {
    ...actual,
    structureRubric: (...args: unknown[]) => mockStructureRubric(...args)
  };
});

vi.mock("./historyStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./historyStore.js")>();
  return {
    ...actual,
    saveTemplate: (...args: unknown[]) => mockSaveTemplate(...args)
  };
});

vi.mock("./configStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./configStore.js")>();
  return {
    ...actual,
    readModelConfig: (...args: unknown[]) => mockReadModelConfig(...args)
  };
});

import {
  ExamPaperImportInputError,
  importExamPaperTemplates,
  parseExamPaper,
  parseQuestionNumberSpec,
  parseStructuredExamPaper
} from "./examPaperImporter.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const TEST_CONFIG: ModelConfigInput = {
  name: "Test Provider",
  baseUrl: "https://example.test/v1",
  apiKey: "test-key",
  visionModel: "vision-test",
  textModel: "text-test",
  timeoutMs: 30_000,
  maxRetries: 1,
  maxConcurrency: 2,
  maxOutputTokens: 4096,
  unreadableReviewThreshold: 2,
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

function makeTextFile(fileName: string, content: string): Express.Multer.File {
  const buffer = Buffer.from(content, "utf8");
  return {
    fieldname: "file",
    originalname: fileName,
    encoding: "7bit",
    mimetype: "text/plain",
    size: buffer.length,
    buffer,
    stream: Readable.from(buffer),
    destination: "",
    filename: "",
    path: ""
  };
}

function makeAmbiguousFloatingPaper(): StructuredWordDocument {
  return {
    blocks: [
      { index: 0, kind: "paragraph", text: "高三物理极限测试卷", figureIds: [] },
      { index: 1, kind: "paragraph", text: "三、填空题（每空2分）", figureIds: [] },
      { index: 2, kind: "paragraph", text: "9．如图所示，玻璃砖折射率为________。", figureIds: ["fig-9a", "fig-10a"] },
      { index: 3, kind: "paragraph", text: "10．如图甲所示，单摆周期为________。", figureIds: [] },
      { index: 4, kind: "paragraph", text: "11．光滑斜面无图，加速度为________。", figureIds: [] },
      { index: 5, kind: "paragraph", text: "参考答案", figureIds: [] },
      { index: 6, kind: "paragraph", text: "9．1.5", figureIds: [] },
      { index: 7, kind: "paragraph", text: "10．2s", figureIds: [] },
      { index: 8, kind: "paragraph", text: "11．5m/s^2", figureIds: [] }
    ],
    figures: [
      { id: "fig-9a", fileName: "fig-9a.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 2, isFloating: true, posOffsetY: 120_000 },
      { id: "fig-10a", fileName: "fig-10a.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 2, isFloating: true, posOffsetY: 980_000 }
    ],
    warnings: []
  };
}

describe("examPaperImporter edge cases: parseQuestionNumberSpec", () => {
  it("handles fullwidth digits/punctuation, duplicates, and boundary values 1 and 200", () => {
    expect(parseQuestionNumberSpec("１、２００；１－３，２")).toEqual([1, 200, 2, 3]);
    expect(parseQuestionNumberSpec("第０１题至第０３题")).toEqual([1, 2, 3]);
    expect(parseQuestionNumberSpec("")).toEqual([]);
    expect(parseQuestionNumberSpec("   \t\n  ")).toEqual([]);
  });

  it("rejects reversed ranges, zero, out-of-range huge integers, and non-numeric strings", () => {
    expect(() => parseQuestionNumberSpec("16-9")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("１６～９")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("0")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("201")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("9999999999999999999999")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("abc、第题")).toThrow(ExamPaperImportInputError);
  });

  it("rejects negative numbers instead of silently stripping the minus sign", () => {
    expect(() => parseQuestionNumberSpec("-5")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("9、-10")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("－3")).toThrow(ExamPaperImportInputError);
  });

  it("rejects decimals and malformed chained/double-dash ranges", () => {
    expect(() => parseQuestionNumberSpec("9.5")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("9-11-13")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("9--11")).toThrow(ExamPaperImportInputError);
  });
});

describe("examPaperImporter edge cases: floating figure attribution & fallback", () => {
  beforeEach(() => {
    mockCallStructured.mockReset();
    mockReadModelConfig.mockReset();
  });

  it("degrades safely with warning when vision model is unconfigured (config: null)", async () => {
    mockReadModelConfig.mockResolvedValue(null);
    const parsed = await parseStructuredExamPaper(makeAmbiguousFloatingPaper(), {
      fileName: "floating-unconfigured.docx",
      questionNumbers: "9、10",
      resolveFloatingFigures: true,
      config: null
    });

    expect(mockCallStructured).not.toHaveBeenCalled();
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.warnings.some((w) => w.includes("尚未配置视觉模型"))).toBe(true);
    // Original anchor fallback keeps both figures on Q9 without crashing
    expect(parsed.questions[0]!.figures.map((f) => f.fileName)).toEqual(["fig-9a.png", "fig-10a.png"]);
  });

  it("degrades safely when vision call times out or throws schema/JSON error", async () => {
    mockCallStructured.mockRejectedValueOnce(new Error("模型返回 JSON 不符合 schema 约束"));
    const parsed = await parseStructuredExamPaper(makeAmbiguousFloatingPaper(), {
      fileName: "floating-bad-json.docx",
      questionNumbers: "9、10",
      resolveFloatingFigures: true,
      config: TEST_CONFIG
    });

    expect(parsed.questions).toHaveLength(2);
    expect(parsed.warnings.some((w) => w.includes("视觉校准浮动题图归属失败"))).toBe(true);
    expect(parsed.questions[0]!.figures).toHaveLength(2);
  });

  it("ignores non-existent questionNumber and unknown figureId returned by vision model without misbinding", async () => {
    mockCallStructured.mockResolvedValueOnce({
      data: {
        assignments: [
          { figureId: "fig-9a", questionNumber: 999, reason: "幻觉题号" },
          { figureId: "fig-10a", questionNumber: 0, reason: "不属于任何候选题目" },
          { figureId: "fig-ghost", questionNumber: 10, reason: "不存在的图片ID" }
        ]
      },
      durationMs: 120,
      outputMode: "json_schema"
    });

    const parsed = await parseStructuredExamPaper(makeAmbiguousFloatingPaper(), {
      fileName: "floating-hallucinated.docx",
      questionNumbers: "9、10",
      resolveFloatingFigures: true,
      config: TEST_CONFIG
    });

    const byNum = new Map(parsed.questions.map((q) => [q.questionNumber, q]));
    // fig-9a keeps deterministic anchor on Q9 (999 rejected); fig-10a explicitly unassigned (0 -> null); fig-ghost ignored
    expect(byNum.get(9)?.figures.map((f) => f.fileName)).toEqual(["fig-9a.png"]);
    expect(byNum.get(10)?.figures).toEqual([]);
  });

  it("caps figures per question at 10 and emits a warning when more than 10 figures attach", async () => {
    const figureIds = Array.from({ length: 12 }, (_, idx) => `fig-${idx + 1}`);
    const doc: StructuredWordDocument = {
      blocks: [
        { index: 0, kind: "paragraph", text: "16．如图所示，共12张图。", figureIds },
        { index: 1, kind: "paragraph", text: "参考答案", figureIds: [] },
        { index: 2, kind: "paragraph", text: "16．略（12分）", figureIds: [] }
      ],
      figures: figureIds.map((id, idx) => ({
        id,
        fileName: `${id}.png`,
        mimeType: "image/png",
        base64: TINY_PNG_BASE64,
        paragraphIndex: 0,
        isFloating: false,
        posOffsetY: idx * 100
      })),
      warnings: []
    };

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "many-figs.docx",
      questionNumbers: "16",
      resolveFloatingFigures: false
    });

    expect(parsed.questions[0]!.figures).toHaveLength(10);
    expect(parsed.questions[0]!.warnings.some((w) => w.includes("上限保留前 10 张"))).toBe(true);
  });
});

describe("examPaperImporter edge cases: answer section anomalies, missing scores, empty paragraphs", () => {
  it("preserves out-of-order sub-items and out-of-order top-level answers, and handles missing answer section / scores / empty paragraphs", async () => {
    const doc: StructuredWordDocument = {
      blocks: [
        { index: 0, kind: "paragraph", text: "", figureIds: [] },
        { index: 1, kind: "paragraph", text: "9．求加速度。", figureIds: [] },
        { index: 2, kind: "paragraph", text: "   ", figureIds: [] },
        { index: 3, kind: "paragraph", text: "16．如图所示，求位移和速度。", figureIds: [] },
        { index: 4, kind: "paragraph", text: "参考答案", figureIds: [] },
        // Top-level out-of-order: 16 before 9, and (2) before (1) inside 16
        { index: 5, kind: "paragraph", text: "16．", figureIds: [] },
        { index: 6, kind: "paragraph", text: "（2）速度 v = 4 m/s。", figureIds: [] },
        { index: 7, kind: "paragraph", text: "（1）位移 x = 8 m。", figureIds: [] },
        { index: 8, kind: "paragraph", text: "9．a = 2 m/s^2", figureIds: [] }
      ],
      figures: [],
      warnings: []
    };

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "out-of-order.docx",
      questionNumbers: "9、16",
      resolveFloatingFigures: false
    });

    const byNum = new Map(parsed.questions.map((q) => [q.questionNumber, q]));
    expect(byNum.get(16)?.referenceText).toContain("（2）速度 v = 4 m/s。");
    expect(byNum.get(16)?.referenceText).toContain("（1）位移 x = 8 m。");
    expect(byNum.get(16)?.inferredTotalScore).toBeUndefined();
    expect(byNum.get(16)?.warnings.some((w) => w.includes("提及图示"))).toBe(true);
    expect(byNum.get(9)?.referenceText).toContain("a = 2 m/s^2");
  });

  it("does NOT let numbered solution steps (1. / 2.) inside Q16 detailed answer hijack Q1/Q2 when Q1/Q2 were answered in an answer table", async () => {
    const doc: StructuredWordDocument = {
      blocks: [
        { index: 0, kind: "paragraph", text: "一、选择题（每小题4分）", figureIds: [] },
        { index: 1, kind: "paragraph", text: "1．第一题题干", figureIds: [] },
        { index: 2, kind: "paragraph", text: "2．第二题题干", figureIds: [] },
        { index: 3, kind: "paragraph", text: "二、解答题（16题12分）", figureIds: [] },
        { index: 4, kind: "paragraph", text: "16．物块在斜面上运动，求加速度和位移。", figureIds: [] },
        { index: 5, kind: "paragraph", text: "参考答案", figureIds: [] },
        { index: 6, kind: "table", text: "题号\t1\t2\n答案\tA\tC", figureIds: [] },
        { index: 7, kind: "paragraph", text: "16．【详解】", figureIds: [] },
        { index: 8, kind: "paragraph", text: "1. 对物块进行受力分析，沿斜面方向 mg sinθ = ma（4分）", figureIds: [] },
        { index: 9, kind: "paragraph", text: "2. 由运动学公式 x = 1/2 a t^2 = 8 m（8分）", figureIds: [] }
      ],
      figures: [],
      warnings: []
    };

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "step-hijack.docx",
      questionNumbers: "1、16",
      resolveFloatingFigures: false
    });

    const byNum = new Map(parsed.questions.map((q) => [q.questionNumber, q]));
    const q16 = byNum.get(16)!;
    expect(q16.referenceText).toContain("对物块进行受力分析");
    expect(q16.referenceText).toContain("由运动学公式");
    expect(byNum.get(1)?.referenceText).not.toContain("对物块进行受力分析");
  });

  it("warns cleanly when paper has no answer section boundary at all", async () => {
    const doc: StructuredWordDocument = {
      blocks: [
        { index: 0, kind: "paragraph", text: "9．求压强变化。", figureIds: [] }
      ],
      figures: [],
      warnings: []
    };

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "no-answers.docx",
      questionNumbers: "9",
      resolveFloatingFigures: false
    });

    expect(parsed.warnings.some((w) => w.includes("未在试卷中检测到"))).toBe(true);
    expect(parsed.questions[0]!.hasReferenceAnswer).toBe(false);
    expect(parsed.questions[0]!.warnings.some((w) => w.includes("未匹配到参考答案"))).toBe(true);
  });
});

describe("examPaperImporter edge cases: importExamPaperTemplates validation & partial failure", () => {
  beforeEach(() => {
    mockStructureRubric.mockReset();
    mockSaveTemplate.mockReset();
  });

  it("rejects empty question numbers and illegal override expectedTotalScore (<= 0 or NaN) or empty stem+reference", async () => {
    const txt = [
      "测试试卷",
      "五、解答题（16题12分）",
      "16．求位移。",
      "参考答案",
      "16．x = 8 m（12分）"
    ].join("\n");

    await expect(
      importExamPaperTemplates(TEST_CONFIG, makeTextFile("paper.txt", txt), {
        questionNumbers: "   ",
        resolveFloatingFigures: false
      })
    ).rejects.toThrow(ExamPaperImportInputError);

    // Negative expectedTotalScore in override must be rejected as input error (not passed silently to structureRubric)
    await expect(
      importExamPaperTemplates(TEST_CONFIG, makeTextFile("paper.txt", txt), {
        questionNumbers: "16",
        overrides: [{ questionNumber: 16, expectedTotalScore: -5 }],
        resolveFloatingFigures: false
      })
    ).rejects.toThrow(ExamPaperImportInputError);

    // Empty questionText + empty referenceText with 0 figures must be rejected or marked failed without invoking structureRubric
    mockStructureRubric.mockClear();
    const emptyOverrideRes = await importExamPaperTemplates(TEST_CONFIG, makeTextFile("paper.txt", txt), {
      questionNumbers: "16",
      overrides: [{ questionNumber: 16, questionText: "   ", referenceText: "   " }],
      resolveFloatingFigures: false
    }).catch((err) => err);

    if (emptyOverrideRes instanceof Error) {
      expect(emptyOverrideRes).toBeInstanceOf(ExamPaperImportInputError);
    } else {
      expect(emptyOverrideRes.failedCount).toBe(1);
      expect(mockStructureRubric).not.toHaveBeenCalled();
    }
  });

  it("handles duplicate submission cleanly and isolates per-question failures without aborting sibling questions", async () => {
    const txt = [
      "测试试卷",
      "五、解答题（15题8分，16题12分）",
      "15．第一道解答题。",
      "16．第二道解答题。",
      "参考答案",
      "15．答案15（8分）",
      "16．答案16（12分）"
    ].join("\n");

    let callCount = 0;
    mockStructureRubric.mockImplementation(async (_cfg: unknown, input: { questionNumberHint?: string; expectedTotalScore?: number }) => {
      callCount += 1;
      if (input.questionNumberHint === "15") {
        throw new Error("模型返回超长截断");
      }
      const total = input.expectedTotalScore ?? 12;
      const result: StructuredRubricResult = {
        title: `${input.questionNumberHint}.解答题`,
        recognizedQuestionText: "题干",
        recognizedReferenceText: "参考答案",
        version: 1,
        status: "draft",
        questionType: "large",
        totalScore: total,
        warnings: [],
        subquestions: [{
          id: "q1",
          title: "第(1)问",
          maxScore: total,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "8" }],
          scorePoints: [{ id: "p1", title: "结果", description: "结果", score: total, type: "result", expected: "8" }],
          deductions: []
        }]
      };
      return result;
    });

    mockSaveTemplate.mockImplementation(async (input: { rubric: { title: string; totalScore: number } }) => {
      const summary: GradingTemplateSummary = {
        id: `tpl-${callCount}`,
        title: input.rubric.title,
        questionType: "large",
        totalScore: input.rubric.totalScore,
        createdAt: "2026-11-28T00:00:00.000Z",
        updatedAt: "2026-11-28T00:00:00.000Z",
        gradingCount: 0,
        questionImageCount: 0,
        referenceImageCount: 0,
        imageStorageKind: "figures_only"
      };
      return summary;
    });

    // Duplicate question numbers in spec ("15、16、15、16") must be deduplicated
    const res = await importExamPaperTemplates(TEST_CONFIG, makeTextFile("paper.txt", txt), {
      questionNumbers: "15、16、15、16",
      resolveFloatingFigures: false
    });
    expect(res.requestedQuestionNumbers).toEqual([15, 16]);
    expect(res.importedCount).toBe(1);
    expect(res.failedCount).toBe(1);
    expect(mockSaveTemplate).toHaveBeenCalledTimes(1);

    // Unsupported format throws clear Chinese error
    await expect(
      parseExamPaper(makeTextFile("bad.exe", "MZ"), { questionNumbers: "1", resolveFloatingFigures: false })
    ).rejects.toThrow(/暂不支持该文档格式/);
  });
});
