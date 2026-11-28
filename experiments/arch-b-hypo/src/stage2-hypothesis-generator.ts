import { callRealLlmJson, type ResolvedExperimentEndpoint } from "./llm-client.ts";
import { STAGE2_JSON_SCHEMA } from "./schemas.ts";
import type {
  CognitiveHypothesis,
  LoadedTemplateCohort,
  NormalizedStudentRecord,
  Stage1ProbeResult,
  Stage2HypothesisResult
} from "./types.ts";

function summarizeRecordForStage2(rec: NormalizedStudentRecord, focusSubqIds: string[]): Record<string, unknown> {
  const subs: Record<string, unknown> = {};
  for (const sqId of focusSubqIds) {
    const s = rec.subquestions[sqId];
    if (!s) continue;
    subs[sqId] = {
      score: `${s.score}/${s.maxScore}`,
      status: s.finalAnswerStatus,
      blank: s.isPureBlank,
      clarity: s.visualClarity,
      altered: s.hasStruckOutInk,
      studentFinalAnswer: s.studentFinalAnswer || "(无)",
      reason: s.finalAnswerReason.slice(0, 140),
      snippets: s.transcriptSnippets.slice(0, 3).map((t) => t.slice(0, 120)),
      failedPoints: s.decisions
        .filter((d) => d.status === "not_satisfied" || d.status === "not_present" || d.status === "unreadable")
        .slice(0, 4)
        .map((d) => ({
          pointId: d.pointId,
          status: d.status,
          quote: (d.evidenceQuote ?? "").slice(0, 80),
          reason: (d.reason ?? "").slice(0, 90)
        }))
    };
  }
  return {
    recordId: rec.recordId,
    anonymousCode: rec.anonymousCode,
    totalScore: `${rec.totalScore}/${rec.totalMaxScore}`,
    subquestions: subs
  };
}

export async function runStage2HypothesisGenerator(params: {
  cohort: LoadedTemplateCohort;
  stage1: Stage1ProbeResult;
  endpoint: ResolvedExperimentEndpoint;
  ablateAnomalySignals?: boolean;
  hypothesisBudget?: number;
}): Promise<Stage2HypothesisResult> {
  const { cohort, stage1, endpoint, ablateAnomalySignals = false, hypothesisBudget = 4 } = params;
  const recById = new Map(cohort.effectiveRecords.map((r) => [r.recordId, r]));
  const allSubqIds = cohort.subquestions.map((s) => s.id);

  // Sample concrete student scripts tied to top anomalies (or stratified random sample in ablation mode)
  const sampledIds = new Set<string>();
  const seedSamples: Array<Record<string, unknown>> = [];

  if (!ablateAnomalySignals && stage1.signals.length > 0) {
    for (const sig of stage1.signals.slice(0, 10)) {
      const picks = [...sig.affectedRecordIds.slice(0, 2), ...sig.contrastRecordIds.slice(0, 1)];
      for (const id of picks) {
        if (sampledIds.size >= 18) break;
        if (sampledIds.has(id)) continue;
        const rec = recById.get(id);
        if (!rec) continue;
        sampledIds.add(id);
        seedSamples.push(summarizeRecordForStage2(rec, sig.subquestionIds.length ? sig.subquestionIds : allSubqIds));
      }
    }
  } else {
    // Ablation mode: no anomaly prober — only simple stratified score samples (low/mid/high)
    const sorted = [...cohort.effectiveRecords].sort((a, b) => a.totalScore - b.totalScore);
    const step = Math.max(1, Math.floor(sorted.length / 12));
    for (let i = 0; i < sorted.length && seedSamples.length < 12; i += step) {
      const rec = sorted[i]!;
      sampledIds.add(rec.recordId);
      seedSamples.push(summarizeRecordForStage2(rec, allSubqIds));
    }
  }

  const maxHypo = cohort.effectiveRecords.length < 8
    ? Math.min(3, hypothesisBudget)
    : hypothesisBudget;

  const rubricDigest = cohort.subquestions.map((sq) => ({
    subquestionId: sq.id,
    title: sq.title,
    maxScore: sq.maxScore,
    referenceAnswers: sq.finalAnswers.map((f) => f.expression + (f.unit ? ` ${f.unit}` : "")),
    scorePoints: sq.scorePoints.map((p) => ({
      pointId: p.id,
      title: p.title,
      type: p.type,
      score: p.score,
      expected: p.expected
    }))
  }));

  // Deterministically build canonical anchored hypothesis slots:
  // 1) Guarantee coverage of EVERY major high-loss subquestion (>= 25% of total lost points);
  // 2) When a mirror same-score split (Group A vs Group B) exists, explicitly reserve paired coverage for BOTH subgroups!
  // 3) Fill remaining slots by sample-size-invariant Stage 1 signal priority.
  const anchoredSlots: Array<{ slotId: string; signalId: string; signalType: string; subquestionIds: string[]; title: string }> = [];
  if (!ablateAnomalySignals) {
    const usedCombo = new Set<string>();
    const coveredSubqs = new Set<string>();
    const pushSlot = (sig: Stage1ProbeResult["signals"][number], titleOverride?: string) => {
      if (anchoredSlots.length >= maxHypo) return;
      anchoredSlots.push({
        slotId: `SLOT-${anchoredSlots.length + 1}`,
        signalId: sig.signalId,
        signalType: sig.signalType,
        subquestionIds: sig.subquestionIds,
        title: titleOverride ?? sig.title
      });
      sig.subquestionIds.forEach((id) => coveredSubqs.add(id));
    };

    // Priority 0: If a strong narrow-band same-score mirror split covers >= 60% of the cohort (e.g. s03/s04),
    // explicitly allocate BOTH Subgroup A and Subgroup B slots so neither half is ever neglected!
    const mirrorSig = stage1.signals.find(
      (s) =>
        s.signalType === "same_score_divergent_profiles"
        && Number(s.metrics.bandSize ?? 0) >= stage1.dataQuality.sampleCount * 0.6
        && Number(s.metrics.groupACount ?? 0) >= 4
        && Number(s.metrics.groupBCount ?? 0) >= 4
    );
    if (mirrorSig) {
      pushSlot(
        mirrorSig,
        `【同分异因·子群A专属诊断】${String(mirrorSig.metrics.scoreBand)}子群A（${mirrorSig.metrics.groupACount}人：${String(mirrorSig.metrics.groupAProfile)}）的核心失分机制与专项突破`
      );
      pushSlot(
        mirrorSig,
        `【同分异因·子群B专属诊断】${String(mirrorSig.metrics.scoreBand)}子群B（${mirrorSig.metrics.groupBCount}人：${String(mirrorSig.metrics.groupBProfile)}）的核心失分机制与专项突破`
      );
      usedCombo.add(`same_score_divergent_profiles|${mirrorSig.subquestionIds.join(",")}|`);
    }

    // Priority 1: Ensure every major high-loss subquestion (>= 25% of total lost points) gets at least one primary slot!
    const totalMeanLoss = stage1.dataQuality.subquestionQuality.reduce(
      (sum, sq) => sum + Math.max(0, sq.maxScore - sq.meanScore),
      0
    );
    const majorSubqs = [...stage1.dataQuality.subquestionQuality]
      .filter((sq) => totalMeanLoss > 0 && Math.max(0, sq.maxScore - sq.meanScore) / totalMeanLoss >= 0.25)
      .sort((a, b) => (b.maxScore - b.meanScore) - (a.maxScore - a.meanScore));

    for (const sqQ of majorSubqs) {
      if (anchoredSlots.length >= maxHypo) break;
      if (coveredSubqs.has(sqQ.subquestionId)) continue;
      const bestForSq = stage1.signals.find(
        (s) => s.signalType !== "noise_confounder_alert" && s.subquestionIds.includes(sqQ.subquestionId)
      );
      if (bestForSq) {
        const comboKey = `${bestForSq.signalType}|${bestForSq.subquestionIds.join(",")}|${bestForSq.pointIds.join(",")}`;
        usedCombo.add(comboKey);
        pushSlot(bestForSq);
      }
    }

    // Priority 2: Fill remaining slots from highest-priority distinct Stage 1 signals
    for (const sig of stage1.signals) {
      if (anchoredSlots.length >= maxHypo) break;
      if (sig.signalType === "noise_confounder_alert") continue;
      const comboKey = `${sig.signalType}|${sig.subquestionIds.join(",")}|${sig.pointIds.join(",")}`;
      if (usedCombo.has(comboKey)) continue;
      const subqTypeKey = `${sig.signalType}|${sig.subquestionIds.join(",")}`;
      if (usedCombo.has(subqTypeKey) && anchoredSlots.length >= 2) continue;
      usedCombo.add(comboKey);
      usedCombo.add(subqTypeKey);
      pushSlot(sig);
    }
  }

  const signalsPayload = ablateAnomalySignals
    ? {
        note: "【消融对照组：无异常信号侦测器】仅提供基础均分与各小问得分率，未提供双峰/条件断崖/逆序失分/写满零分/同分异构等异常信号。",
        basicStats: {
          sampleCount: stage1.dataQuality.sampleCount,
          meanScore: stage1.dataQuality.meanScore,
          stdDev: stage1.dataQuality.stdDev,
          subquestions: stage1.dataQuality.subquestionQuality.map((s) => ({
            subquestionId: s.subquestionId,
            meanScore: s.meanScore,
            maxScore: s.maxScore,
            scoreRate: s.scoreRate,
            topWrongAnswers: s.topWrongAnswers.slice(0, 3).map((w) => ({ expression: w.expression, count: w.count }))
          }))
        }
      }
    : {
        dataQuality: stage1.dataQuality,
        canonicalHypothesisSlots: anchoredSlots,
        detectedAnomalies: stage1.signals.slice(0, 12).map((s) => ({
          signalId: s.signalId,
          signalType: s.signalType,
          severity: s.severity,
          subquestionIds: s.subquestionIds,
          pointIds: s.pointIds,
          title: s.title,
          statisticalSummary: s.statisticalSummary,
          metrics: s.metrics,
          affectedCount: s.affectedRecordIds.length,
          sampleAffectedIds: s.affectedRecordIds.slice(0, 5),
          sampleContrastIds: s.contrastRecordIds.slice(0, 3),
          confounderFlags: s.confounderFlags
        }))
      };

  const system = `你是【衡准 EquiGrade】假设-证伪型学情诊断引擎（Arch-B）的 Stage 2「深层认知假设生成器（Cognitive Hypothesis Generator）」。
你的职责不是写空泛的套话总结，而是像教育认知科学家一样，针对统计异常信号与真实答卷样本，提出一批**结构化、深层、可被全班真实卷面数据证伪（Falsifiable）**的认知诊断假设。

核心设计规范：
1. 【槽位锚定与稳定性铁律】：
   - 若输入包含 canonicalHypothesisSlots，请**严格按 SLOT-1, SLOT-2... 的顺序一一对应生成 H1, H2...**，确保每个核心统计异常槽位都得到稳定覆盖，不随意跳槽或遗漏首要结构断崖/同分异因/高频错答簇！
2. 【穿透平均分，直指隐性认知机制】：
   - 严禁提出“学生基础不牢”“计算粗心”“建模能力不足”等无法证伪的万能废话！
   - 每条假设必须明确锁定特定物理/学科概念边界、心智模型错位、子群分化或跨步断崖。
3. 【强制可证伪性（Falsifiability）】：
   - 每条假设必须同时给出：
     * expectedSupportingEvidence：若该假设为真，全班真实卷面上应该能观察到什么具体的公式/错答/步骤形态？
     * falsificationCriterion：什么具体的卷面观测事实一旦出现，就足以**推翻或收窄**该假设？
     * competingAlternativeExplanations：列出 2～3 个必须由 Stage 3 主动排查的竞争性替代解释（如：纯代数计算失误、识别/涂改噪声、空白弃答、小样本偶然波动、另一种不同物理误区）。
4. 【真实 ID 约束】：
   - linkedSignalIds 只能引用输入中真实存在的 signalId（无信号时填 []）。
   - initialSeedRecordIds 只能引用输入样本中真实存在的 recordId，绝不编造。
5. 【预算控制】：
   - 输出 ${anchoredSlots.length > 0 ? anchoredSlots.length : `3～${maxHypo}`} 条高信息量、彼此不重复的假设。
   - 若样本量极小（N < 10），仍可提出 2～3 条待审假设，但必须在 targetGroupDescription 中标注“个案线索待验”，交由 Stage 3 严格裁决。

请只输出严格合法的 JSON 对象，格式如下：
{
  "hypotheses": [
    {
      "hypothesisId": "H1",
      "linkedSignalIds": ["SIG-01"],
      "subquestionIds": ["1"],
      "targetGroupDescription": "具体目标群体描述（如：写对动量守恒却在木板加速度方程骤降的群体）",
      "category": "mental_model_confusion | subgroup_bifurcation | boundary_or_condition_omission | prerequisite_bridge_collapse | cross_question_propagation_vs_cooccurrence | high_scorer_blindspot | representation_or_symbol_swap | execution_or_algebra_bottleneck",
      "claim": "清晰、尖锐、可证伪的核心认知假设陈述",
      "proposedMentalModel": "学生脑中疑似运行的错误心智模型或伪规律",
      "expectedSupportingEvidence": "若假设为真，在全班卷面中预期观察到的具体公式/错答/步骤证据形态",
      "falsificationCriterion": "足以推翻或收窄本假设的具体反例判据",
      "competingAlternativeExplanations": ["替代解释1（如纯代数失误）", "替代解释2（如识别噪声/涂改）"],
      "initialSeedRecordIds": ["真实recordId"]
    }
  ]
}`;

  const prompt = JSON.stringify(
    {
      task: "基于以下真实题目、评分标准、统计异常探针结果与抽样真实答卷，生成可证伪的深层学情诊断假设列表。",
      templateTitle: cohort.title,
      questionType: cohort.questionType,
      totalScore: cohort.totalScore,
      questionText: cohort.questionText.slice(0, 1800),
      referenceText: cohort.referenceText.slice(0, 1800),
      rubric: rubricDigest,
      stage1Output: signalsPayload,
      sampledStudentScripts: seedSamples
    },
    null,
    2
  );

  const validRecordIds = new Set(cohort.effectiveRecords.map((r) => r.recordId));
  const validSignalIds = new Set(stage1.signals.map((s) => s.signalId));
  const validSubqIds = new Set(allSubqIds);

  const resp = await callRealLlmJson<{ hypotheses: CognitiveHypothesis[] }>({
    endpoint,
    system,
    prompt,
    schemaName: "arch_b_stage2_hypotheses",
    schema: STAGE2_JSON_SCHEMA,
    maxTokens: 32_768,
    temperature: 0.2,
    timeoutMs: 180_000,
    validate: (raw: any) => {
      if (!raw || !Array.isArray(raw.hypotheses) || raw.hypotheses.length === 0) {
        throw new Error("Stage 2 returned empty or invalid hypotheses array");
      }
      const allowedCats = new Set([
        "mental_model_confusion",
        "subgroup_bifurcation",
        "boundary_or_condition_omission",
        "prerequisite_bridge_collapse",
        "cross_question_propagation_vs_cooccurrence",
        "high_scorer_blindspot",
        "representation_or_symbol_swap",
        "execution_or_algebra_bottleneck"
      ]);
      const cleaned: CognitiveHypothesis[] = raw.hypotheses.slice(0, maxHypo).map((h: any, i: number) => ({
        hypothesisId: String(h.hypothesisId || `H${i + 1}`).trim(),
        linkedSignalIds: Array.isArray(h.linkedSignalIds)
          ? h.linkedSignalIds.map(String).filter((id: string) => validSignalIds.has(id))
          : [],
        subquestionIds: Array.isArray(h.subquestionIds) && h.subquestionIds.length > 0
          ? h.subquestionIds.map(String).filter((id: string) => validSubqIds.has(id))
          : allSubqIds.slice(0, 1),
        targetGroupDescription: String(h.targetGroupDescription || "全班失分群体").trim(),
        category: allowedCats.has(h.category) ? h.category : "mental_model_confusion",
        claim: String(h.claim || "").trim(),
        proposedMentalModel: String(h.proposedMentalModel || "").trim(),
        expectedSupportingEvidence: String(h.expectedSupportingEvidence || "").trim(),
        falsificationCriterion: String(h.falsificationCriterion || "").trim(),
        competingAlternativeExplanations: Array.isArray(h.competingAlternativeExplanations)
          ? h.competingAlternativeExplanations.map(String).filter(Boolean).slice(0, 4)
          : ["纯代数计算或笔误", "OCR/字迹涂改识别噪声"],
        initialSeedRecordIds: Array.isArray(h.initialSeedRecordIds)
          ? [...new Set(h.initialSeedRecordIds.map(String).filter((id: string) => validRecordIds.has(id)))]
          : []
      }));
      if (cleaned.some((h) => !h.claim || !h.falsificationCriterion)) {
        throw new Error("Stage 2 hypothesis missing claim or falsificationCriterion");
      }
      return { hypotheses: cleaned };
    }
  });

  return {
    hypotheses: resp.data.hypotheses,
    modelUsed: resp.modelUsed,
    durationMs: resp.durationMs,
    promptTokens: resp.usage.promptTokens,
    completionTokens: resp.usage.completionTokens
  };
}
