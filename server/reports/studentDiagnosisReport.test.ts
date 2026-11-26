import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionResult } from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import {
  buildStudentDiagnosisModel,
  generateStudentDiagnosisReport
} from "./studentDiagnosisReport.js";
import type { ReportImageResolver } from "./reportCommon.js";

const TINY_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0eQAAAAASUVORK5CYII=";

const stubImageResolver: ReportImageResolver = async () => ({
  dataUri: TINY_PNG_DATA_URI,
  missing: false
});

function createRubric(): Rubric {
  return {
    title: "滑块变摩擦与圆弧轨道综合题",
    recognizedQuestionText: "质量为 m 的滑块以初速度 v_0 滑过粗糙段后进入光滑圆弧轨道。",
    version: 2,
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
        finalAnswers: [{ expression: "\\sqrt{\\mu_0 g x_0}", unit: "m/s" }],
        scorePoints: [
          {
            id: "pt_1_1",
            title: "平均摩擦力做功",
            description: "由 f-x 图像三角形面积求变力做功",
            score: 2,
            type: "formula",
            expected: "W_f = -\\frac{1}{2}\\mu_0 mg x_0"
          },
          {
            id: "pt_1_2",
            title: "动能定理联立求末速度",
            description: "代入动能定理求 B 点速度",
            score: 2,
            type: "result",
            expected: "v_B = \\sqrt{\\mu_0 g x_0}"
          }
        ],
        deductions: []
      },
      {
        id: "sub_2",
        title: "(2) 圆弧最低点支持力 F_N",
        maxScore: 6,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "3mg" }],
        scorePoints: [
          {
            id: "pt_2_1",
            title: "向心力牛顿第二定律方程",
            description: "在最低点列向心力方程",
            score: 3,
            type: "formula",
            expected: "F_N - mg = m\\frac{v_B^2}{R}"
          },
          {
            id: "pt_2_2",
            title: "解出支持力大小",
            description: "联立解得 F_N = 3mg",
            score: 3,
            type: "result",
            expected: "F_N = 3mg"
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
  score: number;
  subquestions: SubquestionResult[];
  withBoxes?: boolean;
  previousResultId?: string;
  answerImageUrl?: string;
  reviewNote?: string;
  manualOverrideScore?: number;
}): AnalyticsTemplateRecordSnapshot {
  return {
    id: params.id,
    createdAt: "2026-11-26T08:00:00.000Z",
    answerImageUrl: params.answerImageUrl ?? `/api/history-assets/tpl-1/${params.id}.png`,
    ...(params.manualOverrideScore !== undefined
      ? {
          humanReview: {
            status: "manual_site_edit_confirmed",
            suggestedScore: params.manualOverrideScore,
            reviewNote: params.reviewNote
          }
        }
      : params.reviewNote
        ? {
            humanReview: {
              status: "confirmed_ai",
              reviewNote: params.reviewNote
            }
          }
        : {}),
    result: {
      id: `res-${params.id}`,
      previousResultId: params.previousResultId,
      studentId: params.studentId,
      fileName: `${params.id}.png`,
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
        durationMs: 1200
      },
      modelName: "test-model",
      rubricVersion: 2,
      ...(params.withBoxes
        ? {
            nextgenAudit: {
              engineVersion: "nextgen_v2",
              questionType: "large",
              stage1DurationMs: 100,
              visualComposeDurationMs: 50,
              stage2DurationMs: 100,
              stage3DurationMs: 0,
              stage1Model: "m1",
              fastBlankExit: false,
              arbiterSubquestionIds: [],
              crops: [
                {
                  subquestionId: "sub_1",
                  title: "(1)",
                  sourceBox: [80, 120, 480, 360],
                  pixelBox: { left: 80, top: 120, width: 400, height: 240 },
                  upscaleFactor: 2,
                  outputWidth: 800,
                  outputHeight: 480,
                  usedBatchPriorFallback: false,
                  artifactFileName: "crop-1.webp"
                },
                {
                  subquestionId: "sub_2",
                  title: "(2)",
                  sourceBox: [80, 420, 620, 740],
                  pixelBox: { left: 80, top: 420, width: 540, height: 320 },
                  upscaleFactor: 2,
                  outputWidth: 1080,
                  outputHeight: 640,
                  usedBatchPriorFallback: false,
                  artifactFileName: "crop-2.webp"
                }
              ],
              subquestions: []
            }
          }
        : {})
    }
  };
}

function makeTemplate(records: AnalyticsTemplateRecordSnapshot[]): AnalyticsTemplateSnapshot {
  return {
    id: "tpl-diag-1",
    title: "滑块变摩擦与圆弧轨道综合题",
    builtIn: false,
    createdAt: "2026-11-26T07:00:00.000Z",
    updatedAt: "2026-11-26T09:00:00.000Z",
    questionText: "题目文本",
    referenceText: "参考解析",
    rubric: createRubric(),
    records
  };
}

describe("studentDiagnosisReport", () => {
  it("handles empty records cleanly with printable empty state and zero NaN", async () => {
    const template = makeTemplate([]);
    const { model, html } = await generateStudentDiagnosisReport(template, {
      institutionName: "启明物理工作室",
      className: "高三(1)班",
      generatedDate: "2026-11-26",
      imageResolver: stubImageResolver
    });

    expect(model.sheets).toHaveLength(0);
    expect(model.cohortMeanScore).toBeNull();
    expect(html).toContain("启明物理工作室");
    expect(html).toContain("暂无有效批改记录");
    expect(html).toContain('data-pdf-ready="true"');
    expect(html).toContain("@media print");
    expect(html).not.toContain("NaN");
  });

  it("renders full-score sheet with positive feedback, green evidence overlay, and zero machine jargon", async () => {
    const fullRecord = makeRecord({
      id: "rec-full",
      studentId: "陈思远",
      score: 10,
      withBoxes: true,
      subquestions: [
        {
          id: "sub_1",
          title: "sub_1",
          score: 4,
          maxScore: 4,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "\\sqrt{\\mu_0 g x_0}",
          decisions: [
            {
              subquestionId: "sub_1",
              pointId: "pt_1_1",
              status: "satisfied",
              decisionSource: "final_answer_authority",
              evidenceLineIds: [],
              evidenceQuote: "W_f = -\\frac{1}{2}\\mu_0 mg x_0",
              reason: "confidence=0.99 bbox satisfied",
              confidence: 0.99,
              requiresReview: false,
              awardedScore: 2,
              maxScore: 2
            },
            {
              subquestionId: "sub_1",
              pointId: "pt_1_2",
              status: "satisfied",
              evidenceLineIds: [],
              evidenceQuote: "v_B = \\sqrt{\\mu_0 g x_0}",
              reason: "结果准确",
              confidence: 0.98,
              requiresReview: false,
              awardedScore: 2,
              maxScore: 2
            }
          ],
          deductions: []
        },
        {
          id: "sub_2",
          title: "(2) 圆弧最低点支持力 F_N",
          score: 6,
          maxScore: 6,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "3mg",
          decisions: [
            {
              subquestionId: "sub_2",
              pointId: "pt_2_1",
              status: "satisfied",
              evidenceLineIds: [],
              evidenceQuote: "F_N - mg = m\\frac{v_B^2}{R}",
              reason: "方程正确",
              confidence: 0.97,
              requiresReview: false,
              awardedScore: 3,
              maxScore: 3
            },
            {
              subquestionId: "sub_2",
              pointId: "pt_2_2",
              status: "satisfied",
              evidenceLineIds: [],
              evidenceQuote: "F_N = 3mg",
              reason: "求解准确",
              confidence: 0.99,
              requiresReview: false,
              awardedScore: 3,
              maxScore: 3
            }
          ],
          deductions: []
        }
      ]
    });

    const { model, html } = await generateStudentDiagnosisReport(makeTemplate([fullRecord]), {
      institutionName: "星河数理培优",
      className: "高三物竞班",
      generatedDate: "2026-11-26",
      imageResolver: stubImageResolver
    });

    expect(model.sheets).toHaveLength(1);
    expect(model.sheets[0]!.isFullScore).toBe(true);
    expect(model.sheets[0]!.annotations).toHaveLength(2);
    expect(model.sheets[0]!.annotations.every((a) => a.tone === "awarded")).toBe(true);

    expect(html).toContain("星河数理培优");
    expect(html).toContain("高三物竞班");
    expect(html).toContain("陈思远");
    expect(html).toContain("满分达成");
    expect(html).toContain("evidence-overlay-svg");
    expect(html).toContain("#16a34a");
    expect(html).toContain("<math");
    // 严格杜绝机器黑话裸露
    expect(html).not.toContain("sub_1");
    expect(html).not.toContain("sub_2");
    expect(html).not.toContain("pt_1_1");
    expect(html).not.toContain("pt_2_1");
    expect(html).not.toContain("bbox");
    expect(html).not.toContain("confidence");
    expect(html).not.toContain("final_answer_authority");
    expect(html).not.toContain("not_satisfied");
  });

  it("renders partial-score sheet with red SVG evidence boxes, loss reasons, and improvement advice", async () => {
    const partialRecord = makeRecord({
      id: "rec-partial",
      studentId: "周明轩",
      score: 5,
      withBoxes: true,
      subquestions: [
        {
          id: "sub_1",
          title: "sub_1",
          score: 2,
          maxScore: 4,
          finalAnswerStatus: "incorrect",
          studentFinalAnswer: "\\sqrt{3\\mu_0 g x_0}",
          finalAnswerReason: "在 sub_1 中把阻力负功写成正功，confidence=0.91",
          decisions: [
            {
              subquestionId: "sub_1",
              pointId: "pt_1_1",
              status: "not_satisfied",
              evidenceLineIds: [],
              evidenceQuote: "W_f = +\\frac{1}{2}\\mu_0 mg x_0",
              reason: "摩擦力做功漏写负号，bbox 内符号判反",
              confidence: 0.92,
              requiresReview: false,
              awardedScore: 0,
              maxScore: 2
            },
            {
              subquestionId: "sub_1",
              pointId: "pt_1_2",
              status: "satisfied",
              evidenceLineIds: [],
              evidenceQuote: "\\frac{1}{2}mv_B^2 - \\frac{1}{2}mv_0^2 = W_f",
              reason: "动能定理框架正确",
              confidence: 0.95,
              requiresReview: false,
              awardedScore: 2,
              maxScore: 2
            }
          ],
          deductions: []
        },
        {
          id: "sub_2",
          title: "(2) 圆弧最低点支持力 F_N",
          score: 3,
          maxScore: 6,
          finalAnswerStatus: "missing",
          decisions: [
            {
              subquestionId: "sub_2",
              pointId: "pt_2_1",
              status: "satisfied",
              evidenceLineIds: [],
              evidenceQuote: "F_N - mg = m\\frac{v_B^2}{R}",
              reason: "向心力方程正确",
              confidence: 0.95,
              requiresReview: false,
              awardedScore: 3,
              maxScore: 3
            },
            {
              subquestionId: "sub_2",
              pointId: "pt_2_2",
              status: "not_present",
              evidenceLineIds: [],
              evidenceQuote: "",
              reason: "",
              confidence: 0.9,
              requiresReview: false,
              awardedScore: 0,
              maxScore: 3
            }
          ],
          deductions: []
        }
      ]
    });

    const { model, html } = await generateStudentDiagnosisReport(makeTemplate([partialRecord]), {
      teacherNote: "请对照红框重写第(1)问阻力做功正负号。",
      imageResolver: stubImageResolver
    });

    expect(model.sheets[0]!.annotations.some((a) => a.tone === "loss")).toBe(true);
    expect(html).toContain("#dc2626");
    expect(html).toContain("红框：失分 / 待改进证据区");
    expect(html).toContain("摩擦力做功漏写负号");
    expect(html).toContain("针对性提分与改进建议");
    expect(html).toContain("请对照红框重写第(1)问阻力做功正负号。");
    expect(html).not.toContain("sub_1");
    expect(html).not.toContain("bbox");
    expect(html).not.toContain("confidence");
  });

  it("gracefully falls back when evidence coordinates are missing without emitting broken SVG overlays", async () => {
    const noBoxRecord = makeRecord({
      id: "rec-nobox",
      studentId: "李浩然",
      score: 0,
      withBoxes: false,
      subquestions: [
        {
          id: "sub_1",
          title: "sub_1",
          score: 0,
          maxScore: 4,
          finalAnswerStatus: "missing",
          answerPresence: "no_effective_answer",
          decisions: [],
          deductions: []
        }
      ]
    });

    const model = await buildStudentDiagnosisModel(makeTemplate([noBoxRecord]), {
      imageResolver: stubImageResolver
    });
    expect(model.sheets[0]!.annotations).toHaveLength(0);
    expect(model.sheets[0]!.missingBoxFallbackNotice).toContain("未记录局部坐标框");

    const { html } = await generateStudentDiagnosisReport(makeTemplate([noBoxRecord]), {
      imageResolver: stubImageResolver
    });
    expect(html).toContain("未记录局部坐标框");
    expect(html).toContain(TINY_PNG_DATA_URI);
    expect(html).not.toContain('<svg class="evidence-overlay-svg"');
  });

  it("escapes XSS payloads across custom headers, student names, notes, reasons, and blocks unsafe image schemes", async () => {
    const xssPayload = `<script>alert("xss")</script><img src=x onerror=alert(1)>`;
    const xssRecord = makeRecord({
      id: "rec-xss",
      studentId: `学生${xssPayload}`,
      score: 2,
      withBoxes: true,
      answerImageUrl: "javascript:alert(9)",
      reviewNote: `复核备注 ${xssPayload}`,
      subquestions: [
        {
          id: "sub_1",
          title: `sub_1`,
          score: 2,
          maxScore: 4,
          finalAnswerStatus: "incorrect",
          studentFinalAnswer: xssPayload,
          finalAnswerReason: `失分原因 ${xssPayload}`,
          decisions: [],
          deductions: []
        }
      ]
    });

    const { html } = await generateStudentDiagnosisReport(makeTemplate([xssRecord]), {
      institutionName: `机构${xssPayload}`,
      className: `班级${xssPayload}`,
      examTitle: `测试${xssPayload}`,
      teacherNote: `寄语${xssPayload}`
    });

    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x onerror");
    expect(html).not.toContain("javascript:alert(9)");
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  });

  it("strips third-party site fingerprints, internal audit fallback logs, and shrink-wraps evidence overlays to prevent letterbox offset", async () => {
    const rawRec = makeRecord({
      id: "rec-audit-clean",
      studentId: "zhixue:33c2acbc",
      score: 3,
      withBoxes: true,
      subquestions: [
        {
          id: "sub_2",
          title: "(2) 求支持力",
          score: 0,
          maxScore: 7,
          finalAnswerStatus: "uncertain",
          studentFinalAnswer: "F_N = 3mg",
          finalAnswerReason: "未配置独立局部视觉复核模型，保留第一次评分并标记人工复核",
          decisions: [
            {
              subquestionId: "sub_2",
              pointId: "pt_2_1",
              status: "insufficient_evidence",
              awardedScore: 0,
              maxScore: 2,
              evidenceQuote: "",
              confidence: 0.4,
              requiresReview: true,
              reason: "未配置独立小分审验模型，已保留当前分数并标记人工复核。",
              evidenceLineIds: ["line-2"]
            }
          ],
          deductions: []
        }
      ]
    });
    rawRec.result.teacherCommentary = {
      overallComment: "本次作答当前确定得分为 3/10 分。待复核项目当前不计分，复核状态不形成分数区间。",
      strengths: [],
      lostPoints: [],
      auditConcerns: [],
      reviewItems: [],
      basedOnDecisionIds: [],
      status: "fallback",
      version: "1"
    };

    const { model, html } = await generateStudentDiagnosisReport(makeTemplate([rawRec]), {
      imageResolver: stubImageResolver
    });

    expect(model.sheets[0]!.studentDisplayName).toBe("考生 #001");
    expect(html).not.toContain("zhixue:33c2acbc");
    expect(html).not.toContain("未配置独立局部视觉复核模型");
    expect(html).not.toContain("未配置独立小分审验模型");
    expect(html).not.toContain("复核状态不形成分数区间");
    // Shrink-wrap image wrapper ensures SVG overlay aligns 1:1 with rendered image pixels (no object-fit letterbox offset)
    expect(html).toContain("display: inline-block;");
    expect(html).not.toContain("object-fit: contain;");
    expect(html).toContain("evidence-badge-layer");
  });
});
