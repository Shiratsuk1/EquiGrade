import { readFile } from "node:fs/promises";
import path from "node:path";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import { buildStage1CohortFingerprints } from "./stage1Fingerprint.js";
import { selectContrastivePairs } from "./stage2Pairer.js";

async function main() {
  const manifestPath = path.resolve("tmp/analytics-eval/datasets/manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Array<{
    sliceId: string;
    inputPath: string;
  }>;

  for (const item of manifest) {
    const s = JSON.parse(await readFile(item.inputPath, "utf8")) as EvalDatasetSlice;
    const s1 = buildStage1CohortFingerprints(
      {
        id: s.templateId,
        title: s.templateTitle,
        builtIn: false,
        createdAt: "",
        updatedAt: "",
        questionText: s.questionText,
        referenceText: s.referenceText,
        rubric: s.rubric,
        records: s.records
      },
      { assumeRecordsAlreadyEffective: true }
    );
    const s2 = selectContrastivePairs(s1);
    const indep = s2.crossItemContingencies.filter((c) => c.relationClass === "statistically_independent");
    console.log(
      `${item.sliceId.padEnd(33)} N=${String(s1.effectiveCount).padEnd(4)} noisy=${String(s1.summary.noisyOrIncompleteCount).padEnd(4)} blank=${String(s1.summary.pureBlankCount).padEnd(3)} pairs=${s2.selectedPairs.length} P1=${s2.pairCountsByType.same_score_divergent} P2=${s2.pairCountsByType.near_perfect_ceiling} P3=${s2.pairCountsByType.boundary_watershed} P4=${s2.pairCountsByType.cross_item_transfer} splits=${s2.sameScoreSplits.length} indep=${indep.length}`
    );
    for (const sp of s2.sameScoreSplits) {
      console.log(`   [SPLIT] ${sp.scoreBandLabel} (n=${sp.totalBandCount}, L1=${sp.interClusterL1Distance}): A=${sp.groupA.count} vs B=${sp.groupB.count}`);
    }
    for (const c of s2.crossItemContingencies) {
      if (c.relationClass === "statistically_independent" || Math.abs(c.phiCoefficient) < 0.2) {
        console.log(`   [CONT] (${c.subqA},${c.subqB}) phi=${c.phiCoefficient} dP=${c.riskDifference} [${c.bothPassCount}/${c.aPassBFailCount}/${c.aFailBPassCount}/${c.bothFailCount}] -> ${c.relationClass}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
