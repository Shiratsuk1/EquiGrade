import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  ActiveOperation,
  LiveModelStreamTelemetry,
  ModelCallHistoryEntry,
  SystemLogEntry,
  SystemLogLevel,
  SystemLogSnapshot,
  SystemLogStatus,
  SystemLogStreamEvent
} from "../shared/types.js";
import { atomicRenameWithRetry } from "./jsonFileCache.js";
import { redactSecrets, redactSecretsDeep } from "./secretRedaction.js";

const maxEntries = 1000;
const maxCapturedOperations = 100;
const persistedLogPath = path.join(
  process.env.APP_DATA_DIR?.trim() ? path.resolve(process.env.APP_DATA_DIR) : path.resolve(".data"),
  "system-log.jsonl"
);
const isTestRuntime = process.env.NODE_ENV === "test"
  || process.env.VITEST === "1"
  || process.env.VITEST === "true"
  || process.argv.some((argument) => /vitest/i.test(argument));
const persistLogs = !isTestRuntime || process.env.HENGZHUN_PERSIST_SYSTEM_LOGS === "1";
const activeOperations = new Map<string, ActiveOperation>();
const operationControllers = new Map<string, AbortController>();
const cancelledOperationIds = new Set<string>();
const closedOperationIds = new Set<string>();
const modelCallsByOperation = new Map<string, ModelCallHistoryEntry[]>();
const activeModelStreams = new Map<string, LiveModelStreamTelemetry>();
const streamListeners = new Set<(event: SystemLogStreamEvent) => void>();
let persistenceQueue: Promise<void> = Promise.resolve();
let persistedLineCount = 0;

function rememberBoundedId(set: Set<string>, id: string): void {
  set.delete(id);
  set.add(id);
  if (set.size > maxEntries) {
    const oldestId = set.values().next().value;
    if (oldestId) set.delete(oldestId);
  }
}

function sortedActiveOperations(): ActiveOperation[] {
  return [...activeOperations.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function broadcastStreamEvent(event: SystemLogStreamEvent): void {
  if (streamListeners.size === 0) return;
  for (const listener of streamListeners) {
    try {
      listener(event);
    } catch {
      // A failing observer must never interfere with core grading or logging.
    }
  }
}

export function subscribeSystemLogStream(listener: (event: SystemLogStreamEvent) => void): () => void {
  streamListeners.add(listener);
  return () => {
    streamListeners.delete(listener);
  };
}

export function publishModelStreamTelemetry(telemetry: LiveModelStreamTelemetry): void {
  const snapshot = { ...telemetry };
  if (snapshot.phase === "completed" || snapshot.phase === "failed") {
    activeModelStreams.delete(snapshot.callId);
  } else {
    activeModelStreams.set(snapshot.callId, snapshot);
  }
  broadcastStreamEvent({
    kind: "model_stream",
    telemetry: snapshot,
    serverTime: new Date().toISOString()
  });
}

export function getActiveModelStreams(): LiveModelStreamTelemetry[] {
  return [...activeModelStreams.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export class OperationCancelledError extends Error {
  constructor(message = "任务已被用户强制停止") {
    super(message);
    this.name = "OperationCancelledError";
  }
}

export function isOperationCancelled(error: unknown): boolean {
  return error instanceof OperationCancelledError
    || (error instanceof Error && error.name === "OperationCancelledError");
}

function isModelCallEntry(entry: SystemLogEntry): entry is ModelCallHistoryEntry {
  return entry.scope === "model" && entry.step === "model_call" && entry.details?.kind === "model_call";
}

function isSystemLogEntry(value: unknown): value is SystemLogEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Partial<SystemLogEntry>;
  return typeof entry.id === "string"
    && typeof entry.operationId === "string"
    && typeof entry.timestamp === "string"
    && typeof entry.level === "string"
    && typeof entry.status === "string"
    && typeof entry.scope === "string"
    && typeof entry.step === "string"
    && typeof entry.message === "string";
}

function loadPersistedEntries(): SystemLogEntry[] {
  if (!persistLogs) return [];
  try {
    const lines = readFileSync(persistedLogPath, "utf8");
    const loaded = lines.split(/\r?\n/).flatMap((line) => {
      if (!line.trim()) return [];
      try {
        const entry = JSON.parse(line) as unknown;
        return isSystemLogEntry(entry) && !isModelCallEntry(entry) ? [entry] : [];
      } catch {
        return [];
      }
    });
    persistedLineCount = loaded.length;
    return loaded.slice(-maxEntries);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // A damaged or inaccessible log must not prevent the grading service from starting.
      persistedLineCount = 0;
    }
    return [];
  }
}

const entries: SystemLogEntry[] = loadPersistedEntries();

function enqueuePersistedEntry(entry: SystemLogEntry) {
  if (!persistLogs || isModelCallEntry(entry)) return;
  persistenceQueue = persistenceQueue.then(async () => {
    await mkdir(path.dirname(persistedLogPath), { recursive: true });
    if (persistedLineCount >= maxEntries * 2) {
      const compacted = entries.filter((candidate) => !isModelCallEntry(candidate)).slice(-maxEntries);
      const temporary = `${persistedLogPath}.${crypto.randomUUID()}.tmp`;
      try {
        await writeFile(temporary, compacted.map((candidate) => JSON.stringify(candidate)).join("\n") + (compacted.length ? "\n" : ""), "utf8");
        await atomicRenameWithRetry(temporary, persistedLogPath);
        persistedLineCount = compacted.length;
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
      return;
    }
    await appendFile(persistedLogPath, `${JSON.stringify(entry)}\n`, "utf8");
    persistedLineCount += 1;
  }).catch(() => undefined);
}

function captureModelCall(entry: ModelCallHistoryEntry) {
  // Prevent late-arriving model calls from repopulating an already closed/released operation.
  if (closedOperationIds.has(entry.operationId) || cancelledOperationIds.has(entry.operationId)) {
    return;
  }
  if (!modelCallsByOperation.has(entry.operationId) && modelCallsByOperation.size >= maxCapturedOperations) {
    const oldestOperationId = modelCallsByOperation.keys().next().value;
    if (oldestOperationId) modelCallsByOperation.delete(oldestOperationId);
  }
  const calls = modelCallsByOperation.get(entry.operationId) ?? [];
  calls.push(structuredClone(entry));
  modelCallsByOperation.set(entry.operationId, calls);
}

function sanitizeLogEntry(entry: SystemLogEntry): SystemLogEntry {
  return {
    ...entry,
    message: redactSecrets(entry.message),
    ...(entry.details !== undefined ? { details: redactSecretsDeep(entry.details) } : {})
  };
}

function append(entry: SystemLogEntry) {
  const sanitized = sanitizeLogEntry(entry);
  entries.push(sanitized);
  if (isModelCallEntry(sanitized)) captureModelCall(sanitized);
  if (entries.length > maxEntries) entries.splice(0, entries.length - maxEntries);
  enqueuePersistedEntry(sanitized);
  broadcastStreamEvent({
    kind: "entry",
    entry: structuredClone(sanitized),
    activeOperations: sortedActiveOperations(),
    serverTime: new Date().toISOString()
  });
}

export function beginOperation(
  scope: SystemLogEntry["scope"],
  label: string,
  step: string,
  details?: Record<string, unknown>
): string {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cancellable = scope === "model" || scope === "rubric" || scope === "grading";
  if (cancellable) operationControllers.set(id, new AbortController());
  cancelledOperationIds.delete(id);
  closedOperationIds.delete(id);
  const safeLabel = redactSecrets(label);
  const safeDetails = details !== undefined ? redactSecretsDeep(details) : undefined;
  activeOperations.set(id, { id, scope, cancellable, label: safeLabel, step, startedAt: now, updatedAt: now, details: safeDetails });
  append({ id: crypto.randomUUID(), operationId: id, timestamp: now, level: "info", status: "started", scope, step, message: safeLabel, details: safeDetails });
  return id;
}

export function logProgress(
  operationId: string,
  scope: SystemLogEntry["scope"],
  step: string,
  message: string,
  details?: Record<string, unknown>,
  level: SystemLogLevel = "info"
) {
  if (cancelledOperationIds.has(operationId)) return;
  const now = new Date().toISOString();
  const safeDetails = details !== undefined ? redactSecretsDeep(details) : undefined;
  const active = activeOperations.get(operationId);
  if (active) activeOperations.set(operationId, { ...active, step, updatedAt: now, details: safeDetails ?? active.details });
  append({ id: crypto.randomUUID(), operationId, timestamp: now, level, status: "progress", scope, step, message, details: safeDetails });
}

export function completeOperation(
  operationId: string,
  scope: SystemLogEntry["scope"],
  step: string,
  message: string,
  details?: Record<string, unknown>
) {
  if (cancelledOperationIds.has(operationId)) return;
  const now = new Date().toISOString();
  rememberBoundedId(closedOperationIds, operationId);
  activeOperations.delete(operationId);
  operationControllers.delete(operationId);
  append({ id: crypto.randomUUID(), operationId, timestamp: now, level: "success", status: "completed", scope, step, message, details });
}

export function failOperation(
  operationId: string,
  scope: SystemLogEntry["scope"],
  step: string,
  error: unknown,
  details?: Record<string, unknown>
) {
  if (cancelledOperationIds.has(operationId)) return;
  const now = new Date().toISOString();
  rememberBoundedId(closedOperationIds, operationId);
  activeOperations.delete(operationId);
  const controller = operationControllers.get(operationId);
  operationControllers.delete(operationId);
  const message = error instanceof Error ? error.message : String(error);
  controller?.abort(error instanceof Error ? error : new Error(message));
  append({ id: crypto.randomUUID(), operationId, timestamp: now, level: "error", status: "failed", scope, step, message, details });
}

export function logEvent(
  operationId: string,
  scope: SystemLogEntry["scope"],
  step: string,
  message: string,
  details?: Record<string, unknown>,
  level: SystemLogLevel = "info",
  status: SystemLogStatus = "progress"
) {
  if (cancelledOperationIds.has(operationId) && step !== "operation_force_stopped") return;
  append({ id: crypto.randomUUID(), operationId, timestamp: new Date().toISOString(), level, status, scope, step, message, details });
}

export function getOperationSignal(operationId: string | undefined): AbortSignal | undefined {
  if (!operationId) return undefined;
  if (cancelledOperationIds.has(operationId)) {
    return AbortSignal.abort(new OperationCancelledError());
  }
  return operationControllers.get(operationId)?.signal;
}

export function throwIfOperationCancelled(operationId: string | undefined): void {
  if (!operationId) return;
  const signal = getOperationSignal(operationId);
  if (cancelledOperationIds.has(operationId) || signal?.aborted) {
    throw new OperationCancelledError();
  }
}

export function forceStopOperation(operationId: string): ActiveOperation | null {
  const operation = activeOperations.get(operationId);
  if (!operation?.cancellable) return null;
  const now = new Date().toISOString();
  rememberBoundedId(cancelledOperationIds, operationId);
  rememberBoundedId(closedOperationIds, operationId);
  activeOperations.delete(operationId);
  const controller = operationControllers.get(operationId);
  operationControllers.delete(operationId);
  controller?.abort(new OperationCancelledError());
  append({
    id: crypto.randomUUID(),
    operationId,
    timestamp: now,
    level: "warning",
    status: "failed",
    scope: operation.scope,
    step: "operation_force_stopped",
    message: "任务已被用户强制停止",
    details: { previousStep: operation.step, label: operation.label }
  });
  return structuredClone(operation);
}

export function getLogSnapshot(limit = 300): SystemLogSnapshot {
  return {
    activeOperations: sortedActiveOperations(),
    entries: entries.slice(-Math.max(1, Math.min(limit, maxEntries))).reverse(),
    serverTime: new Date().toISOString()
  };
}

export function getOperationModelCalls(operationId: string): ModelCallHistoryEntry[] {
  return structuredClone(modelCallsByOperation.get(operationId) ?? []);
}

export function releaseOperationModelCalls(operationId: string): void {
  modelCallsByOperation.delete(operationId);
  rememberBoundedId(closedOperationIds, operationId);
}

/** Wait until already-emitted durable log events have reached disk. */
export async function flushPersistedLogs(): Promise<void> {
  await persistenceQueue;
}

export function clearCompletedLogs() {
  entries.length = 0;
  broadcastStreamEvent({
    kind: "cleared",
    serverTime: new Date().toISOString()
  });
  if (!persistLogs) return;
  persistenceQueue = persistenceQueue.then(async () => {
    await mkdir(path.dirname(persistedLogPath), { recursive: true });
    await writeFile(persistedLogPath, "", "utf8");
    persistedLineCount = 0;
  }).catch(() => undefined);
}
