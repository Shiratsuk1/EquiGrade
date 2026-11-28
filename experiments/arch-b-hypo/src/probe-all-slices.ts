import { readFileSync } from "node:fs";
import { loadEvalSliceCohort } from "./data-loader.ts";
import { runStage1AnomalyProber } from "./stage1-anomaly-prober.ts";

async function main() {
  const manifest = JSON.parse(readFileSync("tmp/analytics-eval/datasets/manifest.json", "utf8"));
  for (const m of manifest) {
    const { cohort } = await loadEvalSliceCohort(m.inputPath);
    const p = runStage1AnomalyProber(cohort);
    console.log(
      `${m.sliceId} | N=${p.dataQuality.sampleCount} | mean=${p.dataQuality.meanScore}/${p.totalScore} | std=${p.dataQuality.stdDev} | blank=${p.dataQuality.pureBlankSheetCount} | unc=${(p.dataQuality.overallUnreadableOrUncertainRate * 100).toFixed(1)}% | sigs=${p.signals.length}`
    );
    for (const s of p.signals.slice(0, 6)) {
      console.log(`  [${s.severity}][${s.signalType}] ${s.title}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
