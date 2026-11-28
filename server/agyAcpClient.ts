import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { TeacherReasoningEffort } from "../shared/types.js";
import { OperationCancelledError } from "./systemLog.js";

export interface AgyAcpAvailableModel {
  modelId: string;
  name?: string;
}

export interface AgyAcpChildProcess {
  stdin: NodeJS.WritableStream | null;
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  killed?: boolean;
  exitCode?: number | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  once?(event: string, listener: (...args: unknown[]) => void): this;
}

export interface AgyAcpSpawnOptions {
  cwd: string;
  stdio: ["pipe", "pipe", "pipe"];
  shell: false;
  windowsHide: true;
  env: NodeJS.ProcessEnv;
}

export type AgyAcpSpawner = (
  command: string,
  args: string[],
  options: AgyAcpSpawnOptions
) => AgyAcpChildProcess;

export interface AgyAcpStreamProgress {
  phase: "headers" | "thinking" | "streaming";
  headersMs?: number;
  firstContentMs?: number;
  reasoningChars: number;
  outputChars: number;
}

export interface AgyAcpStructuredAttemptParams {
  model: string;
  reasoningEffort?: TeacherReasoningEffort;
  system: string;
  staticPrefixText?: string;
  staticPrefixImages?: Array<{ mimeType: string; base64: string; label?: string; detail?: "low" | "high" | "auto" }>;
  prompt: string;
  images?: Array<{ mimeType: string; base64: string; label?: string; detail?: "low" | "high" | "auto" }>;
  validationCorrection?: string;
  schemaName: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
  onProgress?: (progress: AgyAcpStreamProgress) => void;
  timeoutMs: number;
}

export interface AgyAcpStructuredAttemptResult {
  content: string;
  reasoningContent: string;
  finishReason: "stop" | "length";
  durationMs: number;
  responseHeadersMs?: number;
  firstContentMs?: number;
  streamDurationMs?: number;
  streamEventCount?: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
    cachedPromptTokens?: number;
  };
  resolvedModel: string;
}

interface StandbySession {
  sessionId: string;
  modelId?: string;
  createdAt: number;
  generation: number;
}

interface PendingRpc {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
  cleanupAbort?: () => void;
}

interface SessionAccumulator {
  textParts: string[];
  thoughtParts: string[];
  outputChars: number;
  reasoningChars: number;
  eventCount: number;
  startedAt: number;
  firstEventMs?: number;
  firstContentMs?: number;
  onProgress?: (progress: AgyAcpStreamProgress) => void;
}

const AGY_ACP_ARGS = [
  "acp",
  "--stdio",
  "--dangerously-skip-permissions",
  "--disable-telemetry",
  "--include-default-customizations=false",
  // Grading only needs its own prompts and images, without the interactive AGY profile.
  "--gemini-dir",
  path.join(os.homedir(), ".hengzhun-agy")
];
const INITIALIZE_TIMEOUT_MS = 20_000;
const SESSION_CLOSE_TIMEOUT_MS = 2_000;
const STANDBY_SESSION_TTL_MS = 5 * 60_000;

let customSpawnerForTests: AgyAcpSpawner | null = null;
let daemonChild: AgyAcpChildProcess | null = null;
let readyPromise: Promise<void> | null = null;
let warmupPromise: Promise<boolean> | null = null;
let nextRpcId = 1;
let availableModels: AgyAcpAvailableModel[] = [];
let daemonGeneration = 0;
let standbySession: StandbySession | null = null;
let standbyReplenishPromise: Promise<StandbySession | null> | null = null;
let standbyReplenishTimer: NodeJS.Timeout | null = null;
let inFlightStandbySessionId: string | null = null;
let lastUsedModelId: string | undefined;

const pendingRequests = new Map<number, PendingRpc>();
const activeSessions = new Map<string, SessionAccumulator>();

function resolveAgyBinary(): string {
  const configured = process.env.HENGZHUN_AGY_BIN?.trim();
  if (configured) return configured;
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    if (localAppData) {
      const candidate = path.join(localAppData, "agy", "bin", "agy.exe");
      if (existsSync(candidate)) return candidate;
    }
  }
  return "agy";
}

const STRIPPED_AGY_SPAWN_ENV_KEYS = new Set([
  "AGY_ACP_FORCE_FILE_STORAGE",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
  "GEMINI_HOME"
]);

export function buildAgyAcpSpawnEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (STRIPPED_AGY_SPAWN_ENV_KEYS.has(key.toUpperCase())) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

const defaultSpawner: AgyAcpSpawner = (command, args, options) => {
  return spawn(command, args, options);
};

export function setAgyAcpSpawnerForTests(spawner: AgyAcpSpawner | null): void {
  shutdownAgyAcpDaemon();
  customSpawnerForTests = spawner;
}

function formatSpawnError(error: Error, binary: string): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT") {
    return new Error(`未找到本地 agy CLI 可执行文件（${binary}），请确认已安装并登录 Antigravity CLI，或通过 HENGZHUN_AGY_BIN 指定路径`);
  }
  return new Error(`启动 agy acp 常驻进程失败：${error.message}`);
}

function rejectAllPending(error: Error): void {
  for (const [id, pending] of pendingRequests.entries()) {
    pendingRequests.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.cleanupAbort?.();
    pending.reject(error);
  }
}

function clearStandbyReplenishTimer(): void {
  if (standbyReplenishTimer) {
    clearTimeout(standbyReplenishTimer);
    standbyReplenishTimer = null;
  }
}

function writeCloseSessionBestEffort(sessionId: string | null | undefined): void {
  if (!sessionId || !isDaemonAlive()) return;
  try {
    writeJsonLine({
      jsonrpc: "2.0",
      id: nextRpcId++,
      method: "session/close",
      params: { sessionId }
    });
  } catch {
    // Ignore write failures during shutdown teardown.
  }
}

function closeSessionInBackground(sessionId: string): void {
  if (!sessionId || !isDaemonAlive()) return;
  void sendRpc("session/close", { sessionId }, { timeoutMs: SESSION_CLOSE_TIMEOUT_MS }).catch(() => undefined);
}

function resetDaemonState(reasonError: Error): void {
  const currentChild = daemonChild;
  daemonGeneration += 1;
  clearStandbyReplenishTimer();
  standbySession = null;
  standbyReplenishPromise = null;
  inFlightStandbySessionId = null;
  lastUsedModelId = undefined;
  daemonChild = null;
  readyPromise = null;
  warmupPromise = null;
  activeSessions.clear();
  rejectAllPending(reasonError);
  if (currentChild && !currentChild.killed && currentChild.exitCode == null) {
    try {
      currentChild.kill();
    } catch {
      // Ignore cleanup failures during teardown.
    }
  }
}

export function shutdownAgyAcpDaemon(): void {
  const currentChild = daemonChild;
  const standbyIdToClose = standbySession?.sessionId;
  const inFlightIdToClose = inFlightStandbySessionId;
  writeCloseSessionBestEffort(standbyIdToClose);
  if (inFlightIdToClose && inFlightIdToClose !== standbyIdToClose) {
    writeCloseSessionBestEffort(inFlightIdToClose);
  }
  daemonGeneration += 1;
  clearStandbyReplenishTimer();
  standbySession = null;
  standbyReplenishPromise = null;
  inFlightStandbySessionId = null;
  lastUsedModelId = undefined;
  daemonChild = null;
  readyPromise = null;
  warmupPromise = null;
  availableModels = [];
  activeSessions.clear();
  rejectAllPending(new Error("agy acp 守护进程已关闭"));
  if (currentChild && !currentChild.killed) {
    try {
      currentChild.kill();
    } catch {
      // Ignore kill errors during shutdown.
    }
  }
}

function isStdinWritable(stdin: NodeJS.WritableStream | null | undefined): stdin is NodeJS.WritableStream {
  return Boolean(stdin && stdin.writable && !(stdin as { destroyed?: boolean }).destroyed);
}

function writeJsonLine(payload: Record<string, unknown>): void {
  const stdin = daemonChild?.stdin;
  if (!isStdinWritable(stdin)) {
    throw new Error("agy acp 进程已断开，无法写入请求");
  }
  stdin.write(`${JSON.stringify(payload)}\n`);
}

function sendNotification(method: string, params: Record<string, unknown>): void {
  const stdin = daemonChild?.stdin;
  if (!isStdinWritable(stdin)) return;
  try {
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  } catch {
    // Best-effort cancellation notification.
  }
}

function extractChunkText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!content || typeof content !== "object") return "";
  const text = (content as { text?: unknown }).text;
  return typeof text === "string" ? text : "";
}

function handleSessionUpdateNotification(params: unknown): void {
  if (!params || typeof params !== "object") return;
  const typed = params as { sessionId?: unknown; update?: unknown };
  const sessionId = typeof typed.sessionId === "string" ? typed.sessionId : "";
  if (!sessionId) return;
  const accumulator = activeSessions.get(sessionId);
  if (!accumulator) return;
  const update = typed.update as { sessionUpdate?: unknown; content?: unknown } | undefined;
  if (!update || typeof update !== "object") return;
  const chunkText = extractChunkText(update.content);
  if (!chunkText) return;
  if (update.sessionUpdate === "agent_message_chunk") {
    const elapsedMs = Math.max(0, Math.round(performance.now() - accumulator.startedAt));
    if (accumulator.firstEventMs === undefined) {
      accumulator.firstEventMs = elapsedMs;
    }
    if (accumulator.firstContentMs === undefined) {
      accumulator.firstContentMs = elapsedMs;
    }
    accumulator.textParts.push(chunkText);
    accumulator.outputChars += chunkText.length;
    accumulator.eventCount += 1;
    accumulator.onProgress?.({
      phase: "streaming",
      headersMs: accumulator.firstEventMs,
      firstContentMs: accumulator.firstContentMs,
      reasoningChars: accumulator.reasoningChars,
      outputChars: accumulator.outputChars
    });
  } else if (update.sessionUpdate === "agent_thought_chunk") {
    const elapsedMs = Math.max(0, Math.round(performance.now() - accumulator.startedAt));
    if (accumulator.firstEventMs === undefined) {
      accumulator.firstEventMs = elapsedMs;
    }
    accumulator.thoughtParts.push(chunkText);
    accumulator.reasoningChars += chunkText.length;
    accumulator.eventCount += 1;
    accumulator.onProgress?.({
      phase: accumulator.outputChars > 0 ? "streaming" : "thinking",
      headersMs: accumulator.firstEventMs,
      ...(accumulator.firstContentMs !== undefined ? { firstContentMs: accumulator.firstContentMs } : {}),
      reasoningChars: accumulator.reasoningChars,
      outputChars: accumulator.outputChars
    });
  }
}

function handleRpcLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    message = parsed as Record<string, unknown>;
  } catch {
    // Ignore non-JSON diagnostic lines emitted on stdout.
    return;
  }

  const hasId = typeof message.id === "number" || typeof message.id === "string";
  const hasMethod = typeof message.method === "string";

  if (hasId && !hasMethod) {
    const id = typeof message.id === "number" ? message.id : Number(message.id);
    const pending = pendingRequests.get(id);
    if (!pending) return;
    pendingRequests.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.cleanupAbort?.();
    if (message.error && typeof message.error === "object") {
      const errObj = message.error as { code?: unknown; message?: unknown };
      const msg = typeof errObj.message === "string" ? errObj.message : JSON.stringify(message.error);
      const code = errObj.code !== undefined ? ` (${String(errObj.code)})` : "";
      pending.reject(new Error(`agy acp ${pending.method} 失败${code}: ${msg}`));
      return;
    }
    pending.resolve(message.result);
    return;
  }

  if (hasId && hasMethod) {
    // Reject unexpected server-to-client requests so the headless daemon never stalls.
    try {
      writeJsonLine({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32601,
          message: "Client does not support interactive requests in headless mode"
        }
      });
    } catch {
      // Ignore write failures if pipe is closing.
    }
    return;
  }

  if (message.method === "session/update") {
    handleSessionUpdateNotification(message.params);
  }
}

function sendRpc(
  method: string,
  params: Record<string, unknown>,
  options: { timeoutMs: number; signal?: AbortSignal; onAbort?: () => void; onTimeout?: () => void }
): Promise<unknown> {
  if (options.signal?.aborted) {
    options.onAbort?.();
    return Promise.reject(new OperationCancelledError());
  }
  const id = nextRpcId;
  nextRpcId += 1;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (handler: () => void) => {
      if (settled) return;
      settled = true;
      pendingRequests.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      handler();
    };

    const onSignalAbort = () => {
      finish(() => {
        options.onAbort?.();
        reject(new OperationCancelledError());
      });
    };

    const pending: PendingRpc = {
      method,
      resolve: (value) => finish(() => resolve(value)),
      reject: (error) => finish(() => reject(error)),
      ...(options.signal ? {
        cleanupAbort: () => options.signal?.removeEventListener("abort", onSignalAbort)
      } : {})
    };

    if (options.timeoutMs > 0) {
      pending.timer = setTimeout(() => {
        finish(() => {
          options.onTimeout?.();
          reject(new Error(`agy acp 请求超时（${method}，>${options.timeoutMs}ms）`));
        });
      }, options.timeoutMs);
      pending.timer.unref?.();
    }

    if (options.signal) {
      options.signal.addEventListener("abort", onSignalAbort, { once: true });
    }

    pendingRequests.set(id, pending);
    try {
      writeJsonLine({ jsonrpc: "2.0", id, method, params });
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

function attachChildStreams(child: AgyAcpChildProcess, binary: string): void {
  child.stdin?.on("error", (error: Error) => {
    if (daemonChild !== child) return;
    resetDaemonState(new Error(`agy acp stdin 管道错误：${error.message}`));
  });

  if (child.stdout) {
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
      buffer += text;
      while (true) {
        const newlineIndex = buffer.indexOf("\n");
        if (newlineIndex < 0) break;
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        handleRpcLine(line);
      }
    });
    child.stdout.on("end", () => {
      const trailing = buffer + decoder.end();
      buffer = "";
      if (trailing.trim()) handleRpcLine(trailing);
    });
    child.stdout.on("error", (error: Error) => {
      if (daemonChild !== child) return;
      resetDaemonState(new Error(`agy acp stdout 管道错误：${error.message}`));
    });
  }

  // Drain stderr without buffering secrets or base64 payloads.
  child.stderr?.on("data", () => undefined);
  child.stderr?.on("error", () => undefined);

  child.on("error", (error) => {
    if (daemonChild !== child) return;
    resetDaemonState(formatSpawnError(error, binary));
  });

  child.on("exit", (code, signal) => {
    if (daemonChild !== child) return;
    const detail = signal ? `signal=${signal}` : `code=${code ?? "unknown"}`;
    resetDaemonState(new Error(`agy acp 进程已断开（${detail}）`));
  });
}

function isDaemonAlive(): boolean {
  return Boolean(
    daemonChild
    && !daemonChild.killed
    && daemonChild.exitCode == null
    && isStdinWritable(daemonChild.stdin)
  );
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new OperationCancelledError());
  }
  if (!signal && !(timeoutMs && timeoutMs > 0)) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new OperationCancelledError());
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`agy acp 请求超时（initialize，>${timeoutMs}ms）`));
      }, timeoutMs);
      timer.unref?.();
    }
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      }
    );
  });
}

function startDaemonInitialization(): Promise<void> {
  if (readyPromise && isDaemonAlive()) {
    return readyPromise;
  }

  const startPromise = (async () => {
    const binary = resolveAgyBinary();
    const spawner = customSpawnerForTests ?? defaultSpawner;
    let spawned: AgyAcpChildProcess;
    try {
      spawned = spawner(binary, AGY_ACP_ARGS, {
        cwd: os.tmpdir(),
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        env: buildAgyAcpSpawnEnv()
      });
    } catch (error) {
      throw formatSpawnError(error instanceof Error ? error : new Error(String(error)), binary);
    }

    daemonChild = spawned;
    attachChildStreams(spawned, binary);

    // Keep global daemon initialization decoupled from any individual caller's AbortSignal/timeout.
    await sendRpc(
      "initialize",
      { protocolVersion: 1, clientCapabilities: {} },
      { timeoutMs: INITIALIZE_TIMEOUT_MS }
    );
  })().catch((error) => {
    if (readyPromise === startPromise) {
      resetDaemonState(error instanceof Error ? error : new Error(String(error)));
    }
    throw error;
  });

  // Prevent unhandled rejections if every waiter aborts before initialization fails.
  startPromise.catch(() => undefined);
  readyPromise = startPromise;
  return startPromise;
}

async function ensureReady(signal?: AbortSignal, timeoutMs = INITIALIZE_TIMEOUT_MS): Promise<void> {
  if (signal?.aborted) throw new OperationCancelledError();
  const sharedReady = startDaemonInitialization();
  const callerTimeout = Math.max(1_000, Math.min(timeoutMs, INITIALIZE_TIMEOUT_MS));
  await raceWithAbort(sharedReady, signal, callerTimeout);
}

function updateAvailableModelsFromSession(sessionResult: unknown): void {
  if (!sessionResult || typeof sessionResult !== "object") return;
  const models = (sessionResult as { models?: { availableModels?: unknown } }).models?.availableModels;
  if (!Array.isArray(models)) return;
  const parsed: AgyAcpAvailableModel[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const modelId = (item as { modelId?: unknown }).modelId;
    if (typeof modelId !== "string" || !modelId.trim()) continue;
    const name = (item as { name?: unknown }).name;
    parsed.push({
      modelId: modelId.trim(),
      ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {})
    });
  }
  if (parsed.length > 0) {
    availableModels = parsed;
  }
}

function extractCurrentModelId(sessionResult: unknown): string | undefined {
  if (!sessionResult || typeof sessionResult !== "object") return undefined;
  const current = (sessionResult as { models?: { currentModelId?: unknown } }).models?.currentModelId;
  return typeof current === "string" && current.trim() ? current.trim() : undefined;
}

function isStandbySessionFresh(candidate: StandbySession | null): boolean {
  return Boolean(
    candidate
    && candidate.generation === daemonGeneration
    && isDaemonAlive()
    && Date.now() - candidate.createdAt <= STANDBY_SESSION_TTL_MS
  );
}

function takeFreshStandbySession(): StandbySession | null {
  const candidate = standbySession;
  if (!candidate) return null;
  standbySession = null;

  if (candidate.generation !== daemonGeneration || !isDaemonAlive()) {
    return null;
  }
  if (Date.now() - candidate.createdAt > STANDBY_SESSION_TTL_MS) {
    closeSessionInBackground(candidate.sessionId);
    return null;
  }
  return candidate;
}

function replenishStandbySession(preferredModel?: string): Promise<StandbySession | null> {
  if (!isDaemonAlive()) {
    return Promise.resolve(null);
  }
  const existing = standbySession;
  if (existing) {
    if (isStandbySessionFresh(existing)) {
      return Promise.resolve(existing);
    }
    standbySession = null;
    if (existing.generation === daemonGeneration) {
      closeSessionInBackground(existing.sessionId);
    }
  }
  if (standbyReplenishPromise) {
    return standbyReplenishPromise;
  }

  const generation = daemonGeneration;
  let run: Promise<StandbySession | null> | null = null;
  run = (async (): Promise<StandbySession | null> => {
    let createdSessionId = "";
    try {
      const sessionResult = await sendRpc(
        "session/new",
        { cwd: os.tmpdir(), mcpServers: [] },
        { timeoutMs: INITIALIZE_TIMEOUT_MS }
      );
      updateAvailableModelsFromSession(sessionResult);
      createdSessionId = typeof (sessionResult as { sessionId?: unknown } | null)?.sessionId === "string"
        ? (sessionResult as { sessionId: string }).sessionId
        : "";
      if (!createdSessionId) {
        return null;
      }
      if (generation !== daemonGeneration || !isDaemonAlive()) {
        return null;
      }

      inFlightStandbySessionId = createdSessionId;
      let currentModelId = extractCurrentModelId(sessionResult);
      const targetModel = preferredModel?.trim() || lastUsedModelId?.trim() || undefined;
      if (targetModel && currentModelId !== targetModel) {
        await sendRpc(
          "session/set_model",
          { sessionId: createdSessionId, modelId: targetModel },
          { timeoutMs: INITIALIZE_TIMEOUT_MS }
        );
        currentModelId = targetModel;
      }

      inFlightStandbySessionId = null;
      if (generation !== daemonGeneration || !isDaemonAlive()) {
        return null;
      }

      const fresh: StandbySession = {
        sessionId: createdSessionId,
        ...(currentModelId ? { modelId: currentModelId } : {}),
        createdAt: Date.now(),
        generation
      };
      const previous = standbySession;
      if (previous && previous.sessionId !== fresh.sessionId && previous.generation === daemonGeneration) {
        closeSessionInBackground(previous.sessionId);
      }
      standbySession = fresh;
      return fresh;
    } catch (error) {
      inFlightStandbySessionId = null;
      if (createdSessionId && generation === daemonGeneration && isDaemonAlive()) {
        closeSessionInBackground(createdSessionId);
      }
      throw error;
    } finally {
      if (standbyReplenishPromise === run) {
        standbyReplenishPromise = null;
      }
    }
  })();

  run.catch(() => undefined);
  standbyReplenishPromise = run;
  return run;
}

function scheduleStandbyReplenish(preferredModel?: string): void {
  if (!isDaemonAlive()) return;
  if (isStandbySessionFresh(standbySession)) return;
  if (standbyReplenishPromise || standbyReplenishTimer) return;
  const generation = daemonGeneration;
  standbyReplenishTimer = setTimeout(() => {
    standbyReplenishTimer = null;
    if (generation !== daemonGeneration || !isDaemonAlive()) return;
    void replenishStandbySession(lastUsedModelId ?? preferredModel).catch(() => undefined);
  }, 0);
  standbyReplenishTimer.unref?.();
}

export async function warmupAgyAcpDaemon(): Promise<boolean> {
  if (isStandbySessionFresh(standbySession)) {
    return true;
  }
  if (warmupPromise) {
    return warmupPromise;
  }
  let run: Promise<boolean> | null = null;
  run = (async () => {
    try {
      await ensureReady(undefined, INITIALIZE_TIMEOUT_MS);
      await replenishStandbySession(lastUsedModelId);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[agy-acp] 后台预热常驻进程失败，将在首次请求时按需拉起: ${message}`);
      return false;
    } finally {
      if (warmupPromise === run) {
        warmupPromise = null;
      }
    }
  })();
  warmupPromise = run;
  return run;
}

export function resolveAgyAcpModelId(
  requestedModel: string,
  reasoningEffort: TeacherReasoningEffort | undefined,
  models: ReadonlyArray<AgyAcpAvailableModel> = availableModels
): string {
  const requested = requestedModel.trim();
  if (!requested) return requested;

  const availableSet = new Set(models.map((item) => item.modelId));
  if (availableSet.has(requested)) {
    return requested;
  }

  if (reasoningEffort) {
    const candidate = `${requested}-${reasoningEffort}`;
    if (availableSet.has(candidate)) {
      return candidate;
    }
  }

  if (availableSet.has(`${requested}-low`)) {
    return `${requested}-low`;
  }
  return requested;
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function matchesJsonType(value: unknown, expectedType: string): boolean {
  const actual = jsonTypeOf(value);
  if (expectedType === "integer") {
    return typeof value === "number" && Number.isInteger(value);
  }
  return actual === expectedType;
}

function deepJsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepJsonEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA);
    const keysB = Object.keys(recB);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => Object.prototype.hasOwnProperty.call(recB, key) && deepJsonEqual(recA[key], recB[key]));
  }
  return false;
}

function resolveSchemaRef(
  schema: Record<string, unknown>,
  rootSchema: Record<string, unknown>
): Record<string, unknown> {
  const ref = schema.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/")) return schema;
  const parts = ref.slice(2).split("/").map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = rootSchema;
  for (const part of parts) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return schema;
    current = (current as Record<string, unknown>)[part];
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) return schema;
  return current as Record<string, unknown>;
}

function validateSchemaNode(
  value: unknown,
  rawSchema: Record<string, unknown>,
  rootSchema: Record<string, unknown>,
  pathLabel: string
): string[] {
  const schema = resolveSchemaRef(rawSchema, rootSchema);
  const violations: string[] = [];

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const branchMatched = schema.anyOf.some((branch) => (
      branch && typeof branch === "object" && !Array.isArray(branch)
      && validateSchemaNode(value, branch as Record<string, unknown>, rootSchema, pathLabel).length === 0
    ));
    if (!branchMatched) {
      violations.push(`${pathLabel} 不符合 anyOf 任一候选结构`);
    }
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const matchedCount = schema.oneOf.filter((branch) => (
      branch && typeof branch === "object" && !Array.isArray(branch)
      && validateSchemaNode(value, branch as Record<string, unknown>, rootSchema, pathLabel).length === 0
    )).length;
    if (matchedCount !== 1) {
      violations.push(`${pathLabel} 必须严格匹配 oneOf 中的唯一结构（当前匹配 ${matchedCount} 个）`);
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (branch && typeof branch === "object" && !Array.isArray(branch)) {
        violations.push(...validateSchemaNode(value, branch as Record<string, unknown>, rootSchema, pathLabel));
      }
    }
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type)
      ? schema.type.filter((item): item is string => typeof item === "string")
      : typeof schema.type === "string"
        ? [schema.type]
        : [];
    if (allowedTypes.length > 0 && !allowedTypes.some((t) => matchesJsonType(value, t))) {
      violations.push(`${pathLabel} 类型应为 ${allowedTypes.join("|")}，实际为 ${jsonTypeOf(value)}`);
      return violations;
    }
  }

  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    if (!deepJsonEqual(value, schema.const)) {
      violations.push(`${pathLabel} 必须等于常量 ${JSON.stringify(schema.const)}`);
    }
  }

  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((candidate) => deepJsonEqual(value, candidate));
    if (!matched) {
      violations.push(`${pathLabel} 不在允许枚举值 [${schema.enum.map((item) => JSON.stringify(item)).join(", ")}] 内`);
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      violations.push(`${pathLabel} 不能小于 ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      violations.push(`${pathLabel} 不能大于 ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      violations.push(`${pathLabel} 元素数量至少为 ${schema.minItems}，实际为 ${value.length}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      violations.push(`${pathLabel} 元素数量最多为 ${schema.maxItems}，实际为 ${value.length}`);
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      const itemSchema = schema.items as Record<string, unknown>;
      for (let i = 0; i < value.length; i += 1) {
        violations.push(...validateSchemaNode(value[i], itemSchema, rootSchema, `${pathLabel}[${i}]`));
      }
    }
  } else if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const properties = (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties))
      ? schema.properties as Record<string, Record<string, unknown>>
      : {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !Object.prototype.hasOwnProperty.call(obj, reqKey)) {
          violations.push(`${pathLabel} 缺少必填字段 ${reqKey}`);
        }
      }
    }
    for (const [key, propValue] of Object.entries(obj)) {
      const propSchema = properties[key];
      if (propSchema && typeof propSchema === "object" && !Array.isArray(propSchema)) {
        violations.push(...validateSchemaNode(propValue, propSchema, rootSchema, `${pathLabel}.${key}`));
      } else if (schema.additionalProperties === false) {
        violations.push(`${pathLabel} 包含未在 Schema 中定义的额外字段 ${key}`);
      } else if (
        schema.additionalProperties
        && typeof schema.additionalProperties === "object"
        && !Array.isArray(schema.additionalProperties)
      ) {
        violations.push(
          ...validateSchemaNode(
            propValue,
            schema.additionalProperties as Record<string, unknown>,
            rootSchema,
            `${pathLabel}.${key}`
          )
        );
      }
    }
  }

  return violations;
}

export function validateStrictJsonSchema(
  value: unknown,
  schema: Record<string, unknown>,
  pathLabel = "$"
): string[] {
  return validateSchemaNode(value, schema, schema, pathLabel);
}

function buildPromptBlocks(params: AgyAcpStructuredAttemptParams): Array<Record<string, unknown>> {
  const header = [
    "[HEADLESS STRUCTURED API MODE - STRICT RULES]",
    "1. You are acting strictly as a headless structured JSON API endpoint.",
    "2. DO NOT call any external tools, shell commands, file operations, MCP tools, or subagents.",
    "3. DO NOT include persona commentary, conversational filler, explanations, or markdown code fences.",
    "4. Output ONLY one valid raw JSON object conforming strictly to the provided JSON Schema."
  ].join("\n");

  const blocks: Array<Record<string, unknown>> = [];
  const pushImages = (images: Array<{ mimeType: string; base64: string; label?: string }> | undefined) => {
    for (const image of images ?? []) {
      if (image.label) {
        blocks.push({ type: "text", text: image.label });
      }
      const cleanBase64 = image.base64.replace(/^data:[^;]+;base64,/i, "");
      blocks.push({
        type: "image",
        mimeType: image.mimeType,
        data: cleanBase64
      });
    }
  };

  if (params.staticPrefixText?.trim() || (params.staticPrefixImages?.length ?? 0) > 0) {
    const prefixText = [
      header,
      "",
      "[SYSTEM PROMPT]",
      params.system,
      "",
      `[STRICT JSON SCHEMA (${params.schemaName})]`,
      JSON.stringify(params.schema),
      ...(params.staticPrefixText?.trim() ? ["", "[STATIC CONTEXT]", params.staticPrefixText] : [])
    ].join("\n");
    blocks.push({ type: "text", text: prefixText });
    pushImages(params.staticPrefixImages);
    blocks.push({ type: "text", text: `[USER PROMPT]\n${params.prompt}` });
  } else {
    const promptText = [
      header,
      "",
      "[SYSTEM PROMPT]",
      params.system,
      "",
      `[STRICT JSON SCHEMA (${params.schemaName})]`,
      JSON.stringify(params.schema),
      "",
      "[USER PROMPT]",
      params.prompt
    ].join("\n");
    blocks.push({ type: "text", text: promptText });
  }

  pushImages(params.images);

  if (params.validationCorrection?.trim()) {
    blocks.push({ type: "text", text: params.validationCorrection.trim() });
  }
  return blocks;
}

function firstFiniteNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
}

function mapAcpUsage(rawUsage: unknown): AgyAcpStructuredAttemptResult["usage"] | undefined {
  if (!rawUsage || typeof rawUsage !== "object") return undefined;
  const usage = rawUsage as {
    inputTokens?: unknown;
    outputTokens?: unknown;
    thoughtTokens?: unknown;
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    reasoning_tokens?: unknown;
    cachedReadTokens?: unknown;
    cachedInputTokens?: unknown;
    cacheReadInputTokens?: unknown;
    cachedPromptTokens?: unknown;
    cache_read_input_tokens?: unknown;
    cachedTokens?: unknown;
    cached_tokens?: unknown;
    prompt_cache_hit_tokens?: unknown;
    inputTokensDetails?: { cachedTokens?: unknown; cached_tokens?: unknown } | null;
    input_tokens_details?: { cachedTokens?: unknown; cached_tokens?: unknown } | null;
    prompt_tokens_details?: { cached_tokens?: unknown; cachedTokens?: unknown } | null;
  };
  const promptTokens = firstFiniteNumber(usage.inputTokens, usage.prompt_tokens);
  const completionTokens = firstFiniteNumber(usage.outputTokens, usage.completion_tokens);
  const reasoningTokens = firstFiniteNumber(usage.thoughtTokens, usage.reasoning_tokens);
  const cachedPromptTokens = firstFiniteNumber(
    usage.cachedReadTokens,
    usage.cachedInputTokens,
    usage.cacheReadInputTokens,
    usage.cachedPromptTokens,
    usage.cache_read_input_tokens,
    usage.cachedTokens,
    usage.cached_tokens,
    usage.prompt_cache_hit_tokens,
    usage.inputTokensDetails?.cachedTokens,
    usage.inputTokensDetails?.cached_tokens,
    usage.input_tokens_details?.cachedTokens,
    usage.input_tokens_details?.cached_tokens,
    usage.prompt_tokens_details?.cached_tokens,
    usage.prompt_tokens_details?.cachedTokens
  );
  if (
    promptTokens === undefined
    && completionTokens === undefined
    && reasoningTokens === undefined
    && cachedPromptTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {})
  };
}

export async function callAgyAcpStructuredAttempt(
  params: AgyAcpStructuredAttemptParams
): Promise<AgyAcpStructuredAttemptResult> {
  if (params.signal?.aborted) {
    throw new OperationCancelledError();
  }
  const startedAt = performance.now();
  const timeoutMs = Math.max(1_000, params.timeoutMs);

  await ensureReady(params.signal, timeoutMs);

  let sessionId = "";
  let standbyModelId: string | undefined;
  let usedStandby = false;

  const standby = takeFreshStandbySession();
  if (standby) {
    sessionId = standby.sessionId;
    standbyModelId = standby.modelId;
    usedStandby = true;
  } else {
    const sessionResult = await sendRpc(
      "session/new",
      { cwd: os.tmpdir(), mcpServers: [] },
      { timeoutMs, signal: params.signal }
    );
    updateAvailableModelsFromSession(sessionResult);

    sessionId = typeof (sessionResult as { sessionId?: unknown } | null)?.sessionId === "string"
      ? (sessionResult as { sessionId: string }).sessionId
      : "";
    if (!sessionId) {
      throw new Error("agy acp session/new 未返回有效 sessionId");
    }
  }

  const resolvedModel = resolveAgyAcpModelId(params.model, params.reasoningEffort, availableModels);
  lastUsedModelId = resolvedModel;

  const accumulator: SessionAccumulator = {
    textParts: [],
    thoughtParts: [],
    outputChars: 0,
    reasoningChars: 0,
    eventCount: 0,
    startedAt,
    onProgress: params.onProgress
  };
  activeSessions.set(sessionId, accumulator);

  const sendCancel = () => {
    sendNotification("session/cancel", { sessionId });
  };

  try {
    if (usedStandby) {
      scheduleStandbyReplenish(resolvedModel);
    }

    if (!usedStandby || standbyModelId !== resolvedModel) {
      await sendRpc(
        "session/set_model",
        { sessionId, modelId: resolvedModel },
        { timeoutMs, signal: params.signal, onAbort: sendCancel, onTimeout: sendCancel }
      );
    }

    const promptBlocks = buildPromptBlocks(params);
    const remainingBudgetMs = Math.max(1_000, Math.round(timeoutMs - (performance.now() - startedAt)));
    const promptResult = await sendRpc(
      "session/prompt",
      { sessionId, prompt: promptBlocks },
      {
        timeoutMs: params.onProgress ? 0 : remainingBudgetMs,
        signal: params.signal,
        onAbort: sendCancel,
        onTimeout: sendCancel
      }
    ) as { stopReason?: unknown; usage?: unknown } | null;

    const stopReason = typeof promptResult?.stopReason === "string" ? promptResult.stopReason : "end_turn";
    if (stopReason === "cancelled") {
      throw new OperationCancelledError();
    }

    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const finishReason: "stop" | "length" = stopReason === "max_tokens" ? "length" : "stop";
    const usage = mapAcpUsage(promptResult?.usage);
    const streamStartMs = accumulator.firstContentMs ?? accumulator.firstEventMs;
    const streamDurationMs = streamStartMs !== undefined ? Math.max(0, durationMs - streamStartMs) : undefined;

    if (!params.signal?.aborted) {
      scheduleStandbyReplenish(resolvedModel);
    }

    return {
      content: accumulator.textParts.join(""),
      reasoningContent: accumulator.thoughtParts.join(""),
      finishReason,
      durationMs,
      ...(accumulator.firstEventMs !== undefined ? { responseHeadersMs: accumulator.firstEventMs } : {}),
      ...(accumulator.firstContentMs !== undefined ? { firstContentMs: accumulator.firstContentMs } : {}),
      ...(streamDurationMs !== undefined ? { streamDurationMs } : {}),
      ...(accumulator.eventCount > 0 ? { streamEventCount: accumulator.eventCount } : {}),
      ...(usage ? { usage } : {}),
      resolvedModel
    };
  } finally {
    activeSessions.delete(sessionId);
    closeSessionInBackground(sessionId);
  }
}
