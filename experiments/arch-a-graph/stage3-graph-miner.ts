import {
  MECHANISM_METADATA,
  type CeilingBottleneckItem,
  type CoFailureEdge,
  type CoFailureRelationType,
  type CognitiveMechanism,
  type CohortEpistemicProfile,
  type HighLeverageTargetItem,
  type MechanismClusterNode,
  type MicroAttributionRecord,
  type NormalizedCohortDataset,
  type NormalizedStudentScript,
  type SameScoreDivergentGroup,
  type SampleScopeTier,
  type Stage2Output,
  type Stage3CognitiveGraph,
  type StrategyDivergenceItem,
  type SubquestionSummaryNode
} from "./types.js";

/**
 * Stage 3: Deterministic Cognitive Graph & Anomaly Mining Engine
 *
 * Pure mathematical & graph algorithms over Stage 1 normalized evidence + Stage 2
 * micro-attributions. ZERO LLM calls, 100% reproducible, strictly calibrated for
 * sample size, statistical significance (Fisher's exact test), and anti-spurious
 * causality protection.
 */

function roundTo(v: number, d = 4): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

// ============================================================================
// Exact One-Sided Fisher's Exact Test (Upper Tail: over-representation of co-failure)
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
 * Exact upper-tail p-value of observing >= a co-failures in a 2x2 table:
 *   [a, b]  (A fail, B fail / A fail, B pass)
 *   [c, d]  (A pass, B fail / A pass, B pass)
 */
export function fisherExactUpperTail(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  if (n <= 0) return 1;
  const r1 = a + b;
  const c1 = a + c;
  const maxA = Math.min(r1, c1);
  const denom = logChoose(n, c1);
  let pSum = 0;
  for (let x = a; x <= maxA; x += 1) {
    const logP = logChoose(r1, x) + logChoose(n - r1, c1 - x) - denom;
    pSum += Math.exp(logP);
  }
  return Math.min(1, Math.max(0, pSum));
}

/**
 * Standard two-sided Fisher's exact test p-value (sum of all tables with P <= P_obs).
 * For symmetric tables like 8/8/8/8, returns exact p = 1.000.
 */
export function fisherExactTwoSided(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  if (n <= 0) return 1;
  const r1 = a + b;
  const c1 = a + c;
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
  return Math.min(1, Math.max(0, pSum));
}

// ============================================================================
// Epistemic Profile & Subquestion Summaries
// ============================================================================

function buildEpistemicProfile(
  dataset: NormalizedCohortDataset,
  stage2: Stage2Output
): CohortEpistemicProfile {
  const n = dataset.sampleCount;
  const scores = dataset.scripts.map((s) => s.totalScore);
  const sorted = [...scores].sort((a, b) => a - b);
  const rawMean = n > 0 ? scores.reduce((acc, s) => acc + s, 0) / n : 0;
  const median = n === 0
    ? 0
    : n % 2 === 1
      ? sorted[(n - 1) / 2]!
      : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  const variance = n > 0 ? scores.reduce((acc, s) => acc + (s - rawMean) ** 2, 0) / n : 0;
  const stdDev = Math.sqrt(variance);
  const fullCount = dataset.totalScore > 0
    ? dataset.scripts.filter((s) => Math.abs(s.totalScore - dataset.totalScore) < 1e-6).length
    : 0;
  const zeroScripts = dataset.scripts.filter((s) => s.totalScore <= 0);
  const pureBlankSheets = zeroScripts.filter(
    (s) => s.subquestions.length > 0 && s.subquestions.every((sq) => sq.isPureBlank)
  ).length;

  let scopeTier: SampleScopeTier;
  let allowPopulationGeneralization: boolean;
  let mandatoryScopeDisclaimer: string;
  if (n <= 6) {
    scopeTier = "micro_case_study";
    allowPopulationGeneralization = false;
    mandatoryScopeDisclaimer = `当前样本仅含 ${n} 份答卷（微样本个案范围），所有发现仅反映这 ${n} 份答卷的局部实证观察，统计检验效力不足，严禁外推为全班普遍规律或群体共性。`;
  } else if (n <= 15) {
    scopeTier = "small_cohort";
    allowPopulationGeneralization = false;
    mandatoryScopeDisclaimer = `当前样本共 ${n} 份答卷（小样本范围），比例波动区间较宽，以下模式仅作小范围趋势线索，需结合更多班级样本复核。`;
  } else {
    scopeTier = "standard_cohort";
    allowPopulationGeneralization = true;
    mandatoryScopeDisclaimer = `基于 ${n} 份有效答卷的全量确定性图谱统计（所有占比统一以全批或该小问实际参评人数为分母）。`;
  }

  let surfaceLossCount = 0;
  let deepLossCount = 0;
  let blankLossCount = 0;
  let abstainLossCount = 0;
  let surfaceLossPoints = 0;
  let deepLossPoints = 0;
  let blankLossPoints = 0;

  for (const attr of stage2.attributions) {
    if (attr.family === "surface_execution") {
      surfaceLossCount += 1;
      surfaceLossPoints += attr.pointsLost;
    } else if (attr.family === "deep_cognitive") {
      deepLossCount += 1;
      deepLossPoints += attr.pointsLost;
    } else if (attr.mechanism === "blank_no_attempt") {
      blankLossCount += 1;
      blankLossPoints += attr.pointsLost;
    } else if (attr.mechanism === "insufficient_evidence") {
      abstainLossCount += 1;
    }
  }

  const totalSubqInstances = Math.max(1, dataset.dataQualitySummary.totalSubqInstances);
  const totalAttrCases = Math.max(1, stage2.attributions.length);

  return {
    sampleCount: n,
    scopeTier,
    allowPopulationGeneralization,
    mandatoryScopeDisclaimer,
    meanScore: roundTo(rawMean, 2),
    medianScore: roundTo(median, 2),
    stdDev: roundTo(stdDev, 2),
    minScore: sorted[0] ?? 0,
    maxScore: sorted[sorted.length - 1] ?? 0,
    difficultyIndex: dataset.totalScore > 0 ? roundTo(rawMean / dataset.totalScore, 4) : 0,
    fullScoreCount: fullCount,
    fullScoreRate: n > 0 ? roundTo(fullCount / n, 4) : 0,
    zeroScoreCount: zeroScripts.length,
    pureBlankSheetCount: pureBlankSheets,
    noisySubqRate: roundTo(dataset.dataQualitySummary.noisyOrUncertainCount / totalSubqInstances, 4),
    insufficientEvidenceRate: roundTo(abstainLossCount / totalAttrCases, 4),
    surfaceLossCount,
    deepLossCount,
    blankLossCount,
    abstainLossCount,
    surfaceLossPoints: roundTo(surfaceLossPoints, 2),
    deepLossPoints: roundTo(deepLossPoints, 2),
    blankLossPoints: roundTo(blankLossPoints, 2)
  };
}

function buildSubquestionSummaries(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[]
): SubquestionSummaryNode[] {
  const attrBySubq = new Map<string, MicroAttributionRecord[]>();
  for (const a of attributions) {
    const arr = attrBySubq.get(a.subquestionId) ?? [];
    arr.push(a);
    attrBySubq.set(a.subquestionId, arr);
  }

  return dataset.rubricSubquestions.map((rubricSq) => {
    const instances = dataset.scripts
      .map((sc) => sc.subquestions.find((sq) => sq.subquestionId === rubricSq.id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const evaluatedCount = instances.length;
    const sumScore = instances.reduce((s, sq) => s + sq.score, 0);
    const fullCount = instances.filter((sq) => rubricSq.maxScore > 0 && Math.abs(sq.score - rubricSq.maxScore) < 1e-6).length;
    const zeroCount = instances.filter((sq) => sq.score <= 0).length;
    const partialCount = Math.max(0, evaluatedCount - fullCount - zeroCount);
    const blankCount = instances.filter((sq) => sq.isPureBlank).length;
    const noisyOrUncertainCount = instances.filter((sq) => sq.evidenceSufficiency === "noisy_or_uncertain").length;

    const sqAttrs = attrBySubq.get(rubricSq.id) ?? [];
    const surfaceRecordIds = new Set(sqAttrs.filter((a) => a.family === "surface_execution").map((a) => a.recordId));
    const deepRecordIds = new Set(sqAttrs.filter((a) => a.family === "deep_cognitive").map((a) => a.recordId));

    const rubricStepsForSq = dataset.rubricSteps.filter((st) => st.subquestionId === rubricSq.id);
    const steps = rubricStepsForSq.map((st) => {
      let masteredCount = 0;
      let failedCount = 0;
      let omittedCount = 0;
      let unreadableCount = 0;
      for (const inst of instances) {
        const s = inst.steps.find((item) => item.pointId === st.pointId);
        if (!s) continue;
        if (s.mastered) masteredCount += 1;
        else if (s.status === "unreadable" || s.status === "insufficient_evidence") unreadableCount += 1;
        else if (s.status === "not_satisfied" && !inst.isPureBlank) failedCount += 1;
        else omittedCount += 1;
      }
      return {
        pointId: st.pointId,
        pointTitle: st.pointTitle,
        pointType: st.pointType,
        maxScore: st.maxScore,
        masteredCount,
        masteryRate: evaluatedCount > 0 ? roundTo(masteredCount / evaluatedCount, 4) : 0,
        failedCount,
        omittedCount,
        unreadableCount
      };
    });

    return {
      subquestionId: rubricSq.id,
      title: rubricSq.title,
      maxScore: rubricSq.maxScore,
      evaluatedCount,
      meanScore: evaluatedCount > 0 ? roundTo(sumScore / evaluatedCount, 2) : 0,
      scoreRate: evaluatedCount > 0 && rubricSq.maxScore > 0 ? roundTo(sumScore / (evaluatedCount * rubricSq.maxScore), 4) : 0,
      fullCount,
      partialCount,
      zeroCount,
      blankCount,
      noisyOrUncertainCount,
      surfaceLossCount: surfaceRecordIds.size,
      deepLossCount: deepRecordIds.size,
      steps
    };
  });
}

// ============================================================================
// Mechanism Micro-Clusters (Graph Aggregation of Stage 2)
// ============================================================================

function buildMechanismClusters(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[],
  subqSummaries: readonly SubquestionSummaryNode[]
): MechanismClusterNode[] {
  const scriptMap = new Map(dataset.scripts.map((s) => [s.recordId, s]));
  const subqDenomMap = new Map(subqSummaries.map((sq) => [sq.subquestionId, sq.evaluatedCount]));
  const subqTitleMap = new Map(dataset.rubricSubquestions.map((sq) => [sq.id, sq.title]));
  const totalCohortPointsLost = dataset.scripts.reduce((s, sc) => s + Math.max(0, sc.maxScore - sc.totalScore), 0);

  const buckets = new Map<string, MicroAttributionRecord[]>();
  for (const attr of attributions) {
    if (attr.mechanism === "correct_mastered") continue;
    const key = `${attr.subquestionId}::${attr.stepId}::${attr.mechanism}`;
    const arr = buckets.get(key) ?? [];
    arr.push(attr);
    buckets.set(key, arr);
  }

  const clusters: MechanismClusterNode[] = [];
  let idx = 1;
  for (const [, items] of buckets.entries()) {
    const first = items[0]!;
    // Deduplicate by recordId inside same cluster
    const uniqueByRecord = new Map<string, MicroAttributionRecord>();
    for (const it of items) {
      const existing = uniqueByRecord.get(it.recordId);
      if (!existing || it.confidence > existing.confidence) {
        uniqueByRecord.set(it.recordId, it);
      }
    }
    const deduped = [...uniqueByRecord.values()];
    const denom = Math.max(1, subqDenomMap.get(first.subquestionId) ?? dataset.sampleCount);
    const totalPointsLost = deduped.reduce((s, it) => s + it.pointsLost, 0);
    const meanConf = deduped.reduce((s, it) => s + it.confidence, 0) / Math.max(1, deduped.length);

    const sortedReps = [...deduped].sort((a, b) =>
      Number(b.quoteGrounded) - Number(a.quoteGrounded)
      || b.evidenceQuote.length - a.evidenceQuote.length
      || b.confidence - a.confidence
    );

    clusters.push({
      clusterId: `MC-${String(idx++).padStart(2, "0")}`,
      subquestionId: first.subquestionId,
      subquestionTitle: subqTitleMap.get(first.subquestionId) ?? first.subquestionId,
      stepId: first.stepId,
      stepTitle: first.stepTitle,
      family: first.family,
      mechanism: first.mechanism,
      mechanismLabelZh: first.mechanismLabelZh,
      count: deduped.length,
      denominator: denom,
      rate: roundTo(deduped.length / denom, 4),
      totalPointsLost: roundTo(totalPointsLost, 2),
      shareOfTotalLostPoints: totalCohortPointsLost > 0 ? roundTo(totalPointsLost / totalCohortPointsLost, 4) : 0,
      meanConfidence: roundTo(meanConf, 3),
      affectedRecordIds: deduped.map((it) => it.recordId),
      affectedStudentCodes: deduped.map((it) => it.studentCode),
      representativeExamples: sortedReps.slice(0, 4).map((it) => {
        const sc = scriptMap.get(it.recordId);
        const sq = sc?.subquestions.find((q) => q.subquestionId === it.subquestionId);
        return {
          recordId: it.recordId,
          studentCode: it.studentCode,
          totalScore: sc?.totalScore ?? 0,
          subquestionScore: sq?.score ?? 0,
          evidenceQuote: it.evidenceQuote,
          microDiagnosis: it.microDiagnosis,
          falsifiableCheck: it.falsifiableCheck,
          confidence: it.confidence
        };
      })
    });
  }

  return clusters.sort((a, b) => b.totalPointsLost - a.totalPointsLost || b.count - a.count);
}

// ============================================================================
// Miner 1: Same-Score Different-Cause Clustering
// ============================================================================

function vectorL1Distance(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let valid = 0;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    if (a[i]! < 0 || b[i]! < 0) continue; // skip un-evaluated split subq
    sum += Math.abs(a[i]! - b[i]!);
    valid += 1;
  }
  return valid > 0 ? sum / valid : 0;
}

function jaccardDistance(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? 1 - inter / union : 0;
}

function buildSameScoreDivergences(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[]
): SameScoreDivergentGroup[] {
  if (dataset.scripts.length < 2) return [];

  const attrsByRecord = new Map<string, MicroAttributionRecord[]>();
  for (const a of attributions) {
    if (a.mechanism === "correct_mastered") continue;
    const arr = attrsByRecord.get(a.recordId) ?? [];
    arr.push(a);
    attrsByRecord.set(a.recordId, arr);
  }

  const getMechSet = (recId: string): Set<string> =>
    new Set((attrsByRecord.get(recId) ?? []).map((a) => `${a.subquestionId}:${a.mechanism}`));

  // Prioritize full cross-subquestion score profile so complementary subquestion score swaps
  // (e.g. (2,0,0) vs (0,2,0) or Q1-high/Q2-low vs Q1-low/Q2-high) are NEVER masked by blank labels on Q3.
  const pairDivergence = (a: NormalizedStudentScript, b: NormalizedStudentScript): { vDist: number; jDist: number; combined: number } => {
    const subqDist = vectorL1Distance(a.subqScoreVector, b.subqScoreVector);
    const stepDist = a.stepScoreVector.length >= 2 ? vectorL1Distance(a.stepScoreVector, b.stepScoreVector) : subqDist;
    const vDist = dataset.rubricSubquestions.length >= 2
      ? 0.80 * subqDist + 0.20 * stepDist
      : stepDist;
    const jDist = jaccardDistance(getMechSet(a.recordId), getMechSet(b.recordId));
    // Strictly prioritize cross-subquestion score vector divergence; mechanism Jaccard serves
    // only as a bounded tie-breaker (+0.12 max) so identical-score pairs never outrank true
    // complementary subquestion swaps (e.g. (4,0,0) vs (1,4,0)).
    const combined = vDist + 0.12 * jDist;
    return { vDist, jDist, combined };
  };

  // Group non-extreme scripts (exclude full score and pure zero blank) into narrow score bands
  const nonExtreme = dataset.scripts.filter(
    (s) => s.totalScore > 0 && s.totalScore < dataset.totalScore - 1e-6
  );
  if (nonExtreme.length < 2) return [];

  const bandStep = dataset.totalScore <= 8 ? 1 : Math.max(1.5, Math.round(dataset.totalScore * 0.14 * 2) / 2);
  const bands = new Map<number, NormalizedStudentScript[]>();
  for (const sc of nonExtreme) {
    const bandIdx = Math.floor(sc.totalScore / bandStep);
    const list = bands.get(bandIdx) ?? [];
    list.push(sc);
    bands.set(bandIdx, list);
  }
  // If all non-extreme scripts fall within a narrow global score span (e.g. <= 2.5 pts), evaluate them as one cohesive band
  const nonExtScores = nonExtreme.map((s) => s.totalScore);
  const globalSpan = Math.max(...nonExtScores) - Math.min(...nonExtScores);
  if (globalSpan <= Math.max(2, dataset.totalScore * 0.18) && bands.size > 1) {
    bands.clear();
    bands.set(0, nonExtreme);
  }

  const results: SameScoreDivergentGroup[] = [];
  let gid = 1;

  for (const [, members] of bands.entries()) {
    if (members.length < 2) continue;

    let bestI = 0;
    let bestJ = 1;
    let bestCombinedDist = -1;
    let bestVecDist = 0;
    let bestJaccard = 0;

    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        if (Math.abs(members[i]!.totalScore - members[j]!.totalScore) > Math.max(bandStep, 2) + 1e-6) continue;
        const { vDist, jDist, combined } = pairDivergence(members[i]!, members[j]!);
        if (combined > bestCombinedDist) {
          bestCombinedDist = combined;
          bestVecDist = vDist;
          bestJaccard = jDist;
          bestI = i;
          bestJ = j;
        }
      }
    }

    if (bestVecDist < 0.20 && bestJaccard < 0.65) continue;

    // 2-medoid assignment around maximally divergent score-profile seeds
    const seedA = members[bestI]!;
    const seedB = members[bestJ]!;
    const groupA: NormalizedStudentScript[] = [];
    const groupB: NormalizedStudentScript[] = [];

    for (const sc of members) {
      if (sc.recordId === seedA.recordId) {
        groupA.push(sc);
        continue;
      }
      if (sc.recordId === seedB.recordId) {
        groupB.push(sc);
        continue;
      }
      const dA = pairDivergence(sc, seedA).combined;
      const dB = pairDivergence(sc, seedB).combined;
      if (dA <= dB) groupA.push(sc);
      else groupB.push(sc);
    }

    const summarizeSubgroup = (subMembers: NormalizedStudentScript[], seed: NormalizedStudentScript, idxLabel: string) => {
      const stepFailCounts = new Map<string, number>();
      const mechCounts = new Map<CognitiveMechanism, number>();
      // Compute complete mean subquestion score profile (using subqScoreVector so legacy split subqs are faithfully shown!)
      const subqMeanParts = dataset.rubricSubquestions.map((rq, sqIdx) => {
        let sum = 0;
        let cnt = 0;
        for (const sc of subMembers) {
          const rate = sc.subqScoreVector[sqIdx];
          if (rate !== undefined && rate >= 0) {
            sum += rate * rq.maxScore;
            cnt += 1;
          }
        }
        const meanVal = cnt > 0 ? roundTo(sum / cnt, 2) : 0;
        return `第(${rq.id})问均分 ${meanVal}/${rq.maxScore}`;
      });
      const subqScoreProfile = subqMeanParts.join("，");

      // Find which subquestion(s) this subgroup mastered vs failed
      const strongSubqs: string[] = [];
      const weakSubqs: string[] = [];
      dataset.rubricSubquestions.forEach((rq, sqIdx) => {
        let sum = 0;
        let cnt = 0;
        for (const sc of subMembers) {
          const rate = sc.subqScoreVector[sqIdx];
          if (rate !== undefined && rate >= 0) {
            sum += rate;
            cnt += 1;
          }
        }
        if (cnt === 0) return;
        const avgRate = sum / cnt;
        if (avgRate >= 0.70) strongSubqs.push(`第(${rq.id})问强(${Math.round(avgRate * 100)}%)`);
        else if (avgRate <= 0.35) weakSubqs.push(`第(${rq.id})问弱(${Math.round(avgRate * 100)}%)`);
      });

      for (const sc of subMembers) {
        for (const sq of sc.subquestions) {
          for (const st of sq.steps) {
            if (!st.mastered) {
              const label = `${sq.subquestionTitle}·${st.pointTitle}`;
              stepFailCounts.set(label, (stepFailCounts.get(label) ?? 0) + 1);
            }
          }
        }
        // Also record legacy-split 0-score subquestions if absent from sc.subquestions
        dataset.rubricSubquestions.forEach((rq, sqIdx) => {
          if (!sc.subquestions.some((q) => q.subquestionId === rq.id)) {
            const rate = sc.subqScoreVector[sqIdx];
            if (rate !== undefined && rate >= 0 && rate < 0.5) {
              const label = `${rq.title}（历史合并空失分）`;
              stepFailCounts.set(label, (stepFailCounts.get(label) ?? 0) + 1);
            }
          }
        });
        for (const a of attrsByRecord.get(sc.recordId) ?? []) {
          mechCounts.set(a.mechanism, (mechCounts.get(a.mechanism) ?? 0) + 1);
        }
      }
      const dominantFailedSteps = [...stepFailCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([label, cnt]) => `${label}（${cnt}/${subMembers.length}人失分）`);
      const dominantMechanisms = [...mechCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([m, cnt]) => ({
          mechanism: m,
          labelZh: MECHANISM_METADATA[m].labelZh,
          count: cnt
        }));

      const seedAttrs = attrsByRecord.get(seed.recordId) ?? [];
      const bestAnchorAttr = [...seedAttrs].sort((a, b) => b.pointsLost - a.pointsLost || b.evidenceQuote.length - a.evidenceQuote.length)[0];
      const subqBreakdown = dataset.rubricSubquestions
        .map((rq, sqIdx) => {
          const sq = seed.subquestions.find((q) => q.subquestionId === rq.id);
          if (sq) return `第(${rq.id})问 ${sq.score}/${rq.maxScore}`;
          const rate = seed.subqScoreVector[sqIdx];
          if (rate !== undefined && rate >= 0) return `第(${rq.id})问 ${roundTo(rate * rq.maxScore, 1)}/${rq.maxScore}`;
          return `第(${rq.id})问 未拆空`;
        })
        .join("，");

      const profileTag = strongSubqs.length > 0 && weakSubqs.length > 0
        ? `${strongSubqs[0]}但${weakSubqs[0]}`
        : (dominantMechanisms[0]?.labelZh ?? "特定步骤失分");

      const failedSq = seed.subquestions.find((q) => q.lostPoints > 0);
      const safeQuote = bestAnchorAttr?.evidenceQuote
        || failedSq?.studentFinalAnswer
        || failedSq?.steps.find((s) => !s.mastered && s.reason)?.reason
        || seed.subquestions[0]?.studentFinalAnswer
        || "未作答";

      return {
        subgroupLabel: `${idxLabel}（${profileTag}）`,
        studentCount: subMembers.length,
        recordIds: subMembers.map((m) => m.recordId),
        studentCodes: subMembers.map((m) => m.studentCode),
        subqScoreProfile,
        dominantFailedSteps,
        dominantMechanisms,
        sampleAnchor: {
          recordId: seed.recordId,
          studentCode: seed.studentCode,
          totalScore: seed.totalScore,
          subqBreakdown,
          evidenceQuote: safeQuote
        }
      };
    };

    const subA = summarizeSubgroup(groupA, seedA, "亚型 A");
    const subB = summarizeSubgroup(groupB, seedB, "亚型 B");
    const minScore = Math.min(...members.map((m) => m.totalScore));
    const maxScore = Math.max(...members.map((m) => m.totalScore));
    const scoreBandLabel = minScore === maxScore
      ? `${minScore} 分同分群体`
      : `${minScore}–${maxScore} 分相近分数段`;

    results.push({
      groupId: `SSDC-${String(gid++).padStart(2, "0")}`,
      scoreBandLabel,
      minScore,
      maxScore,
      totalStudentsInBand: members.length,
      vectorDivergenceScore: roundTo(bestVecDist, 3),
      mechanismJaccardDistance: roundTo(bestJaccard, 3),
      subgroups: [subA, subB],
      pedagogicalImplication: `同处于「${scoreBandLabel}」（共 ${members.length} 人），但完整得分画像互补分裂：${subA.subgroupLabel}（${subA.studentCount}人，${subA.subqScoreProfile}）vs ${subB.subgroupLabel}（${subB.studentCount}人，${subB.subqScoreProfile}），按总分统一补练将严重错配靶点。`
    });
  }

  return results
    .sort((a, b) =>
      (b.vectorDivergenceScore + b.mechanismJaccardDistance) * Math.log2(b.totalStudentsInBand + 1)
      - (a.vectorDivergenceScore + a.mechanismJaccardDistance) * Math.log2(a.totalStudentsInBand + 1)
    )
    .slice(0, 4);
}

// ============================================================================
// Miner 2: Cross-Step / Cross-Subquestion Co-Failure & Prerequisite Graph
// ============================================================================

function buildCoFailureGraph(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[]
): { edges: CoFailureEdge[]; spuriousWarnings: CoFailureEdge[] } {
  const n = dataset.sampleCount;
  if (n < 3) return { edges: [], spuriousWarnings: [] };

  // Build explicit propagation index from Stage 2
  const explicitPropMap = new Map<string, Set<string>>();
  for (const attr of attributions) {
    if (attr.explicitPropagationFromSubqId && attr.explicitPropagationFromSubqId !== attr.subquestionId) {
      const key = `${attr.explicitPropagationFromSubqId}->${attr.subquestionId}`;
      const set = explicitPropMap.get(key) ?? new Set<string>();
      set.add(attr.recordId);
      explicitPropMap.set(key, set);
    }
  }

  interface BinaryNode {
    nodeType: "subquestion" | "step";
    id: string;
    label: string;
    subquestionId: string;
    orderIdx: number;
    /** Map recordId -> true (failed) | false (passed) */
    failByRecord: Map<string, boolean>;
  }

  const nodes: BinaryNode[] = [];
  // Prefer subquestion-level nodes for cross-question links + step-level nodes for large multi-step questions
  if (dataset.rubricSubquestions.length >= 2) {
    dataset.rubricSubquestions.forEach((sq, idx) => {
      const failByRecord = new Map<string, boolean>();
      for (const sc of dataset.scripts) {
        const inst = sc.subquestions.find((q) => q.subquestionId === sq.id);
        if (!inst) continue;
        failByRecord.set(sc.recordId, inst.lostPoints > 1e-6);
      }
      nodes.push({
        nodeType: "subquestion",
        id: sq.id,
        label: sq.title,
        subquestionId: sq.id,
        orderIdx: idx,
        failByRecord
      });
    });
  }

  // Also include rubric steps (for multi-step large questions) up to 14 steps to keep graph crisp
  if (dataset.rubricSteps.length >= 2 && dataset.rubricSteps.length <= 18) {
    for (const st of dataset.rubricSteps) {
      // Skip if subquestion has only 1 step (redundant with subquestion node)
      const siblingCount = dataset.rubricSteps.filter((x) => x.subquestionId === st.subquestionId).length;
      if (siblingCount <= 1 && dataset.rubricSubquestions.length >= 2) continue;
      const failByRecord = new Map<string, boolean>();
      for (const sc of dataset.scripts) {
        const sq = sc.subquestions.find((q) => q.subquestionId === st.subquestionId);
        const step = sq?.steps.find((p) => p.pointId === st.pointId);
        if (!step) continue;
        failByRecord.set(sc.recordId, !step.mastered);
      }
      nodes.push({
        nodeType: "step",
        id: st.stepKey,
        label: `${st.subquestionTitle}·${st.pointTitle}`,
        subquestionId: st.subquestionId,
        orderIdx: st.orderIndex,
        failByRecord
      });
    }
  }

  const scriptCodeMap = new Map(dataset.scripts.map((s) => [s.recordId, s.studentCode]));
  const allEdges: CoFailureEdge[] = [];
  let eid = 1;

  for (let i = 0; i < nodes.length; i += 1) {
    const nodeA = nodes[i]!;
    for (let j = i + 1; j < nodes.length; j += 1) {
      const nodeB = nodes[j]!;
      // Only compare same-level pairs (subq-subq or step-step)
      if (nodeA.nodeType !== nodeB.nodeType) continue;

      let a = 0; // both fail
      let b = 0; // A fail, B pass
      let c = 0; // A pass, B fail
      let d = 0; // both pass
      const bothFailRecordIds: string[] = [];

      for (const [recId, failA] of nodeA.failByRecord.entries()) {
        const failB = nodeB.failByRecord.get(recId);
        if (failB === undefined) continue;
        if (failA && failB) {
          a += 1;
          bothFailRecordIds.push(recId);
        } else if (failA && !failB) {
          b += 1;
        } else if (!failA && failB) {
          c += 1;
        } else {
          d += 1;
        }
      }

      const nTotal = a + b + c + d;
      if (nTotal < 3 || a < 2) continue;

      const pFailA = (a + b) / nTotal;
      const pFailB = (a + c) / nTotal;
      const pFailBGivenFailA = (a + b) > 0 ? a / (a + b) : 0;
      const pFailBGivenPassA = (c + d) > 0 ? c / (c + d) : 0;
      const pFailAGivenFailB = (a + c) > 0 ? a / (a + c) : 0;
      const lift = pFailA > 0 && pFailB > 0 ? (a / nTotal) / (pFailA * pFailB) : 1;

      const phiDenom = Math.sqrt((a + b) * (c + d) * (a + c) * (b + d));
      const phi = phiDenom > 0 ? (a * d - b * c) / phiDenom : 0;
      const directionalAsymmetry = pFailBGivenFailA - pFailAGivenFailB;
      const pVal = fisherExactTwoSided(a, b, c, d);

      const propKey = `${nodeA.subquestionId}->${nodeB.subquestionId}`;
      const propRecs = nodeA.subquestionId !== nodeB.subquestionId
        ? [...(explicitPropMap.get(propKey) ?? [])]
        : [];

      const hasVariance = (a + b) > 0 && (c + d) > 0 && (a + c) > 0 && (b + d) > 0;
      let relationType: CoFailureRelationType;
      let cautionNote: string;

      if (propRecs.length >= 2 || (propRecs.length >= 1 && nTotal <= 8)) {
        relationType = "explicit_propagation";
        cautionNote = `有 ${propRecs.length} 份卷面存在显式跨问数值/符号代入链，证实存在错误向下游传导（其余共现仍需区分独立失误）。`;
      } else if (!hasVariance) {
        relationType = "insufficient_sample_for_inference";
        cautionNote = `该配对存在零变异（至少一项几乎全员失分或全员通过，2x2 列联表为 ${a}/${b}/${c}/${d}），无法开展独立性或相关性统计检验，严禁将其表述为“统计独立”或“因果传递”。`;
      } else if (nTotal < 10) {
        relationType = "insufficient_sample_for_inference";
        cautionNote = `样本量仅 ${nTotal} 份（双侧 Fisher 精确检验 p=${pVal.toFixed(3)}），仅记录共现频次，严禁推断因果依赖。`;
      } else if (pVal >= 0.05) {
        if (Math.abs(phi) < 0.15 && lift < 1.15) {
          relationType = "spurious_high_base_rate";
          cautionNote = `两项同时失分 ${a}/${nTotal} 人，但 2x2 列联表（双失分 ${a}、仅前失分 ${b}、仅后失分 ${c}、双通过 ${d}）测得 phi=${phi.toFixed(2)}、提升度 Lift=${lift.toFixed(2)}、双侧 Fisher 精确检验 p=${pVal.toFixed(3)}（≥ 0.05），在本样本中无统计关联（高基础失分率导致的偶然重叠），严禁推断因果关联或合并为同一错因！`;
        } else if (lift < 1.15) {
          relationType = "spurious_high_base_rate";
          cautionNote = `两项同时失分 ${a}/${nTotal} 人，2x2 列联表（双失分 ${a}、仅前失分 ${b}、仅后失分 ${c}、双通过 ${d}）测得 phi=${phi.toFixed(2)}、Lift=${lift.toFixed(2)}、双侧 Fisher 精确检验 p=${pVal.toFixed(3)}（≥ 0.05，未达统计显著，注：未达显著不等同于严格统计独立，但完全缺乏因果或合并错因依据）。`;
        } else {
          relationType = "co_occurrence_only";
          cautionNote = `统计关联未达显著阈值（phi=${phi.toFixed(2)}，Lift=${lift.toFixed(2)}，双侧 Fisher 精确检验 p=${pVal.toFixed(3)} ≥ 0.05），仅作样本内伴随观察，禁止因果归因或合并错因。`;
        }
      } else if (lift < 1.15) {
        // Statistically significant (p < 0.05) due to large N, yet Lift < 1.15 because base failure rates are very high!
        relationType = "co_occurrence_only";
        cautionNote = `因两项基础失分率均较高，虽双侧 Fisher 精确检验达显著（p=${pVal.toFixed(4)} < 0.05，phi=${phi.toFixed(2)}），但提升度仅 Lift=${lift.toFixed(2)}，效应量微弱且无逐卷代入证据，仅属伴随共现，不可推断强因果。`;
      } else if (
        directionalAsymmetry >= 0.12
        && pFailBGivenFailA >= 0.65
        && pFailBGivenFailA - pFailBGivenPassA >= 0.20
      ) {
        relationType = "prerequisite_dependency";
        cautionNote = `存在显著统计前置依赖特征（${nodeA.label} 失分时 ${nodeB.label} 失分率 ${(pFailBGivenFailA * 100).toFixed(1)}% vs 掌握时 ${(pFailBGivenPassA * 100).toFixed(1)}%，Lift=${lift.toFixed(2)}，双侧 Fisher 精确检验 p=${pVal.toFixed(4)} < 0.05），但仍属统计相关而非逐卷代入因果。`;
      } else {
        relationType = "co_occurrence_only";
        cautionNote = `两项呈显著双向共现（Lift=${lift.toFixed(2)}，phi=${phi.toFixed(2)}，双侧 Fisher 精确检验 p=${pVal.toFixed(4)} < 0.05），可能共享前置能力短板，但无单向因果证据。`;
      }

      allEdges.push({
        edgeId: `CF-${String(eid++).padStart(2, "0")}`,
        nodeAType: nodeA.nodeType,
        nodeAId: nodeA.id,
        nodeALabel: nodeA.label,
        nodeBType: nodeB.nodeType,
        nodeBId: nodeB.id,
        nodeBLabel: nodeB.label,
        nTotal,
        nBothFail: a,
        nAFailBPass: b,
        nAPassBFail: c,
        nBothPass: d,
        pFailA: roundTo(pFailA, 4),
        pFailB: roundTo(pFailB, 4),
        pFailBGivenFailA: roundTo(pFailBGivenFailA, 4),
        pFailBGivenPassA: roundTo(pFailBGivenPassA, 4),
        pFailAGivenFailB: roundTo(pFailAGivenFailB, 4),
        lift: roundTo(lift, 3),
        phiCoefficient: roundTo(phi, 3),
        directionalAsymmetry: roundTo(directionalAsymmetry, 3),
        fisherPValue: roundTo(pVal, 5),
        explicitPropagationCount: propRecs.length,
        explicitPropagationRecordIds: propRecs,
        relationType,
        cautionNote,
        affectedBothRecordIds: bothFailRecordIds,
        affectedBothStudentCodes: bothFailRecordIds.map((id) => scriptCodeMap.get(id) ?? id)
      });
    }
  }

  const edges = allEdges
    .filter((e) => e.relationType !== "spurious_high_base_rate")
    .sort((a, b) => {
      const rank = (t: CoFailureRelationType) =>
        t === "explicit_propagation" ? 4
          : t === "prerequisite_dependency" ? 3
            : t === "co_occurrence_only" ? 2 : 1;
      return rank(b.relationType) - rank(a.relationType)
        || b.phiCoefficient - a.phiCoefficient
        || b.nBothFail - a.nBothFail;
    })
    .slice(0, 8);

  const spuriousWarnings = allEdges
    .filter((e) => {
      const hasVar = (e.nBothFail + e.nAFailBPass) > 0 && (e.nAPassBFail + e.nBothPass) > 0
        && (e.nBothFail + e.nAPassBFail) > 0 && (e.nAFailBPass + e.nBothPass) > 0;
      return hasVar && (e.relationType === "spurious_high_base_rate" || (e.relationType === "co_occurrence_only" && e.fisherPValue >= 0.05 && e.nBothFail >= 3));
    })
    .sort((a, b) => Math.abs(a.phiCoefficient) - Math.abs(b.phiCoefficient) || b.nBothFail - a.nBothFail)
    .slice(0, 4);

  return { edges, spuriousWarnings };
}

// ============================================================================
// Miner 3: High-Scorer Ceiling Bottlenecks
// ============================================================================

function buildCeilingBottlenecks(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[]
): CeilingBottleneckItem[] {
  const n = dataset.sampleCount;
  if (n < 3) return [];

  // High scorers: top 30% (min 2) who lost at least some points, OR scripts with scoreRate >= 0.70 and < 1.0
  const sortedDesc = [...dataset.scripts].sort((a, b) => b.totalScore - a.totalScore);
  const topCutoffIdx = Math.max(2, Math.ceil(n * 0.30));
  const topThreshold = Math.min(
    sortedDesc[Math.min(topCutoffIdx - 1, n - 1)]!.totalScore,
    dataset.totalScore * 0.75
  );

  const highScorers = dataset.scripts.filter(
    (s) => s.totalScore >= topThreshold && s.totalScore > 0
  );
  const highScorersWithLoss = highScorers.filter((s) => s.totalScore < dataset.totalScore - 1e-6);
  if (highScorersWithLoss.length === 0) return [];

  const highIdSet = new Set(highScorersWithLoss.map((s) => s.recordId));
  const highAttrs = attributions.filter(
    (a) => highIdSet.has(a.recordId) && a.mechanism !== "correct_mastered"
  );

  const byStep = new Map<string, MicroAttributionRecord[]>();
  for (const a of highAttrs) {
    const key = `${a.subquestionId}::${a.stepId}`;
    const arr = byStep.get(key) ?? [];
    arr.push(a);
    byStep.set(key, arr);
  }

  const subqTitleMap = new Map(dataset.rubricSubquestions.map((s) => [s.id, s.title]));
  const items: CeilingBottleneckItem[] = [];
  let bid = 1;

  for (const [, list] of byStep.entries()) {
    const uniqueRec = new Map<string, MicroAttributionRecord>();
    for (const a of list) {
      if (!uniqueRec.has(a.recordId)) uniqueRec.set(a.recordId, a);
    }
    const deduped = [...uniqueRec.values()];
    if (deduped.length < 1) continue;
    const mechFreq = new Map<CognitiveMechanism, number>();
    for (const a of deduped) {
      mechFreq.set(a.mechanism, (mechFreq.get(a.mechanism) ?? 0) + 1);
    }
    const domMech = [...mechFreq.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const first = deduped[0]!;
    const pointsLost = deduped.reduce((s, a) => s + a.pointsLost, 0);

    items.push({
      bottleneckId: `CEIL-${String(bid++).padStart(2, "0")}`,
      highScorerDefinition: `高分段（总分 ≥ ${roundTo(topThreshold, 1)} 分，共 ${highScorers.length} 人，其中未满分 ${highScorersWithLoss.length} 人）`,
      highScorerCount: highScorers.length,
      subquestionId: first.subquestionId,
      subquestionTitle: subqTitleMap.get(first.subquestionId) ?? first.subquestionId,
      stepId: first.stepId,
      stepTitle: first.stepTitle,
      dominantFamily: MECHANISM_METADATA[domMech].family,
      dominantMechanism: domMech,
      dominantMechanismLabelZh: MECHANISM_METADATA[domMech].labelZh,
      highScorerAffectedCount: deduped.length,
      highScorerAffectedRate: roundTo(deduped.length / Math.max(1, highScorers.length), 4),
      pointsLostAmongHighScorers: roundTo(pointsLost, 2),
      affectedRecordIds: deduped.map((a) => a.recordId),
      affectedStudentCodes: deduped.map((a) => a.studentCode),
      representativeQuotes: deduped.slice(0, 3).map((a) => ({
        recordId: a.recordId,
        studentCode: a.studentCode,
        quote: a.evidenceQuote,
        diagnosis: a.microDiagnosis
      }))
    });
  }

  return items
    .sort((a, b) => b.pointsLostAmongHighScorers - a.pointsLostAmongHighScorers || b.highScorerAffectedCount - a.highScorerAffectedCount)
    .slice(0, 4);
}

// ============================================================================
// Miner 4: Low-Scorer High-Leverage Targets
// ============================================================================

function buildHighLeverageTargets(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[]
): HighLeverageTargetItem[] {
  const n = dataset.sampleCount;
  if (n < 3) return [];

  const sortedAsc = [...dataset.scripts].sort((a, b) => a.totalScore - b.totalScore);
  const lowCutoffIdx = Math.max(2, Math.ceil(n * 0.35));
  const lowThreshold = Math.max(
    sortedAsc[Math.min(lowCutoffIdx - 1, n - 1)]!.totalScore,
    dataset.totalScore * 0.59
  );
  const lowScorers = dataset.scripts.filter((s) => s.totalScore <= lowThreshold && s.totalScore < dataset.totalScore - 1e-6);
  const midTier = dataset.scripts.filter((s) => s.totalScore > lowThreshold && s.totalScore < dataset.totalScore - 1e-6);
  if (lowScorers.length === 0) return [];

  const lowIdSet = new Set(lowScorers.map((s) => s.recordId));
  const attrsByStep = new Map<string, MicroAttributionRecord[]>();
  for (const a of attributions) {
    if (!lowIdSet.has(a.recordId)) continue;
    const key = `${a.subquestionId}::${a.stepId}`;
    const arr = attrsByStep.get(key) ?? [];
    arr.push(a);
    attrsByStep.set(key, arr);
  }

  const items: HighLeverageTargetItem[] = [];
  let tid = 1;

  for (const st of dataset.rubricSteps) {
    let lowEval = 0;
    let lowMastered = 0;
    const lowFailedIds: string[] = [];
    const lowFailedCodes: string[] = [];

    for (const sc of lowScorers) {
      const sq = sc.subquestions.find((q) => q.subquestionId === st.subquestionId);
      const step = sq?.steps.find((p) => p.pointId === st.pointId);
      if (!step) continue;
      lowEval += 1;
      if (step.mastered) lowMastered += 1;
      else {
        lowFailedIds.push(sc.recordId);
        lowFailedCodes.push(sc.studentCode);
      }
    }
    if (lowEval === 0 || lowFailedIds.length === 0) continue;

    let allEval = 0;
    let allMastered = 0;
    for (const sc of dataset.scripts) {
      const sq = sc.subquestions.find((q) => q.subquestionId === st.subquestionId);
      const step = sq?.steps.find((p) => p.pointId === st.pointId);
      if (!step) continue;
      allEval += 1;
      if (step.mastered) allMastered += 1;
    }

    let midEval = 0;
    let midMastered = 0;
    for (const sc of midTier) {
      const sq = sc.subquestions.find((q) => q.subquestionId === st.subquestionId);
      const step = sq?.steps.find((p) => p.pointId === st.pointId);
      if (!step) continue;
      midEval += 1;
      if (step.mastered) midMastered += 1;
    }

    const lowRate = lowMastered / lowEval;
    const allRate = allEval > 0 ? allMastered / allEval : 0;
    const midRate = midEval > 0 ? midMastered / midEval : allRate;

    // Dominant mechanism among low scorers who missed this step/subq
    const stepAttrs = attrsByStep.get(st.stepKey)
      ?? attributions.filter((a) => lowIdSet.has(a.recordId) && a.subquestionId === st.subquestionId);
    const mechFreq = new Map<CognitiveMechanism, number>();
    for (const a of stepAttrs) {
      mechFreq.set(a.mechanism, (mechFreq.get(a.mechanism) ?? 0) + 1);
    }
    const domMech: CognitiveMechanism = mechFreq.size > 0
      ? [...mechFreq.entries()].sort((a, b) => b[1] - a[1])[0]![0]
      : "physical_law_misselection";
    const correctability = Math.max(0.35, MECHANISM_METADATA[domMech].correctabilityFactor);
    const reachability = 0.30 + 0.70 * midRate;
    const leverageIndex = st.maxScore * (1 - lowRate) * correctability * reachability;
    const potentialMeanGainIfFixed = (lowFailedIds.length * st.maxScore * 0.5) / Math.max(1, n);

    items.push({
      targetId: `LEV-${String(tid++).padStart(2, "0")}`,
      lowScorerDefinition: `待突破低分段（总分 ≤ ${roundTo(lowThreshold, 1)} 分，共 ${lowScorers.length} 人）`,
      lowScorerCount: lowScorers.length,
      subquestionId: st.subquestionId,
      subquestionTitle: st.subquestionTitle,
      stepId: st.pointId,
      stepTitle: st.pointTitle,
      stepMaxScore: st.maxScore,
      lowScorerMasteryRate: roundTo(lowRate, 4),
      overallMasteryRate: roundTo(allRate, 4),
      midTierMasteryRate: roundTo(midRate, 4),
      dominantMechanism: domMech,
      dominantMechanismLabelZh: MECHANISM_METADATA[domMech].labelZh,
      correctabilityFactor: roundTo(correctability, 2),
      leverageIndex: roundTo(leverageIndex, 3),
      potentialMeanGainIfFixed: roundTo(potentialMeanGainIfFixed, 2),
      affectedRecordIds: lowFailedIds,
      affectedStudentCodes: lowFailedCodes,
      representativeQuotes: stepAttrs.slice(0, 3).map((a) => ({
        recordId: a.recordId,
        studentCode: a.studentCode,
        quote: a.evidenceQuote
      }))
    });
  }

  return items.sort((a, b) => b.leverageIndex - a.leverageIndex).slice(0, 5);
}

// ============================================================================
// Miner 5: Strategy Path Divergence
// ============================================================================

function buildStrategyDivergences(
  dataset: NormalizedCohortDataset,
  attributions: readonly MicroAttributionRecord[]
): StrategyDivergenceItem[] {
  // Small questions (choice/short-blank) rarely record distinct derivation strategies;
  // comparing "standard_rubric" (assigned to full-score) vs "direct_short_response" (assigned to wrong)
  // would be tautological. Only run strategy path divergence on multi-step large questions.
  if (dataset.questionType === "small") return [];
  const attrByRecSubq = new Map<string, MicroAttributionRecord[]>();
  for (const a of attributions) {
    const k = `${a.recordId}::${a.subquestionId}`;
    const arr = attrByRecSubq.get(k) ?? [];
    arr.push(a);
    attrByRecSubq.set(k, arr);
  }

  const out: StrategyDivergenceItem[] = [];
  for (const rubricSq of dataset.rubricSubquestions) {
    const buckets = new Map<string, {
      label: string;
      records: Array<{ sc: NormalizedStudentScript; sq: NormalizedStudentScript["subquestions"][number] }>;
    }>();
    let attemptedTotal = 0;

    for (const sc of dataset.scripts) {
      const sq = sc.subquestions.find((q) => q.subquestionId === rubricSq.id);
      if (!sq || sq.isPureBlank) continue;
      attemptedTotal += 1;
      const b = buckets.get(sq.detectedStrategyKey) ?? { label: sq.detectedStrategyLabel, records: [] };
      b.records.push({ sc, sq });
      buckets.set(sq.detectedStrategyKey, b);
    }

    if (buckets.size < 2 || attemptedTotal < 4) continue;

    const paths = [...buckets.entries()]
      .map(([strategyKey, { label, records }]) => {
        const fullCount = records.filter((r) => rubricSq.maxScore > 0 && Math.abs(r.sq.score - rubricSq.maxScore) < 1e-6).length;
        const meanRate = records.reduce((s, r) => s + r.sq.scoreRate, 0) / records.length;
        const mechFreq = new Map<string, number>();
        for (const r of records) {
          for (const a of attrByRecSubq.get(`${r.sc.recordId}::${rubricSq.id}`) ?? []) {
            if (a.family !== "non_error_or_abstain") {
              mechFreq.set(a.mechanismLabelZh, (mechFreq.get(a.mechanismLabelZh) ?? 0) + 1);
            }
          }
        }
        const domErr = [...mechFreq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        return {
          strategyKey,
          strategyLabel: label,
          studentCount: records.length,
          shareOfAttempted: roundTo(records.length / attemptedTotal, 4),
          fullScoreRate: roundTo(fullCount / records.length, 4),
          meanScoreRate: roundTo(meanRate, 4),
          ...(domErr ? { dominantErrorMechanism: domErr } : {}),
          representativeRecordIds: records.slice(0, 4).map((r) => r.sc.recordId),
          representativeStudentCodes: records.slice(0, 4).map((r) => r.sc.studentCode)
        };
      })
      .sort((a, b) => b.studentCount - a.studentCount);

    const best = [...paths].sort((a, b) => b.meanScoreRate - a.meanScoreRate)[0]!;
    const worst = [...paths].sort((a, b) => a.meanScoreRate - b.meanScoreRate)[0]!;
    const gap = Math.abs(best.meanScoreRate - worst.meanScoreRate);
    if (gap < 0.12) continue;

    out.push({
      subquestionId: rubricSq.id,
      subquestionTitle: rubricSq.title,
      paths: paths.slice(0, 5),
      divergenceSummary: `${rubricSq.title} 动笔样本（${attemptedTotal}人）呈现 ${paths.length} 条策略路径分化：「${best.strategyLabel}」（${best.studentCount}人，平均得分率 ${(best.meanScoreRate * 100).toFixed(1)}%）显著高于「${worst.strategyLabel}」（${worst.studentCount}人，平均得分率 ${(worst.meanScoreRate * 100).toFixed(1)}%）。`
    });
  }

  return out;
}

// ============================================================================
// Main Stage 3 Entry Point
// ============================================================================

export function buildDeterministicCognitiveGraph(
  dataset: NormalizedCohortDataset,
  stage2: Stage2Output,
  options?: { disableGraphMining?: boolean }
): Stage3CognitiveGraph {
  const epistemicProfile = buildEpistemicProfile(dataset, stage2);
  const subquestionSummaries = buildSubquestionSummaries(dataset, stage2.attributions);
  const mechanismClusters = buildMechanismClusters(dataset, stage2.attributions, subquestionSummaries);

  const insufficientEvidenceCases = stage2.attributions
    .filter((a) => a.mechanism === "insufficient_evidence")
    .map((a) => {
      const sc = dataset.scripts.find((s) => s.recordId === a.recordId);
      const sq = sc?.subquestions.find((q) => q.subquestionId === a.subquestionId);
      return {
        recordId: a.recordId,
        studentCode: a.studentCode,
        subquestionId: a.subquestionId,
        reason: a.microDiagnosis,
        visualClarity: sq?.visualClarity ?? "unknown",
        riskFlags: sq?.riskFlags ?? []
      };
    });

  if (options?.disableGraphMining) {
    return {
      epistemicProfile,
      subquestionSummaries,
      mechanismClusters,
      sameScoreDivergences: [],
      coFailureEdges: [],
      spuriousCorrelationWarnings: [],
      ceilingBottlenecks: [],
      highLeverageTargets: [],
      strategyDivergences: [],
      insufficientEvidenceCases
    };
  }

  const sameScoreDivergences = buildSameScoreDivergences(dataset, stage2.attributions);
  const { edges: coFailureEdges, spuriousWarnings: spuriousCorrelationWarnings } = buildCoFailureGraph(
    dataset,
    stage2.attributions
  );
  const ceilingBottlenecks = buildCeilingBottlenecks(dataset, stage2.attributions);
  const highLeverageTargets = buildHighLeverageTargets(dataset, stage2.attributions);
  const strategyDivergences = buildStrategyDivergences(dataset, stage2.attributions);

  return {
    epistemicProfile,
    subquestionSummaries,
    mechanismClusters,
    sameScoreDivergences,
    coFailureEdges,
    spuriousCorrelationWarnings,
    ceilingBottlenecks,
    highLeverageTargets,
    strategyDivergences,
    insufficientEvidenceCases
  };
}
