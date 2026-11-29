import { createHash } from "node:crypto";
import { selectEffectiveRecords } from "../../shared/recordVersionChain.js";
import {
  DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS,
  WRONG_ANSWER_CATEGORY_LABELS,
  type AnalyticsEvidenceSample,
  type CohortAnalyticsL1Report,
  type CohortAnalyticsL2Briefing
} from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import { computeCohortAnalyticsL1, sliceTemplateByBatchIds } from "../learningAnalytics.js";
import {
  defaultReportImageResolver,
  escapeHtml,
  escapeJsonForHtmlScript,
  formatCleanPointTitle,
  formatCleanSubquestionTitle,
  formatPercent,
  formatReportDate,
  formatScoreNumber,
  renderEvidenceOverlaySvg,
  renderOfflineMathHtml,
  reportCoverCrestHtml,
  resolveSubquestionEvidenceBox,
  sanitizeReportProse,
  type EvidenceBoxAnnotation,
  type NormalizedEvidenceBox,
  type ReportImageResolver
} from "./reportCommon.js";

export interface ClassMisconceptionDeckOptions {
  institutionName?: string;
  className?: string;
  deckTitle?: string;
  /** 可选传入平行班 / 时间批次 ID 列表，仅导出选定批次的匿名投屏包 */
  batchIds?: string[];
  /** 可选传入自定义批次名称映射 */
  customBatchNames?: Readonly<Record<string, string>>;
  /** 最多生成的错题聚焦幻灯片数（不含封面与收束页），默认 10 */
  maxFocusSlides?: number;
  generatedDate?: string;
  /** 可选传入已生成的 L2 教案以增强错因剖析与当堂变式题 */
  l2Briefing?: CohortAnalyticsL2Briefing | null;
  imageResolver?: ReportImageResolver;
}

export interface DeckEvidenceCard {
  anonymousCode: string;
  subquestionScore: number;
  subquestionMaxScore: number;
  totalScore: number;
  totalMaxScore: number;
  observedExpression?: string;
  imageSrc?: string;
  imageMissing: boolean;
  /** 仅当使用整卷图且有归一化框时绘制矢量红框/绿框 */
  overlayBox?: NormalizedEvidenceBox;
  tone: "loss" | "awarded";
  caption: string;
  /** 满分巧解或解法路径中文标签 */
  approachTag?: string;
  /** 解法亮点或错因一句话点破 */
  highlightNote?: string;
}

export interface DeckPointMasteryRow {
  subquestionBadge: string;
  pointTitle: string;
  maxScore: number;
  masteryRate: number;
  masteredCount: number;
  evaluatedCount: number;
  lossCount: number;
  isKeyBottleneck: boolean;
}

export interface DeckFocusSlide {
  slideId: string;
  kind: "misconception" | "exemplar" | "contrast";
  eyebrow: string;
  title: string;
  subquestionBadge: string;
  subquestionTitle: string;
  referenceAnswer?: string;
  /** 得分点达成率（0..1） */
  masteryRate: number;
  masteryLabel: string;
  affectedCount: number;
  evaluatedCount: number;
  typicalWrongExpression?: string;
  errorDiagnosis: string;
  teachingBridge: string;
  evidenceCards: DeckEvidenceCard[];
  /** 左右正反对比页专用字段：左侧错例卡 + 右侧满分巧解卡 */
  contrastLeftCard?: DeckEvidenceCard;
  contrastRightCard?: DeckEvidenceCard;
}

export interface DeckVariantExerciseCard {
  title: string;
  targetedWeakness: string;
  problemStatement: string;
  referenceAnswer: string;
  keyAnalysis: string;
}

export interface ClassMisconceptionDeckModel {
  templateId: string;
  institutionName: string;
  className: string;
  batchScopeLabel?: string;
  deckTitle: string;
  generatedDate: string;
  sampleCount: number;
  totalScore: number;
  meanScore: number;
  medianScore: number;
  difficultyIndex: number;
  fullScoreCount: number;
  fullScoreRate: number;
  primaryBottleneckSummary: string;
  topBottleneckPoints: DeckPointMasteryRow[];
  focusSlides: DeckFocusSlide[];
  variantExercises: DeckVariantExerciseCard[];
}

const DEFAULT_DECK_INSTITUTION = "衡准 · 课堂匿名错题讲评台";

/**
 * 构造批次 PII 黑名单令牌：收集每条记录的 studentId 与 fileName（去扩展名后拆段），
 * 防止在任何展示文案、评语摘录或诊断文本中意外泄漏学生真实姓名、学号或考号。
 */
function buildBatchPiiBlacklist(records: readonly AnalyticsTemplateRecordSnapshot[]): string[] {
  const tokens = new Set<string>();
  const genericIgnore = new Set([
    "样本", "答卷", "学生", "手动上传", "网页答卷", "测试", "image", "img", "scan", "sheet", "page", "answer", "photo"
  ]);

  const addCandidate = (raw: string | undefined) => {
    if (!raw) return;
    const stripped = raw
      .replace(/\.(?:png|jpe?g|webp|bmp|pdf|gif)$/i, "")
      .trim();
    if (!stripped) return;
    if (stripped.length >= 2 && !genericIgnore.has(stripped.toLowerCase()) && !/^样本\s*#?\d+$/.test(stripped)) {
      tokens.add(stripped);
    }
    const parts = stripped.split(/[\s_\-—/\\|,:：()（）[\]【】]+/);
    for (const part of parts) {
      const p = part.trim();
      if (!p || genericIgnore.has(p.toLowerCase())) continue;
      // 仅收集疑似姓名（>=2 中文）或疑似学号/考号（>=4 位数字或字母数字组合）
      if (/^[\u4e00-\u9fa5]{2,8}$/.test(p) || /^(?=.*\d)[A-Za-z0-9]{4,}$/.test(p)) {
        tokens.add(p);
      }
    }
  };

  for (const rec of records) {
    addCandidate(rec.result.studentId);
    addCandidate(rec.result.fileName);
    addCandidate(rec.sourceContext?.pageKey);
  }

  return [...tokens].sort((a, b) => b.length - a.length);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scrubPiiText(raw: string | undefined | null, piiTokens: readonly string[]): string {
  let out = sanitizeReportProse(raw);
  if (!out) return "";
  for (const token of piiTokens) {
    if (!token) continue;
    const re = new RegExp(escapeRegExp(token), "gi");
    out = out.replace(re, "某匿名样本");
  }
  return out;
}

async function resolveDeckEvidenceCard(params: {
  templateId: string;
  sample: AnalyticsEvidenceSample;
  recordMap: ReadonlyMap<string, AnalyticsTemplateRecordSnapshot>;
  subquestionId: string;
  tone: "loss" | "awarded";
  caption: string;
  approachTag?: string;
  highlightNote?: string;
  piiTokens: readonly string[];
  resolver: ReportImageResolver;
}): Promise<DeckEvidenceCard> {
  const { templateId, sample, recordMap, subquestionId, tone, caption, approachTag, highlightNote, piiTokens, resolver } = params;
  const rec = recordMap.get(sample.recordId) ?? recordMap.get(sample.resultId);
  let imageSrc: string | undefined;
  let imageMissing = true;
  let overlayBox: NormalizedEvidenceBox | undefined;

  if (rec) {
    const resolvedBox = resolveSubquestionEvidenceBox(rec, subquestionId);
    const cropAsset = (sample.cropImageUrl || resolvedBox.cropArtifactFileName)
      ? await resolver({
          templateId,
          record: rec,
          preferredArtifactFileName: resolvedBox.cropArtifactFileName,
          cropImageUrl: sample.cropImageUrl
        })
      : undefined;

    if (cropAsset && !cropAsset.missing && (cropAsset.dataUri || cropAsset.fallbackUrl)) {
      imageSrc = cropAsset.dataUri ?? cropAsset.fallbackUrl;
      imageMissing = false;
      // 局部切片图已直接裁出该小问区域，不再叠整卷坐标框
      overlayBox = undefined;
    } else {
      const fullAsset = await resolver({ templateId, record: rec });
      imageSrc = fullAsset.dataUri ?? fullAsset.fallbackUrl;
      imageMissing = fullAsset.missing;
      overlayBox = sample.focusBoxNormalized ?? resolvedBox.box;
    }
  }

  const safeAnonCode = /^样本\s*#\d+$/.test(sample.anonymousCode.trim())
    ? sample.anonymousCode.trim()
    : "样本 #001";

  return {
    anonymousCode: safeAnonCode,
    subquestionScore: sample.subquestionScore,
    subquestionMaxScore: sample.subquestionMaxScore,
    totalScore: sample.totalScore,
    totalMaxScore: sample.totalMaxScore,
    ...(sample.observedExpression?.trim()
      ? { observedExpression: scrubPiiText(sample.observedExpression, piiTokens) }
      : {}),
    imageSrc,
    imageMissing,
    overlayBox,
    tone,
    caption: scrubPiiText(caption, piiTokens),
    ...(approachTag?.trim() ? { approachTag: scrubPiiText(approachTag, piiTokens) } : {}),
    ...(highlightNote?.trim() ? { highlightNote: scrubPiiText(highlightNote, piiTokens) } : {})
  };
}

/**
 * 构建班级典型错题匿名原图讲评投屏包数据模型（严格零学生 PII）。
 */
export async function buildClassMisconceptionDeckModel(
  rawTemplate: AnalyticsTemplateSnapshot,
  options: ClassMisconceptionDeckOptions = {}
): Promise<ClassMisconceptionDeckModel> {
  const { slicedTemplate: template, batchContext, isSubsetSlice } = sliceTemplateByBatchIds({
    template: rawTemplate,
    customNames: options.customBatchNames,
    batchIds: options.batchIds
  });
  const institutionName = options.institutionName?.trim() || DEFAULT_DECK_INSTITUTION;
  const inferredBatchName = isSubsetSlice ? batchContext.activeScopeLabel.replace(/（\d+\s*份）$/, "") : "";
  const className = options.className?.trim() || inferredBatchName;
  const batchScopeLabel = batchContext.batches.length > 0 ? batchContext.activeScopeLabel : undefined;
  const deckTitle = options.deckTitle?.trim() || `${template.title || "学科综合题"} · 班级典型错题匿名讲评`;
  const maxFocusSlides = Math.max(1, Math.min(20, options.maxFocusSlides ?? 10));
  const generatedDate = formatReportDate(options.generatedDate);
  const resolver = options.imageResolver ?? defaultReportImageResolver;
  const l2 = options.l2Briefing ?? null;

  const revisionDigest = createHash("sha256")
    .update(template.updatedAt)
    .update("|")
    .update((options.batchIds ?? []).join(","))
    .update("|")
    .update(String(template.records.length))
    .update("|")
    .update(
      template.records
        .map((r) => `${r.id}:${r.result.id}:${r.result.score}:${r.result.status}:${r.humanReview?.status ?? ""}:${r.humanReview?.suggestedScore ?? ""}`)
        .join(",")
    )
    .digest("hex")
    .slice(0, 16);
  const l1: CohortAnalyticsL1Report = computeCohortAnalyticsL1(template, `deck-${revisionDigest}`);
  const { effectiveRecords } = selectEffectiveRecords(template.records);
  const piiTokens = buildBatchPiiBlacklist(rawTemplate.records);

  const recordMap = new Map<string, AnalyticsTemplateRecordSnapshot>();
  for (const rec of effectiveRecords) {
    recordMap.set(rec.id, rec);
    recordMap.set(rec.result.id, rec);
  }

  // 1. 聚合全班 Top 失分评分点（按达成率升序、失分人数降序）
  const allPointRows: DeckPointMasteryRow[] = [];
  l1.subquestions.forEach((sq, sqIdx) => {
    const heading = formatCleanSubquestionTitle(sq.title, sqIdx);
    const evalCount = sq.evaluatedSampleCount || l1.sampleCount;
    if (sq.points.length > 0) {
      sq.points.forEach((pt, pIdx) => {
        allPointRows.push({
          subquestionBadge: heading.badge,
          pointTitle: formatCleanPointTitle(pt.title, pIdx),
          maxScore: pt.maxScore,
          masteryRate: pt.masteryRate,
          masteredCount: pt.masteredCount,
          evaluatedCount: evalCount,
          lossCount: Math.max(0, evalCount - pt.masteredCount),
          isKeyBottleneck: pt.isKeyBottleneck
        });
      });
    } else {
      allPointRows.push({
        subquestionBadge: heading.badge,
        pointTitle: heading.title,
        maxScore: sq.maxScore,
        masteryRate: sq.scoreRate,
        masteredCount: sq.fullSubqCount,
        evaluatedCount: evalCount,
        lossCount: Math.max(0, evalCount - sq.fullSubqCount),
        isKeyBottleneck: sq.scoreRate < 0.6
      });
    }
  });

  const topBottleneckPoints = [...allPointRows]
    .sort((a, b) => {
      if (a.masteryRate !== b.masteryRate) return a.masteryRate - b.masteryRate;
      return b.lossCount - a.lossCount;
    })
    .slice(0, 8);

  // 2. 构建错题聚焦幻灯片（按失分严重度排序）
  interface SlideCandidate {
    priorityScore: number;
    build: () => Promise<DeckFocusSlide>;
  }
  const candidates: SlideCandidate[] = [];

  l1.subquestions.forEach((sq, sqIdx) => {
    const heading = formatCleanSubquestionTitle(sq.title, sqIdx);
    const evalCount = Math.max(1, sq.evaluatedSampleCount || l1.sampleCount);
    const sqInsight = l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);
    const referenceAnswer = sq.referenceAnswers.join(" / ") || undefined;

    // 2a. 按高频典型错答聚类建页
    sq.topWrongClusters.slice(0, 3).forEach((cluster, cIdx) => {
      const review = sqInsight?.clusterReviews.find((r) => r.clusterRank === cIdx + 1);
      const shortTag = review?.shortErrorTag
        ? scrubPiiText(review.shortErrorTag, piiTokens)
        : scrubPiiText(cluster.evidenceTag || WRONG_ANSWER_CATEGORY_LABELS[cluster.category], piiTokens);
      const errorDiagnosis = review?.whyWrong
        ? scrubPiiText(review.whyWrong, piiTokens)
        : `本问共有 ${cluster.count} 份匿名样本出现该典型偏差（占错答 ${formatPercent(cluster.shareOfWrong)}），属于「${WRONG_ANSWER_CATEGORY_LABELS[cluster.category]}」。`;
      const teachingBridge = review?.howToLeadBack
        ? scrubPiiText(review.howToLeadBack, piiTokens)
        : sqInsight?.stepBottleneckGuidance
          ? scrubPiiText(sqInsight.stepBottleneckGuidance, piiTokens)
          : "投屏对照原卷笔迹，先由学生口述对应物理规律与隐含条件，再板书规范推导完成纠偏。";

      candidates.push({
        priorityScore: cluster.count * (1.2 - sq.scoreRate) + (cIdx === 0 ? 5 : 0),
        build: async () => {
          const cards: DeckEvidenceCard[] = [];
          for (const sample of cluster.samples.slice(0, 2)) {
            cards.push(await resolveDeckEvidenceCard({
              templateId: template.id,
              sample,
              recordMap,
              subquestionId: sq.subquestionId,
              tone: "loss",
              caption: `典型错例 · 本问 ${formatScoreNumber(sample.subquestionScore)}/${formatScoreNumber(sample.subquestionMaxScore)}分`,
              piiTokens,
              resolver
            }));
          }
          return {
            slideId: `wrong-${sqIdx + 1}-${cIdx + 1}`,
            kind: "misconception",
            eyebrow: `高频错题卡点 · ${heading.badge}`,
            title: shortTag,
            subquestionBadge: heading.badge,
            subquestionTitle: heading.title,
            referenceAnswer,
            masteryRate: sq.scoreRate,
            masteryLabel: `本问得分率 ${formatPercent(sq.scoreRate)}`,
            affectedCount: cluster.count,
            evaluatedCount: evalCount,
            typicalWrongExpression: scrubPiiText(cluster.displayExpression, piiTokens),
            errorDiagnosis,
            teachingBridge,
            evidenceCards: cards
          };
        }
      });
    });

    // 2b. 大题过程步骤高频错误方程聚类建页
    sq.wrongProcessClusters.slice(0, 2).forEach((wp, pIdx) => {
      const pointStat = sq.points.find((p) => p.pointId === wp.pointId);
      const pReview = sqInsight?.processReviews.find((r) => r.processRank === pIdx + 1);
      const cleanPtTitle = formatCleanPointTitle(wp.pointTitle, pIdx);
      const ptMastery = pointStat?.masteryRate ?? sq.scoreRate;

      candidates.push({
        priorityScore: wp.count * (1.3 - ptMastery) + 2,
        build: async () => {
          const cards: DeckEvidenceCard[] = [];
          for (const sample of wp.samples.slice(0, 2)) {
            cards.push(await resolveDeckEvidenceCard({
              templateId: template.id,
              sample,
              recordMap,
              subquestionId: sq.subquestionId,
              tone: "loss",
              caption: `过程方程错例 · 本问 ${formatScoreNumber(sample.subquestionScore)}/${formatScoreNumber(sample.subquestionMaxScore)}分`,
              piiTokens,
              resolver
            }));
          }
          return {
            slideId: `proc-${sqIdx + 1}-${pIdx + 1}`,
            kind: "misconception",
            eyebrow: `失分评分点聚焦 · ${heading.badge}`,
            title: `${cleanPtTitle} · 过程列式偏差`,
            subquestionBadge: heading.badge,
            subquestionTitle: heading.title,
            referenceAnswer: pointStat?.expected || referenceAnswer,
            masteryRate: ptMastery,
            masteryLabel: `该评分点达成率 ${formatPercent(ptMastery)}`,
            affectedCount: wp.count,
            evaluatedCount: evalCount,
            typicalWrongExpression: scrubPiiText(wp.quoteLatex, piiTokens),
            errorDiagnosis: pReview?.whyWrong
              ? scrubPiiText(pReview.whyWrong, piiTokens)
              : `该步骤共 ${wp.count} 份匿名答卷出现相似错误列式，拉低本问整体达成率。`,
            teachingBridge: pReview?.howToLeadBack
              ? scrubPiiText(pReview.howToLeadBack, piiTokens)
              : "对比错例方程与标准定律表达式，追问等号两侧物理量对应关系与符号约定。",
            evidenceCards: cards
          };
        }
      });
    });

    // 2c. 若本问有失分（如全为空白或零散错误）且未生成任何聚类页，兜底生成薄弱卡点页
    if (sq.topWrongClusters.length === 0 && sq.wrongProcessClusters.length === 0 && sq.scoreRate < 0.999 && sq.evaluatedSampleCount > 0) {
      const lossCount = Math.max(1, sq.evaluatedSampleCount - sq.fullSubqCount);
      const topCat = sq.categoryBreakdown[0];
      candidates.push({
        priorityScore: lossCount * (1 - sq.scoreRate),
        build: async () => {
          // 从本问失分记录中抽取 1-2 份匿名原卷切片
          const fallbackCards: DeckEvidenceCard[] = [];
          const lossRecords = effectiveRecords.filter((rec) => {
            const sub = rec.result.subquestions.find((s) => s.id === sq.subquestionId);
            return sub && sub.maxScore > 0 && sub.score < sub.maxScore - 1e-6;
          });
          for (const [fIdx, rec] of lossRecords.slice(0, 2).entries()) {
            const sub = rec.result.subquestions.find((s) => s.id === sq.subquestionId)!;
            const resolved = resolveSubquestionEvidenceBox(rec, sq.subquestionId);
            const syntheticSample: AnalyticsEvidenceSample = {
              recordId: rec.id,
              resultId: rec.result.id,
              anonymousCode: `样本 #${String(fIdx + 1).padStart(3, "0")}`,
              totalScore: rec.result.score,
              totalMaxScore: rec.result.maxScore,
              subquestionScore: sub.score,
              subquestionMaxScore: sub.maxScore,
              observedExpression: sub.studentFinalAnswer ?? "",
              confidence: 1,
              fullImageUrl: rec.answerImageUrl,
              focusBoxNormalized: resolved.box
            };
            fallbackCards.push(await resolveDeckEvidenceCard({
              templateId: template.id,
              sample: syntheticSample,
              recordMap,
              subquestionId: sq.subquestionId,
              tone: "loss",
              caption: `典型失分卷面 · 本问 ${formatScoreNumber(sub.score)}/${formatScoreNumber(sub.maxScore)}分`,
              piiTokens,
              resolver
            }));
          }

          return {
            slideId: `subq-gap-${sqIdx + 1}`,
            kind: "misconception",
            eyebrow: `薄弱小问聚焦 · ${heading.badge}`,
            title: topCat ? scrubPiiText(topCat.label, piiTokens) : `${heading.title} 失分卡点`,
            subquestionBadge: heading.badge,
            subquestionTitle: heading.title,
            referenceAnswer,
            masteryRate: sq.scoreRate,
            masteryLabel: `本问得分率 ${formatPercent(sq.scoreRate)}`,
            affectedCount: lossCount,
            evaluatedCount: evalCount,
            errorDiagnosis: topCat?.specificContextHint
              ? scrubPiiText(topCat.specificContextHint, piiTokens)
              : `本问共 ${lossCount} 人未能拿满分数，其中未动笔空白 ${sq.pureBlankCount} 人。`,
            teachingBridge: "引导学生重新审读题干隐含条件，从核心物理规律出发分步拆解列式。",
            evidenceCards: fallbackCards
          };
        }
      });
    }
  });

  candidates.sort((a, b) => b.priorityScore - a.priorityScore);
  const focusSlides: DeckFocusSlide[] = [];
  for (const cand of candidates.slice(0, maxFocusSlides)) {
    focusSlides.push(await cand.build());
  }

  // 3. 优先消费 V3 深度诊断零自配对并排对照（同分异因 / 临门一脚 / 分水岭 / 跨问免疫）生成同屏投屏页
  let contrastSlideCount = 0;
  const deepContrastPairs = (l2?.deepDiagnosis?.contrastPairs ?? []).filter(
    (cp) => cp.recordIdA !== cp.recordIdB && recordMap.has(cp.recordIdA) && recordMap.has(cp.recordIdB)
  );

  for (const [cpIdx, cp] of deepContrastPairs.slice(0, 3).entries()) {
    const sqIdx = Math.max(0, l1.subquestions.findIndex((s) => s.subquestionId === cp.subquestionId));
    const sq = l1.subquestions[sqIdx] ?? l1.subquestions[0];
    if (!sq) continue;
    const heading = formatCleanSubquestionTitle(sq.title, sqIdx);
    const recA = recordMap.get(cp.recordIdA)!;
    const recB = recordMap.get(cp.recordIdB)!;
    const resolvedA = resolveSubquestionEvidenceBox(recA, sq.subquestionId);
    const resolvedB = resolveSubquestionEvidenceBox(recB, sq.subquestionId);

    const sampleA: AnalyticsEvidenceSample = {
      recordId: recA.id,
      resultId: recA.result.id,
      anonymousCode: cp.anonymousCodeA || `样本 #${String(cpIdx * 2 + 1).padStart(3, "0")}`,
      totalScore: cp.scoreA,
      totalMaxScore: cp.totalMaxScore,
      subquestionScore: cp.subquestionScoreA,
      subquestionMaxScore: cp.subquestionMaxScore,
      observedExpression: cp.quoteA,
      confidence: 1,
      cropImageUrl: cp.cropImageUrlA,
      fullImageUrl: cp.fullImageUrlA || recA.answerImageUrl,
      focusBoxNormalized: cp.focusBoxNormalizedA ?? resolvedA.box
    };
    const sampleB: AnalyticsEvidenceSample = {
      recordId: recB.id,
      resultId: recB.result.id,
      anonymousCode: cp.anonymousCodeB || `样本 #${String(cpIdx * 2 + 2).padStart(3, "0")}`,
      totalScore: cp.scoreB,
      totalMaxScore: cp.totalMaxScore,
      subquestionScore: cp.subquestionScoreB,
      subquestionMaxScore: cp.subquestionMaxScore,
      observedExpression: cp.quoteB,
      confidence: 1,
      cropImageUrl: cp.cropImageUrlB,
      fullImageUrl: cp.fullImageUrlB || recB.answerImageUrl,
      focusBoxNormalized: cp.focusBoxNormalizedB ?? resolvedB.box
    };

    const isSideBFull = cp.subquestionMaxScore > 0 && cp.subquestionScoreB >= cp.subquestionMaxScore - 1e-6;
    const [leftCard, rightCard] = await Promise.all([
      resolveDeckEvidenceCard({
        templateId: template.id,
        sample: sampleA,
        recordMap,
        subquestionId: sq.subquestionId,
        tone: "loss",
        caption: `${scrubPiiText(cp.roleA, piiTokens)} · 本问 ${formatScoreNumber(cp.subquestionScoreA)}/${formatScoreNumber(cp.subquestionMaxScore)}分`,
        approachTag: scrubPiiText(cp.roleA, piiTokens),
        highlightNote: scrubPiiText(cp.divergenceSummary, piiTokens),
        piiTokens,
        resolver
      }),
      resolveDeckEvidenceCard({
        templateId: template.id,
        sample: sampleB,
        recordMap,
        subquestionId: sq.subquestionId,
        tone: isSideBFull ? "awarded" : "loss",
        caption: `${scrubPiiText(cp.roleB, piiTokens)} · 本问 ${formatScoreNumber(cp.subquestionScoreB)}/${formatScoreNumber(cp.subquestionMaxScore)}分`,
        approachTag: scrubPiiText(cp.roleB, piiTokens),
        highlightNote: scrubPiiText(cp.counterexampleHint || cp.teachingPrompt, piiTokens),
        piiTokens,
        resolver
      })
    ]);

    const kindLabel = DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS[cp.contrastKind] ?? "正反同屏对比";
    const teachingBridge = cp.counterexampleHint
      ? `${scrubPiiText(cp.teachingPrompt, piiTokens)} 反例辨析：${scrubPiiText(cp.counterexampleHint, piiTokens)}`
      : scrubPiiText(cp.teachingPrompt, piiTokens);

    focusSlides.push({
      slideId: `deep-contrast-${cpIdx + 1}`,
      kind: "contrast",
      eyebrow: `${kindLabel} · ${heading.badge}`,
      title: scrubPiiText(cp.title, piiTokens),
      subquestionBadge: heading.badge,
      subquestionTitle: heading.title,
      referenceAnswer: sq.referenceAnswers.join(" / ") || undefined,
      masteryRate: sq.scoreRate,
      masteryLabel: `本问得分率 ${formatPercent(sq.scoreRate)}`,
      affectedCount: Math.max(2, (sq.evaluatedSampleCount || l1.sampleCount) - sq.fullSubqCount),
      evaluatedCount: sq.evaluatedSampleCount || l1.sampleCount,
      typicalWrongExpression: scrubPiiText(cp.quoteA, piiTokens),
      errorDiagnosis: scrubPiiText(cp.divergenceSummary, piiTokens),
      teachingBridge,
      evidenceCards: [leftCard, rightCard],
      contrastLeftCard: leftCard,
      contrastRightCard: rightCard
    });
    contrastSlideCount += 1;
  }

  // 若无深度对比对（如旧版 v2 缓存或未生成 L2），优雅回退至既有正反同屏对比逻辑
  if (contrastSlideCount === 0) {
    for (const [sqIdx, sq] of l1.subquestions.entries()) {
      const topWrongCluster = sq.topWrongClusters[0];
      const wrongSample = topWrongCluster?.samples[0] ?? sq.wrongProcessClusters[0]?.samples[0];
      const bestApproach = (sq.solutionApproaches ?? [])[0];
      const rightSample = bestApproach?.samples[0] ?? sq.exemplarSamples[0];
      if (!wrongSample || !rightSample) continue;

      const heading = formatCleanSubquestionTitle(sq.title, sqIdx);
      const sqInsight = l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);
      const firstReview = sqInsight?.clusterReviews[0];
      const wrongOneLiner = firstReview?.shortErrorTag
        ? scrubPiiText(firstReview.shortErrorTag, piiTokens)
        : scrubPiiText(
            topWrongCluster?.evidenceTag || (topWrongCluster ? WRONG_ANSWER_CATEGORY_LABELS[topWrongCluster.category] : "关键方程列式失误"),
            piiTokens
          );
      const rightTag = rightSample.solutionApproachTag || bestApproach?.label || (rightSample.isAlternativeMethod ? "等价巧解示范" : "规范通解");
      const rightHighlight = rightSample.solutionApproachHighlight || bestApproach?.highlight || "物理方程层次清晰、符号与精度规范完整";

      const [leftCard, rightCard] = await Promise.all([
        resolveDeckEvidenceCard({
          templateId: template.id,
          sample: wrongSample,
          recordMap,
          subquestionId: sq.subquestionId,
          tone: "loss",
          caption: `高频错例 · 本问 ${formatScoreNumber(wrongSample.subquestionScore)}/${formatScoreNumber(wrongSample.subquestionMaxScore)}分`,
          approachTag: wrongOneLiner,
          highlightNote: firstReview?.whyWrong ? scrubPiiText(firstReview.whyWrong, piiTokens) : wrongOneLiner,
          piiTokens,
          resolver
        }),
        resolveDeckEvidenceCard({
          templateId: template.id,
          sample: rightSample,
          recordMap,
          subquestionId: sq.subquestionId,
          tone: "awarded",
          caption: `满分示范 · 本问 ${formatScoreNumber(rightSample.subquestionScore)}/${formatScoreNumber(rightSample.subquestionMaxScore)}分`,
          approachTag: rightTag,
          highlightNote: rightHighlight,
          piiTokens,
          resolver
        })
      ]);

      focusSlides.push({
        slideId: `contrast-${sqIdx + 1}`,
        kind: "contrast",
        eyebrow: `正反同屏对比 · ${heading.badge}`,
        title: `${heading.title} · 左错例 vs 右${rightSample.isAlternativeMethod ? "巧解" : "满分"}`,
        subquestionBadge: heading.badge,
        subquestionTitle: heading.title,
        referenceAnswer: sq.referenceAnswers.join(" / ") || undefined,
        masteryRate: sq.scoreRate,
        masteryLabel: `本问得分率 ${formatPercent(sq.scoreRate)}`,
        affectedCount: topWrongCluster?.count ?? Math.max(0, (sq.evaluatedSampleCount || l1.sampleCount) - sq.fullSubqCount),
        evaluatedCount: sq.evaluatedSampleCount || l1.sampleCount,
        typicalWrongExpression: topWrongCluster ? scrubPiiText(topWrongCluster.displayExpression, piiTokens) : undefined,
        errorDiagnosis: wrongOneLiner,
        teachingBridge: rightHighlight,
        evidenceCards: [leftCard, rightCard],
        contrastLeftCard: leftCard,
        contrastRightCard: rightCard
      });
      contrastSlideCount += 1;
      if (contrastSlideCount >= 2) break;
    }
  }

  for (const [sqIdx, sq] of l1.subquestions.entries()) {
    if (sq.exemplarSamples.length === 0) continue;
    const heading = formatCleanSubquestionTitle(sq.title, sqIdx);
    const cards: DeckEvidenceCard[] = [];
    for (const sample of sq.exemplarSamples.slice(0, 2)) {
      const approachLabel = sample.solutionApproachTag || (sample.isAlternativeMethod ? "一题多解 · 等价巧解示范" : "规范满分书写示范");
      cards.push(await resolveDeckEvidenceCard({
        templateId: template.id,
        sample,
        recordMap,
        subquestionId: sq.subquestionId,
        tone: "awarded",
        caption: approachLabel,
        approachTag: sample.solutionApproachTag,
        highlightNote: sample.solutionApproachHighlight,
        piiTokens,
        resolver
      }));
    }
    focusSlides.push({
      slideId: `exemplar-${sqIdx + 1}`,
      kind: "exemplar",
      eyebrow: `匿名满分示范 · ${heading.badge}`,
      title: sq.exemplarSamples.some((s) => s.isAlternativeMethod)
        ? `${heading.title} · 规范书写与等价巧解`
        : `${heading.title} · 满分规范书写范例`,
      subquestionBadge: heading.badge,
      subquestionTitle: heading.title,
      referenceAnswer: sq.referenceAnswers.join(" / ") || undefined,
      masteryRate: sq.scoreRate,
      masteryLabel: `本问满分 ${sq.fullSubqCount} / ${sq.evaluatedSampleCount || l1.sampleCount} 人`,
      affectedCount: sq.fullSubqCount,
      evaluatedCount: sq.evaluatedSampleCount || l1.sampleCount,
      errorDiagnosis: sq.solutionApproaches?.length
        ? `本问共识别 ${sq.solutionApproaches.length} 类满分思路：${sq.solutionApproaches.map((a) => `${a.label}（${a.count}人）`).join("、")}。`
        : "规范展示逻辑链条清晰、关键方程齐备、符号与单位完整的满分匿名答卷。",
      teachingBridge: "引导学生对照满分卷的排版层次与临界条件表述，固化考场规范得分模板。",
      evidenceCards: cards
    });
    if (focusSlides.filter((s) => s.kind === "exemplar").length >= 2) break;
  }

  const variantExercises: DeckVariantExerciseCard[] = (l2?.variantExercises ?? [])
    .slice(0, 3)
    .map((ex) => ({
      title: scrubPiiText(ex.title, piiTokens),
      targetedWeakness: scrubPiiText(ex.targetedWeakness, piiTokens),
      problemStatement: scrubPiiText(ex.problemStatementLatex, piiTokens),
      referenceAnswer: scrubPiiText(ex.referenceAnswerLatex, piiTokens),
      keyAnalysis: scrubPiiText(ex.keyAnalysisLatex, piiTokens)
    }));

  return {
    templateId: template.id,
    institutionName,
    className,
    ...(batchScopeLabel ? { batchScopeLabel } : {}),
    deckTitle,
    generatedDate,
    sampleCount: l1.sampleCount,
    totalScore: l1.totalScore,
    meanScore: l1.meanScore,
    medianScore: l1.medianScore,
    difficultyIndex: l1.difficultyIndex,
    fullScoreCount: l1.fullScoreCount,
    fullScoreRate: l1.fullScoreRate,
    primaryBottleneckSummary: scrubPiiText(l1.primaryBottleneckSummary, piiTokens),
    topBottleneckPoints,
    focusSlides,
    variantExercises
  };
}

function renderDeckEvidenceCard(card: DeckEvidenceCard, cardIdx: number): string {
  const annotations: EvidenceBoxAnnotation[] = card.overlayBox
    ? [{
        index: cardIdx + 1,
        subquestionId: "slide",
        subquestionLabel: card.anonymousCode,
        tone: card.tone,
        box: card.overlayBox,
        caption: card.anonymousCode
      }]
    : [];

  const visual = card.imageSrc
    ? `
      <div class="evidence-img-frame">
        <div class="evidence-tight-box">
          <img src="${escapeHtml(card.imageSrc)}" alt="${escapeHtml(card.anonymousCode)} 匿名原卷切片" />
          ${renderEvidenceOverlaySvg(annotations)}
        </div>
      </div>
    `
    : `
      <div class="evidence-img-placeholder">
        <span>匿名原卷切片暂不可用</span>
      </div>
    `;

  return `
    <figure class="evidence-card tone-${card.tone}">
      ${visual}
      <figcaption>
        <div class="cap-top">
          <span class="anon-pill">${escapeHtml(card.anonymousCode)}</span>
          <span class="cap-score">${renderOfflineMathHtml(card.caption)}</span>
        </div>
        ${card.approachTag ? `<div class="cap-approach-tag tone-${card.tone}">${renderOfflineMathHtml(card.approachTag)}</div>` : ""}
        ${card.observedExpression ? `<div class="cap-expr">卷面写法：${renderOfflineMathHtml(card.observedExpression, { preferFormula: true })}</div>` : ""}
        ${card.highlightNote ? `<div class="cap-highlight">${renderOfflineMathHtml(card.highlightNote)}</div>` : ""}
      </figcaption>
    </figure>
  `;
}

/**
 * 渲染完全自包含、零学生 PII、支持键盘 ←/→ 翻页的独立 HTML 班级错题投屏讲评课件包。
 */
export function renderClassMisconceptionDeckHtml(model: ClassMisconceptionDeckModel): string {
  const slidesHtml: string[] = [];
  const slideTitles: string[] = [];

  // Slide 1: 封面与全班得分点达成率总览
  slideTitles.push("全班学情总览与卡点排行");
  const masteryBarsHtml = model.topBottleneckPoints.length > 0
    ? model.topBottleneckPoints.map((row) => {
        const pctWidth = Math.max(3, Math.min(100, Math.round(row.masteryRate * 100)));
        const barTone = row.masteryRate < 0.45 ? "low" : row.masteryRate < 0.75 ? "mid" : "high";
        return `
          <div class="mastery-row">
            <div class="mastery-label">
              <span class="badge">${escapeHtml(row.subquestionBadge)}</span>
              <strong>${renderOfflineMathHtml(row.pointTitle)}</strong>
              ${row.isKeyBottleneck ? '<em class="bottleneck-chip">重点卡点</em>' : ""}
            </div>
            <div class="mastery-bar-track" aria-label="达成率进度条">
              <div class="mastery-bar-fill tone-${barTone}" style="width:${pctWidth}%"></div>
            </div>
            <div class="mastery-val">
              <strong>${formatPercent(row.masteryRate)}</strong>
              <small>失分 ${row.lossCount} 人</small>
            </div>
          </div>
        `;
      }).join("")
    : '<p class="empty-hint">暂无有效评分点统计记录，完成批改后即可自动聚合班级失分卡点。</p>';

  slidesHtml.push(`
    <section class="deck-slide is-active" data-slide-index="0">
      <div class="slide-inner cover-layout">
        <div class="cover-left">
          <div class="eyebrow-row">
            ${reportCoverCrestHtml}
            <span class="brand-pill">${escapeHtml(model.institutionName)}</span>
            ${model.className ? `<span class="class-pill">${escapeHtml(model.className)}</span>` : ""}
            <span class="privacy-pill">课堂匿名讲评 · 已隐藏姓名考号</span>
          </div>
          <h1 class="cover-title">${renderOfflineMathHtml(model.deckTitle)}</h1>
          <p class="cover-summary">${model.sampleCount > 0 ? renderOfflineMathHtml(model.primaryBottleneckSummary) : "当前批次暂无已批改答卷，请先完成批改后重新导出讲评投屏包。"}</p>
          <div class="kpi-strip">
            <div class="kpi-box">
              <span>有效匿名样本</span>
              <strong>${model.sampleCount} 份</strong>
            </div>
            <div class="kpi-box">
              <span>班级均分 / 满分</span>
              <strong>${formatScoreNumber(model.meanScore)} / ${formatScoreNumber(model.totalScore)}</strong>
            </div>
            <div class="kpi-box">
              <span>全班得分率</span>
              <strong>${formatPercent(model.difficultyIndex)}</strong>
            </div>
            <div class="kpi-box">
              <span>满分人数 / 率</span>
              <strong>${model.fullScoreCount} 人（${formatPercent(model.fullScoreRate)}）</strong>
            </div>
          </div>
          <div class="cover-hint">键盘快捷键：<strong>← / →</strong> 翻页 · <strong>Space</strong> 下一页 · <strong>F</strong> 全屏 · <strong>T</strong> 切换深/浅色模式</div>
        </div>
        <div class="cover-right">
          <div class="panel-title">Top 失分评分点达成率排行（由低到高）</div>
          <div class="mastery-list">${masteryBarsHtml}</div>
        </div>
      </div>
    </section>
  `);

  // Slide 2..N: 每个失分卡点 / 正反对比 / 满分示范一页
  model.focusSlides.forEach((slide, idx) => {
    const slideIdx = slidesHtml.length;
    const plainNavTitle = slide.title.replace(/\$[^$]*\$/g, "").replace(/\\\\\s*\[[^\]]*\]/g, " ").replace(/\\[A-Za-z]+/g, "").replace(/\s+/g, " ").trim() || slide.subquestionTitle;
    slideTitles.push(`${slide.subquestionBadge} ${plainNavTitle}`);
    const pctWidth = Math.max(3, Math.min(100, Math.round(slide.masteryRate * 100)));
    const isExemplar = slide.kind === "exemplar";
    const isContrast = slide.kind === "contrast";

    if (isContrast && (slide.contrastLeftCard || slide.contrastRightCard)) {
      slidesHtml.push(`
        <section class="deck-slide" data-slide-index="${slideIdx}">
          <div class="slide-inner focus-layout">
            <header class="focus-header">
              <div>
                <span class="slide-eyebrow is-contrast">${escapeHtml(slide.eyebrow)}</span>
                <h2>${renderOfflineMathHtml(slide.title)}</h2>
              </div>
              <div class="focus-metric-box">
                <div class="focus-metric-top">
                  <span>${escapeHtml(slide.masteryLabel)}</span>
                  <strong>${slide.referenceAnswer ? `标答：${renderOfflineMathHtml(slide.referenceAnswer, { preferFormula: true })}` : "正反同屏对照"}</strong>
                </div>
                <div class="mastery-bar-track compact">
                  <div class="mastery-bar-fill ${slide.masteryRate < 0.45 ? "tone-low" : "tone-mid"}" style="width:${pctWidth}%"></div>
                </div>
              </div>
            </header>
            <div class="contrast-two-col">
              <div class="contrast-col is-left">
                <div class="col-label contrast-label-loss">左侧 · 高频典型错例（点破失分症结）</div>
                ${slide.contrastLeftCard ? renderDeckEvidenceCard(slide.contrastLeftCard, 0) : '<div class="evidence-img-placeholder"><span>本问暂无集中错例</span></div>'}
              </div>
              <div class="contrast-col is-right">
                <div class="col-label contrast-label-ok">右侧 · 同题满分巧解 / 规范示范</div>
                ${slide.contrastRightCard ? renderDeckEvidenceCard(slide.contrastRightCard, 1) : '<div class="evidence-img-placeholder"><span>本问暂无满分范例</span></div>'}
              </div>
            </div>
          </div>
        </section>
      `);
      return;
    }

    slidesHtml.push(`
      <section class="deck-slide" data-slide-index="${slideIdx}">
        <div class="slide-inner focus-layout">
          <header class="focus-header">
            <div>
              <span class="slide-eyebrow ${isExemplar ? "is-exemplar" : "is-loss"}">${escapeHtml(slide.eyebrow)}</span>
              <h2>${renderOfflineMathHtml(slide.title)}</h2>
            </div>
            <div class="focus-metric-box">
              <div class="focus-metric-top">
                <span>${escapeHtml(slide.masteryLabel)}</span>
                <strong>${isExemplar ? `示范参照 ${slide.affectedCount} 人` : `涉及 ${slide.affectedCount} / ${slide.evaluatedCount} 人`}</strong>
              </div>
              <div class="mastery-bar-track compact">
                <div class="mastery-bar-fill ${isExemplar ? "tone-high" : slide.masteryRate < 0.45 ? "tone-low" : "tone-mid"}" style="width:${pctWidth}%"></div>
              </div>
            </div>
          </header>

          <div class="focus-grid">
            <div class="focus-evidence-col">
              <div class="col-label">匿名原卷手写证据切片（已剥离姓名与考号）</div>
              <div class="evidence-cards-grid count-${Math.max(1, slide.evidenceCards.length)}">
                ${slide.evidenceCards.length > 0
                  ? slide.evidenceCards.map((c, cIdx) => renderDeckEvidenceCard(c, cIdx)).join("")
                  : '<div class="evidence-img-placeholder"><span>本卡点暂无可展示的原卷切片</span></div>'}
              </div>
            </div>

            <aside class="focus-pedagogy-col">
              <div class="info-card">
                <div class="card-kicker">对应小问</div>
                <div class="card-body"><strong>${escapeHtml(slide.subquestionBadge)}</strong> ${renderOfflineMathHtml(slide.subquestionTitle)}</div>
                ${slide.referenceAnswer ? `<div class="ref-strip"><span>参考答案：</span><strong>${renderOfflineMathHtml(slide.referenceAnswer, { preferFormula: true })}</strong></div>` : ""}
              </div>

              ${slide.typicalWrongExpression ? `
                <div class="info-card wrong-expr">
                  <div class="card-kicker">高频典型错答 / 错式</div>
                  <div class="big-expr">${renderOfflineMathHtml(slide.typicalWrongExpression, { preferFormula: true })}</div>
                </div>
              ` : ""}

              <div class="info-card">
                <div class="card-kicker">${isExemplar ? "示范亮点" : "共性失分症结"}</div>
                <div class="card-body">${renderOfflineMathHtml(slide.errorDiagnosis)}</div>
              </div>

              <div class="info-card bridge">
                <div class="card-kicker">课堂追问与思路引回</div>
                <div class="card-body">${renderOfflineMathHtml(slide.teachingBridge)}</div>
              </div>
            </aside>
          </div>
        </div>
      </section>
    `);
    void idx;
  });

  // 收束页：若存在 L2 变式题，展示当堂巩固变式（答案可点击展开防剧透）
  if (model.variantExercises.length > 0) {
    const slideIdx = slidesHtml.length;
    slideTitles.push("当堂巩固靶向变式");
    slidesHtml.push(`
      <section class="deck-slide" data-slide-index="${slideIdx}">
        <div class="slide-inner variant-layout">
          <header class="focus-header">
            <div>
              <span class="slide-eyebrow is-exemplar">当堂巩固闭环</span>
              <h2>紧扣本班核心卡点 · 5 分钟靶向变式微练</h2>
            </div>
          </header>
          <div class="variant-grid">
            ${model.variantExercises.map((ex, i) => `
              <div class="variant-card">
                <div class="variant-head">
                  <span class="badge">变式 ${i + 1}</span>
                  <strong>${renderOfflineMathHtml(ex.title)}</strong>
                </div>
                <div class="variant-target">靶向薄弱点：${renderOfflineMathHtml(ex.targetedWeakness)}</div>
                <div class="variant-problem">${renderOfflineMathHtml(ex.problemStatement)}</div>
                <details class="variant-answer">
                  <summary>点击当堂揭晓参考答案与关键解析</summary>
                  <div class="variant-answer-body">
                    <p><strong>参考答案：</strong>${renderOfflineMathHtml(ex.referenceAnswer, { preferFormula: true })}</p>
                    <p><strong>关键解析：</strong>${renderOfflineMathHtml(ex.keyAnalysis)}</p>
                  </div>
                </details>
              </div>
            `).join("")}
          </div>
        </div>
      </section>
    `);
  } else if (model.sampleCount > 0 && model.focusSlides.length === 0) {
    const slideIdx = slidesHtml.length;
    slideTitles.push("全班达成总结");
    slidesHtml.push(`
      <section class="deck-slide" data-slide-index="${slideIdx}">
        <div class="slide-inner empty-focus-slide">
          <span class="slide-eyebrow is-exemplar">全班表现优异</span>
          <h2>本批次全部 ${model.sampleCount} 份匿名样本均已达成满分目标</h2>
          <p>未检测到集中失分卡点，建议课堂重点表彰规范书写并推进拓展提升训练。</p>
        </div>
      </section>
    `);
  }

  const totalSlides = slidesHtml.length;
  const navMetaJson = escapeJsonForHtmlScript({
    totalSlides,
    titles: slideTitles
  });

  const styles = `
    :root {
      --bg: #0b1120;
      --surface: #111827;
      --surface-2: #1e293b;
      --border: #334155;
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --loss: #f87171;
      --loss-bg: rgba(239, 68, 68, 0.14);
      --ok: #4ade80;
      --ok-bg: rgba(34, 197, 94, 0.14);
      --warn: #fbbf24;
    }
    html.theme-light,
    body.theme-light {
      --bg: #f1f5f9;
      --surface: #ffffff;
      --surface-2: #f8fafc;
      --border: #cbd5e1;
      --text: #0f172a;
      --muted: #475569;
      --accent: #2563eb;
      --loss: #dc2626;
      --loss-bg: #fef2f2;
      --ok: #16a34a;
      --ok-bg: #f0fdf4;
      --warn: #d97706;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", -apple-system, sans-serif;
      overflow: hidden;
    }
    .deck-shell {
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    .deck-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 20px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }
    .topbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .topbar-title { font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .topbar-date { font-size: 12px; color: var(--muted); white-space: nowrap; }
    .topbar-controls { display: flex; align-items: center; gap: 8px; }
    .deck-btn {
      padding: 6px 12px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .deck-btn:hover { border-color: var(--accent); color: var(--accent); }
    .deck-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .deck-stage {
      flex: 1;
      position: relative;
      overflow: hidden;
    }
    .deck-slide {
      display: none;
      position: absolute;
      inset: 0;
      padding: 22px 28px;
      overflow-y: auto;
    }
    .deck-slide.is-active { display: block; }
    .slide-inner {
      max-width: 1380px;
      margin: 0 auto;
      height: 100%;
    }
    .cover-layout {
      display: grid;
      grid-template-columns: 1.1fr 1fr;
      gap: 28px;
      align-items: center;
    }
    .eyebrow-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
    .report-cover-crest { flex: 0 0 auto; }
    .brand-pill, .class-pill, .privacy-pill {
      padding: 4px 11px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
    }
    .brand-pill { background: rgba(56, 189, 248, 0.16); color: var(--accent); border: 1px solid rgba(56, 189, 248, 0.4); }
    .class-pill { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); }
    .privacy-pill { background: var(--ok-bg); color: var(--ok); border: 1px solid rgba(74, 222, 128, 0.35); }
    .cover-title { font-size: 32px; line-height: 1.25; margin: 0 0 14px; }
    .cover-summary { font-size: 16px; color: var(--muted); line-height: 1.65; margin: 0 0 22px; }
    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 12px;
      margin-bottom: 18px;
    }
    .kpi-box {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .kpi-box span { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .kpi-box strong { font-size: 22px; color: var(--text); }
    .cover-hint { font-size: 12.5px; color: var(--muted); }
    .cover-right {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px 22px;
    }
    .panel-title { font-size: 15px; font-weight: 700; margin-bottom: 14px; color: var(--accent); }
    .mastery-list { display: flex; flex-direction: column; gap: 12px; }
    .mastery-row {
      display: grid;
      grid-template-columns: 1.4fr 1fr 0.72fr;
      gap: 10px;
      align-items: center;
    }
    .mastery-label { display: flex; align-items: center; gap: 7px; font-size: 13.5px; min-width: 0; }
    .mastery-label strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      font-size: 11.5px;
      font-weight: 700;
      flex-shrink: 0;
    }
    .bottleneck-chip {
      font-style: normal;
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--loss-bg);
      color: var(--loss);
      flex-shrink: 0;
    }
    .mastery-bar-track {
      height: 11px;
      border-radius: 999px;
      background: var(--surface-2);
      overflow: hidden;
      border: 1px solid var(--border);
    }
    .mastery-bar-track.compact { height: 9px; }
    .mastery-bar-fill { height: 100%; border-radius: 999px; transition: width 0.25s ease; }
    .mastery-bar-fill.tone-low { background: #ef4444; }
    .mastery-bar-fill.tone-mid { background: #f59e0b; }
    .mastery-bar-fill.tone-high { background: #22c55e; }
    .mastery-val { text-align: right; font-size: 13px; }
    .mastery-val small { display: block; font-size: 11px; color: var(--muted); }
    .focus-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 18px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 18px;
    }
    .focus-header h2 { margin: 6px 0 0; font-size: 24px; line-height: 1.3; }
    .slide-eyebrow {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
    }
    .slide-eyebrow.is-loss { background: var(--loss-bg); color: var(--loss); }
    .slide-eyebrow.is-exemplar { background: var(--ok-bg); color: var(--ok); }
    .slide-eyebrow.is-contrast { background: rgba(56, 189, 248, 0.16); color: var(--accent); }
    .contrast-two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; align-items: start; }
    .contrast-label-loss { color: var(--loss); }
    .contrast-label-ok { color: var(--ok); }
    .cap-approach-tag {
      display: inline-block;
      margin-top: 6px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
    }
    .cap-approach-tag.tone-loss { background: var(--loss-bg); color: var(--loss); }
    .cap-approach-tag.tone-awarded { background: var(--ok-bg); color: var(--ok); }
    .cap-highlight { margin-top: 6px; font-size: 13px; color: var(--muted); line-height: 1.55; }
    .focus-metric-box { min-width: 260px; }
    .focus-metric-top {
      display: flex;
      justify-content: space-between;
      gap: 10px;
      font-size: 13px;
      margin-bottom: 6px;
    }
    .focus-grid {
      display: grid;
      grid-template-columns: 1.35fr 1fr;
      gap: 20px;
      align-items: start;
    }
    .col-label { font-size: 12.5px; color: var(--muted); margin-bottom: 10px; font-weight: 600; }
    .evidence-cards-grid {
      display: grid;
      gap: 14px;
      grid-template-columns: 1fr;
    }
    .evidence-cards-grid.count-2 { grid-template-columns: repeat(2, 1fr); }
    .evidence-card {
      margin: 0;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
    }
    .evidence-card.tone-loss { border-top: 3px solid var(--loss); }
    .evidence-card.tone-awarded { border-top: 3px solid var(--ok); }
    .evidence-img-frame {
      position: relative;
      background: #ffffff;
      line-height: 0;
      min-height: 220px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 6px;
    }
    .evidence-tight-box {
      position: relative;
      display: inline-block;
      max-width: 100%;
      line-height: 0;
    }
    .evidence-tight-box img {
      display: block;
      max-width: 100%;
      width: auto;
      height: auto;
      max-height: 430px;
    }
    .evidence-overlay-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .evidence-badge-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      line-height: 1.2;
    }
    .evidence-box-badge {
      position: absolute;
      display: inline-block;
      padding: 2px 7px;
      border-radius: 4px;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      white-space: nowrap;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.35);
    }
    .evidence-img-placeholder {
      min-height: 200px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--muted);
      background: var(--surface-2);
      border-radius: 10px;
      font-size: 14px;
    }
    .evidence-card figcaption { padding: 10px 12px; font-size: 13px; }
    .cap-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .anon-pill {
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      font-weight: 700;
      font-size: 12px;
    }
    .cap-score { color: var(--muted); font-size: 12px; }
    .cap-expr { margin-top: 6px; font-size: 14px; }
    .focus-pedagogy-col { display: flex; flex-direction: column; gap: 12px; }
    .info-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 11px;
      padding: 13px 15px;
    }
    .info-card.wrong-expr { border-left: 4px solid var(--loss); }
    .info-card.bridge { border-left: 4px solid var(--accent); }
    .card-kicker { font-size: 12px; color: var(--muted); font-weight: 700; margin-bottom: 6px; }
    .card-body { font-size: 15px; line-height: 1.65; }
    .big-expr { font-size: 20px; font-weight: 700; color: var(--loss); }
    .ref-strip {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px dashed var(--border);
      font-size: 14px;
      color: var(--ok);
    }
    .variant-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; }
    .variant-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .variant-head { display: flex; align-items: center; gap: 8px; font-size: 16px; margin-bottom: 8px; }
    .variant-target { font-size: 12.5px; color: var(--warn); margin-bottom: 10px; }
    .variant-problem { font-size: 15.5px; line-height: 1.75; margin-bottom: 12px; }
    .variant-answer { border-top: 1px solid var(--border); padding-top: 10px; }
    .variant-answer summary { cursor: pointer; color: var(--accent); font-weight: 600; font-size: 13.5px; }
    .variant-answer-body { margin-top: 8px; font-size: 14px; line-height: 1.65; }
    .empty-focus-slide {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      gap: 12px;
    }
    .deck-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 20px;
      background: var(--surface);
      border-top: 1px solid var(--border);
      flex-shrink: 0;
    }
    .progress-track {
      flex: 1;
      height: 6px;
      background: var(--surface-2);
      border-radius: 999px;
      overflow: hidden;
      max-width: 460px;
    }
    .progress-fill {
      height: 100%;
      background: var(--accent);
      width: 0%;
      transition: width 0.2s ease;
    }
    .slide-dots {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      justify-content: center;
    }
    .slide-dot {
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--muted);
      font-size: 11.5px;
      cursor: pointer;
    }
    .slide-dot.is-active {
      background: var(--accent);
      color: #0b1120;
      border-color: var(--accent);
      font-weight: 700;
    }
    .empty-hint { color: var(--muted); font-size: 14px; }
    @media (max-width: 960px) {
      .cover-layout, .focus-grid, .contrast-two-col, .evidence-cards-grid.count-2 { grid-template-columns: 1fr; }
    }
    @media print {
      html, body { height: auto; overflow: visible; background: #ffffff; color: #0f172a; }
      .deck-shell { height: auto; display: block; }
      .deck-topbar, .deck-footer { display: none !important; }
      .deck-stage { position: static; overflow: visible; }
      .deck-slide { display: block !important; position: static; page-break-after: always; break-after: page; }
    }
  `;

  const script = `
    (function () {
      var meta = ${navMetaJson};
      var slides = Array.prototype.slice.call(document.querySelectorAll(".deck-slide"));
      var dots = Array.prototype.slice.call(document.querySelectorAll(".slide-dot"));
      var counterEl = document.getElementById("deck-counter");
      var titleEl = document.getElementById("deck-slide-title");
      var progressEl = document.getElementById("deck-progress-fill");
      var prevBtn = document.getElementById("deck-prev");
      var nextBtn = document.getElementById("deck-next");
      var themeBtn = document.getElementById("deck-theme-toggle");
      var fsBtn = document.getElementById("deck-fullscreen");
      var current = 0;

      function goTo(index) {
        if (!slides.length) return;
        current = Math.max(0, Math.min(slides.length - 1, index));
        slides.forEach(function (el, idx) {
          el.classList.toggle("is-active", idx === current);
        });
        dots.forEach(function (btn, idx) {
          btn.classList.toggle("is-active", idx === current);
        });
        if (counterEl) counterEl.textContent = (current + 1) + " / " + slides.length;
        if (titleEl) titleEl.textContent = meta.titles[current] || "";
        if (progressEl) progressEl.style.width = ((current + 1) / slides.length * 100).toFixed(1) + "%";
        if (prevBtn) prevBtn.disabled = current === 0;
        if (nextBtn) nextBtn.disabled = current >= slides.length - 1;
      }

      if (prevBtn) prevBtn.addEventListener("click", function () { goTo(current - 1); });
      if (nextBtn) nextBtn.addEventListener("click", function () { goTo(current + 1); });
      dots.forEach(function (btn, idx) {
        btn.addEventListener("click", function () { goTo(idx); });
      });
      if (themeBtn) {
        themeBtn.addEventListener("click", function () {
          var isLight = !document.body.classList.contains("theme-light");
          document.body.classList.toggle("theme-light", isLight);
          document.documentElement.classList.toggle("theme-light", isLight);
        });
      }
      if (fsBtn) {
        fsBtn.addEventListener("click", function () {
          if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(function () {});
          } else if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(function () {});
          }
        });
      }

      document.addEventListener("keydown", function (ev) {
        var tag = (ev.target && ev.target.tagName) ? ev.target.tagName.toLowerCase() : "";
        if (tag === "input" || tag === "textarea" || tag === "select") return;
        if (ev.key === "ArrowRight" || ev.key === "PageDown" || ev.key === " ") {
          ev.preventDefault();
          goTo(current + 1);
        } else if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
          ev.preventDefault();
          goTo(current - 1);
        } else if (ev.key === "Home") {
          ev.preventDefault();
          goTo(0);
        } else if (ev.key === "End") {
          ev.preventDefault();
          goTo(slides.length - 1);
        } else if (ev.key === "f" || ev.key === "F") {
          if (fsBtn) fsBtn.click();
        } else if (ev.key === "t" || ev.key === "T") {
          if (themeBtn) themeBtn.click();
        }
      });

      goTo(0);
    })();
  `;

  return `<!DOCTYPE html><html lang="zh-CN" data-deck-anonymous="true"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(model.deckTitle)}</title><style>${styles}</style></head><body>
    <div class="deck-shell">
      <header class="deck-topbar">
        <div class="topbar-left">
          <span class="topbar-title">${escapeHtml(model.deckTitle)}</span>
          <span class="topbar-date">${escapeHtml(model.generatedDate)}</span>
        </div>
        <div class="topbar-controls">
          <button type="button" class="deck-btn" id="deck-theme-toggle" title="切换投影深色 / 白板浅色（快捷键 T）">切换深/浅色</button>
          <button type="button" class="deck-btn" id="deck-fullscreen" title="全屏投屏（快捷键 F）">全屏投屏</button>
          <button type="button" class="deck-btn" id="deck-prev" title="上一页（快捷键 ←）">← 上一页</button>
          <span id="deck-counter" class="topbar-date">1 / ${totalSlides}</span>
          <button type="button" class="deck-btn" id="deck-next" title="下一页（快捷键 →）">下一页 →</button>
        </div>
      </header>

      <main class="deck-stage">
        ${slidesHtml.join("\n")}
      </main>

      <footer class="deck-footer">
        <span id="deck-slide-title" class="topbar-date">${escapeHtml(slideTitles[0] ?? "")}</span>
        <div class="slide-dots" role="tablist" aria-label="课件目录快捷跳转">
          ${slideTitles.map((title, idx) => `<button type="button" class="slide-dot ${idx === 0 ? "is-active" : ""}" title="${escapeHtml(title)}">${idx + 1}</button>`).join("")}
        </div>
        <div class="progress-track" aria-hidden="true"><div id="deck-progress-fill" class="progress-fill"></div></div>
      </footer>
    </div>
    <script>${script}</script>
  </body></html>`;
}

export async function generateClassMisconceptionDeck(
  template: AnalyticsTemplateSnapshot,
  options: ClassMisconceptionDeckOptions = {}
): Promise<{
  model: ClassMisconceptionDeckModel;
  html: string;
  suggestedFileName: string;
}> {
  const model = await buildClassMisconceptionDeckModel(template, options);
  const html = renderClassMisconceptionDeckHtml(model);
  const safeTitle = (template.title || "班级错题").replace(/[\\/:*?"<>|]/g, "_").slice(0, 36);
  const safeClass = model.className
    ? `_${model.className.replace(/[\\/:*?"<>|]/g, "_").slice(0, 20)}`
    : "";
  return {
    model,
    html,
    suggestedFileName: `${safeTitle}${safeClass}_班级匿名错题讲评投屏包.html`
  };
}
