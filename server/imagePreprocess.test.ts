import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { preprocessResponsesAgentImage, preprocessStudentAnswerImage } from "./imagePreprocess.js";

async function createAnswerImage(): Promise<Buffer> {
  return sharp({
    create: {
      width: 120,
      height: 80,
      channels: 3,
      background: { r: 245, g: 245, b: 245 }
    }
  })
    .composite([{
      input: Buffer.from(`<svg width="120" height="80"><path d="M 12 26 L 108 26 M 12 52 L 86 52" stroke="black" stroke-width="3" fill="none"/></svg>`)
    }])
    .png()
    .toBuffer();
}

async function createColorImage(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({
    create: {
      width: 120,
      height: 80,
      channels: 3,
      background: color
    }
  }).png().toBuffer();
}

describe("student answer image preprocessing", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("treats the legacy dual setting as a single enhanced image", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "dual");
    const input = await createAnswerImage();
    const result = await preprocessStudentAnswerImage({ imageBuffer: input, mimeType: "image/png" });
    const metadata = await sharp(result.buffer).metadata();

    expect(result.mimeType).toBe("image/webp");
    expect(metadata.format).toBe("webp");
    expect(result.audit).toMatchObject({
      provider: "sharp",
      mode: "enhanced",
      applied: true,
      inputMimeType: "image/png",
      outputMimeType: "image/webp",
      inputBytes: input.length,
      geometryPreserved: true,
      width: 120,
      height: 80,
      operations: ["flatten_white_background", "normalize_contrast", "sharpen_1px"]
    });
    expect(result.audit.outputBytes).toBe(result.buffer.length);
    expect(metadata.width).toBe(120);
    expect(metadata.height).toBe(80);
  });

  it("uses the unenhanced input when preprocessing is disabled", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "off");
    const input = Buffer.from("original-image");
    const result = await preprocessStudentAnswerImage({ imageBuffer: input, mimeType: "image/jpeg" });

    expect(result.buffer).toBe(input);
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.audit).toMatchObject({ mode: "off", applied: false, operations: [], geometryPreserved: true });
  });

  it("falls back to the unenhanced input when the image cannot be decoded", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "enhanced");
    const input = Buffer.from("not-a-real-image");
    const result = await preprocessStudentAnswerImage({ imageBuffer: input, mimeType: "image/png" });

    expect(result.buffer).toBe(input);
    expect(result.audit).toMatchObject({
      mode: "enhanced",
      applied: false,
      outputMimeType: "image/png",
      fallbackReason: "本地增强处理失败，已使用未增强输入作为回退结果"
    });
  });

  it("does not blow out faint scanner fold noise on a near-blank answer sheet into black artifacts", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "enhanced");
    // Create an image that is 99% white (255) with a tiny 1-pixel title mark (0) and a faint crease (246)
    const raw = Buffer.alloc(100 * 100 * 3, 255);
    // 1 black pixel in corner (simulating title)
    raw[0] = 0; raw[1] = 0; raw[2] = 0;
    // Faint crease across the middle (brightness 246)
    for (let x = 0; x < 100; x++) {
      const idx = (50 * 100 + x) * 3;
      raw[idx] = 246; raw[idx + 1] = 246; raw[idx + 2] = 246;
    }
    const input = await sharp(raw, { raw: { width: 100, height: 100, channels: 3 } }).png().toBuffer();
    const result = await preprocessStudentAnswerImage({ imageBuffer: input, mimeType: "image/png" });
    const processedRaw = await sharp(result.buffer).raw().toBuffer();

    // Check that the crease at y=50 did NOT get clamped to 0 (pitch black)
    const creasePixel = processedRaw[(50 * 100 + 50) * 3]!;
    expect(creasePixel).toBeGreaterThan(200);
  });

  it("does not record normalize_contrast or blow out faint creases on RGBA transparent or light-only scans", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "enhanced");
    // RGBA image with transparent pixels (alpha=0) and faint grey crease (rgb=230, alpha=255)
    const raw = Buffer.alloc(60 * 60 * 4);
    for (let i = 0; i < 60 * 60; i += 1) {
      raw[i * 4] = 0;
      raw[i * 4 + 1] = 0;
      raw[i * 4 + 2] = 0;
      raw[i * 4 + 3] = 0;
    }
    for (let x = 0; x < 60; x += 1) {
      const idx = (30 * 60 + x) * 4;
      raw[idx] = 230;
      raw[idx + 1] = 230;
      raw[idx + 2] = 230;
      raw[idx + 3] = 255;
    }
    const rgbaInput = await sharp(raw, { raw: { width: 60, height: 60, channels: 4 } }).png().toBuffer();
    const result = await preprocessStudentAnswerImage({ imageBuffer: rgbaInput, mimeType: "image/png" });

    expect(result.audit.applied).toBe(true);
    expect(result.audit.operations).toEqual(["flatten_white_background", "sharpen_1px"]);
    expect(result.audit.operations).not.toContain("normalize_contrast");
    const processedRaw = await sharp(result.buffer).raw().toBuffer();
    const creaseVal = processedRaw[(30 * 60 + 30) * 3]!;
    expect(creaseVal).toBeGreaterThan(200);
  });

  it("auto-orients EXIF-rotated scans before reporting width/height", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "enhanced");
    const rotatedJpeg = await sharp({
      create: { width: 120, height: 60, channels: 3, background: { r: 245, g: 245, b: 245 } }
    })
      .withMetadata({ orientation: 6 }) // 90 deg CW -> rendered 60x120
      .jpeg()
      .toBuffer();

    const result = await preprocessStudentAnswerImage({ imageBuffer: rotatedJpeg, mimeType: "image/jpeg" });
    const outMeta = await sharp(result.buffer).metadata();
    expect(result.mimeType).toBe("image/webp");
    expect(outMeta.format).toBe("webp");
    expect(result.audit.width).toBe(60);
    expect(result.audit.height).toBe(120);
    expect(outMeta.width).toBe(60);
    expect(outMeta.height).toBe(120);
  });

  it("scales images exceeding the 16383px WebP dimension limit down proportionally to WebP instead of crashing", async () => {
    vi.stubEnv("HENGZHUN_STUDENT_IMAGE_PREPROCESSING", "enhanced");
    const oversizedStrip = await sharp({
      create: { width: 17000, height: 8, channels: 3, background: { r: 240, g: 240, b: 240 } }
    }).png().toBuffer();

    const result = await preprocessStudentAnswerImage({ imageBuffer: oversizedStrip, mimeType: "image/png" });
    const outMeta = await sharp(result.buffer).metadata();

    expect(result.mimeType).toBe("image/webp");
    expect(outMeta.format).toBe("webp");
    expect(result.audit.applied).toBe(true);
    expect(result.audit.outputMimeType).toBe("image/webp");
    expect(result.audit.geometryPreserved).toBe(false);
    expect(result.audit.operations).toContain("resize_max_dim");
    expect(result.audit.width).toBeLessThanOrEqual(2400);
    expect(outMeta.width).toBeLessThanOrEqual(2400);
  });
});

describe("Responses Agent image preprocessing", () => {
  it("encodes the student page as grayscale WebP q90 without changing geometry", async () => {
    const input = await createColorImage({ r: 220, g: 40, b: 20 });
    const result = await preprocessResponsesAgentImage({ imageBuffer: input, mimeType: "image/png", grayscale: true });
    const metadata = await sharp(result.buffer).metadata();

    expect(result.mimeType).toBe("image/webp");
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(120);
    expect(metadata.height).toBe(80);
    expect(result.audit).toMatchObject({
      inputMimeType: "image/png",
      outputMimeType: "image/webp",
      quality: 90,
      grayscale: true,
      geometryPreserved: true,
      operations: ["flatten_white_background", "grayscale", "normalize_contrast", "sharpen_1px", "webp_q90"]
    });

    const decoded = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });
    expect(decoded.info.channels).toBeGreaterThanOrEqual(3);
    for (let offset = 0; offset < decoded.data.length; offset += decoded.info.channels) {
      expect(Math.abs(decoded.data[offset]! - decoded.data[offset + 1]!)).toBeLessThanOrEqual(3);
      expect(Math.abs(decoded.data[offset + 1]! - decoded.data[offset + 2]!)).toBeLessThanOrEqual(3);
    }
  });

  it("keeps question/reference color while still encoding every model image as WebP q90", async () => {
    const input = await createColorImage({ r: 220, g: 40, b: 20 });
    const result = await preprocessResponsesAgentImage({ imageBuffer: input, mimeType: "image/png", grayscale: false });
    const metadata = await sharp(result.buffer).metadata();
    const decoded = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });

    expect(result.mimeType).toBe("image/webp");
    expect(metadata.format).toBe("webp");
    expect(result.audit).toMatchObject({
      quality: 90,
      grayscale: false,
      operations: ["flatten_white_background", "webp_q90"]
    });
    expect(decoded.data[0]).toBeGreaterThan(decoded.data[1]! + 80);
    expect(decoded.data[0]).toBeGreaterThan(decoded.data[2]! + 80);
  });

  it("scales images exceeding the 16383px WebP dimension limit down proportionally instead of crashing", async () => {
    const oversizedStrip = await sharp({
      create: { width: 17000, height: 8, channels: 3, background: { r: 240, g: 240, b: 240 } }
    }).png().toBuffer();

    const result = await preprocessResponsesAgentImage({
      imageBuffer: oversizedStrip,
      mimeType: "image/png",
      grayscale: true
    });
    const outMeta = await sharp(result.buffer).metadata();

    expect(result.mimeType).toBe("image/webp");
    expect(outMeta.format).toBe("webp");
    expect(outMeta.width).toBeLessThanOrEqual(2048);
    expect(result.audit.geometryPreserved).toBe(false);
    expect(result.audit.operations).toContain("resize_webp_limit");
    expect(result.audit.operations).not.toContain("normalize_contrast");
  });

  it("caps student answer sheets exceeding 2400px proportionally while encoding WebP", async () => {
    const largeScan = await sharp({
      create: { width: 3000, height: 4000, channels: 3, background: { r: 250, g: 250, b: 250 } }
    }).png().toBuffer();

    const result = await preprocessStudentAnswerImage({ imageBuffer: largeScan, mimeType: "image/png" });
    const outMeta = await sharp(result.buffer).metadata();

    expect(result.mimeType).toBe("image/webp");
    expect(outMeta.format).toBe("webp");
    expect(result.audit.width).toBe(1800);
    expect(result.audit.height).toBe(2400);
    expect(outMeta.width).toBe(1800);
    expect(outMeta.height).toBe(2400);
    expect(result.audit.geometryPreserved).toBe(false);
    expect(result.audit.operations).toContain("resize_max_dim");
  });

  it("caps Responses Agent images at 2048px by default and supports env override", async () => {
    const photo = await sharp({
      create: { width: 3000, height: 4000, channels: 3, background: { r: 245, g: 245, b: 245 } }
    }).png().toBuffer();

    const defaultRes = await preprocessResponsesAgentImage({ imageBuffer: photo, mimeType: "image/png", grayscale: true });
    expect(defaultRes.audit.width).toBe(1536);
    expect(defaultRes.audit.height).toBe(2048);
    expect(defaultRes.audit.geometryPreserved).toBe(false);

    vi.stubEnv("HENGZHUN_RESPONSES_IMAGE_MAX_DIM", "1024");
    const customRes = await preprocessResponsesAgentImage({ imageBuffer: photo, mimeType: "image/png", grayscale: false });
    expect(customRes.audit.width).toBe(768);
    expect(customRes.audit.height).toBe(1024);
    vi.unstubAllEnvs();
  });
});
