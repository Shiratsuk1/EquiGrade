import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readModelConfig } from "../../server/configStore.js";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import type { ModelConfigInput } from "../../shared/types.js";
import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import { buildEvalSubmissionFromArchC } from "./contractAdapter.js";
import { ARCH_C_ENGINE_VERSION, runArchCDiagnosticEngine } from "./engine.js";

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
import { computeCrossItemContingencies } from "./stage2Pairer.js";
import { backProjectDiagnosesToCohort } from "./stage4BackProjector.js";
import type { ArchCEngineResult } from "./types.js";

async function resolveDeepSeekConfig(): Promise<{ config: ModelConfigInput; model: string }> {
  const stored = await readModelConfig();
  if (!stored) throw new Error("无法加载真实模型配置 .data/model-config.enc.json");
  const ep = (stored.customEndpoints ?? []).find((e) => e.id === "ep-477c9489");
  if (!ep) throw new Error("未找到已验证端点 ep-477c9489");
  const model = ep.defaultModel || "deepseek-v4.1-flash";
  return {
    model,
    config: {
      ...stored,
      name: ep.name,
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey || stored.apiKey,
      textModel: model,
      visionModel: model,
      timeoutMs: Math.max(stored.timeoutMs || 180_000, 180_000),
      maxRetries: 2,
      maxConcurrency: 4,
      maxOutputTokens: Math.max(stored.maxOutputTokens || 32_768, 32_768),
      modelRoutes: undefined
    }
  };
}

async function main() {
  const dstDir = path.resolve("experiments/arch-c-contrast/outputs/full_ds_v2");
  const dstRawDir = path.join(dstDir, "raw-engine");
  const runTimestamp = new Date().toISOString().replace(/[:.]/g, "-");

  // Refresh ALL 15 slices deterministically from their fresh v2 real-LLM engine traces
  const fullRerunSet = new Set<string>([]);

  const rawFiles = (await readdir(dstRawDir)).filter((f) => f.endsWith(".engine.json")).sort();
  for (const f of rawFiles) {
    const sliceId = f.replace(/\.engine\.json$/, "");
    if (fullRerunSet.has(sliceId)) continue;
    const slicePath = path.resolve("tmp/analytics-eval/datasets/inputs", `${sliceId}.json`);
    const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
    const eng = JSON.parse(await readFile(path.join(dstRawDir, f), "utf8")) as ArchCEngineResult;

    const upgradedStage2 = {
      ...eng.stage2,
      crossItemContingencies: computeCrossItemContingencies(eng.stage1)
    };
    const upgradedPatterns = backProjectDiagnosesToCohort({
      stage1: eng.stage1,
      stage2: upgradedStage2,
      diagnoses: eng.stage3,
      disableBackProjection: false
    });
    const refreshedEng: ArchCEngineResult = {
      ...eng,
      engineVersion: `${ARCH_C_ENGINE_VERSION}-r2.1`,
      stage2: upgradedStage2,
      stage4Patterns: upgradedPatterns
    };

    const sub = buildEvalSubmissionFromArchC({
      result: refreshedEng,
      slice,
      runId: `arch-c-full_ds_v2-${sliceId}-${runTimestamp}`,
      systemId: "arch-c-contrast-v2",
      ablationTag: "full_contrastive_v2"
    });
    await writeFile(path.join(dstRawDir, f), JSON.stringify(refreshedEng, null, 2), "utf8");
    await writeFile(path.join(dstDir, `${sliceId}.submission.json`), JSON.stringify(sub, null, 2), "utf8");
    console.log(`[Refreshed] ${sliceId} | F=${sub.findings.length} SubG=${sub.hiddenSubgroups.length} Pairs=${sub.classroomPlaybook.anonymizedContrastPairs.length} Abs=${sub.abstentionsAndLimitations.length}`);
  }

  // 2. Full end-to-end real-LLM rerun on BOTH projectile CV halves in parallel with upgraded Stage 2 coverage diversity!
  const { config, model } = await resolveDeepSeekConfig();
  console.log(`\n[Full Rerun] Running cv-bench-small-projectile-half-a & half-b end-to-end with ${model}...`);
  await Promise.all(
    [...fullRerunSet].map(async (sliceId) => {
      const slicePath = path.resolve("tmp/analytics-eval/datasets/inputs", `${sliceId}.json`);
      const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
      const t0 = performance.now();
      const result = await runArchCDiagnosticEngine({
        template: sliceToTemplateSnapshot(slice),
        modelConfig: config,
        model,
        ablationMode: "full_contrastive",
        reasoningEffort: "low",
        stage1Options: { assumeRecordsAlreadyEffective: true },
        pairerOptions: {
          maxPairsPerType: {
            same_score_divergent: 2,
            near_perfect_ceiling: 1,
            boundary_watershed: 2,
            cross_item_transfer: 1
          }
        },
        stage3Concurrency: 3
      });
      const sub = buildEvalSubmissionFromArchC({
        result,
        slice,
        runId: `arch-c-full_ds_v2-${sliceId}-${runTimestamp}`,
        systemId: "arch-c-contrast-v2",
        ablationTag: "full_contrastive_v2"
      });
      await writeFile(path.join(dstRawDir, `${sliceId}.engine.json`), JSON.stringify(result, null, 2), "utf8");
      await writeFile(path.join(dstDir, `${sliceId}.submission.json`), JSON.stringify(sub, null, 2), "utf8");
      console.log(`[Full Rerun DONE] ${sliceId} in ${Math.round(performance.now() - t0)}ms | F=${sub.findings.length} (${sub.findings.map((x) => `${x.subquestionIds[0]}:${x.category}`).join(", ")})`);
    })
  );

  console.log("\n[Arch-C v2.1 Finalize] All 15 slices ready!");
}

main().catch((err) => {
  console.error("[Arch-C v2.1 Finalize] Fatal:", err);
  process.exit(1);
});
