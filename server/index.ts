import express from "express";
import multer from "multer";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DEFAULT_TEACHER_REASONING_EFFORT, DEFAULT_UNREADABLE_REVIEW_THRESHOLD, MAX_MODEL_SYSTEM_PROMPT_LENGTH, MODEL_ROUTE_KEYS } from "../shared/types.js";
import type { Rubric } from "../shared/types.js";
import { readModelConfig, requireModelConfig, saveModelConfig, toPublicConfig } from "./configStore.js";
import { createDemoResults, demoQuestion, demoReference, demoRubric } from "./demoData.js";
import { extractDocumentText } from "./documentExtractor.js";
import { testModelConnection } from "./modelClient.js";
import { testResponsesAgentConnection } from "./responsesAgentClient.js";
import { assertSafeModelBaseUrl, assertSafePublicHttpsUrl } from "./outboundUrlPolicy.js";
import {
  createLocalPipelineTask,
  getLocalPipelineTask,
  resolveLocalPipelineTaskAssetPath
} from "./localPipelineTaskStore.js";
import { assertRubricIntegrity, rubricSchema } from "./schemas.js";
import { gradeStudentAnswer, refineRubric, structureRubric } from "./workflows.js";
import { loadCachedPaddleOcrAudit } from "./largeQuestionReplay.js";
import { resolveGradingArtifactPath } from "./gradingArtifactStore.js";
import {
  deleteGradingRecords,
  deleteTemplates,
  getGradingRecordArtifacts,
  getRegradeContext,
  getTemplate,
  getGradingRecordModelCalls,
  getTemplateGradingContext,
  ensurePipelineFixtureTemplate,
  getHistoryRecordsSnapshot,
  getHistoryRevision,
  listTemplates,
  normalizeUploadedFileName,
  resolveAssetPath,
  saveGradingRecord,
  saveRegradedRecord,
  saveTemplate,
  updateHistoryRecordHumanReview,
  updateHistoryRecordSiteSubmission,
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
  releaseOperationModelCalls
} from "./systemLog.js";

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 30 }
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

function asyncRoute(handler: (req: express.Request, res: express.Response) => Promise<void>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req, res).catch(next);
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, version: APP_VERSION, time: new Date().toISOString() });
});

app.get("/api/logs", (req, res) => {
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit ?? 300) || 300));
  res.json(getLogSnapshot(limit));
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
    model: z.string().trim().max(200),
    reasoningEffort: z.enum(["disabled", "low", "medium", "high", "xhigh", "max", "ultra"]).optional(),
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
  const schema = z.object({
    name: z.string().min(1), baseUrl: z.string().url(), apiKey: z.string().optional(),
    visionModel: z.string().min(1), textModel: z.string().min(1),
    reviewBaseUrl: z.union([z.string().url(), z.literal("")]).optional().default(""),
    reviewApiKey: z.string().optional(), reviewModel: z.string().optional().default(""),
    timeoutMs: z.number().int().min(1000).max(300000), maxRetries: z.number().int().min(0).max(5),
    maxConcurrency: z.number().int().min(1).max(20), maxOutputTokens: z.number().int().min(256).max(65536),
    unreadableReviewThreshold: z.number().min(0.5).max(100).multipleOf(0.5).default(DEFAULT_UNREADABLE_REVIEW_THRESHOLD),
    largeQuestionWorkflow: z.enum(["staged", "responses_agent"]).optional().default("staged"),
    stagedLayoutEngine: z.enum(["paddleocr", "model_native"]).optional().default("paddleocr"),
    teacherReasoningEffort: z.enum(["disabled", "low", "medium", "high", "xhigh", "max", "ultra"]).default(DEFAULT_TEACHER_REASONING_EFFORT),
    reviewReasoningEffort: z.enum(["disabled", "low", "medium", "high", "xhigh", "max", "ultra"]).default("low"),
    modelRoutes: modelRoutesSchema.optional(),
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
      reasoningEffort: z.enum(["disabled", "low", "medium", "high", "xhigh", "max", "ultra"]).optional(),
      timeoutMs: z.number().int().min(1_000).max(300_000),
      maxOutputTokens: z.number().int().min(256).max(65_536),
      maxToolRounds: z.number().int().min(0).max(3),
      maxRegions: z.number().int().min(0).max(6),
      backendGuardrailsEnabled: z.boolean().optional().default(true),
      independentVerifierEnabled: z.boolean(),
      verifierBaseUrl: z.union([z.string().url(), z.literal("")]).optional(),
      verifierApiKey: z.string().optional(),
      verifierModel: z.string().trim().max(200).optional(),
      verifierReasoningEffort: z.enum(["disabled", "low", "medium", "high", "xhigh", "max", "ultra"]).optional()
    }).optional(),
    // Kept in the request for compatibility with older clients. The server
    // always persists strict JSON Schema and ignores both capability flags.
    smallQuestionBlindReviewEnabled: z.boolean().optional().default(true),
    supportsJsonSchema: z.boolean().optional().default(true),
    supportsJsonObject: z.boolean().optional().default(false),
    supportsBase64Images: z.boolean(), enabled: z.boolean()
  });
  const config = schema.parse(req.body);
  await assertSafeModelBaseUrl(config.baseUrl);
  if (config.reviewBaseUrl) await assertSafeModelBaseUrl(config.reviewBaseUrl);
  if (config.paddleOcr?.jobUrl) await assertSafePublicHttpsUrl(config.paddleOcr.jobUrl);
  if (config.responsesAgent?.baseUrl) await assertSafeModelBaseUrl(config.responsesAgent.baseUrl);
  if (config.responsesAgent?.verifierBaseUrl) await assertSafeModelBaseUrl(config.responsesAgent.verifierBaseUrl);
  res.json(await saveModelConfig(config));
}));

app.post("/api/model-config/test", asyncRoute(async (req, res) => {
  const mode = z.enum(["text", "vision", "review", "agent"]).parse(req.body.mode);
  const modeLabel = mode === "vision" ? "多模态" : mode === "review" ? "审验" : mode === "agent" ? "Responses Agent" : "文本";
  const operationId = beginOperation("model", `开始测试${modeLabel}模型连接`, "connection_test", { mode });
  try {
    const config = await requireModelConfig();
    const result = mode === "agent"
      ? await testResponsesAgentConnection(config, operationId)
      : await testModelConnection(config, mode, operationId);
    completeOperation(operationId, "model", "connection_ready", `${modeLabel}模型连接测试成功`, { model: result.model, durationMs: result.durationMs });
    res.json(result);
  } catch (error) {
    failOperation(operationId, "model", "connection_failed", error, { mode });
    throw error;
  }
}));

app.post("/api/documents/extract", upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) throw new Error("没有收到文档文件");
  res.json({ fileName: req.file.originalname, text: await extractDocumentText(req.file) });
}));

app.post("/api/rubrics/structure", upload.fields([
  { name: "questionImages", maxCount: 10 },
  { name: "referenceImages", maxCount: 10 }
]), asyncRoute(async (req, res) => {
  const input = z.object({
    questionText: z.string().min(1),
    referenceText: z.string().min(1),
    questionType: z.enum(["large", "small"]).default("large")
  }).parse(req.body);
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  const questionImages = files.questionImages ?? [];
  const referenceImages = files.referenceImages ?? [];
  for (const file of [...questionImages, ...referenceImages]) {
    if (!file.mimetype.startsWith("image/")) throw new Error(`${file.originalname} 不是支持的图片文件`);
  }
  res.json(await structureRubric(await requireModelConfig(), { ...input, questionImages, referenceImages }));
}));

app.post("/api/rubrics/refine", asyncRoute(async (req, res) => {
  const input = z.object({
    rubric: rubricSchema,
    instruction: z.string().trim().min(1).max(4000)
  }).parse(req.body);
  res.json(await refineRubric(await requireModelConfig(), input.rubric, input.instruction));
}));

app.get("/api/templates", asyncRoute(async (req, res) => {
  const includeBuiltIn = req.query.includeBuiltIn === "1";
  const templates = await listTemplates();
  res.json(includeBuiltIn ? templates : templates.filter((template) => !template.builtIn));
}));

app.get("/api/templates/:id", asyncRoute(async (req, res) => {
  const template = await getTemplate(String(req.params.id));
  if (!template) {
    res.status(404).json({ error: "找不到该历史模板" });
    return;
  }
  res.json(template);
}));

app.delete("/api/templates", asyncRoute(async (req, res) => {
  const input = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }).parse(req.body);
  res.json(await deleteTemplates(input.ids));
}));

app.delete("/api/history-records", asyncRoute(async (req, res) => {
  const input = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
  res.json(await deleteGradingRecords(input.ids));
}));

// 聚合历史记录列表：按批改时间倒序返回扁平行，避免前端逐个模板拉取详情的 N+1 请求。
// 支持 ?recordId= 精确查找单条（按记录 id 或结果 id）。
app.get("/api/history-revision", asyncRoute(async (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ revision: await getHistoryRevision() });
}));

app.get("/api/history-records", asyncRoute(async (req, res) => {
  const rawRecordId = req.query.recordId;
  const recordId = typeof rawRecordId === "string" && rawRecordId.trim() ? rawRecordId.trim() : undefined;
  if (recordId) {
    const snapshot = await getHistoryRecordsSnapshot(1, false, recordId);
    if (!snapshot.records.length) {
      res.status(404).json({ error: "找不到该批改记录" });
      return;
    }
    res.json(snapshot);
    return;
  }
  const rawLimit = req.query.limit;
  let limit = 0;
  if (typeof rawLimit === "string" && rawLimit.trim() && rawLimit !== "0" && rawLimit !== "all") {
    const parsed = Number(rawLimit);
    if (Number.isFinite(parsed) && parsed > 0) {
      limit = Math.min(10000, parsed);
    }
  }
  const summaryOnly = req.query.summary !== "0" && req.query.summary !== "false";
  const snapshot = await getHistoryRecordsSnapshot(limit, summaryOnly);
  res.json({ ...snapshot, total: snapshot.records.length });
}));

app.get("/api/history-records/:id/model-calls", asyncRoute(async (req, res) => {
  const modelCalls = await getGradingRecordModelCalls(String(req.params.id));
  if (!modelCalls) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.json(modelCalls);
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
  const submission = siteSubmissionSchema.parse(req.body);
  const updated = await updateHistoryRecordSiteSubmission({
    recordId: String(req.params.id),
    submission
  });
  if (!updated) {
    res.status(404).json({ error: "找不到该批改记录" });
    return;
  }
  res.json(updated);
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
  res.json(updated);
}));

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

app.get("/api/pipeline-task-assets/:taskId/:fileName", (req, res) => {
  const filePath = resolveLocalPipelineTaskAssetPath(String(req.params.taskId), String(req.params.fileName));
  if (!filePath) {
    res.status(404).json({ error: "任务图片路径无效" });
    return;
  }
  res.sendFile(filePath, { dotfiles: "deny" });
});

app.get("/api/history-assets/:templateId/:fileName", (req, res) => {
  const filePath = resolveAssetPath(String(req.params.templateId), String(req.params.fileName));
  if (!filePath) {
    res.status(404).json({ error: "资源路径无效" });
    return;
  }
  // This route only accepts allow-listed IDs and filenames, so assets inside
  // the hidden `.data` directory are safe to serve explicitly.
  res.sendFile(filePath, { dotfiles: "allow" });
});

app.get("/api/grading-artifacts/:resultId/:fileName", (req, res) => {
  const filePath = resolveGradingArtifactPath(String(req.params.resultId), String(req.params.fileName));
  if (!filePath) {
    res.status(404).json({ error: "批改产物路径无效" });
    return;
  }
  res.sendFile(filePath, { dotfiles: "deny" });
});

app.post("/api/templates", upload.fields([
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
    const rubric: Rubric = rubricSchema.parse(JSON.parse(input.rubric));
    assertRubricIntegrity(rubric);
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const summary = await saveTemplate({
      questionText: input.questionText,
      referenceText: input.referenceText,
      rubric: { ...rubric, status: "saved" },
      questionImages: files.questionImages ?? [],
      referenceImages: files.referenceImages ?? [],
      operationId
    });
    completeOperation(operationId, "storage", "template_ready", "评分标准已保存，可随时继续修改", { templateId: summary.id });
    res.status(201).json(summary);
  } catch (error) {
    failOperation(operationId, "storage", "template_save_failed", error);
    throw error;
  }
}));

app.put("/api/templates/:id/rubric", asyncRoute(async (req, res) => {
  const operationId = beginOperation("storage", "正在保存评分标准修改", "update_template");
  try {
    const templateId = z.string().uuid().parse(req.params.id);
    const rubric = rubricSchema.parse(req.body.rubric);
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
  { name: "questionImages", maxCount: 10 },
  { name: "referenceImages", maxCount: 10 }
]), asyncRoute(async (req, res) => {
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  const answerImage = files.image?.[0];
  if (!answerImage) throw new Error("没有收到学生作答图片");
  if (!answerImage.mimetype.startsWith("image/")) throw new Error("首版仅支持 JPG、PNG、WEBP 等图片格式");
  const questionImages = files.questionImages ?? [];
  const referenceImages = files.referenceImages ?? [];
  for (const file of [...questionImages, ...referenceImages]) {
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
  const studentId = String(req.body.studentId || answerImage.originalname);
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(), studentId, fileName: normalizeUploadedFileName(answerImage.originalname),
    mimeType: answerImage.mimetype, imageBuffer: answerImage.buffer, rubric,
    questionText: String(req.body.questionText || ""),
    referenceText: String(req.body.referenceText || ""),
    questionImages: questionImages.map((file, index) => toModelImage(file, `[题目图片 ${index + 1}：${normalizeUploadedFileName(file.originalname)}]`)),
    referenceImages: referenceImages.map((file, index) => toModelImage(file, `[参考答案图片 ${index + 1}：${normalizeUploadedFileName(file.originalname)}]`))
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
  const context = await getTemplateGradingContext(templateId);
  if (!context) throw new Error("找不到用于评分的评分标准");
  const toModelImage = (file: { fileName: string; mimeType: string; buffer: Buffer }, label: string) => ({
    mimeType: file.mimeType,
    base64: file.buffer.toString("base64"),
    label
  });
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(),
    studentId: studentId || `手动上传 ${normalizeUploadedFileName(answerImage.originalname)}`,
    fileName: normalizeUploadedFileName(answerImage.originalname),
    mimeType: answerImage.mimetype,
    imageBuffer: answerImage.buffer,
    rubric: context.rubric,
    questionText: context.questionText,
    referenceText: context.referenceText,
    questionImages: context.questionImages.map((file, index) => toModelImage(file, `[题目图片 ${index + 1}：${file.fileName}]`)),
    referenceImages: context.referenceImages.map((file, index) => toModelImage(file, `[参考答案图片 ${index + 1}：${file.fileName}]`))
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
  const answerImage = req.file;
  if (!answerImage || !answerImage.mimetype.startsWith("image/")) throw new Error("没有收到有效的网页答卷图片");
  const actualImageHash = createHash("sha256").update(answerImage.buffer).digest("hex");
  if (actualImageHash.toLowerCase() !== imageHash.toLowerCase()) {
    throw new Error("网页答卷图片哈希校验失败");
  }
  const context = await getTemplateGradingContext(templateId);
  if (!context) throw new Error("找不到流水线使用的评分标准");
  const toModelImage = (file: { fileName: string; mimeType: string; buffer: Buffer }, label: string) => ({
    mimeType: file.mimeType,
    base64: file.buffer.toString("base64"),
    label
  });
  const grading = await gradeStudentAnswer(await requireModelConfig(), {
    id: crypto.randomUUID(),
    studentId: studentId || `网页答卷 ${sourcePageKey || pageKey}`,
    fileName: normalizeUploadedFileName(sourceFileName || answerImage.originalname || `${pageKey}.jpg`),
    mimeType: answerImage.mimetype,
    imageBuffer: answerImage.buffer,
    rubric: context.rubric,
    questionText: context.questionText,
    referenceText: context.referenceText,
    questionImages: context.questionImages.map((file, index) => toModelImage(file, `[题目图片 ${index + 1}：${file.fileName}]`)),
    referenceImages: context.referenceImages.map((file, index) => toModelImage(file, `[参考答案图片 ${index + 1}：${file.fileName}]`))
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
      label: `[题目图片 ${index + 1}：${file.fileName}]`
    })),
    referenceImages: context.referenceImages.map((file, index) => ({
      mimeType: file.mimeType,
      base64: file.buffer.toString("base64"),
      label: `[参考答案图片 ${index + 1}：${file.fileName}]`
    })),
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
      label: `[题目图片 ${index + 1}：${file.fileName}]`
    })),
    referenceImages: context.referenceImages.map((file, index) => ({
      mimeType: file.mimeType,
      base64: file.buffer.toString("base64"),
      label: `[参考答案图片 ${index + 1}：${file.fileName}]`
    })),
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

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof Error ? error.message : "未知错误";
  console.error(`[api] ${message}`);
  res.status(error instanceof z.ZodError ? 400 : isOperationCancelled(error) ? 409 : 500).json({ error: message });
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
}

void startServer().catch((error) => {
  console.error("[api] failed to initialize local data", error);
  process.exitCode = 1;
});
