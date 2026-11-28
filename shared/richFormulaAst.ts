import { tokenizeFormulaText, type FormulaToken } from "./formulaProtocol.js";

export type RichInlineNode =
  | { type: "text"; value: string }
  | { type: "newline" }
  | { type: "code"; value: string }
  | { type: "math"; value: string; display: boolean; raw: string }
  | { type: "math-pending"; value: string; display: boolean; raw: string }
  | { type: "strong"; children: RichInlineNode[] }
  | { type: "em"; children: RichInlineNode[] }
  | { type: "del"; children: RichInlineNode[] }
  | { type: "link"; href: string; children: RichInlineNode[] };

export type RichBlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4; children: RichInlineNode[] }
  | { type: "paragraph"; children: RichInlineNode[] }
  | { type: "math-block"; value: string; raw: string; pending?: boolean }
  | { type: "code-block"; value: string; lang?: string }
  | { type: "blockquote"; children: RichBlockNode[] }
  | { type: "list"; ordered: boolean; start: number; items: RichInlineNode[][] }
  | {
      type: "table";
      headers: RichInlineNode[][];
      alignments: Array<"left" | "center" | "right" | null>;
      rows: RichInlineNode[][][];
    }
  | { type: "hr" };

export interface RichFormulaAstOptions {
  streaming?: boolean;
}

const TOKEN_OPEN = "\uE800";
const TOKEN_CLOSE = "\uE801";
const MASK_RE = /\uE800(\d+)\uE801/g;
const SAFE_URL_RE = /^(?:https?:\/\/|\/(?!\/)|#)/i;

interface MaskStore {
  tokens: FormulaToken[];
}

function maskProtectedTokens(input: string, streaming: boolean): { masked: string; store: MaskStore } {
  const rawTokens = tokenizeFormulaText(input, { streaming });
  const tokens: FormulaToken[] = [];
  let masked = "";

  for (const tok of rawTokens) {
    if (tok.type === "text") {
      masked += tok.value;
    } else {
      const idx = tokens.push(tok) - 1;
      const placeholder = `${TOKEN_OPEN}${idx}${TOKEN_CLOSE}`;
      if ((tok.type === "code" && tok.fenced) || ((tok.type === "math" || tok.type === "math-pending") && tok.display)) {
        // Ensure block-level tokens occupy clean line boundaries if adjacent to prose
        const needLeadingNl = masked.length > 0 && !masked.endsWith("\n");
        masked += `${needLeadingNl ? "\n" : ""}${placeholder}\n`;
      } else {
        masked += placeholder;
      }
    }
  }

  return { masked, store: { tokens } };
}

function expandMaskedText(text: string, store: MaskStore): RichInlineNode[] {
  if (!text) return [];
  const out: RichInlineNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(MASK_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      out.push({ type: "text", value: text.slice(lastIndex, idx) });
    }
    const tokenIdx = Number(match[1]);
    const tok = store.tokens[tokenIdx];
    if (tok) {
      if (tok.type === "code") {
        out.push({ type: "code", value: tok.value });
      } else if (tok.type === "math") {
        out.push({ type: "math", value: tok.value, display: tok.display, raw: tok.raw });
      } else if (tok.type === "math-pending") {
        out.push({ type: "math-pending", value: tok.value, display: tok.display, raw: tok.raw });
      } else {
        out.push({ type: "text", value: tok.value });
      }
    }
    lastIndex = idx + match[0].length;
  }

  if (lastIndex < text.length) {
    out.push({ type: "text", value: text.slice(lastIndex) });
  }
  return out;
}

/**
 * Parses inline Markdown on formula/code-masked text.
 * Because formulas and code spans are already replaced by atomic PUA tokens,
 * `_`, `*`, `\\`, `|`, and `<>` inside formulas can NEVER collide with Markdown.
 * Outside formulas, word-internal `_` (e.g. `snake_case_id`) is intentionally
 * left untouched to prevent mangling identifiers and unformatted physics subscripts.
 */
export function parseRichInline(maskedLine: string, store: MaskStore, depth = 0): RichInlineNode[] {
  if (!maskedLine) return [];
  if (depth > 6) return expandMaskedText(maskedLine, store);

  const nodes: RichInlineNode[] = [];
  // Combined non-greedy inline patterns:
  // 1) **strong**
  // 2) ~~del~~
  // 3) [label](url)
  // 4) *em* (not adjacent to spaces at boundary)
  // 5) _em_ (ONLY when bounded by non-word chars so `snake_case_id` is never italicized)
  // 6) explicit newline
  const inlinePattern = /(\*\*(?=\S)(.+?)(?<=\S)\*\*|~~(?=\S)(.+?)(?<=\S)~~|\[([^\]\n]+)\]\(([^)\s]+)\)|(?<!\*)\*(?=\S)(?!\*)([^*\n]+?)(?<=\S)\*(?!\*)|(?<![A-Za-z0-9_])_(?=\S)([^_\n]+?)(?<=\S)_(?![A-Za-z0-9_])|\n)/g;

  let cursor = 0;
  for (const match of maskedLine.matchAll(inlinePattern)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;

    if (start > cursor) {
      nodes.push(...expandMaskedText(maskedLine.slice(cursor, start), store));
    }

    const full = match[0];
    if (full === "\n") {
      nodes.push({ type: "newline" });
    } else if (match[2] !== undefined) {
      nodes.push({ type: "strong", children: parseRichInline(match[2], store, depth + 1) });
    } else if (match[3] !== undefined) {
      nodes.push({ type: "del", children: parseRichInline(match[3], store, depth + 1) });
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const href = match[5].trim();
      if (SAFE_URL_RE.test(href)) {
        nodes.push({ type: "link", href, children: parseRichInline(match[4], store, depth + 1) });
      } else {
        nodes.push(...expandMaskedText(full, store));
      }
    } else if (match[6] !== undefined) {
      nodes.push({ type: "em", children: parseRichInline(match[6], store, depth + 1) });
    } else if (match[7] !== undefined) {
      nodes.push({ type: "em", children: parseRichInline(match[7], store, depth + 1) });
    }

    cursor = start + full.length;
  }

  if (cursor < maskedLine.length) {
    nodes.push(...expandMaskedText(maskedLine.slice(cursor), store));
  }
  return nodes;
}

function splitTableCells(maskedRow: string): string[] {
  let row = maskedRow.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < row.length; i += 1) {
    const ch = row[i]!;
    if (ch === "\\" && row[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(separatorLine: string): Array<"left" | "center" | "right" | null> | null {
  const trimmed = separatorLine.trim();
  if (!trimmed.includes("|") && !/^:?-+:?$/.test(trimmed)) return null;
  const rawCells = splitTableCells(trimmed);
  if (rawCells.length === 0) return null;
  const alignments: Array<"left" | "center" | "right" | null> = [];
  for (const cell of rawCells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return alignments;
}

function isStandaloneTokenLine(line: string): number | null {
  const m = /^\s*\uE800(\d+)\uE801\s*$/.exec(line);
  return m ? Number(m[1]) : null;
}

function isSpecialBlockStarter(lines: string[], idx: number, store: MaskStore): boolean {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  const standaloneIdx = isStandaloneTokenLine(line);
  if (standaloneIdx !== null) {
    const tok = store.tokens[standaloneIdx];
    if (tok && ((tok.type === "code" && tok.fenced) || ((tok.type === "math" || tok.type === "math-pending") && tok.display))) {
      return true;
    }
  }
  if (/^#{1,4}\s+/.test(trimmed)) return true;
  if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^[-*+]\s+/.test(trimmed)) return true;
  if (/^\d+\.\s+/.test(trimmed)) return true;
  if (trimmed.includes("|") && idx + 1 < lines.length && parseTableAlignments(lines[idx + 1]!) !== null) {
    return true;
  }
  return false;
}

function parseMaskedBlocks(masked: string, store: MaskStore): RichBlockNode[] {
  const lines = masked.replace(/\r\n/g, "\n").split("\n");
  const blocks: RichBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Standalone fenced code or display math block
    const standaloneIdx = isStandaloneTokenLine(line);
    if (standaloneIdx !== null) {
      const tok = store.tokens[standaloneIdx];
      if (tok?.type === "code" && tok.fenced) {
        blocks.push({ type: "code-block", value: tok.value, lang: tok.lang });
        i += 1;
        continue;
      }
      if (tok && (tok.type === "math" || tok.type === "math-pending") && tok.display) {
        blocks.push({
          type: "math-block",
          value: tok.value,
          raw: tok.raw,
          pending: tok.type === "math-pending"
        });
        i += 1;
        continue;
      }
    }

    // 2. Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // 3. Heading `#` .. `####`
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4;
      blocks.push({
        type: "heading",
        level,
        children: parseRichInline(headingMatch[2]!.trim(), store)
      });
      i += 1;
      continue;
    }

    // 4. GFM Table (formula-aware because `|` inside `$|x|$` is already masked!)
    if (trimmed.includes("|") && i + 1 < lines.length) {
      const alignments = parseTableAlignments(lines[i + 1]!);
      if (alignments) {
        const headerCells = splitTableCells(trimmed);
        const colCount = Math.max(headerCells.length, alignments.length);
        const headers: RichInlineNode[][] = [];
        for (let c = 0; c < colCount; c += 1) {
          headers.push(parseRichInline(headerCells[c] ?? "", store));
        }
        i += 2;
        const rows: RichInlineNode[][][] = [];
        while (i < lines.length) {
          const rowTrimmed = lines[i]!.trim();
          if (!rowTrimmed || !rowTrimmed.includes("|")) break;
          if (isStandaloneTokenLine(lines[i]!) !== null) break;
          const cells = splitTableCells(rowTrimmed);
          const rowNodes: RichInlineNode[][] = [];
          for (let c = 0; c < colCount; c += 1) {
            rowNodes.push(parseRichInline(cells[c] ?? "", store));
          }
          rows.push(rowNodes);
          i += 1;
        }
        blocks.push({ type: "table", headers, alignments, rows });
        continue;
      }
    }

    // 5. Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        type: "blockquote",
        children: parseMaskedBlocks(quoteLines.join("\n"), store)
      });
      continue;
    }

    // 6. Unordered or Ordered List
    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    const olMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const start = olMatch ? Number(olMatch[1]) : 1;
      const items: RichInlineNode[][] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const itemMatch = ordered ? /^\d+\.\s+(.+)$/.exec(cur) : /^[-*+]\s+(.+)$/.exec(cur);
        if (!itemMatch) break;
        items.push(parseRichInline(itemMatch[1]!, store));
        i += 1;
      }
      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    // 7. Paragraph (accumulate lines until blank line or next special block)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isSpecialBlockStarter(lines, i, store)) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    blocks.push({
      type: "paragraph",
      children: parseRichInline(paraLines.join("\n"), store)
    });
  }

  return blocks;
}

/**
 * Formula-first safe Markdown + LaTeX AST parser.
 * Guarantees 100% immunity to `_`, `*`, `\\`, `|`, and `<>` conflicts between Markdown and LaTeX.
 */
export function parseRichFormulaAst(
  input: string,
  options?: RichFormulaAstOptions
): RichBlockNode[] {
  if (!input) return [];
  const { masked, store } = maskProtectedTokens(input, Boolean(options?.streaming));
  return parseMaskedBlocks(masked, store);
}
