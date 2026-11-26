import { createCipheriv, createDecipheriv, randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { atomicRenameWithRetry } from "./jsonFileCache.js";
import type {
  AnonymousGradingResultInput,
  BackfilledGradingResult,
  BatchPiiBackfillResponse,
  BatchSliceOutputFormat,
  NormalizedRect,
  PiiMappingEntry,
  PiiMaskConfig,
  PixelRect,
  RgbColor,
  StudentPiiInput
} from "../shared/batchSlicingTypes.js";

const DEFAULT_FILL_COLOR: RgbColor = { r: 255, g: 255, b: 255 };
const RECT_BOUNDARY_EPSILON = 1e-6;
const MAX_HEADER_MASK_RATIO = 0.5;
const FORBIDDEN_PUBLIC_PII_KEYS = new Set([
  "realStudentId",
  "studentName",
  "examNumber",
  "className",
  "studentRoster",
  "sourceFileName"
]);

export class PiiAnonymizerError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "PiiAnonymizerError";
    this.statusCode = statusCode;
  }
}

export class PiiLeakPreventionError extends PiiAnonymizerError {
  constructor(message: string) {
    super(message, 500);
    this.name = "PiiLeakPreventionError";
  }
}

export interface EncryptedPiiVaultFile {
  version: 1;
  algorithm: "aes-256-gcm";
  batchId: string;
  iv: string;
  tag: string;
  data: string;
}

export interface DecryptedPiiVault {
  version: 1;
  batchId: string;
  createdAt: string;
  entryCount: number;
  entries: PiiMappingEntry[];
}

export interface MaskedImageResult {
  buffer: Buffer;
  mimeType: string;
  width: number;
  height: number;
  appliedRects: PixelRect[];
  fillColor: RgbColor;
  maskedPixelCount: number;
}

export interface ResolvedAnonymousIdentity {
  anonymousId: string;
  anonymousLabel: string;
  bookletIndex: number;
}

function resolveDataDir(overrideDataDir?: string): string {
  if (overrideDataDir?.trim()) {
    return path.resolve(overrideDataDir.trim());
  }
  return process.env.APP_DATA_DIR
    ? path.resolve(process.env.APP_DATA_DIR)
    : path.resolve(".data");
}

function resolveMasterKeyPath(overrideDataDir?: string): string {
  return path.join(resolveDataDir(overrideDataDir), "master.key");
}

async function readValidatedMasterKey(keyPath: string): Promise<Buffer> {
  const raw = (await readFile(keyPath, "utf8")).trim();
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new PiiAnonymizerError(
      `本地主密钥长度无效（期望 32 字节，实际 ${key.length} 字节），已拒绝覆盖以保护历史脱敏映射表`,
      500
    );
  }
  return key;
}

async function getOrCreateMasterKey(overrideDataDir?: string): Promise<Buffer> {
  const dataDir = resolveDataDir(overrideDataDir);
  const keyPath = resolveMasterKeyPath(overrideDataDir);
  await mkdir(dataDir, { recursive: true });
  try {
    return await readValidatedMasterKey(keyPath);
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
        return await readValidatedMasterKey(keyPath);
      }
      throw writeError;
    }
  }
}

export function normalizeRgbColor(color?: RgbColor): RgbColor {
  if (!color) return { ...DEFAULT_FILL_COLOR };
  const clamp = (value: number, channel: string) => {
    if (!Number.isFinite(value) || value < 0 || value > 255) {
      throw new PiiAnonymizerError(`遮罩颜色通道 ${channel} 必须在 0 到 255 之间`);
    }
    return Math.round(value);
  };
  return {
    r: clamp(color.r, "r"),
    g: clamp(color.g, "g"),
    b: clamp(color.b, "b")
  };
}

export function validatePiiMaskNormalizedRect(rect: NormalizedRect, label = "PII 遮罩区域"): void {
  if (!Array.isArray(rect) || rect.length !== 4) {
    throw new PiiAnonymizerError(`${label} 坐标必须为长度为 4 的归一化数组 [x, y, w, h]`);
  }
  const [x, y, w, h] = rect;
  if (![x, y, w, h].every((v) => typeof v === "number" && Number.isFinite(v))) {
    throw new PiiAnonymizerError(`${label} 包含非法非有限数值`);
  }
  if (x < 0 || x >= 1 || y < 0 || y >= 1) {
    throw new PiiAnonymizerError(`${label} 起点坐标 (${x}, ${y}) 必须在 [0, 1) 范围内`);
  }
  if (w <= 0 || h <= 0) {
    throw new PiiAnonymizerError(`${label} 宽高 (${w}, ${h}) 必须大于 0`);
  }
  if (x + w > 1 + RECT_BOUNDARY_EPSILON || y + h > 1 + RECT_BOUNDARY_EPSILON) {
    throw new PiiAnonymizerError(`${label} 区域超出归一化边界 [0, 1]（x+w=${(x + w).toFixed(4)}, y+h=${(y + h).toFixed(4)}）`);
  }
}

export function validatePiiMaskConfig(config: PiiMaskConfig, pagesPerStudent?: number): void {
  if (!config || typeof config.enabled !== "boolean") {
    throw new PiiAnonymizerError("缺少有效的 PII 遮罩配置");
  }
  if (config.fillColor) {
    normalizeRgbColor(config.fillColor);
  }
  if (config.headerMaskRatio !== undefined) {
    if (!Number.isFinite(config.headerMaskRatio) || config.headerMaskRatio < 0 || config.headerMaskRatio > MAX_HEADER_MASK_RATIO) {
      throw new PiiAnonymizerError(`页眉 PII 遮罩比例 headerMaskRatio 必须在 0 到 ${MAX_HEADER_MASK_RATIO} 之间`);
    }
  }
  for (const region of config.regions ?? []) {
    validatePiiMaskNormalizedRect(region.rect, `PII 遮罩区「${region.label || region.id}」`);
    if (region.pageOffset !== undefined) {
      if (!Number.isInteger(region.pageOffset) || region.pageOffset < 0) {
        throw new PiiAnonymizerError(`PII 遮罩区「${region.label || region.id}」的 pageOffset 必须为非负整数`);
      }
      if (pagesPerStudent !== undefined && region.pageOffset >= pagesPerStudent) {
        throw new PiiAnonymizerError(
          `PII 遮罩区「${region.label || region.id}」的 pageOffset (${region.pageOffset}) 超出每生页数 (${pagesPerStudent})`
        );
      }
    }
  }
}

function normalizedRectToClampedPixelRect(rect: NormalizedRect, imageWidth: number, imageHeight: number): PixelRect {
  const [nx, ny, nw, nh] = rect;
  const left = Math.max(0, Math.min(imageWidth - 1, Math.floor(nx * imageWidth)));
  const top = Math.max(0, Math.min(imageHeight - 1, Math.floor(ny * imageHeight)));
  const right = Math.max(left + 1, Math.min(imageWidth, Math.ceil((nx + nw) * imageWidth)));
  const bottom = Math.max(top + 1, Math.min(imageHeight, Math.ceil((ny + nh) * imageHeight)));
  return {
    left,
    top,
    width: right - left,
    height: bottom - top
  };
}

export function resolvePiiMaskPixelRects(
  imageWidth: number,
  imageHeight: number,
  piiMask: PiiMaskConfig,
  pageOffset?: number
): PixelRect[] {
  if (!piiMask.enabled || imageWidth <= 0 || imageHeight <= 0) {
    return [];
  }
  validatePiiMaskConfig(piiMask);
  const rects: PixelRect[] = [];
  if (piiMask.headerMaskRatio !== undefined && piiMask.headerMaskRatio > 0) {
    const headerHeight = Math.max(1, Math.min(imageHeight, Math.ceil(imageHeight * piiMask.headerMaskRatio)));
    rects.push({ left: 0, top: 0, width: imageWidth, height: headerHeight });
  }
  for (const region of piiMask.regions ?? []) {
    if (region.pageOffset !== undefined && pageOffset !== undefined && region.pageOffset !== pageOffset) {
      continue;
    }
    if (region.pageOffset !== undefined && pageOffset === undefined) {
      continue;
    }
    rects.push(normalizedRectToClampedPixelRect(region.rect, imageWidth, imageHeight));
  }
  return rects;
}

/**
 * Physically paints solid opaque rectangles over configured PII zones (header
 * name/ID bar, QR code, barcode, etc.) and strips EXIF/IPTC/XMP metadata before
 * any image is saved for downstream VLM inference.
 */
export async function maskPiiRegionsOnImage(input: {
  imageBuffer: Buffer;
  piiMask: PiiMaskConfig;
  pageOffset?: number;
  outputFormat?: BatchSliceOutputFormat | "raw";
}): Promise<MaskedImageResult> {
  if (!input.imageBuffer || input.imageBuffer.length === 0) {
    throw new PiiAnonymizerError("待脱敏处理的图片内容为空");
  }
  validatePiiMaskConfig(input.piiMask);
  const fillColor = normalizeRgbColor(input.piiMask.fillColor);

  const { data: baseRaw, info: baseInfo } = await sharp(input.imageBuffer)
    .rotate()
    .toColorspace("srgb")
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = baseInfo.width;
  const height = baseInfo.height;
  const channels = baseInfo.channels;
  if (!width || !height || channels < 3) {
    throw new PiiAnonymizerError("无法读取待脱敏图片的像素尺寸");
  }

  const appliedRects = resolvePiiMaskPixelRects(width, height, input.piiMask, input.pageOffset);
  let maskedPixelCount = 0;

  if (appliedRects.length > 0) {
    const pixelCopy = Buffer.from(baseRaw);
    for (const rect of appliedRects) {
      const endY = Math.min(height, rect.top + rect.height);
      const endX = Math.min(width, rect.left + rect.width);
      for (let y = rect.top; y < endY; y += 1) {
        const rowStart = y * width;
        for (let x = rect.left; x < endX; x += 1) {
          const offset = (rowStart + x) * channels;
          pixelCopy[offset] = fillColor.r;
          pixelCopy[offset + 1] = fillColor.g;
          pixelCopy[offset + 2] = fillColor.b;
          maskedPixelCount += 1;
        }
      }
    }
    return encodeMaskedBuffer(pixelCopy, width, height, channels, appliedRects, fillColor, maskedPixelCount, input.outputFormat ?? "png");
  }

  return encodeMaskedBuffer(baseRaw, width, height, channels, appliedRects, fillColor, 0, input.outputFormat ?? "png");
}

async function encodeMaskedBuffer(
  rawPixels: Buffer,
  width: number,
  height: number,
  channels: number,
  appliedRects: PixelRect[],
  fillColor: RgbColor,
  maskedPixelCount: number,
  format: BatchSliceOutputFormat | "raw"
): Promise<MaskedImageResult> {
  if (format === "raw") {
    return {
      buffer: rawPixels,
      mimeType: "application/octet-stream",
      width,
      height,
      appliedRects,
      fillColor,
      maskedPixelCount
    };
  }
  const pipeline = sharp(rawPixels, {
    raw: { width, height, channels: channels as 3 | 4 }
  });
  let buffer: Buffer;
  let mimeType: string;
  if (format === "webp") {
    buffer = await pipeline.webp({ quality: 92 }).toBuffer();
    mimeType = "image/webp";
  } else if (format === "jpeg") {
    buffer = await pipeline.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    mimeType = "image/jpeg";
  } else {
    buffer = await pipeline.png({ compressionLevel: 6 }).toBuffer();
    mimeType = "image/png";
  }
  return {
    buffer,
    mimeType,
    width,
    height,
    appliedRects,
    fillColor,
    maskedPixelCount
  };
}

function buildPermutedNumbers(count: number, shuffle: boolean): number[] {
  const numbers = Array.from({ length: count }, (_, idx) => idx + 1);
  if (!shuffle || count <= 1) return numbers;
  for (let i = numbers.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i + 1);
    const tmp = numbers[i]!;
    numbers[i] = numbers[j]!;
    numbers[j] = tmp;
  }
  return numbers;
}

/**
 * Per-batch local PII anonymizer that binds each student booklet to an
 * irreversible random anonymous ID and a shuffled/formatted display label
 * (e.g. "样本 #001"). Real student PII stays strictly inside this vault.
 */
export class BatchPiiAnonymizer {
  readonly batchId: string;
  private readonly labelPrefix: string;
  private readonly padWidth: number;
  private readonly labelSequence: number[];
  private readonly entriesByBookletIndex = new Map<number, PiiMappingEntry>();
  private readonly identityByRealKey = new Map<string, ResolvedAnonymousIdentity>();
  private nextSequenceCursor = 0;

  constructor(options: {
    batchId: string;
    totalBooklets: number;
    labelPrefix?: string;
    shuffleAnonymousOrder?: boolean;
  }) {
    if (!Number.isInteger(options.totalBooklets) || options.totalBooklets < 1) {
      throw new PiiAnonymizerError("批次数 totalBooklets 必须为正整数");
    }
    this.batchId = options.batchId;
    this.labelPrefix = options.labelPrefix?.trim() || "样本";
    this.padWidth = Math.max(3, String(options.totalBooklets).length);
    this.labelSequence = buildPermutedNumbers(options.totalBooklets, options.shuffleAnonymousOrder !== false);
  }

  registerBooklet(input: {
    bookletIndex: number;
    sourcePageRange: [number, number];
    studentPii?: StudentPiiInput;
  }): ResolvedAnonymousIdentity {
    const existing = this.entriesByBookletIndex.get(input.bookletIndex);
    if (existing) {
      return {
        anonymousId: existing.anonymousId,
        anonymousLabel: existing.anonymousLabel,
        bookletIndex: existing.bookletIndex
      };
    }

    const rawRealId = input.studentPii?.realStudentId?.trim();
    const realStudentId = rawRealId || `unassigned-booklet-${String(input.bookletIndex + 1).padStart(4, "0")}`;
    const dedupeKey = rawRealId ? `real:${rawRealId}` : undefined;
    const matchedIdentity = dedupeKey ? this.identityByRealKey.get(dedupeKey) : undefined;

    let anonymousId: string;
    let anonymousLabel: string;
    if (matchedIdentity) {
      anonymousId = matchedIdentity.anonymousId;
      anonymousLabel = matchedIdentity.anonymousLabel;
    } else {
      const seqNum = this.labelSequence[this.nextSequenceCursor] ?? (this.nextSequenceCursor + 1);
      this.nextSequenceCursor += 1;
      anonymousId = `anon-${randomBytes(8).toString("hex")}`;
      anonymousLabel = `${this.labelPrefix} #${String(seqNum).padStart(this.padWidth, "0")}`;
      if (dedupeKey) {
        this.identityByRealKey.set(dedupeKey, {
          anonymousId,
          anonymousLabel,
          bookletIndex: input.bookletIndex
        });
      }
    }

    const entry: PiiMappingEntry = {
      anonymousId,
      anonymousLabel,
      bookletIndex: input.bookletIndex,
      realStudentId,
      ...(input.studentPii?.studentName?.trim() ? { studentName: input.studentPii.studentName.trim() } : {}),
      ...(input.studentPii?.examNumber?.trim() ? { examNumber: input.studentPii.examNumber.trim() } : {}),
      ...(input.studentPii?.className?.trim() ? { className: input.studentPii.className.trim() } : {}),
      ...(input.studentPii?.sourceFileName?.trim() ? { sourceFileName: input.studentPii.sourceFileName.trim() } : {}),
      sourcePageRange: input.sourcePageRange,
      createdAt: new Date().toISOString(),
      ...(input.studentPii?.metadata && Object.keys(input.studentPii.metadata).length > 0
        ? { metadata: { ...input.studentPii.metadata } }
        : {})
    };
    this.entriesByBookletIndex.set(input.bookletIndex, entry);

    return {
      anonymousId,
      anonymousLabel,
      bookletIndex: input.bookletIndex
    };
  }

  getEntries(): PiiMappingEntry[] {
    return [...this.entriesByBookletIndex.values()].sort((a, b) => a.bookletIndex - b.bookletIndex);
  }
}

export async function saveEncryptedPiiVault(input: {
  vaultPath: string;
  batchId: string;
  entries: PiiMappingEntry[];
  dataDir?: string;
}): Promise<void> {
  const key = await getOrCreateMasterKey(input.dataDir);
  const payload: DecryptedPiiVault = {
    version: 1,
    batchId: input.batchId,
    createdAt: new Date().toISOString(),
    entryCount: input.entries.length,
    entries: input.entries
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const encrypted: EncryptedPiiVaultFile = {
    version: 1,
    algorithm: "aes-256-gcm",
    batchId: input.batchId,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64")
  };

  await mkdir(path.dirname(input.vaultPath), { recursive: true });
  const tempPath = `${input.vaultPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, JSON.stringify(encrypted, null, 2), { encoding: "utf8", mode: 0o600 });
    await atomicRenameWithRetry(tempPath, input.vaultPath);
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

export async function loadEncryptedPiiVault(input: {
  vaultPath: string;
  expectedBatchId?: string;
  dataDir?: string;
}): Promise<DecryptedPiiVault | null> {
  let rawText: string;
  try {
    rawText = await readFile(input.vaultPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }

  const parsed = JSON.parse(rawText) as EncryptedPiiVaultFile;
  if (parsed.algorithm !== "aes-256-gcm" || !parsed.iv || !parsed.tag || !parsed.data) {
    throw new PiiAnonymizerError("本地 PII 脱敏映射表格式无效或已损坏", 500);
  }
  if (input.expectedBatchId && parsed.batchId !== input.expectedBatchId) {
    throw new PiiAnonymizerError("本地 PII 脱敏映射表批次 ID 校验不匹配", 500);
  }

  const key = await getOrCreateMasterKey(input.dataDir);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parsed.iv, "base64"));
    decipher.setAuthTag(Buffer.from(parsed.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, "base64")),
      decipher.final()
    ]);
    const vault = JSON.parse(plaintext.toString("utf8")) as DecryptedPiiVault;
    if (input.expectedBatchId && vault.batchId !== input.expectedBatchId) {
      throw new PiiAnonymizerError("解密后的本地 PII 脱敏映射表批次 ID 不匹配", 500);
    }
    return vault;
  } catch (error) {
    if (error instanceof PiiAnonymizerError) throw error;
    throw new PiiAnonymizerError("本地 PII 脱敏映射表解密失败（密钥不匹配或文件被篡改）", 500);
  }
}

export function queryPiiVault(
  vault: DecryptedPiiVault,
  filter?: {
    anonymousId?: string;
    anonymousLabel?: string;
    realStudentId?: string;
  }
): PiiMappingEntry[] {
  if (!filter || (!filter.anonymousId && !filter.anonymousLabel && !filter.realStudentId)) {
    return [...vault.entries];
  }
  return vault.entries.filter((entry) => {
    if (filter.anonymousId && entry.anonymousId !== filter.anonymousId) return false;
    if (filter.anonymousLabel && entry.anonymousLabel !== filter.anonymousLabel) return false;
    if (filter.realStudentId && entry.realStudentId !== filter.realStudentId) return false;
    return true;
  });
}

export function backfillResultsWithPii(
  vault: DecryptedPiiVault,
  anonymousResults: AnonymousGradingResultInput[]
): BatchPiiBackfillResponse {
  const byAnonymousId = new Map<string, PiiMappingEntry>();
  const byAnonymousLabel = new Map<string, PiiMappingEntry>();
  for (const entry of vault.entries) {
    byAnonymousId.set(entry.anonymousId, entry);
    byAnonymousLabel.set(entry.anonymousLabel, entry);
  }

  let matchedCount = 0;
  let unmatchedCount = 0;
  const results: BackfilledGradingResult[] = anonymousResults.map((item) => {
    const entry = (item.anonymousId ? byAnonymousId.get(item.anonymousId) : undefined)
      ?? (item.anonymousLabel ? byAnonymousLabel.get(item.anonymousLabel) : undefined);
    if (!entry) {
      unmatchedCount += 1;
      return { ...item, matched: false };
    }
    matchedCount += 1;
    return {
      ...item,
      anonymousId: item.anonymousId ?? entry.anonymousId,
      anonymousLabel: item.anonymousLabel ?? entry.anonymousLabel,
      matched: true,
      realPii: {
        realStudentId: entry.realStudentId,
        ...(entry.studentName ? { studentName: entry.studentName } : {}),
        ...(entry.examNumber ? { examNumber: entry.examNumber } : {}),
        ...(entry.className ? { className: entry.className } : {}),
        ...(entry.sourcePageRange ? { sourcePageRange: entry.sourcePageRange } : {}),
        ...(entry.metadata ? { metadata: entry.metadata } : {})
      }
    };
  });

  return {
    batchId: vault.batchId,
    total: results.length,
    matchedCount,
    unmatchedCount,
    results
  };
}

function collectObjectKeys(value: unknown, found: Set<string>, depth = 0): void {
  if (depth > 20 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, found, depth + 1);
    return;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    found.add(key);
    collectObjectKeys(nested, found, depth + 1);
  }
}

function isSensitivePiiToken(token: string | undefined): token is string {
  if (!token) return false;
  const trimmed = token.trim();
  if (!trimmed || trimmed.startsWith("unassigned-booklet-")) return false;
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  return hasCjk ? trimmed.length >= 2 : trimmed.length >= 4;
}

/**
 * Defense-in-depth guard ensuring no real student PII field names or sensitive
 * values from the local PII vault can leak into any external model payload or
 * public sanitized batch manifest.
 */
export function assertPayloadContainsNoPii(payload: unknown, entries: PiiMappingEntry[]): void {
  const keys = new Set<string>();
  collectObjectKeys(payload, keys);
  for (const forbidden of FORBIDDEN_PUBLIC_PII_KEYS) {
    if (keys.has(forbidden)) {
      throw new PiiLeakPreventionError(`检测到模型侧/对外载荷包含受禁 PII 字段「${forbidden}」，已阻断外发`);
    }
  }

  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  if (!serialized) return;

  for (const entry of entries) {
    const candidates: Array<{ field: string; value?: string }> = [
      { field: "studentName", value: entry.studentName },
      { field: "examNumber", value: entry.examNumber },
      { field: "realStudentId", value: entry.realStudentId }
    ];
    for (const candidate of candidates) {
      if (isSensitivePiiToken(candidate.value) && serialized.includes(candidate.value.trim())) {
        throw new PiiLeakPreventionError(
          `检测到对外载荷泄漏真实学生 PII（字段 ${candidate.field}），已阻断外部模型传输`
        );
      }
    }
  }
}
