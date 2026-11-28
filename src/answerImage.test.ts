import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearDecodedAnswerImageCache,
  isAnswerImageDecoded,
  prefetchAnswerImage,
  prepareAnswerImage
} from "./answerImage";

afterEach(() => {
  clearDecodedAnswerImageCache();
  vi.unstubAllGlobals();
});

describe("answer image preparation", () => {
  it("waits for decoding before allowing the view to switch", async () => {
    let finish!: () => void;
    const decode = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const image = { src: "", decode };
    vi.stubGlobal("Image", class { constructor() { return image; } });
    const ready = vi.fn();
    const pending = prepareAnswerImage("/192.png", new AbortController().signal).then(ready);
    expect(image.src).toBe("/192.png"); expect(ready).not.toHaveBeenCalled();
    finish(); await pending; expect(ready).toHaveBeenCalledOnce();
    expect(isAnswerImageDecoded("/192.png")).toBe(true);
  });

  it("cancels obsolete image loads", async () => {
    const image = { src: "", decode: () => new Promise<void>(() => {}) };
    vi.stubGlobal("Image", class { constructor() { return image; } });
    const controller = new AbortController();
    const pending = prepareAnswerImage("/192.png", controller.signal);
    controller.abort(); await expect(pending).rejects.toBeDefined(); expect(image.src).toBe("");
    await expect(prepareAnswerImage("/193.png", controller.signal)).rejects.toBeDefined();
  });

  it("reports decoding failure for retry", async () => {
    vi.stubGlobal("Image", class { src = ""; decode() { return Promise.reject(new Error("decode")); } });
    await expect(prepareAnswerImage("/192.png", new AbortController().signal)).rejects.toThrow("答卷图片加载失败");
  });

  it("serves already-decoded images instantaneously from the bounded LRU cache", async () => {
    const decode = vi.fn(() => Promise.resolve());
    vi.stubGlobal("Image", class { src = ""; decode = decode; });

    await prepareAnswerImage("/cached.png", new AbortController().signal);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(isAnswerImageDecoded("/cached.png")).toBe(true);

    await prepareAnswerImage("/cached.png", new AbortController().signal);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("deduplicates in-flight prefetch and active prepare without aborting active caller when prefetch cancels", async () => {
    let finish!: () => void;
    const decode = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const instances: Array<{ src: string; decode: typeof decode }> = [];
    vi.stubGlobal("Image", class {
      src = "";
      decode = decode;
      constructor() { instances.push(this); }
    });

    const prefetchController = new AbortController();
    const activeController = new AbortController();

    const p1 = prefetchAnswerImage("/shared.png", prefetchController.signal);
    const p2 = prepareAnswerImage("/shared.png", activeController.signal);

    expect(instances).toHaveLength(1);
    expect(decode).toHaveBeenCalledTimes(1);

    // Aborting prefetch while an active waiter still exists must NOT clear image.src.
    prefetchController.abort();
    await p1;
    expect(instances[0]!.src).toBe("/shared.png");

    finish();
    await p2;
    expect(isAnswerImageDecoded("/shared.png")).toBe(true);
  });

  it("silently swallows errors during background prefetch", async () => {
    vi.stubGlobal("Image", class { src = ""; decode() { return Promise.reject(new Error("404")); } });
    await expect(prefetchAnswerImage("/broken.png")).resolves.toBeUndefined();
    expect(isAnswerImageDecoded("/broken.png")).toBe(false);
  });
});
