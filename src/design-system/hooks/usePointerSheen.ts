import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

export interface UsePointerSheenOptions {
  enabled: boolean;
}

export interface PointerSheenBindings<T extends HTMLElement = HTMLElement> {
  onPointerMove: (event: ReactPointerEvent<T>) => void;
  onPointerLeave: (event: ReactPointerEvent<T>) => void;
}

/**
 * rAF-throttled pointer specular sheen controller.
 * Writes normalized coordinates directly to element CSS custom properties
 * (--lg-pointer-x, --lg-pointer-y, --lg-sheen-opacity) with zero React re-renders.
 */
export function usePointerSheen<T extends HTMLElement = HTMLElement>({
  enabled
}: UsePointerSheenOptions): PointerSheenBindings<T> {
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<{ target: T; x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingRef.current = null;
    };
  }, []);

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<T>) => {
      if (!enabled) return;
      const target = event.currentTarget;
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const x = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
      const y = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));
      pendingRef.current = { target, x, y };

      if (rafRef.current !== null) return;
      const schedule =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame
          : (cb: FrameRequestCallback) => {
              cb(0);
              return 0;
            };

      rafRef.current = schedule(() => {
        rafRef.current = null;
        const payload = pendingRef.current;
        pendingRef.current = null;
        if (!payload) return;
        payload.target.style.setProperty("--lg-pointer-x", `${payload.x.toFixed(1)}%`);
        payload.target.style.setProperty("--lg-pointer-y", `${payload.y.toFixed(1)}%`);
        payload.target.style.setProperty("--lg-sheen-opacity", "1");
      });
    },
    [enabled]
  );

  const onPointerLeave = useCallback(
    (event: ReactPointerEvent<T>) => {
      if (!enabled) return;
      if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingRef.current = null;
      event.currentTarget.style.setProperty("--lg-sheen-opacity", "0");
    },
    [enabled]
  );

  return { onPointerMove, onPointerLeave };
}
