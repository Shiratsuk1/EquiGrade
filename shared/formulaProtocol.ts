export const SAFE_LATEX_BACKSLASH_TOKEN = "[[LATEX_BS]]";

export const SAFE_LATEX_PROTOCOL_INSTRUCTION = [
  "【公式 JSON 编码规范】",
  "公式内容请使用标准 LaTeX 命令（例如 \\frac{1}{2}、\\sqrt{2gh}、\\mathrm{m/s}），不要使用自定义传输占位符。",
  "必须直接输出合法的严格 JSON 对象（禁止输出 Markdown 代码围栏）：在 JSON 字符串内直接按标准 JSON 语法写作 \"\\\\frac{1}{2}\" 即可（偶发单反斜杠时 JSON 的反斜杠转义由本地程序负责兜底修复，切勿在思考过程中反复纠结转义形式）。",
  "正文与公式混合的说明字段中，行内公式用 $...$，独立公式用 $$...$$，公式块内部不得因换行或中文标点拆断；expression、expected、latex、effectiveTranscription、resolvedExpression 等纯公式字段无需外包 $ 定界符。"
].join("\n");

export type FormulaTextBlock =
  | { type: "text"; value: string }
  | { type: "math"; value: string; display: boolean };

function isEscaped(value: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findClosingDelimiter(value: string, start: number, close: string, inline: boolean): number {
  for (let cursor = start; cursor < value.length; cursor += 1) {
    if (inline && value[cursor] === "\n") return -1;
    if (close === "$" && value.startsWith("$$", cursor) && !isEscaped(value, cursor)) {
      cursor += 1;
      continue;
    }
    if (value.startsWith(close, cursor) && !isEscaped(value, cursor)) return cursor;
  }
  return -1;
}

export function splitFormulaTextBlocks(value: string): FormulaTextBlock[] {
  const blocks: FormulaTextBlock[] = [];
  const openers = [
    { open: "$$", close: "$$", display: true, inline: false },
    { open: "\\[", close: "\\]", display: true, inline: false },
    { open: "\\(", close: "\\)", display: false, inline: true },
    { open: "$", close: "$", display: false, inline: true }
  ] as const;
  let textStart = 0;
  let cursor = 0;

  while (cursor < value.length) {
    const opener = openers.find((candidate) =>
      value.startsWith(candidate.open, cursor)
      && !isEscaped(value, cursor)
      && !(candidate.open === "$" && value.startsWith("$$", cursor))
    );
    if (!opener) {
      cursor += 1;
      continue;
    }

    const contentStart = cursor + opener.open.length;
    const closeIndex = findClosingDelimiter(value, contentStart, opener.close, opener.inline);
    if (closeIndex < 0) {
      // An unmatched opener is retained verbatim. Continuing to scan could
      // pair a later delimiter with the wrong formula and hide corruption.
      break;
    }

    if (cursor > textStart) blocks.push({ type: "text", value: value.slice(textStart, cursor) });
    const formula = value.slice(contentStart, closeIndex);
    if (formula) {
      blocks.push({ type: "math", value: formula, display: opener.display });
    } else {
      blocks.push({ type: "text", value: value.slice(cursor, closeIndex + opener.close.length) });
    }
    cursor = closeIndex + opener.close.length;
    textStart = cursor;
  }

  if (textStart < value.length) blocks.push({ type: "text", value: value.slice(textStart) });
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

const AMBIGUOUS_JSON_ESCAPE_LATEX_COMMAND = /^(?:bar|beta|begin|big|bigl|bigr|boldsymbol|binom|bullet|boxed|bmod|bot|bm|frac|forall|nabla|neq|nu|rightleftharpoons|rightarrow|Rightarrow|right|rho|rangle|rbrace|rceil|rfloor|rm|text|textrm|textbf|times|theta|tau|tan|triangle|top|to|tfrac|tilde)(?![A-Za-z])|^not(?=[=\s\\{]|$)/;
const NON_JSON_ESCAPE_LATEX_COMMAND = /^[A-Za-z]+|^[,;:!]/;

/**
 * Explicit audit pattern covering cross-subject LaTeX commands prone to raw single-backslash
 * JSON escaping bugs (including chemistry `\ce` / `\rightleftharpoons` and math `\to` / `\cup` / `\cap` / `\neq` / `\forall`).
 */
export const unsafeLatexJsonEscapePattern = /(?<!\\)\\(?:ce|cup|cap|rightleftharpoons|rightarrow|Rightarrow|to|top|neq|forall|bar|beta|begin|big|bigl|bigr|boldsymbol|binom|bullet|boxed|bmod|bot|bm|frac|nabla|nu|right|rho|rangle|rbrace|rceil|rfloor|rm|text|textrm|textbf|times|theta|tau|tan|triangle|tfrac|tilde)(?![A-Za-z])/;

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

    // Non-JSON escape characters (e.g. \mu, \omega, \cdot, \left, \sin, \cos, \vec, \dfrac, \sqrt, \mathrm, \,):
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

const damagedLatexControlPattern = /(?:\u0008(?=ar|eta|egin|ig|oldsymbol|inom|ullet|oxed|mod|ot\b|m\b)|\f(?=rac|orall(?![A-Za-z]))|\n(?=abla|eq|u\b|ot(?=[=\s\\{]))|\r(?=ightleftharpoons|ightarrow|ight|ho|angle|brace|ceil|floor|m\b)|\t(?=ext|imes|heta|au|an|riangle|frac|ilde|op(?![A-Za-z])|o(?![A-Za-z])))/;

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
