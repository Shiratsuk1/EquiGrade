import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelConfigInput, Rubric } from "../shared/types.js";
import { detectSubjectAndParadigm } from "../shared/multiSubjectHelpers.js";
import {
  optionalGradeLevelSchema,
  optionalPaperStyleSchema,
  optionalParadigmSelectionSchema,
  optionalSubjectSelectionSchema,
  resolveMultiSubjectRequestOptions
} from "./multiSubjectRequest.js";
import { HistorySqliteStore } from "./historySqliteStore.js";
import { importExamPaperTemplates, parseStructuredExamPaper } from "./examPaperImporter.js";
import * as historyStore from "./historyStore.js";

const { callStructuredMock } = vi.hoisted(() => ({
  callStructuredMock: vi.fn()
}));

vi.mock("./modelClient.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./modelClient.js")>();
  return {
    ...actual,
    callStructured: callStructuredMock
  };
});

import { structureRubric } from "./workflows.js";

const mockModelConfig: ModelConfigInput = {
  name: "test-provider",
  baseUrl: "https://example.com/v1",
  apiKey: "sk-test",
  visionModel: "vision-test",
  textModel: "text-test",
  timeoutMs: 30_000,
  maxRetries: 0,
  maxConcurrency: 2,
  maxOutputTokens: 4096,
  unreadableReviewThreshold: 2,
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

const tempDirs: string[] = [];

afterEach(() => {
  callStructuredMock.mockReset();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Multi-subject API request validation, auto-detection & legacy physics zero-regression", () => {
  it("normalizes subject, gradeLevel, gradingParadigm, and paperStyle aliases cleanly", () => {
    expect(optionalSubjectSelectionSchema.parse("chemistry")).toBe("chemistry");
    expect(optionalSubjectSelectionSchema.parse("auto")).toBe("auto");
    expect(optionalSubjectSelectionSchema.parse(undefined)).toBeUndefined();
    expect(() => optionalSubjectSelectionSchema.parse("astrology")).toThrow();

    expect(optionalGradeLevelSchema.parse("high_school")).toBe("high");
    expect(optionalGradeLevelSchema.parse("middle_school")).toBe("middle");
    expect(optionalGradeLevelSchema.parse("high")).toBe("high");

    expect(optionalParadigmSelectionSchema.parse("auto")).toBe("auto");
    expect(optionalParadigmSelectionSchema.parse("rubric_band_essay")).toBe("rubric_band_essay");
    expect(optionalParadigmSelectionSchema.parse("holistic_banded")).toBe("rubric_band_essay");

    expect(optionalPaperStyleSchema.parse("plain")).toBe("lined");
    expect(optionalPaperStyleSchema.parse("diagram_sheet")).toBe("blank");
    expect(optionalPaperStyleSchema.parse("grid_800")).toBe("grid_800");
    expect(optionalPaperStyleSchema.parse("four_line_english")).toBe("four_line_english");
  });

  it("preserves legacy untyped physics path when all multi-subject fields are omitted", () => {
    const resolved = resolveMultiSubjectRequestOptions({
      questionType: "large",
      questionText: "质量为 m 的物块沿斜面下滑，求加速度 a。"
    });
    expect(resolved).toEqual({ warnings: [] });
    expect(resolved.subject).toBeUndefined();
    expect(resolved.gradingParadigm).toBeUndefined();
    expect(resolved.paperStyle).toBeUndefined();
  });

  it("detects chemistry, chinese 800-char essay, english writing, and falls back safely to physics when ambiguous", () => {
    const chem = resolveMultiSubjectRequestOptions({
      subject: "auto",
      questionType: "small",
      questionText: "写出氧化还原反应的离子方程式：\\ce{Fe3+ + Cu -> Fe2+ + Cu2+}，计算溶液 pH。"
    });
    expect(chem.subject).toBe("chemistry");
    expect(chem.gradingParadigm).toBe("atomic_blank");
    expect(chem.warnings.some((w) => w.includes("化学"))).toBe(true);

    const essay = resolveMultiSubjectRequestOptions({
      subject: "auto",
      questionType: "large",
      questionText: "阅读下面的材料，根据要求写作（60分）。要求：选准角度，确定立意，自拟标题，不少于800字。"
    });
    expect(essay.subject).toBe("chinese");
    expect(essay.gradingParadigm).toBe("rubric_band_essay");
    expect(essay.paperStyle).toBe("grid_800");
    expect(essay.warnings.some((w) => w.includes("语文"))).toBe(true);

    const english = resolveMultiSubjectRequestOptions({
      subject: "auto",
      questionType: "large",
      questionText: "假定你是李华，请给交换生写一封应用文写作邮件，词数80左右。Dear Tom, Yours, Li Hua."
    });
    expect(english.subject).toBe("english");
    expect(english.gradingParadigm).toBe("rubric_band_essay");
    expect(english.paperStyle).toBe("four_line_english");

    const fallback = detectSubjectAndParadigm({
      questionText: "请根据上述条件回答问题。",
      questionType: "large"
    });
    expect(fallback.subject).toBe("physics");
    expect(fallback.confidence).toBe("fallback");
    expect(fallback.warning).toContain("安全回落");
  });

  it("propagates explicit subject/paradigm/paperStyle into structureRubric while keeping untyped physics untouched", async () => {
    const fakeRubricResponse = {
      data: {
        recognizedQuestionText: "写一篇 800 字作文",
        recognizedReferenceText: "一类文 51-60 分",
        detectedFigures: [],
        questionNumber: "23",
        topicSummary: "材料议论文写作",
        title: "23.材料议论文写作",
        totalScore: 60,
        subquestions: [
          {
            id: "q1",
            title: "大作文",
            maxScore: 60,
            finalAnswerPolicy: "process_required",
            scoringAggregation: "band_matrix",
            finalAnswers: [],
            scorePoints: [
              {
                id: "p1",
                title: "立意与内容",
                description: "切合题意、论据充分",
                score: 60,
                type: "text",
                expected: "切合题意"
              }
            ],
            deductions: []
          }
        ],
        warnings: []
      },
      durationMs: 120,
      outputMode: "json_schema"
    };

    callStructuredMock.mockResolvedValueOnce(fakeRubricResponse);
    const chineseEssay = await structureRubric(mockModelConfig, {
      questionText: "阅读材料，写一篇不少于800字作文。",
      referenceText: "按四档评分。",
      questionImages: [],
      referenceImages: [],
      questionType: "large",
      subject: "chinese",
      gradeLevel: "high",
      gradingParadigm: "rubric_band_essay",
      paperStyle: "grid_800"
    });
    expect(chineseEssay.subject).toBe("chinese");
    expect(chineseEssay.gradingParadigm).toBe("rubric_band_essay");
    expect(chineseEssay.paperStyle).toBe("grid_800");
    expect(chineseEssay.subquestions[0]!.finalAnswerPolicy).toBe("process_required");

    // Untyped physics call keeps legacy untyped fields & full_credit normalization
    callStructuredMock.mockResolvedValueOnce({
      data: {
        recognizedQuestionText: "小球做自由落体运动",
        recognizedReferenceText: "v = gt",
        detectedFigures: [],
        questionNumber: "14",
        topicSummary: "自由落体计算",
        title: "14.自由落体计算",
        totalScore: 10,
        subquestions: [
          {
            id: "q1",
            title: "第一问",
            maxScore: 10,
            finalAnswerPolicy: "full_credit",
            finalAnswers: [{ expression: "v=10", unit: "m/s" }],
            scorePoints: [
              { id: "p1", title: "速度公式", description: "列式", score: 10, type: "formula", expected: "v=gt" }
            ],
            deductions: []
          }
        ],
        warnings: []
      },
      durationMs: 100,
      outputMode: "json_schema"
    });
    const legacyPhysics = await structureRubric(mockModelConfig, {
      questionText: "小球做自由落体运动",
      referenceText: "v = gt",
      questionImages: [],
      referenceImages: [],
      questionType: "large"
    });
    expect(legacyPhysics.subject).toBeUndefined();
    expect(legacyPhysics.gradingParadigm).toBeUndefined();
    expect(legacyPhysics.subquestions[0]!.finalAnswerPolicy).toBe("full_credit");
  });

  it("annotates parsed exam paper questions with detected subject/paradigm/paperStyle", async () => {
    const parsed = await parseStructuredExamPaper(
      {
        blocks: [
          { index: 0, kind: "paragraph", text: "2026年高三语文模拟试卷", figureIds: [] },
          { index: 1, kind: "paragraph", text: "一、名篇名句默写（每空2分）", figureIds: [] },
          { index: 2, kind: "paragraph", text: "17. 补写出下列句子中的空缺部分：______，______。", figureIds: [] },
          { index: 3, kind: "paragraph", text: "二、写作（60分）", figureIds: [] },
          { index: 4, kind: "paragraph", text: "23. （60分）阅读下面的材料，根据要求写作，自拟标题，不少于800字。", figureIds: [] },
          { index: 5, kind: "paragraph", text: "参考答案", figureIds: [] },
          { index: 6, kind: "paragraph", text: "17. 锲而不舍 金石可镂", figureIds: [] },
          { index: 7, kind: "paragraph", text: "23. 按四档作文评分标准给分。", figureIds: [] }
        ],
        figures: [],
        warnings: []
      },
      {
        fileName: "2026-chinese-mock.docx",
        questionNumbers: "17、23",
        subject: "auto",
        resolveFloatingFigures: false
      }
    );

    expect(parsed.detectedSubject).toBe("chinese");
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions[0]!.detectedSubject).toBe("chinese");
    expect(parsed.questions[0]!.detectedParadigm).toBe("atomic_blank");
    expect(parsed.questions[1]!.detectedSubject).toBe("chinese");
    expect(parsed.questions[1]!.detectedParadigm).toBe("rubric_band_essay");
    expect(parsed.questions[1]!.detectedPaperStyle).toBe("grid_800");
  });

  it("propagates paper-level subject and per-question overrides in importExamPaperTemplates", async () => {
    const savedRubrics: Rubric[] = [];
    const saveSpy = vi.spyOn(historyStore, "saveTemplate").mockImplementation(async (input) => {
      savedRubrics.push(input.rubric);
      return {
        id: `tpl-${savedRubrics.length}`,
        title: input.rubric.title,
        questionType: input.rubric.questionType,
        ...(input.rubric.subject ? { subject: input.rubric.subject } : {}),
        ...(input.rubric.gradingParadigm ? { gradingParadigm: input.rubric.gradingParadigm } : {}),
        ...(input.rubric.paperStyle ? { paperStyle: input.rubric.paperStyle } : {}),
        totalScore: input.rubric.totalScore,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        gradingCount: 0,
        questionImageCount: 0,
        referenceImageCount: 0
      };
    });

    try {
      callStructuredMock
        .mockResolvedValueOnce({
          data: {
            recognizedQuestionText: "17. 默写空缺句子",
            recognizedReferenceText: "锲而不舍",
            detectedFigures: [],
            questionNumber: "17",
            topicSummary: "古诗文名句默写",
            title: "17.古诗文名句默写",
            totalScore: 4,
            subquestions: [
              {
                id: "q1",
                title: "第1空",
                maxScore: 4,
                finalAnswerPolicy: "full_credit",
                finalAnswers: [{ expression: "锲而不舍" }],
                scorePoints: [{ id: "p1", title: "默写", description: "字符零容错", score: 4, type: "text", expected: "锲而不舍" }],
                deductions: []
              }
            ],
            warnings: []
          },
          durationMs: 50,
          outputMode: "json_schema"
        })
        .mockResolvedValueOnce({
          data: {
            recognizedQuestionText: "23. 写一篇 800 字作文",
            recognizedReferenceText: "四档评分",
            detectedFigures: [],
            questionNumber: "23",
            topicSummary: "材料议论文写作",
            title: "23.材料议论文写作",
            totalScore: 60,
            subquestions: [
              {
                id: "q1",
                title: "大作文",
                maxScore: 60,
                finalAnswerPolicy: "process_required",
                scoringAggregation: "band_matrix",
                finalAnswers: [],
                scorePoints: [{ id: "p1", title: "作文综合", description: "分档评分", score: 60, type: "text", expected: "切合题意" }],
                deductions: []
              }
            ],
            warnings: []
          },
          durationMs: 60,
          outputMode: "json_schema"
        });

      const textPaper = [
        "2026年高三语文模拟试卷",
        "一、名篇名句默写（每空4分）",
        "17. 补写出下列句子中的空缺部分：______。",
        "二、写作（60分）",
        "23. （60分）阅读下面的材料，写一篇不少于800字的文章。",
        "参考答案",
        "17. 锲而不舍",
        "23. 按四档作文标准给分。"
      ].join("\n");
      const mockFile = {
        fieldname: "file",
        originalname: "chinese-mock.txt",
        encoding: "7bit",
        mimetype: "text/plain",
        size: Buffer.byteLength(textPaper, "utf8"),
        buffer: Buffer.from(textPaper, "utf8")
      } as Express.Multer.File;

      const batch = await importExamPaperTemplates(mockModelConfig, mockFile, {
        questionNumbers: "17、23",
        subject: "chinese",
        concurrency: 1,
        resolveFloatingFigures: false,
        overrides: [
          { questionNumber: 17, questionType: "small", subject: "chinese", gradingParadigm: "atomic_blank" },
          { questionNumber: 23, questionType: "large", subject: "chinese", gradingParadigm: "rubric_band_essay", paperStyle: "grid_800" }
        ]
      });

      expect(batch.importedCount).toBe(2);
      expect(batch.failedCount).toBe(0);
      expect(savedRubrics).toHaveLength(2);
      expect(savedRubrics[0]!.subject).toBe("chinese");
      expect(savedRubrics[0]!.gradingParadigm).toBe("atomic_blank");
      expect(savedRubrics[1]!.subject).toBe("chinese");
      expect(savedRubrics[1]!.gradingParadigm).toBe("rubric_band_essay");
      expect(savedRubrics[1]!.paperStyle).toBe("grid_800");
      expect(batch.items[1]!.template?.subject).toBe("chinese");
      expect(batch.items[1]!.template?.gradingParadigm).toBe("rubric_band_essay");
      expect(batch.items[1]!.template?.paperStyle).toBe("grid_800");
    } finally {
      saveSpy.mockRestore();
    }
  });

  it("persists and returns subject/gradingParadigm/paperStyle in HistorySqliteStore listTemplates while keeping legacy templates compatible", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "equigrade-ms-store-"));
    tempDirs.push(dir);
    const store = new HistorySqliteStore(dir);

    const legacyRubric: Rubric = {
      title: "14.传统物理斜面运动",
      recognizedQuestionText: "物块沿斜面下滑",
      version: 1,
      status: "saved",
      questionType: "large",
      totalScore: 10,
      subquestions: [
        {
          id: "q1",
          title: "加速度",
          maxScore: 10,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "a=5", unit: "m/s^2" }],
          scorePoints: [{ id: "p1", title: "牛顿第二定律", description: "", score: 10, type: "formula", expected: "F=ma" }],
          deductions: []
        }
      ],
      warnings: []
    };

    const chineseEssayRubric: Rubric = {
      title: "23.时代青年担当议论文",
      recognizedQuestionText: "写一篇 800 字议论文",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "chinese",
      gradeLevel: "high",
      gradingParadigm: "rubric_band_essay",
      paperStyle: "grid_800",
      totalScore: 60,
      subquestions: [
        {
          id: "q1",
          title: "大作文",
          maxScore: 60,
          finalAnswerPolicy: "process_required",
          scoringAggregation: "band_matrix",
          finalAnswers: [],
          scorePoints: [{ id: "p1", title: "综合评分", description: "", score: 60, type: "text", expected: "切合题意" }],
          deductions: []
        }
      ],
      warnings: []
    };

    const now = new Date().toISOString();
    const insertedLegacy = store.insertTemplate({
      id: "11111111-1111-4111-8111-111111111111",
      title: legacyRubric.title,
      totalScore: 10,
      builtIn: false,
      createdAt: now,
      updatedAt: now,
      questionText: legacyRubric.recognizedQuestionText,
      referenceText: "",
      rubric: legacyRubric,
      questionImages: [],
      referenceImages: [],
      imageStorageKind: "figures_only",
      position: "prepend"
    });
    const insertedChinese = store.insertTemplate({
      id: "22222222-2222-4222-8222-222222222222",
      title: chineseEssayRubric.title,
      totalScore: 60,
      builtIn: false,
      createdAt: now,
      updatedAt: now,
      questionText: chineseEssayRubric.recognizedQuestionText,
      referenceText: "",
      rubric: chineseEssayRubric,
      questionImages: [],
      referenceImages: [],
      imageStorageKind: "figures_only",
      position: "prepend"
    });

    expect(insertedLegacy.subject).toBeUndefined();
    expect(insertedChinese.subject).toBe("chinese");
    expect(insertedChinese.gradingParadigm).toBe("rubric_band_essay");
    expect(insertedChinese.paperStyle).toBe("grid_800");

    const listed = store.listTemplates();
    const listedLegacy = listed.find((t) => t.id === insertedLegacy.id);
    const listedChinese = listed.find((t) => t.id === insertedChinese.id);

    expect(listedLegacy?.subject).toBeUndefined();
    expect(listedLegacy?.gradingParadigm).toBeUndefined();
    expect(listedChinese?.subject).toBe("chinese");
    expect(listedChinese?.gradingParadigm).toBe("rubric_band_essay");
    expect(listedChinese?.paperStyle).toBe("grid_800");

    await store.close();
  });
});
