export const PRODUCT_MODES = ["full_internal", "standalone_commercial"] as const;
export type ProductMode = typeof PRODUCT_MODES[number];
export const DEFAULT_PRODUCT_MODE: ProductMode = "full_internal";

export type ProductModeSource = "env" | "config" | "default";

export const COMMERCIAL_MODE_BLOCKED_CODE = "E_COMMERCIAL_COMPLIANCE_BLOCKED" as const;

export const COMMERCIAL_COMPLIANCE_BANNER = "AI 证据级预判分 · 教师终审放行";
export const COMMERCIAL_COMPLIANCE_SUBTITLE =
  "对外独立商业合规模式：已物理隔离第三方网阅 DOM 注入、自动写分与自动点击提交，全部预判分与风险分流均由教师本地终审放行。";

export const COMMERCIAL_MODE_ENV_VARS = {
  commercialMode: "HENGZHUN_COMMERCIAL_MODE",
  productMode: "HENGZHUN_PRODUCT_MODE",
  edition: "HENGZHUN_EDITION"
} as const;

export interface ProductCompliancePolicy {
  /** 禁用第三方网阅连接器（智学网、睿芽云等外部站点接入与写回）。 */
  disableExternalWebGrading: boolean;
  /** 禁用第三方网阅页面的 DOM 注入与浮动插件挂载。 */
  disableThirdPartyDomInjection: boolean;
  /** 禁用向第三方网阅页面自动填分与自动点击提交。 */
  disableAutoScoreSubmission: boolean;
  /** 强制定位为 AI 证据级预判分，由教师本地终审放行。 */
  requireTeacherFinalSignoff: boolean;
}

export interface ProductCompliancePreference {
  productMode: ProductMode;
  compliance: ProductCompliancePolicy;
}

export interface ResolvedProductMode {
  mode: ProductMode;
  source: ProductModeSource;
  lockedByEnv: boolean;
  envVarName?: string;
  compliance: ProductCompliancePolicy;
  displayName: string;
  complianceBannerText: string;
  complianceSubtitle: string;
}

export interface ResolveProductModeInput {
  env?: Record<string, string | undefined>;
  configuredMode?: unknown;
  configuredCompliance?: Partial<ProductCompliancePolicy> | null;
}

export interface CommercialUiCapabilities {
  isCommercialStandalone: boolean;
  showExternalWebConnector: boolean;
  showEmbeddedBrowser: boolean;
  showAutoSubmitControls: boolean;
  showBrowserDebugRoutes: boolean;
  showPluginDebugRoutes: boolean;
  showExternalSiteSettings: boolean;
  showThirdPartyReviewJump: boolean;
  showComplianceBanner: boolean;
  complianceBannerText: string;
  complianceSubtitle: string;
  defaultWorkbenchStage: "browser" | "local";
}

export function normalizeProductMode(value: unknown): ProductMode | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (
    normalized === "standalone_commercial"
    || normalized === "commercial"
    || normalized === "standalone"
  ) {
    return "standalone_commercial";
  }
  if (
    normalized === "full_internal"
    || normalized === "internal"
    || normalized === "full"
  ) {
    return "full_internal";
  }
  return undefined;
}

function parseCommercialBooleanEnv(value: string | undefined): ProductMode | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (
    normalized === "1"
    || normalized === "true"
    || normalized === "yes"
    || normalized === "on"
    || normalized === "commercial"
    || normalized === "standalone_commercial"
    || normalized === "standalone"
  ) {
    return "standalone_commercial";
  }
  if (
    normalized === "0"
    || normalized === "false"
    || normalized === "no"
    || normalized === "off"
    || normalized === "internal"
    || normalized === "full_internal"
  ) {
    return "full_internal";
  }
  return undefined;
}

export function parseEnvProductMode(
  env?: Record<string, string | undefined>
): { mode: ProductMode; envVarName: string } | undefined {
  if (!env) return undefined;
  const fromCommercial = parseCommercialBooleanEnv(env[COMMERCIAL_MODE_ENV_VARS.commercialMode]);
  if (fromCommercial) {
    return { mode: fromCommercial, envVarName: COMMERCIAL_MODE_ENV_VARS.commercialMode };
  }
  const fromProductMode = normalizeProductMode(env[COMMERCIAL_MODE_ENV_VARS.productMode]);
  if (fromProductMode) {
    return { mode: fromProductMode, envVarName: COMMERCIAL_MODE_ENV_VARS.productMode };
  }
  const fromEdition = normalizeProductMode(env[COMMERCIAL_MODE_ENV_VARS.edition]);
  if (fromEdition) {
    return { mode: fromEdition, envVarName: COMMERCIAL_MODE_ENV_VARS.edition };
  }
  return undefined;
}

export function buildCompliancePolicy(
  mode: ProductMode,
  configured?: Partial<ProductCompliancePolicy> | null
): ProductCompliancePolicy {
  if (mode === "standalone_commercial" || configured?.disableExternalWebGrading === true) {
    return {
      disableExternalWebGrading: true,
      disableThirdPartyDomInjection: true,
      disableAutoScoreSubmission: true,
      requireTeacherFinalSignoff: true
    };
  }
  return {
    disableExternalWebGrading: false,
    disableThirdPartyDomInjection: configured?.disableThirdPartyDomInjection === true,
    disableAutoScoreSubmission: configured?.disableAutoScoreSubmission === true,
    requireTeacherFinalSignoff: configured?.requireTeacherFinalSignoff === true
  };
}

export function normalizeProductModePreference(input?: {
  productMode?: unknown;
  compliance?: Partial<ProductCompliancePolicy> | null;
}): ProductCompliancePreference {
  const explicitMode = normalizeProductMode(input?.productMode);
  const disableExternal = input?.compliance?.disableExternalWebGrading;
  const effectiveMode: ProductMode =
    explicitMode === "standalone_commercial" || (explicitMode === undefined && disableExternal === true)
      ? "standalone_commercial"
      : "full_internal";
  return {
    productMode: effectiveMode,
    compliance: buildCompliancePolicy(effectiveMode, input?.compliance)
  };
}

function buildResolvedProductMode(
  mode: ProductMode,
  source: ProductModeSource,
  lockedByEnv: boolean,
  compliance: ProductCompliancePolicy,
  envVarName?: string
): ResolvedProductMode {
  const isCommercial = mode === "standalone_commercial" || compliance.disableExternalWebGrading;
  return {
    mode: isCommercial ? "standalone_commercial" : "full_internal",
    source,
    lockedByEnv,
    ...(envVarName ? { envVarName } : {}),
    compliance: isCommercial ? buildCompliancePolicy("standalone_commercial") : compliance,
    displayName: isCommercial ? "对外商业独立合规模式" : "内部全功能模式",
    complianceBannerText: COMMERCIAL_COMPLIANCE_BANNER,
    complianceSubtitle: isCommercial
      ? COMMERCIAL_COMPLIANCE_SUBTITLE
      : "当前为内部全功能模式，支持本地独立批改与内部受控网阅调试。"
  };
}

export function resolveProductMode(input?: ResolveProductModeInput): ResolvedProductMode {
  const envOverride = parseEnvProductMode(input?.env);
  if (envOverride) {
    return buildResolvedProductMode(
      envOverride.mode,
      "env",
      true,
      buildCompliancePolicy(envOverride.mode),
      envOverride.envVarName
    );
  }

  const configuredMode = normalizeProductMode(input?.configuredMode);
  const configuredCompliance = input?.configuredCompliance ?? undefined;
  const hasExplicitConfig =
    configuredMode !== undefined
    || typeof configuredCompliance?.disableExternalWebGrading === "boolean";

  if (hasExplicitConfig) {
    const preference = normalizeProductModePreference({
      productMode: configuredMode,
      compliance: configuredCompliance
    });
    return buildResolvedProductMode(
      preference.productMode,
      "config",
      false,
      preference.compliance
    );
  }

  return buildResolvedProductMode(
    DEFAULT_PRODUCT_MODE,
    "default",
    false,
    buildCompliancePolicy(DEFAULT_PRODUCT_MODE)
  );
}

export function isExternalWebGradingDisabled(
  target?: ResolvedProductMode | { productMode?: ProductMode; mode?: ProductMode; compliance?: Partial<ProductCompliancePolicy> } | null
): boolean {
  if (!target) return false;
  if ("mode" in target && target.mode === "standalone_commercial") return true;
  if ("productMode" in target && target.productMode === "standalone_commercial") return true;
  return target.compliance?.disableExternalWebGrading === true;
}

export class CommercialComplianceError extends Error {
  readonly code = COMMERCIAL_MODE_BLOCKED_CODE;
  readonly statusCode = 403;
  readonly action: string;
  readonly mode: ProductMode;

  constructor(action: string, actionLabel?: string, mode: ProductMode = "standalone_commercial") {
    const label = actionLabel?.trim() || action;
    super(
      `[${COMMERCIAL_MODE_BLOCKED_CODE}] 当前处于对外商业独立合规模式，已禁止${label}。衡准商业版严格遵循「${COMMERCIAL_COMPLIANCE_BANNER}」原则，不提供第三方网阅页面注入或自动提交功能。`
    );
    this.name = "CommercialComplianceError";
    this.action = action;
    this.mode = mode;
  }
}

export function isCommercialComplianceError(error: unknown): error is CommercialComplianceError {
  if (error instanceof CommercialComplianceError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (candidate.code === COMMERCIAL_MODE_BLOCKED_CODE) return true;
  return typeof candidate.message === "string" && candidate.message.includes(COMMERCIAL_MODE_BLOCKED_CODE);
}

export function assertExternalWebGradingAllowed(
  resolved: ResolvedProductMode,
  action: string,
  actionLabel?: string
): void {
  if (isExternalWebGradingDisabled(resolved)) {
    throw new CommercialComplianceError(action, actionLabel, resolved.mode);
  }
}

export function resolveCommercialUiCapabilities(resolved?: ResolvedProductMode | null): CommercialUiCapabilities {
  const isCommercialStandalone = isExternalWebGradingDisabled(resolved);
  return {
    isCommercialStandalone,
    showExternalWebConnector: !isCommercialStandalone,
    showEmbeddedBrowser: !isCommercialStandalone,
    showAutoSubmitControls: !isCommercialStandalone,
    showBrowserDebugRoutes: !isCommercialStandalone,
    showPluginDebugRoutes: !isCommercialStandalone,
    showExternalSiteSettings: !isCommercialStandalone,
    showThirdPartyReviewJump: !isCommercialStandalone,
    showComplianceBanner: isCommercialStandalone,
    complianceBannerText: resolved?.complianceBannerText || COMMERCIAL_COMPLIANCE_BANNER,
    complianceSubtitle: resolved?.complianceSubtitle || COMMERCIAL_COMPLIANCE_SUBTITLE,
    defaultWorkbenchStage: isCommercialStandalone ? "local" : "browser"
  };
}

export function isCommercialBlockedDesktopRoute(
  routeId: string,
  parameter: string | undefined,
  resolved?: ResolvedProductMode | null
): boolean {
  if (!isExternalWebGradingDisabled(resolved)) return false;
  if (routeId === "browser-debug" || routeId === "plugins-debug") return true;
  if (routeId === "job" && parameter === "new") return true;
  return false;
}

export function resolveEffectiveDesktopRoute<T extends { id: string; parameter?: string }>(
  route: T,
  resolved?: ResolvedProductMode | null
): { route: T; redirected: boolean; reason?: string } {
  if (!isCommercialBlockedDesktopRoute(route.id, route.parameter, resolved)) {
    return { route, redirected: false };
  }
  if (route.id === "browser-debug" || route.id === "plugins-debug") {
    return {
      route: { id: "logs" } as T,
      redirected: true,
      reason: "对外商业独立合规模式已隐藏第三方网阅浏览器与插件诊断页，已自动切换至运行日志。"
    };
  }
  return {
    route: { id: "dashboard" } as T,
    redirected: true,
    reason: "对外商业独立合规模式无需配置第三方网阅页面，已返回独立批改工作台。"
  };
}
