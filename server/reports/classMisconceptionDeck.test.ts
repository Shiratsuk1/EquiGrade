import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionResult } from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import {
  buildClassMisconceptionDeckModel,
  generateClassMisconceptionDeck
} from "./classMisconceptionDeck.js";
import type { ReportImageResolver } from "./reportCommon.js";

const TINY_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0eQAAAAASUVORK5CYII=";

const stubImageResolver: ReportImageResolver = async () => ({
  dataUri: TINY_PNG_DATA_URI,
  missing: false
});

function createRubric(): Rubric {
  return {
    title: "平抛与斜面碰撞综合题",
    recognizedQuestionText: "小球从斜面顶端以初速度水平抛出并落在斜面上。",
    version: 1,
    status: "saved",
    questionType: "large",
    totalScore: 10,
    warnings: [],
    subquestions: [
      {
        id: "sub_1",
        title: "sub_1",
        maxScore: 4,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "2.0\\text{ s}" }],
        scorePoints: [
          {
            id: "pt_1_1",
            title: "斜面倾角位移正切关系",
            description: "tanθ = y / x",
            score: 2,
            type: "formula",
            expected: "\\tan\\theta = \\frac{\\frac{1}{2}gt^2}{v_0 t}"
          },
          {
            id: "pt_1_2",
            title: "飞行时间 t 求解",
            description: "解得 t = 2.0 s",
            score: 2,
            type: "result",
            expected: "t = 2.0\\text{ s}"
          }
        ],
        deductions: []
      },
      {
        id: "sub_2",
        title: "(2) 落点速度大小 v",
        maxScore: 6,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "25\\text{ m/s}" }],
        scorePoints: [
          {
            id: "pt_2_1",
            title: "竖直分速度与矢量合成",
            description: "v = sqrt(v_0^2 + (gt)^2)",
            score: 6,
            type: "result",
            expected: "v = \\sqrt{v_0^2 + (gt)^2} = 25\\text{ m/s}"
          }
        ],
        deductions: []
      }
    ]
  };
}

function makeRecord(params: {
  id: string;
  studentId: string;
  fileName: string;
  pageKey?: string;
  score: number;
  subquestions: SubquestionResult[];
  withBox?: boolean;
}): AnalyticsTemplateRecordSnapshot {
  return {
    id: params.id,
    createdAt: "2026-11-26T10:00:00.000Z",
    answerImageUrl: `/api/history-assets/tpl-deck/${params.id}.png`,
    ...(params.pageKey
      ? {
          sourceContext: {
            sourceType: "web_adapter",
            adapterId: "test",
            pageKey: params.pageKey
          }
        }
      : {}),
    result: {
      id: `res-${params.id}`,
      studentId: params.studentId,
      fileName: params.fileName,
      score: params.score,
      maxScore: 10,
      status: "completed",
      reviewReasons: [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: params.subquestions,
      metrics: {
        ruleCoverage: 1,
        evidenceTraceability: 1,
        autoDecisionRate: 1,
        ambiguityRate: 0,
        durationMs: 900
      },
      modelName: "test-model",
      rubricVersion: 1,
      ...(params.withBox
        ? {
            smallQuestionAudit: {
              pipeline: "staged_vision_crops",
              layoutDurationMs: 20,
              dualRecognitionDurationMs: 40,
              escalatedReviewDurationMs: 0,
              crops: [
                {
                  subquestionId: "sub_1",
                  title: "(1)",
                  coordinate: [100, 140, 520, 380],
                  hasAnswer: true
                }
              ],
              recognitions: []
            }
          }
        : {})
    }
  };
}

function makeTemplate(records: AnalyticsTemplateRecordSnapshot[]): AnalyticsTemplateSnapshot {
  return {
    id: "tpl-deck",
    title: "平抛与斜面碰撞综合题",
    builtIn: false,
    createdAt: "2026-11-26T08:00:00.000Z",
    updatedAt: "2026-11-26T10:30:00.000Z",
    questionText: "题干",
    referenceText: "解析",
    rubric: createRubric(),
    records
  };
}

describe("classMisconceptionDeck", () => {
  it("handles empty records cleanly without NaN and still renders keyboard-navigable deck", async () => {
    const { model, html } = await generateClassMisconceptionDeck(makeTemplate([]), {
      institutionName: "衡准实验中学",
      className: "高三(5)班",
      imageResolver: stubImageResolver
    });

    expect(model.sampleCount).toBe(0);
    expect(model.focusSlides).toHaveLength(0);
    expect(html).toContain('data-deck-anonymous="true"');
    expect(html).toContain("ArrowLeft");
    expect(html).toContain("ArrowRight");
    expect(html).toContain("暂无已批改答卷");
    expect(html).not.toContain("NaN");
  });

  it("handles all-full-score cohort gracefully with exemplar/summary deck", async () => {
    const perfect = makeRecord({
      id: "rec-p1",
      studentId: "王小红_20260001",
      fileName: "王小红_20260001.jpg",
      score: 10,
      withBox: true,
      subquestions: [
        {
          id: "sub_1",
          title: "sub_1",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "2.0 s",
          decisions: [
            { subquestionId: "sub_1", pointId: "pt_1_1", status: "satisfied", evidenceLineIds: [], evidenceQuote: "\\tan\\theta = y/x", reason: "正确", confidence: 1, requiresReview: false, awardedScore: 2, maxScore: 2 },
            { subquestionId: "sub_1", pointId: "pt_1_2", status: "satisfied", evidenceLineIds: [], evidenceQuote: "t = 2.0 s", reason: "正确", confidence: 1, requiresReview: false, awardedScore: 2, maxScore: 2 }
          ],
          deductions: []
        },
        {
          id: "sub_2",
          title: "(2) 落点速度大小 v",
          score: 6,
          maxScore: 6,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "25 m/s",
          decisions: [
            { subquestionId: "sub_2", pointId: "pt_2_1", status: "satisfied", evidenceLineIds: [], evidenceQuote: "v = 25 m/s", reason: "正确", confidence: 1, requiresReview: false, awardedScore: 6, maxScore: 6 }
          ],
          deductions: []
        }
      ]
    });

    const { model, html } = await generateClassMisconceptionDeck(makeTemplate([perfect]), {
      imageResolver: stubImageResolver
    });

    expect(model.sampleCount).toBe(1);
    expect(model.fullScoreCount).toBe(1);
    expect(html).not.toContain("王小红");
    expect(html).not.toContain("20260001");
    expect(html).toContain("样本 #001");
  });

  it("aggregates top misconception points with zero student PII leakage, keyboard nav, XSS escaping, and zero machine jargon", async () => {
    const records: AnalyticsTemplateRecordSnapshot[] = [
      makeRecord({
        id: "rec-a",
        studentId: "高三3班_张伟强_2026080199",
        fileName: "高三3班_张伟强_2026080199_扫描件.jpg",
        pageKey: "zhixue-student-99887766",
        score: 2,
        withBox: true,
        subquestions: [
          {
            id: "sub_1",
            title: "sub_1",
            score: 0,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "1.0 s",
            finalAnswerReason: "张伟强 在 sub_1 把位移正切写成了速度正切，bbox 区域 confidence=0.88",
            decisions: [
              {
                subquestionId: "sub_1",
                pointId: "pt_1_1",
                status: "not_satisfied",
                evidenceLineIds: [],
                evidenceQuote: "\\tan\\theta = \\frac{gt}{v_0}",
                reason: "张伟强 误将速度偏角当作斜面倾角",
                confidence: 0.91,
                requiresReview: false,
                awardedScore: 0,
                maxScore: 2
              },
              {
                subquestionId: "sub_1",
                pointId: "pt_1_2",
                status: "not_satisfied",
                evidenceLineIds: [],
                evidenceQuote: "t = 1.0 s",
                reason: "代入错误关系式导致时间少算一半",
                confidence: 0.95,
                requiresReview: false,
                awardedScore: 0,
                maxScore: 2
              }
            ],
            deductions: []
          },
          {
            id: "sub_2",
            title: "(2) 落点速度大小 v",
            score: 2,
            maxScore: 6,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "15 m/s",
            decisions: [],
            deductions: []
          }
        ]
      }),
      makeRecord({
        id: "rec-b",
        studentId: "李明珠_ZK20260042",
        fileName: "李明珠_ZK20260042.png",
        pageKey: "zhixue-student-55443322",
        score: 0,
        withBox: false,
        subquestions: [
          {
            id: "sub_1",
            title: "sub_1",
            score: 0,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "1.0 s",
            decisions: [
              {
                subquestionId: "sub_1",
                pointId: "pt_1_1",
                status: "not_satisfied",
                evidenceLineIds: [],
                evidenceQuote: "\\tan\\theta = \\frac{gt}{v_0}",
                reason: "错把速度夹角当成位移倾角",
                confidence: 0.93,
                requiresReview: false,
                awardedScore: 0,
                maxScore: 2
              },
              {
                subquestionId: "sub_1",
                pointId: "pt_1_2",
                status: "not_satisfied",
                evidenceLineIds: [],
                evidenceQuote: "t = 1.0 s",
                reason: "计算结果偏小一半",
                confidence: 0.94,
                requiresReview: false,
                awardedScore: 0,
                maxScore: 2
              }
            ],
            deductions: []
          },
          {
            id: "sub_2",
            title: "(2) 落点速度大小 v",
            score: 0,
            maxScore: 6,
            finalAnswerStatus: "missing",
            decisions: [],
            deductions: []
          }
        ]
      }),
      makeRecord({
        id: "rec-c",
        studentId: "赵宇航_20260088",
        fileName: "赵宇航_20260088.png",
        score: 10,
        withBox: true,
        subquestions: [
          {
            id: "sub_1",
            title: "sub_1",
            score: 4,
            maxScore: 4,
            finalAnswerStatus: "correct",
            studentFinalAnswer: "2.0 s",
            decisions: [
              { subquestionId: "sub_1", pointId: "pt_1_1", status: "satisfied", evidenceLineIds: [], evidenceQuote: "\\tan\\theta = \\frac{gt}{2v_0}", reason: "准确", confidence: 0.99, requiresReview: false, awardedScore: 2, maxScore: 2 },
              { subquestionId: "sub_1", pointId: "pt_1_2", status: "satisfied", evidenceLineIds: [], evidenceQuote: "t = 2.0 s", reason: "准确", confidence: 0.99, requiresReview: false, awardedScore: 2, maxScore: 2 }
            ],
            deductions: []
          },
          {
            id: "sub_2",
            title: "(2) 落点速度大小 v",
            score: 6,
            maxScore: 6,
            finalAnswerStatus: "correct",
            studentFinalAnswer: "25 m/s",
            decisions: [
              { subquestionId: "sub_2", pointId: "pt_2_1", status: "satisfied", evidenceLineIds: [], evidenceQuote: "v = 25 m/s", reason: "准确", confidence: 0.99, requiresReview: false, awardedScore: 6, maxScore: 6 }
            ],
            deductions: []
          }
        ]
      })
    ];

    const xssTitle = `</script><script>alert("deck-xss")</script>高三物理讲评`;
    const model = await buildClassMisconceptionDeckModel(makeTemplate(records), {
      institutionName: `机构<img src=x onerror=alert(1)>`,
      className: `班级<b>test</b>`,
      deckTitle: xssTitle,
      imageResolver: stubImageResolver
    });
    const { html } = await generateClassMisconceptionDeck(makeTemplate(records), {
      institutionName: `机构<img src=x onerror=alert(1)>`,
      className: `班级<b>test</b>`,
      deckTitle: xssTitle,
      imageResolver: stubImageResolver
    });

    expect(model.sampleCount).toBe(3);
    expect(model.topBottleneckPoints.length).toBeGreaterThan(0);
    expect(model.focusSlides.some((s) => s.kind === "misconception")).toBe(true);
    expect(model.focusSlides.some((s) => s.kind === "exemplar")).toBe(true);

    // 1. 强断言：零学生 PII 泄漏（姓名、学号、考号、原始文件名、pageKey 均不可出现在整份 HTML 中）
    const forbiddenPii = [
      "张伟强",
      "2026080199",
      "李明珠",
      "ZK20260042",
      "赵宇航",
      "20260088",
      "zhixue-student-99887766",
      "zhixue-student-55443322",
      "扫描件"
    ];
    for (const secret of forbiddenPii) {
      expect(html).not.toContain(secret);
    }
    expect(html).toContain("样本 #");

    // 2. 强断言：键盘翻页逻辑与得分点达成率
    expect(html).toContain("ArrowLeft");
    expect(html).toContain("ArrowRight");
    expect(html).toContain("Top 失分评分点达成率排行");
    expect(html).toContain("33.3%");

    // 3. 强断言：XSS 转义（含 script 闭合逃逸）
    expect(html).not.toContain('<script>alert("deck-xss")</script>');
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");

    // 4. 强断言：零机器黑话与工程缩写，且原卷标注框使用紧贴像素盒防错位
    expect(html).not.toContain("sub_1");
    expect(html).not.toContain("sub_2");
    expect(html).not.toContain("pt_1_1");
    expect(html).not.toContain("bbox");
    expect(html).not.toContain("confidence");
    expect(html).not.toContain("not_satisfied");
    expect(html).not.toContain("零学生 PII");
    expect(html).toContain("已隐藏姓名考号");
    expect(html).toContain("evidence-tight-box");
    expect(html).not.toContain("object-fit: contain");
    expect(html).not.toContain("solutionApproachTag");
    expect(model.focusSlides.some((s) => s.kind === "contrast")).toBe(true);
    expect(html).toContain("正反同屏对比");
  });

  it("slices class misconception deck cleanly by parallel-class batchIds and propagates custom batch name", async () => {
    const batch1Rec = {
      ...makeRecord({
        id: "rec-batch1",
        studentId: "高三1班_陈甲_20261111",
        fileName: "陈甲.png",
        score: 0,
        subquestions: [
          {
            id: "sub_1",
            title: "sub_1",
            score: 0,
            maxScore: 4,
            finalAnswerStatus: "incorrect",
            studentFinalAnswer: "1.0 s",
            decisions: [],
            deductions: []
          },
          {
            id: "sub_2",
            title: "(2) 落点速度大小 v",
            score: 0,
            maxScore: 6,
            finalAnswerStatus: "missing",
            decisions: [],
            deductions: []
          }
        ]
      }),
      createdAt: "2026-11-26T08:00:00.000Z"
    };
    const batch2Rec = {
      ...makeRecord({
        id: "rec-batch2",
        studentId: "高三2班_林乙_20262222",
        fileName: "林乙.png",
        score: 10,
        subquestions: [
          {
            id: "sub_1",
            title: "sub_1",
            score: 4,
            maxScore: 4,
            finalAnswerStatus: "correct",
            studentFinalAnswer: "2.0 s",
            decisions: [
              {
                subquestionId: "sub_1",
                pointId: "pt_1_1",
                status: "satisfied",
                evidenceLineIds: [],
                evidenceQuote: "v-t 图像面积求解",
                reason: "采用 v-t 图像面积巧解准确得出飞行时间",
                confidence: 0.98,
                requiresReview: false,
                awardedScore: 4,
                maxScore: 4
              }
            ],
            deductions: []
          },
          {
            id: "sub_2",
            title: "(2) 落点速度大小 v",
            score: 6,
            maxScore: 6,
            finalAnswerStatus: "correct",
            studentFinalAnswer: "25 m/s",
            decisions: [],
            deductions: []
          }
        ]
      }),
      createdAt: "2026-11-26T10:30:00.000Z"
    };

    const { clusterRecordsIntoNaturalBatches } = await import("../learningAnalytics.js");
    const batches = clusterRecordsIntoNaturalBatches([batch1Rec, batch2Rec], 30);
    expect(batches).toHaveLength(2);
    const batch2Id = batches[1]!.batchId;

    const { model, html, suggestedFileName } = await generateClassMisconceptionDeck(
      makeTemplate([batch1Rec, batch2Rec]),
      {
        batchIds: [batch2Id],
        customBatchNames: { [batch2Id]: "高三(2)班" },
        imageResolver: stubImageResolver
      }
    );

    expect(model.sampleCount).toBe(1);
    expect(model.fullScoreCount).toBe(1);
    expect(model.className).toBe("高三(2)班");
    expect(suggestedFileName).toContain("高三(2)班");
    expect(html).toContain("高三(2)班");
    expect(html).toContain("v-t 图像面积巧解");
    expect(html).not.toContain("陈甲");
    expect(html).not.toContain("林乙");
    expect(html).not.toContain("20262222");
  });
});
