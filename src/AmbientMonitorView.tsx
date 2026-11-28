import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  LoaderCircle,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Square,
  XCircle
} from "lucide-react";
import type { PluginStatus } from "../shared/electron";
import { MathText } from "./Formula";
import type {
  ActiveOperation,
  LiveModelStreamTelemetry,
  SystemLogEntry
} from "../shared/types";
import {
  formatClockTime,
  formatDurationCompact,
  formatTokenCount,
  type FoldedSpan,
  type ObservatoryMetrics,
  type TraceGroup
} from "./logsObservatoryModel";
import {
  AmbientChoreographyQueue,
  buildAmbientWorldSnapshot,
  formatLiveStreamPhaseLabel,
  type AmbientViewId
} from "./ambient/ambientWorldModel";
import {
  createInitialOpticalKinematics,
  renderOpticalBenchDynamic,
  renderOpticalBenchStatic,
  stepOpticalBenchKinematics,
  type InteractiveHitRegion,
  type OpticalBenchKinematics
} from "./ambient/opticalBenchRenderer";
import {
  renderVerdictMatrixDynamic,
  renderVerdictMatrixStatic
} from "./ambient/verdictMatrixRenderer";
import {
  renderMetrologyStripDynamic,
  renderMetrologyStripStatic
} from "./ambient/metrologyStripRenderer";

export type AmbientScene = AmbientViewId;

interface AmbientMonitorViewProps {
  traces: TraceGroup[];
  foldedStream: FoldedSpan[];
  metrics: ObservatoryMetrics;
  activeOperations: ActiveOperation[];
  liveModelStreams?: LiveModelStreamTelemetry[];
  pluginStatus?: PluginStatus;
  browserConnected?: boolean;
  liveStreamConnected?: boolean;
  autoRefresh?: boolean;
  onToggleAutoRefresh?: () => void;
  onReload?: () => void;
  fullViewport?: boolean;
  stoppingId: string | null;
  onForceStop: (operationId: string, label: string, scope: SystemLogEntry["scope"]) => void;
  onInspectTrace: (operationId: string) => void;
}

const VIEW_TABS: Array<{ id: AmbientViewId; label: string; en: string }> = [
  { id: "optical-bench", label: "光学审验台", en: "Bench" },
  { id: "verdict-matrix", label: "评卷标尺矩阵", en: "Matrix" },
  { id: "metrology-strip", label: "时序计量纸带", en: "Strip" }
];

function isSystemReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true") {
    return true;
  }
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    return true;
  }
  return false;
}

export function AmbientMonitorView({
  traces,
  foldedStream,
  metrics,
  activeOperations,
  liveModelStreams = [],
  pluginStatus,
  browserConnected = false,
  liveStreamConnected = false,
  autoRefresh = true,
  onToggleAutoRefresh,
  onReload,
  fullViewport = false,
  stoppingId,
  onForceStop,
  onInspectTrace
}: AmbientMonitorViewProps) {
  const [view, setView] = useState<AmbientViewId>("optical-bench");
  const [motionEnabled, setMotionEnabled] = useState<boolean>(() => !isSystemReducedMotion());
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 1280, h: 560 });
  const [hoveredHit, setHoveredHit] = useState<InteractiveHitRegion | null>(null);

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dynamicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipPosRef = useRef<{ x: number; y: number }>({ x: 12, y: 54 });
  const hitRegionsRef = useRef<InteractiveHitRegion[]>([]);
  const hoveredHitIdRef = useRef<string | null>(null);

  const world = useMemo(
    () =>
      buildAmbientWorldSnapshot({
        traces,
        foldedStream,
        metrics,
        activeOperations,
        liveModelStreams,
        pluginStatus,
        browserConnected,
        liveStreamConnected
      }),
    [traces, foldedStream, metrics, activeOperations, liveModelStreams, pluginStatus, browserConnected, liveStreamConnected]
  );

  const worldRef = useRef(world);
  worldRef.current = world;
  const viewRef = useRef(view);
  viewRef.current = view;
  const motionEnabledRef = useRef(motionEnabled);
  motionEnabledRef.current = motionEnabled;
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;

  const choreographyRef = useRef<AmbientChoreographyQueue | null>(null);
  if (!choreographyRef.current) {
    choreographyRef.current = new AmbientChoreographyQueue(260, 48);
  }
  const kinematicsRef = useRef<OpticalBenchKinematics | null>(null);
  if (!kinematicsRef.current) {
    kinematicsRef.current = createInitialOpticalKinematics(world);
  }

  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  // Dynamically fill BOTH full width and full available height of the viewport
  useEffect(() => {
    const el = stageWrapRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(640, Math.round(rect.width));
      const nextH = fullViewport
        ? Math.max(360, Math.round(rect.height))
        : nextW < 820
          ? 420
          : 480;
      setStageSize((prev) => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));
    };
    updateSize();
    window.addEventListener("resize", updateSize);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", updateSize);
    }
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, [fullViewport]);

  // Layer 1: Redraw offscreen-cached static precision hardware ONLY when size or view changes
  useLayoutEffect(() => {
    const canvas = staticCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    canvas.width = Math.round(stageSize.w * dpr);
    canvas.height = Math.round(stageSize.h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (view === "optical-bench") {
      renderOpticalBenchStatic(ctx, stageSize.w, stageSize.h);
    } else if (view === "verdict-matrix") {
      renderVerdictMatrixStatic(ctx, stageSize.w, stageSize.h);
    } else {
      renderMetrologyStripStatic(ctx, stageSize.w, stageSize.h);
    }
  }, [stageSize.w, stageSize.h, view]);

  const drawDynamicFrame = useCallback((nowMs: number, dtSec: number): boolean => {
    const canvas = dynamicCanvasRef.current;
    if (!canvas) return false;
    const { w, h } = stageSizeRef.current;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const curWorld = worldRef.current;
    const curView = viewRef.current;
    const allowMotion = motionEnabledRef.current;
    const queue = choreographyRef.current!;
    if (!allowMotion) {
      queue.drainSilent();
    } else {
      queue.tick(nowMs);
    }
    const beat = queue.currentBeat;

    if (curView === "optical-bench") {
      const kin = kinematicsRef.current!;
      const stillMoving = stepOpticalBenchKinematics(
        kin,
        curWorld,
        beat,
        dtSec,
        w,
        h,
        allowMotion
      );
      hitRegionsRef.current = renderOpticalBenchDynamic(
        ctx,
        w,
        h,
        curWorld,
        kin,
        beat,
        queue.backlogCount
      );
      return allowMotion && (stillMoving || queue.hasPendingMotion());
    }

    if (curView === "verdict-matrix") {
      hitRegionsRef.current = renderVerdictMatrixDynamic(
        ctx,
        w,
        h,
        curWorld,
        hoveredHitIdRef.current
      );
      return false;
    }

    hitRegionsRef.current = renderMetrologyStripDynamic(
      ctx,
      w,
      h,
      curWorld,
      hoveredHitIdRef.current
    );
    return false;
  }, []);

  const wakeRenderer = useCallback(() => {
    if (rafIdRef.current !== null) return;
    lastFrameTimeRef.current = performance.now();
    const loop = (now: number) => {
      const dtSec = (now - lastFrameTimeRef.current) / 1000;
      lastFrameTimeRef.current = now;
      const keepGoing = drawDynamicFrame(now, dtSec);
      if (keepGoing) {
        rafIdRef.current = window.requestAnimationFrame(loop);
      } else {
        rafIdRef.current = null;
      }
    };
    rafIdRef.current = window.requestAnimationFrame(loop);
  }, [drawDynamicFrame]);

  useEffect(() => {
    const queue = choreographyRef.current!;
    queue.ingest(foldedStream, performance.now());
    const keepGoing = drawDynamicFrame(performance.now(), 0.016);
    if (keepGoing && motionEnabled) {
      wakeRenderer();
    }
  }, [foldedStream, world, view, motionEnabled, stageSize.w, stageSize.h, drawDynamicFrame, wakeRenderer]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const applyTooltipTransform = useCallback((rawX: number, rawY: number) => {
    const { w, h } = stageSizeRef.current;
    const tx = Math.min(w - 252, Math.max(12, rawX + 14));
    const ty = Math.min(h - 76, Math.max(54, rawY - 12));
    tooltipPosRef.current = { x: tx, y: ty };
    if (tooltipRef.current) {
      tooltipRef.current.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    }
  }, []);

  useLayoutEffect(() => {
    if (!hoveredHit || !tooltipRef.current) return;
    const { x, y } = tooltipPosRef.current;
    tooltipRef.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }, [hoveredHit]);

  const handleCanvasPointerMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = hitRegionsRef.current.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    const nextId = hit?.id ?? null;
    if (hit) {
      applyTooltipTransform(x, y);
    }
    if (hoveredHitIdRef.current !== nextId) {
      hoveredHitIdRef.current = nextId;
      drawDynamicFrame(performance.now(), 0.016);
      setHoveredHit(hit ?? null);
    }
  };

  const handleCanvasPointerLeave = () => {
    if (hoveredHitIdRef.current !== null) {
      hoveredHitIdRef.current = null;
      drawDynamicFrame(performance.now(), 0.016);
      setHoveredHit(null);
    }
  };

  const handleCanvasClick = () => {
    if (hoveredHit?.operationId) {
      onInspectTrace(hoveredHit.operationId);
    }
  };

  const recentEvents = foldedStream.slice(0, 4);
  const sparkBuckets = metrics.histogram.slice(-16);
  const maxSpark = Math.max(1, ...sparkBuckets.map((b) => b.total));
  const activeLiveStreams = world.liveModelStreams;
  const leadLiveStream = activeLiveStreams[0];
  const isLiveBusy = activeOperations.length > 0 || activeLiveStreams.length > 0;
  const livePhaseLabel = leadLiveStream ? formatLiveStreamPhaseLabel(leadLiveStream.phase) : "";
  const liveSpeedSummary = leadLiveStream
    ? [
        leadLiveStream.model,
        activeLiveStreams.length > 1 ? `并发 ${activeLiveStreams.length} 路` : null,
        world.liveTtfbMs !== undefined ? `首包 ${world.liveTtfbMs}ms` : null,
        `思 ${world.liveReasoningChars} / 出 ${world.liveOutputChars} 字`,
        world.liveCharsPerSec > 0 ? `${world.liveCharsPerSec} 字/秒` : null
      ]
        .filter(Boolean)
        .join(" · ")
    : world.historicalAvgTokPerSec > 0
      ? `待命归零 · 历史均速 ${world.historicalAvgTokPerSec.toFixed(1)} tok/s · 总计 ${formatTokenCount(metrics.tokens.total)}`
      : `待命归零 · 总计 ${formatTokenCount(metrics.tokens.total)} · 思考占比 ${metrics.tokens.reasoningRatio}%`;

  return (
    <div className={`amb-root ${fullViewport ? "amb-full-viewport" : ""}`}>
      {/* Full-Bleed Precision Metrology Layered Canvas Stage */}
      <section className="amb-canvas-shell" aria-label="衡准精密光学计量画布">
        {/* Top-Center Floating Frosted View Switcher */}
        <div className="amb-floating-bar">
          <div className="amb-scene-pills" role="tablist" aria-label="切换精密计量视图">
            {VIEW_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={view === tab.id}
                className={view === tab.id ? "active" : ""}
                onClick={() => {
                  setHoveredHit(null);
                  hoveredHitIdRef.current = null;
                  setView(tab.id);
                }}
              >
                <span>{tab.label}</span>
                <small>{tab.en}</small>
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`amb-motion-btn ${motionEnabled ? "active" : ""}`}
            onClick={() => setMotionEnabled((v) => !v)}
            title="切换阻尼运动与事件粒子（静止时始终 0 帧休眠）"
          >
            {motionEnabled ? <Pause size={11} /> : <Play size={11} />}
            <span>{motionEnabled ? "响应中" : "静谧"}</span>
          </button>
        </div>

        {/* Top-Right Floating Live Control Cluster (when in standalone full-viewport mode) */}
        {fullViewport && (
          <div className="amb-floating-actions">
            <span className={`amb-live-pill ${isLiveBusy ? "running" : "idle"}`}>
              <i />
              {leadLiveStream
                ? `${livePhaseLabel}${activeLiveStreams.length > 1 ? ` ×${activeLiveStreams.length}` : ""}`
                : activeOperations.length > 0
                  ? `运行中 ${activeOperations.length}`
                  : "待命"}
            </span>
            {onToggleAutoRefresh && (
              <button
                type="button"
                className={`amb-action-btn ${autoRefresh ? "active" : ""}`}
                onClick={onToggleAutoRefresh}
                title="切换实时流自动更新"
              >
                <RefreshCw size={12} />
                <span>实时</span>
              </button>
            )}
            {onReload && (
              <button type="button" className="amb-action-btn icon-only" onClick={onReload} title="立即同步日志快照">
                <RefreshCw size={12} />
              </button>
            )}
          </div>
        )}

        <div
          ref={stageWrapRef}
          className="amb-stage-canvas-wrap"
          style={fullViewport ? undefined : { height: `${stageSize.h}px` }}
        >
          <canvas
            ref={staticCanvasRef}
            className="amb-canvas-layer amb-canvas-static"
            style={{ width: "100%", height: "100%" }}
            aria-hidden="true"
          />
          <canvas
            ref={dynamicCanvasRef}
            className={`amb-canvas-layer amb-canvas-dynamic ${hoveredHit?.operationId ? "is-clickable" : ""}`}
            style={{ width: "100%", height: "100%" }}
            role="img"
            aria-label={
              view === "optical-bench"
                ? "衡准光学审验台实时监控画布"
                : view === "verdict-matrix"
                  ? "衡准评卷标尺矩阵画布"
                  : "衡准三轨时序计量纸带画布"
            }
            onMouseMove={handleCanvasPointerMove}
            onMouseLeave={handleCanvasPointerLeave}
            onClick={handleCanvasClick}
          />

          {hoveredHit && (
            <div
              ref={tooltipRef}
              className="amb-canvas-tooltip"
              style={{
                left: 0,
                top: 0,
                transform: `translate3d(${tooltipPosRef.current.x}px, ${tooltipPosRef.current.y}px, 0)`
              }}
            >
              <strong><MathText value={hoveredHit.tooltipTitle} detectUnwrappedLatex /></strong>
              <span><MathText value={hoveredHit.tooltipBody} detectUnwrappedLatex /></span>
            </div>
          )}
        </div>
      </section>

      {/* Bottom Precision Telemetry Dock (100% Real Data) */}
      <section className="amb-dock-shell" aria-label="引擎真实遥测底栏">
        <div className="amb-dock-ribbon">
          <span className="amb-dock-brand">
            <Radio size={11} className={liveStreamConnected ? "amb-sse-ok" : "amb-sse-idle"} />
            <span>HENGZHUN METROLOGY</span>
            <em>{liveStreamConnected ? "SSE 实时直连" : "快照同步"}</em>
          </span>
          <div className="amb-dock-counters">
            <span>链路 <b>{world.counters.traces}</b></span>
            <span>结卷 <b>{world.counters.gradingCompleted}</b></span>
            <span>模型 <b>{world.counters.modelCalls}</b></span>
            <span>仲裁 <b>{world.counters.arbiterCount}</b></span>
            <span>折叠 <b>{world.counters.collapsedNoise}</b></span>
            <span>思考 <b>{formatTokenCount(world.counters.reasoningTokens)}</b></span>
            <span>输出 <b>{formatTokenCount(world.counters.completionTokens)}</b></span>
          </div>
        </div>

        <div className="amb-dock-grid">
          {/* Card 1: Real-Time Event Feed */}
          <article className="amb-dock-card">
            <header>
              <span>· 实时事件流</span>
              {world.pageKeyLabel && <small>{world.pageKeyLabel.slice(-8)}</small>}
            </header>
            {recentEvents.length > 0 ? (
              <ul className="amb-mini-feed">
                {recentEvents.map((span) => (
                  <li key={span.id}>
                    <button type="button" onClick={() => onInspectTrace(span.operationId)}>
                      <i className={`lv-${span.level}`} />
                      <time>{formatClockTime(span.endMs)}</time>
                      <span>{span.friendlyStep}</span>
                      {span.repeatCount > 1 && <em>×{span.repeatCount}</em>}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="amb-dock-empty">静待真实事件流入</p>
            )}
          </article>

          {/* Card 2: Real Event Pulse Rate Histogram */}
          <article className="amb-dock-card">
            <header>
              <span>· 脉冲率 / 时段</span>
              <small>{metrics.totalRawEntries} 条</small>
            </header>
            <div className="amb-mini-spark">
              {sparkBuckets.length > 0 ? (
                sparkBuckets.map((b) => {
                  const pct = b.total > 0 ? Math.max(12, Math.round((b.total / maxSpark) * 100)) : 6;
                  const tone = b.error > 0 ? "err" : b.warning > 0 ? "warn" : b.success > 0 ? "ok" : "info";
                  return (
                    <span
                      key={b.index}
                      className={`amb-spark-bar ${tone}`}
                      style={{ height: `${pct}%` }}
                      title={`${b.fullRangeLabel} · ${b.total} 条`}
                    />
                  );
                })
              ) : (
                <p className="amb-dock-empty">暂无脉冲记录</p>
              )}
            </div>
          </article>

          {/* Card 3: Real Model Throughput & Live Stream Telemetry */}
          <article className={`amb-dock-card amb-token-speed-card ${leadLiveStream ? "is-streaming" : "is-idle"}`}>
            <header>
              <span>· 模型与 Token 流速</span>
              <small className={leadLiveStream ? `amb-phase-chip phase-${leadLiveStream.phase}` : ""}>
                {leadLiveStream
                  ? `${livePhaseLabel}${activeLiveStreams.length > 1 ? ` ×${activeLiveStreams.length}` : ""}`
                  : metrics.modelCalls.p50Ms > 0
                    ? `P50 ${formatDurationCompact(metrics.modelCalls.p50Ms)}`
                    : "待命"}
              </small>
            </header>
            <div className="amb-speed-readout">
              <strong className={leadLiveStream ? "is-live" : "is-zero"}>
                {world.currentTokPerSec.toFixed(1)} <em>tok/s</em>
              </strong>
              <small title={liveSpeedSummary}>
                {liveSpeedSummary}
              </small>
            </div>
          </article>

          {/* Card 4: Active Operations & Real Plugin Phase */}
          <article className="amb-dock-card">
            <header>
              <span>· 后台任务与网页相位</span>
              <small>{world.phaseLabel}</small>
            </header>
            {activeOperations.length > 0 ? (
              <div className="amb-bg-ops">
                {activeOperations.slice(0, 2).map((op) => (
                  <div key={op.id} className="amb-bg-op-row">
                    <LoaderCircle className="spin" size={13} />
                    <span><MathText value={op.label} detectUnwrappedLatex /></span>
                    {op.cancellable && (
                      <button
                        type="button"
                        disabled={stoppingId !== null}
                        onClick={() => onForceStop(op.id, op.label, op.scope)}
                        title="安全停止"
                      >
                        <Square size={10} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="amb-dock-idle-row">
                {metrics.modelCalls.failedCount > 0 ? (
                  <>
                    <XCircle size={13} className="warn" />
                    <span>空闲 · 历史含 {metrics.modelCalls.failedCount} 次调用异常</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={13} className="ok" />
                    <span>{world.adapterLabel} · 静止零帧待命</span>
                  </>
                )}
              </div>
            )}
          </article>
        </div>
      </section>
    </div>
  );
}
