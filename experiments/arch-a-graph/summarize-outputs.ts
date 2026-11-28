import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { validateSubmission, type EvalDatasetSlice, type GroundTruthMetrics } from "../../scripts/analytics-eval/contract.js";
import { runAntiFluffAudit } from "../../scripts/analytics-eval/antiFluff.js";
import { runGroundingAudit } from "../../scripts/analytics-eval/groundingAudit.js";
import { computeSplitStability } from "../../scripts/analytics-eval/stabilityAudit.js";
import type { ArchADiagnosticReport } from "./types.js";

function computePublicSliceMetrics(slice: EvalDatasetSlice): GroundTruthMetrics {
  const n = slice.records.length;
  const maxScore = slice.rubric.totalScore;
  const getTotal = (r: EvalDatasetSlice["records"][number]) => (r as unknown as { gradingResult?: { totalScore?: number }; totalScore?: number }).gradingResult?.totalScore ?? (r as unknown as { totalScore?: number }).totalScore ?? 0;
  const scores = slice.records.map(getTotal);
  const meanScore = n > 0 ? scores.reduce((a, b) => a + b, 0) / n : 0;
  const fullScoreCount = slice.records.filter((r) => Math.abs(getTotal(r) - maxScore) < 1e-6).length;
  const zeroScoreCount = slice.records.filter((r) => getTotal(r) <= 0).length;
  const subquestionStats: GroundTruthMetrics["subquestionStats"] = {};
  for (const sq of slice.rubric.subquestions) {
    let sum = 0;
    let cnt = 0;
    let full = 0;
    let zero = 0;
    for (const r of slice.records) {
      const subArr = (r as unknown as { gradingResult?: { subquestions?: Array<{ subquestionId: string; score: number }> } }).gradingResult?.subquestions ?? [];
      const s = subArr.find((x) => x.subquestionId === sq.id);
      if (!s) continue;
      cnt += 1;
      sum += s.score ?? 0;
      if (sq.maxScore > 0 && Math.abs((s.score ?? 0) - sq.maxScore) < 1e-6) full += 1;
      if ((s.score ?? 0) <= 0) zero += 1;
    }
    subquestionStats[sq.id] = {
      subquestionId: sq.id,
      title: sq.title,
      maxScore: sq.maxScore,
      evaluatedCount: cnt,
      meanScore: cnt > 0 ? sum / cnt : 0,
      scoreRate: cnt > 0 && sq.maxScore > 0 ? sum / (cnt * sq.maxScore) : 0,
      fullCount: full,
      zeroCount: zero,
      blankCount: 0,
      noisyOrUncertainCount: 0
    };
  }
  return {
    sliceId: slice.sliceId,
    sampleCount: n,
    meanScore,
    totalMaxScore: maxScore,
    fullScoreCount,
    zeroScoreCount,
    scoreDistribution: {},
    subquestionStats
  };
}

/**
 * Local public-only verifier & telemetry aggregator for Arch-A outputs.
 * Strictly NEVER reads private ground truth (`tmp/analytics-eval/datasets/truth/`).
 * Validates Zod contract compliance, public anti-fluff / zero-jargon score, split-half stability,
 * and internal gate audit metrics.
 */

const OUT_DIR = path.resolve(process.cwd(), "experiments/arch-a-graph/outputs", process.argv[2] || "v1");

async function main() {
  const files = (await readdir(OUT_DIR)).filter((f) => f.endsWith(".submission.json")).sort();
  console.log(`=== Arch-A Public Self-Audit (${OUT_DIR}, ${files.length} submissions) ===`);

  const rows: Array<Record<string, unknown>> = [];
  const subByStem = new Map<string, ReturnType<typeof validateSubmission>>();

  for (const file of files) {
    const stem = file.replace(/\.submission\.json$/, "");
    const subPath = path.join(OUT_DIR, file);
    const repPath = path.join(OUT_DIR, `${stem}.report.json`);
    const sub = validateSubmission(JSON.parse(await readFile(subPath, "utf8")));
    subByStem.set(stem, sub);
    const rep = JSON.parse(await readFile(repPath, "utf8")) as ArchADiagnosticReport;
    const inputPath = path.resolve(process.cwd(), "tmp/analytics-eval/datasets/inputs", `${sub.metadata.datasetSliceId}.json`);
    const slice = JSON.parse(await readFile(inputPath, "utf8")) as EvalDatasetSlice;
    const grounding = runGroundingAudit(sub, slice, computePublicSliceMetrics(slice));
    const antiFluff = runAntiFluffAudit(sub);

    rows.push({
      stem,
      n: sub.cohortMetricsClaimed.sampleCount,
      d1Ground: grounding.deterministicD1Score,
      gIssues: grounding.issues.length,
      findings: sub.findings.length,
      hiddenSubgroups: sub.hiddenSubgroups.length,
      contrastPairs: sub.classroomPlaybook.anonymizedContrastPairs.length,
      interventions: sub.classroomPlaybook.stratifiedInterventions.length,
      d3PublicDet: antiFluff.deterministicD3Score,
      pureFluff: antiFluff.pureFluffCount,
      jargonLeaks: antiFluff.jargonLeakCount,
      dupRatio: antiFluff.duplicateSentenceRatio,
      preGateViol: rep.verificationAudit.preGateViolationCount,
      postGateViol: rep.verificationAudit.postGateViolationCount
    });

    if (grounding.issues.length > 0) {
      console.log(`  [D1 ISSUE ${stem}]`, grounding.issues.map((i) => `${i.code}:${i.detail.slice(0, 90)}`).join(" | "));
    }
    if (antiFluff.jargonLeakCount > 0 || antiFluff.pureFluffCount > 0) {
      console.log(`  [WARN ${stem}] fluff=${antiFluff.fluffHits.map((h) => h.phrase).join(",")} jargon=${antiFluff.jargonHits.map((j) => j.token).join(",")}`);
    }
  }

  console.table(rows);

  // Check CV split stability pairs if present
  for (const base of ["cv-bench-small-projectile", "cv-bench-large-mu-x"]) {
    const a = subByStem.get(`${base}-half-a`);
    const b = subByStem.get(`${base}-half-b`);
    if (a && b) {
      const stab = computeSplitStability(a, b);
      console.log(`[D5 Split-Half Stability] ${base}:`, JSON.stringify(stab));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
