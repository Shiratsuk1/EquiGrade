import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { watch, type BigIntStats, type FSWatcher } from "node:fs";

const TRANSIENT_FS_LOCK_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function isTransientFsLockError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return Boolean(code && TRANSIENT_FS_LOCK_CODES.has(code));
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function atomicRenameWithRetry(source: string, destination: string, maxAttempts = 6): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      if (attempt < maxAttempts && isTransientFsLockError(error)) {
        const delayMs = Math.min(500, 25 * (2 ** attempt));
        await sleep(delayMs);
        continue;
      }
      throw error;
    }
  }
}

export async function readFileWithRetry(filePath: string, maxAttempts = 4): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readFile(filePath, "utf8");
    } catch (error) {
      if (attempt < maxAttempts && isTransientFsLockError(error)) {
        const delayMs = Math.min(250, 15 * (2 ** attempt));
        await sleep(delayMs);
        continue;
      }
      throw error;
    }
  }
}

export async function statWithRetry(filePath: string, maxAttempts = 4): Promise<BigIntStats> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await stat(filePath, { bigint: true });
    } catch (error) {
      if (attempt < maxAttempts && isTransientFsLockError(error)) {
        const delayMs = Math.min(250, 15 * (2 ** attempt));
        await sleep(delayMs);
        continue;
      }
      throw error;
    }
  }
}

export interface AtomicWriteFileOptions {
  mode?: number;
  fsync?: boolean;
}

async function writeTempFileAndSync(
  temporary: string,
  content: string | Buffer,
  options?: AtomicWriteFileOptions
): Promise<void> {
  const handle = await open(temporary, "wx", options?.mode);
  try {
    await handle.writeFile(content, typeof content === "string" ? "utf8" : undefined);
    if (options?.fsync !== false) {
      try {
        await handle.sync();
      } catch (syncError) {
        const code = (syncError as NodeJS.ErrnoException | undefined)?.code;
        if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EROFS") {
          throw syncError;
        }
      }
    }
  } finally {
    await handle.close();
  }
}

/**
 * Crash-safe atomic write: writes into a unique sibling `.tmp` file, calls fsync(),
 * then promotes via `atomicRenameWithRetry`, always cleaning up temporary files in finally.
 */
export async function atomicWriteFile(
  filePath: string,
  content: string | Buffer,
  options?: AtomicWriteFileOptions
): Promise<void> {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeTempFileAndSync(temporary, content, options);
    await atomicRenameWithRetry(temporary, filePath);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export interface JsonFileCacheOptions {
  /** Use compact single-line JSON serialization (ideal for large record shards). */
  compact?: boolean;
  /** Optional mirror backup path updated atomically after each committed primary write. */
  backupFilePath?: string;
  /** Call fsync() on temporary files before rename (default: false; enable for low-frequency critical files). */
  fsync?: boolean;
}

interface SharedDirectoryWatcherEntry {
  watcher: FSWatcher;
  listenersByFile: Map<string, Set<() => void>>;
  errorCallbacks: Set<() => void>;
}

const sharedDirectoryWatchers = new Map<string, SharedDirectoryWatcherEntry>();

function normalizeWatchKey(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function subscribeDirectoryWatcher(
  directory: string,
  fileName: string,
  onChange: () => void,
  onWatcherError: () => void
): () => void {
  const resolvedDir = path.resolve(directory);
  const dirKey = normalizeWatchKey(resolvedDir);
  const fileKey = normalizeWatchKey(fileName);
  let entry = sharedDirectoryWatchers.get(dirKey);

  if (!entry) {
    const listenersByFile = new Map<string, Set<() => void>>();
    const errorCallbacks = new Set<() => void>();
    const watcher = watch(resolvedDir, { persistent: false }, (_event, name) => {
      if (!name) {
        for (const listeners of listenersByFile.values()) {
          for (const listener of listeners) listener();
        }
        return;
      }
      const targetListeners = listenersByFile.get(normalizeWatchKey(name.toString()));
      if (!targetListeners) return;
      for (const listener of targetListeners) listener();
    });
    watcher.on("error", () => {
      if (sharedDirectoryWatchers.get(dirKey)?.watcher === watcher) {
        sharedDirectoryWatchers.delete(dirKey);
      }
      try {
        watcher.close();
      } catch {
        // Ignore close errors on failed watcher teardown.
      }
      for (const callback of [...errorCallbacks]) callback();
    });
    entry = { watcher, listenersByFile, errorCallbacks };
    sharedDirectoryWatchers.set(dirKey, entry);
  }

  let fileListeners = entry.listenersByFile.get(fileKey);
  if (!fileListeners) {
    fileListeners = new Set();
    entry.listenersByFile.set(fileKey, fileListeners);
  }
  fileListeners.add(onChange);
  entry.errorCallbacks.add(onWatcherError);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = sharedDirectoryWatchers.get(dirKey);
    if (!current || current !== entry) return;
    const currentListeners = current.listenersByFile.get(fileKey);
    if (currentListeners) {
      currentListeners.delete(onChange);
      if (currentListeners.size === 0) {
        current.listenersByFile.delete(fileKey);
      }
    }
    current.errorCallbacks.delete(onWatcherError);
    if (current.listenersByFile.size === 0) {
      sharedDirectoryWatchers.delete(dirKey);
      try {
        current.watcher.close();
      } catch {
        // Ignore close errors during teardown.
      }
    }
  };
}

/** Diagnostic helper for unit tests to verify per-directory shared watcher reuse. */
export function getActiveDirectoryWatcherCountForTests(directory?: string): number {
  if (!directory) return sharedDirectoryWatchers.size;
  return sharedDirectoryWatchers.has(normalizeWatchKey(path.resolve(directory))) ? 1 : 0;
}

/** One immutable snapshot per file version. Readers share loads; writes publish only after rename. */
export class JsonFileCache<T> {
  private cached?: { value: T; revision: string };
  private loading?: Promise<{ value: T; revision: string }>;
  private writing: Promise<void> = Promise.resolve();
  private writeGate: Promise<void> = Promise.resolve();
  private unsubscribeWatcher?: () => void;
  private generation = 0;
  private readonly epoch = randomUUID();
  private readonly compact: boolean;
  private readonly backupFilePath?: string;
  private readonly fsync: boolean;

  constructor(
    private readonly file: string,
    private readonly empty: () => T,
    private readonly decode: (text: string) => T,
    options?: JsonFileCacheOptions
  ) {
    this.compact = options?.compact === true;
    this.backupFilePath = options?.backupFilePath;
    this.fsync = options?.fsync === true;
  }

  private stamp(info: BigIntStats): string {
    return [this.epoch, this.generation, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  }

  private async fileRevision(): Promise<string> { return this.stamp(await statWithRetry(this.file)); }

  private ensureWatcher(): void {
    if (this.unsubscribeWatcher) return;
    try {
      this.unsubscribeWatcher = subscribeDirectoryWatcher(
        path.dirname(this.file),
        path.basename(this.file),
        () => {
          this.generation++;
          this.cached = undefined;
        },
        () => {
          this.unsubscribeWatcher = undefined;
          this.cached = undefined;
        }
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  close(): void {
    this.unsubscribeWatcher?.();
    this.unsubscribeWatcher = undefined;
  }

  invalidate(): void {
    this.generation++;
    this.cached = undefined;
  }

  async revision(): Promise<string> {
    await this.writing;
    this.ensureWatcher();
    try {
      return await this.fileRevision();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    }
  }

  read(): Promise<{ value: T; revision: string }> {
    if (this.loading) return this.loading;
    const pending = this.load();
    this.loading = pending;
    void pending.finally(() => { if (this.loading === pending) this.loading = undefined; }).catch(() => {});
    return pending;
  }

  /** Reads and decodes the configured backup file if present and valid; returns null otherwise. */
  async readBackup(): Promise<T | null> {
    if (!this.backupFilePath) return null;
    try {
      const text = await readFileWithRetry(this.backupFilePath);
      if (!text.trim()) return null;
      return this.decode(text);
    } catch {
      return null;
    }
  }

  private async load(): Promise<{ value: T; revision: string }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const revision = await this.revision();
      if (this.cached?.revision === revision) return this.cached;
      this.cached = undefined;
      if (revision === "missing") return this.cached = { value: this.empty(), revision };
      let text: string;
      try { text = await readFileWithRetry(this.file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      // Do not attach an old/partially written body to the new file's version.
      if (revision !== await this.revision()) {
        if (attempt > 0) await sleep(10 * attempt);
        continue;
      }
      const value = this.decode(text);
      return this.cached = { value, revision };
    }
    throw new Error("历史数据正在被其他程序更新，请稍后重试");
  }

  private async performWrite(value: T): Promise<void> {
    const serialized = this.compact ? JSON.stringify(value) : JSON.stringify(value, null, 2);
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      this.ensureWatcher();
      await writeTempFileAndSync(temporary, serialized, { fsync: this.fsync });
      const staged = await statWithRetry(temporary);
      await atomicRenameWithRetry(temporary, this.file);
      const published = await statWithRetry(this.file);
      // An external writer may replace our file immediately after rename.
      this.cached = staged.ino === published.ino && staged.size === published.size && staged.mtimeNs === published.mtimeNs
        ? { value: structuredClone(value), revision: this.stamp(published) }
        : undefined;
      if (this.backupFilePath) {
        await atomicWriteFile(this.backupFilePath, serialized, { fsync: false }).catch(() => undefined);
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async write(value: T): Promise<void> {
    const run = async () => {
      // Wait for any in-flight read to settle without letting a previous read error block recovery writes,
      // while keeping writeGate FIFO-ordered and free of read/write deadlocks.
      await this.loading?.catch(() => undefined);
      const operation = this.performWrite(value);
      this.writing = operation.catch(() => {});
      await operation;
    };
    const chained = this.writeGate.then(run, run);
    this.writeGate = chained.then(() => undefined, () => undefined);
    await chained;
  }
}
