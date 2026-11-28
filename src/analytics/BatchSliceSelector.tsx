import { useState } from "react";
import {
  BarChart3,
  Check,
  ChevronDown,
  Layers,
  Pencil,
  RotateCcw,
  Users,
  X
} from "lucide-react";
import type { CohortBatchSliceContext, CohortBatchSliceSummary } from "../../shared/types";
import { PedagogicalMathProse } from "./PedagogicalMathProse";

function pct(rate: number, digits = 0): string {
  if (!Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

function formatRangeShort(startAt: string, endAt: string): string {
  const s = new Date(startAt);
  const e = new Date(endAt);
  if (Number.isNaN(s.getTime())) return "";
  const fmt = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const sStr = fmt.format(s);
  if (Number.isNaN(e.getTime()) || Math.abs(e.getTime() - s.getTime()) < 60_000) {
    return sStr;
  }
  const sameDay = sStr.slice(0, 5) === fmt.format(e).slice(0, 5);
  if (sameDay) {
    const endTime = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(e);
    return `${sStr}–${endTime}`;
  }
  return `${sStr} 至 ${fmt.format(e)}`;
}

export function BatchSliceSelector({
  batchSlice,
  totalScore,
  loading = false,
  onSelectBatchIds,
  onRenameBatch
}: {
  batchSlice: CohortBatchSliceContext;
  totalScore: number;
  loading?: boolean;
  onSelectBatchIds: (batchIds: string[]) => void;
  onRenameBatch: (batchId: string, customName: string) => Promise<void>;
}) {
  const [compareOpen, setCompareOpen] = useState(false);
  const [multiMode, setMultiMode] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [savingRename, setSavingRename] = useState(false);

  const batches = batchSlice.batches;
  if (batches.length === 0) return null;

  const totalSamples = batches.reduce((sum, b) => sum + b.sampleCount, 0);
  const selectedSet = new Set(batchSlice.selectedBatchIds);
  const isAllSelected = selectedSet.size === 0;
  const hasMultipleBatches = batches.length > 1;

  const handleBatchClick = (batch: CohortBatchSliceSummary) => {
    if (loading) return;
    if (!multiMode) {
      if (selectedSet.size === 1 && selectedSet.has(batch.batchId)) {
        onSelectBatchIds([]);
      } else {
        onSelectBatchIds([batch.batchId]);
      }
      return;
    }
    const next = new Set(selectedSet);
    if (next.has(batch.batchId)) {
      next.delete(batch.batchId);
    } else {
      next.add(batch.batchId);
    }
    const nextArr = [...next];
    if (nextArr.length === 0 || nextArr.length === batches.length) {
      onSelectBatchIds([]);
    } else {
      onSelectBatchIds(nextArr);
    }
  };

  const beginEdit = (batch: CohortBatchSliceSummary) => {
    setEditingBatchId(batch.batchId);
    setDraftName(batch.customName ?? batch.label);
  };

  const commitRename = async (batchId: string) => {
    if (savingRename) return;
    setSavingRename(true);
    try {
      await onRenameBatch(batchId, draftName.trim());
      setEditingBatchId(null);
    } catch {
      // Keep the rename bar open so the teacher can adjust or retry.
    } finally {
      setSavingRename(false);
    }
  };

  const editingTarget = editingBatchId
    ? batches.find((b) => b.batchId === editingBatchId) ?? null
    : null;

  return (
    <section className="batch-slice-panel" aria-label="平行班与批改批次切片筛选">
      <div className="batch-slice-top">
        <div className="batch-slice-heading">
          <Users size={14} />
          <strong>平行班 / 批改批次</strong>
          <span className="batch-slice-sub">
            {hasMultipleBatches
              ? `按批改间隔 >${batchSlice.gapMinutes} 分钟自动识别 ${batches.length} 个自然批次`
              : "当前共 1 个批改批次（支持自定义班名）"}
          </span>
        </div>

        <div className="batch-slice-tools">
          {hasMultipleBatches && (
            <>
              <button
                type="button"
                className={`handout-mini-btn ${multiMode ? "is-active" : ""}`}
                onClick={() => setMultiMode((v) => !v)}
                title="开启后可勾选合并多个平行班联合统计"
              >
                <Layers size={11} />
                {multiMode ? "退出合并勾选" : "合并多班"}
              </button>
              <button
                type="button"
                className={`handout-mini-btn ${compareOpen ? "is-active" : ""}`}
                onClick={() => setCompareOpen((v) => !v)}
                aria-expanded={compareOpen}
              >
                <BarChart3 size={11} />
                平行班对比
                <ChevronDown size={11} className={`batch-chevron ${compareOpen ? "open" : ""}`} />
              </button>
            </>
          )}
          {!isAllSelected && (
            <button
              type="button"
              className="handout-mini-btn"
              disabled={loading}
              onClick={() => onSelectBatchIds([])}
            >
              <RotateCcw size={11} />
              切回全年级
            </button>
          )}
        </div>
      </div>

      <div className="batch-pill-strip" role="group" aria-label="切换平行班或批改批次">
        {hasMultipleBatches && (
          <button
            type="button"
            className={`batch-slice-pill ${isAllSelected ? "active" : ""}`}
            aria-pressed={isAllSelected}
            disabled={loading}
            onClick={() => onSelectBatchIds([])}
          >
            <span className="batch-pill-name">全年级汇总</span>
            <em className="batch-pill-meta">{totalSamples} 份</em>
          </button>
        )}

        {batches.map((batch) => {
          const isSelected = hasMultipleBatches ? selectedSet.has(batch.batchId) : true;
          return (
            <div
              key={batch.batchId}
              className={`batch-slice-pill-wrap ${isSelected ? "active" : ""}`}
            >
              <button
                type="button"
                className={`batch-slice-pill ${isSelected ? "active" : ""}`}
                aria-pressed={isSelected}
                disabled={loading}
                title={`${batch.label} · ${batch.sampleCount} 份 · 均分 ${batch.meanScore}/${totalScore} · 得分率 ${pct(batch.difficultyIndex, 1)}（${formatRangeShort(batch.startAt, batch.endAt)}）`}
                onClick={() => (hasMultipleBatches ? handleBatchClick(batch) : beginEdit(batch))}
              >
                {multiMode && hasMultipleBatches && (
                  <span className={`batch-check-dot ${isSelected ? "checked" : ""}`} aria-hidden="true">
                    {isSelected ? <Check size={10} /> : null}
                  </span>
                )}
                <span className="batch-pill-name">{batch.label}</span>
                <em className="batch-pill-meta">
                  {batch.sampleCount}份 · {pct(batch.difficultyIndex)}
                </em>
              </button>
              <button
                type="button"
                className="batch-rename-trigger"
                title={`重命名「${batch.label}」（如改为高三(2)班）`}
                aria-label={`重命名 ${batch.label}`}
                onClick={() => beginEdit(batch)}
              >
                <Pencil size={11} />
              </button>
            </div>
          );
        })}
      </div>

      {editingTarget && (
        <form
          className="batch-rename-bar"
          onSubmit={(event) => {
            event.preventDefault();
            void commitRename(editingTarget.batchId);
          }}
        >
          <span className="rename-label">为「{editingTarget.defaultLabel}」命名：</span>
          <input
            type="text"
            value={draftName}
            maxLength={40}
            autoFocus
            placeholder="例如：高三(2)班（留空恢复默认时段名）"
            onChange={(e) => setDraftName(e.target.value)}
            aria-label="自定义班级批次名称"
          />
          <button
            type="submit"
            className="desktop-save-button batch-rename-btn"
            disabled={savingRename}
          >
            <Check size={13} />
            保存班名
          </button>
          <button
            type="button"
            className="desktop-secondary-action batch-rename-btn"
            disabled={savingRename}
            onClick={() => setEditingBatchId(null)}
          >
            <X size={13} />
            取消
          </button>
        </form>
      )}

      {!isAllSelected && (
        <div className="batch-slice-active-note" role="status">
          <span>
            当前已切换至 <strong>{batchSlice.activeScopeLabel}</strong> 独立切片统计；此时导出「班级匿名错题投屏包」将自动仅含所选班级样本。
          </span>
        </div>
      )}

      {hasMultipleBatches && compareOpen && (
        <div className="batch-compare-table-wrap">
          <table className="batch-compare-table">
            <thead>
              <tr>
                <th>班级 / 批次</th>
                <th>批改时段</th>
                <th>有效份数</th>
                <th>均分 / 得分率</th>
                <th>满分率</th>
                <th>本批首要薄弱</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((batch) => {
                const isSelected = selectedSet.has(batch.batchId);
                return (
                  <tr key={batch.batchId} className={isSelected ? "is-selected" : ""}>
                    <td className="col-name">
                      <strong title={batch.label}>{batch.label}</strong>
                    </td>
                    <td className="col-time">{formatRangeShort(batch.startAt, batch.endAt)}</td>
                    <td className="col-num">{batch.sampleCount} 份</td>
                    <td className="col-rate">
                      <div className="batch-rate-cell">
                        <strong>
                          {batch.meanScore}/{totalScore}（{pct(batch.difficultyIndex, 1)}）
                        </strong>
                        <span className="batch-mini-bar" aria-hidden="true">
                          <i
                            className={
                              batch.difficultyIndex < 0.45
                                ? "low"
                                : batch.difficultyIndex >= 0.75
                                  ? "high"
                                  : "mid"
                            }
                            style={{ width: `${Math.min(100, Math.max(4, Math.round((Number.isFinite(batch.difficultyIndex) ? batch.difficultyIndex : 0) * 100)))}%` }}
                          />
                        </span>
                      </div>
                    </td>
                    <td className="col-num">
                      {batch.fullScoreCount} 人（{pct(batch.fullScoreRate, 0)}）
                    </td>
                    <td className="col-weakness"><PedagogicalMathProse value={batch.topWeaknessNote} inline /></td>
                    <td className="col-act">
                      <button
                        type="button"
                        className="handout-mini-btn"
                        disabled={loading}
                        onClick={() => onSelectBatchIds(isSelected && selectedSet.size === 1 ? [] : [batch.batchId])}
                      >
                        {isSelected && selectedSet.size === 1 ? "看全年级" : "单看本班"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
