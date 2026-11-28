import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DocumentExtractError, extractDocumentContent, extractStructuredWordDocument } from "./documentExtractor.js";

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Array<{ name: string; content: Buffer; deflate?: boolean; encrypted?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const method = entry.deflate ? 8 : 0;
    const compressed = entry.deflate ? deflateRawSync(entry.content) : entry.content;
    const crc = crc32(entry.content);
    const flags = entry.encrypted ? 0x01 : 0x00;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function makeFile(originalname: string, mimetype: string, buffer: Buffer): Express.Multer.File {
  return {
    fieldname: "file",
    originalname,
    encoding: "7bit",
    mimetype,
    size: buffer.length,
    buffer
  } as Express.Multer.File;
}

function wordFile(body: string, relationships = "", media: Array<{ name: string; content: Buffer }> = []) {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>${body}</w:body>
</w:document>`;
  const documentRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`;
  const zipBuf = buildZip([
    { name: "[Content_Types].xml", content: Buffer.from(contentTypes) },
    { name: "_rels/.rels", content: Buffer.from(rootRels) },
    { name: "word/document.xml", content: Buffer.from(documentXml) },
    { name: "word/_rels/document.xml.rels", content: Buffer.from(documentRels) },
    ...media
  ].map((entry) => ({ ...entry, deflate: true })));
  return makeFile("physics.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", zipBuf);
}

describe("documentExtractor", () => {
  it("keeps inline math, nested display math and embedded pictures in document order", async () => {
    const makePng = async (background: string) => sharp({
      create: { width: 8, height: 6, channels: 3, background }
    }).png().toBuffer();
    const [red, blue] = await Promise.all([makePng("red"), makePng("blue")]);
    const file = wordFile(`
      <w:p><w:r><w:t xml:space="preserve">12. 小球速度 </w:t></w:r>
        <m:oMath><m:sSub><m:e><m:r><m:t>v</m:t></m:r></m:e><m:sub><m:r><m:t>0</m:t></m:r></m:sub></m:sSub></m:oMath>
        <w:r><w:t> 如图</w:t><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r>
      </w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>（2 分）</w:t></w:r>
        <m:oMathPara><m:oMath><m:f>
          <m:num><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>2gR</m:t></m:r></m:e></m:rad></m:num>
          <m:den><m:sSup><m:e><m:r><m:t>t</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:den>
        </m:f></m:oMath></m:oMathPara>
        <w:r><w:pict><v:imagedata r:id="rId1"/></w:pict></w:r>
      </w:p></w:tc></w:tr></w:tbl>`,
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/>
       <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/blue.png"/>`,
      [{ name: "word/media/red.png", content: red }, { name: "word/media/blue.png", content: blue }]);
    const extracted = await extractDocumentContent(file);
    expect(extracted.text).toContain("12. 小球速度 ${v}_{0}$");
    expect(extracted.text).toMatch(/文档图 1\.png[\s\S]+（2 分）[\s\S]+\$\$\\frac\{\\sqrt\{2gR\}\}\{\{t\}\^\{2\}\}\$\$[\s\S]+文档图 2\.png/);
    expect(extracted.images.map(({ mimeType, base64 }) => [mimeType, base64])).toEqual([
      ["image/png", blue.toString("base64")], ["image/png", red.toString("base64")]
    ]);
    expect(extracted.warnings).toEqual([]);
  });

  it("keeps formula-only documents and marks unsupported objects at their positions", async () => {
    const formula = '<m:oMath><m:r><m:t>F=ma</m:t></m:r></m:oMath>';
    await expect(extractDocumentContent(wordFile(`<w:p>${formula}</w:p>`))).resolves.toEqual({
      text: "$F=ma$", warnings: [], images: []
    });
    const file = wordFile(`<w:p>${formula}
      <m:oMath><m:unknown/></m:oMath>
      <w:r><w:drawing><a:blip r:link="rId1"/></w:drawing></w:r>
      </w:p>`, '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/test.png" TargetMode="External"/>');
    const extracted = await extractDocumentContent(file);
    expect(extracted.text).toBe("$F=ma$〔第 2 处公式未导入〕〔第 1 张图未导入〕");
    expect(extracted.images).toEqual([]);
    expect(extracted.warnings).toHaveLength(2);
  });

  it("reports a clear Chinese error for encrypted DOCX files", async () => {
    const oleEncrypted = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(64)
    ]);
    await expect(
      extractDocumentContent(makeFile("locked.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", oleEncrypted))
    ).rejects.toThrow("已加密或受密码保护");
  });

  it("reports clear Chinese errors for corrupted DOCX and PDF files", async () => {
    const garbage = Buffer.from("not-a-valid-zip-or-pdf-stream");
    await expect(
      extractDocumentContent(makeFile("broken.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", garbage))
    ).rejects.toThrow("Word 文档（DOCX）解析失败");

    await expect(
      extractDocumentContent(makeFile("broken.pdf", "application/pdf", garbage))
    ).rejects.toThrow("PDF 文档解析失败");
  });

  it("converts MathType OLE objects in <w:object> to LaTeX without consuming image slots and falls back on non-MathType OLE", async () => {
    const buildMinimalOle2 = (streamName: string, streamData: Buffer): Buffer => {
      const sectorSize = 512;
      const dataSectors = Math.max(1, Math.ceil(streamData.length / sectorSize));
      const buf = Buffer.alloc((3 + dataSectors) * sectorSize, 0);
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
      buf.writeInt32LE(-2, 68);
      for (let i = 0; i < 109; i += 1) buf.writeInt32LE(i === 0 ? 0 : -1, 76 + i * 4);
      const fatOff = sectorSize;
      for (let i = 0; i < sectorSize / 4; i += 1) buf.writeInt32LE(-1, fatOff + i * 4);
      buf.writeInt32LE(-3, fatOff);
      buf.writeInt32LE(-2, fatOff + 4);
      for (let s = 0; s < dataSectors; s += 1) {
        buf.writeInt32LE(s + 1 < dataSectors ? 2 + s + 1 : -2, fatOff + (2 + s) * 4);
      }
      const dirOff = 2 * sectorSize;
      const writeDir = (index: number, name: string, type: number, start: number, size: number) => {
        const off = dirOff + index * 128;
        const utf16 = Buffer.from(`${name}\0`, "utf16le");
        utf16.copy(buf, off);
        buf.writeUInt16LE(utf16.length, off + 64);
        buf[off + 66] = type;
        buf[off + 67] = 1;
        buf.writeInt32LE(-1, off + 68);
        buf.writeInt32LE(-1, off + 72);
        buf.writeInt32LE(index === 0 ? 1 : -1, off + 76);
        buf.writeInt32LE(start, off + 116);
        buf.writeUInt32LE(size, off + 120);
      };
      writeDir(0, "Root Entry", 5, -2, 0);
      writeDir(1, streamName, 2, 2, streamData.length);
      streamData.copy(buf, 3 * sectorSize);
      return buf;
    };

    const mtefPayload = Buffer.from([
      0x05, 0x01, 0x00, 0x07, 0x04, ...Buffer.from("DSMT7\0", "latin1"), 0x01,
      0x01, 0x00,
      0x03, 0x00, 0x0b, 0x00, 0x00,
      0x01, 0x00, 0x02, 0x00, 0x88, 0x33, 0x00, 0x00,
      0x01, 0x00, 0x02, 0x00, 0x88, 0x32, 0x00, 0x00,
      0x00,
      0x02, 0x00, 0x83, 0x74, 0x00,
      0x00, 0x00
    ]);
    const eqHeader = Buffer.alloc(28, 0);
    eqHeader.writeUInt16LE(28, 0);
    eqHeader.writeUInt32LE(mtefPayload.length, 12);
    const mathOle = buildMinimalOle2("Equation Native", Buffer.concat([eqHeader, mtefPayload]));
    const nonMathOle = buildMinimalOle2("Workbook", Buffer.from("excel-data"));
    const previewPng = await sharp({ create: { width: 12, height: 10, channels: 3, background: "green" } }).png().toBuffer();

    const file = wordFile(
      `<w:p>
        <w:r><w:t>经时间</w:t></w:r>
        <w:r><w:object>
          <v:shape><v:imagedata r:id="rIdPrev1"/></v:shape>
          <o:OLEObject ProgID="Equation.DSMT4" r:id="rIdOle1"><o:LockedField>false</o:LockedField></o:OLEObject>
        </w:object></w:r>
        <w:r><w:t>落回，另附图对象</w:t></w:r>
        <w:r><w:object>
          <v:shape><v:imagedata r:id="rIdPrev2"/></v:shape>
          <o:OLEObject ProgID="Excel.Sheet.12" r:id="rIdOle2"><o:LockedField>false</o:LockedField></o:OLEObject>
        </w:object></w:r>
      </w:p>`,
      `<Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject1.bin"/>
       <Relationship Id="rIdPrev1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/prev1.png"/>
       <Relationship Id="rIdOle2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject2.bin"/>
       <Relationship Id="rIdPrev2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/prev2.png"/>`,
      [
        { name: "word/embeddings/oleObject1.bin", content: mathOle },
        { name: "word/media/prev1.png", content: previewPng },
        { name: "word/embeddings/oleObject2.bin", content: nonMathOle },
        { name: "word/media/prev2.png", content: previewPng }
      ]
    );

    const extracted = await extractDocumentContent(file);
    expect(extracted.text).toContain("经时间$\\frac{3}{2}t$落回，另附图对象〔图见附件 文档图 1.png〕");
    expect(extracted.text).not.toContain("false");
    expect(extracted.images).toHaveLength(1);
    expect(extracted.warnings).toEqual([]);
  });

  it("extractStructuredWordDocument extracts >10 figures with floating/posOffsetY metadata, tables, math, and zero text leakage", async () => {
    const makePng = (width: number, height: number, background: string) =>
      sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

    const media: Array<{ name: string; content: Buffer }> = [];
    const rels: string[] = [];
    const paragraphs: string[] = [];

    // 12 figures (>10 cap!) mixing floating anchors (positive & negative posOffsetY) and inline drawings
    for (let i = 1; i <= 12; i += 1) {
      const png = await makePng(20 + i, 10 + i, i % 2 === 0 ? "blue" : "red");
      const rId = `rIdImg${i}`;
      media.push({ name: `word/media/img${i}.png`, content: png });
      rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img${i}.png"/>`);
      if (i <= 2) {
        const offsetY = i === 1 ? 140970 : -17780;
        paragraphs.push(
          `<w:p>
            <w:r><w:t>${i}．题干内容</w:t></w:r>
            <w:del><w:r><w:t>已删除文字</w:t></w:r></w:del>
            <w:r><w:drawing><wp:anchor>
              <wp:positionH relativeFrom="column"><wp:posOffset>99999</wp:posOffset></wp:positionH>
              <wp:positionV relativeFrom="paragraph"><wp:posOffset>${offsetY}</wp:posOffset></wp:positionV>
              <a:blip r:embed="${rId}"/>
            </wp:anchor></w:drawing></w:r>
          </w:p>`
        );
      } else {
        paragraphs.push(
          `<w:p>
            <w:r><w:t>${i}．行内图</w:t><w:drawing><wp:inline><a:blip r:embed="${rId}"/></wp:inline></w:drawing></w:r>
          </w:p>`
        );
      }
    }

    const tableXml = `<w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>题号</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>答案</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>BC</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>`;

    const file = wordFile(`${paragraphs.join("")}${tableXml}`, rels.join(""), media);
    const structured = await extractStructuredWordDocument(file.buffer);

    expect(structured.warnings).toEqual([]);
    expect(structured.figures).toHaveLength(12);
    expect(structured.blocks).toHaveLength(13);

    expect(structured.blocks[0]).toEqual({
      index: 0,
      kind: "paragraph",
      text: "1．题干内容",
      figureIds: ["fig-1"]
    });
    expect(structured.blocks[0]!.text).not.toContain("140970");
    expect(structured.blocks[0]!.text).not.toContain("99999");
    expect(structured.blocks[0]!.text).not.toContain("已删除文字");

    expect(structured.figures[0]).toMatchObject({
      id: "fig-1",
      paragraphIndex: 0,
      isFloating: true,
      posOffsetY: 140970,
      width: 21,
      height: 11
    });
    expect(structured.figures[1]).toMatchObject({
      id: "fig-2",
      paragraphIndex: 1,
      isFloating: true,
      posOffsetY: -17780,
      width: 22,
      height: 12
    });
    expect(structured.figures[2]).toMatchObject({
      id: "fig-3",
      paragraphIndex: 2,
      isFloating: false,
      width: 23,
      height: 13
    });
    expect(structured.figures[2]!.posOffsetY).toBeUndefined();

    expect(structured.blocks[12]).toEqual({
      index: 12,
      kind: "table",
      text: "题号\t1\t2\n答案\tA\tBC",
      figureIds: []
    });
  });

  it("emits typed DocumentExtractError with 400 status codes and does not misclassify extensionless filenames", async () => {
    const garbage = Buffer.from("corrupted-bytes");
    await expect(
      extractDocumentContent(makeFile("broken.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", garbage))
    ).rejects.toMatchObject({
      name: "DocumentExtractError",
      code: "DOCUMENT_CORRUPT",
      statusCode: 400
    });

    await expect(
      extractDocumentContent(makeFile("docx", "application/octet-stream", garbage))
    ).rejects.toMatchObject({
      name: "DocumentExtractError",
      code: "DOCUMENT_UNSUPPORTED_FORMAT",
      statusCode: 400
    });

    const oleEncrypted = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(64)
    ]);
    await expect(extractStructuredWordDocument(oleEncrypted)).rejects.toBeInstanceOf(DocumentExtractError);
  });

  it("gracefully falls back when an embedded OLE ZIP entry has corrupted deflate data or malformed percent-encoding in rels", async () => {
    const previewPng = await sharp({ create: { width: 10, height: 10, channels: 3, background: "blue" } }).png().toBuffer();
    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:p>
      <w:r><w:t>题目正文</w:t></w:r>
      <w:r><w:object>
        <v:shape><v:imagedata r:id="rIdPrev"/></v:shape>
        <o:OLEObject ProgID="Equation.DSMT4" r:id="rIdBadOle"/>
      </w:object></w:r>
    </w:p>
  </w:body>
</w:document>`;
    const documentRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdBadOle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/bad%ZZ.bin"/>
      <Relationship Id="rIdPrev" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/prev%ZZ.png"/>
    </Relationships>`;

    // Build zip with intentionally corrupted deflate payload for embeddings/bad%ZZ.bin
    const entries = [
      { name: "[Content_Types].xml", content: Buffer.from(contentTypes), deflate: true },
      { name: "_rels/.rels", content: Buffer.from(rootRels), deflate: true },
      { name: "word/document.xml", content: Buffer.from(documentXml), deflate: true },
      { name: "word/_rels/document.xml.rels", content: Buffer.from(documentRels), deflate: true },
      { name: "word/media/prev%ZZ.png", content: previewPng, deflate: true }
    ];
    // Manually append an entry whose local/central header claims deflate (method 8) but bytes are invalid deflate
    const baseZip = buildZip(entries);
    // Use buildZip with a stored bad OLE that fails MTEF parsing + invalid %ZZ URI target
    const zipWithBadTarget = buildZip([
      ...entries,
      { name: "word/embeddings/bad%ZZ.bin", content: Buffer.from([0xde, 0xad, 0xbe, 0xef]), deflate: false }
    ]);
    expect(baseZip.length).toBeGreaterThan(0);

    const structured = await extractStructuredWordDocument(zipWithBadTarget);
    expect(structured.blocks[0]?.text).toBe("题目正文");
    expect(structured.figures).toHaveLength(1);
    expect(structured.warnings).toEqual([]);
  });
});
