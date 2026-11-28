import { combineFinalAnswerExpression } from "../../shared/finalAnswer.js";
import { isRecordPendingHumanReview } from "../../shared/gradingPlatform.js";
import {
  hasConfirmedManualScoreOverride,
  resolveEffectiveTotalScore,
  selectEffectiveRecords
} from "../../shared/recordVersionChain.js";
import type {
  QuestionType,
  SubjectId,
  SubquestionResult,
  SubquestionRubric
} from "../../shared/types.js";
import {
  resolveTemplateGradingText,
  type AnalyticsTemplateRecordSnapshot,
  type AnalyticsTemplateSnapshot
} from "../../server/historyStore.js";
import {
  classifyFullScoreSolutionApproach
} from "../../server/learningAnalytics.js";
import { normalizeStepTitleDisplay } from "../../server/learningAnalyticsProse.js";
import type {
  EvidenceSufficiency,
  NormalizedCohortDataset,
  NormalizedRubricStepMeta,
  NormalizedStepEvidence,
  NormalizedStudentScript,
  NormalizedSubquestionRecord,
  NormalizedTranscriptLine
} from "./types.js";

/**
 * Stage 1: Lossless Evidence Normalization
 *
 * Extracts every authentic grading artifact from real `.data/` records without
 * discarding process transcripts, rubric decisions, visual clarity/noise signals,
 * struck-out alterations, or per-step score vectors.
 */

const SYNTHETIC_AUDIT_LINE_RE = /^\s*缺失审验锚点[：:]|^\s*区块\s+block-\d+\s+作答\s*$|^\s*\[?题目示意图\]?\s*$/u;

interface StrategySpec {
  key: string;
  label: string;
  pattern: RegExp;
}

const GENERAL_STRATEGY_PATTERNS: readonly StrategySpec[] = [
  {
    key: "momentum_theorem",
    label: "动量定理/冲量路径",
    pattern: /动量定理|冲量|(?<![A-Za-z])I\s*=\s*(?:\\Delta|Δ)\s*p|F\s*(?:\\Delta|Δ)?\s*t\s*=\s*m/i
  },
  {
    key: "work_energy_theorem",
    label: "动能定理/功能关系路径",
    pattern: /动能定理|功能关系|机械能守恒|能量守恒|摩擦生热|(?:\\Delta|Δ)\s*E_\{?k\}?|\\frac\{1\}\{2\}m/i
  },
  {
    key: "newton_kinematics",
    label: "牛顿第二定律 + 运动学分段路径",
    pattern: /F_?合|ma\s*=|=\s*ma|牛顿第二|v_?t\s*=|v\^2\s*-\s*v_?0\^2|x\s*=\s*v_?0t/i
  },
  {
    key: "graph_slope_area",
    label: "函数图像斜率/截距/面积路径",
    pattern: /v\s*[-—–]\s*t|图像|斜率|截距|面积.*位移|梯形面积|三角形面积/i
  },
  {
    key: "circular_geometry",
    label: "向心力 + 圆周几何约束路径",
    pattern: /向心力|qvB|Bqv|m\\frac\{v\^2\}\{R\}|m\s*v\^2\s*\/\s*R|圆心角|几何关系|弦长|正弦定理|余弦定理/i
  },
  {
    key: "relative_reference_frame",
    label: "相对运动/参考系切换路径",
    pattern: /相对运动|相对速度|相对加速度|质心系|以.*为参考系/i
  },
  {
    key: "circuit_ohm_law",
    label: "闭合电路欧姆定律/电学等效路径",
    pattern: /欧姆定律|电动势|内阻|分压|限流|伏安法|E\s*=\s*I\s*\(/i
  }
];

function isPureBlank(sq: SubquestionResult): boolean {
  if (sq.finalAnswerStatus !== "missing") return false;
  if (sq.answerPresence === "no_effective_answer") return true;
  if (sq.answerPresence === "confirmed_answer" || sq.answerPresence === "probable_answer") {
    const allBlankReason = Boolean(sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason));
    const anyProcessAwarded = (sq.decisions || []).some((d) => d.awardedScore > 0 || d.status === "satisfied");
    return allBlankReason && !anyProcessAwarded;
  }
  const decisions = sq.decisions || [];
  if (decisions.length > 0 && decisions.every((d) => d.decisionSource === "synthetic_missing")) {
    return true;
  }
  return Boolean(sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason));
}

function redactStudentPII(raw: string, studentId?: string, fileName?: string): string {
  if (!raw) return "";
  let out = raw;
  const terms = new Set<string>();
  const add = (val?: string) => {
    const t = val?.trim();
    if (!t || /^\d+(?:\.\d+)?$/.test(t) || t.length < 2) return;
    if (/^[\u4e00-\u9fff]{2,4}$/.test(t) || t.length >= 6) {
      terms.add(t);
    }
  };
  add(studentId);
  add(fileName);
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    if (term.length >= 2) {
      out = out.replaceAll(term, "[已匿名]");
    }
  }
  return out;
}

function extractSubquestionTranscriptLines(
  rec: AnalyticsTemplateRecordSnapshot,
  sqRubric: SubquestionRubric,
  sqRes: SubquestionResult
): NormalizedTranscriptLine[] {
  const lines: NormalizedTranscriptLine[] = [];
  const seen = new Set<string>();
  const pushLine = (item: NormalizedTranscriptLine) => {
    const cleanText = redactStudentPII(item.text.replace(/\s+/g, " ").trim(), rec.result.studentId, rec.result.fileName);
    if (!cleanText || SYNTHETIC_AUDIT_LINE_RE.test(cleanText)) return;
    const dedupeKey = `${item.layer}::${cleanText}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    lines.push({ ...item, text: cleanText });
  };

  // 1. NextGen stage1Blind ink segments (richest lossless source, includes struck_out/overwritten layers)
  const ngSub = rec.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sqRubric.id);
  if (ngSub?.stage1Blind.inkSegments?.length) {
    for (const seg of ngSub.stage1Blind.inkSegments) {
      const txt = seg.latex?.trim() || seg.text?.trim() || "";
      if (!txt) continue;
      const layer =
        seg.layer === "struck_out"
          ? "struck_out"
          : seg.layer === "overwritten"
            ? "overwritten"
            : "active";
      pushLine({
        lineId: `ng-${sqRubric.id}-${seg.segmentId}`,
        originalId: seg.segmentId,
        subquestionId: sqRubric.id,
        text: txt,
        layer,
        confidence: ngSub.stage1Blind.confidence
      });
    }
  }

  // 2. OCR Transcription lines linked to this subquestion via evidenceLineIds or explicit prefix
  const referencedIds = new Set<string>([
    ...(sqRes.finalAnswerEvidenceLineIds ?? []),
    ...(sqRes.decisions ?? []).flatMap((d) => d.evidenceLineIds ?? [])
  ]);
  const referencedBlocks = new Set<string>();
  for (const refId of referencedIds) {
    const m = refId.match(/block-\d+/i);
    if (m) referencedBlocks.add(m[0].toLowerCase());
  }

  const ocrLines = rec.result.ocrTranscription?.lines ?? [];
  const escapedId = sqRubric.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const subqPrefixRe = new RegExp(`(?:^|\\s)(?:\\d+\\s*[.、)]\\s*)?(?:\\(|（)\\s*${escapedId}\\s*(?:\\)|）)`);

  for (const ol of ocrLines) {
    if (ol.blockLabel === "image") continue;
    const rawText = (ol.text?.trim() || ol.latex?.trim() || "");
    if (!rawText) continue;
    const matchesRef = referencedIds.has(ol.id)
      || (ol.blockId && referencedBlocks.has(ol.blockId.toLowerCase()))
      || subqPrefixRe.test(rawText);
    if (!matchesRef && ocrLines.length > 1) continue;
    pushLine({
      lineId: `ocr-${ol.id}`,
      originalId: ol.id,
      subquestionId: sqRubric.id,
      text: rawText,
      layer: ol.status === "crossed_out" ? "struck_out" : ol.status === "uncertain" ? "uncertain" : "active",
      confidence: ol.confidence
    });
  }

  // 3. Evidence.lines linked to this subquestion
  for (const el of rec.result.evidence?.lines ?? []) {
    const rawText = (el.latex?.trim() || el.text?.trim() || "");
    if (!rawText) continue;
    const matchesRef = referencedIds.has(el.id)
      || el.id.startsWith(`${sqRubric.id}::`)
      || el.id.startsWith(`triage-${sqRubric.id}-`)
      || el.id.includes(`-${sqRubric.id}-`);
    if (!matchesRef) continue;
    pushLine({
      lineId: `ev-${el.id}`,
      originalId: el.id,
      subquestionId: sqRubric.id,
      text: rawText,
      layer: el.status === "crossed_out" ? "struck_out" : el.status === "uncertain" ? "uncertain" : "active",
      confidence: el.confidence
    });
  }

  // 4. Decision evidenceQuotes (often verbatim excerpts of student's step formulas)
  for (const dec of sqRes.decisions ?? []) {
    if (dec.evidenceQuote?.trim()) {
      pushLine({
        lineId: `dec-${sqRubric.id}-${dec.pointId}`,
        originalId: dec.pointId,
        subquestionId: sqRubric.id,
        text: dec.evidenceQuote.trim(),
        layer: dec.status === "unreadable" ? "uncertain" : "active",
        confidence: dec.confidence
      });
    }
  }

  // 5. Small question recognition audit / final answer fallback
  const sqAudit = rec.result.smallQuestionAudit?.recognitions.find((r) => r.subquestionId === sqRubric.id);
  const studentAns = (sqRes.studentFinalAnswer ?? "").trim();
  if (studentAns && studentAns !== "未写出最终答案") {
    pushLine({
      lineId: `final-${sqRubric.id}`,
      originalId: `final-${sqRubric.id}`,
      subquestionId: sqRubric.id,
      text: studentAns,
      layer: sqRes.finalAnswerStatus === "uncertain" ? "uncertain" : "active",
      confidence: sqRes.finalAnswerConfidence ?? sqAudit?.finalConfidence
    });
  }

  return lines;
}

function detectStrategyForAnyScript(params: {
  rec: AnalyticsTemplateRecordSnapshot;
  sqRubric: SubquestionRubric;
  sqRes: SubquestionResult;
  questionType: QuestionType;
  transcriptLines: readonly NormalizedTranscriptLine[];
  isPureBlankSubq: boolean;
}): { key: string; label: string } {
  const { rec, sqRubric, sqRes, questionType, transcriptLines, isPureBlankSubq } = params;
  if (isPureBlankSubq) {
    return { key: "blank_unattempted", label: "未动笔空白" };
  }
  const isFullCorrect =
    sqRes.finalAnswerStatus === "correct"
    && sqRubric.maxScore > 0
    && Math.abs(sqRes.score - sqRubric.maxScore) < 1e-6;
  if (isFullCorrect) {
    const classified = classifyFullScoreSolutionApproach({ rec, sqRes, sqRubric, questionType });
    return { key: classified.approachKey, label: classified.label };
  }

  // For partial/wrong scripts, inspect active transcript + decision quotes & reasons
  const corpus = [
    ...transcriptLines.filter((l) => l.layer === "active").map((l) => l.text),
    ...(sqRes.decisions ?? []).map((d) => `${d.evidenceQuote ?? ""} ${d.reason ?? ""}`),
    sqRes.finalAnswerReason ?? "",
    sqRes.studentFinalAnswer ?? ""
  ].join(" ");

  for (const spec of GENERAL_STRATEGY_PATTERNS) {
    if (spec.pattern.test(corpus)) {
      return { key: spec.key, label: spec.label };
    }
  }
  if (questionType === "small") {
    return { key: "direct_short_response", label: "小题直接作答" };
  }
  return { key: "unclassified_or_fragmented", label: "零散列式/未成型路径" };
}

function assessEvidenceSufficiency(params: {
  isPureBlankSubq: boolean;
  sqRes: SubquestionResult;
  visualClarity: string;
  ambiguousCandidateCount: number;
  riskFlags: readonly string[];
  conflictTriggers: readonly string[];
  transcriptLines: readonly NormalizedTranscriptLine[];
  steps: readonly NormalizedStepEvidence[];
  questionType: QuestionType;
}): EvidenceSufficiency {
  const { isPureBlankSubq, sqRes, visualClarity, ambiguousCandidateCount, riskFlags, transcriptLines, steps, questionType } = params;
  if (isPureBlankSubq) return "blank";

  const severeNoiseFlags = new Set(["illegible_handwriting", "crop_truncated", "ambiguous_glyph", "alteration_conflict"]);
  const hasSevereRiskFlag = riskFlags.some((f) => severeNoiseFlags.has(f));
  const hasUnreadableStep = steps.some((s) => s.status === "unreadable" || s.status === "insufficient_evidence");
  const isUncertainFinal = sqRes.finalAnswerStatus === "uncertain" || sqRes.answerPresence === "unreadable_answer" || sqRes.answerPresence === "image_unreliable";
  const lowConf = (sqRes.finalAnswerConfidence ?? 1) < 0.65;

  if (
    isUncertainFinal
    || visualClarity === "severely_degraded"
    || visualClarity === "heavy_alteration"
    || ambiguousCandidateCount >= 2
    || hasUnreadableStep
    || (hasSevereRiskFlag && lowConf)
  ) {
    return "noisy_or_uncertain";
  }

  const activeNonFinalLines = transcriptLines.filter(
    (l) => l.layer === "active" && !l.lineId.startsWith("final-") && l.text.length >= 4
  );
  const stepsWithQuotesOrReasons = steps.filter(
    (s) => s.pointType !== "result" && (s.evidenceQuote.trim().length > 0 || s.status === "satisfied" || s.status === "not_satisfied")
  );

  if (activeNonFinalLines.length >= 1 || stepsWithQuotesOrReasons.length >= 1) {
    return "rich_process";
  }

  if (questionType === "small" && sqRes.studentFinalAnswer?.trim()) {
    // Small question with clear final answer still carries useful diagnostic signal (e.g. choice/sigfig/polarity/value)
    return "final_answer_only";
  }

  return "final_answer_only";
}

export function normalizeCohortDataset(
  template: AnalyticsTemplateSnapshot,
  recordIdsFilter?: readonly string[]
): NormalizedCohortDataset {
  const { effectiveRecords, supersededCount, failedCount } = selectEffectiveRecords(template.records);

  const filterSet = recordIdsFilter && recordIdsFilter.length > 0 ? new Set(recordIdsFilter) : null;
  const selectedRecords = filterSet
    ? effectiveRecords.filter((r) => filterSet.has(r.id))
    : effectiveRecords;

  const padDigits = Math.max(3, String(Math.max(selectedRecords.length, effectiveRecords.length)).length);
  // Assign stable anonymous codes based on full cohort ordering so subset slices (ADV/CV) stay consistent with ground truth!
  const globalCodeByRecordId = new Map<string, string>();
  effectiveRecords.forEach((rec, idx) => {
    globalCodeByRecordId.set(rec.id, `样本 #${String(idx + 1).padStart(padDigits, "0")}`);
  });

  const resolvedText = resolveTemplateGradingText({
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: template.rubric
  });

  const rubricSubquestions = template.rubric.subquestions.map((sq) => ({
    id: sq.id,
    title: sq.title,
    maxScore: sq.maxScore,
    referenceAnswers: sq.finalAnswers.map((fa) => combineFinalAnswerExpression(fa.expression, fa.unit, { format: "latex" }))
  }));

  const rubricSteps: NormalizedRubricStepMeta[] = [];
  let orderIndex = 0;
  for (const sq of template.rubric.subquestions) {
    for (const pt of sq.scorePoints) {
      rubricSteps.push({
        stepKey: `${sq.id}::${pt.id}`,
        subquestionId: sq.id,
        subquestionTitle: sq.title,
        pointId: pt.id,
        pointTitle: normalizeStepTitleDisplay(pt.title),
        pointType: pt.type,
        maxScore: pt.score,
        expected: pt.expected,
        orderIndex: orderIndex++
      });
    }
  }

  let richProcessCount = 0;
  let finalAnswerOnlyCount = 0;
  let noisyOrUncertainCount = 0;
  let blankSubqCount = 0;
  let totalSubqInstances = 0;
  let pendingReviewScripts = 0;
  let alteredToWrongSubqCount = 0;

  const questionType: QuestionType = template.rubric.questionType ?? "large";
  const subject: SubjectId = template.rubric.subject ?? "physics";

  const scripts: NormalizedStudentScript[] = selectedRecords.map((rec, localIdx) => {
    const studentCode = globalCodeByRecordId.get(rec.id) ?? `样本 #${String(localIdx + 1).padStart(padDigits, "0")}`;
    const totalScore = resolveEffectiveTotalScore(rec);
    const maxScore = template.rubric.totalScore;
    const requiresHumanReview = isRecordPendingHumanReview({ result: rec.result, humanReview: rec.humanReview });
    if (requiresHumanReview) pendingReviewScripts += 1;

    const subqScoreVector: number[] = [];
    const stepScoreVector: number[] = [];
    const stepMasteryVector: boolean[] = [];
    const stepKeys: string[] = [];

    const normalizedSubqs: NormalizedSubquestionRecord[] = [];

    for (const sqRubric of template.rubric.subquestions) {
      const sqRes = rec.result.subquestions.find((s) => s.id === sqRubric.id);
      if (!sqRes) {
        // Split-rubric upgrade: record does not have this exact subquestion ID evaluated.
        // Check if a legacy combined parent subquestion (e.g. "sub_2" for "sub_2_1"/"sub_2_2") exists
        // so stepScoreVector captures genuine score divergence without altering official subquestionStats denominators.
        const parentId = sqRubric.id.replace(/[_-]\d+$/, "");
        const legacyParent = parentId !== sqRubric.id
          ? rec.result.subquestions.find((s) => s.id === parentId)
          : undefined;
        const legacyRate = legacyParent && legacyParent.maxScore > 0
          ? Math.max(0, Math.min(1, legacyParent.score / legacyParent.maxScore))
          : -1;
        subqScoreVector.push(legacyRate);
        for (const pt of sqRubric.scorePoints) {
          stepKeys.push(`${sqRubric.id}::${pt.id}`);
          stepScoreVector.push(legacyRate);
          stepMasteryVector.push(legacyRate >= 0.99);
        }
        continue;
      }

      totalSubqInstances += 1;
      const isPureBlankSubq = isPureBlank(sqRes);
      const ngSub = rec.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sqRubric.id);
      const sqAudit = rec.result.smallQuestionAudit?.recognitions.find((r) => r.subquestionId === sqRubric.id);

      const visualClarity = ngSub?.stage1Blind.visualClarity ?? "unknown";
      const riskFlags = [
        ...(ngSub?.stage2Judge?.riskFlags ?? []).filter((f) => f !== "none"),
        ...(sqAudit?.finalRiskPoints ?? []).filter((f) => f && f !== "无")
      ];
      const conflictTriggers = [...(ngSub?.conflictTriggers ?? [])];

      const hasStruckOutAlteration = Boolean(
        ngSub?.stage1Blind.inkSegments.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")
        || sqAudit?.skepticAssessor.issues.some((iss) => /划掉|划去|涂改|涂黑|废弃|改写/.test(iss))
        || (sqRes.finalAnswerReason && /划掉|划去|涂改|涂黑|废弃|改写/.test(sqRes.finalAnswerReason))
      );
      if (hasStruckOutAlteration && sqRes.finalAnswerStatus === "incorrect") {
        alteredToWrongSubqCount += 1;
      }

      const transcriptLines = extractSubquestionTranscriptLines(rec, sqRubric, sqRes);

      const steps: NormalizedStepEvidence[] = sqRubric.scorePoints.map((pt) => {
        const dec = (sqRes.decisions ?? []).find((d) => d.pointId === pt.id);
        const mastered = Boolean(
          dec?.decisionSource === "final_answer_authority"
          || sqRes.finalAnswerStatus === "correct"
          || dec?.status === "satisfied"
          || (dec && pt.score > 0 && dec.awardedScore >= pt.score - 1e-6)
        );
        const awardedScore = mastered ? pt.score : (dec?.awardedScore ?? 0);
        stepKeys.push(`${sqRubric.id}::${pt.id}`);
        stepScoreVector.push(pt.score > 0 ? Math.max(0, Math.min(1, awardedScore / pt.score)) : (mastered ? 1 : 0));
        stepMasteryVector.push(mastered);

        return {
          pointId: pt.id,
          pointTitle: normalizeStepTitleDisplay(pt.title),
          pointType: pt.type,
          maxScore: pt.score,
          awardedScore,
          mastered,
          status: dec?.status ?? (mastered ? "satisfied" : isPureBlankSubq ? "not_present" : "not_present"),
          evidenceQuote: redactStudentPII(dec?.evidenceQuote?.trim() ?? "", rec.result.studentId, rec.result.fileName),
          reason: redactStudentPII(dec?.reason?.trim() ?? "", rec.result.studentId, rec.result.fileName),
          confidence: dec?.confidence ?? sqRes.finalAnswerConfidence ?? 0.85,
          decisionSource: dec?.decisionSource ?? "unknown",
          expected: pt.expected
        };
      });

      const evidenceSufficiency = assessEvidenceSufficiency({
        isPureBlankSubq,
        sqRes,
        visualClarity,
        ambiguousCandidateCount: ngSub?.stage1Blind.ambiguousCandidates?.length ?? 0,
        riskFlags,
        conflictTriggers,
        transcriptLines,
        steps,
        questionType
      });

      if (evidenceSufficiency === "blank") blankSubqCount += 1;
      else if (evidenceSufficiency === "noisy_or_uncertain") noisyOrUncertainCount += 1;
      else if (evidenceSufficiency === "rich_process") richProcessCount += 1;
      else finalAnswerOnlyCount += 1;

      const strategy = detectStrategyForAnyScript({
        rec,
        sqRubric,
        sqRes,
        questionType,
        transcriptLines,
        isPureBlankSubq
      });

      const studentFinalAnswer = redactStudentPII(
        (sqRes.studentFinalAnswer ?? "").trim() === "未写出最终答案" ? "" : (sqRes.studentFinalAnswer ?? "").trim(),
        rec.result.studentId,
        rec.result.fileName
      );
      const finalAnswerReason = redactStudentPII(sqRes.finalAnswerReason ?? "", rec.result.studentId, rec.result.fileName);

      const authenticWorkCorpus = [
        studentFinalAnswer,
        ...transcriptLines.map((l) => l.text),
        ...steps.map((s) => s.evidenceQuote),
        ...steps.map((s) => s.reason),
        finalAnswerReason
      ]
        .filter(Boolean)
        .join(" | ");

      const scoreRate = sqRubric.maxScore > 0 ? Math.max(0, Math.min(1, sqRes.score / sqRubric.maxScore)) : 0;
      subqScoreVector.push(scoreRate);

      normalizedSubqs.push({
        subquestionId: sqRubric.id,
        subquestionTitle: sqRubric.title,
        score: sqRes.score,
        maxScore: sqRubric.maxScore,
        lostPoints: Math.max(0, sqRubric.maxScore - sqRes.score),
        scoreRate,
        finalAnswerStatus: sqRes.finalAnswerStatus,
        answerPresence: sqRes.answerPresence ?? "unknown",
        studentFinalAnswer,
        referenceAnswers: sqRubric.finalAnswers.map((fa) => combineFinalAnswerExpression(fa.expression, fa.unit, { format: "latex" })),
        finalAnswerReason,
        finalAnswerConfidence: sqRes.finalAnswerConfidence ?? 0.85,
        isPureBlank: isPureBlankSubq,
        hasStruckOutAlteration,
        visualClarity,
        riskFlags,
        conflictTriggers,
        evidenceSufficiency,
        transcriptLines,
        steps,
        detectedStrategyKey: strategy.key,
        detectedStrategyLabel: strategy.label,
        authenticWorkCorpus
      });
    }

    return {
      recordId: rec.id,
      resultId: rec.result.id,
      studentCode,
      createdAt: rec.createdAt,
      totalScore,
      maxScore,
      scoreRate: maxScore > 0 ? Math.max(0, Math.min(1, totalScore / maxScore)) : 0,
      hasManualOverride: hasConfirmedManualScoreOverride(rec),
      requiresHumanReview,
      reviewReasons: [...(rec.result.reviewReasons ?? [])],
      gradingPipeline: rec.result.gradingPipeline ?? "unknown",
      teacherOverallComment: redactStudentPII(rec.result.teacherCommentary?.overallComment ?? "", rec.result.studentId, rec.result.fileName),
      subquestions: normalizedSubqs,
      subqScoreVector,
      stepScoreVector,
      stepMasteryVector,
      stepKeys
    };
  });

  return {
    templateId: template.id,
    templateTitle: template.title,
    questionType,
    subject,
    totalScore: template.rubric.totalScore,
    questionText: resolvedText.questionText,
    referenceText: resolvedText.referenceText,
    rubricVersion: template.rubric.version,
    sampleCount: scripts.length,
    supersededCount,
    failedCount,
    rubricSubquestions,
    rubricSteps,
    scripts,
    dataQualitySummary: {
      richProcessCount,
      finalAnswerOnlyCount,
      noisyOrUncertainCount,
      blankSubqCount,
      totalSubqInstances,
      pendingReviewScripts,
      alteredToWrongSubqCount
    }
  };
}
