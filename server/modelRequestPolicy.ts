import { setTimeout as sleep } from "node:timers/promises";

const STREAM_IDLE_TIMEOUT_MS = 45_000;
const MAX_STREAM_DURATION_MS = 15 * 60_000;
const ERROR_BODY_TIMEOUT_MS = 500;
const MAX_ERROR_BODY_BYTES = 8_192;
const MAX_RETRY_DELAY_MS = 15_000;
const BASE_RETRY_DELAY_MS = 500;
const MAX_EXPONENTIAL_DELAY_MS = 8_000;
const MAX_MODEL_RETRIES = 5;

const RETRYABLE_HTTP_STATUSES = new Set([
  408, // Request Timeout
  409, // Conflict (网关并发锁争抢)
  425, // Too Early
  429, // Too Many Requests / Rate Limit
  500, // Internal Server Error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
  520, // Cloudflare: Web Server Returned an Unknown Error
  521, // Cloudflare: Web Server Is Down
  522, // Cloudflare: Connection Timed Out
  523, // Cloudflare: Origin Is Unreachable
  529  // Anthropic: Overloaded
]);

const RETRYABLE_NETWORK_PATTERN = /fetch failed|econn|socket|network|stream disconnected|stream closed|stream interrupted|terminated|流式响应.*(?:中断|未返回完成事件)|流中断|终止|aborted|timeout|timed out|etimedout|agy acp 进程已断开|agy acp 请求超时|enotfound|eai_again|econnrefused|econnreset|ehostunreach|enetunreach|und_err|err_ssl|tls/i;

export class ModelRequestTimeout extends Error {
  readonly code = "MODEL_REQUEST_TIMEOUT";

  constructor(readonly phase: "首段输出" | "连续输出间隔" | "整次流式请求" | "非流式请求", timeoutMs: number) {
    super(`模型${phase}超时（${timeoutMs} 毫秒）`);
  }
}

export function modelRequestAttempts(configuredRetries: number): number {
  const retries = Number.isFinite(configuredRetries) ? Math.floor(configuredRetries) : 0;
  return 1 + Math.min(MAX_MODEL_RETRIES, Math.max(0, retries));
}

export class ModelStreamProviderError extends Error {
  readonly code = "MODEL_STREAM_PROVIDER_ERROR";
  readonly retryable: boolean;

  constructor(message: string, payload: unknown) {
    super(message);
    const { code, type, status, message: errMessage } = (payload ?? {}) as { code?: unknown; type?: unknown; status?: unknown; message?: unknown };
    const tags = [code, type, status, errMessage].filter(Boolean).map((value) => String(value).toLowerCase());
    const isQuota = tags.some((t) =>
      t.includes("insufficient_quota") ||
      t.includes("quota_exceeded") ||
      t.includes("insufficient quota") ||
      t.includes("quota not enough") ||
      t.includes("exceeded your current quota") ||
      t.includes("余额不足") ||
      t.includes("额度不足")
    );
    this.retryable = !isQuota && tags.some((tag) =>
      isRetryableModelStatus(Number(tag), "") || [
        "overloaded", "overloaded_error", "unavailable", "rate_limit_exceeded", "rate_limit_error",
        "server_error", "internal_server_error", "service_unavailable"
      ].includes(tag)
    );
  }
}

export function createModelRequestDeadline(timeoutMs: number, operationSignal?: AbortSignal, streaming = true) {
  timeoutMs = Math.max(1_000, Math.floor(timeoutMs));
  const controller = new AbortController();
  const signal = operationSignal ? AbortSignal.any([operationSignal, controller.signal]) : controller.signal;
  const idleMs = Math.min(timeoutMs, STREAM_IDLE_TIMEOUT_MS);
  let disposed = false;
  let phaseTimeout = setTimeout(() => controller.abort(new ModelRequestTimeout(
    streaming ? "首段输出" : "非流式请求", timeoutMs
  )), timeoutMs);
  const absoluteTimeout = streaming
    ? setTimeout(() => controller.abort(new ModelRequestTimeout("整次流式请求", MAX_STREAM_DURATION_MS)), MAX_STREAM_DURATION_MS)
    : undefined;

  return {
    signal,
    progress() {
      if (disposed || controller.signal.aborted) return;
      clearTimeout(phaseTimeout);
      phaseTimeout = setTimeout(() => controller.abort(new ModelRequestTimeout("连续输出间隔", idleMs)), idleMs);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(phaseTimeout);
      clearTimeout(absoluteTimeout);
    }
  };
}

export function isInsufficientQuotaError(raw: string): boolean {
  if (!raw) return false;
  try {
    const payload = JSON.parse(raw) as { error?: { code?: unknown; type?: unknown; message?: unknown } } | null;
    const err = payload?.error;
    if (!err) return false;
    const tags = [err.code, err.type, err.message].filter(Boolean).map((v) => String(v).toLowerCase());
    return tags.some((t) =>
      t.includes("insufficient_quota") ||
      t.includes("quota_exceeded") ||
      t.includes("insufficient quota") ||
      t.includes("quota not enough") ||
      t.includes("exceeded your current quota") ||
      t.includes("余额不足") ||
      t.includes("额度不足")
    );
  } catch {
    const lower = raw.toLowerCase();
    return lower.includes("insufficient_quota") || lower.includes("quota_exceeded") || lower.includes("余额不足") || lower.includes("额度不足");
  }
}

export function isRetryableModelStatus(status: number, raw: string): boolean {
  if (status === 429) {
    if (isInsufficientQuotaError(raw)) return false;
    return true;
  }
  return RETRYABLE_HTTP_STATUSES.has(status);
}

function extractErrorChainMessages(error: unknown, depth = 0): string[] {
  if (!error || depth > 5) return [];
  const messages: string[] = [];
  if (typeof error === "object") {
    const err = error as Record<string, unknown>;
    if (typeof err.message === "string") messages.push(err.message);
    if (typeof err.code === "string") messages.push(err.code);
    if (typeof err.name === "string") messages.push(err.name);
    if (err.cause) messages.push(...extractErrorChainMessages(err.cause, depth + 1));
    if (Array.isArray(err.errors)) {
      for (const sub of err.errors) {
        messages.push(...extractErrorChainMessages(sub, depth + 1));
      }
    }
  } else if (typeof error === "string") {
    messages.push(error);
  }
  return messages;
}

export function isRetryableModelTransport(error: Error): boolean {
  if (error instanceof ModelRequestTimeout) return error.phase !== "整次流式请求";
  const providerError = error instanceof ModelStreamProviderError ? error : error.cause;
  if (providerError instanceof ModelStreamProviderError) {
    if (providerError.retryable) return true;
    return /stream disconnected|stream closed|stream interrupted|terminated/i.test(providerError.message);
  }
  const allMessages = extractErrorChainMessages(error);
  return allMessages.some((msg) => RETRYABLE_NETWORK_PATTERN.test(msg));
}

export function modelRetryDelay(attempt: number, retryAfter?: string | null): number | undefined {
  let serverDelay = 0;
  if (retryAfter) {
    const value = retryAfter.trim();
    const delay = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
    if (!Number.isNaN(delay)) serverDelay = Math.max(0, delay);
  }
  if (serverDelay > MAX_RETRY_DELAY_MS) return undefined;

  const baseBackoff = Math.min(MAX_EXPONENTIAL_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** Math.max(0, attempt - 1));
  const jitterFactor = 0.5 + Math.random() * 0.7; // 0.5x ~ 1.2x 动态散列抖动
  const calculatedBackoff = Math.round(baseBackoff * jitterFactor);

  return Math.min(MAX_RETRY_DELAY_MS, Math.max(serverDelay, calculatedBackoff));
}

export async function waitForModelRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  try {
    if (delayMs > 0) await sleep(delayMs, undefined, { signal });
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
  signal?.throwIfAborted();
}

export function cancelReaderOnAbort(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal): () => void {
  const cancel = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  return () => signal.removeEventListener("abort", cancel);
}

async function readTextBody(response: Response, signal: AbortSignal, diagnosticBudget?: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const detach = cancelReaderOnAbort(reader, signal);
  const decoder = new TextDecoder();
  let remaining = diagnosticBudget ?? Infinity;
  let raw = "";
  try {
    while (remaining > 0) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      raw += decoder.decode(value.byteLength > remaining ? value.subarray(0, remaining) : value, { stream: true });
      remaining -= value.byteLength;
    }
  } catch (error) {
    if (diagnosticBudget === undefined) throw error;
    // The status remains authoritative when the diagnostic body is interrupted.
  } finally {
    detach();
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return raw + decoder.decode();
}

export function readModelResponseText(response: Response, signal: AbortSignal): Promise<string> {
  return readTextBody(response, signal);
}

export function readModelErrorBody(response: Response, signal: AbortSignal): Promise<string> {
  const diagnostic = AbortSignal.any([signal, AbortSignal.timeout(ERROR_BODY_TIMEOUT_MS)]);
  return readTextBody(response, diagnostic, MAX_ERROR_BODY_BYTES);
}
