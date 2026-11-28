import type {
  BandDefinition,
  FinalAnswerRule,
  NextGenConflictTrigger,
  Rubric,
  SubquestionRubric
} from "../../../shared/types.js";
import {
  ENGLISH_APPLICATION_FIVE_BAND_MATRIX,
  ENGLISH_CONTINUATION_FIVE_BAND_MATRIX,
  ENGLISH_SUBJECT_PACK,
  ENGLISH_UK_US_EQUIVALENT_GROUPS
} from "../../../shared/subjectPacks/packs/english.js";
import type { PhysicsAnswerComparisonStatus } from "../../physicsAnswerEquivalence.js";
import type { SymbolicPrecheckSummary } from "../types.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

export interface EnglishChoiceVerifyResult {
  domain: "choice" | "boolean";
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  canonicalStudent?: string;
  matchedRuleIndex?: number;
  outOfDomain?: boolean;
}

export interface CursiveConfusionHit {
  tokenIndex: number;
  studentSeq: string;
  referenceSeq: string;
  pairLabel: string;
}

export interface EnglishSpellingVerifyOptions {
  /** Case-sensitive literal comparison (default: true). */
  caseSensitive?: boolean;
  /** Enable controlled UK/US spelling equivalence table (default: true). */
  allowUkUsEquivalents?: boolean;
  /** Additional equivalence groups. */
  extraEquivalentGroups?: readonly (readonly string[])[];
  /** Strip surrounding trailing punctuation like `.` or `,` (default: true). */
  stripSurroundingPunctuation?: boolean;
}

export interface EnglishSpellingVerifyResult {
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  normalizedStudent: string;
  normalizedReference: string;
  matchedRuleIndex?: number;
  usedUkUsEquivalents: Array<{ studentWord: string; referenceWord: string }>;
  caseMismatchOnly: boolean;
  cursiveConfusions: CursiveConfusionHit[];
  vetoReason?: string;
}

export type ErrorCorrectionOpKind = "delete" | "insert" | "replace";

export interface ParsedErrorCorrectionOp {
  kind: ErrorCorrectionOpKind;
  oldWord?: string;
  newWord?: string;
  anchorWord?: string;
  raw: string;
}

export interface EnglishErrorCorrectionVerifyResult {
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  studentOp: ParsedErrorCorrectionOp | null;
  referenceOp: ParsedErrorCorrectionOp;
  matchedRuleIndex?: number;
  vetoReason?: string;
}

export type EnglishEssayTaskType = "application_15" | "continuation_25" | "custom";

function unwrapTextWrappers(raw: string): string {
  let s = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/[’‘`]/g, "'")
    .replace(/[–—−]/g, "-")
    .trim();
  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\(?:text|textrm|mathrm|mathbf)\s*\{([^{}]*)\}/g, "$1");
  }
  return s.trim();
}

function normalizeEnglishTokenText(raw: string, stripSurroundingPunctuation = true): string {
  let s = unwrapTextWrappers(raw).replace(/\s+/g, " ").trim();
  if (stripSurroundingPunctuation) {
    s = s.replace(/^[.,;:!?()[\]{}"“”]+|[.,;:!?()[\]{}"“”]+$/g, "").trim();
  }
  return s;
}

function buildUkUsLookup(
  groups: readonly (readonly string[])[]
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const group of groups) {
    const words = group.map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (words.length < 2) continue;
    for (const w of words) {
      let set = map.get(w);
      if (!set) {
        set = new Set<string>();
        map.set(w, set);
      }
      for (const peer of words) {
        if (peer !== w) set.add(peer);
      }
    }
  }
  return map;
}

const DEFAULT_UK_US_LOOKUP = buildUkUsLookup(ENGLISH_UK_US_EQUIVALENT_GROUPS);

function classifyCasePattern(word: string): "lower" | "capitalized" | "upper" | "mixed" {
  if (word === word.toLowerCase()) return "lower";
  if (word === word.toUpperCase()) return "upper";
  if (word.length > 0 && word[0] === word[0]!.toUpperCase() && word.slice(1) === word.slice(1)!.toLowerCase()) {
    return "capitalized";
  }
  return "mixed";
}

function areCasePatternsCompatible(studentWord: string, referenceWord: string): boolean {
  const stuPattern = classifyCasePattern(studentWord);
  const refPattern = classifyCasePattern(referenceWord);
  if (stuPattern === refPattern) return true;
  // Single-letter words like "I"
  if (studentWord.length === 1 && referenceWord.length === 1) {
    return studentWord === referenceWord;
  }
  return false;
}

const CURSIVE_SUBSTITUTION_PAIRS: ReadonlyArray<{ a: string; b: string; label: string }> = [
  { a: "u", b: "n", label: "u/n" },
  { a: "a", b: "o", label: "a/o" },
  { a: "r", b: "v", label: "r/v" },
  { a: "e", b: "c", label: "e/c" },
  { a: "cl", b: "d", label: "cl/d" },
  { a: "m", b: "rn", label: "m/rn" },
  { a: "i", b: "l", label: "i/l" }
];

/**
 * Checks whether `studentWord` and `referenceWord` (case-insensitive) differ solely by
 * 1 to 2 cursive-handwriting confusion pairs (`u/n`, `a/o`, `r/v`, `e/c`, `cl/d`, `m/rn`, `i/l`).
 */
export function detectCursiveConfusionPairs(
  studentWord: string,
  referenceWord: string,
  tokenIndex = 0,
  maxSubstitutions = 2
): CursiveConfusionHit[] {
  const stu = studentWord.toLowerCase();
  const ref = referenceWord.toLowerCase();
  if (!stu || !ref || stu === ref) return [];
  if (Math.abs(stu.length - ref.length) > maxSubstitutions) return [];

  const hits: CursiveConfusionHit[] = [];

  const dfs = (si: number, ri: number, used: number): boolean => {
    if (si === stu.length && ri === ref.length) {
      return used > 0;
    }
    if (si < stu.length && ri < ref.length && stu[si] === ref[ri]) {
      if (dfs(si + 1, ri + 1, used)) return true;
    }
    if (used >= maxSubstitutions) return false;

    for (const pair of CURSIVE_SUBSTITUTION_PAIRS) {
      if (stu.startsWith(pair.a, si) && ref.startsWith(pair.b, ri)) {
        hits.push({ tokenIndex, studentSeq: pair.a, referenceSeq: pair.b, pairLabel: pair.label });
        if (dfs(si + pair.a.length, ri + pair.b.length, used + 1)) return true;
        hits.pop();
      }
      if (stu.startsWith(pair.b, si) && ref.startsWith(pair.a, ri)) {
        hits.push({ tokenIndex, studentSeq: pair.b, referenceSeq: pair.a, pairLabel: pair.label });
        if (dfs(si + pair.b.length, ri + pair.a.length, used + 1)) return true;
        hits.pop();
      }
    }
    return false;
  };

  return dfs(0, 0, 0) ? hits : [];
}

/**
 * Verifies English 7-choose-5 (`A-G`) choices and True/False (`T/F`) boolean blanks.
 * Safely disambiguates bare `F` (choice option vs boolean False) using reference rules & choiceDomainPattern.
 */
export function verifyEnglishChoiceOrBoolean(
  studentExpr: string,
  rules: readonly FinalAnswerRule[],
  options?: { choiceDomainPattern?: string }
): EnglishChoiceVerifyResult | null {
  if (rules.length === 0) return null;

  const parseBoolean = (raw: string): "T" | "F" | null => {
    const cleaned = raw
      .normalize("NFKC")
      .replace(/[\s.。()（）[\]{}$\\]/g, "")
      .toUpperCase();
    if (/^(?:T|TRUE|对|正确|✓|✔|√)$/.test(cleaned)) return "T";
    if (/^(?:F|FALSE|错|错误|✗|✘|×)$/.test(cleaned)) return "F";
    return null;
  };

  const refBools = rules.map((r) => parseBoolean(r.expression));
  const explicitBoolPattern = Boolean(
    options?.choiceDomainPattern && /T\|F|TRUE\|FALSE|对\|错/i.test(options.choiceDomainPattern)
  );
  const explicitChoicePattern = Boolean(
    options?.choiceDomainPattern && /\[A-[EFG]\]/i.test(options.choiceDomainPattern) && !explicitBoolPattern
  );
  const looksLikeBooleanDomain =
    !explicitChoicePattern
    && refBools.every((b) => b !== null)
    && (
      explicitBoolPattern
      || refBools.includes("T")
      || rules.some((r) => /^(?:TRUE|FALSE|对|错|正确|错误|✓|✔|√|✗|✘|×)$/i.test(r.expression.trim()))
    );

  if (looksLikeBooleanDomain) {
    const stuClean = studentExpr.trim();
    if (!stuClean) {
      return { domain: "boolean", status: "no_match", reason: "判断题作答为空白" };
    }
    const stuBool = parseBoolean(stuClean);
    if (!stuBool) {
      return {
        domain: "boolean",
        status: "contradictory",
        reason: `判断题作答 "${stuClean}" 不在合法 T/F 域内`,
        outOfDomain: true
      };
    }
    const matchedIdx = refBools.findIndex((b) => b === stuBool);
    if (matchedIdx >= 0) {
      return {
        domain: "boolean",
        status: "equivalent",
        reason: `判断题作答 (${stuBool}) 与参考答案一致`,
        canonicalStudent: stuBool,
        matchedRuleIndex: matchedIdx
      };
    }
    return {
      domain: "boolean",
      status: "contradictory",
      reason: `判断题作答 (${stuBool}) 与参考答案 (${refBools[0]}) 相反`,
      canonicalStudent: stuBool
    };
  }

  // Choice domain: 7-choose-5 (`A-G`) or custom `choiceDomainPattern`
  const choiceRegex = (() => {
    if (options?.choiceDomainPattern) {
      try {
        return new RegExp(options.choiceDomainPattern, "i");
      } catch {
        // Fallback below
      }
    }
    return /^[A-G]{1,7}$/i;
  })();

  const cleanChoice = (raw: string): string =>
    raw
      .normalize("NFKC")
      .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
      .toUpperCase();

  // Only treat as choice blank when every reference answer is a single-letter or multi-letter option code
  // (avoid misclassifying English words like "A" unless choiceDomainPattern or pure option set is present;
  // note: single-letter "a" in lowercase grammar fill-in-the-blank is an indefinite article, NOT choice A!).
  const isAllRefChoice = rules.every((r) => {
    const trimmed = r.expression.trim();
    if (/^[a-g]$/.test(trimmed) && !options?.choiceDomainPattern) {
      // Lowercase "a" is almost always an English article in grammar blanks unless explicitly configured as choice
      return false;
    }
    const cleaned = cleanChoice(trimmed);
    return cleaned.length > 0 && choiceRegex.test(cleaned) && /^[A-G]+$/.test(cleaned);
  });

  if (!isAllRefChoice) return null;

  const stuClean = cleanChoice(studentExpr);
  if (!stuClean) {
    return { domain: "choice", status: "no_match", reason: "选项作答为空白" };
  }
  if (!choiceRegex.test(stuClean)) {
    return {
      domain: "choice",
      status: "contradictory",
      reason: `英语选项作答 "${studentExpr.trim()}" 越出合法 A-G 选项域`,
      outOfDomain: true
    };
  }

  const stuCanonical = [...new Set(stuClean.split(""))].sort().join("");
  const refCanonicals = rules.map((r) => [...new Set(cleanChoice(r.expression).split(""))].sort().join(""));
  const matchedIdx = refCanonicals.findIndex((c) => c === stuCanonical);
  if (matchedIdx >= 0) {
    return {
      domain: "choice",
      status: "equivalent",
      reason: `英语选项 (${stuCanonical}) 与参考答案一致`,
      canonicalStudent: stuCanonical,
      matchedRuleIndex: matchedIdx
    };
  }
  return {
    domain: "choice",
    status: "contradictory",
    reason: `英语选项 (${stuCanonical}) 与参考答案 (${refCanonicals[0]}) 不一致`,
    canonicalStudent: stuCanonical
  };
}

/**
 * Parses Chinese Gaokao English proof-reading (短文改错) notation into a structured
 * `(kind, oldWord, newWord, anchorWord)` tuple.
 */
export function parseErrorCorrectionOperation(raw: string): ParsedErrorCorrectionOp | null {
  const s = unwrapTextWrappers(raw);
  if (!s) return null;

  // 1. Delete patterns: `\word`, `word\`, `/word/`, `~~word~~`, `删除 word`, `word -> ∅`, `[del:word]`
  const deletePatterns: RegExp[] = [
    /^\\([A-Za-z][A-Za-z'-]*)$/,
    /^([A-Za-z][A-Za-z'-]*)\\$/,
    /^\/([A-Za-z][A-Za-z'-]*)\/$/,
    /^~~\s*([A-Za-z][A-Za-z'-]*)\s*~~$/,
    /^(?:删除|删去|去掉|删掉|划去|delete|del)\s*[:：]?\s*([A-Za-z][A-Za-z'-]*)$/i,
    /^\[(?:del|delete)\s*[:：]\s*([A-Za-z][A-Za-z'-]*)\]$/i,
    /^([A-Za-z][A-Za-z'-]*)\s*(?:->|→|=>)\s*(?:∅|无|空|\(删\)|（删）|删|delete)$/i
  ];
  for (const pat of deletePatterns) {
    const m = pat.exec(s);
    if (m) {
      return { kind: "delete", oldWord: m[1]!, raw: s };
    }
  }

  // 2. Insert patterns: `^word`, `^ word`, `anchor^word`, `添加 word`, `插入 word`, `加 word`, `[ins:word]`
  const insertAnchorMatch = /^([A-Za-z][A-Za-z'-]*)\s*\^\s*([A-Za-z][A-Za-z'-]*)$/.exec(s);
  if (insertAnchorMatch) {
    return {
      kind: "insert",
      anchorWord: insertAnchorMatch[1]!,
      newWord: insertAnchorMatch[2]!,
      raw: s
    };
  }
  const insertPatterns: RegExp[] = [
    /^\^\s*([A-Za-z][A-Za-z'-]*)$/,
    /^(?:添加|插入|加上|加|补加|insert|ins)\s*[:：]?\s*([A-Za-z][A-Za-z'-]*)$/i,
    /^\[(?:ins|insert)\s*[:：]\s*([A-Za-z][A-Za-z'-]*)\]$/i
  ];
  for (const pat of insertPatterns) {
    const m = pat.exec(s);
    if (m) {
      return { kind: "insert", newWord: m[1]!, raw: s };
    }
  }

  // 3. Replace patterns: `old -> new`, `old\ -> new`, `~~old~~ -> new`, `~~old~~ new`, `old\ new`, `把 old 改为 new`
  const replacePatterns: RegExp[] = [
    /^(?:~~\s*|\\)?([A-Za-z][A-Za-z'\-\s]*?)(?:\s*~~|\\|\/)?\s*(?:->|→|=>)\s*([A-Za-z][A-Za-z'\-\s]*)$/,
    /^~~\s*([A-Za-z][A-Za-z'-]*)\s*~~\s+([A-Za-z][A-Za-z'-]*)$/,
    /^([A-Za-z][A-Za-z'-]*)\\\s+([A-Za-z][A-Za-z'-]*)$/,
    /^(?:把|将)?\s*([A-Za-z][A-Za-z'-]*)\s*(?:改为|改成|替换为|换成)\s*([A-Za-z][A-Za-z'-]*)$/
  ];
  for (const pat of replacePatterns) {
    const m = pat.exec(s);
    if (m) {
      return {
        kind: "replace",
        oldWord: m[1]!.trim(),
        newWord: m[2]!.trim(),
        raw: s
      };
    }
  }

  return null;
}

function wordsMatchWithUkUs(
  stuWord: string,
  refWord: string,
  caseSensitive: boolean,
  ukUsLookup: Map<string, Set<string>>
): { matched: boolean; usedUkUs: boolean; caseMismatchOnly: boolean } {
  if (stuWord === refWord) {
    return { matched: true, usedUkUs: false, caseMismatchOnly: false };
  }
  const stuLower = stuWord.toLowerCase();
  const refLower = refWord.toLowerCase();

  if (stuLower === refLower) {
    return caseSensitive
      ? { matched: false, usedUkUs: false, caseMismatchOnly: true }
      : { matched: true, usedUkUs: false, caseMismatchOnly: false };
  }

  const peers = ukUsLookup.get(refLower);
  if (peers && peers.has(stuLower)) {
    if (!caseSensitive || areCasePatternsCompatible(stuWord, refWord)) {
      return { matched: true, usedUkUs: true, caseMismatchOnly: false };
    }
    return { matched: false, usedUkUs: true, caseMismatchOnly: true };
  }

  return { matched: false, usedUkUs: false, caseMismatchOnly: false };
}

/**
 * Verifies English proof-reading (短文改错) tuples enforcing BOTH operation symbol (`\` / `^` / `->`)
 * AND target word accuracy. Returns `null` if the reference rules are not proof-reading tuples.
 */
export function verifyEnglishErrorCorrection(
  studentExpr: string,
  rules: readonly FinalAnswerRule[],
  options?: { caseSensitive?: boolean; allowUkUsEquivalents?: boolean }
): EnglishErrorCorrectionVerifyResult | null {
  const refOps = rules.map((r) => parseErrorCorrectionOperation(r.expression));
  if (refOps.length === 0 || !refOps.every((op): op is ParsedErrorCorrectionOp => op !== null)) {
    return null;
  }

  const caseSensitive = options?.caseSensitive ?? true;
  const ukUsLookup = options?.allowUkUsEquivalents === false ? new Map<string, Set<string>>() : DEFAULT_UK_US_LOOKUP;
  const stuOp = parseErrorCorrectionOperation(studentExpr);

  if (!stuOp) {
    const firstRef = refOps[0]!;
    const rawTrimmed = studentExpr.trim();
    if (!rawTrimmed) {
      return {
        status: "no_match",
        reason: "短文改错作答为空白",
        studentOp: null,
        referenceOp: firstRef
      };
    }
    const reason =
      firstRef.kind === "insert"
        ? `短文改错缺少插入符「^」二元组规范：卷面仅见 "${rawTrimmed}"，标准应为 "^${firstRef.newWord}"`
        : firstRef.kind === "delete"
          ? `短文改错缺少删除线符号规范：卷面仅见 "${rawTrimmed}"，标准应为 "\\${firstRef.oldWord}"`
          : `短文改错缺少「被划除旧词 -> 新词」二元组规范：卷面仅见 "${rawTrimmed}"，标准应为 "${firstRef.oldWord} -> ${firstRef.newWord}"`;
    return {
      status: "contradictory",
      reason,
      studentOp: null,
      referenceOp: firstRef,
      vetoReason: reason
    };
  }

  let firstFailure: EnglishErrorCorrectionVerifyResult | null = null;

  for (let i = 0; i < refOps.length; i += 1) {
    const refOp = refOps[i]!;
    if (stuOp.kind !== refOp.kind) {
      firstFailure ??= {
        status: "contradictory",
        reason: `短文改错修改类型不符：卷面为 ${stuOp.kind}（${stuOp.raw}），参考答案为 ${refOp.kind}（${refOp.raw}）`,
        studentOp: stuOp,
        referenceOp: refOp,
        matchedRuleIndex: i,
        vetoReason: `短文改错符号类型不匹配（${stuOp.kind} ≠ ${refOp.kind}）`
      };
      continue;
    }

    if (refOp.kind === "delete") {
      const m = wordsMatchWithUkUs(stuOp.oldWord ?? "", refOp.oldWord ?? "", caseSensitive, ukUsLookup);
      if (m.matched) {
        return {
          status: "equivalent",
          reason: `短文改错删除操作二元组（\\${stuOp.oldWord}）匹配参考答案`,
          studentOp: stuOp,
          referenceOp: refOp,
          matchedRuleIndex: i
        };
      }
      firstFailure ??= {
        status: "contradictory",
        reason: `短文改错删除目标词不符：卷面删「${stuOp.oldWord}」，参考应删「${refOp.oldWord}」`,
        studentOp: stuOp,
        referenceOp: refOp,
        matchedRuleIndex: i
      };
      continue;
    }

    if (refOp.kind === "insert") {
      const wordOk = wordsMatchWithUkUs(stuOp.newWord ?? "", refOp.newWord ?? "", caseSensitive, ukUsLookup);
      const anchorOk = !refOp.anchorWord || !stuOp.anchorWord
        || stuOp.anchorWord.toLowerCase() === refOp.anchorWord.toLowerCase();
      if (wordOk.matched && anchorOk) {
        return {
          status: "equivalent",
          reason: `短文改错插入操作二元组（^${stuOp.newWord}）匹配参考答案`,
          studentOp: stuOp,
          referenceOp: refOp,
          matchedRuleIndex: i
        };
      }
      firstFailure ??= {
        status: "contradictory",
        reason: !anchorOk
          ? `短文改错插入位置锚词不符：卷面在「${stuOp.anchorWord}」后插入，参考在「${refOp.anchorWord}」后插入`
          : `短文改错插入词不符：卷面插「${stuOp.newWord}」，参考应插「${refOp.newWord}」`,
        studentOp: stuOp,
        referenceOp: refOp,
        matchedRuleIndex: i
      };
      continue;
    }

    // replace
    const oldOk = wordsMatchWithUkUs(stuOp.oldWord ?? "", refOp.oldWord ?? "", false, ukUsLookup);
    const newOk = wordsMatchWithUkUs(stuOp.newWord ?? "", refOp.newWord ?? "", caseSensitive, ukUsLookup);
    if (oldOk.matched && newOk.matched) {
      return {
        status: "equivalent",
        reason: `短文改错替换二元组（${stuOp.oldWord} -> ${stuOp.newWord}）匹配参考答案`,
        studentOp: stuOp,
        referenceOp: refOp,
        matchedRuleIndex: i
      };
    }
    firstFailure ??= {
      status: "contradictory",
      reason: !oldOk.matched
        ? `短文改错被划除原词不符：卷面改「${stuOp.oldWord}」，参考应改「${refOp.oldWord}」`
        : newOk.caseMismatchOnly
          ? `短文改错替换新词大小写不符：卷面为「${stuOp.newWord}」，参考为「${refOp.newWord}」`
          : `短文改错替换新词不符：卷面为「${stuOp.newWord}」，参考为「${refOp.newWord}」`,
      studentOp: stuOp,
      referenceOp: refOp,
      matchedRuleIndex: i
    };
  }

  return firstFailure;
}

/**
 * Deterministic English word spelling & grammar fill-in-the-blank verifier.
 * Supports case sensitivity, controlled UK/US spelling equivalences, and cursive confusion signals.
 */
export function verifyEnglishSpellingOrGrammarBlank(
  studentExpr: string,
  rules: readonly FinalAnswerRule[],
  options?: EnglishSpellingVerifyOptions
): EnglishSpellingVerifyResult {
  const caseSensitive = options?.caseSensitive ?? true;
  const allowUkUs = options?.allowUkUsEquivalents ?? true;
  const stripSurroundingPunctuation = options?.stripSurroundingPunctuation ?? true;

  const ukUsLookup = allowUkUs
    ? (options?.extraEquivalentGroups && options.extraEquivalentGroups.length > 0
        ? buildUkUsLookup([...ENGLISH_UK_US_EQUIVALENT_GROUPS, ...options.extraEquivalentGroups])
        : DEFAULT_UK_US_LOOKUP)
    : new Map<string, Set<string>>();

  const normalizedStudent = normalizeEnglishTokenText(studentExpr, stripSurroundingPunctuation);
  if (!normalizedStudent || rules.length === 0) {
    return {
      status: "no_match",
      reason: !normalizedStudent ? "学生作答为空白" : "缺少参考答案规则",
      normalizedStudent,
      normalizedReference: "",
      usedUkUsEquivalents: [],
      caseMismatchOnly: false,
      cursiveConfusions: []
    };
  }

  const splitSpellingTokens = (text: string): string[] =>
    text
      .split(stripSurroundingPunctuation ? /[\s,，;；、]+/ : /\s+/)
      .map((tok) => (stripSurroundingPunctuation ? tok.replace(/^[.,;:!?()[\]{}"“”]+|[.,;:!?()[\]{}"“”]+$/g, "") : tok))
      .filter(Boolean);

  const stuTokens = splitSpellingTokens(normalizedStudent);
  let bestFailure: EnglishSpellingVerifyResult | null = null;
  let bestFailurePriority = Number.POSITIVE_INFINITY;

  for (let i = 0; i < rules.length; i += 1) {
    const normalizedReference = normalizeEnglishTokenText(rules[i]!.expression, stripSurroundingPunctuation);
    if (!normalizedReference) continue;

    const refTokens = splitSpellingTokens(normalizedReference);

    if (stuTokens.length === refTokens.length) {
      let allMatched = true;
      let anyCaseMismatchOnly = false;
      let anyNonCaseMismatch = false;
      const usedUkUs: Array<{ studentWord: string; referenceWord: string }> = [];
      const cursiveHits: CursiveConfusionHit[] = [];

      for (let t = 0; t < stuTokens.length; t += 1) {
        const stuW = stuTokens[t]!;
        const refW = refTokens[t]!;
        const check = wordsMatchWithUkUs(stuW, refW, caseSensitive, ukUsLookup);
        if (check.matched) {
          if (check.usedUkUs) {
            usedUkUs.push({ studentWord: stuW, referenceWord: refW });
          }
        } else {
          allMatched = false;
          if (check.caseMismatchOnly) {
            anyCaseMismatchOnly = true;
          } else {
            anyNonCaseMismatch = true;
            const hits = detectCursiveConfusionPairs(stuW, refW, t);
            cursiveHits.push(...hits);
          }
        }
      }

      if (allMatched) {
        const ukUsNote = usedUkUs.length > 0
          ? `（命中受控英美拼写等价：${usedUkUs.map((u) => `${u.studentWord}↔${u.referenceWord}`).join("、")}）`
          : "";
        return {
          status: "equivalent",
          reason: `英语拼写与大小写精确匹配${ukUsNote}`,
          normalizedStudent,
          normalizedReference,
          matchedRuleIndex: i,
          usedUkUsEquivalents: usedUkUs,
          caseMismatchOnly: false,
          cursiveConfusions: []
        };
      }

      const isCaseOnly = anyCaseMismatchOnly && !anyNonCaseMismatch;
      const priority = isCaseOnly ? 1 : cursiveHits.length > 0 ? 2 : 3;
      if (priority < bestFailurePriority) {
        bestFailurePriority = priority;
        const reason = isCaseOnly
          ? `大小写不符：卷面为 "${normalizedStudent}"，参考答案为 "${normalizedReference}"（严守句首大写与专有名词大小写规范）`
          : cursiveHits.length > 0
            ? `拼写不符 "${normalizedStudent}" ≠ "${normalizedReference}"（疑似草写连笔易混字母：${cursiveHits.map((h) => `${h.studentSeq}/${h.referenceSeq}[${h.pairLabel}]`).join("、")}，需微距核实，禁语境洗白）`
            : `英语拼写/词形不符：卷面为 "${normalizedStudent}"，参考答案为 "${normalizedReference}"`;
        bestFailure = {
          status: "contradictory",
          reason,
          normalizedStudent,
          normalizedReference,
          matchedRuleIndex: i,
          usedUkUsEquivalents: usedUkUs,
          caseMismatchOnly: isCaseOnly,
          cursiveConfusions: cursiveHits,
          vetoReason: isCaseOnly
            ? `大小写不符拦截："${normalizedStudent}" ≠ "${normalizedReference}"`
            : `拼写零容错拦截："${normalizedStudent}" ≠ "${normalizedReference}"`
        };
      }
      continue;
    }

    // Token count differs
    const priority = 4;
    if (priority < bestFailurePriority) {
      bestFailurePriority = priority;
      bestFailure = {
        status: "contradictory",
        reason: `英语词数不符：卷面 "${normalizedStudent}"（${stuTokens.length} 词）≠ 参考答案 "${normalizedReference}"（${refTokens.length} 词）`,
        normalizedStudent,
        normalizedReference,
        matchedRuleIndex: i,
        usedUkUsEquivalents: [],
        caseMismatchOnly: false,
        cursiveConfusions: [],
        vetoReason: `拼写词数不符："${normalizedStudent}" ≠ "${normalizedReference}"`
      };
    }
  }

  return bestFailure ?? {
    status: "no_match",
    reason: "未找到可比对的英语参考答案",
    normalizedStudent,
    normalizedReference: "",
    usedUkUsEquivalents: [],
    caseMismatchOnly: false,
    cursiveConfusions: []
  };
}

/**
 * Deterministic English word counter for practical writing (应用文) and continuation (读后续写).
 * Excludes struck-out segments (`~~...~~`) and standalone punctuation; counts contractions and hyphenated
 * tokens per standard exam conventions.
 */
export function countEnglishWords(text: string): number {
  const withoutStruck = text.replace(/~~[\s\S]*?~~/g, " ");
  const normalized = withoutStruck
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, " ");
  const matches = normalized.match(/[A-Za-z]+(?:['-][A-Za-z]+)*|\d+(?:[.:/,-]\d+)*/g);
  return matches ? matches.length : 0;
}

export function detectEnglishEssayTaskType(
  subquestion: SubquestionRubric,
  rubric: Rubric,
  questionText?: string
): EnglishEssayTaskType {
  const combined = `${rubric.title} ${subquestion.title} ${questionText ?? ""}`;
  if (/(?:读后续写|续写|continuation|paragraph\s*1[\s\S]*paragraph\s*2|所给两段首句|段落开头语)/i.test(combined)) {
    return "continuation_25";
  }
  if (/(?:应用文|书信|邮件|通知|演讲稿|倡议书|邀请信|求助信|感谢信|letter|email|notice|speech)/i.test(combined)) {
    return "application_15";
  }
  if (subquestion.maxScore === 25) return "continuation_25";
  if (subquestion.maxScore === 15) return "application_15";
  return "custom";
}

function resolveEnglishBandDefinitions(
  subquestion: SubquestionRubric,
  taskType: EnglishEssayTaskType
): readonly BandDefinition[] {
  if (subquestion.bandDefinitions && subquestion.bandDefinitions.length > 0) {
    return subquestion.bandDefinitions;
  }
  if (taskType === "continuation_25") return ENGLISH_CONTINUATION_FIVE_BAND_MATRIX;
  if (taskType === "application_15") return ENGLISH_APPLICATION_FIVE_BAND_MATRIX;
  return [];
}

function evaluateEnglishQuoteGrounding(
  evidenceQuote: string,
  studentTranscription: string
): { grounded: boolean; tokenOverlap: number } {
  const tokenize = (s: string): string[] =>
    (s.normalize("NFKC").toLowerCase().match(/[a-z0-9']+/g) ?? []);
  const quoteTokens = tokenize(evidenceQuote);
  const transTokens = new Set(tokenize(studentTranscription));
  if (quoteTokens.length === 0 || transTokens.size === 0) {
    return { grounded: false, tokenOverlap: 0 };
  }
  let matched = 0;
  for (const tok of quoteTokens) {
    if (transTokens.has(tok)) matched += 1;
  }
  const tokenOverlap = matched / quoteTokens.length;
  return {
    grounded: tokenOverlap >= 0.65,
    tokenOverlap: Number(tokenOverlap.toFixed(3))
  };
}

function auditEnglishEssay(input: SubjectivePointAuditInput): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();
  const extraReviewReasons: string[] = [];

  const taskType = detectEnglishEssayTaskType(input.subquestion, input.rubric, input.questionText);
  const computedWordCount = input.studentTranscription.trim()
    ? countEnglishWords(input.studentTranscription)
    : undefined;
  const effectiveWordCount = input.bandAssessment?.estimatedWordCount ?? computedWordCount;

  const defaultRule = taskType === "continuation_25"
    ? ENGLISH_SUBJECT_PACK.defaultWordCountRules?.continuation_25
    : taskType === "application_15"
      ? ENGLISH_SUBJECT_PACK.defaultWordCountRules?.application_15
      : undefined;

  const hasExplicitGlobalDeductions = Array.isArray(input.subquestion.globalDeductions);
  const wordRule = input.subquestion.globalDeductions?.find((r) => r.kind === "word_count_shortfall");
  const offTopicRule = input.subquestion.globalDeductions?.find((r) => r.kind === "off_topic_cap");
  const shouldAuditWordCount = !hasExplicitGlobalDeductions || wordRule !== undefined;
  const minWords = Number(wordRule?.params?.minWords ?? defaultRule?.minWords ?? (taskType === "continuation_25" ? 130 : 60));
  const auditMargin = Number(defaultRule?.auditMarginWords ?? 8);
  const hasFloorCap =
    wordRule?.params?.floorCapWords !== undefined
    || (!hasExplicitGlobalDeductions && defaultRule?.floorCapWords !== undefined);
  const floorCapWords = hasFloorCap
    ? Number(wordRule?.params?.floorCapWords ?? defaultRule?.floorCapWords ?? (taskType === "continuation_25" ? 80 : 40))
    : undefined;
  const floorCapMaxScore = Number(wordRule?.params?.floorCapMaxScore ?? defaultRule?.floorCapMaxScore ?? (taskType === "continuation_25" ? 10 : 6));

  // 1. Five-band matrix score consistency audit
  const rawScore = input.pointDecisions.reduce((sum, d) => sum + (Number.isFinite(d.awardedScore) ? d.awardedScore : 0), 0);
  const bands = resolveEnglishBandDefinitions(input.subquestion, taskType);
  const selectedBandId = input.bandAssessment?.selectedBandId?.trim();

  if (selectedBandId && bands.length > 0) {
    const matchedBand = bands.find((b) => b.bandId === selectedBandId || b.label === selectedBandId);
    if (!matchedBand) {
      const reason = `英语写作选定档位 "${selectedBandId}" 不在五档制分档矩阵内，需人工复核`;
      findings.push({
        kind: "band_inconsistency",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason,
        conflictTrigger: "band_score_inconsistency",
        requiresHumanReview: true
      });
      extraConflictTriggers.add("band_score_inconsistency");
      extraReviewReasons.push(reason);
    } else if (rawScore < matchedBand.minScore || rawScore > matchedBand.maxScore) {
      const reason = `英语写作五档制分档与总分越界：选定「${matchedBand.label}」（${matchedBand.minScore}–${matchedBand.maxScore} 分），但维度累计为 ${rawScore} 分`;
      findings.push({
        kind: "band_inconsistency",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason,
        conflictTrigger: "band_score_inconsistency",
        requiresHumanReview: true
      });
      extraConflictTriggers.add("band_score_inconsistency");
      extraReviewReasons.push(reason);
    }
  }

  // 2. Word count lower-bound & genuine boundary gray-zone audit (<60 for application_15, <130 for continuation_25).
  //    Strictly limit `word_count_threshold_audit` (Stage 3 / human review) to the true boundary gray zone
  //    [minWords - auditMargin, minWords + auditMargin] (and near floorCapWords if active); unambiguously short
  //    essays (e.g. 33 vs 60, 56 vs 130) rely on deterministic deduction/cap without wasteful Stage 3 escalation.
  if (shouldAuditWordCount && effectiveWordCount !== undefined) {
    const taskLabel = taskType === "continuation_25" ? "读后续写" : taskType === "application_15" ? "应用文写作" : "英语写作";
    const inMinBoundary = effectiveWordCount >= minWords - auditMargin && effectiveWordCount <= minWords + auditMargin;
    const inFloorBoundary =
      floorCapWords !== undefined
      && effectiveWordCount >= floorCapWords - 5
      && effectiveWordCount <= floorCapWords + 5;

    if (inMinBoundary || inFloorBoundary) {
      const boundaryDesc = inMinBoundary
        ? `标准下限 ${minWords} 词，临界灰区 ${minWords - auditMargin}–${minWords + auditMargin} 词`
        : `严重不足封顶底线 ${floorCapWords} 词附近`;
      const reason = `${taskLabel}词数落入临界边界（${effectiveWordCount} 词，${boundaryDesc}），触发人工核数复核`;
      findings.push({
        kind: "word_count_boundary",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason,
        conflictTrigger: "word_count_threshold_audit",
        requiresHumanReview: true
      });
      extraConflictTriggers.add("word_count_threshold_audit");
      extraReviewReasons.push(reason);
    }

    if (floorCapWords !== undefined && effectiveWordCount < floorCapWords) {
      const reason = `${taskLabel}词数严重不足（${effectiveWordCount} 词 < 底线 ${floorCapWords} 词），总分确定性封顶 ${floorCapMaxScore} 分`;
      findings.push({
        kind: "word_count_boundary",
        subquestionId: input.subquestion.id,
        severity: "cap_score",
        reason,
        capMaxScore: floorCapMaxScore
      });
    } else if (effectiveWordCount < minWords) {
      const deduct = Number(
        wordRule?.params?.deductAmount
        ?? wordRule?.params?.deductPerStep
        ?? defaultRule?.deductPerStep
        ?? 2
      );
      findings.push({
        kind: "word_count_boundary",
        subquestionId: input.subquestion.id,
        severity: "warning",
        reason: `${taskLabel}词数不足下限（${effectiveWordCount} 词 < ${minWords} 词），按新高考规则确定性扣 ${deduct} 分`
      });
    }
  }

  // 3. Reading-to-write continuation opening-sentence coherence disconnect / off-topic cap
  const pointMetaMap = new Map(input.subquestion.scorePoints.map((pt) => [pt.id, pt]));
  const coherenceDisconnectedDecision = input.pointDecisions.find((dec) => {
    const pt = pointMetaMap.get(dec.pointId);
    const metaText = `${pt?.title ?? ""} ${pt?.description ?? ""} ${dec.reason}`;
    const isCoherencePoint = /(?:首句|开头语|衔接|剧情|情节|融洽|coherence|opening\s*sentence|given\s*sentence)/i.test(metaText);
    const reasonFlagsDisconnect = /(?:首句脱节|偏离首句|未衔接|衔接断层|剧情断层|脱离主线|严重抄袭|照抄原文|disconnect|off-topic)/i.test(dec.reason);
    return (isCoherencePoint && (dec.status === "not_satisfied" || dec.status === "not_present")) || reasonFlagsDisconnect;
  });

  const offTopicSeverity = input.bandAssessment?.offTopicSeverity
    ?? (input.bandAssessment?.offTopic ? "severe" : "none");

  if (offTopicSeverity === "severe") {
    const configuredCap = offTopicRule?.params?.capMaxScore !== undefined
      ? Number(offTopicRule.params.capMaxScore)
      : undefined;
    const severeCap = configuredCap !== undefined && Number.isFinite(configuredCap)
      ? configuredCap
      : taskType === "continuation_25"
        ? 10 // Band 2 upper bound (6-10)
        : taskType === "application_15"
          ? 6 // Band 2 upper bound (4-6)
          : Math.round(input.subquestion.maxScore * 0.4);
    const capOverridesModel = rawScore > severeCap;
    const reason = taskType === "continuation_25"
      ? `读后续写严重脱离两段首句主线或抄袭原文，触发强制降档封顶（不超过二档上限 ${severeCap} 分）`
      : `英语写作严重跑题/偏离任务要点，触发降档封顶（不超过 ${severeCap} 分）`;
    findings.push({
      kind: "custom_audit",
      subquestionId: input.subquestion.id,
      severity: "cap_score",
      reason,
      capMaxScore: severeCap,
      ...(capOverridesModel ? { requiresHumanReview: true } : {})
    });
    if (capOverridesModel) {
      extraReviewReasons.push(reason);
    }
  } else if (taskType === "continuation_25" && (offTopicSeverity === "partial" || coherenceDisconnectedDecision)) {
    const partialCap = 15; // Band 3 upper bound (11-15) per proposal §3.6(3)
    const capOverridesModel = rawScore > partialCap;
    const reason = `读后续写与所给段落首句衔接脱节（${coherenceDisconnectedDecision ? `涉及维度 ${coherenceDisconnectedDecision.pointId}` : "局部偏离主线"}），触发 band_cap 封顶三档上限（${partialCap} 分）`;
    findings.push({
      kind: "custom_audit",
      subquestionId: input.subquestion.id,
      ...(coherenceDisconnectedDecision ? { pointId: coherenceDisconnectedDecision.pointId } : {}),
      severity: "cap_score",
      reason,
      capMaxScore: partialCap,
      ...(capOverridesModel ? { requiresHumanReview: true } : {})
    });
    if (capOverridesModel) {
      extraReviewReasons.push(reason);
    }
  }

  return {
    findings,
    ...(computedWordCount !== undefined ? { computedWordCount } : {}),
    ...(extraReviewReasons.length > 0 ? { extraReviewReasons } : {}),
    ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {})
  };
}

function auditEnglishPointMatching(input: SubjectivePointAuditInput): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();
  const extraReviewReasons: string[] = [];

  const hasTranscription = countEnglishWords(input.studentTranscription) > 0;
  for (const decision of input.pointDecisions) {
    if (decision.status !== "satisfied" && decision.awardedScore <= 0) continue;

    if (!hasTranscription) {
      const reason = `英语主观采分点 ${decision.pointId} 判为得分但转录文本为空白，疑似要点幻觉`;
      findings.push({
        kind: "keypoint_hallucination",
        subquestionId: input.subquestion.id,
        pointId: decision.pointId,
        severity: "cap_score",
        reason,
        conflictTrigger: "keypoint_hallucination_audit",
        requiresHumanReview: true,
        pointScoreCap: { pointId: decision.pointId, maxScore: 0 }
      });
      extraConflictTriggers.add("keypoint_hallucination_audit");
      extraReviewReasons.push(reason);
      continue;
    }

    const quote = decision.evidenceQuote.trim();
    if (!quote) {
      const reason = `英语主观采分点 ${decision.pointId} 判为得分但缺少学生原句摘录（evidenceQuote 缺失）`;
      findings.push({
        kind: "keypoint_hallucination",
        subquestionId: input.subquestion.id,
        pointId: decision.pointId,
        severity: "review_required",
        reason,
        conflictTrigger: "keypoint_hallucination_audit",
        requiresHumanReview: true
      });
      extraConflictTriggers.add("keypoint_hallucination_audit");
      extraReviewReasons.push(reason);
      continue;
    }

    const grounding = evaluateEnglishQuoteGrounding(quote, input.studentTranscription);
    if (!grounding.grounded) {
      const reason = `英语采分点 ${decision.pointId} 引用原句 "${quote.slice(0, 40)}" 与学生转录词重合度过低（${(grounding.tokenOverlap * 100).toFixed(0)}%），疑似要点幻觉`;
      findings.push({
        kind: "keypoint_hallucination",
        subquestionId: input.subquestion.id,
        pointId: decision.pointId,
        severity: "review_required",
        reason,
        conflictTrigger: "keypoint_hallucination_audit",
        requiresHumanReview: true
      });
      extraConflictTriggers.add("keypoint_hallucination_audit");
      extraReviewReasons.push(reason);
    }
  }

  return {
    findings,
    ...(extraReviewReasons.length > 0 ? { extraReviewReasons } : {}),
    ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {})
  };
}

function buildEnglishAtomicPrecheck(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
  const { subquestion, studentExpr, rules, ambiguousCandidates = [] } = input;
  if (rules.length === 0) return null;

  const extraConflictTriggers = new Set<NextGenConflictTrigger>();
  const advisoryNotes: string[] = [];

  // 1. 7-choose-5 (A-G) or True/False (T/F) domain verification
  const choiceRes = verifyEnglishChoiceOrBoolean(studentExpr, rules, {
    choiceDomainPattern: subquestion.choiceDomainPattern
  });
  if (choiceRes) {
    if (choiceRes.outOfDomain) {
      extraConflictTriggers.add("stroke_alteration_audit");
    }
    const candidates = [...new Set([studentExpr.trim(), ...ambiguousCandidates.map((c) => c.trim())].filter(Boolean))];
    const matchingCandidates: string[] = [];
    const nonMatchingCandidates: string[] = [];
    for (const c of candidates) {
      const r = verifyEnglishChoiceOrBoolean(c, rules, { choiceDomainPattern: subquestion.choiceDomainPattern });
      if (r?.status === "equivalent") matchingCandidates.push(c);
      else nonMatchingCandidates.push(c);
    }
    if (matchingCandidates.length > 0 && nonMatchingCandidates.length > 0) {
      extraConflictTriggers.add("score_sensitive_ambiguity");
    }
    const summary: SymbolicPrecheckSummary = {
      subquestionId: subquestion.id,
      effectiveExpression: studentExpr,
      effectiveMatchStatus: choiceRes.status,
      effectiveReason: choiceRes.reason,
      valueRelation: choiceRes.status === "equivalent" ? "exact_equal" : choiceRes.status === "contradictory" ? "unequal" : "unparsed",
      precisionRelation: choiceRes.status === "equivalent" ? "exact_match" : "not_applicable",
      significantFiguresExpected: null,
      significantFiguresObserved: null,
      significantFiguresSatisfied: null,
      matchingCandidates,
      nonMatchingCandidates,
      promptDigest: `[${subquestion.id}] 英语${choiceRes.domain === "boolean" ? "判断题(T/F)" : "选项(A-G)"}预检="${studentExpr || "(空)"}" -> ${choiceRes.status}（${choiceRes.reason}）`
    };
    return {
      summary,
      ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {})
    };
  }

  // 2. Error-correction (短文改错) tuple verification (`\` / `^` / `->`)
  const caseSensitive = subquestion.literalMatchPolicy !== "semantic_or_math";
  const correctionRes = verifyEnglishErrorCorrection(studentExpr, rules, {
    caseSensitive,
    allowUkUsEquivalents: true
  });
  if (correctionRes) {
    const candidates = [...new Set([studentExpr.trim(), ...ambiguousCandidates.map((c) => c.trim())].filter(Boolean))];
    const matchingCandidates: string[] = [];
    const nonMatchingCandidates: string[] = [];
    for (const c of candidates) {
      const r = verifyEnglishErrorCorrection(c, rules, { caseSensitive, allowUkUsEquivalents: true });
      if (r?.status === "equivalent") matchingCandidates.push(c);
      else nonMatchingCandidates.push(c);
    }
    if (matchingCandidates.length > 0 && nonMatchingCandidates.length > 0) {
      extraConflictTriggers.add("score_sensitive_ambiguity");
    }
    const summary: SymbolicPrecheckSummary = {
      subquestionId: subquestion.id,
      effectiveExpression: studentExpr,
      effectiveMatchStatus: correctionRes.status,
      effectiveReason: correctionRes.reason,
      valueRelation: correctionRes.status === "equivalent" ? "exact_equal" : correctionRes.status === "contradictory" ? "unequal" : "unparsed",
      precisionRelation: correctionRes.status === "equivalent" ? "exact_match" : "not_applicable",
      significantFiguresExpected: null,
      significantFiguresObserved: null,
      significantFiguresSatisfied: null,
      matchingCandidates,
      nonMatchingCandidates,
      promptDigest: `[${subquestion.id}] 英语短文改错二元组预检="${studentExpr || "(空)"}" -> ${correctionRes.status}（${correctionRes.reason}）`
    };
    return {
      summary,
      ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {}),
      ...(correctionRes.vetoReason ? { vetoReason: correctionRes.vetoReason } : {})
    };
  }

  // 3. Spelling / grammar fill-in-the-blank verification
  const rubricEquivs = subquestion.controlledVariantWhitelist;
  const spellingOptions: EnglishSpellingVerifyOptions = {
    caseSensitive,
    allowUkUsEquivalents: true,
    ...(rubricEquivs && rubricEquivs.length > 0 ? { extraEquivalentGroups: rubricEquivs } : {})
  };
  const spellingRes = verifyEnglishSpellingOrGrammarBlank(studentExpr, rules, spellingOptions);

  if (spellingRes.usedUkUsEquivalents.length > 0) {
    advisoryNotes.push(
      `命中英美拼写受控等价表：${spellingRes.usedUkUsEquivalents.map((u) => `${u.studentWord}↔${u.referenceWord}`).join("、")}`
    );
  }
  if (spellingRes.cursiveConfusions.length > 0) {
    extraConflictTriggers.add("score_sensitive_ambiguity");
    advisoryNotes.push(
      `检测到草写连笔易混字母信号（${spellingRes.cursiveConfusions.map((h) => `${h.studentSeq} vs ${h.referenceSeq} [${h.pairLabel}]`).join("、")}），已触发微距与同卷字母笔势对照复审，严禁凭语境自动补全洗白`
    );
  }

  const candidates = [...new Set([studentExpr.trim(), ...ambiguousCandidates.map((c) => c.trim())].filter(Boolean))];
  const matchingCandidates: string[] = [];
  const nonMatchingCandidates: string[] = [];
  for (const c of candidates) {
    const r = verifyEnglishSpellingOrGrammarBlank(c, rules, spellingOptions);
    if (r.status === "equivalent") matchingCandidates.push(c);
    else nonMatchingCandidates.push(c);
  }
  if (matchingCandidates.length > 0 && nonMatchingCandidates.length > 0) {
    extraConflictTriggers.add("score_sensitive_ambiguity");
  }

  const summary: SymbolicPrecheckSummary = {
    subquestionId: subquestion.id,
    effectiveExpression: studentExpr,
    effectiveMatchStatus: spellingRes.status,
    effectiveReason: spellingRes.reason,
    valueRelation: spellingRes.status === "equivalent" ? "exact_equal" : spellingRes.status === "contradictory" ? "unequal" : "unparsed",
    precisionRelation: spellingRes.status === "equivalent" ? "exact_match" : "not_applicable",
    significantFiguresExpected: null,
    significantFiguresObserved: null,
    significantFiguresSatisfied: null,
    matchingCandidates,
    nonMatchingCandidates,
    promptDigest: `[${subquestion.id}] 英语拼写/语法填空预检="${studentExpr || "(空)"}" -> ${spellingRes.status}（${spellingRes.reason}）`
  };

  return {
    summary,
    ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {}),
    ...(spellingRes.vetoReason ? { vetoReason: spellingRes.vetoReason } : {}),
    ...(advisoryNotes.length > 0 ? { advisoryNotes } : {})
  };
}

export const englishVerifierPlugin: SubjectVerifierPlugin = {
  subject: "english",
  displayName: "英语",
  verifyAtomicAnswer(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
    return buildEnglishAtomicPrecheck(input);
  },
  auditSubjectiveResponse(input: SubjectivePointAuditInput): SubjectivePointAuditOutput | null {
    if (input.gradingParadigm === "rubric_band_essay" || input.subquestion.scoringAggregation === "band_matrix") {
      return auditEnglishEssay(input);
    }
    if (input.gradingParadigm === "point_matching") {
      return auditEnglishPointMatching(input);
    }
    return null;
  }
};

export default englishVerifierPlugin;
