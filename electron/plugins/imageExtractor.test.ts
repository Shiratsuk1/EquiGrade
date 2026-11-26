import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn()
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    invoke: invokeMock
  }
}));

import { extractAnswerImage } from "./imageExtractor.js";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function createFakeBlob(bytes: Uint8Array, type: string): Blob {
  return {
    type,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.slice().buffer,
    slice: (start = 0, end = bytes.byteLength) => createFakeBlob(bytes.slice(start, end), type)
  } as unknown as Blob;
}

class FakeFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((buf) => {
      const base64 = Buffer.from(buf).toString("base64");
      this.result = `data:${blob.type || "image/png"};base64,${base64}`;
      this.onload?.();
    });
  }
}

beforeEach(() => {
  invokeMock.mockReset();
  vi.stubGlobal("FileReader", FakeFileReader);
  vi.stubGlobal("document", {
    baseURI: "https://www.zhixue.com/webmarking/index.html",
    querySelector: () => null,
    querySelectorAll: () => []
  });
  vi.stubGlobal("window", {
    location: { href: "https://www.zhixue.com/webmarking/index.html" },
    getComputedStyle: () => ({ backgroundImage: "none" })
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("imageExtractor hardening", () => {
  it("passes Uint8Array directly to pipeline:sha256 fallback and validates image magic bytes", async () => {
    invokeMock.mockResolvedValue("b".repeat(64));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "image/png" : null) },
      blob: async () => createFakeBlob(PNG_BYTES, "image/png")
    });
    vi.stubGlobal("fetch", fetchMock);

    const image = {
      currentSrc: "https://www.zhixue.com/scan/1.png",
      src: "https://www.zhixue.com/scan/1.png",
      dataset: {},
      complete: true,
      naturalWidth: 800,
      naturalHeight: 600,
      getAttribute: () => null,
      parentElement: null,
      ownerDocument: {
        baseURI: "https://www.zhixue.com/webmarking/index.html",
        location: { href: "https://www.zhixue.com/webmarking/index.html" }
      }
    } as unknown as HTMLImageElement;

    const card = {
      ownerDocument: image.ownerDocument,
      querySelector: () => null,
      querySelectorAll: () => []
    } as unknown as HTMLElement;

    const result = await extractAnswerImage({ card, image });

    expect(result.mimeType).toBe("image/png");
    expect(result.sha256).toBe("b".repeat(64));
    expect(fetchMock).toHaveBeenCalledWith(
      "https://www.zhixue.com/scan/1.png",
      expect.objectContaining({ credentials: "include", signal: expect.any(AbortSignal) })
    );
    expect(invokeMock).toHaveBeenCalledWith("pipeline:sha256", {
      bytes: expect.any(Uint8Array)
    });
  });

  it("rejects text/html login responses and refuses to silently fall back to an unannotated transparent overlay canvas when <img> exists", async () => {
    const htmlBytes = new TextEncoder().encode("<!doctype html><html><body>登录</body></html>");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "text/html; charset=utf-8" : null) },
      blob: async () => createFakeBlob(htmlBytes, "text/html")
    });
    vi.stubGlobal("fetch", fetchMock);
    invokeMock.mockRejectedValue(new Error("remote read failed"));

    const overlayCanvas = {
      width: 800,
      height: 600,
      getContext: () => ({
        getImageData: () => ({ data: new Uint8ClampedArray(800 * 600 * 4) })
      }),
      toBlob: vi.fn()
    };

    const image = {
      currentSrc: "https://www.zhixue.com/scan/expired.png",
      src: "https://www.zhixue.com/scan/expired.png",
      dataset: {},
      complete: false,
      naturalWidth: 0,
      naturalHeight: 0,
      getAttribute: () => null,
      parentElement: null,
      ownerDocument: {
        baseURI: "https://www.zhixue.com/webmarking/index.html",
        location: { href: "https://www.zhixue.com/webmarking/index.html" }
      }
    } as unknown as HTMLImageElement;

    const card = {
      ownerDocument: image.ownerDocument,
      querySelector: (sel: string) => (sel === "canvas" ? overlayCanvas : null),
      querySelectorAll: () => []
    } as unknown as HTMLElement;

    await expect(extractAnswerImage({ card, image })).rejects.toThrow("未找到可提取的学生作答图片");
    expect(overlayCanvas.toBlob).not.toHaveBeenCalled();
  });

  it("rejects a completely blank transparent canvas even when no <img> element is present", async () => {
    const blankCanvas = {
      width: 800,
      height: 600,
      getContext: () => ({
        getImageData: () => ({ data: new Uint8ClampedArray(800 * 600 * 4) })
      }),
      toBlob: vi.fn()
    };
    const card = {
      ownerDocument: {
        baseURI: "https://www.zhixue.com/webmarking/index.html",
        location: { href: "https://www.zhixue.com/webmarking/index.html" }
      },
      querySelector: (sel: string) => (sel === "canvas" ? blankCanvas : null),
      querySelectorAll: () => []
    } as unknown as HTMLElement;

    await expect(extractAnswerImage({ card, image: null })).rejects.toThrow("候选答卷画布为空白或尺寸过小");
    expect(blankCanvas.toBlob).not.toHaveBeenCalled();
  });

  it("rejects oversized Content-Length responses and SVG/oversized remote IPC fallback images", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (k: string) => {
          if (k === "content-length") return String(30 * 1024 * 1024);
          if (k === "content-type") return "image/png";
          return null;
        }
      },
      blob: vi.fn()
    });
    vi.stubGlobal("fetch", fetchMock);
    invokeMock.mockResolvedValue({
      dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      mimeType: "image/svg+xml",
      sha256: "c".repeat(64),
      bytes: 12
    });

    const image = {
      currentSrc: "https://www.zhixue.com/scan/huge.png",
      src: "https://www.zhixue.com/scan/huge.png",
      dataset: {},
      complete: false,
      naturalWidth: 0,
      naturalHeight: 0,
      getAttribute: () => null,
      parentElement: null,
      ownerDocument: {
        baseURI: "https://www.zhixue.com/webmarking/index.html",
        location: { href: "https://www.zhixue.com/webmarking/index.html" }
      }
    } as unknown as HTMLImageElement;

    const card = {
      ownerDocument: image.ownerDocument,
      querySelector: () => null,
      querySelectorAll: () => []
    } as unknown as HTMLElement;

    await expect(extractAnswerImage({ card, image })).rejects.toThrow("主进程返回的答卷图片无效");
  });
});
