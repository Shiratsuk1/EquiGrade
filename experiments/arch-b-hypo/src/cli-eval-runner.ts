import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadEvalSliceCohort } from "./data-loader.ts";
import { adaptArchBToEvalSubmission } from "./eval-adapter.ts";
import { resolveExperimentEndpoint, type ResolvedExperimentEndpoint } from "./llm-client.ts";
import { runStage1AnomalyProber } from "./stage1-anomaly-prober.ts";
import { runStage2HypothesisGenerator } from "./stage2-hypothesis-generator.ts";
import { buildBypassedStage3ForAblation, runStage3AdversarialFalsifier } from "./stage3-adversarial-falsifier.ts";
import { runStage4PrescriptionBuilder } from "./stage4-prescription-builder.ts";
import type { ArchBMode, ArchBRunArtifact } from "./types.ts";

const MANIFEST_PATH = path.resolve("tmp/analytics-eval/datasets/manifest.json");
const OUT_ROOT = path.resolve("experiments/arch-b-hypo/runs");

interface ManifestEntry {
  sliceId: string;
  templateId: string;
  templateTitle: string;
  questionType: string;
  sampleCount: number;
  inputPath: string;
}

async function runSingleSlice(params: {
  entry: ManifestEntry;
  mode: ArchBMode;
  ablationTag?: string;
  preferredEndpoint?: string;
  hypothesisBudget?: number;
  outDir: string;
}) {
  const { entry, mode, ablationTag, preferredEndpoint, hypothesisBudget = 4, outDir } = params;
  const subFileCheck = path.join(outDir, `${entry.sliceId}.submission.json`);
  if (existsSync(subFileCheck)) {
    const existing = JSON.parse(await readFile(subFileCheck, "utf8"));
    return {
      sliceId: entry.sliceId,
      mode,
      sampleCount: existing.sampleScopeAssessment?.sampleCount ?? entry.sampleCount,
      model: existing.metadata?.modelName ?? "cached",
      durationMs: existing.metadata?.durationMs ?? 0,
      stage1Signals: existing.architectureExtensions?.stage1SignalCount ?? 0,
      stage2Hypos: existing.architectureExtensions?.stage2HypothesisCount ?? 0,
      verdicts: existing.architectureExtensions?.stage3VerdictBreakdown ?? {},
      citationHallucinationRate: existing.architectureExtensions?.stage3CitationAudit?.hallucinationRate ?? 0,
      findingsCount: (existing.findings ?? []).length,
      hiddenSubgroupsCount: (existing.hiddenSubgroups ?? []).length,
      abstentionsCount: (existing.abstentionsAndLimitations ?? []).length,
      submissionPath: subFileCheck,
      rawArtifactPath: path.join(outDir, `${entry.sliceId}.archb-raw.json`),
      resumed: true
    };
  }
  const startedAt = performance.now();
  const { sliceId, cohort, rawRecordsById } = await loadEvalSliceCohort(entry.inputPath);
  const endpoints = await resolveExperimentEndpoint(preferredEndpoint);
  if (endpoints.length === 0) {
    throw new Error("No available HTTP LLM endpoint found in .data/model-config.enc.json");
  }

  let activeEndpoint: ResolvedExperimentEndpoint = endpoints[0]!;
  const stage1 = runStage1AnomalyProber(cohort);

  // Stage 2 with endpoint fallback if first endpoint transport fails
  let stage2;
  let lastErr: Error | null = null;
  for (const ep of endpoints) {
    try {
      activeEndpoint = ep;
      console.log(`    [${sliceId}] Stage 2 (${ep.model})...`);
      stage2 = await runStage2HypothesisGenerator({
        cohort,
        stage1,
        endpoint: ep,
        ablateAnomalySignals: mode === "ablation_no_anomaly_prober",
        hypothesisBudget
      });
      console.log(`    [${sliceId}] Stage 2 OK (${stage2.durationMs}ms, ${stage2.hypotheses.length} hypos)`);
      lastErr = null;
      break;
    } catch (err: any) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      console.error(`[Arch-B][${sliceId}] Stage 2 failed on ${ep.endpointName}: ${lastErr.message}`);
    }
  }
  if (!stage2) throw lastErr ?? new Error("Stage 2 failed on all endpoints");

  // Stage 3 (real adversarial falsifier, or bypassed in ablation_no_falsifier)
  if (mode !== "ablation_no_falsifier") {
    console.log(`    [${sliceId}] Stage 3 Adversarial Falsifier (${activeEndpoint.model})...`);
  }
  const stage3 = mode === "ablation_no_falsifier"
    ? buildBypassedStage3ForAblation(cohort, stage1, stage2.hypotheses)
    : await runStage3AdversarialFalsifier({
        cohort,
        stage1,
        hypotheses: stage2.hypotheses,
        endpoint: activeEndpoint
      });
  if (mode !== "ablation_no_falsifier") {
    console.log(`    [${sliceId}] Stage 3 OK (${stage3.durationMs}ms, C=${stage3.confirmedCount} R=${stage3.refinedCount} F=${stage3.falsifiedCount} I=${stage3.insufficientEvidenceCount} hallu=${stage3.citationAudit.hallucinationRate})`);
  }

  // Stage 4 (real prescription builder, or deterministic abstention if 0 survived)
  console.log(`    [${sliceId}] Stage 4 Prescription (${activeEndpoint.model})...`);
  const stage4 = await runStage4PrescriptionBuilder({
    cohort,
    stage1,
    hypotheses: stage2.hypotheses,
    stage3,
    endpoint: activeEndpoint,
    ablationNoFalsifier: mode === "ablation_no_falsifier"
  });
  console.log(`    [${sliceId}] Stage 4 OK (${stage4.durationMs}ms, ${stage4.prescriptions.length} prescriptions)`);

  const totalDurationMs = Math.round(performance.now() - startedAt);
  const promptTokens = (stage2.promptTokens ?? 0) + (stage3.promptTokens ?? 0) + (stage4.promptTokens ?? 0);
  const completionTokens = (stage2.completionTokens ?? 0) + (stage3.completionTokens ?? 0) + (stage4.completionTokens ?? 0);

  const artifact: ArchBRunArtifact = {
    engine: "arch-b-hypothesis-falsification",
    version: "1.0.0",
    mode,
    generatedAt: new Date().toISOString(),
    templateId: cohort.templateId,
    templateTitle: cohort.title,
    questionType: cohort.questionType,
    sampleCount: cohort.effectiveRecords.length,
    modelConfig: {
      endpointName: activeEndpoint.endpointName,
      model: activeEndpoint.model
    },
    stage1,
    stage2,
    stage3,
    stage4,
    totalDurationMs,
    totalTokens: { promptTokens, completionTokens }
  };

  const runId = `archb-${mode}-${sliceId}-${Date.now()}`;
  const submission = adaptArchBToEvalSubmission({
    artifact,
    cohort,
    rawRecordsById,
    sliceId,
    runId,
    ablationTag
  });

  await mkdir(outDir, { recursive: true });
  const subFile = path.join(outDir, `${sliceId}.submission.json`);
  const rawFile = path.join(outDir, `${sliceId}.archb-raw.json`);
  await writeFile(subFile, JSON.stringify(submission, null, 2), "utf8");
  await writeFile(rawFile, JSON.stringify(artifact, null, 2), "utf8");

  return {
    sliceId,
    mode,
    sampleCount: cohort.effectiveRecords.length,
    model: activeEndpoint.model,
    durationMs: totalDurationMs,
    stage1Signals: stage1.signals.length,
    stage2Hypos: stage2.hypotheses.length,
    verdicts: {
      confirmed: stage3.confirmedCount,
      refined: stage3.refinedCount,
      falsified: stage3.falsifiedCount,
      insufficient: stage3.insufficientEvidenceCount
    },
    citationHallucinationRate: stage3.citationAudit.hallucinationRate,
    findingsCount: submission.findings.length,
    hiddenSubgroupsCount: submission.hiddenSubgroups.length,
    abstentionsCount: submission.abstentionsAndLimitations.length,
    submissionPath: subFile,
    rawArtifactPath: rawFile
  };
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const slicesArg = getArg("--slices") || "bench-large-conveyor";
  const mode = (getArg("--mode") || "full_hypo_falsify") as ArchBMode;
  const ablationTag = getArg("--ablation-tag") || (mode === "full_hypo_falsify" ? undefined : mode);
  const preferredEndpoint = getArg("--endpoint");
  const outSubdir = getArg("--out") || (mode === "full_hypo_falsify" ? "v1-full" : mode);
  const concurrency = Math.max(1, Math.min(4, Number(getArg("--concurrency") || "2")));

  const manifest: ManifestEntry[] = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
  const requestedIds = slicesArg === "ALL"
    ? manifest.map((m) => m.sliceId)
    : slicesArg.split(",").map((s) => s.trim()).filter(Boolean);

  const selectedEntries = requestedIds.map((id) => {
    const found = manifest.find((m) => m.sliceId === id);
    if (!found) throw new Error(`Unknown sliceId in manifest: ${id}`);
    return found;
  });

  const outDir = path.join(OUT_ROOT, outSubdir);
  await mkdir(outDir, { recursive: true });
  console.log(`[Arch-B Runner] mode=${mode} outDir=${outDir} slices=${selectedEntries.length} concurrency=${concurrency}`);

  const results: any[] = [];
  const queue = [...selectedEntries];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const entry = queue.shift()!;
      try {
        console.log(`  -> START ${entry.sliceId} (N=${entry.sampleCount}, ${entry.templateTitle})`);
        const res = await runSingleSlice({
          entry,
          mode,
          ablationTag,
          preferredEndpoint,
          outDir
        });
        results.push(res);
        console.log(
          `  <- DONE  ${res.sliceId} | ${res.durationMs}ms | model=${res.model} | sigs=${res.stage1Signals} hypos=${res.stage2Hypos} | C=${res.verdicts.confirmed} R=${res.verdicts.refined} F=${res.verdicts.falsified} I=${res.verdicts.insufficient} | findings=${res.findingsCount} subgrps=${res.hiddenSubgroupsCount} abs=${res.abstentionsCount} | hallu=${res.citationHallucinationRate}`
        );
      } catch (err: any) {
        console.error(`  !! FAIL  ${entry.sliceId}: ${err?.message || err}`);
        results.push({ sliceId: entry.sliceId, error: String(err?.message || err) });
      }
    }
  });

  await Promise.all(workers);

  const summaryPath = path.join(outDir, "_run-summary.json");
  await writeFile(summaryPath, JSON.stringify({ mode, generatedAt: new Date().toISOString(), results }, null, 2), "utf8");
  console.log(`[Arch-B Runner] Summary saved to ${summaryPath}`);

  const failed = results.filter((r) => r.error);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
