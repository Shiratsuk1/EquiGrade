import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  Eye,
  EyeOff,
  ImageOff,
  Layers,
  Maximize2,
  Pause,
  Play,
  Presentation,
  RotateCcw,
  Timer,
  X
} from "lucide-react";
import type {
  AnalyticsEvidenceSample,
  CohortAnalyticsL2Briefing,
  CohortAnalyticsMaterials
} from "../../shared/types";
import { authorizedFetch } from "../api";
import { buildReadableFallbackText } from "../math";
import { PedagogicalMathProse } from "./PedagogicalMathProse";
import "./deepDiagnosis.css";

export interface ProjectorDeckItem {
  pillLabel: string;
  groupLabel: string;
  kind: "wrong" | "exemplar";
  subquestionTitle: string;
  referenceText: string;
  referenceAnswers?: string[];
  headlineLatex: string;
  subtitle: string;
  whyWrong?: string;
  howToLeadBack?: string;
  questionEssence?: string;
  sample: AnalyticsEvidenceSample;
}

const IMAGE_CACHE_LIMIT = 256;
const imageNaturalDimsCache = new Map<string, { w: number; h: number }>();
const resolvedFullSheetBlobCache = new Map<string, string>();

function setBoundedMap<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  if (!map.has(key) && map.size >= limit) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

async function fetchAuthorizedBlobUrl(url: string): Promise<string> {
  const cached = resolvedFullSheetBlobCache.get(url);
  if (cached) return cached;
  const res = await authorizedFetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  setBoundedMap(resolvedFullSheetBlobCache, url, objectUrl, IMAGE_CACHE_LIMIT);
  return objectUrl;
}

function computeNormalizedCropRect(
  natW: number,
  natH: number,
  box: readonly [number, number, number, number],
  variant: "thumbnail" | "projector"
): {
  nx1: number;
  ny1: number;
  cropWFrac: number;
  cropHFrac: number;
  aspectRatio: number;
} | null {
  if (natW <= 0 || natH <= 0) return null;
  const xMin = Math.min(box[0], box[2]);
  const yMin = Math.min(box[1], box[3]);
  const xMax = Math.max(box[0], box[2]);
  const yMax = Math.max(box[1], box[3]);
  if (xMax <= xMin || yMax <= yMin) return null;

  const padX = Math.max(25, (xMax - xMin) * 0.08);
  const padY = Math.max(25, (yMax - yMin) * 0.1);
  const nx1 = Math.max(0, xMin - padX) / 1000;
  let ny1 = Math.max(0, yMin - padY) / 1000;
  const nx2 = Math.min(1000, xMax + padX) / 1000;
  let ny2 = Math.min(1000, yMax + padY) / 1000;

  const cropWFrac = Math.max(0.05, nx2 - nx1);
  let cropHFrac = Math.max(0.05, ny2 - ny1);

  const pxW = cropWFrac * natW;
  let pxH = cropHFrac * natH;
  if (variant === "thumbnail" && pxH > pxW * 0.78) {
    const targetPxH = Math.min(pxH, Math.max(80, pxW * 0.72));
    const targetHFrac = Math.min(1, targetPxH / natH);
    ny1 = Math.min(Math.max(0, 1 - targetHFrac), ny1 + (cropHFrac - targetHFrac) * 0.62);
    ny2 = Math.min(1, ny1 + targetHFrac);
    cropHFrac = Math.max(0.05, ny2 - ny1);
    pxH = cropHFrac * natH;
  }

  const aspectRatio = pxW / Math.max(1, pxH);
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return null;

  return { nx1, ny1, cropWFrac, cropHFrac, aspectRatio };
}

/**
 * 纯原生 <img> 光学裁切组件：
 * 1) 若后端已有真实高分辨率局部切片图（cropImageUrl），直接渲染 <img>；
 * 2) 若切片图缺失/404 且有原卷大图 + 归一化千分比边界框（focusBoxNormalized），
 *    直接基于原生 <img> + 纯 CSS 容器查询百分比裁切（零 <canvas> 离屏白图、零 <svg><image> 隐身、零重复 base64）；
 * 3) 未测得尺寸前或切换「查看整页原卷」时直接渲染全景原生 <img>（含 /api/ 鉴权重试兜底）。
 */
export function OpticalRegionImage({
  sample,
  forceFullSheet = false,
  variant = "thumbnail",
  lazy = false,
  className = ""
}: {
  sample: AnalyticsEvidenceSample;
  forceFullSheet?: boolean;
  variant?: "thumbnail" | "projector";
  lazy?: boolean;
  className?: string;
}) {
  const box = sample.focusBoxNormalized;

  const [cropFailed, setCropFailed] = useState(false);
  const [fullFailed, setFullFailed] = useState(false);
  const [retriedAuthFull, setRetriedAuthFull] = useState(false);
  const [resolvedFullUrl, setResolvedFullUrl] = useState<string>(
    () => resolvedFullSheetBlobCache.get(sample.fullImageUrl) ?? sample.fullImageUrl
  );
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(
    () => imageNaturalDimsCache.get(sample.fullImageUrl) ?? null
  );

  useEffect(() => {
    setCropFailed(false);
    setFullFailed(false);
    setRetriedAuthFull(false);
    setResolvedFullUrl(resolvedFullSheetBlobCache.get(sample.fullImageUrl) ?? sample.fullImageUrl);
    setNaturalDims(imageNaturalDimsCache.get(sample.fullImageUrl) ?? null);
  }, [sample.recordId, sample.cropImageUrl, sample.fullImageUrl]);

  const useDedicatedCrop = Boolean(!forceFullSheet && sample.cropImageUrl && !cropFailed);

  const handleFullSheetLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      const dims = { w: img.naturalWidth, h: img.naturalHeight };
      setBoundedMap(imageNaturalDimsCache, sample.fullImageUrl, dims, IMAGE_CACHE_LIMIT);
      setNaturalDims((prev) => (prev && prev.w === dims.w && prev.h === dims.h ? prev : dims));
    }
  };

  const handleFullSheetError = () => {
    if (!retriedAuthFull && sample.fullImageUrl.startsWith("/api/")) {
      setRetriedAuthFull(true);
      void fetchAuthorizedBlobUrl(sample.fullImageUrl)
        .then((objectUrl) => setResolvedFullUrl(objectUrl))
        .catch(() => setFullFailed(true));
      return;
    }
    setFullFailed(true);
  };

  if (useDedicatedCrop) {
    return (
      <img
        className={`is-crop ${className}`}
        src={sample.cropImageUrl}
        alt={`${sample.anonymousCode} 作答局部切片`}
        loading={lazy ? "lazy" : undefined}
        onError={() => setCropFailed(true)}
      />
    );
  }

  if (fullFailed || !sample.fullImageUrl) {
    return (
      <span className="analytics-evidence-image-unavailable" role="img" aria-label="卷面图片暂不可用">
        <ImageOff size={18} />
        <span>卷面图片暂不可用</span>
      </span>
    );
  }

  const cropRect =
    !forceFullSheet && box && naturalDims
      ? computeNormalizedCropRect(naturalDims.w, naturalDims.h, box, variant)
      : null;

  if (cropRect) {
    return (
      <span className="optical-css-crop-stage">
        <span
          className="optical-css-crop-frame"
          style={{ ["--crop-ar" as string]: String(cropRect.aspectRatio) }}
        >
          <img
            className={`optical-css-crop-img ${className}`}
            src={resolvedFullUrl || sample.fullImageUrl}
            alt={`${sample.anonymousCode} 手写区域放大`}
            loading={lazy ? "lazy" : undefined}
            onLoad={handleFullSheetLoad}
            onError={handleFullSheetError}
            style={{
              width: `${(1 / cropRect.cropWFrac) * 100}%`,
              height: `${(1 / cropRect.cropHFrac) * 100}%`,
              left: `${-(cropRect.nx1 / cropRect.cropWFrac) * 100}%`,
              top: `${-(cropRect.ny1 / cropRect.cropHFrac) * 100}%`
            }}
          />
        </span>
      </span>
    );
  }

  return (
    <span className="optical-fullsheet-fallback">
      <img
        className={`is-sheet ${className}`}
        src={resolvedFullUrl || sample.fullImageUrl}
        alt={`${sample.anonymousCode} 答卷全景`}
        loading={lazy ? "lazy" : undefined}
        onLoad={handleFullSheetLoad}
        onError={handleFullSheetError}
      />
    </span>
  );
}

function SamplePreviewButton({
  sample,
  className,
  onInspect,
  children
}: {
  sample: AnalyticsEvidenceSample;
  className: string;
  onInspect: (sample: AnalyticsEvidenceSample) => void;
  children: ReactNode;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    if (!previewOpen) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewOpen(false);
    };
    window.addEventListener("keydown", dismissOnEscape);
    return () => window.removeEventListener("keydown", dismissOnEscape);
  }, [previewOpen]);

  return (
    <>
      <button
        type="button"
        className={className}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setPreviewOpen(true);
        }}
        onPointerLeave={() => setPreviewOpen(false)}
        onFocus={() => setPreviewOpen(true)}
        onBlur={() => setPreviewOpen(false)}
        onClick={() => {
          setPreviewOpen(false);
          onInspect(sample);
        }}
        aria-label={`${sample.anonymousCode}，本问 ${sample.subquestionScore}/${sample.subquestionMaxScore} 分，打开课堂投屏`}
      >
        {children}
      </button>
      {previewOpen && createPortal(
        <div className="analytics-evidence-preview" aria-hidden="true">
          <div className="analytics-evidence-preview-card">
            <div className="analytics-evidence-preview-image">
              <OpticalRegionImage sample={sample} variant="projector" />
            </div>
            <div className="analytics-evidence-preview-caption">
              <strong>{sample.anonymousCode}</strong>
              <span>本问 {sample.subquestionScore}/{sample.subquestionMaxScore} 分</span>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export function OpticalSampleThumbnail({
  sample,
  badgeText,
  tone,
  onInspect
}: {
  sample: AnalyticsEvidenceSample;
  badgeText: string;
  tone: "wrong" | "exemplar";
  onInspect: (sample: AnalyticsEvidenceSample) => void;
}) {
  return (
    <div className={`analytics-sample-card ${tone}`}>
      <SamplePreviewButton
        sample={sample}
        className="analytics-sample-stage"
        onInspect={onInspect}
      >
        <OpticalRegionImage sample={sample} lazy />
        <span className="analytics-sample-zoom-pill">
          <Maximize2 size={11} />
          投屏讲评
        </span>
      </SamplePreviewButton>
      <div className="analytics-sample-meta">
        <div>
          <strong>{sample.anonymousCode}</strong>
          <span className={`analytics-mini-tag ${tone}`}><PedagogicalMathProse value={badgeText} inline /></span>
        </div>
        <a
          href={`/history/${encodeURIComponent(sample.recordId)}?electron=1`}
          title={`本问 ${sample.subquestionScore}/${sample.subquestionMaxScore} 分 · 本题总分 ${sample.totalScore}/${sample.totalMaxScore} 分`}
          className="analytics-sample-record-link"
        >
          本问 {sample.subquestionScore}/{sample.subquestionMaxScore} · 总 {sample.totalScore}分
          <ExternalLink size={11} />
        </a>
      </div>
    </div>
  );
}

export function CompactSampleEvidenceChip({
  sample,
  badgeText,
  tone,
  onInspect
}: {
  sample: AnalyticsEvidenceSample;
  badgeText: string;
  tone: "wrong" | "exemplar";
  onInspect: (sample: AnalyticsEvidenceSample) => void;
}) {
  return (
    <div className={`analytics-evidence-chip ${tone}`}>
      <SamplePreviewButton
        sample={sample}
        className="analytics-evidence-chip-main"
        onInspect={onInspect}
      >
        <span className="analytics-evidence-thumbnail" aria-hidden="true">
          <OpticalRegionImage sample={sample} variant="projector" lazy />
        </span>
        <strong>{sample.anonymousCode}</strong>
        <span className="chip-meta">
          <PedagogicalMathProse value={badgeText} inline /> · {sample.subquestionScore}/{sample.subquestionMaxScore}分
        </span>
        <span className="chip-action">投屏</span>
      </SamplePreviewButton>
      <a
        href={`/history/${encodeURIComponent(sample.recordId)}?electron=1`}
        className="analytics-evidence-chip-link"
        title={`查看原卷详情（本题总分 ${sample.totalScore}/${sample.totalMaxScore} 分）`}
        aria-label={`查看${sample.anonymousCode}原卷详情`}
      >
        <ExternalLink size={12} />
      </a>
    </div>
  );
}

function renderHeadlineExpression(expr: string) {
  return <PedagogicalMathProse value={expr} preferFormulaWhenPure />;
}

export function ClassroomProjectorModal({
  templateTitle,
  materials,
  items,
  initialIndex,
  onClose
}: {
  templateTitle: string;
  materials?: CohortAnalyticsMaterials;
  items: readonly ProjectorDeckItem[];
  initialIndex: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() => Math.max(0, Math.min(items.length - 1, initialIndex)));
  const [showFullSheet, setShowFullSheet] = useState(false);
  const [compareOriginalQuestion, setCompareOriginalQuestion] = useState(false);

  const current = items[index];
  const hasQuestionMaterial = Boolean(
    materials && (materials.questionText.trim() || materials.questionImages.length > 0)
  );

  useEffect(() => {
    setShowFullSheet(false);
  }, [index]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft") setIndex((i) => (i > 0 ? i - 1 : items.length - 1));
      if (event.key === "ArrowRight") setIndex((i) => (i < items.length - 1 ? i + 1 : 0));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items.length, onClose]);

  if (!current) return null;
  const canToggleZoom = Boolean(current.sample.cropImageUrl || current.sample.focusBoxNormalized);
  const preferOriginalImageFirst = Boolean(
    materials && materials.questionImages.length > 0 && !materials.hasDedicatedQuestionText
  );

  return (
    <div className="analytics-projector-backdrop" role="dialog" aria-modal="true" aria-label="课堂匿名切片投屏模式">
      <div className="analytics-projector-shell">
        <header className="analytics-projector-header">
          <div className="analytics-projector-title">
            <span className={`analytics-projector-badge ${current.kind}`}>
              <Presentation size={14} />
              {current.kind === "exemplar" ? "课堂正例 · 规范/等价巧解示范" : "课堂警示 · 共性典型错例"}
            </span>
            <h2>
              <PedagogicalMathProse value={templateTitle} inline /> · <PedagogicalMathProse value={current.subquestionTitle} inline />
            </h2>
          </div>
          <div className="analytics-projector-controls">
            {hasQuestionMaterial && (
              <button
                type="button"
                className={`desktop-secondary-action ${compareOriginalQuestion ? "is-toggled" : ""}`}
                onClick={() => setCompareOriginalQuestion((v) => !v)}
              >
                <Columns2 size={14} />
                {compareOriginalQuestion ? "隐藏原题栏" : "同屏对照原题"}
              </button>
            )}
            {canToggleZoom && (
              <button
                type="button"
                className="desktop-secondary-action"
                onClick={() => setShowFullSheet((v) => !v)}
              >
                <Layers size={14} />
                {showFullSheet ? "切回手写局部放大" : "查看整卷上下文"}
              </button>
            )}
            <span className="analytics-projector-counter">
              {index + 1} / {items.length}
            </span>
            <button
              type="button"
              className="desktop-secondary-action"
              onClick={() => setIndex((i) => (i > 0 ? i - 1 : items.length - 1))}
              title="上一例（快捷键 ←）"
            >
              <ChevronLeft size={15} />
              上一例
            </button>
            <button
              type="button"
              className="desktop-secondary-action"
              onClick={() => setIndex((i) => (i < items.length - 1 ? i + 1 : 0))}
              title="下一例（快捷键 →）"
            >
              下一例
              <ChevronRight size={15} />
            </button>
            <button type="button" className="analytics-projector-close" onClick={onClose} title="退出投屏（Esc）">
              <X size={16} />
              退出投屏
            </button>
          </div>
        </header>

        <div className={`analytics-projector-body ${compareOriginalQuestion ? "with-question-col" : ""}`}>
          {compareOriginalQuestion && materials && (
            <section className="analytics-projector-question-pane">
              <div className="pane-head">原题题干与本问标答参照</div>
              {current.referenceText && (
                <div className="proj-ref-banner">
                  <span>本问标准结果：</span>
                  <strong><PedagogicalMathProse value={current.referenceText} preferFormulaWhenPure /></strong>
                </div>
              )}
              {preferOriginalImageFirst ? (
                <>
                  <div className="proj-question-img-stack">
                    {materials.questionImages.map((img) => (
                      <img key={img.id} src={img.url} alt="原题装置与图像" className="proj-question-img primary" />
                    ))}
                  </div>
                  {materials.questionText.trim() && (
                    <details className="proj-ocr-details">
                      <summary>
                        <span>查看识别文字版题干</span>
                        <ChevronDown size={13} />
                      </summary>
                      <div className="proj-question-text">
                        <PedagogicalMathProse value={materials.questionText} />
                      </div>
                    </details>
                  )}
                </>
              ) : (
                <>
                  {materials.questionText.trim() && (
                    <div className="proj-question-text">
                      <PedagogicalMathProse value={materials.questionText} />
                    </div>
                  )}
                  {materials.questionImages.map((img) => (
                    <img key={img.id} src={img.url} alt="原题图" className="proj-question-img" />
                  ))}
                </>
              )}
            </section>
          )}

          <div className="analytics-projector-canvas">
            <div className="analytics-projector-image-frame">
              <OpticalRegionImage
                sample={current.sample}
                forceFullSheet={showFullSheet}
                variant="projector"
              />
            </div>
            <footer className="analytics-projector-privacy">
              <span>课堂隐私脱敏保护中 · {current.sample.anonymousCode}</span>
              <span>本问得分：{current.sample.subquestionScore} / {current.sample.subquestionMaxScore} 分（本题总分 {current.sample.totalScore}/{current.sample.totalMaxScore}）</span>
            </footer>
          </div>

          <aside className="analytics-projector-inspector">
            <div className="analytics-projector-card">
              <span>错点归属与共性覆盖面</span>
              <strong><PedagogicalMathProse value={current.groupLabel} inline /></strong>
              <small><PedagogicalMathProse value={current.subtitle} inline /></small>
            </div>
            {(current.referenceAnswers?.length || current.referenceText) && !compareOriginalQuestion && (
              <div className="analytics-projector-card ref">
                <span>本问参考标准答案</span>
                <div className="analytics-projector-ref-latex">
                  {current.referenceAnswers && current.referenceAnswers.length > 1 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {current.referenceAnswers.map((ans, aIdx) => (
                        <div key={`${aIdx}-${ans}`} style={{ display: "flex", alignItems: "baseline", gap: "6px", flexWrap: "wrap" }}>
                          <small style={{ opacity: 0.72, fontWeight: 600 }}>答案 {aIdx + 1}：</small>
                          <PedagogicalMathProse value={ans} preferFormulaWhenPure inline />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <PedagogicalMathProse
                      value={current.referenceAnswers?.[0] || current.referenceText}
                      preferFormulaWhenPure
                    />
                  )}
                </div>
              </div>
            )}
            <div className="analytics-projector-card formula">
              <span>卷面典型写法</span>
              <div className="analytics-projector-latex">
                {renderHeadlineExpression(current.headlineLatex)}
              </div>
            </div>
            {current.kind === "wrong" ? (
              <>
                {current.whyWrong && (
                  <div className="analytics-projector-card">
                    <span>学生错因剖析</span>
                    <p><PedagogicalMathProse value={current.whyWrong} /></p>
                  </div>
                )}
                {current.howToLeadBack && (
                  <div className="analytics-projector-card bridge">
                    <span>课堂追问与思路引回</span>
                    <p><PedagogicalMathProse value={current.howToLeadBack} /></p>
                  </div>
                )}
              </>
            ) : (
              <div className="analytics-projector-card bridge">
                <span>课堂正例示范看点</span>
                <p>
                  {current.sample.isAlternativeMethod
                    ? "该生采用了等价物理建模路径并准确求得结果，适合投屏拓展一题多解视野。"
                    : "物理方程书写层次清晰、符号与精度符合规范，适合作为本问标准板书参照。"}
                </p>
              </div>
            )}
            <div className="analytics-projector-deck-strip">
              <span>快速切换投屏切片（键盘 ← / → 键）</span>
              <div className="analytics-projector-pills">
                {items.map((item, idx) => (
                  <button
                    key={`${item.sample.recordId}-${item.subquestionTitle}-${idx}`}
                    type="button"
                    className={`${idx === index ? "active" : ""} ${item.kind}`}
                    title={`${buildReadableFallbackText(item.subquestionTitle)} · ${buildReadableFallbackText(item.groupLabel)}（${item.sample.anonymousCode}）`}
                    onClick={() => setIndex(idx)}
                  >
                    <PedagogicalMathProse value={item.pillLabel} inline />
                  </button>
                ))}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

export function VariantQuizProjectorModal({
  templateTitle,
  exercises,
  onClose
}: {
  templateTitle: string;
  exercises: CohortAnalyticsL2Briefing["variantExercises"];
  onClose: () => void;
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [presetSeconds, setPresetSeconds] = useState(300);
  const [secondsLeft, setSecondsLeft] = useState(300);
  const [running, setRunning] = useState(false);
  const answerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRevealed(false);
  }, [activeIdx]);

  useEffect(() => {
    if (!revealed) return;
    const raf = window.requestAnimationFrame(() => {
      answerRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [revealed]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (running && secondsLeft <= 0) {
      setRunning(false);
    }
  }, [running, secondsLeft]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const selectPreset = (sec: number) => {
    setRunning(false);
    setPresetSeconds(sec);
    setSecondsLeft(sec);
  };

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const secs = String(secondsLeft % 60).padStart(2, "0");
  const current = exercises[activeIdx];
  if (!current) return null;

  return (
    <div className="analytics-projector-backdrop" role="dialog" aria-modal="true" aria-label="课堂靶向变式限时测验投屏">
      <div className="analytics-projector-shell quiz-mode">
        <header className="analytics-projector-header">
          <div className="analytics-projector-title">
            <span className="analytics-projector-badge exemplar">
              <Timer size={14} />
              课堂当堂限时巩固测验
            </span>
            <h2><PedagogicalMathProse value={templateTitle} inline /></h2>
          </div>

          <div className="analytics-quiz-timer-bar">
            <div className="presets">
              {[180, 300, 480].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={presetSeconds === sec ? "active" : ""}
                  onClick={() => selectPreset(sec)}
                >
                  {sec / 60}分钟
                </button>
              ))}
            </div>
            <strong className={`clock-readout ${secondsLeft <= 30 && secondsLeft > 0 ? "urgent" : ""} ${secondsLeft === 0 ? "done" : ""}`}>
              {mins}:{secs}
            </strong>
            <button
              type="button"
              className="desktop-save-button"
              onClick={() => setRunning((r) => !r)}
            >
              {running ? <Pause size={14} /> : <Play size={14} />}
              {running ? "暂停计时" : "开始计时"}
            </button>
            <button
              type="button"
              className="desktop-secondary-action"
              onClick={() => { setRunning(false); setSecondsLeft(presetSeconds); }}
              title="重置倒计时"
            >
              <RotateCcw size={14} />
            </button>
          </div>

          <div className="analytics-projector-controls">
            {exercises.map((_, i) => (
              <button
                key={i}
                type="button"
                className={`desktop-secondary-action ${i === activeIdx ? "is-toggled" : ""}`}
                onClick={() => setActiveIdx(i)}
              >
                变式题 {i + 1}
              </button>
            ))}
            <button type="button" className="analytics-projector-close" onClick={onClose}>
              <X size={16} />
              退出当堂测
            </button>
          </div>
        </header>

        <div className="analytics-quiz-stage">
          <div className="analytics-quiz-card">
            <div className="quiz-eyebrow">
              <span>靶向变式 {activeIdx + 1} / {exercises.length}</span>
              <strong><PedagogicalMathProse value={current.title} inline /></strong>
              <em>针对本班薄弱点：<PedagogicalMathProse value={current.targetedWeakness} inline /></em>
            </div>
            <div className="quiz-problem-large">
              <PedagogicalMathProse value={current.problemStatementLatex} />
            </div>

            <div className="quiz-reveal-bar">
              <button
                type="button"
                className={revealed ? "desktop-secondary-action" : "desktop-save-button"}
                onClick={() => setRevealed((v) => !v)}
              >
                {revealed ? <EyeOff size={15} /> : <Eye size={15} />}
                {revealed ? "隐藏答案与解析" : "当堂揭晓标准答案与解析"}
              </button>
            </div>

            {revealed && (
              <div ref={answerRef} className="quiz-answer-large">
                <div className="ans-col">
                  <span>标准参考答案</span>
                  <div><PedagogicalMathProse value={current.referenceAnswerLatex} preferFormulaWhenPure /></div>
                </div>
                <div className="ana-col">
                  <span>关键物理建模与防坑要点</span>
                  <div><PedagogicalMathProse value={current.keyAnalysisLatex} /></div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
