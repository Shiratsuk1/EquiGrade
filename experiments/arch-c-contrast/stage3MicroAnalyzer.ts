import { z } from "zod";
import type { ModelConfigInput, TeacherReasoningEffort } from "../../shared/types.js";
import { callStructured } from "../../server/modelClient.js";
import type {
  BackProjectionPredicate,
  ContrastiveMicroDiagnosis,
  ContrastivePair,
  ModelCallTelemetry,
  ScriptFingerprint,
  Stage1CohortFingerprintResult
} from "./types.js";

const microDiagnosisResponseSchema = z.strictObject({
  abstained: z.boolean(),
  abstentionReason: z.string(),
  evidenceSufficiency: z.enum(["sufficient", "partial_noisy", "insufficient"]),
  divergenceSubquestionId: z.string(),
  divergenceStepKey: z.string(),
  divergenceStepLabel: z.string(),
  anchorVisibleEvidence: z.array(z.string()).max(6),
  contrastVisibleEvidence: z.array(z.string()).max(6),
  divergenceMechanism: z.string(),
  divergenceNature: z.enum([
    "surface_execution_slip",
    "deep_mental_model_gap",
    "strategy_route_difference",
    "incomplete_or_abandoned",
    "evidence_ambiguous"
  ]),
  surfaceVsDeepExplanation: z.string(),
  cognitiveThresholdOrTrap: z.string(),
  backProjectionPredicate: z.strictObject({
    targetSubquestionIds: z.array(z.string()).max(4),
    requiredFailedSteps: z.array(z.string()).max(4),
    requiredSatisfiedSteps: z.array(z.string()).max(4),
    observedWrongPatterns: z.array(z.string()).max(6),
    requireAttemptedNotBlank: z.boolean(),
    predicateSummary: z.string()
  }),
  classroomSideBySide: z.strictObject({
    projectionTitle: z.string(),
    anchorDisplayLabel: z.string(),
    contrastDisplayLabel: z.string(),
    guidingQuestions: z.array(z.string()).min(1).max(4),
    boardContrastLatex: z.string()
  }),
  scopeCaveat: z.string()
});

function toDraft7JsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  return rest;
}

function summarizeScriptForContrast(
  fp: ScriptFingerprint,
  stage1: Stage1CohortFingerprintResult,
  focusSubquestionId?: string
) {
  const relevantSubqIds = focusSubquestionId
    ? [focusSubquestionId]
    : Object.keys(fp.subquestions);

  const subquestionSummaries = relevantSubqIds
    .map((sqId) => {
      const sq = fp.subquestions[sqId];
      if (!sq) return null;
      const steps = stage1.stepSchema
        .filter((d) => d.subquestionId === sqId)
        .map((d) => {
          const status = fp.stepStatusVector[d.index] ?? "not_evaluated";
          const awarded = fp.stepAwardedScores[d.index] ?? 0;
          const bp = fp.firstBreakPoints.find((b) => b.stepKey === d.stepKey);
          return {
            stepKey: d.stepKey,
            pointTitle: d.pointTitle,
            pointType: d.pointType,
            expected: d.expected,
            status,
            score: `${awarded}/${d.maxScore}`,
            ...(bp?.studentQuote ? { studentQuote: bp.studentQuote } : {}),
            ...(bp?.gradingReason ? { gradingReason: bp.gradingReason } : {})
          };
        });
      const verbatimQuotes = (fp.verbatimQuotesBySubq[sqId] ?? []).slice(0, 8);
      const lineIds = new Set(fp.subquestionEvidenceLineIds[sqId] ?? []);
      const lines = fp.evidenceLines
        .filter((l) => lineIds.size === 0 || lineIds.has(l.lineId) || l.subquestionId === sqId)
        .slice(0, 12)
        .map((l) => ({ lineId: l.lineId, status: l.status, text: l.text }));

      return {
        subquestionId: sqId,
        title: sq.title,
        score: `${sq.score}/${sq.maxScore}`,
        finalAnswerStatus: sq.finalAnswerStatus,
        studentFinalAnswer: sq.studentFinalAnswer || "(未写出最终答案)",
        finalAnswerReason: sq.finalAnswerReason,
        isBlank: sq.isBlank,
        isAlteredToWrong: sq.isAlteredToWrong,
        isNoisyOrUnreadable: sq.isNoisyOrUnreadable,
        steps,
        verbatimQuotes,
        visibleLines: lines
      };
    })
    .filter(Boolean);

  return {
    anonymousCode: fp.anonymousCode,
    totalScore: `${fp.totalScore}/${fp.maxScore}`,
    evidenceQuality: fp.evidenceQuality,
    noisyEvidenceFlags: fp.noisyEvidenceFlags,
    ocrUncertaintyRate: fp.completeness.ocrUncertaintyRate,
    strategyTags: fp.strategyTags,
    subquestions: subquestionSummaries,
    allVisibleLinesFallback:
      subquestionSummaries.every((s) => !s || s.visibleLines.length === 0)
        ? fp.evidenceLines.slice(0, 14).map((l) => ({ lineId: l.lineId, status: l.status, text: l.text }))
        : undefined
  };
}

function shouldPreAbstain(
  pair: ContrastivePair,
  anchorFp: ScriptFingerprint,
  contrastFp: ScriptFingerprint,
  stage1: Stage1CohortFingerprintResult
): string | null {
  const divergentIndices = pair.selectionMetrics.divergentStepKeys
    .map((k) => stage1.stepSchema.findIndex((s) => s.stepKey === k))
    .filter((i) => i >= 0);

  const allDivergentUnreadable =
    divergentIndices.length > 0 &&
    divergentIndices.every((idx) => {
      const stC = contrastFp.stepStatusVector[idx];
      const stA = anchorFp.stepStatusVector[idx];
      return (
        stC === "unreadable" ||
        stC === "insufficient_evidence" ||
        stA === "unreadable" ||
        stA === "insufficient_evidence"
      );
    });

  const contrastHasNoText = contrastFp.verbatimQuotesAll.length === 0;

  if ((pair.pairEvidenceQuality === "low" || contrastFp.isNoisyOrIncomplete) && (allDivergentUnreadable || contrastHasNoText)) {
    return `证据守卫触发弃权：对照卷关键分叉处字迹难辨或缺少有效转录原文（${contrastFp.noisyEvidenceFlags.join("；") || "卷面证据缺失"}），无法判断真实错因，严禁猜测。`;
  }
  return null;
}

function normalizeStepKeyList(
  rawList: readonly string[],
  validStepKeys: ReadonlySet<string>,
  pointIdToStepKey: ReadonlyMap<string, string[]>,
  fallbackSubqIds: readonly string[],
  notes: string[]
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (validStepKeys.has(trimmed)) {
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
      continue;
    }
    const candidates = pointIdToStepKey.get(trimmed);
    if (candidates && candidates.length === 1) {
      const resolved = candidates[0]!;
      if (!seen.has(resolved)) {
        seen.add(resolved);
        out.push(resolved);
      }
      continue;
    }
    if (candidates && candidates.length > 1) {
      const preferred = candidates.find((c) => fallbackSubqIds.some((sq) => c.startsWith(`${sq}::`))) ?? candidates[0]!;
      if (!seen.has(preferred)) {
        seen.add(preferred);
        out.push(preferred);
      }
      continue;
    }
    notes.push(`已剔除不在评分标准中的步骤键 "${trimmed}"`);
  }
  return out;
}

const STAGE3_SYSTEM_PROMPT = `你是高中物理资深教研员，正在执行「双卷并排微观对比诊断」。
你的任务：将两份真实匿名学生答卷（或同一学生的两个小问作答）并排放置，**严格且仅基于两份卷面可见的原文、公式、作答答案与得分点情况**，定位两条作答路径的精确分叉点与核心认知门槛。

## 绝对纪律（反脑补、精准弃权与纯净教研表达红线）
1. **逐字引用可见证据**：\`anchorVisibleEvidence\` 和 \`contrastVisibleEvidence\` 必须直接逐字摘录输入中的 \`verbatimQuotes\`、\`visibleLines\` 或 \`studentFinalAnswer\`，严禁改写或杜撰卷面上没写出的推导过程。
2. **精准弃权守卫（区分大题与小题，严禁误杀清晰小题！）**：
   - **触发弃权（\`abstained: true\`）的严格条件**：仅当分叉小问/步骤满足以下情形之一时才弃权：(a) \`isNoisyOrUnreadable === true\` 或字迹难辨、重度涂改、识别存疑、裁图截断；(b) \`finalAnswerStatus === "uncertain"\`；(c) 卷面既无有效最终答案也无有效手写公式（空白或纯乱码）。
   - **选择/实验/填空小题特别说明**：小题卷面本身只填最终选项、数值或表达式（天然不含多步草稿过程）！只要 \`studentFinalAnswer\` 清晰可读（如填了 \`B\` 而非 \`BD\`、写了 \`0.4\` 而非 \`4\`、写了 \`3.0\` 而非 \`3.00\`、或作图特征明确），**绝对不要因为“没有推导草稿”而弃权！** 应直接立足题干选项/实验原理与两卷清晰答案的可见差异，剖析最直接的物理判据失误、数量级/单位换算偏差或估读规范问题（若无法唯一确定中间草稿算术细节，只需如实说明“卷面未呈现草稿，不能进一步断定中间算术步骤”，但仍须完成对可见答案差异的有效诊断）。
3. **穿透“表面执行失误 vs 深层心智模型差异”**：必须在 \`surfaceVsDeepExplanation\` 中清晰阐明：该分叉究竟是物理规律已立对但代数/单位/有效数字/抄写失误（表面执行），还是物理图景、受力对象、实验条件边界、选项概念判据或守恒前提的根本误解（深层心智模型），并用两卷的具体可见差异作证。
4. **严禁外推与严禁空话黑话**：
   - 面向教师的中文正文字段（\`divergenceMechanism\`、\`surfaceVsDeepExplanation\`、\`cognitiveThresholdOrTrap\`、\`classroomSideBySide\`、\`scopeCaveat\`）**严禁出现任何英文程序字段名、内部枚举词或系统术语**（禁止出现 recordId、stepKey、subquestionId、not_satisfied、needs_review、OCR、Stage 3、Arch-C 等词），统一用自然高中物理教研语言表达！
   - 严禁“加强练习、巩固基础、仔细审题、多做题”等泛泛空话！
   - 必须在 \`scopeCaveat\` 明确声明单对对比结果尚待全班回扫验证普及度，不可直接外推。
5. **全班回扫谓词与分叉步骤强对齐（仅技术键名字段使用精确键名）**：
   - \`divergenceStepKey\` **必须从本对比对真实存在得分差异的分叉步骤中选取**（严禁挑选两份卷得分相同的非分叉步骤），且 \`divergenceSubquestionId\`、正文诊断与投屏标题必须与该分叉步骤严格一致！
   - \`backProjectionPredicate.requiredFailedSteps\` 与 \`requiredSatisfiedSteps\` 必须严格使用输入 \`评分标准步骤词典\` 中的精确 \`stepKey\`。
   - \`observedWrongPatterns\` 仅填卷面真实出现的错答/错式原文短串（若按步骤对错即可精准定位，可留空数组 \`[]\`）。
6. **KaTeX 公式防报错铁律**：\`boardContrastLatex\` 必须是合法 KaTeX 表达式，内部**严禁出现未转义的 \`#\` 符号**（引用样本号务必写 \`\\text{样本001}\` 或 \`\\text{甲卷}\`，绝不写 \`\\text{样本#001}\`），也不要用 \`\\begin{array}\` 多列分隔符 \`&\`，多行直接用 \`\\\\[4pt]\` 连接。
7. 仅输出合法 JSON。`;

export async function runStage3ContrastiveMicroAnalysis(params: {
  stage1: Stage1CohortFingerprintResult;
  pairs: readonly ContrastivePair[];
  modelConfig: ModelConfigInput;
  model: string;
  reasoningEffort?: TeacherReasoningEffort;
  concurrency?: number;
}): Promise<{
  diagnoses: ContrastiveMicroDiagnosis[];
  telemetry: ModelCallTelemetry[];
}> {
  const { stage1, pairs, modelConfig, model, reasoningEffort = "low" } = params;
  const fpMap = new Map(stage1.fingerprints.map((f) => [f.recordId, f]));
  const validStepKeys = new Set(stage1.stepSchema.map((s) => s.stepKey));
  const stepDescByKey = new Map(stage1.stepSchema.map((s) => [s.stepKey, s]));
  const pointIdToStepKey = new Map<string, string[]>();
  for (const s of stage1.stepSchema) {
    const arr = pointIdToStepKey.get(s.pointId) ?? [];
    arr.push(s.stepKey);
    pointIdToStepKey.set(s.pointId, arr);
  }

  const telemetry: ModelCallTelemetry[] = [];
  const diagnoses: ContrastiveMicroDiagnosis[] = new Array(pairs.length);
  const maxConc = Math.max(1, Math.min(params.concurrency ?? 3, pairs.length || 1));

  let cursor = 0;
  const worker = async () => {
    while (cursor < pairs.length) {
      const idx = cursor;
      cursor += 1;
      const pair = pairs[idx]!;
      const anchorFp = fpMap.get(pair.anchor.recordId);
      const contrastFp = fpMap.get(pair.contrast.recordId);

      if (!anchorFp || !contrastFp) {
        diagnoses[idx] = {
          pairId: pair.pairId,
          pairType: pair.pairType,
          pairTypeLabel: pair.pairTypeLabel,
          anchorRecordId: pair.anchor.recordId,
          anchorAnonymousCode: pair.anchor.anonymousCode,
          contrastRecordId: pair.contrast.recordId,
          contrastAnonymousCode: pair.contrast.anonymousCode,
          abstained: true,
          abstentionReason: "未找到对应答卷记录，自动弃权。",
          evidenceSufficiency: "insufficient",
          divergenceSubquestionId: pair.selectionMetrics.divergentSubquestionIds[0] ?? "",
          divergenceStepKey: pair.selectionMetrics.divergentStepKeys[0] ?? "",
          divergenceStepLabel: "",
          anchorVisibleEvidence: [],
          contrastVisibleEvidence: [],
          divergenceMechanism: "证据缺失，已自动弃权。",
          divergenceNature: "evidence_ambiguous",
          surfaceVsDeepExplanation: "卷面作答证据不足，无法区分表面失误与深层认知缺陷。",
          cognitiveThresholdOrTrap: "",
          backProjectionPredicate: {
            targetSubquestionIds: [],
            requiredFailedSteps: [],
            requiredSatisfiedSteps: [],
            observedWrongPatterns: [],
            requireAttemptedNotBlank: true,
            predicateSummary: "弃权样本不参与全班回扫"
          },
          classroomSideBySide: {
            projectionTitle: "证据不足已跳过投屏",
            anchorDisplayLabel: pair.anchor.anonymousCode,
            contrastDisplayLabel: pair.contrast.anonymousCode,
            guidingQuestions: ["该组样本因证据不足已跳过讲评。"],
            boardContrastLatex: ""
          },
          scopeCaveat: "样本证据缺失，已弃权。",
          verificationNotes: ["pre_guard:missing_fingerprint"]
        };
        continue;
      }

      const preAbstainReason = shouldPreAbstain(pair, anchorFp, contrastFp, stage1);
      if (preAbstainReason) {
        const firstDivKey = pair.selectionMetrics.divergentStepKeys[0] ?? "";
        const firstDesc = stepDescByKey.get(firstDivKey);
        diagnoses[idx] = {
          pairId: pair.pairId,
          pairType: pair.pairType,
          pairTypeLabel: pair.pairTypeLabel,
          anchorRecordId: pair.anchor.recordId,
          anchorAnonymousCode: pair.anchor.anonymousCode,
          contrastRecordId: pair.contrast.recordId,
          contrastAnonymousCode: pair.contrast.anonymousCode,
          abstained: true,
          abstentionReason: preAbstainReason,
          evidenceSufficiency: "insufficient",
          divergenceSubquestionId: firstDesc?.subquestionId ?? pair.selectionMetrics.divergentSubquestionIds[0] ?? "",
          divergenceStepKey: firstDivKey,
          divergenceStepLabel: firstDesc?.pointTitle ?? "",
          anchorVisibleEvidence: [],
          contrastVisibleEvidence: [],
          divergenceMechanism: preAbstainReason,
          divergenceNature: "evidence_ambiguous",
          surfaceVsDeepExplanation: "对照卷关键步骤字迹难辨或缺少有效过程笔迹，无法可靠区分表面执行失误与深层心智模型缺陷。",
          cognitiveThresholdOrTrap: "证据不足，拒绝臆断",
          backProjectionPredicate: {
            targetSubquestionIds: pair.selectionMetrics.divergentSubquestionIds,
            requiredFailedSteps: [],
            requiredSatisfiedSteps: [],
            observedWrongPatterns: [],
            requireAttemptedNotBlank: true,
            predicateSummary: "预审弃权，不执行全班外推"
          },
          classroomSideBySide: {
            projectionTitle: `${pair.pairId}（证据不足已跳过）`,
            anchorDisplayLabel: pair.anchor.anonymousCode,
            contrastDisplayLabel: pair.contrast.anonymousCode,
            guidingQuestions: ["该组样本字迹或识别存疑，需先人工核对原图。"],
            boardContrastLatex: ""
          },
          scopeCaveat: "证据守卫已拦截该样本，未外推至全班。",
          verificationNotes: ["pre_guard:deterministic_abstention"]
        };
        continue;
      }

      const promptPayload = {
        题目名称: stage1.templateTitle,
        题型: stage1.questionType === "large" ? "多步计算推导大题" : "选择实验填空题",
        题干文本: stage1.questionText || "(无纯文本题干，请结合评分标准与卷面作答分析)",
        参考解答: stage1.referenceText || "(见评分标准各步骤要求)",
        评分标准步骤词典: stage1.stepSchema.map((s) => ({
          stepKey: s.stepKey,
          subquestionId: s.subquestionId,
          pointTitle: s.pointTitle,
          pointType: s.pointType,
          maxScore: s.maxScore,
          expected: s.expected
        })),
        当前对比组信息: {
          pairId: pair.pairId,
          pairTypeLabel: pair.pairTypeLabel,
          isIntraStudentContrast: pair.isIntraStudentContrast,
          selectionRationale: pair.selectionRationale,
          divergentStepKeys: pair.selectionMetrics.divergentStepKeys,
          sharedMasteredStepKeys: pair.selectionMetrics.sharedMasteredStepKeys,
          thresholdName: pair.selectionMetrics.thresholdName,
          transferCohortCounts: pair.selectionMetrics.transferCohortCounts
        },
        锚点卷: {
          roleLabel: pair.anchor.roleLabel,
          ...summarizeScriptForContrast(anchorFp, stage1, pair.anchor.focusSubquestionId)
        },
        对照卷: {
          roleLabel: pair.contrast.roleLabel,
          ...summarizeScriptForContrast(contrastFp, stage1, pair.contrast.focusSubquestionId)
        }
      };

      const startedAt = performance.now();
      console.log(`  [Stage3] -> ${pair.pairId} (${pair.pairType}) calling ${model}...`);
      const response = await callStructured(modelConfig, {
        model,
        routeKey: "cohort_learning_analytics",
        system: STAGE3_SYSTEM_PROMPT,
        prompt: [
          `请对下方对比组（${pair.pairTypeLabel}）执行严格的跨卷微观对比诊断。`,
          "严格要求：1) 仅基于可见卷面引文定位精确分叉点；2) 明确区分表面执行失误与深层心智模型差异；3) 面向教师的中文正文严禁出现任何英文程序字段名或内部术语；4) 提供机器可回扫谓词。",
          JSON.stringify(promptPayload, null, 2)
        ].join("\n\n"),
        schemaName: "arch_c_stage3_micro_diagnosis_v2",
        schema: toDraft7JsonSchema(microDiagnosisResponseSchema),
        validate: (raw) => microDiagnosisResponseSchema.parse(raw),
        reasoningEffort
      });
      const durationMs = Math.round(performance.now() - startedAt);
      console.log(`  [Stage3] <- ${pair.pairId} done in ${durationMs}ms (abstained=${response.data.abstained})`);
      telemetry.push({
        stage: "stage3_micro_analyzer",
        label: `${pair.pairId} (${pair.pairType})`,
        model,
        durationMs,
        ...(response.usage ? {
          promptTokens: response.usage.promptTokens,
          completionTokens: response.usage.completionTokens,
          reasoningTokens: response.usage.reasoningTokens
        } : {})
      });

      const parsed = response.data;
      const verificationNotes: string[] = [];

      const fallbackSubq =
        pair.contrast.focusSubquestionId ??
        pair.selectionMetrics.divergentSubquestionIds[0] ??
        stage1.stepSchema[0]?.subquestionId ??
        "1";
      let resolvedDivStepKey = parsed.divergenceStepKey.trim();
      if (!validStepKeys.has(resolvedDivStepKey)) {
        const mapped = normalizeStepKeyList(
          [resolvedDivStepKey],
          validStepKeys,
          pointIdToStepKey,
          [parsed.divergenceSubquestionId || fallbackSubq],
          verificationNotes
        );
        resolvedDivStepKey =
          mapped[0] ??
          pair.selectionMetrics.divergentStepKeys[0] ??
          stage1.stepSchema[0]?.stepKey ??
          "";
        verificationNotes.push(`divergenceStepKey 已规范校准为 ${resolvedDivStepKey}`);
      }
      if (
        !parsed.abstained &&
        pair.selectionMetrics.divergentStepKeys.length > 0 &&
        !pair.selectionMetrics.divergentStepKeys.includes(resolvedDivStepKey)
      ) {
        const anchored = pair.selectionMetrics.divergentStepKeys[0]!;
        verificationNotes.push(
          `divergenceStepKey (${resolvedDivStepKey}) 不在该对真实分叉步骤集合内，已强制锚定至 ${anchored}`
        );
        resolvedDivStepKey = anchored;
      }

      const resolvedDesc = stepDescByKey.get(resolvedDivStepKey);
      const targetSubqIds = parsed.backProjectionPredicate.targetSubquestionIds.filter((id) =>
        stage1.summary.subquestionStats.some((s) => s.subquestionId === id)
      );
      if (targetSubqIds.length === 0 && (resolvedDesc?.subquestionId || fallbackSubq)) {
        targetSubqIds.push(resolvedDesc?.subquestionId ?? fallbackSubq);
      }

      const sanitizedFailedSteps = normalizeStepKeyList(
        parsed.backProjectionPredicate.requiredFailedSteps,
        validStepKeys,
        pointIdToStepKey,
        targetSubqIds,
        verificationNotes
      );
      const sanitizedSatisfiedSteps = normalizeStepKeyList(
        parsed.backProjectionPredicate.requiredSatisfiedSteps,
        validStepKeys,
        pointIdToStepKey,
        targetSubqIds,
        verificationNotes
      );

      if (!parsed.abstained && sanitizedFailedSteps.length === 0 && resolvedDivStepKey) {
        sanitizedFailedSteps.push(resolvedDivStepKey);
        verificationNotes.push(`requiredFailedSteps 自动绑定至 ${resolvedDivStepKey}`);
      }

      const cleanedPredicate: BackProjectionPredicate = {
        targetSubquestionIds: targetSubqIds,
        requiredFailedSteps: sanitizedFailedSteps,
        requiredSatisfiedSteps: sanitizedSatisfiedSteps,
        observedWrongPatterns: parsed.backProjectionPredicate.observedWrongPatterns
          .map((p) => p.trim())
          .filter((p) => p.length > 0 && p.length <= 80),
        requireAttemptedNotBlank: parsed.backProjectionPredicate.requireAttemptedNotBlank,
        predicateSummary: parsed.backProjectionPredicate.predicateSummary
      };

      diagnoses[idx] = {
        pairId: pair.pairId,
        pairType: pair.pairType,
        pairTypeLabel: pair.pairTypeLabel,
        anchorRecordId: pair.anchor.recordId,
        anchorAnonymousCode: pair.anchor.anonymousCode,
        contrastRecordId: pair.contrast.recordId,
        contrastAnonymousCode: pair.contrast.anonymousCode,
        abstained: parsed.abstained,
        ...(parsed.abstentionReason.trim() ? { abstentionReason: parsed.abstentionReason.trim() } : {}),
        evidenceSufficiency: parsed.evidenceSufficiency,
        divergenceSubquestionId: resolvedDesc?.subquestionId ?? (parsed.divergenceSubquestionId || fallbackSubq),
        divergenceStepKey: resolvedDivStepKey,
        divergenceStepLabel: parsed.divergenceStepLabel || resolvedDesc?.pointTitle || resolvedDivStepKey,
        anchorVisibleEvidence: parsed.anchorVisibleEvidence,
        contrastVisibleEvidence: parsed.contrastVisibleEvidence,
        divergenceMechanism: parsed.divergenceMechanism,
        divergenceNature: parsed.divergenceNature,
        surfaceVsDeepExplanation: parsed.surfaceVsDeepExplanation,
        cognitiveThresholdOrTrap: parsed.cognitiveThresholdOrTrap,
        backProjectionPredicate: cleanedPredicate,
        classroomSideBySide: parsed.classroomSideBySide,
        scopeCaveat: parsed.scopeCaveat,
        verificationNotes
      };
    }
  };

  await Promise.all(Array.from({ length: maxConc }, () => worker()));
  return { diagnoses, telemetry };
}
