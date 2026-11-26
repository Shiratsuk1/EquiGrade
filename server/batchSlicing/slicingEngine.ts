import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type {
  BatchSliceOutputFormat,
  BatchSlicingConfig,
  NormalizedRect,
  SanitizedSliceItem,
  SlicingBatchManifest
} from "../../shared/batchSlicingTypes.js";
import {
  assertPayloadContainsNoPii,
  BatchPiiAnonymizer,
  maskPiiRegionsOnImage
} from "../piiAnonymizer.js";
import {
  BatchSlicingValidationError,
  resolveCropPixelRect,
  validateBatchSlicingConfig
} from "./coordinateValidator.js";
import {
  extractPdfPageImageBuffer,
  inspectPdfPages,
  type InspectedPdfDocument,
  type PdfPageRasterizer
} from "./pdfPageExtractor.js";
import {
  persistSlicingBatchArtifacts,
  resolveBatchDirectory
} from "./batchStore.js";

export interface BatchImageSourceInput {
  kind: "image";
  originalName: string;
  mimeType: string;
  buffer?: Buffer;
  filePath?: string;
}

export interface BatchPdfSourceInput {
  kind: "pdf";
  originalName: string;
  buffer?: Buffer;
  filePath?: string;
}

export type BatchSourceInput = BatchImageSourceInput | BatchPdfSourceInput;

export interface ExecuteBatchSlicingInput {
  sources: BatchSourceInput[];
  config: BatchSlicingConfig;
  dataDir?: string;
  minCropPixels?: number;
  pdfRasterizer?: PdfPageRasterizer;
  onChunkProgress?: (progress: {
    chunkIndex: number;
    totalChunks: number;
    processedPages: number;
    totalPages: number;
    inFlightPages: number;
  }) => void;
}

interface PageSourceHandle {
  globalPageIndex: number;
  sourceName: string;
  loadImageBuffer: () => Promise<Buffer>;
}

function extensionForFormat(format: BatchSliceOutputFormat): string {
  if (format === "png") return ".png";
  if (format === "jpeg") return ".jpg";
  return ".webp";
}

function mimeTypeForFormat(format: BatchSliceOutputFormat): string {
  if (format === "png") return "image/png";
  if (format === "jpeg") return "image/jpeg";
  return "image/webp";
}

async function encodeSliceBuffer(
  cropPipeline: ReturnType<typeof sharp>,
  format: BatchSliceOutputFormat
): Promise<Buffer> {
  if (format === "png") {
    return cropPipeline.png({ compressionLevel: 6 }).toBuffer();
  }
  if (format === "jpeg") {
    return cropPipeline.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  }
  return cropPipeline.webp({ quality: 90 }).toBuffer();
}

async function loadSourceBuffer(source: { buffer?: Buffer; filePath?: string; originalName: string }): Promise<Buffer> {
  if (source.buffer) return source.buffer;
  if (source.filePath) return readFile(source.filePath);
  throw new BatchSlicingValidationError(`输入源「${source.originalName}」缺少文件内容`);
}

async function expandSourcesToPageHandles(
  sources: BatchSourceInput[],
  maxTotalPages: number,
  pdfRasterizer?: PdfPageRasterizer
): Promise<PageSourceHandle[]> {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new BatchSlicingValidationError("请至少上传 1 份答卷图片或整卷 PDF 文件");
  }

  const handles: PageSourceHandle[] = [];
  for (const source of sources) {
    if (source.kind === "image") {
      if (handles.length + 1 > maxTotalPages) {
        throw new BatchSlicingValidationError(
          `总页数超过当前批次上限（maxTotalPages=${maxTotalPages}），请调高配置上限或分批导入`
        );
      }
      const globalPageIndex = handles.length;
      handles.push({
        globalPageIndex,
        sourceName: source.originalName,
        loadImageBuffer: () => loadSourceBuffer(source)
      });
      continue;
    }

    if (source.kind === "pdf") {
      const pdfBuffer = await loadSourceBuffer(source);
      const inspected: InspectedPdfDocument = inspectPdfPages(pdfBuffer);
      if (handles.length + inspected.pageCount > maxTotalPages) {
        throw new BatchSlicingValidationError(
          `总页数（至少 ${handles.length + inspected.pageCount} 页）超过当前批次上限（maxTotalPages=${maxTotalPages}），请调高配置上限或分批导入`
        );
      }
      for (let localPage = 0; localPage < inspected.pageCount; localPage += 1) {
        const globalPageIndex = handles.length;
        const pageNum = localPage;
        handles.push({
          globalPageIndex,
          sourceName: `${source.originalName}#p${pageNum + 1}`,
          loadImageBuffer: () => extractPdfPageImageBuffer(pdfBuffer, inspected, pageNum, { pdfRasterizer })
        });
      }
      continue;
    }

    throw new BatchSlicingValidationError("存在不支持的输入源类型");
  }

  return handles;
}

/**
 * Bounded-memory chunked slicing & local PII anonymization pipeline.
 *
 * Processes arbitrarily large multi-page PDF / image exam batches (removing
 * the legacy 30-image cap) in fixed-size chunks with bounded concurrency,
 * applies physical PII masks BEFORE writing any model-ready slice, and keeps
 * the real student identity table strictly isolated inside an AES-256-GCM
 * encrypted local vault.
 */
export async function executeBatchSlicingJob(
  input: ExecuteBatchSlicingInput
): Promise<SlicingBatchManifest> {
  const createdAt = new Date().toISOString();
  const normalizedConfig = validateBatchSlicingConfig(input.config);
  const pageHandles = await expandSourcesToPageHandles(
    input.sources,
    normalizedConfig.maxTotalPages,
    input.pdfRasterizer
  );

  const totalSourcePages = pageHandles.length;
  if (totalSourcePages % normalizedConfig.pagesPerStudent !== 0) {
    throw new BatchSlicingValidationError(
      `总页数（${totalSourcePages}）不能被每生页数（pagesPerStudent=${normalizedConfig.pagesPerStudent}）整除，请检查是否有漏扫或多余空白页`
    );
  }

  const totalBooklets = totalSourcePages / normalizedConfig.pagesPerStudent;
  if (
    normalizedConfig.studentRoster
    && normalizedConfig.studentRoster.length > totalBooklets
  ) {
    throw new BatchSlicingValidationError(
      `学生名册条数（${normalizedConfig.studentRoster.length}）超过答卷份数（${totalBooklets}），请核对名册与页数映射`
    );
  }

  const batchId = randomUUID();
  const batchDir = resolveBatchDirectory(batchId, input.dataDir);
  if (!batchDir) {
    throw new BatchSlicingValidationError("无法初始化本地批次存储目录", 500);
  }
  const slicesDir = path.join(batchDir, "slices");
  await mkdir(slicesDir, { recursive: true });

  const anonymizer = new BatchPiiAnonymizer({
    batchId,
    totalBooklets,
    labelPrefix: normalizedConfig.anonymousLabelPrefix,
    shuffleAnonymousOrder: normalizedConfig.shuffleAnonymousOrder
  });

  // Pre-register every booklet so shuffled anonymous labels cover all booklets deterministically.
  const identityByBooklet = new Map<number, { anonymousId: string; anonymousLabel: string }>();
  for (let bookletIndex = 0; bookletIndex < totalBooklets; bookletIndex += 1) {
    const startPage = bookletIndex * normalizedConfig.pagesPerStudent;
    const endPage = startPage + normalizedConfig.pagesPerStudent - 1;
    const rosterEntry = normalizedConfig.studentRoster?.[bookletIndex];
    const identity = anonymizer.registerBooklet({
      bookletIndex,
      sourcePageRange: [startPage, endPage],
      studentPii: rosterEntry
        ? {
            ...rosterEntry,
            sourceFileName: rosterEntry.sourceFileName || pageHandles[startPage]?.sourceName
          }
        : {
            realStudentId: `unassigned-booklet-${String(bookletIndex + 1).padStart(4, "0")}`,
            sourceFileName: pageHandles[startPage]?.sourceName
          }
    });
    identityByBooklet.set(bookletIndex, {
      anonymousId: identity.anonymousId,
      anonymousLabel: identity.anonymousLabel
    });
  }

  const slicesByPage = new Map<number, SanitizedSliceItem[]>();
  const warnings: string[] = [];
  const totalChunks = Math.ceil(totalSourcePages / normalizedConfig.chunkSize);
  let inFlightPages = 0;
  let peakInFlightPages = 0;
  let processedPages = 0;

  const processSinglePage = async (handle: PageSourceHandle): Promise<void> => {
    inFlightPages += 1;
    if (inFlightPages > peakInFlightPages) {
      peakInFlightPages = inFlightPages;
    }
    try {
      const bookletIndex = Math.floor(handle.globalPageIndex / normalizedConfig.pagesPerStudent);
      const pageOffset = handle.globalPageIndex % normalizedConfig.pagesPerStudent;
      const identity = identityByBooklet.get(bookletIndex)!;

      // Determine all target slices on this pageOffset before decoding.
      const targets: Array<{
        questionId: string;
        questionLabel: string;
        rect: NormalizedRect;
        localPiiMaskRegions?: typeof normalizedConfig.regions[number]["localPiiMaskRegions"];
      }> = normalizedConfig.mode === "region_boxes"
        ? normalizedConfig.regions
            .filter((r) => r.pageOffset === pageOffset)
            .map((r) => ({
              questionId: r.questionId,
              questionLabel: r.questionLabel,
              rect: r.rect,
              localPiiMaskRegions: r.localPiiMaskRegions
            }))
        : normalizedConfig.pageMappings
            .filter((m) => m.pageOffset === pageOffset)
            .map((m) => ({
              questionId: m.questionId,
              questionLabel: m.questionLabel,
              rect: [0, 0, 1, 1] as NormalizedRect
            }));

      if (targets.length === 0) {
        slicesByPage.set(handle.globalPageIndex, []);
        return;
      }

      const rawPageBuffer = await handle.loadImageBuffer();
      // Step 1: Normalize orientation & physically mask page-level PII zones BEFORE cropping.
      const maskedPage = await maskPiiRegionsOnImage({
        imageBuffer: rawPageBuffer,
        piiMask: normalizedConfig.piiMask,
        pageOffset,
        outputFormat: "raw"
      });

      const pageSlices: SanitizedSliceItem[] = [];
      for (const target of targets) {
        const cropPixelRect = resolveCropPixelRect(
          target.rect,
          maskedPage.width,
          maskedPage.height,
          {
            label: `第 ${handle.globalPageIndex + 1} 页题目「${target.questionLabel}」`,
            minCropPixels: input.minCropPixels
          }
        );

        let cropBuffer: Buffer;
        let finalWidth = cropPixelRect.width;
        let finalHeight = cropPixelRect.height;

        if (target.localPiiMaskRegions?.length) {
          const croppedPng = await sharp(maskedPage.buffer, {
            raw: { width: maskedPage.width, height: maskedPage.height, channels: 3 }
          })
            .extract(cropPixelRect)
            .png({ compressionLevel: 2 })
            .toBuffer();

          const localMasked = await maskPiiRegionsOnImage({
            imageBuffer: croppedPng,
            piiMask: {
              enabled: true,
              regions: target.localPiiMaskRegions,
              fillColor: normalizedConfig.piiMask.fillColor
            },
            outputFormat: normalizedConfig.outputFormat
          });
          cropBuffer = localMasked.buffer;
          finalWidth = localMasked.width;
          finalHeight = localMasked.height;
        } else {
          const cropPipeline = sharp(maskedPage.buffer, {
            raw: { width: maskedPage.width, height: maskedPage.height, channels: 3 }
          }).extract(cropPixelRect);
          cropBuffer = await encodeSliceBuffer(cropPipeline, normalizedConfig.outputFormat);
        }

        const sliceId = randomUUID();
        const fileName = `slice-${sliceId}${extensionForFormat(normalizedConfig.outputFormat)}`;
        await writeFile(path.join(slicesDir, fileName), cropBuffer);

        const sha256 = createHash("sha256").update(cropBuffer).digest("hex");
        pageSlices.push({
          sliceId,
          batchId,
          anonymousId: identity.anonymousId,
          anonymousLabel: identity.anonymousLabel,
          questionId: target.questionId,
          questionLabel: target.questionLabel,
          sourcePageIndex: handle.globalPageIndex,
          pageOffset,
          cropNormalizedRect: [...target.rect] as NormalizedRect,
          cropPixelRect,
          appliedPiiMaskRects: maskedPage.appliedRects,
          width: finalWidth,
          height: finalHeight,
          mimeType: mimeTypeForFormat(normalizedConfig.outputFormat),
          bytes: cropBuffer.length,
          sha256,
          fileName,
          assetUrl: `/api/batch-slicing/batches/${batchId}/assets/${fileName}`
        });
      }

      slicesByPage.set(handle.globalPageIndex, pageSlices);
    } finally {
      inFlightPages -= 1;
      processedPages += 1;
    }
  };

  try {
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const start = chunkIndex * normalizedConfig.chunkSize;
      const chunkHandles = pageHandles.slice(start, start + normalizedConfig.chunkSize);

      // Bounded concurrency pool inside each chunk so peak in-flight memory <= maxConcurrency.
      let nextIdx = 0;
      const workerCount = Math.min(normalizedConfig.maxConcurrency, chunkHandles.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (nextIdx < chunkHandles.length) {
          const current = chunkHandles[nextIdx]!;
          nextIdx += 1;
          await processSinglePage(current);
        }
      });
      await Promise.all(workers);

      input.onChunkProgress?.({
        chunkIndex,
        totalChunks,
        processedPages,
        totalPages: totalSourcePages,
        inFlightPages
      });
    }

    const orderedSlices: SanitizedSliceItem[] = [];
    for (let pageIdx = 0; pageIdx < totalSourcePages; pageIdx += 1) {
      const items = slicesByPage.get(pageIdx);
      if (items?.length) orderedSlices.push(...items);
    }

    if (orderedSlices.length === 0) {
      warnings.push("当前模板配置未命中任何需要裁切的页面区域，输出切片为空");
    }

    const questionIds = [...new Set(orderedSlices.map((s) => s.questionId))];
    const manifest: SlicingBatchManifest = {
      batchId,
      templateName: normalizedConfig.templateName,
      mode: normalizedConfig.mode,
      status: "completed",
      createdAt,
      completedAt: new Date().toISOString(),
      pagesPerStudent: normalizedConfig.pagesPerStudent,
      totalSourcePages,
      totalBooklets,
      totalSlices: orderedSlices.length,
      chunkSize: normalizedConfig.chunkSize,
      chunksProcessed: totalChunks,
      maxConcurrency: normalizedConfig.maxConcurrency,
      maxTotalPages: normalizedConfig.maxTotalPages,
      peakInFlightPages,
      outputFormat: normalizedConfig.outputFormat,
      piiMaskEnabled: normalizedConfig.piiMask.enabled,
      piiVaultEncrypted: true,
      questionIds,
      warnings,
      slices: orderedSlices
    };

    const piiEntries = anonymizer.getEntries();
    // Strict defense-in-depth invariant: sanitized manifest must contain zero real PII.
    assertPayloadContainsNoPii(manifest, piiEntries);

    await persistSlicingBatchArtifacts({
      manifest,
      piiEntries,
      dataDir: input.dataDir
    });

    return manifest;
  } catch (error) {
    await rm(batchDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
