import {
  CONTRASTIVE_PAIR_TYPE_LABELS,
  type ContrastivePair,
  type ContrastivePairType,
  type CrossItemContingencyMetric,
  type PairScriptSide,
  type RubricStepDescriptor,
  type SameScoreSubgroupSplit,
  type ScriptFingerprint,
  type SkippedPairTypeNotice,
  type Stage1CohortFingerprintResult,
  type Stage2PairSelectionResult
} from "./types.js";

export interface PairerOptions {
  maxPairsPerType?: Partial<Record<ContrastivePairType, number>>;
  disabledPairTypes?: ContrastivePairType[];
}

function roundTo(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

interface VectorDiffSummary {
  l1Distance: number;
  cosineDistance: number;
  hammingStepDiffCount: number;
  sharedMasteredStepKeys: string[];
  divergentStepKeys: string[];
  divergentSubquestionIds: string[];
  evaluatedOverlapCount: number;
}

function compareStepVectors(
  a: ScriptFingerprint,
  b: ScriptFingerprint,
  schema: readonly RubricStepDescriptor[],
  treatUnevaluatedAsZero = false
): VectorDiffSummary {
  let l1 = 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  let hamming = 0;
  let overlap = 0;
  const sharedMastered: string[] = [];
  const divergent: string[] = [];
  const divergentSubqs = new Set<string>();

  for (let i = 0; i < schema.length; i += 1) {
    let va = a.stepVector[i] ?? -1;
    let vb = b.stepVector[i] ?? -1;
    if (va < 0 || vb < 0) {
      if (!treatUnevaluatedAsZero) continue;
      va = va < 0 ? 0 : va;
      vb = vb < 0 ? 0 : vb;
    }
    overlap += 1;
    const diff = Math.abs(va - vb);
    l1 += diff;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;

    const desc = schema[i]!;
    if (diff >= 0.45) {
      hamming += 1;
      divergent.push(desc.stepKey);
      divergentSubqs.add(desc.subquestionId);
    } else if (va >= 0.9 && vb >= 0.9) {
      sharedMastered.push(desc.stepKey);
    }
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  const cosineDist = denom > 1e-9 ? Math.max(0, 1 - dot / denom) : normA + normB > 1e-9 ? 1 : 0;

  return {
    l1Distance: roundTo(l1),
    cosineDistance: roundTo(cosineDist),
    hammingStepDiffCount: hamming,
    sharedMasteredStepKeys: sharedMastered,
    divergentStepKeys: divergent,
    divergentSubquestionIds: [...divergentSubqs],
    evaluatedOverlapCount: overlap
  };
}

function jaccardDistance(tagsA: readonly string[], tagsB: readonly string[]): number {
  if (tagsA.length === 0 && tagsB.length === 0) return 0;
  const setA = new Set(tagsA);
  const setB = new Set(tagsB);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? roundTo(1 - inter / union) : 0;
}

function evidenceQualityRank(q: "high" | "moderate" | "low"): number {
  return q === "high" ? 2 : q === "moderate" ? 1 : 0;
}

function combinePairQuality(
  a: "high" | "moderate" | "low",
  b: "high" | "moderate" | "low"
): "high" | "moderate" | "low" {
  const minR = Math.min(evidenceQualityRank(a), evidenceQualityRank(b));
  return minR === 2 ? "high" : minR === 1 ? "moderate" : "low";
}

function toPairSide(
  fp: ScriptFingerprint,
  roleLabel: string,
  focusSubquestionId?: string
): PairScriptSide {
  const sq = focusSubquestionId ? fp.subquestions[focusSubquestionId] : undefined;
  return {
    recordId: fp.recordId,
    resultId: fp.resultId,
    anonymousCode: fp.anonymousCode,
    roleLabel,
    totalScore: fp.totalScore,
    maxScore: fp.maxScore,
    ...(focusSubquestionId ? { focusSubquestionId } : {}),
    ...(sq ? { subquestionScore: sq.score, subquestionMaxScore: sq.maxScore } : {}),
    strategyTags: fp.strategyTags,
    evidenceQuality: fp.evidenceQuality,
    evidenceQualityReasons: fp.evidenceQualityReasons,
    answerImageUrl: fp.answerImageUrl
  };
}

function wrongExpressionDivergenceBonus(a: ScriptFingerprint, b: ScriptFingerprint): number {
  let diffWrongCount = 0;
  let sharedSubqCount = 0;
  for (const sqId of Object.keys(a.subquestions)) {
    const sa = a.subquestions[sqId];
    const sb = b.subquestions[sqId];
    if (!sa?.evaluated || !sb?.evaluated) continue;
    sharedSubqCount += 1;
    if (
      sa.finalAnswerStatus === "incorrect" &&
      sb.finalAnswerStatus === "incorrect" &&
      sa.studentFinalAnswer &&
      sb.studentFinalAnswer &&
      sa.studentFinalAnswer !== sb.studentFinalAnswer
    ) {
      diffWrongCount += 1;
    }
  }
  return sharedSubqCount > 0 ? roundTo(diffWrongCount / sharedSubqCount) : 0;
}

/**
 * Deterministic Same-Score Stratification Detector:
 * Scans every populated non-extreme score band and runs deterministic 2-medoid / furthest-pair
 * clustering on step vectors to discover genuine "same score, different mechanism" hidden subgroups!
 */
export function detectSameScoreSubgroupSplits(
  stage1: Stage1CohortFingerprintResult,
  sameScoreTolerance: number
): SameScoreSubgroupSplit[] {
  const maxScore = stage1.maxScore;
  const reliableMid = stage1.fingerprints.filter(
    (f) => f.totalScore > 1e-6 && f.totalScore < maxScore - 1e-6 && !f.isNoisyOrIncomplete
  );
  if (reliableMid.length < 4) return [];

  // Group by exact rounded score first; if bands are sparse, also check [s, s+1]
  const uniqueScores = [...new Set(reliableMid.map((f) => Math.round(f.totalScore * 2) / 2))].sort((a, b) => a - b);
  const splits: SameScoreSubgroupSplit[] = [];
  const usedBands = new Set<string>();

  const analyzeBand = (bandScripts: ScriptFingerprint[], minS: number, maxS: number) => {
    const bandKey = `${minS}-${maxS}`;
    if (usedBands.has(bandKey) || bandScripts.length < 4) return;

    // Find the two furthest scripts in step-vector L1 distance as deterministic medoids
    let bestA: ScriptFingerprint | null = null;
    let bestB: ScriptFingerprint | null = null;
    let maxDist = -1;
    for (let i = 0; i < bandScripts.length; i += 1) {
      for (let j = i + 1; j < bandScripts.length; j += 1) {
        const d = compareStepVectors(bandScripts[i]!, bandScripts[j]!, stage1.stepSchema, true);
        if (d.l1Distance > maxDist) {
          maxDist = d.l1Distance;
          bestA = bandScripts[i]!;
          bestB = bandScripts[j]!;
        }
      }
    }
    if (!bestA || !bestB || maxDist < 1.8) return;

    // Assign each script in the band to the closer medoid (1-iteration K-medoids refinement)
    const clusterA: ScriptFingerprint[] = [];
    const clusterB: ScriptFingerprint[] = [];
    for (const s of bandScripts) {
      const dA = compareStepVectors(s, bestA, stage1.stepSchema, true).l1Distance;
      const dB = compareStepVectors(s, bestB, stage1.stepSchema, true).l1Distance;
      if (dA <= dB) clusterA.push(s);
      else clusterB.push(s);
    }

    const minClusterSize = bandScripts.length >= 10 ? 3 : 2;
    if (clusterA.length < minClusterSize || clusterB.length < minClusterSize) return;

    // Compute mean step vectors of clusterA vs clusterB (treating unevaluated split steps as 0 for score-source attribution)
    const meanVec = (group: ScriptFingerprint[]) =>
      stage1.stepSchema.map((desc) => {
        const vals = group.map((g) => {
          const v = g.stepVector[desc.index] ?? -1;
          return v < 0 ? 0 : v;
        });
        return vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
      });
    const vecA = meanVec(clusterA);
    const vecB = meanVec(clusterB);

    let interL1 = 0;
    const aMastered: string[] = [];
    const aFailed: string[] = [];
    const bMastered: string[] = [];
    const bFailed: string[] = [];

    for (let i = 0; i < stage1.stepSchema.length; i += 1) {
      const va = vecA[i]!;
      const vb = vecB[i]!;
      if (va < 0 || vb < 0) continue;
      interL1 += Math.abs(va - vb);
      const key = stage1.stepSchema[i]!.stepKey;
      if (va >= 0.7 && vb <= 0.35) {
        aMastered.push(key);
        bFailed.push(key);
      } else if (vb >= 0.7 && va <= 0.35) {
        bMastered.push(key);
        aFailed.push(key);
      }
    }

    if (interL1 < 1.5 || aMastered.length === 0 || bMastered.length === 0) return;

    const describeSubqProfile = (group: ScriptFingerprint[]) =>
      stage1.summary.subquestionStats
        .map((sq) => {
          const evals = group.map((g) => g.subquestions[sq.subquestionId]).filter((x) => x?.evaluated);
          if (evals.length === 0) return null;
          const avg = evals.reduce((s, x) => s + (x?.score ?? 0), 0) / evals.length;
          return `第(${sq.subquestionId})问均分 ${avg.toFixed(1)}/${sq.maxScore}`;
        })
        .filter(Boolean)
        .join("，");

    usedBands.add(bandKey);
    const labelStr = minS === maxS ? `${minS}分同分段` : `${minS}~${maxS}分相近分数段`;
    splits.push({
      splitId: `SPLIT-${String(splits.length + 1).padStart(2, "0")}`,
      scoreBandLabel: labelStr,
      minScore: minS,
      maxScore: maxS,
      totalBandCount: bandScripts.length,
      interClusterL1Distance: roundTo(interL1, 2),
      groupA: {
        label: `${labelStr}子群 A（偏强于 ${aMastered.slice(0, 2).join("、")}）`,
        recordIds: clusterA.map((s) => s.recordId),
        anonymousCodes: clusterA.map((s) => s.anonymousCode),
        count: clusterA.length,
        dominantMasteredStepKeys: aMastered,
        dominantFailedStepKeys: aFailed,
        dominantSubqProfile: describeSubqProfile(clusterA)
      },
      groupB: {
        label: `${labelStr}子群 B（偏强于 ${bMastered.slice(0, 2).join("、")}）`,
        recordIds: clusterB.map((s) => s.recordId),
        anonymousCodes: clusterB.map((s) => s.anonymousCode),
        count: clusterB.length,
        dominantMasteredStepKeys: bMastered,
        dominantFailedStepKeys: bFailed,
        dominantSubqProfile: describeSubqProfile(clusterB)
      }
    });
  };

  // First check exact score bands sorted by population size
  const scoreCounts = uniqueScores
    .map((s) => ({
      score: s,
      items: reliableMid.filter((f) => Math.abs(f.totalScore - s) < 1e-6)
    }))
    .sort((x, y) => y.items.length - x.items.length);

  for (const sc of scoreCounts) {
    if (splits.length >= 2) break;
    analyzeBand(sc.items, sc.score, sc.score);
  }

  // If no exact score split found, check narrow window [s, s + sameScoreTolerance]
  if (splits.length === 0) {
    for (const sc of scoreCounts) {
      if (splits.length >= 1) break;
      const win = reliableMid.filter(
        (f) => f.totalScore >= sc.score && f.totalScore <= sc.score + sameScoreTolerance
      );
      analyzeBand(win, sc.score, roundTo(sc.score + sameScoreTolerance, 1));
    }
  }

  splits.sort((a, b) => b.totalBandCount * b.interClusterL1Distance - a.totalBandCount * a.interClusterL1Distance);
  return splits.slice(0, 2);
}

/**
 * Deterministic Cross-Item 2x2 Contingency & Spurious Correlation Guard:
 * Computes exact phi coefficient & conditional failure rates between every subquestion pair
 * so Arch-C distinguishes genuine transfer breakdowns / causal coupling from statistically independent co-failures!
 */
export function computeCrossItemContingencies(
  stage1: Stage1CohortFingerprintResult
): CrossItemContingencyMetric[] {
  const sqIds = stage1.summary.subquestionStats.map((s) => s.subquestionId);
  if (sqIds.length < 2) return [];
  const results: CrossItemContingencyMetric[] = [];

  for (let i = 0; i < sqIds.length; i += 1) {
    for (let j = i + 1; j < sqIds.length; j += 1) {
      const sqA = sqIds[i]!;
      const sqB = sqIds[j]!;
      let bothPass = 0;
      let aPassBFail = 0;
      let aFailBPass = 0;
      let bothFail = 0;

      for (const fp of stage1.fingerprints) {
        if (fp.isNoisyOrIncomplete) continue;
        const a = fp.subquestions[sqA];
        const b = fp.subquestions[sqB];
        if (!a?.evaluated || !b?.evaluated) continue;
        const passA = a.ratio >= 0.85;
        const passB = b.ratio >= 0.85;
        if (passA && passB) bothPass += 1;
        else if (passA && !passB) aPassBFail += 1;
        else if (!passA && passB) aFailBPass += 1;
        else bothFail += 1;
      }

      const n = bothPass + aPassBFail + aFailBPass + bothFail;
      if (n < 6) continue;

      const r1 = bothPass + aPassBFail; // pass A
      const r0 = aFailBPass + bothFail; // fail A
      const c1 = bothPass + aFailBPass; // pass B
      const c0 = aPassBFail + bothFail; // fail B
      const denom = Math.sqrt(r1 * r0 * c1 * c0);
      if (denom <= 1e-9) {
        // Zero-variance margin (all pass or all fail in one subquestion):
        // phi is mathematically undefined (0/0), so never emit a spurious φ=0 independence claim.
        continue;
      }
      const phi = roundTo((bothPass * bothFail - aPassBFail * aFailBPass) / denom, 3);

      const pFailBGivenFailA = r0 > 0 ? roundTo(bothFail / r0, 3) : 0;
      const pFailBGivenPassA = r1 > 0 ? roundTo(aPassBFail / r1, 3) : 0;
      const riskDiff = roundTo(pFailBGivenFailA - pFailBGivenPassA, 3);

      let relationClass: CrossItemContingencyMetric["relationClass"];
      let interpretationNote: string;

      if (Math.abs(phi) < 0.18 && Math.abs(riskDiff) < 0.15) {
        relationClass = "statistically_independent";
        interpretationNote = `在共同参评的 ${n} 份洁净卷中，第(${sqA})问与第(${sqB})问实测相关性偏弱（φ=${phi}，同对 ${bothPass}人、前对后错 ${aPassBFail}人、前错后对 ${aFailBPass}人、同错 ${bothFail}人；前问失分时后问失分率 ${(pFailBGivenFailA * 100).toFixed(1)}% vs 前问做对时 ${(pFailBGivenPassA * 100).toFixed(1)}%），未呈现显著的前问向后问因果传导证据，建议作为两项相对独立的讲评目标分别核验。`;
      } else if (phi >= 0.25 && riskDiff >= 0.2) {
        relationClass = "positive_coupling";
        interpretationNote = `在共同参评的 ${n} 份洁净卷中，第(${sqA})问与第(${sqB})问存在正向关联（φ=${phi}，同对 ${bothPass}人、前对后错 ${aPassBFail}人、前错后对 ${aFailBPass}人、同错 ${bothFail}人；前问失分时后问失分率达 ${(pFailBGivenFailA * 100).toFixed(1)}%，较前问做对时高 ${(riskDiff * 100).toFixed(1)} 个百分点），呈现前置技能关联特征。`;
      } else if (phi <= -0.18) {
        relationClass = "negative_tradeoff";
        interpretationNote = `在共同参评的 ${n} 份洁净卷中，第(${sqA})问与第(${sqB})问呈负相关分化（φ=${phi}，前对后错 ${aPassBFail}人、前错后对 ${aFailBPass}人），说明两问在班级中呈现互补失分格局。`;
      } else if (aPassBFail >= Math.max(3, aFailBPass * 2.5) && r1 >= 4) {
        relationClass = "hierarchical_transfer_breakdown";
        interpretationNote = `在共同参评的 ${n} 份洁净卷中，呈现非对称难度阶梯（φ=${phi}，第(${sqA})问达标的 ${r1} 人中有 ${aPassBFail} 人在第(${sqB})问失分，而前错后对仅 ${aFailBPass} 人），反映基础环节过关后在进阶或换情境步骤中出现集中断层。`;
      } else {
        relationClass = "statistically_independent";
        interpretationNote = `在共同参评的 ${n} 份洁净卷中，第(${sqA})问与第(${sqB})问相关性较弱（φ=${phi}，同对 ${bothPass}人、前对后错 ${aPassBFail}人、前错后对 ${aFailBPass}人、同错 ${bothFail}人），缺乏显著因果传导证据，不宜强行归因于前问连带失分。`;
      }

      results.push({
        subqA: sqA,
        subqB: sqB,
        jointEvaluatedCount: n,
        bothPassCount: bothPass,
        aPassBFailCount: aPassBFail,
        aFailBPassCount: aFailBPass,
        bothFailCount: bothFail,
        phiCoefficient: phi,
        pFailBGivenFailA,
        pFailBGivenPassA,
        riskDifference: riskDiff,
        relationClass,
        interpretationNote
      });
    }
  }
  return results;
}

export function selectContrastivePairs(
  stage1: Stage1CohortFingerprintResult,
  options: PairerOptions = {}
): Stage2PairSelectionResult {
  const disabled = new Set(options.disabledPairTypes ?? []);
  const maxPerType: Record<ContrastivePairType, number> = {
    same_score_divergent: options.maxPairsPerType?.same_score_divergent ?? 2,
    near_perfect_ceiling: options.maxPairsPerType?.near_perfect_ceiling ?? 2,
    boundary_watershed: options.maxPairsPerType?.boundary_watershed ?? 2,
    cross_item_transfer: options.maxPairsPerType?.cross_item_transfer ?? 2
  };

  const maxScore = stage1.maxScore;
  const sameScoreTolerance = maxScore <= 16 ? 1 : roundTo(Math.max(1, maxScore * 0.08), 1);
  const nearPerfectMaxLoss = maxScore <= 12 ? Math.min(3, Math.max(1, Math.round(maxScore * 0.25))) : 3;
  const passThreshold = roundTo(maxScore * 0.6, 1);
  const goodThreshold = roundTo(maxScore * 0.8, 1);

  const sameScoreSplits = disabled.has("same_score_divergent")
    ? []
    : detectSameScoreSubgroupSplits(stage1, sameScoreTolerance);
  const crossItemContingencies = computeCrossItemContingencies(stage1);

  const selectedPairs: ContrastivePair[] = [];
  const skippedPairTypes: SkippedPairTypeNotice[] = [];
  const usedRecordIdsGlobal = new Set<string>();
  const selectedUnorderedPairKeys = new Set<string>();
  const recordPairKey = (idA: string, idB: string) => [idA, idB].sort().join("|");
  const highErrorSubqs = new Set(
    stage1.summary.subquestionStats
      .filter((s) => s.evaluatedCount >= 5 && s.scoreRate < 0.85)
      .map((s) => s.subquestionId)
  );

  const eligibleScripts = stage1.fingerprints.filter(
    (f) => f.completeness.attemptedSubquestions > 0
  );
  // Strictly prefer clean, non-noisy scripts for contrastive pairing!
  const cleanScripts = eligibleScripts.filter((f) => f.hasReliableEvidence && !f.isNoisyOrIncomplete);
  const reliableScripts = eligibleScripts.filter((f) => f.hasReliableEvidence);
  const workingPool =
    cleanScripts.length >= 2
      ? cleanScripts
      : reliableScripts.length >= 2
        ? reliableScripts
        : eligibleScripts;

  // Identify top bottleneck stepKeys for stability weighting (D5)
  const topBottleneckSteps = new Set(
    [...stage1.summary.stepMasteryStats]
      .filter((s) => s.evaluatedCount >= 3 && s.failedActiveCount >= 2)
      .sort((a, b) => b.failedActiveCount - a.failedActiveCount)
      .slice(0, 3)
      .map((s) => s.stepKey)
  );

  // =========================================================================
  // PAIR TYPE 1: Same-Score Divergent Pairs (同分异因对)
  // =========================================================================
  if (disabled.has("same_score_divergent")) {
    skippedPairTypes.push({
      pairType: "same_score_divergent",
      pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.same_score_divergent,
      reason: "消融实验配置显式禁用该对比组类型",
      candidateCount: 0,
      thresholdUsed: "disabled_by_ablation"
    });
  } else {
    const midPool = workingPool.filter(
      (f) => f.totalScore > 1e-6 && f.totalScore < maxScore - 1e-6
    );
    const candidates: Array<{
      a: ScriptFingerprint;
      b: ScriptFingerprint;
      diff: VectorDiffSummary;
      scoreDiff: number;
      infoGain: number;
    }> = [];

    const primarySplit = sameScoreSplits[0];
    const splitASet = new Set(primarySplit?.groupA.recordIds ?? []);
    const splitBSet = new Set(primarySplit?.groupB.recordIds ?? []);

    for (let i = 0; i < midPool.length; i += 1) {
      for (let j = i + 1; j < midPool.length; j += 1) {
        const a = midPool[i]!;
        const b = midPool[j]!;
        const scoreDiff = roundTo(Math.abs(a.totalScore - b.totalScore), 2);
        if (scoreDiff > sameScoreTolerance) continue;
        const diff = compareStepVectors(a, b, stage1.stepSchema, true);
        const minDivergenceMet =
          diff.hammingStepDiffCount >= 2 ||
          diff.l1Distance >= 1.5 ||
          diff.divergentSubquestionIds.length >= 2;
        if (!minDivergenceMet) continue;

        const stratDist = jaccardDistance(a.strategyTags, b.strategyTags);
        const wrongBonus = wrongExpressionDivergenceBonus(a, b);
        const qualityBonus =
          0.18 * (evidenceQualityRank(a.evidenceQuality) + evidenceQualityRank(b.evidenceQuality));
        const exactSameBonus = scoreDiff < 1e-6 ? 0.45 : 0;
        const splitBridgeBonus =
          (splitASet.has(a.recordId) && splitBSet.has(b.recordId)) ||
          (splitASet.has(b.recordId) && splitBSet.has(a.recordId))
            ? 0.6
            : 0;
        const normL1 = diff.evaluatedOverlapCount > 0 ? diff.l1Distance / diff.evaluatedOverlapCount : 0;

        const infoGain = roundTo(
          normL1 * 2.2 +
            diff.cosineDistance * 1.4 +
            Math.min(1, diff.hammingStepDiffCount / 4) * 1.0 +
            stratDist * 0.4 +
            wrongBonus * 0.4 +
            exactSameBonus +
            splitBridgeBonus +
            qualityBonus
        );

        candidates.push({ a, b, diff, scoreDiff, infoGain });
      }
    }

    candidates.sort((x, y) => y.infoGain - x.infoGain);
    const pickedP1: typeof candidates = [];
    const usedInP1 = new Set<string>();
    const coveredDivergentSignatures = new Set<string>();

    for (const cand of candidates) {
      if (pickedP1.length >= maxPerType.same_score_divergent) break;
      if (usedInP1.has(cand.a.recordId) || usedInP1.has(cand.b.recordId)) continue;
      const sig = [...cand.diff.divergentStepKeys].sort().join("|");
      if (pickedP1.length > 0 && coveredDivergentSignatures.has(sig) && candidates.length > 3) {
        continue;
      }
      pickedP1.push(cand);
      usedInP1.add(cand.a.recordId);
      usedInP1.add(cand.b.recordId);
      coveredDivergentSignatures.add(sig);
    }

    if (pickedP1.length === 0) {
      skippedPairTypes.push({
        pairType: "same_score_divergent",
        pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.same_score_divergent,
        reason: `有效非零非满分卷（${midPool.length} 份）中未发现总分相差 ≤${sameScoreTolerance} 分且得分点向量存在 ≥2 处实质分叉的答卷对，按实证原则自动跳过。`,
        candidateCount: 0,
        thresholdUsed: `|scoreDiff| <= ${sameScoreTolerance}, hammingStepDiff >= 2 or L1 >= 1.5`
      });
    } else {
      pickedP1.forEach((cand, idx) => {
        usedRecordIdsGlobal.add(cand.a.recordId);
        usedRecordIdsGlobal.add(cand.b.recordId);
        selectedPairs.push({
          pairId: `P1-${String(idx + 1).padStart(2, "0")}`,
          pairType: "same_score_divergent",
          pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.same_score_divergent,
          isIntraStudentContrast: false,
          anchor: toPairSide(cand.a, "同分对照卷 A"),
          contrast: toPairSide(cand.b, "同分对照卷 B"),
          selectionMetrics: {
            scoreDiff: cand.scoreDiff,
            vectorL1Distance: cand.diff.l1Distance,
            vectorCosineDistance: cand.diff.cosineDistance,
            hammingStepDiffCount: cand.diff.hammingStepDiffCount,
            sharedMasteredStepKeys: cand.diff.sharedMasteredStepKeys,
            divergentStepKeys: cand.diff.divergentStepKeys,
            divergentSubquestionIds: cand.diff.divergentSubquestionIds,
            informationGainScore: cand.infoGain
          },
          selectionRationale: `两份卷总分相近（${cand.a.totalScore}分 vs ${cand.b.totalScore}分，差值 ${cand.scoreDiff}分），但在 ${cand.diff.hammingStepDiffCount} 个采分点上呈现明显路径分叉，揭示“同分不同病因”的隐性分层。`,
          pairEvidenceQuality: combinePairQuality(cand.a.evidenceQuality, cand.b.evidenceQuality)
        });
      });
    }
  }

  // =========================================================================
  // PAIR TYPE 2: Near-Perfect vs Perfect Ceiling Pairs (临门一脚对)
  // =========================================================================
  if (disabled.has("near_perfect_ceiling")) {
    skippedPairTypes.push({
      pairType: "near_perfect_ceiling",
      pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.near_perfect_ceiling,
      reason: "消融实验配置显式禁用该对比组类型",
      candidateCount: 0,
      thresholdUsed: "disabled_by_ablation"
    });
  } else {
    const perfectPool = workingPool
      .filter((f) => f.totalScore >= maxScore - 1e-6)
      .sort(
        (x, y) =>
          evidenceQualityRank(y.evidenceQuality) - evidenceQualityRank(x.evidenceQuality) ||
          y.verbatimQuotesAll.length - x.verbatimQuotesAll.length
      );
    const nearPerfectPool = workingPool.filter(
      (f) =>
        f.totalScore < maxScore - 1e-6 &&
        maxScore - f.totalScore <= nearPerfectMaxLoss &&
        maxScore - f.totalScore >= 0.5
    );

    if (perfectPool.length === 0 || nearPerfectPool.length === 0) {
      skippedPairTypes.push({
        pairType: "near_perfect_ceiling",
        pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.near_perfect_ceiling,
        reason:
          perfectPool.length === 0
            ? `有效答卷中无满分规范样本（满分 ${maxScore} 分人数 = 0），无法构建“临门一脚 vs 满分规范”对照对，自动跳过。`
            : `无失分在 0.5~${nearPerfectMaxLoss} 分区间的高分段答卷（候选数 = 0），自动跳过。`,
        candidateCount: 0,
        thresholdUsed: `perfect == ${maxScore}, nearPerfect in [${maxScore - nearPerfectMaxLoss}, ${maxScore})`
      });
    } else {
      const p2Candidates: Array<{
        perfect: ScriptFingerprint;
        nearPerfect: ScriptFingerprint;
        diff: VectorDiffSummary;
        loss: number;
        infoGain: number;
      }> = [];

      for (const np of nearPerfectPool) {
        for (const pf of perfectPool.slice(0, 8)) {
          const diff = compareStepVectors(pf, np, stage1.stepSchema);
          if (diff.divergentStepKeys.length === 0) continue;
          const stratSimilarity = 1 - jaccardDistance(pf.strategyTags, np.strategyTags);
          const loss = roundTo(maxScore - np.totalScore, 2);
          const surgicalIsolationScore =
            diff.divergentStepKeys.length <= 2 ? 1.5 : 1.0 / diff.divergentStepKeys.length;
          const bottleneckBonus = diff.divergentStepKeys.some((k) => topBottleneckSteps.has(k))
            ? 0.45
            : 0;
          const qualityBonus =
            0.25 * (evidenceQualityRank(pf.evidenceQuality) + evidenceQualityRank(np.evidenceQuality));
          const quoteBonus =
            Math.min(1, np.verbatimQuotesAll.length / 4) * 0.25;

          const infoGain = roundTo(
            surgicalIsolationScore * 1.4 +
              stratSimilarity * 0.8 +
              (diff.sharedMasteredStepKeys.length / Math.max(1, stage1.stepSchema.length)) * 1.0 +
              bottleneckBonus +
              qualityBonus +
              quoteBonus
          );
          p2Candidates.push({ perfect: pf, nearPerfect: np, diff, loss, infoGain });
        }
      }

      p2Candidates.sort((x, y) => y.infoGain - x.infoGain);
      const pickedP2: typeof p2Candidates = [];
      const usedNearPerfect = new Set<string>();
      const coveredStepSets = new Set<string>();

      for (const cand of p2Candidates) {
        if (pickedP2.length >= maxPerType.near_perfect_ceiling) break;
        if (usedNearPerfect.has(cand.nearPerfect.recordId)) continue;
        const stepSig = [...cand.diff.divergentStepKeys].sort().join("|");
        if (pickedP2.length > 0 && coveredStepSets.has(stepSig) && p2Candidates.length > 2) {
          continue;
        }
        pickedP2.push(cand);
        usedNearPerfect.add(cand.nearPerfect.recordId);
        coveredStepSets.add(stepSig);
      }

      if (pickedP2.length === 0) {
        skippedPairTypes.push({
          pairType: "near_perfect_ceiling",
          pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.near_perfect_ceiling,
          reason: "高分段候选与满分卷未检出清晰采分点差异，自动跳过。",
          candidateCount: 0,
          thresholdUsed: `loss <= ${nearPerfectMaxLoss}`
        });
      } else {
        pickedP2.forEach((cand, idx) => {
          usedRecordIdsGlobal.add(cand.perfect.recordId);
          usedRecordIdsGlobal.add(cand.nearPerfect.recordId);
          selectedUnorderedPairKeys.add(recordPairKey(cand.perfect.recordId, cand.nearPerfect.recordId));
          selectedPairs.push({
            pairId: `P2-${String(idx + 1).padStart(2, "0")}`,
            pairType: "near_perfect_ceiling",
            pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.near_perfect_ceiling,
            isIntraStudentContrast: false,
            anchor: toPairSide(cand.perfect, "满分规范锚点卷"),
            contrast: toPairSide(cand.nearPerfect, `临门失分卷（扣 ${cand.loss} 分）`),
            selectionMetrics: {
              scoreDiff: cand.loss,
              vectorL1Distance: cand.diff.l1Distance,
              vectorCosineDistance: cand.diff.cosineDistance,
              hammingStepDiffCount: cand.diff.hammingStepDiffCount,
              sharedMasteredStepKeys: cand.diff.sharedMasteredStepKeys,
              divergentStepKeys: cand.diff.divergentStepKeys,
              divergentSubquestionIds: cand.diff.divergentSubquestionIds,
              thresholdName: `满分线 ${maxScore} 分`,
              thresholdScore: maxScore,
              informationGainScore: cand.infoGain
            },
            selectionRationale: `高分段卷（${cand.nearPerfect.totalScore}/${maxScore}分）与满分卷（${cand.perfect.totalScore}/${maxScore}分）共享 ${cand.diff.sharedMasteredStepKeys.length} 个已掌握步骤，仅在 ${cand.diff.divergentStepKeys.length} 个关键步骤出现断裂，精准隔离拔尖层“临门一脚”的细节或逻辑断层。`,
            pairEvidenceQuality: combinePairQuality(
              cand.perfect.evidenceQuality,
              cand.nearPerfect.evidenceQuality
            )
          });
        });
      }
    }
  }

  // =========================================================================
  // PAIR TYPE 3: Boundary Watershed Pairs (梯队分水岭对)
  // =========================================================================
  let empiricalMedianThreshold: number | undefined;
  if (disabled.has("boundary_watershed")) {
    skippedPairTypes.push({
      pairType: "boundary_watershed",
      pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.boundary_watershed,
      reason: "消融实验配置显式禁用该对比组类型",
      candidateCount: 0,
      thresholdUsed: "disabled_by_ablation"
    });
  } else {
    const bandWidth = Math.max(1.5, roundTo(maxScore * 0.2, 1));
    const thresholdSpecs: Array<{ name: string; score: number }> = [
      { name: `及格分水岭（60% = ${passThreshold}分）`, score: passThreshold },
      { name: `优良分水岭（80% = ${goodThreshold}分）`, score: goodThreshold }
    ];

    const hasPassSides =
      workingPool.some((f) => f.totalScore >= passThreshold && f.totalScore <= passThreshold + bandWidth) &&
      workingPool.some((f) => f.totalScore < passThreshold && f.totalScore >= Math.max(0.5, passThreshold - bandWidth));
    const hasGoodSides =
      workingPool.some((f) => f.totalScore >= goodThreshold && f.totalScore <= Math.min(maxScore, goodThreshold + bandWidth)) &&
      workingPool.some((f) => f.totalScore < goodThreshold && f.totalScore >= Math.max(0.5, goodThreshold - bandWidth));

    if (!hasPassSides && !hasGoodSides && stage1.summary.medianScore > 0.5 && stage1.summary.medianScore < maxScore - 0.5) {
      empiricalMedianThreshold = stage1.summary.medianScore;
      thresholdSpecs.push({
        name: `实测中位数分水岭（${empiricalMedianThreshold}分）`,
        score: empiricalMedianThreshold
      });
    }

    const pickedP3: Array<{
      above: ScriptFingerprint;
      below: ScriptFingerprint;
      diff: VectorDiffSummary;
      thresholdName: string;
      thresholdScore: number;
      infoGain: number;
    }> = [];
    const usedInP3 = new Set<string>();

    for (const spec of thresholdSpecs) {
      if (pickedP3.length >= maxPerType.boundary_watershed) break;
      const abovePool = workingPool.filter(
        (f) => f.totalScore >= spec.score && f.totalScore <= Math.min(maxScore, spec.score + bandWidth)
      );
      const belowPool = workingPool.filter(
        (f) => f.totalScore < spec.score && f.totalScore >= Math.max(0.5, spec.score - bandWidth)
      );
      if (abovePool.length === 0 || belowPool.length === 0) continue;

      const p2CoveredSubqs = new Set(
        selectedPairs
          .filter((p) => p.pairType === "near_perfect_ceiling")
          .flatMap((p) => p.selectionMetrics.divergentSubquestionIds)
      );
      const p3CoveredSubqs = new Set<string>();

      let best: (typeof pickedP3)[number] | null = null;
      for (const ab of abovePool) {
        if (usedInP3.has(ab.recordId)) continue;
        for (const bl of belowPool) {
          if (usedInP3.has(bl.recordId)) continue;
          if (selectedUnorderedPairKeys.has(recordPairKey(ab.recordId, bl.recordId))) continue;
          const diff = compareStepVectors(ab, bl, stage1.stepSchema);
          if (diff.divergentStepKeys.length === 0) continue;

          let abDominatesCount = 0;
          for (const key of diff.divergentStepKeys) {
            const idx = stage1.stepSchema.findIndex((s) => s.stepKey === key);
            if (idx >= 0 && (ab.stepVector[idx] ?? 0) > (bl.stepVector[idx] ?? 0) + 0.4) {
              abDominatesCount += 1;
            }
          }
          const dominanceRatio = abDominatesCount / Math.max(1, diff.divergentStepKeys.length);
          if (dominanceRatio < 0.6) continue;

          const scoreGap = roundTo(ab.totalScore - bl.totalScore, 2);
          const compactness = 1 / (1 + Math.max(0, diff.divergentStepKeys.length - 2) * 0.6);
          const sharedRatio =
            diff.sharedMasteredStepKeys.length / Math.max(1, diff.evaluatedOverlapCount);
          const bottleneckBonus = diff.divergentStepKeys.some((k) => topBottleneckSteps.has(k))
            ? 0.5
            : 0;
          const uncoveredHighErrorBonus = diff.divergentSubquestionIds.some(
            (sq) => highErrorSubqs.has(sq) && !p2CoveredSubqs.has(sq) && !p3CoveredSubqs.has(sq)
          )
            ? 1.1
            : 0;
          const reusedContrastPenalty = usedRecordIdsGlobal.has(bl.recordId) ? -0.45 : 0;
          const qualityBonus =
            0.2 * (evidenceQualityRank(ab.evidenceQuality) + evidenceQualityRank(bl.evidenceQuality));

          const infoGain = roundTo(
            dominanceRatio * 1.6 +
              compactness * 1.2 +
              sharedRatio * 0.9 +
              (1 / (1 + scoreGap * 0.25)) * 0.8 +
              bottleneckBonus +
              uncoveredHighErrorBonus +
              reusedContrastPenalty +
              qualityBonus
          );
          if (!best || infoGain > best.infoGain) {
            best = {
              above: ab,
              below: bl,
              diff,
              thresholdName: spec.name,
              thresholdScore: spec.score,
              infoGain
            };
          }
        }
      }

      if (best) {
        pickedP3.push(best);
        usedInP3.add(best.above.recordId);
        usedInP3.add(best.below.recordId);
        selectedUnorderedPairKeys.add(recordPairKey(best.above.recordId, best.below.recordId));
        for (const sq of best.diff.divergentSubquestionIds) p3CoveredSubqs.add(sq);
      }
    }

    if (pickedP3.length === 0) {
      skippedPairTypes.push({
        pairType: "boundary_watershed",
        pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.boundary_watershed,
        reason: `在及格线（${passThreshold}分）、优良线（${goodThreshold}分）及实测中位数两侧均未找到满足单调跨越条件的相邻答卷对，自动跳过。`,
        candidateCount: 0,
        thresholdUsed: `pass=${passThreshold}, good=${goodThreshold}, bandWidth=±${bandWidth}`
      });
    } else {
      pickedP3.forEach((cand, idx) => {
        usedRecordIdsGlobal.add(cand.above.recordId);
        usedRecordIdsGlobal.add(cand.below.recordId);
        const scoreGap = roundTo(cand.above.totalScore - cand.below.totalScore, 2);
        selectedPairs.push({
          pairId: `P3-${String(idx + 1).padStart(2, "0")}`,
          pairType: "boundary_watershed",
          pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.boundary_watershed,
          isIntraStudentContrast: false,
          anchor: toPairSide(cand.above, `过线锚点卷（${cand.above.totalScore}分）`),
          contrast: toPairSide(cand.below, `临界未过线卷（${cand.below.totalScore}分）`),
          selectionMetrics: {
            scoreDiff: scoreGap,
            vectorL1Distance: cand.diff.l1Distance,
            vectorCosineDistance: cand.diff.cosineDistance,
            hammingStepDiffCount: cand.diff.hammingStepDiffCount,
            sharedMasteredStepKeys: cand.diff.sharedMasteredStepKeys,
            divergentStepKeys: cand.diff.divergentStepKeys,
            divergentSubquestionIds: cand.diff.divergentSubquestionIds,
            thresholdName: cand.thresholdName,
            thresholdScore: cand.thresholdScore,
            informationGainScore: cand.infoGain
          },
          selectionRationale: `位于${cand.thresholdName}两侧（${cand.above.totalScore}分 vs ${cand.below.totalScore}分），两卷前置已掌握步骤高度重合（${cand.diff.sharedMasteredStepKeys.length} 步一致），核心差异收敛于 ${cand.diff.divergentStepKeys.length} 个跨越门槛步骤，精准刻画最小提分杠杆。`,
          pairEvidenceQuality: combinePairQuality(
            cand.above.evidenceQuality,
            cand.below.evidenceQuality
          )
        });
      });
    }
  }

  // =========================================================================
  // PAIR TYPE 4: Cross-Item Transfer Contrast (跨题迁移对 + 虚假相关守卫)
  // =========================================================================
  if (disabled.has("cross_item_transfer")) {
    skippedPairTypes.push({
      pairType: "cross_item_transfer",
      pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.cross_item_transfer,
      reason: "消融实验配置显式禁用该对比组类型",
      candidateCount: 0,
      thresholdUsed: "disabled_by_ablation"
    });
  } else if (stage1.summary.subquestionStats.length < 2) {
    skippedPairTypes.push({
      pairType: "cross_item_transfer",
      pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.cross_item_transfer,
      reason: `当前题目仅包含 ${stage1.summary.subquestionStats.length} 个小问，不具备跨小问迁移对比结构，自动跳过。`,
      candidateCount: 0,
      thresholdUsed: "subquestions.length >= 2"
    });
  } else {
    const sqIds = stage1.summary.subquestionStats.map((s) => s.subquestionId);
    const contingencyMap = new Map<string, CrossItemContingencyMetric>();
    for (const c of crossItemContingencies) {
      contingencyMap.set(`${c.subqA}->${c.subqB}`, c);
      contingencyMap.set(`${c.subqB}->${c.subqA}`, c);
    }

    const transferCandidates: Array<{
      sqA: string;
      sqB: string;
      passedA: number;
      passedAFailedBAttempted: number;
      passedAFailedBAll: number;
      passedBoth: number;
      breakdownRate: number;
      phi: number;
      exemplarStudent: ScriptFingerprint;
      infoGain: number;
    }> = [];

    for (let i = 0; i < sqIds.length; i += 1) {
      for (let j = 0; j < sqIds.length; j += 1) {
        if (i === j) continue;
        const sqA = sqIds[i]!;
        const sqB = sqIds[j]!;
        const cont = contingencyMap.get(`${sqA}->${sqB}`);

        // Spurious correlation / independence guard:
        // 1) If |phi| < 0.12 and |riskDifference| < 0.12, passing A has virtually zero statistical association with B
        //    (any raw difference in aPassBFail vs aFailBPass is purely due to marginal difficulty difference, NOT transfer!).
        // 2) Or if statistically independent and symmetric, skip.
        if (
          cont &&
          cont.relationClass === "statistically_independent" &&
          (
            (Math.abs(cont.phiCoefficient) < 0.12 && Math.abs(cont.riskDifference) < 0.12) ||
            cont.aFailBPassCount >= Math.max(2, Math.floor(cont.aPassBFailCount * 0.45))
          )
        ) {
          continue;
        }

        let passedA = 0;
        let passedBoth = 0;
        let passedAFailedBAll = 0;
        const attemptedBreakdowns: ScriptFingerprint[] = [];

        for (const fp of stage1.fingerprints) {
          if (fp.isNoisyOrIncomplete) continue;
          const a = fp.subquestions[sqA];
          const b = fp.subquestions[sqB];
          if (!a?.evaluated || !b?.evaluated) continue;
          if (a.ratio >= 0.9) {
            passedA += 1;
            if (b.ratio >= 0.9) {
              passedBoth += 1;
            } else if (b.ratio <= 0.4) {
              passedAFailedBAll += 1;
              if (!b.isBlank && fp.hasReliableEvidence) {
                attemptedBreakdowns.push(fp);
              }
            }
          }
        }

        if (passedA < 3 || attemptedBreakdowns.length === 0) continue;
        const breakdownRate = roundTo(passedAFailedBAll / passedA);
        if (breakdownRate < 0.2) continue;

        attemptedBreakdowns.sort((x, y) => {
          const xLines = (x.verbatimQuotesBySubq[sqB]?.length ?? 0) + (x.verbatimQuotesBySubq[sqA]?.length ?? 0);
          const yLines = (y.verbatimQuotesBySubq[sqB]?.length ?? 0) + (y.verbatimQuotesBySubq[sqA]?.length ?? 0);
          return (
            evidenceQualityRank(y.evidenceQuality) - evidenceQualityRank(x.evidenceQuality) ||
            yLines - xLines ||
            (y.subquestions[sqB]?.studentFinalAnswer ? 1 : 0) - (x.subquestions[sqB]?.studentFinalAnswer ? 1 : 0)
          );
        });

        const exemplar = attemptedBreakdowns[0]!;
        const forwardBonus = i < j ? 0.35 : 0;
        const couplingBonus =
          cont && (cont.relationClass === "hierarchical_transfer_breakdown" || cont.relationClass === "positive_coupling")
            ? 0.5
            : 0;
        const infoGain = roundTo(
          breakdownRate * 1.8 +
            Math.min(1, attemptedBreakdowns.length / 8) * 1.2 +
            forwardBonus +
            couplingBonus +
            evidenceQualityRank(exemplar.evidenceQuality) * 0.25
        );

        transferCandidates.push({
          sqA,
          sqB,
          passedA,
          passedAFailedBAttempted: attemptedBreakdowns.length,
          passedAFailedBAll,
          passedBoth,
          breakdownRate,
          phi: cont?.phiCoefficient ?? 0,
          exemplarStudent: exemplar,
          infoGain
        });
      }
    }

    transferCandidates.sort((x, y) => y.infoGain - x.infoGain);
    const pickedP4: typeof transferCandidates = [];
    const coveredTargets = new Set<string>();

    for (const cand of transferCandidates) {
      if (pickedP4.length >= maxPerType.cross_item_transfer) break;
      if (coveredTargets.has(cand.sqB)) continue;
      pickedP4.push(cand);
      coveredTargets.add(cand.sqB);
    }

    if (pickedP4.length === 0) {
      const indepCount = crossItemContingencies.filter((c) => c.relationClass === "statistically_independent").length;
      skippedPairTypes.push({
        pairType: "cross_item_transfer",
        pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.cross_item_transfer,
        reason:
          indepCount > 0
            ? `2×2 列联统计检验显示各小问间呈统计独立或对称分化（未检出单向迁移断层或显著正向传导），为避免将偶发同错误判为因果联动，自动跳过跨题迁移对。`
            : "各小问之间未检出满足阈值（前置小问做对人数 ≥3 且后续动笔失分断层率 ≥20%）的跨题迁移失灵对，自动跳过。",
        candidateCount: 0,
        thresholdUsed: "passedA >= 3, attemptedBreakdown >= 1, breakdownRate >= 0.20, non-spurious contingency"
      });
    } else {
      pickedP4.forEach((cand, idx) => {
        const stu = cand.exemplarStudent;
        const sqAFp = stu.subquestions[cand.sqA]!;
        const sqBFp = stu.subquestions[cand.sqB]!;
        const failedStepsInB = stage1.stepSchema
          .filter(
            (d) =>
              d.subquestionId === cand.sqB &&
              (stu.stepVector[d.index] ?? 1) < 0.5 &&
              (stu.stepVector[d.index] ?? -1) >= 0
          )
          .map((d) => d.stepKey);
        const masteredStepsInA = stage1.stepSchema
          .filter(
            (d) =>
              d.subquestionId === cand.sqA &&
              (stu.stepVector[d.index] ?? 0) >= 0.9
          )
          .map((d) => d.stepKey);

        selectedPairs.push({
          pairId: `P4-${String(idx + 1).padStart(2, "0")}`,
          pairType: "cross_item_transfer",
          pairTypeLabel: CONTRASTIVE_PAIR_TYPE_LABELS.cross_item_transfer,
          isIntraStudentContrast: true,
          anchor: toPairSide(
            stu,
            `同卷成功基准（第(${cand.sqA})问 ${sqAFp.score}/${sqAFp.maxScore}分）`,
            cand.sqA
          ),
          contrast: toPairSide(
            stu,
            `同卷情境断层作答（第(${cand.sqB})问 ${sqBFp.score}/${sqBFp.maxScore}分）`,
            cand.sqB
          ),
          selectionMetrics: {
            scoreDiff: roundTo(sqAFp.ratio - sqBFp.ratio),
            vectorL1Distance: roundTo(failedStepsInB.length),
            vectorCosineDistance: 1,
            hammingStepDiffCount: failedStepsInB.length,
            sharedMasteredStepKeys: masteredStepsInA,
            divergentStepKeys: failedStepsInB,
            divergentSubquestionIds: [cand.sqA, cand.sqB],
            transferBreakdownRate: cand.breakdownRate,
            transferPhiCoefficient: cand.phi,
            transferCohortCounts: {
              passedSource: cand.passedA,
              passedSourceFailedTarget: cand.passedAFailedBAll,
              passedBoth: cand.passedBoth
            },
            informationGainScore: cand.infoGain
          },
          selectionRationale: `在第(${cand.sqA})问达标的学生（${cand.passedA}人）中，有 ${cand.passedAFailedBAll}人（${(cand.breakdownRate * 100).toFixed(1)}%，其中 ${cand.passedAFailedBAttempted}人明确动笔写错）在第(${cand.sqB})问断崖失分；选取证据清晰的 ${stu.anonymousCode} 做“同生跨问对比”，定位“会套基础式但换情境即失灵”的迁移断层。`,
          pairEvidenceQuality: stu.evidenceQuality
        });
      });
    }
  }

  const pairCountsByType: Record<ContrastivePairType, number> = {
    same_score_divergent: selectedPairs.filter((p) => p.pairType === "same_score_divergent").length,
    near_perfect_ceiling: selectedPairs.filter((p) => p.pairType === "near_perfect_ceiling").length,
    boundary_watershed: selectedPairs.filter((p) => p.pairType === "boundary_watershed").length,
    cross_item_transfer: selectedPairs.filter((p) => p.pairType === "cross_item_transfer").length
  };

  return {
    selectedPairs,
    skippedPairTypes,
    pairCountsByType,
    sameScoreSplits,
    crossItemContingencies,
    thresholdsUsed: {
      passThreshold,
      goodThreshold,
      ...(empiricalMedianThreshold !== undefined ? { empiricalMedianThreshold } : {}),
      sameScoreTolerance,
      nearPerfectMaxLoss
    }
  };
}
