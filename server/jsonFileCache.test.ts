import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JsonFileCache } from "./jsonFileCache.js";

vi.mock("node:fs/promises", async (original) => {
  const module = await original<typeof import("node:fs/promises")>();
  return { ...module, readFile: vi.fn(module.readFile) };
});

describe("history JSON snapshot cache", () => {
  let directory: string;
  let file: string;
  beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-")); file = path.join(directory, "history.json"); });
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(directory, { recursive: true, force: true }); });
  const decoder = () => vi.fn((text: string) => JSON.parse(text) as { count: number });

  it("coalesces concurrent loads and does not reread or parse unchanged files", async () => {
    await fs.writeFile(file, '{"count":1}');
    const read = vi.mocked(fs.readFile).mockClear();
    const decode = decoder();
    const cache = new JsonFileCache(file, () => ({ count: 0 }), decode);
    const rows = await Promise.all(Array.from({ length: 12 }, () => cache.read()));
    expect(rows.every(row => row === rows[0])).toBe(true);
    await cache.read(); await cache.revision();
    expect(decode).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("detects same-size edits with restored mtime, replacements, deletion and recreation", async () => {
    await fs.writeFile(file, '{"count":1}');
    const cache = new JsonFileCache(file, () => ({ count: 0 }), decoder());
    const original = await cache.read();
    const metadata = await fs.stat(file);
    await fs.writeFile(file, '{"count":2}');
    await fs.utimes(file, metadata.atime, metadata.mtime);
    expect((await cache.read()).value.count).toBe(2);
    expect((await cache.read()).revision).not.toBe(original.revision);
    await fs.writeFile(file + ".replacement", '{"count":3}');
    await fs.rename(file + ".replacement", file);
    expect((await cache.read()).value.count).toBe(3);
    await fs.rm(file);
    expect((await cache.read()).value.count).toBe(0);
    await fs.writeFile(file, '{"count":4}');
    expect((await cache.read()).value.count).toBe(4);
  });

  it("publishes successful writes without reparsing and keeps failed writes out of the cache", async () => {
    const decode = decoder();
    const cache = new JsonFileCache(file, () => ({ count: 0 }), decode);
    await cache.read();
    const draft = { count: 5 };
    await cache.write(draft);
    draft.count = 100;
    expect((await cache.read()).value.count).toBe(5);
    expect(decode).not.toHaveBeenCalled();
    await expect(cache.write({ count: 1n } as unknown as { count: number })).rejects.toThrow();
    expect((await cache.read()).value.count).toBe(5);
    expect(await fs.readdir(directory)).toEqual(["history.json"]);
  });

  it("reports corrupt/existing unreadable data instead of serving stale evidence, then recovers", async () => {
    await fs.writeFile(file, '{"count":1}');
    const cache = new JsonFileCache(file, () => ({ count: 0 }), decoder());
    await cache.read();
    await fs.writeFile(file, '{broken');
    await expect(cache.read()).rejects.toThrow();
    await fs.writeFile(file, '{"count":2}');
    expect((await cache.read()).value.count).toBe(2);
  });
});
