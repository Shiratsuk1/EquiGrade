import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readModelConfig } from "../../server/configStore.js";
import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import { normalizeCohortDataset } from "./stage1-normalizer.js";
import { runStage2MicroCoder } from "./stage2-micro-coder.js";
import { buildDeterministicCognitiveGraph } from "./stage3-graph-miner.js";
import { runStage4SynthesizerAndGate } from "./stage4-synthesizer-and-gate.js";
import { buildEvalSubmissionFromArchA } from "./contract-adapter.js";
import type { AblationConfig } from "./types.js";

/**
 * Arch-A: Graph-Anchored Cognitive Diagnostic Engine — Real End-to-End Runner
 *
 * Consumes frozen blind `EvalDatasetSlice` files from `tmp/analytics-eval/datasets/inputs/*.json`,
 * runs all 4 stages on real student records and real LLM APIs, and writes:
 *  - `<outDir>/<sliceId>[.<ablationTag>].submission.json` (validated DiagnosticEvalSubmission v1.0.0)
 *  - `<outDir>/<sliceId>[.<ablationTag>].report.json` (full Arch-A internal graph & gate telemetry)
 *  - `<outDir>/<sliceId>[.<ablationTag>].md` (blinded teacher-facing markdown)
 */

const WORKTREE_ROOT = process.cwd();
const INPUTS_DIR = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/datasets/inputs");
const OUTPUTS_DIR = path.resolve(WORKTREE_ROOT, "experiments/arch-a-graph/outputs");

function sliceToTemplateSnapshot(slice: EvalDatasetSlice): AnalyticsTemplateSnapshot {
  return {
    id: slice.templateId,
    title: slice.templateTitle,
    totalScore: slice.rubric.totalScore,
    builtIn: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questionText: slice.questionText,
    referenceText: slice.referenceText,
    rubric: slice.rubric,
    questionImages: [],
    referenceImages: [],
    records: slice.records
  };
}

export async function runArchAOnSlice(params: {
  sliceId: string;
  ablation?: AblationConfig;
  ablationTag?: string;
  outSubdir?: string;
}) {
  const { sliceId, ablation, ablationTag, outSubdir = "v1" } = params;
  const slicePath = path.join(INPUTS_DIR, `${sliceId}.json`);
  const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
  const config = await readModelConfig();
  if (!config) {
    throw new Error("无法解密读取 .data/model-config.enc.json，中止真实实验运行");
  }

  const template = sliceToTemplateSnapshot(slice);
  const runId = `arch-a-${outSubdir}-${sliceId}${ablationTag ? `-${ablationTag}` : ""}-${Date.now()}`;
  const opId = runId;

  // Stage 1: Lossless Evidence Normalization
  const t1 = performance.now();
  const dataset = normalizeCohortDataset(template, ablation?.recordIdsFilter);
  const stage1Ms = Math.round(performance.now() - t1);

  // Stage 2: Micro-Attribution Coder (real LLM + deterministic fastpath + grounding check)
  const t2 = performance.now();
  const stage2 = await runStage2MicroCoder({
    dataset,
    config,
    ablation,
    operationId: opId
  });
  const stage2Ms = Math.round(performance.now() - t2);

  // Stage 3: Deterministic Cognitive Graph & Anomaly Mining
  const t3 = performance.now();
  const graph = buildDeterministicCognitiveGraph(dataset, stage2, {
    disableGraphMining: ablation?.disableGraphMining
  });
  const stage3Ms = Math.round(performance.now() - t3);

  // Stage 4: Evidence-Gated Synthesis & Verification Gate
  const report = await runStage4SynthesizerAndGate({
    dataset,
    stage2,
    graph,
    config,
    ablation,
    stageDurations: { stage1Ms, stage2Ms, stage3Ms },
    operationId: opId
  });

  const submission = buildEvalSubmissionFromArchA({
    report,
    dataset,
    datasetSliceId: sliceId,
    runId,
    ablationTag
  });

  const outDir = path.join(OUTPUTS_DIR, outSubdir);
  await mkdir(outDir, { recursive: true });
  const stem = ablationTag ? `${sliceId}.${ablationTag}` : sliceId;
  const subPath = path.join(outDir, `${stem}.submission.json`);
  const repPath = path.join(outDir, `${stem}.report.json`);
  const mdPath = path.join(outDir, `${stem}.md`);

  await Promise.all([
    writeFile(subPath, JSON.stringify(submission, null, 2), "utf8"),
    writeFile(repPath, JSON.stringify(report, null, 2), "utf8"),
    writeFile(mdPath, submission.renderedMarkdown ?? "", "utf8")
  ]);

  const summary = {
    sliceId,
    ablationTag: ablationTag ?? "full",
    sampleCount: dataset.sampleCount,
    durationMs: report.telemetry.totalDurationMs,
    stage2Calls: report.telemetry.stage2LlmCalls,
    stage2CacheHits: report.telemetry.stage2CacheHits,
    stage4Calls: report.telemetry.stage4LlmCalls,
    findingsCount: submission.findings.length,
    hiddenSubgroupsCount: submission.hiddenSubgroups.length,
    contrastPairsCount: submission.classroomPlaybook.anonymizedContrastPairs.length,
    interventionsCount: submission.classroomPlaybook.stratifiedInterventions.length,
    abstentionsCount: submission.abstentionsAndLimitations.length,
    preGateViolations: report.verificationAudit.preGateViolationCount,
    postGateViolations: report.verificationAudit.postGateViolationCount,
    fluffBefore: report.verificationAudit.fluffHitsBefore.length,
    fluffAfter: report.verificationAudit.fluffHitsAfter.length,
    subPath
  };
  console.log("[arch-a/done]", JSON.stringify(summary));
  return { summary, submission, report, subPath, repPath, mdPath };
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

function resolveAblation(name?: string): { ablation?: AblationConfig; tag?: string } {
  if (!name || name === "full") return {};
  if (name === "no_micro_coder") {
    return { ablation: { disableMicroCoder: true, runLabel: "ablation_no_micro_coder" }, tag: "no_micro_coder" };
  }
  if (name === "no_graph_mining") {
    return { ablation: { disableGraphMining: true, runLabel: "ablation_no_graph_mining" }, tag: "no_graph_mining" };
  }
  if (name === "no_gate") {
    return { ablation: { disableVerificationGate: true, runLabel: "ablation_no_gate" }, tag: "no_gate" };
  }
  throw new Error(`Unknown ablation mode: ${name}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outSubdir = typeof args["out"] === "string" ? args["out"] : "v1";
  const ablationSpec = resolveAblation(typeof args["ablation"] === "string" ? args["ablation"] : undefined);

  let slices: string[] = [];
  if (typeof args["slice"] === "string") {
    slices = [args["slice"]];
  } else if (typeof args["slices"] === "string") {
    slices = args["slices"].split(",").map((s) => s.trim()).filter(Boolean);
  } else if (args["suite"] === "core") {
    slices = [
      "bench-large-conveyor",
      "bench-large-block-collision",
      "bench-large-mu-x",
      "bench-small-projectile",
      "bench-small-spring-hooke"
    ];
  } else if (args["suite"] === "blind") {
    slices = [
      "slice-eval-s01",
      "slice-eval-s02",
      "slice-eval-s03",
      "slice-eval-s04",
      "slice-eval-s05",
      "slice-eval-s06"
    ];
  } else if (args["suite"] === "cv") {
    slices = [
      "cv-bench-large-mu-x-half-a",
      "cv-bench-large-mu-x-half-b",
      "cv-bench-small-projectile-half-a",
      "cv-bench-small-projectile-half-b"
    ];
  } else {
    throw new Error("Specify --slice <id>, --slices <a,b>, or --suite core|blind|cv");
  }

  const concurrency = Math.max(1, Math.min(4, Number(args["concurrency"] ?? 2) || 2));
  const results: unknown[] = [];
  const errors: Array<{ sliceId: string; error: string }> = [];
  let cursor = 0;

  const runWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= slices.length) return;
      const sliceId = slices[idx]!;
      try {
        const res = await runArchAOnSlice({
          sliceId,
          ablation: ablationSpec.ablation,
          ablationTag: ablationSpec.tag,
          outSubdir
        });
        results.push(res.summary);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[arch-a/runner] SLICE FAILED (${sliceId}):`, msg);
        errors.push({ sliceId, error: msg });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, slices.length) }, () => runWorker()));

  const indexPath = path.join(OUTPUTS_DIR, outSubdir, `run-summary-${ablationSpec.tag ?? "full"}-${Date.now()}.json`);
  await mkdir(path.dirname(indexPath), { recursive: true });
  await writeFile(indexPath, JSON.stringify({ results, errors }, null, 2), "utf8");
  console.log("Summary saved to:", indexPath, `ok=${results.length} failed=${errors.length}`);
  process.exit(errors.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("[arch-a/runner] FATAL:", err);
  process.exit(1);
});
