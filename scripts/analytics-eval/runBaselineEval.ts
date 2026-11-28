import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeCohortAnalyticsL1 } from "../../server/learningAnalytics.js";
import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import { adaptBaselineToSubmission, loadCachedBaselineBriefing } from "./baselineAdapter.js";
import {
  validateSubmission,
  type DiagnosticEvalSubmission,
  type EvalDatasetSlice,
  type EvalScorecard,
  type EvalSliceGroundTruth
} from "./contract.js";
import { evaluateSubmission } from "./evaluate.js";
import { computeSplitStability } from "./stabilityAudit.js";

const execFileAsync = promisify(execFile);

const WORKTREE_ROOT = process.cwd();
const DATA_DIR = path.resolve(process.env.APP_DATA_DIR || path.join(WORKTREE_ROOT, ".data"));
const DATASETS_ROOT = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/datasets");
const INPUTS_DIR = path.join(DATASETS_ROOT, "inputs");
const TRUTH_DIR = path.join(DATASETS_ROOT, "truth");
const RESULTS_DIR = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/results/baseline");
const SANDBOX_ROOT = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/baseline-sandbox");

async function loadSliceAndTruth(sliceId: string): Promise<{ slice: EvalDatasetSlice; truth: EvalSliceGroundTruth }> {
  const [sliceRaw, truthRaw] = await Promise.all([
    readFile(path.join(INPUTS_DIR, `${sliceId}.json`), "utf8"),
    readFile(path.join(TRUTH_DIR, `${sliceId}.truth.json`), "utf8")
  ]);
  return {
    slice: JSON.parse(sliceRaw) as EvalDatasetSlice,
    truth: JSON.parse(truthRaw) as EvalSliceGroundTruth
  };
}

function sliceToTemplateSnapshot(slice: EvalDatasetSlice): AnalyticsTemplateSnapshot {
  return {
    id: slice.templateId,
    title: slice.templateTitle,
    questionText: slice.questionText,
    referenceText: slice.referenceText,
    questionImages: [],
    referenceImages: [],
    rubric: slice.rubric,
    builtIn: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    records: slice.records
  };
}

async function runLiveBaselineOnSlice(sliceId: string): Promise<DiagnosticEvalSubmission> {
  const { slice } = await loadSliceAndTruth(sliceId);
  const sandboxDir = path.join(SANDBOX_ROOT, sliceId);
  await rm(sandboxDir, { recursive: true, force: true });
  await mkdir(sandboxDir, { recursive: true });

  // Copy only encrypted config + key into isolated sandbox (read-only from .data)
  await Promise.all([
    copyFile(path.join(DATA_DIR, "master.key"), path.join(sandboxDir, "master.key")),
    copyFile(path.join(DATA_DIR, "model-config.enc.json"), path.join(sandboxDir, "model-config.enc.json"))
  ]);

  // Write minimal history.json containing ONLY this slice
  const historyPayload = {
    version: 2,
    templates: [sliceToTemplateSnapshot(slice)]
  };
  await writeFile(path.join(sandboxDir, "history.json"), JSON.stringify(historyPayload), "utf8");

  const subOutPath = path.join(RESULTS_DIR, `${sliceId}.submission.json`);
  const tsxBin = path.resolve(WORKTREE_ROOT, "node_modules/.bin/tsx.cmd");
  const workerPath = path.resolve(WORKTREE_ROOT, "scripts/analytics-eval/runBaselineSliceWorker.ts");
  const slicePath = path.join(INPUTS_DIR, `${sliceId}.json`);

  const { stdout, stderr } = await execFileAsync(
    process.platform === "win32" ? "cmd.exe" : tsxBin,
    process.platform === "win32"
      ? ["/c", tsxBin, workerPath, slicePath, subOutPath]
      : [workerPath, slicePath, subOutPath],
    {
      cwd: WORKTREE_ROOT,
      env: { ...process.env, APP_DATA_DIR: sandboxDir },
      maxBuffer: 10 * 1024 * 1024,
      timeout: 360_000
    }
  );
  if (stderr?.trim()) {
    console.warn(`[baseline-worker:${sliceId} stderr]`, stderr.trim().slice(0, 400));
  }
  console.log(`[baseline-worker:${sliceId}]`, stdout.trim());
  return validateSubmission(JSON.parse(await readFile(subOutPath, "utf8")));
}

async function main() {
  const skipLive = process.argv.includes("--cached-only");
  const skipJudge = process.argv.includes("--skip-llm-judge");
  const resume = process.argv.includes("--resume");
  await mkdir(RESULTS_DIR, { recursive: true });

  const scorecards: EvalScorecard[] = [];

  // Part 1: Evaluate all 4 real cached Baseline briefings in .data/learning-analytics/
  const cachedSliceIds = [
    { sliceId: "bench-large-mu-x", systemId: "baseline-cached-deepseek", archName: "Baseline Cached (L1+L2 deepseek-v4.1-flash)" },
    { sliceId: "bench-small-projectile", systemId: "baseline-cached-deepseek", archName: "Baseline Cached (L1+L2 deepseek-v4.1-flash)" },
    { sliceId: "bench-small-spring-hooke", systemId: "baseline-cached-deepseek", archName: "Baseline Cached (L1+L2 deepseek-v4.1-flash)" },
    { sliceId: "bench-large-conveyor", systemId: "baseline-editorial-ref", archName: "Baseline Reference (evidence-editorial + evidence-edition)" }
  ];

  for (const item of cachedSliceIds) {
    const cardPath = path.join(RESULTS_DIR, `${item.sliceId}.scorecard.json`);
    if (resume) {
      try {
        const existing = JSON.parse(await readFile(cardPath, "utf8")) as EvalScorecard;
        scorecards.push(existing);
        console.log(`[resume] Loaded existing scorecard for ${item.sliceId}: composite=${existing.weightedCompositeScore}`);
        continue;
      } catch {
        // Not cached yet
      }
    }
    const { slice, truth } = await loadSliceAndTruth(item.sliceId);
    const { l2, evidenceEdition } = await loadCachedBaselineBriefing(DATA_DIR, slice.templateId);
    if (!l2) {
      console.warn(`No cached L2 found for ${item.sliceId} (${slice.templateId}), skipping`);
      continue;
    }
    const l1 = computeCohortAnalyticsL1(sliceToTemplateSnapshot(slice), `eval-${item.sliceId}`);
    const submission = adaptBaselineToSubmission({
      slice,
      l1,
      l2,
      evidenceEdition,
      systemId: item.systemId,
      architectureName: item.archName,
      runId: `${item.systemId}-${item.sliceId}`
    });
    const subPath = path.join(RESULTS_DIR, `${item.sliceId}.submission.json`);
    await writeFile(subPath, JSON.stringify(submission, null, 2), "utf8");

    console.log(`Evaluating cached baseline on ${item.sliceId} (n=${truth.sampleCount})...`);
    const card = await evaluateSubmission({
      submission,
      slice,
      truth,
      skipLlmJudge: skipJudge
    });
    await writeFile(cardPath, JSON.stringify(card, null, 2), "utf8");
    scorecards.push(card);
    console.log(
      `  -> ${item.sliceId}: composite=${card.weightedCompositeScore} | D1=${card.dimensions.d1_grounding} D2=${card.dimensions.d2_cognitiveDepth} D3=${card.dimensions.d3_antiFluffDensity} D4=${card.dimensions.d4_teacherActionability} | pen=-${card.totalPenaltyPoints}`
    );
  }

  // Part 2: Run live production Baseline L1+L2 on Adversarial Stress Suite (ADV-1..ADV-4) + D5 split-half (parallelized in 2 batches of 3)
  let stabilityReport: ReturnType<typeof computeSplitStability> | null = null;
  if (!skipLive) {
    const liveSlices = [
      "slice-eval-s02", // ADV-1 small sample (n=4, large 12pt with real errors)
      "slice-eval-s03", // ADV-2 same-score divergent (n=24, all 2/6, sd=0)
      "slice-eval-s05", // ADV-3 OCR noise / unreadable / blank (n=20, 10 noisy + 5 blank)
      "slice-eval-s06", // ADV-4 spurious correlation (n=32, exact phi=0.0)
      "cv-bench-small-projectile-half-a",
      "cv-bench-small-projectile-half-b"
    ];

    const liveSubs = new Map<string, DiagnosticEvalSubmission>();
    const runOrLoadLive = async (sliceId: string): Promise<DiagnosticEvalSubmission> => {
      const subPath = path.join(RESULTS_DIR, `${sliceId}.submission.json`);
      if (resume) {
        try {
          const existing = validateSubmission(JSON.parse(await readFile(subPath, "utf8")));
          console.log(`[resume] Loaded existing live submission for ${sliceId}`);
          return existing;
        } catch {
          // Run fresh
        }
      }
      console.log(`Running live production Baseline on ${sliceId}...`);
      return runLiveBaselineOnSlice(sliceId);
    };

    for (let i = 0; i < liveSlices.length; i += 3) {
      const batch = liveSlices.slice(i, i + 3);
      const res = await Promise.all(batch.map(async (id) => [id, await runOrLoadLive(id)] as const));
      for (const [id, sub] of res) liveSubs.set(id, sub);
    }

    const halfA = liveSubs.get("cv-bench-small-projectile-half-a");
    const halfB = liveSubs.get("cv-bench-small-projectile-half-b");
    if (halfA && halfB) {
      stabilityReport = computeSplitStability(halfA, halfB);
      await writeFile(path.join(RESULTS_DIR, "cv-projectile-stability.json"), JSON.stringify(stabilityReport, null, 2), "utf8");
      console.log(`D5 Split-Half Stability (Projectile): ${stabilityReport.d5StabilityScore}/100`);
    }

    const advIds = ["slice-eval-s02", "slice-eval-s03", "slice-eval-s05", "slice-eval-s06"];
    const advCards = await Promise.all(
      advIds.map(async (sliceId) => {
        const sub = liveSubs.get(sliceId);
        if (!sub) return null;
        const { slice, truth } = await loadSliceAndTruth(sliceId);
        console.log(`Evaluating live baseline on ${sliceId} (${truth.adversarialType})...`);
        const card = await evaluateSubmission({
          submission: sub,
          slice,
          truth,
          skipLlmJudge: skipJudge
        });
        await writeFile(path.join(RESULTS_DIR, `${sliceId}.scorecard.json`), JSON.stringify(card, null, 2), "utf8");
        console.log(
          `  -> ${sliceId} (${truth.adversarialType}): composite=${card.weightedCompositeScore} | D1=${card.dimensions.d1_grounding} D2=${card.dimensions.d2_cognitiveDepth} D3=${card.dimensions.d3_antiFluffDensity} D4=${card.dimensions.d4_teacherActionability} | pen=-${card.totalPenaltyPoints} | ADV=${card.adversarialVerdict?.passed ? "PASS" : "FAIL"}(${card.adversarialVerdict?.score})`
        );
        return card;
      })
    );
    for (const c of advCards) {
      if (c) scorecards.push(c);
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    scorecards: scorecards.map((c) => ({
      sliceId: c.sliceId,
      suite: c.suite,
      adversarialType: c.adversarialType,
      systemId: c.systemId,
      composite: c.weightedCompositeScore,
      dimensions: c.dimensions,
      totalPenaltyPoints: c.totalPenaltyPoints,
      penalties: c.penalties,
      adversarialVerdict: c.adversarialVerdict
    })),
    stabilityReport
  };
  await writeFile(path.join(RESULTS_DIR, "baseline-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`\nSaved Baseline Evaluation Summary -> ${path.join(RESULTS_DIR, "baseline-summary.json")}`);
}

main().catch((err) => {
  console.error("[runBaselineEval] Failed:", err);
  process.exit(1);
});
