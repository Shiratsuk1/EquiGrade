import { createHash } from "node:crypto";
import {
  SAFE_LATEX_PROTOCOL_INSTRUCTION,
  decodeSafeLatexTokens,
  findDamagedLatexControlPath,
  repairLatexJsonEscapes
} from "../shared/formulaProtocol.js";
import { applyModelRouteSystemPrompt } from "../shared/modelRouting.js";
import { isAgyCliBaseUrl } from "../shared/types.js";
import type {
  LiveModelStreamPhase,
  ModelCallLogDetails,
  ModelConfigInput,
  ModelRouteKey,
  TeacherReasoningEffort
} from "../shared/types.js";
import { callAgyAcpStructuredAttempt, validateStrictJsonSchema } from "./agyAcpClient.js";
import { findInvalidFormulaPath } from "./formulaValidation.js";
import { assertSafeModelBaseUrl } from "./outboundUrlPolicy.js";
import { getOutboundProxyDispatcher } from "./outboundTransport.js";
import {
  cancelReaderOnAbort, createModelRequestDeadline, isRetryableModelStatus, isRetryableModelTransport,
  modelRequestAttempts, modelRetryDelay, ModelStreamProviderError, readModelErrorBody, readModelResponseText, waitForModelRetry
} from "./modelRequestPolicy.js";
import { redactSecrets } from "./secretRedaction.js";
import {
  getOperationSignal,
  isOperationCancelled,
  logEvent,
  OperationCancelledError,
  publishModelStreamTelemetry,
  throwIfOperationCancelled
} from "./systemLog.js";

type JsonSchema = Record<string, unknown>;

export interface StructuredRequest<T = unknown> {
  singleHttpRequest?: boolean;
  disableDeepSeekThinking?: boolean;
  model: string;
  routeKey?: ModelRouteKey;
  system: string;
  /** Optional static prompt prefix placed before dynamic prompt/images to maximize provider prompt cache hit rates. */
  staticPrefixText?: string;
  /** Optional static prefix images (e.g. question figures) placed right after staticPrefixText. */
  staticPrefixImages?: Array<{ mimeType: string; base64: string; label?: string; detail?: "low" | "high" | "auto" }>;
  /** Optional OpenAI-compatible prompt_cache_key forwarded when supported by the upstream gateway. */
  promptCacheKey?: string;
  prompt: string;
  images?: Array<{ mimeType: string; base64: string; label?: string; detail?: "low" | "high" | "auto" }>;
  schemaName: string;
  schema: JsonSchema;
  validate?: (value: unknown) => T;
  reasoningEffort?: TeacherReasoningEffort;
  operationId?: string;
}

type AppliedReasoningEffort = TeacherReasoningEffort;

export interface ModelUsageMetrics {
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  cachedPromptTokens?: number;
}

interface ModelHttpResult {
  raw: string;
  status: number;
  retryAfter?: string | null;
  durationMs: number;
  responseHeadersMs?: number;
  firstContentMs?: number;
  streamDurationMs?: number;
  outputChars?: number;
  streamEventCount?: number;
  streamContentMode?: "delta" | "message_snapshot" | "text";
  usage?: ModelUsageMetrics;
  server?: string;
  contentType?: string;
  cfRay?: string;
}

type StreamMetrics = Pick<
  ModelHttpResult,
  "responseHeadersMs" | "firstContentMs" | "streamDurationMs" | "outputChars" | "streamEventCount" | "streamContentMode" | "usage"
>;

type CompleteStreamMetrics = StreamMetrics & {
  streamDurationMs: number;
  outputChars: number;
  streamEventCount: number;
};

type ModelResponseBody = {
  raw: string;
  firstContentMs?: number;
  streamDurationMs?: number;
  outputChars?: number;
  streamEventCount?: number;
  streamContentMode?: "delta" | "message_snapshot" | "text";
  usage?: ModelUsageMetrics;
};

const MAX_PARTIAL_AUDIT_CHARS = 8_000;

class ModelStreamError extends Error {
  constructor(
    message: string,
    readonly streamMetrics: StreamMetrics,
    cause?: unknown,
    readonly partialContent?: string,
    readonly partialReasoningContent?: string
  ) {
    super(message, { cause });
    this.name = "ModelStreamError";
  }
}

interface ModelResponseChoice {
  content: string;
  finishReason?: string;
}

// A 128x128, 8-bit RGB PNG with four colored quadrants. Some vision
// providers reject 1x1 grayscale/alpha images during preprocessing.
const VISION_CONNECTION_TEST_PNG = "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAABJElEQVR4nO3RQQ0CQRBFwRWBphGBCIThBQd7xsHeVwFXXjpTL19Ap+t4KO2oD9g9AHEA4gDEAYgDEAcg7ifAd60RW+/niAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARiz/LID+uQAGDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANgcYL3OEbs+a8QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACOWfxZA/1wAAwYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABsDqD/BCAOQByAOABxAOIAxAGIuwGhpQ3AHxJWhgAAAABJRU5ErkJggg==";
const MODEL_CLIENT_USER_AGENT = "Hengzhun-Physics-Grading/0.1";
const AIMD_RECOVERY_SUCCESS_THRESHOLD = 5;

type ModelCallOutcome = "completed" | "retrying" | "strict_rejected" | "failed";

interface EndpointConcurrencyBucket {
  active: number;
  waiters: Array<{ configuredLimit: number; grant: () => void }>;
  aimdLimit?: number;
  consecutiveSuccesses: number;
}

const endpointConcurrencyBuckets = new Map<string, EndpointConcurrencyBucket>();

function sanitizeConcurrencyLimit(configuredLimit: number): number {
  return Number.isFinite(configuredLimit) && configuredLimit >= 1 ? Math.floor(configuredLimit) : 1;
}

export function endpointConcurrencyKey(baseUrl: string | undefined, model: string | undefined): string {
  const normalizedUrl = (baseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
  const normalizedModel = (model ?? "").trim().toLowerCase();
  if (!normalizedUrl && !normalizedModel) return "__shared__";
  return `${normalizedUrl}|${normalizedModel}`;
}

function getEndpointBucket(key: string): EndpointConcurrencyBucket {
  let bucket = endpointConcurrencyBuckets.get(key);
  if (!bucket) {
    bucket = { active: 0, waiters: [], consecutiveSuccesses: 0 };
    endpointConcurrencyBuckets.set(key, bucket);
  }
  return bucket;
}

function effectiveEndpointLimit(bucket: EndpointConcurrencyBucket, configuredLimit: number): number {
  const safeLimit = sanitizeConcurrencyLimit(configuredLimit);
  if (bucket.aimdLimit === undefined) return safeLimit;
  return Math.max(1, Math.min(safeLimit, bucket.aimdLimit));
}

function pumpEndpointWaiters(bucket: EndpointConcurrencyBucket): void {
  for (let index = 0; index < bucket.waiters.length;) {
    const waiter = bucket.waiters[index]!;
    const effectiveLimit = effectiveEndpointLimit(bucket, waiter.configuredLimit);
    if (bucket.active >= effectiveLimit) {
      index += 1;
      continue;
    }
    bucket.waiters.splice(index, 1);
    waiter.grant();
  }
}

export function recordEndpointRateLimit(endpointKey: string, configuredLimit: number): void {
  const safeLimit = sanitizeConcurrencyLimit(configuredLimit);
  const bucket = getEndpointBucket(endpointKey);
  const current = effectiveEndpointLimit(bucket, safeLimit);
  bucket.aimdLimit = Math.max(1, Math.floor(current / 2));
  bucket.consecutiveSuccesses = 0;
}

export function recordEndpointSuccess(endpointKey: string, configuredLimit: number): void {
  const safeLimit = sanitizeConcurrencyLimit(configuredLimit);
  const bucket = endpointConcurrencyBuckets.get(endpointKey);
  if (!bucket) return;
  if (bucket.aimdLimit === undefined) return;
  if (bucket.aimdLimit >= safeLimit) {
    bucket.aimdLimit = undefined;
    bucket.consecutiveSuccesses = 0;
    pumpEndpointWaiters(bucket);
    return;
  }
  bucket.consecutiveSuccesses += 1;
  if (bucket.consecutiveSuccesses >= AIMD_RECOVERY_SUCCESS_THRESHOLD) {
    bucket.consecutiveSuccesses = 0;
    const nextLimit = Math.min(safeLimit, bucket.aimdLimit + 1);
    bucket.aimdLimit = nextLimit >= safeLimit ? undefined : nextLimit;
    pumpEndpointWaiters(bucket);
  }
}

/** Diagnostic helpers for unit testing AIMD & endpoint isolation. */
export function resetEndpointConcurrencyForTests(): void {
  endpointConcurrencyBuckets.clear();
}

export function getEndpointConcurrencyStateForTests(endpointKey: string, configuredLimit: number): {
  active: number;
  queued: number;
  effectiveLimit: number;
  aimdLimit?: number;
  consecutiveSuccesses: number;
} {
  const bucket = endpointConcurrencyBuckets.get(endpointKey);
  if (!bucket) {
    return {
      active: 0,
      queued: 0,
      effectiveLimit: sanitizeConcurrencyLimit(configuredLimit),
      consecutiveSuccesses: 0
    };
  }
  return {
    active: bucket.active,
    queued: bucket.waiters.length,
    effectiveLimit: effectiveEndpointLimit(bucket, configuredLimit),
    ...(bucket.aimdLimit !== undefined ? { aimdLimit: bucket.aimdLimit } : {}),
    consecutiveSuccesses: bucket.consecutiveSuccesses
  };
}

function acquireModelCallSlot(
  configuredLimit: number,
  signal?: AbortSignal,
  endpointKey = "__shared__"
): Promise<() => void> {
  const safeLimit = sanitizeConcurrencyLimit(configuredLimit);
  const bucket = getEndpointBucket(endpointKey);
  return new Promise((resolve, reject) => {
    let queued = false;
    let settled = false;
    const cancel = () => {
      if (settled) return;
      settled = true;
      if (queued) {
        const index = bucket.waiters.findIndex((waiter) => waiter.grant === grant);
        if (index >= 0) bucket.waiters.splice(index, 1);
      }
      reject(new OperationCancelledError());
    };
    const grant = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      bucket.active += 1;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        bucket.active = Math.max(0, bucket.active - 1);
        pumpEndpointWaiters(bucket);
      });
    };
    if (signal?.aborted) {
      cancel();
      return;
    }
    signal?.addEventListener("abort", cancel, { once: true });
    if (bucket.active < effectiveEndpointLimit(bucket, safeLimit)) grant();
    else {
      queued = true;
      bucket.waiters.push({ configuredLimit: safeLimit, grant });
    }
  });
}

function extractModelChoice(payload: unknown): ModelResponseChoice {
  const body = payload as {
    choices?: Array<{
      finish_reason?: string | null;
      message?: { content?: string | Array<{ type?: string; text?: string }> };
    }>;
  };
  const choice = body.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string") {
    return { content, ...(choice?.finish_reason ? { finishReason: choice.finish_reason } : {}) };
  }
  if (Array.isArray(content)) {
    return {
      content: content.map((item) => item.text ?? "").join(""),
      ...(choice?.finish_reason ? { finishReason: choice.finish_reason } : {})
    };
  }
  throw new Error("模型响应中缺少 choices[0].message.content");
}

function contentFragment(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((item) => {
    if (typeof item === "string") return item;
    if (!item || typeof item !== "object") return "";
    const text = (item as { text?: unknown }).text;
    return typeof text === "string" ? text : "";
  }).join("");
}

function extractUsage(rawUsage: unknown): ModelUsageMetrics | undefined {
  if (!rawUsage || typeof rawUsage !== "object") return undefined;
  const usage = rawUsage as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    reasoning_tokens?: unknown;
    prompt_cache_hit_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    cached_prompt_tokens?: unknown;
    prompt_tokens_details?: {
      cached_tokens?: unknown;
    };
    completion_tokens_details?: {
      reasoning_tokens?: unknown;
    };
  };
  const nestedReasoning = usage.completion_tokens_details?.reasoning_tokens;
  const effectiveReasoningTokens = typeof usage.reasoning_tokens === "number"
    ? usage.reasoning_tokens
    : (typeof nestedReasoning === "number" ? nestedReasoning : undefined);

  const cachedCandidates = [
    usage.prompt_tokens_details?.cached_tokens,
    usage.prompt_cache_hit_tokens,
    usage.cache_read_input_tokens,
    usage.cached_prompt_tokens
  ];
  const cachedPromptTokens = cachedCandidates.find((value): value is number => typeof value === "number");

  const result: ModelUsageMetrics = {
    ...(typeof usage.prompt_tokens === "number" ? { promptTokens: usage.prompt_tokens } : {}),
    ...(typeof usage.completion_tokens === "number" ? { completionTokens: usage.completion_tokens } : {}),
    ...(effectiveReasoningTokens !== undefined ? { reasoningTokens: effectiveReasoningTokens } : {}),
    ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {})
  };
  return Object.keys(result).length ? result : undefined;
}

function parseJson(content: string): unknown {
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const repaired = repairLatexJsonEscapes(cleaned);
  try {
    const parsed = JSON.parse(repaired.json) as unknown;
    const damagedPath = findDamagedLatexControlPath(parsed);
    if (damagedPath) {
      throw new Error(`模型 JSON 在 ${damagedPath} 中包含被控制字符损坏的 LaTeX 命令`);
    }
    const decoded = decodeSafeLatexTokens(parsed);
    const formulaIssue = findInvalidFormulaPath(decoded);
    if (formulaIssue) {
      throw new Error(`模型 JSON 在 ${formulaIssue.path} 中包含无法由 KaTeX 渲染的公式：${formulaIssue.reason}`);
    }
    return decoded;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("模型 JSON")) throw error;
    throw new Error(`模型未返回完整有效的 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
}

const PROCESS_OPENCODE_SESSION_ID = `ses_${crypto.randomUUID().replace(/-/g, "")}`;

function openCodeSessionHeaders(
  endpoint: string,
  apiKey: string | undefined,
  operationId?: string
): Record<string, string> {
  const isOpenCodeKey = (apiKey ?? "").trim().startsWith("oc_sk_");
  let isOpenCodeHost = false;
  try {
    isOpenCodeHost = /(?:^|\.)opencode\.ai$/i.test(new URL(endpoint).hostname);
  } catch {
    isOpenCodeHost = false;
  }
  if (!isOpenCodeKey && !isOpenCodeHost) return {};
  const configuredSession = process.env.HENGZHUN_OPENCODE_SESSION_ID?.trim();
  if (configuredSession) return { "x-opencode-session": configuredSession };
  if (operationId?.trim()) {
    return { "x-opencode-session": `ses_${operationId.trim().replace(/[^a-zA-Z0-9_-]/g, "")}` };
  }
  return { "x-opencode-session": PROCESS_OPENCODE_SESSION_ID };
}

export function cloudflareAccessHeaders(endpoint: string): Record<string, string> {
  const configuredHost = process.env.HENGZHUN_CLOUDFLARE_ACCESS_HOST?.trim().toLowerCase();
  const clientId = process.env.HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_ID?.trim();
  const clientSecret = process.env.HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_SECRET?.trim();
  const configured = Boolean(configuredHost || clientId || clientSecret);
  if (!configured) return {};
  if (!configuredHost || !clientId || !clientSecret) {
    throw new Error("Cloudflare Access Service Token 配置不完整：必须同时设置 HENGZHUN_CLOUDFLARE_ACCESS_HOST、HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_ID 和 HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_SECRET");
  }
  const hostname = new URL(endpoint).hostname.toLowerCase();
  if (hostname !== configuredHost) return {};
  return {
    "CF-Access-Client-Id": clientId,
    "CF-Access-Client-Secret": clientSecret
  };
}

function isCloudflareBlock(result: ModelHttpResult): boolean {
  if (result.status !== 403) return false;
  const headers = `${result.server ?? ""} ${result.contentType ?? ""}`.toLowerCase();
  const body = result.raw.slice(0, 8_000).toLowerCase();
  return headers.includes("cloudflare")
    || Boolean(result.cfRay)
    || body.includes("attention required")
    || body.includes("you have been blocked")
    || body.includes("cloudflare");
}

function isHtmlSuccessResponse(result: ModelHttpResult): boolean {
  if (result.status < 200 || result.status >= 300) return false;
  const ct = (result.contentType ?? "").toLowerCase();
  const trimmed = result.raw.trimStart();
  if (ct.includes("text/html") && trimmed.startsWith("<")) return true;
  return /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b)/i.test(trimmed);
}

function modelHttpError(result: ModelHttpResult): string {
  if (isCloudflareBlock(result)) {
    const ray = result.cfRay ? `，CF-RAY ${result.cfRay}` : "";
    return `Cloudflare 拦截了模型 API 请求（403${ray}）：当前返回的是 HTML 阻断页，不是 OpenAI 兼容 JSON。请让站点管理员为 /v1/chat/completions 配置 API 放行规则，或配置 Cloudflare Access Service Token；浏览器 User-Agent 和挑战 Cookie 不能替代授权`;
  }
  if (result.status === 404) {
    const rawLower = result.raw.toLowerCase();
    if (rawLower.includes("method not found") || rawLower.includes("not_found") || rawLower.includes("v1beta")) {
      return `模型服务返回 404（端点不存在）：如果使用 Google Gemini 官方服务，OpenAI 兼容 Base URL 请配置为 https://generativelanguage.googleapis.com/v1beta/openai（必须包含 /openai，系统会自动拼接 /chat/completions）；否则请检查模型服务商的 OpenAI 兼容端点路径。原始响应：${redactSecrets(result.raw.slice(0, 500))}`;
    }
  }
  return `模型服务返回 ${result.status}: ${redactSecrets(result.raw.slice(0, 800))}`;
}

function isUnsupportedStructuredOutputResponse(result: ModelHttpResult | undefined): boolean {
  if (!result || ![400, 404, 405, 415, 422].includes(result.status)) return false;
  const body = result.raw.toLowerCase();
  if (result.status === 400 && body.includes("upstream request failed")) return true;
  return /(?:json_schema|json_object|response_format|structured output|structured_output)/.test(body)
    && /(?:unsupported|not supported|unknown|unrecognized|unexpected|not allowed|invalid|无法|不支持)/.test(body);
}

function isStructuredContentError(error: Error, result: ModelHttpResult | undefined): boolean {
  if (!(result && result.status >= 200 && result.status < 300)) return false;
  const message = error.message;
  if (message.includes("返回了 HTML 页面")) return false;
  if (/模型未返回完整有效的 JSON|模型返回的 JSON 不符合|Unexpected token|Unexpected end|Unexpected non-whitespace|模型响应中缺少/.test(message)) return true;
  if (!message.includes("模型 JSON")) return false;
  return message.includes("无法由 KaTeX 渲染的公式")
    || message.includes("被控制字符损坏的 LaTeX 命令")
    || message.includes("未安全编码的 LaTeX 反斜杠");
}

function structuredOutputRetryGuidance(schemaName: string): string {
  const common = [
    "上一轮输出已被本地结构或业务校验拒绝，请重新生成完整 JSON，不要原样重复上一轮结果。",
    `当前请求的 schemaName 是 ${schemaName}，只允许输出本次 response_format.json_schema 定义的字段；不要套用其他批改链路的字段，不要输出 Markdown、解释性前缀或隐藏推理。`
  ];
  switch (schemaName) {
    case "large_question_answer_triage":
      return [...common, "本次只返回 answers 和 transcription；每个小问只能出现一次，并完整包含 subquestionId、blockIds、status、studentAnswer、confidence、reason；transcription.lines 必须逐个覆盖请求中给出的全部 OCR 区块，并完整包含 blockId、text、latex、status、confidence、alternatives；不要输出 evidence、decisions、pointJudgements 或 review_items。"].join("\n");
    case "large_question_point_review":
      return [...common, "本次只返回 reviews；每个目标小问必须覆盖全部评分点，并完整包含 decisions、appliedDeductions；每个 decision 必须包含 awardedScore，不能省略或改成其他字段名。LaTeX 中成对的花括号必须转义：使用 \\left\\{ ... \\right\\}，禁止写成 \\left{ ... \\right}。"].join("\n");
    case "direct_visual_review":
      return [...common, "本次只返回 reviews；每条复核结果必须包含 review_id、result、certainty、reason，不能返回评分、转录或其他批改字段。"].join("\n");
    case "direct_vision_grading":
    case "small_question_grading":
    case "process_point_judgement_with_commentary":
      return [...common, "评分点对象必须遵守本次 schema 的状态、证据引用和 awardedScore 约束：不要在 satisfied 或 unreadable 中加入 awardedScore；notSatisfied 的 awardedScore 必须存在且在允许范围内。"].join("\n");
    default:
      return [...common, "严格遵守字段必填性、枚举值、数组覆盖范围和 additionalProperties=false 约束；字段缺失、额外字段或业务值不一致都会导致本轮失败。"].join("\n");
  }
}

interface SseAssemblyState {
  buffer: string;
  dataLines: string[];
  content: string;
  reasoningContent: string;
  contentMode?: "delta" | "message_snapshot" | "text";
  firstContentAt?: number;
  eventCount: number;
  streamStartedAt: number;
  finishReason?: string;
  sawPayload: boolean;
  done: boolean;
  usage?: ModelUsageMetrics;
}

function formatStreamError(error: unknown): string {
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function appendSsePayload(state: SseAssemblyState, payload: unknown): void {
  state.eventCount += 1;
  if (!payload || typeof payload !== "object") return;
  const body = payload as {
    error?: unknown;
    choices?: unknown;
    usage?: unknown;
  };
  if (body.error) {
    throw new ModelStreamProviderError(`模型服务流式响应报错：${redactSecrets(formatStreamError(body.error).slice(0, 800))}`, body.error);
  }
  // Extract usage BEFORE checking choices[0]: OpenAI `stream_options: { include_usage: true }`
  // sends usage in a trailing chunk where `choices` is `[]`.
  const parsedUsage = extractUsage(body.usage);
  if (parsedUsage) {
    state.usage = {
      ...(state.usage ?? {}),
      ...parsedUsage
    };
  }
  if (!Array.isArray(body.choices)) return;
  const choice = body.choices[0];
  if (!choice || typeof choice !== "object") return;
  const typedChoice = choice as {
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
    message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
    text?: unknown;
    finish_reason?: unknown;
  };
  const delta = typedChoice.delta;
  const reasoningDelta = contentFragment(delta?.reasoning_content) || contentFragment(delta?.reasoning);
  const reasoningSnapshot = contentFragment(typedChoice.message?.reasoning_content) || contentFragment(typedChoice.message?.reasoning);
  if (reasoningSnapshot && !delta) {
    state.reasoningContent = reasoningSnapshot;
  } else if (reasoningDelta) {
    state.reasoningContent += reasoningDelta;
  }
  const source = delta && Object.prototype.hasOwnProperty.call(delta, "content")
    ? "delta" as const
    : typedChoice.message && Object.prototype.hasOwnProperty.call(typedChoice.message, "content")
      ? "message_snapshot" as const
      : Object.prototype.hasOwnProperty.call(typedChoice, "text")
        ? "text" as const
        : undefined;
  const content = source === "delta"
    ? delta?.content
    : source === "message_snapshot"
      ? typedChoice.message?.content
      : typedChoice.text;
  const fragment = contentFragment(content);
  if (source) {
    if (fragment && state.contentMode && state.contentMode !== source) {
      throw new Error(`模型流式响应混用了 ${state.contentMode} 和 ${source} 内容协议`);
    }
    if (fragment) {
      state.contentMode = source;
      if (state.firstContentAt === undefined) state.firstContentAt = performance.now();
    }
    if (source === "message_snapshot") {
      if (fragment) state.content = fragment;
    } else if (fragment) {
      state.content += fragment;
    }
  }
  if (typeof typedChoice.finish_reason === "string") {
    state.finishReason = typedChoice.finish_reason;
  }
  state.sawPayload = true;
}

function dispatchSseEvent(state: SseAssemblyState): void {
  if (state.done || state.dataLines.length === 0) return;
  const data = state.dataLines.join("\n");
  state.dataLines = [];
  if (data.trim() === "[DONE]") {
    state.done = true;
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch (error) {
    throw new Error(`模型流式响应包含无效 SSE JSON：${redactSecrets(String(error).slice(0, 400))}`);
  }
  appendSsePayload(state, payload);
}

function consumeSseLine(state: SseAssemblyState, rawLine: string): void {
  if (state.done) return;
  const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
  if (line === "") {
    dispatchSseEvent(state);
    return;
  }
  if (line.startsWith(":")) return;
  if (line.startsWith("data:")) {
    state.dataLines.push(line.slice(5).replace(/^ /, ""));
  }
}

function consumeSseText(state: SseAssemblyState, text: string): void {
  state.buffer += text;
  while (!state.done) {
    const newline = state.buffer.indexOf("\n");
    if (newline < 0) return;
    const line = state.buffer.slice(0, newline);
    state.buffer = state.buffer.slice(newline + 1);
    consumeSseLine(state, line);
  }
}

type ModelStreamProgressCallback = (update: {
  phase: LiveModelStreamPhase;
  headersMs?: number;
  firstContentMs?: number;
  reasoningChars: number;
  outputChars: number;
}) => void;

async function readSseResponse(
  response: Response,
  requestStartedAt: number,
  deadline: ReturnType<typeof createModelRequestDeadline>,
  onStreamProgress?: ModelStreamProgressCallback
): Promise<{
  raw: string;
  firstContentMs?: number;
  streamDurationMs: number;
  outputChars: number;
  streamEventCount: number;
  streamContentMode?: "delta" | "message_snapshot" | "text";
  usage?: ModelUsageMetrics;
}> {
  if (!response.body) throw new Error("模型服务返回了空的流式响应体");
  const reader = response.body.getReader();
  const detach = cancelReaderOnAbort(reader, deadline.signal);
  const decoder = new TextDecoder();
  const state: SseAssemblyState = {
    buffer: "",
    dataLines: [],
    content: "",
    reasoningContent: "",
    eventCount: 0,
    streamStartedAt: performance.now(),
    sawPayload: false,
    done: false
  };
  let lastProgressAt = 0;
  let lastReportedReasoning = 0;
  let lastReportedOutput = 0;
  let lastReportedPhase: LiveModelStreamPhase = "headers";
  const STREAM_TELEMETRY_THROTTLE_MS = 150;
  const emitStreamProgress = (force = false) => {
    if (!onStreamProgress) return;
    const reasoningChars = state.reasoningContent.length;
    const outputChars = state.content.length;
    const phase: LiveModelStreamPhase = outputChars > 0 ? "streaming" : reasoningChars > 0 ? "thinking" : "headers";
    const phaseChanged = phase !== lastReportedPhase;
    if (!force && !phaseChanged && reasoningChars === lastReportedReasoning && outputChars === lastReportedOutput) return;
    const now = performance.now();
    if (!force && !phaseChanged && now - lastProgressAt < STREAM_TELEMETRY_THROTTLE_MS) return;
    lastProgressAt = now;
    lastReportedReasoning = reasoningChars;
    lastReportedOutput = outputChars;
    lastReportedPhase = phase;
    onStreamProgress({
      phase,
      ...(state.firstContentAt !== undefined ? { firstContentMs: Math.round(state.firstContentAt - requestStartedAt) } : {}),
      reasoningChars,
      outputChars
    });
  };
  const streamMetrics = (): CompleteStreamMetrics => ({
    ...(state.firstContentAt !== undefined ? { firstContentMs: Math.round(state.firstContentAt - requestStartedAt) } : {}),
    streamDurationMs: Math.round(performance.now() - state.streamStartedAt),
    outputChars: state.content.length,
    streamEventCount: state.eventCount,
    ...(state.contentMode ? { streamContentMode: state.contentMode } : {}),
    ...(state.usage ? { usage: state.usage } : {})
  });
  try {
    while (!state.done) {
      const { value, done } = await reader.read();
      deadline.signal.throwIfAborted();
      if (done) break;
      const { content, reasoningContent } = state;
      consumeSseText(state, decoder.decode(value, { stream: true }));
      if (state.content !== content || state.reasoningContent !== reasoningContent) deadline.progress();
      emitStreamProgress(false);
    }
    if (!state.done) {
      consumeSseText(state, decoder.decode());
      if (state.buffer) {
        consumeSseLine(state, state.buffer);
        state.buffer = "";
      }
      dispatchSseEvent(state);
    } else {
      void reader.cancel().catch(() => undefined);
    }
    emitStreamProgress(true);
    if (!state.done) {
      throw new Error("模型流式响应在 [DONE] 前中断");
    }
    if (!state.sawPayload) throw new Error("模型流式响应未包含有效 choices");
    const raw = JSON.stringify({
      choices: [{
        message: {
          content: state.content,
          ...(state.reasoningContent ? { reasoning_content: state.reasoningContent } : {})
        },
        ...(state.finishReason ? { finish_reason: state.finishReason } : {})
      }],
      ...(state.usage ? {
        usage: {
          ...(state.usage.promptTokens !== undefined ? { prompt_tokens: state.usage.promptTokens } : {}),
          ...(state.usage.completionTokens !== undefined ? { completion_tokens: state.usage.completionTokens } : {}),
          ...(state.usage.reasoningTokens !== undefined ? { reasoning_tokens: state.usage.reasoningTokens } : {}),
          ...(state.usage.cachedPromptTokens !== undefined
            ? { prompt_tokens_details: { cached_tokens: state.usage.cachedPromptTokens } }
            : {})
        }
      } : {})
    });
    return { raw, ...streamMetrics() };
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (error instanceof ModelStreamError) throw error;
    const partialContent = state.content ? state.content.slice(0, MAX_PARTIAL_AUDIT_CHARS) : undefined;
    const partialReasoningContent = state.reasoningContent ? state.reasoningContent.slice(0, MAX_PARTIAL_AUDIT_CHARS) : undefined;
    throw new ModelStreamError(
      error instanceof Error ? error.message : String(error),
      streamMetrics(),
      error,
      partialContent,
      partialReasoningContent
    );
  } finally {
    detach();
    reader.releaseLock();
  }
}

async function readModelResponseBody(
  response: Response,
  requestStartedAt: number,
  deadline: ReturnType<typeof createModelRequestDeadline>,
  onStreamProgress?: ModelStreamProgressCallback
): Promise<ModelResponseBody> {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("text/event-stream")) {
    return readSseResponse(response, requestStartedAt, deadline, onStreamProgress);
  }
  const raw = await readModelResponseText(response, deadline.signal);
  const outputChars = contentFromRaw(raw)?.length ?? raw.length;
  const reasoningChars = reasoningFromRaw(raw)?.length ?? 0;
  if (onStreamProgress && (outputChars > 0 || reasoningChars > 0)) {
    onStreamProgress({
      phase: outputChars > 0 ? "streaming" : "thinking",
      firstContentMs: Math.round(performance.now() - requestStartedAt),
      reasoningChars,
      outputChars
    });
  }
  return { raw };
}

function imageLogMetadata(image: { mimeType: string; base64: string; label?: string }) {
  const bytes = Buffer.from(image.base64, "base64");
  return {
    ...(image.label ? { label: redactSecrets(image.label) } : {}),
    mimeType: image.mimeType,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

function contentFromRaw(raw: string): string | undefined {
  try {
    return extractModelChoice(JSON.parse(raw)).content;
  } catch {
    return undefined;
  }
}

function reasoningFromRaw(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(raw) as {
      choices?: Array<{
        message?: { reasoning_content?: unknown; reasoning?: unknown };
      }>;
    };
    const msg = parsed.choices?.[0]?.message;
    const text = contentFragment(msg?.reasoning_content) || contentFragment(msg?.reasoning);
    return text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}

function usageFromRaw(raw: string): ModelUsageMetrics | undefined {
  try {
    const parsed = JSON.parse(raw) as { usage?: unknown };
    return extractUsage(parsed.usage);
  } catch {
    return undefined;
  }
}

function resolveReasoningEffort(value: TeacherReasoningEffort | undefined): AppliedReasoningEffort | undefined {
  return value;
}

function summarizeValidationError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: PropertyKey[]; message?: string }> }).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues.slice(0, 5).map((issue) => {
        const path = issue.path?.length ? issue.path.map(String).join(".") : "根对象";
        return `${path}: ${issue.message ?? "字段不符合约定"}`;
      }).join("；");
    }
  }
  return error instanceof Error ? error.message : String(error);
}

function classifyModelCallError(error: unknown): ModelCallLogDetails["errorClass"] {
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out|超时/i.test(message)) return "timeout";
  if (/cancel|terminated|强制停止/i.test(message)) return "terminated";
  if (/Unexpected token|JSON.parse|JSON 解析|无效 JSON/i.test(message)) return "invalid_json";
  if (/schema|结构约定|校验|JSON/i.test(message)) return /latex|反斜杠|LaTeX/i.test(message) ? "latex_protocol_error" : "schema_mismatch";
  if (/HTTP|状态(?:码)?|返回|status/i.test(message)) return "http_error";
  if (/URL|fetch|连接|代理|网络|socket|ECONN|ENOTFOUND/i.test(message)) return "transport_failure";
  return "unknown";
}

function validateStructuredData<T>(input: StructuredRequest<T>, value: unknown): T {
  if (!input.validate) return value as T;
  try {
    return input.validate(value);
  } catch (error) {
    throw new Error(`模型返回的 JSON 不符合 ${input.schemaName} 结构约定：${summarizeValidationError(error)}`);
  }
}

export function chatCompletionsEndpoint(baseUrl: string): string {
  let normalized = baseUrl.trim().replace(/\/+$/, "");
  if (/generativelanguage\.googleapis\.com\/(v1beta|v1)$/i.test(normalized)) {
    normalized = `${normalized}/openai`;
  }
  return /\/chat\/completions(?:\?.*)?$/i.test(normalized) ? normalized : `${normalized}/chat/completions`;
}

function recordModelCall<T>(
  config: ModelConfigInput,
  input: StructuredRequest<T>,
  mode: string,
  attempt: number,
  maxAttempts: number,
  userPromptText: string,
  responseFormat: Record<string, unknown> | undefined,
  reasoningEffort: AppliedReasoningEffort | undefined,
  response: ModelHttpResult | undefined,
  durationMs: number,
  error?: unknown,
  outcome: ModelCallOutcome = error ? "failed" : "completed",
  retryDelayMs?: number
) {
  if (!input.operationId) return;
  const streamError = error instanceof ModelStreamError ? error : undefined;
  const streamMetrics = streamError?.streamMetrics;
  const metricSource = response ?? streamMetrics;
  const loggedImages = [
    ...(input.staticPrefixImages ?? []),
    ...(input.images ?? [])
  ].map(imageLogMetadata);
  const partialResponse = !response && (streamError?.partialContent || streamError?.partialReasoningContent)
    ? {
        status: 200,
        raw: "",
        ...(streamError.partialContent ? { content: redactSecrets(streamError.partialContent) } : {}),
        ...(streamError.partialReasoningContent ? { reasoningContent: redactSecrets(streamError.partialReasoningContent) } : {})
      }
    : undefined;
  const details: ModelCallLogDetails = {
    kind: "model_call",
    callId: crypto.randomUUID(),
    model: input.model,
    ...(input.routeKey ? { routeKey: input.routeKey } : {}),
    configuration: {
      name: config.name,
      baseUrl: redactSecrets(config.baseUrl.replace(/\/+$/, ""))
    },
    schemaName: input.schemaName,
    outputMode: mode,
    attempt,
    maxAttempts,
    durationMs,
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
    ...(metricSource?.responseHeadersMs !== undefined ? { responseHeadersMs: metricSource.responseHeadersMs } : {}),
    ...(metricSource?.firstContentMs !== undefined ? { firstContentMs: metricSource.firstContentMs } : {}),
    ...(metricSource?.streamDurationMs !== undefined ? { streamDurationMs: metricSource.streamDurationMs } : {}),
    ...(metricSource?.outputChars !== undefined ? { outputChars: metricSource.outputChars } : {}),
    ...(metricSource?.streamEventCount !== undefined ? { streamEventCount: metricSource.streamEventCount } : {}),
    ...(metricSource?.streamContentMode ? { streamContentMode: metricSource.streamContentMode } : {}),
    ...(metricSource?.usage ? { usage: metricSource.usage as ModelCallLogDetails["usage"] } : {}),
    request: {
      systemPrompt: redactSecrets(input.system),
      userPrompt: redactSecrets(userPromptText),
      images: loggedImages,
      ...(responseFormat ? { responseFormat } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {})
    },
    ...(response ? {
      response: {
        status: response.status,
        raw: redactSecrets(response.raw),
        ...(contentFromRaw(response.raw) ? { content: redactSecrets(contentFromRaw(response.raw) as string) } : {}),
        ...(reasoningFromRaw(response.raw) ? { reasoningContent: redactSecrets(reasoningFromRaw(response.raw) as string) } : {})
      }
    } : partialResponse ? { response: partialResponse } : {}),
    ...(error ? {
      error: redactSecrets(error instanceof Error ? error.message : String(error)),
      errorClass: classifyModelCallError(error)
    } : {})
  };
  const message = outcome === "completed"
    ? `模型调用完成：${input.schemaName}`
    : outcome === "retrying"
      ? `模型调用暂时失败，准备重试：${input.schemaName}`
      : outcome === "strict_rejected"
        ? `严格 JSON Schema 请求被上游拒绝：${input.schemaName}`
        : `模型调用失败：${input.schemaName}`;
  logEvent(
    input.operationId,
    "model",
    "model_call",
    message,
    details,
    outcome === "completed" ? "success" : outcome === "failed" || outcome === "strict_rejected" ? "error" : "warning",
    outcome === "completed" ? "completed" : outcome === "failed" || outcome === "strict_rejected" ? "failed" : "progress"
  );
}

async function request(
  config: ModelConfigInput,
  body: Record<string, unknown>,
  deadline: ReturnType<typeof createModelRequestDeadline>,
  operationId?: string,
  singleHttpRequest = false,
  onStreamProgress?: ModelStreamProgressCallback
): Promise<ModelHttpResult> {
  const { signal } = deadline;
  await assertSafeModelBaseUrl(config.baseUrl);
  signal.throwIfAborted();
  const endpoint = chatCompletionsEndpoint(config.baseUrl);
  const safeEndpointForLogs = redactSecrets(endpoint);
  const dispatcher = getOutboundProxyDispatcher();
  const transportLabel = dispatcher ? "通过代理请求" : "直连请求";
  const startedAt = performance.now();
  const trimmedApiKey = config.apiKey?.trim();
  const buildRequestInit = (requestBody: Record<string, unknown>): RequestInit & { dispatcher?: unknown } => ({
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      "User-Agent": MODEL_CLIENT_USER_AGENT,
      ...(trimmedApiKey ? { Authorization: `Bearer ${trimmedApiKey}` } : {}),
      ...cloudflareAccessHeaders(endpoint),
      ...openCodeSessionHeaders(endpoint, config.apiKey, operationId)
    },
    body: JSON.stringify(requestBody),
    signal,
    ...(dispatcher ? { dispatcher } : {})
  });
  const fetchResult = async (requestBody: Record<string, unknown>): Promise<ModelHttpResult> => {
    let response: Response;
    try {
      response = await fetch(endpoint, buildRequestInit(requestBody));
    } catch (error) {
      if (signal.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`模型${transportLabel} URL ${safeEndpointForLogs} 失败：${redactSecrets(reason)}`);
    }
    const responseHeadersMs = Math.round(performance.now() - startedAt);
    onStreamProgress?.({
      phase: "headers",
      headersMs: responseHeadersMs,
      reasoningChars: 0,
      outputChars: 0
    });
    let responseBody: ModelResponseBody;
    try {
      responseBody = response.status >= 200 && response.status < 300
        ? await readModelResponseBody(response, startedAt, deadline, (update) => {
          onStreamProgress?.({
            ...update,
            headersMs: responseHeadersMs
          });
        })
        : { raw: await readModelErrorBody(response, signal) };
    } catch (error) {
      if (error instanceof ModelStreamError) {
        error.streamMetrics.responseHeadersMs = responseHeadersMs;
      }
      throw error;
    }
    const usage = responseBody.usage ?? usageFromRaw(responseBody.raw);
    if (response.status >= 300 && response.status < 400) {
      throw new Error("模型服务返回了重定向；为防止凭据被转发，必须直接配置最终 HTTPS 地址");
    }
    return {
      raw: responseBody.raw,
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
      durationMs: Math.round(performance.now() - startedAt),
      responseHeadersMs,
      ...(responseBody.firstContentMs !== undefined ? { firstContentMs: responseBody.firstContentMs } : {
        ...(responseBody.raw.trim() ? { firstContentMs: Math.round(performance.now() - startedAt) } : {})
      }),
      ...(responseBody.streamDurationMs !== undefined ? { streamDurationMs: responseBody.streamDurationMs } : {}),
      ...(responseBody.outputChars !== undefined ? { outputChars: responseBody.outputChars } : { outputChars: contentFromRaw(responseBody.raw)?.length ?? responseBody.raw.length }),
      ...(responseBody.streamEventCount !== undefined ? { streamEventCount: responseBody.streamEventCount } : {}),
      ...(responseBody.streamContentMode ? { streamContentMode: responseBody.streamContentMode } : {}),
      ...(usage ? { usage } : {}),
      server: response.headers.get("server") ?? undefined,
      contentType: response.headers.get("content-type") ?? undefined,
      cfRay: response.headers.get("cf-ray") ?? undefined
    };
  };

  let payload: Record<string, unknown> = singleHttpRequest
    ? { ...body, stream: false }
    : { ...body, stream: true, stream_options: { include_usage: true } };

  let result = await fetchResult(payload);
  // Silently strip optional OpenAI extensions (`stream_options`, `prompt_cache_key`) when an
  // upstream gateway returns 400/422 explicitly rejecting them.
  for (let stripRound = 0; stripRound < 2; stripRound += 1) {
    if (result.status !== 400 && result.status !== 422) break;
    const rejectStreamOptions = "stream_options" in payload && /(?:stream_options|include_usage)/i.test(result.raw);
    const rejectPromptCacheKey = "prompt_cache_key" in payload && /prompt_cache_key/i.test(result.raw);
    if (!rejectStreamOptions && !rejectPromptCacheKey) break;
    const nextPayload = { ...payload };
    if (rejectStreamOptions) delete nextPayload.stream_options;
    if (rejectPromptCacheKey) delete nextPayload.prompt_cache_key;
    payload = nextPayload;
    result = await fetchResult(payload);
  }
  return result;
}

function buildImageBlocks(images: Array<{ mimeType: string; base64: string; label?: string; detail?: "low" | "high" | "auto" }> | undefined): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const image of images ?? []) {
    if (image.label) blocks.push({ type: "text", text: image.label });
    blocks.push({
      type: "image_url",
      image_url: { url: `data:${image.mimeType};base64,${image.base64}`, detail: image.detail ?? "high" }
    });
  }
  return blocks;
}

export async function callStructured<T>(
  config: ModelConfigInput,
  input: StructuredRequest<T>
): Promise<{ data: T; durationMs: number; outputMode: string }> {
  throwIfOperationCancelled(input.operationId);
  const totalImageCount = (input.staticPrefixImages?.length ?? 0) + (input.images?.length ?? 0);
  if (totalImageCount > 0 && !config.supportsBase64Images) {
    throw new Error("当前全局模型配置未启用 Base64 图片，无法执行包含图片的模型调用");
  }
  const protectedInput: StructuredRequest<T> = {
    ...input,
    system: `${applyModelRouteSystemPrompt(input.system, input.routeKey ? config.modelRoutes?.[input.routeKey] : undefined)}\n\n${SAFE_LATEX_PROTOCOL_INSTRUCTION}`
  };
  const staticPrefixImageBlocks = buildImageBlocks(protectedInput.staticPrefixImages);
  const dynamicImageBlocks = buildImageBlocks(protectedInput.images);

  // Strict Prompt Caching block order:
  // [staticPrefixText (optional), ...staticPrefixImages (optional), prompt, ...images, validationCorrection (retry only, always last)]
  const buildModeUserContent = (correction: string): Array<Record<string, unknown>> => [
    ...(protectedInput.staticPrefixText ? [{ type: "text", text: protectedInput.staticPrefixText }] : []),
    ...staticPrefixImageBlocks,
    { type: "text", text: protectedInput.prompt },
    ...dynamicImageBlocks,
    ...(correction ? [{ type: "text", text: correction }] : [])
  ];

  const buildLoggedUserPrompt = (correction: string): string => [
    ...(protectedInput.staticPrefixText ? [protectedInput.staticPrefixText] : []),
    protectedInput.prompt,
    ...(correction ? [correction] : [])
  ].join("\n\n");

  // The grading contract requires provider-enforced strict structured output.
  // Capability flags are kept in the persisted config for compatibility, but
  // this version deliberately never downgrades to json_object or prompt_json.
  const mode = "json_schema" as const;
  const reasoningEffort = resolveReasoningEffort(protectedInput.reasoningEffort);
  const isAgyCli = isAgyCliBaseUrl(config.baseUrl);
  const endpointKey = endpointConcurrencyKey(config.baseUrl, protectedInput.model);
  const maxAttempts = protectedInput.singleHttpRequest ? 1 : modelRequestAttempts(config.maxRetries);
  let validationCorrection = "";
  const operationSignal = getOperationSignal(protectedInput.operationId);

  for (let attemptNumber = 1; ; attemptNumber += 1) {
    throwIfOperationCancelled(protectedInput.operationId);
    const release = await acquireModelCallSlot(config.maxConcurrency, operationSignal, endpointKey);
    let deadline: ReturnType<typeof createModelRequestDeadline> | undefined;
    let retryDelayMs: number | undefined;
    try {
      deadline = createModelRequestDeadline(config.timeoutMs, operationSignal, !protectedInput.singleHttpRequest);
      const attemptStartedAt = performance.now();
      const attemptStartedIso = new Date().toISOString();
      const liveCallId = crypto.randomUUID();
      let liveHeadersMs: number | undefined;
      let liveFirstContentMs: number | undefined;
      let liveReasoningChars = 0;
      let liveOutputChars = 0;
      let telemetrySettled = false;
      const emitLiveTelemetry = (
        phase: LiveModelStreamPhase,
        update?: { headersMs?: number; firstContentMs?: number; reasoningChars?: number; outputChars?: number }
      ) => {
        if (telemetrySettled) return;
        if (phase === "done" || phase === "error" || phase === "completed" || phase === "failed") {
          telemetrySettled = true;
        }
        if (update?.headersMs !== undefined) liveHeadersMs = update.headersMs;
        if (update?.firstContentMs !== undefined) liveFirstContentMs = update.firstContentMs;
        if (update?.reasoningChars !== undefined) liveReasoningChars = update.reasoningChars;
        if (update?.outputChars !== undefined) liveOutputChars = update.outputChars;
        const elapsedMs = Math.max(0, Math.round(performance.now() - attemptStartedAt));
        const receivedChars = liveReasoningChars + liveOutputChars;
        const activeWindowMs = liveHeadersMs !== undefined ? Math.max(100, elapsedMs - liveHeadersMs) : Math.max(100, elapsedMs);
        publishModelStreamTelemetry({
          callId: liveCallId,
          operationId: protectedInput.operationId ?? "",
          model: protectedInput.model,
          ...(protectedInput.routeKey ? { routeKey: protectedInput.routeKey } : {}),
          schemaName: protectedInput.schemaName,
          attempt: attemptNumber,
          maxAttempts,
          phase,
          startedAt: attemptStartedIso,
          updatedAt: new Date().toISOString(),
          elapsedMs,
          ...(liveHeadersMs !== undefined ? { ttfbMs: liveHeadersMs, headersMs: liveHeadersMs } : {}),
          ...(liveFirstContentMs !== undefined ? { firstContentMs: liveFirstContentMs } : {}),
          receivedChars,
          reasoningChars: liveReasoningChars,
          outputChars: liveOutputChars,
          charsPerSec: receivedChars > 0 ? Math.round((receivedChars / activeWindowMs) * 1000) : 0,
          imagesCount: totalImageCount,
          transport: isAgyCli ? "agy_acp" : "chat_completions"
        });
      };
      emitLiveTelemetry("connecting");
      let httpResult: ModelHttpResult | undefined;
      const modeUserContent = buildModeUserContent(validationCorrection);
      const loggedUserPrompt = buildLoggedUserPrompt(validationCorrection);
      const responseFormat = { type: "json_schema", json_schema: { name: protectedInput.schemaName, strict: true, schema: protectedInput.schema } };
      try {
        throwIfOperationCancelled(protectedInput.operationId);
        if (isAgyCli) {
          await assertSafeModelBaseUrl(config.baseUrl);
          let lastAcpProgressAt = 0;
          let lastAcpPhase: LiveModelStreamPhase = "connecting";
          let lastAcpReasoning = 0;
          let lastAcpOutput = 0;
          const ACP_TELEMETRY_THROTTLE_MS = 150;
          const acpResult = await callAgyAcpStructuredAttempt({
            model: protectedInput.model,
            reasoningEffort,
            system: protectedInput.system,
            ...(protectedInput.staticPrefixText ? { staticPrefixText: protectedInput.staticPrefixText } : {}),
            ...(protectedInput.staticPrefixImages?.length ? { staticPrefixImages: protectedInput.staticPrefixImages } : {}),
            prompt: protectedInput.prompt,
            images: protectedInput.images,
            ...(validationCorrection ? { validationCorrection } : {}),
            schemaName: protectedInput.schemaName,
            schema: protectedInput.schema,
            signal: deadline.signal,
            onProgress: (progress) => {
              if (!protectedInput.singleHttpRequest) {
                deadline!.progress();
              }
              if (progress.headersMs !== undefined) liveHeadersMs = progress.headersMs;
              if (progress.firstContentMs !== undefined) liveFirstContentMs = progress.firstContentMs;
              liveReasoningChars = progress.reasoningChars;
              liveOutputChars = progress.outputChars;
              const phaseChanged = progress.phase !== lastAcpPhase;
              if (!phaseChanged && progress.reasoningChars === lastAcpReasoning && progress.outputChars === lastAcpOutput) {
                return;
              }
              const now = performance.now();
              if (!phaseChanged && now - lastAcpProgressAt < ACP_TELEMETRY_THROTTLE_MS) {
                return;
              }
              lastAcpProgressAt = now;
              lastAcpPhase = progress.phase;
              lastAcpReasoning = progress.reasoningChars;
              lastAcpOutput = progress.outputChars;
              emitLiveTelemetry(progress.phase, {
                ...(progress.headersMs !== undefined ? { headersMs: progress.headersMs } : {}),
                ...(progress.firstContentMs !== undefined ? { firstContentMs: progress.firstContentMs } : {}),
                reasoningChars: progress.reasoningChars,
                outputChars: progress.outputChars
              });
            },
            timeoutMs: config.timeoutMs
          });
          const rawEnvelope = JSON.stringify({
            choices: [{
              message: {
                content: acpResult.content,
                ...(acpResult.reasoningContent ? { reasoning_content: acpResult.reasoningContent } : {})
              },
              finish_reason: acpResult.finishReason
            }],
            ...(acpResult.usage ? {
              usage: {
                ...(acpResult.usage.promptTokens !== undefined ? { prompt_tokens: acpResult.usage.promptTokens } : {}),
                ...(acpResult.usage.completionTokens !== undefined ? { completion_tokens: acpResult.usage.completionTokens } : {}),
                ...(acpResult.usage.reasoningTokens !== undefined ? { reasoning_tokens: acpResult.usage.reasoningTokens } : {}),
                ...(acpResult.usage.cachedPromptTokens !== undefined
                  ? { prompt_tokens_details: { cached_tokens: acpResult.usage.cachedPromptTokens } }
                  : {})
              }
            } : {}),
            _transport: "agy_acp",
            _resolvedModel: acpResult.resolvedModel
          });
          httpResult = {
            raw: rawEnvelope,
            status: 200,
            durationMs: acpResult.durationMs,
            ...(acpResult.responseHeadersMs !== undefined ? { responseHeadersMs: acpResult.responseHeadersMs } : {}),
            ...(acpResult.firstContentMs !== undefined ? { firstContentMs: acpResult.firstContentMs } : {}),
            ...(acpResult.streamDurationMs !== undefined ? { streamDurationMs: acpResult.streamDurationMs } : {}),
            outputChars: acpResult.content.length,
            ...(acpResult.streamEventCount !== undefined ? { streamEventCount: acpResult.streamEventCount } : {}),
            ...(acpResult.streamEventCount ? { streamContentMode: "delta" as const } : {}),
            ...(acpResult.usage ? { usage: acpResult.usage } : {})
          };
          if (acpResult.responseHeadersMs !== undefined) liveHeadersMs = acpResult.responseHeadersMs;
          if (acpResult.firstContentMs !== undefined) liveFirstContentMs = acpResult.firstContentMs;
          liveReasoningChars = acpResult.reasoningContent.length;
          liveOutputChars = acpResult.content.length;
        } else {
          const body: Record<string, unknown> = {
            model: protectedInput.model,
            messages: [
              { role: "system", content: protectedInput.system },
              { role: "user", content: modeUserContent }
            ],
            temperature: 0,
            max_tokens: config.maxOutputTokens
          };
          if (protectedInput.promptCacheKey?.trim()) {
            body.prompt_cache_key = protectedInput.promptCacheKey.trim();
          }
          if (protectedInput.disableDeepSeekThinking) {
            body.reasoning_effort = "none";
            body.thinking = { type: "disabled" };
          } else if (reasoningEffort) {
            body.reasoning_effort = reasoningEffort;
          }
          if (responseFormat) body.response_format = responseFormat;
          httpResult = await request(
            config,
            body,
            deadline,
            protectedInput.operationId,
            protectedInput.singleHttpRequest,
            (update) => emitLiveTelemetry(update.phase, update)
          );
        }
        if (httpResult.status === 429 || httpResult.status === 529) {
          recordEndpointRateLimit(endpointKey, config.maxConcurrency);
        }
        if (httpResult.status < 200 || httpResult.status >= 300) {
          throw new Error(modelHttpError(httpResult));
        }
        if (isHtmlSuccessResponse(httpResult)) {
          throw new Error("模型服务返回了 HTML 页面（HTTP 200）而非 API JSON，请检查 Base URL 是否配置了网页地址而非 OpenAI 兼容 API 路径（通常以 /v1 结尾）");
        }
        recordEndpointSuccess(endpointKey, config.maxConcurrency);
        const modelChoice = extractModelChoice(JSON.parse(httpResult.raw));
        if (modelChoice.finishReason === "length") {
          throw new Error("模型输出达到 Token 上限，结构化 JSON 可能被截断");
        }
        if (modelChoice.finishReason === "content_filter") {
          throw new Error("模型响应被内容过滤器截断");
        }
        const parsedJson = parseJson(modelChoice.content);
        if (isAgyCli) {
          const schemaViolations = validateStrictJsonSchema(parsedJson, protectedInput.schema);
          if (schemaViolations.length > 0) {
            throw new Error(`模型返回的 JSON 不符合 ${protectedInput.schemaName} 严格 Schema 约定：${schemaViolations.slice(0, 5).join("；")}`);
          }
        }
        const data = validateStructuredData(protectedInput, parsedJson);
        emitLiveTelemetry("done", {
          headersMs: httpResult.responseHeadersMs,
          firstContentMs: httpResult.firstContentMs,
          outputChars: httpResult.outputChars ?? modelChoice.content.length
        });
        recordModelCall(
          config,
          protectedInput,
          mode,
          attemptNumber,
          maxAttempts,
          loggedUserPrompt,
          responseFormat,
          reasoningEffort,
          httpResult,
          httpResult.durationMs
        );
        return {
          data,
          durationMs: httpResult.durationMs,
          outputMode: mode
        };
      } catch (error) {
        emitLiveTelemetry("error", {
          headersMs: httpResult?.responseHeadersMs,
          firstContentMs: httpResult?.firstContentMs,
          outputChars: httpResult?.outputChars
        });
        if (operationSignal?.aborted) throw new OperationCancelledError();
        const failure = deadline.signal.aborted && !httpResult ? deadline.signal.reason : error;
        if (isOperationCancelled(failure)) throw failure;
        const lastError = failure instanceof Error ? failure : new Error(String(failure));
        const unsupportedStructuredOutput = isUnsupportedStructuredOutputResponse(httpResult);
        const correctOutput = !validationCorrection && isStructuredContentError(lastError, httpResult);
        const retryTransport = httpResult ? isRetryableModelStatus(httpResult.status, httpResult.raw) : isRetryableModelTransport(lastError);
        if (!unsupportedStructuredOutput && attemptNumber < maxAttempts && (correctOutput || retryTransport)) {
          retryDelayMs = correctOutput ? 0 : modelRetryDelay(attemptNumber, httpResult?.retryAfter);
        }
        if (correctOutput && retryDelayMs !== undefined) {
          validationCorrection = [
            structuredOutputRetryGuidance(protectedInput.schemaName),
            `本地校验摘要：${lastError.message}`
          ].join("\n");
        }
        const auditError = error instanceof ModelStreamError && lastError !== error
          ? new ModelStreamError(
              lastError.message,
              error.streamMetrics,
              lastError,
              error.partialContent,
              error.partialReasoningContent
            )
          : lastError;
        recordModelCall(
          config,
          protectedInput,
          mode,
          attemptNumber,
          maxAttempts,
          loggedUserPrompt,
          responseFormat,
          reasoningEffort,
          httpResult,
          httpResult?.durationMs ?? Math.round(performance.now() - attemptStartedAt),
          auditError,
          retryDelayMs !== undefined ? "retrying" : unsupportedStructuredOutput ? "strict_rejected" : "failed",
          retryDelayMs
        );
        if (retryDelayMs === undefined) throw lastError;
      } finally {
        if (!telemetrySettled) {
          emitLiveTelemetry("error", {
            headersMs: httpResult?.responseHeadersMs,
            firstContentMs: httpResult?.firstContentMs,
            outputChars: httpResult?.outputChars
          });
        }
      }
    } finally {
      deadline?.dispose();
      release();
    }
    await waitForModelRetry(retryDelayMs, operationSignal);
  }
}

/** Share the existing process-wide model-call concurrency guard with other
 * transports (the Responses Agent client is intentionally a separate wire
 * protocol and must not be routed through chat/completions). */
export async function withModelCallSlot<T>(
  config: Pick<ModelConfigInput, "maxConcurrency">,
  operationId: string | undefined,
  task: () => Promise<T>,
  endpointKey = "__shared__"
): Promise<T> {
  throwIfOperationCancelled(operationId);
  const release = await acquireModelCallSlot(config.maxConcurrency, getOperationSignal(operationId), endpointKey);
  try {
    throwIfOperationCancelled(operationId);
    return await task();
  } finally {
    release();
  }
}

export function resolveReviewModelConfig(config: ModelConfigInput, modelOverride?: string): ModelConfigInput {
  const reviewModel = modelOverride?.trim() || config.reviewModel?.trim();
  if (!reviewModel) throw new Error("未配置局部审验模型");
  const effectiveReviewBaseUrl = config.reviewBaseUrl?.trim() || config.baseUrl;
  const reviewApiKey = config.reviewApiKey?.trim();
  if (!reviewApiKey && !isAgyCliBaseUrl(effectiveReviewBaseUrl)) {
    throw new Error("局部审验模型缺少独立 API Key，系统不会使用教师模型密钥代替");
  }
  return {
    ...config,
    baseUrl: effectiveReviewBaseUrl,
    apiKey: reviewApiKey || undefined,
    reviewModel
  };
}

export async function testModelConnection(
  config: ModelConfigInput,
  mode: "text" | "vision" | "review",
  operationId?: string
): Promise<{ ok: true; durationMs: number; model: string; message: string }> {
  const effectiveConfig = mode === "review" ? resolveReviewModelConfig(config) : config;
  const model = mode === "vision"
    ? effectiveConfig.visionModel
    : mode === "review"
      ? effectiveConfig.reviewModel!
      : effectiveConfig.textModel;
  const result = await callStructured<{ status: string }>({
    ...effectiveConfig,
    timeoutMs: Math.min(effectiveConfig.timeoutMs, 15_000),
    maxRetries: Math.min(effectiveConfig.maxRetries, 1),
    maxOutputTokens: Math.min(effectiveConfig.maxOutputTokens, 256)
  }, {
    model,
    system: "Return only valid JSON. Do not include markdown.",
    prompt: mode === "vision" || mode === "review"
      ? "Inspect the supplied RGB test image. Return {\"status\":\"ok\"}."
      : "Return {\"status\":\"ok\"}.",
    images: mode === "vision" || mode === "review" ? [{
      mimeType: "image/png",
      base64: VISION_CONNECTION_TEST_PNG,
      label: "[视觉连接测试图：128x128 RGB PNG]"
    }] : undefined,
    schemaName: "connection_test",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: { status: { type: "string" } },
      required: ["status"]
    },
    validate: (value) => {
      const candidate = value as { status?: unknown };
      if (!candidate || typeof candidate.status !== "string") {
        throw new Error("status 必须是字符串");
      }
      return { status: candidate.status };
    },
    operationId
  });
  return {
    ok: true,
    durationMs: result.durationMs,
    model,
    message: `连接成功，结构化输出模式：${result.outputMode}`
  };
}
