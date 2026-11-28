import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { GradingResult } from "../shared/types.js";

describe("history cache integration", () => {
  it("isolates callers and mutation drafts, refreshes external edits, and retains full audit evidence", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "history-cache-integration-"));
    const previous = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = directory;
    vi.resetModules();
    try {
      const store = await import("./historyStore.js");
      const template = await store.ensurePipelineFixtureTemplate();
      const context = (await store.getTemplateGradingContext(template.id))!;
      const rubric = context.rubric;
      const result: GradingResult = {
        id: crypto.randomUUID(), studentId: "192", fileName: "192.png", score: 1, maxScore: rubric.totalScore,
        status: "completed", reviewReasons: [], evidence: { lines: [], finalAnswers: [], ambiguities: [] },
        subquestions: [], metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 1 },
        modelName: "test", rubricVersion: rubric.version,
        ocrAudit: { provider: "paddleocr", model: "test", jobId: "audit", rawJsonl: '{"evidence":"retained"}', markdownText: "原卷证据", durationMs: 1 }
      };
      await store.saveGradingRecord({ templateId: template.id, answerImage: { buffer: Buffer.from("image"), originalname: "192.png", mimetype: "image/png" } as Express.Multer.File,
        result, rubricSnapshot: rubric, operationId: crypto.randomUUID() });
      const first = await store.getHistoryRecordsSnapshot(1, false, result.id);
      expect(first.revision).toBe(await store.getHistoryRevision());
      first.records[0].record.result.score = 999;
      first.records[0].rubric.title = "污染";
      result.score = 888;
      context.rubric.title = "污染";
      const fresh = (await store.findGradingRecord(result.id))!;
      expect(fresh.record.result.score).toBe(1);
      expect(fresh.rubric.title).not.toBe("污染");
      await store.updateHistoryRecordSiteSubmission({ recordId: fresh.record.id, submission: { status: "submitted_verified", submittedScore: 1 } });
      expect((await store.findGradingRecord(result.id))?.record.siteSubmission?.status).toBe("submitted_verified");

      // 模拟外部进程直接修改 history.sqlite，验证 revision 立即感知并刷新缓存。
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      const sqliteFile = path.join(directory, "history.sqlite");
      const externalDb = new DatabaseSync(sqliteFile);
      try {
        const row = externalDb.prepare("SELECT detail_result_json FROM records WHERE result_id = ?").get(result.id) as { detail_result_json: string };
        const parsed = JSON.parse(row.detail_result_json) as GradingResult;
        parsed.score = 2;
        externalDb.prepare("UPDATE records SET score = ?, detail_result_json = ? WHERE result_id = ?").run(
          2,
          JSON.stringify(parsed),
          result.id
        );
      } finally {
        externalDb.close();
      }

      const changed = await store.getHistoryRecordsSnapshot(1, false, result.id);
      expect(changed.revision).not.toBe(first.revision);
      expect(changed.records[0].record.result.score).toBe(2);
      expect(changed.records[0].record.result.ocrAudit?.rawJsonl).toBe('{"evidence":"retained"}');
      expect(changed.records[0].record.rubricSnapshot).toBeDefined();
      expect((await store.listGradingRecords(1, true))[0].record.rubricSnapshot).toBeUndefined();
      await store.closeHistoryStore();
    } finally {
      if (previous === undefined) delete process.env.APP_DATA_DIR; else process.env.APP_DATA_DIR = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });
});
