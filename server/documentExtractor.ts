import { inflateRawSync } from "node:zlib";
import mammoth from "mammoth";
import pdf from "pdf-parse";

export interface ExtractedDocumentResult {
  text: string;
  warnings: string[];
}

const ZIP_LOCAL_FILE_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const MAX_XML_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const OLE2_COMPOUND_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

interface ZipEntrySummary {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
  isEncrypted: boolean;
}

function readZipEntriesFromCentralDirectory(buffer: Buffer): ZipEntrySummary[] | null {
  const minEocdOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let pos = buffer.length - 22; pos >= minEocdOffset; pos -= 1) {
    if (buffer.readUInt32LE(pos) === ZIP_EOCD_SIG) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (centralDirOffset + centralDirSize > buffer.length) return null;

  const entries: ZipEntrySummary[] = [];
  let offset = centralDirOffset;
  const end = centralDirOffset + centralDirSize;
  while (offset + 46 <= end) {
    if (buffer.readUInt32LE(offset) !== ZIP_CENTRAL_DIR_HEADER_SIG) break;
    const flags = buffer.readUInt16LE(offset + 8);
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > end) break;
    const fileName = buffer.subarray(nameStart, nameEnd).toString("utf8");
    entries.push({
      fileName,
      compressionMethod,
      compressedSize,
      localHeaderOffset,
      isEncrypted: (flags & 0x01) !== 0
    });
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function readZipEntriesFromLocalHeaders(buffer: Buffer): ZipEntrySummary[] {
  const entries: ZipEntrySummary[] = [];
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== ZIP_LOCAL_FILE_HEADER_SIG) break;
    const flags = buffer.readUInt16LE(offset + 6);
    const compressionMethod = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    if (dataStart > buffer.length) break;
    const fileName = buffer.subarray(nameStart, nameStart + fileNameLen).toString("utf8");
    entries.push({
      fileName,
      compressionMethod,
      compressedSize,
      localHeaderOffset: offset,
      isEncrypted: (flags & 0x01) !== 0
    });
    if ((flags & 0x08) !== 0 || compressedSize === 0 && compressionMethod === 8) {
      break;
    }
    offset = dataStart + compressedSize;
  }
  return entries;
}

function extractZipEntryText(buffer: Buffer, entry: ZipEntrySummary): string | null {
  const headerOffset = entry.localHeaderOffset;
  if (headerOffset + 30 > buffer.length) return null;
  if (buffer.readUInt32LE(headerOffset) !== ZIP_LOCAL_FILE_HEADER_SIG) return null;
  const fileNameLen = buffer.readUInt16LE(headerOffset + 26);
  const extraLen = buffer.readUInt16LE(headerOffset + 28);
  const dataStart = headerOffset + 30 + fileNameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart > buffer.length || dataEnd > buffer.length || dataEnd < dataStart) return null;

  const slice = buffer.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) {
    if (slice.length > MAX_XML_UNCOMPRESSED_BYTES) return null;
    return slice.toString("utf8");
  }
  if (entry.compressionMethod === 8) {
    const inflated = inflateRawSync(slice, { maxOutputLength: MAX_XML_UNCOMPRESSED_BYTES });
    return inflated.toString("utf8");
  }
  return null;
}

function inspectDocxRichObjects(buffer: Buffer): { warnings: string[]; isEncrypted: boolean } {
  const warnings: string[] = [];
  if (buffer.length >= OLE2_COMPOUND_HEADER.length && buffer.subarray(0, 8).equals(OLE2_COMPOUND_HEADER)) {
    return { warnings, isEncrypted: true };
  }

  let hasOmmlMath = false;
  let hasEmbeddedMedia = false;
  let isEncrypted = false;

  const entries = readZipEntriesFromCentralDirectory(buffer) ?? readZipEntriesFromLocalHeaders(buffer);
  for (const entry of entries) {
    if (entry.isEncrypted) {
      isEncrypted = true;
    }
    const lowerName = entry.fileName.toLowerCase();
    if (lowerName.startsWith("word/media/")) {
      hasEmbeddedMedia = true;
    }
    if (
      !hasOmmlMath
      && !entry.isEncrypted
      && (lowerName === "word/document.xml"
        || /^word\/(?:header|footer|footnotes|endnotes)\d*\.xml$/.test(lowerName))
    ) {
      try {
        const xmlText = extractZipEntryText(buffer, entry);
        if (xmlText && (xmlText.includes("m:oMath") || xmlText.includes("oMathPara"))) {
          hasOmmlMath = true;
        }
      } catch {
        // Ignore single entry inflate failure; mammoth will perform authoritative DOCX parsing.
      }
    }
  }

  // Fallback raw ASCII scan for non-compressed segments if ZIP index was incomplete
  if (!hasOmmlMath || !hasEmbeddedMedia) {
    const asciiView = buffer.toString("latin1");
    if (!hasOmmlMath && (asciiView.includes("m:oMath") || asciiView.includes("oMathPara"))) {
      hasOmmlMath = true;
    }
    if (!hasEmbeddedMedia && asciiView.includes("word/media/")) {
      hasEmbeddedMedia = true;
    }
  }

  if (hasOmmlMath) {
    warnings.push("检测到 Word 文档包含原生公式对象（OMML），纯文本导入可能丢失部分上下标或分式结构，建议直接截图粘贴题目与参考答案以完整保留公式。");
  }
  if (hasEmbeddedMedia) {
    warnings.push("检测到 Word 文档包含内嵌配图，请将关键物理装置图或坐标图像截图粘贴至下方图片区。");
  }
  return { warnings, isEncrypted };
}

function isEncryptedError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return /password|encrypt|protected|cipher/.test(message);
}

export async function extractDocumentContent(file: Express.Multer.File): Promise<ExtractedDocumentResult> {
  const extension = file.originalname.split(".").pop()?.toLowerCase();
  if (extension === "txt" || extension === "md" || file.mimetype.startsWith("text/")) {
    return { text: file.buffer.toString("utf8").trim(), warnings: [] };
  }
  if (extension === "docx") {
    const { warnings, isEncrypted } = inspectDocxRichObjects(file.buffer);
    if (isEncrypted) {
      throw new Error("该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区");
    }
    let text: string;
    try {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      text = result.value.trim();
    } catch (error) {
      if (isEncryptedError(error)) {
        throw new Error("该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区");
      }
      throw new Error("Word 文档（DOCX）解析失败，文件可能已损坏或不是有效的 DOCX 压缩包，请确认文件完整后重试或直接截图粘贴至图片区");
    }
    if (!text && warnings.length > 0) {
      throw new Error("该 Word 文档主要由公式对象或图片组成，未提取到普通文字，请直接截图粘贴至图片区");
    }
    return { text, warnings };
  }
  if (extension === "pdf") {
    let text: string;
    try {
      const result = await pdf(file.buffer);
      text = result.text.trim();
    } catch (error) {
      if (isEncryptedError(error)) {
        throw new Error("该 PDF 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图按 Ctrl+V 粘贴至图片区");
      }
      throw new Error("PDF 文档解析失败，文件可能已损坏或格式不受支持，请确认文件完整后重试或直接截图按 Ctrl+V 粘贴至图片区");
    }
    if (!text) {
      throw new Error("PDF 中未提取到文字（可能是扫描件或纯图片卷），请直接截图按 Ctrl+V 粘贴至图片区");
    }
    return { text, warnings: [] };
  }
  throw new Error("暂不支持该文档格式，请上传 TXT、MD、DOCX、文本型 PDF 或直接粘贴截图");
}

export async function extractDocumentText(file: Express.Multer.File): Promise<string> {
  const extracted = await extractDocumentContent(file);
  return extracted.text;
}
