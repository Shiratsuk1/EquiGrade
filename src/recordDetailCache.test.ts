import { describe, expect, it, vi } from "vitest";
import { RecordDetailCache, type DetailState } from "./recordDetailCache";

function setup(capacity = 40) {
  let revision = "v1";
  const states: DetailState<{ id: string; version: string }>[] = [];
  const dependencies = {
    revision: vi.fn(async () => revision),
    load: vi.fn(async (id: string, _signal: AbortSignal) => ({ row: { id, version: revision }, revision })),
    publish: (state: DetailState<{ id: string; version: string }>) => states.push(state)
  };
  return { cache: new RecordDetailCache(dependencies, capacity), dependencies, states, setRevision: (value: string) => { revision = value; } };
}

describe("answer detail selection cache", () => {
  it("validates versions and preserves the identified previous view while switching", async () => {
    const { cache, dependencies, states } = setup();
    await cache.select("192"); await cache.select("193"); await cache.select("192");
    expect(dependencies.load).toHaveBeenCalledTimes(2);
    expect(dependencies.revision).toHaveBeenCalledTimes(3);
    expect(states[2]).toEqual({ id: "193", row: { id: "192", version: "v1" }, loading: true, error: "" });
    expect(states.slice(1).every(s => s.row !== null)).toBe(true);
    expect(states.at(-1)?.row?.id).toBe("192");
  });

  it("discards late responses even when the transport ignores cancellation", async () => {
    const { cache, dependencies, states } = setup();
    let resolveOld!: (value: { row: { id: string; version: string }; revision: string }) => void;
    dependencies.load.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const old = cache.select("192");
    await vi.waitFor(() => expect(dependencies.load).toHaveBeenCalledTimes(1));
    const signal = dependencies.load.mock.calls[0][1];
    await cache.select("193");
    expect(signal.aborted).toBe(true);
    resolveOld({ row: { id: "192", version: "v1" }, revision: "v1" }); await old;
    expect(states.at(-1)?.row?.id).toBe("193");
    expect(states.filter(s => s.row?.id === "192")).toEqual([]);
  });

  it("invalidates all details after a file change and refreshes the current selection", async () => {
    const { cache, dependencies, setRevision, states } = setup();
    await cache.select("192"); await cache.select("193");
    setRevision("v2"); await cache.refresh();
    expect(states.at(-1)?.row).toEqual({ id: "193", version: "v2" });
    await cache.select("192");
    expect(dependencies.load).toHaveBeenCalledTimes(4);
    cache.invalidate(); await cache.select("192");
    expect(dependencies.load).toHaveBeenCalledTimes(5);
  });

  it("never shows stale content after a failed request and supports retry", async () => {
    const { cache, dependencies, states } = setup();
    await cache.select("192");
    dependencies.load.mockRejectedValueOnce(new Error("读取失败"));
    await cache.select("193");
    expect(states.at(-1)).toEqual({ id: "193", row: null, loading: false, error: "读取失败" });
    await cache.select("193"); expect(states.at(-1)?.row?.id).toBe("193");
  });

  it("switches only after the new image is ready and ignores obsolete preparation", async () => {
    const { dependencies, states } = setup();
    let finish!: () => void;
    const prepare = vi.fn(async () => {});
    const cache = new RecordDetailCache({ ...dependencies, prepare });
    await cache.select("192");
    prepare.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = cache.select("193");
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(states.at(-1)?.row?.id).toBe("192");
    expect(states.at(-1)?.loading).toBe(true);
    await cache.select("194"); finish(); await pending;
    expect(states.at(-1)?.row?.id).toBe("194");
    expect(states.some(s => s.row?.id === "193")).toBe(false);
    prepare.mockRejectedValueOnce(new Error("图片读取失败"));
    await cache.select("195");
    expect(states.at(-1)).toEqual({ id: "195", row: null, loading: false, error: "图片读取失败" });
  });

  it("bounds memory with LRU eviction and supports silent unmount cancel without publishing", async () => {
    const { cache, dependencies, states } = setup(2);
    await cache.select("191"); await cache.select("192"); await cache.select("191"); await cache.select("193"); await cache.select("192");
    expect(dependencies.load).toHaveBeenCalledTimes(4);
    const pending = cache.select("190"); const length = states.length; cache.cancel({ silent: true }); await pending;
    expect(states).toHaveLength(length);
  });

  it("clears loading deadlock on cancel and invalidate and allows subsequent refresh", async () => {
    const { cache, dependencies, setRevision, states } = setup();
    await cache.select("192");
    let resolveSlow!: (value: { row: { id: string; version: string }; revision: string }) => void;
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
