import { useEffect, useState } from "react";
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

function openHtmlPreviewWindow(html: string): boolean {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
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

  useEffect(() => {
    if (kind !== "student_diagnosis") return;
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
      const response = await authorizedFetch(`${endpoint}?${params.toString()}`);
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(errBody.error || `导出失败（HTTP ${response.status}）`);
      }

      const html = await response.text();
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
        const opened = openHtmlPreviewWindow(html);
        if (!opened) {
          triggerHtmlDownload(html, fileName);
        }
        onClose();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "报告导出失败，请重试");
    } finally {
      setSubmitting(null);
    }
  };

  const portalTarget = typeof document !== "undefined"
    ? (document.querySelector(".desktop-shell") ?? document.body)
    : null;
  if (!portalTarget) return null;

  const isDiagnosis = kind === "student_diagnosis";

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
      <div
        style={{
          width: "min(560px, calc(100vw - 32px))",
          background: "var(--surface-panel, #ffffff)",
          color: "var(--text-primary, #0f172a)",
          borderRadius: 12,
          border: "1px solid var(--border-subtle, #cbd5e1)",
          boxShadow: "0 20px 48px rgba(15, 23, 42, 0.28)",
          padding: "20px 22px",
          display: "flex",
          flexDirection: "column",
          gap: 14
        }}
      >
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {isDiagnosis ? <FileText size={18} /> : <Presentation size={18} />}
            <strong style={{ fontSize: 16 }}>
              {isDiagnosis ? "逐生原图红框证据诊断单导出" : "班级匿名错题讲评投屏包导出"}
            </strong>
          </div>
          <button
            type="button"
            className="desktop-secondary-action"
            disabled={Boolean(submitting)}
            onClick={onClose}
            aria-label="关闭导出设置弹窗"
          >
            <X size={15} />
          </button>
        </header>

        <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary, #475569)", lineHeight: 1.55 }}>
          {isDiagnosis
            ? "生成含机构/班级抬头、原卷矢量红框标注、得分点明细与提分建议的自包含离线 HTML，可直接发给家长或浏览器一键打印 A4 PDF。"
            : "自动聚合本范围 Top 失分卡点、左错右优正反对照与原卷证据切片，100% 剥离学生姓名与考号，生成支持键盘 ← / → 翻页的独立课堂投屏课件包。"}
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
          <div className="desktop-error-state" style={{ margin: 0 }}>
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
            <span>机构 / 学校抬头</span>
            <input
              type="text"
              value={institutionName}
              onChange={(e) => setInstitutionName(e.target.value)}
              placeholder="例如：启明理科培优中心"
              maxLength={120}
              style={{
                padding: "8px 10px",
                borderRadius: 7,
                border: "1px solid var(--border-subtle, #cbd5e1)",
                background: "var(--surface-input, #f8fafc)",
                color: "inherit",
                fontSize: 13
              }}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
            <span>班级 / 教学班名称（选填）</span>
            <input
              type="text"
              value={className}
              onChange={(e) => setClassName(e.target.value)}
              placeholder="例如：高三(2)班 · 物理强化组"
              maxLength={120}
              style={{
                padding: "8px 10px",
                borderRadius: 7,
                border: "1px solid var(--border-subtle, #cbd5e1)",
                background: "var(--surface-input, #f8fafc)",
                color: "inherit",
                fontSize: 13
              }}
            />
          </label>

          {isDiagnosis && (
            <>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span>导出范围</span>
                <select
                  value={selectedRecordId}
                  onChange={(e) => setSelectedRecordId(e.target.value)}
                  disabled={loadingRecords}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 7,
                    border: "1px solid var(--border-subtle, #cbd5e1)",
                    background: "var(--surface-input, #f8fafc)",
                    color: "inherit",
                    fontSize: 13
                  }}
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
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span>教师 / 学管统一寄语（选填）</span>
                <textarea
                  rows={2}
                  value={teacherNote}
                  onChange={(e) => setTeacherNote(e.target.value)}
                  placeholder="例如：请重点订正红框标注的受力分析与正负号步骤，周三课前抽查同类变式。"
                  maxLength={600}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 7,
                    border: "1px solid var(--border-subtle, #cbd5e1)",
                    background: "var(--surface-input, #f8fafc)",
                    color: "inherit",
                    fontSize: 13,
                    resize: "vertical"
                  }}
                />
              </label>
            </>
          )}
        </div>

        <footer style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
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
