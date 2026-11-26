import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rubric } from "../../shared/types.js";
import type { AnalyticsTemplateSnapshot } from "../historyStore.js";

const mockGetTemplateForAnalytics = vi.fn();
const mockReadCachedL2Briefing = vi.fn();
const mockReadBatchCustomNames = vi.fn();

vi.mock("../historyStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../historyStore.js")>();
  return {
    ...actual,
    getTemplateForAnalytics: (...args: unknown[]) => mockGetTemplateForAnalytics(...args)
  };
});

vi.mock("../learningAnalytics.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../learningAnalytics.js")>();
  return {
    ...actual,
    readCachedL2Briefing: (...args: unknown[]) => mockReadCachedL2Briefing(...args),
    readBatchCustomNames: (...args: unknown[]) => mockReadBatchCustomNames(...args)
  };
});

import { registerReportRoutes } from "./reportRoutes.js";

function sampleRubric(): Rubric {
  return {
    title: "动量守恒碰撞题",
    recognizedQuestionText: "两滑块发生完全非弹性碰撞。",
    version: 1,
    status: "saved",
    questionType: "large",
    totalScore: 6,
    warnings: [],
    subquestions: [
      {
        id: "sub_1",
        title: "(1) 碰后共同速度",
        maxScore: 6,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "2\\text{ m/s}" }],
        scorePoints: [
          { id: "pt_1", title: "动量守恒方程", description: "", score: 6, type: "formula", expected: "m_1 v_0 = (m_1+m_2)v" }
        ],
        deductions: []
      }
    ]
  };
}

function sampleSnapshot(): AnalyticsTemplateSnapshot {
  return {
    id: "tpl-route-test",
    title: "动量守恒碰撞题",
    builtIn: false,
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T01:00:00.000Z",
    questionText: "题目",
    referenceText: "参考",
    rubric: sampleRubric(),
    records: [
      {
        id: "rec-route-1",
        createdAt: "2026-11-26T00:30:00.000Z",
        answerImageUrl: "/api/history-assets/tpl-route-test/rec-route-1.png",
        result: {
          id: "res-route-1",
          studentId: "陈志远_20269991",
          fileName: "陈志远_20269991.png",
          score: 2,
          maxScore: 6,
          status: "completed",
          reviewReasons: [],
          evidence: { lines: [], finalAnswers: [], ambiguities: [] },
          subquestions: [
            {
              id: "sub_1",
              title: "(1) 碰后共同速度",
              score: 2,
              maxScore: 6,
              finalAnswerStatus: "incorrect",
              studentFinalAnswer: "4 m/s",
              decisions: [
                {
                  subquestionId: "sub_1",
                  pointId: "pt_1",
                  status: "not_satisfied",
                  evidenceLineIds: [],
                  evidenceQuote: "m_1 v_0 = m_2 v",
                  reason: "漏计总质量",
                  confidence: 0.9,
                  requiresReview: false,
                  awardedScore: 2,
                  maxScore: 6
                }
              ],
              deductions: []
            }
          ],
          metrics: { ruleCoverage: 1, evidenceTraceability: 1, autoDecisionRate: 1, ambiguityRate: 0, durationMs: 500 },
          modelName: "test-model",
          rubricVersion: 1
        }
      }
    ]
  };
}

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  registerReportRoutes(app);
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

afterEach(() => {
  mockGetTemplateForAnalytics.mockReset();
  mockReadCachedL2Briefing.mockReset();
  mockReadBatchCustomNames.mockReset();
});

describe("reportRoutes HTTP endpoints", () => {
  it("returns 404 when template does not exist", async () => {
    mockGetTemplateForAnalytics.mockResolvedValue(null);
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/templates/missing-id/reports/student-diagnosis`);
      expect(res.status).toBe(404);
    });
  });

  it("serves student diagnosis records list, downloadable diagnosis HTML, and anonymous class deck HTML", async () => {
    mockGetTemplateForAnalytics.mockResolvedValue({
      revision: "rev-1",
      template: sampleSnapshot()
    });
    mockReadCachedL2Briefing.mockResolvedValue(null);
    mockReadBatchCustomNames.mockResolvedValue({});

    await withServer(async (baseUrl) => {
      const listRes = await fetch(`${baseUrl}/api/templates/tpl-route-test/reports/student-diagnosis/records`);
      expect(listRes.status).toBe(200);
      const listJson = await listRes.json() as { totalRecords: number; records: Array<{ recordId: string; score: number }> };
      expect(listJson.totalRecords).toBe(1);
      expect(listJson.records[0]?.recordId).toBe("rec-route-1");
      expect(listJson.records[0]?.score).toBe(2);

      const diagRes = await fetch(
        `${baseUrl}/api/templates/tpl-route-test/reports/student-diagnosis?institutionName=${encodeURIComponent("启航理科")}&className=${encodeURIComponent("高三2班")}&download=1`
      );
      expect(diagRes.status).toBe(200);
      expect(diagRes.headers.get("content-type")).toContain("text/html");
      expect(diagRes.headers.get("content-disposition")).toContain("attachment;");
      expect(diagRes.headers.get("x-content-type-options")).toBe("nosniff");
      const diagHtml = await diagRes.text();
      expect(diagHtml).toContain("启航理科");
      expect(diagHtml).toContain("高三2班");
      expect(diagHtml).toContain("陈志远_20269991");

      const deckRes = await fetch(
        `${baseUrl}/api/templates/tpl-route-test/reports/class-misconception-deck?download=1`
      );
      expect(deckRes.status).toBe(200);
      expect(deckRes.headers.get("content-type")).toContain("text/html");
      expect(deckRes.headers.get("content-disposition")).toContain("attachment;");
      const deckHtml = await deckRes.text();
      expect(deckHtml).toContain('data-deck-anonymous="true"');
      expect(deckHtml).not.toContain("陈志远");
      expect(deckHtml).not.toContain("20269991");
    });
  });
});
