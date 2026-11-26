import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { BrowserWindow, WebContentsView } from "electron";
import { createUiInspectionServer, inspectionViewportMetrics, readUiInspectionOptions, startUiInspection, type UiInspectionCommand } from "./uiInspection.js";

const token = "ui-inspection-test-token-12345678901234567890";
const servers: Server[] = [];
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve()); server.closeAllConnections();
  })));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture(execute: (command: UiInspectionCommand) => Promise<unknown> = async command => command) {
  const server = await createUiInspectionServer({ directory: path.resolve("tmp/test-ui-inspection"), token }, execute);
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server unavailable");
  return (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${token}` }) => fetch(`http://127.0.0.1:${address.port}/command`, { method: "POST", headers, body: JSON.stringify(body) });
}

describe("background UI inspection", () => {
  it("keeps fractional native DPI for the embedded renderer instead of forcing 100%", () => {
    expect(inspectionViewportMetrics(894, 658, 1.25)).toEqual({ width: 894, height: 658, deviceScaleFactor: 1.25, mobile: false });
    expect(inspectionViewportMetrics(894, 658, 1.5).deviceScaleFactor).toBe(1.5);
    expect(() => inspectionViewportMetrics(894, 658, NaN)).toThrow("DPI");
    expect(() => inspectionViewportMetrics(894, 658, 0)).toThrow("DPI");
  });
  it("is absent in normal runs and packaged applications, even with the flag present", () => {
    expect(readUiInspectionOptions({}, false)).toBeUndefined();
    expect(readUiInspectionOptions({ HENGZHUN_UI_INSPECTION: "1" }, true)).toBeUndefined();
    expect(() => readUiInspectionOptions({ HENGZHUN_UI_INSPECTION: "1" }, false)).toThrow("独立目录");
    expect(() => readUiInspectionOptions({ HENGZHUN_UI_INSPECTION: "1", HENGZHUN_UI_INSPECTION_DIR: "relative", HENGZHUN_UI_INSPECTION_TOKEN: token }, false)).toThrow();
  });
  it("accepts an explicitly isolated development session", () => {
    const directory = path.resolve("tmp/ui-inspection/test");
    expect(readUiInspectionOptions({ HENGZHUN_UI_INSPECTION: "1", HENGZHUN_UI_INSPECTION_DIR: directory, HENGZHUN_UI_INSPECTION_TOKEN: token }, false)).toEqual({ directory, token });
  });
  it("rejects missing/wrong tokens and browser-origin requests before executing any command", async () => {
    let calls = 0;
    const send = await fixture(async () => { calls++; return true; });
    const rejectedHeaders: Array<Record<string, string>> = [{}, { Authorization: "Bearer wrong" }, { Authorization: `Bearer ${token}`, Origin: "http://localhost" }];
    for (const headers of rejectedHeaders) {
      expect((await send({ action: "status" }, headers)).status).toBe(401);
    }
    expect(calls).toBe(0);
    expect((await send({ action: "status" })).status).toBe(200);
    expect(calls).toBe(1);
  });
  it("validates navigation, screenshot paths, targets and window bounds", async () => {
    const send = await fixture();
    for (const command of [
      { action: "navigate", path: "https://example.com" },
      { action: "navigate", path: "//example.com" },
      { action: "navigate", path: "/\\example.com" },
      { action: "screenshot", name: "../outside" },
      { action: "evaluate", expression: "1", target: "main-process" },
      { action: "resize", width: 500, height: 720 },
      { action: "status", unexpected: true }
    ]) expect((await send(command)).status).toBe(400);
    expect(await (await send({ action: "navigate", path: "/history" })).json()).toEqual({ ok: true, result: { action: "navigate", path: "/history" } });
  });
  it("reports failures and continues serving later commands", async () => {
    const send = await fixture(async command => {
      if (command.action === "evaluate") throw new Error("renderer unavailable");
      return { visible: false, focused: false };
    });
    const failed = await send({ action: "evaluate", expression: "document.body.innerText" });
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "renderer unavailable" });
    expect(await (await send({ action: "status" })).json()).toEqual({ ok: true, result: { visible: false, focused: false } });
  });
  it("serializes concurrent mutations so a capture does not race a resize", async () => {
    const events: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const firstStarted = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const send = await fixture(async command => {
      events.push(command.action);
      if (command.action === "resize") { started(); await gate; events.push("resized"); }
      return true;
    });
    const resizing = send({ action: "resize", width: 1180, height: 720 });
    await firstStarted;
    const capture = send({ action: "screenshot", name: "after-resize" });
    release();
    await Promise.all([resizing, capture]);
    expect(events).toEqual(["resize", "resized", "screenshot"]);
  });
  it("allows closing the instance while a renderer command is still pending", async () => {
    let release!: () => void;
    let started!: () => void;
    const firstStarted = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const send = await fixture(async command => {
      if (command.action === "evaluate") { started(); await gate; }
      return command.action;
    });
    const pending = send({ action: "evaluate", expression: "longRunningPromise" });
    await firstStarted;
    try {
      expect(await (await send({ action: "close" })).json()).toEqual({ ok: true, result: "close" });
    } finally {
      release(); await pending;
    }
  });

  it("captures the host after embedded browser removal and detaches its debugger on close", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-ui-inspect-test-"));
    tempDirs.push(dir);
    let hostDestroyed = false;
    let attached = false;
    let viewAvailable = true;
    const detach = vi.fn(() => { attached = false; });
    const attach = vi.fn(() => { attached = true; });
    const sendCommand = vi.fn().mockResolvedValue(undefined);
    let closedListener: (() => void) | undefined;

    const fakeView = {
      getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
      webContents: {
        isDestroyed: () => false,
        isOffscreen: () => true,
        getURL: () => "http://127.0.0.1:5173/zhixue-mock",
        debugger: {
          isAttached: () => attached,
          attach,
          detach,
          sendCommand
        }
      }
    } as unknown as WebContentsView;

    const fakeWindow = {
      isDestroyed: () => hostDestroyed,
      isVisible: () => false,
      isFocused: () => false,
      getContentSize: () => [1280, 800],
      contentView: { children: [fakeView] },
      once: (event: string, listener: () => void) => {
        if (event === "closed") closedListener = listener;
      },
      webContents: {
        isDestroyed: () => hostDestroyed,
        getURL: () => "http://127.0.0.1:5173/?electron=1",
        capturePage: async () => ({ toPNG: () => Buffer.from("host screenshot") }),
        executeJavaScript: vi.fn(async (expr: string) => (expr === "window.devicePixelRatio" ? 1.25 : { ready: true }))
      }
    } as unknown as BrowserWindow;

    const server = await startUiInspection({ directory: dir, token }, fakeWindow, () => viewAvailable ? fakeView : undefined, vi.fn());
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server address missing");
    const post = (body: unknown) => fetch(`http://127.0.0.1:${address.port}/command`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });

    expect((await post({ action: "status" })).status).toBe(200);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith("Emulation.setDeviceMetricsOverride", expect.objectContaining({ deviceScaleFactor: 1.25 }));

    viewAvailable = false;
    expect(await (await post({ action: "status" })).json()).toMatchObject({ ok: true, result: { target: null } });
    const capture = await (await post({ action: "screenshot", name: "commercial", target: "composite" })).json();
    expect(capture).toMatchObject({ ok: true, result: { hostPath: path.join(dir, "screenshots", "commercial.host.png") } });
    expect(capture.result).not.toHaveProperty("targetPath");
    expect((await post({ action: "screenshot", name: "commercial", target: "target" })).status).toBe(500);

    hostDestroyed = true;
    const afterDestroyed = await post({ action: "status" });
    expect(afterDestroyed.status).toBe(500);
    expect(await afterDestroyed.json()).toEqual({ error: "后台界面检查主窗口已关闭" });

    closedListener?.();
    expect(detach).toHaveBeenCalledTimes(1);
  });
});
