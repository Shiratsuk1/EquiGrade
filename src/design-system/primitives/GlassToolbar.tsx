import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";
import {
  GlassSurface,
  type GlassElevation,
  type GlassRefractionMode,
  type GlassVariant
} from "./GlassSurface";

export type GlassToolbarEdge = "top" | "bottom" | "floating";

export type GlassToolbarProps<T extends ElementType = "div"> = {
  as?: T;
  edge?: GlassToolbarEdge;
  variant?: GlassVariant;
  elevation?: GlassElevation;
  shape?: "capsule" | "pill" | "panel";
  refraction?: GlassRefractionMode;
  scrolled?: boolean;
  compact?: boolean;
  sheen?: boolean;
  dimmingScrim?: boolean;
  debugLabel?: string;
  className?: string;
  children?: ReactNode;
} & Omit<
  ComponentPropsWithoutRef<T>,
  | "as"
  | "edge"
  | "variant"
  | "elevation"
  | "shape"
  | "refraction"
  | "scrolled"
  | "compact"
  | "sheen"
  | "dimmingScrim"
  | "debugLabel"
  | "className"
  | "children"
>;

/**
 * Floating control ribbon, bottom telemetry bar, sticky action bar, or
 * centered bulk-selection floating bar.
 */
export function GlassToolbar<T extends ElementType = "div">({
  as,
  edge = "floating",
  variant = "regular",
  elevation = "float",
  shape = "capsule",
  refraction = "auto",
  scrolled,
  compact = false,
  sheen = false,
  dimmingScrim = false,
  debugLabel,
  className,
  children,
  ...rest
}: GlassToolbarProps<T>) {
  const classes = className ? `lg-toolbar ${className}` : "lg-toolbar";
  const extra = rest as Record<string, unknown>;
  const role = extra.role ?? "toolbar";

  return (
    <GlassSurface
      {...extra}
      as={(as ?? "div") as ElementType}
      role={role}
      variant={variant}
      elevation={elevation}
      shape={shape}
      refraction={refraction}
      sheen={sheen}
      dimmingScrim={dimmingScrim}
      scrolled={scrolled}
      debugLabel={debugLabel}
      componentName="GlassToolbar"
      className={classes}
      data-lg-toolbar="true"
      data-edge={edge}
      data-compact={compact ? "true" : undefined}
    >
      {children}
    </GlassSurface>
  );
}
