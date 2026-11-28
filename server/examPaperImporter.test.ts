import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GradingTemplateSummary, ModelConfigInput, StructuredRubricResult } from "../shared/types.js";
import type { StructuredWordDocument } from "./documentExtractor.js";

const mockCallStructured = vi.fn();
const mockStructureRubric = vi.fn();
const mockSaveTemplate = vi.fn();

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

function buildSamplePaperDoc(): StructuredWordDocument {
  return {
    blocks: [
      { index: 0, kind: "paragraph", text: "某中学2027届高三物理周考试卷", figureIds: [] },
      { index: 1, kind: "paragraph", text: "考试时间：75分钟 满分：100分", figureIds: [] },
      { index: 2, kind: "paragraph", text: "一、单选题（本题共2小题，每小题4分，共8分）", figureIds: [] },
      { index: 3, kind: "paragraph", text: "1．关于国际单位制，下列说法正确的是（ ）", figureIds: [] },
      { index: 4, kind: "paragraph", text: "A．略 B．略 C．略 D．基本量有长度、质量、时间", figureIds: [] },
      { index: 5, kind: "paragraph", text: "2．关于核聚变，下列说法正确的是（ ）", figureIds: [] },
      { index: 6, kind: "paragraph", text: "A．略 B．正确项 C．略 D．略", figureIds: [] },
      { index: 7, kind: "paragraph", text: "二、多选题（本题共1小题，每小题6分，共6分）", figureIds: [] },
      { index: 8, kind: "paragraph", text: "8．如图所示，光滑竖直杆固定，环与弹簧相连。", figureIds: ["fig-q8"] },
      { index: 9, kind: "paragraph", text: "三、填空题（每空2分，共32分）", figureIds: [] },
      {
        index: 10,
        kind: "paragraph",
        text: "9．如图，一长方体玻璃砖放在书本上，视深比实深更________（选填“深”或“浅”），这是光的________（选填“折射”或“全反射”）现象，速率之比为________。",
        figureIds: ["fig-q9", "fig-q10"]
      },
      {
        index: 11,
        kind: "paragraph",
        text: "10．如图甲所示，三个摆球，图乙是b摆图像。c摆周期为________，振幅________（填“大于”或“小于”），摆长为________。",
        figureIds: ["fig-q11"]
      },
      {
        index: 12,
        kind: "paragraph",
        text: "11．一定质量的理想气体按图中箭头所示变化，碰撞次数____________（填“增大”或“减小”），气体____________（填吸放热）。",
        figureIds: []
      },
      { index: 13, kind: "paragraph", text: "四、实验题", figureIds: [] },
      { index: 14, kind: "paragraph", text: "12．测量电源电动势与内阻。", figureIds: ["fig-q12"] },
      { index: 15, kind: "paragraph", text: "（1）画电路图________；（2）E=________V，r=________Ω；（3）功率________W。", figureIds: [] },
      { index: 16, kind: "paragraph", text: "五、解答题（共2小题,15题8分，16题12分，要求有必要的文字说明）", figureIds: [] },
      { index: 17, kind: "paragraph", text: "15．风力发电问题，求功率。", figureIds: [] },
      { index: 18, kind: "paragraph", text: "16．如图所示，光滑水平地面上有长木板B、木块A和木块C。", figureIds: [] },
      { index: 19, kind: "paragraph", text: "", figureIds: ["fig-q16"] },
      { index: 20, kind: "paragraph", text: "(1)求第一次共速时间及位移；", figureIds: [] },
      { index: 21, kind: "paragraph", text: "(2)求碰后速度并判断是否再次碰撞；", figureIds: [] },
      { index: 22, kind: "paragraph", text: "(3)求总热量与木板长度。", figureIds: [] },
      { index: 23, kind: "paragraph", text: "参考答案", figureIds: [] },
      { index: 24, kind: "table", text: "题号\t1\t2\t8\n答案\tD\tB\tBC", figureIds: [] },
      { index: 25, kind: "paragraph", text: "1．D   2．B", figureIds: [] },
      { index: 26, kind: "paragraph", text: "8．BC", figureIds: [] },
      { index: 27, kind: "paragraph", text: "9． 浅   折射   2：3", figureIds: [] },
      { index: 28, kind: "paragraph", text: "10． $t_0$  小于  $\\frac{gt_0^2}{4\\pi^2}$", figureIds: [] },
      { index: 29, kind: "paragraph", text: "11． 减小   从外界吸热", figureIds: [] },
      { index: 30, kind: "paragraph", text: "12． 电路图略  6.0  1.0  1.44×10-2", figureIds: ["fig-ans-12"] },
      { index: 31, kind: "paragraph", text: "15．【详解】（1）质量...（3分）（2）功率...（5分）", figureIds: [] },
      { index: 32, kind: "paragraph", text: "16．", figureIds: [] },
      { index: 33, kind: "paragraph", text: "(2)B、C弹性正碰，不会发生第二次碰撞。（4分）", figureIds: [] },
      { index: 34, kind: "paragraph", text: "（1）设共速时间 $t=\\frac{2v_0}{7\\mu g}$，位移 $x=\\frac{5v_0^2}{49\\mu g}$。（4分）", figureIds: [] },
      { index: 35, kind: "paragraph", text: "（3）摩擦总热量 $Q=\\frac{425}{343}mv_0^2$，板长 $L=\\frac{85v_0^2}{343\\mu g}$。（4分）", figureIds: [] }
    ],
    figures: [
      { id: "fig-q8", fileName: "fig-q8.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 8, isFloating: true, posOffsetY: 120000 },
      { id: "fig-q9", fileName: "fig-q9.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 10, isFloating: true, posOffsetY: 140970 },
      { id: "fig-q10", fileName: "fig-q10.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 10, isFloating: true, posOffsetY: 929005 },
      { id: "fig-q11", fileName: "fig-q11.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 11, isFloating: true, posOffsetY: 200000 },
      { id: "fig-q12", fileName: "fig-q12.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 14, isFloating: true, posOffsetY: 150000 },
      { id: "fig-q16", fileName: "fig-q16.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 19, isFloating: false },
      { id: "fig-ans-12", fileName: "fig-ans-12.png", mimeType: "image/png", base64: TINY_PNG_BASE64, paragraphIndex: 30, isFloating: false }
    ],
    warnings: []
  };
}

describe("parseQuestionNumberSpec", () => {
  it("parses Chinese punctuation, commas, ranges, prefixes, spaces, and fullwidth digits", () => {
    expect(parseQuestionNumberSpec("9、10、11、16")).toEqual([9, 10, 11, 16]);
    expect(parseQuestionNumberSpec("9, 10, 11, 16")).toEqual([9, 10, 11, 16]);
    expect(parseQuestionNumberSpec("9-11、16")).toEqual([9, 10, 11, 16]);
    expect(parseQuestionNumberSpec("第9、10、11、16题")).toEqual([9, 10, 11, 16]);
    expect(parseQuestionNumberSpec("9~11 16")).toEqual([9, 10, 11, 16]);
    expect(parseQuestionNumberSpec("第9题至第11题，第16题")).toEqual([9, 10, 11, 16]);
    expect(parseQuestionNumberSpec("９－１１、１６")).toEqual([9, 10, 11, 16]);
  });

  it("deduplicates while preserving order and handles empty input", () => {
    expect(parseQuestionNumberSpec("16、9-11、10、16")).toEqual([16, 9, 10, 11]);
    expect(parseQuestionNumberSpec("   ")).toEqual([]);
  });

  it("throws ExamPaperImportInputError for invalid ranges or out-of-bounds numbers", () => {
    expect(() => parseQuestionNumberSpec("11-9")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("0、9")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("201")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("没有数字")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("-5")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("9、-3")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("1.5")).toThrow(ExamPaperImportInputError);
    expect(() => parseQuestionNumberSpec("9-11-13")).toThrow(ExamPaperImportInputError);
  });
});

describe("parseStructuredExamPaper", () => {
  beforeEach(() => {
    mockCallStructured.mockReset();
    mockStructureRubric.mockReset();
    mockSaveTemplate.mockReset();
  });

  it("splits whole paper sections, infers scores including 实验题 inheritance, preserves out-of-order answers, and ignores answer figures", async () => {
    const doc = buildSamplePaperDoc();
    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "周考.docx",
      questionNumbers: "1、9-12、16、99",
      resolveFloatingFigures: false
    });

    expect(parsed.paperTitle).toBe("某中学2027届高三物理周考试卷");
    expect(parsed.availableQuestionNumbers).toEqual([1, 2, 8, 9, 10, 11, 12, 15, 16]);
    expect(parsed.requestedQuestionNumbers).toEqual([1, 9, 10, 11, 12, 16, 99]);
    expect(parsed.missingQuestionNumbers).toEqual([99]);

    const byNum = new Map(parsed.questions.map((q) => [q.questionNumber, q]));

    // Q1: choice question with table + inline answer
    expect(byNum.get(1)?.questionType).toBe("small");
    expect(byNum.get(1)?.inferredTotalScore).toBe(4);
    expect(byNum.get(1)?.referenceText).toContain("D");

    // Q9, Q10, Q11: fill-in-the-blank (2 points/blank)
    expect(byNum.get(9)?.questionType).toBe("small");
    expect(byNum.get(9)?.inferredPerBlankScore).toBe(2);
    expect(byNum.get(9)?.inferredTotalScore).toBe(6);
    expect(byNum.get(9)?.referenceText).toContain("浅");
    expect(byNum.get(9)?.referenceText).toContain("【卷面赋分规则】每空 2 分，共 6 分");

    expect(byNum.get(10)?.inferredTotalScore).toBe(6);
    expect(byNum.get(11)?.inferredTotalScore).toBe(4);

    // Q12: 实验题 inherits 每空2分 -> 4 blanks * 2 = 8, and does NOT include fig-ans-12
    expect(byNum.get(12)?.questionType).toBe("small");
    expect(byNum.get(12)?.inferredPerBlankScore).toBe(2);
    expect(byNum.get(12)?.inferredTotalScore).toBe(8);
    expect(byNum.get(12)?.figures.map((f) => f.fileName)).not.toContain("fig-ans-12.png");

    // Q16: large question, explicit 12分, inline figure stays attached, out-of-order subquestions preserved
    const q16 = byNum.get(16)!;
    expect(q16.questionType).toBe("large");
    expect(q16.inferredTotalScore).toBe(12);
    expect(q16.figures.map((f) => f.fileName)).toEqual(["fig-q16.png"]);
    expect(q16.referenceText).toContain("(2)B、C弹性正碰");
    expect(q16.referenceText).toContain("（1）设共速时间");
    expect(q16.referenceText).toContain("（3）摩擦总热量");
    expect(q16.referenceText).toContain("【卷面赋分规则】第 16 题共 12 分");
  });

  it("resolves displaced floating figures via one vision call while keeping inline Q16 untouched", async () => {
    const doc = buildSamplePaperDoc();
    mockCallStructured.mockResolvedValueOnce({
      data: {
        assignments: [
          { figureId: "fig-q8", questionNumber: 8, reason: "竖直杆弹簧环图属于第8题" },
          { figureId: "fig-q9", questionNumber: 9, reason: "玻璃砖图属于第9题" },
          { figureId: "fig-q10", questionNumber: 10, reason: "三个单摆与振动图像属于第10题" },
          { figureId: "fig-q11", questionNumber: 11, reason: "理想气体循环图属于第11题" },
          { figureId: "fig-q12", questionNumber: 12, reason: "电学实验图属于第12题" }
        ]
      },
      durationMs: 220,
      outputMode: "json_schema"
    });

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "周考.docx",
      questionNumbers: "9、10、11、16",
      resolveFloatingFigures: true,
      config: TEST_CONFIG
    });

    expect(mockCallStructured).toHaveBeenCalledTimes(1);
    const byNum = new Map(parsed.questions.map((q) => [q.questionNumber, q]));
    expect(byNum.get(9)?.figures.map((f) => f.fileName)).toEqual(["fig-q9.png"]);
    expect(byNum.get(10)?.figures.map((f) => f.fileName)).toEqual(["fig-q10.png"]);
    expect(byNum.get(11)?.figures.map((f) => f.fileName)).toEqual(["fig-q11.png"]);
    expect(byNum.get(16)?.figures.map((f) => f.fileName)).toEqual(["fig-q16.png"]);
  });

  it("falls back gracefully with warning when floating-figure vision attribution fails", async () => {
    const doc = buildSamplePaperDoc();
    mockCallStructured.mockRejectedValueOnce(new Error("上游视觉接口超时"));

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "周考.docx",
      questionNumbers: "9、10、11",
      resolveFloatingFigures: true,
      config: TEST_CONFIG
    });

    expect(parsed.questions).toHaveLength(3);
    expect(parsed.warnings.some((w) => w.includes("视觉校准浮动题图归属失败"))).toBe(true);
    // Deterministic fallback preserves original anchor order on Q9
    expect(parsed.questions[0].figures.map((f) => f.fileName)).toEqual(["fig-q9.png", "fig-q10.png"]);
  });

  it("extracts stem opening score (12分) and falls back to large-question answer sub-score sum when header omits scores", async () => {
    const doc: StructuredWordDocument = {
      blocks: [
        { index: 0, kind: "paragraph", text: "高三物理模拟卷", figureIds: [] },
        { index: 1, kind: "paragraph", text: "五、解答题", figureIds: [] },
        { index: 2, kind: "paragraph", text: "14．（10分）一质点做匀加速直线运动，求加速度。", figureIds: [] },
        { index: 3, kind: "paragraph", text: "15．光滑斜面体上的物块运动问题。", figureIds: [] },
        { index: 4, kind: "paragraph", text: "参考答案与评分标准", figureIds: [] },
        { index: 5, kind: "paragraph", text: "14．解：a = 2 m/s^2。", figureIds: [] },
        { index: 6, kind: "paragraph", text: "15．（1）由动能定理得 v = 4 m/s。（5分）", figureIds: [] },
        { index: 7, kind: "paragraph", text: "（2）位移 x = 8 m。（7分）", figureIds: [] }
      ],
      figures: [],
      warnings: []
    };

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "mock.docx",
      questionNumbers: "14、15",
      resolveFloatingFigures: false
    });

    expect(parsed.questions[0].inferredTotalScore).toBe(10);
    expect(parsed.questions[1].inferredTotalScore).toBe(12);
    expect(parsed.questions[1].questionType).toBe("large");
  });
});

describe("parseExamPaper plain text fallback & importExamPaperTemplates", () => {
  beforeEach(() => {
    mockCallStructured.mockReset();
    mockStructureRubric.mockReset();
    mockSaveTemplate.mockReset();
  });

  it("parses TXT exam papers via extractDocumentContent fallback", async () => {
    const txt = [
      "测试物理试卷",
      "三、填空题（每空2分）",
      "9．视深更________，属于________现象。",
      "五、解答题（16题12分）",
      "16．求木块位移。",
      "参考答案",
      "9． 浅   折射",
      "16．（1）位移为 x。（12分）"
    ].join("\n");

    const parsed = await parseExamPaper(makeTextFile("paper.txt", txt), {
      questionNumbers: "9、16",
      resolveFloatingFigures: false
    });

    expect(parsed.paperTitle).toBe("测试物理试卷");
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions[0].inferredTotalScore).toBe(4);
    expect(parsed.questions[1].inferredTotalScore).toBe(12);
  });

  it("imports templates with overrides, figures_only storage, and partial-failure isolation", async () => {
    const txt = [
      "测试物理试卷",
      "三、填空题（每空2分）",
      "9．视深更________，属于________现象。",
      "10．周期为________。",
      "五、解答题（16题12分）",
      "16．求木块位移。",
      "参考答案",
      "9． 浅   折射",
      "10． t0",
      "16．（1）位移为 x。（12分）"
    ].join("\n");

    mockStructureRubric.mockImplementation(async (_cfg: unknown, input: { questionNumberHint?: string; expectedTotalScore?: number; questionType?: "large" | "small" }) => {
      if (input.questionNumberHint === "10") {
        throw new Error("模拟单题模型超时");
      }
      const total = input.expectedTotalScore ?? 6;
      const result: StructuredRubricResult = {
        title: `${input.questionNumberHint}.测试标题`,
        recognizedQuestionText: "题干",
        recognizedReferenceText: "参考答案",
        version: 1,
        status: "draft",
        questionType: input.questionType ?? "small",
        totalScore: total,
        warnings: [],
        subquestions: [
          {
            id: "q1",
            title: "第(1)问",
            maxScore: total,
            finalAnswerPolicy: "full_credit",
            finalAnswers: [{ expression: "x" }],
            scorePoints: [
              { id: "p1", title: "结果", description: "正确结果", score: total, type: "result", expected: "x" }
            ],
            deductions: []
          }
        ]
      };
      return result;
    });

    mockSaveTemplate.mockImplementation(async (input: { rubric: { title: string; questionType: "large" | "small"; totalScore: number } }) => {
      const summary: GradingTemplateSummary = {
        id: `tpl-${input.rubric.title}`,
        title: input.rubric.title,
        questionType: input.rubric.questionType,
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

    const result = await importExamPaperTemplates(TEST_CONFIG, makeTextFile("paper.txt", txt), {
      questionNumbers: "9、10、16",
      overrides: [{ questionNumber: 9, expectedTotalScore: 6 }],
      resolveFloatingFigures: false
    });

    expect(result.importedCount).toBe(2);
    expect(result.failedCount).toBe(1);
    expect(result.items.map((item) => [item.questionNumber, item.status])).toEqual([
      [9, "imported"],
      [10, "failed"],
      [16, "imported"]
    ]);
    expect(result.items[0].template?.totalScore).toBe(6);
    expect(result.items[1].error).toContain("模拟单题模型超时");
    expect(result.items[2].template?.totalScore).toBe(12);
    expect(mockSaveTemplate).toHaveBeenCalledTimes(2);
    expect(mockSaveTemplate.mock.calls[0][0].imageStorageKind).toBe("figures_only");
    expect(mockSaveTemplate.mock.calls[0][0].referenceImages).toEqual([]);
  });

  it("handles fullwidth question numbers and prevents numbered solution steps from hijacking earlier table-answered questions", async () => {
    const doc: StructuredWordDocument = {
      blocks: [
        { index: 0, kind: "paragraph", text: "一、单选题（每小题4分）", figureIds: [] },
        { index: 1, kind: "paragraph", text: "１．关于惯性说法正确的是（ ）", figureIds: [] },
        { index: 2, kind: "paragraph", text: "二、解答题（15题10分）", figureIds: [] },
        { index: 3, kind: "paragraph", text: "１５．求滑块加速度与位移。", figureIds: [] },
        { index: 4, kind: "paragraph", text: "参考答案", figureIds: [] },
        { index: 5, kind: "table", text: "题号\t1\n答案\tC", figureIds: [] },
        { index: 6, kind: "paragraph", text: "１５．解：", figureIds: [] },
        { index: 7, kind: "paragraph", text: "1．由牛顿第二定律 F=ma 得 a=2m/s^2。（5分）", figureIds: [] },
        { index: 8, kind: "paragraph", text: "位移 x=4m。（5分）", figureIds: [] }
      ],
      figures: [],
      warnings: []
    };

    const parsed = await parseStructuredExamPaper(doc, {
      fileName: "fullwidth.docx",
      questionNumbers: "1、15",
      resolveFloatingFigures: false
    });

    expect(parsed.availableQuestionNumbers).toEqual([1, 15]);
    const q1 = parsed.questions.find((q) => q.questionNumber === 1)!;
    const q15 = parsed.questions.find((q) => q.questionNumber === 15)!;
    expect(q1.referenceText).toContain("C");
    expect(q1.referenceText).not.toContain("牛顿第二定律");
    expect(q15.referenceText).toContain("牛顿第二定律");
    expect(q15.referenceText).toContain("位移 x=4m");
  });

  it("fails fast without calling structureRubric when overrides clear both text fields on a figureless question", async () => {
    const txt = [
      "测试试卷",
      "五、解答题（16题12分）",
      "16．求加速度。",
      "参考答案",
      "16．a=2m/s^2"
    ].join("\n");

    const result = await importExamPaperTemplates(TEST_CONFIG, makeTextFile("empty-override.txt", txt), {
      questionNumbers: "16",
      overrides: [{ questionNumber: 16, questionText: "   ", referenceText: "" }],
      resolveFloatingFigures: false
    });

    expect(result.importedCount).toBe(0);
    expect(result.failedCount).toBe(1);
    expect(result.items[0]?.error).toContain("均为空");
    expect(mockStructureRubric).not.toHaveBeenCalled();
  });
});
