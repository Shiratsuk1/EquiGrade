import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EvolutionDatasetManifest, EvolutionSample, EvolutionSplit } from "./schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const benchDir = path.join(projectRoot, ".data", "evolution_bench");
const manifestPath = path.join(benchDir, "manifest.json");

function deterministicHashOrder(key: string): number {
  const hex = createHash("sha256").update(`hengzhun-split-v1::${key}`).digest("hex").slice(0, 8);
  return Number.parseInt(hex, 16);
}

export async function buildStratifiedSplits(): Promise<{
  totalLocked: number;
  unlabeledCount: number;
  trainCount: number;
  valCount: number;
  testCount: number;
  testSha256: string;
}> {
  if (!existsSync(manifestPath)) {
    throw new Error(`未找到评测主清单: ${manifestPath}`);
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as EvolutionDatasetManifest;
  const locked = manifest.samples.filter((s) => s.groundTruth !== null);
  const unlabeledCount = manifest.samples.length - locked.length;

  if (locked.length < 9) {
    throw new Error(`当前已锁定真值样本仅 ${locked.length} 份，至少需要锁定 9 份后才能切分 Train/Val/Test`);
  }

  // Stratify by (source, templateId, full_vs_partial_vs_zero) so every physics topic & error type is balanced!
  const strata = new Map<string, EvolutionSample[]>();
  for (const s of locked) {
    const gt = s.groundTruth!;
    const scoreBand =
      gt.totalScore === 0 ? "zero" : gt.totalScore >= gt.maxScore ? "full" : "partial";
    const hasTrap = gt.subquestions.some((sq) => sq.isPriorTrap || sq.hasStruckOutInk) ? "trap_or_strike" : "clean";
    const key = `${s.source}::${s.templateId}::${scoreBand}::${hasTrap}`;
    const bucket = strata.get(key) ?? [];
    bucket.push(s);
    strata.set(key, bucket);
  }

  const splitAssignment = new Map<string, EvolutionSplit>();

  for (const [, group] of strata.entries()) {
    group.sort((a, b) => deterministicHashOrder(a.sampleId) - deterministicHashOrder(b.sampleId));
    const n = group.length;
    // Target ratio: 42% train, 29% val, 29% test
    for (let i = 0; i < n; i += 1) {
      const mod = i % 10;
      let sp: EvolutionSplit;
      if (n === 1) {
        sp = "train";
      } else if (n === 2) {
        sp = i === 0 ? "train" : "val";
      } else if (mod === 0 || mod === 3 || mod === 5 || mod === 8) {
        sp = "train";
      } else if (mod === 1 || mod === 4 || mod === 7) {
        sp = "val";
      } else {
        sp = "test";
      }
      splitAssignment.set(group[i]!.sampleId, sp);
    }
  }

  for (const s of manifest.samples) {
    s.split = splitAssignment.get(s.sampleId) ?? "unassigned";
  }

  const trainSamples = manifest.samples.filter((s) => s.split === "train");
  const valSamples = manifest.samples.filter((s) => s.split === "val");
  const testSamples = manifest.samples.filter((s) => s.split === "test");

  manifest.updatedAt = new Date().toISOString();
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const trainJson = JSON.stringify(trainSamples, null, 2);
  const valJson = JSON.stringify(valSamples, null, 2);
  const testJson = JSON.stringify(testSamples, null, 2);
  const testSha256 = createHash("sha256").update(testJson).digest("hex");

  await writeFile(path.join(benchDir, "train.json"), trainJson, "utf8");
  await writeFile(path.join(benchDir, "val.json"), valJson, "utf8");
  await writeFile(path.join(benchDir, "test.json"), testJson, "utf8");
  await writeFile(
    path.join(benchDir, "split_seal.json"),
    JSON.stringify(
      {
        sealedAt: manifest.updatedAt,
        totalSamples: manifest.samples.length,
        totalLocked: locked.length,
        unlabeledCount,
        counts: {
          train: trainSamples.length,
          val: valSamples.length,
          test: testSamples.length
        },
        testSetSha256: testSha256,
        policy: "STRICT_ISOLATION: Optimizer and Few-Shot Memory Bank may ONLY read train.json; val.json returns aggregate scalar metrics only; test.json is sealed for final milestone evaluation."
      },
      null,
      2
    ),
    "utf8"
  );

  return {
    totalLocked: locked.length,
    unlabeledCount,
    trainCount: trainSamples.length,
    valCount: valSamples.length,
    testCount: testSamples.length,
    testSha256
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildStratifiedSplits()
    .then((summary) => {
      console.log("[SplitSealer] 已完成分层切分与封箱:", summary);
    })
    .catch((err) => {
      console.error("[SplitSealer] 失败:", err);
      process.exit(1);
    });
}
