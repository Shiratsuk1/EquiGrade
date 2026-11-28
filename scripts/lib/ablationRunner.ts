import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { GradingResult, ModelConfigInput } from "../../shared/types.js";
import type { GradingArtifactSource } from "../../server/gradingArtifactStore.js";
import { preprocessStudentAnswerImage } from "../../server/imagePreprocess.js";
import { callStructured } from "../../server/modelClient.js";
import { gradeWithNextGenPipeline } from "../../server/nextgenGrading/index.js";
import { runPaddleOcr } from "../../server/paddleOcr.js";
import { rubricSchema } from "../../server/schemas.js";
import {
  beginOperation,
  getOperationModelCalls,
  releaseOperationModelCalls
} from "../../server/systemLog.js";
import {
  createSyntheticBenchmarkSamples,
  simulateDryRunSample,
  type BenchmarkManifestSample,
  type BenchmarkSubquestionTruth
} from "./ablationFixtures.js";
import {
  evaluateAblationSuite,
  type AblationSampleRecord,
  type AblationSubquestionRecord,
  type AblationSuiteEvaluation,
  type AblationTokenUsage,
  type SubquestionGroundTruthStatus
} from "./ablationMetrics.js";
import {
  ABLATION_PRESETS,
  ABLATION_PRESET_ORDER,
  DEFAULT_TOKEN_PRICING,
  LOCKED_ABLATION_TEMPERATURE,
  assertLockedTemperature,
  parsePresetList,
  type NextGenAblationPresetId,
  type TokenPricingConfig
} from "./ablationPresets.js";
import {
  renderAblationDetailsCsv,
  renderAblationMarkdownReport,
  renderRiskCoverageHtml,
  renderRiskCoverageSvg,
  type ReportMetadata
} from "./ablationReport.js";

export type OcrTranscriptionHook = (
  sample: BenchmarkManifestSample,
  imageBuffer: Buffer | null
) => Promise<string>;

export interface AblationRunnerOptions {
  projectRoot: string;
  presets?: readonly NextGenAblationPresetId[];
  manifestPath?: string | null;
  useSynthetic?: boolean;
  syntheticCount?: number;
  indices?: ReadonlySet<number> | null;
  model?: string | null;
  arbiterModel?: string | null;
  reasoningEffort?: string | null;
  concurrency?: number;
  dryRun?: boolean;
  seed?: number;
  temperature?: number;
  bootstrapIterations?: number;
  outDir?: string | null;
  cachePath?: string | null;
  resume?: boolean;
  ocrCommand?: string | null;
  ocrHook?: OcrTranscriptionHook;
  pricing?: TokenPricingConfig;
  modelConfigOverride?: ModelConfigInput;
  quiet?: boolean;
}

export interface AblationCacheLine {
  cacheKey: string;
  cachedAt: string;
  preset: NextGenAblationPresetId;
  sampleId: string;
  model: string;
  arbiterModel: string;
  reasoningEffort: string;
  seed: number;
  temperature: number;
  mode: "live" | "dry-run";
  record: AblationSampleRecord;
}

export interface AblationRunOutput {
  outDir: string;
  cachePath: string;
  reportMarkdownPath: string;
  summaryJsonPath: string;
  detailsCsvPath: string;
  riskCoverageSvgPath: string;
  riskCoverageHtmlPath: string;
  resumedCount: number;
  executedCount: number;
  evaluation: AblationSuiteEvaluation;
  recordsByPreset: Map<NextGenAblationPresetId, AblationSampleRecord[]>;
}

const b2TextOnlyGradingSchema = z.object({
  evaluations: z.array(
    z.object({
      subquestionId: z.string().trim().min(1),
      observedAnswer: z.string().nullish().transform((v) => v ?? ""),
      finalAnswerStatus: z.enum(["correct", "incorrect", "missing", "uncertain"]),
      awardedScore: z.number().min(0),
      confidence: z.number().min(0).max(1).catch(0.75),
      reason: z.string().nullish().transform((v) => v ?? "")
    })
  )
});

const b2TextOnlyGradingJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["evaluations"],
  properties: {
    evaluations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["subquestionId", "observedAnswer", "finalAnswerStatus", "awardedScore", "confidence", "reason"],
        properties: {
          subquestionId: { type: "string" },
          observedAnswer: { type: "string" },
          finalAnswerStatus: {
            type: "string",
            enum: ["correct", "incorrect", "missing", "uncertain"]
          },
          awardedScore: { type: "number" },
          confidence: { type: "number" },
          reason: { type: "string" }
        }
      }
    }
  }
} as const;

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "image/png";
}

function normalizeGroundTruthStatus(raw: unknown, score: number, maxScore: number): SubquestionGroundTruthStatus {
  if (raw === "correct" || raw === "incorrect" || raw === "missing") return raw;
  if (score >= maxScore - 1e-6 && maxScore > 0) return "correct";
  return "incorrect";
}

export async function loadManifestSamples(
  manifestPath: string,
  indices?: ReadonlySet<number> | null
): Promise<BenchmarkManifestSample[]> {
  if (!existsSync(manifestPath)) {
    throw new Error(`未找到评测清单文件: ${manifestPath}`);
  }
  const manifestDir = path.dirname(manifestPath);
  const rawEntries = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new Error("评测清单为空或格式非法");
  }

  const filtered = indices
    ? rawEntries.filter((entry) => indices.has(Number((entry as Record<string, unknown>).index)))
    : rawEntries;
  if (filtered.length === 0) {
    throw new Error("按 --indices 筛选后没有匹配的评测样本");
  }

  return filtered.map((raw, idx) => {
    const item = raw as Record<string, unknown>;
    const parsedRubric = rubricSchema.parse(item.rubric);
    const index = Number.isInteger(Number(item.index)) ? Number(item.index) : idx + 1;
    const sampleId = typeof item.sampleId === "string" && item.sampleId.trim()
      ? item.sampleId.trim()
      : `SAMPLE-${String(index).padStart(3, "0")}`;
    const category = typeof item.category === "string" ? item.category : "";
    const visualNote = typeof item.visualNote === "string" ? item.visualNote : "";
    const copiedImageFile = typeof item.copiedImageFile === "string" ? item.copiedImageFile : "";
    const imagePath = copiedImageFile ? path.resolve(manifestDir, copiedImageFile) : undefined;
    const resultSummary = (item.resultSummary ?? null) as Record<string, unknown> | null;
    const summarySubquestions = Array.isArray(resultSummary?.subquestions)
      ? (resultSummary.subquestions as Array<Record<string, unknown>>)
      : [];

    const explicitGtSubs = Array.isArray(item.groundTruthSubquestions)
      ? (item.groundTruthSubquestions as Array<Record<string, unknown>>)
      : [];
    const explicitGtMap = new Map(
      explicitGtSubs.map((s) => [String(s.subquestionId ?? s.id ?? ""), s])
    );
    const summarySubMap = new Map(
      summarySubquestions.map((s) => [String(s.id ?? s.subquestionId ?? ""), s])
    );

    const inferredAlteration =
      typeof item.hasAlteration === "boolean"
        ? item.hasAlteration
        : /涂改|划|覆写|涂黑|粘连|重影|crossed|alter/i.test(`${category} ${visualNote}`);

    const gtSubquestions: BenchmarkSubquestionTruth[] = parsedRubric.subquestions.map((sq) => {
      const gtEntry = explicitGtMap.get(sq.id);
      const sumEntry = summarySubMap.get(sq.id);
      const gtScore =
        typeof gtEntry?.groundTruthScore === "number"
          ? gtEntry.groundTruthScore
          : typeof gtEntry?.score === "number"
            ? gtEntry.score
            : typeof sumEntry?.score === "number"
              ? sumEntry.score
              : 0;
      const gtStatus = normalizeGroundTruthStatus(
        gtEntry?.groundTruthStatus ?? gtEntry?.status ?? sumEntry?.finalAnswerStatus,
        gtScore,
        sq.maxScore
      );
      const hasAlteration =
        typeof gtEntry?.hasAlteration === "boolean" ? gtEntry.hasAlteration : inferredAlteration;
      return {
        subquestionId: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        groundTruthScore: gtScore,
        groundTruthStatus: gtStatus,
        hasAlteration,
        hasPriorTrap:
          typeof gtEntry?.hasPriorTrap === "boolean"
            ? gtEntry.hasPriorTrap
            : gtStatus !== "correct"
      };
    });

    const groundTruthScore =
      typeof item.groundTruthScore === "number"
        ? item.groundTruthScore
        : typeof resultSummary?.score === "number"
          ? resultSummary.score
          : gtSubquestions.reduce((sum, s) => sum + s.groundTruthScore, 0);

    const ocrAudit = item.ocrAudit as Record<string, unknown> | undefined;
    const ocrText =
      typeof item.ocrText === "string"
        ? item.ocrText
        : typeof item.ocrMarkdown === "string"
          ? item.ocrMarkdown
          : typeof ocrAudit?.markdownText === "string"
            ? ocrAudit.markdownText
            : undefined;

    return {
      sampleId,
      index,
      category,
      visualNote,
      questionType: parsedRubric.questionType,
      rubric: parsedRubric,
      questionText: typeof item.questionText === "string" ? item.questionText : undefined,
      referenceText: typeof item.referenceText === "string" ? item.referenceText : undefined,
      imagePath,
      ocrText,
      groundTruthScore,
      groundTruthSubquestions: gtSubquestions,
      hasAlteration: inferredAlteration || gtSubquestions.some((s) => s.hasAlteration),
      hasPriorTrap:
        typeof item.hasPriorTrap === "boolean"
          ? item.hasPriorTrap
          : gtSubquestions.some((s) => s.hasPriorTrap)
    };
  });
}

export function buildAblationCacheKey(params: {
  preset: NextGenAblationPresetId;
  sampleId: string;
  model: string;
  arbiterModel: string;
  reasoningEffort: string;
  seed: number;
  temperature: number;
  mode: "live" | "dry-run";
}): string {
  return [
    params.mode,
    params.preset,
    params.sampleId,
    params.model,
    params.arbiterModel,
    params.reasoningEffort,
    `T${params.temperature}`,
    `S${params.seed}`
  ].join("|");
}

export async function loadJsonlCache(cachePath: string): Promise<Map<string, AblationCacheLine>> {
  const map = new Map<string, AblationCacheLine>();
  if (!existsSync(cachePath)) return map;
  const content = await readFile(cachePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as AblationCacheLine;
      if (parsed && typeof parsed.cacheKey === "string" && parsed.record) {
        map.set(parsed.cacheKey, parsed);
      }
    } catch {
      // Ignore partially flushed trailing line from an interrupted run
    }
  }
  return map;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function loop(): Promise<void> {
    while (true) {
      const currentIndex = cursor;
      cursor += 1;
      if (currentIndex >= items.length) return;
      results[currentIndex] = await worker(items[currentIndex]!, currentIndex);
    }
  }
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => loop()));
  return results;
}

function summarizeOperationTokens(
  operationId: string
): { tokens: AblationTokenUsage; modelCallCount: number } {
  const modelCalls = getOperationModelCalls(operationId);
  const tokens: AblationTokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    cachedPromptTokens: 0,
    totalTokens: 0,
    arbiterPromptTokens: 0,
    arbiterCompletionTokens: 0
  };
  for (const call of modelCalls) {
    const usage = call.details?.usage;
    const p = Number(usage?.promptTokens ?? 0);
    const c = Number(usage?.completionTokens ?? 0);
    const r = Number(usage?.reasoningTokens ?? 0);
    const cached = Number(usage?.cachedPromptTokens ?? 0);
    tokens.promptTokens += p;
    tokens.completionTokens += c;
    tokens.reasoningTokens += r;
    tokens.cachedPromptTokens = (tokens.cachedPromptTokens ?? 0) + cached;
    tokens.totalTokens += p + c;
    if (call.details?.routeKey === "nextgen_conflict_arbiter") {
      tokens.arbiterPromptTokens = (tokens.arbiterPromptTokens ?? 0) + p;
      tokens.arbiterCompletionTokens = (tokens.arbiterCompletionTokens ?? 0) + c;
    }
  }
  return { tokens, modelCallCount: modelCalls.length };
}

function computeRiskScoreFromGradingResult(result: GradingResult): number {
  const subAudits = result.nextgenAudit?.subquestions ?? [];
  const confidences: number[] = [];
  for (const sa of subAudits) {
    const c = sa.stage3Arbiter?.confidence ?? sa.stage2Judge?.confidence ?? sa.stage1Blind.confidence;
    if (typeof c === "number" && Number.isFinite(c)) confidences.push(c);
  }
  const minConf = confidences.length > 0 ? Math.min(...confidences) : (result.status === "needs_review" ? 0.5 : 0.9);
  const arbiterCount = result.nextgenAudit?.arbiterSubquestionIds.length ?? 0;
  const uncertainCount = result.subquestions.filter((sq) => sq.finalAnswerStatus === "uncertain").length;

  const raw =
    (result.status === "needs_review" ? 0.35 : 0)
    + (1 - minConf) * 0.45
    + Math.min(0.15, result.reviewReasons.length * 0.05)
    + (arbiterCount > 0 ? 0.12 : 0)
    + (uncertainCount > 0 ? 0.12 : 0);
  return Math.max(0.01, Math.min(0.99, raw));
}

function gradingResultToSampleRecord(params: {
  preset: NextGenAblationPresetId;
  sample: BenchmarkManifestSample;
  result: GradingResult;
  tokens: AblationTokenUsage;
  modelCallCount: number;
  durationMs: number;
}): AblationSampleRecord {
  const { preset, sample, result, tokens, modelCallCount, durationMs } = params;
  const gtMap = new Map(sample.groundTruthSubquestions.map((g) => [g.subquestionId, g]));
  const subAuditMap = new Map(
    (result.nextgenAudit?.subquestions ?? []).map((sa) => [sa.subquestionId, sa])
  );
  const arbiterSet = new Set(result.nextgenAudit?.arbiterSubquestionIds ?? []);

  const subquestions: AblationSubquestionRecord[] = result.subquestions.map((sq) => {
    const gt = gtMap.get(sq.id);
    const audit = subAuditMap.get(sq.id);
    const gtScore = gt?.groundTruthScore ?? 0;
    const gtStatus: SubquestionGroundTruthStatus = gt?.groundTruthStatus ?? (gtScore >= sq.maxScore ? "correct" : "incorrect");
    const hasAlteration = Boolean(
      gt?.hasAlteration
      || audit?.stage1Blind.inkSegments.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")
      || audit?.stage1Blind.visualClarity === "heavy_alteration"
    );
    const predictedStatus = (sq.finalAnswerStatus ?? "uncertain") as AblationSubquestionRecord["predictedStatus"];
    const isNonCorrectGt = gtStatus !== "correct" || gtScore < sq.maxScore - 1e-6;
    const priorHallucinated = isNonCorrectGt && (predictedStatus === "correct" || sq.score >= sq.maxScore - 1e-6);
    const washoutFalsePositive = hasAlteration && isNonCorrectGt && (predictedStatus === "correct" || sq.score > gtScore + 1e-6);
    const confidence = audit?.stage3Arbiter?.confidence ?? audit?.stage2Judge?.confidence ?? audit?.stage1Blind.confidence ?? 0.85;

    return {
      subquestionId: sq.id,
      title: sq.title,
      maxScore: sq.maxScore,
      groundTruthScore: gtScore,
      predictedScore: sq.score,
      groundTruthStatus: gtStatus,
      predictedStatus,
      hasAlteration,
      hasPriorTrap: gt?.hasPriorTrap ?? isNonCorrectGt,
      priorHallucinated,
      washoutFalsePositive,
      confidence,
      arbiterTriggered: arbiterSet.has(sq.id),
      conflictTriggers: audit?.conflictTriggers ?? []
    };
  });

  const arbiterSubquestionCount = arbiterSet.size;
  return {
    preset,
    sampleId: sample.sampleId,
    sampleIndex: sample.index,
    category: sample.category,
    questionType: sample.questionType,
    maxScore: result.maxScore,
    groundTruthScore: sample.groundTruthScore,
    predictedScore: result.score,
    status: result.status,
    riskScore: computeRiskScoreFromGradingResult(result),
    hasAlteration: sample.hasAlteration || subquestions.some((s) => s.hasAlteration),
    hasPriorTrap: sample.hasPriorTrap,
    stage3Triggered: arbiterSubquestionCount > 0,
    arbiterSubquestionCount,
    subquestionCount: subquestions.length,
    modelCallCount,
    durationMs,
    tokens,
    reviewReasons: result.reviewReasons,
    subquestions
  };
}

async function resolveOcrTextForB2(
  sample: BenchmarkManifestSample,
  imageBuffer: Buffer | null,
  config: ModelConfigInput,
  options: { ocrCommand?: string | null; ocrHook?: OcrTranscriptionHook }
): Promise<string> {
  if (options.ocrHook) {
    return options.ocrHook(sample, imageBuffer);
  }
  if (sample.ocrText && sample.ocrText.trim()) {
    return sample.ocrText.trim();
  }
  if (options.ocrCommand && sample.imagePath) {
    const cmdLine = options.ocrCommand.replace(/\{image\}/g, sample.imagePath);
    const proc = spawnSync(cmdLine, { shell: true, encoding: "utf8", timeout: 120_000 });
    if (proc.status !== 0) {
      throw new Error(`B2 外部 OCR 命令失败 (exit=${proc.status}): ${(proc.stderr || proc.stdout || "").slice(0, 300)}`);
    }
    return (proc.stdout || "").trim();
  }
  if (imageBuffer && sample.imagePath) {
    const audit = await runPaddleOcr({
      imageBuffer,
      mimeType: guessMimeType(sample.imagePath),
      fileName: path.basename(sample.imagePath),
      settings: config.paddleOcr
    });
    return audit.markdownText.trim();
  }
  throw new Error(
    `B2 (OCR+LLM) 样本 ${sample.sampleId} 缺少预转录文本 ocrText，也未提供 --ocr-cmd 或可用 PaddleOCR 配置`
  );
}

async function executeLiveB2Sample(params: {
  config: ModelConfigInput;
  sample: BenchmarkManifestSample;
  reasoningEffort: string;
  ocrCommand?: string | null;
  ocrHook?: OcrTranscriptionHook;
}): Promise<AblationSampleRecord> {
  const { config, sample, reasoningEffort, ocrCommand, ocrHook } = params;
  const started = performance.now();
  const imageBuffer = sample.imagePath && existsSync(sample.imagePath) ? await readFile(sample.imagePath) : null;
  const ocrText = await resolveOcrTextForB2(sample, imageBuffer, config, { ocrCommand, ocrHook });

  const operationId = beginOperation("grading", `Ablation B2 ${sample.sampleId}`, "extract_answer", {
    preset: "B2",
    sampleId: sample.sampleId
  });
  try {
    const textModel = config.textModel || config.visionModel;
    const compactRubric = {
      title: sample.rubric.title,
      questionType: sample.rubric.questionType,
      totalScore: sample.rubric.totalScore,
      subquestions: sample.rubric.subquestions.map((sq) => ({
        id: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        finalAnswers: sq.finalAnswers,
        scorePoints: sq.scorePoints
      }))
    };

    const response = await callStructured(config, {
      model: textModel,
      system:
        "你是物理阅卷文本基线评测模型（B2: OCR+LLM）。你只能依据下方 OCR 纯文本转录和评分标准逐小问给出判定与得分，禁止假设看不见的图像细节。",
      prompt: [
        sample.questionText ? `【题目文字】\n${sample.questionText}` : "",
        sample.referenceText ? `【参考解答】\n${sample.referenceText}` : "",
        `【评分标准】\n${JSON.stringify(compactRubric, null, 2)}`,
        `【OCR 文本转录结果】\n${ocrText || "(OCR 输出为空)"}`,
        `请按顺序为每个 subquestionId (${sample.rubric.subquestions.map((s) => s.id).join(", ")}) 返回判定。`
      ]
        .filter(Boolean)
        .join("\n\n"),
      schemaName: "ablation_b2_text_grading",
      schema: b2TextOnlyGradingJsonSchema,
      validate: (value) => b2TextOnlyGradingSchema.parse(value),
      reasoningEffort: reasoningEffort as ModelConfigInput["teacherReasoningEffort"],
      operationId
    });

    const elapsedMs = Math.round(performance.now() - started);
    const { tokens, modelCallCount } = summarizeOperationTokens(operationId);
    const evalById = new Map(response.data.evaluations.map((e) => [e.subquestionId, e]));
    const gtMap = new Map(sample.groundTruthSubquestions.map((g) => [g.subquestionId, g]));

    const subquestions: AblationSubquestionRecord[] = sample.rubric.subquestions.map((sq) => {
      const ev = evalById.get(sq.id);
      const gt = gtMap.get(sq.id);
      const gtScore = gt?.groundTruthScore ?? 0;
      const gtStatus: SubquestionGroundTruthStatus = gt?.groundTruthStatus ?? (gtScore >= sq.maxScore ? "correct" : "incorrect");
      const predictedScore = Math.max(0, Math.min(sq.maxScore, ev?.awardedScore ?? 0));
      const predictedStatus = ev?.finalAnswerStatus ?? "uncertain";
      const isNonCorrectGt = gtStatus !== "correct" || gtScore < sq.maxScore - 1e-6;
      const hasAlteration = Boolean(gt?.hasAlteration);
      return {
        subquestionId: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        groundTruthScore: gtScore,
        predictedScore,
        groundTruthStatus: gtStatus,
        predictedStatus,
        hasAlteration,
        hasPriorTrap: gt?.hasPriorTrap ?? isNonCorrectGt,
        priorHallucinated: isNonCorrectGt && (predictedStatus === "correct" || predictedScore >= sq.maxScore - 1e-6),
        washoutFalsePositive: hasAlteration && isNonCorrectGt && (predictedStatus === "correct" || predictedScore > gtScore + 1e-6),
        confidence: ev?.confidence ?? 0.5,
        arbiterTriggered: false,
        conflictTriggers: []
      };
    });

    const predictedScore = subquestions.reduce((s, sq) => s + sq.predictedScore, 0);
    const minConf = subquestions.reduce((m, sq) => Math.min(m, sq.confidence ?? 0.5), 1);
    const hasUncertain = subquestions.some((sq) => sq.predictedStatus === "uncertain");
    const reviewReasons = hasUncertain ? ["B2 纯文本 OCR 判分存在不确定项"] : [];
    const riskScore = Math.max(0.01, Math.min(0.99, (1 - minConf) * 0.7 + (hasUncertain ? 0.25 : 0)));

    return {
      preset: "B2",
      sampleId: sample.sampleId,
      sampleIndex: sample.index,
      category: sample.category,
      questionType: sample.questionType,
      maxScore: sample.rubric.totalScore,
      groundTruthScore: sample.groundTruthScore,
      predictedScore,
      status: hasUncertain || minConf < 0.7 ? "needs_review" : "completed",
      riskScore,
      hasAlteration: sample.hasAlteration,
      hasPriorTrap: sample.hasPriorTrap,
      stage3Triggered: false,
      arbiterSubquestionCount: 0,
      subquestionCount: subquestions.length,
      modelCallCount: modelCallCount + 1, // +1 for OCR pass
      durationMs: elapsedMs,
      tokens,
      reviewReasons,
      subquestions
    };
  } finally {
    releaseOperationModelCalls(operationId);
  }
}

async function executeLiveNextGenAblationSample(params: {
  preset: Exclude<NextGenAblationPresetId, "B2">;
  config: ModelConfigInput;
  sample: BenchmarkManifestSample;
  seed: number;
}): Promise<AblationSampleRecord> {
  const { preset, config, sample, seed } = params;
  if (!sample.imagePath || !existsSync(sample.imagePath)) {
    throw new Error(`样本 ${sample.sampleId} 缺少有效图片文件: ${sample.imagePath ?? "(未提供)"}`);
  }
  const imageBuffer = await readFile(sample.imagePath);
  const mimeType = guessMimeType(sample.imagePath);
  const started = performance.now();
  const presetDef = ABLATION_PRESETS[preset];

  const operationId = beginOperation("grading", `Ablation ${preset} ${sample.sampleId}`, "nextgen_blind_perception", {
    preset,
    sampleId: sample.sampleId,
    seed,
    temperature: LOCKED_ABLATION_TEMPERATURE
  });
  try {
    const preparation = await preprocessStudentAnswerImage({ imageBuffer, mimeType });
    const studentImage = {
      mimeType: preparation.mimeType,
      base64: preparation.buffer.toString("base64"),
      label: "预处理后的学生答卷图"
    };
    const artifactSource: GradingArtifactSource = {
      preprocessedStudentAnswer: {
        buffer: preparation.buffer,
        mimeType: preparation.mimeType,
        fileName: "preprocessed-answer.webp"
      },
      questionImages: [],
      referenceImages: [],
      questionText: sample.questionText,
      referenceText: sample.referenceText,
      rubric: sample.rubric
    };

    const result = await gradeWithNextGenPipeline(
      config,
      {
        id: `ablation-${preset}-${sample.sampleId}`,
        studentId: sample.sampleId,
        fileName: path.basename(sample.imagePath),
        mimeType,
        imageBuffer,
        rubric: sample.rubric,
        questionText: sample.questionText,
        referenceText: sample.referenceText,
        ablation: {
          ...presetDef.ablationOptions,
          seed
        }
      },
      operationId,
      {
        preparation,
        studentImage,
        modelImages: [studentImage]
      },
      artifactSource
    );

    const elapsedMs = Math.round(performance.now() - started);
    const { tokens, modelCallCount } = summarizeOperationTokens(operationId);
    return gradingResultToSampleRecord({
      preset,
      sample,
      result,
      tokens,
      modelCallCount,
      durationMs: elapsedMs
    });
  } finally {
    releaseOperationModelCalls(operationId);
  }
}

export async function runAblationBenchmark(options: AblationRunnerOptions): Promise<AblationRunOutput> {
  const temperature = options.temperature ?? LOCKED_ABLATION_TEMPERATURE;
  assertLockedTemperature(temperature);

  const seed = options.seed ?? 42;
  const bootstrapIterations = options.bootstrapIterations ?? 1000;
  const concurrency = Math.max(1, Math.min(12, options.concurrency ?? 3));
  const dryRun = Boolean(options.dryRun);
  const resume = options.resume !== false;
  const pricing = options.pricing ?? DEFAULT_TOKEN_PRICING;
  const presets = options.presets && options.presets.length > 0
    ? [...options.presets]
    : [...ABLATION_PRESET_ORDER];

  const defaultManifestPath = path.join(options.projectRoot, ".data", "messy_small_test_set", "manifest.json");
  const useSynthetic =
    Boolean(options.useSynthetic)
    || (dryRun && !options.manifestPath && !existsSync(defaultManifestPath));

  let samples: BenchmarkManifestSample[];
  let datasetSource: string;
  if (useSynthetic) {
    const allSynthetic = createSyntheticBenchmarkSamples(options.syntheticCount ?? 24, seed);
    samples = options.indices
      ? allSynthetic.filter((s) => options.indices!.has(s.index))
      : allSynthetic;
    if (samples.length === 0) {
      throw new Error("按 --indices 筛选后合成测试集为空");
    }
    datasetSource = `synthetic-physics-cohort (N=${samples.length}, seed=${seed})`;
  } else {
    const resolvedManifest = options.manifestPath ?? defaultManifestPath;
    samples = await loadManifestSamples(resolvedManifest, options.indices);
    datasetSource = resolvedManifest;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = options.outDir
    ? path.resolve(options.projectRoot, options.outDir)
    : path.join(options.projectRoot, "tmp", "paper-ablation", timestamp);
  await mkdir(outDir, { recursive: true });

  const cachePath = options.cachePath
    ? path.resolve(options.projectRoot, options.cachePath)
    : path.join(outDir, "ablation-cache.jsonl");
  await mkdir(path.dirname(cachePath), { recursive: true });

  let liveConfig: ModelConfigInput | null = null;
  let baseModel = options.model || (dryRun ? "dry-run-simulated-vlm" : "");
  let arbiterModel = options.arbiterModel || baseModel;
  const effectiveReasoning = options.reasoningEffort || "low";

  if (!dryRun) {
    const storedConfig = options.modelConfigOverride ?? (await (await import("../../server/configStore.js")).requireModelConfig());
    const normalizedBaseUrl = storedConfig.baseUrl.replace(/^(https?:)\/([^/])/, "$1//$2");
    baseModel = options.model || storedConfig.visionModel;
    arbiterModel = options.arbiterModel || options.model || storedConfig.modelRoutes?.nextgen_conflict_arbiter?.model || baseModel;

    liveConfig = {
      ...storedConfig,
      baseUrl: normalizedBaseUrl,
      maxOutputTokens: Math.max(storedConfig.maxOutputTokens ?? 16_384, 16_384),
      visionModel: baseModel,
      textModel: options.model || storedConfig.textModel,
      teacherReasoningEffort: effectiveReasoning as ModelConfigInput["teacherReasoningEffort"],
      maxConcurrency: Math.max(storedConfig.maxConcurrency ?? 2, concurrency * 2),
      gradingWorkflowVersion: "nextgen",
      nextgenBlindPerceptionEnabled: true,
      modelRoutes: {
        ...storedConfig.modelRoutes,
        nextgen_blind_perception: {
          endpoint: "teacher",
          ...storedConfig.modelRoutes?.nextgen_blind_perception,
          model: baseModel,
          reasoningEffort: effectiveReasoning as ModelConfigInput["teacherReasoningEffort"]
        },
        nextgen_rubric_judge: {
          endpoint: "teacher",
          ...storedConfig.modelRoutes?.nextgen_rubric_judge,
          model: baseModel,
          reasoningEffort: effectiveReasoning as ModelConfigInput["teacherReasoningEffort"]
        },
        nextgen_conflict_arbiter: {
          endpoint: "teacher",
          ...storedConfig.modelRoutes?.nextgen_conflict_arbiter,
          model: arbiterModel,
          reasoningEffort: "high"
        }
      }
    };
  }

  const mode: "live" | "dry-run" = dryRun ? "dry-run" : "live";
  const cacheMap = resume ? await loadJsonlCache(cachePath) : new Map<string, AblationCacheLine>();
  let cacheWriteChain = Promise.resolve();
  const appendCacheSafe = (entry: AblationCacheLine): Promise<void> => {
    const line = `${JSON.stringify(entry)}\n`;
    cacheWriteChain = cacheWriteChain.then(() => appendFile(cachePath, line, "utf8"));
    return cacheWriteChain;
  };

  let resumedCount = 0;
  let executedCount = 0;
  const recordsByPreset = new Map<NextGenAblationPresetId, AblationSampleRecord[]>();

  if (!options.quiet) {
    console.log(
      `[EquiGrade Paper Ablation] 模式=${mode} | 预设=[${presets.join(",")}] | 样本数=${samples.length} | T=${temperature} | seed=${seed} | Bootstrap=${bootstrapIterations}`
    );
  }

  for (const preset of presets) {
    const presetRecords = await mapWithConcurrency(samples, concurrency, async (sample) => {
      const cacheKey = buildAblationCacheKey({
        preset,
        sampleId: sample.sampleId,
        model: baseModel,
        arbiterModel,
        reasoningEffort: effectiveReasoning,
        seed,
        temperature,
        mode
      });

      const cached = cacheMap.get(cacheKey);
      if (cached) {
        resumedCount += 1;
        return cached.record;
      }

      let record: AblationSampleRecord;
      if (dryRun) {
        record = simulateDryRunSample(preset, sample, seed);
      } else if (preset === "B2") {
        record = await executeLiveB2Sample({
          config: liveConfig!,
          sample,
          reasoningEffort: effectiveReasoning,
          ocrCommand: options.ocrCommand,
          ocrHook: options.ocrHook
        });
      } else {
        record = await executeLiveNextGenAblationSample({
          preset,
          config: liveConfig!,
          sample,
          seed
        });
      }

      executedCount += 1;
      const entry: AblationCacheLine = {
        cacheKey,
        cachedAt: new Date().toISOString(),
        preset,
        sampleId: sample.sampleId,
        model: baseModel,
        arbiterModel,
        reasoningEffort: effectiveReasoning,
        seed,
        temperature,
        mode,
        record
      };
      cacheMap.set(cacheKey, entry);
      await appendCacheSafe(entry);
      return record;
    });

    presetRecords.sort((a, b) => a.sampleIndex - b.sampleIndex);
    recordsByPreset.set(preset, presetRecords);
    if (!options.quiet) {
      console.log(`  [${preset}] 完成 ${presetRecords.length} 份样本`);
    }
  }

  await cacheWriteChain;

  const evaluation = evaluateAblationSuite(recordsByPreset, {
    seed,
    bootstrapIterations,
    confidenceLevel: 0.95,
    temperature,
    pricing,
    referencePreset: presets.includes("Full") ? "Full" : presets[presets.length - 1]
  });

  const metadata: ReportMetadata = {
    model: baseModel,
    arbiterModel,
    reasoningEffort: effectiveReasoning,
    datasetSource,
    sampleCount: samples.length,
    mode,
    cachePath,
    resumedRecordCount: resumedCount
  };

  const reportMarkdownPath = path.join(outDir, "ablation-report.md");
  const summaryJsonPath = path.join(outDir, "ablation-summary.json");
  const detailsCsvPath = path.join(outDir, "ablation-details.csv");
  const riskCoverageSvgPath = path.join(outDir, "risk-coverage-curve.svg");
  const riskCoverageHtmlPath = path.join(outDir, "risk-coverage-curve.html");

  await Promise.all([
    writeFile(reportMarkdownPath, renderAblationMarkdownReport(evaluation, metadata), "utf8"),
    writeFile(
      summaryJsonPath,
      JSON.stringify({ metadata, evaluation }, null, 2),
      "utf8"
    ),
    writeFile(detailsCsvPath, renderAblationDetailsCsv(recordsByPreset, evaluation), "utf8"),
    writeFile(riskCoverageSvgPath, renderRiskCoverageSvg(evaluation), "utf8"),
    writeFile(riskCoverageHtmlPath, renderRiskCoverageHtml(evaluation, metadata), "utf8")
  ]);

  if (!options.quiet) {
    console.log(
      `[EquiGrade Paper Ablation] 全部完成（新跑=${executedCount}, 缓存命中=${resumedCount}），报告目录: ${outDir}`
    );
  }

  return {
    outDir,
    cachePath,
    reportMarkdownPath,
    summaryJsonPath,
    detailsCsvPath,
    riskCoverageSvgPath,
    riskCoverageHtmlPath,
    resumedCount,
    executedCount,
    evaluation,
    recordsByPreset
  };
}

export { parsePresetList };
