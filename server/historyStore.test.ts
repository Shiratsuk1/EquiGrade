import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

      const summarySnapshot = await store.getHistoryRecordsSnapshot(10, true);
      expect(summarySnapshot.records[0]?.record.result.duplicateOfResultId).toBe("result-original");
      expect(summarySnapshot.records[0]?.templateBuiltIn).toBe(false);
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

  it("shards per-template records into history-records/<templateId>.json and writes only the touched shard", async () => {
    await withTempStore(async (store) => {
      const heavyOcr = {
        provider: "paddleocr" as const,
        model: "PaddleOCR-VL-1.6",
        jobId: "heavy-job",
        rawJsonl: "x".repeat(32_000),
        markdownText: "m".repeat(16_000),
        durationMs: 12
      };
      const templateA = await saveSampleRecord(store, {
        resultId: "result-a1",
        resultPatch: { ocrAudit: heavyOcr }
      });
      const templateB = await saveSampleRecord(store, {
        resultId: "result-b1",
        resultPatch: { ocrAudit: heavyOcr }
      });

      const indexPath = path.join(tempDirectory, "history.json");
      const shardAPath = path.join(tempDirectory, "history-records", `${templateA.summary.id}.json`);
      const shardBPath = path.join(tempDirectory, "history-records", `${templateB.summary.id}.json`);

      expect(existsSync(shardAPath)).toBe(true);
      expect(existsSync(shardBPath)).toBe(true);

      const indexRaw = await readFile(indexPath, "utf8");
      const indexJson = JSON.parse(indexRaw) as {
        templates: Array<{ id: string; records: unknown[]; recordsShardFile?: string }>;
      };
      expect(Buffer.byteLength(indexRaw, "utf8")).toBeLessThan(8_000);
      for (const tpl of indexJson.templates) {
        expect(tpl.records).toEqual([]);
        expect(tpl.recordsShardFile).toBe(`history-records/${tpl.id}.json`);
      }

      const shardBBefore = await stat(shardBPath, { bigint: true });
      await new Promise<void>((resolve) => setTimeout(resolve, 25));

      // 对模板 A 新增记录、更新站点提交状态与人工复核时，严禁触碰未变更的模板 B 分片文件。
      await store.saveGradingRecord({
        templateId: templateA.summary.id,
        answerImage: {
          buffer: Buffer.from("fake-png-a2"),
          originalname: "answer-a2.png",
          mimetype: "image/png"
        } as Express.Multer.File,
        result: {
          ...templateA.result,
          id: "result-a2",
          studentId: "学生 A2",
          score: 2
        },
        rubricSnapshot: templateA.rubric,
        operationId: crypto.randomUUID()
      });
      await store.updateHistoryRecordSiteSubmission({
        recordId: "result-a2",
        submission: { status: "submitted_verified", submittedScore: 2, submittedMaxScore: 2 }
      });
      await store.updateHistoryRecordHumanReview({
        recordId: "result-a2",
        review: { status: "confirmed_ai", reviewNote: "核对无误" }
      });

      const shardBAfter = await stat(shardBPath, { bigint: true });
      expect(shardBAfter.ino).toBe(shardBBefore.ino);
      expect(shardBAfter.mtimeNs).toBe(shardBBefore.mtimeNs);
      expect(shardBAfter.size).toBe(shardBBefore.size);

      const detailA = await store.getTemplate(templateA.summary.id);
      const detailB = await store.getTemplate(templateB.summary.id);
      expect(detailA?.records.map((r) => r.result.id)).toEqual(["result-a2", "result-a1"]);
      expect(detailB?.records.map((r) => r.result.id)).toEqual(["result-b1"]);
    });
  });

  it("reads legacy monolithic inline history.json seamlessly and migrates shards on write", async () => {
    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "hz-history-legacy-"));
    process.env.APP_DATA_DIR = tempDirectory;
    try {
      const legacyRubric = { ...smallRubric };
      delete (legacyRubric as Partial<Rubric>).questionType;
      const now = new Date().toISOString();
      const makeLegacyTemplate = (id: string, resultId: string, createdAt: string) => ({
        id,
        title: `旧模板-${id}`,
        totalScore: 2,
        builtIn: false,
        createdAt: now,
        updatedAt: now,
        questionText: "旧版题目",
        referenceText: "旧版答案",
        rubric: legacyRubric,
        questionImages: [],
        referenceImages: [],
        records: [{
          id: `rec-${resultId}`,
          createdAt,
          answerImage: {
            id: `asset-${resultId}`,
            fileName: "answer.png",
            mimeType: "image/png",
            diskName: "answer-legacy.png",
            url: `/api/history-assets/${id}/answer-legacy.png`
          },
          result: {
            id: resultId,
            studentId: `S-${resultId}`,
            fileName: "answer.png",
            score: 1,
            maxScore: 2,
            status: "completed",
            reviewReasons: [],
            evidence: { lines: [], finalAnswers: [], ambiguities: [] },
            subquestions: [],
            metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1 },
            modelName: "legacy-model",
            rubricVersion: 1
          },
          rubricSnapshot: legacyRubric,
          siteSubmission: { status: "not_submitted" },
          humanReview: { status: "unreviewed" }
        }]
      });

      const indexPath = path.join(tempDirectory, "history.json");
      await writeFile(indexPath, JSON.stringify({
        templates: [
          makeLegacyTemplate("legacy-tpl-1", "legacy-res-1", "2026-01-01T10:00:00.000Z"),
          makeLegacyTemplate("legacy-tpl-2", "legacy-res-2", "2026-01-01T11:00:00.000Z")
        ]
      }, null, 2), "utf8");

      const store = await loadStore();

      // 纯读取阶段：无需提前迁移即可无缝读取旧内联记录并补齐 questionType。
      const initialRows = await store.listGradingRecords(10);
      expect(initialRows.map((row) => row.record.result.id)).toEqual(["legacy-res-2", "legacy-res-1"]);
      expect(initialRows[0]?.rubric.questionType).toBe("large");

      // 触发写操作后：自动将内联记录拆入各自 history-records/<id>.json 分片，并将顶层 history.json 瘦身。
      await store.updateHistoryRecordHumanReview({
        recordId: "legacy-res-1",
        review: { status: "confirmed_ai", reviewNote: "旧数据迁移复核" }
      });

      const migratedIndex = JSON.parse(await readFile(indexPath, "utf8")) as {
        templates: Array<{ id: string; records: unknown[]; recordsShardFile?: string }>;
      };
      expect(migratedIndex.templates.map((t) => ({ id: t.id, len: t.records.length, shard: t.recordsShardFile }))).toEqual([
        { id: "legacy-tpl-1", len: 0, shard: "history-records/legacy-tpl-1.json" },
        { id: "legacy-tpl-2", len: 0, shard: "history-records/legacy-tpl-2.json" }
      ]);
      expect(existsSync(path.join(tempDirectory, "history-records", "legacy-tpl-1.json"))).toBe(true);
      expect(existsSync(path.join(tempDirectory, "history-records", "legacy-tpl-2.json"))).toBe(true);

      const updated = await store.findGradingRecord("legacy-res-1");
      expect(updated?.record.humanReview?.reviewNote).toBe("旧数据迁移复核");
      expect((await store.findGradingRecord("legacy-res-2"))?.record.result.score).toBe(1);
    } finally {
      delete process.env.APP_DATA_DIR;
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("detects external shard edits in getHistoryRevision and cleans up shard files on deleteTemplates", async () => {
    await withTempStore(async (store) => {
      const tplA = await saveSampleRecord(store, { resultId: "shard-edit-a" });
      const tplB = await saveSampleRecord(store, { resultId: "shard-edit-b" });

      const snapBefore = await store.getHistoryRecordsSnapshot(10, false, "shard-edit-a");
      const revBefore = await store.getHistoryRevision();
      expect(snapBefore.revision).toBe(revBefore);
      expect(snapBefore.records[0]?.record.result.score).toBe(1);

      const shardAPath = path.join(tempDirectory, "history-records", `${tplA.summary.id}.json`);
      const shardBPath = path.join(tempDirectory, "history-records", `${tplB.summary.id}.json`);
      const shardDisk = JSON.parse(await readFile(shardAPath, "utf8")) as {
        version: number;
        templateId: string;
        records: Array<{ result: { score: number } }>;
      };
      shardDisk.records[0].result.score = 2;
      await writeFile(shardAPath, JSON.stringify(shardDisk, null, 2), "utf8");

      const revAfter = await store.getHistoryRevision();
      expect(revAfter).not.toBe(revBefore);
      const snapAfter = await store.getHistoryRecordsSnapshot(10, false, "shard-edit-a");
      expect(snapAfter.revision).toBe(revAfter);
      expect(snapAfter.records[0]?.record.result.score).toBe(2);

      const deletion = await store.deleteTemplates([tplA.summary.id]);
      expect(deletion).toEqual({ deletedTemplates: 1, deletedRecords: 1 });
      expect(existsSync(shardAPath)).toBe(false);
      expect(existsSync(shardBPath)).toBe(true);
    });
  });

  it("enforces figures_only image isolation, text fallback for legacy templates, and in-place upgrade via updateTemplateMaterials", async () => {
    await withTempStore(async (store) => {
      const makeUpload = (name: string, content: string) => ({
        buffer: Buffer.from(content),
        originalname: name,
        mimetype: "image/png"
      }) as Express.Multer.File;

      // 1. New figures_only template preserves pure question figures and always returns referenceImages: []
      const cleanRubric: Rubric = {
        ...smallRubric,
        title: "12.纯粹物理题图模板",
        recognizedQuestionText: "识别后题干文本",
        recognizedReferenceText: "识别后参考答案文本"
      };
      const cleanSummary = await store.saveTemplate({
        questionText: "识别后题干文本",
        referenceText: "识别后参考答案文本",
        rubric: cleanRubric,
        questionImages: [makeUpload("pure-figure.webp", "pure-figure-bytes")],
        referenceImages: [],
        imageStorageKind: "figures_only",
        operationId: crypto.randomUUID()
      });
      const cleanCtx = await store.getTemplateGradingContext(cleanSummary.id);
      expect(cleanCtx?.questionText).toBe("识别后题干文本");
      expect(cleanCtx?.referenceText).toBe("识别后参考答案文本");
      expect(cleanCtx?.questionImages.map((i) => i.fileName)).toEqual(["pure-figure.webp"]);
      expect(cleanCtx?.referenceImages).toEqual([]);

      // 2. Legacy full-page template with placeholder questionText stops sending full screenshots & falls back to recognized texts
      const legacySummary = await store.saveTemplate({
        questionText: "见图片",
        referenceText: "略",
        rubric: {
          ...smallRubric,
          title: "13.旧版截图档案",
          recognizedQuestionText: "旧版识别题干：$x=2$",
          recognizedReferenceText: "旧版识别标准答案：$x=2$"
        },
        questionImages: [makeUpload("legacy-stem-page.png", "legacy-stem-bytes")],
        referenceImages: [makeUpload("legacy-ref-page.png", "legacy-ref-bytes")],
        imageStorageKind: "legacy_full_pages",
        operationId: crypto.randomUUID()
      });
      await store.saveGradingRecord({
        templateId: legacySummary.id,
        answerImage: makeUpload("student.png", "student-bytes"),
        result: {
          id: "legacy-rec-1",
          studentId: "S1",
          fileName: "student.png",
          score: 2,
          maxScore: 2,
          status: "completed",
          reviewReasons: [],
          evidence: { lines: [], finalAnswers: [], ambiguities: [] },
          subquestions: [],
          metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1 },
          modelName: "teacher",
          rubricVersion: 1
        },
        rubricSnapshot: legacySummary ? cleanRubric : cleanRubric,
        operationId: crypto.randomUUID()
      });

      const legacyCtx = await store.getTemplateGradingContext(legacySummary.id);
      expect(legacyCtx?.questionText).toBe("旧版识别题干：$x=2$");
      expect(legacyCtx?.referenceText).toBe("旧版识别标准答案：$x=2$");
      expect(legacyCtx?.questionImages).toEqual([]);
      expect(legacyCtx?.referenceImages).toEqual([]);

      const legacyRegradeCtx = await store.getRegradeContext(legacySummary.id, "legacy-rec-1");
      expect(legacyRegradeCtx?.questionText).toBe("旧版识别题干：$x=2$");
      expect(legacyRegradeCtx?.referenceText).toBe("旧版识别标准答案：$x=2$");
      expect(legacyRegradeCtx?.questionImages).toEqual([]);
      expect(legacyRegradeCtx?.referenceImages).toEqual([]);

      // 3. Upgrade legacy template in place -> deletes legacy disk files and switches to figures_only
      const legacyDetail = (await store.getTemplate(legacySummary.id))!;
      const legacyStemPath = store.resolveAssetPath(legacySummary.id, legacyDetail.questionImages[0]!.url.split("/").pop()!)!;
      const legacyRefPath = store.resolveAssetPath(legacySummary.id, legacyDetail.referenceImages[0]!.url.split("/").pop()!)!;
      expect(existsSync(legacyStemPath)).toBe(true);
      expect(existsSync(legacyRefPath)).toBe(true);

      const upgraded = await store.updateTemplateMaterials({
        templateId: legacySummary.id,
        questionText: "整理后的统一题干",
        referenceText: "整理后的统一答案",
        keepFigureIds: [],
        newFigureImages: [makeUpload("cropped-figure.webp", "cropped-bytes")],
        operationId: crypto.randomUUID()
      });
      expect(upgraded.imageStorageKind).toBe("figures_only");
      expect(upgraded.questionText).toBe("整理后的统一题干");
      expect(upgraded.referenceText).toBe("整理后的统一答案");
      expect(upgraded.questionImages.map((i) => i.fileName)).toEqual(["cropped-figure.webp"]);
      expect(upgraded.referenceImages).toEqual([]);
      expect(existsSync(legacyStemPath)).toBe(false);
      expect(existsSync(legacyRefPath)).toBe(false);

      const upgradedCtx = await store.getTemplateGradingContext(legacySummary.id);
      expect(upgradedCtx?.questionImages.map((i) => i.fileName)).toEqual(["cropped-figure.webp"]);
      expect(upgradedCtx?.referenceImages).toEqual([]);
    });
  });

  it("forbids degraded shard writes so corrupted shards are never overwritten with empty records and bounds shardCaches LRU", async () => {
    await withTempStore(async (store) => {
      const saved = await saveSampleRecord(store, { resultId: "protect-res-1" });
      const shardPath = path.join(tempDirectory, "history-records", `${saved.summary.id}.json`);
      const corruptedBody = "{corrupted-json-must-not-be-wiped";
      await writeFile(shardPath, corruptedBody, "utf8");

      // Read-only queries isolate and degrade safely.
      const degradedDetail = await store.getTemplate(saved.summary.id);
      expect(degradedDetail?.records).toEqual([]);

      // Write paths MUST abort strictly and keep the corrupted file intact on disk (never overwrite with records: []).
      await expect(store.saveGradingRecord({
        templateId: saved.summary.id,
        answerImage: saved.image,
        result: { ...saved.result, id: "protect-res-2" },
        rubricSnapshot: saved.rubric,
        operationId: crypto.randomUUID()
      })).rejects.toThrow("已中止写入以防覆盖历史数据");
      expect(await readFile(shardPath, "utf8")).toBe(corruptedBody);

      await expect(store.updateHistoryRecordHumanReview({
        recordId: "protect-res-1",
        review: { status: "confirmed_ai" }
      })).rejects.toThrow("已中止写入以防覆盖历史数据");
      expect(await readFile(shardPath, "utf8")).toBe(corruptedBody);

      // Verify shardCaches LRU cap (<= 16) across 20 distinct templates.
      for (let i = 0; i < 20; i += 1) {
        const created = await saveSampleRecord(store, { resultId: `lru-res-${i}` });
        await store.getTemplate(created.summary.id);
      }
      expect(store.getShardCacheSizeForTests()).toBeLessThanOrEqual(16);
    });
  });

  it("isolates corrupted shard blast radius so healthy templates stay writable, and supports quarantine + backup recovery", async () => {
    await withTempStore(async (store) => {
      const tplBad = await saveSampleRecord(store, { resultId: "bad-tpl-res-1" });
      const tplHealthy = await saveSampleRecord(store, { resultId: "healthy-tpl-res-1" });
      const badShardPath = path.join(tempDirectory, "history-records", `${tplBad.summary.id}.json`);
      const corruptedBody = "{truncated-during-power-loss";
      await writeFile(badShardPath, corruptedBody, "utf8");

      // Healthy template mutations MUST NOT be blocked by unrelated corrupted shard.
      const reviewed = await store.updateHistoryRecordHumanReview({
        recordId: "healthy-tpl-res-1",
        review: { status: "confirmed_ai", reviewNote: "健康模板不受坏分片影响" }
      });
      expect(reviewed?.record.humanReview?.status).toBe("confirmed_ai");

      const submitted = await store.updateHistoryRecordSiteSubmission({
        recordId: "healthy-tpl-res-1",
        submission: { status: "submitted_verified", submittedScore: 1, submittedMaxScore: 2 }
      });
      expect(submitted?.record.siteSubmission?.status).toBe("submitted_verified");

      // Health report accurately identifies the damaged shard and its valid backup.
      const health = await store.inspectHistoryStorageHealth();
      expect(health.indexHealthy).toBe(true);
      expect(health.degradedShards).toHaveLength(1);
      expect(health.degradedShards[0]).toMatchObject({
        templateId: tplBad.summary.id,
        hasValidBackup: true,
        backupRecordCount: 1
      });

      // Quarantine corrupted shard (preserving forensic evidence) and recover from backup.
      const recovery = await store.quarantineAndRecoverCorruptedShard(tplBad.summary.id);
      expect(recovery.status).toBe("recovered_from_backup");
      expect(recovery.restoredRecordCount).toBe(1);
      expect(recovery.quarantinedPath).toBeTruthy();
      expect(await readFile(recovery.quarantinedPath!, "utf8")).toBe(corruptedBody);

      // Recovered template is immediately readable and writable again.
      const recoveredDetail = await store.getTemplate(tplBad.summary.id);
      expect(recoveredDetail?.records.map((r) => r.result.id)).toEqual(["bad-tpl-res-1"]);
      const afterHealth = await store.inspectHistoryStorageHealth();
      expect(afterHealth.degradedShards).toEqual([]);
    });
  });

  it("auto-recovers corrupted top-level history.json index from backup while quarantining damaged file", async () => {
    await withTempStore(async (store) => {
      const saved = await saveSampleRecord(store, { resultId: "index-recover-res-1" });
      const indexPath = path.join(tempDirectory, "history.json");
      await writeFile(indexPath, "{corrupted-index-json", "utf8");

      const templates = await store.listTemplates();
      expect(templates.some((t) => t.id === saved.summary.id)).toBe(true);
      const found = await store.findGradingRecord("index-recover-res-1");
      expect(found?.templateId).toBe(saved.summary.id);
    });
  });

  it("handles high-concurrency multi-template grading writes and reviews without losing records or leaving .tmp files", async () => {
    await withTempStore(async (store) => {
      const tplA = await saveSampleRecord(store, { resultId: "conc-a-0" });
      const tplB = await saveSampleRecord(store, { resultId: "conc-b-0" });

      const ops: Array<Promise<unknown>> = [];
      for (let i = 1; i <= 15; i += 1) {
        const target = i % 2 === 0 ? tplA : tplB;
        const resultId = `conc-${i % 2 === 0 ? "a" : "b"}-${i}`;
        ops.push(store.saveGradingRecord({
          templateId: target.summary.id,
          answerImage: {
            buffer: Buffer.from(`png-bytes-${i}`),
            originalname: `ans-${i}.png`,
            mimetype: "image/png"
          } as Express.Multer.File,
          result: { ...target.result, id: resultId, studentId: `S-${i}` },
          rubricSnapshot: target.rubric,
          operationId: crypto.randomUUID()
        }));
      }
      ops.push(store.updateHistoryRecordHumanReview({
        recordId: "conc-a-0",
        review: { status: "confirmed_ai", reviewNote: "并发复核" }
      }));
      ops.push(store.updateHistoryRecordSiteSubmission({
        recordId: "conc-b-0",
        submission: { status: "submitted_verified", submittedScore: 1, submittedMaxScore: 2 }
      }));

      await Promise.all(ops);

      const detailA = await store.getTemplate(tplA.summary.id);
      const detailB = await store.getTemplate(tplB.summary.id);
      expect(detailA?.records).toHaveLength(8); // 1 initial + 7 even (2,4,6,8,10,12,14)
      expect(detailB?.records).toHaveLength(9); // 1 initial + 8 odd (1,3,5,7,9,11,13,15)

      const templates = await store.listTemplates();
      expect(templates.find((t) => t.id === tplA.summary.id)?.gradingCount).toBe(8);
      expect(templates.find((t) => t.id === tplB.summary.id)?.gradingCount).toBe(9);

      const { readdir } = await import("node:fs/promises");
      const shardFiles = await readdir(path.join(tempDirectory, "history-records"));
      expect(shardFiles.some((name) => name.endsWith(".tmp"))).toBe(false);
    });
  });

  it("safely migrates a large monolithic inline history.json with pre-migration backup and shrinks index size", async () => {
    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "hz-history-monolith-"));
    process.env.APP_DATA_DIR = tempDirectory;
    try {
      const now = new Date().toISOString();
      const makeHeavyRecord = (tplId: string, idx: number) => ({
        id: `rec-${tplId}-${idx}`,
        createdAt: now,
        answerImage: {
          id: `asset-${tplId}-${idx}`,
          fileName: `ans-${idx}.png`,
          mimeType: "image/png",
          diskName: `answer-${idx}.png`,
          url: `/api/history-assets/${tplId}/answer-${idx}.png`
        },
        result: {
          id: `res-${tplId}-${idx}`,
          studentId: `S-${idx}`,
          fileName: `ans-${idx}.png`,
          score: 2,
          maxScore: 2,
          status: "completed",
          reviewReasons: [],
          evidence: { lines: [], finalAnswers: [], ambiguities: [] },
          subquestions: [],
          metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1 },
          modelName: "teacher",
          rubricVersion: 1,
          ocrAudit: {
            provider: "paddleocr",
            model: "PaddleOCR-VL-1.6",
            jobId: `job-${idx}`,
            rawJsonl: "z".repeat(4_000),
            markdownText: "m".repeat(2_000),
            durationMs: 10
          }
        },
        rubricSnapshot: smallRubric,
        siteSubmission: { status: "not_submitted" },
        humanReview: { status: "unreviewed" }
      });

      const monolithTemplates = [1, 2, 3].map((n) => ({
        id: `monolith-tpl-${n}`,
        title: `单体大模板-${n}`,
        totalScore: 2,
        builtIn: false,
        createdAt: now,
        updatedAt: now,
        questionText: "题干",
        referenceText: "标答",
        rubric: smallRubric,
        questionImages: [],
        referenceImages: [],
        records: Array.from({ length: 5 }, (_, idx) => makeHeavyRecord(`monolith-tpl-${n}`, idx))
      }));

      await writeFile(
        path.join(tempDirectory, "history.json"),
        JSON.stringify({ templates: monolithTemplates }, null, 2),
        "utf8"
      );

      const store = await loadStore();
      const healthBefore = await store.inspectHistoryStorageHealth();
      expect(healthBefore.inlineTemplatesPendingMigration).toBe(3);

      const migration = await store.migrateMonolithicHistoryToShards();
      expect(migration.migratedTemplates).toBe(3);
      expect(migration.migratedRecords).toBe(15);
      expect(migration.backupPath).toBeTruthy();
      expect(existsSync(migration.backupPath!)).toBe(true);
      expect(migration.indexBytesAfter).toBeLessThan(migration.indexBytesBefore / 5);

      const healthAfter = await store.inspectHistoryStorageHealth();
      expect(healthAfter.inlineTemplatesPendingMigration).toBe(0);
      expect(healthAfter.degradedShards).toEqual([]);

      // Second invocation is an idempotent no-op.
      const secondRun = await store.migrateMonolithicHistoryToShards();
      expect(secondRun.migratedTemplates).toBe(0);

      const listed = await store.listTemplates();
      expect(listed.map((t) => t.gradingCount)).toEqual([5, 5, 5]);
    } finally {
      delete process.env.APP_DATA_DIR;
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });
});
