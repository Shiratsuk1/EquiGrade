import {
  assertExternalWebGradingAllowed,
  COMMERCIAL_COMPLIANCE_BANNER,
  isExternalWebGradingDisabled,
  resolveProductMode,
  type ResolvedProductMode
} from "../shared/productMode.js";
import {
  EMPTY_PLUGIN_STATUS,
  type BrowserSessionHealth,
  type EmbeddedBrowserState
} from "../shared/electron.js";

export const ELECTRON_THIRD_PARTY_BLOCKED_CHANNELS = {
  "pipeline:sha256": "第三方网阅答卷图像哈希提取",
  "pipeline:read-target-image": "第三方网阅答卷图像读取",
  "pipeline:inspect-target": "第三方网阅页面 DOM 结构检测",
  "pipeline:plugin-diagnostic": "第三方网阅页面插件写分与诊断",
  "pipeline:dry-run": "第三方网阅页面试运行与写分校验",
  "pipeline:select-task": "第三方网阅任务绑定与页面注入",
  "pipeline:assert-task": "第三方网阅自动批改任务校验",
  "pipeline:grade-image": "第三方网阅页面提取自动判分",
  "pipeline:record-submission": "第三方网阅自动写分提交回执记录",
  "pipeline:discard-unsubmitted": "第三方网阅未提交记录清理",
  "pipeline:control": "第三方网阅自动写分与自动点击提交控制",
  "browser:navigate": "内置第三方网阅浏览器导航",
  "browser:action": "内置第三方网阅浏览器控制与插件重载",
  "plugin:set-preferences": "第三方网阅浮动注入控件配置"
} as const;

export type ElectronBlockedChannel = keyof typeof ELECTRON_THIRD_PARTY_BLOCKED_CHANNELS;

export function shouldMountEmbeddedBrowser(resolvedMode: ResolvedProductMode): boolean {
  return !isExternalWebGradingDisabled(resolvedMode);
}

export function assertElectronChannelAllowed(
  resolvedMode: ResolvedProductMode,
  channel: ElectronBlockedChannel
): void {
  assertExternalWebGradingAllowed(
    resolvedMode,
    `electron:${channel}`,
    ELECTRON_THIRD_PARTY_BLOCKED_CHANNELS[channel]
  );
}

export function createBlockedEmbeddedBrowserState(resolvedMode: ResolvedProductMode): EmbeddedBrowserState {
  return {
    url: "",
    title: "衡准独立商业合规工作台",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    security: "local",
    visible: false,
    crashed: false,
    plugin: {
      ...EMPTY_PLUGIN_STATUS,
      connected: false,
      adapterId: "commercial-standalone",
      adapterName: "独立商业合规模式（已隔离第三方网阅）",
      adapterVersion: "1.0.0",
      phase: "disconnected",
      message: resolvedMode.complianceBannerText || COMMERCIAL_COMPLIANCE_BANNER,
      capabilities: {
        answerImage: false,
        scoreInput: false,
        submit: false,
        next: false,
        skip: false,
        markExcellent: false
      },
      updatedAt: new Date(0).toISOString()
    }
  };
}

export function createBlockedBrowserSessionHealth(userDataPath: string): BrowserSessionHealth {
  return {
    userDataPath,
    partition: "disabled:standalone-commercial",
    encryptionAvailable: false,
    vaultCookieCount: 0,
    restoredCookieCount: 0,
    liveTargetCookieCount: 0,
    persistentCookieCount: 0,
    sessionCookieCount: 0,
    cookieNames: []
  };
}

export function isTargetPluginRuntimeBlocked(
  env?: Record<string, string | undefined>,
  argv: readonly string[] = []
): boolean {
  if (argv.includes("--hengzhun-commercial-mode=1") || argv.includes("--hengzhun-product-mode=standalone_commercial")) {
    return true;
  }
  return isExternalWebGradingDisabled(resolveProductMode({ env }));
}
