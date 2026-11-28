import { inflateRawSync } from "node:zlib";
import path, { posix } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";
import mammoth from "mammoth";
import pdf from "pdf-parse";
import sharp from "sharp";
import type { ExtractedDocumentImage, ExtractedDocumentResult } from "../shared/types.js";
import { MAX_IMAGE_BYTES, MAX_RUBRIC_MATERIAL_IMAGES } from "../shared/uiConstants.js";
import { mathTypeOleToLatex } from "./mathtypeMtef.js";
import { childElements, isWordMath, namespacedAttribute, wordMathToLatex } from "./wordMath.js";

export type DocumentExtractErrorCode =
  | "DOCUMENT_MISSING_FILE"
  | "DOCUMENT_ENCRYPTED"
  | "DOCUMENT_CORRUPT"
  | "DOCUMENT_UNSUPPORTED_FORMAT"
  | "DOCUMENT_EMPTY_TEXT";

export class DocumentExtractError extends Error {
  readonly code: DocumentExtractErrorCode;
  readonly statusCode: number;

  constructor(code: DocumentExtractErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = "DocumentExtractError";
    this.code = code;
    this.statusCode = statusCode;
  }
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
const WORDPROCESSING_DRAWING_NAMESPACE = /^https?:\/\/(?:schemas\.openxmlformats\.org\/drawingml\/2006|purl\.oclc\.org\/ooxml\/drawingml)\/wordprocessingDrawing$/;
const PACKAGE_REL_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/relationships";
const COMPATIBILITY_NAMESPACE = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const OFFICE_NAMESPACE = "urn:schemas-microsoft-com:office:office";
const VML_NAMESPACE = "urn:schemas-microsoft-com:vml";
const MAX_STRUCTURED_WORD_TOTAL_IMAGE_BYTES = 100 * 1024 * 1024;

export interface StructuredWordFigure {
  id: string;
  fileName: string;
  mimeType: string;
  base64: string;
  paragraphIndex: number;
  isFloating: boolean;
  posOffsetY?: number;
  width?: number;
  height?: number;
}

export interface StructuredWordBlock {
  index: number;
  kind: "paragraph" | "table";
  text: string;
  figureIds: string[];
}

export interface StructuredWordDocument {
  blocks: StructuredWordBlock[];
  figures: StructuredWordFigure[];
  warnings: string[];
}

function relationshipTarget(part: string, target: string): string {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    decoded = target;
  }
  return decoded.startsWith("/") ? posix.normalize(decoded).slice(1) : posix.join(posix.dirname(part), decoded);
}

interface LoadedWordImage {
  mimeType: string;
  data: Buffer;
  width?: number;
  height?: number;
}

interface OpenedWordPackage {
  doc: Document;
  part: string;
  read: (name: string, maxBytes: number) => Buffer | null;
  pictureTargets: Map<string, string>;
  oleTargets: Map<string, string>;
}

function openWordDocumentPackage(buffer: Buffer, entries: ZipEntrySummary[]): OpenedWordPackage {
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
  const relEntries = relationships(relPart);
  const pictureTargets = new Map<string, string>();
  const oleTargets = new Map<string, string>();
  for (const entry of relEntries) {
    const id = entry.getAttribute("Id");
    const target = entry.getAttribute("Target");
    const type = entry.getAttribute("Type") ?? "";
    if (!id || !target) continue;
    if (type.endsWith("/image")) pictureTargets.set(id, target);
    else if (type.endsWith("/oleObject")) oleTargets.set(id, target);
  }
  return { doc, part, read, pictureTargets, oleTargets };
}

async function loadWordImage(
  id: string | undefined,
  part: string,
  pictureTargets: Map<string, string>,
  read: (name: string, maxBytes: number) => Buffer | null
): Promise<LoadedWordImage> {
  const target = id ? pictureTargets.get(id) : undefined;
  if (!target) throw new Error("Missing embedded image");
  const name = relationshipTarget(part, target);
  if (!/\.(png|jpe?g|webp|gif|tiff?|avif|heic)$/i.test(name)) throw new Error("Unsupported image format");
  const input = read(name, MAX_IMAGE_BYTES);
  if (!input) throw new Error("Missing image data");
  const image = sharp(input, { limitInputPixels: 40_000_000, failOn: "error" });
  const meta = await image.metadata();
  const { format } = meta;
  if (!format || !["png", "jpeg", "webp", "gif", "tiff", "heif"].includes(format)) throw new Error("Unsupported image data");
  const isOriginal = format === "png" || format === "jpeg" || format === "webp";
  const mimeType = isOriginal ? `image/${format}` : "image/png";
  const data = isOriginal ? input : await image.autoOrient().png().toBuffer();
  if (data.length > MAX_IMAGE_BYTES) throw new Error("Converted image exceeds byte limit");
  let width = meta.width;
  let height = meta.height;
  if (!isOriginal) {
    const outMeta = await sharp(data).metadata();
    width = outMeta.width;
    height = outMeta.height;
  }
  return { mimeType, data, width, height };
}

function tryConvertObjectElementToLatex(
  element: Element,
  part: string,
  oleTargets: Map<string, string>,
  read: (name: string, maxBytes: number) => Buffer | null
): string | null {
  const oleObjects = Array.from(element.getElementsByTagNameNS(OFFICE_NAMESPACE, "OLEObject"));
  if (oleObjects.length === 0) return null;
  const converted: string[] = [];
  for (const oleNode of oleObjects) {
    const id = namespacedAttribute(oleNode, REL_NAMESPACE, "id");
    const target = id ? oleTargets.get(id) : undefined;
    if (!target) return null;
    try {
      const oleBuffer = read(relationshipTarget(part, target), MAX_IMAGE_BYTES);
      if (!oleBuffer) return null;
      const latex = mathTypeOleToLatex(oleBuffer);
      if (!latex) return null;
      converted.push(`$${latex}$`);
    } catch {
      return null;
    }
  }
  return converted.length > 0 ? converted.join(" ") : null;
}

function selectAlternateContentBranch(element: Element): Element | undefined {
  const alternatives = childElements(element);
  const choice = alternatives.find((child) => child.localName === "Choice" &&
    Array.from(child.getElementsByTagNameNS("*", "blip")).some((node) => DRAWING_NAMESPACE.test(node.namespaceURI ?? "") && namespacedAttribute(node, REL_NAMESPACE, "embed")));
  return choice ?? alternatives.find((child) => child.localName === "Fallback") ?? alternatives[0];
}

function readDrawingLayout(element: Element): { isFloating: boolean; posOffsetY?: number } {
  const anchors = Array.from(element.getElementsByTagNameNS("*", "anchor"))
    .filter((node) => WORDPROCESSING_DRAWING_NAMESPACE.test(node.namespaceURI ?? ""));
  const anchor = anchors[0];
  if (!anchor) return { isFloating: false };
  const posVs = Array.from(anchor.getElementsByTagNameNS("*", "positionV"))
    .filter((node) => WORDPROCESSING_DRAWING_NAMESPACE.test(node.namespaceURI ?? ""));
  const posV = posVs[0];
  if (posV) {
    const posOffset = Array.from(posV.getElementsByTagNameNS("*", "posOffset"))
      .find((node) => WORDPROCESSING_DRAWING_NAMESPACE.test(node.namespaceURI ?? ""));
    if (posOffset) {
      const parsed = Number.parseInt((posOffset.textContent ?? "").trim(), 10);
      if (Number.isFinite(parsed)) {
        return { isFloating: true, posOffsetY: parsed };
      }
    }
  }
  return { isFloating: true };
}

function collectPictureRelationshipIds(element: Element): { ids: Array<string | undefined>; hasAnyPictureNode: boolean } {
  const ids: Array<string | undefined> = [];
  let hasAnyPictureNode = false;

  function walk(node: Element): void {
    const { localName, namespaceURI } = node;
    if (namespaceURI === COMPATIBILITY_NAMESPACE && localName === "AlternateContent") {
      const selected = selectAlternateContentBranch(node);
      if (selected) {
        for (const child of childElements(selected)) walk(child);
      }
      return;
    }
    if (localName === "blip" && DRAWING_NAMESPACE.test(namespaceURI ?? "")) {
      hasAnyPictureNode = true;
      ids.push(namespacedAttribute(node, REL_NAMESPACE, "embed"));
      return;
    }
    if (localName === "imagedata" && namespaceURI === VML_NAMESPACE) {
      hasAnyPictureNode = true;
      ids.push(namespacedAttribute(node, REL_NAMESPACE, "id"));
      return;
    }
    for (const child of childElements(node)) walk(child);
  }

  walk(element);
  return { ids, hasAnyPictureNode };
}

async function extractWordContent(buffer: Buffer, entries: ZipEntrySummary[]): Promise<ExtractedDocumentResult> {
  const { doc, part, read, pictureTargets, oleTargets } = openWordDocumentPackage(buffer, entries);
  const warnings: string[] = [];
  const images: ExtractedDocumentImage[] = [];
  let imageBytes = 0;
  let pictureNumber = 0;
  let formulaNumber = 0;
  let modified = false;
  const wordNs = doc.documentElement.namespaceURI!;
  const replace = (element: Element, value: string) => {
    const parent = element.parentNode as Element | null;
    if (!parent) return;
    const text = doc.createElementNS(wordNs, "w:t");
    text.setAttribute("xml:space", "preserve");
    text.appendChild(doc.createTextNode(value));
    let replacement: Element = text;
    if (parent.localName !== "r" || !WORD_NAMESPACE.test(parent.namespaceURI ?? "")) {
      replacement = doc.createElementNS(wordNs, "w:r");
      replacement.appendChild(text);
    }
    parent.replaceChild(replacement, element);
    modified = true;
  };

  async function importPicture(id: string | undefined, number: number): Promise<string> {
    try {
      const target = id ? pictureTargets.get(id) : undefined;
      if (!target) throw new Error("Missing embedded image");
      if (images.length >= MAX_RUBRIC_MATERIAL_IMAGES) {
        warnings.push(`第 ${number} 张图超出单栏 ${MAX_RUBRIC_MATERIAL_IMAGES} 张的上限。可将文档按题拆分后重新导入。`);
        return `〔第 ${number} 张图未导入〕`;
      }
      const { mimeType, data } = await loadWordImage(id, part, pictureTargets, read);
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
          const latex = wordMathToLatex(formula);
          const needsDisplay = localName !== "oMath" || /[\r\n]|\\begin\{(?:gathered|aligned|matrix|cases|array)\}/.test(latex);
          return needsDisplay ? `\n$$${latex}$$\n` : `$${latex}$`;
        } catch {
          warnings.push(`第 ${formulaNumber} 处公式无法读取，请在标记处补充公式或粘贴截图。`);
          return `〔第 ${formulaNumber} 处公式未导入〕`;
        }
      });
      replace(element, content.join(" "));
      return;
    }
    if (namespaceURI === COMPATIBILITY_NAMESPACE && localName === "AlternateContent") {
      const selected = selectAlternateContentBranch(element);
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
      if (localName === "object") {
        const latex = tryConvertObjectElementToLatex(element, part, oleTargets, read);
        if (latex !== null) {
          replace(element, latex);
          return;
        }
      }
      const { ids } = collectPictureRelationshipIds(element);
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

const IGNORED_WORD_TEXT_ELEMENTS = new Set([
  "del",
  "moveFrom",
  "pPr",
  "rPr",
  "tblPr",
  "tblGrid",
  "trPr",
  "tcPr",
  "sectPr",
  "bookmarkStart",
  "bookmarkEnd",
  "proofErr",
  "commentRangeStart",
  "commentRangeEnd",
  "commentReference",
  "footnoteReference",
  "endnoteReference",
  "instrText",
  "fldChar"
]);

async function parseStructuredWordDocument(buffer: Buffer, entries: ZipEntrySummary[]): Promise<StructuredWordDocument> {
  const { doc, part, read, pictureTargets, oleTargets } = openWordDocumentPackage(buffer, entries);
  const body = childElements(doc.documentElement).find(
    (child) => WORD_NAMESPACE.test(child.namespaceURI ?? "") && child.localName === "body"
  );
  if (!body) throw new Error("Invalid Word document: missing body");

  const blocks: StructuredWordBlock[] = [];
  const figures: StructuredWordFigure[] = [];
  const warnings: string[] = [];
  let totalImageBytes = 0;
  let figureNumber = 0;
  let formulaNumber = 0;

  async function importStructuredFigure(
    id: string | undefined,
    paragraphIndex: number,
    layout: { isFloating: boolean; posOffsetY?: number },
    blockFigureIds: string[]
  ): Promise<void> {
    const number = ++figureNumber;
    try {
      const { mimeType, data, width, height } = await loadWordImage(id, part, pictureTargets, read);
      if (totalImageBytes + data.length > MAX_STRUCTURED_WORD_TOTAL_IMAGE_BYTES) {
        throw new Error("Total structured image budget exceeded");
      }
      totalImageBytes += data.length;
      const ext = mimeType === "image/jpeg" ? "jpg" : mimeType.slice(6);
      const figureId = `fig-${number}`;
      const figure: StructuredWordFigure = {
        id: figureId,
        fileName: `文档图 ${number}.${ext}`,
        mimeType,
        base64: data.toString("base64"),
        paragraphIndex,
        isFloating: layout.isFloating,
        ...(layout.posOffsetY !== undefined ? { posOffsetY: layout.posOffsetY } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {})
      };
      figures.push(figure);
      blockFigureIds.push(figureId);
    } catch {
      warnings.push(`第 ${number} 张图或对象无法读取，请从 Word 截图粘贴到对应图片区。`);
    }
  }

  async function collectInlineNode(
    element: Element,
    paragraphIndex: number,
    textParts: string[],
    blockFigureIds: string[]
  ): Promise<void> {
    const { localName, namespaceURI } = element;

    if (isWordMath(element) && (localName === "oMath" || localName === "oMathPara")) {
      const formulas = localName === "oMath"
        ? [element]
        : childElements(element).filter((child) => isWordMath(child) && child.localName === "oMath");
      const content = formulas.map((formula) => {
        formulaNumber += 1;
        try {
          const latex = wordMathToLatex(formula);
          const needsDisplay = localName !== "oMath" || /[\r\n]|\\begin\{(?:gathered|aligned|matrix|cases|array)\}/.test(latex);
          return needsDisplay ? `\n$$${latex}$$\n` : `$${latex}$`;
        } catch {
          warnings.push(`第 ${formulaNumber} 处公式无法读取，请在标记处补充公式或粘贴截图。`);
          return `〔第 ${formulaNumber} 处公式未导入〕`;
        }
      });
      textParts.push(content.join(" "));
      return;
    }

    if (namespaceURI === COMPATIBILITY_NAMESPACE && localName === "AlternateContent") {
      const selected = selectAlternateContentBranch(element);
      if (selected) {
        for (const child of childElements(selected)) {
          await collectInlineNode(child, paragraphIndex, textParts, blockFigureIds);
        }
      }
      return;
    }

    if (!WORD_NAMESPACE.test(namespaceURI ?? "")) {
      return;
    }

    if (IGNORED_WORD_TEXT_ELEMENTS.has(localName ?? "")) {
      return;
    }

    switch (localName) {
      case "t":
        textParts.push(element.textContent ?? "");
        return;
      case "tab":
        textParts.push("\t");
        return;
      case "br":
      case "cr":
        textParts.push("\n");
        return;
      case "noBreakHyphen":
        textParts.push("-");
        return;
      case "softHyphen":
        return;
      case "object": {
        const latex = tryConvertObjectElementToLatex(element, part, oleTargets, read);
        if (latex !== null) {
          textParts.push(latex);
          return;
        }
        const { ids, hasAnyPictureNode } = collectPictureRelationshipIds(element);
        if (hasAnyPictureNode || ids.length > 0) {
          for (const id of ids) {
            await importStructuredFigure(id, paragraphIndex, { isFloating: false }, blockFigureIds);
          }
        } else {
          await importStructuredFigure(undefined, paragraphIndex, { isFloating: false }, blockFigureIds);
        }
        return;
      }
      case "drawing": {
        const layout = readDrawingLayout(element);
        const { ids, hasAnyPictureNode } = collectPictureRelationshipIds(element);
        if (hasAnyPictureNode) {
          for (const id of ids) {
            await importStructuredFigure(id, paragraphIndex, layout, blockFigureIds);
          }
        }
        return;
      }
      case "pict": {
        const { ids, hasAnyPictureNode } = collectPictureRelationshipIds(element);
        if (hasAnyPictureNode) {
          for (const id of ids) {
            await importStructuredFigure(id, paragraphIndex, { isFloating: false }, blockFigureIds);
          }
        }
        return;
      }
      default: {
        for (const child of childElements(element)) {
          await collectInlineNode(child, paragraphIndex, textParts, blockFigureIds);
        }
      }
    }
  }

  async function collectTableText(
    tableElement: Element,
    blockIndex: number,
    blockFigureIds: string[]
  ): Promise<string> {
    const rowStrings: string[] = [];
    const rows = childElements(tableElement).filter(
      (child) => WORD_NAMESPACE.test(child.namespaceURI ?? "") && child.localName === "tr"
    );
    for (const row of rows) {
      const cellStrings: string[] = [];
      const cells = childElements(row).filter(
        (child) => WORD_NAMESPACE.test(child.namespaceURI ?? "") && child.localName === "tc"
      );
      for (const cell of cells) {
        const cellParagraphs: string[] = [];
        for (const cellChild of childElements(cell)) {
          if (!WORD_NAMESPACE.test(cellChild.namespaceURI ?? "")) continue;
          if (cellChild.localName === "p") {
            const parts: string[] = [];
            await collectInlineNode(cellChild, blockIndex, parts, blockFigureIds);
            const pText = parts.join("").trim();
            if (pText) cellParagraphs.push(pText);
          } else if (cellChild.localName === "tbl") {
            const nestedText = await collectTableText(cellChild, blockIndex, blockFigureIds);
            if (nestedText) cellParagraphs.push(nestedText);
          }
        }
        cellStrings.push(cellParagraphs.join(" "));
      }
      rowStrings.push(cellStrings.join("\t"));
    }
    return rowStrings.join("\n").trim();
  }

  async function processBodyChildren(container: Element): Promise<void> {
    for (const child of childElements(container)) {
      if (!WORD_NAMESPACE.test(child.namespaceURI ?? "")) continue;
      if (child.localName === "p") {
        const blockIndex = blocks.length;
        const textParts: string[] = [];
        const figureIds: string[] = [];
        await collectInlineNode(child, blockIndex, textParts, figureIds);
        blocks.push({
          index: blockIndex,
          kind: "paragraph",
          text: textParts.join("").trim(),
          figureIds
        });
      } else if (child.localName === "tbl") {
        const blockIndex = blocks.length;
        const figureIds: string[] = [];
        const text = await collectTableText(child, blockIndex, figureIds);
        blocks.push({
          index: blockIndex,
          kind: "table",
          text,
          figureIds
        });
      } else if (child.localName === "sdt") {
        const sdtContent = childElements(child).find(
          (node) => WORD_NAMESPACE.test(node.namespaceURI ?? "") && node.localName === "sdtContent"
        );
        if (sdtContent) {
          await processBodyChildren(sdtContent);
        }
      }
    }
  }

  await processBodyChildren(body);
  return { blocks, figures, warnings };
}

export async function extractStructuredWordDocument(buffer: Buffer): Promise<StructuredWordDocument> {
  const entries = readZipEntriesFromCentralDirectory(buffer) ?? readZipEntriesFromLocalHeaders(buffer);
  if (buffer.subarray(0, 8).equals(OLE2_COMPOUND_HEADER) || entries.some((entry) => entry.isEncrypted)) {
    throw new DocumentExtractError(
      "DOCUMENT_ENCRYPTED",
      "该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区"
    );
  }
  try {
    return await parseStructuredWordDocument(buffer, entries);
  } catch (error) {
    if (isEncryptedError(error)) {
      throw new DocumentExtractError(
        "DOCUMENT_ENCRYPTED",
        "该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区"
      );
    }
    throw new DocumentExtractError(
      "DOCUMENT_CORRUPT",
      "Word 文档（DOCX）解析失败，文件可能已损坏或不是有效的 DOCX 压缩包，请确认文件完整后重试或直接截图粘贴至图片区"
    );
  }
}

function isEncryptedError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return /password|encrypt|protected|cipher/.test(message);
}

export async function extractDocumentContent(file: Express.Multer.File): Promise<ExtractedDocumentResult> {
  const extension = path.extname(file.originalname || "").slice(1).toLowerCase();
  if (extension === "txt" || extension === "md" || (!extension && file.mimetype.startsWith("text/"))) {
    return { text: file.buffer.toString("utf8").trim(), warnings: [], images: [] };
  }
  if (extension === "docx") {
    const entries = readZipEntriesFromCentralDirectory(file.buffer) ?? readZipEntriesFromLocalHeaders(file.buffer);
    if (file.buffer.subarray(0, 8).equals(OLE2_COMPOUND_HEADER) || entries.some((entry) => entry.isEncrypted)) {
      throw new DocumentExtractError(
        "DOCUMENT_ENCRYPTED",
        "该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区"
      );
    }
    try {
      return await extractWordContent(file.buffer, entries);
    } catch (error) {
      if (isEncryptedError(error)) {
        throw new DocumentExtractError(
          "DOCUMENT_ENCRYPTED",
          "该 Word 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图粘贴至图片区"
        );
      }
      throw new DocumentExtractError(
        "DOCUMENT_CORRUPT",
        "Word 文档（DOCX）解析失败，文件可能已损坏或不是有效的 DOCX 压缩包，请确认文件完整后重试或直接截图粘贴至图片区"
      );
    }
  }
  if (extension === "pdf") {
    let text: string;
    try {
      const result = await pdf(file.buffer);
      text = result.text.trim();
    } catch (error) {
      if (isEncryptedError(error)) {
        throw new DocumentExtractError(
          "DOCUMENT_ENCRYPTED",
          "该 PDF 文档已加密或受密码保护，无法直接提取文字，请先解除保护后重试或直接截图按 Ctrl+V 粘贴至图片区"
        );
      }
      throw new DocumentExtractError(
        "DOCUMENT_CORRUPT",
        "PDF 文档解析失败，文件可能已损坏或格式不受支持，请确认文件完整后重试或直接截图按 Ctrl+V 粘贴至图片区"
      );
    }
    if (!text) {
      throw new DocumentExtractError(
        "DOCUMENT_EMPTY_TEXT",
        "PDF 中未提取到文字（可能是扫描件或纯图片卷），请直接截图按 Ctrl+V 粘贴至图片区"
      );
    }
    return { text, warnings: [], images: [] };
  }
  throw new DocumentExtractError(
    "DOCUMENT_UNSUPPORTED_FORMAT",
    "暂不支持该文档格式，请上传 TXT、MD、DOCX、文本型 PDF 或直接粘贴截图"
  );
}

export async function extractDocumentText(file: Express.Multer.File): Promise<string> {
  const extracted = await extractDocumentContent(file);
  return extracted.text;
}
