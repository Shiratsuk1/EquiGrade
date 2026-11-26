/**
 * Zero-dependency SI 7-base-dimension vector and physical unit conversion engine
 * for high-school physics grading.
 *
 * Dimension vector order: [M, L, T, I, Θ, N, J]
 *   M: mass (kg)
 *   L: length (m)
 *   T: time (s)
 *   I: electric current (A)
 *   Θ: thermodynamic temperature (K)
 *   N: amount of substance (mol)
 *   J: luminous intensity (cd)
 */

export type DimensionVector = readonly [number, number, number, number, number, number, number];

export interface ParsedPhysicalUnit {
  scaleToSI: number;
  dim: DimensionVector;
  normalized: string;
}

export type PhysicalUnitComparisonStatus =
  | "equivalent"
  | "value_mismatch"
  | "dimension_mismatch"
  | "unparseable_unit";

export interface PhysicalUnitComparisonResult {
  status: PhysicalUnitComparisonStatus;
  scaleRatio?: number;
  siValueA?: number;
  siValueB?: number;
  dimA?: DimensionVector;
  dimB?: DimensionVector;
  reason: string;
}

const ZERO_DIM: DimensionVector = [0, 0, 0, 0, 0, 0, 0];

const SI_PREFIXES: Readonly<Record<string, number>> = {
  p: 1e-12,
  n: 1e-9,
  "μ": 1e-6,
  "µ": 1e-6,
  u: 1e-6,
  m: 1e-3,
  c: 1e-2,
  d: 1e-1,
  k: 1e3,
  M: 1e6,
  G: 1e9
};

interface UnitSpec {
  scaleToSI: number;
  dim: DimensionVector;
  prefixable: boolean;
}

/**
 * Standard high-school physics base and derived SI units.
 * High-school physics convention uses 1 eV = 1.6e-19 J.
 */
const UNIT_SPECS: Readonly<Record<string, UnitSpec>> = {
  // Base units (g is stored with 1e-3 kg so SI prefixes yield kg = 1, mg = 1e-6)
  g: { scaleToSI: 1e-3, dim: [1, 0, 0, 0, 0, 0, 0], prefixable: true },
  m: { scaleToSI: 1, dim: [0, 1, 0, 0, 0, 0, 0], prefixable: true },
  s: { scaleToSI: 1, dim: [0, 0, 1, 0, 0, 0, 0], prefixable: true },
  A: { scaleToSI: 1, dim: [0, 0, 0, 1, 0, 0, 0], prefixable: true },
  K: { scaleToSI: 1, dim: [0, 0, 0, 0, 1, 0, 0], prefixable: true },
  mol: { scaleToSI: 1, dim: [0, 0, 0, 0, 0, 1, 0], prefixable: true },
  cd: { scaleToSI: 1, dim: [0, 0, 0, 0, 0, 0, 1], prefixable: true },

  // Derived & accepted high-school physics units
  N: { scaleToSI: 1, dim: [1, 1, -2, 0, 0, 0, 0], prefixable: true },
  J: { scaleToSI: 1, dim: [1, 2, -2, 0, 0, 0, 0], prefixable: true },
  W: { scaleToSI: 1, dim: [1, 2, -3, 0, 0, 0, 0], prefixable: true },
  Pa: { scaleToSI: 1, dim: [1, -1, -2, 0, 0, 0, 0], prefixable: true },
  Hz: { scaleToSI: 1, dim: [0, 0, -1, 0, 0, 0, 0], prefixable: true },
  C: { scaleToSI: 1, dim: [0, 0, 1, 1, 0, 0, 0], prefixable: true },
  V: { scaleToSI: 1, dim: [1, 2, -3, -1, 0, 0, 0], prefixable: true },
  "Ω": { scaleToSI: 1, dim: [1, 2, -3, -2, 0, 0, 0], prefixable: true },
  ohm: { scaleToSI: 1, dim: [1, 2, -3, -2, 0, 0, 0], prefixable: false },
  F: { scaleToSI: 1, dim: [-1, -2, 4, 2, 0, 0, 0], prefixable: true },
  T: { scaleToSI: 1, dim: [1, 0, -2, -1, 0, 0, 0], prefixable: true },
  Wb: { scaleToSI: 1, dim: [1, 2, -2, -1, 0, 0, 0], prefixable: true },
  eV: { scaleToSI: 1.6e-19, dim: [1, 2, -2, 0, 0, 0, 0], prefixable: true },
  min: { scaleToSI: 60, dim: [0, 0, 1, 0, 0, 0, 0], prefixable: false },
  h: { scaleToSI: 3600, dim: [0, 0, 1, 0, 0, 0, 0], prefixable: false },
  L: { scaleToSI: 1e-3, dim: [0, 3, 0, 0, 0, 0, 0], prefixable: true },
  rad: { scaleToSI: 1, dim: [0, 0, 0, 0, 0, 0, 0], prefixable: true }
};

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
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

type UnitToken =
  | { kind: "atom"; raw: string }
  | { kind: "one" }
  | { kind: "mul" }
  | { kind: "div" }
  | { kind: "pow"; exp: number }
  | { kind: "lparen" }
  | { kind: "rparen" };

function multiplyUnits(a: { scaleToSI: number; dim: DimensionVector }, b: { scaleToSI: number; dim: DimensionVector }) {
  return {
    scaleToSI: a.scaleToSI * b.scaleToSI,
    dim: [
      a.dim[0] + b.dim[0],
      a.dim[1] + b.dim[1],
      a.dim[2] + b.dim[2],
      a.dim[3] + b.dim[3],
      a.dim[4] + b.dim[4],
      a.dim[5] + b.dim[5],
      a.dim[6] + b.dim[6]
    ] as DimensionVector
  };
}

function powerUnit(u: { scaleToSI: number; dim: DimensionVector }, exp: number) {
  return {
    scaleToSI: u.scaleToSI ** exp,
    dim: [
      u.dim[0] * exp,
      u.dim[1] * exp,
      u.dim[2] * exp,
      u.dim[3] * exp,
      u.dim[4] * exp,
      u.dim[5] * exp,
      u.dim[6] * exp
    ] as DimensionVector
  };
}

export function sameDimensionVector(a: DimensionVector, b: DimensionVector): boolean {
  return (
    a[0] === b[0]
    && a[1] === b[1]
    && a[2] === b[2]
    && a[3] === b[3]
    && a[4] === b[4]
    && a[5] === b[5]
    && a[6] === b[6]
  );
}

function resolveUnitAtom(rawAtom: string): { scaleToSI: number; dim: DimensionVector } | null {
  const exact = UNIT_SPECS[rawAtom];
  if (exact) {
    return { scaleToSI: exact.scaleToSI, dim: exact.dim };
  }
  if (rawAtom.length >= 2) {
    const prefixChar = rawAtom[0]!;
    const prefixScale = SI_PREFIXES[prefixChar];
    if (prefixScale !== undefined) {
      const baseName = rawAtom.slice(1);
      const baseSpec = UNIT_SPECS[baseName];
      if (baseSpec && baseSpec.prefixable) {
        return {
          scaleToSI: prefixScale * baseSpec.scaleToSI,
          dim: baseSpec.dim
        };
      }
    }
  }
  return null;
}

function preprocessUnitText(raw: string): string {
  let s = raw
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (seq) => {
      const mapped = [...seq].map((ch) => SUPERSCRIPT_MAP[ch] ?? ch).join("");
      return `^{${mapped}}`;
    })
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:left|right|displaystyle|textstyle)\b/g, "")
    .replace(/\\(?:Omega|ohm)\b/g, "Ω")
    .replace(/\\mu\b/g, "μ")
    .replace(/\\(?:cdot|times)\b/g, "·")
    .replace(/\\(?:quad|qquad|,|;|:|!|\s)/g, " ")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[·⋅∙×*]/g, "*")
    .trim();

  for (let i = 0; i < 3; i += 1) {
    s = s
      .replace(/\\(?:mathrm|text|textrm|operatorname)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, "($1)/($2)");
  }

  return s.replace(/\s+/g, " ").trim();
}

function tokenizeUnitExpression(cleaned: string): UnitToken[] | null {
  if (!cleaned || cleaned.length > 120) return null;
  const tokens: UnitToken[] = [];
  let i = 0;

  while (i < cleaned.length) {
    const ch = cleaned[i]!;
    if (ch === " ") {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === "*") {
      tokens.push({ kind: "mul" });
      i += 1;
      continue;
    }
    if (ch === "/") {
      tokens.push({ kind: "div" });
      i += 1;
      continue;
    }
    if (ch === "^") {
      const expMatch = /^\^\s*(?:\{\s*([+-]?\d+)\s*\}|\(\s*([+-]?\d+)\s*\)|([+-]?\d+))/.exec(cleaned.slice(i));
      if (!expMatch) return null;
      const expStr = expMatch[1] ?? expMatch[2] ?? expMatch[3];
      const exp = Number(expStr);
      if (!Number.isInteger(exp) || Math.abs(exp) > 12) return null;
      tokens.push({ kind: "pow", exp });
      i += expMatch[0].length;
      continue;
    }
    if (ch === "1" && (i + 1 === cleaned.length || !/\d/.test(cleaned[i + 1]!))) {
      // Allow leading reciprocal notation like "1/s" or "1/(m*s)"
      tokens.push({ kind: "one" });
      i += 1;
      continue;
    }
    if (/[A-Za-zμµΩ]/.test(ch)) {
      const atomMatch = /^[A-Za-zμµΩ]+/.exec(cleaned.slice(i));
      if (!atomMatch) return null;
      tokens.push({ kind: "atom", raw: atomMatch[0] });
      i += atomMatch[0].length;
      continue;
    }
    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

class UnitExpressionParser {
  private pos = 0;
  private atomCount = 0;

  constructor(private readonly tokens: readonly UnitToken[]) {}

  parse(): { scaleToSI: number; dim: DimensionVector } | null {
    const res = this.parseProduct();
    if (!res || this.pos !== this.tokens.length || this.atomCount === 0) {
      return null;
    }
    return res;
  }

  private peek(): UnitToken | undefined {
    return this.tokens[this.pos];
  }

  private advance(): UnitToken | undefined {
    const tok = this.tokens[this.pos];
    this.pos += 1;
    return tok;
  }

  private parseProduct(): { scaleToSI: number; dim: DimensionVector } | null {
    let acc = this.parseFactor();
    if (!acc) return null;

    while (true) {
      const next = this.peek();
      if (!next) break;
      if (next.kind === "mul") {
        this.advance();
        const rhs = this.parseFactor();
        if (!rhs) return null;
        acc = multiplyUnits(acc, rhs);
        continue;
      }
      if (next.kind === "div") {
        this.advance();
        const rhs = this.parseFactor();
        if (!rhs) return null;
        acc = multiplyUnits(acc, powerUnit(rhs, -1));
        continue;
      }
      // Allow implicit multiplication ONLY before a parenthesized group or after a closing paren
      // or when an explicit exponent separates adjacent unit atoms (e.g. "m s^{-2}" or "kg m s^{-2}")
      if (next.kind === "atom" || next.kind === "lparen") {
        const rhs = this.parseFactor();
        if (!rhs) return null;
        acc = multiplyUnits(acc, rhs);
        continue;
      }
      break;
    }

    return acc;
  }

  private parseFactor(): { scaleToSI: number; dim: DimensionVector } | null {
    let base: { scaleToSI: number; dim: DimensionVector } | null = null;
    const tok = this.peek();
    if (!tok) return null;

    if (tok.kind === "one") {
      this.advance();
      base = { scaleToSI: 1, dim: ZERO_DIM };
    } else if (tok.kind === "lparen") {
      this.advance();
      base = this.parseProduct();
      if (!base || this.peek()?.kind !== "rparen") return null;
      this.advance();
    } else if (tok.kind === "atom") {
      this.advance();
      const resolved = resolveUnitAtom(tok.raw);
      if (!resolved) return null;
      this.atomCount += 1;
      base = resolved;
    } else {
      return null;
    }

    const next = this.peek();
    if (next?.kind === "pow") {
      this.advance();
      return powerUnit(base, next.exp);
    }

    return base;
  }
}

/**
 * Parses an explicit physical unit expression (e.g. "m/s^2", "km/h", "N·m", "V/m", "eV")
 * into its SI scale factor and 7-component SI dimension vector.
 * Returns null if the expression is empty or contains unknown tokens.
 */
export function parsePhysicalUnitExpression(raw: string): ParsedPhysicalUnit | null {
  const cleaned = preprocessUnitText(raw);
  if (!cleaned) return null;
  const tokens = tokenizeUnitExpression(cleaned);
  if (!tokens) return null;
  const parsed = new UnitExpressionParser(tokens).parse();
  if (!parsed || !Number.isFinite(parsed.scaleToSI) || parsed.scaleToSI <= 0) {
    return null;
  }
  return {
    scaleToSI: parsed.scaleToSI,
    dim: parsed.dim,
    normalized: cleaned.replace(/\s+/g, "")
  };
}

/**
 * Compares two physical scalar values paired with explicit unit strings using SI dimensional analysis.
 */
export function comparePhysicalUnitValues(
  valA: number,
  unitA: string,
  valB: number,
  unitB: string,
  options?: { relTolerance?: number; absTolerance?: number }
): PhysicalUnitComparisonResult {
  if (!Number.isFinite(valA) || !Number.isFinite(valB)) {
    return {
      status: "unparseable_unit",
      reason: "待比较的物理数值无效"
    };
  }
  const parsedA = parsePhysicalUnitExpression(unitA);
  const parsedB = parsePhysicalUnitExpression(unitB);
  if (!parsedA || !parsedB) {
    return {
      status: "unparseable_unit",
      reason: `单位无法解析为标准 SI 量纲（"${unitA}" vs "${unitB}"）`
    };
  }

  if (!sameDimensionVector(parsedA.dim, parsedB.dim)) {
    return {
      status: "dimension_mismatch",
      dimA: parsedA.dim,
      dimB: parsedB.dim,
      reason: `物理量纲不一致（${parsedA.normalized} [${parsedA.dim.join(",")}] vs ${parsedB.normalized} [${parsedB.dim.join(",")}]）`
    };
  }

  const siValueA = valA * parsedA.scaleToSI;
  const siValueB = valB * parsedB.scaleToSI;
  const scaleRatio = parsedA.scaleToSI / parsedB.scaleToSI;
  const relTol = options?.relTolerance ?? 1e-6;
  const absTol = options?.absTolerance ?? 1e-12;
  const diff = Math.abs(siValueA - siValueB);
  const denom = Math.max(Math.abs(siValueA), Math.abs(siValueB));
  const equal = denom === 0 ? diff <= absTol : diff / denom <= relTol;

  if (equal) {
    return {
      status: "equivalent",
      scaleRatio,
      siValueA,
      siValueB,
      dimA: parsedA.dim,
      dimB: parsedB.dim,
      reason: `同量纲单位换算后物理量值相等（${valA} ${parsedA.normalized} == ${valB} ${parsedB.normalized}）`
    };
  }

  return {
    status: "value_mismatch",
    scaleRatio,
    siValueA,
    siValueB,
    dimA: parsedA.dim,
    dimB: parsedB.dim,
    reason: `同量纲单位换算后物理量值不等（${valA} ${parsedA.normalized} -> ${siValueA} SI vs ${valB} ${parsedB.normalized} -> ${siValueB} SI）`
  };
}
