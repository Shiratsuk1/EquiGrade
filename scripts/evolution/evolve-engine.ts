import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { requireModelConfig } from "../../server/configStore.js";
import { comparePhysicsAnswer } from "../../server/physicsAnswerEquivalence.js";
import { callStructured } from "../../server/modelClient.js";
import { getOperationModelCalls, releaseOperationModelCalls } from "../../server/systemLog.js";
import { gradeStudentAnswer } from "../../server/workflows.js";
import type { ModelConfigInput, ModelRouteKey } from "../../shared/types.js";
import {
  computeQuadraticWeightedKappa,
  type ErrorBucketKey,
  type SubquestionLossDiagnostic
} from "./eval-grading-loss.js";
import type { EvolutionSample } from "./schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const benchDir = path.join(projectRoot, ".data", "evolution_bench");
const evoOutDir = path.join(benchDir, "evolution_runs");

const MAX_APPEND_CHARS = 1200;

interface PromptGenome {
  generation: number;
  label: string;
  blindPromptAppend: string;
  judgePromptAppend: string;
  rationale: string;
}

interface GenomeMetrics {
  qwk: number;
  subquestionAcc: number;
  maeRatio: number;
  pdeRate: number;
  washoutFpr: number;
  avgTokens: number;
  bucketCounts: Record<ErrorBucketKey, number>;
  diagnostics: SubquestionLossDiagnostic[];
}

const proposerSchema = z.object({
  rootCauseSummary: z.string(),
  candidates: z
    .array(
      z.object({
        label: z.string(),
        targetRoute: z.enum(["nextgen_blind_perception", "nextgen_rubric_judge"]),
        concisePromptAppend: z.string(),
        rationale: z.string()
      })
    )
    .min(1)
    .max(3)
});

const proposerJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["rootCauseSummary", "candidates"],
  properties: {
    rootCauseSummary: { type: "string" },
    candidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "targetRoute", "concisePromptAppend", "rationale"],
        properties: {
          label: { type: "string" },
          targetRoute: {
            type: "string",
            enum: ["nextgen_blind_perception", "nextgen_rubric_judge"]
          },
          concisePromptAppend: { type: "string" },
          rationale: { type: "string" }
        }
      }
    }
  }
};

function applyGenomeToConfig(baseConfig: ModelConfigInput, genome: PromptGenome): ModelConfigInput {
  const teacherModel = baseConfig.visionModel;
  const routes: NonNullable<ModelConfigInput["modelRoutes"]> = {
    ...baseConfig.modelRoutes,
    nextgen_blind_perception: {
      endpoint: "teacher",
      model: teacherModel,
      reasoningEffort: "medium",
      systemPrompt: genome.blindPromptAppend,
      systemPromptMode: "append"
    },
    nextgen_rubric_judge: {
      endpoint: "teacher",
      model: teacherModel,
      reasoningEffort: "medium",
      systemPrompt: genome.judgePromptAppend,
      systemPromptMode: "append"
    },
    nextgen_conflict_arbiter: {
      endpoint: "teacher",
      model: teacherModel,
      reasoningEffort: "high"
    }
  };

  return {
    ...baseConfig,
    baseUrl: baseConfig.baseUrl.replace(/^(https?:)\/([^/])/, "$1//$2"),
    visionModel: teacherModel,
    textModel: teacherModel,
    gradingWorkflowVersion: "nextgen",
    modelRoutes: routes
  };
}

async function evaluateGenomeOnSamples(
  baseConfig: ModelConfigInput,
  genome: PromptGenome,
  samples: readonly EvolutionSample[],
  concurrency: number,
  collectDiagnostics: boolean
): Promise<GenomeMetrics> {
  const cfg = applyGenomeToConfig(baseConfig, genome);
  const trueBins: number[] = [];
  const predBins: number[] = [];
  let totalSq = 0;
  let correctSq = 0;
  let sumAbsRatio = 0;
  let trapTotal = 0;
  let trapErr = 0;
  let struckTotal = 0;
  let washoutFp = 0;
  let totalTokens = 0;

  const bucketCounts: Record<ErrorBucketKey, number> = {
    VisualCrop: 0,
    BlindPerception: 0,
    PriorWashout: 0,
    SymbolicOrRubric: 0
  };
  const diagnostics: SubquestionLossDiagnostic[] = [];

  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, samples.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= samples.length) return;
      const sample = samples[idx]!;
      const absImg = path.join(benchDir, sample.imageRelPath);
      const imgBuf = await readFile(absImg);
      let opId = "";
      try {
        const graded = await gradeStudentAnswer(cfg, {
          id: `evo-g${genome.generation}-${sample.sampleId}`,
          studentId: sample.sampleId,
          fileName: path.basename(absImg),
          mimeType: sample.imageMimeType,
          imageBuffer: imgBuf,
          rubric: sample.rubric,
          questionText: sample.questionText || undefined,
          referenceText: sample.referenceText || undefined
        });
        opId = graded.operationId;
        for (const c of getOperationModelCalls(opId)) {
          const u = c.details?.usage;
          totalTokens += Number(u?.promptTokens ?? 0) + Number(u?.completionTokens ?? 0);
        }

        const gt = sample.groundTruth!;
        const maxScore = gt.maxScore || sample.rubric.totalScore || 1;
        const predScore = graded.result.score;
        sumAbsRatio += Math.abs(predScore - gt.totalScore) / maxScore;
        trueBins.push(Math.round((gt.totalScore / maxScore) * 10));
        predBins.push(Math.round((predScore / maxScore) * 10));

        for (const gtSq of gt.subquestions) {
          totalSq += 1;
          const predSq = graded.result.subquestions.find((s) => s.id === gtSq.subquestionId);
          const subAudit = graded.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === gtSq.subquestionId);
          const rubricSq = sample.rubric.subquestions.find((s) => s.id === gtSq.subquestionId);

          const predStatus = predSq?.finalAnswerStatus ?? "missing";
          const predSqScore = predSq?.score ?? 0;
          const ok = predStatus === gtSq.expectedStatus && Math.abs(predSqScore - gtSq.awardedScore) < 1e-6;
          if (ok) {
            correctSq += 1;
          } else {
            const s1 = (subAudit?.stage1Blind.effectiveTranscription ?? "").trim();
            const gtTxt = gtSq.actualStudentText.trim();
            const s1Match =
              (!gtTxt && !s1) ||
              gtTxt === s1 ||
              (Boolean(gtTxt && s1) &&
                comparePhysicsAnswer({
                  studentAnswer: s1,
                  finalAnswers: [{ expression: gtTxt, signPolicy: "physically_signed" }]
                }).status === "equivalent");

            let bucket: ErrorBucketKey = "SymbolicOrRubric";
            if ((subAudit?.stage2Judge?.riskFlags ?? []).includes("crop_truncated")) bucket = "VisualCrop";
            else if (gtSq.expectedStatus !== "correct" && predStatus === "correct" && s1Match) bucket = "PriorWashout";
            else if (!s1Match) bucket = "BlindPerception";

            bucketCounts[bucket] += 1;
            if (collectDiagnostics) {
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
                stage1BlindText: s1,
                predictedFinalText: predSq?.studentFinalAnswer ?? "",
                predictedStatus: predStatus,
                predictedScore: predSqScore,
                maxScore: gtSq.maxScore,
                isPriorTrap: gtSq.isPriorTrap,
                hasStruckOutInk: gtSq.hasStruckOutInk,
                teacherNote: [gtSq.note, gt.overallNote].filter(Boolean).join(" | ") || undefined,
                diagnosis: `[${bucket}] 真值(${gtSq.expectedStatus}·${gtSq.awardedScore}/${gtSq.maxScore}分: "${gtTxt || "∅"}") vs Stage1("${s1 || "∅"}") -> 终判(${predStatus}·${predSqScore}/${gtSq.maxScore}分: "${predSq?.studentFinalAnswer ?? ""}")${gtSq.note ? ` | 教师判分尺度批注: ${gtSq.note}` : ""}`
              });
            }
          }

          if (gtSq.isPriorTrap && gtSq.expectedStatus === "incorrect") {
            trapTotal += 1;
            if (predStatus === "correct") trapErr += 1;
          }
          if (gtSq.hasStruckOutInk && gtSq.expectedStatus !== "correct") {
            struckTotal += 1;
            if (predStatus === "correct") washoutFp += 1;
          }
        }
      } finally {
        if (opId) releaseOperationModelCalls(opId);
      }
    }
  });
  await Promise.all(workers);

  const n = samples.length || 1;
  return {
    qwk: computeQuadraticWeightedKappa(trueBins, predBins, 11),
    subquestionAcc: totalSq > 0 ? Number((correctSq / totalSq).toFixed(4)) : 0,
    maeRatio: Number((sumAbsRatio / n).toFixed(4)),
    pdeRate: trapTotal > 0 ? Number((trapErr / trapTotal).toFixed(4)) : 0,
    washoutFpr: struckTotal > 0 ? Number((washoutFp / struckTotal).toFixed(4)) : 0,
    avgTokens: Math.round(totalTokens / n),
    bucketCounts,
    diagnostics
  };
}

function isParetoSuperior(candidate: GenomeMetrics, champion: GenomeMetrics): boolean {
  const candSafetyRisk = candidate.pdeRate + candidate.washoutFpr;
  const champSafetyRisk = champion.pdeRate + champion.washoutFpr;

  if (candidate.qwk > champion.qwk + 0.005 && candSafetyRisk <= champSafetyRisk + 0.02) {
    return true;
  }
  if (Math.abs(candidate.qwk - champion.qwk) <= 0.005) {
    if (candSafetyRisk < champSafetyRisk - 0.01) return true;
    if (candidate.subquestionAcc > champion.subquestionAcc + 0.01 && candSafetyRisk <= champSafetyRisk) return true;
  }
  return false;
}

async function runEvolutionLoop() {
  const args = process.argv.slice(2);
  let generations = 3;
  let trainBatchSize = 24;
  let concurrency = 4;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--generations" && args[i + 1]) generations = Number(args[++i]);
    else if (args[i] === "--train-batch" && args[i + 1]) trainBatchSize = Number(args[++i]);
    else if (args[i] === "--concurrency" && args[i + 1]) concurrency = Number(args[++i]);
  }

  const trainPath = path.join(benchDir, "train.json");
  const valPath = path.join(benchDir, "val.json");
  if (!existsSync(trainPath) || !existsSync(valPath)) {
    throw new Error("缺少 train.json 或 val.json，请先在真值拍板台锁定真值并点击「分层封箱」");
  }

  const trainPool = (JSON.parse(await readFile(trainPath, "utf8")) as EvolutionSample[]).filter((s) => s.groundTruth);
  const valPool = (JSON.parse(await readFile(valPath, "utf8")) as EvolutionSample[]).filter((s) => s.groundTruth);

  await mkdir(evoOutDir, { recursive: true });
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const sessionDir = path.join(evoOutDir, runId);
  await mkdir(sessionDir, { recursive: true });

  const baseConfig = await requireModelConfig();
  const teacherModel = baseConfig.visionModel;

  let champion: PromptGenome = {
    generation: 0,
    label: "gen0-baseline",
    blindPromptAppend: "",
    judgePromptAppend: "",
    rationale: "内置零改动基线"
  };

  console.log(`[GEPA-Evolver] 在 Val 集 (${valPool.length} 份) 上测定 Generation 0 基线...`);
  let championVal = await evaluateGenomeOnSamples(baseConfig, champion, valPool, concurrency, false);
  console.log(`[GEPA-Evolver] Gen 0 Val 基线: QWK=${championVal.qwk}, 小问准确率=${championVal.subquestionAcc}, PDE=${championVal.pdeRate}, WashoutFPR=${championVal.washoutFpr}`);

  const ledger: any[] = [{ genome: champion, valMetrics: { ...championVal, diagnostics: undefined }, accepted: true }];

  for (let gen = 1; gen <= generations; gen += 1) {
    // Sample rotating mini-batch from trainPool
    const offset = ((gen - 1) * trainBatchSize) % Math.max(1, trainPool.length);
    const trainBatch: EvolutionSample[] = [];
    for (let k = 0; k < Math.min(trainBatchSize, trainPool.length); k += 1) {
      trainBatch.push(trainPool[(offset + k) % trainPool.length]!);
    }

    console.log(`\n[GEPA-Evolver] === Generation ${gen}/${generations}: 在 Train Mini-batch (${trainBatch.length} 份) 提取错因梯度 ===`);
    const trainEval = await evaluateGenomeOnSamples(baseConfig, champion, trainBatch, concurrency, true);
    if (trainEval.diagnostics.length === 0) {
      console.log(`[GEPA-Evolver] 当前 Train Batch 零错判，进入下一轮采样`);
      continue;
    }

    // Pick top error bucket
    const sortedBuckets = (Object.entries(trainEval.bucketCounts) as Array<[ErrorBucketKey, number]>).sort(
      (a, b) => b[1] - a[1]
    );
    const topBucket = sortedBuckets[0]![0];
    const focusCases = trainEval.diagnostics.filter((d) => d.bucket === topBucket).slice(0, 6);

    const proposerPrompt = [
      `当前正在对高中物理多模态阅卷引擎执行第 ${gen} 轮反射进化（GEPA / CARO 范式）。`,
      `当前冠军基因组提示词补丁：\n- Stage1 盲读追加 (${champion.blindPromptAppend.length}/${MAX_APPEND_CHARS} 字): ${champion.blindPromptAppend || "(空)"}\n- Stage2 判分追加 (${champion.judgePromptAppend.length}/${MAX_APPEND_CHARS} 字): ${champion.judgePromptAppend || "(空)"}`,
      `本轮 Train 集头号错因桶为 【${topBucket}】（共 ${sortedBuckets[0]![1]} 例），典型失败轨迹如下：\n${JSON.stringify(focusCases, null, 2)}`,
      `请归纳共性视觉/判分机制漏洞，并提出 2 个正交的候选系统提示词追加补丁（合并精简旧补丁，总长度严禁超过 ${MAX_APPEND_CHARS} 字符；严禁写入任何具体题目数字、具体答案如 "4√2" 或特判作弊规则，只能写通用物理/视觉审视原则！）。`
    ].join("\n\n");

    const proposal = await callStructured(
      {
        ...baseConfig,
        baseUrl: baseConfig.baseUrl.replace(/^(https?:)\/([^/])/, "$1//$2"),
        maxConcurrency: 4
      },
      {
        model: teacherModel,
        system:
          "你是多模态阅卷系统的进化架构优化器（GEPA Reflective Optimizer）。你的职责是从错例轨迹中提炼高度凝练、零过拟合的通用感知或判分准则，严禁堆砌特殊情况导致规则稀释。",
        prompt: proposerPrompt,
        schemaName: "gepa_prompt_proposal",
        schema: proposerJsonSchema,
        validate: (v) => proposerSchema.parse(v),
        reasoningEffort: "high"
      }
    );

    console.log(`[GEPA-Evolver] 错因反思摘要: ${proposal.data.rootCauseSummary}`);

    for (const cand of proposal.data.candidates.slice(0, 2)) {
      const trimmedPatch = cand.concisePromptAppend.trim().slice(0, MAX_APPEND_CHARS);
      const candGenome: PromptGenome = {
        generation: gen,
        label: `gen${gen}-${cand.label}`,
        blindPromptAppend:
          cand.targetRoute === "nextgen_blind_perception" ? trimmedPatch : champion.blindPromptAppend,
        judgePromptAppend:
          cand.targetRoute === "nextgen_rubric_judge" ? trimmedPatch : champion.judgePromptAppend,
        rationale: cand.rationale
      };

      console.log(`[GEPA-Evolver] 正在 Val 集评测候选 [${candGenome.label}] (路由=${cand.targetRoute})...`);
      const valMetrics = await evaluateGenomeOnSamples(baseConfig, candGenome, valPool, concurrency, false);
      const wins = isParetoSuperior(valMetrics, championVal);
      console.log(
        `  -> 候选结果: QWK=${valMetrics.qwk} (冠军 ${championVal.qwk}), Acc=${valMetrics.subquestionAcc}, PDE=${valMetrics.pdeRate}, Washout=${valMetrics.washoutFpr} => ${wins ? "✅ 晋级新冠军！" : "❌ 未超越冠军，回滚丢弃"}`
      );

      ledger.push({
        genome: candGenome,
        valMetrics: { ...valMetrics, diagnostics: undefined },
        accepted: wins
      });

      if (wins) {
        champion = candGenome;
        championVal = valMetrics;
        await writeFile(
          path.join(sessionDir, "champion_genome.json"),
          JSON.stringify({ champion, valMetrics: { ...championVal, diagnostics: undefined } }, null, 2),
          "utf8"
        );
      }
    }

    await writeFile(path.join(sessionDir, "evolution_ledger.json"), JSON.stringify(ledger, null, 2), "utf8");
  }

  console.log(`\n[GEPA-Evolver] 进化完成！最优冠军 [${champion.label}] 已保存至 ${sessionDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEvolutionLoop().catch((err) => {
    console.error("[GEPA-Evolver] 失败:", err);
    process.exit(1);
  });
}
