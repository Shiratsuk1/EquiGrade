import { describe, expect, it } from "vitest";
import {
  assertExternalWebGradingAllowed,
  COMMERCIAL_COMPLIANCE_BANNER,
  COMMERCIAL_MODE_BLOCKED_CODE,
  CommercialComplianceError,
  DEFAULT_PRODUCT_MODE,
  isCommercialBlockedDesktopRoute,
  isCommercialComplianceError,
  isExternalWebGradingDisabled,
  normalizeProductMode,
  resolveCommercialUiCapabilities,
  resolveEffectiveDesktopRoute,
  resolveProductMode
} from "./productMode.js";

describe("shared/productMode", () => {
  it("defaults to full_internal for backward compatibility", () => {
    const resolved = resolveProductMode();
    expect(resolved.mode).toBe(DEFAULT_PRODUCT_MODE);
    expect(resolved.mode).toBe("full_internal");
    expect(resolved.source).toBe("default");
    expect(resolved.lockedByEnv).toBe(false);
    expect(resolved.compliance).toEqual({
      disableExternalWebGrading: false,
      disableThirdPartyDomInjection: false,
      disableAutoScoreSubmission: false,
      requireTeacherFinalSignoff: false
    });
    expect(isExternalWebGradingDisabled(resolved)).toBe(false);
  });

  it("supports HENGZHUN_COMMERCIAL_MODE, HENGZHUN_PRODUCT_MODE, and HENGZHUN_EDITION with strict precedence", () => {
    const byCommercialFlag = resolveProductMode({
      env: { HENGZHUN_COMMERCIAL_MODE: "1" },
      configuredMode: "full_internal"
    });
    expect(byCommercialFlag.mode).toBe("standalone_commercial");
    expect(byCommercialFlag.source).toBe("env");
    expect(byCommercialFlag.lockedByEnv).toBe(true);
    expect(byCommercialFlag.envVarName).toBe("HENGZHUN_COMMERCIAL_MODE");
    expect(byCommercialFlag.compliance).toEqual({
      disableExternalWebGrading: true,
      disableThirdPartyDomInjection: true,
      disableAutoScoreSubmission: true,
      requireTeacherFinalSignoff: true
    });

    const byProductMode = resolveProductMode({
      env: { HENGZHUN_PRODUCT_MODE: "standalone_commercial" }
    });
    expect(byProductMode.mode).toBe("standalone_commercial");
    expect(byProductMode.envVarName).toBe("HENGZHUN_PRODUCT_MODE");

    const byEdition = resolveProductMode({
      env: { HENGZHUN_EDITION: "commercial" }
    });
    expect(byEdition.mode).toBe("standalone_commercial");
    expect(byEdition.envVarName).toBe("HENGZHUN_EDITION");

    // HENGZHUN_COMMERCIAL_MODE=0 explicitly overrides persisted standalone_commercial config
    const forcedInternal = resolveProductMode({
      env: { HENGZHUN_COMMERCIAL_MODE: "0", HENGZHUN_EDITION: "commercial" },
      configuredMode: "standalone_commercial"
    });
    expect(forcedInternal.mode).toBe("full_internal");
    expect(forcedInternal.source).toBe("env");
    expect(forcedInternal.lockedByEnv).toBe(true);
    expect(forcedInternal.compliance.disableExternalWebGrading).toBe(false);
  });

  it("resolves persisted standalone_commercial mode or compliance.disableExternalWebGrading=true", () => {
    const byMode = resolveProductMode({ configuredMode: "standalone_commercial" });
    expect(byMode.mode).toBe("standalone_commercial");
    expect(byMode.source).toBe("config");
    expect(byMode.lockedByEnv).toBe(false);
    expect(byMode.compliance.disableThirdPartyDomInjection).toBe(true);
    expect(byMode.compliance.disableAutoScoreSubmission).toBe(true);
    expect(byMode.compliance.requireTeacherFinalSignoff).toBe(true);

    const byComplianceFlag = resolveProductMode({
      configuredCompliance: { disableExternalWebGrading: true }
    });
    expect(byComplianceFlag.mode).toBe("standalone_commercial");
    expect(byComplianceFlag.source).toBe("config");
    expect(isExternalWebGradingDisabled(byComplianceFlag)).toBe(true);
  });

  it("normalizes mode aliases safely", () => {
    expect(normalizeProductMode("standalone_commercial")).toBe("standalone_commercial");
    expect(normalizeProductMode("COMMERCIAL")).toBe("standalone_commercial");
    expect(normalizeProductMode("full_internal")).toBe("full_internal");
    expect(normalizeProductMode("internal")).toBe("full_internal");
    expect(normalizeProductMode("unknown")).toBeUndefined();
    expect(normalizeProductMode(null)).toBeUndefined();
  });

  it("throws structured CommercialComplianceError when blocked and detects serialized IPC errors", () => {
    const commercial = resolveProductMode({ env: { HENGZHUN_COMMERCIAL_MODE: "1" } });
    let caught: unknown;
    try {
      assertExternalWebGradingAllowed(commercial, "electron:pipeline:control", "第三方自动提交控制");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CommercialComplianceError);
    expect(isCommercialComplianceError(caught)).toBe(true);
    expect((caught as CommercialComplianceError).code).toBe(COMMERCIAL_MODE_BLOCKED_CODE);
    expect((caught as CommercialComplianceError).statusCode).toBe(403);
    expect((caught as CommercialComplianceError).message).toContain(COMMERCIAL_MODE_BLOCKED_CODE);
    expect((caught as CommercialComplianceError).message).toContain(COMMERCIAL_COMPLIANCE_BANNER);

    // Serialized error message across Electron IPC boundary
    const serialized = new Error(`Error invoking remote method 'pipeline:control': Error: [${COMMERCIAL_MODE_BLOCKED_CODE}] 已阻断`);
    expect(isCommercialComplianceError(serialized)).toBe(true);

    // Internal mode must not throw
    const internal = resolveProductMode();
    expect(() => assertExternalWebGradingAllowed(internal, "electron:pipeline:control")).not.toThrow();
  });

  it("computes UI capabilities and route redirects accurately for both modes", () => {
    const commercial = resolveProductMode({ env: { HENGZHUN_COMMERCIAL_MODE: "1" } });
    const commercialUi = resolveCommercialUiCapabilities(commercial);
    expect(commercialUi.isCommercialStandalone).toBe(true);
    expect(commercialUi.showExternalWebConnector).toBe(false);
    expect(commercialUi.showEmbeddedBrowser).toBe(false);
    expect(commercialUi.showAutoSubmitControls).toBe(false);
    expect(commercialUi.showBrowserDebugRoutes).toBe(false);
    expect(commercialUi.showPluginDebugRoutes).toBe(false);
    expect(commercialUi.showExternalSiteSettings).toBe(false);
    expect(commercialUi.showThirdPartyReviewJump).toBe(false);
    expect(commercialUi.showComplianceBanner).toBe(true);
    expect(commercialUi.complianceBannerText).toBe(COMMERCIAL_COMPLIANCE_BANNER);
    expect(commercialUi.defaultWorkbenchStage).toBe("local");

    expect(isCommercialBlockedDesktopRoute("browser-debug", undefined, commercial)).toBe(true);
    expect(isCommercialBlockedDesktopRoute("plugins-debug", undefined, commercial)).toBe(true);
    expect(isCommercialBlockedDesktopRoute("job", "new", commercial)).toBe(true);
    expect(isCommercialBlockedDesktopRoute("templates", undefined, commercial)).toBe(false);
    expect(isCommercialBlockedDesktopRoute("analytics", undefined, commercial)).toBe(false);
    expect(isCommercialBlockedDesktopRoute("history", undefined, commercial)).toBe(false);

    expect(resolveEffectiveDesktopRoute({ id: "browser-debug" }, commercial)).toMatchObject({
      route: { id: "logs" },
      redirected: true
    });
    expect(resolveEffectiveDesktopRoute({ id: "plugins-debug" }, commercial)).toMatchObject({
      route: { id: "logs" },
      redirected: true
    });
    expect(resolveEffectiveDesktopRoute({ id: "job", parameter: "new" }, commercial)).toMatchObject({
      route: { id: "dashboard" },
      redirected: true
    });

    const internal = resolveProductMode();
    const internalUi = resolveCommercialUiCapabilities(internal);
    expect(internalUi.isCommercialStandalone).toBe(false);
    expect(internalUi.showExternalWebConnector).toBe(true);
    expect(internalUi.showEmbeddedBrowser).toBe(true);
    expect(internalUi.showAutoSubmitControls).toBe(true);
    expect(internalUi.showComplianceBanner).toBe(false);
    expect(resolveEffectiveDesktopRoute({ id: "browser-debug" }, internal)).toEqual({
      route: { id: "browser-debug" },
      redirected: false
    });
  });
});
