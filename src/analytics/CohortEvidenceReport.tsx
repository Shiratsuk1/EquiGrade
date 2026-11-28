import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Film } from "lucide-react";
import type {
  CohortAnalyticsL1Report,
  CohortAnalyticsL2Briefing,
  CohortAnalyticsMaterials,
  CohortEvidenceEdition,
  CohortEvidenceExample,
  CohortEvidenceFinding,
  CohortEvidenceMainlineCard,
  CohortEvidencePacingStep
} from "../../shared/learningAnalyticsTypes";
import { truncateMathSafeProse } from "../../shared/analyticsProse";
import { formatSubquestionHeading, PedagogicalMathProse } from "./PedagogicalMathProse";
import { isPhysicsSubject, SampleReliabilityStrip } from "./DeepDiagnosisView";
import { ScorePointMasteryTable } from "./ScorePointMasteryTable";
import {
  SwingBeltFlightAnimation,
  SwingBeltFlightModal,
  type MotionSimRequest
} from "./SwingBeltFlightAnimation";
import {
  PhysicsDiagramModal,
  PhysicsDiagramStage
} from "./physicsDiagrams/PhysicsDiagramStage";
import type { PhysicsDiagramId } from "./physicsDiagrams/types";
import "./cohortEvidenceReport.css";

const BUILTIN_SWING_BELT_TEMPLATE_ID = "43de5ef4-e0e6-4f25-aa04-976a52f889ea";

const LEGACY_PHASE_TO_SUBQ: Record<string, string> = {
  swing: "1",
  belt: "2",
  flight: "3"
};

function resolveFindingSubqId(finding: CohortEvidenceFinding, fallbackId: string): string {
  if (finding.subquestionId?.trim()) return finding.subquestionId.trim();
  if (finding.phase && LEGACY_PHASE_TO_SUBQ[finding.phase]) return LEGACY_PHASE_TO_SUBQ[finding.phase]!;
  return fallbackId;
}

function defaultSimJumpForFinding(finding: CohortEvidenceFinding, subqId: string): MotionSimRequest | null {
  if (finding.simJump) {
    return {
      preset: (finding.simJump.preset as MotionSimRequest["preset"]) ?? "opt",
      landmark: finding.simJump.landmark as MotionSimRequest["landmark"],
      graphMode: finding.simJump.graphMode,
      contextLabel: finding.simJump.label
    };
  }
  if (subqId === "1") return { preset: "8", landmark: "B", graphMode: "vt", contextLabel: "停在 B 点断绳瞬态" };
  if (subqId === "2") {
    if (finding.id === "belt-switch") return { preset: "10", landmark: "C", graphMode: "vt", contextLabel: "切到 10 m/s 看未共速出带" };
    return { preset: "8", landmark: "common", graphMode: "vt", contextLabel: "停在共速点看 v-t 面积与 48 J 账本" };
  }
  if (subqId === "3") return { preset: "opt", landmark: "land", graphMode: "ek", contextLabel: "拖动带速看落点动能极小值" };
  return null;
}

function pctText(rate: number): string {
  return Number.isFinite(rate) ? `${(rate * 100).toFixed(1)}%` : "--";
}

function formatFindingBadge(finding: CohortEvidenceFinding, cohortSize: number): { text: string; tone: "default" | "warn" | "critical" } {
  if (finding.badgeText?.trim()) {
    return { text: finding.badgeText.trim(), tone: finding.badgeTone ?? "default" };
  }
  if (finding.denominator <= 2) {
    return { text: "典型双卷对比案例", tone: "default" };
  }
  if (finding.denominator === cohortSize) {
    return { text: `${finding.count} / ${cohortSize} 份有效卷`, tone: finding.count >= cohortSize * 0.15 ? "critical" : "warn" };
  }
  return { text: `典型样本 ${finding.count} 份（全班 ${cohortSize} 份）`, tone: "warn" };
}

export function CohortEvidenceReport({
  edition,
  l1,
  materials,
  briefing,
  isStale,
  onInspectEvidencePhoto
}: {
  edition: CohortEvidenceEdition;
  l1: CohortAnalyticsL1Report;
  materials: CohortAnalyticsMaterials;
  briefing: CohortAnalyticsL2Briefing;
  isStale: boolean;
  onInspectEvidencePhoto?: (payload: {
    photoUrl: string;
    title: string;
    group: string;
    quote: string;
    meaning: string;
    lead: string;
    subquestionId?: string;
    isMaterialImage?: boolean;
  }) => void;
}) {
  const isPhysics = isPhysicsSubject(l1.subjectId);
  const hasBuiltInSim = isPhysics && l1.templateId === BUILTIN_SWING_BELT_TEMPLATE_ID;
  const [rightTab, setRightTab] = useState<"diagram" | "rubric">("diagram");
  const [hoverPreview, setHoverPreview] = useState<{ src: string; title: string; quote: string } | null>(null);
  const [simModalRequest, setSimModalRequest] = useState<MotionSimRequest | null>(null);
  const [diagramMode, setDiagramMode] = useState<"library" | "builtin">("library");
  const [diagramModalTemplate, setDiagramModalTemplate] = useState<PhysicsDiagramId | null>(null);

  const diagramQuestionContext = useMemo(() => ({
    title: l1.templateTitle,
    questionText: materials.questionText,
    rubricText: materials.referenceText
  }), [l1.templateTitle, materials.questionText, materials.referenceText]);

  useEffect(() => {
    if (!hoverPreview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHoverPreview(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hoverPreview]);

  const primaryDiagram = materials.diagramAsset ?? materials.questionImages[0];
  const hasStructuredRubric = (materials.structuredRubric?.length ?? 0) > 0;
  const firstSubqId = l1.subquestions[0]?.subquestionId ?? "1";

  const findingsBySubq = useMemo(() => {
    const map = new Map<string, CohortEvidenceFinding[]>();
    for (const sq of l1.subquestions) map.set(sq.subquestionId, []);
    for (const f of edition.findings) {
      const targetId = resolveFindingSubqId(f, firstSubqId);
      const bucket = map.get(targetId) ?? map.get(firstSubqId);
      if (bucket) bucket.push(f);
    }
    return map;
  }, [edition.findings, l1.subquestions, firstSubqId]);

  const pacingPlan: CohortEvidencePacingStep[] = useMemo(() => {
    if (edition.pacingPlan?.length) return edition.pacingPlan;
    return briefing.lectureScript.slice(0, 4).map((step, idx) => ({
      subquestionId: l1.subquestions[idx]?.subquestionId ?? firstSubqId,
      label: step.segmentTitle,
      minutes: step.suggestedMinutes,
      focus: step.priority === "critical"
    }));
  }, [edition.pacingPlan, briefing.lectureScript, l1.subquestions, firstSubqId]);

  const mainlineCards: CohortEvidenceMainlineCard[] = useMemo(() => {
    if (edition.mainlineCards?.length) return edition.mainlineCards;
    return l1.subquestions.map((sq, idx) => {
      const sqFindings = findingsBySubq.get(sq.subquestionId) ?? [];
      const firstFinding = sqFindings[0];
      const scriptStep = briefing.lectureScript[idx];
      const tone: "brief" | "critical" | "tiered" =
        sq.scoreRate < 0.2 ? "tiered" : sq.scoreRate < 0.45 ? "critical" : "brief";
      const denom = sq.evaluatedSampleCount > 0 ? sq.evaluatedSampleCount : l1.sampleCount;
      const heading = formatSubquestionHeading(sq.title, idx);
      return {
        subquestionId: sq.subquestionId,
        subqLabel: `${heading.badge} · ${tone === "critical" ? "核心卡点" : tone === "tiered" ? "分层抢分" : "快速清雷"}`,
        priorityLabel: scriptStep ? `约 ${scriptStep.suggestedMinutes} 分钟` : "重点讲评",
        priorityTone: tone,
        headlineMetric: `${sq.fullSubqCount}/${denom} 人满分`,
        metricSub: `得分率 ${pctText(sq.scoreRate)}`,
        title: firstFinding?.title || `${heading.badge} 关键步骤与典型错例`,
        summary: firstFinding?.observation
          ? truncateMathSafeProse(firstFinding.observation, 96)
          : `均分 ${sq.meanScore}/${sq.maxScore} 分，空白 ${sq.pureBlankCount} 人。`,
        footerText: `查看 ${heading.badge} 卷面实证`
      };
    });
  }, [edition.mainlineCards, l1.subquestions, l1.sampleCount, findingsBySubq, briefing.lectureScript]);

  const triggerPhotoClick = (example: CohortEvidenceExample, finding: CohortEvidenceFinding, groupTitle: string) => {
    setHoverPreview(null);
    if (!example.photoUrl) return;
    if (onInspectEvidencePhoto) {
      onInspectEvidencePhoto({
        photoUrl: example.photoUrl,
        title: example.label,
        group: `${groupTitle} · ${finding.title}`,
        quote: example.quote,
        meaning: example.meaning,
        lead: finding.classroomQuestion,
        subquestionId: resolveFindingSubqId(finding, firstSubqId)
      });
    } else {
      window.open(example.photoUrl, "_blank", "noopener,noreferrer");
    }
  };

  const renderExampleCard = (
    example: CohortEvidenceExample,
    finding: CohortEvidenceFinding,
    groupTitle: string,
    compactPortrait: boolean
  ) => {
    const isPortrait = example.layoutHint === "portrait";
    const thumbButton = example.photoUrl ? (
      <button
        type="button"
        className="cer-thumb-btn"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") {
            setHoverPreview({ src: example.photoUrl!, title: example.label, quote: example.quote });
          }
        }}
        onPointerLeave={() => setHoverPreview(null)}
        onClick={() => triggerPhotoClick(example, finding, groupTitle)}
        aria-label={`${example.label} 手写切片，点击打开课堂投屏`}
      >
        <img src={example.photoUrl} alt={`${example.label} 匿名手写局部`} />
      </button>
    ) : null;

    return (
      <figure key={`${finding.id}-${example.label}`} className="cer-paper-item">
        <div className="cer-paper-head">
          <span className="cer-paper-label"><PedagogicalMathProse value={example.label} inline /></span>
          {example.tag && <span className={`cer-paper-tag ${example.tagTone ?? "neutral"}`}><PedagogicalMathProse value={example.tag} inline /></span>}
        </div>
        {compactPortrait && isPortrait && thumbButton ? (
          <div className="cer-portrait-body">
            {thumbButton}
            <div className="cer-portrait-meta">
              <div className="cer-paper-quote"><PedagogicalMathProse value={example.quote} inline /></div>
              <p className="cer-paper-meaning"><PedagogicalMathProse value={example.meaning} /></p>
            </div>
          </div>
        ) : (
          <>
            {thumbButton}
            <div className="cer-paper-quote"><PedagogicalMathProse value={example.quote} inline /></div>
            <p className="cer-paper-meaning"><PedagogicalMathProse value={example.meaning} /></p>
          </>
        )}
      </figure>
    );
  };

  return (
    <div className="cohort-evidence-report">
      {/* 一、学情定调与讲评主线 */}
      <section id="handout-sec-overview" className="handout-chapter">
        <header className="handout-chapter-head">
          <h2>一、学情定调与讲评主线</h2>
          {hasBuiltInSim ? (
            <button
              type="button"
              className="cer-inline-action"
              onClick={() => setSimModalRequest({ preset: "opt", graphMode: "ek", contextLabel: "全景运动演示" })}
            >
              <Film size={14} /> 中央打开运动演示
            </button>
          ) : (
            <span className="cer-chapter-note">以下比例统一以全班 {l1.sampleCount} 份有效卷为基准</span>
          )}
        </header>

        <div className="cer-lead-box">
          <p><PedagogicalMathProse value={briefing.executiveSummary} /></p>
          {isStale && (
            <p className="cer-stale-note">
              当前展示版本基于发布时的 {briefing.basedOnSampleCount} 份答卷，批改记录此后已有更新，可点击顶部按钮一键刷新。
            </p>
          )}
        </div>

        <SampleReliabilityStrip l1={l1} deepDiagnosis={briefing.deepDiagnosis} />

        {pacingPlan.length > 0 && (
          <div className="cer-pacing-ribbon" aria-label="建议讲评节奏">
            {pacingPlan.map((step, idx) => (
              <a
                key={`${step.subquestionId}-${idx}`}
                href={`#handout-subq-${step.subquestionId}`}
                className={`cer-pacing-seg ${step.focus ? "is-focus" : ""}`}
                style={{ flexGrow: Math.max(1, step.minutes) }}
              >
                <strong><PedagogicalMathProse value={step.label} inline /></strong>
                <span>{step.minutes} min</span>
              </a>
            ))}
          </div>
        )}

        <div className="cer-mainline-grid">
          {mainlineCards.map((card) => (
            <a key={card.subquestionId} href={`#handout-subq-${card.subquestionId}`} className={`cer-mainline-card ${card.priorityTone === "critical" ? "is-core" : ""}`}>
              <div>
                <div className="cer-mainline-top">
                  <span className="cer-subq-tag">{card.subqLabel}</span>
                  <span className={`cer-priority-tag ${card.priorityTone}`}>{card.priorityLabel}</span>
                </div>
                <div className="cer-mainline-metric">
                  {card.headlineMetric}
                  {card.metricSub && <small>{card.metricSub}</small>}
                </div>
                <h4><PedagogicalMathProse value={card.title} inline /></h4>
                <p><PedagogicalMathProse value={card.summary} /></p>
              </div>
              <div className="cer-mainline-foot">
                <span>{card.footerText || "查看本问实证"}</span>
                <span>↓</span>
              </div>
            </a>
          ))}
        </div>

        <p className="cer-baseline-note">
          <PedagogicalMathProse
            value={edition.cohortBaselineNote || `注：全篇达标率均以全班 ${l1.sampleCount} 份有效答卷为统一分母（含未动笔空白卷），各小问与步骤之间可直接横向对比。`}
            inline
          />
        </p>
      </section>

      {/* 二、原题装置与评分标准 */}
      <section id="handout-sec-question" className="handout-chapter">
        <header className="handout-chapter-head">
          <h2>二、原题装置与评分标准</h2>
          <span className="cer-chapter-note">
            {materials.diagramAsset ? "右侧仅保留纯装置题图，官方评分细则已转写为结构化公式" : "原题配图与结构化评分标准对照"}
          </span>
        </header>

        <div className="cer-question-grid">
          <div className="cer-question-copy">
            <h3><BookOpen size={15} /> 原题题干（满分 {l1.totalScore} 分）</h3>
            <div className="cer-question-stem">
              <PedagogicalMathProse value={materials.questionText || "（纯图题面，见右侧原题图）"} />
            </div>
            {edition.symbolGuards && edition.symbolGuards.length > 0 && (
              <div className="cer-symbol-guards">
                {edition.symbolGuards.map((chip, idx) => (
                  <span key={idx} className="cer-symbol-chip">
                    <PedagogicalMathProse value={chip} inline />
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="cer-right-card">
            <div className="cer-right-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "diagram"}
                className={`cer-tab-btn ${rightTab === "diagram" ? "active" : ""}`}
                onClick={() => setRightTab("diagram")}
              >
                {materials.diagramAsset ? (isPhysics ? "原题物理装置图" : "原题示意图") : "原题配图"}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "rubric"}
                className={`cer-tab-btn ${rightTab === "rubric" ? "active" : ""}`}
                onClick={() => setRightTab("rubric")}
              >
                官方参考解答与评分标准
              </button>
            </div>

            {rightTab === "diagram" ? (
              <div className="cer-diagram-panel">
                {primaryDiagram ? (
                  <>
                    <button
                      type="button"
                      className="cer-diagram-frame"
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") {
                          setHoverPreview({
                            src: primaryDiagram.url,
                            title: materials.diagramAsset ? (isPhysics ? "原题物理装置图" : "原题示意图") : "原题配图",
                            quote: l1.templateTitle
                          });
                        }
                      }}
                      onPointerLeave={() => setHoverPreview(null)}
                      onClick={() => {
                        setHoverPreview(null);
                        if (onInspectEvidencePhoto) {
                          onInspectEvidencePhoto({
                            photoUrl: primaryDiagram.url,
                            title: materials.diagramAsset ? (isPhysics ? "原题物理装置图" : "原题示意图") : "原题配图",
                            group: l1.templateTitle,
                            quote: `满分 ${l1.totalScore} 分`,
                            meaning: "已保留清晰原题示意图，供课堂白板对照讲解。",
                            lead: "结合原题配图核对各阶段专有符号与已知条件。",
                            isMaterialImage: true
                          });
                        } else {
                          window.open(primaryDiagram.url, "_blank", "noopener,noreferrer");
                        }
                      }}
                    >
                      <img src={primaryDiagram.url} alt={isPhysics ? "原题物理装置示意图" : "原题配图"} />
                    </button>
                    <div className="cer-scan-caption">
                      <span>{materials.diagramAsset ? "纯装置示意图 · 移入自动放大" : "原题扫描配图 · 移入自动放大"}</span>
                    </div>
                  </>
                ) : (
                  <p className="cer-empty-note">当前模板为纯文字题干，无附加原题配图。</p>
                )}
              </div>
            ) : (
              <div className="cer-rubric-panel">
                {hasStructuredRubric ? (
                  <>
                    <div className="cer-rubric-scroll">
                      {materials.structuredRubric!.map((sq) => (
                        <div key={sq.subquestionId} className="cer-rubric-block">
                          <div className="cer-rubric-block-head">
                            <strong>第({sq.subquestionId})问 · <PedagogicalMathProse value={sq.title} inline /></strong>
                            <span>共 {sq.maxScore} 分</span>
                          </div>
                          {sq.referenceAnswers.length > 0 && (
                            <div className="cer-rubric-ans">
                              参考答案：
                              {sq.referenceAnswers.map((ans, aIdx) => (
                                <span key={`${aIdx}-${ans}`}>
                                  {aIdx > 0 ? " / " : ""}
                                  <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                                </span>
                              ))}
                            </div>
                          )}
                          {sq.steps.map((step) => (
                            <div key={step.id} className="cer-rubric-step">
                              <span>
                                <PedagogicalMathProse value={`${step.title}${step.expected ? `：${step.expected}` : ""}`} inline />
                              </span>
                              <em className="cer-rubric-pts">{step.score} 分</em>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                    {materials.referenceImages.length > 0 && (
                      <div className="cer-scan-caption">
                        <span>已按官方评分标准结构化转写</span>
                        <button
                          type="button"
                          className="cer-link-btn"
                          onClick={() => {
                            const refImg = materials.referenceImages[0]!;
                            if (onInspectEvidencePhoto) {
                              onInspectEvidencePhoto({
                                photoUrl: refImg.url,
                                title: "官方参考解答原卷扫描",
                                group: l1.templateTitle,
                                quote: "原始评分标准扫描图",
                                meaning: "用于核对原始纸面评分标准与采分细则。",
                                lead: "日常讲评推荐直接使用上方结构化转写公式。",
                                isMaterialImage: true
                              });
                            } else {
                              window.open(refImg.url, "_blank", "noopener,noreferrer");
                            }
                          }}
                        >
                          查看官方原卷扫描图
                        </button>
                      </div>
                    )}
                  </>
                ) : materials.referenceText ? (
                  <div className="cer-rubric-scroll">
                    <PedagogicalMathProse value={materials.referenceText} />
                  </div>
                ) : (
                  <p className="cer-empty-note">暂无文字版官方参考解答。</p>
                )}
              </div>
            )}
          </div>
        </div>

        {isPhysics && (
          <div id="handout-motion">
            {hasBuiltInSim && (
              <div className="pds-mode-switch">
                <div className="pds-mode-tabs" role="tablist" aria-label="物理动态演示模式切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={diagramMode === "library"}
                    className={`pds-mode-tab ${diagramMode === "library" ? "is-active" : ""}`}
                    onClick={() => setDiagramMode("library")}
                  >
                    高频物理母题模板库（5 套）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={diagramMode === "builtin"}
                    className={`pds-mode-tab ${diagramMode === "builtin" ? "is-active" : ""}`}
                    onClick={() => setDiagramMode("builtin")}
                  >
                    本卷定制三段仿真
                  </button>
                </div>
              </div>
            )}
            {hasBuiltInSim && diagramMode === "builtin" ? (
              <SwingBeltFlightAnimation onOpenModal={(req) => setSimModalRequest(req)} />
            ) : (
              <PhysicsDiagramStage
                questionContext={diagramQuestionContext}
                onOpenModal={(tplId) => setDiagramModalTemplate(tplId)}
              />
            )}
          </div>
        )}
      </section>

      {/* 三、逐问卷面实证与课堂引回 */}
      <section id="handout-sec-subquestions" className="handout-chapter">
        <header className="handout-chapter-head">
          <h2>三、逐问卷面实证与课堂引回</h2>
          <span className="cer-chapter-note">鼠标移至手写切片自动高斯模糊放大预览；点击切片进入课堂投屏</span>
        </header>

        {l1.subquestions.map((sq, sqIdx) => {
          const heading = formatSubquestionHeading(sq.title, sqIdx);
          const groupTitle = `${heading.badge} ${heading.displayTitle}`.trim();
          const sqFindings = findingsBySubq.get(sq.subquestionId) ?? [];
          return (
            <section key={sq.subquestionId} id={`handout-subq-${sq.subquestionId}`} className="cer-subq-section">
              <header className="cer-subq-head">
                <div className="cer-subq-title-wrap">
                  <span className="cer-subq-badge">{heading.badge} · {sq.maxScore} 分</span>
                  <h3><PedagogicalMathProse value={heading.displayTitle} inline /></h3>
                </div>
                <div className="cer-subq-stats">
                  <span>均分 <strong>{sq.meanScore} / {sq.maxScore}</strong></span>
                  <span>得分率 <strong className={sq.scoreRate < 0.45 ? "low" : sq.scoreRate < 0.7 ? "mid" : "high"}>{pctText(sq.scoreRate)}</strong></span>
                  <span>满分 <strong>{sq.fullSubqCount}</strong> · 部分 <strong>{sq.partialOrStalledCount}</strong> · 空白 <strong>{sq.pureBlankCount}</strong></span>
                </div>
              </header>

              <ScorePointMasteryTable sq={sq} cohortSize={l1.sampleCount} />

              {sqFindings.map((finding) => {
                const badge = formatFindingBadge(finding, l1.sampleCount);
                const simJump = hasBuiltInSim ? defaultSimJumpForFinding(finding, sq.subquestionId) : null;
                const hasMatrix = (finding.misconceptionMatrix?.length ?? 0) > 0;
                const isSingleWithMatrix = finding.examples.length === 1 && hasMatrix;
                const singleExample = finding.examples[0];
                const singlePortrait = singleExample?.layoutHint === "portrait";

                return (
                  <article key={finding.id} id={`evidence-${finding.id}`} className="cer-finding-card">
                    <header className="cer-finding-head">
                      <h4><PedagogicalMathProse value={finding.title} inline /></h4>
                      <span className={`cer-finding-badge ${badge.tone}`}><PedagogicalMathProse value={badge.text} inline /></span>
                    </header>

                    <p className="cer-finding-summary"><PedagogicalMathProse value={finding.observation} /></p>

                    {isSingleWithMatrix && singleExample ? (
                      <div className={`cer-single-split ${singlePortrait ? "portrait-left" : "landscape-left"}`}>
                        {renderExampleCard(singleExample, finding, groupTitle, false)}
                        <div className="cer-misconception-strip">
                          <h5>高频错答对照账本</h5>
                          <div className="cer-misconception-rows">
                            {finding.misconceptionMatrix!.map((row, rIdx) => (
                              <div key={rIdx} className="cer-misconception-row">
                                <strong><PedagogicalMathProse value={row.answer} inline /></strong>
                                <span className="cnt">{row.countText}</span>
                                <span><PedagogicalMathProse value={row.diagnosis} inline /></span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : finding.examples.length > 0 ? (
                      <div className={`cer-papers-grid cols-${Math.min(3, finding.examples.length)}`}>
                        {finding.examples.map((ex) => renderExampleCard(ex, finding, groupTitle, finding.examples.length <= 2))}
                      </div>
                    ) : null}

                    <div className="cer-board-grid">
                      <div className="cer-board-col">
                        <h5>板书规范对照</h5>
                        <p><PedagogicalMathProse value={finding.derivation} /></p>
                      </div>
                      <div className="cer-board-col">
                        <h5>课堂一句话追问</h5>
                        <p><PedagogicalMathProse value={finding.classroomQuestion} /></p>
                        {simJump && (
                          <button
                            type="button"
                            className="cer-sim-trigger"
                            onClick={() => setSimModalRequest(simJump)}
                          >
                            ▶ 居中演示：{simJump.contextLabel}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          );
        })}
      </section>

      {/* 鼠标悬停自动放大（带高斯模糊遮罩） */}
      {hoverPreview && typeof document !== "undefined" && createPortal(
        <div className="analytics-evidence-preview" aria-hidden="true">
          <div className="analytics-evidence-preview-card">
            <div className="analytics-evidence-preview-image">
              <img src={hoverPreview.src} alt="" />
            </div>
            <div className="analytics-evidence-preview-caption">
              <strong>{hoverPreview.title}</strong>
              <span><PedagogicalMathProse value={hoverPreview.quote} inline /></span>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 中央大屏物理运动仿真模态框 */}
      {hasBuiltInSim && (
        <SwingBeltFlightModal
          open={simModalRequest !== null}
          request={simModalRequest}
          onClose={() => setSimModalRequest(null)}
        />
      )}

      {/* 参数化高频物理母题中央投屏模态框（仅物理学科挂载） */}
      {isPhysics && (
        <PhysicsDiagramModal
          open={diagramModalTemplate !== null}
          initialTemplateId={diagramModalTemplate ?? undefined}
          questionContext={diagramQuestionContext}
          onClose={() => setDiagramModalTemplate(null)}
        />
      )}
    </div>
  );
}
