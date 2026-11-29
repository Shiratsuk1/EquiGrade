import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BookOpen,
  Check,
  ChevronDown,
  Clock,
  Columns2,
  Compass,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  History,
  Lightbulb,
  LoaderCircle,
  Presentation,
  Printer,
  RefreshCw,
  Sparkles,
  Target,
  Timer,
  TrendingDown,
  X
} from "lucide-react";
import type { AnalyticsPdfExportMode, ElectronHostBridge } from "../shared/electron";
import { truncateMathSafeProse } from "../shared/analyticsProse";
import { buildReadableFallbackText } from "./math";
import {
  WRONG_ANSWER_CATEGORY_LABELS,
  type AnalyticsEvidenceSample,
  type ClusterStudentProcessTrace,
  type CohortAnalyticsL2Briefing,
  type CohortAnalyticsOverviewItem,
  type CohortAnalyticsOverviewResponse,
  type CohortAnalyticsPayload,
  type CrossCohortWeaknessSummaryItem,
  type DeepDiagnosisEvidenceAnchor,
  type DeepDiagnosisVerifiedFinding,
  type DiscriminationTier,
  type SubquestionDiagnostic,
  type SubquestionPedagogicalInsight,
  type WrongAnswerCategory
} from "../shared/types";
import {
  buildSuggestedAnalyticsPdfFileName,
  formatExportedByteSize
} from "./analytics/AnalyticsPrintReportPage";
import "./analytics/analyticsPrint.css";
import { CohortEvidenceReport } from "./analytics/CohortEvidenceReport";
import {
  buildRealSampleLookup,
  DeepDiagnosisView,
  getSubjectDisplayName,
  LegacyV2UpgradeBanner,
  resolveRealSampleFromAnchor,
  resolveRealSampleFromEvidencePhoto,
  SampleReliabilityStrip,
  sanitizeDeepDiagnosisDisplayText
} from "./analytics/DeepDiagnosisView";
import { ScorePointMasteryTable } from "./analytics/ScorePointMasteryTable";
import {
  buildMarkdownHandout,
  buildPrintableHtmlHandout,
  findClusterReview,
  findProcessReview
} from "./analytics/HandoutExporters";
import {
  ChalkboardFormula,
  formatStepBadge,
  formatSubquestionHeading,
  humanizeAnalyticsSchemaLeaks,
  PedagogicalMathProse
} from "./analytics/PedagogicalMathProse";
import {
  ClassroomProjectorModal,
  CompactSampleEvidenceChip,
  OpticalSampleThumbnail,
  VariantQuizProjectorModal,
  type ProjectorDeckItem
} from "./analytics/ProjectorModals";
import {
  CommercialReportExportModal,
  type CommercialReportExportKind
} from "./analytics/CommercialReportExportModal";
import { BatchSliceSelector } from "./analytics/BatchSliceSelector";
import {
  buildSideBySideContrastCases,
  SideBySideContrastBoard
} from "./analytics/SideBySideContrastBoard";
import { api } from "./api";
import { pushRoute, replaceRoute } from "./navigation";

export { buildMarkdownHandout, buildPrintableHtmlHandout };

const HANDOUT_WRONG_CLUSTER_LIMIT = 4;
const HANDOUT_PROCESS_CLUSTER_LIMIT = 3;
const HANDOUT_SAMPLES_PER_GROUP = 2;

export function buildProjectorDeck(payload: CohortAnalyticsPayload | null): ProjectorDeckItem[] {
  if (!payload) return [];
  const deck: ProjectorDeckItem[] = [];
  for (const [sqIdx, sq] of payload.l1.subquestions.entries()) {
    const heading = formatSubquestionHeading(sq.title, sqIdx);
    const cleanSubqTitle = `${heading.badge} ${heading.displayTitle}`;
    const refText = sq.referenceAnswers.join(" / ");
    const sqInsight = payload.l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);

    for (const [cIdx, cluster] of sq.topWrongClusters.slice(0, HANDOUT_WRONG_CLUSTER_LIMIT).entries()) {
      const review = findClusterReview(sqInsight, cIdx + 1, cluster.displayExpression);
      const pillTag = buildCompactPillTag(review?.shortErrorTag, cluster.category, cluster.displayExpression);
      for (const sample of cluster.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP)) {
        const shortAnon = sample.anonymousCode.replace(/^样本\s*/, "");
        deck.push({
          pillLabel: `${heading.badge} ${pillTag} ${shortAnon}`,
          groupLabel: `${review ? humanizeAnalyticsSchemaLeaks(review.shortErrorTag) : WRONG_ANSWER_CATEGORY_LABELS[cluster.category]}（共 ${cluster.count} 人）`,
          kind: "wrong",
          subquestionTitle: cleanSubqTitle,
          referenceText: refText,
          referenceAnswers: sq.referenceAnswers,
          headlineLatex: sample.observedExpression || cluster.displayExpression,
          subtitle: `占本问错答 ${pct(cluster.shareOfWrong)} · 占全批 ${pct(cluster.shareOfCohort)}`,
          whyWrong: review?.whyWrong,
          howToLeadBack: review?.howToLeadBack,
          questionEssence: sqInsight?.questionEssenceAndOptionMap,
          sample
        });
      }
    }
    for (const [pIdx, wp] of sq.wrongProcessClusters.slice(0, HANDOUT_PROCESS_CLUSTER_LIMIT).entries()) {
      const pReview = findProcessReview(sqInsight, pIdx + 1, wp.quoteLatex);
      const shortPtTitle = truncateMathSafeProse(wp.pointTitle.trim(), 6, "") || "方程错例";
      for (const sample of wp.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP)) {
        const shortAnon = sample.anonymousCode.replace(/^样本\s*/, "");
        deck.push({
          pillLabel: `${heading.badge} ${shortPtTitle} ${shortAnon}`,
          groupLabel: `错误过程方程 · ${formatStepBadge(wp.pointId, pIdx)} ${wp.pointTitle}（共 ${wp.count} 人）`,
          kind: "wrong",
          subquestionTitle: cleanSubqTitle,
          referenceText: refText,
          referenceAnswers: sq.referenceAnswers,
          headlineLatex: wp.quoteLatex,
          subtitle: "大题关键物理方程典型错例",
          whyWrong: pReview?.whyWrong,
          howToLeadBack: pReview?.howToLeadBack,
          questionEssence: sqInsight?.questionEssenceAndOptionMap,
          sample
        });
      }
    }
    for (const sample of sq.exemplarSamples.slice(0, HANDOUT_SAMPLES_PER_GROUP)) {
      const shortAnon = sample.anonymousCode.replace(/^样本\s*/, "");
      const approachLabel = sample.solutionApproachTag
        ? humanizeAnalyticsSchemaLeaks(sample.solutionApproachTag)
        : (sample.isAlternativeMethod ? "等价物理建模示范" : "规范满分示范答卷");
      deck.push({
        pillLabel: `${heading.badge} ${sample.isAlternativeMethod ? "巧解" : "示范"} ${shortAnon}`,
        groupLabel: sample.isAlternativeMethod ? `一题多解 · ${approachLabel}` : approachLabel,
        kind: "exemplar",
        subquestionTitle: cleanSubqTitle,
        referenceText: refText,
        referenceAnswers: sq.referenceAnswers,
        headlineLatex: sample.observedExpression,
        subtitle: sample.solutionApproachHighlight
          ? humanizeAnalyticsSchemaLeaks(sample.solutionApproachHighlight)
          : `本问满分 ${sq.maxScore} 分规范参照`,
        sample
      });
    }
  }
  return deck;
}

function pct(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

function discriminationBadge(tier: DiscriminationTier, value: number | null): {
  label: string;
  tone: "good" | "ok" | "warn" | "muted";
} {
  if (value === null || tier === "insufficient_sample") {
    return { label: "样本 < 10 免算区分度", tone: "muted" };
  }
  switch (tier) {
    case "excellent":
      return { label: `区分度 D = ${value.toFixed(2)}（优良 ≥ 0.40）`, tone: "good" };
    case "good":
      return { label: `区分度 D = ${value.toFixed(2)}（良好）`, tone: "good" };
    case "acceptable":
      return { label: `区分度 D = ${value.toFixed(2)}（尚可）`, tone: "ok" };
    default:
      return { label: `区分度 D = ${value.toFixed(2)}（偏弱）`, tone: "warn" };
  }
}

function difficultyLabel(p: number): string {
  if (p < 0.35) return "高难综合";
  if (p < 0.55) return "中上难度";
  if (p < 0.75) return "适中梯度";
  return "基础巩固";
}

function categoryTone(category: WrongAnswerCategory): string {
  switch (category) {
    case "precision_or_sigfigs":
    case "unit_scale_or_order_of_magnitude":
    case "graph_drawing_defect":
      return "amber";
    case "sign_unit_or_direction":
    case "algebraic_slip_after_modeling":
      return "violet";
    case "choice_omission":
    case "mid_derivation_breakdown":
      return "blue";
    case "blank_abandoned":
      return "slate";
    case "unreadable_or_uncertain":
      return "amber";
    default:
      return "red";
  }
}

function shortCategoryPillName(category: WrongAnswerCategory): string {
  switch (category) {
    case "mid_derivation_breakdown":
      return "消元未结题";
    case "algebraic_slip_after_modeling":
      return "联立化简误";
    case "core_law_misapplied":
      return "建模受阻";
    case "unit_scale_or_order_of_magnitude":
      return "单位倍率错";
    case "precision_or_sigfigs":
      return "估读尾零误";
    case "sign_unit_or_direction":
      return "正负方向反";
    case "choice_omission":
      return "多选漏选";
    case "choice_commission":
      return "概念误选";
    case "graph_drawing_defect":
      return "描点作图误";
    case "specific_relation_error":
      return "定量推导误";
    case "blank_abandoned":
      return "空白放弃";
    case "unreadable_or_uncertain":
      return "涂抹待核";
  }
}

function buildCompactPillTag(
  shortErrorTag: string | undefined,
  category: WrongAnswerCategory,
  displayExpression: string
): string {
  if (shortErrorTag) {
    const clean = humanizeAnalyticsSchemaLeaks(shortErrorTag).replace(/[“”"'\s]/g, "");
    return clean.length <= 8 ? clean : truncateMathSafeProse(clean, 8);
  }
  const cleanExpr = displayExpression.trim();
  if (cleanExpr.length > 0 && cleanExpr.length <= 5 && !/[\\{}]/.test(cleanExpr)) {
    return `答${cleanExpr}`;
  }
  return shortCategoryPillName(category);
}


function isDescriptiveChineseClusterPhrase(expr: string): boolean {
  const cjkCount = expr.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  return cjkCount >= 5 && !/[=\\]/.test(expr);
}

function renderClusterExpression(expr: string) {
  return <PedagogicalMathProse value={expr} preferFormulaWhenPure inline />;
}

function VariantExerciseCard({
  index,
  exercise
}: {
  index: number;
  exercise: CohortAnalyticsL2Briefing["variantExercises"][number];
}) {
  const [showSolution, setShowSolution] = useState(false);
  return (
    <article className="analytics-variant-card">
      <header>
        <div>
          <span className="analytics-variant-pill">靶向变式 {index + 1}</span>
          <h4><PedagogicalMathProse value={exercise.title} inline /></h4>
        </div>
        <button
          type="button"
          className="desktop-secondary-action"
          onClick={() => setShowSolution((v) => !v)}
        >
          {showSolution ? <EyeOff size={14} /> : <Eye size={14} />}
          {showSolution ? "收起答案（课堂当堂测）" : "展开参考答案与解析"}
        </button>
      </header>
      <div className="analytics-variant-target">
        <Target size={13} />
        <span>针对短板：<PedagogicalMathProse value={exercise.targetedWeakness} inline /></span>
      </div>
      <div className="analytics-variant-problem">
        <PedagogicalMathProse value={exercise.problemStatementLatex} />
      </div>
      {showSolution && (
        <div className="analytics-variant-solution">
          <div>
            <span>参考答案</span>
            <p><PedagogicalMathProse value={exercise.referenceAnswerLatex} preferFormulaWhenPure /></p>
          </div>
          <div>
            <span>关键解析与防坑要点</span>
            <p><PedagogicalMathProse value={exercise.keyAnalysisLatex} /></p>
          </div>
        </div>
      )}
    </article>
  );
}

function ClusterTraceList({ traces }: { traces: readonly ClusterStudentProcessTrace[] }) {
  return (
    <ul className="handout-trace-list">
      {traces.slice(0, 2).map((tr) => (
        <li key={tr.recordId} className="handout-trace-item">
          <div className="trace-head">
            <strong>{tr.anonymousCode}</strong>
            <span>本问 {tr.subquestionScore}/{tr.subquestionMaxScore} 分</span>
            {tr.matchedSteps.length > 0 && (
              <em className="trace-ok">
                已写对：
                {tr.matchedSteps.map((step, sIdx) => (
                  <span key={`${sIdx}-${step}`}>
                    {sIdx > 0 ? "、" : ""}
                    <PedagogicalMathProse value={step} inline />
                  </span>
                ))}
              </em>
            )}
          </div>
          {tr.failedSteps.map((fs) => (
            <div key={`${tr.recordId}-${fs.pointId}`} className="trace-fail">
              <span className="trace-step-name"><PedagogicalMathProse value={fs.pointTitle} inline />：</span>
              {fs.studentEquation && (
                <code className="trace-eq">
                  <PedagogicalMathProse value={fs.studentEquation} preferFormulaWhenPure inline />
                </code>
              )}
              <span className="trace-diag">
                <PedagogicalMathProse value={fs.diagnosis} inline />
              </span>
            </div>
          ))}
          {tr.rawTranscriptSnippet && (
            <div className="trace-raw">
              <span className="trace-raw-label">卷面推导摘录：</span>
              <PedagogicalMathProse value={tr.rawTranscriptSnippet} inline />
              {tr.failedSteps.length === 0 && tr.omittedSteps.length > 0 && (
                <span className="trace-omitted">
                  （未切入：
                  {tr.omittedSteps.slice(0, 3).map((step, sIdx) => (
                    <span key={`${sIdx}-${step}`}>
                      {sIdx > 0 ? "、" : ""}
                      <PedagogicalMathProse value={step} inline />
                    </span>
                  ))}
                  ）
                </span>
              )}
            </div>
          )}
          {tr.failedSteps.length === 0 && !tr.rawTranscriptSnippet && tr.finalAnswerNote && (
            <div className="trace-raw">
              <span className="trace-raw-label">判分实录：</span>
              <PedagogicalMathProse value={tr.finalAnswerNote} inline />
            </div>
          )}
          {tr.failedSteps.length === 0 && !tr.rawTranscriptSnippet && !tr.finalAnswerNote && tr.omittedSteps.length > 0 && (
            <div className="trace-raw trace-bare">
              <span>
                卷面仅写出最终答案，未列出过程方程（缺：
                {tr.omittedSteps.slice(0, 3).map((step, sIdx) => (
                  <span key={`${sIdx}-${step}`}>
                    {sIdx > 0 ? "、" : ""}
                    <PedagogicalMathProse value={step} inline />
                  </span>
                ))}
                ）。
              </span>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function SubquestionDiagnosticCard({
  sq,
  subqIndex,
  insight,
  questionType,
  cohortSize,
  defaultExpanded,
  showInlineSamples = false,
  hasContrastCase = false,
  onOpenContrastForSubq,
  onOpenSampleInProjector
}: {
  sq: SubquestionDiagnostic;
  subqIndex: number;
  insight?: SubquestionPedagogicalInsight;
  questionType: "large" | "small";
  cohortSize: number;
  defaultExpanded: boolean;
  showInlineSamples?: boolean;
  hasContrastCase?: boolean;
  onOpenContrastForSubq?: (subquestionId: string) => void;
  onOpenSampleInProjector: (sample: AnalyticsEvidenceSample) => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  useEffect(() => {
    setExpanded(defaultExpanded);
  }, [defaultExpanded, sq.subquestionId]);

  const heading = formatSubquestionHeading(sq.title, subqIndex);
  const bottleneckStep = sq.points.find((p) => p.isKeyBottleneck);
  const hasSubsetSample = sq.evaluatedSampleCount > 0 && sq.evaluatedSampleCount < cohortSize;

  const blankInZero = Math.min(sq.pureBlankCount, sq.zeroSubqCount);
  const wrongZero = Math.max(0, sq.zeroSubqCount - blankInZero);
  const distributionSummary = questionType === "large"
    ? `满分 ${sq.fullSubqCount} / 部分 ${sq.partialOrStalledCount} / 零分 ${sq.zeroSubqCount}`
    : sq.partialOrStalledCount > 0
      ? `对 ${sq.fullSubqCount} / 半 ${sq.partialOrStalledCount} / 错 ${wrongZero} / 空 ${blankInZero}`
      : `对 ${sq.fullSubqCount} / 错 ${wrongZero} / 空 ${blankInZero}`;

  return (
    <section
      id={`handout-subq-${sq.subquestionId}`}
      className={`handout-subq ${expanded ? "expanded" : ""}`}
    >
      <header className="handout-subq-head" onClick={() => setExpanded((v) => !v)}>
        <div className="handout-subq-title-wrap">
          <div className="handout-subq-title-row">
            <span className="handout-subq-badge">{heading.badge}</span>
            <h4><PedagogicalMathProse value={heading.displayTitle} inline /></h4>
            {bottleneckStep && (
              <em className="analytics-dropoff-chip">
                <TrendingDown size={12} />
                薄弱步骤：<PedagogicalMathProse value={bottleneckStep.title} inline />（{pct(bottleneckStep.masteryRate, 0)}）
              </em>
            )}
            {sq.alteredToWrongCount > 0 && (
              <em className="analytics-alteration-chip">
                涂改犹疑答错 {sq.alteredToWrongCount} 人
              </em>
            )}
          </div>
          <div className="handout-subq-ref">
            <span>标准答案：</span>
            {sq.referenceAnswers.length > 0 ? (
              sq.referenceAnswers.map((ans, idx) => (
                <code key={idx} className="analytics-ref-pill">
                  <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                </code>
              ))
            ) : (
              <span>见评分细则</span>
            )}
            {hasSubsetSample && (
              <span
                className="analytics-sample-scope-chip"
                title={`本批次共 ${cohortSize} 份，其中实际包含本小问判分记录的有效样本为 ${sq.evaluatedSampleCount} 份`}
              >
                参评样本 {sq.evaluatedSampleCount} 份
              </span>
            )}
          </div>
        </div>

        <div className="handout-subq-stats">
          <div>
            <span>均分 / 满分</span>
            <strong>{sq.meanScore} / {sq.maxScore}</strong>
          </div>
          <div>
            <span>得分率</span>
            <strong className={sq.scoreRate < 0.45 ? "low" : sq.scoreRate >= 0.75 ? "high" : ""}>
              {pct(sq.scoreRate)}
            </strong>
          </div>
          <div className="stat-counts">
            <span>分布情况</span>
            <b>{distributionSummary}</b>
          </div>
          <ChevronDown size={16} className={`analytics-chevron ${expanded ? "open" : ""}`} />
        </div>
      </header>

      {expanded && (
        <div className="handout-subq-body">
          {insight && (
            <div className="handout-essence-block">
              <div className="essence-main">
                <span className="handout-subsec-kicker">
                  <Compass size={13} />
                  考点脉络与选项/步骤物理关联
                </span>
                <p><PedagogicalMathProse value={insight.questionEssenceAndOptionMap} /></p>
              </div>
              {insight.boardContrastLatex && (
                <div className="chalkboard-box compact">
                  <span>建议板书正误对照</span>
                  <div className="chalkboard-math">
                    <ChalkboardFormula value={insight.boardContrastLatex} />
                  </div>
                </div>
              )}
            </div>
          )}

          {questionType === "large" && (
            <ScorePointMasteryTable sq={sq} cohortSize={cohortSize}>
              {insight?.stepBottleneckGuidance && (
                <div className="analytics-step-guidance-callout">
                  <Lightbulb size={14} />
                  <div>
                    <strong>步骤卡点突破指引：</strong>
                    <PedagogicalMathProse value={insight.stepBottleneckGuidance} />
                  </div>
                </div>
              )}
            </ScorePointMasteryTable>
          )}

          {sq.categoryBreakdown.length > 0 && (
            <div className="handout-subblock">
              <div className="handout-subblock-head">
                <strong>本问失分结构</strong>
                <span>按扣分分值占比排序</span>
              </div>
              <div className="handout-stacked-bar" aria-label="本问失分结构比例条">
                {sq.categoryBreakdown.map((item) => (
                  <i
                    key={item.category}
                    className={`seg ${categoryTone(item.category)}`}
                    style={{ width: `${Math.max(4, item.shareOfSubquestionLoss * 100)}%` }}
                    title={`${item.label}：${item.count} 人，失 ${item.pointsLost} 分（${pct(item.shareOfSubquestionLoss)}）`}
                  />
                ))}
              </div>
              <ul className="handout-loss-legend">
                {sq.categoryBreakdown.map((item) => (
                  <li key={item.category}>
                    <span className={`legend-dot ${categoryTone(item.category)}`} aria-hidden="true" />
                    <div className="legend-body">
                      <div className="legend-head">
                        <strong>{item.label}</strong>
                        <b>{item.count} 人 · 失 {item.pointsLost} 分（{pct(item.shareOfSubquestionLoss)}）</b>
                      </div>
                      {item.specificContextHint && item.specificContextHint !== item.label && (
                        <p><PedagogicalMathProse value={item.specificContextHint} /></p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="handout-subblock">
            <div className="handout-subblock-head">
              <strong>高频错答剖析与课堂引回</strong>
              <span>
                共 {sq.statusCounts.incorrect} 份明确错答
                {sq.attemptedMissingResultCount > 0 ? ` · 另有 ${sq.attemptedMissingResultCount} 份推导未结题` : ""}
              </span>
            </div>
            {sq.topWrongClusters.length === 0 ? (
              <p className="analytics-empty-hint">
                {sq.pureBlankCount > 0
                  ? `本问主要失分来自未动笔空白放弃（${sq.pureBlankCount} 人），无集中错误表达式。`
                  : "本问暂无明确错答样本。"}
              </p>
            ) : (
              <ol className="handout-cluster-list">
                {sq.topWrongClusters.slice(0, HANDOUT_WRONG_CLUSTER_LIMIT).map((cluster, idx) => {
                  const review = findClusterReview(insight, idx + 1, cluster.displayExpression);
                  return (
                    <li key={cluster.clusterKey} className="handout-cluster-entry">
                      <div className="handout-cluster-head">
                        <div className="cluster-title-part">
                          <span className="rank">#{idx + 1}</span>
                          <div className="expr-box">
                            {renderClusterExpression(cluster.displayExpression)}
                          </div>
                          {!isDescriptiveChineseClusterPhrase(cluster.displayExpression) && (
                            <span className={`analytics-cat-pill ${categoryTone(cluster.category)}`}>
                              <PedagogicalMathProse
                                value={review
                                  ? humanizeAnalyticsSchemaLeaks(review.shortErrorTag)
                                  : (cluster.evidenceTag || WRONG_ANSWER_CATEGORY_LABELS[cluster.category])}
                                inline
                              />
                            </span>
                          )}
                        </div>
                        <div className="cluster-count-part">
                          <strong>{cluster.count} 人</strong>
                          <span>占错答 {pct(cluster.shareOfWrong)} · 全批 {pct(cluster.shareOfCohort)}</span>
                        </div>
                      </div>

                      {review ? (
                        <>
                          <div className="handout-cluster-pedagogy">
                            <p className="why-line">
                              <strong>错因剖析：</strong>
                              <PedagogicalMathProse value={review.whyWrong} />
                            </p>
                            <p className="bridge-line">
                              <strong>课堂引回：</strong>
                              <PedagogicalMathProse value={review.howToLeadBack} />
                            </p>
                          </div>
                          {cluster.studentProcessTraces && cluster.studentProcessTraces.length > 0 && (
                            <details className="handout-trace-details">
                              <summary>对照学生卷面实作轨迹（{cluster.studentProcessTraces.length} 份）</summary>
                              <ClusterTraceList traces={cluster.studentProcessTraces} />
                            </details>
                          )}
                        </>
                      ) : cluster.studentProcessTraces && cluster.studentProcessTraces.length > 0 && (
                        <div className="handout-cluster-evidence">
                          <span className="evidence-kicker">卷面作答轨迹实录</span>
                          <ClusterTraceList traces={cluster.studentProcessTraces} />
                        </div>
                      )}

                      {cluster.samples.length > 0 && (
                        showInlineSamples ? (
                          <div className="analytics-sample-strip">
                            {cluster.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                              <OpticalSampleThumbnail
                                key={sample.recordId}
                                sample={sample}
                                badgeText="错例手写特写"
                                tone="wrong"
                                onInspect={onOpenSampleInProjector}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="handout-specimen-row">
                            <span className="specimen-label">原卷实证：</span>
                            <div className="analytics-evidence-chips">
                              {cluster.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                                <CompactSampleEvidenceChip
                                  key={sample.recordId}
                                  sample={sample}
                                  badgeText="错例"
                                  tone="wrong"
                                  onInspect={onOpenSampleInProjector}
                                />
                              ))}
                            </div>
                          </div>
                        )
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          {sq.wrongProcessClusters.length > 0 && (
            <div className="handout-subblock">
              <div className="handout-subblock-head">
                <strong>高频错误过程方程原迹</strong>
                <span>大题建模步骤错例</span>
              </div>
              <div className="handout-process-list">
                {sq.wrongProcessClusters.slice(0, HANDOUT_PROCESS_CLUSTER_LIMIT).map((wp, idx) => {
                  const pReview = findProcessReview(insight, idx + 1, wp.quoteLatex);
                  return (
                    <div key={`${wp.pointId}-${idx}`} className="handout-process-entry">
                      <div className="process-head">
                        <span className="analytics-pt-badge">
                          {formatStepBadge(wp.pointId, idx)} · <PedagogicalMathProse value={wp.pointTitle} inline />
                        </span>
                        <code><PedagogicalMathProse value={wp.quoteLatex} preferFormulaWhenPure inline /></code>
                        <b>{wp.count} 人</b>
                      </div>
                      {pReview && (
                        <div className="handout-cluster-pedagogy compact">
                          <p className="why-line"><strong>错因：</strong><PedagogicalMathProse value={pReview.whyWrong} /></p>
                          <p className="bridge-line"><strong>引回：</strong><PedagogicalMathProse value={pReview.howToLeadBack} /></p>
                        </div>
                      )}
                      {wp.samples.length > 0 && (
                        showInlineSamples ? (
                          <div className="analytics-sample-strip">
                            {wp.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                              <OpticalSampleThumbnail
                                key={`${wp.pointId}-${sample.recordId}`}
                                sample={sample}
                                badgeText="错误方程原迹"
                                tone="wrong"
                                onInspect={onOpenSampleInProjector}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="handout-specimen-row">
                            <span className="specimen-label">原卷实证：</span>
                            <div className="analytics-evidence-chips">
                              {wp.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                                <CompactSampleEvidenceChip
                                  key={`${wp.pointId}-${sample.recordId}`}
                                  sample={sample}
                                  badgeText="错式"
                                  tone="wrong"
                                  onInspect={onOpenSampleInProjector}
                                />
                              ))}
                            </div>
                          </div>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {((sq.solutionApproaches && sq.solutionApproaches.length > 0) || sq.exemplarSamples.length > 0) && (
            <div className="handout-exemplar-bar">
              <div className="exemplar-bar-head">
                <strong><Award size={14} /> 一题多解巧解归类与满分示范</strong>
                <div className="exemplar-bar-actions">
                  <span>已脱敏，点击即可课堂白板投屏对照</span>
                  {hasContrastCase && onOpenContrastForSubq && (
                    <button
                      type="button"
                      className="handout-mini-btn exemplar-contrast-btn"
                      onClick={() => onOpenContrastForSubq(sq.subquestionId)}
                    >
                      <Columns2 size={11} />
                      左错右优同屏对比
                    </button>
                  )}
                </div>
              </div>

              {sq.solutionApproaches && sq.solutionApproaches.length > 0 ? (
                <div className="solution-approach-grid">
                  {sq.solutionApproaches.map((approach) => {
                    const cleanLabel = humanizeAnalyticsSchemaLeaks(approach.label);
                    return (
                      <div
                        key={approach.approachKey}
                        className={`solution-approach-card ${approach.isAlternative ? "is-alt" : "is-std"}`}
                      >
                        <div className="approach-card-head">
                          <span
                            className={`approach-tag-pill ${approach.isAlternative ? "is-alt" : "is-std"}`}
                            title={buildReadableFallbackText(cleanLabel)}
                          >
                            {approach.isAlternative ? <Sparkles size={11} /> : <Award size={11} />}
                            <span className="approach-tag-text"><PedagogicalMathProse value={cleanLabel} inline /></span>
                          </span>
                          <span className="approach-count">
                            {approach.count} 人（占满分 {pct(approach.shareOfFullScore, 0)}）
                          </span>
                        </div>
                        <p className="approach-highlight">
                          <PedagogicalMathProse value={approach.highlight} inline />
                        </p>
                        {approach.samples.length > 0 && (
                          showInlineSamples ? (
                            <div className="analytics-sample-strip">
                              {approach.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                                <OpticalSampleThumbnail
                                  key={sample.recordId}
                                  sample={sample}
                                  badgeText={approach.isAlternative ? "巧解示范" : "满分示范"}
                                  tone="exemplar"
                                  onInspect={onOpenSampleInProjector}
                                />
                              ))}
                            </div>
                          ) : (
                            <div className="analytics-evidence-chips">
                              {approach.samples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                                <CompactSampleEvidenceChip
                                  key={sample.recordId}
                                  sample={sample}
                                  badgeText={approach.isAlternative ? "巧解" : "满分"}
                                  tone="exemplar"
                                  onInspect={onOpenSampleInProjector}
                                />
                              ))}
                            </div>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : showInlineSamples ? (
                <div className="analytics-sample-strip">
                  {sq.exemplarSamples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                    <OpticalSampleThumbnail
                      key={sample.recordId}
                      sample={sample}
                      badgeText={sample.solutionApproachTag || (sample.isAlternativeMethod ? "等价巧解示范" : "满分规范示范")}
                      tone="exemplar"
                      onInspect={onOpenSampleInProjector}
                    />
                  ))}
                </div>
              ) : (
                <div className="analytics-evidence-chips">
                  {sq.exemplarSamples.slice(0, HANDOUT_SAMPLES_PER_GROUP).map((sample) => (
                    <CompactSampleEvidenceChip
                      key={sample.recordId}
                      sample={sample}
                      badgeText={sample.solutionApproachTag || (sample.isAlternativeMethod ? "等价巧解" : "满分示范")}
                      tone="exemplar"
                      onInspect={onOpenSampleInProjector}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function LearningAnalyticsPage({
  templateId,
  activeTemplateId
}: {
  templateId?: string;
  activeTemplateId?: string;
}) {
  const [overview, setOverview] = useState<CohortAnalyticsOverviewItem[]>([]);
  const [crossWeaknesses, setCrossWeaknesses] = useState<CrossCohortWeaknessSummaryItem[]>([]);
  const [expandedRadarKey, setExpandedRadarKey] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>(templateId || "");
  const [showMinorTemplates, setShowMinorTemplates] = useState(false);
  const [showInlineSamples, setShowInlineSamples] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [publishedPayload, setPayload] = useState<CohortAnalyticsPayload | null>(null);
  const [selectedBriefingVersion, setSelectedBriefingVersion] = useState("");
  const payload = useMemo(() => {
    const archived = publishedPayload?.previousBriefings?.find(({ briefing }) => briefing.generatedAt === selectedBriefingVersion);
    return publishedPayload && archived
      ? { ...publishedPayload, l2: archived.briefing, isL2Stale: archived.isStale }
      : publishedPayload;
  }, [publishedPayload, selectedBriefingVersion]);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [generatingL2, setGeneratingL2] = useState(false);
  const [exportingPdfMode, setExportingPdfMode] = useState<AnalyticsPdfExportMode | null>(null);
  const [exportedPdfNotice, setExportedPdfNotice] = useState<{
    filePath: string;
    fileName: string;
    bytes?: number;
  } | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [error, setError] = useState("");
  const [projectorState, setProjectorState] = useState<{
    deck: readonly ProjectorDeckItem[];
    initialIndex: number;
  } | null>(null);
  const [contrastBoardState, setContrastBoardState] = useState<{
    initialIndex: number;
  } | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    const raw = new URLSearchParams(window.location.search).get("batches");
    return raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  });
  const [quizProjectorOpen, setQuizProjectorOpen] = useState(false);
  const [commercialExportKind, setCommercialExportKind] = useState<CommercialReportExportKind | null>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuFloatingRef = useRef<HTMLDivElement>(null);
  const [exportMenuStyle, setExportMenuStyle] = useState<{
    top?: number;
    bottom?: number;
    right: number;
    maxHeight: number;
  }>({ top: 120, right: 24, maxHeight: 420 });

  const [versionMenuOpen, setVersionMenuOpen] = useState(false);
  const versionMenuRef = useRef<HTMLDivElement | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const detailAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    detailAbortRef.current?.abort();
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!versionMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!versionMenuRef.current?.contains(event.target as Node)) {
        setVersionMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [versionMenuOpen]);

  const updateExportMenuPosition = useCallback(() => {
    const anchor = exportMenuRef.current;
    if (!anchor || typeof window === "undefined") return;
    const rect = anchor.getBoundingClientRect();
    const statusBarReserve = 34;
    const topNavReserve = 54;
    const spaceBelow = window.innerHeight - statusBarReserve - rect.bottom;
    const spaceAbove = rect.top - topNavReserve;
    const right = Math.max(12, Math.round(window.innerWidth - rect.right));

    if (spaceBelow < 350 && spaceAbove > spaceBelow) {
      setExportMenuStyle({
        bottom: Math.round(window.innerHeight - rect.top + 6),
        right,
        maxHeight: Math.max(200, Math.round(spaceAbove - 10))
      });
    } else {
      setExportMenuStyle({
        top: Math.round(rect.bottom + 6),
        right,
        maxHeight: Math.max(200, Math.round(spaceBelow - 10))
      });
    }
  }, []);

  useEffect(() => {
    if (!exportMenuOpen) return;
    updateExportMenuPosition();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !exportMenuRef.current?.contains(target) &&
        !exportMenuFloatingRef.current?.contains(target)
      ) {
        setExportMenuOpen(false);
      }
    };
    const onScrollOrResize = (event: Event) => {
      if (exportMenuFloatingRef.current && event.target instanceof Node && exportMenuFloatingRef.current.contains(event.target)) {
        return;
      }
      updateExportMenuPosition();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [exportMenuOpen, updateExportMenuPosition]);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setError("");
    try {
      const res = await api<CohortAnalyticsOverviewResponse>("/api/analytics/overview");
      const list = res.cohorts ?? [];
      setOverview(list);
      setCrossWeaknesses(res.crossCohortWeaknesses ?? []);
      setSelectedId((current) => {
        if (templateId && list.some((item) => item.templateId === templateId)) {
          return templateId;
        }
        if (current && list.some((item) => item.templateId === current)) {
          return current;
        }
        if (activeTemplateId) {
          const activeItem = list.find((item) => item.templateId === activeTemplateId && item.sampleCount > 0 && !item.builtIn);
          if (activeItem) return activeItem.templateId;
        }
        const bestWithSamples = list.find((item) => !item.builtIn && item.sampleCount > 0) ?? list[0];
        return bestWithSamples?.templateId ?? "";
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "学情批次总览加载失败");
    } finally {
      setLoadingOverview(false);
    }
  }, [activeTemplateId, templateId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (templateId) {
      setSelectedId(templateId);
      const rawBatches = typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("batches")
        : null;
      setSelectedBatchIds(rawBatches ? rawBatches.split(",").map((s) => s.trim()).filter(Boolean) : []);
      setContrastBoardState(null);
      setProjectorState(null);
    }
  }, [templateId]);

  // 同步当前已选模板与分班切片到 URL（确保点击「完整原卷」跳走再返回后完整保留上下文）
  useEffect(() => {
    if (!selectedId || typeof window === "undefined") return;
    if (!window.location.pathname.startsWith("/analytics")) return;
    const params = new URLSearchParams(window.location.search);
    params.set("electron", "1");
    if (selectedBatchIds.length > 0) {
      params.set("batches", selectedBatchIds.join(","));
    } else {
      params.delete("batches");
    }
    const targetUrl = `/analytics/${encodeURIComponent(selectedId)}?${params.toString()}`;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl !== targetUrl) {
      replaceRoute(targetUrl);
    }
  }, [selectedId, selectedBatchIds]);

  const loadDetail = useCallback(async (id: string, batchIds: readonly string[] = []) => {
    if (!id) return;
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const seq = ++detailSeqRef.current;
    setLoadingDetail(true);
    setError("");
    try {
      const qs = batchIds.length > 0 ? `?batchIds=${encodeURIComponent(batchIds.join(","))}` : "";
      const next = await api<CohortAnalyticsPayload>(
        `/api/templates/${encodeURIComponent(id)}/analytics${qs}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted || seq !== detailSeqRef.current || selectedIdRef.current !== id) {
        return;
      }
      setPayload(next);
    } catch (reason) {
      if (controller.signal.aborted || seq !== detailSeqRef.current || selectedIdRef.current !== id) {
        return;
      }
      setError(reason instanceof Error ? reason.message : "单题学情详情加载失败");
    } finally {
      if (seq === detailSeqRef.current) {
        setLoadingDetail(false);
      }
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId, selectedBatchIds);
    }
  }, [selectedId, selectedBatchIds, loadDetail]);

  const selectTemplate = (id: string) => {
    if (id === selectedId) void loadDetail(id, selectedBatchIds);
    selectedIdRef.current = id;
    setSelectedId(id);
    setSelectedBatchIds([]);
    setSelectedBriefingVersion("");
    setExportedPdfNotice(null);
    pushRoute(`/analytics/${encodeURIComponent(id)}?electron=1`);
  };

  const handleSelectBatchIds = useCallback((nextBatchIds: string[]) => {
    setSelectedBatchIds(nextBatchIds);
  }, []);

  const handleRenameBatch = useCallback(async (batchId: string, customName: string) => {
    const targetTemplateId = selectedIdRef.current;
    if (!targetTemplateId) return;
    setError("");
    try {
      const updated = await api<CohortAnalyticsPayload>(
        `/api/templates/${encodeURIComponent(targetTemplateId)}/analytics/batches`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            batchId,
            customName,
            selectedBatchIds
          })
        }
      );
      if (selectedIdRef.current === targetTemplateId) {
        setPayload(updated);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存自定义班级批次名称失败");
    }
  }, [selectedBatchIds]);

  const triggerGenerateL2 = async () => {
    const targetTemplateId = selectedIdRef.current;
    if (!targetTemplateId || generatingL2) return;
    setGeneratingL2(true);
    setError("");
    try {
      const next = await api<CohortAnalyticsPayload>(
        `/api/templates/${encodeURIComponent(targetTemplateId)}/analytics/generate-l2`,
        { method: "POST" }
      );
      if (selectedIdRef.current === targetTemplateId) {
        setPayload(next);
        setSelectedBriefingVersion("");
      }
      void loadOverview();
    } catch (reason) {
      if (selectedIdRef.current === targetTemplateId) {
        setError(reason instanceof Error ? reason.message : "深度学情讲评教案生成失败");
      }
    } finally {
      setGeneratingL2(false);
    }
  };

  const projectorDeck = useMemo(() => buildProjectorDeck(payload), [payload]);
  const contrastCases = useMemo(() => buildSideBySideContrastCases(payload), [payload]);
  const sampleLookup = useMemo(() => buildRealSampleLookup(payload), [payload]);

  const openSampleInProjector = useCallback((sample: AnalyticsEvidenceSample) => {
    const initialIndex = projectorDeck.findIndex(
      (item) => item.sample === sample || (sample.recordId && item.sample.recordId === sample.recordId)
    );
    if (initialIndex >= 0) {
      setProjectorState({ deck: projectorDeck, initialIndex });
      return;
    }
    if (!payload) return;
    const fallbackItem: ProjectorDeckItem = {
      pillLabel: sample.anonymousCode || "匿名样本",
      groupLabel: "卷面实证原卷",
      kind: sample.subquestionMaxScore > 0 && sample.subquestionScore >= sample.subquestionMaxScore ? "exemplar" : "wrong",
      subquestionTitle: payload.l1.templateTitle,
      referenceText: "",
      headlineLatex: sample.observedExpression,
      subtitle: `本问 ${sample.subquestionScore}/${sample.subquestionMaxScore} 分 · 总分 ${sample.totalScore}/${sample.totalMaxScore} 分`,
      sample
    };
    setProjectorState({ deck: [fallbackItem, ...projectorDeck], initialIndex: 0 });
  }, [projectorDeck, payload]);

  const openAnchorInProjector = useCallback((
    anchor: DeepDiagnosisEvidenceAnchor,
    finding: DeepDiagnosisVerifiedFinding
  ) => {
    if (!payload) return;
    const deep = payload.l2?.deepDiagnosis;
    const resolveLeadBackForAnchor = (
      a: DeepDiagnosisEvidenceAnchor,
      f: DeepDiagnosisVerifiedFinding
    ): string | undefined => {
      const matchedStep = deep?.lectureSteps?.find(
        (step) => step.targetFindingIds.includes(f.findingId) || step.contrastExampleRecordIds.includes(a.recordId)
      );
      if (matchedStep?.classroomQuestion?.trim()) {
        return sanitizeDeepDiagnosisDisplayText(matchedStep.classroomQuestion);
      }
      if (matchedStep?.boardAction?.trim()) {
        return sanitizeDeepDiagnosisDisplayText(matchedStep.boardAction);
      }
      const matchedPair = deep?.contrastPairs?.find(
        (pair) => pair.recordIdA === a.recordId || pair.recordIdB === a.recordId || pair.subquestionId === a.subquestionId
      );
      if (matchedPair?.teachingPrompt?.trim()) {
        return sanitizeDeepDiagnosisDisplayText(matchedPair.teachingPrompt);
      }
      const matchedIntervention = deep?.stratifiedInterventions?.find(
        (inv) => inv.targetRecordIds.includes(a.recordId)
      );
      if (matchedIntervention?.interventionGoal?.trim()) {
        return sanitizeDeepDiagnosisDisplayText(
          `${matchedIntervention.interventionGoal}${matchedIntervention.expectedCheck ? `；验收要点：${matchedIntervention.expectedCheck}` : ""}`
        );
      }
      const sqInsight = payload.l2?.subquestionInsights.find((s) => s.subquestionId === a.subquestionId);
      const leadCandidate =
        sqInsight?.clusterReviews[0]?.howToLeadBack
        || sqInsight?.stepBottleneckGuidance
        || payload.l2?.commonWeaknesses[0]?.teachingPrescription;
      return leadCandidate ? sanitizeDeepDiagnosisDisplayText(leadCandidate) : undefined;
    };

    const anchorDeck: ProjectorDeckItem[] = [];
    for (const f of deep?.verifiedFindings ?? [finding]) {
      for (const a of f.evidenceAnchors) {
        const realSample = resolveRealSampleFromAnchor(a, payload.l1, sampleLookup);
        if (!realSample.cropImageUrl && !realSample.fullImageUrl) continue;
        const sqIdx = payload.l1.subquestions.findIndex((s) => s.subquestionId === a.subquestionId);
        const sq = sqIdx >= 0 ? payload.l1.subquestions[sqIdx] : undefined;
        const heading = sq ? formatSubquestionHeading(sq.title, sqIdx) : formatSubquestionHeading(a.subquestionId, 0);
        const sanitizedQuote = sanitizeDeepDiagnosisDisplayText(a.quote || realSample.observedExpression);
        anchorDeck.push({
          pillLabel: `${heading.badge} ${realSample.anonymousCode.replace(/^样本\s*/, "")}`,
          groupLabel: sanitizeDeepDiagnosisDisplayText(f.title),
          kind: a.role === "contrast_positive" ? "exemplar" : "wrong",
          subquestionTitle: `${heading.badge} ${heading.displayTitle}`,
          referenceText: sq?.referenceAnswers.join(" / ") ?? "",
          headlineLatex: sanitizedQuote,
          subtitle: `覆盖 ${f.reportedAffectedCount}/${f.denominatorCount} 人（${sanitizeDeepDiagnosisDisplayText(f.denominatorLabel)}）`,
          whyWrong: a.note
            ? sanitizeDeepDiagnosisDisplayText(a.note)
            : sanitizeDeepDiagnosisDisplayText(f.mechanismAnalysis),
          howToLeadBack: resolveLeadBackForAnchor(a, f),
          sample: realSample
        });
      }
    }
    const sanitizedTargetQuote = sanitizeDeepDiagnosisDisplayText(anchor.quote);
    const targetIdx = anchorDeck.findIndex(
      (item) => item.sample.recordId === anchor.recordId && item.headlineLatex === (sanitizedTargetQuote || item.sample.observedExpression)
    );
    if (targetIdx >= 0) {
      setProjectorState({ deck: anchorDeck, initialIndex: targetIdx });
      return;
    }
    const resolved = resolveRealSampleFromAnchor(anchor, payload.l1, sampleLookup);
    openSampleInProjector(resolved);
  }, [payload, sampleLookup, openSampleInProjector]);

  const openContrastForSubq = useCallback((subquestionId?: string) => {
    if (contrastCases.length === 0) return;
    const foundIdx = subquestionId
      ? contrastCases.findIndex((c) => c.subquestionId === subquestionId)
      : 0;
    setContrastBoardState({ initialIndex: foundIdx >= 0 ? foundIdx : 0 });
  }, [contrastCases]);

  const openContrastByPairId = useCallback((pairId: string, fallbackSubquestionId?: string) => {
    if (contrastCases.length === 0) return;
    const byPair = contrastCases.findIndex((c) => c.pairId === pairId);
    if (byPair >= 0) {
      setContrastBoardState({ initialIndex: byPair });
      return;
    }
    openContrastForSubq(fallbackSubquestionId);
  }, [contrastCases, openContrastForSubq]);

  const triggerExportPdf = async (mode: AnalyticsPdfExportMode) => {
    if (!payload || exportingPdfMode) return;
    setExportMenuOpen(false);
    setError("");

    const host = (window as Window & { electronHost?: ElectronHostBridge }).electronHost;
    const briefingVersion = payload.l2?.generatedAt;
    if (!host?.exportAnalyticsPdf) {
      window.open(
        `/analytics-print/${encodeURIComponent(payload.l1.templateId)}/${mode}?electron=1&autoprint=1${briefingVersion ? `&briefingVersion=${encodeURIComponent(briefingVersion)}` : ""}`,
        "_blank"
      );
      return;
    }

    setExportingPdfMode(mode);
    try {
      const res = await host.exportAnalyticsPdf({
        templateId: payload.l1.templateId,
        briefingVersion,
        mode,
        suggestedFileName: buildSuggestedAnalyticsPdfFileName(payload.l1.templateTitle, mode)
      });
      if (res.canceled) {
        return;
      }
      if (!res.ok || !res.filePath) {
        setError(res.message || "导出 A4 PDF 失败，请稍后重试");
        return;
      }
      const fileName = res.filePath.split(/[\\/]/).pop() || res.filePath;
      setExportedPdfNotice({
        filePath: res.filePath,
        fileName,
        bytes: res.bytes
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导出 A4 PDF 失败");
    } finally {
      setExportingPdfMode(null);
    }
  };

  const downloadHtmlHandout = (mode: "student_worksheet" | "teacher_guide") => {
    if (!payload) return;
    const html = buildPrintableHtmlHandout({ l1: payload.l1, l2: payload.l2, mode });
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeTitle = payload.l1.templateTitle.replace(/[\\/:*?"<>|]/g, "_").slice(0, 48);
    link.href = url;
    link.download = mode === "student_worksheet"
      ? `${safeTitle}_学生课后5分钟靶向微练单(可打印无答案版).html`
      : `${safeTitle}_教师讲评备课详案(可打印含答案版).html`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setExportMenuOpen(false);
  };

  const exportMarkdown = () => {
    if (!payload) return;
    const md = buildMarkdownHandout(payload.l1, payload.l2);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeTitle = payload.l1.templateTitle.replace(/[\\/:*?"<>|]/g, "_").slice(0, 48);
    link.href = url;
    link.download = `${safeTitle}_学情诊断与讲评讲义.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setExportMenuOpen(false);
  };

  const copyMarkdown = async () => {
    if (!payload) return;
    const md = buildMarkdownHandout(payload.l1, payload.l2);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMarkdown(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedMarkdown(false);
      }, 2200);
    } catch {
      setError("复制到剪贴板失败，请改用「下载原始 Markdown 讲义」");
    }
  };

  if (loadingOverview && !overview.length) {
    return (
      <div className="desktop-loading">
        <LoaderCircle className="spin" size={18} />
        正在加载阅卷批次与共性学情总览
      </div>
    );
  }

  const nonBuiltInOverview = overview.filter((item) => !item.builtIn || item.templateId === selectedId);
  const primaryCohorts = nonBuiltInOverview.filter((item) => item.sampleCount >= 10 || item.templateId === selectedId);
  const minorCohortsCount = Math.max(0, nonBuiltInOverview.length - primaryCohorts.length);
  const displayedCohorts = showMinorTemplates || primaryCohorts.length === 0 ? nonBuiltInOverview : primaryCohorts;

  const l1 = payload?.l1;
  const l2 = payload?.l2 ?? null;
  const evidenceEdition = payload?.evidenceEdition?.generatedAt === l2?.generatedAt ? payload?.evidenceEdition : undefined;
  const hasDeepDiagnosisSection = Boolean(
    l2?.deepDiagnosis
    || (l1?.sameScoreDivergentClusters && l1.sameScoreDivergentClusters.length > 0)
    || (l1?.crossSubquestionDependencies?.some((edge) => !edge.isZeroVariance && edge.sampleDenom > 0))
  );
  const subjectDisplayName = getSubjectDisplayName(l1?.subjectId);
  const materials = payload?.materials;
  const hasMaterials = Boolean(
    materials && (materials.questionText.trim() || materials.referenceText.trim() || materials.questionImages.length || materials.referenceImages.length)
  );
  const preferOriginalImageFirstInDrawer = Boolean(
    materials && materials.questionImages.length > 0 && !materials.hasDedicatedQuestionText
  );
  const discInfo = l1 ? discriminationBadge(l1.discriminationTier, l1.discriminationIndex) : null;
  const maxBucketCount = l1 ? Math.max(1, ...l1.scoreHistogram.map((b) => b.count)) : 1;
  const totalLectureMinutes = l2
    ? l2.lectureScript.reduce((sum, item) => sum + item.suggestedMinutes, 0)
    : 0;
  const headlineBottleneck = l2?.commonWeaknesses[0]
    ? `${l2.commonWeaknesses[0].specificWeaknessTitle}（${l2.commonWeaknesses[0].evidenceSummary}）`
    : l1?.primaryBottleneckSummary ?? "";
  const portalTarget = typeof document !== "undefined"
    ? (document.querySelector(".desktop-shell") ?? document.body)
    : null;

  const jumpToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="desktop-page-body analytics-workspace">
      {error && (
        <div className="desktop-error-state">
          <AlertTriangle size={17} />
          <span>{error}</span>
          {/模型配置|API Key|模型/.test(error) && <a href="/models?electron=1">检查模型服务设置</a>}
        </div>
      )}

      {exportedPdfNotice && (
        <div className="analytics-pdf-export-banner" role="status">
          <div className="banner-main">
            <Check size={16} className="banner-check" />
            <span>
              已导出 A4 PDF：<strong>{exportedPdfNotice.fileName}</strong>
              {exportedPdfNotice.bytes ? `（${formatExportedByteSize(exportedPdfNotice.bytes)}）` : ""}
            </span>
          </div>
          <div className="banner-actions">
            <button
              type="button"
              className="desktop-secondary-action"
              onClick={() => {
                void (window as Window & { electronHost?: ElectronHostBridge }).electronHost?.revealExportedPdf?.(
                  exportedPdfNotice.filePath
                );
              }}
            >
              <FolderOpen size={14} />
              在文件夹中显示
            </button>
            <button
              type="button"
              className="banner-close"
              aria-label="关闭导出提示"
              onClick={() => setExportedPdfNotice(null)}
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      <div className="analytics-reader-shell">
        {/* 窄屏顶部紧凑切换条（< 1240px 显示） */}
        <div className="handout-narrow-bar">
          <div className="handout-narrow-picker">
            <label>
              <span>考题讲义：</span>
              <select
                value={selectedId}
                onChange={(e) => selectTemplate(e.target.value)}
                aria-label="选择已批考题讲义"
              >
                {displayedCohorts.map((item) => (
                  <option key={item.templateId} value={item.templateId}>
                    [{item.questionType === "small" ? "小题" : "大题"}] {item.title}（{item.sampleCount}份{item.hasL2Briefing ? " · 已诊" : ""}）
                  </option>
                ))}
              </select>
            </label>
            {minorCohortsCount > 0 && (
              <button
                type="button"
                className="handout-mini-btn"
                onClick={() => setShowMinorTemplates((v) => !v)}
              >
                {showMinorTemplates ? "仅主力题" : `全部 +${minorCohortsCount}`}
              </button>
            )}
          </div>
          {l1 && l1.sampleCount > 0 && (
            <nav className="handout-narrow-toc" aria-label="讲义章节快捷跳转">
              <button type="button" onClick={() => jumpToSection("handout-sec-overview")}>一 定调</button>
              {hasDeepDiagnosisSection && (
                <button type="button" onClick={() => jumpToSection("handout-sec-deep-diagnosis")}>深诊</button>
              )}
              {hasMaterials && (
                <button type="button" onClick={() => jumpToSection("handout-sec-question")}>二 原题</button>
              )}
              <button type="button" onClick={() => jumpToSection("handout-sec-subquestions")}>三 逐问</button>
              <button type="button" onClick={() => jumpToSection("handout-sec-variants")}>四 变式</button>
            </nav>
          )}
        </div>

        {/* 左侧常驻阅读大纲 + 考题目录栏 */}
        <aside className="handout-sidebar" aria-label="讲义目录与考题切换">
          {l1 && l1.sampleCount > 0 && (
            <nav className="handout-sidebar-card handout-toc" aria-label="本篇讲义目录">
              <div className="handout-sidebar-head">
                <strong>本篇讲义目录</strong>
              </div>
              <ul className="handout-toc-list">
                <li>
                  <button type="button" onClick={() => jumpToSection("handout-sec-overview")}>
                    一、学情定调与讲评主线
                  </button>
                </li>
                {hasDeepDiagnosisSection && (
                  <li>
                    <button type="button" onClick={() => jumpToSection("handout-sec-deep-diagnosis")}>
                      深度认知诊断与隐性分层
                    </button>
                  </li>
                )}
                {hasMaterials && (
                  <li>
                    <button type="button" onClick={() => jumpToSection("handout-sec-question")}>
                      {evidenceEdition ? "二、原题装置与评分标准" : "二、原题与参考解答"}
                    </button>
                  </li>
                )}
                <li>
                  <button type="button" onClick={() => jumpToSection("handout-sec-subquestions")}>
                    {evidenceEdition ? "三、逐问卷面实证与课堂引回" : "三、逐问解剖与错因引回"}
                  </button>
                  {l1.subquestions.length > 0 && (
                    <ul className="handout-toc-sublist">
                      {l1.subquestions.map((sq, idx) => {
                        const h = formatSubquestionHeading(sq.title, idx);
                        return (
                          <li key={sq.subquestionId}>
                            <button type="button" onClick={() => jumpToSection(`handout-subq-${sq.subquestionId}`)}>
                              <span className="toc-subq-name">
                                {h.badge} <PedagogicalMathProse value={h.displayTitle} inline />
                              </span>
                              <em className={sq.scoreRate < 0.45 ? "low" : sq.scoreRate >= 0.75 ? "high" : ""}>
                                {pct(sq.scoreRate, 0)}
                              </em>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
                <li>
                  <button type="button" onClick={() => jumpToSection("handout-sec-variants")}>
                    四、当堂变式与微练
                  </button>
                </li>
              </ul>
            </nav>
          )}

          <div className="handout-sidebar-card handout-cohort-list">
            <div className="handout-sidebar-head">
              <strong>已批考题（{primaryCohorts.length}）</strong>
              <div className="handout-sidebar-tools">
                {minorCohortsCount > 0 && (
                  <button
                    type="button"
                    className="handout-mini-btn"
                    onClick={() => setShowMinorTemplates((v) => !v)}
                    title={showMinorTemplates ? "仅看正式主力考题" : `展开其余 ${minorCohortsCount} 个小样本模板`}
                  >
                    {showMinorTemplates ? "收起小样本" : `全部 +${minorCohortsCount}`}
                  </button>
                )}
                <button
                  type="button"
                  className="handout-icon-btn"
                  onClick={() => { void loadOverview(); if (selectedId) void loadDetail(selectedId, selectedBatchIds); }}
                  title="刷新考题列表和当前讲评"
                  aria-label="刷新考题列表和当前讲评"
                >
                  <RefreshCw size={12} />
                </button>
              </div>
            </div>

            <div className="handout-cohort-items" role="tablist" aria-label="选择题目讲义">
              {displayedCohorts.map((item) => {
                const active = item.templateId === selectedId;
                return (
                  <button
                    key={item.templateId}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`handout-cohort-item ${active ? "active" : ""} ${item.sampleCount === 0 ? "empty" : ""}`}
                    onClick={() => selectTemplate(item.templateId)}
                    title={buildReadableFallbackText(item.title)}
                  >
                    <div className="cohort-item-title"><PedagogicalMathProse value={item.title} inline /></div>
                    <div className="cohort-item-meta">
                      <span className={`qtype ${item.questionType}`}>
                        {item.questionType === "small" ? "小题" : "大题"}
                      </span>
                      <span>
                        {item.sampleCount}份
                        {item.difficultyIndex !== null ? ` · 得分率 ${pct(item.difficultyIndex, 0)}` : ""}
                      </span>
                      {item.hasL2Briefing && <em className="l2-dot">已诊</em>}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {crossWeaknesses.length > 0 && (
            <details className="handout-sidebar-card handout-cross-details">
              <summary>
                <span className="cross-summary-title">
                  <Compass size={13} />
                  跨题共性短板（{crossWeaknesses.length}）
                </span>
                <ChevronDown size={13} />
              </summary>
              <div className="handout-cross-list">
                {crossWeaknesses.map((cw) => {
                  const isOpen = expandedRadarKey === cw.competencyKey;
                  return (
                    <div key={cw.competencyKey} className="handout-cross-item">
                      <button
                        type="button"
                        className={`handout-cross-btn ${isOpen ? "open" : ""}`}
                        aria-expanded={isOpen}
                        onClick={() => setExpandedRadarKey((prev) => (prev === cw.competencyKey ? null : cw.competencyKey))}
                      >
                        <strong>{cw.competencyLabel}</strong>
                        <span>{cw.cohortCount}题 · {cw.totalAffectedInstances}人次</span>
                      </button>
                      {isOpen && (
                        <div className="handout-cross-links">
                          {cw.relatedCohorts.map((rc) => (
                            <button
                              key={rc.templateId}
                              type="button"
                              className={`radar-link-btn ${rc.templateId === selectedId ? "active" : ""}`}
                              title={`${buildReadableFallbackText(rc.templateTitle)}：${buildReadableFallbackText(rc.specificSummary)}`}
                              onClick={() => selectTemplate(rc.templateId)}
                            >
                              <span className="radar-link-title"><PedagogicalMathProse value={rc.templateTitle} inline /></span>
                              <em>{rc.affectedCount}人</em>
                              <ArrowRight size={10} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </details>
          )}
        </aside>

        {/* 右侧：连续出版级教师讲义主体 */}
        <div className="handout-main-col">
          {loadingDetail && !l1 ? (
            <div className="desktop-loading">
              <LoaderCircle className="spin" size={18} />
              正在整理本题学情讲义与切片证据
            </div>
          ) : l1 ? (
            <article className="handout-document">
              {/* 讲义报头 */}
              <header className="handout-masthead">
                <div className="handout-masthead-top">
                  <div className="handout-eyebrow">
                    <span className="pill-brand">
                      {l1.questionType === "small" ? `${subjectDisplayName}选择 / 实验 / 填空题` : `${subjectDisplayName}多问推导解答大题`}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{l1.identityBoundaryNote}</span>
                  </div>

                  <div className="handout-masthead-actions">
                    <button
                      type="button"
                      className="desktop-save-button"
                      disabled={l1.sampleCount === 0 || generatingL2}
                      onClick={() => void triggerGenerateL2()}
                    >
                      {generatingL2 ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
                      {generatingL2
                        ? "正在一键标注、聚类并生成讲评…"
                        : l2
                          ? (payload?.isL2Stale ? "一键刷新完整讲评" : "重新一键生成讲评")
                          : "一键生成完整讲评"}
                    </button>

                    {!!publishedPayload?.previousBriefings?.length && (
                      <div className="handout-version-wrap" ref={versionMenuRef}>
                        <button
                          type="button"
                          className="desktop-secondary-action"
                          aria-expanded={versionMenuOpen}
                          onClick={() => setVersionMenuOpen((v) => !v)}
                        >
                          <span>
                            {!selectedBriefingVersion || selectedBriefingVersion === publishedPayload.l2?.generatedAt
                              ? (publishedPayload.evidenceEdition?.generatedAt === publishedPayload.l2?.generatedAt
                                ? "最新版 · 卷面证据讲评"
                                : publishedPayload.l2?.deepDiagnosis
                                  ? "最新版 · 深度融合诊断"
                                  : "最新版 · 逐卷诊断")
                              : `历史版 · ${new Intl.DateTimeFormat("zh-CN", {
                                  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
                                }).format(new Date(selectedBriefingVersion))}`}
                          </span>
                          <ChevronDown size={13} />
                        </button>
                        {versionMenuOpen && (
                          <div className="handout-version-popover" role="menu">
                            {publishedPayload.l2 && (
                              <button
                                type="button"
                                role="menuitem"
                                className={`handout-version-opt ${!selectedBriefingVersion || selectedBriefingVersion === publishedPayload.l2.generatedAt ? "active" : ""}`}
                                onClick={() => {
                                  setSelectedBriefingVersion(publishedPayload.l2!.generatedAt);
                                  setVersionMenuOpen(false);
                                }}
                              >
                                <strong>
                                  <span>最新版{publishedPayload.evidenceEdition?.generatedAt === publishedPayload.l2.generatedAt ? " · 卷面证据讲评" : " · 逐卷诊断"}</span>
                                  <em>当前</em>
                                </strong>
                                <small>{publishedPayload.l2.modelName} · 基于 {publishedPayload.l2.basedOnSampleCount} 份有效卷</small>
                              </button>
                            )}
                            {publishedPayload.previousBriefings.map(({ briefing }) => {
                              const formatted = new Intl.DateTimeFormat("zh-CN", {
                                timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
                              }).format(new Date(briefing.generatedAt));
                              const isActive = selectedBriefingVersion === briefing.generatedAt;
                              return (
                                <button
                                  key={briefing.generatedAt}
                                  type="button"
                                  role="menuitem"
                                  className={`handout-version-opt ${isActive ? "active" : ""}`}
                                  onClick={() => {
                                    setSelectedBriefingVersion(briefing.generatedAt);
                                    setVersionMenuOpen(false);
                                  }}
                                >
                                  <strong><span>历史版 · {formatted}</span></strong>
                                  <small>{briefing.modelName} · 基于 {briefing.basedOnSampleCount} 份有效卷</small>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      className="desktop-secondary-action contrast-launch-btn"
                      disabled={contrastCases.length === 0}
                      onClick={() => openContrastForSubq()}
                      title="打开全屏「左高频错例 vs 右满分巧解」课堂对比投屏"
                    >
                      <Columns2 size={14} />
                      左错右优对比（{contrastCases.length}）
                    </button>

                    <button
                      type="button"
                      className="desktop-secondary-action"
                      disabled={projectorDeck.length === 0}
                      onClick={() => setProjectorState({ deck: projectorDeck, initialIndex: 0 })}
                    >
                      <Presentation size={14} />
                      课堂投屏（{projectorDeck.length}）
                    </button>

                    <div className="analytics-export-dropdown" ref={exportMenuRef}>
                      <button
                        type="button"
                        className="desktop-secondary-action"
                        disabled={l1.sampleCount === 0 || Boolean(exportingPdfMode)}
                        onClick={() => {
                          if (!exportMenuOpen) updateExportMenuPosition();
                          setExportMenuOpen((v) => !v);
                        }}
                      >
                        {exportingPdfMode ? (
                          <LoaderCircle className="spin" size={14} />
                        ) : (
                          <Printer size={14} />
                        )}
                        {exportingPdfMode ? "正在生成 A4 PDF..." : "导出 / 打印"}
                        <ChevronDown size={13} />
                      </button>
                      {exportMenuOpen && portalTarget && createPortal(
                        <div
                          ref={exportMenuFloatingRef}
                          className="analytics-export-menu is-floating-portal"
                          role="menu"
                          style={{
                            top: exportMenuStyle.top !== undefined ? `${exportMenuStyle.top}px` : undefined,
                            bottom: exportMenuStyle.bottom !== undefined ? `${exportMenuStyle.bottom}px` : undefined,
                            right: `${exportMenuStyle.right}px`,
                            maxHeight: `${exportMenuStyle.maxHeight}px`
                          }}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className="is-primary-pdf"
                            disabled={Boolean(exportingPdfMode)}
                            onClick={() => void triggerExportPdf("full_report")}
                          >
                            {exportingPdfMode === "full_report" ? (
                              <LoaderCircle className="spin" size={14} />
                            ) : (
                              <FileText size={14} />
                            )}
                            <div>
                              <strong>
                                {exportingPdfMode === "full_report"
                                  ? "正在生成 A4 PDF..."
                                  : "导出完整学情讲评报告（A4 PDF）"}
                              </strong>
                              <small>完整收录统计图表、原题、全部小问手写切片与讲评变式</small>
                            </div>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={!l2 || Boolean(exportingPdfMode)}
                            title={
                              l2
                                ? "导出标准 A4 含姓名栏与空白作答区、100% 剥离参考答案的 PDF 微练单"
                                : "请先生成深度学情教案以获取靶向变式题"
                            }
                            onClick={() => void triggerExportPdf("student_worksheet")}
                          >
                            {exportingPdfMode === "student_worksheet" ? (
                              <LoaderCircle className="spin" size={14} />
                            ) : (
                              <Printer size={14} />
                            )}
                            <div>
                              <strong>
                                {exportingPdfMode === "student_worksheet"
                                  ? "正在生成 A4 PDF..."
                                  : "导出学生 5 分钟微练单（A4 PDF 无答案版）"}
                              </strong>
                              <small>{l2 ? "自动剥离答案解析并留足手写作答区，直接印制分发" : "需先生成深度学情教案"}</small>
                            </div>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setExportMenuOpen(false);
                              pushRoute(`/analytics-print/${encodeURIComponent(l1.templateId)}/full_report?electron=1`);
                            }}
                          >
                            <Eye size={14} />
                            <div>
                              <strong>打开 A4 出版级排版在线预览</strong>
                              <small>在工作台内预览多页 A4 印刷版式与手写切片分页</small>
                            </div>
                          </button>

                          <div className="analytics-export-menu-divider" role="separator" />
                          <div className="analytics-export-menu-group-label">家长诊断与课堂投屏一键交付</div>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setExportMenuOpen(false);
                              setCommercialExportKind("student_diagnosis");
                            }}
                          >
                            <FileSpreadsheet size={14} />
                            <div>
                              <strong>导出逐生原图红框诊断单（HTML / 可打印 A4）</strong>
                              <small>支持机构/班级自定义抬头、原卷红框标注与逐点提分建议</small>
                            </div>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setExportMenuOpen(false);
                              setCommercialExportKind("class_deck");
                            }}
                          >
                            <Presentation size={14} />
                            <div>
                              <strong>导出班级匿名错题投屏包（离线全屏课件）</strong>
                              <small>100% 剥离学生姓名考号，按失分卡点聚类，支持 ←/→ 翻页</small>
                            </div>
                          </button>

                          <div className="analytics-export-menu-divider" role="separator" />
                          <div className="analytics-export-menu-group-label">教研归档辅助格式</div>

                          <button
                            type="button"
                            role="menuitem"
                            disabled={!l2}
                            title={l2 ? "下载离线网页版学生微练卷（.html）" : "请先生成深度学情教案以获取靶向变式题"}
                            onClick={() => downloadHtmlHandout("student_worksheet")}
                          >
                            <Printer size={14} />
                            <div>
                              <strong>导出学生 5 分钟微练单（.html 可打印版）</strong>
                              <small>{l2 ? "离线网页格式，浏览器打开可打印" : "需先生成深度学情教案"}</small>
                            </div>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => downloadHtmlHandout("teacher_guide")}
                          >
                            <BookOpen size={14} />
                            <div>
                              <strong>导出教师讲评备课详案（.html 可打印版）</strong>
                              <small>含共性薄弱点、逐问错因引回、讲评脚本与变式答案</small>
                            </div>
                          </button>
                          <button type="button" role="menuitem" onClick={exportMarkdown}>
                            <Download size={14} />
                            <div>
                              <strong>下载原始 Markdown 讲义（.md）</strong>
                              <small>适合教研二次编辑归档</small>
                            </div>
                          </button>
                          <button type="button" role="menuitem" onClick={() => { void copyMarkdown(); setExportMenuOpen(false); }}>
                            {copiedMarkdown ? <Check size={14} /> : <Copy size={14} />}
                            <div>
                              <strong>{copiedMarkdown ? "已复制 Markdown" : "复制 Markdown 到剪贴板"}</strong>
                              <small>一键粘贴至飞书/语雀教研文档</small>
                            </div>
                          </button>
                        </div>,
                        portalTarget
                      )}
                    </div>

                    {l1.sampleCount > 0 && (
                      <a
                        className="handout-record-link"
                        href={`/history?template=${encodeURIComponent(l1.templateId)}&electron=1`}
                        title="调阅本题全部已批改答卷与逐份判分明细"
                      >
                        <History size={13} />
                        批改记录（{l1.sampleCount}）
                      </a>
                    )}
                  </div>
                </div>

                <h1 className="handout-doc-title"><PedagogicalMathProse value={l1.templateTitle} inline /></h1>

                {payload?.batchSlice && payload.batchSlice.batches.length > 0 && (
                  <BatchSliceSelector
                    batchSlice={payload.batchSlice}
                    totalScore={l1.totalScore}
                    loading={loadingDetail}
                    onSelectBatchIds={handleSelectBatchIds}
                    onRenameBatch={handleRenameBatch}
                  />
                )}

                {l1.sampleCount > 0 && (
                  <>
                    {/* 印刷级细线统计账本 */}
                    <div className="handout-stat-ledger">
                      <div>
                        <span>实测样本</span>
                        <strong>{l1.sampleCount} 份</strong>
                        <small>满分 {l1.fullScoreCount} 份（{pct(l1.fullScoreRate)}）· 待复核 {l1.pendingReviewCount}</small>
                      </div>
                      <div>
                        <span>平均分 / 中位数</span>
                        <strong>{l1.meanScore} / {l1.totalScore} 分</strong>
                        <small>中位 {l1.medianScore} · σ = {l1.stdDev} · 最高 {l1.maxScoreObserved}</small>
                      </div>
                      <div>
                        <span>全批得分率 · 区分度</span>
                        <strong>{pct(l1.difficultyIndex)} · {difficultyLabel(l1.difficultyIndex)}</strong>
                        <small className={`disc-tone-${discInfo?.tone ?? "muted"}`}>{discInfo?.label}</small>
                      </div>
                      <div>
                        <span>零分卷构成（共 {l1.zeroScoreCount} 份）</span>
                        <strong>空白 {l1.pureBlankSheetCount} · 动笔零分 {l1.attemptedZeroScoreCount}</strong>
                        <small>整卷空白占 {pct(l1.pureBlankSheetCount / l1.sampleCount)}</small>
                      </div>
                    </div>

                    {/* 单行成绩分布胶囊条 + 可按需展开直方图 */}
                    <details className="handout-dist-drawer">
                      <summary>
                        <span className="handout-band-bar" aria-hidden="true">
                          {l1.proficiencyBands.map((band) => (
                            <i
                              key={band.band}
                              className={band.band}
                              style={{ width: `${Math.max(2, band.rate * 100)}%` }}
                              title={`${band.label}：${band.count} 人（${pct(band.rate)}）`}
                            />
                          ))}
                        </span>
                        <span className="handout-band-inline">
                          {l1.proficiencyBands.map((band, idx) => (
                            <span key={band.band} className={`band-item ${band.band}`}>
                              {idx > 0 ? " · " : ""}
                              {band.label.replace(/档$/, "")} {pct(band.rate, 0)}
                            </span>
                          ))}
                        </span>
                        <span className="handout-drawer-toggle">
                          展开分数段分布图
                          <ChevronDown size={13} />
                        </span>
                      </summary>
                      <div className="handout-dist-body">
                        <div className="analytics-histogram">
                          {l1.scoreHistogram.map((bucket) => {
                            const heightPct = Math.max(4, Math.round((bucket.count / maxBucketCount) * 100));
                            return (
                              <div key={bucket.bucketLabel} className="analytics-hist-col" title={`${bucket.bucketLabel}：${bucket.count} 人（${pct(bucket.rate)}）`}>
                                <span className="count">{bucket.count}</span>
                                <div className="bar-well">
                                  <i style={{ height: `${bucket.count === 0 ? 2 : heightPct}%` }} className={bucket.minScore === l1.totalScore ? "full" : bucket.maxScore === 0 ? "zero" : ""} />
                                </div>
                                <span className="bucket">{bucket.bucketLabel}</span>
                                <small>{pct(bucket.rate, 0)}</small>
                              </div>
                            );
                          })}
                        </div>
                        <div className="analytics-band-grid">
                          {l1.proficiencyBands.map((band) => (
                            <div key={band.band} className={`analytics-band-chip ${band.band}`}>
                              <span>{band.label}（{band.rangeText}）</span>
                              <strong>{band.count} 人 · {pct(band.rate)}</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    </details>
                  </>
                )}
              </header>

              {generatingL2 && (
                <div className="handout-pipeline-banner" role="status">
                  <LoaderCircle className="spin" size={15} />
                  <span>
                    <strong>一键端到端讲评流水线运行中：</strong>
                    阶段 1 增量逐卷标注 → 阶段 2 全题错因聚类与切片裁剪 → 阶段 3 生成卷面证据讲评与靶向微练（按「设置 → 学情讲评与逐卷聚类」所选模型执行）
                  </span>
                </div>
              )}

              {l1.sampleCount === 0 ? (
                <section className="analytics-empty-cohort handout-empty-sheet">
                  <FileSpreadsheet size={28} />
                  <h3>该评分标准尚无批改答卷</h3>
                  <p>完成在线流水线自动阅卷或手动上传答卷批改后，此处将自动排版出完整讲义与匿名原卷切片。</p>
                  <a className="desktop-save-button" href={`/templates/${encodeURIComponent(l1.templateId)}?electron=1`}>
                    前往评分标准详情页
                  </a>
                </section>
              ) : (
                <>
                  {l2 && !l2.deepDiagnosis && !generatingL2 && (
                    <LegacyV2UpgradeBanner
                      isViewingArchivedVersion={Boolean(
                        selectedBriefingVersion && selectedBriefingVersion !== publishedPayload?.l2?.generatedAt
                      )}
                      hasLatestV3={Boolean(publishedPayload?.l2?.deepDiagnosis)}
                      generating={generatingL2}
                      sampleCount={l1.sampleCount}
                      onUpgrade={() => void triggerGenerateL2()}
                      onReturnLatest={() => setSelectedBriefingVersion("")}
                    />
                  )}
                  {evidenceEdition && materials && l2 ? (
                    <>
                      <CohortEvidenceReport
                        edition={evidenceEdition}
                        l1={l1}
                        materials={materials}
                        briefing={l2}
                        isStale={Boolean(payload?.isL2Stale)}
                        onInspectEvidencePhoto={(clicked) => {
                          const editionDeck: ProjectorDeckItem[] = [];
                          for (const f of evidenceEdition.findings) {
                            for (const ex of f.examples) {
                              if (!ex.photoUrl) continue;
                              const realSample = resolveRealSampleFromEvidencePhoto({
                                photoUrl: ex.photoUrl,
                                label: ex.label,
                                quote: ex.quote,
                                subquestionId: f.subquestionId,
                                l1,
                                lookup: sampleLookup,
                                deepDiagnosis: l2.deepDiagnosis
                              });
                              editionDeck.push({
                                pillLabel: ex.label,
                                groupLabel: f.title,
                                kind: ex.tagTone === "ok" ? "exemplar" : "wrong",
                                subquestionTitle: f.subquestionId ? `第(${f.subquestionId})问` : l1.templateTitle,
                                referenceText: f.derivation,
                                headlineLatex: ex.quote,
                                subtitle: f.badgeText || `${f.count}/${f.denominator} 份`,
                                whyWrong: ex.meaning,
                                howToLeadBack: f.classroomQuestion,
                                sample: realSample
                              });
                            }
                          }
                          const matchedIdx = editionDeck.findIndex(
                            (item) => (item.sample.cropImageUrl === clicked.photoUrl || item.sample.fullImageUrl === clicked.photoUrl) && item.pillLabel === clicked.title
                          );
                          if (matchedIdx >= 0) {
                            setProjectorState({ deck: editionDeck, initialIndex: matchedIdx });
                          } else {
                            const resolvedSingle = clicked.isMaterialImage
                              ? {
                                  recordId: clicked.photoUrl,
                                  resultId: clicked.photoUrl,
                                  anonymousCode: clicked.title,
                                  totalScore: l1.totalScore,
                                  totalMaxScore: l1.totalScore,
                                  subquestionScore: l1.totalScore,
                                  subquestionMaxScore: l1.totalScore,
                                  observedExpression: clicked.quote,
                                  confidence: 1,
                                  cropImageUrl: clicked.photoUrl,
                                  fullImageUrl: clicked.photoUrl
                                }
                              : resolveRealSampleFromEvidencePhoto({
                                  photoUrl: clicked.photoUrl,
                                  label: clicked.title,
                                  quote: clicked.quote,
                                  subquestionId: clicked.subquestionId,
                                  l1,
                                  lookup: sampleLookup,
                                  deepDiagnosis: l2.deepDiagnosis
                                });
                            const singleItem: ProjectorDeckItem = {
                              pillLabel: clicked.title,
                              groupLabel: clicked.group,
                              kind: "exemplar",
                              subquestionTitle: l1.templateTitle,
                              referenceText: "",
                              headlineLatex: clicked.quote,
                              subtitle: clicked.group,
                              whyWrong: clicked.meaning,
                              howToLeadBack: clicked.lead,
                              sample: resolvedSingle
                            };
                            setProjectorState({ deck: [singleItem, ...editionDeck], initialIndex: 0 });
                          }
                        }}
                      />
                      {hasDeepDiagnosisSection && (
                        <DeepDiagnosisView
                          l1={l1}
                          deepDiagnosis={l2.deepDiagnosis}
                          sampleLookup={sampleLookup}
                          onInspectAnchor={openAnchorInProjector}
                          onInspectSample={openSampleInProjector}
                          onOpenContrastPair={openContrastByPairId}
                        />
                      )}
                    </>
                  ) : (
                  <>
                  {/* 一、学情定调与讲评主线（首屏核心阅读区） */}
                  <section id="handout-sec-overview" className="handout-chapter">
                    <header className="handout-chapter-head">
                      <h2>一、学情定调与讲评主线</h2>
                      <a
                        className="handout-inline-link"
                        href={`/templates/${encodeURIComponent(l1.templateId)}?electron=1`}
                      >
                        查看评分细则
                      </a>
                    </header>

                    <SampleReliabilityStrip l1={l1} deepDiagnosis={l2?.deepDiagnosis} />

                    {payload?.isL2Stale && l2 && (
                      <div className="analytics-stale-banner">
                        <AlertTriangle size={15} />
                        <span>当前教案基于 {l2.basedOnSampleCount} 份样本生成，题库现已更新至 {l1.sampleCount} 份答卷，可点击右上角按钮按需刷新。</span>
                      </div>
                    )}

                    {generatingL2 && (
                      <div className="analytics-l2-loading-card">
                        <LoaderCircle className="spin" size={20} />
                        <div>
                          <strong>正在结合原题配图与 {l1.sampleCount} 份答卷实测统计，逐问还原错因机理与引导策略...</strong>
                          <p>正在同步生成本题定调、逐问错因与引回话术、讲评节奏脚本及 2 道当堂巩固变式题，约需 25–45 秒。</p>
                        </div>
                      </div>
                    )}

                    <div className="handout-lead-conclusion">
                      {l2 ? (
                        <>
                          <span className="lead-kicker"><BookOpen size={14} /> 讲评课整体定调</span>
                          <p><PedagogicalMathProse value={l2.executiveSummary} /></p>
                        </>
                      ) : (
                        <>
                          <span className="lead-kicker"><Target size={14} /> 核心讲评锚点</span>
                          <p>
                            <PedagogicalMathProse value={headlineBottleneck} />
                            {l1.lossAttribution[0] && (
                              <>
                                {" "}本批最主要失分来自「{l1.lossAttribution[0].label}」（共 {l1.lossAttribution[0].instanceCount} 人次，失 {l1.lossAttribution[0].pointsLost} 分，占总失分 {pct(l1.lossAttribution[0].shareOfTotalLostPoints)}）。
                              </>
                            )}
                          </p>
                        </>
                      )}
                    </div>

                    {l2 && l2.commonWeaknesses.length > 0 ? (
                      <div className="handout-subsection">
                        <h3 className="handout-h3">1.1 核心共性薄弱与课堂抓手</h3>
                        <ol className="handout-weakness-list">
                          {l2.commonWeaknesses.map((w, idx) => (
                            <li key={`${w.competencyKey}-${idx}`} className="handout-weakness-entry">
                              <div className="weakness-num">{String(idx + 1).padStart(2, "0")}</div>
                              <div className="weakness-content">
                                <div className="weakness-title-row">
                                  <h4><PedagogicalMathProse value={w.specificWeaknessTitle} inline /></h4>
                                  <span className="competency-pill">{w.competencyLabel}</span>
                                  <strong>受阻 {w.affectedStudentCount} 人</strong>
                                </div>
                                <p className="weakness-evidence"><PedagogicalMathProse value={w.evidenceSummary} /></p>
                                <p className="weakness-rx">
                                  <strong>课堂抓手：</strong>
                                  <PedagogicalMathProse value={w.teachingPrescription} />
                                </p>
                              </div>
                            </li>
                          ))}
                        </ol>
                      </div>
                    ) : l1.lossAttribution.length > 0 && (
                      <div className="handout-subsection">
                        <h3 className="handout-h3">1.1 按解题环节拆分的失分构成</h3>
                        <div className="handout-loss-table">
                          {l1.lossAttribution.map((row) => (
                            <div key={row.category} className="handout-loss-row">
                              <div className="loss-col-label">
                                <span className={`analytics-cat-pill ${categoryTone(row.category)}`}>{row.label}</span>
                              </div>
                              <div className="loss-col-share">
                                <strong>{row.instanceCount} 人次 · 失 {row.pointsLost} 分（{pct(row.shareOfTotalLostPoints)}）</strong>
                                <div className="loss-bar-track">
                                  <i className={categoryTone(row.category)} style={{ width: `${Math.max(4, row.shareOfTotalLostPoints * 100)}%` }} />
                                </div>
                              </div>
                              <div className="loss-col-hint">
                                <PedagogicalMathProse value={row.specificContextHint} />
                              </div>
                            </div>
                          ))}
                        </div>
                        {!generatingL2 && (
                          <div className="handout-l2-banner">
                            <span>需要补充「逐问错因剖析、课堂引回追问、分钟级讲评脚本及当堂巩固变式题」以形成完整备课讲义？</span>
                            <button
                              type="button"
                              className="desktop-secondary-action"
                              disabled={l1.sampleCount === 0 || generatingL2}
                              onClick={() => void triggerGenerateL2()}
                            >
                              <Sparkles size={13} />
                              生成深度讲评教案
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {l2 && l2.lectureScript.length > 0 && (
                      <div className="handout-subsection">
                        <div className="handout-h3-row">
                          <h3 className="handout-h3">1.2 讲评课时间分配主线</h3>
                          <span className="pacing-total">
                            <Clock size={13} />
                            建议本题讲评约 {totalLectureMinutes} 分钟
                          </span>
                        </div>
                        <div className="handout-pacing-list">
                          {l2.lectureScript.map((step) => (
                            <div key={step.stepOrder} className={`handout-pacing-row ${step.priority}`}>
                              <div className="pacing-time">
                                <span className="step-num">环节 {step.stepOrder}</span>
                                <strong>{step.suggestedMinutes} min</strong>
                                <em className={`prio-tag ${step.priority}`}>
                                  {step.priority === "critical" ? "核心精讲" : step.priority === "moderate" ? "重点点拨" : "快速带过"}
                                </em>
                              </div>
                              <div className="pacing-body">
                                <h4><PedagogicalMathProse value={step.segmentTitle} inline /></h4>
                                <span className="evidence-line">数据依据：<PedagogicalMathProse value={step.dataEvidence} inline /></span>
                                <p><PedagogicalMathProse value={step.boardAction} /></p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>

                  {hasDeepDiagnosisSection && (
                    <DeepDiagnosisView
                      l1={l1}
                      deepDiagnosis={l2?.deepDiagnosis}
                      sampleLookup={sampleLookup}
                      onInspectAnchor={openAnchorInProjector}
                      onInspectSample={openSampleInProjector}
                      onOpenContrastPair={openContrastByPairId}
                    />
                  )}

                  {/* 二、原题题干与参考解答 */}
                  {hasMaterials && materials && (
                    <section id="handout-sec-question" className="handout-chapter">
                      <header className="handout-chapter-head">
                        <h2>二、原题题干与参考解答</h2>
                        <span>备课与课堂对照原始题面</span>
                      </header>
                      <details className="analytics-question-drawer handout-question-drawer">
                        <summary>
                          <FileText size={14} />
                          <span>展开原题题干、配图与标准解答（备课与课堂讲评无需跳页）</span>
                          <ChevronDown size={14} />
                        </summary>
                        <div className="analytics-question-drawer-grid">
                          <div className="drawer-pane">
                            <span className="pane-label">原题题干与配图</span>
                            {preferOriginalImageFirstInDrawer ? (
                              <>
                                <div className="pane-images">
                                  {materials.questionImages.map((img) => (
                                    <img key={img.id} src={img.url} alt="题目原图" />
                                  ))}
                                </div>
                                {materials.questionText.trim() && (
                                  <details className="proj-ocr-details">
                                    <summary>
                                      <span>查看识别文字版题干</span>
                                      <ChevronDown size={13} />
                                    </summary>
                                    <div className="pane-text"><PedagogicalMathProse value={materials.questionText} /></div>
                                  </details>
                                )}
                              </>
                            ) : (
                              <>
                                {materials.questionText.trim() && (
                                  <div className="pane-text"><PedagogicalMathProse value={materials.questionText} /></div>
                                )}
                                {materials.questionImages.length > 0 && (
                                  <div className="pane-images">
                                    {materials.questionImages.map((img) => (
                                      <img key={img.id} src={img.url} alt="题目原图" />
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                          <div className="drawer-pane">
                            <span className="pane-label">参考答案与标准解析</span>
                            {materials.referenceText.trim() ? (
                              <div className="pane-text"><PedagogicalMathProse value={materials.referenceText} /></div>
                            ) : (
                              <div className="pane-text">
                                {l1.subquestions.map((sq, sqIdx) => {
                                  const h = formatSubquestionHeading(sq.title, sqIdx);
                                  return (
                                    <div key={sq.subquestionId} className="ref-fallback-row">
                                      <strong>{h.badge} <PedagogicalMathProse value={h.displayTitle} inline />：</strong>
                                      {sq.referenceAnswers.length > 0 ? (
                                        sq.referenceAnswers.map((ans, aIdx) => (
                                          <span key={`${aIdx}-${ans}`}>
                                            {aIdx > 0 ? " / " : ""}
                                            <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                                          </span>
                                        ))
                                      ) : (
                                        <span>见评分细则</span>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                            {materials.referenceImages.length > 0 && (
                              <div className="pane-images">
                                {materials.referenceImages.map((img) => (
                                  <img key={img.id} src={img.url} alt="参考答案原图" />
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </details>
                    </section>
                  )}

                  {/* 三、逐问深度解剖与错因引回（线性单栏讲义正文流） */}
                  <section id="handout-sec-subquestions" className="handout-chapter">
                    <header className="handout-chapter-head with-actions">
                      <div>
                        <h2>三、{l1.questionType === "large" ? "逐问深度解剖与错因引回" : "逐空深入解剖与错因引回"}</h2>
                        <p className="handout-chapter-desc">
                          按小问顺序查看步骤达标率、失分结构与高频错答。悬停样本可放大卷面，点击可投屏。
                        </p>
                      </div>
                      <button
                        type="button"
                        className="desktop-secondary-action analytics-inline-samples-toggle"
                        onClick={() => setShowInlineSamples((v) => !v)}
                      >
                        {showInlineSamples ? <EyeOff size={14} /> : <Eye size={14} />}
                        {showInlineSamples ? "恢复紧凑缩略图" : "展开卷面缩略图"}
                      </button>
                    </header>

                    <div className="handout-subq-list">
                      {l1.subquestions.map((sq, idx) => (
                        <SubquestionDiagnosticCard
                          key={sq.subquestionId}
                          sq={sq}
                          subqIndex={idx}
                          insight={l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId)}
                          questionType={l1.questionType}
                          cohortSize={l1.sampleCount}
                          defaultExpanded={idx < 3}
                          showInlineSamples={showInlineSamples}
                          hasContrastCase={contrastCases.some((c) => c.subquestionId === sq.subquestionId)}
                          onOpenContrastForSubq={openContrastForSubq}
                          onOpenSampleInProjector={openSampleInProjector}
                        />
                      ))}
                    </div>
                  </section>

                  </>
                  )}
                  {/* 四、当堂 5 分钟靶向巩固变式 */}
                  <section id="handout-sec-variants" className={`handout-chapter${evidenceEdition ? " cohort-evidence-variants" : ""}`}>
                    <header className="handout-chapter-head with-actions">
                      <div>
                        <h2>四、当堂 5 分钟靶向巩固变式</h2>
                        <p className="handout-chapter-desc">
                          紧扣本批头号薄弱环节生成同构变式题，支持课堂全屏倒计时投屏或导出无答案 A4 学生微练单。
                        </p>
                      </div>
                      {l2 && l2.variantExercises.length > 0 && (
                        <div className="analytics-variant-toolbar">
                          <button
                            type="button"
                            className="desktop-secondary-action"
                            disabled={Boolean(exportingPdfMode)}
                            onClick={() => void triggerExportPdf("student_worksheet")}
                          >
                            {exportingPdfMode === "student_worksheet" ? (
                              <LoaderCircle className="spin" size={14} />
                            ) : (
                              <Printer size={14} />
                            )}
                            {exportingPdfMode === "student_worksheet"
                              ? "正在生成 A4 PDF..."
                              : "导出无答案微练单（A4 PDF）"}
                          </button>
                          <button
                            type="button"
                            className="desktop-save-button"
                            onClick={() => setQuizProjectorOpen(true)}
                          >
                            <Timer size={14} />
                            全屏投屏当堂限时测
                          </button>
                        </div>
                      )}
                    </header>

                    {!l2 && !generatingL2 && (
                      <div className="analytics-l2-cta">
                        <div>
                          <strong>尚未生成本题深度讲评教案与当堂变式微练</strong>
                          <p>
                            点击右侧按钮，系统将结合本题原题图文与全批实测统计，生成逐问错因引回、讲评时间分配及可直接印发的 5 分钟靶向巩固变式单。
                          </p>
                        </div>
                        <button type="button" className="desktop-save-button" onClick={() => void triggerGenerateL2()}>
                          <Sparkles size={15} />
                          生成深度讲评教案
                        </button>
                      </div>
                    )}

                    {l2 && l2.variantExercises.length > 0 && (
                      <div className="analytics-variants-stack">
                        {l2.variantExercises.map((ex, idx) => (
                          <VariantExerciseCard key={idx} index={idx} exercise={ex} />
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </article>
          ) : null}
        </div>
      </div>

      {projectorState && projectorState.deck.length > 0 && l1 && portalTarget && createPortal(
        <ClassroomProjectorModal
          templateTitle={l1.templateTitle}
          materials={materials}
          items={projectorState.deck}
          initialIndex={projectorState.initialIndex}
          onClose={() => setProjectorState(null)}
        />,
        portalTarget
      )}

      {quizProjectorOpen && l1 && l2 && l2.variantExercises.length > 0 && portalTarget && createPortal(
        <VariantQuizProjectorModal
          templateTitle={l1.templateTitle}
          exercises={l2.variantExercises}
          onClose={() => setQuizProjectorOpen(false)}
        />,
        portalTarget
      )}

      {contrastBoardState && contrastCases.length > 0 && l1 && portalTarget && createPortal(
        <SideBySideContrastBoard
          templateTitle={l1.templateTitle}
          scopeLabel={payload?.batchSlice?.activeScopeLabel}
          cases={contrastCases}
          initialIndex={contrastBoardState.initialIndex}
          onClose={() => setContrastBoardState(null)}
        />,
        portalTarget
      )}

      {commercialExportKind && l1 && (
        <CommercialReportExportModal
          key={`${commercialExportKind}:${l1.templateId}`}
          kind={commercialExportKind}
          templateId={l1.templateId}
          templateTitle={l1.templateTitle}
          selectedBatchIds={payload?.batchSlice?.selectedBatchIds}
          activeBatchLabel={payload?.batchSlice?.activeScopeLabel}
          onClose={() => setCommercialExportKind(null)}
        />
      )}
    </div>
  );
}
