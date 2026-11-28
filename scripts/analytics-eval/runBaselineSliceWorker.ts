import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readModelConfig } from "../../server/configStore.js";
import { generateCohortAnalyticsL2 } from "../../server/learningAnalytics.js";
import { adaptBaselineToSubmission } from "./baselineAdapter.js";
import type { EvalDatasetSlice } from "./contract.js";

/**
 * Isolated worker invoked with APP_DATA_DIR=<sandbox> so server/historyStore.ts
 * and server/learningAnalytics.ts execute unmodified production Baseline L1+L2
 * strictly against a single blind EvalDatasetSlice without touching .data/.
 */
async function main() {
  const slicePath = process.argv[2];
  const outPath = process.argv[3];
  if (!slicePath || !outPath) {
    throw new Error("Usage: tsx scripts/analytics-eval/runBaselineSliceWorker.ts <slice.json> <out-submission.json>");
  }
  const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
  const rawConfig = await readModelConfig();
  if (!rawConfig) {
    throw new Error(`No model config readable under APP_DATA_DIR=${process.env.APP_DATA_DIR}`);
  }
  // Route Baseline live runs to AGENTS.md baseline model (ep-477c9489 / deepseek-v4.1-flash) in memory
  // so it matches the cached Baseline L2 model and avoids unauthenticated local agy-cli://local ACP sessions.
  const baselineEp = (rawConfig.customEndpoints ?? []).find((e) => e.id === "ep-477c9489");
  const config = baselineEp
    ? {
        ...rawConfig,
        modelRoutes: {
          ...rawConfig.modelRoutes,
          cohort_learning_analytics: {
            endpoint: "teacher" as const,
            customEndpointId: baselineEp.id,
            model: baselineEp.defaultModel || "deepseek-v4.1-flash",
            reasoningEffort: "low" as const,
            timeoutMs: 300_000,
            maxOutputTokens: 32_768
          }
        }
      }
    : rawConfig;
  const payload = await generateCohortAnalyticsL2({
    config,
    templateId: slice.templateId,
    operationId: `baseline-eval-${slice.sliceId}`,
    includeHistoryAnnotations: false
  });
  if (!payload.l2) {
    throw new Error(`Baseline generateCohortAnalyticsL2 returned null l2 for ${slice.sliceId}`);
  }
  const submission = adaptBaselineToSubmission({
    slice,
    l1: payload.l1,
    l2: payload.l2,
    evidenceEdition: payload.evidenceEdition,
    systemId: "baseline-live-v2",
    architectureName: "Baseline Production (server/learningAnalytics.ts L1+L2)",
    runId: `baseline-live-${slice.sliceId}-${Date.now()}`
  });
  await writeFile(outPath, JSON.stringify(submission, null, 2), "utf8");
  console.log(JSON.stringify({
    sliceId: slice.sliceId,
    model: payload.l2.modelName,
    durationMs: payload.l2.durationMs,
    findings: submission.findings.length,
    outPath: path.resolve(outPath)
  }));
}

main().catch((err) => {
  console.error("[runBaselineSliceWorker] Failed:", err);
  process.exit(1);
});
