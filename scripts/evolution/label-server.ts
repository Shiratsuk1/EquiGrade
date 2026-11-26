import express from "express";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildStratifiedSplits } from "./finalize-splits.js";
import type { EvolutionDatasetManifest, GroundTruthLabel } from "./schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const benchDir = path.join(projectRoot, ".data", "evolution_bench");
const katexDistDir = path.join(projectRoot, "node_modules", "katex", "dist");
const manifestPath = path.join(benchDir, "manifest.json");
const workbenchHtmlPath = path.join(__dirname, "workbench.html");

let writeChain: Promise<void> = Promise.resolve();

async function loadManifest(): Promise<EvolutionDatasetManifest> {
  if (!existsSync(manifestPath)) {
    throw new Error(`尚未生成筛矿清单 ${manifestPath}，请先运行 mine-local-candidates.ts`);
  }
  return JSON.parse(await readFile(manifestPath, "utf8")) as EvolutionDatasetManifest;
}

function enqueueSave(mutator: (m: EvolutionDatasetManifest) => void): Promise<EvolutionDatasetManifest> {
  const next = writeChain.then(async () => {
    const manifest = await loadManifest();
    mutator(manifest);
    manifest.updatedAt = new Date().toISOString();
    const tmpPath = `${manifestPath}.tmp`;
    await writeFile(tmpPath, JSON.stringify(manifest, null, 2), "utf8");
    await rename(tmpPath, manifestPath);
    return manifest;
  });
  writeChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

const app = express();
app.use(express.json({ limit: "2mb" }));

app.use("/bench-assets", express.static(benchDir));
app.use("/vendor/katex", express.static(katexDistDir));

app.get("/api/manifest", async (_req, res) => {
  try {
    const manifest = await loadManifest();
    res.set("Cache-Control", "no-store");
    res.json(manifest);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put("/api/samples/:sampleId/truth", async (req, res) => {
  try {
    const { sampleId } = req.params;
    const body = req.body as Omit<GroundTruthLabel, "lockedBy" | "lockedAt"> | null;
    let updatedSample = null;
    await enqueueSave((manifest) => {
      const target = manifest.samples.find((s) => s.sampleId === sampleId);
      if (!target) throw new Error(`找不到样本: ${sampleId}`);
      if (body === null) {
        target.groundTruth = null;
      } else {
        const subquestions = body.subquestions.map((sq) => ({
          ...sq,
          awardedScore: Math.max(0, Math.min(sq.maxScore, Number(sq.awardedScore ?? 0)))
        }));
        const totalScore = subquestions.reduce((acc, sq) => acc + sq.awardedScore, 0);
        target.groundTruth = {
          lockedBy: "human_jiaqi",
          lockedAt: new Date().toISOString(),
          totalScore,
          maxScore: target.rubric.totalScore,
          subquestions,
          overallNote: body.overallNote ?? ""
        };
      }
      updatedSample = target;
    });
    res.json({ ok: true, sample: updatedSample });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/batch-lock-consensus", async (_req, res) => {
  try {
    let lockedNow = 0;
    await enqueueSave((manifest) => {
      const now = new Date().toISOString();
      for (const s of manifest.samples) {
        if (s.screening.bucket === "consensus_fast" && !s.groundTruth) {
          s.groundTruth = {
            lockedBy: "human_jiaqi",
            lockedAt: now,
            totalScore: s.suggestedTruth.totalScore,
            maxScore: s.suggestedTruth.maxScore,
            subquestions: s.suggestedTruth.subquestions,
            overallNote: "零先验盲读与历史判分全票一致批量确认"
          };
          lockedNow += 1;
        }
      }
    });
    res.json({ ok: true, lockedNow });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/finalize-splits", async (_req, res) => {
  try {
    await writeChain;
    const summary = await buildStratifiedSplits();
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get("/", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.sendFile(workbenchHtmlPath);
});

const requestedPort = Number(process.env.EVOLUTION_LABEL_PORT ?? 8799);
const server = app.listen(requestedPort, "127.0.0.1", () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
  console.log(`\n[TruthWorkbench] 衡准进化真值拍板台已启动: http://127.0.0.1:${actualPort}`);
});
