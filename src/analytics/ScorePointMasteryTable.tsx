import type { ReactNode } from "react";
import type { SubquestionDiagnostic } from "../../shared/learningAnalyticsTypes";
import { formatStepBadge, PedagogicalMathProse } from "./PedagogicalMathProse";

function pointTypeLabel(type: "formula" | "substitution" | "result" | "text"): string {
  switch (type) {
    case "formula":
      return "物理方程";
    case "substitution":
      return "联立代入";
    case "result":
      return "求解结论";
    case "text":
      return "文字判据";
  }
}

export function ScorePointMasteryTable({ sq, cohortSize, children }: {
  sq: SubquestionDiagnostic;
  cohortSize: number;
  children?: ReactNode;
}) {
  if (!sq.points.length) return null;
  const sampleDenom = sq.evaluatedSampleCount > 0 ? sq.evaluatedSampleCount : cohortSize;

  return (
    <div className="handout-subblock">
      <div className="handout-subblock-head">
        <strong>得分步骤达标表</strong>
        <span>
          共 {sampleDenom} 份参评答卷
          {sq.attemptedMissingResultCount > 0
            ? ` · 其中 ${sq.attemptedMissingResultCount} 人已列方程但中途卡壳未结题`
            : ""}
        </span>
      </div>
      <div className="handout-step-table">
        {sq.points.map((pt, ptIdx) => {
          const widthPct = sampleDenom > 0 ? Math.min(100, (pt.masteredCount / sampleDenom) * 100) : 0;
          const lostTotal = Math.max(0, sampleDenom - pt.masteredCount);
          const masteryRate = Number.isFinite(pt.masteryRate) ? `${(pt.masteryRate * 100).toFixed(1)}%` : "--";
          return (
            <div
              key={pt.pointId}
              className={`handout-step-row ${pt.isKeyBottleneck ? "is-bottleneck" : ""}`}
            >
              <div className="step-meta">
                <div className="step-title-line">
                  <span className="analytics-pt-badge">{formatStepBadge(pt.pointId, ptIdx)}</span>
                  <span className="handout-pt-type">{pointTypeLabel(pt.type)} · {pt.maxScore}分</span>
                  <strong><PedagogicalMathProse value={pt.title} inline /></strong>
                  {pt.isKeyBottleneck && <em className="step-bottleneck-pill">核心卡点</em>}
                </div>
                {pt.expected && (
                  <div className="step-expected">
                    <PedagogicalMathProse value={pt.expected} preferFormulaWhenPure />
                  </div>
                )}
              </div>
              <div className="step-progress">
                <div className="analytics-waterfall-bar">
                  <span className="mastered" style={{ width: `${widthPct}%` }} />
                </div>
                <div className="step-captions">
                  <span>做对 <b>{pt.masteredCount}</b> 人</span>
                  <span>未得分 {lostTotal}（写错 {pt.wroteWrongCount} · 漏写 {pt.omittedCount}）</span>
                </div>
              </div>
              <div className="step-rate">
                <strong className={pt.isKeyBottleneck ? "low" : ""}>{masteryRate}</strong>
                <span>{pt.masteredCount}/{sampleDenom}</span>
              </div>
            </div>
          );
        })}
      </div>
      {children}
    </div>
  );
}
