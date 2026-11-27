/**
 * @deprecated [FROZEN LEGACY PIPELINE]
 * 旧版 Responses Agent 传输客户端已正式废弃，禁止做进一步改动和调用。
 * 所有大题与小题批改请统一走 NextGen 引擎 (`server/nextgenGrading/index.ts`)。
 */
import { createHash } from "node:crypto";
import { assertLegacyPipelineDisabled } from "./legacyPipelineDeprecation.js";
import sharp from "sharp";
import {
  decodeSafeLatexTokens,
  findDamagedLatexControlPath,
  repairLatexJsonEscapes,
  SAFE_LATEX_PROTOCOL_INSTRUCTION
} from "../shared/formulaProtocol.js";
import type { LiveModelStreamPhase, ModelConfigInput, ModelRouteKey, TeacherReasoningEffort } from "../shared/types.js";
import { assertSafeModelBaseUrl } from "./outboundUrlPolicy.js";
import { getOutboundProxyDispatcher } from "./outboundTransport.js";
import { findInvalidFormulaPath } from "./formulaValidation.js";
import {
  getOperationSignal,
  isOperationCancelled,
  logEvent,
  OperationCancelledError,
  publishModelStreamTelemetry,
  throwIfOperationCancelled
} from "./systemLog.js";
import {
  cloudflareAccessHeaders,
  endpointConcurrencyKey,
  recordEndpointRateLimit,
  recordEndpointSuccess,
  withModelCallSlot
} from "./modelClient.js";
import {
  cancelReaderOnAbort, createModelRequestDeadline, isRetryableModelStatus, isRetryableModelTransport,
  modelRequestAttempts, modelRetryDelay, ModelStreamProviderError, readModelErrorBody, readModelResponseText, waitForModelRetry
} from "./modelRequestPolicy.js";
import { redactSecrets } from "./secretRedaction.js";

type JsonSchema = Record<string, unknown>;

export interface ResponsesAgentImageInput {
  mimeType: "image/webp";
  base64: string;
  label?: string;
  imageId?: string;
  detail?: "low" | "high" | "auto";
}

export interface ResponsesAgentToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ResponsesAgentFunctionCall {
  id?: string;
  callId: string;
  name: string;
  arguments: string;
}

export interface ResponsesAgentCallInput<T = unknown> {
  config: ModelConfigInput;
  baseUrl: string;
  apiKey: string;
  model: string;
  routeKey?: ModelRouteKey;
  instructions: string;
  promptCacheKey?: string;
  input: unknown[];
  images?: ResponsesAgentImageInput[];
  tools?: ResponsesAgentToolDefinition[];
  schemaName: string;
  schema: JsonSchema;
  validate?: (value: unknown) => T;
  reasoningEffort?: TeacherReasoningEffort;
  operationId?: string;
  round: number;
  toolChoice?: unknown;
}

export interface ResponsesAgentCallResult<T = unknown> {
  data?: T;
  raw: string;
  response: Record<string, unknown>;
  outputItems: unknown[];
  functionCalls: ResponsesAgentFunctionCall[];
  messageText?: string;
  responseId?: string;
  status?: string;
  durationMs: number;
  usage?: Record<string, unknown>;
  reasoningItemCount: number;
}

function responseStatus(response: Record<string, unknown>): string {
  return typeof response.status === "string" ? response.status.trim().toLowerCase() : "";
}

function responseStatusDetail(response: Record<string, unknown>): string {
  const details: string[] = [];
  const detail = response.incomplete_details;
  if (detail && typeof detail === "object") {
    const reason = (detail as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim()) details.push(`原因：${reason.trim()}`);
  }
  const responseError = response.error;
  if (typeof responseError === "string" && responseError.trim()) {
    details.push(`错误：${redactSecrets(responseError.trim())}`);
  } else if (responseError && typeof responseError === "object") {
    const errorValue = responseError as { code?: unknown; message?: unknown };
    const code = typeof errorValue.code === "string" && errorValue.code.trim() ? `${errorValue.code.trim()}：` : "";
    const message = typeof errorValue.message === "string" ? errorValue.message.trim() : "";
    if (code || message) details.push(`错误：${redactSecrets(`${code}${message}`)}`);
  }
  return details.length ? `（${details.join("；")}）` : "";
}

function outputItemType(item: unknown): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const type = (item as { type?: unknown }).type;
  return typeof type === "string" ? type : undefined;
}

function responsesEndpoint(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  if (!normalized) throw new Error("Responses Agent 缺少 API Base URL");
  if (/\/responses$/i.test(normalized)) return normalized;
  if (/\/chat\/completions$/i.test(normalized)) {
    throw new Error("Responses Agent 必须配置 Responses API 地址，不能使用 /chat/completions");
  }
  return `${normalized}/responses`;
}

const PROCESS_OPENCODE_RESPONSES_SESSION_ID = `ses_${crypto.randomUUID().replace(/-/g, "")}`;

function openCodeResponsesSessionHeaders(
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
  return { "x-opencode-session": PROCESS_OPENCODE_RESPONSES_SESSION_ID };
}

function imageMetadata(image: ResponsesAgentImageInput) {
  const bytes = Buffer.from(image.base64, "base64");
  return {
    ...(image.label ? { label: redactSecrets(image.label) } : {}),
    ...(image.imageId ? { imageId: image.imageId } : {}),
    mimeType: image.mimeType,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

function reasoningValue(value: TeacherReasoningEffort | undefined): string | undefined {
  return value;
}

function extractOutputItems(response: Record<string, unknown>): unknown[] {
  return Array.isArray(response.output) ? response.output : [];
}

function extractFunctionCalls(outputItems: unknown[]): ResponsesAgentFunctionCall[] {
  return outputItems.flatMap((item): ResponsesAgentFunctionCall[] => {
    if (!item || typeof item !== "object") return [];
    const value = item as { type?: unknown; id?: unknown; call_id?: unknown; name?: unknown; arguments?: unknown };
    if (value.type !== "function_call" || typeof value.call_id !== "string" || typeof value.name !== "string" || typeof value.arguments !== "string") return [];
    return [{
      ...(typeof value.id === "string" ? { id: value.id } : {}),
      callId: value.call_id,
      name: value.name,
      arguments: value.arguments
    }];
  });
}

/**
 * A Responses tool turn must be replayed losslessly.  In particular, every
 * function_call output item needs one valid call_id and call ids must be
 * unique.  Keeping this check at the transport boundary prevents the caller
 * from accidentally appending only a filtered subset of output items and
 * receiving a confusing provider-side "missing tool output" error.
 */
function validateFunctionCallItems(outputItems: unknown[], functionCalls: ResponsesAgentFunctionCall[]): void {
  const functionItems = outputItems.filter((item) => outputItemType(item) === "function_call");
  if (functionItems.length !== functionCalls.length) {
    throw new Error("Responses Agent 返回了格式不完整的 function_call，未进行工具结果重放");
  }
  const ids = new Set<string>();
  for (const call of functionCalls) {
    if (ids.has(call.callId)) throw new Error(`Responses Agent 返回了重复的 function_call call_id：${call.callId}`);
    ids.add(call.callId);
  }
}

function extractMessageText(response: Record<string, unknown>): string | undefined {
  if (typeof response.output_text === "string" && response.output_text.trim()) return response.output_text;
  const outputItems = extractOutputItems(response);
  const fragments = outputItems.flatMap((item): string[] => {
    if (!item || typeof item !== "object") return [];
    const value = item as { type?: unknown; content?: unknown };
    if (value.type !== "message" || !Array.isArray(value.content)) return [];
    return value.content.flatMap((content): string[] => {
      if (!content || typeof content !== "object") return [];
      const part = content as { type?: unknown; text?: unknown };
      return part.type === "output_text" && typeof part.text === "string" ? [part.text] : [];
    });
  });
  return fragments.join("\n").trim() || undefined;
}

function parseJsonText(value: string, schemaName: string): unknown {
  const cleaned = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const repaired = repairLatexJsonEscapes(cleaned);
  try {
    const parsed = JSON.parse(repaired.json) as unknown;
    const damagedPath = findDamagedLatexControlPath(parsed);
    if (damagedPath) {
      throw new Error(`Responses Agent JSON 在 ${damagedPath} 中包含被控制字符损坏的 LaTeX 命令`);
    }
    const decoded = decodeSafeLatexTokens(parsed);
    const formulaIssue = findInvalidFormulaPath(decoded);
    if (formulaIssue) {
      throw new Error(`Responses Agent JSON 在 ${formulaIssue.path} 中包含无法由 KaTeX 渲染的公式：${formulaIssue.reason}`);
    }
    return decoded;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Responses Agent JSON")) throw error;
    throw new Error(`Responses Agent 未返回完整的 ${schemaName} JSON：${error instanceof Error ? error.message : String(error)}`);
  }
}

function protectedInstructions(value: string): string {
  return `${value.trim()}\n\n${SAFE_LATEX_PROTOCOL_INSTRUCTION}`;
}

function summarizeValidationError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: PropertyKey[]; message?: string }> }).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues.slice(0, 5).map((issue) => `${issue.path?.length ? issue.path.map(String).join(".") : "根对象"}: ${issue.message ?? "字段不符合约定"}`).join("；");
    }
  }
  return error instanceof Error ? error.message : String(error);
}

function modelError(status: number, raw: string): string {
  const body = redactSecrets(raw.slice(0, 1_000));
  if (body.trimStart().startsWith("<")) return `Responses Agent 服务返回 HTML（HTTP ${status}），请检查 Base URL 是否指向 /v1 或兼容服务的 /responses；未回退到 Chat Completions`;
  return `Responses Agent 服务返回 ${status}：${body}`;
}

type ResponsesPayload = {
  raw: string;
  response: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function streamOutputIndex(event: Record<string, unknown>): number | undefined {
  return typeof event.output_index === "number" && Number.isInteger(event.output_index) && event.output_index >= 0
    ? event.output_index
    : undefined;
}

type ResponsesStreamProgressCallback = (update: {
  phase: LiveModelStreamPhase;
  firstContentMs?: number;
  reasoningChars: number;
  outputChars: number;
}) => void;

/**
 * Read a Responses SSE stream and retain the same complete response shape used
 * by the non-streaming path.  The completed event is authoritative when a
 * compatible gateway provides it; the output-item map is a conservative
 * fallback for gateways that omit the embedded response object.
 */
async function readResponsesStream(
  httpResponse: Response,
  requestStartedAt: number,
  deadline: ReturnType<typeof createModelRequestDeadline>,
  onStreamProgress?: ResponsesStreamProgressCallback
): Promise<ResponsesPayload> {
  if (!httpResponse.body) throw new Error("Responses Agent 流式响应没有可读取的响应体");
  const reader = httpResponse.body.getReader();
  const detach = cancelReaderOnAbort(reader, deadline.signal);
  const decoder = new TextDecoder();
  let pending = "";
  const outputItems = new Map<number, Record<string, unknown>>();
  const functionArguments = new Map<string, string>();
  const outputTextDeltas = new Map<string, string>();
  const reasoningTextDeltas = new Map<string, string>();
  let terminalType: string | undefined;
  let terminalResponse: Record<string, unknown> | undefined;
  let nextOutputIndex = 0;
  let firstContentAt: number | undefined;
  let lastProgressAt = 0;
  let lastReportedReasoning = 0;
  let lastReportedOutput = 0;
  let lastReportedPhase: LiveModelStreamPhase = "headers";
  const STREAM_TELEMETRY_THROTTLE_MS = 150;

  const currentCharTotals = () => {
    let reasoningChars = 0;
    for (const value of reasoningTextDeltas.values()) reasoningChars += value.length;
    let outputChars = 0;
    for (const value of outputTextDeltas.values()) outputChars += value.length;
    for (const value of functionArguments.values()) outputChars += value.length;
    return { reasoningChars, outputChars };
  };

  const emitStreamProgress = (force = false) => {
    if (!onStreamProgress) return;
    const { reasoningChars, outputChars } = currentCharTotals();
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
      ...(firstContentAt !== undefined ? { firstContentMs: Math.round(firstContentAt - requestStartedAt) } : {}),
      reasoningChars,
      outputChars
    });
  };

  const findOutputIndex = (event: Record<string, unknown>): number | undefined => {
    const direct = streamOutputIndex(event);
    if (direct !== undefined) return direct;
    const itemId = typeof event.item_id === "string" ? event.item_id : undefined;
    if (!itemId) return undefined;
    for (const [index, item] of outputItems) {
      if (item.id === itemId) return index;
    }
    return undefined;
  };

  const resolveDeltaKey = (event: Record<string, unknown>): { key: string; index?: number } => {
    const itemId = typeof event.item_id === "string" && event.item_id ? event.item_id : undefined;
    const index = findOutputIndex(event);
    const currentItem = index === undefined ? undefined : outputItems.get(index);
    const key = itemId
      ?? (typeof currentItem?.id === "string" && currentItem.id ? currentItem.id : undefined)
      ?? (index !== undefined ? `idx:${index}` : "default");
    return { key, index };
  };

  const mergeOutputItem = (event: Record<string, unknown>, item: Record<string, unknown>) => {
    const index = streamOutputIndex(event) ?? (typeof item.id === "string"
      ? [...outputItems.entries()].find(([, existing]) => existing.id === item.id)?.[0]
      : undefined) ?? nextOutputIndex++;
    const previous = outputItems.get(index) ?? {};
    const merged: Record<string, unknown> = { ...previous, ...item };
    const itemKey = typeof merged.id === "string" && merged.id ? merged.id : `idx:${index}`;
    const argumentsText = functionArguments.get(itemKey);
    if (argumentsText !== undefined && (typeof merged.arguments !== "string" || !merged.arguments)) {
      merged.arguments = argumentsText;
    }
    const accumulatedText = outputTextDeltas.get(itemKey) ?? outputTextDeltas.get(`idx:${index}`);
    if (accumulatedText && merged.type === "message") {
      const hasContentText = Array.isArray(merged.content)
        && merged.content.some((part) => isRecord(part) && part.type === "output_text" && typeof part.text === "string" && part.text.length > 0);
      if (!hasContentText) {
        merged.content = [{ type: "output_text", text: accumulatedText }];
      }
    }
    const accumulatedReasoning = reasoningTextDeltas.get(itemKey) ?? reasoningTextDeltas.get(`idx:${index}`);
    if (accumulatedReasoning && merged.type === "reasoning") {
      const hasSummary = Array.isArray(merged.summary) && merged.summary.length > 0;
      if (!hasSummary) {
        merged.summary = [{ type: "summary_text", text: accumulatedReasoning }];
      }
    }
    outputItems.set(index, merged);
    nextOutputIndex = Math.max(nextOutputIndex, index + 1);
  };

  const consumeEvent = (payload: string) => {
    if (!payload || payload === "[DONE]") return;
    let event: Record<string, unknown>;
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (!isRecord(parsed)) return;
      event = parsed;
    } catch {
      throw new Error("Responses Agent 流式响应包含无法解析的 SSE JSON");
    }
    const type = typeof event.type === "string" ? event.type : "";
    if (type === "error") {
      const payload = isRecord(event.error) ? event.error : event;
      const message = typeof payload.message === "string" ? redactSecrets(payload.message.slice(0, 800)) : "上游返回错误事件";
      throw new ModelStreamProviderError(`Responses Agent 流式响应报错：${message}`, payload);
    }
    if (typeof event.delta === "string" && event.delta && /^response\.(?:output_text|refusal|reasoning(?:_text|_summary_text)?|function_call_arguments)\.delta$/.test(type)) {
      deadline.progress();
    }
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      if (isRecord(event.item)) {
        mergeOutputItem(event, event.item);
        if (type.endsWith(".done") && ["message", "reasoning", "function_call"].includes(String(event.item.type))) deadline.progress();
      }
    } else if (type === "response.output_text.delta" || type === "response.output_text.done") {
      const { key, index } = resolveDeltaKey(event);
      if (type.endsWith(".done")) {
        if (typeof event.text === "string" && event.text) {
          if (firstContentAt === undefined) firstContentAt = performance.now();
          outputTextDeltas.set(key, event.text);
        }
      } else if (typeof event.delta === "string" && event.delta) {
        if (firstContentAt === undefined) firstContentAt = performance.now();
        outputTextDeltas.set(key, `${outputTextDeltas.get(key) ?? ""}${event.delta}`);
      }
      const latestText = outputTextDeltas.get(key);
      if (latestText !== undefined) {
        const targetIndex = index ?? (typeof event.item_id === "string"
          ? [...outputItems.entries()].find(([, item]) => item.id === event.item_id)?.[0]
          : undefined);
        if (targetIndex !== undefined) {
          const target = outputItems.get(targetIndex) ?? { type: "message", role: "assistant" };
          outputItems.set(targetIndex, {
            ...target,
            type: target.type ?? "message",
            content: [{ type: "output_text", text: latestText }]
          });
        }
      }
      emitStreamProgress(false);
    } else if (/^response\.reasoning(?:_text|_summary_text)?\.(?:delta|done)$/.test(type)) {
      const { key, index } = resolveDeltaKey(event);
      if (type.endsWith(".done")) {
        if (typeof event.text === "string" && event.text) {
          reasoningTextDeltas.set(key, event.text);
        }
      } else if (typeof event.delta === "string" && event.delta) {
        reasoningTextDeltas.set(key, `${reasoningTextDeltas.get(key) ?? ""}${event.delta}`);
      }
      const latestReasoning = reasoningTextDeltas.get(key);
      if (latestReasoning !== undefined && index !== undefined) {
        const target = outputItems.get(index) ?? { type: "reasoning" };
        outputItems.set(index, {
          ...target,
          type: target.type ?? "reasoning",
          summary: [{ type: "summary_text", text: latestReasoning }]
        });
      }
      emitStreamProgress(false);
    } else if (type === "response.function_call_arguments.delta" || type === "response.function_call_arguments.done") {
      const itemId = typeof event.item_id === "string" ? event.item_id : undefined;
      const index = findOutputIndex(event);
      const currentItem = index === undefined ? undefined : outputItems.get(index);
      const key = itemId ?? (typeof currentItem?.id === "string" ? currentItem.id : undefined);
      if (key) {
        if (type.endsWith(".done")) {
          if (typeof event.arguments === "string") {
            if (event.arguments && firstContentAt === undefined) firstContentAt = performance.now();
            functionArguments.set(key, event.arguments);
          }
        } else if (typeof event.delta === "string") {
          if (event.delta && firstContentAt === undefined) firstContentAt = performance.now();
          functionArguments.set(key, `${functionArguments.get(key) ?? ""}${event.delta}`);
        }
        const targetIndex = index ?? [...outputItems.entries()].find(([, item]) => item.id === key)?.[0];
        if (targetIndex !== undefined) {
          const target = outputItems.get(targetIndex) ?? {};
          outputItems.set(targetIndex, { ...target, arguments: functionArguments.get(key) ?? "" });
        }
        emitStreamProgress(false);
      }
    }
    if (type === "response.completed" || type === "response.failed" || type === "response.incomplete" || type === "response.cancelled") {
      terminalType = type;
      terminalResponse = isRecord(event.response) ? event.response : undefined;
    }
  };

  const consumeFrames = (value: string) => {
    pending += value;
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop() ?? "";
    for (const frame of frames) {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("\n");
      consumeEvent(data);
      if (terminalType) break;
    }
  };

  try {
    while (!terminalType) {
      const chunk = await reader.read();
      deadline.signal.throwIfAborted();
      if (chunk.done) break;
      consumeFrames(decoder.decode(chunk.value, { stream: true }));
    }
    if (!terminalType) {
      consumeFrames(decoder.decode());
      if (pending.trim()) {
        const data = pending
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice("data:".length).trim())
          .join("\n");
        consumeEvent(data);
      }
    }
  } finally {
    detach();
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  emitStreamProgress(true);
  if (!terminalType) throw new Error("Responses Agent 流式响应未返回完成事件");
  const assembledItems = [...outputItems.entries()].sort(([left], [right]) => left - right).map(([, item]) => item);
  const fallbackOutputText = [...outputTextDeltas.values()].join("").trim();
  const response: Record<string, unknown> = terminalResponse ? { ...terminalResponse } : {
    status: terminalType.replace(/^response\./, ""),
    output: assembledItems
  };
  if (!Array.isArray(response.output) && assembledItems.length > 0) {
    response.output = assembledItems;
  }
  if (!extractMessageText(response) && fallbackOutputText) {
    response.output_text = fallbackOutputText;
    if (!Array.isArray(response.output) || response.output.length === 0) {
      response.output = [{ type: "message", role: "assistant", content: [{ type: "output_text", text: fallbackOutputText }] }];
    }
  }
  return { raw: JSON.stringify(response), response };
}

async function readResponsesPayload(
  httpResponse: Response,
  requestStartedAt: number,
  deadline: ReturnType<typeof createModelRequestDeadline>,
  onStreamProgress?: ResponsesStreamProgressCallback
): Promise<ResponsesPayload> {
  const contentType = httpResponse.headers.get("content-type") ?? "";
  if (/text\/event-stream/i.test(contentType)) {
    return readResponsesStream(httpResponse, requestStartedAt, deadline, onStreamProgress);
  }
  const raw = await readModelResponseText(httpResponse, deadline.signal);
  try {
    const response = JSON.parse(raw) as unknown;
    if (!isRecord(response)) throw new Error("响应 JSON 不是对象");
    const text = extractMessageText(response);
    if (onStreamProgress && text) {
      onStreamProgress({
        phase: "streaming",
        firstContentMs: Math.round(performance.now() - requestStartedAt),
        reasoningChars: 0,
        outputChars: text.length
      });
    }
    return { raw, response };
  } catch (error) {
    throw new Error(`Responses Agent 返回不是 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
}

interface ResponsesUsageMetrics {
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  cachedPromptTokens?: number;
  totalTokens?: number;
}

export function extractResponsesUsage(rawUsage: unknown): ResponsesUsageMetrics | undefined {
  if (!rawUsage || typeof rawUsage !== "object") return undefined;
  const usage = rawUsage as {
    input_tokens?: unknown;
    output_tokens?: unknown;
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    reasoning_tokens?: unknown;
    cached_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    prompt_cache_hit_tokens?: unknown;
    cached_prompt_tokens?: unknown;
    input_tokens_details?: { cached_tokens?: unknown };
    prompt_tokens_details?: { cached_tokens?: unknown };
    output_tokens_details?: { reasoning_tokens?: unknown };
    completion_tokens_details?: { reasoning_tokens?: unknown };
  };
  const promptTokens = typeof usage.input_tokens === "number"
    ? usage.input_tokens
    : (typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : undefined);
  const completionTokens = typeof usage.output_tokens === "number"
    ? usage.output_tokens
    : (typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined);
  const reasoningCandidates = [
    usage.output_tokens_details?.reasoning_tokens,
    usage.completion_tokens_details?.reasoning_tokens,
    usage.reasoning_tokens
  ];
  const reasoningTokens = reasoningCandidates.find((value): value is number => typeof value === "number");
  const cachedCandidates = [
    usage.input_tokens_details?.cached_tokens,
    usage.prompt_tokens_details?.cached_tokens,
    usage.cached_tokens,
    usage.cache_read_input_tokens,
    usage.prompt_cache_hit_tokens,
    usage.cached_prompt_tokens
  ];
  const cachedPromptTokens = cachedCandidates.find((value): value is number => typeof value === "number");
  const totalTokens = typeof usage.total_tokens === "number"
    ? usage.total_tokens
    : (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined);

  if (
    promptTokens === undefined
    && completionTokens === undefined
    && reasoningTokens === undefined
    && cachedPromptTokens === undefined
    && totalTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {})
  };
}

function logResponsesCall(input: ResponsesAgentCallInput, endpoint: string, result: {
  status: number;
  raw: string;
  durationMs: number;
  responseHeadersMs?: number;
  outputItems: unknown[];
  functionCalls: ResponsesAgentFunctionCall[];
  usage?: Record<string, unknown>;
}, attempt: number, maxAttempts: number, error?: unknown, retryDelayMs?: number) {
  if (!input.operationId) return;
  const inputImages = (input.images ?? []).map(imageMetadata);
  const retrying = retryDelayMs !== undefined;
  const outcome = retrying ? "准备重试" : error ? "调用失败" : "调用完成";
  const parsedUsage = extractResponsesUsage(result.usage);
  logEvent(input.operationId, "model", "model_call", `Responses Agent ${outcome}：${input.schemaName}`, {
    kind: "model_call",
    model: input.model,
    ...(input.routeKey ? { routeKey: input.routeKey } : {}),
    configuration: { name: "Responses Agent", baseUrl: redactSecrets(endpoint.replace(/\/responses$/, "")) },
    schemaName: input.schemaName,
    outputMode: "responses_text_json_schema",
    attempt,
    maxAttempts,
    round: input.round,
    ...(retrying ? { retryDelayMs } : {}),
    durationMs: result.durationMs,
    ...(result.responseHeadersMs !== undefined ? { responseHeadersMs: result.responseHeadersMs } : {}),
    ...(parsedUsage ? { usage: parsedUsage } : {}),
    request: {
      systemPrompt: redactSecrets(protectedInstructions(input.instructions)),
      userPrompt: "Responses Agent input items are recorded in the local agent audit",
      images: inputImages,
      responseFormat: { type: "json_schema", name: input.schemaName, strict: true, schema: input.schema },
      ...(reasoningValue(input.reasoningEffort) ? { reasoningEffort: reasoningValue(input.reasoningEffort) } : {})
    },
    response: {
      status: result.status,
      raw: redactSecrets(result.raw)
    },
    ...(result.functionCalls.length ? { functionCalls: result.functionCalls.map((call) => ({ callId: call.callId, name: call.name })) } : {}),
    ...(error ? { error: redactSecrets(error instanceof Error ? error.message : String(error)) } : {})
  }, retrying ? "warning" : error ? "error" : "success", retrying ? "progress" : error ? "failed" : "completed");
}

class ResponsesRetry extends Error {
  readonly code = "RESPONSES_RETRY";

  constructor(error: Error, readonly delayMs: number) {
    super(error.message, { cause: error });
  }
}

async function requestResponses<T>(input: ResponsesAgentCallInput<T>, attempt: number, maxAttempts: number): Promise<ResponsesAgentCallResult<T>> {
  throwIfOperationCancelled(input.operationId);
  const endpoint = responsesEndpoint(input.baseUrl);
  await assertSafeModelBaseUrl(endpoint);
  const dispatcher = getOutboundProxyDispatcher();
  const startedAt = performance.now();
  const startedIso = new Date().toISOString();
  const liveCallId = crypto.randomUUID();
  let callLogged = false;
  let httpStatus = 0;
  let responseHeadersMs: number | undefined;
  let liveFirstContentMs: number | undefined;
  let liveReasoningChars = 0;
  let liveOutputChars = 0;
  let telemetrySettled = false;
  let retryAfter: string | null = null;
  let rawErrorBody = "";
  let receivingResponse = true;
  const emitLiveTelemetry = (
    phase: LiveModelStreamPhase,
    update?: { headersMs?: number; firstContentMs?: number; reasoningChars?: number; outputChars?: number }
  ) => {
    if (telemetrySettled) return;
    if (phase === "done" || phase === "error" || phase === "completed" || phase === "failed") {
      telemetrySettled = true;
    }
    if (update?.headersMs !== undefined) responseHeadersMs = update.headersMs;
    if (update?.firstContentMs !== undefined) liveFirstContentMs = update.firstContentMs;
    if (update?.reasoningChars !== undefined) liveReasoningChars = update.reasoningChars;
    if (update?.outputChars !== undefined) liveOutputChars = update.outputChars;
    const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
    const receivedChars = liveReasoningChars + liveOutputChars;
    const activeWindowMs = responseHeadersMs !== undefined ? Math.max(100, elapsedMs - responseHeadersMs) : Math.max(100, elapsedMs);
    publishModelStreamTelemetry({
      callId: liveCallId,
      operationId: input.operationId ?? "",
      model: input.model,
      routeKey: input.routeKey ?? "large_question_responses_agent",
      schemaName: input.schemaName,
      attempt,
      maxAttempts,
      phase,
      startedAt: startedIso,
      updatedAt: new Date().toISOString(),
      elapsedMs,
      ...(responseHeadersMs !== undefined ? { ttfbMs: responseHeadersMs, headersMs: responseHeadersMs } : {}),
      ...(liveFirstContentMs !== undefined ? { firstContentMs: liveFirstContentMs } : {}),
      receivedChars,
      reasoningChars: liveReasoningChars,
      outputChars: liveOutputChars,
      charsPerSec: receivedChars > 0 ? Math.round((receivedChars / activeWindowMs) * 1000) : 0,
      imagesCount: input.images?.length ?? 0,
      transport: "responses_agent"
    });
  };
  const recordCall = (result: {
    status: number;
    raw: string;
    durationMs: number;
    outputItems: unknown[];
    functionCalls: ResponsesAgentFunctionCall[];
    usage?: Record<string, unknown>;
  }, error?: unknown, retryDelayMs?: number) => {
    if (callLogged) return;
    callLogged = true;
    logResponsesCall(input, endpoint, { ...result, responseHeadersMs }, attempt, maxAttempts, error, retryDelayMs);
  };
  const operationSignal = getOperationSignal(input.operationId);
  const deadline = createModelRequestDeadline(input.config.responsesAgent?.timeoutMs ?? input.config.timeoutMs, operationSignal);
  emitLiveTelemetry("connecting");
  try {
    const inputItems = input.input.length > 0
      ? input.input
      : [{
          role: "user",
          content: [
            { type: "input_text", text: "请按 instructions 完成任务。" },
            ...(input.images ?? []).flatMap((image) => [
              ...(image.label ? [{ type: "input_text", text: image.label }] : []),
              { type: "input_image", image_url: `data:${image.mimeType};base64,${image.base64}`, detail: image.detail ?? "high" }
            ])
          ]
        }];
    const body: Record<string, unknown> = {
      model: input.model,
      instructions: protectedInstructions(input.instructions),
      input: inputItems,
      store: false,
      stream: true,
      parallel_tool_calls: true,
      max_output_tokens: input.config.responsesAgent?.maxOutputTokens ?? input.config.maxOutputTokens,
      text: {
        format: {
          type: "json_schema",
          name: input.schemaName,
          strict: true,
          schema: input.schema
        }
      },
      include: ["reasoning.encrypted_content"]
    };
    if (input.promptCacheKey?.trim()) {
      body.prompt_cache_key = input.promptCacheKey.trim();
    }
    const reasoning = reasoningValue(input.reasoningEffort);
    if (reasoning) body.reasoning = { effort: reasoning };
    if (input.tools?.length) {
      body.tools = input.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: true
      }));
      body.tool_choice = input.toolChoice ?? "auto";
    } else if (input.toolChoice !== undefined) {
      body.tool_choice = input.toolChoice;
    }
    const trimmedApiKey = input.apiKey?.trim();
    const buildRequestInit = (payload: Record<string, unknown>): RequestInit & { dispatcher?: unknown } => ({
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        ...(trimmedApiKey ? { Authorization: `Bearer ${trimmedApiKey}` } : {}),
        "User-Agent": "Hengzhun-Physics-Grading/0.1",
        ...cloudflareAccessHeaders(endpoint),
        ...openCodeResponsesSessionHeaders(endpoint, input.apiKey, input.operationId)
      },
      body: JSON.stringify(payload),
      signal: deadline.signal,
      ...(dispatcher ? { dispatcher } : {})
    });
    const concurrencyKey = endpointConcurrencyKey(input.baseUrl, input.model);
    let httpResponse: Response;
    let httpErrorThrown = false;
    try {
      httpResponse = await fetch(endpoint, buildRequestInit(body));
      httpStatus = httpResponse.status;
      if (httpResponse.status === 400 && "prompt_cache_key" in body) {
        const probeError = await readModelErrorBody(httpResponse, deadline.signal);
        if (/prompt_cache_key/i.test(probeError)) {
          const fallbackBody = { ...body };
          delete fallbackBody.prompt_cache_key;
          httpResponse = await fetch(endpoint, buildRequestInit(fallbackBody));
          httpStatus = httpResponse.status;
        } else {
          rawErrorBody = probeError;
          retryAfter = httpResponse.headers.get("retry-after");
          httpErrorThrown = true;
          throw new Error(modelError(httpResponse.status, rawErrorBody));
        }
      }
      responseHeadersMs = Math.round(performance.now() - startedAt);
      emitLiveTelemetry("headers", { headersMs: responseHeadersMs });
    } catch (error) {
      deadline.signal.throwIfAborted();
      if (httpErrorThrown) throw error;
      throw new Error(`Responses Agent URL ${redactSecrets(endpoint)} 请求失败：${redactSecrets(error instanceof Error ? error.message : String(error))}`);
    }
    if (httpResponse.status === 429 || httpResponse.status === 529) {
      recordEndpointRateLimit(concurrencyKey, input.config.maxConcurrency);
    }
    if (httpResponse.status < 200 || httpResponse.status >= 300) {
      retryAfter = httpResponse.headers.get("retry-after");
      rawErrorBody = await readModelErrorBody(httpResponse, deadline.signal);
      throw new Error(modelError(httpResponse.status, rawErrorBody));
    }
    recordEndpointSuccess(concurrencyKey, input.config.maxConcurrency);
    const { raw, response } = await readResponsesPayload(httpResponse, startedAt, deadline, (update) => {
      emitLiveTelemetry(update.phase, {
        headersMs: responseHeadersMs,
        ...update
      });
    });
    receivingResponse = false;
    const durationMs = Math.round(performance.now() - startedAt);
    const outputItems = extractOutputItems(response);
    const functionCalls = extractFunctionCalls(outputItems);
    const messageText = extractMessageText(response);
    const result: ResponsesAgentCallResult<T> = {
      raw,
      response,
      outputItems,
      functionCalls,
      ...(messageText ? { messageText } : {}),
      ...(typeof response.id === "string" ? { responseId: response.id } : {}),
      ...(typeof response.status === "string" ? { status: response.status } : {}),
      durationMs,
      ...(response.usage && typeof response.usage === "object" ? { usage: response.usage as Record<string, unknown> } : {}),
      reasoningItemCount: outputItems.filter((item) => item && typeof item === "object" && (item as { type?: unknown }).type === "reasoning").length
    };
    const status = responseStatus(response);
    if (status !== "completed") {
      const statusLabel = status || "缺少 status";
      const unusable = new Error(`Responses Agent 返回不可用状态：${statusLabel}${responseStatusDetail(response)}`);
      recordCall({ status: httpResponse.status, raw, durationMs, outputItems, functionCalls, usage: result.usage }, unusable);
      throw unusable;
    }
    try {
      validateFunctionCallItems(outputItems, functionCalls);
      if (functionCalls.length === 0) {
        if (!messageText) throw new Error("Responses Agent 未返回最终结构化消息");
        const parsed = parseJsonText(messageText, input.schemaName);
        if (input.validate) {
          try {
            result.data = input.validate(parsed);
          } catch (error) {
            throw new Error(`Responses Agent 返回的 JSON 不符合 ${input.schemaName} 结构约定：${summarizeValidationError(error)}`);
          }
        } else {
          result.data = parsed as T;
        }
      }
    } catch (error) {
      recordCall({ status: httpResponse.status, raw, durationMs, outputItems, functionCalls, usage: result.usage }, error);
      throw error;
    }
    emitLiveTelemetry("done", {
      headersMs: responseHeadersMs,
      outputChars: Math.max(liveOutputChars, messageText?.length ?? 0)
    });
    recordCall({ status: httpResponse.status, raw, durationMs, outputItems, functionCalls, usage: result.usage });
    return result;
  } catch (error) {
    emitLiveTelemetry("error", { headersMs: responseHeadersMs });
    if (operationSignal?.aborted) throw new OperationCancelledError();
    if (isOperationCancelled(error)) throw error;
    const failure = deadline.signal.aborted && (httpStatus === 0 || (httpStatus >= 200 && httpStatus < 300))
      ? deadline.signal.reason : error;
    const lastError = failure instanceof Error ? failure : new Error(String(failure));
    const transient = httpStatus >= 300 ? isRetryableModelStatus(httpStatus, rawErrorBody)
      : receivingResponse && isRetryableModelTransport(lastError);
    const retryDelayMs = transient && attempt < maxAttempts ? modelRetryDelay(attempt, retryAfter) : undefined;
    recordCall({
      status: httpStatus,
      raw: rawErrorBody,
      durationMs: Math.round(performance.now() - startedAt),
      outputItems: [],
      functionCalls: []
    }, lastError, retryDelayMs);
    if (retryDelayMs !== undefined) throw new ResponsesRetry(lastError, retryDelayMs);
    throw lastError;
  } finally {
    if (!telemetrySettled) {
      emitLiveTelemetry("error", { headersMs: responseHeadersMs });
    }
    deadline.dispose();
  }
}

/** @deprecated 旧版 Responses Agent 客户端已正式废弃，禁止调用和进一步改动。 */
export async function callResponsesAgent<T>(input: ResponsesAgentCallInput<T>): Promise<ResponsesAgentCallResult<T>> {
  assertLegacyPipelineDisabled("旧版 Responses Agent 客户端 (callResponsesAgent)");
  const maxAttempts = modelRequestAttempts(input.config.maxRetries);
  const operationSignal = getOperationSignal(input.operationId);
  const concurrencyKey = endpointConcurrencyKey(input.baseUrl, input.model);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withModelCallSlot(
        input.config,
        input.operationId,
        () => requestResponses(input, attempt, maxAttempts),
        concurrencyKey
      );
    } catch (error) {
      if (!(error instanceof ResponsesRetry)) throw error;
      await waitForModelRetry(error.delayMs, operationSignal);
    }
  }
}

const connectionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: { status: { type: "string" } }
} as const;

/** @deprecated 旧版 Responses Agent 连接测试已正式废弃，禁止调用和进一步改动。 */
export async function testResponsesAgentConnection(
  config: ModelConfigInput,
  operationId?: string
): Promise<{ ok: true; durationMs: number; model: string; message: string }> {
  assertLegacyPipelineDisabled("旧版 Responses Agent 连接测试 (testResponsesAgentConnection)");
  const agent = config.responsesAgent;
  if (!agent?.baseUrl?.trim() || !agent.model?.trim() || !agent.apiKey?.trim()) {
    throw new Error("Responses Agent 连接测试需要完整的 Base URL、模型和 API Key");
  }
  const startedAt = performance.now();
  const testImage = await sharp({
    create: { width: 128, height: 128, channels: 3, background: { r: 245, g: 245, b: 245 } }
  }).webp({ quality: 90 }).toBuffer();
  const baseRequest = {
    config,
    baseUrl: agent.baseUrl,
    apiKey: agent.apiKey,
    model: agent.model,
    instructions: "只输出当前请求 schema 定义的 JSON，不要输出 Markdown。",
    schemaName: "responses_agent_connection_test",
    schema: connectionSchema,
    validate: (value: unknown) => {
      const status = value && typeof value === "object" && typeof (value as { status?: unknown }).status === "string"
        ? (value as { status: string }).status
        : "";
      if (!status) throw new Error("status 必须是字符串");
      return { status };
    },
    reasoningEffort: agent.reasoningEffort,
    operationId
  } satisfies Omit<ResponsesAgentCallInput<{ status: string }>, "input" | "round">;
  await callResponsesAgent({
    ...baseRequest,
    input: [{ role: "user", content: [{ type: "input_text", text: "返回 {status: \"ok\"}。" }] }],
    round: 1
  });
  const visionImage: ResponsesAgentImageInput = { mimeType: "image/webp", base64: testImage.toString("base64"), label: "[Responses Agent 视觉连接测试图：128x128 WebP q90]", imageId: "connection-test" };
  await callResponsesAgent({
    ...baseRequest,
    input: [{ role: "user", content: [{ type: "input_text", text: "查看这张 WebP 测试图，返回 {status: \"ok\"}。" }, { type: "input_image", image_url: `data:image/webp;base64,${visionImage.base64}`, detail: "high" }] }],
    images: [visionImage],
    round: 2
  });
  const tool = {
    name: "connection_probe",
    description: "返回连接测试的固定字符串。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["value"],
      properties: { value: { type: "string" } }
    }
  } satisfies ResponsesAgentToolDefinition;
  const toolInput = [{ role: "user", content: [{ type: "input_text", text: "请调用 connection_probe，参数 value=ok；收到工具结果后输出 {status: \"ok\"}。" }, { type: "input_image", image_url: `data:image/webp;base64,${visionImage.base64}`, detail: "high" }] }];
  const toolCall = await callResponsesAgent({
    ...baseRequest,
    input: toolInput,
    images: [visionImage],
    tools: [tool],
    toolChoice: { type: "function", name: "connection_probe" },
    round: 3
  });
  const functionCall = toolCall.functionCalls[0];
  if (!functionCall) throw new Error("Responses Agent 未返回严格 function_call");
  await callResponsesAgent({
    ...baseRequest,
    input: [...toolInput, ...toolCall.outputItems, { type: "function_call_output", call_id: functionCall.callId, output: [{ type: "input_text", text: JSON.stringify({ ok: true, value: "ok" }) }] }],
    images: [visionImage],
    tools: [tool],
    round: 4
  });
  return {
    ok: true,
    durationMs: Math.round(performance.now() - startedAt),
    model: agent.model,
    message: "Responses API 文本、视觉、strict function calling 与最终 strict JSON Schema 均通过"
  };
}
