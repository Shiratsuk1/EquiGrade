import { afterEach, describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import {
  BatchSlicingValidationError,
  createBatchSlicingRouter,
  dryRunValidateTemplateGeometry,
  executeBatchSlicingJob,
  extractPdfPageImageBuffer,
  inspectPdfPages
} from "./index.js";
import type { BatchSlicingConfig } from "../../shared/batchSlicingTypes.js";

/**
 * Constructs a real, standards-compliant multi-page scanned PDF containing
 * embedded raster image pages (/DCTDecode JPEG or /FlateDecode RGB).
 */
async function buildScannedPdf(
  pages: Array<{
    width: number;
    height: number;
    encoding: "jpeg" | "flate_rgb";
    paint: (rawRgb: Buffer, width: number, height: number) => void;
  }>
): Promise<Buffer> {
  const objects: Array<{ id: number; body: Buffer }> = [];
  // Object 1: Catalog, Object 2: Pages
  const pageIds: number[] = [];
  let nextId = 3;

  for (const page of pages) {
    const rawRgb = Buffer.alloc(page.width * page.height * 3, 255);
    page.paint(rawRgb, page.width, page.height);

    const imgId = nextId++;
    const contentId = nextId++;
    const pageId = nextId++;
    pageIds.push(pageId);

    let imgObjBody: Buffer;
    if (page.encoding === "jpeg") {
      const jpegBuf = await sharp(rawRgb, {
        raw: { width: page.width, height: page.height, channels: 3 }
      })
        .jpeg({ quality: 96 })
        .toBuffer();
      imgObjBody = Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBuf.length} >>\nstream\n`,
          "latin1"
        ),
        jpegBuf,
        Buffer.from("\nendstream", "latin1")
      ]);
    } else {
      const deflated = deflateSync(rawRgb);
      imgObjBody = Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`,
          "latin1"
        ),
        deflated,
        Buffer.from("\nendstream", "latin1")
      ]);
    }
    objects.push({ id: imgId, body: imgObjBody });

    const drawStream = Buffer.from(`q ${page.width} 0 0 ${page.height} 0 0 cm /Im0 Do Q`, "latin1");
    objects.push({
      id: contentId,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${drawStream.length} >>\nstream\n`, "latin1"),
        drawStream,
        Buffer.from("\nendstream", "latin1")
      ])
    });

    objects.push({
      id: pageId,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
        "latin1"
      )
    });
  }

  const allObjects: Array<{ id: number; body: Buffer }> = [
    { id: 1, body: Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1") },
    {
      id: 2,
      body: Buffer.from(
        `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
        "latin1"
      )
    },
    ...objects
  ];

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const offsets: number[] = [0];
  let currentOffset = parts[0]!.length;

  for (const obj of allObjects) {
    offsets[obj.id] = currentOffset;
    const header = Buffer.from(`${obj.id} 0 obj\n`, "latin1");
    const footer = Buffer.from("\nendobj\n", "latin1");
    parts.push(header, obj.body, footer);
    currentOffset += header.length + obj.body.length + footer.length;
  }

  const xrefOffset = currentOffset;
  let xref = `xref\n0 ${allObjects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= allObjects.length; i += 1) {
    xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${allObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(Buffer.from(xref + trailer, "latin1"));
  return Buffer.concat(parts);
}

function paintBlock(
  rawRgb: Buffer,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number
): void {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * width + x) * 3;
      rawRgb[idx] = r;
      rawRgb[idx + 1] = g;
      rawRgb[idx + 2] = b;
    }
  }
}

async function createSolidPng(width: number, height: number, color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color }
  }).png().toBuffer();
}

describe("batchSlicing engine & coordinate validation", () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("validates multi-page region coordinates and rejects out-of-bounds, duplicate, or tiny crops", () => {
    const validConfig: BatchSlicingConfig = {
      templateName: "高三物理周测 A 卷",
      mode: "region_boxes",
      pagesPerStudent: 2,
      piiMask: { enabled: true, headerMaskRatio: 0.12 },
      regions: [
        { questionId: "Q13", questionLabel: "第13题", pageOffset: 0, rect: [0.05, 0.12, 0.9, 0.4] },
        { questionId: "Q14", questionLabel: "第14题", pageOffset: 0, rect: [0.05, 0.54, 0.9, 0.42] },
        { questionId: "Q15", questionLabel: "第15题", pageOffset: 1, rect: [0.05, 0.08, 0.9, 0.85] }
      ]
    };

    const result = dryRunValidateTemplateGeometry({
      config: validConfig,
      imageWidth: 1000,
      imageHeight: 1400
    });
    expect(result.valid).toBe(true);
    expect(result.resolvedRegions).toHaveLength(3);
    expect(result.resolvedRegions[0]?.pixelRect).toEqual({ left: 50, top: 168, width: 900, height: 560 });

    // Out-of-bounds x + w > 1
    expect(() =>
      dryRunValidateTemplateGeometry({
        config: {
          ...validConfig,
          regions: [{ questionId: "Q13", questionLabel: "越界题", pageOffset: 0, rect: [0.6, 0.1, 0.5, 0.4] }]
        },
        imageWidth: 1000,
        imageHeight: 1400
      })
    ).toThrow(BatchSlicingValidationError);

    // pageOffset >= pagesPerStudent
    expect(() =>
      dryRunValidateTemplateGeometry({
        config: {
          ...validConfig,
          regions: [{ questionId: "Q16", questionLabel: "越页题", pageOffset: 2, rect: [0.1, 0.1, 0.5, 0.4] }]
        },
        imageWidth: 1000,
        imageHeight: 1400
      })
    ).toThrow("pageOffset");

    // Duplicate questionId on the same pageOffset
    expect(() =>
      dryRunValidateTemplateGeometry({
        config: {
          ...validConfig,
          regions: [
            { questionId: "Q13", questionLabel: "重复A", pageOffset: 0, rect: [0.05, 0.1, 0.4, 0.3] },
            { questionId: "Q13", questionLabel: "重复B", pageOffset: 0, rect: [0.5, 0.1, 0.4, 0.3] }
          ]
        },
        imageWidth: 1000,
        imageHeight: 1400
      })
    ).toThrow("重复的 questionId");

    // Degenerate crop smaller than minCropPixels
    expect(() =>
      dryRunValidateTemplateGeometry({
        config: {
          ...validConfig,
          regions: [{ questionId: "Q13", questionLabel: "过小题", pageOffset: 0, rect: [0.1, 0.1, 0.01, 0.01] }]
        },
        imageWidth: 1000,
        imageHeight: 1000,
        minCropPixels: 20
      })
    ).toThrow("裁切像素过小");
  });

  it("extracts multi-page scanned PDFs (both JPEG DCTDecode and RGB FlateDecode) in page order and rejects encrypted/corrupted PDFs", async () => {
    const pdfBuf = await buildScannedPdf([
      {
        width: 160,
        height: 200,
        encoding: "flate_rgb",
        paint: (raw, w) => paintBlock(raw, w, 10, 10, 150, 190, 20, 180, 40)
      },
      {
        width: 160,
        height: 200,
        encoding: "jpeg",
        paint: (raw, w) => paintBlock(raw, w, 10, 10, 150, 190, 20, 40, 210)
      }
    ]);

    const inspected = inspectPdfPages(pdfBuf);
    expect(inspected.pageCount).toBe(2);

    const page0Buf = await extractPdfPageImageBuffer(pdfBuf, inspected, 0);
    const page1Buf = await extractPdfPageImageBuffer(pdfBuf, inspected, 1);

    const p0 = await sharp(page0Buf).raw().toBuffer({ resolveWithObject: true });
    const p1 = await sharp(page1Buf).raw().toBuffer({ resolveWithObject: true });
    const center0 = (100 * p0.info.width + 80) * p0.info.channels;
    const center1 = (100 * p1.info.width + 80) * p1.info.channels;
    expect(p0.data[center0 + 1]!).toBeGreaterThan(150); // green page 0
    expect(p1.data[center1 + 2]!).toBeGreaterThan(150); // blue page 1

    // Encrypted PDF must fail clearly
    const fakeEncrypted = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF", "latin1");
    expect(() => inspectPdfPages(fakeEncrypted)).toThrow("加密或受密码保护");

    // Non-PDF garbage must fail clearly
    expect(() => inspectPdfPages(Buffer.from("not-a-pdf-at-all-1234567890"))).toThrow("不是有效的 PDF");
  });

  it("slices a multi-student 2-page scanned PDF, masks header PII BEFORE cropping, and isolates real PII into encrypted vault", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-batch-pdf-"));

    // 2 students x 2 pages = 4-page PDF
    const pdfBuf = await buildScannedPdf([
      // Student 0 Page 0: red header PII (y: 0..29), green Q13 body (y: 60..110), blue Q14 body (y: 140..190)
      {
        width: 200,
        height: 200,
        encoding: "flate_rgb",
        paint: (raw, w) => {
          paintBlock(raw, w, 0, 0, 200, 30, 220, 20, 20);
          paintBlock(raw, w, 20, 60, 180, 110, 20, 180, 40);
          paintBlock(raw, w, 20, 140, 180, 190, 20, 50, 210);
        }
      },
      // Student 0 Page 1: purple Q15 body
      {
        width: 200,
        height: 200,
        encoding: "flate_rgb",
        paint: (raw, w) => {
          paintBlock(raw, w, 0, 0, 200, 30, 220, 20, 20);
          paintBlock(raw, w, 20, 50, 180, 180, 150, 30, 180);
        }
      },
      // Student 1 Page 0
      {
        width: 200,
        height: 200,
        encoding: "flate_rgb",
        paint: (raw, w) => {
          paintBlock(raw, w, 0, 0, 200, 30, 220, 20, 20);
          paintBlock(raw, w, 20, 60, 180, 110, 20, 180, 40);
          paintBlock(raw, w, 20, 140, 180, 190, 20, 50, 210);
        }
      },
      // Student 1 Page 1
      {
        width: 200,
        height: 200,
        encoding: "flate_rgb",
        paint: (raw, w) => {
          paintBlock(raw, w, 0, 0, 200, 30, 220, 20, 20);
          paintBlock(raw, w, 20, 50, 180, 180, 150, 30, 180);
        }
      }
    ]);

    const manifest = await executeBatchSlicingJob({
      sources: [{ kind: "pdf", originalName: "周测整卷_高三一班.pdf", buffer: pdfBuf }],
      config: {
        templateName: "物理周测多页切题",
        mode: "region_boxes",
        pagesPerStudent: 2,
        outputFormat: "png",
        shuffleAnonymousOrder: false,
        piiMask: {
          enabled: true,
          headerMaskRatio: 0.15, // masks y: 0..29 completely
          fillColor: { r: 255, g: 255, b: 255 }
        },
        regions: [
          // Intentionally starts at y=0.05 (overlapping the red header strip!) to verify PII masking happens BEFORE cropping
          { questionId: "Q13", questionLabel: "第13题", pageOffset: 0, rect: [0.05, 0.05, 0.9, 0.55] },
          { questionId: "Q14", questionLabel: "第14题", pageOffset: 0, rect: [0.05, 0.65, 0.9, 0.35] },
          { questionId: "Q15", questionLabel: "第15题", pageOffset: 1, rect: [0.05, 0.10, 0.9, 0.85] }
        ],
        studentRoster: [
          { realStudentId: "20260001", studentName: "陈景润", examNumber: "EXAM-9001", className: "高三(1)班" },
          { realStudentId: "20260002", studentName: "华罗庚", examNumber: "EXAM-9002", className: "高三(1)班" }
        ]
      },
      dataDir: tempDir
    });

    expect(manifest.totalSourcePages).toBe(4);
    expect(manifest.totalBooklets).toBe(2);
    expect(manifest.totalSlices).toBe(6);
    expect(manifest.piiMaskEnabled).toBe(true);
    expect(manifest.piiVaultEncrypted).toBe(true);
    expect(manifest.questionIds).toEqual(["Q13", "Q14", "Q15"]);

    // Verify sanitized manifest on disk contains ZERO real PII.
    const batchJsonText = await readFile(
      path.join(tempDir, "batch-slicing", manifest.batchId, "batch.json"),
      "utf8"
    );
    expect(batchJsonText).not.toContain("陈景润");
    expect(batchJsonText).not.toContain("华罗庚");
    expect(batchJsonText).not.toContain("EXAM-9001");
    expect(batchJsonText).not.toContain("20260001");

    // Verify Q13 slice pixels: top overlap rows (y=0..15 inside crop = y=10..25 on page) MUST be pure white (red header erased!),
    // while green answer body (y=60 inside crop = y=70 on page) MUST still be green!
    const q13Slice = manifest.slices.find((s) => s.questionId === "Q13")!;
    const q13Path = path.join(tempDir, "batch-slicing", manifest.batchId, "slices", q13Slice.fileName);
    const q13Decoded = await sharp(await readFile(q13Path)).raw().toBuffer({ resolveWithObject: true });
    const q13Pixel = (x: number, y: number) => {
      const idx = (y * q13Decoded.info.width + x) * q13Decoded.info.channels;
      return [q13Decoded.data[idx]!, q13Decoded.data[idx + 1]!, q13Decoded.data[idx + 2]!] as const;
    };
    expect(q13Pixel(80, 5)).toEqual([255, 255, 255]); // red PII header completely erased before cropping
    expect(q13Pixel(80, 65)).toEqual([20, 180, 40]);  // student green answer ink intact
  });

  it("removes the legacy 30-image cap by processing 42 pages in bounded chunks with bounded peak concurrency", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-batch-42-"));
    const sampleImg = await createSolidPng(80, 80, { r: 230, g: 240, b: 250 });

    const sources = Array.from({ length: 42 }, (_, idx) => ({
      kind: "image" as const,
      originalName: `scan-${String(idx + 1).padStart(3, "0")}.png`,
      mimeType: "image/png",
      buffer: sampleImg
    }));

    const chunkProgressEvents: Array<{ chunkIndex: number; processedPages: number }> = [];
    const manifest = await executeBatchSlicingJob({
      sources,
      config: {
        templateName: "大批量 42 份周测（解除 30 张上限）",
        mode: "page_mapping",
        pagesPerStudent: 1,
        chunkSize: 10,
        maxConcurrency: 2,
        maxTotalPages: 100,
        outputFormat: "webp",
        piiMask: { enabled: true, headerMaskRatio: 0.1 }
      },
      dataDir: tempDir,
      onChunkProgress: (p) => {
        chunkProgressEvents.push({ chunkIndex: p.chunkIndex, processedPages: p.processedPages });
      }
    });

    expect(manifest.totalSourcePages).toBe(42);
    expect(manifest.totalBooklets).toBe(42);
    expect(manifest.totalSlices).toBe(42);
    expect(manifest.chunksProcessed).toBe(5);
    expect(manifest.peakInFlightPages).toBeLessThanOrEqual(2);
    expect(manifest.peakInFlightPages).toBeGreaterThanOrEqual(1);
    expect(chunkProgressEvents).toHaveLength(5);
    expect(chunkProgressEvents[4]?.processedPages).toBe(42);

    // Enforcing maxTotalPages rejects cleanly before running
    await expect(
      executeBatchSlicingJob({
        sources,
        config: {
          templateName: "超限批次",
          mode: "page_mapping",
          pagesPerStudent: 1,
          maxTotalPages: 35,
          piiMask: { enabled: false }
        },
        dataDir: tempDir
      })
    ).rejects.toThrow("超过当前批次上限");

    // Non-divisible pagesPerStudent rejects cleanly
    await expect(
      executeBatchSlicingJob({
        sources: sources.slice(0, 5),
        config: {
          templateName: "缺页检测",
          mode: "page_mapping",
          pagesPerStudent: 2,
          piiMask: { enabled: false }
        },
        dataDir: tempDir
      })
    ).rejects.toThrow("不能被每生页数");
  });
});

describe("batchSlicing Express HTTP router", () => {
  let tempDir: string | undefined;
  let closeServer: (() => Promise<void>) | undefined;

  afterEach(async () => {
    if (closeServer) {
      await closeServer();
      closeServer = undefined;
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  async function startTestApp(dataDir: string): Promise<string> {
    const app = express();
    app.use(express.json({ limit: "5mb" }));
    app.use("/api/batch-slicing", createBatchSlicingRouter({ dataDir }));
    const server = await new Promise<import("node:http").Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  it("supports template dry-run validation, multipart PDF upload, paginated slice retrieval, asset streaming, local PII lookup, backfill, and deletion", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-router-"));
    const baseUrl = await startTestApp(tempDir);

    // 1. Validate template endpoint (valid + invalid)
    const validRes = await fetch(`${baseUrl}/api/batch-slicing/validate-template`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageWidth: 1000,
        imageHeight: 1400,
        config: {
          templateName: "路由校验测试",
          mode: "region_boxes",
          pagesPerStudent: 1,
          piiMask: { enabled: true, headerMaskRatio: 0.1 },
          regions: [{ questionId: "Q1", questionLabel: "第1题", pageOffset: 0, rect: [0.05, 0.12, 0.9, 0.8] }]
        }
      })
    });
    expect(validRes.status).toBe(200);
    const validJson = await validRes.json() as { valid: boolean; resolvedRegions: Array<{ pixelRect: { width: number } }> };
    expect(validJson.valid).toBe(true);
    expect(validJson.resolvedRegions[0]?.pixelRect.width).toBe(900);

    const invalidRes = await fetch(`${baseUrl}/api/batch-slicing/validate-template`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageWidth: 1000,
        imageHeight: 1400,
        config: {
          templateName: "越界测试",
          mode: "region_boxes",
          pagesPerStudent: 1,
          piiMask: { enabled: true },
          regions: [{ questionId: "Q1", questionLabel: "越界", pageOffset: 0, rect: [0.8, 0.1, 0.5, 0.5] }]
        }
      })
    });
    expect(invalidRes.status).toBe(400);

    // 2. Upload 2-page PDF with real student roster via multipart FormData
    const pdfBuf = await buildScannedPdf([
      {
        width: 200,
        height: 240,
        encoding: "flate_rgb",
        paint: (raw, w) => paintBlock(raw, w, 0, 0, 200, 30, 200, 10, 10)
      },
      {
        width: 200,
        height: 240,
        encoding: "jpeg",
        paint: (raw, w) => paintBlock(raw, w, 0, 0, 200, 30, 200, 10, 10)
      }
    ]);

    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(pdfBuf)], { type: "application/pdf" }), "weekly-exam.pdf");
    form.append("config", JSON.stringify({
      templateName: "高二电磁学周测",
      mode: "region_boxes",
      pagesPerStudent: 1,
      piiMask: { enabled: true, headerMaskRatio: 0.15 },
      regions: [
        { questionId: "Q11", questionLabel: "第11题", pageOffset: 0, rect: [0.05, 0.15, 0.9, 0.4] },
        { questionId: "Q12", questionLabel: "第12题", pageOffset: 0, rect: [0.05, 0.58, 0.9, 0.38] }
      ],
      studentRoster: [
        { realStudentId: "S-101", studentName: "林致远", examNumber: "20269901", className: "高二(3)班" },
        { realStudentId: "S-102", studentName: "苏清晏", examNumber: "20269902", className: "高二(3)班" }
      ]
    }));

    const createRes = await fetch(`${baseUrl}/api/batch-slicing/batches`, {
      method: "POST",
      body: form
    });
    expect(createRes.status).toBe(201);
    const createText = await createRes.text();
    // Response manifest must never leak real student names or exam numbers.
    expect(createText).not.toContain("林致远");
    expect(createText).not.toContain("苏清晏");
    expect(createText).not.toContain("20269901");
    const created = JSON.parse(createText) as {
      batchId: string;
      totalSlices: number;
      slices: Array<{ anonymousId: string; anonymousLabel: string; questionId: string; assetUrl: string }>;
    };
    expect(created.totalSlices).toBe(4);

    // 3. List & paginated slice query filtered by questionId
    const listRes = await fetch(`${baseUrl}/api/batch-slicing/batches`);
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json() as { batches: Array<{ batchId: string }>; total: number };
    expect(listJson.total).toBe(1);
    expect(listJson.batches[0]?.batchId).toBe(created.batchId);

    const slicesRes = await fetch(
      `${baseUrl}/api/batch-slicing/batches/${created.batchId}/slices?questionId=Q11&offset=0&limit=1`
    );
    expect(slicesRes.status).toBe(200);
    const slicesJson = await slicesRes.json() as { total: number; slices: Array<{ questionId: string }> };
    expect(slicesJson.total).toBe(2);
    expect(slicesJson.slices).toHaveLength(1);
    expect(slicesJson.slices[0]?.questionId).toBe("Q11");

    // 4. Asset streaming + path traversal protection
    const assetRes = await fetch(`${baseUrl}${created.slices[0]!.assetUrl}`);
    expect(assetRes.status).toBe(200);
    const assetBytes = Buffer.from(await assetRes.arrayBuffer());
    expect(assetBytes.length).toBeGreaterThan(20);

    const traversalRes = await fetch(`${baseUrl}/api/batch-slicing/batches/${created.batchId}/assets/..%2Fpii-vault.enc.json`);
    expect(traversalRes.status).toBe(404);

    // 5. Local-only PII mapping lookup
    const piiRes = await fetch(`${baseUrl}/api/batch-slicing/batches/${created.batchId}/pii-mapping`);
    expect(piiRes.status).toBe(200);
    expect(piiRes.headers.get("cache-control")).toContain("no-store");
    const piiJson = await piiRes.json() as {
      localOnly: boolean;
      entries: Array<{ anonymousId: string; studentName: string; examNumber: string }>;
    };
    expect(piiJson.localOnly).toBe(true);
    expect(piiJson.entries.map((e) => e.studentName).sort()).toEqual(["林致远", "苏清晏"].sort());

    // 6. Local-only grading result backfill
    const firstSlice = created.slices[0]!;
    const backfillRes = await fetch(`${baseUrl}/api/batch-slicing/batches/${created.batchId}/backfill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        results: [
          { anonymousId: firstSlice.anonymousId, questionId: "Q11", score: 9.5, maxScore: 10 }
        ]
      })
    });
    expect(backfillRes.status).toBe(200);
    expect(backfillRes.headers.get("cache-control")).toContain("no-store");
    const backfillJson = await backfillRes.json() as {
      matchedCount: number;
      results: Array<{ matched: boolean; score: number; realPii?: { studentName?: string } }>;
    };
    expect(backfillJson.matchedCount).toBe(1);
    expect(backfillJson.results[0]?.matched).toBe(true);
    expect(["林致远", "苏清晏"]).toContain(backfillJson.results[0]?.realPii?.studentName);

    // 7. Delete batch removes both manifest and encrypted vault
    const deleteRes = await fetch(`${baseUrl}/api/batch-slicing/batches/${created.batchId}`, {
      method: "DELETE"
    });
    expect(deleteRes.status).toBe(204);

    const afterDeleteRes = await fetch(`${baseUrl}/api/batch-slicing/batches/${created.batchId}`);
    expect(afterDeleteRes.status).toBe(404);
    const afterDeletePiiRes = await fetch(`${baseUrl}/api/batch-slicing/batches/${created.batchId}/pii-mapping`);
    expect(afterDeletePiiRes.status).toBe(404);
  });
});
