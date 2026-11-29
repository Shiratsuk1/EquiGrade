import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  Check,
  CheckCircle2,
  Eye,
  ImagePlus,
  LoaderCircle,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ShieldCheck,
  Sparkles
} from "lucide-react";
import {
  COMMERCIAL_COMPLIANCE_BANNER,
  isExternalWebGradingDisabled,
  type ProductMode,
  type ResolvedProductMode
} from "../shared/productMode";
import type {
  GradingHistoryRecord,
  GradingResult,
  GradingTemplateSummary
} from "../shared/types";
import { MAX_IMAGE_BYTES } from "../shared/uiConstants";
import { formatRecordTaskLabel, isRecordPendingHumanReview } from "../shared/gradingPlatform";
import { isAnswerImageDecoded, prepareAnswerImage } from "./answerImage";
import { api } from "./api";
import { MathText } from "./Formula";
import { fetchHistoryRevision, fetchRecordDetailLight } from "./historyRecordsService";
import { isSupportedImageFile, useWindowFilePaste } from "./clipboardFiles";
import { buildReadableFallbackText } from "./math";
import batchPdfIllustration from "./assets/illustrations/batch-pdf-dropzone.svg";
import complianceShieldIllustration from "./assets/illustrations/compliance-shield.svg";
import emptyRecordsIllustration from "./assets/illustrations/empty-records.svg";
import reviewAllClearIllustration from "./assets/illustrations/review-all-clear.svg";
import {
  AiDecisionProcessPanel,
  OpticalEvidenceStage,
  cleanRecordDisplayTitle,
  humanReviewBadge,
  stripRawFingerprintClue,
  type HistoryRecordDetailRow
} from "./HumanReviewPanel";
import { pushRoute } from "./navigation";
import { RecordDetailCache } from "./recordDetailCache";

function formatStandaloneRecordTitle(rawTitle: string): string {
  const cleaned = cleanRecordDisplayTitle(rawTitle);
  return cleaned.replace(/^(?:智学网|睿芽云|第三方网阅)答卷/, "答卷任务");
}

function formatShortTime(value: unknown): string {
  if (typeof value !== "string") return "--:--:--";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "--:--:--" : date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function ComplianceStatusChip({ productMode }: { productMode: ResolvedProductMode }) {
  return (
    <span
      className="optical-adapter-chip commercial-compliance-chip"
      title={productMode.complianceSubtitle}
      data-product-mode={productMode.mode}
    >
      <ShieldCheck size={13} />
      <b>{productMode.complianceBannerText || COMMERCIAL_COMPLIANCE_BANNER}</b>
    </span>
  );
}

export function ProductModeSettingsCard({
  productMode,
  onProductModeChanged
}: {
  productMode: ResolvedProductMode;
  onProductModeChanged: (next: ResolvedProductMode) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const isCommercial = isExternalWebGradingDisabled(productMode);

  const switchMode = async (nextMode: ProductMode) => {
    if (productMode.lockedByEnv || saving || nextMode === productMode.mode) return;
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await api<ResolvedProductMode>("/api/product-mode", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productMode: nextMode,
          compliance: {
            disableExternalWebGrading: nextMode === "standalone_commercial"
          }
        })
      });
      const win = window as Window & { electronHost?: { syncProductMode?: () => Promise<ResolvedProductMode> } };
      const synced = win.electronHost?.syncProductMode
        ? await win.electronHost.syncProductMode().catch(() => updated)
        : updated;
      onProductModeChanged(synced);
      setFeedback({
        tone: "ok",
        text: nextMode === "standalone_commercial"
          ? "已切换为对外商业独立合规模式：第三方网阅注入与自动提交已立即物理隔离。"
          : "已切换为内部全功能模式：嵌入式阅卷浏览器已自动恢复就绪。"
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "切换运行模式失败"
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="desktop-section commercial-mode-card" data-product-mode={productMode.mode}>
      <div className="desktop-section-heading">
        <div>
          <span>商业合规与运行模式</span>
          <h2>{productMode.displayName}</h2>
        </div>
        <span className={isCommercial ? "desktop-status-label active" : "desktop-status-label locked"}>
          {productMode.lockedByEnv ? (
            <>
              <Lock size={12} />
              环境变量锁定 ({productMode.envVarName})
            </>
          ) : isCommercial ? (
            <>
              <ShieldCheck size={12} />
              零第三方网阅注入
            </>
          ) : (
            "内部调试可用"
          )}
        </span>
      </div>

      <p className="commercial-mode-summary">{productMode.complianceSubtitle}</p>

      <div className="desktop-setting-block vertical">
        <div className="desktop-setting-copy">
          <strong>运行模式切换</strong>
          <span>
            {productMode.lockedByEnv
              ? `当前工作台已由部署配置锁定为「${productMode.displayName}」，界面切换已停用以确保合规边界稳定。`
              : "对外商业交付时请启用独立合规模式：物理隔离第三方网阅网页读取、写分回填与自动提交，仅保留本地批改、风险分流与教师终审放行。"}
          </span>
        </div>
        <div className="desktop-segment-control" role="group" aria-label="产品运行模式">
          <button
            type="button"
            className={isCommercial ? "active" : ""}
            aria-pressed={isCommercial}
            disabled={productMode.lockedByEnv || saving}
            onClick={() => void switchMode("standalone_commercial")}
          >
            对外商业独立合规模式
          </button>
          <button
            type="button"
            className={!isCommercial ? "active" : ""}
            aria-pressed={!isCommercial}
            disabled={productMode.lockedByEnv || saving}
            onClick={() => void switchMode("full_internal")}
          >
            内部全功能模式
          </button>
        </div>
      </div>

      <div className="desktop-policy-list">
        <div>
          <span>第三方网阅页面隔离</span>
          <strong>{productMode.compliance.disableThirdPartyDomInjection ? "已物理隔离（不读取、不写入第三方阅卷网页）" : "内部调试启用"}</strong>
        </div>
        <div>
          <span>自动填分与自动提交</span>
          <strong>{productMode.compliance.disableAutoScoreSubmission ? "已全面禁用（成绩仅本地归档，须教师终审确认）" : "内部可控启用"}</strong>
        </div>
        <div>
          <span>成绩裁定边界</span>
          <strong>{productMode.compliance.requireTeacherFinalSignoff ? COMMERCIAL_COMPLIANCE_BANNER : "教师核对与人工复核留痕"}</strong>
        </div>
        <div>
          <span>本地独立闭环能力</span>
          <strong>评分标准建标 · 本地传图批改 · 风险分流复核 · 学情讲评导出（100% 独立可用）</strong>
        </div>
      </div>

      {feedback && (
        <div className={`commercial-mode-feedback ${feedback.tone}`} role="status">
          {feedback.tone === "ok" ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
          <span>{feedback.text}</span>
        </div>
      )}
    </section>
  );
}

export function StandaloneCommercialWorkbench({
  productMode
}: {
  productMode: ResolvedProductMode;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [templates, setTemplates] = useState<GradingTemplateSummary[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [gradingProgress, setGradingProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [uploadError, setUploadError] = useState("");
  const [uploadNotice, setUploadNotice] = useState("");

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [streamFilter, setStreamFilter] = useState<"all" | "pending_review">("all");
  const [streamRows, setStreamRows] = useState<Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }>>([]);
  const [selectedRecordId, setSelectedRecordId] = useState("");
  const [inspectedRow, setInspectedRow] = useState<HistoryRecordDetailRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showSwitchStatus, setShowSwitchStatus] = useState(false);
  const [detailError, setDetailError] = useState("");
  const selectedRecordRef = useRef("");
  const detailCache = useRef<RecordDetailCache<HistoryRecordDetailRow> | null>(null);
  const mountedRef = useRef(true);
  const batchAbortRef = useRef<AbortController | null>(null);
  const gradingActiveRef = useRef(false);

  if (!detailCache.current) {
    detailCache.current = new RecordDetailCache({
      revision: (signal) => fetchHistoryRevision(signal),
      load: (id, signal) => fetchRecordDetailLight(id, signal),
      prepare: (row, signal) => prepareAnswerImage(row.record.answerImage.url, signal),
      isPrepared: (row) => !row.record.answerImage.url || isAnswerImageDecoded(row.record.answerImage.url),
      publish: ({ row, loading, error }) => {
        setInspectedRow(row);
        setDetailLoading(loading);
        setDetailError(error);
      }
    });
  }

  const loadTemplates = useCallback(async () => {
    try {
      const items = await api<GradingTemplateSummary[]>("/api/templates");
      setTemplates(items);
      setSelectedTemplateId((prev) => (prev && items.some((item) => item.id === prev) ? prev : items[0]?.id ?? ""));
    } catch {
      // Non-blocking: user can still navigate to /templates.
    }
  }, []);

  const loadStream = useCallback(async () => {
    try {
      const payload = await api<{ records: Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }> }>(
        "/api/history-records?limit=200&summary=true&dedupeRubrics=1"
      );
      setStreamRows(payload.records ?? []);
    } catch {
      // Keep previous stream rows on transient error.
    }
  }, []);

  const selectRecord = useCallback((recordId: string) => {
    selectedRecordRef.current = recordId;
    setSelectedRecordId(recordId);
    const idx = streamRows.findIndex((item) => item.record.id === recordId);
    if (idx >= 0) {
      detailCache.current?.prefetch([
        streamRows[idx + 1]?.record.id,
        streamRows[idx - 1]?.record.id
      ]);
    }
    return detailCache.current!.select(recordId);
  }, [streamRows]);

  useEffect(() => {
    setShowSwitchStatus(false);
    if (!detailLoading) return;
    const timer = window.setTimeout(() => setShowSwitchStatus(true), 150);
    return () => window.clearTimeout(timer);
  }, [detailLoading, selectedRecordId]);

  useEffect(() => {
    mountedRef.current = true;
    void loadTemplates();
    void loadStream();
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{
        recordId?: string;
        kind?: string;
        updatedRow?: HistoryRecordDetailRow;
        revision?: string;
      }>).detail;
      if (detail?.updatedRow) {
        detailCache.current?.prime(detail.updatedRow.record.id, detail.updatedRow, detail.revision);
        setStreamRows((prev) =>
          prev.map((item) =>
            item.record.id === detail.updatedRow!.record.id ? { ...item, record: detail.updatedRow!.record } : item
          )
        );
        return;
      }
      const detailId = detail?.recordId;
      if (detailId) detailCache.current?.invalidate(detailId);
      else detailCache.current?.invalidate();
      if (selectedRecordRef.current) void detailCache.current?.select(selectedRecordRef.current);
      void loadStream();
    };
    window.addEventListener("hengzhun:history-updated", onUpdated);
    return () => {
      mountedRef.current = false;
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      window.removeEventListener("hengzhun:history-updated", onUpdated);
      detailCache.current?.cancel({ silent: true });
    };
  }, [loadTemplates, loadStream]);

  useEffect(() => {
    if (!selectedRecordId && streamRows.length > 0) {
      void selectRecord(streamRows[0]!.record.id);
    }
  }, [selectedRecordId, streamRows, selectRecord]);

  const handleSelectFiles = (fileList: FileList | File[] | null, source: "upload" | "paste" = "upload") => {
    setUploadError("");
    setUploadNotice("");
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const valid: File[] = [];
    for (const file of files) {
      if (!isSupportedImageFile(file)) {
        setUploadError(`「${file.name}」不是 JPG、PNG 或 WEBP 图片文件`);
        return;
      }
      if (file.size <= 0) {
        setUploadError(`「${file.name}」为空文件，请重新选择有效的答卷图片`);
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setUploadError(`「${file.name}」超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 安全上限`);
        return;
      }
      valid.push(file);
    }
    setQueuedFiles(valid);
    if (source === "paste") {
      setUploadNotice(`已粘贴 ${valid.length} 份本地答卷图片，点击右侧即可开始预判分。`);
    }
  };

  useWindowFilePaste({
    enabled: !gradingProgress,
    accept: "image",
    allowMultiple: true,
    onFiles: (files) => handleSelectFiles(files, "paste"),
    onRejected: (message) => setUploadError(message)
  });

  const runLocalGradingBatch = async () => {
    if (!selectedTemplateId) {
      setUploadError("请先选择一个评分标准，或点击新建评分标准");
      return;
    }
    if (!queuedFiles.length || gradingProgress || gradingActiveRef.current) return;
    gradingActiveRef.current = true;
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setUploadError("");
    setUploadNotice("");
    let lastResultId = "";
    let succeeded = 0;
    let needsReview = 0;
    try {
      for (let i = 0; i < queuedFiles.length; i += 1) {
        if (controller.signal.aborted || !mountedRef.current) return;
        const file = queuedFiles[i]!;
        setGradingProgress({ current: i + 1, total: queuedFiles.length, fileName: file.name });
        const form = new FormData();
        form.append("image", file, file.name);
        form.append("studentId", file.name.replace(/\.[^.]+$/, ""));
        const result = await api<GradingResult>(`/api/templates/${encodeURIComponent(selectedTemplateId)}/grade`, {
          method: "POST",
          body: form,
          signal: controller.signal
        });
        if (controller.signal.aborted || !mountedRef.current) return;
        succeeded += 1;
        if (result.status === "needs_review") needsReview += 1;
        lastResultId = result.id;
        window.dispatchEvent(new CustomEvent("hengzhun:history-updated", { detail: { recordId: result.id } }));
      }
      if (!mountedRef.current || controller.signal.aborted) return;
      setQueuedFiles([]);
      setUploadNotice(
        `已完成 ${succeeded} 份本地 AI 证据级预判分（其中 ${needsReview} 份自动分流至待教师终审队列），请在下方核对证据并终审放行。`
      );
      await loadStream();
      if (lastResultId && mountedRef.current) {
        await selectRecord(lastResultId);
      }
    } catch (error) {
      if (controller.signal.aborted || !mountedRef.current) return;
      if (succeeded > 0) {
        setQueuedFiles((prev) => prev.slice(succeeded));
      }
      setUploadError(error instanceof Error ? error.message : "本地预判分执行失败");
    } finally {
      if (batchAbortRef.current === controller) batchAbortRef.current = null;
      gradingActiveRef.current = false;
      if (mountedRef.current) setGradingProgress(null);
    }
  };

  const recentStreamRows = useMemo(() => streamRows.slice(0, 60), [streamRows]);
  const visibleStreamRows = useMemo(() => {
    if (streamFilter === "pending_review") {
      return streamRows.filter((row) => isRecordPendingHumanReview(row.record));
    }
    return recentStreamRows;
  }, [streamRows, recentStreamRows, streamFilter]);
  const pendingCount = useMemo(
    () => streamRows.filter((row) => isRecordPendingHumanReview(row.record)).length,
    [streamRows]
  );
  const selectedSequenceIndex = useMemo(() => {
    const idx = streamRows.findIndex((row) => row.record.id === inspectedRow?.record.id);
    return idx >= 0 ? streamRows.length - idx : undefined;
  }, [streamRows, inspectedRow?.record.id]);

  return (
    <div className="desktop-job-page commercial-workbench" data-product-mode={productMode.mode}>
      <section
        className={`commercial-local-upload-card commercial-toolbar ${dragActive ? "drag-active" : ""}`}
        aria-label="本地答卷上传与预判分"
        onDragOver={(event) => {
          event.preventDefault();
          if (!dragActive) setDragActive(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          if (gradingProgress) return;
          handleSelectFiles(event.dataTransfer.files);
        }}
      >
        <div className="commercial-upload-controls">
          <img className="commercial-banner-illustration" src={complianceShieldIllustration} width={36} height={36} alt="" />
          <label className="commercial-template-select">
            <span>评分标准</span>
            <select
              aria-label="选择本地批改评分标准"
              value={selectedTemplateId}
              disabled={Boolean(gradingProgress)}
              onChange={(event) => setSelectedTemplateId(event.target.value)}
            >
              {templates.length === 0 ? (
                <option value="">暂无已保存评分标准，请先新建</option>
              ) : (
                templates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {buildReadableFallbackText(item.title)}（满分 {item.totalScore} 分 · 已批 {item.gradingCount} 份）
                  </option>
                ))
              )}
            </select>
          </label>

          <div className="commercial-upload-buttons">
            <button
              type="button"
              className="desktop-secondary-action"
              disabled={Boolean(gradingProgress)}
              title="支持点击选择、拖入图片或选中窗口后按 Ctrl+V 粘贴"
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={14} />
              {queuedFiles.length > 0 ? `已选 ${queuedFiles.length} 份答卷` : "选择 / Ctrl+V 粘贴答卷"}
            </button>
            <button
              type="button"
              className="desktop-save-button"
              disabled={!selectedTemplateId || queuedFiles.length === 0 || Boolean(gradingProgress)}
              onClick={() => void runLocalGradingBatch()}
            >
              {gradingProgress ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
              {gradingProgress
                ? `预判分中 (${gradingProgress.current}/${gradingProgress.total})`
                : "开始本地 AI 证据级预判分"}
            </button>
            <a className="desktop-secondary-action commercial-quicklink" href="/templates/new?electron=1">
              <Plus size={14} />新建标准
            </a>
            <a className="desktop-secondary-action commercial-quicklink" href="/analytics?electron=1">
              <BarChart3 size={14} />学情讲评
            </a>
          </div>
          <input
            ref={fileInputRef}
            className="desktop-visually-hidden"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              handleSelectFiles(event.target.files);
              event.currentTarget.value = "";
            }}
          />
        </div>
        {uploadError && (
          <div className="commercial-mode-feedback error" role="alert">
            <AlertTriangle size={14} />
            <span>{uploadError}</span>
          </div>
        )}
        {uploadNotice && (
          <div className="commercial-mode-feedback ok" role="status">
            <Check size={14} />
            <span>{uploadNotice}</span>
          </div>
        )}
      </section>

      <div className="desktop-workbench optical-workbench-grid">
        <aside className={railCollapsed ? "optical-stream-rail collapsed" : "optical-stream-rail"} aria-label="本地预判与风险分流队列">
          <header className="optical-rail-header">
            {!railCollapsed && (
              <div>
                <strong>风险分流与复核流</strong>
                <small>教师核对证据后本地终审放行</small>
              </div>
            )}
            <button
              type="button"
              className="optical-rail-collapse"
              title={railCollapsed ? "展开队列" : "收起队列"}
              onClick={() => setRailCollapsed((prev) => !prev)}
            >
              {railCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>
          </header>
          {!railCollapsed && (
            <>
              <div className="optical-rail-filters">
                <button
                  type="button"
                  className={streamFilter === "all" ? "active" : ""}
                  onClick={() => setStreamFilter("all")}
                >
                  全部 ({recentStreamRows.length})
                </button>
                <button
                  type="button"
                  className={streamFilter === "pending_review" ? "active" : ""}
                  onClick={() => setStreamFilter("pending_review")}
                >
                  待教师终审 ({pendingCount})
                </button>
              </div>
              <div className="optical-rail-list">
                {visibleStreamRows.length === 0 ? (
                  <div className="optical-rail-empty">
                    <img className="brand-rail-illustration" src={streamFilter === "pending_review" ? reviewAllClearIllustration : emptyRecordsIllustration} width={140} height={84} alt="" />
                    <span>
                      {streamFilter === "pending_review"
                        ? "当前无待复核异常卷，所有高风险项均已终审"
                        : "上传本地答卷图片即可开启 AI 证据级预判分"}
                    </span>
                  </div>
                ) : (
                  visibleStreamRows.map(({ record }, index) => {
                    const seq = streamRows.length - streamRows.findIndex((r) => r.record.id === record.id);
                    const clueLabel = formatRecordTaskLabel(record, seq);
                    const revBadge = humanReviewBadge(record);
                    const selected = selectedRecordId === record.id;
                    return (
                      <button
                        key={record.id}
                        type="button"
                        className={`optical-stream-card ${selected ? "selected" : ""} ${revBadge.tone}`}
                        title={buildReadableFallbackText(clueLabel.clue)}
                        onClick={() => void selectRecord(record.id)}
                      >
                        <div className="optical-stream-top">
                          <strong><MathText value={formatStandaloneRecordTitle(clueLabel.title)} detectUnwrappedLatex /></strong>
                          <b className="optical-stream-score">
                            <span className="teacher-score-value">{record.result.score}</span>
                            <span className="teacher-score-max">/{record.result.maxScore}</span>
                          </b>
                        </div>
                        {stripRawFingerprintClue(clueLabel.clue) && (
                          <small className="optical-stream-clue">
                            <MathText value={stripRawFingerprintClue(clueLabel.clue)} detectUnwrappedLatex />
                          </small>
                        )}
                        <div className="optical-stream-tags">
                          <i className={`rev-${revBadge.tone}`}>{revBadge.label}</i>
                        </div>
                        <span className="optical-stream-time">{formatShortTime(record.createdAt)} · #{index + 1}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </aside>

        <section className="desktop-browser-pane evidence-mode" aria-busy={detailLoading}>
          {inspectedRow ? (
            <div className={`desktop-evidence-content${detailLoading && showSwitchStatus ? " is-switching" : ""}`} inert={detailLoading}>
              {detailLoading && showSwitchStatus && (
                <div className="teacher-record-switch-hint" role="status" aria-live="polite">
                  <LoaderCircle className="spin" size={14} />
                  <span>正在切换答卷与高清原图，请稍候…</span>
                </div>
              )}
              <OpticalEvidenceStage
                record={inspectedRow.record}
                sequenceIndex={selectedSequenceIndex}
                onOpenFullRecord={(id) => pushRoute(`/history/${encodeURIComponent(id)}?electron=1`)}
              />
            </div>
          ) : (
            <div className="desktop-answer-loading commercial-upload-empty" role={detailError ? "alert" : "status"}>
              {detailLoading ? <LoaderCircle className="spin" size={28} /> : (
                <img className="brand-rail-illustration" src={batchPdfIllustration} width={160} height={96} alt="" />
              )}
              <strong>{detailError || (detailLoading ? "正在加载所选答卷…" : "请选择或上传答卷以查看原卷证据切片")}</strong>
              {!detailLoading && (
                <button type="button" onClick={() => fileInputRef.current?.click()}>
                  <ImagePlus size={14} />选择本地答卷图片
                </button>
              )}
            </div>
          )}
        </section>

        <aside className="desktop-template-inspector">
          <div className="desktop-inspector-head">
            <div>
              <span>AI 证据级预判分 · 教师终审</span>
              <strong>
                {inspectedRow ? (
                  <MathText value={inspectedRow.templateTitle} detectUnwrappedLatex subject={inspectedRow.rubric?.subject} />
                ) : (
                  "等待选择待复核答卷"
                )}
              </strong>
            </div>
            {inspectedRow && <b>{inspectedRow.record.result.score} / {inspectedRow.record.result.maxScore} 分</b>}
          </div>
          <div className="desktop-inspector-scroll">
            {inspectedRow ? (
              <AiDecisionProcessPanel
                key={inspectedRow.record.id}
                row={inspectedRow}
                commercialStandalone
                onUpdated={(updatedRow) => {
                  detailCache.current?.prime(updatedRow.record.id, updatedRow);
                  setInspectedRow(updatedRow);
                  setStreamRows((prev) =>
                    prev.map((item) =>
                      item.record.id === updatedRow.record.id ? { ...item, record: updatedRow.record } : item
                    )
                  );
                }}
              />
            ) : (
              <div className="desktop-inspector-empty">
                <Eye size={24} />
                <strong>独立合规终审就绪</strong>
                <span>选择左侧已预判答卷，即可核对逐小问公式依据、超清笔迹切片与扣分理由，并由教师一键确认放行。</span>
                <a className="desktop-save-button" href="/templates?electron=1">
                  <BookOpenCheck size={14} />管理评分标准
                </a>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
