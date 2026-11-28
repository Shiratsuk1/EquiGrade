/**
 * Pure TypeScript reader for Microsoft OLE2 Compound Binary File (CFB) streams
 * and MathType MTEF v5 ("Equation Native") binary equations -> LaTeX.
 *
 * Chinese K-12 physics Word documents exported from 学科网 / 组卷网 / WPS / Word
 * overwhelmingly embed inline equations as MathType OLE objects (`Equation.DSMT4`,
 * MTEF v5) alongside preview images. Parsing MTEF directly avoids exhausting the
 * per-question image limit with dozens of tiny inline formula snapshots.
 */

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export function readOle2Stream(buffer: Buffer, streamName: string): Buffer | null {
  if (buffer.length < 512 || !buffer.subarray(0, 8).equals(OLE2_MAGIC)) {
    return null;
  }
  const sectorShift = buffer.readUInt16LE(30);
  const miniSectorShift = buffer.readUInt16LE(32);
  if (sectorShift < 7 || sectorShift > 16 || miniSectorShift < 3 || miniSectorShift > sectorShift) {
    return null;
  }
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstDirSector = buffer.readInt32LE(48);
  const miniStreamCutoff = buffer.readUInt32LE(56);
  const firstMiniFatSector = buffer.readInt32LE(60);
  const firstDifatSector = buffer.readInt32LE(68);
  const numDifatSectors = buffer.readUInt32LE(72);

  const sectorOffset = (sector: number): number => (sector + 1) * sectorSize;
  const maxSector = Math.floor(buffer.length / sectorSize) - 1;
  if (maxSector < 0) return null;

  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const sector = buffer.readInt32LE(76 + i * 4);
    if (sector >= 0 && sector <= maxSector) fatSectors.push(sector);
  }
  let difatSector = firstDifatSector;
  const seenDifat = new Set<number>();
  for (let d = 0; d < numDifatSectors && difatSector >= 0 && difatSector <= maxSector; d += 1) {
    if (seenDifat.has(difatSector)) break;
    seenDifat.add(difatSector);
    const off = sectorOffset(difatSector);
    if (off + sectorSize > buffer.length) break;
    const entriesPerSector = sectorSize / 4 - 1;
    for (let i = 0; i < entriesPerSector; i += 1) {
      const sector = buffer.readInt32LE(off + i * 4);
      if (sector >= 0 && sector <= maxSector) fatSectors.push(sector);
    }
    difatSector = buffer.readInt32LE(off + entriesPerSector * 4);
  }

  const fat: number[] = [];
  for (const sector of fatSectors) {
    const off = sectorOffset(sector);
    if (off + sectorSize > buffer.length) continue;
    for (let i = 0; i < sectorSize / 4; i += 1) {
      fat.push(buffer.readInt32LE(off + i * 4));
    }
  }

  const readFatChain = (startSector: number): Buffer => {
    const chunks: Buffer[] = [];
    let sector = startSector;
    const visited = new Set<number>();
    while (sector >= 0 && sector <= maxSector && !visited.has(sector)) {
      visited.add(sector);
      const off = sectorOffset(sector);
      if (off + sectorSize > buffer.length) break;
      chunks.push(buffer.subarray(off, off + sectorSize));
      sector = fat[sector] ?? -2;
    }
    return Buffer.concat(chunks);
  };

  if (firstDirSector < 0 || firstDirSector > maxSector) return null;
  const dirBuffer = readFatChain(firstDirSector);

  interface OleDirEntry {
    name: string;
    type: number;
    startSector: number;
    size: number;
  }

  const entries: OleDirEntry[] = [];
  for (let off = 0; off + 128 <= dirBuffer.length; off += 128) {
    const nameLen = dirBuffer.readUInt16LE(off + 64);
    const type = dirBuffer[off + 66]!;
    if (type === 0 || nameLen < 2 || nameLen > 64) continue;
    const name = dirBuffer.subarray(off, off + nameLen - 2).toString("utf16le");
    const startSector = dirBuffer.readInt32LE(off + 116);
    const size = dirBuffer.readUInt32LE(off + 120);
    entries.push({ name, type, startSector, size });
  }

  const root = entries.find((entry) => entry.type === 5);
  const target = entries.find((entry) => entry.type === 2 && entry.name === streamName);
  if (!target) return null;
  if (target.size === 0) return Buffer.alloc(0);

  if (target.size >= miniStreamCutoff || !root || firstMiniFatSector < 0) {
    const full = readFatChain(target.startSector);
    return full.subarray(0, Math.min(target.size, full.length));
  }

  const miniStreamFull = readFatChain(root.startSector);
  const miniStream = miniStreamFull.subarray(0, Math.min(root.size, miniStreamFull.length));
  const miniFatBuf = readFatChain(firstMiniFatSector);
  const miniFat: number[] = [];
  for (let off = 0; off + 4 <= miniFatBuf.length; off += 4) {
    miniFat.push(miniFatBuf.readInt32LE(off));
  }

  const chunks: Buffer[] = [];
  let miniSector = target.startSector;
  const visitedMini = new Set<number>();
  while (miniSector >= 0 && !visitedMini.has(miniSector)) {
    visitedMini.add(miniSector);
    const off = miniSector * miniSectorSize;
    if (off + miniSectorSize > miniStream.length) {
      if (off < miniStream.length) chunks.push(miniStream.subarray(off));
      break;
    }
    chunks.push(miniStream.subarray(off, off + miniSectorSize));
    miniSector = miniFat[miniSector] ?? -2;
  }
  const assembled = Buffer.concat(chunks);
  return assembled.subarray(0, Math.min(target.size, assembled.length));
}

// MTEF v5 record tags
const TAG_END = 0;
const TAG_LINE = 1;
const TAG_CHAR = 2;
const TAG_TMPL = 3;
const TAG_PILE = 4;
const TAG_MATRIX = 5;
const TAG_EMBELL = 6;
const TAG_RULER = 7;
const TAG_FONT_STYLE_DEF = 8;
const TAG_SIZE = 9;
const TAG_FULL = 10;
const TAG_SUB = 11;
const TAG_SUB2 = 12;
const TAG_SYM = 13;
const TAG_SUBSYM = 14;
const TAG_COLOR = 15;
const TAG_COLOR_DEF = 16;
const TAG_FONT_DEF = 17;
const TAG_EQN_PREFS = 18;
const TAG_ENCODING_DEF = 19;

// MTEF v5 option flags
const OPT_NUDGE = 0x08; // Wait: verify! In MTEF v5:
// LINE: xfNUDGE=0x08? Let's verify exact MTEF v5 bitmasks carefully!
// Official MTEF v5 spec (Design Science / Wiris):
//   mtefOPT_NUDGE          = 0x08 (for LINE, CHAR, TMPL, PILE, MATRIX, EMBELL)
//   mtefOPT_CHAR_EMBELL    = 0x01
//   mtefOPT_CHAR_FUNC_START= 0x02
//   mtefOPT_CHAR_ENC_CHAR_8= 0x04
//   mtefOPT_CHAR_ENC_CHAR_16=0x10
//   mtefOPT_CHAR_ENC_NO_MTCODE=0x20
//   mtefOPT_LINE_NULL      = 0x01
//   mtefOPT_LINE_LSPACE    = 0x04
//   mtefOPT_LP_RULER       = 0x02
//   mtefOPT_COLOR_CMYK     = 0x01
//   mtefOPT_COLOR_SPOT     = 0x02
//   mtefOPT_COLOR_NAME     = 0x04

const OPT_CHAR_EMBELL = 0x01;
const OPT_CHAR_ENC_CHAR_8 = 0x04;
const OPT_CHAR_ENC_CHAR_16 = 0x10;
const OPT_CHAR_ENC_NO_MTCODE = 0x20;
const OPT_LINE_NULL = 0x01;
const OPT_LP_RULER = 0x02;
const OPT_LINE_LSPACE = 0x04;
const OPT_COLOR_CMYK = 0x01;
const OPT_COLOR_NAME = 0x04;

// Template selectors (MTEF v5)
const TM_ANGLE = 0;
const TM_PAREN = 1;
const TM_BRACE = 2;
const TM_BRACK = 3;
const TM_BAR = 4;
const TM_DBAR = 5;
const TM_FLOOR = 6;
const TM_CEILING = 7;
const TM_LBLB = 8;
const TM_RBRB = 9;
const TM_RBLB = 10;
const TM_LBRP = 11; // Wait — in MTEF v5, let's verify exact selector numbers!
// Look at our verified hex dump of oleObject20.bin (`2/3`):
//   03 00 0b 00 00 -> selector 0x0b = 11 IS tmFRACT!
// And oleObject135.bin (`t_0`):
//   03 00 1b 00 00 -> selector 0x1b = 27 IS tmSUB!
// And oleObject136.bin (`t_0^2`, `pi^2`):
//   03 00 1d 00 00 -> selector 0x1d = 29 IS tmSUBSUP!
//   03 00 1c 00 00 -> selector 0x1c = 28 IS tmSUP!
// Exact MTEF v5 selector table (0-based):
//  0: tmANGLE  (<...>)
//  1: tmPAREN  ((...))
//  2: tmBRACE  ({...})
//  3: tmBRACK  ([...])
//  4: tmBAR    (|...|)
//  5: tmDBAR   (||...||)
//  6: tmFLOOR
//  7: tmCEILING
//  8: tmLBLB   ([[...]])
//  9: tmRBRB   (]]...[[)
// 10: tmROOT   (sqrt / nth-root)
// 11: tmFRACT  (fraction)
// 12: tmUBAR   (underbar)
// 13: tmOBAR   (overbar)
// 14: tmARROW  (labeled arrow)
// 15: tmINTEG  (integral)
// 16: tmSUM    (summation)
// 17: tmPROD   (product)
// 18: tmCOPROD (coproduct)
// 19: tmUNION
// 20: tmINTER
// 21: tmINTOP  (integral-style big op)
// 22: tmSUMOP  (sum-style big op)
// 23: tmLIM    (limit)
// 24: tmHBRACE (horizontal brace)
// 25: tmHBRACK (horizontal bracket)
// 26: tmLDIV   (long division)
// 27: tmSUB    (subscript)
// 28: tmSUP    (superscript)
// 29: tmSUBSUP (sub + sup)
// 30: tmDIRAC  (bra-ket)
// 31: tmVEC    (vector arrow over slot)
// 32: tmTILDE  (wide tilde)
// 33: tmHAT    (wide hat)
// 34: tmARC    (over arc)
// 35: tmJSTATUS (joint status)
// 36: tmSTRIKE (strikethrough)
// 37: tmBOX    (boxed)

const MTCODE_MAP: Record<number, string> = {
  0x0020: " ",
  0x0023: "\\#",
  0x0024: "\\$",
  0x0025: "\\%",
  0x0026: "\\&",
  0x005c: "\\backslash ",
  0x005e: "\\hat{}",
  0x005f: "\\_",
  0x007b: "\\{",
  0x007d: "\\}",
  0x007e: "\\sim ",
  0x00a0: " ",
  0x00b0: "^{\\circ}",
  0x00b1: "\\pm ",
  0x00b7: "\\cdot ",
  0x00d7: "\\times ",
  0x00f7: "\\div ",
  0x0393: "\\Gamma ",
  0x0394: "\\Delta ",
  0x0398: "\\Theta ",
  0x039b: "\\Lambda ",
  0x039e: "\\Xi ",
  0x03a0: "\\Pi ",
  0x03a3: "\\Sigma ",
  0x03a5: "\\Upsilon ",
  0x03a6: "\\Phi ",
  0x03a8: "\\Psi ",
  0x03a9: "\\Omega ",
  0x03b1: "\\alpha ",
  0x03b2: "\\beta ",
  0x03b3: "\\gamma ",
  0x03b4: "\\delta ",
  0x03b5: "\\varepsilon ",
  0x03b6: "\\zeta ",
  0x03b7: "\\eta ",
  0x03b8: "\\theta ",
  0x03b9: "\\iota ",
  0x03ba: "\\kappa ",
  0x03bb: "\\lambda ",
  0x03bc: "\\mu ",
  0x03bd: "\\nu ",
  0x03be: "\\xi ",
  0x03c0: "\\pi ",
  0x03c1: "\\rho ",
  0x03c2: "\\varsigma ",
  0x03c3: "\\sigma ",
  0x03c4: "\\tau ",
  0x03c5: "\\upsilon ",
  0x03c6: "\\varphi ",
  0x03c7: "\\chi ",
  0x03c8: "\\psi ",
  0x03c9: "\\omega ",
  0x03d1: "\\vartheta ",
  0x03d5: "\\phi ",
  0x03d6: "\\varpi ",
  0x2013: "-",
  0x2014: "-",
  0x2026: "\\ldots ",
  0x2032: "'",
  0x2033: "''",
  0x2103: "^{\\circ}\\mathrm{C}",
  0x210f: "\\hbar ",
  0x2113: "\\ell ",
  0x2126: "\\Omega ",
  0x212b: "\\text{\\AA}",
  0x2190: "\\leftarrow ",
  0x2191: "\\uparrow ",
  0x2192: "\\to ",
  0x2193: "\\downarrow ",
  0x2194: "\\leftrightarrow ",
  0x2195: "\\updownarrow ",
  0x21c4: "\\rightleftharpoons ",
  0x21cc: "\\rightleftharpoons ",
  0x21d0: "\\Leftarrow ",
  0x21d2: "\\Rightarrow ",
  0x21d4: "\\Leftrightarrow ",
  0x2200: "\\forall ",
  0x2202: "\\partial ",
  0x2203: "\\exists ",
  0x2205: "\\emptyset ",
  0x2206: "\\Delta ",
  0x2207: "\\nabla ",
  0x2208: "\\in ",
  0x2209: "\\notin ",
  0x220f: "\\prod ",
  0x2211: "\\sum ",
  0x2212: "-",
  0x2213: "\\mp ",
  0x2217: "\\ast ",
  0x2218: "\\circ ",
  0x2219: "\\cdot ",
  0x221a: "\\sqrt{}",
  0x221d: "\\propto ",
  0x221e: "\\infty ",
  0x2220: "\\angle ",
  0x2225: "\\parallel ",
  0x2227: "\\wedge ",
  0x2228: "\\vee ",
  0x2229: "\\cap ",
  0x222a: "\\cup ",
  0x222b: "\\int ",
  0x222c: "\\iint ",
  0x222d: "\\iiint ",
  0x222e: "\\oint ",
  0x2234: "\\therefore ",
  0x2235: "\\because ",
  0x223c: "\\sim ",
  0x2245: "\\cong ",
  0x2248: "\\approx ",
  0x2260: "\\ne ",
  0x2261: "\\equiv ",
  0x2264: "\\le ",
  0x2265: "\\ge ",
  0x226a: "\\ll ",
  0x226b: "\\gg ",
  0x2282: "\\subset ",
  0x2283: "\\supset ",
  0x2286: "\\subseteq ",
  0x2287: "\\supseteq ",
  0x2295: "\\oplus ",
  0x2297: "\\otimes ",
  0x22a5: "\\perp ",
  0x22c5: "\\cdot ",
  0x22ef: "\\cdots ",
  0x22f0: "\\iddots ",
  0x22f1: "\\ddots ",
  0x22ee: "\\vdots ",
  0x27e8: "\\langle ",
  0x27e9: "\\rangle ",
  0xe90b: "\\Delta ",
  // MathType PUA expandable delimiter codes (0xec00..0xec0f)
  0xec00: "\\langle ",
  0xec01: "\\rangle ",
  0xec02: "(",
  0xec03: ")",
  0xec04: "\\{",
  0xec05: "\\}",
  0xec06: "[",
  0xec07: "|",
  0xec08: "|",
  0xec09: "\\|",
  0xec0a: "\\lfloor ",
  0xec0b: "\\rfloor ",
  0xec0c: "\\lceil ",
  0xec0d: "\\rceil ",
  0xec0e: "]",
  0xec0f: "/",
  0xef00: " ",
  0xef01: "\\,",
  0xef02: "\\,",
  0xef03: "\\;",
  0xef04: "\\quad ",
  0xef05: "\\qquad ",
  0xef08: "", // zero-width space
  0xf020: " ",
  0xf02b: "+",
  0xf02d: "-",
  0xf03d: "=",
  0xf0b1: "\\pm ",
  0xf0b4: "\\times ",
  0xf0b8: "\\div ",
  0xf0d7: "\\cdot "
};

function mtcodeToLatex(code: number): string {
  const mapped = MTCODE_MAP[code];
  if (mapped !== undefined) return mapped;
  if (code >= 0x0021 && code <= 0x007e) {
    return String.fromCharCode(code);
  }
  // CJK / fullwidth punctuation or readable Unicode
  if ((code >= 0x00a1 && code <= 0x02ff) || (code >= 0x3000 && code <= 0x9fff) || (code >= 0xff01 && code <= 0xff5e)) {
    const ch = String.fromCharCode(code);
    if (code >= 0x4e00 && code <= 0x9fff) return `\\text{${ch}}`;
    return ch;
  }
  if (code >= 0xef00 && code <= 0xef0f) return " ";
  throw new Error(`Unsupported MTEF character code 0x${code.toString(16)}`);
}

function applyEmbellishments(base: string, embells: number[]): string {
  let out = base;
  for (const embell of embells) {
    switch (embell) {
      case 2: out = `\\dot{${out}}`; break;
      case 3: out = `\\ddot{${out}}`; break;
      case 4: out = `\\dddot{${out}}`; break;
      case 5: out = `${out}'`; break;
      case 6: out = `${out}''`; break;
      case 7: out = `\`${out}`; break;
      case 8: out = `\\tilde{${out}}`; break;
      case 9: out = `\\hat{${out}}`; break;
      case 10: out = `\\not{${out}}`; break;
      case 11: out = `\\vec{${out}}`; break;
      case 12: out = `\\overleftarrow{${out}}`; break;
      case 13: out = `\\overleftrightarrow{${out}}`; break;
      case 14: out = `\\vec{${out}}`; break;
      case 15: out = `\\overleftarrow{${out}}`; break;
      case 16: out = `\\overline{${out}}`; break;
      case 17: out = `\\overline{${out}}`; break;
      case 18: out = `${out}'''`; break;
      case 19: out = `\\frown{${out}}`; break;
      case 20: out = `\\smile{${out}}`; break;
      case 21: out = `\\overline{${out}}`; break;
      case 22: out = `\\underline{${out}}`; break;
      case 23: out = `\\underline{\\underline{${out}}}`; break;
      case 24: out = `\\underset{\\sim}{${out}}`; break;
      case 25: out = `\\underrightarrow{${out}}`; break;
      case 26: out = `\\underleftarrow{${out}}`; break;
      case 27: out = `\\underleftrightarrow{${out}}`; break;
      case 28: out = `\\underrightarrow{${out}}`; break;
      case 29: out = `\\underleftarrow{${out}}`; break;
      case 30: case 31: case 32: case 33: out = `\\cancel{${out}}`; break;
      default: break;
    }
  }
  return out;
}

const MAX_MTEF_DEPTH = 64;
const MAX_MTEF_MATRIX_CELLS = 1024;

class MtefReader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly buf: Buffer) {}

  get eof(): boolean {
    return this.pos >= this.buf.length;
  }

  private advance(bytes: number): void {
    if (bytes < 0 || this.pos + bytes > this.buf.length) {
      throw new Error("Unexpected end of MTEF stream");
    }
    this.pos += bytes;
  }

  readU8(): number {
    if (this.pos >= this.buf.length) throw new Error("Unexpected end of MTEF stream");
    return this.buf[this.pos++]!;
  }

  readU16(): number {
    if (this.pos + 2 > this.buf.length) throw new Error("Unexpected end of MTEF stream");
    const val = this.buf.readUInt16LE(this.pos);
    this.pos += 2;
    return val;
  }

  readI16(): number {
    if (this.pos + 2 > this.buf.length) throw new Error("Unexpected end of MTEF stream");
    const val = this.buf.readInt16LE(this.pos);
    this.pos += 2;
    return val;
  }

  readUnsignedInt(): number {
    const first = this.readU8();
    return first === 0xff ? this.readU16() : first;
  }

  readSignedInt(): number {
    const first = this.readU8();
    if (first === 0xff) {
      return this.readI16();
    }
    return first - 128;
  }

  readNullString(): string {
    const start = this.pos;
    while (this.pos < this.buf.length && this.buf[this.pos] !== 0) {
      this.pos += 1;
    }
    const text = this.buf.subarray(start, this.pos).toString("latin1");
    if (this.pos < this.buf.length) this.pos += 1; // skip NUL
    return text;
  }

  skipNudge(): void {
    const dx = this.readU8();
    const dy = this.readU8();
    if (dx === 128 && dy === 128) {
      this.advance(4); // 16-bit dx, dy
    }
  }

  skipRuler(): void {
    const nStops = this.readU8();
    this.advance(nStops * 3);
  }

  skipDimensionArray(): void {
    const count = this.readU8();
    let seen = 0;
    let highNibble = true;
    let currentByte = 0;
    while (seen < count) {
      let nibble: number;
      if (highNibble) {
        currentByte = this.readU8();
        nibble = (currentByte >> 4) & 0x0f;
      } else {
        nibble = currentByte & 0x0f;
      }
      highNibble = !highNibble;
      if (nibble === 0x0f) {
        seen += 1;
      }
    }
  }

  skipEqnPrefs(): void {
    this.readU8(); // options
    this.skipDimensionArray(); // sizes
    this.skipDimensionArray(); // spaces
    const styleCount = this.readU8();
    for (let i = 0; i < styleCount; i += 1) {
      const c = this.readU8();
      if (c !== 0) {
        this.readU8(); // charStyle
      }
    }
  }

  readObjectList(): string[] {
    if (this.depth >= MAX_MTEF_DEPTH) {
      throw new Error(`MTEF nesting depth exceeds limit (${MAX_MTEF_DEPTH})`);
    }
    this.depth += 1;
    try {
      const parts: string[] = [];
      while (!this.eof) {
        const tag = this.readU8();
        if (tag === TAG_END) break;
        const rendered = this.readRecord(tag);
        if (rendered !== null) parts.push(rendered);
      }
      return parts;
    } finally {
      this.depth -= 1;
    }
  }

  private renderTemplate(selector: number, variation: number, slots: string[]): string {
    const s = (idx: number) => slots[idx] ?? "";
    switch (selector) {
      case TM_ANGLE: {
        const left = (variation & 0x01) ? "\\langle " : ".";
        const right = (variation & 0x02) ? "\\rangle " : ".";
        return `\\left${left}${s(0)}\\right${right}`;
      }
      case TM_PAREN: {
        const left = (variation & 0x01) ? "(" : ".";
        const right = (variation & 0x02) ? ")" : ".";
        return `\\left${left}${s(0)}\\right${right}`;
      }
      case TM_BRACE: {
        const left = (variation & 0x01) ? "\\{" : ".";
        const right = (variation & 0x02) ? "\\}" : ".";
        return `\\left${left}${s(0)}\\right${right}`;
      }
      case TM_BRACK: {
        const left = (variation & 0x01) ? "[" : ".";
        const right = (variation & 0x02) ? "]" : ".";
        return `\\left${left}${s(0)}\\right${right}`;
      }
      case TM_BAR: {
        const left = (variation & 0x01) ? "|" : ".";
        const right = (variation & 0x02) ? "|" : ".";
        return `\\left${left}${s(0)}\\right${right}`;
      }
      case TM_DBAR: {
        const left = (variation & 0x01) ? "\\|" : ".";
        const right = (variation & 0x02) ? "\\|" : ".";
        return `\\left${left}${s(0)}\\right${right}`;
      }
      case TM_FLOOR: return `\\left\\lfloor ${s(0)}\\right\\rfloor `;
      case TM_CEILING: return `\\left\\lceil ${s(0)}\\right\\rceil `;
      case TM_LBLB: return `\\left[${s(0)}\\right[`;
      case TM_RBRB: return `\\left]${s(0)}\\right]`;
      case 10: { // tmROOT
        const radicand = s(0);
        const nth = (variation & 0x01) ? s(1) : "";
        return nth ? `\\sqrt[${nth}]{${radicand}}` : `\\sqrt{${radicand}}`;
      }
      case 11: { // tmFRACT
        const num = s(0);
        const den = s(1);
        if (variation & 0x02) return `{${num}}/{${den}}`; // slash fraction
        return `\\frac{${num}}{${den}}`;
      }
      case 12: return `\\underline{${s(0)}}`; // tmUBAR
      case 13: return `\\overline{${s(0)}}`; // tmOBAR
      case 14: { // tmARROW (top/bottom labeled arrow)
        const top = s(0);
        const bot = s(1);
        const isLeft = (variation & 0x02) !== 0 && (variation & 0x01) === 0;
        const cmd = isLeft ? "\\xleftarrow" : "\\xrightarrow";
        return bot ? `${cmd}[${bot}]{${top}}` : `${cmd}{${top}}`;
      }
      case 15: { // tmINTEG
        const countBits = variation & 0x03;
        const op = (variation & 0x04) ? "\\oint" : countBits === 2 ? "\\iint" : countBits === 3 ? "\\iiint" : "\\int";
        const body = s(0);
        const lower = s(1);
        const upper = s(2);
        return `${op}${lower ? `_{${lower}}` : ""}${upper ? `^{${upper}}` : ""}${body}`;
      }
      case 16: { // tmSUM
        const body = s(0);
        const lower = s(1);
        const upper = s(2);
        return `\\sum${lower ? `_{${lower}}` : ""}${upper ? `^{${upper}}` : ""}${body}`;
      }
      case 17: { // tmPROD
        const body = s(0);
        const lower = s(1);
        const upper = s(2);
        return `\\prod${lower ? `_{${lower}}` : ""}${upper ? `^{${upper}}` : ""}${body}`;
      }
      case 18: return `\\coprod${s(1) ? `_{${s(1)}}` : ""}${s(2) ? `^{${s(2)}}` : ""}${s(0)}`;
      case 19: return `\\bigcup${s(1) ? `_{${s(1)}}` : ""}${s(2) ? `^{${s(2)}}` : ""}${s(0)}`;
      case 20: return `\\bigcap${s(1) ? `_{${s(1)}}` : ""}${s(2) ? `^{${s(2)}}` : ""}${s(0)}`;
      case 21: case 22: {
        const body = s(0);
        const lower = s(1);
        const upper = s(2);
        const op = s(3) || "\\sum";
        return `${op}${lower ? `_{${lower}}` : ""}${upper ? `^{${upper}}` : ""}${body}`;
      }
      case 23: { // tmLIM
        const main = s(0);
        const lower = s(1);
        const upper = s(2);
        let out = main;
        if (lower) out = `\\underset{${lower}}{${out}}`;
        if (upper) out = `\\overset{${upper}}{${out}}`;
        return out;
      }
      case 24: { // tmHBRACE
        const isTop = (variation & 0x01) !== 0;
        return isTop ? `\\overbrace{${s(0)}}^{${s(1)}}` : `\\underbrace{${s(0)}}_{${s(1)}}`;
      }
      case 25: return `\\overline{${s(0)}}`;
      case 26: return `\\frac{${s(0)}}{${s(1)}}`;
      case 27: { // tmSUB
        const sub = s(0);
        return sub ? `_{${sub}}` : "";
      }
      case 28: { // tmSUP
        const sup = s(1) || s(0);
        return sup ? `^{${sup}}` : "";
      }
      case 29: { // tmSUBSUP
        const sub = s(0);
        const sup = s(1);
        return `${sub ? `_{${sub}}` : ""}${sup ? `^{${sup}}` : ""}`;
      }
      case 30: { // tmDIRAC
        const left = s(0);
        const right = s(1);
        if (left && right) return `\\langle ${left} | ${right} \\rangle `;
        if (left) return `\\langle ${left} |`;
        return `| ${right} \\rangle `;
      }
      case 31: { // tmVEC
        const isLeft = (variation & 0x02) !== 0 && (variation & 0x01) === 0;
        const isBoth = (variation & 0x03) === 0x03;
        const cmd = isBoth ? "\\overleftrightarrow" : isLeft ? "\\overleftarrow" : "\\overrightarrow";
        return `${cmd}{${s(0)}}`;
      }
      case 32: return `\\widetilde{${s(0)}}`;
      case 33: return `\\widehat{${s(0)}}`;
      case 34: return `\\overset{\\frown}{${s(0)}}`;
      case 35: return s(0);
      case 36: return `\\cancel{${s(0)}}`;
      case 37: return `\\boxed{${s(0)}}`;
      default:
        throw new Error(`Unsupported MTEF template selector ${selector}`);
    }
  }

  private readRecord(tag: number): string | null {
    // MTEF v5 spec: record tags >= 100 are "future" extension records
    // consisting of an unsigned-int byte length followed by that many payload bytes.
    if (tag >= 100) {
      const length = this.readUnsignedInt();
      if (this.pos + length > this.buf.length) {
        throw new Error(`MTEF future record (tag ${tag}) length ${length} exceeds stream bounds`);
      }
      this.pos += length;
      return null;
    }
    switch (tag) {
      case TAG_LINE: {
        const options = this.readU8();
        if (options & OPT_NUDGE) this.skipNudge();
        if (options & OPT_LINE_LSPACE) this.readI16();
        if (options & OPT_LP_RULER) this.skipRuler();
        if (options & OPT_LINE_NULL) return "";
        return this.readObjectList().join("");
      }
      case TAG_CHAR: {
        const options = this.readU8();
        if (options & OPT_NUDGE) this.skipNudge();
        const typeface = this.readSignedInt();
        let mtcode: number | undefined;
        if (!(options & OPT_CHAR_ENC_NO_MTCODE)) {
          mtcode = this.readU16();
        }
        let encChar: number | undefined;
        if (options & OPT_CHAR_ENC_CHAR_8) {
          encChar = this.readU8();
        }
        if (options & OPT_CHAR_ENC_CHAR_16) {
          encChar = this.readU16();
        }
        const embells: number[] = [];
        if (options & OPT_CHAR_EMBELL) {
          while (!this.eof) {
            const subTag = this.readU8();
            if (subTag === TAG_END) break;
            if (subTag === TAG_EMBELL) {
              const eOpts = this.readU8();
              if (eOpts & OPT_NUDGE) this.skipNudge();
              embells.push(this.readU8());
            } else {
              this.readRecord(subTag);
            }
          }
        }
        const code = mtcode ?? encChar;
        if (code === undefined) return "";
        let rendered = mtcodeToLatex(code);
        // fnTEXT = 1, fnFUNCTION = 2; keep plain ASCII letters clean
        if (typeface === 1 && /^[A-Za-z]$/.test(rendered)) {
          rendered = `\\mathrm{${rendered}}`;
        }
        return embells.length > 0 ? applyEmbellishments(rendered, embells) : rendered;
      }
      case TAG_TMPL: {
        const options = this.readU8();
        if (options & OPT_NUDGE) this.skipNudge();
        const selector = this.readU8();
        const varLow = this.readU8();
        const variation = (varLow & 0x80) ? ((varLow & 0x7f) | (this.readU8() << 8)) : varLow;
        this.readU8(); // tmpl_options
        const slots = this.readObjectList();
        return this.renderTemplate(selector, variation, slots);
      }
      case TAG_PILE: {
        const options = this.readU8();
        if (options & OPT_NUDGE) this.skipNudge();
        this.readU8(); // halign
        this.readU8(); // valign
        if (options & OPT_LP_RULER) this.skipRuler();
        const lines = this.readObjectList().filter((line) => line.length > 0);
        if (lines.length === 0) return "";
        if (lines.length === 1) return lines[0]!;
        return `\\begin{aligned}${lines.join("\\\\")}\\end{aligned}`;
      }
      case TAG_MATRIX: {
        const options = this.readU8();
        if (options & OPT_NUDGE) this.skipNudge();
        this.readU8(); // valign
        this.readU8(); // h_just
        this.readU8(); // v_just
        const rows = this.readU8();
        const cols = this.readU8();
        if (rows === 0 || cols === 0 || rows * cols > MAX_MTEF_MATRIX_CELLS) {
          throw new Error(`Invalid MTEF matrix dimensions ${rows}x${cols}`);
        }
        this.advance(Math.ceil((rows + 1) / 4));
        this.advance(Math.ceil((cols + 1) / 4));
        const cells = this.readObjectList();
        const matrixRows: string[] = [];
        for (let r = 0; r < rows; r += 1) {
          const rowCells: string[] = [];
          for (let c = 0; c < cols; c += 1) {
            rowCells.push(cells[r * cols + c] ?? "");
          }
          matrixRows.push(rowCells.join(" & "));
        }
        return `\\begin{matrix}${matrixRows.join(" \\\\ ")}\\end{matrix}`;
      }
      case TAG_EMBELL: {
        const options = this.readU8();
        if (options & OPT_NUDGE) this.skipNudge();
        this.readU8();
        return null;
      }
      case TAG_RULER: {
        this.skipRuler();
        return null;
      }
      case TAG_FONT_STYLE_DEF: {
        this.readUnsignedInt();
        this.readU8();
        return null;
      }
      case TAG_SIZE: {
        const lsize = this.readU8();
        if (lsize === 101) {
          this.readI16();
        } else if (lsize === 100) {
          this.readU8();
          this.readI16();
        } else {
          this.readU8();
        }
        return null;
      }
      case TAG_FULL:
      case TAG_SUB:
      case TAG_SUB2:
      case TAG_SYM:
      case TAG_SUBSYM:
        return null;
      case TAG_COLOR: {
        this.readUnsignedInt();
        return null;
      }
      case TAG_COLOR_DEF: {
        const options = this.readU8();
        const components = (options & OPT_COLOR_CMYK) ? 4 : 3;
        this.advance(components * 2);
        if (options & OPT_COLOR_NAME) this.readNullString();
        return null;
      }
      case TAG_FONT_DEF: {
        this.readUnsignedInt();
        this.readNullString();
        return null;
      }
      case TAG_EQN_PREFS: {
        this.skipEqnPrefs();
        return null;
      }
      case TAG_ENCODING_DEF: {
        this.readNullString();
        return null;
      }
      default:
        throw new Error(`Unsupported MTEF record tag ${tag}`);
    }
  }
}

function cleanupLatexSpacing(raw: string): string {
  // Collapse adjacent \mathrm{...}\mathrm{...} into a single \mathrm{...} without touching preceding tokens or commands
  let out = raw.replace(/(?:\\mathrm\{[A-Za-z0-9]+\}){2,}/g, (match) => {
    const merged = match.replace(/\\mathrm\{([A-Za-z0-9]+)\}/g, "$1");
    return `\\mathrm{${merged}}`;
  });
  // Merge consecutive \text{...}\text{...} (including 3+ runs)
  out = out.replace(/(?:\\text\{[^{}]+\}){2,}/g, (match) => {
    const merged = match.replace(/\\text\{([^{}]+)\}/g, "$1");
    return `\\text{${merged}}`;
  });
  // Normalize excessive whitespace while preserving command separation
  out = out.replace(/[ \t]{2,}/g, " ").trim();
  return out;
}

/**
 * Parses a MathType MTEF v5 byte payload (starting at the MTEF version byte 0x05)
 * into a clean LaTeX string.
 */
export function mtefV5ToLatex(mtefPayload: Buffer): string {
  if (mtefPayload.length < 7) {
    throw new Error("MTEF stream too short");
  }
  const version = mtefPayload[0]!;
  if (version !== 5) {
    throw new Error(`Unsupported MTEF version ${version}`);
  }
  const reader = new MtefReader(mtefPayload);
  reader.readU8(); // mtefVer
  reader.readU8(); // platform
  reader.readU8(); // product
  reader.readU8(); // productVer
  reader.readU8(); // productSubver
  reader.readNullString(); // applicationKey (e.g. "DSMT6")
  reader.readU8(); // equationOptions (0=block, 1=inline)

  const parts = reader.readObjectList();
  const latex = cleanupLatexSpacing(parts.join(""));
  if (!latex) {
    throw new Error("Empty MathType MTEF equation");
  }
  return latex;
}

/**
 * Extracts and converts a MathType OLE2 binary (`word/embeddings/oleObject*.bin`)
 * into a LaTeX string. Returns null if the OLE2 binary does not contain an
 * "Equation Native" stream. Throws if the stream exists but cannot be parsed.
 */
export function mathTypeOleToLatex(oleBuffer: Buffer): string | null {
  const eqNative = readOle2Stream(oleBuffer, "Equation Native");
  if (!eqNative || eqNative.length < 16) return null;
  const headerSize = eqNative.readUInt16LE(0);
  if (headerSize < 16 || headerSize >= eqNative.length) {
    throw new Error(`Invalid Equation Native header size ${headerSize}`);
  }
  return mtefV5ToLatex(eqNative.subarray(headerSize));
}
