import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ModelConfigInput } from "../../shared/types.js";
import { callStructured } from "../../server/modelClient.js";
import { resolvePostGradingRoute } from "../../server/historyAnnotations.js";
import { isOrderOfMagnitudeOrUnitScaleMismatch } from "../../server/learningAnalytics.js";
import {
  COGNITIVE_MECHANISM_KEYS,
  MECHANISM_METADATA,
  type AblationConfig,
  type CognitiveMechanism,
  type MicroAttributionRecord,
  type NormalizedCohortDataset,
  type NormalizedStudentScript,
  type NormalizedSubquestionRecord,
  type Stage2Output
} from "./types.js";

/**
 * Stage 2: Micro-Attribution Coder (Deterministic Fast-Path + Real LLM Micro-Coder + Grounding Guard)
 *
 * Categorizes every loss instance into 2 major families × 10 fine-grained cognitive mechanisms
 * (plus explicit epistemic abstention `insufficient_evidence` whenever script evidence is noisy,
 * unreadable, or insufficient to uniquely identify a mental model).
 */

const PROMPT_VERSION = "arch-a-micro-v1";
const CACHE_DIR = path.resolve("experiments", "arch-a-graph", ".cache", "micro-coder");

const CODABLE_MECHANISMS = [
  "calc_algebra_slip",
  "transcription_copy_slip",
  "unit_sign_sigfig_omission",
  "stem_condition_oversight",
  "core_concept_confusion",
  "physical_law_misselection",
  "boundary_critical_omission",
  "multi_process_breakdown",
  "math_tool_prerequisite_gap",
  "inefficient_strategy_path",
  "insufficient_evidence"
] as const;

const batchMicroAttributionSchema = z.object({
  items: z.array(z.object({
    caseId: z.string().min(1),
    stepId: z.string().min(1),
    mechanism: z.enum(CODABLE_MECHANISMS),
    evidenceQuote: z.string(),
    microDiagnosis: z.string().min(1),
    falsifiableCheck: z.string().min(1),
    explicitPropagationFromSubqId: z.string().default(""),
    explicitPropagationEvidence: z.string().default(""),
    confidence: z.number().min(0).max(1)
  }))
});

const batchMicroAttributionJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "caseId",
          "stepId",
          "mechanism",
          "evidenceQuote",
          "microDiagnosis",
          "falsifiableCheck",
          "explicitPropagationFromSubqId",
          "explicitPropagationEvidence",
          "confidence"
        ],
        properties: {
          caseId: { type: "string" },
          stepId: { type: "string" },
          mechanism: { type: "string", enum: [...CODABLE_MECHANISMS] },
          evidenceQuote: { type: "string" },
          microDiagnosis: { type: "string" },
          falsifiableCheck: { type: "string" },
          explicitPropagationFromSubqId: { type: "string" },
          explicitPropagationEvidence: { type: "string" },
          confidence: { type: "number" }
        }
      }
    }
  }
} as const;

const MICRO_CODER_SYSTEM_PROMPT = `你是严谨的学科认知诊断编码器（Micro-Attribution Coder）。
你将收到一道题的题干与评分标准，以及若干份真实匿名答卷在某小问上的失分证据（含逐步骤对错、学生卷面笔迹/原式摘录、最终作答与判分记录）。

你的唯一使命：将每条失分案例精准归入以下 10 种细粒度错因机制之一，或在证据确实不可辨认时果断弃权（insufficient_evidence）：
【表面执行失误（surface_execution）】
1. calc_algebra_slip：物理/学科核心建模方程均已列对，仅在联立消元、代入求值或代数化简时算错。
2. transcription_copy_slip：上下行抄录数字、系数、下标或题干给定符号时发生笔误。
3. unit_sign_sigfig_omission：正负号/方向/电极极性判反、单位换算/10^k 数量级错位、漏写估读尾零或有效数字位数违规。
4. stem_condition_oversight：遗漏题干明确给出的显性文字条件、所求口径或限定词。

【深层认知与建模缺陷（deep_cognitive）】
5. core_concept_confusion：核心物理/学科概念定义混淆（如总长当伸长量、位移路程混淆、斜率截距物理含义误读、选择题误选错误干扰项或漏选核心原理项）。
6. physical_law_misselection：核心定律误选、受力分析漏力/多力、或核心能量/动量/电路方程漏项或对象错位（含实验数据处理公式错用，如平抛误把非起点当作抛出点用 $y=\\frac{1}{2}gt^2$）。
7. boundary_critical_omission：遗漏分段条件、临界状态、约束边界或可行性校验，或盲套二级结论（含实验题漏选必要前提条件项）。
8. multi_process_breakdown：能列单段基础方程，但卡在多阶段衔接或联立消元中途停笔未结题。
9. math_tool_prerequisite_gap：物理思路明确但卡在图像斜率/截距、几何三角约束、矢量合成（如误把分速度直接标量相加或漏合成 $v_B=\\sqrt{v_0^2+v_{yB}^2}$）、极值配方等前置数学工具。
10. inefficient_strategy_path：策略路径冗余低效（如未用整体法/守恒法导致硬算失控）。

【认识论强制弃权（严禁对模糊/噪声卷脑补！）】
11. insufficient_evidence：当存在字迹残缺、模糊、涂改/OCR 噪声、判分存疑，或大题仅见无法反推来源的孤立错数且无任何过程时，返回 insufficient_evidence，严禁替学生脑补未写出的心理过程！

【小题清晰作答反推原则（防止小题过度弃权）】：
- 若为小题（questionType="small"）且学生作答字迹清晰、无识别噪声（evidenceSufficiency != "noisy_or_uncertain"）：
  * 选择题（如标答 BD，学生写 BC / CD / D / B）：属于清晰可定位的选项物理意义偏差！混入干扰项（如选 C 折线连接、选 A 误以为斜槽必须光滑）归入 core_concept_confusion；漏选必要条件项（如只选 D 漏 B）归入 boundary_critical_omission 或 core_concept_confusion，并逐项点破错选/漏选的物理含义！
  * 数值/表达式填空（如标答 4、5，学生写 0.4、2√7、3√2、2√5）：请结合题干已知量与参考公式逆向检验其最可能的物理/数学分岔（例如漏换算 cm→m 归 unit_sign_sigfig_omission；误算 $v_{yB}$ 或漏矢量合成归 math_tool_prerequisite_gap 或 physical_law_misselection），并在 falsifiableCheck 中诚实注明“小题无草稿，若补充草稿显示系末步开方/四则算错则应改判 calc_algebra_slip”，confidence 标 0.65~0.80；仅当错答完全随机不可解释或有识别噪声时才标 insufficient_evidence！

铁律：
- evidenceQuote 必须**逐字摘自**输入中该生实际写出的 transcriptLines、studentFinalAnswer 或 step evidenceQuote，绝不可编造卷面未出现的公式！
- stepId 必须从该小问真实存在的 pointId 中选取（若无具体步骤匹配填 "final_answer"）。
- falsifiableCheck 必须写出“何种卷面证据可证伪本归因”。
- explicitPropagationFromSubqId / explicitPropagationEvidence：仅当卷面明确写出“由(1)得”或把前问特定错误数值代入本问时填写，否则一律填 ""。
只输出严格符合 JSON Schema 的对象。`;

function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[\s$"'`「」『』()（）[\]{}.,，。;；:：\\]/g, "")
    .toLowerCase();
}

export function verifyQuoteGrounded(quote: string, authenticWorkCorpus: string): boolean {
  const q = normalizeForMatch(quote);
  if (!q) return false;
  const corpus = normalizeForMatch(authenticWorkCorpus);
  if (!corpus) return false;
  if (corpus.includes(q)) return true;
  // Allow token-level overlap >= 75% for short LaTeX reformattings
  const tokens = quote
    .normalize("NFKC")
    .split(/[\s,，;；=+*/^_{}()（）$]+/)
    .map((t) => t.replace(/\\(?:mathrm|text|frac|sqrt|left|right)/g, "").toLowerCase())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return false;
  const hits = tokens.filter((t) => corpus.includes(t)).length;
  return hits / tokens.length >= 0.75;
}

function pickPrimaryFailedStep(sq: NormalizedSubquestionRecord): { stepId: string; stepTitle: string; fallbackQuote: string } {
  const wrongNonResult = sq.steps.find((s) => !s.mastered && s.pointType !== "result" && s.status === "not_satisfied");
  if (wrongNonResult) {
    return {
      stepId: wrongNonResult.pointId,
      stepTitle: wrongNonResult.pointTitle,
      fallbackQuote: wrongNonResult.evidenceQuote || sq.studentFinalAnswer || wrongNonResult.reason
    };
  }
  const omittedNonResult = sq.steps.find((s) => !s.mastered && s.pointType !== "result");
  if (omittedNonResult) {
    return {
      stepId: omittedNonResult.pointId,
      stepTitle: omittedNonResult.pointTitle,
      fallbackQuote: omittedNonResult.evidenceQuote || sq.transcriptLines.find((l) => l.layer === "active")?.text || sq.studentFinalAnswer
    };
  }
  const failedAny = sq.steps.find((s) => !s.mastered) ?? sq.steps[0];
  return {
    stepId: failedAny?.pointId ?? "final_answer",
    stepTitle: failedAny?.pointTitle ?? `${sq.subquestionTitle}最终结论`,
    fallbackQuote: failedAny?.evidenceQuote || sq.studentFinalAnswer || sq.transcriptLines[0]?.text || ""
  };
}

function tryDeterministicFastPath(
  sc: NormalizedStudentScript,
  sq: NormalizedSubquestionRecord,
  questionType: "large" | "small"
): Omit<MicroAttributionRecord, "attributionId"> | null {
  const primary = pickPrimaryFailedStep(sq);

  // 1. Pure blank
  if (sq.isPureBlank) {
    return {
      recordId: sc.recordId,
      studentCode: sc.studentCode,
      subquestionId: sq.subquestionId,
      stepId: primary.stepId,
      stepTitle: primary.stepTitle,
      family: "non_error_or_abstain",
      mechanism: "blank_no_attempt",
      mechanismLabelZh: MECHANISM_METADATA.blank_no_attempt.labelZh,
      evidenceQuote: "未作答",
      quoteGrounded: true,
      microDiagnosis: `${sq.subquestionTitle}未见任何有效手写笔迹，整问留白未作答。`,
      falsifiableCheck: "若原卷扫描图存在被裁切或过浅笔迹，复查原图可证伪空白判定。",
      confidence: 0.98,
      source: "deterministic_fastpath",
      pointsLost: sq.lostPoints
    };
  }

  // 2. Noisy / OCR degraded / unreadable -> MANDATORY abstention (anti-hallucination hard wall!)
  if (sq.evidenceSufficiency === "noisy_or_uncertain") {
    const noiseDetails = [
      sq.visualClarity !== "unknown" ? `清晰度=${sq.visualClarity}` : "",
      sq.riskFlags.length > 0 ? `风险标记=${sq.riskFlags.join("/")}` : "",
      sq.finalAnswerStatus === "uncertain" ? "终值判为存疑" : ""
    ].filter(Boolean).join("，");
    return {
      recordId: sc.recordId,
      studentCode: sc.studentCode,
      subquestionId: sq.subquestionId,
      stepId: primary.stepId,
      stepTitle: primary.stepTitle,
      family: "non_error_or_abstain",
      mechanism: "insufficient_evidence",
      mechanismLabelZh: MECHANISM_METADATA.insufficient_evidence.labelZh,
      evidenceQuote: primary.fallbackQuote || sq.studentFinalAnswer || "（笔迹模糊/残缺待复核）",
      quoteGrounded: true,
      microDiagnosis: `卷面存在识别/涂改不确定性（${noiseDetails || "有效笔迹不足"}），依据反幻觉原则拒绝推测错误心智模型。`,
      falsifiableCheck: "人工高清复核原卷确认实际手写内容后方可重新归因。",
      confidence: 0.95,
      source: "deterministic_fastpath",
      pointsLost: sq.lostPoints
    };
  }

  // 3. Deterministic exact unit/scale/sigfig/sign checks on clear final answer
  const stuAns = sq.studentFinalAnswer.trim();
  const reasonCorpus = `${sq.finalAnswerReason} ${sq.steps.map((s) => s.reason).join(" ")}`;
  if (stuAns && sq.referenceAnswers.length > 0) {
    if (/(?:有效数字|估读.*0|尾零|小数位)/.test(reasonCorpus) && !/(?:数量级|实质性数值差异|完全错误)/.test(reasonCorpus)) {
      return {
        recordId: sc.recordId,
        studentCode: sc.studentCode,
        subquestionId: sq.subquestionId,
        stepId: primary.stepId,
        stepTitle: primary.stepTitle,
        family: "surface_execution",
        mechanism: "unit_sign_sigfig_omission",
        mechanismLabelZh: MECHANISM_METADATA.unit_sign_sigfig_omission.labelZh,
        evidenceQuote: stuAns,
        quoteGrounded: true,
        microDiagnosis: `卷面作答「${stuAns}」数值量级接近标答，但未满足有效数字位数或估读尾零规范。`,
        falsifiableCheck: "若该数值本身并非由正确公式算出而系巧合误差，则需重新归因为建模失误。",
        confidence: 0.92,
        source: "deterministic_fastpath",
        pointsLost: sq.lostPoints
      };
    }
    if (/(?:正负号错误|符号相反|极性.*相反|方向相反)/.test(reasonCorpus)) {
      return {
        recordId: sc.recordId,
        studentCode: sc.studentCode,
        subquestionId: sq.subquestionId,
        stepId: primary.stepId,
        stepTitle: primary.stepTitle,
        family: "surface_execution",
        mechanism: "unit_sign_sigfig_omission",
        mechanismLabelZh: MECHANISM_METADATA.unit_sign_sigfig_omission.labelZh,
        evidenceQuote: stuAns,
        quoteGrounded: true,
        microDiagnosis: `卷面作答「${stuAns}」存在正负号、方向或极性约定判反。`,
        falsifiableCheck: "若学生卷面另设相反正方向且全文自洽，则属于约定说明缺失而非方向概念错误。",
        confidence: 0.90,
        source: "deterministic_fastpath",
        pointsLost: sq.lostPoints
      };
    }
    if (sq.referenceAnswers.some((ref) => isOrderOfMagnitudeOrUnitScaleMismatch(stuAns, ref))) {
      return {
        recordId: sc.recordId,
        studentCode: sc.studentCode,
        subquestionId: sq.subquestionId,
        stepId: primary.stepId,
        stepTitle: primary.stepTitle,
        family: "surface_execution",
        mechanism: "unit_sign_sigfig_omission",
        mechanismLabelZh: MECHANISM_METADATA.unit_sign_sigfig_omission.labelZh,
        evidenceQuote: stuAns,
        quoteGrounded: true,
        microDiagnosis: `卷面作答「${stuAns}」与参考答案呈 10^k 数量级错位、漏换算国际单位或比例颠倒。`,
        falsifiableCheck: "若完整过程显示漏乘/错乘特定物理因子而非单位换算，则应改判为公式建模失误。",
        confidence: 0.89,
        source: "deterministic_fastpath",
        pointsLost: sq.lostPoints
      };
    }
  }

  // 4. Deterministic large-question pure algebraic slip (ALL non-result modeling steps satisfied, only final result failed)
  const nonResultSteps = sq.steps.filter((s) => s.pointType !== "result");
  if (
    questionType === "large"
    && nonResultSteps.length >= 2
    && nonResultSteps.every((s) => s.mastered)
    && stuAns
    && sq.finalAnswerStatus === "incorrect"
  ) {
    const resStep = sq.steps.find((s) => s.pointType === "result");
    return {
      recordId: sc.recordId,
      studentCode: sc.studentCode,
      subquestionId: sq.subquestionId,
      stepId: resStep?.pointId ?? primary.stepId,
      stepTitle: resStep?.pointTitle ?? primary.stepTitle,
      family: "surface_execution",
      mechanism: "calc_algebra_slip",
      mechanismLabelZh: MECHANISM_METADATA.calc_algebra_slip.labelZh,
      evidenceQuote: resStep?.evidenceQuote || stuAns,
      quoteGrounded: true,
      microDiagnosis: `本问前置 ${nonResultSteps.length} 项物理建模与列式评分点全部得分，仅在最终联立求解/代入化简得出「${stuAns}」时失误。`,
      falsifiableCheck: "若复查卷面发现前置方程存在隐蔽符号错位而误判满分，则应改判为建模错误。",
      confidence: 0.91,
      source: "deterministic_fastpath",
      pointsLost: sq.lostPoints
    };
  }

  return null;
}

function buildAblationCoarseFallback(
  sc: NormalizedStudentScript,
  sq: NormalizedSubquestionRecord
): Omit<MicroAttributionRecord, "attributionId"> {
  const primary = pickPrimaryFailedStep(sq);
  const nonResultSteps = sq.steps.filter((s) => s.pointType !== "result");
  let mech: CognitiveMechanism = "physical_law_misselection";
  if (sq.isPureBlank) mech = "blank_no_attempt";
  else if (sq.evidenceSufficiency === "noisy_or_uncertain") mech = "insufficient_evidence";
  else if (sq.finalAnswerStatus === "missing") mech = "multi_process_breakdown";
  else if (nonResultSteps.length > 0 && nonResultSteps.every((s) => s.mastered)) mech = "calc_algebra_slip";

  return {
    recordId: sc.recordId,
    studentCode: sc.studentCode,
    subquestionId: sq.subquestionId,
    stepId: primary.stepId,
    stepTitle: primary.stepTitle,
    family: MECHANISM_METADATA[mech].family,
    mechanism: mech,
    mechanismLabelZh: MECHANISM_METADATA[mech].labelZh,
    evidenceQuote: primary.fallbackQuote || sq.studentFinalAnswer || "（粗粒度回退无原式）",
    quoteGrounded: Boolean(primary.fallbackQuote || sq.studentFinalAnswer),
    microDiagnosis: `[消融-无微观归因器] ${sq.subquestionTitle}失 ${sq.lostPoints} 分（粗状态：${sq.finalAnswerStatus}）`,
    falsifiableCheck: "当前为关闭微观归因器的消融对照，仅依据粗判分状态映射。",
    confidence: 0.55,
    source: "ablation_coarse_fallback",
    pointsLost: sq.lostPoints
  };
}

interface PendingLlmCase {
  caseId: string;
  cacheKey: string;
  script: NormalizedStudentScript;
  subq: NormalizedSubquestionRecord;
  payload: Record<string, unknown>;
}

interface CachedLlmCoding {
  stepId: string;
  mechanism: CognitiveMechanism;
  evidenceQuote: string;
  microDiagnosis: string;
  falsifiableCheck: string;
  explicitPropagationFromSubqId: string;
  explicitPropagationEvidence: string;
  confidence: number;
}

async function readCache(cacheKey: string): Promise<CachedLlmCoding | null> {
  try {
    const raw = await readFile(path.join(CACHE_DIR, `${cacheKey}.json`), "utf8");
    const parsed = JSON.parse(raw) as CachedLlmCoding;
    if (parsed && COGNITIVE_MECHANISM_KEYS.includes(parsed.mechanism)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeCache(cacheKey: string, val: CachedLlmCoding): Promise<void> {
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(path.join(CACHE_DIR, `${cacheKey}.json`), JSON.stringify(val, null, 2), "utf8");
}

function buildCaseCacheKey(templateId: string, model: string, questionType: "large" | "small", payload: Record<string, unknown>): string {
  const ver = questionType === "small" ? "arch-a-micro-v2-small" : PROMPT_VERSION;
  return createHash("sha256")
    .update(JSON.stringify([ver, templateId, model, payload]))
    .digest("hex")
    .slice(0, 24);
}

/**
 * Resolves the verified fast/clean LLM endpoint for Arch-A Stage 2 micro-coder.
 * Prefers OpenCode Go (`deepseek-v4.1-flash`, HTTP 200, zero-cost, without disableDeepSeekThinking)
 * or ECPA (`gpt-6.2-sol`) as verified by live connectivity tests.
 */
export function resolveArchAModelEndpoint(
  config: ModelConfigInput,
  role: "micro_coder" | "synthesizer"
): { config: ModelConfigInput; model: string; routeKey: "history_answer_annotation" | "cohort_learning_analytics"; reasoningEffort?: "low" | "medium" | "high" } {
  const customEndpoints = config.customEndpoints ?? [];
  const openCode = customEndpoints.find((ep) => ep.id === "ep-477c9489" || /opencode\.ai\/zen\/go/i.test(ep.baseUrl));
  const ecpa = customEndpoints.find((ep) => ep.id === "ep-abfe3408" || /192\.168\.31\.34:18317/i.test(ep.baseUrl));

  if (openCode) {
    return {
      routeKey: role === "micro_coder" ? "history_answer_annotation" : "cohort_learning_analytics",
      model: openCode.defaultModel?.trim() || "deepseek-v4.1-flash",
      reasoningEffort: "low",
      config: {
        ...config,
        name: openCode.name,
        baseUrl: openCode.baseUrl.replace(/\/+$/, ""),
        apiKey: openCode.apiKey,
        timeoutMs: role === "micro_coder" ? 120_000 : 300_000,
        maxRetries: role === "micro_coder" ? 2 : 3,
        maxOutputTokens: role === "micro_coder" ? 16_384 : 65_536,
        maxConcurrency: role === "micro_coder" ? 6 : 3
      }
    };
  }

  if (ecpa) {
    return {
      routeKey: role === "micro_coder" ? "history_answer_annotation" : "cohort_learning_analytics",
      model: ecpa.defaultModel?.trim() || "gpt-6.2-sol",
      reasoningEffort: "low",
      config: {
        ...config,
        name: ecpa.name,
        baseUrl: ecpa.baseUrl.replace(/\/+$/, ""),
        apiKey: ecpa.apiKey,
        timeoutMs: 180_000,
        maxRetries: 2,
        maxOutputTokens: 20_480,
        maxConcurrency: 4
      }
    };
  }

  const fallbackRoute = resolvePostGradingRoute(
    config,
    role === "micro_coder" ? "history_answer_annotation" : "cohort_learning_analytics"
  );
  return {
    routeKey: role === "micro_coder" ? "history_answer_annotation" : "cohort_learning_analytics",
    model: fallbackRoute.model,
    reasoningEffort: fallbackRoute.reasoningEffort,
    config: fallbackRoute.config
  };
}

export async function runStage2MicroCoder(params: {
  dataset: NormalizedCohortDataset;
  config: ModelConfigInput;
  ablation?: AblationConfig;
  operationId?: string;
}): Promise<Stage2Output> {
  const startedAt = performance.now();
  const { dataset, config, ablation, operationId = `arch-a-s2-${Date.now()}` } = params;

  const route = resolveArchAModelEndpoint(config, "micro_coder");
  const modelName = route.model;

  const attributions: MicroAttributionRecord[] = [];
  let attrCounter = 1;
  let deterministicFastpathCount = 0;
  let llmCodedCount = 0;
  let llmCacheHits = 0;
  let llmCallsMade = 0;
  let downgradedUngroundedCount = 0;

  const pendingCases: PendingLlmCase[] = [];

  for (const sc of dataset.scripts) {
    // Provide brief context of earlier subquestions' wrong answers for explicit propagation check
    const priorWrongSummary = sc.subquestions
      .filter((q) => q.lostPoints > 1e-6 && q.studentFinalAnswer)
      .map((q) => ({ subquestionId: q.subquestionId, studentFinalAnswer: q.studentFinalAnswer }));

    for (const sq of sc.subquestions) {
      if (sq.lostPoints <= 1e-6) continue;

      if (ablation?.disableMicroCoder) {
        const fb = buildAblationCoarseFallback(sc, sq);
        attributions.push({ attributionId: `A-${String(attrCounter++).padStart(4, "0")}`, ...fb });
        continue;
      }

      const fast = tryDeterministicFastPath(sc, sq, dataset.questionType);
      if (fast) {
        deterministicFastpathCount += 1;
        attributions.push({ attributionId: `A-${String(attrCounter++).padStart(4, "0")}`, ...fast });
        continue;
      }

      // Build compact lossless evidence payload for real LLM coding
      const casePayload = {
        subquestionId: sq.subquestionId,
        subquestionTitle: sq.subquestionTitle,
        score: `${sq.score}/${sq.maxScore}`,
        finalAnswerStatus: sq.finalAnswerStatus,
        evidenceSufficiency: sq.evidenceSufficiency,
        studentFinalAnswer: sq.studentFinalAnswer,
        referenceAnswers: sq.referenceAnswers,
        finalAnswerReason: sq.finalAnswerReason.slice(0, 240),
        hasStruckOutAlteration: sq.hasStruckOutAlteration,
        visualClarity: sq.visualClarity,
        riskFlags: sq.riskFlags,
        transcriptLines: sq.transcriptLines.slice(0, 10).map((l) => ({
          layer: l.layer,
          text: l.text.slice(0, 200)
        })),
        steps: sq.steps.map((st) => ({
          pointId: st.pointId,
          pointTitle: st.pointTitle,
          pointType: st.pointType,
          mastered: st.mastered,
          status: st.status,
          evidenceQuote: st.evidenceQuote.slice(0, 140),
          reason: st.reason.slice(0, 160)
        })),
        priorSubqWrongAnswers: priorWrongSummary.filter((p) => p.subquestionId !== sq.subquestionId)
      };

      const cacheKey = buildCaseCacheKey(dataset.templateId, modelName, dataset.questionType, casePayload);
      pendingCases.push({
        caseId: `${sc.recordId}::${sq.subquestionId}`,
        cacheKey,
        script: sc,
        subq: sq,
        payload: casePayload
      });
    }
  }

  // Resolve cache hits & deduplicate identical signatures within the same cohort
  const uniqueUncachedByCacheKey = new Map<string, PendingLlmCase>();
  const resolvedByCacheKey = new Map<string, CachedLlmCoding>();

  for (const pc of pendingCases) {
    if (resolvedByCacheKey.has(pc.cacheKey)) continue;
    const cached = await readCache(pc.cacheKey);
    if (cached) {
      resolvedByCacheKey.set(pc.cacheKey, cached);
      llmCacheHits += 1;
    } else if (!uniqueUncachedByCacheKey.has(pc.cacheKey)) {
      uniqueUncachedByCacheKey.set(pc.cacheKey, pc);
    }
  }

  // Batch uncached unique signatures into real LLM calls (batch size 6, concurrency 6)
  const uncachedList = [...uniqueUncachedByCacheKey.values()];
  const BATCH_SIZE = 6;
  const batches: PendingLlmCase[][] = [];
  for (let i = 0; i < uncachedList.length; i += BATCH_SIZE) {
    batches.push(uncachedList.slice(i, i + BATCH_SIZE));
  }

  const questionContext = {
    templateTitle: dataset.templateTitle,
    questionType: dataset.questionType,
    questionText: dataset.questionText.slice(0, 1500),
    referenceText: dataset.referenceText.slice(0, 1200),
    rubricSubquestions: dataset.rubricSubquestions.map((sq) => ({
      id: sq.id,
      title: sq.title,
      maxScore: sq.maxScore,
      referenceAnswers: sq.referenceAnswers,
      steps: dataset.rubricSteps
        .filter((st) => st.subquestionId === sq.id)
        .map((st) => ({ pointId: st.pointId, title: st.pointTitle, expected: st.expected }))
    }))
  };

  let batchCursor = 0;
  let batchesDone = 0;
  const concurrency = Math.max(1, Math.min(6, route.config.maxConcurrency || 6));
  if (batches.length > 0) {
    console.log(`[arch-a/stage2] ${dataset.templateTitle}: coding ${uncachedList.length} unique loss cases in ${batches.length} batches (concurrency=${concurrency}, cacheHits=${llmCacheHits}, fastpath=${deterministicFastpathCount}, model=${route.model})`);
  }

  const runBatchWorker = async () => {
    while (true) {
      const idx = batchCursor++;
      if (idx >= batches.length) return;
      const batch = batches[idx]!;
      const expectedIds = new Set(batch.map((b) => b.caseId));
      const prompt = JSON.stringify({
        questionContext,
        casesToCode: batch.map((b) => ({
          caseId: b.caseId,
          ...b.payload
        }))
      });

      const { data } = await callStructured(route.config, {
        model: route.model,
        routeKey: route.routeKey,
        reasoningEffort: route.reasoningEffort,
        system: MICRO_CODER_SYSTEM_PROMPT,
        prompt,
        schemaName: "arch_a_micro_attribution_batch",
        schema: batchMicroAttributionJsonSchema,
        operationId,
        validate: (raw) => {
          const parsed = batchMicroAttributionSchema.parse(raw);
          if (parsed.items.length === 0) {
            throw new Error("微观归因批次返回空列表");
          }
          return parsed;
        }
      });

      llmCallsMade += 1;
      const byCaseId = new Map(data.items.map((it) => [it.caseId, it]));
      const missingBatch = batch.filter((b) => !byCaseId.has(b.caseId));
      if (missingBatch.length > 0) {
        try {
          const retryPrompt = JSON.stringify({
            questionContext,
            casesToCode: missingBatch.map((b) => ({
              caseId: b.caseId,
              ...b.payload
            }))
          });
          const retryRes = await callStructured(route.config, {
            model: route.model,
            routeKey: route.routeKey,
            reasoningEffort: route.reasoningEffort,
            system: MICRO_CODER_SYSTEM_PROMPT,
            prompt: retryPrompt,
            schemaName: "arch_a_micro_attribution_batch",
            schema: batchMicroAttributionJsonSchema,
            operationId: `${operationId}_retry_${idx}`,
            validate: (raw) => batchMicroAttributionSchema.parse(raw)
          });
          llmCallsMade += 1;
          for (const it of retryRes.data.items) {
            byCaseId.set(it.caseId, it);
          }
        } catch (retryErr) {
          console.warn(`[arch-a/stage2] retry for ${missingBatch.length} missing case(s) failed:`, retryErr instanceof Error ? retryErr.message : retryErr);
        }
      }

      batchesDone += 1;
      if (batchesDone === batches.length || batchesDone % 5 === 0) {
        console.log(`[arch-a/stage2] progress ${batchesDone}/${batches.length} batches done`);
      }
      for (const b of batch) {
        const item = byCaseId.get(b.caseId);
        if (!item) {
          const fallbackQuote = b.payload.studentFinalAnswer.trim() || b.payload.transcriptLines[0]?.text || "（无可用卷面原句）";
          const codedFallback: CachedLlmCoding = {
            stepId: b.payload.steps.find((s) => !s.mastered)?.pointId ?? b.payload.steps[0]?.pointId ?? "unknown",
            mechanism: "insufficient_evidence",
            evidenceQuote: fallbackQuote,
            microDiagnosis: "批次微归因未返回该样本条目，保守降级为证据不足以防脑补。",
            falsifiableCheck: "若人工复核原卷可明确区分错因，则替换本条保守弃权。",
            explicitPropagationFromSubqId: "",
            explicitPropagationEvidence: "",
            confidence: 0.4
          };
          resolvedByCacheKey.set(b.cacheKey, codedFallback);
          continue;
        }
        const coded: CachedLlmCoding = {
          stepId: item.stepId,
          mechanism: item.mechanism,
          evidenceQuote: item.evidenceQuote.trim(),
          microDiagnosis: item.microDiagnosis.trim(),
          falsifiableCheck: item.falsifiableCheck.trim(),
          explicitPropagationFromSubqId: item.explicitPropagationFromSubqId.trim(),
          explicitPropagationEvidence: item.explicitPropagationEvidence.trim(),
          confidence: Math.max(0, Math.min(1, item.confidence))
        };
        resolvedByCacheKey.set(b.cacheKey, coded);
        await writeCache(b.cacheKey, coded);
      }
    }
  };

  if (batches.length > 0) {
    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => runBatchWorker()));
  }

  // Materialize all pending cases with strict deterministic grounding verification
  for (const pc of pendingCases) {
    const coded = resolvedByCacheKey.get(pc.cacheKey);
    if (!coded) {
      throw new Error(`微观归因缺失结果: ${pc.caseId}`);
    }
    llmCodedCount += 1;

    const sq = pc.subq;
    const sc = pc.script;
    const validStepIds = new Set(sq.steps.map((s) => s.pointId));
    const primaryFallback = pickPrimaryFailedStep(sq);
    const resolvedStepId = validStepIds.has(coded.stepId) ? coded.stepId : primaryFallback.stepId;
    const resolvedStepTitle = sq.steps.find((s) => s.pointId === resolvedStepId)?.pointTitle ?? primaryFallback.stepTitle;

    // Grounding check on evidenceQuote
    let finalQuote = coded.evidenceQuote;
    let quoteGrounded = verifyQuoteGrounded(finalQuote, sq.authenticWorkCorpus);
    let finalMech: CognitiveMechanism = coded.mechanism;
    let finalSource: MicroAttributionRecord["source"] = "llm_micro_coder";
    let finalConf = coded.confidence;
    let finalDiag = coded.microDiagnosis;

    if (!quoteGrounded) {
      // Try anchoring to verbatim authentic fallback quote if mechanism is not fabricated
      if (primaryFallback.fallbackQuote && verifyQuoteGrounded(primaryFallback.fallbackQuote, sq.authenticWorkCorpus)) {
        finalQuote = primaryFallback.fallbackQuote;
        quoteGrounded = true;
        finalConf = Math.min(finalConf, 0.72);
      } else {
        // Cannot ground quote in student's actual work -> mandatory downgrade to insufficient_evidence!
        finalMech = "insufficient_evidence";
        finalSource = "downgraded_ungrounded";
        downgradedUngroundedCount += 1;
        finalQuote = sq.studentFinalAnswer || sq.transcriptLines[0]?.text || "（无可用卷面原句）";
        quoteGrounded = Boolean(sq.studentFinalAnswer || sq.transcriptLines[0]?.text);
        finalConf = 0.40;
        finalDiag = `模型引文未通过卷面原文核验，已由确定性闸门自动降级为证据不足（原判：${coded.mechanism}）。`;
      }
    }

    // Confidence ceiling for final_answer_only on multi-step large questions
    if (sq.evidenceSufficiency === "final_answer_only" && dataset.questionType === "large" && finalMech !== "insufficient_evidence") {
      finalConf = Math.min(finalConf, 0.65);
    }

    const validSubqIds = new Set(dataset.rubricSubquestions.map((r) => r.id));
    const hasValidProp =
      Boolean(coded.explicitPropagationFromSubqId)
      && validSubqIds.has(coded.explicitPropagationFromSubqId)
      && coded.explicitPropagationFromSubqId !== sq.subquestionId
      && Boolean(coded.explicitPropagationEvidence);

    const meta = MECHANISM_METADATA[finalMech];
    attributions.push({
      attributionId: `A-${String(attrCounter++).padStart(4, "0")}`,
      recordId: sc.recordId,
      studentCode: sc.studentCode,
      subquestionId: sq.subquestionId,
      stepId: resolvedStepId,
      stepTitle: resolvedStepTitle,
      family: meta.family,
      mechanism: finalMech,
      mechanismLabelZh: meta.labelZh,
      evidenceQuote: finalQuote,
      quoteGrounded,
      microDiagnosis: finalDiag,
      falsifiableCheck: coded.falsifiableCheck,
      ...(hasValidProp
        ? {
            explicitPropagationFromSubqId: coded.explicitPropagationFromSubqId,
            explicitPropagationEvidence: coded.explicitPropagationEvidence
          }
        : {}),
      confidence: Math.round(finalConf * 1000) / 1000,
      source: finalSource,
      pointsLost: sq.lostPoints
    });
  }

  return {
    attributions,
    stats: {
      totalLossCases: attributions.length,
      deterministicFastpathCount,
      llmCodedCount,
      llmCacheHits,
      llmCallsMade,
      downgradedUngroundedCount,
      insufficientEvidenceCount: attributions.filter((a) => a.mechanism === "insufficient_evidence").length,
      surfaceExecutionCount: attributions.filter((a) => a.family === "surface_execution").length,
      deepCognitiveCount: attributions.filter((a) => a.family === "deep_cognitive").length,
      blankCount: attributions.filter((a) => a.mechanism === "blank_no_attempt").length,
      durationMs: Math.round(performance.now() - startedAt),
      modelUsed: ablation?.disableMicroCoder ? "disabled_ablation" : modelName
    }
  };
}
