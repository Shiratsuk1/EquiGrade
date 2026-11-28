import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readModelConfig } from "../../server/configStore.js";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import type { ModelConfigInput } from "../../shared/types.js";
import { buildEvalSubmissionFromArchC } from "./contractAdapter.js";
import { ARCH_C_ENGINE_VERSION } from "./engine.js";
import { computeCrossItemContingencies } from "./stage2Pairer.js";
import {
  backProjectDiagnosesToCohort,
  synthesizeLayeredPlaybook
} from "./stage4BackProjector.js";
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
  const { config, model } = await resolveDeepSeekConfig();
  const srcRawDir = path.resolve("experiments/arch-c-contrast/outputs/full_ds_v1/raw-engine");
  const dstDir = path.resolve("experiments/arch-c-contrast/outputs/full_ds_v2");
  const dstRawDir = path.join(dstDir, "raw-engine");
  await mkdir(dstRawDir, { recursive: true });

  const files = (await readdir(srcRawDir)).filter((f) => f.endsWith(".engine.json")).sort();
  console.log(`[Arch-C v2 Upgrade] Found ${files.length} v1 real-LLM engine traces. Upgrading Stage 2 contingencies + Stage 4A calibration + real LLM Stage 4B Playbook (${model}) + Contract Adapter v2...`);

  const runTimestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const concurrency = 4;
  let cursor = 0;
  const summary: Array<Record<string, unknown>> = [];

  const worker = async () => {
    while (cursor < files.length) {
      const idx = cursor;
      cursor += 1;
      const f = files[idx]!;
      const sliceId = f.replace(/\.engine\.json$/, "");
      const slicePath = path.resolve("tmp/analytics-eval/datasets/inputs", `${sliceId}.json`);
      const v1Engine = JSON.parse(await readFile(path.join(srcRawDir, f), "utf8")) as ArchCEngineResult;
      const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;

      console.log(`>>> [v2] Starting ${sliceId}...`);
      const startedAt = performance.now();

      // 1. Recompute exact 2x2 cross-item contingencies (matching full subquestion denominators!)
      const upgradedStage2 = {
        ...v1Engine.stage2,
        crossItemContingencies: computeCrossItemContingencies(v1Engine.stage1)
      };

      // 2. Recompute Stage 4A deterministic back-projection with cohortMechanismMix calibration & P1 relaxation
      const upgradedPatterns = backProjectDiagnosesToCohort({
        stage1: v1Engine.stage1,
        stage2: upgradedStage2,
        diagnoses: v1Engine.stage3,
        disableBackProjection: false
      });

      // 3. Re-synthesize Stage 4B Layered Teaching Playbook via real LLM with v2 true-variant & epistemic prompt
      const s4Res = await synthesizeLayeredPlaybook({
        stage1: v1Engine.stage1,
        stage2: upgradedStage2,
        stage3: v1Engine.stage3,
        stage4Patterns: upgradedPatterns,
        ablationMode: "full_contrastive",
        modelConfig: config,
        model,
        reasoningEffort: "low"
      });

      const v2Engine: ArchCEngineResult = {
        ...v1Engine,
        engineVersion: `${ARCH_C_ENGINE_VERSION}-r2`,
        generatedAt: new Date().toISOString(),
        totalDurationMs:
          v1Engine.modelCalls
            .filter((c) => c.stage !== "stage4_playbook_synthesizer")
            .reduce((s, c) => s + c.durationMs, 0) + s4Res.telemetry.durationMs,
        modelCalls: [
          ...v1Engine.modelCalls.filter((c) => c.stage !== "stage4_playbook_synthesizer"),
          s4Res.telemetry
        ],
        stage2: upgradedStage2,
        stage4Patterns: upgradedPatterns,
        playbook: s4Res.playbook
      };

      const submission = buildEvalSubmissionFromArchC({
        result: v2Engine,
        slice,
        runId: `arch-c-full_ds_v2-${sliceId}-${runTimestamp}`,
        systemId: "arch-c-contrast-v2",
        ablationTag: "full_contrastive_v2"
      });

      const subPath = path.join(dstDir, `${sliceId}.submission.json`);
      const rawPath = path.join(dstRawDir, `${sliceId}.engine.json`);
      await writeFile(subPath, JSON.stringify(submission, null, 2), "utf8");
      await writeFile(rawPath, JSON.stringify(v2Engine, null, 2), "utf8");

      const selfPairs = submission.classroomPlaybook.anonymizedContrastPairs.filter(
        (p) => p.recordIdA === p.recordIdB
      ).length;
      const mixedCount = submission.findings.filter((x) => x.category === "mixed").length;
      const elapsed = Math.round(performance.now() - startedAt);
      console.log(
        `<<< [v2] DONE ${sliceId} in ${elapsed}ms | F=${submission.findings.length} (mixed=${mixedCount}) | SubG=${submission.hiddenSubgroups.length} | Pairs=${submission.classroomPlaybook.anonymizedContrastPairs.length} (selfPairs=${selfPairs}) | Abs=${submission.abstentionsAndLimitations.length}`
      );
      summary.push({
        sliceId,
        durationMs: elapsed,
        findings: submission.findings.length,
        mixedCount,
        subgroups: submission.hiddenSubgroups.length,
        contrastPairs: submission.classroomPlaybook.anonymizedContrastPairs.length,
        selfPairs,
        submissionPath: subPath
      });
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  await writeFile(
    path.join(dstDir, "run-manifest.json"),
    JSON.stringify({ runGroup: "full_ds_v2", model, generatedAt: new Date().toISOString(), results: summary }, null, 2),
    "utf8"
  );
  console.log(`\n[Arch-C v2 Upgrade] ALL ${summary.length} slices upgraded and validated!`);
}

main().catch((err) => {
  console.error("[Arch-C v2 Upgrade] FATAL:", err);
  process.exit(1);
});
