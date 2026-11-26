import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { getBuiltInSystemPrompt } from "../shared/modelPrompts.js";
import { applyModelRouteSystemPrompt } from "../shared/modelRouting.js";
import { isAgyCliBaseUrl } from "../shared/types.js";
import type { ModelConfigInput, ModelRouteKey } from "../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "./historyStore.js";
import { callStructured } from "./modelClient.js";
import { resolveModelRoute } from "./modelRouting.js";
import { getOperationSignal, logProgress, throwIfOperationCancelled } from "./systemLog.js";

const annotationSchema = z.strictObject({
  comment: z.string(),
  subquestions: z.array(z.strictObject({
    subquestionId: z.string(),
    status: z.enum(["solved", "wrong", "stopped", "blank", "insufficient"]),
    lastSupportedStep: z.string(),
    firstBreak: z.string(),
    downstreamEffects: z.string(),
    evidenceIds: z.array(z.string())
  }))
});

const synthesisSchema = z.strictObject({
  summary: z.string(),
  findings: z.array(z.strictObject({
    id: z.string(),
    conclusion: z.string(),
    kind: z.enum(["within_question", "co_occurrence", "error_propagation", "teaching_connection"]),
    denominatorDefinition: z.string(),
    memberCount: z.number().int(),
    denominatorCount: z.number().int(),
    members: z.array(z.string()),
    denominator: z.array(z.string()),
    examples: z.array(z.strictObject({
      sampleId: z.string(),
      evidenceIds: z.array(z.string()),
      interpretation: z.string(),
      counterexample: z.boolean()
    }))
  }))
});

export function historyAnnotationDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function reservePaidBriefing(templateId: string, fingerprint: string, authorizedRetry = false): Promise<void> {
  const folder = path.join(dataPath(templateId), "briefing-attempts");
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(path.join(folder, `${fingerprint}.json`), JSON.stringify({ at: new Date().toISOString() }), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      if (!authorizedRetry) throw new Error("这份材料已有一次 Gemini 正式生成记录，请先核对结果与计费");
      await writeFile(path.join(folder, `${fingerprint}.retry-${randomUUID()}.json`), JSON.stringify({
        at: new Date().toISOString(),
        authorizedRetry: true
      }), { flag: "wx" });
      return;
    }
    throw error;
  }
}

function dataPath(templateId: string): string {
  if (!/^[a-f0-9-]+$/i.test(templateId)) throw new Error("历史标注模板编号无效");
  return path.resolve(process.env.APP_DATA_DIR || ".data", "history-annotations", templateId);
}

async function readCached<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    return schema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      console.warn(
        `[historyAnnotations] 缓存文件解析或结构校验失败，已降级为缓存未命中并将重新生成 (${path.basename(file)}): ${error.message}`
      );
      return undefined;
    }
    throw error;
  }
}

async function saveAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const pending = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(pending, JSON.stringify(value), "utf8");
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true });
  }
}

export function resolvePostGradingRoute(
  config: ModelConfigInput,
  routeKey: "history_answer_annotation" | "history_annotation_synthesis" | "cohort_learning_analytics"
) {
  const existingRoute = config.modelRoutes?.[routeKey];
  const minTimeoutMs = routeKey === "history_answer_annotation" ? 120_000 : 300_000;
  const minOutputTokens = routeKey === "history_answer_annotation" ? 16_384 : 32_768;
  const routed = resolveModelRoute(config, routeKey);
  const timeoutMs = existingRoute?.timeoutMs ?? Math.max(routed.config.timeoutMs, minTimeoutMs);
  const maxOutputTokens = existingRoute?.maxOutputTokens ?? Math.max(routed.config.maxOutputTokens, minOutputTokens);
  const maxRetries = existingRoute?.maxRetries ?? (routeKey === "cohort_learning_analytics" ? 0 : Math.min(routed.config.maxRetries, 1));
  const maxConcurrency = routeKey === "history_answer_annotation"
    ? isAgyCliBaseUrl(routed.config.baseUrl)
      ? Math.min(6, Math.max(routed.config.maxConcurrency, 4))
      : Math.min(10, Math.max(routed.config.maxConcurrency, 6))
    : routed.config.maxConcurrency;
  // 阶段 1 纯文本逐卷标注默认关闭 DeepSeek 深度思考（避免继承全局推理档位导致单卷思考数分钟），
  // 仅当用户在模型路由设置里为该步骤显式指定 medium / high 推理时保留思考链。
  const disableDeepSeekThinking = routeKey === "history_answer_annotation"
    && /deepseek/i.test(routed.model)
    && existingRoute?.reasoningEffort !== "medium"
    && existingRoute?.reasoningEffort !== "high";
  return {
    ...routed,
    disableDeepSeekThinking,
    config: {
      ...routed.config,
      timeoutMs,
      maxOutputTokens,
      maxRetries,
      maxConcurrency
    }
  };
}

function readQuestion(template: AnalyticsTemplateSnapshot, rubric = template.rubric) {
  return {
    question: rubric.recognizedQuestionText || template.questionText,
    reference: rubric.recognizedReferenceText || (rubric.version === template.rubric.version ? template.referenceText : ""),
    subquestions: rubric.subquestions
  };
}

function isSyntheticAuditLine(id: string, text: string): boolean {
  if (/missing-audit/i.test(id)) return true;
  if (/^\s*缺失审验锚点[：:]/u.test(text)) return true;
  if (/^\s*区块\s+block-\d+\s+作答\s*$/u.test(text)) return true;
  return false;
}

function normalizedBoxToPixelRegion(
  coordinate: [number, number, number, number] | null | undefined,
  imageWidth: number | undefined,
  imageHeight: number | undefined
): [number, number, number, number] | undefined {
  if (!coordinate || !imageWidth || !imageHeight) return undefined;
  const [nx1, ny1, nx2, ny2] = coordinate;
  const x1 = Math.max(0, Math.floor((Math.min(nx1, nx2) / 1000) * imageWidth));
  const y1 = Math.max(0, Math.floor((Math.min(ny1, ny2) / 1000) * imageHeight));
  const x2 = Math.min(imageWidth, Math.ceil((Math.max(nx1, nx2) / 1000) * imageWidth));
  const y2 = Math.min(imageHeight, Math.ceil((Math.max(ny1, ny2) / 1000) * imageHeight));
  const w = Math.max(1, x2 - x1);
  const h = Math.max(1, y2 - y1);
  return [x1, y1, w, h];
}

const COMMON_PHYSICS_OR_SYSTEM_CJK_TERMS = new Set([
  "物理", "答卷", "试卷", "试题", "实验", "答案", "速度", "位移", "质量", "重力",
  "弹力", "合力", "拉力", "压力", "支持", "摩擦", "电场", "磁场", "电流", "电压",
  "电阻", "电源", "功率", "动能", "势能", "机械", "动量", "冲量", "斜面", "轨道",
  "弹簧", "滑块", "小球", "物体", "粒子", "导体", "线圈", "图像", "坐标", "时间",
  "周期", "频率", "波长", "方向", "大小", "正极", "负极", "阳极", "阴极", "向左",
  "向右", "向上", "向下", "增大", "减小", "不变", "样本", "测试", "模拟", "空白",
  "网页", "网页答卷", "本地图片", "参考答案", "评分标准", "加速度", "摩擦力", "支持力",
  "向心力", "电动势", "磁通量", "安培力", "洛伦兹"
]);

function collectPrivateRedactionTerms(studentId?: string, fileName?: string): string[] {
  const candidates = new Set<string>();
  const addCandidate = (raw: string | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return;
    if (COMMON_PHYSICS_OR_SYSTEM_CJK_TERMS.has(trimmed)) return;
    if (/^[\u4e00-\u9fff]{2,4}$/.test(trimmed)) {
      candidates.add(trimmed);
      return;
    }
    if (trimmed.length >= 5) {
      candidates.add(trimmed);
    }
  };

  const baseFileName = fileName ? fileName.replace(/\.[A-Za-z0-9]{2,5}$/, "") : undefined;
  for (const rawSource of [studentId, fileName, baseFileName]) {
    if (!rawSource) continue;
    addCandidate(rawSource);
    for (const part of rawSource.split(/[_\-/\s·:：,，()（）]+/)) {
      const token = part.trim();
      if (!token) continue;
      if (/^[\u4e00-\u9fff]{2,4}$/.test(token) && !COMMON_PHYSICS_OR_SYSTEM_CJK_TERMS.has(token)) {
        candidates.add(token);
      }
    }
  }

  return [...candidates].sort((a, b) => b.length - a.length);
}

export function extractAnnotationRecordInput(template: AnalyticsTemplateSnapshot, record: AnalyticsTemplateRecordSnapshot) {
  const { result } = record;
  const rubric = record.rubricSnapshot ?? (template.rubric.version === result.rubricVersion ? template.rubric : undefined);
  const privateTerms = collectPrivateRedactionTerms(result.studentId, result.fileName);
  const redact = (value: string) => privateTerms.reduce((output, term) => output.replaceAll(term, "[已隐去]"), value);

  const pickBestText = (text: string | undefined, latex: string | undefined) => {
    const t = text?.trim() ?? "";
    const l = latex?.trim() ?? "";
    if (!t) return l;
    if (!l) return t;
    return t.length >= l.length ? t : l;
  };

  type ExtractedLine = {
    id: string;
    originalId: string;
    blockId?: string;
    subquestionId?: string;
    text: string;
    status: "active" | "uncertain";
    region?: [number, number, number, number];
  };

  const extracted: ExtractedLine[] = [];
  const originalIdAliases = new Map<string, string>();

  // 1. 优先读取大题批改时已落盘的完整 OCR 手写区块（剔除印刷题干与题图块，避免仅剩终值行或混入缺失审验假行）
  const ocrLines = (result.ocrTranscription?.lines ?? []).filter((line) => {
    if (line.status === "crossed_out") return false;
    if (line.blockLabel === "image") return false;
    const raw = pickBestText(line.text, line.latex);
    return Boolean(raw) && !isSyntheticAuditLine(line.id, raw);
  });

  if (ocrLines.length > 0) {
    for (const line of ocrLines) {
      const assignedId = `L${extracted.length + 1}`;
      extracted.push({
        id: assignedId,
        originalId: line.id,
        blockId: line.blockId,
        text: redact(pickBestText(line.text, line.latex)),
        status: line.status === "uncertain" ? "uncertain" : "active",
        ...(line.region ? { region: line.region } : {})
      });
      originalIdAliases.set(line.id, assignedId);
    }
  } else {
    // 2. 次选 NextGen / 直阅等流水线保存的真实手写行（严格剔除系统合成的「缺失审验锚点」与占位符）
    const seenKeyToLineId = new Map<string, string>();
    for (const line of result.evidence.lines) {
      if (line.status === "crossed_out") continue;
      const raw = pickBestText(line.latex, line.text);
      if (!raw || isSyntheticAuditLine(line.id, raw)) continue;
      const key = `${raw}@@${line.region?.join(",") ?? ""}`;
      const existingId = seenKeyToLineId.get(key);
      if (existingId) {
        // 去重时把被折叠重复行的 originalId 别名映射到保留行的 L#，避免引用断链
        originalIdAliases.set(line.id, existingId);
        continue;
      }
      const assignedId = `L${extracted.length + 1}`;
      seenKeyToLineId.set(key, assignedId);
      originalIdAliases.set(line.id, assignedId);
      extracted.push({
        id: assignedId,
        originalId: line.id,
        text: redact(raw),
        status: line.status === "uncertain" ? "uncertain" : "active",
        ...(line.region ? { region: line.region } : {})
      });
    }
  }

  // 3. 小题 / 实验题分阶段流水线：evidence.lines 为空时，从逐空识别结果与裁图坐标组装作答证据
  if (extracted.length === 0) {
    const imgW = result.imagePreprocessAudit?.width;
    const imgH = result.imagePreprocessAudit?.height;
    const cropMap = new Map(
      (result.smallQuestionAudit?.crops ?? []).map((crop) => [crop.subquestionId, crop])
    );
    for (const subquestion of result.subquestions) {
      const answerText = subquestion.studentFinalAnswer?.trim() ?? "";
      if (!answerText || answerText === "未写出最终答案") continue;
      if (subquestion.answerPresence === "no_effective_answer") continue;
      const crop = cropMap.get(subquestion.id);
      const region = normalizedBoxToPixelRegion(crop?.coordinate, imgW, imgH);
      const assignedId = `L${extracted.length + 1}`;
      const originalId = `small-blank-${subquestion.id}`;
      extracted.push({
        id: assignedId,
        originalId,
        subquestionId: subquestion.id,
        text: `第(${subquestion.id})空作答：${redact(answerText)}`,
        status: "active",
        ...(region ? { region } : {})
      });
      originalIdAliases.set(originalId, assignedId);
    }
  }

  const idsByOriginal = new Map(originalIdAliases);
  for (const line of extracted) {
    idsByOriginal.set(line.originalId, line.id);
  }
  const idsByBlock = new Map<string, string[]>();
  for (const line of extracted) {
    if (!line.blockId) continue;
    const key = line.blockId.toLowerCase();
    let bucket = idsByBlock.get(key);
    if (!bucket) {
      bucket = [];
      idsByBlock.set(key, bucket);
    }
    bucket.push(line.id);
  }
  const idsBySubquestion = new Map(
    extracted.filter((line) => line.subquestionId).map((line) => [line.subquestionId!, line.id])
  );

  const resolveLineRefs = (refId: string): string[] => {
    const direct = idsByOriginal.get(refId);
    if (direct) return [direct];
    const blockMatch = refId.match(/block-\d+/i);
    if (blockMatch) {
      return idsByBlock.get(blockMatch[0].toLowerCase()) ?? [];
    }
    return [];
  };

  return {
    rubric,
    lines: extracted.map(({ blockId: _blockId, subquestionId: _subquestionId, ...rest }) => rest),
    subquestions: result.subquestions.map((subquestion) => {
      const mappedIds = [
        ...(subquestion.finalAnswerEvidenceLineIds ?? []),
        ...subquestion.decisions.flatMap((decision) => decision.evidenceLineIds ?? [])
      ].flatMap(resolveLineRefs);
      const directSubId = idsBySubquestion.get(subquestion.id);
      if (directSubId) mappedIds.push(directSubId);
      const cleanFinalAnswer = subquestion.studentFinalAnswer?.trim();
      return {
        id: subquestion.id,
        answerPresence: subquestion.answerPresence,
        finalAnswerStatus: subquestion.finalAnswerStatus,
        ...(cleanFinalAnswer && cleanFinalAnswer !== "未写出最终答案" ? { studentFinalAnswer: redact(cleanFinalAnswer) } : {}),
        evidenceIds: [...new Set(mappedIds)]
      };
    })
  };
}

function routePrompt(config: ModelConfigInput, routeKey: ModelRouteKey, template: AnalyticsTemplateSnapshot) {
  return applyModelRouteSystemPrompt(
    getBuiltInSystemPrompt(routeKey, template.rubric.questionType),
    config.modelRoutes?.[routeKey]
  );
}

function jsonSchema(schema: z.ZodType) {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { target: "draft-7" });
  return rest;
}

export async function generateHistorySynthesis(params: {
  config: ModelConfigInput;
  template: AnalyticsTemplateSnapshot;
  effectiveRecords: AnalyticsTemplateRecordSnapshot[];
  operationId: string;
}) {
  const { config, template, effectiveRecords, operationId } = params;
  if (effectiveRecords.length === 0) {
    throw new Error("当前评分标准尚无有效批改记录，无法执行历史答卷逐卷标注与聚类");
  }
  const annotationRoute = resolvePostGradingRoute(config, "history_answer_annotation");
  const synthesisRoute = resolvePostGradingRoute(config, "history_annotation_synthesis");
  const annotationPrompt = routePrompt(config, annotationRoute.routeKey, template);
  const synthesisPrompt = routePrompt(config, synthesisRoute.routeKey, template);
  const folder = dataPath(template.id);
  const annotations = new Map<string, Awaited<ReturnType<typeof annotate>>>();
  let completed = 0;

  async function annotate(record: AnalyticsTemplateRecordSnapshot) {
    throwIfOperationCancelled(operationId);
    const input = extractAnnotationRecordInput(template, record);
    const question = input.rubric ? readQuestion(template, input.rubric) : undefined;
    const digest = historyAnnotationDigest([2, record.id, record.result.id, question, input.lines, input.subquestions, annotationRoute.model, annotationPrompt]);
    const file = path.join(folder, "records", `${digest}.json`);
    const cached = await readCached(file, annotationSchema);
    let data = cached;
    if (!data && (!question || input.lines.length === 0)) {
      const blank = Boolean(question && input.subquestions.length && input.subquestions.every((entry) => entry.answerPresence === "no_effective_answer"));
      const comment = blank ? "本卷各问均未见有效作答。" : "现有证据不足以定位具体作答步骤。";
      data = {
        comment,
        subquestions: input.subquestions.map(({ id }) => ({
          subquestionId: id, status: blank ? "blank" : "insufficient", lastSupportedStep: "", firstBreak: "", downstreamEffects: "", evidenceIds: []
        }))
      };
    }
    if (!data) {
      const lineIds = new Set(input.lines.map((line) => line.id));
      const questionIds = new Set(input.subquestions.map((entry) => entry.id));
      ({ data } = await callStructured(annotationRoute.config, {
        model: annotationRoute.model,
        routeKey: annotationRoute.routeKey,
        reasoningEffort: annotationRoute.reasoningEffort,
        ...(annotationRoute.disableDeepSeekThinking ? { disableDeepSeekThinking: true } : {}),
        system: annotationPrompt,
        prompt: JSON.stringify({ question, subquestions: input.subquestions, lines: input.lines.map(({ originalId: _originalId, region: _region, ...line }) => line) }),
        schemaName: "history_answer_annotation",
        schema: jsonSchema(annotationSchema),
        operationId,
        validate: (raw) => {
          const result = annotationSchema.parse(raw);
          const received = new Set(result.subquestions.map((entry) => entry.subquestionId));
          if (!result.comment.trim() || result.subquestions.length !== questionIds.size || [...questionIds].some((id) => !received.has(id))) {
            throw new Error("逐卷标注缺少结语或完整小问清单");
          }
          for (const entry of result.subquestions) {
            if (entry.evidenceIds.some((id) => !lineIds.has(id)) ||
                (!["blank", "insufficient"].includes(entry.status) && !entry.evidenceIds.length)) {
              throw new Error(`小问 ${entry.subquestionId} 的标注证据无效`);
            }
            if ((entry.status === "wrong" || entry.status === "stopped") && !entry.firstBreak.trim()) {
              throw new Error(`小问 ${entry.subquestionId} 状态为 ${entry.status} 时必须填写具体的 firstBreak`);
            }
          }
          return result;
        }
      }));
    }
    throwIfOperationCancelled(operationId);
    if (!cached) await saveAtomic(file, data);
    return { digest, data, lines: input.lines, fromCache: Boolean(cached) };
  }

  const totalTarget = effectiveRecords.length;
  const workerCount = Math.max(1, Math.min(annotationRoute.config.maxConcurrency, totalTarget || 1));
  if (totalTarget > 0) {
    logProgress(operationId, "model", annotationRoute.routeKey, `阶段 1/3 · ${annotationRoute.model} 逐卷标注 0/${totalTarget}（并发 ${workerCount}）`, {
      templateId: template.id, completed: 0, total: totalTarget, awaitingRetry: 0, concurrency: workerCount
    });
  }

  let remaining = [...effectiveRecords];
  for (let pass = 0; remaining.length && pass < 3; pass++) {
    const retry: AnalyticsTemplateRecordSnapshot[] = [];
    let nextIndex = 0;
    let passSucceeded = 0;
    let fatalError: unknown = undefined;
    let cooldownUntil = 0;
    const activeWorkers = Math.min(workerCount, remaining.length);

    const runWorker = async () => {
      while (!fatalError) {
        throwIfOperationCancelled(operationId);
        const waitMs = cooldownUntil - Date.now();
        if (waitMs > 0) {
          await delay(waitMs, undefined, { signal: getOperationSignal(operationId) });
          throwIfOperationCancelled(operationId);
        }
        const currentIndex = nextIndex++;
        if (currentIndex >= remaining.length) return;
        const record = remaining[currentIndex]!;
        try {
          const result = await annotate(record);
          annotations.set(record.id, result);
          completed += 1;
          passSucceeded += 1;
          if (!result.fromCache || completed === totalTarget || completed % 25 === 0) {
            logProgress(operationId, "model", annotationRoute.routeKey, `阶段 1/3 · ${annotationRoute.model} 逐卷标注 ${completed}/${totalTarget}（并发 ${workerCount}）`, {
              templateId: template.id, completed, total: totalTarget, awaitingRetry: retry.length, concurrency: workerCount
            });
          }
        } catch (error) {
          throwIfOperationCancelled(operationId);
          const reason = error instanceof Error ? error.message : String(error);
          if (!/429|50[0234]|52[234]|timeout|超时|中断|fetch failed|socket|网络|Token 上限|结构约定|firstBreak|标注证据无效|缺少结语/i.test(reason)) {
            fatalError = error;
            return;
          }
          if (/429|50[0234]|52[234]|rate\s*limit|too\s*many/i.test(reason)) {
            const backoffMs = (pass === 0 ? 4_000 : 8_000);
            cooldownUntil = Math.max(cooldownUntil, Date.now() + backoffMs);
          }
          retry.push(record);
          const compactReason = reason.replace(/\s+/g, " ").slice(0, 120);
          logProgress(operationId, "model", annotationRoute.routeKey, `阶段 1/3 · ${annotationRoute.model} 逐卷标注 ${completed}/${totalTarget}（待重试 ${retry.length}：${compactReason}）`, {
            templateId: template.id, completed, total: totalTarget, awaitingRetry: retry.length, concurrency: workerCount, lastError: compactReason
          });
        }
      }
    };

    await Promise.all(Array.from({ length: activeWorkers }, () => runWorker()));
    throwIfOperationCancelled(operationId);
    if (fatalError) throw fatalError;
    if (retry.length && pass < 2) {
      await delay((passSucceeded === 0 ? 6_000 : 3_000) * (pass + 1), undefined, { signal: getOperationSignal(operationId) });
    }
    remaining = retry;
  }
  if (remaining.length) throw new Error(`仍有 ${remaining.length} 条历史答卷的逐卷标注失败（模型：${annotationRoute.model}），已保存其余结果`);

  await saveAtomic(path.join(folder, "record-index.json"), effectiveRecords.map((record) => {
    const entry = annotations.get(record.id)!;
    return {
      recordId: record.id,
      resultId: record.result.id,
      digest: entry.digest,
      evidence: entry.lines.map(({ id, originalId }) => ({ id, originalId }))
    };
  }));

  const sampleRecords: Record<string, {
    recordId: string;
    resultId: string;
    answerImageUrl: string;
    lineRegions: Record<string, [number, number, number, number]>;
  }> = {};

  const samples = effectiveRecords.map((record, index) => {
    const entry = annotations.get(record.id)!;
    const sampleId = `样本 #${String(index + 1).padStart(Math.max(3, String(effectiveRecords.length).length), "0")}`;
    const lineRegions: Record<string, [number, number, number, number]> = {};
    for (const line of entry.lines) {
      if (line.region) lineRegions[line.id] = line.region;
    }
    sampleRecords[sampleId] = {
      recordId: record.id,
      resultId: record.result.id,
      answerImageUrl: record.answerImageUrl,
      lineRegions
    };
    const cited = new Set(entry.data.subquestions.flatMap((item) => item.evidenceIds));
    return {
      sampleId,
      annotation: entry.data,
      evidence: entry.lines.filter((line) => cited.has(line.id)).map(({ id, text }) => ({ id, text }))
    };
  });
  const question = readQuestion(template);
  const synthesisHash = historyAnnotationDigest([2, synthesisRoute.model, synthesisPrompt, question, samples]);
  const file = path.join(folder, `synthesis-${synthesisHash}.json`);
  const cached = await readCached(file, synthesisSchema);
  const briefingInput = (data: z.infer<typeof synthesisSchema>) => ({
    summary: data.summary,
    findings: data.findings.map(({ members: _members, denominator: _denominator, ...finding }) => ({
      ...finding,
      examples: finding.examples.map((example) => ({
        ...example,
        quotes: samples.find((sample) => sample.sampleId === example.sampleId)?.evidence.filter(({ id }) => example.evidenceIds.includes(id))
      }))
    }))
  });
  if (cached) return { digest: synthesisHash, data: briefingInput(cached), sampleRecords, annotationModel: annotationRoute.model, synthesisModel: synthesisRoute.model };

  const knownSamples = new Map(samples.map(({ sampleId, evidence }) => [sampleId, new Set(evidence.map(({ id }) => id))]));
  const findIssues = (result: z.infer<typeof synthesisSchema>): string[] => {
    const issues: string[] = [];
    const findingIds = new Set<string>();
    if (!result.summary.trim() || !result.findings.length) issues.push("全题结论与发现须有内容");
    for (const finding of result.findings) {
      const note = (message: string) => issues.push(`${finding.id}: ${message}`);
      const members = new Set(finding.members);
      const all = finding.denominator.length === 1 && finding.denominator[0] === "ALL_EFFECTIVE";
      const denominator = new Set(all ? knownSamples.keys() : finding.denominator);
      if (!finding.id.trim() || findingIds.has(finding.id)) note("编号空白或重复");
      findingIds.add(finding.id);
      if (!members.size || members.size !== finding.members.length) note("成员卷号为空或重复");
      if (finding.memberCount !== members.size) note(`memberCount=${finding.memberCount}，成员清单有 ${members.size} 个唯一卷号`);
      if (finding.denominatorCount !== denominator.size) note(`denominatorCount=${finding.denominatorCount}，分母清单有 ${denominator.size} 个唯一卷号`);
      if (!all && finding.denominator.length !== denominator.size) note("分母清单含重复卷号");
      const missing = [...members].filter((id) => !denominator.has(id));
      if (missing.length) note(`下列成员缺于分母：${missing.join("、")}`);
      const unknown = [...denominator].filter((id) => !knownSamples.has(id));
      if (unknown.length) note(`未知卷号：${unknown.join("、")}`);
      if (!finding.examples.some((example) => !example.counterexample)) note("必须有一个非反例的代表作答");
      for (const { sampleId, evidenceIds, counterexample } of finding.examples) {
        if (!counterexample && !members.has(sampleId)) note(`正例 ${sampleId} 未列为成员`);
        const available = knownSamples.get(sampleId);
        if (!evidenceIds.length || evidenceIds.some((id) => !available?.has(id))) {
          note(`${sampleId} 的证据编号无效，可选编号为 ${[...(available ?? [])].join("、") || "无"}`);
        }
      }
    }
    return issues;
  };

  const draftFile = path.join(folder, `draft-${synthesisHash}.json`);
  let data = await readCached(draftFile, synthesisSchema);
  let issues = data ? findIssues(data) : [];
  logProgress(operationId, "model", synthesisRoute.routeKey, `阶段 2/3 · ${synthesisRoute.model} 正在聚类分析 ${samples.length} 份有效卷`, { templateId: template.id });
  const disableSynthesisThinking = /deepseek/i.test(synthesisRoute.model) && !synthesisRoute.reasoningEffort;
  if (data && issues.length && issues.every((issue) => /正例.*未列为成员|证据编号无效|必须有一个非反例/.test(issue))) {
    const initialDraft = data;
    const targets = data.findings.filter(({ id }) => issues.some((issue) => issue.startsWith(`${id}: `)));
    const exampleSchema = z.strictObject({
      replacements: z.array(z.strictObject({ id: z.string(), examples: synthesisSchema.shape.findings.element.shape.examples }))
    });
    const { data: repaired } = await callStructured(synthesisRoute.config, {
      model: synthesisRoute.model,
      routeKey: synthesisRoute.routeKey,
      ...(disableSynthesisThinking ? { disableDeepSeekThinking: true } : {}),
      system: "按指定物理发现选取卷面例证。只能从各发现列出的成员卷中选择正例，逐字复制卷号和证据编号。每条发现输出一到两个正例，counterexample 一律为 false。",
      prompt: JSON.stringify({
        targets: targets.map((finding) => ({
          id: finding.id,
          conclusion: finding.conclusion,
          candidates: samples.filter((sample) => finding.members.includes(sample.sampleId) && sample.evidence.length)
        }))
      }),
      schemaName: "history_annotation_synthesis_examples",
      schema: jsonSchema(exampleSchema),
      operationId,
      validate: (raw) => {
        const { replacements } = exampleSchema.parse(raw);
        const byId = new Map(replacements.map((replacement) => [replacement.id, replacement.examples]));
        if (byId.size !== targets.length || targets.some(({ id }) => !byId.has(id))) {
          throw new Error("代表证据修正缺少对应发现");
        }
        const corrected = {
          ...initialDraft,
          findings: initialDraft.findings.map((finding) => ({
            ...finding, examples: byId.get(finding.id) ?? finding.examples
          }))
        };
        const remainingIssues = findIssues(corrected);
        if (remainingIssues.length) throw new Error(remainingIssues.join("；"));
        return corrected;
      }
    });
    data = repaired;
    await saveAtomic(draftFile, data);
    issues = [];
  }
  for (let pass = 0; pass < 3 && (!data || issues.length); pass++) {
    const repairing = data !== undefined;
    const instructions = [
      "输出最多 8 条价值最高、证据充分的发现（唯一编号 F01, F02...），覆盖所有存在实质失分的小问。",
      "卷号与证据编号必须逐字照抄；每条至少包含 1 份有证据的成员正例（counterexample=false），可按需配 1 份对照样本。",
      `主发现分母统一填 ["ALL_EFFECTIVE"]，denominatorCount 填 ${samples.length}，memberCount 必须等于 members 长度。`,
      "严格区分不同物理错因机理，只输出本次卷面资料能够直接证实的结论。"
    ];
    ({ data } = await callStructured(synthesisRoute.config, {
      model: synthesisRoute.model,
      routeKey: synthesisRoute.routeKey,
      reasoningEffort: synthesisRoute.reasoningEffort,
      ...(repairing || disableSynthesisThinking ? { disableDeepSeekThinking: true } : {}),
      system: synthesisPrompt,
      prompt: JSON.stringify({
        question, samples, instructions,
        ...(repairing ? { draft: data, issues, repairInstruction: "逐条修正校验差异。保留可靠发现；无法核实者可删除，至少保留一条有证据的发现。" } : {})
      }),
      schemaName: "history_annotation_synthesis",
      schema: jsonSchema(synthesisSchema),
      operationId,
      validate: (raw) => synthesisSchema.parse(raw)
    }));
    await saveAtomic(draftFile, data);
    issues = findIssues(data);
    if (issues.length) logProgress(operationId, "model", synthesisRoute.routeKey, `${synthesisRoute.model} 聚类校验待修正 ${issues.length} 处`, { templateId: template.id });
  }
  if (!data || issues.length) throw new Error(`全题错因聚类仍有校验差异（${synthesisRoute.model}）：${issues.slice(0, 4).join("；")}`);
  throwIfOperationCancelled(operationId);
  await saveAtomic(file, data);
  return {
    digest: synthesisHash,
    data: briefingInput(data),
    sampleRecords,
    annotationModel: annotationRoute.model,
    synthesisModel: synthesisRoute.model
  };
}
