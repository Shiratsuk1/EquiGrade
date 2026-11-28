import sharp from "sharp";
import { MAX_IMAGE_BYTES } from "../shared/uiConstants.js";
import type {
  ResponsesAgentImageAudit,
  StudentAnswerImagePreprocessAudit,
  StudentAnswerImagePreprocessMode
} from "../shared/types.js";

const PREPROCESS_ENV = "HENGZHUN_STUDENT_IMAGE_PREPROCESSING";
const STUDENT_MAX_DIM_ENV = "HENGZHUN_STUDENT_IMAGE_MAX_DIM";
const RESPONSES_MAX_DIM_ENV = "HENGZHUN_RESPONSES_IMAGE_MAX_DIM";
const DEFAULT_MODE: StudentAnswerImagePreprocessMode = "enhanced";
const WEBP_MAX_DIMENSION = 16383;
const DEFAULT_STUDENT_MAX_DIMENSION = 2400;
const DEFAULT_RESPONSES_MAX_DIMENSION = 2048;

function resolveMaxDimension(envName: string, defaultValue: number): number {
  const raw = process.env[envName]?.trim();
  if (!raw) return defaultValue;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 512) return defaultValue;
  return Math.min(WEBP_MAX_DIMENSION, Math.round(parsed));
}

export interface StudentAnswerImagePreparation {
  buffer: Buffer;
  mimeType: string;
  audit: StudentAnswerImagePreprocessAudit;
}

export interface ResponsesAgentImagePreparation {
  buffer: Buffer;
  mimeType: "image/webp";
  audit: ResponsesAgentImageAudit;
}

function configuredMode(): StudentAnswerImagePreprocessMode {
  const value = process.env[PREPROCESS_ENV]?.trim().toLowerCase();
  if (value === "off" || value === "false" || value === "0" || value === "disabled") return "off";
  if (value === "enhanced" || value === "single") return "enhanced";
  // Keep the old values readable for existing deployments, but the model
  // input policy is now single-image: the processed result is the only image
  // sent downstream. "dual"/"both" therefore behave as "enhanced".
  if (value === "dual" || value === "both") return "enhanced";
  return DEFAULT_MODE;
}

function fallbackPreparation(
  imageBuffer: Buffer,
  mimeType: string,
  mode: StudentAnswerImagePreprocessMode,
  fallbackReason?: string
): StudentAnswerImagePreparation {
  return {
    buffer: imageBuffer,
    mimeType,
    audit: {
      provider: "sharp",
      mode,
      applied: false,
      inputMimeType: mimeType,
      outputMimeType: mimeType,
      inputBytes: imageBuffer.length,
      outputBytes: imageBuffer.length,
      geometryPreserved: true,
      operations: [],
      ...(fallbackReason ? { fallbackReason } : {})
    }
  };
}

/**
 * Apply conservative, geometry-preserving enhancement to a student answer image.
 * The input buffer is never modified. EXIF orientation is normalized before
 * computing RGB channel statistics so rotated/RGBA/CMYK scans cannot defeat
 * the faint-crease normalization guard.
 */
export async function preprocessStudentAnswerImage(input: {
  imageBuffer: Buffer;
  mimeType: string;
}): Promise<StudentAnswerImagePreparation> {
  const mode = configuredMode();
  const mimeType = input.mimeType || "image/png";
  if (mode === "off") return fallbackPreparation(input.imageBuffer, mimeType, mode);
  if (!input.imageBuffer.length) return fallbackPreparation(input.imageBuffer, mimeType, mode, "输入图片为空");

  try {
    const metadata = await sharp(input.imageBuffer).metadata();
    if (!metadata.width || !metadata.height) {
      return fallbackPreparation(input.imageBuffer, mimeType, mode, "无法读取图片尺寸");
    }

    const maxDimension = resolveMaxDimension(STUDENT_MAX_DIM_ENV, DEFAULT_STUDENT_MAX_DIMENSION);
    const orientedWidth = metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8
      ? metadata.height
      : metadata.width;
    const orientedHeight = metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8
      ? metadata.width
      : metadata.height;
    const exceedsMaxDim = orientedWidth > maxDimension || orientedHeight > maxDimension;

    const operations = ["flatten_white_background"];
    let baseBuilder = sharp(input.imageBuffer)
      .rotate()
      .toColorspace("srgb")
      .flatten({ background: { r: 255, g: 255, b: 255 } });
    if (exceedsMaxDim) {
      baseBuilder = baseBuilder.resize({
        width: maxDimension,
        height: maxDimension,
        fit: "inside",
        withoutEnlargement: true
      });
      operations.push("resize_max_dim");
    }

    const { data: baseRaw, info: baseInfo } = await baseBuilder
      .raw()
      .toBuffer({ resolveWithObject: true });

    const stats = await sharp(baseRaw, {
      raw: { width: baseInfo.width, height: baseInfo.height, channels: baseInfo.channels }
    }).stats();
    const rgbChannels = stats.channels.slice(0, 3);
    const darkestPixel = rgbChannels.length
      ? Math.min(...rgbChannels.map((channel) => channel.min))
      : 255;
    const shouldNormalize = darkestPixel <= 160;

    if (shouldNormalize) {
      operations.push("normalize_contrast");
    }
    operations.push("sharpen_1px");

    const createEnhancedPipeline = () => {
      let pipeline = sharp(baseRaw, {
        raw: { width: baseInfo.width, height: baseInfo.height, channels: baseInfo.channels }
      });
      if (shouldNormalize) {
        pipeline = pipeline.normalize({ lower: 0, upper: 100 });
      }
      return pipeline.sharpen({ sigma: 1 });
    };

    const exceedsWebpLimit = baseInfo.width > WEBP_MAX_DIMENSION || baseInfo.height > WEBP_MAX_DIMENSION;
    let outputBuffer: Buffer;
    let outputMimeType: string;
    if (exceedsWebpLimit) {
      outputBuffer = await createEnhancedPipeline()
        .png({ compressionLevel: 6, adaptiveFiltering: true })
        .toBuffer();
      outputMimeType = "image/png";
    } else {
      outputBuffer = await createEnhancedPipeline()
        .webp({ quality: 90 })
        .toBuffer();
      outputMimeType = "image/webp";
    }

    // Scanned pages can contain substantial background noise; fall back to JPEG
    // only if the primary encoded output exceeds the 25 MB safety limit.
    if (outputBuffer.length > MAX_IMAGE_BYTES) {
      outputBuffer = await createEnhancedPipeline()
        .jpeg({ quality: 88, mozjpeg: true })
        .toBuffer();
      outputMimeType = "image/jpeg";
      operations.push("jpeg_size_fallback");
    }

    if (outputBuffer.length > MAX_IMAGE_BYTES) {
      return fallbackPreparation(input.imageBuffer, mimeType, mode, "增强图片超过 25 MB 安全上限");
    }

    return {
      buffer: outputBuffer,
      mimeType: outputMimeType,
      audit: {
        provider: "sharp",
        mode,
        applied: true,
        inputMimeType: mimeType,
        outputMimeType,
        inputBytes: input.imageBuffer.length,
        outputBytes: outputBuffer.length,
        width: baseInfo.width,
        height: baseInfo.height,
        geometryPreserved: !exceedsMaxDim,
        operations
      }
    };
  } catch {
    // Enhancement is an auxiliary aid. A malformed/unsupported image is passed
    // through as the single downstream image so the existing validation path
    // still reports the real input problem.
    return fallbackPreparation(input.imageBuffer, mimeType, mode, "本地增强处理失败，已使用未增强输入作为回退结果");
  }
}

/**
 * Prepare an image for the Responses Agent path only.  The stable staged and
 * small-question pipelines intentionally continue to use the function above.
 * Every successful Agent input is WebP quality 90; answer pages are enhanced
 * in grayscale while question/reference material preserves its color.
 */
export async function preprocessResponsesAgentImage(input: {
  imageBuffer: Buffer;
  mimeType: string;
  grayscale: boolean;
}): Promise<ResponsesAgentImagePreparation> {
  if (!input.imageBuffer.length) throw new Error("Responses Agent 输入图片为空");
  const metadata = await sharp(input.imageBuffer).metadata();
  if (!metadata.width || !metadata.height) throw new Error("Responses Agent 无法读取图片尺寸");

  const maxDimension = resolveMaxDimension(RESPONSES_MAX_DIM_ENV, DEFAULT_RESPONSES_MAX_DIMENSION);
  const orientedWidth = metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8
    ? metadata.height
    : metadata.width;
  const orientedHeight = metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8
    ? metadata.width
    : metadata.height;
  const exceedsMaxDim = orientedWidth > maxDimension || orientedHeight > maxDimension;

  const operations = ["flatten_white_background"];
  let baseBuilder = sharp(input.imageBuffer)
    .rotate()
    .toColorspace("srgb")
    .flatten({ background: { r: 255, g: 255, b: 255 } });
  if (exceedsMaxDim) {
    baseBuilder = baseBuilder.resize({
      width: maxDimension,
      height: maxDimension,
      fit: "inside",
      withoutEnlargement: true
    });
    operations.push("resize_webp_limit");
  }

  const { data: baseRaw, info: baseInfo } = await baseBuilder
    .raw()
    .toBuffer({ resolveWithObject: true });

  let pipeline = sharp(baseRaw, {
    raw: { width: baseInfo.width, height: baseInfo.height, channels: baseInfo.channels }
  });
  if (input.grayscale) {
    const stats = await sharp(baseRaw, {
      raw: { width: baseInfo.width, height: baseInfo.height, channels: baseInfo.channels }
    }).stats();
    const rgbChannels = stats.channels.slice(0, 3);
    const darkestPixel = rgbChannels.length
      ? Math.min(...rgbChannels.map((channel) => channel.min))
      : 255;
    const shouldNormalize = darkestPixel <= 160;

    pipeline = pipeline.grayscale();
    operations.push("grayscale");
    if (shouldNormalize) {
      pipeline = pipeline.normalize({ lower: 0, upper: 100 });
      operations.push("normalize_contrast");
    }
    pipeline = pipeline.sharpen({ sigma: 1 });
    operations.push("sharpen_1px");
  }
  operations.push("webp_q90");
  const outputBuffer = await pipeline.webp({ quality: 90 }).toBuffer();
  if (outputBuffer.length > MAX_IMAGE_BYTES) {
    throw new Error("Responses Agent WebP 图片超过 25 MB 安全上限");
  }
  return {
    buffer: outputBuffer,
    mimeType: "image/webp",
    audit: {
      inputMimeType: input.mimeType || "application/octet-stream",
      outputMimeType: "image/webp",
      inputBytes: input.imageBuffer.length,
      outputBytes: outputBuffer.length,
      width: baseInfo.width,
      height: baseInfo.height,
      quality: 90,
      grayscale: input.grayscale,
      geometryPreserved: !exceedsMaxDim,
      operations
    }
  };
}
