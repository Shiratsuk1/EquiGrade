import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./design-system/optics/contrast";

const srcRoot = path.dirname(fileURLToPath(import.meta.url));
const desktopCss = readFileSync(path.join(srcRoot, "desktop.css"), "utf8");
const analyticsPrintCss = readFileSync(path.join(srcRoot, "analytics", "analyticsPrint.css"), "utf8");
const formulaCss = readFileSync(path.join(srcRoot, "formula.css"), "utf8");

describe("Dark-mode print isolation and cross-track surface contrast contracts", () => {
  it("[P0-1] isolates A4 print mode from dark KaTeX white-ink rules and guarantees >= 14:1 print ink contrast", () => {
    expect(desktopCss).toContain('[data-theme="dark"] body:not(.analytics-print-mode) .formula-rendered .katex');
    expect(desktopCss).toContain('[data-theme="dark"] body:not(.analytics-print-mode) .formula-rendered.display');
    expect(desktopCss).not.toMatch(/\[data-theme="dark"\]\s+\.formula-rendered\s+\.katex\s*,/);

    expect(analyticsPrintCss).toContain("body.analytics-print-mode .a4-report-sheet .formula-rendered .katex");
    expect(analyticsPrintCss).toContain("color: #111827;");

    expect(contrastRatio("#111827", ["#ffffff"])).toBeGreaterThanOrEqual(14.0);
    expect(contrastRatio("#111827", ["#fffbeb"])).toBeGreaterThanOrEqual(14.0);
    expect(contrastRatio("#111827", ["#f8fafc"])).toBeGreaterThanOrEqual(14.0);
  });

  it("[P0-2] defines dark-mode ink and surface overrides for /analytics handout sections with WCAG AA contrast", () => {
    for (const selector of [
      '[data-theme="dark"] .handout-weakness-entry h4',
      '[data-theme="dark"] .handout-weakness-entry .weakness-evidence',
      '[data-theme="dark"] .handout-weakness-entry .weakness-rx',
      '[data-theme="dark"] .handout-essence-block .essence-main p',
      '[data-theme="dark"] .handout-step-row .step-title-line > strong',
      '[data-theme="dark"] .handout-subq-head',
      '[data-theme="dark"] .handout-cluster-head .expr-box',
      '[data-theme="dark"] .analytics-step-guidance-callout',
      '[data-theme="dark"] .handout-trace-details'
    ]) {
      expect(desktopCss, `Missing dark-mode override: ${selector}`).toContain(selector);
    }

    expect(contrastRatio("#f1f5f9", ["#171e2c"])).toBeGreaterThanOrEqual(12.0);
    expect(contrastRatio("#f8fafc", ["#171f30"])).toBeGreaterThanOrEqual(12.0);
    expect(contrastRatio("#f6d58e", ["#121722", "rgba(229, 184, 105, 0.13)"])).toBeGreaterThanOrEqual(7.0);
  });

  it("[P1-1] defines dark-mode overrides for /history/:id lazy-mounted audit panels and decision cards", () => {
    for (const selector of [
      '[data-theme="dark"] .grading-reliability-metrics',
      '[data-theme="dark"] .grading-basis-list-heading',
      '[data-theme="dark"] .grading-basis-score',
      '[data-theme="dark"] .grading-attention-list',
      '[data-theme="dark"] .process-audit-summary',
      '[data-theme="dark"] .desktop-record-audit .decision-reference-card',
      '[data-theme="dark"] .desktop-record-audit .decision-reference-card.standard'
    ]) {
      expect(desktopCss, `Missing dark-mode audit override: ${selector}`).toContain(selector);
    }

    expect(contrastRatio("#f1f5f9", ["#171e2c"])).toBeGreaterThanOrEqual(12.0);
    expect(contrastRatio("#f1f5f9", ["#121722", "rgba(116, 143, 252, 0.11)"])).toBeGreaterThanOrEqual(11.0);
  });

  it("[P1-2] defines dark-mode overrides for /templates/new and /templates/:id surfaces", () => {
    for (const selector of [
      '[data-theme="dark"] .paper-mode-segmented',
      '[data-theme="dark"] .desktop-template-create-progress',
      '[data-theme="dark"] .desktop-question-type-picker',
      '[data-theme="dark"] .desktop-template-material',
      '[data-theme="dark"] .desktop-figure-strip-empty',
      '[data-theme="dark"] .desktop-template-final-answers',
      '[data-theme="dark"] .desktop-template-final-answers .final-answer-rule-item',
      '[data-theme="dark"] .desktop-rubric-expected'
    ]) {
      expect(desktopCss, `Missing dark-mode template override: ${selector}`).toContain(selector);
    }

    expect(contrastRatio("#bac8ff", ["#171e2c", "rgba(116, 143, 252, 0.22)"])).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#f8fafc", ["#171f30"])).toBeGreaterThanOrEqual(12.0);
  });

  it("preserves Task 3 KaTeX sub/superscript ratio protection in src/formula.css", () => {
    expect(formulaCss).toContain(".katex .sizing");
    expect(formulaCss).toContain(".katex .msupsub");
    expect(formulaCss).toContain(".katex .mfrac .frac-line");
  });

  it("[Task 10] defines dark-mode liquid glass overrides and WCAG AA contrast for multi-subject controls", () => {
    for (const selector of [
      '[data-theme="dark"] .ms-selector-card',
      '[data-theme="dark"] .ms-band-matrix-card',
      '[data-theme="dark"] .ms-global-deductions-card',
      '[data-theme="dark"] .ms-selector-field select',
      '[data-theme="dark"] .paper-subject-select',
      '[data-theme="dark"] .paper-inline-select',
      '[data-theme="dark"] .ms-band-matrix-table th',
      '[data-theme="dark"] .ms-result-band-box'
    ]) {
      expect(desktopCss, `Missing dark-mode multi-subject override: ${selector}`).toContain(selector);
    }

    // Dark band matrix card ink & range contrast
    expect(contrastRatio("#f1f5f9", ["#171f30"])).toBeGreaterThanOrEqual(12.0);
    expect(contrastRatio("#93c5fd", ["#171f30"])).toBeGreaterThanOrEqual(8.0);
    expect(contrastRatio("#f6d58e", ["#171f30"])).toBeGreaterThanOrEqual(9.0);
    expect(contrastRatio("#fda4af", ["#171f30"])).toBeGreaterThanOrEqual(7.0);
  });
});
