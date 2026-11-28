import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CohortAnalyticsPayload } from "../../shared/types.js";
import { subscribeAuthorizedSse } from "../api.js";
import { PhysicsDiagramStage } from "./physicsDiagrams/PhysicsDiagramStage.js";
import { getPhysicsDiagramTemplate, matchPhysicsDiagramTemplate, PHYSICS_DIAGRAM_TEMPLATES } from "./physicsDiagrams/registry.js";
import { buildSideBySideContrastCases, SideBySideContrastBoard } from "./SideBySideContrastBoard.js";
import { createMotion } from "./swingBeltFlight.js";
import { SwingBeltFlightAnimation } from "./SwingBeltFlightAnimation.js";

function extractSvgViewBoxes(html: string): string[] {
  const matches = [...html.matchAll(/<svg[^>]*viewBox="([^"]+)"/g)];
  return matches.map((m) => m[1]!);
}

describe("Physics dynamic diagram templates extreme edge cases", () => {
  it("handles NaN, Infinity, negative, zero, and completely missing params across all 5 templates without NaN/Infinity leakage", () => {
    for (const tpl of PHYSICS_DIAGRAM_TEMPLATES) {
      const nanParams: Record<string, number> = {};
      const negInfParams: Record<string, number> = {};
      const posInfParams: Record<string, number> = {};
      const zeroParams: Record<string, number> = {};
      const hugeNegParams: Record<string, number> = {};

      for (const spec of tpl.params) {
        nanParams[spec.key] = Number.NaN;
        negInfParams[spec.key] = Number.NEGATIVE_INFINITY;
        posInfParams[spec.key] = Number.POSITIVE_INFINITY;
        zeroParams[spec.key] = 0;
        hugeNegParams[spec.key] = -999999;
      }

      for (const raw of [{}, nanParams, negInfParams, posInfParams, zeroParams, hugeNegParams]) {
        const sim = tpl.solve(raw);
        expect(Number.isFinite(sim.totalTime)).toBe(true);
        expect(sim.totalTime).toBeGreaterThan(0);

        for (const t of [Number.NaN, Number.NEGATIVE_INFINITY, -100, 0, sim.totalTime * 0.5, sim.totalTime, sim.totalTime * 100, Number.POSITIVE_INFINITY]) {
          const readouts = sim.readoutsAt(t);
          expect(readouts.length).toBeGreaterThan(0);
          for (const item of readouts) {
            expect(item.value).not.toContain("NaN");
            expect(item.value).not.toContain("Infinity");
            expect(item.detail).not.toContain("NaN");
          }
          const phase = sim.phaseAt(t);
          expect(phase.phaseLabel.length).toBeGreaterThan(0);
          expect(phase.formula).not.toContain("NaN");
        }
      }
    }
  });

  it("renders all 5 templates + unknown template fallback cleanly via SSR with valid SVG viewBox attributes", () => {
    const ids = [...PHYSICS_DIAGRAM_TEMPLATES.map((t) => t.id), "nonexistent-template" as unknown as "conveyor-belt"];
    for (const id of ids) {
      const html = renderToStaticMarkup(createElement(PhysicsDiagramStage, { initialTemplateId: id }));
      expect(html).not.toContain("NaN");
      expect(html).not.toContain("Infinity");
      const viewBoxes = extractSvgViewBoxes(html);
      expect(viewBoxes.length).toBeGreaterThan(0);
      for (const vb of viewBoxes) {
        const nums = vb.trim().split(/\s+/).map(Number);
        expect(nums).toHaveLength(4);
        expect(nums.every((n) => Number.isFinite(n))).toBe(true);
        expect(nums[2]!).toBeGreaterThan(0);
        expect(nums[3]!).toBeGreaterThan(0);
      }
    }

    const legacyHtml = renderToStaticMarkup(createElement(SwingBeltFlightAnimation, {}));
    expect(legacyHtml).not.toContain("NaN");
    for (const vb of extractSvgViewBoxes(legacyHtml)) {
      const nums = vb.trim().split(/\s+/).map(Number);
      expect(nums).toHaveLength(4);
      expect(nums[2]!).toBeGreaterThan(0);
      expect(nums[3]!).toBeGreaterThan(0);
    }

    expect(matchPhysicsDiagramTemplate({}).templateId).toBe("conveyor-belt");
    expect(getPhysicsDiagramTemplate("conveyor-belt").id).toBe("conveyor-belt");
  });

  it("swingBeltFlight createMotion handles extreme beltSpeed (0, negative, NaN) and negative time safely without Infinity/NaN", () => {
    for (const speed of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const motion = createMotion(speed);
      expect(Number.isFinite(motion.totalTime)).toBe(true);
      expect(Number.isFinite(motion.exitSpeed)).toBe(true);
      expect(Number.isFinite(motion.landingEnergy)).toBe(true);

      for (const t of [-1, Number.NaN, 0, motion.totalTime, motion.totalTime + 10]) {
        const st = motion.stateAt(t);
        expect(Number.isFinite(st.x)).toBe(true);
        expect(Number.isFinite(st.y)).toBe(true);
        expect(Number.isFinite(st.speed)).toBe(true);
      }
    }
  });
});

describe("SideBySideContrastBoard extreme edge cases", () => {
  it("handles null, 0 samples, ultra-long tags, missing fields, and non-standard anonymousCode safely", () => {
    expect(buildSideBySideContrastCases(null)).toEqual([]);

    const emptyPayload = {
      templateId: "tpl-empty",
      l1: {
        sampleCount: 0,
        subquestions: []
      }
    } as unknown as CohortAnalyticsPayload;
    expect(buildSideBySideContrastCases(emptyPayload)).toEqual([]);

    const ultraLongTag = "动量守恒与能量守恒综合巧解".repeat(30);
    const edgePayload = {
      templateId: "tpl-edge",
      l1: {
        sampleCount: 1,
        subquestions: [
          {
            subquestionId: "q1",
            title: "第(1)问",
            maxScore: 6,
            scoreRate: Number.NaN,
            evaluatedSampleCount: 0,
            referenceAnswers: ["2m/s"],
            points: [],
            topWrongClusters: [
              {
                key: "w1",
                displayExpression: "4m/s",
                category: "formula_or_concept",
                count: 1,
                shareOfWrong: Number.NaN,
                shareOfCohort: Number.NaN,
                samples: [
                  {
                    recordId: "r-wrong",
                    anonymousCode: "张三_泄漏姓名",
                    score: 0,
                    maxScore: 6,
                    observedExpression: "4m/s",
                    cropUrl: ""
                  }
                ]
              }
            ],
            wrongProcessClusters: [],
            solutionApproaches: [
              {
                approachKey: "alt-1",
                label: ultraLongTag,
                isAlternative: true,
                highlight: ultraLongTag,
                count: 1,
                shareOfFullScore: 1,
                samples: [
                  {
                    recordId: "r-right",
                    anonymousCode: "样本 #001",
                    score: 6,
                    maxScore: 6,
                    observedExpression: "2m/s",
                    cropUrl: ""
                  }
                ]
              }
            ],
            exemplarSamples: []
          }
        ]
      },
      l2: null
    } as unknown as CohortAnalyticsPayload;

    const cases = buildSideBySideContrastCases(edgePayload);
    expect(cases).toHaveLength(1);
    // Must sanitize non-standard student name to "匿名样本"
    expect(cases[0]!.wrongSide?.sample.anonymousCode).toBe("匿名样本");
    expect(cases[0]!.rightSide?.sample.anonymousCode).toBe("样本 #001");

    // SSR render with edge cases and out-of-bounds initialIndex must not crash or leak NaN
    const html = renderToStaticMarkup(
      createElement(SideBySideContrastBoard, {
        templateTitle: "测试大题",
        cases,
        initialIndex: 99,
        onClose: () => undefined
      })
    );
    expect(html).not.toContain("张三_泄漏姓名");
    expect(html).not.toContain("NaN%");
  });
});

describe("subscribeAuthorizedSse client SSE edge cases", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores malformed JSON frames, handles CRLF + multi-line + chunk-split frames, and reports mid-stream disconnect", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      ": keepalive comment\r\n\r\n",
      "data: {broken-json\r\n\r\n",
      "data: {\"kind\":\"entry\",",
      "\"seq\":1}\r\n\r\n",
      "data: {\"kind\":\"multi\"}\n\n"
    ];
    let idx = 0;

    vi.stubGlobal("window", { electronHost: { apiToken: "tok-123" } });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("X-Hengzhun-Token")).toBe("tok-123");
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (idx < chunks.length) {
            controller.enqueue(encoder.encode(chunks[idx++]!));
          } else {
            controller.close();
          }
        }
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }));

    const received: unknown[] = [];
    let opened = false;
    let disconnectError: Error | null = null;

    await new Promise<void>((resolve) => {
      subscribeAuthorizedSse<Record<string, unknown>>("/api/logs/stream", {
        onOpen: () => { opened = true; },
        onMessage: (payload) => { received.push(payload); },
        onError: (err) => {
          disconnectError = err;
          resolve();
        }
      });
    });

    expect(opened).toBe(true);
    expect(received).toEqual([
      { kind: "entry", seq: 1 },
      { kind: "multi" }
    ]);
    expect(disconnectError).toBeInstanceOf(Error);
    expect((disconnectError as unknown as Error).message).toContain("已断开");
  });

  it("cancels cleanly on unsubscribe without firing onError or processing late chunks", async () => {
    const encoder = new TextEncoder();
    let aborted = false;
    let pushChunk: ((text: string) => void) | undefined;

    vi.stubGlobal("window", {});
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => { aborted = true; });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          pushChunk = (text: string) => {
            try { controller.enqueue(encoder.encode(text)); } catch { /* closed */ }
          };
          init?.signal?.addEventListener("abort", () => {
            try { controller.error(new DOMException("Aborted", "AbortError")); } catch { /* closed */ }
          });
        }
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }));

    const onMessage = vi.fn();
    const onError = vi.fn();
    let openedResolve!: () => void;
    const openedPromise = new Promise<void>((r) => { openedResolve = r; });

    const unsubscribe = subscribeAuthorizedSse("/api/logs/stream", {
      onOpen: () => openedResolve(),
      onMessage,
      onError
    });

    await openedPromise;
    unsubscribe();
    pushChunk?.("data: {\"late\":true}\n\n");
    await new Promise((r) => setTimeout(r, 20));

    expect(aborted).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });
});
