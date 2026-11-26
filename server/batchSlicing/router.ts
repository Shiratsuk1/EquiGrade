import express from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PiiAnonymizerError } from "../piiAnonymizer.js";
import {
  backfillSlicingBatchResults,
  deleteSlicingBatch,
  getSlicingBatch,
  getSlicingBatchSlices,
  listSlicingBatches,
  querySlicingBatchPiiMapping,
  resolveBatchSlicingRootDir,
  resolveSlicingBatchAssetPath
} from "./batchStore.js";
import {
  BatchSlicingValidationError,
  dryRunValidateTemplateGeometry,
  HARD_MAX_TOTAL_PAGES,
  MAX_CHUNK_SIZE,
  MAX_CONCURRENCY,
  MAX_PAGES_PER_STUDENT,
  MAX_REGIONS_PER_TEMPLATE
} from "./coordinateValidator.js";
import {
  executeBatchSlicingJob,
  type BatchSourceInput
} from "./slicingEngine.js";
import type { BatchSlicingConfig } from "../../shared/batchSlicingTypes.js";

const BATCH_UPLOAD_MAX_FILE_BYTES = 150 * 1024 * 1024;
const BATCH_UPLOAD_MAX_FILES = 500;

const normalizedRectSchema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite()
]);

const rgbColorSchema = z.object({
  r: z.number().finite().min(0).max(255),
  g: z.number().finite().min(0).max(255),
  b: z.number().finite().min(0).max(255)
});

const piiMaskRegionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(120),
  rect: normalizedRectSchema,
  pageOffset: z.number().int().min(0).max(MAX_PAGES_PER_STUDENT - 1).optional()
});

const piiMaskConfigSchema = z.object({
  enabled: z.boolean(),
  headerMaskRatio: z.number().finite().min(0).max(0.5).optional(),
  regions: z.array(piiMaskRegionSchema).max(32).optional(),
  fillColor: rgbColorSchema.optional()
});

const questionRegionSchema = z.object({
  questionId: z.string().trim().min(1).max(80),
  questionLabel: z.string().trim().min(1).max(120),
  pageOffset: z.number().int().min(0).max(MAX_PAGES_PER_STUDENT - 1),
  rect: normalizedRectSchema,
  localPiiMaskRegions: z.array(piiMaskRegionSchema).max(16).optional()
});

const pageMappingSchema = z.object({
  pageOffset: z.number().int().min(0).max(MAX_PAGES_PER_STUDENT - 1),
  questionId: z.string().trim().min(1).max(80),
  questionLabel: z.string().trim().min(1).max(120)
});

const studentPiiInputSchema = z.object({
  realStudentId: z.string().trim().min(1).max(120),
  studentName: z.string().trim().max(120).optional(),
  examNumber: z.string().trim().max(120).optional(),
  className: z.string().trim().max(120).optional(),
  sourceFileName: z.string().trim().max(255).optional(),
  metadata: z.record(z.string(), z.string().max(240)).optional()
});

const batchSlicingConfigSchema = z.object({
  templateName: z.string().trim().min(1).max(120).default("批量切题模板"),
  mode: z.enum(["region_boxes", "page_mapping"]),
  pagesPerStudent: z.number().int().min(1).max(MAX_PAGES_PER_STUDENT).default(1),
  regions: z.array(questionRegionSchema).max(MAX_REGIONS_PER_TEMPLATE).optional(),
  pageMappings: z.array(pageMappingSchema).max(MAX_PAGES_PER_STUDENT).optional(),
  piiMask: piiMaskConfigSchema.default({ enabled: true, headerMaskRatio: 0.12 }),
  studentRoster: z.array(studentPiiInputSchema).max(HARD_MAX_TOTAL_PAGES).optional(),
  anonymousLabelPrefix: z.string().trim().min(1).max(40).optional(),
  shuffleAnonymousOrder: z.boolean().optional(),
  outputFormat: z.enum(["webp", "png", "jpeg"]).optional(),
  chunkSize: z.number().int().min(1).max(MAX_CHUNK_SIZE).optional(),
  maxConcurrency: z.number().int().min(1).max(MAX_CONCURRENCY).optional(),
  maxTotalPages: z.number().int().min(1).max(HARD_MAX_TOTAL_PAGES).optional()
});

const validateTemplateRequestSchema = z.object({
  imageWidth: z.number().int().min(16).max(30_000),
  imageHeight: z.number().int().min(16).max(30_000),
  minCropPixels: z.number().int().min(1).max(1000).optional(),
  config: batchSlicingConfigSchema
});

const backfillRequestSchema = z.object({
  results: z.array(
    z.object({
      anonymousId: z.string().trim().min(1).max(120).optional(),
      anonymousLabel: z.string().trim().min(1).max(120).optional(),
      questionId: z.string().trim().max(80).optional(),
      score: z.number().finite().optional(),
      maxScore: z.number().finite().optional(),
      status: z.string().trim().max(64).optional()
    }).passthrough()
  ).max(5000)
});

function asyncRoute(handler: (req: express.Request, res: express.Response) => Promise<void>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req, res).catch(next);
  };
}

function classifyUploadedSource(file: Express.Multer.File): BatchSourceInput {
  const ext = path.extname(file.originalname).toLowerCase();
  const isPdf = file.mimetype === "application/pdf" || ext === ".pdf";
  if (isPdf) {
    return {
      kind: "pdf",
      originalName: file.originalname,
      ...(file.path ? { filePath: file.path } : { buffer: file.buffer })
    };
  }
  const isImage = file.mimetype.startsWith("image/")
    || ext === ".png"
    || ext === ".jpg"
    || ext === ".jpeg"
    || ext === ".webp"
    || ext === ".bmp"
    || ext === ".tif"
    || ext === ".tiff";
  if (!isImage) {
    throw new BatchSlicingValidationError(
      `不支持的文件类型「${file.originalname}」（仅支持 PDF 扫描件与常见图片格式）`
    );
  }
  return {
    kind: "image",
    originalName: file.originalname,
    mimeType: file.mimetype || "image/jpeg",
    ...(file.path ? { filePath: file.path } : { buffer: file.buffer })
  };
}

export interface BatchSlicingRouterOptions {
  dataDir?: string;
}

/**
 * Standalone Express Router for batch PDF/image slicing and local encrypted
 * PII anonymization / re-identification backfill.
 */
export function createBatchSlicingRouter(options?: BatchSlicingRouterOptions): express.Router {
  const router = express.Router();

  // Disk-backed multer staging prevents holding hundreds of uploaded images or
  // large scanned PDFs in Node heap memory simultaneously.
  const batchUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        try {
          const stagingDir = path.join(resolveBatchSlicingRootDir(options?.dataDir), "_staging");
          mkdirSync(stagingDir, { recursive: true });
          cb(null, stagingDir);
        } catch (error) {
          cb(error as Error, "");
        }
      },
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const safeExt = /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ".bin";
        cb(null, `upload-${randomUUID()}${safeExt}`);
      }
    }),
    limits: {
      fileSize: BATCH_UPLOAD_MAX_FILE_BYTES,
      files: BATCH_UPLOAD_MAX_FILES
    }
  });

  router.post("/validate-template", asyncRoute(async (req, res) => {
    const body = validateTemplateRequestSchema.parse(req.body ?? {});
    const validation = dryRunValidateTemplateGeometry({
      config: body.config as BatchSlicingConfig,
      imageWidth: body.imageWidth,
      imageHeight: body.imageHeight,
      minCropPixels: body.minCropPixels
    });
    res.json(validation);
  }));

  router.post("/batches", batchUpload.array("files", BATCH_UPLOAD_MAX_FILES), asyncRoute(async (req, res) => {
    const uploadedFiles = (req.files ?? []) as Express.Multer.File[];
    try {
      if (!uploadedFiles.length) {
        throw new BatchSlicingValidationError("请至少上传 1 份整卷 PDF 或答卷图片文件");
      }
      const rawConfig = typeof req.body?.config === "string"
        ? JSON.parse(req.body.config)
        : req.body?.config;
      const parsedConfig = batchSlicingConfigSchema.parse(rawConfig ?? {});
      const sources = uploadedFiles.map(classifyUploadedSource);

      const manifest = await executeBatchSlicingJob({
        sources,
        config: parsedConfig as BatchSlicingConfig,
        dataDir: options?.dataDir
      });
      res.status(201).json(manifest);
    } finally {
      await Promise.all(
        uploadedFiles
          .filter((file) => Boolean(file.path))
          .map((file) => rm(file.path, { force: true }).catch(() => undefined))
      );
    }
  }));

  router.get("/batches", asyncRoute(async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 20);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 20;
    const batches = await listSlicingBatches(limit, options?.dataDir);
    res.json({ batches, total: batches.length });
  }));

  router.get("/batches/:batchId", asyncRoute(async (req, res) => {
    const batch = await getSlicingBatch(String(req.params.batchId), options?.dataDir);
    if (!batch) {
      res.status(404).json({ error: "找不到该批量切题批次" });
      return;
    }
    res.json(batch);
  }));

  router.get("/batches/:batchId/slices", asyncRoute(async (req, res) => {
    const offset = Number(req.query.offset ?? 0);
    const limit = Number(req.query.limit ?? 50);
    const questionId = typeof req.query.questionId === "string" ? req.query.questionId : undefined;
    const page = await getSlicingBatchSlices(String(req.params.batchId), {
      offset: Number.isFinite(offset) ? offset : 0,
      limit: Number.isFinite(limit) ? limit : 50,
      questionId,
      dataDir: options?.dataDir
    });
    if (!page) {
      res.status(404).json({ error: "找不到该批量切题批次" });
      return;
    }
    res.json(page);
  }));

  router.get("/batches/:batchId/assets/:fileName", (req, res) => {
    const assetPath = resolveSlicingBatchAssetPath(
      String(req.params.batchId),
      String(req.params.fileName),
      options?.dataDir
    );
    if (!assetPath) {
      res.status(404).json({ error: "切题资源路径无效" });
      return;
    }
    const root = path.dirname(assetPath);
    const relativeFileName = path.basename(assetPath);
    res.sendFile(relativeFileName, { root, dotfiles: "deny" }, (error) => {
      if (!error || res.headersSent) return;
      const errno = error as NodeJS.ErrnoException & { statusCode?: number; status?: number };
      if (errno.code === "ENOENT" || errno.statusCode === 404 || errno.status === 404) {
        res.status(404).json({ error: "找不到该切题图片文件" });
        return;
      }
      res.status(500).json({ error: "读取切题图片失败" });
    });
  });

  // Local-only decrypted PII lookup (never exposed to external VLM pipelines).
  router.get("/batches/:batchId/pii-mapping", asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const anonymousId = typeof req.query.anonymousId === "string" && req.query.anonymousId.trim()
      ? req.query.anonymousId.trim()
      : undefined;
    const anonymousLabel = typeof req.query.anonymousLabel === "string" && req.query.anonymousLabel.trim()
      ? req.query.anonymousLabel.trim()
      : undefined;
    const realStudentId = typeof req.query.realStudentId === "string" && req.query.realStudentId.trim()
      ? req.query.realStudentId.trim()
      : undefined;

    const entries = await querySlicingBatchPiiMapping(String(req.params.batchId), {
      anonymousId,
      anonymousLabel,
      realStudentId,
      dataDir: options?.dataDir
    });
    if (!entries) {
      res.status(404).json({ error: "找不到该批次的本地 PII 脱敏映射表" });
      return;
    }
    res.json({
      batchId: String(req.params.batchId),
      localOnly: true,
      total: entries.length,
      entries
    });
  }));

  // Local-only re-identification backfill for teacher gradebook export.
  router.post("/batches/:batchId/backfill", asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const body = backfillRequestSchema.parse(req.body ?? {});
    const response = await backfillSlicingBatchResults(
      String(req.params.batchId),
      body.results,
      options?.dataDir
    );
    if (!response) {
      res.status(404).json({ error: "找不到该批次的本地 PII 脱敏映射表" });
      return;
    }
    res.json(response);
  }));

  router.delete("/batches/:batchId", asyncRoute(async (req, res) => {
    const deleted = await deleteSlicingBatch(String(req.params.batchId), options?.dataDir);
    if (!deleted) {
      res.status(404).json({ error: "找不到要删除的批量切题批次" });
      return;
    }
    res.status(204).end();
  }));

  // Local router error mapper so batch validation/upload errors return crisp 4xx codes
  // without requiring extra changes to server/index.ts.
  router.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    if (error instanceof BatchSlicingValidationError || error instanceof PiiAnonymizerError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        const maxMb = Math.round(BATCH_UPLOAD_MAX_FILE_BYTES / (1024 * 1024));
        res.status(413).json({ error: `单文件体积超过批量切题上限（最大 ${maxMb}MB）` });
        return;
      }
      if (error.code === "LIMIT_FILE_COUNT") {
        res.status(400).json({ error: `单次上传文件数超过批量切题上限（最多 ${BATCH_UPLOAD_MAX_FILES} 个文件）` });
        return;
      }
      res.status(400).json({ error: `批量切题上传表单无效（${error.code}）` });
      return;
    }
    next(error);
  });

  return router;
}
