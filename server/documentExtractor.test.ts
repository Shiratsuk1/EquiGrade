import { deflateRawSync } from "node:zlib";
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

describe("documentExtractor", () => {
  it("detects OMML math and embedded media inside deflate-compressed DOCX archives", async () => {
    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    <w:p>
      <w:r><w:t>12. 如图求小球在最低点的速度</w:t></w:r>
      <m:oMath><m:r><m:t>v=sqrt(2gR)</m:t></m:r></m:oMath>
    </w:p>
  </w:body>
</w:document>`;

    const zipBuf = buildZip([
      { name: "[Content_Types].xml", content: Buffer.from(contentTypes, "utf8"), deflate: true },
      { name: "_rels/.rels", content: Buffer.from(rootRels, "utf8"), deflate: true },
      { name: "word/document.xml", content: Buffer.from(documentXml, "utf8"), deflate: true },
      { name: "word/media/image1.png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47]), deflate: true }
    ]);

    // Confirm raw archive does not contain plaintext m:oMath due to deflate compression
    expect(zipBuf.toString("latin1")).not.toContain("m:oMath");

    const extracted = await extractDocumentContent(
      makeFile("physics-q12.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", zipBuf)
    );
    expect(extracted.text).toContain("12. 如图求小球在最低点的速度");
    expect(extracted.warnings.some((w) => w.includes("OMML"))).toBe(true);
    expect(extracted.warnings.some((w) => w.includes("内嵌配图"))).toBe(true);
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
