export type DetailState<T> = { id: string; row: T | null; loading: boolean; error: string };

type LoadedRecord<T> = { row: T; revision: string };

type Dependencies<T> = {
  revision: (signal: AbortSignal) => Promise<string>;
  load: (id: string, signal: AbortSignal) => Promise<LoadedRecord<T>>;
  prepare?: (row: T, signal: AbortSignal) => Promise<void>;
  /** Synchronous readiness hint (e.g. image already decoded in LRU) enabling 0ms SWR hit publish. */
  isPrepared?: (row: T) => boolean;
  publish: (state: DetailState<T>) => void;
};

export type RecordDetailCacheOptions = {
  capacity?: number;
  maxPrefetchConcurrency?: number;
};

type InFlightPrefetch<T> = {
  controller: AbortController;
  promise: Promise<LoadedRecord<T> | null>;
  claimedBySelect: boolean;
};

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Bounded LRU detail cache with:
 * - 0ms stale-while-revalidate hits + silent background revision validation & seamless in-place refresh
 * - single-roundtrip misses (using the revision returned by `load`)
 * - adjacent background prefetch with in-flight join & obsolete prefetch cancellation
 * - strict request generation & AbortController guards to prevent race overwrites
 */
export class RecordDetailCache<T> {
  private entries = new Map<string, T>();
  private revision?: string;
  private request = 0;
  private active?: AbortController;
  private bgRevalidateController?: AbortController;
  private selected = "";
  private loading = false;
  private displayed: T | null = null;
  private readonly capacity: number;
  private readonly maxPrefetchConcurrency: number;
  private readonly inFlightPrefetches = new Map<string, InFlightPrefetch<T>>();
  private prefetchQueue: string[] = [];

  constructor(
    private readonly dependencies: Dependencies<T>,
    capacityOrOptions: number | RecordDetailCacheOptions = 40
  ) {
    if (typeof capacityOrOptions === "number") {
      this.capacity = capacityOrOptions;
      this.maxPrefetchConcurrency = 2;
    } else {
      this.capacity = capacityOrOptions.capacity ?? 40;
      this.maxPrefetchConcurrency = Math.max(1, capacityOrOptions.maxPrefetchConcurrency ?? 2);
    }
  }

  private abortActive(): void {
    this.request++;
    this.active?.abort();
    this.active = undefined;
    this.bgRevalidateController?.abort();
    this.bgRevalidateController = undefined;
  }

  private abortAllPrefetches(): void {
    this.prefetchQueue = [];
    for (const item of this.inFlightPrefetches.values()) {
      item.controller.abort();
    }
    this.inFlightPrefetches.clear();
  }

  private emit(error = ""): void {
    this.dependencies.publish({
      id: this.selected,
      row: this.displayed,
      loading: this.loading,
      error
    });
  }

  private touchEntry(id: string, row: T): void {
    this.entries.delete(id);
    this.entries.set(id, row);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  private applyRevision(nextRevision: string): void {
    if (this.revision !== undefined && this.revision !== nextRevision) {
      this.entries.clear();
    }
    this.revision = nextRevision;
  }

  getCached(id: string): T | undefined {
    return this.entries.get(id);
  }

  getRevision(): string | undefined {
    return this.revision;
  }

  getSelectedId(): string {
    return this.selected;
  }

  /** Direct write-through after a local mutation (e.g. saving human review). */
  prime(id: string, row: T, revision?: string): void {
    if (revision !== undefined) {
      this.applyRevision(revision);
    }
    this.touchEntry(id, row);
    if (this.selected === id) {
      this.displayed = row;
      this.loading = false;
      this.emit();
    }
  }

  invalidate(id?: string, options?: { keepDisplayed?: boolean }): void {
    const keepDisplayed = Boolean(options?.keepDisplayed);
    if (id !== undefined) {
      this.entries.delete(id);
      const pending = this.inFlightPrefetches.get(id);
      if (pending) {
        pending.controller.abort();
        this.inFlightPrefetches.delete(id);
      }
      if (this.selected === id) {
        this.revision = undefined;
        if (!keepDisplayed) {
          this.displayed = null;
          this.abortActive();
          this.loading = false;
          this.emit();
        }
      }
      return;
    }
    this.entries.clear();
    this.abortAllPrefetches();
    this.revision = undefined;
    if (!keepDisplayed) {
      const hadState = this.loading || this.displayed !== null;
      this.displayed = null;
      this.abortActive();
      this.loading = false;
      if (hadState) {
        this.emit();
      }
    }
  }

  cancel(options?: { silent?: boolean }): void {
    const wasLoading = this.loading;
    this.abortActive();
    this.abortAllPrefetches();
    this.loading = false;
    if (wasLoading && !options?.silent) {
      this.emit();
    }
  }

  private async loadOrJoinPrefetch(id: string, signal: AbortSignal): Promise<LoadedRecord<T>> {
    const pending = this.inFlightPrefetches.get(id);
    if (pending && !pending.controller.signal.aborted) {
      pending.claimedBySelect = true;
      const prefetched = await raceWithSignal(pending.promise, signal);
      if (prefetched) {
        return prefetched;
      }
    }
    return this.dependencies.load(id, signal);
  }

  private revalidateSelectedInBackground(id: string, request: number): void {
    const controller = new AbortController();
    this.bgRevalidateController = controller;
    const isCurrent = () => request === this.request && this.selected === id && !controller.signal.aborted;

    void (async () => {
      try {
        const latestRevision = await this.dependencies.revision(controller.signal);
        if (!isCurrent()) return;
        if (latestRevision === this.revision) return;

        // Revision changed externally: clear stale entries and seamlessly refresh in place.
        this.entries.clear();
        this.revision = latestRevision;

        const loaded = await this.dependencies.load(id, controller.signal);
        if (!isCurrent()) return;
        this.applyRevision(loaded.revision);
        await this.dependencies.prepare?.(loaded.row, controller.signal);
        if (!isCurrent()) return;

        this.touchEntry(id, loaded.row);
        this.displayed = loaded.row;
        this.loading = false;
        this.emit();
      } catch (error) {
        if (!isCurrent()) return;
        // If revision already diverged and reload failed (e.g. record deleted -> 404),
        // never leave deleted/stale content on screen.
        if (!this.entries.has(id)) {
          this.displayed = null;
          this.loading = false;
          this.emit(error instanceof Error ? error.message : "答卷详情读取失败，请重试");
        }
      } finally {
        if (this.bgRevalidateController === controller) {
          this.bgRevalidateController = undefined;
        }
      }
    })();
  }

  async select(id: string): Promise<void> {
    this.abortActive();
    this.selected = id;
    const request = this.request;
    const controller = new AbortController();
    this.active = controller;
    const current = () => request === this.request && !controller.signal.aborted;

    const cached = this.entries.get(id);
    if (cached) {
      const preparedSync = !this.dependencies.prepare || this.dependencies.isPrepared?.(cached) === true;
      if (preparedSync) {
        this.touchEntry(id, cached);
        this.displayed = cached;
        this.loading = false;
        this.emit();
        this.revalidateSelectedInBackground(id, request);
        return;
      }

      // Cached JSON exists, only image decode preparation is needed.
      this.loading = true;
      this.emit();
      try {
        await this.dependencies.prepare?.(cached, controller.signal);
        if (!current()) return;
        this.touchEntry(id, cached);
        this.displayed = cached;
        this.loading = false;
        this.emit();
        this.revalidateSelectedInBackground(id, request);
      } catch (error) {
        if (current()) {
          this.displayed = null;
          this.loading = false;
          this.emit(error instanceof Error ? error.message : "答卷详情读取失败，请重试");
        }
      } finally {
        if (current()) this.loading = false;
      }
      return;
    }

    // Cache miss: keep the previous view visible until replacement + image are ready.
    this.loading = true;
    this.emit();
    try {
      const loaded = await this.loadOrJoinPrefetch(id, controller.signal);
      if (!current()) return;
      this.applyRevision(loaded.revision);
      const row = loaded.row;
      await this.dependencies.prepare?.(row, controller.signal);
      if (!current()) return;
      this.touchEntry(id, row);
      this.displayed = row;
      this.loading = false;
      this.emit();
    } catch (error) {
      if (current()) {
        this.displayed = null;
        this.loading = false;
        this.emit(error instanceof Error ? error.message : "答卷详情读取失败，请重试");
      }
    } finally {
      if (current()) this.loading = false;
    }
  }

  /**
   * Silently warm adjacent record details and their images in the background.
   * Cancels obsolete prefetches outside the target window to keep bandwidth focused.
   */
  prefetch(ids: ReadonlyArray<string | undefined | null>): void {
    const uniqueTargets: string[] = [];
    const seen = new Set<string>();
    for (const rawId of ids) {
      const id = rawId?.trim();
      if (!id || id === this.selected || seen.has(id)) continue;
      seen.add(id);
      uniqueTargets.push(id);
    }

    // Cancel any in-flight prefetches that fell outside the new window (unless claimed by select).
    for (const [id, pending] of this.inFlightPrefetches.entries()) {
      if (!seen.has(id) && !pending.claimedBySelect) {
        pending.controller.abort();
        this.inFlightPrefetches.delete(id);
      }
    }

    const nextQueue: string[] = [];
    for (const id of uniqueTargets) {
      const existing = this.entries.get(id);
      if (existing) {
        // Warm image decode in background if JSON is cached but bitmap isn't.
        if (this.dependencies.prepare && !this.dependencies.isPrepared?.(existing)) {
          const controller = new AbortController();
          void this.dependencies.prepare(existing, controller.signal).catch(() => undefined);
        }
        continue;
      }
      if (!this.inFlightPrefetches.has(id)) {
        nextQueue.push(id);
      }
    }

    this.prefetchQueue = nextQueue;
    this.drainPrefetchQueue();
  }

  private drainPrefetchQueue(): void {
    while (this.inFlightPrefetches.size < this.maxPrefetchConcurrency && this.prefetchQueue.length > 0) {
      const id = this.prefetchQueue.shift();
      if (!id || this.entries.has(id) || this.inFlightPrefetches.has(id)) continue;

      const controller = new AbortController();
      const entry: InFlightPrefetch<T> = {
        controller,
        claimedBySelect: false,
        promise: Promise.resolve(null)
      };

      entry.promise = (async () => {
        try {
          const loaded = await this.dependencies.load(id, controller.signal);
          if (controller.signal.aborted) return null;
          this.applyRevision(loaded.revision);
          // Warm image decode asynchronously; select() will also await prepare if still decoding.
          if (this.dependencies.prepare) {
            void this.dependencies.prepare(loaded.row, controller.signal).catch(() => undefined);
          }
          this.touchEntry(id, loaded.row);
          return loaded;
        } catch {
          return null;
        } finally {
          if (this.inFlightPrefetches.get(id) === entry) {
            this.inFlightPrefetches.delete(id);
          }
          this.drainPrefetchQueue();
        }
      })();

      this.inFlightPrefetches.set(id, entry);
    }
  }

  /** File / DB changes outside this page also invalidate currently displayed evidence. */
  async refresh(): Promise<void> {
    if (!this.selected || this.loading) return;
    const targetId = this.selected;
    const request = this.request;
    const controller = new AbortController();
    try {
      const revision = await this.dependencies.revision(controller.signal);
      if (request !== this.request || this.selected !== targetId) return;
      if (revision !== this.revision) {
        this.entries.clear();
        this.revision = revision;
        await this.select(targetId);
      }
    } catch {
      /* A selection reports actionable errors; background checks retry later. */
    }
  }
}
