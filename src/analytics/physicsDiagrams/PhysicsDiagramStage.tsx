import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, EyeOff, Maximize2, Pause, Play, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import {
  getPhysicsDiagramTemplate,
  matchPhysicsDiagramTemplate,
  PHYSICS_DIAGRAM_TEMPLATES
} from "./registry";
import {
  clampNumber,
  getDefaultParams,
  type PhysicsDiagramId,
  type PhysicsParamSpec,
  type PhysicsPreset
} from "./types";
import { PedagogicalMathProse } from "../PedagogicalMathProse";
import "./physicsDiagrams.css";

const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;
const LOGICAL_WIDTH = 920;
const LOGICAL_HEIGHT = 460;

function detectReduceMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true") {
    return true;
  }
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    return true;
  }
  return false;
}

function formatParamValue(spec: PhysicsParamSpec, value: number): string {
  const dec = spec.decimals ?? (spec.step < 0.1 ? 2 : spec.step < 1 ? 1 : 0);
  return `${value.toFixed(dec)}${spec.unit ? ` ${spec.unit}` : ""}`;
}

export interface PhysicsDiagramStageProps {
  /** Optional question metadata used to auto-recommend the matching physics template */
  questionContext?: {
    title?: string;
    questionText?: string;
    rubricText?: string;
    preferredId?: PhysicsDiagramId;
  };
  /** Controlled or initial template id */
  initialTemplateId?: PhysicsDiagramId;
  /** Render inside modal without outer card margin */
  inModal?: boolean;
  /** Callback to open centered classroom projection modal */
  onOpenModal?: (activeTemplateId: PhysicsDiagramId) => void;
}

export function PhysicsDiagramStage({
  questionContext,
  initialTemplateId,
  inModal = false,
  onOpenModal
}: PhysicsDiagramStageProps) {
  const autoMatch = useMemo(
    () => matchPhysicsDiagramTemplate({
      title: questionContext?.title,
      questionText: questionContext?.questionText,
      rubricText: questionContext?.rubricText,
      preferredId: initialTemplateId ?? questionContext?.preferredId
    }),
    [questionContext?.title, questionContext?.questionText, questionContext?.rubricText, questionContext?.preferredId, initialTemplateId]
  );

  const [activeId, setActiveId] = useState<PhysicsDiagramId>(initialTemplateId ?? autoMatch.templateId);
  const [paramsByTemplate, setParamsByTemplate] = useState<Record<string, Record<string, number>>>({});
  const [playing, setPlaying] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1);
  const [showVectors, setShowVectors] = useState(true);
  const [reduceMotion, setReduceMotion] = useState<boolean>(() => detectReduceMotion());

  const template = useMemo(() => getPhysicsDiagramTemplate(activeId), [activeId]);
  const currentParams = useMemo(
    () => paramsByTemplate[activeId] ?? getDefaultParams(template.params),
    [paramsByTemplate, activeId, template.params]
  );

  const sim = useMemo(() => template.solve(currentParams), [template, currentParams]);
  const [time, setTime] = useState<number>(() => sim.totalTime * template.defaultFocusRatio);
  const timeRef = useRef(time);
  timeRef.current = time;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [renderTick, setRenderTick] = useState(0);

  // Sync reduceMotion changes (including document.documentElement.dataset.reduceMotion mutations)
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const sync = () => {
      const reduced = detectReduceMotion();
      setReduceMotion(reduced);
      if (reduced) setPlaying(false);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-reduce-motion"] });
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    mq?.addEventListener?.("change", sync);
    return () => {
      observer.disconnect();
      mq?.removeEventListener?.("change", sync);
    };
  }, []);

  // Clamp time safely whenever totalTime changes due to slider / preset update
  useEffect(() => {
    setTime((prev) => clampNumber(prev, 0, sim.totalTime));
  }, [sim.totalTime]);

  // ResizeObserver for crisp HiDPI rendering
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !stageRef.current) return;
    const ro = new ResizeObserver(() => setRenderTick((v) => v + 1));
    ro.observe(stageRef.current);
    return () => ro.disconnect();
  }, []);

  // Playback loop (respects playback speed & clamps cleanly at end)
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let lastTs = performance.now();

    const step = (now: number) => {
      const elapsedSec = Math.min(now - lastTs, 60) / 1000;
      lastTs = now;
      // Scale animation wall-clock gently so microsecond magnetic simulations play smoothly over ~3.2s
      const naturalDurationSec = clampNumber(sim.totalTime, 2.2, 6.0);
      const timeScale = (sim.totalTime / naturalDurationSec) * speedMultiplier;
      const next = Math.min(sim.totalTime, timeRef.current + elapsedSec * timeScale);
      timeRef.current = next;
      setTime(next);
      if (next >= sim.totalTime - 1e-6) {
        setPlaying(false);
        return;
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, sim.totalTime, speedMultiplier]);

  const safeTime = clampNumber(time, 0, sim.totalTime);
  const readouts = useMemo(() => sim.readoutsAt(safeTime), [sim, safeTime]);
  const phase = useMemo(() => sim.phaseAt(safeTime), [sim, safeTime]);

  // Draw HiDPI canvas frame
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = clampNumber(window.devicePixelRatio || 1, 1, 3);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || LOGICAL_WIDTH));
    const cssH = Math.max(160, Math.round(cssW / 2));
    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    ctx.save();
    ctx.setTransform(backingW / LOGICAL_WIDTH, 0, 0, backingH / LOGICAL_HEIGHT, 0, 0);
    template.render(ctx, LOGICAL_WIDTH, LOGICAL_HEIGHT, sim, currentParams, safeTime, {
      reduceMotion,
      showVectors,
      dpr
    });
    ctx.restore();
  }, [template, sim, currentParams, safeTime, reduceMotion, showVectors, renderTick]);

  const handleSelectTemplate = (nextId: PhysicsDiagramId) => {
    if (nextId === activeId) return;
    const nextTpl = getPhysicsDiagramTemplate(nextId);
    const nextParams = paramsByTemplate[nextId] ?? getDefaultParams(nextTpl.params);
    const nextSim = nextTpl.solve(nextParams);
    setPlaying(false);
    setActiveId(nextId);
    const focusT = nextSim.totalTime * nextTpl.defaultFocusRatio;
    timeRef.current = focusT;
    setTime(focusT);
  };

  const handleParamChange = (key: string, nextVal: number) => {
    if (!Number.isFinite(nextVal)) return;
    const spec = template.params.find((item) => item.key === key);
    const safeVal = spec ? clampNumber(nextVal, spec.min, spec.max) : nextVal;
    setPlaying(false);
    setParamsByTemplate((prev) => {
      const base = prev[activeId] ?? getDefaultParams(template.params);
      return {
        ...prev,
        [activeId]: { ...base, [key]: safeVal }
      };
    });
  };

  const handleApplyPreset = (preset: PhysicsPreset) => {
    setPlaying(false);
    const merged = { ...getDefaultParams(template.params), ...preset.values };
    setParamsByTemplate((prev) => ({ ...prev, [activeId]: merged }));
    const nextSim = template.solve(merged);
    const ratio = preset.focusTimeRatio ?? template.defaultFocusRatio;
    const focusT = clampNumber(nextSim.totalTime * ratio, 0, nextSim.totalTime);
    timeRef.current = focusT;
    setTime(focusT);
  };

  const handleResetParams = () => {
    setPlaying(false);
    const defaults = getDefaultParams(template.params);
    setParamsByTemplate((prev) => ({ ...prev, [activeId]: defaults }));
    const nextSim = template.solve(defaults);
    const focusT = nextSim.totalTime * template.defaultFocusRatio;
    timeRef.current = focusT;
    setTime(focusT);
  };

  const isPresetActive = (preset: PhysicsPreset): boolean =>
    Object.entries(preset.values).every(([k, v]) => Math.abs((currentParams[k] ?? 0) - v) < 1e-4);

  const timeUnit = activeId === "magnetic-deflection" ? "μs" : "s";
  const timeDecimals = activeId === "magnetic-deflection" ? 3 : 2;

  return (
    <section
      className={`pds-root ${inModal ? "is-modal-inner" : ""}`}
      data-physics-diagram-stage=""
      data-active-template={activeId}
      aria-label={`物理动态交互示意图：${template.name}`}
    >
      <header className="pds-header">
        <div className="pds-title-group">
          <div className="pds-title-row">
            <h3>物理母题动态仿真台 · {template.name}</h3>
            <span className="pds-category-chip">{template.category}</span>
          </div>
          <p className="pds-match-note">
            {autoMatch.score > 0 && activeId === autoMatch.templateId
              ? `${autoMatch.reason} — ${template.subtitle}`
              : template.subtitle}
          </p>
        </div>

        <div className="pds-header-actions">
          <button
            type="button"
            className="pds-action-btn"
            aria-pressed={showVectors}
            onClick={() => setShowVectors((v) => !v)}
          >
            {showVectors ? <Eye size={14} /> : <EyeOff size={14} />}
            {showVectors ? "隐藏受力/速度矢量" : "显示受力/速度矢量"}
          </button>
          {!inModal && onOpenModal && (
            <button
              type="button"
              className="pds-action-btn is-primary"
              onClick={() => onOpenModal(activeId)}
            >
              <Maximize2 size={14} /> 中央投屏演示
            </button>
          )}
        </div>
      </header>

      <nav className="pds-template-bar" aria-label="切换高频物理母题模板">
        {PHYSICS_DIAGRAM_TEMPLATES.map((tpl) => {
          const active = tpl.id === activeId;
          const recommended = autoMatch.score > 0 && tpl.id === autoMatch.templateId;
          return (
            <button
              key={tpl.id}
              type="button"
              data-template-id={tpl.id}
              aria-pressed={active}
              className={`pds-template-tab ${active ? "is-active" : ""}`}
              onClick={() => handleSelectTemplate(tpl.id)}
            >
              <span>{tpl.shortName}</span>
              {recommended && <span className="pds-rec-dot">推荐</span>}
            </button>
          );
        })}
      </nav>

      <div className="pds-body">
        {/* Phase indicator & core formula */}
        <div className="pds-phase-strip">
          <div className="pds-phase-left">
            <span className={`pds-phase-badge tone-${phase.tone}`}>{phase.phaseLabel}</span>
            <span className="pds-phase-formula"><PedagogicalMathProse value={phase.formula} preferFormulaWhenPure inline /></span>
          </div>
          <div className="pds-phase-left">
            {reduceMotion && (
              <span className="pds-reduce-badge">静态关键帧模式（可点击节点或拖动时间轴）</span>
            )}
            <span className="pds-phase-note"><PedagogicalMathProse value={phase.note} inline /></span>
          </div>
        </div>

        {/* CENTERPIECE: HiDPI Canvas */}
        <div className="pds-canvas-stage" ref={stageRef}>
          <canvas
            ref={canvasRef}
            width={LOGICAL_WIDTH * 2}
            height={LOGICAL_HEIGHT * 2}
            role="img"
            aria-label={`${template.name}动态物理过程示意图，当前时刻 ${safeTime.toFixed(timeDecimals)} ${timeUnit}`}
          />
        </div>

        {/* HERO LIVE TELEMETRY STRIP DIRECTLY BELOW CANVAS */}
        <div className="pds-readout-strip" aria-label="关键物理量实时读数">
          {readouts.map((item) => (
            <div
              key={item.id}
              className={`pds-readout-tile tone-${item.tone ?? "default"} ${item.highlight ? "is-highlight" : ""}`}
            >
              <div className="pds-readout-head">
                <span className="pds-readout-label">{item.label}</span>
                <span className="pds-readout-symbol">
                  {item.symbol}
                  {item.subscript && <sub>{item.subscript}</sub>}
                </span>
              </div>
              <div className="pds-readout-value-row">
                <span className="pds-readout-num">{item.value}</span>
                {item.unit && <span className="pds-readout-unit">{item.unit}</span>}
              </div>
              <div className="pds-readout-detail">{item.detail}</div>
            </div>
          ))}
        </div>

        {/* Transport & Timeline Scrubber */}
        <div className="pds-transport-bar">
          <button
            type="button"
            className="pds-action-btn is-primary"
            onClick={() => {
              if (safeTime >= sim.totalTime - 1e-4) {
                timeRef.current = 0;
                setTime(0);
              }
              setPlaying((p) => !p);
            }}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
            {playing ? "暂停" : "播放"}
          </button>

          <button
            type="button"
            className="pds-action-btn"
            onClick={() => {
              setPlaying(false);
              timeRef.current = 0;
              setTime(0);
            }}
          >
            <RotateCcw size={14} /> 重置
          </button>

          <div className="pds-speed-pills" role="group" aria-label="播放倍速">
            {PLAYBACK_SPEEDS.map((spd) => (
              <button
                key={spd}
                type="button"
                className={`pds-speed-btn ${speedMultiplier === spd ? "is-active" : ""}`}
                aria-pressed={speedMultiplier === spd}
                onClick={() => setSpeedMultiplier(spd)}
              >
                {spd}×
              </button>
            ))}
          </div>

          <label className="pds-scrubber">
            <input
              type="range"
              aria-label="过程时间轴"
              min={0}
              max={sim.totalTime}
              step="any"
              value={safeTime}
              onChange={(event) => {
                setPlaying(false);
                const val = clampNumber(Number(event.target.value), 0, sim.totalTime);
                timeRef.current = val;
                setTime(val);
              }}
            />
            <span className="pds-time-readout">
              t = {safeTime.toFixed(timeDecimals)} / {sim.totalTime.toFixed(timeDecimals)} {timeUnit}
            </span>
          </label>
        </div>

        {/* Landmarks + Teaching Presets */}
        <div className="pds-quick-row">
          <div className="pds-pill-group" role="group" aria-label="跳至关键物理节点">
            <span className="pds-group-label">关键节点：</span>
            {sim.landmarks.map((lm) => {
              const near = Math.abs(safeTime - lm.time) < Math.max(0.03, sim.totalTime * 0.035);
              return (
                <button
                  key={lm.id}
                  type="button"
                  title={lm.description}
                  className={`pds-landmark-btn ${near ? "is-near" : ""}`}
                  onClick={() => {
                    setPlaying(false);
                    timeRef.current = lm.time;
                    setTime(lm.time);
                  }}
                >
                  {lm.label}
                </button>
              );
            })}
          </div>

          <div className="pds-pill-group" role="group" aria-label="典型课堂情境预设">
            <span className="pds-group-label">课堂预设：</span>
            {template.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                title={preset.description}
                className={`pds-preset-btn ${isPresetActive(preset) ? "is-active" : ""}`}
                onClick={() => handleApplyPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Interactive Parameter Sliders */}
        <div className="pds-params-panel">
          <div className="pds-params-head">
            <span>
              <SlidersHorizontal size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              课堂变量探究（拖动实时重算物理轨迹与受力读数）
            </span>
            <button type="button" className="pds-landmark-btn" onClick={handleResetParams}>
              恢复默认参数
            </button>
          </div>
          <div className="pds-params-grid">
            {template.params.map((spec) => {
              const val = currentParams[spec.key] ?? spec.defaultValue;
              return (
                <label key={spec.key} className="pds-param-item">
                  <div className="pds-param-top">
                    <span className="pds-param-label">
                      {spec.label} ({spec.symbol}
                      {spec.subscript && <sub>{spec.subscript}</sub>})
                    </span>
                    <output className="pds-param-val">{formatParamValue(spec, val)}</output>
                  </div>
                  <input
                    type="range"
                    data-param-key={spec.key}
                    min={spec.min}
                    max={spec.max}
                    step={spec.step}
                    value={val}
                    onChange={(event) => handleParamChange(spec.key, Number(event.target.value))}
                  />
                  <div className="pds-param-bounds">
                    <span>{formatParamValue(spec, spec.min)}</span>
                    <span>{formatParamValue(spec, spec.max)}</span>
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

export function PhysicsDiagramModal({
  open,
  initialTemplateId,
  questionContext,
  onClose
}: {
  open: boolean;
  initialTemplateId?: PhysicsDiagramId;
  questionContext?: PhysicsDiagramStageProps["questionContext"];
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="pds-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="中央课堂物理动态演示台"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="pds-modal-dialog">
        <header className="pds-modal-head">
          <h3>物理母题动态交互演示台 · 课堂中央投屏</h3>
          <button type="button" className="pds-action-btn" onClick={onClose}>
            <X size={14} /> 关闭 (Esc)
          </button>
        </header>
        <div className="pds-modal-body">
          <PhysicsDiagramStage
            initialTemplateId={initialTemplateId}
            questionContext={questionContext}
            inModal
          />
        </div>
      </div>
    </div>,
    document.body
  );
}
