import { describe, expect, it } from "vitest";
import type { SystemLogStreamEvent } from "../shared/types.js";
import {
  beginOperation,
  completeOperation,
  failOperation,
  forceStopOperation,
  getActiveModelStreams,
  getLogSnapshot,
  getOperationModelCalls,
  getOperationSignal,
  logEvent,
  publishModelStreamTelemetry,
  releaseOperationModelCalls,
  subscribeSystemLogStream,
  throwIfOperationCancelled
} from "./systemLog.js";

describe("operation force stop", () => {
  it("aborts cancellable operations and records one terminal event", () => {
    const operationId = beginOperation("grading", "开始批改测试答卷", "vision_direct_grade");
    const signal = getOperationSignal(operationId);

    expect(signal?.aborted).toBe(false);
    expect(forceStopOperation(operationId)).toMatchObject({ id: operationId, cancellable: true });
    expect(signal?.aborted).toBe(true);
    expect(() => throwIfOperationCancelled(operationId)).toThrow("强制停止");

    completeOperation(operationId, "grading", "grading_completed", "不应写入的完成事件");
    const snapshot = getLogSnapshot(20);
    expect(snapshot.activeOperations.some((operation) => operation.id === operationId)).toBe(false);
    expect(snapshot.entries.filter((entry) => entry.operationId === operationId && entry.step === "operation_force_stopped")).toHaveLength(1);
    expect(snapshot.entries.some((entry) => entry.operationId === operationId && entry.step === "grading_completed")).toBe(false);
  });

  it("does not expose force stop for short storage operations", () => {
    const operationId = beginOperation("storage", "保存模板", "save_template");
    expect(forceStopOperation(operationId)).toBeNull();
    completeOperation(operationId, "storage", "template_ready", "模板已保存");
  });

  it("broadcasts log entries and ephemeral live model stream telemetry to SSE subscribers", () => {
    const received: SystemLogStreamEvent[] = [];
    const unsubscribe = subscribeSystemLogStream((event) => {
      received.push(event);
    });
    try {
      const opId = beginOperation("grading", "SSE 实流测试", "nextgen_blind_perception");
      publishModelStreamTelemetry({
        callId: "sse-call-1",
        operationId: opId,
        model: "deepseek-v4.1-flash",
        routeKey: "nextgen_blind_perception",
        schemaName: "nextgen_blind_perception",
        attempt: 1,
        maxAttempts: 2,
        phase: "thinking",
        startedAt: "2026-11-21T06:00:00.000Z",
        updatedAt: "2026-11-21T06:00:01.000Z",
        elapsedMs: 1000,
        headersMs: 120,
        reasoningChars: 320,
        outputChars: 0,
        charsPerSec: 360,
        imagesCount: 1
      });
      expect(getActiveModelStreams().some((s) => s.callId === "sse-call-1")).toBe(true);

      publishModelStreamTelemetry({
        callId: "sse-call-1",
        operationId: opId,
        model: "deepseek-v4.1-flash",
        routeKey: "nextgen_blind_perception",
        schemaName: "nextgen_blind_perception",
        attempt: 1,
        maxAttempts: 2,
        phase: "completed",
        startedAt: "2026-11-21T06:00:00.000Z",
        updatedAt: "2026-11-21T06:00:02.000Z",
        elapsedMs: 2000,
        headersMs: 120,
        firstContentMs: 1100,
        reasoningChars: 320,
        outputChars: 480,
        charsPerSec: 420,
        imagesCount: 1
      });
      expect(getActiveModelStreams().some((s) => s.callId === "sse-call-1")).toBe(false);
      completeOperation(opId, "grading", "grading_completed", "SSE 测试完成");

      expect(received.some((e) => e.kind === "entry" && e.entry.operationId === opId)).toBe(true);
      expect(received.filter((e) => e.kind === "model_stream" && e.telemetry.callId === "sse-call-1")).toHaveLength(2);
    } finally {
      unsubscribe();
    }
  });

  it("redacts secrets before persisting, storing, or broadcasting log entries", () => {
    const received: SystemLogStreamEvent[] = [];
    const unsubscribe = subscribeSystemLogStream((event) => received.push(event));
    try {
      const opId = beginOperation("model", "调用 https://api.test/v1?key=query-secret-999", "redact_test", {
        header: "Bearer leaked-bearer-123",
        gemini: "AQ.AbCdEfGhIjKlMnOpQrStUvWx1234",
        google: "AIzaSyD1234567890abcdefghijKLMNOP"
      });
      completeOperation(opId, "model", "redact_done", "done");

      const entry = getLogSnapshot(20).entries.find((item) => item.operationId === opId && item.step === "redact_test");
      expect(entry?.message).not.toContain("query-secret-999");
      expect(JSON.stringify(entry?.details)).not.toContain("leaked-bearer-123");
      expect(JSON.stringify(entry?.details)).not.toContain("AQ.AbCdEfGhIjKlMnOpQrStUvWx1234");
      expect(JSON.stringify(entry?.details)).not.toContain("AIzaSyD1234567890abcdefghijKLMNOP");
      const broadcastEntry = received.find((ev) => ev.kind === "entry" && ev.entry.operationId === opId && ev.entry.step === "redact_test");
      expect(JSON.stringify(broadcastEntry)).not.toContain("leaked-bearer-123");
    } finally {
      unsubscribe();
    }
  });

  it("aborts controller on failOperation, returns aborted signal after forceStop, and blocks late model_call writes", () => {
    const failedOp = beginOperation("grading", "失败测试", "step_1");
    const failedSignal = getOperationSignal(failedOp);
    expect(failedSignal?.aborted).toBe(false);
    failOperation(failedOp, "grading", "step_failed", new Error("upstream boom"));
    expect(failedSignal?.aborted).toBe(true);

    // Late model_call emitted after failOperation must not leak into modelCallsByOperation.
    logEvent(failedOp, "model", "model_call", "late call", {
      kind: "model_call",
      model: "m",
      schemaName: "s",
      outputMode: "json_schema",
      attempt: 1,
      maxAttempts: 1,
      request: { systemPrompt: "", userPrompt: "", images: [] }
    });
    expect(getOperationModelCalls(failedOp)).toHaveLength(0);

    const stoppedOp = beginOperation("grading", "强停信号测试", "step_2");
    expect(forceStopOperation(stoppedOp)).not.toBeNull();
    const postStopSignal = getOperationSignal(stoppedOp);
    expect(postStopSignal?.aborted).toBe(true);

    const releasedOp = beginOperation("grading", "释放后防回写测试", "step_3");
    releaseOperationModelCalls(releasedOp);
    logEvent(releasedOp, "model", "model_call", "late call after release", {
      kind: "model_call",
      model: "m",
      schemaName: "s",
      outputMode: "json_schema",
      attempt: 1,
      maxAttempts: 1,
      request: { systemPrompt: "", userPrompt: "", images: [] }
    });
    expect(getOperationModelCalls(releasedOp)).toHaveLength(0);
    completeOperation(releasedOp, "grading", "done", "done");
  });
});
