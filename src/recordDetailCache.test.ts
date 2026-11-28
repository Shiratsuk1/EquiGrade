import { describe, expect, it, vi } from "vitest";
import { RecordDetailCache, type DetailState } from "./recordDetailCache";

type SampleRow = { id: string; version: string };

function setup(capacity = 40) {
  let revision = "v1";
  const states: DetailState<SampleRow>[] = [];
  const dependencies = {
    revision: vi.fn(async () => revision),
    load: vi.fn(async (id: string, _signal: AbortSignal) => ({ row: { id, version: revision }, revision })),
    publish: (state: DetailState<SampleRow>) => states.push(state)
  };
  return {
    cache: new RecordDetailCache(dependencies, capacity),
    dependencies,
    states,
    setRevision: (value: string) => { revision = value; }
  };
}

describe("answer detail selection cache", () => {
  it("serves cache hits instantaneously via SWR and preserves previous view during cache misses", async () => {
    const { cache, dependencies, states } = setup();
    await cache.select("192");
    await cache.select("193");
    // On miss for 193, previous view (192) is preserved while loading (no blank flash).
    expect(states[2]).toEqual({ id: "193", row: { id: "192", version: "v1" }, loading: true, error: "" });
    expect(dependencies.load).toHaveBeenCalledTimes(2);
    // Cache misses use load()'s returned revision directly (1 RTT instead of 2 serial RTTs).
    expect(dependencies.revision).toHaveBeenCalledTimes(0);

    // Switching back to cached 192 publishes synchronously with loading: false, then revalidates in background.
    const beforeHit = states.length;
    await cache.select("192");
    expect(states[beforeHit]).toEqual({ id: "192", row: { id: "192", version: "v1" }, loading: false, error: "" });
    expect(dependencies.load).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(dependencies.revision).toHaveBeenCalledTimes(1));
    expect(states.slice(1).every((s) => s.row !== null)).toBe(true);
    expect(states.at(-1)?.row?.id).toBe("192");
  });

  it("seamlessly refreshes in-place when SWR background revision check detects external changes", async () => {
    const { cache, dependencies, states, setRevision } = setup();
    await cache.select("192");
    await cache.select("193");

    // Simulate external review/submission update changing revision to v2.
    setRevision("v2");
    await cache.select("192");
    // Instant SWR hit shows v1 immediately with zero blank flash...
    expect(states.at(-1)?.row).toEqual({ id: "192", version: "v1" });
    // ...then background revalidation detects v2 and seamlessly replaces in-place without flashing null.
    await vi.waitFor(() => expect(states.at(-1)?.row).toEqual({ id: "192", version: "v2" }));
    expect(states.slice(1).every((s) => s.row !== null)).toBe(true);
    expect(dependencies.load).toHaveBeenCalledTimes(3);
  });

  it("clears stale content safely if SWR background refresh discovers the record was deleted", async () => {
    const { cache, dependencies, states, setRevision } = setup();
    await cache.select("192");
    await cache.select("193");

    setRevision("v2");
    dependencies.load.mockRejectedValueOnce(new Error("找不到该批改记录"));
    await cache.select("192");

    await vi.waitFor(() =>
      expect(states.at(-1)).toEqual({
        id: "192",
        row: null,
        loading: false,
        error: "找不到该批改记录"
      })
    );
  });

  it("discards late responses during rapid switching even when transport ignores cancellation", async () => {
    const { cache, dependencies, states } = setup();
    let resolveOld!: (value: { row: SampleRow; revision: string }) => void;
    dependencies.load.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    const old = cache.select("192");
    await vi.waitFor(() => expect(dependencies.load).toHaveBeenCalledTimes(1));
    const signal = dependencies.load.mock.calls[0]![1];
    await cache.select("193");
    expect(signal.aborted).toBe(true);
    resolveOld({ row: { id: "192", version: "v1" }, revision: "v1" });
    await old;
    expect(states.at(-1)?.row?.id).toBe("193");
    expect(states.filter((s) => s.row?.id === "192")).toEqual([]);
  });

  it("prefetches adjacent records silently, joins in-flight prefetches, and cancels obsolete prefetch targets", async () => {
    const { cache, dependencies, states } = setup();
    await cache.select("100");
    expect(dependencies.load).toHaveBeenCalledTimes(1);

    let resolveNext!: (value: { row: SampleRow; revision: string }) => void;
    let resolvePrev!: (value: { row: SampleRow; revision: string }) => void;
    dependencies.load
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNext = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePrev = resolve; }));

    cache.prefetch(["101", "99"]);
    await vi.waitFor(() => expect(dependencies.load).toHaveBeenCalledTimes(3));

    const prevSignal = dependencies.load.mock.calls[2]![1];
    // Selecting 101 while prefetch is still in-flight joins the existing promise (no duplicate HTTP!).
    const selectPending = cache.select("101");
    expect(dependencies.load).toHaveBeenCalledTimes(3);

    // Moving prefetch window cancels obsolete target 99 while keeping claimed 101 alive.
    cache.prefetch(["102"]);
    expect(prevSignal.aborted).toBe(true);

    resolveNext({ row: { id: "101", version: "v1" }, revision: "v1" });
    resolvePrev({ row: { id: "99", version: "v1" }, revision: "v1" });
    await selectPending;

    expect(states.at(-1)).toEqual({ id: "101", row: { id: "101", version: "v1" }, loading: false, error: "" });
    // Now 102 was prefetched too; selecting it should hit cache with 0 extra load calls.
    await vi.waitFor(() => expect(cache.getCached("102")).toBeDefined());
    const loadCountBeforeHit = dependencies.load.mock.calls.length;
    await cache.select("102");
    expect(dependencies.load).toHaveBeenCalledTimes(loadCountBeforeHit);
    expect(states.at(-1)?.row?.id).toBe("102");
  });

  it("invalidates all details after a file change and refreshes the current selection", async () => {
    const { cache, dependencies, setRevision, states } = setup();
    await cache.select("192");
    await cache.select("193");
    setRevision("v2");
    await cache.refresh();
    expect(states.at(-1)?.row).toEqual({ id: "193", version: "v2" });
    await cache.select("192");
    expect(dependencies.load).toHaveBeenCalledTimes(4);
    cache.invalidate();
    await cache.select("192");
    expect(dependencies.load).toHaveBeenCalledTimes(5);
  });

  it("never shows stale content after a failed request and supports retry", async () => {
    const { cache, dependencies, states } = setup();
    await cache.select("192");
    dependencies.load.mockRejectedValueOnce(new Error("读取失败"));
    await cache.select("193");
    expect(states.at(-1)).toEqual({ id: "193", row: null, loading: false, error: "读取失败" });
    await cache.select("193");
    expect(states.at(-1)?.row?.id).toBe("193");
  });

  it("switches only after the new image is ready and ignores obsolete preparation", async () => {
    const { dependencies, states } = setup();
    let finish!: () => void;
    const decoded = new Set<string>();
    const prepare = vi.fn(async (row: SampleRow) => {
      decoded.add(row.id);
    });
    const cache = new RecordDetailCache({
      ...dependencies,
      prepare,
      isPrepared: (row) => decoded.has(row.id)
    });
    await cache.select("192");
    prepare.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const pending = cache.select("193");
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(states.at(-1)?.row?.id).toBe("192");
    expect(states.at(-1)?.loading).toBe(true);
    await cache.select("194");
    finish();
    await pending;
    expect(states.at(-1)?.row?.id).toBe("194");
    expect(states.some((s) => s.row?.id === "193")).toBe(false);
    prepare.mockRejectedValueOnce(new Error("图片读取失败"));
    await cache.select("195");
    expect(states.at(-1)).toEqual({ id: "195", row: null, loading: false, error: "图片读取失败" });
  });

  it("bounds memory with LRU eviction and supports silent unmount cancel without publishing", async () => {
    const { cache, dependencies, states } = setup(2);
    await cache.select("191");
    await cache.select("192");
    await cache.select("191"); // SWR hit touches 191 so 192 becomes oldest
    await cache.select("193"); // evicts 192
    await cache.select("192"); // cache miss -> reloads 192
    expect(dependencies.load).toHaveBeenCalledTimes(4);
    const pending = cache.select("190");
    const length = states.length;
    cache.cancel({ silent: true });
    await pending;
    expect(states).toHaveLength(length);
  });

  it("supports direct write-through priming and clears loading deadlock on cancel and invalidate", async () => {
    const { cache, dependencies, setRevision, states } = setup();
    await cache.select("192");
    cache.prime("192", { id: "192", version: "v1-edited" }, "v1");
    expect(states.at(-1)?.row).toEqual({ id: "192", version: "v1-edited" });

    let resolveSlow!: (value: { row: SampleRow; revision: string }) => void;
    dependencies.load.mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }));
    const pending = cache.select("193");
    await vi.waitFor(() => expect(dependencies.load).toHaveBeenCalledTimes(2));
    expect(states.at(-1)?.loading).toBe(true);

    cache.cancel();
    expect(states.at(-1)?.loading).toBe(false);
    resolveSlow({ row: { id: "193", version: "v1" }, revision: "v1" });
    await pending;

    setRevision("v2");
    await cache.refresh();
    expect(states.at(-1)).toEqual({ id: "193", row: { id: "193", version: "v2" }, loading: false, error: "" });

    cache.invalidate("193");
    expect(states.at(-1)).toEqual({ id: "193", row: null, loading: false, error: "" });
  });
});
