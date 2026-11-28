import {
  useEffect,
  useId,
  useRef,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type ElementType,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from "react";
import { GlassDepthProvider, useGlassContext } from "../context/GlassContext";
import { usePointerSheen } from "../hooks/usePointerSheen";
import type { OpticalShapePreset, RefractionMapSpec } from "../optics/refractionMap";

export type GlassVariant = "regular" | "clear" | "tinted" | "identity";
export type GlassElevation = "float" | "overlay" | "chrome";
export type GlassRefractionMode = "auto" | "optical" | "vibrancy" | "none";
export type GlassDegradationReason =
  | "nested-inner"
  | "reduced-transparency"
  | "high-contrast"
  | "identity";

export type GlassSurfaceProps<T extends ElementType = "div"> = {
  as?: T;
  variant?: GlassVariant;
  elevation?: GlassElevation;
  shape?: OpticalShapePreset;
  refraction?: GlassRefractionMode;
  /** Optional geometry parameters for Tier A optical displacement map. */
  opticalSpec?: Omit<RefractionMapSpec, "shape">;
  /** Enables rAF-throttled pointer specular sheen (auto-disabled under reduced motion). */
  sheen?: boolean;
  /** Adds Apple HIG 35% protective dimming scrim for `clear` surfaces over bright media. */
  dimmingScrim?: boolean;
  /** Marks floating chrome/toolbar as having pass-through scrolled content underneath. */
  scrolled?: boolean;
  /** Optional diagnostic label included in Glass-on-Glass nesting warnings. */
  debugLabel?: string;
  /** Internal component identifier for clearer violation messages. */
  componentName?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
} & Omit<
  ComponentPropsWithoutRef<T>,
  | "as"
  | "variant"
  | "elevation"
  | "shape"
  | "refraction"
  | "opticalSpec"
  | "sheen"
  | "dimmingScrim"
  | "scrolled"
  | "debugLabel"
  | "componentName"
  | "className"
  | "style"
  | "children"
>;

export function GlassSurface<T extends ElementType = "div">({
  as,
  variant = "regular",
  elevation = "float",
  shape = "panel",
  refraction = "auto",
  opticalSpec,
  sheen = false,
  dimmingScrim = false,
  scrolled,
  debugLabel,
  componentName = "GlassSurface",
  className,
  style,
  children,
  onPointerMove,
  onPointerLeave,
  ...rest
}: GlassSurfaceProps<T>) {
  const Component = (as ?? "div") as ElementType;
  const ctx = useGlassContext();
  const surfaceId = useId();
  const warnedNestingRef = useRef(false);

  const isNested = ctx.glassDepth > 0 && variant !== "identity";

  let degradedReason: GlassDegradationReason | undefined;
  if (isNested) {
    degradedReason = "nested-inner";
  } else if (variant === "identity") {
    degradedReason = "identity";
  } else if (ctx.shouldIncreaseContrast) {
    degradedReason = "high-contrast";
  } else if (ctx.shouldReduceTransparency) {
    degradedReason = "reduced-transparency";
  }

  if (isNested && !warnedNestingRef.current) {
    warnedNestingRef.current = true;
    ctx.reportNestingViolation({
      componentName,
      debugLabel,
      parentDepth: ctx.glassDepth
    });
  } else if (!isNested) {
    warnedNestingRef.current = false;
  }

  const isActiveGlass = !degradedReason;
  const wantsOptical =
    refraction === "optical" ||
    (refraction === "auto" && (shape === "capsule" || shape === "pill"));
  const canUseOptical =
    isActiveGlass &&
    wantsOptical &&
    ctx.capabilities.supportsSvgBackdropRefraction &&
    ctx.capabilities.performanceTier !== "low";

  const opticalWidth = opticalSpec?.width;
  const opticalHeight = opticalSpec?.height;
  const opticalRadius = opticalSpec?.radius;
  const opticalBezelWidth = opticalSpec?.bezelWidth;
  const opticalIor = opticalSpec?.ior;
  const opticalMaxDisplacementPx = opticalSpec?.maxDisplacementPx;

  const acquiredFilter = canUseOptical
    ? ctx.acquireOpticalFilter(surfaceId, {
        shape,
        width: opticalWidth,
        height: opticalHeight,
        radius: opticalRadius,
        bezelWidth: opticalBezelWidth,
        ior: opticalIor,
        maxDisplacementPx: opticalMaxDisplacementPx
      })
    : null;

  useEffect(() => {
    if (!canUseOptical) {
      ctx.releaseOpticalFilter(surfaceId);
      return;
    }
    ctx.acquireOpticalFilter(surfaceId, {
      shape,
      width: opticalWidth,
      height: opticalHeight,
      radius: opticalRadius,
      bezelWidth: opticalBezelWidth,
      ior: opticalIor,
      maxDisplacementPx: opticalMaxDisplacementPx
    });
    return () => {
      ctx.releaseOpticalFilter(surfaceId);
    };
  }, [
    canUseOptical,
    ctx,
    surfaceId,
    shape,
    opticalWidth,
    opticalHeight,
    opticalRadius,
    opticalBezelWidth,
    opticalIor,
    opticalMaxDisplacementPx
  ]);

  let resolvedRefraction: "optical" | "vibrancy" | "none";
  let budgetFallback = false;
  if (!isActiveGlass || refraction === "none") {
    resolvedRefraction = "none";
  } else if (acquiredFilter) {
    resolvedRefraction = "optical";
  } else {
    resolvedRefraction = "vibrancy";
    if (canUseOptical) {
      budgetFallback = true;
    }
  }

  const sheenEnabled = Boolean(sheen && isActiveGlass && !ctx.shouldReduceMotion);
  const pointerSheen = usePointerSheen<HTMLElement>({ enabled: sheenEnabled });

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    pointerSheen.onPointerMove(event);
    if (typeof onPointerMove === "function") {
      (onPointerMove as (e: ReactPointerEvent<HTMLElement>) => void)(event);
    }
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLElement>) => {
    pointerSheen.onPointerLeave(event);
    if (typeof onPointerLeave === "function") {
      (onPointerLeave as (e: ReactPointerEvent<HTMLElement>) => void)(event);
    }
  };

  const mergedStyle: CSSProperties = acquiredFilter
    ? ({
        ...style,
        "--lg-refract-filter": `url(#${acquiredFilter.filterId})`
      } as CSSProperties)
    : style ?? {};

  const classes = className ? `lg-surface ${className}` : "lg-surface";
  const nextDepth = isActiveGlass ? ctx.glassDepth + 1 : ctx.glassDepth;

  return (
    <Component
      {...rest}
      className={classes}
      style={mergedStyle}
      data-lg-surface="true"
      data-glass-layer={isActiveGlass ? "control" : "degraded"}
      data-glass-variant={variant}
      data-glass-elevation={elevation}
      data-glass-shape={shape}
      data-glass-refraction={resolvedRefraction}
      data-glass-filter-id={acquiredFilter?.filterId}
      data-glass-budget-fallback={budgetFallback ? "true" : undefined}
      data-glass-degraded={degradedReason}
      data-glass-depth={ctx.glassDepth}
      data-glass-sheen={sheenEnabled ? "true" : "false"}
      data-glass-dimming-scrim={variant === "clear" && dimmingScrim ? "true" : undefined}
      data-scrolled={scrolled === undefined ? undefined : scrolled ? "true" : "false"}
      onPointerMove={sheenEnabled || onPointerMove ? handlePointerMove : undefined}
      onPointerLeave={sheenEnabled || onPointerLeave ? handlePointerLeave : undefined}
    >
      <GlassDepthProvider depth={nextDepth}>{children}</GlassDepthProvider>
    </Component>
  );
}
