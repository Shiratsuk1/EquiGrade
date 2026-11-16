import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAnswerImage } from "./answerImage";

afterEach(() => vi.unstubAllGlobals());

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
});
