import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicRenameWithRetry, atomicWriteFile, getActiveDirectoryWatcherCountForTests, JsonFileCache, readFileWithRetry } from "./jsonFileCache.js";

vi.mock("node:fs/promises", async (original) => {
  const module = await original<typeof import("node:fs/promises")>();
  return { ...module, readFile: vi.fn(module.readFile), rename: vi.fn(module.rename) };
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
    cache.close();
  });

  it("allows recovery write() even if an in-flight read() fails", async () => {
    await fs.writeFile(file, "{broken");
    const cache = new JsonFileCache(file, () => ({ count: 0 }), decoder());
    const failedRead = cache.read();
    const writePromise = cache.write({ count: 9 });
    await expect(failedRead).rejects.toThrow();
    await expect(writePromise).resolves.toBeUndefined();
    expect((await cache.read()).value.count).toBe(9);
    cache.close();
  });

  it("shares a single directory FSWatcher across many files and closes it when all caches close", async () => {
    const caches: Array<JsonFileCache<{ count: number }>> = [];
    for (let i = 0; i < 20; i += 1) {
      const target = path.join(directory, `shard-${i}.json`);
      await fs.writeFile(target, JSON.stringify({ count: i }));
      const cache = new JsonFileCache(target, () => ({ count: 0 }), decoder());
      caches.push(cache);
      await cache.read();
    }
    expect(getActiveDirectoryWatcherCountForTests(directory)).toBe(1);
    for (const cache of caches) cache.close();
    expect(getActiveDirectoryWatcherCountForTests(directory)).toBe(0);
  });

  it("retries atomicRenameWithRetry on transient EBUSY/EPERM errors with exponential backoff", async () => {
    const src = path.join(directory, "src.tmp");
    const dst = path.join(directory, "dst.json");
    await fs.writeFile(src, '{"ok":true}');
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const renameMock = vi.mocked(fs.rename);
    let attempts = 0;
    renameMock.mockImplementation(async (from, to) => {
      attempts += 1;
      if (attempts <= 2) {
        const err = new Error("busy") as NodeJS.ErrnoException;
        err.code = attempts === 1 ? "EBUSY" : "EPERM";
        throw err;
      }
      return actualFs.rename(from, to);
    });
    try {
      await atomicRenameWithRetry(src, dst, 6);
      expect(attempts).toBe(3);
      expect(await fs.readFile(dst, "utf8")).toBe('{"ok":true}');
    } finally {
      renameMock.mockImplementation(actualFs.rename);
    }
  });

  it("retries readFileWithRetry on transient EBUSY/EPERM/EACCES locks", async () => {
    await fs.writeFile(file, '{"locked":false}');
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const readMock = vi.mocked(fs.readFile);
    let attempts = 0;
    readMock.mockImplementation((async (...args: Parameters<typeof actualFs.readFile>) => {
      attempts += 1;
      if (attempts <= 2) {
        const err = new Error("transient lock") as NodeJS.ErrnoException;
        err.code = attempts === 1 ? "EBUSY" : "EACCES";
        throw err;
      }
      return actualFs.readFile(...args);
    }) as typeof actualFs.readFile);
    try {
      const content = await readFileWithRetry(file, 4);
      expect(attempts).toBe(3);
      expect(content).toBe('{"locked":false}');
    } finally {
      readMock.mockImplementation(actualFs.readFile);
    }
  });

  it("serializes high-concurrency write() bursts in strict FIFO order without leaving .tmp files and mirrors backups", async () => {
    const backupFile = path.join(directory, "backups", "history.bak.json");
    const cache = new JsonFileCache(file, () => ({ count: 0 }), decoder(), {
      compact: true,
      backupFilePath: backupFile,
      fsync: true
    });
    try {
      await Promise.all(
        Array.from({ length: 24 }, (_, idx) => cache.write({ count: idx + 1 }))
      );
      expect((await cache.read()).value.count).toBe(24);
      const raw = await fs.readFile(file, "utf8");
      expect(raw).toBe('{"count":24}');
      expect(await cache.readBackup()).toEqual({ count: 24 });
      const rootEntries = await fs.readdir(directory);
      expect(rootEntries.some((name) => name.endsWith(".tmp"))).toBe(false);
    } finally {
      cache.close();
    }
  });

  it("atomicWriteFile writes crash-safely and cleans up .tmp on rename failure", async () => {
    const target = path.join(directory, "atomic-target.json");
    await atomicWriteFile(target, '{"v":1}');
    expect(await fs.readFile(target, "utf8")).toBe('{"v":1}');

    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const renameMock = vi.mocked(fs.rename);
    renameMock.mockRejectedValue(Object.assign(new Error("fatal rename error"), { code: "EXDEV" }));
    try {
      await expect(atomicWriteFile(target, '{"v":2}')).rejects.toThrow("fatal rename error");
      expect(await fs.readFile(target, "utf8")).toBe('{"v":1}');
      const files = await fs.readdir(directory);
      expect(files.some((name) => name.endsWith(".tmp"))).toBe(false);
    } finally {
      renameMock.mockImplementation(actualFs.rename);
    }
  });

  it("decouples async mirror backups from primary writes, coalesces bursts, and flushes cleanly via flushBackup/readBackup", async () => {
    const backupFile = path.join(directory, "backups", "shard.bak.json");
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const renameMock = vi.mocked(fs.rename);
    let backupRenames = 0;
    renameMock.mockImplementation(async (from, to) => {
      if (String(to) === backupFile) backupRenames += 1;
      return actualFs.rename(from, to);
    });

    const cache = new JsonFileCache(file, () => ({ count: 0 }), decoder(), {
      compact: true,
      backupFilePath: backupFile,
      asyncBackup: true,
      backupMinIntervalMs: 120
    });
    try {
      await cache.write({ count: 1 });
      await cache.write({ count: 2 });
      await cache.write({ count: 3 });

      // Primary file must already be synchronously committed on disk before async backup fires.
      expect(await fs.readFile(file, "utf8")).toBe('{"count":3}');
      expect(backupRenames).toBe(0);

      // readBackup() flushes the coalesced latest snapshot once instead of writing all 3 versions.
      expect(await cache.readBackup()).toEqual({ count: 3 });
      expect(backupRenames).toBe(1);

      // Another rapid burst followed by explicit flushBackup().
      await Promise.all([
        cache.write({ count: 4 }),
        cache.write({ count: 5 }),
        cache.write({ count: 6 })
      ]);
      expect(await fs.readFile(file, "utf8")).toBe('{"count":6}');
      await cache.flushBackup();
      expect(backupRenames).toBe(2);
      expect(await fs.readFile(backupFile, "utf8")).toBe('{"count":6}');
    } finally {
      renameMock.mockImplementation(actualFs.rename);
      cache.close({ discardPendingBackup: true });
      await cache.flushBackup();
    }
  });

  it("handles async mirror backup write errors safely without unhandled rejections and discards pending backups on close", async () => {
    const backupFile = path.join(directory, "backups", "broken.bak.json");
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const renameMock = vi.mocked(fs.rename);
    renameMock.mockImplementation(async (from, to) => {
      if (String(to) === backupFile) {
        throw Object.assign(new Error("simulated backup disk error"), { code: "EIO" });
      }
      return actualFs.rename(from, to);
    });

    const cache = new JsonFileCache(file, () => ({ count: 0 }), decoder(), {
      compact: true,
      backupFilePath: backupFile,
      asyncBackup: true,
      backupMinIntervalMs: 20
    });
    try {
      await cache.write({ count: 11 });
      // Primary write succeeded despite backup failure; flushBackup settles cleanly without throwing.
      await expect(cache.flushBackup()).resolves.toBeUndefined();
      expect((await cache.read()).value.count).toBe(11);
    } finally {
      renameMock.mockImplementation(actualFs.rename);
      cache.close({ discardPendingBackup: true });
      await cache.flushBackup();
    }

    // Discarding pending backup on close prevents writing the backup file.
    const discardedBackup = path.join(directory, "backups", "discarded.bak.json");
    const cache2 = new JsonFileCache(path.join(directory, "shard2.json"), () => ({ count: 0 }), decoder(), {
      compact: true,
      backupFilePath: discardedBackup,
      asyncBackup: true,
      backupMinIntervalMs: 500
    });
    await cache2.write({ count: 77 });
    cache2.close({ discardPendingBackup: true });
    await cache2.flushBackup();
    await expect(fs.stat(discardedBackup)).rejects.toThrow();
  });
});
