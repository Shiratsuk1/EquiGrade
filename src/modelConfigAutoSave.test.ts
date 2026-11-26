import { describe, expect, it } from "vitest";
import type { ModelConfigInput } from "../shared/types";
import { normalizeModelUrlScheme, prepareModelConfigSavePayload } from "./modelConfigAutoSave";

function baseForm(overrides: Partial<ModelConfigInput> = {}): ModelConfigInput {
  return {
    name: "OpenCode Go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    apiKey: "",
    visionModel: "deepseek-v4.1-flash",
    textModel: "deepseek-v4.1-flash",
    reviewBaseUrl: "",
    reviewApiKey: "",
    reviewModel: "",
    timeoutMs: 300_000,
    maxRetries: 1,
    maxConcurrency: 2,
    maxOutputTokens: 4096,
    unreadableReviewThreshold: 2,
    gradingWorkflowVersion: "nextgen",
    largeQuestionWorkflow: "staged",
    stagedLayoutEngine: "model_native",
    teacherReasoningEffort: "low",
    reviewReasoningEffort: "low",
    supportsJsonSchema: true,
    supportsJsonObject: false,
    supportsBase64Images: true,
    enabled: true,
    ...overrides
  };
}

describe("prepareModelConfigSavePayload", () => {
  it("adds /v1 when an HTTP endpoint has no version path", () => {
    expect(normalizeModelUrlScheme("api.example.com")).toBe("https://api.example.com/v1");
    expect(normalizeModelUrlScheme("http://127.0.0.1:8317")).toBe("http://127.0.0.1:8317/v1");
    expect(normalizeModelUrlScheme("https://api.example.com/v1beta/openai")).toBe(
      "https://api.example.com/v1beta/openai"
    );
    expect(normalizeModelUrlScheme("agy-cli://acp")).toBe("agy-cli://acp");
  });

  it("saves a bare host with the automatically added /v1 path", () => {
    const result = prepareModelConfigSavePayload(baseForm({ baseUrl: "https://api.example.com" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.baseUrl).toBe("https://api.example.com/v1");
  });

  it("preserves valid config and excludes completely blank draft endpoints", () => {
    const result = prepareModelConfigSavePayload(
      baseForm({
        baseUrl: "opencode.ai/zen/go/v1/chat/completions",
        customEndpoints: [
          {
            id: "ep-blank",
            name: "新模型凭据 1",
            baseUrl: "",
            apiKey: "",
            defaultModel: ""
          },
          {
            id: "ep-agy",
            name: "AGY CLI",
            baseUrl: "agy-cli://acp",
            apiKey: "",
            defaultModel: "gemini-4-neon-low"
          }
        ]
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draftEndpointIds).toEqual(["ep-blank"]);
    expect(result.payload.baseUrl).toBe("https://opencode.ai/zen/go/v1");
    expect(result.payload.customEndpoints).toEqual([
      {
        id: "ep-agy",
        name: "AGY CLI",
        baseUrl: "agy-cli://acp",
        defaultModel: "gemini-4-neon-low"
      }
    ]);
  });

  it("rejects partially filled candidate endpoints missing a valid URL", () => {
    const result = prepareModelConfigSavePayload(
      baseForm({
        customEndpoints: [
          {
            id: "ep-partial",
            name: "Gemini",
            baseUrl: "https://",
            apiKey: "AIza-test",
            defaultModel: ""
          }
        ]
      })
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.focusEndpointId).toBe("ep-partial");
  });

  it("blocks incomplete numeric limits while typing and cleans dangling customEndpointId", () => {
    const badTimeout = prepareModelConfigSavePayload(baseForm({ timeoutMs: 100 }));
    expect(badTimeout.ok).toBe(false);

    const cleaned = prepareModelConfigSavePayload(
      baseForm({
        modelRoutes: {
          nextgen_rubric_judge: {
            endpoint: "teacher",
            customEndpointId: "ep-deleted",
            model: "gemini-4-hydrogen",
            reasoningEffort: "high"
          }
        }
      })
    );
    expect(cleaned.ok).toBe(true);
    if (!cleaned.ok) return;
    expect(cleaned.payload.modelRoutes?.nextgen_rubric_judge?.customEndpointId).toBeUndefined();
    expect(cleaned.payload.modelRoutes?.nextgen_rubric_judge?.reasoningEffort).toBe("high");
  });
});
