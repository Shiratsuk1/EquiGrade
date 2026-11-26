import type {
  BatchSliceOutputFormat,
  BatchSlicingConfig,
  NormalizedRect,
  PageMappingRule,
  PixelRect,
  QuestionRegionTemplate
} from "../../shared/batchSlicingTypes.js";
import { validatePiiMaskConfig, validatePiiMaskNormalizedRect } from "../piiAnonymizer.js";

export const DEFAULT_MAX_TOTAL_PAGES = 500;
export const HARD_MAX_TOTAL_PAGES = 2000;
export const DEFAULT_CHUNK_SIZE = 10;
export const MAX_CHUNK_SIZE = 50;
export const DEFAULT_MAX_CONCURRENCY = 2;
export const MAX_CONCURRENCY = 8;
export const MAX_PAGES_PER_STUDENT = 50;
export const MAX_REGIONS_PER_TEMPLATE = 100;
export const DEFAULT_MIN_CROP_PIXELS = 16;
const BOUNDARY_EPSILON = 1e-6;

export class BatchSlicingValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "BatchSlicingValidationError";
    this.statusCode = statusCode;
  }
}

export interface NormalizedBatchSlicingConfig extends BatchSlicingConfig {
  templateName: string;
  pagesPerStudent: number;
  regions: QuestionRegionTemplate[];
  pageMappings: PageMappingRule[];
  anonymousLabelPrefix: string;
  shuffleAnonymousOrder: boolean;
  outputFormat: BatchSliceOutputFormat;
  chunkSize: number;
  maxConcurrency: number;
  maxTotalPages: number;
}

export function validateNormalizedRect(rect: NormalizedRect, label: string): void {
  if (!Array.isArray(rect) || rect.length !== 4) {
    throw new BatchSlicingValidationError(`${label} 坐标必须为 [x, y, w, h] 四元组`);
  }
  const [x, y, w, h] = rect;
  if (![x, y, w, h].every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new BatchSlicingValidationError(`${label} 坐标包含非有限数值（NaN/Infinity）`);
  }
  if (x < 0 || x >= 1 || y < 0 || y >= 1) {
    throw new BatchSlicingValidationError(`${label} 左上角坐标 (${x}, ${y}) 必须在 [0, 1) 范围内`);
  }
  if (w <= 0 || h <= 0) {
    throw new BatchSlicingValidationError(`${label} 宽高 (${w}, ${h}) 必须大于 0`);
  }
  if (x + w > 1 + BOUNDARY_EPSILON || y + h > 1 + BOUNDARY_EPSILON) {
    throw new BatchSlicingValidationError(
      `${label} 超出页面归一化范围 [0, 1]（x+w=${(x + w).toFixed(4)}, y+h=${(y + h).toFixed(4)}）`
    );
  }
}

export function resolveCropPixelRect(
  rect: NormalizedRect,
  imageWidth: number,
  imageHeight: number,
  options?: { label?: string; minCropPixels?: number }
): PixelRect {
  const label = options?.label ?? "切题框";
  const minCropPixels = options?.minCropPixels ?? DEFAULT_MIN_CROP_PIXELS;
  if (!Number.isInteger(imageWidth) || imageWidth <= 0 || !Number.isInteger(imageHeight) || imageHeight <= 0) {
    throw new BatchSlicingValidationError(`页面尺寸无效（${imageWidth}x${imageHeight}），无法计算 ${label}`);
  }
  validateNormalizedRect(rect, label);

  const [nx, ny, nw, nh] = rect;
  const left = Math.max(0, Math.min(imageWidth - 1, Math.round(nx * imageWidth)));
  const top = Math.max(0, Math.min(imageHeight - 1, Math.round(ny * imageHeight)));
  const rawRight = Math.round((nx + nw) * imageWidth);
  const rawBottom = Math.round((ny + nh) * imageHeight);
  const right = Math.max(left + 1, Math.min(imageWidth, rawRight));
  const bottom = Math.max(top + 1, Math.min(imageHeight, rawBottom));
  const width = right - left;
  const height = bottom - top;

  if (width < minCropPixels || height < minCropPixels) {
    throw new BatchSlicingValidationError(
      `${label} 裁切像素过小（${width}x${height}px），低于最小阈值 ${minCropPixels}px`
    );
  }
  return { left, top, width, height };
}

export function validateBatchSlicingConfig(raw: BatchSlicingConfig): NormalizedBatchSlicingConfig {
  if (!raw || typeof raw !== "object") {
    throw new BatchSlicingValidationError("缺少批量切题配置");
  }

  const templateName = raw.templateName?.trim() || "未命名批量切题模板";
  if (raw.mode !== "region_boxes" && raw.mode !== "page_mapping") {
    throw new BatchSlicingValidationError(`不支持的切题模式：${String(raw.mode)}`);
  }

  const pagesPerStudent = raw.pagesPerStudent ?? 1;
  if (!Number.isInteger(pagesPerStudent) || pagesPerStudent < 1 || pagesPerStudent > MAX_PAGES_PER_STUDENT) {
    throw new BatchSlicingValidationError(`每生答卷页数 pagesPerStudent 必须为 1 到 ${MAX_PAGES_PER_STUDENT} 的整数`);
  }

  const chunkSize = raw.chunkSize ?? DEFAULT_CHUNK_SIZE;
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_CHUNK_SIZE) {
    throw new BatchSlicingValidationError(`分批大小 chunkSize 必须为 1 到 ${MAX_CHUNK_SIZE} 的整数`);
  }

  const maxConcurrency = raw.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > MAX_CONCURRENCY) {
    throw new BatchSlicingValidationError(`最大并发页数 maxConcurrency 必须为 1 到 ${MAX_CONCURRENCY} 的整数`);
  }

  const maxTotalPages = raw.maxTotalPages ?? DEFAULT_MAX_TOTAL_PAGES;
  if (!Number.isInteger(maxTotalPages) || maxTotalPages < 1 || maxTotalPages > HARD_MAX_TOTAL_PAGES) {
    throw new BatchSlicingValidationError(`最大页数上限 maxTotalPages 必须为 1 到 ${HARD_MAX_TOTAL_PAGES} 的整数`);
  }

  const outputFormat: BatchSliceOutputFormat = raw.outputFormat ?? "webp";
  if (outputFormat !== "webp" && outputFormat !== "png" && outputFormat !== "jpeg") {
    throw new BatchSlicingValidationError(`不支持的输出图片格式：${String(outputFormat)}`);
  }

  try {
    validatePiiMaskConfig(raw.piiMask, pagesPerStudent);
  } catch (error) {
    throw new BatchSlicingValidationError(error instanceof Error ? error.message : String(error));
  }

  const normalizedRegions: QuestionRegionTemplate[] = [];
  const normalizedPageMappings: PageMappingRule[] = [];

  if (raw.mode === "region_boxes") {
    const regions = raw.regions ?? [];
    if (!Array.isArray(regions) || regions.length === 0) {
      throw new BatchSlicingValidationError("region_boxes 模式下必须至少配置 1 个题目矩形框模板");
    }
    if (regions.length > MAX_REGIONS_PER_TEMPLATE) {
      throw new BatchSlicingValidationError(`单模板题目框数量不能超过 ${MAX_REGIONS_PER_TEMPLATE} 个`);
    }
    const seenKeys = new Set<string>();
    for (const [index, region] of regions.entries()) {
      const questionId = region.questionId?.trim();
      const questionLabel = region.questionLabel?.trim() || questionId || `题目 ${index + 1}`;
      if (!questionId || questionId.length > 80 || !/^[a-zA-Z0-9._-]+$/.test(questionId)) {
        throw new BatchSlicingValidationError(
          `第 ${index + 1} 个题目框的 questionId（${String(region.questionId)}）无效，仅支持 1-80 位字母/数字/._-`
        );
      }
      if (!Number.isInteger(region.pageOffset) || region.pageOffset < 0 || region.pageOffset >= pagesPerStudent) {
        throw new BatchSlicingValidationError(
          `题目「${questionLabel}」的 pageOffset (${String(region.pageOffset)}) 超出范围 [0, ${pagesPerStudent - 1}]`
        );
      }
      const compositeKey = `${questionId}@${region.pageOffset}`;
      if (seenKeys.has(compositeKey)) {
        throw new BatchSlicingValidationError(
          `同一页（pageOffset=${region.pageOffset}）中存在重复的 questionId「${questionId}」`
        );
      }
      seenKeys.add(compositeKey);
      validateNormalizedRect(region.rect, `题目「${questionLabel}」`);
      for (const localMask of region.localPiiMaskRegions ?? []) {
        try {
          validatePiiMaskNormalizedRect(localMask.rect, `题目「${questionLabel}」局部 PII 遮罩「${localMask.label || localMask.id}」`);
        } catch (error) {
          throw new BatchSlicingValidationError(error instanceof Error ? error.message : String(error));
        }
      }
      normalizedRegions.push({
        questionId,
        questionLabel,
        pageOffset: region.pageOffset,
        rect: [...region.rect] as NormalizedRect,
        ...(region.localPiiMaskRegions?.length ? { localPiiMaskRegions: region.localPiiMaskRegions } : {})
      });
    }
  } else {
    const provided = raw.pageMappings ?? [];
    if (provided.length === 0) {
      for (let offset = 0; offset < pagesPerStudent; offset += 1) {
        normalizedPageMappings.push({
          pageOffset: offset,
          questionId: `page-${offset + 1}`,
          questionLabel: `第 ${offset + 1} 页`
        });
      }
    } else {
      const seenOffsets = new Set<number>();
      for (const [index, rule] of provided.entries()) {
        const questionId = rule.questionId?.trim();
        const questionLabel = rule.questionLabel?.trim() || questionId || `第 ${rule.pageOffset + 1} 页`;
        if (!questionId || questionId.length > 80 || !/^[a-zA-Z0-9._-]+$/.test(questionId)) {
          throw new BatchSlicingValidationError(
            `第 ${index + 1} 条按页映射规则的 questionId（${String(rule.questionId)}）无效`
          );
        }
        if (!Number.isInteger(rule.pageOffset) || rule.pageOffset < 0 || rule.pageOffset >= pagesPerStudent) {
          throw new BatchSlicingValidationError(
            `按页映射规则「${questionLabel}」的 pageOffset (${String(rule.pageOffset)}) 超出范围 [0, ${pagesPerStudent - 1}]`
          );
        }
        if (seenOffsets.has(rule.pageOffset)) {
          throw new BatchSlicingValidationError(`按页映射规则存在重复的 pageOffset=${rule.pageOffset}`);
        }
        seenOffsets.add(rule.pageOffset);
        normalizedPageMappings.push({
          pageOffset: rule.pageOffset,
          questionId,
          questionLabel
        });
      }
    }
  }

  return {
    ...raw,
    templateName,
    pagesPerStudent,
    regions: normalizedRegions,
    pageMappings: normalizedPageMappings,
    anonymousLabelPrefix: raw.anonymousLabelPrefix?.trim() || "样本",
    shuffleAnonymousOrder: raw.shuffleAnonymousOrder !== false,
    outputFormat,
    chunkSize,
    maxConcurrency,
    maxTotalPages
  };
}

export function dryRunValidateTemplateGeometry(input: {
  config: BatchSlicingConfig;
  imageWidth: number;
  imageHeight: number;
  minCropPixels?: number;
}): {
  valid: true;
  normalizedConfig: NormalizedBatchSlicingConfig;
  resolvedRegions: Array<{
    questionId: string;
    questionLabel: string;
    pageOffset: number;
    pixelRect: PixelRect;
  }>;
} {
  const normalizedConfig = validateBatchSlicingConfig(input.config);
  const resolvedRegions: Array<{
    questionId: string;
    questionLabel: string;
    pageOffset: number;
    pixelRect: PixelRect;
  }> = [];

  if (normalizedConfig.mode === "region_boxes") {
    for (const region of normalizedConfig.regions) {
      const pixelRect = resolveCropPixelRect(region.rect, input.imageWidth, input.imageHeight, {
        label: `题目「${region.questionLabel}」`,
        minCropPixels: input.minCropPixels
      });
      resolvedRegions.push({
        questionId: region.questionId,
        questionLabel: region.questionLabel,
        pageOffset: region.pageOffset,
        pixelRect
      });
    }
  } else {
    for (const mapping of normalizedConfig.pageMappings) {
      const pixelRect = resolveCropPixelRect([0, 0, 1, 1], input.imageWidth, input.imageHeight, {
        label: `页面「${mapping.questionLabel}」`,
        minCropPixels: input.minCropPixels
      });
      resolvedRegions.push({
        questionId: mapping.questionId,
        questionLabel: mapping.questionLabel,
        pageOffset: mapping.pageOffset,
        pixelRect
      });
    }
  }

  return {
    valid: true,
    normalizedConfig,
    resolvedRegions
  };
}
