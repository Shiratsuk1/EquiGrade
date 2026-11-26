import { inflateSync } from "node:zlib";
import sharp from "sharp";
import { BatchSlicingValidationError } from "./coordinateValidator.js";

const DEFAULT_MAX_DECOMPRESSED_IMAGE_BYTES = 64 * 1024 * 1024;
const PDF_HEADER_MAGIC = "%PDF-";

export type PdfPageRasterizer = (pdfBuffer: Buffer, pageIndex: number) => Promise<Buffer>;

interface PdfIndirectObject {
  objNum: number;
  genNum: number;
  dictText: string;
  streamStart: number | null;
  streamEnd: number | null;
}

export interface PdfPageDescriptor {
  pageIndex: number;
  pageObjectKey: string;
  imageObjectKey: string | null;
}

export interface InspectedPdfDocument {
  pageCount: number;
  pages: PdfPageDescriptor[];
  objects: Map<string, PdfIndirectObject>;
}

function objectKey(objNum: number, genNum = 0): string {
  return `${objNum} ${genNum}`;
}

function parseRef(text: string): string | null {
  const match = text.trim().match(/^(\d+)\s+(\d+)\s+R$/);
  return match ? objectKey(Number(match[1]), Number(match[2])) : null;
}

function extractBalancedDict(source: string, startIndex: number): string | null {
  const open = source.indexOf("<<", startIndex);
  if (open < 0) return null;
  let depth = 0;
  let i = open;
  while (i < source.length - 1) {
    const pair = source.slice(i, i + 2);
    if (pair === "<<") {
      depth += 1;
      i += 2;
      continue;
    }
    if (pair === ">>") {
      depth -= 1;
      i += 2;
      if (depth === 0) {
        return source.slice(open, i);
      }
      continue;
    }
    i += 1;
  }
  return null;
}

function readNamedValue(dictText: string, keyName: string): string | null {
  const pattern = new RegExp(`/${keyName}(?=[\\s/<\\[\\(])\\s*`);
  const match = pattern.exec(dictText);
  if (!match) return null;
  const pos = match.index + match[0].length;
  const tail = dictText.slice(pos);
  if (tail.startsWith("<<")) {
    return extractBalancedDict(dictText, pos);
  }
  if (tail.startsWith("[")) {
    let depth = 0;
    for (let i = pos; i < dictText.length; i += 1) {
      const ch = dictText[i];
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) return dictText.slice(pos, i + 1);
      }
    }
    return null;
  }
  const refMatch = tail.match(/^(\d+\s+\d+\s+R)\b/);
  if (refMatch) return refMatch[1]!;
  const tokenMatch = tail.match(/^(\/[^\s/<>\[\]()]+|[-+]?\d+(?:\.\d+)?|true|false|null)/);
  return tokenMatch ? tokenMatch[1]! : null;
}

function parseIntValue(dictText: string, keyName: string, objects: Map<string, PdfIndirectObject>): number | null {
  const raw = readNamedValue(dictText, keyName);
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  const refKey = parseRef(raw);
  if (refKey) {
    const obj = objects.get(refKey);
    const numMatch = obj?.dictText.trim().match(/^(\d+)$/);
    if (numMatch) return Number(numMatch[1]);
  }
  return null;
}

function parseFilterChain(dictText: string): string[] {
  const raw = readNamedValue(dictText, "Filter");
  if (!raw) return [];
  const names = [...raw.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]!);
  return names;
}

function parseIndirectObjects(pdfBuffer: Buffer): Map<string, PdfIndirectObject> {
  const latin1 = pdfBuffer.toString("latin1");
  const objects = new Map<string, PdfIndirectObject>();
  const objHeaderRegex = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj(?:\s|<<|\[)/g;

  let cursor = 0;
  while (cursor < latin1.length) {
    objHeaderRegex.lastIndex = cursor;
    const match = objHeaderRegex.exec(latin1);
    if (!match) break;

    const objNum = Number(match[1]);
    const genNum = Number(match[2]);
    const bodyStart = match.index + match[0].length - (match[0].endsWith("<<") ? 2 : match[0].endsWith("[") ? 1 : 0);

    const endobjIdx = latin1.indexOf("endobj", bodyStart);
    const streamMatch = /\bstream(?:\r\n|\n|\r)/.exec(latin1.slice(bodyStart, endobjIdx > 0 ? endobjIdx : undefined));

    let dictText = "";
    let streamStart: number | null = null;
    let streamEnd: number | null = null;
    let nextCursor: number;

    if (streamMatch) {
      const relativeStreamPos = streamMatch.index;
      dictText = latin1.slice(bodyStart, bodyStart + relativeStreamPos).trim();
      const dataStart = bodyStart + relativeStreamPos + streamMatch[0].length;

      // Fast path when /Length is a direct integer: jump directly past binary payload.
      const directLengthMatch = dictText.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      let resolvedEnd = -1;
      if (directLengthMatch) {
        const declaredLen = Number(directLengthMatch[1]);
        const candidateEnd = dataStart + declaredLen;
        if (candidateEnd <= latin1.length) {
          const probe = latin1.slice(candidateEnd, Math.min(latin1.length, candidateEnd + 32));
          if (/^(?:\r\n|\n|\r)?endstream\b/.test(probe)) {
            resolvedEnd = candidateEnd;
          }
        }
      }
      if (resolvedEnd < 0) {
        const endstreamIdx = latin1.indexOf("endstream", dataStart);
        if (endstreamIdx < 0) {
          cursor = bodyStart + 1;
          continue;
        }
        resolvedEnd = endstreamIdx;
        if (resolvedEnd >= 2 && latin1[resolvedEnd - 2] === "\r" && latin1[resolvedEnd - 1] === "\n") {
          resolvedEnd -= 2;
        } else if (resolvedEnd >= 1 && (latin1[resolvedEnd - 1] === "\n" || latin1[resolvedEnd - 1] === "\r")) {
          resolvedEnd -= 1;
        }
      }
      streamStart = dataStart;
      streamEnd = Math.max(dataStart, resolvedEnd);
      const afterStreamEndobj = latin1.indexOf("endobj", streamEnd);
      nextCursor = afterStreamEndobj > 0 ? afterStreamEndobj + 6 : streamEnd + 9;
    } else {
      if (endobjIdx < 0) break;
      dictText = latin1.slice(bodyStart, endobjIdx).trim();
      nextCursor = endobjIdx + 6;
    }

    objects.set(objectKey(objNum, genNum), {
      objNum,
      genNum,
      dictText,
      streamStart,
      streamEnd
    });
    cursor = Math.max(cursor + 1, nextCursor);
  }

  return objects;
}

function collectOrderedPageKeys(latin1: string, objects: Map<string, PdfIndirectObject>): string[] {
  const ordered: string[] = [];
  const visited = new Set<string>();

  const walkNode = (key: string) => {
    if (visited.has(key)) return;
    visited.add(key);
    const obj = objects.get(key);
    if (!obj) return;
    const typeVal = readNamedValue(obj.dictText, "Type");
    if (typeVal === "/Pages") {
      const kidsRaw = readNamedValue(obj.dictText, "Kids");
      if (!kidsRaw) return;
      for (const m of kidsRaw.matchAll(/(\d+)\s+(\d+)\s+R\b/g)) {
        walkNode(objectKey(Number(m[1]), Number(m[2])));
      }
      return;
    }
    if (typeVal === "/Page") {
      ordered.push(key);
    }
  };

  // Locate Root catalog via trailer /Root or direct /Type /Catalog object.
  let rootKey: string | null = null;
  const trailerRootMatch = latin1.match(/\/Root\s+(\d+)\s+(\d+)\s+R\b/);
  if (trailerRootMatch) {
    rootKey = objectKey(Number(trailerRootMatch[1]), Number(trailerRootMatch[2]));
  } else {
    for (const [key, obj] of objects.entries()) {
      if (readNamedValue(obj.dictText, "Type") === "/Catalog") {
        rootKey = key;
        break;
      }
    }
  }

  if (rootKey) {
    const catalog = objects.get(rootKey);
    const pagesRef = catalog ? readNamedValue(catalog.dictText, "Pages") : null;
    const pagesKey = pagesRef ? parseRef(pagesRef) : null;
    if (pagesKey) {
      walkNode(pagesKey);
    }
  }

  if (ordered.length > 0) return ordered;

  // Fallback: collect all /Type /Page objects sorted by object number.
  return [...objects.entries()]
    .filter(([, obj]) => readNamedValue(obj.dictText, "Type") === "/Page")
    .sort((a, b) => a[1].objNum - b[1].objNum)
    .map(([key]) => key);
}

function findPrimaryImageObjectKeyForResources(
  resourcesText: string,
  objects: Map<string, PdfIndirectObject>,
  visited = new Set<string>()
): string | null {
  const xObjVal = readNamedValue(resourcesText, "XObject");
  if (!xObjVal) return null;
  let xObjDict = xObjVal;
  const xObjRef = parseRef(xObjVal);
  if (xObjRef) {
    const resolved = objects.get(xObjRef);
    if (!resolved) return null;
    xObjDict = resolved.dictText;
  }

  let bestKey: string | null = null;
  let bestArea = -1;

  for (const match of xObjDict.matchAll(/\/[^\s/<>\[\]()]+\s+(\d+)\s+(\d+)\s+R\b/g)) {
    const refKey = objectKey(Number(match[1]), Number(match[2]));
    if (visited.has(refKey)) continue;
    visited.add(refKey);
    const xObj = objects.get(refKey);
    if (!xObj) continue;
    const subtype = readNamedValue(xObj.dictText, "Subtype");
    if (subtype === "/Image" && xObj.streamStart !== null && xObj.streamEnd !== null) {
      const w = parseIntValue(xObj.dictText, "Width", objects) ?? 1;
      const h = parseIntValue(xObj.dictText, "Height", objects) ?? 1;
      const area = w * h;
      if (area > bestArea) {
        bestArea = area;
        bestKey = refKey;
      }
    } else if (subtype === "/Form") {
      const nestedRes = readNamedValue(xObj.dictText, "Resources");
      if (nestedRes) {
        const resolvedRes = parseRef(nestedRes) ? objects.get(parseRef(nestedRes)!)?.dictText ?? "" : nestedRes;
        const found = findPrimaryImageObjectKeyForResources(resolvedRes, objects, visited);
        if (found && !bestKey) {
          bestKey = found;
        }
      }
    }
  }
  return bestKey;
}

function decodeAsciiHex(buffer: Buffer): Buffer {
  const hex = buffer.toString("latin1").replace(/[^0-9a-fA-F]/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  return Buffer.from(padded, "hex");
}

function decodeAscii85(buffer: Buffer): Buffer {
  const text = buffer.toString("latin1");
  const out: number[] = [];
  let tuple = 0;
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "~" && text[i + 1] === ">") break;
    if (/\s/.test(ch)) continue;
    if (ch === "z" && count === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 33 || code > 117) continue;
    tuple = tuple * 85 + (code - 33);
    count += 1;
    if (count === 5) {
      out.push((tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff);
      tuple = 0;
      count = 0;
    }
  }
  if (count > 1) {
    for (let k = count; k < 5; k += 1) {
      tuple = tuple * 85 + 84;
    }
    for (let k = 0; k < count - 1; k += 1) {
      out.push((tuple >>> (24 - k * 8)) & 0xff);
    }
  }
  return Buffer.from(out);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function undoPngPredictor(data: Buffer, width: number, height: number, channels: number, bpc: number): Buffer {
  const rowBytes = Math.ceil((width * channels * bpc) / 8);
  const stride = rowBytes + 1;
  const bytesPerPixel = Math.max(1, Math.ceil((channels * bpc) / 8));
  if (data.length < height * stride) {
    return data;
  }
  const output = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y += 1) {
    const filterType = data[y * stride]!;
    const srcOffset = y * stride + 1;
    const dstOffset = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const raw = data[srcOffset + x]!;
      const left = x >= bytesPerPixel ? output[dstOffset + x - bytesPerPixel]! : 0;
      const up = y > 0 ? output[dstOffset - rowBytes + x]! : 0;
      const upLeft = y > 0 && x >= bytesPerPixel ? output[dstOffset - rowBytes + x - bytesPerPixel]! : 0;
      let val = raw;
      if (filterType === 1) val = (raw + left) & 0xff;
      else if (filterType === 2) val = (raw + up) & 0xff;
      else if (filterType === 3) val = (raw + Math.floor((left + up) / 2)) & 0xff;
      else if (filterType === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      output[dstOffset + x] = val;
    }
  }
  return output;
}

function resolveColorChannels(dictText: string, objects: Map<string, PdfIndirectObject>): 1 | 3 | 4 {
  let cs = readNamedValue(dictText, "ColorSpace") ?? "/DeviceRGB";
  const refKey = parseRef(cs);
  if (refKey) {
    cs = objects.get(refKey)?.dictText ?? cs;
  }
  if (/DeviceGray|CalGray/i.test(cs)) return 1;
  if (/DeviceCMYK/i.test(cs)) return 4;
  return 3;
}

/**
 * Lightweight Phase-1 PDF inspection: parses page order and embedded image
 * object offsets without decompressing any page image streams into memory.
 */
export function inspectPdfPages(pdfBuffer: Buffer): InspectedPdfDocument {
  if (!pdfBuffer || pdfBuffer.length < 16) {
    throw new BatchSlicingValidationError("上传的 PDF 文件内容为空或已损坏");
  }
  const headProbe = pdfBuffer.subarray(0, Math.min(1024, pdfBuffer.length)).toString("latin1");
  if (!headProbe.includes(PDF_HEADER_MAGIC)) {
    throw new BatchSlicingValidationError("上传文件不是有效的 PDF 文档（缺少 %PDF- 文件头）");
  }

  const latin1 = pdfBuffer.toString("latin1");
  if (/\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(latin1)) {
    throw new BatchSlicingValidationError("该 PDF 已加密或受密码保护，请先解除密码保护后再批量切题");
  }

  const objects = parseIndirectObjects(pdfBuffer);
  const pageKeys = collectOrderedPageKeys(latin1, objects);
  if (pageKeys.length === 0) {
    throw new BatchSlicingValidationError("PDF 文档中未识别到有效页面结构，文件可能已损坏");
  }

  const pages: PdfPageDescriptor[] = pageKeys.map((pageObjectKey, pageIndex) => {
    const pageObj = objects.get(pageObjectKey);
    let imageObjectKey: string | null = null;
    if (pageObj) {
      const resourcesVal = readNamedValue(pageObj.dictText, "Resources");
      if (resourcesVal) {
        const resRef = parseRef(resourcesVal);
        const resourcesText = resRef ? objects.get(resRef)?.dictText ?? "" : resourcesVal;
        imageObjectKey = findPrimaryImageObjectKeyForResources(resourcesText, objects);
      }
    }
    return {
      pageIndex,
      pageObjectKey,
      imageObjectKey
    };
  });

  return {
    pageCount: pages.length,
    pages,
    objects
  };
}

/**
 * Phase-2 on-demand single-page image extraction. Decodes only ONE PDF page
 * at a time so multi-hundred-page scanned PDFs stay strictly memory-bounded.
 */
export async function extractPdfPageImageBuffer(
  pdfBuffer: Buffer,
  doc: InspectedPdfDocument,
  pageIndex: number,
  options?: {
    maxDecompressedImageBytes?: number;
    pdfRasterizer?: PdfPageRasterizer;
  }
): Promise<Buffer> {
  const descriptor = doc.pages[pageIndex];
  if (!descriptor) {
    throw new BatchSlicingValidationError(`PDF 页码越界（请求第 ${pageIndex + 1} 页，总计 ${doc.pageCount} 页）`);
  }

  if (!descriptor.imageObjectKey) {
    if (options?.pdfRasterizer) {
      return options.pdfRasterizer(pdfBuffer, pageIndex);
    }
    throw new BatchSlicingValidationError(
      `PDF 第 ${pageIndex + 1} 页未包含嵌入式扫描图像（可能为纯矢量/纯文字 PDF），请先导出为扫描件 PDF 或逐页图片后上传`
    );
  }

  const imageObj = doc.objects.get(descriptor.imageObjectKey);
  if (!imageObj || imageObj.streamStart === null || imageObj.streamEnd === null) {
    throw new BatchSlicingValidationError(`PDF 第 ${pageIndex + 1} 页图像数据流损坏`);
  }

  const maxBytes = options?.maxDecompressedImageBytes ?? DEFAULT_MAX_DECOMPRESSED_IMAGE_BYTES;
  let streamBytes: Buffer = Buffer.from(pdfBuffer.subarray(imageObj.streamStart, imageObj.streamEnd));
  const filters = parseFilterChain(imageObj.dictText);

  let isJpeg = false;
  let isFlate = false;
  for (const filter of filters) {
    if (filter === "ASCIIHexDecode" || filter === "AHx") {
      streamBytes = decodeAsciiHex(streamBytes);
    } else if (filter === "ASCII85Decode" || filter === "A85") {
      streamBytes = decodeAscii85(streamBytes);
    } else if (filter === "DCTDecode" || filter === "DCT") {
      isJpeg = true;
    } else if (filter === "FlateDecode" || filter === "Fl") {
      isFlate = true;
    } else {
      if (options?.pdfRasterizer) {
        return options.pdfRasterizer(pdfBuffer, pageIndex);
      }
      throw new BatchSlicingValidationError(
        `PDF 第 ${pageIndex + 1} 页使用了暂不支持的图像压缩滤镜 /${filter}`
      );
    }
  }

  if (isJpeg) {
    // Locate JPEG SOI marker (0xFF 0xD8) in case of leading whitespace bytes.
    const soiIdx = streamBytes.indexOf(Buffer.from([0xff, 0xd8]));
    if (soiIdx < 0 || soiIdx > 16) {
      throw new BatchSlicingValidationError(`PDF 第 ${pageIndex + 1} 页 JPEG 图像流损坏`);
    }
    return soiIdx > 0 ? streamBytes.subarray(soiIdx) : streamBytes;
  }

  let rawPixels = streamBytes;
  if (isFlate) {
    try {
      rawPixels = inflateSync(streamBytes, { maxOutputLength: maxBytes });
    } catch {
      throw new BatchSlicingValidationError(
        `PDF 第 ${pageIndex + 1} 页图像解压失败或超过单页内存安全上限（${Math.round(maxBytes / (1024 * 1024))}MB）`
      );
    }
  }

  const width = parseIntValue(imageObj.dictText, "Width", doc.objects);
  const height = parseIntValue(imageObj.dictText, "Height", doc.objects);
  if (!width || !height || width <= 0 || height <= 0) {
    throw new BatchSlicingValidationError(`PDF 第 ${pageIndex + 1} 页缺少有效的图像像素宽高信息`);
  }

  const channels = resolveColorChannels(imageObj.dictText, doc.objects);
  const bpc = parseIntValue(imageObj.dictText, "BitsPerComponent", doc.objects) ?? 8;

  const decodeParms = readNamedValue(imageObj.dictText, "DecodeParms");
  const predictor = decodeParms ? parseIntValue(decodeParms, "Predictor", doc.objects) : null;
  if (predictor !== null && predictor >= 10) {
    rawPixels = undoPngPredictor(rawPixels, width, height, channels, bpc);
  }

  if (bpc === 1 && channels === 1) {
    const rowBytes = Math.ceil(width / 8);
    const expanded = Buffer.alloc(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const byte = rawPixels[y * rowBytes + (x >> 3)] ?? 0;
        const bit = (byte >> (7 - (x & 7))) & 1;
        expanded[y * width + x] = bit ? 255 : 0;
      }
    }
    rawPixels = expanded;
  } else if (bpc !== 8) {
    throw new BatchSlicingValidationError(`PDF 第 ${pageIndex + 1} 页暂不支持 ${bpc} 位色深像素流`);
  }

  const expectedLength = width * height * channels;
  if (rawPixels.length < expectedLength) {
    throw new BatchSlicingValidationError(
      `PDF 第 ${pageIndex + 1} 页像素流长度不足（期望 ${expectedLength} 字节，实际 ${rawPixels.length} 字节）`
    );
  }

  return sharp(rawPixels.subarray(0, expectedLength), {
    raw: { width, height, channels }
  })
    .toColorspace("srgb")
    .png({ compressionLevel: 4 })
    .toBuffer();
}
