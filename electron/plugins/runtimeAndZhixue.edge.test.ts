import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StaleAnswerError } from "./pipelineSafety.js";
import type { SubmissionRecordPayload } from "./runtime.js";

const mockIpcSend = vi.fn();
const mockIpcInvoke = vi.fn(async (..._args: unknown[]) => null);
const mockIpcOn = vi.fn();

vi.mock("electron", () => ({
  ipcRenderer: {
    send: (...args: unknown[]) => mockIpcSend(...args),
    invoke: (...args: unknown[]) => mockIpcInvoke(...args),
    on: (...args: unknown[]) => mockIpcOn(...args)
  }
}));

const mockExtractAnswerImage = vi.fn();
vi.mock("./imageExtractor.js", () => ({
  extractAnswerImage: (...args: unknown[]) => mockExtractAnswerImage(...args)
}));

let createSubmissionRecordQueue: typeof import("./runtime.js").createSubmissionRecordQueue;
let normalizeCalibrationLimit: typeof import("./runtime.js").normalizeCalibrationLimit;
let bootPluginRuntime: typeof import("./runtime.js").bootPluginRuntime;
let createZhixueAdapter: typeof import("./zhixueAdapter.js").createZhixueAdapter;

beforeAll(async () => {
  vi.stubGlobal("window", {
    location: { href: "https://www.zhixue.com/htm-container-web/index.html" },
    setTimeout,
    clearTimeout,
    addEventListener: vi.fn()
  });
  const runtimeMod = await import("./runtime.js");
  createSubmissionRecordQueue = runtimeMod.createSubmissionRecordQueue;
  normalizeCalibrationLimit = runtimeMod.normalizeCalibrationLimit;
  bootPluginRuntime = runtimeMod.bootPluginRuntime;
  const zhixueMod = await import("./zhixueAdapter.js");
  createZhixueAdapter = zhixueMod.createZhixueAdapter;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  mockIpcSend.mockReset();
  mockIpcInvoke.mockReset();
  mockIpcOn.mockReset();
  mockExtractAnswerImage.mockReset();
});

function makePayload(resultId: string): SubmissionRecordPayload {
  return {
    resultId,
    status: "submitted_verified",
    adapterId: "zhixue-grading",
    submittedScore: 10,
    submittedMaxScore: 12,
    pageKey: `zhixue:${resultId}`
  };
}

describe("runtime.ts edge cases", () => {
  it("isolates failing items and throwing onError callbacks inside createSubmissionRecordQueue while draining subsequent items", async () => {
    const delivered: string[] = [];
    const queue = createSubmissionRecordQueue(
      async (payload) => {
        if (payload.resultId === "bad") {
          throw new Error("disk write failed");
        }
        delivered.push(payload.resultId);
      },
      () => {
        throw new Error("telemetry callback crashed");
      }
    );

    void queue.enqueue(makePayload("ok-1"));
    void queue.enqueue(makePayload("bad"));
    void queue.enqueue(makePayload("ok-2"));

    await queue.flush();
    expect(queue.pendingCount()).toBe(0);
    expect(delivered).toEqual(["ok-1", "ok-2"]);
  });

  it("normalizes calibration limit edge inputs (0, negative, NaN, Infinity, floats)", () => {
    expect(normalizeCalibrationLimit(undefined)).toBeUndefined();
    expect(normalizeCalibrationLimit({ pauseAfterCount: 0 })).toBeUndefined();
    expect(normalizeCalibrationLimit({ pauseAfterCount: -3 })).toBeUndefined();
    expect(normalizeCalibrationLimit({ pauseAfterCount: Number.NaN })).toBeUndefined();
    expect(normalizeCalibrationLimit({ pauseAfterCount: Number.POSITIVE_INFINITY })).toBeUndefined();
    expect(normalizeCalibrationLimit({ pauseAfterCount: 0.9 })).toBeUndefined();
    expect(normalizeCalibrationLimit({ pauseAfterCount: 3.8 })).toBe(3);
  });

  it("blocks bootPluginRuntime completely in standalone_commercial compliance mode without registering IPC listeners", () => {
    const originalMode = process.env.HENGZHUN_PRODUCT_MODE;
    process.env.HENGZHUN_PRODUCT_MODE = "standalone_commercial";
    try {
      bootPluginRuntime();
      expect(mockIpcSend).not.toHaveBeenCalled();
      expect(mockIpcOn).not.toHaveBeenCalled();
    } finally {
      if (originalMode === undefined) delete process.env.HENGZHUN_PRODUCT_MODE;
      else process.env.HENGZHUN_PRODUCT_MODE = originalMode;
    }
  });
});

describe("zhixueAdapter edge cases", () => {
  it("rejects writeScore with StaleAnswerError when page image changes or auto-submit is enabled", async () => {
    let currentImgSrc = "https://img.zhixue.com/answer-1.png";
    let autoSubmitEnabled = false;

    const fakeInput = {
      id: "txt_marking_all",
      tagName: "INPUT",
      type: "text",
      value: "",
      disabled: false,
      isConnected: true,
      placeholder: "满分12分",
      title: "",
      className: "",
      parentElement: { textContent: "总分 满分12分" },
      ownerDocument: null as unknown,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ width: 60, height: 28 }),
      dispatchEvent: vi.fn(),
      focus: vi.fn()
    };

    const fakeImage = {
      id: "answer-img",
      tagName: "IMG",
      get currentSrc() { return currentImgSrc; },
      get src() { return currentImgSrc; },
      naturalWidth: 800,
      naturalHeight: 400,
      isConnected: true,
      ownerDocument: null as unknown,
      getBoundingClientRect: () => ({ width: 800, height: 400 }),
      closest: () => null
    };

    const fakeCard = {
      id: "img_containter",
      tagName: "DIV",
      isConnected: true,
      ownerDocument: null as unknown,
      getBoundingClientRect: () => ({ width: 900, height: 500 }),
      querySelector: (sel: string) => (sel.includes("img") ? fakeImage : null),
      querySelectorAll: (sel: string) => (sel.includes("img") ? [fakeImage] : [])
    };

    const fakeAutoSwitch = {
      classList: { contains: (c: string) => c === "is-checked" && autoSubmitEnabled },
      getAttribute: (a: string) => (a === "aria-checked" && autoSubmitEnabled ? "true" : "false"),
      querySelector: () => null
    };

    const fakeDoc = {
      defaultView: {
        getComputedStyle: () => ({ display: "block", visibility: "visible" }),
        HTMLInputElement: { prototype: {} },
        Event: class { constructor(readonly type: string, readonly init?: unknown) {} }
      },
      body: {
        tagName: "BODY",
        textContent: "",
        ownerDocument: null as unknown,
        getBoundingClientRect: () => ({ width: 1200, height: 800 })
      },
      documentElement: {},
      querySelector: (sel: string) => {
        if (sel.includes("#topicImgContent")) return fakeCard;
        if (sel.includes("#img_containter")) return fakeCard;
        if (sel.includes(".scorearea")) return { textContent: "满分12分", contains: (el: unknown) => el === fakeInput };
        if (sel.includes(".auto_choose")) return fakeAutoSwitch;
        if (sel.includes("#currentTopic")) return { textContent: "第16题" };
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel === "iframe") return [];
        if (sel === "input") return [fakeInput];
        if (sel === "img") return [fakeImage];
        if (sel === "a, button") return [];
        return [];
      }
    };
    fakeInput.ownerDocument = fakeDoc;
    fakeImage.ownerDocument = fakeDoc;
    fakeCard.ownerDocument = fakeDoc;
    fakeDoc.body.ownerDocument = fakeDoc;

    vi.stubGlobal("document", fakeDoc);

    mockExtractAnswerImage.mockResolvedValue({
      dataUrl: "data:image/png;base64,AAA",
      sha256: "hash-paper-1",
      mimeType: "image/png",
      bytes: 100,
      source: "img"
    });

    const adapter = createZhixueAdapter();
    const first = await adapter.getCurrentAnswer();
    expect(first.imageHash).toBe("hash-paper-1");

    // 1. Page switches to answer-2.png -> writeScore MUST reject with StaleAnswerError
    currentImgSrc = "https://img.zhixue.com/answer-2.png";
    await expect(
      adapter.writeScore({
        score: 10,
        maxScore: 12,
        segments: [],
        expectedPageKey: first.sourcePageKey,
        expectedPageToken: first.pageToken,
        expectedImageHash: first.imageHash
      })
    ).rejects.toThrow(StaleAnswerError);
    expect(fakeInput.value).toBe("");

    // 2. Switch back to answer-1, enable auto-submit -> writeScore MUST refuse to write
    currentImgSrc = "https://img.zhixue.com/answer-1.png";
    autoSubmitEnabled = true;
    await expect(
      adapter.writeScore({
        score: 10,
        maxScore: 12,
        segments: [],
        expectedPageKey: first.sourcePageKey,
        expectedPageToken: first.pageToken,
        expectedImageHash: first.imageHash
      })
    ).rejects.toThrow(/自动提交已开启/);
    expect(fakeInput.value).toBe("");
  });
});
