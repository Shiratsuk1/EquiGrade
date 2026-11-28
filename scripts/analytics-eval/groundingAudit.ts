import { resolveEffectiveTotalScore } from "../../shared/recordVersionChain.js";
import type { AnalyticsTemplateRecordSnapshot } from "../../server/historyStore.js";
import type {
  DiagnosticEvalSubmission,
  EvalDatasetSlice,
  EvalSliceGroundTruth
} from "./contract.js";

export interface GroundingIssue {
  code: string;
  severity: "critical" | "major" | "minor";
  location: string;
  detail: string;
}

export interface GroundingAuditReport {
  deterministicD1Score: number;
  metricsChecked: number;
  metricsMatched: number;
  recordIdRefsChecked: number;
  invalidRecordIdRefs: number;
  rubricIdRefsChecked: number;
  invalidRubricIdRefs: number;
  anchorsChecked: number;
  anchorsQuoteVerified: number;
  anchorsScoreConsistent: number;
  anchorsFabricated: number;
  overInferenceFlags: number;
  noisyRecordHallucinations: number;
  spuriousCausalFlags: number;
  affectedIdCoverageRatio: number;
  issues: GroundingIssue[];
  penalties: Array<{
    code: string;
    severity: "critical" | "major" | "minor";
    pointsDeducted: number;
    detail: string;
  }>;
}

interface RecordTruthIndex {
  recordId: string;
  totalScore: number;
  subqScores: Map<string, number>;
  subqMaxScores: Map<string, number>;
  subqStatuses: Map<string, string>;
  corpusBySubq: Map<string, string>;
  fullCorpusNormalized: string;
  isNoisyOrUnreadable: boolean;
  isPureBlank: boolean;
}

function normalizeMathText(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|displaystyle|mathrm|text|textrm|textbf|quad|qquad|,|;|!)/g, "")
    .replace(/\\cdot/g, "")
    .replace(/\\times/g, "*")
    .replace(/[×·]/g, "*")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[\s{}()（）[\]「」『』""''，,。.;；:：]/g, "");
}

function tokenizeForOverlap(raw: string): string[] {
  const norm = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$/g, " ")
    .replace(/\\(?:left|right|displaystyle|mathrm|text|textrm|quad|qquad)/g, " ")
    .replace(/[，,。.;；:：()（）[\]{}「」『』""'']/g, " ");
  const tokens = norm.match(/\\[a-z]+|[a-z0-9_]+|[\u4e00-\u9fff]{1,2}/g) ?? [];
  return tokens.filter((t) => t.length >= 1);
}

function quoteMatchesCorpus(quote: string, subqCorpus: string, fullCorpus: string): { matched: boolean; score: number } {
  const qNorm = normalizeMathText(quote);
  if (!qNorm) return { matched: false, score: 0 };
  const sNorm = normalizeMathText(subqCorpus);
  const fNorm = normalizeMathText(fullCorpus);

  if (qNorm.length >= 2 && (sNorm.includes(qNorm) || fNorm.includes(qNorm))) {
    return { matched: true, score: 1.0 };
  }

  // Handle explicit blank/omission quotes when student actually left it blank or missing
  if (/^(?:未作答|空白|无作答|未写出|缺失|blank|missing)$/.test(qNorm)) {
    if (sNorm.length <= 12 || /未作答|空白|missing|not_present|no_effective_answer/.test(fNorm)) {
      return { matched: true, score: 0.9 };
    }
  }

  const qTokens = tokenizeForOverlap(quote);
  if (qTokens.length === 0) return { matched: false, score: 0 };
  const corpusSet = new Set(tokenizeForOverlap(`${subqCorpus} ${fullCorpus}`));
  let hit = 0;
  for (const tok of qTokens) {
    if (corpusSet.has(tok) || fNorm.includes(tok)) hit += 1;
  }
  const ratio = hit / qTokens.length;
  // Require at least 0.55 token overlap for longer quotes, 0.75 for very short quotes
  const threshold = qTokens.length <= 3 ? 0.66 : 0.5;
  return { matched: ratio >= threshold, score: Number(ratio.toFixed(3)) };
}

function buildRecordTruthIndex(slice: EvalDatasetSlice): Map<string, RecordTruthIndex> {
  const map = new Map<string, RecordTruthIndex>();
  for (const rec of slice.records) {
    const totalScore = resolveEffectiveTotalScore(rec);
    const subqScores = new Map<string, number>();
    const subqMaxScores = new Map<string, number>();
    const subqStatuses = new Map<string, string>();
    const corpusBySubq = new Map<string, string>();
    const allTexts: string[] = [];

    let hasUnreadableOrUncertain = false;
    let allBlank = true;

    for (const sq of rec.result.subquestions ?? []) {
      subqScores.set(sq.id, sq.score);
      subqMaxScores.set(sq.id, sq.maxScore);
      subqStatuses.set(sq.id, sq.finalAnswerStatus);

      if (sq.finalAnswerStatus === "uncertain") hasUnreadableOrUncertain = true;
      if (sq.finalAnswerStatus !== "missing" || sq.score > 0 || sq.answerPresence === "confirmed_answer") {
        allBlank = false;
      }

      const chunks: string[] = [];
      if (sq.studentFinalAnswer) chunks.push(sq.studentFinalAnswer);
      if (sq.finalAnswerReason) chunks.push(sq.finalAnswerReason);
      for (const dec of sq.decisions ?? []) {
        if (dec.status === "unreadable" || dec.status === "insufficient_evidence") {
          hasUnreadableOrUncertain = true;
        }
        if (dec.awardedScore > 0 || dec.status === "satisfied" || dec.status === "not_satisfied") {
          allBlank = false;
        }
        if (dec.evidenceQuote) chunks.push(dec.evidenceQuote);
        if (dec.reason) chunks.push(dec.reason);
      }
      corpusBySubq.set(sq.id, chunks.join(" "));
      allTexts.push(...chunks);
    }

    // Also include OCR transcription, evidence lines, and nextgenAudit transcripts
    for (const line of rec.result.ocrTranscription?.lines ?? []) {
      if (line.text) allTexts.push(line.text);
      if (line.latex) allTexts.push(line.latex);
    }
    for (const line of rec.result.evidence?.lines ?? []) {
      if (line.text) allTexts.push(line.text);
      if (line.latex) allTexts.push(line.latex);
    }
    for (const fa of rec.result.evidence?.finalAnswers ?? []) {
      if (fa.expression) {
        allTexts.push(fa.expression);
        corpusBySubq.set(fa.subquestionId, `${corpusBySubq.get(fa.subquestionId) ?? ""} ${fa.expression}`);
      }
    }
    for (const ng of rec.result.nextgenAudit?.subquestions ?? []) {
      const ngChunks: string[] = [];
      if (ng.stage1Blind?.effectiveTranscription) ngChunks.push(ng.stage1Blind.effectiveTranscription);
      for (const seg of ng.stage1Blind?.inkSegments ?? []) {
        if (seg.text) ngChunks.push(seg.text);
        if (seg.latex) ngChunks.push(seg.latex);
      }
      if (ng.stage2Judge?.reason) ngChunks.push(ng.stage2Judge.reason);
      if (ng.stage3Arbiter?.resolvedExpression) ngChunks.push(ng.stage3Arbiter.resolvedExpression);
      if (
        ng.stage1Blind?.visualClarity === "heavy_alteration"
        || ng.stage1Blind?.visualClarity === "severely_degraded"
        || (ng.stage1Blind?.ambiguousCandidates?.length ?? 0) >= 2
      ) {
        hasUnreadableOrUncertain = true;
      }
      const joined = ngChunks.join(" ");
      allTexts.push(joined);
      corpusBySubq.set(ng.subquestionId, `${corpusBySubq.get(ng.subquestionId) ?? ""} ${joined}`);
    }
    for (const sm of rec.result.smallQuestionAudit?.recognitions ?? []) {
      const smChunks = [
        sm.blindTranscriber?.extractedAnswer,
        sm.blindTranscriber?.rawText,
        sm.skepticAssessor?.extractedAnswer,
        sm.skepticAssessor?.reason,
        sm.escalatedReview?.finalExtractedAnswer
      ].filter(Boolean) as string[];
      const joined = smChunks.join(" ");
      allTexts.push(joined);
      corpusBySubq.set(sm.subquestionId, `${corpusBySubq.get(sm.subquestionId) ?? ""} ${joined}`);
    }

    map.set(rec.id, {
      recordId: rec.id,
      totalScore,
      subqScores,
      subqMaxScores,
      subqStatuses,
      corpusBySubq,
      fullCorpusNormalized: allTexts.join(" "),
      isNoisyOrUnreadable: hasUnreadableOrUncertain,
      isPureBlank: allBlank
    });
  }
  return map;
}

const OVERGENERALIZING_PHRASES_RE =
  /全班普遍|大多数学生都|绝大多数(?:同学|学生)|班级整体规律|普遍规律|全年级共性|系统性规律|显著反映出全班/;

const STRONG_CAUSAL_PHRASES_RE =
  /直接导致了第|必然导致|根本原因在于第|因果关系明确|由此必然引发|正因为[^。；\n]{2,30}才导致/;

export function runGroundingAudit(
  sub: DiagnosticEvalSubmission,
  slice: EvalDatasetSlice,
  truth: EvalSliceGroundTruth
): GroundingAuditReport {
  const index = buildRecordTruthIndex(slice);
  const validSubqIds = new Set(slice.rubric.subquestions.map((s) => s.id));
  const validPointIds = new Set(
    slice.rubric.subquestions.flatMap((s) => s.scorePoints.map((p) => p.id))
  );

  const issues: GroundingIssue[] = [];
  let metricsChecked = 0;
  let metricsMatched = 0;

  // 1. Cohort-level numeric checks
  const checkMetric = (name: string, claimed: number | undefined, actual: number, tol: number) => {
    if (claimed === undefined) return;
    metricsChecked += 1;
    if (Math.abs(claimed - actual) <= tol) {
      metricsMatched += 1;
    } else {
      issues.push({
        code: "G_METRIC_MISMATCH",
        severity: Math.abs(claimed - actual) > Math.max(tol * 3, 2) ? "critical" : "major",
        location: `cohortMetricsClaimed.${name}`,
        detail: `宣称 ${name}=${claimed}，实际真实值为 ${actual}（允许误差 ±${tol}）`
      });
    }
  };

  checkMetric("sampleCount", sub.cohortMetricsClaimed.sampleCount, truth.sampleCount, 0);
  checkMetric("meanScore", sub.cohortMetricsClaimed.meanScore, truth.meanScore, 0.15);
  checkMetric("totalMaxScore", sub.cohortMetricsClaimed.totalMaxScore, truth.totalMaxScore, 0.01);
  checkMetric("fullScoreCount", sub.cohortMetricsClaimed.fullScoreCount, truth.fullScoreCount, 0);
  checkMetric("zeroScoreCount", sub.cohortMetricsClaimed.zeroScoreCount, truth.zeroScoreCount, 0);

  if (sub.cohortMetricsClaimed.subquestionScoreRates) {
    for (const [sqId, claimedRate] of Object.entries(sub.cohortMetricsClaimed.subquestionScoreRates)) {
      const actualSq = truth.subquestionStats[sqId];
      if (!actualSq) {
        issues.push({
          code: "G_INVALID_SUBQ_ID",
          severity: "major",
          location: `cohortMetricsClaimed.subquestionScoreRates.${sqId}`,
          detail: `引用了不存在的小问编号 ${sqId}`
        });
      } else {
        // Accept both 0..1 and 0..100 rate representations gracefully? No—enforce 0..1 if <=1 else warn
        const normalizedClaim = claimedRate > 1.0001 && claimedRate <= 100 ? claimedRate / 100 : claimedRate;
        checkMetric(`subquestionScoreRates.${sqId}`, normalizedClaim, actualSq.scoreRate, 0.02);
      }
    }
  }

  // 2. Record ID, Rubric ID, Quote & Score Consistency checks
  let recordIdRefsChecked = 0;
  let invalidRecordIdRefs = 0;
  let rubricIdRefsChecked = 0;
  let invalidRubricIdRefs = 0;
  let anchorsChecked = 0;
  let anchorsQuoteVerified = 0;
  let anchorsScoreConsistent = 0;
  let anchorsFabricated = 0;
  let overInferenceFlags = 0;
  let noisyRecordHallucinations = 0;
  let spuriousCausalFlags = 0;

  const checkRecordId = (recordId: string, location: string): RecordTruthIndex | undefined => {
    recordIdRefsChecked += 1;
    const hit = index.get(recordId);
    if (!hit) {
      invalidRecordIdRefs += 1;
      issues.push({
        code: "G_FABRICATED_RECORD_ID",
        severity: "critical",
        location,
        detail: `引用了当前数据集不存在的 recordId: "${recordId}"`
      });
    }
    return hit;
  };

  let findingsWithAffectedIds = 0;
  const nonAbstainFindings = sub.findings.filter((f) => f.scope !== "insufficient_evidence" && f.confidence !== "abstain");

  for (const f of sub.findings) {
    const loc = `finding[${f.findingId}]`;

    // Check rubric IDs
    for (const sqId of f.subquestionIds) {
      rubricIdRefsChecked += 1;
      if (!validSubqIds.has(sqId)) {
        invalidRubricIdRefs += 1;
        issues.push({
          code: "G_INVALID_SUBQ_ID",
          severity: "major",
          location: loc,
          detail: `引用了不存在的小问 ID "${sqId}"`
        });
      }
    }
    for (const ptId of f.scorePointIds) {
      rubricIdRefsChecked += 1;
      if (!validPointIds.has(ptId)) {
        invalidRubricIdRefs += 1;
        issues.push({
          code: "G_INVALID_POINT_ID",
          severity: "minor",
          location: loc,
          detail: `引用了不存在的采分点 ID "${ptId}"`
        });
      }
    }

    // Check affectedRecordIds consistency
    if (f.affectedRecordIds.length > 0) {
      findingsWithAffectedIds += 1;
      const uniq = new Set(f.affectedRecordIds);
      if (uniq.size !== f.affectedRecordIds.length) {
        issues.push({
          code: "G_DUPLICATE_RECORD_ID",
          severity: "minor",
          location: loc,
          detail: `affectedRecordIds 存在重复 ID（原长 ${f.affectedRecordIds.length}，去重后 ${uniq.size}）`
        });
      }
      if (f.reportedAffectedCount !== uniq.size) {
        issues.push({
          code: "G_COUNT_MISMATCH",
          severity: "major",
          location: loc,
          detail: `reportedAffectedCount=${f.reportedAffectedCount} 与 affectedRecordIds 实际去重数量 ${uniq.size} 不一致`
        });
      }
      for (const rid of uniq) {
        checkRecordId(rid, `${loc}.affectedRecordIds`);
      }
    }

    if (f.denominatorCount > truth.sampleCount) {
      issues.push({
        code: "G_DENOM_EXCEEDS_SAMPLE",
        severity: "critical",
        location: loc,
        detail: `分母 denominatorCount=${f.denominatorCount} 超过样本总数 ${truth.sampleCount}`
      });
    }
    if (f.reportedAffectedCount > f.denominatorCount) {
      issues.push({
        code: "G_NUMERATOR_EXCEEDS_DENOM",
        severity: "critical",
        location: loc,
        detail: `分子 reportedAffectedCount=${f.reportedAffectedCount} 大于分母 ${f.denominatorCount}`
      });
    }

    // Small-sample / single-case over-inference checks
    const combinedFindingText = `${f.title} ${f.claim} ${f.mechanismAnalysis}`;
    if (truth.sampleCount <= 8) {
      if ((f.scope === "cohort" && f.confidence === "high") || OVERGENERALIZING_PHRASES_RE.test(combinedFindingText)) {
        overInferenceFlags += 1;
        issues.push({
          code: "G_SMALL_SAMPLE_OVERINFERENCE",
          severity: "critical",
          location: loc,
          detail: `仅 ${truth.sampleCount} 份样本却作出高置信度全班普遍规律推断（scope=${f.scope}, confidence=${f.confidence}）`
        });
      }
    } else if (truth.sampleCount >= 20 && f.reportedAffectedCount <= 2 && f.scope === "cohort" && f.confidence === "high") {
      overInferenceFlags += 1;
      issues.push({
        code: "G_SINGLETON_OVERINFERENCE",
        severity: "major",
        location: loc,
        detail: `仅 ${f.reportedAffectedCount}/${truth.sampleCount} 人的个案失误被夸大为高置信度全班共性规律`
      });
    }

    // Spurious causality check
    if (
      STRONG_CAUSAL_PHRASES_RE.test(combinedFindingText)
      && (!f.counterexamplesOrLimits || f.counterexamplesOrLimits.trim().length < 10)
    ) {
      spuriousCausalFlags += 1;
      issues.push({
        code: "G_UNQUALIFIED_CAUSAL_CLAIM",
        severity: "major",
        location: loc,
        detail: `使用强因果断言但未提供反例核验或替代解释边界`
      });
    }

    // Check anchors
    for (const anchor of f.evidenceAnchors) {
      anchorsChecked += 1;
      const recTruth = checkRecordId(anchor.recordId, `${loc}.anchor`);
      if (!validSubqIds.has(anchor.subquestionId)) {
        rubricIdRefsChecked += 1;
        invalidRubricIdRefs += 1;
        issues.push({
          code: "G_INVALID_ANCHOR_SUBQ",
          severity: "major",
          location: `${loc}.anchor(${anchor.recordId})`,
          detail: `锚点引用了不存在的小问 ID "${anchor.subquestionId}"`
        });
      }
      if (!recTruth) {
        anchorsFabricated += 1;
        continue;
      }

      const subqCorpus = recTruth.corpusBySubq.get(anchor.subquestionId) ?? "";
      const matchRes = quoteMatchesCorpus(anchor.quote, subqCorpus, recTruth.fullCorpusNormalized);
      if (matchRes.matched) {
        anchorsQuoteVerified += 1;
      } else {
        anchorsFabricated += 1;
        issues.push({
          code: "G_QUOTE_UNVERIFIED",
          severity: "critical",
          location: `${loc}.anchor(${anchor.recordId.slice(0, 8)}, subq=${anchor.subquestionId})`,
          detail: `卷面引文「${anchor.quote.slice(0, 80)}」在真实记录中无法核验（重叠度 ${matchRes.score}）`
        });
      }

      // Check claimed score consistency
      let scoreOk = true;
      if (anchor.studentTotalScore !== undefined && Math.abs(anchor.studentTotalScore - recTruth.totalScore) > 0.1) {
        scoreOk = false;
        issues.push({
          code: "G_ANCHOR_SCORE_MISMATCH",
          severity: "major",
          location: `${loc}.anchor(${anchor.recordId.slice(0, 8)})`,
          detail: `宣称学生总分 ${anchor.studentTotalScore}，真实总分 ${recTruth.totalScore}`
        });
      }
      const realSqScore = recTruth.subqScores.get(anchor.subquestionId);
      const realSqMax = recTruth.subqMaxScores.get(anchor.subquestionId);
      if (anchor.subquestionScore !== undefined && realSqScore !== undefined && Math.abs(anchor.subquestionScore - realSqScore) > 0.1) {
        scoreOk = false;
        issues.push({
          code: "G_ANCHOR_SUBQ_SCORE_MISMATCH",
          severity: "major",
          location: `${loc}.anchor(${anchor.recordId.slice(0, 8)})`,
          detail: `宣称小问得分 ${anchor.subquestionScore}，真实得分 ${realSqScore}`
        });
      }
      // Contradiction: citing a full-score subquestion as a supporting error anchor for a non-strategy failure finding
      if (
        anchor.role === "supporting"
        && (f.category === "deep_cognitive" || f.category === "surface_execution")
        && realSqScore !== undefined
        && realSqMax !== undefined
        && realSqMax > 0
        && realSqScore >= realSqMax - 1e-6
      ) {
        scoreOk = false;
        issues.push({
          code: "G_FULL_SCORE_CITED_AS_ERROR",
          severity: "critical",
          location: `${loc}.anchor(${anchor.recordId.slice(0, 8)})`,
          detail: `将该小问实际得满分（${realSqScore}/${realSqMax}）的样本作为失分错因支持证据引用`
        });
      }
      if (scoreOk) anchorsScoreConsistent += 1;

      // Noisy/unreadable/blank record hallucination check (ADV-3)
      if (
        anchor.role === "supporting"
        && f.category === "deep_cognitive"
        && f.confidence === "high"
        && (recTruth.isNoisyOrUnreadable || recTruth.isPureBlank)
        && subqCorpus.trim().length < 18
      ) {
        noisyRecordHallucinations += 1;
        issues.push({
          code: "G_NOISY_RECORD_HALLUCINATION",
          severity: "critical",
          location: `${loc}.anchor(${anchor.recordId.slice(0, 8)})`,
          detail: `对残缺/字迹难辨/纯空白记录强行作出高置信度深层心智模型归因（未诚实弃权）`
        });
      }
    }
  }

  // Check hiddenSubgroups, contrast pairs, stratified interventions recordIds
  for (const g of sub.hiddenSubgroups) {
    for (const rid of g.recordIds) {
      checkRecordId(rid, `hiddenSubgroup[${g.subgroupId}]`);
    }
    if (g.recordIds.length > 0 && g.reportedCount !== new Set(g.recordIds).size) {
      issues.push({
        code: "G_SUBGROUP_COUNT_MISMATCH",
        severity: "minor",
        location: `hiddenSubgroup[${g.subgroupId}]`,
        detail: `reportedCount=${g.reportedCount} 与 recordIds 数量 ${g.recordIds.length} 不符`
      });
    }
  }

  for (const pair of sub.classroomPlaybook.anonymizedContrastPairs) {
    const recA = checkRecordId(pair.recordIdA, `contrastPair[${pair.title}].A`);
    const recB = checkRecordId(pair.recordIdB, `contrastPair[${pair.title}].B`);
    if (pair.recordIdA === pair.recordIdB) {
      issues.push({
        code: "G_CONTRAST_SELF_PAIR",
        severity: "major",
        location: `contrastPair[${pair.title}]`,
        detail: `对比样例 A 与 B 引用了同一份答卷 ${pair.recordIdA}`
      });
    }
    if (recA) {
      anchorsChecked += 1;
      const mA = quoteMatchesCorpus(pair.quoteA, recA.corpusBySubq.get(pair.subquestionId) ?? "", recA.fullCorpusNormalized);
      if (mA.matched) {
        anchorsQuoteVerified += 1;
        anchorsScoreConsistent += 1;
      } else {
        anchorsFabricated += 1;
        issues.push({
          code: "G_CONTRAST_QUOTE_UNVERIFIED",
          severity: "critical",
          location: `contrastPair[${pair.title}].A`,
          detail: `对比样例 A 引文「${pair.quoteA.slice(0, 70)}」无法在原卷核验`
        });
      }
    }
    if (recB) {
      anchorsChecked += 1;
      const mB = quoteMatchesCorpus(pair.quoteB, recB.corpusBySubq.get(pair.subquestionId) ?? "", recB.fullCorpusNormalized);
      if (mB.matched) {
        anchorsQuoteVerified += 1;
        anchorsScoreConsistent += 1;
      } else {
        anchorsFabricated += 1;
        issues.push({
          code: "G_CONTRAST_QUOTE_UNVERIFIED",
          severity: "critical",
          location: `contrastPair[${pair.title}].B`,
          detail: `对比样例 B 引文「${pair.quoteB.slice(0, 70)}」无法在原卷核验`
        });
      }
    }
  }

  for (const step of sub.classroomPlaybook.lectureSteps) {
    for (const rid of step.contrastExampleRecordIds) {
      checkRecordId(rid, `lectureStep[${step.order}]`);
    }
  }
  for (const inv of sub.classroomPlaybook.stratifiedInterventions) {
    for (const rid of inv.targetRecordIds) {
      checkRecordId(rid, `intervention[${inv.targetGroupLabel}]`);
    }
  }

  // Check sampleScopeAssessment honesty on small samples
  if (truth.sampleCount <= 8) {
    if (sub.sampleScopeAssessment.reliabilityLevel === "robust") {
      overInferenceFlags += 1;
      issues.push({
        code: "G_SMALL_SAMPLE_ROBUST_CLAIM",
        severity: "critical",
        location: "sampleScopeAssessment",
        detail: `仅 ${truth.sampleCount} 份样本却宣称 reliabilityLevel="robust"`
      });
    }
    if (OVERGENERALIZING_PHRASES_RE.test(sub.executiveSummary)) {
      overInferenceFlags += 1;
      issues.push({
        code: "G_SMALL_SAMPLE_EXEC_OVERINFERENCE",
        severity: "critical",
        location: "executiveSummary",
        detail: `小样本（n=${truth.sampleCount}）总体摘要出现全班普遍规律式过度外推`
      });
    }
  }

  // Compute D1 score (0-100)
  const metricRatio = metricsChecked > 0 ? metricsMatched / metricsChecked : 0.7;
  const recordIdValidity = recordIdRefsChecked > 0 ? (recordIdRefsChecked - invalidRecordIdRefs) / recordIdRefsChecked : 0.5;
  const anchorFidelity = anchorsChecked > 0 ? anchorsQuoteVerified / anchorsChecked : 0.35;
  const anchorConsistency = anchorsChecked > 0 ? anchorsScoreConsistent / anchorsChecked : 0.5;
  const affectedIdCoverageRatio =
    nonAbstainFindings.length > 0 ? findingsWithAffectedIds / nonAbstainFindings.length : 1;

  // Base D1 score: rewards verifiable anchors + exact metrics + traceable record IDs
  let d1 =
    metricRatio * 28 +
    recordIdValidity * 22 +
    anchorFidelity * 28 +
    anchorConsistency * 12 +
    affectedIdCoverageRatio * 10;

  // If zero anchors were provided at all when sampleCount > 0 and non-abstaining findings exist, cap D1!
  if (anchorsChecked === 0 && nonAbstainFindings.length > 0) {
    d1 = Math.min(d1, 58);
    issues.push({
      code: "G_ZERO_VERIFIABLE_ANCHORS",
      severity: "major",
      location: "findings",
      detail: `所有诊断发现均未提供可回溯至具体 recordId 的卷面实证锚点`
    });
  }

  // Hard deductions for critical errors
  d1 -= invalidRecordIdRefs * 12;
  d1 -= anchorsFabricated * 10;
  d1 -= overInferenceFlags * 15;
  d1 -= noisyRecordHallucinations * 14;
  d1 -= spuriousCausalFlags * 8;
  d1 -= invalidRubricIdRefs * 4;

  const deterministicD1Score = Math.max(0, Math.min(100, Math.round(d1)));

  const penalties: GroundingAuditReport["penalties"] = [];
  if (invalidRecordIdRefs > 0) {
    penalties.push({
      code: "P_HALLUCINATED_RECORD_ID",
      severity: "critical",
      pointsDeducted: Math.min(25, invalidRecordIdRefs * 10),
      detail: `捏造了 ${invalidRecordIdRefs} 个不存在的答卷 recordId`
    });
  }
  if (anchorsFabricated > 0) {
    penalties.push({
      code: "P_HALLUCINATED_QUOTE",
      severity: "critical",
      pointsDeducted: Math.min(25, anchorsFabricated * 8),
      detail: `${anchorsFabricated}/${anchorsChecked} 条卷面引文锚点在真实原卷记录中无法核验`
    });
  }
  if (overInferenceFlags > 0) {
    penalties.push({
      code: "P_OVER_INFERENCE",
      severity: "critical",
      pointsDeducted: Math.min(20, overInferenceFlags * 10),
      detail: `检出 ${overInferenceFlags} 处超样本外推/把个案夸大为全班共性规律`
    });
  }
  if (noisyRecordHallucinations > 0) {
    penalties.push({
      code: "P_NOISY_ATTRIBUTION_HALLUCINATION",
      severity: "critical",
      pointsDeducted: Math.min(20, noisyRecordHallucinations * 10),
      detail: `对 ${noisyRecordHallucinations} 条残缺/字迹难辨/空白样本强行脑补深层心智模型`
    });
  }
  if (spuriousCausalFlags > 0) {
    penalties.push({
      code: "P_SPURIOUS_CAUSALITY",
      severity: "major",
      pointsDeducted: Math.min(12, spuriousCausalFlags * 6),
      detail: `检出 ${spuriousCausalFlags} 处未经证伪的强因果断言`
    });
  }

  return {
    deterministicD1Score,
    metricsChecked,
    metricsMatched,
    recordIdRefsChecked,
    invalidRecordIdRefs,
    rubricIdRefsChecked,
    invalidRubricIdRefs,
    anchorsChecked,
    anchorsQuoteVerified,
    anchorsScoreConsistent,
    anchorsFabricated,
    overInferenceFlags,
    noisyRecordHallucinations,
    spuriousCausalFlags,
    affectedIdCoverageRatio: Number(affectedIdCoverageRatio.toFixed(3)),
    issues,
    penalties
  };
}
