import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  clampPopoverPosition,
  computeScrollEdgeState,
  getScrollMaskStyle,
  GlassControl,
  GlassNavBar,
  GlassPopover,
  GlassPortalBoundary,
  GlassProvider,
  GlassSheet,
  GlassSurface,
  GlassToolbar,
  ScrollEdgeVeil,
  type GlassCapabilities,
  type GlassNestingViolation
} from "../index";

const chromiumHighCaps: Partial<GlassCapabilities> = {
  supportsBackdropFilter: true,
  supportsSvgBackdropRefraction: true,
  prefersReducedTransparency: false,
  prefersReducedMotion: false,
  prefersContrastMore: false,
  prefersColorScheme: "light",
  performanceTier: "high"
};

describe("Liquid Glass primitives & Anti-Glass-on-Glass guard", () => {
  it("blocks Glass-on-Glass nesting by auto-degrading nested GlassSurface and reporting violation", () => {
    const violations: GlassNestingViolation[] = [];
    const html = renderToStaticMarkup(
      <GlassProvider
        capabilitiesOverride={chromiumHighCaps}
        warnOnNestingViolation={false}
        onNestingViolation={(v) => violations.push(v)}
      >
        <GlassNavBar>
          <GlassControl as="a" href="/records?electron=1" active>
            Records
          </GlassControl>
          <GlassSurface debugLabel="forbidden-nested-pill" shape="pill">
            Nested
          </GlassSurface>
        </GlassNavBar>
      </GlassProvider>
    );

    expect(violations).toHaveLength(1);
    expect(violations[0].componentName).toBe("GlassSurface");
    expect(violations[0].debugLabel).toBe("forbidden-nested-pill");
    expect(violations[0].parentDepth).toBe(1);

    expect(html).toContain('data-lg-navbar="true"');
    expect(html).toContain('data-lg-control="true"');
    expect(html).toContain('href="/records?electron=1"');
    expect(html).toContain('data-glass-degraded="nested-inner"');
    expect(html).toContain('data-glass-depth="1"');
  });

  it("resets glassDepth at GlassPortalBoundary (e.g. GlassPopover inside GlassNavBar) while still guarding inner nesting", () => {
    const violations: GlassNestingViolation[] = [];
    const html = renderToStaticMarkup(
      <GlassProvider
        capabilitiesOverride={chromiumHighCaps}
        warnOnNestingViolation={false}
        onNestingViolation={(v) => violations.push(v)}
      >
        <GlassNavBar>
          <GlassPopover open debugLabel="diag-menu">
            <GlassControl as="button">Diagnostics</GlassControl>
          </GlassPopover>
        </GlassNavBar>
      </GlassProvider>
    );

    expect(violations).toHaveLength(0);
    expect(html).toContain('data-lg-popover="true"');
    expect(html).toContain('data-glass-refraction="vibrancy"');
    expect(html).not.toContain('data-glass-degraded="nested-inner"');

    // Nesting inside the portal itself must still trigger the guard
    const nestedPortalViolations: GlassNestingViolation[] = [];
    renderToStaticMarkup(
      <GlassProvider
        capabilitiesOverride={chromiumHighCaps}
        warnOnNestingViolation={false}
        onNestingViolation={(v) => nestedPortalViolations.push(v)}
      >
        <GlassNavBar>
          <GlassPortalBoundary>
            <GlassSheet open placement="center" scrim>
              <GlassSurface debugLabel="bad-inner-card">Inner</GlassSurface>
            </GlassSheet>
          </GlassPortalBoundary>
        </GlassNavBar>
      </GlassProvider>
    );
    expect(nestedPortalViolations).toHaveLength(1);
    expect(nestedPortalViolations[0].debugLabel).toBe("bad-inner-card");
    expect(nestedPortalViolations[0].parentDepth).toBe(1);
  });

  it("enforces maxOpticalSurfaces=4 cap and renders deduplicated SVG <filter> registry", () => {
    const html = renderToStaticMarkup(
      <GlassProvider capabilitiesOverride={chromiumHighCaps} maxOpticalSurfaces={4}>
        <GlassSurface shape="capsule" refraction="optical">1</GlassSurface>
        <GlassSurface shape="capsule" refraction="optical">2</GlassSurface>
        <GlassSurface shape="pill" refraction="optical">3</GlassSurface>
        <GlassSurface shape="capsule" refraction="optical">4</GlassSurface>
        <GlassSurface shape="pill" refraction="optical">5-overflow</GlassSurface>
      </GlassProvider>
    );

    const opticalMatches = html.match(/data-glass-refraction="optical"/g) ?? [];
    const fallbackMatches = html.match(/data-glass-budget-fallback="true"/g) ?? [];
    const filterTags = html.match(/<filter /g) ?? [];

    expect(opticalMatches).toHaveLength(4);
    expect(fallbackMatches).toHaveLength(1);
    // 4 active slots share only 2 unique shapes (capsule + pill)
    expect(filterTags).toHaveLength(2);
    expect(html).toContain('data-lg-filter-registry="true"');
    expect(html).toContain('data-active-slots="4"');
    expect(html).toContain('data-active-filters="2"');
  });

  it("applies accessibility & material degradation matrix cleanly", () => {
    const solidHtml = renderToStaticMarkup(
      <GlassProvider capabilitiesOverride={chromiumHighCaps} materialMode="solid">
        <GlassToolbar edge="bottom" sheen>
          <GlassControl shortcut="Ctrl+K" loading>
            Run
          </GlassControl>
        </GlassToolbar>
      </GlassProvider>
    );
    expect(solidHtml).toContain('data-glass-degraded="reduced-transparency"');
    expect(solidHtml).toContain('data-glass-refraction="none"');
    expect(solidHtml).toContain('data-glass-sheen="false"');
    expect(solidHtml).toContain('aria-busy="true"');
    expect(solidHtml).toContain("Ctrl+K");

    const highContrastHtml = renderToStaticMarkup(
      <GlassProvider
        capabilitiesOverride={{ ...chromiumHighCaps, prefersContrastMore: true }}
      >
        <GlassSurface shape="capsule">HC</GlassSurface>
      </GlassProvider>
    );
    expect(highContrastHtml).toContain('data-glass-degraded="high-contrast"');

    const reducedMotionHtml = renderToStaticMarkup(
      <GlassProvider
        capabilitiesOverride={{ ...chromiumHighCaps, prefersReducedMotion: true }}
      >
        <GlassNavBar sheen>Nav</GlassNavBar>
      </GlassProvider>
    );
    expect(reducedMotionHtml).toContain('data-glass-sheen="false"');

    const nonChromiumHtml = renderToStaticMarkup(
      <GlassProvider
        capabilitiesOverride={{ ...chromiumHighCaps, supportsSvgBackdropRefraction: false }}
      >
        <GlassSurface shape="capsule" refraction="optical">Fallback</GlassSurface>
      </GlassProvider>
    );
    expect(nonChromiumHtml).toContain('data-glass-refraction="vibrancy"');
    expect(nonChromiumHtml).not.toContain("<filter ");
  });

  it("supports clear variant with Apple HIG 35% dimming scrim and GlassSheet scrim without blur", () => {
    const html = renderToStaticMarkup(
      <GlassProvider capabilitiesOverride={chromiumHighCaps}>
        <GlassToolbar variant="clear" dimmingScrim>
          Clear Bar
        </GlassToolbar>
        <GlassSheet open placement="center" scrim>
          Modal Body
        </GlassSheet>
      </GlassProvider>
    );

    expect(html).toContain('data-glass-variant="clear"');
    expect(html).toContain('data-glass-dimming-scrim="true"');
    expect(html).toContain('data-lg-scrim="true"');
    expect(html).toContain('data-lg-sheet="true"');
  });

  it("renders ScrollEdgeVeil for vertical and horizontal directions and computes scroll mask styles", () => {
    const verticalBoth = renderToStaticMarkup(
      <ScrollEdgeVeil edge="both" height={36} sealPx={10} activeStart={true} activeEnd={false} />
    );
    expect(verticalBoth).toContain('data-lg-edge-veil-pair="vertical"');
    expect(verticalBoth).toContain('data-edge="top"');
    expect(verticalBoth).toContain('data-edge="bottom"');
    expect(verticalBoth).toContain("--lg-veil-size:36px");
    expect(verticalBoth).toContain("--lg-veil-seal:10px");

    const horizontal = renderToStaticMarkup(
      <ScrollEdgeVeil edge="horizontal" mode="hybrid" size={20} activeStart={false} activeEnd={true} />
    );
    expect(horizontal).toContain('data-lg-edge-veil-pair="horizontal"');
    expect(horizontal).toContain('data-edge="left"');
    expect(horizontal).toContain('data-edge="right"');
    expect(horizontal).toContain('data-mode="hybrid"');

    const maskNone = getScrollMaskStyle({ axis: "horizontal", fadeStart: false, fadeEnd: false });
    expect(maskNone).toEqual({});

    const maskRight = getScrollMaskStyle({ axis: "horizontal", sizePx: 24, fadeStart: false, fadeEnd: true });
    expect(maskRight.maskImage).toContain("to right");
    expect(maskRight.maskImage).toContain("calc(100% - 24px)");
  });

  it("computes scroll edge state thresholds and clamps popover coordinates inside 16px viewport bounds", () => {
    const topRest = computeScrollEdgeState({
      scrollTop: 1,
      scrollHeight: 1200,
      clientHeight: 600,
      scrollLeft: 0,
      scrollWidth: 1000,
      clientWidth: 500
    });
    expect(topRest.scrolledTop).toBe(false);
    expect(topRest.scrolledBottom).toBe(true);
    expect(topRest.scrolledLeft).toBe(false);
    expect(topRest.scrolledRight).toBe(true);

    const midScroll = computeScrollEdgeState({
      scrollTop: 480,
      scrollHeight: 1200,
      clientHeight: 600,
      scrollLeft: 120,
      scrollWidth: 1000,
      clientWidth: 500
    });
    expect(midScroll.scrolledTop).toBe(true);
    expect(midScroll.progressTop).toBe(1);
    expect(midScroll.scrolledBottom).toBe(true);
    expect(midScroll.scrolledLeft).toBe(true);
    expect(midScroll.scrolledRight).toBe(true);

    // Popover near bottom-right corner flips to top and clamps within 16px margin
    const pos = clampPopoverPosition(
      { top: 680, left: 1120, width: 48, height: 32 },
      { width: 280, height: 220 },
      { width: 1180, height: 720 },
      "bottom-end",
      8,
      16
    );
    expect(pos.resolvedPlacement).toBe("top-end");
    expect(pos.left).toBeLessThanOrEqual(1180 - 280 - 16);
    expect(pos.left).toBeGreaterThanOrEqual(16);
    expect(pos.top).toBeGreaterThanOrEqual(16);
    expect(pos.top + 220).toBeLessThanOrEqual(720 - 16);
  });
});
