import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, FolderOpen, LoaderCircle, Printer, X } from "lucide-react";
import type { AnalyticsPdfExportMode, ElectronHostBridge } from "../../shared/electron";
import {
  DEEP_DIAGNOSIS_BLINDSPOT_LABELS,
  DEEP_DIAGNOSIS_CATEGORY_LABELS,
  DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS,
  DEEP_DIAGNOSIS_RELIABILITY_LABELS,
  DEEP_DIAGNOSIS_TIER_LABELS,
  WRONG_ANSWER_CATEGORY_LABELS,
  type AnalyticsEvidenceSample,
  type CohortAnalyticsOverviewResponse,
  type CohortAnalyticsPayload,
  type CrossCohortWeaknessSummaryItem,
  type DiscriminationTier,
  type SubquestionDiagnostic,
  type SubquestionPedagogicalInsight,
  type WrongAnswerCategory
} from "../../shared/types";
import { api, authorizedFetch } from "../api";
import { pushRoute } from "../navigation";
import {
  buildRealSampleLookup,
  getSubjectDisplayName,
  humanizeGeneralizationPolicy,
  isPhysicsSubject,
  resolveRealSampleFromAnchor,
  sanitizeDeepDiagnosisDisplayText
} from "./DeepDiagnosisView";
import { findClusterReview, findProcessReview } from "./HandoutExporters";
import {
  ChalkboardFormula,
  formatStepBadge,
  formatSubquestionHeading,
  humanizeAnalyticsSchemaLeaks,
  PedagogicalMathProse
} from "./PedagogicalMathProse";
import "./analyticsPrint.css";

const MAX_SAMPLE_CANVAS_EDGE = 960;
const SAMPLE_JPEG_QUALITY = 0.9;
const SINGLE_IMAGE_TIMEOUT_MS = 10_000;

export interface ParsedAnalyticsPrintRoute {
  templateId: string;
  mode: AnalyticsPdfExportMode;
  isHeadlessPdf: boolean;
  autoPrint: boolean;
}

/**
 * 解析 `/analytics-print/:templateId` 或 `/analytics-print/:templateId/:mode` 路由及查询参数。
 */
export function parseAnalyticsPrintRoute(
  pathname: string,
  search: string
): ParsedAnalyticsPrintRoute | null {
  const match = pathname.match(/^\/analytics-print\/([^/?#]+)(?:\/([^/?#]+))?\/?$/);
  if (!match) return null;
  const params = new URLSearchParams(search);
  let templateId = "";
  try {
    templateId = decodeURIComponent(match[1]).trim();
  } catch {
    templateId = match[1].trim();
  }
  if (!templateId) return null;

  let rawMode = "";
  if (match[2]) {
    try {
      rawMode = decodeURIComponent(match[2]).trim();
    } catch {
      rawMode = match[2].trim();
    }
  } else {
    rawMode = (params.get("mode") ?? "").trim();
  }

  const mode: AnalyticsPdfExportMode =
    rawMode === "student_worksheet" ? "student_worksheet" : "full_report";

  return {
    templateId,
    mode,
    isHeadlessPdf: params.get("pdf") === "1",
    autoPrint: params.get("autoprint") === "1"
  };
}

export function buildSampleRenderKey(sample: AnalyticsEvidenceSample): string {
  const boxKey = sample.focusBoxNormalized ? sample.focusBoxNormalized.join(",") : "full";
  return `${sample.recordId}::${sample.cropImageUrl ?? ""}::${boxKey}`;
}

export function formatExportedByteSize(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function buildSuggestedAnalyticsPdfFileName(
  templateTitle: string,
  mode: AnalyticsPdfExportMode
): string {
  const safeTitle = templateTitle.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 48) || "物理考题学情";
  return mode === "student_worksheet"
    ? `${safeTitle}_学生5分钟靶向微练单_A4无答案版.pdf`
    : `${safeTitle}_完整学情讲评报告_A4.pdf`;
}

function pct(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

function difficultyLabel(p: number): string {
  if (p < 0.35) return "高难综合";
  if (p < 0.55) return "中上难度";
  if (p < 0.75) return "适中梯度";
  return "基础巩固";
}

function discriminationBadge(
  tier: DiscriminationTier,
  value: number | null
): { label: string; tone: "good" | "ok" | "warn" | "muted" } {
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

function categoryTone(category: WrongAnswerCategory): string {
  switch (category) {
    case "precision_or_sigfigs":
    case "unit_scale_or_order_of_magnitude":
    case "graph_drawing_defect":
    case "unreadable_or_uncertain":
      return "amber";
    case "sign_unit_or_direction":
    case "algebraic_slip_after_modeling":
      return "violet";
    case "choice_omission":
    case "mid_derivation_breakdown":
      return "blue";
    case "blank_abandoned":
      return "slate";
    default:
      return "red";
  }
}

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

function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(date);
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

function formatCohortTimeSpan(
  timeSpan: { earliestAt: string | null; latestAt: string | null },
  generatedAt: string
): string {
  const start = formatDateTimeShort(timeSpan.earliestAt);
  const end = formatDateTimeShort(timeSpan.latestAt);
  if (start && end) {
    return start === end ? `批改时间：${start}` : `批改跨度：${start} — ${end}`;
  }
  const gen = formatDateTimeShort(generatedAt);
  return gen ? `统计时间：${gen}` : "";
}

function isDescriptiveChineseClusterPhrase(expr: string): boolean {
  const cjkCount = expr.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  return cjkCount >= 5 && !/[=\\]/.test(expr);
}

function renderClusterExpression(expr: string) {
  return <PedagogicalMathProse value={expr} preferFormulaWhenPure inline />;
}

export function collectVisibleEvidenceSamples(payload: CohortAnalyticsPayload): AnalyticsEvidenceSample[] {
  const collected: AnalyticsEvidenceSample[] = [];
  const seen = new Set<string>();
  const pushSample = (sample: AnalyticsEvidenceSample) => {
    if (!sample.cropImageUrl && !sample.fullImageUrl) return;
    const key = buildSampleRenderKey(sample);
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(sample);
  };

  for (const sq of payload.l1.subquestions) {
    for (const cluster of sq.topWrongClusters) {
      for (const sample of cluster.samples.slice(0, 2)) {
        pushSample(sample);
      }
    }
    for (const wp of sq.wrongProcessClusters) {
      for (const sample of wp.samples.slice(0, 2)) {
        pushSample(sample);
      }
    }
    for (const sample of sq.exemplarSamples.slice(0, 2)) {
      pushSample(sample);
    }
  }

  // 将 V3 深度诊断新渲染的实证锚点切片与并排对比切图全部纳入预处理与 waitForDomImageReady 队列
  const deep = payload.l2?.deepDiagnosis;
  if (deep) {
    const lookup = buildRealSampleLookup(payload);
    for (const finding of deep.verifiedFindings) {
      for (const anchor of finding.evidenceAnchors.slice(0, 2)) {
        const resolved = resolveRealSampleFromAnchor(anchor, payload.l1, lookup);
        pushSample(resolved);
      }
    }
    for (const pair of deep.contrastPairs) {
      if (!pair.recordIdA || !pair.recordIdB || pair.recordIdA === pair.recordIdB) continue;
      if (pair.cropImageUrlA || pair.fullImageUrlA) {
        pushSample({
          recordId: pair.recordIdA,
          resultId: pair.recordIdA,
          anonymousCode: pair.anonymousCodeA,
          totalScore: pair.scoreA,
          totalMaxScore: pair.totalMaxScore || payload.l1.totalScore,
          subquestionScore: pair.subquestionScoreA,
          subquestionMaxScore: pair.subquestionMaxScore,
          observedExpression: pair.quoteA,
          confidence: 1,
          cropImageUrl: pair.cropImageUrlA,
          fullImageUrl: pair.fullImageUrlA || pair.cropImageUrlA || "",
          focusBoxNormalized: pair.focusBoxNormalizedA
        });
      }
      if (pair.cropImageUrlB || pair.fullImageUrlB) {
        pushSample({
          recordId: pair.recordIdB,
          resultId: pair.recordIdB,
          anonymousCode: pair.anonymousCodeB,
          totalScore: pair.scoreB,
          totalMaxScore: pair.totalMaxScore || payload.l1.totalScore,
          subquestionScore: pair.subquestionScoreB,
          subquestionMaxScore: pair.subquestionMaxScore,
          observedExpression: pair.quoteB,
          confidence: 1,
          cropImageUrl: pair.cropImageUrlB,
          fullImageUrl: pair.fullImageUrlB || pair.cropImageUrlB || "",
          focusBoxNormalized: pair.focusBoxNormalizedB
        });
      }
    }
  }

  return collected;
}

function loadRawHtmlImage(url: string, timeoutMs: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      reject(new Error(`Image load timeout: ${url}`));
    }, timeoutMs);

    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve(img);
      } else {
        reject(new Error(`Empty image dimensions: ${url}`));
      }
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error(`Image load failed: ${url}`));
    };

    img.decoding = "async";
    img.src = url;
  });
}

async function loadImageResilient(
  url: string,
  timeoutMs = SINGLE_IMAGE_TIMEOUT_MS
): Promise<HTMLImageElement | null> {
  if (!url) return null;
  try {
    return await loadRawHtmlImage(url, timeoutMs);
  } catch {
    if (url.startsWith("/api/")) {
      try {
        const res = await authorizedFetch(url);
        if (!res.ok) return null;
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        try {
          return await loadRawHtmlImage(objectUrl, timeoutMs);
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      } catch {
        return null;
      }
    }
    return null;
  }
}

function rasterizeRegionToJpegDataUrl(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxEdge = MAX_SAMPLE_CANVAS_EDGE
): string | null {
  try {
    const scale = Math.max(sw, sh) > maxEdge ? maxEdge / Math.max(sw, sh) : 1;
    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    return canvas.toDataURL("image/jpeg", SAMPLE_JPEG_QUALITY);
  } catch {
    return null;
  }
}

async function preprocessSampleSliceDataUrl(
  sample: AnalyticsEvidenceSample,
  getFullImage: (fullUrl: string) => Promise<HTMLImageElement | null>
): Promise<string> {
  // 1. 优先加载专用高清局部切片图 cropImageUrl；失败则自动回退至原卷 + focusBoxNormalized
  if (sample.cropImageUrl) {
    const cropImg = await loadImageResilient(sample.cropImageUrl);
    if (cropImg) {
      const dataUrl = rasterizeRegionToJpegDataUrl(
        cropImg,
        0,
        0,
        cropImg.naturalWidth,
        cropImg.naturalHeight,
        MAX_SAMPLE_CANVAS_EDGE
      );
      if (dataUrl) return dataUrl;
    }
  }

  // 2. 复用已解码的 fullImageUrl 缓存进行局部框精确裁切
  const fullImg = await getFullImage(sample.fullImageUrl);
  if (!fullImg) {
    return sample.cropImageUrl || sample.fullImageUrl;
  }

  const natW = fullImg.naturalWidth;
  const natH = fullImg.naturalHeight;
  const box = sample.focusBoxNormalized;

  if (box) {
    const padX = Math.max(25, (box[2] - box[0]) * 0.08);
    const padY = Math.max(25, (box[3] - box[1]) * 0.1);
    const nx1 = Math.max(0, Math.min(1000, box[0] - padX)) / 1000;
    const ny1 = Math.max(0, Math.min(1000, box[1] - padY)) / 1000;
    const nx2 = Math.max(0, Math.min(1000, box[2] + padX)) / 1000;
    const ny2 = Math.max(0, Math.min(1000, box[3] + padY)) / 1000;

    const vx = Math.max(0, Math.min(natW - 1, Math.round(nx1 * natW)));
    let vy = Math.max(0, Math.min(natH - 1, Math.round(ny1 * natH)));
    const vw = Math.max(32, Math.min(natW - vx, Math.round((nx2 - nx1) * natW)));
    let vh = Math.max(24, Math.min(natH - vy, Math.round((ny2 - ny1) * natH)));

    // 防整页细条邮票化：框体过度瘦高时收束纵向视口并对准偏下方核心结论/方程区
    if (vh > vw * 0.82) {
      const targetVh = Math.min(vh, Math.max(96, Math.round(vw * 0.75)));
      vy = Math.min(Math.max(0, natH - targetVh), vy + Math.round((vh - targetVh) * 0.6));
      vh = targetVh;
    }

    const scale = vw > MAX_SAMPLE_CANVAS_EDGE ? MAX_SAMPLE_CANVAS_EDGE / vw : 1;
    const outMaxEdge = Math.max(Math.round(vw * scale), Math.round(vh * scale));
    const croppedDataUrl = rasterizeRegionToJpegDataUrl(fullImg, vx, vy, vw, vh, outMaxEdge);
    if (croppedDataUrl) return croppedDataUrl;
  }

  const fullSheetDataUrl = rasterizeRegionToJpegDataUrl(
    fullImg,
    0,
    0,
    natW,
    natH,
    MAX_SAMPLE_CANVAS_EDGE
  );
  return fullSheetDataUrl || sample.fullImageUrl;
}

function waitForDomImageReady(img: HTMLImageElement, timeoutMs = 6_000): Promise<void> {
  if (img.complete) {
    if (typeof img.decode === "function" && img.naturalWidth > 0) {
      return img.decode().catch(() => undefined);
    }
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      img.removeEventListener("load", finish);
      img.removeEventListener("error", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    img.addEventListener("load", finish, { once: true });
    img.addEventListener("error", finish, { once: true });
  });
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function PrintSampleSliceCard({
  sample,
  kind,
  sampleDataUrls
}: {
  sample: AnalyticsEvidenceSample;
  kind: "wrong_answer" | "wrong_process" | "exemplar";
  sampleDataUrls?: Readonly<Record<string, string>>;
}) {
  const key = buildSampleRenderKey(sample);
  const resolvedSrc = sampleDataUrls?.[key] || sample.cropImageUrl || sample.fullImageUrl;
  const roleLabel =
    kind === "exemplar"
      ? sample.isAlternativeMethod
        ? "等价巧解示范"
        : "满分规范示范"
      : kind === "wrong_process"
        ? "错误方程原迹"
        : "错例手写特写";

  const captionText =
    kind === "exemplar"
      ? `${sample.anonymousCode} · ${roleLabel} · 本问满分（${sample.subquestionScore}/${sample.subquestionMaxScore} · 总 ${sample.totalScore}分）`
      : `${sample.anonymousCode} · ${roleLabel} · 本问 ${sample.subquestionScore}/${sample.subquestionMaxScore} · 总 ${sample.totalScore}分`;

  return (
    <figure className={`a4-sample-card ${kind === "exemplar" ? "is-exemplar" : "is-wrong"}`}>
      <div className="a4-sample-stage">
        <img
          src={resolvedSrc}
          alt={`${sample.anonymousCode} ${roleLabel}`}
          loading="eager"
          decoding="sync"
        />
      </div>
      <figcaption className="a4-sample-caption">{captionText}</figcaption>
    </figure>
  );
}

function SubquestionPrintSection({
  sq,
  subqIndex,
  insight,
  questionType,
  cohortSize,
  sampleDataUrls
}: {
  sq: SubquestionDiagnostic;
  subqIndex: number;
  insight?: SubquestionPedagogicalInsight;
  questionType: "large" | "small";
  cohortSize: number;
  sampleDataUrls?: Readonly<Record<string, string>>;
}) {
  const heading = formatSubquestionHeading(sq.title, subqIndex);
  const bottleneckStep = sq.points.find((pt) => pt.isKeyBottleneck);
  const sampleDenom = sq.evaluatedSampleCount > 0 ? sq.evaluatedSampleCount : cohortSize;
  const hasSubsetSample = sq.evaluatedSampleCount > 0 && sq.evaluatedSampleCount < cohortSize;
  const blankInZero = Math.min(sq.pureBlankCount, sq.zeroSubqCount);
  const wrongZero = Math.max(0, sq.zeroSubqCount - blankInZero);

  return (
    <article className="a4-subq-section">
      {/* 1) 小问眉头栏 */}
      <header className="a4-subq-banner">
        <div className="a4-subq-banner-left">
          <span className="a4-subq-badge">{heading.badge}</span>
          <div className="a4-subq-heading-main">
            <h3>
              <PedagogicalMathProse value={heading.displayTitle} inline />
              {bottleneckStep && (
                <em className="a4-chip-warn">
                  薄弱步骤：<PedagogicalMathProse value={bottleneckStep.title} inline />（{pct(bottleneckStep.masteryRate, 0)}）
                </em>
              )}
              {sq.alteredToWrongCount > 0 && (
                <em className="a4-chip-amber">涂改犹疑答错 {sq.alteredToWrongCount} 人</em>
              )}
            </h3>
            <div className="a4-subq-ref-row">
              <span>标准答案：</span>
              {sq.referenceAnswers.length > 0 ? (
                sq.referenceAnswers.map((ans, idx) => (
                  <code key={idx} className="a4-ref-code">
                    <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                  </code>
                ))
              ) : (
                <span>见步骤采分细则</span>
              )}
              {hasSubsetSample && (
                <span className="a4-chip-scope">参评样本 {sq.evaluatedSampleCount} 份</span>
              )}
            </div>
          </div>
        </div>

        <div className="a4-subq-kpis">
          <div>
            <span>均分 / 满分</span>
            <strong>{sq.meanScore} / {sq.maxScore}</strong>
          </div>
          <div>
            <span>得分率</span>
            <strong className={sq.scoreRate < 0.45 ? "is-low" : sq.scoreRate >= 0.75 ? "is-high" : ""}>
              {pct(sq.scoreRate)}
            </strong>
          </div>
          <div>
            {questionType === "large" ? (
              <>
                <span>满分 / 部分得分 / 零分</span>
                <strong>{sq.fullSubqCount} / {sq.partialOrStalledCount} / {sq.zeroSubqCount}</strong>
              </>
            ) : sq.partialOrStalledCount > 0 ? (
              <>
                <span>做对 / 部分得分 / 答错 / 空白</span>
                <strong>{sq.fullSubqCount} / {sq.partialOrStalledCount} / {wrongZero} / {blankInZero}</strong>
              </>
            ) : (
              <>
                <span>做对 / 答错 / 空白</span>
                <strong>{sq.fullSubqCount} / {wrongZero} / {blankInZero}</strong>
              </>
            )}
          </div>
        </div>
      </header>

      {/* 2) 考点逻辑与 A4 印刷友好型正误板书对照框 */}
      {insight && (
        <div className={`a4-essence-grid ${insight.boardContrastLatex ? "" : "single-col"}`}>
          <div className="a4-essence-copy">
            <span className="a4-essence-label">本题考点逻辑与选项/步骤物理关联</span>
            <p><PedagogicalMathProse value={insight.questionEssenceAndOptionMap} /></p>
          </div>
          {insight.boardContrastLatex && (
            <div className="a4-print-chalkboard">
              <span className="a4-print-chalkboard-title">建议黑板正误对照板书</span>
              <div className="a4-print-chalkboard-body">
                <ChalkboardFormula value={insight.boardContrastLatex} />
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3) 各解题步骤完成情况（大题采分点） */}
      {sq.points.length > 0 && (
        <div>
          <div className="a4-subblock-label">
            <strong>各解题步骤完成情况</strong>
            <span>
              共 {sampleDenom} 份参评答卷
              {sq.attemptedMissingResultCount > 0
                ? ` · 其中 ${sq.attemptedMissingResultCount} 人列了方程但中途卡壳未解出最终结论`
                : ""}
            </span>
          </div>
          <div className="a4-steps-stack">
            {sq.points.map((pt, ptIdx) => {
              const widthPct = sampleDenom > 0 ? Math.min(100, (pt.masteredCount / sampleDenom) * 100) : 0;
              const lostTotal = Math.max(0, sampleDenom - pt.masteredCount);
              return (
                <div
                  key={pt.pointId}
                  className={`a4-step-row ${pt.isKeyBottleneck ? "is-bottleneck" : ""}`}
                >
                  <div>
                    <div className="a4-step-meta-top">
                      <span className="a4-pt-badge">{formatStepBadge(pt.pointId, ptIdx)}</span>
                      <span className="a4-pt-type">{pointTypeLabel(pt.type)} · {pt.maxScore}分</span>
                      <strong><PedagogicalMathProse value={pt.title} inline /></strong>
                      {pt.isKeyBottleneck && <em className="a4-chip-warn">核心卡点</em>}
                    </div>
                    {pt.expected && (
                      <small className="a4-step-expected">
                        <PedagogicalMathProse value={pt.expected} preferFormulaWhenPure />
                      </small>
                    )}
                  </div>
                  <div>
                    <div className="a4-step-bar-track">
                      <span style={{ width: `${widthPct}%` }} />
                    </div>
                    <div className="a4-step-captions">
                      <span>做对本步 <b>{pt.masteredCount}</b> 人</span>
                      <span>未得分 {lostTotal} 人（写错 {pt.wroteWrongCount} · 未写出 {pt.omittedCount}）</span>
                    </div>
                  </div>
                  <div className="a4-step-rate">
                    <strong className={pt.isKeyBottleneck ? "is-low" : ""}>{pct(pt.masteryRate)}</strong>
                    <span>{pt.masteredCount}/{sampleDenom} 人</span>
                  </div>
                </div>
              );
            })}
          </div>
          {insight?.stepBottleneckGuidance && (
            <div className="a4-step-guidance">
              <strong>步骤卡点突破指引：</strong>
              <PedagogicalMathProse value={insight.stepBottleneckGuidance} />
            </div>
          )}
        </div>
      )}

      {/* 4) 本问失分环节构成 */}
      <div>
        <div className="a4-subblock-label">
          <strong>本问失分环节构成</strong>
        </div>
        {sq.categoryBreakdown.length === 0 ? (
          <p className="a4-empty-note">全员满分，无失分记录。</p>
        ) : (
          <div className={`a4-loss-bars-grid ${sq.categoryBreakdown.length === 1 ? "single-item" : ""}`}>
            {sq.categoryBreakdown.map((item) => (
              <div key={item.category} className="a4-loss-bar-item">
                <div className="a4-loss-bar-top">
                  <span>{item.label}</span>
                  <b>{item.count} 人 · 失 {item.pointsLost} 分（{pct(item.shareOfSubquestionLoss)}）</b>
                </div>
                <div className="a4-bar-track">
                  <i
                    className={categoryTone(item.category)}
                    style={{ width: `${Math.max(3, item.shareOfSubquestionLoss * 100)}%` }}
                  />
                </div>
                <small className="a4-loss-bar-hint">
                  <PedagogicalMathProse value={item.specificContextHint} />
                </small>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5) 高频错答排行与思维纠偏（全量遍历 topWrongClusters） */}
      <div>
        <div className="a4-subblock-label">
          <strong>高频错答排行与思维纠偏</strong>
          <span>
            共 {sq.statusCounts.incorrect} 份明确错答
            {sq.attemptedMissingResultCount > 0 ? ` · 另有 ${sq.attemptedMissingResultCount} 份推导未结题` : ""}
          </span>
        </div>
        {sq.topWrongClusters.length === 0 ? (
          <p className="a4-empty-note">
            {sq.pureBlankCount > 0
              ? `本问主要失分来自未动笔空白放弃（${sq.pureBlankCount} 人），无集中错误表达式。`
              : "本问暂无明确错答样本。"}
          </p>
        ) : (
          <div className="a4-clusters-stack">
            {sq.topWrongClusters.map((cluster, idx) => {
              const review = findClusterReview(insight, idx + 1, cluster.displayExpression);
              return (
                <div key={cluster.clusterKey} className="a4-cluster-card">
                  <div className="a4-cluster-head">
                    <div className="a4-cluster-expr-wrap">
                      <span className="a4-rank-pill">#{idx + 1}</span>
                      <div className="a4-expr-box">
                        {renderClusterExpression(cluster.displayExpression)}
                      </div>
                      {!isDescriptiveChineseClusterPhrase(cluster.displayExpression) && (
                        <span className={`a4-cat-pill ${categoryTone(cluster.category)}`}>
                          <PedagogicalMathProse
                            value={review
                              ? humanizeAnalyticsSchemaLeaks(review.shortErrorTag)
                              : WRONG_ANSWER_CATEGORY_LABELS[cluster.category]}
                            inline
                          />
                        </span>
                      )}
                    </div>
                    <div className="a4-cluster-stats">
                      <strong>{cluster.count} 人</strong>
                      <span>占错答 {pct(cluster.shareOfWrong)} · 全批 {pct(cluster.shareOfCohort)}</span>
                    </div>
                  </div>

                  {review && (
                    <div className="a4-pedagogy-lines">
                      <p>
                        <span className="why-tag">错因剖析：</span>
                        <PedagogicalMathProse value={review.whyWrong} />
                      </p>
                      <p>
                        <span className="lead-tag">思路引回：</span>
                        <PedagogicalMathProse value={review.howToLeadBack} />
                      </p>
                    </div>
                  )}

                  {cluster.samples.length > 0 && (
                    <div className="a4-sample-grid">
                      {cluster.samples.slice(0, 2).map((sample) => (
                        <PrintSampleSliceCard
                          key={sample.recordId}
                          sample={sample}
                          kind="wrong_answer"
                          sampleDataUrls={sampleDataUrls}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 6) 高频错误过程方程原迹 */}
      {sq.wrongProcessClusters.length > 0 && (
        <div>
          <div className="a4-subblock-label">
            <strong>高频错误过程方程原迹（大题建模步骤错例）</strong>
          </div>
          <div className="a4-clusters-stack">
            {sq.wrongProcessClusters.map((wp, idx) => {
              const pReview = findProcessReview(insight, idx + 1, wp.quoteLatex);
              return (
                <div key={`${wp.pointId}-${idx}`} className="a4-process-card">
                  <div className="a4-cluster-head">
                    <div className="a4-cluster-expr-wrap">
                      <span className="a4-pt-badge">
                        {formatStepBadge(wp.pointId, idx)} · <PedagogicalMathProse value={wp.pointTitle} inline />
                      </span>
                      <code className="a4-ref-code">
                        <PedagogicalMathProse value={wp.quoteLatex} preferFormulaWhenPure inline />
                      </code>
                    </div>
                    <div className="a4-cluster-stats">
                      <strong>{wp.count} 人</strong>
                    </div>
                  </div>

                  {pReview && (
                    <div className="a4-pedagogy-lines">
                      <p>
                        <span className="why-tag">错因：</span>
                        <PedagogicalMathProse value={pReview.whyWrong} />
                      </p>
                      <p>
                        <span className="lead-tag">引回：</span>
                        <PedagogicalMathProse value={pReview.howToLeadBack} />
                      </p>
                    </div>
                  )}

                  {wp.samples.length > 0 && (
                    <div className="a4-sample-grid">
                      {wp.samples.slice(0, 2).map((sample) => (
                        <PrintSampleSliceCard
                          key={`${wp.pointId}-${sample.recordId}`}
                          sample={sample}
                          kind="wrong_process"
                          sampleDataUrls={sampleDataUrls}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 7) 课堂正例示范 / 等价巧解切片 */}
      {sq.exemplarSamples.length > 0 && (
        <div className="a4-exemplar-card">
          <div className="a4-subblock-label" style={{ marginTop: 0 }}>
            <strong>课堂正例示范 / 等价巧解切片</strong>
            <span>匿名规范板书与一题多解参照</span>
          </div>
          <div className="a4-sample-grid">
            {sq.exemplarSamples.slice(0, 2).map((sample) => (
              <PrintSampleSliceCard
                key={sample.recordId}
                sample={sample}
                kind="exemplar"
                sampleDataUrls={sampleDataUrls}
              />
            ))}
          </div>
        </div>
      )}
    </article>
  );
}

export interface AnalyticsPrintDocumentViewProps {
  payload: CohortAnalyticsPayload;
  mode: AnalyticsPdfExportMode;
  crossWeaknesses?: readonly CrossCohortWeaknessSummaryItem[];
  sampleDataUrls?: Readonly<Record<string, string>>;
  stackMaterialsVertically?: boolean;
}

/**
 * 纯静态确定性 A4 出版级报告视图组件（可直接供 renderToStaticMarkup 进行零副作用单测断言）。
 */
export function AnalyticsPrintDocumentView({
  payload,
  mode,
  crossWeaknesses = [],
  sampleDataUrls,
  stackMaterialsVertically = false
}: AnalyticsPrintDocumentViewProps) {
  const { l1, l2, materials } = payload;
  const subjectName = getSubjectDisplayName(l1.subjectId);
  const isPhysics = isPhysicsSubject(l1.subjectId);

  if (mode === "student_worksheet") {
    const exercises = l2?.variantExercises ?? [];
    const weaknessFocus = l2?.commonWeaknesses.length
      ? l2.commonWeaknesses.slice(0, 2).map((w) => w.specificWeaknessTitle).join("；")
      : l1.lossAttribution.length
        ? l1.lossAttribution.slice(0, 2).map((x) => x.label).join("；")
        : l1.primaryBottleneckSummary;

    return (
      <article className="a4-report-sheet is-student-worksheet">
        <header className="a4-worksheet-header">
          <h1><PedagogicalMathProse value={l1.templateTitle} inline /> · 课后 5 分钟靶向纠错微练单</h1>
          <div className="a4-worksheet-student-line">
            <span>班级：______________ &nbsp;&nbsp;&nbsp;&nbsp; 姓名：______________</span>
            <span>建议限时：5–8 分钟</span>
          </div>
          <div className="a4-worksheet-focus-line">
            <strong>针对薄弱环节：</strong>
            <PedagogicalMathProse value={weaknessFocus} inline />
          </div>
        </header>

        <div className="a4-worksheet-norm-tip">
          <strong>{subjectName}作答规范提醒：</strong>
          {isPhysics
            ? "① 列物理方程前先明确研究对象与过程初末态正方向；② 实验读数严格对齐仪器最小分度下一位估读尾零，核查国际单位制与坐标轴数量级倍率；③ 选择题逐项核实物理定律适用前提条件。"
            : `① 审清${subjectName}题干关键限定条件与隐含前提；② 规范书写关键步骤、公式符号与单位；③ 选择题逐项核验概念边界与逻辑对应关系。`}
        </div>

        {exercises.length === 0 ? (
          <p className="a4-empty-note">
            当前批次尚未生成靶向同构变式题，请先在「学情与讲评台」生成深度学情与讲评教案后再导出学生微练单。
          </p>
        ) : (
          <div className="a4-worksheet-list">
            {exercises.map((ex, idx) => (
              <section key={idx} className="a4-worksheet-item">
                <div className="a4-worksheet-qhead">
                  <strong>
                    【靶向变式 {idx + 1}】<PedagogicalMathProse value={ex.title} inline />
                  </strong>
                  <span>
                    针对薄弱点：<PedagogicalMathProse value={ex.targetedWeakness} inline />
                  </span>
                </div>
                <div className="a4-worksheet-stem">
                  <PedagogicalMathProse value={ex.problemStatementLatex} />
                </div>
                <div className="a4-worksheet-space">
                  {isPhysics ? "作答与关键物理方程书写区：" : "作答与关键步骤书写区："}
                </div>
              </section>
            ))}
          </div>
        )}
      </article>
    );
  }

  const deep = l2?.deepDiagnosis;
  const validDeepContrastPairs = (deep?.contrastPairs ?? []).filter(
    (pair) => Boolean(pair.recordIdA && pair.recordIdB && pair.recordIdA !== pair.recordIdB)
  );
  const sampleLookup = buildRealSampleLookup(payload);
  const showDeepBoundary = Boolean(
    deep && (
      deep.sampleScopeAssessment.reliabilityLevel !== "robust"
      || deep.sampleScopeAssessment.honestBoundaryNote
      || deep.abstentionsAndLimitations.length > 0
    )
  );

  const discInfo = discriminationBadge(l1.discriminationTier, l1.discriminationIndex);
  const maxBucketCount = Math.max(1, ...l1.scoreHistogram.map((b) => b.count));
  const totalLectureMinutes = l2
    ? l2.lectureScript.reduce((sum, item) => sum + item.suggestedMinutes, 0)
    : 0;
  const headlineBottleneck = l2?.commonWeaknesses[0]
    ? `${l2.commonWeaknesses[0].specificWeaknessTitle}（${l2.commonWeaknesses[0].evidenceSummary}）`
    : l1.primaryBottleneckSummary;
  const timeSpanText = formatCohortTimeSpan(l1.timeSpan, l1.generatedAt);
  const preferOriginalImageOnly =
    !materials.hasDedicatedQuestionText && materials.questionImages.length > 0;
  const hasAnyMaterialContent = Boolean(
    materials.questionText.trim() ||
      materials.questionImages.length > 0 ||
      materials.referenceText.trim() ||
      materials.referenceImages.length > 0 ||
      l1.subquestions.some((sq) => sq.referenceAnswers.length > 0)
  );

  return (
    <article className="a4-report-sheet is-full-report">
      {/* 报告报头（Cover Header） */}
      <header className="a4-cover-header">
        <div className="a4-cover-eyebrow">
          <div className="a4-cover-badges">
            <span className="a4-badge-qtype">
              {l1.questionType === "small" ? `${subjectName}选择 / 实验 / 填空题` : `${subjectName}多问推导解答大题`}
            </span>
            <span className="a4-badge-score">满分 {l1.totalScore} 分</span>
          </div>
          <span className="a4-privacy-note">
            {humanizeAnalyticsSchemaLeaks(l1.identityBoundaryNote || "匿名学情诊断 · 卷面样本已脱敏")}
          </span>
        </div>

        <h1 className="a4-cover-title"><PedagogicalMathProse value={l1.templateTitle} inline /> — 批后学情诊断与试卷讲评报告</h1>

        <div className="a4-cover-meta-line">
          <span>
            有效批改样本：<strong>{l1.sampleCount} 份</strong>
            {l1.supersededCount > 0 ? `（含重评迭代更新 ${l1.supersededCount} 次）` : ""}
          </span>
          {timeSpanText && <span>{timeSpanText}</span>}
        </div>

        <div className="a4-anchor-callout">
          <div className="a4-anchor-lines">
            <div>
              <strong>核心讲评锚点：</strong>
              {l2?.commonWeaknesses[0] ? (
                <>
                  <PedagogicalMathProse value={l2.commonWeaknesses[0].specificWeaknessTitle} inline />
                  {" — "}
                  <PedagogicalMathProse value={l2.commonWeaknesses[0].evidenceSummary} inline />
                </>
              ) : (
                <PedagogicalMathProse value={l1.primaryBottleneckSummary} inline />
              )}
            </div>
            {l2?.commonWeaknesses[0] &&
              l1.primaryBottleneckSummary &&
              !headlineBottleneck.includes(l1.primaryBottleneckSummary) && (
                <div className="a4-anchor-subline">
                  <strong>关键统计定位：</strong>
                  <PedagogicalMathProse value={l1.primaryBottleneckSummary} inline />
                </div>
              )}
          </div>
        </div>
      </header>

      {/* 第一部分：全批教育测量指标、分数段分布与共性问题处理薄弱维 */}
      <section className="a4-section">
        <div className="a4-sec-heading">
          <h2>一、 全批教育测量指标、分数段分布与共性问题处理薄弱维</h2>
          <span>教育测量统计与多维能力诊断</span>
        </div>

        <div className="a4-kpi-grid">
          <div className="a4-kpi-card">
            <span>批改份数 / 满分率</span>
            <strong>{l1.sampleCount} 份 · {pct(l1.fullScoreRate)}</strong>
            <small>满分 {l1.fullScoreCount} 份 · 待人工核对 {l1.pendingReviewCount} 份</small>
          </div>
          <div className="a4-kpi-card tone-blue">
            <span>均分 / 中位数</span>
            <strong>{l1.meanScore} / {l1.totalScore}（中位 {l1.medianScore}）</strong>
            <small>标准差 σ = {l1.stdDev} · 最高 {l1.maxScoreObserved} 分</small>
          </div>
          <div className="a4-kpi-card tone-indigo">
            <span>全批得分率 · 区分度</span>
            <strong>{pct(l1.difficultyIndex)}（{difficultyLabel(l1.difficultyIndex)}）</strong>
            <small className={`disc-${discInfo.tone}`}>{discInfo.label}</small>
          </div>
          <div className="a4-kpi-card tone-amber">
            <span>零分卷构成（共 {l1.zeroScoreCount} 份）</span>
            <strong>整卷空白 {l1.pureBlankSheetCount} · 动笔零分 {l1.attemptedZeroScoreCount}</strong>
            <small>
              整卷空白 {pct(l1.pureBlankSheetCount / Math.max(1, l1.sampleCount))} · 动笔零分{" "}
              {pct(l1.attemptedZeroScoreCount / Math.max(1, l1.sampleCount))}
            </small>
          </div>
        </div>

        <div className="a4-dist-card">
          <div>
            <span className="a4-dist-title">分数段分布柱状直方图</span>
            <div className="a4-hist-bars">
              {l1.scoreHistogram.map((bucket) => {
                const heightPct = Math.max(4, Math.round((bucket.count / maxBucketCount) * 100));
                const barCls =
                  bucket.minScore === l1.totalScore
                    ? "is-full"
                    : bucket.maxScore === 0
                      ? "is-zero"
                      : "";
                return (
                  <div key={bucket.bucketLabel} className="a4-hist-col">
                    <span className="h-count">{bucket.count}</span>
                    <div className="a4-hist-well">
                      <i
                        className={barCls}
                        style={{ height: `${bucket.count === 0 ? 2 : heightPct}%` }}
                      />
                    </div>
                    <span className="h-bucket">{bucket.bucketLabel}</span>
                    <span className="h-rate">{pct(bucket.rate, 0)}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <span className="a4-dist-title">四档学业能力分层构成</span>
            <div className="a4-bands-stack">
              {l1.proficiencyBands.map((band) => (
                <div key={band.band} className={`a4-band-row ${band.band}`}>
                  <div className="a4-band-row-top">
                    <span>{band.label}（{band.rangeText}）</span>
                    <strong>{band.count} 人 · {pct(band.rate)}</strong>
                  </div>
                  <div className="a4-band-track">
                    <i style={{ width: `${Math.max(2, band.rate * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {crossWeaknesses.length > 0 && (
          <div className="a4-cross-radar-box">
            <span className="a4-cross-radar-title">跨题共性薄弱维参照（题库横向关联）</span>
            <div className="a4-cross-radar-pills">
              {crossWeaknesses.map((cw) => (
                <span key={cw.competencyKey} className="a4-cross-pill">
                  <strong>{cw.competencyLabel}</strong>
                  <em>{cw.cohortCount}题 · {cw.totalAffectedInstances}人次</em>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="a4-subblock-label">
          <strong>本题暴露的问题处理共性薄弱维</strong>
          <span>{l2 ? "结合原题图文的共性诊断与失分定量构成" : "按解题过程拆分的失分定量构成"}</span>
        </div>

        {l2 && l2.commonWeaknesses.length > 0 ? (
          <>
            <div className="a4-weakness-list">
              {l2.commonWeaknesses.map((w, idx) => (
                <div key={`${w.competencyKey}-${idx}`} className="a4-weakness-card">
                  <div className="a4-weakness-head">
                    <span className="a4-competency-tag">{w.competencyLabel}</span>
                    <strong>受阻 {w.affectedStudentCount} 人</strong>
                  </div>
                  <h3><PedagogicalMathProse value={w.specificWeaknessTitle} /></h3>
                  <span className="a4-weakness-evidence">
                    <PedagogicalMathProse value={w.evidenceSummary} />
                  </span>
                  <p className="a4-weakness-rx">
                    <strong>课堂抓手：</strong>
                    <PedagogicalMathProse value={w.teachingPrescription} />
                  </p>
                </div>
              ))}
            </div>

            {l1.lossAttribution.length > 0 && (
              <table className="a4-loss-table">
                <thead>
                  <tr>
                    <th>失分环节分类</th>
                    <th>涉及人次</th>
                    <th>累计失分</th>
                    <th>占总失分比</th>
                    <th>本题具体卷面表现</th>
                  </tr>
                </thead>
                <tbody>
                  {l1.lossAttribution.map((row) => (
                    <tr key={row.category}>
                      <td>{row.label}</td>
                      <td>{row.instanceCount} 人次</td>
                      <td>{row.pointsLost} 分</td>
                      <td>{pct(row.shareOfTotalLostPoints)}</td>
                      <td><PedagogicalMathProse value={row.specificContextHint} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        ) : l1.lossAttribution.length === 0 ? (
          <p className="a4-empty-note">全员满分，无失分项。</p>
        ) : (
          <div className="a4-attribution-list">
            {l1.lossAttribution.map((row) => (
              <div key={row.category} className="a4-attribution-row">
                <div className="a4-attribution-meta">
                  <span className={`a4-cat-pill ${categoryTone(row.category)}`}>{row.label}</span>
                  <strong>
                    {row.instanceCount} 人次 · 失 {row.pointsLost} 分（{pct(row.shareOfTotalLostPoints)}）
                  </strong>
                </div>
                <div className="a4-bar-track">
                  <i
                    className={categoryTone(row.category)}
                    style={{ width: `${Math.max(3, row.shareOfTotalLostPoints * 100)}%` }}
                  />
                </div>
                <small className="a4-attribution-hint">
                  <PedagogicalMathProse value={row.specificContextHint} />
                </small>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 深度认知诊断、隐性分层与分层处方（EquiGrade Deep Diagnosis V3 增补模块） */}
      {deep && (
        <section className="a4-section a4-deep-section">
          <div className="a4-sec-heading">
            <h2>深度认知洞察、隐性分层与分层教学处方</h2>
            <span>{deep.verifiedFindings.length} 项核心发现{deep.hiddenSubgroups.length > 0 ? ` · ${deep.hiddenSubgroups.length} 个分层群体` : ""}{deep.stratifiedInterventions.length > 0 ? ` · ${deep.stratifiedInterventions.length} 组微练` : ""}</span>
          </div>

          {showDeepBoundary && (
            <div className="a4-deep-boundary">
              <strong>
                样本可靠度边界：{DEEP_DIAGNOSIS_RELIABILITY_LABELS[deep.sampleScopeAssessment.reliabilityLevel]}（有效样本 {deep.sampleScopeAssessment.sampleCount} 份）
              </strong>
              <p>
                <PedagogicalMathProse value={humanizeGeneralizationPolicy(deep.sampleScopeAssessment.generalizationPolicy, deep.sampleScopeAssessment.reliabilityLevel)} />
              </p>
              {deep.sampleScopeAssessment.honestBoundaryNote
                && deep.sampleScopeAssessment.honestBoundaryNote.trim() !== deep.sampleScopeAssessment.generalizationPolicy.trim() && (
                <p>
                  <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(deep.sampleScopeAssessment.honestBoundaryNote)} />
                </p>
              )}
            </div>
          )}

          {deep.openingEntryPoint && (
            <div className="a4-summary-callout">
              <span>前 5 分钟讲评破局切入点</span>
              <p><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(deep.openingEntryPoint)} /></p>
            </div>
          )}

          {deep.verifiedFindings.length > 0 && (
            <div className="a4-deep-findings-list">
              {deep.verifiedFindings.map((finding, idx) => {
                const printableAnchors = finding.evidenceAnchors
                  .slice(0, 2)
                  .map((a) => ({
                    anchor: a,
                    sample: resolveRealSampleFromAnchor(a, l1, sampleLookup)
                  }))
                  .filter((item) => Boolean(item.sample.cropImageUrl || item.sample.fullImageUrl));

                return (
                  <article key={finding.findingId || idx} className="a4-deep-finding-card">
                    <div className="a4-deep-finding-head">
                      <div>
                        <div className="a4-deep-badges">
                          <span className="a4-deep-pill">{DEEP_DIAGNOSIS_CATEGORY_LABELS[finding.category]}</span>
                          {finding.blindspotType && finding.blindspotType !== "standard_weakness" && finding.blindspotType !== "other" && (
                            <span className="a4-deep-pill is-muted">{DEEP_DIAGNOSIS_BLINDSPOT_LABELS[finding.blindspotType]}</span>
                          )}
                        </div>
                        <h3><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.title)} inline /></h3>
                      </div>
                      <strong className="a4-deep-count">
                        {finding.reportedAffectedCount}/{finding.denominatorCount} 人
                        {finding.denominatorLabel ? `（${sanitizeDeepDiagnosisDisplayText(finding.denominatorLabel)}）` : ""}
                      </strong>
                    </div>

                    <p className="a4-deep-claim">
                      <strong>核心判断：</strong>
                      <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.claim)} inline />
                    </p>
                    <p className="a4-deep-mech">
                      <strong>错因机制：</strong>
                      <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.mechanismAnalysis)} inline />
                    </p>
                    {finding.surfaceVsDeepDistinction && (
                      <p className="a4-deep-distinction">
                        <strong>表层失误 vs 深层缺陷：</strong>
                        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.surfaceVsDeepDistinction)} inline />
                      </p>
                    )}
                    {finding.counterexamplesOrLimits && (
                      <p className="a4-deep-limits">
                        <strong>反例与边界：</strong>
                        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(finding.counterexamplesOrLimits)} inline />
                      </p>
                    )}

                    {printableAnchors.length > 0 && (
                      <div className="a4-sample-grid">
                        {printableAnchors.map(({ anchor, sample }, aIdx) => (
                          <PrintSampleSliceCard
                            key={`${finding.findingId || idx}-${sample.recordId}-${aIdx}`}
                            sample={sample}
                            kind={anchor.role === "contrast_positive" ? "exemplar" : "wrong_answer"}
                            sampleDataUrls={sampleDataUrls}
                          />
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {deep.hiddenSubgroups.length > 0 && (
            <div>
              <div className="a4-subblock-label">
                <strong>隐性分层与同分异因子群</strong>
                <span>共 {deep.hiddenSubgroups.length} 个分层群体</span>
              </div>
              <table className="a4-loss-table">
                <thead>
                  <tr>
                    <th>隐性群体</th>
                    <th>分数段与人数</th>
                    <th>核心分叉机制</th>
                    <th>针对性教学策略</th>
                  </tr>
                </thead>
                <tbody>
                  {deep.hiddenSubgroups.map((sg, idx) => (
                    <tr key={sg.subgroupId || idx}>
                      <td><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.label)} inline /></td>
                      <td><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.scoreRangeDescription)} inline />（{sg.reportedCount} 人）</td>
                      <td><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.distinguishingMechanism)} /></td>
                      <td>{sg.stratifiedStrategy ? <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(sg.stratifiedStrategy)} /> : "按错因机制分步巩固"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {validDeepContrastPairs.length > 0 && (
            <div>
              <div className="a4-subblock-label">
                <strong>课堂精选并排对比样例</strong>
                <span>共 {validDeepContrastPairs.length} 组</span>
              </div>
              <div className="a4-deep-findings-list">
                {validDeepContrastPairs.map((pair, idx) => {
                  const sqIdx = l1.subquestions.findIndex((s) => s.subquestionId === pair.subquestionId);
                  const sqBadge = sqIdx >= 0
                    ? formatSubquestionHeading(l1.subquestions[sqIdx]!.title, sqIdx).badge
                    : formatSubquestionHeading(pair.subquestionId, 0).badge;
                  const sampleA: AnalyticsEvidenceSample | null = (pair.cropImageUrlA || pair.fullImageUrlA)
                    ? {
                        recordId: pair.recordIdA,
                        resultId: pair.recordIdA,
                        anonymousCode: pair.anonymousCodeA,
                        totalScore: pair.scoreA,
                        totalMaxScore: pair.totalMaxScore || l1.totalScore,
                        subquestionScore: pair.subquestionScoreA,
                        subquestionMaxScore: pair.subquestionMaxScore,
                        observedExpression: pair.quoteA,
                        confidence: 1,
                        cropImageUrl: pair.cropImageUrlA,
                        fullImageUrl: pair.fullImageUrlA || pair.cropImageUrlA || "",
                        focusBoxNormalized: pair.focusBoxNormalizedA
                      }
                    : null;
                  const sampleB: AnalyticsEvidenceSample | null = (pair.cropImageUrlB || pair.fullImageUrlB)
                    ? {
                        recordId: pair.recordIdB,
                        resultId: pair.recordIdB,
                        anonymousCode: pair.anonymousCodeB,
                        totalScore: pair.scoreB,
                        totalMaxScore: pair.totalMaxScore || l1.totalScore,
                        subquestionScore: pair.subquestionScoreB,
                        subquestionMaxScore: pair.subquestionMaxScore,
                        observedExpression: pair.quoteB,
                        confidence: 1,
                        cropImageUrl: pair.cropImageUrlB,
                        fullImageUrl: pair.fullImageUrlB || pair.cropImageUrlB || "",
                        focusBoxNormalized: pair.focusBoxNormalizedB
                      }
                    : null;
                  return (
                    <article key={pair.pairId || idx} className="a4-deep-finding-card">
                      <div className="a4-deep-finding-head">
                        <div>
                          <div className="a4-deep-badges">
                            <span className="a4-deep-pill">{sqBadge} · {DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS[pair.contrastKind]}</span>
                          </div>
                          <h3><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.title)} inline /></h3>
                        </div>
                      </div>
                      <p className="a4-deep-mech">
                        <strong>{pair.anonymousCodeA}（{sanitizeDeepDiagnosisDisplayText(pair.roleA)}，{pair.subquestionScoreA}/{pair.subquestionMaxScore}分）：</strong>
                        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.quoteA)} inline />
                        {"  vs  "}
                        <strong>{pair.anonymousCodeB}（{sanitizeDeepDiagnosisDisplayText(pair.roleB)}，{pair.subquestionScoreB}/{pair.subquestionMaxScore}分）：</strong>
                        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.quoteB)} inline />
                      </p>
                      <p className="a4-deep-distinction">
                        <strong>课堂追问：</strong>
                        <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(pair.teachingPrompt)} inline />
                      </p>
                      {(sampleA || sampleB) && (
                        <div className="a4-sample-grid">
                          {sampleA && (
                            <PrintSampleSliceCard
                              sample={sampleA}
                              kind="wrong_answer"
                              sampleDataUrls={sampleDataUrls}
                            />
                          )}
                          {sampleB && (
                            <PrintSampleSliceCard
                              sample={sampleB}
                              kind={pair.contrastKind === "same_score_divergence" ? "wrong_answer" : "exemplar"}
                              sampleDataUrls={sampleDataUrls}
                            />
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {deep.stratifiedInterventions.length > 0 && (
            <div>
              <div className="a4-subblock-label">
                <strong>分层干预处方与换参变式微练</strong>
                <span>共 {deep.stratifiedInterventions.length} 套分层训练方案</span>
              </div>
              <div className="a4-variants-list">
                {deep.stratifiedInterventions.map((inv, idx) => (
                  <article key={`${inv.targetGroupLabel}-${idx}`} className="a4-variant-card">
                    <div className="a4-variant-head">
                      <div className="a4-variant-head-title">
                        <span className="a4-variant-badge">
                          {inv.tierKind ? DEEP_DIAGNOSIS_TIER_LABELS[inv.tierKind] : `分层处方 ${idx + 1}`}
                        </span>
                        <h4><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(inv.targetGroupLabel)} inline /></h4>
                      </div>
                      <span className="a4-variant-target">
                        靶向机制：<PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(inv.targetMechanism)} inline />
                      </span>
                    </div>
                    <div className="a4-variant-stem">
                      <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(inv.variantTaskPrompt)} />
                    </div>
                    <div className="a4-variant-solution">
                      <div>
                        <span>矫正目标与验收门槛</span>
                        <div>
                          <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(`${inv.interventionGoal}；${inv.expectedCheck}`)} />
                        </div>
                      </div>
                      {inv.referenceSolution && (
                        <div>
                          <span>参考解答</span>
                          <div>
                            <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(inv.referenceSolution)} />
                          </div>
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {deep.abstentionsAndLimitations.length > 0 && (
            <div className="a4-deep-boundary">
              <strong>数据边界与不予过度外推说明</strong>
              <ul className="a4-deep-abstentions">
                {deep.abstentionsAndLimitations.map((item, idx) => (
                  <li key={idx}>
                    <strong><PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.topic)} inline />：</strong>
                    <PedagogicalMathProse value={sanitizeDeepDiagnosisDisplayText(item.reason)} inline />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* 第二部分：原题题干、物理配图与标准参考解答（默认全展开） */}
      {hasAnyMaterialContent && (
        <section className="a4-section">
          <div className="a4-sec-heading">
            <h2>二、 原题题干、物理配图与标准参考解答</h2>
            <span>原题图文与评分标准参照</span>
          </div>

          <div className={`a4-materials-grid ${stackMaterialsVertically ? "is-stacked" : ""}`}>
            <div className="a4-material-pane">
              <span className="a4-material-pane-label">原题题干与物理装置配图</span>
              {preferOriginalImageOnly ? (
                <div className="a4-material-images">
                  {materials.questionImages.map((img) => (
                    <img key={img.id} src={img.url} alt="原题题干与物理配图" loading="eager" decoding="sync" />
                  ))}
                </div>
              ) : (
                <>
                  {materials.questionText.trim() ? (
                    <div className="a4-material-prose">
                      <PedagogicalMathProse value={materials.questionText} />
                    </div>
                  ) : (
                    <p className="a4-empty-note">题干详见右侧参考解析与各小问考点梳理。</p>
                  )}
                  {materials.questionImages.length > 0 && (
                    <div className="a4-material-images">
                      {materials.questionImages.map((img) => (
                        <img key={img.id} src={img.url} alt="原题物理配图" loading="eager" decoding="sync" />
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="a4-material-pane">
              <span className="a4-material-pane-label">标准参考解答</span>
              {materials.referenceText.trim() ? (
                <div className="a4-material-prose">
                  <PedagogicalMathProse value={materials.referenceText} />
                </div>
              ) : (
                <div className="a4-ref-fallback-list">
                  {l1.subquestions.map((sq, sqIdx) => {
                    const h = formatSubquestionHeading(sq.title, sqIdx);
                    return (
                      <div key={sq.subquestionId} className="a4-ref-fallback-item">
                        <strong>{h.badge} <PedagogicalMathProse value={h.displayTitle} inline />：</strong>
                        {sq.referenceAnswers.length > 0 ? (
                          sq.referenceAnswers.map((ans, aIdx) => (
                            <span key={`${aIdx}-${ans}`}>
                              {aIdx > 0 ? " / " : ""}
                              <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                            </span>
                          ))
                        ) : (
                          <span>见各步采分细则</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {materials.referenceImages.length > 0 && (
                <div className="a4-material-images">
                  {materials.referenceImages.map((img) => (
                    <img key={img.id} src={img.url} alt="标准参考解答配图" loading="eager" decoding="sync" />
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 第三部分：逐小问全量深度解剖（100% 全展开，严禁折叠任何小问） */}
      <section className="a4-section">
        <div className="a4-sec-heading">
          <h2>
            三、{" "}
            {l1.questionType === "large"
              ? "逐小问考点脉络、步骤完成情况与典型错例解剖"
              : "逐空选项/条件关联、高频错因剖析与手写特写"}
          </h2>
          <span>共 {l1.subquestions.length} 个小问全量展开</span>
        </div>

        <div className="a4-subq-list">
          {l1.subquestions.map((sq, idx) => (
            <SubquestionPrintSection
              key={sq.subquestionId}
              sq={sq}
              subqIndex={idx}
              insight={l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId)}
              questionType={l1.questionType}
              cohortSize={l1.sampleCount}
              sampleDataUrls={sampleDataUrls}
            />
          ))}
        </div>
      </section>

      {/* 第四部分：45 分钟讲评课脚本与当堂 5 分钟靶向变式微练 */}
      <section className="a4-section">
        <div className="a4-sec-heading">
          <h2>四、 45 分钟讲评课脚本与当堂 5 分钟靶向变式微练</h2>
          <span>课堂讲评节奏与靶向巩固闭环</span>
        </div>

        {!l2 ? (
          <p className="a4-empty-note">
            当前报告包含客观教育测量统计与卷面切片实证；如需附带分钟级讲评脚本与靶向同构变式题，可在「学情与讲评台」生成深度学情教案后重新导出。
          </p>
        ) : (
          <>
            <div className="a4-summary-callout">
              <span>本题讲评课整体定调</span>
              <p><PedagogicalMathProse value={l2.executiveSummary} /></p>
            </div>

            <div className="a4-subblock-label">
              <strong>1. 试卷讲评课分钟级时间分配脚本</strong>
              <span>建议本题讲评总时长：约 {totalLectureMinutes} 分钟</span>
            </div>
            <div className="a4-script-list">
              {l2.lectureScript.map((step) => (
                <div key={step.stepOrder} className={`a4-script-item ${step.priority}`}>
                  <div className="a4-script-time">
                    <span>环节 {step.stepOrder}</span>
                    <strong>{step.suggestedMinutes} 分钟</strong>
                    <em className={`a4-prio-pill ${step.priority}`}>
                      {step.priority === "critical"
                        ? "核心精讲"
                        : step.priority === "moderate"
                          ? "重点点拨"
                          : "快速带过"}
                    </em>
                  </div>
                  <div className="a4-script-detail">
                    <h4><PedagogicalMathProse value={step.segmentTitle} inline /></h4>
                    <span className="a4-script-evidence">
                      数据依据：<PedagogicalMathProse value={step.dataEvidence} inline />
                    </span>
                    <p><PedagogicalMathProse value={step.boardAction} /></p>
                  </div>
                </div>
              ))}
            </div>

            {l2.variantExercises.length > 0 && (
              <>
                <div className="a4-subblock-label">
                  <strong>2. 靶向同构变式微练（完整展开含参考答案与解析）</strong>
                  <span>共 {l2.variantExercises.length} 道当堂巩固变式</span>
                </div>
                <div className="a4-variants-list">
                  {l2.variantExercises.map((ex, idx) => (
                    <article key={idx} className="a4-variant-card">
                      <div className="a4-variant-head">
                        <div className="a4-variant-head-title">
                          <span className="a4-variant-badge">靶向变式 {idx + 1}</span>
                          <h4><PedagogicalMathProse value={ex.title} inline /></h4>
                        </div>
                        <span className="a4-variant-target">
                          针对短板：<PedagogicalMathProse value={ex.targetedWeakness} inline />
                        </span>
                      </div>
                      <div className="a4-variant-stem">
                        <PedagogicalMathProse value={ex.problemStatementLatex} />
                      </div>
                      <div className="a4-variant-solution">
                        <div>
                          <span>参考答案</span>
                          <div>
                            <PedagogicalMathProse
                              value={ex.referenceAnswerLatex}
                              preferFormulaWhenPure
                            />
                          </div>
                        </div>
                        <div>
                          <span>关键解析与防坑要点</span>
                          <div>
                            <PedagogicalMathProse value={ex.keyAnalysisLatex} />
                          </div>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </section>
    </article>
  );
}

export interface AnalyticsPrintReportPageProps {
  templateId: string;
  mode: AnalyticsPdfExportMode;
  isHeadlessPdf?: boolean;
  autoPrint?: boolean;
}

export function AnalyticsPrintReportPage({
  templateId,
  mode: initialMode,
  isHeadlessPdf = false,
  autoPrint = false
}: AnalyticsPrintReportPageProps) {
  const briefingVersion = new URLSearchParams(window.location.search).get("briefingVersion") ?? undefined;
  const [activeMode, setActiveMode] = useState<AnalyticsPdfExportMode>(initialMode);
  const [payload, setPayload] = useState<CohortAnalyticsPayload | null>(null);
  const [crossWeaknesses, setCrossWeaknesses] = useState<CrossCohortWeaknessSummaryItem[]>([]);
  const [sampleDataUrls, setSampleDataUrls] = useState<Record<string, string>>({});
  const [stackMaterialsVertically, setStackMaterialsVertically] = useState(false);
  const [loadingStage, setLoadingStage] = useState<"fetching" | "rendering_dom" | "ready" | "error">("fetching");
  const [errorMessage, setErrorMessage] = useState("");
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportedBanner, setExportedBanner] = useState<{
    filePath: string;
    fileName: string;
    bytes?: number;
  } | null>(null);

  const rootContainerRef = useRef<HTMLDivElement>(null);
  const autoPrintedRef = useRef(false);

  useEffect(() => {
    setActiveMode(initialMode);
  }, [initialMode]);

  // 突破桌面工作台 body.electron-host { overflow: hidden; height: 100vh } 截断陷阱，并确保隐藏嵌入式阅卷 WebContentsView
  useLayoutEffect(() => {
    document.body.classList.add("analytics-print-mode");
    if (!isHeadlessPdf) {
      (window as Window & { electronHost?: ElectronHostBridge }).electronHost?.setBrowserVisible?.(false);
      window.scrollTo(0, 0);
    }
    return () => {
      document.body.classList.remove("analytics-print-mode");
      delete document.documentElement.dataset.pdfReady;
      delete document.documentElement.dataset.pdfError;
      delete document.documentElement.dataset.pdfTitle;
      delete document.documentElement.dataset.pdfMode;
    };
  }, [isHeadlessPdf]);

  useEffect(() => {
    let cancelled = false;
    delete document.documentElement.dataset.pdfReady;
    delete document.documentElement.dataset.pdfError;
    document.documentElement.dataset.pdfMode = activeMode;
    setLoadingStage("fetching");
    setErrorMessage("");

    (async () => {
      try {
        const [detailRes, overviewRes] = await Promise.all([
          api<CohortAnalyticsPayload>(`/api/templates/${encodeURIComponent(templateId)}/analytics${briefingVersion ? `?briefingVersion=${encodeURIComponent(briefingVersion)}` : ""}`),
          api<CohortAnalyticsOverviewResponse>("/api/analytics/overview").catch(
            (): CohortAnalyticsOverviewResponse => ({ cohorts: [], crossCohortWeaknesses: [] })
          )
        ]);
        if (cancelled) return;

        if (!detailRes.l1 || detailRes.l1.sampleCount === 0) {
          const emptyErr = "该评分标准尚无已批改答卷记录，无法生成 A4 学情报告。";
          setErrorMessage(emptyErr);
          setLoadingStage("error");
          document.documentElement.dataset.pdfError = emptyErr;
          return;
        }

        let shouldStackMaterials = false;
        const nextSampleUrls: Record<string, string> = {};

        if (activeMode === "full_report") {
          const fullSheetCache = new Map<string, Promise<HTMLImageElement | null>>();
          const getFullImage = (fullUrl: string) => {
            const existing = fullSheetCache.get(fullUrl);
            if (existing) return existing;
            const p = loadImageResilient(fullUrl);
            fullSheetCache.set(fullUrl, p);
            return p;
          };

          const materialAssets = [
            ...detailRes.materials.questionImages,
            ...detailRes.materials.referenceImages
          ];
          const samples = collectVisibleEvidenceSamples(detailRes);

          const [decodedMaterials, croppedSamples] = await Promise.all([
            Promise.all(materialAssets.map((asset) => loadImageResilient(asset.url))),
            Promise.all(
              samples.map(async (sample) => {
                const key = buildSampleRenderKey(sample);
                const dataUrl = await preprocessSampleSliceDataUrl(sample, getFullImage);
                return [key, dataUrl] as const;
              })
            )
          ]);

          if (cancelled) return;

          for (const img of decodedMaterials) {
            if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
              if (img.naturalWidth / img.naturalHeight >= 1.8) {
                shouldStackMaterials = true;
              }
            }
          }
          for (const [key, dataUrl] of croppedSamples) {
            nextSampleUrls[key] = dataUrl;
          }
        }

        setPayload(detailRes);
        setCrossWeaknesses(overviewRes.crossCohortWeaknesses ?? []);
        setSampleDataUrls(nextSampleUrls);
        setStackMaterialsVertically(shouldStackMaterials);
        setLoadingStage("rendering_dom");
      } catch (reason) {
        if (cancelled) return;
        const msg = reason instanceof Error ? reason.message : "学情打印数据加载失败";
        setErrorMessage(msg);
        setLoadingStage("error");
        document.documentElement.dataset.pdfError = msg;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [templateId, activeMode, briefingVersion]);

  // DOM 挂载后等待全部 <img> 解码 + WebFonts 就绪 + 双帧光栅化后置位 data-pdf-ready="true"
  useEffect(() => {
    if (loadingStage !== "rendering_dom" || !payload) return;
    let cancelled = false;

    (async () => {
      const imgs = Array.from(rootContainerRef.current?.querySelectorAll("img") ?? []);
      await Promise.all(imgs.map((img) => waitForDomImageReady(img)));
      if (document.fonts?.ready) {
        await document.fonts.ready.catch(() => undefined);
      }
      await nextAnimationFrame();
      await nextAnimationFrame();
      if (cancelled) return;

      document.documentElement.dataset.pdfTitle = payload.l1.templateTitle;
      document.documentElement.dataset.pdfMode = activeMode;
      document.documentElement.dataset.pdfReady = "true";
      setLoadingStage("ready");

      if (autoPrint && !isHeadlessPdf && !autoPrintedRef.current) {
        autoPrintedRef.current = true;
        window.print();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loadingStage, payload, activeMode, autoPrint, isHeadlessPdf]);

  const switchPreviewMode = (nextMode: AnalyticsPdfExportMode) => {
    if (nextMode === activeMode) return;
    setActiveMode(nextMode);
    const nextUrl = `/analytics-print/${encodeURIComponent(templateId)}/${nextMode}${window.location.search}`;
    window.history.replaceState({}, "", nextUrl);
  };

  const handleToolbarExportPdf = useCallback(async () => {
    if (!payload || exportingPdf) return;
    const host = (window as Window & { electronHost?: ElectronHostBridge }).electronHost;
    if (!host?.exportAnalyticsPdf) {
      window.print();
      return;
    }
    setExportingPdf(true);
    try {
      const result = await host.exportAnalyticsPdf({
        templateId,
        briefingVersion,
        mode: activeMode,
        suggestedFileName: buildSuggestedAnalyticsPdfFileName(payload.l1.templateTitle, activeMode)
      });
      if (result.canceled) return;
      if (!result.ok || !result.filePath) {
        setErrorMessage(result.message || "导出 A4 PDF 失败");
        return;
      }
      const fileName = result.filePath.split(/[\\/]/).pop() || result.filePath;
      setExportedBanner({
        filePath: result.filePath,
        fileName,
        bytes: result.bytes
      });
    } catch (reason) {
      setErrorMessage(reason instanceof Error ? reason.message : "导出 A4 PDF 失败");
    } finally {
      setExportingPdf(false);
    }
  }, [payload, exportingPdf, templateId, activeMode, briefingVersion]);

  return (
    <div
      ref={rootContainerRef}
      className={`a4-print-page-root ${isHeadlessPdf ? "is-headless-pdf" : ""}`}
    >
      {!isHeadlessPdf && (
        <header className="a4-preview-toolbar">
          <div className="a4-preview-toolbar-left">
            <span className="a4-preview-brand">A4 出版预览</span>
            <strong>{payload?.l1.templateTitle ? <PedagogicalMathProse value={payload.l1.templateTitle} inline /> : "正在准备学情讲评文档…"}</strong>
            <div className="a4-preview-mode-tabs" role="tablist" aria-label="切换文档版式">
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === "full_report"}
                className={activeMode === "full_report" ? "active" : ""}
                onClick={() => switchPreviewMode("full_report")}
              >
                完整学情讲评报告
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === "student_worksheet"}
                className={activeMode === "student_worksheet" ? "active" : ""}
                disabled={Boolean(payload && !payload.l2?.variantExercises?.length)}
                title={
                  payload && !payload.l2?.variantExercises?.length
                    ? "请先在学情讲评台生成深度学情与变式教案"
                    : "切换至无答案学生微练单"
                }
                onClick={() => switchPreviewMode("student_worksheet")}
              >
                学生 5 分钟微练单
              </button>
            </div>
          </div>

          <div className="a4-preview-toolbar-actions">
            <a
              className="a4-toolbar-btn"
              href={`/analytics/${encodeURIComponent(templateId)}?electron=1`}
              onClick={(event) => {
                if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                  event.preventDefault();
                  pushRoute(`/analytics/${encodeURIComponent(templateId)}?electron=1`);
                }
              }}
            >
              <ArrowLeft size={14} />
              返回工作台
            </a>
            <button
              type="button"
              className="a4-toolbar-btn primary"
              disabled={!payload || loadingStage === "fetching" || exportingPdf}
              onClick={() => void handleToolbarExportPdf()}
            >
              {exportingPdf ? <LoaderCircle className="spin" size={14} /> : <Printer size={14} />}
              {exportingPdf ? "正在生成 A4 PDF..." : "导出为 PDF"}
            </button>
          </div>
        </header>
      )}

      {!isHeadlessPdf && exportedBanner && (
        <div className="a4-preview-notice-wrap">
          <div className="analytics-pdf-export-banner" role="status">
            <div className="banner-main">
              <Check size={16} className="banner-check" />
              <span>
                已导出 A4 PDF：<strong>{exportedBanner.fileName}</strong>
                {exportedBanner.bytes ? `（${formatExportedByteSize(exportedBanner.bytes)}）` : ""}
              </span>
            </div>
            <div className="banner-actions">
              <button
                type="button"
                className="a4-toolbar-btn"
                onClick={() => {
                  void (window as Window & { electronHost?: ElectronHostBridge }).electronHost?.revealExportedPdf?.(
                    exportedBanner.filePath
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
                onClick={() => setExportedBanner(null)}
              >
                <X size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {loadingStage === "error" ? (
        <div className="a4-print-status-box is-error" role="alert">
          <h2>无法生成学情 A4 报告</h2>
          <p>{errorMessage}</p>
        </div>
      ) : !payload ? (
        <div className="a4-print-status-box">
          <LoaderCircle className="spin" size={20} />
          <h2>正在排版 A4 学情讲评报告与高清手写切片…</h2>
          <p>正在同步校准数学公式字形与卷面局部切片清晰度，请稍候。</p>
        </div>
      ) : (
        <AnalyticsPrintDocumentView
          payload={payload}
          mode={activeMode}
          crossWeaknesses={crossWeaknesses}
          sampleDataUrls={sampleDataUrls}
          stackMaterialsVertically={stackMaterialsVertically}
        />
      )}
    </div>
  );
}
