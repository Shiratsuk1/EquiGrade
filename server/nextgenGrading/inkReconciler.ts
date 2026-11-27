import type {
  AnswerEvidence,
  AnswerLine,
  AnswerPresence,
  AppliedDeduction,
  FinalAnswerJudgement,
  FinalAnswerStatus,
  NextGenConflictTrigger,
  NextGenCropAudit,
  NextGenInkSegmentAudit,
  NextGenSubquestionAudit,
  Rubric,
  RubricDecision,
  SubquestionRubric
} from "../../shared/types.js";
import { normalizeEvidenceReferences } from "../gradingEngine.js";
import type {
  NextGenBlindPerception,
  NextGenBlindRegion,
  NextGenConflictArbiterItem,
  NextGenDirectSubquestionEvaluation,
  NextGenSubquestionEvaluation
} from "./schemas.js";

export const NEXTGEN_DIRECT_CONFIDENCE_THRESHOLD = 0.85;
import { countSignificantFigures, evaluateSingleExpressionAgainstRules } from "./symbolicPrecheck.js";
import type { ComposedSubquestionVisual, SymbolicPrecheckSummary } from "./types.js";
import { normalizedBoxToPixelRegion } from "./visualComposer.js";

export type NextGenPointDecisionInput = z.infer<typeof import("./schemas.js").nextgenPointDecisionSchema>;
import type { z } from "zod";

function formatReferenceAnswers(subquestion: SubquestionRubric): string {
  return subquestion.finalAnswers
    .map((rule) => (rule.unit ? `${rule.expression} ${rule.unit}`.trim() : rule.expression.trim()))
    .filter(Boolean)
    .join(" / ");
}

export function isSheetConfirmedBlankByStage1(
  rubric: Rubric,
  blindPerception: NextGenBlindPerception
): boolean {
  if (!blindPerception.isSheetEntirelyBlank) return false;
  if (rubric.subquestions.length === 0) return false;
  const regionMap = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));

  // Every expected subquestion must be explicitly accounted for with high confidence; an empty `regions: []`
  // is a localization anomaly, NEVER a blank sheet!
  for (const sq of rubric.subquestions) {
    const region = regionMap.get(sq.id);
    if (!region) return false;
    if (region.confidence < 0.85) return false;
    if (region.presence !== "no_effective_answer") return false;
    if (region.hasHandwrittenInk) return false;
    if (region.effectiveTranscription.trim() !== "") return false;
    if (region.ambiguousCandidates.some((c) => c.trim() !== "")) return false;
    const hasStudentSegment = region.inkSegments.some((seg) => seg.layer !== "printed_artifact");
    if (hasStudentSegment) return false;
  }
  return true;
}

export function detectSubquestionConflicts(params: {
  subquestion: SubquestionRubric;
  questionType: Rubric["questionType"];
  stage1Region: NextGenBlindRegion | undefined;
  precheck: SymbolicPrecheckSummary;
  stage2Eval: NextGenSubquestionEvaluation | undefined;
  cropAudit?: NextGenCropAudit;
}): NextGenConflictTrigger[] {
  const { subquestion, questionType, stage1Region, precheck, stage2Eval, cropAudit } = params;
  const triggers = new Set<NextGenConflictTrigger>();

  if (!stage1Region || !stage2Eval) {
    triggers.add("judge_uncertain_or_risk");
    return [...triggers];
  }

  const segmentLayerMap = new Map(stage1Region.inkSegments.map((s) => [s.segmentId, s.layer]));
  const activeSegments = stage1Region.inkSegments.filter((s) => s.layer === "active");
  const discardedSegments = stage1Region.inkSegments.filter(
    (s) => s.layer === "struck_out" || s.layer === "overwritten" || s.layer === "marginal_draft"
  );

  // 1. Anti-Washout Guard:
  //    a) Stage 1 saw zero active writing (whether struck_out or completely absent), yet Stage 2 awards `correct`.
  //    b) Stage 2 cites a struck_out / overwritten / marginal_draft segment as active evidence.
  const noStage1Active = activeSegments.length === 0 && stage1Region.effectiveTranscription.trim() === "";
  if (noStage1Active && stage2Eval.finalAnswerStatus === "correct") {
    triggers.add("anti_washout");
  }
  const citedDiscarded = stage2Eval.referencedActiveSegmentIds.some((id) => {
    const layer = segmentLayerMap.get(id);
    return layer === "struck_out" || layer === "overwritten" || layer === "marginal_draft";
  });
  if (citedDiscarded) {
    triggers.add("anti_washout");
  }

  // 2. Prior-Anchor Flip Guard:
  //    a) Deterministic symbolic precheck proved Stage 1's reading contradicts the rubric (`contradictory`),
  //       yet Stage 2 flipped the verdict to `correct`; OR
  //    b) Stage 1 blind reader observed non-empty, non-equivalent handwriting (regardless of blind confidence —
  //       lower blind confidence increases Stage 2 reference-anchoring washout risk!) and Stage 2 overrode
  //       Stage 1's blind reading to match the reference answer (`!agreesWithStage1Blind`, or changed small token); OR
  //    c) Symmetric reverse gate: high-confidence Stage 1 blind reading (>= 0.80) matched rubric (`equivalent`)
  //       deterministically, yet Stage 2 did not mark it `correct`.
  const hasNonEmptyBlindReading = stage1Region.effectiveTranscription.trim() !== "";
  const normExpr = (s: string) => s
    .normalize("NFKC")
    .replace(/\\(?:quad|;|,|:|!)/g, "")
    .replace(/[\s$\\{},，;；、]/g, "")
    .toLowerCase();
  const isProseDiagram = stage1Region.structureSlots?.kind === "diagram" || isDiagramSubquestionByRubric(subquestion);
  const stage2Observed = stage2Eval.cropObservedAnswer.trim();
  const stage1Observed = stage1Region.effectiveTranscription.trim();
  const expressionsEquivalent = (() => {
    if (!stage2Observed || !stage1Observed) return false;
    if (normExpr(stage2Observed) === normExpr(stage1Observed)) return true;
    if (isProseDiagram) return false;
    return evaluateSingleExpressionAgainstRules(
      stage2Observed,
      [{ expression: stage1Observed }]
    ).status === "equivalent";
  })();
  const hasAlterationRisk =
    discardedSegments.length > 0
    || stage1Region.visualClarity === "heavy_alteration"
    || stage1Region.visualClarity === "severely_degraded";
  const stage2OverrodeStage1 =
    (!stage2Eval.agreesWithStage1Blind && (!expressionsEquivalent || hasAlterationRisk))
    || (questionType === "small" && !isProseDiagram && !expressionsEquivalent);
  if (
    hasNonEmptyBlindReading
    && stage2Eval.finalAnswerStatus === "correct"
    && precheck.matchingCandidates.length === 0
    && (
      precheck.effectiveMatchStatus === "contradictory"
      || (precheck.effectiveMatchStatus !== "equivalent" && stage2OverrodeStage1)
    )
  ) {
    triggers.add("prior_anchor_flip");
  }
  if (
    stage1Region.confidence >= 0.80
    && precheck.effectiveMatchStatus === "equivalent"
    && stage2Eval.finalAnswerStatus !== "correct"
  ) {
    triggers.add("prior_anchor_flip");
  }

  // 3. Score-Sensitive Candidate Ambiguity (Unconditional VoI Gate: ΔS(H(I), C) > 0):
  //    a) Explicit beam split: Stage 1's candidate beam contains both a rubric-matching and non-matching reading.
  //    b) Structural altered-slot split: inside a heavily altered / degraded region with discarded ink,
  //       either Stage 1 & Stage 2 disagree, blind confidence is low, or the primary structural slot matches
  //       a rubric expression while another cramped/retouched slot caused Stage 2 to reject
  //       (skipped when both stages already agree a large subquestion has no final answer written).
  if (
    precheck.matchingCandidates.length > 0
    && precheck.nonMatchingCandidates.length > 0
  ) {
    triggers.add("score_sensitive_ambiguity");
  } else if (stage1Region.visualClarity === "heavy_alteration" || stage1Region.visualClarity === "severely_degraded") {
    const bothAgreeFinalMissing =
      questionType === "large"
      && stage1Region.effectiveTranscription.trim() === ""
      && stage2Eval.finalAnswerStatus === "missing"
      && stage2Eval.agreesWithStage1Blind;
    if (!bothAgreeFinalMissing) {
      if (discardedSegments.length > 0) {
        const primaryToken = stage1Region.structureSlots.primaryValueOrMantissa.trim();
        const partialSlotMatchesRubric =
          stage2Eval.finalAnswerStatus === "incorrect"
          && primaryToken.length >= 2
          && subquestion.finalAnswers.some((rule) => rule.expression.includes(primaryToken));
        if (!stage2Eval.agreesWithStage1Blind || stage1Region.confidence < 0.75 || partialSlotMatchesRubric) {
          triggers.add("score_sensitive_ambiguity");
        }
      } else if (stage1Region.confidence < 0.70 && stage2Eval.finalAnswerStatus !== "missing") {
        triggers.add("stroke_alteration_audit");
      }
    }
  }

  // 4. Crop Truncation / Machine Empty-Crop Alert:
  if (stage2Eval.riskFlags.includes("crop_truncated") || cropAudit?.cropEmptyOrMisaligned === true) {
    triggers.add("crop_truncation");
  }

  // 4b. Unconditional Stroke-Alteration Audit (independent of Stage 1 reporting struck_out):
  //     a) Choice-set domain violation (e.g. "&", "/", "\" instead of [A-F] / custom choice domain)
  //     b) Deterministic local pixel diagonal strike-through / dense scribble detection
  const choiceRuleRegex = (() => {
    if (subquestion.choiceDomainPattern) {
      try {
        return new RegExp(subquestion.choiceDomainPattern, "i");
      } catch {
        // Fallback to default physics choice pattern
      }
    }
    return /^[A-F]{1,6}$/i;
  })();
  const isChoiceDomain =
    subquestion.finalAnswers.length > 0
    && subquestion.finalAnswers.every((rule) => choiceRuleRegex.test(rule.expression.trim()));
  if (isChoiceDomain) {
    const choiceTokenPattern = subquestion.choiceDomainPattern
      ? /^[A-Ga-gTtFf\s,，、.;；]+$/
      : /^[A-Fa-f\s,，、.;；]+$/;
    const blindText = stage1Region.effectiveTranscription.trim();
    const judgeText = stage2Eval.cropObservedAnswer.trim();
    if (
      (blindText !== "" && !choiceTokenPattern.test(blindText))
      || (judgeText !== "" && !choiceTokenPattern.test(judgeText))
    ) {
      triggers.add("stroke_alteration_audit");
    }
  }
  if (cropAudit?.suspectedStrikeThrough === true && stage2Eval.finalAnswerStatus !== "missing") {
    triggers.add("stroke_alteration_audit");
  }

  // 5. Explicit Judge Uncertainty / Visual Risk:
  const hasVisualRisk = stage2Eval.riskFlags.some((f) => f !== "none" && f !== "crop_truncated");
  if (stage2Eval.finalAnswerStatus === "uncertain" || hasVisualRisk) {
    triggers.add("judge_uncertain_or_risk");
  }

  if (questionType === "large" && stage2Eval.finalAnswerStatus !== "correct") {
    const hasUnreadablePoint = stage2Eval.pointDecisions.some(
      (pt) => pt.status === "unreadable" || pt.requiresReview
    );
    if (hasUnreadablePoint) {
      triggers.add("judge_uncertain_or_risk");
    }
  }

  return [...triggers];
}

export function detectDirectModeEscalations(params: {
  subquestion: SubquestionRubric;
  questionType: Rubric["questionType"];
  directEval: NextGenDirectSubquestionEvaluation | undefined;
  precheck: SymbolicPrecheckSummary;
  cropAudit?: NextGenCropAudit;
}): NextGenConflictTrigger[] {
  const { subquestion, questionType, directEval, precheck, cropAudit } = params;
  const triggers = new Set<NextGenConflictTrigger>();

  if (!directEval) {
    triggers.add("judge_uncertain_or_risk");
    return [...triggers];
  }

  const isConfirmedBlank =
    directEval.finalAnswerStatus === "missing"
    && directEval.presence === "no_effective_answer"
    && !directEval.hasHandwrittenInk;

  if (isConfirmedBlank) {
    if (directEval.confidence < 0.80) {
      triggers.add("low_confidence_review");
    }
  } else {
    if (directEval.confidence < NEXTGEN_DIRECT_CONFIDENCE_THRESHOLD) {
      triggers.add("low_confidence_review");
    }
  }

  // Anti-washout guard in Direct-First: all ink segments are struck_out/discarded yet verdict claims `correct`
  const activeDirectSegs = directEval.inkSegments.filter((s) => s.layer === "active");
  const discardedDirectSegs = directEval.inkSegments.filter(
    (s) => s.layer === "struck_out" || s.layer === "overwritten" || s.layer === "marginal_draft"
  );
  if (
    directEval.finalAnswerStatus === "correct"
    && activeDirectSegs.length === 0
    && discardedDirectSegs.length > 0
  ) {
    triggers.add("anti_washout");
  }

  const hasVisualRisk = directEval.riskFlags.some((f) => f !== "none" && f !== "crop_truncated");
  if (directEval.finalAnswerStatus === "uncertain" || hasVisualRisk) {
    triggers.add("judge_uncertain_or_risk");
  }
  if (questionType === "large" && directEval.finalAnswerStatus !== "correct") {
    const hasUnreadablePoint = directEval.pointDecisions.some(
      (pt) => pt.status === "unreadable" || pt.requiresReview
    );
    if (hasUnreadablePoint) {
      triggers.add("judge_uncertain_or_risk");
    }
  }

  if (directEval.riskFlags.includes("crop_truncated") || cropAudit?.cropEmptyOrMisaligned === true) {
    triggers.add("crop_truncation");
  }

  if (precheck.matchingCandidates.length > 0 && precheck.nonMatchingCandidates.length > 0) {
    triggers.add("score_sensitive_ambiguity");
  }

  const observedText = directEval.observedAnswer.trim();
  if (
    directEval.finalAnswerStatus === "correct"
    && observedText !== ""
    && precheck.effectiveMatchStatus === "contradictory"
    && precheck.matchingCandidates.length === 0
  ) {
    triggers.add("prior_anchor_flip");
  }

  const directChoiceRegex = (() => {
    if (subquestion.choiceDomainPattern) {
      try {
        return new RegExp(subquestion.choiceDomainPattern, "i");
      } catch {
        // Fallback to default physics choice pattern
      }
    }
    return /^[A-F]{1,6}$/i;
  })();
  const isChoiceDomain =
    subquestion.finalAnswers.length > 0
    && subquestion.finalAnswers.every((rule) => directChoiceRegex.test(rule.expression.trim()));
  if (isChoiceDomain && observedText !== "") {
    const choiceTokenPattern = subquestion.choiceDomainPattern
      ? /^[A-Ga-gTtFf\s,，、.;；]+$/
      : /^[A-Fa-f\s,，、.;；]+$/;
    if (!choiceTokenPattern.test(observedText)) {
      triggers.add("stroke_alteration_audit");
    }
  }

  return [...triggers];
}

export interface ReconcileAllSubquestionsResult {
  evidence: AnswerEvidence;
  finalAnswerJudgements: FinalAnswerJudgement[];
  decisions: RubricDecision[];
  appliedDeductions: AppliedDeduction[];
  subquestionAudits: NextGenSubquestionAudit[];
  extraReviewReasons: string[];
}

export function buildBlankFastExitArtifacts(params: {
  rubric: Rubric;
  blindPerception: NextGenBlindPerception;
  imageWidth: number;
  imageHeight: number;
}): ReconcileAllSubquestionsResult {
  const { rubric, blindPerception, imageWidth, imageHeight } = params;
  const regionMap = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));

  const finalAnswerJudgements: FinalAnswerJudgement[] = [];
  const decisions: RubricDecision[] = [];
  const subquestionAudits: NextGenSubquestionAudit[] = [];

  for (const sq of rubric.subquestions) {
    const r = regionMap.get(sq.id);
    finalAnswerJudgements.push({
      subquestionId: sq.id,
      status: "missing",
      answerPresence: "no_effective_answer",
      evidenceLineIds: [],
      studentAnswer: "",
      referenceAnswer: formatReferenceAnswers(sq),
      reason: "NextGen 阶段1零先验盲读确认作答区完全空白，无任何学生手写笔迹。",
      confidence: r?.confidence ?? 1,
      decisionSource: "teacher_model"
    });

    for (const pt of sq.scorePoints) {
      decisions.push({
        subquestionId: sq.id,
        pointId: pt.id,
        status: "not_present",
        evidenceLineIds: [],
        evidenceQuote: "",
        reason: "零先验盲读确认未作答",
        confidence: 1,
        requiresReview: false,
        decisionSource: "synthetic_missing"
      });
    }

    subquestionAudits.push({
      subquestionId: sq.id,
      stage1Blind: {
        presence: "no_effective_answer",
        effectiveTranscription: "",
        ambiguousCandidates: [],
        visualClarity: r?.visualClarity ?? "crystal_clear",
        confidence: r?.confidence ?? 1,
        structureSlots: r?.structureSlots ?? {
          kind: "plain",
          signOrDirection: "",
          primaryValueOrMantissa: "",
          radicandOrNumerator: "",
          exponentOrDenominator: "",
          unit: "",
          diagramObservation: ""
        },
        inkSegments: (r?.inkSegments ?? []).map((seg) => ({
          segmentId: seg.segmentId,
          layer: seg.layer,
          text: seg.text,
          latex: seg.latex,
          normalizedBox: seg.box,
          pixelRegion: normalizedBoxToPixelRegion(seg.box, Math.max(1, imageWidth), Math.max(1, imageHeight)),
          visualNote: seg.visualNote
        }))
      },
      conflictTriggers: [],
      resolutionStage: "stage1_blank_fast_exit"
    });
  }

  return {
    evidence: normalizeEvidenceReferences({ lines: [], finalAnswers: [], ambiguities: [] }),
    finalAnswerJudgements,
    decisions,
    appliedDeductions: [],
    subquestionAudits,
    extraReviewReasons: []
  };
}

function isDiagramSubquestionByRubric(sq: SubquestionRubric): boolean {
  const joinedRef = sq.finalAnswers.map((a) => a.expression).join(" ");
  const joinedDesc = `${sq.title} ${sq.scorePoints.map((p) => `${p.title} ${p.description} ${p.expected}`).join(" ")}`;
  return /图像|作图|连线|描点|光路|力图|电路图/.test(joinedDesc) && !/^[A-F\s]+$/i.test(joinedRef.trim());
}

export function isSubquestionConfirmedExactByStage1(
  subquestion: SubquestionRubric,
  region: NextGenBlindRegion | undefined,
  precheck: SymbolicPrecheckSummary | undefined,
  crop?: ComposedSubquestionVisual
): boolean {
  if (!region || !precheck) return false;
  if (crop?.cropAudit.cropEmptyOrMisaligned === true || crop?.cropAudit.suspectedStrikeThrough === true) {
    return false;
  }
  if (subquestion.finalAnswers.length === 0 || subquestion.deductions.length > 0) return false;

  // 1) Confirmed handwritten non-empty answer
  if (region.presence !== "confirmed_answer") return false;
  if (!region.hasHandwrittenInk) return false;
  if (region.effectiveTranscription.trim() === "") return false;

  // 2) Crystal-clear visual certainty
  if (region.visualClarity !== "crystal_clear") return false;
  if (region.confidence < 0.90) return false;

  // 3) Non-diagram modality (diagram questions must always go to Stage 2 vision)
  if (region.structureSlots?.kind === "diagram" || isDiagramSubquestionByRubric(subquestion)) return false;

  // 4) Zero altered / discarded ink layers, and at least one active segment
  const hasDiscardedInk = region.inkSegments.some(
    (seg) => seg.layer === "struck_out" || seg.layer === "overwritten" || seg.layer === "marginal_draft"
  );
  if (hasDiscardedInk) return false;
  const hasActiveSegment = region.inkSegments.some((seg) => seg.layer === "active");
  if (!hasActiveSegment) return false;

  // 5) Zero ambiguous visual candidates
  if (region.ambiguousCandidates.filter((c) => c.trim() !== "").length > 0) return false;

  // 6) Deterministic 100% exact symbolic / numeric precheck match
  if (precheck.effectiveMatchStatus !== "equivalent") return false;
  if (precheck.precisionRelation === "trailing_zero_or_sigfig_mismatch") return false;
  if (precheck.significantFiguresSatisfied === false) return false;
  if (precheck.nonMatchingCandidates.length > 0) return false;

  const allRulesPureNumeric = subquestion.finalAnswers.every((r) => countSignificantFigures(r.expression) !== null);
  if (
    (allRulesPureNumeric || (precheck.significantFiguresExpected !== null && precheck.significantFiguresObserved !== null))
    && precheck.precisionRelation !== "exact_match"
  ) {
    return false;
  }

  return true;
}

export function isSubquestionDeterministicallyLockedByStage1(params: {
  subquestion: SubquestionRubric;
  questionType: Rubric["questionType"];
  region: NextGenBlindRegion | undefined;
  precheck: SymbolicPrecheckSummary | undefined;
  crop: ComposedSubquestionVisual | undefined;
}): NextGenSubquestionEvaluation | null {
  const { subquestion, questionType, region, precheck, crop } = params;
  if (questionType !== "small" || !region) return null;

  const isDiagram = region.structureSlots?.kind === "diagram" || isDiagramSubquestionByRubric(subquestion);
  if (isDiagram) return null;

  const hasDiscardedInk = region.inkSegments.some(
    (seg) => seg.layer === "struck_out" || seg.layer === "overwritten" || seg.layer === "marginal_draft"
  );
  if (crop?.cropAudit.cropEmptyOrMisaligned === true || crop?.cropAudit.suspectedStrikeThrough === true) {
    return null;
  }

  // 1. Deterministic blank subquestion lock
  if (
    region.presence === "no_effective_answer"
    && !region.hasHandwrittenInk
    && region.effectiveTranscription.trim() === ""
    && region.confidence >= 0.90
    && !hasDiscardedInk
    && region.inkSegments.every((seg) => seg.layer === "printed_artifact")
  ) {
    return {
      subquestionId: subquestion.id,
      cropObservedAnswer: "",
      agreesWithStage1Blind: true,
      stage1OverrideEvidence: "",
      referencedActiveSegmentIds: [],
      finalAnswerStatus: "missing",
      constraintChecks: {
        mathematicalEquivalence: "not_applicable",
        significantFigures: "not_required",
        unitAndDirection: "not_required"
      },
      riskFlags: ["none"],
      reason: "Stage 1 零先验确认该空完全空白未作答，本地锁定为 missing。",
      confidence: region.confidence,
      pointDecisions: [],
      appliedDeductions: []
    };
  }

  // 2. Deterministic exact full-credit subquestion lock
  if (isSubquestionConfirmedExactByStage1(subquestion, region, precheck, crop)) {
    const activeIds = region.inkSegments.filter((seg) => seg.layer === "active").map((seg) => seg.segmentId);
    return {
      subquestionId: subquestion.id,
      cropObservedAnswer: region.effectiveTranscription.trim(),
      agreesWithStage1Blind: true,
      stage1OverrideEvidence: "",
      referencedActiveSegmentIds: activeIds,
      finalAnswerStatus: "correct",
      constraintChecks: {
        mathematicalEquivalence: "matched",
        significantFigures: "satisfied",
        unitAndDirection: "satisfied"
      },
      riskFlags: ["none"],
      reason: `Stage 1 零先验清晰识别 ${region.effectiveTranscription.trim()}，本地符号预检精确等价满分（${precheck?.effectiveReason ?? "等价"}），跳过重复判分。`,
      confidence: region.confidence,
      pointDecisions: [],
      appliedDeductions: []
    };
  }

  return null;
}

export function isSheetConfirmedExactFullCreditByStage1(
  rubric: Rubric,
  blindPerception: NextGenBlindPerception,
  prechecks: ReadonlyMap<string, SymbolicPrecheckSummary>,
  crops?: ReadonlyMap<string, ComposedSubquestionVisual>
): boolean {
  if (rubric.questionType !== "small") return false;
  if (rubric.subquestions.length === 0) return false;
  if (blindPerception.isSheetEntirelyBlank) return false;
  if (!rubric.subquestions.every((sq) => sq.deductions.length === 0)) return false;

  const regionMap = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));
  for (const sq of rubric.subquestions) {
    if (!isSubquestionConfirmedExactByStage1(sq, regionMap.get(sq.id), prechecks.get(sq.id), crops?.get(sq.id))) {
      return false;
    }
  }
  return true;
}

export function buildExactMatchFastExitArtifacts(params: {
  rubric: Rubric;
  imageWidth: number;
  imageHeight: number;
  blindPerception: NextGenBlindPerception;
  prechecks: ReadonlyMap<string, SymbolicPrecheckSummary>;
  crops: ReadonlyMap<string, ComposedSubquestionVisual>;
}): ReconcileAllSubquestionsResult {
  const { rubric, imageWidth, imageHeight, blindPerception, prechecks, crops } = params;
  const regionMap = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));

  const lines: AnswerLine[] = [];
  const finalAnswerEvidences: AnswerEvidence["finalAnswers"] = [];
  const finalAnswerJudgements: FinalAnswerJudgement[] = [];
  const decisions: RubricDecision[] = [];
  const subquestionAudits: NextGenSubquestionAudit[] = [];

  for (const sq of rubric.subquestions) {
    const r = regionMap.get(sq.id)!;
    const precheck = prechecks.get(sq.id)!;
    const crop = crops.get(sq.id);
    const finalExpression = r.effectiveTranscription.trim();

    const cropPixelRegion: [number, number, number, number] = crop
      ? [crop.cropAudit.pixelBox.left, crop.cropAudit.pixelBox.top, crop.cropAudit.pixelBox.width, crop.cropAudit.pixelBox.height]
      : [0, 0, imageWidth, imageHeight];

    const activeLineIdsForSq: string[] = [];
    const segmentAudits: NextGenInkSegmentAudit[] = [];
    const rawSegments = r.inkSegments;
    const totalStudentSegs = rawSegments.filter((s) => s.layer !== "printed_artifact").length;
    const rowBands = crop?.inkRowBands ?? [];
    let studentSegIndex = 0;

    for (const seg of rawSegments) {
      const segBox = seg.box ?? [0, 0, 0, 0];
      const hasExplicitBox = Math.abs(segBox[2] - segBox[0]) >= 12 && Math.abs(segBox[3] - segBox[1]) >= 8;
      let pixelRegion: [number, number, number, number];
      let resolvedNormBox: [number, number, number, number] = segBox;
      if (hasExplicitBox) {
        pixelRegion = normalizedBoxToPixelRegion(segBox, imageWidth, imageHeight);
      } else if (seg.layer !== "printed_artifact" && rowBands.length > 0) {
        const bandIdx = Math.min(
          rowBands.length - 1,
          Math.floor((studentSegIndex * rowBands.length) / Math.max(1, totalStudentSegs))
        );
        pixelRegion = rowBands[bandIdx]!;
        resolvedNormBox = [
          Math.round((pixelRegion[0] / Math.max(1, imageWidth)) * 1000),
          Math.round((pixelRegion[1] / Math.max(1, imageHeight)) * 1000),
          Math.round(((pixelRegion[0] + pixelRegion[2]) / Math.max(1, imageWidth)) * 1000),
          Math.round(((pixelRegion[1] + pixelRegion[3]) / Math.max(1, imageHeight)) * 1000)
        ];
      } else {
        pixelRegion = cropPixelRegion;
        resolvedNormBox = crop?.cropAudit.sourceBox ?? segBox;
      }
      if (seg.layer !== "printed_artifact") {
        studentSegIndex += 1;
      }

      segmentAudits.push({
        segmentId: seg.segmentId,
        layer: seg.layer,
        text: seg.text,
        latex: seg.latex ?? "",
        normalizedBox: resolvedNormBox,
        pixelRegion,
        visualNote: seg.visualNote
      });
      if (seg.layer === "printed_artifact") continue;

      const globalLineId = `${sq.id}::${seg.segmentId}`;
      const displayText = seg.text.trim() || (seg.latex ?? "").trim() || finalExpression;
      lines.push({
        id: globalLineId,
        text: displayText,
        ...((seg.latex ?? "").trim() ? { latex: (seg.latex ?? "").trim() } : { latex: finalExpression }),
        region: pixelRegion,
        status: "active",
        confidence: r.confidence,
        alternatives: []
      });
      activeLineIdsForSq.push(globalLineId);
    }

    if (activeLineIdsForSq.length === 0) {
      const fallbackLineId = `${sq.id}::fast-exit-verified`;
      lines.push({
        id: fallbackLineId,
        text: finalExpression,
        latex: finalExpression,
        region: cropPixelRegion,
        status: "active",
        confidence: r.confidence,
        alternatives: []
      });
      activeLineIdsForSq.push(fallbackLineId);
    }

    finalAnswerEvidences.push({
      subquestionId: sq.id,
      lineId: activeLineIdsForSq[0]!,
      expression: finalExpression,
      confidence: r.confidence
    });

    const reason = `NextGen 阶段1零先验清晰盲读笔迹明确无涂改（${finalExpression}），本地确定性校验与参考答案精确一致（${precheck.effectiveReason}）。`;

    finalAnswerJudgements.push({
      subquestionId: sq.id,
      status: "correct",
      answerPresence: "confirmed_answer",
      evidenceLineIds: activeLineIdsForSq,
      studentAnswer: finalExpression,
      referenceAnswer: formatReferenceAnswers(sq),
      reason,
      confidence: r.confidence,
      decisionSource: "teacher_model"
    });

    for (const pt of sq.scorePoints) {
      decisions.push({
        subquestionId: sq.id,
        pointId: pt.id,
        status: "satisfied",
        evidenceLineIds: activeLineIdsForSq,
        evidenceQuote: finalExpression,
        reason,
        confidence: r.confidence,
        requiresReview: false,
        decisionSource: "final_answer_authority"
      });
    }

    subquestionAudits.push({
      subquestionId: sq.id,
      stage1Blind: {
        presence: r.presence,
        effectiveTranscription: r.effectiveTranscription,
        ambiguousCandidates: r.ambiguousCandidates,
        visualClarity: r.visualClarity,
        confidence: r.confidence,
        structureSlots: r.structureSlots,
        inkSegments: segmentAudits
      },
      symbolicPrecheck: {
        effectiveMatchStatus: precheck.effectiveMatchStatus,
        effectiveReason: precheck.effectiveReason,
        matchingCandidates: precheck.matchingCandidates,
        nonMatchingCandidates: precheck.nonMatchingCandidates
      },
      conflictTriggers: [],
      resolutionStage: "stage1_exact_match_fast_exit"
    });
  }

  return {
    evidence: normalizeEvidenceReferences({
      lines,
      finalAnswers: finalAnswerEvidences,
      ambiguities: []
    }),
    finalAnswerJudgements,
    decisions,
    appliedDeductions: [],
    subquestionAudits,
    extraReviewReasons: []
  };
}

export function reconcileNextGenGrading(params: {
  rubric: Rubric;
  imageWidth: number;
  imageHeight: number;
  blindPerception: NextGenBlindPerception;
  prechecks: ReadonlyMap<string, SymbolicPrecheckSummary>;
  crops: ReadonlyMap<string, ComposedSubquestionVisual>;
  stage2Map: ReadonlyMap<string, NextGenSubquestionEvaluation>;
  conflictsBySubquestion: ReadonlyMap<string, NextGenConflictTrigger[]>;
  stage3Map: ReadonlyMap<string, NextGenConflictArbiterItem>;
  directFirstMode?: boolean;
  /** Controlled ablation option: bypass local deterministic symbolic equivalence override. */
  disableSymbolicOverride?: boolean;
}): ReconcileAllSubquestionsResult {
  const {
    rubric,
    imageWidth,
    imageHeight,
    blindPerception,
    prechecks,
    crops,
    stage2Map,
    conflictsBySubquestion,
    stage3Map,
    directFirstMode = false
  } = params;

  const regionMap = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));
  const lines: AnswerLine[] = [];
  const finalAnswerEvidences: AnswerEvidence["finalAnswers"] = [];
  const ambiguities: AnswerEvidence["ambiguities"] = [];
  const finalAnswerJudgements: FinalAnswerJudgement[] = [];
  const decisions: RubricDecision[] = [];
  const appliedDeductions: AppliedDeduction[] = [];
  const subquestionAudits: NextGenSubquestionAudit[] = [];
  const extraReviewReasons: string[] = [];

  for (const sq of rubric.subquestions) {
    const r = regionMap.get(sq.id);
    const precheck = prechecks.get(sq.id);
    const crop = crops.get(sq.id);
    const s2 = stage2Map.get(sq.id);
    const triggers = conflictsBySubquestion.get(sq.id) ?? [];
    const s3 = stage3Map.get(sq.id);

    const cropPixelRegion: [number, number, number, number] = crop
      ? [crop.cropAudit.pixelBox.left, crop.cropAudit.pixelBox.top, crop.cropAudit.pixelBox.width, crop.cropAudit.pixelBox.height]
      : [0, 0, imageWidth, imageHeight];

    // Convert Stage 1 student ink segments into AnswerLines with global unique IDs
    const segmentLineIdMap = new Map<string, string>();
    const activeLineIdsForSq: string[] = [];
    const crossedOutLineIdsForSq: string[] = [];
    const segmentAudits: NextGenInkSegmentAudit[] = [];

    const rawSegments = r?.inkSegments ?? [];
    const totalStudentSegs = rawSegments.filter((s) => s.layer !== "printed_artifact").length;
    const rowBands = crop?.inkRowBands ?? [];
    let studentSegIndex = 0;

    for (const seg of rawSegments) {
      const segBox = seg.box ?? [0, 0, 0, 0];
      const hasExplicitBox = Math.abs(segBox[2] - segBox[0]) >= 12 && Math.abs(segBox[3] - segBox[1]) >= 8;
      let pixelRegion: [number, number, number, number];
      let resolvedNormBox: [number, number, number, number] = segBox;
      if (hasExplicitBox) {
        pixelRegion = normalizedBoxToPixelRegion(segBox, imageWidth, imageHeight);
      } else if (seg.layer !== "printed_artifact" && rowBands.length > 0) {
        const bandIdx = Math.min(
          rowBands.length - 1,
          Math.floor((studentSegIndex * rowBands.length) / Math.max(1, totalStudentSegs))
        );
        pixelRegion = rowBands[bandIdx]!;
        resolvedNormBox = [
          Math.round((pixelRegion[0] / Math.max(1, imageWidth)) * 1000),
          Math.round((pixelRegion[1] / Math.max(1, imageHeight)) * 1000),
          Math.round(((pixelRegion[0] + pixelRegion[2]) / Math.max(1, imageWidth)) * 1000),
          Math.round(((pixelRegion[1] + pixelRegion[3]) / Math.max(1, imageHeight)) * 1000)
        ];
      } else {
        pixelRegion = cropPixelRegion;
        resolvedNormBox = crop?.cropAudit.sourceBox ?? segBox;
      }
      if (seg.layer !== "printed_artifact") {
        studentSegIndex += 1;
      }

      segmentAudits.push({
        segmentId: seg.segmentId,
        layer: seg.layer,
        text: seg.text,
        latex: seg.latex ?? "",
        normalizedBox: resolvedNormBox,
        pixelRegion,
        visualNote: seg.visualNote
      });
      if (seg.layer === "printed_artifact") continue;

      const globalLineId = `${sq.id}::${seg.segmentId}`;
      segmentLineIdMap.set(seg.segmentId, globalLineId);

      const lineStatus: AnswerLine["status"] = seg.layer === "active" ? "active" : "crossed_out";
      const displayText = (seg.text.trim() || (seg.latex ?? "").trim() || seg.visualNote.trim() || "(笔迹片段)");
      lines.push({
        id: globalLineId,
        text: displayText,
        ...((seg.latex ?? "").trim() ? { latex: (seg.latex ?? "").trim() } : {}),
        region: pixelRegion,
        status: lineStatus,
        confidence: Math.max(0.65, r?.confidence ?? 0.85),
        alternatives: seg.layer === "active" ? (r?.ambiguousCandidates ?? []) : []
      });

      if (lineStatus === "active") activeLineIdsForSq.push(globalLineId);
      else crossedOutLineIdsForSq.push(globalLineId);
    }

    // Determine final resolved status & expression for this subquestion
    let finalStatus: FinalAnswerStatus;
    let finalExpression: string;
    let finalConfidence: number;
    let finalReason: string;
    let finalPresence: AnswerPresence;
    let requiresHumanReview = false;
    let humanReviewReason = "";
    let decisionSource: FinalAnswerJudgement["decisionSource"] = "teacher_model";
    let resolutionStage: NextGenSubquestionAudit["resolutionStage"] = directFirstMode
      ? "stage1_direct_judge"
      : "stage2_consensus";

    const rawLargePtList: NextGenPointDecisionInput[] = rubric.questionType === "large"
      ? ((s3 && s3.pointDecisions.length > 0) ? s3.pointDecisions : (s2?.pointDecisions ?? []))
      : [];
    const hasSubstantiveLargeProcessDecision =
      rubric.questionType === "large"
      && rawLargePtList.some(
        (pt) => pt.status === "satisfied" || pt.status === "not_satisfied" || pt.status === "unreadable"
      );

    if (s3) {
      resolutionStage = "stage3_arbiter";
      decisionSource = "visual_local_review";
      finalStatus = s3.finalAnswerStatus;
      finalExpression = s3.resolvedExpression.trim();
      finalConfidence = s3.confidence;
      finalReason = s3.visualForensicSummary.trim() || s2?.reason || "深度冲突仲裁裁决";
      requiresHumanReview = s3.requiresHumanReview || finalStatus === "uncertain";
      humanReviewReason = s3.reviewReason.trim() || (requiresHumanReview ? `${sq.title}存在涂改或字形争议，经仲裁后建议人工复核` : "");
      finalPresence = finalStatus === "missing"
        ? (hasSubstantiveLargeProcessDecision
            ? "probable_answer"
            : ((rubric.questionType === "small" && !finalExpression) || (r?.presence === "no_effective_answer" && activeLineIdsForSq.length === 0)
                ? "no_effective_answer"
                : "probable_answer"))
        : finalStatus === "uncertain"
          ? "unreadable_answer"
          : "confirmed_answer";
    } else if (s2) {
      finalStatus = s2.finalAnswerStatus;
      finalExpression = s2.finalAnswerStatus === "missing"
        ? ""
        : (s2.cropObservedAnswer.trim() || (s2.agreesWithStage1Blind ? (r?.effectiveTranscription.trim() ?? "") : ""));
      finalConfidence = s2.confidence;
      finalReason = s2.reason.trim();
      const hasRisk = s2.riskFlags.some((f) => f !== "none");
      if (triggers.length > 0 && !s3) {
        // Arbiter was needed (e.g. conflict) but unavailable/omitted: mark conservative review
        requiresHumanReview = true;
        humanReviewReason = `${sq.title}存在盲读与判分冲突（${triggers.join(", ")}）且未完成独立仲裁，请人工核对。`;
      } else if (finalStatus === "uncertain" || hasRisk) {
        requiresHumanReview = true;
        humanReviewReason = `${sq.title}卷面笔迹存在风险（${s2.riskFlags.filter((f) => f !== "none").join("、") || "不确定"}），建议人工复核。`;
      }
      finalPresence = finalStatus === "missing"
        ? (hasSubstantiveLargeProcessDecision
            ? "probable_answer"
            : ((rubric.questionType === "small" && !finalExpression && s2.referencedActiveSegmentIds.length === 0)
                || (r?.presence === "no_effective_answer" && activeLineIdsForSq.length === 0 && !finalExpression)
                ? "no_effective_answer"
                : "probable_answer"))
        : finalStatus === "uncertain"
          ? "unreadable_answer"
          : "confirmed_answer";
    } else {
      finalStatus = "uncertain";
      finalExpression = r?.effectiveTranscription.trim() ?? "";
      finalConfidence = 0;
      finalReason = "Stage 2 未返回该小问的判分结果";
      requiresHumanReview = true;
      humanReviewReason = `${sq.title}缺少判分结果，需人工复核。`;
      finalPresence = r?.presence ?? "unreadable_answer";
    }

    // Local symbolic hard safety check for small questions when expression is clear and non-diagram:
    // If model judged `incorrect` solely due to unsimplified radical (e.g. 2\sqrt{8} vs 4\sqrt{2}) with no sigfig/unit violation,
    // verify via deterministic symbolic evaluator; NEVER override Stage 3 arbiter or trailing-zero / sigfig / unit violations.
    if (
      !params.disableSymbolicOverride
      && !s3
      && rubric.questionType === "small"
      && finalExpression
      && !requiresHumanReview
      && finalStatus === "incorrect"
      && precheck?.precisionRelation !== "trailing_zero_or_sigfig_mismatch"
      && s2?.constraintChecks.significantFigures !== "violated"
      && s2?.constraintChecks.unitAndDirection !== "violated"
    ) {
      const recheck = evaluateSingleExpressionAgainstRules(finalExpression, sq.finalAnswers);
      if (recheck.status === "equivalent" && recheck.precisionRelation !== "trailing_zero_or_sigfig_mismatch") {
        finalStatus = "correct";
        finalReason = `${finalReason}（本地符号恒等校验确认 ${finalExpression} 与参考答案精确等价）`;
      }
    }

    if (requiresHumanReview && humanReviewReason) {
      extraReviewReasons.push(humanReviewReason);
    }

    // Ensure non-missing determinate judgements always have a locatable active AnswerLine on the crop region
    let citedLineIds: string[] = [];
    const rawReferencedIds = s3 ? s3.confirmedActiveSegmentIds : (s2?.referencedActiveSegmentIds ?? []);
    for (const segId of rawReferencedIds) {
      const mapped = segmentLineIdMap.get(segId);
      if (mapped && activeLineIdsForSq.includes(mapped)) {
        citedLineIds.push(mapped);
      }
    }
    if (citedLineIds.length === 0 && activeLineIdsForSq.length > 0 && finalStatus !== "missing") {
      citedLineIds = [...activeLineIdsForSq];
    }
    if (citedLineIds.length === 0 && finalStatus !== "missing") {
      const fallbackLineId = `${sq.id}::crop-verified`;
      lines.push({
        id: fallbackLineId,
        text: finalExpression || "(局部切片手写作答)",
        ...(finalExpression ? { latex: finalExpression } : {}),
        region: cropPixelRegion,
        status: finalStatus === "uncertain" ? "uncertain" : "active",
        confidence: Math.max(0.7, finalConfidence),
        alternatives: r?.ambiguousCandidates ?? []
      });
      citedLineIds = [fallbackLineId];
      if (finalStatus !== "uncertain") {
        activeLineIdsForSq.push(fallbackLineId);
      }
    }

    if (finalStatus !== "missing" && citedLineIds[0]) {
      finalAnswerEvidences.push({
        subquestionId: sq.id,
        lineId: citedLineIds[0],
        expression: finalExpression || "(未定字形)",
        confidence: Math.max(0.65, finalConfidence)
      });
    }

    if (requiresHumanReview) {
      ambiguities.push({
        ...(citedLineIds[0] ? { lineId: citedLineIds[0] } : {}),
        reason: humanReviewReason || finalReason,
        scoreImpact: finalStatus === "correct" ? "none" : "possible"
      });
    }

    finalAnswerJudgements.push({
      subquestionId: sq.id,
      status: finalStatus,
      answerPresence: finalPresence,
      evidenceLineIds: finalStatus === "missing" ? [] : citedLineIds,
      studentAnswer: finalStatus === "missing" ? "" : finalExpression,
      referenceAnswer: formatReferenceAnswers(sq),
      reason: finalReason,
      confidence: finalStatus === "missing" ? Math.max(0.85, finalConfidence) : Math.max(0.65, finalConfidence),
      decisionSource
    });

    // Build score point decisions
    if (rubric.questionType === "small") {
      for (const pt of sq.scorePoints) {
        if (finalStatus === "correct") {
          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: "satisfied",
            evidenceLineIds: citedLineIds,
            evidenceQuote: finalExpression || "有效作答正确",
            reason: finalReason,
            confidence: Math.max(0.75, finalConfidence),
            requiresReview: false,
            decisionSource: "final_answer_authority"
          });
        } else if (finalStatus === "missing" && finalPresence === "no_effective_answer") {
          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: "not_present",
            evidenceLineIds: [],
            evidenceQuote: "",
            reason: finalReason || "未见有效手写作答",
            confidence: 0.95,
            requiresReview: false,
            decisionSource: "synthetic_missing"
          });
        } else if (finalStatus === "uncertain") {
          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: "unreadable",
            evidenceLineIds: citedLineIds,
            evidenceQuote: finalExpression || "(字迹存疑)",
            reason: humanReviewReason || finalReason,
            confidence: finalConfidence,
            requiresReview: true,
            reviewReason: humanReviewReason || finalReason,
            decisionSource: "visual_local_review"
          });
        } else {
          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: "not_satisfied",
            awardedScore: 0,
            evidenceLineIds: citedLineIds.length > 0 ? citedLineIds : crossedOutLineIdsForSq,
            evidenceQuote: finalExpression || "(作答不匹配或已划除)",
            reason: finalReason,
            confidence: Math.max(0.7, finalConfidence),
            requiresReview: requiresHumanReview,
            ...(requiresHumanReview ? { reviewReason: humanReviewReason || finalReason } : {}),
            decisionSource: requiresHumanReview ? "small_question_risk_guard" : "model"
          });
        }
      }
    } else {
      // Large question mode
      const confirmedBlank =
        finalStatus === "missing"
        && finalPresence === "no_effective_answer"
        && !hasSubstantiveLargeProcessDecision;
      if (confirmedBlank) {
        for (const pt of sq.scorePoints) {
          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: "not_present",
            evidenceLineIds: [],
            evidenceQuote: "",
            reason: "该小问区域无任何有效学生作答",
            confidence: 0.95,
            requiresReview: false,
            decisionSource: "synthetic_missing"
          });
        }
      } else {
        const rawPtList = rawLargePtList;
        const rawPtMap = new Map<string, NextGenPointDecisionInput>(rawPtList.map((p) => [p.pointId, p]));
        let absenceAnchorId: string | null = null;
        const ensureAbsenceAnchor = (): string => {
          if (absenceAnchorId) return absenceAnchorId;
          absenceAnchorId = `${sq.id}::absence-anchor`;
          lines.push({
            id: absenceAnchorId,
            text: `缺失审验锚点：${sq.title}作答区已核查`,
            region: cropPixelRegion,
            status: "uncertain",
            confidence: 0.92,
            alternatives: []
          });
          return absenceAnchorId;
        };

        for (const pt of sq.scorePoints) {
          const modelPt = rawPtMap.get(pt.id);
          if (!modelPt) {
            if (finalStatus === "correct") {
              decisions.push({
                subquestionId: sq.id,
                pointId: pt.id,
                status: "satisfied",
                evidenceLineIds: citedLineIds,
                evidenceQuote: finalExpression || "最终答案正确",
                reason: "最终答案确认正确，按满分权威覆盖",
                confidence: Math.max(0.8, finalConfidence),
                requiresReview: false,
                decisionSource: "final_answer_authority"
              });
            } else {
              decisions.push({
                subquestionId: sq.id,
                pointId: pt.id,
                status: "not_present",
                evidenceLineIds: [ensureAbsenceAnchor()],
                evidenceQuote: "",
                reason: "模型未返回该评分点判定，按未见对应步骤处理并提请复核",
                confidence: 0.5,
                requiresReview: true,
                reviewReason: `${sq.title}评分点 ${pt.id} 缺少模型判断`,
                decisionSource: "large_question_point_review"
              });
            }
            continue;
          }

          let mappedIds = modelPt.evidenceSegmentIds
            .map((id) => segmentLineIdMap.get(id))
            .filter((id): id is string => Boolean(id));

          if (modelPt.status === "not_present") {
            const validAbsenceIds = mappedIds.filter((id) => crossedOutLineIdsForSq.includes(id) || activeLineIdsForSq.includes(id));
            mappedIds = validAbsenceIds.length > 0 ? validAbsenceIds : [ensureAbsenceAnchor()];
          } else if (mappedIds.length === 0) {
            mappedIds = activeLineIdsForSq.length > 0 ? [activeLineIdsForSq[0]!] : citedLineIds;
          }

          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: modelPt.status,
            ...(modelPt.status === "not_satisfied" && modelPt.hasPartialScore
              ? { awardedScore: Math.max(0, Math.min(pt.score, modelPt.awardedScore)) }
              : {}),
            evidenceLineIds: mappedIds,
            evidenceQuote: modelPt.evidenceQuote.trim() || (modelPt.status === "not_present" ? "" : (finalExpression || "见对应卷面区域")),
            reason: modelPt.reason.trim(),
            confidence: modelPt.status === "unreadable" ? modelPt.confidence : Math.max(0.65, modelPt.confidence),
            requiresReview: modelPt.requiresReview || modelPt.status === "unreadable",
            ...(modelPt.reviewReason.trim() ? { reviewReason: modelPt.reviewReason.trim() } : {}),
            decisionSource: s3 ? "visual_local_review" : "large_question_point_review"
          });
        }

        const rawDeductions = s3 ? (s3.appliedDeductions ?? []) : (s2?.appliedDeductions ?? []);
        for (const ded of rawDeductions) {
          if (!sq.deductions.some((rule) => rule.id === ded.ruleId)) continue;
          const dedIds = ded.evidenceSegmentIds
            .map((id) => segmentLineIdMap.get(id))
            .filter((id): id is string => Boolean(id));
          appliedDeductions.push({
            subquestionId: sq.id,
            ruleId: ded.ruleId,
            evidenceLineIds: dedIds.length > 0 ? dedIds : citedLineIds,
            reason: ded.reason,
            confidence: Math.max(0.65, ded.confidence)
          });
        }
      }
    }

    subquestionAudits.push({
      subquestionId: sq.id,
      stage1Blind: {
        presence: r?.presence ?? "unreadable_answer",
        effectiveTranscription: r?.effectiveTranscription ?? "",
        ambiguousCandidates: r?.ambiguousCandidates ?? [],
        visualClarity: r?.visualClarity ?? "severely_degraded",
        confidence: r?.confidence ?? 0,
        structureSlots: r?.structureSlots ?? {
          kind: "plain",
          signOrDirection: "",
          primaryValueOrMantissa: "",
          radicandOrNumerator: "",
          exponentOrDenominator: "",
          unit: "",
          diagramObservation: ""
        },
        inkSegments: segmentAudits
      },
      ...(precheck ? {
        symbolicPrecheck: {
          effectiveMatchStatus: precheck.effectiveMatchStatus,
          effectiveReason: precheck.effectiveReason,
          matchingCandidates: precheck.matchingCandidates,
          nonMatchingCandidates: precheck.nonMatchingCandidates
        }
      } : {}),
      ...(s2 ? {
        stage2Judge: {
          cropObservedAnswer: s2.cropObservedAnswer,
          agreesWithStage1Blind: s2.agreesWithStage1Blind,
          stage1OverrideEvidence: s2.stage1OverrideEvidence,
          referencedActiveSegmentIds: s2.referencedActiveSegmentIds,
          finalAnswerStatus: s2.finalAnswerStatus,
          riskFlags: s2.riskFlags,
          confidence: s2.confidence,
          reason: s2.reason
        }
      } : {}),
      conflictTriggers: triggers,
      ...(s3 ? {
        stage3Arbiter: {
          resolvedExpression: s3.resolvedExpression,
          finalAnswerStatus: s3.finalAnswerStatus,
          confidence: s3.confidence,
          requiresHumanReview: s3.requiresHumanReview,
          visualForensicSummary: s3.visualForensicSummary
        }
      } : {}),
      resolutionStage
    });
  }

  return {
    evidence: normalizeEvidenceReferences({
      lines,
      finalAnswers: finalAnswerEvidences,
      ambiguities
    }),
    finalAnswerJudgements,
    decisions,
    appliedDeductions,
    subquestionAudits,
    extraReviewReasons
  };
}
