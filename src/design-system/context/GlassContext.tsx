import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import {
  detectGlassCapabilities,
  type GlassCapabilities
} from "../optics/capabilities";
import {
  DEFAULT_MAX_OPTICAL_SURFACES,
  GlassFilterRegistry,
  OpticalFilterBudget
} from "../optics/GlassFilterRegistry";
import type { RefractionMapResult, RefractionMapSpec } from "../optics/refractionMap";

export type GlassThemeMode = "light" | "dark" | "system";
export type ResolvedGlassTheme = "light" | "dark";
export type GlassMaterialMode = "liquid" | "mica" | "acrylic" | "solid";
export type GlassMotionMode = "off" | "comfortable" | "lively";

export interface GlassNestingViolation {
  componentName: string;
  debugLabel?: string;
  parentDepth: number;
  message: string;
}

export interface GlassContextValue {
  theme: GlassThemeMode;
  resolvedTheme: ResolvedGlassTheme;
  materialMode: GlassMaterialMode;
  motion: GlassMotionMode;
  /** Current glass nesting depth. 0 = L0/L1 Canvas/Content; >= 1 = inside Liquid Glass. */
  glassDepth: number;
  /** True when inside a GlassPortalBoundary (detached floating overlay root). */
  isPortalBoundary: boolean;
  capabilities: GlassCapabilities;
  shouldReduceTransparency: boolean;
  shouldReduceMotion: boolean;
  shouldIncreaseContrast: boolean;
  acquireOpticalFilter: (surfaceId: string, spec: RefractionMapSpec) => RefractionMapResult | null;
  releaseOpticalFilter: (surfaceId: string) => void;
  reportNestingViolation: (violation: Omit<GlassNestingViolation, "message">) => void;
}

const fallbackCapabilities = detectGlassCapabilities();
const fallbackBudget = new OpticalFilterBudget(DEFAULT_MAX_OPTICAL_SURFACES);

const defaultGlassContext: GlassContextValue = {
  theme: "light",
  resolvedTheme: "light",
  materialMode: "liquid",
  motion: "comfortable",
  glassDepth: 0,
  isPortalBoundary: false,
  capabilities: fallbackCapabilities,
  shouldReduceTransparency: false,
  shouldReduceMotion: false,
  shouldIncreaseContrast: false,
  acquireOpticalFilter: (surfaceId, spec) => fallbackBudget.acquire(surfaceId, spec),
  releaseOpticalFilter: (surfaceId) => {
    fallbackBudget.release(surfaceId);
  },
  reportNestingViolation: (info) => {
    if (process.env.NODE_ENV !== "production") {
      console.warn(formatNestingMessage(info));
    }
  }
};

const GlassContext = createContext<GlassContextValue>(defaultGlassContext);

function formatNestingMessage(info: Omit<GlassNestingViolation, "message">): string {
  const label = info.debugLabel ? ` ("${info.debugLabel}")` : "";
  return (
    `[LiquidGlass] Glass-on-Glass nesting detected in <${info.componentName}>${label} ` +
    `at glassDepth=${info.parentDepth}. Automatically degraded to nested Vibrancy inner surface ` +
    `(zero backdrop-filter). Use <GlassControl> for controls inside glass or wrap detached portals in <GlassPortalBoundary>.`
  );
}

export interface GlassProviderProps {
  children: ReactNode;
  theme?: GlassThemeMode;
  /** Sync data-theme to document.documentElement so portals on document.body inherit light/dark tokens. */
  syncDocumentTheme?: boolean;
  materialMode?: GlassMaterialMode;
  motion?: GlassMotionMode;
  maxOpticalSurfaces?: number;
  capabilitiesOverride?: Partial<GlassCapabilities>;
  onNestingViolation?: (violation: GlassNestingViolation) => void;
  warnOnNestingViolation?: boolean;
}

export function GlassProvider({
  children,
  theme = "light",
  syncDocumentTheme = true,
  materialMode = "liquid",
  motion = "comfortable",
  maxOpticalSurfaces = DEFAULT_MAX_OPTICAL_SURFACES,
  capabilitiesOverride,
  onNestingViolation,
  warnOnNestingViolation = true
}: GlassProviderProps) {
  const [detectedCapabilities, setDetectedCapabilities] = useState<GlassCapabilities>(() =>
    detectGlassCapabilities()
  );

  const budgetRef = useRef<OpticalFilterBudget | null>(null);
  if (!budgetRef.current) {
    budgetRef.current = new OpticalFilterBudget(maxOpticalSurfaces);
  }
  budgetRef.current.setMaxSurfaces(maxOpticalSurfaces);
  const budget = budgetRef.current;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const queries = [
      window.matchMedia("(prefers-reduced-transparency: reduce)"),
      window.matchMedia("(prefers-reduced-motion: reduce)"),
      window.matchMedia("(prefers-contrast: more)"),
      window.matchMedia("(forced-colors: active)"),
      window.matchMedia("(prefers-color-scheme: dark)")
    ];
    const refresh = () => setDetectedCapabilities(detectGlassCapabilities());
    for (const mq of queries) {
      mq.addEventListener("change", refresh);
    }
    return () => {
      for (const mq of queries) {
        mq.removeEventListener("change", refresh);
      }
    };
  }, []);

  const capabilities = useMemo<GlassCapabilities>(
    () => ({
      ...detectedCapabilities,
      ...capabilitiesOverride
    }),
    [detectedCapabilities, capabilitiesOverride]
  );

  const resolvedTheme: ResolvedGlassTheme =
    theme === "system" ? capabilities.prefersColorScheme : theme;

  useEffect(() => {
    if (!syncDocumentTheme || typeof document === "undefined") return;
    const root = document.documentElement;
    root.setAttribute("data-theme", resolvedTheme);
    root.setAttribute("data-theme-mode", theme);
  }, [syncDocumentTheme, resolvedTheme, theme]);

  const shouldIncreaseContrast = capabilities.prefersContrastMore;
  const shouldReduceTransparency =
    materialMode === "solid" ||
    capabilities.prefersReducedTransparency ||
    !capabilities.supportsBackdropFilter ||
    shouldIncreaseContrast;
  const shouldReduceMotion = motion === "off" || capabilities.prefersReducedMotion;

  const acquireOpticalFilter = useCallback(
    (surfaceId: string, spec: RefractionMapSpec) => budget.acquire(surfaceId, spec),
    [budget]
  );

  const releaseOpticalFilter = useCallback(
    (surfaceId: string) => {
      budget.release(surfaceId);
    },
    [budget]
  );

  const reportNestingViolation = useCallback(
    (info: Omit<GlassNestingViolation, "message">) => {
      const message = formatNestingMessage(info);
      const violation: GlassNestingViolation = { ...info, message };
      onNestingViolation?.(violation);
      if (warnOnNestingViolation && process.env.NODE_ENV !== "production") {
        console.warn(message);
      }
    },
    [onNestingViolation, warnOnNestingViolation]
  );

  const value = useMemo<GlassContextValue>(
    () => ({
      theme,
      resolvedTheme,
      materialMode,
      motion,
      glassDepth: 0,
      isPortalBoundary: false,
      capabilities,
      shouldReduceTransparency,
      shouldReduceMotion,
      shouldIncreaseContrast,
      acquireOpticalFilter,
      releaseOpticalFilter,
      reportNestingViolation
    }),
    [
      theme,
      resolvedTheme,
      materialMode,
      motion,
      capabilities,
      shouldReduceTransparency,
      shouldReduceMotion,
      shouldIncreaseContrast,
      acquireOpticalFilter,
      releaseOpticalFilter,
      reportNestingViolation
    ]
  );

  return (
    <GlassContext.Provider value={value}>
      {children}
      <GlassFilterRegistry budget={budget} />
    </GlassContext.Provider>
  );
}

export interface GlassDepthProviderProps {
  depth: number;
  isPortalBoundary?: boolean;
  children: ReactNode;
}

/** Internal provider used by active GlassSurface nodes to increment nesting depth. */
export function GlassDepthProvider({
  depth,
  isPortalBoundary = false,
  children
}: GlassDepthProviderProps) {
  const parent = useContext(GlassContext);
  const value = useMemo<GlassContextValue>(
    () => ({
      ...parent,
      glassDepth: depth,
      isPortalBoundary
    }),
    [parent, depth, isPortalBoundary]
  );
  return <GlassContext.Provider value={value}>{children}</GlassContext.Provider>;
}

export interface GlassPortalBoundaryProps {
  children: ReactNode;
}

/**
 * Resets glassDepth to 0 at a detached overlay portal boundary (e.g. a Popover
 * or Modal triggered from inside a GlassNavBar and rendered via createPortal).
 * Prevents false-positive Glass-on-Glass degradation while still enforcing
 * anti-nesting inside the portal surface itself.
 */
export function GlassPortalBoundary({ children }: GlassPortalBoundaryProps) {
  return (
    <GlassDepthProvider depth={0} isPortalBoundary>
      {children}
    </GlassDepthProvider>
  );
}

export function useGlassContext(): GlassContextValue {
  return useContext(GlassContext);
}
