import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  isEditableElement,
  isPasteEventHandled,
  markPasteEventHandled,
  resolvePastedFiles,
  useWindowFilePaste,
  type UseWindowFilePasteOptions
} from "./clipboardFiles.js";

function makeClipboardData(options: { files?: File[]; text?: string }): DataTransfer {
  const files = options.files ?? [];
  const items = files.map((file) => ({
    kind: "file" as const,
    type: file.type,
    getAsFile: () => file
  }));
  return {
    files: files as unknown as FileList,
    items: items as unknown as DataTransferItemList,
    getData: (format: string) => (format === "text/plain" ? (options.text ?? "") : "")
  } as unknown as DataTransfer;
}

class FakeHTMLElement {
  tagName: string;
  type: string;
  isContentEditable: boolean;
  constructor(tagName: string, options: { type?: string; isContentEditable?: boolean } = {}) {
    this.tagName = tagName.toUpperCase();
    this.type = options.type ?? "";
    this.isContentEditable = Boolean(options.isContentEditable);
  }
}

describe("src clipboardFiles edge cases: editable focus & multi-hook coexistence", () => {
  beforeEach(() => {
    vi.stubGlobal("HTMLElement", FakeHTMLElement);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accurately distinguishes editable text inputs vs non-text inputs and contentEditable", () => {
    expect(isEditableElement(new FakeHTMLElement("INPUT", { type: "text" }) as unknown as EventTarget)).toBe(true);
    expect(isEditableElement(new FakeHTMLElement("INPUT", { type: "search" }) as unknown as EventTarget)).toBe(true);
    expect(isEditableElement(new FakeHTMLElement("TEXTAREA") as unknown as EventTarget)).toBe(true);
    expect(isEditableElement(new FakeHTMLElement("DIV", { isContentEditable: true }) as unknown as EventTarget)).toBe(true);

    expect(isEditableElement(new FakeHTMLElement("INPUT", { type: "checkbox" }) as unknown as EventTarget)).toBe(false);
    expect(isEditableElement(new FakeHTMLElement("INPUT", { type: "button" }) as unknown as EventTarget)).toBe(false);
    expect(isEditableElement(new FakeHTMLElement("INPUT", { type: "file" }) as unknown as EventTarget)).toBe(false);
    expect(isEditableElement(new FakeHTMLElement("DIV") as unknown as EventTarget)).toBe(false);
    expect(isEditableElement(null)).toBe(false);
  });

  it("never intercepts plain text paste inside input/textarea/contentEditable, but accepts pasted image/file even while focused in input", async () => {
    const nativeReader = vi.fn(async () => ({
      files: [{ name: "should-not-read.png", mimeType: "image/png", bytes: new Uint8Array([1]) }],
      rejectedNames: []
    }));

    const textInput = new FakeHTMLElement("INPUT", { type: "text" }) as unknown as EventTarget;
    const textArea = new FakeHTMLElement("TEXTAREA") as unknown as EventTarget;
    const richDiv = new FakeHTMLElement("DIV", { isContentEditable: true }) as unknown as EventTarget;

    for (const target of [textInput, textArea, richDiv]) {
      const textRes = await resolvePastedFiles(makeClipboardData({ text: "   " }), {
        accept: "all",
        target,
        readNativeClipboardFiles: nativeReader
      });
      expect(textRes.files).toEqual([]);
      expect(nativeReader).not.toHaveBeenCalled();
    }

    // Pasting a screenshot image while cursor is inside an <input> must still resolve the image file
    const screenshot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "screenshot.png", { type: "image/png" });
    const imgRes = await resolvePastedFiles(makeClipboardData({ files: [screenshot], text: "" }), {
      accept: "image",
      target: textInput,
      readNativeClipboardFiles: nativeReader
    });
    expect(imgRes.files).toHaveLength(1);
    expect(imgRes.files[0]!.name).toBe("screenshot.png");
    expect(nativeReader).not.toHaveBeenCalled();
  });

  it("does NOT trigger duplicate native clipboard deliveries when two useWindowFilePaste hooks are mounted simultaneously", async () => {
    // Capture registered window paste listeners by mocking window & React useEffect
    const pasteListeners: Array<(e: ClipboardEvent) => void> = [];
    const nativeReader = vi.fn(async () => ({
      files: [{
        name: "2027模拟卷.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04])
      }],
      rejectedNames: []
    }));

    vi.stubGlobal("window", {
      electronHost: { readClipboardFiles: nativeReader },
      addEventListener: (type: string, fn: (e: ClipboardEvent) => void) => {
        if (type === "paste") pasteListeners.push(fn);
      },
      removeEventListener: vi.fn()
    });

    // Directly test hook effect logic via React mock-free mounting simulation:
    // Use a minimal React hook runner by importing react and invoking useEffect synchronously isn't possible in SSR,
    // so verify via an isolated dual-hook harness that mounts two components using renderToStaticMarkup? No, SSR skips useEffect.
    // Let's use vi.doMock("react") in a fresh module load to run useEffect deterministically!
    const effectCallbacks: Array<() => void> = [];
    vi.resetModules();
    vi.doMock("react", async (importOriginal) => {
      const actual = await importOriginal<typeof import("react")>();
      return {
        ...actual,
        useRef: <T,>(initial: T) => ({ current: initial }),
        useEffect: (fn: () => void | (() => void)) => {
          effectCallbacks.push(() => { fn(); });
        }
      };
    });

    const mod = await import("./clipboardFiles.js");
    const onFilesA = vi.fn();
    const onFilesB = vi.fn();
    const onRejectedA = vi.fn();
    const onRejectedB = vi.fn();

    mod.useWindowFilePaste({ enabled: true, accept: "document", onFiles: onFilesA, onRejected: onRejectedA });
    mod.useWindowFilePaste({ enabled: true, accept: "document", onFiles: onFilesB, onRejected: onRejectedB });
    effectCallbacks.forEach((run) => run());

    expect(pasteListeners).toHaveLength(2);

    // Case 1: Native Explorer file paste (empty DOM clipboardData.files and empty text/plain)
    const nativePasteEventObj = {
      clipboardData: makeClipboardData({ files: [], text: "" }),
      target: new FakeHTMLElement("DIV"),
      defaultPrevented: false,
      preventDefault() {
        nativePasteEventObj.defaultPrevented = true;
      }
    };
    const nativePasteEvent = nativePasteEventObj as unknown as ClipboardEvent;

    for (const listener of pasteListeners) {
      listener(nativePasteEvent);
    }
    await new Promise((r) => setTimeout(r, 20));

    // Only ONE hook should handle a single Ctrl+V paste event, never duplicate delivery to both hooks!
    expect(onFilesA.mock.calls.length + onFilesB.mock.calls.length).toBe(1);
    expect(nativeReader).toHaveBeenCalledTimes(1);

    vi.doUnmock("react");
    vi.resetModules();
  });

  it("does NOT swallow a .docx paste in an image-only hook before a co-mounted document hook can receive it", async () => {
    const pasteListeners: Array<(e: ClipboardEvent) => void> = [];
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: (e: ClipboardEvent) => void) => {
        if (type === "paste") pasteListeners.push(fn);
      },
      removeEventListener: vi.fn()
    });

    const effectCallbacks: Array<() => void> = [];
    vi.resetModules();
    vi.doMock("react", async (importOriginal) => {
      const actual = await importOriginal<typeof import("react")>();
      return {
        ...actual,
        useRef: <T,>(initial: T) => ({ current: initial }),
        useEffect: (fn: () => void | (() => void)) => {
          effectCallbacks.push(() => { fn(); });
        }
      };
    });

    const mod = await import("./clipboardFiles.js");
    const onImageFiles = vi.fn();
    const onImageRejected = vi.fn();
    const onDocFiles = vi.fn();
    const onDocRejected = vi.fn();

    // Hook 1 accepts images only; Hook 2 accepts documents
    mod.useWindowFilePaste({ enabled: true, accept: "image", onFiles: onImageFiles, onRejected: onImageRejected });
    mod.useWindowFilePaste({ enabled: true, accept: "document", onFiles: onDocFiles, onRejected: onDocRejected });
    effectCallbacks.forEach((run) => run());

    const docxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "exam.docx", { type: "" });
    const domPasteEventObj = {
      clipboardData: makeClipboardData({ files: [docxFile], text: "" }),
      target: new FakeHTMLElement("DIV"),
      defaultPrevented: false,
      preventDefault() {
        domPasteEventObj.defaultPrevented = true;
      }
    };
    const domPasteEvent = domPasteEventObj as unknown as ClipboardEvent;

    for (const listener of pasteListeners) {
      listener(domPasteEvent);
    }

    // Hook 2 (document) MUST receive the .docx file instead of Hook 1 (image) swallowing it!
    expect(onDocFiles).toHaveBeenCalledTimes(1);
    expect(onDocFiles.mock.calls[0]![0][0].name).toBe("exam.docx");

    vi.doUnmock("react");
    vi.resetModules();
  });

  it("tracks paste event handled state cleanly via markPasteEventHandled", () => {
    const evt = { defaultPrevented: false } as unknown as Event;
    expect(isPasteEventHandled(evt)).toBe(false);
    markPasteEventHandled(evt);
    expect(isPasteEventHandled(evt)).toBe(true);
    // Keep unused imports referenced cleanly
    expect(typeof useWindowFilePaste).toBe("function");
    expect(typeof createElement).toBe("function");
    expect(typeof renderToStaticMarkup).toBe("function");
    const _typeCheck: UseWindowFilePasteOptions | null = null;
    expect(_typeCheck).toBeNull();
  });
});
