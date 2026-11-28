import { beforeEach, describe, expect, it, vi } from "vitest";
import { SAFE_LATEX_BACKSLASH_TOKEN } from "../shared/formulaProtocol.js";
import type { ModelCallLogDetails, ModelConfigInput } from "../shared/types.js";
import {
  callStructured,
  chatCompletionsEndpoint,
  endpointConcurrencyKey,
  getEndpointConcurrencyStateForTests,
  resetEndpointConcurrencyForTests,
  testModelConnection,
  withModelCallSlot
} from "./modelClient.js";
import {
  beginOperation,
  clearCompletedLogs,
  forceStopOperation,
  getLogSnapshot,
  getOperationModelCalls,
  releaseOperationModelCalls
} from "./systemLog.js";

const config: ModelConfigInput = {
  name: "test",
  baseUrl: "https://example.test/v1",
  apiKey: "sk-api-secret-value",
  visionModel: "vision-model",
  textModel: "text-model",
  timeoutMs: 1000,
  maxRetries: 0,
  maxConcurrency: 1,
  maxOutputTokens: 1024,
  unreadableReviewThreshold: 2,
  supportsJsonSchema: true,
  supportsJsonObject: true,
  supportsBase64Images: true,
  enabled: true
};

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

function failedSseResponse(message: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error(message));
    }
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

function sseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

describe("model call audit logging", () => {
  beforeEach(() => {
    clearCompletedLogs();
    resetEndpointConcurrencyForTests();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends standard API headers and scoped Cloudflare Access service-token headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HENGZHUN_CLOUDFLARE_ACCESS_HOST", "example.test");
    vi.stubEnv("HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_ID", "access-client-id");
    vi.stubEnv("HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_SECRET", "access-client-secret");

    await testModelConnection(config, "text");

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Accept).toContain("text/event-stream");
    expect(headers.Accept).toContain("application/json");
    expect(headers["User-Agent"]).toBe("Hengzhun-Physics-Grading/0.1");
    expect(headers["CF-Access-Client-Id"]).toBe("access-client-id");
    expect(headers["CF-Access-Client-Secret"]).toBe("access-client-secret");
  });

  it("does not send Cloudflare Access credentials to a different model host", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HENGZHUN_CLOUDFLARE_ACCESS_HOST", "another.example.test");
    vi.stubEnv("HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_ID", "access-client-id");
    vi.stubEnv("HENGZHUN_CLOUDFLARE_ACCESS_CLIENT_SECRET", "access-client-secret");

    await testModelConnection(config, "text");

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["CF-Access-Client-Id"]).toBeUndefined();
    expect(headers["CF-Access-Client-Secret"]).toBeUndefined();
  });

  it("connects through the configured model proxy to the configured URL", async () => {
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HENGZHUN_MODEL_PROXY_URL", "http://127.0.0.1:7897");

    await testModelConnection(config, "text");

    const requestInit = fetchMock.mock.calls[0][1] as RequestInit & { dispatcher?: unknown };
    expect(requestInit.dispatcher).toBeDefined();
    expect(fetchMock.mock.calls[0][0]).toBe("https://example.test/v1/chat/completions");
  });

  it("reports the model URL when the proxy request cannot connect", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED")));
    vi.stubEnv("HENGZHUN_MODEL_PROXY_URL", "http://127.0.0.1:7897");

    await expect(testModelConnection({ ...config, supportsJsonSchema: false, supportsJsonObject: false }, "text"))
      .rejects.toThrow("模型通过代理请求 URL https://example.test/v1/chat/completions 失败：connect ECONNREFUSED");
  });

  it("retries a transient proxy transport failure with the dispatcher", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HENGZHUN_MODEL_PROXY_URL", "http://127.0.0.1:7897");

    await testModelConnection({ ...config, maxRetries: 1 }, "text");

    const firstDispatcher = (fetchMock.mock.calls[0][1] as RequestInit & { dispatcher?: unknown }).dispatcher;
    const secondDispatcher = (fetchMock.mock.calls[1][1] as RequestInit & { dispatcher?: unknown }).dispatcher;
    expect(firstDispatcher).toBeDefined();
    expect(secondDispatcher).toBe(firstDispatcher);
  });

  it("allows explicitly bypassing the outbound proxy", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HENGZHUN_MODEL_PROXY_URL", "direct");

    await testModelConnection(config, "text");

    const requestInit = fetchMock.mock.calls[0][1] as RequestInit & { dispatcher?: unknown };
    expect(requestInit.dispatcher).toBeUndefined();
  });

  it("explains a Cloudflare HTML block instead of reporting a JSON parse failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      "<html><title>Attention Required! | Cloudflare</title><h1>Sorry, you have been blocked</h1></html>",
      { status: 403, headers: { "Content-Type": "text/html", Server: "cloudflare", "CF-RAY": "test-ray" } }
    )));

    await expect(testModelConnection({ ...config, supportsJsonSchema: false, supportsJsonObject: false }, "text"))
      .rejects.toThrow("Cloudflare 拦截了模型 API 请求（403，CF-RAY test-ray）");
  });

  it("records prompts and the raw response without persisting credentials or image base64", async () => {
    const imageBase64 = Buffer.from("private-image-bytes").toString("base64");
    const rawResponse = JSON.stringify({
      id: "response-id",
      choices: [{ message: { content: "{\"status\":\"ok\"}" } }]
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(rawResponse, {
      status: 200,
      headers: { "Content-Type": "application/json" }
    })));

    await callStructured<{ status: string }>(config, {
      model: config.visionModel,
      system: "系统提示词，密钥样例 sk-prompt-secret 不应出现在日志中。",
      prompt: "这是完整的用户 Prompt。",
      images: [{ mimeType: "image/png", base64: imageBase64, label: "[学生作答原图]" }],
      schemaName: "audit_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"]
      },
      operationId: "operation-audit-test"
    });

    const entry = getLogSnapshot(20).entries.find((item) => item.step === "model_call");
    expect(entry).toBeDefined();
    const details = entry?.details as ModelCallLogDetails;
    expect(details.callId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(details.request.systemPrompt).toContain("[REDACTED]");
    expect(details.request.systemPrompt).toContain("JSON 的反斜杠转义由本地程序负责");
    expect(details.request.systemPrompt).not.toContain(SAFE_LATEX_BACKSLASH_TOKEN);
    expect(details.request.userPrompt).toBe("这是完整的用户 Prompt。");
    expect(details.request.images).toHaveLength(1);
    expect(details.request.images[0]).toMatchObject({
      label: "[学生作答原图]",
      mimeType: "image/png",
      bytes: Buffer.from("private-image-bytes").length
    });
    expect(details.response?.raw).toBe(rawResponse);
    expect(details.response?.content).toBe("{\"status\":\"ok\"}");
    expect(details.responseHeadersMs).toEqual(expect.any(Number));
    expect(details.firstContentMs).toEqual(expect.any(Number));
    expect(details.outputChars).toBe("{\"status\":\"ok\"}".length);
    expect(JSON.stringify(details)).not.toContain(config.apiKey);
    expect(JSON.stringify(details)).not.toContain(imageBase64);
    expect(JSON.stringify(details)).not.toContain("sk-prompt-secret");
    const historyCalls = getOperationModelCalls("operation-audit-test");
    expect(historyCalls).toHaveLength(1);
    expect(historyCalls[0].details.response?.raw).toBe(rawResponse);
    expect(historyCalls[0].details.request.images[0].sha256).toBe(details.request.images[0].sha256);
    clearCompletedLogs();
    expect(getOperationModelCalls("operation-audit-test")).toHaveLength(1);
    releaseOperationModelCalls("operation-audit-test");
    expect(getOperationModelCalls("operation-audit-test")).toHaveLength(0);
  });

  it("applies the configured route System Prompt before the mandatory safety protocol", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await callStructured<{ status: string }>({
      ...config,
      modelRoutes: {
        large_question_answer_triage: {
          endpoint: "teacher",
          model: config.visionModel,
          systemPrompt: "只补充首轮答案转录要求",
          systemPromptMode: "append"
        }
      }
    }, {
      model: config.visionModel,
      routeKey: "large_question_answer_triage",
      system: "当前步骤内置提示词",
      prompt: "返回状态",
      schemaName: "route_system_prompt_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"]
      }
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    const systemMessage = body.messages?.find((message) => message.role === "system");
    expect(systemMessage?.content).toContain("当前步骤内置提示词");
    expect(systemMessage?.content).toContain("只补充首轮答案转录要求");
    expect(systemMessage?.content).toContain("JSON 的反斜杠转义由本地程序负责");
    expect(systemMessage?.content).not.toContain(SAFE_LATEX_BACKSLASH_TOKEN);
  });

  it("captures a retryable failure as a warning and the eventual successful raw response", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("temporary failure", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "retry_history_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"]
      },
      operationId: "operation-retry-history"
    });

    const calls = getOperationModelCalls("operation-retry-history");
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.status)).toEqual(["progress", "completed"]);
    expect(calls[0].level).toBe("warning");
    expect(calls[0].details.callId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(calls[0].details.errorClass).toBe("http_error");
    expect(calls[0].details.response?.raw).toBe("temporary failure");
    expect(calls[1].details.response?.content).toBe("{\"status\":\"ok\"}");
    expect(calls[1].details.callId).toMatch(/^[0-9a-f-]{36}$/i);
    releaseOperationModelCalls("operation-retry-history");
  });

  it("requests SSE and reconstructs fragmented structured JSON before validation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ delta: { role: "assistant" }, finish_reason: null }] }),
      sseData({ choices: [{ delta: { content: '{"status":' } }] }),
      sseData({ choices: [{ delta: { content: '"ok"}' } }] }),
      sseData({ choices: [{ delta: {}, finish_reason: "stop" }] }),
      "data: [DONE]\n\n"
    ]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ status: string }>(config, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "streaming_json_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"]
      },
      operationId: "streaming-metrics-test"
    });

    expect(result.data).toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).response_format.type).toBe("json_schema");
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(requestBody.stream).toBe(true);
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Accept).toContain("text/event-stream");
    const call = getOperationModelCalls("streaming-metrics-test")[0];
    expect(call.details.streamContentMode).toBe("delta");
    expect(call.details.streamEventCount).toBe(4);
    expect(call.details.outputChars).toBe('{"status":"ok"}'.length);
    expect(call.details.firstContentMs).toEqual(expect.any(Number));
    releaseOperationModelCalls("streaming-metrics-test");
  });

  it("treats streamed message.content values as complete snapshots", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ message: { content: '{"status":"empty"}' } }] }),
      sseData({ choices: [{ message: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }),
      "data: [DONE]\n\n"
    ]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "streaming_message_snapshot_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string", enum: ["ok"] } },
        required: ["status"]
      }
    });

    expect(result.data).toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).response_format.type).toBe("json_schema");
  });

  it("rejects mixed streamed content protocols instead of concatenating them", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ delta: { content: '{"status":"' } }] }),
      sseData({ choices: [{ message: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }),
      "data: [DONE]\n\n"
    ])));

    await expect(callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "streaming_mixed_protocol_test",
      schema: { type: "object" }
    })).rejects.toThrow("混用了 delta 和 message_snapshot");
  });

  it("retries one time after a stream closes before [DONE]", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(sseResponse([
        sseData({ choices: [{ delta: { content: '{"status":"ok"' } }] })
      ]))
      .mockResolvedValueOnce(sseResponse([
        sseData({ choices: [{ delta: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }),
        "data: [DONE]\n\n"
      ]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "stream_interrupted_retry_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] }
    });

    expect(result.data).toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).stream).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).stream).toBe(true);
  });

  it("retries when an upstream stream is reported as terminated", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(failedSseResponse("terminated"))
      .mockResolvedValueOnce(sseResponse([
        sseData({ choices: [{ delta: { content: '{\"status\":\"ok\"}' }, finish_reason: "stop" }] }),
        "data: [DONE]\n\n"
      ]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "terminated_stream_retry_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] }
    });

    expect(result.data).toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries an upstream response.completed disconnect with streaming", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(sseResponse([
        sseData({ error: { message: "stream error: stream disconnected before completion: stream closed before response.completed", type: "upstream_error" } })
      ]))
      .mockResolvedValueOnce(sseResponse([
        sseData({ choices: [{ delta: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }),
        "data: [DONE]\n\n"
      ]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "upstream_disconnect_stream_retry_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
      operationId: "upstream-disconnect-stream-retry"
    });

    expect(result.data).toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).stream).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).stream).toBe(true);
    const failedCall = getOperationModelCalls("upstream-disconnect-stream-retry")[0];
    expect(failedCall.details.streamEventCount).toBe(1);
    expect(failedCall.details.outputChars).toBe(0);
    expect(failedCall.details.streamDurationMs).toEqual(expect.any(Number));
    expect(failedCall.details.responseHeadersMs).toEqual(expect.any(Number));
    releaseOperationModelCalls("upstream-disconnect-stream-retry");
  });

  it("treats a stream with finish_reason but no [DONE] as interrupted", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ delta: { content: '{"status":"ok"}' }, finish_reason: "stop" }] })
    ])));

    await expect(callStructured<{ status: string }>({
      ...config,
      maxRetries: 0,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "stream_finish_without_done_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] }
    })).rejects.toThrow("[DONE] 前中断");
  });

  it("does not fan out a 524 failure into other output modes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("gateway timeout", {
      status: 524,
      headers: { "Content-Type": "application/json" }
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({ ...config, maxRetries: 2 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "no_524_mode_fanout_test",
      schema: { type: "object" }
    })).rejects.toThrow("524");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails without switching output mode when the provider rejects strict response_format", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "json_schema response_format is not supported" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}' } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "format_strict_rejection_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] }
    })).rejects.toThrow("模型服务返回 400");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).response_format.type).toBe("json_schema");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).stream).toBe(true);
  });

  it("fails without switching output mode when the gateway hides a schema rejection as an upstream 400", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "Upstream request failed" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}' } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "opaque_strict_rejection_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] }
    })).rejects.toThrow("模型服务返回 400");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).response_format.type).toBe("json_schema");
  });

  it("uses one global retry budget instead of retrying every output mode", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "not-json" } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "still-not-json" } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "global_retry_budget_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"]
      }
    })).rejects.toThrow("完整有效的 JSON");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps structure correction at one extra attempt even with transport retries available", async () => {
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "not-json" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({ ...config, maxRetries: 2 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "per_mode_retry_cap_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"]
      }
    })).rejects.toThrow("完整有效的 JSON");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a 503 even when the error body never finishes", async () => {
    const cancel = vi.fn();
    const fault = new Response(new ReadableStream({ cancel }), { status: 503 });
    const fetchMock = vi.fn().mockResolvedValueOnce(fault).mockResolvedValueOnce(sseResponse([
      sseData({ choices: [{ delta: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }),
      "data: [DONE]\n\n"
    ]));
    vi.stubGlobal("fetch", fetchMock);
    await expect(callStructured({ ...config, timeoutMs: 10_000, maxRetries: 1 }, {
      model: config.textModel, system: "Return JSON.", prompt: "Return status.", schemaName: "stalled_503", schema: { type: "object" }
    })).resolves.toMatchObject({ data: { status: "ok" } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  }, 3_000);

  it("uses the configured retry budget across SSE provider errors and HTTP errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(sseResponse([sseData({ error: { code: 503, message: "busy" } })]))
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(sseResponse([
        sseData({ choices: [{ delta: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }), "data: [DONE]\n\n"
      ]));
    vi.stubGlobal("fetch", fetchMock);
    await expect(callStructured({ ...config, maxRetries: 2 }, {
      model: config.textModel, system: "Return JSON.", prompt: "Return status.", schemaName: "transport_budget", schema: { type: "object" }
    })).resolves.toMatchObject({ data: { status: "ok" } });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps a stream alive beyond its initial deadline while reasoning and content advance", async () => {
    vi.useFakeTimers();
    try {
      const encoder = new TextEncoder();
      const response = new Response(new ReadableStream({
        start(controller) {
          setTimeout(() => controller.enqueue(encoder.encode(sseData({ choices: [{ delta: { reasoning_content: "thinking" } }] }))), 800);
          setTimeout(() => controller.enqueue(encoder.encode(sseData({ choices: [{ delta: { content: '{"status":' } }] }))), 1_500);
          setTimeout(() => {
            controller.enqueue(encoder.encode(sseData({ choices: [{ delta: { content: '"ok"}' }, finish_reason: "stop" }] }) + "data: [DONE]\n\n"));
            controller.close();
          }, 2_200);
        }
      }), { headers: { "Content-Type": "text/event-stream" } });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      const request = callStructured(config, {
        model: config.textModel, system: "Return JSON.", prompt: "Return status.", schemaName: "progress_deadline", schema: { type: "object" }
      });
      const assertion = expect(request).resolves.toMatchObject({ data: { status: "ok" } });
      await vi.advanceTimersByTimeAsync(2_200);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("expires an idle stream even while SSE keepalives arrive", async () => {
    vi.useFakeTimers();
    try {
      const encoder = new TextEncoder();
      const cancel = vi.fn();
      const response = new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sseData({ choices: [{ delta: { reasoning_content: "thinking" } }] })));
          setTimeout(() => controller.enqueue(encoder.encode(": keepalive\n\n")), 800);
        },
        cancel
      }), { headers: { "Content-Type": "text/event-stream" } });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      const request = callStructured(config, {
        model: config.textModel, system: "Return JSON.", prompt: "Return status.", schemaName: "idle_deadline", schema: { type: "object" }
      });
      const assertion = expect(request).rejects.toThrow("连续输出间隔超时");
      await vi.advanceTimersByTimeAsync(1_010);
      await assertion;
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the slot while backing off and cancels a pending retry", async () => {
    const operationId = beginOperation("grading", "批改测试", "vision_direct_grade");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503, headers: { "Retry-After": "10" } }))
      .mockResolvedValueOnce(sseResponse([
        sseData({ choices: [{ delta: { content: '{}' }, finish_reason: "stop" }] }), "data: [DONE]\n\n"
      ]));
    vi.stubGlobal("fetch", fetchMock);
    const input = { model: config.textModel, system: "Return JSON.", prompt: "Return status.", schemaName: "cancel_backoff", schema: { type: "object" } };
    const request = callStructured({ ...config, maxRetries: 1 }, { ...input, operationId });
    const assertion = expect(request).rejects.toThrow("任务已被用户强制停止");
    await vi.waitFor(() => expect(getOperationModelCalls(operationId)[0]?.details.retryDelayMs).toBe(10_000));
    await callStructured(config, input);
    expect(forceStopOperation(operationId)).not.toBeNull();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    releaseOperationModelCalls(operationId);
  });

  it("rejects streamed JSON when the provider ends with the token limit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ delta: { content: '{"status":"ok"' }, finish_reason: null }] }),
      sseData({ choices: [{ delta: {}, finish_reason: "length" }] }),
      "data: [DONE]\n\n"
    ])));

    await expect(callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "streaming_truncated_json_test",
      schema: { type: "object" }
    })).rejects.toThrow("Token 上限");
  });

  it("does not fall back to non-streaming when the provider rejects streaming", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "stream is not supported" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "streaming_fallback_test",
      schema: { type: "object" }
    })).rejects.toThrow("stream is not supported");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).stream).toBe(true);
  });

  it("retries a structurally valid but semantically incomplete response", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"items":[]}' } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"items":["L1"]}' } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ items: string[] }>({ ...config, maxRetries: 1 }, {
      model: config.visionModel,
      system: "Return all required items.",
      prompt: "Return the required items.",
      schemaName: "semantic_completeness_retry_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { items: { type: "array", items: { type: "string" } } },
        required: ["items"]
      },
      validate: (value) => {
        const items = (value as { items?: unknown }).items;
        if (!Array.isArray(items) || items.length === 0) throw new Error("结果缺少必需项目");
        return value as { items: string[] };
      },
      operationId: "operation-semantic-completeness-retry"
    });

    expect(result.data).toEqual({ items: ["L1"] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getOperationModelCalls("operation-semantic-completeness-retry").map((call) => call.status))
      .toEqual(["progress", "completed"]);
    expect(getOperationModelCalls("operation-semantic-completeness-retry")[0].details.error)
      .toContain("结果缺少必需项目");
    const secondRequest = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      messages?: Array<{ content?: unknown }>;
    };
    expect(JSON.stringify(secondRequest.messages?.[1]?.content)).toContain("结果缺少必需项目");
    expect(JSON.stringify(secondRequest.messages?.[1]?.content)).toContain("不要原样重复上一轮结果");
    expect(JSON.stringify(secondRequest.messages?.[1]?.content)).toContain("schemaName 是 semantic_completeness_retry_test");
    expect(JSON.stringify(secondRequest.messages?.[1]?.content)).not.toContain("direct_vision_grading");
    releaseOperationModelCalls("operation-semantic-completeness-retry");
  });

  it("passes all three configured reasoning efforts through to the provider and audit log", async () => {
    const efforts = ["low", "medium", "high"] as const;
    const operationId = "operation-reasoning-efforts";
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    vi.stubGlobal("fetch", fetchMock);

    for (const reasoningEffort of efforts) {
      await callStructured<{ status: string }>(config, {
        model: config.textModel,
        system: "Return JSON.",
        prompt: "Return status.",
        schemaName: `reasoning_${reasoningEffort}`,
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { status: { type: "string" } },
          required: ["status"]
        },
        reasoningEffort,
        operationId
      });
    }

    const requestBodies = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)));
    expect(requestBodies.map((body) => body.reasoning_effort)).toEqual(efforts);
    expect(getOperationModelCalls(operationId).map((call) => call.details.request.reasoningEffort)).toEqual(efforts);
    releaseOperationModelCalls(operationId);
  });

  it("uses the review model's independent endpoint and API key for its connection test", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await testModelConnection({
      ...config,
      reviewBaseUrl: "https://review.example.test/v1",
      reviewApiKey: "review-secret",
      reviewModel: "fast-review"
    }, "review");

    expect(result.model).toBe("fast-review");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://review.example.test/v1/chat/completions");
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer review-secret");
    expect(headers.Authorization).not.toContain(config.apiKey);
  });

  it("rejects review calls without falling back to the teacher API key", async () => {
    await expect(testModelConnection({
      ...config,
      reviewModel: "fast-review",
      reviewApiKey: ""
    }, "review")).rejects.toThrow("不会使用教师模型密钥代替");
  });

  it("decodes a historical safe LaTeX token only after the model JSON is complete", async () => {
    const content = JSON.stringify({ latex: `${SAFE_LATEX_BACKSLASH_TOKEN}frac{1}{2}mv^2` });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ latex: string }>(config, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return a formula.",
      schemaName: "formula_transport_test",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { latex: { type: "string" } },
        required: ["latex"]
      }
    });

    expect(result.data.latex).toBe(String.raw`\frac{1}{2}mv^2`);
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(requestBody.messages[0].content).toContain("JSON 的反斜杠转义由本地程序负责");
    expect(requestBody.messages[0].content).not.toContain(SAFE_LATEX_BACKSLASH_TOKEN);
  });

  it("retries a KaTeX-invalid structured response with the failing field path", async () => {
    const firstContent = JSON.stringify({ evidenceQuote: String.raw`$\Delta x=\left{x_1-x_2\right}$` });
    const secondContent = JSON.stringify({ evidenceQuote: String.raw`$\Delta x=\left\{x_1-x_2\right\}$` });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: firstContent } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: secondContent } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callStructured<{ evidenceQuote: string }>({ ...config, maxRetries: 1 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return a formula.",
      schemaName: "large_question_point_review",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { evidenceQuote: { type: "string" } },
        required: ["evidenceQuote"]
      }
    });

    expect(result.data.evidenceQuote).toBe(String.raw`$\Delta x=\left\{x_1-x_2\right\}$`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    const userBlocks = retryBody.messages[1].content as Array<{ type: string; text?: string }>;
    expect(userBlocks[0]?.text).toBe("Return a formula.");
    const lastBlock = userBlocks[userBlocks.length - 1];
    expect(lastBlock?.text).toContain("$model.evidenceQuote");
    expect(lastBlock?.text).toContain("\\left\\{");

  });

  it("repairs a single JSON escape that would turn a LaTeX command into a control character", async () => {
    const unsafeContent = String.raw`{"latex":"\right)"}`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: unsafeContent } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    const result = await callStructured<{ latex: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return a formula.",
      schemaName: "unsafe_formula_transport_test",
      schema: { type: "object" }
    });
    expect(result.data.latex).toBe(String.raw`\right)`);
  });

  it("rejects responses stopped by the token limit before parsing partial JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "length", message: { content: "{\"status\":\"ok\"" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    await expect(callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "truncated_json_test",
      schema: { type: "object" }
    })).rejects.toThrow("Token 上限");
  });

  it("does not accept multiple root JSON objects concatenated in one response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}{"status":"ok"}' } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    await expect(callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "multiple_root_json_test",
      schema: { type: "object" }
    })).rejects.toThrow("Unexpected non-whitespace character");
  });

  it("does not follow model endpoint redirects with the API key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
      status: 302,
      headers: { Location: "http://169.254.169.254/latest/meta-data" }
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured<{ status: string }>({
      ...config,
      supportsJsonSchema: false,
      supportsJsonObject: false
    }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "redirect_test",
      schema: { type: "object" }
    })).rejects.toThrow("重定向");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("aborts an in-flight model request immediately without retrying", async () => {
    const operationId = beginOperation("grading", "开始批改待停止答卷", "vision_direct_grade");
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);

    const request = callStructured<{ status: string }>({ ...config, maxRetries: 2 }, {
      model: config.textModel,
      system: "Return JSON.",
      prompt: "Return status.",
      schemaName: "force_stop_test",
      schema: { type: "object" },
      operationId
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(forceStopOperation(operationId)).not.toBeNull();

    await expect(request).rejects.toThrow("任务已被用户强制停止");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getLogSnapshot(20).activeOperations.some((operation) => operation.id === operationId)).toBe(false);
  });

  it("normalizes Google Gemini official v1beta Base URL to include /openai and /chat/completions", () => {
    expect(chatCompletionsEndpoint("https://generativelanguage.googleapis.com/v1beta"))
      .toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(chatCompletionsEndpoint("https://generativelanguage.googleapis.com/v1beta/"))
      .toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(chatCompletionsEndpoint("https://generativelanguage.googleapis.com/v1"))
      .toBe("https://generativelanguage.googleapis.com/v1/openai/chat/completions");
    expect(chatCompletionsEndpoint("https://generativelanguage.googleapis.com/v1beta/openai"))
      .toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(chatCompletionsEndpoint("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"))
      .toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(chatCompletionsEndpoint("https://api.openai.com/v1"))
      .toBe("https://api.openai.com/v1/chat/completions");
    expect(chatCompletionsEndpoint("https://api.openai.com/v1/chat/completions"))
      .toBe("https://api.openai.com/v1/chat/completions");
    expect(chatCompletionsEndpoint("https://my-proxy.com/v1beta/chat/completions?api-version=1"))
      .toBe("https://my-proxy.com/v1beta/chat/completions?api-version=1");
  });

  it("provides helpful diagnostic message when a v1beta endpoint returns 404", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 404, message: "Method not found.", status: "NOT_FOUND" }
    }), { status: 404, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(testModelConnection({
      ...config,
      baseUrl: "https://my-proxy.test/v1beta"
    }, "text")).rejects.toThrow("如果使用 Google Gemini 官方服务，OpenAI 兼容 Base URL 请配置为 https://generativelanguage.googleapis.com/v1beta/openai");
  });

  it("attaches x-opencode-session for OpenCode Go endpoints/keys and redacts oc_sk_ secrets", async () => {
    const fetchOk = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.resolve(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "{\"status\":\"ok\"}" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    vi.stubGlobal("fetch", fetchOk);

    await testModelConnection({
      ...config,
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "oc_sk_unit_test_secret_token",
      textModel: "deepseek-v4.1-flash"
    }, "text", "op-test-123");

    const openCodeHeaders = fetchOk.mock.calls[0][1]?.headers as Record<string, string>;
    expect(openCodeHeaders["x-opencode-session"]).toBe("ses_op-test-123");

    // Non-OpenCode hosts with standard keys must NOT receive x-opencode-session
    fetchOk.mockClear();
    await testModelConnection(config, "text");
    const standardHeaders = fetchOk.mock.calls[0][1]?.headers as Record<string, string>;
    expect(standardHeaders["x-opencode-session"]).toBeUndefined();

    // Error messages must redact oc_sk_ tokens
    const fetchErr = vi.fn().mockResolvedValue(new Response(
      "upstream rejected key oc_sk_unit_test_secret_token",
      { status: 401, headers: { "Content-Type": "text/plain" } }
    ));
    vi.stubGlobal("fetch", fetchErr);
    await expect(testModelConnection({
      ...config,
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "oc_sk_unit_test_secret_token"
    }, "text")).rejects.not.toThrow("oc_sk_unit_test_secret_token");
  });

  it("captures SSE reasoning_content and nested completion_tokens_details.reasoning_tokens", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先检查版面坐标，\"}}]}\n\n",
      "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"再核对单位量纲。\"}}]}\n\n",
      "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"status\\\":\\\"ok\\\"}\"}}]}\n\n",
      "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":85,\"completion_tokens_details\":{\"reasoning_tokens\":70}}}\n\n",
      "data: [DONE]\n\n"
    ])));

    const opId = beginOperation("grading", "cot-capture-test", "test");
    try {
      await callStructured(config, {
        model: config.textModel,
        system: "sys",
        prompt: "user",
        schemaName: "cot_test",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["status"],
          properties: { status: { type: "string" } }
        },
        operationId: opId
      });
      const calls = getOperationModelCalls(opId);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.details.response?.reasoningContent).toBe("先检查版面坐标，再核对单位量纲。");
      expect(calls[0]?.details.usage?.reasoningTokens).toBe(70);
    } finally {
      releaseOperationModelCalls(opId);
    }
  });

  it("sends stream_options.include_usage and falls back cleanly when an upstream gateway rejects stream_options", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{\"error\":{\"message\":\"Unknown parameter: stream_options\"}}", { status: 400 }))
      .mockResolvedValueOnce(sseResponse([
        "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"status\\\":\\\"ok\\\"}\"},\"finish_reason\":\"stop\"}]}\n\n",
        "data: [DONE]\n\n"
      ]));
    vi.stubGlobal("fetch", fetchMock);

    const res = await callStructured<{ status: string }>(config, {
      model: config.textModel,
      system: "sys",
      prompt: "user",
      schemaName: "stream_opts_fallback_test",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["status"],
        properties: { status: { type: "string" } }
      }
    });

    expect(res.data).toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(firstBody.stream_options).toEqual({ include_usage: true });
    expect(secondBody.stream_options).toBeUndefined();
  });

  it("extracts trailing SSE usage with empty choices[], parses cachedPromptTokens variants, preserves message_snapshot, and falls back from empty reasoning_content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ delta: { reasoning_content: "", reasoning: "思考片段" } }] }),
      sseData({ choices: [{ delta: { content: '{"status":"ok"}' }, finish_reason: "stop" }] }),
      sseData({
        choices: [],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 40,
          prompt_tokens_details: { cached_tokens: 800 },
          completion_tokens_details: { reasoning_tokens: 25 }
        }
      }),
      "data: [DONE]\n\n"
    ])));

    const opId = beginOperation("grading", "sse-trailing-usage", "test");
    try {
      const res = await callStructured<{ status: string }>(config, {
        model: config.textModel,
        system: "sys",
        prompt: "user",
        schemaName: "sse_usage_test",
        schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
        operationId: opId
      });
      expect(res.data).toEqual({ status: "ok" });
      const call = getOperationModelCalls(opId)[0]!;
      expect(call.details.response?.reasoningContent).toBe("思考片段");
      expect(call.details.usage).toEqual({
        promptTokens: 1000,
        completionTokens: 40,
        reasoningTokens: 25,
        cachedPromptTokens: 800
      });
    } finally {
      releaseOperationModelCalls(opId);
    }

    // Also verify message_snapshot ignores empty trailing snapshot and DeepSeek prompt_cache_hit_tokens is parsed.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ message: { content: '{"status":"ok"}' } }] }),
      sseData({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }),
      sseData({ choices: [], usage: { prompt_tokens: 300, prompt_cache_hit_tokens: 240 } }),
      "data: [DONE]\n\n"
    ])));
    const op2 = beginOperation("grading", "sse-snapshot-empty-tail", "test");
    try {
      const res2 = await callStructured<{ status: string }>(config, {
        model: config.textModel,
        system: "sys",
        prompt: "user",
        schemaName: "sse_snapshot_test",
        schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
        operationId: op2
      });
      expect(res2.data).toEqual({ status: "ok" });
      expect((getOperationModelCalls(op2)[0]?.details.usage as { cachedPromptTokens?: number } | undefined)?.cachedPromptTokens).toBe(240);
    } finally {
      releaseOperationModelCalls(op2);
    }
  });

  it("retains truncated partialContent and partialReasoningContent in audit logs when a stream interrupts", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([
      sseData({ choices: [{ delta: { reasoning_content: "partial-cot-trace" } }] }),
      sseData({ choices: [{ delta: { content: '{"partial":"val' } }] })
    ])));
    const opId = beginOperation("grading", "partial-stream-audit", "test");
    try {
      await expect(callStructured(config, {
        model: config.textModel,
        system: "sys",
        prompt: "user",
        schemaName: "partial_audit_test",
        schema: { type: "object" },
        operationId: opId
      })).rejects.toThrow("[DONE] 前中断");
      const failedCall = getOperationModelCalls(opId)[0];
      expect(failedCall?.details.response?.content).toBe('{"partial":"val');
      expect(failedCall?.details.response?.reasoningContent).toBe("partial-cot-trace");
    } finally {
      releaseOperationModelCalls(opId);
    }
  });

  it("orders Prompt Caching blocks strictly, forwards promptCacheKey, and strips unsupported prompt_cache_key silently", async () => {
    const prefixImg = Buffer.from("prefix-figure").toString("base64");
    const studentImg = Buffer.from("student-answer").toString("base64");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"Unknown parameter: prompt_cache_key"}}', { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"status":"bad"}' } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}' } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await callStructured<{ status: string }>({ ...config, maxRetries: 1 }, {
      model: config.visionModel,
      system: "sys",
      staticPrefixText: "STATIC_RUBRIC_PREFIX",
      staticPrefixImages: [{ mimeType: "image/png", base64: prefixImg }],
      promptCacheKey: "tpl-rubric-v1",
      prompt: "DYNAMIC_STUDENT_PROMPT",
      images: [{ mimeType: "image/png", base64: studentImg }],
      schemaName: "prompt_cache_order_test",
      schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
      validate: (value) => {
        const typed = value as { status?: string };
        if (typed.status !== "ok") throw new Error("status 必须为 ok");
        return { status: typed.status };
      }
    });

    expect(res.data).toEqual({ status: "ok" });
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    const retryBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));

    expect(firstBody.prompt_cache_key).toBe("tpl-rubric-v1");
    expect(secondBody.prompt_cache_key).toBeUndefined();

    const firstBlocks = firstBody.messages[1].content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(firstBlocks.map((b) => b.type)).toEqual(["text", "image_url", "text", "image_url"]);
    expect(firstBlocks[0]?.text).toBe("STATIC_RUBRIC_PREFIX");
    expect(firstBlocks[1]?.image_url?.url).toContain(prefixImg);
    expect(firstBlocks[2]?.text).toBe("DYNAMIC_STUDENT_PROMPT");
    expect(firstBlocks[3]?.image_url?.url).toContain(studentImg);

    const retryBlocks = retryBody.messages[1].content as Array<{ type: string; text?: string }>;
    expect(retryBlocks.map((b) => b.type)).toEqual(["text", "image_url", "text", "image_url", "text"]);
    expect(retryBlocks[0]?.text).toBe("STATIC_RUBRIC_PREFIX");
    expect(retryBlocks[2]?.text).toBe("DYNAMIC_STUDENT_PROMPT");
    expect(retryBlocks[4]?.text).toContain("status 必须为 ok");
  });

  it("rejects HTTP 200 HTML responses without retrying and omits Authorization header when apiKey is empty", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      "<!DOCTYPE html><html><body>Login Portal</body></html>",
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
    ));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callStructured({ ...config, apiKey: "", maxRetries: 2 }, {
      model: config.textModel,
      system: "sys",
      prompt: "user",
      schemaName: "html_200_test",
      schema: { type: "object" }
    })).rejects.toThrow("HTML 页面（HTTP 200）");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("applies per-endpoint AIMD concurrency (halve on 429/529, +1 after 5 successes), prevents NaN deadlocks, and checks cancellation in withModelCallSlot", async () => {
    const aimdConfig: ModelConfigInput = { ...config, maxConcurrency: 4, maxRetries: 0 };
    const key = endpointConcurrencyKey(aimdConfig.baseUrl, aimdConfig.textModel);

    // 1. NaN concurrency must not deadlock.
    await expect(withModelCallSlot({ maxConcurrency: Number.NaN }, undefined, async () => "ok", "nan-endpoint")).resolves.toBe("ok");

    // 2. Cancelled operation fails fast before acquiring slot.
    const stoppedOp = beginOperation("grading", "cancelled-slot", "test");
    forceStopOperation(stoppedOp);
    await expect(withModelCallSlot(aimdConfig, stoppedOp, async () => "never")).rejects.toThrow("强制停止");

    // 3. HTTP 429 halves effective concurrency from 4 -> 2, and 5 consecutive successes recover 2 -> 3.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":{"message":"rate limit"}}', { status: 429 })));
    await expect(callStructured(aimdConfig, {
      model: aimdConfig.textModel,
      system: "sys",
      prompt: "user",
      schemaName: "aimd_429",
      schema: { type: "object" }
    })).rejects.toThrow("429");
    expect(getEndpointConcurrencyStateForTests(key, 4).effectiveLimit).toBe(2);

    // Different endpoint/model bucket remains completely unaffected at 4.
    const otherKey = endpointConcurrencyKey("https://other.example.test/v1", "other-model");
    expect(getEndpointConcurrencyStateForTests(otherKey, 4).effectiveLimit).toBe(4);

    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}' } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }))));

    for (let i = 0; i < 4; i += 1) {
      await callStructured(aimdConfig, {
        model: aimdConfig.textModel,
        system: "sys",
        prompt: "user",
        schemaName: "aimd_ok",
        schema: { type: "object" }
      });
    }
    expect(getEndpointConcurrencyStateForTests(key, 4).effectiveLimit).toBe(2);

    // 5th consecutive success increments effectiveLimit by +1 (2 -> 3).
    await callStructured(aimdConfig, {
      model: aimdConfig.textModel,
      system: "sys",
      prompt: "user",
      schemaName: "aimd_ok_5",
      schema: { type: "object" }
    });
    expect(getEndpointConcurrencyStateForTests(key, 4).effectiveLimit).toBe(3);
  });

  it("forwards image detail levels and prompt_cache_key in Chat Completions requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}' } }],
      usage: { prompt_tokens: 500, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 } }
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await callStructured(config, {
      model: config.visionModel,
      system: "sys",
      staticPrefixText: "static",
      promptCacheKey: "hz_test_key_v1",
      prompt: "user",
      images: [
        { mimeType: "image/webp", base64: "AQID", detail: "high" },
        { mimeType: "image/webp", base64: "BAUG", detail: "low" }
      ],
      schemaName: "detail_test",
      schema: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "string" } } }
    });

    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}"));
    expect(sentBody.prompt_cache_key).toBe("hz_test_key_v1");
    const userContent = sentBody.messages[1].content;
    const imageParts = userContent.filter((part: { type?: string }) => part.type === "image_url");
    expect(imageParts[0].image_url.detail).toBe("high");
    expect(imageParts[1].image_url.detail).toBe("low");
  });
});
