import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, shell } from "electron";
import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AnalyticsPdfExportRequest,
  AnalyticsPdfExportResult,
  BrowserAction,
  BrowserSurfaceBounds,
  ModelConnectionTestResult,
  ModelSetupStatus,
  PipelineControl,
  PipelineDryRunOptions,
  PipelineStartOptions,
  PipelineSubmissionRecordInput,
  PipelineTaskSelection,
  PipelineTemplateContext,
  PluginDiagnosticRequest,
  PluginResponse,
  PluginStatus,
  PluginUiPreferences,
  ReadClipboardFilesRequest,
  ReportHtmlPreviewRequest,
  WindowMaterial,
  WindowThemeMode
} from "../shared/electron.js";
import { resolveProductMode, type ResolvedProductMode } from "../shared/productMode.js";
import { DEFAULT_START_URL } from "../shared/startUrl.js";
import {
  MAX_IMAGE_BYTES,
  motionIntensities,
  pluginAccents,
  pluginPositions,
  uiFontFamilies,
  uiFontWeights,
  uiMonoFontFamilies,
  windowMaterials
} from "../shared/uiConstants.js";
import { EmbeddedBrowserSession } from "./browserSession.js";
import {
  assertElectronChannelAllowed,
  createBlockedBrowserSessionHealth,
  createBlockedEmbeddedBrowserState,
  shouldMountEmbeddedBrowser
} from "./complianceGuard.js";
import { PipelineTaskStore, type PersistedPipelineTaskSelection } from "./sessionPersistence.js";
import { configureStableUserData } from "./userData.js";
import { readUiInspectionOptions, startUiInspection } from "./uiInspection.js";
import { createAnalyticsPdfExporter } from "./analyticsPdfExport.js";
import { readClipboardFilesFromSystem } from "./clipboardFiles.js";

app.commandLine.appendSwitch("disable-gpu-sandbox");

if (process.platform === "win32") {
  app.setAppUserModelId("com.hengzhun.physics-grading");
}

const uiInspection = readUiInspectionOptions(process.env, app.isPackaged);
if (uiInspection) app.setPath("appData", path.join(uiInspection.directory, "profile"));
const userDataConfiguration = configureStableUserData(app);

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const isDevelopment = !app.isPackaged;
const devPort = Number(process.env.VITE_PORT ?? 5173);
let apiPort = Number(process.env.PORT ?? (isDevelopment ? 8788 : 0));
const localApiToken = process.env.HENGZHUN_API_TOKEN?.trim() || randomBytes(32).toString("hex");
const nativeWindowsMaterialSupported = process.platform === "win32"
  && Number(process.getSystemVersion().split(".").at(-1)) >= 22621;
const recentPipelineEvents: Array<Record<string, unknown>> = [];
/** 与渲染进程 imageExtractor / 主进程 readTargetImage 一致的安全上限。 */
const MAX_GRADE_IMAGE_BYTES = MAX_IMAGE_BYTES;

let serverProcess: ChildProcess | null = null;
let pipelineLogQueue: Promise<void> = Promise.resolve();
let startupLogQueue: Promise<void> = Promise.resolve();
let activeStartupLogPath: string | null = null;
let hostWindow: BrowserWindow | null = null;
let browserSession: EmbeddedBrowserSession | null = null;
let activeProductMode: ResolvedProductMode = resolveProductMode({ env: process.env });
const WINDOW_BG_LIGHT = "#eef2f9";
const WINDOW_BG_DARK = "#090c12";
let currentWindowThemeMode: WindowThemeMode = "light";
let appQuitPending = false;
let allowAppQuit = false;
let backendShutdownAttempted = false;

function windowThemeConfigPath() {
  return path.join(app.getPath("userData"), "window-theme.json");
}

function normalizeWindowThemeMode(value: unknown): WindowThemeMode {
  return value === "dark" || value === "light" || value === "system" ? value : "light";
}

function readPersistedWindowTheme(): WindowThemeMode {
  try {
    const raw = readFileSync(windowThemeConfigPath(), "utf8");
    const parsed = JSON.parse(raw) as { themeMode?: unknown };
    return normalizeWindowThemeMode(parsed?.themeMode);
  } catch {
    return "light";
  }
}

function resolveWindowBackgroundColor(mode: WindowThemeMode): string {
  const isDark = mode === "dark" || (mode === "system" && nativeTheme.shouldUseDarkColors);
  return isDark ? WINDOW_BG_DARK : WINDOW_BG_LIGHT;
}

function syncWindowThemeToHost(mode: WindowThemeMode) {
  currentWindowThemeMode = mode;
  nativeTheme.themeSource = mode;
  const bg = resolveWindowBackgroundColor(mode);
  if (hostWindow && !hostWindow.isDestroyed()) {
    try {
      hostWindow.setBackgroundColor(bg);
    } catch {
      // Ignore transient setBackgroundColor errors while window is closing.
    }
  }
}

async function persistWindowTheme(mode: WindowThemeMode) {
  try {
    const filePath = windowThemeConfigPath();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify({ themeMode: mode }), "utf8");
  } catch {
    // Non-critical preference cache.
  }
}
let activePipelineTask: {
  mode: PipelineTaskSelection["mode"];
  targetUrl: string;
  context: PipelineTemplateContext;
} | null = null;
const pipelineTaskStore = new PipelineTaskStore(path.join(app.getPath("userData"), "target-session", "pipeline-task.json"));
let pipelineTaskRestorePromise: Promise<void> | undefined;

function startupLogCandidates() {
  const installDirectory = app.isPackaged
    ? path.dirname(process.resourcesPath)
    : path.resolve(currentDirectory, "../..");
  const candidates = [
    path.join(installDirectory, "startup.log"),
    path.join(app.getPath("userData"), "startup.log")
  ];
  return candidates.filter((candidate, index) => candidates.indexOf(candidate) === index);
}

function startupLogPath() {
  return activeStartupLogPath || startupLogCandidates()[0];
}

function recordStartupLog(message: string, error?: unknown) {
  const detail = error instanceof Error ? `${error.message}\n${error.stack || ""}` : error === undefined ? "" : String(error);
  const line = `[${new Date().toISOString()}] ${message}${detail ? `\n${detail}` : ""}\n`;
  startupLogQueue = startupLogQueue.then(async () => {
    const candidates = activeStartupLogPath ? [activeStartupLogPath, ...startupLogCandidates()] : startupLogCandidates();
    let lastError: unknown;
    for (const candidate of candidates.filter((value, index) => candidates.indexOf(value) === index)) {
      try {
        await mkdir(path.dirname(candidate), { recursive: true });
        await appendFile(candidate, line, "utf8");
        activeStartupLogPath = candidate;
        return;
      } catch (writeError) {
        lastError = writeError;
        if (candidate === activeStartupLogPath) activeStartupLogPath = null;
      }
    }
    if (isDevelopment && lastError) console.error("[electron] 无法写入启动诊断日志", lastError);
  }).catch(() => undefined);
  if (isDevelopment) console.error(`[electron] ${message}`, error ?? "");
}

function describeStartupError(error: unknown) {
  return error instanceof Error ? error.message : String(error || "未知启动错误");
}

async function reportStartupFailure(error: unknown) {
  const message = describeStartupError(error);
  recordStartupLog("工作台启动失败", error);
  await startupLogQueue;
  const logPath = startupLogPath();
  if (uiInspection) { app.exit(1); return; }
  try {
    dialog.showErrorBox(
      "衡准工作台无法启动",
      `${message}\n\n详细诊断已保存到：\n${logPath}\n\n请将该文件发送给技术支持。`
    );
  } catch {
    // The error is already persisted; showing a dialog can fail during
    // shutdown on some Windows versions.
  }
  app.quit();
}

function localBaseUrl() {
  return isDevelopment ? `http://127.0.0.1:${devPort}` : `http://127.0.0.1:${apiPort}`;
}

function requireBrowserSession() {
  if (!browserSession) throw new Error("嵌入式浏览器尚未就绪");
  return browserSession;
}

function attachEmbeddedBrowserSession(window: BrowserWindow) {
  const session = new EmbeddedBrowserSession({
    window,
    preloadPath: path.join(currentDirectory, "targetPreload.cjs"),
    homeUrl: uiInspection ? `${localBaseUrl()}/zhixue-mock` : DEFAULT_START_URL,
    offscreenRendering: Boolean(uiInspection)
  });
  session.view.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession = session;
  void session.initialize().then((health) => {
    recordPipelineEvent({
      type: "browser_session_restored",
      encryptionAvailable: health.encryptionAvailable,
      vaultCookieCount: health.vaultCookieCount,
      restoredCookieCount: health.restoredCookieCount,
      liveTargetCookieCount: health.liveTargetCookieCount,
      persistentCookieCount: health.persistentCookieCount,
      sessionCookieCount: health.sessionCookieCount,
      cookieNames: health.cookieNames,
      lastTargetUrl: health.lastTargetUrl,
      persistenceError: health.persistenceError
    });
  }).catch((error: unknown) => {
    recordPipelineEvent({
      type: "browser_load_failed",
      reason: error instanceof Error ? error.message : "目标网页加载失败"
    });
  });
  return session;
}

async function syncProductModeFromServer(): Promise<ResolvedProductMode> {
  try {
    const serverMode = await apiJson<ResolvedProductMode>("/api/product-mode");
    activeProductMode = resolveProductMode({
      env: process.env,
      configuredMode: serverMode.mode,
      configuredCompliance: serverMode.compliance
    });
  } catch {
    activeProductMode = resolveProductMode({ env: process.env });
  }
  if (!shouldMountEmbeddedBrowser(activeProductMode)) {
    if (browserSession) {
      browserSession.dispose();
      browserSession = null;
    }
    activePipelineTask = null;
    if (hostWindow && !hostWindow.isDestroyed() && !hostWindow.webContents.isDestroyed()) {
      hostWindow.setTitle("衡准 · AI 证据级预判分独立工作台");
      hostWindow.webContents.send("browser:state", createBlockedEmbeddedBrowserState(activeProductMode));
    }
  } else if (hostWindow && !hostWindow.isDestroyed()) {
    hostWindow.setTitle("衡准自动改卷工作台");
    if (!browserSession) {
      const restoredSession = attachEmbeddedBrowserSession(hostWindow);
      if (!hostWindow.webContents.isDestroyed()) {
        hostWindow.webContents.send("browser:state", restoredSession.getState());
        hostWindow.webContents.send("browser:request-surface");
      }
    }
  }
  return activeProductMode;
}

async function flushAllBrowserStorage() {
  const operations: Promise<void>[] = [];
  if (browserSession) operations.push(browserSession.flushStorage());
  if (hostWindow && !hostWindow.isDestroyed() && !hostWindow.webContents.isDestroyed()) {
    const hostSession = hostWindow.webContents.session;
    hostSession.flushStorageData();
    operations.push(hostSession.cookies.flushStore());
  }
  await Promise.all(operations);
}

async function apiJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-Hengzhun-Token", localApiToken);
  const signal = init?.signal ?? AbortSignal.timeout(30_000);
  const response = await fetch(`http://127.0.0.1:${apiPort}${pathname}`, { ...init, headers, signal });
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(body.error || `本地服务返回 ${response.status}`);
  return body as T;
}

function isTrustedHostUrl(value: string) {
  try {
    return new URL(value).origin === new URL(localBaseUrl()).origin;
  } catch {
    return false;
  }
}

function isTrustedHostSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return Boolean(
    hostWindow
    && event.sender === hostWindow.webContents
    && event.senderFrame === hostWindow.webContents.mainFrame
    && isTrustedHostUrl(event.senderFrame.url)
  );
}

function requireHostSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  if (!isTrustedHostSender(event)) throw new Error("非可信工作台页面不允许执行该操作");
}

function isTargetMainFrameSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  if (!browserSession) return false;
  const contents = browserSession.view.webContents;
  if (contents.isDestroyed()) return false;
  return event.sender === contents && event.senderFrame === contents.mainFrame;
}

function requireTargetMainFrameSender(
  event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
  message = "非目标网页主框架不允许执行该操作"
) {
  const session = requireBrowserSession();
  const contents = session.view.webContents;
  if (contents.isDestroyed() || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
    throw new Error(message);
  }
  return session;
}

function detectBitmapMimeType(bytes: Buffer): string | null {
  if (bytes.byteLength >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.byteLength >= 6) {
    const gifHeader = bytes.subarray(0, 6).toString("ascii");
    if (gifHeader === "GIF87a" || gifHeader === "GIF89a") return "image/gif";
  }
  if (bytes.byteLength >= 12
    && bytes.subarray(0, 4).toString("ascii") === "RIFF"
    && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (bytes.byteLength >= 2 && bytes.subarray(0, 2).toString("ascii") === "BM") {
    return "image/bmp";
  }
  return null;
}

function decodeGradeImageDataUrl(imageDataUrl: unknown): { bytes: Buffer; mimeType: string } {
  if (typeof imageDataUrl !== "string" || !imageDataUrl) {
    throw new Error("答卷图片数据无效");
  }
  const maxDataUrlLength = Math.ceil((MAX_GRADE_IMAGE_BYTES * 4) / 3) + 128;
  if (imageDataUrl.length > maxDataUrlLength) {
    throw new Error("答卷图片超过 25 MB 安全上限");
  }
  const match = imageDataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif|bmp));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!match) {
    throw new Error("答卷图片格式无效，仅支持 PNG/JPEG/WebP/GIF/BMP Base64 Data URL");
  }
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.byteLength) {
    throw new Error("无法读取网页答卷图片：图片内容为空");
  }
  if (bytes.byteLength > MAX_GRADE_IMAGE_BYTES) {
    throw new Error("答卷图片超过 25 MB 安全上限");
  }
  const detectedMime = detectBitmapMimeType(bytes);
  if (!detectedMime) {
    throw new Error("答卷图片文件头校验失败，不是受支持的位图图片");
  }
  return { bytes, mimeType: detectedMime };
}

function killProcessTreeSync(pid: number | undefined) {
  if (process.platform !== "win32" || typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return;
  try {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
      timeout: 4_000
    });
  } catch {
    // Process tree may have already exited.
  }
}

async function notifyBackendAgyShutdown() {
  if (!Number.isInteger(apiPort) || apiPort <= 0) return;
  try {
    await fetch(`http://127.0.0.1:${apiPort}/api/health/agy-acp/shutdown`, {
      method: "POST",
      headers: { "X-Hengzhun-Token": localApiToken },
      signal: AbortSignal.timeout(2_500)
    });
  } catch {
    // Backend may already be stopped or unreachable during exit.
  }
}

async function gracefullyStopServerProcess() {
  if (backendShutdownAttempted) return;
  backendShutdownAttempted = true;

  await notifyBackendAgyShutdown();

  const child = serverProcess;
  if (!child || child.killed || child.exitCode != null) {
    terminateServerProcess();
    return;
  }

  const exited = new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", done);
      child.off("message", onMessage);
      resolve();
    };
    const onMessage = (message: unknown) => {
      if (message && typeof message === "object" && (message as { type?: string }).type === "hengzhun-shutdown-complete") {
        done();
      }
    };
    const timer = setTimeout(done, 1_500);
    child.once("exit", done);
    child.on("message", onMessage);
  });

  try {
    if (child.connected) {
      child.send({ type: "hengzhun-graceful-shutdown" });
    }
  } catch {
    // Ignore IPC channel errors during shutdown.
  }

  await exited;
  terminateServerProcess();
}

function terminateServerProcess() {
  const child = serverProcess;
  const pid = child?.pid;
  if (child && !child.killed && child.exitCode == null) {
    try {
      child.kill();
    } catch {
      // Child process may have already exited.
    }
  }
  if (typeof pid === "number" && pid > 0) {
    killProcessTreeSync(pid);
  }
  serverProcess = null;
}

async function loadPipelineTemplate(selection: PipelineTaskSelection): Promise<PipelineTemplateContext> {
  if (selection.mode === "test") {
    return apiJson<PipelineTemplateContext>("/api/pipeline/fixture");
  }
  const templateId = selection.templateId?.trim();
  if (!templateId) throw new Error("真实批改任务未指定评分模板");
  const detail = await apiJson<{
    id: string;
    title: string;
    builtIn?: boolean;
    questionText: string;
    referenceText: string;
    rubric: PipelineTemplateContext["rubric"];
  }>(`/api/templates/${encodeURIComponent(templateId)}`);
  if (detail.builtIn) throw new Error("内置测试模板只能从流水线测试入口使用");
  return {
    templateId: detail.id,
    title: detail.title,
    ready: true,
    questionText: detail.questionText,
    referenceText: detail.referenceText,
    rubric: detail.rubric
  };
}

async function restorePipelineTask() {
  if (!shouldMountEmbeddedBrowser(activeProductMode)) return;
  if (activePipelineTask) return;
  if (pipelineTaskRestorePromise) return pipelineTaskRestorePromise;
  pipelineTaskRestorePromise = (async () => {
    let saved: PersistedPipelineTaskSelection | undefined;
    try {
      saved = await pipelineTaskStore.load();
    } catch (error) {
      recordStartupLog("读取持久化批改任务失败，已自动清理损坏配置", error);
      await pipelineTaskStore.clear().catch(() => undefined);
      return;
    }
    if (!saved) return;
    const selection: PersistedPipelineTaskSelection = saved.mode === "test"
      ? { mode: "test", targetUrl: `${localBaseUrl()}/zhixue-mock?embedded=1` }
      : saved;
    let context: PipelineTemplateContext;
    try {
      context = await loadPipelineTemplate(selection);
    } catch (error) {
      recordStartupLog("恢复持久化评分模板失败，已自动清理过期任务绑定", error);
      await pipelineTaskStore.clear().catch(() => undefined);
      return;
    }
    const session = requireBrowserSession();
    await session.initialize();
    if (activePipelineTask) return;
    const currentUrl = session.getState().url;
    if (currentUrl !== selection.targetUrl) await session.setHomeUrl(selection.targetUrl, true);
    if (activePipelineTask) return;
    activePipelineTask = { mode: selection.mode, targetUrl: selection.targetUrl, context };
    recordPipelineEvent({
      type: "pipeline_template_restored",
      mode: selection.mode,
      templateId: context.templateId,
      templateTitle: context.title,
      totalScore: context.rubric.totalScore,
      targetUrl: selection.targetUrl
    });
  })().finally(() => {
    pipelineTaskRestorePromise = undefined;
  });
  return pipelineTaskRestorePromise;
}

function recordPipelineEvent(payload: Record<string, unknown>) {
  const entry = { timestamp: new Date().toISOString(), ...payload };
  recentPipelineEvents.push(entry);
  if (recentPipelineEvents.length > 300) recentPipelineEvents.splice(0, recentPipelineEvents.length - 300);
  const filePath = path.join(app.getPath("userData"), "pipeline-events.jsonl");
  pipelineLogQueue = pipelineLogQueue.then(async () => {
    await mkdir(path.dirname(filePath), { recursive: true });
    await appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
  }).catch(() => undefined);
  if (hostWindow && !hostWindow.isDestroyed() && !hostWindow.webContents.isDestroyed()) {
    hostWindow.webContents.send("pipeline:event", entry);
  }
}

async function startPackagedServer() {
  if (isDevelopment) return;
  const packagedRoot = path.join(process.resourcesPath, "app.asar.unpacked");
  const asarRoot = path.join(process.resourcesPath, "app.asar");
  // Keep the server entry inside app.asar whenever possible. Electron's
  // asar-aware module loader can then resolve dependencies from
  // app.asar/node_modules. Running the entry from app.asar.unpacked makes
  // Node walk only the unpacked directory tree, so packages such as express
  // inside app.asar become invisible in a packaged installation.
  const candidates = [
    {
      entry: path.join(asarRoot, "dist-server/server/index.js"),
      dist: path.join(asarRoot, "dist")
    },
    {
      entry: path.join(packagedRoot, "dist-server/server/index.js"),
      dist: path.join(packagedRoot, "dist")
    }
  ];
  const selected = candidates.find((candidate) => existsSync(candidate.entry));
  if (!selected) {
    throw new Error(`打包版缺少本地 API 服务入口：${candidates.map((candidate) => candidate.entry).join("；")}`);
  }
  recordStartupLog(`准备启动本地 API：${selected.entry}`);
  const child = fork(selected.entry, [], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      PORT: String(apiPort),
      APP_DIST_DIR: selected.dist,
      APP_DATA_DIR: app.getPath("userData"),
      HENGZHUN_API_TOKEN: localApiToken
    },
    silent: true
  });
  serverProcess = child;
  child.stdout?.on("data", (chunk: Buffer | string) => recordStartupLog(`本地 API 输出：${String(chunk).trimEnd()}`));
  child.stderr?.on("data", (chunk: Buffer | string) => recordStartupLog(`本地 API 错误：${String(chunk).trimEnd()}`));
  child.once("error", (error) => recordStartupLog("本地 API 子进程错误", error));
  child.once("exit", (code, signal) => {
    if (serverProcess === child) serverProcess = null;
    recordStartupLog(`本地 API 子进程退出：code=${code ?? "unknown"}, signal=${signal ?? "none"}`);
  });
  apiPort = await new Promise<number>((resolve, reject) => {
    const onMessage = (message: unknown) => {
      const payload = message as { type?: string; port?: number };
      if (payload.type !== "hengzhun-api-listening" || !Number.isInteger(payload.port) || Number(payload.port) <= 0) return;
      clearTimeout(timeout);
      child.off("message", onMessage);
      resolve(Number(payload.port));
    };
    const timeout = setTimeout(() => {
      child.off("message", onMessage);
      if (!child.killed) {
        try {
          child.kill();
        } catch {
          // Process may have exited already.
        }
      }
      if (serverProcess === child) serverProcess = null;
      reject(new Error("本地 API 服务启动超时"));
    }, 12_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      child.off("message", onMessage);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      child.off("message", onMessage);
      reject(new Error(`本地 API 服务提前退出：${code ?? "unknown"}`));
    });
    child.on("message", onMessage);
  });
}

async function waitForHostServer() {
  let lastError: unknown;
  const maxAttempts = isDevelopment ? 300 : 120;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetch(`${localBaseUrl()}/api/health`);
      if (response.ok) {
        recordStartupLog(`本地 API 已就绪：${localBaseUrl()}`);
        return;
      }
      lastError = new Error(`工作台服务返回 HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  const targetUrl = localBaseUrl();
  const detail = lastError instanceof Error ? lastError.message : String(lastError || "无响应");
  const guidance = isDevelopment
    ? `等待本地开发服务超时（已等待 30 秒，目标：${targetUrl}）。\n请确认是通过 "npm run electron:dev" 启动工作台，且终端中的 API 与 Vite 服务无报错。\n底层错误：${detail}`
    : `等待本地 API 服务超时（目标：${targetUrl}）。\n底层错误：${detail}`;
  recordStartupLog("等待本地 API 超时", lastError);
  throw new Error(guidance);
}

function createWindow() {
  const allowEmbeddedBrowser = shouldMountEmbeddedBrowser(activeProductMode);
  currentWindowThemeMode = readPersistedWindowTheme();
  nativeTheme.themeSource = currentWindowThemeMode;
  const initialBackgroundColor = resolveWindowBackgroundColor(currentWindowThemeMode);
  const window = new BrowserWindow({
    show: !uiInspection,
    skipTaskbar: Boolean(uiInspection),
    width: 1560,
    height: 960,
    minWidth: 1180,
    minHeight: 720,
    ...(isDevelopment ? { icon: path.resolve(currentDirectory, "../../build/icon.ico") } : {}),
    backgroundColor: initialBackgroundColor,
    backgroundMaterial: nativeWindowsMaterialSupported ? "mica" : "none",
    title: allowEmbeddedBrowser ? "衡准自动改卷工作台" : "衡准 · AI 证据级预判分独立工作台",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(currentDirectory, "preload.cjs"),
      additionalArguments: [
        `--hengzhun-api-token=${localApiToken}`,
        `--hengzhun-product-mode=${activeProductMode.mode}`,
        `--hengzhun-commercial-mode=${allowEmbeddedBrowser ? "0" : "1"}`,
        `--hengzhun-product-mode-source=${activeProductMode.source}`,
        ...(activeProductMode.envVarName ? [`--hengzhun-product-mode-env=${activeProductMode.envVarName}`] : []),
        ...(uiInspection ? ["--hengzhun-ui-inspection"] : [])
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  hostWindow = window;
  if (allowEmbeddedBrowser) {
    attachEmbeddedBrowserSession(window);
  } else {
    browserSession = null;
    recordStartupLog(`商业独立合规模式已启用（source=${activeProductMode.source}${activeProductMode.envVarName ? `, env=${activeProductMode.envVarName}` : ""}）：已跳过第三方网阅嵌入式浏览器与注入脚本挂载`);
  }

  let windowClosePending = false;
  let allowWindowClose = false;
  window.on("close", (event) => {
    if (allowAppQuit || allowWindowClose) return;
    event.preventDefault();
    if (windowClosePending) return;
    windowClosePending = true;
    void flushAllBrowserStorage().catch((error: unknown) => {
      recordPipelineEvent({
        type: "browser_storage_flush_failed",
        reason: error instanceof Error ? error.message : "浏览器登录状态写盘失败"
      });
    }).finally(() => {
      allowWindowClose = true;
      if (!window.isDestroyed()) window.close();
    });
  });

  window.on("closed", () => {
    browserSession?.dispose();
    hostWindow = null;
    browserSession = null;
  });
  window.on("resize", () => {
    if (!window.webContents.isDestroyed()) window.webContents.send("browser:request-surface");
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedHostUrl(url)) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (!isTrustedHostUrl(url)) event.preventDefault();
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  void (async () => {
    await window.webContents.session.cookies.set({
      url: localBaseUrl(),
      name: "hengzhun_api_token",
      value: localApiToken,
      httpOnly: true,
      sameSite: "strict",
      secure: false
    });
    await window.loadURL(`${localBaseUrl()}/?electron=1`);
  })().catch((error: unknown) => {
    recordPipelineEvent({
      type: "host_window_load_failed",
      reason: error instanceof Error ? error.message : "工作台加载失败"
    });
  });
}

ipcMain.handle("product:get-mode", (event) => {
  requireHostSender(event);
  return activeProductMode;
});

ipcMain.handle("product:sync-mode", async (event) => {
  requireHostSender(event);
  return syncProductModeFromServer();
});

ipcMain.handle("pipeline:sha256", async (event, payload: { bytes?: Uint8Array | number[] }) => {
  assertElectronChannelAllowed(activeProductMode, "pipeline:sha256");
  requireTargetMainFrameSender(event, "非目标网页主框架不允许计算答卷哈希");
  const raw = payload?.bytes;
  let buffer: Buffer;
  if (raw instanceof Uint8Array) {
    if (raw.byteLength < 1 || raw.byteLength > MAX_IMAGE_BYTES) {
      throw new Error("待计算哈希的图片数据长度超出安全范围");
    }
    buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  } else if (Array.isArray(raw)) {
    if (raw.length < 1 || raw.length > MAX_IMAGE_BYTES) {
      throw new Error("待计算哈希的图片数据长度超出安全范围");
    }
    buffer = Buffer.from(raw);
  } else {
    throw new Error("没有收到可计算哈希的图片数据");
  }
  return createHash("sha256").update(buffer).digest("hex");
});

ipcMain.handle("pipeline:read-target-image", async (event, payload: { url?: string; documentUrl?: string }) => {
  assertElectronChannelAllowed(activeProductMode, "pipeline:read-target-image");
  const session = requireTargetMainFrameSender(event, "非目标网页主框架不允许读取答卷图片");
  if (typeof payload?.url !== "string" || typeof payload?.documentUrl !== "string") {
    throw new Error("答卷图片请求参数无效");
  }
  return session.readTargetImage(payload.url, payload.documentUrl);
});

ipcMain.handle("pipeline:recent-events", (event) => {
  requireHostSender(event);
  return recentPipelineEvents.slice(-100);
});

ipcMain.handle("pipeline:model-setup-status", async (event): Promise<ModelSetupStatus> => {
  requireHostSender(event);
  const config = await apiJson<null | {
    name: string;
    baseUrl: string;
    visionModel: string;
    enabled: boolean;
    hasApiKey: boolean;
    updatedAt: string;
  }>("/api/model-config");
  if (!config) return { configured: false, enabled: false, hasApiKey: false };
  return {
    configured: true,
    enabled: config.enabled,
    hasApiKey: config.hasApiKey,
    name: config.name,
    baseUrl: config.baseUrl,
    visionModel: config.visionModel,
    updatedAt: config.updatedAt
  };
});

ipcMain.handle("pipeline:test-model", async (event): Promise<ModelConnectionTestResult> => {
  requireHostSender(event);
  const result = await apiJson<{ model: string; durationMs: number }>("/api/model-config/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "vision" })
  });
  return {
    ok: true,
    model: result.model,
    durationMs: result.durationMs,
    message: `视觉模型 ${result.model} 连接成功`
  };
});

ipcMain.handle("pipeline:inspect-target", async (event) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "pipeline:inspect-target");
  return requireBrowserSession().inspectTargetPage();
});

ipcMain.handle("pipeline:plugin-diagnostic", async (event, request: PluginDiagnosticRequest) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "pipeline:plugin-diagnostic");
  const result = await requireBrowserSession().runPluginDiagnostic(request);
  recordPipelineEvent({
    type: "plugin_diagnostic_completed",
    action: result.action,
    pageKey: result.pageKey,
    previousPageKey: result.previousPageKey,
    score: result.score,
    fieldId: result.fieldId,
    savedImage: result.savedImage
  });
  return result;
});

ipcMain.handle("pipeline:dry-run", async (event, options: PipelineDryRunOptions) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "pipeline:dry-run");
  await restorePipelineTask();
  if (!activePipelineTask?.context.ready) throw new Error("请先选择真实评分标准");
  return requireBrowserSession().dryRunCurrentAnswer({ verifyWrite: Boolean(options?.verifyWrite) });
});

ipcMain.handle("pipeline:select-task", async (event, selection: PipelineTaskSelection) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "pipeline:select-task");
  if (!selection || (selection.mode !== "production" && selection.mode !== "test")) {
    throw new Error("批改任务类型无效");
  }
  const context = await loadPipelineTemplate(selection);
  const targetUrl = selection.mode === "test"
    ? `${localBaseUrl()}/zhixue-mock?embedded=1`
    : selection.targetUrl?.trim();
  if (!targetUrl) throw new Error("真实批改任务未指定阅卷页面");
  const session = requireBrowserSession();
  const activePhases = new Set(["preflight", "extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next"]);
  if (activePhases.has(session.getState().plugin.phase)) {
    throw new Error("流水线正在处理答卷，请先暂停后再更换评分标准");
  }
  const currentUrl = session.getState().url;
  await session.setHomeUrl(targetUrl, currentUrl !== targetUrl);
  const persistedSelection: PersistedPipelineTaskSelection = {
    mode: selection.mode,
    targetUrl,
    ...(context.templateId ? { templateId: context.templateId } : {})
  };
  await pipelineTaskStore.save(persistedSelection);
  activePipelineTask = { mode: selection.mode, targetUrl, context };
  recordPipelineEvent({
    type: "pipeline_template_bound",
    mode: selection.mode,
    templateId: context.templateId,
    templateTitle: context.title,
    totalScore: context.rubric.totalScore,
    targetUrl
  });
  return context;
});

ipcMain.handle("pipeline:template-context", (event) => {
  requireHostSender(event);
  if (!shouldMountEmbeddedBrowser(activeProductMode)) return null;
  return restorePipelineTask().then(() => activePipelineTask?.context ?? null);
});

ipcMain.handle("pipeline:assert-task", (event) => {
  return (async () => {
    assertElectronChannelAllowed(activeProductMode, "pipeline:assert-task");
    requireTargetMainFrameSender(event, "非目标网页主框架不允许启动批改任务");
    await restorePipelineTask();
    if (!activePipelineTask?.context.ready) throw new Error("尚未选择批改任务，请先在工作台绑定评分标准");
    return {
      templateId: activePipelineTask.context.templateId,
      templateTitle: activePipelineTask.context.title,
      rubricTitle: activePipelineTask.context.rubric?.title,
      mode: activePipelineTask.mode
    };
  })();
});

ipcMain.handle("pipeline:grade-image", async (event, payload: {
  pageKey: string;
  imageHash: string;
  sourcePageKey?: string;
  imageDataUrl: string;
  studentId?: string;
  fileName?: string;
  sourceContext?: Record<string, unknown>;
}) => {
  assertElectronChannelAllowed(activeProductMode, "pipeline:grade-image");
  requireTargetMainFrameSender(event, "非目标网页主框架不允许提交答卷图像");
  await restorePipelineTask();
  const task = activePipelineTask;
  if (!task?.context.ready) throw new Error("请先从批改任务或流水线测试入口选择任务");
  const { bytes, mimeType } = decodeGradeImageDataUrl(payload?.imageDataUrl);
  const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
  const form = new FormData();
  form.append("templateId", task.context.templateId);
  form.append("pageKey", payload.pageKey);
  form.append("imageHash", payload.imageHash);
  if (payload.sourcePageKey) form.append("sourcePageKey", payload.sourcePageKey);
  if (payload.studentId) form.append("studentId", payload.studentId);
  if (payload.fileName) form.append("fileName", payload.fileName);
  if (payload.sourceContext) form.append("sourceContext", JSON.stringify(payload.sourceContext));
  form.append("image", blob, payload.fileName || `${payload.imageHash}.png`);
  const response = await fetch(`http://127.0.0.1:${apiPort}/api/pipeline/grade`, {
    method: "POST",
    headers: { "X-Hengzhun-Token": localApiToken },
    body: form
  });
  const body = await response.json().catch(() => ({})) as { error?: string; [key: string]: unknown };
  if (!response.ok) throw new Error(body.error || `批改服务返回 ${response.status}`);
  return body;
});

ipcMain.handle("pipeline:record-submission", async (event, payload: PipelineSubmissionRecordInput) => {
  assertElectronChannelAllowed(activeProductMode, "pipeline:record-submission");
  requireTargetMainFrameSender(event, "非目标网页主框架不允许写入站点提交状态");
  if (!payload?.resultId) return null;
  const response = await fetch(`http://127.0.0.1:${apiPort}/api/history-records/${encodeURIComponent(payload.resultId)}/site-submission`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hengzhun-Token": localApiToken
    },
    body: JSON.stringify(payload)
  });
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) {
    throw new Error(body?.error || `提交审计状态回写失败（HTTP ${response.status}）`);
  }
  return body;
});

ipcMain.handle("pipeline:discard-unsubmitted", async (event, payload: { resultId?: string }) => {
  assertElectronChannelAllowed(activeProductMode, "pipeline:discard-unsubmitted");
  requireTargetMainFrameSender(event, "非目标网页主框架不允许清理未提交记录");
  const resultId = payload?.resultId?.trim();
  if (!resultId) return null;
  const response = await fetch(`http://127.0.0.1:${apiPort}/api/history-records`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      "X-Hengzhun-Token": localApiToken
    },
    body: JSON.stringify({ ids: [resultId] })
  });
  return response.ok ? await response.json().catch(() => null) : null;
});

ipcMain.on("pipeline:event", (event, payload: Record<string, unknown>) => {
  if (!shouldMountEmbeddedBrowser(activeProductMode) || !isTargetMainFrameSender(event)) return;
  recordPipelineEvent(payload);
});

ipcMain.on("plugin:status", (event, payload: PluginStatus) => {
  if (!shouldMountEmbeddedBrowser(activeProductMode) || !isTargetMainFrameSender(event)) return;
  browserSession?.updatePlugin(payload);
});

ipcMain.on("plugin:request-start", (event) => {
  if (!shouldMountEmbeddedBrowser(activeProductMode) || !isTargetMainFrameSender(event)) return;
  if (!hostWindow || hostWindow.isDestroyed()) return;
  hostWindow.webContents.send("pipeline:request-start");
});

ipcMain.on("plugin:response", (event, payload: PluginResponse) => {
  if (!shouldMountEmbeddedBrowser(activeProductMode) || !isTargetMainFrameSender(event)) return;
  browserSession?.resolvePluginResponse(payload);
});

ipcMain.handle("browser:get-state", (event) => {
  requireHostSender(event);
  if (!shouldMountEmbeddedBrowser(activeProductMode) || !browserSession) {
    return createBlockedEmbeddedBrowserState(activeProductMode);
  }
  return browserSession.getState();
});
ipcMain.handle("browser:session-health", (event) => {
  requireHostSender(event);
  if (!shouldMountEmbeddedBrowser(activeProductMode) || !browserSession) {
    return createBlockedBrowserSessionHealth(app.getPath("userData"));
  }
  return browserSession.getSessionHealth();
});
ipcMain.handle("browser:navigate", (event, url: string) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "browser:navigate");
  return requireBrowserSession().navigate(url);
});
ipcMain.handle("browser:action", (event, action: BrowserAction) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "browser:action");
  return requireBrowserSession().action(action);
});
ipcMain.handle("plugin:set-preferences", (event, preferences: PluginUiPreferences) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "plugin:set-preferences");
  if (!browserSession) return;
  const accents = new Set<string>(pluginAccents);
  const positions = new Set<string>(pluginPositions);
  const materials = new Set<string>(windowMaterials);
  const motionValues = new Set<string>(motionIntensities);
  const fontFamilyValues = new Set<string>(uiFontFamilies);
  const monoFontFamilyValues = new Set<string>(uiMonoFontFamilies);
  const fontWeightValues = new Set<number>(uiFontWeights);
  const numericPreference = (value: unknown, fallback: number, min: number, max: number) => {
    const numberValue = typeof value === "number" ? value : Number(value);
    return Number.isFinite(numberValue) ? Math.min(max, Math.max(min, numberValue)) : fallback;
  };
  const requestedFontWeight = Number(preferences?.fontWeight);
  requireBrowserSession().setPluginPreferences({
    accent: accents.has(preferences?.accent) ? preferences.accent : "teal",
    visible: preferences?.visible !== false,
    defaultCollapsed: Boolean(preferences?.defaultCollapsed),
    position: positions.has(preferences?.position) ? preferences.position : "bottom-right",
    confirmBeforeStart: preferences?.confirmBeforeStart !== false,
    material: materials.has(preferences?.material as WindowMaterial) ? preferences.material as WindowMaterial : "mica",
    motionIntensity: motionValues.has(preferences?.motionIntensity as string) ? preferences.motionIntensity : "comfortable",
    reduceMotion: preferences?.reduceMotion === true,
    fontFamily: fontFamilyValues.has(preferences?.fontFamily as string) ? preferences.fontFamily : "noto-sans-sc",
    monoFontFamily: monoFontFamilyValues.has(preferences?.monoFontFamily as string) ? preferences.monoFontFamily : "cascadia",
    fontWeight: fontWeightValues.has(requestedFontWeight) ? requestedFontWeight : 500,
    fontScale: numericPreference(preferences?.fontScale, 1.1, 0.9, 1.2),
    lineHeight: numericPreference(preferences?.lineHeight, 1.5, 1.3, 1.9),
    letterSpacing: numericPreference(preferences?.letterSpacing, 0, -0.02, 0.06)
  });
});
ipcMain.handle("window:set-material", (event, material: WindowMaterial) => {
  requireHostSender(event);
  if (!nativeWindowsMaterialSupported || !hostWindow || hostWindow.isDestroyed()) return;
  const materialMap: Record<WindowMaterial, "none" | "mica" | "acrylic"> = {
    solid: "none",
    mica: "mica",
    acrylic: "acrylic"
  };
  const safeMaterial = materialMap[material] ?? "mica";
  try {
    hostWindow.setBackgroundMaterial(safeMaterial);
  } catch {
    hostWindow.setBackgroundMaterial("none");
  }
});
ipcMain.handle("window:set-theme", (event, themeMode: WindowThemeMode) => {
  requireHostSender(event);
  const normalized = normalizeWindowThemeMode(themeMode);
  syncWindowThemeToHost(normalized);
  void persistWindowTheme(normalized);
});
ipcMain.handle("pipeline:control", async (event, control: PipelineControl, options?: PipelineStartOptions) => {
  requireHostSender(event);
  assertElectronChannelAllowed(activeProductMode, "pipeline:control");
  if (control === "start") {
    await restorePipelineTask();
    if (!activePipelineTask) {
      const reason = "尚未选择批改任务，请先在工作台绑定评分标准";
      recordPipelineEvent({ type: "pipeline_start_rejected", phase: "failed", reason });
      throw new Error(reason);
    }
  }
  const session = requireBrowserSession();
  const sanitizedOptions: PipelineStartOptions | undefined =
    typeof options?.pauseAfterCount === "number" && Number.isFinite(options.pauseAfterCount) && Math.floor(options.pauseAfterCount) >= 1
      ? { pauseAfterCount: Math.floor(options.pauseAfterCount) }
      : undefined;
  if (sanitizedOptions !== undefined) {
    if (session.view.webContents.isDestroyed()) return { ok: false, message: "目标网页已关闭" };
    session.view.webContents.send("plugin:command", { control, options: sanitizedOptions });
    return { ok: true };
  }
  return session.controlPipeline(control);
});

ipcMain.handle("notification:show", (event, options: { title: string; body: string; silent?: boolean }) => {
  requireHostSender(event);
  if (!Notification.isSupported()) {
    return { ok: false, message: "当前系统环境不支持系统桌面通知" };
  }
  try {
    const notification = new Notification({
      title: options?.title || "衡准自动改卷工作台",
      body: options?.body || "",
      silent: options?.silent !== false
    });
    notification.on("click", () => {
      if (hostWindow && !hostWindow.isDestroyed()) {
        if (hostWindow.isMinimized()) hostWindow.restore();
        hostWindow.show();
        hostWindow.focus();
      }
    });
    notification.show();
    return { ok: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    recordStartupLog("显示系统通知失败", err);
    return { ok: false, message };
  }
});

const analyticsPdfExporter = createAnalyticsPdfExporter({
  getHostWindow: () => hostWindow,
  showSaveDialog: (options) => {
    if (!hostWindow || hostWindow.isDestroyed()) {
      throw new Error("工作台主窗口尚未就绪，无法打开 PDF 保存对话框");
    }
    return dialog.showSaveDialog(hostWindow, options);
  },
  getDocumentsPath: () => {
    try {
      return app.getPath("documents");
    } catch {
      return app.getPath("userData");
    }
  },
  createPrintWindow: (options) => new BrowserWindow(options),
  showItemInFolder: (fullPath) => shell.showItemInFolder(fullPath),
  getBaseUrl: () => localBaseUrl(),
  isTrustedHostUrl,
  preloadPath: path.join(currentDirectory, "preload.cjs"),
  localApiToken,
  uiInspection
});

ipcMain.handle("analytics:export-pdf", async (event, request: AnalyticsPdfExportRequest): Promise<AnalyticsPdfExportResult> => {
  requireHostSender(event);
  try {
    return await analyticsPdfExporter.exportAnalyticsPdf(request);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err || "导出学情 A4 PDF 失败");
    recordStartupLog("导出学情 A4 PDF 失败", err);
    return { ok: false, message };
  }
});

ipcMain.handle("analytics:reveal-exported-pdf", (event, filePath: string) => {
  requireHostSender(event);
  return analyticsPdfExporter.revealExportedPdf(filePath);
});

const MAX_REPORT_PREVIEW_HTML_BYTES = 64 * 1024 * 1024;
const openReportPreviewWindows = new Set<BrowserWindow>();

ipcMain.handle("report:open-html-preview", async (event, request: ReportHtmlPreviewRequest) => {
  requireHostSender(event);
  const html = typeof request?.html === "string" ? request.html : "";
  if (!html.trim()) {
    throw new Error("待预览的报告 HTML 内容为空");
  }
  if (Buffer.byteLength(html, "utf8") > MAX_REPORT_PREVIEW_HTML_BYTES) {
    throw new Error("报告 HTML 体积超出桌面预览安全上限（64 MB），请改为下载离线文件后使用浏览器打开");
  }

  const previewDir = path.join(app.getPath("temp"), "hengzhun-report-previews");
  await mkdir(previewDir, { recursive: true });
  const filePath = path.join(previewDir, `report-${randomUUID()}.html`);
  await writeFile(filePath, html, "utf8");

  const previewWindow = new BrowserWindow({
    show: !uiInspection,
    skipTaskbar: Boolean(uiInspection),
    width: request?.fullscreenPreferred ? 1360 : 1080,
    height: request?.fullscreenPreferred ? 840 : 860,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: request?.fullscreenPreferred ? "#0b1120" : "#f1f5f9",
    title: (request?.title?.trim() || "衡准学情报告预览").slice(0, 120),
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  });
  openReportPreviewWindows.add(previewWindow);

  previewWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  previewWindow.webContents.on("will-navigate", (navEvent, targetUrl) => {
    if (!targetUrl.startsWith("file://")) navEvent.preventDefault();
  });
  previewWindow.on("closed", () => {
    openReportPreviewWindows.delete(previewWindow);
    void unlink(filePath).catch(() => undefined);
  });

  await previewWindow.loadFile(filePath);
  if (uiInspection) {
    // Keep inspection runs clean and non-intrusive; close ephemeral preview window on next tick after verifying load.
    setTimeout(() => {
      if (!previewWindow.isDestroyed()) previewWindow.close();
    }, 800);
  }
  return { ok: true, path: filePath };
});

ipcMain.handle("clipboard:read-files", async (event, request?: ReadClipboardFilesRequest) => {
  requireHostSender(event);
  return await readClipboardFilesFromSystem(request);
});

ipcMain.on("browser:set-surface", (event, bounds: BrowserSurfaceBounds) => {
  if (!isTrustedHostSender(event) || !shouldMountEmbeddedBrowser(activeProductMode) || !browserSession) return;
  browserSession.setSurface(bounds);
});

ipcMain.on("browser:set-visible", (event, visible: boolean) => {
  if (!isTrustedHostSender(event) || !shouldMountEmbeddedBrowser(activeProductMode) || !browserSession) return;
  browserSession.setVisible(Boolean(visible));
});

app.whenReady().then(async () => {
  recordStartupLog(`开始启动工作台：packaged=${app.isPackaged}, resourcesPath=${process.resourcesPath}`);
  recordPipelineEvent({
    type: "browser_user_data_ready",
    userDataPath: userDataConfiguration.path,
    migratedFrom: userDataConfiguration.migratedFrom,
    recoveredCookiesFrom: userDataConfiguration.recoveredCookiesFrom
  });
  await startPackagedServer();
  await waitForHostServer();
  await syncProductModeFromServer();
  createWindow();
  if (uiInspection && hostWindow) {
    await startUiInspection(uiInspection, hostWindow, () => browserSession?.view ?? null, () => app.quit());
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error: unknown) => {
  void reportStartupFailure(error);
});

process.on("uncaughtException", (error) => {
  recordStartupLog("Electron 主进程未捕获异常", error);
});

process.on("unhandledRejection", (reason) => {
  recordStartupLog("Electron 主进程未处理 Promise 异常", reason);
});

nativeTheme.on("updated", () => {
  if (currentWindowThemeMode === "system" && hostWindow && !hostWindow.isDestroyed()) {
    try {
      hostWindow.setBackgroundColor(resolveWindowBackgroundColor("system"));
    } catch {
      // Ignore errors if window is tearing down.
    }
  }
});

app.on("before-quit", (event) => {
  if (allowAppQuit) return;
  event.preventDefault();
  if (appQuitPending) return;
  appQuitPending = true;
  void Promise.allSettled([
    flushAllBrowserStorage().catch((error: unknown) => {
      recordPipelineEvent({
        type: "browser_storage_flush_failed",
        reason: error instanceof Error ? error.message : "浏览器登录状态写盘失败"
      });
    }),
    gracefullyStopServerProcess()
  ]).finally(() => {
    allowAppQuit = true;
    app.quit();
  });
});

app.on("will-quit", () => {
  browserSession?.dispose();
  terminateServerProcess();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
