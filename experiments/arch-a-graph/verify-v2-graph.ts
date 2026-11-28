import { readFile } from "node:fs/promises";
import path from "node:path";
import type { EvalDatasetSlice } from "../../scripts/analytics-eval/contract.js";
import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import { normalizeCohortDataset } from "./stage1-normalizer.js";
import { buildDeterministicCognitiveGraph } from "./stage3-graph-miner.js";

async function checkSlice(sliceId: string) {
  const slice = JSON.parse(await readFile(path.resolve("tmp/analytics-eval/datasets/inputs", `${sliceId}.json`), "utf8")) as EvalDatasetSlice;
  const tpl: AnalyticsTemplateSnapshot = {
    id: slice.templateId, title: slice.templateTitle, totalScore: slice.rubric.totalScore, builtIn: false,
    createdAt: "", updatedAt: "", questionText: slice.questionText, referenceText: slice.referenceText,
    rubric: slice.rubric, questionImages: [], referenceImages: [], records: slice.records
  };
  const ds = normalizeCohortDataset(tpl);
  const g = buildDeterministicCognitiveGraph(ds, {
    attributions: [],
    stats: {
      totalLossCases: 0, deterministicFastpathCount: 0, llmCodedCount: 0, llmCacheHits: 0, llmCallsMade: 0,
      downgradedUngroundedCount: 0, insufficientEvidenceCount: 0, surfaceExecutionCount: 0,
      deepCognitiveCount: 0, blankCount: 0, durationMs: 0, modelUsed: "dry-check"
    }
  });
  console.log(`\n=== ${sliceId} (n=${ds.sampleCount}) ===`);
  for (const d of g.sameScoreDivergences) {
    console.log("SSDC:", d.scoreBandLabel, "vecDist=", d.vectorDivergenceScore);
    for (const s of d.subgroups) {
      console.log(`  - ${s.subgroupLabel} (n=${s.studentCount}): ${s.subqScoreProfile}`);
    }
  }
  console.log("SpuriousWarnings:", g.spuriousCorrelationWarnings.map((w) => `${w.nodeALabel} vs ${w.nodeBLabel} | a=${w.nBothFail},b=${w.nAFailBPass},c=${w.nAPassBFail},d=${w.nBothPass} phi=${w.phiCoefficient} p=${w.fisherPValue} | ${w.cautionNote.slice(0, 70)}`));
  const badP = [...g.coFailureEdges, ...g.spuriousCorrelationWarnings].filter((e) => e.fisherPValue < 0.05 && /≥\s*0\.05/.test(e.cautionNote));
  console.log("Inverted p-value bugs:", badP.length);
}

async function main() {
  for (const id of ["slice-eval-s03", "slice-eval-s04", "slice-eval-s06", "bench-large-conveyor"]) {
    await checkSlice(id);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
