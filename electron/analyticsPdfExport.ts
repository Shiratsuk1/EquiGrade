import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  BrowserWindowConstructorOptions,
  PrintToPDFOptions
} from "electron";
import type {
  AnalyticsPdfExportMode,
  AnalyticsPdfExportRequest,
  AnalyticsPdfExportResult,
  BrowserActionResult
} from "../shared/electron.js";
import type { UiInspectionOptions } from "./uiInspection.js";

const WINDOWS_ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
const WINDOWS_RESERVED_BASENAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const SAFE_TEMPLATE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/;
const SAFE_INSPECTION_PDF_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.pdf$/i;
const MAX_PDF_BASENAME_LENGTH = 96;
const MAX_REVEAL_WHITELIST_ENTRIES = 100;
const DEFAULT_POLL_INTERVAL_MS = 120;
const DEFAULT_RENDER_TIMEOUT_MS = 35_000;
const DEFAULT_POST_READY_SETTLE_MS = 160;

const HEADER_FOOTER_CONTAINER_STYLE =
  'font-size: 8.5px; font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #64748b; width: 100%; padding: 0 12mm; display: flex; justify-content: space-between; align-items: center; box-sizing: border-box; line-height: 1.35; -webkit-print-color-adjust: exact;';

const READ_PRINT_DATASET_EXPRESSION = `(() => {
  const dataset = document.documentElement ? document.documentElement.dataset : undefined;
  return {
    ready: (dataset && dataset.pdfReady) || "",
    error: (dataset && dataset.pdfError) || "",
    title: (dataset && dataset.pdfTitle) || ""
  };
})()`;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncateSafeUtf16(input: string, maxLength: number): string {
  if (input.length <= maxLength) return input;
  let sliced = input.slice(0, maxLength);
  if (sliced.length > 0) {
    const tailCode = sliced.charCodeAt(sliced.length - 1);
    if (tailCode >= 0xd800 && tailCode <= 0xdbff) {
      sliced = sliced.slice(0, -1);
    }
  }
  return sliced;
}

function normalizePdfBaseName(input: string | undefined): string {
  if (typeof input !== "string") return "";
  const stripped = input
    .replace(WINDOWS_ILLEGAL_FILENAME_CHARS, "")
    .trim()
    .replace(/(?:\.pdf)+$/i, "")
    .replace(/[\s.]+$/g, "")
    .trim();
  const truncated = truncateSafeUtf16(stripped, MAX_PDF_BASENAME_LENGTH)
    .replace(/[\s.]+$/g, "")
    .trim();
  if (!truncated || WINDOWS_RESERVED_BASENAME.test(truncated)) {
    return "";
  }
  return truncated;
}

export function sanitizePdfFileName(raw: string | undefined, fallbackBase: string): string {
  const primaryBase = normalizePdfBaseName(raw);
  const secondaryBase = normalizePdfBaseName(fallbackBase);
  const effectiveBase = primaryBase || secondaryBase || "衡准学情讲评报告";
  return `${effectiveBase}.pdf`;
}

export function resolveInspectionPdfOutputPath(inspectionDir: string, outputName: string): string {
  if (typeof inspectionDir !== "string" || !inspectionDir.trim()) {
    throw new Error("后台界面检查目录无效，无法写入导出 PDF");
  }
  if (
    typeof outputName !== "string"
    || !SAFE_INSPECTION_PDF_NAME_PATTERN.test(outputName)
    || outputName.includes("..")
    || WINDOWS_RESERVED_BASENAME.test(outputName)
  ) {
    throw new Error("后台巡检 PDF 输出文件名不合法，仅允许字母、数字、点、下划线或连字符且以 .pdf 结尾");
  }
  const exportsRoot = path.resolve(inspectionDir, "exports");
  const resolvedPath = path.resolve(inspectionDir, "exports", outputName);
  const expectedPrefix = exportsRoot.endsWith(path.sep) ? exportsRoot : `${exportsRoot}${path.sep}`;
  if (!resolvedPath.startsWith(expectedPrefix) || path.dirname(resolvedPath) !== exportsRoot) {
    throw new Error("后台巡检 PDF 输出路径超出受控目录边界");
  }
  return resolvedPath;
}

export function buildA4PrintHeaderFooter(params: {
  title: string;
  mode: AnalyticsPdfExportMode;
}): { headerTemplate: string; footerTemplate: string } {
  const normalizedTitle = typeof params.title === "string"
    ? params.title.replace(/[\r\n\t]+/g, " ").trim()
    : "";
  const escapedTitle = escapeHtml(normalizedTitle);
  const headerLeft = params.mode === "student_worksheet"
    ? "衡准 · 高中物理课后靶向纠错微练单"
    : "衡准 · 物理批后学情诊断与试卷讲评报告";
  const footerLeft = params.mode === "student_worksheet"
    ? "请规范书写物理方程、正负号与有效数字单位"
    : "匿名群体学情诊断 · 聚焦共性问题处理薄弱环节";

  const headerTemplate =
    `<div style='${HEADER_FOOTER_CONTAINER_STYLE}'>` +
    `<span style="white-space: nowrap;">${headerLeft}</span>` +
    `<span style="max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right;">${escapedTitle}</span>` +
    `</div>`;

  const footerTemplate =
    `<div style='${HEADER_FOOTER_CONTAINER_STYLE}'>` +
    `<span style="white-space: nowrap;">${footerLeft}</span>` +
    `<span style="white-space: nowrap;">第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</span>` +
    `</div>`;

  return { headerTemplate, footerTemplate };
}

export function buildA4PrintToPdfOptions(params: {
  title: string;
  mode: AnalyticsPdfExportMode;
}): PrintToPDFOptions {
  const { headerTemplate, footerTemplate } = buildA4PrintHeaderFooter(params);
  return {
    pageSize: "A4",
    landscape: false,
    printBackground: true,
    preferCSSPageSize: false,
    displayHeaderFooter: true,
    margins: {
      top: 0.52,
      bottom: 0.55,
      left: 0.47,
      right: 0.47
    },
    headerTemplate,
    footerTemplate
  };
}

export interface OffscreenPrintWebContents {
  on(
    event: "will-navigate" | "will-redirect",
    listener: (event: { preventDefault(): void }, url: string) => void
  ): unknown;
  on(event: "will-attach-webview", listener: (event: { preventDefault(): void }) => void): unknown;
  once(
    event: "render-process-gone",
    listener: (event: unknown, details: { reason: string }) => void
  ): unknown;
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
  executeJavaScript(code: string): Promise<unknown>;
  printToPDF(options: PrintToPDFOptions): Promise<Uint8Array>;
  isDestroyed(): boolean;
}

export interface OffscreenPrintWindow {
  readonly webContents: OffscreenPrintWebContents;
  loadURL(url: string): Promise<void>;
  isDestroyed(): boolean;
  destroy(): void;
}

export interface AnalyticsHostWindowHandle {
  readonly webContents: {
    readonly session: NonNullable<BrowserWindowConstructorOptions["webPreferences"]>["session"];
    isDestroyed(): boolean;
  };
  isDestroyed(): boolean;
  once(event: "closed", listener: () => void): unknown;
  removeListener(event: "closed", listener: () => void): unknown;
}

export interface AnalyticsPdfExporterDependencies {
  getHostWindow: () => AnalyticsHostWindowHandle | null;
  showSaveDialog: (options: {
    title: string;
    defaultPath: string;
    filters: Array<{ name: string; extensions: string[] }>;
  }) => Promise<{ canceled: boolean; filePath?: string }>;
  getDocumentsPath: () => string;
  createPrintWindow: (options: BrowserWindowConstructorOptions) => OffscreenPrintWindow;
  showItemInFolder: (fullPath: string) => void;
  getBaseUrl: () => string;
  isTrustedHostUrl: (url: string) => boolean;
  preloadPath: string;
  localApiToken: string;
  uiInspection?: UiInspectionOptions;
  pollIntervalMs?: number;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  postReadyDelayMs?: number;
}

interface PrintDatasetState {
  ready: string;
  error: string;
  title: string;
}

function parsePrintDatasetState(value: unknown): PrintDatasetState {
  if (!value || typeof value !== "object") {
    return { ready: "", error: "", title: "" };
  }
  const record = value as Record<string, unknown>;
  return {
    ready: typeof record.ready === "string" ? record.ready : "",
    error: typeof record.error === "string" ? record.error : "",
    title: typeof record.title === "string" ? record.title : ""
  };
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidExportMode(mode: unknown): mode is AnalyticsPdfExportMode {
  return mode === "full_report" || mode === "student_worksheet";
}

function defaultBaseNameForMode(mode: AnalyticsPdfExportMode): string {
  return mode === "student_worksheet"
    ? "衡准物理_课后靶向纠错微练单"
    : "衡准物理_批后学情诊断与讲评报告";
}

function saveDialogTitleForMode(mode: AnalyticsPdfExportMode): string {
  return mode === "student_worksheet"
    ? "导出高中物理课后靶向纠错微练单（A4 PDF）"
    : "导出物理批后学情诊断与试卷讲评报告（A4 PDF）";
}

export interface AnalyticsPdfExporter {
  exportAnalyticsPdf(request: AnalyticsPdfExportRequest): Promise<AnalyticsPdfExportResult>;
  revealExportedPdf(filePath: string): BrowserActionResult;
}

export function createAnalyticsPdfExporter(
  deps: AnalyticsPdfExporterDependencies
): AnalyticsPdfExporter {
  const allowedRevealPaths = new Set<string>();
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
  const totalTimeoutMs = deps.totalTimeoutMs ?? Math.max(timeoutMs + 100, Math.round(timeoutMs * 2.5));
  const postReadyDelayMs = deps.postReadyDelayMs ?? DEFAULT_POST_READY_SETTLE_MS;

  function rememberExportedPath(filePath: string): void {
    const normalized = path.resolve(filePath);
    if (allowedRevealPaths.has(normalized)) {
      allowedRevealPaths.delete(normalized);
    }
    allowedRevealPaths.add(normalized);
    while (allowedRevealPaths.size > MAX_REVEAL_WHITELIST_ENTRIES) {
      const oldest = allowedRevealPaths.values().next().value;
      if (oldest === undefined) break;
      allowedRevealPaths.delete(oldest);
    }
  }

  async function exportAnalyticsPdf(
    request: AnalyticsPdfExportRequest
  ): Promise<AnalyticsPdfExportResult> {
    if (!request || typeof request !== "object") {
      throw new Error("PDF 导出请求参数无效");
    }
    const templateId = typeof request.templateId === "string" ? request.templateId.trim() : "";
    if (!SAFE_TEMPLATE_ID_PATTERN.test(templateId) || templateId.includes("..")) {
      throw new Error("评分模板标识无效，无法导出学情 PDF");
    }
    if (!isValidExportMode(request.mode)) {
      throw new Error("学情 PDF 导出模式无效");
    }

    const hostWindow = deps.getHostWindow();
    if (!hostWindow || hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) {
      throw new Error("工作台主窗口尚未就绪，无法执行 PDF 导出");
    }

    const defaultBase = defaultBaseNameForMode(request.mode);
    let resolvedPath: string;

    if (deps.uiInspection && request.inspectionOutputName !== undefined) {
      resolvedPath = resolveInspectionPdfOutputPath(
        deps.uiInspection.directory,
        request.inspectionOutputName
      );
      await mkdir(path.dirname(resolvedPath), { recursive: true });
    } else {
      const suggestedName = sanitizePdfFileName(request.suggestedFileName, defaultBase);
      const dialogResult = await deps.showSaveDialog({
        title: saveDialogTitleForMode(request.mode),
        defaultPath: path.join(deps.getDocumentsPath(), suggestedName),
        filters: [{ name: "PDF 文档 (*.pdf)", extensions: ["pdf"] }]
      });
      if (dialogResult.canceled || !dialogResult.filePath) {
        return { ok: true, canceled: true };
      }
      const currentHostWindow = deps.getHostWindow();
      if (
        !currentHostWindow
        || hostWindow.isDestroyed()
        || hostWindow.webContents.isDestroyed()
        || currentHostWindow.isDestroyed()
        || currentHostWindow.webContents.isDestroyed()
      ) {
        throw new Error("工作台主窗口已关闭，PDF 导出已中止");
      }
      const chosenPath = path.resolve(dialogResult.filePath);
      resolvedPath = path.extname(chosenPath).toLowerCase() === ".pdf"
        ? chosenPath
        : `${chosenPath}.pdf`;
      await mkdir(path.dirname(resolvedPath), { recursive: true });
    }

    const printWin = deps.createPrintWindow({
      show: false,
      paintWhenInitiallyHidden: true,
      width: 794,
      height: 1123,
      backgroundColor: "#ffffff",
      webPreferences: {
        session: hostWindow.webContents.session,
        preload: deps.preloadPath,
        additionalArguments: [
          `--hengzhun-api-token=${deps.localApiToken}`,
          ...(deps.uiInspection ? ["--hengzhun-ui-inspection"] : [])
        ],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    });

    let failureError: Error | null = null;
    let rejectFailure: ((error: Error) => void) | null = null;
    const failurePromise = new Promise<never>((_resolve, reject) => {
      rejectFailure = reject;
    });
    // Prevent unhandled rejection if failure triggers outside an active race.
    failurePromise.catch(() => undefined);

    const triggerFailure = (message: string) => {
      if (failureError) return;
      failureError = new Error(message);
      rejectFailure?.(failureError);
    };

    const raceWithFailure = async <T>(operation: Promise<T>): Promise<T> => {
      if (failureError) throw failureError;
      return Promise.race([operation, failurePromise]);
    };

    const totalTimer = setTimeout(() => {
      triggerFailure("学情 PDF 导出总耗时超时，请重试");
      if (!printWin.isDestroyed()) {
        try {
          printWin.destroy();
        } catch {
          // Ignore already-destroyed window.
        }
      }
    }, totalTimeoutMs);

    const onHostClosed = () => {
      triggerFailure("工作台主窗口已关闭，PDF 导出已中止");
      if (!printWin.isDestroyed()) {
        try {
          printWin.destroy();
        } catch {
          // Ignore already-destroyed window.
        }
      }
    };
    hostWindow.once("closed", onHostClosed);

    printWin.webContents.on("will-navigate", (event, url) => {
      if (!deps.isTrustedHostUrl(url)) event.preventDefault();
    });
    printWin.webContents.on("will-redirect", (event, url) => {
      if (!deps.isTrustedHostUrl(url)) event.preventDefault();
    });
    printWin.webContents.on("will-attach-webview", (event) => event.preventDefault());
    printWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    printWin.webContents.once("render-process-gone", (_event, details) => {
      triggerFailure(`离屏打印渲染进程异常退出（${details.reason}）`);
    });

    try {
      const baseUrl = deps.getBaseUrl().replace(/\/+$/, "");
      const briefingQuery = typeof request.briefingVersion === "string" && request.briefingVersion.length <= 50
        ? `&briefingVersion=${encodeURIComponent(request.briefingVersion)}` : "";
      const printUrl = `${baseUrl}/analytics-print/${encodeURIComponent(templateId)}/${request.mode}?electron=1&pdf=1${briefingQuery}`;
      await raceWithFailure(printWin.loadURL(printUrl));

      const startedAt = Date.now();
      let readyState: PrintDatasetState | undefined;
      while (true) {
        if (failureError) {
          throw failureError;
        }
        if (printWin.isDestroyed() || printWin.webContents.isDestroyed()) {
          throw new Error("离屏打印窗口意外关闭，PDF 导出已中止");
        }
        const state = parsePrintDatasetState(
          await raceWithFailure(printWin.webContents.executeJavaScript(READ_PRINT_DATASET_EXPRESSION))
        );
        const errorMessage = state.error.trim();
        if (errorMessage) {
          throw new Error(errorMessage);
        }
        if (state.ready === "true") {
          readyState = state;
          break;
        }
        if (Date.now() - startedAt >= timeoutMs) {
          throw new Error("学情报告排版渲染超时，请重试");
        }
        await raceWithFailure(delay(pollIntervalMs));
      }

      await raceWithFailure(delay(postReadyDelayMs));
      if (failureError) {
        throw failureError;
      }
      if (printWin.isDestroyed() || printWin.webContents.isDestroyed()) {
        throw new Error("离屏打印窗口意外关闭，PDF 导出已中止");
      }

      const printTitle = readyState.title.trim() || defaultBase;
      const pdfBytes = await raceWithFailure(printWin.webContents.printToPDF(
        buildA4PrintToPdfOptions({
          title: printTitle,
          mode: request.mode
        })
      ));
      const pdfBuffer = Buffer.isBuffer(pdfBytes) ? pdfBytes : Buffer.from(pdfBytes);
      if (pdfBuffer.byteLength === 0) {
        throw new Error("生成的 PDF 文档内容为空，请重试");
      }

      await writeFile(resolvedPath, pdfBuffer);
      rememberExportedPath(resolvedPath);

      return {
        ok: true,
        canceled: false,
        filePath: resolvedPath,
        bytes: pdfBuffer.byteLength,
        message: "A4 PDF 导出完成"
      };
    } finally {
      clearTimeout(totalTimer);
      try {
        if (!printWin.isDestroyed()) {
          printWin.destroy();
        }
      } catch {
        // Ignore already-destroyed offscreen print window.
      }
      try {
        if (!hostWindow.isDestroyed()) {
          hostWindow.removeListener("closed", onHostClosed);
        }
      } catch {
        // Host window may already be torn down.
      }
    }
  }

  function revealExportedPdf(filePath: string): BrowserActionResult {
    if (typeof filePath !== "string" || !filePath.trim()) {
      return { ok: false, message: "导出文件路径无效" };
    }
    const resolved = path.resolve(filePath);
    if (!allowedRevealPaths.has(resolved)) {
      return { ok: false, message: "仅允许打开本次会话刚导出的 PDF 所在文件夹" };
    }
    if (!existsSync(resolved)) {
      return { ok: false, message: "导出的 PDF 文件不存在或已被移动" };
    }
    deps.showItemInFolder(resolved);
    return { ok: true, path: resolved, message: "已在文件夹中定位导出的 PDF 文件" };
  }

  return {
    exportAnalyticsPdf,
    revealExportedPdf
  };
}
