/**
 * Pure deterministic Snell-Descartes + Convex Squircle optical displacement map
 * generator for Chromium SVG <feDisplacementMap> backdrop refraction.
 *
 * Optical invariants guaranteed by construction:
 *   1. Neutral Center Safe Zone: pixels where -sd >= bezelWidth output strict
 *      (R=128, G=128, B=128, A=255) -> 0px displacement so foreground text
 *      never distorts or blurs.
 *   2. Physical Convex Squircle Bevel: h(x) = (1 - (1 - x)^4)^(1/4), refracted
 *      via Snell's Law (n1 = 1.0 air -> n2 = 1.5 optical glass).
 *   3. Zero DOM/Canvas dependency: generates standard lossless RGBA PNG Data URIs
 *      in pure TypeScript, backed by a bounded LRU cache.
 */

export type OpticalShapePreset = "capsule" | "pill" | "panel" | "sheet";

export interface RefractionMapSpec {
  shape: OpticalShapePreset;
  /** Logical map width in px (quantized into buckets to maximize cache reuse). */
  width?: number;
  /** Logical map height in px. */
  height?: number;
  /** Corner radius in px. */
  radius?: number;
  /** Refractive bezel thickness from perimeter inward in px. */
  bezelWidth?: number;
  /** Index of refraction (default 1.5 for crown/optical glass). */
  ior?: number;
  /** Maximum pixel shift scale passed to <feDisplacementMap scale>. */
  maxDisplacementPx?: number;
}

export interface NormalizedRefractionSpec {
  key: string;
  shape: OpticalShapePreset;
  width: number;
  height: number;
  radius: number;
  bezelWidth: number;
  ior: number;
  maxDisplacementPx: number;
}

export interface RefractionMapResult {
  spec: NormalizedRefractionSpec;
  filterId: string;
  /** Raw RGBA bytes (length = width * height * 4) for deterministic auditing. */
  rgba: Uint8Array;
  /** Valid lossless PNG data URI for <feImage href="...">. */
  dataUri: string;
  /** Max normalized displacement magnitude before 8-bit quantization. */
  peakMagnitude: number;
}

const NEUTRAL_CHANNEL = 128;
const MAX_CACHE_ENTRIES = 32;

const SHAPE_DEFAULTS: Record<
  OpticalShapePreset,
  { width: number; height: number; radius: number; bezelWidth: number; maxDisplacementPx: number }
> = {
  capsule: { width: 160, height: 48, radius: 14, bezelWidth: 10, maxDisplacementPx: 10 },
  pill: { width: 128, height: 36, radius: 18, bezelWidth: 9, maxDisplacementPx: 12 },
  panel: { width: 160, height: 96, radius: 12, bezelWidth: 10, maxDisplacementPx: 8 },
  sheet: { width: 160, height: 120, radius: 16, bezelWidth: 10, maxDisplacementPx: 6 }
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function quantize(value: number, step: number, min: number, max: number): number {
  const rounded = Math.round(value / step) * step;
  return clamp(rounded, min, max);
}

/**
 * Signed distance to an axis-aligned rounded rectangle centered at the origin.
 * Negative inside the shape, 0 on perimeter, positive outside.
 */
export function sdRoundedRect(
  px: number,
  py: number,
  halfW: number,
  halfH: number,
  radius: number
): number {
  const r = clamp(radius, 0, Math.min(halfW, halfH));
  const qx = Math.abs(px) - (halfW - r);
  const qy = Math.abs(py) - (halfH - r);
  const outX = Math.max(qx, 0);
  const outY = Math.max(qy, 0);
  const outsideDist = Math.hypot(outX, outY);
  const insideDist = Math.min(Math.max(qx, qy), 0);
  return outsideDist + insideDist - r;
}

/**
 * Smooth outward unit normal gradient of the rounded rectangle SDF
 * (aligned with Kyant0/AndroidLiquidGlass gradSdRoundedRect).
 */
export function gradSdRoundedRect(
  px: number,
  py: number,
  halfW: number,
  halfH: number,
  radius: number
): [number, number] {
  const gradRadius = clamp(radius * 1.5, 1, Math.min(halfW, halfH));
  const eps = 0.5;
  const dx =
    sdRoundedRect(px + eps, py, halfW, halfH, gradRadius) -
    sdRoundedRect(px - eps, py, halfW, halfH, gradRadius);
  const dy =
    sdRoundedRect(px, py + eps, halfW, halfH, gradRadius) -
    sdRoundedRect(px, py - eps, halfW, halfH, gradRadius);
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [0, 0];
  return [dx / len, dy / len];
}

/**
 * Convex Squircle bezel height profile h(x) = (1 - (1 - x)^4)^(1/4)
 * for normalized distance from outer edge x in [0, 1].
 */
export function convexSquircleHeight(x: number): number {
  const t = clamp(x, 0, 1);
  const oneMinus = 1 - t;
  const inner = Math.max(0, 1 - oneMinus * oneMinus * oneMinus * oneMinus);
  return Math.pow(inner, 0.25);
}

/**
 * Analytical slope dh/dx of the Convex Squircle bezel profile.
 * Smoothly clamped near x -> 0 to keep physical surface grazing angle finite.
 */
export function convexSquircleSlope(x: number): number {
  const t = clamp(x, 0.015, 1);
  if (t >= 1) return 0;
  const oneMinus = 1 - t;
  const base = Math.max(1e-5, 1 - oneMinus * oneMinus * oneMinus * oneMinus);
  const raw = (oneMinus * oneMinus * oneMinus) / Math.pow(base, 0.75);
  return clamp(raw, 0, 8);
}

/**
 * Computes normalized Snell-Descartes lateral refraction displacement magnitude
 * at normalized bezel coordinate x in [0, 1].
 * Returns 0 for x >= 1 (strict neutral center safe zone).
 */
export function snellBezelDisplacement(x: number, ior = 1.5): number {
  if (x >= 1) return 0;
  const t = clamp(x, 0, 1);
  const h = convexSquircleHeight(t);
  const slope = convexSquircleSlope(t);
  const theta1 = Math.atan(slope);
  const sinTheta2 = clamp(Math.sin(theta1) / Math.max(1.01, ior), -0.999, 0.999);
  const theta2 = Math.asin(sinTheta2);
  const deflection = Math.tan(Math.max(0, theta1 - theta2));
  // Smooth cosine taper at inner bezel boundary (x -> 1) prevents Mach-band seams.
  const boundaryEase = 0.5 * (1 + Math.cos(Math.PI * t));
  return h * deflection * boundaryEase;
}

export function normalizeRefractionSpec(input: RefractionMapSpec): NormalizedRefractionSpec {
  const defaults = SHAPE_DEFAULTS[input.shape];
  const width = quantize(input.width ?? defaults.width, 16, 48, 256);
  const height = quantize(input.height ?? defaults.height, 8, 24, 160);
  const maxRadius = Math.floor(Math.min(width, height) / 2);
  const radius = quantize(input.radius ?? defaults.radius, 2, 4, maxRadius);
  const maxBezel = Math.max(4, Math.floor(Math.min(width, height) * 0.32));
  const bezelWidth = quantize(input.bezelWidth ?? defaults.bezelWidth, 2, 4, maxBezel);
  const ior = Math.round(clamp(input.ior ?? 1.5, 1.1, 1.8) * 100) / 100;
  const maxDisplacementPx = clamp(Math.round(input.maxDisplacementPx ?? defaults.maxDisplacementPx), 4, 14);

  const key = `${input.shape}-${width}x${height}-r${radius}-b${bezelWidth}-n${Math.round(ior * 100)}-s${maxDisplacementPx}`;
  return { key, shape: input.shape, width, height, radius, bezelWidth, ior, maxDisplacementPx };
}

/* ----------------------------------------------------------------------------
 * Minimal RFC 2083 RGBA PNG Encoder (Pure TS, Browser + Node compatible)
 * ---------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const mod = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % mod;
    b = (b + a) % mod;
  }
  return ((b << 16) | a) >>> 0;
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  writeUint32BE(chunk, 8 + data.length, crc);
  return chunk;
}

function wrapZlibStored(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const output = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  output[0] = 0x78;
  output[1] = 0x01;
  let outPos = 2;
  let inPos = 0;
  for (let block = 0; block < blockCount; block++) {
    const remaining = raw.length - inPos;
    const len = Math.min(maxBlock, remaining);
    const isFinal = block === blockCount - 1 ? 1 : 0;
    const nlen = (~len) & 0xffff;
    output[outPos++] = isFinal;
    output[outPos++] = len & 0xff;
    output[outPos++] = (len >>> 8) & 0xff;
    output[outPos++] = nlen & 0xff;
    output[outPos++] = (nlen >>> 8) & 0xff;
    output.set(raw.subarray(inPos, inPos + len), outPos);
    outPos += len;
    inPos += len;
  }
  writeUint32BE(output, outPos, adler32(raw));
  return output;
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >>> 18) & 63];
    out += BASE64_CHARS[(triple >>> 12) & 63];
    out += i + 1 < len ? BASE64_CHARS[(triple >>> 6) & 63] : "=";
    out += i + 2 < len ? BASE64_CHARS[triple & 63] : "=";
  }
  return out;
}

export function encodeRgbaToPngDataUri(width: number, height: number, rgba: Uint8Array): string {
  const stride = width * 4;
  const rawScanlines = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + stride);
    rawScanlines[dst] = 0; // PNG filter type 0 (None)
    rawScanlines.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
  }

  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, width);
  writeUint32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", wrapZlibStored(rawScanlines));
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const total = signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const png = new Uint8Array(total);
  let offset = 0;
  png.set(signature, offset); offset += signature.length;
  png.set(ihdrChunk, offset); offset += ihdrChunk.length;
  png.set(idatChunk, offset); offset += idatChunk.length;
  png.set(iendChunk, offset);

  return `data:image/png;base64,${bytesToBase64(png)}`;
}

/* ----------------------------------------------------------------------------
 * LRU Cache + Displacement Field Synthesis
 * ---------------------------------------------------------------------------- */

const refractionCache = new Map<string, RefractionMapResult>();

export function clearRefractionMapCache(): void {
  refractionCache.clear();
}

export function getRefractionMapCacheSize(): number {
  return refractionCache.size;
}

export function generateRefractionMap(input: RefractionMapSpec): RefractionMapResult {
  const spec = normalizeRefractionSpec(input);
  const cached = refractionCache.get(spec.key);
  if (cached) {
    // Refresh LRU recency
    refractionCache.delete(spec.key);
    refractionCache.set(spec.key, cached);
    return cached;
  }

  const { width, height, radius, bezelWidth, ior } = spec;
  const halfW = width / 2;
  const halfH = height / 2;
  const count = width * height;
  const vxField = new Float32Array(count);
  const vyField = new Float32Array(count);

  let peakMagnitude = 0;

  for (let y = 0; y < height; y++) {
    const py = y + 0.5 - halfH;
    for (let x = 0; x < width; x++) {
      const px = x + 0.5 - halfW;
      const sd = sdRoundedRect(px, py, halfW, halfH, radius);
      const idx = y * width + x;

      // Outside boundary OR inside flat neutral safe zone -> strict zero displacement
      if (sd >= 0 || -sd >= bezelWidth) {
        vxField[idx] = 0;
        vyField[idx] = 0;
        continue;
      }

      const normalizedEdgeDist = -sd / bezelWidth; // 0 at rim, 1 at inner bezel wall
      const mag = snellBezelDisplacement(normalizedEdgeDist, ior);
      if (mag <= 1e-6) continue;

      const [nx, ny] = gradSdRoundedRect(px, py, halfW, halfH, radius);
      // Inward pull direction (convex lens pulls perimeter backdrop inward)
      const vx = -nx * mag;
      const vy = -ny * mag;
      vxField[idx] = vx;
      vyField[idx] = vy;

      const m = Math.max(Math.abs(vx), Math.abs(vy));
      if (m > peakMagnitude) peakMagnitude = m;
    }
  }

  const rgba = new Uint8Array(count * 4);
  const norm = peakMagnitude > 1e-6 ? 1 / peakMagnitude : 0;

  for (let i = 0; i < count; i++) {
    const offset = i * 4;
    const vx = vxField[i];
    const vy = vyField[i];
    if (vx === 0 && vy === 0) {
      rgba[offset] = NEUTRAL_CHANNEL;
      rgba[offset + 1] = NEUTRAL_CHANNEL;
      rgba[offset + 2] = NEUTRAL_CHANNEL;
      rgba[offset + 3] = 255;
    } else {
      rgba[offset] = clamp(Math.round(NEUTRAL_CHANNEL + vx * norm * 127), 0, 255);
      rgba[offset + 1] = clamp(Math.round(NEUTRAL_CHANNEL + vy * norm * 127), 0, 255);
      rgba[offset + 2] = NEUTRAL_CHANNEL;
      rgba[offset + 3] = 255;
    }
  }

  const result: RefractionMapResult = {
    spec,
    filterId: `lg-refract-${spec.key}`,
    rgba,
    dataUri: encodeRgbaToPngDataUri(width, height, rgba),
    peakMagnitude
  };

  if (refractionCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = refractionCache.keys().next().value;
    if (oldestKey !== undefined) refractionCache.delete(oldestKey);
  }
  refractionCache.set(spec.key, result);
  return result;
}
