import { createDecipheriv } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const DATA_DIR = path.resolve(".data");

async function decryptModelConfig() {
  const keyRaw = (await readFile(path.join(DATA_DIR, "master.key"), "utf8")).trim();
  const key = Buffer.from(keyRaw, "base64");
  const enc = JSON.parse(await readFile(path.join(DATA_DIR, "model-config.enc.json"), "utf8"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(enc.iv, "base64"));
  decipher.setAuthTag(Buffer.from(enc.tag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(enc.data, "base64")),
    decipher.final()
  ]);
  return JSON.parse(decrypted.toString("utf8"));
}

function selectEffectiveRecords(records: any[]) {
  const supersededIds = new Set(
    records.flatMap((r) => (r.result?.previousResultId ? [r.result.previousResultId] : []))
  );
  return records.filter((r) => {
    if (r.result?.status === "failed") return false;
    if (supersededIds.has(r.result?.id)) return false;
    return true;
  });
}

function effectiveScore(rec: any): number {
  if (rec.humanReview?.status === "confirmed" && typeof rec.humanReview.overrideTotalScore === "number") {
    return rec.humanReview.overrideTotalScore;
  }
  return rec.result?.totalScore ?? 0;
}

async function main() {
  const hist = JSON.parse(await readFile(path.join(DATA_DIR, "history.json"), "utf8"));
  console.log("=== TEMPLATES IN history.json ===", hist.templates.length);
  for (const t of hist.templates) {
    let records = t.records ?? [];
    if (t.recordsShardFile) {
      try {
        const shard = JSON.parse(await readFile(path.join(DATA_DIR, t.recordsShardFile), "utf8"));
        records = Array.isArray(shard) ? shard : (shard.records ?? []);
      } catch (e: any) {
        console.log("SHARD ERR:", t.id, e.message);
      }
    }
    const eff = selectEffectiveRecords(records);
    const scores = eff.map(effectiveScore);
    const mean = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    const std = scores.length ? Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length) : 0;
    const hasOcr = eff.filter((r) => (r.result?.ocrTranscription?.lines?.length ?? 0) > 0).length;
    const hasEvLines = eff.filter((r) => (r.result?.evidence?.lines?.length ?? 0) > 0).length;
    const hasNg = eff.filter((r) => Boolean(r.result?.nextgenAudit)).length;
    const hasSq = eff.filter((r) => Boolean(r.result?.smallQuestionAudit)).length;
    const hasDec = eff.filter((r) => (r.result?.subquestions ?? []).some((s: any) => (s.decisions?.length ?? 0) > 0)).length;
    console.log(JSON.stringify({
      id: t.id,
      title: t.title,
      builtIn: Boolean(t.builtIn),
      qType: t.rubric?.questionType ?? "large",
      subject: t.rubric?.subject ?? "physics",
      totalScore: t.rubric?.totalScore ?? t.totalScore,
      subqs: (t.rubric?.subquestions ?? []).length,
      rawRecs: records.length,
      effRecs: eff.length,
      mean: Number(mean.toFixed(2)),
      std: Number(std.toFixed(2)),
      min: scores.length ? Math.min(...scores) : null,
      max: scores.length ? Math.max(...scores) : null,
      hasOcr,
      hasEvLines,
      hasNg,
      hasSq,
      hasDec
    }));
  }

  const cfg = await decryptModelConfig();
  console.log("=== MODEL CONFIG (REDACTED) ===");
  console.log(JSON.stringify({
    name: cfg.name,
    baseUrl: cfg.baseUrl,
    visionModel: cfg.visionModel,
    textModel: cfg.textModel,
    reviewBaseUrl: cfg.reviewBaseUrl,
    reviewModel: cfg.reviewModel,
    hasApiKey: Boolean(cfg.apiKey),
    cohortRoute: cfg.modelRoutes?.cohort_learning_analytics,
    synthRoute: cfg.modelRoutes?.history_annotation_synthesis,
    annRoute: cfg.modelRoutes?.history_answer_annotation,
    customEndpoints: (cfg.customEndpoints ?? []).map((e: any) => ({
      id: e.id,
      name: e.name,
      baseUrl: e.baseUrl,
      defaultModel: e.defaultModel,
      hasApiKey: Boolean(e.apiKey)
    }))
  }, null, 2));

  const annDir = path.join(DATA_DIR, "history-annotations");
  try {
    const annList = await readdir(annDir);
    console.log("=== EXISTING history-annotations ===", annList);
  } catch {}
  const laDir = path.join(DATA_DIR, "learning-analytics");
  try {
    const laList = await readdir(laDir);
    console.log("=== EXISTING learning-analytics ===", laList);
  } catch {}
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
