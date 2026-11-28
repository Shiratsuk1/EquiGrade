import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";
import { GlassSurface, type GlassRefractionMode, type GlassVariant } from "./GlassSurface";

export type GlassNavBarPosition = "fixed" | "sticky" | "relative";

export type GlassNavBarProps<T extends ElementType = "header"> = {
  as?: T;
  variant?: GlassVariant;
  shape?: "capsule" | "panel";
  refraction?: GlassRefractionMode;
  position?: GlassNavBarPosition;
  scrolled?: boolean;
  compact?: boolean;
  sheen?: boolean;
  debugLabel?: string;
  className?: string;
  children?: ReactNode;
} & Omit<
  ComponentPropsWithoutRef<T>,
  "as" | "variant" | "shape" | "refraction" | "position" | "scrolled" | "compact" | "sheen" | "debugLabel" | "className" | "children"
>;

/**
 * Floating top navigation chrome shell.
 * Establishes glassDepth + 1 so inner links/chips must use GlassControl.
 */
export function GlassNavBar<T extends ElementType = "header">({
  as,
  variant = "regular",
  shape = "capsule",
  refraction = "auto",
  position = "fixed",
  scrolled,
  compact = false,
  sheen = true,
  debugLabel,
  className,
  children,
  ...rest
}: GlassNavBarProps<T>) {
  const classes = className ? `lg-navbar ${className}` : "lg-navbar";
  return (
    <GlassSurface
      {...(rest as Record<string, unknown>)}
      as={(as ?? "header") as ElementType}
      variant={variant}
      elevation="chrome"
      shape={shape}
      refraction={refraction}
      sheen={sheen}
      scrolled={scrolled}
      debugLabel={debugLabel}
      componentName="GlassNavBar"
      className={classes}
      data-lg-navbar="true"
      data-position={position}
      data-compact={compact ? "true" : undefined}
    >
      {children}
    </GlassSurface>
  );
}
