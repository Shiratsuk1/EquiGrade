import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GradingResult, GradingTemplateSummary, Rubric, SubquestionRubric } from "../shared/types";
import {
  PARADIGM_UI_META,
  applyDefaultEssayBandsToRubric,
  describeSubquestionPolicy,
  filterTemplatesByCriteria,
  hasMissingEssayBandMatrix,
  shouldShowPaperStyleSelector
} from "../shared/multiSubjectHelpers";
import { parseQuestionNumber } from "../shared/pipelineSetup";
import { parseLooseQuestionNumber } from "../shared/rubricTitle";
import {
  EssayBandMatrixMissingBanner,
  SubjectBadge,
  SubjectParadigmSelector,
  SubquestionPolicyBar,
  SubquestionResultMultiSubjectMeta
} from "./MultiSubjectComponents";

describe("Multi-subject UI metadata, policy descriptions, template filtering & rendering", () => {
  it("filters templates by subject with legacy untyped templates defaulting to physics", () => {
    const templates: GradingTemplateSummary[] = [
      {
        id: "t1",
        title: "14.斜面滑块力学计算",
        questionType: "large",
        totalScore: 12,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        gradingCount: 5,
        questionImageCount: 1,
        referenceImageCount: 0
      },
      {
        id: "t2",
        title: "23.材料议论文写作",
        questionType: "large",
        subject: "chinese",
        gradingParadigm: "rubric_band_essay",
        paperStyle: "grid_800",
        totalScore: 60,
        createdAt: "2026-01-02T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
        gradingCount: 3,
        questionImageCount: 0,
        referenceImageCount: 0
      },
      {
        id: "t3",
        title: "15.氧化还原方程式配平",
        questionType: "small",
        subject: "chemistry",
        gradingParadigm: "atomic_blank",
        totalScore: 6,
        createdAt: "2026-01-03T00:00:00Z",
        updatedAt: "2026-01-03T00:00:00Z",
        gradingCount: 2,
        questionImageCount: 0,
        referenceImageCount: 0
      }
    ];

    const physicsOnly = filterTemplatesByCriteria(templates, {
      query: "",
      questionType: "all",
      subject: "physics",
      parseLooseQuestionNumber,
      parseQuestionNumber
    });
    expect(physicsOnly.map((t) => t.id)).toEqual(["t1"]);

    const chineseOnly = filterTemplatesByCriteria(templates, {
      query: "",
      questionType: "all",
      subject: "chinese",
      parseLooseQuestionNumber,
      parseQuestionNumber
    });
    expect(chineseOnly.map((t) => t.id)).toEqual(["t2"]);

    const searchBySubjectName = filterTemplatesByCriteria(templates, {
      query: "化学",
      questionType: "all",
      subject: "all",
      parseLooseQuestionNumber,
      parseQuestionNumber
    });
    expect(searchBySubjectName.map((t) => t.id)).toEqual(["t3"]);
  });

  it("describes grading policies accurately across all paradigms without physics-only hardcoding", () => {
    const processProof = describeSubquestionPolicy(
      {
        finalAnswerPolicy: "process_required",
        scoringAggregation: "best_of_paths",
        alternativePaths: [
          { pathId: "pA", title: "几何法", scorePointIds: ["p1", "p2"] },
          { pathId: "pB", title: "向量法", scorePointIds: ["p3", "p4"] }
        ]
      },
      { subject: "math", gradingParadigm: "stepwise_derivation", questionType: "large" }
    );
    expect(processProof.isProcessRequired).toBe(true);
    expect(processProof.ruleText).toContain("必须核验过程/要点");
    expect(processProof.ruleText).toContain("多解法择优");

    const anyK = describeSubquestionPolicy(
      {
        finalAnswerPolicy: "process_required",
        scoringAggregation: "any_k_cap",
        pointCapCount: 3
      },
      { subject: "history", gradingParadigm: "point_matching", questionType: "large" }
    );
    expect(anyK.aggregationBadge).toBe("任答对 3 点封顶");
    expect(anyK.ruleText).toContain("任答对 3 点封顶");

    const band = describeSubquestionPolicy(
      {
        finalAnswerPolicy: "process_required",
        scoringAggregation: "band_matrix",
        bandDefinitions: [
          { bandId: "b1", label: "一类文", minScore: 51, maxScore: 60, criteriaSummary: "立意深刻" }
        ]
      },
      { subject: "chinese", gradingParadigm: "rubric_band_essay", questionType: "large" }
    );
    expect(band.policyBadge).toBe("分档矩阵定档");
    expect(band.ruleText).toContain("欠字数");

    const physicsDefault = describeSubquestionPolicy({
      finalAnswerPolicy: "full_credit"
    });
    expect(physicsDefault.isProcessRequired).toBe(false);
    expect(physicsDefault.ruleText).toContain("直接满分");
  });

  it("conditionally renders paperStyle selector only for essay and visual diagram paradigms", () => {
    expect(shouldShowPaperStyleSelector("physics", "stepwise_derivation")).toBe(false);
    expect(shouldShowPaperStyleSelector("chemistry", "atomic_blank")).toBe(false);
    expect(shouldShowPaperStyleSelector("chinese", "rubric_band_essay")).toBe(true);
    expect(shouldShowPaperStyleSelector("english", "rubric_band_essay")).toBe(true);
    expect(shouldShowPaperStyleSelector("geography", "visual_diagram")).toBe(true);

    const physicsHtml = renderToStaticMarkup(
      createElement(SubjectParadigmSelector, {
        subject: "physics",
        gradingParadigm: "stepwise_derivation",
        questionType: "large",
        onChange: () => undefined
      })
    );
    expect(physicsHtml).not.toContain("答题纸样式");

    const essayHtml = renderToStaticMarkup(
      createElement(SubjectParadigmSelector, {
        subject: "chinese",
        gradingParadigm: "rubric_band_essay",
        paperStyle: "grid_800",
        questionType: "large",
        onChange: () => undefined
      })
    );
    expect(essayHtml).toContain("答题纸样式");
    expect(essayHtml).toContain("800 字作文方格纸");
  });

  it("renders band matrix table, global deductions, and multi-subject result metadata cleanly", () => {
    const legacyBadge = renderToStaticMarkup(createElement(SubjectBadge, {}));
    expect(legacyBadge).toContain("物理");

    const subqRubric: SubquestionRubric = {
      id: "q1",
      title: "大作文",
      maxScore: 60,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      finalAnswers: [],
      scorePoints: [],
      deductions: [],
      bandDefinitions: [
        { bandId: "band_1", label: "一类文", minScore: 51, maxScore: 60, criteriaSummary: "切合题意，立意深刻" },
        { bandId: "band_2", label: "二类文", minScore: 43, maxScore: 50, criteriaSummary: "符合题意，结构完整" }
      ],
      globalDeductions: [
        { id: "gd1", kind: "missing_title", description: "缺标题扣 2 分", maxDeduct: 2 },
        { id: "gd2", kind: "word_count_shortfall", description: "不足 800 字每少 50 字扣 1 分", maxDeduct: 8 }
      ]
    };
    const policyHtml = renderToStaticMarkup(
      createElement(SubquestionPolicyBar, {
        subquestion: subqRubric,
        rubric: { subject: "chinese", gradingParadigm: "rubric_band_essay", questionType: "large" }
      })
    );
    expect(policyHtml).toContain("分档评分矩阵");
    expect(policyHtml).toContain("一类文");
    expect(policyHtml).toContain("51 ~ 60 分");
    expect(policyHtml).toContain("缺标题扣分");
    expect(policyHtml).toContain("最高扣 2 分");

    const resultSubq: GradingResult["subquestions"][number] = {
      id: "q1",
      title: "大作文",
      score: 48,
      maxScore: 60,
      finalAnswerStatus: "correct",
      scoringAggregation: "band_matrix",
      bandResult: {
        selectedBandId: "band_1",
        selectedBandLabel: "一类文",
        expectedRange: [51, 60],
        rawScoreBeforeGlobalDeductions: 52,
        bandConsistent: true,
        appliedGlobalDeductions: [
          { ruleId: "gd1", kind: "missing_title", deductedScore: 2, reason: "作文缺少标题" },
          { ruleId: "gd2", kind: "typo_per_char", deductedScore: 2, reason: "检出 2 处错别字" }
        ]
      },
      selectedPathId: "path_B",
      pathScores: [
        { pathId: "path_A", title: "几何法", score: 6, selected: false },
        { pathId: "path_B", title: "空间向量法", score: 12, selected: true }
      ],
      anyKCapApplied: {
        capCount: 3,
        awardedPointCount: 3,
        cappedPointIds: ["p4"]
      },
      decisions: [],
      deductions: []
    };
    const resultMetaHtml = renderToStaticMarkup(
      createElement(SubquestionResultMultiSubjectMeta, {
        subquestion: resultSubq,
        subject: "chinese"
      })
    );
    expect(resultMetaHtml).toContain("命中档位：一类文");
    expect(resultMetaHtml).toContain("扣分前得分：52 分");
    expect(resultMetaHtml).toContain("-2 分");
    expect(resultMetaHtml).toContain("空间向量法：12 分（已采用）");
    expect(resultMetaHtml).toContain("任答 3 点封顶");
  });

  it("uses honest non-jargon copy and renders missing-band warning with one-click default matrix application", () => {
    const autoHtml = renderToStaticMarkup(
      createElement(SubjectParadigmSelector, {
        subject: "auto",
        gradingParadigm: "auto",
        questionType: "large",
        allowAuto: true,
        onChange: () => undefined
      })
    );
    expect(autoHtml).toContain("自动识别（按题干关键词）");
    expect(autoHtml).not.toContain("智能判定");
    expect(PARADIGM_UI_META.visual_diagram.description).not.toContain("斜线滤镜");

    const rubricWithoutBands: Rubric = {
      title: "23.材料作文",
      recognizedQuestionText: "请写一篇不少于800字的作文",
      version: 1,
      status: "draft",
      questionType: "large",
      subject: "chinese",
      gradingParadigm: "rubric_band_essay",
      paperStyle: "grid_800",
      totalScore: 60,
      subquestions: [
        {
          id: "q1",
          title: "大作文",
          maxScore: 60,
          finalAnswerPolicy: "process_required",
          finalAnswers: [],
          scorePoints: [{ id: "p1", title: "综合评分", description: "", score: 60, type: "text", expected: "" }],
          deductions: []
        }
      ],
      warnings: []
    };
    expect(hasMissingEssayBandMatrix(rubricWithoutBands)).toBe(true);

    const bannerHtml = renderToStaticMarkup(
      createElement(EssayBandMatrixMissingBanner, {
        rubric: rubricWithoutBands,
        onApplyDefaultTemplate: () => undefined,
        onEditCustom: () => undefined
      })
    );
    expect(bannerHtml).toContain("缺少分档评分矩阵");
    expect(bannerHtml).toContain("一键套用语文默认四档作文模板");
    expect(bannerHtml).toContain("自定义档位");

    const applied = applyDefaultEssayBandsToRubric(rubricWithoutBands);
    expect(applied.templateLabel).toBe("语文默认四档作文模板");
    expect(hasMissingEssayBandMatrix(applied.rubric)).toBe(false);
    expect(applied.rubric.subquestions[0]!.scoringAggregation).toBe("band_matrix");
    expect(applied.rubric.subquestions[0]!.bandDefinitions?.length).toBe(4);
    expect(applied.rubric.subquestions[0]!.bandDefinitions?.[0]).toMatchObject({ minScore: 51, maxScore: 60 });
    expect(applied.rubric.subquestions[0]!.globalDeductions?.length).toBeGreaterThanOrEqual(3);

    // Non-60pt rubric scales bands proportionally without exceeding maxScore
    const scaled = applyDefaultEssayBandsToRubric({
      ...rubricWithoutBands,
      totalScore: 12,
      subquestions: [{ ...rubricWithoutBands.subquestions[0]!, maxScore: 12 }]
    });
    const scaledBands = scaled.rubric.subquestions[0]!.bandDefinitions ?? [];
    expect(scaledBands.length).toBe(4);
    expect(scaledBands.every((b) => b.minScore <= b.maxScore && b.maxScore <= 12)).toBe(true);
    expect(scaledBands[0]!.maxScore).toBe(12);
  });
});
