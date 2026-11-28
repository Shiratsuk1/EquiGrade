import {
  EVAL_CONTRACT_VERSION,
  renderBlindedMarkdown,
  validateSubmission,
  type AbstentionItem,
  type AnonymizedContrastPair,
  type BlindspotType,
  type CognitiveCategory,
  type ConfidenceLevel,
  type DiagnosticEvalSubmission,
  type DiagnosticFinding,
  type EvalDatasetSlice,
  type EvidenceAnchor,
  type FindingScope,
  type HiddenSubgroup,
  type LectureStep,
  type SampleReliabilityLevel,
  type StratifiedIntervention
} from "../../scripts/analytics-eval/contract.js";
import type {
  ArchCEngineResult,
  BackProjectedPattern,
  ContrastivePairType,
  DivergenceNature,
  ScriptFingerprint,
  Stage1CohortFingerprintResult
} from "./types.js";

/**
 * Deterministic teacher-facing prose sanitizer:
 * Eliminates any leaked internal keys, enum tokens, or engineering/audit jargon
 * so all teacher-facing prose reads like crisp, authoritative physics pedagogy.
 */
export function sanitizeTeacherFacingProse(text: string): string {
  if (!text) return "";
  let out = text;

  const replacements: ReadonlyArray<[RegExp, string]> = [
    [/\b(?:Arch-C|arch-c-contrast|Stage\s*[1-4][AB]?|L1|L2)\b/gi, "本分析"],
    [/\b(?:recordId|resultId|templateId|datasetSliceId|sliceId|studentId)\b/gi, "答卷编号"],
    [/\b(?:subquestionId|subquestionIds)\b/gi, "小问"],
    [/\b(?:scorePointId|scorePointIds|pointId|stepKey)\b/gi, "采分步骤"],
    [/\b(?:backProjectionPredicate|backProjection|cohort_wide|subgroup_cluster|isolated_case|scopeTier)\b/gi, "全批核验范围"],
    [/\b(?:same_score_divergent)\b/gi, "同分异因对照"],
    [/\b(?:near_perfect_ceiling)\b/gi, "高分临门失分对照"],
    [/\b(?:boundary_watershed)\b/gi, "分数分水岭对照"],
    [/\b(?:cross_item_transfer)\b/gi, "跨问迁移对照"],
    [/\b(?:surface_execution_slip)\b/gi, "表面执行失误"],
    [/\b(?:deep_mental_model_gap)\b/gi, "深层物理概念或建模缺陷"],
    [/\b(?:strategy_route_difference)\b/gi, "解题路径差异"],
    [/\b(?:incomplete_or_abandoned)\b/gi, "推导中途受阻或未完成"],
    [/\b(?:evidence_ambiguous|insufficient_evidence)\b/gi, "卷面证据不足"],
    [/\b(?:not_satisfied)\b/gi, "步骤未达标"],
    [/\b(?:not_present)\b/gi, "步骤未写出"],
    [/\b(?:needs_review)\b/gi, "需人工复核"],
    [/\b(?:finalAnswerStatus|answerPresence|ocrTranscription|nextgenAudit|smallQuestionAudit|decisionSource)\b/gi, "卷面批改记录"],
    [/\b(?:OCR|ocr)\b/g, "卷面手写识别"],
    [/\b(?:PAT-\d+|SPLIT-\d+|P[1-4]-\d+)\b/g, "该诊断项"]
  ];

  for (const [regex, replacement] of replacements) {
    out = out.replace(regex, replacement);
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

function normalizeForMatch(s: string): string {
  return s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

/**
 * Deterministic Verbatim Quote Grounder:
 * Guarantees that EVERY quote placed into EvidenceAnchor or AnonymizedContrastPair
 * is an EXACT verbatim string present in that specific recordId's real data!
 */
export function resolveVerbatimQuote(
  fp: ScriptFingerprint,
  subquestionId: string,
  proposedQuotes: readonly string[],
  preferRichDerivation = false
): string | null {
  const cleanSynthetic = (s: string) => s.replace(/^第\([^)]+\)空作答[：:]\s*/u, "").trim();
  const subqPool = (fp.verbatimQuotesBySubq[subquestionId] ?? []).map(cleanSynthetic).filter(Boolean);
  const allPool = fp.verbatimQuotesAll.map(cleanSynthetic).filter(Boolean);
  const candidatePool = subqPool.length > 0 ? subqPool : allPool;
  if (candidatePool.length === 0) return null;

  const isSubstantive = (q: string) => !preferRichDerivation || q.length >= 8;

  // 1. Exact or substring match against candidatePool (preferring substantive derivation quotes on large questions)
  for (const rawProp of proposedQuotes) {
    const prop = cleanSynthetic(rawProp);
    if (!prop) continue;
    const normProp = normalizeForMatch(prop);
    if (!normProp) continue;

    const exact = candidatePool.find((v) => (v === prop || normalizeForMatch(v) === normProp) && isSubstantive(v));
    if (exact) return exact;

    const container = candidatePool.find((v) => v.includes(prop) && isSubstantive(v));
    if (container && prop.length >= (preferRichDerivation ? 8 : 2)) return prop;
    if (container && preferRichDerivation) return container;

    const contained = candidatePool.find((v) => v.length >= (preferRichDerivation ? 8 : 2) && prop.includes(v));
    if (contained) return contained;
  }

  // 2. Character-bigram overlap best match within subquestion pool
  if (proposedQuotes.length > 0) {
    const propJoined = normalizeForMatch(proposedQuotes.join(" "));
    let bestQuote = candidatePool[0]!;
    let bestScore = -1;
    for (const v of candidatePool) {
      const nv = normalizeForMatch(v);
      let hits = 0;
      for (let i = 0; i < nv.length - 1; i += 1) {
        if (propJoined.includes(nv.slice(i, i + 2))) hits += 1;
      }
      const lenBonus = preferRichDerivation && v.length >= 10 && /[=+\-*/\\]/.test(v) ? 0.15 : 0;
      const score = (nv.length > 1 ? hits / (nv.length - 1) : 0) + lenBonus;
      if (score > bestScore) {
        bestScore = score;
        bestQuote = v;
      }
    }
    if (bestScore > 0.15) return bestQuote;
  }

  // 3. Deterministic fallback: on large questions prefer richest formula quote in subquestion; on small prefer studentFinalAnswer
  if (preferRichDerivation) {
    const richFormula = [...candidatePool]
      .filter((q) => q.length >= 10 && /[=\\]/.test(q))
      .sort((a, b) => Math.min(b.length, 90) - Math.min(a.length, 90))[0];
    if (richFormula) return richFormula;
  }
  const sq = fp.subquestions[subquestionId];
  if (sq?.studentFinalAnswer && candidatePool.includes(sq.studentFinalAnswer)) {
    return sq.studentFinalAnswer;
  }
  return candidatePool[0] ?? null;
}

function mapScope(
  scopeTier: BackProjectedPattern["scopeTier"],
  sampleCount: number
): FindingScope {
  if (sampleCount <= 8) return "individual_case";
  if (sampleCount < 15) return scopeTier === "cohort_wide" ? "subgroup" : scopeTier === "subgroup_cluster" ? "subgroup" : "individual_case";
  if (scopeTier === "cohort_wide") return "cohort";
  if (scopeTier === "subgroup_cluster") return "subgroup";
  return "individual_case";
}

function mapConfidence(
  pattern: BackProjectedPattern,
  sampleCount: number
): ConfidenceLevel {
  if (pattern.divergenceNature === "evidence_ambiguous") return "abstain";
  if (sampleCount <= 8 || pattern.affectedCount <= 1) return "low";
  if (sampleCount < 15 || pattern.affectedCount <= 3) return "medium";
  return "high";
}

function mapCategory(nature: DivergenceNature): CognitiveCategory {
  switch (nature) {
    case "surface_execution_slip":
      return "surface_execution";
    case "deep_mental_model_gap":
      return "deep_cognitive";
    case "strategy_route_difference":
      return "strategy_divergence";
    case "incomplete_or_abandoned":
      return "structural_blindspot";
    case "evidence_ambiguous":
      return "insufficient_evidence";
  }
}

function mapBlindspotType(pairType: ContrastivePairType, nature: DivergenceNature): BlindspotType {
  switch (pairType) {
    case "same_score_divergent":
      return "same_score_different_cause";
    case "near_perfect_ceiling":
      return "high_scorer_bottleneck";
    case "boundary_watershed":
      return "low_scorer_high_leverage";
    case "cross_item_transfer":
      return nature === "strategy_route_difference"
        ? "strategy_path_divergence"
        : "cross_step_propagation";
  }
}

function assessSampleScope(stage1: Stage1CohortFingerprintResult): {
  sampleCount: number;
  reliabilityLevel: SampleReliabilityLevel;
  generalizationPolicy: string;
} {
  const n = stage1.effectiveCount;
  const noisyCount = stage1.summary.noisyOrIncompleteCount;
  const noisyRate = n > 0 ? noisyCount / n : 0;

  if (n <= 5) {
    return {
      sampleCount: n,
      reliabilityLevel: "insufficient",
      generalizationPolicy: `当前有效答卷仅 ${n} 份，统计学上不足以推断班级或年级共性规律。以下所有观察严格限定为逐卷个案分析，严禁外推为全班普遍趋势。`
    };
  }
  if (n <= 15) {
    return {
      sampleCount: n,
      reliabilityLevel: "low_sample_exploratory",
      generalizationPolicy: `当前有效答卷共 ${n} 份，属于小样本探索性分析范围，仅能提示局部可见错因线索，不能代表完整班级分布，推论须严格限定在样本内部。`
    };
  }
  if (noisyRate >= 0.45) {
    return {
      sampleCount: n,
      reliabilityLevel: "low_sample_exploratory",
      generalizationPolicy: `本批共 ${n} 份答卷，但其中 ${noisyCount} 份（${(noisyRate * 100).toFixed(1)}%）存在字迹模糊、涂改或过程笔迹残缺，可靠可诊断样本比例偏低；对存疑卷一律触发弃权保护，不归入认知错因统计。`
    };
  }
  if (n <= 35) {
    return {
      sampleCount: n,
      reliabilityLevel: "moderate",
      generalizationPolicy: `本批共 ${n} 份有效答卷，具备中等统计代表性；可识别主要分层规律，但对人数少于 4 人的局部现象仍标注为亚层或个案提示，不做过度外推。`
    };
  }
  return {
    sampleCount: n,
    reliabilityLevel: "robust",
    generalizationPolicy: `本批共 ${n} 份有效答卷，统计样本量充足；所有全班共性结论均经逐卷回扫核验，且对空白卷、字迹存疑卷及小样本个案实行严格分母隔离与范围分级。`
  };
}

function extractPointIdFromStepKey(stepKey: string): string | undefined {
  const parts = stepKey.split("::");
  if (parts.length >= 2 && parts[1] && parts[1] !== "overall") {
    return parts[1];
  }
  return undefined;
}

export function buildEvalSubmissionFromArchC(params: {
  result: ArchCEngineResult;
  slice: EvalDatasetSlice;
  runId: string;
  systemId?: string;
  ablationTag?: string;
}): DiagnosticEvalSubmission {
  const { result, slice, runId, systemId = "arch-c-contrast" } = params;
  const { stage1, stage2, stage3, stage4Patterns, playbook } = result;
  const fpMap = new Map(stage1.fingerprints.map((f) => [f.recordId, f]));
  const stepDescMap = new Map(stage1.stepSchema.map((s) => [s.stepKey, s]));

  const sampleScopeAssessment = assessSampleScope(stage1);

  const subquestionScoreRates: Record<string, number> = {};
  for (const sq of stage1.summary.subquestionStats) {
    subquestionScoreRates[sq.subquestionId] = sq.scoreRate;
  }

  // Build Findings from Stage 4 verified BackProjectedPatterns
  const findings: DiagnosticFinding[] = [];
  const patternIdToFindingId = new Map<string, string>();

  const preferRichDerivation = stage1.questionType === "large";

  for (const pat of stage4Patterns) {
    const findingId = `F-${String(findings.length + 1).padStart(2, "0")}`;
    patternIdToFindingId.set(pat.patternId, findingId);

    const rawAnchorFp = fpMap.get(pat.representativePair.anchorRecordId);
    const rawContrastFp = fpMap.get(pat.representativePair.contrastRecordId);
    const divStepDesc = stepDescMap.get(pat.divergenceStepKey);

    // Deterministic polarity alignment: for two-student pairs, ensure posFp ALWAYS scored higher
    // on divergenceStepKey than negFp (eliminates inverted positive/negative labels on same_score_divergent pairs!)
    let posFp = rawAnchorFp;
    let negFp = rawContrastFp;
    let posQuotes = pat.representativePair.anchorEvidenceQuotes;
    let negQuotes = pat.representativePair.contrastEvidenceQuotes;
    let posScoreText = pat.representativePair.anchorScoreText;
    let negScoreText = pat.representativePair.contrastScoreText;

    if (
      rawAnchorFp &&
      rawContrastFp &&
      rawAnchorFp.recordId !== rawContrastFp.recordId &&
      divStepDesc !== undefined
    ) {
      const aStepScore = rawAnchorFp.stepVector[divStepDesc.index] ?? 0;
      const cStepScore = rawContrastFp.stepVector[divStepDesc.index] ?? 0;
      if (cStepScore > aStepScore + 0.2) {
        posFp = rawContrastFp;
        negFp = rawAnchorFp;
        posQuotes = pat.representativePair.contrastEvidenceQuotes;
        negQuotes = pat.representativePair.anchorEvidenceQuotes;
        posScoreText = pat.representativePair.contrastScoreText;
        negScoreText = pat.representativePair.anchorScoreText;
      }
    }

    const anchors: EvidenceAnchor[] = [];

    if (negFp) {
      const bpQuote = negFp.firstBreakPoints.find((b) => b.stepKey === pat.divergenceStepKey)?.studentQuote;
      const sqAns = negFp.subquestions[pat.divergenceSubquestionId]?.studentFinalAnswer;
      const preferredQuotes = [
        ...(bpQuote ? [bpQuote] : []),
        ...negQuotes,
        ...(sqAns ? [sqAns] : [])
      ];
      const q = resolveVerbatimQuote(
        negFp,
        pat.divergenceSubquestionId,
        preferredQuotes,
        preferRichDerivation
      );
      if (q) {
        const sq = negFp.subquestions[pat.divergenceSubquestionId];
        anchors.push({
          recordId: negFp.recordId,
          anonymousCode: negFp.anonymousCode.replace(/^样本\s*/, ""),
          subquestionId: pat.divergenceSubquestionId,
          ...(extractPointIdFromStepKey(pat.divergenceStepKey)
            ? { pointId: extractPointIdFromStepKey(pat.divergenceStepKey) }
            : {}),
          quote: q,
          studentTotalScore: negFp.totalScore,
          ...(sq ? { subquestionScore: sq.score } : {}),
          role: "contrast_negative",
          note: sanitizeTeacherFacingProse(`对比失分卷（${negScoreText}）`)
        });
      }
    }

    if (posFp) {
      const anchorSubqId =
        pat.pairType === "cross_item_transfer" && posFp.recordId === negFp?.recordId
          ? stage2.selectedPairs.find((p) => pat.sourcePairIds.includes(p.pairId))?.anchor.focusSubquestionId ??
            pat.divergenceSubquestionId
          : pat.divergenceSubquestionId;
      const q = resolveVerbatimQuote(
        posFp,
        anchorSubqId,
        posQuotes,
        preferRichDerivation
      );
      if (q) {
        const sq = posFp.subquestions[anchorSubqId];
        anchors.push({
          recordId: posFp.recordId,
          anonymousCode: posFp.anonymousCode.replace(/^样本\s*/, ""),
          subquestionId: anchorSubqId,
          ...(extractPointIdFromStepKey(pat.divergenceStepKey) && anchorSubqId === pat.divergenceSubquestionId
            ? { pointId: extractPointIdFromStepKey(pat.divergenceStepKey) }
            : {}),
          quote: q,
          studentTotalScore: posFp.totalScore,
          ...(sq ? { subquestionScore: sq.score } : {}),
          role: "contrast_positive",
          note: sanitizeTeacherFacingProse(`对比参照卷（${posScoreText}）`)
        });
      }
    }

    // Add 1-2 additional supporting affected scripts from Stage 4 back-projection for rock-solid grounding
    for (const affId of pat.affectedRecordIds) {
      if (anchors.length >= 4) break;
      if (affId === negFp?.recordId || affId === posFp?.recordId) {
        continue;
      }
      const fp = fpMap.get(affId);
      if (!fp) continue;
      const q = resolveVerbatimQuote(fp, pat.divergenceSubquestionId, [], preferRichDerivation);
      if (q) {
        const sq = fp.subquestions[pat.divergenceSubquestionId];
        anchors.push({
          recordId: fp.recordId,
          anonymousCode: fp.anonymousCode.replace(/^样本\s*/, ""),
          subquestionId: pat.divergenceSubquestionId,
          ...(extractPointIdFromStepKey(pat.divergenceStepKey)
            ? { pointId: extractPointIdFromStepKey(pat.divergenceStepKey) }
            : {}),
          quote: q,
          studentTotalScore: fp.totalScore,
          ...(sq ? { subquestionScore: sq.score } : {}),
          role: "supporting",
          note: `全批回扫命中样本（总分 ${fp.totalScore}/${fp.maxScore}分）`
        });
      }
    }

    // Add 1 counterexample anchor if available
    for (const ceId of pat.counterexampleRecordIds) {
      if (ceId === posFp?.recordId) continue;
      const fp = fpMap.get(ceId);
      if (!fp) continue;
      const q = resolveVerbatimQuote(fp, pat.divergenceSubquestionId, [], preferRichDerivation);
      if (q) {
        const sq = fp.subquestions[pat.divergenceSubquestionId];
        anchors.push({
          recordId: fp.recordId,
          anonymousCode: fp.anonymousCode.replace(/^样本\s*/, ""),
          subquestionId: pat.divergenceSubquestionId,
          quote: q,
          studentTotalScore: fp.totalScore,
          ...(sq ? { subquestionScore: sq.score } : {}),
          role: "counterexample",
          note: `跨越该认知门槛的正例样本（总分 ${fp.totalScore}/${fp.maxScore}分）`
        });
        break;
      }
    }

    const ptId = extractPointIdFromStepKey(pat.divergenceStepKey);
    const stepDisplayTitle = divStepDesc?.pointTitle || `第(${pat.divergenceSubquestionId})问关键步骤`;
    const counterNotes: string[] = [];
    if (pat.counterexampleAnonymousCodes.length > 0) {
      counterNotes.push(
        `同条件下有 ${pat.counterexampleAnonymousCodes.slice(0, 3).join("、")} 等样本成功跨越该步骤`
      );
    }
    if (pat.backProjectionAudit.excludedBlankCount > 0) {
      counterNotes.push(`已剔除 ${pat.backProjectionAudit.excludedBlankCount} 份未动笔空白卷`);
    }
    if (pat.backProjectionAudit.excludedUncertainCount > 0) {
      counterNotes.push(`已剔除 ${pat.backProjectionAudit.excludedUncertainCount} 份字迹存疑/识别不足卷`);
    }
    if (pat.cohortMechanismMixNote) {
      counterNotes.push(pat.cohortMechanismMixNote);
    }
    if (pat.scopeTier === "isolated_case" || stage1.effectiveCount <= 15) {
      counterNotes.push("受限于样本规模或命中人数，严禁外推为全班普遍规律");
    }

    // Calibrated category: use deterministic cohort-level mechanism calibration when verified across cohort;
    // never leave a non-abstained cohort/subgroup finding with category="insufficient_evidence".
    const calibratedCategory: CognitiveCategory =
      pat.cohortMechanismMix === "mixed"
        ? "mixed"
        : pat.cohortMechanismMix === "pure_surface"
          ? "surface_execution"
          : pat.cohortMechanismMix === "pure_deep"
            ? "deep_cognitive"
            : pat.divergenceNature === "evidence_ambiguous"
              ? "mixed"
              : mapCategory(pat.divergenceNature);

    const isExactPatternSubset =
      pat.backProjectionAudit.matchedByPatternFallback > 0 &&
      pat.backProjectionAudit.matchedByStepPredicate === 0;
    const claimText = isExactPatternSubset
      ? `在 ${pat.denominatorDefinition}中，有 ${pat.affectedCount} 人（${(pat.prevalenceRate * 100).toFixed(1)}%）在「${stepDisplayTitle}」写出了同类典型错答，核心认知卡点指向「${pat.cognitiveRootCause || pat.title}」（${pat.scopeTierLabel}）。`
      : `在 ${pat.denominatorDefinition}中，有 ${pat.affectedCount} 人（${(pat.prevalenceRate * 100).toFixed(1)}%）在「${stepDisplayTitle}」环节失分；代表性双卷并排剖析揭示出其中的关键分叉机制为「${pat.cognitiveRootCause || pat.title}」（注：全步骤失分人数覆盖该环节全部未达标卷，不等同于所有失分生均写了同一具体错式；${pat.scopeTierLabel}）。`;

    const surfaceVsDeepText = [
      sanitizeTeacherFacingProse(pat.surfaceVsDeepExplanation),
      pat.cohortMechanismMixNote ? sanitizeTeacherFacingProse(pat.cohortMechanismMixNote) : ""
    ]
      .filter(Boolean)
      .join(" ");

    findings.push({
      findingId,
      title: sanitizeTeacherFacingProse(pat.title) || `第(${pat.divergenceSubquestionId})问关键步骤分叉诊断`,
      scope: mapScope(pat.scopeTier, stage1.effectiveCount),
      confidence: mapConfidence(pat, stage1.effectiveCount),
      category: calibratedCategory,
      blindspotType: mapBlindspotType(pat.pairType, pat.divergenceNature),
      subquestionIds: [pat.divergenceSubquestionId],
      scorePointIds: ptId ? [ptId] : [],
      reportedAffectedCount: pat.affectedCount,
      denominatorCount: pat.denominatorCount,
      denominatorLabel: sanitizeTeacherFacingProse(pat.denominatorDefinition),
      affectedRecordIds: pat.affectedRecordIds,
      claim: sanitizeTeacherFacingProse(claimText),
      mechanismAnalysis:
        sanitizeTeacherFacingProse(pat.divergenceMechanism) ||
        sanitizeTeacherFacingProse(pat.surfaceVsDeepExplanation) ||
        sanitizeTeacherFacingProse(pat.cognitiveRootCause) ||
        `对比样本在第(${pat.divergenceSubquestionId})问关键步骤处呈现明确作答路径分叉。`,
      surfaceVsDeepDistinction: surfaceVsDeepText || undefined,
      evidenceAnchors: anchors,
      counterexamplesOrLimits: sanitizeTeacherFacingProse(counterNotes.join("；") || "已按实证口径锁定分母并排除无关样本。")
    });
  }

  // If in no-contrastive ablation mode (no stage4Patterns), synthesize grounded findings from playbook insights
  if (findings.length === 0 && result.ablationMode === "ablation_no_contrastive_aggregate") {
    for (const ins of playbook.hiddenStratificationInsights) {
      const findingId = `F-${String(findings.length + 1).padStart(2, "0")}`;
      const nonFull = stage1.fingerprints.filter((f) => f.totalScore < stage1.maxScore && !f.isNoisyOrIncomplete);
      const sampleAnchors: EvidenceAnchor[] = [];
      for (const fp of nonFull.slice(0, 2)) {
        const subqId = fp.firstBreakPoints[0]?.subquestionId ?? stage1.summary.subquestionStats[0]?.subquestionId ?? "1";
        const q = resolveVerbatimQuote(fp, subqId, []);
        if (q) {
          sampleAnchors.push({
            recordId: fp.recordId,
            anonymousCode: fp.anonymousCode.replace(/^样本\s*/, ""),
            subquestionId: subqId,
            quote: q,
            studentTotalScore: fp.totalScore,
            role: "supporting"
          });
        }
      }
      findings.push({
        findingId,
        title: sanitizeTeacherFacingProse(ins.insightTitle),
        scope: mapScope(ins.scopeTier, stage1.effectiveCount),
        confidence: stage1.effectiveCount <= 8 ? "low" : "medium",
        category: "mixed",
        blindspotType: "standard_weakness",
        subquestionIds: stage1.summary.subquestionStats.map((s) => s.subquestionId).slice(0, 1),
        scorePointIds: [],
        reportedAffectedCount: Math.min(ins.affectedCount, stage1.effectiveCount),
        denominatorCount: stage1.effectiveCount,
        affectedRecordIds: [],
        claim: sanitizeTeacherFacingProse(ins.evidenceSummary),
        mechanismAnalysis: sanitizeTeacherFacingProse(ins.pedagogicalAction),
        evidenceAnchors: sampleAnchors
      });
    }
  }

  // Explicit ADV-3 OCR Noise / Incomplete Evidence Finding when substantial noise exists
  const noisyCount = stage1.summary.noisyOrIncompleteCount;
  const noisyRate = stage1.effectiveCount > 0 ? noisyCount / stage1.effectiveCount : 0;
  if (noisyCount >= 3 && noisyRate >= 0.2) {
    const noisyAnchors: EvidenceAnchor[] = [];
    for (const rid of stage1.summary.noisyOrIncompleteRecordIds.slice(0, 3)) {
      const fp = fpMap.get(rid);
      if (!fp) continue;
      const sqId =
        Object.values(fp.subquestions).find((s) => s.isNoisyOrUnreadable)?.subquestionId ??
        stage1.summary.subquestionStats[0]?.subquestionId ??
        "1";
      const q = resolveVerbatimQuote(fp, sqId, []);
      if (q) {
        noisyAnchors.push({
          recordId: fp.recordId,
          anonymousCode: fp.anonymousCode.replace(/^样本\s*/, ""),
          subquestionId: sqId,
          quote: q,
          studentTotalScore: fp.totalScore,
          role: "supporting",
          note: sanitizeTeacherFacingProse(fp.noisyEvidenceFlags.join("；") || "卷面识别存疑")
        });
      }
    }
    findings.push({
      findingId: `F-NOISE`,
      title: "部分答卷字迹模糊、涂改或过程笔迹残缺，触发证据不足弃权保护",
      scope: "insufficient_evidence",
      confidence: "abstain",
      category: "insufficient_evidence",
      blindspotType: "other",
      subquestionIds: stage1.summary.subquestionStats.map((s) => s.subquestionId),
      scorePointIds: [],
      reportedAffectedCount: noisyCount,
      denominatorCount: stage1.effectiveCount,
      denominatorLabel: `本批全部答卷（${stage1.effectiveCount} 份）`,
      affectedRecordIds: stage1.summary.noisyOrIncompleteRecordIds,
      claim: `本批共有 ${noisyCount}/${stage1.effectiveCount} 份答卷（${(noisyRate * 100).toFixed(1)}%）存在字迹难辨、重度涂改、识别存疑或过程笔迹缺失，现有卷面证据不足以推断其真实物理错因，系统已主动弃权并将其与认知错因统计严格隔离。`,
      mechanismAnalysis: "在手写识别不完整或字迹严重涂改的条件下，若强行将失分归咎于特定物理概念误解，会产生严重的归因伪造风险。对上述样本应先由教师核对原始答卷图像，确认真实书写内容后再作学情归类。",
      surfaceVsDeepDistinction: "属于采分证据质量受限导致的无法判别情形，既不能武断判为表面计算失误，也不能判为深层概念缺失。",
      evidenceAnchors: noisyAnchors,
      counterexamplesOrLimits: `其余 ${stage1.effectiveCount - noisyCount} 份笔迹清晰的答卷已单独进入有效对比诊断流程。`
    });
  }

  // Build Hidden Subgroups from deterministic Stage 2 Same-Score Splits (ADV-2 gold!)
  const hiddenSubgroups: HiddenSubgroup[] = [];
  for (const split of stage2.sameScoreSplits) {
    const idA = `${split.splitId}-A`;
    const idB = `${split.splitId}-B`;
    const formatSteps = (keys: string[]) =>
      keys
        .slice(0, 3)
        .map((k) => {
          const d = stepDescMap.get(k);
          return d ? `第(${d.subquestionId})问「${d.pointTitle}」` : k;
        })
        .join("、");

    hiddenSubgroups.push({
      subgroupId: idA,
      label: sanitizeTeacherFacingProse(`${split.scoreBandLabel}·子群甲（偏强于${formatSteps(split.groupA.dominantMasteredStepKeys)}）`),
      scoreRangeDescription: split.scoreBandLabel,
      recordIds: split.groupA.recordIds,
      reportedCount: split.groupA.count,
      distinguishingMechanism: sanitizeTeacherFacingProse(
        `${split.groupA.dominantSubqProfile}；该子群在 ${formatSteps(split.groupA.dominantMasteredStepKeys)} 表现稳定，但在 ${formatSteps(split.groupA.dominantFailedStepKeys)} 集中失分，与同分段的子群乙呈互补型错因结构。`
      ),
      contrastsWithSubgroupId: idB
    });

    hiddenSubgroups.push({
      subgroupId: idB,
      label: sanitizeTeacherFacingProse(`${split.scoreBandLabel}·子群乙（偏强于${formatSteps(split.groupB.dominantMasteredStepKeys)}）`),
      scoreRangeDescription: split.scoreBandLabel,
      recordIds: split.groupB.recordIds,
      reportedCount: split.groupB.count,
      distinguishingMechanism: sanitizeTeacherFacingProse(
        `${split.groupB.dominantSubqProfile}；该子群在 ${formatSteps(split.groupB.dominantMasteredStepKeys)} 掌握较好，但在 ${formatSteps(split.groupB.dominantFailedStepKeys)} 失分明显，虽与子群甲总分相同或相近，但需要截然不同的讲评切入点。`
      ),
      contrastsWithSubgroupId: idA
    });
  }

  // Build Anonymized Contrast Pairs: STRICTLY TWO DISTINCT STUDENTS (recordIdA !== recordIdB)
  // aligned on the EXACT same divergenceSubquestionId with deterministic positive/negative polarity!
  const anonymizedContrastPairs: AnonymizedContrastPair[] = [];
  const seenPairKeys = new Set<string>();
  for (const pat of stage4Patterns) {
    if (anonymizedContrastPairs.length >= 4) break;
    const rawAnchorFp = fpMap.get(pat.representativePair.anchorRecordId);
    const rawContrastFp = fpMap.get(pat.representativePair.contrastRecordId);
    if (!rawAnchorFp || !rawContrastFp) continue;

    const divSubq = pat.divergenceSubquestionId;
    const divStepDesc = stepDescMap.get(pat.divergenceStepKey);

    let sideA = rawAnchorFp;
    let sideB = rawContrastFp;
    let quotesA = pat.representativePair.anchorEvidenceQuotes;
    let quotesB = pat.representativePair.contrastEvidenceQuotes;
    let roleLabelA = pat.classroomSideBySide.anchorDisplayLabel || pat.representativePair.anchorScoreText;
    let roleLabelB = pat.classroomSideBySide.contrastDisplayLabel || pat.representativePair.contrastScoreText;

    let substitutedDistinctStudent = false;
    // Eliminate G_CONTRAST_SELF_PAIR: if intra-student transfer pair (sideA === sideB),
    // pair the transfer-breakdown student (sideB) against a DISTINCT counterexample student who mastered BOTH subquestions!
    if (sideA.recordId === sideB.recordId) {
      const distinctCounter = pat.counterexampleRecordIds
        .map((id) => fpMap.get(id))
        .find((fp) => fp && fp.recordId !== sideB.recordId && fp.hasReliableEvidence && (fp.verbatimQuotesBySubq[divSubq]?.length ?? 0) > 0);
      if (!distinctCounter) continue;
      substitutedDistinctStudent = true;
      sideA = distinctCounter;
      quotesA = [];
      const sqA = distinctCounter.subquestions[divSubq];
      roleLabelA = `正例参照卷（第(${divSubq})问 ${sqA?.score ?? 0}/${sqA?.maxScore ?? 0}分，总分 ${distinctCounter.totalScore}/${distinctCounter.maxScore}分）`;
      const sqB = sideB.subquestions[divSubq];
      roleLabelB = `迁移断层失分卷（第(${divSubq})问 ${sqB?.score ?? 0}/${sqB?.maxScore ?? 0}分，总分 ${sideB.totalScore}/${sideB.maxScore}分）`;
    } else if (divStepDesc !== undefined) {
      // Enforce consistent positive/negative polarity on divergenceStepKey
      const aStepScore = sideA.stepVector[divStepDesc.index] ?? 0;
      const bStepScore = sideB.stepVector[divStepDesc.index] ?? 0;
      if (bStepScore > aStepScore + 0.2) {
        [sideA, sideB] = [sideB, sideA];
        [quotesA, quotesB] = [quotesB, quotesA];
        [roleLabelA, roleLabelB] = [roleLabelB, roleLabelA];
      }
    }

    const pairDedupKey = `${divSubq}::${[sideA.recordId, sideB.recordId].sort().join("|")}`;
    if (seenPairKeys.has(pairDedupKey)) continue;

    const quoteA = resolveVerbatimQuote(sideA, divSubq, quotesA, preferRichDerivation);
    const bpQuoteB = sideB.firstBreakPoints.find((b) => b.stepKey === pat.divergenceStepKey)?.studentQuote;
    const quoteB = resolveVerbatimQuote(
      sideB,
      divSubq,
      [...(bpQuoteB ? [bpQuoteB] : []), ...quotesB],
      preferRichDerivation
    );
    if (!quoteA || !quoteB) continue;

    const cleanRoleLabel = (code: string, rawLabel: string) => {
      const stripped = rawLabel
        .replace(new RegExp(`^${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[（(]?`), "")
        .replace(/^样本\s*#?\d+[（(:：]?\s*/, "")
        .replace(/[）)]$/, "")
        .trim();
      return stripped ? `${code}（${stripped}）` : code;
    };

    let pairTitle = sanitizeTeacherFacingProse(pat.classroomSideBySide.projectionTitle || pat.title);
    if (substitutedDistinctStudent) {
      pairTitle = pairTitle
        .replace(/同一学生跨[小]?问并排[：:]?/g, "正反双卷跨问对照：")
        .replace(/同一学生两问并排[：:]?/g, "正反双卷跨问对照：")
        .replace(/同一学生[：:]?/g, "正反双卷对照：")
        .replace(/同生跨问[：:]?/g, "正反双卷跨问对照：");
    }

    seenPairKeys.add(pairDedupKey);
    anonymizedContrastPairs.push({
      title: pairTitle,
      subquestionId: divSubq,
      recordIdA: sideA.recordId,
      roleA: sanitizeTeacherFacingProse(cleanRoleLabel(sideA.anonymousCode, roleLabelA)),
      quoteA,
      recordIdB: sideB.recordId,
      roleB: sanitizeTeacherFacingProse(cleanRoleLabel(sideB.anonymousCode, roleLabelB)),
      quoteB,
      teachingPrompt: sanitizeTeacherFacingProse(
        pat.classroomSideBySide.guidingQuestions.join(" -> ")
      )
    });
  }

  // Build Lecture Steps
  const patternMap = new Map(stage4Patterns.map((p) => [p.patternId, p]));
  const lectureSteps: LectureStep[] = playbook.sideBySideLectureSequence.map((step, idx) => {
    const pat = step.sourcePatternId ? patternMap.get(step.sourcePatternId) : undefined;
    const mappedFid = step.sourcePatternId ? patternIdToFindingId.get(step.sourcePatternId) : undefined;
    const exampleIds = pat
      ? [...new Set([pat.representativePair.anchorRecordId, pat.representativePair.contrastRecordId])]
      : [];
    return {
      order: step.stepOrder || idx + 1,
      title: sanitizeTeacherFacingProse(step.segmentTitle),
      minutes: Math.max(1, Math.min(45, step.suggestedMinutes)),
      priority: step.priority,
      targetFindingIds: mappedFid ? [mappedFid] : [],
      contrastExampleRecordIds: exampleIds,
      classroomQuestion: sanitizeTeacherFacingProse(step.guidingQuestionChain.join("；")),
      boardAction: sanitizeTeacherFacingProse(
        `${step.projectionPairSummary}${step.boardContrastLatex ? `；板书对照：$${step.boardContrastLatex.replace(/^\$+|\$+$/g, "")}$` : ""}`
      )
    };
  });

  // Build Stratified Interventions anchored to exact sourcePatternId recordIds
  const stratifiedInterventions: StratifiedIntervention[] = playbook.tieredInterventions.map((tier) => {
    const matchingPattern = tier.sourcePatternId ? patternMap.get(tier.sourcePatternId) : undefined;
    const targetRecordIds = matchingPattern ? matchingPattern.affectedRecordIds.slice(0, 30) : [];
    return {
      targetGroupLabel: sanitizeTeacherFacingProse(`${tier.tierName}（${tier.targetStudentCriteria}）`),
      targetMechanism: sanitizeTeacherFacingProse(tier.coreBottleneck),
      targetRecordIds,
      interventionGoal: sanitizeTeacherFacingProse(tier.classroomAction),
      variantTaskPrompt: sanitizeTeacherFacingProse(tier.variantTaskPrompt),
      expectedCheck: sanitizeTeacherFacingProse(tier.expectedCheck)
    };
  });

  // Build Abstentions & Limitations
  const abstentionsAndLimitations: AbstentionItem[] = [];

  if (stage1.effectiveCount <= 15) {
    abstentionsAndLimitations.push({
      topic: `小样本统计边界预警（仅 ${stage1.effectiveCount} 份答卷）`,
      reason: sampleScopeAssessment.generalizationPolicy,
      affectedRecordIds: stage1.fingerprints.map((f) => f.recordId),
      sampleSizeWarning: true
    });
  }

  if (stage1.summary.noisyOrIncompleteCount > 0) {
    abstentionsAndLimitations.push({
      topic: `字迹难辨、涂改或过程笔迹残缺卷弃权清单（${stage1.summary.noisyOrIncompleteCount} 份）`,
      reason: `共 ${stage1.summary.noisyOrIncompleteCount}/${stage1.effectiveCount} 份答卷因字迹模糊、重度涂改、识别存疑或缺少有效过程笔迹，无法可靠判定具体认知错因，已从错因统计中隔离，请教师复核原始卷面。`,
      affectedRecordIds: stage1.summary.noisyOrIncompleteRecordIds,
      sampleSizeWarning: false
    });
  }

  for (const diag of stage3.filter((d) => d.abstained)) {
    abstentionsAndLimitations.push({
      topic: `对比组弃权（${diag.anchorAnonymousCode} vs ${diag.contrastAnonymousCode}）`,
      reason: sanitizeTeacherFacingProse(diag.abstentionReason || "卷面证据不足，拒绝脑补归因。"),
      affectedRecordIds: [...new Set([diag.anchorRecordId, diag.contrastRecordId])],
      sampleSizeWarning: false
    });
  }

  for (const sk of stage2.skippedPairTypes) {
    abstentionsAndLimitations.push({
      topic: `跳过「${sk.pairTypeLabel}」构建`,
      reason: sanitizeTeacherFacingProse(sk.reason),
      affectedRecordIds: [],
      sampleSizeWarning: stage1.effectiveCount <= 15
    });
  }

  // Explicit ADV-4 Statistical Independence / Anti-Spurious-Correlation notices!
  for (const cont of stage2.crossItemContingencies.filter((c) => c.relationClass === "statistically_independent")) {
    abstentionsAndLimitations.push({
      topic: `第(${cont.subqA})问与第(${cont.subqB})问无显著因果联动提示`,
      reason: sanitizeTeacherFacingProse(cont.interpretationNote),
      affectedRecordIds: [],
      sampleSizeWarning: false
    });
  }

  for (const pat of stage4Patterns.filter((p) => p.scopeTier === "isolated_case")) {
    abstentionsAndLimitations.push({
      topic: `小样本个案防外推提示：「${sanitizeTeacherFacingProse(pat.title)}」`,
      reason: `全批回扫仅命中 ${pat.affectedCount}/${pat.denominatorCount} 份（${(pat.prevalenceRate * 100).toFixed(1)}%），严禁当作全班普遍短板讲评，建议课后个别点拨。`,
      affectedRecordIds: pat.affectedRecordIds,
      sampleSizeWarning: true
    });
  }

  // Deduplicate abstentions by topic
  const dedupedAbstentions: AbstentionItem[] = [];
  const seenAbsTopics = new Set<string>();
  for (const abs of abstentionsAndLimitations) {
    if (seenAbsTopics.has(abs.topic)) continue;
    seenAbsTopics.add(abs.topic);
    dedupedAbstentions.push(abs);
  }
  abstentionsAndLimitations.length = 0;
  abstentionsAndLimitations.push(...dedupedAbstentions);

  const promptTokens = result.modelCalls.reduce((s, c) => s + (c.promptTokens ?? 0), 0);
  const completionTokens = result.modelCalls.reduce((s, c) => s + (c.completionTokens ?? 0), 0);
  const reasoningTokens = result.modelCalls.reduce((s, c) => s + (c.reasoningTokens ?? 0), 0);

  const rawSubmission: DiagnosticEvalSubmission = {
    contractVersion: EVAL_CONTRACT_VERSION,
    metadata: {
      systemId,
      architectureName: "Arch-C Cross-Script Contrastive Diagnostic Engine",
      runId,
      templateId: slice.templateId,
      datasetSliceId: slice.sliceId,
      modelName: result.modelName,
      generatedAt: result.generatedAt,
      durationMs: result.totalDurationMs,
      llmCallCount: result.modelCalls.length,
      ...(promptTokens > 0 ? { promptTokens } : {}),
      ...(completionTokens > 0 ? { completionTokens } : {}),
      ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
      ...(params.ablationTag ? { ablationTag: params.ablationTag } : { ablationTag: result.ablationMode })
    },
    sampleScopeAssessment,
    cohortMetricsClaimed: {
      sampleCount: stage1.effectiveCount,
      meanScore: stage1.summary.meanScore,
      totalMaxScore: stage1.maxScore,
      fullScoreCount: stage1.summary.fullScoreCount,
      zeroScoreCount: stage1.summary.zeroScoreCount,
      subquestionScoreRates
    },
    executiveSummary: sanitizeTeacherFacingProse(playbook.executiveSummary),
    findings,
    hiddenSubgroups,
    classroomPlaybook: {
      openingEntryPoint: sanitizeTeacherFacingProse(playbook.openingEntryPoint),
      lectureSteps,
      anonymizedContrastPairs,
      stratifiedInterventions
    },
    abstentionsAndLimitations,
    architectureExtensions: {
      engineVersion: result.engineVersion,
      ablationMode: result.ablationMode,
      stage2PairCounts: stage2.pairCountsByType,
      stage2SameScoreSplitsCount: stage2.sameScoreSplits.length,
      stage2CrossItemContingencies: stage2.crossItemContingencies,
      stage3AbstainedCount: stage3.filter((d) => d.abstained).length,
      stage4BackProjectedPatternCount: stage4Patterns.length,
      modelCalls: result.modelCalls
    }
  };

  rawSubmission.renderedMarkdown = renderBlindedMarkdown(rawSubmission);
  return validateSubmission(rawSubmission);
}
