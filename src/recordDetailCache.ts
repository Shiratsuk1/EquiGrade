export type DetailState<T> = { id: string; row: T | null; loading: boolean; error: string };
type Dependencies<T> = {
  revision: (signal: AbortSignal) => Promise<string>;
  load: (id: string, signal: AbortSignal) => Promise<{ row: T; revision: string }>;
  prepare?: (row: T, signal: AbortSignal) => Promise<void>;
  publish: (state: DetailState<T>) => void;
};

/** Bounded LRU, validated against the file version before every use. */
export class RecordDetailCache<T> {
  private entries = new Map<string, T>();
  private revision?: string;
  private request = 0;
  private active?: AbortController;
  private selected = "";
  private loading = false;
  private displayed: T | null = null;

  constructor(private readonly dependencies: Dependencies<T>, private readonly capacity = 40) {}

  invalidate(): void {
    this.entries.clear();
    this.revision = undefined;
    this.cancel();
  }

  cancel(): void {
    this.request++;
    this.active?.abort();
  }

  async select(id: string): Promise<void> {
    this.cancel();
    this.selected = id;
    const request = this.request;
    const controller = new AbortController();
    this.active = controller;
    this.loading = true;
    const current = () => request === this.request && !controller.signal.aborted;
    // Keep the identified, disabled previous view until its replacement is ready.
    // A loading interstitial here would flash even on a 2 ms cache validation.
    this.dependencies.publish({ id, row: this.displayed, loading: true, error: "" });
    try {
      const revision = await this.dependencies.revision(controller.signal);
      if (!current()) return;
      if (this.revision !== revision) {
        this.entries.clear();
        this.revision = revision;
      }
      let row = this.entries.get(id);
      if (!row) {
        const loaded = await this.dependencies.load(id, controller.signal);
        if (!current()) return;
        if (this.revision !== loaded.revision) this.entries.clear();
        this.revision = loaded.revision;
        row = loaded.row;
      }
      await this.dependencies.prepare?.(row, controller.signal);
      if (!current()) return;
      // Touch LRU position only after checking that the selection is still current.
      this.entries.delete(id);
      this.entries.set(id, row);
      while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
      this.displayed = row;
      this.dependencies.publish({ id, row, loading: false, error: "" });
    } catch (error) {
      if (current()) {
        this.displayed = null;
        this.dependencies.publish({ id, row: null, loading: false,
          error: error instanceof Error ? error.message : "答卷详情读取失败，请重试" });
      }
    } finally { if (current()) this.loading = false; }
  }

  /** File changes outside this page also invalidate currently displayed evidence. */
  async refresh(): Promise<void> {
    if (!this.selected || this.loading || this.active?.signal.aborted) return;
    const request = this.request;
    try {
      const revision = await this.dependencies.revision(this.active!.signal);
      if (request === this.request && revision !== this.revision) await this.select(this.selected);
    } catch { /* A selection reports actionable errors; background checks retry later. */ }
  }
}
