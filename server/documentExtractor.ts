import { inflateRawSync } from "node:zlib";
import { posix } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";
import mammoth from "mammoth";
import pdf from "pdf-parse";
import sharp from "sharp";
import type { ExtractedDocumentImage, ExtractedDocumentResult } from "../shared/types.js";
import { MAX_IMAGE_BYTES, MAX_RUBRIC_MATERIAL_IMAGES } from "../shared/uiConstants.js";
import { childElements, isWordMath, namespacedAttribute, wordMathToLatex } from "./wordMath.js";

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

function extractZipEntry(buffer: Buffer, entry: ZipEntrySummary, maxBytes: number): Buffer | null {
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
    return slice.length <= maxBytes ? slice : null;
  }
  if (entry.compressionMethod === 8) {
    return inflateRawSync(slice, { maxOutputLength: maxBytes });
  }
  return null;
}

const WORD_NAMESPACE = /^https?:\/\/(?:schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main|purl\.oclc\.org\/ooxml\/wordprocessingml\/main)$/;
const REL_NAMESPACE = /^https?:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships$/;
const DRAWING_NAMESPACE = /^https?:\/\/(?:schemas\.openxmlformats\.org\/drawingml\/2006|purl\.oclc\.org\/ooxml\/drawingml)\/main$/;
const PACKAGE_REL_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/relationships";
const COMPATIBILITY_NAMESPACE = "http://schemas.openxmlformats.org/markup-compatibility/2006";

function relationshipTarget(part: string, target: string): string {
  const decoded = decodeURIComponent(target);
  return decoded.startsWith("/") ? posix.normalize(decoded).slice(1) : posix.join(posix.dirname(part), decoded);
}

async function extractWordContent(buffer: Buffer, entries: ZipEntrySummary[]): Promise<ExtractedDocumentResult> {
  const entryMap = new Map(entries.map((entry) => [entry.fileName, entry]));
  const read = (name: string, maxBytes: number) => {
    const entry = entryMap.get(name);
    return entry ? extractZipEntry(buffer, entry, maxBytes) : null;
  };
  const readXml = (name: string) => {
    const xml = read(name, MAX_XML_UNCOMPRESSED_BYTES);
    if (!xml) return undefined;
    const parser = new DOMParser({
      errorHandler: { warning() {}, error(message) { throw new Error(message); }, fatalError(message) { throw new Error(message); } }
    });
    return parser.parseFromString(new TextDecoder().decode(xml), "application/xml");
  };
  const relationships = (name: string) => Array.from(readXml(name)?.getElementsByTagNameNS(PACKAGE_REL_NAMESPACE, "Relationship") ?? [])
    .filter((entry) => entry.getAttribute("TargetMode") !== "External");
  const officeDocument = relationships("_rels/.rels").find((entry) => entry.getAttribute("Type")?.endsWith("/officeDocument"));
  const part = relationshipTarget("", officeDocument?.getAttribute("Target") || "word/document.xml");
  const doc = readXml(part);
  if (!doc?.documentElement || !WORD_NAMESPACE.test(doc.documentElement.namespaceURI ?? "")) throw new Error("Invalid Word document");
  const relPart = posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`);
  const pictureTargets = new Map(relationships(relPart)
    .filter((entry) => entry.getAttribute("Type")?.endsWith("/image"))
    .map((entry) => [entry.getAttribute("Id"), entry.getAttribute("Target")]));
  const warnings: string[] = [];
  const images: ExtractedDocumentImage[] = [];
  let imageBytes = 0;
  let pictureNumber = 0;
  let formulaNumber = 0;
  let modified = false;
  const wordNs = doc.documentElement.namespaceURI!;
  const replace = (element: Element, value: string) => {
    const text = doc.createElementNS(wordNs, "w:t");
    text.setAttribute("xml:space", "preserve");
    text.appendChild(doc.createTextNode(value));
    const parent = element.parentNode as Element;
    let replacement: Element = text;
    if (parent.localName !== "r" || !WORD_NAMESPACE.test(parent.namespaceURI ?? "")) {
      replacement = doc.createElementNS(wordNs, "w:r");
      replacement.appendChild(text);
    }
    parent.replaceChild(replacement, element);
    modified = true;
  };

  async function importPicture(id: string | undefined, number: number): Promise<string> {
    const target = id && pictureTargets.get(id);
    try {
      if (!target) throw new Error("Missing embedded image");
      if (images.length >= MAX_RUBRIC_MATERIAL_IMAGES) {
        warnings.push(`第 ${number} 张图超出单栏 ${MAX_RUBRIC_MATERIAL_IMAGES} 张的上限。可将文档按题拆分后重新导入。`);
        return `〔第 ${number} 张图未导入〕`;
      }
      const name = relationshipTarget(part, target);
      if (!/\.(png|jpe?g|webp|gif|tiff?|avif|heic)$/i.test(name)) throw new Error("Unsupported image format");
      const input = read(name, MAX_IMAGE_BYTES);
      if (!input) throw new Error("Missing image data");
      const image = sharp(input, { limitInputPixels: 40_000_000, failOn: "error" });
      const { format } = await image.metadata();
      if (!format || !["png", "jpeg", "webp", "gif", "tiff", "heif"].includes(format)) throw new Error("Unsupported image data");
      const isOriginal = format === "png" || format === "jpeg" || format === "webp";
      const mimeType = isOriginal ? `image/${format}` : "image/png";
      const data = isOriginal ? input : await image.autoOrient().png().toBuffer();
      if (imageBytes + data.length > MAX_IMAGE_BYTES) throw new Error("Image budget exceeded");
      imageBytes += data.length;
      const fileName = `文档图 ${number}.${mimeType === "image/jpeg" ? "jpg" : mimeType.slice(6)}`;
      images.push({ fileName, mimeType, base64: data.toString("base64") });
      return `〔图见附件 ${fileName}〕`;
    } catch {
      warnings.push(`第 ${number} 张图或对象无法读取，请从 Word 截图粘贴到对应图片区。`);
      return `〔第 ${number} 张图未导入〕`;
    }
  }

  async function visit(element: Element): Promise<void> {
    const { localName, namespaceURI } = element;
    if (isWordMath(element) && (localName === "oMath" || localName === "oMathPara")) {
      const formulas = localName === "oMath" ? [element] : childElements(element).filter((child) => isWordMath(child) && child.localName === "oMath");
      const content = formulas.map((formula) => {
        formulaNumber += 1;
        try {
          return localName === "oMath" ? `$${wordMathToLatex(formula)}$` : `\n$$${wordMathToLatex(formula)}$$\n`;
        } catch {
          warnings.push(`第 ${formulaNumber} 处公式无法读取，请在标记处补充公式或粘贴截图。`);
          return `〔第 ${formulaNumber} 处公式未导入〕`;
        }
      });
      replace(element, content.join(" "));
      return;
    }
    if (namespaceURI === COMPATIBILITY_NAMESPACE && localName === "AlternateContent") {
      const alternatives = childElements(element);
      const choice = alternatives.find((child) => child.localName === "Choice" &&
        Array.from(child.getElementsByTagNameNS("*", "blip")).some((node) => DRAWING_NAMESPACE.test(node.namespaceURI ?? "") && namespacedAttribute(node, REL_NAMESPACE, "embed")));
      const selected = choice ?? alternatives.find((child) => child.localName === "Fallback") ?? alternatives[0];
      if (selected && element.parentNode) {
        for (const child of childElements(selected)) {
          element.parentNode.insertBefore(child, element);
          await visit(child);
        }
        element.parentNode.removeChild(element);
        modified = true;
      }
      return;
    }
    if (WORD_NAMESPACE.test(namespaceURI ?? "") && ["drawing", "pict", "object"].includes(localName ?? "")) {
      const blips = Array.from(element.getElementsByTagNameNS("*", "blip")).filter((node) => DRAWING_NAMESPACE.test(node.namespaceURI ?? ""));
      const legacyPictures = Array.from(element.getElementsByTagNameNS("urn:schemas-microsoft-com:vml", "imagedata"));
      const ids = [
        ...blips.map((node) => namespacedAttribute(node, REL_NAMESPACE, "embed")),
        ...legacyPictures.map((node) => namespacedAttribute(node, REL_NAMESPACE, "id"))
      ];
      const markers = [];
      for (const id of ids.length ? ids : [undefined]) {
        markers.push(await importPicture(id, ++pictureNumber));
      }
      replace(element, markers.join(" "));
      return;
    }
    if (WORD_NAMESPACE.test(namespaceURI ?? "") && (localName === "del" || localName === "moveFrom")) return;
    for (const child of childElements(element)) await visit(child);
  }

  await visit(doc.documentElement);
  if (modified) {
    const archive = await JSZip.loadAsync(buffer);
    archive.file(part, new XMLSerializer().serializeToString(doc));
    buffer = await archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  }
  const result = await mammoth.extractRawText({ buffer });
  return { text: result.value.trim(), warnings, images };
}

function isEncryptedError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return /password|encrypt|protected|cipher/.test(message);
}

export async function extractDocumentContent(file: Express.Multer.File): Promise<ExtractedDocumentResult> {
  const extension = file.originalname.split(".").pop()?.toLowerCase();
  if (extension === "txt" || extension === "md" || (extension !== "docx" && file.mimetype.startsWith("text/"))) {
    return { text: file.buffer.toString("utf8").trim(), warnings: [], images: [] };
  }
  if (extension === "docx") {
    const entries = readZipEntriesFromCentralDirectory(file.buffer) ?? readZipEntriesFromLocalHeaders(file.buffer);
    if (file.buffer.subarray(0, 8).equals(OLE2_COMPOUND_HEADER) || entries.some((entry) => entry.isEncrypted)) {
      throw new Error("该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区");
    }
    try {
      return await extractWordContent(file.buffer, entries);
    } catch (error) {
      if (isEncryptedError(error)) {
        throw new Error("该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区");
      }
      throw new Error("Word 文档（DOCX）解析失败，文件可能已损坏或不是有效的 DOCX 压缩包，请确认文件完整后重试或直接截图粘贴至图片区");
    }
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
    return { text, warnings: [], images: [] };
  }
  throw new Error("暂不支持该文档格式，请上传 TXT、MD、DOCX、文本型 PDF 或直接粘贴截图");
}

export async function extractDocumentText(file: Express.Multer.File): Promise<string> {
  const extracted = await extractDocumentContent(file);
  return extracted.text;
}
