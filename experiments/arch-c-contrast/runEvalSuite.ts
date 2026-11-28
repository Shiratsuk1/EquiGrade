import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readModelConfig } from "../../server/configStore.js";
import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import type { ModelConfigInput, TeacherReasoningEffort } from "../../shared/types.js";
import { buildEvalSubmissionFromArchC } from "./contractAdapter.js";
import { runArchCDiagnosticEngine } from "./engine.js";
import type { ArchCAblationMode } from "./types.js";

interface ManifestItem {
  sliceId: string;
  templateId: string;
  templateTitle: string;
  questionType: "large" | "small";
  sampleCount: number;
  inputPath: string;
}

function parseArgs(argv: string[]) {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args.set(a.slice(2), next);
        i += 1;
      } else {
        args.set(a.slice(2), "true");
      }
    }
  }
  return args;
}

function sliceToTemplateSnapshot(slice: EvalDatasetSlice): AnalyticsTemplateSnapshot {
  return {
    id: slice.templateId,
    title: slice.templateTitle,
    builtIn: false,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date().toISOString(),
    questionText: slice.questionText,
    referenceText: slice.referenceText,
    rubric: slice.rubric,
    records: slice.records
  };
}

async function resolveRealEndpointConfig(endpointId: string, modelOverride?: string): Promise<{
  config: ModelConfigInput;
  model: string;
  endpointName: string;
}> {
  const stored = await readModelConfig();
  if (!stored) {
    throw new Error("未能在 .data/model-config.enc.json 中加载真实模型配置，中止执行（严禁 Mock）。");
  }
  const ep = (stored.customEndpoints ?? []).find((e) => e.id === endpointId);
  if (!ep) {
    const available = (stored.customEndpoints ?? []).map((e) => `${e.id}(${e.name}:${e.defaultModel})`).join(", ");
    throw new Error(`未找到指定端点 ${endpointId}。可用端点：${available}`);
  }
  const model = modelOverride || ep.defaultModel || stored.textModel;
  const config: ModelConfigInput = {
    ...stored,
    name: ep.name,
    baseUrl: ep.baseUrl,
    apiKey: ep.apiKey || stored.apiKey,
    textModel: model,
    visionModel: model,
    timeoutMs: Math.max(stored.timeoutMs || 120_000, 120_000),
    maxRetries: 2,
    maxConcurrency: 4,
    maxOutputTokens: Math.max(stored.maxOutputTokens || 32_768, 32_768),
    // Clear route overrides so callStructured uses our resolved endpoint cleanly
    modelRoutes: undefined
  };
  return { config, model, endpointName: ep.name };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const endpointId = args.get("endpoint") ?? "ep-477c9489"; // OpenCode Go deepseek-v4.1-flash (verified fast & free)
  const modelOverride = args.get("model");
  const reasoningEffort = (args.get("effort") ?? "low") as TeacherReasoningEffort;
  const ablationMode = (args.get("ablation") ?? "full_contrastive") as ArchCAblationMode;
  const runGroup = args.get("group") ?? ablationMode;
  const slicesFilter = args.get("slices")?.split(",").map((s) => s.trim()).filter(Boolean);
  const suite = args.get("suite") ?? "all"; // main | adversarial | cv | all
  const stage3Concurrency = Math.max(1, Number(args.get("concurrency") ?? "3"));
  const compactPairs = args.get("compact-pairs") !== "false";
  const manifestSuffix = args.get("manifest-suffix") ?? "";

  const { config, model, endpointName } = await resolveRealEndpointConfig(endpointId, modelOverride);
  console.log(`[Arch-C Runner] Endpoint: ${endpointName} (${endpointId}), Model: ${model}, Ablation: ${ablationMode}, Group: ${runGroup}`);

  const manifestPath = path.resolve("tmp/analytics-eval/datasets/manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as ManifestItem[];

  let targets = manifest;
  if (slicesFilter && slicesFilter.length > 0) {
    const set = new Set(slicesFilter);
    targets = manifest.filter((m) => set.has(m.sliceId));
  } else if (suite === "main") {
    targets = manifest.filter((m) => m.sliceId.startsWith("bench-"));
  } else if (suite === "adversarial") {
    targets = manifest.filter((m) => m.sliceId.startsWith("slice-eval-"));
  } else if (suite === "cv") {
    targets = manifest.filter((m) => m.sliceId.startsWith("cv-"));
  }

  if (targets.length === 0) {
    throw new Error("未匹配到任何数据集切片，请检查 --slices 或 --suite 参数。");
  }

  const outDir = path.resolve("experiments/arch-c-contrast/outputs", runGroup);
  const rawDir = path.join(outDir, "raw-engine");
  await mkdir(rawDir, { recursive: true });

  const resumeMode = args.get("resume") === "true";
  const runTimestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const summaryRows: Array<Record<string, unknown>> = [];

  for (const item of targets) {
    const subPath = path.join(outDir, `${item.sliceId}.submission.json`);
    const rawPath = path.join(rawDir, `${item.sliceId}.engine.json`);
    if (resumeMode) {
      try {
        await readFile(subPath, "utf8");
        console.log(`\n>>> Skipping already completed [${item.sliceId}] (--resume)`);
        continue;
      } catch {
        // Not yet generated
      }
    }
    const slice = JSON.parse(await readFile(item.inputPath, "utf8")) as EvalDatasetSlice;
    const template = sliceToTemplateSnapshot(slice);
    const runId = `arch-c-${runGroup}-${slice.sliceId}-${runTimestamp}`;
    console.log(`\n>>> Running [${slice.sliceId}] ${slice.templateTitle} (N=${slice.records.length}, type=${slice.questionType})...`);

    try {
      const engineResult = await runArchCDiagnosticEngine({
        template,
        modelConfig: config,
        model,
        ablationMode,
        reasoningEffort,
        stage1Options: { assumeRecordsAlreadyEffective: true },
        pairerOptions: compactPairs
          ? {
              maxPairsPerType: {
                same_score_divergent: 2,
                near_perfect_ceiling: 1,
                boundary_watershed: 2,
                cross_item_transfer: 1
              }
            }
          : undefined,
        stage3Concurrency
      });

      const submission = buildEvalSubmissionFromArchC({
        result: engineResult,
        slice,
        runId,
        systemId: ablationMode === "full_contrastive" ? "arch-c-contrast" : `arch-c-${ablationMode}`,
        ablationTag: ablationMode
      });

      await writeFile(subPath, JSON.stringify(submission, null, 2), "utf8");
      await writeFile(rawPath, JSON.stringify(engineResult, null, 2), "utf8");

      const row = {
        sliceId: slice.sliceId,
        sampleCount: slice.records.length,
        durationMs: engineResult.totalDurationMs,
        llmCalls: engineResult.modelCalls.length,
        pairsSelected: engineResult.stage2.selectedPairs.length,
        pairCounts: engineResult.stage2.pairCountsByType,
        abstainedPairs: engineResult.stage3.filter((d) => d.abstained).length,
        backProjectedPatterns: engineResult.stage4Patterns.length,
        findingsCount: submission.findings.length,
        hiddenSubgroupsCount: submission.hiddenSubgroups.length,
        contrastPairsCount: submission.classroomPlaybook.anonymizedContrastPairs.length,
        abstentionsCount: submission.abstentionsAndLimitations.length,
        submissionPath: subPath
      };
      summaryRows.push(row);
      console.log(
        `<<< DONE [${slice.sliceId}] ${engineResult.totalDurationMs}ms | calls=${row.llmCalls} | pairs=${row.pairsSelected} | patterns=${row.backProjectedPatterns} | findings=${row.findingsCount} | subgroups=${row.hiddenSubgroupsCount} | abstentions=${row.abstentionsCount}`
      );
    } catch (sliceErr) {
      const errMsg = sliceErr instanceof Error ? sliceErr.message : String(sliceErr);
      console.error(`!!! FAILED [${slice.sliceId}]: ${errMsg}`);
      summaryRows.push({ sliceId: slice.sliceId, status: "failed", error: errMsg });
    }
  }

  const indexPath = path.join(outDir, manifestSuffix ? `run-manifest-${manifestSuffix}.json` : "run-manifest.json");
  await writeFile(
    indexPath,
    JSON.stringify(
      {
        runGroup,
        ablationMode,
        endpointId,
        endpointName,
        model,
        generatedAt: new Date().toISOString(),
        results: summaryRows
      },
      null,
      2
    ),
    "utf8"
  );
  console.log(`\n[Arch-C Runner] Saved run manifest to: ${indexPath}`);
}

main().catch((err) => {
  console.error("[Arch-C Runner] FATAL:", err);
  process.exit(1);
});
