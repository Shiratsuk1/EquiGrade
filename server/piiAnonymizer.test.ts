import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  assertPayloadContainsNoPii,
  backfillResultsWithPii,
  BatchPiiAnonymizer,
  loadEncryptedPiiVault,
  maskPiiRegionsOnImage,
  PiiAnonymizerError,
  PiiLeakPreventionError,
  queryPiiVault,
  saveEncryptedPiiVault
} from "./piiAnonymizer.js";

async function createSyntheticExamPageWithPii(width = 200, height = 300): Promise<Buffer> {
  // White page background
  const raw = Buffer.alloc(width * height * 3, 255);

  const paintRect = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const idx = (y * width + x) * 3;
        raw[idx] = r;
        raw[idx + 1] = g;
        raw[idx + 2] = b;
      }
    }
  };

  // Simulated student name + exam number in top header (y: 6..30, x: 10..120) -> pure red
  paintRect(10, 6, 120, 30, 200, 20, 20);
  // Simulated QR code in top-right (y: 40..85, x: 150..195) -> pure black
  paintRect(150, 40, 195, 85, 10, 10, 10);
  // Simulated student physics answer body (y: 120..260, x: 20..180) -> pure blue
  paintRect(20, 120, 180, 260, 15, 45, 210);

  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

describe("piiAnonymizer", () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("physically erases header name bar and custom QR box pixels while preserving answer ink", async () => {
    const pageBuf = await createSyntheticExamPageWithPii(200, 300);

    const masked = await maskPiiRegionsOnImage({
      imageBuffer: pageBuf,
      piiMask: {
        enabled: true,
        headerMaskRatio: 0.12, // top 36px (y: 0..35)
        regions: [
          {
            id: "qr-code",
            label: "右上角二维码",
            rect: [0.72, 0.12, 0.28, 0.18] // x: 144..200, y: 36..90
          }
        ],
        fillColor: { r: 255, g: 255, b: 255 }
      },
      outputFormat: "png"
    });

    expect(masked.width).toBe(200);
    expect(masked.height).toBe(300);
    expect(masked.appliedRects).toHaveLength(2);
    expect(masked.maskedPixelCount).toBeGreaterThan(200 * 36);

    const { data, info } = await sharp(masked.buffer).raw().toBuffer({ resolveWithObject: true });
    const pixelAt = (x: number, y: number) => {
      const idx = (y * info.width + x) * info.channels;
      return [data[idx]!, data[idx + 1]!, data[idx + 2]!] as const;
    };

    // Every single pixel inside header strip (y: 0..35) must be solid white (255,255,255)
    for (let y = 0; y < 36; y += 1) {
      for (let x = 0; x < 200; x += 1) {
        expect(pixelAt(x, y)).toEqual([255, 255, 255]);
      }
    }

    // Every single pixel inside custom QR mask (x: 150..194, y: 40..84) must be solid white
    for (let y = 40; y < 85; y += 1) {
      for (let x = 150; x < 195; x += 1) {
        expect(pixelAt(x, y)).toEqual([255, 255, 255]);
      }
    }

    // Student answer ink in unmasked body must remain untouched (15, 45, 210)
    expect(pixelAt(100, 180)).toEqual([15, 45, 210]);
  });

  it("supports custom solid mask fill color and auto-orients EXIF-rotated scans before masking", async () => {
    // Raw 300x200 image with EXIF orientation 6 (90 deg CW -> visual 200x300).
    // Visual top strip corresponds to raw x in [0..35] before rotation.
    const raw = Buffer.alloc(300 * 200 * 3, 255);
    for (let y = 0; y < 200; y += 1) {
      for (let x = 0; x < 30; x += 1) {
        const idx = (y * 300 + x) * 3;
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
      }
    }
    const rotatedJpeg = await sharp(raw, { raw: { width: 300, height: 200, channels: 3 } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 95 })
      .toBuffer();

    const masked = await maskPiiRegionsOnImage({
      imageBuffer: rotatedJpeg,
      piiMask: {
        enabled: true,
        headerMaskRatio: 0.15,
        fillColor: { r: 240, g: 240, b: 240 }
      },
      outputFormat: "png"
    });

    expect(masked.width).toBe(200);
    expect(masked.height).toBe(300);

    // Output metadata must be stripped (no EXIF orientation left over)
    const outMeta = await sharp(masked.buffer).metadata();
    expect(outMeta.orientation).toBeUndefined();

    const { data, info } = await sharp(masked.buffer).raw().toBuffer({ resolveWithObject: true });
    // Top-middle pixel (x=100, y=10) in visual orientation must equal fillColor (240,240,240)
    const idx = (10 * info.width + 100) * info.channels;
    expect([data[idx], data[idx + 1], data[idx + 2]]).toEqual([240, 240, 240]);
  });

  it("rejects out-of-bounds PII mask coordinates and invalid headerMaskRatio", async () => {
    const img = await createSyntheticExamPageWithPii(100, 100);
    await expect(
      maskPiiRegionsOnImage({
        imageBuffer: img,
        piiMask: { enabled: true, headerMaskRatio: 0.75 }
      })
    ).rejects.toThrow(PiiAnonymizerError);

    await expect(
      maskPiiRegionsOnImage({
        imageBuffer: img,
        piiMask: {
          enabled: true,
          regions: [{ id: "bad", label: "越界遮罩", rect: [0.8, 0.1, 0.3, 0.2] }]
        }
      })
    ).rejects.toThrow(PiiAnonymizerError);
  });

  it("encrypts local PII mapping vault on disk, supports bidirectional lookup & backfill, and blocks PII leaks", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-pii-vault-"));
    const batchId = "11111111-2222-4333-8444-555555555555";
    const anonymizer = new BatchPiiAnonymizer({
      batchId,
      totalBooklets: 3,
      labelPrefix: "样本",
      shuffleAnonymousOrder: true
    });

    const id1 = anonymizer.registerBooklet({
      bookletIndex: 0,
      sourcePageRange: [0, 1],
      studentPii: {
        realStudentId: "STU-2026-001",
        studentName: "张明远",
        examNumber: "2026010101",
        className: "高三(1)班"
      }
    });
    const id2 = anonymizer.registerBooklet({
      bookletIndex: 1,
      sourcePageRange: [2, 3],
      studentPii: {
        realStudentId: "STU-2026-002",
        studentName: "李思涵",
        examNumber: "2026010102",
        className: "高三(1)班"
      }
    });
    const id3 = anonymizer.registerBooklet({
      bookletIndex: 2,
      sourcePageRange: [4, 5],
      studentPii: {
        realStudentId: "STU-2026-003",
        studentName: "王知行",
        examNumber: "2026010103",
        className: "高三(2)班"
      }
    });

    expect(id1.anonymousId).toMatch(/^anon-[0-9a-f]{16}$/);
    expect(new Set([id1.anonymousId, id2.anonymousId, id3.anonymousId]).size).toBe(3);
    expect(new Set([id1.anonymousLabel, id2.anonymousLabel, id3.anonymousLabel])).toEqual(
      new Set(["样本 #001", "样本 #002", "样本 #003"])
    );

    const vaultPath = path.join(tempDir, "pii-vault.enc.json");
    const entries = anonymizer.getEntries();
    await saveEncryptedPiiVault({
      vaultPath,
      batchId,
      entries,
      dataDir: tempDir
    });

    // Disk file must be encrypted (zero plaintext student names/IDs/exam numbers).
    const rawVaultText = await readFile(vaultPath, "utf8");
    expect(rawVaultText).not.toContain("张明远");
    expect(rawVaultText).not.toContain("李思涵");
    expect(rawVaultText).not.toContain("2026010101");
    expect(rawVaultText).not.toContain("STU-2026-001");

    // Decrypt and verify bidirectional lookup.
    const loaded = await loadEncryptedPiiVault({
      vaultPath,
      expectedBatchId: batchId,
      dataDir: tempDir
    });
    expect(loaded?.entryCount).toBe(3);
    expect(queryPiiVault(loaded!, { anonymousId: id2.anonymousId })[0]?.studentName).toBe("李思涵");
    expect(queryPiiVault(loaded!, { realStudentId: "STU-2026-003" })[0]?.anonymousId).toBe(id3.anonymousId);

    // Backfill anonymous grading results locally.
    const backfilled = backfillResultsWithPii(loaded!, [
      { anonymousId: id1.anonymousId, questionId: "Q13", score: 11, maxScore: 12 },
      { anonymousLabel: id2.anonymousLabel, questionId: "Q13", score: 8, maxScore: 12 },
      { anonymousId: "anon-unknown-0000", questionId: "Q13", score: 0, maxScore: 12 }
    ]);
    expect(backfilled.matchedCount).toBe(2);
    expect(backfilled.unmatchedCount).toBe(1);
    expect(backfilled.results[0]?.realPii).toMatchObject({
      realStudentId: "STU-2026-001",
      studentName: "张明远",
      examNumber: "2026010101"
    });
    expect(backfilled.results[1]?.realPii).toMatchObject({
      realStudentId: "STU-2026-002",
      studentName: "李思涵"
    });
    expect(backfilled.results[2]?.matched).toBe(false);

    // Guard blocks outbound payloads containing either forbidden PII keys or raw PII values.
    expect(() => assertPayloadContainsNoPii({ anonymousId: id1.anonymousId, anonymousLabel: id1.anonymousLabel }, entries)).not.toThrow();
    expect(() => assertPayloadContainsNoPii({ anonymousId: id1.anonymousId, studentName: "匿名" }, entries)).toThrow(PiiLeakPreventionError);
    expect(() => assertPayloadContainsNoPii({ note: "考生张明远此题失分" }, entries)).toThrow(PiiLeakPreventionError);
    expect(() => assertPayloadContainsNoPii({ ref: "2026010102" }, entries)).toThrow(PiiLeakPreventionError);

    // Tampered ciphertext must fail authentication tag verification.
    const tampered = JSON.parse(rawVaultText) as Record<string, string>;
    tampered.data = Buffer.from("tampered-ciphertext").toString("base64");
    await writeFile(vaultPath, JSON.stringify(tampered), "utf8");
    await expect(
      loadEncryptedPiiVault({ vaultPath, expectedBatchId: batchId, dataDir: tempDir })
    ).rejects.toThrow("解密失败");
  });
});
