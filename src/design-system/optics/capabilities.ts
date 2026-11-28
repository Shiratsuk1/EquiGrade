/**
 * Runtime capability detection, media-query preference resolution,
 * and performance-tier budgeting for the Liquid Glass optical engine.
 */

export type GlassPerformanceTier = "high" | "balanced" | "low";

export interface GlassCapabilities {
  supportsBackdropFilter: boolean;
  /** True only in Chromium-class engines where backdrop-filter: url(#id) works reliably. */
  supportsSvgBackdropRefraction: boolean;
  prefersReducedTransparency: boolean;
  prefersReducedMotion: boolean;
  prefersContrastMore: boolean;
  prefersColorScheme: "light" | "dark";
  performanceTier: GlassPerformanceTier;
}

export interface CapabilityEnvironment {
  userAgent?: string;
  cssSupports?: (property: string, value: string) => boolean;
  matchMedia?: (query: string) => { matches: boolean };
  hardwareConcurrency?: number;
  deviceMemory?: number;
}

export function isChromiumEngine(userAgent: string): boolean {
  if (!userAgent) return false;
  // Electron, Chrome, Edge, Chromium report Chrome/ or Chromium/ or Electron/
  // Safari reports Safari/ without Chrome/Chromium/Electron; Firefox reports Firefox/
  const hasChromiumMarker = /\b(Chrome|Chromium|Electron|Edg)\//i.test(userAgent);
  const isFirefox = /\bFirefox\//i.test(userAgent);
  return hasChromiumMarker && !isFirefox;
}

export function evaluatePerformanceTier(
  hardwareConcurrency?: number,
  deviceMemory?: number
): GlassPerformanceTier {
  const cores = typeof hardwareConcurrency === "number" && hardwareConcurrency > 0 ? hardwareConcurrency : 8;
  const mem = typeof deviceMemory === "number" && deviceMemory > 0 ? deviceMemory : 8;

  if (cores <= 2 || mem <= 2) return "low";
  if (cores <= 4 || mem <= 4) return "balanced";
  return "high";
}

export function detectGlassCapabilities(env?: CapabilityEnvironment): GlassCapabilities {
  const hasWindow = typeof window !== "undefined";
  const hasNavigator = typeof navigator !== "undefined";

  const userAgent = env?.userAgent ?? (hasNavigator ? navigator.userAgent : "");
  const cssSupports =
    env?.cssSupports ??
    (typeof CSS !== "undefined" && typeof CSS.supports === "function"
      ? (prop: string, val: string) => CSS.supports(prop, val)
      : undefined);

  const matchQuery = (query: string): boolean => {
    if (env?.matchMedia) return Boolean(env.matchMedia(query)?.matches);
    if (hasWindow && typeof window.matchMedia === "function") {
      return window.matchMedia(query).matches;
    }
    return false;
  };

  const supportsBackdropFilter = cssSupports
    ? cssSupports("backdrop-filter", "blur(1px)") || cssSupports("-webkit-backdrop-filter", "blur(1px)")
    : true; // SSR default assumes modern desktop host

  const supportsSvgBackdropRefraction =
    supportsBackdropFilter &&
    isChromiumEngine(userAgent) &&
    (cssSupports ? cssSupports("backdrop-filter", "url(#lg-probe)") : true);

  const prefersReducedTransparency = matchQuery("(prefers-reduced-transparency: reduce)");
  const prefersReducedMotion = matchQuery("(prefers-reduced-motion: reduce)");
  const prefersContrastMore =
    matchQuery("(prefers-contrast: more)") || matchQuery("(forced-colors: active)");
  const prefersColorScheme = matchQuery("(prefers-color-scheme: dark)") ? "dark" : "light";

  const hardwareConcurrency =
    env?.hardwareConcurrency ?? (hasNavigator ? navigator.hardwareConcurrency : undefined);
  const deviceMemory =
    env?.deviceMemory ??
    (hasNavigator ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined);

  return {
    supportsBackdropFilter,
    supportsSvgBackdropRefraction,
    prefersReducedTransparency,
    prefersReducedMotion,
    prefersContrastMore,
    prefersColorScheme,
    performanceTier: evaluatePerformanceTier(hardwareConcurrency, deviceMemory)
  };
}
