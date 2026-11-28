export {
  GlassProvider,
  GlassDepthProvider,
  GlassPortalBoundary,
  useGlassContext,
  type GlassContextValue,
  type GlassMaterialMode,
  type GlassMotionMode,
  type GlassNestingViolation,
  type GlassPortalBoundaryProps,
  type GlassProviderProps,
  type GlassThemeMode,
  type ResolvedGlassTheme
} from "./context/GlassContext";

export {
  GlassSurface,
  type GlassDegradationReason,
  type GlassElevation,
  type GlassRefractionMode,
  type GlassSurfaceProps,
  type GlassVariant
} from "./primitives/GlassSurface";

export {
  GlassControl,
  type GlassControlElement,
  type GlassControlProps,
  type GlassControlSize,
  type GlassControlTone
} from "./primitives/GlassControl";

export {
  GlassNavBar,
  type GlassNavBarPosition,
  type GlassNavBarProps
} from "./primitives/GlassNavBar";

export {
  GlassToolbar,
  type GlassToolbarEdge,
  type GlassToolbarProps
} from "./primitives/GlassToolbar";

export {
  GlassSheet,
  type GlassSheetPlacement,
  type GlassSheetProps
} from "./primitives/GlassSheet";

export {
  GlassPopover,
  clampPopoverPosition,
  type GlassPopoverPlacement,
  type GlassPopoverProps,
  type PopoverCoordinates,
  type PopoverRect,
  type PopoverSize
} from "./primitives/GlassPopover";

export {
  ScrollEdgeVeil,
  getScrollMaskStyle,
  type ScrollEdgeDirection,
  type ScrollEdgeVeilMode,
  type ScrollEdgeVeilPlacement,
  type ScrollEdgeVeilProps,
  type ScrollMaskStyleOptions
} from "./primitives/ScrollEdgeVeil";

export {
  usePointerSheen,
  type PointerSheenBindings,
  type UsePointerSheenOptions
} from "./hooks/usePointerSheen";

export {
  useScrollEdgeState,
  computeScrollEdgeState,
  DEFAULT_SCROLL_EDGE_FADE_SPAN_PX,
  DEFAULT_SCROLL_EDGE_THRESHOLD_PX,
  type ScrollEdgeState,
  type ScrollMetrics,
  type UseScrollEdgeStateOptions
} from "./hooks/useScrollEdgeState";

export {
  detectGlassCapabilities,
  evaluatePerformanceTier,
  isChromiumEngine,
  type CapabilityEnvironment,
  type GlassCapabilities,
  type GlassPerformanceTier
} from "./optics/capabilities";

export {
  DEFAULT_MAX_OPTICAL_SURFACES,
  GlassFilterRegistry,
  OpticalFilterBudget,
  type GlassFilterRegistryProps
} from "./optics/GlassFilterRegistry";

export {
  clearRefractionMapCache,
  convexSquircleHeight,
  convexSquircleSlope,
  encodeRgbaToPngDataUri,
  generateRefractionMap,
  getRefractionMapCacheSize,
  gradSdRoundedRect,
  normalizeRefractionSpec,
  sdRoundedRect,
  snellBezelDisplacement,
  type NormalizedRefractionSpec,
  type OpticalShapePreset,
  type RefractionMapResult,
  type RefractionMapSpec
} from "./optics/refractionMap";

export {
  compositeOver,
  contrastRatio,
  parseColor,
  relativeLuminance,
  type RgbaColor
} from "./optics/contrast";
