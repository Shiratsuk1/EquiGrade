import { contextBridge, ipcRenderer } from "electron";
import { resolveProductMode } from "../shared/productMode.js";
import type {
  AnalyticsPdfExportRequest,
  BrowserAction,
  BrowserSurfaceBounds,
  BrowserSessionHealth,
  EmbeddedBrowserState,
  PipelineControl,
  PipelineDryRunOptions,
  PipelineEvent,
  PipelineStartOptions,
  PluginUiPreferences,
  PluginDiagnosticRequest,
  PipelineTaskSelection,
  ReadClipboardFilesRequest,
  ReportHtmlPreviewRequest,
  WindowMaterial,
  WindowThemeMode
} from "../shared/electron.js";

function subscribe<T>(channel: string, callback: (payload: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const apiTokenArgument = process.argv.find((value) => value.startsWith("--hengzhun-api-token="));
const apiToken = apiTokenArgument?.slice("--hengzhun-api-token=".length) ?? "";

const productModeArg = process.argv.find((value) => value.startsWith("--hengzhun-product-mode="))
  ?.slice("--hengzhun-product-mode=".length);
const commercialFlagArg = process.argv.find((value) => value.startsWith("--hengzhun-commercial-mode="))
  ?.slice("--hengzhun-commercial-mode=".length);
const productModeSourceArg = process.argv.find((value) => value.startsWith("--hengzhun-product-mode-source="))
  ?.slice("--hengzhun-product-mode-source=".length);
const productModeEnvArg = process.argv.find((value) => value.startsWith("--hengzhun-product-mode-env="))
  ?.slice("--hengzhun-product-mode-env=".length);

const initialProductMode = resolveProductMode({
  env: productModeSourceArg === "env"
    ? { [productModeEnvArg || "HENGZHUN_COMMERCIAL_MODE"]: commercialFlagArg === "1" ? "1" : "0" }
    : undefined,
  configuredMode: productModeArg || (commercialFlagArg === "1" ? "standalone_commercial" : undefined)
});

// Only the explicitly enabled, isolated inspection window receives this argument.
// Seed before React mounts so its normal startup effect cannot navigate to a real site.
if (process.argv.includes("--hengzhun-ui-inspection")) {
  try {
    if (!localStorage.getItem("hengzhun.uiInspectionInitialized")) {
      localStorage.setItem("hengzhun.desktopPreferences", JSON.stringify({ autoOpenStartUrl: false, windowsNotificationEnabled: false, notificationSoundEnabled: false, reduceMotion: true, motionIntensity: "off" }));
      localStorage.setItem("hengzhun.uiInspectionInitialized", "1");
    }
  } catch {
    // Restricted storage origin (e.g. opaque/about:blank) must not break preload initialization.
  }
}

contextBridge.exposeInMainWorld("electronHost", {
  isElectron: true,
  version: process.versions.electron,
  apiToken,
  initialProductMode,
  getProductMode: () => ipcRenderer.invoke("product:get-mode"),
  syncProductMode: () => ipcRenderer.invoke("product:sync-mode"),
  getModelSetupStatus: () => ipcRenderer.invoke("pipeline:model-setup-status"),
  testModelConnection: () => ipcRenderer.invoke("pipeline:test-model"),
  inspectTargetPage: () => ipcRenderer.invoke("pipeline:inspect-target"),
  runPluginDiagnostic: (request: PluginDiagnosticRequest) => ipcRenderer.invoke("pipeline:plugin-diagnostic", request),
  dryRunCurrentAnswer: (options: PipelineDryRunOptions) => ipcRenderer.invoke("pipeline:dry-run", options),
  selectPipelineTask: (selection: PipelineTaskSelection) => ipcRenderer.invoke("pipeline:select-task", selection),
  getTemplateContext: () => ipcRenderer.invoke("pipeline:template-context"),
  getPipelineEvents: () => ipcRenderer.invoke("pipeline:recent-events"),
  onPipelineEvent: (callback: (event: PipelineEvent) => void) => subscribe("pipeline:event", callback),
  getBrowserState: () => ipcRenderer.invoke("browser:get-state"),
  getBrowserSessionHealth: (): Promise<BrowserSessionHealth> => ipcRenderer.invoke("browser:session-health"),
  onBrowserState: (callback: (state: EmbeddedBrowserState) => void) => subscribe("browser:state", callback),
  onBrowserSurfaceRequest: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("browser:request-surface", listener);
    return () => ipcRenderer.removeListener("browser:request-surface", listener);
  },
  navigateBrowser: (url: string) => ipcRenderer.invoke("browser:navigate", url),
  runBrowserAction: (action: BrowserAction) => ipcRenderer.invoke("browser:action", action),
  setBrowserSurface: (bounds: BrowserSurfaceBounds) => ipcRenderer.send("browser:set-surface", bounds),
  setBrowserVisible: (visible: boolean) => ipcRenderer.send("browser:set-visible", visible),
  setPluginPreferences: (preferences: PluginUiPreferences) => ipcRenderer.invoke("plugin:set-preferences", preferences),
  setWindowMaterial: (material: WindowMaterial) => ipcRenderer.invoke("window:set-material", material),
  setWindowTheme: (theme: WindowThemeMode) => ipcRenderer.invoke("window:set-theme", theme),
  controlPipeline: (control: PipelineControl, options?: PipelineStartOptions) =>
    ipcRenderer.invoke("pipeline:control", control, options),
  onPipelineStartRequest: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("pipeline:request-start", listener);
    return () => ipcRenderer.removeListener("pipeline:request-start", listener);
  },
  showNotification: (options: { title: string; body: string; silent?: boolean }) =>
    ipcRenderer.invoke("notification:show", options),
  exportAnalyticsPdf: (request: AnalyticsPdfExportRequest) =>
    ipcRenderer.invoke("analytics:export-pdf", request),
  revealExportedPdf: (filePath: string) =>
    ipcRenderer.invoke("analytics:reveal-exported-pdf", filePath),
  openReportHtmlPreview: (request: ReportHtmlPreviewRequest) =>
    ipcRenderer.invoke("report:open-html-preview", request),
  readClipboardFiles: (request?: ReadClipboardFilesRequest) =>
    ipcRenderer.invoke("clipboard:read-files", request)
});

function applyInitialDocumentTheme() {
  try {
    const raw = localStorage.getItem("hengzhun.desktopPreferences");
    const parsed = raw ? (JSON.parse(raw) as { themeMode?: unknown }) : {};
    const urlTheme = new URLSearchParams(window.location.search).get("theme");
    const mode = urlTheme === "dark" || urlTheme === "light" || urlTheme === "system"
      ? urlTheme
      : parsed.themeMode === "dark" || parsed.themeMode === "light" || parsed.themeMode === "system"
        ? parsed.themeMode
        : "light";
    const prefersDark = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolved = mode === "system" ? (prefersDark ? "dark" : "light") : mode;
    const root = document.documentElement;
    if (root) {
      root.setAttribute("data-theme", resolved);
      root.setAttribute("data-theme-mode", mode);
      root.style.backgroundColor = resolved === "dark" ? "#090c12" : "#eef2f9";
    }
  } catch {
    // Restricted storage origin (e.g. opaque/about:blank) must not break preload.
  }
}

applyInitialDocumentTheme();
window.addEventListener("DOMContentLoaded", () => {
  applyInitialDocumentTheme();
  document.body.classList.add("electron-host");
});
