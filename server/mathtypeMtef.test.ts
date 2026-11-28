import { describe, expect, it } from "vitest";
import { mathTypeOleToLatex, mtefV5ToLatex, readOle2Stream } from "./mathtypeMtef.js";

/**
 * Builds a minimal valid 512-byte-sector OLE2 Compound Binary File containing
 * a single stream (always placed in regular FAT sectors so it works for any size).
 */
function buildMinimalOle2(streamName: string, streamData: Buffer): Buffer {
  const sectorSize = 512;
  const dataSectors = Math.max(1, Math.ceil(streamData.length / sectorSize));
  // Layout:
  // Header (512B)
  // Sector 0: FAT
  // Sector 1: Directory
  // Sector 2..(2 + dataSectors - 1): Stream data
  const totalSectors = 2 + dataSectors;
  const buf = Buffer.alloc((1 + totalSectors) * sectorSize, 0);

  // OLE2 header
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(0x003e, 24); // minor version
  buf.writeUInt16LE(0x0003, 26); // major version 3
  buf.writeUInt16LE(0xfffe, 28); // little-endian BOM
  buf.writeUInt16LE(9, 30); // sectorShift = 9 (512 bytes)
  buf.writeUInt16LE(6, 32); // miniSectorShift = 6 (64 bytes)
  buf.writeUInt32LE(1, 44); // numFatSectors
  buf.writeInt32LE(1, 48); // firstDirSector = 1
  buf.writeUInt32LE(0, 56); // miniStreamCutoff = 0 (always regular FAT)
  buf.writeInt32LE(-2, 60); // firstMiniFatSector = ENDOFCHAIN
  buf.writeInt32LE(-2, 68); // firstDifatSector = ENDOFCHAIN
  buf.writeUInt32LE(0, 72); // numDifatSectors = 0
  for (let i = 0; i < 109; i += 1) {
    buf.writeInt32LE(i === 0 ? 0 : -1, 76 + i * 4);
  }

  // Sector 0: FAT
  const fatOff = 1 * sectorSize;
  for (let i = 0; i < sectorSize / 4; i += 1) {
    buf.writeInt32LE(-1, fatOff + i * 4);
  }
  buf.writeInt32LE(-3, fatOff + 0 * 4); // FATSECT
  buf.writeInt32LE(-2, fatOff + 1 * 4); // Directory ENDOFCHAIN
  for (let s = 0; s < dataSectors; s += 1) {
    const sectorId = 2 + s;
    const next = s + 1 < dataSectors ? sectorId + 1 : -2;
    buf.writeInt32LE(next, fatOff + sectorId * 4);
  }

  // Sector 1: Directory entries (entry 0 = Root Entry, entry 1 = streamName)
  const dirOff = 2 * sectorSize;
  const writeDirEntry = (index: number, name: string, type: number, startSector: number, size: number) => {
    const off = dirOff + index * 128;
    const utf16 = Buffer.from(`${name}\0`, "utf16le");
    utf16.copy(buf, off);
    buf.writeUInt16LE(utf16.length, off + 64);
    buf[off + 66] = type;
    buf[off + 67] = 1; // black
    buf.writeInt32LE(-1, off + 68);
    buf.writeInt32LE(-1, off + 72);
    buf.writeInt32LE(index === 0 ? 1 : -1, off + 76);
    buf.writeInt32LE(startSector, off + 116);
    buf.writeUInt32LE(size, off + 120);
  };
  writeDirEntry(0, "Root Entry", 5, -2, 0);
  writeDirEntry(1, streamName, 2, 2, streamData.length);

  // Sectors 2..: stream data
  streamData.copy(buf, 3 * sectorSize);
  return buf;
}

function buildEquationNative(mtefPayload: Buffer): Buffer {
  const header = Buffer.alloc(28, 0);
  header.writeUInt16LE(28, 0); // cbHdr
  header.writeUInt32LE(mtefPayload.length, 12); // cbObject
  return Buffer.concat([header, mtefPayload]);
}

function buildMtefStream(bodyBytes: number[]): Buffer {
  // Header: ver=5, platform=1, product=0, ver=7.4, "DSMT7\0", eqOpts=1
  const header = [0x05, 0x01, 0x00, 0x07, 0x04, ...Buffer.from("DSMT7\0", "latin1"), 0x01];
  return Buffer.from([...header, ...bodyBytes, 0x00]);
}

describe("mathtypeMtef", () => {
  it("extracts Equation Native stream from OLE2 binary and converts basic fraction + subscript", () => {
    // Line: \frac{v_0}{2}
    const mtef = buildMtefStream([
      0x01, 0x00, // TAG_LINE, opts=0
      0x03, 0x00, 0x0b, 0x00, 0x00, // TAG_TMPL, TM_FRACT (11), var=0, tmplOpts=0
      // Numerator line: v_0
      0x01, 0x00,
      0x02, 0x00, 0x83, 0x76, 0x00, // TAG_CHAR 'v'
      0x03, 0x00, 0x1b, 0x00, 0x00, // TM_SUB (27)
      0x01, 0x00, 0x02, 0x00, 0x88, 0x30, 0x00, 0x00, // sub line '0'
      0x00, // end TM_SUB
      0x00, // end numerator line
      // Denominator line: 2
      0x01, 0x00,
      0x02, 0x00, 0x88, 0x32, 0x00, // TAG_CHAR '2'
      0x00, // end denominator line
      0x00, // end TM_FRACT
      0x00  // end main line
    ]);
    const ole = buildMinimalOle2("Equation Native", buildEquationNative(mtef));
    expect(readOle2Stream(ole, "Equation Native")).not.toBeNull();
    expect(readOle2Stream(ole, "Missing Stream")).toBeNull();
    expect(mathTypeOleToLatex(ole)).toBe("\\frac{v_{0}}{2}");
  });

  it("returns null for non-MathType OLE2 objects and non-OLE2 buffers", () => {
    const nonMathOle = buildMinimalOle2("Workbook", Buffer.from("dummy"));
    expect(mathTypeOleToLatex(nonMathOle)).toBeNull();
    expect(mathTypeOleToLatex(Buffer.from("not an ole2 file"))).toBeNull();
  });

  it("handles MathType PUA expandable delimiter codes (0xec00..0xec0f) inside TM_BAR without duplicating vertical bars", () => {
    // Encodes: \delta = \left|\frac{a-b}{b}\right| with 0xec07 and 0xec08 fence delimiter CHARs inside TM_BAR
    const mtef = buildMtefStream([
      0x01, 0x00, // TAG_LINE
      0x02, 0x00, 0x84, 0xb4, 0x03, // TAG_CHAR \delta (0x03b4)
      0x02, 0x00, 0x86, 0x3d, 0x00, // TAG_CHAR '='
      0x03, 0x00, 0x04, 0x03, 0x00, // TAG_TMPL, TM_BAR (4), var=3 (left|right)
      0x01, 0x00, // slot 0: main line
      0x03, 0x00, 0x0b, 0x00, 0x00, // TM_FRACT
      0x01, 0x00, // numerator: a-b
      0x02, 0x00, 0x83, 0x61, 0x00,
      0x02, 0x00, 0x86, 0x12, 0x22, // 0x2212 '-'
      0x02, 0x00, 0x83, 0x62, 0x00,
      0x00,
      0x01, 0x00, // denominator: b
      0x02, 0x00, 0x83, 0x62, 0x00,
      0x00,
      0x00, // end TM_FRACT
      0x00, // end slot 0
      0x02, 0x00, 0x96, 0x07, 0xec, // fence char 0xec07
      0x02, 0x00, 0x96, 0x08, 0xec, // fence char 0xec08
      0x00, // end TM_BAR
      0x00  // end main line
    ]);
    expect(mtefV5ToLatex(mtef)).toBe("\\delta =\\left|\\frac{a-b}{b}\\right|");
  });

  it("skips MTEF v5 future records (tag >= 100) with both 1-byte and extended 16-bit lengths", () => {
    const texPayload = Buffer.from("TeX Input Language\0\\frac{3}{2} t\0", "latin1");
    expect(texPayload.length).toBe(0x21);

    const longPayload = Buffer.alloc(300, 0x41); // 300 >= 255 -> encoded with 0xff + uint16LE

    const mtef = buildMtefStream([
      // Future record tag 102 (0x66) with 1-byte length 0x21
      0x66, texPayload.length, ...texPayload,
      // Future record tag 105 (0x69) with extended unsigned int length (0xff + 300 LE)
      0x69, 0xff, 300 & 0xff, (300 >> 8) & 0xff, ...longPayload,
      // Actual line: \frac{3}{2}t
      0x01, 0x00,
      0x03, 0x00, 0x0b, 0x00, 0x00, // TM_FRACT
      0x01, 0x00, 0x02, 0x00, 0x88, 0x33, 0x00, 0x00, // '3'
      0x01, 0x00, 0x02, 0x00, 0x88, 0x32, 0x00, 0x00, // '2'
      0x00, // end TM_FRACT
      0x02, 0x00, 0x83, 0x74, 0x00, // 't'
      0x00  // end line
    ]);
    expect(mtefV5ToLatex(mtef)).toBe("\\frac{3}{2}t");
  });

  it("throws when a future record length exceeds the remaining MTEF stream", () => {
    const truncated = buildMtefStream([0x66, 0x40, 0x01, 0x02]);
    expect(() => mtefV5ToLatex(truncated)).toThrow(/future record/i);
  });

  it("guards against deeply nested MTEF streams and corrupted matrix / nudge / color records", () => {
    // 80 nested TAG_LINE records -> must throw depth limit error instead of RangeError stack overflow
    const deepLines: number[] = [];
    for (let i = 0; i < 80; i += 1) {
      deepLines.push(0x01, 0x00);
    }
    expect(() => mtefV5ToLatex(buildMtefStream(deepLines))).toThrow(/nesting depth/i);

    // Corrupted TAG_MATRIX declaring 255x255 on a tiny buffer -> must reject rather than amplifying
    const badMatrix = buildMtefStream([0x01, 0x00, 0x05, 0x00, 0x00, 0x00, 0x00, 255, 255]);
    expect(() => mtefV5ToLatex(badMatrix)).toThrow(/matrix dimensions/i);

    // Truncated 16-bit nudge (dx=128, dy=128 without 4 trailing bytes)
    const truncatedNudge = Buffer.from([
      0x05, 0x01, 0x00, 0x07, 0x04, ...Buffer.from("DSMT7\0", "latin1"), 0x01,
      0x01, 0x08, 128, 128, 0x01
    ]);
    expect(() => mtefV5ToLatex(truncatedNudge)).toThrow(/Unexpected end of MTEF stream/);

    // Truncated TAG_COLOR_DEF
    const truncatedColor = Buffer.from([
      0x05, 0x01, 0x00, 0x07, 0x04, ...Buffer.from("DSMT7\0", "latin1"), 0x01,
      0x10, 0x00, 0x01, 0x02
    ]);
    expect(() => mtefV5ToLatex(truncatedColor)).toThrow(/Unexpected end of MTEF stream/);
  });

  it("merges adjacent \\mathrm and \\text runs without corrupting preceding math variables or LaTeX commands", () => {
    // Line: v (italic var, typeface=3 -> 0x83) followed by "m", "s" (fnTEXT, typeface=1 -> 0x81)
    // plus \alpha (0x03b1) followed by "k", "g" (fnTEXT, typeface=1 -> 0x81)
    // plus 3 CJK chars "甲乙丙" (0x7532, 0x4e59, 0x4e19)
    const mtef = buildMtefStream([
      0x01, 0x00,
      0x02, 0x00, 0x83, 0x76, 0x00, // v
      0x02, 0x00, 0x81, 0x6d, 0x00, // \mathrm{m}
      0x02, 0x00, 0x81, 0x73, 0x00, // \mathrm{s}
      0x02, 0x00, 0x84, 0xb1, 0x03, // \alpha 
      0x02, 0x00, 0x81, 0x6b, 0x00, // \mathrm{k}
      0x02, 0x00, 0x81, 0x67, 0x00, // \mathrm{g}
      0x02, 0x00, 0x81, 0x32, 0x75, // 甲
      0x02, 0x00, 0x81, 0x59, 0x4e, // 乙
      0x02, 0x00, 0x81, 0x19, 0x4e, // 丙
      0x00
    ]);
    expect(mtefV5ToLatex(mtef)).toBe("v\\mathrm{ms}\\alpha \\mathrm{kg}\\text{甲乙丙}");
  });
});
