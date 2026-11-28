import { useEffect, useMemo, useState, type RefObject } from "react";

export interface VirtualListRange {
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  virtualized: boolean;
}

export interface VirtualListOptions {
  totalCount: number;
  estimatedRowHeight?: number;
  overscan?: number;
  /** Only activate windowing when row count exceeds this threshold. */
  threshold?: number;
  containerRef?: RefObject<HTMLElement | null>;
}

/** Pure range calculator for deterministic unit testing and React hook reuse. */
export function computeVirtualWindow(params: {
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  estimatedRowHeight: number;
  overscan: number;
  threshold: number;
}): VirtualListRange {
  const { totalCount, scrollTop, viewportHeight, estimatedRowHeight, overscan, threshold } = params;
  if (totalCount <= 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, virtualized: false };
  }
  if (totalCount <= threshold || viewportHeight <= 0 || estimatedRowHeight <= 0) {
    return {
      startIndex: 0,
      endIndex: totalCount,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      virtualized: false
    };
  }

  const safeScrollTop = Math.max(0, scrollTop);
  const firstVisible = Math.floor(safeScrollTop / estimatedRowHeight);
  const visibleCount = Math.max(1, Math.ceil(viewportHeight / estimatedRowHeight));
  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(totalCount, firstVisible + visibleCount + overscan);
  const topSpacerPx = startIndex * estimatedRowHeight;
  const bottomSpacerPx = Math.max(0, (totalCount - endIndex) * estimatedRowHeight);

  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    virtualized: true
  };
}

export function useVirtualHistoryList(options: VirtualListOptions): VirtualListRange {
  const {
    totalCount,
    estimatedRowHeight = 64,
    overscan = 8,
    threshold = 80,
    containerRef
  } = options;

  const [metrics, setMetrics] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: 0
  });

  useEffect(() => {
    const element = containerRef?.current;
    if (!element || totalCount <= threshold) {
      setMetrics((prev) => (prev.viewportHeight === 0 && prev.scrollTop === 0 ? prev : { scrollTop: 0, viewportHeight: 0 }));
      return;
    }

    let rafId: number | null = null;
    const sync = () => {
      rafId = null;
      const nextScrollTop = element.scrollTop;
      const nextViewportHeight = element.clientHeight;
      setMetrics((prev) =>
        prev.scrollTop === nextScrollTop && prev.viewportHeight === nextViewportHeight
          ? prev
          : { scrollTop: nextScrollTop, viewportHeight: nextViewportHeight }
      );
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(sync);
    };

    sync();
    element.addEventListener("scroll", scheduleSync, { passive: true });
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleSync) : null;
    resizeObserver?.observe(element);

    return () => {
      element.removeEventListener("scroll", scheduleSync);
      resizeObserver?.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [containerRef, totalCount, threshold]);

  return useMemo(
    () =>
      computeVirtualWindow({
        totalCount,
        scrollTop: metrics.scrollTop,
        viewportHeight: metrics.viewportHeight,
        estimatedRowHeight,
        overscan,
        threshold
      }),
    [totalCount, metrics.scrollTop, metrics.viewportHeight, estimatedRowHeight, overscan, threshold]
  );
}
