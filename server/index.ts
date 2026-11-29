import express from "express";
import multer from "multer";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DEFAULT_TEACHER_REASONING_EFFORT, DEFAULT_UNREADABLE_REVIEW_THRESHOLD, MAX_MODEL_SYSTEM_PROMPT_LENGTH, MODEL_ROUTE_KEYS, TEACHER_REASONING_EFFORTS } from "../shared/types.js";
import type { ModelConfigInput, Rubric } from "../shared/types.js";
import { MAX_IMAGE_BYTES, MAX_RUBRIC_MATERIAL_IMAGES } from "../shared/uiConstants.js";
import { normalizeUserEditedRubricTitle } from "../shared/rubricTitle.js";
import { COMMERCIAL_MODE_BLOCKED_CODE, isCommercialComplianceError, PRODUCT_MODES } from "../shared/productMode.js";
import { guardServerPipelineGrade, guardServerSiteSubmission } from "./complianceGuard.js";
import {
  activateCustomEndpoint,
  ProductModeEnvLockedError,
  readEffectiveProductMode,
  readModelConfig,
  requireModelConfig,
  saveModelConfig,
  saveProductModePreference,
  toPublicConfig
} from "./configStore.js";
import { createDemoResults, demoQuestion, demoReference, demoRubric } from "./demoData.js";
import { DocumentExtractError, extractDocumentContent } from "./documentExtractor.js";
import { ExamPaperImportInputError, importExamPaperTemplates, parseExamPaper } from "./examPaperImporter.js";
import {
  optionalGradeLevelSchema,
  optionalPaperStyleSchema,
  optionalParadigmSelectionSchema,
  optionalSubjectSelectionSchema,
  resolveMultiSubjectRequestOptions
} from "./multiSubjectRequest.js";
import {
  getAgyAcpDaemonStatus,
  restartAgyAcpDaemon,
  shutdownAgyAcpDaemon,
  shutdownAgyAcpDaemonGracefully,
  warmupAgyAcpDaemon
} from "./agyAcpClient.js";
import { testModelConnection } from "./modelClient.js";
import { assertSafeModelBaseUrl, assertSafePublicHttpsUrl } from "./outboundUrlPolicy.js";
import {
  createLocalPipelineTask,
  getLocalPipelineTask,
  resolveLocalPipelineTaskAssetPath
} from "./localPipelineTaskStore.js";
import { createBatchSlicingRouter } from "./batchSlicing/router.js";
import { assertRubricIntegrity, rubricSchema } from "./schemas.js";
import {
  calibrateRubricFromSamples,
  EMPTY_SAMPLE_CALIBRATION_ERROR_MESSAGE,
  gradeStudentAnswer,
  refineRubric,
  RubricCalibrationPreconditionError,
  structureRubric
} from "./workflows.js";
import {
  generateCohortAnalyticsL2,
  getTemplateAnalyticsPayload,
  listAnalyticsOverview,
  saveBatchCustomName
} from "./learningAnalytics.js";
import { registerReportRoutes } from "./reports/reportRoutes.js";
import { loadCachedPaddleOcrAudit } from "./largeQuestionReplay.js";
import { resolveGradingArtifactPath } from "./gradingArtifactStore.js";
import { redactSecrets } from "./secretRedaction.js";
import {
  closeHistoryStore,
  deleteGradingRecords,
  deleteTemplates,
  getGradingRecordArtifacts,
  getGradingRecordAuditDetail,
  getGradingRecordModelCallsRawJson,
  getHistoryOverview,
  getRegradeContext,
  getSerializedHttpHistoryRecordsSummary,
  getTemplate,
  getTemplateForAnalytics,
  getTemplateGradingContext,
  ensurePipelineFixtureTemplate,
  flushHistoryShardBackups,
  getHistoryRecordsSnapshot,
  getHistoryRevision,
  listTemplates,
  normalizeUploadedFileName,
  resolveAssetPath,
  resolveTemplateGradingText,
  saveGradingRecord,
  saveRegradedRecord,
  saveTemplate,
  updateHistoryRecordHumanReview,
  updateHistoryRecordSiteSubmission,
  updateTemplateMaterials,
  updateTemplateRubric
} from "./historyStore.js";
import {
  beginOperation,
  clearCompletedLogs,
  completeOperation,
  failOperation,
  forceStopOperation,
  getLogSnapshot,
  isOperationCancelled,
  releaseOperationModelCalls,
  serveSystemLogSse
} from "./systemLog.js";

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 30 }
});
const port = Number(process.env.PORT ?? 8788);
const host = "127.0.0.1";
const configuredApiToken = process.env.HENGZHUN_API_TOKEN?.trim();

// 从 package.json 读取应用版本，避免与 package.json 版本号脱钩。
// 开发模式：server/../../package.json = 项目根；打包版：dist-server/server/../../package.json = app.asar 根。
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = (() => {
  try {
    const packageJson = JSON.parse(readFileSync(path.resolve(moduleDirectory, "../../package.json"), "utf8")) as { version?: string };
    return packageJson.version?.trim() || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

if (!configuredApiToken || configuredApiToken.length < 32) {
  throw new Error("本地 API 缺少 HENGZHUN_API_TOKEN，必须通过受支持的启动命令运行工作台");
}
const apiToken = configuredApiToken;

app.use(express.json({ limit: "5mb" }));

function validApiToken(value: string | undefined) {
  if (!value) return false;
  const received = Buffer.from(value);
  const expected = Buffer.from(apiToken);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function apiTokenFromCookie(value: string | undefined) {
  return value?.split(";").map((part) => part.trim()).find((part) => part.startsWith("hengzhun_api_token="))
    ?.slice("hengzhun_api_token=".length);
}

app.use("/api", (req, res, next) => {
  if (req.path === "/health") {
    next();
    return;
  }
  if (!validApiToken(req.get("x-hengzhun-token")) && !validApiToken(apiTokenFromCookie(req.get("cookie")))) {
    res.status(401).json({ error: "本地 API 请求未通过工作台鉴权" });
    return;
  }
  next();
});

interface EncodedTemplateImage {
  mimeType: string;
  base64: string;
  label: string;
}

interface CachedTemplateMaterialsEntry {
  templateId: string;
  cacheKey: string; // `${template.id}::${template.updatedAt}`
  assetSignature: string;
  estimatedBytes: number;
  questionImages: EncodedTemplateImage[];
  referenceImages: EncodedTemplateImage[];
}

const TEMPLATE_MATERIALS_LRU_CAPACITY = 16;
const TEMPLATE_MATERIALS_MAX_BYTES = 128 * 1024 * 1024;
/** Indexed by `${template.id}::${template.updatedAt}`, capped at 16 distinct templates and 128MB total (LRU). */
const templateMaterialsLruByKey = new Map<string, CachedTemplateMaterialsEntry>();
/** Tracks the active `${template.id}::${template.updatedAt}` key per template so record writes re-index in O(1) without re-reading disk. */
const activeCacheKeyByTemplateId = new Map<string, string>();
let templateMaterialsTotalBytes = 0;

function estimateTemplateMaterialsBytes(
  questionImages: EncodedTemplateImage[],
  referenceImages: EncodedTemplateImage[]
): number {
  let total = 0;
  for (const image of [...questionImages, ...referenceImages]) {
    total += Buffer.byteLength(image.base64, "utf8") + Buffer.byteLength(image.label, "utf8") + Buffer.byteLength(image.mimeType, "utf8");
  }
  return total;
}

function deleteTemplateMaterialsByKey(key: string): void {
  const existing = templateMaterialsLruByKey.get(key);
  if (!existing) return;
  templateMaterialsLruByKey.delete(key);
  templateMaterialsTotalBytes = Math.max(0, templateMaterialsTotalBytes - existing.estimatedBytes);
  if (activeCacheKeyByTemplateId.get(existing.templateId) === key) {
    activeCacheKeyByTemplateId.delete(existing.templateId);
  }
}

function evictTemplateMaterialsCache(templateIds: Iterable<string>): void {
  for (const templateId of templateIds) {
    const activeKey = activeCacheKeyByTemplateId.get(templateId);
    if (activeKey) {
      deleteTemplateMaterialsByKey(activeKey);
    }
    for (const key of [...templateMaterialsLruByKey.keys()]) {
      if (key.startsWith(`${templateId}::`)) {
        deleteTemplateMaterialsByKey(key);
      }
    }
  }
}

function storeTemplateMaterialsLru(entry: CachedTemplateMaterialsEntry): void {
  const previousKey = activeCacheKeyByTemplateId.get(entry.templateId);
  if (previousKey && previousKey !== entry.cacheKey) {
    deleteTemplateMaterialsByKey(previousKey);
  }
  if (templateMaterialsLruByKey.has(entry.cacheKey)) {
    deleteTemplateMaterialsByKey(entry.cacheKey);
  }
  if (entry.estimatedBytes > TEMPLATE_MATERIALS_MAX_BYTES) {
    return;
  }
  while (
    templateMaterialsLruByKey.size >= TEMPLATE_MATERIALS_LRU_CAPACITY
    || (templateMaterialsLruByKey.size > 0 && templateMaterialsTotalBytes + entry.estimatedBytes > TEMPLATE_MATERIALS_MAX_BYTES)
  ) {
    const oldestKey = templateMaterialsLruByKey.keys().next().value;
    if (!oldestKey) break;
    deleteTemplateMaterialsByKey(oldestKey);
  }
  templateMaterialsLruByKey.set(entry.cacheKey, entry);
  templateMaterialsTotalBytes += entry.estimatedBytes;
  activeCacheKeyByTemplateId.set(entry.templateId, entry.cacheKey);
}

async function getCachedTemplateGradingMaterials(templateId: string): Promise<{
  rubric: Rubric;
  questionText: string;
  referenceText: string;
  questionImages: EncodedTemplateImage[];
  referenceImages: EncodedTemplateImage[];
} | null> {
  const snapshot = await getTemplateForAnalytics(templateId);
  if (!snapshot) return null;
  const { template } = snapshot;
  const resolvedText = resolveTemplateGradingText({
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: template.rubric
  });
  const storageKind = template.imageStorageKind ?? "legacy_full_pages";
  const cacheKey = `${template.id}::${template.updatedAt}`;
  const assetSignature = `${storageKind}|q:${(template.questionImages ?? []).map((item) => item.id).join(",")}|r:${(template.referenceImages ?? []).map((item) => item.id).join(",")}`;

  const exactHit = templateMaterialsLruByKey.get(cacheKey);
  if (exactHit && exactHit.assetSignature === assetSignature) {
    storeTemplateMaterialsLru(exactHit);
    return {
      rubric: structuredClone(template.rubric),
      questionText: resolvedText.questionText,
      referenceText: resolvedText.referenceText,
      questionImages: exactHit.questionImages,
      referenceImages: exactHit.referenceImages
    };
  }

  // If `template.updatedAt` advanced solely due to `saveGradingRecord` while image assets remain identical,
  // re-index under the new `${template.id}::${template.updatedAt}` key without re-reading disk or re-encoding Base64.
  const previousKey = activeCacheKeyByTemplateId.get(template.id);
  const previousEntry = previousKey ? templateMaterialsLruByKey.get(previousKey) : undefined;
  if (previousEntry && previousEntry.assetSignature === assetSignature) {
    const promoted: CachedTemplateMaterialsEntry = {
      ...previousEntry,
      cacheKey
    };
    storeTemplateMaterialsLru(promoted);
    return {
      rubric: structuredClone(template.rubric),
      questionText: resolvedText.questionText,
      referenceText: resolvedText.referenceText,
      questionImages: promoted.questionImages,
      referenceImages: promoted.referenceImages
    };
  }

  if (storageKind !== "figures_only" || (template.questionImages?.length ?? 0) === 0) {
    const emptyEntry: CachedTemplateMaterialsEntry = {
      templateId: template.id,
      cacheKey,
      assetSignature,
      estimatedBytes: 0,
      questionImages: [],
      referenceImages: []
    };
    storeTemplateMaterialsLru(emptyEntry);
    return {
      rubric: structuredClone(template.rubric),
      questionText: resolvedText.questionText,
      referenceText: resolvedText.referenceText,
      questionImages: [],
      referenceImages: []
    };
  }

  const rawContext = await getTemplateGradingContext(templateId);
  if (!rawContext) return null;
  const toEncodedImage = (file: { fileName: string; mimeType: string; buffer: Buffer }, label: string): EncodedTemplateImage => ({
    mimeType: file.mimeType,
    base64: file.buffer.toString("base64"),
    label
  });
  const encodedQuestionImages = rawContext.questionImages.map((file, index) =>
    toEncodedImage(file, `[题图 ${index + 1}：${file.fileName}]`)
  );
  const encodedReferenceImages: EncodedTemplateImage[] = [];
  storeTemplateMaterialsLru({
    templateId: template.id,
    cacheKey,
    assetSignature,
    estimatedBytes: estimateTemplateMaterialsBytes(encodedQuestionImages, encodedReferenceImages),
    questionImages: encodedQuestionImages,
    referenceImages: encodedReferenceImages
  });
  return {
    rubric: rawContext.rubric,
    questionText: rawContext.questionText,
    referenceText: rawContext.referenceText,
    questionImages: encodedQuestionImages,
    referenceImages: encodedReferenceImages
  };
}

function asyncRoute(handler: (req: express.Request, res: express.Response) => Promise<void>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req, res).catch(next);
  };
}

app.get("/api/health", asyncRoute(async (_req, res) => {
  const productMode = await readEffectiveProductMode();
  res.json({
    ok: true,
    version: APP_VERSION,
    time: new Date().toISOString(),
    productMode: productMode.mode,
    compliance: productMode.compliance,
    lockedByEnv: productMode.lockedByEnv
  });
}));

app.get("/api/health/agy-acp", (_req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    ...getAgyAcpDaemonStatus()
  });
});

app.post("/api/health/agy-acp/restart", asyncRoute(async (_req, res) => {
  const status = await restartAgyAcpDaemon();
  res.json({
    ok: status.state === "ready",
    restarted: true,
    time: new Date().toISOString(),
    ...status
  });
}));

app.post("/api/health/agy-acp/shutdown", asyncRoute(async (_req, res) => {
  const result = await shutdownAgyAcpDaemonGracefully({ timeoutMs: 1_500 });
  res.json({
    ok: true,
    ...result,
    time: new Date().toISOString(),
    ...getAgyAcpDaemonStatus()
  });
}));

app.get("/api/product-mode", asyncRoute(async (_req, res) => {
  res.json(await readEffectiveProductMode());
}));

const productModeUpdateSchema = z.object({
  productMode: z.enum(PRODUCT_MODES).optional(),
  compliance: z.object({
    disableExternalWebGrading: z.boolean().optional(),
    disableThirdPartyDomInjection: z.boolean().optional(),
    disableAutoScoreSubmission: z.boolean().optional(),
    requireTeacherFinalSignoff: z.boolean().optional()
  }).optional()
});

app.put("/api/product-mode", asyncRoute(async (req, res) => {
  const input = productModeUpdateSchema.parse(req.body ?? {});
  res.json(await saveProductModePreference(input));
}));

app.get("/api/logs", (req, res) => {
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit ?? 300) || 300));
  res.json(getLogSnapshot(limit));
});

app.get("/api/logs/stream", (req, res) => {
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit ?? 400) || 400));
  serveSystemLogSse(req, res, limit);
});

app.delete("/api/logs", (_req, res) => {
  clearCompletedLogs();
  res.status(204).end();
});

app.post("/api/operations/:id/force-stop", (req, res) => {
  const operationId = z.string().uuid().parse(req.params.id);
  const operation = forceStopOperation(operationId);
  if (!operation) {
    res.status(404).json({ error: "任务已结束或不存在" });
    return;
  }
  res.json({ ok: true, operationId, label: operation.label, scope: operation.scope });
});

app.get("/api/model-config", asyncRoute(async (_req, res) => {
  const config = await readModelConfig();
  res.json(config ? toPublicConfig(config) : null);
}));

app.put("/api/model-config", asyncRoute(async (req, res) => {
  const routeSchema = z.object({
    endpoint: z.enum(["teacher", "review"]),
    customEndpointId: z.string().trim().max(100).optional(),
    model: z.string().trim().max(200),
    reasoningEffort: z.enum(TEACHER_REASONING_EFFORTS).optional(),
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
    maxRetries: z.number().int().min(0).max(5).optional(),
    maxOutputTokens: z.number().int().min(256).max(65_536).optional(),
    systemPrompt: z.string().trim().max(MAX_MODEL_SYSTEM_PROMPT_LENGTH).optional(),
    systemPromptMode: z.enum(["append", "replace"]).optional()
  });
  const modelRoutesSchema = z.record(z.string(), routeSchema).superRefine((routes, context) => {
    const allowedRouteKeys = new Set<string>(MODEL_ROUTE_KEYS);
    for (const key of Object.keys(routes)) {
      if (!allowedRouteKeys.has(key)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `未知模型路由：${key}` });
      }
    }
  });
  const customEndpointSchema = z.object({
    id: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(120),
    baseUrl: z.string().url(),
    apiKey: z.string().optional(),
    defaultModel: z.string().trim().max(200).optional()
  });
  const schema = z.object({
    name: z.string().min(1), baseUrl: z.string().url(), apiKey: z.string().optional(),
    visionModel: z.string().min(1), textModel: z.string().min(1),
    reviewBaseUrl: z.union([z.string().url(), z.literal("")]).optional().default(""),
    reviewApiKey: z.string().optional(), reviewModel: z.string().optional().default(""),
    timeoutMs: z.number().int().min(1000).max(300000), maxRetries: z.number().int().min(0).max(5),
    maxConcurrency: z.number().int().min(1).max(20), maxOutputTokens: z.number().int().min(256).max(65536),
    unreadableReviewThreshold: z.number().min(0.5).max(100).multipleOf(0.5).default(DEFAULT_UNREADABLE_REVIEW_THRESHOLD),
    // Legacy "stable" / "responses_agent" pipelines are deprecated; coerce all saved configs to "nextgen".
    gradingWorkflowVersion: z.enum(["stable", "nextgen"]).optional().default("nextgen").transform(() => "nextgen" as const),
    largeQuestionWorkflow: z.enum(["staged", "responses_agent"]).optional().default("staged"),
    stagedLayoutEngine: z.enum(["paddleocr", "model_native"]).optional().default("paddleocr"),
    teacherReasoningEffort: z.enum(TEACHER_REASONING_EFFORTS).default(DEFAULT_TEACHER_REASONING_EFFORT),
    reviewReasoningEffort: z.enum(TEACHER_REASONING_EFFORTS).default("low"),
    modelRoutes: modelRoutesSchema.optional(),
    customEndpoints: z.array(customEndpointSchema).max(20).optional(),
    paddleOcr: z.object({
      jobUrl: z.union([z.string().url(), z.literal("")]).optional(),
      model: z.string().trim().min(1).max(200).optional(),
      pollIntervalMs: z.number().int().min(0).max(60_000).optional(),
      timeoutMs: z.number().int().min(1_000).max(1_800_000).optional(),
      useDocOrientationClassify: z.boolean().optional(),
      useDocUnwarping: z.boolean().optional(),
      useChartRecognition: z.boolean().optional()
    }).optional(),
    responsesAgent: z.object({
      baseUrl: z.string().url(),
      apiKey: z.string().optional(),
      model: z.string().trim().min(1).max(200),
      reasoningEffort: z.enum(TEACHER_REASONING_EFFORTS).optional(),
      timeoutMs: z.number().int().min(1_000).max(300_000),
      maxOutputTokens: z.number().int().min(256).max(65_536),
      maxToolRounds: z.number().int().min(0).max(3),
      maxRegions: z.number().int().min(0).max(6),
      backendGuardrailsEnabled: z.boolean().optional().default(true),
      independentVerifierEnabled: z.boolean(),
      verifierBaseUrl: z.union([z.string().url(), z.literal("")]).optional(),
      verifierApiKey: z.string().optional(),
      verifierModel: z.string().trim().max(200).optional(),
      verifierReasoningEffort: z.enum(TEACHER_REASONING_EFFORTS).optional()
    }).optional(),
    // Kept in the request for compatibility with older clients. The server
    // always persists strict JSON Schema and ignores both capability flags.
    smallQuestionBlindReviewEnabled: z.boolean().optional().default(true),
    nextgenBlindPerceptionEnabled: z.boolean().optional().default(true),
    productMode: z.enum(PRODUCT_MODES).optional(),
    compliance: z.object({
      disableExternalWebGrading: z.boolean().optional(),
      disableThirdPartyDomInjection: z.boolean().optional(),
      disableAutoScoreSubmission: z.boolean().optional(),
      requireTeacherFinalSignoff: z.boolean().optional()
    }).optional(),
    supportsJsonSchema: z.boolean().optional().default(true),
    supportsJsonObject: z.boolean().optional().default(false),
    supportsBase64Images: z.boolean(), enabled: z.boolean()
  });
  const config = schema.parse(req.body);
  await assertSafeModelBaseUrl(config.baseUrl);
  if (config.reviewBaseUrl) await assertSafeModelBaseUrl(config.reviewBaseUrl);
  for (const endpoint of config.customEndpoints ?? []) {
    await assertSafeModelBaseUrl(endpoint.baseUrl);
  }
  if (config.paddleOcr?.jobUrl) await assertSafePublicHttpsUrl(config.paddleOcr.jobUrl);
  if (config.responsesAgent?.baseUrl) await assertSafeModelBaseUrl(config.responsesAgent.baseUrl);
  if (config.responsesAgent?.verifierBaseUrl) await assertSafeModelBaseUrl(config.responsesAgent.verifierBaseUrl);
  res.json(await saveModelConfig(config));
}));

app.post("/api/model-config/activate-endpoint", asyncRoute(async (req, res) => {
  const input = z.object({
    endpointId: z.string().trim().min(1).max(80)
  }).parse(req.body ?? {});
  res.json(await activateCustomEndpoint(input.endpointId));
}));

app.post("/api/model-config/test", asyncRoute(async (req, res) => {
  const input = z.object({
    mode: z.enum(["text", "vision", "review", "agent"]).optional(),
    customEndpointId: z.string().trim().min(1).max(100).optional(),
    model: z.string().trim().min(1).max(200).optional()
  }).parse(req.body ?? {});

  const customEndpointId = input.customEndpointId;
  const mode = input.mode ?? (customEndpointId ? "text" : undefined);
  if (!mode) {
    throw new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["mode"], message: "缺少模型连接测试模式 mode" }]);
  }

  const modeLabel = customEndpointId
    ? "扩展渠道"
    : mode === "vision" ? "多模态" : mode === "review" ? "审验" : mode === "agent" ? "Responses Agent" : "文本";
  const operationId = beginOperation("model", `开始测试${modeLabel}模型连接`, "connection_test", {
    mode,
    ...(customEndpointId ? { customEndpointId } : {})
  });
  try {
    if (customEndpointId) {
      const savedConfig = await readModelConfig();
      if (!savedConfig) throw new Error("请先保存模型配置后再测试扩展渠道连接");
      const endpoint = savedConfig.customEndpoints?.find((item) => item.id.trim() === customEndpointId);
      if (!endpoint || !endpoint.baseUrl.trim()) {
        throw new Error("找不到指定的扩展 API 渠道，请先保存模型设置后再测试");
      }
      await assertSafeModelBaseUrl(endpoint.baseUrl);
      const effectiveMode: "text" | "vision" = mode === "vision" ? "vision" : "text";
      const routedModel = Object.values(savedConfig.modelRoutes ?? {})
        .find((route) => route?.customEndpointId?.trim() === endpoint.id && route.model?.trim())
        ?.model?.trim();
      const targetModel = input.model || endpoint.defaultModel?.trim() || routedModel || (effectiveMode === "vision" ? savedConfig.visionModel : savedConfig.textModel);
      if (!targetModel?.trim()) {
        throw new Error(`请为扩展 API 渠道“${endpoint.name}”提供要测试的模型名称`);
      }
      const endpointConfig: ModelConfigInput = {
        ...savedConfig,
        name: endpoint.name,
        baseUrl: endpoint.baseUrl.trim().replace(/\/+$/, ""),
        apiKey: endpoint.apiKey?.trim() || undefined,
        visionModel: targetModel.trim(),
        textModel: targetModel.trim()
      };
      const result = await testModelConnection(endpointConfig, effectiveMode, operationId);
      completeOperation(operationId, "model", "connection_ready", `扩展渠道“${endpoint.name}”连接测试成功`, {
        endpointId: endpoint.id,
        endpointName: endpoint.name,
        model: result.model,
        durationMs: result.durationMs
      });
      res.json(result);
      return;
    }

    const baseConfig = await requireModelConfig();
    const effectiveConfig: ModelConfigInput = input.model
      ? {
          ...baseConfig,
          visionModel: mode === "vision" ? input.model : baseConfig.visionModel,
          textModel: mode === "text" ? input.model : baseConfig.textModel,
          reviewModel: mode === "review" ? input.model : baseConfig.reviewModel
        }
      : baseConfig;
    if (mode === "agent") {
      throw new Error("[DEPRECATED] Responses Agent 链路已正式废弃，禁止继续调用，请统一使用 NextGen 链路。");
    }
    const result = await testModelConnection(effectiveConfig, mode, operationId);
    completeOperation(operationId, "model", "connection_ready", `${modeLabel}模型连接测试成功`, { model: result.model, durationMs: result.durationMs });
    res.json(result);
  } catch (error) {
    failOperation(operationId, "model", "connection_failed", error, {
      mode,
      ...(customEndpointId ? { customEndpointId } : {})
    });
    throw error;
  } finally {
    releaseOperationModelCalls(operationId);
  }
}));

app.post("/api/documents/extract", upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) throw new DocumentExtractError("DOCUMENT_MISSING_FILE", "没有收到文档文件");
  const extracted = await extractDocumentContent(req.file);
  res.json({
    fileName: normalizeUploadedFileName(req.file.originalname),
    text: extracted.text,
    warnings: extracted.warnings,
    images: extracted.images
  });
}));

function parseOptionalBooleanFlag(value: unknown, defaultValue: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return defaultValue;
}

const paperBatchImportOverrideSchema = z.object({
  questionNumber: z.number().int().min(1).max(200),
  questionType: z.enum(["large", "small"]).optional(),
  expectedTotalScore: z.number().positive("满分必须大于 0").max(500, "满分不能超过 500").optional(),
  subject: optionalSubjectSelectionSchema,
  gradingParadigm: optionalParadigmSelectionSchema,
  paperStyle: optionalPaperStyleSchema,
  questionText: z.string().max(100_000).optional(),
  referenceText: z.string().max(100_000).optional()
});

const parseExamPaperHandler = asyncRoute(async (req, res) => {
  if (!req.file) throw new ExamPaperImportInputError("没有收到试卷文档文件");
  const input = z.object({
    questionNumbers: z.string().max(400).optional().default(""),
    subject: optionalSubjectSelectionSchema,
    resolveFloatingFigures: z.union([z.boolean(), z.string()]).optional()
  }).parse(req.body ?? {});
  const resolveFloatingFigures = parseOptionalBooleanFlag(input.resolveFloatingFigures, true);
  const config = resolveFloatingFigures ? await readModelConfig() : null;
  const parsed = await parseExamPaper(req.file, {
    questionNumbers: input.questionNumbers,
    subject: input.subject,
    resolveFloatingFigures,
    config
  });
  res.json(parsed);
});

app.post("/api/documents/parse-paper", upload.single("file"), parseExamPaperHandler);
app.post("/api/templates/parse-paper", upload.single("file"), parseExamPaperHandler);

app.post("/api/templates/import-paper", upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) throw new ExamPaperImportInputError("没有收到试卷文档文件");
  const input = z.object({
    questionNumbers: z.string().trim().min(1, "请填写需要导入的题号").max(400),
    subject: optionalSubjectSelectionSchema,
    gradeLevel: optionalGradeLevelSchema,
    gradingParadigm: optionalParadigmSelectionSchema,
    paperStyle: optionalPaperStyleSchema,
    overrides: z.string().optional(),
    resolveFloatingFigures: z.union([z.boolean(), z.string()]).optional()
  }).parse(req.body ?? {});
  const resolveFloatingFigures = parseOptionalBooleanFlag(input.resolveFloatingFigures, true);
  let overrides: Array<z.infer<typeof paperBatchImportOverrideSchema>> = [];
  if (input.overrides && input.overrides.trim()) {
    const rawOverrides = JSON.parse(input.overrides) as unknown;
    overrides = z.array(paperBatchImportOverrideSchema).max(200).parse(rawOverrides);
  }
  const result = await importExamPaperTemplates(await requireModelConfig(), req.file, {
    questionNumbers: input.questionNumbers,
    subject: input.subject,
    gradeLevel: input.gradeLevel,
    gradingParadigm: input.gradingParadigm,
    paperStyle: input.paperStyle,
    overrides,
    resolveFloatingFigures
  });
  res.json(result);
}));

app.post("/api/rubrics/structure", upload.fields([
  { name: "questionImages", maxCount: MAX_RUBRIC_MATERIAL_IMAGES },
  { name: "referenceImages", maxCount: MAX_RUBRIC_MATERIAL_IMAGES },
  { name: "figureImages", maxCount: 10 }
]), asyncRoute(async (req, res) => {
  const rawExpectedScore = typeof req.body.expectedTotalScore === "string" && req.body.expectedTotalScore.trim()
    ? Number(req.body.expectedTotalScore.trim())
    : undefined;
  const input = z.object({
    questionText: z.string().default(""),
    referenceText: z.string().default(""),
    questionType: z.enum(["large", "small"]).default("large"),
    subject: optionalSubjectSelectionSchema,
    gradeLevel: optionalGradeLevelSchema,
    gradingParadigm: optionalParadigmSelectionSchema,
    paperStyle: optionalPaperStyleSchema,
    questionNumberHint: z.string().trim().max(40).optional(),
    pageQuestionLabel: z.string().trim().max(120).optional()
  }).parse(req.body ?? {});
  const expectedTotalScore = rawExpectedScore !== undefined
    ? z.number().positive("总分提示必须大于 0").max(500, "总分提示不能超过 500").parse(rawExpectedScore)
    : undefined;
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  const questionImages = files.questionImages ?? [];
  const referenceImages = files.referenceImages ?? [];
  const figureImages = files.figureImages ?? [];
  const hasAnyMaterial = Boolean(
    input.questionText.trim()
    || input.referenceText.trim()
    || questionImages.length > 0
    || referenceImages.length > 0
    || figureImages.length > 0
  );
  if (!hasAnyMaterial) {
    throw new Error("请至少提供题目或参考答案的文字或截图");
  }
  for (const file of [...questionImages, ...referenceImages, ...figureImages]) {
    if (!file.mimetype.startsWith("image/")) throw new Error(`${file.originalname} 不是支持的图片文件`);
  }
  const resolvedMultiSubject = resolveMultiSubjectRequestOptions({
    subject: input.subject,
    gradeLevel: input.gradeLevel,
    gradingParadigm: input.gradingParadigm,
    paperStyle: input.paperStyle,
    questionType: input.questionType,
    questionText: input.questionText,
    referenceText: input.referenceText
  });
  const structured = await structureRubric(await requireModelConfig(), {
    questionText: input.questionText,
    referenceText: input.referenceText,
    questionType: input.questionType,
    questionNumberHint: input.questionNumberHint,
    pageQuestionLabel: input.pageQuestionLabel,
    ...(resolvedMultiSubject.subject ? { subject: resolvedMultiSubject.subject } : {}),
    ...(resolvedMultiSubject.gradeLevel ? { gradeLevel: resolvedMultiSubject.gradeLevel } : {}),
    ...(resolvedMultiSubject.gradingParadigm ? { gradingParadigm: resolvedMultiSubject.gradingParadigm } : {}),
    ...(resolvedMultiSubject.paperStyle ? { paperStyle: resolvedMultiSubject.paperStyle } : {}),
    expectedTotalScore,
    questionImages,
    referenceImages,
    figureImages
  });
  if (resolvedMultiSubject.warnings.length > 0) {
    structured.warnings = [...new Set([...structured.warnings, ...resolvedMultiSubject.warnings])];
  }
  res.json(structured);
}));

app.post("/api/rubrics/refine", asyncRoute(async (req, res) => {
  const input = z.object({
    rubric: rubricSchema,
    instruction: z.string().trim().min(1).max(4000),
    allowStructureAdjustment: z.boolean().optional().default(false),
    pageQuestionLabel: z.string().trim().max(120).optional()
  }).parse(req.body);
  res.json(await refineRubric(await requireModelConfig(), input.rubric, input.instruction, {
    allowStructureAdjustment: input.allowStructureAdjustment,
    pageQuestionLabel: input.pageQuestionLabel
  }));
}));

app.get("/api/templates", asyncRoute(async (req, res) => {
  const includeBuiltIn = req.query.includeBuiltIn === "1";
  const templates = await listTemplates();
  res.json(includeBuiltIn ? templates : templates.filter((template) => !template.builtIn));
}));

app.get("/api/templates/:id", asyncRoute(async (req, res) => {
  const rawInclude = typeof req.query.includeRecords === "string" ? req.query.includeRecords.trim().toLowerCase() : "";
  const includeRecords = rawInclude === "0" || rawInclude === "false" || rawInclude === "none"
    ? "none"
    : rawInclude === "summary"
      ? "summary"
      : "full";
  const template = await getTemplate(String(req.params.id), { includeRecords });
  if (!template) {
    res.status(404).json({ error: "找不到该历史模板" });
    return;
  }
  res.json(template);
}));

app.delete("/api/templates", asyncRoute(async (req, res) => {
  const input = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }).parse(req.body);
  const deleted = await deleteTemplates(input.ids);
  evictTemplateMaterialsCache(input.ids);
  res.json(deleted);
}));

app.delete("/api/history-records", asyncRoute(async (req, res) => {
  const input = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
  res.json(await deleteGradingRecords(input.ids));
}));

// 聚合历史记录列表：按批改时间倒序返回扁平行，支持按模板筛选、分页、rubric 去重与轻量单条详情。
app.get("/api/history-revision", asyncRoute(async (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ revision: await getHistoryRevision() });
}));

app.get("/api/history-overview", asyncRoute(async (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(await getHistoryOverview());
}));

app.get("/api/history-records", asyncRoute(async (req, res) => {
  const rawRecordId = req.query.recordId;
  const recordId = typeof rawRecordId === "string" && rawRecordId.trim() ? rawRecordId.trim() : undefined;
  if (recordId) {
    const lightDetail = req.query.light === "1" || req.query.light === "true" || req.query.detail === "light";
    const snapshot = await getHistoryRecordsSnapshot(1, false, recordId, { lightDetail });
    if (!snapshot.records.length) {
      res.status(404).json({ error: "找不到该批改记录" });
      return;
    }
    res.json({ records: snapshot.records, revision: snapshot.revision });
    return;
  }
  const rawLimit = req.query.limit;
  let limit = 0;
  if (typeof rawLimit === "string" && rawLimit.trim() && rawLimit !== "0" && rawLimit !== "all") {
    const parsed = Number(rawLimit);
    if (Number.isFinite(parsed) && parsed > 0) {
      limit = Math.min(10000, Math.floor(parsed));
    }
  }
  const rawOffset = req.query.offset;
  let offset = 0;
  if (typeof rawOffset === "string" && rawOffset.trim()) {
    const parsedOffset = Number(rawOffset);
    if (Number.isFinite(parsedOffset) && parsedOffset > 0) {
      offset = Math.floor(parsedOffset);
    }
  }
  const rawTemplateId = req.query.templateId;
  const templateId = typeof rawTemplateId === "string" && rawTemplateId.trim() && rawTemplateId !== "all"
    ? rawTemplateId.trim()
    : undefined;
  const summaryOnly = req.query.summary !== "0" && req.query.summary !== "false";
  const dedupeRubrics = req.query.dedupeRubrics === "1" || req.query.dedupeRubrics === "true";

  if (summaryOnly) {
    const payload = await getSerializedHttpHistoryRecordsSummary({
      limit,
      offset,
      templateId,
      dedupeRubrics
    });
    res.type("application/json").send(payload);
    return;
  }

  const snapshot = await getHistoryRecordsSnapshot(limit, false, undefined, { offset, templateId });
  res.json({
    records: snapshot.records,
    revision: snapshot.revision,
    total: snapshot.records.length,
    totalAvailable: snapshot.totalAvailable
  });
}));

app.get("/api/history-records/:id/model-calls", asyncRoute(async (req, res) => {
  const rawJson = await getGradingRecordModelCallsRawJson(String(req.params.id));
  if (rawJson === null) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.type("application/json").send(rawJson);
}));

app.get("/api/history-records/:id/audit-detail", asyncRoute(async (req, res) => {
  const detail = await getGradingRecordAuditDetail(String(req.params.id));
  if (!detail) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.json(detail);
}));

app.get("/api/history-records/:id/artifacts", asyncRoute(async (req, res) => {
  const artifacts = await getGradingRecordArtifacts(String(req.params.id));
  if (!artifacts) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.json(artifacts);
}));

const siteSubmissionSchema = z.object({
  status: z.enum(["not_submitted", "submitted_verified", "submit_uncertain"]),
  adapterId: z.string().trim().min(1).max(80).optional(),
  submittedScore: z.number().finite().min(0).max(500).optional(),
  submittedMaxScore: z.number().finite().min(0).max(500).optional(),
  markedExcellent: z.boolean().optional(),
  submittedAt: z.string().trim().max(64).optional(),
  pageKey: z.string().trim().max(200).optional(),
  imageHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  verificationSummary: z.string().trim().max(500).optional()
});

app.post("/api/history-records/:id/site-submission", asyncRoute(async (req, res) => {
  guardServerSiteSubmission(await readEffectiveProductMode());
  const submission = siteSubmissionSchema.parse(req.body);
  const updated = await updateHistoryRecordSiteSubmission({
    recordId: String(req.params.id),
    submission
  });
  if (!updated) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.json({ ...updated, revision: await getHistoryRevision() });
}));

const humanReviewSchema = z.object({
  status: z.enum(["unreviewed", "confirmed_ai", "suggested_change", "manual_site_edit_confirmed"]),
  suggestedScore: z.number().finite().min(0).max(500).optional(),
  flaggedSubquestionIds: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  reviewNote: z.string().max(2000).optional(),
  confirmManualSiteEdit: z.boolean().optional()
});

app.patch("/api/history-records/:id/review", asyncRoute(async (req, res) => {
  const review = humanReviewSchema.parse(req.body);
  const updated = await updateHistoryRecordHumanReview({
    recordId: String(req.params.id),
    review
  });
  if (!updated) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.json({ ...updated, revision: await getHistoryRevision() });
}));

app.get("/api/analytics/overview", asyncRoute(async (_req, res) => {
  res.json(await listAnalyticsOverview());
}));

app.get("/api/templates/:id/analytics", asyncRoute(async (req, res) => {
  const templateId = z.string().min(1).max(120).parse(req.params.id);
  const briefingVersion = z.string().max(50).optional().parse(req.query.briefingVersion);
  const rawBatchIds = z.string().max(600).optional().parse(req.query.batchIds ?? req.query.batchId);
  const batchIds = rawBatchIds
    ? rawBatchIds.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;
  const payload = await getTemplateAnalyticsPayload(templateId, {
    briefingVersion,
    batchIds
  });
  if (!payload) {
    res.status(404).json({ error: "找不到对应的评分标准或学情批次" });
    return;
  }
  res.json(payload);
}));

app.patch("/api/templates/:id/analytics/batches", asyncRoute(async (req, res) => {
  const templateId = z.string().min(1).max(120).parse(req.params.id);
  const body = z.object({
    batchId: z.string().trim().min(1).max(120),
    customName: z.string().max(60),
    selectedBatchIds: z.array(z.string().trim().min(1).max(120)).max(20).optional()
  }).parse(req.body);
  await saveBatchCustomName(templateId, body.batchId, body.customName);
  const payload = await getTemplateAnalyticsPayload(templateId, {
    batchIds: body.selectedBatchIds
  });
  if (!payload) {
    res.status(404).json({ error: "找不到对应的评分标准或学情批次" });
    return;
  }
  res.json(payload);
}));

app.post("/api/templates/:id/analytics/generate-l2", asyncRoute(async (req, res) => {
  const templateId = z.string().min(1).max(120).parse(req.params.id);
  const operationId = beginOperation("grading", "正在生成批次学情讲评教案", "cohort_learning_analytics", { templateId });
  try {
    const payload = await generateCohortAnalyticsL2({
      config: await requireModelConfig(),
      templateId,
      operationId
    });
    completeOperation(
      operationId,
      "grading",
      "cohort_learning_analytics_ready",
      `已完成批次学情教案与变式题生成（基于 ${payload.l1.sampleCount} 份有效答卷）`,
      {
        templateId,
        sampleCount: payload.l1.sampleCount,
        model: payload.l2?.modelName,
        durationMs: payload.l2?.durationMs
      }
    );
    res.json(payload);
  } catch (error) {
    failOperation(operationId, "grading", "cohort_learning_analytics_failed", error);
    throw error;
  } finally {
    releaseOperationModelCalls(operationId);
  }
}));

registerReportRoutes(app);

app.get("/api/pipeline/fixture", asyncRoute(async (_req, res) => {
  const summary = await ensurePipelineFixtureTemplate();
  const template = await getTemplate(summary.id);
  if (!template) throw new Error("内置流水线评分模板初始化失败");
  res.json({
    templateId: template.id,
    title: template.title,
    ready: true,
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: template.rubric
  });
}));

app.post("/api/pipeline/tasks", upload.array("images", 30), asyncRoute(async (req, res) => {
  const input = z.object({
    templateId: z.string().uuid(),
    studentIds: z.string().optional()
  }).parse(req.body);
  const template = await getTemplate(input.templateId);
  if (!template || template.builtIn) {
    res.status(404).json({ error: "找不到可用于真实任务的评分标准" });
    return;
  }
  const files = (req.files ?? []) as Express.Multer.File[];
  if (!files.length) throw new Error("请至少选择一张学生作答图片");
  for (const file of files) {
    if (!file.mimetype.startsWith("image/")) throw new Error(`${file.originalname} 不是支持的图片文件`);
  }
  let studentIds: string[] = [];
  if (input.studentIds) {
    const parsed = JSON.parse(input.studentIds) as unknown;
    studentIds = z.array(z.string().trim().max(100)).max(30).parse(parsed);
  }
  const task = await createLocalPipelineTask({
    templateId: template.id,
    templateTitle: template.title,
    totalScore: template.totalScore,
    files,
    studentIds
  });
  res.status(201).json(task);
}));

app.get("/api/pipeline/tasks/:id", asyncRoute(async (req, res) => {
  const task = await getLocalPipelineTask(String(req.params.id));
  if (!task) {
    res.status(404).json({ error: "找不到该本地答卷任务" });
    return;
  }
  res.json(task);
}));

function sendAllowedAssetFile(res: express.Response, filePath: string, notFoundMessage: string): void {
  const root = path.dirname(filePath);
  const relativeFileName = path.basename(filePath);
  // Pass root + allow-listed relative filename so parent directories like `.data` never trigger 403 dotfile blocks.
  res.sendFile(relativeFileName, { root, dotfiles: "deny" }, (error) => {
    if (!error || res.headersSent) return;
    const errno = error as NodeJS.ErrnoException & { statusCode?: number; status?: number };
    if (errno.code === "ENOENT" || errno.statusCode === 404 || errno.status === 404) {
      res.status(404).json({ error: notFoundMessage });
      return;
    }
    res.status(500).json({ error: "读取本地资源文件失败" });
  });
}

app.get("/api/pipeline-task-assets/:taskId/:fileName", (req, res) => {
  const filePath = resolveLocalPipelineTaskAssetPath(String(req.params.taskId), String(req.params.fileName));
  if (!filePath) {
    res.status(404).json({ error: "任务图片路径无效" });
    return;
  }
  sendAllowedAssetFile(res, filePath, "找不到该任务图片文件");
});

app.use("/api/batch-slicing", createBatchSlicingRouter());

app.get("/api/history-assets/:templateId/:fileName", (req, res) => {
  const filePath = resolveAssetPath(String(req.params.templateId), String(req.params.fileName));
  if (!filePath) {
    res.status(404).json({ error: "资源路径无效" });
    return;
  }
  sendAllowedAssetFile(res, filePath, "找不到该历史资源文件");
});

app.get("/api/grading-artifacts/:resultId/:fileName", (req, res) => {
  const filePath = resolveGradingArtifactPath(String(req.params.resultId), String(req.params.fileName));
  if (!filePath) {
    res.status(404).json({ error: "批改产物路径无效" });
    return;
  }
  sendAllowedAssetFile(res, filePath, "找不到该批改产物文件");
});

app.post("/api/templates", upload.fields([
  { name: "figureImages", maxCount: 10 },
  { name: "questionImages", maxCount: 10 },
  { name: "referenceImages", maxCount: 10 }
]), asyncRoute(async (req, res) => {
  const operationId = beginOperation("storage", "正在保存评分标准", "save_template");
  try {
    const input = z.object({
      questionText: z.string(),
      referenceText: z.string(),
      rubric: z.string().min(2)
    }).parse(req.body);
    const parsedRubric: Rubric = rubricSchema.parse(JSON.parse(input.rubric));
    const resolvedText = resolveTemplateGradingText({
      questionText: input.questionText,
      referenceText: input.referenceText,
      rubric: parsedRubric
    });
    const normalizedTitle = normalizeUserEditedRubricTitle(parsedRubric.title, {
      recognizedQuestionText: parsedRubric.recognizedQuestionText,
      questionText: resolvedText.questionText,
      referenceText: resolvedText.referenceText,
      subquestionHints: parsedRubric.subquestions.flatMap((sq) => [sq.id, sq.title]),
      questionType: parsedRubric.questionType,
      totalScore: parsedRubric.totalScore,
      subquestions: parsedRubric.subquestions
    });
    const rubric: Rubric = {
      ...parsedRubric,
      title: normalizedTitle || parsedRubric.title,
      ...(resolvedText.questionText ? { recognizedQuestionText: resolvedText.questionText } : {}),
      ...(resolvedText.referenceText ? { recognizedReferenceText: resolvedText.referenceText } : {})
    };
    assertRubricIntegrity(rubric);
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    // 统一存储策略：仅保存纯题图（figureImages），不再保存或传输题目与参考答案完整截图。
    const figureImages = files.figureImages?.length ? files.figureImages : (files.questionImages ?? []);
    for (const file of figureImages) {
      if (!file.mimetype.startsWith("image/")) throw new Error(`${file.originalname} 不是支持的图片文件`);
    }
    const summary = await saveTemplate({
      questionText: resolvedText.questionText,
      referenceText: resolvedText.referenceText,
      rubric: { ...rubric, status: "saved" },
      questionImages: figureImages,
      referenceImages: [],
      imageStorageKind: "figures_only",
      operationId
    });
    completeOperation(operationId, "storage", "template_ready", "评分标准已保存，可随时继续修改", { templateId: summary.id });
    res.status(201).json(summary);
  } catch (error) {
    failOperation(operationId, "storage", "template_save_failed", error);
    throw error;
  }
}));

app.put("/api/templates/:id/materials", upload.fields([
  { name: "figureImages", maxCount: 10 }
]), asyncRoute(async (req, res) => {
  const operationId = beginOperation("storage", "正在更新题目文本与题图", "update_template_materials");
  try {
    const templateId = z.string().uuid().parse(req.params.id);
    const input = z.object({
      questionText: z.string().default(""),
      referenceText: z.string().default(""),
      keepFigureIds: z.string().default("[]")
    }).parse(req.body ?? {});
    const keepFigureIds = z.array(z.string().min(1)).parse(JSON.parse(input.keepFigureIds));
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const newFigureImages = files.figureImages ?? [];
    for (const file of newFigureImages) {
      if (!file.mimetype.startsWith("image/")) throw new Error(`${file.originalname} 不是支持的图片文件`);
    }
    const detail = await updateTemplateMaterials({
      templateId,
      questionText: input.questionText,
      referenceText: input.referenceText,
      keepFigureIds,
      newFigureImages,
      operationId
    });
    evictTemplateMaterialsCache([templateId]);
    completeOperation(operationId, "storage", "template_materials_ready", "题目文本与纯题图已更新", {
      templateId,
      figureCount: detail.questionImages.length
    });
    res.json(detail);
  } catch (error) {
    failOperation(operationId, "storage", "template_materials_failed", error);
    throw error;
  }
}));

app.post("/api/templates/:id/calibrate-rubric", asyncRoute(async (req, res) => {
  const templateId = z.string().min(1).max(120).parse(req.params.id);
  const template = await getTemplate(templateId);
  if (!template) {
    res.status(404).json({ error: "找不到该历史模板" });
    return;
  }
  if (template.builtIn) {
    res.status(400).json({ error: "内置测试评分标准不支持试评定标校准" });
    return;
  }
  if (!template.records.length) {
    res.status(400).json({ error: EMPTY_SAMPLE_CALIBRATION_ERROR_MESSAGE });
    return;
  }
  const proposal = await calibrateRubricFromSamples(await requireModelConfig(), {
    rubric: template.rubric,
    records: template.records,
    questionText: template.questionText,
    referenceText: template.referenceText
  });
  res.json(proposal);
}));

app.put("/api/templates/:id/rubric", asyncRoute(async (req, res) => {
  const operationId = beginOperation("storage", "正在保存评分标准修改", "update_template");
  try {
    const templateId = z.string().uuid().parse(req.params.id);
    const parsedRubric = rubricSchema.parse(req.body.rubric);
    const normalizedTitle = normalizeUserEditedRubricTitle(parsedRubric.title, {
      recognizedQuestionText: parsedRubric.recognizedQuestionText,
      subquestionHints: parsedRubric.subquestions.flatMap((sq) => [sq.id, sq.title]),
      questionType: parsedRubric.questionType,
      totalScore: parsedRubric.totalScore,
      subquestions: parsedRubric.subquestions
    });
    const rubric: Rubric = { ...parsedRubric, title: normalizedTitle || parsedRubric.title };
    assertRubricIntegrity(rubric);
    const summary = await updateTemplateRubric({ templateId, rubric, operationId });
    const detail = await getTemplate(summary.id);
    completeOperation(operationId, "storage", "template_updated", "评分标准新版本已保存", {
      templateId: summary.id,
      version: detail?.rubric.version
    });
    res.json(detail);
  } catch (error) {
    failOperation(operationId, "storage", "template_update_failed", error);
    throw error;
  }
}));

app.post("/api/grading/grade", upload.fields([
  { name: "image", maxCount: 1 },
  { name: "figureImages", maxCount: 10 },
  { name: "questionImages", maxCount: 10 },
  { name: "referenceImages", maxCount: 10 }
]), asyncRoute(async (req, res) => {
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  const answerImage = files.image?.[0];
  if (!answerImage) throw new Error("没有收到学生作答图片");
  if (!answerImage.mimetype.startsWith("image/")) throw new Error("首版仅支持 JPG、PNG、WEBP 等图片格式");
  const figureFiles = files.figureImages?.length ? files.figureImages : (files.questionImages ?? []);
  for (const file of figureFiles) {
    if (!file.mimetype.startsWith("image/")) throw new Error(`${file.originalname} 不是支持的图片文件`);
  }
  const toModelImage = (file: Express.Multer.File, label: string) => ({
    mimeType: file.mimetype,
    base64: file.buffer.toString("base64"),
    label
  });
  const rubric: Rubric = rubricSchema.parse(JSON.parse(String(req.body.rubric)));
  if (rubric.status === "draft") throw new Error("请先保存当前评分标准版本，再开始批改");
  assertRubricIntegrity(rubric);
  const resolvedText = resolveTemplateGradingText({
    questionText: String(req.body.questionText || ""),
    referenceText: String(req.body.referenceText || ""),
    rubric
  });
  const studentId = String(req.body.studentId || answerImage.originalname);
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(), studentId, fileName: normalizeUploadedFileName(answerImage.originalname),
    mimeType: answerImage.mimetype, imageBuffer: answerImage.buffer, rubric,
    questionText: resolvedText.questionText,
    referenceText: resolvedText.referenceText,
    questionImages: figureFiles.map((file, index) => toModelImage(file, `[题图 ${index + 1}：${normalizeUploadedFileName(file.originalname)}]`)),
    referenceImages: []
  });
  const templateId = String(req.body.templateId || "");
  try {
    if (templateId) {
      await saveGradingRecord({ templateId, answerImage, result: grading.result, rubricSnapshot: rubric, operationId: grading.operationId, artifactSource: grading.artifactSource });
    }
  } finally {
    // 无模板的临时批改或保存失败时，释放该操作的模型调用记录，避免内存泄漏（幂等）。
    releaseOperationModelCalls(grading.operationId);
  }
  res.json(grading.result);
}));

app.post("/api/templates/:templateId/grade", upload.single("image"), asyncRoute(async (req, res) => {
  const templateId = z.string().min(1).parse(req.params.templateId);
  const studentId = z.string().trim().min(1).max(100).optional().parse(req.body.studentId);
  const answerImage = req.file;
  if (!answerImage || !answerImage.mimetype.startsWith("image/")) {
    throw new Error("请选择 JPG、PNG 或 WEBP 格式的学生答卷图片");
  }
  const context = await getCachedTemplateGradingMaterials(templateId);
  if (!context) throw new Error("找不到用于评分的评分标准");
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(),
    studentId: studentId || `手动上传 ${normalizeUploadedFileName(answerImage.originalname)}`,
    fileName: normalizeUploadedFileName(answerImage.originalname),
    mimeType: answerImage.mimetype,
    imageBuffer: answerImage.buffer,
    rubric: context.rubric,
    questionText: context.questionText,
    referenceText: context.referenceText,
    questionImages: context.questionImages,
    referenceImages: context.referenceImages
  });
  try {
    await saveGradingRecord({ templateId, answerImage, result: grading.result, rubricSnapshot: context.rubric, operationId: grading.operationId, artifactSource: grading.artifactSource });
  } finally {
    releaseOperationModelCalls(grading.operationId);
  }
  res.json(grading.result);
}));

const pipelineSourceContextSchema = z.object({
  sourceType: z.enum(["web_adapter", "local_images", "pdf_bundle", "proprietary_exam"]),
  adapterId: z.string().trim().min(1).max(80),
  adapterName: z.string().trim().max(120).optional(),
  supportTier: z.enum(["official", "experimental_unverified", "test_only", "planned"]).optional(),
  isSimulated: z.boolean().optional(),
  pageKey: z.string().trim().max(200).optional(),
  questionLabel: z.string().trim().max(240).optional(),
  markingProgressCompleted: z.number().int().min(0).max(100000).optional(),
  markingProgressTotal: z.number().int().min(0).max(100000).optional(),
  targetUrl: z.string().trim().max(2000).optional()
});

app.post("/api/pipeline/grade", upload.single("image"), asyncRoute(async (req, res) => {
  const templateId = z.string().min(1).parse(req.body.templateId);
  const pageKey = z.string().min(1).max(200).parse(req.body.pageKey);
  const imageHash = z.string().regex(/^[a-f0-9]{64}$/i).parse(req.body.imageHash);
  const sourcePageKey = z.string().max(200).optional().parse(req.body.sourcePageKey);
  const studentId = z.string().trim().min(1).max(100).optional().parse(req.body.studentId);
  const sourceFileName = z.string().trim().min(1).max(255).optional().parse(req.body.fileName);
  const sourceContextRaw = typeof req.body.sourceContext === "string" && req.body.sourceContext.trim()
    ? JSON.parse(req.body.sourceContext)
    : undefined;
  const sourceContext = sourceContextRaw ? pipelineSourceContextSchema.parse(sourceContextRaw) : undefined;
  guardServerPipelineGrade(await readEffectiveProductMode(), sourceContext);
  const answerImage = req.file;
  if (!answerImage || !answerImage.mimetype.startsWith("image/")) throw new Error("没有收到有效的网页答卷图片");
  const actualImageHash = createHash("sha256").update(answerImage.buffer).digest("hex");
  if (actualImageHash.toLowerCase() !== imageHash.toLowerCase()) {
    throw new Error("网页答卷图片哈希校验失败");
  }
  const context = await getCachedTemplateGradingMaterials(templateId);
  if (!context) throw new Error("找不到流水线使用的评分标准");
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(),
    studentId: studentId || `网页答卷 ${sourcePageKey || pageKey}`,
    fileName: normalizeUploadedFileName(sourceFileName || answerImage.originalname || `${pageKey}.jpg`),
    mimeType: answerImage.mimetype,
    imageBuffer: answerImage.buffer,
    rubric: context.rubric,
    questionText: context.questionText,
    referenceText: context.referenceText,
    questionImages: context.questionImages,
    referenceImages: context.referenceImages
  });
  try {
    await saveGradingRecord({
      templateId,
      answerImage,
      result: grading.result,
      rubricSnapshot: context.rubric,
      operationId: grading.operationId,
      artifactSource: grading.artifactSource,
      sourceContext
    });
  } finally {
    releaseOperationModelCalls(grading.operationId);
  }
  res.json({
    jobId: grading.result.id,
    pageKey,
    imageHash,
    sourcePageKey,
    score: grading.result.score,
    maxScore: grading.result.maxScore,
    status: grading.result.status,
    scoreResolved: grading.result.scoreResolved,
    requiresReview: grading.result.status === "needs_review",
    result: grading.result
  });
}));

app.post("/api/templates/:templateId/regrade", asyncRoute(async (req, res) => {
  const input = z.object({
    resultId: z.string().min(1),
    reason: z.string().trim().min(1).max(300).optional()
  }).parse(req.body);
  const templateId = String(req.params.templateId);
  const context = await getRegradeContext(templateId, input.resultId);
  if (!context) {
    res.status(404).json({ error: "找不到要重判的历史批改记录" });
    return;
  }
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(),
    studentId: context.studentId,
    fileName: context.fileName,
    mimeType: context.mimeType,
    imageBuffer: context.imageBuffer,
    rubric: context.rubric,
    questionText: context.questionText,
    referenceText: context.referenceText,
    questionImages: context.questionImages.map((file, index) => ({
      mimeType: file.mimeType,
      base64: file.buffer.toString("base64"),
      label: `[题图 ${index + 1}：${file.fileName}]`
    })),
    referenceImages: [],
    previousResultId: context.previousResultId,
    regradedAt: new Date().toISOString(),
    regradeReason: input.reason ?? "采用教师模型最终答案权威判定重新批改"
  });
  try {
    await saveRegradedRecord({
      templateId,
      sourceResultId: context.previousResultId,
      result: grading.result,
      operationId: grading.operationId,
      artifactSource: grading.artifactSource
    });
  } finally {
    releaseOperationModelCalls(grading.operationId);
  }
  res.json(grading.result);
}));

/**
 * 用本条历史记录已保存的 OCR 审计结果重放大题链路。它仍然调用教师模型、
 * 保存新的重批记录并进入当前 API 进程的运行日志，只跳过本次的 PaddleOCR 网络请求。
 */
app.post("/api/templates/:templateId/replay-cached-ocr", asyncRoute(async (req, res) => {
  const input = z.object({
    resultId: z.string().min(1),
    reason: z.string().trim().min(1).max(300).optional()
  }).parse(req.body);
  const templateId = String(req.params.templateId);
  const context = await getRegradeContext(templateId, input.resultId);
  if (!context) {
    res.status(404).json({ error: "找不到要重放的历史批改记录" });
    return;
  }
  if ((context.rubric.questionType ?? "large") !== "large") {
    res.status(400).json({ error: "缓存 OCR 回放仅适用于大题批改记录" });
    return;
  }
  if (!context.ocrAudit?.rawJsonl?.trim()) {
    res.status(400).json({ error: "本条历史记录没有保存同卷 OCR 审计，不能安全复用 OCR；请使用完整重新批改" });
    return;
  }
  const ocrAudit = await loadCachedPaddleOcrAudit(context.ocrAudit);
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(),
    studentId: context.studentId,
    fileName: context.fileName,
    mimeType: context.mimeType,
    imageBuffer: context.imageBuffer,
    ocrAudit,
    rubric: context.rubric,
    questionText: context.questionText,
    referenceText: context.referenceText,
    questionImages: context.questionImages.map((file, index) => ({
      mimeType: file.mimeType,
      base64: file.buffer.toString("base64"),
      label: `[题图 ${index + 1}：${file.fileName}]`
    })),
    referenceImages: [],
    previousResultId: context.previousResultId,
    regradedAt: new Date().toISOString(),
    regradeReason: input.reason ?? "使用已保存 PaddleOCR 审计结果进行大题完整链路回放"
  });
  try {
    await saveRegradedRecord({
      templateId,
      sourceResultId: context.previousResultId,
      result: grading.result,
      operationId: grading.operationId,
      artifactSource: grading.artifactSource
    });
  } finally {
    releaseOperationModelCalls(grading.operationId);
  }
  res.json(grading.result);
}));

app.get("/api/demo", (_req, res) => {
  res.json({ questionText: demoQuestion, referenceText: demoReference, rubric: demoRubric, results: createDemoResults() });
});

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const distDirectory = process.env.APP_DIST_DIR
  ? path.resolve(process.env.APP_DIST_DIR)
  : path.resolve(currentDirectory, "../dist");
app.use(express.static(distDirectory));
app.get("/{*path}", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(distDirectory, "index.html"), (error) => error && next(error));
});

function formatZodIssueMessage(error: z.ZodError): string {
  const issues = error.issues ?? [];
  if (!issues.length) return "提交的参数格式不正确，请检查输入项。";
  const messages = issues.slice(0, 3).map((issue) => {
    const pathStr = issue.path.map(String).join(".");
    if (/^customEndpoints\.\d+\.baseUrl$/.test(pathStr)) {
      const idx = Number(issue.path[1] ?? 0) + 1;
      return `第 ${idx} 个候选凭据的接口 Base URL 格式无效（须以 https://、http:// 或 agy-cli://local 开头）`;
    }
    if (/^customEndpoints\.\d+\.name$/.test(pathStr)) {
      const idx = Number(issue.path[1] ?? 0) + 1;
      return `请填写第 ${idx} 个候选凭据的名称`;
    }
    if (pathStr === "baseUrl") {
      return "主凭据接口 Base URL 格式无效（须以 https://、http:// 或 agy-cli://local 开头）";
    }
    if (pathStr === "visionModel" || pathStr === "textModel") {
      return "请填写主凭据的默认模型名称";
    }
    if (pathStr === "name") {
      return "请填写主凭据名称";
    }
    return issue.message || `字段 ${pathStr || "参数"} 格式不正确`;
  });
  return [...new Set(messages)].join("；");
}

function formatMulterErrorMessage(error: multer.MulterError): { status: number; message: string } {
  if (error.code === "LIMIT_FILE_SIZE") {
    const maxMb = Math.max(1, Math.round(MAX_IMAGE_BYTES / (1024 * 1024)));
    return { status: 413, message: `上传文件大小超过上限（单文件最大 ${maxMb}MB）` };
  }
  if (error.code === "LIMIT_FILE_COUNT") {
    return { status: 400, message: "一次上传的文件数量超过上限，请分批上传" };
  }
  if (error.code === "LIMIT_UNEXPECTED_FILE") {
    return { status: 400, message: "上传表单包含未预期的文件字段，请检查后重试" };
  }
  return { status: 400, message: `文件上传请求无效（${error.code}）` };
}

function isJsonBodySyntaxError(error: unknown): error is SyntaxError {
  return error instanceof SyntaxError;
}

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    return next(error);
  }
  let status: number;
  let rawMessage: string;
  let errorCode: string | undefined;
  if (error instanceof multer.MulterError) {
    const mapped = formatMulterErrorMessage(error);
    status = mapped.status;
    rawMessage = mapped.message;
  } else if (isJsonBodySyntaxError(error)) {
    status = 400;
    rawMessage = "请求体 JSON 格式不正确，请检查提交的数据内容";
  } else if (error instanceof z.ZodError) {
    status = 400;
    rawMessage = formatZodIssueMessage(error);
  } else if (error instanceof RubricCalibrationPreconditionError) {
    status = 400;
    rawMessage = error.message;
  } else if (error instanceof DocumentExtractError) {
    status = error.statusCode;
    rawMessage = error.message;
    errorCode = error.code;
  } else if (error instanceof ExamPaperImportInputError) {
    status = 400;
    rawMessage = error.message;
    errorCode = error.code;
  } else if (isCommercialComplianceError(error)) {
    status = 403;
    rawMessage = error.message;
    errorCode = COMMERCIAL_MODE_BLOCKED_CODE;
  } else if (error instanceof ProductModeEnvLockedError) {
    status = 409;
    rawMessage = error.message;
    errorCode = error.code;
  } else if (isOperationCancelled(error)) {
    status = 409;
    rawMessage = error instanceof Error ? error.message : "任务已被用户强制停止";
  } else {
    status = 500;
    rawMessage = error instanceof Error ? error.message : "未知错误";
  }
  const message = redactSecrets(rawMessage);
  console.error(`[api] ${message}`);
  res.status(status).json(errorCode ? { error: message, code: errorCode } : { error: message });
});

async function startServer() {
  await new Promise<void>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const address = server.address();
      const listeningPort = address && typeof address !== "string" ? address.port : port;
      console.log(`Physics grading API listening on http://${host}:${listeningPort}`);
      process.send?.({ type: "hengzhun-api-listening", port: listeningPort });
      resolve();
    });
    server.once("error", reject);
  });
  if (!process.env.VITEST && process.env.NODE_ENV !== "test" && process.env.HENGZHUN_DISABLE_AGY_WARMUP !== "1") {
    void warmupAgyAcpDaemon();
  }
}

function handleGracefulShutdown(): void {
  void Promise.race([
    shutdownAgyAcpDaemonGracefully({ timeoutMs: 1_500 })
      .then(() => flushHistoryShardBackups())
      .then(() => closeHistoryStore({ flushBackup: false }))
      .catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 2_000))
  ]).finally(() => {
    shutdownAgyAcpDaemon({ syncTreeKill: true });
    process.send?.({ type: "hengzhun-shutdown-complete" });
    process.exit(0);
  });
}

process.on("message", (message: unknown) => {
  if (message && typeof message === "object" && (message as { type?: string }).type === "hengzhun-graceful-shutdown") {
    handleGracefulShutdown();
  }
});

process.once("exit", () => shutdownAgyAcpDaemon({ syncTreeKill: true }));
process.once("SIGINT", handleGracefulShutdown);
process.once("SIGTERM", handleGracefulShutdown);

void startServer().catch((error) => {
  console.error("[api] failed to initialize local data", error);
  process.exitCode = 1;
});
