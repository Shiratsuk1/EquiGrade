import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("Desktop UI copy & chrome hygiene guards", () => {
  const desktopAppSource = readFileSync(path.join(srcRoot, "DesktopApp.tsx"), "utf8");
  const commandPaletteSource = readFileSync(path.join(srcRoot, "DesktopCommandPalette.tsx"), "utf8");
  const credentialsHubSource = readFileSync(path.join(srcRoot, "ModelCredentialsHub.tsx"), "utf8");

  it("exposes zero engineering jargon or English theme codenames in teacher-facing Settings & Command Palette", () => {
    const forbiddenCopy = [
      "Platinum Pearl",
      "Obsidian Champagne",
      "Liquid / Mica",
      "通透 Acrylic",
      "（L2）",
      "GPU 合成控制层",
      "铂金光学检视台",
      "prism-preview-card"
    ];

    for (const token of forbiddenCopy) {
      expect(desktopAppSource, `Unexpected jargon "${token}" in DesktopApp.tsx`).not.toContain(token);
      expect(commandPaletteSource, `Unexpected jargon "${token}" in DesktopCommandPalette.tsx`).not.toContain(token);
    }
  });

  it("keeps 氛围工坊 exclusively inside the diagnostic menu and command palette, not duplicated on top/bottom chrome", () => {
    expect(desktopAppSource).not.toContain("optical-ambient-trigger");
    expect(desktopAppSource).not.toContain("optical-ambient-label");
    expect(desktopAppSource).toContain('className="optical-diag-item" href="/ambient?electron=1"');
    expect(desktopAppSource).not.toContain('className="optical-telemetry-action" href="/ambient?electron=1"');
  });

  it("exposes real AGY resident pool health, isolated .hengzhun-agy dir, and one-click restart in ModelCredentialsHub", () => {
    expect(credentialsHubSource).toContain("/api/health/agy-acp");
    expect(credentialsHubSource).toContain("/api/health/agy-acp/restart");
    expect(credentialsHubSource).toContain(".hengzhun-agy");
    expect(credentialsHubSource).toContain("一键重启常驻进程");
    expect(credentialsHubSource).not.toContain("本地 AGY 常驻免密");
  });
});
