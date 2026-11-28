import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadEvalSliceCohort } from "./data-loader.ts";
import { adaptArchBToEvalSubmission } from "./eval-adapter.ts";
import type { ArchBRunArtifact } from "./types.ts";

const MANIFEST_PATH = path.resolve("tmp/analytics-eval/datasets/manifest.json");

async function main() {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("Usage: tsx readapt-all.ts <dir1> [dir2 ...]");
    process.exit(1);
  }
  const manifest: Array<{ sliceId: string; inputPath: string }> = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const inputBySlice = new Map(manifest.map((m) => [m.sliceId, m.inputPath]));

  for (const dirArg of dirs) {
    const dir = path.resolve(dirArg);
    const rawFiles = readdirSync(dir).filter((f) => f.endsWith(".archb-raw.json")).sort();
    for (const file of rawFiles) {
      const sliceId = file.replace(/\.archb-raw\.json$/, "");
      const inputPath = inputBySlice.get(sliceId);
      if (!inputPath) continue;
      const artifact: ArchBRunArtifact = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
      const { cohort, rawRecordsById } = await loadEvalSliceCohort(inputPath);
      const ablationTag = artifact.mode === "full_hypo_falsify"
        ? undefined
        : artifact.mode === "ablation_no_falsifier"
          ? "no_falsifier"
          : "no_anomaly_prober";
      const sub = adaptArchBToEvalSubmission({
        artifact,
        cohort,
        rawRecordsById,
        sliceId,
        runId: `archb-${artifact.mode}-${sliceId}-v1r2`,
        ablationTag
      });
      writeFileSync(path.join(dir, `${sliceId}.submission.json`), JSON.stringify(sub, null, 2), "utf8");
    }
    console.log(`Re-adapted ${rawFiles.length} files in ${dir}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
