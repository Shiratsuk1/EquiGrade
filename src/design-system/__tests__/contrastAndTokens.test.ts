import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "../optics/contrast";

const designSystemRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "__tests__") continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

describe("WCAG 2.1 contrast baselines (spec §7)", () => {
  it("satisfies Light Platinum Pearl contrast floors (including dark-well worst case)", () => {
    const lightGlass = "rgba(246, 249, 254, 0.78)";
    expect(contrastRatio("#0f172a", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#0f172a", ["#141a26", lightGlass])).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#475569", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#55637a", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(4.5);

    expect(contrastRatio("#2b4acb", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#8a5a12", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#087f5b", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#b42330", ["#eef2f9", lightGlass])).toBeGreaterThanOrEqual(4.5);
  });

  it("satisfies Dark Obsidian Champagne contrast floors (including pure-white pass-through worst case)", () => {
    const darkGlass = "rgba(20, 27, 40, 0.76)";
    expect(contrastRatio("#f1f5f9", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#f1f5f9", ["#ffffff", darkGlass])).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#b6c2d4", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#8b9bb4", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(4.5);

    expect(contrastRatio("#748ffc", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#e5b869", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#20c997", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ff6b78", ["#090c12", darkGlass])).toBeGreaterThanOrEqual(4.5);
  });

  it("satisfies Clear media overlay contrast over dark well and bright media with 35% scrim", () => {
    const clearGlass = "rgba(24, 32, 48, 0.42)";
    const dimmingScrim = "rgba(9, 12, 18, 0.35)";
    expect(contrastRatio("#f8fafc", ["#141a26", clearGlass])).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#f8fafc", ["#ffffff", clearGlass, dimmingScrim])).toBeGreaterThanOrEqual(4.5);
  });
});

describe("Cross-project reusability & CSS contract (spec §11.2)", () => {
  it("contains zero host business domain coupling inside src/design-system/*", () => {
    const files = collectSourceFiles(designSystemRoot);
    expect(files.length).toBeGreaterThanOrEqual(10);
    const forbidden = /\b(equigrade|hengzhun|grading|rubric|zhixue)\b/i;

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(forbidden.test(content), `Found domain-coupled identifier in ${file}`).toBe(false);
    }
  });

  it("defines required light/dark tokens and accessibility media queries in tokens.css and surfaces.css", () => {
    const tokensCss = readFileSync(path.join(designSystemRoot, "tokens.css"), "utf8");
    const surfacesCss = readFileSync(path.join(designSystemRoot, "surfaces.css"), "utf8");

    for (const token of [
      "--lg-canvas-bg",
      "--lg-content-surface",
      "--lg-optical-well-bg",
      "--lg-glass-regular-bg",
      "--lg-glass-clear-bg",
      "--lg-glass-clear-scrim",
      "--lg-glass-rim-gradient",
      "--lg-chrome-top-offset",
      "--lg-chrome-bottom-offset",
      "--lg-edge-veil-height",
      "--lg-edge-veil-seal",
      "--lg-z-chrome",
      "--lg-z-popover",
      "--lg-z-modal"
    ]) {
      expect(tokensCss).toContain(token);
    }

    expect(tokensCss).toContain('[data-theme="dark"]');
    expect(tokensCss).toContain("prefers-reduced-transparency: reduce");
    expect(tokensCss).toContain("prefers-contrast: more");
    expect(tokensCss).toContain("prefers-reduced-motion: reduce");
    expect(surfacesCss).toContain('data-glass-degraded="nested-inner"');
    expect(surfacesCss).toContain("backdrop-filter: none");
  });
});
