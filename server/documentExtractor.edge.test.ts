import { Readable } from "node:stream";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { extractDocumentContent, extractStructuredWordDocument } from "./documentExtractor.js";
import { mathTypeOleToLatex, mtefV5ToLatex, readOle2Stream } from "./mathtypeMtef.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function makeMulterFile(originalname: string, buffer: Buffer, mimetype = "application/octet-stream"): Express.Multer.File {
  return {
    fieldname: "file",
    originalname,
    encoding: "7bit",
    mimetype,
    size: buffer.length,
    buffer,
    stream: Readable.from(buffer),
    destination: "",
    filename: "",
    path: ""
  };
}

function buildMinimalOle2WithCustomFat(options: {
  streamName: string;
  streamData: Buffer;
  cyclicFat?: boolean;
  hugeDifatCount?: boolean;
  oddNameLen?: boolean;
}): Buffer {
  const sectorSize = 512;
  const dataSectors = Math.max(1, Math.ceil(options.streamData.length / sectorSize));
  const totalSectors = 2 + dataSectors;
  const buf = Buffer.alloc((1 + totalSectors) * sectorSize, 0);

  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(0x003e, 24);
  buf.writeUInt16LE(0x0003, 26);
  buf.writeUInt16LE(0xfffe, 28);
  buf.writeUInt16LE(9, 30);
  buf.writeUInt16LE(6, 32);
  buf.writeUInt32LE(1, 44);
  buf.writeInt32LE(1, 48);
  buf.writeUInt32LE(0, 56);
  buf.writeInt32LE(-2, 60);
  buf.writeInt32LE(options.hugeDifatCount ? 0 : -2, 68);
  buf.writeUInt32LE(options.hugeDifatCount ? 0x7fffffff : 0, 72);
  for (let i = 0; i < 109; i += 1) {
    buf.writeInt32LE(i === 0 ? 0 : -1, 76 + i * 4);
  }

  const fatOff = 1 * sectorSize;
  for (let i = 0; i < sectorSize / 4; i += 1) {
    buf.writeInt32LE(-1, fatOff + i * 4);
  }
  buf.writeInt32LE(-3, fatOff + 0 * 4);
  buf.writeInt32LE(options.cyclicFat ? 1 : -2, fatOff + 1 * 4); // self-loop on dir sector if cyclicFat
  for (let s = 0; s < dataSectors; s += 1) {
    const sectorId = 2 + s;
    const next = options.cyclicFat ? 2 : (s + 1 < dataSectors ? sectorId + 1 : -2);
    buf.writeInt32LE(next, fatOff + sectorId * 4);
  }

  const dirOff = 2 * sectorSize;
  const writeDirEntry = (index: number, name: string, type: number, startSector: number, size: number, forceOddLen = false) => {
    const off = dirOff + index * 128;
    const utf16 = Buffer.from(`${name}\0`, "utf16le");
    utf16.copy(buf, off);
    buf.writeUInt16LE(forceOddLen ? utf16.length - 1 : utf16.length, off + 64);
    buf[off + 66] = type;
    buf[off + 67] = 1;
    buf.writeInt32LE(-1, off + 68);
    buf.writeInt32LE(-1, off + 72);
    buf.writeInt32LE(index === 0 ? 1 : -1, off + 76);
    buf.writeInt32LE(startSector, off + 116);
    buf.writeUInt32LE(size, off + 120);
  };
  writeDirEntry(0, "Root Entry", 5, -2, 0);
  writeDirEntry(1, options.streamName, 2, 2, options.streamData.length, Boolean(options.oddNameLen));
  options.streamData.copy(buf, 3 * sectorSize);
  return buf;
}

function buildMtefStream(bodyBytes: number[]): Buffer {
  const header = [0x05, 0x01, 0x00, 0x07, 0x04, ...Buffer.from("DSMT7\0", "latin1"), 0x01];
  return Buffer.from([...header, ...bodyBytes, 0x00]);
}

async function buildDocxWithCustomXml(documentXml: string, relsXml: string, extraFiles: Record<string, Buffer> = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`
  );
  zip.file("word/_rels/document.xml.rels", relsXml);
  zip.file("word/document.xml", documentXml);
  for (const [name, content] of Object.entries(extraFiles)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("mathtypeMtef edge cases: corrupted & deeply nested binary resilience", () => {
  it("guards against deeply nested MTEF structures without throwing RangeError stack overflow", () => {
    // 15,000 nested TAG_LINE (0x01 0x00) records without closing TAG_END
    const nested = new Array<number>(15_000 * 2);
    for (let i = 0; i < 15_000; i += 1) {
      nested[i * 2] = 0x01;
      nested[i * 2 + 1] = 0x00;
    }
    const payload = buildMtefStream(nested);

    let caught: unknown;
    try {
      mtefV5ToLatex(payload);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    // Must reject with a controlled depth/format Error, NOT an uncontrolled V8 RangeError stack overflow
    expect(caught).not.toBeInstanceOf(RangeError);
  });

  it("rejects malformed TAG_MATRIX with huge rows/cols (255x255) on tiny truncated buffer instead of allocating 65k cells", () => {
    // TAG_MATRIX (5), opts=0, valign=0, hjust=0, vjust=0, rows=255, cols=255, followed immediately by EOF
    const payload = buildMtefStream([0x05, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff]);
    expect(() => mtefV5ToLatex(payload)).toThrow(Error);
  });

  it("handles cyclic OLE2 FAT chains and huge DIFAT counts without hanging or infinite loops", () => {
    const cyclic = buildMinimalOle2WithCustomFat({
      streamName: "Equation Native",
      streamData: Buffer.alloc(64, 0),
      cyclicFat: true,
      hugeDifatCount: true
    });
    const stream = readOle2Stream(cyclic, "Equation Native");
    expect(stream).not.toBeNull();
    expect(() => mathTypeOleToLatex(cyclic)).toThrow(Error);
  });

  it("handles truncated / random / unsupported MTEF version buffers cleanly", () => {
    expect(() => mtefV5ToLatex(Buffer.alloc(0))).toThrow(/too short/i);
    expect(() => mtefV5ToLatex(Buffer.from([0x03, 0, 0, 0, 0, 0, 0, 0]))).toThrow(/Unsupported MTEF version/i);
    expect(mathTypeOleToLatex(Buffer.alloc(100, 0xaa))).toBeNull();
    // Valid OLE2 with non-MathType stream returns null (allows fallback to preview image)
    const excelOle = buildMinimalOle2WithCustomFat({
      streamName: "Workbook",
      streamData: Buffer.from("excel-data")
    });
    expect(mathTypeOleToLatex(excelOle)).toBeNull();
  });
});

describe("documentExtractor edge cases: malformed DOCX, oversized images, special URIs, non-MathType OLE fallback", () => {
  it("reports clear Chinese errors for empty, truncated, random, and OLE2-encrypted DOCX buffers", async () => {
    await expect(extractStructuredWordDocument(Buffer.alloc(0))).rejects.toThrow(/DOCX.*解析失败/);
    await expect(extractStructuredWordDocument(Buffer.from("PK\x03\x04truncated"))).rejects.toThrow(/DOCX.*解析失败/);
    const oleEncrypted = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    await expect(extractStructuredWordDocument(oleEncrypted)).rejects.toThrow(/已加密或受密码保护/);
    await expect(
      extractDocumentContent(makeMulterFile("encrypted.docx", oleEncrypted))
    ).rejects.toThrow(/已加密或受密码保护/);
  });

  it("falls back to preview image when w:object contains a non-MathType OLE2 binary", async () => {
    const nonMathOle = buildMinimalOle2WithCustomFat({
      streamName: "Workbook",
      streamData: Buffer.from("chart-data")
    });
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:o="urn:schemas-microsoft-com:office:office"
                xmlns:v="urn:schemas-microsoft-com:vml"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p>
          <w:r>
            <w:t>1．非公式对象：</w:t>
            <w:object>
              <v:shape><v:imagedata r:id="rIdImg"/></v:shape>
              <o:OLEObject r:id="rIdOle"/>
            </w:object>
          </w:r>
        </w:p>
      </w:body>
    </w:document>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/preview.png"/>
      <Relationship Id="rIdOle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject1.bin"/>
    </Relationships>`;
    const docx = await buildDocxWithCustomXml(documentXml, relsXml, {
      "word/media/preview.png": TINY_PNG,
      "word/embeddings/oleObject1.bin": nonMathOle
    });

    const structured = await extractStructuredWordDocument(docx);
    expect(structured.blocks[0]!.text).toContain("非公式对象");
    expect(structured.figures).toHaveLength(1);
    expect(structured.figures[0]!.mimeType).toBe("image/png");
  });

  it("handles literal percent signs in relationship image Target paths without throwing URIError", async () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p>
          <w:r>
            <w:t>1．百分号路径图</w:t>
            <w:drawing>
              <wp:inline>
                <a:graphic><a:graphicData><a:blip r:embed="rIdPct"/></a:graphicData></a:graphic>
              </wp:inline>
            </w:drawing>
          </w:r>
        </w:p>
      </w:body>
    </w:document>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdPct" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/100%real.png"/>
    </Relationships>`;
    const docx = await buildDocxWithCustomXml(documentXml, relsXml, {
      "word/media/100%real.png": TINY_PNG
    });

    const structured = await extractStructuredWordDocument(docx);
    expect(structured.blocks[0]!.text).toContain("百分号路径图");
    expect(structured.figures).toHaveLength(1);
    expect(structured.warnings).toEqual([]);
  });

  it("rejects oversized (>25MB) embedded image gracefully with warning without crashing extraction", async () => {
    // Construct a >25MB buffer stored inside DOCX media/huge.png
    const oversized = Buffer.alloc(26 * 1024 * 1024, 0);
    TINY_PNG.copy(oversized, 0);
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p>
          <w:r>
            <w:t>1．超大插图题干</w:t>
            <w:drawing>
              <wp:inline>
                <a:graphic><a:graphicData><a:blip r:embed="rIdHuge"/></a:graphicData></a:graphic>
              </wp:inline>
            </w:drawing>
          </w:r>
        </w:p>
      </w:body>
    </w:document>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdHuge" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/huge.png"/>
    </Relationships>`;
    const zip = new JSZip();
    zip.file(
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
      </Relationships>`
    );
    zip.file("word/_rels/document.xml.rels", relsXml);
    zip.file("word/document.xml", documentXml);
    zip.file("word/media/huge.png", oversized, { compression: "STORE" });
    const docx = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });

    const structured = await extractStructuredWordDocument(docx);
    expect(structured.blocks[0]!.text).toContain("超大插图题干");
    expect(structured.figures).toHaveLength(0);
    expect(structured.warnings.length).toBeGreaterThan(0);
  });
});
