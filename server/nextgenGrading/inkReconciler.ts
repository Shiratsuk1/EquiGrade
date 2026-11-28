import { getSubjectPack, resolveRubricProfile } from "../../shared/types.js";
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
  SubquestionBandAssessment,
  SubjectId,
  SubquestionRubric
} from "../../shared/types.js";
import { normalizeEvidenceReferences } from "../gradingEngine.js";
import type {
  NextGenBandAssessment,
  NextGenBlindPerception,
  NextGenBlindRegion,
  NextGenConflictArbiterItem,
  NextGenDirectSubquestionEvaluation,
  NextGenSubquestionEvaluation
} from "./schemas.js";

export const NEXTGEN_DIRECT_CONFIDENCE_THRESHOLD = 0.85;
import type {
  AtomicAnswerVerifyOutput,
  ComposedSubquestionVisual,
  SubjectivePointAuditOutput,
  SymbolicPrecheckSummary
} from "./types.js";
import { normalizedBoxToPixelRegion } from "./visualComposer.js";

export type NextGenPointDecisionInput = z.infer<typeof import("./schemas.js").nextgenPointDecisionSchema>;
import type { z } from "zod";

function resolveChoicePatternForSubquestion(
  subquestion: SubquestionRubric,
  subject?: SubjectId
): { ruleRegex: RegExp; isValidObservedToken: (text: string) => boolean } {
  const explicitPattern =
    subquestion.choiceDomainPattern
    ?? (subject && subject !== "physics"
      ? getSubjectPack(subject).verifierPolicy.defaultChoiceDomainPattern
      : undefined);

  if (!explicitPattern) {
    return {
      ruleRegex: /^[A-F]{1,6}$/i,
      isValidObservedToken: (text) => /^[A-Fa-f\s,，、.;；]+$/.test(text)
    };
  }

  let ruleRegex: RegExp;
  try {
    ruleRegex = new RegExp(explicitPattern, "i");
  } catch {
    return {
      ruleRegex: /^[A-F]{1,6}$/i,
      isValidObservedToken: (text) => /^[A-Fa-f\s,，、.;；]+$/.test(text)
    };
  }

  const isBooleanPattern = /T\|F|TRUE\|FALSE|对\|错/i.test(explicitPattern);
  return {
    ruleRegex,
    isValidObservedToken: (text) => {
      const cleaned = text.normalize("NFKC").replace(/[\s,，、.;；()（）]/g, "");
      if (!cleaned) return true;
      if (isBooleanPattern) {
        return /^(?:T|F|TRUE|FALSE|对|错|正确|错误|✓|✔|√|✗|✘|×)$/i.test(cleaned);
      }
      return ruleRegex.test(cleaned) || /^[A-Ga-g\s,，、.;；]+$/.test(text);
    }
  };
}

export function computeQuoteOverlapRatio(quote: string, sourceText: string): number {
  const norm = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");
  const q = norm(quote);
  const src = norm(sourceText);
  if (!q) return 0;
  if (!src) return 0;
  if (src.includes(q)) return 1;
  if (q.length <= 2) {
    return src.includes(q) ? 1 : 0;
  }
  const bigrams = new Set<string>();
  for (let i = 0; i < q.length - 1; i += 1) {
    bigrams.add(q.slice(i, i + 2));
  }
  if (bigrams.size === 0) return 0;
  let hits = 0;
  for (const bg of bigrams) {
    if (src.includes(bg)) hits += 1;
  }
  return hits / bigrams.size;
}

export function detectKeypointHallucination(params: {
  pointDecisions: readonly NextGenPointDecisionInput[];
  studentTranscription: string;
}): boolean {
  const { pointDecisions, studentTranscription } = params;
  const satisfiedPoints = pointDecisions.filter((pt) => pt.status === "satisfied");
  if (satisfiedPoints.length === 0) return false;

  const trimmedSource = studentTranscription.trim();
  for (const pt of satisfiedPoints) {
    const quote = pt.evidenceQuote.trim();
    if (!quote) {
      return true;
    }
    if (trimmedSource.length >= 8 && quote.length >= 4) {
      const overlap = computeQuoteOverlapRatio(quote, trimmedSource);
      if (overlap < 0.22) {
        return true;
      }
    }
  }
  return false;
}

export function detectBandScoreInconsistency(params: {
  subquestion: SubquestionRubric;
  pointDecisions: readonly NextGenPointDecisionInput[];
  bandAssessment?: NextGenBandAssessment;
}): boolean {
  const { subquestion, pointDecisions, bandAssessment } = params;
  if (!subquestion.bandDefinitions || subquestion.bandDefinitions.length === 0) return false;
  const bandId = bandAssessment?.selectedBandId?.trim();
  if (!bandId) return false;
  const band = subquestion.bandDefinitions.find((b) => b.bandId === bandId);
  if (!band) return true;

  const pointById = new Map(subquestion.scorePoints.map((p) => [p.id, p]));
  let rawSum = 0;
  for (const dec of pointDecisions) {
    const pt = pointById.get(dec.pointId);
    if (!pt) continue;
    if (dec.status === "satisfied") {
      rawSum += Number.isFinite(dec.awardedScore) && dec.awardedScore > 0 && dec.awardedScore < pt.score
        ? Math.max(0, Math.min(pt.score, dec.awardedScore))
        : pt.score;
    } else if (dec.status === "not_satisfied" && dec.hasPartialScore) {
      rawSum += Math.max(0, Math.min(pt.score, dec.awardedScore));
    }
  }
  const roundedSum = Math.round(rawSum * 1000) / 1000;
  return roundedSum < band.minScore - 1e-6 || roundedSum > band.maxScore + 1e-6;
}

export function detectWordCountThresholdAudit(params: {
  subquestion: SubquestionRubric;
  subject?: SubjectId;
  bandAssessment?: NextGenBandAssessment;
  computedWordCount?: number;
}): boolean {
  const { subquestion, subject, bandAssessment, computedWordCount } = params;
  const wc = bandAssessment?.estimatedWordCount ?? computedWordCount;
  if (typeof wc !== "number" || !Number.isFinite(wc) || wc <= 0) return false;

  const thresholds: Array<{ target: number; margin: number }> = [];
  for (const rule of subquestion.globalDeductions ?? []) {
    if (rule.kind !== "word_count_shortfall") continue;
    const p = rule.params ?? {};
    const customMargin = typeof p.auditMarginWords === "number" && p.auditMarginWords > 0 ? p.auditMarginWords : undefined;
    if (typeof p.minWords === "number" && p.minWords > 0) {
      thresholds.push({ target: p.minWords, margin: customMargin ?? (p.minWords >= 300 ? 30 : 5) });
    }
    if (typeof p.floorCapWords === "number" && p.floorCapWords > 0) {
      thresholds.push({ target: p.floorCapWords, margin: customMargin ?? (p.floorCapWords >= 300 ? 25 : 5) });
    }
  }

  if (
    thresholds.length === 0
    && subquestion.globalDeductions === undefined
    && subject
    && subquestion.scoringAggregation === "band_matrix"
  ) {
    const packRules = Object.values(getSubjectPack(subject).defaultWordCountRules ?? {});
    for (const r of packRules) {
      if (!r) continue;
      const margin = r.auditMarginWords ?? (r.minWords >= 300 ? 30 : 5);
      thresholds.push({ target: r.minWords, margin });
    }
  }

  return thresholds.some(({ target, margin }) => Math.abs(wc - target) <= margin);
}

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
  rubric?: Rubric;
  verifierAudit?: SubjectivePointAuditOutput;
  atomicVerification?: AtomicAnswerVerifyOutput;
}): NextGenConflictTrigger[] {
  const { subquestion, questionType, stage1Region, precheck, stage2Eval, cropAudit, rubric, verifierAudit, atomicVerification } = params;
  const triggers = new Set<NextGenConflictTrigger>();
  const rubricProfile = rubric ? resolveRubricProfile(rubric) : undefined;
  const gradingParadigm = rubricProfile?.gradingParadigm;
  const subject = rubricProfile?.subject;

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

  // 2. Pure-Visual Prior-Anchor Flip Guard (no local symbolic/precision judgement):
  //    Teachers adjudicate physics equivalence & significant figures autonomously.
  //    Escalate ONLY on genuine visual reading conflict where Stage 1 read non-empty
  //    handwriting and Stage 2 overrode Stage 1's visual transcription to award `correct`.
  const hasNonEmptyBlindReading = stage1Region.effectiveTranscription.trim() !== "";
  const normExpr = (s: string) => s
    .normalize("NFKC")
    .replace(/\\(?:quad|;|,|:|!)/g, "")
    .replace(/[\s$\\{},，;；、]/g, "")
    .toLowerCase();
  const isProseDiagram =
    gradingParadigm === "visual_diagram"
    || stage1Region.structureSlots?.kind === "diagram"
    || isDiagramSubquestionByRubric(subquestion, rubric);
  const stage2Observed = stage2Eval.cropObservedAnswer.trim();
  const stage1Observed = stage1Region.effectiveTranscription.trim();
  const visualTokensMatch =
    Boolean(stage2Observed) && Boolean(stage1Observed) && normExpr(stage2Observed) === normExpr(stage1Observed);
  const stage2OverrodeStage1 =
    !stage2Eval.agreesWithStage1Blind
    || (questionType === "small" && !isProseDiagram && !visualTokensMatch);
  if (
    hasNonEmptyBlindReading
    && stage2Eval.finalAnswerStatus === "correct"
    && stage2OverrodeStage1
  ) {
    triggers.add("prior_anchor_flip");
  }

  // 3. Visual Candidate Ambiguity & Heavy-Alteration Guard (purely visual, no local rubric matching):
  const nonEmptyAmbiguousCandidates = stage1Region.ambiguousCandidates.filter((c) => c.trim() !== "");
  if (nonEmptyAmbiguousCandidates.length > 0) {
    triggers.add("score_sensitive_ambiguity");
  }
  if (stage1Region.visualClarity === "heavy_alteration" || stage1Region.visualClarity === "severely_degraded") {
    const bothAgreeFinalMissing =
      questionType === "large"
      && stage1Region.effectiveTranscription.trim() === ""
      && stage2Eval.finalAnswerStatus === "missing"
      && stage2Eval.agreesWithStage1Blind;
    if (!bothAgreeFinalMissing) {
      if (discardedSegments.length > 0) {
        if (!stage2Eval.agreesWithStage1Blind || stage1Region.confidence < 0.75) {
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
  //     Disabled for visual_diagram / point_matching / rubric_band_essay so diagram lines are never flagged as choice slashes.
  const isNonChoiceParadigm =
    isProseDiagram
    || gradingParadigm === "point_matching"
    || gradingParadigm === "rubric_band_essay";
  if (!isNonChoiceParadigm) {
    const { ruleRegex, isValidObservedToken } = resolveChoicePatternForSubquestion(subquestion, subject);
    const isChoiceDomain =
      subquestion.finalAnswers.length > 0
      && subquestion.finalAnswers.every((rule) => ruleRegex.test(rule.expression.trim()));
    if (isChoiceDomain) {
      const blindText = stage1Region.effectiveTranscription.trim();
      const judgeText = stage2Eval.cropObservedAnswer.trim();
      if (
        (blindText !== "" && !isValidObservedToken(blindText))
        || (judgeText !== "" && !isValidObservedToken(judgeText))
      ) {
        triggers.add("stroke_alteration_audit");
      }
    }
    if (cropAudit?.suspectedStrikeThrough === true && stage2Eval.finalAnswerStatus !== "missing") {
      triggers.add("stroke_alteration_audit");
    }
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

  // 6. Cross-Subject Multi-Paradigm Triggers (inactive on legacy physics rubrics):
  if (gradingParadigm === "point_matching") {
    const combinedStage1Text = [
      stage1Region.effectiveTranscription,
      ...activeSegments.map((s) => s.text)
    ].filter(Boolean).join("\n");
    if (detectKeypointHallucination({
      pointDecisions: stage2Eval.pointDecisions,
      studentTranscription: combinedStage1Text
    })) {
      triggers.add("keypoint_hallucination_audit");
    }
  }

  if (gradingParadigm === "rubric_band_essay" || subquestion.scoringAggregation === "band_matrix") {
    if (detectBandScoreInconsistency({
      subquestion,
      pointDecisions: stage2Eval.pointDecisions,
      bandAssessment: stage2Eval.bandAssessment
    })) {
      triggers.add("band_score_inconsistency");
    }
    if (detectWordCountThresholdAudit({
      subquestion,
      subject,
      bandAssessment: stage2Eval.bandAssessment,
      computedWordCount: verifierAudit?.computedWordCount
    })) {
      triggers.add("word_count_threshold_audit");
    }
  }

  for (const extra of atomicVerification?.extraConflictTriggers ?? []) {
    triggers.add(extra);
  }
  for (const extra of verifierAudit?.extraConflictTriggers ?? []) {
    triggers.add(extra);
  }

  void precheck;
  return [...triggers];
}

export function detectDirectModeEscalations(params: {
  subquestion: SubquestionRubric;
  questionType: Rubric["questionType"];
  directEval: NextGenDirectSubquestionEvaluation | undefined;
  precheck: SymbolicPrecheckSummary;
  cropAudit?: NextGenCropAudit;
  rubric?: Rubric;
  verifierAudit?: SubjectivePointAuditOutput;
  atomicVerification?: AtomicAnswerVerifyOutput;
}): NextGenConflictTrigger[] {
  const { subquestion, questionType, directEval, precheck, cropAudit, rubric, verifierAudit, atomicVerification } = params;
  const triggers = new Set<NextGenConflictTrigger>();
  const rubricProfile = rubric ? resolveRubricProfile(rubric) : undefined;
  const gradingParadigm = rubricProfile?.gradingParadigm;
  const subject = rubricProfile?.subject;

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

  // Teacher model adjudicates equivalence & significant figures autonomously;
  // local symbolic precheck no longer overrides or blocks teacher verdicts in Direct-First mode.
  void precheck;
  const observedText = directEval.observedAnswer.trim();

  const isNonChoiceParadigm =
    gradingParadigm === "visual_diagram"
    || gradingParadigm === "point_matching"
    || gradingParadigm === "rubric_band_essay"
    || isDiagramSubquestionByRubric(subquestion, rubric);
  if (!isNonChoiceParadigm) {
    const { ruleRegex, isValidObservedToken } = resolveChoicePatternForSubquestion(subquestion, subject);
    const isChoiceDomain =
      subquestion.finalAnswers.length > 0
      && subquestion.finalAnswers.every((rule) => ruleRegex.test(rule.expression.trim()));
    if (isChoiceDomain && observedText !== "") {
      if (!isValidObservedToken(observedText)) {
        triggers.add("stroke_alteration_audit");
      }
    }
  }

  // Cross-Subject Multi-Paradigm Triggers (inactive on legacy physics rubrics)
  if (gradingParadigm === "point_matching") {
    const combinedDirectText = [
      directEval.observedAnswer,
      ...activeDirectSegs.map((s) => s.text)
    ].filter(Boolean).join("\n");
    if (detectKeypointHallucination({
      pointDecisions: directEval.pointDecisions,
      studentTranscription: combinedDirectText
    })) {
      triggers.add("keypoint_hallucination_audit");
    }
  }

  if (gradingParadigm === "rubric_band_essay" || subquestion.scoringAggregation === "band_matrix") {
    if (detectBandScoreInconsistency({
      subquestion,
      pointDecisions: directEval.pointDecisions,
      bandAssessment: directEval.bandAssessment
    })) {
      triggers.add("band_score_inconsistency");
    }
    if (detectWordCountThresholdAudit({
      subquestion,
      subject,
      bandAssessment: directEval.bandAssessment,
      computedWordCount: verifierAudit?.computedWordCount
    })) {
      triggers.add("word_count_threshold_audit");
    }
  }

  for (const extra of atomicVerification?.extraConflictTriggers ?? []) {
    triggers.add(extra);
  }
  for (const extra of verifierAudit?.extraConflictTriggers ?? []) {
    triggers.add(extra);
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
  bandAssessments?: SubquestionBandAssessment[];
  subquestionScoreCaps?: Map<string, { maxScore: number; reason: string }>;
  pointScoreCaps?: Map<string, number>;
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

function isDiagramSubquestionByRubric(sq: SubquestionRubric, rubric?: Rubric): boolean {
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

/**
 * Local symbolic exact-match fast-exit is disabled so every non-blank answer is
 * adjudicated autonomously by the teacher model rather than local hardcoded rules.
 */
export function isSubquestionConfirmedExactByStage1(
  subquestion: SubquestionRubric,
  region: NextGenBlindRegion | undefined,
  precheck: SymbolicPrecheckSummary | undefined,
  crop?: ComposedSubquestionVisual
): boolean {
  void subquestion;
  void region;
  void precheck;
  void crop;
  return false;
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
  /** Optional subject verifier subjective audit outputs by subquestionId. */
  verifierAudits?: ReadonlyMap<string, SubjectivePointAuditOutput>;
  /** Optional subject verifier atomic check outputs by subquestionId. */
  atomicVerifications?: ReadonlyMap<string, AtomicAnswerVerifyOutput>;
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
    directFirstMode = false,
    verifierAudits,
    atomicVerifications
  } = params;

  const rubricProfile = resolveRubricProfile(rubric);
  const regionMap = new Map(blindPerception.regions.map((r) => [r.subquestionId, r]));
  const lines: AnswerLine[] = [];
  const finalAnswerEvidences: AnswerEvidence["finalAnswers"] = [];
  const ambiguities: AnswerEvidence["ambiguities"] = [];
  const finalAnswerJudgements: FinalAnswerJudgement[] = [];
  const decisions: RubricDecision[] = [];
  const appliedDeductions: AppliedDeduction[] = [];
  const subquestionAudits: NextGenSubquestionAudit[] = [];
  const extraReviewReasons: string[] = [];
  const bandAssessments: SubquestionBandAssessment[] = [];
  const subquestionScoreCaps = new Map<string, { maxScore: number; reason: string }>();
  const pointScoreCaps = new Map<string, number>();

  for (const sq of rubric.subquestions) {
    const r = regionMap.get(sq.id);
    const precheck = prechecks.get(sq.id);
    const crop = crops.get(sq.id);
    const s2 = stage2Map.get(sq.id);
    const triggers = conflictsBySubquestion.get(sq.id) ?? [];
    const s3 = stage3Map.get(sq.id);
    const verifierAudit = verifierAudits?.get(sq.id);
    const atomicVerification = atomicVerifications?.get(sq.id);
    void atomicVerification;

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

    const rawBandAssessment = s3?.bandAssessment ?? s2?.bandAssessment;
    const resolvedBandAssessment: SubquestionBandAssessment | undefined = rawBandAssessment
      ? {
          subquestionId: sq.id,
          ...(rawBandAssessment.selectedBandId.trim() ? { selectedBandId: rawBandAssessment.selectedBandId.trim() } : {}),
          ...(rawBandAssessment.estimatedWordCount !== undefined
            ? { estimatedWordCount: rawBandAssessment.estimatedWordCount }
            : verifierAudit?.computedWordCount !== undefined
              ? { estimatedWordCount: verifierAudit.computedWordCount }
              : {}),
          ...(rawBandAssessment.missingTitle !== undefined ? { missingTitle: rawBandAssessment.missingTitle } : {}),
          ...(rawBandAssessment.typoCount !== undefined ? { typoCount: rawBandAssessment.typoCount } : {}),
          ...(rawBandAssessment.offTopic !== undefined ? { offTopic: rawBandAssessment.offTopic } : {}),
          ...(rawBandAssessment.offTopicSeverity ? { offTopicSeverity: rawBandAssessment.offTopicSeverity } : {}),
          ...(rawBandAssessment.thesisSummary.trim() ? { thesisSummary: rawBandAssessment.thesisSummary.trim() } : {}),
          ...(rawBandAssessment.structureOutline.trim() ? { structureOutline: rawBandAssessment.structureOutline.trim() } : {}),
          ...(rawBandAssessment.highlightQuotes.length > 0 ? { highlightQuotes: rawBandAssessment.highlightQuotes } : {})
        }
      : undefined;
    if (resolvedBandAssessment) {
      bandAssessments.push(resolvedBandAssessment);
    }

    const usesPointByPointEvaluation =
      rubric.questionType === "large"
      || rubricProfile.gradingParadigm === "point_matching"
      || rubricProfile.gradingParadigm === "rubric_band_essay"
      || (rubricProfile.gradingParadigm === "visual_diagram" && sq.scorePoints.length > 1)
      || (rubricProfile.isExplicitMultiSubject && sq.finalAnswerPolicy === "process_required" && sq.scorePoints.length > 1);

    const allowsFullCreditPointShortcut =
      !rubricProfile.isExplicitMultiSubject
      || (
        sq.finalAnswerPolicy === "full_credit"
        && rubricProfile.gradingParadigm !== "point_matching"
        && rubricProfile.gradingParadigm !== "rubric_band_essay"
        && rubricProfile.gradingParadigm !== "visual_diagram"
        && sq.scoringAggregation !== "any_k_cap"
        && sq.scoringAggregation !== "band_matrix"
      );

    const rawLargePtList: NextGenPointDecisionInput[] = usesPointByPointEvaluation
      ? ((s3 && s3.pointDecisions.length > 0) ? s3.pointDecisions : (s2?.pointDecisions ?? []))
      : [];
    const hasSubstantiveLargeProcessDecision =
      usesPointByPointEvaluation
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

    // Teacher model verdicts are authoritative; local symbolic override is disabled.
    void precheck;

    // Apply deterministic multi-subject verifier audit findings (review flags, score caps, point caps)
    if (verifierAudit) {
      for (const reason of verifierAudit.extraReviewReasons ?? []) {
        if (reason.trim()) extraReviewReasons.push(reason.trim());
      }
      for (const finding of verifierAudit.findings) {
        if (finding.requiresHumanReview || finding.severity === "review_required") {
          requiresHumanReview = true;
          if (!humanReviewReason) {
            humanReviewReason = finding.reason;
          }
          extraReviewReasons.push(finding.reason);
        }
        if (typeof finding.capMaxScore === "number" && Number.isFinite(finding.capMaxScore) && finding.capMaxScore >= 0) {
          const prevCap = subquestionScoreCaps.get(sq.id);
          if (!prevCap || finding.capMaxScore < prevCap.maxScore) {
            subquestionScoreCaps.set(sq.id, { maxScore: finding.capMaxScore, reason: finding.reason });
          }
        }
        if (finding.pointScoreCap) {
          const ptKey = `${sq.id}:${finding.pointScoreCap.pointId}`;
          const prevPtCap = pointScoreCaps.get(ptKey);
          if (prevPtCap === undefined || finding.pointScoreCap.maxScore < prevPtCap) {
            pointScoreCaps.set(ptKey, Math.max(0, finding.pointScoreCap.maxScore));
          }
        }
      }
    }

    const stage3ResolvedWordCountCleanly = Boolean(
      s3 && !s3.requiresHumanReview && s3.confidence >= 0.95
    );
    if (triggers.includes("word_count_threshold_audit") && !stage3ResolvedWordCountCleanly) {
      requiresHumanReview = true;
      extraReviewReasons.push(`${sq.title}字数处于扣分临界边界（word_count_threshold_audit），建议人工核对字数。`);
    }
    const bandStillInconsistentAfterStage3 = s3
      ? detectBandScoreInconsistency({
          subquestion: sq,
          pointDecisions: s3.pointDecisions,
          bandAssessment: s3.bandAssessment ?? s2?.bandAssessment
        })
      : true;
    if (triggers.includes("band_score_inconsistency") && (!s3 || s3.requiresHumanReview || bandStillInconsistentAfterStage3)) {
      requiresHumanReview = true;
      extraReviewReasons.push(`${sq.title}分档区间与维度得分不一致（band_score_inconsistency），需人工复核。`);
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
    if (!usesPointByPointEvaluation) {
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
            if (finalStatus === "correct" && allowsFullCreditPointShortcut) {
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

          const forwardSatisfiedPartialScore =
            rubricProfile.isExplicitMultiSubject
            && modelPt.status === "satisfied"
            && Number.isFinite(modelPt.awardedScore)
            && modelPt.awardedScore > 0
            && modelPt.awardedScore < pt.score;
          const forwardNotSatisfiedPartialScore =
            modelPt.status === "not_satisfied" && modelPt.hasPartialScore;

          decisions.push({
            subquestionId: sq.id,
            pointId: pt.id,
            status: modelPt.status,
            ...(forwardSatisfiedPartialScore || forwardNotSatisfiedPartialScore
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
      ...(verifierAudit && verifierAudit.findings.length > 0 ? {
        verifierAudit: {
          subject: rubricProfile.subject,
          findings: verifierAudit.findings.map((f) => ({
            kind: f.kind,
            severity: f.severity,
            ...(f.pointId ? { pointId: f.pointId } : {}),
            reason: f.reason
          })),
          ...(verifierAudit.computedWordCount !== undefined ? { computedWordCount: verifierAudit.computedWordCount } : {})
        }
      } : {}),
      ...(resolvedBandAssessment ? { bandAssessment: resolvedBandAssessment } : {}),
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
    extraReviewReasons: [...new Set(extraReviewReasons)],
    ...(bandAssessments.length > 0 ? { bandAssessments } : {}),
    ...(subquestionScoreCaps.size > 0 ? { subquestionScoreCaps } : {}),
    ...(pointScoreCaps.size > 0 ? { pointScoreCaps } : {})
  };
}
