import { DEFAULT_UNREADABLE_REVIEW_THRESHOLD, resolveRubricProfile } from "../shared/types.js";
import type {
  AnswerEvidence,
  AppliedDeduction,
  AppliedGlobalDeduction,
  FinalAnswerJudgement,
  GradingMode,
  GradingResult,
  Rubric,
  RubricDecision,
  ScoringAggregation,
  ScoringDisposition,
  SubquestionBandAssessment,
  SubquestionBandResult,
  TeacherCommentary
} from "../shared/types.js";
import { logEvent } from "./systemLog.js";

export const REVIEW_CONFIDENCE_THRESHOLD = 0.6;

interface EvidenceReferenceCheck {
  validLineIds: string[];
  missingLineIds: string[];
  crossedOutLineIds: string[];
  uncertainLineIds: string[];
  lowConfidenceLineIds: string[];
}

function inspectEvidenceLineIds(evidence: AnswerEvidence, lineIds: string[]): EvidenceReferenceCheck {
  const linesById = new Map(evidence.lines.map((line) => [line.id, line]));
  const validLineIds: string[] = [];
  const missingLineIds: string[] = [];
  const crossedOutLineIds: string[] = [];
  const uncertainLineIds: string[] = [];
  const lowConfidenceLineIds: string[] = [];

  for (const lineId of [...new Set(lineIds)]) {
    const line = linesById.get(lineId);
    if (!line) {
      missingLineIds.push(lineId);
    } else if (line.status === "crossed_out") {
      crossedOutLineIds.push(lineId);
    } else if (line.status === "uncertain") {
      uncertainLineIds.push(lineId);
    } else if (!(line.text?.trim() || line.latex?.trim())) {
      uncertainLineIds.push(lineId);
    } else if (line.confidence < REVIEW_CONFIDENCE_THRESHOLD) {
      lowConfidenceLineIds.push(lineId);
    } else {
      validLineIds.push(lineId);
    }
  }

  return { validLineIds, missingLineIds, crossedOutLineIds, uncertainLineIds, lowConfidenceLineIds };
}

function directVisualEvidenceLineIds(evidence: AnswerEvidence, lineIds: string[]): string[] {
  const linesById = new Map(evidence.lines.map((line) => [line.id, line]));
  return [...new Set(lineIds)].filter((lineId) => {
    const line = linesById.get(lineId);
    return Boolean(line && line.status === "active" && (line.text.trim() || line.latex?.trim()));
  });
}

function localReviewEvidenceLineIds(evidence: AnswerEvidence, lineIds: string[]): string[] {
  const linesById = new Map(evidence.lines.map((line) => [line.id, line]));
  return [...new Set(lineIds)].filter((lineId) => {
    const line = linesById.get(lineId);
    return Boolean(line && line.status !== "crossed_out" && line.region);
  });
}

/**
 * A `not_present` decision needs a locatable absence audit.  An empty list of
 * evidence IDs only says that the model did not find a matching line; it does
 * not prove that the answer area was actually inspected.  Crossed-out lines
 * are valid absence evidence, while uncertain/low-confidence lines are not.
 */
function hasAuditableNotPresentEvidence(evidence: AnswerEvidence, lineIds: string[]): boolean {
  const uniqueLineIds = [...new Set(lineIds)];
  if (uniqueLineIds.length === 0) return false;
  const linesById = new Map(evidence.lines.map((line) => [line.id, line]));
  return uniqueLineIds.every((lineId) => {
    const line = linesById.get(lineId);
    const isStructuredAbsenceAudit = Boolean(
      line
      && line.status === "uncertain"
      && line.text.trim().startsWith("缺失审验锚点：")
      && line.region
    );
    if (isStructuredAbsenceAudit) return true;
    return Boolean(
      line
      && line.status !== "uncertain"
      && (line.text.trim() || line.latex?.trim())
      && line.confidence >= REVIEW_CONFIDENCE_THRESHOLD
      && line.region
    );
  });
}

export function normalizeEvidenceReferences(input: AnswerEvidence): AnswerEvidence {
  const seenLineIds = new Set<string>();
  const ambiguities = [...input.ambiguities];
  const lines = input.lines.filter((line) => {
    if (seenLineIds.has(line.id)) {
      ambiguities.push({ lineId: line.id, reason: "卷面转录返回了重复的行ID，已保留第一条", scoreImpact: "certain" });
      return false;
    }
    seenLineIds.add(line.id);
    return true;
  });
  const linesById = new Map(lines.map((line) => [line.id, line]));
  const finalAnswers = input.finalAnswers.filter((answer) => {
    const line = linesById.get(answer.lineId);
    if (!line) {
      ambiguities.push({ lineId: answer.lineId, reason: `最终答案引用了不存在的卷面行 ${answer.lineId}`, scoreImpact: "certain" });
      return false;
    }
    if (line.status === "crossed_out") {
      ambiguities.push({ lineId: answer.lineId, reason: "最终答案引用了已划掉的卷面行，已从有效候选中排除", scoreImpact: "certain" });
      return false;
    }
    return true;
  });
  return { ...input, lines, finalAnswers, ambiguities };
}

export const GRADING_ENGINE_VERSION = "2.5.1";
export const TEACHER_JUDGEMENT_VERSION = "model-authority-v1";
export const TEACHER_COMMENTARY_VERSION = "teacher-commentary-v3";

const roundScore = (n: number): number => Math.round(n * 1000) / 1000;

function summarizeSubquestionLossDetail(subquestion: GradingResult["subquestions"][number]): string {
  const lostReasons = subquestion.decisions
    .filter((d) => d.awardedScore < d.maxScore && (d.status === "not_satisfied" || d.status === "not_present" || d.status === "unreadable"))
    .map((d) => d.reason.trim())
    .filter(Boolean);
  const raw = lostReasons[0] || subquestion.finalAnswerReason?.trim() || "";
  const cleaned = raw
    .replace(/^NextGen\s*阶段\d+[^：:]*[：:]?\s*/u, "")
    .replace(/[。；;]+$/u, "")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 38 ? `${cleaned.slice(0, 37)}…` : cleaned;
}

export function createFallbackTeacherCommentary(result: GradingResult): TeacherCommentary {
  const lostPoints = result.subquestions.flatMap((subquestion) => subquestion.decisions
    .filter((decision) => decision.awardedScore < decision.maxScore && (decision.status === "not_satisfied" || decision.status === "not_present"))
    .map((decision) => ({
      subquestionId: subquestion.id,
      pointId: decision.pointId,
      scoreLost: roundScore(Math.max(0, decision.maxScore - decision.awardedScore)),
      reason: decision.reason,
      evidenceLineIds: decision.evidenceLineIds
    })));
  const auditConcerns = result.subquestions.flatMap((subquestion) => subquestion.decisions
    .filter((decision) => ["not_satisfied", "not_present", "unreadable", "insufficient_evidence"].includes(decision.status))
    .map((decision) => ({
      subquestionId: subquestion.id,
      pointId: decision.pointId,
      kind: decision.status === "unreadable" || decision.status === "insufficient_evidence" ? "uncertain_evidence" as const : "confirmed_issue" as const,
      reason: decision.reason,
      evidenceLineIds: decision.evidenceLineIds
    })));
  const strengths = result.subquestions.flatMap((subquestion) => subquestion.decisions
    .filter((decision) => decision.status === "satisfied")
    .map((decision) => `${subquestion.title}（${decision.pointId}）解答正确`));
  const reviewItems = result.reviewReasons;

  let overallComment: string;
  const isFullCredit = result.maxScore > 0 && result.score >= result.maxScore;
  const isConfirmedAllBlank =
    result.score === 0
    && result.subquestions.length > 0
    && result.reviewReasons.length === 0
    && result.subquestions.every(
      (sq) => sq.finalAnswerStatus === "missing" && sq.answerPresence === "no_effective_answer"
    );

  if (isFullCredit) {
    const baseFull = result.subquestions.length > 1
      ? `各小问解答完整、结论准确，得满分（${result.score}/${result.maxScore} 分）。`
      : `解答完整、结论准确，得满分（${result.score}/${result.maxScore} 分）。`;
    overallComment = result.reviewReasons.length > 0
      ? `${baseFull.slice(0, -1)}；个别卷面笔迹建议教师顺带核对。`
      : baseFull;
  } else if (isConfirmedAllBlank) {
    overallComment = `未见有效作答内容，本卷得 0/${result.maxScore} 分。`;
  } else {
    const subParts = result.subquestions.map((sq) => {
      if (sq.maxScore > 0 && sq.score >= sq.maxScore) {
        return `${sq.title} 得满分 ${sq.score}/${sq.maxScore} 分`;
      }
      if (sq.finalAnswerStatus === "missing" && sq.score === 0 && sq.answerPresence === "no_effective_answer") {
        return `${sq.title} 未作答（0/${sq.maxScore} 分）`;
      }
      const detail = summarizeSubquestionLossDetail(sq);
      return detail
        ? `${sq.title} 得 ${sq.score}/${sq.maxScore} 分（${detail}）`
        : `${sq.title} 得 ${sq.score}/${sq.maxScore} 分`;
    });

    const baseSummary = subParts.length > 0
      ? `本卷总分 ${result.score}/${result.maxScore} 分：${subParts.join("；")}。`
      : `本卷总分 ${result.score}/${result.maxScore} 分。`;

    if (result.reviewReasons.length > 0) {
      const flaggedTitles = result.subquestions
        .filter((sq) => sq.finalAnswerStatus === "uncertain" || sq.decisions.some((d) => d.requiresReview))
        .map((sq) => sq.title);
      const reviewNote = flaggedTitles.length > 0
        ? `其中 ${flaggedTitles.join("、")} 笔迹存在涂改或辨识存疑，建议人工核对原卷。`
        : "部分卷面笔迹存在辨识存疑，建议人工核对原卷。";
      overallComment = `${baseSummary}${reviewNote}`;
    } else {
      overallComment = baseSummary;
    }
  }

  return {
    overallComment,
    strengths: [...new Set(strengths)].slice(0, 8),
    lostPoints,
    auditConcerns,
    reviewItems,
    basedOnDecisionIds: result.subquestions.flatMap((subquestion) => subquestion.decisions.map((decision) => `${subquestion.id}:${decision.pointId}`)),
    status: "fallback",
    version: TEACHER_COMMENTARY_VERSION
  };
}

export function calculateGrade(input: {
  id: string;
  studentId: string;
  fileName: string;
  rubric: Rubric;
  evidence: AnswerEvidence;
  finalAnswerJudgements: FinalAnswerJudgement[];
  decisions: RubricDecision[];
  appliedDeductions?: AppliedDeduction[];
  modelName: string;
  durationMs: number;
  operationId?: string;
  previousResultId?: string;
  regradedAt?: string;
  regradeReason?: string;
  teacherJudgementVersion?: string;
  unreadableReviewThreshold?: number;
  evidenceValidationMode?: "extracted_text" | "direct_visual";
  gradingMode?: GradingMode;
  pointScoreOverrides?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  /** Optional deterministic per-point upper-bound caps from subject verifier audits (never inflates a lower score). */
  pointScoreCaps?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  initialReviewReasons?: string[];
  /** Optional essay/holistic band assessments for `band_matrix` & `GlobalDeductionRule` scoring. */
  bandAssessments?: readonly SubquestionBandAssessment[];
  /** Optional deterministic subquestion-level score caps from subject verifier audits (e.g. missing control group / thesis). */
  subquestionScoreCaps?: ReadonlyMap<string, { maxScore: number; reason: string }> | Readonly<Record<string, { maxScore: number; reason: string }>>;
}): GradingResult {
  const reviewReasons = new Set<string>(input.initialReviewReasons ?? []);
  const deductions = input.appliedDeductions ?? [];
  const bandAssessmentBySubquestion = new Map<string, SubquestionBandAssessment>(
    (input.bandAssessments ?? []).map((item) => [item.subquestionId, item])
  );
  const getPointScoreCap = (pointKey: string): number | undefined => {
    if (!input.pointScoreCaps) return undefined;
    const raw = "get" in input.pointScoreCaps
      ? (input.pointScoreCaps as ReadonlyMap<string, number>).get(pointKey)
      : (input.pointScoreCaps as Readonly<Record<string, number>>)[pointKey];
    return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, raw) : undefined;
  };
  const getSubquestionCap = (subquestionId: string): { maxScore: number; reason: string } | undefined => {
    if (!input.subquestionScoreCaps) return undefined;
    if ("get" in input.subquestionScoreCaps) {
      return (input.subquestionScoreCaps as ReadonlyMap<string, { maxScore: number; reason: string }>).get(subquestionId);
    }
    return (input.subquestionScoreCaps as Readonly<Record<string, { maxScore: number; reason: string }>>)[subquestionId];
  };
  const configuredThreshold = Number(input.unreadableReviewThreshold);
  const unreadableScoreThreshold = Number.isFinite(configuredThreshold) && configuredThreshold >= 0.5
    ? configuredThreshold
    : DEFAULT_UNREADABLE_REVIEW_THRESHOLD;

  const rubricProfile = resolveRubricProfile(input.rubric);
  const subquestionGrantsFullCredit = new Map<string, boolean>();

  const subquestions = input.rubric.subquestions.map((subquestion) => {
    const finalEvidenceItems = input.evidence.finalAnswers.filter((item) => item.subquestionId === subquestion.id);
    const modelJudgement = input.finalAnswerJudgements.find((item) => item.subquestionId === subquestion.id);
    const finalAnswerDecisionSource = modelJudgement?.decisionSource === "unreadable_local_review"
      ? "unreadable_local_review" as const
      : modelJudgement?.decisionSource === "local_numeric_review"
        ? "local_numeric_review" as const
        : modelJudgement?.decisionSource === "visual_local_review"
          ? "visual_local_review" as const
        : modelJudgement ? "teacher_model" as const : "missing_teacher_judgement" as const;
    const finalAnswerJudgement: FinalAnswerJudgement = modelJudgement ?? {
      subquestionId: subquestion.id,
      status: "uncertain",
      evidenceLineIds: [],
      studentAnswer: finalEvidenceItems.map((item) => item.expression).join("；"),
      referenceAnswer: subquestion.finalAnswers.map((item) => item.expression).join(" / "),
      reason: "教师模型未返回该小问的最终答案判定，不能自动发布结果。",
      confidence: 0
    };
    const finalAnswerStatus = finalAnswerJudgement.status;
    const finalEvidenceCheck = inspectEvidenceLineIds(input.evidence, finalAnswerJudgement.evidenceLineIds);
    const finalAnswerEvidenceLineIds = finalAnswerDecisionSource === "unreadable_local_review" || finalAnswerDecisionSource === "local_numeric_review" || finalAnswerDecisionSource === "visual_local_review"
      ? localReviewEvidenceLineIds(input.evidence, finalAnswerJudgement.evidenceLineIds)
      : finalEvidenceCheck.validLineIds;
    if (!modelJudgement) {
      reviewReasons.add(`${subquestion.title}缺少教师模型最终答案判定，需要人工复核。`);
    } else if (finalAnswerStatus === "uncertain") {
      reviewReasons.add(finalAnswerDecisionSource === "local_numeric_review"
        ? `${subquestion.title}最终答案的教师读取与局部审验结果冲突或无法确认，需要人工复核。`
        : `${subquestion.title}最终答案经视觉复查后仍无法可靠确认，需要人工复核。`);
    } else if (input.evidenceValidationMode === "direct_visual"
      && (finalAnswerStatus === "correct" || finalAnswerStatus === "incorrect")
      && (finalAnswerDecisionSource === "unreadable_local_review" || finalAnswerDecisionSource === "local_numeric_review" || finalAnswerDecisionSource === "visual_local_review"
        ? localReviewEvidenceLineIds(input.evidence, finalAnswerJudgement.evidenceLineIds)
        : directVisualEvidenceLineIds(input.evidence, finalAnswerJudgement.evidenceLineIds)).length === 0) {
      reviewReasons.add(`${subquestion.title}的教师模型最终答案判定缺少可定位的图像证据，需要人工复核。`);
    }

    // Legacy untyped physics fixtures without v3 multi-subject metadata keep historical
    // final-answer full-credit shortcut behavior. Explicit multi-subject / v3 rubrics
    // strictly respect `finalAnswerPolicy: "process_required"` (e.g. math proofs cannot
    // receive full credit by copying the printed conclusion) and non-shortcut aggregations.
    const isLegacyUntypedPhysicsRubric =
      !rubricProfile.isExplicitMultiSubject
      && subquestion.scoringAggregation === undefined
      && subquestion.pointCapCount === undefined
      && subquestion.alternativePaths === undefined
      && subquestion.bandDefinitions === undefined
      && subquestion.globalDeductions === undefined
      && !subquestion.scorePoints.some((pt) =>
        pt.pointKind === "proof_step"
        || pt.pointKind === "keypoint"
        || pt.pointKind === "diagram_feature"
        || pt.pointKind === "rubric_dimension"
      );
    const aggregationMode: ScoringAggregation = subquestion.scoringAggregation ?? "sum_points";
    const paradigmForbidsShortcut =
      rubricProfile.gradingParadigm === "point_matching"
      || rubricProfile.gradingParadigm === "rubric_band_essay"
      || rubricProfile.gradingParadigm === "visual_diagram";
    const aggregationForbidsShortcut =
      aggregationMode === "any_k_cap"
      || aggregationMode === "band_matrix";
    const grantsFullCredit = isLegacyUntypedPhysicsRubric
      ? finalAnswerStatus === "correct"
      : subquestion.finalAnswerPolicy === "full_credit"
        && !paradigmForbidsShortcut
        && !aggregationForbidsShortcut
        && finalAnswerStatus === "correct";
    subquestionGrantsFullCredit.set(subquestion.id, grantsFullCredit);
    const confirmedNoEffectiveAnswer = finalAnswerStatus === "missing"
      && finalAnswerJudgement.answerPresence === "no_effective_answer";
    if (input.operationId) {
      logEvent(input.operationId, "grading", "final_answer_authority_decision", `${subquestion.title}：教师模型判定最终答案为${finalAnswerStatus}`, {
        subquestionId: subquestion.id,
        teacherStatus: finalAnswerStatus,
        teacherReason: finalAnswerJudgement.reason,
        teacherConfidence: finalAnswerJudgement.confidence,
        teacherEvidenceLineIds: finalAnswerJudgement.evidenceLineIds,
        decisionSource: finalAnswerDecisionSource,
        grantsFullCredit,
        finalAnswerPolicy: subquestion.finalAnswerPolicy
      }, !modelJudgement || finalAnswerStatus === "uncertain" ? "warning" : finalAnswerStatus === "correct" ? "success" : "info");
    }

    const pointDecisions = subquestion.scorePoints.map((point) => {
      const modelDecision = input.decisions.find(
        (item) => item.subquestionId === subquestion.id && item.pointId === point.id
      );
      let decision: RubricDecision;
      if (!modelDecision) {
        decision = {
          subquestionId: subquestion.id,
          pointId: point.id,
          status: "not_present" as const,
          evidenceLineIds: [],
          evidenceQuote: "",
          reason: "模型未返回该评分点的判断，当前按未提供可确认的评分证据计0分。",
          confidence: 0,
          requiresReview: !confirmedNoEffectiveAnswer,
          ...(confirmedNoEffectiveAnswer ? {} : { reviewReason: "评分点缺少判断结果" }),
          decisionSource: "synthetic_missing"
        };
      } else {
        decision = { ...modelDecision, decisionSource: modelDecision.decisionSource ?? "model" };
        if (decision.status === "insufficient_evidence") {
          decision = {
            ...decision,
            status: "unreadable",
            requiresReview: true,
            reviewReason: decision.reviewReason || "卷面内容无法可靠辨认",
            decisionSource: "normalized_uncertain"
          };
        }
      }
      const isUnreadable = decision.status === "unreadable" || decision.status === "insufficient_evidence";
      const isMissingModelDecision = decision.decisionSource === "synthetic_missing" && !confirmedNoEffectiveAnswer;
      const isPendingVisualReview = (decision.decisionSource === "visual_local_review" || decision.decisionSource === "large_question_point_review") && decision.requiresReview;
      const isExcludedFromProcessAudit = decision.decisionSource === "synthetic_missing" || decision.decisionSource === "final_answer_authority";
      const isUnauditedNotPresent = decision.status === "not_present"
        && !isExcludedFromProcessAudit
        && !confirmedNoEffectiveAnswer
        && !hasAuditableNotPresentEvidence(input.evidence, decision.evidenceLineIds);
      if (isUnauditedNotPresent && !grantsFullCredit) {
        decision = {
          ...decision,
          requiresReview: true,
          reviewReason: decision.reviewReason || "未提供可定位的缺失审验证据，无法确认该评分点确实未作答"
        };
      }
      const isGuardedRiskDecision = (decision.decisionSource === "small_question_risk_guard" || decision.decisionSource === "visual_local_review") && decision.requiresReview;
      // Unreadable points are candidates until the whole-paper affected score is
      // known. A clear model status cannot independently force human review.
      const requiresReview = isMissingModelDecision
        || (!isUnreadable && isPendingVisualReview)
        || (isUnauditedNotPresent && !grantsFullCredit)
        || isGuardedRiskDecision;
      if (!isUnreadable && !isMissingModelDecision && !isPendingVisualReview && !isUnauditedNotPresent && !isGuardedRiskDecision && (decision.requiresReview || decision.reviewReason)) {
        decision = { ...decision, requiresReview: false, reviewReason: undefined };
      }
      const pointKey = `${subquestion.id}:${point.id}`;
      const overrideValue = input.pointScoreOverrides && "get" in input.pointScoreOverrides
        ? (input.pointScoreOverrides as ReadonlyMap<string, number>).get(pointKey)
        : input.pointScoreOverrides
          ? (input.pointScoreOverrides as Readonly<Record<string, number>>)[pointKey]
          : undefined;
      const hasScoreOverride = overrideValue !== undefined && Number.isFinite(overrideValue);
      const reviewedScore = hasScoreOverride
        ? roundScore(Math.max(0, Math.min(point.score, Number(overrideValue))))
        : undefined;
      const hasModelScore = decision.awardedScore !== undefined && Number.isFinite(decision.awardedScore);
      const modelScore = hasModelScore
        ? roundScore(Math.max(0, Math.min(point.score, Number(decision.awardedScore))))
        : undefined;
      const rawAwardedScore = roundScore(
        grantsFullCredit
          ? point.score
          : confirmedNoEffectiveAnswer
            ? 0
            : reviewedScore !== undefined
              ? reviewedScore
              : decision.status === "satisfied"
                ? (!isLegacyUntypedPhysicsRubric && modelScore !== undefined && modelScore > 0 && modelScore < point.score
                  ? modelScore
                  : point.score)
                : decision.status === "not_satisfied"
                  ? (modelScore ?? 0)
                  : 0
      );
      const pointCap = !grantsFullCredit ? getPointScoreCap(pointKey) : undefined;
      const wasCappedByPointCap = pointCap !== undefined && rawAwardedScore > pointCap + 1e-9;
      const awardedScore = wasCappedByPointCap
        ? roundScore(Math.min(rawAwardedScore, pointCap))
        : rawAwardedScore;
      const scoringDisposition: ScoringDisposition = grantsFullCredit
        ? "not_deducted_by_final_answer"
        : confirmedNoEffectiveAnswer
          ? "not_awarded"
          : wasCappedByPointCap
            ? (awardedScore > 0 ? "partially_awarded" : "not_awarded")
            : reviewedScore !== undefined
              ? reviewedScore > 0 ? "awarded_by_visual_review" : "not_awarded_by_visual_review"
              : decision.status === "satisfied"
                ? (rawAwardedScore < point.score ? "partially_awarded" : "awarded")
                : decision.status === "not_satisfied" && modelScore !== undefined
                  ? modelScore > 0 && modelScore < point.score ? "partially_awarded" : modelScore > 0 ? "awarded" : "not_awarded"
                  : "not_awarded";
      if (requiresReview) reviewReasons.add(decision.reviewReason || `${point.title}需要人工复核`);
      return {
        ...decision,
        requiresReview,
        scoringDisposition: scoringDisposition as ScoringDisposition,
        maxScore: point.score,
        awardedScore,
        uncertainScore: 0
      };
    });

    if (input.operationId) {
      pointDecisions.forEach((decision) => {
        const point = subquestion.scorePoints.find((candidate) => candidate.id === decision.pointId);
        logEvent(
          input.operationId!,
          "scoring",
          "score_point_audit",
          `${subquestion.title} / ${point?.title ?? decision.pointId}：${decision.awardedScore}/${decision.maxScore}分`,
          {
            subquestionId: subquestion.id,
            subquestionTitle: subquestion.title,
            pointId: decision.pointId,
            pointTitle: point?.title,
            status: decision.status,
            awardedScore: decision.awardedScore,
            maxScore: decision.maxScore,
            reason: decision.reason,
            evidenceLineIds: decision.evidenceLineIds,
            evidenceQuote: decision.evidenceQuote,
            confidence: decision.confidence,
            requiresReview: decision.requiresReview,
            reviewReason: decision.reviewReason,
            decisionSource: decision.decisionSource,
            scoringDisposition: decision.scoringDisposition
          },
          decision.requiresReview || decision.status === "unreadable" ? "warning" : decision.awardedScore > 0 ? "success" : "info"
        );
      });
    }

    const uniqueDeductions = deductions
      .filter((item) => item.subquestionId === subquestion.id)
      .reduce<Array<AppliedDeduction & { deductedScore: number }>>((items, deduction) => {
        const rule = subquestion.deductions.find((candidate) => candidate.id === deduction.ruleId);
        if (!rule || items.some((item) => {
          const priorRule = subquestion.deductions.find((candidate) => candidate.id === item.ruleId);
          return priorRule?.exclusiveGroup === rule.exclusiveGroup;
        })) return items;
        const safeDeduct = Number.isFinite(rule.deduct) ? roundScore(Math.max(0, rule.deduct)) : 0;
        items.push({ ...deduction, deductedScore: safeDeduct });
        return items;
      }, []);
    let processScore = roundScore(pointDecisions.reduce((sum, item) => sum + item.awardedScore, 0));
    let selectedPathId: string | undefined;
    let pathScores: Array<{ pathId: string; title: string; score: number; selected: boolean }> | undefined;
    let anyKCapApplied: { capCount?: number; awardedPointCount: number; cappedPointIds: string[] } | undefined;
    let bandResult: SubquestionBandResult | undefined;
    let bandHardScoreCap: number | undefined;
    let globalDeductionTotal = 0;

    if (!grantsFullCredit && aggregationMode === "any_k_cap") {
      const capCount =
        typeof subquestion.pointCapCount === "number"
        && Number.isFinite(subquestion.pointCapCount)
        && subquestion.pointCapCount > 0
          ? Math.floor(subquestion.pointCapCount)
          : undefined;
      const indexedAwarded = pointDecisions
        .map((decision, index) => ({ decision, index }))
        .filter((entry) => entry.decision.awardedScore > 0);
      indexedAwarded.sort((a, b) => (b.decision.awardedScore - a.decision.awardedScore) || (a.index - b.index));

      const keptIndices = new Set<number>();
      const cappedPointIds: string[] = [];
      let runningSum = 0;

      for (const entry of indexedAwarded) {
        const withinCountCap = capCount === undefined || keptIndices.size < capCount;
        const withinScoreCap = runningSum + 1e-9 < subquestion.maxScore;
        if (withinCountCap && withinScoreCap) {
          keptIndices.add(entry.index);
          runningSum = roundScore(runningSum + entry.decision.awardedScore);
        } else {
          cappedPointIds.push(entry.decision.pointId);
          entry.decision.scoringDisposition = "capped_by_any_k_rule";
        }
      }

      processScore = roundScore(Math.min(subquestion.maxScore, runningSum));
      anyKCapApplied = {
        ...(capCount !== undefined ? { capCount } : {}),
        awardedPointCount: keptIndices.size,
        cappedPointIds
      };
    } else if (!grantsFullCredit && aggregationMode === "best_of_paths") {
      const resolvedPaths: Array<{ pathId: string; title: string; pointIdSet: Set<string> }> = [];
      if (subquestion.alternativePaths && subquestion.alternativePaths.length > 0) {
        for (const pathDef of subquestion.alternativePaths) {
          resolvedPaths.push({
            pathId: pathDef.pathId,
            title: pathDef.title,
            pointIdSet: new Set(pathDef.scorePointIds)
          });
        }
      } else {
        const grouped = new Map<string, Set<string>>();
        for (const pt of subquestion.scorePoints) {
          if (!pt.pathId) continue;
          let set = grouped.get(pt.pathId);
          if (!set) {
            set = new Set<string>();
            grouped.set(pt.pathId, set);
          }
          set.add(pt.id);
        }
        for (const [pathId, pointIdSet] of grouped.entries()) {
          resolvedPaths.push({ pathId, title: pathId, pointIdSet });
        }
      }

      if (resolvedPaths.length > 0) {
        const allPathPointIds = new Set<string>();
        for (const pathDef of resolvedPaths) {
          for (const pid of pathDef.pointIdSet) allPathPointIds.add(pid);
        }

        const sharedScore = roundScore(
          pointDecisions
            .filter((d) => !allPathPointIds.has(d.pointId))
            .reduce((sum, d) => sum + d.awardedScore, 0)
        );

        const evaluatedPaths = resolvedPaths.map((pathDef) => {
          const pathScore = roundScore(
            pointDecisions
              .filter((d) => pathDef.pointIdSet.has(d.pointId))
              .reduce((sum, d) => sum + d.awardedScore, 0)
          );
          return { pathDef, score: pathScore };
        });

        let bestIdx = 0;
        for (let i = 1; i < evaluatedPaths.length; i += 1) {
          if (evaluatedPaths[i]!.score > evaluatedPaths[bestIdx]!.score) {
            bestIdx = i;
          }
        }
        const bestPath = evaluatedPaths[bestIdx]!;
        selectedPathId = bestPath.pathDef.pathId;
        pathScores = evaluatedPaths.map((entry, idx) => ({
          pathId: entry.pathDef.pathId,
          title: entry.pathDef.title,
          score: entry.score,
          selected: idx === bestIdx
        }));

        for (const decision of pointDecisions) {
          if (
            allPathPointIds.has(decision.pointId)
            && !bestPath.pathDef.pointIdSet.has(decision.pointId)
            && decision.awardedScore > 0
          ) {
            decision.scoringDisposition = "not_selected_alternative_path";
          }
        }

        processScore = roundScore(Math.min(subquestion.maxScore, roundScore(sharedScore + bestPath.score)));
      }
    } else if (
      !grantsFullCredit
      && (aggregationMode === "band_matrix"
        || Boolean(subquestion.bandDefinitions?.length)
        || Boolean(subquestion.globalDeductions?.length))
    ) {
      const bandAssessment = bandAssessmentBySubquestion.get(subquestion.id);
      const rawScoreBeforeGlobalDeductions = roundScore(Math.max(0, Math.min(subquestion.maxScore, processScore)));
      let bandConsistent = true;
      let inconsistencyReason: string | undefined;
      let selectedBandId = bandAssessment?.selectedBandId?.trim() || undefined;
      let selectedBandLabel: string | undefined;
      let expectedRange: [number, number] | undefined;

      if (subquestion.bandDefinitions && subquestion.bandDefinitions.length > 0 && selectedBandId) {
        const matchedBand = subquestion.bandDefinitions.find((b) => b.bandId === selectedBandId);
        if (!matchedBand) {
          bandConsistent = false;
          inconsistencyReason = `${subquestion.title}所选档位 ID「${selectedBandId}」未在评分标准分档矩阵中定义（band_score_inconsistency），需人工复核。`;
          reviewReasons.add(inconsistencyReason);
        } else {
          selectedBandLabel = matchedBand.label;
          expectedRange = [matchedBand.minScore, matchedBand.maxScore];
          if (
            rawScoreBeforeGlobalDeductions < matchedBand.minScore - 1e-6
            || rawScoreBeforeGlobalDeductions > matchedBand.maxScore + 1e-6
          ) {
            bandConsistent = false;
            inconsistencyReason = `${subquestion.title}所选档位「${matchedBand.label}」（${matchedBand.minScore}–${matchedBand.maxScore}分）与各维度累计分 ${rawScoreBeforeGlobalDeductions} 分不一致（band_score_inconsistency），需人工复核。`;
            reviewReasons.add(inconsistencyReason);
          }
        }
      }

      const appliedGlobalDeductions: AppliedGlobalDeduction[] = [];
      let wordCountCapApplied: number | undefined;
      let offTopicCapApplied: number | undefined;

      if (!confirmedNoEffectiveAnswer && subquestion.globalDeductions && subquestion.globalDeductions.length > 0) {
        for (const rule of subquestion.globalDeductions) {
          const params = rule.params ?? {};
          const maxDeduct =
            typeof rule.maxDeduct === "number" && Number.isFinite(rule.maxDeduct) && rule.maxDeduct >= 0
              ? rule.maxDeduct
              : undefined;
          const clampDeduct = (raw: number): number => {
            const safe = Number.isFinite(raw) ? Math.max(0, raw) : 0;
            return roundScore(maxDeduct !== undefined ? Math.min(safe, maxDeduct) : safe);
          };

          if (rule.kind === "word_count_shortfall") {
            const wc = bandAssessment?.estimatedWordCount;
            if (typeof wc === "number" && Number.isFinite(wc) && wc >= 0) {
              const floorCapWords = typeof params.floorCapWords === "number" ? params.floorCapWords : undefined;
              const floorCapMaxScore = typeof params.floorCapMaxScore === "number" ? params.floorCapMaxScore : undefined;
              if (
                floorCapWords !== undefined
                && Number.isFinite(floorCapWords)
                && floorCapMaxScore !== undefined
                && Number.isFinite(floorCapMaxScore)
                && wc < floorCapWords
              ) {
                wordCountCapApplied = wordCountCapApplied === undefined
                  ? roundScore(Math.max(0, floorCapMaxScore))
                  : roundScore(Math.min(wordCountCapApplied, Math.max(0, floorCapMaxScore)));
              }

              const minWords = typeof params.minWords === "number" ? params.minWords : 0;
              const hasExplicitStep = typeof params.stepWords === "number" && Number.isFinite(params.stepWords) && params.stepWords > 0;
              const fixedDeduct = typeof params.deductAmount === "number" && Number.isFinite(params.deductAmount) && params.deductAmount >= 0
                ? params.deductAmount
                : (typeof params.deduct === "number" && Number.isFinite(params.deduct) && params.deduct >= 0 ? params.deduct : undefined);
              if (minWords > 0 && wc < minWords) {
                let rawDeduct: number;
                if (fixedDeduct !== undefined && !hasExplicitStep) {
                  rawDeduct = fixedDeduct;
                } else {
                  const stepWords = hasExplicitStep ? (params.stepWords as number) : 50;
                  const deductPerStep = typeof params.deductPerStep === "number" && params.deductPerStep >= 0 ? params.deductPerStep : 1;
                  const shortfall = minWords - wc;
                  const steps = Math.ceil(shortfall / stepWords);
                  rawDeduct = steps * deductPerStep;
                }
                const deducted = clampDeduct(rawDeduct);
                if (deducted > 0) {
                  appliedGlobalDeductions.push({
                    ruleId: rule.id,
                    kind: rule.kind,
                    deductedScore: deducted,
                    reason: `${rule.description}（实估 ${wc} 字/词，低于下限 ${minWords}，扣 ${deducted} 分）`
                  });
                }
              }
            }
          } else if (rule.kind === "missing_title") {
            if (bandAssessment?.missingTitle === true) {
              const rawDeduct = typeof params.deductAmount === "number"
                ? params.deductAmount
                : (typeof params.deduct === "number" ? params.deduct : (maxDeduct ?? 2));
              const deducted = clampDeduct(rawDeduct);
              if (deducted > 0) {
                appliedGlobalDeductions.push({
                  ruleId: rule.id,
                  kind: rule.kind,
                  deductedScore: deducted,
                  reason: `${rule.description}（缺标题扣 ${deducted} 分）`
                });
              }
            }
          } else if (rule.kind === "typo_per_char") {
            const typoCount = bandAssessment?.typoCount;
            if (typeof typoCount === "number" && Number.isFinite(typoCount) && typoCount > 0) {
              const perChar = typeof params.deductPerChar === "number" && params.deductPerChar >= 0 ? params.deductPerChar : 1;
              const deducted = clampDeduct(Math.floor(typoCount) * perChar);
              if (deducted > 0) {
                appliedGlobalDeductions.push({
                  ruleId: rule.id,
                  kind: rule.kind,
                  deductedScore: deducted,
                  reason: `${rule.description}（错别字 ${Math.floor(typoCount)} 处，扣 ${deducted} 分）`
                });
              }
            }
          } else if (rule.kind === "off_topic_cap") {
            const sev = bandAssessment?.offTopicSeverity;
            const isOffTopic = bandAssessment?.offTopic === true || sev === "severe" || sev === "partial";
            if (isOffTopic) {
              const severeCap = typeof params.severeCapMaxScore === "number"
                ? params.severeCapMaxScore
                : (typeof params.capMaxScore === "number" ? params.capMaxScore : (typeof params.maxScore === "number" ? params.maxScore : subquestion.maxScore * 0.5));
              const partialCap = typeof params.partialCapMaxScore === "number"
                ? params.partialCapMaxScore
                : (typeof params.capMaxScore === "number" ? params.capMaxScore : subquestion.maxScore * 0.7);
              const capVal = roundScore(Math.max(0, sev === "partial" ? partialCap : severeCap));
              offTopicCapApplied = offTopicCapApplied === undefined
                ? capVal
                : roundScore(Math.min(offTopicCapApplied, capVal));
            }
          } else if (rule.kind === "custom") {
            const customDeduct = typeof params.deductAmount === "number"
              ? params.deductAmount
              : (typeof params.deduct === "number" ? params.deduct : undefined);
            if (params.triggered === true && customDeduct !== undefined) {
              const deducted = clampDeduct(customDeduct);
              if (deducted > 0) {
                appliedGlobalDeductions.push({
                  ruleId: rule.id,
                  kind: rule.kind,
                  deductedScore: deducted,
                  reason: rule.description
                });
              }
            }
          }
        }
      }

      globalDeductionTotal = roundScore(appliedGlobalDeductions.reduce((sum, item) => sum + item.deductedScore, 0));
      if (wordCountCapApplied !== undefined) {
        bandHardScoreCap = bandHardScoreCap === undefined
          ? wordCountCapApplied
          : Math.min(bandHardScoreCap, wordCountCapApplied);
      }
      if (offTopicCapApplied !== undefined) {
        bandHardScoreCap = bandHardScoreCap === undefined
          ? offTopicCapApplied
          : Math.min(bandHardScoreCap, offTopicCapApplied);
      }

      bandResult = {
        ...(selectedBandId ? { selectedBandId } : {}),
        ...(selectedBandLabel ? { selectedBandLabel } : {}),
        ...(expectedRange ? { expectedRange } : {}),
        rawScoreBeforeGlobalDeductions,
        bandConsistent,
        ...(inconsistencyReason ? { inconsistencyReason } : {}),
        ...(wordCountCapApplied !== undefined ? { wordCountCapApplied } : {}),
        ...(offTopicCapApplied !== undefined ? { offTopicCapApplied } : {}),
        appliedGlobalDeductions
      };
    }

    const externalCap = !grantsFullCredit ? getSubquestionCap(subquestion.id) : undefined;
    if (externalCap && Number.isFinite(externalCap.maxScore) && externalCap.maxScore >= 0) {
      bandHardScoreCap = bandHardScoreCap === undefined
        ? roundScore(externalCap.maxScore)
        : roundScore(Math.min(bandHardScoreCap, externalCap.maxScore));
    }

    const uncertainScore = 0;
    const scoreBeforeDeduction = grantsFullCredit
      ? roundScore(subquestion.maxScore)
      : processScore;
    let remainingDeductionBudget = roundScore(Math.max(0, scoreBeforeDeduction));
    const auditDeductions = uniqueDeductions.map((deduction) => {
      const deductedScore = grantsFullCredit
        ? 0
        : roundScore(Math.min(deduction.deductedScore, remainingDeductionBudget));
      remainingDeductionBudget = roundScore(Math.max(0, remainingDeductionBudget - deductedScore));
      return {
        ...deduction,
        deductedScore,
        scoringDisposition: grantsFullCredit
          ? "not_deducted_by_final_answer" as const
          : deductedScore > 0
            ? "awarded" as const
            : "not_deducted_by_score_floor" as const
      };
    });
    const subDeductions = grantsFullCredit
      ? []
      : auditDeductions.filter((deduction) => deduction.deductedScore > 0);
    const deductionTotal = roundScore(subDeductions.reduce((sum, item) => sum + item.deductedScore, 0));
    const effectiveUpperBound = bandHardScoreCap !== undefined
      ? Math.min(subquestion.maxScore, bandHardScoreCap)
      : subquestion.maxScore;
    const score = roundScore(
      Math.max(0, Math.min(effectiveUpperBound, roundScore(scoreBeforeDeduction - deductionTotal - globalDeductionTotal)))
    );
    const maximumPossibleScore = score;
    if (input.operationId) {
      logEvent(input.operationId, "scoring", "subquestion_score", `${subquestion.title}：${score}/${subquestion.maxScore}分`, {
        subquestionId: subquestion.id,
        finalAnswerStatus,
        teacherReason: finalAnswerJudgement.reason,
        teacherConfidence: finalAnswerJudgement.confidence,
        decisionSource: finalAnswerDecisionSource,
        grantsFullCredit,
        processScore,
        uncertainScore,
        maximumPossibleScore,
        appliedDeduction: deductionTotal,
        processPointsOverridden: grantsFullCredit,
        processAuditExecuted: true,
        notPresentPoints: pointDecisions.filter((item) => item.status === "not_present").length,
        unreadablePoints: pointDecisions.filter((item) => item.status === "unreadable" || item.status === "insufficient_evidence").length
      }, "success");
    }

    return {
      id: subquestion.id,
      title: subquestion.title,
      score,
      maxScore: subquestion.maxScore,
      maximumPossibleScore,
      uncertainScore,
      finalAnswerStatus,
      answerPresence: finalAnswerJudgement.answerPresence,
      finalAnswerReason: finalAnswerJudgement.reason,
      finalAnswerConfidence: finalAnswerJudgement.confidence,
      finalAnswerDecisionSource,
      finalAnswerEvidenceLineIds,
      studentFinalAnswer: finalAnswerJudgement.studentAnswer,
      referenceFinalAnswer: finalAnswerJudgement.referenceAnswer,
      processAuditSummary: {
        totalPoints: pointDecisions.length,
        satisfied: pointDecisions.filter((item) => item.status === "satisfied").length,
        notSatisfied: pointDecisions.filter((item) => item.status === "not_satisfied").length,
        uncertain: pointDecisions.filter((item) => item.status === "unreadable" || item.status === "insufficient_evidence").length,
        notPresent: pointDecisions.filter((item) => item.status === "not_present").length,
        unreadable: pointDecisions.filter((item) => item.status === "unreadable" || item.status === "insufficient_evidence").length,
        reviewRequired: pointDecisions.filter((item) => item.requiresReview).length
      },
      ...(subquestion.scoringAggregation ? { scoringAggregation: aggregationMode } : {}),
      ...(selectedPathId ? { selectedPathId } : {}),
      ...(pathScores ? { pathScores } : {}),
      ...(anyKCapApplied ? { anyKCapApplied } : {}),
      ...(bandResult ? { bandResult } : {}),
      decisions: pointDecisions,
      deductions: subDeductions,
      auditDeductions
    };
  });

  const unreadableAffectedDecisions = subquestions.flatMap((subquestion) => subquestion.decisions
    .filter((decision) => (
      decision.status === "unreadable" || decision.status === "insufficient_evidence"
    ) && decision.awardedScore < decision.maxScore)
    .map((decision) => ({ subquestionId: subquestion.id, decision })));
  const unreadableAffectedScore = roundScore(unreadableAffectedDecisions.reduce(
    (sum, item) => sum + Math.max(0, item.decision.maxScore - item.decision.awardedScore),
    0
  ));
  const unreadableReviewTriggered = unreadableAffectedScore > 0
    && unreadableAffectedScore >= unreadableScoreThreshold;

  if (unreadableReviewTriggered) {
    const pointIds = unreadableAffectedDecisions.map((item) => `${item.subquestionId}:${item.decision.pointId}`);
    reviewReasons.add(`卷面无法辨认导致 ${unreadableAffectedScore} 分未计入，达到教师设置的 ${unreadableScoreThreshold} 分人工复核阈值（评分点：${pointIds.join("、")}）。`);
    for (const item of unreadableAffectedDecisions) item.decision.requiresReview = true;
  }
  for (const subquestion of subquestions) {
    if (subquestion.processAuditSummary) {
      subquestion.processAuditSummary.reviewRequired = subquestion.decisions.filter((item) => item.requiresReview).length;
    }
  }
  if (input.operationId) {
    logEvent(input.operationId, "scoring", "unreadable_review_threshold", unreadableReviewTriggered
      ? `无法辨认影响 ${unreadableAffectedScore} 分，已达到 ${unreadableScoreThreshold} 分人工复核阈值`
      : `无法辨认影响 ${unreadableAffectedScore} 分，未达到 ${unreadableScoreThreshold} 分人工复核阈值`, {
      unreadableAffectedScore,
      unreadableScoreThreshold,
      unreadableReviewTriggered,
      affectedPointIds: unreadableAffectedDecisions.map((item) => `${item.subquestionId}:${item.decision.pointId}`)
    }, unreadableReviewTriggered ? "warning" : "success");
  }

  const allDecisions = subquestions.flatMap((item) => item.decisions);
  const expectedDecisionCount = input.rubric.subquestions.reduce((sum, item) => sum + item.scorePoints.length, 0);
  const executedDecisions = allDecisions.filter((item) => item.decisionSource !== "synthetic_missing" && item.decisionSource !== "final_answer_authority");
  // These ratios describe decisions that actually attempted a process-point
  // audit.  Authority decisions and synthetic placeholders are intentionally
  // outside the denominator: neither is evidence that the process point was
  // inspected.  A zero denominator means process auditing was not applicable
  // (for example, a final-answer-authority full-credit result), so expose a
  // neutral 100% rather than manufacturing a low rate from excluded rows.
  const metricDecisions = executedDecisions.filter((item) => item.status !== "not_required");
  const traceable = metricDecisions.filter((item) => {
    if (item.status === "not_present") {
      return hasAuditableNotPresentEvidence(input.evidence, item.evidenceLineIds);
    }
    if (input.evidenceValidationMode === "direct_visual") {
        return (item.decisionSource === "unreadable_local_review" || item.decisionSource === "visual_local_review" || item.decisionSource === "large_question_point_review"
          ? localReviewEvidenceLineIds(input.evidence, item.evidenceLineIds)
          : directVisualEvidenceLineIds(input.evidence, item.evidenceLineIds)).length > 0;
    }
    const evidenceCheck = inspectEvidenceLineIds(input.evidence, item.evidenceLineIds);
    return evidenceCheck.validLineIds.length > 0
      && evidenceCheck.missingLineIds.length === 0
      && evidenceCheck.crossedOutLineIds.length === 0
      && evidenceCheck.uncertainLineIds.length === 0
      && evidenceCheck.lowConfidenceLineIds.length === 0;
  }).length;
  const automatic = metricDecisions.filter((item) => {
    const evidenceCheck = inspectEvidenceLineIds(input.evidence, item.evidenceLineIds);
    const evidenceSupportsStatus = item.status === "not_present"
      ? hasAuditableNotPresentEvidence(input.evidence, item.evidenceLineIds)
      : input.evidenceValidationMode === "direct_visual"
        ? (item.decisionSource === "unreadable_local_review" || item.decisionSource === "visual_local_review" || item.decisionSource === "large_question_point_review"
          ? localReviewEvidenceLineIds(input.evidence, item.evidenceLineIds)
          : directVisualEvidenceLineIds(input.evidence, item.evidenceLineIds)).length > 0
        : evidenceCheck.validLineIds.length > 0
          && evidenceCheck.missingLineIds.length === 0
          && evidenceCheck.crossedOutLineIds.length === 0
          && evidenceCheck.uncertainLineIds.length === 0
          && evidenceCheck.lowConfidenceLineIds.length === 0;
    return (item.decisionSource === "model" || item.decisionSource === "unreadable_local_review" || item.decisionSource === "visual_local_review" || item.decisionSource === "large_question_point_review")
      && !item.requiresReview
      && item.status !== "unreadable"
      && item.status !== "insufficient_evidence"
      && evidenceSupportsStatus;
  }).length;
  const processMetricDenominator = metricDecisions.length;
  const ambiguousLineIds = new Set([
    ...input.evidence.lines.filter((line) => line.status === "uncertain").map((line) => line.id),
    ...input.evidence.ambiguities
      .filter((item) => item.scoreImpact !== "none" && item.lineId && input.evidence.lines.some((line) => line.id === item.lineId))
      .map((item) => item.lineId as string)
  ]);
  const rawTotalScore = subquestions.reduce((sum, item) => sum + item.score, 0);
  const score = roundScore(Math.max(0, Math.min(input.rubric.totalScore, rawTotalScore)));
  const maximumPossibleScore = score;
  const scoreResolutionReasons = subquestions.flatMap((subquestion) => {
    if (subquestionGrantsFullCredit.get(subquestion.id)) return [];
    const reasons: string[] = [];
    if (subquestion.finalAnswerStatus === "uncertain") {
      reasons.push(`${subquestion.title}最终答案仍不确定，复核可能改变该小问得分`);
    }
    if (subquestion.bandResult && !subquestion.bandResult.bandConsistent) {
      reasons.push(subquestion.bandResult.inconsistencyReason || `${subquestion.title}分档区间与维度得分不一致`);
    }
    for (const decision of subquestion.decisions) {
      if (decision.decisionSource === "synthetic_missing" && subquestion.answerPresence !== "no_effective_answer") {
        reasons.push(`${subquestion.title}/${decision.pointId}缺少实际评分决定`);
      } else if ((decision.status === "unreadable" || decision.status === "insufficient_evidence") && (unreadableReviewTriggered || decision.requiresReview)) {
        reasons.push(`${subquestion.title}/${decision.pointId}的评分证据无法确定`);
      } else if (decision.status === "not_present"
        && subquestion.answerPresence !== "no_effective_answer"
        && !hasAuditableNotPresentEvidence(input.evidence, decision.evidenceLineIds)) {
        reasons.push(`${subquestion.title}/${decision.pointId}的未作答结论没有可定位缺失审验`);
      }
    }
    return reasons;
  });
  const uniqueScoreResolutionReasons = [...new Set(scoreResolutionReasons)];

  return {
    id: input.id,
    studentId: input.studentId,
    fileName: input.fileName,
    score,
    maxScore: input.rubric.totalScore,
    maximumPossibleScore,
    scoreResolved: uniqueScoreResolutionReasons.length === 0,
    scoreResolutionReasons: uniqueScoreResolutionReasons,
    status: reviewReasons.size > 0 ? "needs_review" : "completed",
    reviewReasons: [...reviewReasons],
    evidence: input.evidence,
    subquestions,
    metrics: {
      ruleCoverage: expectedDecisionCount ? executedDecisions.length / expectedDecisionCount : 1,
      evidenceTraceability: processMetricDenominator ? traceable / processMetricDenominator : 1,
      autoDecisionRate: processMetricDenominator ? automatic / processMetricDenominator : 1,
      ambiguityRate: input.evidence.lines.length ? ambiguousLineIds.size / input.evidence.lines.length : 0,
      durationMs: input.durationMs
    },
    modelName: input.modelName,
    gradingMode: input.gradingMode,
    rubricVersion: input.rubric.version,
    gradingEngineVersion: GRADING_ENGINE_VERSION,
    teacherJudgementVersion: input.teacherJudgementVersion ?? TEACHER_JUDGEMENT_VERSION,
    reviewPolicy: {
      unreadableScoreThreshold,
      unreadableAffectedScore,
      unreadableReviewTriggered
    },
    previousResultId: input.previousResultId,
    regradedAt: input.regradedAt,
    regradeReason: input.regradeReason
  };
}
