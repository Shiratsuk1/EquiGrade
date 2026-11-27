import { describe, expect, it } from "vitest";
import { ACTIVE_MODEL_ROUTE_DEFINITIONS } from "../shared/modelRouting.js";
import { DEFAULT_GRADING_WORKFLOW_VERSION, type ModelConfigInput } from "../shared/types.js";
import { gradeLargeQuestionStaged } from "./largeQuestionGrading.js";
import { gradeSmallQuestionStaged } from "./smallQuestionGrading.js";
import { gradeLargeQuestionResponsesAgent } from "./responsesAgentGrading.js";
import { callResponsesAgent, testResponsesAgentConnection } from "./responsesAgentClient.js";
import { runDirectVisualReview } from "./directVisualReview.js";
import { detectModelNativeLayout } from "./modelNativeLayout.js";
import { robustPartitionedCrop } from "./robustPartitionedCrop.js";

const dummyConfig: ModelConfigInput = {
  name: "deprecation-guard-test",
  baseUrl: "https://example.test/v1",
  apiKey: "test-key",
  visionModel: "vision-model",
  textModel: "text-model",
  timeoutMs: 30_000,
  maxRetries: 0,
  maxConcurrency: 1,
  maxOutputTokens: 1024,
  unreadableReviewThreshold: 2,
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

describe("legacy grading pipeline deprecation guards", () => {
  it("defaults gradingWorkflowVersion to nextgen and removes all legacy routes from ACTIVE_MODEL_ROUTE_DEFINITIONS", () => {
    expect(DEFAULT_GRADING_WORKFLOW_VERSION).toBe("nextgen");
    const activeKeys = new Set(ACTIVE_MODEL_ROUTE_DEFINITIONS.map((item) => item.key));
    expect(activeKeys.has("nextgen_blind_perception")).toBe(true);
    expect(activeKeys.has("nextgen_rubric_judge")).toBe(true);
    expect(activeKeys.has("nextgen_conflict_arbiter")).toBe(true);

    const deprecatedRouteKeys = [
      "large_question_answer_triage",
      "large_question_layout_detection",
      "large_question_responses_agent",
      "large_question_visual_review",
      "large_question_point_review",
      "small_question_blank_layout",
      "small_question_blind_transcription",
      "small_question_skeptic_assessment",
      "small_question_escalated_review",
      "legacy_direct_visual_grading",
      "legacy_evidence_extraction"
    ] as const;
    for (const key of deprecatedRouteKeys) {
      expect(activeKeys.has(key)).toBe(false);
    }
  });

  it("blocks direct runtime execution of every deprecated legacy pipeline entrypoint", async () => {
    await expect(
      gradeLargeQuestionStaged(dummyConfig, {} as never, "op-dep-1", {} as never)
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      gradeSmallQuestionStaged(dummyConfig, {} as never, "op-dep-2", {} as never)
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      gradeLargeQuestionResponsesAgent(dummyConfig, {} as never, "op-dep-3")
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      callResponsesAgent({} as never)
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      testResponsesAgentConnection(dummyConfig, "op-dep-4")
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      runDirectVisualReview(
        dummyConfig,
        {} as never,
        "op-dep-5",
        {} as never,
        {} as never,
        {} as never,
        [],
        []
      )
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      detectModelNativeLayout({} as never)
    ).rejects.toThrow(/\[DEPRECATED\]/);

    await expect(
      robustPartitionedCrop(Buffer.alloc(0), [])
    ).rejects.toThrow(/\[DEPRECATED\]/);
  });
});
