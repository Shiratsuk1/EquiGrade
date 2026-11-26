import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindowConstructorOptions, PrintToPDFOptions } from "electron";
import {
  buildA4PrintHeaderFooter,
  buildA4PrintToPdfOptions,
  createAnalyticsPdfExporter,
  resolveInspectionPdfOutputPath,
  sanitizePdfFileName,
  type AnalyticsHostWindowHandle,
  type OffscreenPrintWindow
} from "./analyticsPdfExport.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hengzhun-pdf-export-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface FakePrintWindowHarness {
  window: OffscreenPrintWindow;
  loadedUrls: string[];
  printOptionsHistory: PrintToPDFOptions[];
  destroyedCount: () => number;
  triggerWillNavigate: (url: string) => boolean;
  triggerWillRedirect: (url: string) => boolean;
  triggerAttachWebview: () => boolean;
  triggerRenderProcessGone: (reason: string) => void;
  windowOpenAction: () => string | undefined;
}

function createFakeHostWindow(): AnalyticsHostWindowHandle {
  const closeListeners = new Set<() => void>();
  return {
    webContents: {
      session: undefined,
      isDestroyed: () => false
    },
    isDestroyed: () => false,
    once: (_event, listener) => {
      closeListeners.add(listener);
      return undefined;
    },
    removeListener: (_event, listener) => {
      closeListeners.delete(listener);
      return undefined;
    }
  };
}

function createFakePrintWindow(params: {
  states: Array<{ ready?: string; error?: string; title?: string }>;
  pdfBytes?: Buffer;
  loadUrlImpl?: (url: string) => Promise<void>;
  printToPdfImpl?: (options: PrintToPDFOptions) => Promise<Uint8Array>;
}): FakePrintWindowHarness {
  let destroyed = false;
  let destroyCalls = 0;
  let pollIndex = 0;
  const loadedUrls: string[] = [];
  const printOptionsHistory: PrintToPDFOptions[] = [];
  let navigateListener: ((event: { preventDefault(): void }, url: string) => void) | undefined;
  let redirectListener: ((event: { preventDefault(): void }, url: string) => void) | undefined;
  let webviewListener: ((event: { preventDefault(): void }) => void) | undefined;
  let renderGoneListener: ((event: unknown, details: { reason: string }) => void) | undefined;
  let openHandler: (() => { action: "deny" }) | undefined;

  const window: OffscreenPrintWindow = {
    webContents: {
      on(
        event: "will-navigate" | "will-redirect" | "will-attach-webview",
        listener: ((event: { preventDefault(): void }, url: string) => void) | ((event: { preventDefault(): void }) => void)
      ) {
        if (event === "will-navigate") {
          navigateListener = listener as (event: { preventDefault(): void }, url: string) => void;
        } else if (event === "will-redirect") {
          redirectListener = listener as (event: { preventDefault(): void }, url: string) => void;
        } else if (event === "will-attach-webview") {
          webviewListener = listener as (event: { preventDefault(): void }) => void;
        }
        return undefined;
      },
      once(event: "render-process-gone", listener: (event: unknown, details: { reason: string }) => void) {
        if (event === "render-process-gone") {
          renderGoneListener = listener;
        }
        return undefined;
      },
      setWindowOpenHandler(handler) {
        openHandler = handler;
      },
      async executeJavaScript() {
        const current = params.states[Math.min(pollIndex, params.states.length - 1)] ?? {};
        pollIndex += 1;
        return {
          ready: current.ready ?? "",
          error: current.error ?? "",
          title: current.title ?? ""
        };
      },
      async printToPDF(options) {
        printOptionsHistory.push(options);
        if (params.printToPdfImpl) return params.printToPdfImpl(options);
        return params.pdfBytes ?? Buffer.from("%PDF-1.7\nfake-a4-pdf-content\n%%EOF", "utf8");
      },
      isDestroyed: () => destroyed
    },
    async loadURL(url: string) {
      loadedUrls.push(url);
      if (params.loadUrlImpl) await params.loadUrlImpl(url);
    },
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
      destroyCalls += 1;
    }
  };

  return {
    window,
    loadedUrls,
    printOptionsHistory,
    destroyedCount: () => destroyCalls,
    triggerWillNavigate(url: string) {
      let prevented = false;
      navigateListener?.({ preventDefault: () => { prevented = true; } }, url);
      return prevented;
    },
    triggerWillRedirect(url: string) {
      let prevented = false;
      redirectListener?.({ preventDefault: () => { prevented = true; } }, url);
      return prevented;
    },
    triggerAttachWebview() {
      let prevented = false;
      webviewListener?.({ preventDefault: () => { prevented = true; } });
      return prevented;
    },
    triggerRenderProcessGone(reason: string) {
      renderGoneListener?.({}, { reason });
    },
    windowOpenAction: () => openHandler?.().action
  };
}

describe("analyticsPdfExport pure helpers", () => {
  it("sanitizes illegal Windows filename characters, trims dots/spaces, caps length <= 96, and enforces .pdf", () => {
    expect(sanitizePdfFileName('  高三<物理>:"电磁感应"/\\|?*\x00\x1f讲评报告..  ', "默认报告"))
      .toBe("高三物理电磁感应讲评报告.pdf");
    expect(sanitizePdfFileName("2026届一模讲评.PDF", "默认报告"))
      .toBe("2026届一模讲评.pdf");
    expect(sanitizePdfFileName("专题13.动量守恒...", "默认报告"))
      .toBe("专题13.动量守恒.pdf");

    const overlong = `${"物".repeat(120)}.pdf`;
    const sanitizedLong = sanitizePdfFileName(overlong, "默认报告");
    expect(sanitizedLong.endsWith(".pdf")).toBe(true);
    const basePart = sanitizedLong.slice(0, -4);
    expect(basePart.length).toBe(96);
    expect(basePart).toBe("物".repeat(96));

    expect(sanitizePdfFileName(undefined, "学情讲评默认名")).toBe("学情讲评默认名.pdf");
    expect(sanitizePdfFileName("   ...   ", "学情讲评默认名.pdf")).toBe("学情讲评默认名.pdf");
    expect(sanitizePdfFileName("CON", "安全回退文件名")).toBe("安全回退文件名.pdf");
    expect(sanitizePdfFileName("NUL.pdf", "安全回退文件名")).toBe("安全回退文件名.pdf");
  });

  it("validates inspection PDF output path strictly inside <inspectionDir>/exports", () => {
    const inspectionDir = createTempDir();
    const resolved = resolveInspectionPdfOutputPath(inspectionDir, "q13-full_report.v1.pdf");
    expect(resolved).toBe(path.resolve(inspectionDir, "exports", "q13-full_report.v1.pdf"));

    for (const invalidName of [
      "",
      "../escape.pdf",
      "..\\escape.pdf",
      "nested/report.pdf",
      "nested\\report.pdf",
      ".leading-dot.pdf",
      "double..dot.pdf",
      "not-a-pdf.txt",
      "CON.pdf",
      `${"a".repeat(125)}.pdf`
    ]) {
      expect(() => resolveInspectionPdfOutputPath(inspectionDir, invalidName)).toThrow();
    }
  });

  it("escapes HTML entities in print header/footer and configures A4 PrintToPDFOptions", () => {
    const maliciousTitle = '第13题 <img src=x onerror="alert(1)"> & \'电磁感应\'';
    const fullHeaderFooter = buildA4PrintHeaderFooter({
      title: maliciousTitle,
      mode: "full_report"
    });

    expect(fullHeaderFooter.headerTemplate).toContain("衡准 · 物理批后学情诊断与试卷讲评报告");
    expect(fullHeaderFooter.headerTemplate).toContain(
      "第13题 &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;电磁感应&#39;"
    );
    expect(fullHeaderFooter.headerTemplate).not.toContain("<img");
    expect(fullHeaderFooter.headerTemplate).toContain(
      'font-size: 8.5px; font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #64748b; width: 100%; padding: 0 12mm; display: flex; justify-content: space-between; align-items: center;'
    );
    expect(fullHeaderFooter.footerTemplate).toContain("匿名群体学情诊断 · 聚焦共性问题处理薄弱环节");
    expect(fullHeaderFooter.footerTemplate).toContain(
      '第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页'
    );

    const worksheetOptions = buildA4PrintToPdfOptions({
      title: "微练单测试",
      mode: "student_worksheet"
    });
    expect(worksheetOptions.pageSize).toBe("A4");
    expect(worksheetOptions.landscape).toBe(false);
    expect(worksheetOptions.printBackground).toBe(true);
    expect(worksheetOptions.preferCSSPageSize).toBe(false);
    expect(worksheetOptions.displayHeaderFooter).toBe(true);
    expect(worksheetOptions.margins).toEqual({
      top: 0.52,
      bottom: 0.55,
      left: 0.47,
      right: 0.47
    });
    expect(worksheetOptions.headerTemplate).toContain("衡准 · 高中物理课后靶向纠错微练单");
    expect(worksheetOptions.footerTemplate).toContain("请规范书写物理方程、正负号与有效数字单位");
  });
});

describe("createAnalyticsPdfExporter workflow & security boundaries", () => {
  it("returns canceled immediately without creating an offscreen window when save dialog is dismissed", async () => {
    const docsDir = createTempDir();
    let windowCreated = false;
    let dialogDefaultPath = "";

    const exporter = createAnalyticsPdfExporter({
      getHostWindow: () => createFakeHostWindow(),
      showSaveDialog: async (options) => {
        dialogDefaultPath = options.defaultPath;
        return { canceled: true };
      },
      getDocumentsPath: () => docsDir,
      createPrintWindow: () => {
        windowCreated = true;
        throw new Error("should not create window");
      },
      showItemInFolder: () => undefined,
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: (url) => url.startsWith("http://127.0.0.1:5173"),
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "secret-token",
      pollIntervalMs: 5,
      timeoutMs: 100,
      postReadyDelayMs: 0
    });

    const result = await exporter.exportAnalyticsPdf({
      templateId: "tpl_physics_13",
      mode: "full_report",
      suggestedFileName: "高三物理:讲评?",
      inspectionOutputName: "ignored-outside-inspection.pdf"
    });

    expect(result).toEqual({ ok: true, canceled: true });
    expect(windowCreated).toBe(false);
    expect(dialogDefaultPath).toBe(path.join(docsDir, "高三物理讲评.pdf"));
  });

  it("exports directly to exports directory in UI inspection mode, locks navigation, and restricts revealExportedPdf to session whitelist", async () => {
    const inspectionDir = createTempDir();
    const docsDir = createTempDir();
    let saveDialogCalled = false;
    let capturedWindowOptions: BrowserWindowConstructorOptions | undefined;
    const revealedPaths: string[] = [];

    const harness = createFakePrintWindow({
      states: [
        { ready: "" },
        { ready: "true", title: "2026届高三物理 · 第13题 <安全转义>" }
      ],
      pdfBytes: Buffer.from("%PDF-1.7\ninspection-export-bytes\n%%EOF", "utf8")
    });

    const exporter = createAnalyticsPdfExporter({
      getHostWindow: () => createFakeHostWindow(),
      showSaveDialog: async () => {
        saveDialogCalled = true;
        return { canceled: false, filePath: path.join(docsDir, "unexpected.pdf") };
      },
      getDocumentsPath: () => docsDir,
      createPrintWindow: (options) => {
        capturedWindowOptions = options;
        return harness.window;
      },
      showItemInFolder: (fullPath) => {
        revealedPaths.push(fullPath);
      },
      getBaseUrl: () => "http://127.0.0.1:5173/",
      isTrustedHostUrl: (url) => url.startsWith("http://127.0.0.1:5173"),
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token-xyz",
      uiInspection: { directory: inspectionDir, token: "inspection-token-12345678901234567890" },
      pollIntervalMs: 5,
      timeoutMs: 500,
      postReadyDelayMs: 5
    });

    const result = await exporter.exportAnalyticsPdf({
      templateId: "fa8f-template_01",
      mode: "student_worksheet",
      inspectionOutputName: "worksheet-check.pdf"
    });

    const expectedFile = path.resolve(inspectionDir, "exports", "worksheet-check.pdf");
    expect(saveDialogCalled).toBe(false);
    expect(result.ok).toBe(true);
    expect(result.canceled).toBe(false);
    expect(result.filePath).toBe(expectedFile);
    expect(readFileSync(expectedFile, "utf8")).toContain("%PDF-1.7");
    expect(harness.loadedUrls).toEqual([
      "http://127.0.0.1:5173/analytics-print/fa8f-template_01/student_worksheet?electron=1&pdf=1"
    ]);
    expect(capturedWindowOptions?.show).toBe(false);
    expect(capturedWindowOptions?.paintWhenInitiallyHidden).toBe(true);
    expect(capturedWindowOptions?.width).toBe(794);
    expect(capturedWindowOptions?.height).toBe(1123);
    expect(capturedWindowOptions?.webPreferences?.additionalArguments).toContain("--hengzhun-ui-inspection");
    expect(harness.triggerWillNavigate("https://evil.example.com")).toBe(true);
    expect(harness.triggerWillNavigate("http://127.0.0.1:5173/analytics-print/fa8f-template_01/student_worksheet")).toBe(false);
    expect(harness.triggerWillRedirect("https://evil.example.com")).toBe(true);
    expect(harness.triggerAttachWebview()).toBe(true);
    expect(harness.windowOpenAction()).toBe("deny");
    expect(harness.printOptionsHistory[0]?.headerTemplate).toContain("&lt;安全转义&gt;");
    expect(harness.destroyedCount()).toBe(1);

    // Arbitrary existing host file outside whitelist MUST be rejected
    const arbitraryFile = path.join(docsDir, "other-secret.pdf");
    writeFileSync(arbitraryFile, "secret", "utf8");
    expect(exporter.revealExportedPdf(arbitraryFile).ok).toBe(false);
    expect(revealedPaths).toEqual([]);

    // Whitelisted exported file succeeds
    expect(exporter.revealExportedPdf(expectedFile)).toEqual({
      ok: true,
      path: expectedFile,
      message: "已在文件夹中定位导出的 PDF 文件"
    });
    expect(revealedPaths).toEqual([expectedFile]);

    // Deleted whitelisted file is rejected safely
    unlinkSync(expectedFile);
    expect(exporter.revealExportedPdf(expectedFile).ok).toBe(false);
  });

  it("destroys offscreen window in finally when renderer reports pdfError or times out", async () => {
    const docsDir = createTempDir();

    const errorHarness = createFakePrintWindow({
      states: [{ error: "当前题库暂无已批改记录，无法生成讲评 PDF" }]
    });
    const errorExporter = createAnalyticsPdfExporter({
      getHostWindow: () => createFakeHostWindow(),
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(docsDir, "err.pdf") }),
      getDocumentsPath: () => docsDir,
      createPrintWindow: () => errorHarness.window,
      showItemInFolder: () => undefined,
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: () => true,
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token",
      pollIntervalMs: 5,
      timeoutMs: 100,
      postReadyDelayMs: 0
    });

    await expect(
      errorExporter.exportAnalyticsPdf({ templateId: "tpl_1", mode: "full_report" })
    ).rejects.toThrow("当前题库暂无已批改记录，无法生成讲评 PDF");
    expect(errorHarness.destroyedCount()).toBe(1);

    const timeoutHarness = createFakePrintWindow({
      states: [{ ready: "" }]
    });
    const timeoutExporter = createAnalyticsPdfExporter({
      getHostWindow: () => createFakeHostWindow(),
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(docsDir, "timeout.pdf") }),
      getDocumentsPath: () => docsDir,
      createPrintWindow: () => timeoutHarness.window,
      showItemInFolder: () => undefined,
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: () => true,
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token",
      pollIntervalMs: 10,
      timeoutMs: 35,
      postReadyDelayMs: 0
    });

    await expect(
      timeoutExporter.exportAnalyticsPdf({ templateId: "tpl_1", mode: "full_report" })
    ).rejects.toThrow("学情报告排版渲染超时，请重试");
    expect(timeoutHarness.destroyedCount()).toBe(1);
  });

  it("rejects malformed templateId and caps reveal whitelist at the most recent 100 exported paths", async () => {
    const inspectionDir = createTempDir();
    const revealed: string[] = [];

    const exporter = createAnalyticsPdfExporter({
      getHostWindow: () => createFakeHostWindow(),
      showSaveDialog: async () => ({ canceled: true }),
      getDocumentsPath: () => inspectionDir,
      createPrintWindow: () =>
        createFakePrintWindow({
          states: [{ ready: "true", title: "批量导出测试" }]
        }).window,
      showItemInFolder: (p) => {
        revealed.push(p);
      },
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: () => true,
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token",
      uiInspection: { directory: inspectionDir, token: "inspection-token-12345678901234567890" },
      pollIntervalMs: 1,
      timeoutMs: 100,
      postReadyDelayMs: 0
    });

    await expect(
      exporter.exportAnalyticsPdf({ templateId: "../bad/id", mode: "full_report", inspectionOutputName: "bad.pdf" })
    ).rejects.toThrow("评分模板标识无效");

    for (let i = 1; i <= 102; i += 1) {
      await exporter.exportAnalyticsPdf({
        templateId: "tpl_valid_1",
        mode: "full_report",
        inspectionOutputName: `doc-${i}.pdf`
      });
    }

    const firstPath = path.resolve(inspectionDir, "exports", "doc-1.pdf");
    const secondPath = path.resolve(inspectionDir, "exports", "doc-2.pdf");
    const thirdPath = path.resolve(inspectionDir, "exports", "doc-3.pdf");
    const latestPath = path.resolve(inspectionDir, "exports", "doc-102.pdf");

    expect(exporter.revealExportedPdf(firstPath).ok).toBe(false);
    expect(exporter.revealExportedPdf(secondPath).ok).toBe(false);
    expect(exporter.revealExportedPdf(thirdPath).ok).toBe(true);
    expect(exporter.revealExportedPdf(latestPath).ok).toBe(true);
    expect(revealed).toEqual([thirdPath, latestPath]);
  });

  it("aborts cleanly without creating a print window if hostWindow closes during showSaveDialog", async () => {
    const docsDir = createTempDir();
    let hostDestroyed = false;
    let printWindowCreated = false;
    const hostWindow: AnalyticsHostWindowHandle = {
      webContents: { session: undefined, isDestroyed: () => hostDestroyed },
      isDestroyed: () => hostDestroyed,
      once: () => undefined,
      removeListener: () => undefined
    };

    const exporter = createAnalyticsPdfExporter({
      getHostWindow: () => hostWindow,
      showSaveDialog: async () => {
        hostDestroyed = true;
        return { canceled: false, filePath: path.join(docsDir, "closed.pdf") };
      },
      getDocumentsPath: () => docsDir,
      createPrintWindow: () => {
        printWindowCreated = true;
        throw new Error("should not create");
      },
      showItemInFolder: () => undefined,
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: () => true,
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token"
    });

    await expect(
      exporter.exportAnalyticsPdf({ templateId: "tpl_1", mode: "full_report" })
    ).rejects.toThrow("工作台主窗口已关闭");
    expect(printWindowCreated).toBe(false);
  });

  it("immediately rejects when render-process-gone fires during hanging loadURL and destroys printWin even if removeListener throws", async () => {
    const docsDir = createTempDir();
    const harness = createFakePrintWindow({
      states: [{ ready: "true" }],
      loadUrlImpl: () => new Promise<void>(() => {
        setTimeout(() => harness.triggerRenderProcessGone("crashed"), 15);
      })
    });
    const hostWindow: AnalyticsHostWindowHandle = {
      webContents: { session: undefined, isDestroyed: () => false },
      isDestroyed: () => false,
      once: () => undefined,
      removeListener: () => { throw new Error("host already disposed"); }
    };

    const exporter = createAnalyticsPdfExporter({
      getHostWindow: () => hostWindow,
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(docsDir, "crash.pdf") }),
      getDocumentsPath: () => docsDir,
      createPrintWindow: () => harness.window,
      showItemInFolder: () => undefined,
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: () => true,
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token",
      timeoutMs: 200,
      totalTimeoutMs: 500,
      postReadyDelayMs: 0
    });

    await expect(
      exporter.exportAnalyticsPdf({ templateId: "tpl_1", mode: "full_report" })
    ).rejects.toThrow("离屏打印渲染进程异常退出（crashed）");
    expect(harness.destroyedCount()).toBe(1);
  });

  it("enforces total export timeout when printToPDF hangs", async () => {
    const docsDir = createTempDir();
    const harness = createFakePrintWindow({
      states: [{ ready: "true", title: "超时测试" }],
      printToPdfImpl: () => new Promise<Uint8Array>(() => undefined)
    });

    const exporter = createAnalyticsPdfExporter({
      getHostWindow: () => createFakeHostWindow(),
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(docsDir, "hang.pdf") }),
      getDocumentsPath: () => docsDir,
      createPrintWindow: () => harness.window,
      showItemInFolder: () => undefined,
      getBaseUrl: () => "http://127.0.0.1:5173",
      isTrustedHostUrl: () => true,
      preloadPath: "C:\\app\\preload.cjs",
      localApiToken: "token",
      pollIntervalMs: 5,
      timeoutMs: 200,
      totalTimeoutMs: 60,
      postReadyDelayMs: 0
    });

    await expect(
      exporter.exportAnalyticsPdf({ templateId: "tpl_1", mode: "full_report" })
    ).rejects.toThrow("学情 PDF 导出总耗时超时");
    expect(harness.destroyedCount()).toBe(1);
  });
});
