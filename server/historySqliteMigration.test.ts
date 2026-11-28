import { describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { GradingResult, ModelCallHistoryEntry, Rubric } from "../shared/types.js";

const sampleRubric: Rubric = {
  title: "SQLite 迁移测试模板",
  recognizedQuestionText: "已知滑块质量 m=2kg",
  recognizedReferenceText: "a = 5 m/s^2",
  version: 1,
  status: "saved",
  questionType: "large",
  totalScore: 10,
  subquestions: [{
    id: "Q1",
    title: "第一问",
    maxScore: 10,
    finalAnswerPolicy: "process_required",
    finalAnswers: [{ expression: "5", unit: "m/s^2" }],
    scorePoints: [{
      id: "P1",
      title: "牛顿第二定律",
      description: "列式正确",
      score: 10,
      type: "formula",
      expected: "F=ma"
    }],
    deductions: []
  }],
  warnings: []
};

function makeModelCall(idx: number): ModelCallHistoryEntry {
  return {
    id: `call-${idx}`,
    operationId: `op-${idx}`,
    timestamp: "2026-04-01T10:00:00.000Z",
    level: "info",
    status: "completed",
    scope: "model",
    step: "model_call",
    message: `call ${idx}`,
    details: {
      kind: "model_call",
      model: "test-vision",
      schemaName: "nextgen_rubric_judge",
      outputMode: "json_schema",
      attempt: 1,
      maxAttempts: 2,
      durationMs: 1200,
      request: {
        systemPrompt: "sys".repeat(200),
        userPrompt: "usr".repeat(200),
        images: []
      },
      response: {
        status: 200,
        raw: "{\"ok\":true}",
        content: "{\"ok\":true}",
        reasoningContent: `思考链-${idx}-${"推演".repeat(50)}`
      }
    }
  };
}

function makeShardedLegacyRecord(overrides: {
  id: string;
  resultId: string;
  createdAt: string;
  score: number;
  status?: GradingResult["status"];
  previousResultId?: string;
  reviewReasons?: string[];
  includeHeavyOcr?: boolean;
  includeResponsesAgentRaw?: boolean;
  modelCalls?: ModelCallHistoryEntry[];
  artifactsCount?: number;
}) {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt,
    answerImage: {
      id: `img-${overrides.id}`,
      fileName: `${overrides.id}.png`,
      mimeType: "image/png",
      diskName: `answer-${overrides.id}.png`,
      url: `/api/history-assets/tpl-1/answer-${overrides.id}.png`,
      sha256: `sha-${overrides.id}`
    },
    result: {
      id: overrides.resultId,
      studentId: `S-${overrides.id}`,
      fileName: `${overrides.id}.png`,
      score: overrides.score,
      maxScore: 10,
      status: overrides.status ?? "completed",
      reviewReasons: overrides.reviewReasons ?? [],
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      subquestions: [],
      metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 3200 },
      modelName: "test-vision",
      gradingPipeline: "large_question",
      rubricVersion: 1,
      ...(overrides.previousResultId ? { previousResultId: overrides.previousResultId } : {}),
      ...(overrides.includeHeavyOcr ? {
        ocrAudit: {
          provider: "paddleocr",
          model: "PaddleOCR-VL-1.6",
          jobId: `job-${overrides.id}`,
          rawJsonl: `{"line":"raw-${overrides.id}"}\n`.repeat(100),
          markdownText: `# OCR ${overrides.id}\n`.repeat(50),
          durationMs: 420,
          imageWidth: 1200,
          imageHeight: 900
        }
      } : {}),
      ...(overrides.includeResponsesAgentRaw ? {
        responsesAgentAudit: {
          provider: "openai_responses",
          workflow: "responses_agent",
          store: false,
          model: "gpt-test",
          baseUrl: "https://example.invalid/v1",
          startedAt: overrides.createdAt,
          durationMs: 800,
          maxToolRounds: 2,
          maxRegions: 4,
          rounds: [{
            round: 1,
            durationMs: 500,
            outputItemTypes: ["message"],
            functionCallIds: [],
            toolCalls: [],
            rawResponse: `{"round":1,"id":"${overrides.id}"}`
          }],
          inputImages: [],
          transcriptionLineCount: 2,
          finalAnswerCount: 1,
          finalBasis: ["ok"],
          reviewReasons: [],
          localReview: {
            status: "completed",
            model: "gpt-test",
            baseUrl: "https://example.invalid/v1",
            durationMs: 200,
            targetKeys: ["Q1"],
            reviewedKeys: ["Q1"],
            cropCount: 1,
            cropArtifactFileNames: [],
            results: [],
            rawResponse: `{"localReview":"${overrides.id}"}`
          },
          independentVerifier: {
            status: "completed",
            model: "gpt-verifier",
            baseUrl: "https://example.invalid/v1",
            durationMs: 150,
            reviewRequired: false,
            conflicts: [],
            rawResponse: `{"verifier":"${overrides.id}"}`
          }
        }
      } : {})
    },
    rubricSnapshot: sampleRubric,
    ...(overrides.modelCalls !== undefined ? { modelCalls: overrides.modelCalls } : {}),
    ...(overrides.artifactsCount ? {
      artifacts: Array.from({ length: overrides.artifactsCount }, (_, i) => ({
        id: `art-${i}.webp`,
        fileName: `切片-${i}.webp`,
        mimeType: "image/webp",
        bytes: 1024 + i,
        category: "agent_region",
        url: `/api/grading-artifacts/${overrides.resultId}/art-${i}.webp`
      }))
    } : {}),
    siteSubmission: { status: "submitted_verified", submittedScore: overrides.score, submittedMaxScore: 10 },
    humanReview: { status: "unreviewed" }
  };
}

describe("SQLite WAL migration, ordering fidelity, lazy payload split, and overview contract", () => {
  it("migrates sharded JSON losslessly, preserves exact same-ms unshift order, deduplicates rubrics, and keeps original JSON untouched", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hz-sqlite-mig-"));
    const prev = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = dir;
    try {
      const sameTs = "2026-04-01T12:00:00.000Z";
      const recNewest = makeShardedLegacyRecord({
        id: "rec-newest",
        resultId: "res-newest",
        createdAt: sameTs,
        score: 10,
        previousResultId: "res-older",
        includeHeavyOcr: true,
        includeResponsesAgentRaw: true,
        modelCalls: [makeModelCall(1), makeModelCall(2)],
        artifactsCount: 3
      });
      const recOlder = makeShardedLegacyRecord({
        id: "rec-older",
        resultId: "res-older",
        createdAt: sameTs,
        score: 6,
        status: "needs_review",
        reviewReasons: ["字迹潦草"],
        modelCalls: []
      });
      const recPendingByReason = makeShardedLegacyRecord({
        id: "rec-reason",
        resultId: "res-reason",
        createdAt: "2026-04-01T11:00:00.000Z",
        score: 8,
        status: "completed",
        reviewReasons: ["需复核单位"]
      });

      const indexJson = JSON.stringify({
        templates: [{
          id: "tpl-1",
          title: sampleRubric.title,
          totalScore: 10,
          builtIn: false,
          createdAt: sameTs,
          updatedAt: sameTs,
          questionText: "题干",
          referenceText: "标答",
          rubric: sampleRubric,
          questionImages: [],
          referenceImages: [],
          records: [],
          recordsShardFile: "history-records/tpl-1.json"
        }]
      }, null, 2);
      const shardJson = JSON.stringify({
        version: 1,
        templateId: "tpl-1",
        records: [recNewest, recOlder, recPendingByReason]
      });

      await mkdir(path.join(dir, "history-records"), { recursive: true });
      await writeFile(path.join(dir, "history.json"), indexJson, "utf8");
      await writeFile(path.join(dir, "history-records", "tpl-1.json"), shardJson, "utf8");
      await mkdir(path.join(dir, "history-assets", "tpl-1"), { recursive: true });
      await writeFile(path.join(dir, "history-assets", "tpl-1", "answer-rec-newest.png"), Buffer.from("img-bytes"));

      vi.resetModules();
      const store = await import("./historyStore.js");

      // 1. 顺序保真：同毫秒记录次序必须与原 JSON 头插数组 100% 一致
      const tplFull = await store.getTemplate("tpl-1");
      expect(tplFull?.records.map((r) => r.id)).toEqual(["rec-newest", "rec-older", "rec-reason"]);
      expect(tplFull?.gradingCount).toBe(2); // rec-older superseded by rec-newest
      expect(tplFull?.recordCount).toBe(3);

      const listAll = await store.listGradingRecords(0, true);
      expect(listAll.map((r) => r.record.id)).toEqual(["rec-newest", "rec-older", "rec-reason"]);

      // 2. rubric_snapshots 去重验证（3 条相同快照仅存 1 行）
      const inspectDb = new DatabaseSync(path.join(dir, "history.sqlite"), { readOnly: true });
      const snapCount = (inspectDb.prepare("SELECT COUNT(*) AS cnt FROM rubric_snapshots").get() as { cnt: number }).cnt;
      inspectDb.close();
      expect(snapCount).toBe(1);

      // 3. 原 JSON 文件完全未被修改或删除
      expect(await readFile(path.join(dir, "history.json"), "utf8")).toBe(indexJson);
      expect(await readFile(path.join(dir, "history-records", "tpl-1.json"), "utf8")).toBe(shardJson);

      // 4. 轻量详情 vs 完整详情 vs audit-detail 懒加载 & getRegradeContext 完整还原
      const lightSnap = await store.getHistoryRecordsSnapshot(1, false, "rec-newest", { lightDetail: true });
      const lightRec = lightSnap.records[0]!.record;
      expect(lightRec.hasCachedOcrReplay).toBe(true);
      expect(lightRec.hasHeavyAudit).toBe(true);
      expect(lightRec.result.ocrAudit?.rawJsonl).toBe("");
      expect(lightRec.result.ocrAudit?.markdownText).toBe("");
      expect(lightRec.result.ocrAudit?.jobId).toBe("job-rec-newest");
      expect(lightRec.result.responsesAgentAudit?.rounds[0]?.rawResponse).toBeUndefined();
      expect(lightRec.result.responsesAgentAudit?.localReview?.rawResponse).toBeUndefined();

      const fullRec = (await store.findGradingRecord("rec-newest"))!.record;
      expect(fullRec.result.ocrAudit?.rawJsonl).toBe(recNewest.result.ocrAudit!.rawJsonl);
      expect(fullRec.result.ocrAudit?.markdownText).toBe(recNewest.result.ocrAudit!.markdownText);
      expect(fullRec.result.responsesAgentAudit?.rounds[0]?.rawResponse).toBe('{"round":1,"id":"rec-newest"}');
      expect(fullRec.result.responsesAgentAudit?.localReview?.rawResponse).toBe('{"localReview":"rec-newest"}');
      expect(fullRec.result.responsesAgentAudit?.independentVerifier?.rawResponse).toBe('{"verifier":"rec-newest"}');

      const auditDetail = await store.getGradingRecordAuditDetail("rec-newest");
      expect(auditDetail?.hasCachedOcrReplay).toBe(true);
      expect(auditDetail?.ocrAudit?.rawJsonl).toBe(recNewest.result.ocrAudit!.rawJsonl);
      expect(auditDetail?.responsesAgentRawResponses).toEqual({
        rounds: [{ round: 1, rawResponse: '{"round":1,"id":"rec-newest"}' }],
        localReviewRawResponse: '{"localReview":"rec-newest"}',
        independentVerifierRawResponse: '{"verifier":"rec-newest"}'
      });

      const regradeCtx = await store.getRegradeContext("tpl-1", "res-newest");
      expect(regradeCtx?.ocrAudit?.rawJsonl).toBe(recNewest.result.ocrAudit!.rawJsonl);

      // 5. model-calls 严分 404 (null) vs 200 [] vs 200 完整调用链（含 reasoningContent）
      expect(await store.getGradingRecordModelCallsRawJson("non-existent-id")).toBeNull();
      expect(await store.getGradingRecordModelCallsRawJson("rec-older")).toBe("[]");
      expect(await store.getGradingRecordModelCallsRawJson("rec-reason")).toBe("[]");
      const calls = await store.getGradingRecordModelCalls("rec-newest");
      expect(calls).toHaveLength(2);
      expect(calls?.[0]?.details.response?.reasoningContent).toContain("思考链-1");

      // 6. getTemplate includeRecords=none 轻量模式
      const tplNone = await store.getTemplate("tpl-1", { includeRecords: "none" });
      expect(tplNone?.records).toEqual([]);
      expect(tplNone?.gradingCount).toBe(2);
      expect(tplNone?.recordCount).toBe(3);

      // 7. 列表 dedupeRubrics=1 省略行内 rubric 与 artifacts，保留 rubricsByTemplateId 与 artifactCount
      const dedupedJson = await store.getSerializedHttpHistoryRecordsSummary({
        limit: 0,
        offset: 0,
        dedupeRubrics: true
      });
      const dedupedPayload = JSON.parse(dedupedJson) as {
        records: Array<{ record: { id: string; artifacts?: unknown[]; artifactCount?: number }; rubric?: unknown }>;
        rubricsByTemplateId: Record<string, Rubric>;
        totalAvailable: number;
      };
      expect(dedupedPayload.totalAvailable).toBe(3);
      expect(dedupedPayload.rubricsByTemplateId["tpl-1"]?.title).toBe(sampleRubric.title);
      expect(dedupedPayload.records[0]?.rubric).toBeUndefined();
      expect(dedupedPayload.records[0]?.record.artifacts).toBeUndefined();
      expect(dedupedPayload.records[0]?.record.artifactCount).toBe(3);

      // 8. history-overview 精确口径：rec-older 被取代不计待复核，rec-reason 因 reviewReasons 非空计 1 个待复核
      const overview = await store.getHistoryOverview();
      expect(overview.totalRecords).toBe(3);
      expect(overview.effectiveRecords).toBe(2);
      expect(overview.pendingReviewCount).toBe(1);
      expect(overview.completedCount).toBe(1);
      expect(overview.failedCount).toBe(0);
      expect(overview.templateCount).toBe(1);

      // 9. 幂等重启：写入 SQLite 后重载模块，不会用旧只读 JSON 覆盖新写入
      await store.updateHistoryRecordHumanReview({
        recordId: "rec-reason",
        review: { status: "confirmed_ai", reviewNote: "已人工确认" }
      });
      await store.closeHistoryStore();
      vi.resetModules();
      const reloaded = await import("./historyStore.js");
      expect((await reloaded.findGradingRecord("rec-reason"))?.record.humanReview?.status).toBe("confirmed_ai");
      expect((await reloaded.getHistoryOverview()).pendingReviewCount).toBe(0);

      // 10. 无 .bak 坏库兜底恢复：破坏 history.sqlite 后可从原地只读 JSON 无损重建
      await reloaded.closeHistoryStore();
      await writeFile(path.join(dir, "history.sqlite"), "CORRUPTED_BYTES", "utf8");
      const recovered = await reloaded.quarantineAndRecoverCorruptedDatabase({ allowEmptyFallback: false });
      expect(recovered.status).toBe("recovered_from_legacy_json");
      expect(recovered.restoredRecordCount).toBe(3);
      expect(existsSync(recovered.quarantinedPath!)).toBe(true);
      expect((await reloaded.listGradingRecords(0, true)).length).toBe(3);
    } finally {
      if (prev === undefined) delete process.env.APP_DATA_DIR; else process.env.APP_DATA_DIR = prev;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
