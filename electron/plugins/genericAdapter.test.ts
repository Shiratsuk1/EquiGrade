import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERIC_ADAPTER_MANIFEST } from "./manifests.js";
import { createGenericAdapter } from "./genericAdapter.js";
import { DEFAULT_GRADING_SELECTORS } from "./selectors.js";
import { extractAnswerImage } from "./imageExtractor.js";

vi.mock("./imageExtractor.js", () => ({ extractAnswerImage: vi.fn() }));

type FakeNode = {
  id?: string;
  max?: string;
  placeholder?: string;
  dataset: Record<string, string>;
  querySelector: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  dispatchEvent: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  matches: ReturnType<typeof vi.fn>;
  click: ReturnType<typeof vi.fn>;
  emitClick: () => void;
  isConnected: boolean;
  value?: string;
};

function node(children: Record<string, FakeNode | null> = {}, dataset: Record<string, string> = {}): FakeNode {
  const listeners: Array<() => void> = [];
  return {
    dataset,
    querySelector: vi.fn((selector: string) => children[selector] ?? null),
    addEventListener: vi.fn((_type: string, listener: () => void) => listeners.push(listener)),
    dispatchEvent: vi.fn(() => true),
    focus: vi.fn(),
    matches: vi.fn(() => false),
    click: vi.fn(),
    emitClick: () => listeners.forEach((listener) => listener()),
    isConnected: true,
    value: ""
  };
}

function installPage({
  card,
  image,
  scoreInput = node(),
  submit = node(),
  next = node()
}: {
  card: FakeNode | null;
  image?: FakeNode | null;
  scoreInput?: FakeNode | null;
  submit?: FakeNode | null;
  next?: FakeNode | null;
}) {
  const documentQuerySelector = vi.fn((selector: string) => {
    if (selector === DEFAULT_GRADING_SELECTORS.answerCard) return card;
    if (selector === DEFAULT_GRADING_SELECTORS.answerImage) return image ?? null;
    if (selector === DEFAULT_GRADING_SELECTORS.scoreInput) return scoreInput;
    if (selector === DEFAULT_GRADING_SELECTORS.submitButton) return submit;
    if (selector === DEFAULT_GRADING_SELECTORS.nextButton) return next;
    return null;
  });
  vi.stubGlobal("document", { querySelector: documentQuerySelector, title: "测试页" });
  const inputProto: Record<string, unknown> = {};
  Object.defineProperty(inputProto, "value", {
    configurable: true,
    set(this: FakeNode, val: string) {
      this.value = val;
    }
  });
  vi.stubGlobal("HTMLInputElement", { prototype: inputProto });
  vi.stubGlobal("Event", class { constructor(readonly type: string, readonly init?: unknown) {} });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  return { documentQuerySelector };
}

function adapter() {
  return createGenericAdapter(GENERIC_ADAPTER_MANIFEST, DEFAULT_GRADING_SELECTORS);
}

afterEach(() => {
  vi.mocked(extractAnswerImage).mockReset();
  vi.unstubAllGlobals();
});

describe("generic adapter answer-page safety", () => {
  it("does not treat a page-wide image as a student answer without an answer card", async () => {
    const unrelatedImage = node();
    const { documentQuerySelector } = installPage({ card: null, image: unrelatedImage });

    const result = await adapter().preflight();

    expect(result.ok).toBe(false);
    expect(result.capabilities.answerImage).toBe(false);
    expect(result.issues).toContain("未找到当前答卷容器");
    expect(documentQuerySelector.mock.calls.some(([selector]) => selector === DEFAULT_GRADING_SELECTORS.answerImage)).toBe(false);
    await expect(adapter().getCurrentAnswer()).rejects.toThrow("未找到当前答卷容器");
  });

  it("does not fall back to a page-wide image when the card has no answer media", async () => {
    const card = node({}, { pageKey: "student-001" });
    const { documentQuerySelector } = installPage({ card, image: node() });

    const result = await adapter().preflight();

    expect(result.ok).toBe(false);
    expect(result.capabilities.answerImage).toBe(false);
    expect(documentQuerySelector.mock.calls.some(([selector]) => selector === DEFAULT_GRADING_SELECTORS.answerImage)).toBe(false);
  });

  it("accepts a normal grading page only when the answer has a stable page key and all controls exist", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image }, { pageKey: "student-001" });
    installPage({ card, image: node() });

    const result = await adapter().preflight();

    expect(result).toEqual({
      ok: true,
      issues: [],
      capabilities: { answerImage: true, scoreInput: true, submit: true, next: true, skip: true },
      pageKey: "student-001"
    });
  });

  it("rejects a card without a stable page key even when its image and controls exist", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image });
    installPage({ card });

    const result = await adapter().preflight();

    expect(result.ok).toBe(false);
    expect(result.issues).toContain("当前答卷缺少稳定页面标识");
    await expect(adapter().getCurrentAnswer()).rejects.toThrow("当前答卷缺少稳定页面标识");
  });

  it("fails the whole preflight when a required grading control is missing", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image }, { pageKey: "student-001" });
    installPage({ card, submit: null });

    const result = await adapter().preflight();

    expect(result.ok).toBe(false);
    expect(result.capabilities).toEqual({ answerImage: true, scoreInput: true, submit: false, next: true, skip: true });
    expect(result.issues).toContain("未找到提交按钮");
  });
});

describe("generic answer selector", () => {
  it("does not contain a bare page-wide img fallback", () => {
    expect(DEFAULT_GRADING_SELECTORS.answerImage).not.toMatch(/(?:^|,\s*)img(?:$|,)/);
  });
});

describe("generic commit target safety", () => {
  it("rejects a next-page action even when the visible page key has not changed", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image }, { pageKey: "student-001" });
    const next = node();
    installPage({ card, image, next });
    vi.mocked(extractAnswerImage).mockResolvedValue({
      dataUrl: "data:image/png;base64,AA==",
      mimeType: "image/png",
      sha256: "a".repeat(64),
      source: "test",
      bytes: 1
    });

    const target = adapter();
    const answer = await target.getCurrentAnswer();
    next.emitClick();

    await expect(target.writeScore({
      score: 1,
      maxScore: 1,
      segments: [],
      expectedPageKey: answer.sourcePageKey,
      expectedPageToken: answer.pageToken,
      expectedImageHash: answer.imageHash
    })).rejects.toThrow("当前答卷实例已经变化");
  });

  it("rejects verifySubmission when no positive submission signal occurs (fixes shadowed currentPageToken)", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image }, { pageKey: "student-001" });
    const submit = node();
    const scoreInput = node();
    installPage({ card, image, submit, scoreInput });

    const target = adapter();
    await target.submitScore({ score: 5, maxScore: 10, segments: [] });

    await expect(target.verifySubmission({ score: 5, maxScore: 10, segments: [] }))
      .rejects.toThrow("网页未确认分数已提交");
  });

  it("confirms verifySubmission when gradingState transitions to submitted", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image }, { pageKey: "student-001" });
    const submit = node();
    submit.click.mockImplementation(() => {
      card.dataset.gradingState = "submitted";
    });
    installPage({ card, image, submit });

    const target = adapter();
    await target.submitScore({ score: 5, maxScore: 10, segments: [] });
    await expect(target.verifySubmission({ score: 5, maxScore: 10, segments: [] })).resolves.toBeUndefined();
  });

  it("rejects 0-score write when input is cleared to empty string or detaches after write", async () => {
    const image = node();
    const card = node({ [DEFAULT_GRADING_SELECTORS.answerImage]: image }, { pageKey: "student-001" });
    const scoreInput = node();
    scoreInput.dispatchEvent.mockImplementation((evt: { type?: string }) => {
      if (evt?.type === "blur") scoreInput.value = "";
      return true;
    });
    installPage({ card, image, scoreInput });

    const target = adapter();
    await expect(target.writeScore({ score: 0, maxScore: 10, segments: [] })).rejects.toThrow("网页分数写入校验失败");

    scoreInput.dispatchEvent.mockImplementation((evt: { type?: string }) => {
      if (evt?.type === "blur") scoreInput.isConnected = false;
      return true;
    });
    await expect(target.writeScore({ score: 5, maxScore: 10, segments: [] })).rejects.toThrow("已从页面卸载");
  });
});
