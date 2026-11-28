import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { validateSubmission } from "../../../scripts/analytics-eval/contract.ts";
import { runAntiFluffAudit } from "../../../scripts/analytics-eval/antiFluff.ts";

const dir = path.resolve(process.argv[2] || "experiments/arch-b-hypo/runs/v1-deepseek-full");
const files = readdirSync(dir).filter((f) => f.endsWith(".submission.json")).sort();

console.log(`=== SELF AUDIT (${dir}, ${files.length} files) ===`);
for (const file of files) {
  const full = path.join(dir, file);
  const raw = JSON.parse(readFileSync(full, "utf8"));
  const sub = validateSubmission(raw);
  const af = runAntiFluffAudit(sub);
  console.log(
    `${sub.metadata.datasetSliceId.padEnd(32)} | D3=${String(af.deterministicD3Score).padStart(3)} | fluff=${af.pureFluffCount} | jargon=${af.jargonLeakCount} | dup=${(af.duplicateSentenceRatio * 100).toFixed(1)}% | anc/1k=${af.anchorDensityPer1000Chars} | find=${sub.findings.length} sub=${sub.hiddenSubgroups.length} abs=${sub.abstentionsAndLimitations.length}`
  );
  if (af.jargonHits.length > 0) {
    console.log("   JARGON:", af.jargonHits.slice(0, 5).map((j) => `${j.kind}:${j.token}`).join(", "));
  }
  if (af.fluffHits.length > 0) {
    console.log("   FLUFF:", af.fluffHits.slice(0, 5).map((f) => `${f.phrase}(anc=${f.anchored})`).join(", "));
  }
  if (af.penalties.length > 0) {
    console.log("   PENALTIES:", af.penalties.map((p) => `${p.code}(-${p.pointsDeducted}): ${p.detail}`).join(" | "));
  }
}
