import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  COMMERCIAL_MODE_BLOCKED_CODE,
  isCommercialComplianceError,
  resolveProductMode
} from "../shared/productMode.js";
import type { ModelConfigInput } from "../shared/types.js";
import {
  guardServerPipelineGrade,
  guardServerSiteSubmission,
  isThirdPartyWebPipelineSource
} from "./complianceGuard.js";

function sampleModelConfig(overrides: Partial<ModelConfigInput> = {}): ModelConfigInput {
  return {
    name: "商业合规测试配置",
    baseUrl: "https://api.example.test/v1",
    apiKey: "sk-compliance-test-123456",
    visionModel: "vision-model",
    textModel: "text-model",
    reviewBaseUrl: "",
    reviewApiKey: "",
    reviewModel: "",
    timeoutMs: 30_000,
    maxRetries: 1,
    maxConcurrency: 2,
    maxOutputTokens: 4_096,
    unreadableReviewThreshold: 2,
    supportsJsonSchema: true,
    supportsJsonObject: false,
    supportsBase64Images: true,
    enabled: true,
    ...overrides
  };
}

describe("server/complianceGuard", () => {
  const commercial = resolveProductMode({ env: { HENGZHUN_COMMERCIAL_MODE: "1" } });
  const internal = resolveProductMode();

  it("blocks site-submission in standalone_commercial mode and allows it in full_internal mode", () => {
    let caught: unknown;
    try {
      guardServerSiteSubmission(commercial);
    } catch (error) {
      caught = error;
    }
    expect(isCommercialComplianceError(caught)).toBe(true);
    expect((caught as { code?: string }).code).toBe(COMMERCIAL_MODE_BLOCKED_CODE);

    expect(() => guardServerSiteSubmission(internal)).not.toThrow();
  });

  it("blocks web_adapter / legacy pipeline grading in commercial mode while keeping local_images & pdf_bundle available", () => {
    expect(isThirdPartyWebPipelineSource(undefined)).toBe(true);
    expect(isThirdPartyWebPipelineSource({ sourceType: "web_adapter", adapterId: "zhixue-grading" })).toBe(true);
    expect(isThirdPartyWebPipelineSource({ sourceType: "web_adapter", adapterId: "ruiya-grading" })).toBe(true);
    expect(isThirdPartyWebPipelineSource({ sourceType: "local_images", adapterId: "local-images" })).toBe(false);
    expect(isThirdPartyWebPipelineSource({ sourceType: "pdf_bundle", adapterId: "pdf-bundle" })).toBe(false);

    expect(() => guardServerPipelineGrade(commercial, undefined)).toThrow(COMMERCIAL_MODE_BLOCKED_CODE);
    expect(() =>
      guardServerPipelineGrade(commercial, { sourceType: "web_adapter", adapterId: "zhixue-grading" })
    ).toThrow(COMMERCIAL_MODE_BLOCKED_CODE);
    expect(() =>
      guardServerPipelineGrade(commercial, { sourceType: "web_adapter", adapterId: "ruiya-grading" })
    ).toThrow(COMMERCIAL_MODE_BLOCKED_CODE);

    // Local independent grading sources remain 100% available in commercial mode
    expect(() =>
      guardServerPipelineGrade(commercial, { sourceType: "local_images", adapterId: "local-images" })
    ).not.toThrow();
    expect(() =>
      guardServerPipelineGrade(commercial, { sourceType: "pdf_bundle", adapterId: "pdf-bundle" })
    ).not.toThrow();

    // Internal mode allows all sources
    expect(() =>
      guardServerPipelineGrade(internal, { sourceType: "web_adapter", adapterId: "zhixue-grading" })
    ).not.toThrow();
  });
});

describe("server/configStore productMode persistence & env locking", () => {
  let temporaryDirectory: string | undefined;

  afterEach(async () => {
    delete process.env.APP_DATA_DIR;
    delete process.env.HENGZHUN_COMMERCIAL_MODE;
    delete process.env.HENGZHUN_PRODUCT_MODE;
    delete process.env.HENGZHUN_EDITION;
    vi.resetModules();
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true });
      temporaryDirectory = undefined;
    }
  });

  async function withIsolatedStore<T>(
    operation: (store: typeof import("./configStore.js")) => Promise<T>
  ): Promise<T> {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "hengzhun-product-mode-"));
    process.env.APP_DATA_DIR = temporaryDirectory;
    vi.resetModules();
    const store = await import("./configStore.js");
    return operation(store);
  }

  it("persists standalone_commercial before model config exists and retains it across model saves", async () => {
    await withIsolatedStore(async (store) => {
      const initial = await store.readEffectiveProductMode({});
      expect(initial.mode).toBe("full_internal");
      expect(initial.source).toBe("default");

      const savedMode = await store.saveProductModePreference({ productMode: "standalone_commercial" }, {});
      expect(savedMode.mode).toBe("standalone_commercial");
      expect(savedMode.source).toBe("config");
      expect(savedMode.compliance.disableExternalWebGrading).toBe(true);

      // Saving a model config without specifying productMode must preserve standalone_commercial
      const publicConfig = await store.saveModelConfig(sampleModelConfig());
      expect(publicConfig.productMode).toBe("standalone_commercial");
      expect(publicConfig.compliance.disableExternalWebGrading).toBe(true);

      const reloadedMode = await store.readEffectiveProductMode({});
      expect(reloadedMode.mode).toBe("standalone_commercial");
      expect(reloadedMode.compliance.disableAutoScoreSubmission).toBe(true);
    });
  });

  it("enforces environment variable lock and prevents UI downgrade when HENGZHUN_COMMERCIAL_MODE=1", async () => {
    await withIsolatedStore(async (store) => {
      await store.saveModelConfig(sampleModelConfig({ productMode: "full_internal" }));

      const locked = await store.readEffectiveProductMode({ HENGZHUN_COMMERCIAL_MODE: "1" });
      expect(locked.mode).toBe("standalone_commercial");
      expect(locked.source).toBe("env");
      expect(locked.lockedByEnv).toBe(true);
      expect(locked.envVarName).toBe("HENGZHUN_COMMERCIAL_MODE");

      await expect(
        store.saveProductModePreference({ productMode: "full_internal" }, { HENGZHUN_COMMERCIAL_MODE: "1" })
      ).rejects.toThrow(store.ProductModeEnvLockedError);

      const active = await store.readModelConfig();
      expect(active).not.toBeNull();
      const publicUnderEnv = store.toPublicConfig(active!, { HENGZHUN_COMMERCIAL_MODE: "1" });
      expect(publicUnderEnv.productMode).toBe("standalone_commercial");
      expect(publicUnderEnv.resolvedProductMode?.lockedByEnv).toBe(true);
    });
  });
});
