import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeAuthorizedSse } from "./api";

describe("subscribeAuthorizedSse", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses SSE frames, ignores malformed payloads, and suppresses callbacks after unsubscribe", async () => {
    const encoder = new TextEncoder();
    const cancelSpy = vi.fn(async () => undefined);
    let enqueueChunk: ((chunk: string) => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueueChunk = (chunk: string) => controller.enqueue(encoder.encode(chunk));
      },
      cancel: cancelSpy
    });

    vi.stubGlobal("window", {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { status: 200 })));

    const received: Array<{ kind: string; value?: number }> = [];
    const onOpen = vi.fn();
    const onError = vi.fn();

    const unsubscribe = subscribeAuthorizedSse<{ kind: string; value?: number }>("/api/logs/stream", {
      onMessage: (payload) => received.push(payload),
      onOpen,
      onError
    });

    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));

    enqueueChunk!("data: {\"kind\":\"ok\",\"value\":1}\n\n");
    enqueueChunk!("data: {malformed json}\n\n");
    enqueueChunk!("data: {\"kind\":\"ok\",\"value\":2}\n\n");

    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received).toEqual([
      { kind: "ok", value: 1 },
      { kind: "ok", value: 2 }
    ]);

    unsubscribe();
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));
    expect(onError).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});
