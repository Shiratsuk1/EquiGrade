export const SAFE_LATEX_BACKSLASH_TOKEN = "[[LATEX_BS]]";

export const SAFE_LATEX_PROTOCOL_INSTRUCTION =
  "【公式JSON】用标准LaTeX，字符串双反斜杠转义（JSON 的反斜杠转义由本地程序负责兜底，免纠结）。正文行内$...$、独立$$...$$；纯公式字段（expression/latex/expected等）免包$。";

export type FormulaTextBlock =
  | { type: "text"; value: string }
  | { type: "math"; value: string; display: boolean };

export type FormulaToken =
  | { type: "text"; value: string }
  | { type: "code"; value: string; raw: string; fenced: boolean; lang?: string }
  | { type: "math"; value: string; display: boolean; raw: string }
  | { type: "math-pending"; value: string; display: boolean; raw: string };

export interface FormulaSplitOptions {
  /**
   * When true, an unclosed math delimiter near the trailing end of the text
   * is emitted as `math-pending` so streaming UIs can render it softly without
   * flashing fallback error boxes or breaking earlier closed formulas.
   */
  streaming?: boolean;
}

function isEscaped(value: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function isLineStart(value: string, index: number): boolean {
  if (index === 0) return true;
  let cursor = index - 1;
  let spaces = 0;
  while (cursor >= 0 && (value[cursor] === " " || value[cursor] === "\t") && spaces < 4) {
    cursor -= 1;
    spaces += 1;
  }
  return cursor < 0 || value[cursor] === "\n";
}

function matchFencedCodeBlock(
  value: string,
  start: number
): { value: string; raw: string; lang?: string; end: number } | null {
  if (!isLineStart(value, start)) return null;
  const fenceChar = value[start];
  if (fenceChar !== "`" && fenceChar !== "~") return null;

  let fenceLen = 0;
  while (value[start + fenceLen] === fenceChar) fenceLen += 1;
  if (fenceLen < 3) return null;

  const lineEnd = value.indexOf("\n", start + fenceLen);
  const infoEnd = lineEnd === -1 ? value.length : lineEnd;
  const infoStr = value.slice(start + fenceLen, infoEnd).trim();
  // CommonMark: backtick fence info string cannot contain backticks
  if (fenceChar === "`" && infoStr.includes("`")) return null;

  const lang = infoStr ? infoStr.split(/\s+/)[0] : undefined;
  if (lineEnd === -1) {
    return {
      value: "",
      raw: value.slice(start),
      lang,
      end: value.length
    };
  }

  const bodyStart = lineEnd + 1;
  let scan = bodyStart;
  while (scan < value.length) {
    const nextNl = value.indexOf("\n", scan);
    const curLineEnd = nextNl === -1 ? value.length : nextNl;
    const rawLine = value.slice(scan, curLineEnd).replace(/\r$/, "");
    const trimmedStart = rawLine.replace(/^ {0,3}/, "");
    if (
      trimmedStart.startsWith(fenceChar.repeat(fenceLen))
      && new RegExp(`^${fenceChar === "`" ? "`" : "~"}{${fenceLen},}[ \\t]*$`).test(trimmedStart)
    ) {
      const end = nextNl === -1 ? value.length : nextNl + 1;
      return {
        value: value.slice(bodyStart, scan).replace(/\r?\n$/, ""),
        raw: value.slice(start, end),
        lang,
        end
      };
    }
    if (nextNl === -1) break;
    scan = nextNl + 1;
  }

  // Unclosed fenced code block extends to EOF (protects streaming code from math parsing)
  return {
    value: value.slice(bodyStart),
    raw: value.slice(start),
    lang,
    end: value.length
  };
}

function matchInlineCodeSpan(
  value: string,
  start: number
): { value: string; raw: string; end: number } | null {
  if (value[start] !== "`") return null;
  let tickLen = 0;
  while (value[start + tickLen] === "`") tickLen += 1;

  let scan = start + tickLen;
  while (scan < value.length) {
    if (value[scan] === "`") {
      let closeLen = 0;
      while (value[scan + closeLen] === "`") closeLen += 1;
      if (closeLen === tickLen) {
        const end = scan + closeLen;
        let inner = value.slice(start + tickLen, scan);
        if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim().length > 0) {
          inner = inner.slice(1, -1);
        }
        return {
          value: inner,
          raw: value.slice(start, end),
          end
        };
      }
      scan += closeLen;
      continue;
    }
    scan += 1;
  }
  return null;
}

function findBlockDelimiterClose(value: string, start: number, close: string): number {
  for (let cursor = start; cursor < value.length; cursor += 1) {
    if (value.startsWith(close, cursor) && !isEscaped(value, cursor)) {
      return cursor;
    }
  }
  return -1;
}

function findInlineParenClose(value: string, start: number): number {
  for (let cursor = start; cursor < value.length; cursor += 1) {
    if (value[cursor] === "\n" && value[cursor + 1] === "\n") return -1;
    if (value.startsWith("\\)", cursor) && !isEscaped(value, cursor)) {
      return cursor;
    }
  }
  return -1;
}

function stripBalancedLatexGroups(text: string): string {
  let out = "";
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length) {
      if (depth === 0) out += ch + text[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

function looksLikeCurrencyOrProseBridge(inner: string): boolean {
  const trimmed = inner.trim();
  if (!trimmed) return true;
  const outsideGroups = stripBalancedLatexGroups(trimmed);
  const cjkCharsOutside = outsideGroups.match(/[\u3400-\u9fff\u3040-\u30ff]/g) ?? [];
  const hasExplicitLatex = /\\[A-Za-z]+/.test(trimmed);

  // Even when a truncated formula starts with `\frac{...` (e.g. `未得 $\frac{5v_0^2}{49\mu…）；(2) 得 2/4 分... $v_2$`),
  // an ellipsis/sentence break followed by prose outside `{...}` proves the opener was never closed.
  if (/[…；。！？]/.test(outsideGroups) && cjkCharsOutside.length >= 2) {
    return true;
  }
  if (cjkCharsOutside.length >= 6) {
    return true;
  }

  if (hasExplicitLatex) return false;

  const hasCjkOutside = cjkCharsOutside.length > 0;
  const hasMathSignal = /[=^_<>]/.test(outsideGroups);

  // e.g. "100 美元，", "10 元和 ", "5.50 ~ ", "10.00 到 "
  if (/^\d+(?:,\d{3})*(?:\.\d+)?\s*(?:美元|美金|元|块|万|亿|USD|EUR|GBP|HKD|RMB|dollars?|cents?)/i.test(trimmed)) {
    return true;
  }
  if (/^\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[~～—–-]\s*|\s+(?:to|and|or|至|到|和|与)\s+)$/i.test(trimmed)) {
    return true;
  }
  if (hasCjkOutside && !hasMathSignal) {
    return true;
  }
  if (/[，。；：、！？]\s*$/.test(outsideGroups) && !hasMathSignal) {
    return true;
  }
  return false;
}

function findInlineDollarClose(value: string, contentStart: number): number {
  const afterOpen = value[contentStart];
  // Inline `$ ...` starting with whitespace is not a valid math opener
  if (afterOpen === undefined || /[ \t\r\n]/.test(afterOpen)) {
    return -1;
  }

  for (let cursor = contentStart; cursor < value.length; cursor += 1) {
    const ch = value[cursor]!;
    if (ch === "\n") return -1;

    if (ch === "$" && !isEscaped(value, cursor)) {
      // Hitting `$$` inside an inline `$` scan means the inline `$` was unclosed
      if (value.startsWith("$$", cursor)) return -1;

      const beforeClose = value[cursor - 1] ?? "";
      const afterClose = value[cursor + 1] ?? "";

      // Pandoc / KaTeX currency guard:
      // 1) closing `$` cannot be preceded by whitespace (`$10 与 $20`)
      // 2) closing `$` cannot be followed by a digit (`$5.50~$12.80`, `$10-$20`)
      if (/[ \t]/.test(beforeClose) || /[0-9]/.test(afterClose)) {
        return -1;
      }

      const candidate = value.slice(contentStart, cursor);
      if (looksLikeCurrencyOrProseBridge(candidate)) {
        return -1;
      }
      return cursor;
    }
  }
  return -1;
}

function shouldEmitStreamingInlinePending(tail: string): boolean {
  if (!tail) return true;
  if (tail.includes("\n")) return false;
  // Don't hijack obvious finished currency phrases like "$100 美元" or "$5.50 ~ "
  if (looksLikeCurrencyOrProseBridge(tail)) return false;
  // If tail contains whitespace + multiple prose words without any LaTeX/math cues, keep as text
  if (/\s/.test(tail) && !/[\\^_=+\-*/<>()[\]{}]/.test(tail) && /[\u3400-\u9fff]{2,}|[A-Za-z]{4,}\s+[A-Za-z]{4,}/.test(tail)) {
    return false;
  }
  return true;
}

function pushTextToken(tokens: FormulaToken[], text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === "text") {
    last.value += text;
  } else {
    tokens.push({ type: "text", value: text });
  }
}

/**
 * Full-fidelity lexical tokenizer for mixed prose, code, and LaTeX math.
 * - Isolates fenced & inline code blocks first so `$` inside code is never parsed as math.
 * - Protects currency (`$10`, `$5.50 ~ $12.80`, `价格 $100 美元`) from false pairing.
 * - Never aborts the rest of the string on an unmatched `$`; retains only the stray delimiter
 *   as literal text and continues scanning subsequent valid formulas.
 * - Supports `streaming: true` for smooth handling of unclosed trailing delimiters.
 */
export function tokenizeFormulaText(value: string, options?: FormulaSplitOptions): FormulaToken[] {
  if (!value) return [{ type: "text", value: "" }];
  const streaming = Boolean(options?.streaming);
  const tokens: FormulaToken[] = [];
  let cursor = 0;

  while (cursor < value.length) {
    const ch = value[cursor]!;

    // 1. Fenced code block (``` or ~~~ at line start)
    if ((ch === "`" || ch === "~") && isLineStart(value, cursor)) {
      const fenced = matchFencedCodeBlock(value, cursor);
      if (fenced) {
        tokens.push({
          type: "code",
          value: fenced.value,
          raw: fenced.raw,
          fenced: true,
          lang: fenced.lang
        });
        cursor = fenced.end;
        continue;
      }
    }

    // 2. Inline code span (`...`)
    if (ch === "`") {
      const codeSpan = matchInlineCodeSpan(value, cursor);
      if (codeSpan) {
        tokens.push({
          type: "code",
          value: codeSpan.value,
          raw: codeSpan.raw,
          fenced: false
        });
        cursor = codeSpan.end;
        continue;
      }
      // Unclosed backtick run -> consume literally so it doesn't loop
      let tickEnd = cursor;
      while (value[tickEnd] === "`") tickEnd += 1;
      pushTextToken(tokens, value.slice(cursor, tickEnd));
      cursor = tickEnd;
      continue;
    }

    // 3. Display math `$$...$$`
    if (value.startsWith("$$", cursor) && !isEscaped(value, cursor)) {
      const contentStart = cursor + 2;
      const closeIndex = findBlockDelimiterClose(value, contentStart, "$$");
      if (closeIndex >= 0) {
        const inner = value.slice(contentStart, closeIndex);
        const raw = value.slice(cursor, closeIndex + 2);
        if (inner.trim().length > 0) {
          tokens.push({ type: "math", value: inner, display: true, raw });
        } else {
          pushTextToken(tokens, raw);
        }
        cursor = closeIndex + 2;
        continue;
      }
      if (streaming) {
        tokens.push({
          type: "math-pending",
          value: value.slice(contentStart),
          display: true,
          raw: value.slice(cursor)
        });
        cursor = value.length;
        break;
      }
      pushTextToken(tokens, "$$");
      cursor += 2;
      continue;
    }

    // 4. Display math `\[...\]`
    if (value.startsWith("\\[", cursor) && !isEscaped(value, cursor)) {
      const contentStart = cursor + 2;
      const closeIndex = findBlockDelimiterClose(value, contentStart, "\\]");
      if (closeIndex >= 0) {
        const inner = value.slice(contentStart, closeIndex);
        const raw = value.slice(cursor, closeIndex + 2);
        if (inner.trim().length > 0) {
          tokens.push({ type: "math", value: inner, display: true, raw });
        } else {
          pushTextToken(tokens, raw);
        }
        cursor = closeIndex + 2;
        continue;
      }
      if (streaming) {
        tokens.push({
          type: "math-pending",
          value: value.slice(contentStart),
          display: true,
          raw: value.slice(cursor)
        });
        cursor = value.length;
        break;
      }
      pushTextToken(tokens, "\\[");
      cursor += 2;
      continue;
    }

    // 5. Inline math `\(...\)`
    if (value.startsWith("\\(", cursor) && !isEscaped(value, cursor)) {
      const contentStart = cursor + 2;
      const closeIndex = findInlineParenClose(value, contentStart);
      if (closeIndex >= 0) {
        const inner = value.slice(contentStart, closeIndex);
        const raw = value.slice(cursor, closeIndex + 2);
        if (inner.trim().length > 0) {
          tokens.push({ type: "math", value: inner, display: false, raw });
        } else {
          pushTextToken(tokens, raw);
        }
        cursor = closeIndex + 2;
        continue;
      }
      const tail = value.slice(contentStart);
      if (streaming && !tail.includes("\n\n")) {
        tokens.push({
          type: "math-pending",
          value: tail,
          display: false,
          raw: value.slice(cursor)
        });
        cursor = value.length;
        break;
      }
      pushTextToken(tokens, "\\(");
      cursor += 2;
      continue;
    }

    // 6. Inline math `$...$`
    if (ch === "$" && !isEscaped(value, cursor)) {
      const contentStart = cursor + 1;
      const closeIndex = findInlineDollarClose(value, contentStart);
      if (closeIndex >= 0) {
        const inner = value.slice(contentStart, closeIndex);
        const raw = value.slice(cursor, closeIndex + 1);
        if (inner.trim().length > 0) {
          tokens.push({ type: "math", value: inner, display: false, raw });
        } else {
          pushTextToken(tokens, raw);
        }
        cursor = closeIndex + 1;
        continue;
      }
      const tail = value.slice(contentStart);
      if (streaming && !value.slice(contentStart).includes("$") && shouldEmitStreamingInlinePending(tail)) {
        tokens.push({
          type: "math-pending",
          value: tail,
          display: false,
          raw: value.slice(cursor)
        });
        cursor = value.length;
        break;
      }
      pushTextToken(tokens, "$");
      cursor += 1;
      continue;
    }

    pushTextToken(tokens, ch);
    cursor += 1;
  }

  return tokens.length ? tokens : [{ type: "text", value }];
}

export function splitFormulaTextBlocks(value: string, options?: FormulaSplitOptions): FormulaTextBlock[] {
  const tokens = tokenizeFormulaText(value, options);
  const blocks: FormulaTextBlock[] = [];
  for (const token of tokens) {
    if (token.type === "math") {
      blocks.push({ type: "math", value: token.value, display: token.display });
    } else {
      const textValue = token.type === "text" ? token.value : token.raw;
      const last = blocks[blocks.length - 1];
      if (last && last.type === "text") {
        last.value += textValue;
      } else {
        blocks.push({ type: "text", value: textValue });
      }
    }
  }
  return blocks.length ? blocks : [{ type: "text", value }];
}

export function decodeSafeLatexTokens<T>(value: T): T {
  if (typeof value === "string") {
    return value.replaceAll(SAFE_LATEX_BACKSLASH_TOKEN, "\\") as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => decodeSafeLatexTokens(item)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([key, item]) => [key, decodeSafeLatexTokens(item)])
    ) as T;
  }
  return value;
}

/**
 * Single source of truth for LaTeX commands whose leading letter collides with
 * JSON string control escapes (`\b`, `\f`, `\n`, `\r`, `\t`).
 */
const B_ESCAPE_SUFFIXES = [
  "backsim", "backsimeq", "bar", "because", "begin", "beta", "between",
  "bfseries", "bf", "bgroup", "bigcirc", "bigcap", "bigcup", "biggl", "biggm",
  "biggr", "bigg", "bigl", "bigm", "bigr", "big", "bigoplus", "bigotimes",
  "bigsqcup", "biguplus", "bigvee", "bigwedge", "binom", "blacklozenge",
  "blacksquare", "blacktriangledown", "blacktriangle", "bmod", "boldsymbol",
  "bm", "bot", "bowtie", "boxed", "boxplus", "boxtimes", "braket", "bra",
  "breve", "bullet"
].map((cmd) => cmd.slice(1));

const F_ESCAPE_SUFFIXES = [
  "flat", "footnotesize", "forall", "frac", "frown"
].map((cmd) => cmd.slice(1));

const N_ESCAPE_SUFFIXES = [
  "nabla", "natural", "neg", "neq", "newline", "nexists", "ngeq", "ngtr",
  "nLeftarrow", "nleftarrow", "nleq", "nless", "nmid", "notin", "nparallel",
  "nprec", "nRightarrow", "nrightarrow", "nshortmid", "nshortparallel",
  "nsim", "nsubseteq", "nsupseteq", "ntriangleleft", "ntriangleright",
  "nvdash", "nwarrow", "ne", "ni", "nu"
].map((cmd) => cmd.slice(1));

const R_ESCAPE_SUFFIXES = [
  "rangle", "rbrace", "rbrack", "rceil", "rfloor", "rgroup", "rhd", "rho",
  "rightarrowtail", "rightarrow", "Rightarrow", "rightharpoondown",
  "rightharpoonup", "rightleftarrows", "rightleftharpoons", "rightrightarrows",
  "rightsquigarrow", "right", "risingdotseq", "rm", "rvert", "rVert"
].map((cmd) => cmd.slice(1));

const T_ESCAPE_SUFFIXES = [
  "tanh", "tan", "tau", "tbinom", "textbf", "textcircled", "textit",
  "textnormal", "textrm", "textsf", "textstyle", "texttt", "textup", "text",
  "tfrac", "therefore", "theta", "thickapprox", "thicksim", "tilde", "times",
  "tiny", "top", "to", "triangledown", "triangleleft", "triangleq",
  "triangleright", "triangle", "twoheadleftarrow", "twoheadrightarrow"
].map((cmd) => cmd.slice(1));

const AMBIGUOUS_JSON_ESCAPE_LATEX_COMMAND = new RegExp(
  `^(?:b(?:${B_ESCAPE_SUFFIXES.join("|")})|f(?:${F_ESCAPE_SUFFIXES.join("|")})|n(?:${N_ESCAPE_SUFFIXES.join("|")})|r(?:${R_ESCAPE_SUFFIXES.join("|")})|t(?:${T_ESCAPE_SUFFIXES.join("|")}))(?![A-Za-z])|^not(?=[=\\s\\\\{<>\\[\\]]|$)`
);

// Any non-JSON escape after `\` in a JSON string (`\a`, `\c`, `\d`, `\Big`, `\{`, `\[`, `\(`, `\|`, `\,`, `\%`, etc.)
const NON_JSON_ESCAPE_LATEX_COMMAND = /^(?:[A-Za-z]+|[,;:!><\s{}[\]()|$#%&_^~])/;

/**
 * Explicit audit pattern covering cross-subject LaTeX commands prone to raw single-backslash
 * JSON escaping bugs (including chemistry `\ce` / `\rightleftharpoons` and math `\to` / `\cup` / `\cap` / `\neq` / `\forall`).
 */
export const unsafeLatexJsonEscapePattern = new RegExp(
  `(?<!\\\\)\\\\(?:ce|pu|cup|cap|b(?:${B_ESCAPE_SUFFIXES.join("|")})|f(?:${F_ESCAPE_SUFFIXES.join("|")})|n(?:${N_ESCAPE_SUFFIXES.join("|")})|r(?:${R_ESCAPE_SUFFIXES.join("|")})|t(?:${T_ESCAPE_SUFFIXES.join("|")}))(?![A-Za-z])`
);

function repairLatexEscapesInJsonStringStateMachine(rawJson: string): { json: string; repaired: boolean } {
  let out = "";
  let inString = false;
  let repaired = false;

  for (let i = 0; i < rawJson.length; i += 1) {
    const ch = rawJson[i]!;
    if (!inString) {
      out += ch;
      if (ch === "\"") {
        inString = true;
      }
      continue;
    }

    if (ch === "\"") {
      inString = false;
      out += ch;
      continue;
    }

    if (ch !== "\\") {
      out += ch;
      continue;
    }

    const next = rawJson[i + 1];
    if (next === undefined) {
      out += ch;
      continue;
    }

    // Already escaped backslash, quote, or slash -> consume pair verbatim
    if (next === "\\" || next === "\"" || next === "/") {
      out += ch + next;
      i += 1;
      continue;
    }

    // Valid \uXXXX unicode escape -> consume verbatim
    if (next === "u" && /^[0-9a-fA-F]{4}/.test(rawJson.slice(i + 2, i + 6))) {
      out += rawJson.slice(i, i + 6);
      i += 5;
      continue;
    }

    const restAfterBackslash = rawJson.slice(i + 1);
    if (next === "b" || next === "f" || next === "n" || next === "r" || next === "t") {
      // Only double-escape when matching an explicit LaTeX command (preserving valid escapes like `\nnot` or `\n第二行`)
      if (AMBIGUOUS_JSON_ESCAPE_LATEX_COMMAND.test(restAfterBackslash)) {
        out += "\\\\";
        repaired = true;
      } else {
        out += ch + next;
        i += 1;
      }
      continue;
    }

    // Non-JSON escape characters (e.g. \mu, \omega, \cdot, \left, \sin, \cos, \vec, \dfrac, \sqrt, \mathrm, \, \{ \[):
    // In JSON, `\` followed by these is always a syntax error; repair into `\\`.
    if (NON_JSON_ESCAPE_LATEX_COMMAND.test(restAfterBackslash)) {
      out += "\\\\";
      repaired = true;
      continue;
    }

    out += ch;
  }

  return { json: out, repaired };
}

export function hasUnsafeLatexJsonEscape(rawJson: string): boolean {
  return repairLatexEscapesInJsonStringStateMachine(rawJson).repaired;
}

/**
 * Repairs the common model mistake of placing a LaTeX command backslash in a
 * JSON string without JSON escaping it using a JSON string-literal state machine.
 * Valid JSON escapes (including `\nnot`) and already-escaped LaTeX (`\\\\frac`)
 * are left unchanged. Historical safe tokens are decoded after JSON.parse.
 */
export function repairLatexJsonEscapes(rawJson: string): { json: string; repaired: boolean } {
  return repairLatexEscapesInJsonStringStateMachine(rawJson);
}

const B_CONTROL_RE = new RegExp(`\\u0008(?=\\s*(?:${B_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))`, "g");
const F_CONTROL_RE = new RegExp(`\\f(?=\\s*(?:${F_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))`, "g");
const R_CONTROL_RE = new RegExp(`\\r(?=\\s*(?:${R_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))`, "g");
const T_CONTROL_RE = new RegExp(`\\t(?=\\s*(?:${T_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))`, "g");
const N_CONTROL_RE = new RegExp(`\\n(?=\\s*(?:(?:${N_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z_])|ot(?=[=\\s\\\\{<>\\[\\]]|$)))`, "g");

const damagedLatexControlPattern = new RegExp(
  `(?:\\u0008(?=(?:${B_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))|\\f(?=(?:${F_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))|\\n(?=(?:(?:${N_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z_])|ot(?=[=\\s\\\\{<>\\[\\]]|$)))|\\r(?=(?:${R_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z]))|\\t(?=(?:${T_ESCAPE_SUFFIXES.join("|")})(?![A-Za-z])))`
);

/**
 * Known LaTeX commands used to safely collapse double-escaped `\\cmd` into `\cmd`
 * without ever destroying multiline environment line breaks such as `a=1\\b=2` or `a&=b\\ c&=d`.
 */
const DOUBLE_ESCAPED_LATEX_COMMAND_RE = new RegExp(
  String.raw`(^|[^\\])\\{2}(?=(?:` +
    [
      "begin", "end", "frac", "dfrac", "tfrac", "cfrac", "sqrt", "left", "right",
      "ce", "pu", "text", "textbf", "textrm", "textit", "textsf", "texttt", "textup", "textnormal",
      "mathrm", "mathbf", "mathit", "mathbb", "mathcal", "mathfrak", "mathsf", "mathtt", "operatorname",
      "rm", "bf", "bm", "boldsymbol", "boxed", "binom", "tbinom", "dbinom",
      "alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta", "theta", "vartheta",
      "iota", "kappa", "lambda", "mu", "nu", "xi", "pi", "varpi", "rho", "varrho", "sigma", "varsigma",
      "tau", "upsilon", "phi", "varphi", "chi", "psi", "omega",
      "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon", "Phi", "Psi", "Omega",
      "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
      "log", "ln", "exp", "lim", "limsup", "liminf", "max", "min", "sup", "inf", "det", "gcd", "mod", "bmod", "pmod",
      "sum", "prod", "coprod", "int", "iint", "iiint", "oint", "partial", "nabla", "infty",
      "times", "cdot", "cdots", "ldots", "vdots", "ddots", "div", "pm", "mp", "ast", "star", "circ", "bullet",
      "le", "leq", "ge", "geq", "ne", "neq", "approx", "equiv", "sim", "simeq", "cong", "propto", "ll", "gg",
      "to", "rightarrow", "longrightarrow", "leftarrow", "longleftarrow", "leftrightarrow",
      "Rightarrow", "Leftarrow", "Leftrightarrow", "rightleftharpoons", "xrightarrow", "xleftarrow",
      "uparrow", "downarrow", "updownarrow", "mapsto",
      "in", "notin", "ni", "subset", "supset", "subseteq", "supseteq", "cup", "cap", "bigcup", "bigcap",
      "emptyset", "varnothing", "forall", "exists", "nexists", "neg", "not", "land", "lor", "wedge", "vee",
      "angle", "measuredangle", "triangle", "perp", "parallel", "therefore", "because", "square", "Box",
      "vec", "overrightarrow", "overleftarrow", "overleftrightarrow", "hat", "widehat", "tilde", "widetilde",
      "bar", "overline", "underline", "overbrace", "underbrace", "dot", "ddot", "dddot", "overset", "underset",
      "quad", "qquad", "displaystyle", "textstyle", "scriptstyle", "limits", "nolimits",
      "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr",
      "langle", "rangle", "lfloor", "rfloor", "lceil", "rceil", "lvert", "rvert", "lVert", "rVert", "Vert", "vert",
      "cancel", "bcancel", "xcancel", "color", "textcolor", "phantom", "hphantom", "vphantom", "middle"
    ].join("|") +
  String.raw`)(?![A-Za-z]))`,
  "g"
);

/**
 * Restores JSON control characters (`\b`, `\f`, `\n`, `\r`, `\t`) that accidentally
 * corrupted LaTeX command prefixes (e.g. `\f` + `rac` -> `\frac`), and safely repairs
 * double-escaped LaTeX command prefixes (`\\frac` -> `\frac`) while preserving `\\`
 * line breaks inside `aligned` / `cases` / `matrix` / `gathered`.
 */
export function restoreDamagedLatexCommands(value: string): string {
  if (!value) return value;
  const crlfNormalized = value.replace(/\r\n/g, "\n");
  const restored = crlfNormalized
    .replace(R_CONTROL_RE, "\\r")
    .replace(F_CONTROL_RE, "\\f")
    .replace(T_CONTROL_RE, "\\t")
    .replace(B_CONTROL_RE, "\\b")
    .replace(N_CONTROL_RE, (match, offset: number, source: string) => {
      // Preserve real line breaks inside multiline LaTeX environments (e.g. after `\\` or `\begin{aligned}`)
      const before = source.slice(0, offset).replace(/[ \t]+$/, "");
      if (/(?:\\\\|\\begin\{[^{}]+\})$/.test(before)) {
        return match;
      }
      return "\\n";
    })
    .replace(/\n\s*(?=ight(?![A-Za-z]))/g, "\\r");

  // Only collapse `\\cmd` into `\cmd` when `cmd` is a known LaTeX command AND
  // not preceded by another backslash (so `\\\text` stays `\\` + `\text`).
  // Also preserve `\\` when inside an already single-backslash `\begin{...}` unless
  // immediately at start or after an operator/delimiter (`=`, `+`, `-`, `(`, `{`, `,`, `&`).
  const hasSingleBackslashEnv = /(?<!\\)\\begin\{/.test(restored);
  if (!hasSingleBackslashEnv) {
    return restored.replace(DOUBLE_ESCAPED_LATEX_COMMAND_RE, (_, prefix: string) => `${prefix}\\`);
  }
  return restored.replace(DOUBLE_ESCAPED_LATEX_COMMAND_RE, (full, prefix: string, offset: number) => {
    if (offset === 0 || prefix === "" || /[=+\-*/({[,&^_\s]/.test(prefix)) {
      // Inside a real single-backslash env, `a&=b\\ \text{c}` has space before `\text`, so `\\` followed
      // immediately by a command after a non-operator token (like `x=1\\text{...}`) could be a line break
      // ONLY if someone omitted space; after an operator (`=`, `+`, `{`, `(`) it is unambiguously double-escaped.
      return `${prefix}\\`;
    }
    // Check if the command is `\end` (closing the env, e.g. `c&=d\\end{aligned}`)
    const afterDouble = restored.slice(offset + prefix.length + 2);
    if (/^end(?=\{)/.test(afterDouble)) {
      return `${prefix}\\`;
    }
    return full;
  });
}

export function findDamagedLatexControlPath(value: unknown, path = "$model"): string | null {
  if (typeof value === "string") return damagedLatexControlPattern.test(value) ? path : null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findDamagedLatexControlPath(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const found = findDamagedLatexControlPath(item, `${path}.${key}`);
      if (found) return found;
    }
  }
  return null;
}
