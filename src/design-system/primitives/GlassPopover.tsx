import {
  useEffect,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type ReactNode
} from "react";
import { GlassPortalBoundary } from "../context/GlassContext";
import { GlassSurface, type GlassVariant } from "./GlassSurface";

export type GlassPopoverPlacement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "top-end";

export interface PopoverRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface PopoverSize {
  width: number;
  height: number;
}

export interface PopoverCoordinates {
  top: number;
  left: number;
  resolvedPlacement: GlassPopoverPlacement;
}

/**
 * Pure viewport-clamping & flip calculator for anchored GlassPopovers.
 * Enforces the 16px viewport margin rule (spec §9.1).
 */
export function clampPopoverPosition(
  anchor: PopoverRect,
  popover: PopoverSize,
  viewport: PopoverSize,
  placement: GlassPopoverPlacement = "bottom-end",
  offset = 8,
  viewportPadding = 16
): PopoverCoordinates {
  const preferTop = placement.startsWith("top");
  const alignEnd = placement.endsWith("end");

  const spaceBelow = viewport.height - (anchor.top + anchor.height) - viewportPadding;
  const spaceAbove = anchor.top - viewportPadding;

  let resolvedVertical: "top" | "bottom" = preferTop ? "top" : "bottom";
  if (!preferTop && spaceBelow < popover.height + offset && spaceAbove > spaceBelow) {
    resolvedVertical = "top";
  } else if (preferTop && spaceAbove < popover.height + offset && spaceBelow > spaceAbove) {
    resolvedVertical = "bottom";
  }

  let top =
    resolvedVertical === "bottom"
      ? anchor.top + anchor.height + offset
      : anchor.top - popover.height - offset;

  let left = alignEnd ? anchor.left + anchor.width - popover.width : anchor.left;

  const maxLeft = Math.max(viewportPadding, viewport.width - popover.width - viewportPadding);
  const maxTop = Math.max(viewportPadding, viewport.height - popover.height - viewportPadding);

  left = Math.min(Math.max(left, viewportPadding), maxLeft);
  top = Math.min(Math.max(top, viewportPadding), maxTop);

  const resolvedPlacement: GlassPopoverPlacement = `${resolvedVertical}-${alignEnd ? "end" : "start"}`;
  return { top: Math.round(top), left: Math.round(left), resolvedPlacement };
}

export interface GlassPopoverProps extends Omit<ComponentPropsWithoutRef<"div">, "children"> {
  open?: boolean;
  onClose?: () => void;
  closeOnEscape?: boolean;
  variant?: GlassVariant;
  /** Resets parent glassDepth to 0 so popovers triggered from a GlassNavBar never false-trigger Glass-on-Glass. */
  portalBoundary?: boolean;
  anchorRect?: PopoverRect | null;
  estimatedSize?: PopoverSize;
  placement?: GlassPopoverPlacement;
  offset?: number;
  viewportPadding?: number;
  debugLabel?: string;
  children?: ReactNode;
}

/**
 * Compact anchored floating popover menu/panel.
 * Uses built-in GlassPortalBoundary + Tier B GPU vibrancy fast path.
 */
export function GlassPopover({
  open = true,
  onClose,
  closeOnEscape = true,
  variant = "regular",
  portalBoundary = true,
  anchorRect = null,
  estimatedSize = { width: 280, height: 220 },
  placement = "bottom-end",
  offset = 8,
  viewportPadding = 16,
  debugLabel,
  className,
  style,
  children,
  ...rest
}: GlassPopoverProps) {
  useEffect(() => {
    if (!open || !closeOnEscape || !onClose || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, closeOnEscape, onClose]);

  if (!open) return null;

  let computedStyle: CSSProperties = style ?? {};
  let resolvedPlacement = placement;

  if (anchorRect) {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    const coords = clampPopoverPosition(
      anchorRect,
      estimatedSize,
      { width: vw, height: vh },
      placement,
      offset,
      viewportPadding
    );
    resolvedPlacement = coords.resolvedPlacement;
    computedStyle = {
      ...computedStyle,
      top: `${coords.top}px`,
      left: `${coords.left}px`
    };
  }

  const classes = className ? `lg-popover ${className}` : "lg-popover";
  const content = (
    <GlassSurface
      {...rest}
      as="div"
      variant={variant}
      elevation="overlay"
      shape="panel"
      refraction="vibrancy"
      debugLabel={debugLabel}
      componentName="GlassPopover"
      className={classes}
      style={computedStyle}
      data-lg-popover="true"
      data-placement={resolvedPlacement}
    >
      {children}
    </GlassSurface>
  );

  return portalBoundary ? <GlassPortalBoundary>{content}</GlassPortalBoundary> : content;
}
