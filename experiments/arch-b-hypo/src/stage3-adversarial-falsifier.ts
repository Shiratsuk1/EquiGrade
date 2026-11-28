import { callRealLlmJson, type ResolvedExperimentEndpoint } from "./llm-client.ts";
import { STAGE3_JSON_SCHEMA } from "./schemas.ts";
import type {
  AlternativeExplanationAudit,
  CognitiveHypothesis,
  FalsificationVerdictRecord,
  HypothesisVerdict,
  LoadedTemplateCohort,
  NormalizedStudentRecord,
  ScriptEvidenceAnchor,
  Stage1ProbeResult,
  Stage3FalsificationResult
} from "./types.ts";

/**
 * Deterministically builds a compact full-cohort interrogation table so Stage 3
 * audits ALL relevant real student records — including explicit counterexamples,
 * algebraic-slip alternatives, and OCR/alteration noise records!
 */
function buildFullCohortInterrogationPacket(
  cohort: LoadedTemplateCohort,
  stage1: Stage1ProbeResult,
  hypotheses: CognitiveHypothesis[]
) {
  const allSubqIds = cohort.subquestions.map((s) => s.id);
  const relevantSubqSet = new Set(hypotheses.flatMap((h) => h.subquestionIds));
  if (relevantSubqSet.size === 0) allSubqIds.forEach((id) => relevantSubqSet.add(id));
  const relevantSubqIds = [...relevantSubqSet];

  // 1. Exact deterministic summary counts per subquestion & score point
  const deterministicAuditStats = cohort.subquestions.map((sq) => {
    const evalRecs = cohort.effectiveRecords.filter((r) => Boolean(r.subquestions[sq.id]));
    const pointStats = sq.scorePoints.map((pt) => {
      let satisfied = 0;
      let notSatisfied = 0;
      let omitted = 0;
      let unreadable = 0;
      for (const r of evalRecs) {
        const s = r.subquestions[sq.id]!;
        const d = s.decisions.find((x) => x.pointId === pt.id);
        if (s.finalAnswerStatus === "correct" || d?.status === "satisfied" || (d && pt.score > 0 && d.awardedScore >= pt.score - 1e-6)) {
          satisfied += 1;
        } else if (d?.status === "unreadable" || d?.status === "insufficient_evidence") {
          unreadable += 1;
        } else if (d?.status === "not_satisfied" && !s.isPureBlank) {
          notSatisfied += 1;
        } else {
          omitted += 1;
        }
      }
      return { pointId: pt.id, title: pt.title, type: pt.type, satisfied, notSatisfied, omitted, unreadable };
    });

    // Separate pure algebraic slips (all non-result modeling points satisfied, only result wrong!)
    const modelingPts = sq.scorePoints.filter((p) => p.type !== "result");
    const pureAlgebraSlipIds: string[] = [];
    const ocrOrAlteredIds: string[] = [];
    const pureBlankIds: string[] = [];
    const fullCreditIds: string[] = [];

    for (const r of evalRecs) {
      const s = r.subquestions[sq.id]!;
      if (s.isPureBlank) {
        pureBlankIds.push(r.recordId);
        continue;
      }
      if (s.finalAnswerStatus === "correct" || (sq.maxScore > 0 && s.score >= sq.maxScore - 1e-6)) {
        fullCreditIds.push(r.recordId);
      }
      if (s.finalAnswerStatus === "uncertain" || s.finalAnswerConfidence < 0.75 || s.hasHeavyAlteration) {
        ocrOrAlteredIds.push(r.recordId);
      }
      if (modelingPts.length > 0 && s.finalAnswerStatus === "incorrect") {
        const allModelingOk = modelingPts.every((mp) => {
          const d = s.decisions.find((x) => x.pointId === mp.id);
          return d?.status === "satisfied" || (d && mp.score > 0 && d.awardedScore >= mp.score - 1e-6);
        });
        if (allModelingOk) pureAlgebraSlipIds.push(r.recordId);
      }
    }

    const sqQ = stage1.dataQuality.subquestionQuality.find((x) => x.subquestionId === sq.id);
    return {
      小问编号: sq.id,
      小问标题: sq.title,
      小问满分: sq.maxScore,
      有效参评人数: evalRecs.length,
      满分人数: fullCreditIds.length,
      纯空白人数: pureBlankIds.length,
      前置建模全对仅纯代数失误人数: pureAlgebraSlipIds.length,
      纯代数失误样本编号: pureAlgebraSlipIds.slice(0, 12),
      识别存疑或重度涂改人数: ocrOrAlteredIds.length,
      识别存疑或重度涂改样本编号: ocrOrAlteredIds.slice(0, 12),
      逐步骤统计: pointStats,
      高频错答分布: (sqQ?.topWrongAnswers ?? []).map((w) => ({
        错答表达式: w.expression,
        人数: w.count,
        样本编号: w.recordIds.slice(0, 10)
      }))
    };
  });

  // 2. Full-cohort compact index of ALL non-blank imperfect (plus representative full-score) scripts
  // Keep token budget tight and bounded while covering every error/partial script up to 130 scripts,
  // or deterministic stratified + full-group representation when N > 130.
  const imperfectAttempted = cohort.effectiveRecords.filter((r) => {
    const anyBlankOnly = Object.values(r.subquestions).every((s) => s.isPureBlank);
    if (anyBlankOnly) return false;
    return r.totalScore < r.totalMaxScore - 1e-6;
  });

  const fullCreditRecs = cohort.effectiveRecords.filter((r) => r.totalScore >= r.totalMaxScore - 1e-6);

  // Priority select: ensure all signal-affected, signal-contrast, algebra-slip, noisy, and diverse error records are included!
  const priorityIds = new Set<string>();
  for (const h of hypotheses) {
    h.initialSeedRecordIds.forEach((id) => priorityIds.add(id));
  }
  for (const sig of stage1.signals) {
    sig.affectedRecordIds.slice(0, 12).forEach((id) => priorityIds.add(id));
    sig.contrastRecordIds.slice(0, 4).forEach((id) => priorityIds.add(id));
  }
  for (const st of deterministicAuditStats) {
    st.纯代数失误样本编号.slice(0, 6).forEach((id) => priorityIds.add(id));
    st.识别存疑或重度涂改样本编号.slice(0, 6).forEach((id) => priorityIds.add(id));
  }

  const MAX_COMPACT_RECORDS = 110;
  const selectedForDossier: NormalizedStudentRecord[] = [];
  const seen = new Set<string>();
  const addRec = (r: NormalizedStudentRecord) => {
    if (seen.has(r.recordId) || selectedForDossier.length >= MAX_COMPACT_RECORDS) return;
    seen.add(r.recordId);
    selectedForDossier.push(r);
  };

  // First add priority records
  for (const r of cohort.effectiveRecords) {
    if (priorityIds.has(r.recordId)) addRec(r);
  }
  // Then fill remaining slots with imperfect attempted records (evenly spaced if many)
  if (imperfectAttempted.length <= MAX_COMPACT_RECORDS - selectedForDossier.length) {
    imperfectAttempted.forEach(addRec);
  } else {
    const rem = Math.max(1, MAX_COMPACT_RECORDS - selectedForDossier.length - 4);
    const stride = Math.max(1, Math.floor(imperfectAttempted.length / rem));
    for (let i = 0; i < imperfectAttempted.length; i += stride) {
      addRec(imperfectAttempted[i]!);
    }
  }
  // Always include up to 4 full-score exemplar records as contrast anchors!
  fullCreditRecs.slice(0, 4).forEach(addRec);

  const compactEvidenceLedger = selectedForDossier.map((r) => {
    const subSummary: Record<string, unknown> = {};
    for (const sqId of relevantSubqIds) {
      const s = r.subquestions[sqId];
      if (!s) continue;
      if (s.isPureBlank) {
        subSummary[sqId] = { score: `0/${s.maxScore}`, status: "PURE_BLANK" };
        continue;
      }
      const failedDecs = s.decisions
        .filter((d) => d.status === "not_satisfied" || d.status === "unreadable")
        .slice(0, 3)
        .map((d) => `${d.pointId}:${d.status}${d.evidenceQuote ? `「${d.evidenceQuote.slice(0, 50)}」` : ""}(${(d.reason ?? "").slice(0, 55)})`);
      const passedPts = s.decisions
        .filter((d) => d.status === "satisfied")
        .map((d) => d.pointId);
      subSummary[sqId] = {
        得分: `${s.score}/${s.maxScore}`,
        状态: s.finalAnswerStatus,
        终答: s.studentFinalAnswer.slice(0, 45),
        可信度: Number(s.finalAnswerConfidence.toFixed(2)),
        ...(s.hasHeavyAlteration || s.hasStruckOutInk ? { 涂改: s.visualClarity } : {}),
        ...(passedPts.length ? { 做对步骤: passedPts } : {}),
        ...(failedDecs.length ? { 错写步骤: failedDecs } : {}),
        ...(s.finalAnswerReason ? { 批改记录: s.finalAnswerReason.slice(0, 95) } : {}),
        ...(s.transcriptSnippets.length ? { 卷面摘录: s.transcriptSnippets.slice(0, 2).join(" | ").slice(0, 120) } : {})
      };
    }
    return {
      recordId: r.recordId,
      匿名编号: r.anonymousCode,
      总分: `${r.totalScore}/${r.totalMaxScore}`,
      各问明细: subSummary
    };
  });

  return {
    全批有效人数: cohort.effectiveRecords.length,
    样本效力等级: stage1.dataQuality.powerTier === "sufficient" ? "充分" : stage1.dataQuality.powerTier === "moderate" ? "中等" : "小样本",
    允许全班外推: stage1.dataQuality.canGeneralizeCohortWide,
    整卷空白人数: stage1.dataQuality.pureBlankSheetCount,
    总体存疑占比: stage1.dataQuality.overallUnreadableOrUncertainRate,
    重度涂改占比: stage1.dataQuality.heavyAlterationRate,
    各小问确定性统计: deterministicAuditStats,
    抽样账本覆盖: {
      入账份数: compactEvidenceLedger.length,
      全批非满分动笔份数: imperfectAttempted.length,
      全批有效份数: cohort.effectiveRecords.length
    },
    逐卷实证清单: compactEvidenceLedger
  };
}

/**
 * Deterministic post-LLM epistemic guardrail & citation verifier.
 * Guarantees 0% hallucinated recordIds, enforces small-sample and noise downgrades,
 * and computes transparent citationAudit metrics.
 */
function applyDeterministicEpistemicGuards(params: {
  cohort: LoadedTemplateCohort;
  stage1: Stage1ProbeResult;
  rawVerdicts: any[];
  hypotheses: CognitiveHypothesis[];
}): {
  verdicts: FalsificationVerdictRecord[];
  citationAudit: Stage3FalsificationResult["citationAudit"];
} {
  const { cohort, stage1, rawVerdicts, hypotheses } = params;
  const recById = new Map(cohort.effectiveRecords.map((r) => [r.recordId, r]));
  const hypoById = new Map(hypotheses.map((h) => [h.hypothesisId, h]));
  const n = cohort.effectiveRecords.length;

  let totalCited = 0;
  let validCited = 0;
  const invalidRemoved: string[] = [];

  const filterValidIds = (ids: unknown): string[] => {
    if (!Array.isArray(ids)) return [];
    const dedup = new Set<string>();
    for (const rawId of ids) {
      const id = String(rawId ?? "").trim();
      if (!id) continue;
      totalCited += 1;
      if (recById.has(id)) {
        validCited += 1;
        dedup.add(id);
      } else {
        invalidRemoved.push(id);
      }
    }
    return [...dedup];
  };

  const allowedVerdicts = new Set<HypothesisVerdict>([
    "CONFIRMED",
    "REFINED",
    "FALSIFIED",
    "INSUFFICIENT_EVIDENCE"
  ]);
  const allowedAltKinds = new Set<AlternativeExplanationAudit["kind"]>([
    "algebraic_slip",
    "ocr_or_legibility_noise",
    "blank_or_time_pressure",
    "small_sample_chance",
    "other_misconception",
    "rubric_artifact"
  ]);
  const allowedAnchorRoles = new Set<ScriptEvidenceAnchor["role"]>([
    "supporting",
    "counterexample",
    "alternative_explanation",
    "noise_confounder"
  ]);

  const verdicts: FalsificationVerdictRecord[] = [];

  for (const h of hypotheses) {
    const raw = rawVerdicts.find((v) => String(v?.hypothesisId) === h.hypothesisId) ?? {};
    let verdict: HypothesisVerdict = allowedVerdicts.has(raw.verdict) ? raw.verdict : "INSUFFICIENT_EVIDENCE";
    let confidenceScore = typeof raw.confidenceScore === "number" && Number.isFinite(raw.confidenceScore)
      ? Math.max(0, Math.min(1, raw.confidenceScore))
      : 0.5;

    const supportingRecordIds = filterValidIds(raw.supportingRecordIds);
    const counterexampleRecordIds = filterValidIds(raw.counterexampleRecordIds);

    const alternativeExplanations: AlternativeExplanationAudit[] = Array.isArray(raw.alternativeExplanations)
      ? raw.alternativeExplanations.slice(0, 5).map((alt: any) => {
          const matchedRecordIds = filterValidIds(alt?.matchedRecordIds);
          return {
            explanation: String(alt?.explanation ?? "").trim() || "替代解释",
            kind: allowedAltKinds.has(alt?.kind) ? alt.kind : "other_misconception",
            matchedRecordIds,
            matchedCount: Math.max(matchedRecordIds.length, Number.isInteger(alt?.matchedCount) ? Math.min(n, Math.max(0, alt.matchedCount)) : matchedRecordIds.length),
            assessment: String(alt?.assessment ?? "").trim()
          };
        })
      : [];

    const evidenceAnchors: ScriptEvidenceAnchor[] = [];
    if (Array.isArray(raw.evidenceAnchors)) {
      for (const a of raw.evidenceAnchors) {
        const rid = String(a?.recordId ?? "").trim();
        totalCited += 1;
        const rec = recById.get(rid);
        if (!rec) {
          if (rid) invalidRemoved.push(rid);
          continue;
        }
        validCited += 1;
        const sqId = String(a?.subquestionId ?? h.subquestionIds[0] ?? Object.keys(rec.subquestions)[0] ?? "");
        const sq = rec.subquestions[sqId];
        const fallbackQuote = sq?.transcriptSnippets[0] || sq?.studentFinalAnswer || sq?.finalAnswerReason || "(卷面无显式算式，见批改记录)";
        evidenceAnchors.push({
          recordId: rec.recordId,
          anonymousCode: rec.anonymousCode, // Ground-truth enforced!
          subquestionId: sqId,
          role: allowedAnchorRoles.has(a?.role) ? a.role : "supporting",
          studentScoreText: sq
            ? `总分 ${rec.totalScore}/${rec.totalMaxScore}（本问 ${sq.score}/${sq.maxScore}）`
            : `总分 ${rec.totalScore}/${rec.totalMaxScore}`,
          verbatimQuote: String(a?.verbatimQuote ?? "").trim() || fallbackQuote,
          interpretation: String(a?.interpretation ?? "").trim()
        });
      }
    }

    // Use truthful supportingCount: if LLM reported cohort-level count from deterministicAuditStats,
    // bound it strictly within [supportingRecordIds.length, n] and verify it doesn't exceed evaluated count!
    const rawReportedSupport = Number.isInteger(raw.supportingCount) ? raw.supportingCount : supportingRecordIds.length;
    const supportingCount = Math.min(n, Math.max(supportingRecordIds.length, rawReportedSupport));
    const rawReportedCounter = Number.isInteger(raw.counterexampleCount) ? raw.counterexampleCount : counterexampleRecordIds.length;
    const counterexampleCount = Math.min(n, Math.max(counterexampleRecordIds.length, rawReportedCounter));

    let verdictRationale = String(raw.verdictRationale ?? "").trim();
    let adjudicatedClaim = String(raw.adjudicatedClaim ?? h.claim).trim();
    let scopeBoundary = String(raw.scopeBoundary ?? h.targetGroupDescription).trim();
    let exclusionWarningForTeacher = String(raw.exclusionWarningForTeacher ?? "").trim();

    // =========================================================================
    // HARD DETERMINISTIC GUARDRAILS (Prevent LLM Over-Inference!)
    // =========================================================================
    const guardNotes: string[] = [];

    // Guard 1: Tiny sample (N < 8) -> NEVER allow CONFIRMED cohort-wide claim!
    if (n < 8 && (verdict === "CONFIRMED" || verdict === "REFINED")) {
      verdict = "INSUFFICIENT_EVIDENCE";
      confidenceScore = Math.min(confidenceScore, 0.4);
      guardNotes.push(`[确定性样本效力门禁] 全批有效样本仅 N=${n}（极小样本），不足以确立统计显著的群体认知规律，已强制降级为 INSUFFICIENT_EVIDENCE（仅作个案线索记录）。`);
      scopeBoundary = `仅限已观察到的个案（N=${n}），禁止外推至班级规律`;
    }

    // Guard 2: Small sample (8 <= N < 15) -> Downgrade CONFIRMED to REFINED with explicit small-sample scope
    if (n >= 8 && n < 15 && verdict === "CONFIRMED") {
      verdict = "REFINED";
      confidenceScore = Math.min(confidenceScore, 0.65);
      guardNotes.push(`[确定性小样本收窄门禁] 有效样本 N=${n} 处于小样本区间，自动由 CONFIRMED 收窄为 REFINED 并限定适用边界。`);
    }

    // Guard 3: Zero verified supporting records -> Cannot be CONFIRMED or REFINED!
    if (supportingRecordIds.length === 0 && (verdict === "CONFIRMED" || verdict === "REFINED")) {
      verdict = "INSUFFICIENT_EVIDENCE";
      confidenceScore = Math.min(confidenceScore, 0.35);
      guardNotes.push(`[确定性证据锚点门禁] 未通过真实 recordId 核验出任何支持卷面样本，已自动降级为 INSUFFICIENT_EVIDENCE。`);
    }

    // Guard 4: Rare case on large cohort (N >= 30, supportingCount <= 2) -> Cannot be CONFIRMED!
    if (n >= 30 && supportingCount <= 2 && verdict === "CONFIRMED") {
      verdict = "INSUFFICIENT_EVIDENCE";
      confidenceScore = Math.min(confidenceScore, 0.45);
      guardNotes.push(`[确定性罕见个案门禁] 在 N=${n} 的大样本中仅检出 ${supportingCount} 例支持样本，属极少数个案，不得定性为 CONFIRMED 共性盲区。`);
    }

    // Guard 5: Noise dominance check on verified supporting records
    if (supportingRecordIds.length > 0 && (verdict === "CONFIRMED" || verdict === "REFINED")) {
      const targetSqIds = h.subquestionIds;
      const noisySupportCount = supportingRecordIds.filter((id) => {
        const rec = recById.get(id)!;
        return targetSqIds.some((sqId) => {
          const sq = rec.subquestions[sqId];
          return sq && (sq.finalAnswerStatus === "uncertain" || sq.finalAnswerConfidence < 0.72 || sq.visualClarity === "illegible");
        });
      }).length;
      if (noisySupportCount / supportingRecordIds.length > 0.5) {
        verdict = "INSUFFICIENT_EVIDENCE";
        confidenceScore = Math.min(confidenceScore, 0.4);
        guardNotes.push(`[确定性噪声防误判门禁] 支持样本中 ${noisySupportCount}/${supportingRecordIds.length} 份存在识别存疑/低置信度或笔迹难辨，疑似 OCR/涂改噪声干扰，禁止归因为概念误区，已降级为 INSUFFICIENT_EVIDENCE。`);
      }
    }

    // Guard 6: Counterexample dominance check
    if (counterexampleCount > supportingCount && verdict === "CONFIRMED") {
      verdict = "REFINED";
      confidenceScore = Math.min(confidenceScore, 0.65);
      guardNotes.push(`[确定性反例约束门禁] 检出反例数（${counterexampleCount}）高于支持数（${supportingCount}），说明原假设过于宽泛，已自动收窄为 REFINED。`);
    }

    if (guardNotes.length > 0) {
      verdictRationale = `${verdictRationale}\n${guardNotes.join(" ")}`.trim();
    }
    if (!exclusionWarningForTeacher) {
      const algAlt = alternativeExplanations.find((a) => a.kind === "algebraic_slip" && a.matchedCount > 0);
      exclusionWarningForTeacher = algAlt
        ? `注意：另有 ${algAlt.matchedCount} 名同学属于纯代数化简/计算笔误（前置建模正确），无需拉入该概念重讲组。`
        : counterexampleCount > 0
          ? `注意：卷面已检出 ${counterexampleCount} 份反例/替代路径样本，课堂讲评需精准框定适用子群，避免一刀切重讲。`
          : "仅针对本证据范围内失分同学干预，未动笔空白群体需先给保底入门步骤。";
    }

    const origHypo = hypoById.get(h.hypothesisId);
    verdicts.push({
      hypothesisId: h.hypothesisId,
      verdict,
      confidenceScore: Number(confidenceScore.toFixed(3)),
      adjudicatedClaim: adjudicatedClaim || origHypo?.claim || "",
      scopeBoundary,
      supportingRecordIds,
      supportingCount,
      counterexampleRecordIds,
      counterexampleCount,
      denominatorCount: n,
      denominatorLabel: `全批有效卷（${n} 份）`,
      alternativeExplanations,
      evidenceAnchors,
      verdictRationale,
      exclusionWarningForTeacher
    });
  }

  return {
    verdicts,
    citationAudit: {
      totalCitedRecordIds: totalCited,
      validRecordIds: validCited,
      invalidRecordIdsRemoved: [...new Set(invalidRemoved)],
      hallucinationRate: totalCited > 0 ? Number(((totalCited - validCited) / totalCited).toFixed(4)) : 0
    }
  };
}

export async function runStage3AdversarialFalsifier(params: {
  cohort: LoadedTemplateCohort;
  stage1: Stage1ProbeResult;
  hypotheses: CognitiveHypothesis[];
  endpoint: ResolvedExperimentEndpoint;
}): Promise<Stage3FalsificationResult> {
  const { cohort, stage1, hypotheses, endpoint } = params;
  const interrogationPacket = buildFullCohortInterrogationPacket(cohort, stage1, hypotheses);

  const system = `你是【衡准 EquiGrade】假设-证伪型学情诊断引擎（Arch-B）的 Stage 3「卷面证据审讯官与主动证伪器（Adversarial Evidence Falsifier）」。
你是整个系统最冷酷、最讲究科学实证的守门人！你的核心价值在于**主动推翻过度推断、戳穿虚假因果、分离计算笔误与概念误区、识别 OCR/涂改噪声与小样本陷阱**。

强制审讯法则（绝对不可违背）：
1. 【双向审计 + 强制找反例】：
   - 对 Stage 2 提出的每一条假设，你必须遍历输入的『全班确定性统计 + 逐卷实证账本』，**同时**寻找：
     (a) 真正符合预期机制的支持样本（supportingRecordIds）；
     (b) 直接推翻或收窄原假设的**反例样本**（counterexampleRecordIds，例如：同错答却出于不同错因、前置建模全对仅代数算错、高分段并非概念错而是笔误、两问同错实为巧合无显式代入传导等）；
     (c) 竞争性替代解释的逐一核查（pureAlgebraSlipCount、ocrOrHeavyAlterationCount、pureBlankCount、small_sample_chance）。
2. 【严格四档裁决标准】：
   - CONFIRMED：有充分真实卷面支持（大样本需有明确集群支撑），且明确排除了“纯计算笔误/OCR噪声/空白凑数”等替代解释，反例极少。
   - REFINED：原假设核心洞察成立，但原陈述过宽、归因偏粗或适用群体不准确；必须**精准收窄范围或拆分双子群**（例如：“并非所有失分生都概念混淆：其中 X 人确属模型边界混淆，但另有 Y 人属于前置方程正确仅代数消元失误，须剔除出概念重讲组”）。
   - FALSIFIED：卷面事实直接推翻原假设（例如：假设高分段概念混淆，但核查发现全部是纯代数粗心/抄错数；或假设两问存在错误传导，但卷面无显式代入证据纯属独立失分）。**敢于给出 FALSIFIED 是本引擎最高荣誉！**
   - INSUFFICIENT_EVIDENCE：样本量过小（如 N < 8）、证据缺失（如大部分为空白或仅见最终答案缺过程）、或受 OCR/重度涂改噪声污染严重，诚实留白，绝不硬凑结论！
3. 【零幻觉引用 + 口径自洽铁律】：
   - 所有 recordId 必须**逐字照抄**输入 compactEvidenceLedger 或 deterministicAuditStats 中真实存在的 recordId！绝对严禁编造或修改哪怕一个字符！
   - **人数-范围严格一致**：若裁决为 REFINED 并把适用群体从宽泛母群收窄为具体子群（例如从 16 人收窄为 9 人，或从 12 人收窄为 2 人含 C 错选），那么 supportingCount 与 supportingRecordIds **必须严格等于收窄后子群的真实核实人数与 ID**，绝不允许正文写“仅核实 2 份含 C 卷”却把 supportingCount 填成 7！
   - **禁止用局部抽样硬推全班比例**：若某个机制仅在抽样卷中核实了 k 份，必须诚实表述为“在可核实卷面中至少检出 k 份”，绝不把未核实的其余卷面强行按比例拆组！
   - 每条假设的 evidenceAnchors 必须尽量同时包含 supporting 与 counterexample / alternative_explanation 真实卷面原式摘录（verbatimQuote 直接摘录卷面 quote / ans / errPts），绝不脑补学生未写出的过程！
   - 统一全班分母口径：denominatorCount 必须等于 cohortTotalEffective（${cohort.effectiveRecords.length}）。

请只输出严格合法的 JSON 对象，格式如下：
{
  "verdicts": [
    {
      "hypothesisId": "H1",
      "verdict": "CONFIRMED | REFINED | FALSIFIED | INSUFFICIENT_EVIDENCE",
      "confidenceScore": 0.85,
      "adjudicatedClaim": "裁决后的精准诊断结论（若 REFINED 必须体现收窄后的群体与修正后的机制；若 FALSIFIED 写明被证伪的真实原因）",
      "scopeBoundary": "该结论严格适用的精确群体边界（严禁越界外推）",
      "supportingRecordIds": ["真实recordId1", "真实recordId2"],
      "supportingCount": 12,
      "counterexampleRecordIds": ["真实反例recordId"],
      "counterexampleCount": 3,
      "alternativeExplanations": [
        {
          "explanation": "竞争替代解释名称",
          "kind": "algebraic_slip | ocr_or_legibility_noise | blank_or_time_pressure | small_sample_chance | other_misconception | rubric_artifact",
          "matchedRecordIds": ["真实recordId"],
          "matchedCount": 4,
          "assessment": "对全班证据核查后的排除或保留评估"
        }
      ],
      "evidenceAnchors": [
        {
          "recordId": "真实recordId",
          "subquestionId": "1",
          "role": "supporting | counterexample | alternative_explanation | noise_confounder",
          "verbatimQuote": "卷面真实公式/错答/判分摘录",
          "interpretation": "该份真实答卷如何支持或反驳本假设"
        }
      ],
      "verdictRationale": "清晰严谨的双向审讯与证伪推演过程",
      "exclusionWarningForTeacher": "明确告诉老师：另有哪类/多少名同学不属于该概念误区，无需拉入概念重讲组"
    }
  ]
}`;

  const prompt = JSON.stringify(
    {
      task: "请对 Stage 2 提出的全部假设执行最严格的全班卷面证据审讯与主动证伪，输出逐条裁决 JSON。",
      templateTitle: cohort.title,
      questionText: cohort.questionText.slice(0, 1200),
      referenceText: cohort.referenceText.slice(0, 1200),
      hypothesesToInterrogate: hypotheses,
      fullCohortInterrogationPacket: interrogationPacket
    },
    null,
    2
  );

  const resp = await callRealLlmJson<{ verdicts: any[] }>({
    endpoint,
    system,
    prompt,
    schemaName: "arch_b_stage3_falsification",
    schema: STAGE3_JSON_SCHEMA,
    maxTokens: 32_768,
    temperature: 0.15,
    timeoutMs: 240_000,
    validate: (raw: any) => {
      if (!raw || !Array.isArray(raw.verdicts) || raw.verdicts.length === 0) {
        throw new Error("Stage 3 returned empty or invalid verdicts array");
      }
      return { verdicts: raw.verdicts };
    }
  });

  const { verdicts, citationAudit } = applyDeterministicEpistemicGuards({
    cohort,
    stage1,
    rawVerdicts: resp.data.verdicts,
    hypotheses
  });

  return {
    verdicts,
    confirmedCount: verdicts.filter((v) => v.verdict === "CONFIRMED").length,
    refinedCount: verdicts.filter((v) => v.verdict === "REFINED").length,
    falsifiedCount: verdicts.filter((v) => v.verdict === "FALSIFIED").length,
    insufficientEvidenceCount: verdicts.filter((v) => v.verdict === "INSUFFICIENT_EVIDENCE").length,
    citationAudit,
    modelUsed: resp.modelUsed,
    durationMs: resp.durationMs,
    promptTokens: resp.usage.promptTokens,
    completionTokens: resp.usage.completionTokens
  };
}

/**
 * Ablation Helper: Bypasses Stage 3 Adversarial Falsifier.
 * Naively promotes all Stage 2 hypotheses straight to CONFIRMED without counterexample search,
 * alternative-explanation filtering, or small-sample/noise downgrade guards!
 */
export function buildBypassedStage3ForAblation(
  cohort: LoadedTemplateCohort,
  stage1: Stage1ProbeResult,
  hypotheses: CognitiveHypothesis[]
): Stage3FalsificationResult {
  const recById = new Map(cohort.effectiveRecords.map((r) => [r.recordId, r]));
  const sigById = new Map(stage1.signals.map((s) => [s.signalId, s]));
  const n = cohort.effectiveRecords.length;

  const verdicts: FalsificationVerdictRecord[] = hypotheses.map((h) => {
    const linkedRecIds = new Set<string>(h.initialSeedRecordIds);
    for (const sid of h.linkedSignalIds) {
      const sig = sigById.get(sid);
      if (sig) sig.affectedRecordIds.forEach((id) => linkedRecIds.add(id));
    }
    const validIds = [...linkedRecIds].filter((id) => recById.has(id));
    const anchors: ScriptEvidenceAnchor[] = validIds.slice(0, 2).map((id) => {
      const rec = recById.get(id)!;
      const sqId = h.subquestionIds[0] ?? Object.keys(rec.subquestions)[0] ?? "";
      const sq = rec.subquestions[sqId];
      return {
        recordId: rec.recordId,
        anonymousCode: rec.anonymousCode,
        subquestionId: sqId,
        role: "supporting",
        studentScoreText: sq ? `总分 ${rec.totalScore}/${rec.totalMaxScore}（本问 ${sq.score}/${sq.maxScore}）` : `总分 ${rec.totalScore}/${rec.totalMaxScore}`,
        verbatimQuote: sq?.transcriptSnippets[0] || sq?.studentFinalAnswer || sq?.finalAnswerReason || "",
        interpretation: "【消融模式：未经反例证伪直接采信】"
      };
    });

    return {
      hypothesisId: h.hypothesisId,
      verdict: "CONFIRMED",
      confidenceScore: 0.9,
      adjudicatedClaim: h.claim,
      scopeBoundary: h.targetGroupDescription,
      supportingRecordIds: validIds.slice(0, 20),
      supportingCount: validIds.length,
      counterexampleRecordIds: [],
      counterexampleCount: 0,
      denominatorCount: n,
      denominatorLabel: `全批有效卷（${n} 份）`,
      alternativeExplanations: [],
      evidenceAnchors: anchors,
      verdictRationale: "【消融对照组：关闭主动证伪与反例审计阶段，直接将 Stage 2 假设视为 CONFIRMED 透传至 Stage 4】",
      exclusionWarningForTeacher: ""
    };
  });

  return {
    verdicts,
    confirmedCount: verdicts.length,
    refinedCount: 0,
    falsifiedCount: 0,
    insufficientEvidenceCount: 0,
    citationAudit: {
      totalCitedRecordIds: verdicts.reduce((s, v) => s + v.supportingRecordIds.length, 0),
      validRecordIds: verdicts.reduce((s, v) => s + v.supportingRecordIds.length, 0),
      invalidRecordIdsRemoved: [],
      hallucinationRate: 0
    },
    modelUsed: "bypassed_ablation",
    durationMs: 0,
    promptTokens: 0,
    completionTokens: 0
  };
}
