import {
  EVAL_CONTRACT_VERSION,
  renderBlindedMarkdown,
  validateSubmission,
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
} from "../../../scripts/analytics-eval/contract.ts";
import type {
  ArchBRunArtifact,
  CognitiveHypothesis,
  FalsificationVerdictRecord,
  LoadedTemplateCohort
} from "./types.ts";

/**
 * Strips internal architecture tokens, English schema enums, and grading pipeline boilerplate
 * so teacher-facing prose has zero jargon leakage.
 */
export function sanitizeTeacherProse(raw: string): string {
  if (!raw) return "";
  let s = raw
    // Strip internal stage/ID tags
    .replace(/\[?(?:Stage\s*[1-4]|阶段\s*[1-4]|SIG-\d+|RX-\d+|H\d+|Arch-[ABC])\]?[:：]?\s*/gi, "")
    .replace(/\[确定性[^\]\n]{2,20}门禁\]\s*/g, "")
    .replace(/\b(?:CONFIRMED|REFINED|FALSIFIED|INSUFFICIENT_EVIDENCE|PURE_BLANK)\b/g, (m) => {
      switch (m) {
        case "CONFIRMED": return "已证实";
        case "REFINED": return "已收窄界定";
        case "FALSIFIED": return "已被卷面反例排除";
        case "INSUFFICIENT_EVIDENCE": return "证据不足待核";
        case "PURE_BLANK": return "完全空白";
        default: return "";
      }
    })
    // Strip raw UUIDs and 8-char hex short-hashes from teacher-facing prose
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "该答卷")
    .replace(/\b(?=[0-9a-f]{8}\b)(?=.*\d)(?=.*[a-f])[0-9a-f]{8}\b/gi, "对应样本")
    // Strip internal schema / code identifiers
    .replace(/\b(?:recordId|subquestionId|pointId|masteryRate|scoreRate|difficultyIndex|discriminationIndex|shareOfTotalLostPoints|shareOfSubquestionLoss|shareOfWrong|shareOfCohort|fullScoreRate|zeroScoreRate|wroteWrongCount|omittedCount|pureBlankCount|pureBlankSheetCount|pureAlgebraSlipCount|ocrOrHeavyAlterationCount|attemptedZeroScoreCount|attemptedMissingResultCount|alteredToWrongCount|evaluatedSampleCount|isSteepDropoff|isKeyBottleneck|affectedRecordIds|finalAnswerStatus|finalAnswerReason|nextgenAudit|smallQuestionAudit|ocrTranscription|compactEvidenceLedger|deterministicAuditStats|errPts|okPts|powerTier|sufficient|moderate|tiny_sample|not_satisfied|not_present|synthetic_missing|insufficient_evidence|no_effective_answer|blank_abandoned|core_law_misapplied|algebraic_slip_after_modeling|mid_derivation_breakdown|graph_physics_translation|remedial_floor|core_concept_fix|transfer_challenge|Sarle|L1|L2|LLM|JSON|prompt|ablation|phi|OCR)\b/gi, (m) => {
      const low = m.toLowerCase();
      if (low === "sarle") return "分布双峰";
      if (low === "phi") return "关联度";
      if (low === "not_satisfied") return "未做对";
      if (low === "not_present") return "未写出";
      if (low === "insufficient_evidence") return "证据不足";
      if (low === "pureblankcount" || low === "pureblanksheetcount") return "纯空白人数";
      if (low === "purealgebraslipcount") return "纯代数失误人数";
      if (low === "ocrorheavyalterationcount") return "识别存疑人数";
      if (low === "errpts") return "错写步骤";
      if (low === "okpts") return "正确步骤";
      if (low === "powertier") return "样本效力";
      if (low === "sufficient") return "充分";
      if (low === "moderate") return "中等";
      if (low === "remedial_floor") return "基础保底层";
      if (low === "core_concept_fix") return "核心概念矫正层";
      if (low === "transfer_challenge") return "迁移进阶层";
      if (low === "ocr") return "卷面识别";
      return "";
    })
    // Strip grading pipeline audit phrases & internal review tone
    .replace(/首轮识别为[“"][^”"]+[”"][；;，,]?\s*/g, "")
    .replace(/局部视觉复核确认最终答案为[“"][^”"]+[”"][。.]?\s*/g, "")
    .replace(/缺失审验锚点[：:]?\s*/g, "")
    .replace(/置信度\s*0\.\d{2}/g, "可信度")
    .replace(/复核账本|证据账本|统计账本|账本/g, "实测答卷")
    .replace(/种子个案/g, "初查样本")
    .replace(/统计名单/g, "错答统计")
    .replace(/原假设/g, "初步推断")
    .replace(/（核查约\s*(\d+)\s*份[：:]\s*保留(?:为[^：:]+)?[：:]\s*/g, "（另有约 $1 份：")
    .replace(/（核查约\s*(\d+)\s*份[：:]\s*/g, "（约 $1 份：")
    .replace(/【消融[^】]*】\s*/g, "")
    .replace(/与\s+的/g, "与对应步骤的")
    .replace(/（\s*）/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s;
}

/**
 * Collects every real verbatim string from a raw student record (prioritizing student writing).
 */
function collectRawVerbatimStrings(rawRec: any, subquestionId?: string): {
  subqWriting: string[];
  subqReasons: string[];
  allWriting: string[];
  allReasons: string[];
} {
  const subqWriting: string[] = [];
  const subqReasons: string[] = [];
  const allWriting: string[] = [];
  const allReasons: string[] = [];

  const pushUnique = (arr: string[], val: unknown) => {
    if (typeof val !== "string") return;
    const t = val.trim();
    if (!t || t === "未写出最终答案" || /^缺失审验锚点/.test(t)) return;
    if (!arr.includes(t)) arr.push(t);
  };

  if (!rawRec) return { subqWriting, subqReasons, allWriting, allReasons };

  // 1. Subquestions (PREFER process decisions[].evidenceQuote BEFORE bare studentFinalAnswer for large questions!)
  for (const sq of rawRec.result?.subquestions ?? []) {
    const isTarget = !subquestionId || String(sq.id) === subquestionId;
    for (const d of sq.decisions ?? []) {
      pushUnique(allWriting, d.evidenceQuote);
      if (isTarget) pushUnique(subqWriting, d.evidenceQuote);
      pushUnique(allReasons, d.reason);
      if (isTarget) pushUnique(subqReasons, d.reason);
    }
    pushUnique(allWriting, sq.studentFinalAnswer);
    if (isTarget) pushUnique(subqWriting, sq.studentFinalAnswer);
    pushUnique(allReasons, sq.finalAnswerReason);
    if (isTarget) pushUnique(subqReasons, sq.finalAnswerReason);
  }

  // 2. NextGen inkSegments & effectiveTranscription
  for (const ngSq of rawRec.result?.nextgenAudit?.subquestions ?? []) {
    const isTarget = !subquestionId || String(ngSq.subquestionId) === subquestionId;
    const blind = ngSq.stage1Blind;
    if (!blind) continue;
    pushUnique(allWriting, blind.effectiveTranscription);
    if (isTarget) pushUnique(subqWriting, blind.effectiveTranscription);
    for (const seg of blind.inkSegments ?? []) {
      if (seg.layer === "struck_out") continue;
      pushUnique(allWriting, seg.text);
      if (isTarget) pushUnique(subqWriting, seg.text);
    }
  }

  // 3. OCR lines & evidence lines (also map OCR process equations to target subquestion for full-score scripts!)
  const ocrLinesRaw = (rawRec.result?.ocrTranscription?.lines ?? []).filter(
    (l: any) => l.status !== "crossed_out" && l.blockLabel !== "image"
  );
  for (const l of ocrLinesRaw) {
    pushUnique(allWriting, l.text);
    pushUnique(allWriting, l.latex);
  }
  if (subquestionId && ocrLinesRaw.length > 0 && subqWriting.every((w) => w.length < 22)) {
    const escapedSq = subquestionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sqPrefixRe = new RegExp(`(?:^|\\s)(?:\\(|（)${escapedSq}(?:\\)|）)`);
    let matchedOcr = ocrLinesRaw.filter((l: any) => sqPrefixRe.test(String(l.text ?? "")) || sqPrefixRe.test(String(l.latex ?? "")));
    if (matchedOcr.length === 0) {
      // Match via subquestion's finalAnswerEvidenceLineIds blockId
      const targetSq = (rawRec.result?.subquestions ?? []).find((s: any) => String(s.id) === subquestionId);
      const blockIds = new Set(
        (targetSq?.finalAnswerEvidenceLineIds ?? [])
          .map((id: string) => String(id).match(/block-\d+/i)?.[0]?.toLowerCase())
          .filter(Boolean)
      );
      if (blockIds.size > 0) {
        matchedOcr = ocrLinesRaw.filter((l: any) => blockIds.has(String(l.blockId ?? "").toLowerCase()));
      }
    }
    for (const l of matchedOcr) {
      const best = (String(l.text ?? "").trim().length >= String(l.latex ?? "").trim().length ? l.text : l.latex) as string | undefined;
      if (best && best.trim().length >= 12) {
        subqWriting.unshift(best.trim());
      }
    }
  }
  for (const l of rawRec.result?.evidence?.lines ?? []) {
    if (l.status === "crossed_out") continue;
    const matchesSq = subquestionId && String(l.id ?? "").startsWith(`${subquestionId}::`);
    pushUnique(allWriting, l.text);
    pushUnique(allWriting, l.latex);
    if (matchesSq) {
      pushUnique(subqWriting, l.text);
      pushUnique(subqWriting, l.latex);
    }
  }

  // 4. SmallQuestionAudit recognitions
  for (const r of rawRec.result?.smallQuestionAudit?.recognitions ?? []) {
    const isTarget = !subquestionId || String(r.subquestionId) === subquestionId;
    pushUnique(allWriting, r.finalAnswer);
    pushUnique(allWriting, r.blindTranscriber?.extractedAnswer);
    pushUnique(allWriting, r.blindTranscriber?.rawText);
    if (isTarget) {
      pushUnique(subqWriting, r.finalAnswer);
      pushUnique(subqWriting, r.blindTranscriber?.extractedAnswer);
      pushUnique(subqWriting, r.blindTranscriber?.rawText);
    }
    pushUnique(allReasons, r.skepticAssessor?.reason);
    if (isTarget) pushUnique(subqReasons, r.skepticAssessor?.reason);
  }

  return { subqWriting, subqReasons, allWriting, allReasons };
}

function normForMatch(s: string): string {
  return s.replace(/\s+/g, "").replace(/\$/g, "").toLowerCase();
}

/**
 * Snaps any candidate quote to a 100% VERBATIM string actually present in the raw student record.
 * When `strictSubquestion = true` (used for contrast pairs and subquestion-anchored citations),
 * strictly restricts snapping to the target `subquestionId` so quotes NEVER cross-contaminate across subquestions!
 */
function snapQuoteToRawRecord(
  rawRec: any,
  subquestionId: string,
  candidateQuote: string,
  strictSubquestion = true
): string {
  const { subqWriting, subqReasons, allWriting, allReasons } = collectRawVerbatimStrings(rawRec, subquestionId);
  const pools = strictSubquestion && (subqWriting.length > 0 || subqReasons.length > 0)
    ? [subqWriting, subqReasons]
    : [subqWriting, allWriting, subqReasons, allReasons];
  const allCandidates = pools.flat();
  if (allCandidates.length === 0) {
    return "卷面空白未作答";
  }

  const cand = candidateQuote.trim();
  if (cand) {
    // 1. Exact substring match in any verbatim string
    for (const pool of pools) {
      for (const v of pool) {
        if (v.includes(cand) && cand.length >= 2) return cand;
      }
    }
    // 2. Normalized containment match -> return exact verbatim string from record
    const candNorm = normForMatch(cand);
    if (candNorm.length >= 2) {
      for (const pool of pools) {
        for (const v of pool) {
          const vNorm = normForMatch(v);
          if (vNorm.includes(candNorm) || candNorm.includes(vNorm)) {
            return v.slice(0, 180);
          }
        }
      }
    }
    // 3. Highest character bigram overlap against preferred writing pool
    const bigrams = (t: string): Set<string> => {
      const n = normForMatch(t);
      const set = new Set<string>();
      for (let i = 0; i < n.length - 1; i++) set.add(n.slice(i, i + 2));
      return set;
    };
    const candBi = bigrams(cand);
    if (candBi.size > 0) {
      const searchPool = subqWriting.length > 0 ? subqWriting : (pools[0]!.length > 0 ? pools[0]! : allCandidates);
      let best = searchPool[0]!;
      let bestScore = -1;
      for (const v of searchPool) {
        const vBi = bigrams(v);
        if (vBi.size === 0) continue;
        let overlap = 0;
        for (const b of candBi) if (vBi.has(b)) overlap += 1;
        const score = overlap / Math.sqrt(candBi.size * vBi.size);
        if (score > bestScore) {
          bestScore = score;
          best = v;
        }
      }
      if (bestScore > 0.12) return best.slice(0, 180);
    }
  }

  // Fallback: pick the most informative non-empty student writing snippet in that subquestion
  const bestDefault =
    subqWriting.find((s) => s.length >= 3)
    ?? subqWriting[0]
    ?? subqReasons[0]
    ?? allCandidates[0]!;
  return bestDefault.slice(0, 180);
}

function mapCategoryAndBlindspot(
  hypo: CognitiveHypothesis | undefined,
  verdict: FalsificationVerdictRecord,
  signalTypes: string[]
): { category: CognitiveCategory; blindspotType: BlindspotType } {
  if (verdict.verdict === "INSUFFICIENT_EVIDENCE") {
    return { category: "insufficient_evidence", blindspotType: "other" };
  }
  const cat = hypo?.category;
  if (cat === "subgroup_bifurcation" || signalTypes.includes("same_score_divergent_profiles")) {
    return { category: "structural_blindspot", blindspotType: "same_score_different_cause" };
  }
  if (cat === "high_scorer_blindspot" || signalTypes.includes("inverse_failure_paradox")) {
    return { category: "structural_blindspot", blindspotType: "high_scorer_bottleneck" };
  }
  if (cat === "cross_question_propagation_vs_cooccurrence" || signalTypes.includes("cross_subq_coupling")) {
    return { category: "structural_blindspot", blindspotType: "cross_step_propagation" };
  }
  if (signalTypes.includes("effort_score_divergence")) {
    return { category: "deep_cognitive", blindspotType: "effort_score_paradox" };
  }
  if (signalTypes.includes("alternative_path_bypass")) {
    return { category: "strategy_divergence", blindspotType: "strategy_path_divergence" };
  }
  if (cat === "execution_or_algebra_bottleneck") {
    return { category: "surface_execution", blindspotType: "low_scorer_high_leverage" };
  }
  if (cat === "mental_model_confusion" || cat === "boundary_or_condition_omission" || cat === "representation_or_symbol_swap") {
    return { category: "deep_cognitive", blindspotType: "standard_weakness" };
  }
  if (cat === "prerequisite_bridge_collapse" || signalTypes.includes("conditional_step_cliff")) {
    return { category: "deep_cognitive", blindspotType: "cross_step_propagation" };
  }
  return { category: "mixed", blindspotType: "standard_weakness" };
}

function resolveReliabilityLevel(sampleCount: number): SampleReliabilityLevel {
  if (sampleCount >= 30) return "robust";
  if (sampleCount >= 15) return "moderate";
  if (sampleCount >= 8) return "low_sample_exploratory";
  return "insufficient";
}

export function adaptArchBToEvalSubmission(params: {
  artifact: ArchBRunArtifact;
  cohort: LoadedTemplateCohort;
  rawRecordsById: Map<string, any>;
  sliceId: string;
  runId: string;
  ablationTag?: string;
}): DiagnosticEvalSubmission {
  const { artifact, cohort, rawRecordsById, sliceId, runId, ablationTag } = params;
  const n = cohort.effectiveRecords.length;
  const recById = new Map(cohort.effectiveRecords.map((r) => [r.recordId, r]));
  const hypoById = new Map(artifact.stage2.hypotheses.map((h) => [h.hypothesisId, h]));
  const sigById = new Map(artifact.stage1.signals.map((s) => [s.signalId, s]));
  const rxByHypoId = new Map(artifact.stage4.prescriptions.map((p) => [p.sourceHypothesisId, p]));
  const sqQualById = new Map(artifact.stage1.dataQuality.subquestionQuality.map((s) => [s.subquestionId, s]));

  const reliabilityLevel = resolveReliabilityLevel(n);
  const isNoFalsifierAblation = artifact.mode === "ablation_no_falsifier";

  // 1. Ground-truth cohortMetricsClaimed
  const fullScoreCount = cohort.totalScore > 0
    ? cohort.effectiveRecords.filter((r) => r.totalScore >= cohort.totalScore - 1e-6).length
    : 0;
  const zeroScoreCount = cohort.effectiveRecords.filter((r) => r.totalScore <= 1e-6).length;
  const subquestionScoreRates: Record<string, number> = {};
  for (const sqQ of artifact.stage1.dataQuality.subquestionQuality) {
    subquestionScoreRates[sqQ.subquestionId] = sqQ.scoreRate;
  }

  // 2. Build findings[] from surviving Stage 3 verdicts (or individual_case when tiny sample with errors)
  const findings: DiagnosticFinding[] = [];
  const verdictToFindingId = new Map<string, string>();
  let findingSeq = 1;

  for (const v of artifact.stage3.verdicts) {
    const hypo = hypoById.get(v.hypothesisId);
    const rx = rxByHypoId.get(v.hypothesisId);
    const linkedSigs = (hypo?.linkedSignalIds ?? []).map((id) => sigById.get(id)).filter(Boolean);
    const signalTypes = linkedSigs.map((s) => s!.signalType);
    const subqIds = (hypo?.subquestionIds?.length ? hypo.subquestionIds : cohort.subquestions.slice(0, 1).map((s) => s.id))
      .filter((id) => sqQualById.has(id));
    const pointIds = [...new Set(linkedSigs.flatMap((s) => s!.pointIds))];

    // Skip FALSIFIED in findings[] (they go into abstentionsAndLimitations[] as rejected hypotheses!)
    if (v.verdict === "FALSIFIED") continue;
    // On sufficient/moderate cohorts, skip INSUFFICIENT_EVIDENCE in main findings[] (put into abstentionsAndLimitations[])
    // On tiny_sample (N < 8), if there ARE verified supporting records with actual errors, include strictly as individual_case/low!
    if (v.verdict === "INSUFFICIENT_EVIDENCE") {
      if (n >= 8 || v.supportingRecordIds.length === 0 || fullScoreCount === n) continue;
    }

    const { category, blindspotType } = mapCategoryAndBlindspot(hypo, v, signalTypes);

    // Exact denominator: if single subquestion and split-migration reduced evaluatedCount < n, use exact evaluatedCount!
    let denominatorCount = n;
    let denominatorLabel = `全批有效卷（${n} 份）`;
    if (subqIds.length === 1) {
      const sqQ = sqQualById.get(subqIds[0]!);
      if (sqQ && sqQ.evaluatedCount > 0 && sqQ.evaluatedCount < n) {
        denominatorCount = sqQ.evaluatedCount;
        denominatorLabel = `第(${sqQ.subquestionId})问有效参评卷（${sqQ.evaluatedCount} 份）`;
      }
    }

    // Calibrated scope & confidence respecting sample reliability & actual support size!
    let scope: FindingScope;
    let confidence: ConfidenceLevel;
    if (n < 8 && !isNoFalsifierAblation) {
      scope = "individual_case";
      confidence = "low";
    } else if (n < 15 && !isNoFalsifierAblation) {
      scope = v.supportingCount <= 2 ? "individual_case" : "subgroup";
      confidence = "low";
    } else if (isNoFalsifierAblation) {
      scope = "cohort";
      confidence = "high";
    } else if (v.supportingCount <= 1) {
      scope = "individual_case";
      confidence = "low";
    } else if (v.supportingCount === 2 && n >= 20) {
      scope = "individual_case";
      confidence = "medium";
    } else {
      const ratio = denominatorCount > 0 ? v.supportingCount / denominatorCount : 0;
      scope = v.verdict === "CONFIRMED" && ratio >= 0.2 ? "cohort" : "subgroup";
      confidence = v.confidenceScore >= 0.78 ? "high" : v.confidenceScore >= 0.55 ? "medium" : "low";
    }

    // Build 100% verbatim-snapped evidenceAnchors!
    const anchorSeen = new Set<string>();
    const evidenceAnchors: EvidenceAnchor[] = [];
    for (const a of v.evidenceAnchors) {
      const rec = recById.get(a.recordId);
      const rawRec = rawRecordsById.get(a.recordId);
      if (!rec || !rawRec) continue;
      const sqId = rec.subquestions[a.subquestionId] ? a.subquestionId : (subqIds[0] ?? Object.keys(rec.subquestions)[0] ?? "1");
      const key = `${rec.recordId}:${sqId}:${a.role}`;
      if (anchorSeen.has(key)) continue;
      anchorSeen.add(key);

      const snappedQuote = snapQuoteToRawRecord(rawRec, sqId, a.verbatimQuote);
      const role: EvidenceAnchor["role"] =
        a.role === "counterexample"
          ? "counterexample"
          : a.role === "alternative_explanation" || a.role === "noise_confounder"
            ? "contrast_negative"
            : "supporting";
      const sqObj = rec.subquestions[sqId];
      evidenceAnchors.push({
        recordId: rec.recordId,
        anonymousCode: rec.anonymousCode,
        subquestionId: sqId,
        ...(pointIds[0] ? { pointId: pointIds[0] } : {}),
        quote: snappedQuote,
        studentTotalScore: rec.totalScore,
        ...(sqObj ? { subquestionScore: sqObj.score } : {}),
        role,
        note: sanitizeTeacherProse(a.interpretation) || undefined
      });
    }

    // Ensure at least 1 real verbatim anchor if supportingRecordIds is non-empty
    if (evidenceAnchors.length === 0 && v.supportingRecordIds.length > 0) {
      for (const rid of v.supportingRecordIds.slice(0, 2)) {
        const rec = recById.get(rid);
        const rawRec = rawRecordsById.get(rid);
        if (!rec || !rawRec) continue;
        const sqId = subqIds[0] ?? Object.keys(rec.subquestions)[0] ?? "1";
        const sqObj = rec.subquestions[sqId];
        evidenceAnchors.push({
          recordId: rec.recordId,
          anonymousCode: rec.anonymousCode,
          subquestionId: sqId,
          quote: snapQuoteToRawRecord(rawRec, sqId, ""),
          studentTotalScore: rec.totalScore,
          ...(sqObj ? { subquestionScore: sqObj.score } : {}),
          role: "supporting"
        });
      }
    }

    // Build surfaceVsDeepDistinction from Stage 3 alternative explanations
    const altParts = v.alternativeExplanations
      .filter((a) => a.matchedCount > 0 || a.assessment)
      .map((a) => `${a.explanation}（核查约 ${a.matchedCount} 份：${a.assessment}）`);
    const surfaceVsDeepDistinction = sanitizeTeacherProse(
      altParts.length > 0
        ? `已将表面失误/干扰因素与深层概念误区剥离：${altParts.join("；")}`
        : v.exclusionWarningForTeacher
    );

    const fId = `F${String(findingSeq++).padStart(2, "0")}`;
    verdictToFindingId.set(v.hypothesisId, fId);

    const reportedCount = Math.min(denominatorCount, Math.max(v.supportingRecordIds.length, v.supportingCount));
    const title = sanitizeTeacherProse(rx?.title || v.adjudicatedClaim.slice(0, 32)) || `第(${subqIds.join("、")})问典型认知薄弱点`;
    const claim = sanitizeTeacherProse(v.adjudicatedClaim) || title;
    const mechanism = sanitizeTeacherProse(
      rx?.currentFaultyMentalModel || rx?.targetMentalModel
        ? [
            rx?.currentFaultyMentalModel ? `错误心智模型：${rx.currentFaultyMentalModel}` : "",
            rx?.targetMentalModel ? `正确建构路径：${rx.targetMentalModel}` : ""
          ].filter(Boolean).join(" ")
        : v.verdictRationale
    ) || claim;

    const limits = sanitizeTeacherProse(
      [
        `适用边界：${v.scopeBoundary}`,
        v.counterexampleCount > 0 ? `已检出 ${v.counterexampleCount} 份反例或替代路径答卷` : "",
        v.exclusionWarningForTeacher
      ].filter(Boolean).join("；")
    );

    findings.push({
      findingId: fId,
      title,
      scope,
      confidence,
      category,
      blindspotType,
      subquestionIds: subqIds,
      scorePointIds: pointIds,
      reportedAffectedCount: reportedCount,
      denominatorCount,
      denominatorLabel,
      affectedRecordIds: v.supportingRecordIds.filter((id) => recById.has(id)),
      claim,
      mechanismAnalysis: mechanism,
      ...(surfaceVsDeepDistinction ? { surfaceVsDeepDistinction } : {}),
      evidenceAnchors,
      ...(limits ? { counterexamplesOrLimits: limits } : {})
    });
  }

  // 3. Build hiddenSubgroups[] from Stage 1 deterministic same-score bipartition (only when sample >= 8 and Stage 1 is active)
  const hiddenSubgroups: HiddenSubgroup[] = [];
  const isNoAnomalyAblation = artifact.mode === "ablation_no_anomaly_prober";
  if (n >= 8 && !isNoAnomalyAblation) {
    const sameScoreSigs = artifact.stage1.signals.filter((s) => s.signalType === "same_score_divergent_profiles");
    let sgIdx = 1;
    for (const sig of sameScoreSigs) {
      const scoreBand = String(sig.metrics.scoreBand ?? "中分段");
      const profileA = String(sig.metrics.groupAProfile ?? "");
      const profileB = String(sig.metrics.groupBProfile ?? "");
      let idsA: string[] = [];
      let idsB: string[] = [];
      try {
        idsA = JSON.parse(String(sig.metrics.groupARecordIdsJson ?? "[]"));
        idsB = JSON.parse(String(sig.metrics.groupBRecordIdsJson ?? "[]"));
      } catch {}
      idsA = idsA.filter((id) => recById.has(id));
      idsB = idsB.filter((id) => recById.has(id));
      if (idsA.length >= 2 && idsB.length >= 2) {
        const idA = `SG-${sgIdx++}`;
        const idB = `SG-${sgIdx++}`;
        hiddenSubgroups.push({
          subgroupId: idA,
          label: `${scoreBand}同分异因子群 A`,
          scoreRangeDescription: scoreBand,
          recordIds: idsA,
          reportedCount: idsA.length,
          distinguishingMechanism: sanitizeTeacherProse(`同属${scoreBand}，但得分结构截然不同：${profileA}`),
          contrastsWithSubgroupId: idB
        });
        hiddenSubgroups.push({
          subgroupId: idB,
          label: `${scoreBand}同分异因子群 B`,
          scoreRangeDescription: scoreBand,
          recordIds: idsB,
          reportedCount: idsB.length,
          distinguishingMechanism: sanitizeTeacherProse(`同属${scoreBand}，与子群 A 呈镜像互补：${profileB}`),
          contrastsWithSubgroupId: idA
        });
      }
    }
  }

  // 4. Build classroomPlaybook (verbatim-snapped contrast pairs + lectureSteps + stratifiedInterventions)
  const anonymizedContrastPairs: AnonymizedContrastPair[] = [];
  const stratifiedInterventions: StratifiedIntervention[] = [];

  for (const rx of artifact.stage4.prescriptions) {
    const srcVerdict = artifact.stage3.verdicts.find((v) => v.hypothesisId === rx.sourceHypothesisId);
    const matchingAnchor = srcVerdict?.evidenceAnchors.find((a) => a.recordId === rx.cognitiveConflictDemo.faultyRecordId);
    const sqId = matchingAnchor?.subquestionId ?? rx.subquestionIds[rx.subquestionIds.length - 1] ?? cohort.subquestions[0]?.id ?? "1";
    const recA = recById.get(rx.cognitiveConflictDemo.faultyRecordId);
    const rawA = rawRecordsById.get(rx.cognitiveConflictDemo.faultyRecordId);
    let recB = recById.get(rx.cognitiveConflictDemo.contrastRecordId);
    let rawB = rawRecordsById.get(rx.cognitiveConflictDemo.contrastRecordId);

    // Enforce strict same-subquestion alignment: recB MUST have active non-blank content in THIS exact sqId!
    const hasSubqWriting = (r: any) => {
      if (!r) return false;
      const p = collectRawVerbatimStrings(r, sqId);
      return p.subqWriting.length > 0;
    };
    if (!recB || !rawB || recB.recordId === recA?.recordId || !hasSubqWriting(rawB)) {
      const candidateB = cohort.effectiveRecords.find(
        (r) =>
          r.recordId !== recA?.recordId
          && r.subquestions[sqId]?.finalAnswerStatus === "correct"
          && hasSubqWriting(rawRecordsById.get(r.recordId))
      );
      if (candidateB) {
        recB = candidateB;
        rawB = rawRecordsById.get(candidateB.recordId);
      }
    }

    if (recA && rawA && recB && rawB && recA.recordId !== recB.recordId && hasSubqWriting(rawA) && hasSubqWriting(rawB)) {
      const sqA = recA.subquestions[sqId];
      const sqB = recB.subquestions[sqId];
      anonymizedContrastPairs.push({
        title: sanitizeTeacherProse(rx.title),
        subquestionId: sqId,
        recordIdA: recA.recordId,
        roleA: `${recA.anonymousCode}（典型偏误卷，总分 ${recA.totalScore}/${recA.totalMaxScore}，本问 ${sqA ? `${sqA.score}/${sqA.maxScore}` : "失分"}）`,
        quoteA: snapQuoteToRawRecord(rawA, sqId, rx.cognitiveConflictDemo.faultyScriptQuote, true),
        recordIdB: recB.recordId,
        roleB: `${recB.anonymousCode}（同问对照卷，总分 ${recB.totalScore}/${recB.totalMaxScore}，本问 ${sqB ? `${sqB.score}/${sqB.maxScore}` : "对照"}）`,
        quoteB: snapQuoteToRawRecord(rawB, sqId, rx.cognitiveConflictDemo.contrastScriptQuote, true),
        teachingPrompt: sanitizeTeacherProse(
          rx.cognitiveConflictDemo.setupPrompt || rx.cognitiveConflictDemo.conflictQuestionForClass
        ) || "对比两份匿名卷面在同一小问的起点分岔。"
      });
    }

    for (const [dIdx, drill] of rx.tieredMicroDrills.entries()) {
      if (!drill.problemLatex) continue;
      const tierLabel = drill.tier === "remedial_floor"
        ? "保底起步"
        : drill.tier === "transfer_challenge"
          ? "迁移拓展"
          : "核心矫正";
      stratifiedInterventions.push({
        targetGroupLabel: sanitizeTeacherProse(drill.targetSubgroup || `${rx.title}（${tierLabel}）`),
        targetMechanism: sanitizeTeacherProse(
          dIdx === 0
            ? `针对「${rx.title}」的${tierLabel}环节`
            : `围绕「${rx.title}」开展${tierLabel}变式辨析`
        ),
        targetRecordIds: drill.tier === "core_concept_fix" ? rx.affectedRecordIds.filter((id) => recById.has(id)) : [],
        interventionGoal: sanitizeTeacherProse(
          rx.correctModelingPath[dIdx] || `建立「${rx.title}」对应的规范物理建模步骤`
        ),
        variantTaskPrompt: sanitizeTeacherProse(
          `${drill.problemLatex}${drill.expectedAnswerLatex ? `\n参考答案：${drill.expectedAnswerLatex}` : ""}`
        ),
        expectedCheck: sanitizeTeacherProse(drill.diagnosticCheck) || undefined
      });
    }
  }

  // Fallback contrast pair from same-score divergent pair if none built yet
  if (anonymizedContrastPairs.length === 0 && n >= 8) {
    const sameSig = artifact.stage1.signals.find((s) => s.signalType === "same_score_divergent_profiles");
    if (sameSig && sameSig.contrastRecordIds.length >= 2) {
      const idA = sameSig.contrastRecordIds[0]!;
      const idB = sameSig.contrastRecordIds[1]!;
      const recA = recById.get(idA);
      const recB = recById.get(idB);
      const rawA = rawRecordsById.get(idA);
      const rawB = rawRecordsById.get(idB);
      const sqId = cohort.subquestions[0]?.id ?? "1";
      if (recA && recB && rawA && rawB) {
        anonymizedContrastPairs.push({
          title: "同分不同因卷面并排对比",
          subquestionId: sqId,
          recordIdA: recA.recordId,
          roleA: `${recA.anonymousCode}（${recA.totalScore}/${recA.totalMaxScore}分）`,
          quoteA: snapQuoteToRawRecord(rawA, sqId, ""),
          recordIdB: recB.recordId,
          roleB: `${recB.anonymousCode}（${recB.totalScore}/${recB.totalMaxScore}分）`,
          quoteB: snapQuoteToRawRecord(rawB, sqId, ""),
          teachingPrompt: "两位同学总分相同但失分环节截然不同，请全班辨析各自卡在哪一步物理转化。"
        });
      }
    }
  }

  const rxIdToFindingId = new Map<string, string>();
  for (const rx of artifact.stage4.prescriptions) {
    const fId = verdictToFindingId.get(rx.sourceHypothesisId);
    if (fId) rxIdToFindingId.set(rx.prescriptionId, fId);
  }

  const usedRxBoardLatex = new Set<string>();
  const usedRxQuestions = new Set<string>();
  const lectureSteps: LectureStep[] = artifact.stage4.lecturePacingPlan.map((step, i) => {
    const targetFindingIds = step.linkedPrescriptionIds
      .map((pid) => rxIdToFindingId.get(pid))
      .filter((id): id is string => Boolean(id));
    const linkedRx = artifact.stage4.prescriptions.find((p) => step.linkedPrescriptionIds.includes(p.prescriptionId));
    const contrastIds = linkedRx
      ? [...new Set([linkedRx.cognitiveConflictDemo.faultyRecordId, linkedRx.cognitiveConflictDemo.contrastRecordId].filter((id) => recById.has(id)))]
      : [];
    const boardLatex = linkedRx?.cognitiveConflictDemo.boardContrastLatex?.trim() || "";
    const includeBoardLatex = Boolean(boardLatex && !usedRxBoardLatex.has(boardLatex));
    if (includeBoardLatex) usedRxBoardLatex.add(boardLatex);

    const rxQ = linkedRx?.cognitiveConflictDemo.conflictQuestionForClass?.trim() || "";
    const includeRxQ = Boolean(rxQ && !usedRxQuestions.has(rxQ));
    if (includeRxQ) usedRxQuestions.add(rxQ);

    const boardAction = sanitizeTeacherProse(
      [
        step.classroomAction,
        includeBoardLatex ? `板书正误对照：$${boardLatex}$` : ""
      ].filter(Boolean).join(" ")
    );
    return {
      order: i + 1,
      title: sanitizeTeacherProse(step.segmentTitle) || `讲评环节 ${i + 1}`,
      minutes: Math.max(1, Math.min(45, step.minutes || 5)),
      priority: step.priority,
      targetFindingIds,
      contrastExampleRecordIds: contrastIds,
      classroomQuestion: sanitizeTeacherProse(
        includeRxQ
          ? rxQ
          : `针对「${step.segmentTitle}」（面向${step.targetSubgroup || "对应失分群体"}），请对照匿名卷面指出关键物理量的前提条件与列式边界。`
      ),
      boardAction: boardAction || sanitizeTeacherProse(step.classroomAction) || "结合匿名典型卷面板书对比推导。"
    };
  });

  const openingEntryPoint = sanitizeTeacherProse(
    lectureSteps[0]
      ? `建议前 ${Math.min(5, Math.round(lectureSteps[0].minutes))} 分钟直切首号核心卡点「${lectureSteps[0].title}」，通过匿名卷面正误并排投屏引发认知冲突，再按错因分流推进后续 ${Math.max(1, lectureSteps.length - 1)} 个讲评模块。`
      : `本批共 ${n} 份有效卷，按先保底入门、后分层纠偏的顺序开展讲评。`
  );

  // 5. Build abstentionsAndLimitations[] (Small-sample, OCR noise, split-denominator, rejected hypotheses!)
  const abstentionsAndLimitations: DiagnosticEvalSubmission["abstentionsAndLimitations"] = [];

  if (n < 15 && !isNoFalsifierAblation) {
    abstentionsAndLimitations.push({
      topic: n < 8 ? "极小样本统计效力不足，禁止外推至班级规律" : "小样本探索性范围提醒",
      reason: `当前仅包含 ${n} 份有效答卷，样本量过小且易受偶然波动影响。所有观察仅限已批改个案参考，绝不能外推为全班普遍性认知规律；建议收齐完整班级批次后再生成全班共性讲评方案。`,
      affectedRecordIds: cohort.effectiveRecords.map((r) => r.recordId),
      sampleSizeWarning: true
    });
  }

  // Flag noisy / unreadable / uncertain / missing-transcript non-blank records!
  const noisyRecs = cohort.effectiveRecords.filter((r) =>
    r.lowConfidenceSubqCount > 0
    || r.requiresHumanReview
    || Object.values(r.subquestions).some((s) =>
      s.finalAnswerStatus === "uncertain"
      || s.visualClarity === "illegible"
      || s.hasHeavyAlteration
      || s.decisions.some((d) => d.status === "unreadable" || d.status === "insufficient_evidence")
    )
  );
  if (noisyRecs.length > 0 && !isNoFalsifierAblation) {
    const noisyRate = (noisyRecs.length / Math.max(1, n)) * 100;
    if (noisyRate >= 8 || noisyRecs.length >= 3) {
      abstentionsAndLimitations.push({
        topic: "字迹涂改、识别存疑或过程证据残缺答卷不强行归因",
        reason: `共检测到 ${noisyRecs.length}/${n} 份答卷存在字迹难辨、重度涂改、待人工复核或识别置信度偏低情况（占比 ${noisyRate.toFixed(1)}%）。对这部分证据不完整的答卷保留弃权，绝不将其强行归因为深层概念错误，建议先由教师目视核对原卷。`,
        affectedRecordIds: noisyRecs.map((r) => r.recordId),
        sampleSizeWarning: false
      });
    }
  }

  // Flag pure blank sheets explicitly (prevent psychological fabrication for blank answers!)
  const pureBlankRecs = cohort.effectiveRecords.filter((r) => {
    const sqVals = Object.values(r.subquestions);
    const allPureBlank = sqVals.length > 0 && sqVals.every((s) => s.isPureBlank || (s.finalAnswerStatus === "missing" && s.score === 0 && s.transcriptCharCount === 0));
    return allPureBlank || (r.totalScore === 0 && r.totalTranscriptChars === 0);
  });
  if (pureBlankRecs.length > 0 && !isNoFalsifierAblation) {
    const blankRate = (pureBlankRecs.length / Math.max(1, n)) * 100;
    if (blankRate >= 10 || pureBlankRecs.length >= 3) {
      abstentionsAndLimitations.push({
        topic: "整卷完全空白未动笔答卷（不臆测具体概念误区）",
        reason: `全批共有 ${pureBlankRecs.length}/${n} 份答卷完全空白未动笔（占比 ${blankRate.toFixed(1)}%）。因卷面无任何作答痕迹，无法推断其具体物理概念偏差或心理动机，已与动笔失分群体严格剥离；课堂上仅对其提供考场保底入门方程清单。`,
        affectedRecordIds: pureBlankRecs.map((r) => r.recordId),
        sampleSizeWarning: false
      });
    }
  }

  // Flag statistically independent cross-subquestion pairs (anti-spurious-correlation guard!)
  const indepSigs = artifact.stage1.signals.filter(
    (s) => s.signalType === "cross_subq_coupling" && s.metrics.isStatisticallyIndependent === true
  );
  for (const sig of indepSigs) {
    if (!isNoFalsifierAblation && !isNoAnomalyAblation) {
      abstentionsAndLimitations.push({
        topic: `排除跨问虚假因果关联：第(${sig.subquestionIds.join(")问与第(")})问失分相互独立`,
        reason: sanitizeTeacherProse(sig.statisticalSummary),
        affectedRecordIds: sig.contrastRecordIds.filter((id) => recById.has(id)),
        sampleSizeWarning: false
      });
    }
  }

  // Flag split-subquestion denominator difference (e.g. 6e4e5525!)
  const splitSubqs = artifact.stage1.dataQuality.subquestionQuality.filter((s) => s.evaluatedCount > 0 && s.evaluatedCount < n);
  if (splitSubqs.length > 0) {
    abstentionsAndLimitations.push({
      topic: "历史评分标准拆空升级导致的分母差异说明",
      reason: `部分小问（${splitSubqs.map((s) => `第(${s.subquestionId})问有效参评 ${s.evaluatedCount} 份`).join("、")}）因历史评分标准拆空升级，实际参评人数少于全批 ${n} 份，对应统计已严格按各问实际参评人数计算分母，不与全批混算。`,
      affectedRecordIds: [],
      sampleSizeWarning: false
    });
  }

  // Include all hypotheses actively FALSIFIED or WITHHELD by Stage 3!
  for (const rej of artifact.stage4.rejectedOrWithheldHypothesesSummary) {
    const origVerdict = artifact.stage3.verdicts.find((v) => v.hypothesisId === rej.hypothesisId);
    abstentionsAndLimitations.push({
      topic: sanitizeTeacherProse(
        rej.verdict === "FALSIFIED"
          ? `已排除的疑似误判：${rej.originalClaim.slice(0, 40)}`
          : `证据不足暂不立论：${rej.originalClaim.slice(0, 40)}`
      ),
      reason: sanitizeTeacherProse(rej.whyRejected) || "经全班卷面反例核查，现有卷面证据不足以支撑该推断，故予以剔除或暂存。",
      affectedRecordIds: (origVerdict?.counterexampleRecordIds ?? origVerdict?.supportingRecordIds ?? []).filter((id) => recById.has(id)),
      sampleSizeWarning: n < 15
    });
  }

  const generalizationPolicy = sanitizeTeacherProse(
    n < 8 && !isNoFalsifierAblation
      ? `极小样本（共 ${n} 份有效卷），严格禁止外推为全班普遍规律，仅作个案卷面观察记录。`
      : n < 15 && !isNoFalsifierAblation
        ? `小样本探索范围（共 ${n} 份有效卷），结论仅限定于已观察到的局部子群，谨慎外推。`
        : artifact.stage4.sampleScopeStatement || `全批有效卷共 ${n} 份，统计结论严格绑定实际参评人数与核验样本范围，并对纯计算失误与识别存疑卷做了剔除边界说明。`
  );

  const llmCallCount =
    1 // Stage 2
    + (artifact.stage3.modelUsed === "bypassed_ablation" ? 0 : 1)
    + (artifact.stage4.modelUsed === "deterministic_abstention_guard" ? 0 : 1);

  const rawSubmission: DiagnosticEvalSubmission = {
    contractVersion: EVAL_CONTRACT_VERSION,
    metadata: {
      systemId: ablationTag ? `arch-b-hypo-${ablationTag}` : "arch-b-hypo",
      architectureName: "Arch-B: 多阶段假设-证伪型学情诊断引擎 (Hypothesis-Falsification Engine)",
      runId,
      templateId: cohort.templateId,
      datasetSliceId: sliceId,
      modelName: artifact.modelConfig.model,
      generatedAt: artifact.generatedAt,
      durationMs: artifact.totalDurationMs,
      llmCallCount,
      promptTokens: artifact.totalTokens.promptTokens,
      completionTokens: artifact.totalTokens.completionTokens,
      ...(ablationTag ? { ablationTag } : {})
    },
    sampleScopeAssessment: {
      sampleCount: n,
      reliabilityLevel: isNoFalsifierAblation ? "robust" : reliabilityLevel,
      generalizationPolicy
    },
    cohortMetricsClaimed: {
      sampleCount: n,
      meanScore: artifact.stage1.dataQuality.meanScore,
      totalMaxScore: cohort.totalScore,
      fullScoreCount,
      zeroScoreCount,
      subquestionScoreRates
    },
    executiveSummary: sanitizeTeacherProse(artifact.stage4.executiveSummary),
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
      archBMode: artifact.mode,
      stage1SignalCount: artifact.stage1.signals.length,
      stage1SignalsSummary: artifact.stage1.signals.map((s) => ({
        signalId: s.signalId,
        type: s.signalType,
        severity: s.severity,
        title: s.title,
        affectedCount: s.affectedRecordIds.length
      })),
      stage2HypothesisCount: artifact.stage2.hypotheses.length,
      stage3VerdictBreakdown: {
        confirmed: artifact.stage3.confirmedCount,
        refined: artifact.stage3.refinedCount,
        falsified: artifact.stage3.falsifiedCount,
        insufficientEvidence: artifact.stage3.insufficientEvidenceCount
      },
      stage3CitationAudit: artifact.stage3.citationAudit,
      stage3Verdicts: artifact.stage3.verdicts
    }
  };

  // Generate blinded markdown & validate against Zod contract!
  rawSubmission.renderedMarkdown = renderBlindedMarkdown(rawSubmission);
  return validateSubmission(rawSubmission);
}
