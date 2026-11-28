import {
  useEffect,
  type ComponentPropsWithoutRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from "react";
import { GlassPortalBoundary } from "../context/GlassContext";
import { GlassSurface, type GlassElevation, type GlassVariant } from "./GlassSurface";

export type GlassSheetPlacement = "inline" | "center" | "left" | "right" | "bottom";

export interface GlassSheetProps extends Omit<ComponentPropsWithoutRef<"div">, "children"> {
  open?: boolean;
  onClose?: () => void;
  placement?: GlassSheetPlacement;
  variant?: GlassVariant;
  elevation?: GlassElevation;
  /** Renders a pure-color dimming scrim behind the sheet (zero backdrop-filter). */
  scrim?: boolean;
  closeOnEscape?: boolean;
  closeOnScrimClick?: boolean;
  /** Resets parent glassDepth to 0 for detached overlay/modal sheets (default: placement !== "inline"). */
  portalBoundary?: boolean;
  debugLabel?: string;
  scrimClassName?: string;
  children?: ReactNode;
}

/**
 * Large floating glass container for modals, command palettes, and collapsible
 * side rails. Always uses Tier B GPU vibrancy fast path (never consumes Tier A
 * SVG displacement budget).
 */
export function GlassSheet({
  open = true,
  onClose,
  placement = "inline",
  variant = "regular",
  elevation,
  scrim = false,
  closeOnEscape = true,
  closeOnScrimClick = true,
  portalBoundary,
  debugLabel,
  className,
  scrimClassName,
  children,
  ...rest
}: GlassSheetProps) {
  const usePortalBoundary = portalBoundary ?? placement !== "inline";
  const resolvedElevation: GlassElevation =
    elevation ?? (placement === "inline" ? "float" : "overlay");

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

  const sheetClasses = className ? `lg-sheet ${className}` : "lg-sheet";
  const surface = (
    <GlassSurface
      {...rest}
      as="div"
      variant={variant}
      elevation={resolvedElevation}
      shape="sheet"
      refraction="vibrancy"
      debugLabel={debugLabel}
      componentName="GlassSheet"
      className={sheetClasses}
      data-lg-sheet="true"
      data-placement={placement}
    >
      {children}
    </GlassSurface>
  );

  const wrapped = scrim ? (
    <div
      className={scrimClassName ? `lg-sheet-scrim ${scrimClassName}` : "lg-sheet-scrim"}
      data-lg-scrim="true"
      data-placement={placement}
      onClick={(event: ReactMouseEvent<HTMLDivElement>) => {
        if (closeOnScrimClick && event.target === event.currentTarget) {
          onClose?.();
        }
      }}
    >
      {surface}
    </div>
  ) : (
    surface
  );

  return usePortalBoundary ? <GlassPortalBoundary>{wrapped}</GlassPortalBoundary> : wrapped;
}
