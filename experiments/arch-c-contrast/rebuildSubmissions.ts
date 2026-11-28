import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import { buildEvalSubmissionFromArchC } from "./contractAdapter.js";
import { backProjectDiagnosesToCohort } from "./stage4BackProjector.js";
import type { ArchCEngineResult } from "./types.js";

async function rebuildGroup(groupDirName: string) {
  const dir = path.resolve("experiments/arch-c-contrast/outputs", groupDirName);
  const rawDir = path.join(dir, "raw-engine");
  let files: string[];
  try {
    files = (await readdir(rawDir)).filter((f) => f.endsWith(".engine.json")).sort();
  } catch {
    return;
  }

  for (const f of files) {
    const sliceId = f.replace(/\.engine\.json$/, "");
    const rawPath = path.join(rawDir, f);
    const subPath = path.join(dir, `${sliceId}.submission.json`);
    const slicePath = path.resolve("tmp/analytics-eval/datasets/inputs", `${sliceId}.json`);

    const engineResult = JSON.parse(await readFile(rawPath, "utf8")) as ArchCEngineResult;
    const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;

    // Re-run deterministic Stage 4A back-projection if any pattern had 0 affected due to mutually exclusive P1 predicate
    if (
      engineResult.ablationMode !== "ablation_no_contrastive_aggregate" &&
      engineResult.stage4Patterns.some((p) => p.affectedCount === 0)
    ) {
      engineResult.stage4Patterns = backProjectDiagnosesToCohort({
        stage1: engineResult.stage1,
        stage2: engineResult.stage2,
        diagnoses: engineResult.stage3,
        disableBackProjection: engineResult.ablationMode === "ablation_no_watershed_no_backproj"
      });
    }

    let prevRunId = `arch-c-${groupDirName}-${sliceId}`;
    try {
      const prevSub = JSON.parse(await readFile(subPath, "utf8")) as { metadata?: { runId?: string } };
      if (prevSub?.metadata?.runId) prevRunId = prevSub.metadata.runId;
    } catch {
      // ignore
    }

    const updated = buildEvalSubmissionFromArchC({
      result: engineResult,
      slice,
      runId: prevRunId,
      systemId:
        engineResult.ablationMode === "full_contrastive"
          ? "arch-c-contrast"
          : `arch-c-${engineResult.ablationMode}`,
      ablationTag: engineResult.ablationMode
    });
    await writeFile(subPath, JSON.stringify(updated, null, 2), "utf8");
  }
  console.log(`Rebuilt ${files.length} submissions in ${groupDirName}`);
}

async function main() {
  for (const g of [
    "full_ds_v1",
    "ablation_no_contrastive_v1",
    "ablation_no_watershed_v1",
    "full_v1"
  ]) {
    await rebuildGroup(g);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
