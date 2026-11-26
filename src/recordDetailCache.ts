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

  private abortActive(): void {
    this.request++;
    this.active?.abort();
    this.active = undefined;
  }

  private emit(error = ""): void {
    this.dependencies.publish({
      id: this.selected,
      row: this.displayed,
      loading: this.loading,
      error
    });
  }

  invalidate(id?: string): void {
    if (id !== undefined) {
      this.entries.delete(id);
      if (this.selected === id) {
        this.revision = undefined;
        this.displayed = null;
        this.abortActive();
        this.loading = false;
        this.emit();
      }
      return;
    }
    this.entries.clear();
    this.revision = undefined;
    const hadState = this.loading || this.displayed !== null;
    this.displayed = null;
    this.abortActive();
    this.loading = false;
    if (hadState) {
      this.emit();
    }
  }

  cancel(options?: { silent?: boolean }): void {
    const wasLoading = this.loading;
    this.abortActive();
    this.loading = false;
    if (wasLoading && !options?.silent) {
      this.emit();
    }
  }

  async select(id: string): Promise<void> {
    this.abortActive();
    this.selected = id;
    const request = this.request;
    const controller = new AbortController();
    this.active = controller;
    this.loading = true;
    const current = () => request === this.request && !controller.signal.aborted;
    // Keep the identified, disabled previous view until its replacement is ready.
    // A loading interstitial here would flash even on a 2 ms cache validation.
    this.emit();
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
      this.loading = false;
      this.emit();
    } catch (error) {
      if (current()) {
        this.displayed = null;
        this.loading = false;
        this.emit(error instanceof Error ? error.message : "答卷详情读取失败，请重试");
      }
    } finally { if (current()) this.loading = false; }
  }

  /** File changes outside this page also invalidate currently displayed evidence. */
  async refresh(): Promise<void> {
    if (!this.selected || this.loading) return;
    const request = this.request;
    const signal = this.active && !this.active.signal.aborted
      ? this.active.signal
      : new AbortController().signal;
    try {
      const revision = await this.dependencies.revision(signal);
      if (request === this.request && revision !== this.revision) await this.select(this.selected);
    } catch { /* A selection reports actionable errors; background checks retry later. */ }
  }
}
