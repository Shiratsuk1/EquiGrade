import { describe, expect, it } from "vitest";
import type { SystemLogEntry, SystemLogSnapshot } from "../shared/types";
import {
  buildLogsObservatoryModel,
  extractProgressSnapshot,
  extractThreePhaseTiming,
  formatTeacherLogText,
  parseSiteProbesFromText,
  splitMessageAndPayload
} from "./logsObservatoryModel";

function entry(partial: Partial<SystemLogEntry> & Pick<SystemLogEntry, "id" | "timestamp" | "message">): SystemLogEntry {
  return {
    operationId: "op-1",
    level: "info",
    status: "progress",
    scope: "system",
    step: "pipeline:pipeline_phase",
    ...partial
  };
}

describe("logsObservatoryModel", () => {
  it("extracts item progress without being fooled by stage prefix like '阶段 1/3 ... 4/379'", () => {
    const progress = extractProgressSnapshot(
      entry({
        id: "p-1",
        timestamp: "2026-11-21T05:01:35.701Z",
        scope: "model",
        step: "history_answer_annotation",
        message: "阶段 1/3 · deepseek-v4.1-flash 逐卷标注 4/379",
        details: { completed: 4, awaitingRetry: 0 }
      })
    );
    expect(progress).toEqual({
      current: 4,
      total: 379,
      percent: 1,
      stageText: "阶段 1/3"
    });
  });

  it("parses semicolon-delimited site preflight failures into 6 structured probe indicators", () => {
    const probes = parseSiteProbesFromText(
      "未找到当前答卷容器；当前答卷缺少稳定页面标识；未找到学生答卷图片或画布；未找到分数输入框；未找到提交按钮；未找到下一份按钮"
    );
    expect(probes).toBeDefined();
    expect(probes).toHaveLength(6);
    expect(probes?.every((item) => item.status === "missing")).toBe(true);
  });

  it("splits embedded JSON responses out of error messages cleanly", () => {
    const { cleanMessage, embeddedPayload } = splitMessageAndPayload(
      '模型服务返回 404（端点不存在）：请核对地址。原始响应：{"error":{"code":404,"message":"not found"}}'
    );
    expect(cleanMessage).toBe("模型服务返回 404（端点不存在）：请核对地址");
    expect(embeddedPayload).toContain('"code": 404');
  });

  it("folds consecutive polling heartbeats and progress bursts while computing telemetry KPIs", () => {
    const snapshot: SystemLogSnapshot = {
      serverTime: "2026-11-21T05:05:00.000Z",
      activeOperations: [],
      entries: [
        // 4 rapid polling checks in 2 seconds -> folded into 1 burst span
        entry({ id: "poll-1", operationId: "pipeline", timestamp: "2026-11-21T04:18:02.000Z", message: "正在重新检查阅卷页面" }),
        entry({ id: "poll-2", operationId: "pipeline", timestamp: "2026-11-21T04:18:02.500Z", message: "正在检查答卷图片、评分框和翻页控件" }),
        entry({ id: "poll-3", operationId: "pipeline", timestamp: "2026-11-21T04:18:03.200Z", message: "正在重新检查阅卷页面" }),
        entry({ id: "poll-4", operationId: "pipeline", timestamp: "2026-11-21T04:18:04.000Z", message: "正在检查答卷图片、评分框和翻页控件" }),
        entry({
          id: "poll-fail",
          operationId: "pipeline",
          timestamp: "2026-11-21T04:18:17.000Z",
          level: "error",
          status: "failed",
          step: "pipeline:plugin_preflight_failed",
          message: "站点控件检查失败",
          details: { reason: "未找到当前答卷容器；未找到分数输入框；未找到提交按钮" }
        }),
        // Model call trace with 3-phase timing & token breakdown
        entry({
          id: "grade-start",
          operationId: "op-grade-1",
          timestamp: "2026-11-21T04:20:00.000Z",
          scope: "grading",
          status: "started",
          step: "pipeline:image_extracted",
          message: "已提取答卷 zhixue:1001",
          details: { sourcePageKey: "zhixue:1001" }
        }),
        entry({
          id: "mc-1",
          operationId: "op-grade-1",
          timestamp: "2026-11-21T04:20:06.500Z",
          scope: "model",
          status: "completed",
          level: "success",
          step: "model_call",
          message: "NextGen 零先验盲读完成",
          details: {
            kind: "model_call",
            callId: "call-abc12345",
            model: "deepseek-v4.1-flash",
            routeKey: "nextgen_blind_perception",
            schemaName: "nextgen_blind_perception",
            outputMode: "json_schema",
            attempt: 2,
            maxAttempts: 3,
            durationMs: 6200,
            responseHeadersMs: 420,
            firstContentMs: 2800,
            streamDurationMs: 3400,
            outputChars: 680,
            usage: { promptTokens: 1500, reasoningTokens: 900, completionTokens: 600 },
            request: { systemPrompt: "sys", userPrompt: "usr", images: [] },
            response: { status: 200, raw: "{}", content: "{}" }
          }
        }),
        entry({
          id: "grade-done",
          operationId: "op-grade-1",
          timestamp: "2026-11-21T04:20:07.000Z",
          scope: "system",
          status: "completed",
          level: "success",
          step: "pipeline:page_completed",
          message: "已提交 6 / 6 分 · 回读核验一致",
          details: {
            score: 6,
            maxScore: 6,
            verified: true,
            segments: [
              { id: "1", score: 2, maxScore: 2 },
              { id: "2", score: 4, maxScore: 4 }
            ]
          }
        })
      ]
    };

    const model = buildLogsObservatoryModel(snapshot);
    expect(model.traces).toHaveLength(2);
    expect(model.metrics.totalRawEntries).toBe(8);
    expect(model.metrics.collapsedNoiseCount).toBe(3);

    // Latest site probe matrix captured from preflight failure
    expect(model.metrics.latestSiteProbes.overall).toBe("degraded");
    expect(model.metrics.latestSiteProbes.items.filter((i) => i.status === "missing")).toHaveLength(3);

    // Model call metrics & 3-phase timing
    expect(model.metrics.modelCalls.count).toBe(1);
    expect(model.metrics.modelCalls.successRate).toBe(100);
    expect(model.metrics.modelCalls.totalRetries).toBe(1);
    expect(model.metrics.modelCalls.latestModelName).toBe("deepseek-v4.1-flash");
    expect(model.metrics.modelCalls.byModel).toHaveLength(1);
    expect(model.metrics.modelCalls.byRoute[0]?.label).toBe("独立读卷与去噪");
    expect(model.metrics.modelCalls.avgTokPerSec).toBeGreaterThan(200);
    expect(model.metrics.modelCalls.p50Ms).toBe(6200);
    expect(model.metrics.tokens).toEqual({
      prompt: 1500,
      reasoning: 900,
      completion: 600,
      total: 3000,
      reasoningRatio: 30
    });

    const gradingTrace = model.traces.find((t) => t.operationId === "op-grade-1");
    expect(gradingTrace?.friendlyTitle).toBe("答卷批改 · #1001");
    expect(gradingTrace?.friendlyTitle).not.toContain("zhixue:");
    expect(gradingTrace?.scoreSummary?.score).toBe(6);
    expect(gradingTrace?.retryCount).toBe(1);
    expect(gradingTrace?.spans[1].modelTiming).toEqual({
      totalMs: 6200,
      headersMs: 420,
      thinkingMs: 2380,
      streamMs: 3400,
      charsPerSec: 200
    });
    expect(model.metrics.histogram.length).toBeGreaterThanOrEqual(8);
  });

  it("handles empty snapshots safely without NaN metrics", () => {
    const model = buildLogsObservatoryModel({ activeOperations: [], entries: [], serverTime: new Date().toISOString() });
    expect(model.traces).toHaveLength(0);
    expect(model.metrics.healthRate).toBe(100);
    expect(model.metrics.modelCalls.p50Ms).toBe(0);
    expect(model.metrics.tokens.reasoningRatio).toBe(0);
    expect(extractThreePhaseTiming(undefined)).toBeUndefined();
  });

  it("maps all 7 active model routes to Chinese pedagogical labels and masks raw zhixue hashes", () => {
    const routes = [
      "history_answer_annotation",
      "history_annotation_synthesis",
      "large_question_layout_detection",
      "small_question_blank_layout",
      "small_question_blind_transcription",
      "small_question_skeptic_assessment",
      "small_question_escalated_review"
    ] as const;
    const snapshot: SystemLogSnapshot = {
      serverTime: "2026-11-21T05:10:00.000Z",
      activeOperations: [],
      entries: routes.map((routeKey, idx) =>
        entry({
          id: `r-${idx}`,
          operationId: `op-r-${idx}`,
          timestamp: `2026-11-21T05:0${idx}:00.000Z`,
          scope: "model",
          status: "completed",
          level: "success",
          step: "model_call",
          message: "模型调用完成",
          details: {
            kind: "model_call",
            callId: `c-${idx}`,
            model: "deepseek-v4.1-flash",
            routeKey,
            schemaName: routeKey,
            outputMode: "json_schema",
            attempt: 1,
            maxAttempts: 3,
            durationMs: 1200,
            request: { systemPrompt: "", userPrompt: "", images: [] },
            response: { status: 200, raw: "{}", content: "{}" }
          }
        })
      )
    };
    const model = buildLogsObservatoryModel(snapshot);
    for (const routeKey of routes) {
      const item = model.metrics.modelCalls.byRoute.find((r) => r.routeKey === routeKey);
      expect(item).toBeDefined();
      expect(item!.label).not.toContain("_");
      expect(/[\u4e00-\u9fa5]/.test(item!.label)).toBe(true);
    }
    expect(formatTeacherLogText("已提取答卷 zhixue:9123bc8b")).toBe("已提取答卷 尾号 bc8b");
    expect(formatTeacherLogText("已提取答卷 zhixue:1001")).toBe("已提取答卷 #1001");
  });
});
