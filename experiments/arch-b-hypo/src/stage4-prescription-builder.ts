import { callRealLlmJson, type ResolvedExperimentEndpoint } from "./llm-client.ts";
import { STAGE4_JSON_SCHEMA } from "./schemas.ts";
import type {
  CognitiveHypothesis,
  LoadedTemplateCohort,
  MentalModelShiftPrescription,
  Stage1ProbeResult,
  Stage3FalsificationResult,
  Stage4PrescriptionResult
} from "./types.ts";

export async function runStage4PrescriptionBuilder(params: {
  cohort: LoadedTemplateCohort;
  stage1: Stage1ProbeResult;
  hypotheses: CognitiveHypothesis[];
  stage3: Stage3FalsificationResult;
  endpoint: ResolvedExperimentEndpoint;
  ablationNoFalsifier?: boolean;
}): Promise<Stage4PrescriptionResult> {
  const { cohort, stage1, hypotheses, stage3, endpoint, ablationNoFalsifier = false } = params;
  const recById = new Map(cohort.effectiveRecords.map((r) => [r.recordId, r]));
  const hypoById = new Map(hypotheses.map((h) => [h.hypothesisId, h]));

  const survivingVerdicts = stage3.verdicts.filter(
    (v) => v.verdict === "CONFIRMED" || v.verdict === "REFINED"
  );
  const rejectedVerdicts = stage3.verdicts.filter(
    (v) => v.verdict === "FALSIFIED" || v.verdict === "INSUFFICIENT_EVIDENCE"
  );

  // Pick a real exemplar / contrast script per subquestion WITH PROCESS DERIVATION (not bare final answer!)
  const exemplarBySubq: Record<string, { recordId: string; anonymousCode: string; quote: string; scoreText: string }> = {};
  for (const sq of cohort.subquestions) {
    const pickBestSnippet = (snippets: string[], fallback: string) => {
      const proc = snippets.filter((t) => t.length >= 12 && /[=+\-*/\\]|因为|解|由/.test(t));
      if (proc.length > 0) return proc.slice(0, 2).join("；").slice(0, 160);
      return snippets.slice(0, 2).join("；").slice(0, 160) || fallback;
    };
    const fullRec = cohort.effectiveRecords.find((r) => {
      const s = r.subquestions[sq.id];
      return s && s.finalAnswerStatus === "correct" && s.transcriptSnippets.some((t) => t.length >= 14);
    }) ?? cohort.effectiveRecords.find((r) => {
      const s = r.subquestions[sq.id];
      return s && s.finalAnswerStatus === "correct" && s.transcriptSnippets.length > 0;
    }) ?? cohort.effectiveRecords.find((r) => r.subquestions[sq.id]?.finalAnswerStatus === "correct");
    if (fullRec) {
      const s = fullRec.subquestions[sq.id]!;
      exemplarBySubq[sq.id] = {
        recordId: fullRec.recordId,
        anonymousCode: fullRec.anonymousCode,
        quote: pickBestSnippet(s.transcriptSnippets, s.studentFinalAnswer || "规范满分作答"),
        scoreText: `总分 ${fullRec.totalScore}/${fullRec.totalMaxScore}（本问满分 ${s.score}/${s.maxScore}）`
      };
    }
  }

  // Handle pure-abstention case (e.g. tiny sample N=4 where EVERY hypothesis was withheld as INSUFFICIENT_EVIDENCE!)
  if (survivingVerdicts.length === 0) {
    const dataQualityCaveats: string[] = [];
    if (!stage1.dataQuality.canGeneralizeCohortWide) {
      dataQualityCaveats.push(`当前有效样本量仅 N=${stage1.dataQuality.sampleCount}（${stage1.dataQuality.powerTier}），统计效力不足，严禁做全班普遍性学情推断。`);
    }
    if (stage1.dataQuality.overallUnreadableOrUncertainRate >= 0.08) {
      dataQualityCaveats.push(`全批识别存疑/字迹难辨率达 ${(stage1.dataQuality.overallUnreadableOrUncertainRate * 100).toFixed(1)}%，需先完成人工复核再下教学结论。`);
    }
    return {
      executiveSummary: `本次诊断共审查 ${cohort.effectiveRecords.length} 份有效答卷（均分 ${stage1.dataQuality.meanScore}/${cohort.totalScore}）。经 Stage 3 主动证伪与样本效力门禁审查，全部 ${stage3.verdicts.length} 条初始假设均被判定为证据不足或已被证伪，因此本报告选择**诚实留白、不生成过度推断的班级重讲处方**，仅保留客观个案观察记录与后续补采建议。`,
      sampleScopeStatement: `全批有效卷 N=${cohort.effectiveRecords.length}，统计效力等级：${stage1.dataQuality.powerTier}，不满足班级普遍规律外推门槛。`,
      dataQualityCaveats,
      prescriptions: [],
      rejectedOrWithheldHypothesesSummary: rejectedVerdicts.map((v) => ({
        hypothesisId: v.hypothesisId,
        originalClaim: hypoById.get(v.hypothesisId)?.claim ?? v.adjudicatedClaim,
        verdict: v.verdict as "FALSIFIED" | "INSUFFICIENT_EVIDENCE",
        whyRejected: v.verdictRationale
      })),
      lecturePacingPlan: [
        {
          stepOrder: 1,
          minutes: 3,
          segmentTitle: "个案卷面核对与样本补充（禁止全班泛化讲评）",
          targetSubgroup: `已批改的 ${cohort.effectiveRecords.length} 名个案`,
          priority: "brief",
          classroomAction: "仅对已批改个案做 1 对 1 卷面反馈；待班级完整批次（≥15 份）批改完成后重新触发全班共性诊断。",
          linkedPrescriptionIds: []
        }
      ],
      modelUsed: "deterministic_abstention_guard",
      durationMs: 0,
      promptTokens: 0,
      completionTokens: 0
    };
  }

  const system = `你是【衡准 EquiGrade】假设-证伪型学情诊断引擎（Arch-B）的 Stage 4「认知跃迁模型与课堂讲评处方生成器（Mental-Model Shift & Classroom Prescription）」。
你只被允许基于 Stage 3 经受住反例拷打并存活下来的高置信度结论（CONFIRMED / REFINED）构建课堂讲评方案；绝不可复活任何已被 FALSIFIED 或 INSUFFICIENT_EVIDENCE 淘汰的假设！

核心教研交付规范：
1. 【一线教师极高信息密度语感】：
   - 直接写给 15 分钟后即将走进教室的高中物理/学科老师看；学生统一称「该生」「这部分同学」，绝不出现“它”、英文枚举词（严禁在正文写 remedial_floor / core_concept_fix / CONFIRMED / OCR / Stage 等）或机器审计词（严禁写“账本”“种子个案”“统计名单”“复核账本”“门禁”）。
   - 所有数学/物理符号、上下标、分式与根式用成对 $...$ 包裹（boardContrastLatex 仅写纯 LaTeX 公式，汉字用 \\text{...} 包裹，多行用 \\\\[4pt] 连接，不外包 $$）。
2. 【认知冲突触发 + 同问同步骤严格对齐（严禁错位对比）】：
   - 每条处方必须构建「学生当前错误心智模型 → 真实匿名卷面对比触发认知冲突 → 正确建模路径 → 分层变式微训练」闭环。
   - **同问同步骤强制对齐**：faultyRecordId 与 contrastRecordId 必须来自**同一个小问**，且 faultyScriptQuote 与 contrastScriptQuote 必须是两份卷面在**同一个解题步骤/空位上发生首个分叉的原式**！严禁拿第(1)问选项对比第(2)问数值，严禁拿错卷中间式对比正卷无关小问的终答！
   - title 必须严格对应 adjudicatedClaim 裁决后的主体人数与机制（绝不能对一个 7 人的发现起一个只覆盖 2 人的偏题标题！）。
3. 【物理/数学自洽性强制自检（零硬伤红线）】：
   - 在输出 conflictQuestionForClass、boardContrastLatex 与 tieredMicroDrills 前，必须逐条做四项物理数学核验：
     (a) **物理前提严禁违背常识**：如斜抛/平抛最高点竖直分速度必为 $v_y=0$（严禁写出“最高点 $v_y=2\\sqrt{3}$”类反常识题设！）；变式题目标若是“让学生求半径 $r$ 或求某点速度 $v_C$”，**严禁在题干中直接把待求量 $R$ 或 $v_C$ 当已知条件给出来**！
     (b) **每道变式题算术与分数必须分步验算**：凡含分数平方、通分、能量差或根式数值（如 $\\frac{1}{2}(7m)(\\frac{23}{49}v_0)^2 = \\frac{529}{686}mv_0^2$），必须先核对分子分母运算 100% 准确无误，绝不出现心算算错！
     (c) **判据鉴别力检验**：凡用“量纲检验”“极端值检验（如令 $\\mu\\to 0$）”反驳错式时，必须先验算**错式确实通不过而正式能通过**！若错式与正式仅差无量纲系数（如 $\\sqrt{3\\mu_0 g x_0}$ 与 $\\sqrt{\\mu_0 g x_0}$），**严禁**拿量纲或 $\\mu_0\\to 0$ 当鉴别追问，必须改用能量耗散单调性判据（$v_B < v_0=\\sqrt{2\\mu_0 g x_0}$）！
     (d) **临界前提与单位方向完整**：写出 $Q=fL$ 时必须写明“恰好不滑离右端即相对位移等于板长 $L$”；涉及 cm→m 换算须核对 $10^{-2}$ / $10^{-1}$ 方向无误。
4. 【纯净教师语感 + 零工程黑话 + 精准分流】：
   - 正文中严禁出现任何 8 位以上十六进制哈希、UUID、英文统计字段名（如 pureAlgebraSlipCount、errPts、powerTier）、或机器审校口吻（严禁写“原假设”“核查约3份：保留：”“统计账本”）；统一使用自然的一线物理教师口吻（如“样本 #011”“另有 3 名同学……”）。
   - 对照卷 B（contrastScriptQuote）在解答大题中必须优先摘录**关键推导过程方程**而非孤立的最终结果数值，确保与课堂追问一一呼应！
   - currentFaultyMentalModel、targetMentalModel、counterexampleAndExclusionNote 三块分工明确，严禁彼此复读！
   - lecturePacingPlan 必须覆盖全部核心高失分小问（若存在同分异因 A/B 双子群，必须同时安排 A 组与 B 组的讲评与分层练习），第 1 步锚定 canonicalLecturePriorityOrder 首位，且严禁出现模板兜底废话！

请只输出严格合法的 JSON 对象，格式如下：
{
  "executiveSummary": "2～4 句直击本质的全局诊断总览（严格引用锁定人数、均分与核心已证实发现，严禁篡改数字）",
  "sampleScopeStatement": "明确交代全班有效样本口径、分母边界与统计效力",
  "dataQualityCaveats": ["如有 OCR 存疑、重度涂改或小样本限制，客观列出；无则 []"],
  "prescriptions": [
    {
      "prescriptionId": "RX-01",
      "sourceHypothesisId": "H1",
      "verdict": "CONFIRMED | REFINED",
      "subquestionIds": ["1"],
      "title": "精准切中认知误区的处方标题（12～24字）",
      "currentFaultyMentalModel": "学生当前运行的错误心智模型",
      "targetMentalModel": "需要建构的正确物理/学科心智模型",
      "cognitiveConflictDemo": {
        "setupPrompt": "课堂投屏两份匿名卷面前的导入语（1～2句）",
        "faultyScriptQuote": "来自真实错卷的卷面原式/作答",
        "faultyRecordId": "真实recordId",
        "contrastScriptQuote": "来自真实反例/满分对照卷的卷面原式",
        "contrastRecordId": "真实recordId",
        "conflictQuestionForClass": "站在黑板前直接抛给全班的尖锐认知冲突追问（优先极端反例/量纲检验/双式对撞）",
        "boardContrastLatex": "纯 LaTeX 正误对照板书式"
      },
      "correctModelingPath": ["步骤1：...", "步骤2：...", "步骤3：..."],
      "counterexampleAndExclusionNote": "基于 Stage 3 反例审计的精准排除提示（告知老师另有 N 人属纯计算失误/其他原因，勿拉入概念重讲组）",
      "tieredMicroDrills": [
        {
          "tier": "remedial_floor",
          "targetSubgroup": "基础薄弱/空白保底层",
          "problemLatex": "5 分钟保底微练题干",
          "expectedAnswerLatex": "参考答案",
          "diagnosticCheck": "判断过关的关键标志"
        },
        {
          "tier": "core_concept_fix",
          "targetSubgroup": "本次暴露的核心概念误区群体",
          "problemLatex": "直击错误心智模型的同构变式题",
          "expectedAnswerLatex": "参考答案",
          "diagnosticCheck": "验证错误心智模型是否已被纠正的检验点"
        }
      ]
    }
  ],
  "lecturePacingPlan": [
    {
      "stepOrder": 1,
      "minutes": 5,
      "segmentTitle": "讲评环节标题",
      "targetSubgroup": "主要面向群体",
      "priority": "critical | moderate | brief",
      "classroomAction": "黑板动作与课堂推进策略",
      "linkedPrescriptionIds": ["RX-01"]
    }
  ]
}`;

  const survivingPayload = survivingVerdicts.map((v) => ({
    ...v,
    originalHypothesis: hypoById.get(v.hypothesisId)
  }));

  // Deterministic canonical lecture priority order (by subquestion lost-point burden, then supportingCount)
  // Guarantees high D5 split-half stability on openingEntryPoint & lectureSteps ordering!
  const subqLossById = new Map(
    stage1.dataQuality.subquestionQuality.map((s) => [s.subquestionId, Math.max(0, s.maxScore - s.meanScore)])
  );
  const canonicalLecturePriorityOrder = [...survivingVerdicts]
    .sort((a, b) => {
      const sqA = hypoById.get(a.hypothesisId)?.subquestionIds[0] ?? "";
      const sqB = hypoById.get(b.hypothesisId)?.subquestionIds[0] ?? "";
      const lossDiff = (subqLossById.get(sqB) ?? 0) - (subqLossById.get(sqA) ?? 0);
      if (Math.abs(lossDiff) > 0.25) return lossDiff > 0 ? 1 : -1;
      const cntDiff = b.supportingCount - a.supportingCount;
      if (cntDiff !== 0) return cntDiff;
      return a.hypothesisId.localeCompare(b.hypothesisId);
    })
    .map((v, idx) => ({
      rank: idx + 1,
      hypothesisId: v.hypothesisId,
      subquestionIds: hypoById.get(v.hypothesisId)?.subquestionIds ?? [],
      supportingCount: v.supportingCount,
      adjudicatedClaim: v.adjudicatedClaim.slice(0, 90)
    }));

  const prompt = JSON.stringify(
    {
      task: ablationNoFalsifier
        ? "【消融模式：无证伪阶段】基于以下未经反例审查的假设列表生成课堂讲评方案。"
        : "仅基于以下通过 Stage 3 主动证伪审计的 CONFIRMED / REFINED 高置信度结论，生成认知跃迁课堂讲评方案。请严格执行物理自洽性验算与同问同步骤对比对齐。",
      templateTitle: cohort.title,
      questionType: cohort.questionType,
      totalScore: cohort.totalScore,
      questionText: cohort.questionText.slice(0, 1500),
      referenceText: cohort.referenceText.slice(0, 1500),
      dataQuality: stage1.dataQuality,
      canonicalLecturePriorityOrder,
      survivingVerdicts: survivingPayload,
      exemplarScriptsBySubq: exemplarBySubq
    },
    null,
    2
  );

  const verdictByHypoId = new Map(survivingVerdicts.map((v) => [v.hypothesisId, v]));

  const resp = await callRealLlmJson<{
    executiveSummary: string;
    sampleScopeStatement: string;
    dataQualityCaveats: string[];
    prescriptions: any[];
    lecturePacingPlan: any[];
  }>({
    endpoint,
    system,
    prompt,
    schemaName: "arch_b_stage4_prescription",
    schema: STAGE4_JSON_SCHEMA,
    maxTokens: 32_768,
    temperature: 0.2,
    timeoutMs: 240_000,
    validate: (raw: any) => {
      if (!raw || typeof raw.executiveSummary !== "string" || !Array.isArray(raw.prescriptions)) {
        throw new Error("Stage 4 returned invalid prescription JSON");
      }
      return raw;
    }
  });

  // Deterministic hydration & ground-truth recordId binding for every prescription!
  const hydratedPrescriptions: MentalModelShiftPrescription[] = resp.data.prescriptions
    .map((p: any, idx: number): MentalModelShiftPrescription | null => {
      const srcId = String(p.sourceHypothesisId ?? survivingVerdicts[idx]?.hypothesisId ?? "").trim();
      const v = verdictByHypoId.get(srcId) ?? survivingVerdicts[idx];
      if (!v) return null;
      const origH = hypoById.get(v.hypothesisId);
      const subqIds = origH?.subquestionIds?.length ? origH.subquestionIds : cohort.subquestions.map((s) => s.id).slice(0, 1);

      const rawFaultyId = String(p.cognitiveConflictDemo?.faultyRecordId ?? "").trim();
      const faultyRec = recById.get(rawFaultyId)
        ?? (v.supportingRecordIds[0] ? recById.get(v.supportingRecordIds[0]) : undefined)
        ?? cohort.effectiveRecords[0]!;

      const rawContrastId = String(p.cognitiveConflictDemo?.contrastRecordId ?? "").trim();
      const fallbackExemplarId = exemplarBySubq[subqIds[0]!]?.recordId;
      const contrastRec = recById.get(rawContrastId)
        ?? (v.counterexampleRecordIds[0] ? recById.get(v.counterexampleRecordIds[0]) : undefined)
        ?? (fallbackExemplarId ? recById.get(fallbackExemplarId) : undefined)
        ?? faultyRec;

      const allowedTiers = new Set(["remedial_floor", "core_concept_fix", "transfer_challenge"]);

      return {
        prescriptionId: String(p.prescriptionId || `RX-${String(idx + 1).padStart(2, "0")}`).trim(),
        sourceHypothesisId: v.hypothesisId,
        verdict: v.verdict as "CONFIRMED" | "REFINED",
        subquestionIds: subqIds,
        title: String(p.title || v.adjudicatedClaim.slice(0, 24)).trim(),
        affectedCount: v.supportingCount,
        denominatorCount: v.denominatorCount,
        affectedRecordIds: v.supportingRecordIds,
        affectedAnonymousCodes: v.supportingRecordIds
          .map((id) => recById.get(id)?.anonymousCode)
          .filter((c): c is string => Boolean(c)),
        currentFaultyMentalModel: String(p.currentFaultyMentalModel || origH?.proposedMentalModel || "").trim(),
        targetMentalModel: String(p.targetMentalModel || "").trim(),
        cognitiveConflictDemo: {
          setupPrompt: String(p.cognitiveConflictDemo?.setupPrompt || "").trim(),
          faultyScriptQuote: String(p.cognitiveConflictDemo?.faultyScriptQuote || v.evidenceAnchors[0]?.verbatimQuote || "").trim(),
          faultyAnonymousCode: faultyRec.anonymousCode,
          faultyRecordId: faultyRec.recordId,
          contrastScriptQuote: String(p.cognitiveConflictDemo?.contrastScriptQuote || exemplarBySubq[subqIds[0]!]?.quote || "").trim(),
          contrastAnonymousCode: contrastRec.anonymousCode,
          contrastRecordId: contrastRec.recordId,
          conflictQuestionForClass: String(p.cognitiveConflictDemo?.conflictQuestionForClass || "").trim(),
          boardContrastLatex: String(p.cognitiveConflictDemo?.boardContrastLatex || "").trim()
        },
        correctModelingPath: Array.isArray(p.correctModelingPath)
          ? p.correctModelingPath.map(String).filter(Boolean)
          : [],
        counterexampleAndExclusionNote: String(p.counterexampleAndExclusionNote || v.exclusionWarningForTeacher || "").trim(),
        tieredMicroDrills: Array.isArray(p.tieredMicroDrills)
          ? p.tieredMicroDrills.slice(0, 3).map((d: any) => ({
              tier: (allowedTiers.has(d?.tier) ? d.tier : "core_concept_fix") as "remedial_floor" | "core_concept_fix" | "transfer_challenge",
              targetSubgroup: String(d?.targetSubgroup || "").trim(),
              problemLatex: String(d?.problemLatex || "").trim(),
              expectedAnswerLatex: String(d?.expectedAnswerLatex || "").trim(),
              diagnosticCheck: String(d?.diagnosticCheck || "").trim()
            }))
          : []
      };
    })
    .filter((x): x is MentalModelShiftPrescription => Boolean(x));

  const lecturePacingPlan = Array.isArray(resp.data.lecturePacingPlan)
    ? resp.data.lecturePacingPlan.slice(0, 6).map((s: any, idx: number) => ({
        stepOrder: Number.isInteger(s?.stepOrder) ? s.stepOrder : idx + 1,
        minutes: typeof s?.minutes === "number" && Number.isFinite(s.minutes) ? s.minutes : 5,
        segmentTitle: String(s?.segmentTitle || `环节 ${idx + 1}`).trim(),
        targetSubgroup: String(s?.targetSubgroup || "全班").trim(),
        priority: (["critical", "moderate", "brief"].includes(s?.priority) ? s.priority : "moderate") as "critical" | "moderate" | "brief",
        classroomAction: String(s?.classroomAction || "").trim(),
        linkedPrescriptionIds: Array.isArray(s?.linkedPrescriptionIds) ? s.linkedPrescriptionIds.map(String) : []
      }))
    : [];

  return {
    executiveSummary: resp.data.executiveSummary.trim(),
    sampleScopeStatement: String(resp.data.sampleScopeStatement || `全批有效卷 N=${cohort.effectiveRecords.length}`).trim(),
    dataQualityCaveats: Array.isArray(resp.data.dataQualityCaveats)
      ? resp.data.dataQualityCaveats.map(String).filter(Boolean)
      : [],
    prescriptions: hydratedPrescriptions,
    rejectedOrWithheldHypothesesSummary: rejectedVerdicts.map((v) => ({
      hypothesisId: v.hypothesisId,
      originalClaim: hypoById.get(v.hypothesisId)?.claim ?? v.adjudicatedClaim,
      verdict: v.verdict as "FALSIFIED" | "INSUFFICIENT_EVIDENCE",
      whyRejected: v.verdictRationale
    })),
    lecturePacingPlan,
    modelUsed: resp.modelUsed,
    durationMs: resp.durationMs,
    promptTokens: resp.usage.promptTokens,
    completionTokens: resp.usage.completionTokens
  };
}
