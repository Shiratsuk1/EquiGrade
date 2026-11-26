import {
  collectSupersededRecordIds as collectVersionChainSupersededRecordIds,
  hasConfirmedManualScoreOverride,
  resolveEffectiveTotalScore,
  selectEffectiveRecords
} from "../shared/recordVersionChain";
import { detectHighRiskDeductions } from "../shared/reviewSignals";
import type {
  GradingHistoryRecord,
  GradingTemplateSummary,
  QuestionType,
  Rubric
} from "../shared/types";
import type { HistoryScorePreset } from "./historyFilters";
import { teacherRecordStatus } from "./teacherWorkspace";

export interface HistoryStatsInputRow {
  record: GradingHistoryRecord;
  templateId: string;
  templateTitle: string;
  templateBuiltIn?: boolean;
  templateUpdatedAt?: string;
  rubric?: Rubric;
}

export interface HistoryTemplateCardItem {
  templateId: string;
  title: string;
  questionType: QuestionType;
  totalScore: number;
  builtIn: boolean;
  updatedAt: string;
  /** 该评分标准下的全部记录条数（含重评旧版与失败记录） */
  rawRecordCount: number;
  /** 有效参评样本数（剔除被重评替代的旧版本与批改失败记录，与学情分析口径一致） */
  sampleCount: number;
  /** 有效样本中待人工复核的份数 */
  pendingReviewCount: number;
  /** 有效样本平均分（无有效样本时为 null） */
  meanScore: number | null;
  /** 有效样本得分率 0~1（无有效样本时为 null） */
  scoreRate: number | null;
  /** 有效样本满分率 0~1（无有效样本时为 null） */
  fullScoreRate: number | null;
}

export interface HistoryProficiencyBandStat {
  band: "excellent" | "good" | "pass" | "weak";
  preset: Extract<HistoryScorePreset, "band_excellent" | "band_good" | "band_pass" | "band_weak">;
  label: string;
  shortLabel: string;
  rangeText: string;
  scoreRangeHint?: string;
  count: number;
  rate: number;
}

export interface HistoryCompactStats {
  mode: "single_template" | "all_templates";
  templateId?: string;
  templateTitle?: string;
  questionType?: QuestionType;
  totalScore: number | null;
  templateCount: number;
  rawRecordCount: number;
  sampleCount: number;
  supersededCount: number;
  failedCount: number;
  completedCount: number;
  pendingReviewCount: number;
  highRiskCount: number;
  /** 有效参评卷中采用教师已确认原生改分覆盖总分的份数 */
  manualScoreOverrideCount?: number;
  /** 单评分标准模式下的算术平均分 */
  meanScore: number | null;
  /** 单评分标准模式下的中位数得分 */
  medianScore: number | null;
  /** 单评分标准模式下的总体标准差 σ */
  stdDev: number | null;
  /** 单评分标准模式下的最低实得分 */
  minScore: number | null;
  /** 单评分标准模式下的最高实得分 */
  maxScoreObserved: number | null;
  /** 全批平均得分率（单题为 meanScore/totalScore，跨题为每份答卷归一化得分率均值） */
  scoreRate: number | null;
  /** 跨题模式下的归一化中位得分率 */
  medianScoreRate: number | null;
  /** 跨题模式下的归一化得分率标准差 */
  scoreRateStdDev: number | null;
  difficultyLabel: string | null;
  /** 单评分标准且样本 >= 10 时的 27% 高低分组区分度 D */
  discriminationIndex: number | null;
  discriminationTone: "good" | "ok" | "warn" | "muted";
  discriminationLabel: string;
  fullScoreCount: number;
  fullScoreRate: number;
  partialScoreCount: number;
  partialScoreRate: number;
  zeroScoreCount: number;
  zeroScoreRate: number;
  proficiencyBands: ReadonlyArray<HistoryProficiencyBandStat>;
}

function roundTo(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function formatHistoryPct(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

export function classifyDifficultyLabel(scoreRate: number): string {
  if (scoreRate < 0.35) return "高难综合";
  if (scoreRate < 0.55) return "中上难度";
  if (scoreRate < 0.75) return "适中梯度";
  return "基础巩固";
}

function buildDiscriminationDisplay(
  d: number | null,
  isSingleTemplate: boolean
): { tone: "good" | "ok" | "warn" | "muted"; label: string } {
  if (!isSingleTemplate) {
    return { tone: "muted", label: "选定单题后可查看试题区分度" };
  }
  if (d === null) {
    return { tone: "muted", label: "有效样本 < 10 份免算区分度" };
  }
  if (d >= 0.4) {
    return { tone: "good", label: `区分度 D = ${d.toFixed(2)}（优良 ≥ 0.40）` };
  }
  if (d >= 0.3) {
    return { tone: "good", label: `区分度 D = ${d.toFixed(2)}（良好）` };
  }
  if (d >= 0.2) {
    return { tone: "ok", label: `区分度 D = ${d.toFixed(2)}（尚可）` };
  }
  return { tone: "warn", label: `区分度 D = ${d.toFixed(2)}（偏弱）` };
}

/**
 * 收集已被同一评分标准下非失败新版重评记录（previousResultId）沿版本链取代的历史旧版 record.id 集合。
 */
export function collectSupersededRecordIds(rows: readonly HistoryStatsInputRow[]): Set<string> {
  const grouped = new Map<string, GradingHistoryRecord[]>();
  for (const row of rows) {
    let list = grouped.get(row.templateId);
    if (!list) {
      list = [];
      grouped.set(row.templateId, list);
    }
    list.push(row.record);
  }
  const supersededRecordIds = new Set<string>();
  for (const templateRecords of grouped.values()) {
    for (const id of collectVersionChainSupersededRecordIds(templateRecords)) {
      supersededRecordIds.add(id);
    }
  }
  return supersededRecordIds;
}

/**
 * 将机器复核原因清洗为教师一目了然的自然中文提示，杜绝外泄低置信度数值或内部枚举。
 */
export function humanizeTeacherPendingReason(reasons: readonly string[] | undefined): string {
  if (!reasons || reasons.length === 0) {
    return "关键作答待人工确认";
  }
  for (const raw of reasons) {
    const cleaned = raw
      .replace(/(?:置信度|confidence)\s*[:=：]?\s*0?\.\d+/gi, "")
      .replace(/首轮识别为[^，。；,;]*[，。；,;]?/g, "")
      .replace(/局部视觉复核确认[^，。；,;]*[，。；,;]?/g, "")
      .replace(/终审裁决\s*\([^)]*\)/g, "")
      .replace(/\b(?:incorrect|correct|missing|uncertain|needs_review|unreadable)\b/gi, "")
      .replace(/页面指纹\s*[a-z0-9:_-]+/gi, "")
      .replace(/\s{2,}/g, " ")
      .replace(/^[，。；,;\s·-]+|[，。；,;\s·-]+$/g, "")
      .trim();
    if (cleaned.length >= 3) {
      return cleaned.length > 34 ? `${cleaned.slice(0, 33)}…` : cleaned;
    }
  }
  return "局部字迹或判分边界待人工确认";
}

function resolveRowMaxScore(row: HistoryStatsInputRow, fallbackTotalScore?: number | null): number {
  if (row.record.result.maxScore > 0) return row.record.result.maxScore;
  if (fallbackTotalScore && fallbackTotalScore > 0) return fallbackTotalScore;
  return 0;
}

function filterActiveValidRows(rows: readonly HistoryStatsInputRow[]): {
  activeRows: HistoryStatsInputRow[];
  supersededCount: number;
  failedCount: number;
} {
  const grouped = new Map<string, HistoryStatsInputRow[]>();
  for (const row of rows) {
    let list = grouped.get(row.templateId);
    if (!list) {
      list = [];
      grouped.set(row.templateId, list);
    }
    list.push(row);
  }

  let supersededCount = 0;
  let failedCount = 0;
  const activeRows: HistoryStatsInputRow[] = [];

  for (const templateRows of grouped.values()) {
    const wrapped = templateRows.map((row) => ({
      id: row.record.id,
      createdAt: row.record.createdAt,
      sourceContext: row.record.sourceContext,
      humanReview: row.record.humanReview,
      result: row.record.result,
      row
    }));
    const selection = selectEffectiveRecords(wrapped);
    supersededCount += selection.supersededCount;
    failedCount += selection.failedCount;
    for (const item of selection.effectiveRecords) {
      activeRows.push(item.row);
    }
  }

  return { activeRows, supersededCount, failedCount };
}

function computeMedian(sortedAsc: readonly number[]): number {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  if (n % 2 === 1) return sortedAsc[(n - 1) / 2]!;
  return (sortedAsc[n / 2 - 1]! + sortedAsc[n / 2]!) / 2;
}

/**
 * 汇总构建批改记录顶部的评分标准导引卡片，排序与口径对齐学情分析模块。
 */
export function buildHistoryTemplateCards(
  rows: readonly HistoryStatsInputRow[],
  templates: readonly GradingTemplateSummary[] = []
): HistoryTemplateCardItem[] {
  const groupedRows = new Map<string, HistoryStatsInputRow[]>();
  for (const row of rows) {
    if (!row.templateId) continue;
    let bucket = groupedRows.get(row.templateId);
    if (!bucket) {
      bucket = [];
      groupedRows.set(row.templateId, bucket);
    }
    bucket.push(row);
  }

  const metaMap = new Map<string, {
    title: string;
    questionType: QuestionType;
    totalScore: number;
    builtIn: boolean;
    updatedAt: string;
  }>();

  for (const tpl of templates) {
    metaMap.set(tpl.id, {
      title: tpl.title || tpl.id,
      questionType: tpl.questionType ?? "large",
      totalScore: tpl.totalScore,
      builtIn: Boolean(tpl.builtIn),
      updatedAt: tpl.updatedAt
    });
  }

  for (const [templateId, tplRows] of groupedRows.entries()) {
    if (metaMap.has(templateId)) continue;
    const latest = tplRows[0]!;
    const rubric = latest.rubric ?? latest.record.rubricSnapshot;
    metaMap.set(templateId, {
      title: latest.templateTitle || rubric?.title || templateId,
      questionType: rubric?.questionType ?? "large",
      totalScore: rubric?.totalScore ?? latest.record.result.maxScore,
      builtIn: Boolean(latest.templateBuiltIn),
      updatedAt: latest.templateUpdatedAt || latest.record.createdAt
    });
  }

  const cards: HistoryTemplateCardItem[] = [];
  for (const [templateId, meta] of metaMap.entries()) {
    const tplRows = groupedRows.get(templateId) ?? [];
    const { activeRows } = filterActiveValidRows(tplRows);
    const n = activeRows.length;
    const totalScore = meta.totalScore > 0
      ? meta.totalScore
      : (activeRows[0]?.record.result.maxScore ?? 0);

    const rawMean = n > 0
      ? activeRows.reduce((acc, r) => acc + resolveEffectiveTotalScore(r.record), 0) / n
      : null;
    const meanScore = rawMean !== null ? roundTo(rawMean, 2) : null;
    const scoreRate = n > 0 && totalScore > 0 && rawMean !== null
      ? roundTo(clamp01(rawMean / totalScore), 4)
      : null;
    const fullCount = n > 0
      ? activeRows.filter((r) => {
          const maxS = resolveRowMaxScore(r, totalScore);
          return maxS > 0 && Math.abs(resolveEffectiveTotalScore(r.record) - maxS) < 1e-6;
        }).length
      : 0;
    const pendingReviewCount = activeRows.filter((r) => teacherRecordStatus(r.record) === "pending").length;

    cards.push({
      templateId,
      title: meta.title,
      questionType: meta.questionType,
      totalScore,
      builtIn: meta.builtIn,
      updatedAt: meta.updatedAt,
      rawRecordCount: tplRows.length,
      sampleCount: n,
      pendingReviewCount,
      meanScore,
      scoreRate,
      fullScoreRate: n > 0 ? roundTo(fullCount / n, 4) : null
    });
  }

  cards.sort((a, b) => {
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    const aHas = a.sampleCount > 0 || a.rawRecordCount > 0 ? 1 : 0;
    const bHas = b.sampleCount > 0 || b.rawRecordCount > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    if (b.sampleCount !== a.sampleCount) return b.sampleCount - a.sampleCount;
    if (b.rawRecordCount !== a.rawRecordCount) return b.rawRecordCount - a.rawRecordCount;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return cards;
}

/**
 * 区分主力考试批次与小样本/未批改模板，与学情分析顶部导引体验一致。
 */
export function selectDisplayedHistoryTemplateCards(
  cards: readonly HistoryTemplateCardItem[],
  selectedTemplateId: string,
  showAllTemplates: boolean
): {
  displayedCards: HistoryTemplateCardItem[];
  primaryCount: number;
  hiddenMinorCount: number;
} {
  const nonBuiltIn = cards.filter((c) => !c.builtIn || c.templateId === selectedTemplateId);
  const formalCohorts = nonBuiltIn.filter(
    (c) => c.sampleCount >= 10 || c.pendingReviewCount > 0 || c.templateId === selectedTemplateId
  );
  const withAnyRecords = nonBuiltIn.filter(
    (c) => c.rawRecordCount > 0 || c.templateId === selectedTemplateId
  );

  const primaryList = formalCohorts.length > 0
    ? formalCohorts
    : withAnyRecords.length > 0
      ? withAnyRecords
      : nonBuiltIn.length > 0
        ? nonBuiltIn
        : [...cards];

  const hiddenMinorCount = Math.max(0, cards.length - primaryList.length);
  return {
    displayedCards: showAllTemplates || hiddenMinorCount === 0 ? [...cards] : primaryList,
    primaryCount: primaryList.length,
    hiddenMinorCount
  };
}

/**
 * 计算精简版批改数据统计学指标：
 * - 单评分标准模式：输出真实均分、中位数、标准差 σ、极值、得分率、区分度 D 与四档分布；
 * - 跨评分标准模式：输出无量纲归一化平均/中位得分率、满分/扣分/零分比例与四档分布，杜绝异满分算术混算。
 */
export function computeHistoryCompactStats(
  rows: readonly HistoryStatsInputRow[],
  selectedCard?: Pick<HistoryTemplateCardItem, "templateId" | "title" | "questionType" | "totalScore"> | null
): HistoryCompactStats {
  const scopedRows = selectedCard
    ? rows.filter((r) => r.templateId === selectedCard.templateId)
    : rows;

  const { activeRows, supersededCount, failedCount } = filterActiveValidRows(scopedRows);
  const n = activeRows.length;

  const templateIds = new Set(activeRows.map((r) => r.templateId).filter(Boolean));
  const templateCount = selectedCard ? 1 : templateIds.size;
  const isSingleTemplate = Boolean(selectedCard);

  const pendingReviewCount = activeRows.filter((r) => teacherRecordStatus(r.record) === "pending").length;
  const completedCount = activeRows.filter((r) => teacherRecordStatus(r.record) === "completed").length;
  const highRiskCount = activeRows.filter((r) => {
    if (teacherRecordStatus(r.record) !== "pending") return false;
    const rubric = r.record.rubricSnapshot ?? r.rubric;
    return detectHighRiskDeductions(r.record.result, rubric, r.record.siteSubmission).isHighRisk;
  }).length;
  const manualScoreOverrideCount = activeRows.filter((r) => hasConfirmedManualScoreOverride(r.record)).length;

  const singleTotalScore = selectedCard
    ? (selectedCard.totalScore > 0 ? selectedCard.totalScore : (activeRows[0]?.record.result.maxScore ?? 0))
    : null;

  let meanScore: number | null = null;
  let medianScore: number | null = null;
  let stdDev: number | null = null;
  let minScore: number | null = null;
  let maxScoreObserved: number | null = null;
  let scoreRate: number | null = null;
  let medianScoreRate: number | null = null;
  let scoreRateStdDev: number | null = null;
  let discriminationIndex: number | null = null;

  let fullScoreCount = 0;
  let partialScoreCount = 0;
  let zeroScoreCount = 0;

  const normalizedRates: number[] = [];

  for (const row of activeRows) {
    const s = resolveEffectiveTotalScore(row.record);
    const maxS = resolveRowMaxScore(row, isSingleTemplate ? singleTotalScore : null);

    if (maxS > 0 && Math.abs(s - maxS) < 1e-6) {
      fullScoreCount += 1;
    } else if (s <= 0) {
      zeroScoreCount += 1;
    } else {
      partialScoreCount += 1;
    }

    if (maxS > 0) {
      normalizedRates.push(clamp01(s / maxS));
    }
  }

  if (isSingleTemplate && n > 0) {
    const scores = activeRows.map((r) => resolveEffectiveTotalScore(r.record));
    const sortedAsc = [...scores].sort((a, b) => a - b);
    const rawMean = scores.reduce((acc, v) => acc + v, 0) / n;
    const variance = scores.reduce((acc, v) => acc + ((v - rawMean) ** 2), 0) / n;
    meanScore = roundTo(rawMean, 2);
    medianScore = roundTo(computeMedian(sortedAsc), 2);
    stdDev = roundTo(Math.sqrt(variance), 2);
    minScore = sortedAsc[0]!;
    maxScoreObserved = sortedAsc[n - 1]!;

    if (singleTotalScore && singleTotalScore > 0) {
      scoreRate = roundTo(clamp01(rawMean / singleTotalScore), 4);
      const groupK = n >= 10 ? Math.max(2, Math.floor(n * 0.27)) : 0;
      if (groupK > 0) {
        const rankedDesc = [...activeRows].sort(
          (a, b) =>
            resolveEffectiveTotalScore(b.record) - resolveEffectiveTotalScore(a.record)
            || a.record.createdAt.localeCompare(b.record.createdAt)
        );
        const highMean = rankedDesc.slice(0, groupK).reduce((s, r) => s + resolveEffectiveTotalScore(r.record), 0) / groupK;
        const lowMean = rankedDesc.slice(n - groupK).reduce((s, r) => s + resolveEffectiveTotalScore(r.record), 0) / groupK;
        discriminationIndex = roundTo((highMean - lowMean) / singleTotalScore, 4);
      }
    }
  } else if (!isSingleTemplate && normalizedRates.length > 0) {
    const rn = normalizedRates.length;
    const sortedRatesAsc = [...normalizedRates].sort((a, b) => a - b);
    const meanR = normalizedRates.reduce((acc, v) => acc + v, 0) / rn;
    const varR = normalizedRates.reduce((acc, v) => acc + ((v - meanR) ** 2), 0) / rn;
    scoreRate = roundTo(clamp01(meanR), 4);
    medianScoreRate = roundTo(clamp01(computeMedian(sortedRatesAsc)), 4);
    scoreRateStdDev = roundTo(Math.sqrt(varR), 4);
  }

  const rateDenom = normalizedRates.length;
  const countInBand = (pred: (r: number) => boolean) => normalizedRates.filter(pred).length;
  const excellentCount = countInBand((r) => r >= 0.85 - 1e-6);
  const goodCount = countInBand((r) => r >= 0.7 - 1e-6 && r < 0.85 - 1e-6);
  const passCount = countInBand((r) => r >= 0.6 - 1e-6 && r < 0.7 - 1e-6);
  const weakCount = countInBand((r) => r < 0.6 - 1e-6);

  const buildBandScoreHint = (minRatio: number, maxRatio: number | null): string | undefined => {
    if (!isSingleTemplate || !singleTotalScore || singleTotalScore <= 0) return undefined;
    const lo = roundTo(singleTotalScore * minRatio, 1);
    if (maxRatio === null) {
      return `本题 ≥ ${lo} 分`;
    }
    const hi = roundTo(Math.max(lo, singleTotalScore * maxRatio - 0.1), 1);
    if (minRatio <= 0) {
      return `本题 < ${roundTo(singleTotalScore * maxRatio, 1)} 分`;
    }
    return `本题约 ${lo} ~ ${hi} 分`;
  };

  const proficiencyBands: ReadonlyArray<HistoryProficiencyBandStat> = [
    {
      band: "excellent",
      preset: "band_excellent",
      label: "优秀档",
      shortLabel: "优",
      rangeText: "≥85%",
      scoreRangeHint: buildBandScoreHint(0.85, null),
      count: excellentCount,
      rate: rateDenom > 0 ? roundTo(excellentCount / rateDenom, 4) : 0
    },
    {
      band: "good",
      preset: "band_good",
      label: "良好档",
      shortLabel: "良",
      rangeText: "70%–84.9%",
      scoreRangeHint: buildBandScoreHint(0.7, 0.85),
      count: goodCount,
      rate: rateDenom > 0 ? roundTo(goodCount / rateDenom, 4) : 0
    },
    {
      band: "pass",
      preset: "band_pass",
      label: "及格档",
      shortLabel: "及",
      rangeText: "60%–69.9%",
      scoreRangeHint: buildBandScoreHint(0.6, 0.7),
      count: passCount,
      rate: rateDenom > 0 ? roundTo(passCount / rateDenom, 4) : 0
    },
    {
      band: "weak",
      preset: "band_weak",
      label: "待强化档",
      shortLabel: "弱",
      rangeText: "<60%",
      scoreRangeHint: buildBandScoreHint(0, 0.6),
      count: weakCount,
      rate: rateDenom > 0 ? roundTo(weakCount / rateDenom, 4) : 0
    }
  ];

  const discDisplay = buildDiscriminationDisplay(discriminationIndex, isSingleTemplate);

  return {
    mode: isSingleTemplate ? "single_template" : "all_templates",
    templateId: selectedCard?.templateId,
    templateTitle: selectedCard?.title,
    questionType: selectedCard?.questionType,
    totalScore: singleTotalScore,
    templateCount,
    rawRecordCount: scopedRows.length,
    sampleCount: n,
    supersededCount,
    failedCount,
    completedCount,
    pendingReviewCount,
    highRiskCount,
    manualScoreOverrideCount,
    meanScore,
    medianScore,
    stdDev,
    minScore,
    maxScoreObserved,
    scoreRate,
    medianScoreRate,
    scoreRateStdDev,
    difficultyLabel: scoreRate !== null ? classifyDifficultyLabel(scoreRate) : null,
    discriminationIndex,
    discriminationTone: discDisplay.tone,
    discriminationLabel: discDisplay.label,
    fullScoreCount,
    fullScoreRate: n > 0 ? roundTo(fullScoreCount / n, 4) : 0,
    partialScoreCount,
    partialScoreRate: n > 0 ? roundTo(partialScoreCount / n, 4) : 0,
    zeroScoreCount,
    zeroScoreRate: n > 0 ? roundTo(zeroScoreCount / n, 4) : 0,
    proficiencyBands
  };
}
