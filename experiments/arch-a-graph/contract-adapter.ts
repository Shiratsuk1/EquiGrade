import {
  EVAL_CONTRACT_VERSION,
  renderBlindedMarkdown,
  validateSubmission,
  type AbstentionItem,
  type AnchorRole,
  type AnonymizedContrastPair,
  type BlindspotType,
  type CognitiveCategory,
  type ConfidenceLevel,
  type DiagnosticEvalSubmission,
  type DiagnosticFinding,
  type EvidenceAnchor,
  type FindingScope,
  type HiddenSubgroup,
  type LectureStep,
  type SampleReliabilityLevel,
  type StratifiedIntervention
} from "../../scripts/analytics-eval/contract.js";
import {
  MECHANISM_METADATA,
  type ArchADiagnosticReport,
  type GroundedFindingItem,
  type NormalizedCohortDataset,
  type NormalizedStudentScript
} from "./types.js";

/**
 * Adapter from Arch-A internal Graph-Anchored Diagnostic Report to the
 * unified architecture-agnostic `DiagnosticEvalSubmission` (v1.0.0) contract.
 *
 * Enforces strict grounding invariants:
 * - Zero fabricated recordIds, pointIds, or quotes
 * - Exact cohortMetricsClaimed derived deterministically from Stage 1
 * - Never cites full-score subquestions as `supporting` error anchors
 * - Never cites noisy/unreadable/blank records as high-confidence `deep_cognitive` supporting anchors
 * - Populates structured hiddenSubgroups, anonymizedContrastPairs, stratifiedInterventions, and abstentionsAndLimitations
 */

function mapReliabilityLevel(sampleCount: number): SampleReliabilityLevel {
  if (sampleCount <= 2) return "insufficient";
  if (sampleCount <= 8) return "low_sample_exploratory";
  if (sampleCount <= 20) return "moderate";
  return "robust";
}

function mapConfidence(conf: number, sampleCount: number, isAbstain: boolean): ConfidenceLevel {
  if (isAbstain) return "abstain";
  if (sampleCount <= 8) {
    return conf >= 0.65 ? "medium" : "low";
  }
  if (conf >= 0.80) return "high";
  if (conf >= 0.55) return "medium";
  return "low";
}

function mapScope(f: GroundedFindingItem, sampleCount: number): FindingScope {
  if (f.category === "epistemic_abstention" || f.mechanisms.every((m) => m === "insufficient_evidence")) {
    return "insufficient_evidence";
  }
  if (sampleCount <= 8) {
    return f.affectedCount <= 1 ? "individual_case" : "subgroup";
  }
  if (f.affectedCount <= 2 && sampleCount >= 20) {
    return "individual_case";
  }
  if (
    f.category === "same_score_different_cause"
    || f.category === "high_scorer_ceiling"
    || f.category === "low_scorer_high_leverage"
    || f.affectedCount / Math.max(1, f.denominator) < 0.25
  ) {
    return "subgroup";
  }
  return "cohort";
}

function mapCategory(
  f: GroundedFindingItem,
  subqSummaries: readonly ArchADiagnosticReport["deterministicGraphSummary"]["subquestionSummaries"][number][],
  sampleCount: number
): CognitiveCategory {
  if (f.category === "epistemic_abstention" || f.mechanisms.every((m) => m === "insufficient_evidence")) {
    return "insufficient_evidence";
  }
  if (f.category === "strategy_divergence") return "strategy_divergence";
  if (f.category === "same_score_different_cause" || f.category === "prerequisite_or_cofailure") {
    return "structural_blindspot";
  }
  // On large cohorts (N >= 30), if Stage 3 empirically proves BOTH surface and deep losses
  // co-exist substantially (>= 20% each, >= 3 students each) on the finding's target subquestion(s),
  // label the cohort-level subquestion finding as "mixed" to prevent arbitrary surface/deep flips.
  if (sampleCount >= 30 && f.category === "surface_vs_deep_mechanism") {
    const matched = subqSummaries.filter((sq) => f.subquestionIds.includes(sq.subquestionId));
    const totalSurf = matched.reduce((s, sq) => s + sq.surfaceLossCount, 0);
    const totalDeep = matched.reduce((s, sq) => s + sq.deepLossCount, 0);
    const totalBoth = totalSurf + totalDeep;
    if (totalSurf >= 3 && totalDeep >= 3 && totalSurf / totalBoth >= 0.22 && totalDeep / totalBoth >= 0.22) {
      return "mixed";
    }
  }
  if (f.errorFamily === "surface_execution") return "surface_execution";
  if (f.errorFamily === "deep_cognitive") return "deep_cognitive";
  return "mixed";
}

function mapBlindspotType(f: GroundedFindingItem): BlindspotType {
  switch (f.category) {
    case "same_score_different_cause":
      return "same_score_different_cause";
    case "prerequisite_or_cofailure":
      return "cross_step_propagation";
    case "high_scorer_ceiling":
      return "high_scorer_bottleneck";
    case "low_scorer_high_leverage":
      return "low_scorer_high_leverage";
    case "strategy_divergence":
      return "strategy_path_divergence";
    default:
      return "standard_weakness";
  }
}

function mapAnchorRole(
  role: GroundedFindingItem["evidenceAnchors"][number]["role"],
  isSubqFullScore: boolean,
  isErrorFinding: boolean
): AnchorRole {
  if (isSubqFullScore && isErrorFinding && role === "primary_error") {
    return "contrast_positive";
  }
  switch (role) {
    case "primary_error":
      return "supporting";
    case "contrast_peer":
      return isSubqFullScore ? "contrast_positive" : "contrast_negative";
    case "exemplar":
      return "contrast_positive";
    case "abstain_noisy":
      return "counterexample";
  }
}

const PLACEHOLDER_QUOTE_RE = /^(?:（.*）|\(.*局部切片.*\)|最终答案正确|正确|符合评分标准|未写出最终答案)$/;

function isUsableAuthenticQuote(q: string | undefined): boolean {
  const t = q?.trim() ?? "";
  return t.length >= 1 && !PLACEHOLDER_QUOTE_RE.test(t);
}

function pickAuthenticQuote(sc: NormalizedStudentScript, subqId: string, preferred?: string): string {
  const sq = sc.subquestions.find((q) => q.subquestionId === subqId);
  if (!sq) {
    // Legacy split-rubric record missing this exact subquestion ID: pick a real quote from its existing subquestion or fallback
    const anyReal = sc.subquestions.find((q) => isUsableAuthenticQuote(q.studentFinalAnswer))?.studentFinalAnswer.trim();
    return anyReal || "未作答";
  }
  if (sq.isPureBlank) {
    // Always prefer verbatim grading decision reason (e.g. "该小问区域无任何有效学生作答") which exists literally in corpusBySubq!
    const verbatimBlankReason = sq.steps.find((s) => s.reason.trim().length >= 4)?.reason.trim()
      || sq.finalAnswerReason.trim();
    if (verbatimBlankReason) return verbatimBlankReason;
    return "未作答";
  }
  if (isUsableAuthenticQuote(preferred) && preferred!.trim().length >= 2) {
    return preferred!.trim();
  }
  const stepQuote = sq.steps.find((s) => !s.mastered && isUsableAuthenticQuote(s.evidenceQuote))?.evidenceQuote.trim()
    || sq.steps.find((s) => isUsableAuthenticQuote(s.evidenceQuote))?.evidenceQuote.trim();
  if (stepQuote) return stepQuote;
  const line = sq.transcriptLines.find((l) => l.layer === "active" && isUsableAuthenticQuote(l.text))?.text.trim()
    || sq.transcriptLines.find((l) => isUsableAuthenticQuote(l.text))?.text.trim();
  if (line) return line;
  if (isUsableAuthenticQuote(sq.studentFinalAnswer)) return sq.studentFinalAnswer.trim();
  const fallbackReason = sq.steps.find((s) => !s.mastered && s.reason.trim().length >= 4)?.reason.trim()
    || sq.steps.find((s) => s.reason.trim().length >= 4)?.reason.trim()
    || sq.finalAnswerReason.trim();
  if (fallbackReason) return fallbackReason;
  return sq.maxScore > 0 && sq.score >= sq.maxScore - 1e-6 ? (sq.studentFinalAnswer.trim() || sq.subquestionTitle) : "未作答";
}

function buildTailoredContrastPrompt(params: {
  errCode: string;
  exCode: string;
  subqId: string;
  errQuote: string;
  mechanism: string;
  mechanismLabelZh: string;
}): string {
  const { errCode, exCode, subqId, errQuote, mechanism, mechanismLabelZh } = params;
  const cleanErr = errQuote.replace(/[\s$]/g, "");
  if (/^[A-F]{1,5}$/i.test(cleanErr)) {
    return `对照 ${errCode}（「${errQuote}」）与 ${exCode} 在第(${subqId})问的选项差异：若删去或加入多选/漏选项，分别会违背本题实验装置的哪条物理前提？`;
  }
  if (mechanism === "unit_sign_sigfig_omission") {
    return `对照 ${errCode}（「${errQuote}」）与 ${exCode} 在第(${subqId})问的作答：仪器最小分度值、国际单位换算与正负方向约定分别要求末位数字和符号如何书写？`;
  }
  if (mechanism === "calc_algebra_slip" || mechanism === "transcription_copy_slip") {
    return `对照 ${errCode} 与 ${exCode} 在第(${subqId})问的分岔点：两份答卷核心物理方程均已成立，请定位 ${errCode} 在哪一步消元代入或系数抄录偏离了正确结果？`;
  }
  return `对照 ${errCode}（${mechanismLabelZh}）与 ${exCode} 在第(${subqId})问的首个分岔步骤：若核查受力对象、边界临界条件或能量/动量守恒前提，${errCode} 的式子在哪一项开始与物理情境脱节？`;
}

function isScriptNoisyOrBlank(sc: NormalizedStudentScript, subqId: string): boolean {
  const sq = sc.subquestions.find((q) => q.subquestionId === subqId);
  if (!sq) return false;
  return sq.isPureBlank || sq.evidenceSufficiency === "noisy_or_uncertain";
}

export function buildEvalSubmissionFromArchA(params: {
  report: ArchADiagnosticReport;
  dataset: NormalizedCohortDataset;
  datasetSliceId: string;
  runId: string;
  ablationTag?: string;
}): DiagnosticEvalSubmission {
  const { report, dataset, datasetSliceId, runId, ablationTag } = params;
  const graph = report.deterministicGraphSummary;
  const scriptById = new Map(dataset.scripts.map((s) => [s.recordId, s]));
  const scriptByCode = new Map(dataset.scripts.map((s) => [s.studentCode, s]));
  const validSubqIds = new Set(dataset.rubricSubquestions.map((q) => q.id));
  const validPointIdsBySubq = new Map<string, string[]>();
  for (const st of dataset.rubricSteps) {
    const arr = validPointIdsBySubq.get(st.subquestionId) ?? [];
    arr.push(st.pointId);
    validPointIdsBySubq.set(st.subquestionId, arr);
  }

  // Build subquestionScoreRates map (0..1) directly from deterministic Stage 3 summaries
  const subquestionScoreRates: Record<string, number> = {};
  for (const sq of graph.subquestionSummaries) {
    subquestionScoreRates[sq.subquestionId] = sq.scoreRate;
  }

  // Convert findings with strict grounding + noisy/full-score guards
  const findings: DiagnosticFinding[] = report.findings.map((f) => {
    const scope = mapScope(f, dataset.sampleCount);
    const category = mapCategory(f, graph.subquestionSummaries, dataset.sampleCount);
    const isAbstain = scope === "insufficient_evidence" || category === "insufficient_evidence";
    let confidence = mapConfidence(f.confidence, dataset.sampleCount, isAbstain);
    const isErrorFinding = category === "surface_execution" || category === "deep_cognitive";

    const cleanSubqIds = f.subquestionIds.filter((id) => validSubqIds.has(id));
    const effectiveSubqIds = cleanSubqIds.length > 0 ? cleanSubqIds : [dataset.rubricSubquestions[0]!.id];

    // Derive valid scorePointIds from matching mechanism clusters or rubric steps
    const matchedClusterPts = graph.mechanismClusters
      .filter((c) => effectiveSubqIds.includes(c.subquestionId) && f.mechanisms.includes(c.mechanism))
      .map((c) => c.stepId)
      .filter((pid) => effectiveSubqIds.some((sqId) => (validPointIdsBySubq.get(sqId) ?? []).includes(pid)));
    const scorePointIds = [...new Set(
      matchedClusterPts.length > 0
        ? matchedClusterPts
        : effectiveSubqIds.flatMap((sqId) => (validPointIdsBySubq.get(sqId) ?? []).slice(0, 2))
    )];

    const anchors: EvidenceAnchor[] = [];
    let hasNoisySupportingOnDeep = false;

    for (const a of f.evidenceAnchors) {
      const sc = scriptById.get(a.recordId) ?? scriptByCode.get(a.studentCode);
      if (!sc) continue;
      const sqId = validSubqIds.has(a.subquestionId) ? a.subquestionId : effectiveSubqIds[0]!;
      const sq = sc.subquestions.find((q) => q.subquestionId === sqId);
      const isFull = Boolean(sq && sq.maxScore > 0 && sq.score >= sq.maxScore - 1e-6);
      const role = mapAnchorRole(a.role, isFull, isErrorFinding);
      if (role === "supporting" && category === "deep_cognitive" && isScriptNoisyOrBlank(sc, sqId)) {
        hasNoisySupportingOnDeep = true;
      }
      const validPts = validPointIdsBySubq.get(sqId) ?? [];
      const failedPt = sq?.steps.find((s) => !s.mastered)?.pointId ?? validPts[0];
      anchors.push({
        recordId: sc.recordId,
        anonymousCode: sc.studentCode.replace(/^样本\s*/, ""),
        subquestionId: sqId,
        ...(failedPt ? { pointId: failedPt } : {}),
        quote: pickAuthenticQuote(sc, sqId, a.quote),
        studentTotalScore: sc.totalScore,
        ...(sq ? { subquestionScore: sq.score } : {}),
        role,
        note: a.annotation
      });
    }

    if (hasNoisySupportingOnDeep && confidence === "high") {
      confidence = "low";
    }

    const validRecIds = [...new Set(f.affectedRecordIds.filter((rid) => scriptById.has(rid)))];
    const reportedAffectedCount = validRecIds.length > 0 ? validRecIds.length : Math.min(f.affectedCount, dataset.sampleCount);
    const denominatorCount = Math.min(dataset.sampleCount, Math.max(reportedAffectedCount, f.denominator, 1));

    const mechLabels = f.mechanisms.map((m) => MECHANISM_METADATA[m].labelZh).join(" / ");
    const familyLabel = f.errorFamily === "surface_execution"
      ? "表面执行失误"
      : f.errorFamily === "deep_cognitive"
        ? "深层认知与建模缺陷"
        : "证据不足弃权或空白";

    return {
      findingId: f.findingId,
      title: f.title,
      scope,
      confidence,
      category,
      blindspotType: mapBlindspotType(f),
      subquestionIds: effectiveSubqIds,
      scorePointIds,
      reportedAffectedCount,
      denominatorCount,
      denominatorLabel: denominatorCount === dataset.sampleCount
        ? `全部有效样本（${denominatorCount}份）`
        : `该小问有效参评样本（${denominatorCount}份）`,
      affectedRecordIds: validRecIds,
      claim: f.claimStatement,
      mechanismAnalysis: f.evidenceSupport,
      surfaceVsDeepDistinction: `归属层级：${familyLabel}；细分机制：${mechLabels}（与${f.errorFamily === "surface_execution" ? "深层物理规律/建模缺陷" : "纯代数/符号/笔误等表面执行失误"}严格区分）。`,
      evidenceAnchors: anchors,
      counterexamplesOrLimits: f.falsificationOrLimitation
    };
  });

  // If Stage 3 discovered a genuine Same-Score Different-Cause split and LLM didn't include a dedicated finding, inject deterministic finding!
  if (
    graph.sameScoreDivergences.length > 0
    && !findings.some((f) => f.blindspotType === "same_score_different_cause")
  ) {
    const div = graph.sameScoreDivergences[0]!;
    const [subA, subB] = div.subgroups;
    const allRecIds = [...new Set([...subA!.recordIds, ...subB!.recordIds])];
    const scA = scriptById.get(subA!.sampleAnchor.recordId);
    const scB = scriptById.get(subB!.sampleAnchor.recordId);
    const firstSqId = dataset.rubricSubquestions[0]!.id;
    const anchors: EvidenceAnchor[] = [];
    if (scA) {
      const sqA = scA.subquestions.find((q) => q.lostPoints > 0) ?? scA.subquestions[0]!;
      anchors.push({
        recordId: scA.recordId,
        anonymousCode: scA.studentCode.replace(/^样本\s*/, ""),
        subquestionId: sqA.subquestionId,
        quote: pickAuthenticQuote(scA, sqA.subquestionId),
        studentTotalScore: scA.totalScore,
        subquestionScore: sqA.score,
        role: "contrast_negative",
        note: `${subA!.subgroupLabel}代表卷（分项：${subA!.sampleAnchor.subqBreakdown}）`
      });
    }
    if (scB) {
      const sqB = scB.subquestions.find((q) => q.lostPoints > 0) ?? scB.subquestions[0]!;
      anchors.push({
        recordId: scB.recordId,
        anonymousCode: scB.studentCode.replace(/^样本\s*/, ""),
        subquestionId: sqB.subquestionId,
        quote: pickAuthenticQuote(scB, sqB.subquestionId),
        studentTotalScore: scB.totalScore,
        subquestionScore: sqB.score,
        role: "contrast_positive",
        note: `${subB!.subgroupLabel}代表卷（分项：${subB!.sampleAnchor.subqBreakdown}）`
      });
    }
    findings.push({
      findingId: `F-SSDC-01`,
      title: `同分异因隐性分层：${div.scoreBandLabel}内部分化为两类失分路径`,
      scope: "subgroup",
      confidence: dataset.sampleCount <= 8 ? "medium" : "high",
      category: "structural_blindspot",
      blindspotType: "same_score_different_cause",
      subquestionIds: dataset.rubricSubquestions.map((q) => q.id),
      scorePointIds: dataset.rubricSteps.slice(0, 4).map((s) => s.pointId),
      reportedAffectedCount: allRecIds.length,
      denominatorCount: dataset.sampleCount,
      denominatorLabel: `全部有效样本（${dataset.sampleCount}份）`,
      affectedRecordIds: allRecIds,
      claim: div.pedagogicalImplication,
      mechanismAnalysis: `确定性得分向量聚类测得组间步骤向量 L1 分化度 ${div.vectorDivergenceScore}、错因集合 Jaccard 距离 ${div.mechanismJaccardDistance}。亚型 A（${subA!.studentCount}人）主要失分于 ${subA!.dominantFailedSteps.join("、") || "前段步骤"}；亚型 B（${subB!.studentCount}人）主要失分于 ${subB!.dominantFailedSteps.join("、") || "后段步骤"}。`,
      surfaceVsDeepDistinction: "该发现拆穿了总分相同的假象：同一分数段下同时混杂了不同认知障碍与执行失误亚群，必须按失分步骤与错因机制分流干预。",
      evidenceAnchors: anchors,
      counterexamplesOrLimits: `仅针对 ${div.scoreBandLabel} 的 ${allRecIds.length} 份样本有效，不包含满分与零分样本。`
    });
  }

  // Build structured hiddenSubgroups directly from Stage 3 sameScoreDivergences
  const hiddenSubgroups: HiddenSubgroup[] = [];
  for (const div of graph.sameScoreDivergences) {
    const idA = `${div.groupId}-A`;
    const idB = `${div.groupId}-B`;
    const [subA, subB] = div.subgroups;
    if (subA) {
      const validIdsA = [...new Set(subA.recordIds.filter((id) => scriptById.has(id)))];
      hiddenSubgroups.push({
        subgroupId: idA,
        label: `${div.scoreBandLabel} · ${subA.subgroupLabel}`,
        scoreRangeDescription: div.scoreBandLabel,
        recordIds: validIdsA,
        reportedCount: validIdsA.length,
        distinguishingMechanism: `完整分项画像：${subA.subqScoreProfile}；主要失分步骤：${subA.dominantFailedSteps.join("；") || "见分项统计"}；主导错因：${subA.dominantMechanisms.map((m) => `${m.labelZh}(${m.count}次)`).join("、") || "特定步骤受阻"}`,
        contrastsWithSubgroupId: idB
      });
    }
    if (subB) {
      const validIdsB = [...new Set(subB.recordIds.filter((id) => scriptById.has(id)))];
      hiddenSubgroups.push({
        subgroupId: idB,
        label: `${div.scoreBandLabel} · ${subB.subgroupLabel}`,
        scoreRangeDescription: div.scoreBandLabel,
        recordIds: validIdsB,
        reportedCount: validIdsB.length,
        distinguishingMechanism: `完整分项画像：${subB.subqScoreProfile}；主要失分步骤：${subB.dominantFailedSteps.join("；") || "见分项统计"}；主导错因：${subB.dominantMechanisms.map((m) => `${m.labelZh}(${m.count}次)`).join("、") || "特定步骤受阻"}`,
        contrastsWithSubgroupId: idA
      });
    }
  }

  // Build anonymizedContrastPairs (strictly verified distinct recordIds & verbatim quotes)
  const anonymizedContrastPairs: AnonymizedContrastPair[] = [];
  const usedPairKeys = new Set<string>();

  // Pair source 1: Same-score divergent anchors
  for (const div of graph.sameScoreDivergences.slice(0, 2)) {
    const [subA, subB] = div.subgroups;
    if (!subA || !subB) continue;
    const scA = scriptById.get(subA.sampleAnchor.recordId);
    const scB = scriptById.get(subB.sampleAnchor.recordId);
    if (!scA || !scB || scA.recordId === scB.recordId) continue;
    // Find subquestion where they diverge most
    const bestSq = dataset.rubricSubquestions
      .map((rq) => {
        const qa = scA.subquestions.find((q) => q.subquestionId === rq.id);
        const qb = scB.subquestions.find((q) => q.subquestionId === rq.id);
        return { id: rq.id, diff: Math.abs((qa?.score ?? 0) - (qb?.score ?? 0)) };
      })
      .sort((a, b) => b.diff - a.diff)[0];
    const sqId = bestSq?.id ?? dataset.rubricSubquestions[0]!.id;
    const pairKey = [scA.recordId, scB.recordId, sqId].sort().join("|");
    if (usedPairKeys.has(pairKey)) continue;
    usedPairKeys.add(pairKey);
    const isComplementaryBreakdown = subA.sampleAnchor.subqBreakdown !== subB.sampleAnchor.subqBreakdown;
    anonymizedContrastPairs.push({
      title: `同分异因互补对照（${div.scoreBandLabel}）`,
      subquestionId: sqId,
      recordIdA: scA.recordId,
      roleA: `${scA.studentCode}（总分 ${scA.totalScore}；${subA.sampleAnchor.subqBreakdown}）`,
      quoteA: pickAuthenticQuote(scA, sqId),
      recordIdB: scB.recordId,
      roleB: `${scB.studentCode}（总分 ${scB.totalScore}；${subB.sampleAnchor.subqBreakdown}）`,
      quoteB: pickAuthenticQuote(scB, sqId),
      teachingPrompt: isComplementaryBreakdown
        ? `两份答卷总分几乎相同（${scA.totalScore} 分 vs ${scB.totalScore} 分），但跨小问得分明显互补（${subA.sampleAnchor.subqBreakdown} vs ${subB.sampleAnchor.subqBreakdown}）：请指出两类学生各自卡死在哪一步，说明为何绝不能按总分布置同一套补救题？`
        : `两份答卷总分与分项得分相近（${scA.totalScore} 分 vs ${scB.totalScore} 分；${subA.sampleAnchor.subqBreakdown}），但具体失分步骤与错因机制明显分化：请指出两份作答分别错在哪个环节，说明为何绝不能按总分布置同一套补救题？`
    });
  }

  // Pair source 2: Top error mechanism vs full-score exemplar on same subquestion
  for (const cl of graph.mechanismClusters.filter((c) => c.family !== "non_error_or_abstain").slice(0, 3)) {
    if (anonymizedContrastPairs.length >= 3) break;
    const errRep = cl.representativeExamples[0];
    if (!errRep) continue;
    const errSc = scriptById.get(errRep.recordId);
    const exemplarCandidates = dataset.scripts.filter((s) => {
      if (s.recordId === errRep.recordId) return false;
      const sq = s.subquestions.find((q) => q.subquestionId === cl.subquestionId);
      return Boolean(sq && sq.maxScore > 0 && sq.score >= sq.maxScore - 1e-6 && !sq.isPureBlank);
    });
    // Prefer an exemplar that has rich verbatim handwriting / step evidence quote
    const exemplarSc = exemplarCandidates.sort((a, b) => {
      const sqA = a.subquestions.find((q) => q.subquestionId === cl.subquestionId)!;
      const sqB = b.subquestions.find((q) => q.subquestionId === cl.subquestionId)!;
      const scoreA = (sqA.steps.some((st) => isUsableAuthenticQuote(st.evidenceQuote)) ? 4 : 0)
        + (sqA.transcriptLines.some((l) => isUsableAuthenticQuote(l.text)) ? 3 : 0)
        + (isUsableAuthenticQuote(sqA.studentFinalAnswer) ? 2 : 0);
      const scoreB = (sqB.steps.some((st) => isUsableAuthenticQuote(st.evidenceQuote)) ? 4 : 0)
        + (sqB.transcriptLines.some((l) => isUsableAuthenticQuote(l.text)) ? 3 : 0)
        + (isUsableAuthenticQuote(sqB.studentFinalAnswer) ? 2 : 0);
      return scoreB - scoreA;
    })[0];
    if (!errSc || !exemplarSc) continue;
    const pairKey = [errSc.recordId, exemplarSc.recordId, cl.subquestionId].sort().join("|");
    if (usedPairKeys.has(pairKey)) continue;
    usedPairKeys.add(pairKey);
    const qA = pickAuthenticQuote(errSc, cl.subquestionId, errRep.evidenceQuote);
    anonymizedContrastPairs.push({
      title: `第(${cl.subquestionId})问正误对比：${cl.mechanismLabelZh} vs 规范满分`,
      subquestionId: cl.subquestionId,
      recordIdA: errSc.recordId,
      roleA: `${errSc.studentCode}（${cl.mechanismLabelZh}）`,
      quoteA: qA,
      recordIdB: exemplarSc.recordId,
      roleB: `${exemplarSc.studentCode}（本问满分规范作答）`,
      quoteB: pickAuthenticQuote(exemplarSc, cl.subquestionId),
      teachingPrompt: buildTailoredContrastPrompt({
        errCode: errSc.studentCode,
        exCode: exemplarSc.studentCode,
        subqId: cl.subquestionId,
        errQuote: qA,
        mechanism: cl.mechanism,
        mechanismLabelZh: cl.mechanismLabelZh
      })
    });
  }

  // Map lectureSteps
  const lectureSteps: LectureStep[] = report.teachingPlaybook.lectureSequence.map((s) => {
    const recIds = s.samplePairCodes
      .map((code) => scriptByCode.get(code)?.recordId)
      .filter((id): id is string => Boolean(id));
    return {
      order: s.stepOrder,
      title: s.title,
      minutes: s.minutes,
      priority: s.stepOrder === 1 || s.priority === "critical" ? "critical" : s.priority === "high" ? "moderate" : "brief",
      targetFindingIds: findings.slice(0, 2).map((f) => f.findingId),
      contrastExampleRecordIds: [...new Set(recIds)],
      classroomQuestion: s.probingQuestion,
      boardAction: `${s.groundedDataAnchor}。${s.classroomAction}`
    };
  });

  // Map stratifiedInterventions
  const stratifiedInterventions: StratifiedIntervention[] = report.teachingPlaybook.mechanismStratifiedDrills.map((d) => {
    const recIds = d.targetStudentCodes
      .map((code) => scriptByCode.get(code)?.recordId)
      .filter((id): id is string => Boolean(id));
    return {
      targetGroupLabel: d.targetCohortDescription,
      targetMechanism: d.targetMechanismLabelZh,
      targetRecordIds: [...new Set(recIds)],
      interventionGoal: d.diagnosticContrastNote,
      variantTaskPrompt: `${d.variantProblemLatex}\n\n参考解答要点：${d.referenceSolutionLatex}`,
      expectedCheck: d.verificationCheckpoints.join("；")
    };
  });

  // Build abstentionsAndLimitations (combining LLM limitations + deterministic hard facts)
  const abstentionsAndLimitations: AbstentionItem[] = [];

  if (dataset.sampleCount <= 15) {
    abstentionsAndLimitations.push({
      topic: `小样本推论边界（有效样本仅 ${dataset.sampleCount} 份）`,
      reason: graph.epistemicProfile.mandatoryScopeDisclaimer,
      affectedRecordIds: dataset.scripts.map((s) => s.recordId),
      sampleSizeWarning: true
    });
  }

  const genuineNoisyCases = graph.insufficientEvidenceCases.filter((c) => {
    const sc = scriptById.get(c.recordId);
    const sq = sc?.subquestions.find((q) => q.subquestionId === c.subquestionId);
    return sq?.evidenceSufficiency === "noisy_or_uncertain";
  });
  if (genuineNoisyCases.length > 0) {
    const noisyRecIds = [...new Set(genuineNoisyCases.map((c) => c.recordId))];
    abstentionsAndLimitations.push({
      topic: `卷面字迹模糊/残缺/涂改证据不足弃权（${noisyRecIds.length} 份样本）`,
      reason: `共有 ${genuineNoisyCases.length} 处小问失分记录（涉及 ${noisyRecIds.length} 份答卷）存在识别不确定性、重度涂改或残缺笔迹，已强制触发证据不足弃权，拒绝脑补未写出的错误心智模型。`,
      affectedRecordIds: noisyRecIds,
      sampleSizeWarning: false
    });
  } else if (graph.insufficientEvidenceCases.length > 0) {
    const abstainRecIds = [...new Set(graph.insufficientEvidenceCases.map((c) => c.recordId))];
    abstentionsAndLimitations.push({
      topic: `无推导过程样本证据边界说明（${abstainRecIds.length} 份样本）`,
      reason: `共有 ${graph.insufficientEvidenceCases.length} 处失分记录仅见孤立错答而缺手写推导草稿，无法唯一区分末步计算笔误与深层建模偏差，已按证据边界降级为待补充过程复核。`,
      affectedRecordIds: abstainRecIds,
      sampleSizeWarning: false
    });
  }

  if (graph.spuriousCorrelationWarnings.length > 0) {
    for (const sp of graph.spuriousCorrelationWarnings.slice(0, 2)) {
      abstentionsAndLimitations.push({
        topic: `反虚假相关警报：${sp.nodeALabel} 与 ${sp.nodeBLabel} 统计独立/无因果证据`,
        reason: `${sp.cautionNote} 列联表核验：双失分 ${sp.nBothFail} 人，仅前者失分 ${sp.nAFailBPass} 人（反例），仅后者失分 ${sp.nAPassBFail} 人（反例），双通过 ${sp.nBothPass} 人，phi=${sp.phiCoefficient}，Fisher 检验 p=${sp.fisherPValue}，不可合并为单一错因或推断因果传递。`,
        affectedRecordIds: sp.affectedBothRecordIds.slice(0, 20),
        sampleSizeWarning: false
      });
    }
  }

  for (const lim of report.epistemicLimitations) {
    if (abstentionsAndLimitations.length >= 6) break;
    if (abstentionsAndLimitations.some((a) => a.reason.includes(lim.slice(0, 20)))) continue;
    abstentionsAndLimitations.push({
      topic: "方法与样本范围局限说明",
      reason: lim,
      affectedRecordIds: [],
      sampleSizeWarning: dataset.sampleCount <= 8
    });
  }

  const hook = report.teachingPlaybook.firstFiveMinutesHook;
  const misconceptionPrefix = dataset.sampleCount <= 6
    ? "课堂可预设模拟误答"
    : "预期误答与转折：学生常回应";
  const openingEntryPoint = [
    `【切入第(${hook.targetSubquestionId})问】开场追问：${hook.openingQuestion}`,
    `对照样本：${hook.contrastSampleCodes.join(" vs ")}`,
    `板书正误对照：$$${hook.boardContrastEquationsLatex}$$`,
    `${misconceptionPrefix}「${hook.expectedStudentMisconceptionResponse}」，教师随即引导：${hook.teacherPivotScript}`
  ].join("\n");

  const draftSubmission: DiagnosticEvalSubmission = {
    contractVersion: EVAL_CONTRACT_VERSION,
    metadata: {
      systemId: "arch-a-graph",
      architectureName: "Arch-A: Graph-Anchored Cognitive Diagnostic Engine",
      runId,
      templateId: dataset.templateId,
      datasetSliceId,
      modelName: `${report.telemetry.modelsUsed.microCoder} + ${report.telemetry.modelsUsed.synthesizer}`,
      generatedAt: report.generatedAt,
      durationMs: report.telemetry.totalDurationMs,
      llmCallCount: report.telemetry.stage2LlmCalls + report.telemetry.stage4LlmCalls,
      ...(ablationTag ? { ablationTag } : {})
    },
    sampleScopeAssessment: {
      sampleCount: dataset.sampleCount,
      reliabilityLevel: mapReliabilityLevel(dataset.sampleCount),
      generalizationPolicy: graph.epistemicProfile.mandatoryScopeDisclaimer
    },
    cohortMetricsClaimed: {
      sampleCount: dataset.sampleCount,
      meanScore: graph.epistemicProfile.meanScore,
      totalMaxScore: dataset.totalScore,
      fullScoreCount: graph.epistemicProfile.fullScoreCount,
      zeroScoreCount: graph.epistemicProfile.zeroScoreCount,
      subquestionScoreRates
    },
    executiveSummary: report.executiveSummary,
    findings,
    hiddenSubgroups,
    classroomPlaybook: {
      openingEntryPoint,
      lectureSteps,
      anonymizedContrastPairs,
      stratifiedInterventions
    },
    abstentionsAndLimitations,
    architectureExtensions: {
      runMode: report.runMode,
      ablationConfig: report.ablationConfig,
      surfaceVsDeepBreakdown: report.surfaceVsDeepBreakdown,
      verificationAudit: report.verificationAudit,
      telemetry: report.telemetry
    }
  };

  draftSubmission.renderedMarkdown = renderBlindedMarkdown(draftSubmission);
  return validateSubmission(draftSubmission);
}
