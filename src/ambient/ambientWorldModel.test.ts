import { describe, expect, it } from "vitest";
import { EMPTY_PLUGIN_STATUS } from "../../shared/electron";
import type { LiveModelStreamTelemetry, SystemLogSnapshot } from "../../shared/types";
import { buildLogsObservatoryModel } from "../logsObservatoryModel";
import {
  AmbientChoreographyQueue,
  buildAmbientWorldSnapshot,
  classifyStepToChamber
} from "./ambientWorldModel";
import {
  createInitialOpticalKinematics,
  stepOpticalBenchKinematics
} from "./opticalBenchRenderer";

function emptySnapshot(): SystemLogSnapshot {
  return {
    activeOperations: [],
    entries: [],
    serverTime: "2026-11-21T06:00:00.000Z"
  };
}

describe("ambientWorldModel", () => {
  it("stays strictly dormant with zero fabricated signals when logs and streams are empty", () => {
    const obs = buildLogsObservatoryModel(emptySnapshot());
    const world = buildAmbientWorldSnapshot({
      traces: obs.traces,
      foldedStream: obs.foldedStream,
      metrics: obs.metrics,
      activeOperations: [],
      liveModelStreams: [],
      pluginStatus: EMPTY_PLUGIN_STATUS,
      browserConnected: false,
      liveStreamConnected: true
    });

    expect(world.isRunning).toBe(false);
    expect(world.activeChamber).toBe("standby");
    expect(world.pathMode).toBe("idle");
    expect(world.currentTokPerSec).toBe(0);
    expect(world.liveCharsPerSec).toBe(0);
    expect(world.latestVerdict).toBeNull();
    expect(world.reasoningFillRatio).toBe(0);
    expect(world.hasTimingData).toBe(false);
    expect(world.eventPulses).toEqual([]);
    expect(world.modelLatencyBars).toEqual([]);
    expect(world.tokenRatePoints).toEqual([]);
    expect(world.verdictItems).toEqual([]);
  });

  it("resets live throughput to strict 0 when streams settle even if historical model calls exist", () => {
    const obs = buildLogsObservatoryModel({
      activeOperations: [],
      serverTime: "2026-11-21T06:00:10.000Z",
      entries: [
        {
          id: "m-1",
          operationId: "op-hist",
          timestamp: "2026-11-21T06:00:05.000Z",
          level: "success",
          status: "completed",
          scope: "model",
          step: "model_call",
          message: "模型调用完成：nextgen_rubric_judge",
          details: {
            kind: "model_call",
            model: "deepseek-v4.1-flash",
            routeKey: "nextgen_rubric_judge",
            schemaName: "nextgen_rubric_judge",
            outputMode: "json_schema",
            attempt: 1,
            maxAttempts: 2,
            durationMs: 2000,
            responseHeadersMs: 200,
            firstContentMs: 800,
            streamDurationMs: 1200,
            outputChars: 440,
            usage: { promptTokens: 200, reasoningTokens: 100, completionTokens: 200 },
            request: { systemPrompt: "", userPrompt: "", images: [] }
          }
        }
      ]
    });

    const settledWorld = buildAmbientWorldSnapshot({
      traces: obs.traces,
      foldedStream: obs.foldedStream,
      metrics: obs.metrics,
      activeOperations: [],
      liveModelStreams: [
        {
          callId: "stale-done",
          operationId: "op-hist",
          model: "deepseek-v4.1-flash",
          routeKey: "nextgen_rubric_judge",
          schemaName: "nextgen_rubric_judge",
          attempt: 1,
          maxAttempts: 2,
          phase: "done",
          startedAt: "2026-11-21T06:00:03.000Z",
          updatedAt: "2026-11-21T06:00:05.000Z",
          elapsedMs: 2000,
          ttfbMs: 200,
          receivedChars: 440,
          reasoningChars: 120,
          outputChars: 320,
          charsPerSec: 220,
          imagesCount: 1
        }
      ],
      pluginStatus: EMPTY_PLUGIN_STATUS
    });

    expect(settledWorld.isRunning).toBe(false);
    expect(settledWorld.liveModelStreams).toHaveLength(0);
    expect(settledWorld.currentTokPerSec).toBe(0);
    expect(settledWorld.liveCharsPerSec).toBe(0);
    expect(settledWorld.historicalAvgTokPerSec).toBeGreaterThan(0);
    expect(settledWorld.modelLatencyBars.some((b) => b.isLive)).toBe(false);

    // Optical bench kinematics must enter strict 0-frame sleep when idle
    const kin = createInitialOpticalKinematics(settledWorld);
    expect(stepOpticalBenchKinematics(kin, settledWorld, null, 0.016, 1280, 560, true)).toBe(false);
  });

  it("maps real NextGen steps and conflict arbiter accurately to optical chambers", () => {
    expect(classifyStepToChamber("nextgen_blind_perception")).toBe("perceive");
    expect(classifyStepToChamber("student_image_preprocess_started")).toBe("perceive");
    expect(classifyStepToChamber("nextgen_rubric_judge")).toBe("judge");
    expect(classifyStepToChamber("score_point_audit")).toBe("judge");
    expect(classifyStepToChamber("nextgen_conflict_arbiter")).toBe("arbiter");
    expect(classifyStepToChamber("pipeline:page_review_flagged")).toBe("arbiter");
    expect(classifyStepToChamber("pipeline:page_completed")).toBe("seal");
    expect(classifyStepToChamber("grading_failed", undefined, "error")).toBe("error");
  });

  it("binds live in-flight model streams and Electron plugin phases directly to real chamber state", () => {
    const liveStream: LiveModelStreamTelemetry = {
      callId: "call-1",
      operationId: "op-live",
      model: "deepseek-v4.1-flash",
      routeKey: "nextgen_conflict_arbiter",
      schemaName: "nextgen_conflict_arbiter",
      attempt: 1,
      maxAttempts: 2,
      phase: "thinking",
      startedAt: "2026-11-21T06:00:00.000Z",
      updatedAt: "2026-11-21T06:00:02.000Z",
      elapsedMs: 2000,
      headersMs: 240,
      reasoningChars: 600,
      outputChars: 200,
      charsPerSec: 450,
      imagesCount: 2
    };

    const obs = buildLogsObservatoryModel({
      activeOperations: [
        {
          id: "op-live",
          scope: "grading",
          cancellable: true,
          label: "学生 S01 答卷批改",
          step: "nextgen_conflict_arbiter",
          startedAt: "2026-11-21T06:00:00.000Z",
          updatedAt: "2026-11-21T06:00:02.000Z"
        }
      ],
      entries: [],
      serverTime: "2026-11-21T06:00:02.000Z"
    });

    const world = buildAmbientWorldSnapshot({
      traces: obs.traces,
      foldedStream: obs.foldedStream,
      metrics: obs.metrics,
      activeOperations: [
        {
          id: "op-live",
          scope: "grading",
          cancellable: true,
          label: "学生 S01 答卷批改",
          step: "nextgen_conflict_arbiter",
          startedAt: "2026-11-21T06:00:00.000Z",
          updatedAt: "2026-11-21T06:00:02.000Z"
        }
      ],
      liveModelStreams: [liveStream],
      pluginStatus: {
        ...EMPTY_PLUGIN_STATUS,
        connected: true,
        adapterId: "zhixue",
        adapterName: "智学网阅卷",
        phase: "grading",
        pageKey: "P-2026-0042",
        capabilities: {
          answerImage: true,
          scoreInput: true,
          submit: true,
          next: true,
          skip: false
        }
      }
    });

    expect(world.isRunning).toBe(true);
    expect(world.activeChamber).toBe("arbiter");
    expect(world.pathMode).toBe("arbiter");
    expect(world.chambers.arbiter.active).toBe(true);
    expect(world.chambers.arbiter.liveStream?.callId).toBe("call-1");
    expect(world.reasoningFillRatio).toBeCloseTo(0.75, 2);
    expect(world.adapterLabel).toBe("智学网阅卷");
    expect(world.pageKeyLabel).toBe("P-2026-0042");
    expect(world.siteProbes.filter((p) => p.status === "ok").length).toBe(6);
    expect(world.tokenRatePoints.some((p) => p.isLive)).toBe(true);
  });

  it("choreography queue silently seeds initial history and folds newly arriving bursts into ×N beats", () => {
    const obsInitial = buildLogsObservatoryModel({
      activeOperations: [],
      serverTime: "2026-11-21T06:00:05.000Z",
      entries: [
        {
          id: "old-1",
          operationId: "op-old",
          timestamp: "2026-11-21T06:00:01.000Z",
          level: "info",
          status: "completed",
          scope: "grading",
          step: "grading_completed",
          message: "历史完成"
        }
      ]
    });

    const queue = new AmbientChoreographyQueue(250);
    // First ingest seeds silently without triggering fake startup fireworks
    expect(queue.ingest(obsInitial.foldedStream, 1000)).toBeNull();
    expect(queue.hasPendingMotion()).toBe(false);

    // Three new real events arrive together: 2 identical judge steps + 1 seal step
    const obsNext = buildLogsObservatoryModel({
      activeOperations: [],
      serverTime: "2026-11-21T06:00:10.000Z",
      entries: [
        {
          id: "new-3",
          operationId: "op-2",
          timestamp: "2026-11-21T06:00:09.000Z",
          level: "success",
          status: "completed",
          scope: "grading",
          step: "grading_completed",
          message: "S02 批改完成：12/14分"
        },
        {
          id: "new-2",
          operationId: "op-2",
          timestamp: "2026-11-21T06:00:08.000Z",
          level: "info",
          status: "progress",
          scope: "scoring",
          step: "score_point_audit",
          message: "采分点2"
        },
        {
          id: "new-1",
          operationId: "op-2",
          timestamp: "2026-11-21T06:00:07.000Z",
          level: "info",
          status: "progress",
          scope: "scoring",
          step: "score_point_audit",
          message: "采分点1"
        },
        {
          id: "old-1",
          operationId: "op-old",
          timestamp: "2026-11-21T06:00:01.000Z",
          level: "info",
          status: "completed",
          scope: "grading",
          step: "grading_completed",
          message: "历史完成"
        }
      ]
    });

    const firstBeat = queue.ingest(obsNext.foldedStream, 2000);
    expect(firstBeat).not.toBeNull();
    expect(firstBeat?.chamber).toBe("judge");
    expect(firstBeat?.repeatCount).toBe(2);
    expect(queue.backlogCount).toBe(1);

    // Before 250ms, stays on first beat
    expect(queue.tick(2100)).toBeNull();
    // After 250ms, advances cleanly to seal beat
    const secondBeat = queue.tick(2260);
    expect(secondBeat?.chamber).toBe("seal");
    expect(queue.backlogCount).toBe(0);
  });
});
