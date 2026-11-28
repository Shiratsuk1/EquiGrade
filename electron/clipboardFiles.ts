import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { clipboard } from "electron";
import type {
  ClipboardFileAccept,
  ClipboardFilePayload,
  ReadClipboardFilesRequest,
  ReadClipboardFilesResult
} from "../shared/electron.js";
import { MAX_IMAGE_BYTES } from "../shared/uiConstants.js";

const execFileAsync = promisify(execFile);

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
};

const DOCUMENT_MIME_BY_EXT: Record<string, string> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown"
};

export function resolveAllowedClipboardMimeType(filePath: string, accept: ClipboardFileAccept): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (accept === "image") return IMAGE_MIME_BY_EXT[ext] ?? null;
  if (accept === "document") return DOCUMENT_MIME_BY_EXT[ext] ?? null;
  return IMAGE_MIME_BY_EXT[ext] ?? DOCUMENT_MIME_BY_EXT[ext] ?? null;
}

export function decodeWindowsFileNameW(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 2) return null;
  const raw = buffer.toString("utf16le");
  const nulIndex = raw.indexOf("\0");
  const trimmed = (nulIndex >= 0 ? raw.slice(0, nulIndex) : raw).trim();
  return trimmed ? trimmed : null;
}

export function parseFileUriList(raw: string): string[] {
  const paths: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("file://")) {
      try {
        paths.push(fileURLToPath(trimmed));
      } catch {
        // Ignore malformed file URIs.
      }
    }
  }
  return paths;
}

async function readWindowsMultiFileDropList(fallbackSinglePath: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $list = [System.Windows.Forms.Clipboard]::GetFileDropList(); if ($list) { $list | ForEach-Object { $_ } }"
      ],
      {
        windowsHide: true,
        timeout: 1500,
        maxBuffer: 256 * 1024,
        encoding: "utf8"
      }
    );
    const lines = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length > 0) return lines;
  } catch {
    // Fall back silently to the instant FileNameW path.
  }
  return [fallbackSinglePath];
}

async function readNativeClipboardFilePaths(allowMultiple: boolean): Promise<string[]> {
  if (process.platform === "win32") {
    const singlePath = decodeWindowsFileNameW(clipboard.readBuffer("FileNameW"));
    if (!singlePath) return [];
    if (!allowMultiple) return [singlePath];
    return await readWindowsMultiFileDropList(singlePath);
  }
  if (process.platform === "darwin") {
    const uri = clipboard.read("public.file-url").trim();
    if (!uri) return [];
    return parseFileUriList(uri);
  }
  const uriList = clipboard.read("text/uri-list");
  return uriList ? parseFileUriList(uriList) : [];
}

export async function readClipboardFilesFromSystem(
  request: ReadClipboardFilesRequest = {}
): Promise<ReadClipboardFilesResult> {
  const accept: ClipboardFileAccept = request.accept ?? "all";
  const allowMultiple = Boolean(request.allowMultiple);
  const rawMaxFiles = typeof request.maxFiles === "number" && Number.isFinite(request.maxFiles)
    ? Math.trunc(request.maxFiles)
    : (allowMultiple ? 20 : 1);
  const maxFiles = Math.max(1, Math.min(20, rawMaxFiles));

  const rawPaths = await readNativeClipboardFilePaths(allowMultiple);
  const scanLimit = Math.max(maxFiles, 20);
  const uniquePaths = Array.from(new Set(rawPaths)).slice(0, scanLimit);

  const files: ClipboardFilePayload[] = [];
  const rejectedNames: string[] = [];

  if (uniquePaths.length > 0) {
    for (const filePath of uniquePaths) {
      const fileName = path.basename(filePath) || filePath;
      const mimeType = resolveAllowedClipboardMimeType(filePath, accept);
      if (!mimeType) {
        rejectedNames.push(fileName);
        continue;
      }
      try {
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0 || info.size > MAX_IMAGE_BYTES) {
          rejectedNames.push(fileName);
          continue;
        }
        const buf = await readFile(filePath);
        files.push({
          name: fileName,
          mimeType,
          bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        });
        if ((!allowMultiple && files.length >= 1) || files.length >= maxFiles) break;
      } catch {
        rejectedNames.push(fileName);
      }
    }
    return { files, rejectedNames };
  }

  // No file drop list in clipboard: fall back to native bitmap image if images are accepted.
  if (accept === "image" || accept === "all") {
    const image = clipboard.readImage();
    if (!image.isEmpty()) {
      const png = image.toPNG();
      if (png.length > 0 && png.length <= MAX_IMAGE_BYTES) {
        files.push({
          name: `剪贴板图片-${Date.now()}.png`,
          mimeType: "image/png",
          bytes: new Uint8Array(png.buffer, png.byteOffset, png.byteLength)
        });
      } else if (png.length > MAX_IMAGE_BYTES) {
        rejectedNames.push("剪贴板图片.png");
      }
    }
  }

  return { files, rejectedNames };
}
