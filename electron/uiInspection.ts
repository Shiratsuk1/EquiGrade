import { createServer, type Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserWindow, WebContents, WebContentsView } from "electron";
import { z } from "zod";

export interface UiInspectionOptions {
  directory: string;
  token: string;
}

export function readUiInspectionOptions(env: NodeJS.ProcessEnv, packaged: boolean): UiInspectionOptions | undefined {
  if (packaged || env.HENGZHUN_UI_INSPECTION !== "1") return undefined;
  const directory = env.HENGZHUN_UI_INSPECTION_DIR;
  const token = env.HENGZHUN_UI_INSPECTION_TOKEN;
  if (!directory || !path.isAbsolute(directory) || !token || token.length < 32) {
    throw new Error("后台界面检查缺少独立目录或访问令牌，请使用 npm run ui:inspect -- start 启动");
  }
  return { directory, token };
}

const targetSchema = z.enum(["host", "target"]);
export const uiInspectionCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("navigate"), path: z.string().regex(/^\/(?!\/)[^?#\\]*$/) }).strict(),
  z.object({ action: z.literal("evaluate"), target: targetSchema.default("host"), expression: z.string().min(1).max(512_000) }).strict(),
  z.object({ action: z.literal("resize"), width: z.number().int().min(1180).max(3840), height: z.number().int().min(720).max(2160) }).strict(),
  z.object({ action: z.literal("screenshot"), name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/), target: z.enum(["host", "target", "composite"]).default("composite") }).strict(),
  z.object({ action: z.literal("close") }).strict()
]);
export type UiInspectionCommand = z.infer<typeof uiInspectionCommandSchema>;

export function inspectionViewportMetrics(width: number, height: number, deviceScaleFactor: number) {
  if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor < 0.5 || deviceScaleFactor > 8) {
    throw new Error("后台检查无法读取有效的本机 DPI");
  }
  return { width, height, deviceScaleFactor, mobile: false };
}


/** Node-only transport: testable without starting Electron or touching the desktop. */
export async function createUiInspectionServer(options: UiInspectionOptions, execute: (command: UiInspectionCommand) => Promise<unknown>): Promise<Server> {
  const expected = Buffer.from(options.token);
  let queue = Promise.resolve<unknown>(undefined);
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const supplied = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
    if (req.headers.origin || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.writeHead(401).end(JSON.stringify({ error: "后台检查访问令牌无效" }));
      return;
    }
    try {
      if (req.method !== "POST" || req.url !== "/command") {
        res.writeHead(404).end(JSON.stringify({ error: "使用 POST /command" }));
        return;
      }
      let length = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 1024 * 1024) {
          res.writeHead(413).end(JSON.stringify({ error: "检查命令超过 1MB" }));
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      let command: UiInspectionCommand;
      try {
        command = uiInspectionCommandSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        res.writeHead(400).end(JSON.stringify({ error: "后台检查命令格式无效，请查看 docs/background-ui-inspection.md" }));
        return;
      }
      // Prevent simultaneous agents from racing screenshot, resize and navigation.
      const result = command.action === "close" ? execute(command) : queue.then(() => execute(command));
      if (command.action !== "close") queue = result.catch(() => undefined);
      res.end(JSON.stringify({ ok: true, result: await result }));
    } catch (error) {
      res.writeHead(500).end(JSON.stringify({ error: error instanceof Error ? error.message : "后台界面检查失败" }));
    }
  });
  server.requestTimeout = 30_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server;
}

export async function startUiInspection(options: UiInspectionOptions, window: BrowserWindow, getView: () => WebContentsView | null, close: () => void) {
  const screenshots = path.join(options.directory, "screenshots");
  await mkdir(screenshots, { recursive: true });
  let deviceScaleFactor = 1;
  let attachedDebuggerView: WebContentsView | null = null;

  function assertHostAlive() {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      throw new Error("后台界面检查主窗口已关闭");
    }
  }

  function getOptionalLiveView(): WebContentsView | null {
    try {
      const view = getView();
      if (!view || view.webContents.isDestroyed()) return null;
      return view;
    } catch {
      return null;
    }
  }

  function getLiveView(): WebContentsView {
    const view = getOptionalLiveView();
    if (!view) {
      throw new Error("后台界面检查目标网页已关闭或当前处于商业独立合规模式");
    }
    return view;
  }

  function detachInspectionDebugger() {
    const candidates = new Set<WebContentsView>();
    if (attachedDebuggerView) candidates.add(attachedDebuggerView);
    try {
      const currentView = getView();
      if (currentView) candidates.add(currentView);
    } catch {
      // Browser session may already be disposed.
    }
    attachedDebuggerView = null;
    for (const view of candidates) {
      try {
        if (!view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
          view.webContents.debugger.detach();
        }
      } catch {
        // Ignore teardown detach errors.
      }
    }
  }

  async function syncTargetViewport() {
    assertHostAlive();
    deviceScaleFactor = await window.webContents.executeJavaScript("window.devicePixelRatio") as number;
    const view = getOptionalLiveView();
    if (!view) return;
    const bounds = view.getBounds();
    if (!view.webContents.isOffscreen() || bounds.width < 2 || bounds.height < 2) return;
    const client = view.webContents.debugger;
    const attachedHere = !client.isAttached();
    if (attachedHere) {
      client.attach("1.3");
      attachedDebuggerView = view;
    }
    try {
      await client.sendCommand("Emulation.setDeviceMetricsOverride", inspectionViewportMetrics(bounds.width, bounds.height, deviceScaleFactor));
    } catch (error) {
      if (attachedHere && !view.webContents.isDestroyed() && client.isAttached()) {
        try { client.detach(); } catch { /* ignore */ }
        if (attachedDebuggerView === view) attachedDebuggerView = null;
      }
      throw error;
    }
  }
  async function capture(contents: WebContents, size?: { width: number; height: number }) {
    if (contents.isDestroyed()) throw new Error("后台界面检查目标页面已关闭，无法截图");
    return (await contents.capturePage(size ? { x: 0, y: 0, ...size } : undefined, { stayHidden: true, stayAwake: true })).toPNG();
  }
  const status = async () => {
    assertHostAlive();
    const view = getOptionalLiveView();
    return {
      pid: process.pid,
      visible: window.isVisible(),
      focused: window.isFocused(),
      url: window.webContents.getURL(),
      contentSize: window.getContentSize(),
      dpi: { scaleFactor: deviceScaleFactor, effectiveDpi: Math.round(deviceScaleFactor * 96) },
      renderer: await window.webContents.executeJavaScript(`({ready:!!document.getElementById('root')?.children.length,path:location.pathname,viewport:[innerWidth,innerHeight],devicePixelRatio,hasElectronHost:!!window.electronHost})`),
      target: view
        ? { url: view.webContents.getURL(), bounds: view.getBounds(), attached: window.contentView.children.includes(view) }
        : { url: "", bounds: { x: 0, y: 0, width: 0, height: 0 }, attached: false }
    };
  };
  const server = await createUiInspectionServer(options, async (command) => {
    if (command.action !== "close") await syncTargetViewport();
    switch (command.action) {
      case "status": return status();
      case "navigate": {
        assertHostAlive();
        // Use the app's router so React cleans up native BrowserSurface ownership.
        // Reloading the renderer directly can leave the previous native view attached.
        const destination = `${command.path}?electron=1`;
        await window.webContents.executeJavaScript(`(()=>{
          const destination=${JSON.stringify(destination)};
          const link=[...document.querySelectorAll('a[href]')].find(e=>e.getAttribute('href')===destination);
          if(link) link.click();
          else {history.pushState({},'',destination);dispatchEvent(new PopStateEvent('popstate'));}
          return true;
        })()`);
        return status();
      }
      case "evaluate": {
        const contents = command.target === "host"
          ? (assertHostAlive(), window.webContents)
          : getLiveView().webContents;
        return contents.executeJavaScript(command.expression);
      }
      case "resize":
        assertHostAlive();
        window.setSize(command.width, command.height);
        return { contentSize: window.getContentSize() };
      case "screenshot": {
        assertHostAlive();
        const hostPath = path.join(screenshots, `${command.name}.host.png`);
        const targetPath = path.join(screenshots, `${command.name}.target.png`);
        const view = command.target === "target" ? getLiveView() : getOptionalLiveView();
        const attached = Boolean(view && window.contentView.children.includes(view));
        if (command.target !== "target") {
          await writeFile(hostPath, await capture(window.webContents));
        }
        if (view && (command.target === "target" || (command.target === "composite" && attached))) {
          const { width, height } = view.getBounds();
          await writeFile(targetPath, await capture(view.webContents, { width, height }));
        }
        return {
          hostPath: command.target === "target" ? undefined : hostPath,
          targetPath: view && (command.target === "target" || (command.target === "composite" && attached)) ? targetPath : undefined,
          bounds: view ? view.getBounds() : { x: 0, y: 0, width: 0, height: 0 },
          contentSize: window.getContentSize(),
          visible: window.isVisible(),
          focused: window.isFocused()
        };
      }
      case "close":
        detachInspectionDebugger();
        setTimeout(close, 100);
        return { closing: true };
    }
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("后台检查端口分配失败");
  await writeFile(path.join(options.directory, "connection.json"), JSON.stringify({
    url: `http://127.0.0.1:${address.port}`, token: options.token, pid: process.pid
  }, null, 2), "utf8");
  window.once("closed", () => {
    detachInspectionDebugger();
    server.close();
  });
  return server;
}
