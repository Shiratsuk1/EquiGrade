import { useEffect, useState, type RefObject } from "react";

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}

export interface ScrollEdgeState {
  canScrollTop: boolean;
  canScrollBottom: boolean;
  scrolledTop: boolean;
  scrolledBottom: boolean;
  progressTop: number;
  progressBottom: number;
  canScrollLeft: boolean;
  canScrollRight: boolean;
  scrolledLeft: boolean;
  scrolledRight: boolean;
  progressLeft: number;
  progressRight: number;
}

export const DEFAULT_SCROLL_EDGE_THRESHOLD_PX = 2;
export const DEFAULT_SCROLL_EDGE_FADE_SPAN_PX = 28;

const INITIAL_STATE: ScrollEdgeState = {
  canScrollTop: false,
  canScrollBottom: false,
  scrolledTop: false,
  scrolledBottom: false,
  progressTop: 0,
  progressBottom: 0,
  canScrollLeft: false,
  canScrollRight: false,
  scrolledLeft: false,
  scrolledRight: false,
  progressLeft: 0,
  progressRight: 0
};

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/**
 * Pure deterministic scroll-edge state calculator (Node-testable).
 * Matches spec §8.1: threshold = 2px for scrolled state activation.
 */
export function computeScrollEdgeState(
  metrics: ScrollMetrics,
  thresholdPx = DEFAULT_SCROLL_EDGE_THRESHOLD_PX,
  fadeSpanPx = DEFAULT_SCROLL_EDGE_FADE_SPAN_PX
): ScrollEdgeState {
  const maxY = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const maxX = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
  const top = Math.max(0, metrics.scrollTop);
  const remainingBottom = Math.max(0, maxY - top);
  const left = Math.max(0, metrics.scrollLeft);
  const remainingRight = Math.max(0, maxX - left);

  const safeSpan = Math.max(1, fadeSpanPx);
  const canScrollTop = top > thresholdPx;
  const canScrollBottom = remainingBottom > thresholdPx;
  const canScrollLeft = left > thresholdPx;
  const canScrollRight = remainingRight > thresholdPx;

  return {
    canScrollTop,
    canScrollBottom,
    scrolledTop: canScrollTop,
    scrolledBottom: canScrollBottom,
    progressTop: clamp01(top / safeSpan),
    progressBottom: clamp01(remainingBottom / safeSpan),
    canScrollLeft,
    canScrollRight,
    scrolledLeft: canScrollLeft,
    scrolledRight: canScrollRight,
    progressLeft: clamp01(left / safeSpan),
    progressRight: clamp01(remainingRight / safeSpan)
  };
}

function areStatesEqual(a: ScrollEdgeState, b: ScrollEdgeState): boolean {
  return (
    a.canScrollTop === b.canScrollTop &&
    a.canScrollBottom === b.canScrollBottom &&
    a.canScrollLeft === b.canScrollLeft &&
    a.canScrollRight === b.canScrollRight &&
    Math.abs(a.progressTop - b.progressTop) < 0.02 &&
    Math.abs(a.progressBottom - b.progressBottom) < 0.02 &&
    Math.abs(a.progressLeft - b.progressLeft) < 0.02 &&
    Math.abs(a.progressRight - b.progressRight) < 0.02
  );
}

export interface UseScrollEdgeStateOptions {
  thresholdPx?: number;
  fadeSpanPx?: number;
  /** Optional dependency hint to force re-measurement when async list data changes. */
  deps?: ReadonlyArray<unknown>;
}

/**
 * Passive scroll + ResizeObserver + MutationObserver hook monitoring vertical &
 * horizontal pass-through scroll boundaries for ScrollEdgeVeil and sticky glass
 * headers. Automatically re-measures when async children expand scrollWidth or
 * scrollHeight without resizing the outer container box.
 */
export function useScrollEdgeState(
  containerRef: RefObject<HTMLElement | null>,
  options?: UseScrollEdgeStateOptions
): ScrollEdgeState {
  const thresholdPx = options?.thresholdPx ?? DEFAULT_SCROLL_EDGE_THRESHOLD_PX;
  const fadeSpanPx = options?.fadeSpanPx ?? DEFAULT_SCROLL_EDGE_FADE_SPAN_PX;
  const depKey = options?.deps ? options.deps.map((v) => String(v)).join("|") : "";
  const [state, setState] = useState<ScrollEdgeState>(INITIAL_STATE);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let rafId: number | null = null;
    const measure = () => {
      rafId = null;
      const next = computeScrollEdgeState(
        {
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          scrollLeft: el.scrollLeft,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth
        },
        thresholdPx,
        fadeSpanPx
      );
      setState((prev) => (areStatesEqual(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(measure);
      } else {
        measure();
      }
    };

    measure();
    el.addEventListener("scroll", scheduleMeasure, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    let observedChild: Element | null = null;
    const syncObservedChild = () => {
      if (!resizeObserver) return;
      const nextChild = el.firstElementChild;
      if (nextChild === observedChild) return;
      if (observedChild) resizeObserver.unobserve(observedChild);
      if (nextChild) resizeObserver.observe(nextChild);
      observedChild = nextChild;
    };

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(el);
      syncObservedChild();
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        syncObservedChild();
        scheduleMeasure();
      });
      mutationObserver.observe(el, { childList: true, subtree: true });
    }

    return () => {
      el.removeEventListener("scroll", scheduleMeasure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [containerRef, thresholdPx, fadeSpanPx, depKey]);

  return state;
}
