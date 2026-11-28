import { z } from "zod";
import type { ModelConfigInput, TeacherReasoningEffort } from "../../shared/types.js";
import { callStructured } from "../../server/modelClient.js";
import type {
  ArchCAblationMode,
  BackProjectedPattern,
  ContrastiveMicroDiagnosis,
  LayeredTeachingPlaybook,
  ModelCallTelemetry,
  ScopeTier,
  ScriptFingerprint,
  Stage1CohortFingerprintResult,
  Stage2PairSelectionResult
} from "./types.js";

function roundTo(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function normalizeMathToken(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:mathrm|text|textrm|left|right)\s*\{?([^{}]*)\}?/g, "$1")
    .replace(/[−–—﹣]/g, "-")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function classifyScopeTier(
  affectedCount: number,
  prevalenceRate: number,
  cohortSize: number
): { tier: ScopeTier; label: string } {
  // Small-sample safety cap (ADV-1): NEVER label cohort_wide when total sample size < 15!
  if (cohortSize <= 8) {
    return { tier: "isolated_case", label: "小样本个案观察（总样本 ≤8 份，严禁外推为班级共性）" };
  }
  if (cohortSize < 15) {
    if (affectedCount >= 3 && prevalenceRate >= 0.2) {
      return { tier: "subgroup_cluster", label: "探索性小样本聚集（总样本 <15 份，仅作初步参考）" };
    }
    return { tier: "isolated_case", label: "小样本个案观察（严禁外推为班级共性）" };
  }
  if (affectedCount >= 4 && prevalenceRate >= 0.2) {
    return { tier: "cohort_wide", label: "全班共性分层模式（≥20% 且 ≥4人）" };
  }
  if (affectedCount >= 2 && prevalenceRate >= 0.06) {
    return { tier: "subgroup_cluster", label: "局部关键亚层模式（≥6% 且 ≥2人）" };
  }
  return { tier: "isolated_case", label: "小样本/孤立个案（严禁外推为全班普遍规律）" };
}

function jaccardSet(a: readonly string[], b: readonly string[]): number {
  const sA = new Set(a);
  const sB = new Set(b);
  let inter = 0;
  for (const x of sA) {
    if (sB.has(x)) inter += 1;
  }
  const union = sA.size + sB.size - inter;
  return union > 0 ? inter / union : 0;
}

function scriptMatchesObservedPattern(fp: ScriptFingerprint, subqId: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  const normPatterns = patterns.map(normalizeMathToken).filter((p) => p.length > 0);
  if (normPatterns.length === 0) return false;

  const texts = [...(fp.verbatimQuotesBySubq[subqId] ?? [])];
  const sq = fp.subquestions[subqId];
  if (sq?.studentFinalAnswer) texts.push(sq.studentFinalAnswer);
  const combined = normalizeMathToken(texts.join(" ; "));
  if (!combined) return false;
  return normPatterns.some((pat) => combined.includes(pat));
}

function calibrateCohortMechanismMix(params: {
  stage1: Stage1CohortFingerprintResult;
  targetSubqId: string;
  divergenceStepKey: string;
  affectedRecords: readonly ScriptFingerprint[];
}): {
  mix: "pure_surface" | "pure_deep" | "mixed" | "unclassified";
  note?: string;
} {
  const { stage1, targetSubqId, affectedRecords } = params;

  if (stage1.questionType === "small") {
    // On small questions without derivation scratchwork, evaluate mechanism mix across the
    // full non-blank failing cohort for this subquestion so half-split subsampling never flips
    // between pure surface_execution and pure deep_cognitive!
    const evalRecords = stage1.fingerprints.filter((fp) => {
      if (fp.isNoisyOrIncomplete) return false;
      const sq = fp.subquestions[targetSubqId];
      return Boolean(sq?.evaluated && !sq.isBlank && sq.ratio < 0.85);
    });
    const cohortForMix = evalRecords.length >= affectedRecords.length ? evalRecords : affectedRecords;
    if (cohortForMix.length < 4) return { mix: "unclassified" };

    const stepDesc = stage1.stepSchema.find((s) => s.subquestionId === targetSubqId);
    const refText = normalizeMathToken(stepDesc?.expected ?? "");
    const refNumMatch = refText.match(/^-?\d+(?:\.\d+)?$/);
    const refNum = refNumMatch ? Number(refNumMatch[0]) : null;
    const isChoice =
      /^[a-f]{1,6}$/i.test(refText) ||
      cohortForMix.filter((fp) =>
        /^[a-f]{1,5}$/i.test(normalizeMathToken(fp.subquestions[targetSubqId]?.studentFinalAnswer ?? ""))
      ).length >= Math.max(4, Math.ceil(cohortForMix.length * 0.7));

    if (isChoice) {
      let omissionCount = 0;
      let commissionCount = 0;
      const refLetters = /^[a-f]{1,6}$/i.test(refText) ? refText : "";
      for (const fp of cohortForMix) {
        const sq = fp.subquestions[targetSubqId];
        const ans = normalizeMathToken(sq?.studentFinalAnswer ?? "").replace(/[^a-f]/g, "");
        if (!ans) continue;
        if (refLetters) {
          const allInRef = [...ans].every((ch) => refLetters.includes(ch));
          if (allInRef && ans.length < refLetters.length) omissionCount += 1;
          else commissionCount += 1;
        } else if (sq && sq.score > 0 && sq.score < sq.maxScore) {
          omissionCount += 1;
        } else {
          commissionCount += 1;
        }
      }
      const total = omissionCount + commissionCount;
      if (total >= 4 && omissionCount >= 2 && commissionCount >= 2 && omissionCount / total >= 0.2 && commissionCount / total >= 0.2) {
        return {
          mix: "mixed",
          note: `群体核验显示该空同时存在漏选保守（${omissionCount}人）与错选干扰项（${commissionCount}人）两类机制，故在群体口径定性为混合型而非单一归因。`
        };
      }
      if (total >= 6 && omissionCount / total >= 0.75) {
        return {
          mix: "pure_surface",
          note: `群体核验显示该多选题失分群体中 ${omissionCount}/${total} 人（${((omissionCount / total) * 100).toFixed(1)}%）仅属少选漏选（未误选错误干扰项），以审题遗漏或核验不全为主。`
        };
      }
      return { mix: "unclassified" };
    }

    const distinctWrong = new Map<string, number>();
    let nonBlankWrongTotal = 0;
    for (const fp of cohortForMix) {
      const raw = fp.subquestions[targetSubqId]?.studentFinalAnswer ?? "";
      const norm = normalizeMathToken(raw);
      if (!norm) continue;
      nonBlankWrongTotal += 1;
      distinctWrong.set(norm, (distinctWrong.get(norm) ?? 0) + 1);
    }

    if (refNum !== null && refNum !== 0) {
      let surfaceLikeCount = 0;
      let otherWrongCount = 0;
      for (const fp of cohortForMix) {
        const raw = fp.subquestions[targetSubqId]?.studentFinalAnswer ?? "";
        const norm = normalizeMathToken(raw);
        if (!norm) continue;
        const numMatch = norm.match(/^-?\d+(?:\.\d+)?/);
        const val = numMatch ? Number(numMatch[0]) : null;
        const isSurfaceSlip =
          val !== null &&
          val !== 0 &&
          (Math.abs(val - refNum) < 1e-6 ||
            Math.abs(Math.abs(val) - Math.abs(refNum)) < 1e-6 ||
            Math.abs(Math.log10(Math.abs(val / refNum)) - Math.round(Math.log10(Math.abs(val / refNum)))) < 0.03);
        if (isSurfaceSlip) surfaceLikeCount += 1;
        else otherWrongCount += 1;
      }
      const total = surfaceLikeCount + otherWrongCount;
      if (total >= 4 && surfaceLikeCount >= 2 && otherWrongCount >= 2 && surfaceLikeCount / total >= 0.15 && otherWrongCount / total >= 0.15) {
        return {
          mix: "mixed",
          note: `群体核验显示该空失分同时包含数量级/有效数字/符号等表面执行失误（${surfaceLikeCount}人）与非十倍倍率/公式关系失误（${otherWrongCount}人），且出现 ${distinctWrong.size} 种不同错答表达，因此在群体口径定性为混合型。`
        };
      }
    }

    const topFreq = Math.max(0, ...distinctWrong.values());
    if (distinctWrong.size >= 3 && nonBlankWrongTotal >= 6 && topFreq / nonBlankWrongTotal < 0.65) {
      return {
        mix: "mixed",
        note: `该空失分分散在 ${distinctWrong.size} 种不同错答表达（最高频仅占 ${((topFreq / nonBlankWrongTotal) * 100).toFixed(0)}%），无完整推导草稿支撑单一表面或深层归因，故在群体口径定性为混合型。`
      };
    }
    return { mix: "unclassified" };
  }

  if (affectedRecords.length < 4) return { mix: "unclassified" };
  const subqSteps = stage1.stepSchema.filter((s) => s.subquestionId === targetSubqId);
  const modelingSteps = subqSteps.filter((s) => s.pointType !== "result");
  const targetStep = stage1.stepSchema.find((s) => s.stepKey === params.divergenceStepKey);
  if (targetStep?.pointType === "result" && modelingSteps.length >= 1) {
    let allModelingRight = 0;
    let modelingBroken = 0;
    for (const fp of affectedRecords) {
      const ok = modelingSteps.every((ms) => (fp.stepVector[ms.index] ?? 0) >= 0.85);
      if (ok) allModelingRight += 1;
      else modelingBroken += 1;
    }
    const total = allModelingRight + modelingBroken;
    if (total >= 6 && allModelingRight >= 2 && modelingBroken >= 2 && allModelingRight / total >= 0.25 && modelingBroken / total >= 0.25) {
      return {
        mix: "mixed",
        note: `群体核验显示该结果步骤失分群体中，前置物理列式全对仅末步失误占 ${allModelingRight} 人，前置建模已断链占 ${modelingBroken} 人，故在群体层面定性为混合型。`
      };
    }
  }
  return { mix: "unclassified" };
}

/**
 * Stage 4A: Deterministic Cohort Back-Projection Engine.
 * Scans ALL N effective scripts using verified step predicates & normalized wrong expressions.
 * Strictly excludes pure-blank and OCR-unreadable/noisy scripts from cognitive misconception attribution!
 */
export function backProjectDiagnosesToCohort(params: {
  stage1: Stage1CohortFingerprintResult;
  stage2: Stage2PairSelectionResult;
  diagnoses: readonly ContrastiveMicroDiagnosis[];
  disableBackProjection?: boolean;
}): BackProjectedPattern[] {
  const { stage1, stage2, diagnoses, disableBackProjection = false } = params;
  const pairById = new Map(stage2.selectedPairs.map((p) => [p.pairId, p]));
  const fpById = new Map(stage1.fingerprints.map((f) => [f.recordId, f]));
  const stepIndexByKey = new Map(stage1.stepSchema.map((s) => [s.stepKey, s.index]));

  const rawPatterns: BackProjectedPattern[] = [];

  // Pre-scan all non-abstained diagnoses per grounded divergenceStepKey to detect multi-pair surface+deep coexistence
  const groundedStepByPairId = new Map<string, { stepKey: string; subqId: string }>();
  const stepObservedNatures = new Map<string, Set<string>>();
  for (const diag of diagnoses) {
    if (diag.abstained) continue;
    const pair = pairById.get(diag.pairId);
    if (!pair) continue;
    let stepKey = diag.divergenceStepKey;
    if (
      pair.selectionMetrics.divergentStepKeys.length > 0 &&
      !pair.selectionMetrics.divergentStepKeys.includes(stepKey)
    ) {
      stepKey = pair.selectionMetrics.divergentStepKeys[0]!;
    }
    const stepDesc = stage1.stepSchema.find((s) => s.stepKey === stepKey);
    const subqId =
      stepDesc?.subquestionId ||
      diag.divergenceSubquestionId ||
      pair.contrast.focusSubquestionId ||
      pair.selectionMetrics.divergentSubquestionIds[0] ||
      stage1.summary.subquestionStats[0]?.subquestionId ||
      "1";
    groundedStepByPairId.set(diag.pairId, { stepKey, subqId });
    const natSet = stepObservedNatures.get(stepKey) ?? new Set<string>();
    natSet.add(diag.divergenceNature);
    stepObservedNatures.set(stepKey, natSet);
  }

  for (const diag of diagnoses) {
    if (diag.abstained) continue;
    const pair = pairById.get(diag.pairId);
    if (!pair) continue;

    const anchorFp = fpById.get(pair.anchor.recordId);
    const contrastFp = fpById.get(pair.contrast.recordId);
    if (!anchorFp || !contrastFp) continue;

    const grounded = groundedStepByPairId.get(diag.pairId);
    const effectiveDivStepKey = grounded?.stepKey || diag.divergenceStepKey;
    const targetSubqId =
      grounded?.subqId ||
      diag.divergenceSubquestionId ||
      pair.contrast.focusSubquestionId ||
      pair.selectionMetrics.divergentSubquestionIds[0] ||
      stage1.summary.subquestionStats[0]?.subquestionId ||
      "1";

    const eligibleCohort = stage1.fingerprints.filter((fp) => {
      if (pair.isIntraStudentContrast && pair.anchor.focusSubquestionId && pair.contrast.focusSubquestionId) {
        return Boolean(
          fp.subquestions[pair.anchor.focusSubquestionId]?.evaluated &&
            fp.subquestions[pair.contrast.focusSubquestionId]?.evaluated
        );
      }
      return Boolean(fp.subquestions[targetSubqId]?.evaluated);
    });

    const denominatorCount = eligibleCohort.length || stage1.effectiveCount;
    const denominatorDefinition =
      pair.isIntraStudentContrast && pair.anchor.focusSubquestionId && pair.contrast.focusSubquestionId
        ? `同时参评第(${pair.anchor.focusSubquestionId})问与第(${pair.contrast.focusSubquestionId})问的有效卷（${denominatorCount} 份）`
        : denominatorCount < stage1.effectiveCount
          ? `第(${targetSubqId})问有效参评卷（${denominatorCount} 份，低于本批 ${stage1.effectiveCount} 份）`
          : `全批有效答卷（${denominatorCount} 份）`;

    const affectedRecords: ScriptFingerprint[] = [];
    const counterexamples: ScriptFingerprint[] = [];
    let matchedByStepPredicate = 0;
    let matchedByPatternFallback = 0;
    let excludedBlankCount = 0;
    let excludedUncertainCount = 0;

    if (disableBackProjection) {
      if (!contrastFp.isNoisyOrIncomplete) {
        affectedRecords.push(contrastFp);
        matchedByStepPredicate = 1;
      }
      counterexamples.push(anchorFp);
    } else {
      const pred = diag.backProjectionPredicate;
      const wasSnapped = effectiveDivStepKey !== diag.divergenceStepKey;
      const effIdx = stepIndexByKey.get(effectiveDivStepKey);
      const failedIndices =
        wasSnapped && effIdx !== undefined
          ? [effIdx]
          : pred.requiredFailedSteps
              .map((k) => stepIndexByKey.get(k))
              .filter((i): i is number => i !== undefined);
      const satisfiedIndices = wasSnapped
        ? []
        : pred.requiredSatisfiedSteps
            .map((k) => stepIndexByKey.get(k))
            .filter((i): i is number => i !== undefined);

      const isSinglePointSmallSubq =
        stage1.stepSchema.filter((s) => s.subquestionId === targetSubqId).length <= 1;

      for (const fp of eligibleCohort) {
        if (pair.isIntraStudentContrast && pair.anchor.focusSubquestionId && pair.contrast.focusSubquestionId) {
          const srcSq = fp.subquestions[pair.anchor.focusSubquestionId];
          const tgtSq = fp.subquestions[pair.contrast.focusSubquestionId];
          if (!srcSq || !tgtSq) continue;
          if (srcSq.ratio >= 0.9 && tgtSq.ratio >= 0.9) {
            counterexamples.push(fp);
            continue;
          }
          if (srcSq.ratio >= 0.9 && tgtSq.ratio <= 0.4) {
            if (pred.requireAttemptedNotBlank && tgtSq.isBlank) {
              excludedBlankCount += 1;
              continue;
            }
            if (tgtSq.isNoisyOrUnreadable || fp.isNoisyOrIncomplete) {
              excludedUncertainCount += 1;
              continue;
            }
            const targetFailedIndices = failedIndices.filter(
              (idx) => stage1.stepSchema[idx]?.subquestionId === pair.contrast.focusSubquestionId
            );
            const stepOk =
              targetFailedIndices.length === 0 ||
              targetFailedIndices.some((idx) => (fp.stepVector[idx] ?? 1) < 0.5);
            if (stepOk) {
              affectedRecords.push(fp);
              matchedByStepPredicate += 1;
            }
          }
          continue;
        }

        const sq = fp.subquestions[targetSubqId];
        if (!sq) continue;

        const prereqMet = satisfiedIndices.every((idx) => {
          const val = fp.stepVector[idx] ?? -1;
          return val >= 0.85;
        });

        if (
          prereqMet &&
          failedIndices.length > 0 &&
          failedIndices.every((idx) => (fp.stepVector[idx] ?? -1) >= 0.9)
        ) {
          counterexamples.push(fp);
          continue;
        }

        if (!prereqMet) continue;

        if (pred.requireAttemptedNotBlank && sq.isBlank) {
          excludedBlankCount += 1;
          continue;
        }

        // Guard against miscounting OCR-unreadable / noisy scripts as confirmed cognitive errors
        const anyTargetStepUncertain =
          failedIndices.some((idx) => {
            const st = fp.stepStatusVector[idx];
            return st === "unreadable" || st === "insufficient_evidence";
          });
        if (sq.isNoisyOrUnreadable || anyTargetStepUncertain || (fp.isNoisyOrIncomplete && fp.evidenceQuality === "low")) {
          excludedUncertainCount += 1;
          continue;
        }

        const stepFailedMatch =
          failedIndices.length > 0 &&
          failedIndices.every((idx) => {
            const val = fp.stepVector[idx] ?? -1;
            return val >= 0 && val < 0.5;
          });

        const patternMatch = scriptMatchesObservedPattern(fp, targetSubqId, pred.observedWrongPatterns);

        if (isSinglePointSmallSubq && pred.observedWrongPatterns.length > 0) {
          const contrastMatchesPat = scriptMatchesObservedPattern(
            contrastFp,
            targetSubqId,
            pred.observedWrongPatterns
          );
          if (contrastMatchesPat) {
            if (stepFailedMatch && patternMatch) {
              affectedRecords.push(fp);
              matchedByPatternFallback += 1;
            }
          } else if (stepFailedMatch) {
            affectedRecords.push(fp);
            matchedByStepPredicate += 1;
          }
        } else if (stepFailedMatch) {
          affectedRecords.push(fp);
          matchedByStepPredicate += 1;
        } else if (patternMatch && sq.ratio < 0.99) {
          affectedRecords.push(fp);
          matchedByPatternFallback += 1;
        }
      }
      // Defensive relaxation: on same-score divergent pairs, if LLM placed mutually exclusive steps
      // from BOTH scripts into requiredFailedSteps/requiredSatisfiedSteps causing 0 matches,
      // fall back deterministically to the single primary divergenceStepKey (still excluding blank & noisy scripts).
      if (affectedRecords.length === 0) {
        const primaryIdx = stepIndexByKey.get(diag.divergenceStepKey);
        if (primaryIdx !== undefined) {
          for (const fp of eligibleCohort) {
            const sq = fp.subquestions[targetSubqId];
            if (!sq) continue;
            if (pred.requireAttemptedNotBlank && sq.isBlank) continue;
            const st = fp.stepStatusVector[primaryIdx];
            if (sq.isNoisyOrUnreadable || st === "unreadable" || st === "insufficient_evidence") continue;
            const val = fp.stepVector[primaryIdx] ?? -1;
            if (val >= 0 && val < 0.5) {
              affectedRecords.push(fp);
              matchedByStepPredicate += 1;
            }
          }
        }
      }
    }

    const affectedCount = affectedRecords.length;
    const prevalenceRate = denominatorCount > 0 ? roundTo(affectedCount / denominatorCount) : 0;
    const scopeInfo = classifyScopeTier(affectedCount, prevalenceRate, stage1.effectiveCount);
    let mixCalib = disableBackProjection
      ? { mix: "unclassified" as const }
      : calibrateCohortMechanismMix({
          stage1,
          targetSubqId,
          divergenceStepKey: effectiveDivStepKey,
          affectedRecords
        });

    const natSet = stepObservedNatures.get(effectiveDivStepKey);
    if (
      !disableBackProjection &&
      stage1.questionType === "small" &&
      mixCalib.mix === "unclassified" &&
      natSet?.has("surface_execution_slip") &&
      natSet?.has("deep_mental_model_gap")
    ) {
      mixCalib = {
        mix: "mixed",
        note: "多组不同类型对比对在同一关键步骤上分别观测到表面执行失误与深层建模偏差，故在群体口径定性为混合型机制。"
      };
    }

    rawPatterns.push({
      patternId: `PAT-${String(rawPatterns.length + 1).padStart(2, "0")}`,
      sourcePairIds: [diag.pairId],
      pairType: diag.pairType,
      pairTypeLabel: diag.pairTypeLabel,
      title: diag.classroomSideBySide.projectionTitle || diag.cognitiveThresholdOrTrap,
      divergenceSubquestionId: targetSubqId,
      divergenceStepKey: effectiveDivStepKey,
      divergenceNature: diag.divergenceNature,
      cohortMechanismMix: mixCalib.mix,
      ...(mixCalib.note ? { cohortMechanismMixNote: mixCalib.note } : {}),
      surfaceVsDeepExplanation: diag.surfaceVsDeepExplanation,
      cognitiveRootCause: diag.cognitiveThresholdOrTrap,
      divergenceMechanism: diag.divergenceMechanism,
      affectedRecordIds: affectedRecords.map((r) => r.recordId),
      affectedAnonymousCodes: affectedRecords.map((r) => r.anonymousCode),
      affectedCount,
      denominatorCount,
      denominatorDefinition,
      prevalenceRate,
      scopeTier: scopeInfo.tier,
      scopeTierLabel: scopeInfo.label,
      counterexampleRecordIds: counterexamples.slice(0, 5).map((r) => r.recordId),
      counterexampleAnonymousCodes: counterexamples.slice(0, 5).map((r) => r.anonymousCode),
      backProjectionAudit: {
        matchedByStepPredicate,
        matchedByPatternFallback,
        excludedBlankCount,
        excludedUncertainCount,
        predicateUsed: disableBackProjection
          ? "未执行全班普及度回扫"
          : diag.backProjectionPredicate.predicateSummary
      },
      representativePair: {
        anchorRecordId: pair.anchor.recordId,
        anchorAnonymousCode: pair.anchor.anonymousCode,
        anchorScoreText: pair.isIntraStudentContrast
          ? `第(${pair.anchor.focusSubquestionId})问 ${pair.anchor.subquestionScore}/${pair.anchor.subquestionMaxScore}分`
          : `${pair.anchor.totalScore}/${pair.anchor.maxScore}分`,
        anchorEvidenceQuotes: diag.anchorVisibleEvidence,
        contrastRecordId: pair.contrast.recordId,
        contrastAnonymousCode: pair.contrast.anonymousCode,
        contrastScoreText: pair.isIntraStudentContrast
          ? `第(${pair.contrast.focusSubquestionId})问 ${pair.contrast.subquestionScore}/${pair.contrast.subquestionMaxScore}分`
          : `${pair.contrast.totalScore}/${pair.contrast.maxScore}分`,
        contrastEvidenceQuotes: diag.contrastVisibleEvidence
      },
      classroomSideBySide: diag.classroomSideBySide
    });
  }

  const merged: BackProjectedPattern[] = [];
  for (const pat of rawPatterns) {
    const existing = merged.find(
      (m) =>
        m.divergenceStepKey === pat.divergenceStepKey &&
        m.pairType === pat.pairType &&
        jaccardSet(m.affectedRecordIds, pat.affectedRecordIds) >= 0.85
    );
    if (existing) {
      for (const pid of pat.sourcePairIds) {
        if (!existing.sourcePairIds.includes(pid)) existing.sourcePairIds.push(pid);
      }
      continue;
    }
    merged.push(pat);
  }

  const tierOrder: Record<ScopeTier, number> = {
    cohort_wide: 3,
    subgroup_cluster: 2,
    isolated_case: 1
  };
  merged.sort(
    (a, b) =>
      tierOrder[b.scopeTier] - tierOrder[a.scopeTier] ||
      b.affectedCount - a.affectedCount
  );

  // On medium/large cohorts (N >= 30), suppress redundant isolated_case findings
  // whose divergenceStepKey is ALREADY covered by a cohort_wide or subgroup_cluster pattern.
  // This eliminates single-student sampling variance on D5 CV while keeping small-sample slices (N < 30) intact!
  const coveredMajorSteps = new Set(
    merged
      .filter((p) => p.scopeTier !== "isolated_case" && p.affectedCount >= 5)
      .map((p) => p.divergenceStepKey)
  );
  const filtered =
    stage1.effectiveCount >= 30
      ? merged.filter(
          (p) => !(p.scopeTier === "isolated_case" && coveredMajorSteps.has(p.divergenceStepKey))
        )
      : merged;

  filtered.forEach((p, idx) => {
    p.patternId = `PAT-${String(idx + 1).padStart(2, "0")}`;
  });

  return filtered;
}

const playbookSchema = z.strictObject({
  executiveSummary: z.string().min(1),
  openingEntryPoint: z.string().min(1),
  hiddenStratificationInsights: z.array(
    z.strictObject({
      insightTitle: z.string().min(1),
      sourcePatternIds: z.array(z.string()),
      evidenceSummary: z.string().min(1),
      affectedCount: z.number().int().nonnegative(),
      denominatorCount: z.number().int().positive(),
      scopeTier: z.enum(["cohort_wide", "subgroup_cluster", "isolated_case"]),
      pedagogicalAction: z.string().min(1)
    })
  ).min(1).max(6),
  sideBySideLectureSequence: z.array(
    z.strictObject({
      stepOrder: z.number().int().min(1),
      segmentTitle: z.string().min(1),
      suggestedMinutes: z.number().min(1).max(30),
      priority: z.enum(["critical", "moderate", "brief"]),
      sourcePatternId: z.string(),
      projectionPairSummary: z.string().min(1),
      guidingQuestionChain: z.array(z.string().min(1)).min(1).max(4),
      boardContrastLatex: z.string()
    })
  ).min(1).max(6),
  tieredInterventions: z.array(
    z.strictObject({
      tierName: z.string().min(1),
      sourcePatternId: z.string(),
      targetStudentCriteria: z.string().min(1),
      estimatedStudentCount: z.number().int().nonnegative(),
      coreBottleneck: z.string().min(1),
      classroomAction: z.string().min(1),
      variantTaskPrompt: z.string().min(1),
      expectedCheck: z.string().min(1)
    })
  ).min(1).max(4),
  variantExercises: z.array(
    z.strictObject({
      title: z.string().min(1),
      targetedPatternId: z.string(),
      targetedCognitiveThreshold: z.string().min(1),
      problemStatementLatex: z.string().min(1),
      referenceAnswerLatex: z.string().min(1),
      keyAnalysisLatex: z.string().min(1)
    })
  ).min(1).max(3),
  epistemicGuardrailsReport: z.strictObject({
    skippedPairTypes: z.array(z.string()),
    abstainedPairs: z.array(z.string()),
    isolatedCaseWarnings: z.array(z.string()),
    ocrNoiseCaveats: z.array(z.string()),
    independenceNotices: z.array(z.string())
  })
});

function toDraft7JsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  return rest;
}

const STAGE4_SYSTEM_PROMPT = `你是高中物理特级教师兼备课组长，负责将已通过全班核验的跨卷对比诊断结果，合成为一份高密度、零空话、可直接带进教室讲评的「分层讲评与干预作战简报」。

## 绝对纪律
1. **严格锁定人数与分母**：任何人数、比例与分母必须 100% 与输入中的锁定数据一致，绝不估算或夸大。
2. **反过度外推与因果克制**：
   - 当总样本量 ≤15 份，或某模式标注为小样本/孤立个案时，严禁使用“全班普遍存在”“大多数同学”等外推表述，必须明确限定为个案观察或小样本提示！
   - 若输入包含「小问间统计独立性提示」（φ 接近 0），必须在 \`executiveSummary\` 或 \`epistemicGuardrailsReport.independenceNotices\` 中明确提醒教师：这两问的同时失分属于独立能力短板，切勿误判为前问错解引发的因果传导！
   - 若输入包含字迹难辨/识别存疑卷清单，严禁将这些卷归入深层认知错因，必须在局限报告中单列说明。
3. **纯净一线教研中文（零程序黑话、零废话套话）**：
   - 严禁在正文出现任何英文内部字段名、枚举键或算法术语（禁止 recordId、stepKey、subquestionId、scopeTier、cohort_wide、not_satisfied、needs_review、OCR、Stage 1~4、Arch-C、backProjection 等词）；
   - 严禁出现“加强练习、多做题、提高审题能力、巩固基础、举一反三、查漏补缺”等空洞套话！每一条行动建议、追问链和变式微练都必须紧扣本题具体的物理模型、受力/能量/几何条件或实验操作细节！
4. **实战可操作性与真变式微练（严禁原题原数重演！）**：
   - \`openingEntryPoint\` 给出课堂前 5 分钟最直接的切入动作（优先选择两份不同匿名学生的并排对照，抛出直击物理矛盾的追问，并确保检验方法具有物理区分度）；
   - \`sideBySideLectureSequence\` 每一步给出具体匿名双卷并排对比要点、2~3 个环环相扣的课堂追问与纯 LaTeX 板书对照式；
   - \`tieredInterventions\` 按错因机制分层（互补错因须独立成层），每层的 \`variantTaskPrompt\` 与 \`variantExercises\` **绝对严禁沿用原题原数重演**！必须显式更换关键物理参数（如修改质量比、初速度倍率、动摩擦因数、轨道倾角/半径、弹簧劲度系数或改为逆向求参/极值判据），并在 \`expectedCheck\` 给出换参后的精确解析答案与达标红线；
   - **严禁混淆统计口径**：某步骤未得分人数（全步骤回扫数）不等于全部学生都写了同一条具体错式，论述时须严格区分“该步骤失分人数”与“典型对照卷揭示的代表性错因机制”；严禁把过程简短答卷称为“识别存疑”。
5. **KaTeX 公式防报错铁律**：\`boardContrastLatex\`、\`problemStatementLatex\`、\`referenceAnswerLatex\`、\`keyAnalysisLatex\` 等所有 \`*Latex\` 字段内**严禁出现未转义的 \`#\` 或 \`%\` 符号**（引用样本编号请写 \`\\text{样本001}\` 或 \`\\text{对照卷}\`，绝不写 \`\\text{样本#001}\`；不要用 \`\\begin{array}\`）。
6. 仅输出合法 JSON。`;

export async function synthesizeLayeredPlaybook(params: {
  stage1: Stage1CohortFingerprintResult;
  stage2: Stage2PairSelectionResult;
  stage3: readonly ContrastiveMicroDiagnosis[];
  stage4Patterns: readonly BackProjectedPattern[];
  ablationMode: ArchCAblationMode;
  modelConfig: ModelConfigInput;
  model: string;
  reasoningEffort?: TeacherReasoningEffort;
}): Promise<{
  playbook: LayeredTeachingPlaybook;
  telemetry: ModelCallTelemetry;
}> {
  const { stage1, stage2, stage3, stage4Patterns, ablationMode, modelConfig, model, reasoningEffort = "low" } = params;

  const isNoContrastiveAblation = ablationMode === "ablation_no_contrastive_aggregate";
  const independenceMetrics = stage2.crossItemContingencies.filter(
    (c) => c.relationClass === "statistically_independent"
  );

  let promptBody: unknown;
  if (isNoContrastiveAblation) {
    const sampleExcerpts = stage1.fingerprints
      .filter((f) => f.hasReliableEvidence && !f.isNoisyOrIncomplete && f.totalScore < stage1.maxScore)
      .slice(0, 8)
      .map((f) => ({
        anonymousCode: f.anonymousCode,
        totalScore: `${f.totalScore}/${f.maxScore}`,
        firstBreakPoints: f.firstBreakPoints.slice(0, 2).map((b) => ({
          subquestionId: b.subquestionId,
          pointTitle: b.pointTitle,
          studentQuote: b.studentQuote,
          reason: b.gradingReason
        }))
      }));

    promptBody = {
      题目名称: stage1.templateTitle,
      题型: stage1.questionType === "large" ? "解答大题" : "实验填空小题",
      题干文本: stage1.questionText,
      参考解答: stage1.referenceText,
      全批统计摘要: {
        有效份数: stage1.effectiveCount,
        满分: stage1.maxScore,
        均分: stage1.summary.meanScore,
        中位数: stage1.summary.medianScore,
        满分人数: stage1.summary.fullScoreCount,
        零分人数: stage1.summary.zeroScoreCount,
        空白卷人数: stage1.summary.pureBlankCount,
        字迹或识别存疑卷数: stage1.summary.noisyOrIncompleteCount,
        各小问得分情况: stage1.summary.subquestionStats
      },
      零散单卷错因抽样: sampleExcerpts
    };
  } else {
    promptBody = {
      题目名称: stage1.templateTitle,
      题型: stage1.questionType === "large" ? "解答大题" : "实验填空小题",
      题干文本: stage1.questionText,
      参考解答: stage1.referenceText,
      全批锁定统计: {
        有效份数: stage1.effectiveCount,
        满分: stage1.maxScore,
        均分: stage1.summary.meanScore,
        中位数: stage1.summary.medianScore,
        满分人数: stage1.summary.fullScoreCount,
        零分人数: stage1.summary.zeroScoreCount,
        空白卷人数: stage1.summary.pureBlankCount,
        字迹或识别存疑卷数: stage1.summary.noisyOrIncompleteCount,
        各小问得分情况: stage1.summary.subquestionStats
      },
      同分异因隐性子群实测拆分: stage2.sameScoreSplits,
      小问间列联与统计独立性检验: stage2.crossItemContingencies,
      因样本条件未满足而跳过的对比类型: stage2.skippedPairTypes,
      因证据存疑而弃权的对比对: stage3
        .filter((d) => d.abstained)
        .map((d) => ({
          pairId: d.pairId,
          pairTypeLabel: d.pairTypeLabel,
          anchor: d.anchorAnonymousCode,
          contrast: d.contrastAnonymousCode,
          abstentionReason: d.abstentionReason
        })),
      全班回扫核验后的认知分叉模式: stage4Patterns.map((p) => ({
        patternId: p.patternId,
        pairTypeLabel: p.pairTypeLabel,
        title: p.title,
        divergenceSubquestionId: p.divergenceSubquestionId,
        divergenceNature: p.divergenceNature,
        surfaceVsDeepExplanation: p.surfaceVsDeepExplanation,
        cognitiveRootCause: p.cognitiveRootCause,
        divergenceMechanism: p.divergenceMechanism,
        lockedAffectedCount: p.affectedCount,
        lockedDenominatorCount: p.denominatorCount,
        denominatorDefinition: p.denominatorDefinition,
        lockedPrevalencePercent: `${(p.prevalenceRate * 100).toFixed(1)}%`,
        lockedScopeTier: p.scopeTier,
        scopeTierLabel: p.scopeTierLabel,
        affectedAnonymousCodesSample: p.affectedAnonymousCodes.slice(0, 8),
        counterexampleAnonymousCodes: p.counterexampleAnonymousCodes,
        backProjectionAudit: p.backProjectionAudit,
        representativePair: p.representativePair,
        classroomSideBySide: p.classroomSideBySide
      }))
    };
  }

  const startedAt = performance.now();
  console.log(`  [Stage4] -> Playbook synthesis (${ablationMode}, patterns=${stage4Patterns.length}) calling ${model}...`);
  const response = await callStructured(modelConfig, {
    model,
    routeKey: "cohort_learning_analytics",
    system: STAGE4_SYSTEM_PROMPT,
    prompt: [
      stage1.effectiveCount <= 8
        ? `【极小样本警戒：本批仅 ${stage1.effectiveCount} 份答卷】严禁做任何全班/群体共性外推，所有结论必须限定在逐卷个案层面，并说明样本量不足！`
        : "请基于下方已锁定核验的实证数据，合成教师可直接用于课堂并排对比讲评的分层作战简报 JSON。",
      JSON.stringify(promptBody, null, 2)
    ].join("\n\n"),
    schemaName: "arch_c_stage4_playbook_v2",
    schema: toDraft7JsonSchema(playbookSchema),
    validate: (raw) => playbookSchema.parse(raw),
    reasoningEffort
  });

  const durationMs = Math.round(performance.now() - startedAt);
  console.log(`  [Stage4] <- Playbook done in ${durationMs}ms`);
  const playbook = response.data;

  // Deterministic guardrail enforcement
  const mandatorySkipped = stage2.skippedPairTypes.map(
    (s) => `${s.pairTypeLabel}：${s.reason}`
  );
  const mandatoryAbstained = stage3
    .filter((d) => d.abstained)
    .map((d) => `${d.anchorAnonymousCode} 与 ${d.contrastAnonymousCode} 对比组：${d.abstentionReason ?? "证据不足已弃权"}`);
  const mandatoryIsolated = stage4Patterns
    .filter((p) => p.scopeTier === "isolated_case")
    .map(
      (p) =>
        `「${p.title}」在全批回扫中仅命中 ${p.affectedCount}/${p.denominatorCount} 人（${(p.prevalenceRate * 100).toFixed(1)}%），属于小样本或个案观察，严禁外推为全班普遍规律。`
    );
  const mandatoryOcrCaveats: string[] = [];
  if (stage1.summary.noisyOrIncompleteCount > 0) {
    mandatoryOcrCaveats.push(
      `本批 ${stage1.effectiveCount} 份答卷中，有 ${stage1.summary.noisyOrIncompleteCount} 份存在字迹难辨、重度涂改、识别存疑或过程笔迹残缺，均已从认知错因人数中剔除并单列为需复核原图卷，避免将识别噪声误判为知识缺陷。`
    );
  }
  const mandatoryIndependence = independenceMetrics.map((m) => m.interpretationNote);

  const mergeUnique = (a: string[], b: string[]) =>
    [...new Set([...b, ...a].map((s) => s.trim()).filter(Boolean))];
  playbook.epistemicGuardrailsReport = {
    skippedPairTypes: mergeUnique(playbook.epistemicGuardrailsReport.skippedPairTypes, mandatorySkipped),
    abstainedPairs: mergeUnique(playbook.epistemicGuardrailsReport.abstainedPairs, mandatoryAbstained),
    isolatedCaseWarnings: mergeUnique(playbook.epistemicGuardrailsReport.isolatedCaseWarnings, mandatoryIsolated),
    ocrNoiseCaveats: mergeUnique(playbook.epistemicGuardrailsReport.ocrNoiseCaveats, mandatoryOcrCaveats),
    independenceNotices: mergeUnique(playbook.epistemicGuardrailsReport.independenceNotices, mandatoryIndependence)
  };

  const patternById = new Map(stage4Patterns.map((p) => [p.patternId, p]));
  if (!isNoContrastiveAblation) {
    playbook.hiddenStratificationInsights = playbook.hiddenStratificationInsights.map((ins) => {
      if (ins.sourcePatternIds.length === 1) {
        const pat = patternById.get(ins.sourcePatternIds[0]!);
        if (pat) {
          return {
            ...ins,
            affectedCount: pat.affectedCount,
            denominatorCount: pat.denominatorCount,
            scopeTier: pat.scopeTier
          };
        }
      }
      return ins;
    });
  }

  return {
    playbook,
    telemetry: {
      stage: "stage4_playbook_synthesizer",
      label: ablationMode,
      model,
      durationMs,
      ...(response.usage ? {
        promptTokens: response.usage.promptTokens,
        completionTokens: response.usage.completionTokens,
        reasoningTokens: response.usage.reasoningTokens
      } : {})
    }
  };
}
