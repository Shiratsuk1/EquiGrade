import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { resolveGradingArtifactPath } from "./gradingArtifactStore.js";
import { combineFinalAnswerExpression } from "../shared/finalAnswer.js";
import { applyModelRouteSystemPrompt } from "../shared/modelRouting.js";
import { getBuiltInSystemPrompt } from "../shared/modelPrompts.js";
import { isRecordPendingHumanReview } from "../shared/gradingPlatform.js";
import {
  hasConfirmedManualScoreOverride,
  resolveEffectiveTotalScore,
  selectEffectiveRecords as selectVersionChainEffectiveRecords
} from "../shared/recordVersionChain.js";
import {
  PHYSICS_COMPETENCY_KEYS,
  PHYSICS_COMPETENCY_LABELS,
  WRONG_ANSWER_CATEGORIES,
  WRONG_ANSWER_CATEGORY_LABELS,
  type AnalyticsEvidenceSample,
  type ClusterStepEvidenceItem,
  type ClusterStudentProcessTrace,
  type CohortAnalyticsL1Report,
  type CohortAnalyticsL2Briefing,
  type CohortAnalyticsOverviewItem,
  type CohortAnalyticsOverviewResponse,
  type CohortAnalyticsPayload,
  type CohortBatchSliceContext,
  type CohortBatchSliceSummary,
  type CohortEvidenceEdition,
  type CohortEvidenceExample,
  type CohortEvidenceFinding,
  type CohortEvidenceMainlineCard,
  type CohortEvidencePacingStep,
  type CrossCohortWeaknessSummaryItem,
  type DeepCohortDiagnosisV3,
  type DiscriminationTier,
  type PhysicsCompetencyKey,
  type ScorePointDiagnostic,
  type SolutionApproachCluster,
  type SubquestionDiagnostic,
  type WrongAnswerCategory,
  type WrongAnswerCluster,
  type WrongProcessQuoteCluster
} from "../shared/types.js";
import type {
  FinalAnswerRule,
  ModelConfigInput,
  QuestionType,
  SavedAsset,
  SubquestionResult,
  SubquestionRubric,
  TeacherReasoningEffort
} from "../shared/types.js";
import {
  getTemplateForAnalytics,
  listTemplatesForAnalytics,
  resolveAssetPath,
  resolveTemplateGradingText,
  type AnalyticsTemplateRecordSnapshot,
  type AnalyticsTemplateSnapshot
} from "./historyStore.js";
import { callStructured } from "./modelClient.js";
import { generateHistorySynthesis, historyAnnotationDigest, resolvePostGradingRoute } from "./historyAnnotations.js";
import { resolveModelRoute } from "./modelRouting.js";
import { resolveRubricProfile } from "../shared/subjectPacks.js";
import {
  computeCrossSubquestionDependencies,
  computeSameScoreDivergentClusters,
  computeSampleQualitySignals,
  extractRichRecordProfiles
} from "./learningAnalytics/deterministicProber.js";
import {
  calibratePhysicsCompetencyKey,
  projectDeepDiagnosisToSlice,
  sanitizeDeepDiagnosisObject
} from "./learningAnalytics/evidenceGate.js";
import { runDeepDiagnosisV3Engine } from "./learningAnalytics/deepDiagnosisEngine.js";
import {
  extractSafeLatexProcessQuote,
  normalizeBoardContrastLatex,
  normalizeStepTitleDisplay,
  sanitizeAnalyticsProse,
  sanitizeShortTagDisplay,
  translateLeakedAnalyticsKeysAndEnums,
  truncateMathSafeProse,
  wrapUndelimitedLatexInProse
} from "./learningAnalyticsProse.js";
import { parseExactRadicalValue, runSymbolicPrecheckForSubquestion } from "./nextgenGrading/symbolicPrecheck.js";
import { getOperationModelCalls, logProgress, throwIfOperationCancelled } from "./systemLog.js";

function analyticsCacheDir(): string {
  const base = process.env.APP_DATA_DIR
    ? path.resolve(process.env.APP_DATA_DIR)
    : path.resolve(".data");
  return path.join(base, "learning-analytics");
}

function resolveAnalyticsCacheFile(templateId: string): string | null {
  if (!/^[a-f0-9-]+$/i.test(templateId)) return null;
  const dir = analyticsCacheDir();
  const resolved = path.resolve(dir, `${templateId}.json`);
  const expectedPrefix = `${dir}${path.sep}`;
  return resolved.startsWith(expectedPrefix) ? resolved : null;
}

const l1MemoCache = new Map<string, { revision: string; report: CohortAnalyticsL1Report }>();

function roundTo(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clampNormalizedBox(box: [number, number, number, number]): [number, number, number, number] | undefined {
  const [x1, y1, x2, y2] = box.map((v) => Math.max(0, Math.min(1000, Math.round(v)))) as [number, number, number, number];
  if (x2 <= x1 || y2 <= y1) return undefined;
  return [x1, y1, x2, y2];
}

function classifyDiscriminationTier(d: number | null): DiscriminationTier {
  if (d === null) return "insufficient_sample";
  if (d >= 0.4) return "excellent";
  if (d >= 0.3) return "good";
  if (d >= 0.2) return "acceptable";
  return "low";
}

function isChoiceRubric(finalAnswers: readonly FinalAnswerRule[]): string | null {
  if (!finalAnswers.length) return null;
  const cleaned = finalAnswers[0]!.expression
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .toUpperCase();
  if (!cleaned || !/^[A-F]{1,6}$/.test(cleaned)) return null;
  return [...new Set(cleaned.split(""))].sort().join("");
}

function extractChoiceLetters(raw: string): string | null {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .toUpperCase();
  if (!cleaned || !/^[A-F]{1,6}$/.test(cleaned)) return null;
  return [...new Set(cleaned.split(""))].sort().join("");
}

const POLARITY_OPPOSITE_PAIRS: ReadonlyArray<[RegExp, RegExp]> = [
  [/^阳极?$/, /^阴[极级]?$/],
  [/^左负右正$/, /^左正右负$/],
  [/^上正下负$/, /^上负下正$/],
  [/^大$/, /^小$/],
  [/^大于$/, /^小于$/],
  [/^高$/, /^低$/],
  [/^高于$/, /^低于$/],
  [/^吸收?$/, /^放[出热]?$/],
  [/^吸热$/, /^放热$/],
  [/^(?:增大|变大|增加|升高)$/, /^(?:减小|变小|减少|降低)$/],
  [/^顺时针$/, /^逆时针$/],
  [/^(?:向左|左)$/, /^(?:向右|右)$/],
  [/^(?:向上|上)$/, /^(?:向下|下)$/],
  [/^(?:正|正电|正电荷)$/, /^(?:负|负电|负电荷)$/],
  [/^(?:吸引|引力)$/, /^(?:排斥|斥力)$/]
];

function isOppositePolarityTerm(studentRaw: string, refRaw: string): boolean {
  const clean = (s: string) => s
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\s+/g, "")
    .trim();
  const st = clean(studentRaw);
  const rf = clean(refRaw);
  if (!st || !rf || st === rf) return false;
  for (const [patA, patB] of POLARITY_OPPOSITE_PAIRS) {
    if ((patA.test(st) && patB.test(rf)) || (patB.test(st) && patA.test(rf))) {
      return true;
    }
  }
  return false;
}

function parsePlainOrScientificNumber(raw: string): number | null {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/\$/g, "")
    .replace(/\\(?:mathrm|text|textrm)\s*\{[^{}]*\}/g, "")
    .replace(/^[A-Za-z_0-9]+\s*=\s*/, "")
    .replace(/[−–—﹣]/g, "-")
    .replace(/\\times|\\cdot|[×·]/g, "*10^")
    .replace(/\*10\^\s*10\^/g, "*10^")
    .replace(/(?:cm|mm|kg|m\/s\^2|m\/s|N\/m|Hz|eV|[NJWAVCTms])\s*$/i, "")
    .replace(/\s+/g, "")
    .trim();
  const sciMatch = /^([+-]?\d+(?:\.\d+)?)\*10\^\{?([+-]?\d+)\}?$/.exec(cleaned);
  if (sciMatch) {
    const mantissa = Number(sciMatch[1]);
    const exp = Number(sciMatch[2]);
    const val = mantissa * (10 ** exp);
    return Number.isFinite(val) ? val : null;
  }
  const plainMatch = /^([+-]?\d+(?:\.\d+)?)\.?$/.exec(cleaned);
  if (plainMatch) {
    const val = Number(plainMatch[1]);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

function isInvertedRatio(studentRaw: string, refRaw: string): boolean {
  const parseRatio = (s: string): [string, string] | null => {
    const cleaned = s.normalize("NFKC").replace(/[\s$]/g, "").replace(/：/g, ":");
    const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(cleaned);
    if (m && m[1] !== m[2]) return [m[1]!, m[2]!];
    return null;
  };
  const sr = parseRatio(studentRaw);
  const rr = parseRatio(refRaw);
  return Boolean(sr && rr && sr[0] === rr[1] && sr[1] === rr[0]);
}

export function isOrderOfMagnitudeOrUnitScaleMismatch(studentRaw: string, refRaw: string): boolean {
  if (isInvertedRatio(studentRaw, refRaw)) return true;
  const stuNum = parsePlainOrScientificNumber(studentRaw);
  const refNum = parsePlainOrScientificNumber(refRaw);
  if (stuNum === null || refNum === null || stuNum === 0 || refNum === 0) return false;

  const absRatio = Math.abs(stuNum / refNum);
  const log10 = Math.log10(absRatio);
  if (Math.abs(log10) >= 0.98 && Math.abs(log10 - Math.round(log10)) < 1.5e-2) {
    return true;
  }
  // Elementary charge eV <-> J omission (e.g. wrote "2.0" eV when 3.2e-19 / 3.3e-19 J expected)
  const evInJoules = Math.abs(stuNum) * 1.602e-19;
  if (Math.abs(refNum) < 1e-15 && Math.abs(evInJoules - Math.abs(refNum)) <= Math.abs(refNum) * 0.06) {
    return true;
  }
  return false;
}

function isGraphDrawingRubric(sqRubric: SubquestionRubric): boolean {
  if (/作.*图|F-l图|图像/.test(sqRubric.title) && sqRubric.finalAnswers.some((r) => /见图|图像|直线|曲线/.test(r.expression))) {
    return true;
  }
  return sqRubric.finalAnswers.length > 0 && sqRubric.finalAnswers.every((r) => /^见图/.test(r.expression.trim()));
}

function isPureBlankSubquestion(sq: SubquestionResult): boolean {
  if (sq.finalAnswerStatus !== "missing") return false;
  if (sq.answerPresence === "no_effective_answer") return true;
  if (sq.answerPresence === "confirmed_answer" || sq.answerPresence === "probable_answer") {
    const allBlankReason = Boolean(sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason));
    const anyProcessAwarded = (sq.decisions || []).some((d) => d.awardedScore > 0 || d.status === "satisfied");
    if (allBlankReason && !anyProcessAwarded) return true;
    return false;
  }
  const decisions = sq.decisions || [];
  if (decisions.length > 0 && decisions.every((d) => d.decisionSource === "synthetic_missing")) {
    return true;
  }
  if (sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason)) {
    return true;
  }
  return false;
}

export function classifySubquestionLossCategory(params: {
  sqResult: SubquestionResult;
  sqRubric: SubquestionRubric;
  record: AnalyticsTemplateRecordSnapshot;
  questionType?: QuestionType;
}): WrongAnswerCategory {
  const { sqResult, sqRubric, record, questionType } = params;
  const status = sqResult.finalAnswerStatus;

  const studentAns = (sqResult.studentFinalAnswer ?? "").trim();

  if (status === "uncertain") {
    return "unreadable_or_uncertain";
  }
  // 仅当最终答案本身无法提取/非明确错答，且存在字迹涂抹无法辨认的步骤时才归入「涂抹叠写难辨」；
  // 若已清晰提取出明确错误表达式（status === "incorrect" && studentAns 非空），严禁因次要步骤 insufficient_evidence 误贴「涂抹难辨」标签
  if (
    !studentAns
    && (sqResult.decisions || []).some((d) => d.status === "unreadable" && d.awardedScore < d.maxScore)
  ) {
    return "unreadable_or_uncertain";
  }
  if (isPureBlankSubquestion(sqResult)) {
    return "blank_abandoned";
  }

  const modelingPoints = (sqRubric.scorePoints || []).filter((p) => p.type !== "result");
  const isLargeWithSteps = (questionType === "large" || modelingPoints.length > 0) && modelingPoints.length > 0;

  if (status === "missing" || !studentAns) {
    return isLargeWithSteps ? "mid_derivation_breakdown" : "blank_abandoned";
  }

  // 1. Multiple-choice omission vs commission
  const refChoices = isChoiceRubric(sqRubric.finalAnswers);
  if (refChoices) {
    const stuChoices = extractChoiceLetters(studentAns);
    if (stuChoices) {
      const refSet = new Set(refChoices.split(""));
      const stuArr = stuChoices.split("");
      const allInRef = stuArr.every((ch) => refSet.has(ch));
      if (allInRef && stuArr.length < refSet.size) {
        return "choice_omission";
      }
      return "choice_commission";
    }
  }

  // 2. Graph drawing subquestion
  if (isGraphDrawingRubric(sqRubric)) {
    return "graph_drawing_defect";
  }

  let hasNumericComparison = false;
  let minRelativeNumericDiff = Infinity;

  // 3. Deterministic symbolic, precision, sign, and order-of-magnitude checks
  if (sqRubric.finalAnswers.length > 0) {
    const precheck = runSymbolicPrecheckForSubquestion({
      subquestion: sqRubric,
      effectiveExpression: studentAns,
      ambiguousCandidates: []
    });
    if (
      precheck.precisionRelation === "trailing_zero_or_sigfig_mismatch"
      || (precheck.valueRelation === "exact_equal" && precheck.significantFiguresSatisfied === false)
    ) {
      return "precision_or_sigfigs";
    }
    if (precheck.valueRelation === "sign_inverted") {
      return "sign_unit_or_direction";
    }

    const stuNum = parsePlainOrScientificNumber(studentAns);
    for (const rule of sqRubric.finalAnswers) {
      if (isOppositePolarityTerm(studentAns, rule.expression)) {
        return "sign_unit_or_direction";
      }
      const refNum = parsePlainOrScientificNumber(rule.expression);
      if (stuNum !== null && refNum !== null) {
        hasNumericComparison = true;
        const denomScale = Math.max(1e-9, Math.abs(refNum));
        minRelativeNumericDiff = Math.min(minRelativeNumericDiff, Math.abs(stuNum - refNum) / denomScale);
        const tol = Math.max(1e-9, Math.abs(refNum) * 1e-6);
        if (Math.abs(stuNum - refNum) <= tol) {
          return "precision_or_sigfigs";
        }
        if (refNum !== 0 && Math.abs(Math.abs(stuNum) - Math.abs(refNum)) <= tol && Math.sign(stuNum) !== Math.sign(refNum)) {
          return "sign_unit_or_direction";
        }
      }
      if (isOrderOfMagnitudeOrUnitScaleMismatch(studentAns, rule.expression)) {
        return "unit_scale_or_order_of_magnitude";
      }
    }
  }

  const ngSub = record.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sqRubric.id);
  if (ngSub?.symbolicPrecheck?.effectiveMatchStatus === "convention_unclear") {
    return "sign_unit_or_direction";
  }

  const reasonText = [
    sqResult.finalAnswerReason ?? "",
    ...(sqResult.decisions || []).filter((d) => d.awardedScore < d.maxScore).map((d) => d.reason)
  ].join(" ");
  // 若已确知考生数值与标答数值相差甚远（如标答 3.00 而考生写 32，相对误差 > 8%），绝不可因评分理由引用“保留两位小数”误归为估读尾零违规
  if (
    (!hasNumericComparison || minRelativeNumericDiff <= 0.08)
    && /(?:有效数字|小数位|估读|末尾.*0|尾零)/.test(reasonText)
    && !/(?:数量级|实质性数值差异|完全错误)/.test(reasonText)
  ) {
    return "precision_or_sigfigs";
  }
  if (/(?:正负号错误|符号相反|极性.*相反|方向相反)/.test(reasonText)) {
    return "sign_unit_or_direction";
  }
  if (/(?:单位换算|数量级错误|未换算)/.test(reasonText)) {
    return "unit_scale_or_order_of_magnitude";
  }

  // 4. Large-question fine-grained process split (studentAns is non-empty here):
  //    Separate (a) all modeling formulas right -> pure algebra slip,
  //             (b) one or more modeling/constraint formulas wrong -> core physical law or geometric constraint misapplied
  //    Note: `mid_derivation_breakdown` ("未结题") is strictly reserved above for students who stalled without a final answer!
  if (isLargeWithSteps) {
    let satisfiedModelingCount = 0;
    for (const mp of modelingPoints) {
      const dec = (sqResult.decisions || []).find((d) => d.pointId === mp.id);
      if (dec?.status === "satisfied" || (dec && mp.score > 0 && dec.awardedScore >= mp.score - 1e-6)) {
        satisfiedModelingCount += 1;
      }
    }
    if (satisfiedModelingCount === modelingPoints.length) {
      return "algebraic_slip_after_modeling";
    }
    return "core_law_misapplied";
  }

  return "specific_relation_error";
}

function mapCategoryToCompetency(
  category: WrongAnswerCategory,
  questionContextText: string
): PhysicsCompetencyKey {
  switch (category) {
    case "precision_or_sigfigs":
      return "instrument_sigfigs_and_reading";
    case "unit_scale_or_order_of_magnitude":
      return "unit_scale_and_dimension";
    case "sign_unit_or_direction":
      return "sign_direction_and_polarity";
    case "choice_omission":
    case "choice_commission":
      return /实验|刻度尺|斜槽|钩码|光电/.test(questionContextText)
        ? "experiment_condition_judgment"
        : "graph_physics_translation";
    case "graph_drawing_defect":
      return "graph_physics_translation";
    case "algebraic_slip_after_modeling":
      return "symbolic_algebra_and_extrema";
    case "mid_derivation_breakdown":
      return "geometry_and_coupling";
    case "core_law_misapplied":
      return /图|斜率|截距|面积/.test(questionContextText)
        ? "graph_physics_translation"
        : "geometry_and_coupling";
    case "specific_relation_error":
      if (/图|斜率|截距/.test(questionContextText)) return "graph_physics_translation";
      if (/平抛|频闪|纸带/.test(questionContextText)) return "non_origin_kinematics";
      return "geometry_and_coupling";
    case "blank_abandoned":
    case "unreadable_or_uncertain":
      return "exam_pacing_and_blank";
  }
}

function sortSymbolicFactors(inner: string): string {
  if (/[+\-=/(),]/.test(inner)) return inner;
  const tokenRegex = /\\[A-Za-z]+(?:_\{[^{}]+\}|_[A-Za-z0-9])?(?:\^\{[^{}]+\}|\^[A-Za-z0-9])?|\d+(?:\.\d+)?|[A-Za-z](?:_\{[^{}]+\}|_[A-Za-z0-9])?(?:\^\{[^{}]+\}|\^[A-Za-z0-9])?/g;
  const tokens = inner.match(tokenRegex);
  if (!tokens || tokens.join("") !== inner) return inner;
  return [...tokens].sort().join("*");
}

const GRAPH_DRAWING_CLUSTER_LABELS: Record<string, string> = {
  "graph:origin_or_intercept": "图线误过原点（错把总长当伸长量）",
  "graph:bent_or_polyline": "徒手弯曲或折线连接未用直尺拟合",
  "graph:incomplete_points_or_line": "漏描关键点或未连成完整图线",
  "graph:slope_or_scale_deviation": "斜率或坐标标度偏离"
};

function classifyGraphDrawingClusterKey(rawExpression: string, reasonHint = ""): string {
  const combined = `${rawExpression} ${reasonHint}`.normalize("NFKC");
  if (/原点|\(\s*0\s*[,，]\s*0\s*\)|横截距.*(?:错|偏|0|零)|总长.*伸长量|伸长量.*总长/.test(combined)) {
    return "graph:origin_or_intercept";
  }
  if (/仅.*描|只描|漏描|未描出|未连线|未连接至|仅连接|未画完|缺少.*点|未连成/.test(combined)) {
    return "graph:incomplete_points_or_line";
  }
  if (/弯曲|弯折|折线|徒手|非直线|断开|错位|不直|未.*直尺|未拟合/.test(combined)) {
    return "graph:bent_or_polyline";
  }
  return "graph:slope_or_scale_deviation";
}

function splitTopLevelEquationClauses(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let parenDepth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === "\\" && i + 1 < input.length) {
      i += 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}" && depth > 0) depth -= 1;
    else if (ch === "(" || ch === "（") parenDepth += 1;
    else if ((ch === ")" || ch === "）") && parenDepth > 0) parenDepth -= 1;
    else if (depth === 0 && parenDepth === 0 && (ch === "," || ch === "，" || ch === ";" || ch === "；")) {
      const seg = input.slice(start, i).trim();
      if (seg) parts.push(seg);
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function normalizeSingleWrongExpressionCore(rawRhs: string, sqRubric: SubquestionRubric): string {
  const radical = parseExactRadicalValue(rawRhs);
  if (radical) {
    return `radical:${radical.sign}:${radical.squaredNumerator.toString()}/${radical.squaredDenominator.toString()}`;
  }

  let cleaned = rawRhs
    .replace(/\\left|\\right|\\displaystyle/g, "")
    .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
    .replace(/[−–—﹣]/g, "-")
    .replace(/\\cdot/g, "")
    .replace(/\s+/g, "");

  const knownUnits = new Set<string>(["N", "J", "W", "V", "A", "C", "T", "Wb", "Hz", "m", "cm", "mm", "s", "kg", "g", "m/s", "m/s^2", "N/m", "eV"]);
  for (const rule of sqRubric.finalAnswers) {
    if (rule.unit?.trim()) {
      knownUnits.add(rule.unit.replace(/\\(?:mathrm|text)\s*\{([^{}]*)\}/g, "$1").replace(/\s+/g, ""));
    }
  }
  for (const unit of [...knownUnits].sort((a, b) => b.length - a.length)) {
    if (cleaned.length > unit.length && cleaned.endsWith(unit)) {
      const prefix = cleaned.slice(0, cleaned.length - unit.length);
      if (/[\d.)}\]]$/.test(prefix)) {
        cleaned = prefix;
        break;
      }
    }
  }

  cleaned = cleaned
    .replace(/_\{([A-Za-z0-9])\}/g, "_$1")
    .replace(/\^\{([A-Za-z0-9])\}/g, "^$1")
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, (_m, inner: string) => `sqrt(${sortSymbolicFactors(inner)})`)
    .replace(/√\s*\{([^{}]+)\}/g, (_m, inner: string) => `sqrt(${sortSymbolicFactors(inner)})`)
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_m, num: string, den: string) => `frac(${sortSymbolicFactors(num)},${sortSymbolicFactors(den)})`);

  return `expr:${cleaned}`;
}

export function buildWrongAnswerClusterKey(
  rawExpression: string,
  sqRubric: SubquestionRubric,
  reasonHint?: string
): string {
  const trimmed = rawExpression.trim();
  if (!trimmed) return "";

  if (isGraphDrawingRubric(sqRubric)) {
    return classifyGraphDrawingClusterKey(trimmed, reasonHint);
  }

  const choiceKey = isChoiceRubric(sqRubric.finalAnswers) ? extractChoiceLetters(trimmed) : null;
  if (choiceKey) return `choice:${choiceKey}`;

  const normalizedAll = trimmed.normalize("NFKC").replace(/\$/g, "").trim();

  // Fix multi-variable equation collision bug (e.g. `t=..., d=...` or `v_{B1}=..., v_{C1}=...`):
  // normalize each variable clause independently and join with `|` instead of truncating via `lastIndexOf("=")`.
  const clauses = splitTopLevelEquationClauses(normalizedAll);
  const eqClauses = clauses.filter((c) => c.includes("="));
  if (clauses.length >= 2 && eqClauses.length >= 2) {
    const normalizedClauses = clauses
      .map((clause) => {
        const eqIdx = clause.indexOf("=");
        if (eqIdx > 0) {
          const lhs = clause
            .slice(0, eqIdx)
            .replace(/\\left|\\right|\\displaystyle/g, "")
            .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, "$1")
            .replace(/_\{([A-Za-z0-9])\}/g, "_$1")
            .replace(/\s+/g, "");
          const rhsPart = clause.slice(clause.lastIndexOf("=") + 1).trim();
          const normRhs = rhsPart ? normalizeSingleWrongExpressionCore(rhsPart, sqRubric) : "expr:";
          return lhs ? `${lhs}=${normRhs}` : normRhs;
        }
        return normalizeSingleWrongExpressionCore(clause, sqRubric);
      })
      .filter(Boolean);
    if (normalizedClauses.length >= 2) {
      return `multi:${normalizedClauses.join("|")}`;
    }
  }

  // Preserve exact single-variable equation behavior (e.g. `v_B = \sqrt{3\mu_0 g x_0}` -> RHS cluster key)
  let rhs = normalizedAll;
  if (rhs.includes("=")) {
    const afterEq = rhs.slice(rhs.lastIndexOf("=") + 1).trim();
    if (afterEq) rhs = afterEq;
  }

  return normalizeSingleWrongExpressionCore(rhs, sqRubric);
}

function detectAlteredToWrong(
  sqResult: SubquestionResult,
  sqRubricId: string,
  record: AnalyticsTemplateRecordSnapshot
): boolean {
  if (sqResult.finalAnswerStatus !== "incorrect") return false;
  const ngSub = record.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sqRubricId);
  if (ngSub?.stage1Blind.inkSegments.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")) {
    return true;
  }
  const sqAudit = record.result.smallQuestionAudit?.recognitions.find((r) => r.subquestionId === sqRubricId);
  if (sqAudit?.skepticAssessor.issues.some((iss) => /划掉|划去|涂改|涂黑|废弃|改写/.test(iss))) {
    return true;
  }
  if (sqResult.finalAnswerReason && /划掉|划去|涂改|涂黑|废弃|改写/.test(sqResult.finalAnswerReason)) {
    return true;
  }
  return false;
}

function resolveSampleCropAndBox(
  record: AnalyticsTemplateRecordSnapshot,
  subquestionId: string,
  evidenceLineIds?: readonly string[]
): { cropImageUrl?: string; focusBoxNormalized?: [number, number, number, number] } {
  const artifacts = record.artifacts ?? [];
  const findArtifactUrl = (fileName: string | undefined): string | undefined => {
    if (!fileName) return undefined;
    const hit = artifacts.find((a) => a.fileName === fileName || a.id === fileName || a.url.endsWith(`/${fileName}`));
    if (!hit) return undefined;
    if (hit.url.startsWith("/api/grading-artifacts/")) {
      const segments = hit.url.slice("/api/grading-artifacts/".length).split("/");
      const urlResultId = segments[0] ? decodeURIComponent(segments[0]) : record.result.id;
      const diskName = segments[1] ? decodeURIComponent(segments[1]) : hit.id;
      const diskPath = diskName ? resolveGradingArtifactPath(urlResultId, diskName) : null;
      if (!diskPath || !existsSync(diskPath)) {
        return undefined;
      }
    }
    return hit.url;
  };

  const ngCrop = record.result.nextgenAudit?.crops.find((c) => c.subquestionId === subquestionId);
  if (ngCrop) {
    const cropImageUrl = findArtifactUrl(ngCrop.expandedArtifactFileName) ?? findArtifactUrl(ngCrop.artifactFileName);
    const focusBoxNormalized = clampNormalizedBox(ngCrop.sourceBox);
    if (cropImageUrl || focusBoxNormalized) {
      return { cropImageUrl, focusBoxNormalized };
    }
  }

  const smCrop = record.result.smallQuestionAudit?.crops.find((c) => c.subquestionId === subquestionId);
  if (smCrop) {
    const cropImageUrl = findArtifactUrl(smCrop.artifactFileName);
    const focusBoxNormalized = smCrop.coordinate ? clampNormalizedBox(smCrop.coordinate) : undefined;
    if (cropImageUrl || focusBoxNormalized) {
      return { cropImageUrl, focusBoxNormalized };
    }
  }

  const imgW = record.result.imagePreprocessAudit?.width ?? record.result.ocrAudit?.imageWidth ?? 0;
  const imgH = record.result.imagePreprocessAudit?.height ?? record.result.ocrAudit?.imageHeight ?? 0;
  const allLines = record.result.evidence?.lines ?? [];
  const targetIds = new Set(evidenceLineIds ?? []);
  let matchedLines = targetIds.size > 0
    ? allLines.filter((l) => targetIds.has(l.id) && l.region)
    : [];
  if (matchedLines.length === 0) {
    matchedLines = allLines.filter((l) => l.region && (l.id.includes(`-${subquestionId}-`) || l.id.startsWith(`${subquestionId}-`)));
  }
  if (matchedLines.length > 0 && imgW > 0 && imgH > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const line of matchedLines) {
      if (!line.region) continue;
      const [rx, ry, rw, rh] = line.region;
      minX = Math.min(minX, rx);
      minY = Math.min(minY, ry);
      maxX = Math.max(maxX, rx + rw);
      maxY = Math.max(maxY, ry + rh);
    }
    if (minX < maxX && minY < maxY) {
      const box = clampNormalizedBox([
        (minX / imgW) * 1000,
        (minY / imgH) * 1000,
        (maxX / imgW) * 1000,
        (maxY / imgH) * 1000
      ]);
      return { focusBoxNormalized: box };
    }
  }

  return {};
}

function buildScoreHistogram(scores: readonly number[], totalScore: number): CohortAnalyticsL1Report["scoreHistogram"] {
  const n = scores.length;
  if (totalScore <= 0) return [];

  const clampedScores = scores.map((raw) => {
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(totalScore, raw));
  });

  if (totalScore <= 12 && Number.isInteger(totalScore)) {
    const counts = new Array<number>(totalScore + 1).fill(0);
    for (const val of clampedScores) {
      const idx = Math.max(0, Math.min(totalScore, Math.round(val)));
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    return counts.map((count, s) => ({
      bucketLabel: `${s}分`,
      minScore: s,
      maxScore: s,
      count,
      rate: n > 0 ? roundTo(count / n) : 0
    }));
  }

  const binCount = 6;
  const step = totalScore / binCount;
  const bounds = Array.from({ length: binCount }, (_, i) => ({
    lo: roundTo(i * step, 1),
    hi: i === binCount - 1 ? totalScore : roundTo((i + 1) * step, 1)
  }));
  const counts = new Array<number>(binCount).fill(0);

  for (const val of clampedScores) {
    let assigned = binCount - 1;
    for (let i = 0; i < binCount - 1; i += 1) {
      if (val < bounds[i]!.hi - 1e-9) {
        assigned = i;
        break;
      }
    }
    counts[assigned] = (counts[assigned] ?? 0) + 1;
  }

  return bounds.map(({ lo, hi }, i) => {
    const count = counts[i] ?? 0;
    return {
      bucketLabel: `${lo}–${hi}`,
      minScore: lo,
      maxScore: hi,
      count,
      rate: n > 0 ? roundTo(count / n) : 0
    };
  });
}

function cleanGradingDiagnosticText(raw: string): string {
  const cleaned = raw
    .replace(/首轮识别为[“"][\s\S]*?[”"]；\s*局部视觉复核确认最终答案为[“"][\s\S]*?[”"][。.]?\s*/g, "")
    .replace(/^首轮识别为[“"][\s\S]*?[”"][。.]?\s*$/g, "")
    .replace(/终审裁决\s*[（(]\s*/g, "")
    .replace(/(?:故|因此)?终审裁决(?:判定|裁定)?(?:为)?(?:错误|不正确|正确|缺失|待核)?(?:[（(]\s*(?:incorrect|correct|missing|uncertain)\s*[)）])?[。.]?\s*[)）]?\s*/gi, "")
    .replace(/终审裁定[^。；\n]*[。；]?\s*/g, "")
    .replace(/(?:故|因此)?(?:判定|裁定)为\s*(?:incorrect|correct|missing|uncertain)\s*[。.）)]?\s*/gi, "")
    .replace(/[（(]\s*(?:incorrect|correct|missing|uncertain)\s*[)）]/gi, "")
    .replace(/\bincorrect\b/gi, "错误")
    .replace(/本空参考答案及评分标准明确要求为[^，。；\n]*[，。；]\s*/g, "")
    .replace(/^缺失审验锚点[：:]\s*/g, "")
    .replace(/\)\s*$/g, (m, _off, str: string) => (str.includes("(") ? m : ""))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return wrapUndelimitedLatexInProse(cleaned);
}

function isTautologicalFinalResultReason(text: string): boolean {
  const normalized = text.replace(/[\s。.,，！!]/g, "");
  return /^(计算|最终)?(结果|答案)(错误|不正确|与(参考|标准)?答案不符)$/.test(normalized)
    || /^(未得出|未能得出)(正确)?(最终)?(结果|答案).*$/.test(normalized);
}

function extractRawSubquestionTranscript(
  rec: AnalyticsTemplateRecordSnapshot,
  sqRubric: SubquestionRubric,
  sqRes: SubquestionResult
): string | undefined {
  const finalNorm = (sqRes.studentFinalAnswer ?? "").replace(/[\s\\mathrm{}]/g, "");
  const isUsefulSnippet = (text: string): boolean => {
    const trimmed = text.replace(/\s+/g, " ").trim();
    if (!trimmed) return false;
    if (/^缺失审验锚点|^\[?题目示意图\]?$|^涂黑笔迹$|^未作答$/.test(trimmed)) return false;
    const norm = trimmed.replace(/[\s\\mathrm{}]/g, "");
    if (!norm || norm === finalNorm) return false;
    return norm.length > Math.max(4, finalNorm.length + 1);
  };

  const ocrLines = rec.result.ocrTranscription?.lines ?? [];
  let candidate = "";

  // 1. Follow finalAnswer lineId -> blockId link in ocrTranscription
  const faEntry = (rec.result.evidence?.finalAnswers ?? []).find((fa) => fa.subquestionId === sqRubric.id);
  const blockMatch = faEntry?.lineId?.match(/(block-\d+)/i);
  if (blockMatch && ocrLines.length > 0) {
    const matched = ocrLines.find((l) => l.blockId === blockMatch[1] || l.id === blockMatch[1]);
    const text = matched?.text?.trim() || matched?.latex?.trim() || "";
    if (isUsefulSnippet(text)) {
      candidate = text;
    }
  }

  // 2. Fallback: look for OCR line explicitly prefixed by (subquestionId)
  if (!candidate && ocrLines.length > 0) {
    const escapedId = sqRubric.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefixRe = new RegExp(`(?:^|\\s)(?:\\d+\\s*[.、)]\\s*)?(?:\\(|（)\\s*${escapedId}\\s*(?:\\)|）)`);
    const found = ocrLines.find((l) => prefixRe.test(l.text || "") || prefixRe.test(l.latex || ""));
    const text = found?.text?.trim() || found?.latex?.trim() || "";
    if (isUsefulSnippet(text)) {
      candidate = text;
    }
  }

  // 3. Fallback: non-boilerplate evidence.lines belonging to this subquestion
  if (!candidate) {
    const segPrefix = `${sqRubric.id}::model-segment`;
    const triagePrefix = `triage-${sqRubric.id}-`;
    const evTexts = (rec.result.evidence?.lines ?? [])
      .filter(
        (l) =>
          (l.id.startsWith(segPrefix) || l.id.startsWith(triagePrefix))
          && !/缺失审验锚点|涂黑笔迹|题目示意图/.test(l.text || "")
      )
      .map((l) => l.text.trim())
      .filter(isUsefulSnippet);
    if (evTexts.length > 0) {
      candidate = evTexts.join("；");
    }
  }

  if (!candidate) return undefined;
  const compact = candidate.replace(/\s+/g, " ").trim();
  const clipped = truncateMathSafeProse(compact, 220);
  return wrapUndelimitedLatexInProse(clipped);
}

function extractClusterStudentTrace(
  rec: AnalyticsTemplateRecordSnapshot,
  sqRubric: SubquestionRubric,
  sqRes: SubquestionResult,
  anonymousCode: string
): ClusterStudentProcessTrace {
  const ptMap = new Map(sqRubric.scorePoints.map((pt) => [pt.id, pt]));
  const matchedSteps: string[] = [];
  const omittedSteps: string[] = [];
  const nonResultFailed: ClusterStepEvidenceItem[] = [];
  const resultFailed: ClusterStepEvidenceItem[] = [];

  for (const dec of sqRes.decisions || []) {
    const pt = ptMap.get(dec.pointId);
    const ptTitle = pt ? normalizeStepTitleDisplay(pt.title) : dec.pointId;
    if (dec.status === "satisfied" || (dec.maxScore > 0 && dec.awardedScore >= dec.maxScore - 1e-6)) {
      if (!matchedSteps.includes(ptTitle)) matchedSteps.push(ptTitle);
    } else if (dec.status === "not_satisfied") {
      const studentEquation = dec.evidenceQuote?.trim()
        ? extractSafeLatexProcessQuote(dec.evidenceQuote, 140) || undefined
        : undefined;
      const diagnosis = cleanGradingDiagnosticText(dec.reason || "");
      const item: ClusterStepEvidenceItem = {
        pointId: dec.pointId,
        pointTitle: ptTitle,
        ...(studentEquation ? { studentEquation } : {}),
        diagnosis: diagnosis || `${ptTitle}列式或计算有误`
      };
      if (pt?.type === "result") {
        resultFailed.push(item);
      } else {
        nonResultFailed.push(item);
      }
    } else if (dec.status === "not_present" || dec.status === "insufficient_evidence") {
      if (!omittedSteps.includes(ptTitle)) omittedSteps.push(ptTitle);
    }
  }

  const substantiveResultFailed = resultFailed.filter(
    (item) => nonResultFailed.length === 0 || !isTautologicalFinalResultReason(item.diagnosis)
  );
  const failedSteps = [...nonResultFailed, ...substantiveResultFailed];

  const rawTranscriptSnippet = extractRawSubquestionTranscript(rec, sqRubric, sqRes);
  const cleanedFinalReason = cleanGradingDiagnosticText(sqRes.finalAnswerReason || "");
  const hasUniqueFinalNote = Boolean(
    cleanedFinalReason
    && !isTautologicalFinalResultReason(cleanedFinalReason)
    && !failedSteps.some((f) => f.diagnosis === cleanedFinalReason)
  );

  return {
    recordId: rec.id,
    anonymousCode,
    subquestionScore: sqRes.score,
    subquestionMaxScore: sqRubric.maxScore,
    matchedSteps,
    failedSteps,
    omittedSteps,
    ...(rawTranscriptSnippet && (failedSteps.length === 0 || nonResultFailed.length === 0)
      ? { rawTranscriptSnippet }
      : {}),
    ...(hasUniqueFinalNote ? { finalAnswerNote: cleanedFinalReason } : {})
  };
}

function deriveClusterEvidenceTag(
  cat: WrongAnswerCategory,
  traces: readonly ClusterStudentProcessTrace[],
  sqRubric: SubquestionRubric
): string {
  const ptTypeByTitle = new Map(
    sqRubric.scorePoints.map((pt) => [normalizeStepTitleDisplay(pt.title), pt.type])
  );
  const nonResultFailCounts = new Map<string, number>();
  for (const tr of traces) {
    for (const fs of tr.failedSteps) {
      if (ptTypeByTitle.get(fs.pointTitle) === "result") continue;
      nonResultFailCounts.set(fs.pointTitle, (nonResultFailCounts.get(fs.pointTitle) ?? 0) + 1);
    }
  }
  if (nonResultFailCounts.size > 0) {
    const topStep = [...nonResultFailCounts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const clipped = truncateMathSafeProse(topStep, 13);
    return `偏误：${clipped}`;
  }

  const diagnosticCorpus = traces
    .flatMap((t) => [...t.failedSteps.map((f) => f.diagnosis), t.finalAnswerNote ?? ""])
    .join(" ");
  if (/未代入|具体数值|最终数值|停留在符号/.test(diagnosticCorpus)) {
    return "未代入已知数值求解";
  }
  if (cat === "algebraic_slip_after_modeling" || traces.some((t) => t.matchedSteps.length > 0 && t.failedSteps.length > 0)) {
    return "列式对·终算求解失误";
  }

  const hasRawOffRubric = traces.some((t) => Boolean(t.rawTranscriptSnippet));
  if (hasRawOffRubric && traces.some((t) => t.omittedSteps.length > 0)) {
    const omittedTitleSet = new Set(traces.flatMap((t) => t.omittedSteps));
    const firstMissedNonResult =
      sqRubric.scorePoints.find(
        (pt) => pt.type !== "result" && omittedTitleSet.has(normalizeStepTitleDisplay(pt.title))
      )
      ?? sqRubric.scorePoints[0];
    if (firstMissedNonResult) {
      const cleanTitle = normalizeStepTitleDisplay(firstMissedNonResult.title);
      const shortTitle = truncateMathSafeProse(cleanTitle, 11);
      return `未切入「${shortTitle}」建模`;
    }
  }

  if (
    traces.length > 0
    && traces.every((t) => t.matchedSteps.length === 0 && t.failedSteps.length === 0 && t.omittedSteps.length > 0 && !t.rawTranscriptSnippet)
  ) {
    return "仅写结论·缺过程方程";
  }

  return WRONG_ANSWER_CATEGORY_LABELS[cat];
}

function buildSubquestionCategoryHint(params: {
  cat: WrongAnswerCategory;
  sqRubric: SubquestionRubric;
  points: readonly ScorePointDiagnostic[];
  clusters: readonly WrongAnswerCluster[];
  wrongProcessClusters: readonly WrongProcessQuoteCluster[];
  evaluatedSampleCount: number;
  catCount: number;
  catPointsLost: number;
  attemptedMissingCount: number;
}): string {
  const {
    cat,
    sqRubric,
    points,
    clusters,
    wrongProcessClusters,
    evaluatedSampleCount,
    catCount,
    catPointsLost,
    attemptedMissingCount
  } = params;
  const matchingClusters = clusters.filter((c) => c.category === cat).slice(0, 2);
  const topExprText = matchingClusters.length > 0
    ? `高频错答如「${matchingClusters.map((c) => `${c.displayExpression}（${c.count}人）`).join("、")}」`
    : "";

  let rawHint: string;
  switch (cat) {
    case "mid_derivation_breakdown": {
      const bottleneck = points.find((p) => p.isKeyBottleneck)
        ?? [...points].filter((p) => p.type !== "result").sort((a, b) => a.masteryRate - b.masteryRate)[0];
      const stepPart = bottleneck
        ? `仅 ${Math.round(bottleneck.masteryRate * 100)}% 写对「${bottleneck.title}」`
        : "推导中途断链";
      const stallPart = attemptedMissingCount > 0 ? `${attemptedMissingCount} 人已列部分方程但未能联立结题，` : "";
      rawHint = `${stallPart}${stepPart}`;
      break;
    }
    case "algebraic_slip_after_modeling": {
      const hasUnsubstituted = clusters
        .filter((c) => c.category === "algebraic_slip_after_modeling")
        .some((c) => c.evidenceTag === "未代入已知数值求解");
      rawHint = hasUnsubstituted
        ? `前置物理方程均已列对，部分答卷停留在符号表达式未代入数值或终算化简失误${topExprText ? `（${topExprText}）` : ""}`
        : `前置物理方程均已列对，仅在联立消元或代数化简求最终结果时失误${topExprText ? `（${topExprText}）` : ""}`;
      break;
    }
    case "core_law_misapplied": {
      const worstWrong = [...points].filter((p) => p.type !== "result").sort((a, b) => b.wroteWrongCount - a.wroteWrongCount)[0];
      const matchingProcessQuotes = wrongProcessClusters
        .filter((w) => !worstWrong || w.pointId === worstWrong.pointId)
        .slice(0, 2)
        .map((w) => `${w.quoteLatex}（${w.count}人）`);
      const processQuotesText = matchingProcessQuotes.length > 0
        ? `，典型错式如「${matchingProcessQuotes.join("、")}」`
        : topExprText ? `，${topExprText}` : "";
      rawHint = worstWrong && worstWrong.wroteWrongCount > 0
        ? `「${worstWrong.title}」有 ${worstWrong.wroteWrongCount} 人方程建立失误${processQuotesText}`
        : `起始物理规律建模偏误${processQuotesText}`;
      break;
    }
    case "unit_scale_or_order_of_magnitude":
      rawHint = `数值呈 $10^k$ 数量级错位、非国际单位制漏换算或比例项颠倒${topExprText ? `（${topExprText}）` : ""}`;
      break;
    case "precision_or_sigfigs":
      rawHint = `数值大小正确，但漏写仪器最小分度估读尾零或有效数字位数不符${topExprText ? `（${topExprText}）` : ""}`;
      break;
    case "sign_unit_or_direction": {
      const refExprJoined = sqRubric.finalAnswers.map((fa) => fa.expression).join(" ");
      const signDesc = /[阴阳正负]/.test(refExprJoined)
        ? "电极极性或电源正负极判反"
        : /[吸放]/.test(refExprJoined)
          ? "热力学吸放热方向判反"
          : "物理量正负号或方向判反";
      rawHint = `${signDesc}${topExprText ? `（${topExprText}）` : ""}`;
      break;
    }
    case "choice_omission":
      rawHint = `所选项均在标答内但漏选部分正确项${topExprText ? `（${topExprText}）` : ""}`;
      break;
    case "choice_commission":
      rawHint = `混入错误干扰项，对实验操作前提或图像物理意义存在误判${topExprText ? `（${topExprText}）` : ""}`;
      break;
    case "graph_drawing_defect":
      rawHint = topExprText || "未按实验数据用直尺拟合直线、漏描关键点或横截距起点画错";
      break;
    case "specific_relation_error":
      rawHint = topExprText || "定量物理关系推导偏误";
      break;
    case "blank_abandoned": {
      const denom = Math.max(1, evaluatedSampleCount);
      const ratePct = Math.round((catCount / denom) * 100);
      rawHint = `本问 ${catCount}/${denom} 人未落笔（空白率 ${ratePct}%，失 ${roundTo(catPointsLost, 1)} 分）`;
      break;
    }
    case "unreadable_or_uncertain":
      rawHint = "涂抹叠写过重导致字迹存疑，需规范单横线划改习惯";
      break;
  }

  return wrapUndelimitedLatexInProse(rawHint);
}

function selectEffectiveRecords(template: AnalyticsTemplateSnapshot): AnalyticsTemplateRecordSnapshot[] {
  return selectVersionChainEffectiveRecords(template.records).effectiveRecords;
}

export const DEFAULT_BATCH_SLICE_GAP_MINUTES = 30;

interface ApproachPatternSpec {
  key: string;
  label: string;
  highlight: string;
  pattern: RegExp;
}

const PHYSICS_APPROACH_PATTERNS: readonly ApproachPatternSpec[] = [
  {
    key: "momentum_theorem",
    label: "动量定理巧解",
    highlight: "直接对过程列冲量与动量变化方程，跳过加速度分解大幅缩减计算量",
    pattern: /动量定理|冲量|(?<![A-Za-z])I\s*=\s*(?:\\Delta|Δ)\s*p|F\s*(?:\\Delta|Δ)?\s*t\s*=\s*m/i
  },
  {
    key: "work_energy_whole",
    label: "动能定理整体法",
    highlight: "跨多阶段直接列全过程动能定理，避开中间状态速度求解",
    pattern: /动能定理|全过程.*动能|整体.*动能|(?:\\Delta|Δ)\s*E_\{?k\}?|W_\{?(?:合|总)\}?/i
  },
  {
    key: "energy_conservation",
    label: "能量守恒 / 功能关系法",
    highlight: "紧扣系统机械能转化与摩擦生热关系，一步建立初末态方程",
    pattern: /机械能守恒|能量守恒|功能关系|摩擦生热|Q\s*=\s*f/i
  },
  {
    key: "vt_graph_area",
    label: "v-t 图像面积巧解",
    highlight: "借助速度-时间图像斜率与围成面积直观读取位移及追及关系",
    pattern: /v\s*[-—–]\s*t|图像面积|速度.?时间图|面积.*位移|梯形面积|三角形面积/i
  },
  {
    key: "relative_motion",
    label: "相对运动 / 参考系巧解",
    highlight: "巧妙切换参照系化双体耦合为单体运动，显著降低联立复杂度",
    pattern: /相对运动|相对速度|相对加速度|质心系|换参考系|以.*为参考系/i
  },
  {
    key: "vector_geometry",
    label: "矢量三角形 / 几何巧解",
    highlight: "用正余弦定理、相似三角形或辅助圆直接锁定空间与力的几何约束",
    pattern: /矢量三角形|力的三角形|正弦定理|余弦定理|相似三角形|辅助圆|几何法|弦高/i
  },
  {
    key: "extrema_substitution",
    label: "换元 / 极值配方法",
    highlight: "通过换元、配方或均值不等式快速定位物理量极值条件",
    pattern: /换元法|换元|配方法|均值不等式|基本不等式|二次函数极值|求导|微元法/i
  },
  {
    key: "ratio_symmetry",
    label: "比例放缩 / 对称性巧解",
    highlight: "利用运动对称性或比例放缩关系直接推得结论，避免冗长代入",
    pattern: /对称性|逆向思维|逆过程|比例法|比值法|量纲法|极限法|特值法/i
  }
];

const EXPLICIT_ALTERNATIVE_SIGNAL_RE =
  /另一种解法|替代解法|等价解法|等价替代|另解|巧解|不同思路|不同解法|非常规解法|简捷解法/;

export interface ClassifiedSolutionApproach {
  approachKey: string;
  label: string;
  isAlternative: boolean;
  highlight: string;
  evidenceLineIds?: string[];
  representativeExpression?: string;
}

function normalizeApproachKeyFromLabel(label: string): string {
  const compact = label
    .normalize("NFKC")
    .replace(/[\s·\-—/\\()（）【】[\]「」『』:：,，。]+/g, "")
    .toLowerCase();
  if (!compact) return "custom_alt";
  const digest = createHash("sha256").update(compact).digest("hex").slice(0, 8);
  return `custom_${digest}`;
}

function cleanApproachTagLabel(raw: string): string {
  const cleaned = sanitizeShortTagDisplay(raw)
    .replace(/^(?:解法|方法|思路|路径)[：:\s]*/u, "")
    .trim();
  if (!cleaned || (/\\(?:frac|dfrac|sqrt|mathrm|text)\b/.test(cleaned) && !/[\u3400-\u9fff]{3,}/.test(cleaned))) {
    return "等价替代巧解";
  }
  return truncateMathSafeProse(cleaned, 28);
}

/**
 * 从满分答卷的评分证据、步骤说明与原式摘录中无损提取「一题多解 / 巧解」标签。
 * 1. 若记录已携带显式 `solutionApproachTag` 字段，清洗后直接复用；
 * 2. 若历史旧记录不含该字段，基于物理方法信号与评分标准基准做无损本地启发式归类，绝不破坏旧数据。
 */
export function classifyFullScoreSolutionApproach(params: {
  rec: AnalyticsTemplateRecordSnapshot;
  sqRes: SubquestionResult;
  sqRubric: SubquestionRubric;
  questionType: QuestionType;
}): ClassifiedSolutionApproach {
  const { rec, sqRes, sqRubric, questionType } = params;
  const satisfiedDecisions = (sqRes.decisions || []).filter(
    (d) => d.status === "satisfied" || (d.maxScore > 0 && d.awardedScore >= d.maxScore - 1e-6)
  );

  // 1. 优先读取显式 solutionApproachTag（向后兼容未来模型直出字段）
  const explicitRawTag = (
    (sqRes as { solutionApproachTag?: string }).solutionApproachTag
    ?? satisfiedDecisions
      .map((d) => (d as { solutionApproachTag?: string }).solutionApproachTag)
      .find((t) => typeof t === "string" && t.trim().length > 0)
  )?.trim();

  if (explicitRawTag) {
    const label = cleanApproachTagLabel(explicitRawTag);
    const isStandard = /^(?:参考标准解法|规范通解|标准解法|常规解法|常规通解)$/.test(label);
    const quote = satisfiedDecisions.find((d) => d.evidenceQuote?.trim())?.evidenceQuote;
    const safeQuote = quote ? extractSafeLatexProcessQuote(quote, 72) : "";
    return {
      approachKey: isStandard ? "standard_rubric" : normalizeApproachKeyFromLabel(label),
      label,
      isAlternative: !isStandard,
      highlight: isStandard
        ? "物理方程层次清晰、符号与单位规范完整，适合作为课堂标准板书示范"
        : safeQuote
          ? `采用「${label}」切入，核心式 ${wrapUndelimitedLatexInProse(safeQuote)} 简洁直达结论`
          : `采用「${label}」等价物理建模路径准确求得满分，适合课堂拓展一题多解视野`,
      evidenceLineIds: sqRes.finalAnswerEvidenceLineIds,
      representativeExpression: safeQuote || sqRes.studentFinalAnswer?.trim()
    };
  }

  // 2. 构建标准评分点主方法基线，用于区分「题解自带常规路线」与「区别于标答的等价巧解」
  const rubricBaselineCorpus = sqRubric.scorePoints
    .map((pt) => `${pt.title} ${pt.description} ${pt.expected}`)
    .join(" ");
  const rubricBaselineKeys = new Set(
    PHYSICS_APPROACH_PATTERNS.filter((spec) => spec.pattern.test(rubricBaselineCorpus)).map((spec) => spec.key)
  );

  const studentDecisionText = satisfiedDecisions
    .map((d) => `${d.reason ?? ""} ${d.evidenceQuote ?? ""}`)
    .join(" ");
  const studentReasonCorpus = `${sqRes.finalAnswerReason ?? ""} ${studentDecisionText}`;
  const rawTranscript = extractRawSubquestionTranscript(rec, sqRubric, sqRes) ?? "";
  const fullStudentCorpus = `${studentReasonCorpus} ${rawTranscript}`;

  const explicitAltDecision = satisfiedDecisions.find((d) => EXPLICIT_ALTERNATIVE_SIGNAL_RE.test(d.reason || ""));
  const hasExplicitAltSignal = Boolean(explicitAltDecision) || EXPLICIT_ALTERNATIVE_SIGNAL_RE.test(sqRes.finalAnswerReason || "");

  // 3. 检测评分点中教师预先配置过的 alternativeMethods 关键词
  const rubricAltMethods = sqRubric.scorePoints
    .flatMap((pt) => pt.alternativeMethods ?? [])
    .map((m) => m.trim())
    .filter((m) => m.length >= 2);

  // 4. 优先匹配「非标答基线」的物理巧解方法族
  const matchedPatterns = PHYSICS_APPROACH_PATTERNS.filter((spec) => spec.pattern.test(fullStudentCorpus));
  const nonBaselineMatch = matchedPatterns.find((spec) => !rubricBaselineKeys.has(spec.key));
  if (nonBaselineMatch) {
    const triggeringDecision =
      satisfiedDecisions.find((d) => nonBaselineMatch.pattern.test(`${d.reason} ${d.evidenceQuote}`))
      ?? explicitAltDecision;
    const quote = triggeringDecision?.evidenceQuote?.trim()
      ? extractSafeLatexProcessQuote(triggeringDecision.evidenceQuote, 72)
      : "";
    return {
      approachKey: nonBaselineMatch.key,
      label: nonBaselineMatch.label,
      isAlternative: true,
      highlight: nonBaselineMatch.highlight,
      evidenceLineIds: triggeringDecision?.evidenceLineIds?.length
        ? triggeringDecision.evidenceLineIds
        : sqRes.finalAnswerEvidenceLineIds,
      representativeExpression: quote || sqRes.studentFinalAnswer?.trim()
    };
  }

  // 5. 若明确检测到「另解/替代解法/巧解」信号，尝试命名具体方法或归入等价替代巧解
  if (hasExplicitAltSignal) {
    const matchedAltInRubric = rubricAltMethods.find((m) => fullStudentCorpus.includes(m.slice(0, 6)));
    const baseSpec = matchedPatterns[0];
    const derivedLabel = baseSpec
      ? baseSpec.label
      : matchedAltInRubric
        ? cleanApproachTagLabel(matchedAltInRubric)
        : "等价替代巧解";
    const derivedHighlight = baseSpec
      ? baseSpec.highlight
      : "采用不同于评分标准参考路径的等价物理关系准确推导至满分，值得课堂对比拓展";
    const quote = explicitAltDecision?.evidenceQuote?.trim()
      ? extractSafeLatexProcessQuote(explicitAltDecision.evidenceQuote, 72)
      : "";
    return {
      approachKey: baseSpec ? baseSpec.key : normalizeApproachKeyFromLabel(derivedLabel),
      label: derivedLabel,
      isAlternative: true,
      highlight: derivedHighlight,
      evidenceLineIds: explicitAltDecision?.evidenceLineIds?.length
        ? explicitAltDecision.evidenceLineIds
        : sqRes.finalAnswerEvidenceLineIds,
      representativeExpression: quote || sqRes.studentFinalAnswer?.trim()
    };
  }

  // 6. 检查是否写出了多解/等价形式的最终答案（例如非首个参考答案表达式）
  const stuAnsClean = (sqRes.studentFinalAnswer ?? "").replace(/[\s$]/g, "");
  if (stuAnsClean && sqRubric.finalAnswers.length > 1) {
    const primaryRefClean = (sqRubric.finalAnswers[0]?.expression ?? "").replace(/[\s$]/g, "");
    const altRefRule = sqRubric.finalAnswers.slice(1).find(
      (r) => r.expression.replace(/[\s$]/g, "") === stuAnsClean && stuAnsClean !== primaryRefClean
    );
    if (altRefRule) {
      const label = altRefRule.label?.trim()
        ? cleanApproachTagLabel(altRefRule.label)
        : "等价表达巧解";
      return {
        approachKey: `alt_expr_${normalizeApproachKeyFromLabel(label)}`,
        label,
        isAlternative: true,
        highlight: "采用等价物理表达式准确作答，适合课堂展示多视角等价变形",
        evidenceLineIds: sqRes.finalAnswerEvidenceLineIds,
        representativeExpression: sqRes.studentFinalAnswer?.trim()
      };
    }
  }

  // 7. 若命中标准基线方法族且为大题，标明该方法名（非另解但比笼统“满分”更有信息量）
  if (questionType === "large" && matchedPatterns.length > 0) {
    const primary = matchedPatterns[0]!;
    return {
      approachKey: `std_${primary.key}`,
      label: `${primary.label.replace(/巧解$/, "法")}（标准路线）`,
      isAlternative: false,
      highlight: "沿主干物理规律逐步规范列式，逻辑链完整、采分点清晰，适合课堂板书示范",
      evidenceLineIds: sqRes.finalAnswerEvidenceLineIds,
      representativeExpression:
        satisfiedDecisions.find((d) => d.evidenceQuote?.trim())?.evidenceQuote?.trim()
        || sqRes.studentFinalAnswer?.trim()
    };
  }

  return {
    approachKey: "standard_rubric",
    label: "规范通解（标准步骤）",
    isAlternative: false,
    highlight: "书写层次清晰、物理量符号与精度规范，适合作为本问标准满分示范",
    evidenceLineIds: sqRes.finalAnswerEvidenceLineIds,
    representativeExpression: sqRes.studentFinalAnswer?.trim()
  };
}

interface InternalBatchCluster {
  batchId: string;
  defaultLabel: string;
  startAt: string;
  endAt: string;
  records: AnalyticsTemplateRecordSnapshot[];
}

function formatBatchTimestampZh(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "未知时段";
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(dt);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

/**
 * 基于批改时间聚类切分平行班 / 自然批次（相邻两条有效批改记录间隔 > gapMinutes 分钟即切分新批次）。
 */
export function clusterRecordsIntoNaturalBatches(
  effectiveRecords: readonly AnalyticsTemplateRecordSnapshot[],
  gapMinutes = DEFAULT_BATCH_SLICE_GAP_MINUTES
): InternalBatchCluster[] {
  if (effectiveRecords.length === 0) return [];
  const safeGapMs = Math.max(5, Math.min(24 * 60, gapMinutes)) * 60_000;
  const sorted = [...effectiveRecords].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  });

  const groups: AnalyticsTemplateRecordSnapshot[][] = [];
  let currentGroup: AnalyticsTemplateRecordSnapshot[] = [];
  let prevTimeMs: number | null = null;

  for (const rec of sorted) {
    const curMs = Date.parse(rec.createdAt);
    if (
      currentGroup.length > 0
      && prevTimeMs !== null
      && Number.isFinite(curMs)
      && curMs - prevTimeMs > safeGapMs
    ) {
      groups.push(currentGroup);
      currentGroup = [rec];
    } else {
      currentGroup.push(rec);
    }
    if (Number.isFinite(curMs)) {
      prevTimeMs = curMs;
    }
  }
  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  return groups.map((group, idx) => {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const stableHash = createHash("sha256")
      .update(`${first.id}|${first.createdAt}`)
      .digest("hex")
      .slice(0, 6);
    const batchId = `batch-${idx + 1}-${stableHash}`;
    const startText = formatBatchTimestampZh(first.createdAt);
    const defaultLabel = groups.length === 1
      ? `第 1 批 · ${startText}`
      : `第 ${idx + 1} 批 · ${startText}`;
    return {
      batchId,
      defaultLabel,
      startAt: first.createdAt,
      endAt: last.createdAt,
      records: group
    };
  });
}

function batchLabelsFile(templateId: string): string | null {
  const activeFile = resolveAnalyticsCacheFile(templateId);
  return activeFile ? path.join(activeFile.slice(0, -5), "batch-labels.json") : null;
}

export async function readBatchCustomNames(templateId: string): Promise<Record<string, string>> {
  const file = batchLabelsFile(templateId);
  if (!file) return {};
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) {
        out[key] = value.trim().slice(0, 40);
      }
    }
    return out;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    return {};
  }
}

export async function saveBatchCustomName(
  templateId: string,
  batchId: string,
  customName: string
): Promise<Record<string, string>> {
  const file = batchLabelsFile(templateId);
  if (!file) {
    throw new Error("评分标准编号无效，无法保存批次名称");
  }
  const existing = await readBatchCustomNames(templateId);
  const trimmed = customName.trim().slice(0, 40);
  if (trimmed) {
    existing[batchId] = trimmed;
  } else {
    delete existing[batchId];
  }
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(existing, null, 2), "utf8");
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
  return existing;
}

function summarizeBatchTopWeakness(
  template: AnalyticsTemplateSnapshot,
  batchRecords: readonly AnalyticsTemplateRecordSnapshot[]
): string {
  if (batchRecords.length === 0) return "暂无有效样本";
  const subqs = template.rubric.subquestions;
  let worstLabel = "";
  let worstRate = 2;
  for (const [idx, sq] of subqs.entries()) {
    if (sq.maxScore <= 0) continue;
    let sum = 0;
    let count = 0;
    for (const rec of batchRecords) {
      const sqRes = rec.result.subquestions.find((s) => s.id === sq.id);
      if (sqRes) {
        sum += sqRes.score;
        count += 1;
      }
    }
    if (count === 0) continue;
    const rate = sum / (count * sq.maxScore);
    if (rate < worstRate) {
      worstRate = rate;
      const cleanTitle = sq.title.replace(/^\s*sub_\w+\s*/i, "").trim() || `第(${idx + 1})问`;
      worstLabel = `${truncateMathSafeProse(cleanTitle, 14)}得分率 ${(rate * 100).toFixed(0)}%`;
    }
  }
  if (!worstLabel) return "整体平稳";
  if (worstRate >= 0.95) return "整体达成良好，无明显集中失分";
  return `主要薄弱：${worstLabel}`;
}

export function buildBatchSliceContext(params: {
  template: AnalyticsTemplateSnapshot;
  customNames?: Readonly<Record<string, string>>;
  selectedBatchIds?: readonly string[];
  gapMinutes?: number;
}): {
  context: CohortBatchSliceContext;
  selectedRecords: AnalyticsTemplateRecordSnapshot[];
  isSubsetSlice: boolean;
} {
  const { template, customNames = {}, selectedBatchIds = [], gapMinutes = DEFAULT_BATCH_SLICE_GAP_MINUTES } = params;
  const effectiveRecords = selectEffectiveRecords(template);
  const clusters = clusterRecordsIntoNaturalBatches(effectiveRecords, gapMinutes);
  const totalScore = template.rubric.totalScore;

  const batches: CohortBatchSliceSummary[] = clusters.map((cluster) => {
    const n = cluster.records.length;
    const scores = cluster.records.map((r) => resolveEffectiveTotalScore(r));
    const rawMean = n > 0 ? scores.reduce((s, v) => s + v, 0) / n : 0;
    const fullCount = totalScore > 0
      ? scores.filter((s) => Math.abs(s - totalScore) < 1e-6).length
      : 0;
    const zeroCount = scores.filter((s) => s <= 0).length;
    const customName = customNames[cluster.batchId]?.trim() || undefined;
    return {
      batchId: cluster.batchId,
      label: customName || cluster.defaultLabel,
      defaultLabel: cluster.defaultLabel,
      ...(customName ? { customName } : {}),
      startAt: cluster.startAt,
      endAt: cluster.endAt,
      sampleCount: n,
      meanScore: roundTo(rawMean, 2),
      difficultyIndex: n > 0 && totalScore > 0 ? roundTo(clamp01(rawMean / totalScore), 4) : 0,
      fullScoreCount: fullCount,
      fullScoreRate: n > 0 ? roundTo(fullCount / n) : 0,
      zeroScoreCount: zeroCount,
      topWeaknessNote: summarizeBatchTopWeakness(template, cluster.records)
    };
  });

  const validIdSet = new Set(batches.map((b) => b.batchId));
  const normalizedSelected = [...new Set(selectedBatchIds.map((id) => id.trim()).filter((id) => validIdSet.has(id)))];
  const isAllSelected = normalizedSelected.length === 0 || normalizedSelected.length === batches.length;

  const selectedRecords = isAllSelected
    ? effectiveRecords
    : clusters
        .filter((c) => normalizedSelected.includes(c.batchId))
        .flatMap((c) => c.records);

  const activeScopeLabel = isAllSelected
    ? `全年级汇总（${effectiveRecords.length} 份）`
    : normalizedSelected.length === 1
      ? (() => {
          const b = batches.find((item) => item.batchId === normalizedSelected[0])!;
          return `${b.label}（${b.sampleCount} 份）`;
        })()
      : `已合并 ${normalizedSelected.length} 个班级批次（${selectedRecords.length} 份）`;

  return {
    context: {
      gapMinutes,
      selectedBatchIds: isAllSelected ? [] : normalizedSelected,
      activeScopeLabel,
      batches
    },
    selectedRecords,
    isSubsetSlice: !isAllSelected
  };
}

export function sliceTemplateByBatchIds(params: {
  template: AnalyticsTemplateSnapshot;
  customNames?: Readonly<Record<string, string>>;
  batchIds?: readonly string[];
  gapMinutes?: number;
}): {
  slicedTemplate: AnalyticsTemplateSnapshot;
  batchContext: CohortBatchSliceContext;
  isSubsetSlice: boolean;
} {
  const { template, customNames, batchIds, gapMinutes } = params;
  const { context, selectedRecords, isSubsetSlice } = buildBatchSliceContext({
    template,
    customNames,
    selectedBatchIds: batchIds,
    gapMinutes
  });
  if (!isSubsetSlice) {
    return { slicedTemplate: template, batchContext: context, isSubsetSlice: false };
  }
  const keepIds = new Set(selectedRecords.map((r) => r.id));
  return {
    slicedTemplate: {
      ...template,
      records: template.records.filter((r) => keepIds.has(r.id))
    },
    batchContext: context,
    isSubsetSlice: true
  };
}

export function computeCohortAnalyticsL1(
  template: AnalyticsTemplateSnapshot,
  revision: string
): CohortAnalyticsL1Report {
  const cacheKey = `${template.id}:${revision}`;
  const cached = l1MemoCache.get(cacheKey);
  if (cached && cached.revision === revision) {
    return cached.report;
  }
  const {
    effectiveRecords: ordered,
    supersededCount,
    failedCount
  } = selectVersionChainEffectiveRecords(template.records);
  const manualScoreOverrideCount = ordered.filter((r) => hasConfirmedManualScoreOverride(r)).length;
  const padDigits = Math.max(3, String(ordered.length).length);
  const anonCodeByRecordId = new Map<string, string>();
  ordered.forEach((rec, idx) => {
    anonCodeByRecordId.set(rec.id, `样本 #${String(idx + 1).padStart(padDigits, "0")}`);
  });

  const n = ordered.length;
  const totalScore = template.rubric.totalScore;
  const questionType: QuestionType = template.rubric.questionType ?? "large";
  const questionContextText = `${template.title} ${template.questionText} ${template.rubric.recognizedQuestionText ?? ""}`;
  const pendingReviewCount = ordered.filter((r) =>
    isRecordPendingHumanReview({ result: r.result, humanReview: r.humanReview })
  ).length;

  const scores = ordered.map((r) => resolveEffectiveTotalScore(r));
  const sortedScoresAsc = [...scores].sort((a, b) => a - b);
  const rawMean = n > 0 ? scores.reduce((s, v) => s + v, 0) / n : 0;
  const meanScore = n > 0 ? roundTo(rawMean, 2) : 0;
  const medianScore = n > 0
    ? roundTo(
        n % 2 === 1
          ? sortedScoresAsc[(n - 1) / 2]!
          : (sortedScoresAsc[n / 2 - 1]! + sortedScoresAsc[n / 2]!) / 2,
        2
      )
    : 0;
  const variance = n > 0
    ? scores.reduce((acc, s) => acc + ((s - rawMean) ** 2), 0) / n
    : 0;
  const stdDev = roundTo(Math.sqrt(variance), 2);
  const minScore = n > 0 ? sortedScoresAsc[0]! : 0;
  const maxScoreObserved = n > 0 ? sortedScoresAsc[n - 1]! : 0;
  const difficultyIndex = n > 0 && totalScore > 0 ? roundTo(clamp01(rawMean / totalScore), 4) : 0;

  const rankedDesc = [...ordered].sort(
    (a, b) => resolveEffectiveTotalScore(b) - resolveEffectiveTotalScore(a) || a.createdAt.localeCompare(b.createdAt)
  );
  const groupK = n >= 10 ? Math.max(2, Math.floor(n * 0.27)) : 0;
  const highGroup = groupK > 0 ? rankedDesc.slice(0, groupK) : [];
  const lowGroup = groupK > 0 ? rankedDesc.slice(n - groupK) : [];
  const discriminationIndex = groupK > 0 && totalScore > 0
    ? roundTo(
        (highGroup.reduce((s, r) => s + resolveEffectiveTotalScore(r), 0) / groupK
          - lowGroup.reduce((s, r) => s + resolveEffectiveTotalScore(r), 0) / groupK) / totalScore,
        4
      )
    : null;

  const fullScoreCount = totalScore > 0
    ? ordered.filter((r) => Math.abs(resolveEffectiveTotalScore(r) - totalScore) < 1e-6).length
    : 0;
  const zeroRecords = ordered.filter((r) => resolveEffectiveTotalScore(r) <= 0);
  const pureBlankSheetCount = zeroRecords.filter((r) =>
    (r.result.subquestions || []).length > 0
    && r.result.subquestions.every((sq) => isPureBlankSubquestion(sq))
  ).length;
  const attemptedZeroScoreCount = Math.max(0, zeroRecords.length - pureBlankSheetCount);

  const rawBands: ReadonlyArray<{
    band: "excellent" | "good" | "pass" | "weak";
    label: string;
    rangeText: string;
    count: number;
  }> = [
    {
      band: "excellent",
      label: "优秀档",
      rangeText: "得分率 ≥ 85%",
      count: scores.filter((s) => totalScore > 0 && s / totalScore >= 0.85 - 1e-6).length
    },
    {
      band: "good",
      label: "良好档",
      rangeText: "70% – 84%",
      count: scores.filter((s) => totalScore > 0 && s / totalScore >= 0.7 - 1e-6 && s / totalScore < 0.85 - 1e-6).length
    },
    {
      band: "pass",
      label: "及格档",
      rangeText: "60% – 69%",
      count: scores.filter((s) => totalScore > 0 && s / totalScore >= 0.6 - 1e-6 && s / totalScore < 0.7 - 1e-6).length
    },
    {
      band: "weak",
      label: "待强化档",
      rangeText: "得分率 < 60%",
      count: scores.filter((s) => totalScore > 0 && s / totalScore < 0.6 - 1e-6).length
    }
  ];
  const proficiencyBands: CohortAnalyticsL1Report["proficiencyBands"] = rawBands.map((b) => ({
    ...b,
    rate: n > 0 ? roundTo(b.count / n) : 0
  }));

  interface GlobalLossEntry {
    count: number;
    pointsLost: number;
    subqEntries: Array<{
      subqTitle: string;
      count: number;
      evaluatedCount: number;
      pointsLost: number;
      hint: string;
    }>;
  }

  const globalLossTotals = new Map<WrongAnswerCategory, GlobalLossEntry>(
    WRONG_ANSWER_CATEGORIES.map((cat) => [cat, { count: 0, pointsLost: 0, subqEntries: [] }])
  );

  const subquestions: SubquestionDiagnostic[] = template.rubric.subquestions.map((sqRubric) => {
    const evaluatedRecords: Array<{ rec: AnalyticsTemplateRecordSnapshot; sqRes: SubquestionResult }> = [];
    for (const rec of ordered) {
      const sqRes = rec.result.subquestions.find((s) => s.id === sqRubric.id);
      if (sqRes) evaluatedRecords.push({ rec, sqRes });
    }
    const evaluatedSampleCount = evaluatedRecords.length;

    const statusCounts = { correct: 0, incorrect: 0, missing: 0, uncertain: 0 };
    let sqScoreSum = 0;
    let fullSubqCount = 0;
    let zeroSubqCount = 0;
    let pureBlankCount = 0;
    let attemptedMissingResultCount = 0;
    let alteredToWrongCount = 0;

    const sqLossMap = new Map<WrongAnswerCategory, { count: number; pointsLost: number }>(
      WRONG_ANSWER_CATEGORIES.map((cat) => [cat, { count: 0, pointsLost: 0 }])
    );

    const clusterBuckets = new Map<string, {
      category: WrongAnswerCategory;
      exprFreq: Map<string, number>;
      samples: AnalyticsEvidenceSample[];
      traces: ClusterStudentProcessTrace[];
      count: number;
    }>();

    const wrongProcessMap = new Map<string, {
      pointId: string;
      pointTitle: string;
      quoteLatex: string;
      count: number;
      samples: AnalyticsEvidenceSample[];
    }>();

    const exemplarCandidates: AnalyticsEvidenceSample[] = [];
    const approachBuckets = new Map<string, {
      approachKey: string;
      label: string;
      isAlternative: boolean;
      highlight: string;
      count: number;
      samples: AnalyticsEvidenceSample[];
    }>();

    for (const { rec, sqRes } of evaluatedRecords) {
      sqScoreSum += sqRes.score;
      statusCounts[sqRes.finalAnswerStatus] = (statusCounts[sqRes.finalAnswerStatus] ?? 0) + 1;

      if (sqRubric.maxScore > 0 && Math.abs(sqRes.score - sqRubric.maxScore) < 1e-6) {
        fullSubqCount += 1;
      } else if (sqRes.score <= 0) {
        zeroSubqCount += 1;
      }

      const isBlank = isPureBlankSubquestion(sqRes);
      if (isBlank) {
        pureBlankCount += 1;
      } else if (sqRes.finalAnswerStatus === "missing") {
        attemptedMissingResultCount += 1;
      }

      if (detectAlteredToWrong(sqRes, sqRubric.id, rec)) {
        alteredToWrongCount += 1;
      }

      const lostPoints = Math.max(0, sqRubric.maxScore - sqRes.score);
      if (lostPoints > 1e-6) {
        const cat = classifySubquestionLossCategory({
          sqResult: sqRes,
          sqRubric,
          record: rec,
          questionType
        });
        const sqStat = sqLossMap.get(cat)!;
        sqStat.count += 1;
        sqStat.pointsLost += lostPoints;
        const gStat = globalLossTotals.get(cat)!;
        gStat.count += 1;
        gStat.pointsLost += lostPoints;

        const rawAns = (sqRes.studentFinalAnswer ?? "").trim();
        if (sqRes.finalAnswerStatus === "incorrect" && rawAns) {
          const clusterKey = buildWrongAnswerClusterKey(rawAns, sqRubric, sqRes.finalAnswerReason);
          if (clusterKey) {
            let bucket = clusterBuckets.get(clusterKey);
            if (!bucket) {
              bucket = { category: cat, exprFreq: new Map(), samples: [], traces: [], count: 0 };
              clusterBuckets.set(clusterKey, bucket);
            }
            bucket.count += 1;
            bucket.exprFreq.set(rawAns, (bucket.exprFreq.get(rawAns) ?? 0) + 1);
            const anonCode = anonCodeByRecordId.get(rec.id) ?? "样本";
            if (bucket.samples.length < 8) {
              const { cropImageUrl, focusBoxNormalized } = resolveSampleCropAndBox(
                rec,
                sqRubric.id,
                sqRes.finalAnswerEvidenceLineIds
              );
              bucket.samples.push({
                recordId: rec.id,
                resultId: rec.result.id,
                anonymousCode: anonCode,
                totalScore: resolveEffectiveTotalScore(rec),
                totalMaxScore: totalScore,
                subquestionScore: sqRes.score,
                subquestionMaxScore: sqRubric.maxScore,
                observedExpression: rawAns,
                confidence: sqRes.finalAnswerConfidence ?? 0.85,
                cropImageUrl,
                fullImageUrl: rec.answerImageUrl,
                focusBoxNormalized
              });
            }
            if (bucket.traces.length < 10) {
              bucket.traces.push(extractClusterStudentTrace(rec, sqRubric, sqRes, anonCode));
            }
          }
        }
      }

      if (questionType === "large") {
        for (const dec of sqRes.decisions || []) {
          if (dec.status === "not_satisfied" && dec.evidenceQuote?.trim()) {
            const ptRubric = sqRubric.scorePoints.find((p) => p.id === dec.pointId);
            if (ptRubric?.type === "result") continue;
            const firstLineQuote = extractSafeLatexProcessQuote(dec.evidenceQuote, 150);
            if (!firstLineQuote) continue;
            const wKey = `${dec.pointId}:${firstLineQuote.replace(/\s+/g, "")}`;
            let entry = wrongProcessMap.get(wKey);
            if (!entry) {
              entry = {
                pointId: dec.pointId,
                pointTitle: ptRubric ? normalizeStepTitleDisplay(ptRubric.title) : dec.pointId,
                quoteLatex: firstLineQuote,
                count: 0,
                samples: []
              };
              wrongProcessMap.set(wKey, entry);
            }
            entry.count += 1;
            if (entry.samples.length < 6) {
              const { cropImageUrl, focusBoxNormalized } = resolveSampleCropAndBox(rec, sqRubric.id, dec.evidenceLineIds);
              entry.samples.push({
                recordId: rec.id,
                resultId: rec.result.id,
                anonymousCode: anonCodeByRecordId.get(rec.id) ?? "样本",
                totalScore: resolveEffectiveTotalScore(rec),
                totalMaxScore: totalScore,
                subquestionScore: sqRes.score,
                subquestionMaxScore: sqRubric.maxScore,
                observedExpression: firstLineQuote,
                confidence: dec.confidence ?? 0.85,
                cropImageUrl,
                fullImageUrl: rec.answerImageUrl,
                focusBoxNormalized
              });
            }
          }
        }
      }

      // Hard gate for classroom exemplars: strictly full-credit AND correct final answer ONLY!
      const isFullCorrectSubq =
        sqRes.finalAnswerStatus === "correct"
        && sqRubric.maxScore > 0
        && Math.abs(sqRes.score - sqRubric.maxScore) < 1e-6;
      if (isFullCorrectSubq) {
        const classified = classifyFullScoreSolutionApproach({
          rec,
          sqRes,
          sqRubric,
          questionType
        });
        const { cropImageUrl, focusBoxNormalized } = resolveSampleCropAndBox(
          rec,
          sqRubric.id,
          classified.evidenceLineIds?.length ? classified.evidenceLineIds : sqRes.finalAnswerEvidenceLineIds
        );
        const expr = classified.representativeExpression?.trim()
          || sqRes.studentFinalAnswer?.trim()
          || sqRubric.finalAnswers[0]?.expression
          || "规范作答";
        const sampleItem: AnalyticsEvidenceSample = {
          recordId: rec.id,
          resultId: rec.result.id,
          anonymousCode: anonCodeByRecordId.get(rec.id) ?? "样本",
          totalScore: resolveEffectiveTotalScore(rec),
          totalMaxScore: totalScore,
          subquestionScore: sqRes.score,
          subquestionMaxScore: sqRubric.maxScore,
          observedExpression: truncateMathSafeProse(expr, 110),
          confidence: sqRes.finalAnswerConfidence ?? 0.9,
          cropImageUrl,
          fullImageUrl: rec.answerImageUrl,
          focusBoxNormalized,
          isAlternativeMethod: classified.isAlternative,
          solutionApproachTag: classified.label,
          solutionApproachHighlight: classified.highlight
        };
        exemplarCandidates.push(sampleItem);

        let approachEntry = approachBuckets.get(classified.approachKey);
        if (!approachEntry) {
          approachEntry = {
            approachKey: classified.approachKey,
            label: classified.label,
            isAlternative: classified.isAlternative,
            highlight: classified.highlight,
            count: 0,
            samples: []
          };
          approachBuckets.set(classified.approachKey, approachEntry);
        }
        approachEntry.count += 1;
        if (approachEntry.samples.length < 6) {
          approachEntry.samples.push(sampleItem);
        }
      }
    }

    const partialOrStalledCount = Math.max(0, evaluatedSampleCount - fullSubqCount - zeroSubqCount);

    // Unified ScorePoint mastery with true subquestion denominator `evaluatedSampleCount`
    const rawPoints: ScorePointDiagnostic[] = sqRubric.scorePoints.map((pt): ScorePointDiagnostic => {
      let masteredCount = 0;
      let wroteWrongCount = 0;
      let omittedCount = 0;
      let unreadableCount = 0;

      for (const { sqRes } of evaluatedRecords) {
        const isBlank = isPureBlankSubquestion(sqRes);
        const dec = (sqRes.decisions || []).find((d) => d.pointId === pt.id);

        if (
          dec?.decisionSource === "final_answer_authority"
          || sqRes.finalAnswerStatus === "correct"
          || dec?.status === "satisfied"
          || (dec && pt.score > 0 && dec.awardedScore >= pt.score - 1e-6)
        ) {
          masteredCount += 1;
        } else if (dec?.status === "unreadable" || dec?.status === "insufficient_evidence") {
          unreadableCount += 1;
        } else if (dec?.status === "not_satisfied" && !isBlank) {
          wroteWrongCount += 1;
        } else {
          omittedCount += 1;
        }
      }

      const masteryRate = evaluatedSampleCount > 0 ? roundTo(masteredCount / evaluatedSampleCount) : 0;
      return {
        pointId: pt.id,
        title: normalizeStepTitleDisplay(pt.title),
        type: pt.type,
        maxScore: pt.score,
        expected: pt.expected,
        masteredCount,
        masteryRate,
        wroteWrongCount,
        omittedCount,
        unreadableCount,
        isKeyBottleneck: false
      };
    });

    // Identify the true modeling bottleneck step(s) in this subquestion without sequential order bias
    const nonResultPts = rawPoints.filter((p) => p.type !== "result");
    if (evaluatedSampleCount >= 4 && nonResultPts.length > 0) {
      const minRate = Math.min(...nonResultPts.map((p) => p.masteryRate));
      if (minRate < 0.6) {
        for (const pt of rawPoints) {
          if (pt.type !== "result" && pt.masteryRate <= minRate + 0.03) {
            pt.isKeyBottleneck = true;
          }
        }
      }
    }

    const totalIncorrect = Math.max(1, statusCounts.incorrect);
    const hasRegion = (s: AnalyticsEvidenceSample) => Boolean(s.cropImageUrl || s.focusBoxNormalized);
    const traceRichnessScore = (tr: ClusterStudentProcessTrace): number =>
      Number(tr.failedSteps.length > 0) * 8
      + Number(Boolean(tr.rawTranscriptSnippet)) * 4
      + Number(Boolean(tr.finalAnswerNote)) * 2
      + Number(tr.matchedSteps.length > 0);

    const topWrongClusters: WrongAnswerCluster[] = [...clusterBuckets.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6)
      .map(([clusterKey, bucket]) => {
        const sortedVariants = [...bucket.exprFreq.entries()].sort((a, b) => b[1] - a[1]);
        const displayExpression =
          GRAPH_DRAWING_CLUSTER_LABELS[clusterKey] ?? sortedVariants[0]?.[0] ?? clusterKey;
        const sortedTraces = [...bucket.traces].sort(
          (a, b) => traceRichnessScore(b) - traceRichnessScore(a) || b.subquestionScore - a.subquestionScore
        );
        const evidenceTag = deriveClusterEvidenceTag(bucket.category, sortedTraces, sqRubric);
        return {
          clusterKey,
          displayExpression,
          category: bucket.category,
          evidenceTag,
          count: bucket.count,
          shareOfWrong: roundTo(bucket.count / totalIncorrect),
          shareOfCohort: evaluatedSampleCount > 0 ? roundTo(bucket.count / evaluatedSampleCount) : 0,
          samples: bucket.samples
            .sort((a, b) => Number(hasRegion(b)) - Number(hasRegion(a)) || b.confidence - a.confidence)
            .slice(0, 6),
          ...(sortedTraces.length > 0 ? { studentProcessTraces: sortedTraces.slice(0, 3) } : {})
        };
      });

    const shownWrongClusterRecordIds = new Set(
      topWrongClusters.flatMap((c) => c.samples.slice(0, 2).map((s) => s.recordId))
    );
    const wrongProcessClusters: WrongProcessQuoteCluster[] = [...wrongProcessMap.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 4)
      .map((item) => ({
        pointId: item.pointId,
        pointTitle: item.pointTitle,
        quoteLatex: item.quoteLatex,
        count: item.count,
        samples: [...item.samples]
          .sort(
            (a, b) =>
              Number(shownWrongClusterRecordIds.has(a.recordId)) - Number(shownWrongClusterRecordIds.has(b.recordId))
              || Number(hasRegion(b)) - Number(hasRegion(a))
              || b.confidence - a.confidence
          )
          .slice(0, 5)
      }));

    // Prefer localized clear crops/boxes; fall back to full-sheet only when no candidate in this subquestion has a box
    const localizedExemplars = exemplarCandidates.filter(hasRegion);
    const effectiveExemplarPool = localizedExemplars.length > 0 ? localizedExemplars : exemplarCandidates;
    const exemplarSamples = effectiveExemplarPool
      .sort(
        (a, b) =>
          Number(Boolean(b.isAlternativeMethod)) - Number(Boolean(a.isAlternativeMethod))
          || Number(Boolean(b.cropImageUrl)) - Number(Boolean(a.cropImageUrl))
          || b.confidence - a.confidence
      )
      .slice(0, 6);

    const totalClassifiedFull = Math.max(1, exemplarCandidates.length);
    const solutionApproaches: SolutionApproachCluster[] = [...approachBuckets.values()]
      .sort(
        (a, b) =>
          Number(b.isAlternative) - Number(a.isAlternative)
          || b.count - a.count
      )
      .slice(0, 6)
      .map((entry) => ({
        approachKey: entry.approachKey,
        label: entry.label,
        isAlternative: entry.isAlternative,
        highlight: entry.highlight,
        count: entry.count,
        shareOfFullScore: roundTo(entry.count / totalClassifiedFull),
        samples: [...entry.samples]
          .sort(
            (a, b) =>
              Number(hasRegion(b)) - Number(hasRegion(a))
              || Number(Boolean(b.cropImageUrl)) - Number(Boolean(a.cropImageUrl))
              || b.confidence - a.confidence
          )
          .slice(0, 4)
      }));

    const sqTotalLostPoints = [...sqLossMap.values()].reduce((s, item) => s + item.pointsLost, 0);
    const categoryBreakdown = WRONG_ANSWER_CATEGORIES
      .map((cat) => {
        const entry = sqLossMap.get(cat)!;
        const hint = entry.count > 0
          ? buildSubquestionCategoryHint({
              cat,
              sqRubric,
              points: rawPoints,
              clusters: topWrongClusters,
              wrongProcessClusters,
              evaluatedSampleCount,
              catCount: entry.count,
              catPointsLost: entry.pointsLost,
              attemptedMissingCount: attemptedMissingResultCount
            })
          : "";
        if (entry.count > 0 && hint) {
          const gEntry = globalLossTotals.get(cat)!;
          gEntry.subqEntries.push({
            subqTitle: sqRubric.title,
            count: entry.count,
            evaluatedCount: evaluatedSampleCount,
            pointsLost: entry.pointsLost,
            hint
          });
        }
        return {
          category: cat,
          label: WRONG_ANSWER_CATEGORY_LABELS[cat],
          specificContextHint: hint,
          count: entry.count,
          pointsLost: roundTo(entry.pointsLost, 2),
          shareOfSubquestionLoss: sqTotalLostPoints > 0 ? roundTo(entry.pointsLost / sqTotalLostPoints) : 0
        };
      })
      .filter((item) => item.count > 0)
      .sort((a, b) => b.pointsLost - a.pointsLost);

    const sqMean = evaluatedSampleCount > 0 ? roundTo(sqScoreSum / evaluatedSampleCount, 2) : 0;
    const sqScoreRate = evaluatedSampleCount > 0 && sqRubric.maxScore > 0
      ? roundTo(clamp01(sqScoreSum / (evaluatedSampleCount * sqRubric.maxScore)), 4)
      : 0;
    const sqGroupK = evaluatedSampleCount >= 10 ? Math.max(2, Math.floor(evaluatedSampleCount * 0.27)) : 0;
    const sqRankedDesc = sqGroupK > 0
      ? [...evaluatedRecords].sort(
          (a, b) =>
            resolveEffectiveTotalScore(b.rec) - resolveEffectiveTotalScore(a.rec)
            || a.rec.createdAt.localeCompare(b.rec.createdAt)
        )
      : [];
    const sqHighGroup = sqGroupK > 0 ? sqRankedDesc.slice(0, sqGroupK) : [];
    const sqLowGroup = sqGroupK > 0 ? sqRankedDesc.slice(evaluatedSampleCount - sqGroupK) : [];
    const sqDisc = sqGroupK > 0 && sqRubric.maxScore > 0
      ? roundTo(
          (sqHighGroup.reduce((s, x) => s + x.sqRes.score, 0) / sqGroupK
            - sqLowGroup.reduce((s, x) => s + x.sqRes.score, 0) / sqGroupK)
            / sqRubric.maxScore,
          4
        )
      : null;

    return {
      subquestionId: sqRubric.id,
      title: sqRubric.title,
      maxScore: sqRubric.maxScore,
      meanScore: sqMean,
      scoreRate: sqScoreRate,
      discriminationIndex: sqDisc,
      referenceAnswers: sqRubric.finalAnswers.map((fa) => combineFinalAnswerExpression(fa.expression, fa.unit, { format: "latex" })),
      evaluatedSampleCount,
      fullSubqCount,
      partialOrStalledCount,
      zeroSubqCount,
      statusCounts,
      pureBlankCount,
      attemptedMissingResultCount,
      alteredToWrongCount,
      categoryBreakdown,
      points: rawPoints,
      topWrongClusters,
      wrongProcessClusters,
      exemplarSamples,
      solutionApproaches
    };
  });

  const grandLostPoints = [...globalLossTotals.values()].reduce((s, item) => s + item.pointsLost, 0);
  const lossAttribution: CohortAnalyticsL1Report["lossAttribution"] = WRONG_ANSWER_CATEGORIES
    .map((cat) => {
      const entry = globalLossTotals.get(cat)!;
      const sortedEntries = [...entry.subqEntries].sort((a, b) => b.pointsLost - a.pointsLost);
      let specificContextHint = WRONG_ANSWER_CATEGORY_LABELS[cat];
      if (sortedEntries.length > 0) {
        if (cat === "blank_abandoned") {
          specificContextHint = `各问空白（按失分排序）：${sortedEntries
            .map((e) => {
              const ratePct = Math.round((e.count / Math.max(1, e.evaluatedCount)) * 100);
              return `${e.subqTitle} ${e.count}人（${ratePct}%，失${roundTo(e.pointsLost, 1)}分）`;
            })
            .join(" · ")}`;
        } else {
          const joined = sortedEntries
            .slice(0, 3)
            .map((e) => (e.hint.startsWith(e.subqTitle) ? e.hint : `${e.subqTitle}：${e.hint}`))
            .join("；");
          specificContextHint = wrapUndelimitedLatexInProse(joined);
        }
      }
      return {
        category: cat,
        competencyKey: mapCategoryToCompetency(cat, questionContextText),
        label: WRONG_ANSWER_CATEGORY_LABELS[cat],
        specificContextHint,
        instanceCount: entry.count,
        pointsLost: roundTo(entry.pointsLost, 2),
        shareOfTotalLostPoints: grandLostPoints > 0 ? roundTo(entry.pointsLost / grandLostPoints) : 0
      };
    })
    .filter((item) => item.instanceCount > 0)
    .sort((a, b) => b.pointsLost - a.pointsLost);

  const primaryBottleneckSummary = buildPrimaryBottleneckSummary(n, subquestions, lossAttribution);

  // EquiGrade Deep Diagnosis V3 Stage 1 deterministic statistical enhancements (zero LLM cost)
  const rubricProfile = resolveRubricProfile(template.rubric);
  const { profiles: richProfiles } = extractRichRecordProfiles(template, ordered, anonCodeByRecordId);
  const crossSubquestionDependencies = computeCrossSubquestionDependencies(template, richProfiles);
  const sameScoreDivergentClusters = computeSameScoreDivergentClusters(template, richProfiles);
  const sampleQualitySignals = computeSampleQualitySignals(template, richProfiles, subquestions);

  const report: CohortAnalyticsL1Report = {
    templateId: template.id,
    templateTitle: template.title,
    questionType,
    rubricVersion: template.rubric.version,
    totalScore,
    generatedAt: new Date().toISOString(),
    historyRevision: revision,
    timeSpan: {
      earliestAt: ordered[0]?.createdAt ?? null,
      latestAt: ordered[ordered.length - 1]?.createdAt ?? null
    },
    identityBoundaryNote: "匿名学情诊断 · 聚焦群体共性问题处理薄弱环节，课堂投屏切片已脱敏处理",
    sampleCount: n,
    supersededCount,
    failedCount,
    manualScoreOverrideCount,
    pendingReviewCount,
    meanScore,
    medianScore,
    stdDev,
    minScore,
    maxScoreObserved,
    difficultyIndex,
    discriminationIndex,
    discriminationTier: classifyDiscriminationTier(discriminationIndex),
    fullScoreCount,
    fullScoreRate: n > 0 ? roundTo(fullScoreCount / n) : 0,
    zeroScoreCount: zeroRecords.length,
    zeroScoreRate: n > 0 ? roundTo(zeroRecords.length / n) : 0,
    pureBlankSheetCount,
    attemptedZeroScoreCount,
    scoreHistogram: buildScoreHistogram(scores, totalScore),
    proficiencyBands,
    lossAttribution,
    primaryBottleneckSummary,
    subquestions,
    crossSubquestionDependencies,
    sameScoreDivergentClusters,
    sampleQualitySignals,
    subjectId: rubricProfile.subject,
    gradingParadigm: rubricProfile.gradingParadigm
  };

  l1MemoCache.set(cacheKey, { revision, report });
  if (l1MemoCache.size > 60) {
    const oldestKey = l1MemoCache.keys().next().value;
    if (oldestKey) l1MemoCache.delete(oldestKey);
  }
  return report;
}

function buildPrimaryBottleneckSummary(
  sampleCount: number,
  subquestions: readonly SubquestionDiagnostic[],
  lossAttribution: CohortAnalyticsL1Report["lossAttribution"]
): string {
  if (sampleCount === 0) return "暂无已批改答卷，完成阅卷后自动生成诊断";
  const keyBottlenecks = subquestions.flatMap((sq) =>
    sq.points
      .filter((pt) => pt.isKeyBottleneck)
      .map((pt) => ({ sqTitle: sq.title, evaluatedCount: sq.evaluatedSampleCount, pt }))
  );
  const hardestStep = keyBottlenecks.sort((a, b) => a.pt.masteryRate - b.pt.masteryRate)[0];
  if (hardestStep) {
    const denom = hardestStep.evaluatedCount > 0 ? hardestStep.evaluatedCount : sampleCount;
    return `核心卡点在 ${hardestStep.sqTitle}「${hardestStep.pt.title}」（参评仅 ${hardestStep.pt.masteredCount}/${denom} 人做对，掌握率 ${(hardestStep.pt.masteryRate * 100).toFixed(1)}%）`;
  }

  const topLoss = lossAttribution[0];
  if (topLoss) {
    const primarySqForTopLoss = [...subquestions]
      .map((sq) => ({
        sq,
        catPointsLost: sq.categoryBreakdown.find((c) => c.category === topLoss.category)?.pointsLost ?? 0
      }))
      .filter((x) => x.catPointsLost > 0)
      .sort((a, b) => b.catPointsLost - a.catPointsLost)[0]?.sq;
    const cleanSqTitle = primarySqForTopLoss
      ? primarySqForTopLoss.title.replace(/^\s*sub_\w+\s*/i, "").trim()
      : "";
    const sqHint = primarySqForTopLoss && cleanSqTitle
      ? `，主要集中在 ${cleanSqTitle}（得分率 ${(primarySqForTopLoss.scoreRate * 100).toFixed(1)}%）`
      : "";
    return `首要短板为「${topLoss.label}」，占总失分 ${(topLoss.shareOfTotalLostPoints * 100).toFixed(1)}%${sqHint}`;
  }
  return "全批次整体掌握平稳，无显著集中失分环节";
}

export async function readCachedL2Briefing(templateId: string): Promise<CohortAnalyticsL2Briefing | null> {
  const filePath = resolveAnalyticsCacheFile(templateId);
  if (!filePath) return null;
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CohortAnalyticsL2Briefing>;
    if (
      (parsed?.schemaVersion !== 2 && parsed?.schemaVersion !== 3)
      || !Array.isArray(parsed.subquestionInsights)
      || !Array.isArray(parsed.commonWeaknesses)
    ) {
      return null;
    }
    return parsed as CohortAnalyticsL2Briefing;
  } catch {
    return null;
  }
}

async function saveCachedL2Briefing(briefing: CohortAnalyticsL2Briefing): Promise<void> {
  const filePath = resolveAnalyticsCacheFile(briefing.templateId);
  if (!filePath) return;
  await mkdir(analyticsCacheDir(), { recursive: true });
  const previous = await readCachedL2Briefing(briefing.templateId);
  if (previous && previous.generatedAt !== briefing.generatedAt) await archiveBriefing(previous);
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(briefing, null, 2), "utf8");
    await rename(temporary, filePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

function briefingVersionPath(templateId: string, generatedAt: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(generatedAt)) return null;
  const activeFile = resolveAnalyticsCacheFile(templateId);
  return activeFile ? path.join(activeFile.slice(0, -5), `${generatedAt.replaceAll(":", "-")}.json`) : null;
}

async function archiveBriefing(briefing: CohortAnalyticsL2Briefing): Promise<void> {
  const file = briefingVersionPath(briefing.templateId, briefing.generatedAt);
  if (!file) throw new Error("讲评生成时间无效，无法保留版本");
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(file, JSON.stringify(briefing, null, 2), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

async function readPreviousBriefings(templateId: string, activeDate?: string): Promise<CohortAnalyticsL2Briefing[]> {
  const activeFile = resolveAnalyticsCacheFile(templateId);
  if (!activeFile) return [];
  const directory = activeFile.slice(0, -5);
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const versions = await Promise.all(files.filter((name) => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.json$/.test(name))
    .sort().reverse().map(async (name) => JSON.parse(await readFile(path.join(directory, name), "utf8")) as CohortAnalyticsL2Briefing));
  return versions.filter((version) => version.templateId === templateId && version.generatedAt !== activeDate);
}

function normalizeL2BriefingDisplay(briefing: CohortAnalyticsL2Briefing): CohortAnalyticsL2Briefing {
  return {
    ...briefing,
    executiveSummary: sanitizeAnalyticsProse(briefing.executiveSummary),
    commonWeaknesses: briefing.commonWeaknesses.map((w) => {
      const calibratedKey = calibratePhysicsCompetencyKey(w);
      return {
        ...w,
        competencyKey: calibratedKey,
        competencyLabel: PHYSICS_COMPETENCY_LABELS[calibratedKey] ?? w.competencyLabel,
        specificWeaknessTitle: sanitizeAnalyticsProse(w.specificWeaknessTitle),
        evidenceSummary: sanitizeAnalyticsProse(w.evidenceSummary),
        teachingPrescription: sanitizeAnalyticsProse(w.teachingPrescription)
      };
    }),
    subquestionInsights: briefing.subquestionInsights.map((sq) => {
      const cleanedBoard = sq.boardContrastLatex ? normalizeBoardContrastLatex(sq.boardContrastLatex) : "";
      const cleanedGuidance = sq.stepBottleneckGuidance ? sanitizeAnalyticsProse(sq.stepBottleneckGuidance) : "";
      return {
        ...sq,
        questionEssenceAndOptionMap: sanitizeAnalyticsProse(sq.questionEssenceAndOptionMap),
        ...(cleanedGuidance ? { stepBottleneckGuidance: cleanedGuidance } : { stepBottleneckGuidance: undefined }),
        ...(cleanedBoard ? { boardContrastLatex: cleanedBoard } : { boardContrastLatex: undefined }),
        clusterReviews: sq.clusterReviews.map((cr) => ({
          ...cr,
          shortErrorTag: sanitizeShortTagDisplay(cr.shortErrorTag),
          whyWrong: sanitizeAnalyticsProse(cr.whyWrong),
          howToLeadBack: sanitizeAnalyticsProse(cr.howToLeadBack)
        })),
        processReviews: (sq.processReviews ?? []).map((pr) => ({
          ...pr,
          whyWrong: sanitizeAnalyticsProse(pr.whyWrong),
          howToLeadBack: sanitizeAnalyticsProse(pr.howToLeadBack)
        }))
      };
    }),
    lectureScript: briefing.lectureScript.map((step) => ({
      ...step,
      segmentTitle: sanitizeAnalyticsProse(step.segmentTitle),
      dataEvidence: sanitizeAnalyticsProse(step.dataEvidence),
      boardAction: sanitizeAnalyticsProse(step.boardAction)
    })),
    variantExercises: briefing.variantExercises.map((ex) => ({
      ...ex,
      title: sanitizeAnalyticsProse(ex.title),
      targetedWeakness: sanitizeAnalyticsProse(ex.targetedWeakness),
      problemStatementLatex: sanitizeAnalyticsProse(ex.problemStatementLatex),
      referenceAnswerLatex: sanitizeAnalyticsProse(ex.referenceAnswerLatex),
      keyAnalysisLatex: sanitizeAnalyticsProse(ex.keyAnalysisLatex)
    })),
    ...(briefing.deepDiagnosis ? { deepDiagnosis: sanitizeDeepDiagnosisObject(briefing.deepDiagnosis) } : {})
  };
}

export async function listAnalyticsOverview(): Promise<CohortAnalyticsOverviewResponse> {
  const { revision, templates } = await listTemplatesForAnalytics();
  const pairs = await Promise.all(
    templates.map(async (template) => {
      const l1 = computeCohortAnalyticsL1(template, revision);
      const rawL2 = await readCachedL2Briefing(template.id);
      const l2 = rawL2 ? normalizeL2BriefingDisplay(rawL2) : null;
      const topWeakness = l2?.commonWeaknesses[0];
      const item: CohortAnalyticsOverviewItem = {
        templateId: template.id,
        title: template.title,
        questionType: l1.questionType,
        totalScore: template.rubric.totalScore,
        builtIn: template.builtIn,
        updatedAt: template.updatedAt,
        sampleCount: l1.sampleCount,
        meanScore: l1.sampleCount > 0 ? l1.meanScore : null,
        difficultyIndex: l1.sampleCount > 0 ? l1.difficultyIndex : null,
        discriminationIndex: l1.discriminationIndex,
        fullScoreRate: l1.sampleCount > 0 ? l1.fullScoreRate : null,
        zeroScoreRate: l1.sampleCount > 0 ? l1.zeroScoreRate : null,
        primaryBottleneckSummary: topWeakness
          ? `${topWeakness.specificWeaknessTitle}（${topWeakness.affectedStudentCount} 人受阻）`
          : l1.primaryBottleneckSummary,
        hasL2Briefing: Boolean(l2),
        l2GeneratedAt: l2?.generatedAt,
        l2ModelName: l2?.modelName
      };
      return { template, l1, l2, item };
    })
  );

  const cohorts = pairs
    .map((p) => p.item)
    .sort((a, b) => {
      if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
      const aHas = a.sampleCount > 0 ? 1 : 0;
      const bHas = b.sampleCount > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      if (b.sampleCount !== a.sampleCount) return b.sampleCount - a.sampleCount;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  // Aggregate Cross-Cohort Shared Problem-Processing Weaknesses across formal cohorts (sampleCount >= 10)
  const competencyAgg = new Map<PhysicsCompetencyKey, {
    totalAffected: number;
    cohorts: Map<string, { templateId: string; templateTitle: string; specificSummary: string; affectedCount: number }>;
  }>();

  for (const { template, l1, l2 } of pairs) {
    if (template.builtIn || l1.sampleCount < 10) continue;
    if (l2 && l2.commonWeaknesses.length > 0) {
      for (const cw of l2.commonWeaknesses) {
        if (cw.competencyKey === "exam_pacing_and_blank" && cw.affectedStudentCount < l1.sampleCount * 0.15) continue;
        let entry = competencyAgg.get(cw.competencyKey);
        if (!entry) {
          entry = { totalAffected: 0, cohorts: new Map() };
          competencyAgg.set(cw.competencyKey, entry);
        }
        const existing = entry.cohorts.get(template.id);
        if (!existing || cw.affectedStudentCount > existing.affectedCount) {
          entry.cohorts.set(template.id, {
            templateId: template.id,
            templateTitle: template.title,
            specificSummary: cw.specificWeaknessTitle,
            affectedCount: cw.affectedStudentCount
          });
        }
        entry.totalAffected += cw.affectedStudentCount;
      }
    } else {
      // Fallback to top non-blank deterministic L1 competency signals when L2 not yet generated
      for (const attr of l1.lossAttribution.filter((a) => a.category !== "blank_abandoned" && a.shareOfTotalLostPoints >= 0.16).slice(0, 2)) {
        let entry = competencyAgg.get(attr.competencyKey);
        if (!entry) {
          entry = { totalAffected: 0, cohorts: new Map() };
          competencyAgg.set(attr.competencyKey, entry);
        }
        if (!entry.cohorts.has(template.id)) {
          entry.cohorts.set(template.id, {
            templateId: template.id,
            templateTitle: template.title,
            specificSummary: attr.specificContextHint,
            affectedCount: attr.instanceCount
          });
          entry.totalAffected += attr.instanceCount;
        }
      }
    }
  }

  const crossCohortWeaknesses: CrossCohortWeaknessSummaryItem[] = [...competencyAgg.entries()]
    .map(([competencyKey, val]) => ({
      competencyKey,
      competencyLabel: PHYSICS_COMPETENCY_LABELS[competencyKey],
      cohortCount: val.cohorts.size,
      totalAffectedInstances: val.totalAffected,
      relatedCohorts: [...val.cohorts.values()].sort((a, b) => b.affectedCount - a.affectedCount)
    }))
    .filter((item) => item.cohortCount >= 1 && item.totalAffectedInstances >= 8)
    .sort((a, b) => (b.cohortCount !== a.cohortCount ? b.cohortCount - a.cohortCount : b.totalAffectedInstances - a.totalAffectedInstances))
    .slice(0, 4);

  return { cohorts, crossCohortWeaknesses };
}

export function buildContentFingerprint(
  l1: CohortAnalyticsL1Report,
  effectiveRecords: readonly AnalyticsTemplateRecordSnapshot[]
): string {
  const sortedEntries = [...effectiveRecords]
    .sort((a, b) => a.id.localeCompare(b.id) || a.result.id.localeCompare(b.result.id))
    .map((r) => [
      r.id,
      r.result.id,
      resolveEffectiveTotalScore(r),
      r.humanReview?.status ?? "unreviewed"
    ] as const);
  const shortHash = createHash("sha256")
    .update(JSON.stringify([l1.rubricVersion, sortedEntries]))
    .digest("hex")
    .slice(0, 16);
  return `v3:n=${l1.sampleCount}:rv=${l1.rubricVersion}:h=${shortHash}`;
}

export function extractMaterials(template: AnalyticsTemplateSnapshot): CohortAnalyticsPayload["materials"] {
  const resolved = resolveTemplateGradingText({
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: template.rubric
  });
  const diagramFileName = "question-diagram.png";
  const diagramDiskPath = resolveAssetPath(template.id, diagramFileName);
  const diagramAsset: SavedAsset | undefined = diagramDiskPath && existsSync(diagramDiskPath)
    ? {
        id: "question-diagram",
        fileName: diagramFileName,
        mimeType: "image/png",
        url: `/api/history-assets/${encodeURIComponent(template.id)}/${diagramFileName}`
      }
    : undefined;
  const structuredRubric = template.rubric.subquestions.map((sq) => ({
    subquestionId: sq.id,
    title: sq.title,
    maxScore: sq.maxScore,
    referenceAnswers: sq.finalAnswers.map((fa) => combineFinalAnswerExpression(fa.expression, fa.unit, { format: "latex" })),
    steps: sq.scorePoints.map((pt) => ({
      id: pt.id,
      title: normalizeStepTitleDisplay(pt.title),
      expected: pt.expected,
      score: pt.score
    }))
  }));
  return {
    questionText: resolved.questionText,
    hasDedicatedQuestionText: Boolean(resolved.questionText || template.imageStorageKind === "figures_only"),
    referenceText: resolved.referenceText,
    questionImages: template.questionImages ?? [],
    referenceImages: template.imageStorageKind === "figures_only" ? [] : (template.referenceImages ?? []),
    ...(diagramAsset ? { diagramAsset } : {}),
    ...(structuredRubric.length > 0 ? { structuredRubric } : {})
  };
}

function evidenceVersionFile(templateId: string, generatedAt: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(generatedAt)) return null;
  const activeFile = resolveAnalyticsCacheFile(templateId);
  return activeFile ? path.join(activeFile.slice(0, -5), `evidence-${generatedAt.replaceAll(":", "-")}.json`) : null;
}

function evidenceLatestFile(templateId: string): string | null {
  const activeFile = resolveAnalyticsCacheFile(templateId);
  return activeFile ? path.join(activeFile.slice(0, -5), "evidence-edition.json") : null;
}

async function saveEvidenceEdition(templateId: string, edition: CohortEvidenceEdition): Promise<void> {
  const latestFile = evidenceLatestFile(templateId);
  if (!latestFile) return;
  await mkdir(path.dirname(latestFile), { recursive: true });
  const serialized = JSON.stringify(edition, null, 2);
  const writeAtomically = async (target: string) => {
    const tmp = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, serialized, "utf8");
      await rename(tmp, target);
    } finally {
      await rm(tmp, { force: true });
    }
  };
  await writeAtomically(latestFile);
  const versioned = evidenceVersionFile(templateId, edition.generatedAt);
  if (versioned) await writeAtomically(versioned);
}

async function enrichEvidenceEdition(templateId: string, edition: CohortEvidenceEdition): Promise<CohortEvidenceEdition> {
  const findings: CohortEvidenceFinding[] = await Promise.all(
    edition.findings.map(async (finding) => {
      const examples: CohortEvidenceExample[] = await Promise.all(
        finding.examples.map(async (example) => {
          let width = example.width;
          let height = example.height;
          let layoutHint = example.layoutHint;
          if ((!width || !height || !layoutHint) && example.photoUrl?.startsWith("/api/history-assets/")) {
            const fileName = example.photoUrl.split("/").pop() ?? "";
            const diskPath = resolveAssetPath(templateId, decodeURIComponent(fileName));
            if (diskPath && existsSync(diskPath)) {
              try {
                const meta = await sharp(diskPath).metadata();
                if (meta.width && meta.height) {
                  width = meta.width;
                  height = meta.height;
                  layoutHint = meta.width / meta.height < 1.28 ? "portrait" : "landscape";
                }
              } catch {
                // Keep defaults if image metadata cannot be read
              }
            }
          }
          return {
            ...example,
            meaning: sanitizeAnalyticsProse(example.meaning),
            ...(example.tag ? { tag: sanitizeShortTagDisplay(example.tag) } : {}),
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
            ...(layoutHint ? { layoutHint } : {})
          };
        })
      );
      return {
        ...finding,
        title: sanitizeAnalyticsProse(finding.title),
        ...(finding.badgeText ? { badgeText: sanitizeShortTagDisplay(finding.badgeText) } : {}),
        observation: sanitizeAnalyticsProse(finding.observation),
        derivation: sanitizeAnalyticsProse(finding.derivation),
        classroomQuestion: sanitizeAnalyticsProse(finding.classroomQuestion),
        ...(finding.misconceptionMatrix?.length
          ? {
              misconceptionMatrix: finding.misconceptionMatrix.map((row) => ({
                answer: wrapUndelimitedLatexInProse(translateLeakedAnalyticsKeysAndEnums(row.answer.trim())),
                countText: sanitizeAnalyticsProse(row.countText),
                diagnosis: sanitizeAnalyticsProse(row.diagnosis)
              }))
            }
          : {}),
        examples
      };
    })
  );
  return {
    ...edition,
    scopeNote: sanitizeAnalyticsProse(edition.scopeNote),
    ...(edition.cohortBaselineNote ? { cohortBaselineNote: sanitizeAnalyticsProse(edition.cohortBaselineNote) } : {}),
    ...(edition.symbolGuards?.length
      ? { symbolGuards: edition.symbolGuards.map((g) => sanitizeAnalyticsProse(g)).filter(Boolean) }
      : {}),
    ...(edition.pacingPlan?.length
      ? {
          pacingPlan: edition.pacingPlan.map((step) => ({
            ...step,
            label: sanitizeAnalyticsProse(step.label)
          }))
        }
      : {}),
    ...(edition.mainlineCards?.length
      ? {
          mainlineCards: edition.mainlineCards.map((card) => ({
            ...card,
            title: sanitizeAnalyticsProse(card.title),
            summary: sanitizeAnalyticsProse(card.summary)
          }))
        }
      : {}),
    findings
  };
}

async function loadEvidenceEditionForVersion(
  templateId: string,
  targetGeneratedAt?: string
): Promise<CohortEvidenceEdition | undefined> {
  const readJson = async (file: string | null): Promise<CohortEvidenceEdition | undefined> => {
    if (!file) return undefined;
    try {
      const raw = await readFile(file, "utf8");
      const parsed = JSON.parse(raw) as CohortEvidenceEdition;
      if (!parsed || !Array.isArray(parsed.findings)) return undefined;
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  let found: CohortEvidenceEdition | undefined;
  if (targetGeneratedAt) {
    found = await readJson(evidenceVersionFile(templateId, targetGeneratedAt));
  }
  if (!found) {
    const latest = await readJson(evidenceLatestFile(templateId));
    if (latest && (!targetGeneratedAt || latest.generatedAt === targetGeneratedAt)) {
      found = latest;
    }
  }
  return found ? enrichEvidenceEdition(templateId, found) : undefined;
}

async function cropEvidenceSliceFromRecord(params: {
  templateId: string;
  sampleId: string;
  answerImageUrl: string;
  lineRegions: Record<string, [number, number, number, number]>;
  evidenceIds: string[];
}): Promise<{ photoUrl?: string; width?: number; height?: number; layoutHint?: "portrait" | "landscape" }> {
  const { templateId, sampleId, answerImageUrl, lineRegions, evidenceIds } = params;
  const sourceName = answerImageUrl.split("/").pop() ?? "";
  const sourcePath = resolveAssetPath(templateId, decodeURIComponent(sourceName));
  if (!sourcePath || !existsSync(sourcePath)) {
    return answerImageUrl ? { photoUrl: answerImageUrl } : {};
  }
  const boxes = evidenceIds
    .map((id) => lineRegions[id])
    .filter((box): box is [number, number, number, number] => Array.isArray(box) && box.length === 4);
  if (boxes.length === 0) {
    try {
      const meta = await sharp(sourcePath).metadata();
      const layoutHint = meta.width && meta.height ? (meta.width / meta.height < 1.28 ? "portrait" : "landscape") : undefined;
      return { photoUrl: answerImageUrl, width: meta.width, height: meta.height, layoutHint };
    } catch {
      return { photoUrl: answerImageUrl };
    }
  }
  try {
    const meta = await sharp(sourcePath).metadata();
    if (!meta.width || !meta.height) return { photoUrl: answerImageUrl };
    // lineRegions 统一采用原图像素坐标 [left, top, width, height]
    const leftMin = Math.min(...boxes.map((b) => b[0]));
    const topMin = Math.min(...boxes.map((b) => b[1]));
    const rightMax = Math.max(...boxes.map((b) => b[0] + b[2]));
    const bottomMax = Math.max(...boxes.map((b) => b[1] + b[3]));
    const boxW = Math.max(1, rightMax - leftMin);
    const boxH = Math.max(1, bottomMax - topMin);
    const padX = Math.max(18, Math.round(boxW * 0.08));
    const padY = Math.max(16, Math.round(boxH * 0.1));
    const left = Math.max(0, Math.floor(leftMin - padX));
    const top = Math.max(0, Math.floor(topMin - padY));
    const right = Math.min(meta.width, Math.ceil(rightMax + padX));
    const bottom = Math.min(meta.height, Math.ceil(bottomMax + padY));
    const width = Math.max(24, right - left);
    const height = Math.max(24, bottom - top);

    const slug = historyAnnotationDigest([sampleId, evidenceIds, left, top, width, height]).slice(0, 10);
    const sampleNum = sampleId.replace(/\D+/g, "") || "s";
    const fileName = `evidence-auto-${sampleNum}-${slug}.webp`;
    const outPath = resolveAssetPath(templateId, fileName);
    if (!outPath) return { photoUrl: answerImageUrl };
    if (!existsSync(outPath)) {
      await sharp(sourcePath).extract({ left, top, width, height }).webp({ quality: 88 }).toFile(outPath);
    }
    return {
      photoUrl: `/api/history-assets/${encodeURIComponent(templateId)}/${fileName}`,
      width,
      height,
      layoutHint: width / height < 1.28 ? "portrait" : "landscape"
    };
  } catch {
    return { photoUrl: answerImageUrl };
  }
}

const VISUAL_DHASH_MAX_HAMMING = 8;

export function computeDHashFromRawGray9x8(rawGray: Uint8Array): bigint {
  if (rawGray.length < 72) {
    throw new Error(`computeDHashFromRawGray9x8 expected at least 72 bytes, got ${rawGray.length}`);
  }
  let bits = 0n;
  let bitIdx = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = rawGray[y * 9 + x]!;
      const right = rawGray[y * 9 + x + 1]!;
      if (left > right) {
        bits |= 1n << bitIdx;
      }
      bitIdx++;
    }
  }
  return bits;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  let xor = a ^ b;
  let dist = 0;
  while (xor > 0n) {
    dist += Number(xor & 1n);
    xor >>= 1n;
  }
  return dist;
}

export function deduplicateVisualSamples<
  T extends Pick<AnalyticsEvidenceSample, "recordId" | "fullImageUrl">
>(
  samples: readonly T[],
  hashesByKey: ReadonlyMap<string, bigint>,
  maxHammingDistance = VISUAL_DHASH_MAX_HAMMING
): T[] {
  const kept: T[] = [];
  const keptHashes: bigint[] = [];
  for (const sample of samples) {
    const key = sample.fullImageUrl || sample.recordId;
    const hash = hashesByKey.get(key);
    if (hash !== undefined) {
      if (keptHashes.some((prev) => hammingDistance64(prev, hash) <= maxHammingDistance)) {
        continue;
      }
      keptHashes.push(hash);
    }
    kept.push(sample);
  }
  return kept;
}

function safeExtractAssetDiskName(url: string): string {
  const lastSegment = url.split("/").pop()?.split("?")[0] ?? "";
  if (!lastSegment) return "";
  try {
    return decodeURIComponent(lastSegment);
  } catch {
    return lastSegment;
  }
}

export async function deduplicateL1VisualSamples(
  templateId: string,
  report: CohortAnalyticsL1Report,
  records?: readonly AnalyticsTemplateRecordSnapshot[],
  maxHammingDistance = VISUAL_DHASH_MAX_HAMMING
): Promise<CohortAnalyticsL1Report> {
  const diskNameByRecordId = new Map<string, string>();
  for (const rec of records ?? []) {
    if (rec.answerImageDiskName) {
      diskNameByRecordId.set(rec.id, rec.answerImageDiskName);
    }
  }

  const candidateKeyToDiskPath = new Map<string, string>();
  for (const sq of report.subquestions) {
    const pools = [
      ...sq.topWrongClusters.flatMap((c) => c.samples),
      ...sq.wrongProcessClusters.flatMap((w) => w.samples),
      ...sq.exemplarSamples,
      ...(sq.solutionApproaches ?? []).flatMap((a) => a.samples)
    ];
    for (const sample of pools) {
      const key = sample.fullImageUrl || sample.recordId;
      if (candidateKeyToDiskPath.has(key)) continue;
      const diskName = diskNameByRecordId.get(sample.recordId) || safeExtractAssetDiskName(sample.fullImageUrl);
      if (!diskName) continue;
      const resolved = resolveAssetPath(templateId, diskName);
      if (resolved && existsSync(resolved)) {
        candidateKeyToDiskPath.set(key, resolved);
      }
    }
  }

  const hashesByKey = new Map<string, bigint>();
  if (candidateKeyToDiskPath.size > 0) {
    const pathHashCache = new Map<string, bigint | null>();
    await Promise.all(
      [...candidateKeyToDiskPath.entries()].map(async ([key, filePath]) => {
        if (pathHashCache.has(filePath)) {
          const cached = pathHashCache.get(filePath);
          if (cached !== null && cached !== undefined) hashesByKey.set(key, cached);
          return;
        }
        try {
          const { data } = await sharp(filePath)
            .grayscale()
            .resize(9, 8, { fit: "fill" })
            .raw()
            .toBuffer({ resolveWithObject: true });
          const hash = computeDHashFromRawGray9x8(data);
          pathHashCache.set(filePath, hash);
          hashesByKey.set(key, hash);
        } catch {
          pathHashCache.set(filePath, null);
        }
      })
    );
  }

  return {
    ...report,
    subquestions: report.subquestions.map((sq) => ({
      ...sq,
      topWrongClusters: sq.topWrongClusters.map((c) => ({
        ...c,
        samples: deduplicateVisualSamples(c.samples, hashesByKey, maxHammingDistance).slice(0, 3)
      })),
      wrongProcessClusters: sq.wrongProcessClusters.map((w) => ({
        ...w,
        samples: deduplicateVisualSamples(w.samples, hashesByKey, maxHammingDistance).slice(0, 2)
      })),
      exemplarSamples: deduplicateVisualSamples(sq.exemplarSamples, hashesByKey, maxHammingDistance).slice(0, 3),
      ...(sq.solutionApproaches
        ? {
            solutionApproaches: sq.solutionApproaches.map((a) => ({
              ...a,
              samples: deduplicateVisualSamples(a.samples, hashesByKey, maxHammingDistance).slice(0, 3)
            }))
          }
        : {})
    }))
  };
}

export interface TemplateAnalyticsPayloadOptions {
  briefingVersion?: string;
  batchIds?: string[];
  gapMinutes?: number;
}

export async function getTemplateAnalyticsPayload(
  templateId: string,
  options?: string | TemplateAnalyticsPayloadOptions
): Promise<CohortAnalyticsPayload | null> {
  const normalizedOpts: TemplateAnalyticsPayloadOptions =
    typeof options === "string" ? { briefingVersion: options } : (options ?? {});
  const snapshot = await getTemplateForAnalytics(templateId);
  if (!snapshot) return null;

  const customNames = await readBatchCustomNames(templateId);
  const { slicedTemplate, batchContext, isSubsetSlice } = sliceTemplateByBatchIds({
    template: snapshot.template,
    customNames,
    batchIds: normalizedOpts.batchIds,
    gapMinutes: normalizedOpts.gapMinutes
  });

  const effectiveRecords = selectEffectiveRecords(slicedTemplate);
  const sliceRevision = isSubsetSlice
    ? `${snapshot.revision}:batches=${batchContext.selectedBatchIds.join(",")}`
    : snapshot.revision;
  const rawL1 = computeCohortAnalyticsL1(slicedTemplate, sliceRevision);
  const l1 = await deduplicateL1VisualSamples(slicedTemplate.id, rawL1, slicedTemplate.records);
  const active = await readCachedL2Briefing(templateId);
  const previous = await readPreviousBriefings(templateId, active?.generatedAt);
  const briefingVersion = normalizedOpts.briefingVersion;
  const rawL2 = briefingVersion && briefingVersion !== active?.generatedAt
    ? previous.find((briefing) => briefing.generatedAt === briefingVersion)
    : active;
  if (briefingVersion && !rawL2) return null;
  const normalizedL2 = rawL2 ? normalizeL2BriefingDisplay(rawL2) : null;
  const l2: CohortAnalyticsL2Briefing | null =
    normalizedL2 && isSubsetSlice && normalizedL2.deepDiagnosis
      ? {
          ...normalizedL2,
          deepDiagnosis: projectDeepDiagnosisToSlice({
            deepDiagnosis: normalizedL2.deepDiagnosis,
            template: slicedTemplate,
            sliceL1: l1,
            sliceEffectiveRecords: effectiveRecords
          })
        }
      : normalizedL2;
  // 仅全年级视图挂载旧版 evidenceEdition；分班切片视图已由 deepDiagnosis 做确定性子集投影与重算
  const evidenceEdition = isSubsetSlice
    ? undefined
    : await loadEvidenceEditionForVersion(templateId, l2?.generatedAt);
  return {
    l1,
    l2,
    isL2Stale: l2 ? briefingIsStale(l2, l1, effectiveRecords) : false,
    ...(evidenceEdition ? { evidenceEdition } : {}),
    materials: extractMaterials(snapshot.template),
    batchSlice: batchContext,
    ...(previous.length ? { previousBriefings: previous.map((briefing) => ({
      briefing: normalizeL2BriefingDisplay(briefing), isStale: briefingIsStale(briefing, l1, effectiveRecords)
    })) } : {})
  };
}

function briefingIsStale(
  briefing: CohortAnalyticsL2Briefing,
  l1: CohortAnalyticsL1Report,
  effectiveRecords: readonly AnalyticsTemplateRecordSnapshot[]
): boolean {
  if (briefing.basedOnRevision.startsWith("v3:")) {
    return briefing.basedOnRevision !== buildContentFingerprint(l1, effectiveRecords);
  }
  if (briefing.basedOnRevision.startsWith("v2:n=")) {
    return briefing.basedOnRevision !== `v2:n=${l1.sampleCount}:rv=${l1.rubricVersion}:latest=${l1.timeSpan.latestAt ?? "none"}`;
  }
  return briefing.basedOnSampleCount !== l1.sampleCount;
}

const competencyEnumSchema = z.enum(PHYSICS_COMPETENCY_KEYS);

const l2GeneratedSchema = z.object({
  executiveSummary: z.string().trim().min(1),
  commonWeaknesses: z.array(z.object({
    competencyKey: competencyEnumSchema,
    specificWeaknessTitle: z.string().trim().min(1),
    evidenceSummary: z.string().trim().min(1),
    affectedStudentCount: z.number().int().nonnegative(),
    teachingPrescription: z.string().trim().min(1)
  })).min(1).max(5),
  subquestionInsights: z.array(z.object({
    subquestionId: z.string().trim().min(1),
    questionEssenceAndOptionMap: z.string().trim().min(1),
    stepBottleneckGuidance: z.string().trim().optional(),
    boardContrastLatex: z.string().trim().optional(),
    clusterReviews: z.array(z.object({
      clusterRank: z.number().int().min(1),
      observedExpression: z.string().trim().min(1),
      shortErrorTag: z.string().trim().min(1),
      whyWrong: z.string().trim().min(1),
      howToLeadBack: z.string().trim().min(1)
    })).max(6),
    processReviews: z.array(z.object({
      processRank: z.number().int().min(1),
      quoteLatex: z.string().trim().min(1),
      whyWrong: z.string().trim().min(1),
      howToLeadBack: z.string().trim().min(1)
    })).max(4)
  })).min(1),
  lectureScript: z.array(z.object({
    stepOrder: z.number().int().min(1),
    segmentTitle: z.string().trim().min(1),
    suggestedMinutes: z.number().min(0.5).max(30),
    priority: z.enum(["critical", "moderate", "brief"]),
    dataEvidence: z.string().trim().min(1),
    boardAction: z.string().trim().min(1)
  })).min(2).max(8),
  variantExercises: z.array(z.object({
    title: z.string().trim().min(1),
    targetedWeakness: z.string().trim().min(1),
    problemStatementLatex: z.string().trim().min(1),
    referenceAnswerLatex: z.string().trim().min(1),
    keyAnalysisLatex: z.string().trim().min(1)
  })).min(1).max(3)
});

const l2GeneratedJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["executiveSummary", "commonWeaknesses", "subquestionInsights", "lectureScript", "variantExercises"],
  properties: {
    executiveSummary: { type: "string" },
    commonWeaknesses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["competencyKey", "specificWeaknessTitle", "evidenceSummary", "affectedStudentCount", "teachingPrescription"],
        properties: {
          competencyKey: { type: "string", enum: [...PHYSICS_COMPETENCY_KEYS] },
          specificWeaknessTitle: { type: "string" },
          evidenceSummary: { type: "string" },
          affectedStudentCount: { type: "integer" },
          teachingPrescription: { type: "string" }
        }
      }
    },
    subquestionInsights: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "subquestionId",
          "questionEssenceAndOptionMap",
          "stepBottleneckGuidance",
          "boardContrastLatex",
          "clusterReviews",
          "processReviews"
        ],
        properties: {
          subquestionId: { type: "string" },
          questionEssenceAndOptionMap: { type: "string" },
          stepBottleneckGuidance: { type: "string" },
          boardContrastLatex: { type: "string" },
          clusterReviews: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["clusterRank", "observedExpression", "shortErrorTag", "whyWrong", "howToLeadBack"],
              properties: {
                clusterRank: { type: "integer" },
                observedExpression: { type: "string" },
                shortErrorTag: { type: "string" },
                whyWrong: { type: "string" },
                howToLeadBack: { type: "string" }
              }
            }
          },
          processReviews: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["processRank", "quoteLatex", "whyWrong", "howToLeadBack"],
              properties: {
                processRank: { type: "integer" },
                quoteLatex: { type: "string" },
                whyWrong: { type: "string" },
                howToLeadBack: { type: "string" }
              }
            }
          }
        }
      }
    },
    lectureScript: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["stepOrder", "segmentTitle", "suggestedMinutes", "priority", "dataEvidence", "boardAction"],
        properties: {
          stepOrder: { type: "integer" },
          segmentTitle: { type: "string" },
          suggestedMinutes: { type: "number" },
          priority: { type: "string", enum: ["critical", "moderate", "brief"] },
          dataEvidence: { type: "string" },
          boardAction: { type: "string" }
        }
      }
    },
    variantExercises: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "targetedWeakness", "problemStatementLatex", "referenceAnswerLatex", "keyAnalysisLatex"],
        properties: {
          title: { type: "string" },
          targetedWeakness: { type: "string" },
          problemStatementLatex: { type: "string" },
          referenceAnswerLatex: { type: "string" },
          keyAnalysisLatex: { type: "string" }
        }
      }
    }
  }
} as const;

export async function loadCohortPromptImages(
  template: AnalyticsTemplateSnapshot,
  visionSupported: boolean
): Promise<Array<{ mimeType: string; base64: string; label?: string }>> {
  if (!visionSupported) return [];
  if (template.imageStorageKind !== "figures_only") return [];
  const out: Array<{ mimeType: string; base64: string; label?: string }> = [];
  for (const [idx, asset] of (template.questionImages ?? []).slice(0, 2).entries()) {
    const diskName = asset.url.split("/").pop() ?? "";
    const diskPath = resolveAssetPath(template.id, diskName);
    if (!diskPath) continue;
    try {
      const buf = await readFile(diskPath);
      out.push({
        mimeType: asset.mimeType || "image/png",
        base64: buf.toString("base64"),
        label: `[题图 ${idx + 1}]`
      });
    } catch {
      // Ignore missing disk asset gracefully
    }
  }
  return out;
}

function buildCompactL2PromptDigest(
  template: AnalyticsTemplateSnapshot,
  l1: CohortAnalyticsL1Report
): string {
  const fmtPct = (rate: number) => `${(rate * 100).toFixed(1)}%`;
  const competencyMenu = PHYSICS_COMPETENCY_KEYS.map((k) => `${k}（${PHYSICS_COMPETENCY_LABELS[k]}）`);
  const resolved = resolveTemplateGradingText({
    questionText: template.questionText,
    referenceText: template.referenceText,
    rubric: template.rubric
  });
  const compactDigest = {
    题目名称: template.title,
    题型: l1.questionType === "small" ? "物理选择/实验/填空题" : "物理多问推导解答大题",
    题干文本: resolved.questionText || "(纯题图题目，见附带题图)",
    标准参考解析: resolved.referenceText,
    可选能力维枚举字典: competencyMenu,
    评分标准小问结构: template.rubric.subquestions.map((sq) => ({
      subquestionId: sq.id,
      小问标题: sq.title,
      小问满分: `${sq.maxScore}分`,
      参考答案: sq.finalAnswers.map((fa) => combineFinalAnswerExpression(fa.expression, fa.unit, { format: "latex" })),
      采分步骤: sq.scorePoints.map((pt) => ({
        步骤编号: pt.id,
        步骤标题: normalizeStepTitleDisplay(pt.title),
        步骤类型: pt.type,
        步骤分值: `${pt.score}分`,
        标准关系式: pt.expected,
        说明: pt.description
      }))
    })),
    全批锁定统计摘要: {
      全批有效份数: `${l1.sampleCount}人`,
      题目总分: `${l1.totalScore}分`,
      均分: `${l1.meanScore}分`,
      中位数: `${l1.medianScore}分`,
      标准差: l1.stdDev,
      全批得分率: fmtPct(l1.difficultyIndex),
      区分度: l1.discriminationIndex !== null ? l1.discriminationIndex.toFixed(2) : "样本不足免算",
      满分人数: `${l1.fullScoreCount}人（满分率 ${fmtPct(l1.fullScoreRate)}）`,
      零分人数: `${l1.zeroScoreCount}人（整卷未动笔空白 ${l1.pureBlankSheetCount} 人，动笔零分 ${l1.attemptedZeroScoreCount} 人）`,
      失分归因构成: l1.lossAttribution.map((item) => ({
        失分类型: item.label,
        对应能力维: PHYSICS_COMPETENCY_LABELS[item.competencyKey],
        失分人次: `${item.instanceCount}人次`,
        累计失分: `${item.pointsLost}分`,
        占总失分比例: fmtPct(item.shareOfTotalLostPoints),
        具体表现: item.specificContextHint
      }))
    },
    逐小问锁定统计明细: l1.subquestions.map((sq) => ({
      subquestionId: sq.subquestionId,
      小问标题: sq.title,
      小问满分: `${sq.maxScore}分`,
      有效参评人数: `${sq.evaluatedSampleCount}人`,
      ...(sq.evaluatedSampleCount < l1.sampleCount
        ? { 样本口径说明: `本空为题库拆空升级后统计，实际有效参评样本为 ${sq.evaluatedSampleCount} 人，引用人数与得分率时严禁除以全批 ${l1.sampleCount} 人！` }
        : {}),
      均分: `${sq.meanScore}分`,
      得分率: fmtPct(sq.scoreRate),
      本问满分人数: `${sq.fullSubqCount}人`,
      部分得分或中途受阻人数: `${sq.partialOrStalledCount}人`,
      本问零分人数: `${sq.zeroSubqCount}人`,
      答对人数: `${sq.statusCounts.correct}人`,
      答错人数: `${sq.statusCounts.incorrect}人`,
      未动笔空白人数: `${sq.pureBlankCount}人`,
      推导中途未结题人数: `${sq.attemptedMissingResultCount}人`,
      涂改犹疑答错人数: `${sq.alteredToWrongCount}人`,
      各解题步骤掌握情况: l1.questionType === "large"
        ? sq.points.map((pt) => ({
            步骤编号: pt.pointId,
            步骤标题: pt.title,
            步骤分值: `${pt.maxScore}分`,
            标准关系式: pt.expected,
            做对人数: `${pt.masteredCount}人`,
            做对率: fmtPct(pt.masteryRate),
            写错人数: `${pt.wroteWrongCount}人`,
            未写出人数: `${pt.omittedCount}人`,
            核心卡点标记: pt.isKeyBottleneck ? "是（本问核心卡点步骤）" : "否"
          }))
        : [],
      待剖析高频错答簇: sq.topWrongClusters.slice(0, 4).map((cl, idx) => ({
        clusterRank: idx + 1,
        典型错答: cl.displayExpression,
        错答人数: `${cl.count}人`,
        占本问错答比例: fmtPct(cl.shareOfWrong),
        占本问参评人数比例: fmtPct(cl.shareOfCohort),
        ...(cl.evidenceTag ? { 实测偏误定位: cl.evidenceTag } : {}),
        ...((cl.studentProcessTraces?.length ?? 0) > 0
          ? {
              代表学生真实作答过程: cl.studentProcessTraces!.slice(0, 2).map((tr) => ({
                匿名编号: tr.anonymousCode,
                ...(tr.matchedSteps.length > 0 ? { 已写对步骤: tr.matchedSteps } : {}),
                ...(tr.failedSteps.length > 0
                  ? {
                      错写或失分步骤: tr.failedSteps.map((fs) => ({
                        步骤: fs.pointTitle,
                        ...(fs.studentEquation ? { 卷面错式: fs.studentEquation } : {}),
                        错因记录: fs.diagnosis
                      }))
                    }
                  : {}),
                ...(tr.rawTranscriptSnippet ? { 卷面原始推导摘录: tr.rawTranscriptSnippet } : {}),
                ...(tr.finalAnswerNote ? { 判分补充: tr.finalAnswerNote } : {})
              }))
            }
          : {})
      })),
      待剖析高频错误过程方程: sq.wrongProcessClusters.slice(0, 3).map((wp, idx) => ({
        processRank: idx + 1,
        所属步骤: `${wp.pointId} ${wp.pointTitle}`,
        错误方程原迹: wp.quoteLatex,
        出现人数: `${wp.count}人`
      })),
      ...(sq.exemplarSamples.length > 0
        ? {
            正例与另解候选答卷: sq.exemplarSamples.slice(0, 2).map((sample) => {
              const rec = template.records.find((r) => r.id === sample.recordId);
              const sqRes = rec?.result.subquestions.find((s) => s.id === sq.subquestionId);
              const satisfiedQuotes = (sqRes?.decisions ?? [])
                .filter((d) => d.status === "satisfied" && d.evidenceQuote?.trim())
                .map((d) => extractSafeLatexProcessQuote(d.evidenceQuote!, 100))
                .filter(Boolean)
                .slice(0, 4);
              return {
                匿名编号: sample.anonymousCode,
                是否另解: Boolean(sample.isAlternativeMethod),
                本问得分: `${sample.subquestionScore}/${sample.subquestionMaxScore}分`,
                ...(satisfiedQuotes.length > 0 ? { 关键采分步骤实录: satisfiedQuotes } : {}),
                ...(sample.observedExpression ? { 代表作答: sample.observedExpression } : {})
              };
            })
          }
        : {})
    }))
  };

  return [
    "请结合上方附带的原题图片/参考解答图片（若有）与下方锁定统计数据，以资深高中物理备课组长身份输出深度学情分析 JSON。",
    "【硬性输出要求】：",
    "1. subquestionInsights 必须完整覆盖每一个小问（subquestionId 一一对应）：questionEssenceAndOptionMap 必须直接切入本题具体题干、实验装置或图像（严禁以“选择题。”、“非选择题。”等题型词开头；选择题逐项讲清 A/B/C/D 的物理意义与彼此逻辑关联，非选择题讲清本问推理链与隐含条件）；clusterReviews 必须对本问列出的前序高频错答簇（按 clusterRank 1, 2, 3...）逐条给出精准病因短签 shortErrorTag（6～14字纯中文，严禁用“多选漏选”“建模错误”等泛词）、whyWrong（当输入附带『代表学生真实作答过程』时，必须直接依据学生卷面错式、分步对错或原始推导摘录精确定位其从哪一步分岔、如何算出了该错答，严禁脱离学生实际写空话）和 howToLeadBack（课堂怎样结合本题条件、反例或最小步骤修改把学生引回正确物理思路）。若某小问无错答簇，clusterReviews 返回 []；无过程错式时 processReviews 返回 []；boardContrastLatex 仅写纯 LaTeX 公式（汉字务必包入 \\text{...}，多行用 \\\\[4pt] 连接，严禁外包 $$）。",
    "2. commonWeaknesses 提炼 2～4 条真正反映学生在『哪类物理问题处理方法上存在共性短板』的结论（严禁出现“物理建模与代数计算错误”之类大杂烩词条）。所有定量数据引用必须原汁原味使用自然中文（如“做对率 28.0%”、“写错 122 人”、“得分率 60.9%”），严禁夹杂任何英文键名或枚举标识符！中文句子中的所有物理符号、上下标、分式与根式必须用 $...$ 包裹（普通数值与单位除法如 0.40 m / 0.1 s 直接保留纯文本，切勿包入 $...$）。",
    "3. variantExercises 设计 2 道紧扣本题头号薄弱环节的 5 分钟当堂巩固变式题（targetedWeakness 必须写具体中文薄弱点描述，严禁填英文枚举键；若为选择题，各选项 A/B/C/D 务必独立换行排布）。",
    JSON.stringify(compactDigest, null, 2)
  ].join("\n\n");
}

async function buildAndSaveNormalizedL2Briefing(params: {
  template: AnalyticsTemplateSnapshot;
  l1: CohortAnalyticsL1Report;
  data: z.infer<typeof l2GeneratedSchema>;
  modelName: string;
  durationMs: number;
  usage?: CohortAnalyticsL2Briefing["usage"];
  annotationFingerprint?: string;
  annotationFindingIds?: string[];
  deepDiagnosis?: DeepCohortDiagnosisV3;
  archiveSource?: { generatedAt: string; basedOnRevision: string };
}): Promise<CohortAnalyticsPayload> {
  const { template, l1, data } = params;
  const effectiveRecords = selectEffectiveRecords(template);
  const briefing: CohortAnalyticsL2Briefing = {
    schemaVersion: params.deepDiagnosis ? 3 : 2,
    templateId: template.id,
    generatedAt: params.archiveSource?.generatedAt ?? new Date().toISOString(),
    basedOnSampleCount: l1.sampleCount,
    basedOnRevision: params.archiveSource?.basedOnRevision ?? buildContentFingerprint(l1, effectiveRecords),
    annotationFingerprint: params.annotationFingerprint,
    annotationFindingIds: params.annotationFindingIds,
    modelName: params.modelName,
    routeKey: "cohort_learning_analytics",
    durationMs: params.durationMs,
    usage: params.usage,
    executiveSummary: data.executiveSummary,
    commonWeaknesses: data.commonWeaknesses.map((w) => ({
      ...w,
      competencyLabel: PHYSICS_COMPETENCY_LABELS[w.competencyKey]
    })),
    subquestionInsights: data.subquestionInsights.map((sq) => ({
      subquestionId: sq.subquestionId,
      questionEssenceAndOptionMap: sq.questionEssenceAndOptionMap,
      ...(sq.stepBottleneckGuidance?.trim() ? { stepBottleneckGuidance: sq.stepBottleneckGuidance.trim() } : {}),
      ...(sq.boardContrastLatex?.trim() ? { boardContrastLatex: sq.boardContrastLatex.trim() } : {}),
      clusterReviews: sq.clusterReviews,
      processReviews: sq.processReviews
    })),
    lectureScript: [...data.lectureScript].sort((a, b) => a.stepOrder - b.stepOrder),
    variantExercises: data.variantExercises,
    ...(params.deepDiagnosis ? { deepDiagnosis: params.deepDiagnosis } : {})
  };

  const normalizedBriefing = normalizeL2BriefingDisplay(briefing);
  if (params.archiveSource) await archiveBriefing(normalizedBriefing);
  else await saveCachedL2Briefing(normalizedBriefing);
  return {
    l1,
    l2: normalizedBriefing,
    isL2Stale: false,
    materials: extractMaterials(template)
  };
}

export interface CohortAnalyticsL2PromptPacket {
  templateId: string;
  l1: CohortAnalyticsL1Report;
  systemPrompt: string;
  promptText: string;
  questionImagePaths: string[];
  schema: typeof l2GeneratedJsonSchema;
  basedOnRevision: string;
}

export async function prepareCohortAnalyticsL2Packet(
  templateId: string
): Promise<CohortAnalyticsL2PromptPacket> {
  const snapshot = await getTemplateForAnalytics(templateId);
  if (!snapshot) {
    throw new Error("找不到要分析的评分标准模板");
  }
  const rawL1 = computeCohortAnalyticsL1(snapshot.template, snapshot.revision);
  const l1 = await deduplicateL1VisualSamples(snapshot.template.id, rawL1, snapshot.template.records);
  if (l1.sampleCount === 0) {
    throw new Error("当前评分标准尚无有效批改记录，请先完成答卷批改后再生成学情教案");
  }
  const systemPrompt = getBuiltInSystemPrompt("cohort_learning_analytics", l1.questionType);
  const promptText = buildCompactL2PromptDigest(snapshot.template, l1);
  const questionImagePaths: string[] = [];
  if (snapshot.template.imageStorageKind === "figures_only") {
    for (const asset of (snapshot.template.questionImages ?? []).slice(0, 2)) {
      const diskName = asset.url.split("/").pop() ?? "";
      const diskPath = resolveAssetPath(snapshot.template.id, diskName);
      if (diskPath && existsSync(diskPath)) {
        questionImagePaths.push(diskPath);
      }
    }
  }
  return {
    templateId,
    l1,
    systemPrompt,
    promptText,
    questionImagePaths,
    schema: l2GeneratedJsonSchema,
    basedOnRevision: buildContentFingerprint(l1, selectEffectiveRecords(snapshot.template))
  };
}

export async function commitCohortAnalyticsL2Draft(params: {
  templateId: string;
  rawData: unknown;
  modelName: string;
  durationMs?: number;
  archiveSource?: { generatedAt: string; basedOnRevision: string };
}): Promise<CohortAnalyticsPayload> {
  const snapshot = await getTemplateForAnalytics(params.templateId);
  if (!snapshot) {
    throw new Error("找不到要分析的评分标准模板");
  }
  const rawL1 = computeCohortAnalyticsL1(snapshot.template, snapshot.revision);
  const l1 = await deduplicateL1VisualSamples(snapshot.template.id, rawL1, snapshot.template.records);
  if (l1.sampleCount === 0) {
    throw new Error("当前评分标准尚无有效批改记录，请先完成答卷批改后再生成学情教案");
  }
  const data = l2GeneratedSchema.parse(params.rawData);
  return buildAndSaveNormalizedL2Briefing({
    template: snapshot.template,
    l1,
    data,
    modelName: params.modelName,
    durationMs: params.durationMs ?? 0,
    archiveSource: params.archiveSource
  });
}

const currentPostGradingRuns = new Map<string, Promise<CohortAnalyticsPayload>>();

const annotatedEvidenceFindingSchema = z.object({
  id: z.string().trim().min(1),
  subquestionId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  count: z.number().int().nonnegative(),
  badgeText: z.string().trim().optional(),
  badgeTone: z.enum(["default", "warn", "critical"]).optional(),
  observation: z.string().trim().min(1),
  derivation: z.string().trim().min(1),
  classroomQuestion: z.string().trim().min(1),
  misconceptionMatrix: z.array(z.object({
    answer: z.string().trim().min(1),
    countText: z.string().trim().min(1),
    diagnosis: z.string().trim().min(1)
  })).max(5).optional(),
  examples: z.array(z.object({
    sampleId: z.string().trim().min(1),
    evidenceIds: z.array(z.string()).default([]),
    label: z.string().trim().min(1),
    quote: z.string().trim().min(1),
    meaning: z.string().trim().min(1),
    tag: z.string().trim().optional(),
    tagTone: z.enum(["err", "ok", "neutral"]).optional()
  })).max(3)
});

const annotatedEvidenceFindingJsonSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "subquestionId", "title", "count", "badgeText", "badgeTone", "observation", "derivation", "classroomQuestion", "misconceptionMatrix", "examples"],
    properties: {
      id: { type: "string" },
      subquestionId: { type: "string" },
      title: { type: "string" },
      count: { type: "integer" },
      badgeText: { type: "string" },
      badgeTone: { type: "string", enum: ["default", "warn", "critical"] },
      observation: { type: "string" },
      derivation: { type: "string" },
      classroomQuestion: { type: "string" },
      misconceptionMatrix: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["answer", "countText", "diagnosis"],
          properties: {
            answer: { type: "string" },
            countText: { type: "string" },
            diagnosis: { type: "string" }
          }
        }
      },
      examples: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sampleId", "evidenceIds", "label", "quote", "meaning", "tag", "tagTone"],
          properties: {
            sampleId: { type: "string" },
            evidenceIds: { type: "array", items: { type: "string" } },
            label: { type: "string" },
            quote: { type: "string" },
            meaning: { type: "string" },
            tag: { type: "string" },
            tagTone: { type: "string", enum: ["err", "ok", "neutral"] }
          }
        }
      }
    }
  }
} as const;

export function generateCohortAnalyticsL2(params: {
  config: ModelConfigInput;
  templateId: string;
  operationId: string;
  includeHistoryAnnotations?: boolean;
  useLegacyAnnotationPipeline?: boolean;
  authorizedPaidRetry?: boolean;
}): Promise<CohortAnalyticsPayload> {
  const useLegacy = params.useLegacyAnnotationPipeline ?? false;
  const pending = currentPostGradingRuns.get(params.templateId);
  if (pending) return pending;
  const running = generateCohortAnalyticsL2Internal(params, useLegacy).finally(() =>
    currentPostGradingRuns.delete(params.templateId)
  );
  currentPostGradingRuns.set(params.templateId, running);
  return running;
}

export function matchSubquestionIdForScriptStep(
  step: Pick<CohortAnalyticsL2Briefing["lectureScript"][number], "segmentTitle" | "dataEvidence" | "boardAction">,
  subquestions: ReadonlyArray<Pick<SubquestionDiagnostic, "subquestionId" | "title">>,
  fallbackIndex: number
): string {
  const haystack = `${step.segmentTitle} ${step.dataEvidence} ${step.boardAction}`;
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // 1. Exact or explicit subquestion reference in title/evidence (prefer longest/most specific title first)
  const orderedSubqs = [...subquestions].sort((a, b) => b.title.length - a.title.length);
  for (const sq of orderedSubqs) {
    const cleanTitle = sq.title.trim();
    if (cleanTitle.length >= 2 && haystack.includes(cleanTitle)) {
      return sq.subquestionId;
    }
    const idRaw = sq.subquestionId.trim();
    const idStripped = idRaw.replace(/^sub[_-]?/i, "");
    const parts = idStripped.split(/[_-]+/).filter(Boolean);
    if (parts.length === 2) {
      const [major, minor] = parts;
      const compoundRe = new RegExp(
        `(?:第\\s*[（(]?${escapeRegExp(major!)}[)）]?\\s*小?[问]?\\s*第\\s*${escapeRegExp(minor!)}\\s*空|[（(]\\s*${escapeRegExp(major!)}\\s*[)）]\\s*(?:[-—]|第\\s*${escapeRegExp(minor!)}\\s*空)|\\b${escapeRegExp(major!)}[_-]${escapeRegExp(minor!)}\\b)`
      );
      if (compoundRe.test(haystack)) {
        return sq.subquestionId;
      }
    } else if (idStripped) {
      const singleRe = new RegExp(
        `(?:第\\s*[（(]?${escapeRegExp(idStripped)}[)）]?\\s*小?[问空]|[（(]\\s*${escapeRegExp(idStripped)}\\s*[)）])`
      );
      if (singleRe.test(haystack)) {
        return sq.subquestionId;
      }
    }
  }

  return subquestions[fallbackIndex]?.subquestionId ?? subquestions[0]?.subquestionId ?? "1";
}

async function generateCohortAnalyticsL2Internal(params: {
  config: ModelConfigInput;
  templateId: string;
  operationId: string;
  authorizedPaidRetry?: boolean;
}, annotated: boolean): Promise<CohortAnalyticsPayload> {
  const snapshot = await getTemplateForAnalytics(params.templateId);
  if (!snapshot) {
    throw new Error("找不到要分析的评分标准模板");
  }
  const effectiveRecords = selectEffectiveRecords(snapshot.template);
  const rawL1 = computeCohortAnalyticsL1(snapshot.template, snapshot.revision);
  const l1 = await deduplicateL1VisualSamples(snapshot.template.id, rawL1, snapshot.template.records);
  if (l1.sampleCount === 0) {
    throw new Error("当前评分标准尚无有效批改记录，请先完成答卷批改后再生成学情教案");
  }

  if (annotated) {
    const route = resolvePostGradingRoute(params.config, "cohort_learning_analytics");
    const review = await generateHistorySynthesis({
      ...params,
      template: snapshot.template,
      effectiveRecords
    });
    const system = applyModelRouteSystemPrompt(
      getBuiltInSystemPrompt("cohort_learning_analytics", l1.questionType),
      params.config.modelRoutes?.cohort_learning_analytics
    );
    const images = await loadCohortPromptImages(snapshot.template, true);
    const prompt = [
      buildCompactL2PromptDigest(snapshot.template, l1),
      `下方是全班 ${l1.sampleCount} 份有效卷经过逐卷标注与错因聚类后提炼出的典型模式与代表原式。请严格遵循系统提示词规范，一次性生成完整讲评教案与逐问卷面实证卡片：`,
      "1. annotationFindingIds 必须准确填入你实际引用到的聚类编号（如 F01, F02...）。",
      "2. evidenceFindings 中的每条 example 必须逐字照抄下方聚类中存在的 sampleId 与 evidenceIds，以便后端自动精确裁剪对应手写原卷切片。",
      "3. 严禁虚构不存在的样本编号、人数或卷面算式。",
      JSON.stringify(review.data)
    ].join("\n\n");
    const fingerprint = historyAnnotationDigest([
      2, review.digest, buildContentFingerprint(l1, effectiveRecords), system, prompt,
      images.map((image) => historyAnnotationDigest(image.base64)), route.model, route.reasoningEffort
    ]);
    const cached = await readCachedL2Briefing(params.templateId);
    if (cached?.annotationFingerprint === fingerprint) {
      const cachedEvidence = await loadEvidenceEditionForVersion(params.templateId, cached.generatedAt);
      return {
        l1,
        l2: normalizeL2BriefingDisplay(cached),
        isL2Stale: false,
        materials: extractMaterials(snapshot.template),
        ...(cachedEvidence ? { evidenceEdition: cachedEvidence } : {})
      };
    }
    throwIfOperationCancelled(params.operationId);
    logProgress(params.operationId, "model", route.routeKey, `阶段 3/3 · 正在使用 ${route.model} 生成完整卷面证据讲评与微练`, {
      templateId: params.templateId, sampleCount: l1.sampleCount
    });
    const knownFindings = new Set(review.data.findings.map(({ id }) => id));
    const knownQuestions = new Set(snapshot.template.rubric.subquestions.map(({ id }) => id));
    const knownSampleIds = new Set(Object.keys(review.sampleRecords));
    const { data, durationMs } = await callStructured(route.config, {
      model: route.model,
      routeKey: route.routeKey,
      system,
      prompt,
      ...(images.length ? { images } : {}),
      schemaName: "cohort_learning_analytics_annotated",
      schema: {
        ...l2GeneratedJsonSchema,
        required: [...l2GeneratedJsonSchema.required, "annotationFindingIds", "symbolGuards", "evidenceFindings"],
        properties: {
          ...l2GeneratedJsonSchema.properties,
          annotationFindingIds: { type: "array", items: { type: "string" } },
          symbolGuards: { type: "array", items: { type: "string" } },
          evidenceFindings: annotatedEvidenceFindingJsonSchema
        }
      },
      validate: (raw) => {
        const result = l2GeneratedSchema.extend({
          annotationFindingIds: z.array(z.string()),
          symbolGuards: z.array(z.string()).max(6).default([]),
          evidenceFindings: z.array(annotatedEvidenceFindingSchema).max(12).default([])
        }).parse(raw);
        const returnedQuestions = new Set(result.subquestionInsights.map(({ subquestionId }) => subquestionId));
        if (result.subquestionInsights.length !== knownQuestions.size || [...knownQuestions].some((id) => !returnedQuestions.has(id))) {
          throw new Error("生成的讲评教案未覆盖完整小问");
        }
        if ((knownFindings.size > 0 && !result.annotationFindingIds.length) ||
            result.annotationFindingIds.some((id) => !knownFindings.has(id))) {
          throw new Error("讲评教案引用了不存在的错因聚类编号");
        }
        for (const finding of result.evidenceFindings) {
          if (!knownQuestions.has(finding.subquestionId)) {
            throw new Error(`卷面实证卡片 ${finding.id} 引用了不存在的小问编号 ${finding.subquestionId}`);
          }
          for (const ex of finding.examples) {
            if (!knownSampleIds.has(ex.sampleId)) {
              throw new Error(`卷面实证卡片 ${finding.id} 引用了不存在的样本编号 ${ex.sampleId}`);
            }
          }
        }
        return result;
      },
      reasoningEffort: route.reasoningEffort,
      singleHttpRequest: true,
      operationId: params.operationId
    });
    throwIfOperationCancelled(params.operationId);

    const payload = await buildAndSaveNormalizedL2Briefing({
      template: snapshot.template, l1, data, modelName: route.model, durationMs,
      usage: getOperationModelCalls(params.operationId).at(-1)?.details.usage,
      annotationFingerprint: fingerprint,
      annotationFindingIds: data.annotationFindingIds
    });

    if (data.evidenceFindings.length > 0 && payload.l2) {
      const subquestionById = new Map(l1.subquestions.map((sq) => [sq.subquestionId, sq]));
      const hydratedFindings: CohortEvidenceFinding[] = await Promise.all(
        data.evidenceFindings.map(async (item) => {
          const sqMeta = subquestionById.get(item.subquestionId);
          const denom = sqMeta && sqMeta.evaluatedSampleCount > 0
            ? sqMeta.evaluatedSampleCount
            : l1.sampleCount;
          const isSplitSubqDenom = Boolean(sqMeta && sqMeta.evaluatedSampleCount > 0 && sqMeta.evaluatedSampleCount < l1.sampleCount);
          const examples: CohortEvidenceExample[] = await Promise.all(
            item.examples.map(async (ex) => {
              const recInfo = review.sampleRecords[ex.sampleId];
              const cropMeta = recInfo
                ? await cropEvidenceSliceFromRecord({
                    templateId: snapshot.template.id,
                    sampleId: ex.sampleId,
                    answerImageUrl: recInfo.answerImageUrl,
                    lineRegions: recInfo.lineRegions,
                    evidenceIds: ex.evidenceIds
                  })
                : {};
              return {
                label: ex.label,
                quote: ex.quote,
                meaning: sanitizeAnalyticsProse(ex.meaning),
                ...(ex.tag ? { tag: sanitizeShortTagDisplay(ex.tag) } : {}),
                ...(ex.tagTone ? { tagTone: ex.tagTone } : {}),
                ...cropMeta
              };
            })
          );
          return {
            id: item.id,
            subquestionId: item.subquestionId,
            title: sanitizeAnalyticsProse(item.title),
            count: Math.min(item.count, denom),
            denominator: denom,
            denominatorLabel: isSplitSubqDenom
              ? `第(${item.subquestionId})问有效参评卷（${denom} 份）`
              : `全班有效卷（${denom} 份）`,
            ...(item.badgeText ? { badgeText: sanitizeShortTagDisplay(item.badgeText) } : {}),
            ...(item.badgeTone ? { badgeTone: item.badgeTone } : {}),
            observation: sanitizeAnalyticsProse(item.observation),
            derivation: sanitizeAnalyticsProse(item.derivation),
            classroomQuestion: sanitizeAnalyticsProse(item.classroomQuestion),
            ...(item.misconceptionMatrix?.length
              ? {
                  misconceptionMatrix: item.misconceptionMatrix.map((row) => ({
                    answer: wrapUndelimitedLatexInProse(translateLeakedAnalyticsKeysAndEnums(row.answer.trim())),
                    countText: sanitizeAnalyticsProse(row.countText),
                    diagnosis: sanitizeAnalyticsProse(row.diagnosis)
                  }))
                }
              : {}),
            examples
          };
        })
      );

      const scriptWithMatchedSubq = payload.l2.lectureScript.map((step, idx) => ({
        step,
        subquestionId: matchSubquestionIdForScriptStep(step, l1.subquestions, idx)
      }));

      const mainlineCards: CohortEvidenceMainlineCard[] = l1.subquestions.map((sq, idx) => {
        const insight = payload.l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);
        const firstFinding = hydratedFindings.find((f) => f.subquestionId === sq.subquestionId);
        const matchedStep = scriptWithMatchedSubq.find((entry) => entry.subquestionId === sq.subquestionId)?.step
          ?? payload.l2?.lectureScript[idx];
        const tone: "brief" | "critical" | "tiered" =
          sq.scoreRate < 0.2 ? "tiered" : sq.scoreRate < 0.45 ? "critical" : "brief";
        return {
          subquestionId: sq.subquestionId,
          subqLabel: `第(${sq.subquestionId})问 · ${tone === "critical" ? "核心卡点" : tone === "tiered" ? "分层抢分" : "快速清雷"}`,
          priorityLabel: matchedStep ? `约 ${matchedStep.suggestedMinutes} 分钟` : "重点讲评",
          priorityTone: tone,
          headlineMetric: `${sq.fullSubqCount}/${sq.evaluatedSampleCount || l1.sampleCount} 人满分`,
          metricSub: `得分率 ${(sq.scoreRate * 100).toFixed(1)}%`,
          title:
            firstFinding?.title
            || (insight?.stepBottleneckGuidance ? truncateMathSafeProse(insight.stepBottleneckGuidance, 26) : undefined)
            || `第(${sq.subquestionId})问核心步骤突破`,
          summary:
            (firstFinding?.observation ? truncateMathSafeProse(firstFinding.observation, 88) : undefined)
            || (insight?.stepBottleneckGuidance ? truncateMathSafeProse(insight.stepBottleneckGuidance, 88) : undefined)
            || `均分 ${sq.meanScore}/${sq.maxScore} 分，空白 ${sq.pureBlankCount} 人。`,
          footerText: `查看第(${sq.subquestionId})问实证切片`
        };
      });

      const pacingPlan: CohortEvidencePacingStep[] = scriptWithMatchedSubq.slice(0, 4).map(({ step, subquestionId }) => ({
        subquestionId,
        label: sanitizeAnalyticsProse(step.segmentTitle),
        minutes: step.suggestedMinutes,
        focus: step.priority === "critical"
      }));

      const cleanedSymbolGuards = data.symbolGuards.map((g) => sanitizeAnalyticsProse(g)).filter(Boolean);
      const evidenceEdition: CohortEvidenceEdition = await enrichEvidenceEdition(snapshot.template.id, {
        schemaVersion: 2,
        generatedAt: payload.l2.generatedAt,
        scopeNote: `全篇所有人数与达标率均以全班 ${l1.sampleCount} 份有效答卷为统一基准（拆空升级小问按该空实际参评样本数单独标注分母）。`,
        cohortBaselineNote: `全篇所有达标率均以全班 ${l1.sampleCount} 份有效答卷为基准（含未动笔空白卷），各小问与各步骤之间可直接横向对比。`,
        ...(cleanedSymbolGuards.length > 0 ? { symbolGuards: cleanedSymbolGuards } : {}),
        pacingPlan,
        mainlineCards,
        findings: hydratedFindings
      });

      await saveEvidenceEdition(snapshot.template.id, evidenceEdition);
      return { ...payload, evidenceEdition };
    }

    return payload;
  }

  const route = resolveModelRoute(params.config, "cohort_learning_analytics");
  const explicitMaxTokens = params.config.modelRoutes?.cohort_learning_analytics?.maxOutputTokens;
  const effectiveConfig: ModelConfigInput = explicitMaxTokens !== undefined || route.config.maxOutputTokens >= 32_768
    ? route.config
    : { ...route.config, maxOutputTokens: 32_768 };
  const effectiveEffort: TeacherReasoningEffort =
    params.config.modelRoutes?.cohort_learning_analytics?.reasoningEffort ?? "low";
  const routeOverridePrompt = params.config.modelRoutes?.cohort_learning_analytics?.systemPrompt?.trim() || undefined;
  const promptImages = await loadCohortPromptImages(
    snapshot.template,
    Boolean(effectiveConfig.visionModel?.trim())
  );

  throwIfOperationCancelled(params.operationId);
  const v3Result = await runDeepDiagnosisV3Engine({
    template: snapshot.template,
    l1,
    effectiveRecords,
    config: effectiveConfig,
    model: route.model,
    routeKey: "cohort_learning_analytics",
    reasoningEffort: effectiveEffort,
    operationId: params.operationId,
    ...(promptImages.length > 0 ? { images: promptImages } : {}),
    ...(routeOverridePrompt ? { systemPromptOverride: routeOverridePrompt } : {})
  });
  throwIfOperationCancelled(params.operationId);

  return buildAndSaveNormalizedL2Briefing({
    template: snapshot.template,
    l1,
    data: {
      executiveSummary: v3Result.legacyData.executiveSummary,
      commonWeaknesses: v3Result.legacyData.commonWeaknesses.map((w) => ({
        competencyKey: w.competencyKey,
        specificWeaknessTitle: w.specificWeaknessTitle,
        evidenceSummary: w.evidenceSummary,
        affectedStudentCount: w.affectedStudentCount,
        teachingPrescription: w.teachingPrescription
      })),
      subquestionInsights: v3Result.legacyData.subquestionInsights,
      lectureScript: v3Result.legacyData.lectureScript,
      variantExercises: v3Result.legacyData.variantExercises
    },
    modelName: route.model,
    durationMs: v3Result.durationMs,
    usage: v3Result.usage,
    deepDiagnosis: v3Result.deepDiagnosis
  });
}
