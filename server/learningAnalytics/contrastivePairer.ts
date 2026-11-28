import type {
  CrossSubquestionDependencyEdge,
  DeepDiagnosisContrastKind,
  DeepDiagnosisContrastPair,
  SameScoreDivergentGroup
} from "../../shared/types.js";
import type { AnalyticsTemplateSnapshot } from "../historyStore.js";
import {
  formatReadableSubqLabel,
  type RichRecordProfile,
  type StepSchemaItem
} from "./deterministicProber.js";

function roundTo(val: number, digits = 3): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function stepVectorDistance(a: readonly number[], b: readonly number[]): { l1: number; diffCount: number } {
  const len = Math.min(a.length, b.length);
  let l1 = 0;
  let diffCount = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i]! < 0 ? 0 : a[i]!;
    const vb = b[i]! < 0 ? 0 : b[i]!;
    const diff = Math.abs(va - vb);
    l1 += diff;
    if (diff >= 0.45) diffCount += 1;
  }
  return { l1: roundTo(l1), diffCount };
}

function quoteRichnessScore(quote: string): number {
  if (!quote || quote === "未动笔空白" || quote === "卷面未写出完整结果") return 0;
  let score = Math.min(3, quote.length / 18);
  if (/[=<>\\]/.test(quote)) score += 2.2;
  if (/[+\-*/^_]/.test(quote)) score += 1.0;
  return score;
}

function pickBestFocusSubqForPair(
  a: RichRecordProfile,
  b: RichRecordProfile,
  subqIds: readonly string[],
  preferredSubqId?: string
): { subqId: string; pointId?: string } {
  if (preferredSubqId && a.subquestions[preferredSubqId]?.evaluated && b.subquestions[preferredSubqId]?.evaluated) {
    const sqA = a.subquestions[preferredSubqId]!;
    const sqB = b.subquestions[preferredSubqId]!;
    const pointId = sqA.failedPoints[0]?.pointId ?? sqB.failedPoints[0]?.pointId;
    return { subqId: preferredSubqId, pointId };
  }

  let bestId = subqIds[0] ?? Object.keys(a.subquestions)[0] ?? "1";
  let bestScore = -1;
  for (const sqId of subqIds) {
    const sa = a.subquestions[sqId];
    const sb = b.subquestions[sqId];
    if (!sa?.evaluated || !sb?.evaluated) continue;
    const scoreDiff = Math.abs(sa.ratio - sb.ratio);
    const quoteScore = quoteRichnessScore(sa.bestVerbatimQuote) + quoteRichnessScore(sb.bestVerbatimQuote);
    const rank = scoreDiff * 4 + quoteScore * 0.45 + (!sa.isPureBlank && !sb.isPureBlank ? 1.5 : 0);
    if (rank > bestScore) {
      bestScore = rank;
      bestId = sqId;
    }
  }
  const sqA = a.subquestions[bestId];
  const sqB = b.subquestions[bestId];
  return {
    subqId: bestId,
    pointId: sqA?.failedPoints[0]?.pointId ?? sqB?.failedPoints[0]?.pointId
  };
}

function buildContrastPairRecord(params: {
  pairId: string;
  contrastKind: DeepDiagnosisContrastKind;
  title: string;
  subquestionId: string;
  pointId?: string;
  sideA: RichRecordProfile;
  roleA: string;
  sideB: RichRecordProfile;
  roleB: string;
  divergenceSummary: string;
  teachingPrompt: string;
  counterexampleHint?: string;
}): DeepDiagnosisContrastPair | null {
  const { sideA, sideB, subquestionId } = params;
  // HARD INVARIANT: ZERO self-pairing!
  if (!sideA || !sideB || sideA.recordId === sideB.recordId) return null;

  const sqA = sideA.subquestions[subquestionId] ?? Object.values(sideA.subquestions)[0];
  const sqB = sideB.subquestions[subquestionId] ?? Object.values(sideB.subquestions)[0];
  if (!sqA || !sqB) return null;

  return {
    pairId: params.pairId,
    contrastKind: params.contrastKind,
    title: params.title,
    subquestionId,
    ...(params.pointId ? { pointId: params.pointId } : {}),
    recordIdA: sideA.recordId,
    anonymousCodeA: sideA.anonymousCode,
    roleA: params.roleA,
    quoteA: sqA.bestVerbatimQuote,
    scoreA: sideA.totalScore,
    subquestionScoreA: sqA.score,
    subquestionMaxScore: sqA.maxScore,
    totalMaxScore: sideA.totalMaxScore,
    ...(sqA.cropImageUrl ? { cropImageUrlA: sqA.cropImageUrl } : {}),
    fullImageUrlA: sideA.answerImageUrl,
    ...(sqA.focusBoxNormalized ? { focusBoxNormalizedA: sqA.focusBoxNormalized } : {}),
    recordIdB: sideB.recordId,
    anonymousCodeB: sideB.anonymousCode,
    roleB: params.roleB,
    quoteB: sqB.bestVerbatimQuote,
    scoreB: sideB.totalScore,
    subquestionScoreB: sqB.score,
    ...(sqB.cropImageUrl ? { cropImageUrlB: sqB.cropImageUrl } : {}),
    fullImageUrlB: sideB.answerImageUrl,
    ...(sqB.focusBoxNormalized ? { focusBoxNormalizedB: sqB.focusBoxNormalized } : {}),
    divergenceSummary: params.divergenceSummary,
    teachingPrompt: params.teachingPrompt,
    ...(params.counterexampleHint ? { counterexampleHint: params.counterexampleHint } : {})
  };
}

/**
 * Four-Type Zero-Self-Pairing Contrastive Pairer (Arch-C core upgraded with zero self-pairing):
 * 1. same_score_divergence (同分异因对)
 * 2. near_miss_vs_full (临门一脚对)
 * 3. tier_watershed (梯队分水岭对)
 * 4. cross_question_transfer (跨问传导 vs 免疫对 — strictly two distinct students!)
 */
export function selectContrastivePairs(params: {
  template: AnalyticsTemplateSnapshot;
  profiles: readonly RichRecordProfile[];
  stepSchema: readonly StepSchemaItem[];
  sameScoreClusters: readonly SameScoreDivergentGroup[];
  dependencies: readonly CrossSubquestionDependencyEdge[];
  maxTotalPairs?: number;
}): DeepDiagnosisContrastPair[] {
  const { template, profiles, sameScoreClusters, dependencies, maxTotalPairs = 5 } = params;
  const maxScore = template.rubric.totalScore;
  const questionType = template.rubric.questionType ?? "large";
  const subqs = template.rubric.subquestions;
  const subqIds = subqs.map((s) => s.id);
  const profileById = new Map(profiles.map((p) => [p.recordId, p]));

  // Build wrong-answer frequency table per subquestion so small/fill-in questions prioritize
  // HIGH-FREQUENCY representative wrong answers (e.g. `2\sqrt{5}`, `0.4`, `B`, `D`) over 1-person outliers!
  const wrongAnswerFreqBySubq = new Map<string, Map<string, number>>();
  for (const sq of subqs) {
    const freq = new Map<string, number>();
    for (const p of profiles) {
      const s = p.subquestions[sq.id];
      if (!s?.evaluated || s.isPureBlank || s.ratio >= 0.95) continue;
      const key = s.bestVerbatimQuote.replace(/\s+/g, "").toLowerCase();
      if (key && key !== "未动笔空白" && key !== "卷面未写出完整结果") {
        freq.set(key, (freq.get(key) ?? 0) + 1);
      }
    }
    wrongAnswerFreqBySubq.set(sq.id, freq);
  }

  const wrongRepresentativenessScore = (profile: RichRecordProfile, sqId: string): number => {
    const s = profile.subquestions[sqId];
    if (!s?.evaluated) return 0;
    if (questionType === "small") {
      const key = s.bestVerbatimQuote.replace(/\s+/g, "").toLowerCase();
      const freq = wrongAnswerFreqBySubq.get(sqId)?.get(key) ?? 0;
      // Strongly prefer high-frequency classroom wrong answers over exotic 1-person outliers!
      return Math.log1p(freq) * 3.5 + (s.bestVerbatimQuote.length <= 24 ? 1.0 : 0);
    }
    return quoteRichnessScore(s.bestVerbatimQuote);
  };

  const cleanNonBlank = profiles.filter((p) => !p.isNoisy && !p.isPureBlankSheet);
  const workingPool = cleanNonBlank.length >= 2 ? cleanNonBlank : profiles.filter((p) => !p.isPureBlankSheet);
  if (workingPool.length < 2) return [];

  const pairs: DeepDiagnosisContrastPair[] = [];
  const usedPairKeys = new Set<string>();
  const makePairKey = (idA: string, idB: string, sqId: string) => `${[idA, idB].sort().join("|")}::${sqId}`;

  const tryPush = (pair: DeepDiagnosisContrastPair | null): boolean => {
    if (!pair || pair.recordIdA === pair.recordIdB) return false;
    const key = makePairKey(pair.recordIdA, pair.recordIdB, pair.subquestionId);
    if (usedPairKeys.has(key)) return false;
    usedPairKeys.add(key);
    pairs.push(pair);
    return true;
  };

  // --------------------------------------------------------------------------
  // Type 1: Same-Score Divergent Pair (同分异因对)
  // --------------------------------------------------------------------------
  for (const group of sameScoreClusters.slice(0, 2)) {
    const sgA = group.subgroups[0];
    const sgB = group.subgroups[1];
    if (!sgA || !sgB) continue;
    const poolA = sgA.recordIds.map((id) => profileById.get(id)).filter((p): p is RichRecordProfile => Boolean(p));
    const poolB = sgB.recordIds.map((id) => profileById.get(id)).filter((p): p is RichRecordProfile => Boolean(p));

    let bestA: RichRecordProfile | null = null;
    let bestB: RichRecordProfile | null = null;
    let bestRank = -1;
    let bestFocus: { subqId: string; pointId?: string } = { subqId: subqIds[0] ?? "1" };

    for (const a of poolA.slice(0, 12)) {
      for (const b of poolB.slice(0, 12)) {
        if (a.recordId === b.recordId) continue;
        const focus = pickBestFocusSubqForPair(a, b, subqIds);
        const sqA = a.subquestions[focus.subqId];
        const sqB = b.subquestions[focus.subqId];
        if (!sqA || !sqB) continue;
        const dist = stepVectorDistance(a.stepVector, b.stepVector);
        const exactSameBonus = Math.abs(a.totalScore - b.totalScore) < 1e-6 ? 3 : 0;
        const rank =
          exactSameBonus
          + dist.l1 * 1.2
          + quoteRichnessScore(sqA.bestVerbatimQuote)
          + quoteRichnessScore(sqB.bestVerbatimQuote);
        if (rank > bestRank) {
          bestRank = rank;
          bestA = a;
          bestB = b;
          bestFocus = focus;
        }
      }
    }

    if (bestA && bestB) {
      const sqLabel = formatReadableSubqLabel(
        subqs.find((s) => s.id === bestFocus.subqId)?.title,
        bestFocus.subqId
      );
      tryPush(
        buildContrastPairRecord({
          pairId: `CP-SAME-${pairs.length + 1}`,
          contrastKind: "same_score_divergence",
          title: `同分异因对照 · ${group.scoreBandLabel}（${sqLabel}）`,
          subquestionId: bestFocus.subqId,
          pointId: bestFocus.pointId,
          sideA: bestA,
          roleA: `同分路径甲（${sgA.label}）`,
          sideB: bestB,
          roleB: `同分路径乙（${sgB.label}）`,
          divergenceSummary: `两份答卷总分相近（${bestA.totalScore}分 vs ${bestB.totalScore}分），但在${sqLabel}及整题得分路径完全分叉：甲路径「${sgA.label}」，乙路径「${sgB.label}」。`,
          teachingPrompt: `把这两份同分卷并排投屏：同样拿到 ${group.scoreBandLabel}，为什么两位同学失分位置截然不同？各自只需补哪一步就能立涨得分？`,
          counterexampleHint: "提醒教师切勿按总分一刀切分组，这两批同分学生需要截然不同的课堂追问与变式训练。"
        })
      );
    }
  }

  // --------------------------------------------------------------------------
  // Type 2: Near-Miss vs Full Score Ceiling Pair (临门一脚对)
  // --------------------------------------------------------------------------
  const fullPool = workingPool
    .filter((p) => p.totalScore >= maxScore - 1e-6)
    .sort((a, b) => {
      const richA = Object.values(a.subquestions).reduce((s, q) => s + quoteRichnessScore(q.bestVerbatimQuote), 0);
      const richB = Object.values(b.subquestions).reduce((s, q) => s + quoteRichnessScore(q.bestVerbatimQuote), 0);
      return richB - richA;
    });
  const nearMissPool = workingPool
    .filter((p) => p.totalScore < maxScore - 1e-6 && p.scoreRate >= 0.7)
    .sort((a, b) => b.totalScore - a.totalScore);

  if (fullPool.length > 0 && nearMissPool.length > 0) {
    let bestFull: RichRecordProfile | null = null;
    let bestNear: RichRecordProfile | null = null;
    let bestFocus: { subqId: string; pointId?: string } = { subqId: subqIds[0] ?? "1" };
    let bestScore = -1;

    for (const near of nearMissPool.slice(0, 12)) {
      const lostSubq = subqs
        .map((sq) => ({ sq, res: near.subquestions[sq.id] }))
        .filter((x) => x.res?.evaluated && !x.res.isPureBlank && x.res.score < x.res.maxScore - 1e-6)
        .sort((a, b) => (b.res!.maxScore - b.res!.score) - (a.res!.maxScore - a.res!.score))[0];
      if (!lostSubq?.res) continue;

      for (const full of fullPool.slice(0, 6)) {
        if (full.recordId === near.recordId) continue;
        const fullSq = full.subquestions[lostSubq.sq.id];
        if (!fullSq?.evaluated) continue;
        const rank =
          quoteRichnessScore(lostSubq.res.bestVerbatimQuote) * 1.4
          + quoteRichnessScore(fullSq.bestVerbatimQuote)
          + (near.scoreRate >= 0.8 ? 2 : 0);
        if (rank > bestScore) {
          bestScore = rank;
          bestNear = near;
          bestFull = full;
          bestFocus = { subqId: lostSubq.sq.id, pointId: lostSubq.res.failedPoints[0]?.pointId };
        }
      }
    }

    if (bestNear && bestFull) {
      const sqLabel = formatReadableSubqLabel(
        subqs.find((s) => s.id === bestFocus.subqId)?.title,
        bestFocus.subqId
      );
      tryPush(
        buildContrastPairRecord({
          pairId: `CP-NEAR-${pairs.length + 1}`,
          contrastKind: "near_miss_vs_full",
          title: `临门一脚 vs 满分规范 · ${sqLabel}`,
          subquestionId: bestFocus.subqId,
          pointId: bestFocus.pointId,
          sideA: bestNear,
          roleA: `高分失手卷（总分 ${bestNear.totalScore}/${maxScore}）`,
          sideB: bestFull,
          roleB: `满分规范卷（总分 ${bestFull.totalScore}/${maxScore}）`,
          divergenceSummary: `高分样本在主体思路已接近满分，唯独在${sqLabel}出现关键一步偏离，与满分卷形成极简单步对照。`,
          teachingPrompt: `请中上游同学对比这两份卷在${sqLabel}的最后两行：高分卷前序步骤几乎全对，究竟在哪一个符号、边界或化简环节丢掉了这关键分？`,
          counterexampleHint: "该对比聚焦拔尖与中上游清雷，不需重讲基础公式。"
        })
      );
    }
  }

  // --------------------------------------------------------------------------
  // Type 3: Tier Watershed Pair (梯队分水岭对 — pass/good vs attempted-fail on primary bottleneck)
  // --------------------------------------------------------------------------
  const subqByDifficultyAsc = [...subqs]
    .map((sq) => {
      const evals = workingPool.filter((p) => p.subquestions[sq.id]?.evaluated);
      const meanRatio = evals.length > 0
        ? evals.reduce((s, p) => s + (p.subquestions[sq.id]?.ratio ?? 0), 0) / evals.length
        : 1;
      return { sq, meanRatio, evalCount: evals.length };
    })
    .filter((x) => x.evalCount >= 3 && x.meanRatio < 0.85)
    .sort((a, b) => a.meanRatio - b.meanRatio);

  for (const target of subqByDifficultyAsc.slice(0, 2)) {
    if (pairs.length >= maxTotalPairs) break;
    const failedOnSq = workingPool
      .filter((p) => {
        const s = p.subquestions[target.sq.id];
        return s?.evaluated && !s.isPureBlank && s.ratio <= 0.4;
      })
      .sort((a, b) => wrongRepresentativenessScore(b, target.sq.id) - wrongRepresentativenessScore(a, target.sq.id));

    const passedOnSq = workingPool
      .filter((p) => {
        const s = p.subquestions[target.sq.id];
        return s?.evaluated && s.ratio >= 0.95;
      })
      .sort((a, b) => quoteRichnessScore(b.subquestions[target.sq.id]!.bestVerbatimQuote) - quoteRichnessScore(a.subquestions[target.sq.id]!.bestVerbatimQuote));

    const failPick = failedOnSq[0];
    const passPick = passedOnSq.find((p) => p.recordId !== failPick?.recordId);
    if (failPick && passPick) {
      const sqLabel = formatReadableSubqLabel(target.sq.title, target.sq.id);
      const isSmall = questionType === "small";
      const failExpr = failPick.subquestions[target.sq.id]!.bestVerbatimQuote;
      const failFreq = wrongAnswerFreqBySubq.get(target.sq.id)?.get(failExpr.replace(/\s+/g, "").toLowerCase()) ?? 1;
      tryPush(
        buildContrastPairRecord({
          pairId: `CP-TIER-${pairs.length + 1}`,
          contrastKind: "tier_watershed",
          title: `核心卡点分水岭对照 · ${sqLabel}`,
          subquestionId: target.sq.id,
          pointId: failPick.subquestions[target.sq.id]?.failedPoints[0]?.pointId,
          sideA: failPick,
          roleA: isSmall && failFreq >= 3
            ? `高频典型错答卷（${failFreq}人同错，本空 ${failPick.subquestions[target.sq.id]!.score}/${target.sq.maxScore}）`
            : `典型受阻卷（本问 ${failPick.subquestions[target.sq.id]!.score}/${target.sq.maxScore}）`,
          sideB: passPick,
          roleB: `规范过关卷（本问 ${passPick.subquestions[target.sq.id]!.score}/${target.sq.maxScore}）`,
          divergenceSummary: isSmall
            ? `针对全班得分率仅 ${(target.meanRatio * 100).toFixed(1)}% 的主卡点${sqLabel}，对比高频典型错答（${failExpr}）与正确作答的关键判据差异。`
            : `针对全班得分率仅 ${(target.meanRatio * 100).toFixed(1)}% 的主卡点${sqLabel}，对比已动笔但列式偏离的答卷与完整过关答卷的关键转折点。`,
          teachingPrompt: isSmall
            ? `投屏对比这两份卷在${sqLabel}的作答结果：为什么会出现高频错答「${failExpr}」？究竟错在实验前提、单位倍率还是物理关系式？`
            : `对比左右两份答卷在${sqLabel}的第一步方程：哪一个物理前提或关键条件决定了后续能否顺利解出结果？`,
          counterexampleHint: isSmall
            ? "聚焦高频错答背后的共性概念或量级陷阱，让学生口述排除错答的快速自检判据。"
            : "引导中下游同学先抓住过关卷的前两步起手方程，不要急于追问复杂化简。"
        })
      );
    }
  }

  // --------------------------------------------------------------------------
  // Type 4: Cross-Question Transfer vs Immunity Pair (跨问传导 vs 免疫对照 — ZERO self-pairing!)
  // For small questions, ONLY pair genuinely coupled computational blanks (high phi & Fisher p<=0.01),
  // NEVER force an unrelated multiple-choice item and a numerical blank into a fake transfer pair!
  // --------------------------------------------------------------------------
  if (pairs.length < maxTotalPairs) {
    const isGenuineTransferEdge = (e: CrossSubquestionDependencyEdge) => {
      if (e.isZeroVariance || e.bothFailedCount < 2) return false;
      if (questionType === "small") {
        // Require strong statistical coupling (phi >= 0.30 & Fisher p <= 0.01) or shared parent prefix (e.g. sub_2_1 -> sub_2_2)
        const sameParent = e.fromId.split("_").slice(0, -1).join("_") === e.toId.split("_").slice(0, -1).join("_") && e.fromId.includes("_");
        return (sameParent && e.phi >= 0.25 && e.fisherPValue <= 0.02) || (e.phi >= 0.38 && e.fisherPValue <= 0.005);
      }
      return e.relationKind === "strong_propagation_candidate" || e.relationKind === "inverse_immune_notable";
    };
    const edge = dependencies.find((e) => isGenuineTransferEdge(e) && e.inverseImmuneCount >= 1)
      ?? dependencies.find((e) => isGenuineTransferEdge(e) && e.bothPassedCount >= 1);

    if (edge) {
      const propagatedPool = workingPool
        .filter((p) => {
          const a = p.subquestions[edge.fromId];
          const b = p.subquestions[edge.toId];
          return a?.evaluated && b?.evaluated && !a.isPureBlank && !b.isPureBlank && a.score < a.maxScore - 1e-6 && b.score < b.maxScore - 1e-6;
        })
        .sort((x, y) => wrongRepresentativenessScore(y, edge.toId) - wrongRepresentativenessScore(x, edge.toId));

      const immunePool = workingPool
        .filter((p) => {
          const a = p.subquestions[edge.fromId];
          const b = p.subquestions[edge.toId];
          return a?.evaluated && b?.evaluated && !a.isPureBlank && a.score < a.maxScore - 1e-6 && b.score >= b.maxScore - 1e-6;
        })
        .sort((x, y) => quoteRichnessScore(y.subquestions[edge.toId]!.bestVerbatimQuote) - quoteRichnessScore(x.subquestions[edge.toId]!.bestVerbatimQuote));

      const sideA = propagatedPool[0];
      const sideB = immunePool.find((p) => p.recordId !== sideA?.recordId);
      if (sideA && sideB) {
        tryPush(
          buildContrastPairRecord({
            pairId: `CP-XFER-${pairs.length + 1}`,
            contrastKind: "cross_question_transfer",
            title: `跨问传导 vs 逆序免疫对照 · ${edge.fromTitle} → ${edge.toTitle}`,
            subquestionId: edge.toId,
            sideA,
            roleA: `双问连带失分卷（${edge.fromTitle}与${edge.toTitle}均失分）`,
            sideB,
            roleB: `前错后对免疫卷（${edge.fromTitle}失分但${edge.toTitle}拿满分）`,
            divergenceSummary: `两份卷均在${edge.fromTitle}失分，但样本乙在${edge.toTitle}成功独立拿满分数（全班共有 ${edge.inverseImmuneCount} 人实现前错后对免疫），说明${edge.toTitle}存在可独立得分的隔离入口。`,
            teachingPrompt: `为什么同样在${edge.fromTitle}卡壳，样本乙却能在${edge.toTitle}稳拿满分？这说明考场上遇到前一问算不顺时该如何隔离作答？`,
            counterexampleHint: `实证检出 ${edge.inverseImmuneCount} 份前错后对免疫反例，课堂不可把两问失分简单归结为必然因果传导。`
          })
        );
      }
    }
  }

  return pairs.slice(0, maxTotalPairs);
}
