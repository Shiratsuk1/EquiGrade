import type { CSSProperties } from "react";

export type ScrollEdgeDirection =
  | "top"
  | "bottom"
  | "both"
  | "left"
  | "right"
  | "horizontal";

export type ScrollEdgeVeilMode = "mask" | "scrim" | "hybrid";
export type ScrollEdgeVeilPlacement = "sticky" | "fixed" | "absolute";

export interface ScrollEdgeVeilProps {
  edge: ScrollEdgeDirection;
  mode?: ScrollEdgeVeilMode;
  placement?: ScrollEdgeVeilPlacement;
  /** Toggle visibility for single-edge veils (or both sides if activeStart/activeEnd omitted). */
  active?: boolean;
  /** Fine-grained start edge active state (top for "both", left for "horizontal"). */
  activeStart?: boolean;
  /** Fine-grained end edge active state (bottom for "both", right for "horizontal"). */
  activeEnd?: boolean;
  /** Fade span in px (defaults to CSS --lg-edge-veil-height: 36px). */
  size?: number;
  /** Alias for `size` (spec §9.1 compatibility). */
  height?: number;
  /** Solid outer edge seal band in px (prevents scrolled text peeking in 0..8px outer chrome gap). */
  sealPx?: number;
  className?: string;
  style?: CSSProperties;
}

export interface ScrollMaskStyleOptions {
  axis: "vertical" | "horizontal";
  sizePx?: number;
  fadeStart?: boolean;
  fadeEnd?: boolean;
}

/**
 * Pure helper generating native CSS `mask-image` gradients for directly feathering
 * horizontal pill strips or vertical scroll containers without extra overlay DOM.
 */
export function getScrollMaskStyle({
  axis,
  sizePx = 24,
  fadeStart = false,
  fadeEnd = false
}: ScrollMaskStyleOptions): CSSProperties {
  if (!fadeStart && !fadeEnd) {
    return {};
  }
  const direction = axis === "horizontal" ? "to right" : "to bottom";
  const startStop = fadeStart ? `transparent 0px, #000 ${sizePx}px` : "#000 0px";
  const endStop = fadeEnd
    ? `#000 calc(100% - ${sizePx}px), transparent 100%`
    : "#000 100%";
  const gradient = `linear-gradient(${direction}, ${startStop}, ${endStop})`;
  return {
    WebkitMaskImage: gradient,
    maskImage: gradient
  };
}

/**
 * Scroll Edge Effects veil component.
 * Eliminates hard cutoff lines when L1 content glides beneath L2 floating glass
 * controls or clips along horizontal/vertical scroll boundaries.
 * Always pointer-events: none and aria-hidden="true".
 */
export function ScrollEdgeVeil({
  edge,
  mode = "scrim",
  placement = "sticky",
  active = true,
  activeStart,
  activeEnd,
  size,
  height,
  sealPx,
  className,
  style
}: ScrollEdgeVeilProps) {
  const resolvedSize = size ?? height;
  const baseStyle: CSSProperties = {
    ...style,
    ...(resolvedSize !== undefined ? { "--lg-veil-size": `${resolvedSize}px` } : {}),
    ...(sealPx !== undefined ? { "--lg-veil-seal": `${sealPx}px` } : {})
  } as CSSProperties;

  const renderSingle = (singleEdge: "top" | "bottom" | "left" | "right", isVisible: boolean) => {
    const classes = className ? `lg-edge-veil ${className}` : "lg-edge-veil";
    return (
      <div
        key={singleEdge}
        className={classes}
        style={baseStyle}
        aria-hidden="true"
        data-lg-edge-veil="true"
        data-edge={singleEdge}
        data-mode={mode}
        data-placement={placement}
        data-active={isVisible ? "true" : "false"}
      />
    );
  };

  if (edge === "both") {
    return (
      <div className="lg-edge-veil-pair" aria-hidden="true" data-lg-edge-veil-pair="vertical">
        {renderSingle("top", activeStart ?? active)}
        {renderSingle("bottom", activeEnd ?? active)}
      </div>
    );
  }

  if (edge === "horizontal") {
    return (
      <div className="lg-edge-veil-pair" aria-hidden="true" data-lg-edge-veil-pair="horizontal">
        {renderSingle("left", activeStart ?? active)}
        {renderSingle("right", activeEnd ?? active)}
      </div>
    );
  }

  return renderSingle(edge, active);
}
