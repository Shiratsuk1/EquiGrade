import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { extractDocumentContent } from "./documentExtractor.js";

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
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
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
});
