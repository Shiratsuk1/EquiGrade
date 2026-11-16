import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { GradingResult, Rubric } from "../shared/types.js";
import { countCurrentGradingResults, matchesStoredRecordId, migrateHistoryDatabase, normalizeLegacyReviewState, normalizeUploadedFileName, shouldDeleteAnswerAsset } from "./historyStore.js";

const smallRubric: Rubric = {
  title: "小题测试模板",
  recognizedQuestionText: "小题题目",
  version: 1,
  status: "saved",
  questionType: "small",
  totalScore: 2,
  subquestions: [{
    id: "Q1",
    title: "第一问",
    maxScore: 2,
    finalAnswerPolicy: "full_credit",
    finalAnswers: [{ expression: "x=2" }],
    scorePoints: [],
    deductions: []
  }],
  warnings: []
};

describe("normalizeUploadedFileName", () => {
  it("repairs UTF-8 filenames decoded as Latin-1", () => {
    const mojibake = Buffer.from("学生答卷.png", "utf8").toString("latin1");
    expect(normalizeUploadedFileName(mojibake)).toBe("学生答卷.png");
  });

  it("preserves filenames that are already valid Unicode", () => {
    expect(normalizeUploadedFileName("学生答卷.png")).toBe("学生答卷.png");
  });

  it("does not corrupt genuine non-UTF-8 Latin-1 names", () => {
    expect(normalizeUploadedFileName("résumé.png")).toBe("résumé.png");
  });
});

describe("countCurrentGradingResults", () => {
  it("counts a regrade chain as one current answer", () => {
    expect(countCurrentGradingResults([
      { id: "result-v2", previousResultId: "result-v1" },
      { id: "result-v1" }
    ])).toBe(1);
  });

  it("keeps unrelated answers separate", () => {
    expect(countCurrentGradingResults([{ id: "answer-a" }, { id: "answer-b" }])).toBe(2);
  });
});

describe("history deletion safety", () => {
  const record: { id: string; result: { id: string } } = {
    id: "record-id",
    result: { id: "result-id" }
  };

  it("matches both the storage record id and the result id", () => {
    expect(matchesStoredRecordId(record, new Set(["record-id"]))).toBe(true);
    expect(matchesStoredRecordId(record, new Set(["result-id"]))).toBe(true);
    expect(matchesStoredRecordId(record, new Set(["other"]))).toBe(false);
  });

  it("only removes an answer image after its last record reference is gone", () => {
    expect(shouldDeleteAnswerAsset("answer-shared.png", [{ answerImage: { diskName: "answer-shared.png" } as { diskName: string } }])).toBe(false);
    expect(shouldDeleteAnswerAsset("answer-shared.png", [{ answerImage: { diskName: "answer-other.png" } as { diskName: string } }])).toBe(true);
  });
});

describe("legacy review-state compatibility", () => {
  it("removes only stale review flags attached to clear model decisions", () => {
    const result = {
      id: "legacy-result",
      studentId: "网页答卷 zhixue:c05700c5",
      fileName: "answer.png",
      score: 12,
      maxScore: 20,
      status: "needs_review",
      reviewReasons: ["右端长度符号下标较潦草。"],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [{
        id: "11-1",
        title: "第一问",
        score: 8,
        maxScore: 8,
        finalAnswerStatus: "correct",
        processAuditSummary: { totalPoints: 1, satisfied: 1, notSatisfied: 0, uncertain: 0, reviewRequired: 1 },
        decisions: [{
          subquestionId: "11-1",
          pointId: "11-1-c",
          status: "satisfied",
          evidenceLineIds: ["L1"],
          evidenceQuote: "p0L1S/T=pL3S/T",
          reason: "状态方程正确",
          confidence: 0.95,
          requiresReview: true,
          reviewReason: "右端长度符号下标较潦草。",
          awardedScore: 2,
          maxScore: 2
        }],
        deductions: []
      }],
      metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1 },
      modelName: "teacher",
      rubricVersion: 1,
      teacherCommentary: {
        overallComment: "批改完成",
        strengths: [],
        lostPoints: [],
        auditConcerns: [],
        reviewItems: ["右端长度符号下标较潦草。"],
        basedOnDecisionIds: ["11-1:11-1-c"],
        status: "completed",
        version: "teacher-commentary-v3"
      }
    } satisfies GradingResult;

    const normalized = normalizeLegacyReviewState(result);

    expect(normalized.status).toBe("completed");
    expect(normalized.reviewReasons).toEqual([]);
    expect(normalized.subquestions[0].decisions[0].requiresReview).toBe(false);
    expect(normalized.subquestions[0].decisions[0].reviewReason).toBeUndefined();
    expect(normalized.subquestions[0].processAuditSummary?.reviewRequired).toBe(0);
    expect(normalized.teacherCommentary?.reviewItems).toEqual([]);
  });

  it("preserves unreadable and independent integrity review reasons", () => {
    const result = {
      id: "real-review",
      studentId: "S",
      fileName: "answer.png",
      score: 0,
      maxScore: 2,
      status: "needs_review",
      reviewReasons: ["卷面仍无法辨认", "过程审验模型调用失败"],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [{
        id: "Q1", title: "第一问", score: 0, maxScore: 2, finalAnswerStatus: "missing",
        decisions: [{
          subquestionId: "Q1", pointId: "P1", status: "unreadable", evidenceLineIds: [], evidenceQuote: "",
          reason: "卷面仍无法辨认", confidence: 0.5, requiresReview: true, reviewReason: "卷面仍无法辨认", awardedScore: 0, maxScore: 2
        }],
        deductions: []
      }],
      metrics: { ruleCoverage: 1, evidenceTraceability: 0, autoDecisionRate: 0, ambiguityRate: 1, durationMs: 1 },
      modelName: "teacher",
      rubricVersion: 1
    } satisfies GradingResult;

    const normalized = normalizeLegacyReviewState(result);

    expect(normalized).toBe(result);
    expect(normalized.status).toBe("needs_review");
    expect(normalized.reviewReasons).toEqual(["卷面仍无法辨认", "过程审验模型调用失败"]);
    expect(normalized.subquestions[0].decisions[0].requiresReview).toBe(true);
  });

  it("keeps a shared reason when another unreadable point still requires review", () => {
    const sharedReason = "关键下标无法辨认";
    const result = {
      id: "shared-reason",
      studentId: "S",
      fileName: "answer.png",
      score: 1,
      maxScore: 2,
      status: "needs_review",
      reviewReasons: [sharedReason],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [{
        id: "Q1", title: "第一问", score: 1, maxScore: 2, finalAnswerStatus: "incorrect",
        decisions: [
          { subquestionId: "Q1", pointId: "P1", status: "satisfied", evidenceLineIds: [], evidenceQuote: "x=1", reason: "正确", confidence: 0.9, requiresReview: true, reviewReason: sharedReason, awardedScore: 1, maxScore: 1 },
          { subquestionId: "Q1", pointId: "P2", status: "unreadable", evidenceLineIds: [], evidenceQuote: "x=?", reason: sharedReason, confidence: 0.5, requiresReview: true, reviewReason: sharedReason, awardedScore: 0, maxScore: 1 }
        ],
        deductions: []
      }],
      metrics: { ruleCoverage: 1, evidenceTraceability: 0.5, autoDecisionRate: 0.5, ambiguityRate: 1, durationMs: 1 },
      modelName: "teacher",
      rubricVersion: 1
    } satisfies GradingResult;

    const normalized = normalizeLegacyReviewState(result);

    expect(normalized.status).toBe("needs_review");
    expect(normalized.reviewReasons).toEqual([sharedReason]);
    expect(normalized.subquestions[0].decisions.map((decision) => decision.requiresReview)).toEqual([false, true]);
  });
});

describe("question type history migration", () => {
  it("backfills large for both template rubrics and record snapshots", () => {
    const legacyRubric = { ...smallRubric };
    delete (legacyRubric as Partial<Rubric>).questionType;
    const legacySnapshot = { ...smallRubric, questionType: undefined };
    const legacy = {
      templates: [{
        id: "legacy-template",
        rubric: legacyRubric,
        records: [{ rubricSnapshot: legacySnapshot }]
      }]
    };

    const migrated = migrateHistoryDatabase(legacy as unknown as Parameters<typeof migrateHistoryDatabase>[0]);

    expect(migrated.templates[0]?.rubric.questionType).toBe("large");
    expect(migrated.templates[0]?.records[0]?.rubricSnapshot?.questionType).toBe("large");
  });
});

describe("aggregated history record queries", () => {
  // historyStore 在模块加载时读取 APP_DATA_DIR，因此每次用例都用新临时目录重新加载模块。
  let tempDirectory: string;

  async function loadStore() {
    const { vi } = await import("vitest");
    vi.resetModules();
    return await import("./historyStore.js");
  }

  async function saveSampleRecord(store: typeof import("./historyStore.js"), overrides: { resultId?: string; rubric?: Rubric; resultPatch?: Partial<GradingResult> }) {
    const now = new Date().toISOString();
    const rubric: Rubric = overrides.rubric ?? {
      title: "测试模板",
      recognizedQuestionText: "题目",
      version: 1,
      status: "saved",
      questionType: "large",
      totalScore: 2,
      subquestions: [{
        id: "Q1", title: "第一问", maxScore: 2, finalAnswerPolicy: "full_credit",
        finalAnswers: [], scorePoints: [], deductions: []
      }],
      warnings: []
    };
    const summary = await store.saveTemplate({
      questionText: "题目文字",
      referenceText: "参考答案",
      rubric,
      questionImages: [],
      referenceImages: [],
      operationId: crypto.randomUUID()
    });
    const result: GradingResult = {
      id: overrides.resultId ?? crypto.randomUUID(),
      studentId: "学生 A",
      fileName: "answer.png",
      score: 1,
      maxScore: 2,
      status: "completed",
      reviewReasons: [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [],
      metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1 },
      modelName: "teacher",
      rubricVersion: 1,
      ...overrides.resultPatch
    };
    const image = {
      buffer: Buffer.from("fake-png"),
      originalname: "answer.png",
      mimetype: "image/png"
    } as Express.Multer.File;
    await store.saveGradingRecord({
      templateId: summary.id,
      answerImage: image,
      result,
      rubricSnapshot: rubric,
      operationId: crypto.randomUUID()
    });
    return { summary, result, rubric, image, createdAt: now };
  }

  async function withTempStore(operation: (store: typeof import("./historyStore.js")) => Promise<void>) {
    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "hz-history-"));
    process.env.APP_DATA_DIR = tempDirectory;
    try {
      const store = await loadStore();
      await operation(store);
    } finally {
      delete process.env.APP_DATA_DIR;
      await rm(tempDirectory, { recursive: true, force: true });
    }
  }

  it("lists records from every template newest-first with rubric fallback", async () => {
    await withTempStore(async (store) => {
      const first = await saveSampleRecord(store, { resultId: "result-first" });
      // 第二个模板保存后其记录应排在更前面。
      const second = await saveSampleRecord(store, { resultId: "result-second" });
      const rows = await store.listGradingRecords(100);
      expect(rows).toHaveLength(2);
      expect(rows[0].record.result.id).toBe(second.result.id);
      expect(rows[1].record.result.id).toBe(first.result.id);
      expect(rows[0].templateTitle).toBe("测试模板");
      expect(rows[0].rubric.title).toBe("测试模板");
      expect(rows[0].record.modelCallCount).toBe(0);
    });
  });

  it("returns small question type in summaries and details", async () => {
    await withTempStore(async (store) => {
      const saved = await saveSampleRecord(store, { rubric: smallRubric });
      const detail = await store.getTemplate(saved.summary.id);
      const rows = await store.listGradingRecords(10);

      expect(saved.summary.questionType).toBe("small");
      expect(detail?.questionType).toBe("small");
      expect(detail?.rubric.questionType).toBe("small");
      expect(rows[0]?.rubric.questionType).toBe("small");
    });
  });

  it("persists the complete OCR audit and keeps it across a regrade record", async () => {
    await withTempStore(async (store) => {
      const originalAudit = {
        provider: "paddleocr" as const,
        model: "PaddleOCR-VL-1.6",
        jobId: "ocr-original",
        rawJsonl: "{\"original\":true}\n",
        markdownText: "原始识别",
        durationMs: 10
      };
      const saved = await saveSampleRecord(store, {
        rubric: smallRubric,
        resultPatch: {
          gradingPipeline: "small_question_ocr",
          ocrAudit: originalAudit
        }
      });
      const regradedAudit = { ...originalAudit, jobId: "ocr-regraded", rawJsonl: "{\"regraded\":true}\n", markdownText: "重新识别" };
      const regradedResult: GradingResult = {
        ...saved.result,
        id: "result-regraded",
        previousResultId: saved.result.id,
        regradedAt: new Date().toISOString(),
        regradeReason: "重新核对",
        gradingPipeline: "small_question_ocr",
        ocrAudit: regradedAudit
      };

      await store.saveRegradedRecord({
        templateId: saved.summary.id,
        sourceResultId: saved.result.id,
        result: regradedResult,
        operationId: crypto.randomUUID()
      });

      const detail = await store.getTemplate(saved.summary.id);
      expect(detail?.records).toHaveLength(2);
      expect(detail?.records[0]?.result.ocrAudit?.rawJsonl).toBe(regradedAudit.rawJsonl);
      expect(detail?.records[1]?.result.ocrAudit?.rawJsonl).toBe(originalAudit.rawJsonl);
      expect(detail?.records[0]?.result.previousResultId).toBe(saved.result.id);
    });
  });

  it("links repeated grading of the same student image and rubric version", async () => {
    await withTempStore(async (store) => {
      const first = await saveSampleRecord(store, { resultId: "result-original" });
      const secondResult: GradingResult = {
        ...first.result,
        id: "result-duplicate",
        score: 0
      };
      await store.saveGradingRecord({
        templateId: first.summary.id,
        answerImage: first.image,
        result: secondResult,
        rubricSnapshot: first.rubric,
        operationId: crypto.randomUUID()
      });

      const rows = await store.listGradingRecords(10);
      expect(rows.map((row) => row.record.result.id)).toEqual(["result-duplicate", "result-original"]);
      expect(rows[0]?.record.result.duplicateOfResultId).toBe("result-original");
    });
  });

  it("rejects changing a saved template question type", async () => {
    await withTempStore(async (store) => {
      const saved = await saveSampleRecord(store, {});

      await expect(store.updateTemplateRubric({
        templateId: saved.summary.id,
        rubric: { ...smallRubric, status: "draft" },
        operationId: crypto.randomUUID()
      })).rejects.toThrow("题型保存后不可修改，请新建评分标准");
    });
  });

  it("finds a record by storage id or result id", async () => {
    await withTempStore(async (store) => {
      const saved = await saveSampleRecord(store, { resultId: "result-target" });
      const rows = await store.listGradingRecords(100);
      const recordId = rows[0].record.id;

      const byResultId = await store.findGradingRecord("result-target");
      expect(byResultId?.record.id).toBe(recordId);
      expect(byResultId?.templateId).toBe(saved.summary.id);

      const byRecordId = await store.findGradingRecord(recordId);
      expect(byRecordId?.record.result.id).toBe("result-target");

      expect(await store.findGradingRecord("missing-id")).toBeNull();
    });
  });

  it("respects the limit and sorts by createdAt", async () => {
    await withTempStore(async (store) => {
      await saveSampleRecord(store, { resultId: "result-a" });
      await saveSampleRecord(store, { resultId: "result-b" });
      await saveSampleRecord(store, { resultId: "result-c" });
      const rows = await store.listGradingRecords(2);
      expect(rows).toHaveLength(2);
      expect(rows[0].record.result.id).toBe("result-c");
      expect(rows[1].record.result.id).toBe("result-b");
    });
  });

  it("returns all records when limit is 0 or unassigned", async () => {
    await withTempStore(async (store) => {
      await saveSampleRecord(store, { resultId: "result-1" });
      await saveSampleRecord(store, { resultId: "result-2" });
      await saveSampleRecord(store, { resultId: "result-3" });
      const allRows = await store.listGradingRecords(0);
      expect(allRows).toHaveLength(3);
      const defaultRows = await store.listGradingRecords();
      expect(defaultRows).toHaveLength(3);
    });
  });

  it("keeps siteSubmission and local humanReview strictly separated and preserves AI score", async () => {
    await withTempStore(async (store) => {
      const saved = await saveSampleRecord(store, { resultId: "result-review-split" });
      const initialRow = await store.findGradingRecord("result-review-split");
      expect(initialRow?.record.siteSubmission?.status).toBe("not_submitted");
      expect(initialRow?.record.humanReview?.status).toBe("unreviewed");

      const submittedRow = await store.updateHistoryRecordSiteSubmission({
        recordId: saved.result.id,
        submission: {
          status: "submitted_verified",
          adapterId: "zhixue-grading",
          submittedScore: saved.result.score,
          submittedMaxScore: saved.result.maxScore,
          markedExcellent: true,
          pageKey: "zhixue:test-page"
        }
      });
      expect(submittedRow?.record.siteSubmission?.status).toBe("submitted_verified");
      expect(submittedRow?.record.siteSubmission?.submittedScore).toBe(saved.result.score);

      const reviewedRow = await store.updateHistoryRecordHumanReview({
        recordId: saved.result.id,
        review: {
          status: "suggested_change",
          suggestedScore: 1.5,
          flaggedSubquestionIds: ["Q1"],
          reviewNote: "人工复核建议补回过程分"
        }
      });
      expect(reviewedRow?.record.result.score).toBe(saved.result.score);
      expect(reviewedRow?.record.siteSubmission?.submittedScore).toBe(saved.result.score);
      expect(reviewedRow?.record.humanReview?.status).toBe("suggested_change");
      expect(reviewedRow?.record.humanReview?.suggestedScore).toBe(1.5);
      expect(reviewedRow?.record.humanReview?.manualSiteEditConfirmedAt).toBeUndefined();

      const confirmedRow = await store.updateHistoryRecordHumanReview({
        recordId: saved.result.id,
        review: {
          status: "suggested_change",
          suggestedScore: 1.5,
          flaggedSubquestionIds: ["Q1"],
          reviewNote: "已在智学网原生页手动改分",
          confirmManualSiteEdit: true
        }
      });
      expect(confirmedRow?.record.humanReview?.status).toBe("manual_site_edit_confirmed");
      expect(confirmedRow?.record.humanReview?.manualSiteEditConfirmedAt).toBeTruthy();
      expect(confirmedRow?.record.siteSubmission?.submittedScore).toBe(saved.result.score);
    });
  });
});
