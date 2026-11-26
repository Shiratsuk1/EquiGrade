import { describe, expect, it } from "vitest";
import type { PaddleOcrAudit, PaddleOcrLayoutBlock } from "../shared/types.js";
import { usableOcrBlocks, hasExplicitMissingAudit } from "./largeQuestionGrading.js";

function block(
  blockId: string,
  label: string,
  coordinate: [number, number, number, number]
): PaddleOcrLayoutBlock {
  return {
    blockId,
    pageIndex: 0,
    label,
    score: 0.9,
    coordinate,
    polygonPoints: [],
    order: 0
  };
}

function audit(layoutBlocks: PaddleOcrLayoutBlock[]): PaddleOcrAudit {
  return {
    provider: "paddleocr",
    model: "test",
    jobId: "job",
    rawJsonl: "",
    markdownText: "",
    durationMs: 1,
    imageWidth: 100,
    imageHeight: 100,
    layoutBlocks
  };
}

describe("large-question OCR evidence blocks", () => {
  it("keeps valid header and table blocks because labels are only hints", () => {
    const result = usableOcrBlocks(audit([
      block("header-answer", "header", [1, 1, 30, 20]),
      block("table-answer", "table", [2, 25, 70, 80])
    ]));

    expect(result.map((item) => item.blockId)).toEqual(["header-answer", "table-answer"]);
  });

  it("rejects invalid, out-of-bounds, empty and duplicate evidence blocks", () => {
    const result = usableOcrBlocks(audit([
      block("valid", "text", [1, 1, 20, 20]),
      block("valid", "table", [30, 30, 50, 50]),
      block("reversed", "text", [20, 20, 10, 10]),
      block("outside", "text", [90, 90, 120, 120]),
      block("", "text", [1, 1, 20, 20])
    ]));

    expect(result.map((item) => item.blockId)).toEqual(["valid"]);
  });
});

describe("hasExplicitMissingAudit", () => {
  it("recognizes natural Chinese absence reasons with search scope", () => {
    expect(hasExplicitMissingAudit("检查整页答卷，学生未综合写出外力的大小范围 60 N<=F<=180 N。")).toBe(true);
    expect(hasExplicitMissingAudit("逐块检查整页答卷（block-02至block-03），学生仅在平衡方程中直接使用符号 kΔx，未发现单独计算弹簧伸长量及弹簧弹力 T=80 N 的过程。")).toBe(true);
    expect(hasExplicitMissingAudit("通读全卷，学生未单独列出支持力方程。")).toBe(true);
    expect(hasExplicitMissingAudit("遍历所有区块，未给出牛顿第二定律表达式。")).toBe(true);
    expect(hasExplicitMissingAudit("核对答卷各区块，未见相关推导过程。")).toBe(true);
    // Real-world cases previously rejected by overly rigid regex
    expect(hasExplicitMissingAudit("在第(2)问作答区域block-04及后续空白区域block-05中，未检索到滑块从B到C段的动能定理方程。")).toBe(true);
    expect(hasExplicitMissingAudit("在第(2)问作答区域block-04及后续空白区域block-05中，未求得B点支持力大小")).toBe(true);
    expect(hasExplicitMissingAudit("在作答区域中未发现圆心角\\theta的求解过程或结果。")).toBe(true);
    expect(hasExplicitMissingAudit("在答题区域未写出轨道半径r")).toBe(true);
    expect(hasExplicitMissingAudit("答卷中未解出B点支持力大小的最终结果")).toBe(true);
    expect(hasExplicitMissingAudit("答卷中未列出从B到C段的动能定理方程")).toBe(true);
    expect(hasExplicitMissingAudit("答卷中未写出竖直位移几何关系与C点速度相关推导")).toBe(true);
    expect(hasExplicitMissingAudit("答卷中未求解圆心角theta")).toBe(true);
  });

  it("rejects absence statements that lack explicit search scope or absence claim", () => {
    expect(hasExplicitMissingAudit("学生未综合写出外力的大小范围")).toBe(false);
    expect(hasExplicitMissingAudit("检查整页答卷，学生写出了 F=20N")).toBe(false);
    expect(hasExplicitMissingAudit("")).toBe(false);
  });
});

import sharp from "sharp";
import type { Rubric } from "../shared/types.js";
import { extractSubquestionAnswerCrops, normalizeLargeQuestionAnswerTriage } from "./largeQuestionGrading.js";

describe("normalizeLargeQuestionAnswerTriage point review target preservation", () => {
  const testRubric: Rubric = {
    version: 1,
    title: "测试大题",
    recognizedQuestionText: "题干",
    status: "locked" as const,
    warnings: [],
    totalScore: 10,
    questionType: "large",
    subquestions: [
      {
        id: "1",
        title: "(1)",
        maxScore: 3,
        finalAnswerPolicy: "full_credit" as const,
        finalAnswers: [{ expression: "2 m/s", signPolicy: "unspecified" }],
        scorePoints: [{ id: "1-1", title: "公式", description: "写出速度公式", expected: "v=2", score: 3, type: "formula" }],
        deductions: []
      },
      {
        id: "2",
        title: "(2)",
        maxScore: 7,
        finalAnswerPolicy: "full_credit" as const,
        finalAnswers: [{ expression: "3mg", signPolicy: "unspecified" }],
        scorePoints: [{ id: "2-1", title: "向心力方程", description: "向心力方程", expected: "F_N-mg=m*v^2/r", score: 7, type: "formula" }],
        deductions: []
      }
    ]
  };

  const testOcr = audit([
    block("block-01", "handwriting", [10, 10, 50, 50]),
    block("block-02", "handwriting", [10, 60, 50, 90])
  ]);

  it("ensures subquestions with process handwriting in blocks enter pointReviewTargets even if final answer is missing", () => {
    const triageData = {
      answers: [
        {
          subquestionId: "1",
          blockIds: ["block-01"],
          status: "correct" as const,
          answerPresence: "confirmed_answer" as const,
          studentAnswer: "2 m/s",
          coordinate: [100, 100, 200, 200],
          confidence: 0.98,
          reason: "第一问正确"
        },
        {
          subquestionId: "2",
          blockIds: ["block-02"],
          status: "missing" as const,
          answerPresence: "no_effective_answer" as const,
          studentAnswer: "",
          coordinate: null,
          confidence: 0.95,
          reason: "学生仅列出向心力方程，未给出最终支持力大小数值结果"
        }
      ],
      transcription: {
        lines: [
          { blockId: "block-01", text: "v = 2 m/s", latex: "v = 2 \text{ m/s}", status: "active" as const, confidence: 0.98, alternatives: [] },
          { blockId: "block-02", text: "F_N - mg = m v^2 / r", latex: "F_N - mg = m \frac{v^2}{r}", status: "active" as const, confidence: 0.95, alternatives: [] }
        ]
      }
    };

    const result = normalizeLargeQuestionAnswerTriage(triageData, testRubric, testOcr);
    expect(result.pointReviewTargets.map((t) => t.subquestion.id)).toContain("2");
    const q2Answer = result.answers.find((a) => a.subquestionId === "2");
    expect(q2Answer?.answerPresence).toBe("confirmed_answer");
    expect(q2Answer?.evidenceLineIds.length).toBeGreaterThan(0);
    const q2EvidenceLine = result.evidence.lines.find((l) => l.id.includes("block-02"));
    expect(q2EvidenceLine?.text).toContain("F_N - mg = m v^2 / r");
  });

  it("safely skips pointReviewTargets for completely blank subquestions without block evidence", () => {
    const triageDataBlank = {
      answers: [
        {
          subquestionId: "1",
          blockIds: ["block-01"],
          status: "correct" as const,
          answerPresence: "confirmed_answer" as const,
          studentAnswer: "2 m/s",
          coordinate: [100, 100, 200, 200],
          confidence: 0.98,
          reason: "第一问正确"
        },
        {
          subquestionId: "2",
          blockIds: [],
          status: "missing" as const,
          answerPresence: "no_effective_answer" as const,
          studentAnswer: "",
          coordinate: null,
          confidence: 0.99,
          reason: "答题区域完全空白未作答"
        }
      ],
      transcription: {
        lines: [
          { blockId: "block-01", text: "v = 2 m/s", latex: "v = 2 \text{ m/s}", status: "active" as const, confidence: 0.98, alternatives: [] }
        ]
      }
    };

    const resultBlank = normalizeLargeQuestionAnswerTriage(triageDataBlank, testRubric, testOcr);
    expect(resultBlank.pointReviewTargets.map((t) => t.subquestion.id)).not.toContain("2");
  });

  it("extractSubquestionAnswerCrops preserves full block height when multiple subquestions share a tall block (>200px)", async () => {
    const tallImage = await sharp({
      create: { width: 400, height: 600, channels: 3, background: { r: 255, g: 255, b: 255 } }
    }).png().toBuffer();

    const sharedOcr: PaddleOcrAudit = {
      provider: "paddleocr",
      model: "test",
      jobId: "job-shared",
      rawJsonl: "",
      markdownText: "",
      durationMs: 1,
      imageWidth: 400,
      imageHeight: 600,
      layoutBlocks: [
        block("block-shared", "text", [20, 50, 380, 450]), // height 400 > 200
        block("block-exclusive", "text", [20, 50, 380, 450])
      ]
    };

    const sharedAnswers = [
      {
        subquestionId: "1",
        status: "incorrect" as const,
        studentAnswer: "1 m/s",
        confidence: 0.9,
        reason: "共享块",
        blockIds: ["block-shared"],
        coordinate: null,
        evidenceLineIds: [],
        evidenceLineIdsByBlockId: new Map<string, string>()
      },
      {
        subquestionId: "2",
        status: "incorrect" as const,
        studentAnswer: "2mg",
        confidence: 0.9,
        reason: "共享块",
        blockIds: ["block-shared"],
        coordinate: null,
        evidenceLineIds: [],
        evidenceLineIdsByBlockId: new Map<string, string>()
      }
    ];

    const sharedRes = await extractSubquestionAnswerCrops(tallImage, testRubric, sharedAnswers, sharedOcr);
    expect(sharedRes.crops).toHaveLength(2);
    // Shared tall block must NOT crop off top 55%; top stays near y=50 (minus padY)
    expect(sharedRes.crops[0]!.pixelRegion[1]).toBeLessThanOrEqual(50);
    expect(sharedRes.crops[0]!.pixelRegion[3]).toBeGreaterThanOrEqual(400);

    const exclusiveRes = await extractSubquestionAnswerCrops(
      tallImage,
      testRubric,
      [{ ...sharedAnswers[0]!, blockIds: ["block-exclusive"] }],
      sharedOcr
    );
    expect(exclusiveRes.crops).toHaveLength(1);
    // Exclusive tall block trims top 55% (50 + 220 = 270, minus padY <= 36 -> >= 234)
    expect(exclusiveRes.crops[0]!.pixelRegion[1]).toBeGreaterThanOrEqual(200);
  });
});
