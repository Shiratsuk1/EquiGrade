import { describe, expect, it, beforeEach } from "vitest";
import {
  clearRefractionMapCache,
  convexSquircleHeight,
  generateRefractionMap,
  getRefractionMapCacheSize,
  gradSdRoundedRect,
  sdRoundedRect,
  snellBezelDisplacement,
  type OpticalShapePreset
} from "../optics/refractionMap";

describe("optics/refractionMap (Snell + Convex Squircle)", () => {
  beforeEach(() => {
    clearRefractionMapCache();
  });

  it("evaluates rounded-rect SDF and outward unit normal accurately", () => {
    expect(sdRoundedRect(0, 0, 50, 20, 10)).toBe(-20);
    expect(sdRoundedRect(50, 0, 50, 20, 10)).toBe(0);
    expect(sdRoundedRect(60, 0, 50, 20, 10)).toBe(10);

    const [nxRight, nyRight] = gradSdRoundedRect(46, 0, 50, 20, 10);
    expect(nxRight).toBeGreaterThan(0.95);
    expect(Math.abs(nyRight)).toBeLessThan(0.05);

    const [nxTop, nyTop] = gradSdRoundedRect(0, -18, 50, 20, 10);
    expect(Math.abs(nxTop)).toBeLessThan(0.05);
    expect(nyTop).toBeLessThan(-0.95);
  });

  it("satisfies Convex Squircle and Snell displacement boundary conditions", () => {
    expect(convexSquircleHeight(0)).toBe(0);
    expect(convexSquircleHeight(1)).toBe(1);
    expect(convexSquircleHeight(0.5)).toBeGreaterThan(0.8);

    expect(snellBezelDisplacement(0.2, 1.5)).toBeGreaterThan(0);
    expect(snellBezelDisplacement(1, 1.5)).toBe(0);
    expect(snellBezelDisplacement(1.5, 1.5)).toBe(0);
  });

  it("guarantees strict neutral center (R=128, G=128) across all presets so foreground text never blurs", () => {
    const presets: OpticalShapePreset[] = ["capsule", "pill", "panel", "sheet"];
    for (const shape of presets) {
      const map = generateRefractionMap({ shape });
      const { width, height, radius, bezelWidth } = map.spec;
      const halfW = width / 2;
      const halfH = height / 2;

      let neutralCenterCount = 0;
      let nonNeutralRimCount = 0;

      for (let y = 0; y < height; y++) {
        const py = y + 0.5 - halfH;
        for (let x = 0; x < width; x++) {
          const px = x + 0.5 - halfW;
          const sd = sdRoundedRect(px, py, halfW, halfH, radius);
          const idx = (y * width + x) * 4;
          const r = map.rgba[idx];
          const g = map.rgba[idx + 1];
          const b = map.rgba[idx + 2];
          const a = map.rgba[idx + 3];

          expect(b).toBe(128);
          expect(a).toBe(255);

          if (-sd >= bezelWidth) {
            neutralCenterCount += 1;
            expect(r).toBe(128);
            expect(g).toBe(128);
          } else if (sd < 0 && (r !== 128 || g !== 128)) {
            nonNeutralRimCount += 1;
          }
        }
      }

      expect(neutralCenterCount).toBeGreaterThan(0);
      expect(nonNeutralRimCount).toBeGreaterThan(0);
      expect(map.peakMagnitude).toBeGreaterThan(0);
    }
  });

  it("encodes a valid lossless PNG data URI with matching IHDR dimensions", () => {
    const map = generateRefractionMap({ shape: "capsule", width: 96, height: 32 });
    expect(map.dataUri.startsWith("data:image/png;base64,")).toBe(true);

    const bytes = Buffer.from(map.dataUri.slice("data:image/png;base64,".length), "base64");
    // PNG magic signature
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR chunk header + width/height
    expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(bytes.readUInt32BE(16)).toBe(map.spec.width);
    expect(bytes.readUInt32BE(20)).toBe(map.spec.height);
    // Ends with IEND chunk
    expect(bytes.subarray(bytes.length - 8, bytes.length - 4).toString("ascii")).toBe("IEND");
  });

  it("quantizes inputs for cache reuse and enforces the bounded LRU cache cap", () => {
    const a = generateRefractionMap({ shape: "capsule", width: 158, height: 47 });
    const b = generateRefractionMap({ shape: "capsule", width: 162, height: 49 });
    expect(a).toBe(b);
    expect(getRefractionMapCacheSize()).toBe(1);

    // Push more than 32 distinct buckets to verify bounded LRU eviction
    for (let w = 48; w <= 256; w += 16) {
      for (let h = 24; h <= 80; h += 8) {
        generateRefractionMap({ shape: "panel", width: w, height: h });
      }
    }
    expect(getRefractionMapCacheSize()).toBeLessThanOrEqual(32);
  });
});
