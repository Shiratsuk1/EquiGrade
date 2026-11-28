import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  validateSubmission,
  type DiagnosticEvalSubmission,
  type EvalDatasetSlice
} from "../../scripts/analytics-eval/contract.js";
import { runAntiFluffAudit } from "../../scripts/analytics-eval/antiFluff.js";
import { computeSplitStability } from "../../scripts/analytics-eval/stabilityAudit.js";

function collectRecordTextBlob(record: EvalDatasetSlice["records"][number]): string {
  const parts: string[] = [];
  for (const l of record.result.ocrTranscription?.lines ?? []) {
    if (l.text) parts.push(l.text);
    if (l.latex) parts.push(l.latex);
  }
  for (const l of record.result.evidence?.lines ?? []) {
    if (l.text) parts.push(l.text);
    if (l.latex) parts.push(l.latex);
  }
  for (const sq of record.result.subquestions ?? []) {
    if (sq.studentFinalAnswer) parts.push(sq.studentFinalAnswer);
    for (const d of sq.decisions ?? []) {
      if (d.evidenceQuote) parts.push(d.evidenceQuote);
    }
  }
  for (const ng of record.result.nextgenAudit?.subquestions ?? []) {
    if (ng.stage1Blind?.effectiveTranscription) parts.push(ng.stage1Blind.effectiveTranscription);
    for (const seg of ng.stage1Blind?.inkSegments ?? []) {
      if (seg.text) parts.push(seg.text);
      if (seg.latex) parts.push(seg.latex);
    }
  }
  for (const sm of record.result.smallQuestionAudit?.recognitions ?? []) {
    if (sm.finalAnswer) parts.push(sm.finalAnswer);
    if (sm.blindTranscriber?.extractedAnswer) parts.push(sm.blindTranscriber.extractedAnswer);
  }
  return parts.join("\n");
}

function norm(s: string): string {
  return s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

async function auditGroup(groupDirName: string) {
  const dir = path.resolve("experiments/arch-c-contrast/outputs", groupDirName);
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".submission.json")).sort();
  } catch {
    return;
  }

  console.log(`\n==================== GROUP: ${groupDirName} (${files.length} submissions) ====================`);
  const bySlice = new Map<string, DiagnosticEvalSubmission>();
  for (const f of files) {
    const fullPath = path.join(dir, f);
    const raw = JSON.parse(await readFile(fullPath, "utf8"));
    const sub: DiagnosticEvalSubmission = validateSubmission(raw);
    bySlice.set(sub.metadata.datasetSliceId, sub);
    const slicePath = path.resolve("tmp/analytics-eval/datasets/inputs", `${sub.metadata.datasetSliceId}.json`);
    const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
    const recordMap = new Map(slice.records.map((r) => [r.id, r]));

    let totalAnchors = 0;
    let verbatimMatchAnchors = 0;
    let invalidAffectedIds = 0;
    let totalAffectedIds = 0;

    for (const finding of sub.findings) {
      for (const rid of finding.affectedRecordIds) {
        totalAffectedIds += 1;
        if (!recordMap.has(rid)) invalidAffectedIds += 1;
      }
      for (const a of finding.evidenceAnchors) {
        totalAnchors += 1;
        const rec = recordMap.get(a.recordId);
        if (!rec) continue;
        const blob = collectRecordTextBlob(rec);
        if (blob.includes(a.quote) || norm(blob).includes(norm(a.quote))) {
          verbatimMatchAnchors += 1;
        }
      }
    }

    let totalPairQuotes = 0;
    let matchedPairQuotes = 0;
    let selfPairs = 0;
    for (const pair of sub.classroomPlaybook.anonymizedContrastPairs) {
      if (pair.recordIdA === pair.recordIdB) selfPairs += 1;
      for (const [rid, quote] of [
        [pair.recordIdA, pair.quoteA],
        [pair.recordIdB, pair.quoteB]
      ] as const) {
        totalPairQuotes += 1;
        const rec = recordMap.get(rid);
        if (!rec) continue;
        const blob = collectRecordTextBlob(rec);
        if (blob.includes(quote) || norm(blob).includes(norm(quote))) {
          matchedPairQuotes += 1;
        }
      }
    }

    const antiFluff = runAntiFluffAudit(sub);
    console.log(
      `${sub.metadata.datasetSliceId.padEnd(33)} | N=${String(sub.cohortMetricsClaimed.sampleCount).padEnd(3)} | F=${sub.findings.length} SubG=${sub.hiddenSubgroups.length} Pairs=${sub.classroomPlaybook.anonymizedContrastPairs.length}(self=${selfPairs}) Abs=${sub.abstentionsAndLimitations.length} | Anch=${verbatimMatchAnchors}/${totalAnchors} PairQ=${matchedPairQuotes}/${totalPairQuotes} BadID=${invalidAffectedIds}/${totalAffectedIds} | Jargon=${antiFluff.jargonHits.length} Fluff=${antiFluff.fluffHits.length}`
    );
  }

  // Run D5 stability self-check on both CV pairs if present
  for (const base of ["cv-bench-large-mu-x", "cv-bench-small-projectile"]) {
    const a = bySlice.get(`${base}-half-a`);
    const b = bySlice.get(`${base}-half-b`);
    if (a && b) {
      const stab = computeSplitStability(a, b);
      console.log(`  [D5 STABILITY] ${base}: score=${stab.d5StabilityScore}/100 | subqJ=${stab.subquestionTargetJaccard} | catJ=${stab.categorySignatureJaccard} | physCos=${stab.physicsConceptCosine} | playCos=${stab.playbookFocusAgreement} | contradictions=${stab.contradictionCount}`);
      if (stab.contradictions.length > 0) {
        console.log(`     contradictions: ${JSON.stringify(stab.contradictions)}`);
      }
    }
  }
}

async function main() {
  for (const g of [
    "full_ds_v2",
    "full_ds_v1",
    "ablation_no_contrastive_v1",
    "ablation_no_watershed_v1"
  ]) {
    await auditGroup(g);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
