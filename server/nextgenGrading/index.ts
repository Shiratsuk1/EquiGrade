import { createHash } from "node:crypto";
import { getBuiltInSystemPrompt, type BuiltInPromptOptions } from "../../shared/modelPrompts.js";
import { isPlaceholderMaterialText } from "../../shared/rubricTitle.js";
import { DEFAULT_QUESTION_TYPE, getSubjectPack, resolveRubricProfile } from "../../shared/types.js";
import type {
  GradingResult,
  ModelConfigInput,
  NextGenConflictTrigger,
  NextGenCropAudit,
  QuestionType,
  Rubric,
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
  isSubquestionDeterministicallyLockedByStage1,
  reconcileNextGenGrading
} from "./inkReconciler.js";
import {
  buildNextGenConflictArbiterJsonSchema,
  buildNextGenDirectEvaluationJsonSchema,
  buildNextGenRubricEvaluationJsonSchema,
  nextgenBlindPerceptionJsonSchema,
  nextgenBlindPerceptionSchema,
  nextgenConflictArbiterSchema,
  nextgenDirectEvaluationSchema,
  nextgenRubricEvaluationSchema,
  type NextGenBlindPerception,
  type NextGenBlindRegion,
  type NextGenConflictArbiterItem,
  type NextGenDirectEvaluation,
  type NextGenSubquestionEvaluation
} from "./schemas.js";
import type {
  AtomicAnswerVerifyOutput,
  ComposedVisualBundle,
  NextGenAblationOptions,
  NextGenImageAsset,
  NextGenPreparedStudentAnswer,
  NextGenStudentGradingInput,
  SubjectivePointAuditOutput,
  SymbolicPrecheckSummary
} from "./types.js";
import { runAtomicSubjectVerifier, runSubjectiveSubjectAuditor } from "./verifiers/registry.js";
import {
  composeExpandedArbiterCrop,
  composeNextGenVisuals,
  composeStrokeCalibrationCollage,
  decodeStudentPageContext,
  mapViewportBlindPerceptionToFullImage,
  prepareStage1ContentViewport,
  resolveEffectivePaperStyle,
  type DecodedPageContext
} from "./visualComposer.js";

function isDiagramSubquestionSpec(sq: SubquestionRubric, rubric?: Rubric): boolean {
  if (rubric?.gradingParadigm === "visual_diagram") return true;
  if (sq.scorePoints.some((p) => p.pointKind === "diagram_feature")) return true;
  const joinedRef = sq.finalAnswers.map((a) => a.expression).join(" ");
  const joinedDesc = `${sq.title} ${sq.scorePoints.map((p) => `${p.title} ${p.description} ${p.expected}`).join(" ")}`;
  if (/图像|作图|连线|描点|光路|力图|电路图/.test(joinedDesc) && !/^[A-G\s]+$/i.test(joinedRef.trim())) {
    return true;
  }
  if (rubric?.subject && rubric.subject !== "physics") {
    const keywords = getSubjectPack(rubric.subject).diagramKeywords ?? [];
    if (keywords.length > 0 && keywords.some((kw) => joinedDesc.includes(kw)) && !/^[A-G\s]+$/i.test(joinedRef.trim())) {
      return true;
    }
  }
  return false;
}

function isChoiceSubquestionSpec(sq: SubquestionRubric, rubric?: Rubric): boolean {
  if (isDiagramSubquestionSpec(sq, rubric)) return false;
  if (
    rubric?.gradingParadigm === "point_matching"
    || rubric?.gradingParadigm === "rubric_band_essay"
    || rubric?.gradingParadigm === "visual_diagram"
  ) {
    return false;
  }
  const patternStr =
    sq.choiceDomainPattern
    ?? (rubric?.subject && rubric.subject !== "physics"
      ? getSubjectPack(rubric.subject).verifierPolicy.defaultChoiceDomainPattern
      : undefined);
  const regex = (() => {
    if (patternStr) {
      try {
        return new RegExp(patternStr, "i");
      } catch {
        // Fallback below
      }
    }
    return /^[A-F]{1,6}$/i;
  })();
  return sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => regex.test(a.expression.trim()));
}

function inferExpectedSlotModality(sq: SubquestionRubric, questionType: QuestionType, rubric?: Rubric): string {
  const profile = rubric ? resolveRubricProfile(rubric) : undefined;
  const paradigm = profile?.gradingParadigm;
  if (paradigm === "rubric_band_essay") {
    return "整篇作文/观点论述";
  }
  if (paradigm === "point_matching") {
    return "分段/分条文字作答";
  }
  if (paradigm === "visual_diagram" || isDiagramSubquestionSpec(sq, rubric)) {
    return profile?.isExplicitMultiSubject ? `${profile.subjectPack.displayName}作图/结构图解` : "实验坐标作图/示意图";
  }
  if (questionType === "large") {
    return profile?.isExplicitMultiSubject ? `多行${profile.subjectPack.displayName}推导与结论` : "多行物理推导与最终结论";
  }
  if (isChoiceSubquestionSpec(sq, rubric)) {
    return sq.choiceDomainPattern && /T\|F|TRUE\|FALSE|对\|错/i.test(sq.choiceDomainPattern)
      ? "判断标识（T/F）"
      : "大写选项字母";
  }
  if (profile?.subject === "chinese") {
    return "中文默写/字词（零容错逐字抄录）";
  }
  if (profile?.subject === "english") {
    return "英文单词/词形填空（逐字母抄录）";
  }
  if (profile?.subject === "chemistry") {
    return "化学式/方程式或化学专有名词";
  }
  if (sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => /^[\u4e00-\u9fa5]{1,10}$/.test(a.expression.trim()))) {
    return profile?.isExplicitMultiSubject ? `中文${profile.subjectPack.displayName}术语` : "中文物理术语";
  }
  return profile?.isExplicitMultiSubject ? "数值、区间集合或学科符号表达式" : "数值或物理符号表达式";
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
  const profile = resolveRubricProfile(rubric);
  const targetSet = targetSubquestionIds ? new Set(targetSubquestionIds) : null;
  const subquestions = rubric.subquestions
    .filter((sq) => !targetSet || targetSet.has(sq.id))
    .map((sq) => {
      const includePoints =
        questionType === "large"
        || (profile.isExplicitMultiSubject && (
          profile.gradingParadigm !== "atomic_blank"
          || sq.finalAnswerPolicy === "process_required"
        ));
      return {
        id: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        finalAnswerPolicy: sq.finalAnswerPolicy,
        finalAnswers: sq.finalAnswers,
        ...(questionType === "small" && isDiagramSubquestionSpec(sq, rubric)
          ? { modalityCue: profile.isExplicitMultiSubject ? "作图/图解题" : "实验作图题" }
          : {}),
        ...(sq.scoringAggregation ? { scoringAggregation: sq.scoringAggregation } : {}),
        ...(sq.pointCapCount !== undefined ? { pointCapCount: sq.pointCapCount } : {}),
        ...(sq.alternativePaths?.length ? { alternativePaths: sq.alternativePaths } : {}),
        ...(sq.bandDefinitions?.length ? { bandDefinitions: sq.bandDefinitions } : {}),
        ...(sq.globalDeductions?.length ? { globalDeductions: sq.globalDeductions } : {}),
        ...(sq.literalMatchPolicy ? { literalMatchPolicy: sq.literalMatchPolicy } : {}),
        ...(sq.choiceDomainPattern ? { choiceDomainPattern: sq.choiceDomainPattern } : {}),
        ...(sq.mathAnswerKind ? { mathAnswerKind: sq.mathAnswerKind } : {}),
        ...(sq.requiredModuleScope ? { requiredModuleScope: sq.requiredModuleScope } : {}),
        ...(sq.paperStyle ? { paperStyle: sq.paperStyle } : {}),
        ...(includePoints
          ? {
              scorePoints: sq.scorePoints,
              ...(sq.deductions.length > 0 ? { deductions: sq.deductions } : {})
            }
          : {})
      };
    });
  return {
    title: rubric.title,
    version: rubric.version,
    questionType,
    ...(profile.isExplicitMultiSubject
      ? {
          subject: profile.subject,
          gradeLevel: profile.gradeLevel,
          gradingParadigm: profile.gradingParadigm,
          ...(rubric.paperStyle ? { paperStyle: rubric.paperStyle } : {}),
          ...(rubric.anchorCalibrationSamples?.length ? { anchorCalibrationSamples: rubric.anchorCalibrationSamples } : {})
        }
      : {}),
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
  const profile = resolveRubricProfile(rubric);
  const subjectLabel = profile.isExplicitMultiSubject ? profile.subjectPack.displayName : "物理";
  const slotManifest = rubric.subquestions.map((sq, index) => ({
    order: index + 1,
    subquestionId: sq.id,
    slotCue: sanitizeBlindSlotTitle(sq.title, sq.id),
    expectedForm: inferExpectedSlotModality(sq, questionType, rubric),
    ...(ablation?.leakReferenceToStage1
      ? {
          referenceAnswers: sq.finalAnswers.map((a) => (a.unit ? `${a.expression} ${a.unit}`.trim() : a.expression))
        }
      : {})
  }));

  const sections: string[] = [
    ablation?.disableInkLayering
      ? `请对这张预处理后的学生${subjectLabel}${questionType === "small" ? "小题" : "大题"}答卷执行单层扁平文本转录（不区分墨迹图层，仅输出每题单一字符串 effectiveTranscription），按顺序为以下每个 subquestionId 恰好返回一条 regions 项：`
      : `请对这张预处理后的学生${subjectLabel}${questionType === "small" ? "小题" : "大题"}答卷执行零先验盲读，按顺序为以下每个 subquestionId 恰好返回一条 regions 项：`,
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
  const profile = resolveRubricProfile(rubric);
  const subjectSuffix = profile.isExplicitMultiSubject ? `|${profile.subject}|${profile.gradingParadigm}` : "";
  const rubricFingerprint = createHash("sha1")
    .update(
      `${rubric.title.trim()}|${rubric.questionType ?? DEFAULT_QUESTION_TYPE}${subjectSuffix}|v${rubric.version}|${rubric.subquestions.map((s) => s.id).join(",")}|${(model ?? "").trim()}`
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

function buildNeutralPrecheckSummary(subquestionId: string, effectiveExpression = ""): SymbolicPrecheckSummary {
  return {
    subquestionId,
    effectiveExpression,
    effectiveMatchStatus: "no_match",
    effectiveReason: "已停用本地硬性符号/有效数字校验，完全由教师模型自主裁定",
    valueRelation: "unparsed",
    precisionRelation: "not_applicable",
    significantFiguresExpected: null,
    significantFiguresObserved: null,
    significantFiguresSatisfied: null,
    matchingCandidates: [],
    nonMatchingCandidates: [],
    promptDigest: ""
  };
}

function buildStage2JudgePrompt(params: {
  rubric: Rubric;
  questionType: QuestionType;
  targetSubquestions: readonly SubquestionRubric[];
  lockedSummaries?: readonly { subquestionId: string; status: string; answer: string }[];
  blindRegionsSummary: unknown;
  atomicVerifications?: ReadonlyMap<string, AtomicAnswerVerifyOutput>;
}): string {
  const {
    rubric,
    questionType,
    targetSubquestions,
    lockedSummaries = [],
    blindRegionsSummary,
    atomicVerifications
  } = params;
  const profile = resolveRubricProfile(rubric);
  const subjectLabel = profile.isExplicitMultiSubject ? profile.subjectPack.displayName : "高中物理";
  const targetIds = targetSubquestions.map((s) => s.id);
  const sections: string[] = [
    `请结合上方固定题干与完整评分标准，对当前这份${subjectLabel}${questionType === "small" ? "小题" : "大题"}答卷执行双视野准则判分，为以下待审 subquestionId（${targetIds.join(", ")}）逐一返回 evaluations 记录。`
  ];

  if (lockedSummaries.length > 0) {
    sections.push(
      `【已由 Stage 1 零先验确认为纯空白未作答（无需重审）】\n${lockedSummaries.map((l) => `- ${l.subquestionId}: ${l.status} (${l.answer || "空白"})`).join("\n")}`
    );
  }

  if (atomicVerifications && atomicVerifications.size > 0) {
    const advisoryLines: string[] = [];
    for (const sq of targetSubquestions) {
      const av = atomicVerifications.get(sq.id);
      if (!av) continue;
      const notes = [
        ...(av.vetoReason ? [`本地硬规则提示：${av.vetoReason}`] : []),
        ...(av.advisoryNotes ?? []),
        ...(av.summary.effectiveReason ? [av.summary.effectiveReason] : [])
      ].filter(Boolean);
      if (notes.length > 0) {
        advisoryLines.push(`- ${sq.id}: ${notes.join("；")}`);
      }
    }
    if (advisoryLines.length > 0) {
      sections.push(`【学科确定性校验器客观参考信号（须结合高清图复核笔画事实）】\n${advisoryLines.join("\n")}`);
    }
  }

  sections.push(`【Stage 1 零先验空间墨迹分层盲读记录（待审项）】\n${JSON.stringify(blindRegionsSummary, null, 2)}`);

  return sections.join("\n\n");
}

function buildDirectFirstJudgePrompt(params: {
  input: NextGenStudentGradingInput;
  questionType: QuestionType;
}): string {
  const { input, questionType } = params;
  const profile = resolveRubricProfile(input.rubric);
  const subjectLabel = profile.isExplicitMultiSubject ? profile.subjectPack.displayName : "高中物理";
  const targetIds = input.rubric.subquestions.map((sq) => sq.id).join(", ");

  if (profile.gradingParadigm === "rubric_band_essay") {
    return `请结合上方固定题干、锚卷标尺与完整分档评分标准，对这份${subjectLabel}作文/论述答卷执行整图直评（跳过逐字盲读，严禁将整篇作文逐行拆入 inkSegments），按顺序为以下每个 subquestionId 恰好返回一条 evaluations 记录（含完整 pointDecisions 与 bandAssessment）：${targetIds}。`;
  }

  return `请结合上方固定题干、参考解答与完整评分标准，对这份${subjectLabel}${questionType === "small" ? "小题" : "大题"}答卷执行一轮直评，按顺序为以下每个 subquestionId 恰好返回一条 evaluations 记录：${targetIds}。`;
}

const STAGE3_TRIGGER_EXPLANATIONS: Record<NextGenConflictTrigger, string> = {
  anti_washout: "anti_washout：前序对划除/作废图层是否仍被引用存在分歧",
  prior_anchor_flip: "prior_anchor_flip：前序观测与局部观测或符号预检存在矛盾",
  score_sensitive_ambiguity: "score_sensitive_ambiguity：候选字形中同时存在匹配与不匹配标答项",
  crop_truncation: "crop_truncation：此前局部切片偏空或贴边疑似截断",
  judge_uncertain_or_risk: "judge_uncertain_or_risk：前序显式标定结果不确定或存在视觉风险",
  stroke_alteration_audit: "stroke_alteration_audit：检出疑似贯穿删除线或选项域外异常字形（对照微距图与同卷校准拼版，按底层字母 + 外部删除线剥离）",
  low_confidence_review: "low_confidence_review：前序识别置信度不足，需高清局部与同卷校准确认",
  keypoint_hallucination_audit: "keypoint_hallucination_audit：采点主观题中某 satisfied 采分点的原文摘录与卷面转录重合度过低，须对照高清图核实原文证据",
  band_score_inconsistency: "band_score_inconsistency：作文/论述题所选档位区间与各维度累计分不一致，须重新核定分档与维度分",
  word_count_threshold_audit: "word_count_threshold_audit：作文字/词数处于硬扣分临界区间，须核实字数并决定是否转人工复核"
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
  const profile = resolveRubricProfile(input.rubric);
  const items = params.targetSubquestions.map((sq) => {
    const r = blindMap.get(sq.id);
    const s2 = stage2Map.get(sq.id);
    const cropAudit = params.cropsBySubquestion?.get(sq.id);
    const includePoints =
      params.questionType === "large"
      || (profile.isExplicitMultiSubject && (profile.gradingParadigm !== "atomic_blank" || sq.finalAnswerPolicy === "process_required"));
    return {
      subquestion: {
        id: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        finalAnswerPolicy: sq.finalAnswerPolicy,
        finalAnswers: sq.finalAnswers,
        ...(sq.scoringAggregation ? { scoringAggregation: sq.scoringAggregation } : {}),
        ...(sq.bandDefinitions?.length ? { bandDefinitions: sq.bandDefinitions } : {}),
        ...(sq.globalDeductions?.length ? { globalDeductions: sq.globalDeductions } : {}),
        ...(sq.choiceDomainPattern ? { choiceDomainPattern: sq.choiceDomainPattern } : {}),
        ...(sq.literalMatchPolicy ? { literalMatchPolicy: sq.literalMatchPolicy } : {}),
        ...(sq.requiredModuleScope ? { requiredModuleScope: sq.requiredModuleScope } : {}),
        ...(includePoints ? { scorePoints: sq.scorePoints } : {})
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
  questionType: QuestionType,
  rubric?: Rubric
): "plain" | "choice_set" | "diagram" {
  if (isDiagramSubquestionSpec(sq, rubric)) {
    return "diagram";
  }
  if (questionType === "small" && isChoiceSubquestionSpec(sq, rubric)) {
    return "choice_set";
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
        kind: sq ? buildStructureSlotKindForDirect(sq, questionType, rubric) : "plain",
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
      appliedDeductions: ev.appliedDeductions,
      ...(ev.bandAssessment ? { bandAssessment: ev.bandAssessment } : {})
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

  const rubricProfile = resolveRubricProfile(input.rubric);
  const promptOpts: BuiltInPromptOptions | undefined = rubricProfile.isExplicitMultiSubject
    ? { subject: rubricProfile.subject, gradingParadigm: rubricProfile.gradingParadigm }
    : undefined;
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
  const stage3System = getBuiltInSystemPrompt("nextgen_conflict_arbiter", questionType, promptOpts);

  const regionBySubquestion = new Map(blindPerceptionRegions.map((r) => [r.subquestionId, r]));
  const allSourceBoxes = [...visuals.crops.values()].map((c) => ({
    subquestionId: c.subquestionId,
    box: c.cropAudit.sourceBox
  }));

  const isDiagramRubricSubquestion = (sq: SubquestionRubric): boolean => {
    const r = regionBySubquestion.get(sq.id);
    if (r?.structureSlots?.kind === "diagram") return true;
    return isDiagramSubquestionSpec(sq, input.rubric);
  };
  const isChoiceRubricSubquestion = (sq: SubquestionRubric): boolean =>
    isChoiceSubquestionSpec(sq, input.rubric);
  const allowStrokeCalibrationCollage =
    questionType === "small"
    && rubricProfile.gradingParadigm !== "rubric_band_essay"
    && rubricProfile.gradingParadigm !== "point_matching";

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

    if (allowStrokeCalibrationCollage && !isDiagramRubricSubquestion(sq)) {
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
        schema: buildNextGenConflictArbiterJsonSchema(rubricProfile.gradingParadigm),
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
  const rubricProfile = resolveRubricProfile(input.rubric);
  const paperStyle = resolveEffectivePaperStyle(input.rubric);
  const pipelineTag = questionType === "small" ? "nextgen_small" : "nextgen_large";
  const resolvedQuestionText = resolveNextGenQuestionText(input);

  // =========================================================================
  // DIRECT ROUND 1: Rubric + Student Page -> Spatial Ink + Grading + Confidence
  // =========================================================================
  const directRoute = resolveModelRoute(config, "nextgen_rubric_judge");
  const effectiveDirectEffort: TeacherReasoningEffort =
    config.modelRoutes?.nextgen_rubric_judge?.reasoningEffort ?? "low";
  const directSystem = getBuiltInSystemPrompt("nextgen_rubric_judge", questionType, {
    blindPerceptionEnabled: false,
    ...(rubricProfile.isExplicitMultiSubject
      ? { subject: rubricProfile.subject, gradingParadigm: rubricProfile.gradingParadigm }
      : {})
  });

  logProgress(operationId, "model", "nextgen_rubric_judge", `NextGen 一轮直评：正在直接比对评分标准与原卷并自检置信度（${directRoute.model}）`, {
    model: directRoute.model,
    routeKey: directRoute.routeKey,
    questionType,
    ...(rubricProfile.isExplicitMultiSubject ? { subject: rubricProfile.subject, gradingParadigm: rubricProfile.gradingParadigm } : {}),
    blindPerceptionBypassed: true,
    subquestionCount: input.rubric.subquestions.length
  });

  const decodedPage = await decodeStudentPageContext(preparedStudentAnswer.preparation.buffer, { paperStyle });
  const stage1Viewport = await prepareStage1ContentViewport(
    preparedStudentAnswer.preparation.buffer,
    preparedStudentAnswer.studentImage,
    decodedPage,
    { paperStyle }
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
      schema: buildNextGenDirectEvaluationJsonSchema(rubricProfile.gradingParadigm),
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
  const atomicVerifications = new Map<string, AtomicAnswerVerifyOutput>();
  const verifierAudits = new Map<string, SubjectivePointAuditOutput>();
  const bypassDirectGuards = Boolean(input.ablation?.singlePassDirect || input.ablation?.disableReconcilerAndSymbolic);

  for (const sq of input.rubric.subquestions) {
    const directEval = directEvalById.get(sq.id);
    if (!bypassDirectGuards && rubricProfile.subject !== "physics" && directEval) {
      if (rubricProfile.gradingParadigm === "atomic_blank" && directEval.observedAnswer.trim()) {
        const atomicRes = runAtomicSubjectVerifier({
          subject: rubricProfile.subject,
          gradingParadigm: rubricProfile.gradingParadigm,
          studentExpr: directEval.observedAnswer.trim(),
          ambiguousCandidates: directEval.ambiguousCandidates,
          rules: sq.finalAnswers,
          subquestion: sq,
          questionText: resolvedQuestionText
        });
        if (atomicRes) {
          atomicVerifications.set(sq.id, atomicRes);
          prechecks.set(sq.id, atomicRes.summary);
        }
      }
      const activeText = buildDeduplicatedActiveTranscription(
        directEval.observedAnswer,
        directEval.inkSegments.filter((s) => s.layer === "active").map((s) => s.text)
      );
      const subjAudit = runSubjectiveSubjectAuditor({
        subject: rubricProfile.subject,
        gradingParadigm: rubricProfile.gradingParadigm,
        subquestion: sq,
        rubric: input.rubric,
        studentTranscription: activeText,
        questionText: resolvedQuestionText,
        pointDecisions: directEval.pointDecisions,
        ...(directEval.bandAssessment ? { bandAssessment: directEval.bandAssessment } : {})
      });
      if (subjAudit) {
        verifierAudits.set(sq.id, subjAudit);
      }
    }
    if (!prechecks.has(sq.id)) {
      prechecks.set(sq.id, buildNeutralPrecheckSummary(sq.id));
    }
  }

  // =========================================================================
  // CONFIDENCE & ANTI-WASHOUT ESCALATION -> ON-DEMAND STAGE 3 ARBITER
  // =========================================================================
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
          cropAudit: visuals.crops.get(sq.id)?.cropAudit,
          rubric: input.rubric,
          verifierAudit: verifierAudits.get(sq.id),
          atomicVerification: atomicVerifications.get(sq.id)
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
    disableSymbolicOverride: bypassDirectGuards,
    ...(verifierAudits.size > 0 ? { verifierAudits } : {}),
    ...(atomicVerifications.size > 0 ? { atomicVerifications } : {})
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
    initialReviewReasons: reconciled.extraReviewReasons,
    ...(reconciled.bandAssessments ? { bandAssessments: reconciled.bandAssessments } : {}),
    ...(reconciled.subquestionScoreCaps ? { subquestionScoreCaps: reconciled.subquestionScoreCaps } : {}),
    ...(reconciled.pointScoreCaps ? { pointScoreCaps: reconciled.pointScoreCaps } : {})
  });

  result.gradingPipeline = pipelineTag;
  result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
  result.nextgenAudit = {
    engineVersion: "nextgen_v2",
    questionType,
    ...(rubricProfile.isExplicitMultiSubject
      ? {
          subject: rubricProfile.subject,
          gradingParadigm: rubricProfile.gradingParadigm,
          paperStyle
        }
      : {}),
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

export function buildDeduplicatedActiveTranscription(
  primaryText: string,
  activeSegmentTexts: readonly string[]
): string {
  const norm = (s: string): string =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");

  const trimmedPrimary = primaryText.trim();
  const cleanSegments = activeSegmentTexts.map((t) => t.trim()).filter(Boolean);
  const joinedSegments = cleanSegments.join("\n");

  if (!trimmedPrimary) return joinedSegments;
  if (!joinedSegments) return trimmedPrimary;

  const normPrimary = norm(trimmedPrimary);
  const normJoined = norm(joinedSegments);
  if (!normJoined || normPrimary.includes(normJoined)) {
    return trimmedPrimary;
  }
  if (!normPrimary || normJoined.includes(normPrimary)) {
    return joinedSegments;
  }

  const missingSegments = cleanSegments.filter((seg) => {
    const ns = norm(seg);
    return ns.length > 0 && !normPrimary.includes(ns);
  });
  return missingSegments.length > 0 ? [trimmedPrimary, ...missingSegments].join("\n") : trimmedPrimary;
}

export async function gradeWithNextGenPipeline(
  config: ModelConfigInput,
  input: NextGenStudentGradingInput,
  operationId: string,
  preparedStudentAnswer: NextGenPreparedStudentAnswer,
  artifactSource: GradingArtifactSource
): Promise<GradingResult> {
  const ablation = input.ablation;
  const rubricProfile = resolveRubricProfile(input.rubric);
  // Holistic banded essays skip Stage 1 line-by-line blind transcription to prevent token overflow & truncation.
  if (
    config.nextgenBlindPerceptionEnabled === false
    || ablation?.singlePassDirect
    || rubricProfile.gradingParadigm === "rubric_band_essay"
  ) {
    return gradeWithNextGenDirectPipeline(config, input, operationId, preparedStudentAnswer, artifactSource);
  }
  const disableReconcilerAndSymbolic = Boolean(ablation?.disableReconcilerAndSymbolic);
  const pipelineStart = performance.now();
  const questionType: QuestionType = input.rubric.questionType ?? DEFAULT_QUESTION_TYPE;
  const paperStyle = resolveEffectivePaperStyle(input.rubric);
  const pipelineTag = questionType === "small" ? "nextgen_small" : "nextgen_large";
  const resolvedQuestionText = resolveNextGenQuestionText(input);
  const promptOpts: BuiltInPromptOptions | undefined = rubricProfile.isExplicitMultiSubject
    ? { subject: rubricProfile.subject, gradingParadigm: rubricProfile.gradingParadigm }
    : undefined;

  // =========================================================================
  // STAGE 1: Zero-Prior Spatial Ink & Structure Blind Perception
  // =========================================================================
  const stage1Route = resolveModelRoute(config, "nextgen_blind_perception");
  const effectiveStage1Effort: TeacherReasoningEffort =
    config.modelRoutes?.nextgen_blind_perception?.reasoningEffort ?? "low";
  const stage1System = getBuiltInSystemPrompt("nextgen_blind_perception", questionType, promptOpts);

  logProgress(operationId, "model", "nextgen_blind_perception", `NextGen 阶段1：正在执行零先验空间墨迹分层盲读（${stage1Route.model}）`, {
    model: stage1Route.model,
    routeKey: stage1Route.routeKey,
    questionType,
    ...(rubricProfile.isExplicitMultiSubject ? { subject: rubricProfile.subject, gradingParadigm: rubricProfile.gradingParadigm } : {}),
    subquestionCount: input.rubric.subquestions.length
  });

  const decodedPage = await decodeStudentPageContext(preparedStudentAnswer.preparation.buffer, { paperStyle });
  const stage1Viewport = await prepareStage1ContentViewport(
    preparedStudentAnswer.preparation.buffer,
    preparedStudentAnswer.studentImage,
    decodedPage,
    { paperStyle }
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
  const atomicVerifications = new Map<string, AtomicAnswerVerifyOutput>();
  for (const sq of input.rubric.subquestions) {
    const blindRegion = regionBySubquestion.get(sq.id);
    if (
      !disableReconcilerAndSymbolic
      && rubricProfile.subject !== "physics"
      && rubricProfile.gradingParadigm === "atomic_blank"
      && blindRegion
      && blindRegion.effectiveTranscription.trim()
    ) {
      const atomicRes = runAtomicSubjectVerifier({
        subject: rubricProfile.subject,
        gradingParadigm: rubricProfile.gradingParadigm,
        studentExpr: blindRegion.effectiveTranscription.trim(),
        ambiguousCandidates: blindRegion.ambiguousCandidates,
        rules: sq.finalAnswers,
        subquestion: sq,
        questionText: resolvedQuestionText
      });
      if (atomicRes) {
        atomicVerifications.set(sq.id, atomicRes);
        prechecks.set(sq.id, atomicRes.summary);
      }
    }
    if (!prechecks.has(sq.id)) {
      prechecks.set(sq.id, buildNeutralPrecheckSummary(sq.id));
    }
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

  // =========================================================================
  // STAGE 2: Differential Dual-View Rubric Judge (Skip Pure Blank Slots Only)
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
    const stage2System = getBuiltInSystemPrompt("nextgen_rubric_judge", questionType, promptOpts);

    const pendingIdSet = new Set(pendingStage2Subquestions.map((s) => s.id));
    const staticPrefixText = buildStaticGradingPrefixText(input, questionType);
    const staticPrefixImages = buildStaticQuestionImages(input);
    const stage2Images = [
      visuals.anchorMapImage,
      ...pendingStage2Subquestions
        .filter((sq) => {
          const r = regionBySubquestion.get(sq.id);
          const isDiagramSlot = r?.structureSlots?.kind === "diagram" || isDiagramSubquestionSpec(sq, input.rubric);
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
          rubric: input.rubric,
          questionType,
          targetSubquestions: pendingStage2Subquestions,
          lockedSummaries,
          blindRegionsSummary: blindPerception.regions
            .filter((r) => pendingIdSet.has(r.subquestionId))
            .map(({ structureSlots: _omitSlots, ...rest }) => rest),
          ...(atomicVerifications.size > 0 ? { atomicVerifications } : {})
        }),
        images: stage2Images,
        schemaName: "nextgen_rubric_evaluation",
        schema: buildNextGenRubricEvaluationJsonSchema(rubricProfile.gradingParadigm),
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
  const verifierAudits = new Map<string, SubjectivePointAuditOutput>();
  if (!disableReconcilerAndSymbolic && rubricProfile.subject !== "physics") {
    for (const sq of input.rubric.subquestions) {
      const stage2Eval = stage2Map.get(sq.id);
      const blindRegion = regionBySubquestion.get(sq.id);
      if (!stage2Eval) continue;
      const activeText = buildDeduplicatedActiveTranscription(
        blindRegion?.effectiveTranscription ?? "",
        blindRegion?.inkSegments.filter((s) => s.layer === "active").map((s) => s.text) ?? []
      );
      const subjAudit = runSubjectiveSubjectAuditor({
        subject: rubricProfile.subject,
        gradingParadigm: rubricProfile.gradingParadigm,
        subquestion: sq,
        rubric: input.rubric,
        studentTranscription: activeText,
        questionText: resolvedQuestionText,
        pointDecisions: stage2Eval.pointDecisions,
        ...(stage2Eval.bandAssessment ? { bandAssessment: stage2Eval.bandAssessment } : {})
      });
      if (subjAudit) {
        verifierAudits.set(sq.id, subjAudit);
      }
    }
  }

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
          cropAudit: visuals.crops.get(sq.id)?.cropAudit,
          rubric: input.rubric,
          verifierAudit: verifierAudits.get(sq.id),
          atomicVerification: atomicVerifications.get(sq.id)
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
    disableSymbolicOverride: disableReconcilerAndSymbolic,
    ...(verifierAudits.size > 0 ? { verifierAudits } : {}),
    ...(atomicVerifications.size > 0 ? { atomicVerifications } : {})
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
    initialReviewReasons: reconciled.extraReviewReasons,
    ...(reconciled.bandAssessments ? { bandAssessments: reconciled.bandAssessments } : {}),
    ...(reconciled.subquestionScoreCaps ? { subquestionScoreCaps: reconciled.subquestionScoreCaps } : {}),
    ...(reconciled.pointScoreCaps ? { pointScoreCaps: reconciled.pointScoreCaps } : {})
  });

  result.gradingPipeline = pipelineTag;
  result.imagePreprocessAudit = preparedStudentAnswer.preparation.audit;
  result.nextgenAudit = {
    engineVersion: "nextgen_v2",
    questionType,
    ...(rubricProfile.isExplicitMultiSubject
      ? {
          subject: rubricProfile.subject,
          gradingParadigm: rubricProfile.gradingParadigm,
          paperStyle
        }
      : {}),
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
