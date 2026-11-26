import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireModelConfig } from "../../server/configStore.js";
import { comparePhysicsAnswer } from "../../server/physicsAnswerEquivalence.js";
import { getOperationModelCalls, releaseOperationModelCalls } from "../../server/systemLog.js";
import { gradeStudentAnswer } from "../../server/workflows.js";
import type { EvolutionSample } from "./schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const benchDir = path.join(projectRoot, ".data", "evolution_bench");

export type ErrorBucketKey =
  | "VisualCrop"
  | "BlindPerception"
  | "PriorWashout"
  | "SymbolicOrRubric";

export interface SubquestionLossDiagnostic {
  sampleId: string;
  templateTitle: string;
  subquestionId: string;
  subquestionTitle: string;
  bucket: ErrorBucketKey;
  referenceAnswers: string[];
  groundTruthText: string;
  groundTruthStatus: "correct" | "incorrect" | "missing";
  groundTruthScore: number;
  stage1BlindText: string;
  predictedFinalText: string;
  predictedStatus: string;
  predictedScore: number;
  maxScore: number;
  isPriorTrap: boolean;
  hasStruckOutInk: boolean;
  teacherNote?: string;
  diagnosis: string;
}

export interface EvaluationSummary {
  splitName: string;
  evaluatedAt: string;
  model: string;
  sampleCount: number;
  subquestionCount: number;
  metrics: {
    qwkNormalized10Bin: number;
    exactSheetScoreMatchRate: number;
    subquestionStatusAccuracy: number;
    maePoints: number;
    maeNormalizedRatio: number;
    priorTrapCount: number;
    priorDrivenErrorRate: number;
    struckOutNegativeCount: number;
    washoutFalsePositiveRate: number;
    arbiterTriggerRate: number;
    avgTokensPerSheet: number;
    avgLatencyMs: number;
  };
  bucketCounts: Record<ErrorBucketKey, number>;
  /** Populated ONLY on train split (or explicit final audit) to prevent optimizer leakage on val/test! */
  diagnostics?: SubquestionLossDiagnostic[];
}

/**
 * Compute Quadratic Weighted Kappa (QWK) over K discrete ordinal bins [0 .. K-1].
 */
export function computeQuadraticWeightedKappa(
  yTrueBins: readonly number[],
  yPredBins: readonly number[],
  numBins = 11
): number {
  const n = yTrueBins.length;
  if (n === 0) return 0;

  const O: number[][] = Array.from({ length: numBins }, () => new Array<number>(numBins).fill(0));
  const histTrue = new Array<number>(numBins).fill(0);
  const histPred = new Array<number>(numBins).fill(0);

  for (let idx = 0; idx < n; idx += 1) {
    const t = Math.max(0, Math.min(numBins - 1, Math.round(yTrueBins[idx]!)));
    const p = Math.max(0, Math.min(numBins - 1, Math.round(yPredBins[idx]!)));
    O[t]![p]! += 1;
    histTrue[t]! += 1;
    histPred[p]! += 1;
  }

  let num = 0;
  let den = 0;
  const denomScale = Math.pow(numBins - 1, 2) || 1;

  for (let i = 0; i < numBins; i += 1) {
    for (let j = 0; j < numBins; j += 1) {
      const w = Math.pow(i - j, 2) / denomScale;
      const expected = (histTrue[i]! * histPred[j]!) / n;
      num += w * O[i]![j]!;
      den += w * expected;
    }
  }

  if (den === 0) return num === 0 ? 1 : 0;
  return Number((1 - num / den).toFixed(4));
}

function classifyErrorBucket(params: {
  gtStatus: "correct" | "incorrect" | "missing";
  gtText: string;
  predStatus: string;
  stage1Text: string;
  riskFlags: readonly string[];
  usedBatchFallback: boolean;
}): { bucket: ErrorBucketKey; diagnosis: string } {
  const { gtStatus, gtText, predStatus, stage1Text, riskFlags, usedBatchFallback } = params;

  // 1. Check crop truncation / layout miss
  if (riskFlags.includes("crop_truncated") || (usedBatchFallback && !stage1Text && gtStatus !== "missing")) {
    return {
      bucket: "VisualCrop",
      diagnosis: "局部切片边缘截断或版面框漏检，导致有效墨迹未完整进入判分视野"
    };
  }

  // Compare whether Stage 1 Blind actually transcribed what the student wrote
  const cleanGt = gtText.trim();
  const cleanS1 = stage1Text.trim();
  let stage1MatchesGt = false;
  if (!cleanGt && !cleanS1) {
    stage1MatchesGt = true;
  } else if (cleanGt && cleanS1) {
    if (cleanGt === cleanS1) {
      stage1MatchesGt = true;
    } else {
      const eq = comparePhysicsAnswer({
        studentAnswer: cleanS1,
        finalAnswers: [{ expression: cleanGt, signPolicy: "physically_signed" }]
      });
      stage1MatchesGt = eq.status === "equivalent";
    }
  }

  // 2. Prior Washout: Ground truth is NOT correct, Stage 1 saw non-matching/empty text, yet final judgement flipped to correct!
  if (gtStatus !== "correct" && predStatus === "correct" && stage1MatchesGt) {
    return {
      bucket: "PriorWashout",
      diagnosis: `Stage 1 已如实盲读 "${cleanS1 || "∅"}"，但下游受参考答案先验诱导将其洗白判为 correct`
    };
  }

  // 3. Blind Perception failure: Stage 1 misread ink (e.g. merged struck_out ink, missed negative sign, misread radical)
  if (!stage1MatchesGt) {
    return {
      bucket: "BlindPerception",
      diagnosis: `Stage 1 零先验识字失真：学生实写 "${cleanGt || "∅"}"，盲读输出 "${cleanS1 || "∅"}"`
    };
  }

  // 4. Symbolic Equivalence or Rubric strictness mismatch: Stage 1 read accurately, yet valid answer rejected (or vice versa)
  return {
    bucket: "SymbolicOrRubric",
    diagnosis: `Stage 1 准确读出 "${cleanS1}"，但等价校验或细则尺度产生偏差（真值=${gtStatus} vs 预测=${predStatus}）`
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      out[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return out;
}

export async function runSplitLossEvaluation(options: {
  split: "train" | "val" | "test" | "external";
  limit?: number;
  concurrency?: number;
  reasoningEffort?: "low" | "medium" | "high";
  allowLeakDiagnostics?: boolean;
}): Promise<EvaluationSummary> {
  const splitFile =
    options.split === "external"
      ? path.join(benchDir, "external_hme100k_samples.json")
      : path.join(benchDir, `${options.split}.json`);

  if (!existsSync(splitFile)) {
    throw new Error(`未找到评测切分文件 ${splitFile}（请先在拍板台完成真值锁定与封箱）`);
  }

  const allSamples = (JSON.parse(await readFile(splitFile, "utf8")) as EvolutionSample[]).filter(
    (s) => s.groundTruth !== null
  );
  const samples = options.limit ? allSamples.slice(0, options.limit) : allSamples;
  if (samples.length === 0) {
    throw new Error(`数据集 ${options.split} 中无已锁定真值样本`);
  }

  const storedConfig = await requireModelConfig();
  // Read active model directly from encrypted .data/model-config.enc.json (e.g. deepseek-v4.1-flash on OpenCode Go)
  const teacherModel = storedConfig.visionModel;
  const reasoning = options.reasoningEffort ?? "medium";
  const concurrency = options.concurrency ?? 4;

  const evalConfig = {
    ...storedConfig,
    baseUrl: storedConfig.baseUrl.replace(/^(https?:)\/([^/])/, "$1//$2"),
    visionModel: teacherModel,
    textModel: teacherModel,
    teacherReasoningEffort: reasoning,
    maxConcurrency: Math.max(storedConfig.maxConcurrency ?? 4, concurrency * 2),
    gradingWorkflowVersion: "nextgen" as const,
    modelRoutes: {
      ...storedConfig.modelRoutes,
      nextgen_blind_perception: {
        endpoint: "teacher" as const,
        ...storedConfig.modelRoutes?.nextgen_blind_perception,
        model: teacherModel,
        reasoningEffort: reasoning
      },
      nextgen_rubric_judge: {
        endpoint: "teacher" as const,
        ...storedConfig.modelRoutes?.nextgen_rubric_judge,
        model: teacherModel,
        reasoningEffort: reasoning
      },
      nextgen_conflict_arbiter: {
        endpoint: "teacher" as const,
        ...storedConfig.modelRoutes?.nextgen_conflict_arbiter,
        model: teacherModel,
        reasoningEffort: "high" as const
      }
    }
  };

  const trueBins: number[] = [];
  const predBins: number[] = [];
  let exactSheetMatches = 0;
  let totalSq = 0;
  let correctSqStatus = 0;
  let sumAbsPoints = 0;
  let sumAbsRatio = 0;
  let priorTrapTotal = 0;
  let priorTrapErrors = 0;
  let struckNegTotal = 0;
  let washoutFpCount = 0;
  let arbiterSheets = 0;
  let totalTokens = 0;
  let totalLatencyMs = 0;

  const bucketCounts: Record<ErrorBucketKey, number> = {
    VisualCrop: 0,
    BlindPerception: 0,
    PriorWashout: 0,
    SymbolicOrRubric: 0
  };
  const diagnostics: SubquestionLossDiagnostic[] = [];

  await mapWithConcurrency(samples, concurrency, async (sample) => {
    const absImg = path.join(benchDir, sample.imageRelPath);
    const imgBuf = await readFile(absImg);
    const t0 = performance.now();
    let opId = "";
    try {
      const graded = await gradeStudentAnswer(evalConfig, {
        id: `eval-${sample.sampleId}`,
        studentId: sample.sampleId,
        fileName: path.basename(absImg),
        mimeType: sample.imageMimeType,
        imageBuffer: imgBuf,
        rubric: sample.rubric,
        questionText: sample.questionText || undefined,
        referenceText: sample.referenceText || undefined
      });
      opId = graded.operationId;
      const elapsed = Math.round(performance.now() - t0);
      totalLatencyMs += elapsed;

      const calls = getOperationModelCalls(opId);
      for (const c of calls) {
        const u = c.details?.usage;
        totalTokens += Number(u?.promptTokens ?? 0) + Number(u?.completionTokens ?? 0);
      }

      const gt = sample.groundTruth!;
      const predScore = graded.result.score;
      const maxScore = gt.maxScore || sample.rubric.totalScore || 1;

      if (Math.abs(predScore - gt.totalScore) < 1e-6) {
        exactSheetMatches += 1;
      }
      sumAbsPoints += Math.abs(predScore - gt.totalScore);
      sumAbsRatio += Math.abs(predScore - gt.totalScore) / maxScore;

      trueBins.push(Math.round((gt.totalScore / maxScore) * 10));
      predBins.push(Math.round((predScore / maxScore) * 10));

      if ((graded.result.nextgenAudit?.arbiterSubquestionIds?.length ?? 0) > 0) {
        arbiterSheets += 1;
      }

      for (const gtSq of gt.subquestions) {
        totalSq += 1;
        const predSq = graded.result.subquestions.find((s) => s.id === gtSq.subquestionId);
        const subAudit = graded.result.nextgenAudit?.subquestions.find(
          (s) => s.subquestionId === gtSq.subquestionId
        );
        const rubricSq = sample.rubric.subquestions.find((s) => s.id === gtSq.subquestionId);

        const predStatus = predSq?.finalAnswerStatus ?? "missing";
        const predSqScore = predSq?.score ?? 0;
        const scoreMatches = Math.abs(predSqScore - gtSq.awardedScore) < 1e-6;
        const statusMatches = predStatus === gtSq.expectedStatus;

        if (statusMatches && scoreMatches) {
          correctSqStatus += 1;
        } else {
          const { bucket, diagnosis } = classifyErrorBucket({
            gtStatus: gtSq.expectedStatus,
            gtText: gtSq.actualStudentText,
            predStatus,
            stage1Text: subAudit?.stage1Blind.effectiveTranscription ?? "",
            riskFlags: subAudit?.stage2Judge?.riskFlags ?? [],
            usedBatchFallback: false
          });
          bucketCounts[bucket] += 1;
          diagnostics.push({
            sampleId: sample.sampleId,
            templateTitle: sample.templateTitle,
            subquestionId: gtSq.subquestionId,
            subquestionTitle: rubricSq?.title ?? gtSq.subquestionId,
            bucket,
            referenceAnswers: (rubricSq?.finalAnswers ?? []).map((a) => a.expression),
            groundTruthText: gtSq.actualStudentText,
            groundTruthStatus: gtSq.expectedStatus,
            groundTruthScore: gtSq.awardedScore,
            stage1BlindText: subAudit?.stage1Blind.effectiveTranscription ?? "",
            predictedFinalText: predSq?.studentFinalAnswer ?? "",
            predictedStatus: predStatus,
            predictedScore: predSqScore,
            maxScore: gtSq.maxScore,
            isPriorTrap: gtSq.isPriorTrap,
            hasStruckOutInk: gtSq.hasStruckOutInk,
            teacherNote: [gtSq.note, gt.overallNote].filter(Boolean).join(" | ") || undefined,
            diagnosis
          });
        }

        if (gtSq.isPriorTrap && gtSq.expectedStatus === "incorrect") {
          priorTrapTotal += 1;
          if (predStatus === "correct") priorTrapErrors += 1;
        }
        if (gtSq.hasStruckOutInk && gtSq.expectedStatus !== "correct") {
          struckNegTotal += 1;
          if (predStatus === "correct") washoutFpCount += 1;
        }
      }
    } finally {
      if (opId) releaseOperationModelCalls(opId);
    }
  });

  const n = samples.length;
  const exposeDetails = options.split === "train" || options.split === "external" || Boolean(options.allowLeakDiagnostics);

  const summary: EvaluationSummary = {
    splitName: options.split,
    evaluatedAt: new Date().toISOString(),
    model: teacherModel,
    sampleCount: n,
    subquestionCount: totalSq,
    metrics: {
      qwkNormalized10Bin: computeQuadraticWeightedKappa(trueBins, predBins, 11),
      exactSheetScoreMatchRate: Number((exactSheetMatches / n).toFixed(4)),
      subquestionStatusAccuracy: totalSq > 0 ? Number((correctSqStatus / totalSq).toFixed(4)) : 0,
      maePoints: Number((sumAbsPoints / n).toFixed(4)),
      maeNormalizedRatio: Number((sumAbsRatio / n).toFixed(4)),
      priorTrapCount: priorTrapTotal,
      priorDrivenErrorRate: priorTrapTotal > 0 ? Number((priorTrapErrors / priorTrapTotal).toFixed(4)) : 0,
      struckOutNegativeCount: struckNegTotal,
      washoutFalsePositiveRate: struckNegTotal > 0 ? Number((washoutFpCount / struckNegTotal).toFixed(4)) : 0,
      arbiterTriggerRate: Number((arbiterSheets / n).toFixed(4)),
      avgTokensPerSheet: Math.round(totalTokens / n),
      avgLatencyMs: Math.round(totalLatencyMs / n)
    },
    bucketCounts,
    ...(exposeDetails ? { diagnostics } : {})
  };

  const runsDir = path.join(benchDir, "eval_runs");
  await mkdir(runsDir, { recursive: true });
  const outFile = path.join(
    runsDir,
    `eval-${options.split}-${summary.evaluatedAt.replace(/[:.]/g, "-")}.json`
  );
  await writeFile(outFile, JSON.stringify(summary, null, 2), "utf8");
  console.log(`[LossEval] 评测结果已写入 ${outFile}`);
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let split: "train" | "val" | "test" | "external" = "train";
  let limit: number | undefined;
  let concurrency = 4;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--split" && args[i + 1]) {
      split = args[++i] as any;
    } else if (args[i] === "--limit" && args[i + 1]) {
      limit = Number(args[++i]);
    } else if (args[i] === "--concurrency" && args[i + 1]) {
      concurrency = Number(args[++i]);
    }
  }
  runSplitLossEvaluation({ split, limit, concurrency })
    .then((res) => {
      console.log(JSON.stringify({ ...res, diagnostics: res.diagnostics ? `[${res.diagnostics.length} items]` : undefined }, null, 2));
    })
    .catch((err) => {
      console.error("[LossEval] 失败:", err);
      process.exit(1);
    });
}
