export type SymbolicProbeVerdict = "equivalent" | "sign_inverted" | "contradictory" | "no_match";

type ExprNode =
  | { type: "num"; value: number }
  | { type: "const"; name: "pi"; value: number }
  | { type: "var"; name: string }
  | { type: "unary"; op: "+" | "-"; arg: ExprNode }
  | { type: "bin"; op: "+" | "-" | "*" | "/"; left: ExprNode; right: ExprNode }
  | { type: "pow"; base: ExprNode; exp: ExprNode }
  | { type: "sqrt"; arg: ExprNode }
  | { type: "root"; degree: ExprNode; arg: ExprNode }
  | {
      type: "func";
      name:
        | "sin"
        | "cos"
        | "tan"
        | "cot"
        | "sec"
        | "csc"
        | "arcsin"
        | "arccos"
        | "arctan"
        | "ln"
        | "log"
        | "exp";
      arg: ExprNode;
    };

type FuncName = Extract<ExprNode, { type: "func" }>["name"];

type Token =
  | { kind: "number"; value: number; raw: string; hadLeadingSpace: boolean }
  | { kind: "const"; name: "pi"; value: number }
  | { kind: "func"; name: FuncName }
  | { kind: "frac" }
  | { kind: "sqrt" }
  | { kind: "sym"; base: string }
  | { kind: "prime" }
  | { kind: "op"; op: "+" | "-" | "*" | "/" | "^" | "_" }
  | { kind: "deg" }
  | { kind: "lparen" | "rparen" | "lbrace" | "rbrace" | "lbracket" | "rbracket" };

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
  "⁺": "+",
  "⁻": "-"
};

const SUBSCRIPT_CHAR_MAP: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9"
};

const UNICODE_GREEK_MAP: Record<string, string> = {
  "α": "\\alpha",
  "β": "\\beta",
  "γ": "\\gamma",
  "δ": "\\delta",
  "Δ": "\\Delta",
  "ε": "\\epsilon",
  "ϵ": "\\epsilon",
  "ζ": "\\zeta",
  "η": "\\eta",
  "θ": "\\theta",
  "ϑ": "\\theta",
  "κ": "\\kappa",
  "λ": "\\lambda",
  "μ": "\\mu",
  "ν": "\\nu",
  "ξ": "\\xi",
  "ρ": "\\rho",
  "ϱ": "\\rho",
  "σ": "\\sigma",
  "τ": "\\tau",
  "φ": "\\phi",
  "ϕ": "\\phi",
  "χ": "\\chi",
  "ψ": "\\psi",
  "ω": "\\omega",
  "Ω": "\\Omega",
  "Γ": "\\Gamma",
  "Λ": "\\Lambda",
  "Σ": "\\Sigma",
  "Φ": "\\Phi",
  "Ψ": "\\Psi"
};

const LATEX_GREEK_COMMANDS: Record<string, string> = {
  alpha: "\\alpha",
  beta: "\\beta",
  gamma: "\\gamma",
  delta: "\\delta",
  Delta: "\\Delta",
  epsilon: "\\epsilon",
  varepsilon: "\\epsilon",
  zeta: "\\zeta",
  eta: "\\eta",
  theta: "\\theta",
  vartheta: "\\theta",
  kappa: "\\kappa",
  lambda: "\\lambda",
  mu: "\\mu",
  nu: "\\nu",
  xi: "\\xi",
  rho: "\\rho",
  varrho: "\\rho",
  sigma: "\\sigma",
  tau: "\\tau",
  phi: "\\phi",
  varphi: "\\phi",
  chi: "\\chi",
  psi: "\\psi",
  omega: "\\omega",
  Omega: "\\Omega",
  Gamma: "\\Gamma",
  Lambda: "\\Lambda",
  Sigma: "\\Sigma",
  Phi: "\\Phi",
  Psi: "\\Psi"
};

const FUNC_NAMES = new Set<FuncName>([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "ln",
  "log",
  "exp"
]);

const ANGLE_BASES = new Set(["\\theta", "\\alpha", "\\beta", "\\phi", "\\varphi"]);

function isAngleVariableName(varName: string): boolean {
  const underscoreIdx = varName.indexOf("_");
  const base = (underscoreIdx >= 0 ? varName.slice(0, underscoreIdx) : varName).replace(/'+$/, "");
  return ANGLE_BASES.has(base);
}

function normalizeSymbolicFragment(raw: string, stripOptionalCompositeUnit: boolean): string | null {
  let s = raw.trim();
  if (!s) return null;

  // Reject multi-part tuples, inequalities, or ± expressions
  if (/[,，;；、≠≈<>≤≥±∓]|\\(?:neq|approx|pm|mp|le|ge|leq|geq)\b/.test(s)) {
    return null;
  }

  s = s
    .replace(/\\(?:left|right|bigl|bigr|Bigl|Bigr|displaystyle|textstyle|scriptstyle|limits|nolimits)\b/g, "")
    .replace(/\\(?:quad|qquad|,|;|:|!|\s)/g, " ")
    .replace(/~/g, " ");

  if (stripOptionalCompositeUnit) {
    // Strip ONLY explicit composite SI units (case-sensitive; never strip single-letter variables like m, s, t, v, a, c, w, n, j)
    s = s
      .replace(
        /(?<![_^])\s*\\(?:mathrm|text|textrm)\s*\{\s*(?:m\/s\^\{?2\}?|m\/s|cm\/s|km\/h|rad\/s|m\^\{?2\}?\/s|kg\/m\^\{?3\}?|N\/m|N\/C|V\/m|J[·⋅*]s|N[·⋅*]s|kg[·⋅*]m\/s(?:\^\{?2\}?)?|m[·⋅*]s\^\{?-?[12]\}?)\s*\}\s*$/,
        ""
      )
      .trim();
    // Strip trailing unbraced composite slash SI units separated by whitespace (case-sensitive)
    s = s
      .replace(/\s+(?:m\/s(?:\^\{?2\}?)?|cm\/s|km\/h|rad\/s|N\/m|N\/C|V\/m|kg\/m\^\{?3\}?|kg[·⋅*]m\/s(?:\^\{?2\}?)?)\s*$/, "")
      .trim();
  }

  // Normalize vector and bar decorators before unwrapping text fonts:
  // \bar{x} / \overline{x} -> x_{bar} so \bar{v} === \overline{v} while staying distinct from v;
  // \vec{x} / \overrightarrow{x} -> x
  for (let i = 0; i < 3; i += 1) {
    s = s
      .replace(/\\(?:overline|bar)\s*\{([^{}]+)\}/g, "$1_{bar}")
      .replace(/\\(?:overline|bar)\s+([A-Za-z]|\\[A-Za-z]+)/g, "$1_{bar}")
      .replace(/\\(?:overrightarrow|vec)\s*\{([^{}]+)\}/g, "$1")
      .replace(/\\(?:overrightarrow|vec)\s+([A-Za-z]|\\[A-Za-z]+)/g, "$1")
      .replace(/\\(?:mathrm|text|textrm|mathbf|mathit|mathsf|boldsymbol)\s*\{([^{}]*)\}/g, "$1");
  }

  // Normalize degree markers, primes, and arithmetic operators
  s = s
    .replace(/\^\s*\{\s*(?:\\circ|°)\s*\}|\^\s*\\circ|\\degree\b/g, "°")
    .replace(/[′’]/g, "'")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[＋]/g, "+")
    .replace(/\\(?:times|cdot)\b|[×·∙]/g, "*")
    .replace(/\\div\b|÷/g, "/")
    .trim();

  return s || null;
}

function preprocessSymbolicInput(
  raw: string,
  stripOptionalCompositeUnit: boolean
): { lhsRaw: string | null; rhs: string } | null {
  if (!raw || raw.length > 1000) return null;

  // Convert Unicode super/subscripts BEFORE NFKC so `v₀²` becomes `v_{0}^{2}` rather than `v02`
  let s = raw
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (seq) => {
      const mapped = [...seq].map((ch) => SUPERSCRIPT_CHAR_MAP[ch] ?? ch).join("");
      return `^{${mapped}}`;
    })
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, (seq) => {
      const mapped = [...seq].map((ch) => SUBSCRIPT_CHAR_MAP[ch] ?? ch).join("");
      return `_{${mapped}}`;
    });

  s = s.normalize("NFKC").replace(/\$/g, "").trim();
  if (!s) return null;

  let lhsRaw: string | null = null;
  let rhsRaw = s;
  if (s.includes("=")) {
    const eqIdx = s.lastIndexOf("=");
    const beforeEq = s.slice(0, eqIdx).trim();
    const afterEq = s.slice(eqIdx + 1).trim();
    if (!afterEq) return null;
    // Keep only the immediate LHS before the last '=' if chained (e.g. a = b = c -> LHS is first segment or immediate)
    lhsRaw = beforeEq.includes("=") ? beforeEq.slice(0, beforeEq.indexOf("=")).trim() : beforeEq;
    rhsRaw = afterEq;
  }

  const rhs = normalizeSymbolicFragment(rhsRaw, stripOptionalCompositeUnit);
  if (!rhs) return null;
  return { lhsRaw, rhs };
}

function tokenizeSymbolic(s: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  let sawWhitespace = false;

  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      sawWhitespace = true;
      i += 1;
      continue;
    }

    const hadLeadingSpace = sawWhitespace;
    sawWhitespace = false;

    if (ch === "(" || ch === "（") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "）") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === "{") {
      tokens.push({ kind: "lbrace" });
      i += 1;
      continue;
    }
    if (ch === "}") {
      tokens.push({ kind: "rbrace" });
      i += 1;
      continue;
    }
    if (ch === "[") {
      tokens.push({ kind: "lbracket" });
      i += 1;
      continue;
    }
    if (ch === "]") {
      tokens.push({ kind: "rbracket" });
      i += 1;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^" || ch === "_") {
      tokens.push({ kind: "op", op: ch });
      i += 1;
      continue;
    }
    if (ch === "°") {
      tokens.push({ kind: "deg" });
      i += 1;
      continue;
    }
    if (ch === "√") {
      tokens.push({ kind: "sqrt" });
      i += 1;
      continue;
    }
    if (ch === "π") {
      tokens.push({ kind: "const", name: "pi", value: Math.PI });
      i += 1;
      continue;
    }
    if (ch === "'") {
      tokens.push({ kind: "prime" });
      i += 1;
      continue;
    }
    if (ch in UNICODE_GREEK_MAP) {
      const base = UNICODE_GREEK_MAP[ch]!;
      i += 1;
      tokens.push({ kind: "sym", base });
      continue;
    }

    // Numbers: integer or decimal
    if (/\d/.test(ch) || (ch === "." && i + 1 < s.length && /\d/.test(s[i + 1]!))) {
      const numMatch = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(s.slice(i));
      if (!numMatch) return null;
      const rawNum = numMatch[0];
      const val = Number(rawNum);
      if (!Number.isFinite(val)) return null;
      tokens.push({ kind: "number", value: val, raw: rawNum, hadLeadingSpace });
      i += rawNum.length;
      continue;
    }

    // LaTeX commands
    if (ch === "\\") {
      const cmdMatch = /^\\([A-Za-z]+)/.exec(s.slice(i));
      if (!cmdMatch) return null;
      const cmd = cmdMatch[1]!;
      i += cmdMatch[0].length;

      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        tokens.push({ kind: "frac" });
        continue;
      }
      if (cmd === "sqrt") {
        tokens.push({ kind: "sqrt" });
        continue;
      }
      if (cmd === "pi") {
        tokens.push({ kind: "const", name: "pi", value: Math.PI });
        continue;
      }
      if (FUNC_NAMES.has(cmd as FuncName)) {
        tokens.push({ kind: "func", name: cmd as FuncName });
        continue;
      }
      if (cmd in LATEX_GREEK_COMMANDS) {
        const base = LATEX_GREEK_COMMANDS[cmd]!;
        tokens.push({ kind: "sym", base });
        continue;
      }
      return null;
    }

    // ASCII letters: carefully distinguish bare function names from implicit variable products
    if (/[A-Za-z]/.test(ch)) {
      const rest = s.slice(i);

      const sqrtBare = /^sqrt(?=\s*[(0-9{[])/.exec(rest);
      if (sqrtBare) {
        tokens.push({ kind: "sqrt" });
        i += 4;
        continue;
      }

      const trigBare = /^(arcsin|arccos|arctan|sin|cos|tan)(?=\s*(?:[({\\0-9π]|[αβγθϑφϕω]|\^\s*\{?[+-]?\d))/i.exec(rest);
      if (trigBare) {
        const lower = trigBare[1]!.toLowerCase() as FuncName;
        if (trigBare[1] === trigBare[1]!.toLowerCase()) {
          tokens.push({ kind: "func", name: lower });
          i += trigBare[1]!.length;
          continue;
        }
      }

      const logBare = /^(ln|log|exp)(?=\s*[({])/.exec(rest);
      if (logBare) {
        tokens.push({ kind: "func", name: logBare[1] as FuncName });
        i += logBare[1]!.length;
        continue;
      }

      i += 1;
      tokens.push({ kind: "sym", base: ch });
      continue;
    }

    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

class SymbolicParser {
  private pos = 0;
  hasAmbiguousUnparenthesizedFuncArg = false;
  hasAmbiguousSlashDenominator = false;

  constructor(private readonly tokens: readonly Token[]) {}

  parseComplete(): ExprNode | null {
    const expr = this.parseAddSub();
    if (!expr || this.pos !== this.tokens.length) {
      return null;
    }
    return expr;
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private advance(): Token | undefined {
    const tok = this.tokens[this.pos];
    this.pos += 1;
    return tok;
  }

  private parseAddSub(): ExprNode | null {
    let left = this.parseMulDiv();
    if (!left) return null;

    while (true) {
      const next = this.peek();
      if (next?.kind === "op" && (next.op === "+" || next.op === "-")) {
        this.advance();
        const right = this.parseMulDiv();
        if (!right) return null;
        left = { type: "bin", op: next.op, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private canStartImplicitFactor(tok: Token | undefined): boolean {
    if (!tok) return false;
    return (
      tok.kind === "sym"
      || tok.kind === "const"
      || tok.kind === "func"
      || tok.kind === "frac"
      || tok.kind === "sqrt"
      || tok.kind === "lparen"
      || tok.kind === "lbracket"
      || tok.kind === "lbrace"
      || tok.kind === "number"
    );
  }

  private parseMulDiv(): ExprNode | null {
    let left = this.parseUnary();
    if (!left) return null;

    while (true) {
      const next = this.peek();
      if (next?.kind === "op" && (next.op === "*" || next.op === "/")) {
        this.advance();
        const right = this.parseUnary();
        if (!right) return null;
        if (next.op === "/" && this.canStartImplicitFactor(this.peek())) {
          // e.g. `mv^2/2R` may mean `mv^2/(2R)` instead of `(mv^2/2)*R`
          this.hasAmbiguousSlashDenominator = true;
        }
        left = { type: "bin", op: next.op, left, right };
        continue;
      }
      if (this.canStartImplicitFactor(next)) {
        const right = this.parsePow();
        if (!right) return null;
        left = { type: "bin", op: "*", left, right };
        continue;
      }
      break;
    }
    return left;
  }

  private parseUnary(): ExprNode | null {
    const next = this.peek();
    if (next?.kind === "op" && (next.op === "+" || next.op === "-")) {
      this.advance();
      const arg = this.parseUnary();
      if (!arg) return null;
      return next.op === "+" ? arg : { type: "unary", op: "-", arg };
    }
    return this.parsePow();
  }

  private parsePow(): ExprNode | null {
    let base = this.parsePostfix();
    if (!base) return null;

    const next = this.peek();
    if (next?.kind === "op" && next.op === "^") {
      this.advance();
      const exp = this.parseExponentOperand();
      if (!exp) return null;

      // Support LaTeX `v^2_0` where subscript appears after superscript on a bare symbol
      if (base.type === "var" && !base.name.includes("_")) {
        const maybeUnderscore = this.peek();
        if (maybeUnderscore?.kind === "op" && maybeUnderscore.op === "_") {
          const sub = this.consumeSubscriptLabel();
          if (!sub) return null;
          let primes = "";
          while (this.peek()?.kind === "prime") {
            this.advance();
            primes += "'";
          }
          base = { type: "var", name: `${base.name}_${sub}${primes}` };
        }
      }

      return { type: "pow", base, exp };
    }

    return base;
  }

  private parseExponentOperand(): ExprNode | null {
    const next = this.peek();
    if (!next) return null;
    if (next.kind === "lbrace") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rbrace") return null;
      this.advance();
      return inner;
    }
    if (next.kind === "lparen") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rparen") return null;
      this.advance();
      return inner;
    }
    if (next.kind === "op" && (next.op === "+" || next.op === "-")) {
      this.advance();
      const inner = this.parsePow();
      if (!inner) return null;
      return next.op === "+" ? inner : { type: "unary", op: "-", arg: inner };
    }
    // Right-associative exponentiation: `a^b^c` -> `a^(b^c)`
    return this.parsePow();
  }

  private parsePostfix(): ExprNode | null {
    let node = this.parsePrimary();
    if (!node) return null;

    while (this.peek()?.kind === "deg") {
      this.advance();
      node = {
        type: "bin",
        op: "*",
        left: node,
        right: { type: "num", value: Math.PI / 180 }
      };
    }
    return node;
  }

  private consumeSubscriptLabel(): string | null {
    const u = this.peek();
    if (!u || u.kind !== "op" || u.op !== "_") return null;
    this.advance();

    const first = this.peek();
    if (!first) return null;

    if (first.kind === "lbrace") {
      this.advance();
      let depth = 1;
      let acc = "";
      while (this.pos < this.tokens.length && depth > 0) {
        const tok = this.advance()!;
        if (tok.kind === "lbrace") {
          depth += 1;
        } else if (tok.kind === "rbrace") {
          depth -= 1;
        } else if (tok.kind === "number") {
          acc += tok.raw;
        } else if (tok.kind === "sym") {
          acc += tok.base;
        } else if (tok.kind === "const") {
          acc += "\\pi";
        } else if (tok.kind === "func") {
          acc += tok.name;
        } else if (tok.kind === "op") {
          acc += tok.op;
        }
      }
      return depth === 0 && acc.length > 0 ? acc : null;
    }

    if (first.kind === "number") {
      this.advance();
      return first.raw;
    }
    if (first.kind === "sym") {
      this.advance();
      return first.base;
    }
    if (first.kind === "const") {
      this.advance();
      return "\\pi";
    }
    return null;
  }

  private parseGroupOrSingleAtom(): ExprNode | null {
    const next = this.peek();
    if (!next) return null;
    if (next.kind === "lbrace") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rbrace") return null;
      this.advance();
      return inner;
    }
    if (next.kind === "lparen") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rparen") return null;
      this.advance();
      return inner;
    }
    return this.parsePow();
  }

  private parsePrimary(): ExprNode | null {
    const tok = this.peek();
    if (!tok) return null;

    if (tok.kind === "number") {
      this.advance();
      return { type: "num", value: tok.value };
    }

    if (tok.kind === "const") {
      this.advance();
      return { type: "const", name: tok.name, value: tok.value };
    }

    if (tok.kind === "lparen") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rparen") return null;
      this.advance();
      return inner;
    }

    if (tok.kind === "lbracket") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rbracket") return null;
      this.advance();
      return inner;
    }

    if (tok.kind === "lbrace") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rbrace") return null;
      this.advance();
      return inner;
    }

    if (tok.kind === "frac") {
      this.advance();
      const num = this.parseGroupOrSingleAtom();
      if (!num) return null;
      const den = this.parseGroupOrSingleAtom();
      if (!den) return null;
      return { type: "bin", op: "/", left: num, right: den };
    }

    if (tok.kind === "sqrt") {
      this.advance();
      if (this.peek()?.kind === "lbracket") {
        this.advance();
        const degree = this.parseAddSub();
        if (!degree || this.peek()?.kind !== "rbracket") return null;
        this.advance();
        const arg = this.parseGroupOrSingleAtom();
        if (!arg) return null;
        return { type: "root", degree, arg };
      }
      const arg = this.parseGroupOrSingleAtom();
      if (!arg) return null;
      return { type: "sqrt", arg };
    }

    if (tok.kind === "func") {
      this.advance();
      let funcName: FuncName = tok.name;
      let funcPower: ExprNode | null = null;

      // Support `\sin^2\theta`, `\cos^{2}(\theta)`, `\sin^{-1}(x)`
      if (this.peek()?.kind === "op" && this.peek()!.kind === "op" && (this.peek() as Extract<Token, { kind: "op" }>).op === "^") {
        this.advance();
        funcPower = this.parseExponentOperand();
        if (!funcPower) return null;
        if (
          funcPower.type === "unary"
          && funcPower.op === "-"
          && funcPower.arg.type === "num"
          && funcPower.arg.value === 1
        ) {
          if (funcName === "sin") {
            funcName = "arcsin";
            funcPower = null;
          } else if (funcName === "cos") {
            funcName = "arccos";
            funcPower = null;
          } else if (funcName === "tan") {
            funcName = "arctan";
            funcPower = null;
          }
        }
      }

      const arg = this.parseFunctionArgument();
      if (!arg) return null;
      const callNode: ExprNode = { type: "func", name: funcName, arg };
      return funcPower ? { type: "pow", base: callNode, exp: funcPower } : callNode;
    }

    if (tok.kind === "sym") {
      this.advance();
      let varName = tok.base;
      let primes = "";

      while (this.peek()?.kind === "prime") {
        this.advance();
        primes += "'";
      }

      const next = this.peek();
      if (next?.kind === "op" && next.op === "_") {
        const sub = this.consumeSubscriptLabel();
        if (!sub) return null;
        varName = `${varName}_${sub}`;
      } else if (
        next?.kind === "number"
        && !next.hadLeadingSpace
        && /^\d+$/.test(next.raw)
      ) {
        // Plain-text subscript idiom such as `v0^2` or `R1` (no whitespace between symbol and integer)
        this.advance();
        varName = `${varName}_${next.raw}`;
      }

      while (this.peek()?.kind === "prime") {
        this.advance();
        primes += "'";
      }

      return { type: "var", name: `${varName}${primes}` };
    }

    return null;
  }

  private tryExtendPhaseProduct(factor: ExprNode): ExprNode {
    if (factor.type !== "var") return factor;
    const baseName = factor.name.split("_")[0]!.replace(/'+$/, "");
    const next = this.peek();
    if (baseName === "\\omega" && next?.kind === "sym" && next.base === "t") {
      const tNode = this.parsePow();
      if (tNode) return { type: "bin", op: "*", left: factor, right: tNode };
    }
    if (baseName === "k" && next?.kind === "sym" && next.base === "x") {
      const xNode = this.parsePow();
      if (xNode) return { type: "bin", op: "*", left: factor, right: xNode };
    }
    return factor;
  }

  private parseFunctionArgument(): ExprNode | null {
    const next = this.peek();
    if (!next) return null;

    if (next.kind === "lparen") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rparen") return null;
      this.advance();
      return inner;
    }
    if (next.kind === "lbrace") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rbrace") return null;
      this.advance();
      return inner;
    }
    if (next.kind === "lbracket") {
      this.advance();
      const inner = this.parseAddSub();
      if (!inner || this.peek()?.kind !== "rbracket") return null;
      this.advance();
      return inner;
    }

    // Unparenthesized prefix argument: e.g. `\sin\theta`, `\sin 30^\circ`, `\sin\frac{\pi}{6}`, `\sin 2\theta`, `\sin\omega t`, `\cos 2\omega t`
    let arg = this.parsePow();
    if (!arg) return null;

    if (arg.type === "num") {
      const after = this.peek();
      if (
        (after?.kind === "sym" && (ANGLE_BASES.has(after.base) || after.base === "\\omega" || after.base === "k"))
        || after?.kind === "const"
      ) {
        const second = this.parsePow();
        if (!second) return null;
        const extendedSecond = this.tryExtendPhaseProduct(second);
        arg = { type: "bin", op: "*", left: arg, right: extendedSecond };
      }
    } else {
      arg = this.tryExtendPhaseProduct(arg);
    }

    // If another implicit factor immediately follows an unparenthesized function argument
    // (e.g. `\sin ax`, `\ln ab`), mark ambiguity so a mismatch degrades to `no_match` instead of `contradictory`.
    // Keep standard angle-variable trig products like `\sin\alpha\cos\beta` unambiguous.
    const trailing = this.peek();
    if (
      trailing
      && this.canStartImplicitFactor(trailing)
      && trailing.kind !== "func"
    ) {
      this.hasAmbiguousUnparenthesizedFuncArg = true;
    }

    return arg;
  }
}

function isLiteralZero(node: ExprNode): boolean {
  if (node.type === "num") return node.value === 0;
  if (node.type === "unary") return isLiteralZero(node.arg);
  return false;
}

function collectVariables(
  node: ExprNode,
  syntacticVars: Set<string>,
  nonZeroCoefficientVars: Set<string>,
  underZeroMultiplier = false
): void {
  switch (node.type) {
    case "num":
    case "const":
      return;
    case "var":
      syntacticVars.add(node.name);
      if (!underZeroMultiplier) {
        nonZeroCoefficientVars.add(node.name);
      }
      return;
    case "unary":
      collectVariables(node.arg, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      return;
    case "sqrt":
      collectVariables(node.arg, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      return;
    case "root":
      collectVariables(node.degree, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      collectVariables(node.arg, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      return;
    case "func":
      collectVariables(node.arg, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      return;
    case "pow":
      collectVariables(node.base, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier || isLiteralZero(node.base));
      collectVariables(node.exp, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier || isLiteralZero(node.base));
      return;
    case "bin": {
      if (node.op === "*") {
        const zeroProduct = underZeroMultiplier || isLiteralZero(node.left) || isLiteralZero(node.right);
        collectVariables(node.left, syntacticVars, nonZeroCoefficientVars, zeroProduct);
        collectVariables(node.right, syntacticVars, nonZeroCoefficientVars, zeroProduct);
      } else if (node.op === "/") {
        const zeroNumerator = underZeroMultiplier || isLiteralZero(node.left);
        collectVariables(node.left, syntacticVars, nonZeroCoefficientVars, zeroNumerator);
        // Denominator variables remain domain-relevant even when numerator is 0
        collectVariables(node.right, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      } else {
        collectVariables(node.left, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
        collectVariables(node.right, syntacticVars, nonZeroCoefficientVars, underZeroMultiplier);
      }
      return;
    }
  }
}

function evaluateAst(node: ExprNode, env: ReadonlyMap<string, number>): number {
  switch (node.type) {
    case "num":
    case "const":
      return node.value;
    case "var": {
      const v = env.get(node.name);
      return v === undefined ? Number.NaN : v;
    }
    case "unary": {
      const v = evaluateAst(node.arg, env);
      return node.op === "-" ? -v : v;
    }
    case "sqrt": {
      const v = evaluateAst(node.arg, env);
      return v < 0 ? Number.NaN : Math.sqrt(v);
    }
    case "root": {
      const deg = evaluateAst(node.degree, env);
      const arg = evaluateAst(node.arg, env);
      if (!Number.isFinite(deg) || Math.abs(deg) < 1e-12) return Number.NaN;
      if (arg < 0) {
        const rounded = Math.round(deg);
        if (Math.abs(deg - rounded) < 1e-12 && Math.abs(rounded % 2) === 1) {
          return -((-arg) ** (1 / rounded));
        }
        return Number.NaN;
      }
      return arg ** (1 / deg);
    }
    case "pow": {
      const b = evaluateAst(node.base, env);
      const e = evaluateAst(node.exp, env);
      if (!Number.isFinite(b) || !Number.isFinite(e)) return Number.NaN;
      if (b === 0 && e <= 0) return Number.NaN;
      if (b < 0 && !Number.isInteger(e)) {
        // Align odd-denominator rational powers (e.g. 1/3, 2/3, 1/5) with real odd roots
        for (const denom of [3, 5, 7, 9]) {
          const numer = Math.round(e * denom);
          if (Math.abs(e * denom - numer) < 1e-12) {
            const sign = Math.abs(numer) % 2 === 1 ? -1 : 1;
            return sign * ((-b) ** (numer / denom));
          }
        }
        return Number.NaN;
      }
      return b ** e;
    }
    case "func": {
      const a = evaluateAst(node.arg, env);
      if (!Number.isFinite(a)) return Number.NaN;
      switch (node.name) {
        case "sin":
          return Math.sin(a);
        case "cos":
          return Math.cos(a);
        case "tan":
          return Math.abs(Math.cos(a)) < 1e-12 ? Number.NaN : Math.tan(a);
        case "cot":
          return Math.abs(Math.sin(a)) < 1e-12 ? Number.NaN : Math.cos(a) / Math.sin(a);
        case "sec":
          return Math.abs(Math.cos(a)) < 1e-12 ? Number.NaN : 1 / Math.cos(a);
        case "csc":
          return Math.abs(Math.sin(a)) < 1e-12 ? Number.NaN : 1 / Math.sin(a);
        case "arcsin":
          return a < -1 || a > 1 ? Number.NaN : Math.asin(a);
        case "arccos":
          return a < -1 || a > 1 ? Number.NaN : Math.acos(a);
        case "arctan":
          return Math.atan(a);
        case "ln":
          return a <= 0 ? Number.NaN : Math.log(a);
        case "log":
          return a <= 0 ? Number.NaN : Math.log10(a);
        case "exp":
          return Math.exp(a);
      }
    }
    case "bin": {
      const l = evaluateAst(node.left, env);
      const r = evaluateAst(node.right, env);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return Number.NaN;
      switch (node.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          return Math.abs(r) < 1e-14 ? Number.NaN : l / r;
      }
    }
  }
}

function splitMix32(seed: number): number {
  let z = (seed + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}

function hashVariableSeed(varName: string, probeIndex: number, nonce: number): number {
  let h = (0x811c9dc5 ^ Math.imul(probeIndex + 1, 0x27d4eb2d) ^ Math.imul(nonce + 1, 0x165667b1)) >>> 0;
  for (let i = 0; i < varName.length; i += 1) {
    h ^= varName.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function deterministicUnitFloat(varName: string, probeIndex: number, nonce: number): number {
  const baseSeed = hashVariableSeed(varName, probeIndex, nonce);
  const hi = splitMix32(baseSeed) >>> 5; // 27 bits
  const lo = splitMix32(baseSeed ^ 0x6d2b79f5) >>> 6; // 26 bits
  // Combine into full 53-bit mantissa precision in (0, 1) and perturb by irrational sqrt2 fractional offset
  const raw53 = (hi * 67108864 + lo + 0.5) / 9007199254740992;
  const irrationalShift = ((probeIndex + 1) * Math.SQRT2 + (nonce + 1) * Math.SQRT1_2) % 1;
  return (raw53 + irrationalShift) % 1;
}

const SPECIAL_ANGLES = [
  Math.PI / 6,
  Math.PI / 4,
  Math.PI / 3,
  Math.PI / 8,
  (3 * Math.PI) / 8,
  0.5,
  1.0
];

type AdaptiveProbeMode = "default" | "unit_fraction" | "staggered_high_upper" | "staggered_high_lower";

function buildProbeEnvironment(
  sortedVars: readonly string[],
  probeIndex: number,
  mode: AdaptiveProbeMode = "default"
): Map<string, number> {
  const env = new Map<string, number>();
  const usedAngles: number[] = [];
  const usedScalars: number[] = [];

  for (let idx = 0; idx < sortedVars.length; idx += 1) {
    const v = sortedVars[idx]!;
    if (isAngleVariableName(v)) {
      // Strictly inside (0.29, 1.19) rad, avoiding special angles and sibling angle collisions
      let chosen = 0.31;
      for (let nonce = 0; nonce < 64; nonce += 1) {
        const u = deterministicUnitFloat(v, probeIndex, nonce);
        const candidate = 0.305 + u * (1.175 - 0.305);
        const nearSpecial = SPECIAL_ANGLES.some((sa) => Math.abs(candidate - sa) < 0.025);
        const nearSibling = usedAngles.some((ua) => Math.abs(candidate - ua) < 0.035);
        chosen = candidate;
        if (!nearSpecial && !nearSibling) break;
      }
      usedAngles.push(chosen);
      env.set(v, chosen);
    } else if (mode === "unit_fraction") {
      // Fractional domain (0.13, 0.87) for \arcsin(\mu), \arccos(x), \sqrt{1 - v^2/c^2}, etc.
      let chosen = 0.37;
      for (let nonce = 0; nonce < 64; nonce += 1) {
        const u = deterministicUnitFloat(v, probeIndex + 100, nonce);
        const candidate = 0.13 + u * (0.87 - 0.13);
        const nearHalf = Math.abs(candidate - 0.5) < 0.03;
        const nearSibling = usedScalars.some((us) => Math.abs(candidate - us) < 0.03);
        chosen = candidate;
        if (!nearHalf && !nearSibling) break;
      }
      usedScalars.push(chosen);
      env.set(v, chosen);
    } else if (mode === "staggered_high_upper" || mode === "staggered_high_lower") {
      // Staggered magnitudes so expressions like \sqrt{R^2 - r^2} or \sqrt{M - m} land in real domain
      const isUpperCaseLead = /^[A-Z]/.test(v);
      const useHighBand = mode === "staggered_high_upper"
        ? (isUpperCaseLead || (sortedVars.length >= 2 && idx % 2 === 0 && !sortedVars.some((sv) => /^[A-Z]/.test(sv))))
        : (!isUpperCaseLead && idx % 2 === 1);
      const lo = useHighBand ? 4.3 : 0.23;
      const hi = useHighBand ? 8.7 : 0.87;
      let chosen = (lo + hi) / 2;
      for (let nonce = 0; nonce < 64; nonce += 1) {
        const u = deterministicUnitFloat(v, probeIndex + 200, nonce);
        const candidate = lo + u * (hi - lo);
        const nearSibling = usedScalars.some((us) => Math.abs(candidate - us) < 0.04);
        chosen = candidate;
        if (!nearSibling) break;
      }
      usedScalars.push(chosen);
      env.set(v, chosen);
    } else {
      // Positive irrational probe in [1.17, 6.83], avoiding integers (especially 0, 1, 2) and sibling collisions
      let chosen = 1.37;
      for (let nonce = 0; nonce < 64; nonce += 1) {
        const u = deterministicUnitFloat(v, probeIndex, nonce);
        const candidate = 1.17 + u * (6.83 - 1.17);
        const nearestHalfInt = Math.round(candidate * 2) / 2;
        const nearSimpleRational = Math.abs(candidate - nearestHalfInt) < 0.06;
        const nearSibling = usedScalars.some((us) => Math.abs(candidate - us) < 0.07);
        chosen = candidate;
        if (!nearSimpleRational && !nearSibling) break;
      }
      usedScalars.push(chosen);
      env.set(v, chosen);
    }
  }

  return env;
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function parseSingleVariableLhs(lhsRaw: string | null): { hasLhs: boolean; varName: string | null } {
  if (!lhsRaw) return { hasLhs: false, varName: null };
  const cleaned = normalizeSymbolicFragment(lhsRaw, false);
  if (!cleaned) return { hasLhs: true, varName: null };
  const tokens = tokenizeSymbolic(cleaned);
  if (!tokens) return { hasLhs: true, varName: null };
  const ast = new SymbolicParser(tokens).parseComplete();
  if (!ast || ast.type !== "var") {
    return { hasLhs: true, varName: null };
  }
  return { hasLhs: true, varName: ast.name };
}

export interface ParsedSymbolicExpression {
  ast: ExprNode;
  syntacticVars: Set<string>;
  activeVars: Set<string>;
  hasLhs: boolean;
  lhsVarName: string | null;
  hasAmbiguousUnparenthesizedFuncArg: boolean;
  hasAmbiguousSlashDenominator: boolean;
}

export function parseSymbolicPhysicsExpression(
  raw: string,
  stripOptionalCompositeUnit = false
): ParsedSymbolicExpression | null {
  const prep = preprocessSymbolicInput(raw, stripOptionalCompositeUnit);
  if (!prep) return null;
  const tokens = tokenizeSymbolic(prep.rhs);
  if (!tokens) return null;
  const parser = new SymbolicParser(tokens);
  const ast = parser.parseComplete();
  if (!ast) return null;

  const lhsInfo = parseSingleVariableLhs(prep.lhsRaw);
  const syntacticVars = new Set<string>();
  const activeVars = new Set<string>();
  collectVariables(ast, syntacticVars, activeVars);

  return {
    ast,
    syntacticVars,
    activeVars,
    hasLhs: lhsInfo.hasLhs,
    lhsVarName: lhsInfo.varName,
    hasAmbiguousUnparenthesizedFuncArg: parser.hasAmbiguousUnparenthesizedFuncArg,
    hasAmbiguousSlashDenominator: parser.hasAmbiguousSlashDenominator
  };
}

/**
 * Evaluates a constant (zero-variable) parsed symbolic expression to a finite number.
 * Returns null if the expression cannot be parsed or still contains unresolved variables.
 */
export function evaluateConstantSymbolicExpression(raw: string): number | null {
  const parsed = parseSymbolicPhysicsExpression(raw, false);
  if (!parsed || parsed.activeVars.size > 0) return null;
  const value = evaluateAst(parsed.ast, new Map());
  return Number.isFinite(value) ? value : null;
}

const REQUIRED_PROBES = 6;
const MAX_PROBE_SEEDS = 24;
const ADAPTIVE_PROBE_SEEDS = 12;

/**
 * Zero-dependency deterministic multi-point irrational probing verifier for symbolic physics formulas.
 *
 * Safety invariants:
 * 1. Only activates when BOTH expressions contain >= 1 active symbolic physics variable
 *    (pure numeric scalars / radicals stay on exact rational & sig-fig precision paths).
 * 2. Enforces free-variable set equality (`Vars(E_s) == Vars(E_r)`, allowing only literal `0 * var` elimination).
 * 3. When both sides specify an explicit single-variable LHS, enforces case/subscript-sensitive LHS equality.
 * 4. Evaluates K = 6 deterministic positive irrational / non-special radian probes (with adaptive fractional/staggered fallback):
 *    - all 6 finite & relDiff < 1e-9 -> `"equivalent"`
 *    - all 6 finite & relSum < 1e-9 with |v_r| > 1e-9 -> `"sign_inverted"`
 *    - identical syntactic variable set & >= 4 finite probes with relDiff > 1e-3 -> `"contradictory"`
 *      (downgraded to `"no_match"` when unparenthesized multi-factor trig/log or linear slash ambiguity is present)
 */
export function compareSymbolicExpressionsByProbing(
  studentRaw: string,
  refRaw: string,
  stripOptionalCompositeUnit = false
): SymbolicProbeVerdict {
  const studentParsed = parseSymbolicPhysicsExpression(studentRaw, stripOptionalCompositeUnit);
  const refParsed = parseSymbolicPhysicsExpression(refRaw, false);
  if (!studentParsed || !refParsed) {
    return "no_match";
  }

  // LHS Consistency Guard: allow stripping LHS when only one side provides it,
  // but when BOTH sides specify an explicit single-variable LHS, require exact match (case & subscript sensitive).
  if (studentParsed.hasLhs && refParsed.hasLhs) {
    if (!studentParsed.lhsVarName || !refParsed.lhsVarName || studentParsed.lhsVarName !== refParsed.lhsVarName) {
      return "no_match";
    }
  }

  // Safety Guard: require at least 1 active symbolic physics variable on both sides
  if (studentParsed.activeVars.size === 0 || refParsed.activeVars.size === 0) {
    return "no_match";
  }

  const identicalSyntacticVars = sameStringSet(studentParsed.syntacticVars, refParsed.syntacticVars);
  const identicalActiveVars = sameStringSet(studentParsed.activeVars, refParsed.activeVars);

  // Free Variable Set Equality Guard: unless eliminated by literal constant 0, variable sets must match
  if (!identicalSyntacticVars && !identicalActiveVars) {
    return "no_match";
  }

  const allVarsSorted = [...new Set([...studentParsed.syntacticVars, ...refParsed.syntacticVars])].sort();
  const validPairs: Array<{ vs: number; vr: number }> = [];
  let sawAsymmetricDomainNaN = false;

  const runProbeBatch = (count: number, modeSelector: (idx: number) => AdaptiveProbeMode) => {
    for (let seed = 0; seed < count && validPairs.length < REQUIRED_PROBES; seed += 1) {
      const env = buildProbeEnvironment(allVarsSorted, seed, modeSelector(seed));
      const vs = evaluateAst(studentParsed.ast, env);
      const vr = evaluateAst(refParsed.ast, env);
      const sFinite = Number.isFinite(vs);
      const rFinite = Number.isFinite(vr);

      if (sFinite && rFinite) {
        validPairs.push({ vs, vr });
      } else if (sFinite !== rFinite) {
        sawAsymmetricDomainNaN = true;
      }
    }
  };

  runProbeBatch(MAX_PROBE_SEEDS, () => "default");

  // Feasible-domain adaptive probing: if all 24 default [1.17, 6.83] rounds returned NaN symmetrically,
  // append 12 rounds across (0.13, 0.87) fractional domain and staggered magnitudes (e.g. \arcsin(\mu), \sqrt{R^2-r^2}).
  if (validPairs.length === 0 && !sawAsymmetricDomainNaN) {
    runProbeBatch(ADAPTIVE_PROBE_SEEDS, (seed) => {
      if (seed < 6) return "unit_fraction";
      return seed % 2 === 0 ? "staggered_high_upper" : "staggered_high_lower";
    });
    // If fractional probes found partial hits (< REQUIRED_PROBES) without asymmetric NaN, finish remaining in staggered domain
    if (validPairs.length > 0 && validPairs.length < REQUIRED_PROBES && !sawAsymmetricDomainNaN) {
      runProbeBatch(ADAPTIVE_PROBE_SEEDS, (seed) => (seed < 6 ? "staggered_high_upper" : "unit_fraction"));
    }
  }

  if (
    !sawAsymmetricDomainNaN
    && validPairs.length === REQUIRED_PROBES
    && validPairs.every(({ vs, vr }) => Math.abs(vs - vr) / Math.max(1e-12, Math.abs(vr)) < 1e-9)
  ) {
    return "equivalent";
  }

  if (
    !sawAsymmetricDomainNaN
    && validPairs.length === REQUIRED_PROBES
    && validPairs.every(
      ({ vs, vr }) => Math.abs(vr) > 1e-9 && Math.abs(vs + vr) / Math.max(1e-12, Math.abs(vr)) < 1e-9
    )
  ) {
    return "sign_inverted";
  }

  const hasSyntaxAmbiguity =
    studentParsed.hasAmbiguousUnparenthesizedFuncArg
    || refParsed.hasAmbiguousUnparenthesizedFuncArg
    || studentParsed.hasAmbiguousSlashDenominator
    || refParsed.hasAmbiguousSlashDenominator;

  if (identicalSyntacticVars && !hasSyntaxAmbiguity) {
    const largeMismatchCount = validPairs.filter(
      ({ vs, vr }) => Math.abs(vs - vr) / Math.max(1e-12, Math.abs(vr)) > 1e-3
    ).length;
    if (largeMismatchCount >= 4) {
      return "contradictory";
    }
  }

  return "no_match";
}
