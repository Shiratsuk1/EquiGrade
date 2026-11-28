import { describe, expect, it } from "vitest";
import {
  detectGlassCapabilities,
  evaluatePerformanceTier,
  isChromiumEngine
} from "../optics/capabilities";
import {
  DEFAULT_MAX_OPTICAL_SURFACES,
  OpticalFilterBudget
} from "../optics/GlassFilterRegistry";

describe("optics/capabilities", () => {
  it("detects Chromium/Electron engines accurately and excludes Safari/Firefox from SVG backdrop URL filters", () => {
    expect(
      isChromiumEngine(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) app/1.0 Chrome/136.0.0.0 Electron/43.3.0 Safari/537.36"
      )
    ).toBe(true);
    expect(
      isChromiumEngine(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
      )
    ).toBe(false);
    expect(
      isChromiumEngine("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0")
    ).toBe(false);
  });

  it("resolves accessibility media queries and performance tiers cleanly", () => {
    expect(evaluatePerformanceTier(2, 8)).toBe("low");
    expect(evaluatePerformanceTier(4, 4)).toBe("balanced");
    expect(evaluatePerformanceTier(16, 32)).toBe("high");

    const electronCaps = detectGlassCapabilities({
      userAgent: "Chrome/136.0.0.0 Electron/43.3.0",
      cssSupports: () => true,
      matchMedia: (q) => ({
        matches: q.includes("prefers-color-scheme: dark") || q.includes("prefers-reduced-motion")
      }),
      hardwareConcurrency: 12,
      deviceMemory: 16
    });
    expect(electronCaps.supportsBackdropFilter).toBe(true);
    expect(electronCaps.supportsSvgBackdropRefraction).toBe(true);
    expect(electronCaps.prefersColorScheme).toBe("dark");
    expect(electronCaps.prefersReducedMotion).toBe(true);
    expect(electronCaps.prefersReducedTransparency).toBe(false);
    expect(electronCaps.performanceTier).toBe("high");

    const safariReducedCaps = detectGlassCapabilities({
      userAgent: "Version/18.0 Safari/605.1.15",
      cssSupports: (_p, v) => !v.includes("url("),
      matchMedia: (q) => ({
        matches: q.includes("prefers-reduced-transparency") || q.includes("prefers-contrast: more")
      }),
      hardwareConcurrency: 2,
      deviceMemory: 2
    });
    expect(safariReducedCaps.supportsBackdropFilter).toBe(true);
    expect(safariReducedCaps.supportsSvgBackdropRefraction).toBe(false);
    expect(safariReducedCaps.prefersReducedTransparency).toBe(true);
    expect(safariReducedCaps.prefersContrastMore).toBe(true);
    expect(safariReducedCaps.performanceTier).toBe("low");
  });
});

describe("optics/OpticalFilterBudget", () => {
  it("enforces maxOpticalSurfaces cap, deduplicates shared filter IDs, and releases slots cleanly", () => {
    expect(DEFAULT_MAX_OPTICAL_SURFACES).toBe(4);
    const budget = new OpticalFilterBudget(4);

    const f1 = budget.acquire("s1", { shape: "capsule" });
    const f2 = budget.acquire("s2", { shape: "capsule" });
    const f3 = budget.acquire("s3", { shape: "pill" });
    const f4 = budget.acquire("s4", { shape: "capsule" });
    const f5 = budget.acquire("s5", { shape: "pill" });

    expect(f1).not.toBeNull();
    expect(f2?.filterId).toBe(f1?.filterId);
    expect(f3).not.toBeNull();
    expect(f4).not.toBeNull();
    // 5th concurrent surface must be denied to protect 60fps frame budget
    expect(f5).toBeNull();

    // 4 active slots, but only 2 deduplicated SVG <filter> definitions (capsule + pill)
    expect(budget.getActiveSlotCount()).toBe(4);
    expect(budget.getActiveFilters()).toHaveLength(2);

    // Re-acquiring an existing surface ID is idempotent
    expect(budget.acquire("s1", { shape: "capsule" })?.filterId).toBe(f1?.filterId);
    expect(budget.getActiveSlotCount()).toBe(4);

    // Releasing s3 frees slot AND removes the pill filter since its refcount drops to 0
    expect(budget.release("s3")).toBe(true);
    expect(budget.getActiveSlotCount()).toBe(3);
    expect(budget.getActiveFilters()).toHaveLength(1);

    // Now s5 can acquire
    const f5Retry = budget.acquire("s5", { shape: "pill" });
    expect(f5Retry).not.toBeNull();
    expect(budget.getActiveSlotCount()).toBe(4);
    expect(budget.getActiveFilters()).toHaveLength(2);
  });
});
