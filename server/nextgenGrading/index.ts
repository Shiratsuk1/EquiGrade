import { createHash } from "node:crypto";
import { getBuiltInSystemPrompt } from "../../shared/modelPrompts.js";
import { isPlaceholderMaterialText } from "../../shared/rubricTitle.js";
import { DEFAULT_QUESTION_TYPE } from "../../shared/types.js";
import type {
  GradingResult,
  ModelConfigInput,
  NextGenConflictTrigger,
  NextGenCropAudit,
  QuestionType,
  SubquestionRubric,
  TeacherReasoningEffort
} from "../../shared/types.js";
import type { GradingArtifactSource } from "../gradingArtifactStore.js";
import { calculateGrade, createFallbackTeacherCommentary } from "../gradingEngine.js";
import { callStructured } from "../modelClient.js";
import { resolveModelRoute } from "../modelRouting.js";
import { completeOperation, logProgress, throwIfOperationCancelled } from "../systemLog.js";
import {
  buildBlankFastExitArtifacts,
  buildExactMatchFastExitArtifacts,
  detectDirectModeEscalations,
  detectSubquestionConflicts,
  isSheetConfirmedBlankByStage1,
  isSheetConfirmedExactFullCreditByStage1,
  isSubquestionConfirmedExactByStage1,
  isSubquestionDeterministicallyLockedByStage1,
  reconcileNextGenGrading
} from "./inkReconciler.js";
import {
  nextgenBlindPerceptionJsonSchema,
  nextgenBlindPerceptionSchema,
  nextgenConflictArbiterJsonSchema,
  nextgenConflictArbiterSchema,
  nextgenDirectEvaluationJsonSchema,
  nextgenDirectEvaluationSchema,
  nextgenRubricEvaluationJsonSchema,
  nextgenRubricEvaluationSchema,
  type NextGenBlindPerception,
  type NextGenBlindRegion,
  type NextGenConflictArbiterItem,
  type NextGenDirectEvaluation,
  type NextGenSubquestionEvaluation
} from "./schemas.js";
import { runSymbolicPrecheckForSubquestion } from "./symbolicPrecheck.js";
import type {
  ComposedVisualBundle,
  NextGenAblationOptions,
  NextGenImageAsset,
  NextGenPreparedStudentAnswer,
  NextGenStudentGradingInput,
  SymbolicPrecheckSummary
} from "./types.js";
import {
  composeExpandedArbiterCrop,
  composeNextGenVisuals,
  composeStrokeCalibrationCollage,
  decodeStudentPageContext,
  mapViewportBlindPerceptionToFullImage,
  prepareStage1ContentViewport,
  type DecodedPageContext
} from "./visualComposer.js";

function isDiagramSubquestionSpec(sq: SubquestionRubric): boolean {
  const joinedRef = sq.finalAnswers.map((a) => a.expression).join(" ");
  const joinedDesc = `${sq.title} ${sq.scorePoints.map((p) => `${p.title} ${p.description} ${p.expected}`).join(" ")}`;
  return /图像|作图|连线|描点|光路|力图|电路图/.test(joinedDesc) && !/^[A-F\s]+$/i.test(joinedRef.trim());
}

function inferExpectedSlotModality(sq: SubquestionRubric, questionType: QuestionType): string {
  if (questionType === "large") {
    return "多行物理推导与最终结论";
  }
  if (isDiagramSubquestionSpec(sq)) {
    return "实验坐标作图/示意图";
  }
  if (sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => /^[A-F]{1,5}$/i.test(a.expression.trim()))) {
    return "大写选项字母";
  }
  if (sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => /^[\u4e00-\u9fa5]{1,10}$/.test(a.expression.trim()))) {
    return "中文物理术语";
  }
  return "数值或物理符号表达式";
}

function sanitizeBlindSlotTitle(title: string, id: string): string {
  // Strip any accidental inline reference answer from title (e.g. "(1) 答案: BD")
  const cleaned = title
    .replace(/(?:答案|参考答案|标答|expected)\s*[:：=].*$/i, "")
    .trim();
  return cleaned || id;
}

function buildCompactRubricForPrompt(
  rubric: NextGenStudentGradingInput["rubric"],
  questionType: QuestionType,
  targetSubquestionIds?: readonly string[]
) {
  const targetSet = targetSubquestionIds ? new Set(targetSubquestionIds) : null;
  const subquestions = rubric.subquestions
    .filter((sq) => !targetSet || targetSet.has(sq.id))
    .map((sq) => ({
      id: sq.id,
      title: sq.title,
      maxScore: sq.maxScore,
      finalAnswerPolicy: sq.finalAnswerPolicy,
      finalAnswers: sq.finalAnswers,
      ...(questionType === "small" && isDiagramSubquestionSpec(sq) ? { modalityCue: "实验作图题" } : {}),
      ...(questionType === "large"
        ? {
            scorePoints: sq.scorePoints,
            ...(sq.deductions.length > 0 ? { deductions: sq.deductions } : {})
          }
        : {})
    }));
  return {
    title: rubric.title,
    version: rubric.version,
    questionType,
    totalScore: rubric.totalScore,
    subquestions
  };
}

export const DEFAULT_NEXTGEN_ABLATION_OPTIONS: Readonly<Required<Omit<NextGenAblationOptions, "seed">>> = Object.freeze({
  preset: "Full",
  singlePassDirect: false,
  leakReferenceToStage1: false,
  disableInkLayering: false,
  disableReconcilerAndSymbolic: false
});

function buildStage1BlindPrompt(
  rubric: NextGenStudentGradingInput["rubric"],
  questionType: QuestionType,
  ablation?: NextGenAblationOptions
): string {
  const slotManifest = rubric.subquestions.map((sq, index) => ({
    order: index + 1,
    subquestionId: sq.id,
    slotCue: sanitizeBlindSlotTitle(sq.title, sq.id),
    expectedForm: inferExpectedSlotModality(sq, questionType),
    ...(ablation?.leakReferenceToStage1
      ? {
          referenceAnswers: sq.finalAnswers.map((a) => (a.unit ? `${a.expression} ${a.unit}`.trim() : a.expression))
        }
      : {})
  }));

  const sections: string[] = [
    ablation?.disableInkLayering
      ? `请对这张预处理后的学生物理${questionType === "small" ? "小题" : "大题"}答卷执行单层扁平文本转录（不区分墨迹图层，仅输出每题单一字符串 effectiveTranscription），按顺序为以下每个 subquestionId 恰好返回一条 regions 项：`
      : `请对这张预处理后的学生物理${questionType === "small" ? "小题" : "大题"}答卷执行零先验盲读，按顺序为以下每个 subquestionId 恰好返回一条 regions 项：`,
    JSON.stringify(slotManifest, null, 2)
  ];

  if (ablation?.leakReferenceToStage1) {
    const compactRef = buildCompactRubricForPrompt(rubric, questionType);
    sections.push(`【消融实验 A1 (w/o Zero-Prior)：提前暴露的参考答案与评分标准】\n${JSON.stringify(compactRef, null, 2)}`);
  }

  return sections.join("\n\n");
}

function collapseBlindPerceptionInkLayers(perception: NextGenBlindPerception): NextGenBlindPerception {
  return {
    ...perception,
    regions: perception.regions.map((region) => {
      const flatText = region.effectiveTranscription.trim();
      return {
        ...region,
        inkSegments: flatText
          ? [
              {
                segmentId: `${region.subquestionId}_flat_1`,
                layer: "active" as const,
                text: flatText,
                latex: flatText,
                box: region.inkBoundingBox,
                visualNote: "A2 ablation: collapsed single-layer transcription"
              }
            ]
          : [],
        structureSlots: {
          kind: "plain" as const,
          signOrDirection: "",
          primaryValueOrMantissa: flatText,
          radicandOrNumerator: "",
          exponentOrDenominator: "",
          unit: "",
          diagramObservation: ""
        }
      };
    })
  };
}

function resolveNextGenQuestionText(input: Pick<NextGenStudentGradingInput, "questionText" | "rubric">): string {
  const direct = input.questionText?.trim() ?? "";
  if (direct && !isPlaceholderMaterialText(direct)) return direct;
  const recognized = input.rubric.recognizedQuestionText?.trim() ?? "";
  return recognized && !isPlaceholderMaterialText(recognized) ? recognized : "";
}

function resolveNextGenReferenceText(input: Pick<NextGenStudentGradingInput, "referenceText" | "rubric">): string {
  const direct = input.referenceText?.trim() ?? "";
  if (direct && !isPlaceholderMaterialText(direct)) return direct;
  const recognized = input.rubric.recognizedReferenceText?.trim() ?? "";
  return recognized && !isPlaceholderMaterialText(recognized) ? recognized : "";
}

function buildStablePromptCacheKey(
  rubric: NextGenStudentGradingInput["rubric"],
  routeTag: string,
  model?: string
): string {
  const rubricFingerprint = createHash("sha1")
    .update(
      `${rubric.title.trim()}|${rubric.questionType ?? DEFAULT_QUESTION_TYPE}|v${rubric.version}|${rubric.subquestions.map((s) => s.id).join(",")}|${(model ?? "").trim()}`
    )
    .digest("hex")
    .slice(0, 12);
  return `hz_${rubricFingerprint}_v${rubric.version}_${routeTag}`;
}

function buildStaticGradingPrefixText(
  input: NextGenStudentGradingInput,
  questionType: QuestionType
): string {
  const fullCompactRubric = buildCompactRubricForPrompt(input.rubric, questionType);
  const sections: string[] = [];

  const resolvedQuestionText = resolveNextGenQuestionText(input);
  if (resolvedQuestionText) {
    sections.push(`【题目文字材料】\n${resolvedQuestionText}`);
  }
  const resolvedReferenceText = resolveNextGenReferenceText(input);
  if (resolvedReferenceText) {
    sections.push(`【参考解答补充文字】\n${resolvedReferenceText}`);
  }
  sections.push(`【锁定版本完整评分标准（Rubric v${input.rubric.version}）】\n${JSON.stringify(fullCompactRubric, null, 2)}`);
  return sections.join("\n\n");
}

function buildStaticQuestionImages(input: NextGenStudentGradingInput): NextGenImageAsset[] {
  return (input.questionImages ?? []).map((img, i) => ({
    mimeType: img.mimeType,
    base64: img.base64,
    label: img.label || `题图 ${i + 1}`
  }));
}

function buildStage2JudgePrompt(params: {
  questionType: QuestionType;
  targetSubquestions: readonly SubquestionRubric[];
  lockedSummaries?: readonly { subquestionId: string; status: string; answer: string }[];
  blindRegionsSummary: unknown;
  precheckDigests: string[];
  exactMatchedSubquestionIds?: readonly string[];
}): string {
  const {
    questionType,
    targetSubquestions,
    lockedSummaries = [],
    blindRegionsSummary,
    precheckDigests,
    exactMatchedSubquestionIds = []
  } = params;
  const targetIds = targetSubquestions.map((s) => s.id);
  const sections: string[] = [
    `请结合上方固定题干与完整评分标准，对当前这份高中物理${questionType === "small" ? "小题" : "大题"}答卷执行双视野准则判分，为以下待审 subquestionId（${targetIds.join(", ")}）逐一返回 evaluations 记录。`
  ];

  if (lockedSummaries.length > 0) {
    sections.push(
      `【已由 Stage 1 零先验与本地符号预检确定性锁定（无需重审）】\n${lockedSummaries.map((l) => `- ${l.subquestionId}: ${l.status} (${l.answer || "空白"})`).join("\n")}`
    );
  }

  sections.push(`【Stage 1 零先验空间墨迹分层盲读记录（待审项）】\n${JSON.stringify(blindRegionsSummary, null, 2)}`);
  sections.push(`【本地确定性符号与有效数字预检报告】\n${precheckDigests.join("\n")}`);

  if (questionType === "large" && exactMatchedSubquestionIds.length > 0) {
    sections.push(
      exactMatchedSubquestionIds
        .map(
          (sqId) =>
            `【本地确定性满分预检提示：小问 ${sqId} 的零先验盲读表达式已与参考答案精确恒等，核对切图确认无涂改截断后可直接判 finalAnswerStatus="correct" 且 pointDecisions 填 []，无需耗费算力推演中间过程分】`
        )
        .join("\n")
    );
  }

  return sections.join("\n\n");
}

function buildDirectFirstJudgePrompt(params: {
  input: NextGenStudentGradingInput;
  questionType: QuestionType;
}): string {
  const { input, questionType } = params;
  const targetIds = input.rubric.subquestions.map((sq) => sq.id).join(", ");

  return `请结合上方固定题干、参考解答与完整评分标准，对这份高中物理${questionType === "small" ? "小题" : "大题"}答卷执行一轮直评，按顺序为以下每个 subquestionId 恰好返回一条 evaluations 记录：${targetIds}。`;
}

const STAGE3_TRIGGER_EXPLANATIONS: Record<NextGenConflictTrigger, string> = {
  anti_washout: "anti_washout：前序对划除/作废图层是否仍被引用存在分歧",
  prior_anchor_flip: "prior_anchor_flip：前序观测与局部观测或符号预检存在矛盾",
  score_sensitive_ambiguity: "score_sensitive_ambiguity：候选字形中同时存在匹配与不匹配标答项",
  crop_truncation: "crop_truncation：此前局部切片偏空或贴边疑似截断",
  judge_uncertain_or_risk: "judge_uncertain_or_risk：前序显式标定结果不确定或存在视觉风险",
  stroke_alteration_audit: "stroke_alteration_audit：检出疑似贯穿删除线或选择题非 [A-F] 异常字形（对照微距图与同卷校准拼版，按底层字母 + 外部删除线剥离）",
  low_confidence_review: "low_confidence_review：前序识别置信度不足，需高清局部与同卷校准确认"
};

function buildStage3ArbiterPrompt(params: {
  input: NextGenStudentGradingInput;
  questionType: QuestionType;
  targetSubquestions: SubquestionRubric[];
  blindPerceptionRegions: readonly NextGenBlindRegion[];
  stage2Evaluations: readonly NextGenSubquestionEvaluation[];
  conflictsBySubquestion: ReadonlyMap<string, NextGenConflictTrigger[]>;
  cropsBySubquestion?: ReadonlyMap<string, NextGenCropAudit>;
  directFirstMode?: boolean;
}): string {
  const { input } = params;
  const blindMap = new Map(params.blindPerceptionRegions.map((r) => [r.subquestionId, r]));
  const stage2Map = new Map(params.stage2Evaluations.map((e) => [e.subquestionId, e]));

  // De-anchored objective payload: strip Stage 2's `finalAnswerStatus` verdict and subjective `reason` / override prose
  // so Stage 3 inspects raw ink strokes independently without reference-anchoring washout bias.
  const items = params.targetSubquestions.map((sq) => {
    const r = blindMap.get(sq.id);
    const s2 = stage2Map.get(sq.id);
    const cropAudit = params.cropsBySubquestion?.get(sq.id);
    return {
      subquestion: {
        id: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        finalAnswers: sq.finalAnswers,
        ...(params.questionType === "large" ? { scorePoints: sq.scorePoints } : {})
      },
      conflictTriggers: params.conflictsBySubquestion.get(sq.id) ?? [],
      deterministicPixelForensics: cropAudit
        ? {
            foregroundInkPixels: cropAudit.foregroundInkPixels ?? null,
            cropEmptyOrMisaligned: Boolean(cropAudit.cropEmptyOrMisaligned),
            suspectedStrikeThrough: Boolean(cropAudit.suspectedStrikeThrough),
            strikeThroughMetrics: cropAudit.strikeThroughMetrics ?? null
          }
        : null,
      blindObservation: r
        ? {
            presence: r.presence,
            effectiveTranscription: r.effectiveTranscription,
            ambiguousCandidates: r.ambiguousCandidates,
            visualClarity: r.visualClarity,
            inkSegments: r.inkSegments.map((seg) => ({
              segmentId: seg.segmentId,
              layer: seg.layer,
              text: seg.text,
              visualNote: seg.visualNote
            }))
          }
        : null,
      secondPassObservation: s2
        ? {
            cropObservedAnswer: s2.cropObservedAnswer,
            referencedActiveSegmentIds: s2.referencedActiveSegmentIds,
            riskFlags: s2.riskFlags,
            ...(params.questionType === "large" && s2.pointDecisions.length > 0
              ? {
                  pointDecisions: s2.pointDecisions.map((pt) => ({
                    pointId: pt.pointId,
                    evidenceQuote: pt.evidenceQuote
                  }))
                }
              : {})
          }
        : null
    };
  });

  const activeTriggers = [
    ...new Set(params.targetSubquestions.flatMap((sq) => params.conflictsBySubquestion.get(sq.id) ?? []))
  ];
  const triggerDigest = activeTriggers.length > 0
    ? `本次触发原因：${activeTriggers.map((t) => STAGE3_TRIGGER_EXPLANATIONS[t]).join("；")}。`
    : "本次触发原因：需高清局部图独立复核。";

  const sections: string[] = [
    `请对以下 ${params.targetSubquestions.length} 个小问执行独立高清复审仲裁（resolutions 须覆盖：${params.targetSubquestions.map((s) => s.id).join(", ")}）。前序主观对错结论已脱敏，仅提供观测记录与像素取证。`,
    triggerDigest
  ];

  sections.push(`【待仲裁小问标准与脱敏观测记录】\n${JSON.stringify(items, null, 2)}`);
  return sections.join("\n\n");
}

function withNextGenTokenBudget(
  routeConfig: ModelConfigInput,
  explicitRouteMaxOutputTokens: number | undefined,
  questionType: QuestionType,
  isArbiter = false
): ModelConfigInput {
  if (explicitRouteMaxOutputTokens !== undefined) {
    return routeConfig;
  }
  const minTokens = questionType === "large"
    ? 32_768
    : (isArbiter ? 16_384 : 12_288);
  if (routeConfig.maxOutputTokens >= minTokens) {
    return routeConfig;
  }
  return {
    ...routeConfig,
    maxOutputTokens: minTokens
  };
}

function buildStructureSlotKindForDirect(
  sq: SubquestionRubric,
  questionType: QuestionType
): "plain" | "choice_set" | "diagram" {
  if (questionType === "small") {
    const joinedRef = sq.finalAnswers.map((a) => a.expression).join(" ");
    const joinedDesc = `${sq.title} ${sq.scorePoints.map((p) => `${p.title} ${p.description} ${p.expected}`).join(" ")}`;
    if (/图像|作图|连线|描点|光路|力图|电路图/.test(joinedDesc) && !/^[A-F\s]+$/i.test(joinedRef.trim())) {
      return "diagram";
    }
    if (sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => /^[A-F]{1,6}$/i.test(a.expression.trim()))) {
      return "choice_set";
    }
  }
  return "plain";
}

function projectDirectEvaluationToBlindAndStage2(
  directData: NextGenDirectEvaluation,
  rubric: NextGenStudentGradingInput["rubric"],
  questionType: QuestionType
): {
  blindPerception: NextGenBlindPerception;
  stage2Evaluations: NextGenSubquestionEvaluation[];
  stage2Map: Map<string, NextGenSubquestionEvaluation>;
} {
  const rubricById = new Map(rubric.subquestions.map((sq) => [sq.id, sq]));
  const regions: NextGenBlindRegion[] = [];
  const stage2Evaluations: NextGenSubquestionEvaluation[] = [];

  for (const ev of directData.evaluations) {
    const sq = rubricById.get(ev.subquestionId);
    const effectiveObserved = ev.finalAnswerStatus === "missing" ? "" : ev.observedAnswer.trim();
    const activeSegmentIds = ev.inkSegments
      .filter((seg) => seg.layer === "active")
      .map((seg) => seg.segmentId);

    regions.push({
      subquestionId: ev.subquestionId,
      printedSlotBox: ev.printedSlotBox,
      hasHandwrittenInk: ev.hasHandwrittenInk,
      inkBoundingBox: ev.inkBoundingBox,
      presence: ev.presence,
      inkSegments: ev.inkSegments,
      structureSlots: {
        kind: sq ? buildStructureSlotKindForDirect(sq, questionType) : "plain",
        signOrDirection: "",
        primaryValueOrMantissa: effectiveObserved,
        radicandOrNumerator: "",
        exponentOrDenominator: "",
        unit: "",
        diagramObservation: ""
      },
      effectiveTranscription: effectiveObserved,
      ambiguousCandidates: ev.ambiguousCandidates,
      visualClarity: ev.visualClarity,
      confidence: ev.confidence
    });

    stage2Evaluations.push({
      subquestionId: ev.subquestionId,
      cropObservedAnswer: effectiveObserved,
      agreesWithStage1Blind: true,
      stage1OverrideEvidence: "",
      referencedActiveSegmentIds: activeSegmentIds,
      finalAnswerStatus: ev.finalAnswerStatus,
      constraintChecks: ev.constraintChecks,
      riskFlags: ev.riskFlags,
      reason: ev.reason,
      confidence: ev.confidence,
      pointDecisions: ev.pointDecisions,
      appliedDeductions: ev.appliedDeductions
    });
  }

  return {
    blindPerception: {
      isSheetEntirelyBlank: directData.isSheetEntirelyBlank,
      regions
    },
    stage2Evaluations,
    stage2Map: new Map(stage2Evaluations.map((ev) => [ev.subquestionId, ev]))
  };
}

async function runNextGenStage3Arbiter(params: {
  config: ModelConfigInput;
  input: NextGenStudentGradingInput;
  questionType: QuestionType;
  operationId: string;
  preparedStudentAnswer: NextGenPreparedStudentAnswer;
  decodedPage?: DecodedPageContext | null;
  visuals: ComposedVisualBundle;
  blindPerceptionRegions: readonly NextGenBlindRegion[];
  stage2Evaluations: readonly NextGenSubquestionEvaluation[];
  conflictedSubquestions: SubquestionRubric[];
  conflictsBySubquestion: ReadonlyMap<string, NextGenConflictTrigger[]>;
  directFirstMode?: boolean;
}): Promise<{
  stage3Map: Map<string, NextGenConflictArbiterItem>;
  stage3DurationMs: number;
  stage3ModelUsed?: string;
  extraAgentArtifacts: NonNullable<GradingArtifactSource["agentArtifacts"]>;
}> {
  const {
    config,
    input,
    questionType,
    operationId,
    preparedStudentAnswer,
    decodedPage,
    visuals,
    blindPerceptionRegions,
    stage2Evaluations,
    conflictedSubquestions,
    conflictsBySubquestion,
    directFirstMode = false
  } = params;

  const stage3Map = new Map<string, NextGenConflictArbiterItem>();
  let stage3DurationMs = 0;
  let stage3ModelUsed: string | undefined;
  const extraAgentArtifacts: NonNullable<GradingArtifactSource["agentArtifacts"]> = [];

  if (conflictedSubquestions.length === 0) {
    return { stage3Map, stage3DurationMs, stage3ModelUsed, extraAgentArtifacts };
  }

  const stage3Route = resolveModelRoute(config, "nextgen_conflict_arbiter");
  stage3ModelUsed = stage3Route.model;
  const configuredArbiterEffort = config.modelRoutes?.nextgen_conflict_arbiter?.reasoningEffort;
  const hasHighRiskArbiterTrigger = conflictedSubquestions.some((sq) => {
    const triggers = conflictsBySubquestion.get(sq.id) ?? [];
    if (triggers.some((trigger) => trigger !== "crop_truncation")) return true;
    const region = blindPerceptionRegions.find((r) => r.subquestionId === sq.id);
    if (!region) return true;
    if (region.visualClarity === "heavy_alteration" || region.visualClarity === "severely_degraded") return true;
    if (region.inkSegments.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")) return true;
    const cropAudit = visuals.crops.get(sq.id)?.cropAudit;
    if (cropAudit?.suspectedStrikeThrough) return true;
    return false;
  });
  const effectiveArbiterEffort: TeacherReasoningEffort =
    configuredArbiterEffort ?? (hasHighRiskArbiterTrigger ? "high" : "medium");
  const stage3System = getBuiltInSystemPrompt("nextgen_conflict_arbiter", questionType);

  const regionBySubquestion = new Map(blindPerceptionRegions.map((r) => [r.subquestionId, r]));
  const allSourceBoxes = [...visuals.crops.values()].map((c) => ({
    subquestionId: c.subquestionId,
    box: c.cropAudit.sourceBox
  }));

  const isDiagramRubricSubquestion = (sq: SubquestionRubric): boolean => {
    const r = regionBySubquestion.get(sq.id);
    if (r?.structureSlots?.kind === "diagram") return true;
    return isDiagramSubquestionSpec(sq);
  };
  const isChoiceRubricSubquestion = (sq: SubquestionRubric): boolean =>
    sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => /^[A-F]{1,6}$/i.test(a.expression.trim()));

  const arbiterImageGroups = await Promise.all(conflictedSubquestions.map(async (sq) => {
    const baseCrop = visuals.crops.get(sq.id)!;
    const expanded = await composeExpandedArbiterCrop({
      imageBuffer: preparedStudentAnswer.preparation.buffer,
      decodedPage,
      imageWidth: visuals.imageWidth,
      imageHeight: visuals.imageHeight,
      subquestionId: sq.id,
      title: sq.title,
      sourceBox: baseCrop.cropAudit.sourceBox,
      allBoxes: allSourceBoxes
    });
    baseCrop.cropAudit.expandedArtifactFileName = expanded.fileName;
    extraAgentArtifacts.push({
      fileName: expanded.fileName,
      mimeType: "image/webp",
      category: "agent_region",
      buffer: expanded.buffer
    });

    const imagesForTarget: NextGenImageAsset[] = [expanded.image];

    if (questionType === "small" && !isDiagramRubricSubquestion(sq)) {
      const allHealthyPeers = input.rubric.subquestions.filter((peerSq) => {
        if (peerSq.id === sq.id) return false;
        if (isDiagramRubricSubquestion(peerSq)) return false;
        const peerCrop = visuals.crops.get(peerSq.id);
        if (!peerCrop || peerCrop.cropAudit.cropEmptyOrMisaligned) return false;
        if (peerCrop.cropAudit.foregroundInkPixels !== undefined && peerCrop.cropAudit.foregroundInkPixels < 24) {
          return false;
        }
        const peerRegion = regionBySubquestion.get(peerSq.id);
        if (peerRegion && !peerRegion.hasHandwrittenInk) return false;
        return true;
      });
      const healthyChoicePeers = isChoiceRubricSubquestion(sq)
        ? allHealthyPeers.filter(isChoiceRubricSubquestion)
        : [];
      const selectedPeers = healthyChoicePeers.length > 0
        ? healthyChoicePeers
        : [...allHealthyPeers].sort((a, b) => Number(isChoiceRubricSubquestion(b)) - Number(isChoiceRubricSubquestion(a)));
      const candidatePeers = selectedPeers.map((peerSq) => {
        const peerCrop = visuals.crops.get(peerSq.id)!;
        return {
          subquestionId: peerSq.id,
          title: peerSq.title,
          pixelBox: peerCrop.cropAudit.pixelBox
        };
      });

      const calibration = await composeStrokeCalibrationCollage({
        imageBuffer: preparedStudentAnswer.preparation.buffer,
        decodedPage,
        imageWidth: visuals.imageWidth,
        imageHeight: visuals.imageHeight,
        targetSubquestionId: sq.id,
        targetTitle: sq.title,
        targetPixelBox: baseCrop.cropAudit.pixelBox,
        peerCrops: candidatePeers
      });
      baseCrop.cropAudit.calibrationArtifactFileName = calibration.fileName;
      extraAgentArtifacts.push({
        fileName: calibration.fileName,
        mimeType: "image/png",
        category: "agent_region",
        buffer: calibration.buffer
      });
      imagesForTarget.push(calibration.image);
    }

    return imagesForTarget;
  }));
  const expandedCrops = arbiterImageGroups.flat();
  throwIfOperationCancelled(operationId);

  logProgress(operationId, "model", "nextgen_conflict_arbiter", `NextGen 阶段3：检测到 ${conflictedSubquestions.length} 项${directFirstMode ? "低置信度/涂改" : "先验/涂改/字形冲突"}复审触发，启动深度仲裁（${stage3Route.model}）`, {
    model: stage3Route.model,
    routeKey: stage3Route.routeKey,
    conflictedSubquestions: conflictedSubquestions.map((s) => s.id),
    triggers: Object.fromEntries(
      conflictedSubquestions.map((s) => [s.id, conflictsBySubquestion.get(s.id) ?? []])
    )
  }, "warning");

  try {
    const staticPrefixText = buildStaticGradingPrefixText(input, questionType);
    const staticPrefixImages = questionType === "large" ? buildStaticQuestionImages(input) : [];
    const stage3Images = [
      visuals.anchorMapImage,
      ...expandedCrops
    ];
    const stage3Response = await callStructured(
      withNextGenTokenBudget(stage3Route.config, config.modelRoutes?.nextgen_conflict_arbiter?.maxOutputTokens, questionType, true),
      {
        model: stage3Route.model,
        routeKey: stage3Route.routeKey,
        system: stage3System,
        staticPrefixText,
        ...(staticPrefixImages.length > 0 ? { staticPrefixImages } : {}),
        promptCacheKey: buildStablePromptCacheKey(input.rubric, stage3Route.routeKey, stage3Route.model),
        prompt: buildStage3ArbiterPrompt({
          input,
          questionType,
          targetSubquestions: conflictedSubquestions,
          blindPerceptionRegions,
          stage2Evaluations,
          conflictsBySubquestion,
          cropsBySubquestion: new Map([...visuals.crops.entries()].map(([id, crop]) => [id, crop.cropAudit])),
          directFirstMode
        }),
        images: stage3Images,
        schemaName: "nextgen_conflict_arbiter",
        schema: nextgenConflictArbiterJsonSchema,
        validate: (value) => nextgenConflictArbiterSchema.parse(value),
        reasoningEffort: effectiveArbiterEffort,
        operationId
      }
    );
    stage3DurationMs = stage3Response.durationMs;
    for (const item of stage3Response.data.resolutions) {
      stage3Map.set(item.subquestionId, item);
    }
  } catch (arbiterError) {
    throwIfOperationCancelled(operationId);
    logProgress(operationId, "grading", "nextgen_arbiter_fallback", `NextGen 阶段3 冲突仲裁调用未完成，保留保守判定并转入人工复核：${arbiterError instanceof Error ? arbiterError.message : String(arbiterError)}`, {
      conflictedSubquestions: conflictedSubquestions.map((s) => s.id)
    }, "warning");
  }

  return { stage3Map, stage3DurationMs, stage3ModelUsed, extraAgentArtifacts };
}

async function gradeWithNextGenDirectPipeline(
  config: ModelConfigInput,
  input: NextGenStudentGradingInput,
  operationId: string,
  preparedStudentAnswer: NextGenPreparedStudentAnswer,
  artifactSource: GradingArtifactSource
): Promise<GradingResult> {
  const pipelineStart = performance.now();
  const questionType: QuestionType = input.rubric.questionType ?? DEFAULT_QUESTION_TYPE;
  const pipelineTag = questionType === "small" ? "nextgen_small" : "nextgen_large";

  // =========================================================================
  // DIRECT ROUND 1: Rubric + Student Page -> Spatial Ink + Grading + Confidence
  // =========================================================================
  const directRoute = resolveModelRoute(config, "nextgen_rubric_judge");
  const effectiveDirectEffort: TeacherReasoningEffort =
    config.modelRoutes?.nextgen_rubric_judge?.reasoningEffort ?? "low";
  const directSystem = getBuiltInSystemPrompt("nextgen_rubric_judge", questionType, { blindPerceptionEnabled: false });

  logProgress(operationId, "model", "nextgen_rubric_judge", `NextGen 一轮直评：正在直接比对评分标准与原卷并自检置信度（${directRoute.model}）`, {
    model: directRoute.model,
    routeKey: directRoute.routeKey,
    questionType,
    blindPerceptionBypassed: true,
    subquestionCount: input.rubric.subquestions.length
  });

  const decodedPage = await decodeStudentPageContext(preparedStudentAnswer.preparation.buffer);
  const stage1Viewport = await prepareStage1ContentViewport(
    preparedStudentAnswer.preparation.buffer,
    preparedStudentAnswer.studentImage,
    decodedPage
  );

  const staticPrefixText = buildStaticGradingPrefixText(input, questionType);
  const staticPrefixImages = buildStaticQuestionImages(input);
  const directImages = [
    {
      mimeType: stage1Viewport.image.mimeType,
      base64: stage1Viewport.image.base64,
      label: "预处理后的学生答卷整图（一轮直评输入）"
    }
  ];

  const directResponse = await callStructured(
    withNextGenTokenBudget(directRoute.config, config.modelRoutes?.nextgen_rubric_judge?.maxOutputTokens, questionType),
    {
      model: directRoute.model,
      routeKey: directRoute.routeKey,
      system: directSystem,
      staticPrefixText,
      ...(staticPrefixImages.length > 0 ? { staticPrefixImages } : {}),
      promptCacheKey: buildStablePromptCacheKey(input.rubric, `${directRoute.routeKey}_direct`),
      prompt: buildDirectFirstJudgePrompt({ input, questionType }),
      images: directImages,
      schemaName: "nextgen_direct_evaluation",
      schema: nextgenDirectEvaluationJsonSchema,
      validate: (value) => nextgenDirectEvaluationSchema.parse(value),
      reasoningEffort: effectiveDirectEffort,
      operationId
    }
  );
  throwIfOperationCancelled(operationId);

  const projected = projectDirectEvaluationToBlindAndStage2(directResponse.data, input.rubric, questionType);
  const fullBlindPerception = mapViewportBlindPerceptionToFullImage(projected.blindPerception, stage1Viewport);
  const directEvalById = new Map(directResponse.data.evaluations.map((ev) => [ev.subquestionId, ev]));

  const isBlankConfirmed =
    directResponse.data.isSheetEntirelyBlank
    && input.rubric.subquestions.length > 0
    && input.rubric.subquestions.every((sq) => {
      const ev = directEvalById.get(sq.id);
      if (!ev) return false;
      return (
        ev.finalAnswerStatus === "missing"
        && ev.presence === "no_effective_answer"
        && !ev.hasHandwrittenInk
        && ev.confidence >= 0.80
      );
    });

  if (isBlankConfirmed) {
    const blankVisuals = await composeNextGenVisuals({
      imageBuffer: preparedStudentAnswer.preparation.buffer,
      rubric: input.rubric,
      blindPerception: fullBlindPerception,
      decodedPage,
      skipUpscale: true
    });

    artifactSource.subquestionCrops = artifactSource.subquestionCrops ?? [];
    for (const crop of blankVisuals.crops.values()) {
      artifactSource.subquestionCrops.push({
        fileName: crop.cropAudit.artifactFileName,
        mimeType: "image/webp",
        category: "agent_region",
        buffer: crop.cropBuffer
      });
    }

    const blankReconciled = buildBlankFastExitArtifacts({
      rubric: input.rubric,
      blindPerception: fullBlindPerception,
      imageWidth: decodedPage?.width ?? blankVisuals.imageWidth,
      imageHeight: decodedPage?.height ?? blankVisuals.imageHeight
    });

    const totalDurationMs = Math.round(performance.now() - pipelineStart);
    const result = calculateGrade({
      id: input.id,
      studentId: input.studentId,
      fileName: input.fileName,
      rubric: input.rubric,
      evidence: blankReconciled.evidence,
      finalAnswerJudgements: blankReconciled.finalAnswerJudgements,
      decisions: blankReconciled.decisions,
      appliedDeductions: [],
      modelName: directRoute.model,
      gradingMode: "vision_direct",
      evidenceValidationMode: "direct_visual",
      durationMs: totalDurationMs,
      unreadableReviewThreshold: config.unreadableReviewThreshold,
      operationId,
      previousResultId: input.previousResultId,
      regradedAt: input.regradedAt,
      regradeReason: input.regradeReason,
      teacherJudgementVersion: "nextgen-sota-v2"
    });

    result.gradingPipeline = pipelineTag;
    result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
    result.nextgenAudit = {
      engineVersion: "nextgen_v2",
      questionType,
      blindPerceptionBypassed: true,
      anchorMapArtifactFileName: blankVisuals.anchorMapFileName,
      stage1DurationMs: 0,
      visualComposeDurationMs: blankVisuals.durationMs,
      stage2DurationMs: directResponse.durationMs,
      stage3DurationMs: 0,
      stage1Model: directRoute.model,
      stage2Model: directRoute.model,
      fastBlankExit: true,
      fastFullCreditExit: false,
      arbiterSubquestionIds: [],
      crops: [...blankVisuals.crops.values()].map((c) => c.cropAudit),
      subquestions: blankReconciled.subquestionAudits
    };
    result.teacherCommentary = createFallbackTeacherCommentary(result);

    artifactSource.agentArtifacts = [
      ...(artifactSource.agentArtifacts ?? []),
      {
        fileName: blankVisuals.anchorMapFileName,
        mimeType: "image/webp",
        category: "agent_region",
        buffer: blankVisuals.anchorMapBuffer
      },
      {
        fileName: "nextgen-audit.json",
        mimeType: "application/json",
        category: "result",
        buffer: Buffer.from(JSON.stringify(result.nextgenAudit, null, 2), "utf8")
      }
    ];

    const subSummary = result.subquestions.map((sub) => `(${sub.id}) 0/${sub.maxScore}分`).join("，");
    completeOperation(operationId, "grading", "grading_completed", `${input.studentId} NextGen 一轮直评空白卷结卷：0/${result.maxScore}分 (${subSummary})`, {
      status: result.status,
      gradingPipeline: pipelineTag,
      blindPerceptionBypassed: true,
      reviewReasons: result.reviewReasons.length,
      scoreResolved: result.scoreResolved,
      durationMs: totalDurationMs
    });
    return result;
  }

  // =========================================================================
  // DETERMINISTIC VISUAL EVIDENCE + SYMBOLIC PRECHECK
  // =========================================================================
  const visuals = await composeNextGenVisuals({
    imageBuffer: preparedStudentAnswer.preparation.buffer,
    rubric: input.rubric,
    blindPerception: fullBlindPerception,
    decodedPage
  });
  throwIfOperationCancelled(operationId);

  artifactSource.subquestionCrops = artifactSource.subquestionCrops ?? [];
  for (const crop of visuals.crops.values()) {
    artifactSource.subquestionCrops.push({
      fileName: crop.cropAudit.artifactFileName,
      mimeType: "image/webp",
      category: "agent_region",
      buffer: crop.cropBuffer
    });
  }

  const prechecks = new Map<string, SymbolicPrecheckSummary>();
  const regionBySubquestion = new Map(fullBlindPerception.regions.map((r) => [r.subquestionId, r]));
  for (const sq of input.rubric.subquestions) {
    const r = regionBySubquestion.get(sq.id);
    prechecks.set(
      sq.id,
      runSymbolicPrecheckForSubquestion({
        subquestion: sq,
        effectiveExpression: r?.effectiveTranscription ?? "",
        ambiguousCandidates: r?.ambiguousCandidates ?? []
      })
    );
  }

  // =========================================================================
  // CONFIDENCE & ANTI-WASHOUT ESCALATION -> ON-DEMAND STAGE 3 ARBITER
  // =========================================================================
  const bypassDirectGuards = Boolean(input.ablation?.singlePassDirect || input.ablation?.disableReconcilerAndSymbolic);
  const conflictsBySubquestion = new Map<string, NextGenConflictTrigger[]>();
  const conflictedSubquestions: SubquestionRubric[] = [];
  for (const sq of input.rubric.subquestions) {
    const triggers = bypassDirectGuards
      ? []
      : detectDirectModeEscalations({
          subquestion: sq,
          questionType,
          directEval: directEvalById.get(sq.id),
          precheck: prechecks.get(sq.id)!,
          cropAudit: visuals.crops.get(sq.id)?.cropAudit
        });
    conflictsBySubquestion.set(sq.id, triggers);
    if (triggers.length > 0) {
      conflictedSubquestions.push(sq);
    }
  }

  const {
    stage3Map,
    stage3DurationMs,
    stage3ModelUsed,
    extraAgentArtifacts
  } = await runNextGenStage3Arbiter({
    config,
    input,
    questionType,
    operationId,
    preparedStudentAnswer,
    decodedPage,
    visuals,
    blindPerceptionRegions: fullBlindPerception.regions,
    stage2Evaluations: projected.stage2Evaluations,
    conflictedSubquestions,
    conflictsBySubquestion,
    directFirstMode: true
  });

  // =========================================================================
  // AUTHORITATIVE SCORING & ARTIFACT PACKAGING
  // =========================================================================
  const reconciled = reconcileNextGenGrading({
    rubric: input.rubric,
    imageWidth: visuals.imageWidth,
    imageHeight: visuals.imageHeight,
    blindPerception: fullBlindPerception,
    prechecks,
    crops: visuals.crops,
    stage2Map: projected.stage2Map,
    conflictsBySubquestion,
    stage3Map,
    directFirstMode: true,
    disableSymbolicOverride: bypassDirectGuards
  });

  const totalDurationMs = Math.round(performance.now() - pipelineStart);
  const result = calculateGrade({
    id: input.id,
    studentId: input.studentId,
    fileName: input.fileName,
    rubric: input.rubric,
    evidence: reconciled.evidence,
    finalAnswerJudgements: reconciled.finalAnswerJudgements,
    decisions: reconciled.decisions,
    appliedDeductions: reconciled.appliedDeductions,
    modelName: directRoute.model,
    gradingMode: "vision_direct",
    evidenceValidationMode: "direct_visual",
    durationMs: totalDurationMs,
    unreadableReviewThreshold: config.unreadableReviewThreshold,
    operationId,
    previousResultId: input.previousResultId,
    regradedAt: input.regradedAt,
    regradeReason: input.regradeReason,
    teacherJudgementVersion: "nextgen-sota-v2",
    initialReviewReasons: reconciled.extraReviewReasons
  });

  result.gradingPipeline = pipelineTag;
  result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
  result.nextgenAudit = {
    engineVersion: "nextgen_v2",
    questionType,
    blindPerceptionBypassed: true,
    anchorMapArtifactFileName: visuals.anchorMapFileName,
    stage1DurationMs: 0,
    visualComposeDurationMs: visuals.durationMs,
    stage2DurationMs: directResponse.durationMs,
    stage3DurationMs,
    stage1Model: directRoute.model,
    stage2Model: directRoute.model,
    ...(stage3ModelUsed ? { stage3Model: stage3ModelUsed } : {}),
    fastBlankExit: false,
    fastFullCreditExit: false,
    arbiterSubquestionIds: conflictedSubquestions.map((s) => s.id),
    crops: [...visuals.crops.values()].map((c) => c.cropAudit),
    subquestions: reconciled.subquestionAudits
  };
  result.teacherCommentary = createFallbackTeacherCommentary(result);

  artifactSource.agentArtifacts = [
    ...(artifactSource.agentArtifacts ?? []),
    {
      fileName: visuals.anchorMapFileName,
      mimeType: "image/webp",
      category: "agent_region",
      buffer: visuals.anchorMapBuffer
    },
    ...extraAgentArtifacts,
    {
      fileName: "nextgen-audit.json",
      mimeType: "application/json",
      category: "result",
      buffer: Buffer.from(JSON.stringify(result.nextgenAudit, null, 2), "utf8")
    }
  ];

  const subSummary = result.subquestions.map((sub) => `(${sub.id}) ${sub.score}/${sub.maxScore}分`).join("，");
  completeOperation(operationId, "grading", "grading_completed", `${input.studentId} NextGen 一轮直评完成：${result.score}/${result.maxScore}分 (${subSummary})`, {
    status: result.status,
    gradingPipeline: pipelineTag,
    blindPerceptionBypassed: true,
    reviewReasons: result.reviewReasons.length,
    arbiterTriggered: conflictedSubquestions.length,
    scoreResolved: result.scoreResolved,
    durationMs: totalDurationMs
  });

  return result;
}

export async function gradeWithNextGenPipeline(
  config: ModelConfigInput,
  input: NextGenStudentGradingInput,
  operationId: string,
  preparedStudentAnswer: NextGenPreparedStudentAnswer,
  artifactSource: GradingArtifactSource
): Promise<GradingResult> {
  const ablation = input.ablation;
  if (config.nextgenBlindPerceptionEnabled === false || ablation?.singlePassDirect) {
    return gradeWithNextGenDirectPipeline(config, input, operationId, preparedStudentAnswer, artifactSource);
  }
  const disableReconcilerAndSymbolic = Boolean(ablation?.disableReconcilerAndSymbolic);
  const pipelineStart = performance.now();
  const questionType: QuestionType = input.rubric.questionType ?? DEFAULT_QUESTION_TYPE;
  const pipelineTag = questionType === "small" ? "nextgen_small" : "nextgen_large";

  // =========================================================================
  // STAGE 1: Zero-Prior Spatial Ink & Structure Blind Perception
  // =========================================================================
  const stage1Route = resolveModelRoute(config, "nextgen_blind_perception");
  const effectiveStage1Effort: TeacherReasoningEffort =
    config.modelRoutes?.nextgen_blind_perception?.reasoningEffort ?? "low";
  const stage1System = getBuiltInSystemPrompt("nextgen_blind_perception", questionType);

  logProgress(operationId, "model", "nextgen_blind_perception", `NextGen 阶段1：正在执行零先验空间墨迹分层盲读（${stage1Route.model}）`, {
    model: stage1Route.model,
    routeKey: stage1Route.routeKey,
    questionType,
    subquestionCount: input.rubric.subquestions.length
  });

  const decodedPage = await decodeStudentPageContext(preparedStudentAnswer.preparation.buffer);
  const stage1Viewport = await prepareStage1ContentViewport(
    preparedStudentAnswer.preparation.buffer,
    preparedStudentAnswer.studentImage,
    decodedPage
  );

  const stage1Response = await callStructured(
    withNextGenTokenBudget(stage1Route.config, config.modelRoutes?.nextgen_blind_perception?.maxOutputTokens, questionType),
    {
      model: stage1Route.model,
      routeKey: stage1Route.routeKey,
      system: stage1System,
      promptCacheKey: buildStablePromptCacheKey(input.rubric, stage1Route.routeKey, stage1Route.model),
      prompt: buildStage1BlindPrompt(input.rubric, questionType, ablation),
      images: [
        {
          mimeType: stage1Viewport.image.mimeType,
          base64: stage1Viewport.image.base64,
          label: "预处理后的学生答卷整图（零先验盲读输入）"
        }
      ],
      schemaName: "nextgen_blind_perception",
      schema: nextgenBlindPerceptionJsonSchema,
      validate: (value) => nextgenBlindPerceptionSchema.parse(value),
      reasoningEffort: effectiveStage1Effort,
      operationId
    }
  );
  throwIfOperationCancelled(operationId);
  const mappedBlindPerception = mapViewportBlindPerceptionToFullImage(stage1Response.data, stage1Viewport);
  const blindPerception = ablation?.disableInkLayering
    ? collapseBlindPerceptionInkLayers(mappedBlindPerception)
    : mappedBlindPerception;

  // =========================================================================
  // FAST-EXIT GATE: Deterministic Blank Sheet Check (1 Model Call Total)
  // =========================================================================
  if (isSheetConfirmedBlankByStage1(input.rubric, blindPerception)) {
    const blankVisuals = await composeNextGenVisuals({
      imageBuffer: preparedStudentAnswer.preparation.buffer,
      rubric: input.rubric,
      blindPerception,
      decodedPage,
      skipUpscale: true
    });

    artifactSource.subquestionCrops = artifactSource.subquestionCrops ?? [];
    for (const crop of blankVisuals.crops.values()) {
      artifactSource.subquestionCrops.push({
        fileName: crop.cropAudit.artifactFileName,
        mimeType: "image/webp",
        category: "agent_region",
        buffer: crop.cropBuffer
      });
    }

    const blankReconciled = buildBlankFastExitArtifacts({
      rubric: input.rubric,
      blindPerception,
      imageWidth: decodedPage?.width ?? blankVisuals.imageWidth,
      imageHeight: decodedPage?.height ?? blankVisuals.imageHeight
    });

    const totalDurationMs = Math.round(performance.now() - pipelineStart);
    const result = calculateGrade({
      id: input.id,
      studentId: input.studentId,
      fileName: input.fileName,
      rubric: input.rubric,
      evidence: blankReconciled.evidence,
      finalAnswerJudgements: blankReconciled.finalAnswerJudgements,
      decisions: blankReconciled.decisions,
      appliedDeductions: [],
      modelName: stage1Route.model,
      gradingMode: "vision_direct",
      evidenceValidationMode: "direct_visual",
      durationMs: totalDurationMs,
      unreadableReviewThreshold: config.unreadableReviewThreshold,
      operationId,
      previousResultId: input.previousResultId,
      regradedAt: input.regradedAt,
      regradeReason: input.regradeReason,
      teacherJudgementVersion: "nextgen-sota-v2"
    });

    result.gradingPipeline = pipelineTag;
    result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
    result.nextgenAudit = {
      engineVersion: "nextgen_v2",
      questionType,
      anchorMapArtifactFileName: blankVisuals.anchorMapFileName,
      stage1DurationMs: stage1Response.durationMs,
      visualComposeDurationMs: blankVisuals.durationMs,
      stage2DurationMs: 0,
      stage3DurationMs: 0,
      stage1Model: stage1Route.model,
      fastBlankExit: true,
      fastFullCreditExit: false,
      arbiterSubquestionIds: [],
      crops: [...blankVisuals.crops.values()].map((c) => c.cropAudit),
      subquestions: blankReconciled.subquestionAudits
    };
    result.teacherCommentary = createFallbackTeacherCommentary(result);

    artifactSource.agentArtifacts = [
      ...(artifactSource.agentArtifacts ?? []),
      {
        fileName: blankVisuals.anchorMapFileName,
        mimeType: "image/webp",
        category: "agent_region",
        buffer: blankVisuals.anchorMapBuffer
      },
      {
        fileName: "nextgen-audit.json",
        mimeType: "application/json",
        category: "result",
        buffer: Buffer.from(JSON.stringify(result.nextgenAudit, null, 2), "utf8")
      }
    ];

    const subSummary = result.subquestions.map((sub) => `(${sub.id}) 0/${sub.maxScore}分`).join("，");
    completeOperation(operationId, "grading", "grading_completed", `${input.studentId} NextGen 空白卷极速结卷：0/${result.maxScore}分 (${subSummary})`, {
      status: result.status,
      gradingPipeline: pipelineTag,
      reviewReasons: result.reviewReasons.length,
      scoreResolved: result.scoreResolved,
      durationMs: totalDurationMs
    });
    return result;
  }

  // =========================================================================
  // DETERMINISTIC DUAL-VIEW COMPOSER + SYMBOLIC PRECHECK
  // =========================================================================
  const visuals = await composeNextGenVisuals({
    imageBuffer: preparedStudentAnswer.preparation.buffer,
    rubric: input.rubric,
    blindPerception,
    decodedPage
  });
  throwIfOperationCancelled(operationId);

  artifactSource.subquestionCrops = artifactSource.subquestionCrops ?? [];
  for (const crop of visuals.crops.values()) {
    artifactSource.subquestionCrops.push({
      fileName: crop.cropAudit.artifactFileName,
      mimeType: "image/webp",
      category: "agent_region",
      buffer: crop.cropBuffer
    });
  }

  const regionBySubquestion = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));
  const prechecks = new Map<string, SymbolicPrecheckSummary>();
  for (const sq of input.rubric.subquestions) {
    const r = regionBySubquestion.get(sq.id);
    prechecks.set(
      sq.id,
      runSymbolicPrecheckForSubquestion({
        subquestion: sq,
        effectiveExpression: r?.effectiveTranscription ?? "",
        ambiguousCandidates: r?.ambiguousCandidates ?? []
      })
    );
  }

  // =========================================================================
  // FAST-EXIT GATE 2: Crystal-Clear Zero-Prior Exact Match (1 Model Call Total)
  // =========================================================================
  if (!disableReconcilerAndSymbolic && isSheetConfirmedExactFullCreditByStage1(input.rubric, blindPerception, prechecks, visuals.crops)) {
    const exactReconciled = buildExactMatchFastExitArtifacts({
      rubric: input.rubric,
      imageWidth: visuals.imageWidth,
      imageHeight: visuals.imageHeight,
      blindPerception,
      prechecks,
      crops: visuals.crops
    });

    const totalDurationMs = Math.round(performance.now() - pipelineStart);
    const result = calculateGrade({
      id: input.id,
      studentId: input.studentId,
      fileName: input.fileName,
      rubric: input.rubric,
      evidence: exactReconciled.evidence,
      finalAnswerJudgements: exactReconciled.finalAnswerJudgements,
      decisions: exactReconciled.decisions,
      appliedDeductions: [],
      modelName: stage1Route.model,
      gradingMode: "vision_direct",
      evidenceValidationMode: "direct_visual",
      durationMs: totalDurationMs,
      unreadableReviewThreshold: config.unreadableReviewThreshold,
      operationId,
      previousResultId: input.previousResultId,
      regradedAt: input.regradedAt,
      regradeReason: input.regradeReason,
      teacherJudgementVersion: "nextgen-sota-v2"
    });

    result.gradingPipeline = pipelineTag;
    result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
    result.nextgenAudit = {
      engineVersion: "nextgen_v2",
      questionType,
      anchorMapArtifactFileName: visuals.anchorMapFileName,
      stage1DurationMs: stage1Response.durationMs,
      visualComposeDurationMs: visuals.durationMs,
      stage2DurationMs: 0,
      stage3DurationMs: 0,
      stage1Model: stage1Route.model,
      fastBlankExit: false,
      fastFullCreditExit: true,
      arbiterSubquestionIds: [],
      crops: [...visuals.crops.values()].map((c) => c.cropAudit),
      subquestions: exactReconciled.subquestionAudits
    };
    result.teacherCommentary = createFallbackTeacherCommentary(result);

    artifactSource.agentArtifacts = [
      ...(artifactSource.agentArtifacts ?? []),
      {
        fileName: visuals.anchorMapFileName,
        mimeType: "image/webp",
        category: "agent_region",
        buffer: visuals.anchorMapBuffer
      },
      {
        fileName: "nextgen-audit.json",
        mimeType: "application/json",
        category: "result",
        buffer: Buffer.from(JSON.stringify(result.nextgenAudit, null, 2), "utf8")
      }
    ];

    const subSummary = result.subquestions.map((sub) => `(${sub.id}) ${sub.score}/${sub.maxScore}分`).join("，");
    completeOperation(operationId, "grading", "grading_completed", `${input.studentId} NextGen 零先验精确满分快通结卷：${result.score}/${result.maxScore}分 (${subSummary})`, {
      status: result.status,
      gradingPipeline: pipelineTag,
      fastFullCreditExit: true,
      reviewReasons: result.reviewReasons.length,
      scoreResolved: result.scoreResolved,
      durationMs: totalDurationMs
    });
    return result;
  }

  const exactMatchedSubquestionIds = (!disableReconcilerAndSymbolic && questionType === "large")
    ? input.rubric.subquestions
        .filter((sq) => isSubquestionConfirmedExactByStage1(sq, regionBySubquestion.get(sq.id), prechecks.get(sq.id), visuals.crops.get(sq.id)))
        .map((sq) => sq.id)
    : [];

  // =========================================================================
  // STAGE 2: Differential Dual-View Rubric & Symbolic Judge (Skip Locked Slots)
  // =========================================================================
  const lockedStage2Map = new Map<string, NextGenSubquestionEvaluation>();
  const pendingStage2Subquestions: SubquestionRubric[] = [];

  for (const sq of input.rubric.subquestions) {
    const lockedEval = disableReconcilerAndSymbolic
      ? null
      : isSubquestionDeterministicallyLockedByStage1({
          subquestion: sq,
          questionType,
          region: regionBySubquestion.get(sq.id),
          precheck: prechecks.get(sq.id),
          crop: visuals.crops.get(sq.id)
        });
    if (lockedEval) {
      lockedStage2Map.set(sq.id, lockedEval);
    } else {
      pendingStage2Subquestions.push(sq);
    }
  }

  let stage2DurationMs = 0;
  let stage2ModelUsed: string | undefined;
  const stage2Evaluations: NextGenSubquestionEvaluation[] = [];
  const stage2Map = new Map<string, NextGenSubquestionEvaluation>();

  if (pendingStage2Subquestions.length > 0) {
    const stage2Route = resolveModelRoute(config, "nextgen_rubric_judge");
    stage2ModelUsed = stage2Route.model;
    const effectiveStage2Effort: TeacherReasoningEffort =
      config.modelRoutes?.nextgen_rubric_judge?.reasoningEffort ?? "low";
    const stage2System = getBuiltInSystemPrompt("nextgen_rubric_judge", questionType);

    const pendingIdSet = new Set(pendingStage2Subquestions.map((s) => s.id));
    const staticPrefixText = buildStaticGradingPrefixText(input, questionType);
    const staticPrefixImages = buildStaticQuestionImages(input);
    const stage2Images = [
      visuals.anchorMapImage,
      ...pendingStage2Subquestions
        .filter((sq) => {
          const r = regionBySubquestion.get(sq.id);
          const isDiagramSlot = r?.structureSlots?.kind === "diagram" || isDiagramSubquestionSpec(sq);
          return !r || isDiagramSlot || r.presence !== "no_effective_answer" || r.hasHandwrittenInk;
        })
        .map((sq) => visuals.crops.get(sq.id)?.cropImage)
        .filter((img): img is NonNullable<typeof img> => Boolean(img))
    ];

    const lockedSummaries = [...lockedStage2Map.entries()].map(([sqId, ev]) => ({
      subquestionId: sqId,
      status: ev.finalAnswerStatus,
      answer: ev.cropObservedAnswer
    }));

    logProgress(operationId, "model", "nextgen_rubric_judge", `NextGen 阶段2：正在对 ${pendingStage2Subquestions.length}/${input.rubric.subquestions.length} 个未锁定小问执行双视野判分（${stage2Route.model}）`, {
      model: stage2Route.model,
      routeKey: stage2Route.routeKey,
      pendingSubquestions: [...pendingIdSet],
      lockedSubquestions: [...lockedStage2Map.keys()],
      cropImageCount: stage2Images.length + staticPrefixImages.length
    });

    const stage2Response = await callStructured(
      withNextGenTokenBudget(stage2Route.config, config.modelRoutes?.nextgen_rubric_judge?.maxOutputTokens, questionType),
      {
        model: stage2Route.model,
        routeKey: stage2Route.routeKey,
        system: stage2System,
        staticPrefixText,
        ...(staticPrefixImages.length > 0 ? { staticPrefixImages } : {}),
        promptCacheKey: buildStablePromptCacheKey(input.rubric, stage2Route.routeKey),
        prompt: buildStage2JudgePrompt({
          questionType,
          targetSubquestions: pendingStage2Subquestions,
          lockedSummaries,
          blindRegionsSummary: blindPerception.regions
            .filter((r) => pendingIdSet.has(r.subquestionId))
            .map(({ structureSlots: _omitSlots, ...rest }) => rest),
          precheckDigests: disableReconcilerAndSymbolic
            ? ["（消融实验 A3：已禁用本地符号与有效数字预检）"]
            : pendingStage2Subquestions
                .map((sq) => prechecks.get(sq.id)?.promptDigest)
                .filter((d): d is string => Boolean(d)),
          exactMatchedSubquestionIds
        }),
        images: stage2Images,
        schemaName: "nextgen_rubric_evaluation",
        schema: nextgenRubricEvaluationJsonSchema,
        validate: (value) => nextgenRubricEvaluationSchema.parse(value),
        reasoningEffort: effectiveStage2Effort,
        operationId
      }
    );
    throwIfOperationCancelled(operationId);
    stage2DurationMs = stage2Response.durationMs;

    const returnedById = new Map(stage2Response.data.evaluations.map((ev) => [ev.subquestionId, ev]));
    for (const sq of input.rubric.subquestions) {
      // Deterministically locked Stage 1 slots take precedence and cannot be overwritten by Stage 2
      const merged = lockedStage2Map.get(sq.id) ?? returnedById.get(sq.id);
      if (merged) {
        stage2Map.set(sq.id, merged);
        stage2Evaluations.push(merged);
      }
    }
  } else {
    for (const sq of input.rubric.subquestions) {
      const locked = lockedStage2Map.get(sq.id);
      if (locked) {
        stage2Map.set(sq.id, locked);
        stage2Evaluations.push(locked);
      }
    }
  }

  // =========================================================================
  // DETERMINISTIC RECONCILIATION GATE -> OPTIONAL STAGE 3 ARBITER
  // =========================================================================
  const conflictsBySubquestion = new Map<string, NextGenConflictTrigger[]>();
  const conflictedSubquestions: SubquestionRubric[] = [];

  for (const sq of input.rubric.subquestions) {
    const triggers = disableReconcilerAndSymbolic
      ? []
      : detectSubquestionConflicts({
          subquestion: sq,
          questionType,
          stage1Region: regionBySubquestion.get(sq.id),
          precheck: prechecks.get(sq.id)!,
          stage2Eval: stage2Map.get(sq.id),
          cropAudit: visuals.crops.get(sq.id)?.cropAudit
        });
    conflictsBySubquestion.set(sq.id, triggers);
    if (triggers.length > 0) {
      conflictedSubquestions.push(sq);
    }
  }

  const {
    stage3Map,
    stage3DurationMs,
    stage3ModelUsed,
    extraAgentArtifacts
  } = await runNextGenStage3Arbiter({
    config,
    input,
    questionType,
    operationId,
    preparedStudentAnswer,
    decodedPage,
    visuals,
    blindPerceptionRegions: blindPerception.regions,
    stage2Evaluations,
    conflictedSubquestions,
    conflictsBySubquestion
  });

  // =========================================================================
  // AUTHORITATIVE SCORING & ARTIFACT PACKAGING
  // =========================================================================
  const reconciled = reconcileNextGenGrading({
    rubric: input.rubric,
    imageWidth: visuals.imageWidth,
    imageHeight: visuals.imageHeight,
    blindPerception,
    prechecks,
    crops: visuals.crops,
    stage2Map,
    conflictsBySubquestion,
    stage3Map,
    disableSymbolicOverride: disableReconcilerAndSymbolic
  });

  const totalDurationMs = Math.round(performance.now() - pipelineStart);
  const result = calculateGrade({
    id: input.id,
    studentId: input.studentId,
    fileName: input.fileName,
    rubric: input.rubric,
    evidence: reconciled.evidence,
    finalAnswerJudgements: reconciled.finalAnswerJudgements,
    decisions: reconciled.decisions,
    appliedDeductions: reconciled.appliedDeductions,
    modelName: stage2ModelUsed ?? stage1Route.model,
    gradingMode: "vision_direct",
    evidenceValidationMode: "direct_visual",
    durationMs: totalDurationMs,
    unreadableReviewThreshold: config.unreadableReviewThreshold,
    operationId,
    previousResultId: input.previousResultId,
    regradedAt: input.regradedAt,
    regradeReason: input.regradeReason,
    teacherJudgementVersion: "nextgen-sota-v2",
    initialReviewReasons: reconciled.extraReviewReasons
  });

  result.gradingPipeline = pipelineTag;
  result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
  result.nextgenAudit = {
    engineVersion: "nextgen_v2",
    questionType,
    anchorMapArtifactFileName: visuals.anchorMapFileName,
    stage1DurationMs: stage1Response.durationMs,
    visualComposeDurationMs: visuals.durationMs,
    stage2DurationMs,
    stage3DurationMs,
    stage1Model: stage1Route.model,
    ...(stage2ModelUsed ? { stage2Model: stage2ModelUsed } : {}),
    ...(stage3ModelUsed ? { stage3Model: stage3ModelUsed } : {}),
    fastBlankExit: false,
    fastFullCreditExit:
      pendingStage2Subquestions.length === 0
      && conflictedSubquestions.length === 0
      && result.maxScore > 0
      && result.score >= result.maxScore,
    arbiterSubquestionIds: conflictedSubquestions.map((s) => s.id),
    crops: [...visuals.crops.values()].map((c) => c.cropAudit),
    subquestions: reconciled.subquestionAudits
  };
  result.teacherCommentary = createFallbackTeacherCommentary(result);

  artifactSource.agentArtifacts = [
    ...(artifactSource.agentArtifacts ?? []),
    {
      fileName: visuals.anchorMapFileName,
      mimeType: "image/webp",
      category: "agent_region",
      buffer: visuals.anchorMapBuffer
    },
    ...extraAgentArtifacts,
    {
      fileName: "nextgen-audit.json",
      mimeType: "application/json",
      category: "result",
      buffer: Buffer.from(JSON.stringify(result.nextgenAudit, null, 2), "utf8")
    }
  ];

  const subSummary = result.subquestions.map((sub) => `(${sub.id}) ${sub.score}/${sub.maxScore}分`).join("，");
  completeOperation(operationId, "grading", "grading_completed", `${input.studentId} NextGen 批改完成：${result.score}/${result.maxScore}分 (${subSummary})`, {
    status: result.status,
    gradingPipeline: pipelineTag,
    reviewReasons: result.reviewReasons.length,
    arbiterTriggered: conflictedSubquestions.length,
    scoreResolved: result.scoreResolved,
    durationMs: totalDurationMs
  });

  return result;
}
