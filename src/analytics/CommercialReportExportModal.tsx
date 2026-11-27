import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FileText,
  LoaderCircle,
  Presentation,
  X
} from "lucide-react";
import type { ElectronHostBridge } from "../../shared/electron";
import { api, authorizedFetch } from "../api";

export type CommercialReportExportKind = "student_diagnosis" | "class_deck";

interface DiagnosisRecordOption {
  recordId: string;
  studentLabel: string;
  score: number;
  maxScore: number;
  status: string;
  createdAt: string;
  evidenceBoxCount: number;
}

interface DiagnosisRecordsResponse {
  templateId: string;
  templateTitle: string;
  totalRecords: number;
  records: DiagnosisRecordOption[];
}

function getElectronHost(): ElectronHostBridge | undefined {
  return (window as Window & { electronHost?: ElectronHostBridge }).electronHost;
}

function triggerHtmlDownload(html: string, fileName: string): void {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

async function openHtmlPreviewWindow(params: {
  html: string;
  title: string;
  fileName: string;
  fullscreenPreferred: boolean;
}): Promise<boolean> {
  const host = getElectronHost();
  if (host?.openReportHtmlPreview) {
    const result = await host.openReportHtmlPreview({
      html: params.html,
      title: params.title,
      suggestedFileName: params.fileName,
      fullscreenPreferred: params.fullscreenPreferred
    });
    return Boolean(result?.ok);
  }
  const blob = new Blob([params.html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return Boolean(win);
}

export function CommercialReportExportModal({
  kind,
  templateId,
  templateTitle,
  selectedBatchIds,
  activeBatchLabel,
  onClose
}: {
  kind: CommercialReportExportKind;
  templateId: string;
  templateTitle: string;
  selectedBatchIds?: readonly string[];
  activeBatchLabel?: string;
  onClose: () => void;
}) {
  const defaultBatchClassName = kind === "class_deck" && selectedBatchIds?.length && activeBatchLabel
    ? activeBatchLabel.replace(/（\d+\s*份）$/, "").trim()
    : "";
  const [institutionName, setInstitutionName] = useState("衡准 · 精准学情诊断中心");
  const [className, setClassName] = useState(defaultBatchClassName);
  const [teacherNote, setTeacherNote] = useState("");
  const [selectedRecordId, setSelectedRecordId] = useState("");
  const [records, setRecords] = useState<DiagnosisRecordOption[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(kind === "student_diagnosis");
  const [submitting, setSubmitting] = useState<"download" | "preview" | null>(null);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setSubmitting(null);
    setError("");
    setSelectedRecordId("");
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [kind, templateId]);

  useEffect(() => {
    if (kind !== "student_diagnosis") {
      setLoadingRecords(false);
      return;
    }
    let active = true;
    setLoadingRecords(true);
    setError("");
    void api<DiagnosisRecordsResponse>(
      `/api/templates/${encodeURIComponent(templateId)}/reports/student-diagnosis/records`
    )
      .then((res) => {
        if (!active) return;
        setRecords(res.records ?? []);
      })
      .catch((reason) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : "加载学生批改清单失败");
      })
      .finally(() => {
        if (active) setLoadingRecords(false);
      });
    return () => {
      active = false;
    };
  }, [kind, templateId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, submitting]);

  const executeExport = async (action: "download" | "preview") => {
    if (submitting) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSubmitting(action);
    setError("");
    try {
      const params = new URLSearchParams();
      if (institutionName.trim()) params.set("institutionName", institutionName.trim());
      if (className.trim()) params.set("className", className.trim());
      if (kind === "student_diagnosis") {
        if (selectedRecordId) params.set("recordId", selectedRecordId);
        if (teacherNote.trim()) params.set("teacherNote", teacherNote.trim());
      } else if (selectedBatchIds && selectedBatchIds.length > 0) {
        params.set("batchIds", selectedBatchIds.join(","));
      }
      if (action === "download") params.set("download", "1");

      const endpoint = kind === "student_diagnosis"
        ? `/api/templates/${encodeURIComponent(templateId)}/reports/student-diagnosis`
        : `/api/templates/${encodeURIComponent(templateId)}/reports/class-misconception-deck`;
      const response = await authorizedFetch(`${endpoint}?${params.toString()}`, {
        signal: controller.signal
      });
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(errBody.error || `导出失败（HTTP ${response.status}）`);
      }

      const html = await response.text();
      if (controller.signal.aborted) return;

      const suggestedHeader = response.headers.get("X-Hengzhun-Suggested-Filename");
      const fallbackFileName = kind === "student_diagnosis"
        ? `${templateTitle.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40)}_逐生原卷红框诊断单.html`
        : `${templateTitle.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40)}_班级匿名错题投屏包.html`;
      let fileName = fallbackFileName;
      if (suggestedHeader) {
        try {
          fileName = decodeURIComponent(suggestedHeader);
        } catch {
          fileName = fallbackFileName;
        }
      }

      if (action === "download") {
        triggerHtmlDownload(html, fileName);
        onClose();
      } else {
        const opened = await openHtmlPreviewWindow({
          html,
          title: kind === "student_diagnosis"
            ? `${templateTitle} · 逐生原卷红框诊断单`
            : `${templateTitle} · 班级匿名错题讲评投屏包`,
          fileName,
          fullscreenPreferred: kind === "class_deck"
        });
        if (!opened) {
          triggerHtmlDownload(html, fileName);
        }
        onClose();
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "报告导出失败，请重试");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSubmitting(null);
      }
    }
  };

  const portalTarget = typeof document !== "undefined"
    ? (document.querySelector(".desktop-shell") ?? document.body)
    : null;
  if (!portalTarget) return null;

  const isDiagnosis = kind === "student_diagnosis";
  const isLargeBatchSelected = isDiagnosis && !selectedRecordId && records.length > 30;

  return createPortal(
    <div
      className="analytics-projector-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={isDiagnosis ? "导出逐生原图红框诊断单" : "导出班级匿名错题投屏包"}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="commercial-export-modal">
        <header className="commercial-export-modal-head">
          <div className="commercial-export-modal-title">
            {isDiagnosis ? <FileText size={18} /> : <Presentation size={18} />}
            <strong>
              {isDiagnosis ? "逐生原图红框证据诊断单导出" : "班级匿名错题讲评投屏包导出"}
            </strong>
          </div>
          <button
            type="button"
            className="desktop-secondary-action commercial-export-close"
            disabled={Boolean(submitting)}
            onClick={onClose}
            aria-label="关闭导出设置弹窗"
          >
            <X size={15} />
          </button>
        </header>

        <p className="commercial-export-modal-desc">
          {isDiagnosis
            ? "生成含机构/班级抬头、原卷矢量红框标注、得分点明细与提分建议的自包含离线 HTML，可直接发给家长或在预览窗口一键打印 A4 PDF。"
            : "自动聚合本范围重点失分卡点、左错右优正反对照与原卷证据切片，已隐藏全部学生姓名与考号，生成支持键盘 ← / → 翻页的独立课堂投屏课件包。"}
        </p>

        {!isDiagnosis && selectedBatchIds && selectedBatchIds.length > 0 && activeBatchLabel && (
          <div
            style={{
              padding: "8px 11px",
              borderRadius: 8,
              border: "1px solid rgba(8, 123, 88, 0.28)",
              background: "#f3fcf9",
              color: "#087b58",
              fontSize: 12.5,
              lineHeight: 1.5
            }}
          >
            已同步当前班级批次切片：<strong>{activeBatchLabel}</strong>（本次导出仅包含该批次匿名样本）
          </div>
        )}

        {error && (
          <div className="desktop-error-state commercial-export-error">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        )}

        <div className="commercial-export-form">
          <label className="commercial-export-field">
            <span>机构 / 学校抬头</span>
            <input
              type="text"
              value={institutionName}
              onChange={(e) => setInstitutionName(e.target.value)}
              placeholder="例如：启明理科培优中心"
              maxLength={120}
            />
          </label>

          <label className="commercial-export-field">
            <span>班级 / 教学班名称（选填）</span>
            <input
              type="text"
              value={className}
              onChange={(e) => setClassName(e.target.value)}
              placeholder="例如：高三(2)班 · 物理强化组"
              maxLength={120}
            />
          </label>

          {isDiagnosis && (
            <>
              <label className="commercial-export-field">
                <span>导出范围</span>
                <select
                  value={selectedRecordId}
                  onChange={(e) => setSelectedRecordId(e.target.value)}
                  disabled={loadingRecords}
                >
                  <option value="">
                    {loadingRecords
                      ? "正在加载有效答卷列表…"
                      : `全班全部有效答卷合并包（共 ${records.length} 份，每生独立 A4 分页）`}
                  </option>
                  {records.map((rec, idx) => (
                    <option key={rec.recordId} value={rec.recordId}>
                      {`${idx + 1}. ${rec.studentLabel}（${rec.score}/${rec.maxScore}分${rec.evidenceBoxCount > 0 ? ` · ${rec.evidenceBoxCount}处红框` : ""}）`}
                    </option>
                  ))}
                </select>
                {isLargeBatchSelected && (
                  <small className="commercial-export-hint">
                    当前全班共 {records.length} 份含原图诊断单，打包生成需数秒；如需快速查看排版效果，建议先单选 1 份预览。
                  </small>
                )}
              </label>

              <label className="commercial-export-field">
                <span>教师 / 学管统一寄语（选填）</span>
                <textarea
                  rows={2}
                  value={teacherNote}
                  onChange={(e) => setTeacherNote(e.target.value)}
                  placeholder="例如：请重点订正红框标注的受力分析与正负号步骤，周三课前抽查同类变式。"
                  maxLength={600}
                />
              </label>
            </>
          )}
        </div>

        <footer className="commercial-export-modal-foot">
          <button
            type="button"
            className="desktop-secondary-action"
            disabled={Boolean(submitting)}
            onClick={() => void executeExport("preview")}
          >
            {submitting === "preview" ? <LoaderCircle className="spin" size={14} /> : <ExternalLink size={14} />}
            {isDiagnosis ? "新窗口预览 / 打印 PDF" : "新窗口全屏预览"}
          </button>
          <button
            type="button"
            className="desktop-save-button"
            disabled={Boolean(submitting)}
            onClick={() => void executeExport("download")}
          >
            {submitting === "download" ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}
            {isDiagnosis ? "下载离线诊断单（.html）" : "下载离线投屏包（.html）"}
          </button>
        </footer>
      </div>
    </div>,
    portalTarget
  );
}
