import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  validateSubmission,
  type DiagnosticEvalSubmission,
  type EvalDatasetSlice,
  type EvalScorecard,
  type EvalSliceGroundTruth
} from "./contract.js";
import { evaluateSubmission } from "./evaluate.js";
import { computeSplitStability, type StabilityReport } from "./stabilityAudit.js";
import { shutdownAgyAcpDaemon } from "../../server/agyAcpClient.js";

const WORKTREE_ROOT = process.cwd();
const DATASETS_ROOT = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/datasets");
const INPUTS_DIR = path.join(DATASETS_ROOT, "inputs");
const TRUTH_DIR = path.join(DATASETS_ROOT, "truth");

async function main() {
  const args = process.argv.slice(2);
  const subDirArg = args[0];
  const outDirArg = args[1];
  const skipJudge = args.includes("--skip-llm-judge");
  if (!subDirArg || !outDirArg) {
    throw new Error("Usage: tsx scripts/analytics-eval/batchEval.ts <submissions-dir> <out-dir> [--skip-llm-judge]");
  }

  const subDir = path.resolve(subDirArg);
  const outDir = path.resolve(outDirArg);
  await mkdir(outDir, { recursive: true });

  const files = (await readdir(subDir)).filter((f) => f.endsWith(".json") && !f.endsWith(".scorecard.json"));
  const submissionsBySlice = new Map<string, DiagnosticEvalSubmission>();
  const scorecards: EvalScorecard[] = [];
  const judgeCv = args.includes("--judge-cv");

  const validTasks: Array<{ file: string; sub: DiagnosticEvalSubmission; slice: EvalDatasetSlice; truth: EvalSliceGroundTruth }> = [];
  const sliceCounts = new Map<string, number>();
  for (const file of files) {
    const fullPath = path.join(subDir, file);
    const raw = JSON.parse(await readFile(fullPath, "utf8"));
    if (!raw || raw.contractVersion !== "1.0.0") continue;
    const sub = validateSubmission(raw);
    const sliceId = sub.metadata.datasetSliceId;
    submissionsBySlice.set(sliceId, sub);
    sliceCounts.set(sliceId, (sliceCounts.get(sliceId) ?? 0) + 1);

    const slicePath = path.join(INPUTS_DIR, `${sliceId}.json`);
    const truthPath = path.join(TRUTH_DIR, `${sliceId}.truth.json`);
    const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
    const truth = JSON.parse(await readFile(truthPath, "utf8")) as EvalSliceGroundTruth;
    validTasks.push({ file, sub, slice, truth });
  }

  // Evaluate with bounded concurrency (3) for clean AGY ACP & HTTP throughput
  const concurrency = 3;
  for (let i = 0; i < validTasks.length; i += concurrency) {
    const chunk = validTasks.slice(i, i + concurrency);
    const chunkResults = await Promise.all(
      chunk.map(async ({ file, sub, slice, truth }) => {
        const sliceId = slice.sliceId;
        const skipThisJudge = skipJudge || (truth.suite === "cv_split" && !judgeCv);
        const tag = sub.metadata.ablationTag ? ` [${sub.metadata.ablationTag}]` : "";
        console.log(`[batchEval] Evaluating ${sub.metadata.systemId}${tag} on ${sliceId} (${truth.suite}${truth.adversarialType ? `:${truth.adversarialType}` : ""}${skipThisJudge ? " [det-only]" : ""})...`);
        const card = await evaluateSubmission({
          submission: sub,
          slice,
          truth,
          skipLlmJudge: skipThisJudge
        });
        const outName = (sliceCounts.get(sliceId) ?? 1) > 1
          ? `${file.replace(/\.json$/i, "")}.scorecard.json`
          : `${sliceId}.scorecard.json`;
        await writeFile(path.join(outDir, outName), JSON.stringify(card, null, 2), "utf8");
        console.log(
          `  -> ${sliceId}${tag}: composite=${card.weightedCompositeScore} | D1=${card.dimensions.d1_grounding} D2=${card.dimensions.d2_cognitiveDepth} D3=${card.dimensions.d3_antiFluffDensity} D4=${card.dimensions.d4_teacherActionability} | pen=-${card.totalPenaltyPoints}${card.adversarialVerdict ? ` | ADV=${card.adversarialVerdict.passed ? "PASS" : "FAIL"}(${card.adversarialVerdict.score})` : ""}`
        );
        return card;
      })
    );
    scorecards.push(...chunkResults);
  }

  // Compute D5 split-half stability for any cv pairs present
  const stabilityReports: StabilityReport[] = [];
  const cvPairs = [
    ["cv-bench-large-mu-x-half-a", "cv-bench-large-mu-x-half-b"],
    ["cv-bench-small-projectile-half-a", "cv-bench-small-projectile-half-b"]
  ] as const;
  for (const [idA, idB] of cvPairs) {
    const subA = submissionsBySlice.get(idA);
    const subB = submissionsBySlice.get(idB);
    if (subA && subB) {
      const rep = computeSplitStability(subA, subB);
      stabilityReports.push(rep);
      console.log(`[batchEval] D5 Stability (${idA} vs ${idB}): ${rep.d5StabilityScore}/100`);
    }
  }

  const summary = {
    evaluatedAt: new Date().toISOString(),
    submissionsDir: subDir,
    scorecardCount: scorecards.length,
    scorecards: scorecards.map((c) => ({
      sliceId: c.sliceId,
      suite: c.suite,
      adversarialType: c.adversarialType,
      systemId: c.systemId,
      ablationTag: c.ablationTag,
      composite: c.weightedCompositeScore,
      dimensions: c.dimensions,
      totalPenaltyPoints: c.totalPenaltyPoints,
      penalties: c.penalties,
      adversarialVerdict: c.adversarialVerdict
    })),
    stabilityReports
  };

  await writeFile(path.join(outDir, "batch-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`[batchEval] Done -> ${path.join(outDir, "batch-summary.json")}`);
}

main()
  .then(() => {
    shutdownAgyAcpDaemon();
    process.exit(0);
  })
  .catch((err) => {
    console.error("[batchEval] Failed:", err);
    shutdownAgyAcpDaemon();
    process.exit(1);
  });
