import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadTemplateCohort } from "./data-loader.ts";
import { resolveExperimentEndpoint, type ResolvedExperimentEndpoint } from "./llm-client.ts";
import { runStage1AnomalyProber } from "./stage1-anomaly-prober.ts";
import { runStage2HypothesisGenerator } from "./stage2-hypothesis-generator.ts";
import { buildBypassedStage3ForAblation, runStage3AdversarialFalsifier } from "./stage3-adversarial-falsifier.ts";
import { runStage4PrescriptionBuilder } from "./stage4-prescription-builder.ts";
import type { ArchBMode, ArchBRunArtifact } from "./types.ts";

export async function runArchBEngine(params: {
  templateId: string;
  mode?: ArchBMode;
  preferredEndpoint?: string;
  hypothesisBudget?: number;
  sliceRecordIds?: string[];
  outputFile?: string;
}): Promise<ArchBRunArtifact> {
  const {
    templateId,
    mode = "full_hypo_falsify",
    preferredEndpoint,
    hypothesisBudget = 6,
    sliceRecordIds,
    outputFile
  } = params;

  const startedAt = performance.now();
  const cohort = await loadTemplateCohort(templateId, sliceRecordIds ? { sliceRecordIds } : undefined);
  const endpoints = await resolveExperimentEndpoint(preferredEndpoint);
  if (endpoints.length === 0) {
    throw new Error("No valid HTTP LLM endpoint found in .data/model-config.enc.json");
  }

  // Pick first working endpoint (with automatic fallback only on transport error before Stage 2 starts)
  let activeEndpoint: ResolvedExperimentEndpoint = endpoints[0]!;

  // Stage 1: Deterministic Statistical Anomaly & Residual Prober
  const stage1 = runStage1AnomalyProber(cohort);

  // Stage 2: Cognitive Hypothesis Generator (real LLM)
  let stage2;
  let lastErr: Error | null = null;
  for (const ep of endpoints) {
    try {
      activeEndpoint = ep;
      stage2 = await runStage2HypothesisGenerator({
        cohort,
        stage1,
        endpoint: ep,
        ablateAnomalySignals: mode === "ablation_no_anomaly_prober",
        hypothesisBudget
      });
      lastErr = null;
      break;
    } catch (err: any) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      console.error(`[Arch-B] Endpoint ${ep.endpointName} (${ep.model}) failed at Stage 2: ${lastErr.message}`);
    }
  }
  if (!stage2) {
    throw lastErr ?? new Error("All endpoints failed at Stage 2");
  }

  // Stage 3: Evidence Interrogation & Adversarial Falsifier (real LLM, or bypassed in ablation_no_falsifier)
  const stage3 = mode === "ablation_no_falsifier"
    ? buildBypassedStage3ForAblation(cohort, stage1, stage2.hypotheses)
    : await runStage3AdversarialFalsifier({
        cohort,
        stage1,
        hypotheses: stage2.hypotheses,
        endpoint: activeEndpoint
      });

  // Stage 4: Mental-Model Shift & Classroom Prescription (real LLM, or deterministic abstention if 0 survived)
  const stage4 = await runStage4PrescriptionBuilder({
    cohort,
    stage1,
    hypotheses: stage2.hypotheses,
    stage3,
    endpoint: activeEndpoint,
    ablationNoFalsifier: mode === "ablation_no_falsifier"
  });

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
      model: activeEndpoint.model,
      ...(activeEndpoint.reasoningEffort ? { reasoningEffort: activeEndpoint.reasoningEffort } : {})
    },
    stage1,
    stage2,
    stage3,
    stage4,
    totalDurationMs,
    totalTokens: {
      promptTokens,
      completionTokens
    }
  };

  if (outputFile) {
    const resolvedOut = path.resolve(outputFile);
    await mkdir(path.dirname(resolvedOut), { recursive: true });
    await writeFile(resolvedOut, JSON.stringify(artifact, null, 2), "utf8");
  }

  return artifact;
}
