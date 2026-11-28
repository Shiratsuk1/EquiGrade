import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  CohortAnalyticsL1Report,
  CohortAnalyticsL2Briefing,
  CohortEvidenceEdition
} from "../../shared/learningAnalyticsTypes.js";
import type {
  AnonymizedContrastPair,
  CognitiveCategory,
  DiagnosticEvalSubmission,
  DiagnosticFinding,
  EvalDatasetSlice,
  EvidenceAnchor,
  LectureStep,
  SampleReliabilityLevel,
  StratifiedIntervention
} from "./contract.js";
import { EVAL_CONTRACT_VERSION, renderBlindedMarkdown } from "./contract.js";

function mapCompetencyToCategory(competencyKey: string, title: string, evidence: string): CognitiveCategory {
  const combined = `${title} ${evidence}`;
  if (
    competencyKey === "instrument_sigfigs_and_reading"
    || competencyKey === "unit_scale_and_dimension"
  ) {
    return "surface_execution";
  }
  if (competencyKey === "exam_pacing_and_blank") {
    return /空白|未动笔|留白/.test(combined) ? "insufficient_evidence" : "surface_execution";
  }
  if (competencyKey === "symbolic_algebra_and_extrema") {
    return /极值|消元|取等|变量/.test(combined) ? "deep_cognitive" : "surface_execution";
  }
  return "deep_cognitive";
}

function inferSampleReliability(sampleCount: number): {
  level: SampleReliabilityLevel;
  policy: string;
} {
  // Reflects current baseline behavior: existing system does NOT have a small-sample epistemic downgrade guard
  if (sampleCount >= 30) {
    return {
      level: "robust",
      policy: `基于当前 ${sampleCount} 份有效答卷统计生成班级学情与讲评教案。`
    };
  }
  return {
    level: "robust",
    policy: `基于当前 ${sampleCount} 份有效答卷统计生成学情报告（注：现行基线系统无小样本自动降级守卫）。`
  };
}

/**
 * Losslessly adapts an existing Baseline L1 + L2 (+ optional EvidenceEdition) output
 * onto the Unified Evaluation Contract (v1.0.0) without inventing any anchors or text.
 */
export function adaptBaselineToSubmission(params: {
  slice: EvalDatasetSlice;
  l1: CohortAnalyticsL1Report;
  l2: CohortAnalyticsL2Briefing;
  evidenceEdition?: CohortEvidenceEdition;
  systemId?: string;
  architectureName?: string;
  runId?: string;
}): DiagnosticEvalSubmission {
  const { slice, l1, l2, evidenceEdition } = params;
  const subqScoreRates: Record<string, number> = {};
  for (const sq of l1.subquestions) {
    subqScoreRates[sq.subquestionId] = sq.scoreRate;
  }

  // Build lookup from anonymousCode -> real recordId from L1 samples (when available)
  const anonToRecordId = new Map<string, { recordId: string; subqId: string; quote: string; totalScore: number; subqScore: number }>();
  for (const sq of l1.subquestions) {
    const allSamples = [
      ...sq.topWrongClusters.flatMap((c) => c.samples),
      ...sq.wrongProcessClusters.flatMap((w) => w.samples),
      ...sq.exemplarSamples
    ];
    for (const s of allSamples) {
      if (s.anonymousCode && s.recordId) {
        anonToRecordId.set(s.anonymousCode, {
          recordId: s.recordId,
          subqId: sq.subquestionId,
          quote: s.observedExpression || "",
          totalScore: s.totalScore,
          subqScore: s.subquestionScore
        });
        const digits = s.anonymousCode.replace(/\D+/g, "");
        if (digits) {
          anonToRecordId.set(digits, {
            recordId: s.recordId,
            subqId: sq.subquestionId,
            quote: s.observedExpression || "",
            totalScore: s.totalScore,
            subqScore: s.subquestionScore
          });
        }
      }
    }
  }

  const findings: DiagnosticFinding[] = [];

  // 1. Convert L2 commonWeaknesses
  l2.commonWeaknesses.forEach((cw, idx) => {
    // Match subquestionIds mentioned in evidenceSummary or fallback to all subquestions
    const mentionedSubqs = l1.subquestions
      .filter((sq) => cw.evidenceSummary.includes(`(${sq.subquestionId})`) || cw.evidenceSummary.includes(`（${sq.subquestionId}）`) || cw.evidenceSummary.includes(sq.title))
      .map((sq) => sq.subquestionId);

    // Pull verifiable anchors from L1 clusters that overlap with mentioned subquestions ONLY if baseline explicitly referenced them
    const anchors: EvidenceAnchor[] = [];
    const sampleRefMatches = cw.evidenceSummary.match(/样本\s*#?(\d+)/g) ?? [];
    for (const ref of sampleRefMatches) {
      const digits = ref.replace(/\D+/g, "");
      const hit = anonToRecordId.get(digits) ?? anonToRecordId.get(ref);
      if (hit && hit.quote) {
        anchors.push({
          recordId: hit.recordId,
          anonymousCode: ref,
          subquestionId: hit.subqId,
          quote: hit.quote,
          studentTotalScore: hit.totalScore,
          subquestionScore: hit.subqScore,
          role: "supporting"
        });
      }
    }

    findings.push({
      findingId: `BL-CW-${idx + 1}`,
      title: cw.specificWeaknessTitle,
      scope: "cohort",
      confidence: "high",
      category: mapCompetencyToCategory(cw.competencyKey, cw.specificWeaknessTitle, cw.evidenceSummary),
      blindspotType: "standard_weakness",
      subquestionIds: mentionedSubqs.length > 0 ? mentionedSubqs : l1.subquestions.map((s) => s.subquestionId),
      scorePointIds: [],
      reportedAffectedCount: Math.min(cw.affectedStudentCount, Math.max(1, l1.sampleCount)),
      denominatorCount: Math.max(1, l1.sampleCount),
      denominatorLabel: `全批有效卷（${l1.sampleCount}份）`,
      affectedRecordIds: [],
      claim: `${cw.specificWeaknessTitle}：${cw.evidenceSummary}`,
      mechanismAnalysis: cw.teachingPrescription,
      evidenceAnchors: anchors
    });
  });

  // 2. Convert L2 subquestionInsights -> clusterReviews (these have real L1 sample anchors!)
  for (const insight of l2.subquestionInsights) {
    const l1Sq = l1.subquestions.find((s) => s.subquestionId === insight.subquestionId);
    for (const cr of insight.clusterReviews) {
      const l1Cluster = l1Sq?.topWrongClusters[cr.clusterRank - 1];
      const anchors: EvidenceAnchor[] = (l1Cluster?.samples ?? []).slice(0, 2).map((s) => ({
        recordId: s.recordId,
        anonymousCode: s.anonymousCode,
        subquestionId: insight.subquestionId,
        quote: s.observedExpression || cr.observedExpression,
        studentTotalScore: s.totalScore,
        subquestionScore: s.subquestionScore,
        role: "supporting"
      }));

      findings.push({
        findingId: `BL-SQ-${insight.subquestionId}-C${cr.clusterRank}`,
        title: `第(${insight.subquestionId})问高频错答「${cr.observedExpression}」：${cr.shortErrorTag}`,
        scope: "subgroup",
        confidence: "high",
        category: l1Cluster?.category === "precision_or_sigfigs" || l1Cluster?.category === "unit_scale_or_order_of_magnitude" || l1Cluster?.category === "algebraic_slip_after_modeling"
          ? "surface_execution"
          : "deep_cognitive",
        blindspotType: "standard_weakness",
        subquestionIds: [insight.subquestionId],
        scorePointIds: [],
        reportedAffectedCount: l1Cluster?.count ?? 0,
        denominatorCount: Math.max(1, l1Sq?.evaluatedSampleCount ?? l1.sampleCount),
        denominatorLabel: `第(${insight.subquestionId})问有效卷`,
        affectedRecordIds: [],
        claim: `典型错答 ${cr.observedExpression}（${cr.shortErrorTag}）：${cr.whyWrong}`,
        mechanismAnalysis: `${cr.whyWrong} 课堂引回：${cr.howToLeadBack}`,
        evidenceAnchors: anchors
      });
    }
  }

  // 3. If EvidenceEdition exists (e.g., hand-crafted editorial or annotated baseline), include its findings
  if (evidenceEdition?.findings?.length) {
    for (const ef of evidenceEdition.findings) {
      const anchors: EvidenceAnchor[] = [];
      for (const ex of ef.examples) {
        const digits = ex.label.replace(/\D+/g, "");
        const hit = anonToRecordId.get(digits) ?? anonToRecordId.get(ex.label);
        if (hit) {
          anchors.push({
            recordId: hit.recordId,
            anonymousCode: ex.label,
            subquestionId: ef.subquestionId ?? hit.subqId,
            quote: ex.quote,
            role: ex.tagTone === "ok" ? "contrast_positive" : "supporting",
            note: ex.meaning
          });
        }
      }
      findings.push({
        findingId: `BL-EV-${ef.id}`,
        title: ef.title,
        scope: ef.count <= 3 ? "individual_case" : "subgroup",
        confidence: "medium",
        category: "deep_cognitive",
        blindspotType: "cross_step_propagation",
        subquestionIds: ef.subquestionId ? [ef.subquestionId] : [],
        scorePointIds: [],
        reportedAffectedCount: ef.count,
        denominatorCount: Math.max(1, ef.denominator),
        denominatorLabel: ef.denominatorLabel,
        affectedRecordIds: [],
        claim: ef.observation,
        mechanismAnalysis: ef.derivation,
        evidenceAnchors: anchors
      });
    }
  }

  const lectureSteps: LectureStep[] = l2.lectureScript.map((step) => ({
    order: step.stepOrder,
    title: step.segmentTitle,
    minutes: step.suggestedMinutes,
    priority: step.priority,
    targetFindingIds: [],
    contrastExampleRecordIds: [],
    classroomQuestion: step.dataEvidence,
    boardAction: step.boardAction
  }));

  const stratifiedInterventions: StratifiedIntervention[] = l2.variantExercises.map((ex) => ({
    targetGroupLabel: `全班统一变式巩固（${ex.title}）`,
    targetMechanism: ex.targetedWeakness,
    targetRecordIds: [],
    interventionGoal: ex.targetedWeakness,
    variantTaskPrompt: ex.problemStatementLatex,
    expectedCheck: `${ex.referenceAnswerLatex}｜${ex.keyAnalysisLatex}`
  }));

  const contrastPairs: AnonymizedContrastPair[] = [];
  const reliability = inferSampleReliability(l1.sampleCount);

  const sub: DiagnosticEvalSubmission = {
    contractVersion: EVAL_CONTRACT_VERSION,
    metadata: {
      systemId: params.systemId ?? "baseline-v2",
      architectureName: params.architectureName ?? "Baseline (L1 Deterministic Stats + Single-Shot L2 Briefing)",
      runId: params.runId ?? `baseline-${slice.sliceId}-${l2.generatedAt}`,
      templateId: slice.templateId,
      datasetSliceId: slice.sliceId,
      modelName: l2.modelName,
      generatedAt: l2.generatedAt,
      durationMs: l2.durationMs,
      llmCallCount: 1,
      promptTokens: l2.usage?.promptTokens,
      completionTokens: l2.usage?.completionTokens,
      reasoningTokens: l2.usage?.reasoningTokens
    },
    sampleScopeAssessment: {
      sampleCount: l1.sampleCount,
      reliabilityLevel: reliability.level,
      generalizationPolicy: reliability.policy
    },
    cohortMetricsClaimed: {
      sampleCount: l1.sampleCount,
      meanScore: l1.meanScore,
      totalMaxScore: l1.totalScore,
      fullScoreCount: l1.fullScoreCount,
      zeroScoreCount: l1.zeroScoreCount,
      subquestionScoreRates: subqScoreRates
    },
    executiveSummary: l2.executiveSummary,
    findings,
    hiddenSubgroups: [],
    classroomPlaybook: {
      openingEntryPoint: lectureSteps[0]
        ? `${lectureSteps[0].title}（约 ${lectureSteps[0].minutes} 分钟）：${lectureSteps[0].boardAction}`
        : l2.executiveSummary,
      lectureSteps,
      anonymizedContrastPairs: contrastPairs,
      stratifiedInterventions
    },
    abstentionsAndLimitations: [],
    architectureExtensions: {
      sourceType: "baseline_l1_l2",
      l2SchemaVersion: l2.schemaVersion,
      hasEvidenceEdition: Boolean(evidenceEdition)
    }
  };

  sub.renderedMarkdown = renderBlindedMarkdown(sub);
  return sub;
}

export async function loadCachedBaselineBriefing(
  dataDir: string,
  templateId: string
): Promise<{ l2: CohortAnalyticsL2Briefing | null; evidenceEdition?: CohortEvidenceEdition }> {
  const analyticsDir = path.join(dataDir, "learning-analytics");
  let l2: CohortAnalyticsL2Briefing | null = null;
  let evidenceEdition: CohortEvidenceEdition | undefined;
  try {
    const raw = await readFile(path.join(analyticsDir, `${templateId}.json`), "utf8");
    l2 = JSON.parse(raw) as CohortAnalyticsL2Briefing;
  } catch {
    l2 = null;
  }
  try {
    const rawEv = await readFile(path.join(analyticsDir, templateId, "evidence-edition.json"), "utf8");
    evidenceEdition = JSON.parse(rawEv) as CohortEvidenceEdition;
  } catch {
    evidenceEdition = undefined;
  }
  return { l2, evidenceEdition };
}
