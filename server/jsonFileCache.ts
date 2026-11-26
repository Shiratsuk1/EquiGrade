import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { watch, type BigIntStats, type FSWatcher } from "node:fs";

export async function atomicRenameWithRetry(source: string, destination: string, maxAttempts = 6): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt < maxAttempts && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        const delayMs = 25 * (2 ** attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    }
  }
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
  private unsubscribeWatcher?: () => void;
  private generation = 0;
  private readonly epoch = randomUUID();

  constructor(private readonly file: string, private readonly empty: () => T, private readonly decode: (text: string) => T) {}

  private stamp(info: BigIntStats): string {
    return [this.epoch, this.generation, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  }

  private async fileRevision(): Promise<string> { return this.stamp(await stat(this.file, { bigint: true })); }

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

  private async load(): Promise<{ value: T; revision: string }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = await this.revision();
      if (this.cached?.revision === revision) return this.cached;
      this.cached = undefined;
      if (revision === "missing") return this.cached = { value: this.empty(), revision };
      let text: string;
      try { text = await readFile(this.file, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      // Do not attach an old/partially written body to the new file's version.
      if (revision !== await this.revision()) continue;
      const value = this.decode(text);
      return this.cached = { value, revision };
    }
    throw new Error("历史数据正在被其他程序更新，请稍后重试");
  }

  async write(value: T): Promise<void> {
    // Wait for any in-flight read to settle without letting a previous read error block recovery writes.
    await this.loading?.catch(() => undefined);
    const operation = this.writing.then(async () => {
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try {
        await mkdir(path.dirname(this.file), { recursive: true });
        this.ensureWatcher();
        await writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
        const staged = await stat(temporary, { bigint: true });
        await atomicRenameWithRetry(temporary, this.file);
        const published = await stat(this.file, { bigint: true });
        // An external writer may replace our file immediately after rename.
        this.cached = staged.ino === published.ino && staged.size === published.size && staged.mtimeNs === published.mtimeNs
          ? { value: structuredClone(value), revision: this.stamp(published) }
          : undefined;
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    });
    this.writing = operation.catch(() => {});
    await operation;
  }
}
