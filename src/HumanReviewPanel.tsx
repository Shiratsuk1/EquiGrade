import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  FileWarning,
  Globe2,
  LoaderCircle,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles,
  ZoomIn,
  ZoomOut
} from "lucide-react";
import type {
  GradingArtifact,
  GradingHistoryRecord,
  HumanReviewStatus,
  Rubric,
  SubquestionResult
} from "../shared/types";
import {
  formatRecordTaskLabel,
  getEffectiveHumanReview,
  getSourceAdapterDescriptor,
  inferSourceContextFromRecord
} from "../shared/gradingPlatform";
import { api } from "./api";
import { MathText } from "./Formula";

export type HistoryRecordDetailRow = {
  record: GradingHistoryRecord;
  templateId: string;
  templateTitle: string;
  rubric: Rubric;
};

export function siteSubmissionBadge(
  record: Pick<GradingHistoryRecord, "siteSubmission" | "sourceContext" | "result" | "answerImage">
): {
  tone: "verified" | "uncertain" | "legacy" | "local" | "unsubmitted";
  label: string;
  compactLabel: string;
} {
  const explicit = record.siteSubmission;
  if (explicit?.status === "submitted_verified") {
    return {
      tone: "verified",
      label: `智学网已提交 ${explicit.submittedScore ?? "--"} 分${explicit.markedExcellent ? " · 已标优" : ""}`,
      compactLabel: `已交 ${explicit.submittedScore ?? "--"}分`
    };
  }
  if (explicit?.status === "submit_uncertain") {
    return {
      tone: "uncertain",
      label: "提交待核对（流水线已阻断）",
      compactLabel: "提交受阻"
    };
  }

  const source = inferSourceContextFromRecord(record);
  if (source.sourceType === "local_images") {
    return {
      tone: "local",
      label: "本机试批（不写智学网）",
      compactLabel: "本机试批"
    };
  }
  if (!explicit) {
    return {
      tone: "legacy",
      label: "已完成批改（早期批量记录）",
      compactLabel: "自动批改完成"
    };
  }
  return {
    tone: "unsubmitted",
    label: "未写回智学网（已阻断）",
    compactLabel: "未写回"
  };
}

export function humanReviewBadge(record: Pick<GradingHistoryRecord, "result" | "humanReview">): {
  tone: "auto" | "confirmed" | "suggested" | "done" | "pending";
  label: string;
  needsAttention: boolean;
} {
  const review = getEffectiveHumanReview(record);
  if (review.status === "manual_site_edit_confirmed") {
    return {
      tone: "done",
      label: review.suggestedScore !== undefined ? `已在智学网改分 (${review.suggestedScore})` : "已在智学网改分",
      needsAttention: false
    };
  }
  if (review.status === "suggested_change") {
    return {
      tone: "suggested",
      label: `建议改分 ${review.suggestedScore ?? "--"} 分（仅本机）`,
      needsAttention: true
    };
  }
  if (review.status === "confirmed_ai") {
    return { tone: "confirmed", label: "人工确认无误", needsAttention: false };
  }
  if (record.result.status === "needs_review" || (record.result.reviewReasons?.length ?? 0) > 0) {
    return { tone: "pending", label: "需人工复核", needsAttention: true };
  }
  return { tone: "auto", label: "AI 自动决断", needsAttention: false };
}

function isUnattemptedBlankSubquestion(sub: SubquestionResult): boolean {
  if (sub.score > 0 || sub.finalAnswerStatus === "correct") return false;
  if (sub.finalAnswerStatus === "missing") return true;
  const answer = (sub.studentFinalAnswer || "").trim();
  const hasWrittenAnswer = Boolean(answer) && !/^(未写出|未作答|空白|无作答|\[空白\])$/i.test(answer);
  if (hasWrittenAnswer) return false;
  return sub.decisions.length > 0 && sub.decisions.every(
    (d) =>
      d.awardedScore === 0 &&
      (d.status === "not_present" ||
        d.decisionSource === "synthetic_missing" ||
        /未作答|空白|未提供|未写出|仅写有题号/.test(d.reason || ""))
  );
}

/**
 * 清晰展示“AI 计算分 / 智学网提交状态 / 人工建议修正分 / 教师原生改分确认”四重分离状态，
 * 避免将本地复核记录误认为已经回写智学网。
 */
export function FourStateScoreCard({ record }: { record: GradingHistoryRecord }) {
  const siteBadge = siteSubmissionBadge(record);
  const submission = record.siteSubmission;
  const review = getEffectiveHumanReview(record);
  const source = inferSourceContextFromRecord(record);
  const descriptor = getSourceAdapterDescriptor(source.adapterId);
  const submittedText = submission?.status === "submitted_verified"
    ? `${submission.submittedScore ?? "--"} / ${submission.submittedMaxScore ?? record.result.maxScore}`
    : siteBadge.compactLabel;

  return (
    <section className="optical-four-state-card" aria-label="判分与站点状态分离对照">
      <div className="optical-four-state-grid">
        <article className="state-ai">
          <span>AI 计算分数</span>
          <strong>{record.result.score} <small>/ {record.result.maxScore}</small></strong>
          <small>{record.result.status === "needs_review" ? "AI 建议复核" : "AI 自动决断"}</small>
        </article>
        <article className={`state-site ${submission?.status ?? siteBadge.tone}`}>
          <span>智学网提交状态</span>
          <strong>{submittedText}</strong>
          <small>
            {submission?.status === "submitted_verified"
              ? `${submission.markedExcellent ? "已标“优” · " : ""}${submission.submittedAt ? new Date(submission.submittedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "已校验"}`
              : siteBadge.label}
          </small>
        </article>
        <article className={`state-suggested ${review.suggestedScore !== undefined ? "has-value" : ""}`}>
          <span>人工建议修正分数</span>
          <strong>{review.suggestedScore !== undefined ? `${review.suggestedScore} / ${record.result.maxScore}` : "未修改"}</strong>
          <small>仅本机记录 · 不自动回写</small>
        </article>
        <article className={`state-manual ${review.status === "manual_site_edit_confirmed" ? "confirmed" : ""}`}>
          <span>智学网手动改分确认</span>
          <strong>{review.status === "manual_site_edit_confirmed" ? "教师已确认修改" : "无改分登记"}</strong>
          <small>
            {review.manualSiteEditConfirmedAt
              ? new Date(review.manualSiteEditConfirmedAt).toLocaleString("zh-CN", { hour12: false })
              : descriptor.capabilities.supportsPostReviewWriteBack
                ? "等待回写"
                : "如需改分请在智学网原生页操作"}
          </small>
        </article>
      </div>
    </section>
  );
}

/**
 * 本地人工复核表单：仅保留本机复核意见、建议分与“我已在智学网原生页手动改分”显式确认。
 */
export function HumanReviewPanel({
  record,
  onUpdated,
  onJumpToBrowser,
  compact = false
}: {
  record: GradingHistoryRecord;
  onUpdated: (row: HistoryRecordDetailRow) => void;
  onJumpToBrowser?: () => void;
  compact?: boolean;
}) {
  const existing = getEffectiveHumanReview(record);
  const source = inferSourceContextFromRecord(record);
  const descriptor = getSourceAdapterDescriptor(source.adapterId);
  const [suggestedScoreInput, setSuggestedScoreInput] = useState(
    existing.suggestedScore !== undefined ? String(existing.suggestedScore) : ""
  );
  const [flaggedIds, setFlaggedIds] = useState<Set<string>>(
    () => new Set(existing.flaggedSubquestionIds ?? [])
  );
  const [reviewNote, setReviewNote] = useState(existing.reviewNote ?? "");
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const next = getEffectiveHumanReview(record);
    setSuggestedScoreInput(next.suggestedScore !== undefined ? String(next.suggestedScore) : "");
    setFlaggedIds(new Set(next.flaggedSubquestionIds ?? []));
    setReviewNote(next.reviewNote ?? "");
    setError("");
    setNotice("");
  }, [record.id, record.humanReview?.reviewedAt, record.humanReview?.status]);

  const toggleSubquestionFlag = (id: string) => {
    setFlaggedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const saveReview = async (mode: HumanReviewStatus, confirmManualSiteEdit = false) => {
    if (saving) return;
    setError("");
    setNotice("");
    const parsedScore = suggestedScoreInput.trim() === "" ? undefined : Number(suggestedScoreInput);
    if (parsedScore !== undefined && (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > record.result.maxScore)) {
      setError(`建议修正分数必须在 0 到 ${record.result.maxScore} 之间`);
      return;
    }
    if (mode === "suggested_change" && parsedScore === undefined && !reviewNote.trim()) {
      setError("请至少填写人工建议修正分数或复核意见");
      return;
    }

    setSaving(confirmManualSiteEdit ? "manual" : mode);
    try {
      const updated = await api<HistoryRecordDetailRow>(
        `/api/history-records/${encodeURIComponent(record.id)}/review`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: mode,
            ...(parsedScore !== undefined ? { suggestedScore: parsedScore } : {}),
            flaggedSubquestionIds: [...flaggedIds],
            reviewNote: reviewNote.trim(),
            confirmManualSiteEdit
          })
        }
      );
      onUpdated(updated);
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", { detail: { recordId: updated.record.id } }));
      setNotice(
        confirmManualSiteEdit
          ? "已记录“教师已在智学网原生页手动完成改分”（本系统未向网页自动写分）"
          : mode === "confirmed_ai"
            ? "已在本机确认 AI 判分无误"
            : "已保存本机复核建议（如需改分请在智学网原生页手动修改）"
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "复核记录保存失败");
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className={`optical-review-panel ${compact ? "compact" : ""}`} aria-label="人工复核与改分登记">
      {!compact && (
        <>
          <header className="optical-review-header">
            <div>
              <span>人工复核记录 · 仅本机留痕</span>
              <h4>改分登记与人工确认</h4>
            </div>
            <span className={`optical-review-tier ${descriptor.supportTier}`}>
              {descriptor.badgeLabel}
            </span>
          </header>
          <FourStateScoreCard record={record} />
        </>
      )}

      <div className="optical-review-form">
        <div className="optical-review-row">
          <label>
            <span>人工建议修正分数（满分 {record.result.maxScore}）</span>
            <input
              type="number"
              min={0}
              max={record.result.maxScore}
              step="0.5"
              value={suggestedScoreInput}
              placeholder={`AI 计算 ${record.result.score}`}
              onChange={(event) => setSuggestedScoreInput(event.target.value)}
            />
          </label>
          {record.result.subquestions.length > 0 && (
            <div className="optical-review-flags">
              <span>标记存疑小问</span>
              <div>
                {record.result.subquestions.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    className={flaggedIds.has(sub.id) ? "active" : ""}
                    onClick={() => toggleSubquestionFlag(sub.id)}
                  >
                    {sub.title || sub.id} ({sub.score}/{sub.maxScore})
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <label className="optical-review-note">
          <span>人工复核意见 / 误扣说明</span>
          <textarea
            rows={2}
            value={reviewNote}
            maxLength={2000}
            placeholder="例如：第 (2) 问末尾单位书写涂改后仍可辨认为 m/s，建议从 14 分手动调至 16 分。"
            onChange={(event) => setReviewNote(event.target.value)}
          />
        </label>

        {error && <div className="optical-review-feedback error"><AlertTriangle size={14} />{error}</div>}
        {notice && <div className="optical-review-feedback success"><CheckCircle2 size={14} />{notice}</div>}

        <div className="optical-review-actions">
          <button
            type="button"
            className="desktop-secondary-action"
            disabled={saving !== null}
            onClick={() => void saveReview("confirmed_ai", false)}
          >
            {saving === "confirmed_ai" ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
            确认 AI 无误
          </button>
          <button
            type="button"
            className="desktop-save-button"
            disabled={saving !== null}
            onClick={() => void saveReview("suggested_change", false)}
          >
            {saving === "suggested_change" ? <LoaderCircle className="spin" size={14} /> : <FileWarning size={14} />}
            保存本机建议
          </button>
          <button
            type="button"
            className={`optical-manual-confirm-btn ${existing.status === "manual_site_edit_confirmed" ? "confirmed" : ""}`}
            disabled={saving !== null}
            onClick={() => void saveReview("manual_site_edit_confirmed", true)}
          >
            {saving === "manual" ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}
            {existing.status === "manual_site_edit_confirmed" ? "已确认原生改分" : "我已在智学网手动改分"}
          </button>
          {onJumpToBrowser && (
            <button
              type="button"
              className="desktop-secondary-action"
              onClick={onJumpToBrowser}
            >
              <Globe2 size={14} />
              切到智学网网页
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * 工作台右侧「判分与复核」主视图：
 * 优先高亮展示 AI 的逐小问判分过程、公式推导依据与扣分点，使教师 1 秒扫读即可确认过程是否正确；
 * 本机人工复核表单默认收纳在底部抽屉中按需展开。
 */
export function AiDecisionProcessPanel({
  row,
  onUpdated,
  onJumpToBrowser
}: {
  row: HistoryRecordDetailRow;
  onUpdated: (row: HistoryRecordDetailRow) => void;
  onJumpToBrowser?: () => void;
}) {
  const { record, rubric } = row;
  const revBadge = humanReviewBadge(record);
  const siteBadge = siteSubmissionBadge(record);
  const review = getEffectiveHumanReview(record);
  const hasCustomReview = review.status === "suggested_change" || review.status === "manual_site_edit_confirmed";
  const [drawerOpen, setDrawerOpen] = useState(hasCustomReview);

  useEffect(() => {
    setDrawerOpen(
      record.humanReview?.status === "suggested_change" ||
      record.humanReview?.status === "manual_site_edit_confirmed"
    );
  }, [record.id, record.humanReview?.status]);

  const rubricSubqMap = useMemo(() => {
    const map = new Map<string, { title: string; points: Map<string, { title: string; expected: string }> }>();
    for (const item of rubric?.subquestions ?? []) {
      const pointMap = new Map<string, { title: string; expected: string }>();
      for (const p of item.scorePoints ?? []) {
        pointMap.set(p.id, { title: p.title, expected: p.expected });
      }
      map.set(item.id, { title: item.title, points: pointMap });
    }
    return map;
  }, [rubric]);

  const quickConfirmAi = async () => {
    try {
      const updated = await api<HistoryRecordDetailRow>(
        `/api/history-records/${encodeURIComponent(record.id)}/review`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "confirmed_ai" })
        }
      );
      onUpdated(updated);
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", { detail: { recordId: updated.record.id } }));
    } catch {
      setDrawerOpen(true);
    }
  };

  return (
    <div className="ai-process-inspector">
      {/* 1. 一眼总览头 */}
      <header className={`ai-verdict-hero ${revBadge.needsAttention ? "attention" : "clean"}`}>
        <div className="ai-verdict-top">
          <div className="ai-verdict-score">
            <strong>{record.result.score}</strong>
            <span>/ {record.result.maxScore} 分</span>
          </div>
          <div className="ai-verdict-badges">
            <span className={`ai-verdict-pill rev-${revBadge.tone}`}>
              {revBadge.tone === "pending" ? <AlertTriangle size={12} /> : <Sparkles size={12} />}
              {revBadge.label}
            </span>
            {siteBadge.tone === "uncertain" && (
              <span className="ai-verdict-pill site-uncertain">
                {siteBadge.compactLabel}
              </span>
            )}
          </div>
        </div>

        {/* 逐小问一秒扫读条 */}
        {record.result.subquestions.length > 0 && (
          <div className="ai-subq-jumpstrip" role="navigation" aria-label="小问得分分布">
            {record.result.subquestions.map((sub) => {
              const deducted = Math.max(0, Number((sub.maxScore - sub.score).toFixed(2)));
              const stateClass = sub.score >= sub.maxScore
                ? "full"
                : isUnattemptedBlankSubquestion(sub)
                  ? "blank"
                  : "partial";
              return (
                <a key={sub.id} href={`#ai-subq-${sub.id}`} className={`ai-subq-chip ${stateClass}`}>
                  <span>{sub.title || sub.id}</span>
                  <b>{sub.score}/{sub.maxScore}</b>
                  {stateClass === "full" && <em>✓</em>}
                  {stateClass === "partial" && <em>−{deducted}</em>}
                  {stateClass === "blank" && <em>未答</em>}
                </a>
              );
            })}
          </div>
        )}

        {/* 极少数需人工复核时高亮原因 */}
        {(record.result.reviewReasons?.length ?? 0) > 0 && (
          <div className="ai-review-reason-banner" role="alert">
            <AlertTriangle size={15} />
            <div>
              <strong>AI 标记需人工复核原因</strong>
              <p>{record.result.reviewReasons.join("；")}</p>
            </div>
          </div>
        )}

        {hasCustomReview && (
          <div className="ai-local-review-summary">
            <span>
              本机复核记录：{review.suggestedScore !== undefined ? `建议 ${review.suggestedScore} 分` : "已填写意见"}
              {review.status === "manual_site_edit_confirmed" ? "（教师已确认在智学网改分）" : "（未自动回写智学网）"}
            </span>
            {review.reviewNote && <small>{review.reviewNote}</small>}
          </div>
        )}

        {record.result.teacherCommentary?.overallComment && (
          <div className="ai-verdict-commentary">
            <MathText value={record.result.teacherCommentary.overallComment} />
          </div>
        )}
      </header>

      {/* 2. 核心区：逐小问 AI 判分过程与依据（大字体、高对比、公式完整渲染） */}
      <div className="ai-subq-process-list">
        {record.result.subquestions.map((sub) => {
          const rubricSub = rubricSubqMap.get(sub.id);
          const isFull = sub.score >= sub.maxScore;
          const isBlank = !isFull && isUnattemptedBlankSubquestion(sub);
          const deducted = Math.max(0, Number((sub.maxScore - sub.score).toFixed(2)));
          const answerText = (sub.studentFinalAnswer || "").trim();

          return (
            <section
              key={sub.id}
              id={`ai-subq-${sub.id}`}
              className={`ai-subq-card ${isFull ? "is-full" : isBlank ? "is-blank" : "is-partial"}`}
            >
              <header className="ai-subq-card-head">
                <div className="ai-subq-title-wrap">
                  <strong>第 {sub.title || sub.id} 问</strong>
                  {isFull ? (
                    <span className="ai-subq-tag full">✓ 满分直通</span>
                  ) : isBlank ? (
                    <span className="ai-subq-tag blank">未作答</span>
                  ) : (
                    <span className="ai-subq-tag partial">扣 {deducted} 分</span>
                  )}
                </div>
                <b className="ai-subq-card-score">{sub.score} / {sub.maxScore} 分</b>
              </header>

              <div className="ai-subq-answer-box">
                <span>卷面最终答案</span>
                <div>
                  {answerText ? (
                    <MathText value={answerText} formulaByDefault />
                  ) : (
                    <em className="muted-answer">{isBlank ? "卷面无作答" : "未写出最终答案（按过程评分点给分）"}</em>
                  )}
                </div>
                {!isFull && !isBlank && sub.finalAnswerReason && (
                  <p className="ai-subq-final-reason">
                    <MathText value={sub.finalAnswerReason} formulaByDefault />
                  </p>
                )}
              </div>

              {isFull ? (
                <details className="ai-subq-fold">
                  <summary>
                    <span><CheckCircle2 size={14} /> 首轮确认最终答案正确，按规则全部给满分（{sub.decisions.length} 个得分点）</span>
                    <ChevronDown size={15} />
                  </summary>
                  <ul className="ai-decision-points">
                    {sub.decisions.map((decision) => {
                      const rubricPoint = rubricSub?.points.get(decision.pointId);
                      return (
                        <li key={decision.pointId} className="awarded">
                          <div className="ai-decision-point-head">
                            <div>
                              <code>{decision.pointId}</code>
                              <strong>{rubricPoint?.title || "评分点"}</strong>
                            </div>
                            <span className="point-score awarded">+{decision.awardedScore}/{decision.maxScore}</span>
                          </div>
                          {decision.reason && (
                            <div className="ai-decision-reason">
                              <MathText value={decision.reason} formulaByDefault />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : isBlank ? (
                <details className="ai-subq-fold">
                  <summary>
                    <span>卷面未见本题有效书写，{sub.decisions.length} 个评分点均不得分（0/{sub.maxScore}）</span>
                    <ChevronDown size={15} />
                  </summary>
                  <ul className="ai-decision-points">
                    {sub.decisions.map((decision) => {
                      const rubricPoint = rubricSub?.points.get(decision.pointId);
                      return (
                        <li key={decision.pointId} className="zero">
                          <div className="ai-decision-point-head">
                            <div>
                              <code>{decision.pointId}</code>
                              <strong>{rubricPoint?.title || "评分点"}</strong>
                            </div>
                            <span className="point-score zero">0/{decision.maxScore}</span>
                          </div>
                          {decision.reason && (
                            <div className="ai-decision-reason">
                              <MathText value={decision.reason} formulaByDefault />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : (
                <ul className="ai-decision-points">
                  {sub.decisions.map((decision) => {
                    const rubricPoint = rubricSub?.points.get(decision.pointId);
                    const fullPoint = decision.awardedScore >= decision.maxScore;
                    const zeroPoint = decision.awardedScore === 0;
                    const tone = fullPoint ? "awarded" : zeroPoint ? "zero" : "partial";
                    return (
                      <li key={decision.pointId} className={tone}>
                        <div className="ai-decision-point-head">
                          <div>
                            <code>{decision.pointId}</code>
                            <strong>{rubricPoint?.title || "过程评分点"}</strong>
                          </div>
                          <span className={`point-score ${tone}`}>
                            {fullPoint ? `+${decision.awardedScore}/${decision.maxScore}` : `${decision.awardedScore}/${decision.maxScore}`}
                          </span>
                        </div>
                        {decision.reason && (
                          <div className="ai-decision-reason">
                            <MathText value={decision.reason} formulaByDefault />
                          </div>
                        )}
                        {!fullPoint && rubricPoint?.expected && (
                          <div className="ai-decision-expected">
                            <span>评分依据：</span>
                            <MathText value={rubricPoint.expected} formulaByDefault />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {/* 3. 底部按需展开的复核登记抽屉（不挤占主视野） */}
      <footer className="ai-review-drawer">
        <div className="ai-review-drawer-bar">
          <button
            type="button"
            className="ai-review-drawer-toggle"
            onClick={() => setDrawerOpen((prev) => !prev)}
            aria-expanded={drawerOpen}
          >
            <MessageSquarePlus size={14} />
            <span>{drawerOpen ? "收起人工复核 / 改分登记" : "人工复核 / 建议调分"}</span>
            {drawerOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {revBadge.tone === "pending" && (
            <button type="button" className="ai-quick-confirm-btn" onClick={() => void quickConfirmAi()}>
              <Check size={13} />确认 AI 无误
            </button>
          )}
          {onJumpToBrowser && (
            <button type="button" className="ai-quick-browser-btn" onClick={onJumpToBrowser} title="切回智学网网页">
              <Globe2 size={13} />去智学网
            </button>
          )}
        </div>
        {drawerOpen && (
          <div className="ai-review-drawer-body">
            <HumanReviewPanel
              record={record}
              onUpdated={onUpdated}
              onJumpToBrowser={onJumpToBrowser}
              compact
            />
          </div>
        )}
      </footer>
    </div>
  );
}

/**
 * 暗钛金光学答卷检视井 (#141a26)：用于离线/非切页状态高对比查验答卷原图、局部裁剪与识别摘要，
 * 避免与原生 Electron WebContentsView 视觉冲突。
 */
export function OpticalEvidenceStage({
  record,
  sequenceIndex,
  onReturnToBrowser,
  onOpenFullRecord
}: {
  record: GradingHistoryRecord;
  sequenceIndex?: number;
  onReturnToBrowser?: () => void;
  onOpenFullRecord?: (recordId: string) => void;
}) {
  const [viewer, setViewer] = useState<{ recordId: string; zoom: number; artifact: GradingArtifact | null }>(
    { recordId: record.id, zoom: 1, artifact: null });
  const currentViewer = viewer.recordId === record.id ? viewer : { recordId: record.id, zoom: 1, artifact: null };
  // Reset during render so returning to a record cannot restore another view's state.
  if (viewer.recordId !== record.id) setViewer(currentViewer);
  const canvas = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (canvas.current) { canvas.current.scrollTop = 0; canvas.current.scrollLeft = 0; }
  }, [record.id]);
  const { zoom, artifact: activeArtifact } = currentViewer;
  const setZoom = (update: (zoom: number) => number) => setViewer({ ...currentViewer, zoom: update(zoom) });
  const setActiveArtifact = (artifact: GradingArtifact | null) => setViewer({ ...currentViewer, artifact });
  const label = formatRecordTaskLabel(record, sequenceIndex);
  const previewArtifacts = (record.artifacts ?? []).filter((item) => item.mimeType.startsWith("image/") && item.url);
  const displayUrl = activeArtifact?.url || record.answerImage.url;

  return (
    <div className="optical-evidence-well">
      <header className="optical-evidence-bar">
        <div className="optical-evidence-meta">
          {label.isSimulated && (
            <span className="optical-clue-pill sim">模拟测试</span>
          )}
          <strong>{label.title}</strong>
          <small>{label.clue}</small>
        </div>
        <div className="optical-evidence-controls">
          <button type="button" title="缩小" onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(1))))}>
            <ZoomOut size={14} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" title="放大" onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(1))))}>
            <ZoomIn size={14} />
          </button>
          {onOpenFullRecord && (
            <button type="button" className="text-btn" onClick={() => onOpenFullRecord(record.id)}>
              <Eye size={13} />完整报告
            </button>
          )}
          {onReturnToBrowser && (
            <button type="button" className="primary-btn" onClick={onReturnToBrowser}>
              <Globe2 size={13} />返回智学网网页
            </button>
          )}
        </div>
      </header>

      <div className="optical-evidence-canvas" ref={canvas}>
        <img
          src={displayUrl}
          alt={label.title}
          style={{ transform: `scale(${zoom})`, transformOrigin: "top center" }}
        />
      </div>

      <footer className="optical-evidence-strip">
        <button
          type="button"
          className={!activeArtifact ? "active" : ""}
          onClick={() => setActiveArtifact(null)}
        >
          原图
        </button>
        {previewArtifacts.slice(0, 8).map((artifact) => (
          <button
            key={artifact.id}
            type="button"
            className={activeArtifact?.id === artifact.id ? "active" : ""}
            onClick={() => setActiveArtifact(artifact)}
            title={artifact.fileName}
          >
            {artifact.fileName.replace(/\.webp$|\.png$/i, "")}
          </button>
        ))}
        {record.result.subquestions.length > 0 && (
          <span className="optical-evidence-answers">
            识别作答：
            {record.result.subquestions.map((sub, idx) => (
              <b key={sub.id}>
                {idx > 0 ? " · " : ""}
                {sub.title}: <MathText value={sub.studentFinalAnswer || "未写出"} formulaByDefault />
              </b>
            ))}
          </span>
        )}
      </footer>
    </div>
  );
}
