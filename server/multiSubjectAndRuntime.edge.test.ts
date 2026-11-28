import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SUBJECT_ID,
  getSubjectPack,
  isSubjectId,
  listSubjectPacks,
  normalizeGradingParadigm,
  resolveRubricProfile,
  SUBJECT_IDS,
  type SubjectId
} from "../shared/subjectPacks.js";
import type { AnswerEvidence, Rubric } from "../shared/types.js";
import {
  callAgyAcpStructuredAttempt,
  resolveAgyAcpModelId,
  setAgyAcpSpawnerForTests,
  shutdownAgyAcpDaemon,
  type AgyAcpChildProcess
} from "./agyAcpClient.js";
import { calculateGrade } from "./gradingEngine.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "./historyStore.js";
import {
  buildBatchSliceContext,
  classifyFullScoreSolutionApproach,
  clusterRecordsIntoNaturalBatches,
  computeCohortAnalyticsL1
} from "./learningAnalytics.js";
import { parseChemistryEquation, verifyChemistryEquation } from "./nextgenGrading/chemistryVerifier.js";
import {
  compareIntervalUnions,
  evaluateMathScalar,
  parseMathIntervalUnion,
  verifyMathExpressionAgainstRules
} from "./nextgenGrading/mathExpressionVerifier.js";
import {
  clearActiveModelStreamsForTests,
  getActiveModelStreams,
  getSystemLogStreamListenerCount,
  publishModelStreamTelemetry,
  serveSystemLogSse
} from "./systemLog.js";

function makeBaseEvidence(): AnswerEvidence {
  return {
    lines: [
      { id: "l1", text: "作答步骤1", latex: "F=ma", status: "active", confidence: 0.95, region: [10, 10, 200, 50] },
      { id: "l2", text: "最终答案", latex: "10", status: "active", confidence: 0.95, region: [10, 60, 200, 100] }
    ],
    finalAnswers: [{ subquestionId: "q1", lineId: "l2", expression: "10", confidence: 0.95 }],
    ambiguities: []
  };
}

describe("Multi-subject core foundation edge cases (9 subjects + fallback + aggregations + verifiers)", () => {
  it("supports switching across all 9 subjects and falls back safely to physics for unknown/empty subjects", () => {
    expect(SUBJECT_IDS).toHaveLength(9);
    const packs = listSubjectPacks();
    expect(packs).toHaveLength(9);
    for (const id of SUBJECT_IDS) {
      expect(isSubjectId(id)).toBe(true);
      const pack = getSubjectPack(id);
      expect(pack.id).toBe(id);
      expect(pack.supportedParadigms.length).toBeGreaterThan(0);
      const smallProfile = resolveRubricProfile({ questionType: "small", subject: id });
      const largeProfile = resolveRubricProfile({ questionType: "large", subject: id });
      expect(smallProfile.subject).toBe(id);
      expect(largeProfile.subject).toBe(id);
      expect(smallProfile.isExplicitMultiSubject).toBe(true);
    }

    // Unknown subject fallback
    expect(isSubjectId("astronomy")).toBe(false);
    expect(isSubjectId("")).toBe(false);
    expect(isSubjectId(null)).toBe(false);
    expect(getSubjectPack("astronomy" as unknown as SubjectId).id).toBe(DEFAULT_SUBJECT_ID);
    expect(getSubjectPack(undefined).id).toBe(DEFAULT_SUBJECT_ID);

    const unknownProfile = resolveRubricProfile({
      questionType: "large",
      subject: "unknown_subject" as unknown as SubjectId
    });
    expect(unknownProfile.subject).toBe("physics");

    // Paradigm alias normalization & invalid input
    expect(normalizeGradingParadigm("rubric_keypoint")).toBe("point_matching");
    expect(normalizeGradingParadigm("holistic_banded")).toBe("rubric_band_essay");
    expect(normalizeGradingParadigm("  atomic_blank  ")).toBe("atomic_blank");
    expect(normalizeGradingParadigm("invalid_paradigm")).toBeUndefined();
    expect(normalizeGradingParadigm(123)).toBeUndefined();
  });

  it("enforces any_k_cap and best_of_paths scoring aggregation edge cases and forbids full-credit shortcut on process_required / band_matrix", () => {
    const evidence = makeBaseEvidence();

    // any_k_cap with pointCapCount = 2 out of 4 satisfied points (scores 3, 2, 2, 1), maxScore = 4
    const anyKRubric: Rubric = {
      title: "生物机理简答",
      recognizedQuestionText: "简述生物机理",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "biology",
      gradingParadigm: "point_matching",
      totalScore: 4,
      warnings: [],
      subquestions: [{
        id: "q1",
        title: "第(1)问",
        maxScore: 4,
        finalAnswerPolicy: "full_credit", // Even if marked full_credit, point_matching + any_k_cap MUST forbid shortcut!
        scoringAggregation: "any_k_cap",
        pointCapCount: 2,
        finalAnswers: [{ expression: "10" }],
        scorePoints: [
          { id: "p1", title: "点1", description: "d1", score: 3, type: "text", pointKind: "keypoint", expected: "a" },
          { id: "p2", title: "点2", description: "d2", score: 2, type: "text", pointKind: "keypoint", expected: "b" },
          { id: "p3", title: "点3", description: "d3", score: 2, type: "text", pointKind: "keypoint", expected: "c" },
          { id: "p4", title: "点4", description: "d4", score: 1, type: "text", pointKind: "keypoint", expected: "d" }
        ],
        deductions: []
      }]
    };

    const anyKRes = calculateGrade({
      id: "g-anyk",
      studentId: "s1",
      fileName: "a.png",
      rubric: anyKRubric,
      evidence,
      finalAnswerJudgements: [{ subquestionId: "q1", status: "correct", evidenceLineIds: ["l2"], studentAnswer: "10", referenceAnswer: "10", reason: "ok", confidence: 0.9 }],
      decisions: [
        { subquestionId: "q1", pointId: "p1", status: "satisfied", evidenceLineIds: ["l1"], evidenceQuote: "a", reason: "ok", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "p2", status: "satisfied", evidenceLineIds: ["l1"], evidenceQuote: "b", reason: "ok", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "p3", status: "satisfied", evidenceLineIds: ["l1"], evidenceQuote: "c", reason: "ok", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "p4", status: "not_satisfied", evidenceLineIds: ["l1"], evidenceQuote: "", reason: "no", confidence: 0.9, requiresReview: false }
      ],
      modelName: "test",
      durationMs: 10
    });
    // Cap at maxScore 4, p3 capped by any_k_rule
    expect(anyKRes.score).toBe(4);
    expect(anyKRes.subquestions[0]!.decisions.find((d) => d.pointId === "p3")?.scoringDisposition).toBe("capped_by_any_k_rule");

    // best_of_paths with process_required (e.g. math proof): final answer "correct" MUST NOT grant full credit!
    const bestPathRubric: Rubric = {
      title: "数学证明题",
      recognizedQuestionText: "证明题干",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "math",
      gradingParadigm: "stepwise_derivation",
      totalScore: 10,
      warnings: [],
      subquestions: [{
        id: "q1",
        title: "第(1)问",
        maxScore: 10,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "best_of_paths",
        alternativePaths: [
          { pathId: "geo", title: "几何法", scorePointIds: ["g1", "g2"] },
          { pathId: "vec", title: "向量法", scorePointIds: ["v1", "v2"] }
        ],
        finalAnswers: [{ expression: "得证" }],
        scorePoints: [
          { id: "shared", title: "建系/前提", description: "s", score: 2, type: "formula", expected: "s" },
          { id: "g1", title: "几何1", description: "g1", score: 4, type: "formula", expected: "g1" },
          { id: "g2", title: "几何2", description: "g2", score: 4, type: "formula", expected: "g2" },
          { id: "v1", title: "向量1", description: "v1", score: 3, type: "formula", expected: "v1" },
          { id: "v2", title: "向量2", description: "v2", score: 5, type: "formula", expected: "v2" }
        ],
        deductions: []
      }]
    };

    const bestPathRes = calculateGrade({
      id: "g-path",
      studentId: "s2",
      fileName: "b.png",
      rubric: bestPathRubric,
      evidence,
      finalAnswerJudgements: [{ subquestionId: "q1", status: "correct", evidenceLineIds: ["l2"], studentAnswer: "得证", referenceAnswer: "得证", reason: "copied", confidence: 0.9 }],
      decisions: [
        { subquestionId: "q1", pointId: "shared", status: "satisfied", evidenceLineIds: ["l1"], evidenceQuote: "s", reason: "ok", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "g1", status: "satisfied", evidenceLineIds: ["l1"], evidenceQuote: "g1", reason: "ok", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "g2", status: "not_satisfied", evidenceLineIds: ["l1"], evidenceQuote: "", reason: "no", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "v1", status: "satisfied", evidenceLineIds: ["l1"], evidenceQuote: "v1", reason: "ok", confidence: 0.9, requiresReview: false },
        { subquestionId: "q1", pointId: "v2", status: "not_satisfied", evidenceLineIds: ["l1"], evidenceQuote: "", reason: "no", confidence: 0.9, requiresReview: false }
      ],
      modelName: "test",
      durationMs: 10
    });
    // Must take shared(2) + best(geo=4 vs vec=3) = 6, NOT 10 (no full-credit shortcut) and NOT 9 (no cross-path mixing)
    expect(bestPathRes.score).toBe(6);
    expect(bestPathRes.subquestions[0]!.decisions.find((d) => d.pointId === "v1")?.scoringDisposition).toBe("not_selected_alternative_path");
  });

  it("handles chemistryVerifier & mathExpressionVerifier extreme/malformed inputs safely", () => {
    expect(parseChemistryEquation("")).toBeNull();
    expect(parseChemistryEquation("no arrow here")).toBeNull();
    expect(parseChemistryEquation("Xx2 + O2 -> XxO")).toBeNull();

    // Unbalanced atoms
    const unbalanced = verifyChemistryEquation("H2 + O2 -> H2O", "2H2 + O2 -> 2H2O");
    expect(unbalanced.status).toBe("contradictory");
    expect(unbalanced.atomsBalanced).toBe(false);

    // Reversible vs irreversible mismatch
    const revMismatch = verifyChemistryEquation("CH3COOH -> CH3COO- + H+", "CH3COOH <=> CH3COO- + H+");
    expect(revMismatch.status).toBe("contradictory");

    // Math intervals & scalars
    expect(evaluateMathScalar("")).toBeNull();
    expect(evaluateMathScalar("\\infty")).toBe(Infinity);
    expect(evaluateMathScalar("-\\infty")).toBe(-Infinity);
    expect(parseMathIntervalUnion("[5, 1]")).toBeNull(); // inverted
    expect(parseMathIntervalUnion("(2, 2)")).toBeNull(); // empty open degenerate
    expect(parseMathIntervalUnion("[2, 2]")).not.toBeNull(); // single point closed

    const openVsClosed = compareIntervalUnions(
      parseMathIntervalUnion("(1, 3)")!,
      parseMathIntervalUnion("[1, 3]")!
    );
    expect(openVsClosed.equal).toBe(false);

    const malformedRuleCheck = verifyMathExpressionAgainstRules("", [{ expression: "[1, 3]" }]);
    expect(malformedRuleCheck.status).toBe("no_match");
  });
});

describe("Solution approach tags & parallel class batch slicing edge cases", () => {
  function makeTemplate(records: AnalyticsTemplateRecordSnapshot[]): AnalyticsTemplateSnapshot {
    return {
      id: "tpl-edge-analytics",
      title: "高三物理测试大题",
      questionText: "求物块加速度与位移",
      referenceText: "a = 2 m/s^2",
      rubric: {
        title: "高三物理测试大题",
        version: 1,
        status: "saved",
        questionType: "large",
        totalScore: 10,
        warnings: [],
        subquestions: [{
          id: "q1",
          title: "第(1)问",
          maxScore: 10,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "2" }],
          scorePoints: [{ id: "p1", title: "牛顿第二定律", description: "F=ma", score: 10, type: "formula", expected: "F=ma" }],
          deductions: []
        }]
      },
      records
    } as unknown as AnalyticsTemplateSnapshot;
  }

  it("handles 0 samples, single class, invalid createdAt, NaN gapMinutes, and ultra-long approach tag cleanly", () => {
    const emptyTpl = makeTemplate([]);
    const emptyL1 = computeCohortAnalyticsL1(emptyTpl, "rev-0");
    expect(emptyL1.sampleCount).toBe(0);
    expect(emptyL1.meanScore).toBe(0);
    expect(emptyL1.stdDev).toBe(0);

    const emptyBatch = buildBatchSliceContext({ template: emptyTpl, gapMinutes: Number.NaN });
    expect(emptyBatch.context.batches).toEqual([]);
    expect(emptyBatch.selectedRecords).toEqual([]);

    const rec = {
      id: "rec-1",
      createdAt: "not-a-valid-iso-date",
      status: "completed",
      result: {
        id: "rec-1",
        score: 10,
        maxScore: 10,
        status: "graded",
        requiresReview: false,
        reviewReasons: [],
        subquestions: [{
          id: "q1",
          title: "第(1)问",
          score: 10,
          maxScore: 10,
          finalAnswerStatus: "correct",
          studentFinalAnswer: "2",
          finalAnswerEvidenceLineIds: [],
          solutionApproachTag: "超长解法标签".repeat(100),
          decisions: []
        }]
      }
    } as unknown as AnalyticsTemplateRecordSnapshot;

    const clusters = clusterRecordsIntoNaturalBatches([rec], -10);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.defaultLabel).toContain("未知时段");

    const singleTpl = makeTemplate([rec]);
    const singleBatch = buildBatchSliceContext({ template: singleTpl, selectedBatchIds: ["nonexistent-batch"] });
    // Invalid selectedBatchIds falls back to all selected
    expect(singleBatch.isSubsetSlice).toBe(false);
    expect(singleBatch.selectedRecords).toHaveLength(1);

    const approach = classifyFullScoreSolutionApproach({
      rec,
      sqRes: rec.result.subquestions[0]!,
      sqRubric: singleTpl.rubric.subquestions[0]!,
      questionType: "large"
    });
    expect(approach.label.length).toBeGreaterThan(0);
    expect(approach.label.length).toBeLessThanOrEqual(40);
  });
});

describe("Server SSE telemetry (serveSystemLogSse & publishModelStreamTelemetry) edge cases", () => {
  afterEach(() => {
    clearActiveModelStreamsForTests();
  });

  it("cleans up listeners idempotently on disconnect or write error without leaking subscribers", () => {
    const beforeCount = getSystemLogStreamListenerCount();
    const req = new EventEmitter();
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      status: vi.fn(),
      setHeader: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(() => true)
    });

    const cleanup = serveSystemLogSse(req, res, Number.NaN);
    expect(getSystemLogStreamListenerCount()).toBe(beforeCount + 1);

    // Emit multiple teardown signals + manual cleanup: must remain idempotent
    req.emit("close");
    req.emit("aborted");
    res.emit("error");
    cleanup();
    expect(getSystemLogStreamListenerCount()).toBe(beforeCount);

    // Write throwing on subsequent event must auto-cleanup
    const res2 = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      status: vi.fn(),
      setHeader: vi.fn(),
      write: vi.fn()
        .mockImplementationOnce(() => true) // initial snapshot
        .mockImplementationOnce(() => { throw new Error("EPIPE"); })
    });
    serveSystemLogSse(new EventEmitter(), res2, 10);
    expect(getSystemLogStreamListenerCount()).toBe(beforeCount + 1);

    publishModelStreamTelemetry({
      callId: "call-epipe",
      operationId: "op-1",
      routeKey: "rubric_structure_vision",
      model: "sk-secret1234567890abcdef1234567890",
      schemaName: "test_schema",
      attempt: 1,
      maxAttempts: 1,
      imagesCount: 0,
      phase: "streaming",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      elapsedMs: 100,
      reasoningChars: 10,
      outputChars: 20,
      charsPerSec: 30
    });
    expect(getSystemLogStreamListenerCount()).toBe(beforeCount);
  });

  it("sanitizes NaN / negative telemetry metrics instead of propagating NaN into live streams", () => {
    publishModelStreamTelemetry({
      callId: "call-nan",
      operationId: "op-nan",
      routeKey: "rubric_structure_vision",
      model: "test-model",
      schemaName: "test_schema",
      attempt: 1,
      maxAttempts: 1,
      imagesCount: 0,
      phase: "streaming",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      elapsedMs: Number.NaN,
      headersMs: -50,
      reasoningChars: Number.NaN,
      outputChars: -10,
      charsPerSec: Number.POSITIVE_INFINITY
    });

    const active = getActiveModelStreams().find((s) => s.callId === "call-nan");
    expect(active).toBeDefined();
    expect(Number.isFinite(active!.elapsedMs)).toBe(true);
    expect(Number.isFinite(active!.reasoningChars)).toBe(true);
    expect(Number.isFinite(active!.outputChars)).toBe(true);
    expect(Number.isFinite(active!.charsPerSec)).toBe(true);
    expect(active!.headersMs).toBe(0);
  });
});

describe("agyAcpClient isolation & error boundary edge cases", () => {
  afterEach(() => {
    setAgyAcpSpawnerForTests(null);
    shutdownAgyAcpDaemon();
  });

  it("spawns with isolated --gemini-dir, --include-default-customizations=false, shell:false, windowsHide:true, and rejects server-to-client requests with -32601", async () => {
    let capturedArgs: string[] = [];
    let capturedOpts: Record<string, unknown> = {};
    const writtenLines: string[] = [];

    setAgyAcpSpawnerForTests((_cmd, args, opts) => {
      capturedArgs = [...args];
      capturedOpts = { ...opts };

      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const emitter = new EventEmitter();

      let inBuf = "";
      stdin.on("data", (chunk: Buffer) => {
        inBuf += chunk.toString("utf8");
        while (inBuf.includes("\n")) {
          const idx = inBuf.indexOf("\n");
          const line = inBuf.slice(0, idx).trim();
          inBuf = inBuf.slice(idx + 1);
          if (!line) continue;
          writtenLines.push(line);
          const msg = JSON.parse(line) as { id?: number; method?: string };
          if (msg.method === "initialize") {
            // Emit non-JSON noise + unexpected server-to-client request before response
            stdout.write("diagnostic-non-json-noise\n");
            stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: 999, method: "client/askPermission", params: {} })}\n`);
            stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })}\n`);
          } else if (msg.method === "session/new") {
            stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1", models: { availableModels: [{ modelId: "m1-low" }] } } })}\n`);
          } else if (msg.method === "session/set_model") {
            stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`);
          } else if (msg.method === "session/prompt") {
            // Simulate unexpected process crash right after prompt starts
            setTimeout(() => {
              child.exitCode = 1;
              emitter.emit("exit", 1, null);
            }, 15);
          }
        }
      });

      const child: AgyAcpChildProcess = {
        stdin,
        stdout,
        stderr,
        killed: false,
        exitCode: null,
        kill() {
          this.killed = true;
          return true;
        },
        on(event, listener) {
          emitter.on(event, listener as (...a: unknown[]) => void);
          return this;
        }
      };
      return child;
    });

    await expect(
      callAgyAcpStructuredAttempt({
        model: "m1",
        reasoningEffort: "low",
        system: "sys",
        prompt: "hi",
        schemaName: "test",
        schema: { type: "object" },
        timeoutMs: 3000
      })
    ).rejects.toThrow(/已断开/);

    expect(capturedArgs).toContain("--include-default-customizations=false");
    const geminiDirIdx = capturedArgs.indexOf("--gemini-dir");
    expect(geminiDirIdx).toBeGreaterThanOrEqual(0);
    expect(capturedArgs[geminiDirIdx + 1]).toContain(".hengzhun-agy");
    expect(capturedOpts.windowsHide).toBe(true);
    expect(capturedOpts.shell).toBe(false);

    // Must have replied -32601 to the unexpected server-to-client request (id 999)
    expect(writtenLines.some((l) => l.includes('"id":999') && l.includes("-32601"))).toBe(true);
  });

  it("handles ENOENT spawn error and resolveAgyAcpModelId edge cases cleanly", async () => {
    setAgyAcpSpawnerForTests(() => {
      const err = new Error("spawn agy ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    });

    await expect(
      callAgyAcpStructuredAttempt({
        model: "m1",
        system: "sys",
        prompt: "hi",
        schemaName: "test",
        schema: { type: "object" },
        timeoutMs: 2000
      })
    ).rejects.toThrow(/未找到本地 agy CLI/);

    expect(resolveAgyAcpModelId("", "low", [])).toBe("");
    expect(resolveAgyAcpModelId("gemini-4", "medium", [{ modelId: "gemini-4-medium" }])).toBe("gemini-4-medium");
    expect(resolveAgyAcpModelId("gemini-4", "high", [{ modelId: "gemini-4-low" }])).toBe("gemini-4-low");
  });
});
