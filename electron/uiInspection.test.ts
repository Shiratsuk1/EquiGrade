import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import type { Server } from "node:http";
import { createUiInspectionServer, readUiInspectionOptions, type UiInspectionCommand } from "./uiInspection.js";

const token = "ui-inspection-test-token-12345678901234567890";
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve()); server.closeAllConnections();
  })));
});
async function fixture(execute: (command: UiInspectionCommand) => Promise<unknown> = async command => command) {
  const server = await createUiInspectionServer({ directory: path.resolve("tmp/test-ui-inspection"), token }, execute);
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server unavailable");
  return (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${token}` }) => fetch(`http://127.0.0.1:${address.port}/command`, { method: "POST", headers, body: JSON.stringify(body) });
}

describe("background UI inspection", () => {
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
});
