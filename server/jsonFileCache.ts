import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { watch, type BigIntStats, type FSWatcher } from "node:fs";

/** One immutable snapshot per file version. Readers share loads; writes publish only after rename. */
export class JsonFileCache<T> {
  private cached?: { value: T; revision: string };
  private loading?: Promise<{ value: T; revision: string }>;
  private writing: Promise<void> = Promise.resolve();
  private watcher?: FSWatcher;
  private generation = 0;
  private readonly epoch = randomUUID();

  constructor(private readonly file: string, private readonly empty: () => T, private readonly decode: (text: string) => T) {}

  private stamp(info: BigIntStats): string {
    return [this.epoch, this.generation, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  }

  private async fileRevision(): Promise<string> { return this.stamp(await stat(this.file, { bigint: true })); }

  private ensureWatcher(): void {
    if (this.watcher) return;
    try {
      this.watcher = watch(path.dirname(this.file), { persistent: false }, (_event, name) => {
        if (!name || name.toString() === path.basename(this.file)) {
          this.generation++;
          this.cached = undefined;
        }
      });
      this.watcher.on("error", () => { this.watcher?.close(); this.watcher = undefined; this.cached = undefined; });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  close(): void { this.watcher?.close(); this.watcher = undefined; }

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
    // Finish an existing read before publishing a new snapshot.
    await this.loading;
    const operation = this.writing.then(async () => {
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try {
        await mkdir(path.dirname(this.file), { recursive: true });
        this.ensureWatcher();
        await writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
        const staged = await stat(temporary, { bigint: true });
        await rename(temporary, this.file);
        const published = await stat(this.file, { bigint: true });
        // An external writer may replace our file immediately after rename.
        this.cached = staged.ino === published.ino && staged.size === published.size && staged.mtimeNs === published.mtimeNs
          ? { value: structuredClone(value), revision: this.stamp(published) }
          : undefined;
      } finally { await rm(temporary, { force: true }); }
    });
    this.writing = operation.catch(() => {});
    await operation;
  }
}
