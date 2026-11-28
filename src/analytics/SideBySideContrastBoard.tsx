import { useEffect, useState } from "react";
import {
  Award,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Layers,
  ShieldCheck,
  Sparkles,
  X
} from "lucide-react";
import {
  WRONG_ANSWER_CATEGORY_LABELS,
  type AnalyticsEvidenceSample,
  type CohortAnalyticsPayload,
  type ScorePointDiagnostic
} from "../../shared/types";
import { truncateMathSafeProse } from "../../shared/analyticsProse";
import { buildReadableFallbackText } from "../math";
import { findClusterReview } from "./HandoutExporters";
import {
  formatSubquestionHeading,
  humanizeAnalyticsSchemaLeaks,
  PedagogicalMathProse
} from "./PedagogicalMathProse";
import { OpticalRegionImage } from "./ProjectorModals";

export interface SideBySideContrastWrongSide {
  sample: AnalyticsEvidenceSample;
  shortErrorTag: string;
  oneLineDiagnosis: string;
  howToLeadBack?: string;
  observedExpression: string;
  affectedCount: number;
  shareOfWrong: number;
  shareOfCohort: number;
}

export interface SideBySideContrastRightSide {
  sample: AnalyticsEvidenceSample;
  approachTag: string;
  isAlternative: boolean;
  highlight: string;
  observedExpression: string;
  approachCount?: number;
  shareOfFullScore?: number;
}

export interface SideBySideContrastCase {
  caseId: string;
  subquestionId: string;
  subquestionBadge: string;
  subquestionTitle: string;
  subquestionMaxScore: number;
  subquestionScoreRate: number;
  referenceAnswers: string[];
  keySteps: Pick<ScorePointDiagnostic, "pointId" | "title" | "expected" | "maxScore">[];
  pillLabel: string;
  wrongSide: SideBySideContrastWrongSide | null;
  rightSide: SideBySideContrastRightSide | null;
}

function pct(rate: number, digits = 1): string {
  if (!Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

function firstSentence(text: string | undefined, maxLen = 68): string {
  if (!text) return "";
  const cleaned = humanizeAnalyticsSchemaLeaks(text).replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const stopIdx = cleaned.search(/[。！？；]/);
  const candidate = stopIdx > 8 ? cleaned.slice(0, stopIdx + 1) : cleaned;
  return candidate.length <= maxLen ? candidate : truncateMathSafeProse(candidate, maxLen);
}

function safeAnonymousLabel(raw: string): string {
  const trimmed = raw.trim();
  if (/^样本\s*#\d+$/.test(trimmed)) return trimmed;
  return "匿名样本";
}

/**
 * 为「左高频错例 vs 右满分巧解」课堂同屏投屏构建对照案例列表。
 * 兼容以下边界场景：
 * - 正常双侧齐全：左高频错例 × 右满分/巧解配对；
 * - 全班无错卷（全员满分）：保留案例，左侧降级为「全员满分无错例」提示，右侧正常展示满分巧解；
 * - 全班无满分卷：保留案例，左侧展示高频错例，右侧降级为「标准答案与核心采分式」参照卡。
 */
export function buildSideBySideContrastCases(
  payload: CohortAnalyticsPayload | null
): SideBySideContrastCase[] {
  if (!payload || payload.l1.sampleCount === 0) return [];
  const cases: SideBySideContrastCase[] = [];

  for (const [sqIdx, sq] of payload.l1.subquestions.entries()) {
    const heading = formatSubquestionHeading(sq.title, sqIdx);
    const sqInsight = payload.l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);

    // 收集本问候选错例（按高频错答簇优先，其次过程错误方程簇）
    const wrongSides: SideBySideContrastWrongSide[] = [];
    for (const [cIdx, cluster] of sq.topWrongClusters.slice(0, 2).entries()) {
      const sample = cluster.samples[0];
      if (!sample) continue;
      const review = findClusterReview(sqInsight, cIdx + 1, cluster.displayExpression);
      const shortTag = review?.shortErrorTag
        ? humanizeAnalyticsSchemaLeaks(review.shortErrorTag)
        : humanizeAnalyticsSchemaLeaks(cluster.evidenceTag || WRONG_ANSWER_CATEGORY_LABELS[cluster.category]);
      const oneLine =
        firstSentence(review?.whyWrong, 72)
        || firstSentence(
          cluster.studentProcessTraces?.[0]?.failedSteps[0]?.diagnosis
            || cluster.studentProcessTraces?.[0]?.finalAnswerNote
            || `${shortTag}（共 ${cluster.count} 份同类错答）`,
          72
        );
      wrongSides.push({
        sample: { ...sample, anonymousCode: safeAnonymousLabel(sample.anonymousCode) },
        shortErrorTag: shortTag,
        oneLineDiagnosis: oneLine,
        howToLeadBack: review?.howToLeadBack ? firstSentence(review.howToLeadBack, 76) : undefined,
        observedExpression: sample.observedExpression || cluster.displayExpression,
        affectedCount: cluster.count,
        shareOfWrong: cluster.shareOfWrong,
        shareOfCohort: cluster.shareOfCohort
      });
    }

    if (wrongSides.length === 0) {
      for (const wp of sq.wrongProcessClusters.slice(0, 1)) {
        const sample = wp.samples[0];
        if (!sample) continue;
        wrongSides.push({
          sample: { ...sample, anonymousCode: safeAnonymousLabel(sample.anonymousCode) },
          shortErrorTag: `${humanizeAnalyticsSchemaLeaks(wp.pointTitle)}列式偏差`,
          oneLineDiagnosis: `关键步骤「${humanizeAnalyticsSchemaLeaks(wp.pointTitle)}」出现典型错误方程（共 ${wp.count} 人）`,
          observedExpression: wp.quoteLatex,
          affectedCount: wp.count,
          shareOfWrong: 1,
          shareOfCohort: sq.evaluatedSampleCount > 0 ? wp.count / sq.evaluatedSampleCount : 0
        });
      }
    }

    // 收集本问候选满分巧解 / 规范示范（巧解路径优先）
    const rightSides: SideBySideContrastRightSide[] = [];
    const seenRightRecordIds = new Set<string>();
    for (const approach of sq.solutionApproaches ?? []) {
      const sample = approach.samples.find((s) => !seenRightRecordIds.has(s.recordId)) ?? approach.samples[0];
      if (!sample) continue;
      seenRightRecordIds.add(sample.recordId);
      rightSides.push({
        sample: { ...sample, anonymousCode: safeAnonymousLabel(sample.anonymousCode) },
        approachTag: humanizeAnalyticsSchemaLeaks(approach.label),
        isAlternative: approach.isAlternative,
        highlight: humanizeAnalyticsSchemaLeaks(approach.highlight),
        observedExpression: sample.observedExpression,
        approachCount: approach.count,
        shareOfFullScore: approach.shareOfFullScore
      });
    }
    if (rightSides.length === 0) {
      for (const sample of sq.exemplarSamples.slice(0, 2)) {
        if (seenRightRecordIds.has(sample.recordId)) continue;
        seenRightRecordIds.add(sample.recordId);
        rightSides.push({
          sample: { ...sample, anonymousCode: safeAnonymousLabel(sample.anonymousCode) },
          approachTag: humanizeAnalyticsSchemaLeaks(
            sample.solutionApproachTag || (sample.isAlternativeMethod ? "等价替代巧解" : "规范通解（标准步骤）")
          ),
          isAlternative: Boolean(sample.isAlternativeMethod),
          highlight: humanizeAnalyticsSchemaLeaks(
            sample.solutionApproachHighlight
              || (sample.isAlternativeMethod
                ? "采用等价物理建模路径直达满分，适合课堂拓展一题多解"
                : "方程层次清晰、符号与精度规范，适合作为标准板书示范")
          ),
          observedExpression: sample.observedExpression
        });
      }
    }

    if (wrongSides.length === 0 && rightSides.length === 0) continue;

    const pairCount = Math.max(1, Math.min(2, Math.max(wrongSides.length, rightSides.length)));
    const keySteps = sq.points.slice(0, 4).map((p) => ({
      pointId: p.pointId,
      title: p.title,
      expected: p.expected,
      maxScore: p.maxScore
    }));

    for (let i = 0; i < pairCount; i += 1) {
      const wrong = wrongSides[i] ?? wrongSides[0] ?? null;
      const right = rightSides[i] ?? rightSides[0] ?? null;
      const suffix = pairCount > 1 ? ` · 例${i + 1}` : "";
      const tagHint = right?.isAlternative
        ? "巧解"
        : wrong && right
          ? "正反对照明细"
          : wrong
            ? "错例"
            : "满分";
      cases.push({
        caseId: `${sq.subquestionId}-${i}`,
        subquestionId: sq.subquestionId,
        subquestionBadge: heading.badge,
        subquestionTitle: heading.displayTitle,
        subquestionMaxScore: sq.maxScore,
        subquestionScoreRate: sq.scoreRate,
        referenceAnswers: sq.referenceAnswers,
        keySteps,
        pillLabel: `${heading.badge}${suffix} ${tagHint === "正反对照明细" ? "对比" : tagHint}`,
        wrongSide: wrong,
        rightSide: right
      });
    }
  }

  return cases;
}

export function SideBySideContrastBoard({
  templateTitle,
  scopeLabel,
  cases,
  initialIndex = 0,
  onClose
}: {
  templateTitle: string;
  scopeLabel?: string;
  cases: readonly SideBySideContrastCase[];
  initialIndex?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() => Math.max(0, Math.min(cases.length - 1, initialIndex)));
  const [leftFullSheet, setLeftFullSheet] = useState(false);
  const [rightFullSheet, setRightFullSheet] = useState(false);

  const safeIndex = cases.length > 0 ? Math.max(0, Math.min(cases.length - 1, index)) : 0;

  useEffect(() => {
    if (cases.length > 0 && index >= cases.length) {
      setIndex(cases.length - 1);
    }
  }, [cases.length, index]);

  useEffect(() => {
    setLeftFullSheet(false);
    setRightFullSheet(false);
  }, [safeIndex]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft" && cases.length > 1) {
        event.preventDefault();
        setIndex((i) => (i > 0 ? i - 1 : cases.length - 1));
      } else if (event.key === "ArrowRight" && cases.length > 1) {
        event.preventDefault();
        setIndex((i) => (i < cases.length - 1 ? i + 1 : 0));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cases.length, onClose]);

  const current = cases[safeIndex];
  if (!current) return null;

  const canLeftZoom = Boolean(current.wrongSide && (current.wrongSide.sample.cropImageUrl || current.wrongSide.sample.focusBoxNormalized));
  const canRightZoom = Boolean(current.rightSide && (current.rightSide.sample.cropImageUrl || current.rightSide.sample.focusBoxNormalized));

  return (
    <div
      className="analytics-projector-backdrop contrast-board-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="左高频错例与右满分巧解同屏对比投屏"
    >
      <div className="contrast-board-shell">
        <header className="contrast-board-header">
          <div className="contrast-board-title-group">
            <span className="contrast-board-badge">
              <Columns2 size={14} />
              左错右优 · 同屏对比投屏
            </span>
            <h2 title={`${buildReadableFallbackText(templateTitle)} · ${current.subquestionBadge} ${buildReadableFallbackText(current.subquestionTitle)}`}>
              {current.subquestionBadge}{" "}
              <PedagogicalMathProse value={current.subquestionTitle} inline />
            </h2>
            {scopeLabel && <span className="contrast-scope-pill">{scopeLabel}</span>}
          </div>

          <div className="contrast-board-controls">
            <span className="contrast-privacy-chip">
              <ShieldCheck size={13} />
              已脱敏 · 零姓名考号
            </span>
            <span className="analytics-projector-counter">
              {safeIndex + 1} / {cases.length}
            </span>
            <button
              type="button"
              className="desktop-secondary-action"
              disabled={cases.length <= 1}
              onClick={() => setIndex((i) => (i > 0 ? i - 1 : cases.length - 1))}
              title="上一组对比（快捷键 ←）"
            >
              <ChevronLeft size={15} />
              上一组
            </button>
            <button
              type="button"
              className="desktop-secondary-action"
              disabled={cases.length <= 1}
              onClick={() => setIndex((i) => (i < cases.length - 1 ? i + 1 : 0))}
              title="下一组对比（快捷键 →）"
            >
              下一组
              <ChevronRight size={15} />
            </button>
            <button
              type="button"
              className="analytics-projector-close"
              onClick={onClose}
              title="退出对比投屏（Esc）"
            >
              <X size={16} />
              退出投屏
            </button>
          </div>
        </header>

        <div className="contrast-board-columns">
          {/* 左栏：高频典型错例 */}
          <section className="contrast-pane is-wrong" aria-label="左侧高频典型错例">
            <header className="contrast-pane-head">
              <div className="pane-head-left">
                <span className="pane-side-tag is-wrong">左侧 · 高频典型错例</span>
                {current.wrongSide && (
                  <>
                    <strong className="pane-anon">{current.wrongSide.sample.anonymousCode}</strong>
                    <span className="pane-score">
                      本问 {current.wrongSide.sample.subquestionScore}/{current.wrongSide.sample.subquestionMaxScore} 分
                    </span>
                  </>
                )}
              </div>
              <div className="pane-head-right">
                {current.wrongSide && (
                  <span className="pane-count-chip is-wrong">
                    同类 {current.wrongSide.affectedCount} 人（占全批 {pct(current.wrongSide.shareOfCohort, 0)}）
                  </span>
                )}
                {canLeftZoom && (
                  <button
                    type="button"
                    className="contrast-zoom-btn"
                    onClick={() => setLeftFullSheet((v) => !v)}
                  >
                    <Layers size={12} />
                    {leftFullSheet ? "切回红框局部" : "查看整卷"}
                  </button>
                )}
              </div>
            </header>

            {current.wrongSide ? (
              <>
                <div className="contrast-canvas-stage is-wrong">
                  <div className="contrast-image-frame is-wrong">
                    <OpticalRegionImage
                      sample={current.wrongSide.sample}
                      forceFullSheet={leftFullSheet}
                      variant="projector"
                    />
                    {leftFullSheet && current.wrongSide.sample.focusBoxNormalized && (
                      <svg
                        className="contrast-focus-overlay"
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        aria-hidden="true"
                      >
                        <rect
                          x={Math.max(0, Math.min(current.wrongSide.sample.focusBoxNormalized[0], current.wrongSide.sample.focusBoxNormalized[2]))}
                          y={Math.max(0, Math.min(current.wrongSide.sample.focusBoxNormalized[1], current.wrongSide.sample.focusBoxNormalized[3]))}
                          width={Math.max(0, Math.abs(current.wrongSide.sample.focusBoxNormalized[2] - current.wrongSide.sample.focusBoxNormalized[0]))}
                          height={Math.max(0, Math.abs(current.wrongSide.sample.focusBoxNormalized[3] - current.wrongSide.sample.focusBoxNormalized[1]))}
                          fill="rgba(220, 38, 38, 0.08)"
                          stroke="#dc2626"
                          strokeWidth="6"
                          rx="8"
                        />
                      </svg>
                    )}
                  </div>
                </div>

                <div className="contrast-note-box is-wrong">
                  <div className="contrast-note-top">
                    <span className="contrast-tag-pill is-wrong" title={buildReadableFallbackText(current.wrongSide.shortErrorTag)}>
                      <PedagogicalMathProse value={current.wrongSide.shortErrorTag} inline />
                    </span>
                    {current.wrongSide.observedExpression && (
                      <span className="contrast-expr-pill">
                        错答：<PedagogicalMathProse value={current.wrongSide.observedExpression} preferFormulaWhenPure inline />
                      </span>
                    )}
                  </div>
                  <p className="contrast-one-liner">
                    <strong>错因点破：</strong>
                    <PedagogicalMathProse value={current.wrongSide.oneLineDiagnosis} inline />
                  </p>
                  {current.wrongSide.howToLeadBack && (
                    <p className="contrast-bridge-line">
                      <strong>课堂追问：</strong>
                      <PedagogicalMathProse value={current.wrongSide.howToLeadBack} inline />
                    </p>
                  )}
                </div>
              </>
            ) : (
              <div className="contrast-fallback-stage is-all-correct">
                <Award size={32} />
                <h3>本问暂无集中错例</h3>
                <p>
                  当前范围本问得分率 {pct(current.subquestionScoreRate)}，未检出高频典型错卷。可直接引导学生欣赏右侧满分巧解并做方法迁移。
                </p>
              </div>
            )}
          </section>

          {/* 右栏：同题满分巧解 / 规范示范 */}
          <section className="contrast-pane is-exemplar" aria-label="右侧同题满分巧解">
            <header className="contrast-pane-head">
              <div className="pane-head-left">
                <span className="pane-side-tag is-exemplar">
                  {current.rightSide?.isAlternative ? "右侧 · 同题满分巧解" : "右侧 · 同题满分示范"}
                </span>
                {current.rightSide && (
                  <>
                    <strong className="pane-anon">{current.rightSide.sample.anonymousCode}</strong>
                    <span className="pane-score">
                      满分 {current.rightSide.sample.subquestionScore}/{current.rightSide.sample.subquestionMaxScore} 分
                    </span>
                  </>
                )}
              </div>
              <div className="pane-head-right">
                {current.rightSide?.approachCount !== undefined && (
                  <span className="pane-count-chip is-exemplar">
                    该思路 {current.rightSide.approachCount} 人
                    {current.rightSide.shareOfFullScore !== undefined
                      ? `（占满分 ${pct(current.rightSide.shareOfFullScore, 0)}）`
                      : ""}
                  </span>
                )}
                {canRightZoom && (
                  <button
                    type="button"
                    className="contrast-zoom-btn"
                    onClick={() => setRightFullSheet((v) => !v)}
                  >
                    <Layers size={12} />
                    {rightFullSheet ? "切回局部放大" : "查看整卷"}
                  </button>
                )}
              </div>
            </header>

            {current.rightSide ? (
              <>
                <div className="contrast-canvas-stage is-exemplar">
                  <div className="contrast-image-frame is-exemplar">
                    <OpticalRegionImage
                      sample={current.rightSide.sample}
                      forceFullSheet={rightFullSheet}
                      variant="projector"
                    />
                    {rightFullSheet && current.rightSide.sample.focusBoxNormalized && (
                      <svg
                        className="contrast-focus-overlay"
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        aria-hidden="true"
                      >
                        <rect
                          x={Math.max(0, Math.min(current.rightSide.sample.focusBoxNormalized[0], current.rightSide.sample.focusBoxNormalized[2]))}
                          y={Math.max(0, Math.min(current.rightSide.sample.focusBoxNormalized[1], current.rightSide.sample.focusBoxNormalized[3]))}
                          width={Math.max(0, Math.abs(current.rightSide.sample.focusBoxNormalized[2] - current.rightSide.sample.focusBoxNormalized[0]))}
                          height={Math.max(0, Math.abs(current.rightSide.sample.focusBoxNormalized[3] - current.rightSide.sample.focusBoxNormalized[1]))}
                          fill="rgba(8, 123, 88, 0.08)"
                          stroke="#087b58"
                          strokeWidth="6"
                          rx="8"
                        />
                      </svg>
                    )}
                  </div>
                </div>

                <div className="contrast-note-box is-exemplar">
                  <div className="contrast-note-top">
                    <span
                      className={`contrast-tag-pill ${current.rightSide.isAlternative ? "is-alt" : "is-exemplar"}`}
                      title={buildReadableFallbackText(current.rightSide.approachTag)}
                    >
                      {current.rightSide.isAlternative ? <Sparkles size={12} /> : <Award size={12} />}
                      <span className="tag-ellipsis"><PedagogicalMathProse value={current.rightSide.approachTag} inline /></span>
                    </span>
                    {current.rightSide.observedExpression && (
                      <span className="contrast-expr-pill">
                        关键式：<PedagogicalMathProse value={current.rightSide.observedExpression} preferFormulaWhenPure inline />
                      </span>
                    )}
                  </div>
                  <p className="contrast-one-liner">
                    <strong>解法亮点：</strong>
                    <PedagogicalMathProse value={current.rightSide.highlight} inline />
                  </p>
                </div>
              </>
            ) : (
              <div className="contrast-fallback-stage is-no-exemplar">
                <Award size={30} />
                <h3>本问暂未出现满分示范卷</h3>
                <p>当前批次尚无本问全对样本，以下提供参考标准答案与核心采分式供课堂板书正误对照：</p>
                {current.referenceAnswers.length > 0 && (
                  <div className="contrast-ref-fallback-box">
                    <span>标准参考答案</span>
                    <div className="ref-math-line">
                      {current.referenceAnswers.map((ans, aIdx) => (
                        <span key={`${aIdx}-${ans}`}>
                          {aIdx > 0 ? " / " : ""}
                          <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {current.keySteps.length > 0 && (
                  <ul className="contrast-ref-steps">
                    {current.keySteps.map((step) => (
                      <li key={step.pointId}>
                        <strong>
                          <PedagogicalMathProse value={step.title} inline />（{step.maxScore}分）：
                        </strong>
                        <PedagogicalMathProse value={step.expected} preferFormulaWhenPure inline />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        </div>

        <footer className="contrast-board-footer">
          <div className="contrast-footer-pills" role="tablist" aria-label="快速切换正反对比案例">
            {cases.map((item, idx) => (
              <button
                key={item.caseId}
                type="button"
                role="tab"
                aria-selected={idx === safeIndex}
                className={`contrast-pill-btn ${idx === safeIndex ? "active" : ""}`}
                onClick={() => setIndex(idx)}
              >
                {item.pillLabel}
              </button>
            ))}
          </div>
          <span className="contrast-kbd-hint">快捷键：← / → 切换案例 · ESC 退出投屏</span>
        </footer>
      </div>
    </div>
  );
}
