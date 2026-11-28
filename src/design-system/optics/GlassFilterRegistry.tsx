import { useEffect, useState } from "react";
import {
  generateRefractionMap,
  type RefractionMapResult,
  type RefractionMapSpec
} from "./refractionMap";

export const DEFAULT_MAX_OPTICAL_SURFACES = 4;

/**
 * Deterministic concurrency budget & deduplicated filter pool for Tier A
 * SVG <feDisplacementMap> optical refraction surfaces.
 *
 * Enforces the 60fps spec invariant: at most `maxSurfaces` (default 4)
 * simultaneous optical refraction surfaces on screen; excess surfaces seamlessly
 * fall back to Tier B GPU vibrancy without flicker or errors.
 */
export class OpticalFilterBudget {
  private maxSurfaces: number;
  private readonly slotToFilter = new Map<string, RefractionMapResult>();
  private readonly filterRefCounts = new Map<string, { result: RefractionMapResult; count: number }>();
  private readonly listeners = new Set<() => void>();
  private notifyScheduled = false;

  constructor(maxSurfaces = DEFAULT_MAX_OPTICAL_SURFACES) {
    this.maxSurfaces = Math.max(0, Math.floor(maxSurfaces));
  }

  getMaxSurfaces(): number {
    return this.maxSurfaces;
  }

  setMaxSurfaces(nextMax: number): void {
    const normalized = Math.max(0, Math.floor(nextMax));
    if (normalized === this.maxSurfaces) return;
    this.maxSurfaces = normalized;
    this.scheduleNotify();
  }

  getActiveSlotCount(): number {
    return this.slotToFilter.size;
  }

  hasSlot(surfaceId: string): boolean {
    return this.slotToFilter.has(surfaceId);
  }

  acquire(surfaceId: string, spec: RefractionMapSpec): RefractionMapResult | null {
    const existing = this.slotToFilter.get(surfaceId);
    const nextResult = generateRefractionMap(spec);

    if (existing) {
      if (existing.filterId === nextResult.filterId) {
        return existing;
      }
      this.decrementFilter(existing.filterId);
      this.slotToFilter.set(surfaceId, nextResult);
      this.incrementFilter(nextResult);
      this.scheduleNotify();
      return nextResult;
    }

    if (this.slotToFilter.size >= this.maxSurfaces) {
      return null;
    }

    this.slotToFilter.set(surfaceId, nextResult);
    this.incrementFilter(nextResult);
    this.scheduleNotify();
    return nextResult;
  }

  release(surfaceId: string): boolean {
    const existing = this.slotToFilter.get(surfaceId);
    if (!existing) return false;
    this.slotToFilter.delete(surfaceId);
    this.decrementFilter(existing.filterId);
    this.scheduleNotify();
    return true;
  }

  getActiveFilters(): RefractionMapResult[] {
    const list: RefractionMapResult[] = [];
    for (const entry of this.filterRefCounts.values()) {
      list.push(entry.result);
    }
    return list;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private incrementFilter(result: RefractionMapResult): void {
    const entry = this.filterRefCounts.get(result.filterId);
    if (entry) {
      entry.count += 1;
    } else {
      this.filterRefCounts.set(result.filterId, { result, count: 1 });
    }
  }

  private decrementFilter(filterId: string): void {
    const entry = this.filterRefCounts.get(filterId);
    if (!entry) return;
    if (entry.count <= 1) {
      this.filterRefCounts.delete(filterId);
    } else {
      entry.count -= 1;
    }
  }

  private scheduleNotify(): void {
    if (this.notifyScheduled || this.listeners.size === 0) return;
    this.notifyScheduled = true;
    const flush = () => {
      this.notifyScheduled = false;
      for (const listener of this.listeners) {
        listener();
      }
    };
    if (typeof queueMicrotask === "function") {
      queueMicrotask(flush);
    } else {
      Promise.resolve().then(flush).catch(() => undefined);
    }
  }
}

export interface GlassFilterRegistryProps {
  budget: OpticalFilterBudget;
}

/**
 * Singleton hidden SVG <defs> host rendered once by GlassProvider (placed after
 * children so both SSR and client renders include every acquired filter ID).
 */
export function GlassFilterRegistry({ budget }: GlassFilterRegistryProps) {
  const [, setVersion] = useState(0);

  useEffect(() => {
    return budget.subscribe(() => {
      setVersion((v) => v + 1);
    });
  }, [budget]);

  const filters = budget.getActiveFilters();

  return (
    <svg
      className="lg-filter-registry"
      aria-hidden="true"
      focusable="false"
      data-lg-filter-registry="true"
      data-active-filters={filters.length}
      data-active-slots={budget.getActiveSlotCount()}
    >
      <defs>
        {filters.map((item) => (
          <filter
            key={item.filterId}
            id={item.filterId}
            x="0%"
            y="0%"
            width="100%"
            height="100%"
            filterUnits="objectBoundingBox"
            primitiveUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feImage
              href={item.dataUri}
              x="0"
              y="0"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="lg-displacement-map"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="lg-displacement-map"
              scale={item.spec.maxDisplacementPx}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        ))}
      </defs>
    </svg>
  );
}
