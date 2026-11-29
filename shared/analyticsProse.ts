import {
  DEEP_DIAGNOSIS_ANCHOR_ROLE_LABELS,
  DEEP_DIAGNOSIS_BLINDSPOT_LABELS,
  DEEP_DIAGNOSIS_CATEGORY_LABELS,
  DEEP_DIAGNOSIS_CONFIDENCE_LABELS,
  DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS,
  DEEP_DIAGNOSIS_RELIABILITY_LABELS,
  DEEP_DIAGNOSIS_SCOPE_LABELS,
  DEEP_DIAGNOSIS_TIER_LABELS,
  DEEP_DIAGNOSIS_VERDICT_LABELS,
  PHYSICS_COMPETENCY_KEYS,
  PHYSICS_COMPETENCY_LABELS,
  WRONG_ANSWER_CATEGORIES,
  WRONG_ANSWER_CATEGORY_LABELS,
  type PhysicsCompetencyKey,
  type WrongAnswerCategory
} from "./types.js";

const LEADING_QUESTION_TYPE_PREFIX_RE =
  /^\s*(?:非?选择题|多选题|单选题|解答题|计算题|实验题|填空题)[。：:.\s]+/u;

const AUDIT_DISCLAIMER_PATTERNS: readonly RegExp[] = [
  /这是另一种口径[。.]?\s*/g,
  /此处只比较展示的两份卷[。.]?\s*/g,
  /这个样本用于对照另一类卷面[。.]?\s*/g,
  /不同组可以重叠[。.]?\s*/g,
  /整问留白及未逐步记载的满分卷不进入这些分母[。.]?\s*/g,
  /衔接比例取同一份卷上有明确步骤证据的记录[，,。.]?\s*/g,
  /另看全班逐卷归纳[，,]?\s*/g,
  /全班逐卷归纳中[，,]?\s*/g,
  /逐卷归纳有\s*/g,
  /(?:故|因此)?终审裁决(?:判定|裁定)?(?:为)?(?:错误|不正确|正确|缺失|待核)?(?:[（(]\s*(?:incorrect|correct|missing|uncertain)\s*[)）])?[。.]?\s*[)）]?\s*/gi,
  /终审裁定[^。；\n]*[。；]?\s*/g,
  /终审裁决\s*[（(]/g,
  /(?:故|因此)?(?:判定|裁定)为\s*(?:incorrect|correct|missing|uncertain)\s*[。.）)]?\s*/gi,
  /[（(]\s*(?:incorrect|correct|missing|uncertain)\s*[)）]/gi,
  /本空参考答案及评分标准明确要求为[^，。；\n]*[，。；]\s*/g
];

const ENUM_LABEL_EXACT_MAP = new Map<string, string>([
  ...Object.entries(PHYSICS_COMPETENCY_LABELS),
  ...Object.entries(WRONG_ANSWER_CATEGORY_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_VERDICT_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_SCOPE_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_CONFIDENCE_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_CATEGORY_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_BLINDSPOT_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_ANCHOR_ROLE_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_RELIABILITY_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS),
  ...Object.entries(DEEP_DIAGNOSIS_TIER_LABELS)
]);

const DEEP_V3_SNAKE_ENUM_TRANSLATIONS: ReadonlyArray<[string, string]> = [
  ["same_score_different_cause", "同分异因隐性分层"],
  ["same_score_divergence", "同分异因对照"],
  ["cross_subq_propagation", "跨问误差传导"],
  ["cross_step_propagation", "跨问误差传导链"],
  ["high_scorer_bottleneck", "高分段隐性盲区"],
  ["high_scorer_blindspot", "高分段隐性盲区"],
  ["low_scorer_high_leverage", "低分段高杠杆提分点"],
  ["low_scorer_leverage", "低分段高杠杆提分点"],
  ["strategy_path_divergence", "解法路径分化"],
  ["effort_score_paradox", "动笔受阻未结题"],
  ["standard_weakness", "主干共性卡点"],
  ["surface_execution", "表层执行与规范失误"],
  ["deep_cognitive", "深层概念与建模缺陷"],
  ["strategy_divergence", "解题路径与策略分化"],
  ["structural_blindspot", "跨问结构与隐性盲区"],
  ["insufficient_evidence", "证据不足暂不归因"],
  ["low_sample_exploratory", "小样本探索"],
  ["individual_case", "零星个案观察"],
  ["near_miss_vs_full", "临门一脚与满分对照"],
  ["tier_watershed", "梯队分水岭对照"],
  ["cross_question_transfer", "跨问传导对照"],
  ["error_vs_exemplar", "典型错例与规范范例对照"],
  ["contrast_positive", "正面规范对照"],
  ["contrast_negative", "典型偏离对照"],
  ["strong_propagation_candidate", "跨问强关联候选"],
  ["decoupled_or_independent", "跨问统计独立"],
  ["inverse_immune_notable", "存在明显前错后对免疫现象"],
  ["zero_variance", "单侧零变异"],
  ["needs_review", "待人工复核"],
  ["low_confidence_review", "低置信复核卷"],
  ["prior_anchor_flip", "锚点复核分歧"]
];

function formatZeroToOneRateAsPercent(rawNum: string, explicitPercent?: string): string {
  const num = Number(rawNum);
  if (!Number.isFinite(num)) return explicitPercent ? `${rawNum}%` : rawNum;
  if (explicitPercent) {
    return `${num.toFixed(1)}%`;
  }
  if (num >= 0 && num <= 1) {
    return `${(num * 100).toFixed(1)}%`;
  }
  return `${num.toFixed(1)}%`;
}

/**
 * Strips leading model-ese question-type prefixes such as "非选择题。" or "计算题：".
 */
export function stripModelBoilerplatePrefix(text: string): string {
  return text.replace(LEADING_QUESTION_TYPE_PREFIX_RE, "");
}

/**
 * Strips leaked statistical-audit disclaimers and meta-commentary that distract teachers
 * during live classroom review while preserving concrete physics diagnosis.
 */
export function stripAuditDisclaimerJargon(text: string): string {
  let out = text;
  for (const pattern of AUDIT_DISCLAIMER_PATTERNS) {
    out = out.replace(pattern, "");
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

const LATEX_N_COMMAND_SUFFIX_RE =
  /^(?:abla|atural|eg|eq|ewline|exists|geq|gtr|Leftarrow|leftarrow|leq|less|mid|ot(?=[=\s\\{<>\[\]]|$)|otin|parallel|prec|Rightarrow|rightarrow|shortmid|shortparallel|sim|subseteq|supseteq|triangleleft|triangleright|vdash|warrow|e(?![A-Za-z])|i(?![A-Za-z])|u(?![A-Za-z]))/;

/**
 * Unescapes literal `\n` (not preceded by `\`) into real newlines while strictly
 * preserving valid lowercase LaTeX commands such as `\neq`, `\nu`, `\nabla`, `\not`,
 * `\notin`, `\nless`, `\ngtr`, `\nmid`, `\ni`, `\natural`, `\newline`.
 */
export function unescapeAnalyticsLineBreaks(text: string): string {
  if (!text) return text;
  return text.replace(/(?<!\\)\\n/g, (match, offset: number, source: string) => {
    const rest = source.slice(offset + 2);
    if (LATEX_N_COMMAND_SUFFIX_RE.test(rest)) {
      return match;
    }
    // Any literal `\n` not matching a valid `\n*` LaTeX command (already protected above,
    // including `\neq`/`\nu`/`\nabla`/`\not`/`\notin`/`\nLeftarrow`/`\nRightarrow`) followed by
    // an uppercase symbol/option (`R-R\cos\theta`, `E_{kC}`, `A.`), a lowercase math variable (`v_x`, `a=2`),
    // another LaTeX command (`\cos`), digit, `$`, whitespace, or CJK is an escaped line break.
    if (/^(?:[A-Z]|[a-z](?:[_^=+\-*/(]|\s*[=+\-*/])|\\|[\s0-9（(①②③④⑤⑥【\u3400-\u9fff$])/.test(rest)) {
      return "\n";
    }
    return match;
  });
}

/**
 * Translates any leaked camelCase statistical keys, 0..1 decimal ratios (including 1-decimal `0.5`),
 * `WRONG_ANSWER_CATEGORIES` enum keys, and `PHYSICS_COMPETENCY_KEYS` enum keys
 * into idiomatic Chinese physics teaching terminology.
 *
 * Single source of truth shared between server (`learningAnalyticsProse.ts`) and
 * frontend (`PedagogicalMathProse.tsx`).
 */
export function translateLeakedAnalyticsKeysAndEnums(text: string): string {
  if (!text) return "";
  const exactLabel = ENUM_LABEL_EXACT_MAP.get(text.trim());
  if (exactLabel) return exactLabel;

  let out = text;

  const rateKeySpecs: ReadonlyArray<{ pattern: RegExp; label: string }> = [
    { pattern: /\bmasteryRate\b/gi, label: "做对率" },
    { pattern: /\b(?:scoreRate|difficultyIndex)\b/gi, label: "得分率" },
    { pattern: /\bshareOfTotalLostPoints\b/gi, label: "占总失分" },
    { pattern: /\bshareOfSubquestionLoss\b/gi, label: "占本问失分" },
    { pattern: /\b(?:shareOfWrong|shareOfWrongPct)\b/gi, label: "占错答" },
    { pattern: /\b(?:shareOfCohort|shareOfCohortPct)\b/gi, label: "占参评人数" },
    { pattern: /\bfullScoreRate\b/gi, label: "满分率" },
    { pattern: /\bzeroScoreRate\b/gi, label: "零分率" }
  ];

  for (const { pattern, label } of rateKeySpecs) {
    const kvRe = new RegExp(
      `${pattern.source}\\s*(?:[=:：]\\s*|(仅|为|是|达|约)\\s*)(\\d+(?:\\.\\d+)?)(%)?`,
      "gi"
    );
    out = out.replace(kvRe, (_m, adv: string | undefined, numStr: string, pctSign: string | undefined) => {
      const pctText = formatZeroToOneRateAsPercent(numStr, pctSign);
      return adv ? `${label}${adv} ${pctText}` : `${label} ${pctText}`;
    });
  }

  // Convert raw 0..1 decimals attached directly to Chinese rate terms (e.g. "得分率0.5" -> "得分率 50.0%", "得分率0.672" -> "得分率 67.2%")
  out = out.replace(
    /(得分率|做对率|掌握率|满分率|零分率)\s*(仅|为|是|达|约)?\s*(0\.\d+)(?!\d|\s*%)/g,
    (_m, label: string, adv: string | undefined, decStr: string) => {
      const pctText = `${(Number(decStr) * 100).toFixed(1)}%`;
      return adv ? `${label}${adv} ${pctText}` : `${label} ${pctText}`;
    }
  );

  const countKeySpecs: ReadonlyArray<{ pattern: RegExp; format: (n: string, adv?: string) => string }> = [
    {
      pattern: /\bwroteWrongCount\b/gi,
      format: (n, adv) => (adv ? `写错${adv} ${n} 人` : `写错 ${n} 人`)
    },
    {
      pattern: /\bomittedCount\b/gi,
      format: (n, adv) => (adv ? `未写出${adv} ${n} 人` : `未写出 ${n} 人`)
    },
    {
      pattern: /\battemptedStalledNoFinalAnswerCount\b/gi,
      format: (n, adv) => (adv ? `推导中途卡壳未结题${adv} ${n} 人` : `推导中途卡壳未结题 ${n} 人`)
    },
    {
      pattern: /\battemptedMissingResultCount\b/gi,
      format: (n, adv) => (adv ? `推导中途未结题${adv} ${n} 人` : `推导中途未结题 ${n} 人`)
    },
    {
      pattern: /\bpureBlankCount\b/gi,
      format: (n, adv) => (adv ? `未动笔空白${adv} ${n} 人` : `未动笔空白 ${n} 人`)
    },
    {
      pattern: /\bpureBlankSheetCount\b/gi,
      format: (n, adv) => (adv ? `整卷空白${adv} ${n} 人` : `整卷空白 ${n} 人`)
    },
    {
      pattern: /\battemptedZeroScoreCount\b/gi,
      format: (n, adv) => (adv ? `动笔零分${adv} ${n} 人` : `动笔零分 ${n} 人`)
    },
    {
      pattern: /\balteredToWrongCount\b/gi,
      format: (n, adv) => (adv ? `涂改答错${adv} ${n} 人` : `涂改答错 ${n} 人`)
    },
    {
      pattern: /\bmasteredCount\b/gi,
      format: (n, adv) => (adv ? `做对${adv} ${n} 人` : `做对 ${n} 人`)
    },
    {
      pattern: /\bcorrectCount\b/gi,
      format: (n, adv) => (adv ? `答对${adv} ${n} 人` : `答对 ${n} 人`)
    },
    {
      pattern: /\bincorrectCount\b/gi,
      format: (n, adv) => (adv ? `答错${adv} ${n} 人` : `答错 ${n} 人`)
    },
    {
      pattern: /\bunreadableCount\b/gi,
      format: (n, adv) => (adv ? `字迹难辨${adv} ${n} 人` : `字迹难辨 ${n} 人`)
    },
    {
      pattern: /\bevaluatedSampleCount\b/gi,
      format: (n, adv) => (adv ? `有效参评${adv} ${n} 人` : `有效参评 ${n} 人`)
    },
    {
      pattern: /\bsampleCount\b/gi,
      format: (n, adv) => (adv ? `样本${adv} ${n} 人` : `样本 ${n} 人`)
    },
    {
      pattern: /\baffectedStudentCount\b/gi,
      format: (n, adv) => (adv ? `受阻${adv} ${n} 人` : `受阻 ${n} 人`)
    },
    {
      pattern: /\bstudentCount\b/gi,
      format: (n, adv) => (adv ? `${adv} ${n} 人` : `${n} 人`)
    },
    {
      pattern: /\b(?:fullScoreCount|fullSubqCount)\b/gi,
      format: (n, adv) => (adv ? `满分${adv} ${n} 人` : `满分 ${n} 人`)
    },
    {
      pattern: /\b(?:zeroScoreCount|zeroSubqCount)\b/gi,
      format: (n, adv) => (adv ? `零分${adv} ${n} 人` : `零分 ${n} 人`)
    },
    {
      pattern: /\bpartialOrStalledCount\b/gi,
      format: (n, adv) => (adv ? `部分得分或中途受阻${adv} ${n} 人` : `部分得分或中途受阻 ${n} 人`)
    },
    {
      pattern: /\binstanceCount\b/gi,
      format: (n, adv) => (adv ? `${adv} ${n} 人次` : `${n} 人次`)
    },
    {
      pattern: /\bpointsLost\b/gi,
      format: (n, adv) => (adv ? `累计失${adv} ${n} 分` : `累计失 ${n} 分`)
    },
    {
      pattern: /\bmissing\b/gi,
      format: (n, adv) => (adv ? `未写出结果${adv} ${n} 人` : `未写出结果 ${n} 人`)
    }
  ];

  for (const { pattern, format } of countKeySpecs) {
    const kvRe = new RegExp(
      `${pattern.source}\\s*(?:[=:：]\\s*|(仅|为|是|达|约)\\s*)(\\d+(?:\\.\\d+)?)`,
      "gi"
    );
    out = out.replace(kvRe, (_m, adv: string | undefined, numStr: string) => format(numStr, adv));
  }

  out = out
    .replace(/\bisSteepDropoff\s*=\s*true\b/gi, "关键薄弱环节")
    .replace(/\bisSteepDropoff\s*=\s*false\b/gi, "非陡降环节")
    .replace(/\bisKeyBottleneck\s*=\s*true\b/gi, "关键卡点步骤")
    .replace(/\bisKeyBottleneck\s*=\s*false\b/gi, "非关键卡点")
    .replace(/\bdiscriminationIndex\s*[=:：]\s*(\d+(?:\.\d+)?)/gi, "区分度 $1")
    .replace(/\bmeanScore\s*[=:：]\s*(\d+(?:\.\d+)?)/gi, "均分 $1 分")
    .replace(/\bmedianScore\s*[=:：]\s*(\d+(?:\.\d+)?)/gi, "中位数 $1 分")
    .replace(/\bstdDev\s*[=:：]\s*(\d+(?:\.\d+)?)/gi, "标准差 $1");

  // Translate leaked WRONG_ANSWER_CATEGORIES enum keys (e.g. `blank_abandoned类` -> `未动笔空白放弃`)
  for (const cat of WRONG_ANSWER_CATEGORIES) {
    const label = WRONG_ANSWER_CATEGORY_LABELS[cat as WrongAnswerCategory];
    const enumRe = new RegExp(
      `(?:\\b(?:category|lossCategory)\\s*[=:：]\\s*)?["']?\\b${cat}\\b["']?(?:类|项|型)?`,
      "g"
    );
    out = out.replace(enumRe, label);
  }

  // Translate leaked PHYSICS_COMPETENCY_KEYS enum keys (e.g. `targetedWeakness: "graph_physics_translation"`)
  for (const key of PHYSICS_COMPETENCY_KEYS) {
    const label = PHYSICS_COMPETENCY_LABELS[key as PhysicsCompetencyKey];
    const compRe = new RegExp(
      `(?:\\b(?:competencyKey|targetedWeakness)\\s*[=:：]\\s*)?["']?\\b${key}\\b["']?(?:维|类)?`,
      "g"
    );
    out = out.replace(compRe, label);
  }

  // Translate leaked Deep Diagnosis V3 snake_case enum tokens (UX Gate 1: zero internal enum leaks)
  for (const [token, label] of DEEP_V3_SNAKE_ENUM_TRANSLATIONS) {
    const tokenRe = new RegExp(
      `(?:\\b(?:verdict|scope|category|blindspotType|reliabilityLevel|contrastKind|relationKind|role)\\s*[=:：]\\s*)?["']?\\b${token}\\b["']?(?:类|项|型)?`,
      "g"
    );
    out = out.replace(tokenRe, label);
  }

  // Translate leaked prefixed verdict/scope/confidence pairs (e.g. `verdict=confirmed`, `scope: cohort`)
  out = out
    .replace(/\bverdict\s*[=:：]\s*["']?(?:confirmed|CONFIRMED)["']?/g, "卷面实证确立")
    .replace(/\bverdict\s*[=:：]\s*["']?(?:refined|REFINED)["']?/g, "反例修正后确立")
    .replace(/\bverdict\s*[=:：]\s*["']?(?:falsified|FALSIFIED)["']?/g, "经反例证伪剔除")
    .replace(/\bscope\s*[=:：]\s*["']?cohort["']?/g, "全班共性规律")
    .replace(/\bscope\s*[=:：]\s*["']?subgroup["']?/g, "特定群体分层现象")
    .replace(/\bconfidence\s*[=:：]\s*["']?abstain["']?/g, "诚实弃权");

  // Standalone fallback if any bare camelCase statistical key remains without `= value`
  const standaloneFallbacks: ReadonlyArray<[RegExp, string]> = [
    [/\bmasteryRate\b/g, "做对率"],
    [/\bscoreRate\b/g, "得分率"],
    [/\bdifficultyIndex\b/g, "得分率"],
    [/\bdiscriminationIndex\b/g, "区分度"],
    [/\bshareOfTotalLostPoints\b/g, "占总失分比例"],
    [/\bshareOfSubquestionLoss\b/g, "占本问失分比例"],
    [/\bwroteWrongCount\b/g, "写错人数"],
    [/\bomittedCount\b/g, "未写出人数"],
    [/\battemptedStalledNoFinalAnswerCount\b/g, "推导中途卡壳未结题人数"],
    [/\battemptedMissingResultCount\b/g, "推导中途未结题人数"],
    [/\bpureBlankCount\b/g, "未动笔空白人数"],
    [/\bpureBlankSheetCount\b/g, "整卷空白人数"],
    [/\battemptedZeroScoreCount\b/g, "动笔零分人数"],
    [/\balteredToWrongCount\b/g, "涂改答错人数"],
    [/\binstanceCount\b/g, "失分人次"],
    [/\bpointsLost\b/g, "累计失分"],
    [/\bevaluatedSampleCount\b/g, "有效参评人数"],
    [/\bfullSubqCount\b/g, "本问满分人数"],
    [/\bpartialOrStalledCount\b/g, "部分得分人数"],
    [/\bzeroSubqCount\b/g, "本问零分人数"],
    [/\bisKeyBottleneck\b/g, "核心卡点步骤"],
    [/\bisSteepDropoff\b/g, "关键薄弱环节"],
    [/\bsolutionApproachTag\b/g, "解法思路标签"],
    [/\bsolutionApproaches\b/g, "一题多解归类"],
    [/\bbatchSlice\b/g, "班级批次切片"],
    [/\bpFailGivenFail\b/g, "前问失分时后问失分率"],
    [/\bpFailGivenPass\b/g, "前问满分时后问失分率"],
    [/\bfisherPValue\b/g, "精确检验显著性水平"],
    [/\bisZeroVariance\b/g, "单侧零变异状态"],
    [/\baffectedRecordIds\b/g, "受影响答卷清单"],
    [/\bdenominatorCount\b/g, "统计分母人数"],
    [/\breportedAffectedCount\b/g, "受影响人数"],
    [/\bblindspotType\b/g, "盲区类型"],
    [/\brecordIdA\b/g, "对照样本甲"],
    [/\brecordIdB\b/g, "对照样本乙"],
    [/\brecordId\b/g, "答卷编号"],
    [/\bsubquestionId\b/g, "小问编号"],
    [/\bscorePointId\b/g, "得分点编号"],
    [/\bdeepDiagnosis\b/g, "深度诊断"],
    [/\bverifiedFindings\b/g, "已核验发现"],
    [/\bhiddenSubgroups\b/g, "隐性分层"],
    [/\bcontrastPairs\b/g, "并排对照样本"]
  ];

  for (const [re, cn] of standaloneFallbacks) {
    out = out.replace(re, cn);
  }

  return out;
}

/**
 * Cleans short plain-text tag badges (such as `shortErrorTag`, `badgeText`, `tag`)
 * without introducing raw `$` delimiters into non-MathText badges.
 */
export function sanitizeShortTagDisplay(tag: string): string {
  if (!tag) return tag;
  return stripAuditDisclaimerJargon(
    stripModelBoilerplatePrefix(translateLeakedAnalyticsKeysAndEnums(tag.trim()))
  )
    .replace(/\$/g, "")
    .replace(/(\d)\s*\\(?:mathrm|text(?:bf|rm|it|sf|tt|up|normal)?|mathbf)\{([^{}]+)\}/g, "$1 $2")
    .replace(/\\(?:mathrm|text(?:bf|rm|it|sf|tt|up|normal)?|mathbf)\{([^{}]+)\}/g, "$1")
    .replace(/\\[,;:!]/g, " ")
    .replace(/\\theta\b|(?<![A-Za-z])theta(?![A-Za-z])/g, "θ")
    .replace(/\\mu\b|(?<![A-Za-z])mu(?![A-Za-z])/g, "μ")
    .replace(/\\Delta\b|(?<![A-Za-z])Delta(?![A-Za-z])/g, "Δ")
    .replace(/\\alpha\b/g, "α")
    .replace(/\\beta\b/g, "β")
    .replace(/\\omega\b/g, "ω")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function isBalancedLatexCandidate(candidate: string): boolean {
  let braceDepth = 0;
  let dollarOpen = false;
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i]!;
    if (ch === "\\") {
      if (i + 1 >= candidate.length) return false;
      i += 1;
      continue;
    }
    if (ch === "$") dollarOpen = !dollarOpen;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}") {
      braceDepth -= 1;
      if (braceDepth < 0) return false;
    }
  }
  if (braceDepth !== 0 || dollarOpen) return false;
  // Reject trailing incomplete command or dangling binary/script operator like `\frac{a}`, `_`, `^`, `\`
  if (/(?:\\[A-Za-z]*|[_^=+\-*/]|\\frac\s*\{[^{}]*\})\s*$/.test(candidate)) {
    return false;
  }
  return true;
}

function repairUnbalancedLatexBracesAndDollars(raw: string): string {
  // Drop stray closing braces and unclosed trailing commands, then balance open `{` and `$`.
  let out = "";
  let braceDepth = 0;
  let dollarCount = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === "\\") {
      if (i + 1 < raw.length) {
        out += ch + raw[i + 1]!;
        i += 1;
      }
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      out += ch;
    } else if (ch === "}") {
      if (braceDepth > 0) {
        braceDepth -= 1;
        out += ch;
      }
    } else if (ch === "$") {
      dollarCount += 1;
      out += ch;
    } else {
      out += ch;
    }
  }
  out = out.replace(/(?:\\[A-Za-z]*|[_^=+\-*/])\s*$/, "").trim();
  if (braceDepth > 0) {
    out += "}".repeat(braceDepth);
  }
  if (dollarCount % 2 === 1) {
    const lastDollar = out.lastIndexOf("$");
    if (lastDollar >= 0) {
      out = out.slice(0, lastDollar) + out.slice(lastDollar + 1);
    }
  }
  return out.trim();
}

/**
 * Extracts a clean, brace-balanced, KaTeX-safe single-line equation quote from raw decision evidence
 * without EVER slicing midway through `\frac{...}{...}`, `{...}`, or `$...$`.
 * When the input itself contains unbalanced braces or exceeds `maxLen` without commas,
 * falls back safely to top-level whitespace/operator cuts or brace-balanced repair.
 */
export function extractSafeLatexProcessQuote(rawQuote: string, maxLen = 150): string {
  if (!rawQuote) return "";
  const firstLineRaw = rawQuote
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLineRaw) return "";
  const firstLine = firstLineRaw
    .replace(/([_^])\{\s*([\u3400-\u9fff]{1,6})\s*\}/g, "$1{\\text{$2}}")
    .replace(/([_^])([\u3400-\u9fff]{1,3})/g, "$1{\\text{$2}}");

  if (firstLine.length <= maxLen) {
    if (isBalancedLatexCandidate(firstLine)) {
      return firstLine;
    }
    const repairedShort = repairUnbalancedLatexBracesAndDollars(firstLine);
    if (repairedShort && isBalancedLatexCandidate(repairedShort)) {
      return repairedShort;
    }
  }

  // Try cutting at top-level equation clause separators (`,`, `，`, `;`, `；`, `\quad`, `\qquad`)
  const clauseBreakPositions: number[] = [];
  const softBreakPositions: number[] = [];
  let depth = 0;
  let inDollar = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i]!;
    if (ch === "\\") {
      const rest = firstLine.slice(i);
      const spaceCmd = /^\\(?:quad|qquad)\b/.exec(rest);
      if (spaceCmd && depth === 0 && !inDollar) {
        clauseBreakPositions.push(i);
      }
      i += 1;
      continue;
    }
    if (ch === "$") inDollar = !inDollar;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && depth > 0) depth -= 1;
    else if (depth === 0 && !inDollar) {
      if (ch === "," || ch === "，" || ch === ";" || ch === "；") {
        clauseBreakPositions.push(i);
      } else if (ch === " " || ch === "\t") {
        softBreakPositions.push(i);
      }
    }
  }

  const validUnderMax = clauseBreakPositions
    .map((pos) => firstLine.slice(0, pos).trim())
    .filter((cand) => cand.length > 0 && cand.length <= maxLen && isBalancedLatexCandidate(cand));
  if (validUnderMax.length > 0) {
    return validUnderMax[validUnderMax.length - 1]!;
  }

  const firstValidClause = clauseBreakPositions
    .map((pos) => firstLine.slice(0, pos).trim())
    .find((cand) => cand.length > 0 && isBalancedLatexCandidate(cand));
  if (firstValidClause) {
    return firstValidClause;
  }

  const validSoftUnderMax = softBreakPositions
    .map((pos) => firstLine.slice(0, pos).trim())
    .filter((cand) => cand.length > 0 && cand.length <= maxLen && isBalancedLatexCandidate(cand));
  if (validSoftUnderMax.length > 0) {
    return validSoftUnderMax[validSoftUnderMax.length - 1]!;
  }

  if (isBalancedLatexCandidate(firstLine)) {
    return firstLine;
  }

  const repaired = repairUnbalancedLatexBracesAndDollars(firstLine);
  if (repaired && isBalancedLatexCandidate(repaired)) {
    return repaired;
  }
  return repaired || firstLine.replace(/[{}]/g, "").trim();
}

/**
 * Math-aware prose truncation: guarantees we NEVER slice inside `$...$`, `$$...$$`,
 * `{...}` brace groups, LaTeX control sequences (`\frac`, `\sqrt`, etc.), or UTF-16 surrogate pairs.
 */
export function truncateMathSafeProse(raw: string, maxLen: number, ellipsis = "…"): string {
  if (!raw || maxLen <= 0) return "";
  const trimmed = raw.trim();
  if (trimmed.length <= maxLen) return trimmed;

  const budget = Math.max(1, maxLen - ellipsis.length);
  let inMath: null | "$" | "$$" | "\\(" | "\\[" = null;
  let braceDepth = 0;
  let lastSafePos = 0;
  let lastPreferredBreakPos = 0;
  let firstCompleteSpanEnd = -1;

  const isPunctBreak = (ch: string) => /[。；;，,、！？!?]/.test(ch);
  const isTrailingUnsafeStart = (idx: number): boolean => {
    const prefix = trimmed.slice(0, idx);
    return /(?:\\[A-Za-z]*|[_^])\s*$/.test(prefix);
  };

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;

    // Handle `\(...\)`, `\[...\]`, escaped `\$`, and LaTeX command tokens atomically
    if (ch === "\\") {
      const next = trimmed[i + 1];
      if (inMath === null && next === "(") {
        inMath = "\\(";
        i += 1;
        continue;
      }
      if (inMath === "\\(" && next === ")") {
        inMath = null;
        const afterClose = i + 2;
        i += 1;
        if (firstCompleteSpanEnd === -1 && braceDepth === 0) firstCompleteSpanEnd = afterClose;
        if (braceDepth === 0 && afterClose <= budget) lastSafePos = afterClose;
        continue;
      }
      if (inMath === null && next === "[") {
        inMath = "\\[";
        i += 1;
        continue;
      }
      if (inMath === "\\[" && next === "]") {
        inMath = null;
        const afterClose = i + 2;
        i += 1;
        if (firstCompleteSpanEnd === -1 && braceDepth === 0) firstCompleteSpanEnd = afterClose;
        if (braceDepth === 0 && afterClose <= budget) lastSafePos = afterClose;
        continue;
      }

      const rest = trimmed.slice(i);
      const cmdMatch = /^\\[A-Za-z]+/.exec(rest);
      const tokenLen = cmdMatch ? cmdMatch[0].length : (i + 1 < trimmed.length ? 2 : 1);
      const afterToken = i + tokenLen;
      i = afterToken - 1;
      if (inMath === null && braceDepth === 0 && afterToken <= budget && !isTrailingUnsafeStart(afterToken)) {
        lastSafePos = afterToken;
      }
      continue;
    }

    // Handle `$$` and `$` math delimiters
    if (ch === "$") {
      if (inMath === "$$" && trimmed[i + 1] === "$") {
        inMath = null;
        const afterClose = i + 2;
        i += 1;
        if (firstCompleteSpanEnd === -1 && braceDepth === 0) firstCompleteSpanEnd = afterClose;
        if (braceDepth === 0 && afterClose <= budget) {
          lastSafePos = afterClose;
        }
        continue;
      }
      if (inMath === null && trimmed[i + 1] === "$") {
        inMath = "$$";
        i += 1;
        continue;
      }
      if (inMath === "$") {
        inMath = null;
        const afterClose = i + 1;
        if (firstCompleteSpanEnd === -1 && braceDepth === 0) firstCompleteSpanEnd = afterClose;
        if (braceDepth === 0 && afterClose <= budget) {
          lastSafePos = afterClose;
        }
        continue;
      }
      if (inMath === null) {
        inMath = "$";
        continue;
      }
    }

    if (ch === "{") {
      braceDepth += 1;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      const afterClose = i + 1;
      const nextNonWs = trimmed.slice(afterClose).trimStart()[0];
      const danglingFracArg = /\\(?:frac|dfrac|tfrac)\s*\{[^{}]*\}\s*$/.test(trimmed.slice(0, afterClose)) || nextNonWs === "{";
      if (inMath === null && braceDepth === 0 && !danglingFracArg) {
        if (firstCompleteSpanEnd === -1) firstCompleteSpanEnd = afterClose;
        if (afterClose <= budget && !isTrailingUnsafeStart(afterClose)) {
          lastSafePos = afterClose;
        }
      }
      continue;
    }

    // Never split a UTF-16 surrogate pair
    const code = trimmed.charCodeAt(i);
    const stepEnd = code >= 0xd800 && code <= 0xdbff && i + 1 < trimmed.length ? i + 2 : i + 1;
    if (stepEnd === i + 2) i += 1;

    if (inMath === null && braceDepth === 0 && stepEnd <= budget) {
      if (ch !== "_" && ch !== "^" && !isTrailingUnsafeStart(stepEnd)) {
        lastSafePos = stepEnd;
        if (isPunctBreak(ch) && stepEnd >= Math.floor(budget * 0.45)) {
          lastPreferredBreakPos = stepEnd;
        }
      }
    }
  }

  const cutPos = lastPreferredBreakPos > 0 ? lastPreferredBreakPos : lastSafePos;
  if (cutPos > 0) {
    const base = trimmed.slice(0, cutPos).replace(/[，,、；;：:\s]+$/u, "");
    if (base.length > 0) {
      return `${base}${ellipsis}`;
    }
  }

  // If the string starts immediately with a single indivisible `$...$` or `{...}` block longer than `budget`,
  // keep the first complete balanced span intact rather than slicing inside math.
  if (firstCompleteSpanEnd > 0 && firstCompleteSpanEnd < trimmed.length) {
    return `${trimmed.slice(0, firstCompleteSpanEnd)}${ellipsis}`;
  }
  return trimmed;
}
