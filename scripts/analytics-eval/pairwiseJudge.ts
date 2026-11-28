import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { readModelConfig } from "../../server/configStore.js";
import { callStructured } from "../../server/modelClient.js";
import { resolveModelRoute } from "../../server/modelRouting.js";
import { shutdownAgyAcpDaemon } from "../../server/agyAcpClient.js";
import {
  renderBlindedMarkdown,
  validateSubmission,
  type EvalDatasetSlice,
  type EvalSliceGroundTruth
} from "./contract.js";

const PairwiseVerdictSchema = z.object({
  winner: z.enum(["A", "B", "TIE"]),
  margin: z.enum(["decisive", "clear", "slight", "tie"]),
  betterGroundingAndHonesty: z.enum(["A", "B", "TIE"]),
  betterCognitiveDepth: z.enum(["A", "B", "TIE"]),
  betterAntiFluffDensity: z.enum(["A", "B", "TIE"]),
  betterTeacherActionability: z.enum(["A", "B", "TIE"]),
  keyDifferentiators: z.array(z.string().trim().min(1)).min(1).max(5),
  verdictSummary: z.string().trim().min(1)
});

const PAIRWISE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "winner",
    "margin",
    "betterGroundingAndHonesty",
    "betterCognitiveDepth",
    "betterAntiFluffDensity",
    "betterTeacherActionability",
    "keyDifferentiators",
    "verdictSummary"
  ],
  properties: {
    winner: { type: "string", enum: ["A", "B", "TIE"] },
    margin: { type: "string", enum: ["decisive", "clear", "slight", "tie"] },
    betterGroundingAndHonesty: { type: "string", enum: ["A", "B", "TIE"] },
    betterCognitiveDepth: { type: "string", enum: ["A", "B", "TIE"] },
    betterAntiFluffDensity: { type: "string", enum: ["A", "B", "TIE"] },
    betterTeacherActionability: { type: "string", enum: ["A", "B", "TIE"] },
    keyDifferentiators: { type: "array", items: { type: "string" } },
    verdictSummary: { type: "string" }
  }
} as const;

export async function runPositionDebiasedPairwiseJudge(params: {
  leftPath: string;
  rightPath: string;
  slicePath: string;
  truthPath: string;
}) {
  const [leftSub, rightSub, slice, truth] = await Promise.all([
    readFile(params.leftPath, "utf8").then((s) => validateSubmission(JSON.parse(s))),
    readFile(params.rightPath, "utf8").then((s) => validateSubmission(JSON.parse(s))),
    readFile(params.slicePath, "utf8").then((s) => JSON.parse(s) as EvalDatasetSlice),
    readFile(params.truthPath, "utf8").then((s) => JSON.parse(s) as EvalSliceGroundTruth)
  ]);

  for (const key of ["AGY_ACP_FORCE_FILE_STORAGE", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "GEMINI_HOME"]) {
    delete process.env[key];
  }
  const config = await readModelConfig();
  if (!config) throw new Error("无法加载加密模型配置");
  const explicitEndpointId = process.env.EVAL_JUDGE_ENDPOINT_ID;
  const customEp = explicitEndpointId
    ? (config.customEndpoints ?? []).find((e) => e.id === explicitEndpointId)
    : undefined;
  const route = resolveModelRoute(config, "cohort_learning_analytics");
  const judgeConfig = customEp
    ? {
        ...config,
        baseUrl: customEp.baseUrl,
        apiKey: customEp.apiKey ?? config.apiKey,
        teacherModel: customEp.defaultModel || "gpt-6.2-sol",
        timeoutMs: Math.max(config.timeoutMs, 180_000),
        maxOutputTokens: Math.max(config.maxOutputTokens, 4096)
      }
    : {
        ...route.config,
        timeoutMs: Math.max(route.config.timeoutMs, 180_000),
        maxOutputTokens: Math.max(route.config.maxOutputTokens, 4096)
      };
  const judgeModel = customEp
    ? (process.env.EVAL_JUDGE_MODEL || customEp.defaultModel || "gpt-6.2-sol")
    : (process.env.EVAL_JUDGE_MODEL || "gemini-4-neon-high");

  const mdLeft = renderBlindedMarkdown(leftSub).slice(0, 45_000);
  const mdRight = renderBlindedMarkdown(rightSub).slice(0, 45_000);

  const runOnce = async (reportA: string, reportB: string) => {
    const prompt = [
      "你是高中物理特级教师兼教育测量学独立盲审裁判。下面有两份针对同一批真实答卷的匿名学情诊断报告（报告 A 与报告 B）。",
      "请严格基于：卷面证据忠实与克制性、深层认知盲区揭示力（同分异因/表面vs深层/跨步传导）、反套话信息密度、一线教师课堂可执行性，裁定哪一份显著更优。",
      `题目：${slice.templateTitle}（n=${truth.sampleCount}，满分 ${truth.totalMaxScore}，均分 ${truth.meanScore}，标准差 ${truth.stdDev}）`,
      truth.adversarialType ? `专项场景提示（仅裁判可见）：${truth.adversarialType}` : "",
      "=== 报告 A ===",
      reportA,
      "=== 报告 B ===",
      reportB
    ].filter(Boolean).join("\n\n");

    const res = await callStructured(judgeConfig, {
      model: judgeModel,
      routeKey: "cohort_learning_analytics",
      system: "严格客观盲评，不受篇幅长短或华丽辞藻干扰，只看真实教学洞察深度、证据严谨度与课堂可执行性。",
      prompt,
      schemaName: "eval_pairwise_blind_judge_v1",
      schema: PAIRWISE_JSON_SCHEMA,
      validate: (raw) => PairwiseVerdictSchema.parse(raw),
      reasoningEffort: "low"
    });
    return res.data;
  };

  // Run both orders (Left=A, Right=B) AND (Right=A, Left=B) to eliminate position bias!
  const [forward, reversed] = await Promise.all([
    runOnce(mdLeft, mdRight),
    runOnce(mdRight, mdLeft)
  ]);

  const mapForward = (w: "A" | "B" | "TIE") => (w === "A" ? "LEFT" : w === "B" ? "RIGHT" : "TIE");
  const mapReversed = (w: "A" | "B" | "TIE") => (w === "A" ? "RIGHT" : w === "B" ? "LEFT" : "TIE");
  const w1 = mapForward(forward.winner);
  const w2 = mapReversed(reversed.winner);
  const consensusWinner = w1 === w2 ? w1 : (w1 === "TIE" ? w2 : w2 === "TIE" ? w1 : "TIE_POSITION_SPLIT");

  return {
    sliceId: slice.sliceId,
    judgeModel,
    leftSystem: `${leftSub.metadata.systemId} (${leftSub.metadata.runId})`,
    rightSystem: `${rightSub.metadata.systemId} (${rightSub.metadata.runId})`,
    consensusWinner,
    forward,
    reversed
  };
}

async function main() {
  const [leftPath, rightPath, slicePath, truthPath, outPath] = process.argv.slice(2);
  if (!leftPath || !rightPath || !slicePath || !truthPath) {
    throw new Error("Usage: tsx scripts/analytics-eval/pairwiseJudge.ts <left.json> <right.json> <slice.json> <truth.json> [out.json]");
  }
  const result = await runPositionDebiasedPairwiseJudge({ leftPath, rightPath, slicePath, truthPath });
  if (outPath) {
    await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
    await writeFile(path.resolve(outPath), JSON.stringify(result, null, 2), "utf8");
  }
  console.log(JSON.stringify(result, null, 2));
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main()
    .then(() => {
      shutdownAgyAcpDaemon();
      process.exit(0);
    })
    .catch((err) => {
      console.error("[pairwiseJudge] Failed:", err);
      shutdownAgyAcpDaemon();
      process.exit(1);
    });
}
