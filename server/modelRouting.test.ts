import { describe, expect, it } from "vitest";
import { applyModelRouteSystemPrompt, createDefaultModelRoutes, mergeModelRoutes } from "../shared/modelRouting.js";
import type { ModelConfigInput } from "../shared/types.js";
import { resolveModelRoute } from "./modelRouting.js";
import { extractAnnotationRecordInput, resolvePostGradingRoute } from "./historyAnnotations.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "./historyStore.js";

const config: ModelConfigInput = {
  name: "routing-test",
  baseUrl: "https://teacher.example.test/v1",
  apiKey: "teacher-key",
  visionModel: "teacher-vision",
  textModel: "teacher-text",
  reviewBaseUrl: "https://review.example.test/v1",
  reviewApiKey: "review-key",
  reviewModel: "review-vision",
  timeoutMs: 300_000,
  maxRetries: 2,
  maxConcurrency: 2,
  maxOutputTokens: 4096,
  unreadableReviewThreshold: 2,
  teacherReasoningEffort: "medium",
  reviewReasoningEffort: "low",
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

describe("model routing", () => {
  it("creates migrated defaults from the legacy global fields", () => {
    const routes = createDefaultModelRoutes(config);
    expect(routes.large_question_answer_triage).toMatchObject({ endpoint: "teacher", model: "teacher-vision" });
    expect(routes.large_question_point_review).toMatchObject({ endpoint: "review", model: "review-vision" });
    expect(routes.small_question_grading_text).toMatchObject({ endpoint: "teacher", model: "teacher-text" });
  });

  it("uses a route override and keeps the global retry budget as the upper bound", () => {
    const routed = resolveModelRoute({
      ...config,
      modelRoutes: mergeModelRoutes({
        ...config,
        modelRoutes: {
          large_question_answer_triage: {
            endpoint: "review",
            model: "review-triage",
            timeoutMs: 120_000,
            maxRetries: 5,
            maxOutputTokens: 8192,
            reasoningEffort: "high"
          }
        }
      })
    }, "large_question_answer_triage");

    expect(routed.model).toBe("review-triage");
    expect(routed.config.baseUrl).toBe(config.reviewBaseUrl);
    expect(routed.config.apiKey).toBe(config.reviewApiKey);
    expect(routed.config.timeoutMs).toBe(120_000);
    expect(routed.config.maxRetries).toBe(config.maxRetries);
    expect(routed.config.maxOutputTokens).toBe(8192);
    expect(routed.reasoningEffort).toBe("high");
  });

  it("fails a review route without an independent review credential", () => {
    expect(() => resolveModelRoute({ ...config, reviewApiKey: "" }, "large_question_point_review"))
      .toThrow("局部审验模型缺少独立 API Key");
  });

  it("allows a review route override without requiring the legacy global review model", () => {
    const routed = resolveModelRoute({
      ...config,
      reviewModel: "",
      modelRoutes: {
        large_question_point_review: {
          endpoint: "review",
          model: "review-point-only"
        }
      }
    }, "large_question_point_review");

    expect(routed.model).toBe("review-point-only");
    expect(routed.config.apiKey).toBe(config.reviewApiKey);
  });

  it("treats an empty route model as inheritance instead of breaking config saves", () => {
    const routes = mergeModelRoutes({
      ...config,
      modelRoutes: {
        large_question_answer_triage: {
          endpoint: "teacher",
          model: ""
        },
        large_question_visual_review: {
          endpoint: "review",
          model: ""
        }
      }
    });

    expect(routes.large_question_answer_triage.model).toBe(config.visionModel);
    expect(routes.large_question_visual_review.model).toBe(config.reviewModel);
  });

  it("applies route prompt adjustments without changing the default prompt when empty", () => {
    expect(applyModelRouteSystemPrompt("内置提示词", undefined)).toBe("内置提示词");
    expect(applyModelRouteSystemPrompt("内置提示词", { systemPrompt: "只补充本步骤要求" }))
      .toContain("内置提示词\n\n【教师模型设置·本步骤追加指令】\n只补充本步骤要求");
    expect(applyModelRouteSystemPrompt("内置提示词", { systemPrompt: "完全自定义", systemPromptMode: "replace" }))
      .toBe("完全自定义");
    expect(applyModelRouteSystemPrompt("内置提示词", { systemPrompt: "   " }))
      .toBe("内置提示词");
  });

  it("exposes the configured route prompt to the resolved workflow route", () => {
    const routed = resolveModelRoute({
      ...config,
      modelRoutes: {
        large_question_answer_triage: {
          endpoint: "teacher",
          model: config.visionModel,
          systemPrompt: "补充首轮转录要求",
          systemPromptMode: "append"
        }
      }
    }, "large_question_answer_triage");

    expect(routed.systemPrompt).toBe("补充首轮转录要求");
    expect(routed.systemPromptMode).toBe("append");
  });

  it("resolves a route bound to a named custom endpoint with its dedicated baseUrl and apiKey", () => {
    const routed = resolveModelRoute({
      ...config,
      customEndpoints: [
        {
          id: "ep-gemini",
          name: "Google Gemini 官方",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
          apiKey: "AIzaSy-gemini-key"
        }
      ],
      modelRoutes: {
        nextgen_blind_perception: {
          endpoint: "teacher",
          customEndpointId: "ep-gemini",
          model: "gemini-2.5-pro",
          reasoningEffort: "low"
        }
      }
    }, "nextgen_blind_perception");

    expect(routed.customEndpointId).toBe("ep-gemini");
    expect(routed.model).toBe("gemini-2.5-pro");
    expect(routed.config.name).toBe("Google Gemini 官方");
    expect(routed.config.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
    expect(routed.config.apiKey).toBe("AIzaSy-gemini-key");
    expect(routed.reasoningEffort).toBe("low");
  });

  it("supports a local passwordless custom endpoint without leaking the teacher apiKey", () => {
    const routed = resolveModelRoute({
      ...config,
      customEndpoints: [
        {
          id: "ep-local",
          name: "本地 Ollama 网关",
          baseUrl: "http://127.0.0.1:11434/v1/"
        }
      ],
      modelRoutes: {
        rubric_refinement: {
          endpoint: "teacher",
          customEndpointId: "ep-local",
          model: "qwen3:32b"
        }
      }
    }, "rubric_refinement");

    expect(routed.config.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(routed.config.apiKey).toBeUndefined();
    expect(routed.config.apiKey).not.toBe(config.apiKey);
  });

  it("throws a clear Chinese audit error when customEndpointId references a missing endpoint", () => {
    expect(() => resolveModelRoute({
      ...config,
      customEndpoints: [
        { id: "ep-valid", name: "有效渠道", baseUrl: "https://valid.example.test/v1", apiKey: "k" }
      ],
      modelRoutes: {
        nextgen_blind_perception: {
          endpoint: "teacher",
          customEndpointId: "ep-deleted",
          model: "gemini-2.5-pro"
        }
      }
    }, "nextgen_blind_perception")).toThrow(
      "批改路由 nextgen_blind_perception 绑定的扩展 API 渠道不存在，请在模型路由设置中重新选择"
    );
  });

  it("inherits the endpoint defaultModel when a custom-routed stage leaves model blank", () => {
    const routed = resolveModelRoute({
      ...config,
      customEndpoints: [
        {
          id: "ep-gemini",
          name: "Google Gemini 官方",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          apiKey: "AIzaSy-test",
          defaultModel: "gemini-4-hydrogen"
        }
      ],
      modelRoutes: {
        nextgen_blind_perception: {
          endpoint: "teacher",
          customEndpointId: "ep-gemini",
          model: ""
        }
      }
    }, "nextgen_blind_perception");

    expect(routed.model).toBe("gemini-4-hydrogen");
    expect(routed.config.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
  });

  it("honors user-selected models and endpoints for post-grading annotation, synthesis, and lecture generation", () => {
    const customConfig: ModelConfigInput = {
      ...config,
      customEndpoints: [
        {
          id: "ep-fast",
          name: "低成本标注通道",
          baseUrl: "https://fast.example.test/v1",
          apiKey: "fast-key",
          defaultModel: "qwen-plus"
        },
        {
          id: "ep-pro",
          name: "深度教研通道",
          baseUrl: "https://pro.example.test/v1",
          apiKey: "pro-key",
          defaultModel: "claude-opus-4"
        }
      ],
      modelRoutes: {
        history_answer_annotation: {
          endpoint: "teacher",
          customEndpointId: "ep-fast",
          model: "deepseek-chat",
          reasoningEffort: "low"
        },
        history_annotation_synthesis: {
          endpoint: "teacher",
          customEndpointId: "ep-fast",
          model: "",
          reasoningEffort: "low"
        },
        cohort_learning_analytics: {
          endpoint: "teacher",
          customEndpointId: "ep-pro",
          model: "gemini-2.5-pro",
          reasoningEffort: "high"
        }
      }
    };

    const ann = resolvePostGradingRoute(customConfig, "history_answer_annotation");
    const syn = resolvePostGradingRoute(customConfig, "history_annotation_synthesis");
    const lec = resolvePostGradingRoute(customConfig, "cohort_learning_analytics");

    expect(ann.model).toBe("deepseek-chat");
    expect(ann.config.baseUrl).toBe("https://fast.example.test/v1");
    expect(ann.config.timeoutMs).toBeGreaterThanOrEqual(120_000);
    expect(ann.disableDeepSeekThinking).toBe(true);
    expect(ann.config.maxConcurrency).toBe(6);

    expect(syn.model).toBe("qwen-plus");
    expect(syn.reasoningEffort).toBe("low");
    expect(syn.disableDeepSeekThinking).toBe(false);
    expect(syn.config.maxConcurrency).toBe(customConfig.maxConcurrency);
    expect(syn.config.maxOutputTokens).toBeGreaterThanOrEqual(32_768);

    expect(lec.model).toBe("gemini-2.5-pro");
    expect(lec.config.baseUrl).toBe("https://pro.example.test/v1");
    expect(lec.reasoningEffort).toBe("high");
    expect(lec.disableDeepSeekThinking).toBe(false);
    expect(lec.config.timeoutMs).toBeGreaterThanOrEqual(300_000);
  });

  it("disables DeepSeek thinking on stage-1 annotation unless medium/high is explicitly chosen and keeps agy-cli concurrency bounded", () => {
    const inheritedDeepSeek: ModelConfigInput = {
      ...config,
      textModel: "deepseek-v4.1-flash",
      teacherReasoningEffort: "medium",
      maxConcurrency: 2,
      modelRoutes: {
        history_answer_annotation: {
          endpoint: "teacher",
          model: "deepseek-v4.1-flash"
        }
      }
    };
    const inherited = resolvePostGradingRoute(inheritedDeepSeek, "history_answer_annotation");
    expect(inherited.disableDeepSeekThinking).toBe(true);
    expect(inherited.config.maxConcurrency).toBe(6);

    const explicitMedium: ModelConfigInput = {
      ...inheritedDeepSeek,
      modelRoutes: {
        history_answer_annotation: {
          endpoint: "teacher",
          model: "deepseek-v4.1-flash",
          reasoningEffort: "medium"
        }
      }
    };
    expect(resolvePostGradingRoute(explicitMedium, "history_answer_annotation").disableDeepSeekThinking).toBe(false);

    const agyConfig: ModelConfigInput = {
      ...config,
      baseUrl: "agy-cli://local",
      textModel: "gemini-3-flash",
      maxConcurrency: 2,
      modelRoutes: {
        history_answer_annotation: {
          endpoint: "teacher",
          model: "gemini-3-flash"
        }
      }
    };
    const agyRoute = resolvePostGradingRoute(agyConfig, "history_answer_annotation");
    expect(agyRoute.disableDeepSeekThinking).toBe(false);
    expect(agyRoute.config.maxConcurrency).toBe(4);
  });

  it("extracts full OCR handwriting for large questions, strips synthetic audit lines, and supports small-question blanks", () => {
    const baseTemplate = {
      id: "tpl-1",
      title: "物理测试题",
      builtIn: false,
      createdAt: "2026-11-21T00:00:00Z",
      updatedAt: "2026-11-21T00:00:00Z",
      questionText: "题干",
      referenceText: "参考答案",
      rubric: {
        version: 1,
        questionType: "large",
        title: "物理测试题",
        maxScore: 10,
        subquestions: []
      },
      records: []
    } as unknown as AnalyticsTemplateSnapshot;

    // 1. Large question with ocrTranscription (must skip image blocks & prefer full OCR over truncated evidence.lines)
    const ocrRecord = {
      id: "rec-ocr",
      createdAt: "2026-11-21T00:00:00Z",
      answerImageUrl: "/api/history-assets/tpl-1/a.png",
      result: {
        id: "res-ocr",
        studentId: "stu-1",
        fileName: "a.png",
        rubricVersion: 1,
        evidence: {
          lines: [
            { id: "triage-1-block-02", text: "v_B = \\sqrt{\\mu_0 g x_0}", status: "active", confidence: 0.99 },
            { id: "point-review-2-missing-audit-2-1-block-03", text: "缺失审验锚点：答卷未写公式", status: "uncertain", confidence: 0.5 }
          ],
          finalAnswers: [],
          ambiguities: []
        },
        ocrTranscription: {
          blockCount: 3,
          verifiedBlockCount: 3,
          missingBlockIds: [],
          lines: [
            { id: "OCR-block-00", blockId: "block-00", blockLabel: "image", ocrScore: 1, text: "【题图】", status: "active", confidence: 0.99, region: [0, 0, 100, 50] },
            { id: "OCR-block-02", blockId: "block-02", blockLabel: "text", ocrScore: 0.98, text: "(1) 1/2 m v_B^2 - 1/2 m v_0^2 = -1/2 \\mu_0 mg x_0", status: "active", confidence: 0.98, region: [10, 60, 400, 120] },
            { id: "OCR-block-03", blockId: "block-03", blockLabel: "text", ocrScore: 0.97, text: "(2) F_N - mg = m v_B^2 / R", status: "active", confidence: 0.97, region: [10, 200, 420, 180] }
          ]
        },
        subquestions: [
          { id: "1", answerPresence: "confirmed_answer", finalAnswerStatus: "correct", studentFinalAnswer: "v_B = \\sqrt{\\mu_0 g x_0}", finalAnswerEvidenceLineIds: ["triage-1-block-02"], decisions: [] },
          { id: "2", answerPresence: "confirmed_answer", finalAnswerStatus: "missing", studentFinalAnswer: "未写出最终答案", finalAnswerEvidenceLineIds: [], decisions: [] }
        ]
      }
    } as unknown as AnalyticsTemplateRecordSnapshot;

    const extractedOcr = extractAnnotationRecordInput(baseTemplate, ocrRecord);
    expect(extractedOcr.lines).toHaveLength(2);
    expect(extractedOcr.lines[0]?.text).toContain("1/2 m v_B^2");
    expect(extractedOcr.lines[0]?.region).toEqual([10, 60, 400, 120]);
    expect(extractedOcr.subquestions[0]?.evidenceIds).toEqual(["L1"]);
    expect(extractedOcr.subquestions[1]?.studentFinalAnswer).toBeUndefined();

    // 2. Fallback to evidence.lines without ocrTranscription (must strip synthetic missing-audit & placeholder lines)
    const fallbackRecord = {
      ...ocrRecord,
      id: "rec-fb",
      result: {
        ...ocrRecord.result,
        ocrTranscription: undefined,
        evidence: {
          lines: [
            { id: "1::model-segment-1", text: "dmg(1-\\cos\\theta)=\\frac{1}{2}mv^2", status: "active", confidence: 0.95, region: [10, 10, 300, 80] },
            { id: "triage-2-block-03", text: "区块 block-03 作答", status: "uncertain", confidence: 0.5 },
            { id: "point-review-2-missing-audit-2-1", text: "缺失审验锚点：未列方程", status: "uncertain", confidence: 0.5 },
            { id: "2::model-segment-2", text: "划掉的错式", status: "crossed_out", confidence: 0.9 }
          ],
          finalAnswers: [],
          ambiguities: []
        }
      }
    } as unknown as AnalyticsTemplateRecordSnapshot;

    const extractedFb = extractAnnotationRecordInput(baseTemplate, fallbackRecord);
    expect(extractedFb.lines).toHaveLength(1);
    expect(extractedFb.lines[0]?.text).toContain("dmg");

    // 3. Small-question staged pipeline (empty evidence.lines -> builds from studentFinalAnswer + crops)
    const smallRecord = {
      ...ocrRecord,
      id: "rec-small",
      result: {
        ...ocrRecord.result,
        ocrTranscription: undefined,
        evidence: { lines: [], finalAnswers: [], ambiguities: [] },
        imagePreprocessAudit: { width: 1000, height: 500 },
        smallQuestionAudit: {
          pipeline: "staged_vision_crops",
          layoutDurationMs: 100,
          dualRecognitionDurationMs: 100,
          escalatedReviewDurationMs: 0,
          crops: [
            { subquestionId: "1", title: "(1)", coordinate: [100, 200, 300, 400], hasAnswer: true }
          ],
          recognitions: []
        },
        subquestions: [
          { id: "1", answerPresence: "confirmed_answer", finalAnswerStatus: "incorrect", studentFinalAnswer: "BC", decisions: [] },
          { id: "2", answerPresence: "no_effective_answer", finalAnswerStatus: "missing", studentFinalAnswer: "", decisions: [] }
        ]
      }
    } as unknown as AnalyticsTemplateRecordSnapshot;

    const extractedSmall = extractAnnotationRecordInput(baseTemplate, smallRecord);
    expect(extractedSmall.lines).toHaveLength(1);
    expect(extractedSmall.lines[0]?.text).toBe("第(1)空作答：BC");
    expect(extractedSmall.lines[0]?.region).toEqual([100, 100, 200, 100]);
    expect(extractedSmall.subquestions[0]?.evidenceIds).toEqual(["L1"]);
  });
});
