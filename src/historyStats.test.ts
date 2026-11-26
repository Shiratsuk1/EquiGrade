import { describe, expect, it } from "vitest";
import type { GradingHistoryRecord, GradingTemplateSummary, Rubric } from "../shared/types";
import {
  buildHistoryTemplateCards,
  classifyDifficultyLabel,
  collectSupersededRecordIds,
  computeHistoryCompactStats,
  formatHistoryPct,
  humanizeTeacherPendingReason,
  selectDisplayedHistoryTemplateCards,
  type HistoryStatsInputRow
} from "./historyStats";

function makeRecord(params: {
  id: string;
  resultId?: string;
  previousResultId?: string;
  score: number;
  maxScore: number;
  status?: "completed" | "needs_review" | "failed";
  createdAt?: string;
  humanConfirmed?: boolean;
}): GradingHistoryRecord {
  const resId = params.resultId ?? `res-${params.id}`;
  return {
    id: params.id,
    createdAt: params.createdAt ?? "2026-11-18T08:00:00.000Z",
    modelCallCount: 0,
    answerImage: {
      id: `img-${params.id}`,
      fileName: `${params.id}.png`,
      mimeType: "image/png",
      url: `/api/assets/img-${params.id}`
    },
    ...(params.humanConfirmed
      ? {
          humanReview: {
            status: "confirmed_ai" as const,
            reviewedAt: "2026-11-18T08:10:00.000Z"
          }
        }
      : {}),
    result: {
      id: resId,
      previousResultId: params.previousResultId,
      fileName: `${params.id}.png`,
      studentId: `stu-${params.id}`,
      score: params.score,
      maxScore: params.maxScore,
      status: params.status ?? "completed",
      modelName: "deepseek-v4.1-flash",
      reviewReasons: params.status === "needs_review" ? ["墨迹模糊待核"] : [],
      rubricVersion: 1,
      metrics: {
        ruleCoverage: 1,
        evidenceTraceability: 1,
        autoDecisionRate: 1,
        ambiguityRate: 0,
        durationMs: 1200
      },
      subquestions: [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] }
    }
  };
}

function makeRubric(title: string, totalScore: number, questionType: "large" | "small" = "large"): Rubric {
  return {
    title,
    questionType,
    totalScore,
    version: 1,
    status: "locked",
    recognizedQuestionText: title,
    warnings: [],
    subquestions: []
  };
}

describe("historyStats: cohort cards and filtering", () => {
  it("deduplicates superseded regrades, excludes failed records from mean score, and sorts formal cohorts first", () => {
    const templates: GradingTemplateSummary[] = [
      {
        id: "tpl-builtin",
        title: "内置测试卷",
        questionType: "large",
        totalScore: 18,
        builtIn: true,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-18T09:00:00.000Z",
        gradingCount: 2,
        questionImageCount: 1,
        referenceImageCount: 1
      },
      {
        id: "tpl-small-exp",
        title: "探究弹簧弹力实验",
        questionType: "small",
        totalScore: 6,
        builtIn: false,
        createdAt: "2026-11-10T00:00:00.000Z",
        updatedAt: "2026-11-18T07:00:00.000Z",
        gradingCount: 12,
        questionImageCount: 1,
        referenceImageCount: 1
      },
      {
        id: "tpl-empty",
        title: "待批改新题",
        questionType: "large",
        totalScore: 14,
        builtIn: false,
        createdAt: "2026-11-17T00:00:00.000Z",
        updatedAt: "2026-11-18T08:30:00.000Z",
        gradingCount: 0,
        questionImageCount: 1,
        referenceImageCount: 1
      }
    ];

    const rows: HistoryStatsInputRow[] = [
      // Old record superseded by regrade
      {
        record: makeRecord({ id: "r-old", resultId: "res-1", score: 2, maxScore: 6 }),
        templateId: "tpl-small-exp",
        templateTitle: "探究弹簧弹力实验",
        rubric: makeRubric("探究弹簧弹力实验", 6, "small")
      },
      // Regraded version replacing res-1
      {
        record: makeRecord({ id: "r-new", resultId: "res-2", previousResultId: "res-1", score: 6, maxScore: 6 }),
        templateId: "tpl-small-exp",
        templateTitle: "探究弹簧弹力实验",
        rubric: makeRubric("探究弹簧弹力实验", 6, "small")
      },
      // Failed record (should NOT pull down mean score)
      {
        record: makeRecord({ id: "r-fail", resultId: "res-fail", score: 0, maxScore: 6, status: "failed" }),
        templateId: "tpl-small-exp",
        templateTitle: "探究弹簧弹力实验",
        rubric: makeRubric("探究弹簧弹力实验", 6, "small")
      },
      // Pending review record
      {
        record: makeRecord({ id: "r-rev", resultId: "res-rev", score: 3, maxScore: 6, status: "needs_review" }),
        templateId: "tpl-small-exp",
        templateTitle: "探究弹簧弹力实验",
        rubric: makeRubric("探究弹簧弹力实验", 6, "small")
      },
      // Built-in record
      {
        record: makeRecord({ id: "r-bi", resultId: "res-bi", score: 18, maxScore: 18 }),
        templateId: "tpl-builtin",
        templateTitle: "内置测试卷",
        templateBuiltIn: true,
        rubric: makeRubric("内置测试卷", 18, "large")
      }
    ];

    const cards = buildHistoryTemplateCards(rows, templates);
    expect(cards.map((c) => c.templateId)).toEqual(["tpl-small-exp", "tpl-empty", "tpl-builtin"]);

    const expCard = cards[0]!;
    expect(expCard.rawRecordCount).toBe(4);
    expect(expCard.sampleCount).toBe(2); // r-new (6) + r-rev (3)
    expect(expCard.pendingReviewCount).toBe(1);
    expect(expCard.meanScore).toBe(4.5);
    expect(expCard.scoreRate).toBe(0.75);
    expect(expCard.fullScoreRate).toBe(0.5);

    const emptyCard = cards[1]!;
    expect(emptyCard.sampleCount).toBe(0);
    expect(emptyCard.meanScore).toBeNull();
    expect(emptyCard.scoreRate).toBeNull();

    // Formal cohort selection hides empty & built-in unless toggled or selected
    const folded = selectDisplayedHistoryTemplateCards(cards, "all", false);
    expect(folded.displayedCards.map((c) => c.templateId)).toEqual(["tpl-small-exp"]);
    expect(folded.hiddenMinorCount).toBe(2);

    // Selecting a hidden template surfaces it automatically
    const selectedHidden = selectDisplayedHistoryTemplateCards(cards, "tpl-empty", false);
    expect(selectedHidden.displayedCards.map((c) => c.templateId)).toContain("tpl-empty");

    // Expanding shows all cards
    const expanded = selectDisplayedHistoryTemplateCards(cards, "all", true);
    expect(expanded.displayedCards).toHaveLength(3);
  });
});

describe("historyStats: compact statistical metrics", () => {
  it("computes exact single-template mean, median, stdDev, discrimination D, and proficiency bands", () => {
    const scores = [20, 18, 16, 15, 14, 12, 10, 8, 5, 2, 0, 0];
    const rows: HistoryStatsInputRow[] = scores.map((s, idx) => ({
      record: makeRecord({
        id: `rec-${idx}`,
        score: s,
        maxScore: 20,
        createdAt: `2026-11-18T08:${String(idx).padStart(2, "0")}:00.000Z`
      }),
      templateId: "tpl-large",
      templateTitle: "电磁感应综合解答题",
      rubric: makeRubric("电磁感应综合解答题", 20, "large")
    }));

    const stats = computeHistoryCompactStats(rows, {
      templateId: "tpl-large",
      title: "电磁感应综合解答题",
      questionType: "large",
      totalScore: 20
    });

    expect(stats.mode).toBe("single_template");
    expect(stats.sampleCount).toBe(12);
    expect(stats.meanScore).toBe(10); // sum = 120 / 12 = 10
    expect(stats.medianScore).toBe(11); // middle of [..., 10, 12, ...] = 11
    expect(stats.minScore).toBe(0);
    expect(stats.maxScoreObserved).toBe(20);
    expect(stats.scoreRate).toBe(0.5);
    expect(stats.difficultyLabel).toBe("中上难度");

    // n = 12 => groupK = floor(12 * 0.27) = 3; top3 = [20,18,16] mean 18, low3 = [2,0,0] mean 0.6667 => D = (18 - 0.6667)/20 = 0.8667
    expect(stats.discriminationIndex).toBeCloseTo(0.8667, 4);
    expect(stats.discriminationTone).toBe("good");

    expect(stats.fullScoreCount).toBe(1);
    expect(stats.zeroScoreCount).toBe(2);
    expect(stats.partialScoreCount).toBe(9);

    // Proficiency bands for maxScore 20:
    // >=85% (>=17): 20, 18 -> 2
    // 70-84% (14..16.9): 16, 15, 14 -> 3
    // 60-69% (12..13.9): 12 -> 1
    // <60% (<12): 10, 8, 5, 2, 0, 0 -> 6
    expect(stats.proficiencyBands.map((b) => [b.band, b.count])).toEqual([
      ["excellent", 2],
      ["good", 3],
      ["pass", 1],
      ["weak", 6]
    ]);
  });

  it("computes normalized dimensionless rates in cross-template mode without mixing raw scores", () => {
    const rows: HistoryStatsInputRow[] = [
      {
        record: makeRecord({ id: "s1", score: 6, maxScore: 6 }), // 100%
        templateId: "tpl-a",
        templateTitle: "小题 A"
      },
      {
        record: makeRecord({ id: "s2", score: 10, maxScore: 20 }), // 50%
        templateId: "tpl-b",
        templateTitle: "大题 B"
      },
      {
        record: makeRecord({ id: "s3", score: 0, maxScore: 10 }), // 0%
        templateId: "tpl-c",
        templateTitle: "大题 C"
      }
    ];

    const stats = computeHistoryCompactStats(rows, null);
    expect(stats.mode).toBe("all_templates");
    expect(stats.meanScore).toBeNull();
    expect(stats.templateCount).toBe(3);
    expect(stats.sampleCount).toBe(3);
    expect(stats.scoreRate).toBe(0.5);
    expect(stats.medianScoreRate).toBe(0.5);
    expect(stats.fullScoreCount).toBe(1);
    expect(stats.partialScoreCount).toBe(1);
    expect(stats.zeroScoreCount).toBe(1);
    expect(formatHistoryPct(stats.scoreRate)).toBe("50.0%");
    expect(classifyDifficultyLabel(0.8)).toBe("基础巩固");
    expect(classifyDifficultyLabel(0.2)).toBe("高难综合");
  });

  it("identifies superseded record ids and strips machine jargon from pending review reasons", () => {
    const rows: HistoryStatsInputRow[] = [
      {
        record: makeRecord({ id: "rec-v1", resultId: "res-v1", score: 2, maxScore: 6 }),
        templateId: "tpl-1",
        templateTitle: "实验题"
      },
      {
        record: makeRecord({ id: "rec-v2", resultId: "res-v2", previousResultId: "res-v1", score: 6, maxScore: 6 }),
        templateId: "tpl-1",
        templateTitle: "实验题"
      }
    ];
    expect([...collectSupersededRecordIds(rows)]).toEqual(["rec-v1"]);
    expect(
      humanizeTeacherPendingReason([
        "首轮识别为 3.0，置信度 0.54，第(2)问字迹涂改需人工核对 incorrect"
      ])
    ).toBe("第(2)问字迹涂改需人工核对");
    expect(humanizeTeacherPendingReason([])).toBe("关键作答待人工确认");
  });

  it("preserves v1 on failed regrade, excludes confirmed records from highRiskCount, and honors manual_site_edit_confirmed score overrides", () => {
    const baseUncertainSubq = [
      {
        id: "1",
        title: "(1)",
        score: 0,
        maxScore: 6,
        finalAnswerStatus: "uncertain" as const,
        studentFinalAnswer: "A",
        referenceFinalAnswer: "A",
        decisions: [],
        deductions: []
      }
    ];
    const v1Pending = makeRecord({ id: "rec-v1", resultId: "res-1", score: 0, maxScore: 6, status: "needs_review" });
    v1Pending.result.subquestions = baseUncertainSubq;

    const v2Failed = makeRecord({
      id: "rec-v2-fail",
      resultId: "res-2",
      previousResultId: "res-1",
      score: 0,
      maxScore: 6,
      status: "failed"
    });

    const confirmedHighRisk = makeRecord({
      id: "rec-confirmed",
      resultId: "res-3",
      score: 0,
      maxScore: 6,
      status: "needs_review",
      humanConfirmed: true
    });
    confirmedHighRisk.result.subquestions = baseUncertainSubq;

    const manualOverride = makeRecord({
      id: "rec-manual",
      resultId: "res-4",
      score: 0,
      maxScore: 6,
      status: "needs_review"
    });
    manualOverride.result.subquestions = baseUncertainSubq;
    manualOverride.humanReview = { status: "manual_site_edit_confirmed", suggestedScore: 6 };

    const rows: HistoryStatsInputRow[] = [v1Pending, v2Failed, confirmedHighRisk, manualOverride].map((record) => ({
      record,
      templateId: "tpl-hr",
      templateTitle: "实验小题",
      rubric: makeRubric("实验小题", 6, "small")
    }));

    expect([...collectSupersededRecordIds(rows)]).toEqual([]);
    const stats = computeHistoryCompactStats(rows, {
      templateId: "tpl-hr",
      title: "实验小题",
      questionType: "small",
      totalScore: 6
    });
    expect(stats.sampleCount).toBe(3); // v1Pending + confirmedHighRisk + manualOverride
    expect(stats.failedCount).toBe(1);
    expect(stats.supersededCount).toBe(0);
    // Only v1Pending is still pending -> highRiskCount MUST be 1 (confirmed & manual override leave high-risk count)
    expect(stats.highRiskCount).toBe(1);
    expect(stats.manualScoreOverrideCount).toBe(1);
    expect(stats.fullScoreCount).toBe(1); // manualOverride has effective score 6/6
    expect(stats.meanScore).toBe(2); // (0 + 0 + 6) / 3 = 2
  });
});
