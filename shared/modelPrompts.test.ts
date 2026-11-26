import { describe, expect, it } from "vitest";
import { ACTIVE_MODEL_ROUTE_DEFINITIONS } from "./modelRouting.js";
import { getBuiltInSystemPrompt, getBuiltInSystemPromptVariants } from "./modelPrompts.js";

describe("model prompt catalog", () => {
  it("provides a visible built-in prompt for every active model route", () => {
    for (const definition of ACTIVE_MODEL_ROUTE_DEFINITIONS) {
      const variants = getBuiltInSystemPromptVariants(definition.key);
      expect(variants.length).toBeGreaterThan(0);
      expect(variants.every((variant) => variant.prompt.trim().length > 0)).toBe(true);
    }
  });

  it("keeps rubric prompt previews aligned with the question type and compiles precision/sign contracts", () => {
    const large = getBuiltInSystemPrompt("rubric_structure_vision", "large");
    const small = getBuiltInSystemPrompt("rubric_structure_vision", "small");

    expect(large).toContain("当前题型为大题");
    expect(small).toContain("当前题型为小题");
    expect(large).not.toBe(small);

    for (const prompt of [large, small]) {
      // Canonical rubric naming axiom ("题号.题目考察内容的简要总结")
      expect(prompt).toContain("题号.题目考察内容的简要总结");
      expect(prompt).toContain("questionNumber");
      expect(prompt).toContain("topicSummary");
      expect(prompt.match(/输出必须符合JSON结构。/g)?.length ?? 0).toBe(1);
      // Four precisionPolicy tiers
      expect(prompt).toContain("strict_decimals");
      expect(prompt).toContain("strict_sigfigs");
      expect(prompt).toContain("value_only");
      expect(prompt).toContain("auto_from_context");
      // Six signPolicy tiers
      expect(prompt).toContain("fixed_convention");
      expect(prompt).toContain("physically_signed");
      expect(prompt).toContain("direction_dependent");
      expect(prompt).toContain("role_reversal");
      expect(prompt).toContain("magnitude_only");
      expect(prompt).toContain("unspecified");
      // Anti-case-pollution check
      expect(prompt).not.toContain("3.3×10");
      expect(prompt).not.toContain("阳极");
      expect(prompt).not.toContain("2\\sqrt{5}");
      expect(prompt).not.toContain("2√5");
    }

    expect(large).toContain("alternativeMethods");
    expect(large).toContain("acceptedEquivalents");
  });

  it("shows the actual safeguards for the active grading stages", () => {
    expect(getBuiltInSystemPrompt("large_question_answer_triage")).toContain("PaddleOCR");
    expect(getBuiltInSystemPrompt("large_question_answer_triage")).toContain("关键作答存在性规则");
    expect(getBuiltInSystemPrompt("large_question_point_review")).toContain("awardedScore");
    expect(getBuiltInSystemPrompt("small_question_blank_layout")).toContain("版面分析助手");
    expect(getBuiltInSystemPrompt("small_question_blank_layout")).toContain("防拼接");
    expect(getBuiltInSystemPrompt("small_question_blind_transcription")).toContain("盲审");
    expect(getBuiltInSystemPrompt("small_question_blind_transcription")).toContain("涂改划掉");
    expect(getBuiltInSystemPrompt("small_question_skeptic_assessment")).toContain("挑刺");
    expect(getBuiltInSystemPrompt("small_question_skeptic_assessment")).toContain("机械拼接");
    expect(getBuiltInSystemPrompt("small_question_escalated_review")).toContain("思考预算");
    expect(getBuiltInSystemPrompt("small_question_escalated_review")).toContain("涂改与划线微观解构");
    expect(getBuiltInSystemPrompt("small_question_escalated_review")).toContain("多视角全景与切片综合判定");
    expect(getBuiltInSystemPrompt("small_question_reconstruction")).toContain("作答还原模型");
    expect(getBuiltInSystemPrompt("small_question_grading_text")).toContain("评分点证据协议");
    expect(getBuiltInSystemPrompt("nextgen_blind_perception", "small")).toContain("零先验视觉盲读员");
    expect(getBuiltInSystemPrompt("nextgen_blind_perception", "small")).toContain("struck_out");
    expect(getBuiltInSystemPrompt("nextgen_blind_perception", "large")).toContain("大题答卷");
    expect(getBuiltInSystemPrompt("nextgen_rubric_judge", "small")).toContain("反洗白");
    expect(getBuiltInSystemPrompt("nextgen_rubric_judge", "large")).toContain("hasPartialScore");
    expect(getBuiltInSystemPrompt("nextgen_conflict_arbiter")).toContain("高倍微距复审仲裁专家");
    expect(getBuiltInSystemPrompt("cohort_learning_analytics")).toContain("确定性数据只读铁律");
    expect(getBuiltInSystemPrompt("cohort_learning_analytics")).toContain("同构靶向变式微练设计");
    expect(getBuiltInSystemPrompt("cohort_learning_analytics")).toContain("evidenceFindings");
    expect(getBuiltInSystemPrompt("cohort_learning_analytics")).toContain("严禁把学生或答卷称作「它」");
    expect(getBuiltInSystemPrompt("history_answer_annotation")).toContain("具体出错动作 + 卷面物理量/关键数值");
    expect(getBuiltInSystemPrompt("history_annotation_synthesis")).toContain("ALL_EFFECTIVE");
    expect(getBuiltInSystemPrompt("history_annotation_synthesis")).not.toContain("漏写重力");
  });

  it("exposes both large and small variants for question-type-sensitive NextGen routes", () => {
    const blindVariants = getBuiltInSystemPromptVariants("nextgen_blind_perception");
    const judgeVariants = getBuiltInSystemPromptVariants("nextgen_rubric_judge");
    const arbiterVariants = getBuiltInSystemPromptVariants("nextgen_conflict_arbiter");

    expect(blindVariants.map((v) => v.key)).toEqual(["large", "small"]);
    expect(blindVariants[0]?.prompt).not.toBe(blindVariants[1]?.prompt);
    expect(judgeVariants.map((v) => v.key)).toEqual(["large", "small"]);
    expect(judgeVariants[0]?.prompt).not.toBe(judgeVariants[1]?.prompt);
    expect(arbiterVariants.map((v) => v.key)).toEqual(["large", "small"]);
    expect(arbiterVariants[0]?.prompt).not.toBe(arbiterVariants[1]?.prompt);

    const allNextGenPrompts = [
      ...blindVariants.map((v) => v.prompt),
      ...judgeVariants.map((v) => v.prompt),
      ...arbiterVariants.map((v) => v.prompt),
      ...getBuiltInSystemPromptVariants("nextgen_rubric_judge", { blindPerceptionEnabled: false }).map((v) => v.prompt)
    ];

    // Ensure all 8 NextGen built-in prompts remain lean (< 1200 chars) and free of exam-specific case patches
    for (const prompt of allNextGenPrompts) {
      expect(prompt.length).toBeLessThan(1200);
      expect(prompt).not.toContain("3.3×10");
      expect(prompt).not.toContain("阳极");
      expect(prompt).not.toContain("2\\sqrt{5}");
      expect(prompt).not.toContain("2√5");
    }

    const s2Small = getBuiltInSystemPrompt("nextgen_rubric_judge", "small", { blindPerceptionEnabled: true });
    const s2Large = getBuiltInSystemPrompt("nextgen_rubric_judge", "large", { blindPerceptionEnabled: true });
    expect(s2Small).toContain("反洗白");
    expect(s2Small).toContain("清晰可见的划除与改写");
    expect(s2Small).toContain("constraintChecks");
    expect(s2Large).toContain("hasPartialScore");
    expect(s2Large).toContain("反洗白");
    expect(s2Large).toContain("constraintChecks");
    expect(s2Large).toContain("pointDecisions 可直接返回 []");

    const arbiterSmall = getBuiltInSystemPrompt("nextgen_conflict_arbiter", "small");
    const arbiterLarge = getBuiltInSystemPrompt("nextgen_conflict_arbiter", "large");
    expect(arbiterSmall).toContain("高倍微距复审仲裁专家");
    expect(arbiterSmall).toContain("characterForensics");
    expect(arbiterLarge).toContain("高倍微距复审仲裁专家");
    expect(arbiterLarge).toContain("characterForensics");

    const directSmall = getBuiltInSystemPrompt("nextgen_rubric_judge", "small", { blindPerceptionEnabled: false });
    const directLarge = getBuiltInSystemPrompt("nextgen_rubric_judge", "large", { blindPerceptionEnabled: false });
    expect(directSmall).toContain("一轮直评");
    expect(directSmall).toContain("将 confidence 降至 < 0.85");
    expect(directSmall).toContain("清晰可见的划除与改写");
    expect(directSmall).toContain("pointDecisions 固定填 []");
    expect(directSmall).toContain("constraintChecks");
    expect(directLarge).toContain("一轮直评");
    expect(directLarge).toContain("hasPartialScore");
    expect(directLarge).toContain("清晰可见的划除与改写");
    expect(directLarge).toContain("constraintChecks");
    expect(directLarge).toContain("pointDecisions 可直接返回 []");
    expect(getBuiltInSystemPromptVariants("nextgen_rubric_judge", { blindPerceptionEnabled: false }).map((v) => v.key)).toEqual([
      "large",
      "small"
    ]);
  });

  it("keeps the Responses Agent prompt OCR-free and single-agent", () => {
    const prompt = getBuiltInSystemPrompt("large_question_responses_agent");

    expect(prompt).toContain("完全不使用 OCR");
    expect(prompt).toContain("inspect_page_tiles");
    expect(prompt).toContain("inspect_page_region");
    expect(prompt).toContain("WebP q90");
    expect(prompt).toContain("后端无条件满分");
    expect(prompt).toContain("相对于完整学生答卷整页的 0–1000 归一化 region");
    expect(prompt).toContain("region 始终必须使用完整学生答卷整页坐标");
    expect(prompt).toContain("严禁返回相对于局部 crop 的坐标");
    expect(prompt).not.toContain("PaddleOCR");
    expect(prompt).not.toContain("子 Agent");
  });
});
