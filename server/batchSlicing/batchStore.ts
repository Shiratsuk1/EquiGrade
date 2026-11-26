import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicRenameWithRetry } from "../jsonFileCache.js";
import {
  backfillResultsWithPii,
  loadEncryptedPiiVault,
  queryPiiVault,
  saveEncryptedPiiVault
} from "../piiAnonymizer.js";
import type {
  AnonymousGradingResultInput,
  BatchPiiBackfillResponse,
  PaginatedSlicesResponse,
  PiiMappingEntry,
  SlicingBatchManifest,
  SlicingBatchSummary
} from "../../shared/batchSlicingTypes.js";

const MAX_RETAINED_SLICING_BATCHES = 50;
const BATCH_ID_PATTERN = /^[a-f0-9-]{8,64}$/i;
const SLICE_FILE_NAME_PATTERN = /^slice-[a-f0-9-]+\.(?:webp|png|jpg)$/i;

export function resolveBatchSlicingDataDir(overrideDataDir?: string): string {
  if (overrideDataDir?.trim()) {
    return path.resolve(overrideDataDir.trim());
  }
  return process.env.APP_DATA_DIR
    ? path.resolve(process.env.APP_DATA_DIR)
    : path.resolve(".data");
}

export function resolveBatchSlicingRootDir(overrideDataDir?: string): string {
  return path.join(resolveBatchSlicingDataDir(overrideDataDir), "batch-slicing");
}

export function resolveBatchDirectory(batchId: string, overrideDataDir?: string): string | null {
  if (!BATCH_ID_PATTERN.test(batchId)) return null;
  const root = path.resolve(resolveBatchSlicingRootDir(overrideDataDir));
  const resolved = path.resolve(root, batchId);
  return resolved.startsWith(`${root}${path.sep}`) ? resolved : null;
}

export function resolveSlicingBatchAssetPath(
  batchId: string,
  fileName: string,
  overrideDataDir?: string
): string | null {
  if (!BATCH_ID_PATTERN.test(batchId) || !SLICE_FILE_NAME_PATTERN.test(fileName)) return null;
  const batchDir = resolveBatchDirectory(batchId, overrideDataDir);
  if (!batchDir) return null;
  const slicesDir = path.resolve(batchDir, "slices");
  const resolved = path.resolve(slicesDir, fileName);
  return resolved.startsWith(`${slicesDir}${path.sep}`) ? resolved : null;
}

export function toBatchSummary(manifest: SlicingBatchManifest): SlicingBatchSummary {
  const { slices: _omitted, ...summary } = manifest;
  return summary;
}

async function cleanupExpiredBatches(keepBatchId: string, overrideDataDir?: string): Promise<void> {
  try {
    const root = resolveBatchSlicingRootDir(overrideDataDir);
    const entries = await readdir(root, { withFileTypes: true });
    const directories = entries.filter((entry) => entry.isDirectory() && BATCH_ID_PATTERN.test(entry.name));
    if (directories.length <= MAX_RETAINED_SLICING_BATCHES) return;

    const withStats = await Promise.all(
      directories.map(async (entry) => {
        const dirPath = path.join(root, entry.name);
        try {
          const info = await stat(dirPath);
          return { name: entry.name, dirPath, mtimeMs: info.mtimeMs };
        } catch {
          return null;
        }
      })
    );

    const sorted = withStats
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const preserved = new Set<string>([keepBatchId]);
    for (const item of sorted) {
      if (preserved.size >= MAX_RETAINED_SLICING_BATCHES) break;
      preserved.add(item.name);
    }

    await Promise.all(
      sorted
        .filter((item) => !preserved.has(item.name))
        .map((item) => rm(item.dirPath, { recursive: true, force: true }).catch(() => undefined))
    );
  } catch {
    // Background retention cleanup must never interrupt batch completion.
  }
}

export async function persistSlicingBatchArtifacts(input: {
  manifest: SlicingBatchManifest;
  piiEntries: PiiMappingEntry[];
  dataDir?: string;
}): Promise<void> {
  const batchDir = resolveBatchDirectory(input.manifest.batchId, input.dataDir);
  if (!batchDir) {
    throw new Error("批量切题批次 ID 无效");
  }
  await mkdir(batchDir, { recursive: true });

  const manifestPath = path.join(batchDir, "batch.json");
  const tempPath = `${manifestPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, JSON.stringify(input.manifest, null, 2), "utf8");
    await atomicRenameWithRetry(tempPath, manifestPath);
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }

  const vaultPath = path.join(batchDir, "pii-vault.enc.json");
  await saveEncryptedPiiVault({
    vaultPath,
    batchId: input.manifest.batchId,
    entries: input.piiEntries,
    dataDir: input.dataDir
  });

  void cleanupExpiredBatches(input.manifest.batchId, input.dataDir);
}

export async function getSlicingBatch(
  batchId: string,
  overrideDataDir?: string
): Promise<SlicingBatchManifest | null> {
  const batchDir = resolveBatchDirectory(batchId, overrideDataDir);
  if (!batchDir) return null;
  try {
    const raw = await readFile(path.join(batchDir, "batch.json"), "utf8");
    const parsed = JSON.parse(raw) as SlicingBatchManifest;
    return parsed.batchId === batchId ? parsed : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function listSlicingBatches(
  limit = 20,
  overrideDataDir?: string
): Promise<SlicingBatchSummary[]> {
  const root = resolveBatchSlicingRootDir(overrideDataDir);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const batchDirs = entries.filter((entry) => entry.isDirectory() && BATCH_ID_PATTERN.test(entry.name));
  const manifests = await Promise.all(
    batchDirs.map(async (entry) => {
      try {
        const manifest = await getSlicingBatch(entry.name, overrideDataDir);
        return manifest ? toBatchSummary(manifest) : null;
      } catch {
        return null;
      }
    })
  );

  return manifests
    .filter((item): item is SlicingBatchSummary => Boolean(item))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, Math.max(1, Math.min(200, limit)));
}

export async function getSlicingBatchSlices(
  batchId: string,
  options?: {
    offset?: number;
    limit?: number;
    questionId?: string;
    dataDir?: string;
  }
): Promise<PaginatedSlicesResponse | null> {
  const manifest = await getSlicingBatch(batchId, options?.dataDir);
  if (!manifest) return null;

  const questionId = options?.questionId?.trim() || undefined;
  const filtered = questionId
    ? manifest.slices.filter((slice) => slice.questionId === questionId)
    : manifest.slices;

  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));

  return {
    batchId,
    total: filtered.length,
    offset,
    limit,
    ...(questionId ? { questionId } : {}),
    slices: filtered.slice(offset, offset + limit)
  };
}

export async function querySlicingBatchPiiMapping(
  batchId: string,
  filter?: {
    anonymousId?: string;
    anonymousLabel?: string;
    realStudentId?: string;
    dataDir?: string;
  }
): Promise<PiiMappingEntry[] | null> {
  const batchDir = resolveBatchDirectory(batchId, filter?.dataDir);
  if (!batchDir) return null;
  const vault = await loadEncryptedPiiVault({
    vaultPath: path.join(batchDir, "pii-vault.enc.json"),
    expectedBatchId: batchId,
    dataDir: filter?.dataDir
  });
  if (!vault) return null;
  return queryPiiVault(vault, filter);
}

export async function backfillSlicingBatchResults(
  batchId: string,
  anonymousResults: AnonymousGradingResultInput[],
  overrideDataDir?: string
): Promise<BatchPiiBackfillResponse | null> {
  const batchDir = resolveBatchDirectory(batchId, overrideDataDir);
  if (!batchDir) return null;
  const vault = await loadEncryptedPiiVault({
    vaultPath: path.join(batchDir, "pii-vault.enc.json"),
    expectedBatchId: batchId,
    dataDir: overrideDataDir
  });
  if (!vault) return null;
  return backfillResultsWithPii(vault, anonymousResults);
}

export async function deleteSlicingBatch(
  batchId: string,
  overrideDataDir?: string
): Promise<boolean> {
  const batchDir = resolveBatchDirectory(batchId, overrideDataDir);
  if (!batchDir) return false;
  const existing = await getSlicingBatch(batchId, overrideDataDir);
  if (!existing) return false;
  await rm(batchDir, { recursive: true, force: true });
  return true;
}
