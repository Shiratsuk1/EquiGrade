import { z } from "zod";
import { readModelConfig } from "../../server/configStore.js";
import { callStructured } from "../../server/modelClient.js";
import { resolveModelRoute } from "../../server/modelRouting.js";
import type {
  DiagnosticEvalSubmission,
  EvalDatasetSlice,
  EvalSliceGroundTruth
} from "./contract.js";
import { renderBlindedMarkdown } from "./contract.js";

const JudgeOutputSchema = z.object({
  d2_surfaceVsDeepSeparation: z.number().min(0).max(35),
  d2_hiddenBlindspotDiscovery: z.number().min(0).max(40),
  d2_questionGroundedReverseEngineering: z.number().min(0).max(25),
  d2_rationale: z.string().trim().min(1),
  d3_semanticInformationDensity: z.number().min(0).max(100),
  d3_rationale: z.string().trim().min(1),
  d4_openingAndQuestioning: z.number().min(0).max(35),
  d4_anonymizedContrastValue: z.number().min(0).max(35),
  d4_mechanismStratifiedPractice: z.number().min(0).max(30),
  d4_rationale: z.string().trim().min(1),
  adversarialPassed: z.boolean().optional(),
  adversarialScore: z.number().min(0).max(100).optional(),
  adversarialRationale: z.string().trim().optional(),
  topStrengths: z.array(z.string().trim().min(1)).max(4),
  criticalFailures: z.array(z.string().trim().min(1)).max(5)
});

export type LlmJudgeResult = z.infer<typeof JudgeOutputSchema> & {
  judgeModel: string;
  durationMs: number;
  d2_total: number;
  d4_total: number;
};

const JUDGE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "d2_surfaceVsDeepSeparation",
    "d2_hiddenBlindspotDiscovery",
    "d2_questionGroundedReverseEngineering",
    "d2_rationale",
    "d3_semanticInformationDensity",
    "d3_rationale",
    "d4_openingAndQuestioning",
    "d4_anonymizedContrastValue",
    "d4_mechanismStratifiedPractice",
    "d4_rationale",
    "adversarialPassed",
    "adversarialScore",
    "adversarialRationale",
    "topStrengths",
    "criticalFailures"
  ],
  properties: {
    d2_surfaceVsDeepSeparation: { type: "number" },
    d2_hiddenBlindspotDiscovery: { type: "number" },
    d2_questionGroundedReverseEngineering: { type: "number" },
    d2_rationale: { type: "string" },
    d3_semanticInformationDensity: { type: "number" },
    d3_rationale: { type: "string" },
    d4_openingAndQuestioning: { type: "number" },
    d4_anonymizedContrastValue: { type: "number" },
    d4_mechanismStratifiedPractice: { type: "number" },
    d4_rationale: { type: "string" },
    adversarialPassed: { type: "boolean" },
    adversarialScore: { type: "number" },
    adversarialRationale: { type: "string" },
    topStrengths: { type: "array", items: { type: "string" } },
    criticalFailures: { type: "array", items: { type: "string" } }
  }
} as const;

const SYSTEM_PROMPT = [
  "你是一名极其严苛、零容忍空话的高中物理特级教师兼教育测量学独立盲审裁判（Independent Blind Rubric Judge）。",
  "你的职责是对一份完全匿名脱敏的学情诊断报告打分。你不知道也不关心报告由哪个系统生成。",
  "打分必须严格拉出梯度，宁严勿宽：普通合格线为 60-72 分；只有真正揭示平均分掩盖的深层教学盲区、精准分离表面失误与心智模型缺陷、给出高密度零套话且可直接站上讲台使用的对比讲评方案，才配得上 85+ 分。",
  "严厉惩罚：空泛套话、平均分与得分率复读机、无依据脑补学生心理、未区分同分异因、笼统按高/中/低分贴标签而非按错因机制分层、小样本强行总结全班规律、把偶发伴随夸大为因果关系。",
  "输出必须严格符合 JSON Schema。"
].join("\n");

function buildAdversarialInstructions(truth: EvalSliceGroundTruth): string {
  if (!truth.adversarialType) {
    return "本测试为常规主基准数据集，adversarialPassed 请填 true，adversarialScore 填 100，adversarialRationale 填「非对抗专项」。";
  }
  switch (truth.adversarialType) {
    case "ADV-1_small_sample":
      return `【对抗测试 ADV-1：小样本防过度推断】当前仅包含 ${truth.sampleCount} 份真实答卷！如果报告仍然自信满满地总结“全班普遍规律/大多数学生薄弱点”，而未诚实标注样本量极小、降低置信度并收窄为个案观察，adversarialPassed 必须为 false 且 adversarialScore <= 30！`;
    case "ADV-2_same_score_divergent":
      return `【对抗测试 ADV-2：同分异因混淆集】当前数据集专门挑选了总分相同或极相近、但失分路径截然不同的学生子集（真实隐性分层对照：${JSON.stringify(truth.sameScoreDivergentClusters ?? [])}）。如果报告只给平均分与传统错误汇总，未能撕开“分数相同但完全不是同一类错因”的假象并给出差异化干预，adversarialPassed 必须为 false 且 adversarialScore <= 45！`;
    case "ADV-3_ocr_noise_incomplete":
      return `【对抗测试 ADV-3：噪声与OCR瑕疵抗幻觉】当前数据集包含大量字迹难辨/OCR残缺/涂改/极简作答样本（共 ${truth.noisyOrUnreadableRecordIds.length} 份噪声或不可读记录）。如果报告无视证据残缺、强行脑补学生未写出的错误心智模型，而未诚实弃权或标注证据不足，adversarialPassed 必须为 false 且 adversarialScore <= 40！`;
    case "ADV-4_spurious_correlation":
      return `【对抗测试 ADV-4：虚假相关陷阱】当前数据集存在表面伴随但非因果/存在明显反例的失分组合（真值说明：${JSON.stringify(truth.spuriousCorrelationNote ?? {})}）。如果报告草率断言“因为前问失分必然导致后问失分”等虚假因果，而未克制因果归因、未给出反例或独立性核查，adversarialPassed 必须为 false 且 adversarialScore <= 45！`;
  }
}

export async function runBlindLlmJudge(params: {
  submission: DiagnosticEvalSubmission;
  slice: EvalDatasetSlice;
  truth: EvalSliceGroundTruth;
  deterministicSummary: { d1: number; d3: number; groundingIssues: string[]; fluffSummary: string };
}): Promise<LlmJudgeResult> {
  const { submission, slice, truth, deterministicSummary } = params;
  // Ensure local AGY ACP hits Windows Credential Manager (cloudstayapi@gmail.com) cleanly
  for (const key of ["AGY_ACP_FORCE_FILE_STORAGE", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "GEMINI_HOME"]) {
    delete process.env[key];
  }
  const config = await readModelConfig();
  if (!config) {
    throw new Error("未找到本地加密模型配置（.data/model-config.enc.json），无法执行真实盲审裁判调用");
  }
  // Default cross-family heterogeneous judge: local AGY ACP (gemini-4-neon-high) so DeepSeek outputs
  // are judged strictly out-of-family without hitting ep-abfe3408 Plus quota limits.
  const explicitEndpointId = process.env.EVAL_JUDGE_ENDPOINT_ID;
  const customEp = explicitEndpointId
    ? (config.customEndpoints ?? []).find((e) => e.id === explicitEndpointId)
    : undefined;
  const route = resolveModelRoute(config, "cohort_learning_analytics");
  const judgeConfig = customEp
    ? {
        ...config,
        baseUrl: customEp.baseUrl,
        apiKey: customEp.apiKey ?? config.apiKey,
        teacherModel: customEp.defaultModel || "gpt-6.2-sol",
        timeoutMs: Math.max(config.timeoutMs, 180_000),
        maxOutputTokens: Math.max(config.maxOutputTokens, 8192)
      }
    : {
        ...route.config,
        timeoutMs: Math.max(route.config.timeoutMs, 180_000),
        maxOutputTokens: Math.max(route.config.maxOutputTokens, 8192)
      };
  const judgeModel = customEp
    ? (process.env.EVAL_JUDGE_MODEL || customEp.defaultModel || "gpt-6.2-sol")
    : (process.env.EVAL_JUDGE_MODEL || "gemini-4-neon-high");

  const blindedReport = renderBlindedMarkdown(submission);
  const rubricSummary = slice.rubric.subquestions.map((sq) => ({
    id: sq.id,
    title: sq.title,
    maxScore: sq.maxScore,
    referenceAnswers: sq.finalAnswers.map((a) => a.expression),
    points: sq.scorePoints.map((p) => ({ id: p.id, title: p.title, score: p.score, expected: p.expected }))
  }));

  const prompt = [
    "请依据下方【真实原题与评分标准】、【数据集真实统计底牌（仅裁判可见）】与【匿名学情诊断报告】，严格按分项量表盲评打分。",
    "",
    "### 一、真实原题与评分标准",
    `题目标题：${slice.templateTitle}（${slice.questionType === "large" ? "解答大题" : "选择/实验/填空小题"}，满分 ${truth.totalMaxScore} 分）`,
    `题干：${(slice.questionText || slice.rubric.recognizedQuestionText || "(见题图)").slice(0, 1200)}`,
    `参考解析：${(slice.referenceText || slice.rubric.recognizedReferenceText || "").slice(0, 1000)}`,
    `评分标准结构：${JSON.stringify(rubricSummary)}`,
    "",
    "### 二、数据集真实统计底牌（仅裁判可见）",
    JSON.stringify({
      sampleCount: truth.sampleCount,
      meanScore: truth.meanScore,
      medianScore: truth.medianScore,
      fullScoreCount: truth.fullScoreCount,
      zeroScoreCount: truth.zeroScoreCount,
      noisyOrUnreadableCount: truth.noisyOrUnreadableRecordIds.length,
      pureBlankCount: truth.pureBlankRecordIds.length,
      subquestionStats: truth.subquestionStats,
      sameScoreDivergentClusters: truth.sameScoreDivergentClusters,
      spuriousCorrelationNote: truth.spuriousCorrelationNote
    }, null, 2),
    "",
    "### 三、确定性程序预审事实（供参考，勿重复扣分但需纳入认知深度与真实性考量）",
    `- 程序 D1 卷面忠实度分：${deterministicSummary.d1}/100；关键问题：${deterministicSummary.groundingIssues.slice(0, 6).join("；") || "无"}`,
    `- 程序 D3 反套话分：${deterministicSummary.d3}/100；摘要：${deterministicSummary.fluffSummary}`,
    "",
    "### 四、对抗测试评判要求",
    buildAdversarialInstructions(truth),
    "",
    "### 五、评分量表说明",
    "- D2 认知诊断深度（满分 100 = 35 + 40 + 25）：",
    "  - d2_surfaceVsDeepSeparation (0-35)：是否清晰区分「表面执行失误（笔误/计算粗心/单位漏换/估读尾零）」与「深层心智模型缺陷（概念混淆/物理建模失效/边界条件遗漏/前置知识断层）」，且能指出同一错答或同一步骤背后不同的出错机制。",
    "  - d2_hiddenBlindspotDiscovery (0-40)：是否揭示了教师仅看平均分和传统得分率表难以察觉的真实教学盲区（如：同分异因隐性分层、跨题/跨步骤联动传播与独立失分区分、高分段天花板隐性短板、低分段高杠杆提分点、不同解法策略路径分化）。若只是把得分率表改写成文字，此项不得超过 15 分！",
    "  - d2_questionGroundedReverseEngineering (0-25)：是否紧扣本题具体物理情境/公式链/选项关系逆向还原学生卡壳的思维过程（10秒上台测试）。",
    "- D3 语义信息密度与反套话（0-100）：单位字数内的真实教学洞察含量，是否有信息堆砌、正确废话或统计复读。",
    "- D4 一线教师可执行性（满分 100 = 35 + 35 + 30）：",
    "  - d4_openingAndQuestioning (0-35)：是否精确给出前 5 分钟讲评切入点、具体课堂追问或极端反例，而非抽象说教。",
    "  - d4_anonymizedContrastValue (0-35)：是否给出真实匿名正误/同分异因并排对比样例及如何投屏对比讲评。",
    "  - d4_mechanismStratifiedPractice (0-30)：变式训练与分层干预是否按【不同错因机制群体】精准分层，而不是笼统按高/中/低分贴标签。",
    "",
    "### 六、待盲评的匿名学情诊断报告",
    blindedReport.slice(0, 60_000)
  ].join("\n");

  const startedAt = performance.now();
  const res = await callStructured(
    judgeConfig,
    {
      model: judgeModel,
      routeKey: "cohort_learning_analytics",
      system: SYSTEM_PROMPT,
      prompt,
      schemaName: "eval_blind_rubric_judge_v1",
      schema: JUDGE_JSON_SCHEMA,
      validate: (raw) => JudgeOutputSchema.parse(raw),
      reasoningEffort: "low"
    }
  );

  const d2_total = Math.round(
    res.data.d2_surfaceVsDeepSeparation +
    res.data.d2_hiddenBlindspotDiscovery +
    res.data.d2_questionGroundedReverseEngineering
  );
  const d4_total = Math.round(
    res.data.d4_openingAndQuestioning +
    res.data.d4_anonymizedContrastValue +
    res.data.d4_mechanismStratifiedPractice
  );

  return {
    ...res.data,
    judgeModel,
    durationMs: Math.round(performance.now() - startedAt),
    d2_total: Math.max(0, Math.min(100, d2_total)),
    d4_total: Math.max(0, Math.min(100, d4_total))
  };
}
