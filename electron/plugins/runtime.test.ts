import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SubmissionRecordPayload } from "./runtime.js";

vi.mock("electron", () => ({
  ipcRenderer: {
    send: vi.fn(),
    invoke: vi.fn(async () => null),
    on: vi.fn()
  }
}));

let createSubmissionRecordQueue: typeof import("./runtime.js").createSubmissionRecordQueue;

beforeAll(async () => {
  vi.stubGlobal("window", {
    location: { href: "https://www.zhixue.com/htm-container-web/index.html" },
    setTimeout,
    clearTimeout,
    addEventListener: vi.fn()
  });
  const mod = await import("./runtime.js");
  createSubmissionRecordQueue = mod.createSubmissionRecordQueue;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function makePayload(resultId: string, status: SubmissionRecordPayload["status"] = "submitted_verified"): SubmissionRecordPayload {
  return {
    resultId,
    status,
    adapterId: "zhixue-grading",
    submittedScore: 12,
    submittedMaxScore: 18,
    pageKey: `zhixue:${resultId}`
  };
}

describe("createSubmissionRecordQueue", () => {
  it("dispatches records asynchronously in strict FIFO order without blocking callers", async () => {
    const started: string[] = [];
    const finished: string[] = [];
    const gates = new Map<string, () => void>();

    const queue = createSubmissionRecordQueue(async (payload) => {
      started.push(payload.resultId);
      await new Promise<void>((resolve) => {
        gates.set(payload.resultId, resolve);
      });
      finished.push(payload.resultId);
    });

    const p1 = queue.enqueue(makePayload("r1"));
    const p2 = queue.enqueue(makePayload("r2"));
    const p3 = queue.enqueue(makePayload("r3", "submit_uncertain"));

    expect(queue.pendingCount()).toBe(3);

    // Let microtask start r1; r2 must NOT start until r1 completes.
    await Promise.resolve();
    expect(started).toEqual(["r1"]);
    expect(finished).toEqual([]);

    gates.get("r1")!();
    await p1;
    await Promise.resolve();
    expect(started).toEqual(["r1", "r2"]);
    expect(finished).toEqual(["r1"]);
    expect(queue.pendingCount()).toBe(2);

    gates.get("r2")!();
    await p2;
    await Promise.resolve();
    expect(started).toEqual(["r1", "r2", "r3"]);
    expect(finished).toEqual(["r1", "r2"]);

    let flushed = false;
    const flushPromise = queue.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);

    gates.get("r3")!();
    await Promise.all([p3, flushPromise]);
    expect(flushed).toBe(true);
    expect(finished).toEqual(["r1", "r2", "r3"]);
    expect(queue.pendingCount()).toBe(0);
  });

  it("isolates individual record failures, reports via onError, and drains subsequent items", async () => {
    const delivered: string[] = [];
    const errors: Array<{ resultId: string; message: string }> = [];

    const queue = createSubmissionRecordQueue(
      async (payload) => {
        if (payload.resultId === "r2") {
          throw new Error("disk busy");
        }
        delivered.push(payload.resultId);
      },
      (payload, error) => {
        errors.push({
          resultId: payload.resultId,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    );

    void queue.enqueue(makePayload("r1"));
    void queue.enqueue(makePayload("r2"));
    void queue.enqueue(makePayload("r3"));

    await queue.flush();

    expect(delivered).toEqual(["r1", "r3"]);
    expect(errors).toEqual([{ resultId: "r2", message: "disk busy" }]);
    expect(queue.pendingCount()).toBe(0);
  });
});
