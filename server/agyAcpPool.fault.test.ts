import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGY_ACP_AUTH_DIR,
  AGY_ACP_STRIPPED_ENV_KEYS,
  buildSanitizedAgyAcpEnv,
  callAgyAcpStructuredAttempt,
  configureAgyAcpPoolForTests,
  getAgyAcpDaemonStatus,
  getAgyAcpPoolConfig,
  probeAgyAcpDaemonLiveness,
  resetAgyAcpTelemetryForTests,
  restartAgyAcpDaemon,
  runAgyAcpHealthCheck,
  setAgyAcpSpawnerForTests,
  shutdownAgyAcpDaemon,
  shutdownAgyAcpDaemonGracefully,
  warmupAgyAcpDaemon,
  type AgyAcpChildProcess,
  type AgyAcpSpawnOptions,
  type AgyAcpSpawner
} from "./agyAcpClient.js";
import { isOperationCancelled } from "./systemLog.js";

interface RpcMessage {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

const TEST_MODELS = [
  { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon Low" },
  { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon Medium" },
  { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon High" },
  { modelId: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 Low" }
];

const SIMPLE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: {
    ok: { type: "boolean" },
    sid: { type: "string" },
    tag: { type: "string" }
  }
};

let nextFakePid = 41_000;

class FaultInjectableAgyAcpProcess extends EventEmitter implements AgyAcpChildProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid: number;
  killed = false;
  exitCode: number | null = null;
  killCount = 0;
  readonly receivedMessages: RpcMessage[] = [];
  private buffer = "";
  private readonly emitExitOnKillDelayMs: number | null;

  constructor(
    private readonly onRpc: (msg: RpcMessage, proc: FaultInjectableAgyAcpProcess) => void,
    options: { pid?: number; emitExitOnKillDelayMs?: number | null } = {}
  ) {
    super();
    this.pid = options.pid ?? ++nextFakePid;
    this.emitExitOnKillDelayMs = options.emitExitOnKillDelayMs ?? null;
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
    if (this.killed || this.stdout.destroyed || this.stdout.writableEnded) return;
    this.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  replySuccess(id: number, result: unknown): void {
    this.sendMessage({ jsonrpc: "2.0", id, result });
  }

  replyError(id: number, code: number, message: string): void {
    this.sendMessage({ jsonrpc: "2.0", id, error: { code, message } });
  }

  emitSessionUpdate(
    sessionId: string,
    sessionUpdate: "agent_message_chunk" | "agent_thought_chunk",
    text: string
  ): void {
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

  crashWithSignal(signal: NodeJS.Signals = "SIGKILL"): void {
    this.exitCode = null;
    this.stdin.destroy();
    this.stdout.destroy();
    this.stderr.destroy();
    this.emit("exit", null, signal);
  }

  crashWithCode(code = 1): void {
    this.exitCode = code;
    this.stdin.destroy();
    this.stdout.destroy();
    this.stderr.destroy();
    this.emit("exit", code, null);
  }

  triggerStdoutEof(): void {
    this.stdout.end();
  }

  triggerStdinEpipe(): void {
    const err = new Error("write EPIPE") as NodeJS.ErrnoException;
    err.code = "EPIPE";
    this.stdin.emit("error", err);
  }

  triggerStdoutError(code = "ECONNRESET"): void {
    const err = new Error(`read ${code}`) as NodeJS.ErrnoException;
    err.code = code;
    this.stdout.emit("error", err);
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killCount += 1;
    if (this.killed) return false;
    this.killed = true;
    this.exitCode = 0;
    this.stdin.end();
    this.stdout.end();
    this.stderr.end();
    if (this.emitExitOnKillDelayMs !== null) {
      const delay = this.emitExitOnKillDelayMs;
      const sig = typeof signal === "string" ? signal : "SIGTERM";
      setTimeout(() => {
        this.emit("exit", null, sig);
      }, delay);
    }
    return true;
  }
}

function makeAttempt(
  overrides: Partial<Parameters<typeof callAgyAcpStructuredAttempt>[0]> = {}
): Parameters<typeof callAgyAcpStructuredAttempt>[0] {
  return {
    model: "gemini-4-neon-low",
    system: "Return strict JSON only.",
    prompt: "ping",
    schemaName: "fault_probe",
    schema: SIMPLE_SCHEMA,
    timeoutMs: 5_000,
    ...overrides
  };
}

describe("agyAcpPool fault injection & resident supervisor verification", () => {
  beforeEach(() => {
    shutdownAgyAcpDaemon();
    setAgyAcpSpawnerForTests(null);
    configureAgyAcpPoolForTests(null);
    resetAgyAcpTelemetryForTests();
  });

  afterEach(() => {
    shutdownAgyAcpDaemon();
    setAgyAcpSpawnerForTests(null);
    configureAgyAcpPoolForTests(null);
    resetAgyAcpTelemetryForTests();
    vi.restoreAllMocks();
  });

  it("handles multi-slot concurrency with zero session sharing, exact poolHits, overflow cold fallback, and replenishment", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 3,
      maxConcurrentReplenish: 2,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    let spawnCount = 0;
    let sessionSeq = 0;
    const newSessionEvents: string[] = [];
    const promptSessions: Array<{ sid: string; tag: string }> = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      return new FaultInjectableAgyAcpProcess((msg, proc) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          proc.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          sessionSeq += 1;
          const sid = `ses_burst_${sessionSeq}`;
          newSessionEvents.push(sid);
          proc.replySuccess(msg.id, {
            sessionId: sid,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          proc.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          const blocks = (msg.params?.prompt as Array<{ text?: string }>) ?? [];
          const match = /REQ_(\d+)/.exec(String(blocks[0]?.text ?? ""));
          const tag = match ? `REQ_${match[1]}` : "REQ_UNKNOWN";
          promptSessions.push({ sid, tag });
          const reqIndex = match ? Number(match[1]) : 1;
          // Stagger completion in reverse order to maximize concurrency overlap.
          setTimeout(() => {
            proc.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid, tag }));
            proc.replySuccess(msg.id!, { stopReason: "end_turn" });
          }, (7 - reqIndex) * 8);
        }
      });
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(3);
    });
    expect(spawnCount).toBe(1);
    const warmedSessionIds = new Set(newSessionEvents);
    expect(warmedSessionIds.size).toBe(3);

    // Fire 6 concurrent calls simultaneously against pool size 3 -> 3 warm hits + 3 cold fallbacks.
    const results = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((idx) =>
        callAgyAcpStructuredAttempt(makeAttempt({ prompt: `REQ_${idx}` }))
      )
    );

    expect(spawnCount).toBe(1);
    expect(promptSessions).toHaveLength(6);

    // Zero cross-talk & strictly unique sessions across all 6 concurrent requests.
    const usedSids = results.map((res, i) => {
      const parsed = JSON.parse(res.content) as { ok: boolean; sid: string; tag: string };
      expect(parsed.ok).toBe(true);
      expect(parsed.tag).toBe(`REQ_${i + 1}`);
      return parsed.sid;
    });
    expect(new Set(usedSids).size).toBe(6);

    // First 3 hit the warmed pool (zero extra session/new for them); remaining 3 fell back to cold session/new.
    const hitResults = results.filter((r) => r.acquireMeta?.poolHit === true);
    const missResults = results.filter((r) => r.acquireMeta?.poolHit === false);
    expect(hitResults).toHaveLength(3);
    expect(missResults).toHaveLength(3);
    for (const r of hitResults) {
      expect(warmedSessionIds.has(r.acquireMeta!.sessionId!)).toBe(true);
      expect(r.acquireMeta?.modelMatched).toBe(true);
    }
    for (const r of missResults) {
      expect(warmedSessionIds.has(r.acquireMeta!.sessionId!)).toBe(false);
    }

    const afterBurst = getAgyAcpDaemonStatus();
    expect(afterBurst.poolHits).toBe(3);
    expect(afterBurst.poolMisses).toBe(3);
    expect(afterBurst.totalRequests).toBe(6);
    expect(afterBurst.hitRate).toBeCloseTo(0.5, 4);
    expect(afterBurst.activeSessionCount).toBe(0);

    // Pool automatically replenishes back to target size 3 afterward.
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(3);
    });
  });

  it("prefers exact model match in pool (skipping session/set_model) and falls back to mismatched slot without session/new", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 3,
      maxConcurrentReplenish: 1,
      keepaliveIntervalMs: 0
    });

    const initialSlotModels = [
      "claude-sonnet-5-5-low",
      "gemini-4-neon-low",
      "gemini-4-neon-high"
    ];
    let sessionSeq = 0;
    const rpcLog: Array<{ method: string; sessionId?: string; modelId?: string }> = [];

    setAgyAcpSpawnerForTests(() => new FaultInjectableAgyAcpProcess((msg, proc) => {
      if (msg.id === undefined) return;
      if (msg.method) {
        rpcLog.push({
          method: msg.method,
          ...(typeof msg.params?.sessionId === "string" ? { sessionId: msg.params.sessionId } : {}),
          ...(typeof msg.params?.modelId === "string" ? { modelId: msg.params.modelId } : {})
        });
      }
      if (msg.method === "initialize") {
        proc.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        const idx = sessionSeq;
        sessionSeq += 1;
        const currentModelId = initialSlotModels[idx] ?? "claude-sonnet-5-5-low";
        proc.replySuccess(msg.id, {
          sessionId: `ses_model_${sessionSeq}`,
          models: { availableModels: TEST_MODELS, currentModelId }
        });
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        proc.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        proc.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
        proc.replySuccess(msg.id, { stopReason: "end_turn" });
      }
    }));

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(3);
    });

    // Request gemini-4-neon-high -> must select ses_model_3 (exact match) and skip session/set_model.
    rpcLog.length = 0;
    const exactRes = await callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-high" }));
    expect(JSON.parse(exactRes.content)).toEqual({ ok: true, sid: "ses_model_3" });
    expect(exactRes.acquireMeta?.poolHit).toBe(true);
    expect(exactRes.acquireMeta?.modelMatched).toBe(true);
    expect(rpcLog.filter((e) => e.sessionId === "ses_model_3").map((e) => e.method)).toEqual([
      "session/prompt",
      "session/close"
    ]);

    // Request gemini-4-neon-medium (not present in remaining slots 1 & 2) -> must reuse pooled slot + call session/set_model (no cold session/new).
    rpcLog.length = 0;
    const switchRes = await callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-medium" }));
    const switchSid = (JSON.parse(switchRes.content) as { sid: string }).sid;
    expect(["ses_model_1", "ses_model_2"]).toContain(switchSid);
    expect(switchRes.acquireMeta?.poolHit).toBe(true);
    expect(switchRes.acquireMeta?.modelMatched).toBe(false);
    expect(rpcLog.filter((e) => e.sessionId === switchSid).map((e) => e.method)).toEqual([
      "session/set_model",
      "session/prompt",
      "session/close"
    ]);
    expect(rpcLog.find((e) => e.sessionId === switchSid && e.method === "session/set_model")?.modelId)
      .toBe("gemini-4-neon-medium");

    const status = getAgyAcpDaemonStatus();
    expect(status.poolHits).toBe(2);
    expect(status.poolExactModelHits).toBe(1);
    expect(status.poolModelSwitchHits).toBe(1);
    expect(status.poolMisses).toBe(0);
  });

  it("detects idle SIGKILL crash, auto-respawns in background with backoff, and replenishes pool without user request", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 2,
      keepaliveIntervalMs: 0,
      autoRespawn: true,
      respawnInitialBackoffMs: 25,
      respawnMaxBackoffMs: 100,
      respawnJitterRatio: 0,
      respawnMaxConsecutiveFailures: 3
    });

    const procs: FaultInjectableAgyAcpProcess[] = [];
    let sessionSeq = 0;

    setAgyAcpSpawnerForTests(() => {
      const spawnIdx = procs.length + 1;
      const proc = new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          sessionSeq += 1;
          p.replySuccess(msg.id, {
            sessionId: `ses_sigkill_${spawnIdx}_${sessionSeq}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
          p.replySuccess(msg.id, { stopReason: "end_turn" });
        }
      });
      procs.push(proc);
      return proc;
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
    });

    const beforeCrash = getAgyAcpDaemonStatus();
    expect(beforeCrash.state).toBe("ready");
    expect(beforeCrash.restartCount).toBe(0);
    expect(beforeCrash.pid).toBe(procs[0]!.pid);

    // Inject unexpected SIGKILL while idle.
    procs[0]!.crashWithSignal("SIGKILL");

    const rightAfterCrash = getAgyAcpDaemonStatus();
    expect(["restarting", "stopped"]).toContain(rightAfterCrash.state);
    expect(rightAfterCrash.readyCount).toBe(0);

    // Without issuing any user request, daemon must auto-respawn and replenish pool back to 2.
    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("ready");
      expect(s.readyCount).toBe(2);
      expect(s.restartCount).toBeGreaterThanOrEqual(1);
    }, { timeout: 2_000 });

    const recovered = getAgyAcpDaemonStatus();
    expect(procs).toHaveLength(2);
    expect(recovered.pid).toBe(procs[1]!.pid);
    expect(recovered.generation).toBeGreaterThan(beforeCrash.generation);
    expect(recovered.lastRestartRecoveryMs).toEqual(expect.any(Number));

    // Subsequent user call immediately hits the auto-recovered warm pool (no 3rd spawn).
    const res = await callAgyAcpStructuredAttempt(makeAttempt());
    expect(procs).toHaveLength(2);
    expect(res.acquireMeta?.poolHit).toBe(true);
    expect(res.acquireMeta?.sessionId).toMatch(/^ses_sigkill_2_/);
  });

  it("rejects in-flight call cleanly on mid-request crash and recovers for subsequent calls, and trips circuit breaker after repeated init failures", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 1,
      keepaliveIntervalMs: 0,
      autoRespawn: true,
      respawnInitialBackoffMs: 15,
      respawnMaxBackoffMs: 60,
      respawnJitterRatio: 0,
      respawnMaxConsecutiveFailures: 3
    });

    let spawnCount = 0;
    let failInitUntilSpawn = 0;
    const spawnTimestamps: number[] = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const current = spawnCount;
      spawnTimestamps.push(performance.now());
      return new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          if (current <= failInitUntilSpawn) {
            p.replyError(msg.id, -32000, "simulated boot failure");
            return;
          }
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, {
            sessionId: `ses_mid_${current}_${msg.id}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          if (current === 1) {
            setTimeout(() => p.crashWithSignal("SIGKILL"), 15);
            return;
          }
          p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
          p.replySuccess(msg.id, { stopReason: "end_turn" });
        }
      });
    });

    // Crash mid-request on spawn 1 -> rejects cleanly and auto-respawns spawn 2.
    await expect(callAgyAcpStructuredAttempt(makeAttempt())).rejects.toThrow(/agy acp/);
    expect(getAgyAcpDaemonStatus().activeSessionCount).toBe(0);

    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("ready");
      expect(spawnCount).toBe(2);
    }, { timeout: 2_000 });

    const recoveredRes = await callAgyAcpStructuredAttempt(makeAttempt());
    expect(JSON.parse(recoveredRes.content).ok).toBe(true);

    // Now test circuit breaker: force next 5 spawns to fail initialize.
    shutdownAgyAcpDaemon();
    spawnCount = 0;
    spawnTimestamps.length = 0;
    failInitUntilSpawn = 10;

    expect(await warmupAgyAcpDaemon()).toBe(false);

    // Wait for auto-respawn attempts to exhaust respawnMaxConsecutiveFailures (3) and stop in degraded state.
    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("degraded");
      expect(s.consecutiveFailures).toBeGreaterThanOrEqual(3);
    }, { timeout: 2_000 });

    const degradedSpawnCount = spawnCount;
    await new Promise((r) => setTimeout(r, 120));
    // Circuit breaker must halt infinite respawn loop once degraded.
    expect(spawnCount).toBe(degradedSpawnCount);
  });

  it("handles stdout EOF (without exit) and stdin EPIPE / stdout error without unhandled rejections and auto-respawns", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 2,
      keepaliveIntervalMs: 0,
      autoRespawn: true,
      respawnInitialBackoffMs: 15,
      respawnMaxBackoffMs: 50,
      respawnJitterRatio: 0
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const procs: FaultInjectableAgyAcpProcess[] = [];
      let sessionSeq = 0;
      let holdPrompt = false;

      setAgyAcpSpawnerForTests(() => {
        const proc = new FaultInjectableAgyAcpProcess((msg, p) => {
          if (msg.id === undefined) return;
          if (msg.method === "initialize") {
            p.replySuccess(msg.id, { protocolVersion: 1 });
          } else if (msg.method === "session/new") {
            sessionSeq += 1;
            p.replySuccess(msg.id, {
              sessionId: `ses_pipe_${procs.length}_${sessionSeq}`,
              models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
            });
          } else if (msg.method === "session/set_model" || msg.method === "session/close") {
            p.replySuccess(msg.id, {});
          } else if (msg.method === "session/prompt") {
            if (holdPrompt) return;
            const sid = String(msg.params?.sessionId ?? "");
            p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
            p.replySuccess(msg.id, { stopReason: "end_turn" });
          }
        });
        procs.push(proc);
        return proc;
      });

      expect(await warmupAgyAcpDaemon()).toBe(true);
      await vi.waitFor(() => {
        expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
      });

      // Fault 1: abrupt stdout EOF while a request is in-flight (no exit event fired first).
      holdPrompt = true;
      const inFlightEof = callAgyAcpStructuredAttempt(makeAttempt({ prompt: "eof_inflight" }));
      await vi.waitFor(() => {
        expect(getAgyAcpDaemonStatus().activeSessionCount).toBe(1);
      });
      procs[0]!.triggerStdoutEof();
      await expect(inFlightEof).rejects.toThrow(/agy acp/);
      expect(procs[0]!.killCount).toBeGreaterThanOrEqual(1);

      // Must auto-respawn spawn #2 cleanly.
      holdPrompt = false;
      await vi.waitFor(() => {
        const s = getAgyAcpDaemonStatus();
        expect(s.state).toBe("ready");
        expect(s.readyCount).toBe(2);
        expect(procs).toHaveLength(2);
      }, { timeout: 2_000 });

      // Fault 2: stdin EPIPE while idle -> must tear down & auto-respawn spawn #3.
      procs[1]!.triggerStdinEpipe();
      await vi.waitFor(() => {
        const s = getAgyAcpDaemonStatus();
        expect(s.state).toBe("ready");
        expect(s.readyCount).toBe(2);
        expect(procs).toHaveLength(3);
      }, { timeout: 2_000 });

      // Fault 3: stdout error event -> must tear down & auto-respawn spawn #4.
      procs[2]!.triggerStdoutError("ECONNRESET");
      await vi.waitFor(() => {
        const s = getAgyAcpDaemonStatus();
        expect(s.state).toBe("ready");
        expect(procs).toHaveLength(4);
      }, { timeout: 2_000 });

      const healthyRes = await callAgyAcpStructuredAttempt(makeAttempt({ prompt: "after_pipe_faults" }));
      expect(JSON.parse(healthyRes.content).ok).toBe(true);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("isolates per-request timeout and AbortSignal cancellation without poisoning sibling requests or resident daemon", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 3,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    let spawnCount = 0;
    let sessionSeq = 0;
    const cancelledIds: string[] = [];
    const closedIds: string[] = [];
    const promptToSession = new Map<string, string>();

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      return new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) {
          if (msg.method === "session/cancel" && typeof msg.params?.sessionId === "string") {
            cancelledIds.push(msg.params.sessionId);
          }
          return;
        }
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          sessionSeq += 1;
          p.replySuccess(msg.id, {
            sessionId: `ses_iso_${sessionSeq}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/close") {
          if (typeof msg.params?.sessionId === "string") {
            closedIds.push(msg.params.sessionId);
          }
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          const text = String(((msg.params?.prompt as Array<{ text?: string }>) ?? [])[0]?.text ?? "");
          if (text.includes("HANG_TIMEOUT")) {
            promptToSession.set("TIMEOUT", sid);
            // Never replies -> triggers timeoutMs.
            return;
          }
          if (text.includes("HANG_ABORT")) {
            promptToSession.set("ABORT", sid);
            // Never replies -> triggers AbortSignal.
            return;
          }
          promptToSession.set("HEALTHY", sid);
          setTimeout(() => {
            p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid, tag: "HEALTHY" }));
            p.replySuccess(msg.id!, { stopReason: "end_turn" });
          }, 80);
        }
      });
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(3);
    });
    const initialGen = getAgyAcpDaemonStatus().generation;

    const abortController = new AbortController();
    const timeoutCall = callAgyAcpStructuredAttempt(makeAttempt({ prompt: "HANG_TIMEOUT", timeoutMs: 1_000 }));
    const abortCall = callAgyAcpStructuredAttempt(makeAttempt({
      prompt: "HANG_ABORT",
      signal: abortController.signal,
      timeoutMs: 5_000
    }));
    const healthyCall = callAgyAcpStructuredAttempt(makeAttempt({ prompt: "HEALTHY", timeoutMs: 5_000 }));

    setTimeout(() => abortController.abort(), 30);

    await expect(abortCall).rejects.toSatisfy((err: unknown) => isOperationCancelled(err));
    const healthyRes = await healthyCall;
    expect(JSON.parse(healthyRes.content).tag).toBe("HEALTHY");
    await expect(timeoutCall).rejects.toThrow(/请求超时/);

    const abortSid = promptToSession.get("ABORT")!;
    const timeoutSid = promptToSession.get("TIMEOUT")!;
    const healthySid = promptToSession.get("HEALTHY")!;

    expect(cancelledIds).toContain(abortSid);
    expect(cancelledIds).toContain(timeoutSid);
    expect(cancelledIds).not.toContain(healthySid);

    await vi.waitFor(() => {
      expect(closedIds).toContain(abortSid);
      expect(closedIds).toContain(timeoutSid);
      expect(closedIds).toContain(healthySid);
    });

    // Daemon must remain healthy on exact same generation with zero respawn.
    const status = getAgyAcpDaemonStatus();
    expect(spawnCount).toBe(1);
    expect(status.state).toBe("ready");
    expect(status.generation).toBe(initialGen);
    expect(status.restartCount).toBe(0);
    expect(status.activeSessionCount).toBe(0);
  });

  it("evicts and closes TTL-expired pooled slots via keepalive sweep, replenishes fresh slots, and never hands out stale sessions", async () => {
    let fakeNow = 2_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);

    configureAgyAcpPoolForTests({
      poolSize: 2,
      sessionTtlMs: 10_000,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    let sessionSeq = 0;
    const closedIds: string[] = [];

    setAgyAcpSpawnerForTests(() => new FaultInjectableAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        sessionSeq += 1;
        p.replySuccess(msg.id, {
          sessionId: `ses_ttl_${sessionSeq}`,
          models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
        });
      } else if (msg.method === "session/set_model") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/close") {
        if (typeof msg.params?.sessionId === "string") {
          closedIds.push(msg.params.sessionId);
        }
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
        p.replySuccess(msg.id, { stopReason: "end_turn" });
      }
    }));

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
    });
    expect(closedIds).toEqual([]);

    // Advance past 10s TTL and invoke keepalive health check sweep.
    fakeNow += 10_001;
    expect(runAgyAcpHealthCheck()).toBe(true);

    await vi.waitFor(() => {
      expect(closedIds).toContain("ses_ttl_1");
      expect(closedIds).toContain("ses_ttl_2");
      expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
    });
    expect(getAgyAcpDaemonStatus().ttlEvictions).toBeGreaterThanOrEqual(2);
    expect(getAgyAcpDaemonStatus().lastHealthCheckAt).toBe(fakeNow);

    // Advance past TTL again WITHOUT running keepalive sweep: acquire must discard stale slots & never return them.
    fakeNow += 10_001;
    const res = await callAgyAcpStructuredAttempt(makeAttempt());
    const usedSid = (JSON.parse(res.content) as { sid: string }).sid;
    expect(["ses_ttl_1", "ses_ttl_2", "ses_ttl_3", "ses_ttl_4"]).not.toContain(usedSid);
    expect(res.acquireMeta?.poolHit).toBe(false);
    expect(closedIds).toContain("ses_ttl_3");
    expect(closedIds).toContain("ses_ttl_4");
    expect(getAgyAcpDaemonStatus().ttlEvictions).toBeGreaterThanOrEqual(4);
  });

  it("closes all pooled and in-flight sessions on graceful shutdown, kills child, and suppresses respawn even if exit fires afterward", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 3,
      keepaliveIntervalMs: 20,
      autoRespawn: true,
      respawnInitialBackoffMs: 15,
      respawnMaxBackoffMs: 50,
      respawnJitterRatio: 0
    });

    let spawnCount = 0;
    let sessionSeq = 0;
    const closedIds: string[] = [];
    const spawnedProcs: FaultInjectableAgyAcpProcess[] = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const proc = new FaultInjectableAgyAcpProcess(
        (msg, p) => {
          if (msg.id === undefined) return;
          if (msg.method === "initialize") {
            p.replySuccess(msg.id, { protocolVersion: 1 });
          } else if (msg.method === "session/new") {
            sessionSeq += 1;
            p.replySuccess(msg.id, {
              sessionId: `ses_shut_${sessionSeq}`,
              models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
            });
          } else if (msg.method === "session/set_model") {
            p.replySuccess(msg.id, {});
          } else if (msg.method === "session/close") {
            if (typeof msg.params?.sessionId === "string") {
              closedIds.push(msg.params.sessionId);
            }
            p.replySuccess(msg.id, {});
          } else if (msg.method === "session/prompt") {
            // Keep request in-flight during shutdown.
          }
        },
        { emitExitOnKillDelayMs: 10 }
      );
      spawnedProcs.push(proc);
      return proc;
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(3);
    });

    // Take 1 slot into active in-flight prompt while 2+ remain pooled/replenishing.
    const inFlightCall = callAgyAcpStructuredAttempt(makeAttempt({ prompt: "in_flight_before_shutdown" }));
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().activeSessionCount).toBe(1);
    });
    // Wait for replenish so pool has ready slots alongside the active session.
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBeGreaterThanOrEqual(2);
    });

    const totalCreatedBeforeShutdown = sessionSeq;
    shutdownAgyAcpDaemon();

    await expect(inFlightCall).rejects.toThrow(/守护进程已关闭|agy acp/);
    expect(spawnedProcs[0]!.killCount).toBe(1);

    // Every pooled + active session must have received a best-effort session/close before kill.
    for (let i = 1; i <= totalCreatedBeforeShutdown; i += 1) {
      expect(closedIds).toContain(`ses_shut_${i}`);
    }

    // Wait well past emitExitOnKillDelayMs + respawnInitialBackoffMs + keepaliveIntervalMs.
    await new Promise((r) => setTimeout(r, 120));

    // Zero respawn and zero timer leaks after explicit shutdown.
    expect(spawnCount).toBe(1);
    const status = getAgyAcpDaemonStatus();
    expect(status.state).toBe("stopped");
    expect(status.pid).toBeNull();
    expect(status.readyCount).toBe(0);
    expect(status.activeSessionCount).toBe(0);
    expect(status.inFlightReplenishCount).toBe(0);
  });

  it("strips all 5 polluted host env vars (case-insensitively) from buildSanitizedAgyAcpEnv and spawned child options.env", async () => {
    expect([...AGY_ACP_STRIPPED_ENV_KEYS].sort()).toEqual([
      "AGY_ACP_FORCE_FILE_STORAGE",
      "GEMINI_HOME",
      "SSH_CLIENT",
      "SSH_CONNECTION",
      "SSH_TTY"
    ]);

    const sourceEnv: NodeJS.ProcessEnv = {
      PATH: "C:\\Windows\\System32",
      LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
      USERPROFILE: "C:\\Users\\Test",
      SystemRoot: "C:\\Windows",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      SSH_CONNECTION: "127.0.0.1 1234 127.0.0.1 22",
      SSH_CLIENT: "127.0.0.1 1234 22",
      SSH_TTY: "/dev/pts/0",
      GEMINI_HOME: "C:\\Users\\Test\\.t3\\fake",
      // Mixed/lower case Windows variants
      ssh_connection: "127.0.0.1 0 127.0.0.1 0",
      gemini_home: "C:\\lower\\gemini",
      Agy_Acp_Force_File_Storage: "true"
    };

    const sanitized = buildSanitizedAgyAcpEnv(sourceEnv);
    const sanitizedUpperKeys = new Set(Object.keys(sanitized).map((k) => k.toUpperCase()));
    for (const forbidden of AGY_ACP_STRIPPED_ENV_KEYS) {
      expect(sanitizedUpperKeys.has(forbidden)).toBe(false);
    }
    expect(sanitized.PATH).toBe("C:\\Windows\\System32");
    expect(sanitized.LOCALAPPDATA).toBe("C:\\Users\\Test\\AppData\\Local");
    expect(sanitized.USERPROFILE).toBe("C:\\Users\\Test");
    expect(sanitized.SystemRoot).toBe("C:\\Windows");
    // Must not mutate sourceEnv.
    expect(sourceEnv.AGY_ACP_FORCE_FILE_STORAGE).toBe("1");

    // Verify spawner actually receives sanitized options.env when process.env is polluted.
    const savedVars: Record<string, string | undefined> = {};
    const pollutedValues: Record<string, string> = {
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      SSH_CLIENT: "127.0.0.1 0 0",
      SSH_TTY: "/dev/pts/9",
      GEMINI_HOME: "C:\\polluted\\gemini"
    };
    for (const key of Object.keys(pollutedValues)) {
      savedVars[key] = process.env[key];
      process.env[key] = pollutedValues[key];
    }

    let capturedOptions: AgyAcpSpawnOptions | undefined;
    try {
      const spawner: AgyAcpSpawner = (_cmd, _args, options) => {
        capturedOptions = options;
        return new FaultInjectableAgyAcpProcess((msg, p) => {
          if (msg.id === undefined) return;
          if (msg.method === "initialize") {
            p.replySuccess(msg.id, { protocolVersion: 1 });
          } else if (msg.method === "session/new") {
            p.replySuccess(msg.id, { sessionId: `ses_env_${msg.id}`, models: { availableModels: TEST_MODELS } });
          } else if (msg.method === "session/set_model" || msg.method === "session/close") {
            p.replySuccess(msg.id, {});
          }
        });
      };
      setAgyAcpSpawnerForTests(spawner);
      expect(await warmupAgyAcpDaemon()).toBe(true);
    } finally {
      for (const [key, prev] of Object.entries(savedVars)) {
        if (prev === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prev;
        }
      }
    }

    expect(capturedOptions).toBeDefined();
    expect(capturedOptions!.env).toBeDefined();
    const spawnedUpperKeys = new Set(Object.keys(capturedOptions!.env).map((k) => k.toUpperCase()));
    for (const forbidden of AGY_ACP_STRIPPED_ENV_KEYS) {
      expect(spawnedUpperKeys.has(forbidden)).toBe(false);
    }
    expect(spawnedUpperKeys.has("PATH")).toBe(true);
    if (process.platform === "win32") {
      expect(spawnedUpperKeys.has("USERPROFILE")).toBe(true);
    }
  });

  it("reports accurate telemetry metrics across warmup, active bursts, hits/misses, latency stats, and restarts", async () => {
    const cfg = configureAgyAcpPoolForTests({
      poolSize: 2,
      maxConcurrentReplenish: 1,
      keepaliveIntervalMs: 0,
      autoRespawn: true,
      respawnInitialBackoffMs: 15,
      respawnJitterRatio: 0
    });
    expect(getAgyAcpPoolConfig().poolSize).toBe(2);
    expect(cfg.poolSize).toBe(2);

    const initial = getAgyAcpDaemonStatus();
    expect(initial.state).toBe("stopped");
    expect(initial.pid).toBeNull();
    expect(initial.readyCount).toBe(0);
    expect(initial.activeSessionCount).toBe(0);
    expect(initial.poolHits).toBe(0);
    expect(initial.poolMisses).toBe(0);
    expect(initial.hitRate).toBe(0);
    expect(initial.restartCount).toBe(0);
    expect(initial.totalRequests).toBe(0);

    const procs: FaultInjectableAgyAcpProcess[] = [];
    let sessionSeq = 0;
    const slotModels = ["gemini-4-neon-low", "claude-sonnet-5-5-low"];
    const releaseResolvers: Array<() => void> = [];

    setAgyAcpSpawnerForTests(() => {
      const proc = new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          const idx = sessionSeq;
          sessionSeq += 1;
          p.replySuccess(msg.id, {
            sessionId: `ses_tel_${sessionSeq}`,
            models: { availableModels: TEST_MODELS, currentModelId: slotModels[idx] ?? "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          const promptId = msg.id;
          releaseResolvers.push(() => {
            p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
            p.replySuccess(promptId, { stopReason: "end_turn" });
          });
        }
      });
      procs.push(proc);
      return proc;
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
    });

    const warmed = getAgyAcpDaemonStatus();
    expect(warmed.state).toBe("ready");
    expect(warmed.pid).toBe(procs[0]!.pid);
    expect(warmed.targetSize).toBe(2);
    expect(warmed.readyCount).toBe(2);
    expect(warmed.lastWarmupMs).toEqual(expect.any(Number));
    expect(warmed.availableModels.length).toBe(TEST_MODELS.length);

    // Fire 3 concurrent requests: 1 exact match hit, 1 model-switch hit, 1 cold miss.
    const c1 = callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-low" }));
    const c2 = callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-high" }));
    const c3 = callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-medium" }));

    await vi.waitFor(() => {
      expect(releaseResolvers).toHaveLength(3);
    });
    expect(getAgyAcpDaemonStatus().activeSessionCount).toBe(3);

    for (const release of releaseResolvers) release();
    await Promise.all([c1, c2, c3]);

    const afterCalls = getAgyAcpDaemonStatus();
    expect(afterCalls.activeSessionCount).toBe(0);
    expect(afterCalls.totalRequests).toBe(3);
    expect(afterCalls.poolHits).toBe(2);
    expect(afterCalls.poolExactModelHits).toBe(1);
    expect(afterCalls.poolModelSwitchHits).toBe(1);
    expect(afterCalls.poolMisses).toBe(1);
    expect(afterCalls.hitRate).toBeCloseTo(2 / 3, 4);
    expect(afterCalls.latency.warmAcquireMs).toBeDefined();
    expect(afterCalls.latency.coldAcquireMs).toBeDefined();
    expect(afterCalls.latency.warmFirstContentMs).toBeDefined();
    expect(afterCalls.latency.coldFirstContentMs).toBeDefined();

    // Trigger crash & verify restartCount + generation advance.
    const genBefore = afterCalls.generation;
    procs[0]!.crashWithCode(137);
    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("ready");
      expect(s.restartCount).toBe(1);
      expect(s.generation).toBeGreaterThan(genBefore);
    }, { timeout: 2_000 });
  });

  it("enforces maxConcurrentReplenish bound during 4-slot warmup and achieves 100% hit rate on 4-way burst", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 4,
      maxConcurrentReplenish: 2,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    let sessionSeq = 0;
    let activeNewCalls = 0;
    let peakConcurrentNewCalls = 0;

    setAgyAcpSpawnerForTests(() => new FaultInjectableAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        activeNewCalls += 1;
        peakConcurrentNewCalls = Math.max(peakConcurrentNewCalls, activeNewCalls);
        const id = msg.id;
        sessionSeq += 1;
        const sid = `ses_bound_${sessionSeq}`;
        setTimeout(() => {
          activeNewCalls -= 1;
          p.replySuccess(id, {
            sessionId: sid,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        }, 20);
      } else if (msg.method === "session/set_model" || msg.method === "session/close") {
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
        p.replySuccess(msg.id, { stopReason: "end_turn" });
      }
    }));

    expect(await warmupAgyAcpDaemon()).toBe(true);
    expect(getAgyAcpDaemonStatus().readyCount).toBe(4);
    expect(peakConcurrentNewCalls).toBe(2);

    const results = await Promise.all([1, 2, 3, 4].map((i) =>
      callAgyAcpStructuredAttempt(makeAttempt({ prompt: `BURST4_${i}` }))
    ));
    expect(results.every((r) => r.acquireMeta?.poolHit === true)).toBe(true);
    expect(new Set(results.map((r) => r.acquireMeta?.sessionId)).size).toBe(4);
    expect(getAgyAcpDaemonStatus().hitRate).toBe(1);
  });

  it("closes leaked session when an aborted cold session/new replies late", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 1,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    const closedIds: string[] = [];
    let pendingSessionNewReply: (() => void) | null = null;

    setAgyAcpSpawnerForTests(() => new FaultInjectableAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        const rpcId = msg.id;
        pendingSessionNewReply = () => {
          p.replySuccess(rpcId, {
            sessionId: "ses_late_orphan_1",
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        };
      } else if (msg.method === "session/close") {
        if (typeof msg.params?.sessionId === "string") {
          closedIds.push(msg.params.sessionId);
        }
        p.replySuccess(msg.id, {});
      }
    }));

    const controller = new AbortController();
    const abortedCall = callAgyAcpStructuredAttempt(makeAttempt({ signal: controller.signal }));
    await vi.waitFor(() => {
      expect(pendingSessionNewReply).not.toBeNull();
    });

    controller.abort();
    await expect(abortedCall).rejects.toSatisfy((err: unknown) => isOperationCancelled(err));

    // Simulate agy.exe finishing session/new after caller already aborted.
    pendingSessionNewReply!();

    await vi.waitFor(() => {
      expect(closedIds).toContain("ses_late_orphan_1");
    });
  });

  it("automatically sweeps TTL-expired slots via periodic keepalive interval and detects silent dead child", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 2,
      sessionTtlMs: 60,
      keepaliveIntervalMs: 25,
      autoRespawn: true,
      respawnInitialBackoffMs: 15,
      respawnJitterRatio: 0
    });

    let sessionSeq = 0;
    const closedIds: string[] = [];
    const procs: FaultInjectableAgyAcpProcess[] = [];

    setAgyAcpSpawnerForTests(() => {
      const proc = new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          sessionSeq += 1;
          p.replySuccess(msg.id, {
            sessionId: `ses_ka_${procs.length}_${sessionSeq}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/close") {
          if (typeof msg.params?.sessionId === "string") {
            closedIds.push(msg.params.sessionId);
          }
          p.replySuccess(msg.id, {});
        }
      });
      procs.push(proc);
      return proc;
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    expect(getAgyAcpDaemonStatus().readyCount).toBe(2);

    // Periodic keepalive interval (25ms) should automatically evict TTL-expired (60ms) slots and replenish.
    await vi.waitFor(() => {
      expect(closedIds).toContain("ses_ka_1_1");
      expect(closedIds).toContain("ses_ka_1_2");
      expect(getAgyAcpDaemonStatus().ttlEvictions).toBeGreaterThanOrEqual(2);
      expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
    }, { timeout: 2_000 });

    // Simulate silent dead child (exitCode set without emitting exit event): keepalive detects & respawns.
    procs[0]!.exitCode = 1;
    await vi.waitFor(() => {
      expect(procs).toHaveLength(2);
      expect(getAgyAcpDaemonStatus().state).toBe("ready");
      expect(getAgyAcpDaemonStatus().restartCount).toBeGreaterThanOrEqual(1);
    }, { timeout: 2_000 });
  });

  it("closes in-flight replenishing session (mid session/set_model) during graceful shutdown", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 2,
      maxConcurrentReplenish: 1,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    let sessionSeq = 0;
    let holdReplenishSetModel = false;
    let stuckReplenishSid = "";
    const closedIds: string[] = [];

    setAgyAcpSpawnerForTests(() => new FaultInjectableAgyAcpProcess((msg, p) => {
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        p.replySuccess(msg.id, { protocolVersion: 1 });
      } else if (msg.method === "session/new") {
        sessionSeq += 1;
        p.replySuccess(msg.id, {
          sessionId: `ses_inflight_rep_${sessionSeq}`,
          models: { availableModels: TEST_MODELS, currentModelId: "claude-sonnet-5-5-low" }
        });
      } else if (msg.method === "session/set_model") {
        const sid = String(msg.params?.sessionId ?? "");
        if (holdReplenishSetModel) {
          stuckReplenishSid = sid;
          return;
        }
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/close") {
        if (typeof msg.params?.sessionId === "string") {
          closedIds.push(msg.params.sessionId);
        }
        p.replySuccess(msg.id, {});
      } else if (msg.method === "session/prompt") {
        const sid = String(msg.params?.sessionId ?? "");
        p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
        p.replySuccess(msg.id, { stopReason: "end_turn" });
      }
    }));

    expect(await warmupAgyAcpDaemon()).toBe(true);
    // Run 1 call to set lastUsedModelId = "gemini-4-neon-low" (differs from default claude-sonnet-5-5-low),
    // which forces background replenish to call session/set_model.
    await callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-low" }));
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().readyCount).toBe(2);
    });

    // Now hold session/set_model on the next background replenish, take 1 slot, and wait for replenish to stall mid-set_model.
    holdReplenishSetModel = true;
    await callAgyAcpStructuredAttempt(makeAttempt({ model: "gemini-4-neon-low" }));
    await vi.waitFor(() => {
      expect(stuckReplenishSid).not.toBe("");
      expect(getAgyAcpDaemonStatus().inFlightReplenishCount).toBeGreaterThanOrEqual(1);
    });

    shutdownAgyAcpDaemon();
    expect(closedIds).toContain(stuckReplenishSid);
    expect(getAgyAcpDaemonStatus().inFlightReplenishCount).toBe(0);
    expect(getAgyAcpDaemonStatus().state).toBe("stopped");
  });

  it("applies exponential backoff on repeated crashes and allows clean recovery after degraded state", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 1,
      keepaliveIntervalMs: 0,
      autoRespawn: true,
      respawnInitialBackoffMs: 25,
      respawnMaxBackoffMs: 120,
      respawnJitterRatio: 0,
      respawnMaxConsecutiveFailures: 3
    });

    let spawnCount = 0;
    let shouldFailInit = true;
    const spawnTimes: number[] = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      spawnTimes.push(performance.now());
      return new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          if (shouldFailInit) {
            p.replyError(msg.id, -32000, "boot error");
            return;
          }
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, {
            sessionId: `ses_deg_${spawnCount}_${msg.id}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
          p.replySuccess(msg.id, { stopReason: "end_turn" });
        }
      });
    });

    expect(await warmupAgyAcpDaemon()).toBe(false);
    await vi.waitFor(() => {
      expect(getAgyAcpDaemonStatus().state).toBe("degraded");
    }, { timeout: 2_000 });

    // Initial attempt + 3 respawn attempts with backoff (25ms, 50ms, 100ms).
    expect(spawnTimes.length).toBe(4);
    const gap1 = spawnTimes[1]! - spawnTimes[0]!;
    const gap2 = spawnTimes[2]! - spawnTimes[1]!;
    const gap3 = spawnTimes[3]! - spawnTimes[2]!;
    expect(gap2).toBeGreaterThan(gap1 * 1.2);
    expect(gap3).toBeGreaterThan(gap2 * 1.2);

    // Once underlying issue resolves, explicit user call resets circuit breaker and recovers to ready.
    shouldFailInit = false;
    const res = await callAgyAcpStructuredAttempt(makeAttempt());
    expect(JSON.parse(res.content).ok).toBe(true);
    const recovered = getAgyAcpDaemonStatus();
    expect(recovered.state).toBe("ready");
    expect(recovered.consecutiveFailures).toBe(0);
    expect(recovered.lastError).toBeNull();
  });

  it("clamps HENGZHUN_AGY_POOL_SIZE env bounds safely when test overrides are cleared", () => {
    const prevSize = process.env.HENGZHUN_AGY_POOL_SIZE;
    try {
      configureAgyAcpPoolForTests(null);

      process.env.HENGZHUN_AGY_POOL_SIZE = "0";
      expect(getAgyAcpPoolConfig().poolSize).toBe(1);

      process.env.HENGZHUN_AGY_POOL_SIZE = "99";
      expect(getAgyAcpPoolConfig().poolSize).toBe(8);

      process.env.HENGZHUN_AGY_POOL_SIZE = "not-a-number";
      expect(getAgyAcpPoolConfig().poolSize).toBe(3);

      process.env.HENGZHUN_AGY_POOL_SIZE = "4";
      expect(getAgyAcpPoolConfig().poolSize).toBe(4);
    } finally {
      if (prevSize === undefined) {
        delete process.env.HENGZHUN_AGY_POOL_SIZE;
      } else {
        process.env.HENGZHUN_AGY_POOL_SIZE = prevSize;
      }
    }
  });

  it("detects hung/deadlocked daemon via application-level liveness probe and auto-respawns a healthy replacement", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 1,
      keepaliveIntervalMs: 0,
      healthProbeTimeoutMs: 60,
      autoRespawn: true,
      respawnInitialBackoffMs: 15,
      respawnMaxBackoffMs: 40,
      respawnJitterRatio: 0
    });

    let spawnCount = 0;
    let freezeFirstProcess = false;
    const procs: FaultInjectableAgyAcpProcess[] = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const myIndex = spawnCount;
      const proc = new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (myIndex === 1 && freezeFirstProcess) {
          // Simulate hung/deadlocked process: PID alive & pipes open, but RPC never replies.
          return;
        }
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, {
            sessionId: `ses_probe_${myIndex}_${msg.id}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        } else if (msg.method === "session/prompt") {
          const sid = String(msg.params?.sessionId ?? "");
          p.emitSessionUpdate(sid, "agent_message_chunk", JSON.stringify({ ok: true, sid }));
          p.replySuccess(msg.id, { stopReason: "end_turn" });
        }
      });
      procs.push(proc);
      return proc;
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    expect(await probeAgyAcpDaemonLiveness()).toBe(true);
    expect(getAgyAcpDaemonStatus().lastProbeOk).toBe(true);
    expect(getAgyAcpDaemonStatus().authDir).toBe(AGY_ACP_AUTH_DIR);

    // Now freeze process #1 and trigger application-level liveness probe.
    freezeFirstProcess = true;
    const probeOk = await probeAgyAcpDaemonLiveness(50);
    expect(probeOk).toBe(false);
    expect(procs[0]!.killed).toBe(true);

    // Supervisor must automatically respawn healthy process #2 and refill pool.
    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("ready");
      expect(s.readyCount).toBe(1);
      expect(spawnCount).toBe(2);
    }, { timeout: 2_000 });

    const res = await callAgyAcpStructuredAttempt(makeAttempt());
    expect(JSON.parse(res.content).ok).toBe(true);
  });

  it("auto-recovers from degraded circuit-breaker state via low-frequency recovery probe", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 1,
      keepaliveIntervalMs: 0,
      degradedProbeIntervalMs: 45,
      autoRespawn: true,
      respawnInitialBackoffMs: 10,
      respawnMaxBackoffMs: 25,
      respawnMaxConsecutiveFailures: 2,
      respawnJitterRatio: 0
    });

    let shouldFailInit = true;
    let spawnCount = 0;

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      return new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          if (shouldFailInit) {
            p.replyError(msg.id, -32000, "temporary outage");
            return;
          }
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, {
            sessionId: `ses_lowfreq_${spawnCount}_${msg.id}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        }
      });
    });

    expect(await warmupAgyAcpDaemon()).toBe(false);
    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("degraded");
      expect(s.nextDegradedProbeAt).not.toBeNull();
    }, { timeout: 2_000 });

    // Underlying service comes back online without manual user intervention.
    shouldFailInit = false;

    await vi.waitFor(() => {
      const s = getAgyAcpDaemonStatus();
      expect(s.state).toBe("ready");
      expect(s.readyCount).toBe(1);
      expect(s.degradedProbeCount).toBeGreaterThanOrEqual(1);
      expect(s.nextDegradedProbeAt).toBeNull();
    }, { timeout: 2_000 });
  });

  it("supports one-click restartAgyAcpDaemon and graceful shutdown returning killedPid", async () => {
    configureAgyAcpPoolForTests({
      poolSize: 2,
      keepaliveIntervalMs: 0,
      autoRespawn: true
    });

    let spawnCount = 0;
    const procs: FaultInjectableAgyAcpProcess[] = [];

    setAgyAcpSpawnerForTests(() => {
      spawnCount += 1;
      const idx = spawnCount;
      const proc = new FaultInjectableAgyAcpProcess((msg, p) => {
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          p.replySuccess(msg.id, { protocolVersion: 1 });
        } else if (msg.method === "session/new") {
          p.replySuccess(msg.id, {
            sessionId: `ses_rst_${idx}_${msg.id}`,
            models: { availableModels: TEST_MODELS, currentModelId: "gemini-4-neon-low" }
          });
        } else if (msg.method === "session/set_model" || msg.method === "session/close") {
          p.replySuccess(msg.id, {});
        }
      }, { emitExitOnKillDelayMs: 5 });
      procs.push(proc);
      return proc;
    });

    expect(await warmupAgyAcpDaemon()).toBe(true);
    const firstPid = getAgyAcpDaemonStatus().pid;
    expect(firstPid).not.toBeNull();

    const restarted = await restartAgyAcpDaemon();
    expect(restarted.state).toBe("ready");
    expect(restarted.readyCount).toBe(2);
    expect(restarted.pid).not.toBe(firstPid);
    expect(procs[0]!.killed).toBe(true);
    expect(spawnCount).toBe(2);

    const secondPid = restarted.pid;
    const shutdownResult = await shutdownAgyAcpDaemonGracefully({ timeoutMs: 300 });
    expect(shutdownResult.stopped).toBe(true);
    expect(shutdownResult.killedPid).toBe(secondPid);
    expect(procs[1]!.killed).toBe(true);
    expect(getAgyAcpDaemonStatus().state).toBe("stopped");
  });
});
