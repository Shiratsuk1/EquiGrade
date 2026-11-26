import { describe, expect, it } from "vitest";
import {
  COMMERCIAL_COMPLIANCE_BANNER,
  COMMERCIAL_MODE_BLOCKED_CODE,
  isCommercialComplianceError,
  resolveProductMode
} from "../shared/productMode.js";
import {
  assertElectronChannelAllowed,
  createBlockedBrowserSessionHealth,
  createBlockedEmbeddedBrowserState,
  ELECTRON_THIRD_PARTY_BLOCKED_CHANNELS,
  isTargetPluginRuntimeBlocked,
  shouldMountEmbeddedBrowser,
  type ElectronBlockedChannel
} from "./complianceGuard.js";

describe("electron/complianceGuard", () => {
  const commercial = resolveProductMode({ env: { HENGZHUN_COMMERCIAL_MODE: "1" } });
  const internal = resolveProductMode();

  it("disables embedded third-party browser mounting in standalone commercial mode", () => {
    expect(shouldMountEmbeddedBrowser(commercial)).toBe(false);
    expect(shouldMountEmbeddedBrowser(internal)).toBe(true);
  });

  it("blocks every third-party web grading / DOM injection / auto-submit IPC channel with explicit compliance error code", () => {
    const channels = Object.keys(ELECTRON_THIRD_PARTY_BLOCKED_CHANNELS) as ElectronBlockedChannel[];
    expect(channels.length).toBeGreaterThanOrEqual(14);
    expect(channels).toContain("pipeline:control");
    expect(channels).toContain("pipeline:record-submission");
    expect(channels).toContain("pipeline:select-task");
    expect(channels).toContain("pipeline:inspect-target");
    expect(channels).toContain("pipeline:grade-image");
    expect(channels).toContain("browser:navigate");

    for (const channel of channels) {
      let caught: unknown;
      try {
        assertElectronChannelAllowed(commercial, channel);
      } catch (error) {
        caught = error;
      }
      expect(isCommercialComplianceError(caught)).toBe(true);
      expect((caught as { code?: string }).code).toBe(COMMERCIAL_MODE_BLOCKED_CODE);
      expect((caught as Error).message).toContain(COMMERCIAL_MODE_BLOCKED_CODE);
      expect(() => assertElectronChannelAllowed(internal, channel)).not.toThrow();
    }
  });

  it("returns safe disconnected browser state and zero-cookie session health when isolated", () => {
    const state = createBlockedEmbeddedBrowserState(commercial);
    expect(state.url).toBe("");
    expect(state.visible).toBe(false);
    expect(state.plugin.connected).toBe(false);
    expect(state.plugin.adapterId).toBe("commercial-standalone");
    expect(state.plugin.message).toBe(COMMERCIAL_COMPLIANCE_BANNER);
    expect(state.plugin.capabilities).toEqual({
      answerImage: false,
      scoreInput: false,
      submit: false,
      next: false,
      skip: false,
      markExcellent: false
    });

    const health = createBlockedBrowserSessionHealth("C:/test/userData");
    expect(health.partition).toBe("disabled:standalone-commercial");
    expect(health.vaultCookieCount).toBe(0);
    expect(health.liveTargetCookieCount).toBe(0);
    expect(health.cookieNames).toEqual([]);
  });

  it("blocks targetPreload plugin runtime boot via either env or argv flags", () => {
    expect(isTargetPluginRuntimeBlocked({}, [])).toBe(false);
    expect(isTargetPluginRuntimeBlocked({ HENGZHUN_COMMERCIAL_MODE: "1" }, [])).toBe(true);
    expect(isTargetPluginRuntimeBlocked({ HENGZHUN_EDITION: "commercial" }, [])).toBe(true);
    expect(isTargetPluginRuntimeBlocked({}, ["--hengzhun-commercial-mode=1"])).toBe(true);
    expect(isTargetPluginRuntimeBlocked({}, ["--hengzhun-product-mode=standalone_commercial"])).toBe(true);
  });
});
