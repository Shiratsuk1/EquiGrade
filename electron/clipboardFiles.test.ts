import { describe, expect, it, vi } from "vitest";

const clipboardMock = vi.hoisted(() => ({
  readBuffer: vi.fn(() => Buffer.alloc(0)),
  read: vi.fn(() => ""),
  readImage: vi.fn((): { isEmpty: () => boolean; toPNG: () => Buffer } => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }))
}));

vi.mock("electron", () => ({
  clipboard: clipboardMock
}));

import {
  decodeWindowsFileNameW,
  parseFileUriList,
  readClipboardFilesFromSystem,
  resolveAllowedClipboardMimeType
} from "./clipboardFiles.js";
import { MAX_IMAGE_BYTES } from "../shared/uiConstants.js";

describe("electron clipboardFiles helpers", () => {
  it("decodes Windows UTF-16LE FileNameW buffers including Chinese paths", () => {
    const sample = "C:\\Users\\Teacher\\Desktop\\2027届13周考.docx\0\0trailing";
    const buf = Buffer.from(sample, "utf16le");
    expect(decodeWindowsFileNameW(buf)).toBe("C:\\Users\\Teacher\\Desktop\\2027届13周考.docx");
    expect(decodeWindowsFileNameW(Buffer.alloc(0))).toBeNull();
  });

  it("parses file:// URI lists and ignores comment lines", () => {
    const list = "# comment\nfile:///C:/Users/Test/a.png\ninvalid\n";
    const parsed = parseFileUriList(list);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatch(/a\.png$/);
  });

  it("validates allowed extensions per accept mode", () => {
    expect(resolveAllowedClipboardMimeType("paper.docx", "document")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    expect(resolveAllowedClipboardMimeType("paper.docx", "image")).toBeNull();
    expect(resolveAllowedClipboardMimeType("sheet.JPG", "image")).toBe("image/jpeg");
    expect(resolveAllowedClipboardMimeType("sheet.webp", "all")).toBe("image/webp");
    expect(resolveAllowedClipboardMimeType("payload.exe", "all")).toBeNull();
  });

  it("reports oversized clipboard bitmap PNGs in rejectedNames instead of dropping silently", async () => {
    clipboardMock.readBuffer.mockReturnValueOnce(Buffer.alloc(0));
    clipboardMock.read.mockReturnValueOnce("");
    clipboardMock.readImage.mockReturnValueOnce({
      isEmpty: () => false,
      toPNG: () => ({ length: MAX_IMAGE_BYTES + 1 } as unknown as Buffer)
    });

    const result = await readClipboardFilesFromSystem({ accept: "image", allowMultiple: false });
    expect(result.files).toEqual([]);
    expect(result.rejectedNames).toEqual(["剪贴板图片.png"]);
  });
});
