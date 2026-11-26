import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { LocalPipelineTask } from "../shared/types.js";
import { normalizeUploadedFileName } from "./historyStore.js";
import { atomicRenameWithRetry } from "./jsonFileCache.js";

interface StoredLocalPipelineAnswer extends Omit<LocalPipelineTask["answers"][number], "url"> {
  diskName: string;
}

interface StoredLocalPipelineTask extends Omit<LocalPipelineTask, "answers"> {
  answers: StoredLocalPipelineAnswer[];
}

const dataDirectory = process.env.APP_DATA_DIR
  ? path.resolve(process.env.APP_DATA_DIR)
  : path.resolve(".data");
const taskDirectory = path.join(dataDirectory, "local-pipeline-tasks");
const MAX_RETAINED_LOCAL_PIPELINE_TASKS = 20;

function extensionFor(file: Express.Multer.File): string {
  const fromName = path.extname(file.originalname).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  if (file.mimetype === "image/png") return ".png";
  if (file.mimetype === "image/webp") return ".webp";
  return ".jpg";
}

function publicTask(task: StoredLocalPipelineTask): LocalPipelineTask {
  return {
    ...task,
    answers: task.answers.map(({ diskName, ...answer }) => ({
      ...answer,
      url: `/api/pipeline-task-assets/${task.id}/${diskName}`
    }))
  };
}

async function cleanupExpiredLocalPipelineTasks(keepTaskId: string): Promise<void> {
  try {
    const entries = await readdir(taskDirectory, { withFileTypes: true });
    const directories = entries.filter((entry) => entry.isDirectory() && /^[a-f0-9-]+$/i.test(entry.name));
    if (directories.length <= MAX_RETAINED_LOCAL_PIPELINE_TASKS) return;

    const metadata = await Promise.all(directories.map(async (entry) => {
      const dirPath = path.join(taskDirectory, entry.name);
      try {
        const info = await stat(dirPath);
        return { name: entry.name, dirPath, mtimeMs: info.mtimeMs };
      } catch {
        return null;
      }
    }));

    const valid = metadata
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const preserved = new Set<string>([keepTaskId]);
    for (const item of valid) {
      if (preserved.size >= MAX_RETAINED_LOCAL_PIPELINE_TASKS) break;
      preserved.add(item.name);
    }

    const toDelete = valid.filter((item) => !preserved.has(item.name));
    await Promise.all(toDelete.map((item) => rm(item.dirPath, { recursive: true, force: true }).catch(() => undefined)));
  } catch {
    // Best-effort background cleanup must never disrupt task creation.
  }
}

export async function createLocalPipelineTask(input: {
  templateId: string;
  templateTitle: string;
  totalScore: number;
  files: Express.Multer.File[];
  studentIds: string[];
}): Promise<LocalPipelineTask> {
  const id = crypto.randomUUID();
  const directory = path.join(taskDirectory, id);
  await mkdir(directory, { recursive: true });
  const answers: StoredLocalPipelineAnswer[] = [];

  try {
    for (const [index, file] of input.files.entries()) {
      const answerId = crypto.randomUUID();
      const diskName = `answer-${answerId}${extensionFor(file)}`;
      await writeFile(path.join(directory, diskName), file.buffer);
      answers.push({
        id: answerId,
        studentId: input.studentIds[index]?.trim() || `学生 ${String(index + 1).padStart(2, "0")}`,
        fileName: normalizeUploadedFileName(file.originalname),
        mimeType: file.mimetype,
        diskName
      });
    }

    const task: StoredLocalPipelineTask = {
      id,
      templateId: input.templateId,
      templateTitle: input.templateTitle,
      totalScore: input.totalScore,
      createdAt: new Date().toISOString(),
      answers
    };
    const taskJsonPath = path.join(directory, "task.json");
    const temporary = `${taskJsonPath}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(task, null, 2), "utf8");
      await atomicRenameWithRetry(temporary, taskJsonPath);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    void cleanupExpiredLocalPipelineTasks(id);
    return publicTask(task);
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function getLocalPipelineTask(id: string): Promise<LocalPipelineTask | null> {
  if (!/^[a-f0-9-]+$/i.test(id)) return null;
  try {
    const task = JSON.parse(await readFile(path.join(taskDirectory, id, "task.json"), "utf8")) as StoredLocalPipelineTask;
    if (task.id !== id) return null;
    return publicTask(task);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function resolveLocalPipelineTaskAssetPath(taskId: string, diskName: string): string | null {
  if (!/^[a-f0-9-]+$/i.test(taskId) || !/^answer-[a-f0-9-]+\.[a-z0-9]+$/i.test(diskName)) return null;
  const resolved = path.resolve(taskDirectory, taskId, diskName);
  const expectedParent = `${path.resolve(taskDirectory, taskId)}${path.sep}`;
  return resolved.startsWith(expectedParent) ? resolved : null;
}
