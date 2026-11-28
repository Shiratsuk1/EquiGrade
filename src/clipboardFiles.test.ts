import { describe, expect, it, vi } from "vitest";
import {
  filterFilesByAccept,
  formatRejectedClipboardHint,
  isSupportedDocumentFile,
  isSupportedImageFile,
  normalizeClipboardFile,
  resolvePastedFiles
} from "./clipboardFiles.js";

function makeClipboardData(options: { files?: File[]; text?: string }): DataTransfer {
  const files = options.files ?? [];
  const items = files.map((file) => ({
    kind: "file" as const,
    type: file.type,
    getAsFile: () => file
  }));
  return {
    files: files as unknown as FileList,
    items: items as unknown as DataTransferItemList,
    getData: (format: string) => (format === "text/plain" ? (options.text ?? "") : "")
  } as unknown as DataTransfer;
}

describe("clipboardFiles", () => {
  it("normalizes empty MIME types for Explorer-copied docx and image files", () => {
    const rawDocx = new File([new Uint8Array([1, 2, 3])], "2027届13周考.docx", { type: "" });
    const rawJpg = new File([new Uint8Array([4, 5, 6])], "answer.jpg", { type: "application/octet-stream" });

    const normDocx = normalizeClipboardFile(rawDocx);
    const normJpg = normalizeClipboardFile(rawJpg);

    expect(normDocx.type).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(isSupportedDocumentFile(normDocx)).toBe(true);
    expect(isSupportedImageFile(normDocx)).toBe(false);

    expect(normJpg.type).toBe("image/jpeg");
    expect(isSupportedImageFile(normJpg)).toBe(true);
    expect(isSupportedDocumentFile(normJpg)).toBe(false);
  });

  it("filters accepted files and reports rejected filenames", () => {
    const docx = new File([new Uint8Array([1])], "exam.docx", { type: "" });
    const png = new File([new Uint8Array([2])], "shot.png", { type: "image/png" });
    const exe = new File([new Uint8Array([3])], "tool.exe", { type: "application/x-msdownload" });

    const docResult = filterFilesByAccept([docx, png, exe], "document", false);
    expect(docResult.files.map((f) => f.name)).toEqual(["exam.docx"]);
    expect(docResult.rejectedNames).toEqual([]);

    const imgResult = filterFilesByAccept([docx, png, exe], "image", true);
    expect(imgResult.files.map((f) => f.name)).toEqual(["shot.png"]);
    expect(imgResult.rejectedNames).toEqual(["exam.docx", "tool.exe"]);
    expect(formatRejectedClipboardHint(imgResult.rejectedNames, "image")).toContain("exam.docx");
  });

  it("falls back to native Electron clipboard reader when DOM clipboardData has no files and no text", async () => {
    const nativeReader = vi.fn(async () => ({
      files: [{
        name: "2027届13周考.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04])
      }],
      rejectedNames: []
    }));

    const result = await resolvePastedFiles(makeClipboardData({ files: [], text: "" }), {
      accept: "document",
      allowMultiple: false,
      readNativeClipboardFiles: nativeReader
    });

    expect(nativeReader).toHaveBeenCalledTimes(1);
    expect(result.fromNativeClipboard).toBe(true);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]!.name).toBe("2027届13周考.docx");
    expect(result.files[0]!.size).toBe(4);
  });

  it("does not invoke native clipboard reader when user pastes plain text", async () => {
    const nativeReader = vi.fn(async () => ({ files: [], rejectedNames: [] }));

    const result = await resolvePastedFiles(makeClipboardData({ files: [], text: "9、10、11、16" }), {
      accept: "document",
      allowMultiple: false,
      readNativeClipboardFiles: nativeReader
    });

    expect(nativeReader).not.toHaveBeenCalled();
    expect(result.files).toEqual([]);
  });
});
