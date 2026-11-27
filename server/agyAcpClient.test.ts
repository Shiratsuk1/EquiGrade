import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCallLogDetails, ModelConfigInput } from "../shared/types.js";
import {
  callAgyAcpStructuredAttempt,
  resolveAgyAcpModelId,
  setAgyAcpSpawnerForTests,
  shutdownAgyAcpDaemon,
  validateStrictJsonSchema,
  type AgyAcpChildProcess,
  type AgyAcpSpawner
} from "./agyAcpClient.js";
import { callStructured } from "./modelClient.js";
import {
  beginOperation,
  clearCompletedLogs,
  getOperationModelCalls,
  isOperationCancelled,
  releaseOperationModelCalls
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
  });

  afterEach(() => {
    setAgyAcpSpawnerForTests(null);
    shutdownAgyAcpDaemon();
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
});
