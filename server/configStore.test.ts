import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AGY_CLI_BASE_URL, type ModelConfigInput, type ResponsesAgentConfigInput } from "../shared/types.js";

function responsesAgent(overrides: Partial<ResponsesAgentConfigInput> & { backendGuardrailsEnabled?: boolean } = {}): ResponsesAgentConfigInput & { backendGuardrailsEnabled: boolean } {
  return {
    baseUrl: "https://responses.example.test/v1",
    apiKey: "sk-agent-secret-123456",
    model: "responses-model",
    reasoningEffort: "low",
    timeoutMs: 20_000,
    maxOutputTokens: 8_000,
    maxToolRounds: 3,
    maxRegions: 6,
    independentVerifierEnabled: true,
    backendGuardrailsEnabled: true,
    verifierBaseUrl: "https://verifier.example.test/v1",
    verifierApiKey: "sk-verifier-secret-123456",
    verifierModel: "verifier-model",
    verifierReasoningEffort: "medium",
    ...overrides
  } as ResponsesAgentConfigInput & { backendGuardrailsEnabled: boolean };
}

function config(overrides: Partial<ModelConfigInput> = {}): ModelConfigInput {
  return {
    name: "配置测试",
    baseUrl: "https://chat.example.test/v1",
    apiKey: "sk-primary-secret-123456",
    visionModel: "vision-model",
    textModel: "text-model",
    reviewBaseUrl: "https://review.example.test/v1",
    reviewApiKey: "sk-review-secret-123456",
    reviewModel: "review-model",
    timeoutMs: 20_000,
    maxRetries: 1,
    maxConcurrency: 2,
    maxOutputTokens: 4_096,
    unreadableReviewThreshold: 2,
    largeQuestionWorkflow: "staged",
    teacherReasoningEffort: "low",
    reviewReasoningEffort: "low",
    responsesAgent: responsesAgent(),
    supportsJsonSchema: false,
    supportsJsonObject: true,
    supportsBase64Images: true,
    enabled: true,
    ...overrides
  };
}

describe("model configuration persistence", () => {
  let temporaryDirectory: string | undefined;

  afterEach(async () => {
    delete process.env.APP_DATA_DIR;
    vi.resetModules();
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
    temporaryDirectory = undefined;
  });

  async function withConfig<T>(operation: (store: typeof import("./configStore.js")) => Promise<T>): Promise<T> {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "hengzhun-config-"));
    process.env.APP_DATA_DIR = temporaryDirectory;
    vi.resetModules();
    const store = await import("./configStore.js");
    return operation(store);
  }

  it("defaults the active large-question workflow to staged and keeps strict JSON capabilities", async () => {
    await withConfig(async (store) => {
      const saved = await store.saveModelConfig(config({ responsesAgent: undefined }));
      const active = await store.readModelConfig();

      expect(saved.largeQuestionWorkflow).toBe("staged");
      expect(saved.stagedLayoutEngine).toBe("model_native");
      expect(saved.supportsJsonSchema).toBe(true);
      expect(saved.supportsJsonObject).toBe(false);
      expect(active?.largeQuestionWorkflow).toBe("staged");
      expect(active?.stagedLayoutEngine).toBe("model_native");
      expect(active?.responsesAgent).toMatchObject({
        reasoningEffort: "low",
        maxToolRounds: 3,
        maxRegions: 6,
        independentVerifierEnabled: false,
        backendGuardrailsEnabled: true
      });

      const modelNativeSaved = await store.saveModelConfig(config({
        stagedLayoutEngine: "model_native"
      }));
      const modelNativeActive = await store.readModelConfig();
      expect(modelNativeSaved.stagedLayoutEngine).toBe("model_native");
      expect(modelNativeActive?.stagedLayoutEngine).toBe("model_native");

      const disabled = await store.saveModelConfig(config({
        largeQuestionWorkflow: "responses_agent",
        responsesAgent: responsesAgent({ backendGuardrailsEnabled: false })
      }));
      const disabledActive = await store.readModelConfig();
      expect(disabled.responsesAgent?.backendGuardrailsEnabled).toBe(false);
      expect(disabledActive?.responsesAgent?.backendGuardrailsEnabled).toBe(false);
    });
  });

  it("masks keys for the UI, retains them on blank updates, and never writes them in plaintext", async () => {
    await withConfig(async (store) => {
      const first = await store.saveModelConfig(config({ largeQuestionWorkflow: "responses_agent" }));
      const firstAgent = first.responsesAgent;
      expect(first.apiKeyMasked).not.toContain("sk-primary-secret-123456");
      expect(first.responsesAgent?.apiKeyMasked).not.toContain("sk-agent-secret-123456");
      expect(first.responsesAgent?.verifierApiKeyMasked).not.toContain("sk-verifier-secret-123456");
      expect(first.hasApiKey).toBe(true);
      expect(first.hasReviewApiKey).toBe(true);
      expect(first.responsesAgent?.hasApiKey).toBe(true);
      expect(first.responsesAgent?.hasVerifierApiKey).toBe(true);
      expect(first).not.toHaveProperty("apiKey", "sk-primary-secret-123456");
      expect(first.responsesAgent).not.toHaveProperty("apiKey");
      expect(first.responsesAgent).not.toHaveProperty("verifierApiKey");

      const updated = await store.saveModelConfig(config({
        name: "配置测试·更新",
        apiKey: "",
        reviewApiKey: "",
        largeQuestionWorkflow: "responses_agent",
        responsesAgent: responsesAgent({
          apiKey: "",
          verifierApiKey: "",
          ...(firstAgent ? {
            baseUrl: firstAgent.baseUrl,
            model: firstAgent.model,
            timeoutMs: firstAgent.timeoutMs,
            maxOutputTokens: firstAgent.maxOutputTokens,
            maxToolRounds: firstAgent.maxToolRounds,
            maxRegions: firstAgent.maxRegions,
            independentVerifierEnabled: firstAgent.independentVerifierEnabled
          } : {})
        })
      }));
      const active = await store.readModelConfig();

      expect(updated.largeQuestionWorkflow).toBe("responses_agent");
      expect(active?.apiKey).toBe("sk-primary-secret-123456");
      expect(active?.reviewApiKey).toBe("sk-review-secret-123456");
      expect(active?.responsesAgent?.apiKey).toBe("sk-agent-secret-123456");
      expect(active?.responsesAgent?.verifierApiKey).toBe("sk-verifier-secret-123456");

      const encryptedFile = await readFile(path.join(temporaryDirectory!, "model-config.enc.json"), "utf8");
      expect(encryptedFile).not.toContain("sk-primary-secret-123456");
      expect(encryptedFile).not.toContain("sk-agent-secret-123456");
      expect(encryptedFile).not.toContain("sk-verifier-secret-123456");
    });
  });

  it("normalizes customEndpoints, masks their keys in PublicModelConfig, retains omitted keys by id, and persists customEndpointId", async () => {
    await withConfig(async (store) => {
      const initial = await store.saveModelConfig(config({
        customEndpoints: [
          {
            id: "  gemini-official  ",
            name: "  Google Gemini 官方  ",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai///",
            apiKey: "AIzaSy-secret-gemini-key-9876"
          },
          {
            id: "local-gateway",
            name: "本地代理网关",
            baseUrl: "http://127.0.0.1:8317/v1/"
          }
        ],
        modelRoutes: {
          nextgen_blind_perception: {
            endpoint: "teacher",
            customEndpointId: "  gemini-official  ",
            model: "gemini-2.5-pro"
          },
          nextgen_rubric_judge: {
            endpoint: "teacher",
            customEndpointId: "   ",
            model: "deepseek-chat"
          }
        }
      }));

      expect(initial.customEndpoints).toHaveLength(2);
      expect(initial.customEndpoints?.[0]).toEqual({
        id: "gemini-official",
        name: "Google Gemini 官方",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKeyMasked: expect.any(String),
        hasApiKey: true
      });
      expect(initial.customEndpoints?.[0]?.apiKeyMasked).not.toContain("AIzaSy-secret-gemini-key-9876");
      expect(initial.customEndpoints?.[0]).not.toHaveProperty("apiKey");
      expect(initial.customEndpoints?.[1]).toEqual({
        id: "local-gateway",
        name: "本地代理网关",
        baseUrl: "http://127.0.0.1:8317/v1",
        apiKeyMasked: "",
        hasApiKey: false
      });
      expect(initial.modelRoutes?.nextgen_blind_perception?.customEndpointId).toBe("gemini-official");
      expect(initial.modelRoutes?.nextgen_rubric_judge?.customEndpointId).toBeUndefined();

      // Update name/URL with blank apiKey -> must retain existing secret by id; add a new channel; remove local-gateway
      const updated = await store.saveModelConfig(config({
        apiKey: "",
        reviewApiKey: "",
        customEndpoints: [
          {
            id: "gemini-official",
            name: "Google Gemini 直连",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
            apiKey: ""
          },
          {
            id: "deepseek-official",
            name: "DeepSeek 官方",
            baseUrl: "https://api.deepseek.com/v1/",
            apiKey: "sk-deepseek-secret-654321"
          }
        ]
      }));

      expect(updated.customEndpoints).toHaveLength(2);
      expect(updated.customEndpoints?.[0]?.hasApiKey).toBe(true);
      expect(updated.customEndpoints?.[1]?.hasApiKey).toBe(true);

      const active = await store.readModelConfig();
      expect(active?.customEndpoints).toEqual([
        {
          id: "gemini-official",
          name: "Google Gemini 直连",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          apiKey: "AIzaSy-secret-gemini-key-9876"
        },
        {
          id: "deepseek-official",
          name: "DeepSeek 官方",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-deepseek-secret-654321"
        }
      ]);

      const encryptedFile = await readFile(path.join(temporaryDirectory!, "model-config.enc.json"), "utf8");
      expect(encryptedFile).not.toContain("AIzaSy-secret-gemini-key-9876");
      expect(encryptedFile).not.toContain("sk-deepseek-secret-654321");
    });
  });

  it("atomically promotes a custom endpoint to primary and archives the displaced primary without key loss", async () => {
    await withConfig(async (store) => {
      await store.saveModelConfig(config({
        name: "OpenCode Go",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiKey: "oc_sk_secret_primary_0001",
        visionModel: "deepseek-v4.1-flash",
        textModel: "deepseek-v4.1-flash",
        customEndpoints: [
          {
            id: "ep-gemini",
            name: "Google Gemini 官方",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
            apiKey: "AQ.secret_gemini_9999",
            defaultModel: "gemini-4-hydrogen"
          }
        ],
        modelRoutes: {
          nextgen_blind_perception: {
            endpoint: "teacher",
            customEndpointId: "ep-gemini",
            model: ""
          }
        }
      }));

      const switched = await store.activateCustomEndpoint("ep-gemini");
      expect(switched.name).toBe("Google Gemini 官方");
      expect(switched.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
      expect(switched.visionModel).toBe("gemini-4-hydrogen");
      expect(switched.textModel).toBe("gemini-4-hydrogen");
      expect(switched.hasApiKey).toBe(true);
      expect(switched.customEndpoints).toHaveLength(1);
      expect(switched.customEndpoints?.[0]).toMatchObject({
        name: "OpenCode Go",
        baseUrl: "https://opencode.ai/zen/go/v1",
        defaultModel: "deepseek-v4.1-flash",
        hasApiKey: true
      });
      expect(switched.modelRoutes?.nextgen_blind_perception?.customEndpointId).toBeUndefined();

      const decrypted = await store.readModelConfig();
      expect(decrypted?.apiKey).toBe("AQ.secret_gemini_9999");
      expect(decrypted?.customEndpoints?.[0]?.apiKey).toBe("oc_sk_secret_primary_0001");
    });
  });

  it("permits keyless agy-cli://local configs in requireModelConfig and marks them ready in PublicModelConfig", async () => {
    await withConfig(async (store) => {
      const savedPrimary = await store.saveModelConfig(config({
        name: "AGY CLI 本地常驻 (Neon)",
        baseUrl: AGY_CLI_BASE_URL,
        apiKey: "",
        visionModel: "gemini-4-neon-low",
        textModel: "gemini-4-neon-low",
        reviewBaseUrl: AGY_CLI_BASE_URL,
        reviewApiKey: "",
        responsesAgent: undefined,
        customEndpoints: [
          {
            id: "ep-agy",
            name: "AGY CLI 备用槽位",
            baseUrl: "agy-cli://acp",
            defaultModel: "gemini-4-neon-medium"
          }
        ]
      }));

      expect(savedPrimary.hasApiKey).toBe(true);
      expect(savedPrimary.apiKeyMasked).toBe("本地 AGY 常驻免密");
      expect(savedPrimary.hasReviewApiKey).toBe(true);
      expect(savedPrimary.reviewApiKeyMasked).toBe("本地 AGY 常驻免密");
      expect(savedPrimary.customEndpoints?.[0]).toMatchObject({
        id: "ep-agy",
        baseUrl: "agy-cli://acp",
        hasApiKey: true,
        apiKeyMasked: "本地 AGY 常驻免密"
      });

      const required = await store.requireModelConfig();
      expect(required.baseUrl).toBe(AGY_CLI_BASE_URL);
      expect(required.apiKey).toBe("");
    });
  });

  it("defaults nextgenBlindPerceptionEnabled to true and persists false when disabled", async () => {
    await withConfig(async (store) => {
      const defaultSaved = await store.saveModelConfig(config({ gradingWorkflowVersion: "nextgen" }));
      expect(defaultSaved.nextgenBlindPerceptionEnabled).toBe(true);
      expect((await store.readModelConfig())?.nextgenBlindPerceptionEnabled).toBe(true);

      const directSaved = await store.saveModelConfig(config({
        gradingWorkflowVersion: "nextgen",
        nextgenBlindPerceptionEnabled: false
      }));
      expect(directSaved.nextgenBlindPerceptionEnabled).toBe(false);
      expect((await store.readModelConfig())?.nextgenBlindPerceptionEnabled).toBe(false);
    });
  });

  it("normalizes legacy reasoning effort values to low/medium/high", async () => {
    await withConfig(async (store) => {
      const legacySaved = await store.saveModelConfig({
        ...config(),
        teacherReasoningEffort: "disabled" as unknown as ModelConfigInput["teacherReasoningEffort"],
        reviewReasoningEffort: "ultra" as unknown as ModelConfigInput["reviewReasoningEffort"],
        modelRoutes: {
          nextgen_blind_perception: {
            endpoint: "teacher",
            model: "",
            reasoningEffort: "off" as unknown as ModelConfigInput["teacherReasoningEffort"]
          },
          nextgen_conflict_arbiter: {
            endpoint: "teacher",
            model: "",
            reasoningEffort: "xhigh" as unknown as ModelConfigInput["teacherReasoningEffort"]
          }
        }
      });

      expect(legacySaved.teacherReasoningEffort).toBe("low");
      expect(legacySaved.reviewReasoningEffort).toBe("high");
      expect(legacySaved.modelRoutes?.nextgen_blind_perception?.reasoningEffort).toBe("low");
      expect(legacySaved.modelRoutes?.nextgen_conflict_arbiter?.reasoningEffort).toBe("high");
    });
  });

  it("refuses to overwrite an invalid master.key and validates concurrency/retry/token numeric bounds", async () => {
    await withConfig(async (store) => {
      const saved = await store.saveModelConfig(config({
        maxConcurrency: Number.NaN,
        maxRetries: -5,
        maxOutputTokens: 0
      }));
      expect(saved.maxConcurrency).toBe(2);
      expect(saved.maxRetries).toBe(1);
      expect(saved.maxOutputTokens).toBe(4_096);

      // Concurrent saves are serialized cleanly with no leftover .tmp files.
      await Promise.all([
        store.saveModelConfig(config({ name: "并发配置 A", maxConcurrency: 3 })),
        store.saveModelConfig(config({ name: "并发配置 B", maxConcurrency: 4 }))
      ]);
      const files = await readdir(temporaryDirectory!);
      expect(files.some((name) => name.endsWith(".tmp"))).toBe(false);

      // Corrupt master.key length: must reject without overwriting existing key file.
      const keyFile = path.join(temporaryDirectory!, "master.key");
      const corruptedKey = Buffer.from("short-key").toString("base64");
      await writeFile(keyFile, corruptedKey, "utf8");
      await expect(store.readModelConfig()).rejects.toThrow("主密钥文件长度无效");
      expect(await readFile(keyFile, "utf8")).toBe(corruptedKey);
    });
  });

  it("quarantines a corrupted model-config.enc.json and automatically recovers from the encrypted backup", async () => {
    await withConfig(async (store) => {
      await store.saveModelConfig(config({
        name: "主配置备份恢复测试",
        apiKey: "sk-backup-recovery-secret-8888"
      }));
      const configFile = path.join(temporaryDirectory!, "model-config.enc.json");
      await writeFile(configFile, "{corrupted-encrypted-config", "utf8");

      const recovered = await store.readModelConfig();
      expect(recovered?.name).toBe("主配置备份恢复测试");
      expect(recovered?.apiKey).toBe("sk-backup-recovery-secret-8888");

      const backupDirFiles = await readdir(path.join(temporaryDirectory!, "config-backups"));
      expect(backupDirFiles.some((name) => name.startsWith("model-config.corrupt."))).toBe(true);
      expect(backupDirFiles).toContain("model-config.enc.bak.json");

      // Restored primary file must remain encrypted (never plaintext).
      const restoredRaw = await readFile(configFile, "utf8");
      expect(restoredRaw).not.toContain("sk-backup-recovery-secret-8888");
    });
  });

  it("caches decrypted model config by file stat, isolates caller mutations, and invalidates on writes/deletes/external edits", async () => {
    await withConfig(async (store) => {
      await store.saveModelConfig(config({
        name: "缓存验证初始配置",
        apiKey: "sk-cache-secret-0001",
        customEndpoints: [{
          id: "ep-cache",
          name: "缓存备选渠道",
          baseUrl: "https://alt.example.test/v1",
          apiKey: "sk-alt-secret-0002",
          defaultModel: "alt-model"
        }]
      }));

      // First read populates cache; mutating the returned object must not pollute subsequent hits.
      const first = await store.readModelConfig();
      expect(first?.name).toBe("缓存验证初始配置");
      first!.name = "被调用方篡改";
      first!.customEndpoints![0]!.name = "被篡改渠道";

      const second = await store.readModelConfig();
      expect(second?.name).toBe("缓存验证初始配置");
      expect(second?.customEndpoints?.[0]?.name).toBe("缓存备选渠道");

      // saveProductModePreference invalidates cache immediately.
      await store.saveProductModePreference({ productMode: "standalone_commercial" });
      const afterMode = await store.readModelConfig();
      expect(afterMode?.productMode).toBe("standalone_commercial");

      // Snapshot encrypted payload before switching endpoint to test external file replacement invalidation.
      const configFile = path.join(temporaryDirectory!, "model-config.enc.json");
      const snapshotBeforeActivate = await readFile(configFile, "utf8");

      // activateCustomEndpoint invalidates cache immediately.
      await store.activateCustomEndpoint("ep-cache");
      const afterActivate = await store.readModelConfig();
      expect(afterActivate?.name).toBe("缓存备选渠道");
      expect(afterActivate?.apiKey).toBe("sk-alt-secret-0002");

      // External file edit (replacing config on disk) invalidates stat-keyed cache.
      await writeFile(configFile, snapshotBeforeActivate, "utf8");
      const afterExternalEdit = await store.readModelConfig();
      expect(afterExternalEdit?.name).toBe("缓存验证初始配置");
      expect(afterExternalEdit?.apiKey).toBe("sk-cache-secret-0001");

      // External deletion (ENOENT) clears cache and returns null.
      await rm(configFile, { force: true });
      expect(await store.readModelConfig()).toBeNull();
    });
  });

  it("forces legacy gradingWorkflowVersion='stable' configs to normalize to 'nextgen'", async () => {
    await withConfig(async (store) => {
      const saved = await store.saveModelConfig(config({ gradingWorkflowVersion: "stable" }));
      expect(saved.gradingWorkflowVersion).toBe("nextgen");
      expect((await store.readModelConfig())?.gradingWorkflowVersion).toBe("nextgen");
    });
  });
});
