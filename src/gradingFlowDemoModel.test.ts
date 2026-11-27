import { describe, expect, it } from "vitest";
import {
  getDefaultQuestionTypeForMode,
  getGradingFlowPreset,
  getInitialStepForMode,
  getNextPlayableStep,
  getPrevPlayableStep,
  getStageStatus,
  resolveGradingFlowEngineMode,
  type GradingFlowEngineMode,
  type GradingFlowQuestionType
} from "./gradingFlowDemoModel";

describe("resolveGradingFlowEngineMode", () => {
  it("resolves NextGen direct mode when blind perception is disabled", () => {
    expect(
      resolveGradingFlowEngineMode({
        gradingWorkflowVersion: "nextgen",
        nextgenBlindPerceptionEnabled: false,
        workflow: "staged"
      })
    ).toBe("nextgen_direct");
  });

  it("resolves NextGen blind mode when blind perception is enabled or omitted", () => {
    expect(
      resolveGradingFlowEngineMode({
        gradingWorkflowVersion: "nextgen",
        nextgenBlindPerceptionEnabled: true
      })
    ).toBe("nextgen_blind");
    expect(
      resolveGradingFlowEngineMode({
        gradingWorkflowVersion: "nextgen"
      })
    ).toBe("nextgen_blind");
  });

  it("always resolves to NextGen even when legacy stable or responses_agent flags are passed", () => {
    expect(
      resolveGradingFlowEngineMode({
        gradingWorkflowVersion: "stable",
        workflow: "responses_agent"
      })
    ).toBe("nextgen_blind");
    expect(
      resolveGradingFlowEngineMode({
        gradingWorkflowVersion: "stable",
        workflow: "staged"
      })
    ).toBe("nextgen_blind");
    expect(
      resolveGradingFlowEngineMode({
        gradingWorkflowVersion: "stable",
        nextgenBlindPerceptionEnabled: false
      })
    ).toBe("nextgen_direct");
    expect(resolveGradingFlowEngineMode({})).toBe("nextgen_blind");
  });

  it("picks appropriate default question type per engine", () => {
    expect(getDefaultQuestionTypeForMode("nextgen_direct")).toBe("small");
    expect(getDefaultQuestionTypeForMode("nextgen_blind")).toBe("small");
    expect(getDefaultQuestionTypeForMode("stable_staged")).toBe("small");
    expect(getDefaultQuestionTypeForMode("responses_agent")).toBe("large");
  });
});

describe("getStageStatus & getNextPlayableStep", () => {
  it("marks done, active, and pending states sequentially when no stages are skipped", () => {
    const skips: number[] = [];
    expect([0, 1, 2, 3].map((idx) => getStageStatus(idx, 2, skips))).toEqual([
      "done",
      "done",
      "active",
      "pending"
    ]);
  });

  it("keeps skipped stage in skipped state even after advancing past it", () => {
    const skips = [2];
    expect([0, 1, 2, 3].map((idx) => getStageStatus(idx, 3, skips))).toEqual([
      "done",
      "done",
      "skipped",
      "active"
    ]);
  });

  it("steps forward and backward cleanly over skipped stages", () => {
    expect(getNextPlayableStep(0, [2])).toBe(1);
    expect(getNextPlayableStep(1, [2])).toBe(3);
    expect(getNextPlayableStep(3, [2])).toBe(0);
    expect(getNextPlayableStep(1, [])).toBe(2);
    expect(getNextPlayableStep(3, [])).toBe(0);

    expect(getPrevPlayableStep(3, [2])).toBe(1);
    expect(getPrevPlayableStep(1, [2])).toBe(0);
    expect(getPrevPlayableStep(0, [2])).toBe(3);
    expect(getPrevPlayableStep(2, [])).toBe(1);
    expect(getPrevPlayableStep(0, [])).toBe(3);
  });
});

describe("getInitialStepForMode", () => {
  it("always starts at the first playable stage (step 0 unless skipped)", () => {
    expect(getInitialStepForMode([])).toBe(0);
    expect(getInitialStepForMode([2])).toBe(0);
    expect(getInitialStepForMode([0])).toBe(1);
  });
});

describe("large vs small presets & jargon hygiene", () => {
  const modes: GradingFlowEngineMode[] = [
    "nextgen_direct",
    "nextgen_blind",
    "stable_staged",
    "responses_agent"
  ];
  const questionTypes: GradingFlowQuestionType[] = ["small", "large"];

  const forbiddenTerms = [
    "printedSlotBox",
    "inkBoundingBox",
    "pointDecisions",
    "grantsFullCredit",
    "exactMatchedSubquestionIds",
    "incorrect",
    "correct",
    "missing",
    "Stage 1",
    "Stage 2",
    "Stage 3",
    "cohort_",
    "isSteepDropoff",
    "pureBlankCount",
    "置信度",
    "< 0.85",
    "零先验",
    "防洗白",
    "洗白",
    "作废层",
    "紧切",
    "差分锁定",
    "挑刺",
    "原生视觉",
    "S:1",
    "S:2",
    "S:3"
  ];

  it("keeps all 8 engine x questionType presets concise and free of internal developer jargon", () => {
    for (const mode of modes) {
      for (const qt of questionTypes) {
        const preset = getGradingFlowPreset(mode, qt);
        expect(preset.questionType).toBe(qt);
        expect(preset.stages).toHaveLength(4);
        const serialized = JSON.stringify(preset);
        for (const term of forbiddenTerms) {
          expect(serialized).not.toContain(term);
        }
      }
    }
  });

  it("accurately models large-question blind fast_pass (2 calls without skipping dual-view step) vs direct fast_pass (1 call)", () => {
    const blindLarge = getGradingFlowPreset("nextgen_blind", "large");
    const directLarge = getGradingFlowPreset("nextgen_direct", "large");

    expect(blindLarge.scenarios.fast_pass.modelCallsLabel).toBe("2 次");
    expect(blindLarge.scenarios.fast_pass.skipStageIndices).toEqual([]);
    expect(blindLarge.scenarios.fast_pass.totalScoreLabel).toBe("12 / 12 分");
    expect(blindLarge.scenarios.escalation.totalScoreLabel).toBe("9 / 12 分");

    expect(directLarge.scenarios.fast_pass.modelCallsLabel).toBe("1 次");
    expect(directLarge.scenarios.fast_pass.skipStageIndices).toEqual([2]);
    expect(directLarge.scenarios.fast_pass.totalScoreLabel).toBe("12 / 12 分");
  });

  it("models small-question nextgen_blind fast_pass as full-credit 6/6 with valley-aligned super-res & deterministic symbol/precision precheck in Stage 2", () => {
    const blindSmall = getGradingFlowPreset("nextgen_blind", "small");
    expect(blindSmall.scenarios.fast_pass.totalScoreLabel).toBe("6 / 6 分");
    expect(blindSmall.scenarios.fast_pass.slot3Answered).toBe(true);
    expect(blindSmall.scenarios.fast_pass.skipStageIndices).toEqual([2]);
    expect(blindSmall.stages[1].caption).toContain("波谷对齐超分");
    expect(blindSmall.stages[1].caption).toContain("确定性符号/精度预检");
  });
});
