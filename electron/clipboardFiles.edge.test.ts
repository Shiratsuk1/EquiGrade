import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES } from "../shared/uiConstants.js";

const mockReadBuffer = vi.fn();
const mockRead = vi.fn();
const mockReadImage = vi.fn();
const mockExecFile = vi.fn();

vi.mock("electron", () => ({
  clipboard: {
    readBuffer: (...args: unknown[]) => mockReadBuffer(...args),
    read: (...args: unknown[]) => mockRead(...args),
    readImage: (...args: unknown[]) => mockReadImage(...args)
  }
}));

vi.mock("node:child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args)
}));

import {
  decodeWindowsFileNameW,
  parseFileUriList,
  readClipboardFilesFromSystem
} from "./clipboardFiles.js";

describe("electron clipboardFiles extreme edge cases", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "hengzhun-clip-edge-"));
    mockReadBuffer.mockReset();
    mockRead.mockReset();
    mockReadImage.mockReset();
    mockExecFile.mockReset();
    mockReadBuffer.mockReturnValue(Buffer.alloc(0));
    mockRead.mockReturnValue("");
    mockReadImage.mockReturnValue({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) });
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("handles mixed file paste: valid Chinese/space docx + unsupported ext + >25MB + 0-byte + directory + missing path", async () => {
    const validDocx = path.join(tempDir, "高三物理 2027 模拟卷 (1).docx");
    const badExe = path.join(tempDir, "payload.exe");
    const emptyTxt = path.join(tempDir, "empty.txt");
    const oversizedPng = path.join(tempDir, "huge.png");
    const subDir = path.join(tempDir, "folder.docx");
    const missingPath = path.join(tempDir, "deleted.docx");

    await writeFile(validDocx, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
    await writeFile(badExe, Buffer.from("MZ"));
    await writeFile(emptyTxt, Buffer.alloc(0));
    await writeFile(oversizedPng, Buffer.alloc(MAX_IMAGE_BYTES + 1, 1));
    await mkdir(subDir);

    const allPaths = [validDocx, badExe, emptyTxt, oversizedPng, subDir, missingPath];

    if (process.platform === "win32") {
      mockReadBuffer.mockReturnValue(Buffer.from(`${validDocx}\0`, "utf16le"));
      mockExecFile.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null, res: { stdout: string; stderr: string }) => void) => {
        cb(null, { stdout: allPaths.join("\r\n"), stderr: "" });
      });
    } else {
      mockRead.mockReturnValue(allPaths.map((p) => `file://${encodeURI(p)}`).join("\n"));
    }

    const result = await readClipboardFilesFromSystem({ accept: "all", allowMultiple: true, maxFiles: 20 });

    expect(result.files).toHaveLength(1);
    expect(result.files[0]!.name).toBe("高三物理 2027 模拟卷 (1).docx");
    expect(result.files[0]!.mimeType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(result.rejectedNames).toEqual([
      "payload.exe",
      "empty.txt",
      "huge.png",
      "folder.docx",
      "deleted.docx"
    ]);
  });

  it("enforces Windows zero-window rule (windowsHide: true) on multi-file clipboard helper and falls back cleanly on timeout/error", async () => {
    if (process.platform !== "win32") return;

    const validDocx = path.join(tempDir, "周考 13.docx");
    await writeFile(validDocx, Buffer.from("PK\x03\x04test"));
    mockReadBuffer.mockReturnValue(Buffer.from(`${validDocx}\0`, "utf16le"));

    let capturedOptions: Record<string, unknown> | undefined;
    mockExecFile.mockImplementation((_cmd: string, _args: string[], opts: Record<string, unknown>, cb: (err: Error | null) => void) => {
      capturedOptions = opts;
      cb(new Error("ETIMEDOUT"));
    });

    const result = await readClipboardFilesFromSystem({ accept: "document", allowMultiple: true });
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expect(capturedOptions?.windowsHide).toBe(true);
    // Falls back cleanly to single FileNameW path when powershell times out
    expect(result.files).toHaveLength(1);
    expect(result.files[0]!.name).toBe("周考 13.docx");
  });

  it("handles non-finite or out-of-range maxFiles (NaN, 0, -5, Infinity) without silently dropping all files", async () => {
    const validDocx = path.join(tempDir, "edge.docx");
    await writeFile(validDocx, Buffer.from("PK\x03\x04edge"));
    if (process.platform === "win32") {
      mockReadBuffer.mockReturnValue(Buffer.from(`${validDocx}\0`, "utf16le"));
    } else {
      mockRead.mockReturnValue(`file://${encodeURI(validDocx)}`);
    }

    // maxFiles: NaN must fall back to default (not slice(0, NaN) -> [])
    const nanResult = await readClipboardFilesFromSystem({ accept: "document", allowMultiple: false, maxFiles: Number.NaN });
    expect(nanResult.files).toHaveLength(1);

    const zeroResult = await readClipboardFilesFromSystem({ accept: "document", allowMultiple: false, maxFiles: 0 });
    expect(zeroResult.files).toHaveLength(1);

    const infResult = await readClipboardFilesFromSystem({ accept: "document", allowMultiple: false, maxFiles: Number.POSITIVE_INFINITY });
    expect(infResult.files).toHaveLength(1);
  });

  it("handles malformed FileNameW buffers and file:// URI edge cases", () => {
    expect(decodeWindowsFileNameW(Buffer.from([0x41]))).toBeNull();
    expect(decodeWindowsFileNameW(Buffer.from("   \0", "utf16le"))).toBeNull();
    expect(parseFileUriList("file://%E0%A4%A/broken\nfile:///C:/dir%20with%20space/%E8%AF%95%E5%8D%B7.docx")).toHaveLength(1);
  });
});
