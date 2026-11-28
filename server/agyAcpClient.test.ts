import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveModelStreamTelemetry, ModelCallLogDetails, ModelConfigInput } from "../shared/types.js";
import {
  buildSanitizedAgyAcpEnv,
  callAgyAcpStructuredAttempt,
  configureAgyAcpPoolForTests,
  getAgyAcpDaemonStatus,
  resolveAgyAcpModelId,
  setAgyAcpSpawnerForTests,
  shutdownAgyAcpDaemon,
  validateStrictJsonSchema,
  warmupAgyAcpDaemon,
  type AgyAcpChildProcess,
  type AgyAcpSpawner
} from "./agyAcpClient.js";
import { callStructured } from "./modelClient.js";
import {
  beginOperation,
  clearActiveModelStreamsForTests,
  clearCompletedLogs,
  getActiveModelStreams,
  getOperationModelCalls,
  isOperationCancelled,
  releaseOperationModelCalls,
  subscribeSystemLogStream
} from "./systemLog.js";

interface RpcMessage {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

class FakeAgyAcpProcess extends EventEmitter implements AgyAcpChildProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  readonly receivedMessages: RpcMessage[] = [];
  private buffer = "";

  constructor(private readonly onRpc: (msg: RpcMessage, proc: FakeAgyAcpProcess) => void) {
    super();
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string | Buffer) => {
      this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      while (true) {
        const idx = this.buffer.indexOf("\n");
        if (idx < 0) break;
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as RpcMessage;
        this.receivedMessages.push(parsed);
        this.onRpc(parsed, this);
      }
    });
  }

  sendMessage(payload: Record<string, unknown>): void {
    if (this.killed || this.stdout.destroyed) return;
    this.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  replySuccess(id: number, result: unknown): void {
    this.sendMessage({ jsonrpc: "2.0", id, result });
  }

  emitSessionUpdate(sessionId: string, sessionUpdate: "agent_message_chunk" | "agent_thought_chunk", text: string): void {
    this.sendMessage({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate,
          content: { type: "text", text }
        }
      }
    });
  }

  kill(): boolean {
    if (this.killed) return false;
    this.killed = true;
    this.exitCode = 0;
    this.stdin.end();
    this.stdout.end();
    this.stderr.end();
    return true;
  }
}

const DEFAULT_TEST_MODELS = [
  { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon Low" },
  { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon Medium" },
  { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon High" },
  { modelId: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 Low" }
];

function baseAgyConfig(overrides: Partial<ModelConfigInput> = {}): ModelConfigInput {
  return {
    name: "AGY CLI 本地常驻 (Neon)",
    baseUrl: "agy-cli://local",
    visionModel: "gemini-4-neon-low",
    textModel: "gemini-4-neon-low",
    timeoutMs: 5_000,
    maxRetries: 1,
    maxConcurrency: 2,
    maxOutputTokens: 2048,
    unreadableReviewThreshold: 2,
    supportsJsonSchema: true,
    supportsJsonObject: false,
    supportsBase64Images: true,
    enabled: true,
    ...overrides
  };
}

describe("agyAcpClient resident daemon", () => {
  beforeEach(() => {
    clearCompletedLogs();
    clearActiveModelStreamsForTests();
  });

  afterEach(() => {
    setAgyAcpSpawnerForTests(null);
    shutdownAgyAcpDaemon();
    clearActiveModelStreamsForTests();
    vi.restoreAllMocks();
  });

  it("executes initialize -> session/new -> session/set_model -> session/prompt (with image) -> session/close", async () => {
    const methodsOrder: string[] = [];
    let promptParams: Record<string, unknown> | undefined;
    let closedSessionId = "";

    const proc = new FakeAgyAcpProcess((msg, p) => {
      if (msg.method) methodsOrder.push(msg.method);
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, {
          sessionId: "ses_single_1",
          models: { availableModels: DEFAULT_TEST_MODELS, currentModelId: "claude-sonnet-5-5-low" }
        });
      } else if (msg.method === "session/set_model") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        promptParams = msg.params;
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_thought_chunk", "先观察墨迹位置");
        p.emitSessionUpdate(sid, "agent_message_chunk", "{\"ans\":");
        p.emitSessionUpdate(sid, "agent_message_chunk", "\"A\"}");
        p.replySuccess(msg.id, {
          stopReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 15, thoughtTokens: 45 }
        });
      } else if (msg.method === "session/close") {
        closedSessionId = String(msg.params?.sessionId ?? "");
        p.replySuccess(msg.id, {});
      }
    });

    const spawner = vi.fn<AgyAcpSpawner>(() => proc);
    setAgyAcpSpawnerForTests(spawner);

    const result = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      reasoningEffort: "low",
      system: "只输出 JSON。",
      prompt: "识别图中选择题选项。",
      images: [{ mimeType: "image/png", base64: "data:image/png;base64,iVBORw0KGgo=", label: "[原卷图片]" }],
      schemaName: "choice_only",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["ans"],
        properties: { ans: { type: "string" } }
      },
      timeoutMs: 5_000
    });

    expect(spawner).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([
        "--include-default-customizations=false",
        "--gemini-dir",
        path.join(os.homedir(), ".hengzhun-agy")
      ]),
      expect.any(Object)
    );
    expect(methodsOrder).toEqual([
      "initialize",
      "session/new",
      "session/set_model",
      "session/prompt",
      "session/close"
    ]);
    expect(closedSessionId).toBe("ses_single_1");
    expect(result.content).toBe("{\"ans\":\"A\"}");
    expect(result.reasoningContent).toBe("先观察墨迹位置");
    expect(result.finishReason).toBe("stop");
    expect(result.resolvedModel).toBe("gemini-4-neon-low");
    expect(result.firstContentMs).toEqual(expect.any(Number));
    expect(result.usage).toEqual({
      promptTokens: 120,
      completionTokens: 15,
      reasoningTokens: 45
    });

    const blocks = promptParams?.prompt as Array<Record<string, unknown>>;
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.type).toBe("text");
    expect(String(blocks[0]?.text)).toContain("DO NOT call any external tools");
    expect(blocks[1]).toEqual({ type: "text", text: "[原卷图片]" });
    expect(blocks[2]).toEqual({ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" });
  });

  it("isolates concurrent parallel sessions on a single resident daemon without cross-talk", async () => {
    let spawnCount = 0;
    let sessionSeq = 0;

    const spawner: AgyAcpSpawner = () => {
      spawnCount += 1;
      return new FakeAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          sessionSeq += 1;
          p.replySuccess(msg.id, {
            sessionId: `ses_parallel_${sessionSeq}`,
            models: { availableModels: DEFAULT_TEST_MODELS }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          const blocks = msg.params?.prompt as Array<{ text?: string }>;
          const isFirst = String(blocks[0]?.text ?? "").includes("REQ_1");
          const delayMs = isFirst ? 35 : 5;
          setTimeout(() => {
            p.emitSessionUpdate(sid, "agent_thought_chunk", isFirst ? "thought-1" : "thought-2");
            p.emitSessionUpdate(sid, "agent_message_chunk", isFirst ? "{\"n\":1}" : "{\"n\":2}");
            p.replySuccess(msg.id!, { stopReason: "end_turn" });
          }, delayMs);
        }
      });
    };
    setAgyAcpSpawnerForTests(spawner);

    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["n"],
      properties: { n: { type: "number" } }
    };

    const [r1, r2] = await Promise.all([
      callAgyAcpStructuredAttempt({
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "REQ_1",
        schemaName: "p",
        schema,
        timeoutMs: 5_000
      }),
      callAgyAcpStructuredAttempt({
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "REQ_2",
        schemaName: "p",
        schema,
        timeoutMs: 5_000
      })
    ]);

    expect(spawnCount).toBe(1);
    expect(r1.content).toBe("{\"n\":1}");
    expect(r1.reasoningContent).toBe("thought-1");
    expect(r2.content).toBe("{\"n\":2}");
    expect(r2.reasoningContent).toBe("thought-2");
  });

  it("maps exact and bare model names with reasoningEffort variants and fallbacks", () => {
    expect(resolveAgyAcpModelId("gemini-4-neon-low", "high", DEFAULT_TEST_MODELS)).toBe("gemini-4-neon-low");
    expect(resolveAgyAcpModelId("gemini-4-neon", "medium", DEFAULT_TEST_MODELS)).toBe("gemini-4-neon-medium");
    expect(resolveAgyAcpModelId("gemini-4-neon", "low", DEFAULT_TEST_MODELS)).toBe("gemini-4-neon-low");
    expect(resolveAgyAcpModelId("gemini-4-neon", "high", DEFAULT_TEST_MODELS)).toBe("gemini-4-neon-high");
    expect(resolveAgyAcpModelId("gemini-4-neon", undefined, DEFAULT_TEST_MODELS)).toBe("gemini-4-neon-low");
    expect(resolveAgyAcpModelId("custom-model", "high", DEFAULT_TEST_MODELS)).toBe("custom-model");
  });

  it("sends session/cancel and throws OperationCancelledError when aborted", async () => {
    const notifications: RpcMessage[] = [];
    const controller = new AbortController();

    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) {
        notifications.push(msg);
        return;
      }
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, { sessionId: "ses_abort_1", models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        setTimeout(() => controller.abort(), 10);
      }
    }));

    const promise = callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "test abort",
      schemaName: "abort_test",
      schema: { type: "object" },
      signal: controller.signal,
      timeoutMs: 5_000
    });

    await expect(promise).rejects.toSatisfy((error: unknown) => isOperationCancelled(error));
    expect(notifications).toContainEqual({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "ses_abort_1" }
    });
  });

  it("rejects max_tokens truncation across callStructured", async () => {
    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, { sessionId: "ses_trunc", models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        p.emitSessionUpdate("ses_trunc", "agent_message_chunk", "{\"status\":\"o");
        p.replySuccess(msg.id, { stopReason: "max_tokens" });
      }
    }));

    await expect(callStructured(baseAgyConfig({ maxRetries: 1 }), {
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "return status",
      schemaName: "trunc_check",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["status"],
        properties: { status: { type: "string" } }
      }
    })).rejects.toThrow("模型输出达到 Token 上限");
  });

  it("auto-respawns a fresh resident daemon after an unexpected crash", async () => {
    let spawnCount = 0;

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const currentSpawn = spawnCount;
      const proc = new FakeAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, { sessionId: `ses_crash_${currentSpawn}`, models: { availableModels: DEFAULT_TEST_MODELS } });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          if (currentSpawn === 1) {
            p.exitCode = 1;
            p.emit("exit", 1, null);
            return;
          }
          p.emitSessionUpdate(`ses_crash_${currentSpawn}`, "agent_message_chunk", "{\"ok\":true}");
          p.replySuccess(msg.id, { stopReason: "end_turn" });
        }
      });
      return proc;
    });

    const result = await callStructured<{ ok: boolean }>(baseAgyConfig({ maxRetries: 1 }), {
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "crash recover test",
      schemaName: "recover_check",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["ok"],
        properties: { ok: { type: "boolean" } }
      }
    });

    expect(spawnCount).toBe(2);
    expect(result.data).toEqual({ ok: true });
  });

  it("enforces strict JSON Schema in callStructured, retries with correction, and records audit logs", async () => {
    let promptAttempt = 0;
    const seenBlocks: Array<Array<{ type?: string; text?: string }>> = [];

    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, { sessionId: `ses_schema_${promptAttempt + 1}`, models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        promptAttempt += 1;
        const blocks = msg.params?.prompt as Array<{ type?: string; text?: string }>;
        seenBlocks.push(blocks);
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_thought_chunk", `第 ${promptAttempt} 次推理`);
        if (promptAttempt === 1) {
          // Violates additionalProperties: false ("extraField")
          p.emitSessionUpdate(sid, "agent_message_chunk", "{\"status\":\"ok\",\"extraField\":123}");
        } else {
          p.emitSessionUpdate(sid, "agent_message_chunk", "{\"status\":\"ok\"}");
        }
        p.replySuccess(msg.id, {
          stopReason: "end_turn",
          usage: { inputTokens: 80, outputTokens: 10, thoughtTokens: 20 }
        });
      }
    }));

    const operationId = beginOperation("model", "AGY 严格 Schema 重试测试", "schema_retry_test");
    try {
      const result = await callStructured<{ status: string }>(baseAgyConfig({ maxRetries: 1 }), {
        model: "gemini-4-neon-low",
        system: "Return JSON.",
        prompt: "Check connection.",
        schemaName: "connection_test",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["status"],
          properties: { status: { type: "string", enum: ["ok"] } }
        },
        operationId
      });

      expect(promptAttempt).toBe(2);
      expect(result.outputMode).toBe("json_schema");
      expect(result.data).toEqual({ status: "ok" });
      // Validation correction must be appended as the last block while keeping the prefix intact.
      expect(seenBlocks[1]).toHaveLength(2);
      expect(seenBlocks[1]?.[0]?.text).toBe(seenBlocks[0]?.[0]?.text);
      expect(seenBlocks[1]?.[1]?.text).toContain("额外字段 extraField");

      const recorded = getOperationModelCalls(operationId);
      expect(recorded).toHaveLength(2);
      expect(recorded[0]?.status).toBe("progress");
      expect(recorded[0]?.details?.errorClass).toBe("schema_mismatch");
      expect(recorded[1]?.status).toBe("completed");
      expect(recorded[1]?.level).toBe("success");
      const secondDetails = recorded[1]?.details as ModelCallLogDetails;
      expect(secondDetails.outputMode).toBe("json_schema");
      expect(secondDetails.response?.reasoningContent).toBe("第 2 次推理");
      expect(secondDetails.usage).toEqual({
        promptTokens: 80,
        completionTokens: 10,
        reasoningTokens: 20
      });
    } finally {
      releaseOperationModelCalls(operationId);
    }
  });

  it("validates nested strict JSON Schema rules locally", () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["items"],
      properties: {
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "score"],
            properties: {
              id: { type: "string", enum: ["a", "b"] },
              score: { type: "integer", minimum: 0 }
            }
          }
        }
      }
    };
    expect(validateStrictJsonSchema({ items: [{ id: "a", score: 2 }] }, schema)).toEqual([]);
    expect(validateStrictJsonSchema({ items: [{ id: "c", score: 1.5, extra: true }] }, schema)).toEqual([
      "$.items[0].id 不在允许枚举值 [\"a\", \"b\"] 内",
      "$.items[0].score 类型应为 integer，实际为 number",
      "$.items[0] 包含未在 Schema 中定义的额外字段 extra"
    ]);
  });

  it("handles stdin/stdout EPIPE errors without uncaught exceptions and decouples caller abort from global initialize", async () => {
    let spawnCount = 0;
    let firstProc: FakeAgyAcpProcess | undefined;

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const currentSpawn = spawnCount;
      const proc = new FakeAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          if (currentSpawn === 1) {
            setTimeout(() => p.replySuccess(msg.id!, { protocolVersion: 1 }), 40);
          } else {
            p.replySuccess(msg.id, { protocolVersion: 1 });
          }
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, { sessionId: `ses_decouple_${currentSpawn}_${msg.id}`, models: { availableModels: DEFAULT_TEST_MODELS } });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          p.emitSessionUpdate(sid, "agent_message_chunk", '{"ok":true}');
          p.replySuccess(msg.id, { stopReason: "end_turn" });
        }
      });
      if (currentSpawn === 1) firstProc = proc;
      return proc;
    });

    const abortA = new AbortController();
    const callA = callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "caller A",
      schemaName: "p",
      schema: { type: "object" },
      signal: abortA.signal,
      timeoutMs: 5_000
    });
    const callB = callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "caller B",
      schemaName: "p",
      schema: { type: "object" },
      timeoutMs: 5_000
    });

    // Aborting caller A during initialize must NOT kill the shared daemon for caller B.
    setTimeout(() => abortA.abort(), 10);
    await expect(callA).rejects.toSatisfy((error: unknown) => isOperationCancelled(error));
    const resB = await callB;
    expect(resB.content).toBe('{"ok":true}');
    expect(spawnCount).toBe(1);

    // Emitting EPIPE on stdin must reset daemon cleanly without crashing the Node process.
    const epipe = new Error("write EPIPE") as NodeJS.ErrnoException;
    epipe.code = "EPIPE";
    firstProc!.stdin.emit("error", epipe);

    const resAfterPipeErr = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "after epipe",
      schemaName: "p",
      schema: { type: "object" },
      timeoutMs: 5_000
    });
    expect(resAfterPipeErr.content).toBe('{"ok":true}');
    expect(spawnCount).toBe(2);
  });

  it("does not block returning the result on slow or failing session/close", async () => {
    const closedIds: string[] = [];
    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, { sessionId: `ses_nb_${msg.id}`, models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_message_chunk", '{"ok":true}');
        p.replySuccess(msg.id, { stopReason: "end_turn" });
      } else if (msg.method === "session/close") {
        closedIds.push(String(msg.params?.sessionId ?? ""));
        // Deliberately reply with an error after a long delay; caller must not wait or crash.
        const closeId = msg.id;
        setTimeout(() => {
          p.sendMessage({ jsonrpc: "2.0", id: closeId, error: { code: -32000, message: "close failed" } });
        }, 400);
      }
    }));

    const startedAt = performance.now();
    const res = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "fast return",
      schemaName: "nb_close",
      schema: { type: "object" },
      timeoutMs: 5_000
    });
    const elapsedMs = performance.now() - startedAt;

    expect(res.content).toBe('{"ok":true}');
    expect(elapsedMs).toBeLessThan(200);
    expect(closedIds).toHaveLength(1);
  });

  it("reuses warmed standby session, skips session/set_model on model match, and switches on model mismatch", async () => {
    configureAgyAcpPoolForTests({ poolSize: 1 });
    let sessionSeq = 0;
    const rpcLog: Array<{ method: string; sessionId?: string; modelId?: string }> = [];

    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method) {
        rpcLog.push({
          method: msg.method,
          ...(typeof msg.params?.sessionId === "string" ? { sessionId: msg.params.sessionId } : {}),
          ...(typeof msg.params?.modelId === "string" ? { modelId: msg.params.modelId } : {})
        });
      }
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        sessionSeq += 1;
        p.replySuccess(msg.id, {
          sessionId: `ses_sb_${sessionSeq}`,
          models: { availableModels: DEFAULT_TEST_MODELS, currentModelId: "claude-sonnet-5-5-low" }
        });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_message_chunk", `{"sid":"${sid}"}`);
        p.replySuccess(msg.id, { stopReason: "end_turn" });
      }
    }));

    // Warmup creates ses_sb_1 and keeps it open as standby (no immediate session/close).
    expect(await warmupAgyAcpDaemon()).toBe(true);
    expect(rpcLog.map((e) => e.method)).toEqual(["initialize", "session/new"]);

    // Call 1 requests gemini-4-neon-low (mismatch with claude-sonnet-5-5-low): reuses ses_sb_1 + calls session/set_model.
    rpcLog.length = 0;
    const r1 = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "call 1",
      schemaName: "sb_test",
      schema: { type: "object" },
      timeoutMs: 5_000
    });
    expect(r1.content).toBe('{"sid":"ses_sb_1"}');
    expect(rpcLog.filter((e) => e.sessionId === "ses_sb_1").map((e) => e.method)).toEqual([
      "session/set_model",
      "session/prompt",
      "session/close"
    ]);

    // Wait for background replenishment of ses_sb_2 pre-configured to gemini-4-neon-low.
    await vi.waitFor(() => {
      expect(rpcLog.some((e) => e.method === "session/set_model" && e.sessionId === "ses_sb_2" && e.modelId === "gemini-4-neon-low")).toBe(true);
    });

    // Call 2 requests the same model gemini-4-neon-low: skips BOTH session/new AND session/set_model!
    rpcLog.length = 0;
    const r2 = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "call 2",
      schemaName: "sb_test",
      schema: { type: "object" },
      timeoutMs: 5_000
    });
    expect(r2.content).toBe('{"sid":"ses_sb_2"}');
    expect(rpcLog.filter((e) => e.sessionId === "ses_sb_2").map((e) => e.method)).toEqual([
      "session/prompt",
      "session/close"
    ]);

    // Wait for background replenishment of ses_sb_3 pre-configured to gemini-4-neon-low.
    await vi.waitFor(() => {
      expect(rpcLog.some((e) => e.method === "session/set_model" && e.sessionId === "ses_sb_3" && e.modelId === "gemini-4-neon-low")).toBe(true);
    });

    // Call 3 switches to gemini-4-neon-high: reuses ses_sb_3 without session/new, runs session/set_model only.
    rpcLog.length = 0;
    const r3 = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-high",
      system: "JSON",
      prompt: "call 3",
      schemaName: "sb_test",
      schema: { type: "object" },
      timeoutMs: 5_000
    });
    expect(r3.content).toBe('{"sid":"ses_sb_3"}');
    expect(rpcLog.filter((e) => e.sessionId === "ses_sb_3").map((e) => e.method)).toEqual([
      "session/set_model",
      "session/prompt",
      "session/close"
    ]);
  });

  it("discards and closes expired standby sessions past TTL and falls back cleanly", async () => {
    configureAgyAcpPoolForTests({ poolSize: 1 });
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let sessionSeq = 0;
    const closedIds: string[] = [];

    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        sessionSeq += 1;
        p.replySuccess(msg.id, { sessionId: `ses_ttl_${sessionSeq}`, models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/close") {
        closedIds.push(String(msg.params?.sessionId ?? ""));
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_message_chunk", `{"sid":"${sid}"}`);
        p.replySuccess(msg.id, { stopReason: "end_turn" });
      }
    }));

    expect(await warmupAgyAcpDaemon()).toBe(true);
    expect(closedIds).toEqual([]);

    // Advance past 5-minute TTL.
    now += 5 * 60_000 + 1;

    const res = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "after ttl",
      schemaName: "ttl_test",
      schema: { type: "object" },
      timeoutMs: 5_000
    });

    expect(res.content).toBe('{"sid":"ses_ttl_2"}');
    expect(closedIds).toContain("ses_ttl_1");
    expect(closedIds).toContain("ses_ttl_2");
  });

  it("never shares a standby session across concurrent requests and closes idle standby on shutdown", async () => {
    let spawnCount = 0;
    let sessionSeq = 0;
    const promptSessionIds: string[] = [];
    const closedIds: string[] = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      return new FakeAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          sessionSeq += 1;
          p.replySuccess(msg.id, {
            sessionId: `ses_conc_${sessionSeq}`,
            models: { availableModels: DEFAULT_TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/close") {
          closedIds.push(String(msg.params?.sessionId ?? ""));
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          promptSessionIds.push(sid);
          setTimeout(() => {
            p.emitSessionUpdate(sid, "agent_message_chunk", `{"sid":"${sid}"}`);
            p.replySuccess(msg.id!, { stopReason: "end_turn" });
          }, 15);
        }
      });
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);

    const [a, b] = await Promise.all([
      callAgyAcpStructuredAttempt({
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "A",
        schemaName: "conc",
        schema: { type: "object" },
        timeoutMs: 5_000
      }),
      callAgyAcpStructuredAttempt({
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "B",
        schemaName: "conc",
        schema: { type: "object" },
        timeoutMs: 5_000
      })
    ]);

    expect(spawnCount).toBe(1);
    expect(promptSessionIds).toHaveLength(2);
    expect(new Set(promptSessionIds).size).toBe(2);
    expect(a.content).not.toBe(b.content);

    // Wait for standby replenishment to create an idle standby session, then shut down cleanly.
    await vi.waitFor(() => {
      expect(sessionSeq).toBeGreaterThanOrEqual(3);
    });
    const idleStandbyId = `ses_conc_${sessionSeq}`;
    shutdownAgyAcpDaemon();
    expect(closedIds).toContain(idleStandbyId);

    // Next call must spawn a fresh daemon and never reuse the discarded standby session.
    const afterShutdown = await callAgyAcpStructuredAttempt({
      model: "gemini-4-neon-low",
      system: "JSON",
      prompt: "after shutdown",
      schemaName: "conc",
      schema: { type: "object" },
      timeoutMs: 5_000
    });
    expect(spawnCount).toBe(2);
    expect(afterShutdown.content).not.toContain(idleStandbyId);
  });

  it("extracts cachedPromptTokens across ACP usage field variants and forwards into modelClient audit logs", async () => {
    const usageVariants: Array<Record<string, unknown>> = [
      { inputTokens: 200, outputTokens: 20, thoughtTokens: 10, cachedReadTokens: 150 },
      { inputTokens: 200, outputTokens: 20, cacheReadInputTokens: 140 },
      { inputTokens: 200, outputTokens: 20, cachedTokens: 130 },
      { inputTokens: 200, outputTokens: 20, cached_tokens: 120 },
      { inputTokens: 200, outputTokens: 20, prompt_cache_hit_tokens: 110 },
      { inputTokens: 200, outputTokens: 20, inputTokensDetails: { cachedTokens: 100 } }
    ];
    let callIdx = 0;

    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, { sessionId: `ses_cache_${msg.id}`, models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        const usage = usageVariants[callIdx] ?? usageVariants[0];
        callIdx += 1;
        p.emitSessionUpdate(sid, "agent_message_chunk", '{"status":"ok"}');
        p.replySuccess(msg.id, { stopReason: "end_turn", usage });
      }
    }));

    const expectedCached = [150, 140, 130, 120, 110, 100];
    for (const expected of expectedCached) {
      const attempt = await callAgyAcpStructuredAttempt({
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "cache probe",
        schemaName: "cache_probe",
        schema: { type: "object" },
        timeoutMs: 5_000
      });
      expect(attempt.usage?.cachedPromptTokens).toBe(expected);
    }

    // End-to-end through callStructured -> rawEnvelope.usage.prompt_tokens_details.cached_tokens + details.usage
    callIdx = 0;
    const operationId = beginOperation("model", "AGY Prompt Cache 透传测试", "acp_cache_test");
    try {
      const res = await callStructured<{ status: string }>(baseAgyConfig({ maxRetries: 0 }), {
        model: "gemini-4-neon-low",
        system: "Return JSON.",
        prompt: "Check cache.",
        schemaName: "cache_e2e",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["status"],
          properties: { status: { type: "string" } }
        },
        operationId
      });
      expect(res.data).toEqual({ status: "ok" });
      const recorded = getOperationModelCalls(operationId);
      expect(recorded).toHaveLength(1);
      const details = recorded[0]?.details as ModelCallLogDetails;
      expect(details.usage).toEqual({
        promptTokens: 200,
        completionTokens: 20,
        reasoningTokens: 10,
        cachedPromptTokens: 150
      });
      const rawParsed = JSON.parse(details.response?.raw ?? "{}") as {
        usage?: { prompt_tokens_details?: { cached_tokens?: number } };
      };
      expect(rawParsed.usage?.prompt_tokens_details?.cached_tokens).toBe(150);
    } finally {
      releaseOperationModelCalls(operationId);
    }
  });

  it("publishes live thinking/streaming progress, char counts, charsPerSec, and three-phase timing for AGY ACP", async () => {
    const telemetryEvents: LiveModelStreamTelemetry[] = [];
    const unsubscribe = subscribeSystemLogStream((ev) => {
      if (ev.kind === "model_stream") {
        telemetryEvents.push(ev.telemetry);
      }
    });

    setAgyAcpSpawnerForTests(() => new FakeAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        p.replySuccess(msg.id, { sessionId: `ses_stream_${msg.id}`, models: { availableModels: DEFAULT_TEST_MODELS } });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        const promptId = msg.id;
        setTimeout(() => {
          p.emitSessionUpdate(sid, "agent_thought_chunk", "第一步：核对力学受力分析与牛顿第二定律方程。");
        }, 30);
        setTimeout(() => {
          p.emitSessionUpdate(sid, "agent_thought_chunk", "第二步：验证临界速度与能量守恒推导过程无误。");
        }, 200);
        setTimeout(() => {
          p.emitSessionUpdate(sid, "agent_message_chunk", '{"status":');
        }, 260);
        setTimeout(() => {
          p.emitSessionUpdate(sid, "agent_message_chunk", '"ok","note":"推导完整"}');
          p.replySuccess(promptId, {
            stopReason: "end_turn",
            usage: { inputTokens: 120, outputTokens: 24, thoughtTokens: 48 }
          });
        }, 430);
      }
    }));

    const operationId = beginOperation("grading", "AGY ACP 实时流式遥测测试", "nextgen_rubric_judge");
    try {
      const res = await callStructured<{ status: string; note: string }>(baseAgyConfig({ maxRetries: 0 }), {
        model: "gemini-4-neon-low",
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
      });

      expect(res.data).toEqual({ status: "ok", note: "推导完整" });
      expect(getActiveModelStreams()).toHaveLength(0);

      const phases = telemetryEvents.map((e) => e.phase);
      expect(phases[0]).toBe("connecting");
      expect(phases).toContain("thinking");
      expect(phases).toContain("streaming");
      expect(phases[phases.length - 1]).toBe("done");
      expect(telemetryEvents.every((e) => e.transport === "agy_acp")).toBe(true);

      const thinkingEvents = telemetryEvents.filter((e) => e.phase === "thinking");
      expect(thinkingEvents.length).toBeGreaterThanOrEqual(2);
      expect(thinkingEvents[0]!.reasoningChars).toBeGreaterThan(0);
      expect(thinkingEvents[0]!.outputChars).toBe(0);
      expect(thinkingEvents[0]!.charsPerSec).toBeGreaterThan(0);
      expect(thinkingEvents[0]!.ttfbMs).toBeGreaterThanOrEqual(0);
      expect(thinkingEvents[thinkingEvents.length - 1]!.reasoningChars).toBeGreaterThan(thinkingEvents[0]!.reasoningChars);

      const streamingEvents = telemetryEvents.filter((e) => e.phase === "streaming");
      expect(streamingEvents.length).toBeGreaterThanOrEqual(2);
      expect(streamingEvents[0]!.outputChars).toBeGreaterThan(0);
      expect(streamingEvents[0]!.firstContentMs).toBeGreaterThanOrEqual(streamingEvents[0]!.ttfbMs!);
      expect(streamingEvents[0]!.charsPerSec).toBeGreaterThan(0);
      expect(streamingEvents[streamingEvents.length - 1]!.outputChars).toBeGreaterThan(streamingEvents[0]!.outputChars);

      for (const ev of telemetryEvents) {
        expect(ev.receivedChars).toBe(ev.reasoningChars + ev.outputChars);
      }

      const doneEvent = telemetryEvents[telemetryEvents.length - 1]!;
      expect(doneEvent.reasoningChars).toBe("第一步：核对力学受力分析与牛顿第二定律方程。第二步：验证临界速度与能量守恒推导过程无误。".length);
      expect(doneEvent.outputChars).toBe('{"status":"ok","note":"推导完整"}'.length);

      const recorded = getOperationModelCalls(operationId);
      expect(recorded).toHaveLength(1);
      const details = recorded[0]?.details as ModelCallLogDetails;
      expect(details.responseHeadersMs).toEqual(expect.any(Number));
      expect(details.firstContentMs).toEqual(expect.any(Number));
      expect(details.streamDurationMs).toEqual(expect.any(Number));
      expect(details.firstContentMs!).toBeGreaterThanOrEqual(details.responseHeadersMs!);
      expect(details.durationMs).toBeGreaterThanOrEqual(details.firstContentMs!);
      expect(details.streamEventCount).toBe(4);
      expect(details.streamContentMode).toBe("delta");
      expect(details.outputChars).toBe('{"status":"ok","note":"推导完整"}'.length);
    } finally {
      unsubscribe();
      releaseOperationModelCalls(operationId);
    }
  });

  it("preserves partial telemetry counts and clears active streams on AGY ACP mid-stream crash and content-only streams", async () => {
    const telemetryEvents: LiveModelStreamTelemetry[] = [];
    const unsubscribe = subscribeSystemLogStream((ev) => {
      if (ev.kind === "model_stream") {
        telemetryEvents.push(ev.telemetry);
      }
    });

    let spawnCount = 0;
    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const currentSpawn = spawnCount;
      return new FakeAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, { sessionId: `ses_err_${currentSpawn}`, models: { availableModels: DEFAULT_TEST_MODELS } });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          if (currentSpawn === 1) {
            p.emitSessionUpdate(sid, "agent_thought_chunk", "部分思考内容");
            p.emitSessionUpdate(sid, "agent_message_chunk", '{"partial":');
            setTimeout(() => {
              p.exitCode = 1;
              p.emit("exit", 1, null);
            }, 25);
          } else {
            // Content-only stream without thinking chunks
            p.emitSessionUpdate(sid, "agent_message_chunk", '{"status":"ok"}');
            p.replySuccess(msg.id, { stopReason: "end_turn" });
          }
        }
      });
    });

    try {
      await expect(callStructured(baseAgyConfig({ maxRetries: 0 }), {
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "mid-stream crash",
        schemaName: "crash_telemetry",
        schema: { type: "object" }
      })).rejects.toThrow("agy acp 进程已断开");

      expect(getActiveModelStreams()).toHaveLength(0);
      const crashEvents = telemetryEvents.filter((e) => e.schemaName === "crash_telemetry");
      expect(crashEvents.map((e) => e.phase)).toEqual(expect.arrayContaining(["connecting", "thinking", "streaming", "error"]));
      const errorEvent = crashEvents[crashEvents.length - 1]!;
      expect(errorEvent.phase).toBe("error");
      expect(errorEvent.reasoningChars).toBe("部分思考内容".length);
      expect(errorEvent.outputChars).toBe('{"partial":'.length);

      const contentOnly = await callStructured<{ status: string }>(baseAgyConfig({ maxRetries: 0 }), {
        model: "gemini-4-neon-low",
        system: "JSON",
        prompt: "no thought chunks",
        schemaName: "content_only_telemetry",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["status"],
          properties: { status: { type: "string" } }
        }
      });
      expect(contentOnly.data).toEqual({ status: "ok" });
      expect(getActiveModelStreams()).toHaveLength(0);
      const contentOnlyEvents = telemetryEvents.filter((e) => e.schemaName === "content_only_telemetry");
      expect(contentOnlyEvents.map((e) => e.phase)).toEqual(["connecting", "streaming", "done"]);
      const streamingEv = contentOnlyEvents[1]!;
      expect(streamingEv.reasoningChars).toBe(0);
      expect(streamingEv.outputChars).toBe('{"status":"ok"}'.length);
      expect(streamingEv.charsPerSec).toBeGreaterThan(0);
      expect(streamingEv.firstContentMs).toBe(streamingEv.ttfbMs);
    } finally {
      unsubscribe();
    }
  });

  it("pre-warms default multi-slot pool, serves 3-way burst with 100% pool hit rate, and reports telemetry", async () => {
    let sessionSeq = 0;
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const prevForce = process.env.AGY_ACP_FORCE_FILE_STORAGE;
    const prevSsh = process.env.SSH_CONNECTION;
    const prevGeminiHome = process.env.GEMINI_HOME;
    process.env.AGY_ACP_FORCE_FILE_STORAGE = "1";
    process.env.SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";
    process.env.GEMINI_HOME = "C:\\fake\\gemini-home";

    try {
      setAgyAcpSpawnerForTests((_cmd, _args, options) => {
        capturedEnv = options.env;
        return new FakeAgyAcpProcess((msg, p) => {
          if (msg.id === undefined) return;
          if (msg.method === "initialize") {
            p.replySuccess(msg.id, { protocolVersion: 1 });
          } else if (msg.method === "session/new") {
            sessionSeq += 1;
            p.replySuccess(msg.id, {
              sessionId: `ses_pool_${sessionSeq}`,
              models: { availableModels: DEFAULT_TEST_MODELS, currentModelId: "gemini-4-neon-low" }
            });
          } else if (msg.method === "session/set_model" || msg.method === "session/close") {
            p.replySuccess(msg.id, {});
          } else if (msg.method === "session/prompt") {
            const sid = String(msg.params?.sessionId ?? "");
            setTimeout(() => {
              p.emitSessionUpdate(sid, "agent_message_chunk", `{"sid":"${sid}"}`);
              p.replySuccess(msg.id!, { stopReason: "end_turn" });
            }, 10);
          }
        });
      });

      expect(await warmupAgyAcpDaemon()).toBe(true);
      expect(capturedEnv?.AGY_ACP_FORCE_FILE_STORAGE).toBeUndefined();
      expect(capturedEnv?.SSH_CONNECTION).toBeUndefined();
      expect(capturedEnv?.GEMINI_HOME).toBeUndefined();
      expect(buildSanitizedAgyAcpEnv({
        PATH: "C:\\Windows",
        AGY_ACP_FORCE_FILE_STORAGE: "1",
        ssh_client: "127.0.0.1",
        SSH_TTY: "/dev/pts/0",
        GEMINI_HOME: "/tmp/g"
      })).toEqual({ PATH: "C:\\Windows" });

      const afterWarmup = getAgyAcpDaemonStatus();
      expect(afterWarmup.state).toBe("ready");
      expect(afterWarmup.targetSize).toBe(3);
      expect(afterWarmup.readyCount).toBe(3);
      expect(afterWarmup.generation).toBe(1);
      expect(afterWarmup.lastWarmupMs).toEqual(expect.any(Number));

      const results = await Promise.all([1, 2, 3].map((idx) =>
        callAgyAcpStructuredAttempt({
          model: "gemini-4-neon-low",
          system: "JSON",
          prompt: `burst-${idx}`,
          schemaName: "pool_burst",
          schema: { type: "object" },
          timeoutMs: 5_000
        })
      ));

      expect(results.every((r) => r.acquireMeta?.poolHit === true)).toBe(true);
      expect(results.every((r) => r.acquireMeta?.modelMatched === true)).toBe(true);
      expect(new Set(results.map((r) => r.acquireMeta?.sessionId)).size).toBe(3);

      const status = getAgyAcpDaemonStatus();
      expect(status.poolHits).toBe(3);
      expect(status.poolExactModelHits).toBe(3);
      expect(status.poolMisses).toBe(0);
      expect(status.hitRate).toBe(1);
      expect(status.totalRequests).toBe(3);
      expect(status.latency.warmAcquireMs.count).toBe(3);
    } finally {
      if (prevForce === undefined) delete process.env.AGY_ACP_FORCE_FILE_STORAGE;
      else process.env.AGY_ACP_FORCE_FILE_STORAGE = prevForce;
      if (prevSsh === undefined) delete process.env.SSH_CONNECTION;
      else process.env.SSH_CONNECTION = prevSsh;
      if (prevGeminiHome === undefined) delete process.env.GEMINI_HOME;
      else process.env.GEMINI_HOME = prevGeminiHome;
    }
  });
});
