import type {
  BandDefinition,
  FinalAnswerRule,
  GlobalDeductionRule,
  NextGenConflictTrigger,
  SubquestionRubric
} from "../../../shared/types.js";
import type { PikaConfusableCharacterEntry } from "../../../shared/subjectPacks/types.js";
import {
  CHINESE_CONTROLLED_VARIANT_GROUPS,
  CHINESE_ESSAY_FOUR_BAND_MATRIX,
  CHINESE_SUBJECT_PACK
} from "../../../shared/subjectPacks/packs/chinese.js";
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

const CHINESE_PUNCTUATION_REGEX =
  /[，。、；：？！“”‘’《》〈〉（）()【】\[\]「」『』—…·.,?!;:'"`~_\-\\/|]/gu;

export interface ChineseCharDiffItem {
  kind: "wrong_char" | "missing_char" | "extra_char" | "transposed_chars";
  index: number;
  studentChars: string;
  referenceChars: string;
  confusableNote?: string;
}

export interface ChineseControlledVariantUse {
  index: number;
  studentChar: string;
  referenceChar: string;
}

export interface ChineseLiteralVerifyOptions {
  /** Strip Chinese and ASCII punctuation before char-by-char comparison (default: true). */
  stripPunctuation?: boolean;
  /** Enable controlled orthographic variant whitelist (default: true). */
  allowControlledVariants?: boolean;
  /** Additional or overriding controlled variant groups (e.g. [["唯", "惟"]]). */
  controlledVariantGroups?: readonly (readonly string[])[];
  /** Custom confusable character dictionary; defaults to CHINESE_SUBJECT_PACK.confusableCharacters. */
  confusableEntries?: readonly PikaConfusableCharacterEntry[];
}

export interface ChineseLiteralVerifyResult {
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  normalizedStudent: string;
  normalizedReference: string;
  matchedRuleIndex?: number;
  diffs: ChineseCharDiffItem[];
  usedControlledVariants: ChineseControlledVariantUse[];
  confusableHits: Array<{
    index: number;
    studentChar: string;
    referenceChar: string;
    note?: string;
  }>;
  vetoReason?: string;
}

function unwrapTextWrappers(raw: string): string {
  let s = raw.normalize("NFC").replace(/\$/g, "").trim();
  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\(?:text|textrm|mathrm|mathbf)\s*\{([^{}]*)\}/g, "$1");
  }
  return s.trim();
}

export function normalizeChineseLiteral(raw: string, stripPunctuation = true): string {
  let s = unwrapTextWrappers(raw).replace(/\s+/g, "");
  if (stripPunctuation) {
    s = s.replace(CHINESE_PUNCTUATION_REGEX, "");
  }
  return s;
}

function buildVariantLookup(
  groups: readonly (readonly string[])[]
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const group of groups) {
    const members = group.map((ch) => ch.trim()).filter((ch) => [...ch].length === 1);
    if (members.length < 2) continue;
    for (const ch of members) {
      let set = map.get(ch);
      if (!set) {
        set = new Set<string>();
        map.set(ch, set);
      }
      for (const peer of members) {
        if (peer !== ch) set.add(peer);
      }
    }
  }
  return map;
}

function buildConfusableLookup(
  entries: readonly PikaConfusableCharacterEntry[]
): Map<string, { note?: string }> {
  const map = new Map<string, { note?: string }>();
  for (const entry of entries) {
    const ref = entry.correct.trim();
    for (const wrong of entry.confusables) {
      const w = wrong.trim();
      if (!ref || !w) continue;
      map.set(`${ref}->${w}`, { note: entry.note });
      // Also recognize reverse direction if reference happens to be the other character
      if (!map.has(`${w}->${ref}`)) {
        map.set(`${w}->${ref}`, { note: entry.note });
      }
    }
  }
  return map;
}

function charsMatchUnderVariants(
  studentChar: string,
  refChar: string,
  variantLookup: Map<string, Set<string>>
): "exact" | "variant" | "mismatch" {
  if (studentChar === refChar) return "exact";
  const peers = variantLookup.get(refChar);
  if (peers && peers.has(studentChar)) return "variant";
  return "mismatch";
}

/**
 * Computes optimal Damerau-Levenshtein character-level diff between student and reference strings.
 */
function alignChineseCharacters(
  studentChars: readonly string[],
  refChars: readonly string[],
  variantLookup: Map<string, Set<string>>,
  confusableLookup: Map<string, { note?: string }>
): {
  distance: number;
  diffs: ChineseCharDiffItem[];
  usedVariants: ChineseControlledVariantUse[];
  confusableHits: Array<{ index: number; studentChar: string; referenceChar: string; note?: string }>;
} {
  const m = studentChars.length;
  const n = refChars.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = 0; i <= m; i += 1) dp[i]![0] = i;
  for (let j = 0; j <= n; j += 1) dp[0]![j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const matchKind = charsMatchUnderVariants(studentChars[i - 1]!, refChars[j - 1]!, variantLookup);
      const subCost = matchKind === "mismatch" ? 1 : 0;
      let best = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + subCost
      );
      if (
        i > 1
        && j > 1
        && charsMatchUnderVariants(studentChars[i - 1]!, refChars[j - 2]!, variantLookup) !== "mismatch"
        && charsMatchUnderVariants(studentChars[i - 2]!, refChars[j - 1]!, variantLookup) !== "mismatch"
      ) {
        best = Math.min(best, dp[i - 2]![j - 2]! + 1);
      }
      dp[i]![j] = best;
    }
  }

  const diffs: ChineseCharDiffItem[] = [];
  const usedVariants: ChineseControlledVariantUse[] = [];
  const confusableHits: Array<{ index: number; studentChar: string; referenceChar: string; note?: string }> = [];

  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (
      i > 1
      && j > 1
      && dp[i]![j] === dp[i - 2]![j - 2]! + 1
      && charsMatchUnderVariants(studentChars[i - 1]!, refChars[j - 2]!, variantLookup) !== "mismatch"
      && charsMatchUnderVariants(studentChars[i - 2]!, refChars[j - 1]!, variantLookup) !== "mismatch"
      && (
        charsMatchUnderVariants(studentChars[i - 1]!, refChars[j - 1]!, variantLookup) === "mismatch"
        || charsMatchUnderVariants(studentChars[i - 2]!, refChars[j - 2]!, variantLookup) === "mismatch"
      )
    ) {
      diffs.push({
        kind: "transposed_chars",
        index: j - 2,
        studentChars: `${studentChars[i - 2]!}${studentChars[i - 1]!}`,
        referenceChars: `${refChars[j - 2]!}${refChars[j - 1]!}`
      });
      i -= 2;
      j -= 2;
      continue;
    }

    if (i > 0 && j > 0) {
      const matchKind = charsMatchUnderVariants(studentChars[i - 1]!, refChars[j - 1]!, variantLookup);
      const subCost = matchKind === "mismatch" ? 1 : 0;
      if (dp[i]![j] === dp[i - 1]![j - 1]! + subCost) {
        if (matchKind === "variant") {
          usedVariants.push({
            index: j - 1,
            studentChar: studentChars[i - 1]!,
            referenceChar: refChars[j - 1]!
          });
        } else if (matchKind === "mismatch") {
          const conf = confusableLookup.get(`${refChars[j - 1]!}->${studentChars[i - 1]!}`);
          if (conf) {
            confusableHits.push({
              index: j - 1,
              studentChar: studentChars[i - 1]!,
              referenceChar: refChars[j - 1]!,
              note: conf.note
            });
          }
          diffs.push({
            kind: "wrong_char",
            index: j - 1,
            studentChars: studentChars[i - 1]!,
            referenceChars: refChars[j - 1]!,
            ...(conf?.note ? { confusableNote: conf.note } : {})
          });
        }
        i -= 1;
        j -= 1;
        continue;
      }
    }

    if (i > 0 && dp[i]![j] === dp[i - 1]![j]! + 1) {
      diffs.push({
        kind: "extra_char",
        index: j,
        studentChars: studentChars[i - 1]!,
        referenceChars: ""
      });
      i -= 1;
      continue;
    }

    if (j > 0) {
      diffs.push({
        kind: "missing_char",
        index: j - 1,
        studentChars: "",
        referenceChars: refChars[j - 1]!
      });
      j -= 1;
    }
  }

  diffs.reverse();
  usedVariants.reverse();
  confusableHits.reverse();

  return {
    distance: dp[m]![n]!,
    diffs,
    usedVariants,
    confusableHits
  };
}

function formatChineseDiffSummary(diffs: readonly ChineseCharDiffItem[]): string {
  const parts = diffs.slice(0, 4).map((d) => {
    const pos = d.index + 1;
    if (d.kind === "wrong_char") {
      const note = d.confusableNote ? `（形近易错：${d.confusableNote}）` : "";
      return `第${pos}字错别字「${d.studentChars}」≠「${d.referenceChars}」${note}`;
    }
    if (d.kind === "missing_char") {
      return `第${pos}字漏写「${d.referenceChars}」`;
    }
    if (d.kind === "extra_char") {
      return `第${pos}位多写「${d.studentChars}」`;
    }
    return `第${pos}-${pos + 1}字颠倒字序「${d.studentChars}」≠「${d.referenceChars}」`;
  });
  const suffix = diffs.length > 4 ? `等共 ${diffs.length} 处字符差异` : "";
  return `${parts.join("；")}${suffix}`;
}

/**
 * Strict literal character-by-character verifier for Chinese classical dictation & vocabulary blanks.
 * Enforces zero tolerance: any single wrong, missing, extra, or transposed character yields `contradictory`.
 */
export function verifyChineseLiteral(
  studentExpr: string,
  rules: readonly FinalAnswerRule[],
  options?: ChineseLiteralVerifyOptions
): ChineseLiteralVerifyResult {
  const stripPunctuation = options?.stripPunctuation ?? true;
  const allowControlledVariants = options?.allowControlledVariants ?? true;
  const variantGroups: readonly (readonly string[])[] = allowControlledVariants
    ? [
        ...CHINESE_CONTROLLED_VARIANT_GROUPS,
        ...(options?.controlledVariantGroups ?? [])
      ]
    : [];
  const variantLookup = buildVariantLookup(variantGroups);
  const confusableLookup = buildConfusableLookup(
    options?.confusableEntries ?? CHINESE_SUBJECT_PACK.confusableCharacters ?? []
  );

  const normalizedStudent = normalizeChineseLiteral(studentExpr, stripPunctuation);
  if (!normalizedStudent || rules.length === 0) {
    return {
      status: "no_match",
      reason: !normalizedStudent ? "学生作答为空白" : "缺少参考答案规则",
      normalizedStudent,
      normalizedReference: "",
      diffs: [],
      usedControlledVariants: [],
      confusableHits: []
    };
  }

  const studentChars = [...normalizedStudent];
  let bestMismatch: ChineseLiteralVerifyResult | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
    const rule = rules[ruleIndex]!;
    const normalizedReference = normalizeChineseLiteral(rule.expression, stripPunctuation);
    if (!normalizedReference) continue;

    const refChars = [...normalizedReference];
    const aligned = alignChineseCharacters(studentChars, refChars, variantLookup, confusableLookup);

    if (aligned.distance === 0) {
      const variantNote = aligned.usedVariants.length > 0
        ? `（命中受控异体字白名单：${aligned.usedVariants.map((v) => `${v.studentChar}↔${v.referenceChar}`).join("、")}）`
        : "";
      return {
        status: "equivalent",
        reason: `字符级零容错精确匹配${variantNote}`,
        normalizedStudent,
        normalizedReference,
        matchedRuleIndex: ruleIndex,
        diffs: [],
        usedControlledVariants: aligned.usedVariants,
        confusableHits: []
      };
    }

    if (aligned.distance < bestDistance) {
      bestDistance = aligned.distance;
      const diffSummary = formatChineseDiffSummary(aligned.diffs);
      const vetoReason = aligned.confusableHits.length > 0
        ? `命中高频形近错别字红线：${aligned.confusableHits.map((h) => `「${h.studentChar}」误代「${h.referenceChar}」${h.note ? `(${h.note})` : ""}`).join("；")}，严禁脑补洗白`
        : `字词默写零容错拦截：${diffSummary}`;
      bestMismatch = {
        status: "contradictory",
        reason: `严格逐字比对不通过（一字错即 0 分）：${diffSummary}`,
        normalizedStudent,
        normalizedReference,
        matchedRuleIndex: ruleIndex,
        diffs: aligned.diffs,
        usedControlledVariants: aligned.usedVariants,
        confusableHits: aligned.confusableHits,
        vetoReason
      };
    }
  }

  return bestMismatch ?? {
    status: "no_match",
    reason: "未找到可比对的有效中文参考答案",
    normalizedStudent,
    normalizedReference: "",
    diffs: [],
    usedControlledVariants: [],
    confusableHits: []
  };
}

function tryVerifyChineseChoiceBlank(
  studentExpr: string,
  rules: readonly FinalAnswerRule[],
  choiceDomainPattern?: string
): { status: PhysicsAnswerComparisonStatus; reason: string; outOfDomain?: boolean } | null {
  if (rules.length === 0) return null;
  const domainRegex = (() => {
    if (choiceDomainPattern) {
      try {
        return new RegExp(choiceDomainPattern, "i");
      } catch {
        // Fallback below
      }
    }
    return /^[A-G]{1,6}$/i;
  })();

  const normalizeChoice = (raw: string): string =>
    raw
      .normalize("NFKC")
      .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
      .toUpperCase();

  const refChoices = rules.map((r) => normalizeChoice(r.expression));
  if (!refChoices.every((c) => c.length > 0 && domainRegex.test(c))) {
    return null;
  }

  const stuClean = normalizeChoice(studentExpr);
  if (!stuClean) {
    return { status: "no_match", reason: "选择题作答为空白" };
  }
  if (!domainRegex.test(stuClean)) {
    return {
      status: "contradictory",
      reason: `选择题作答 "${studentExpr.trim()}" 越出合法选项域`,
      outOfDomain: true
    };
  }
  const stuCanonical = [...new Set(stuClean.split(""))].sort().join("");
  const matched = refChoices.some((ref) => [...new Set(ref.split(""))].sort().join("") === stuCanonical);
  if (matched) {
    return { status: "equivalent", reason: `选项 (${stuCanonical}) 与参考答案完全一致` };
  }
  return { status: "contradictory", reason: `选项 (${stuCanonical}) 与参考答案 (${refChoices[0]}) 不一致` };
}

/**
 * Deterministic Chinese grid-paper character counter (counts CJK ideographs, Chinese punctuation,
 * and ASCII word/number tokens while ignoring pure whitespace and struck-out markdown).
 */
export function countChineseEssayCharacters(text: string): number {
  const withoutStruck = text.replace(/~~[\s\S]*?~~/g, "");
  const cleaned = withoutStruck.replace(/\s+/g, "");
  if (!cleaned) return 0;

  let count = 0;
  let i = 0;
  const chars = [...cleaned];
  while (i < chars.length) {
    const ch = chars[i]!;
    // Consecutive ASCII letters/digits occupy ~0.5 grid cell each in Chinese grid essays;
    // standard exam convention counts each continuous ASCII number/word token as 1 unit or 2 chars per box.
    if (/[A-Za-z0-9]/.test(ch)) {
      let j = i + 1;
      while (j < chars.length && /[A-Za-z0-9.]/.test(chars[j]!)) {
        j += 1;
      }
      const runLen = j - i;
      count += Math.ceil(runLen / 2);
      i = j;
      continue;
    }
    count += 1;
    i += 1;
  }
  return count;
}

/**
 * Evaluates grounding similarity between a claimed `evidenceQuote` and the student's transcribed answer.
 * Returns normalized containment scores to detect `keypoint_hallucination_audit`.
 */
export function evaluateChineseQuoteGrounding(
  evidenceQuote: string,
  studentTranscription: string
): {
  grounded: boolean;
  exactSubstring: boolean;
  orderedCharCoverage: number;
  bigramContainment: number;
} {
  const normQuote = normalizeChineseLiteral(evidenceQuote, true);
  const normTrans = normalizeChineseLiteral(studentTranscription, true);
  if (!normQuote || !normTrans) {
    return {
      grounded: false,
      exactSubstring: false,
      orderedCharCoverage: 0,
      bigramContainment: 0
    };
  }

  if (normTrans.includes(normQuote)) {
    return {
      grounded: true,
      exactSubstring: true,
      orderedCharCoverage: 1,
      bigramContainment: 1
    };
  }

  const quoteChars = [...normQuote];
  const transChars = [...normTrans];

  // Ordered subsequence coverage (tolerant to minor OCR single-char glitches)
  let qi = 0;
  for (let ti = 0; ti < transChars.length && qi < quoteChars.length; ti += 1) {
    if (transChars[ti] === quoteChars[qi]) {
      qi += 1;
    }
  }
  const orderedCharCoverage = qi / quoteChars.length;

  // Character bigram containment
  let bigramContainment = orderedCharCoverage;
  if (quoteChars.length >= 2) {
    const transBigrams = new Set<string>();
    for (let i = 0; i < transChars.length - 1; i += 1) {
      transBigrams.add(`${transChars[i]!}${transChars[i + 1]!}`);
    }
    let matchedBigrams = 0;
    const totalBigrams = quoteChars.length - 1;
    for (let i = 0; i < totalBigrams; i += 1) {
      if (transBigrams.has(`${quoteChars[i]!}${quoteChars[i + 1]!}`)) {
        matchedBigrams += 1;
      }
    }
    bigramContainment = matchedBigrams / totalBigrams;
  }

  const grounded =
    orderedCharCoverage >= 0.72
    || bigramContainment >= 0.60
    || (quoteChars.length <= 4 && orderedCharCoverage >= 0.60 && bigramContainment >= 0.50);

  return {
    grounded,
    exactSubstring: false,
    orderedCharCoverage: Number(orderedCharCoverage.toFixed(3)),
    bigramContainment: Number(bigramContainment.toFixed(3))
  };
}

function isClassicalTranslationFluencyPoint(title: string, description: string): boolean {
  return /(?:句意|大意|通顺|流畅|整体表达|译文通顺|语句通顺)/u.test(`${title} ${description}`);
}

function isClassicalTranslationSubquestion(
  subquestion: SubquestionRubric,
  rubricTitle: string,
  questionText?: string
): boolean {
  const combined = `${rubricTitle} ${subquestion.title} ${questionText ?? ""}`;
  const hasTranslationCue = /(?:翻译|译成现代汉语|文言文|文言句子)/u.test(combined);
  const hasFluencyPoint = subquestion.scorePoints.some((pt) =>
    isClassicalTranslationFluencyPoint(pt.title, pt.description)
  );
  return hasTranslationCue && hasFluencyPoint && subquestion.scorePoints.length >= 2;
}

/**
 * Classical Chinese translation linkage rule:
 * When 0 lexical/grammar keypoints are hit, the overall sentence fluency point MUST be capped to 0.
 */
export function auditClassicalTranslationLinkage(
  input: SubjectivePointAuditInput
): SubjectivePointAuditFinding[] {
  if (!isClassicalTranslationSubquestion(input.subquestion, input.rubric.title, input.questionText)) {
    return [];
  }

  const fluencyPoints = input.subquestion.scorePoints.filter((pt) =>
    isClassicalTranslationFluencyPoint(pt.title, pt.description)
  );
  const lexicalPoints = input.subquestion.scorePoints.filter((pt) =>
    !isClassicalTranslationFluencyPoint(pt.title, pt.description)
  );
  if (fluencyPoints.length === 0 || lexicalPoints.length === 0) {
    return [];
  }

  const decisionMap = new Map(input.pointDecisions.map((d) => [d.pointId, d]));
  const hitLexicalCount = lexicalPoints.filter((pt) => {
    const dec = decisionMap.get(pt.id);
    return dec && (dec.status === "satisfied" || dec.awardedScore > 0);
  }).length;

  if (hitLexicalCount > 0) {
    return [];
  }

  const findings: SubjectivePointAuditFinding[] = [];
  for (const fp of fluencyPoints) {
    const dec = decisionMap.get(fp.id);
    if (dec && (dec.awardedScore > 0 || dec.status === "satisfied")) {
      findings.push({
        kind: "custom_audit",
        subquestionId: input.subquestion.id,
        pointId: fp.id,
        severity: "cap_score",
        reason: `文言翻译关键实词/虚词/句式采分点命中数为 0，按考场联动规则将「${fp.title}」得分封顶为 0 分`,
        pointScoreCap: { pointId: fp.id, maxScore: 0 }
      });
    }
  }
  return findings;
}

export interface ChineseEssayDeductionAuditResult {
  totalDeduction: number;
  wordCountShortfallDeduction: number;
  missingTitleDeduction: number;
  typoDeduction: number;
  hardScoreCap?: number;
  finalScore: number;
  breakdown: string[];
}

/**
 * Deterministic calculator for Chinese essay global deductions (missing title, word count shortfall,
 * unique typo count capped at maxDeduct, and severe shortfall / off-topic score caps).
 */
export function evaluateChineseEssayGlobalDeductions(params: {
  rawScore: number;
  maxScore: number;
  wordCount?: number;
  missingTitle?: boolean;
  typoCount?: number;
  offTopic?: boolean;
  offTopicSeverity?: "none" | "partial" | "severe";
  globalDeductions?: readonly GlobalDeductionRule[];
  defaultMinWords?: number;
  defaultStepWords?: number;
  defaultDeductPerStep?: number;
  defaultFloorCapWords?: number;
  defaultFloorCapMaxScore?: number;
}): ChineseEssayDeductionAuditResult {
  const rules = params.globalDeductions ?? [];
  const wordRule = rules.find((r) => r.kind === "word_count_shortfall");
  const titleRule = rules.find((r) => r.kind === "missing_title");
  const typoRule = rules.find((r) => r.kind === "typo_per_char");
  const offTopicRule = rules.find((r) => r.kind === "off_topic_cap");

  const minWords = Number(wordRule?.params?.minWords ?? params.defaultMinWords ?? 800);
  const stepWords = Math.max(1, Number(wordRule?.params?.stepWords ?? params.defaultStepWords ?? 50));
  const deductPerStep = Number(wordRule?.params?.deductPerStep ?? params.defaultDeductPerStep ?? 1);
  const rawFloorCapWords =
    wordRule?.params?.floorCapWords !== undefined
      ? Number(wordRule.params.floorCapWords)
      : wordRule === undefined
        ? Number(params.defaultFloorCapWords ?? 400)
        : undefined;
  const floorCapWords =
    rawFloorCapWords !== undefined && Number.isFinite(rawFloorCapWords) && rawFloorCapWords > 0 && rawFloorCapWords < minWords
      ? rawFloorCapWords
      : undefined;
  const floorCapMaxScore = Number(wordRule?.params?.floorCapMaxScore ?? params.defaultFloorCapMaxScore ?? 20);
  const wordMaxDeduct = wordRule?.maxDeduct;

  const breakdown: string[] = [];
  let missingTitleDeduction = 0;
  let wordCountShortfallDeduction = 0;
  let typoDeduction = 0;
  let hardScoreCap: number | undefined;

  if (params.missingTitle) {
    missingTitleDeduction = Number(titleRule?.params?.deductAmount ?? titleRule?.params?.deduct ?? titleRule?.maxDeduct ?? 2);
    breakdown.push(`缺题目扣 ${missingTitleDeduction} 分`);
  }

  if (params.wordCount !== undefined && Number.isFinite(params.wordCount)) {
    if (floorCapWords !== undefined && params.wordCount < floorCapWords) {
      hardScoreCap = Math.min(hardScoreCap ?? params.maxScore, floorCapMaxScore);
      breakdown.push(`字数 ${params.wordCount} 字不足底线 ${floorCapWords} 字，总分封顶 ${floorCapMaxScore} 分`);
    } else if (params.wordCount < minWords) {
      const shortfall = minWords - params.wordCount;
      let rawDeduct: number;
      if (wordRule?.params?.deductAmount !== undefined && wordRule?.params?.stepWords === undefined) {
        rawDeduct = Number(wordRule.params.deductAmount);
      } else {
        const steps = Math.ceil(shortfall / stepWords);
        rawDeduct = steps * deductPerStep;
      }
      if (wordMaxDeduct !== undefined && Number.isFinite(wordMaxDeduct)) {
        rawDeduct = Math.min(rawDeduct, wordMaxDeduct);
      }
      wordCountShortfallDeduction = rawDeduct;
      breakdown.push(`字数 ${params.wordCount} 字（少于 ${minWords} 字共 ${shortfall} 字），计扣 ${wordCountShortfallDeduction} 分`);
    }
  }

  if (params.typoCount !== undefined && params.typoCount > 0) {
    const perChar = Number(typoRule?.params?.deductPerChar ?? 1);
    const maxTypoDeduct = Number(typoRule?.maxDeduct ?? 3);
    typoDeduction = Math.min(params.typoCount * perChar, maxTypoDeduct);
    breakdown.push(`不重复错别字 ${params.typoCount} 个，扣 ${typoDeduction} 分（上限 ${maxTypoDeduct} 分）`);
  }

  const effectiveOffTopicSeverity = params.offTopicSeverity ?? (params.offTopic ? "severe" : "none");
  if (effectiveOffTopicSeverity === "severe") {
    const cap = Number(offTopicRule?.params?.severeCapMaxScore ?? offTopicRule?.params?.capMaxScore ?? Math.round(params.maxScore * (34 / 60)));
    hardScoreCap = Math.min(hardScoreCap ?? params.maxScore, cap);
    breakdown.push(`严重跑题/偏离题意，封顶四类文上限 ${cap} 分`);
  } else if (effectiveOffTopicSeverity === "partial") {
    const cap = Number(offTopicRule?.params?.partialCapMaxScore ?? Math.round(params.maxScore * (42 / 60)));
    hardScoreCap = Math.min(hardScoreCap ?? params.maxScore, cap);
    breakdown.push(`局部偏离题意，封顶三类文上限 ${cap} 分`);
  }

  const totalDeduction = missingTitleDeduction + wordCountShortfallDeduction + typoDeduction;
  const afterDeduction = Math.max(0, params.rawScore - totalDeduction);
  const finalScore = hardScoreCap !== undefined
    ? Math.max(0, Math.min(hardScoreCap, afterDeduction))
    : Math.min(params.maxScore, afterDeduction);

  return {
    totalDeduction,
    wordCountShortfallDeduction,
    missingTitleDeduction,
    typoDeduction,
    ...(hardScoreCap !== undefined ? { hardScoreCap } : {}),
    finalScore,
    breakdown
  };
}

function resolveChineseBandDefinitions(subquestion: SubquestionRubric): readonly BandDefinition[] {
  if (subquestion.bandDefinitions && subquestion.bandDefinitions.length > 0) {
    return subquestion.bandDefinitions;
  }
  if (subquestion.maxScore >= 50) {
    return CHINESE_ESSAY_FOUR_BAND_MATRIX;
  }
  return [];
}

function auditChineseEssay(input: SubjectivePointAuditInput): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();
  const extraReviewReasons: string[] = [];

  const computedWordCount = input.studentTranscription.trim()
    ? countChineseEssayCharacters(input.studentTranscription)
    : undefined;
  const effectiveWordCount = input.bandAssessment?.estimatedWordCount ?? computedWordCount;

  const isMicroWriting = input.subquestion.maxScore <= 15;
  const defaultRule = isMicroWriting
    ? CHINESE_SUBJECT_PACK.defaultWordCountRules?.micro_writing_150
    : CHINESE_SUBJECT_PACK.defaultWordCountRules?.essay_800;

  const hasExplicitGlobalDeductions = Array.isArray(input.subquestion.globalDeductions);
  const wordRule = input.subquestion.globalDeductions?.find((r) => r.kind === "word_count_shortfall");
  const shouldAuditWordCount = !hasExplicitGlobalDeductions || wordRule !== undefined;
  const minWords = Number(wordRule?.params?.minWords ?? defaultRule?.minWords ?? 800);
  const hasFloorCap =
    wordRule?.params?.floorCapWords !== undefined
    || (!hasExplicitGlobalDeductions && defaultRule?.floorCapWords !== undefined);
  const floorCapWords = hasFloorCap
    ? Number(wordRule?.params?.floorCapWords ?? defaultRule?.floorCapWords ?? 400)
    : undefined;
  const lowerMargin = isMicroWriting ? 15 : 30;
  const upperMargin = isMicroWriting ? 10 : 10;

  // 1. Four-band matrix score consistency check
  const rawScore = input.pointDecisions.reduce((sum, d) => sum + (Number.isFinite(d.awardedScore) ? d.awardedScore : 0), 0);
  const bands = resolveChineseBandDefinitions(input.subquestion);
  const selectedBandId = input.bandAssessment?.selectedBandId?.trim();

  if (selectedBandId && bands.length > 0) {
    const matchedBand = bands.find((b) => b.bandId === selectedBandId || b.label === selectedBandId);
    if (!matchedBand) {
      const reason = `作文选定档位 "${selectedBandId}" 不在四档分档矩阵定义内，需人工复核`;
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
      const reason = `作文分档与子维累计分矛盾：选定「${matchedBand.label}」（${matchedBand.minScore}–${matchedBand.maxScore} 分），但维度累计为 ${rawScore} 分`;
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

  // 2. Word count threshold boundary check (strictly inside boundary gray zone)
  if (shouldAuditWordCount && effectiveWordCount !== undefined) {
    const nearMinWords = effectiveWordCount >= minWords - lowerMargin && effectiveWordCount <= minWords + upperMargin;
    const nearFloorCap =
      floorCapWords !== undefined
      && effectiveWordCount >= floorCapWords - 20
      && effectiveWordCount <= floorCapWords + 20;
    if (nearMinWords || nearFloorCap) {
      const boundaryLabel = nearMinWords
        ? `${minWords} 字合格线附近（估计 ${effectiveWordCount} 字，处于 ${minWords - lowerMargin}–${minWords + upperMargin} 临界区间）`
        : `${floorCapWords} 字四类封顶底线附近（估计 ${effectiveWordCount} 字）`;
      const reason = `作文估计字数落入压线临界区间：${boundaryLabel}，建议人工核对原卷方格数`;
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
  }

  // 3. Global deductions & hard cap evaluation
  const deductionAudit = evaluateChineseEssayGlobalDeductions({
    rawScore,
    maxScore: input.subquestion.maxScore,
    wordCount: shouldAuditWordCount ? effectiveWordCount : undefined,
    missingTitle: input.bandAssessment?.missingTitle,
    typoCount: input.bandAssessment?.typoCount,
    offTopic: input.bandAssessment?.offTopic,
    offTopicSeverity: input.bandAssessment?.offTopicSeverity,
    globalDeductions: input.subquestion.globalDeductions,
    defaultMinWords: defaultRule?.minWords,
    defaultStepWords: defaultRule?.stepWords,
    defaultDeductPerStep: defaultRule?.deductPerStep,
    defaultFloorCapWords: defaultRule?.floorCapWords,
    defaultFloorCapMaxScore: defaultRule?.floorCapMaxScore
  });

  if (deductionAudit.hardScoreCap !== undefined) {
    const capOverridesModel = rawScore > deductionAudit.hardScoreCap;
    const reason = `大作文触发硬封顶规则（上限 ${deductionAudit.hardScoreCap} 分）：${deductionAudit.breakdown.join("；")}`;
    findings.push({
      kind: "custom_audit",
      subquestionId: input.subquestion.id,
      severity: "cap_score",
      reason,
      capMaxScore: deductionAudit.hardScoreCap,
      ...(capOverridesModel ? { requiresHumanReview: true } : {})
    });
    if (capOverridesModel) {
      extraReviewReasons.push(reason);
    }
  } else if (deductionAudit.totalDeduction > 0) {
    findings.push({
      kind: "custom_audit",
      subquestionId: input.subquestion.id,
      severity: "warning",
      reason: `大作文全局格式扣分共 ${deductionAudit.totalDeduction} 分（扣后 ${deductionAudit.finalScore} 分）：${deductionAudit.breakdown.join("；")}`
    });
  }

  return {
    findings,
    ...(computedWordCount !== undefined ? { computedWordCount } : {}),
    ...(extraReviewReasons.length > 0 ? { extraReviewReasons } : {}),
    ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {})
  };
}

function auditChinesePointMatching(input: SubjectivePointAuditInput): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();
  const extraReviewReasons: string[] = [];

  // 1. Classical Chinese translation keyword-fluency linkage rule
  const translationFindings = auditClassicalTranslationLinkage(input);
  findings.push(...translationFindings);

  // 2. Verbatim student quote grounding check (anti-keypoint-hallucination)
  const hasTranscription = normalizeChineseLiteral(input.studentTranscription, true).length > 0;
  for (const decision of input.pointDecisions) {
    const awardedPositive = decision.status === "satisfied" || decision.awardedScore > 0;
    if (!awardedPositive) continue;

    if (!hasTranscription) {
      const reason = `采分点 ${decision.pointId} 被判给分但学生卷面转录为空白，疑似要点幻觉`;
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
      const reason = `采分点 ${decision.pointId} 判为得分但未提供学生卷面原文摘录（evidenceQuote 缺失）`;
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

    const grounding = evaluateChineseQuoteGrounding(quote, input.studentTranscription);
    if (!grounding.grounded) {
      const reason = `采分点 ${decision.pointId} 引用原文「${quote.slice(0, 24)}」与学生转录文本相似度过低（有序覆盖 ${(grounding.orderedCharCoverage * 100).toFixed(0)}%，二字重合 ${(grounding.bigramContainment * 100).toFixed(0)}%），疑似要点幻觉`;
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

  // 3. any_k_cap ceiling audit
  if (input.subquestion.scoringAggregation === "any_k_cap") {
    const awardedDecisions = input.pointDecisions.filter((d) => d.awardedScore > 0);
    const rawSum = awardedDecisions.reduce((sum, d) => sum + d.awardedScore, 0);
    const capCount = input.subquestion.pointCapCount;
    if ((capCount !== undefined && awardedDecisions.length > capCount) || rawSum > input.subquestion.maxScore) {
      findings.push({
        kind: "custom_audit",
        subquestionId: input.subquestion.id,
        severity: "cap_score",
        reason: `现代文/鉴赏 any_k_cap 封顶生效：命中 ${awardedDecisions.length} 点（累计 ${rawSum} 分），按上限 ${capCount !== undefined ? `最多计 ${capCount} 点且` : ""}不超过 ${input.subquestion.maxScore} 分截断`,
        capMaxScore: input.subquestion.maxScore
      });
    }
  }

  return {
    findings,
    ...(extraReviewReasons.length > 0 ? { extraReviewReasons } : {}),
    ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {})
  };
}

function buildChineseAtomicPrecheck(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
  const { subquestion, studentExpr, rules, ambiguousCandidates = [] } = input;
  if (rules.length === 0) return null;

  const extraConflictTriggers = new Set<NextGenConflictTrigger>();
  const advisoryNotes: string[] = [];

  // 1. Objective choice blank (`A-G` / custom choiceDomainPattern)
  const choiceRes = tryVerifyChineseChoiceBlank(studentExpr, rules, subquestion.choiceDomainPattern);
  if (choiceRes) {
    if (choiceRes.outOfDomain) {
      extraConflictTriggers.add("stroke_alteration_audit");
    }
    const candidates = [...new Set([studentExpr.trim(), ...ambiguousCandidates.map((c) => c.trim())].filter(Boolean))];
    const matchingCandidates: string[] = [];
    const nonMatchingCandidates: string[] = [];
    for (const c of candidates) {
      const r = tryVerifyChineseChoiceBlank(c, rules, subquestion.choiceDomainPattern);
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
      promptDigest: `[${subquestion.id}] 语文客观选项预检="${studentExpr || "(空)"}" -> ${choiceRes.status}（${choiceRes.reason}）`
    };
    return {
      summary,
      ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {})
    };
  }

  // 2. Strict literal character-by-character verification (dictation / vocabulary)
  const rubricVariants = subquestion.controlledVariantWhitelist;
  const literalOptions: ChineseLiteralVerifyOptions = {
    stripPunctuation: true,
    allowControlledVariants: true,
    ...(rubricVariants && rubricVariants.length > 0 ? { controlledVariantGroups: rubricVariants } : {})
  };
  const primary = verifyChineseLiteral(studentExpr, rules, literalOptions);

  if (primary.usedControlledVariants.length > 0) {
    advisoryNotes.push(
      `命中受控异体字白名单：${primary.usedControlledVariants.map((v) => `${v.studentChar}↔${v.referenceChar}`).join("、")}`
    );
  }
  if (primary.confusableHits.length > 0) {
    for (const hit of primary.confusableHits) {
      advisoryNotes.push(
        `形近高频错别字预警（第${hit.index + 1}字）：卷面「${hit.studentChar}」vs 标准「${hit.referenceChar}」${hit.note ? `（${hit.note}）` : ""}，必须逐笔核实，严禁按古诗先验洗白`
      );
    }
  }

  const uniqueCandidates = [...new Set([studentExpr.trim(), ...ambiguousCandidates.map((c) => c.trim())].filter(Boolean))];
  const matchingCandidates: string[] = [];
  const nonMatchingCandidates: string[] = [];
  for (const candidate of uniqueCandidates) {
    const evalRes = verifyChineseLiteral(candidate, rules, literalOptions);
    if (evalRes.status === "equivalent") matchingCandidates.push(candidate);
    else nonMatchingCandidates.push(candidate);
  }

  if (matchingCandidates.length > 0 && nonMatchingCandidates.length > 0) {
    extraConflictTriggers.add("score_sensitive_ambiguity");
  }

  const summary: SymbolicPrecheckSummary = {
    subquestionId: subquestion.id,
    effectiveExpression: studentExpr,
    effectiveMatchStatus: primary.status,
    effectiveReason: primary.reason,
    valueRelation: primary.status === "equivalent" ? "exact_equal" : primary.status === "contradictory" ? "unequal" : "unparsed",
    precisionRelation: primary.status === "equivalent" ? "exact_match" : "not_applicable",
    significantFiguresExpected: null,
    significantFiguresObserved: null,
    significantFiguresSatisfied: null,
    matchingCandidates,
    nonMatchingCandidates,
    promptDigest: `[${subquestion.id}] 语文 strict_literal 逐字预检="${studentExpr || "(空)"}" -> ${primary.status}（${primary.reason}）`
  };

  return {
    summary,
    ...(extraConflictTriggers.size > 0 ? { extraConflictTriggers: [...extraConflictTriggers] } : {}),
    ...(primary.vetoReason ? { vetoReason: primary.vetoReason } : {}),
    ...(advisoryNotes.length > 0 ? { advisoryNotes } : {})
  };
}

export const chineseVerifierPlugin: SubjectVerifierPlugin = {
  subject: "chinese",
  displayName: "语文",
  verifyAtomicAnswer(input: AtomicAnswerVerifyInput): AtomicAnswerVerifyOutput | null {
    return buildChineseAtomicPrecheck(input);
  },
  auditSubjectiveResponse(input: SubjectivePointAuditInput): SubjectivePointAuditOutput | null {
    if (input.gradingParadigm === "rubric_band_essay" || input.subquestion.scoringAggregation === "band_matrix") {
      return auditChineseEssay(input);
    }
    if (input.gradingParadigm === "point_matching") {
      return auditChinesePointMatching(input);
    }
    return null;
  }
};

export default chineseVerifierPlugin;
