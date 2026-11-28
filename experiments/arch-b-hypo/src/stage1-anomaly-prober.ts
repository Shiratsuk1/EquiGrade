import type {
  AnomalySignal,
  DataQualityProfile,
  LoadedTemplateCohort,
  NormalizedStudentRecord,
  RawDecision,
  Stage1ProbeResult
} from "./types.ts";

function round(v: number, d = 4): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function normalizeExpr(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:mathrm|text|textrm|left|right)\s*\{?([^{}]*)\}?/g, "$1")
    .replace(/\s+/g, "")
    .trim();
}

function computeSarleBimodality(values: number[]): number | null {
  const n = values.length;
  if (n < 8) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const diffs = values.map((v) => v - mean);
  const m2 = diffs.reduce((s, d) => s + d ** 2, 0) / n;
  if (m2 <= 1e-9) return 0;
  const m3 = diffs.reduce((s, d) => s + d ** 3, 0) / n;
  const m4 = diffs.reduce((s, d) => s + d ** 4, 0) / n;
  const skewness = m3 / (m2 ** 1.5);
  const excessKurtosis = m4 / (m2 ** 2) - 3;
  // Sarle's bimodality coefficient with finite-sample denominator adjustment
  const denom = excessKurtosis + (3 * ((n - 1) ** 2)) / ((n - 2) * (n - 3));
  if (denom <= 1e-9) return null;
  return round((skewness ** 2 + 1) / denom, 4);
}

function isDecisionMastered(dec: RawDecision | undefined, sqStatus: string, maxPointScore: number): boolean {
  if (sqStatus === "correct") return true;
  if (!dec) return false;
  if (dec.decisionSource === "final_answer_authority") return true;
  if (dec.status === "satisfied") return true;
  if (maxPointScore > 0 && dec.awardedScore >= maxPointScore - 1e-6) return true;
  return false;
}

function computePhi(n11: number, n10: number, n01: number, n00: number): number | null {
  const denom = Math.sqrt((n11 + n10) * (n01 + n00) * (n11 + n01) * (n10 + n00));
  if (denom <= 1e-9) return null;
  return round((n11 * n00 - n10 * n01) / denom, 4);
}

export function runStage1AnomalyProber(cohort: LoadedTemplateCohort): Stage1ProbeResult {
  const records = cohort.effectiveRecords;
  const n = records.length;
  const totalMax = cohort.totalScore;
  const signals: AnomalySignal[] = [];
  let seq = 1;
  const nextId = () => `SIG-${String(seq++).padStart(2, "0")}`;

  const powerTier: DataQualityProfile["powerTier"] =
    n >= 30 ? "sufficient" : n >= 15 ? "moderate" : n >= 8 ? "small_sample" : "tiny_sample";
  const canGeneralizeCohortWide = n >= 15;

  const scores = records.map((r) => r.totalScore);
  const sortedScores = [...scores].sort((a, b) => a - b);
  const meanScore = n > 0 ? round(scores.reduce((a, b) => a + b, 0) / n, 2) : 0;
  const medianScore = n > 0
    ? round(n % 2 === 1 ? sortedScores[(n - 1) / 2]! : (sortedScores[n / 2 - 1]! + sortedScores[n / 2]!) / 2, 2)
    : 0;
  const stdDev = n > 0
    ? round(Math.sqrt(scores.reduce((s, v) => s + (v - meanScore) ** 2, 0) / n), 2)
    : 0;
  const bimodalityCoefficient = computeSarleBimodality(scores);

  const pendingReviewCount = records.filter((r) => r.requiresHumanReview).length;
  const lowConfidenceRecordCount = records.filter((r) => r.lowConfidenceSubqCount > 0).length;
  const pureBlankSheetCount = records.filter((r) => {
    const sqVals = Object.values(r.subquestions);
    return sqVals.length > 0 && sqVals.every((s) => s.isPureBlank);
  }).length;

  let totalSubqInstances = 0;
  let totalUncertainInstances = 0;
  let totalHeavyAltInstances = 0;

  const subquestionQuality: DataQualityProfile["subquestionQuality"] = [];

  for (const sqRubric of cohort.subquestions) {
    const sqId = sqRubric.id;
    const evalRecs = records.filter((r) => Boolean(r.subquestions[sqId]));
    const m = evalRecs.length;
    totalSubqInstances += m;

    let scoreSum = 0;
    let fullCount = 0;
    let partialCount = 0;
    let zeroCount = 0;
    let pureBlankCount = 0;
    let attemptedZeroCount = 0;
    let uncertainOrUnreadableCount = 0;
    let heavyAlterationCount = 0;

    const wrongExprBuckets = new Map<string, { display: string; recordIds: string[] }>();

    for (const r of evalRecs) {
      const sq = r.subquestions[sqId]!;
      scoreSum += sq.score;
      if (sqRubric.maxScore > 0 && sq.score >= sqRubric.maxScore - 1e-6) fullCount += 1;
      else if (sq.score <= 1e-6) {
        zeroCount += 1;
        if (sq.isPureBlank) pureBlankCount += 1;
        else attemptedZeroCount += 1;
      } else {
        partialCount += 1;
      }

      const hasUncertain =
        sq.finalAnswerStatus === "uncertain"
        || sq.finalAnswerConfidence < 0.75
        || sq.decisions.some((d) => d.status === "unreadable" || d.status === "insufficient_evidence");
      if (hasUncertain) {
        uncertainOrUnreadableCount += 1;
        totalUncertainInstances += 1;
      }
      if (sq.hasHeavyAlteration) {
        heavyAlterationCount += 1;
        totalHeavyAltInstances += 1;
      }

      if (sq.finalAnswerStatus === "incorrect" && sq.studentFinalAnswer) {
        const key = normalizeExpr(sq.studentFinalAnswer);
        if (key) {
          let b = wrongExprBuckets.get(key);
          if (!b) {
            b = { display: sq.studentFinalAnswer, recordIds: [] };
            wrongExprBuckets.set(key, b);
          }
          b.recordIds.push(r.recordId);
        }
      }
    }

    const topWrongAnswers = [...wrongExprBuckets.values()]
      .sort((a, b) => b.recordIds.length - a.recordIds.length)
      .slice(0, 6)
      .map((b) => ({
        expression: b.display,
        count: b.recordIds.length,
        recordIds: b.recordIds
      }));

    subquestionQuality.push({
      subquestionId: sqId,
      title: sqRubric.title,
      evaluatedCount: m,
      maxScore: sqRubric.maxScore,
      meanScore: m > 0 ? round(scoreSum / m, 2) : 0,
      scoreRate: m > 0 && sqRubric.maxScore > 0 ? round(scoreSum / (m * sqRubric.maxScore), 4) : 0,
      fullCount,
      partialCount,
      zeroCount,
      pureBlankCount,
      attemptedZeroCount,
      uncertainOrUnreadableCount,
      heavyAlterationCount,
      topWrongAnswers
    });
  }

  const overallUnreadableOrUncertainRate =
    totalSubqInstances > 0 ? round(totalUncertainInstances / totalSubqInstances, 4) : 0;
  const heavyAlterationRate =
    totalSubqInstances > 0 ? round(totalHeavyAltInstances / totalSubqInstances, 4) : 0;

  const dataQuality: DataQualityProfile = {
    sampleCount: n,
    powerTier,
    canGeneralizeCohortWide,
    overallUnreadableOrUncertainRate,
    heavyAlterationRate,
    lowConfidenceRecordCount,
    pendingReviewCount,
    pureBlankSheetCount,
    meanScore,
    medianScore,
    stdDev,
    bimodalityCoefficient,
    subquestionQuality
  };

  // =========================================================================
  // Detector 10 (First): Small-sample & Noise Confounder Alerts
  // =========================================================================
  if (n < 15) {
    signals.push({
      signalId: nextId(),
      signalType: "noise_confounder_alert",
      severity: "high",
      subquestionIds: cohort.subquestions.map((s) => s.id),
      pointIds: [],
      title: `小样本统计效力警戒（N = ${n}，严禁外推为班级普遍规律）`,
      statisticalSummary: `当前有效答卷仅 ${n} 份（${powerTier === "tiny_sample" ? "极小样本" : "小样本"}），均值 ${meanScore}/${totalMax}，标准差 ${stdDev}。任何归因必须限定为「已观测到的个案线索」，不得做全班普遍性推断。`,
      metrics: { sampleCount: n, powerTier, canGeneralizeCohortWide: false },
      affectedRecordIds: records.map((r) => r.recordId),
      affectedAnonymousCodes: records.map((r) => r.anonymousCode),
      contrastRecordIds: [],
      confounderFlags: ["SMALL_SAMPLE_SIZE", "PROHIBIT_COHORT_EXTRAPOLATION"]
    });
  }

  if (overallUnreadableOrUncertainRate >= 0.08 || heavyAlterationRate >= 0.12) {
    const noisyRecs = records.filter((r) =>
      r.lowConfidenceSubqCount > 0
      || Object.values(r.subquestions).some((s) => s.hasHeavyAlteration || s.finalAnswerStatus === "uncertain")
    );
    signals.push({
      signalId: nextId(),
      signalType: "noise_confounder_alert",
      severity: overallUnreadableOrUncertainRate >= 0.15 ? "high" : "medium",
      subquestionIds: subquestionQuality
        .filter((s) => s.evaluatedCount > 0 && (s.uncertainOrUnreadableCount / s.evaluatedCount >= 0.08 || s.heavyAlterationCount / s.evaluatedCount >= 0.12))
        .map((s) => s.subquestionId),
      pointIds: [],
      title: `识别置信度 / 涂改噪声干扰预警（存疑占比 ${(overallUnreadableOrUncertainRate * 100).toFixed(1)}%）`,
      statisticalSummary: `共有 ${noisyRecs.length}/${n} 份答卷存在低置信度、字迹涂抹或重度涂改记录，Stage 3 证伪阶段必须核查疑似错因是否实为 OCR/笔迹噪声混杂。`,
      metrics: {
        uncertainRate: overallUnreadableOrUncertainRate,
        heavyAlterationRate,
        noisyRecordCount: noisyRecs.length
      },
      affectedRecordIds: noisyRecs.map((r) => r.recordId),
      affectedAnonymousCodes: noisyRecs.map((r) => r.anonymousCode),
      contrastRecordIds: [],
      confounderFlags: ["OCR_OR_ALTERATION_NOISE_PRESENT"]
    });
  }

  // =========================================================================
  // Detector 1: Bimodal / Polarized Distribution (Mean Masks Two Subgroups)
  // =========================================================================
  if (n >= 10 && bimodalityCoefficient !== null && bimodalityCoefficient > 0.555 && totalMax > 0) {
    const lowTier = records.filter((r) => r.scoreRate <= 0.35);
    const midTier = records.filter((r) => r.scoreRate > 0.35 && r.scoreRate < 0.75);
    const highTier = records.filter((r) => r.scoreRate >= 0.75);
    if (lowTier.length >= 3 && highTier.length >= 3 && midTier.length < Math.min(lowTier.length, highTier.length) * 1.5) {
      signals.push({
        signalId: nextId(),
        signalType: "bimodal_or_polarized_distribution",
        severity: bimodalityCoefficient >= 0.65 ? "high" : "medium",
        subquestionIds: cohort.subquestions.map((s) => s.id),
        pointIds: [],
        title: `总分呈显著双峰/两极分化（Sarle 系数 ${bimodalityCoefficient}），均分 ${meanScore} 掩盖群体断层`,
        statisticalSummary: `全班 ${n} 份卷中，低分段（≤35%）占 ${lowTier.length} 人、高分段（≥75%）占 ${highTier.length} 人，而中段（35%–75%）仅 ${midTier.length} 人，平均分 ${meanScore}/${totalMax}（标准差 ${stdDev}）位于两峰之间的谷底，提示存在关键「分水岭认知门槛」。`,
        metrics: {
          bimodalityCoefficient,
          meanScore,
          medianScore,
          stdDev,
          lowTierCount: lowTier.length,
          midTierCount: midTier.length,
          highTierCount: highTier.length
        },
        affectedRecordIds: lowTier.filter((r) => !Object.values(r.subquestions).every((s) => s.isPureBlank)).map((r) => r.recordId),
        affectedAnonymousCodes: lowTier.filter((r) => !Object.values(r.subquestions).every((s) => s.isPureBlank)).map((r) => r.anonymousCode),
        contrastRecordIds: highTier.map((r) => r.recordId),
        confounderFlags: pureBlankSheetCount > lowTier.length * 0.5 ? ["LOW_PEAK_PARTIALLY_PURE_BLANK"] : []
      });
    }
  }

  for (const sqQ of subquestionQuality) {
    if (sqQ.evaluatedCount < 10 || sqQ.maxScore <= 1) continue;
    const sqRecs = records.filter((r) => Boolean(r.subquestions[sqQ.subquestionId]));
    const sqScores = sqRecs.map((r) => r.subquestions[sqQ.subquestionId]!.score);
    const sqBC = computeSarleBimodality(sqScores);
    if (sqBC !== null && sqBC > 0.62 && sqQ.fullCount >= 4 && sqQ.attemptedZeroCount >= 4) {
      const attZeroRecs = sqRecs.filter((r) => r.subquestions[sqQ.subquestionId]!.score <= 1e-6 && !r.subquestions[sqQ.subquestionId]!.isPureBlank);
      const fullRecs = sqRecs.filter((r) => r.subquestions[sqQ.subquestionId]!.score >= sqQ.maxScore - 1e-6);
      signals.push({
        signalId: nextId(),
        signalType: "bimodal_or_polarized_distribution",
        severity: "medium",
        subquestionIds: [sqQ.subquestionId],
        pointIds: [],
        title: `第(${sqQ.subquestionId})问得分两极分化：动笔零分 ${sqQ.attemptedZeroCount} 人 vs 满分 ${sqQ.fullCount} 人`,
        statisticalSummary: `第(${sqQ.subquestionId})问均分 ${sqQ.meanScore}/${sqQ.maxScore}（Sarle 双峰系数 ${sqBC}），但实际呈现「要么全对（${sqQ.fullCount}人）、要么动笔得0分（${sqQ.attemptedZeroCount}人），部分分仅 ${sqQ.partialCount} 人」的全有或全无结构，说明存在前置建模开关门槛。`,
        metrics: {
          bimodalityCoefficient: sqBC,
          fullCount: sqQ.fullCount,
          partialCount: sqQ.partialCount,
          attemptedZeroCount: sqQ.attemptedZeroCount,
          pureBlankCount: sqQ.pureBlankCount
        },
        affectedRecordIds: attZeroRecs.map((r) => r.recordId),
        affectedAnonymousCodes: attZeroRecs.map((r) => r.anonymousCode),
        contrastRecordIds: fullRecs.map((r) => r.recordId),
        confounderFlags: []
      });
    }
  }

  // =========================================================================
  // Detector 2: Inverse-Order Failure / High-Scorer Paradox (逆序失分)
  // =========================================================================
  if (n >= 10 && cohort.subquestions.length >= 2) {
    const sortedByTotalDesc = [...records].sort((a, b) => b.totalScore - a.totalScore);
    const topK = Math.max(4, Math.floor(n * 0.3));
    const topCohort = sortedByTotalDesc.slice(0, topK);
    const topMinScore = topCohort[topCohort.length - 1]?.totalScore ?? 0;

    // 2a: Top-30% students failing an easier or early subquestion
    const sortedSubqsByDifficultyDesc = [...subquestionQuality].sort((a, b) => b.scoreRate - a.scoreRate);
    for (const sqQ of sortedSubqsByDifficultyDesc) {
      if (sqQ.scoreRate < 0.35) continue; // focus on subquestions that are NOT universally impossible
      const topFailers = topCohort.filter((r) => {
        const s = r.subquestions[sqQ.subquestionId];
        return s && s.maxScore > 0 && s.score < s.maxScore - 1e-6;
      });
      const topNonBlankFailers = topFailers.filter((r) => !r.subquestions[sqQ.subquestionId]!.isPureBlank);
      if (topNonBlankFailers.length >= 3 && topNonBlankFailers.length / topCohort.length >= 0.15) {
        const topFull = topCohort.filter((r) => {
          const s = r.subquestions[sqQ.subquestionId];
          return s && s.maxScore > 0 && s.score >= s.maxScore - 1e-6;
        });
        signals.push({
          signalId: nextId(),
          signalType: "inverse_failure_paradox",
          severity: topNonBlankFailers.length / topCohort.length >= 0.25 ? "high" : "medium",
          subquestionIds: [sqQ.subquestionId],
          pointIds: [],
          title: `高分段逆序失分悖论：前 30% 高分群体中 ${topNonBlankFailers.length}/${topCohort.length} 人在第(${sqQ.subquestionId})问失分`,
          statisticalSummary: `总分前 30%（≥${topMinScore}/${totalMax} 分，共 ${topCohort.length} 人）在整体得分率 ${(sqQ.scoreRate * 100).toFixed(1)}% 的第(${sqQ.subquestionId})问仍有 ${topNonBlankFailers.length} 人动笔失分（占比 ${((topNonBlankFailers.length / topCohort.length) * 100).toFixed(1)}%）。此类拔尖/中上游失分极易被全班均分淹没，需查明是概念边界混淆还是纯粹细节/代数失误。`,
          metrics: {
            topCohortSize: topCohort.length,
            topMinScore,
            topFailCount: topNonBlankFailers.length,
            topFailRate: round(topNonBlankFailers.length / topCohort.length, 4),
            overallSubqScoreRate: sqQ.scoreRate
          },
          affectedRecordIds: topNonBlankFailers.map((r) => r.recordId),
          affectedAnonymousCodes: topNonBlankFailers.map((r) => r.anonymousCode),
          contrastRecordIds: topFull.map((r) => r.recordId),
          confounderFlags: ["CHECK_ALGEBRA_SLIP_VS_CONCEPTUAL_TRAP"]
        });
      }
    }

    // 2b: Solved harder later subquestion (high score) yet failed earlier foundational subquestion
    for (let i = 0; i < cohort.subquestions.length - 1; i++) {
      for (let j = i + 1; j < cohort.subquestions.length; j++) {
        const earlySq = cohort.subquestions[i]!;
        const lateSq = cohort.subquestions[j]!;
        const inverseRecs = records.filter((r) => {
          const sEarly = r.subquestions[earlySq.id];
          const sLate = r.subquestions[lateSq.id];
          if (!sEarly || !sLate || earlySq.maxScore <= 0 || lateSq.maxScore <= 0) return false;
          const lateHigh = sLate.score / lateSq.maxScore >= 0.75;
          const earlyLow = sEarly.score / earlySq.maxScore < 0.5 && !sEarly.isPureBlank;
          return lateHigh && earlyLow;
        });
        if (inverseRecs.length >= 3) {
          signals.push({
            signalId: nextId(),
            signalType: "inverse_failure_paradox",
            severity: inverseRecs.length >= 6 ? "high" : "medium",
            subquestionIds: [earlySq.id, lateSq.id],
            pointIds: [],
            title: `跨问逆序失分：${inverseRecs.length} 人做对后置第(${lateSq.id})问却在前置第(${earlySq.id})问大幅失分`,
            statisticalSummary: `有 ${inverseRecs.length} 份有效卷在后置第(${lateSq.id})问得分率 ≥75%，但在前置第(${earlySq.id})问得分率 <50%（且非空白），呈现显著「难题做对、基础/前问失守」逆序现象。`,
            metrics: {
              inverseCount: inverseRecs.length,
              earlySubqId: earlySq.id,
              lateSubqId: lateSq.id
            },
            affectedRecordIds: inverseRecs.map((r) => r.recordId),
            affectedAnonymousCodes: inverseRecs.map((r) => r.anonymousCode),
            contrastRecordIds: records
              .filter((r) => {
                const s1 = r.subquestions[earlySq.id];
                const s2 = r.subquestions[lateSq.id];
                return s1 && s2 && s1.score >= earlySq.maxScore - 1e-6 && s2.score >= lateSq.maxScore - 1e-6;
              })
              .map((r) => r.recordId),
            confounderFlags: ["CHECK_INDEPENDENT_CONCEPT_VS_CARELESS_SLIP"]
          });
        }
      }
    }
  }

  // =========================================================================
  // Detector 3 & 4: Conditional Step Cliff & Alternative-Path Bypass (Large Questions)
  // =========================================================================
  for (const sqRubric of cohort.subquestions) {
    if (sqRubric.scorePoints.length < 2) continue;
    const sqId = sqRubric.id;
    const evalRecs = records.filter((r) => Boolean(r.subquestions[sqId]));
    if (evalRecs.length < 6) continue;

    // Precompute mastery matrix per score point
    const masteryByPoint = new Map<string, Set<string>>();
    const wroteWrongByPoint = new Map<string, Set<string>>();
    for (const pt of sqRubric.scorePoints) {
      const mSet = new Set<string>();
      const wSet = new Set<string>();
      for (const r of evalRecs) {
        const sq = r.subquestions[sqId]!;
        const dec = sq.decisions.find((d) => d.pointId === pt.id);
        if (isDecisionMastered(dec, sq.finalAnswerStatus, pt.score)) {
          mSet.add(r.recordId);
        } else if (dec?.status === "not_satisfied" && !sq.isPureBlank) {
          wSet.add(r.recordId);
        }
      }
      masteryByPoint.set(pt.id, mSet);
      wroteWrongByPoint.set(pt.id, wSet);
    }

    // Check adjacent and near-adjacent step transitions A -> B
    for (let i = 0; i < sqRubric.scorePoints.length - 1; i++) {
      const ptA = sqRubric.scorePoints[i]!;
      const ptB = sqRubric.scorePoints[i + 1]!;
      const setA = masteryByPoint.get(ptA.id)!;
      const setB = masteryByPoint.get(ptB.id)!;

      const passedA = evalRecs.filter((r) => setA.has(r.recordId));
      if (passedA.length >= 5) {
        const failedBGivenA = passedA.filter((r) => !setB.has(r.recordId));
        const passedBGivenA = passedA.filter((r) => setB.has(r.recordId));
        const dropRate = failedBGivenA.length / passedA.length;
        const wroteWrongBGivenA = failedBGivenA.filter((r) => wroteWrongByPoint.get(ptB.id)!.has(r.recordId));

        if (failedBGivenA.length >= 4 && dropRate >= 0.30) {
          signals.push({
            signalId: nextId(),
            signalType: "conditional_step_cliff",
            severity: dropRate >= 0.50 || failedBGivenA.length >= 15 ? "high" : "medium",
            subquestionIds: [sqId],
            pointIds: [ptA.id, ptB.id],
            title: `第(${sqId})问条件断崖：写对「${ptA.title}」的 ${passedA.length} 人中，${failedBGivenA.length} 人在「${ptB.title}」骤降失分（${(dropRate * 100).toFixed(1)}%）`,
            statisticalSummary: `在成功完成前置步骤「${ptA.title}」的 ${passedA.length} 名学生中，紧接着有 ${failedBGivenA.length} 人未能拿下「${ptB.title}」（条件失分率 ${(dropRate * 100).toFixed(1)}%，其中明确写错 ${wroteWrongBGivenA.length} 人、漏写/停笔 ${failedBGivenA.length - wroteWrongBGivenA.length} 人）。该信号精准剥离了未入门群体，直指两步之间的认知桥梁断层。`,
            metrics: {
              passedACount: passedA.length,
              failedBGivenACount: failedBGivenA.length,
              wroteWrongBGivenACount: wroteWrongBGivenA.length,
              conditionalDropRate: round(dropRate, 4)
            },
            affectedRecordIds: failedBGivenA.map((r) => r.recordId),
            affectedAnonymousCodes: failedBGivenA.map((r) => r.anonymousCode),
            contrastRecordIds: passedBGivenA.map((r) => r.recordId),
            confounderFlags: ptB.type === "result" ? ["RESULT_POINT_CHECK_ALGEBRA_VS_MODEL"] : []
          });
        }
      }

      // Detector 4: Alternative path / bypass (failed earlier step A, yet passed later step B!)
      const failedANonBlank = evalRecs.filter((r) => !setA.has(r.recordId) && !r.subquestions[sqId]!.isPureBlank);
      const bypassedA = failedANonBlank.filter((r) => setB.has(r.recordId));
      if (bypassedA.length >= 4 && bypassedA.length / Math.max(1, setB.size) >= 0.12) {
        signals.push({
          signalId: nextId(),
          signalType: "alternative_path_bypass",
          severity: "medium",
          subquestionIds: [sqId],
          pointIds: [ptA.id, ptB.id],
          title: `第(${sqId})问步骤绕行/非序解耦：${bypassedA.length} 人未得「${ptA.title}」却拿下了后步「${ptB.title}」`,
          statisticalSummary: `有 ${bypassedA.length} 名学生在未满足前置点「${ptA.title}」的情况下仍正确完成了后续「${ptB.title}」，提示可能存在独立子路径、等价替代解法（一题多解）或前步漏写公式直接跳步。`,
          metrics: {
            bypassCount: bypassedA.length,
            totalPassedB: setB.size,
            bypassShareOfB: round(bypassedA.length / Math.max(1, setB.size), 4)
          },
          affectedRecordIds: bypassedA.map((r) => r.recordId),
          affectedAnonymousCodes: bypassedA.map((r) => r.anonymousCode),
          contrastRecordIds: evalRecs.filter((r) => setA.has(r.recordId) && setB.has(r.recordId)).map((r) => r.recordId),
          confounderFlags: ["CHECK_ALT_METHOD_VS_SKIPPED_FORMULA"]
        });
      }
    }
  }

  // =========================================================================
  // Detector 5: Cross-Subquestion Coupling (Excluding Pure Double-Blanks!)
  // =========================================================================
  if (n >= 10 && cohort.subquestions.length >= 2) {
    for (let i = 0; i < cohort.subquestions.length - 1; i++) {
      for (let j = i + 1; j < cohort.subquestions.length; j++) {
        const sq1 = cohort.subquestions[i]!;
        const sq2 = cohort.subquestions[j]!;
        // Only among students who attempted BOTH subquestions (avoids trivial double-blank correlation!)
        const bothAttempted = records.filter((r) => {
          const s1 = r.subquestions[sq1.id];
          const s2 = r.subquestions[sq2.id];
          return s1 && s2 && !s1.isPureBlank && !s2.isPureBlank;
        });
        if (bothAttempted.length < 8) continue;

        let failBoth = 0;
        let fail1Pass2 = 0;
        let pass1Fail2 = 0;
        let passBoth = 0;
        const failBothRecs: NormalizedStudentRecord[] = [];
        const fail1Pass2Recs: NormalizedStudentRecord[] = [];

        for (const r of bothAttempted) {
          const f1 = r.subquestions[sq1.id]!.score < sq1.maxScore * 0.6;
          const f2 = r.subquestions[sq2.id]!.score < sq2.maxScore * 0.6;
          if (f1 && f2) {
            failBoth += 1;
            failBothRecs.push(r);
          } else if (f1 && !f2) {
            fail1Pass2 += 1;
            fail1Pass2Recs.push(r);
          } else if (!f1 && f2) {
            pass1Fail2 += 1;
          } else {
            passBoth += 1;
          }
        }

        const phi = computePhi(failBoth, fail1Pass2, pass1Fail2, passBoth);
        const pFail2GivenFail1 = failBoth + fail1Pass2 > 0 ? failBoth / (failBoth + fail1Pass2) : 0;
        const pFail2GivenPass1 = pass1Fail2 + passBoth > 0 ? pass1Fail2 / (pass1Fail2 + passBoth) : 0;

        if (phi !== null && Math.abs(phi) >= 0.28 && failBoth >= 4) {
          signals.push({
            signalId: nextId(),
            signalType: "cross_subq_coupling",
            severity: Math.abs(phi) >= 0.45 ? "high" : "medium",
            subquestionIds: [sq1.id, sq2.id],
            pointIds: [],
            title: `跨问失分耦合信号：第(${sq1.id})问与第(${sq2.id})问在双动笔群体中呈 ${phi > 0 ? "正" : "负"}相关（φ=${phi}）`,
            statisticalSummary: `在同时动笔作答两问的 ${bothAttempted.length} 人中（已剔除双空白干扰）：第(${sq1.id})问失分者后续第(${sq2.id})问失分率为 ${(pFail2GivenFail1 * 100).toFixed(1)}%（${failBoth}/${failBoth + fail1Pass2}），而第(${sq1.id})问达标者后问失分率为 ${(pFail2GivenPass1 * 100).toFixed(1)}%（${pass1Fail2}/${pass1Fail2 + passBoth}）。Stage 3 必须甄别这是「显式数值/符号错误传导」还是「共享底层概念缺陷」抑或「整体能力共现」。`,
            metrics: {
              bothAttemptedCount: bothAttempted.length,
              phi,
              failBoth,
              fail1Pass2,
              pass1Fail2,
              passBoth,
              pFail2GivenFail1: round(pFail2GivenFail1, 4),
              pFail2GivenPass1: round(pFail2GivenPass1, 4)
            },
            affectedRecordIds: failBothRecs.map((r) => r.recordId),
            affectedAnonymousCodes: failBothRecs.map((r) => r.anonymousCode),
            contrastRecordIds: fail1Pass2Recs.map((r) => r.recordId),
            confounderFlags: ["DISTINGUISH_CAUSAL_PROPAGATION_FROM_COOCCURRENCE"]
          });
        } else if (
          phi !== null
          && Math.abs(phi) <= 0.12
          && failBoth >= 5
          && fail1Pass2 >= 5
          && pass1Fail2 >= 5
          && passBoth >= 5
        ) {
          const pass1Fail2Recs = bothAttempted.filter((r) => {
            const f1 = r.subquestions[sq1.id]!.score < sq1.maxScore * 0.6;
            const f2 = r.subquestions[sq2.id]!.score < sq2.maxScore * 0.6;
            return !f1 && f2;
          });
          signals.push({
            signalId: nextId(),
            signalType: "cross_subq_coupling",
            severity: "high",
            subquestionIds: [sq1.id, sq2.id],
            pointIds: [],
            title: `跨问统计独立反伪相关信号：第(${sq1.id})问与第(${sq2.id})问失分完全独立（四格 ${failBoth}/${fail1Pass2}/${pass1Fail2}/${passBoth}，相关系数 ${phi}）`,
            statisticalSummary: `在同时动笔作答两问的 ${bothAttempted.length} 人中，2×2 交叉表呈高度统计独立（同错 ${failBoth} 人、仅第(${sq1.id})问错 ${fail1Pass2} 人、仅第(${sq2.id})问错 ${pass1Fail2} 人、同对 ${passBoth} 人；条件失分率 ${(pFail2GivenFail1 * 100).toFixed(1)}% vs ${(pFail2GivenPass1 * 100).toFixed(1)}%，相关系数 ${phi}）。双向反例（${fail1Pass2} 人前错后对 + ${pass1Fail2} 人前对后错）直接证伪“两问存在因果传导或绑定失分”的直觉假说，课堂上必须解耦独立诊断！`,
            metrics: {
              bothAttemptedCount: bothAttempted.length,
              phi,
              isStatisticallyIndependent: true,
              failBoth,
              fail1Pass2,
              pass1Fail2,
              passBoth,
              pFail2GivenFail1: round(pFail2GivenFail1, 4),
              pFail2GivenPass1: round(pFail2GivenPass1, 4)
            },
            affectedRecordIds: failBothRecs.map((r) => r.recordId),
            affectedAnonymousCodes: failBothRecs.map((r) => r.anonymousCode),
            contrastRecordIds: [...fail1Pass2Recs.slice(0, 6), ...pass1Fail2Recs.slice(0, 6)].map((r) => r.recordId),
            confounderFlags: ["STATISTICALLY_INDEPENDENT_REJECT_CAUSAL_LINK"]
          });
        }
      }
    }
  }

  // =========================================================================
  // Detector 6: Effort-Score Divergence (High-Effort Zero / Low Score!)
  // =========================================================================
  for (const sqRubric of cohort.subquestions) {
    const sqId = sqRubric.id;
    const attempted = records.filter((r) => {
      const s = r.subquestions[sqId];
      return s && !s.isPureBlank && s.transcriptCharCount > 0;
    });
    if (attempted.length < 6) continue;

    const lengths = attempted.map((r) => r.subquestions[sqId]!.transcriptCharCount).sort((a, b) => a - b);
    const medianLen = lengths[Math.floor(lengths.length / 2)]!;
    const minHighEffortLen = Math.max(35, medianLen);

    const highEffortZeroOrLow = attempted.filter((r) => {
      const s = r.subquestions[sqId]!;
      return s.transcriptCharCount >= minHighEffortLen && s.maxScore > 0 && s.score / s.maxScore <= 0.25;
    });
    const highEffortHighScore = attempted.filter((r) => {
      const s = r.subquestions[sqId]!;
      return s.maxScore > 0 && s.score / s.maxScore >= 0.85;
    });

    if (highEffortZeroOrLow.length >= 3) {
      signals.push({
        signalId: nextId(),
        signalType: "effort_score_divergence",
        severity: highEffortZeroOrLow.length >= 8 ? "high" : "medium",
        subquestionIds: [sqId],
        pointIds: [],
        title: `第(${sqId})问「写满却低分」背离：${highEffortZeroOrLow.length} 人作答长度 ≥${minHighEffortLen} 字符但得分率 ≤25%`,
        statisticalSummary: `在第(${sqId})问中，有 ${highEffortZeroOrLow.length} 名学生写出了高于中位长度（≥${minHighEffortLen} 字符）的完整推导或大段作答，却仅获 ≤25% 分数。与空白放弃不同，这批答卷高度富集「自信但系统性错误的替代心智模型」。`,
        metrics: {
          highEffortLowCount: highEffortZeroOrLow.length,
          medianTranscriptChars: medianLen,
          thresholdChars: minHighEffortLen
        },
        affectedRecordIds: highEffortZeroOrLow.map((r) => r.recordId),
        affectedAnonymousCodes: highEffortZeroOrLow.map((r) => r.anonymousCode),
        contrastRecordIds: highEffortHighScore.map((r) => r.recordId),
        confounderFlags: []
      });
    }
  }

  // =========================================================================
  // Detector 7: Alteration / Hesitation Trap
  // =========================================================================
  for (const sqRubric of cohort.subquestions) {
    const sqId = sqRubric.id;
    const wrongRecs = records.filter((r) => {
      const s = r.subquestions[sqId];
      return s && s.finalAnswerStatus === "incorrect";
    });
    const alteredWrong = wrongRecs.filter((r) => r.subquestions[sqId]!.hasStruckOutInk || r.subquestions[sqId]!.hasHeavyAlteration);
    if (alteredWrong.length >= 3 && wrongRecs.length > 0 && alteredWrong.length / wrongRecs.length >= 0.12) {
      signals.push({
        signalId: nextId(),
        signalType: "alteration_hesitation_trap",
        severity: alteredWrong.length >= 8 ? "medium" : "low",
        subquestionIds: [sqId],
        pointIds: [],
        title: `第(${sqId})问涂改摇摆陷阱：${alteredWrong.length}/${wrongRecs.length} 份错答伴随划改/重写痕迹`,
        statisticalSummary: `第(${sqId})问错答卷中有 ${alteredWrong.length} 份（${((alteredWrong.length / wrongRecs.length) * 100).toFixed(1)}%）出现明显划除重写痕迹，提示存在「两个似是而非的物理判断/选项来回摇摆」或「重度涂改干扰识别」。`,
        metrics: {
          alteredWrongCount: alteredWrong.length,
          totalWrongCount: wrongRecs.length,
          alteredRateAmongWrong: round(alteredWrong.length / wrongRecs.length, 4)
        },
        affectedRecordIds: alteredWrong.map((r) => r.recordId),
        affectedAnonymousCodes: alteredWrong.map((r) => r.anonymousCode),
        contrastRecordIds: wrongRecs.filter((r) => !r.subquestions[sqId]!.hasStruckOutInk).slice(0, 6).map((r) => r.recordId),
        confounderFlags: ["CHECK_CONCEPT_HESITATION_VS_OCR_ALTERATION"]
      });
    }
  }

  // =========================================================================
  // Detector 8: Same-Score Divergent Profiles (同分异构 + Deterministic 2-Way Split)
  // =========================================================================
  if (n >= 8 && cohort.subquestions.length >= 2) {
    // Include any score band with >= 4 students (even if slice is concentrated on one mid-score band!)
    const midRecords = records.filter((r) => r.scoreRate > 0.05 && r.scoreRate < 0.95);
    if (midRecords.length >= 4) {
      const bucketWidth = totalMax >= 15 ? 2 : (stdDev <= 0.8 && n >= 10 ? 2 : 1);
      const buckets = new Map<number, NormalizedStudentRecord[]>();
      for (const r of midRecords) {
        const bKey = Math.floor(r.totalScore / bucketWidth) * bucketWidth;
        const arr = buckets.get(bKey) ?? [];
        arr.push(r);
        buckets.set(bKey, arr);
      }
      // Also check the entire narrow cohort band when scores are tightly concentrated (range <= 2)
      if (midRecords.length >= 6) {
        const minMid = Math.min(...midRecords.map((r) => r.totalScore));
        const maxMid = Math.max(...midRecords.map((r) => r.totalScore));
        if (maxMid - minMid <= 2 && !buckets.has(-1)) {
          buckets.set(-1, midRecords);
        }
      }

      const featureKeys: Array<{ sqId: string; pointId?: string; label: string }> = [];
      for (const sq of cohort.subquestions) {
        if (sq.scorePoints.length > 1) {
          for (const pt of sq.scorePoints) featureKeys.push({ sqId: sq.id, pointId: pt.id, label: `(${sq.id})${pt.title}` });
        } else {
          featureKeys.push({ sqId: sq.id, label: `第(${sq.id})问` });
        }
      }

      const toVec = (r: NormalizedStudentRecord): number[] =>
        featureKeys.map((fk) => {
          const sq = r.subquestions[fk.sqId];
          if (!sq) return 0;
          if (!fk.pointId) return sq.maxScore > 0 ? sq.score / sq.maxScore : 0;
          const pt = cohort.subquestions.find((s) => s.id === fk.sqId)?.scorePoints.find((p) => p.id === fk.pointId);
          const dec = sq.decisions.find((d) => d.pointId === fk.pointId);
          return isDecisionMastered(dec, sq.finalAnswerStatus, pt?.score ?? 1) ? 1 : 0;
        });

      let bestBucket: {
        scoreLabel: string;
        recs: NormalizedStudentRecord[];
        meanL1: number;
        maxPairDist: number;
        pairA: NormalizedStudentRecord;
        pairB: NormalizedStudentRecord;
        groupARecordIds: string[];
        groupBRecordIds: string[];
        groupAProfile: string;
        groupBProfile: string;
      } | null = null;

      for (const [bStart, recs] of buckets.entries()) {
        if (recs.length < 4 || featureKeys.length < 2) continue;
        const vecs = recs.map(toVec);
        let sumDist = 0;
        let pairCount = 0;
        let maxD = -1;
        let bestI = 0;
        let bestJ = 1;
        const l1Dist = (a: number[], b: number[]) => {
          let d = 0;
          for (let k = 0; k < a.length; k++) d += Math.abs(a[k]! - b[k]!);
          return d / a.length;
        };
        for (let i = 0; i < vecs.length; i++) {
          for (let j = i + 1; j < vecs.length; j++) {
            const normD = l1Dist(vecs[i]!, vecs[j]!);
            sumDist += normD;
            pairCount += 1;
            if (normD > maxD) {
              maxD = normD;
              bestI = i;
              bestJ = j;
            }
          }
        }
        const meanL1 = pairCount > 0 ? sumDist / pairCount : 0;
        if (meanL1 >= 0.22 && (!bestBucket || meanL1 > bestBucket.meanL1)) {
          // Deterministic 2-medoid bipartition anchored at the maximally divergent pair (bestI, bestJ)
          const seedA = vecs[bestI]!;
          const seedB = vecs[bestJ]!;
          const grpAIdx: number[] = [];
          const grpBIdx: number[] = [];
          for (let i = 0; i < vecs.length; i++) {
            const dA = l1Dist(vecs[i]!, seedA);
            const dB = l1Dist(vecs[i]!, seedB);
            if (dA <= dB) grpAIdx.push(i);
            else grpBIdx.push(i);
          }
          const describeGroup = (indices: number[]) => {
            if (indices.length === 0) return "";
            const highs: string[] = [];
            const lows: string[] = [];
            for (let k = 0; k < featureKeys.length; k++) {
              const avg = indices.reduce((s, idx) => s + vecs[idx]![k]!, 0) / indices.length;
              if (avg >= 0.65) highs.push(featureKeys[k]!.label);
              else if (avg <= 0.35) lows.push(featureKeys[k]!.label);
            }
            return `擅长[${highs.slice(0, 3).join("、") || "无明显优势项"}]，薄弱[${lows.slice(0, 3).join("、") || "分散失分"}]`;
          };
          const minB = Math.min(...recs.map((r) => r.totalScore));
          const maxB = Math.max(...recs.map((r) => r.totalScore));
          const scoreLabel = minB === maxB ? `${minB}分` : `${minB}–${maxB}分`;
          bestBucket = {
            scoreLabel,
            recs,
            meanL1,
            maxPairDist: maxD,
            pairA: recs[bestI]!,
            pairB: recs[bestJ]!,
            groupARecordIds: grpAIdx.map((i) => recs[i]!.recordId),
            groupBRecordIds: grpBIdx.map((i) => recs[i]!.recordId),
            groupAProfile: describeGroup(grpAIdx),
            groupBProfile: describeGroup(grpBIdx)
          };
        }
      }

      if (bestBucket) {
        signals.push({
          signalId: nextId(),
          signalType: "same_score_divergent_profiles",
          severity: bestBucket.meanL1 >= 0.30 ? "high" : "medium",
          subquestionIds: cohort.subquestions.map((s) => s.id),
          pointIds: [],
          title: `中分段「同分不同因」结构分裂：${bestBucket.scoreLabel}档（${bestBucket.recs.length}人）分化为两个镜像子群（组内差异 ${(bestBucket.meanL1 * 100).toFixed(1)}%）`,
          statisticalSummary: `在总分相近的 ${bestBucket.scoreLabel} 群体（共 ${bestBucket.recs.length} 人）内部，各小题/步骤得分向量平均差异高达 ${(bestBucket.meanL1 * 100).toFixed(1)}%（最大差异 ${(bestBucket.maxPairDist * 100).toFixed(1)}%）。双核聚类将其清晰拆为两个对立子群：子群 A（${bestBucket.groupARecordIds.length} 人：${bestBucket.groupAProfile}）与子群 B（${bestBucket.groupBRecordIds.length} 人：${bestBucket.groupBProfile}）。`,
          metrics: {
            scoreBand: bestBucket.scoreLabel,
            bandSize: bestBucket.recs.length,
            meanPairwiseL1Divergence: round(bestBucket.meanL1, 4),
            maxPairwiseL1Divergence: round(bestBucket.maxPairDist, 4),
            groupACount: bestBucket.groupARecordIds.length,
            groupBCount: bestBucket.groupBRecordIds.length,
            groupAProfile: bestBucket.groupAProfile,
            groupBProfile: bestBucket.groupBProfile,
            groupARecordIdsJson: JSON.stringify(bestBucket.groupARecordIds),
            groupBRecordIdsJson: JSON.stringify(bestBucket.groupBRecordIds)
          },
          affectedRecordIds: bestBucket.recs.map((r) => r.recordId),
          affectedAnonymousCodes: bestBucket.recs.map((r) => r.anonymousCode),
          contrastRecordIds: [bestBucket.pairA.recordId, bestBucket.pairB.recordId],
          confounderFlags: []
        });
      }
    }
  }

  // =========================================================================
  // Detector 9: Dominant Wrong Answer Clusters (Multi-Mechanism Check!)
  // =========================================================================
  for (const sqQ of subquestionQuality) {
    const incorrectTotal = records.filter((r) => r.subquestions[sqQ.subquestionId]?.finalAnswerStatus === "incorrect").length;
    for (const cluster of sqQ.topWrongAnswers.slice(0, 2)) {
      const shareOfWrong = incorrectTotal > 0 ? cluster.count / incorrectTotal : 0;
      const minClusterCount = n >= 20 ? 4 : n >= 10 ? 3 : 2;
      if (cluster.count >= minClusterCount && (shareOfWrong >= 0.15 || cluster.count >= 8)) {
        const clusterRecs = records.filter((r) => cluster.recordIds.includes(r.recordId));
        signals.push({
          signalId: nextId(),
          signalType: "dominant_wrong_cluster",
          severity: cluster.count >= 10 || shareOfWrong >= 0.30 ? "high" : "medium",
          subquestionIds: [sqQ.subquestionId],
          pointIds: [],
          title: `第(${sqQ.subquestionId})问高频聚焦错答「${cluster.expression}」（${cluster.count}人，占错答 ${(shareOfWrong * 100).toFixed(1)}%）`,
          statisticalSummary: `第(${sqQ.subquestionId})问有 ${cluster.count}/${sqQ.evaluatedCount} 人得出相同错答「${cluster.expression}」（占全部错答 ${(shareOfWrong * 100).toFixed(1)}%）。需假设并检验：这是由单一固定误区推导所致，还是多条不同错路碰巧汇合？`,
          metrics: {
            wrongExpression: cluster.expression,
            clusterCount: cluster.count,
            evaluatedCount: sqQ.evaluatedCount,
            shareOfWrong: round(shareOfWrong, 4)
          },
          affectedRecordIds: clusterRecs.map((r) => r.recordId),
          affectedAnonymousCodes: clusterRecs.map((r) => r.anonymousCode),
          contrastRecordIds: records
            .filter((r) => r.subquestions[sqQ.subquestionId]?.finalAnswerStatus === "correct")
            .slice(0, 5)
            .map((r) => r.recordId),
          confounderFlags: []
        });
      }
    }
  }

  // Sort signals by sample-size-invariant structural impact score so split halves
  // of the same cohort deterministically surface the exact same top anchor slots!
  const sevRank: Record<string, number> = { high: 3, medium: 2, low: 1 };
  const typePriority: Record<string, number> = {
    noise_confounder_alert: 100,
    same_score_divergent_profiles: 95,
    cross_subq_coupling: 90,
    conditional_step_cliff: 85,
    dominant_wrong_cluster: 82,
    effort_score_divergence: 78,
    bimodal_or_polarized_distribution: 70,
    alternative_path_bypass: 65,
    alteration_hesitation_trap: 60,
    inverse_failure_paradox: 55
  };
  const rateImpact = (s: AnomalySignal): number => {
    const m = s.metrics;
    if (typeof m.conditionalDropRate === "number") return m.conditionalDropRate;
    if (typeof m.meanPairwiseL1Divergence === "number") return m.meanPairwiseL1Divergence;
    if (typeof m.phi === "number") return Math.abs(m.phi);
    if (typeof m.shareOfWrong === "number") return m.shareOfWrong;
    if (typeof m.uncertainRate === "number") return m.uncertainRate;
    return n > 0 ? s.affectedRecordIds.length / n : 0;
  };
  signals.sort((a, b) => {
    const sDiff = (sevRank[b.severity] ?? 0) - (sevRank[a.severity] ?? 0);
    if (sDiff !== 0) return sDiff;
    const indepA = a.metrics.isStatisticallyIndependent ? 1 : 0;
    const indepB = b.metrics.isStatisticallyIndependent ? 1 : 0;
    if (indepB !== indepA) return indepB - indepA;
    const tDiff = (typePriority[b.signalType] ?? 0) - (typePriority[a.signalType] ?? 0);
    if (tDiff !== 0) return tDiff;
    const rDiff = rateImpact(b) - rateImpact(a);
    if (Math.abs(rDiff) > 0.03) return rDiff > 0 ? 1 : -1;
    // Deterministic canonical tie-breaker by subquestion & point IDs
    const keyA = `${a.subquestionIds.join(",")}|${a.pointIds.join(",")}`;
    const keyB = `${b.subquestionIds.join(",")}|${b.pointIds.join(",")}`;
    return keyA.localeCompare(keyB);
  });

  return {
    templateId: cohort.templateId,
    templateTitle: cohort.title,
    questionType: cohort.questionType,
    totalScore: cohort.totalScore,
    dataQuality,
    signals
  };
}
