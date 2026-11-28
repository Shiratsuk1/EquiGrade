/**
 * WCAG 2.1 sRGB luminance, alpha-over-backdrop compositing, and contrast ratio
 * evaluator for deterministic Liquid Glass token auditing.
 */

export interface RgbaColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  a: number; // 0..1
}

export function parseColor(input: string): RgbaColor {
  const trimmed = input.trim().toLowerCase();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1
      };
    }
    if (hex.length === 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1
      };
    }
  }

  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1
    };
  }

  throw new Error(`Unsupported color literal: ${input}`);
}

/** Alpha-composites foreground translucent color over an opaque backdrop. */
export function compositeOver(foreground: RgbaColor, backdrop: RgbaColor): RgbaColor {
  const a = foreground.a;
  const inv = 1 - a;
  return {
    r: foreground.r * a + backdrop.r * inv,
    g: foreground.g * a + backdrop.g * inv,
    b: foreground.b * a + backdrop.b * inv,
    a: 1
  };
}

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(color: RgbaColor): number {
  const r = linearizeChannel(color.r);
  const g = linearizeChannel(color.g);
  const b = linearizeChannel(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foregroundHex: string, backgroundStack: string[]): number {
  if (backgroundStack.length === 0) {
    throw new Error("backgroundStack must contain at least one opaque base color");
  }
  let resolvedBg = parseColor(backgroundStack[0]);
  for (let i = 1; i < backgroundStack.length; i++) {
    resolvedBg = compositeOver(parseColor(backgroundStack[i]), resolvedBg);
  }
  const fg = compositeOver(parseColor(foregroundHex), resolvedBg);
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(resolvedBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
