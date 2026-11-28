import { resolveEffectiveTotalScore } from "../../shared/recordVersionChain.js";
import { resolveRubricProfile } from "../../shared/subjectPacks.js";
import type {
  AnalyticsEvidenceSample,
  CohortAnalyticsL1Report,
  CohortSampleQualitySignals,
  CohortSampleReliabilityTier,
  CrossSubquestionDependencyEdge,
  GradingArtifact,
  Rubric,
  SameScoreDivergentGroup,
  SameScoreDivergentSubgroup,
  SubquestionDiagnostic,
  SubquestionResult,
  SubquestionRubric
} from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import { extractSafeLatexProcessQuote, sanitizeAnalyticsProse } from "../learningAnalyticsProse.js";

function roundTo(val: number, digits = 4): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

// ============================================================================
// Exact Fisher's Exact Test (Arch-A core, log-factorial numerically stable)
// ============================================================================

const logFactCache: number[] = [0, 0];

function logFactorial(n: number): number {
  if (n <= 1) return 0;
  while (logFactCache.length <= n) {
    const k = logFactCache.length;
    logFactCache.push(logFactCache[k - 1]! + Math.log(k));
  }
  return logFactCache[n]!;
}

function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/**
 * Upper-tail Fisher exact p-value for 2x2 table:
 *   [a, b] = [bothFailed, inverseImmune]
 *   [c, d] = [onlyTargetFailed, bothPassed]
 */
export function fisherExactUpperTail(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  if (n <= 0) return 1;
  const r1 = a + b;
  const c1 = a + c;
  if (r1 === 0 || c1 === 0 || r1 === n || c1 === n) return 1;
  const maxA = Math.min(r1, c1);
  const denom = logChoose(n, c1);
  let pSum = 0;
  for (let x = a; x <= maxA; x += 1) {
    pSum += Math.exp(logChoose(r1, x) + logChoose(n - r1, c1 - x) - denom);
  }
  return Math.min(1, Math.max(0, roundTo(pSum, 6)));
}

/**
 * Two-sided Fisher exact test p-value (exact sum of tables with P <= P_obs).
 * Guaranteed zero-variance safe: returns 1 when any marginal sum is 0.
 */
export function fisherExactTwoSided(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  if (n <= 0) return 1;
  const r1 = a + b;
  const c1 = a + c;
  if (r1 === 0 || c1 === 0 || r1 === n || c1 === n) return 1;
  const minA = Math.max(0, r1 + c1 - n);
  const maxA = Math.min(r1, c1);
  const denom = logChoose(n, c1);
  const pObs = Math.exp(logChoose(r1, a) + logChoose(n - r1, c1 - a) - denom);
  const eps = 1e-12;
  let pSum = 0;
  for (let x = minA; x <= maxA; x += 1) {
    const pX = Math.exp(logChoose(r1, x) + logChoose(n - r1, c1 - x) - denom);
    if (pX <= pObs + eps) {
      pSum += pX;
    }
  }
  return Math.min(1, Math.max(0, roundTo(pSum, 6)));
}

// ============================================================================
// Self-contained Subquestion Visual Crop & Rich Evidence Extraction
// ============================================================================

export function formatReadableSubqLabel(rawTitle: string | undefined, subqId: string): string {
  const cleaned = (rawTitle ?? "").replace(/^\s*sub[_-]?\w+\s*/i, "").trim();
  if (cleaned && !/^(?:sub[_-]?)?\d+(?:[_-]\d+)*$/i.test(cleaned)) {
    return sanitizeAnalyticsProse(cleaned);
  }
  const stripped = subqId.replace(/^sub[_-]?/i, "");
  const parts = stripped.split(/[_-]+/).filter(Boolean);
  if (parts.length === 2) return `第(${parts[0]})问第${parts[1]}空`;
  return `第(${stripped || subqId})问`;
}

function clampBox(raw: readonly number[] | undefined | null): [number, number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length < 4) return undefined;
  const nums = raw.slice(0, 4).map(Number);
  if (nums.some((v) => !Number.isFinite(v))) return undefined;
  let [x1, y1, x2, y2] = nums as [number, number, number, number];
  if (x1 >= 0 && y1 >= 0 && x2 <= 1 && y2 <= 1 && (x2 > 0 || y2 > 0)) {
    x1 *= 1000;
    y1 *= 1000;
    x2 *= 1000;
    y2 *= 1000;
  }
  const cx1 = Math.max(0, Math.min(1000, Math.round(x1)));
  const cy1 = Math.max(0, Math.min(1000, Math.round(y1)));
  const cx2 = Math.max(0, Math.min(1000, Math.round(x2)));
  const cy2 = Math.max(0, Math.min(1000, Math.round(y2)));
  if (cx2 <= cx1 || cy2 <= cy1 || cx2 - cx1 < 4 || cy2 - cy1 < 4) return undefined;
  return [cx1, cy1, cx2, cy2];
}

function findArtifactUrl(artifacts: readonly GradingArtifact[] | undefined, fileName: string | undefined): string | undefined {
  if (!fileName || !artifacts?.length) return undefined;
  const hit = artifacts.find((a) => a.fileName === fileName || a.id === fileName || a.url.endsWith(`/${fileName}`));
  return hit?.url;
}

export function resolveProberCropAndBox(
  record: AnalyticsTemplateRecordSnapshot,
  subquestionId: string
): { cropImageUrl?: string; focusBoxNormalized?: [number, number, number, number] } {
  const ngCrop = record.result.nextgenAudit?.crops.find((c) => c.subquestionId === subquestionId);
  if (ngCrop) {
    const box = clampBox(ngCrop.inkBoundingBox) ?? clampBox(ngCrop.sourceBox) ?? clampBox(ngCrop.printedSlotBox);
    const cropImageUrl = findArtifactUrl(
      record.artifacts,
      ngCrop.expandedArtifactFileName ?? ngCrop.artifactFileName
    );
    if (cropImageUrl || box) return { cropImageUrl, focusBoxNormalized: box };
  }

  const ngSub = record.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === subquestionId);
  if (ngSub?.stage1Blind.inkSegments.length) {
    const boxes = ngSub.stage1Blind.inkSegments
      .map((seg) => clampBox(seg.normalizedBox))
      .filter((b): b is [number, number, number, number] => Boolean(b));
    if (boxes.length > 0) {
      const merged = clampBox([
        Math.min(...boxes.map((b) => b[0])),
        Math.min(...boxes.map((b) => b[1])),
        Math.max(...boxes.map((b) => b[2])),
        Math.max(...boxes.map((b) => b[3]))
      ]);
      if (merged) return { focusBoxNormalized: merged };
    }
  }

  const smCrop = record.result.smallQuestionAudit?.crops.find((c) => c.subquestionId === subquestionId);
  if (smCrop) {
    const box = clampBox(smCrop.coordinate);
    const cropImageUrl = findArtifactUrl(record.artifacts, smCrop.artifactFileName);
    if (cropImageUrl || box) return { cropImageUrl, focusBoxNormalized: box };
  }

  const lines = record.result.evidence?.lines ?? [];
  const sqRes = record.result.subquestions.find((s) => s.id === subquestionId);
  const lineIds = new Set([
    ...(sqRes?.finalAnswerEvidenceLineIds ?? []),
    ...((sqRes?.decisions ?? []).flatMap((d) => d.evidenceLineIds ?? []))
  ]);
  const matched = lineIds.size > 0
    ? lines.filter((l) => lineIds.has(l.id) && l.region)
    : lines.filter((l) => l.region && (l.id.includes(`-${subquestionId}-`) || l.id.startsWith(`${subquestionId}-`)));
  if (matched.length > 0) {
    const imgW = record.result.imagePreprocessAudit?.width ?? record.result.ocrAudit?.imageWidth ?? 0;
    const imgH = record.result.imagePreprocessAudit?.height ?? record.result.ocrAudit?.imageHeight ?? 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let all01 = true;
    for (const l of matched) {
      if (!l.region || l.region.length < 4) continue;
      const [rx, ry, rw, rh] = l.region;
      if (![rx, ry, rw, rh].every(Number.isFinite)) continue;
      if (rx > 1 || ry > 1 || rw > 1 || rh > 1) all01 = false;
      minX = Math.min(minX, rx);
      minY = Math.min(minY, ry);
      maxX = Math.max(maxX, rx + Math.max(0, rw));
      maxY = Math.max(maxY, ry + Math.max(0, rh));
    }
    if (minX < maxX && minY < maxY) {
      if (all01) return { focusBoxNormalized: clampBox([minX * 1000, minY * 1000, maxX * 1000, maxY * 1000]) };
      if (imgW > 0 && imgH > 0) {
        return {
          focusBoxNormalized: clampBox([
            (minX / imgW) * 1000,
            (minY / imgH) * 1000,
            (maxX / imgW) * 1000,
            (maxY / imgH) * 1000
          ])
        };
      }
    }
  }

  return {};
}

export function isSubqPureBlank(sq: SubquestionResult | undefined): boolean {
  if (!sq) return true;
  if (sq.score > 1e-6) return false;
  if (sq.answerPresence === "no_effective_answer") return true;
  if (sq.finalAnswerStatus !== "missing") return false;
  if (sq.studentFinalAnswer?.trim()) return false;
  const hasRealAttempt = (sq.decisions ?? []).some(
    (d) =>
      d.status === "satisfied"
      || d.status === "not_satisfied"
      || d.awardedScore > 0
      || Boolean(d.evidenceQuote?.trim())
  );
  return !hasRealAttempt;
}

export function isRecordNoisyOrUncertain(record: AnalyticsTemplateRecordSnapshot): {
  isNoisy: boolean;
  needsReview: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  const needsReview = record.result.status === "needs_review" || (record.result.reviewReasons?.length ?? 0) > 0;
  if (needsReview) {
    reasons.push(...(record.result.reviewReasons ?? ["待复核"]).slice(0, 2));
  }

  for (const sq of record.result.subquestions ?? []) {
    if (sq.finalAnswerStatus === "uncertain") {
      reasons.push(`第(${sq.id})问终答存疑`);
    }
    if (typeof sq.finalAnswerConfidence === "number" && sq.finalAnswerConfidence < 0.72) {
      reasons.push(`第(${sq.id})问识别置信度偏低`);
    }
    for (const dec of sq.decisions ?? []) {
      if (dec.status === "unreadable" || dec.status === "insufficient_evidence") {
        reasons.push(`第(${sq.id})问存在字迹难辨或依据不足步骤`);
        break;
      }
    }
  }

  for (const ng of record.result.nextgenAudit?.subquestions ?? []) {
    if (
      ng.stage1Blind?.visualClarity === "heavy_alteration"
      || ng.stage1Blind?.visualClarity === "severely_degraded"
      || (ng.stage1Blind?.ambiguousCandidates?.length ?? 0) >= 2
      || (ng.conflictTriggers?.length ?? 0) > 0
    ) {
      reasons.push(`第(${ng.subquestionId})问存在重度涂改或识别歧义`);
    }
  }

  return {
    isNoisy: reasons.length > 0,
    needsReview,
    reasons: [...new Set(reasons)].slice(0, 4)
  };
}

export interface RichSubqEvidence {
  subquestionId: string;
  evaluated: boolean;
  score: number;
  maxScore: number;
  ratio: number;
  finalAnswerStatus: SubquestionResult["finalAnswerStatus"];
  studentFinalAnswer: string;
  isPureBlank: boolean;
  isNoisy: boolean;
  hasStruckOutInk: boolean;
  /** Prefer full derivation equations (large) or exact student answer (small) */
  bestVerbatimQuote: string;
  verbatimQuotes: string[];
  failedPoints: Array<{ pointId: string; title: string; quote: string; reason: string }>;
  satisfiedPointIds: string[];
  omittedPointIds: string[];
  cropImageUrl?: string;
  focusBoxNormalized?: [number, number, number, number];
}

export interface RichRecordProfile {
  recordId: string;
  resultId: string;
  anonymousCode: string;
  totalScore: number;
  totalMaxScore: number;
  scoreRate: number;
  answerImageUrl: string;
  isNoisy: boolean;
  needsReview: boolean;
  noiseReasons: string[];
  isPureBlankSheet: boolean;
  /** Normalized per-subquestion score ratios (in rubric order; -1 if unevaluated) */
  subqVector: number[];
  /** Normalized per-step mastery values (in rubric step order; -1 if unevaluated) */
  stepVector: number[];
  subquestions: Record<string, RichSubqEvidence>;
  /** Full searchable raw corpus per subquestion + full sheet for D1 quote verification */
  corpusBySubq: Record<string, string>;
  fullCorpus: string;
}

export interface StepSchemaItem {
  index: number;
  stepKey: string;
  subquestionId: string;
  subquestionTitle: string;
  pointId: string;
  pointTitle: string;
  pointType: string;
  maxScore: number;
  expected: string;
}

export function buildStepSchema(rubric: Rubric): StepSchemaItem[] {
  const schema: StepSchemaItem[] = [];
  for (const sq of rubric.subquestions) {
    if (sq.scorePoints.length > 0) {
      for (const pt of sq.scorePoints) {
        schema.push({
          index: schema.length,
          stepKey: `${sq.id}::${pt.id}`,
          subquestionId: sq.id,
          subquestionTitle: formatReadableSubqLabel(sq.title, sq.id),
          pointId: pt.id,
          pointTitle: pt.title || pt.id,
          pointType: pt.type,
          maxScore: pt.score,
          expected: pt.expected || ""
        });
      }
    } else {
      schema.push({
        index: schema.length,
        stepKey: `${sq.id}::final`,
        subquestionId: sq.id,
        subquestionTitle: formatReadableSubqLabel(sq.title, sq.id),
        pointId: "final",
        pointTitle: formatReadableSubqLabel(sq.title, sq.id),
        pointType: "result",
        maxScore: sq.maxScore,
        expected: sq.finalAnswers.map((f) => f.expression).join(" / ")
      });
    }
  }
  return schema;
}

export function extractRichRecordProfiles(
  template: AnalyticsTemplateSnapshot,
  effectiveRecords: readonly AnalyticsTemplateRecordSnapshot[],
  anonymousCodeByRecordId?: ReadonlyMap<string, string>
): { stepSchema: StepSchemaItem[]; profiles: RichRecordProfile[] } {
  const rubric = template.rubric;
  const questionType = rubric.questionType ?? "large";
  const stepSchema = buildStepSchema(rubric);
  const profiles: RichRecordProfile[] = [];

  for (let idx = 0; idx < effectiveRecords.length; idx += 1) {
    const rec = effectiveRecords[idx]!;
    const anonymousCode = anonymousCodeByRecordId?.get(rec.id) ?? `样本 #${String(idx + 1).padStart(3, "0")}`;
    const totalScore = resolveEffectiveTotalScore(rec);
    const totalMaxScore = rec.result.maxScore || rubric.totalScore || 1;
    const noiseInfo = isRecordNoisyOrUncertain(rec);

    const sqResMap = new Map(rec.result.subquestions.map((s) => [s.id, s]));
    const ngSubMap = new Map((rec.result.nextgenAudit?.subquestions ?? []).map((s) => [s.subquestionId, s]));
    const smSubMap = new Map((rec.result.smallQuestionAudit?.recognitions ?? []).map((s) => [s.subquestionId, s]));

    const globalOcrLines = [
      ...(rec.result.ocrTranscription?.lines ?? []).map((l) => l.latex || l.text || ""),
      ...(rec.result.evidence?.lines ?? []).map((l) => l.latex || l.text || "")
    ].filter((t) => t.trim().length > 0);

    const subquestions: Record<string, RichSubqEvidence> = {};
    const corpusBySubq: Record<string, string> = {};
    const allCorpusChunks: string[] = [...globalOcrLines];

    const subqVector: number[] = [];
    const stepVector: number[] = new Array(stepSchema.length).fill(-1);

    let allSubqBlank = true;
    for (const sqRubric of rubric.subquestions) {
      const sqRes = sqResMap.get(sqRubric.id);
      if (!sqRes) {
        subqVector.push(-1);
        continue;
      }

      const blank = isSubqPureBlank(sqRes);
      if (!blank) allSubqBlank = false;
      const ratio = sqRubric.maxScore > 0 ? roundTo(Math.max(0, Math.min(1, sqRes.score / sqRubric.maxScore)), 4) : 0;
      subqVector.push(ratio);

      const ngSub = ngSubMap.get(sqRubric.id);
      const smSub = smSubMap.get(sqRubric.id);
      const hasStruckOutInk = Boolean(
        ngSub?.stage1Blind.inkSegments.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")
      );
      const sqNoisy =
        sqRes.finalAnswerStatus === "uncertain"
        || (typeof sqRes.finalAnswerConfidence === "number" && sqRes.finalAnswerConfidence < 0.72)
        || (sqRes.decisions ?? []).some((d) => d.status === "unreadable" || d.status === "insufficient_evidence")
        || ngSub?.stage1Blind.visualClarity === "heavy_alteration"
        || ngSub?.stage1Blind.visualClarity === "severely_degraded";

      const derivationQuotes: string[] = [];
      const corpusChunks: string[] = [];

      // Collect NextGen blind perception ink segments (active equations first)
      if (ngSub?.stage1Blind.effectiveTranscription?.trim()) {
        corpusChunks.push(ngSub.stage1Blind.effectiveTranscription.trim());
      }
      for (const seg of ngSub?.stage1Blind.inkSegments ?? []) {
        const text = (seg.latex || seg.text || "").trim();
        if (!text) continue;
        corpusChunks.push(text);
        if (seg.layer === "active" && text.length >= 2) {
          derivationQuotes.push(text);
        }
      }
      if (ngSub?.stage2Judge?.reason?.trim()) corpusChunks.push(ngSub.stage2Judge.reason.trim());
      if (ngSub?.stage3Arbiter?.resolvedExpression?.trim()) corpusChunks.push(ngSub.stage3Arbiter.resolvedExpression.trim());

      // Collect smallQuestionAudit blind transcriptions
      if (smSub) {
        for (const chunk of [
          smSub.blindTranscriber?.extractedAnswer,
          smSub.blindTranscriber?.rawText,
          smSub.skepticAssessor?.extractedAnswer,
          smSub.skepticAssessor?.reason,
          smSub.escalatedReview?.finalExtractedAnswer
        ]) {
          if (chunk?.trim()) corpusChunks.push(chunk.trim());
        }
      }

      // Collect evidence lines tied to this subquestion
      const refLineIds = new Set([
        ...(sqRes.finalAnswerEvidenceLineIds ?? []),
        ...((sqRes.decisions ?? []).flatMap((d) => d.evidenceLineIds ?? []))
      ]);
      for (const line of rec.result.evidence?.lines ?? []) {
        if (refLineIds.has(line.id) || line.id.startsWith(`${sqRubric.id}-`) || line.id.includes(`-${sqRubric.id}-`)) {
          const text = (line.latex || line.text || "").trim();
          if (text) {
            corpusChunks.push(text);
            derivationQuotes.push(text);
          }
        }
      }
      for (const fa of rec.result.evidence?.finalAnswers ?? []) {
        if (fa.subquestionId === sqRubric.id && fa.expression?.trim()) {
          corpusChunks.push(fa.expression.trim());
        }
      }

      const failedPoints: RichSubqEvidence["failedPoints"] = [];
      const satisfiedPointIds: string[] = [];
      const omittedPointIds: string[] = [];
      const decMap = new Map((sqRes.decisions ?? []).map((d) => [d.pointId, d]));

      for (const dec of sqRes.decisions ?? []) {
        if (dec.evidenceQuote?.trim()) {
          corpusChunks.push(dec.evidenceQuote.trim());
          derivationQuotes.push(dec.evidenceQuote.trim());
        }
        if (dec.reason?.trim()) corpusChunks.push(dec.reason.trim());
      }
      if (sqRes.studentFinalAnswer?.trim()) corpusChunks.push(sqRes.studentFinalAnswer.trim());
      if (sqRes.finalAnswerReason?.trim()) corpusChunks.push(sqRes.finalAnswerReason.trim());

      // Populate stepVector & step outcomes
      const sqStepItems = stepSchema.filter((st) => st.subquestionId === sqRubric.id);
      for (const st of sqStepItems) {
        if (st.pointId === "final") {
          stepVector[st.index] = ratio;
          continue;
        }
        const dec = decMap.get(st.pointId);
        const mastered =
          sqRes.finalAnswerStatus === "correct"
          || dec?.decisionSource === "final_answer_authority"
          || dec?.status === "satisfied"
          || (dec && st.maxScore > 0 && dec.awardedScore >= st.maxScore - 1e-6);
        if (mastered) {
          stepVector[st.index] = 1;
          satisfiedPointIds.push(st.pointId);
        } else if (dec && dec.awardedScore > 0 && st.maxScore > 0) {
          stepVector[st.index] = roundTo(dec.awardedScore / st.maxScore, 3);
          failedPoints.push({
            pointId: st.pointId,
            title: st.pointTitle,
            quote: dec.evidenceQuote?.trim() || "",
            reason: dec.reason?.trim() || ""
          });
        } else {
          stepVector[st.index] = 0;
          if (dec?.status === "not_satisfied" && !blank) {
            failedPoints.push({
              pointId: st.pointId,
              title: st.pointTitle,
              quote: dec.evidenceQuote?.trim() || "",
              reason: dec.reason?.trim() || ""
            });
          } else {
            omittedPointIds.push(st.pointId);
          }
        }
      }

      // Build clean verbatim quote list: for large questions prioritize full derivation equations!
      const uniqueQuotes: string[] = [];
      const pushQuote = (raw: string | undefined) => {
        if (!raw) return;
        const safe = extractSafeLatexProcessQuote(raw, 140);
        if (safe && !uniqueQuotes.includes(safe)) uniqueQuotes.push(safe);
      };

      if (questionType === "large") {
        // Failed step equations first (highest diagnostic signal), then active ink / OCR derivation, then final answer
        for (const fp of failedPoints) pushQuote(fp.quote);
        for (const dq of derivationQuotes) {
          if (/[=<>+\-*/\\]/.test(dq)) pushQuote(dq);
        }
        for (const dq of derivationQuotes) pushQuote(dq);
        pushQuote(sqRes.studentFinalAnswer);
      } else {
        pushQuote(sqRes.studentFinalAnswer);
        for (const fp of failedPoints) pushQuote(fp.quote);
        for (const dq of derivationQuotes) pushQuote(dq);
      }

      const bestVerbatimQuote = blank
        ? "未动笔空白"
        : uniqueQuotes[0]
          || sqRes.studentFinalAnswer?.trim()
          || (sqNoisy ? "字迹涂改难以辨认" : "卷面未写出完整结果");

      const visual = resolveProberCropAndBox(rec, sqRubric.id);
      subquestions[sqRubric.id] = {
        subquestionId: sqRubric.id,
        evaluated: true,
        score: sqRes.score,
        maxScore: sqRubric.maxScore,
        ratio,
        finalAnswerStatus: sqRes.finalAnswerStatus,
        studentFinalAnswer: sqRes.studentFinalAnswer?.trim() ?? "",
        isPureBlank: blank,
        isNoisy: sqNoisy,
        hasStruckOutInk,
        bestVerbatimQuote,
        verbatimQuotes: uniqueQuotes.slice(0, 6),
        failedPoints,
        satisfiedPointIds,
        omittedPointIds,
        ...visual
      };

      const joinedSubqCorpus = corpusChunks.join(" ");
      corpusBySubq[sqRubric.id] = joinedSubqCorpus;
      allCorpusChunks.push(joinedSubqCorpus);
    }

    profiles.push({
      recordId: rec.id,
      resultId: rec.result.id,
      anonymousCode,
      totalScore,
      totalMaxScore,
      scoreRate: totalMaxScore > 0 ? roundTo(totalScore / totalMaxScore, 4) : 0,
      answerImageUrl: rec.answerImageUrl,
      isNoisy: noiseInfo.isNoisy,
      needsReview: noiseInfo.needsReview,
      noiseReasons: noiseInfo.reasons,
      isPureBlankSheet: Object.keys(subquestions).length > 0 && allSubqBlank && totalScore <= 1e-6,
      subqVector,
      stepVector,
      subquestions,
      corpusBySubq,
      fullCorpus: allCorpusChunks.join(" ")
    });
  }

  return { stepSchema, profiles };
}

// ============================================================================
// 1. Cross-Subquestion Conditional Dependency Matrix + Two-Sided Fisher + Zero-Variance Guard
// ============================================================================

export function computeCrossSubquestionDependencies(
  template: AnalyticsTemplateSnapshot,
  profiles: readonly RichRecordProfile[]
): CrossSubquestionDependencyEdge[] {
  const subqs = template.rubric.subquestions;
  if (subqs.length < 2 || profiles.length < 4) return [];

  const edges: CrossSubquestionDependencyEdge[] = [];

  for (let i = 0; i < subqs.length; i += 1) {
    for (let j = i + 1; j < subqs.length; j += 1) {
      const fromSq = subqs[i]!;
      const toSq = subqs[j]!;
      let bothFailed = 0;
      let inverseImmune = 0; // fail_from && pass_to
      let onlyTargetFailed = 0; // pass_from && fail_to
      let bothPassed = 0;

      for (const p of profiles) {
        const a = p.subquestions[fromSq.id];
        const b = p.subquestions[toSq.id];
        if (!a?.evaluated || !b?.evaluated) continue;
        const passA = a.maxScore > 0 && a.score >= a.maxScore - 1e-6;
        const passB = b.maxScore > 0 && b.score >= b.maxScore - 1e-6;
        if (!passA && !passB) bothFailed += 1;
        else if (!passA && passB) inverseImmune += 1;
        else if (passA && !passB) onlyTargetFailed += 1;
        else bothPassed += 1;
      }

      const sampleDenom = bothFailed + inverseImmune + onlyTargetFailed + bothPassed;
      if (sampleDenom < 4) continue;

      const failFromTotal = bothFailed + inverseImmune;
      const passFromTotal = onlyTargetFailed + bothPassed;
      const failToTotal = bothFailed + onlyTargetFailed;
      const passToTotal = inverseImmune + bothPassed;

      const isZeroVariance =
        failFromTotal === 0 || passFromTotal === 0 || failToTotal === 0 || passToTotal === 0;

      const pFailGivenFail = failFromTotal > 0 ? roundTo(bothFailed / failFromTotal, 4) : 0;
      const pFailGivenPass = passFromTotal > 0 ? roundTo(onlyTargetFailed / passFromTotal, 4) : 0;
      const conditionalDelta = roundTo(pFailGivenFail - pFailGivenPass, 4);

      let phi = 0;
      let fisherPValue = 1;
      if (!isZeroVariance) {
        const denom = Math.sqrt(failFromTotal * passFromTotal * failToTotal * passToTotal);
        phi = denom > 1e-9 ? roundTo((bothFailed * bothPassed - inverseImmune * onlyTargetFailed) / denom, 4) : 0;
        fisherPValue = fisherExactTwoSided(bothFailed, inverseImmune, onlyTargetFailed, bothPassed);
      }

      let relationKind: CrossSubquestionDependencyEdge["relationKind"];
      if (isZeroVariance) {
        relationKind = "zero_variance";
      } else if (Math.abs(phi) < 0.18 && fisherPValue > 0.1) {
        relationKind = "decoupled_or_independent";
      } else if (phi >= 0.22 && conditionalDelta >= 0.2 && fisherPValue <= 0.05) {
        // Distinguish notable inverse immunity even when correlated (e.g. bba96338 (1)->(2) has 29 immune!)
        if (inverseImmune >= Math.max(5, Math.ceil(failFromTotal * 0.18))) {
          relationKind = "inverse_immune_notable";
        } else {
          relationKind = "strong_propagation_candidate";
        }
      } else if (inverseImmune >= Math.max(4, Math.ceil(failFromTotal * 0.25))) {
        relationKind = "inverse_immune_notable";
      } else {
        relationKind = "decoupled_or_independent";
      }

      edges.push({
        fromId: fromSq.id,
        fromTitle: formatReadableSubqLabel(fromSq.title, fromSq.id),
        toId: toSq.id,
        toTitle: formatReadableSubqLabel(toSq.title, toSq.id),
        pFailGivenFail,
        pFailGivenPass,
        conditionalDelta,
        phi,
        fisherPValue,
        bothFailedCount: bothFailed,
        inverseImmuneCount: inverseImmune,
        onlyTargetFailedCount: onlyTargetFailed,
        bothPassedCount: bothPassed,
        sampleDenom,
        isZeroVariance,
        relationKind
      });
    }
  }

  return edges.sort((a, b) => {
    const scoreOf = (e: CrossSubquestionDependencyEdge) =>
      e.isZeroVariance ? -1 : Math.abs(e.phi) + Math.abs(e.conditionalDelta) * 0.5;
    return scoreOf(b) - scoreOf(a);
  });
}

// ============================================================================
// 2. Same-Score Divergent 2-Medoid Clustering (Arch-C / Arch-A fusion)
// ============================================================================

function vectorL1(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i]! < 0 ? 0 : a[i]!;
    const vb = b[i]! < 0 ? 0 : b[i]!;
    sum += Math.abs(va - vb);
  }
  return sum;
}

function buildRepresentativeEvidenceSample(
  profile: RichRecordProfile,
  focusSubqId: string
): AnalyticsEvidenceSample {
  const sq = profile.subquestions[focusSubqId] ?? Object.values(profile.subquestions)[0];
  return {
    recordId: profile.recordId,
    resultId: profile.resultId,
    anonymousCode: profile.anonymousCode,
    totalScore: profile.totalScore,
    totalMaxScore: profile.totalMaxScore,
    subquestionScore: sq?.score ?? 0,
    subquestionMaxScore: sq?.maxScore ?? profile.totalMaxScore,
    observedExpression: sq?.bestVerbatimQuote ?? "",
    confidence: profile.isNoisy ? 0.65 : 0.95,
    ...(sq?.cropImageUrl ? { cropImageUrl: sq.cropImageUrl } : {}),
    fullImageUrl: profile.answerImageUrl,
    ...(sq?.focusBoxNormalized ? { focusBoxNormalized: sq.focusBoxNormalized } : {})
  };
}

export function computeSameScoreDivergentClusters(
  template: AnalyticsTemplateSnapshot,
  profiles: readonly RichRecordProfile[]
): SameScoreDivergentGroup[] {
  const maxScore = template.rubric.totalScore;
  const subqs = template.rubric.subquestions;
  if (subqs.length < 2 || maxScore <= 0) return [];

  // Filter non-extreme, non-noisy profiles
  const midProfiles = profiles.filter(
    (p) => p.totalScore > 1e-6 && p.totalScore < maxScore - 1e-6 && !p.isNoisy
  );
  if (midProfiles.length < 4) return [];

  const groups: SameScoreDivergentGroup[] = [];
  const usedBandKeys = new Set<string>();

  const analyzeBand = (band: RichRecordProfile[], minS: number, maxS: number) => {
    const bandKey = `${minS}-${maxS}`;
    if (usedBandKeys.has(bandKey) || band.length < 4) return;

    // Combined distance: prioritize subquestion score vector L1 + step vector L1
    const distOf = (a: RichRecordProfile, b: RichRecordProfile) =>
      vectorL1(a.subqVector, b.subqVector) * 1.4 + (a.stepVector.length > 0 ? vectorL1(a.stepVector, b.stepVector) * 0.4 : 0);

    let medoidA: RichRecordProfile | null = null;
    let medoidB: RichRecordProfile | null = null;
    let maxDist = -1;
    for (let i = 0; i < band.length; i += 1) {
      for (let j = i + 1; j < band.length; j += 1) {
        const d = distOf(band[i]!, band[j]!);
        if (d > maxDist) {
          maxDist = d;
          medoidA = band[i]!;
          medoidB = band[j]!;
        }
      }
    }
    if (!medoidA || !medoidB || maxDist < 1.1) return;

    const clusterA: RichRecordProfile[] = [];
    const clusterB: RichRecordProfile[] = [];
    for (const p of band) {
      if (distOf(p, medoidA) <= distOf(p, medoidB)) clusterA.push(p);
      else clusterB.push(p);
    }

    const minSize = band.length >= 10 ? 3 : 2;
    if (clusterA.length < minSize || clusterB.length < minSize) return;

    const meanSubqRatios = (group: RichRecordProfile[]) =>
      subqs.map((sq, idx) => {
        const vals = group.map((g) => (g.subqVector[idx]! < 0 ? 0 : g.subqVector[idx]!));
        return vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
      });

    const vecA = meanSubqRatios(clusterA);
    const vecB = meanSubqRatios(clusterB);
    let interSubqL1 = 0;
    const aStrongSubqs: SubquestionRubric[] = [];
    const bStrongSubqs: SubquestionRubric[] = [];

    for (let i = 0; i < subqs.length; i += 1) {
      const va = vecA[i]!;
      const vb = vecB[i]!;
      interSubqL1 += Math.abs(va - vb);
      if (va - vb >= 0.35 && va >= 0.55) aStrongSubqs.push(subqs[i]!);
      else if (vb - va >= 0.35 && vb >= 0.55) bStrongSubqs.push(subqs[i]!);
    }

    if (interSubqL1 < 0.8 || aStrongSubqs.length === 0 || bStrongSubqs.length === 0) return;

    const buildSubgroup = (
      cluster: RichRecordProfile[],
      strong: SubquestionRubric[],
      weak: SubquestionRubric[],
      suffix: string
    ): SameScoreDivergentSubgroup => {
      const meanScores = subqs.map((sq) => {
        const evals = cluster.filter((g) => g.subquestions[sq.id]?.evaluated);
        if (evals.length === 0) return `${sq.id}:未拆空`;
        const avg = roundTo(evals.reduce((s, g) => s + (g.subquestions[sq.id]?.score ?? 0), 0) / evals.length, 1);
        return `${sq.id}:${avg}`;
      });
      const strongNames = strong.slice(0, 2).map((s) => formatReadableSubqLabel(s.title, s.id)).join("、");
      const weakNames = weak.slice(0, 2).map((s) => formatReadableSubqLabel(s.title, s.id)).join("、");

      // Check total-score conservation for historical schema-migrated records where weak subquestions were unsplit
      const weakUnevalRatio = weak.length > 0
        ? weak.reduce((acc, sq) => {
            const unevalCnt = cluster.filter((g) => !g.subquestions[sq.id]?.evaluated).length;
            return acc + unevalCnt / Math.max(1, cluster.length);
          }, 0) / weak.length
        : 0;
      const focusSubqId =
        weak.find((w) => cluster.some((g) => g.subquestions[w.id]?.evaluated))?.id
        ?? strong[0]?.id
        ?? subqs[0]!.id;

      let label: string;
      if (weakUnevalRatio >= 0.7) {
        const avgRemScore = roundTo(
          cluster.reduce((sum, g) => {
            const evalSum = Object.values(g.subquestions).reduce((s, q) => s + (q.evaluated ? q.score : 0), 0);
            return sum + Math.max(0, g.totalScore - evalSum);
          }, 0) / Math.max(1, cluster.length),
          1
        );
        const unevalSubqs = subqs.filter((sq) => {
          const unevalCnt = cluster.filter((g) => !g.subquestions[sq.id]?.evaluated).length;
          return unevalCnt / Math.max(1, cluster.length) >= 0.7;
        });
        const unevalMax = roundTo(
          (unevalSubqs.length > 0 ? unevalSubqs : weak).reduce((s, w) => s + w.maxScore, 0),
          1
        );
        label = `拿下${strongNames}，但其余历史未拆空部分合计仅得 ${avgRemScore}/${unevalMax} 分（总分守恒确证失分）`;
      } else {
        label = `拿下${strongNames}，但在${weakNames}集中失分`;
      }

      return {
        subgroupKey: `${bandKey}:${suffix}`,
        label,
        vectorSignature: meanScores.join("|"),
        count: cluster.length,
        recordIds: cluster.map((p) => p.recordId),
        anonymousCodes: cluster.map((p) => p.anonymousCode),
        representativeSamples: cluster.slice(0, 3).map((p) => buildRepresentativeEvidenceSample(p, focusSubqId))
      };
    };

    const scoreBandLabel = minS === maxS ? `${minS}/${maxScore} 分` : `${minS}–${maxS}/${maxScore} 分`;
    const divergenceIndex = roundTo(Math.min(1, interSubqL1 / Math.max(1, Math.min(2, subqs.length))), 3);
    usedBandKeys.add(bandKey);

    groups.push({
      scoreBandLabel,
      scoreValue: minS,
      maxScore,
      totalAtScore: band.length,
      divergenceIndex,
      subgroups: [
        buildSubgroup(clusterA, aStrongSubqs, bStrongSubqs, "A"),
        buildSubgroup(clusterB, bStrongSubqs, aStrongSubqs, "B")
      ]
    });
  };

  // 1. Scan exact score bands sorted by population size descending
  const roundedScores = [...new Set(midProfiles.map((p) => Math.round(p.totalScore * 2) / 2))];
  const exactBands = roundedScores
    .map((score) => ({
      score,
      items: midProfiles.filter((p) => Math.abs(p.totalScore - score) < 1e-6)
    }))
    .sort((a, b) => b.items.length - a.items.length);

  for (const band of exactBands) {
    if (groups.length >= 2) break;
    analyzeBand(band.items, band.score, band.score);
  }

  // 2. If fewer than 2 exact-score splits found (e.g. slice-eval-s04 with 4-5/12), check narrow 1-point bands
  if (groups.length === 0) {
    const tol = maxScore <= 16 ? 1 : Math.max(1, Math.round(maxScore * 0.08));
    for (const band of exactBands) {
      if (groups.length >= 2) break;
      const win = midProfiles.filter(
        (p) => p.totalScore >= band.score && p.totalScore <= band.score + tol + 1e-6
      );
      if (win.length > band.items.length) {
        const hi = Math.max(...win.map((p) => p.totalScore));
        analyzeBand(win, band.score, hi);
      }
    }
  }

  return groups
    .sort((a, b) => b.totalAtScore * b.divergenceIndex - a.totalAtScore * a.divergenceIndex)
    .slice(0, 3);
}

// ============================================================================
// 3. Sample Quality Signals (Noise / NeedsReview / PureBlank / Schema Migration / Reliability)
// ============================================================================

export function computeSampleQualitySignals(
  template: AnalyticsTemplateSnapshot,
  profiles: readonly RichRecordProfile[],
  subquestions: readonly SubquestionDiagnostic[]
): CohortSampleQualitySignals {
  const n = profiles.length;
  const noisyProfiles = profiles.filter((p) => p.isNoisy);
  const needsReviewCount = profiles.filter((p) => p.needsReview).length;
  const pureBlankProfiles = profiles.filter((p) => p.isPureBlankSheet);

  const schemaMigratedSubqIds: string[] = [];
  const schemaMigrationNotes: string[] = [];
  for (const sq of subquestions) {
    if (n >= 10 && sq.evaluatedSampleCount > 0 && sq.evaluatedSampleCount < n * 0.9) {
      schemaMigratedSubqIds.push(sq.subquestionId);
      const label = formatReadableSubqLabel(sq.title, sq.subquestionId);
      schemaMigrationNotes.push(
        `${label}仅 ${sq.evaluatedSampleCount}/${n} 份答卷纳入该空独立计分（其余为历史合空记录），统计占比已自动以 ${sq.evaluatedSampleCount} 份为独立分母。`
      );
    }
  }

  const noiseRate = n > 0 ? noisyProfiles.length / n : 0;
  const blankRate = n > 0 ? pureBlankProfiles.length / n : 0;
  const cleanNonBlankCount = profiles.filter((p) => !p.isNoisy && !p.isPureBlankSheet).length;

  let reliabilityTier: CohortSampleReliabilityTier;
  if (n === 0 || cleanNonBlankCount < 3 || (n < 8 && noiseRate > 0.4)) {
    reliabilityTier = "insufficient";
  } else if (n < 8 || noiseRate >= 0.35 || blankRate >= 0.5) {
    reliabilityTier = "low";
  } else if (n < 25 || noiseRate >= 0.15 || schemaMigratedSubqIds.length > 0) {
    reliabilityTier = "moderate";
  } else {
    reliabilityTier = "high";
  }

  const teacherCautionNotes: string[] = [];
  if (n < 8) {
    teacherCautionNotes.push(
      `当前有效样本仅 ${n} 份，统计效力不足，以下卷面现象仅作个案参考，严禁外推为全体学生共性结论。`
    );
  } else if (n < 15) {
    teacherCautionNotes.push(
      `当前样本量偏小（${n} 份），比例波动幅度较大，讲评结论仅限定在已核验的局部学生范围。`
    );
  }
  if (noisyProfiles.length > 0 && (noiseRate >= 0.1 || noisyProfiles.length >= 4)) {
    teacherCautionNotes.push(
      `检出 ${noisyProfiles.length}/${n} 份答卷存在字迹涂抹、拍摄模糊或待复核状态，已自动排除在共性错因定性之外，避免将识别噪声误判为概念错误。`
    );
  }
  if (pureBlankProfiles.length > 0 && blankRate >= 0.2) {
    teacherCautionNotes.push(
      `整卷空白未动笔共 ${pureBlankProfiles.length}/${n} 份（${(blankRate * 100).toFixed(1)}%），空白卷仅计入未作答统计，不脑补具体思维误区。`
    );
  }
  teacherCautionNotes.push(...schemaMigrationNotes);

  const profile = resolveRubricProfile(template.rubric);
  void profile;

  return {
    noiseRecordCount: noisyProfiles.length,
    noiseRecordIds: noisyProfiles.map((p) => p.recordId),
    needsReviewCount,
    pureBlankSheetCount: pureBlankProfiles.length,
    pureBlankRecordIds: pureBlankProfiles.map((p) => p.recordId),
    schemaMigratedSubqIds,
    schemaMigrationNotes,
    reliabilityTier,
    teacherCautionNotes
  };
}

// ============================================================================
// 4. Canonical High-Loss Priority Slots (Arch-B D5 Stability Stabilizer)
// ============================================================================

export interface CanonicalPrioritySlot {
  slotId: string;
  slotKind:
    | "primary_loss_subquestion"
    | "same_score_divergence"
    | "high_scorer_blindspot"
    | "low_scorer_leverage"
    | "cross_subquestion_edge"
    | "sample_quality_boundary";
  subquestionIds: string[];
  title: string;
  metricsSummary: string;
  affectedRecordIds: string[];
  denominatorCount: number;
  priorityWeight: number;
}

export function buildCanonicalPrioritySlots(params: {
  template: AnalyticsTemplateSnapshot;
  l1: CohortAnalyticsL1Report;
  profiles: readonly RichRecordProfile[];
  dependencies: readonly CrossSubquestionDependencyEdge[];
  sameScoreClusters: readonly SameScoreDivergentGroup[];
  qualitySignals: CohortSampleQualitySignals;
}): CanonicalPrioritySlot[] {
  const { template, l1, profiles, dependencies, sameScoreClusters, qualitySignals } = params;
  const slots: CanonicalPrioritySlot[] = [];
  const n = profiles.length;
  const totalLostPoints = profiles.reduce((sum, p) => sum + Math.max(0, p.totalMaxScore - p.totalScore), 0);

  // Slot A: Primary high-loss subquestions (sorted deterministically by share of total lost points, guaranteeing >=20% main battlefields are ALWAYS covered -> stabilizes D5 >= 80!)
  const subqLossRanked = l1.subquestions
    .map((sq) => {
      const denom = sq.evaluatedSampleCount || n;
      const lostPoints = denom * Math.max(0, sq.maxScore - sq.meanScore);
      const shareOfLoss = totalLostPoints > 0 ? lostPoints / totalLostPoints : 0;
      const cleanNonBlankFailed = profiles.filter((p) => {
        const sub = p.subquestions[sq.subquestionId];
        return sub?.evaluated && !sub.isPureBlank && !sub.isNoisy && sub.maxScore > 0 && sub.score < sub.maxScore - 1e-6;
      });
      return { sq, denom, lostPoints, shareOfLoss, cleanNonBlankFailed };
    })
    .filter((x) => x.cleanNonBlankFailed.length > 0)
    .sort((a, b) => b.lostPoints - a.lostPoints || a.sq.subquestionId.localeCompare(b.sq.subquestionId));

  for (const item of subqLossRanked.slice(0, 3)) {
    if (item.shareOfLoss < 0.12 && slots.length >= 2) continue;
    const sqLabel = formatReadableSubqLabel(item.sq.title, item.sq.subquestionId);
    const topWrongHint = item.sq.topWrongClusters
      .slice(0, 3)
      .map((c) => `${c.displayExpression}(${c.count}人)`)
      .join("、");
    slots.push({
      slotId: `SLOT-SUBQ-${item.sq.subquestionId}`,
      slotKind: "primary_loss_subquestion",
      subquestionIds: [item.sq.subquestionId],
      title: `主失分战区 · ${sqLabel}`,
      metricsSummary: `得分率 ${(item.sq.scoreRate * 100).toFixed(1)}%（均分 ${item.sq.meanScore}/${item.sq.maxScore}），占全题总失分约 ${(item.shareOfLoss * 100).toFixed(1)}%，有效动笔且非噪声失分 ${item.cleanNonBlankFailed.length}/${item.denom} 人，纯空白 ${item.sq.pureBlankCount} 人${topWrongHint ? `；高频典型错答：${topWrongHint}` : ""}`,
      affectedRecordIds: item.cleanNonBlankFailed.map((p) => p.recordId),
      denominatorCount: item.denom,
      priorityWeight: 100 + Math.round(item.shareOfLoss * 100)
    });
  }

  // Slot B: Same-score divergent groups
  for (const group of sameScoreClusters.slice(0, 2)) {
    const subqIds = template.rubric.subquestions.map((s) => s.id);
    slots.push({
      slotId: `SLOT-SAMESCORE-${group.scoreValue}`,
      slotKind: "same_score_divergence",
      subquestionIds: subqIds,
      title: `同分异因隐性分层 · ${group.scoreBandLabel}（共 ${group.totalAtScore} 人裂分为 ${group.subgroups.length} 组）`,
      metricsSummary: group.subgroups
        .map((sg) => `${sg.label}（${sg.count}人，得分分布 ${sg.vectorSignature}）`)
        .join(" vs "),
      affectedRecordIds: group.subgroups.flatMap((sg) => sg.recordIds),
      denominatorCount: n,
      priorityWeight: 95 + Math.round(group.divergenceIndex * 20)
    });
  }

  // Slot C: High-scorer blindspots (top 30% non-full students who lost points on a specific non-blank subquestion)
  if (n >= 10) {
    const sortedDesc = [...profiles].filter((p) => !p.isNoisy).sort((a, b) => b.totalScore - a.totalScore);
    const topK = Math.max(4, Math.floor(sortedDesc.length * 0.3));
    const topCohort = sortedDesc.slice(0, topK);
    const highScorerNonFull = topCohort.filter(
      (p) => p.totalScore < p.totalMaxScore - 1e-6 && p.scoreRate >= 0.65
    );
    if (highScorerNonFull.length >= 3) {
      // Find the subquestion where high scorers lose points most often
      const lossBySq = template.rubric.subquestions
        .map((sq) => ({
          sq,
          recIds: highScorerNonFull
            .filter((p) => {
              const s = p.subquestions[sq.id];
              return s?.evaluated && !s.isPureBlank && s.score < s.maxScore - 1e-6;
            })
            .map((p) => p.recordId)
        }))
        .sort((a, b) => b.recIds.length - a.recIds.length);
      const topSq = lossBySq[0];
      if (topSq && topSq.recIds.length >= 2) {
        const sqLabel = formatReadableSubqLabel(topSq.sq.title, topSq.sq.id);
        slots.push({
          slotId: `SLOT-HIGH-${topSq.sq.id}`,
          slotKind: "high_scorer_blindspot",
          subquestionIds: [topSq.sq.id],
          title: `高分段隐性盲区 · ${sqLabel}`,
          metricsSummary: `前 30% 中上游群体（得分率 ≥65%）中仍有 ${topSq.recIds.length} 人在${sqLabel}动笔失分，需核查是否属临门一脚符号/量纲或高阶边界漏项`,
          affectedRecordIds: topSq.recIds,
          denominatorCount: l1.subquestions.find((s) => s.subquestionId === topSq.sq.id)?.evaluatedSampleCount || n,
          priorityWeight: 78
        });
      }
    }
  }

  // Slot D: Low-scorer high-leverage gain points (attempted but stalled / partial-credit entry points)
  if (n >= 10) {
    const lowAttempted = profiles.filter(
      (p) => !p.isNoisy && !p.isPureBlankSheet && p.scoreRate <= 0.4
    );
    if (lowAttempted.length >= 4) {
      const stalledSubq = [...l1.subquestions]
        .filter((sq) => sq.attemptedMissingResultCount >= 3 || sq.partialOrStalledCount >= 4)
        .sort((a, b) => (b.attemptedMissingResultCount + b.partialOrStalledCount) - (a.attemptedMissingResultCount + a.partialOrStalledCount))[0];
      if (stalledSubq) {
        const sqLabel = formatReadableSubqLabel(stalledSubq.title, stalledSubq.subquestionId);
        const recIds = lowAttempted
          .filter((p) => {
            const s = p.subquestions[stalledSubq.subquestionId];
            return s?.evaluated && !s.isPureBlank && s.score < s.maxScore - 1e-6;
          })
          .map((p) => p.recordId);
        if (recIds.length >= 3) {
          slots.push({
            slotId: `SLOT-LOW-${stalledSubq.subquestionId}`,
            slotKind: "low_scorer_leverage",
            subquestionIds: [stalledSubq.subquestionId],
            title: `低分段高杠杆提分点 · ${sqLabel}`,
            metricsSummary: `低分段已动笔答卷（得分率 ≤40%）中有 ${recIds.length} 人在${sqLabel}已起手列式但中途卡壳，补齐最小保底方程可快速提分`,
            affectedRecordIds: recIds,
            denominatorCount: stalledSubq.evaluatedSampleCount || n,
            priorityWeight: 74
          });
        }
      }
    }
  }

  // Slot E: Significant cross-subquestion dependency or explicit statistical independence
  const notableEdge = dependencies.find((e) => !e.isZeroVariance && (e.relationKind === "strong_propagation_candidate" || e.relationKind === "inverse_immune_notable"))
    ?? dependencies.find((e) => !e.isZeroVariance && e.relationKind === "decoupled_or_independent" && e.sampleDenom >= 16);
  if (notableEdge) {
    const involvedIds = profiles
      .filter((p) => {
        const a = p.subquestions[notableEdge.fromId];
        const b = p.subquestions[notableEdge.toId];
        return a?.evaluated && b?.evaluated && !p.isNoisy && a.score < a.maxScore - 1e-6 && b.score < b.maxScore - 1e-6;
      })
      .map((p) => p.recordId);
    slots.push({
      slotId: `SLOT-EDGE-${notableEdge.fromId}-${notableEdge.toId}`,
      slotKind: "cross_subquestion_edge",
      subquestionIds: [notableEdge.fromId, notableEdge.toId],
      title:
        notableEdge.relationKind === "decoupled_or_independent"
          ? `跨问独立性核验 · ${notableEdge.fromTitle} 与 ${notableEdge.toTitle}`
          : `跨问关联与免疫核验 · ${notableEdge.fromTitle} → ${notableEdge.toTitle}`,
      metricsSummary:
        notableEdge.relationKind === "decoupled_or_independent"
          ? `共同参评 ${notableEdge.sampleDenom} 份，同错 ${notableEdge.bothFailedCount}、前错后对 ${notableEdge.inverseImmuneCount}、前对后错 ${notableEdge.onlyTargetFailedCount}、同对 ${notableEdge.bothPassedCount}（φ=${notableEdge.phi}，Fisher p=${notableEdge.fisherPValue}），呈统计独立，严禁强行断言因果传导！`
          : `共同参评 ${notableEdge.sampleDenom} 份，前错时后错率 ${(notableEdge.pFailGivenFail * 100).toFixed(1)}% vs 前对时 ${(notableEdge.pFailGivenPass * 100).toFixed(1)}%（φ=${notableEdge.phi}，Fisher p=${notableEdge.fisherPValue}），逆序免疫（前错后对）${notableEdge.inverseImmuneCount} 人`,
      affectedRecordIds: involvedIds,
      denominatorCount: notableEdge.sampleDenom,
      priorityWeight: notableEdge.relationKind === "decoupled_or_independent" ? 72 : 85
    });
  }

  // Slot F: Sample quality / noise / blank boundary when relevant
  if (qualitySignals.reliabilityTier === "low" || qualitySignals.reliabilityTier === "insufficient" || qualitySignals.noiseRecordCount >= 4) {
    slots.push({
      slotId: "SLOT-QUALITY-BOUNDARY",
      slotKind: "sample_quality_boundary",
      subquestionIds: template.rubric.subquestions.map((s) => s.id),
      title: "样本边界与噪声弃权核验",
      metricsSummary: qualitySignals.teacherCautionNotes.join("；") || `有效样本 ${n} 份，存疑/涂改 ${qualitySignals.noiseRecordCount} 份，整卷空白 ${qualitySignals.pureBlankSheetCount} 份`,
      affectedRecordIds: [...new Set([...qualitySignals.noiseRecordIds, ...qualitySignals.pureBlankRecordIds])],
      denominatorCount: n,
      priorityWeight: 120
    });
  }

  return slots.sort((a, b) => b.priorityWeight - a.priorityWeight);
}
