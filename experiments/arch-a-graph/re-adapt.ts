import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import { normalizeCohortDataset } from "./stage1-normalizer.js";
import { buildEvalSubmissionFromArchA } from "./contract-adapter.js";
import type { ArchADiagnosticReport } from "./types.js";

/**
 * Deterministically re-runs contract-adapter over already-generated Arch-A `*.report.json` files
 * (zero LLM calls) after contract-adapter calibration updates.
 */
async function main() {
  const subdir = process.argv[2] || "v2";
  const outDir = path.resolve(process.cwd(), "experiments/arch-a-graph/outputs", subdir);
  const inputsDir = path.resolve(process.cwd(), "tmp/analytics-eval/datasets/inputs");
  const files = (await readdir(outDir)).filter((f) => f.endsWith(".report.json")).sort();

  for (const file of files) {
    const stem = file.replace(/\.report\.json$/, "");
    const repPath = path.join(outDir, file);
    const subPath = path.join(outDir, `${stem}.submission.json`);
    const mdPath = path.join(outDir, `${stem}.md`);
    const report = JSON.parse(await readFile(repPath, "utf8")) as ArchADiagnosticReport;
    const oldSub = JSON.parse(await readFile(subPath, "utf8"));
    const sliceId = oldSub.metadata.datasetSliceId as string;
    const slice = JSON.parse(await readFile(path.join(inputsDir, `${sliceId}.json`), "utf8")) as EvalDatasetSlice;
    const template: AnalyticsTemplateSnapshot = {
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
    const dataset = normalizeCohortDataset(template);
    const submission = buildEvalSubmissionFromArchA({
      report,
      dataset,
      datasetSliceId: sliceId,
      runId: oldSub.metadata.runId,
      ablationTag: oldSub.metadata.ablationTag
    });
    await Promise.all([
      writeFile(subPath, JSON.stringify(submission, null, 2), "utf8"),
      writeFile(mdPath, submission.renderedMarkdown ?? "", "utf8")
    ]);
  }
  console.log(`Re-adapted ${files.length} submissions in ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
