import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  AnalyticsEvidenceSample,
  CohortAnalyticsL1Report,
  CohortAnalyticsL2Briefing,
  CohortAnalyticsPayload,
  CrossCohortWeaknessSummaryItem
} from "../shared/types";
import {
  AnalyticsPrintDocumentView,
  buildSampleRenderKey,
  collectVisibleEvidenceSamples,
  parseAnalyticsPrintRoute
} from "./analytics/AnalyticsPrintReportPage";
import {
  buildRealSampleLookup,
  DeepDiagnosisView,
  humanizeDomainSkillTag,
  humanizeGeneralizationPolicy,
  resolveRealSampleFromEvidencePhoto,
  SampleReliabilityStrip,
  sanitizeDeepDiagnosisDisplayText
} from "./analytics/DeepDiagnosisView";
import { CompactSampleEvidenceChip, OpticalRegionImage } from "./analytics/ProjectorModals";
import {
  ChalkboardFormula,
  formatSubquestionBadge,
  formatSubquestionHeading,
  humanizeAnalyticsSchemaLeaks,
  PedagogicalMathProse,
  splitChalkboardLines
} from "./analytics/PedagogicalMathProse";
import { buildMarkdownHandout, buildPrintableHtmlHandout, buildProjectorDeck } from "./LearningAnalyticsPage";
import { BatchSliceSelector } from "./analytics/BatchSliceSelector";
import {
  buildSideBySideContrastCases,
  SideBySideContrastBoard
} from "./analytics/SideBySideContrastBoard";
import { CohortEvidenceReport } from "./analytics/CohortEvidenceReport";
import { ModelCredentialsHub } from "./ModelCredentialsHub";
import { ModelRoutingSettings } from "./ModelRoutingSettings";

function createSampleL1(): CohortAnalyticsL1Report {
  return {
    templateId: "tpl-spring",
    templateTitle: "弹簧胡克定律实验",
    questionType: "small",
    rubricVersion: 2,
    totalScore: 6,
    generatedAt: "2026-11-18T04:00:00.000Z",
    historyRevision: "v2:n=331:rv=2:latest=2026-11-18T03:00:00.000Z",
    timeSpan: { earliestAt: "2026-11-18T01:00:00.000Z", latestAt: "2026-11-18T03:00:00.000Z" },
    sampleCount: 331,
    supersededCount: 0,
    pendingReviewCount: 0,
    pureBlankSheetCount: 4,
    attemptedZeroScoreCount: 18,
    meanScore: 2.94,
    medianScore: 3,
    stdDev: 1.52,
    maxScoreObserved: 6,
    minScore: 0,
    fullScoreCount: 28,
    fullScoreRate: 28 / 331,
    zeroScoreCount: 22,
    zeroScoreRate: 22 / 331,
    difficultyIndex: 0.49,
    discriminationIndex: 0.56,
    discriminationTier: "excellent",
    scoreHistogram: [
      { bucketLabel: "0分", minScore: 0, maxScore: 0, count: 22, rate: 22 / 331 },
      { bucketLabel: "6分", minScore: 6, maxScore: 6, count: 28, rate: 28 / 331 }
    ],
    proficiencyBands: [
      { band: "excellent", label: "优秀档", rangeText: "≥85%", count: 50, rate: 50 / 331 },
      { band: "good", label: "良好档", rangeText: "70-84%", count: 80, rate: 80 / 331 },
      { band: "pass", label: "及格档", rangeText: "60-69%", count: 90, rate: 90 / 331 },
      { band: "weak", label: "待强化档", rangeText: "<60%", count: 111, rate: 111 / 331 }
    ],
    lossAttribution: [
      {
        category: "precision_or_sigfigs",
        competencyKey: "instrument_sigfigs_and_reading",
        label: "仪器分度值估读尾零 / 有效数字违规",
        specificContextHint: "原长 l_0 集中写成 3（121人）或 3.0（10人）",
        instanceCount: 162,
        pointsLost: 162,
        shareOfTotalLostPoints: 0.34
      }
    ],
    subquestions: [
      {
        subquestionId: "sub_2_3",
        title: "(1) 原长 l_0",
        maxScore: 1,
        referenceAnswers: ["3.00"],
        meanScore: 0.37,
        scoreRate: 0.37,
        discriminationIndex: 0.48,
        evaluatedSampleCount: 151,
        fullSubqCount: 56,
        partialOrStalledCount: 0,
        zeroSubqCount: 95,
        pureBlankCount: 6,
        attemptedMissingResultCount: 0,
        alteredToWrongCount: 9,
        statusCounts: { correct: 56, incorrect: 89, missing: 6, uncertain: 0 },
        categoryBreakdown: [
          {
            category: "precision_or_sigfigs",
            label: "仪器分度值估读尾零 / 有效数字违规",
            specificContextHint: "毫米刻度尺最小分度1mm需估读到0.01cm",
            count: 82,
            pointsLost: 82,
            shareOfSubquestionLoss: 0.78
          }
        ],
        points: [],
        topWrongClusters: [
          {
            clusterKey: "3",
            displayExpression: "3",
            count: 70,
            shareOfWrong: 70 / 89,
            shareOfCohort: 70 / 151,
            category: "precision_or_sigfigs",
            samples: []
          }
        ],
        wrongProcessClusters: [],
        exemplarSamples: []
      }
    ],
    identityBoundaryNote: "匿名学情诊断",
    primaryBottleneckSummary: "原长 l_0 估读尾零缺失集中失分"
  };
}

function createSampleL2(): CohortAnalyticsL2Briefing {
  return {
    schemaVersion: 2,
    templateId: "tpl-spring",
    generatedAt: "2026-11-18T04:10:00.000Z",
    basedOnSampleCount: 331,
    basedOnRevision: "v2:n=331:rv=2:latest=2026-11-18T03:00:00.000Z",
    modelName: "deepseek-v4.1-flash",
    routeKey: "cohort_learning_analytics",
    durationMs: 18500,
    executiveSummary: "全批 331 份样本主要暴露在实验装置几何平行判据与毫米刻度尺估读尾零。",
    commonWeaknesses: [
      {
        competencyKey: "instrument_sigfigs_and_reading",
        competencyLabel: "仪器分度值估读与有效数字规范",
        specificWeaknessTitle: "毫米刻度尺读取弹簧原长时漏写两位估读尾零",
        evidenceSummary: "原长写 3 共 121 人、3.0 共 10 人",
        affectedStudentCount: 138,
        teachingPrescription: "强调分度值 1mm 必须估读到 0.1mm（0.01cm）。"
      }
    ],
    subquestionInsights: [
      {
        subquestionId: "sub_2_3",
        questionEssenceAndOptionMap: "弹簧原长对应 F=0 时图线横轴截距，且须与毫米刻度尺精度一致保留两位小数。",
        boardContrastLatex: "$$\\text{误：}3\\text{ cm}$$ $$\\text{正：}3.00\\text{ cm}$$",
        clusterReviews: [
          {
            clusterRank: 1,
            observedExpression: "3",
            shortErrorTag: "漏写毫米尺两位估读尾零",
            whyWrong: "直接抄写了横截距整数刻度 3，忽略了毫米刻度尺分度值 0.1cm 需估读至 0.01cm。",
            howToLeadBack: "追问表格中其余长度为何都写成 3.50、4.00，引导学生从测量工具分度值对齐精度。"
          }
        ],
        processReviews: []
      }
    ],
    lectureScript: [
      {
        stepOrder: 1,
        segmentTitle: "原长 $l_0$ 读数规范纠偏",
        suggestedMinutes: 4,
        priority: "critical",
        dataEvidence: "70 人写成 3",
        boardAction: "投屏对比切片并板书估读口诀"
      }
    ],
    variantExercises: [
      {
        title: "毫米刻度尺零刻线外读数变式",
        targetedWeakness: "原长 $l_0$ 漏写两位估读尾零",
        problemStatementLatex: "用最小分度为 $1\\text{ mm}$ 的刻度尺测量弹簧原长，末端正对 $4\\text{ cm}$ 刻线，读数为____$\\text{cm}$。",
        referenceAnswerLatex: "$4.00$",
        keyAnalysisLatex: "最小分度 $0.1\\text{ cm}$，需估读到 $0.01\\text{ cm}$，故填 $4.00$。"
      }
    ]
  };
}

describe("PedagogicalMathProse, ChalkboardFormula & badge humanizers", () => {
  it("renders unwrapped LaTeX commands and subscripts in Chinese prose while preserving plain slash units", () => {
    const html = renderToStaticMarkup(
      createElement(PedagogicalMathProse, {
        value:
          "由斜率\\frac{\\mu_0}{x_0}得v_B=\\sqrt{3\\mu_0 g x_0}，单位换算乘10^{-2}，坐标A(0，10.00\\mathrm{cm})；速度v0=0.40m / 0.1s，劲度系数约20 N/m。"
      })
    );

    const plainCopy = [...html.matchAll(/<span class="math-text-copy">([^<]*)<\/span>/g)]
      .map((m) => m[1])
      .join("");

    expect(html).toContain("katex");
    expect(html).toContain("<math");
    expect(html).not.toContain("formula-fallback");
    expect(plainCopy).not.toContain("\\frac");
    expect(plainCopy).not.toContain("\\sqrt");
    expect(plainCopy).not.toContain("\\mu_0");
    // 不含反斜杠或上下标的普通斜杠文本严禁被误拆成堆叠分式
    expect(plainCopy).toContain("0.40m / 0.1s");
    expect(plainCopy).toContain("20 N/m");
  });

  it("strips outer $$ delimiters and splits multi-line chalkboard contrast formulas without display white-box class", () => {
    const lines = splitChalkboardLines(
      "$$F=k(l-l_0)$$ $$\\text{不能画成 }F=kl\\\\\\text{正：}v_0=\\frac{0.40}{0.1}=4\\mathrm{m/s}$$"
    );
    expect(lines).toHaveLength(3);

    // Regression: \\[4pt] immediately followed by an ASCII variable (v_B^2) must never leave [4pt] on line 2
    const spacedLines = splitChalkboardLines(
      "W_f=-\\frac{1}{2}\\mu_0 mgx_0\\\\[4pt]v_B^2-v_0^2=-\\mu_0 gx_0\\\\[6pt]\\text{正：}v_B=\\sqrt{\\mu_0 gx_0}"
    );
    expect(spacedLines).toEqual([
      "W_f=-\\frac{1}{2}\\mu_0 mgx_0",
      "v_B^2-v_0^2=-\\mu_0 gx_0",
      "\\text{正：}v_B=\\sqrt{\\mu_0 gx_0}"
    ]);

    const html = renderToStaticMarkup(
      createElement(ChalkboardFormula, {
        value:
          "$$竖直悬挂不挂钩码\\quad F=0,\\ l=l_0\\quad \\text{（原长测量）}$$ $$平放桌面\\quad 弹簧自重伸长状态改变\\quad \\Rightarrow D错误$$"
      })
    );
    expect(html).toContain("chalkboard-line");
    expect(html).toContain("katex");
    expect(html).not.toContain("formula-fallback");
    expect(html).not.toContain("formula-rendered display");
    expect(html).not.toContain("$$");
    expect(html).not.toContain("[4pt]");
  });

  it("extracts clean subquestion badges and avoids exposing sub_1 / 2_1 or duplicating (1)", () => {
    expect(formatSubquestionHeading("(1) 实验规范判据", 0)).toEqual({
      badge: "(1)",
      displayTitle: "实验规范判据"
    });
    expect(formatSubquestionHeading("第(2)问第1空：平抛初速度 v_0", 1)).toEqual({
      badge: "(2)-1",
      displayTitle: "平抛初速度 v_0"
    });
    expect(formatSubquestionHeading("2-① 作 F-l 图像", 1)).toEqual({
      badge: "2-①",
      displayTitle: "作 F-l 图像"
    });
    expect(formatSubquestionBadge("sub_2_1", 2)).toBe("Q3");
    expect(formatSubquestionBadge("原长 l_0", 0)).toBe("Q1");
  });

  it("humanizes accidental schema enum or camelCase metric leaks at presentation boundary", () => {
    expect(humanizeAnalyticsSchemaLeaks("graph_physics_translation")).toBe(
      "函数图像斜率/截距/面积物理转化"
    );
    const cleaned = humanizeAnalyticsSchemaLeaks(
      "第(2)问masteryRate=0.2804，wroteWrongCount=122，blank_abandoned类instanceCount=74"
    );
    expect(cleaned).toContain("做对率 28%");
    expect(cleaned).toContain("写错 122 人");
    expect(cleaned).toContain("未动笔空白放弃");
    expect(cleaned).toContain("74 人次");
    expect(cleaned).not.toContain("masteryRate");
  });
});

describe("LearningAnalyticsPage printable HTML & Markdown handouts", () => {
  it("strips reference answers and renders offline MathML in student_worksheet mode", () => {
    const html = buildPrintableHtmlHandout({
      l1: createSampleL1(),
      l2: createSampleL2(),
      mode: "student_worksheet"
    });
    expect(html).toContain("班级：_____________");
    expect(html).toContain("姓名：_____________");
    expect(html).toContain("作答与关键物理方程书写区");
    expect(html).toContain("<math");
    expect(html).not.toContain("故填");
    expect(html).not.toContain("参考答案：");
  });

  it("includes question-grounded subquestion reviews, subset sample notes, MathML formulas, and zero machine jargon in teacher_guide", () => {
    const l1 = createSampleL1();
    const l2 = createSampleL2();
    const teacherHtml = buildPrintableHtmlHandout({ l1, l2, mode: "teacher_guide" });
    expect(teacherHtml).toContain("参考答案：");
    expect(teacherHtml).toContain("漏写毫米尺两位估读尾零");
    expect(teacherHtml).toContain("参评样本 151 份");
    expect(teacherHtml).toContain("<math");
    expect(teacherHtml).not.toContain("sub_2_3");
    expect(teacherHtml).not.toContain("deepseek-v4.1-flash");
    expect(teacherHtml).not.toContain("首轮识别");
    expect(teacherHtml).not.toContain("终审裁决");

    const md = buildMarkdownHandout(l1, l2);
    expect(md).toContain("弹簧胡克定律实验");
    expect(md).toContain("参评样本 151 份");
    expect(md).toContain("思路引回");
    expect(md).not.toContain("sub_2_3");
  });
});

function createMultiQuestionLargePayload(): {
  payload: CohortAnalyticsPayload;
  crossWeaknesses: CrossCohortWeaknessSummaryItem[];
  wrongSample: AnalyticsEvidenceSample;
  exemplarStandardSample: AnalyticsEvidenceSample;
  exemplarAltSample: AnalyticsEvidenceSample;
} {
  const wrongSample: AnalyticsEvidenceSample = {
    recordId: "rec-w14",
    resultId: "res-w14",
    anonymousCode: "样本 #014",
    totalScore: 6,
    totalMaxScore: 16,
    subquestionScore: 0,
    subquestionMaxScore: 4,
    observedExpression: "\\sqrt{3\\mu_0 g x_0}",
    confidence: 0.96,
    cropImageUrl: "/api/grading-artifacts/rec-w14/crop-1.jpg",
    fullImageUrl: "/uploads/sheets/rec-w14.jpg",
    focusBoxNormalized: [120, 220, 560, 380]
  };

  const processWrongSample: AnalyticsEvidenceSample = {
    recordId: "rec-p19",
    resultId: "res-p19",
    anonymousCode: "样本 #019",
    totalScore: 5,
    totalMaxScore: 16,
    subquestionScore: 2,
    subquestionMaxScore: 4,
    observedExpression: "W_f = \\mu_0 mg x_0",
    confidence: 0.93,
    fullImageUrl: "/uploads/sheets/rec-p19.jpg",
    focusBoxNormalized: [100, 410, 520, 540]
  };

  const exemplarStandardSample: AnalyticsEvidenceSample = {
    recordId: "rec-e03",
    resultId: "res-e03",
    anonymousCode: "样本 #003",
    totalScore: 16,
    totalMaxScore: 16,
    subquestionScore: 4,
    subquestionMaxScore: 4,
    observedExpression: "v_B = \\sqrt{\\mu_0 g x_0}",
    confidence: 0.99,
    fullImageUrl: "/uploads/sheets/rec-e03.jpg",
    focusBoxNormalized: [80, 150, 620, 340],
    isAlternativeMethod: false
  };

  const exemplarAltSample: AnalyticsEvidenceSample = {
    recordId: "rec-e08",
    resultId: "res-e08",
    anonymousCode: "样本 #008",
    totalScore: 16,
    totalMaxScore: 16,
    subquestionScore: 4,
    subquestionMaxScore: 4,
    observedExpression: "v_B = \\sqrt{v_0^2 - \\mu_0 g x_0}",
    confidence: 0.98,
    fullImageUrl: "/uploads/sheets/rec-e08.jpg",
    focusBoxNormalized: [90, 160, 610, 350],
    isAlternativeMethod: true
  };

  const l1: CohortAnalyticsL1Report = {
    templateId: "tpl-orbit-track",
    templateTitle: "粗糙水平面变摩擦与竖直圆弧轨道综合大题",
    questionType: "large",
    rubricVersion: 3,
    totalScore: 16,
    generatedAt: "2026-11-18T06:30:00.000Z",
    historyRevision: "v2:n=240:rv=3:latest=2026-11-18T06:00:00.000Z",
    timeSpan: { earliestAt: "2026-11-18T02:00:00.000Z", latestAt: "2026-11-18T06:00:00.000Z" },
    identityBoundaryNote: "匿名学情诊断 · 脱敏样本统计",
    sampleCount: 240,
    supersededCount: 5,
    pendingReviewCount: 3,
    meanScore: 9.2,
    medianScore: 9.5,
    stdDev: 3.45,
    minScore: 0,
    maxScoreObserved: 16,
    difficultyIndex: 9.2 / 16,
    discriminationIndex: 0.44,
    discriminationTier: "excellent",
    fullScoreCount: 26,
    fullScoreRate: 26 / 240,
    zeroScoreCount: 15,
    zeroScoreRate: 15 / 240,
    pureBlankSheetCount: 6,
    attemptedZeroScoreCount: 9,
    scoreHistogram: [
      { bucketLabel: "0分", minScore: 0, maxScore: 0, count: 15, rate: 15 / 240 },
      { bucketLabel: "1-8分", minScore: 1, maxScore: 8, count: 85, rate: 85 / 240 },
      { bucketLabel: "9-15分", minScore: 9, maxScore: 15, count: 114, rate: 114 / 240 },
      { bucketLabel: "16分", minScore: 16, maxScore: 16, count: 26, rate: 26 / 240 }
    ],
    proficiencyBands: [
      { band: "excellent", label: "优秀档", rangeText: "≥13.6分", count: 42, rate: 42 / 240 },
      { band: "good", label: "良好档", rangeText: "11.2-13.5分", count: 68, rate: 68 / 240 },
      { band: "pass", label: "及格档", rangeText: "9.6-11.1分", count: 55, rate: 55 / 240 },
      { band: "weak", label: "待强化档", rangeText: "<9.6分", count: 75, rate: 75 / 240 }
    ],
    lossAttribution: [
      {
        category: "sign_unit_or_direction",
        competencyKey: "graph_physics_translation",
        label: "正负号 / 电极极性 / 定性方向判反",
        specificContextHint: "变摩擦力做功漏写负号或未取图线三角形面积 1/2",
        instanceCount: 64,
        pointsLost: 192,
        shareOfTotalLostPoints: 0.42
      }
    ],
    primaryBottleneckSummary: "第(2)问变摩擦力做功图像面积系数 1/2 与负功符号集中失分",
    subquestions: [
      {
        subquestionId: "sub_1",
        title: "(1) 滑块初速度 v_0",
        maxScore: 3,
        meanScore: 2.55,
        scoreRate: 0.85,
        discriminationIndex: 0.32,
        referenceAnswers: ["\\sqrt{2\\mu_0 g x_0}"],
        evaluatedSampleCount: 240,
        fullSubqCount: 204,
        partialOrStalledCount: 12,
        zeroSubqCount: 24,
        statusCounts: { correct: 204, incorrect: 28, missing: 8, uncertain: 0 },
        pureBlankCount: 6,
        attemptedMissingResultCount: 4,
        alteredToWrongCount: 0,
        categoryBreakdown: [],
        points: [],
        topWrongClusters: [],
        wrongProcessClusters: [],
        exemplarSamples: []
      },
      {
        subquestionId: "sub_2",
        title: "(2) 滑至 B 点速度 v_B",
        maxScore: 4,
        meanScore: 1.88,
        scoreRate: 0.47,
        discriminationIndex: 0.51,
        referenceAnswers: ["\\sqrt{\\mu_0 g x_0}"],
        evaluatedSampleCount: 220,
        fullSubqCount: 88,
        partialOrStalledCount: 52,
        zeroSubqCount: 80,
        statusCounts: { correct: 88, incorrect: 110, missing: 22, uncertain: 0 },
        pureBlankCount: 8,
        attemptedMissingResultCount: 14,
        alteredToWrongCount: 11,
        categoryBreakdown: [
          {
            category: "sign_unit_or_direction",
            label: "正负号 / 电极极性 / 定性方向判反",
            specificContextHint: "把摩擦力负功误作正功代入动能定理",
            count: 46,
            pointsLost: 138,
            shareOfSubquestionLoss: 0.54
          }
        ],
        points: [
          {
            pointId: "pt_2_1",
            title: "μ-x 图像面积求变摩擦力功",
            type: "formula",
            maxScore: 2,
            expected: "W_f = -\\frac{1}{2}\\mu_0 mg x_0",
            masteredCount: 102,
            masteryRate: 102 / 220,
            wroteWrongCount: 86,
            omittedCount: 32,
            unreadableCount: 0,
            isKeyBottleneck: true
          },
          {
            pointId: "pt_2_2",
            title: "动能定理联立解出 v_B",
            type: "result",
            maxScore: 2,
            expected: "\\frac{1}{2}mv_B^2 - \\frac{1}{2}mv_0^2 = W_f",
            masteredCount: 88,
            masteryRate: 88 / 220,
            wroteWrongCount: 74,
            omittedCount: 58,
            unreadableCount: 0,
            isKeyBottleneck: false
          }
        ],
        topWrongClusters: [
          {
            clusterKey: "sqrt3",
            displayExpression: "\\sqrt{3\\mu_0 g x_0}",
            category: "sign_unit_or_direction",
            count: 46,
            shareOfWrong: 46 / 110,
            shareOfCohort: 46 / 220,
            samples: [wrongSample]
          }
        ],
        wrongProcessClusters: [
          {
            pointId: "pt_2_1",
            pointTitle: "变摩擦力做功方程",
            quoteLatex: "W_f = \\mu_0 mg x_0",
            count: 39,
            samples: [processWrongSample]
          }
        ],
        exemplarSamples: [exemplarStandardSample, exemplarAltSample]
      },
      {
        subquestionId: "sub_3",
        title: "(3) 圆弧最低点支持力 F_N",
        maxScore: 4,
        meanScore: 2.2,
        scoreRate: 0.55,
        discriminationIndex: 0.46,
        referenceAnswers: ["3mg"],
        evaluatedSampleCount: 240,
        fullSubqCount: 120,
        partialOrStalledCount: 40,
        zeroSubqCount: 80,
        statusCounts: { correct: 120, incorrect: 90, missing: 30, uncertain: 0 },
        pureBlankCount: 12,
        attemptedMissingResultCount: 18,
        alteredToWrongCount: 0,
        categoryBreakdown: [],
        points: [],
        topWrongClusters: [],
        wrongProcessClusters: [],
        exemplarSamples: []
      },
      {
        subquestionId: "sub_4",
        title: "(4) 脱离圆弧临界高度 h_m",
        maxScore: 5,
        meanScore: 2.57,
        scoreRate: 0.514,
        discriminationIndex: 0.49,
        referenceAnswers: ["\\frac{5}{3}R"],
        evaluatedSampleCount: 240,
        fullSubqCount: 96,
        partialOrStalledCount: 64,
        zeroSubqCount: 80,
        statusCounts: { correct: 96, incorrect: 94, missing: 50, uncertain: 0 },
        pureBlankCount: 20,
        attemptedMissingResultCount: 30,
        alteredToWrongCount: 5,
        categoryBreakdown: [
          {
            category: "core_law_misapplied",
            label: "关键物理规律或约束方程建模受阻",
            specificContextHint: "第4问误令最高点速度为零而忽略绳/内轨法向力临界条件 mg\\cos\\theta = m\\frac{v^2}{R}",
            count: 58,
            pointsLost: 174,
            shareOfSubquestionLoss: 0.65
          }
        ],
        points: [],
        topWrongClusters: [],
        wrongProcessClusters: [],
        exemplarSamples: []
      }
    ]
  };

  const l2: CohortAnalyticsL2Briefing = {
    schemaVersion: 2,
    templateId: "tpl-orbit-track",
    generatedAt: "2026-11-18T06:35:00.000Z",
    basedOnSampleCount: 240,
    basedOnRevision: l1.historyRevision,
    modelName: "deepseek-v4.1-flash",
    routeKey: "cohort_learning_analytics",
    durationMs: 22400,
    executiveSummary: "本批 240 份答卷核心失分集中在变摩擦力 μ-x 图像面积转化与第(4)问内轨脱离临界法向力条件。",
    commonWeaknesses: [
      {
        competencyKey: "graph_physics_translation",
        competencyLabel: "函数图像斜率/截距/面积物理转化",
        specificWeaknessTitle: "μ-x 线性变化区漏乘三角形面积系数 1/2 且混淆阻力负功符号",
        evidenceSummary: "86 人写错变摩擦力功方程，46 人算出 √(3μ₀gx₀)",
        affectedStudentCount: 86,
        teachingPrescription: "在黑板上将 μ-x 纵轴乘以 mg 转化为 f-x 图，用阴影面积直观锁定负功。"
      }
    ],
    subquestionInsights: [
      {
        subquestionId: "sub_2",
        questionEssenceAndOptionMap: "动摩擦因数随位移线性减小，摩擦力做功对应 f-x 图线与横轴所围三角形负面积。",
        stepBottleneckGuidance: "引导学生先画 f-x 图像标出起点 μ₀mg 与终点 0，再列动能定理。",
        boardContrastLatex:
          "W_f=-\\frac{1}{2}\\mu_0 mgx_0\\\\[4pt]v_B^2-v_0^2=-\\mu_0 gx_0\\\\[6pt]\\text{正：}v_B=\\sqrt{\\mu_0 gx_0}",
        clusterReviews: [
          {
            clusterRank: 1,
            observedExpression: "\\sqrt{3\\mu_0 g x_0}",
            shortErrorTag: "阻力负功误作正功叠加",
            whyWrong: "动能定理右侧将阻力做功写成了 +1/2 μ₀mgx₀，导致动能反而增大。",
            howToLeadBack: "追问粗糙水平面滑行无外力推进时，滑块到 B 点速率应当比初速度大还是小？"
          }
        ],
        processReviews: [
          {
            processRank: 1,
            quoteLatex: "W_f = \\mu_0 mg x_0",
            whyWrong: "直接套用恒力做功公式且漏写负号。",
            howToLeadBack: "对比恒定摩擦矩形面积与线性递减摩擦三角形面积。"
          }
        ]
      },
      {
        subquestionId: "sub_4",
        questionEssenceAndOptionMap: "第(4)问滑块沿圆弧内壁上升超过圆心等高点后，脱离轨道临界判据为轨道弹力 F_N=0、重力径向分力提供向心力。",
        clusterReviews: [],
        processReviews: []
      }
    ],
    lectureScript: [
      {
        stepOrder: 1,
        segmentTitle: "第(2)问 $\\mu$-$x$ 图像变力做功面积与负号纠偏",
        suggestedMinutes: 6,
        priority: "critical",
        dataEvidence: "46 人算得 $\\sqrt{3\\mu_0 g x_0}$",
        boardAction: "并排投屏样本 #014 与满分样本 #003，板书正误动能定理符号对照"
      }
    ],
    variantExercises: [
      {
        title: "线性递增推力与粗糙面复合做功变式",
        targetedWeakness: "$\\mu$-$x$ 图像面积系数 $\\frac{1}{2}$ 与功的正负号",
        problemStatementLatex:
          "质量为 $m$ 的物块在动摩擦因数从 $0$ 均匀增至 $\\mu_0$ 的粗糙段滑行距离 $x_0$，克服摩擦力做功为？ A. $\\mu_0 mg x_0$ B. $\\frac{1}{2}\\mu_0 mg x_0$ C. $2\\mu_0 mg x_0$ D. $0$",
        referenceAnswerLatex: "B（$\\frac{1}{2}\\mu_0 mg x_0$）",
        keyAnalysisLatex: "摩擦力随位移线性变化，平均摩擦力为 $\\frac{1}{2}\\mu_0 mg$，克服摩擦力做功取正值 $\\frac{1}{2}\\mu_0 mg x_0$。"
      }
    ]
  };

  const payload: CohortAnalyticsPayload = {
    l1,
    l2,
    isL2Stale: false,
    materials: {
      questionText: "如图所示，质量为 $m$ 的滑块以初速度 $v_0$ 滑入粗糙段 $AB$（长 $x_0$），随后进入半径为 $R$ 的竖直光滑圆弧轨道。",
      hasDedicatedQuestionText: true,
      referenceText: "由动能定理得 $v_B = \\sqrt{\\mu_0 g x_0}$，脱离点满足 $mg\\cos\\theta = m\\frac{v^2}{R}$。",
      questionImages: [
        { id: "q-img-1", fileName: "orbit-diagram.png", mimeType: "image/png", url: "/uploads/materials/orbit-diagram.png" }
      ],
      referenceImages: [
        { id: "r-img-1", fileName: "orbit-solution.png", mimeType: "image/png", url: "/uploads/materials/orbit-solution.png" }
      ]
    }
  };

  const crossWeaknesses: CrossCohortWeaknessSummaryItem[] = [
    {
      competencyKey: "graph_physics_translation",
      competencyLabel: "函数图像斜率/截距/面积物理转化",
      cohortCount: 3,
      totalAffectedInstances: 178,
      relatedCohorts: [
        {
          templateId: "tpl-spring",
          templateTitle: "弹簧胡克定律实验",
          specificSummary: "横轴截距原长错读",
          affectedCount: 92
        }
      ]
    }
  ];

  return {
    payload,
    crossWeaknesses,
    wrongSample,
    exemplarStandardSample,
    exemplarAltSample
  };
}

describe("Compact specimen evidence", () => {
  const { wrongSample } = createMultiQuestionLargePayload();
  const renderChip = (sample: AnalyticsEvidenceSample) => renderToStaticMarkup(createElement(
    CompactSampleEvidenceChip,
    { sample, badgeText: "错例", tone: "wrong", onInspect: () => {} }
  ));

  it("shows the cropped thumbnail with projector and record actions by default", () => {
    const markup = renderChip(wrongSample);
    expect(markup).toContain('class="analytics-evidence-thumbnail"');
    expect(markup).toContain(`src="${wrongSample.cropImageUrl}"`);
    expect(markup).toContain("打开课堂投屏");
    expect(markup).toContain(`/history/${wrongSample.recordId}?electron=1`);
    expect(markup).not.toContain('class="analytics-evidence-preview"');
  });

  it("shows the full sheet for older samples without a crop or focus box", () => {
    const markup = renderChip({ ...wrongSample, cropImageUrl: undefined, focusBoxNormalized: undefined });
    expect(markup).toContain(`src="${wrongSample.fullImageUrl}"`);
  });
});

describe("Classroom projector deck", () => {
  it("includes both handout samples from the fourth wrong-answer cluster", () => {
    const { payload, wrongSample } = createMultiQuestionLargePayload();
    const subquestion = payload.l1.subquestions[1];
    const firstCluster = subquestion.topWrongClusters[0];
    const fourthClusterSamples = ["073", "075"].map((number) => ({
      ...wrongSample,
      anonymousCode: `样本 #${number}`,
      recordId: `rec-${number}`,
      resultId: `res-${number}`
    }));
    subquestion.topWrongClusters = [firstCluster, firstCluster, firstCluster, {
      ...firstCluster,
      clusterKey: "fourth",
      samples: fourthClusterSamples
    }];

    const deck = buildProjectorDeck(payload);
    for (const sample of fourthClusterSamples) {
      const item = deck.find((entry) => entry.sample === sample);
      expect(item).toMatchObject({ subquestionTitle: expect.stringContaining("(2)"), kind: "wrong" });
    }
  });

  it("includes the second sample from the third process cluster with that cluster's equation", () => {
    const { payload } = createMultiQuestionLargePayload();
    const subquestion = payload.l1.subquestions[1];
    const firstCluster = subquestion.wrongProcessClusters[0];
    const firstSample = firstCluster.samples[0];
    const secondSample = { ...firstSample, focusBoxNormalized: [100, 540, 520, 630] as [number, number, number, number] };
    const equation = "W=60";
    subquestion.wrongProcessClusters = [firstCluster, firstCluster, {
      ...firstCluster,
      pointId: "pt_2_3",
      quoteLatex: equation,
      samples: [{ ...firstSample }, secondSample]
    }];

    const deck = buildProjectorDeck(payload);
    expect(deck.find((entry) => entry.sample === firstSample)?.headlineLatex).toBe(firstCluster.quoteLatex);
    expect(deck.find((entry) => entry.sample === secondSample)?.headlineLatex).toBe(equation);
  });
});

describe("AnalyticsPrintReportPage route parser & A4 publication static views", () => {
  it("parses /analytics-print/:templateId and /analytics-print/:templateId/:mode plus query fallbacks", () => {
    expect(parseAnalyticsPrintRoute("/analytics-print/tpl-spring", "?electron=1&pdf=1")).toEqual({
      templateId: "tpl-spring",
      mode: "full_report",
      isHeadlessPdf: true,
      autoPrint: false
    });

    expect(
      parseAnalyticsPrintRoute("/analytics-print/tpl%20orbit/student_worksheet", "?autoprint=1")
    ).toEqual({
      templateId: "tpl orbit",
      mode: "student_worksheet",
      isHeadlessPdf: false,
      autoPrint: true
    });

    expect(
      parseAnalyticsPrintRoute("/analytics-print/tpl-spring", "?mode=student_worksheet&pdf=1")
    ).toEqual({
      templateId: "tpl-spring",
      mode: "student_worksheet",
      isHeadlessPdf: true,
      autoPrint: false
    });

    expect(parseAnalyticsPrintRoute("/analytics/tpl-spring", "?electron=1")).toBeNull();
  });

  it("renders 100% of full_report content including >3 subquestions, cropped sample slices, print chalkboard, script & variant solutions with zero jargon", () => {
    const {
      payload,
      crossWeaknesses,
      wrongSample,
      exemplarStandardSample,
      exemplarAltSample
    } = createMultiQuestionLargePayload();

    const sampleDataUrls: Record<string, string> = {
      [buildSampleRenderKey(wrongSample)]: "data:image/jpeg;base64,MOCK_WRONG_SLICE_DATA",
      [buildSampleRenderKey(exemplarStandardSample)]: "data:image/jpeg;base64,MOCK_STD_EXEMPLAR",
      [buildSampleRenderKey(exemplarAltSample)]: "data:image/jpeg;base64,MOCK_ALT_EXEMPLAR"
    };

    const html = renderToStaticMarkup(
      createElement(AnalyticsPrintDocumentView, {
        payload,
        mode: "full_report",
        crossWeaknesses,
        sampleDataUrls
      })
    );

    // 1. Cover header, 4 KPIs, histogram, proficiency bands & cross-cohort radar
    expect(html).toContain("粗糙水平面变摩擦与竖直圆弧轨道综合大题");
    expect(html).toContain("核心讲评锚点：");
    expect(html).toContain("240 份");
    expect(html).toContain("待人工核对 3 份");
    expect(html).toContain("整卷空白 6 · 动笔零分 9");
    expect(html).toContain("区分度 D = 0.44（优良 ≥ 0.40）");
    expect(html).toContain("分数段分布柱状直方图");
    expect(html).toContain("优秀档");
    expect(html).toContain("待强化档");
    expect(html).toContain("跨题共性薄弱维参照");
    expect(html).toContain("3题 · 178人次");
    expect(html).toContain("受阻 86 人");
    expect(html).toContain("课堂抓手：");
    expect(html).toContain("失分环节分类");

    // 2. Original question stem, images & standard reference solution
    expect(html).toContain("/uploads/materials/orbit-diagram.png");
    expect(html).toContain("/uploads/materials/orbit-solution.png");
    expect(html).toContain("竖直光滑圆弧轨道");

    const plainCopy = [...html.matchAll(/<span class="math-text-copy">([^<]*)<\/span>/g)]
      .map((m) => m[1])
      .join("");

    // 3. ALL 4 subquestions (even index 3 >= 3!) must be 100% expanded
    expect(html).toContain("(1)");
    expect(html).toContain("(2)");
    expect(html).toContain("(3)");
    expect(html).toContain("(4)");
    expect(html).toContain("脱离圆弧临界高度");
    expect(plainCopy).toContain("第(4)问滑块沿圆弧内壁上升超过圆心等高点后");
    expect(html).toContain("参评样本 220 份");
    expect(html).toContain("涂改犹疑答错 11 人");

    // 4. Print-friendly chalkboard, step progress bars & guidance
    expect(html).toContain("a4-print-chalkboard");
    expect(html).toContain("建议黑板正误对照板书");
    expect(html).toContain("核心卡点");
    expect(html).toContain("做对本步");
    expect(html).toContain("未得分 118 人（写错 86 · 未写出 32）");
    expect(html).toContain("步骤卡点突破指引：");

    // 5. High-res Canvas DataURL slices & exact pedagogical captions
    expect(html).toContain("data:image/jpeg;base64,MOCK_WRONG_SLICE_DATA");
    expect(html).toContain("data:image/jpeg;base64,MOCK_STD_EXEMPLAR");
    expect(html).toContain("data:image/jpeg;base64,MOCK_ALT_EXEMPLAR");
    expect(html).toContain("样本 #014 · 错例手写特写 · 本问 0/4 · 总 6分");
    expect(html).toContain("样本 #019 · 错误方程原迹 · 本问 2/4 · 总 5分");
    expect(html).toContain("样本 #003 · 满分规范示范 · 本问满分");
    expect(html).toContain("样本 #008 · 等价巧解示范 · 本问满分");

    // 6. Lecture script & fully expanded variant exercise solutions
    expect(html).toContain("本题讲评课整体定调");
    expect(html).toContain("1. 试卷讲评课分钟级时间分配脚本");
    expect(html).toContain("核心精讲");
    expect(html).toContain("线性递增推力与粗糙面复合做功变式");
    expect(html).toContain("参考答案");
    expect(html).toContain("关键解析与防坑要点");
    expect(html).toContain("平均摩擦力为");

    // 7. Hard gates: zero machine jargon, zero [4pt], zero raw LaTeX leaks
    expect(html).not.toContain("sub_1");
    expect(html).not.toContain("sub_2");
    expect(html).not.toContain("sub_4");
    expect(html).not.toContain("pt_2_1");
    expect(html).not.toContain("deepseek-v4.1-flash");
    expect(html).not.toContain("cohort_learning_analytics");
    expect(html).not.toContain("masteryRate");
    expect(html).not.toContain("pureBlankCount");
    expect(html).not.toContain("首轮识别");
    expect(html).not.toContain("终审裁决");
    expect(html).not.toContain("[4pt]");
    expect(html).not.toContain("[6pt]");
    expect(html).not.toContain("$$");
    expect(html).not.toContain("formula-fallback");

    expect(plainCopy).not.toContain("\\frac");
    expect(plainCopy).not.toContain("\\sqrt");
    expect(plainCopy).not.toContain("\\mu_0");
  });

  it("prioritizes original question image without duplicating noisy OCR text when hasDedicatedQuestionText is false", () => {
    const { payload } = createMultiQuestionLargePayload();
    const ocrOnlyPayload: CohortAnalyticsPayload = {
      ...payload,
      materials: {
        ...payload.materials,
        questionText: "OCR 冗余噪声复读文本 XYZ_OCR_NOISE",
        hasDedicatedQuestionText: false
      }
    };

    const html = renderToStaticMarkup(
      createElement(AnalyticsPrintDocumentView, {
        payload: ocrOnlyPayload,
        mode: "full_report"
      })
    );

    expect(html).toContain("/uploads/materials/orbit-diagram.png");
    expect(html).not.toContain("XYZ_OCR_NOISE");
  });

  it("renders student_worksheet mode with student header, 160px dashed workspace, independent option lines, and 100% stripped answers", () => {
    const { payload } = createMultiQuestionLargePayload();
    const html = renderToStaticMarkup(
      createElement(AnalyticsPrintDocumentView, {
        payload,
        mode: "student_worksheet"
      })
    );

    expect(html).toContain("课后 5 分钟靶向纠错微练单");
    expect(html).toContain("班级：______________");
    expect(html).toContain("姓名：______________");
    expect(html).toContain("建议限时：5–8 分钟");
    expect(html).toContain("物理作答规范提醒：");
    expect(html).toContain("【靶向变式 1】");
    expect(html).toContain("作答与关键物理方程书写区：");
    expect(html).toContain("a4-worksheet-space");
    // Options A/B/C/D split cleanly onto independent lines via <br/>
    expect(html).toContain("<br/>");

    // 100% stripped of answers & analysis
    expect(html).not.toContain("参考答案");
    expect(html).not.toContain("关键解析");
    expect(html).not.toContain("平均摩擦力为");
    expect(html).not.toContain("克服摩擦力做功取正值");
    expect(html).not.toContain("deepseek-v4.1-flash");
  });
});

describe("Templated CohortEvidenceReport & Post-Grading ModelRoutingSettings", () => {
  it("renders arbitrary multi-subquestion templates generically with portrait adaptive slices, transcribed rubric, and zero overlay hint text", () => {
    const { payload } = createMultiQuestionLargePayload();
    const html = renderToStaticMarkup(
      createElement(CohortEvidenceReport, {
        l1: payload.l1,
        briefing: payload.l2!,
        materials: {
          ...payload.materials,
          diagramAsset: {
            id: "diagram-1",
            fileName: "question-diagram.png",
            mimeType: "image/png",
            url: "/api/history-assets/tpl-mech/question-diagram.png"
          },
          structuredRubric: [
            {
              subquestionId: "1",
              title: "(1) B点速度",
              maxScore: 4,
              referenceAnswers: ["\\sqrt{\\mu_0 g x_0}"],
              steps: [{ id: "1-1", title: "变力做功", expected: "W_f=-\\frac{1}{2}\\mu_0 mg x_0", score: 2 }]
            }
          ]
        },
        edition: {
          schemaVersion: 2,
          generatedAt: payload.l2!.generatedAt,
          scopeNote: "统一按全班有效卷统计。",
          symbolGuards: ["滑动距离 $x_0$", "动摩擦因数 $\\mu_0$"],
          findings: [
            {
              id: "f-portrait",
              subquestionId: "1",
              title: "变摩擦做功未除以 2",
              count: 27,
              denominator: payload.l1.sampleCount,
              denominatorLabel: "全班有效卷",
              badgeText: "27 人未取平均力",
              badgeTone: "critical",
              observation: "27 人把末态最大摩擦力当成全程恒力计算。",
              derivation: "W_f = -\\frac{1}{2}\\mu_0 mg x_0",
              classroomQuestion: "画出 f-x 图像，图像下面积是矩形还是三角形？",
              examples: [
                {
                  label: "样本 #017",
                  quote: "$W = \\mu_0 mg x_0$",
                  meaning: "漏乘系数 1/2。",
                  photoUrl: "/api/history-assets/tpl-mech/sample-017.webp",
                  layoutHint: "portrait",
                  tag: "漏系数 1/2",
                  tagTone: "err"
                }
              ]
            }
          ]
        },
        isStale: false
      })
    );

    expect(html).toContain("原题物理装置图");
    expect(html).toContain("官方参考解答与评分标准");
    expect(html).toContain("cer-portrait-body");
    expect(html.replace(/<[^>]+>/g, "")).toContain("变摩擦做功未除以 2");
    expect(html).not.toContain("点击放大投屏");
    // Non-built-in template does not render hardcoded swing-belt animation
    expect(html).not.toContain("交互运动演示与实时物理量监控");
  });

  it("exposes user-selectable post-grading annotation, synthesis, and lecture routes in Settings and marks dynamic diagram generation as disabled future feature", () => {
    const html = renderToStaticMarkup(
      createElement(ModelRoutingSettings, {
        variant: "desktop",
        update: () => {},
        form: {
          name: "settings-test",
          baseUrl: "https://api.example.test/v1",
          apiKey: "k",
          visionModel: "v-model",
          textModel: "t-model",
          reviewBaseUrl: "https://review.example.test/v1",
          reviewApiKey: "rk",
          reviewModel: "r-model",
          gradingWorkflowVersion: "nextgen",
          largeQuestionWorkflow: "staged",
          stagedLayoutEngine: "model_native",
          maxRetries: 2,
          maxConcurrency: 2,
          timeoutMs: 60000,
          maxOutputTokens: 8192,
          unreadableReviewThreshold: 2,
          supportsJsonSchema: true,
          supportsJsonObject: false,
          supportsBase64Images: true,
          enabled: true
        }
      })
    );

    expect(html).toContain("学情讲评与逐卷聚类（一键端到端流水线）");
    expect(html).toContain("逐卷作答标注");
    expect(html).toContain("全题典型错因聚类");
    expect(html).toContain("讲评教案与靶向微练生成");
    expect(html).toContain("动态物理交互图自动生成（未来功能）");
    expect(html).toContain("未来功能 · 暂未开放");
    expect(html).toContain("disabled=\"\"");

    const hubHtml = renderToStaticMarkup(
      createElement(ModelCredentialsHub, {
        current: null,
        dirty: false,
        saving: false,
        autoSaveStatus: "saved",
        autoSaveMessage: "",
        lastSavedSeq: 0,
        savedPlainKeys: { endpoints: {} },
        update: () => {},
        onFlushSave: async () => null,
        onKeyFieldFocus: () => {},
        onKeyFieldBlur: () => {},
        onSaveConfig: async () => ({} as never),
        onConfigReplaced: () => {},
        renderFlowDiagram: () => null,
        form: {
          name: "settings-test",
          baseUrl: "https://api.example.test/v1",
          apiKey: "k",
          visionModel: "v-model",
          textModel: "t-model",
          reviewBaseUrl: "https://review.example.test/v1",
          reviewApiKey: "rk",
          reviewModel: "r-model",
          gradingWorkflowVersion: "nextgen",
          largeQuestionWorkflow: "staged",
          stagedLayoutEngine: "model_native",
          maxRetries: 2,
          maxConcurrency: 2,
          timeoutMs: 60000,
          maxOutputTokens: 8192,
          unreadableReviewThreshold: 2,
          supportsJsonSchema: true,
          supportsJsonObject: false,
          supportsBase64Images: true,
          enabled: true
        }
      })
    );
    expect(hubHtml).toContain("学情 · 逐卷作答标注");
    expect(hubHtml).toContain("学情 · 全题典型错因聚类");
    expect(hubHtml).toContain("学情 · 讲评教案与靶向微练生成");
    expect(hubHtml).toContain("学情 · 动态物理交互图自动生成（未来功能）");
    expect(hubHtml).toContain("未来功能 · 暂未开放");
    expect(hubHtml).not.toContain("保存全部更改");
    expect(hubHtml).toContain("修改后自动加密保存");
    expect(hubHtml).toContain("低（low）");
    expect(hubHtml).toContain("中（medium）");
    expect(hubHtml).toContain("高（high）");
    expect(hubHtml).not.toContain("关闭思考");
    expect(hubHtml).not.toContain("超高");
    expect(hubHtml).not.toContain("极限");
  });
});

describe("BatchSliceSelector and SideBySideContrastBoard edge states & zero machine jargon", () => {
  it("renders single-batch and multi-batch selectors cleanly without jargon", () => {
    const singleHtml = renderToStaticMarkup(
      createElement(BatchSliceSelector, {
        totalScore: 16,
        onSelectBatchIds: () => {},
        onRenameBatch: async () => {},
        batchSlice: {
          gapMinutes: 30,
          selectedBatchIds: [],
          activeScopeLabel: "全年级汇总（12 份）",
          batches: [
            {
              batchId: "batch-1-abc",
              label: "第 1 批 · 11/20 09:00",
              defaultLabel: "第 1 批 · 11/20 09:00",
              startAt: "2026-11-20T01:00:00.000Z",
              endAt: "2026-11-20T01:12:00.000Z",
              sampleCount: 12,
              meanScore: 11.2,
              difficultyIndex: 0.7,
              fullScoreCount: 3,
              fullScoreRate: 0.25,
              zeroScoreCount: 1,
              topWeaknessNote: "主要薄弱：第(2)问得分率 48%"
            }
          ]
        }
      })
    );
    expect(singleHtml).toContain("当前共 1 个批改批次");
    expect(singleHtml).not.toContain("平行班对比");
    expect(singleHtml).not.toContain("batchSlice");

    const multiHtml = renderToStaticMarkup(
      createElement(BatchSliceSelector, {
        totalScore: 16,
        onSelectBatchIds: () => {},
        onRenameBatch: async () => {},
        batchSlice: {
          gapMinutes: 30,
          selectedBatchIds: ["batch-2-def"],
          activeScopeLabel: "高三(2)班（20 份）",
          batches: [
            {
              batchId: "batch-1-abc",
              label: "高三(1)班",
              defaultLabel: "第 1 批 · 11/20 09:00",
              customName: "高三(1)班",
              startAt: "2026-11-20T01:00:00.000Z",
              endAt: "2026-11-20T01:12:00.000Z",
              sampleCount: 18,
              meanScore: 12.8,
              difficultyIndex: 0.8,
              fullScoreCount: 6,
              fullScoreRate: 0.33,
              zeroScoreCount: 0,
              topWeaknessNote: "主要薄弱：第(3)问得分率 62%"
            },
            {
              batchId: "batch-2-def",
              label: "高三(2)班",
              defaultLabel: "第 2 批 · 11/20 11:00",
              customName: "高三(2)班",
              startAt: "2026-11-20T03:00:00.000Z",
              endAt: "2026-11-20T03:18:00.000Z",
              sampleCount: 20,
              meanScore: 9.6,
              difficultyIndex: 0.6,
              fullScoreCount: 2,
              fullScoreRate: 0.1,
              zeroScoreCount: 3,
              topWeaknessNote: "主要薄弱：第(2)问得分率 35%"
            }
          ]
        }
      })
    );
    expect(multiHtml).toContain("全年级汇总");
    expect(multiHtml).toContain("高三(1)班");
    expect(multiHtml).toContain("高三(2)班");
    expect(multiHtml).toContain("平行班对比");
    expect(multiHtml).toContain("切回全年级");
  });

  it("handles paired, no-exemplar, no-wrong, and ultra-long solution approach names cleanly in SideBySideContrastBoard", () => {
    const basePayload: CohortAnalyticsPayload = {
      l1: {
        ...createSampleL1(),
        subquestions: [
          {
            ...createSampleL1().subquestions[0]!,
            subquestionId: "sub_1",
            title: "(1) 最低点拉力",
            referenceAnswers: ["14\\text{ N}"],
            topWrongClusters: [
              {
                clusterKey: "12N",
                displayExpression: "12\\text{ N}",
                category: "core_law_misapplied",
                evidenceTag: "漏算重力分量",
                count: 14,
                shareOfWrong: 0.7,
                shareOfCohort: 0.35,
                samples: [
                  {
                    recordId: "r-wrong-1",
                    resultId: "res-w1",
                    anonymousCode: "样本 #014",
                    totalScore: 4,
                    totalMaxScore: 10,
                    subquestionScore: 0,
                    subquestionMaxScore: 4,
                    observedExpression: "12\\text{ N}",
                    confidence: 0.95,
                    fullImageUrl: "/api/history-assets/t/w1.png",
                    focusBoxNormalized: [100, 120, 480, 360]
                  }
                ]
              }
            ],
            exemplarSamples: [],
            solutionApproaches: [
              {
                approachKey: "ultra_long",
                label: "全过程动能定理结合质心参考系与等效重力场极值联合消元超长解法名称测试",
                isAlternative: true,
                highlight: "一步联立避免拆段计算中间速度",
                count: 3,
                shareOfFullScore: 0.3,
                samples: [
                  {
                    recordId: "r-ok-1",
                    resultId: "res-ok1",
                    anonymousCode: "样本 #003",
                    totalScore: 10,
                    totalMaxScore: 10,
                    subquestionScore: 4,
                    subquestionMaxScore: 4,
                    observedExpression: "F = 14\\text{ N}",
                    confidence: 0.98,
                    fullImageUrl: "/api/history-assets/t/ok1.png",
                    isAlternativeMethod: true,
                    solutionApproachTag: "全过程动能定理结合质心参考系与等效重力场极值联合消元超长解法名称测试"
                  }
                ]
              }
            ]
          },
          // 边界态 2：全班无满分卷
          {
            ...createSampleL1().subquestions[0]!,
            subquestionId: "sub_2",
            title: "(2) 传送带生热",
            referenceAnswers: ["48\\text{ J}"],
            topWrongClusters: [
              {
                clusterKey: "24J",
                displayExpression: "24\\text{ J}",
                category: "core_law_misapplied",
                evidenceTag: "把对地位移当相对位移",
                count: 9,
                shareOfWrong: 1,
                shareOfCohort: 0.5,
                samples: [
                  {
                    recordId: "r-wrong-2",
                    resultId: "res-w2",
                    anonymousCode: "样本 #021",
                    totalScore: 2,
                    totalMaxScore: 10,
                    subquestionScore: 0,
                    subquestionMaxScore: 4,
                    observedExpression: "24\\text{ J}",
                    confidence: 0.92,
                    fullImageUrl: "/api/history-assets/t/w2.png"
                  }
                ]
              }
            ],
            exemplarSamples: [],
            solutionApproaches: []
          },
          // 边界态 3：全班无错卷（全员满分）
          {
            ...createSampleL1().subquestions[0]!,
            subquestionId: "sub_3",
            title: "(3) 平抛时间",
            scoreRate: 1,
            referenceAnswers: ["2.0\\text{ s}"],
            topWrongClusters: [],
            wrongProcessClusters: [],
            exemplarSamples: [
              {
                recordId: "r-ok-3",
                resultId: "res-ok3",
                anonymousCode: "样本 #005",
                totalScore: 10,
                totalMaxScore: 10,
                subquestionScore: 2,
                subquestionMaxScore: 2,
                observedExpression: "t = 2.0\\text{ s}",
                confidence: 0.99,
                fullImageUrl: "/api/history-assets/t/ok3.png",
                solutionApproachTag: "规范通解（标准步骤）"
              }
            ],
            solutionApproaches: []
          }
        ]
      },
      l2: null,
      isL2Stale: false,
      materials: {
        questionText: "",
        hasDedicatedQuestionText: false,
        referenceText: "",
        questionImages: [],
        referenceImages: []
      }
    };

    const cases = buildSideBySideContrastCases(basePayload);
    expect(cases).toHaveLength(3);

    // 正常双侧 + 超长解法名
    const htmlPaired = renderToStaticMarkup(
      createElement(SideBySideContrastBoard, {
        templateTitle: "力学综合题",
        scopeLabel: "高三(2)班（20 份）",
        cases,
        initialIndex: 0,
        onClose: () => {}
      })
    );
    expect(htmlPaired).toContain("左错右优 · 同屏对比投屏");
    expect(htmlPaired).toContain("样本 #014");
    expect(htmlPaired).toContain("样本 #003");
    expect(htmlPaired).toContain("tag-ellipsis");
    expect(htmlPaired).not.toContain("solutionApproachTag");
    expect(htmlPaired).not.toContain("sub_1");
    expect(htmlPaired).not.toContain("bbox");
    expect(htmlPaired).not.toContain("confidence");

    // 无满分卷降级态
    const htmlNoExemplar = renderToStaticMarkup(
      createElement(SideBySideContrastBoard, {
        templateTitle: "力学综合题",
        cases,
        initialIndex: 1,
        onClose: () => {}
      })
    );
    expect(htmlNoExemplar).toContain("本问暂未出现满分示范卷");
    expect(htmlNoExemplar).toContain("标准参考答案");

    // 无错卷降级态
    const htmlNoWrong = renderToStaticMarkup(
      createElement(SideBySideContrastBoard, {
        templateTitle: "力学综合题",
        cases,
        initialIndex: 2,
        onClose: () => {}
      })
    );
    expect(htmlNoWrong).toContain("本问暂无集中错例");
    expect(htmlNoWrong).toContain("样本 #005");
  });
});

describe("EquiGrade Deep Diagnosis V3 frontend integration, real sample resolution & multi-subject gating", () => {
  function createDeepDiagnosisV3Payload(): CohortAnalyticsPayload {
    const { payload } = createMultiQuestionLargePayload();
    return {
      ...payload,
      l1: {
        ...payload.l1,
        subjectId: "physics",
        gradingParadigm: "stepwise_derivation",
        sampleQualitySignals: {
          noiseRecordCount: 2,
          noiseRecordIds: ["rec-noise-1", "rec-noise-2"],
          needsReviewCount: 3,
          pureBlankSheetCount: 6,
          pureBlankRecordIds: ["rec-blank-1"],
          schemaMigratedSubqIds: ["sub_2"],
          schemaMigrationNotes: ["第(2)问曾有口径调整，参评有效样本 220 份。"],
          reliabilityTier: "moderate",
          teacherCautionNotes: ["2 份涂抹模糊卷已单列，不计入集中错答推论。"]
        },
        crossSubquestionDependencies: [
          {
            fromId: "sub_2",
            fromTitle: "(2) 滑至 B 点速度 v_B",
            toId: "sub_3",
            toTitle: "(3) 圆弧最低点支持力 F_N",
            pFailGivenFail: 0.78,
            pFailGivenPass: 0.22,
            conditionalDelta: 0.56,
            phi: 0.54,
            fisherPValue: 0.0001,
            bothFailedCount: 86,
            inverseImmuneCount: 24,
            onlyTargetFailedCount: 19,
            bothPassedCount: 69,
            sampleDenom: 198,
            isZeroVariance: false,
            relationKind: "strong_propagation_candidate"
          }
        ],
        sameScoreDivergentClusters: [
          {
            scoreBandLabel: "总分 6 分档",
            scoreValue: 6,
            maxScore: 16,
            totalAtScore: 28,
            divergenceIndex: 0.68,
            subgroups: [
              {
                subgroupKey: "sg-a",
                label: "前问做对但第(2)问变力负功符号反",
                vectorSignature: "1:3|2:0|3:3",
                count: 15,
                recordIds: ["rec-w14"],
                anonymousCodes: ["样本 #014"]
              },
              {
                subgroupKey: "sg-b",
                label: "第(2)问列式正确但圆弧脱离判据缺席",
                vectorSignature: "1:2|2:4|3:0",
                count: 13,
                recordIds: ["rec-p19"],
                anonymousCodes: ["样本 #019"]
              }
            ]
          }
        ]
      },
      l2: {
        ...payload.l2!,
        schemaVersion: 3,
        deepDiagnosis: {
          version: 3,
          subjectId: "physics",
          gradingParadigm: "stepwise_derivation",
          sampleScopeAssessment: {
            sampleCount: 240,
            reliabilityLevel: "moderate",
            generalizationPolicy: "核心结论基于 220 份有效作答核验，可支撑本班讲评定调。",
            honestBoundaryNote: "6 份纯空白与 2 份涂抹卷不纳入错因归因。"
          },
          openingEntryPoint: "先投屏同得 6 分的样本 #014 与 #019，用 2 分钟揭开“同分不同病因”的假象。",
          verifiedFindings: [
            {
              findingId: "finding-secret-id-1",
              title: "线性变摩擦力误按恒力与正功叠加",
              verdict: "confirmed",
              scope: "cohort",
              confidence: "high",
              category: "deep_cognitive",
              blindspotType: "same_score_different_cause",
              domainSkillTag: "变力做功与图像面积转化",
              subquestionIds: ["sub_2"],
              scorePointIds: ["pt_2_1"],
              reportedAffectedCount: 46,
              denominatorCount: 220,
              denominatorLabel: "本问有效参评卷",
              affectedRecordIds: ["rec-w14"],
              claim: "46 名学生将线性递减摩擦力按恒力正功代入动能定理，算得 $v_B=\\sqrt{3\\mu_0 g x_0}$。",
              mechanismAnalysis: "未将 $\\mu$-$x$ 图转化为 $f$-$x$ 图取三角形负面积 $W_f=-\\frac{1}{2}\\mu_0 mg x_0$。",
              surfaceVsDeepDistinction: "表面看似算错系数，深层是对变力做功微元求和与阻力做负功的物理图像缺失。",
              evidenceAnchors: [
                {
                  recordId: "rec-w14",
                  anonymousCode: "样本 #014",
                  subquestionId: "sub_2",
                  quote: "$W_f = +\\mu_0 mg x_0 \\Rightarrow v_B = \\sqrt{3\\mu_0 g x_0}$",
                  studentTotalScore: 6,
                  totalMaxScore: 16,
                  subquestionScore: 0,
                  subquestionMaxScore: 4,
                  role: "contrast_negative",
                  note: "总分 6 分但第(2)问因负功符号反失全分",
                  cropImageUrl: "/api/grading-artifacts/rec-w14/deep-anchor-1.jpg",
                  fullImageUrl: "/uploads/sheets/rec-w14.jpg"
                }
              ],
              counterexamplesOrLimits: "另有 24 名学生第(2)问算错速度但第(3)问仍能写出正确的圆弧向心力表达式。"
            }
          ],
          hiddenSubgroups: [
            {
              subgroupId: "subgroup-secret-1",
              label: "同得 6 分·符号反向型",
              subgroupKind: "same_score_divergence",
              scoreRangeDescription: "总分 6 分（本问 0/4）",
              recordIds: ["rec-w14"],
              anonymousCodes: ["样本 #014"],
              reportedCount: 15,
              distinguishingMechanism: "能完成第(1)问初速度推导，但遇变摩擦力直接漏负号。",
              stratifiedStrategy: "先用 $f$-$x$ 图像正负面积打通概念，再独立完成 1 道变力微练。"
            }
          ],
          contrastPairs: [
            {
              pairId: "pair-same-score-1",
              contrastKind: "same_score_divergence",
              title: "同得 6 分的两条完全不同失分路径",
              subquestionId: "sub_2",
              recordIdA: "rec-w14",
              anonymousCodeA: "样本 #014",
              roleA: "变力负功误作正功",
              quoteA: "$v_B = \\sqrt{3\\mu_0 g x_0}$",
              scoreA: 6,
              subquestionScoreA: 0,
              subquestionMaxScore: 4,
              totalMaxScore: 16,
              cropImageUrlA: "/api/grading-artifacts/rec-w14/pair-a.jpg",
              fullImageUrlA: "/uploads/sheets/rec-w14.jpg",
              recordIdB: "rec-p19",
              anonymousCodeB: "样本 #019",
              roleB: "恒力矩形面积未除 2",
              quoteB: "$W_f = -\\mu_0 mg x_0$",
              scoreB: 6,
              subquestionScoreB: 2,
              cropImageUrlB: "/api/grading-artifacts/rec-p19/pair-b.jpg",
              fullImageUrlB: "/uploads/sheets/rec-p19.jpg",
              divergenceSummary: "两人总分相近，但前者错在功的正负号，后者符号正确却漏乘三角形系数 1/2。",
              teachingPrompt: "请全班对比两份答卷：谁的末速度反而比初速度大了？为什么？",
              counterexampleHint: "即使摩擦力方向画对，未用平均力依然会错一倍。"
            },
            // 非法自配对记录必须被前端防御过滤
            {
              pairId: "pair-invalid-self",
              contrastKind: "error_vs_exemplar",
              title: "非法自配对过滤测试",
              subquestionId: "sub_2",
              recordIdA: "rec-w14",
              anonymousCodeA: "样本 #014",
              roleA: "错例",
              quoteA: "A",
              scoreA: 6,
              subquestionScoreA: 0,
              subquestionMaxScore: 4,
              totalMaxScore: 16,
              recordIdB: "rec-w14",
              anonymousCodeB: "样本 #014",
              roleB: "范例",
              quoteB: "B",
              scoreB: 6,
              subquestionScoreB: 0,
              divergenceSummary: "不应出现",
              teachingPrompt: "不应出现"
            }
          ],
          lectureSteps: [],
          stratifiedInterventions: [
            {
              tierKind: "foundation",
              targetGroupLabel: "符号与图像面积易错组",
              targetMechanism: "将阻力做功误作正功且忽略线性变化系数 1/2",
              targetRecordIds: ["rec-w14"],
              interventionGoal: "能在 2 分钟内画出 $f$-$x$ 图并准确标定负功面积",
              variantTaskPrompt: "质量为 $2m$ 的滑块在 $\\mu$ 从 $2\\mu_0$ 线性减至 $0$ 的路面滑行 $2x_0$，求摩擦力做功 $W_f$。",
              expectedCheck: "必须同时写出负号与 $\\frac{1}{2}$ 系数，得 $W_f = -4\\mu_0 mg x_0$。",
              referenceSolution: "专属参考解答密文XYZ：平均摩擦力为 $\\mu_0 (2m)g$，位移 $2x_0$，故 $W_f = -4\\mu_0 mg x_0$。"
            }
          ],
          abstentionsAndLimitations: [
            {
              topic: "第(4)问高分段涂改原因",
              reason: "仅 5 份涂改卷且字迹叠写，暂不外推为全班共性规律。",
              affectedRecordIds: [],
              sampleSizeWarning: true
            }
          ],
          engineMeta: {
            architectureId: "SECRET_INTERNAL_ARCH_V3",
            stagesRun: ["SECRET_STAGE_FALSIFIER"],
            falsifiedCount: 2
          }
        }
      }
    };
  }

  it("renders DeepDiagnosisView & SampleReliabilityStrip with real scores, KaTeX math, zero enum leaks, and zero engineMeta leaks", () => {
    const v3Payload = createDeepDiagnosisV3Payload();
    const lookup = buildRealSampleLookup(v3Payload);

    const html = renderToStaticMarkup(
      createElement("div", null,
        createElement(SampleReliabilityStrip, {
          l1: v3Payload.l1,
          deepDiagnosis: v3Payload.l2!.deepDiagnosis
        }),
        createElement(DeepDiagnosisView, {
          l1: v3Payload.l1,
          deepDiagnosis: v3Payload.l2!.deepDiagnosis,
          sampleLookup: lookup,
          onInspectAnchor: () => {},
          onInspectSample: () => {},
          onOpenContrastPair: () => {}
        })
      )
    );

    const plainText = html.replace(/<[^>]+>/g, "");
    expect(plainText).toContain("样本适中 · 结论聚焦已核验群体");
    expect(plainText).toContain("线性变摩擦力误按恒力与正功叠加");
    expect(plainText).toContain("深层概念与建模缺陷");
    expect(plainText).toContain("第(2)问");
    expect(plainText).not.toContain("卷面实证确立");
    expect(plainText).not.toContain("经反例核验确认");
    expect(plainText).not.toContain("按保底 / 突破 / 拔尖分层开方");
    expect(plainText).not.toContain("点击进入双栏原卷对比白板");
    expect(plainText).not.toContain("卷面文字摘录实证");
    expect(plainText).toContain("46 / 220 人");
    expect(plainText).toContain("总 6/16分");
    expect(plainText).toContain("同得 6 分·符号反向型");
    expect(plainText).toContain("课堂精选并排对比投屏组（1 组）");
    expect(plainText).not.toContain("非法自配对过滤测试");
    expect(plainText).toContain("跨小问失分关联与逆序免疫对照");
    expect(plainText).toContain("前错后对免疫");
    expect(plainText).toContain("基础保底组");
    expect(plainText).toContain("数据边界与不予过度外推说明");
    expect(html).toContain("katex");
    expect(html).toContain("dd-fold-sec");

    // 发现卡顶部徽章严格精简至 <= 2 枚
    const badgeBlocks = [...html.matchAll(/<div class="dd-finding-badges">([\s\S]*?)<\/div>/g)];
    expect(badgeBlocks.length).toBeGreaterThan(0);
    for (const block of badgeBlocks) {
      const tagCount = (block[1]!.match(/<span class="dd-tag/g) ?? []).length;
      expect(tagCount).toBeLessThanOrEqual(2);
    }

    // 验收门槛与参考解析默认折叠（不泄露给投屏学生）
    expect(html).not.toContain("专属参考解答密文XYZ");

    // 严禁泄露任何内部枚举、字段 ID、架构元信息或裸露 LaTeX
    expect(html).not.toContain("deep_cognitive");
    expect(html).not.toContain("same_score_different_cause");
    expect(html).not.toContain("contrast_negative");
    expect(html).not.toContain("strong_propagation_candidate");
    expect(html).not.toContain("finding-secret-id-1");
    expect(html).not.toContain("subgroup-secret-1");
    expect(html).not.toContain("SECRET_INTERNAL_ARCH_V3");
    expect(html).not.toContain("SECRET_STAGE_FALSIFIER");
    expect(html).not.toContain("sub_2");
    expect(html).not.toContain("pt_2_1");

    const plainCopy = [...html.matchAll(/<span class="math-text-copy">([^<]*)<\/span>/g)]
      .map((m) => m[1])
      .join("");
    expect(plainCopy).not.toContain("\\frac");
    expect(plainCopy).not.toContain("\\sqrt");
  });

  it("hides SampleReliabilityStrip for robust large cohorts with zero warnings, and shows caution for small samples", () => {
    const { payload } = createMultiQuestionLargePayload();
    const robustHtml = renderToStaticMarkup(
      createElement(SampleReliabilityStrip, { l1: payload.l1 })
    );
    expect(robustHtml).toBe("");

    const smallSampleHtml = renderToStaticMarkup(
      createElement(SampleReliabilityStrip, {
        l1: {
          ...payload.l1,
          sampleCount: 4,
          sampleQualitySignals: {
            noiseRecordCount: 0,
            noiseRecordIds: [],
            needsReviewCount: 0,
            pureBlankSheetCount: 0,
            pureBlankRecordIds: [],
            schemaMigratedSubqIds: [],
            schemaMigrationNotes: [],
            reliabilityTier: "low",
            teacherCautionNotes: [
              "当前有效样本仅 4 份，仅反映已交卷学生情况，不宜作为全班稳定性结论。",
              "当前样本量偏小，仅作个案观察提示，切勿外推为整体共性。"
            ]
          }
        },
        deepDiagnosis: {
          ...createDeepDiagnosisV3Payload().l2!.deepDiagnosis!,
          sampleScopeAssessment: {
            sampleCount: 4,
            reliabilityLevel: "low_sample_exploratory",
            generalizationPolicy: "当前有效样本仅 4 份，仅作探索性个案提示，不外推为全班稳定规律。",
            honestBoundaryNote: "样本量较少（4 份），仅反映已交卷学生情况，不宜外推为全班规律。"
          }
        }
      })
    );
    expect(smallSampleHtml).toContain("小样本探索");
    expect(smallSampleHtml).toContain("有效样本 4 份");
    // 同义小样本提醒去重后不应重复堆叠
    const liCount = (smallSampleHtml.match(/<li/g) ?? []).length;
    expect(liCount).toBe(0);
  });

  it("resolves real student scores for clicked evidence photos instead of fabricating score: 0", () => {
    const v3Payload = createDeepDiagnosisV3Payload();
    const lookup = buildRealSampleLookup(v3Payload);

    const resolvedByUrl = resolveRealSampleFromEvidencePhoto({
      photoUrl: "/api/grading-artifacts/rec-w14/crop-1.jpg",
      label: "样本 #014",
      quote: "$\\sqrt{3\\mu_0 g x_0}$",
      subquestionId: "sub_2",
      l1: v3Payload.l1,
      lookup,
      deepDiagnosis: v3Payload.l2?.deepDiagnosis
    });
    expect(resolvedByUrl.recordId).toBe("rec-w14");
    expect(resolvedByUrl.totalScore).toBe(6);
    expect(resolvedByUrl.totalMaxScore).toBe(16);
    expect(resolvedByUrl.subquestionMaxScore).toBe(4);

    const resolvedByAnon = resolveRealSampleFromEvidencePhoto({
      photoUrl: "/api/history-assets/custom-crop.webp",
      label: "样本 #019",
      quote: "W_f = \\mu_0 mg x_0",
      subquestionId: "sub_2",
      l1: v3Payload.l1,
      lookup,
      deepDiagnosis: v3Payload.l2?.deepDiagnosis
    });
    expect(resolvedByAnon.recordId).toBe("rec-p19");
    expect(resolvedByAnon.totalScore).toBe(5);
    expect(resolvedByAnon.subquestionScore).toBe(2);
    expect(resolvedByAnon.subquestionMaxScore).toBe(4);
  });

  it("prioritizes V3 deepDiagnosis contrastPairs (filtering self-pairs) and renders same_score_divergence mode", () => {
    const v3Payload = createDeepDiagnosisV3Payload();
    const cases = buildSideBySideContrastCases(v3Payload);
    // 1 valid V3 deep pair for sub_2 + 0 for sub_1/sub_3/sub_4 (no samples in those)
    expect(cases.some((c) => c.pairId === "pair-same-score-1")).toBe(true);
    expect(cases.some((c) => c.pairId === "pair-invalid-self")).toBe(false);

    const sameScoreCase = cases.find((c) => c.pairId === "pair-same-score-1")!;
    expect(sameScoreCase.contrastMode).toBe("divergent_pair");
    expect(sameScoreCase.wrongSide?.sample.recordId).toBe("rec-w14");
    expect(sameScoreCase.rightSide?.sample.recordId).toBe("rec-p19");

    const html = renderToStaticMarkup(
      createElement(SideBySideContrastBoard, {
        templateTitle: v3Payload.l1.templateTitle,
        cases: [sameScoreCase],
        initialIndex: 0,
        onClose: () => {}
      })
    );
    expect(html).toContain("同分异因对照 · 同屏机制对照");
    expect(html).toContain("请全班对比两份答卷");
    expect(html).toContain("样本 #014");
    expect(html).toContain("样本 #019");
    expect(html).not.toContain("same_score_divergence");
  });

  it("gates PhysicsDiagramStage strictly to physics subject and hides it for non-physics subjects", () => {
    const { payload } = createMultiQuestionLargePayload();
    const edition = {
      schemaVersion: 2 as const,
      generatedAt: payload.l2!.generatedAt,
      scopeNote: "全班有效卷统计",
      findings: []
    };

    const physicsHtml = renderToStaticMarkup(
      createElement(CohortEvidenceReport, {
        edition,
        l1: { ...payload.l1, subjectId: "physics" },
        materials: payload.materials,
        briefing: payload.l2!,
        isStale: false
      })
    );
    expect(physicsHtml).toContain("handout-motion");

    const historyHtml = renderToStaticMarkup(
      createElement(CohortEvidenceReport, {
        edition,
        l1: { ...payload.l1, subjectId: "history" },
        materials: payload.materials,
        briefing: payload.l2!,
        isStale: false
      })
    );
    expect(historyHtml).not.toContain("handout-motion");
    expect(historyHtml).not.toContain("原题物理装置图");
  });

  it("exports V3 deep diagnosis in teacher HTML/Markdown and A4 full_report while keeping student_worksheet 100% answer-free and collecting deep slices for PDF readiness", () => {
    const v3Payload = createDeepDiagnosisV3Payload();

    // 1. collectVisibleEvidenceSamples must include V3 anchor & contrast pair images for waitForDomImageReady
    const collected = collectVisibleEvidenceSamples(v3Payload);
    const urls = collected.map((s) => s.cropImageUrl || s.fullImageUrl);
    expect(urls).toContain("/api/grading-artifacts/rec-w14/deep-anchor-1.jpg");
    expect(urls).toContain("/api/grading-artifacts/rec-w14/pair-a.jpg");
    expect(urls).toContain("/api/grading-artifacts/rec-p19/pair-b.jpg");

    // 2. Teacher HTML & Markdown include deep findings, hidden subgroups, stratified interventions & abstentions with zero jargon
    const teacherHtml = buildPrintableHtmlHandout({
      l1: v3Payload.l1,
      l2: v3Payload.l2,
      mode: "teacher_guide"
    });
    expect(teacherHtml).toContain("深度认知诊断与卷面实证发现");
    expect(teacherHtml).toContain("同得 6 分·符号反向型");
    expect(teacherHtml).toContain("基础保底组");
    expect(teacherHtml).toContain("专属参考解答密文XYZ");
    expect(teacherHtml).not.toContain("非法自配对过滤测试");
    expect(teacherHtml).not.toContain("deep_cognitive");
    expect(teacherHtml).not.toContain("SECRET_INTERNAL_ARCH_V3");

    const md = buildMarkdownHandout(v3Payload.l1, v3Payload.l2);
    expect(md).toContain("深度认知诊断、隐性分层与分层处方");
    expect(md).toContain("同得 6 分·符号反向型");
    expect(md).toContain("证据边界与诚实留白说明");
    expect(md).not.toContain("非法自配对过滤测试");
    expect(md).not.toContain("SECRET_INTERNAL_ARCH_V3");

    // 3. Student HTML & A4 student_worksheet must 100% strip referenceSolution & teacher diagnostics
    const studentHtml = buildPrintableHtmlHandout({
      l1: v3Payload.l1,
      l2: v3Payload.l2,
      mode: "student_worksheet"
    });
    expect(studentHtml).not.toContain("专属参考解答密文XYZ");
    expect(studentHtml).not.toContain("深度认知诊断");

    const a4StudentHtml = renderToStaticMarkup(
      createElement(AnalyticsPrintDocumentView, {
        payload: v3Payload,
        mode: "student_worksheet"
      })
    );
    expect(a4StudentHtml).not.toContain("专属参考解答密文XYZ");
    expect(a4StudentHtml).not.toContain("深度认知洞察");

    // 4. A4 full_report renders V3 deep diagnosis & slices cleanly with zero jargon
    const a4FullHtml = renderToStaticMarkup(
      createElement(AnalyticsPrintDocumentView, {
        payload: v3Payload,
        mode: "full_report"
      })
    );
    expect(a4FullHtml).toContain("深度认知洞察、隐性分层与分层教学处方");
    expect(a4FullHtml).toContain("线性变摩擦力误按恒力与正功叠加");
    expect(a4FullHtml).toContain("/api/grading-artifacts/rec-w14/deep-anchor-1.jpg");
    expect(a4FullHtml).toContain("/api/grading-artifacts/rec-w14/pair-a.jpg");
    expect(a4FullHtml).toContain("基础保底组");
    expect(a4FullHtml).not.toContain("deep_cognitive");
    expect(a4FullHtml).not.toContain("same_score_divergence");
    expect(a4FullHtml).not.toContain("SECRET_INTERNAL_ARCH_V3");
  });

  it("shields teacher UI against snake_case generalizationPolicy/domainSkillTag, algorithm jargon, CJK math subscripts, duplicate reliability bullets, and blank optical crop", () => {
    // 1. Frontend double-shield sanitizers
    expect(
      humanizeGeneralizationPolicy("cohort_only_when_n_ge_8_and_evidence_confirmed", "robust")
    ).not.toContain("cohort_only");
    expect(
      humanizeGeneralizationPolicy("some_unmapped_policy_enum_v9", "low_sample_exploratory")
    ).toContain("样本偏少");
    expect(humanizeDomainSkillTag("energy_conservation_modeling")).toBe("能量守恒与功能关系建模");
    expect(humanizeDomainSkillTag("unmapped_internal_snake_enum")).toBe("");

    const cleaned = sanitizeDeepDiagnosisDisplayText(
      "按2-Medoid拆群，可靠度high；另置F5，S42与S44满分卷可反证；列联表标注独立，且错式 $v_共^2$ 含终审裁决（incorrect）。"
    );
    expect(cleaned).not.toContain("2-Medoid");
    expect(cleaned).not.toContain("可靠度high");
    expect(cleaned).not.toContain("F5");
    expect(cleaned).not.toContain("S42");
    expect(cleaned).not.toContain("S44");
    expect(cleaned).not.toContain("列联表");
    expect(cleaned).not.toContain("incorrect");
    expect(cleaned).toContain("样本 #42");
    expect(cleaned).toContain("v_{\\text{共}}^2");

    // 2. SampleReliabilityStrip deduplicates concatenated honestBoundaryNote vs schemaMigrationNotes & synonymous policy echo
    const v3Payload = createDeepDiagnosisV3Payload();
    const dedupHtml = renderToStaticMarkup(
      createElement(SampleReliabilityStrip, {
        l1: {
          ...v3Payload.l1,
          sampleQualitySignals: {
            ...v3Payload.l1.sampleQualitySignals!,
            schemaMigrationNotes: [
              "(2)第1空仅 150/331 份答卷纳入该空独立计分。",
              "(2)第2空仅 150/331 份答卷纳入该空独立计分。"
            ],
            teacherCautionNotes: [
              "当前有效样本仅 4 份，统计效力不足，以下仅作个案参考不外推全班。"
            ]
          }
        },
        deepDiagnosis: {
          ...v3Payload.l2!.deepDiagnosis!,
          sampleScopeAssessment: {
            sampleCount: 4,
            reliabilityLevel: "low_sample_exploratory",
            generalizationPolicy: "当前有效答卷仅 4 份，统计效力不足，以下仅作个案参考不外推全班。",
            honestBoundaryNote:
              "(2)第1空仅 150/331 份答卷纳入该空独立计分。 (2)第2空仅 150/331 份答卷纳入该空独立计分。"
          }
        }
      })
    );
    const dedupPlain = dedupHtml.replace(/<[^>]+>/g, "");
    expect(dedupPlain).not.toContain("cohort_only_when");
    expect(dedupPlain.match(/\(2\)第1空仅 150\/331/g)).toHaveLength(1);
    expect(dedupPlain.match(/\(2\)第2空仅 150\/331/g)).toHaveLength(1);
    // Synonymous teacherCautionNote ("样本" vs "答卷") is deduplicated against generalizationPolicy
    expect(dedupHtml.match(/<li>/g)).toHaveLength(2);

    // 3. OpticalRegionImage always renders a real native <img> (never blank SVG) even when cropImageUrl is missing and focusBoxNormalized is set
    const { wrongSample } = createMultiQuestionLargePayload();
    const imgHtml = renderToStaticMarkup(
      createElement(OpticalRegionImage, {
        sample: { ...wrongSample, cropImageUrl: undefined },
        variant: "projector"
      })
    );
    expect(imgHtml).toContain("<img");
    expect(imgHtml).toContain(`src="${wrongSample.fullImageUrl}"`);
    expect(imgHtml).not.toContain("<svg");
  });
});
