import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile, readFileWithRetry, statWithRetry } from "./jsonFileCache.js";
import {
  DEFAULT_GRADING_MODE,
  DEFAULT_GRADING_WORKFLOW_VERSION,
  DEFAULT_MODEL_TIMEOUT_MS,
  DEFAULT_LARGE_QUESTION_WORKFLOW,
  DEFAULT_RESPONSES_AGENT_MAX_OUTPUT_TOKENS,
  DEFAULT_RESPONSES_AGENT_MAX_REGIONS,
  DEFAULT_RESPONSES_AGENT_MAX_TOOL_ROUNDS,
  DEFAULT_RESPONSES_AGENT_REASONING_EFFORT,
  DEFAULT_RESPONSES_AGENT_TIMEOUT_MS,
  DEFAULT_REVIEW_REASONING_EFFORT,
  DEFAULT_TEACHER_REASONING_EFFORT,
  DEFAULT_UNREADABLE_REVIEW_THRESHOLD,
  DEFAULT_STAGED_LAYOUT_ENGINE,
  isAgyCliBaseUrl,
  normalizeTeacherReasoningEffort
} from "../shared/types.js";
import type {
  GradingMode,
  GradingWorkflowVersion,
  LargeQuestionWorkflow,
  ModelConfigInput,
  ModelRouteConfig,
  ModelRouteKey,
  NamedModelEndpointInput,
  PublicModelConfig,
  ResponsesAgentConfigInput,
  StagedLayoutEngine,
  TeacherReasoningEffort
} from "../shared/types.js";
import {
  normalizeProductModePreference,
  parseEnvProductMode,
  resolveProductMode,
  type ProductCompliancePolicy,
  type ProductCompliancePreference,
  type ProductMode,
  type ResolvedProductMode
} from "../shared/productMode.js";
import {
  DEFAULT_PADDLEOCR_JOB_URL,
  DEFAULT_PADDLEOCR_MODEL,
  DEFAULT_PADDLEOCR_POLL_INTERVAL_MS,
  DEFAULT_PADDLEOCR_TIMEOUT_MS
} from "./paddleOcr.js";

export interface ActiveModelConfig extends ModelConfigInput {
  id: string;
  updatedAt: string;
}

type StoredConfig = ActiveModelConfig;

interface EncryptedPayload {
  iv: string;
  tag: string;
  data: string;
}

const dataDirectory = process.env.APP_DATA_DIR
  ? path.resolve(process.env.APP_DATA_DIR)
  : path.resolve(".data");
const keyPath = path.join(dataDirectory, "master.key");
const configPath = path.join(dataDirectory, "model-config.enc.json");
const configBackupDirectory = path.join(dataDirectory, "config-backups");
const configBackupPath = path.join(configBackupDirectory, "model-config.enc.bak.json");
const productModePath = path.join(dataDirectory, "product-mode.json");
let configMutationQueue: Promise<unknown> = Promise.resolve();
let modelConfigCache: { stamp: string; value: ActiveModelConfig } | undefined;

function formatConfigStatStamp(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

export function invalidateModelConfigCache(): void {
  modelConfigCache = undefined;
}

async function readModelConfigFilesStamp(): Promise<{ missingConfig: boolean; stamp: string | null }> {
  let configStat: BigIntStats;
  try {
    configStat = await statWithRetry(configPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { missingConfig: true, stamp: null };
    }
    throw error;
  }
  try {
    const keyStat = await statWithRetry(keyPath);
    return {
      missingConfig: false,
      stamp: `${formatConfigStatStamp(configStat)}|${formatConfigStatStamp(keyStat)}`
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { missingConfig: false, stamp: null };
    }
    throw error;
  }
}

export class ProductModeEnvLockedError extends Error {
  readonly code = "E_PRODUCT_MODE_LOCKED_BY_ENV" as const;
  readonly statusCode = 409;
  readonly envVarName: string;

  constructor(envVarName: string, mode: ProductMode) {
    super(`当前运行模式已由环境变量 ${envVarName} 锁定为 ${mode}，无法通过界面或接口覆盖。`);
    this.name = "ProductModeEnvLockedError";
    this.envVarName = envVarName;
  }
}

interface PersistedProductModeFile extends ProductCompliancePreference {
  updatedAt: string;
}

async function readPersistedProductModeFile(): Promise<PersistedProductModeFile | null> {
  try {
    const raw = JSON.parse(await readFileWithRetry(productModePath)) as Partial<PersistedProductModeFile>;
    const normalized = normalizeProductModePreference({
      productMode: raw?.productMode,
      compliance: raw?.compliance
    });
    return {
      ...normalized,
      updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString()
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

async function writeProductModeFileAtomic(preference: ProductCompliancePreference): Promise<void> {
  const payload: PersistedProductModeFile = {
    ...preference,
    updatedAt: new Date().toISOString()
  };
  await atomicWriteFile(productModePath, JSON.stringify(payload, null, 2), { mode: 0o600, fsync: true });
}

function mutateConfig<T>(operation: () => Promise<T>): Promise<T> {
  const result = configMutationQueue.then(operation, operation);
  configMutationQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function readValidatedEncryptionKey(): Promise<Buffer> {
  const raw = (await readFile(keyPath, "utf8")).trim();
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error(`主密钥文件长度无效（期望 32 字节，实际 ${key.length} 字节），已中止操作以防止覆盖现有密钥`);
  }
  return key;
}

async function getEncryptionKey(): Promise<Buffer> {
  await mkdir(dataDirectory, { recursive: true });
  try {
    return await readValidatedEncryptionKey();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    const key = randomBytes(32);
    try {
      await writeFile(keyPath, key.toString("base64"), { encoding: "utf8", mode: 0o600, flag: "wx" });
      return key;
    } catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code === "EEXIST") {
        return await readValidatedEncryptionKey();
      }
      throw writeError;
    }
  }
}

async function writeEncryptedConfigAtomic(config: StoredConfig): Promise<void> {
  invalidateModelConfigCache();
  try {
    const encryptedJson = JSON.stringify(await encrypt(config));
    await atomicWriteFile(configPath, encryptedJson, { mode: 0o600, fsync: true });
    await atomicWriteFile(configBackupPath, encryptedJson, { mode: 0o600, fsync: false }).catch(() => undefined);
  } finally {
    invalidateModelConfigCache();
  }
}

async function encrypt(value: StoredConfig): Promise<EncryptedPayload> {
  const key = await getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: encrypted.toString("base64")
  };
}

async function decrypt(payload: EncryptedPayload): Promise<StoredConfig> {
  const key = await getEncryptionKey();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(payload.iv, "base64"));
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.data, "base64")),
    decipher.final()
  ]);
  return JSON.parse(decrypted.toString("utf8")) as StoredConfig;
}

function maskSecret(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}${"•".repeat(8)}`;
  }
  return `${trimmed.slice(0, 3)}${"•".repeat(10)}${trimmed.slice(-4)}`;
}

function normalizeStoredCustomEndpoints(
  endpoints: NamedModelEndpointInput[] | undefined
): NamedModelEndpointInput[] {
  if (!endpoints?.length) return [];
  const seenIds = new Set<string>();
  const normalized: NamedModelEndpointInput[] = [];
  for (const ep of endpoints) {
    if (!ep) continue;
    const id = ep.id?.trim() ?? "";
    const name = ep.name?.trim() ?? "";
    const baseUrl = ep.baseUrl?.trim().replace(/\/+$/, "") ?? "";
    if (!id || !name || !baseUrl || seenIds.has(id)) continue;
    seenIds.add(id);
    const apiKey = ep.apiKey?.trim();
    const defaultModel = ep.defaultModel?.trim();
    normalized.push({
      id,
      name,
      baseUrl,
      ...(defaultModel ? { defaultModel } : {}),
      ...(apiKey ? { apiKey } : {})
    });
  }
  return normalized;
}

function normalizeStoredModelRoutes(
  routes: Partial<Record<ModelRouteKey, ModelRouteConfig>> | undefined
): Partial<Record<ModelRouteKey, ModelRouteConfig>> {
  if (!routes) return {};
  const normalized: Partial<Record<ModelRouteKey, ModelRouteConfig>> = {};
  for (const [key, route] of Object.entries(routes) as Array<[ModelRouteKey, ModelRouteConfig]>) {
    if (!route) continue;
    const normalizedEffort = normalizeTeacherReasoningEffort(route.reasoningEffort);
    normalized[key] = {
      ...route,
      customEndpointId: route.customEndpointId?.trim() || undefined,
      model: route.model?.trim() ?? "",
      ...(normalizedEffort ? { reasoningEffort: normalizedEffort } : { reasoningEffort: undefined })
    };
  }
  return normalized;
}

function withConfigDefaults(config: StoredConfig): StoredConfig {
  const configuredTimeoutMs = Number(config.timeoutMs);
  const timeoutMs = configuredTimeoutMs === 120_000
    ? DEFAULT_MODEL_TIMEOUT_MS
    : configuredTimeoutMs;
  const unreadableReviewThreshold = Number(config.unreadableReviewThreshold);
  const teacherReasoningEffort: TeacherReasoningEffort =
    normalizeTeacherReasoningEffort(config.teacherReasoningEffort) ?? DEFAULT_TEACHER_REASONING_EFFORT;
  const reviewReasoningEffort: TeacherReasoningEffort =
    normalizeTeacherReasoningEffort(config.reviewReasoningEffort) ?? DEFAULT_REVIEW_REASONING_EFFORT;
  // The former global grading-mode switch is intentionally retired. Keep the
  // field in persisted/history shapes for backward compatibility, but all
  // saved configurations now resolve to the staged large-question pipeline.
  const gradingMode: GradingMode = DEFAULT_GRADING_MODE;
  const gradingWorkflowVersion: GradingWorkflowVersion = config.gradingWorkflowVersion === "nextgen"
    ? "nextgen"
    : DEFAULT_GRADING_WORKFLOW_VERSION;
  const largeQuestionWorkflow: LargeQuestionWorkflow = config.largeQuestionWorkflow === "responses_agent"
    ? "responses_agent"
    : DEFAULT_LARGE_QUESTION_WORKFLOW;
  const stagedLayoutEngine: StagedLayoutEngine = config.stagedLayoutEngine === "model_native"
    ? "model_native"
    : DEFAULT_STAGED_LAYOUT_ENGINE;
  const paddle = config.paddleOcr ?? {};
  const paddlePollIntervalMs = Number(paddle.pollIntervalMs);
  const paddleTimeoutMs = Number(paddle.timeoutMs);
  const paddleOcr = {
    jobUrl: paddle.jobUrl?.trim() || DEFAULT_PADDLEOCR_JOB_URL,
    model: paddle.model?.trim() || DEFAULT_PADDLEOCR_MODEL,
    pollIntervalMs: Number.isFinite(paddlePollIntervalMs) && paddlePollIntervalMs >= 0
      ? Math.floor(paddlePollIntervalMs)
      : DEFAULT_PADDLEOCR_POLL_INTERVAL_MS,
    timeoutMs: Number.isFinite(paddleTimeoutMs) && paddleTimeoutMs >= 1_000
      ? Math.floor(paddleTimeoutMs)
      : DEFAULT_PADDLEOCR_TIMEOUT_MS,
    useDocOrientationClassify: paddle.useDocOrientationClassify === true,
    useDocUnwarping: paddle.useDocUnwarping === true,
    useChartRecognition: paddle.useChartRecognition === true
  };
  const agent: Partial<ResponsesAgentConfigInput> = config.responsesAgent ?? {};
  const agentTimeoutMs = Number(agent.timeoutMs);
  const agentMaxOutputTokens = Number(agent.maxOutputTokens);
  const agentMaxToolRounds = Number(agent.maxToolRounds);
  const agentMaxRegions = Number(agent.maxRegions);
  const verifierReasoningEffort = normalizeTeacherReasoningEffort(agent.verifierReasoningEffort);
  const responsesAgent: ResponsesAgentConfigInput = {
    baseUrl: agent.baseUrl?.trim().replace(/\/+$/, "") || config.baseUrl.trim().replace(/\/+$/, ""),
    ...(agent.apiKey?.trim() ? { apiKey: agent.apiKey.trim() } : {}),
    model: agent.model?.trim() || config.visionModel.trim(),
    reasoningEffort: normalizeTeacherReasoningEffort(agent.reasoningEffort) ?? DEFAULT_RESPONSES_AGENT_REASONING_EFFORT,
    timeoutMs: Number.isFinite(agentTimeoutMs) && agentTimeoutMs >= 1_000
      ? Math.floor(agentTimeoutMs)
      : DEFAULT_RESPONSES_AGENT_TIMEOUT_MS,
    maxOutputTokens: Number.isFinite(agentMaxOutputTokens) && agentMaxOutputTokens >= 256
      ? Math.min(65_536, Math.floor(agentMaxOutputTokens))
      : DEFAULT_RESPONSES_AGENT_MAX_OUTPUT_TOKENS,
    maxToolRounds: Number.isFinite(agentMaxToolRounds) && agentMaxToolRounds >= 0
      ? Math.min(3, Math.floor(agentMaxToolRounds))
      : DEFAULT_RESPONSES_AGENT_MAX_TOOL_ROUNDS,
    maxRegions: Number.isFinite(agentMaxRegions) && agentMaxRegions >= 0
      ? Math.min(6, Math.floor(agentMaxRegions))
      : DEFAULT_RESPONSES_AGENT_MAX_REGIONS,
    // Old configurations predate this switch and must retain the safer
    // behavior. Only an explicit false disables semantic-risk escalation.
    backendGuardrailsEnabled: agent.backendGuardrailsEnabled !== false,
    independentVerifierEnabled: agent.independentVerifierEnabled === true,
    ...(agent.verifierBaseUrl?.trim() ? { verifierBaseUrl: agent.verifierBaseUrl.trim().replace(/\/+$/, "") } : {}),
    ...(agent.verifierApiKey?.trim() ? { verifierApiKey: agent.verifierApiKey.trim() } : {}),
    ...(agent.verifierModel?.trim() ? { verifierModel: agent.verifierModel.trim() } : {}),
    ...(verifierReasoningEffort ? { verifierReasoningEffort } : {})
  };
  const configuredMaxConcurrency = Number(config.maxConcurrency);
  const maxConcurrency = Number.isFinite(configuredMaxConcurrency) && configuredMaxConcurrency >= 1
    ? Math.min(20, Math.floor(configuredMaxConcurrency))
    : 2;
  const configuredMaxRetries = Number(config.maxRetries);
  const maxRetries = Number.isFinite(configuredMaxRetries) && configuredMaxRetries >= 0
    ? Math.min(5, Math.floor(configuredMaxRetries))
    : 1;
  const configuredMaxOutputTokens = Number(config.maxOutputTokens);
  const maxOutputTokens = Number.isFinite(configuredMaxOutputTokens) && configuredMaxOutputTokens >= 256
    ? Math.min(65_536, Math.floor(configuredMaxOutputTokens))
    : 4_096;
  const productModePreference = normalizeProductModePreference({
    productMode: config.productMode,
    compliance: config.compliance
  });
  return {
    ...config,
    // The current grading contract only permits provider-enforced strict JSON
    // Schema output. Keep the legacy capability fields for compatibility with
    // old saved configurations, but normalize their effective values here.
    supportsJsonSchema: true,
    supportsJsonObject: false,
    maxConcurrency,
    maxRetries,
    maxOutputTokens,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs >= 1_000
      ? timeoutMs
      : DEFAULT_MODEL_TIMEOUT_MS,
    unreadableReviewThreshold: Number.isFinite(unreadableReviewThreshold) && unreadableReviewThreshold >= 0.5
      ? unreadableReviewThreshold
      : DEFAULT_UNREADABLE_REVIEW_THRESHOLD,
    teacherReasoningEffort,
    reviewBaseUrl: config.reviewBaseUrl?.trim().replace(/\/+$/, "") ?? "",
    reviewModel: config.reviewModel?.trim() ?? "",
    reviewReasoningEffort,
    gradingMode,
    gradingWorkflowVersion,
    largeQuestionWorkflow,
    stagedLayoutEngine,
    modelRoutes: normalizeStoredModelRoutes(config.modelRoutes),
    customEndpoints: normalizeStoredCustomEndpoints(config.customEndpoints),
    paddleOcr,
    responsesAgent,
    smallQuestionBlindReviewEnabled: config.smallQuestionBlindReviewEnabled !== false,
    nextgenBlindPerceptionEnabled: config.nextgenBlindPerceptionEnabled !== false,
    productMode: productModePreference.productMode,
    compliance: productModePreference.compliance
  };
}

let configRecoveryInFlight: Promise<ActiveModelConfig | null> | null = null;

async function tryRecoverModelConfigFromBackup(rawCorruptedContent: string): Promise<ActiveModelConfig | null> {
  invalidateModelConfigCache();
  // Always validate master.key first so a damaged master.key is never masked by backup recovery.
  await readValidatedEncryptionKey();
  let backupRaw: string;
  try {
    backupRaw = await readFileWithRetry(configBackupPath);
  } catch {
    return null;
  }
  const backupPayload = JSON.parse(backupRaw) as EncryptedPayload;
  const recovered = withConfigDefaults(await decrypt(backupPayload));
  const quarantinePath = path.join(configBackupDirectory, `model-config.corrupt.${Date.now()}.json`);
  await atomicWriteFile(quarantinePath, rawCorruptedContent, { mode: 0o600, fsync: true }).catch(() => undefined);
  await atomicWriteFile(configPath, backupRaw, { mode: 0o600, fsync: true });
  invalidateModelConfigCache();
  return recovered;
}

export async function readModelConfig(): Promise<ActiveModelConfig | null> {
  const preCheck = await readModelConfigFilesStamp();
  if (preCheck.missingConfig) {
    invalidateModelConfigCache();
    return null;
  }
  if (preCheck.stamp && modelConfigCache?.stamp === preCheck.stamp) {
    return structuredClone(modelConfigCache.value);
  }

  let raw: string;
  try {
    raw = await readFileWithRetry(configPath);
  } catch (error) {
    invalidateModelConfigCache();
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const payload = JSON.parse(raw) as EncryptedPayload;
    const decoded = withConfigDefaults(await decrypt(payload));
    const postCheck = await readModelConfigFilesStamp().catch(() => ({ missingConfig: false, stamp: null }));
    if (!postCheck.missingConfig && postCheck.stamp && postCheck.stamp === preCheck.stamp) {
      modelConfigCache = { stamp: postCheck.stamp, value: structuredClone(decoded) };
    } else {
      invalidateModelConfigCache();
    }
    return structuredClone(decoded);
  } catch (error) {
    invalidateModelConfigCache();
    if (error instanceof Error && error.message.includes("主密钥文件长度无效")) {
      throw error;
    }
    if (!configRecoveryInFlight) {
      configRecoveryInFlight = tryRecoverModelConfigFromBackup(raw)
        .catch(() => null)
        .finally(() => { configRecoveryInFlight = null; });
    }
    const recovered = await configRecoveryInFlight;
    if (recovered) return structuredClone(recovered);
    throw error;
  }
}

export async function requireModelConfig(): Promise<ActiveModelConfig> {
  const config = await readModelConfig();
  if (!config?.enabled) throw new Error("请先在模型服务中保存并启用一个配置");
  const hasCustomEndpointKey = config.customEndpoints?.some((ep) => Boolean(ep.apiKey?.trim())) ?? false;
  const hasAgyCliEndpoint = isAgyCliBaseUrl(config.baseUrl)
    || (config.customEndpoints?.some((ep) => isAgyCliBaseUrl(ep.baseUrl)) ?? false);
  if (!config.apiKey && !config.responsesAgent?.apiKey && !hasCustomEndpointKey && !hasAgyCliEndpoint) {
    throw new Error("当前模型配置缺少 API Key");
  }
  return config;
}

export async function readEffectiveProductMode(
  env: Record<string, string | undefined> = process.env
): Promise<ResolvedProductMode> {
  if (parseEnvProductMode(env)) {
    return resolveProductMode({ env });
  }
  const persistedFile = await readPersistedProductModeFile();
  if (persistedFile) {
    return resolveProductMode({
      env,
      configuredMode: persistedFile.productMode,
      configuredCompliance: persistedFile.compliance
    });
  }
  const storedConfig = await readModelConfig().catch(() => null);
  return resolveProductMode({
    env,
    configuredMode: storedConfig?.productMode,
    configuredCompliance: storedConfig?.compliance
  });
}

export async function saveProductModePreference(
  input: {
    productMode?: ProductMode;
    compliance?: Partial<ProductCompliancePolicy>;
  },
  env: Record<string, string | undefined> = process.env
): Promise<ResolvedProductMode> {
  return mutateConfig(async () => {
    const envLock = parseEnvProductMode(env);
    if (envLock) {
      throw new ProductModeEnvLockedError(envLock.envVarName, envLock.mode);
    }
    const preference = normalizeProductModePreference(input);
    await writeProductModeFileAtomic(preference);
    const current = await readModelConfig().catch(() => null);
    if (current) {
      const updated = withConfigDefaults({
        ...current,
        productMode: preference.productMode,
        compliance: preference.compliance,
        updatedAt: new Date().toISOString()
      });
      await writeEncryptedConfigAtomic(updated);
    }
    return resolveProductMode({
      env,
      configuredMode: preference.productMode,
      configuredCompliance: preference.compliance
    });
  });
}

export async function saveModelConfig(input: ModelConfigInput): Promise<PublicModelConfig> {
  return mutateConfig(async () => {
    const current = await readModelConfig();
    const persistedMode = await readPersistedProductModeFile();
    const hasIncomingMode = input.productMode !== undefined || input.compliance !== undefined;
    const productModePreference = hasIncomingMode
      ? normalizeProductModePreference({ productMode: input.productMode, compliance: input.compliance })
      : normalizeProductModePreference({
          productMode: persistedMode?.productMode ?? current?.productMode,
          compliance: persistedMode?.compliance ?? current?.compliance
        });
    const apiKey = input.apiKey?.trim() || current?.apiKey || "";
    const reviewApiKey = input.reviewApiKey?.trim() || current?.reviewApiKey || "";
    const existingEndpointsById = new Map(
      (current?.customEndpoints ?? []).map((ep) => [ep.id.trim(), ep] as const)
    );
    const customEndpoints = input.customEndpoints !== undefined
      ? normalizeStoredCustomEndpoints(input.customEndpoints.map((ep) => {
          const trimmedId = ep.id?.trim() ?? "";
          const incomingKey = ep.apiKey?.trim();
          const retainedKey = existingEndpointsById.get(trimmedId)?.apiKey?.trim();
          const resolvedKey = incomingKey || retainedKey || undefined;
          const defaultModel = ep.defaultModel?.trim() || undefined;
          return {
            id: trimmedId,
            name: ep.name?.trim() ?? "",
            baseUrl: ep.baseUrl?.trim().replace(/\/+$/, "") ?? "",
            ...(defaultModel ? { defaultModel } : {}),
            ...(resolvedKey ? { apiKey: resolvedKey } : {})
          };
        }))
      : normalizeStoredCustomEndpoints(current?.customEndpoints);
    const incomingAgent = input.responsesAgent;
    const currentAgent = current?.responsesAgent;
    const responsesAgent = incomingAgent ? {
      ...incomingAgent,
      baseUrl: incomingAgent.baseUrl.trim().replace(/\/+$/, ""),
      model: incomingAgent.model.trim(),
      ...(incomingAgent.apiKey?.trim() || currentAgent?.apiKey ? { apiKey: incomingAgent.apiKey?.trim() || currentAgent?.apiKey } : {}),
      ...(incomingAgent.verifierApiKey?.trim() || currentAgent?.verifierApiKey ? { verifierApiKey: incomingAgent.verifierApiKey?.trim() || currentAgent?.verifierApiKey } : {})
    } : currentAgent;
    const stored: StoredConfig = {
      ...input,
      supportsJsonSchema: true,
      supportsJsonObject: false,
      name: input.name.trim(),
      baseUrl: input.baseUrl.trim().replace(/\/+$/, ""),
      apiKey,
      visionModel: input.visionModel.trim(),
      textModel: input.textModel.trim(),
      reviewBaseUrl: input.reviewBaseUrl?.trim().replace(/\/+$/, "") ?? "",
      reviewApiKey,
      reviewModel: input.reviewModel?.trim() ?? "",
      customEndpoints,
      ...(responsesAgent ? { responsesAgent } : {}),
      productMode: productModePreference.productMode,
      compliance: productModePreference.compliance,
      id: current?.id ?? crypto.randomUUID(),
      updatedAt: new Date().toISOString()
    };
    const normalized = withConfigDefaults(stored);
    await writeEncryptedConfigAtomic(normalized);
    if (hasIncomingMode && !parseEnvProductMode(process.env)) {
      await writeProductModeFileAtomic(productModePreference);
    }
    return toPublicConfig(normalized);
  });
}

/**
 * 将扩展凭据池中的指定渠道一键提升为全局主凭据（原子交换加密密钥，将原主凭据归档回凭据池，零明文外泄、零凭据丢失）。
 */
export async function activateCustomEndpoint(endpointId: string): Promise<PublicModelConfig> {
  return mutateConfig(async () => {
    const current = await readModelConfig();
    if (!current) {
      throw new Error("当前尚未保存任何模型配置，请先保存后再切换主凭据");
    }
    const targetId = endpointId.trim();
    const list = [...(current.customEndpoints ?? [])];
    const idx = list.findIndex((ep) => ep.id.trim() === targetId);
    if (idx < 0) {
      throw new Error("未找到要切换的凭据项，请先点击保存设置后再设为主凭据");
    }
    const target = list[idx]!;
    list.splice(idx, 1);

    const archivedPrimaryId = `ep-${randomBytes(4).toString("hex")}`;
    if (current.baseUrl.trim()) {
      const prevPrimaryModel = current.visionModel.trim() || current.textModel.trim() || undefined;
      list.unshift({
        id: archivedPrimaryId,
        name: current.name.trim() || "原主凭据",
        baseUrl: current.baseUrl.trim().replace(/\/+$/, ""),
        ...(prevPrimaryModel ? { defaultModel: prevPrimaryModel } : {}),
        ...(current.apiKey?.trim() ? { apiKey: current.apiKey.trim() } : {})
      });
    }

    const nextRoutes: Partial<Record<ModelRouteKey, ModelRouteConfig>> = { ...(current.modelRoutes ?? {}) };
    for (const [key, route] of Object.entries(nextRoutes) as Array<[ModelRouteKey, ModelRouteConfig | undefined]>) {
      if (!route) continue;
      if (route.customEndpointId?.trim() === targetId) {
        nextRoutes[key] = {
          ...route,
          endpoint: "teacher",
          customEndpointId: undefined
        };
      }
    }

    const nextDefaultModel = target.defaultModel?.trim();
    const updated: StoredConfig = withConfigDefaults({
      ...current,
      name: target.name.trim() || current.name,
      baseUrl: target.baseUrl.trim().replace(/\/+$/, ""),
      apiKey: target.apiKey?.trim() ?? "",
      visionModel: nextDefaultModel || current.visionModel,
      textModel: nextDefaultModel || current.textModel,
      customEndpoints: normalizeStoredCustomEndpoints(list),
      modelRoutes: normalizeStoredModelRoutes(nextRoutes),
      updatedAt: new Date().toISOString()
    });

    await writeEncryptedConfigAtomic(updated);
    return toPublicConfig(updated);
  });
}

export function toPublicConfig(
  config: StoredConfig,
  env: Record<string, string | undefined> = process.env
): PublicModelConfig {
  const apiKey = config.apiKey ?? "";
  const reviewApiKey = config.reviewApiKey ?? "";
  const primaryIsAgy = isAgyCliBaseUrl(config.baseUrl);
  const reviewIsAgy = isAgyCliBaseUrl(config.reviewBaseUrl);
  const agent = config.responsesAgent;
  const agentApiKey = agent?.apiKey ?? "";
  const verifierApiKey = agent?.verifierApiKey ?? "";
  const resolvedProductMode = resolveProductMode({
    env,
    configuredMode: config.productMode,
    configuredCompliance: config.compliance
  });
  return {
    id: config.id,
    name: config.name,
    baseUrl: config.baseUrl,
    visionModel: config.visionModel,
    textModel: config.textModel,
    reviewBaseUrl: config.reviewBaseUrl ?? "",
    reviewModel: config.reviewModel ?? "",
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    maxConcurrency: config.maxConcurrency,
    maxOutputTokens: config.maxOutputTokens,
    unreadableReviewThreshold: config.unreadableReviewThreshold ?? DEFAULT_UNREADABLE_REVIEW_THRESHOLD,
    gradingMode: config.gradingMode ?? DEFAULT_GRADING_MODE,
    gradingWorkflowVersion: config.gradingWorkflowVersion ?? DEFAULT_GRADING_WORKFLOW_VERSION,
    largeQuestionWorkflow: config.largeQuestionWorkflow ?? DEFAULT_LARGE_QUESTION_WORKFLOW,
    stagedLayoutEngine: config.stagedLayoutEngine ?? DEFAULT_STAGED_LAYOUT_ENGINE,
    teacherReasoningEffort: config.teacherReasoningEffort ?? DEFAULT_TEACHER_REASONING_EFFORT,
    reviewReasoningEffort: config.reviewReasoningEffort ?? DEFAULT_REVIEW_REASONING_EFFORT,
    modelRoutes: config.modelRoutes,
    productMode: resolvedProductMode.mode,
    compliance: resolvedProductMode.compliance,
    resolvedProductMode,
    customEndpoints: (config.customEndpoints ?? []).map((ep) => {
      const epIsAgy = isAgyCliBaseUrl(ep.baseUrl);
      const epHasStoredKey = Boolean(ep.apiKey?.trim());
      return {
        id: ep.id,
        name: ep.name,
        baseUrl: ep.baseUrl,
        ...(ep.defaultModel ? { defaultModel: ep.defaultModel } : {}),
        apiKeyMasked: epHasStoredKey ? maskSecret(ep.apiKey) : (epIsAgy ? "本地 AGY 常驻免密" : ""),
        hasApiKey: epHasStoredKey || epIsAgy
      };
    }),
    paddleOcr: config.paddleOcr,
    smallQuestionBlindReviewEnabled: config.smallQuestionBlindReviewEnabled !== false,
    nextgenBlindPerceptionEnabled: config.nextgenBlindPerceptionEnabled !== false,
    ...(agent ? {
      responsesAgent: {
        baseUrl: agent.baseUrl,
        model: agent.model,
        reasoningEffort: agent.reasoningEffort,
        timeoutMs: agent.timeoutMs,
        maxOutputTokens: agent.maxOutputTokens,
        maxToolRounds: agent.maxToolRounds,
        maxRegions: agent.maxRegions,
        backendGuardrailsEnabled: agent.backendGuardrailsEnabled,
        independentVerifierEnabled: agent.independentVerifierEnabled,
        ...(agent.verifierBaseUrl ? { verifierBaseUrl: agent.verifierBaseUrl } : {}),
        ...(agent.verifierModel ? { verifierModel: agent.verifierModel } : {}),
        ...(agent.verifierReasoningEffort ? { verifierReasoningEffort: agent.verifierReasoningEffort } : {}),
        apiKeyMasked: maskSecret(agentApiKey),
        hasApiKey: Boolean(agentApiKey.trim()),
        verifierApiKeyMasked: maskSecret(verifierApiKey),
        hasVerifierApiKey: Boolean(verifierApiKey.trim())
      }
    } : {}),
    supportsJsonSchema: true,
    supportsJsonObject: false,
    supportsBase64Images: config.supportsBase64Images,
    enabled: config.enabled,
    hasApiKey: Boolean(apiKey.trim()) || primaryIsAgy,
    apiKeyMasked: apiKey.trim() ? maskSecret(apiKey) : (primaryIsAgy ? "本地 AGY 常驻免密" : ""),
    hasReviewApiKey: Boolean(reviewApiKey.trim()) || reviewIsAgy,
    reviewApiKeyMasked: reviewApiKey.trim() ? maskSecret(reviewApiKey) : (reviewIsAgy ? "本地 AGY 常驻免密" : ""),
    updatedAt: config.updatedAt
  };
}
