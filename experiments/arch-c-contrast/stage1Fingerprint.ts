import {
  resolveEffectiveTotalScore,
  selectEffectiveRecords
} from "../../shared/recordVersionChain.js";
import type {
  AnalyticsTemplateRecordSnapshot,
  AnalyticsTemplateSnapshot
} from "../../server/historyStore.js";
import { resolveTemplateGradingText } from "../../server/historyStore.js";
import { extractAnnotationRecordInput } from "../../server/historyAnnotations.js";
import type {
  DecisionStatus,
  SubquestionResult,
  SubquestionRubric
} from "../../shared/types.js";
import type {
  BreakPointEvent,
  RedactedEvidenceLine,
  RubricStepDescriptor,
  ScriptFingerprint,
  Stage1CohortFingerprintResult,
  SubquestionFingerprint
} from "./types.js";

export interface Stage1Options {
  /** When reading a frozen EvalDatasetSlice, preserve exact slice records without re-deduplicating */
  assumeRecordsAlreadyEffective?: boolean;
}

function roundTo(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function normalizeTextForTagging(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ");
}

const STRATEGY_PATTERNS: ReadonlyArray<{ tag: string; regex: RegExp }> = [
  { tag: "动能定理", regex: /动能定理|\\frac\{1\}\{2\}m[vV].*\^2.*-|W_?合\s*=|E_?k/i },
  { tag: "牛顿第二定律与动力学", regex: /牛顿第二定律|F_?合\s*=\s*ma|ma\s*=|a\s*=\s*\\frac\{F/i },
  { tag: "动量守恒与动量定理", regex: /动量守恒|动量定理|mv_?0\s*=|Ft\s*=|I\s*=\s*\\Delta p/i },
  { tag: "机械能与能量守恒", regex: /机械能守恒|能量守恒|mgh\s*=|E_?p\s*\+\s*E_?k/i },
  { tag: "圆周运动与向心力", regex: /向心力|\\frac\{mv\^2\}\{?[rR]\}?|m\\omega\^2[rR]|qvB\s*=\s*m/i },
  { tag: "平抛与运动分解", regex: /平抛|v_?0t|\\frac\{1\}\{2\}gt\^2|\\frac\{1\}\{2\}at\^2|x\s*=\s*v_?0t/i },
  { tag: "匀变速运动学公式", regex: /v\^2\s*-\s*v_?0\^2|v_?t\s*=\s*v_?0\s*[+-]\s*at|\\Delta x\s*=\s*aT\^2/i },
  { tag: "受力分析与正交分解", regex: /受力分析|正交分解|mg\\sin|mg\\cos|\\mu mg|f\s*=\s*\\mu/i },
  { tag: "图像斜率截距与面积法", regex: /斜率|截距|面积|k\s*=\s*\\frac\{\\Delta|v-t图|F-l图|U-I图/i },
  { tag: "电场与洛伦兹力", regex: /洛伦兹力|qvB|qE|qU\s*=|E\s*=\s*\\frac\{U\}\{d\}|R\s*=\s*\\frac\{mv\}\{qB\}/i },
  { tag: "电磁感应与安培力", regex: /法拉第|BLv|BIl|BIL|\\frac\{\\Delta\\Phi\}\{\\Delta t\}|安培力/i },
  { tag: "电路欧姆定律分析", regex: /欧姆定律|E\s*=\s*I\(R|U\s*=\s*E\s*-\s*Ir|R_?x\s*=|分压|限流|伏安法/i },
  { tag: "理想气体与热力学", regex: /\\frac\{pV\}\{T\}|p_?1V_?1|热力学第一定律|\\Delta U\s*=\s*Q\s*\+\s*W/i },
  { tag: "光电效应与原子物理", regex: /光电效应|h\\nu|E_?k\s*=\s*h|W_?0|能级跃迁|遏止电压/i },
  { tag: "胡克定律与弹簧分析", regex: /胡克定律|F\s*=\s*k(?:x|\\Delta l|l)|劲度系数/i }
];

function isPureBlankSubq(sq: SubquestionResult): boolean {
  if (sq.finalAnswerStatus !== "missing") return false;
  if (sq.answerPresence === "no_effective_answer") return true;
  const decisions = sq.decisions || [];
  if (decisions.length > 0 && decisions.every((d) => d.decisionSource === "synthetic_missing")) {
    return true;
  }
  const anyAwarded = decisions.some((d) => d.awardedScore > 0 || d.status === "satisfied");
  if (!anyAwarded && sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason)) {
    return true;
  }
  return false;
}

function detectAlteredToWrong(
  sqRes: SubquestionResult,
  sqId: string,
  record: AnalyticsTemplateRecordSnapshot
): boolean {
  if (sqRes.finalAnswerStatus !== "incorrect") return false;
  const ngSub = record.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sqId);
  if (ngSub?.stage1Blind.inkSegments.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")) {
    return true;
  }
  const sqAudit = record.result.smallQuestionAudit?.recognitions.find((r) => r.subquestionId === sqId);
  if (sqAudit?.skepticAssessor.issues.some((iss) => /划掉|划去|涂改|涂黑|废弃|改写/.test(iss))) {
    return true;
  }
  if (sqRes.finalAnswerReason && /划掉|划去|涂改|涂黑|废弃|改写/.test(sqRes.finalAnswerReason)) {
    return true;
  }
  return false;
}

function buildStepSchema(subquestions: readonly SubquestionRubric[]): RubricStepDescriptor[] {
  const schema: RubricStepDescriptor[] = [];
  for (const sq of subquestions) {
    if (sq.scorePoints && sq.scorePoints.length > 0) {
      for (const pt of sq.scorePoints) {
        schema.push({
          index: schema.length,
          stepKey: `${sq.id}::${pt.id}`,
          subquestionId: sq.id,
          subquestionTitle: sq.title,
          pointId: pt.id,
          pointTitle: pt.title,
          pointType: pt.type,
          maxScore: pt.score,
          expected: pt.expected,
          description: pt.description
        });
      }
    } else {
      schema.push({
        index: schema.length,
        stepKey: `${sq.id}::overall`,
        subquestionId: sq.id,
        subquestionTitle: sq.title,
        pointId: "overall",
        pointTitle: sq.title,
        pointType: "subquestion_overall",
        maxScore: sq.maxScore,
        expected: sq.finalAnswers.map((fa) => fa.expression).join(" / "),
        description: sq.title
      });
    }
  }
  return schema;
}

function isUsableVerbatimQuote(raw: string | undefined | null): string | null {
  const t = (raw ?? "").trim().replace(/^第\([^)]+\)空作答[：:]\s*/u, "").trim();
  if (!t) return null;
  if (/^(未作答|未写出最终答案|缺失审验锚点|涂黑笔迹|\[?题目示意图\]?|最终答案正确|答案正确|正确|错误|未得分|满分)$/.test(t)) return null;
  if (/^缺失审验锚点[：:]/.test(t)) return null;
  return t;
}

function buildVerbatimQuotePools(
  record: AnalyticsTemplateRecordSnapshot,
  evidenceLines: readonly RedactedEvidenceLine[],
  subqEvidenceMap: Record<string, string[]>
): { bySubq: Record<string, string[]>; all: string[] } {
  const bySubq: Record<string, string[]> = {};
  const allSet = new Set<string>();
  const addQuote = (sqId: string | undefined, raw: string | undefined | null) => {
    const clean = isUsableVerbatimQuote(raw);
    if (!clean) return;
    allSet.add(clean);
    if (sqId) {
      const list = bySubq[sqId] ?? [];
      if (!list.includes(clean)) list.push(clean);
      bySubq[sqId] = list;
    }
  };

  for (const sq of record.result.subquestions) {
    addQuote(sq.id, sq.studentFinalAnswer);
    for (const dec of sq.decisions || []) {
      addQuote(sq.id, dec.evidenceQuote);
    }
    const lineIds = new Set(subqEvidenceMap[sq.id] ?? []);
    for (const line of evidenceLines) {
      if (lineIds.has(line.lineId) || line.subquestionId === sq.id) {
        addQuote(sq.id, line.text);
      }
    }
  }

  for (const ng of record.result.nextgenAudit?.subquestions ?? []) {
    addQuote(ng.subquestionId, ng.stage1Blind?.effectiveTranscription);
    for (const seg of ng.stage1Blind?.inkSegments ?? []) {
      if (seg.layer === "active") {
        addQuote(ng.subquestionId, seg.text);
        addQuote(ng.subquestionId, seg.latex);
      }
    }
  }

  for (const sm of record.result.smallQuestionAudit?.recognitions ?? []) {
    addQuote(sm.subquestionId, sm.finalAnswer);
    addQuote(sm.subquestionId, sm.blindTranscriber?.extractedAnswer);
  }

  for (const line of record.result.ocrTranscription?.lines ?? []) {
    if (line.status !== "crossed_out") {
      addQuote(undefined, line.text);
      addQuote(undefined, line.latex);
    }
  }
  for (const line of record.result.evidence?.lines ?? []) {
    if (line.status !== "crossed_out") {
      addQuote(undefined, line.text);
      addQuote(undefined, line.latex);
    }
  }
  for (const line of evidenceLines) {
    addQuote(line.subquestionId, line.text);
  }

  return { bySubq, all: [...allSet] };
}

function extractStrategyTags(
  lines: readonly RedactedEvidenceLine[],
  record: AnalyticsTemplateRecordSnapshot
): string[] {
  const tags = new Set<string>();
  const textPool: string[] = [];

  for (const line of lines) {
    textPool.push(line.text);
  }
  for (const sq of record.result.subquestions) {
    if (sq.studentFinalAnswer) textPool.push(sq.studentFinalAnswer);
    if (sq.selectedPathId) {
      const pathMeta = sq.pathScores?.find((p) => p.pathId === sq.selectedPathId);
      tags.add(pathMeta?.title ? `解法路径:${pathMeta.title}` : `解法路径:${sq.selectedPathId}`);
    }
    for (const dec of sq.decisions || []) {
      if (dec.evidenceQuote?.trim()) textPool.push(dec.evidenceQuote);
    }
  }

  const combined = normalizeTextForTagging(textPool.join(" ; "));
  if (combined.length > 0) {
    for (const { tag, regex } of STRATEGY_PATTERNS) {
      if (regex.test(combined)) {
        tags.add(tag);
      }
    }
  }
  return [...tags];
}

export function buildStage1CohortFingerprints(
  template: AnalyticsTemplateSnapshot,
  options: Stage1Options = {}
): Stage1CohortFingerprintResult {
  const selection = options.assumeRecordsAlreadyEffective
    ? {
        effectiveRecords: [...template.records],
        supersededCount: 0,
        failedCount: 0
      }
    : selectEffectiveRecords(template.records);

  const effectiveRecords = selection.effectiveRecords;
  const stepSchema = buildStepSchema(template.rubric.subquestions);
  const resolvedText = resolveTemplateGradingText({
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: template.rubric
  });

  const fingerprints: ScriptFingerprint[] = effectiveRecords.map((record, idx) => {
    const anonymousCode = `样本 #${String(idx + 1).padStart(3, "0")}`;
    const totalScore = resolveEffectiveTotalScore(record);
    const maxScore = Math.max(0.0001, template.rubric.totalScore || record.result.maxScore || 1);

    const extracted = extractAnnotationRecordInput(template, record);
    const subqEvidenceMap: Record<string, string[]> = {};
    const lineSubqHint = new Map<string, string>();
    for (const sq of extracted.subquestions) {
      subqEvidenceMap[sq.id] = sq.evidenceIds;
      for (const lid of sq.evidenceIds) {
        if (!lineSubqHint.has(lid)) lineSubqHint.set(lid, sq.id);
      }
    }
    const evidenceLines: RedactedEvidenceLine[] = extracted.lines.map((l) => ({
      lineId: l.id,
      text: l.text,
      status: l.status,
      ...(lineSubqHint.get(l.id) ? { subquestionId: lineSubqHint.get(l.id) } : {})
    }));

    const verbatimPools = buildVerbatimQuotePools(record, evidenceLines, subqEvidenceMap);
    const sqResultMap = new Map(record.result.subquestions.map((s) => [s.id, s]));
    const subquestions: Record<string, SubquestionFingerprint> = {};
    const selectedPaths: Record<string, string> = {};

    let evaluatedSubquestions = 0;
    let attemptedSubquestions = 0;
    let blankSubquestions = 0;
    const noisyEvidenceFlags: string[] = [];

    for (const sqRubric of template.rubric.subquestions) {
      const sqRes = sqResultMap.get(sqRubric.id);
      if (!sqRes) {
        subquestions[sqRubric.id] = {
          subquestionId: sqRubric.id,
          title: sqRubric.title,
          score: 0,
          maxScore: sqRubric.maxScore,
          ratio: 0,
          finalAnswerStatus: "missing",
          studentFinalAnswer: "",
          finalAnswerReason: "该小问未在历史记录中参评",
          isBlank: true,
          isAlteredToWrong: false,
          isNoisyOrUnreadable: false,
          confidence: 0,
          evaluated: false
        };
        continue;
      }

      evaluatedSubquestions += 1;
      const blank = isPureBlankSubq(sqRes);
      if (blank) {
        blankSubquestions += 1;
      } else {
        attemptedSubquestions += 1;
      }
      if (sqRes.selectedPathId) {
        selectedPaths[sqRubric.id] = sqRes.selectedPathId;
      }

      const ngSub = record.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sqRubric.id);
      const hasDegradedVisual = ngSub?.stage1Blind.visualClarity === "severely_degraded";
      const hasRiskFlags = Boolean(
        ngSub?.stage2Judge?.riskFlags?.some((f) =>
          f === "illegible_handwriting" || f === "crop_truncated"
        )
      );
      const hasUnreadableDec = (sqRes.decisions || []).some(
        (d) => d.status === "unreadable"
      );
      const sqNoisy =
        sqRes.finalAnswerStatus === "uncertain" ||
        sqRes.answerPresence === "unreadable_answer" ||
        sqRes.answerPresence === "image_unreliable" ||
        hasDegradedVisual ||
        hasRiskFlags ||
        hasUnreadableDec;

      if (sqRes.finalAnswerStatus === "uncertain") {
        noisyEvidenceFlags.push(`第(${sqRubric.id})问终答识别存疑`);
      } else if (sqRes.answerPresence === "unreadable_answer" || sqRes.answerPresence === "image_unreliable") {
        noisyEvidenceFlags.push(`第(${sqRubric.id})问图像不可靠或字迹难辨`);
      } else if (hasDegradedVisual || hasRiskFlags) {
        noisyEvidenceFlags.push(`第(${sqRubric.id})问存在重度模糊或裁图截断风险`);
      } else if (hasUnreadableDec) {
        noisyEvidenceFlags.push(`第(${sqRubric.id})问含字迹难辨采分点`);
      }

      const sqMax = Math.max(0.0001, sqRes.maxScore || sqRubric.maxScore || 1);
      subquestions[sqRubric.id] = {
        subquestionId: sqRubric.id,
        title: sqRubric.title,
        score: sqRes.score,
        maxScore: sqRes.maxScore || sqRubric.maxScore,
        ratio: roundTo(Math.max(0, Math.min(1, sqRes.score / sqMax))),
        finalAnswerStatus: sqRes.finalAnswerStatus,
        answerPresence: sqRes.answerPresence,
        studentFinalAnswer: (sqRes.studentFinalAnswer ?? "").trim(),
        finalAnswerReason: (sqRes.finalAnswerReason ?? "").trim(),
        isBlank: blank,
        isAlteredToWrong: detectAlteredToWrong(sqRes, sqRubric.id, record),
        isNoisyOrUnreadable: sqNoisy,
        confidence: sqRes.finalAnswerConfidence ?? 1,
        evaluated: true
      };
    }

    const stepVector: number[] = [];
    const stepStatusVector: Array<DecisionStatus | "not_evaluated"> = [];
    const stepAwardedScores: number[] = [];
    const firstBreakPoints: BreakPointEvent[] = [];

    let modelingTotalInAttempted = 0;
    let modelingOmittedInAttempted = 0;
    let unreadablePointCount = 0;
    let evaluatedStepCount = 0;

    const firstBreakRecordedForSubq = new Set<string>();

    for (const desc of stepSchema) {
      const sqRes = sqResultMap.get(desc.subquestionId);
      const sqFp = subquestions[desc.subquestionId];
      if (!sqRes || !sqFp?.evaluated) {
        stepVector.push(-1);
        stepStatusVector.push("not_evaluated");
        stepAwardedScores.push(0);
        continue;
      }
      evaluatedStepCount += 1;

      if (desc.pointType === "subquestion_overall") {
        const ratio = sqFp.ratio;
        const status: DecisionStatus =
          sqRes.finalAnswerStatus === "correct"
            ? "satisfied"
            : sqRes.finalAnswerStatus === "uncertain"
              ? "insufficient_evidence"
              : sqFp.isBlank
                ? "not_present"
                : "not_satisfied";
        stepVector.push(ratio);
        stepStatusVector.push(status);
        stepAwardedScores.push(sqRes.score);
        if (status === "insufficient_evidence") unreadablePointCount += 1;
        if (status !== "satisfied" && !sqFp.isBlank && !firstBreakRecordedForSubq.has(desc.subquestionId)) {
          firstBreakRecordedForSubq.add(desc.subquestionId);
          firstBreakPoints.push({
            subquestionId: desc.subquestionId,
            stepKey: desc.stepKey,
            pointId: desc.pointId,
            pointTitle: desc.pointTitle,
            status,
            awardedScore: sqRes.score,
            maxScore: desc.maxScore,
            studentQuote: sqFp.studentFinalAnswer,
            gradingReason: sqFp.finalAnswerReason
          });
        }
        continue;
      }

      const dec = (sqRes.decisions || []).find((d) => d.pointId === desc.pointId);
      if (!dec) {
        const fallbackRatio = sqRes.finalAnswerStatus === "correct" ? 1 : 0;
        const fallbackStatus: DecisionStatus =
          sqRes.finalAnswerStatus === "correct" ? "satisfied" : "not_present";
        stepVector.push(fallbackRatio);
        stepStatusVector.push(fallbackStatus);
        stepAwardedScores.push(fallbackRatio * desc.maxScore);
        continue;
      }

      const ptMax = Math.max(0.0001, dec.maxScore || desc.maxScore || 1);
      const ratio = roundTo(Math.max(0, Math.min(1, dec.awardedScore / ptMax)));
      stepVector.push(ratio);
      stepStatusVector.push(dec.status);
      stepAwardedScores.push(dec.awardedScore);

      if (dec.status === "unreadable") {
        unreadablePointCount += 1;
      }
      if (!sqFp.isBlank && desc.pointType !== "result") {
        modelingTotalInAttempted += 1;
        if (dec.status === "not_present") {
          modelingOmittedInAttempted += 1;
        }
      }

      const isFailed =
        dec.status !== "satisfied" &&
        dec.status !== "not_required" &&
        ratio < 0.99;
      if (isFailed && !sqFp.isBlank && !firstBreakRecordedForSubq.has(desc.subquestionId)) {
        firstBreakRecordedForSubq.add(desc.subquestionId);
        firstBreakPoints.push({
          subquestionId: desc.subquestionId,
          stepKey: desc.stepKey,
          pointId: desc.pointId,
          pointTitle: desc.pointTitle,
          status: dec.status,
          awardedScore: dec.awardedScore,
          maxScore: dec.maxScore || desc.maxScore,
          studentQuote: (dec.evidenceQuote ?? sqFp.studentFinalAnswer ?? "").trim(),
          gradingReason: (dec.reason ?? "").trim()
        });
      }
    }

    const nonSyntheticRawLines = (record.result.evidence?.lines ?? []).filter(
      (l) => !/missing-audit/i.test(l.id) && !/^\s*缺失审验锚点[：:]/u.test(l.text || "")
    );
    const lowConfRawLines = nonSyntheticRawLines.filter(
      (l) => l.status === "uncertain" || (typeof l.confidence === "number" && l.confidence < 0.5)
    ).length;
    const uncertainLineCount = Math.max(
      evidenceLines.filter((l) => l.status === "uncertain").length,
      lowConfRawLines
    );
    const totalLineDenom = Math.max(evidenceLines.length, nonSyntheticRawLines.length);
    const lineUncertRatio = totalLineDenom > 0 ? uncertainLineCount / totalLineDenom : 0;
    const pointUncertRatio = evaluatedStepCount > 0 ? unreadablePointCount / evaluatedStepCount : 0;
    const ocrUncertaintyRate = roundTo(Math.max(lineUncertRatio, pointUncertRatio));

    if (record.result.status === "needs_review") {
      noisyEvidenceFlags.push("原卷标记为需人工复核");
    }
    if (
      (record.result.reviewReasons ?? []).some((r) =>
        /模糊|涂改|难辨|截断|字迹/.test(r)
      )
    ) {
      noisyEvidenceFlags.push("复核原因提示存在字迹模糊、涂改或截断");
    }
    if (attemptedSubquestions > 0 && verbatimPools.all.length === 0) {
      noisyEvidenceFlags.push("卷面有作答判分但缺少可核验的手写转录文本");
    }
    if (ocrUncertaintyRate >= 0.4) {
      noisyEvidenceFlags.push(`手写识别存疑比例偏高（${(ocrUncertaintyRate * 100).toFixed(0)}%）`);
    }

    const isNoisyOrIncomplete =
      unreadablePointCount > 0 ||
      Object.values(subquestions).some((s) => s.isNoisyOrUnreadable) ||
      record.result.status === "needs_review" ||
      ocrUncertaintyRate >= 0.4 ||
      (attemptedSubquestions > 0 && verbatimPools.all.length === 0);

    const evidenceQualityReasons = [...new Set(noisyEvidenceFlags)];
    if (attemptedSubquestions === 0) {
      evidenceQualityReasons.push("整卷未动笔空白");
    }

    let evidenceQuality: "high" | "moderate" | "low" = "high";
    if (
      attemptedSubquestions === 0 ||
      verbatimPools.all.length === 0 ||
      ocrUncertaintyRate >= 0.4 ||
      unreadablePointCount >= 1 ||
      Object.values(subquestions).some(
        (s) => s.finalAnswerStatus === "uncertain" || s.answerPresence === "unreadable_answer" || s.answerPresence === "image_unreliable"
      )
    ) {
      evidenceQuality = "low";
    } else if (isNoisyOrIncomplete) {
      evidenceQuality = "moderate";
    }

    const strategyTags = extractStrategyTags(evidenceLines, record);

    return {
      recordId: record.id,
      resultId: record.result.id,
      anonymousCode,
      createdAt: record.createdAt,
      answerImageUrl: record.answerImageUrl,
      totalScore,
      maxScore: template.rubric.totalScore || record.result.maxScore,
      scoreRatio: roundTo(totalScore / maxScore),
      reviewStatus: record.result.status,
      subquestions,
      stepVector,
      stepStatusVector,
      stepAwardedScores,
      completeness: {
        evaluatedSubquestions,
        attemptedSubquestions,
        blankSubquestions,
        blankRate: evaluatedSubquestions > 0 ? roundTo(blankSubquestions / evaluatedSubquestions) : 1,
        skipStepRate:
          modelingTotalInAttempted > 0
            ? roundTo(modelingOmittedInAttempted / modelingTotalInAttempted)
            : 0,
        ocrUncertaintyRate,
        uncertainLineCount,
        unreadablePointCount
      },
      strategyTags,
      selectedPaths,
      firstBreakPoints,
      evidenceLines,
      subquestionEvidenceLineIds: subqEvidenceMap,
      verbatimQuotesBySubq: verbatimPools.bySubq,
      verbatimQuotesAll: verbatimPools.all,
      isNoisyOrIncomplete,
      noisyEvidenceFlags: [...new Set(noisyEvidenceFlags)],
      hasReliableEvidence: evidenceQuality !== "low",
      evidenceQuality,
      evidenceQualityReasons
    };
  });

  // Compute cohort summary metrics
  const scores = fingerprints.map((f) => f.totalScore).sort((a, b) => a - b);
  const n = scores.length;
  const meanScore = n > 0 ? roundTo(scores.reduce((s, v) => s + v, 0) / n, 2) : 0;
  const medianScore =
    n === 0
      ? 0
      : n % 2 === 1
        ? scores[Math.floor(n / 2)]!
        : roundTo((scores[n / 2 - 1]! + scores[n / 2]!) / 2, 2);
  const variance =
    n > 0 ? scores.reduce((acc, v) => acc + (v - meanScore) ** 2, 0) / n : 0;
  const stdDev = roundTo(Math.sqrt(variance), 2);
  const totalMax = template.rubric.totalScore;
  const fullScoreCount = fingerprints.filter((f) => f.totalScore >= totalMax - 1e-6).length;
  const zeroScoreCount = fingerprints.filter((f) => f.totalScore <= 1e-6).length;
  const pureBlankRecordIds = fingerprints
    .filter((f) => f.completeness.attemptedSubquestions === 0)
    .map((f) => f.recordId);
  const noisyOrIncompleteRecordIds = fingerprints
    .filter((f) => f.isNoisyOrIncomplete)
    .map((f) => f.recordId);

  const tagCounts = new Map<string, number>();
  for (const fp of fingerprints) {
    for (const tag of fp.strategyTags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  const strategyDistribution = [...tagCounts.entries()]
    .map(([tag, count]) => ({
      tag,
      count,
      rate: n > 0 ? roundTo(count / n) : 0
    }))
    .sort((a, b) => b.count - a.count);

  const subquestionStats = template.rubric.subquestions.map((sq) => {
    const evalList = fingerprints
      .map((f) => f.subquestions[sq.id])
      .filter((s): s is SubquestionFingerprint => Boolean(s && s.evaluated));
    const ec = evalList.length;
    const sum = evalList.reduce((acc, s) => acc + s.score, 0);
    const mean = ec > 0 ? roundTo(sum / ec, 2) : 0;
    const sqMax = Math.max(0.0001, sq.maxScore);
    return {
      subquestionId: sq.id,
      title: sq.title,
      maxScore: sq.maxScore,
      evaluatedCount: ec,
      meanScore: mean,
      scoreRate: ec > 0 ? roundTo(mean / sqMax) : 0,
      fullCount: evalList.filter((s) => s.score >= sq.maxScore - 1e-6).length,
      zeroCount: evalList.filter((s) => s.score <= 1e-6).length,
      blankCount: evalList.filter((s) => s.isBlank).length,
      uncertainCount: evalList.filter((s) => s.isNoisyOrUnreadable).length
    };
  });

  const stepMasteryStats = stepSchema.map((desc) => {
    let evaluatedCount = 0;
    let satisfiedCount = 0;
    let failedActiveCount = 0;
    let unreadableOrInsufficientCount = 0;
    for (const fp of fingerprints) {
      const val = fp.stepVector[desc.index] ?? -1;
      const st = fp.stepStatusVector[desc.index] ?? "not_evaluated";
      if (val < 0 || st === "not_evaluated") continue;
      evaluatedCount += 1;
      if (val >= 0.9 || st === "satisfied") {
        satisfiedCount += 1;
      } else if (st === "unreadable" || st === "insufficient_evidence") {
        unreadableOrInsufficientCount += 1;
      } else if (!fp.subquestions[desc.subquestionId]?.isBlank) {
        failedActiveCount += 1;
      }
    }
    return {
      stepKey: desc.stepKey,
      subquestionId: desc.subquestionId,
      pointId: desc.pointId,
      pointTitle: desc.pointTitle,
      maxScore: desc.maxScore,
      evaluatedCount,
      satisfiedCount,
      failedActiveCount,
      unreadableOrInsufficientCount,
      masteryRate: evaluatedCount > 0 ? roundTo(satisfiedCount / evaluatedCount) : 0
    };
  });

  return {
    templateId: template.id,
    templateTitle: template.title,
    questionType: template.rubric.questionType,
    rubricVersion: template.rubric.version,
    maxScore: template.rubric.totalScore,
    questionText: resolvedText.questionText,
    referenceText: resolvedText.referenceText,
    totalRecordsRaw: template.records.length,
    supersededCount: selection.supersededCount,
    failedCount: selection.failedCount,
    effectiveCount: effectiveRecords.length,
    stepSchema,
    fingerprints,
    summary: {
      meanScore,
      medianScore,
      stdDev,
      minScore: n > 0 ? scores[0]! : 0,
      maxScoreObserved: n > 0 ? scores[n - 1]! : 0,
      fullScoreCount,
      zeroScoreCount,
      pureBlankCount: pureBlankRecordIds.length,
      pureBlankRecordIds,
      noisyOrIncompleteCount: noisyOrIncompleteRecordIds.length,
      noisyOrIncompleteRecordIds,
      reliableEvidenceCount: fingerprints.filter((f) => f.hasReliableEvidence).length,
      lowEvidenceQualityCount: fingerprints.filter((f) => f.evidenceQuality === "low").length,
      highOcrUncertaintyCount: fingerprints.filter((f) => f.completeness.ocrUncertaintyRate >= 0.25).length,
      strategyDistribution,
      subquestionStats,
      stepMasteryStats
    }
  };
}
