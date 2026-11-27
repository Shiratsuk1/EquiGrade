import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isTerminalModelStreamPhase,
  type LiveModelStreamTelemetry,
  type ModelConfigInput,
  type SystemLogStreamEvent
} from "../shared/types.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startNodeServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<RunningServer> {
  const server = createHttpServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind test HTTP server");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      })
  };
}

interface SseClientHandle {
  events: SystemLogStreamEvent[];
  waitForSnapshot: () => Promise<void>;
  close: () => Promise<void>;
}

async function connectSseClient(url: string): Promise<SseClientHandle> {
  const controller = new AbortController();
  const events: SystemLogStreamEvent[] = [];
  let resolveSnapshot!: () => void;
  const snapshotReady = new Promise<void>((resolve) => {
    resolveSnapshot = resolve;
  });

  const response = await fetch(url, {
    headers: { Accept: "text/event-stream" },
    signal: controller.signal
  });
  if (!response.ok || !response.body) {
    throw new Error(`SSE connect failed: HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  const loopDone = (async () => {
    let buffer = "";
    let dataLines: string[] = [];
    const flush = () => {
      if (dataLines.length === 0) return;
      const raw = dataLines.join("\n").trim();
      dataLines = [];
      if (!raw) return;
      const parsed = JSON.parse(raw) as SystemLogStreamEvent;
      events.push(parsed);
      if (parsed.kind === "snapshot") resolveSnapshot();
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const rawLine = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
          if (line === "") flush();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
          nl = buffer.indexOf("\n");
        }
      }
    } catch {
      // Expected on abort/disconnect
    } finally {
      reader.releaseLock();
    }
  })();

  return {
    events,
    waitForSnapshot: () => snapshotReady,
    close: async () => {
      controller.abort();
      await reader.cancel().catch(() => undefined);
      await loopDone.catch(() => undefined);
    }
  };
}

function makeModelConfig(baseUrl: string, overrides: Partial<ModelConfigInput> = {}): ModelConfigInput {
  return {
    name: "e2e-mock-sse",
    baseUrl,
    apiKey: "sk-e2e-mock-key",
    visionModel: "mock-physics-vision",
    textModel: "mock-physics-text",
    timeoutMs: 5_000,
    maxRetries: 0,
    maxConcurrency: 4,
    maxOutputTokens: 1_024,
    unreadableReviewThreshold: 2,
    supportsJsonSchema: true,
    supportsJsonObject: false,
    supportsBase64Images: true,
    enabled: true,
    ...overrides
  };
}

describe("model_stream_telemetry real HTTP E2E & boundary audit", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("streams real model chunks end-to-end through Express /api/logs/stream with zero disk log growth and zero-frame idle sleep", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-e2e-telemetry-"));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    vi.stubEnv("APP_DATA_DIR", tempDir);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HENGZHUN_PERSIST_SYSTEM_LOGS", "1");
    vi.resetModules();

    const systemLog = await import("./systemLog.js");
    const modelClient = await import("./modelClient.js");

    // 1. Real local Mock OpenAI-compatible SSE model server
    const mockModelServer = await startNodeServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        void (async () => {
          // Consume body
          for await (const _chunk of req) { /* drain */ }
          await sleep(40);
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache"
          });
          // Thinking chunks spaced > 160ms so throttled telemetry fires multiple updates
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "第一步：核对力学受力分析与牛顿第二定律方程 F=ma。" } }] })}\n\n`);
          await sleep(170);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "第二步：验证能量守恒与临界速度推导无误。" } }] })}\n\n`);
          await sleep(170);
          // Streaming JSON output chunks
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"status":' } }] })}\n\n`);
          await sleep(170);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '"ok","note":"牛顿第二定律推导完整"}' }, finish_reason: "stop" }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, reasoning_tokens: 48, completion_tokens: 24 } })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        })();
        return;
      }
      res.writeHead(404).end("not found");
    });
    cleanups.push(() => mockModelServer.close());

    // 2. Real Express server exposing /api/logs/stream
    const app = express();
    app.get("/api/logs/stream", (req, res) => {
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit ?? 400) || 400));
      systemLog.serveSystemLogSse(req, res, limit);
    });
    const sseServer = await startNodeServer(app);
    cleanups.push(() => sseServer.close());

    // Seed one durable operation start so system-log.jsonl exists and baseline size is measurable
    const operationId = systemLog.beginOperation("grading", "E2E 流式遥测测试答卷", "nextgen_rubric_judge");
    await systemLog.flushPersistedLogs();
    const logFilePath = path.join(tempDir, "system-log.jsonl");
    const sizeBeforeModelCall = (await stat(logFilePath)).size;

    // 3. Connect real SSE client
    const sseClient = await connectSseClient(`${sseServer.baseUrl}/api/logs/stream?limit=200`);
    cleanups.push(() => sseClient.close());
    await sseClient.waitForSnapshot();
    expect(systemLog.getSystemLogStreamListenerCount()).toBe(1);

    // Track real SSE subscriber liveModelStreams state transitions as SSE messages arrive
    let activeFrontendStreams: LiveModelStreamTelemetry[] = [];
    const observedSnapshots: Array<{ phase: string; activeCount: number; charsPerSec: number; receivedChars: number }> = [];

    const resultPromise = modelClient.callStructured<{ status: string; note: string }>(
      makeModelConfig(`${mockModelServer.baseUrl}/v1`),
      {
        model: "mock-physics-vision",
        routeKey: "nextgen_rubric_judge",
        system: "Return JSON only.",
        prompt: "Grade physics answer.",
        schemaName: "nextgen_rubric_judge",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["status", "note"],
          properties: {
            status: { type: "string" },
            note: { type: "string" }
          }
        },
        operationId
      }
    );

    const callResult = await resultPromise;
    expect(callResult.data).toEqual({ status: "ok", note: "牛顿第二定律推导完整" });

    // Wait briefly for final SSE frames to flush to client
    await sleep(60);
    await systemLog.flushPersistedLogs();

    // 4. Verify ZERO disk growth in system-log.jsonl from model_stream_telemetry or model_call
    const sizeAfterModelCall = (await stat(logFilePath)).size;
    expect(sizeAfterModelCall).toBe(sizeBeforeModelCall);
    const persistedContent = await readFile(logFilePath, "utf8");
    expect(persistedContent).not.toContain("model_stream");
    expect(persistedContent).not.toContain("model_stream_telemetry");

    // 5. Replay received SSE model_stream_telemetry events through real frontend world model
    const streamEvents = sseClient.events.filter(
      (event): event is Extract<SystemLogStreamEvent, { kind: "model_stream" }> => event.kind === "model_stream"
    );
    expect(streamEvents.length).toBeGreaterThanOrEqual(5);
    expect(streamEvents.every((ev) => ev.eventType === "model_stream_telemetry")).toBe(true);

    const phases = streamEvents.map((ev) => ev.telemetry.phase);
    expect(phases[0]).toBe("connecting");
    expect(phases).toContain("headers");
    expect(phases).toContain("thinking");
    expect(phases).toContain("streaming");
    expect(phases[phases.length - 1]).toBe("done");

    for (const ev of streamEvents) {
      const t = ev.telemetry;
      expect(t.callId).toBeTruthy();
      expect(t.routeKey).toBe("nextgen_rubric_judge");
      expect(t.model).toBe("mock-physics-vision");
      expect(t.receivedChars).toBe(t.reasoningChars + t.outputChars);
      if (t.phase === "headers" || t.phase === "thinking" || t.phase === "streaming" || t.phase === "done") {
        expect(typeof t.ttfbMs).toBe("number");
        expect(t.ttfbMs!).toBeGreaterThanOrEqual(0);
      }

      const filtered = activeFrontendStreams.filter((item) => item.callId !== t.callId);
      activeFrontendStreams = isTerminalModelStreamPhase(t.phase) ? filtered : [t, ...filtered];

      observedSnapshots.push({
        phase: t.phase,
        activeCount: activeFrontendStreams.length,
        charsPerSec: activeFrontendStreams.reduce((acc, item) => acc + item.charsPerSec, 0),
        receivedChars: activeFrontendStreams.reduce((acc, item) => acc + (item.receivedChars ?? 0), 0)
      });
    }

    // Active thinking/streaming phases showed real active stream state and non-zero throughput
    const thinkingSnap = observedSnapshots.find((s) => s.phase === "thinking");
    expect(thinkingSnap?.activeCount).toBe(1);
    expect(thinkingSnap?.receivedChars).toBeGreaterThan(0);

    const streamingSnap = observedSnapshots.find((s) => s.phase === "streaming");
    expect(streamingSnap?.activeCount).toBe(1);
    expect(streamingSnap?.charsPerSec).toBeGreaterThan(0);
    expect(streamingSnap?.receivedChars).toBeGreaterThan(0);

    // Terminal done phase cleanly resets active streams and throughput to 0
    const finalSnap = observedSnapshots[observedSnapshots.length - 1]!;
    expect(finalSnap.phase).toBe("done");
    expect(finalSnap.activeCount).toBe(0);
    expect(finalSnap.charsPerSec).toBe(0);
    expect(finalSnap.receivedChars).toBe(0);
    expect(systemLog.getActiveModelStreams()).toHaveLength(0);

    // 6. Disconnect SSE client and confirm 100% listener cleanup
    await sseClient.close();
    await sleep(60);
    expect(systemLog.getSystemLogStreamListenerCount()).toBe(0);

    systemLog.completeOperation(operationId, "grading", "grading_completed", "E2E 完成");
  });

  it("recovers cleanly on mid-stream disconnect, request timeout, concurrent multi-route streams, and Responses Agent SSE", async () => {
    const systemLog = await import("./systemLog.js");
    const modelClient = await import("./modelClient.js");
    const responsesClient = await import("./responsesAgentClient.js");

    systemLog.clearActiveModelStreamsForTests();
    modelClient.resetEndpointConcurrencyForTests();

    const receivedTelemetry: LiveModelStreamTelemetry[] = [];
    const unsubscribe = systemLog.subscribeSystemLogStream((ev) => {
      if (ev.kind === "model_stream") receivedTelemetry.push(ev.telemetry);
    });
    cleanups.push(() => {
      unsubscribe();
      systemLog.clearActiveModelStreamsForTests();
    });

    const mockServer = await startNodeServer((req, res) => {
      if (req.method === "POST" && req.url === "/drop/chat/completions") {
        void (async () => {
          for await (const _chunk of req) { /* drain */ }
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"partial":' } }] })}\n\n`);
          await sleep(40);
          // Abruptly end without [DONE]
          res.end();
        })();
        return;
      }
      if (req.method === "POST" && req.url === "/hang/chat/completions") {
        void (async () => {
          for await (const _chunk of req) { /* drain */ }
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write(": waiting\n\n");
          // Never ends; client timeout will abort
        })();
        return;
      }
      if (req.method === "POST" && req.url === "/concurrent/chat/completions") {
        void (async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: string };
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: `思考-${parsed.model}` } }] })}\n\n`);
          await sleep(160);
          if (parsed.model === "fail-branch") {
            res.end();
            return;
          }
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `{"status":"${parsed.model}"}` }, finish_reason: "stop" }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        })();
        return;
      }
      if (req.method === "POST" && req.url === "/v1/responses") {
        void (async () => {
          for await (const _chunk of req) { /* drain */ }
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write(`data: ${JSON.stringify({ type: "response.reasoning_text.delta", item_id: "rs_1", output_index: 0, delta: "检查实验数据有效数字位数。" })}\n\n`);
          await sleep(170);
          res.write(`data: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", output_index: 1, delta: '{"status":"ok"}' })}\n\n`);
          await sleep(40);
          res.write(`data: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_e2e_1",
              status: "completed",
              output_text: '{"status":"ok"}',
              output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: '{"status":"ok"}' }] }]
            }
          })}\n\n`);
          res.end();
        })();
        return;
      }
      res.writeHead(404).end("not found");
    });
    cleanups.push(() => mockServer.close());

    // Case A: Mid-stream drop -> emits streaming then error, activeModelStreams === 0
    await expect(
      modelClient.callStructured(makeModelConfig(`${mockServer.baseUrl}/drop`), {
        model: "drop-model",
        routeKey: "nextgen_blind_perception",
        system: "JSON",
        prompt: "drop test",
        schemaName: "drop_test",
        schema: { type: "object" }
      })
    ).rejects.toThrow();
    expect(systemLog.getActiveModelStreams()).toHaveLength(0);
    const dropEvents = receivedTelemetry.filter((t) => t.model === "drop-model");
    expect(dropEvents.some((t) => t.phase === "streaming")).toBe(true);
    expect(dropEvents[dropEvents.length - 1]?.phase).toBe("error");

    // Case B: Timeout -> aborts cleanly, emits error, activeModelStreams === 0
    await expect(
      modelClient.callStructured(makeModelConfig(`${mockServer.baseUrl}/hang`, { timeoutMs: 250 }), {
        model: "hang-model",
        routeKey: "nextgen_rubric_judge",
        system: "JSON",
        prompt: "timeout test",
        schemaName: "timeout_test",
        schema: { type: "object" }
      })
    ).rejects.toThrow();
    expect(systemLog.getActiveModelStreams()).toHaveLength(0);
    const hangEvents = receivedTelemetry.filter((t) => t.model === "hang-model");
    expect(hangEvents[hangEvents.length - 1]?.phase).toBe("error");

    // Case C: Concurrent multi-route requests (2 succeed + 1 drops mid-stream)
    let peakConcurrentActive = 0;
    const pollPeak = setInterval(() => {
      peakConcurrentActive = Math.max(peakConcurrentActive, systemLog.getActiveModelStreams().length);
    }, 20);
    cleanups.push(() => clearInterval(pollPeak));

    const concurrentResults = await Promise.allSettled([
      modelClient.callStructured(makeModelConfig(`${mockServer.baseUrl}/concurrent`, { maxConcurrency: 4 }), {
        model: "ok-perceive",
        routeKey: "nextgen_blind_perception",
        system: "JSON",
        prompt: "p1",
        schemaName: "p1",
        schema: { type: "object" }
      }),
      modelClient.callStructured(makeModelConfig(`${mockServer.baseUrl}/concurrent`, { maxConcurrency: 4 }), {
        model: "ok-arbiter",
        routeKey: "nextgen_conflict_arbiter",
        system: "JSON",
        prompt: "p2",
        schemaName: "p2",
        schema: { type: "object" }
      }),
      modelClient.callStructured(makeModelConfig(`${mockServer.baseUrl}/concurrent`, { maxConcurrency: 4 }), {
        model: "fail-branch",
        routeKey: "nextgen_rubric_judge",
        system: "JSON",
        prompt: "p3",
        schemaName: "p3",
        schema: { type: "object" }
      })
    ]);
    clearInterval(pollPeak);

    expect(concurrentResults[0].status).toBe("fulfilled");
    expect(concurrentResults[1].status).toBe("fulfilled");
    expect(concurrentResults[2].status).toBe("rejected");
    expect(peakConcurrentActive).toBeGreaterThanOrEqual(2);
    expect(systemLog.getActiveModelStreams()).toHaveLength(0);

    // Case D: Responses Agent real SSE stream emits connecting -> headers -> thinking -> streaming -> done
    const respRes = await responsesClient.callResponsesAgent<{ status: string }>({
      config: makeModelConfig(`${mockServer.baseUrl}/v1`),
      baseUrl: `${mockServer.baseUrl}/v1`,
      apiKey: "sk-resp-e2e",
      model: "responses-vision-model",
      routeKey: "large_question_responses_agent",
      instructions: "Return JSON",
      input: [],
      schemaName: "responses_e2e_test",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["status"],
        properties: { status: { type: "string" } }
      },
      round: 1
    });
    expect(respRes.data).toEqual({ status: "ok" });
    expect(systemLog.getActiveModelStreams()).toHaveLength(0);
    const respEvents = receivedTelemetry.filter((t) => t.model === "responses-vision-model");
    expect(respEvents.map((e) => e.phase)).toEqual(
      expect.arrayContaining(["connecting", "headers", "thinking", "streaming", "done"])
    );
    expect(respEvents.every((e) => e.transport === "responses_agent")).toBe(true);
    expect(respEvents[respEvents.length - 1]?.phase).toBe("done");
  });
});
