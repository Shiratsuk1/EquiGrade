import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Clock,
  Compass,
  Copy,
  Cpu,
  FileCode2,
  Globe2,
  Layers,
  Lightbulb,
  LoaderCircle,
  Network,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  TerminalSquare,
  Timer,
  Wrench,
  X,
  XCircle,
  Zap
} from "lucide-react";
import type { PluginStatus } from "../shared/electron";
import {
  isTerminalModelStreamPhase,
  type ActiveOperation,
  type LiveModelStreamTelemetry,
  type ModelCallLogDetails,
  type SystemLogEntry,
  type SystemLogSnapshot
} from "../shared/types";
import { AmbientMonitorView } from "./AmbientMonitorView";
import { MathText, RichFormulaText } from "./Formula";
import { formatLiveStreamPhaseLabel } from "./ambient/ambientWorldModel";
import {
  extractStructuredModelResult,
  LogDetailsSummary,
  logScopeLabel,
  ModelResultSummary
} from "./logPresentation";
import {
  buildLogsObservatoryModel,
  formatClockTime,
  formatDurationChinese,
  formatDurationCompact,
  formatShortDateTime,
  formatTeacherLogText,
  formatTokenCount,
  type FoldedSpan,
  type HistogramBucket,
  type LogViewMode,
  type ObservatoryMetrics,
  type SiteProbeItem,
  type ThreePhaseTiming,
  type TokenBreakdown,
  type TraceCategory,
  type TraceGroup,
  type TraceStatus
} from "./logsObservatoryModel";
import "./logsObservatory.css";

interface LogsObservatoryProps {
  snapshot: SystemLogSnapshot | null;
  mode: LogViewMode;
  onModeChange: (next: LogViewMode) => void;
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  onReload: () => void;
  onForceStop: (operationId: string, label: string, scope: SystemLogEntry["scope"]) => void;
  stoppingId: string | null;
  loadError?: string;
  stopError?: string;
  browserConnected?: boolean;
  browserUrl?: string;
  pluginStatus?: PluginStatus;
  liveModelStreams?: LiveModelStreamTelemetry[];
  liveStreamConnected?: boolean;
  onOpenAmbientFullscreen?: () => void;
}

type UserFilter = "all" | "attention" | "grading" | "connection";
type EngineerViewLayout = "traces" | "stream";
type EngineerScopeFilter = "all" | SystemLogEntry["scope"];
type InspectorTab = "summary" | "reasoning" | "prompt" | "raw";

function statusLabelChinese(status: TraceStatus): string {
  switch (status) {
    case "running": return "运行中";
    case "completed": return "已完成";
    case "warning": return "有提醒";
    case "stopped": return "已安全中止";
    case "failed": return "需处理";
  }
}

function categoryIcon(category: TraceCategory) {
  switch (category) {
    case "grading": return <Sparkles size={16} />;
    case "analytics": return <BookOpen size={16} />;
    case "rubric": return <Layers size={16} />;
    case "connection": return <Network size={16} />;
    case "site": return <Globe2 size={16} />;
    case "storage": return <FileCode2 size={16} />;
    default: return <Activity size={16} />;
  }
}

function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, 1600);
    }).catch(() => undefined);
  };
  return (
    <button type="button" className="obs-copy-btn" onClick={handleCopy}>
      {copied ? <Check size={12} /> : <Copy size={12} />}
      <span>{copied ? "已复制" : label}</span>
    </button>
  );
}

/* ============================================================================
 * Shared Graphical Micro-Visualizations
 * ========================================================================== */

function HealthRingGauge({
  rate,
  completed,
  warning,
  failed,
  stopped
}: {
  rate: number;
  completed: number;
  warning: number;
  failed: number;
  stopped: number;
}) {
  const radius = 32;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, rate));
  const strokeDashoffset = circumference * (1 - clamped / 100);
  const ringTone = clamped >= 85 ? "healthy" : clamped >= 60 ? "warn" : "danger";

  return (
    <div className={`obs-ring-wrap ${ringTone}`}>
      <svg viewBox="0 0 80 80" className="obs-ring-svg" aria-label={`运行正常率 ${clamped}%`}>
        <circle className="obs-ring-track" cx="40" cy="40" r={radius} />
        <circle
          className="obs-ring-progress"
          cx="40"
          cy="40"
          r={radius}
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          transform="rotate(-90 40 40)"
        />
      </svg>
      <div className="obs-ring-center">
        <strong>{clamped}%</strong>
        <span>正常率</span>
      </div>
      <span className="sr-only">
        完成 {completed}，提醒 {warning}，中止 {stopped}，异常 {failed}
      </span>
    </div>
  );
}

function SiteProbeMatrix({
  items,
  compact = false
}: {
  items: SiteProbeItem[];
  compact?: boolean;
}) {
  return (
    <div className={`obs-probe-grid ${compact ? "compact" : ""}`}>
      {items.map((probe) => (
        <div
          key={probe.key}
          className={`obs-probe-chip ${probe.status}`}
          title={probe.detail || `${probe.label}：${probe.status === "ok" ? "已检测到" : probe.status === "missing" ? "未检测到" : "待检测"}`}
        >
          {probe.status === "ok" ? (
            <CheckCircle2 size={compact ? 12 : 13} />
          ) : probe.status === "missing" ? (
            <XCircle size={compact ? 12 : 13} />
          ) : (
            <CircleDashed size={compact ? 12 : 13} />
          )}
          <span>{probe.label}</span>
        </div>
      ))}
    </div>
  );
}

function ThreePhaseBar({
  timing,
  showLegend = false
}: {
  timing: ThreePhaseTiming;
  showLegend?: boolean;
}) {
  const total = Math.max(timing.totalMs, 1);
  const headersPct = (timing.headersMs / total) * 100;
  const thinkingPct = (timing.thinkingMs / total) * 100;
  const streamPct = Math.max(0, 100 - headersPct - thinkingPct);

  return (
    <div className="obs-phase-bar-wrap">
      <div
        className="obs-phase-bar"
        title={`总耗时 ${formatDurationCompact(timing.totalMs)} · 响应头 ${formatDurationCompact(timing.headersMs)} · 推理首字 ${formatDurationCompact(timing.thinkingMs)} · 流式输出 ${formatDurationCompact(timing.streamMs)}`}
      >
        {headersPct > 0 && <span className="seg-headers" style={{ width: `${Math.max(headersPct, 2)}%` }} />}
        {thinkingPct > 0 && <span className="seg-thinking" style={{ width: `${Math.max(thinkingPct, 2)}%` }} />}
        {streamPct > 0 && <span className="seg-stream" style={{ width: `${Math.max(streamPct, 2)}%` }} />}
      </div>
      {showLegend && (
        <div className="obs-phase-legend">
          <span><i className="dot-headers" />响应头 TTFB <b>{formatDurationCompact(timing.headersMs)}</b></span>
          <span><i className="dot-thinking" />思考首字 TTFT <b>{formatDurationCompact(timing.thinkingMs)}</b></span>
          <span><i className="dot-stream" />流式生成 <b>{formatDurationCompact(timing.streamMs)}</b></span>
          {timing.charsPerSec ? <span className="obs-phase-rate"><Zap size={11} />{timing.charsPerSec} 字/秒</span> : null}
        </div>
      )}
    </div>
  );
}

function TokenStackedBar({
  tokens,
  showLegend = false
}: {
  tokens: TokenBreakdown;
  showLegend?: boolean;
}) {
  const total = Math.max(tokens.total, 1);
  const promptPct = (tokens.prompt / total) * 100;
  const reasoningPct = (tokens.reasoning / total) * 100;
  const completionPct = Math.max(0, 100 - promptPct - reasoningPct);

  return (
    <div className="obs-token-bar-wrap">
      <div
        className="obs-token-bar"
        title={`总计 ${tokens.total} · 输入 ${tokens.prompt} · 思考 ${tokens.reasoning} · 输出 ${tokens.completion}`}
      >
        {promptPct > 0 && <span className="tok-prompt" style={{ width: `${Math.max(promptPct, 2)}%` }} />}
        {reasoningPct > 0 && <span className="tok-reasoning" style={{ width: `${Math.max(reasoningPct, 2)}%` }} />}
        {completionPct > 0 && <span className="tok-completion" style={{ width: `${Math.max(completionPct, 2)}%` }} />}
      </div>
      {showLegend && (
        <div className="obs-token-legend">
          <span><i className="dot-prompt" />输入 <b>{formatTokenCount(tokens.prompt)}</b></span>
          <span><i className="dot-reasoning" />思考链 <b>{formatTokenCount(tokens.reasoning)}</b></span>
          <span><i className="dot-completion" />输出 <b>{formatTokenCount(tokens.completion)}</b></span>
        </div>
      )}
    </div>
  );
}

function InteractiveHistogram({
  buckets,
  mode,
  selectedBucketIndex,
  onSelectBucket
}: {
  buckets: HistogramBucket[];
  mode: "linear" | "session";
  selectedBucketIndex: number | null;
  onSelectBucket: (index: number | null) => void;
}) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));
  const hovered = hoveredIndex !== null ? buckets[hoveredIndex] : null;
  const selected = selectedBucketIndex !== null ? buckets[selectedBucketIndex] : null;

  return (
    <section className="obs-histogram-card" aria-label="事件时间分布直方图">
      <header className="obs-histogram-header">
        <div className="obs-histogram-title">
          <BarChart3 size={14} />
          <strong>事件脉冲直方图</strong>
          <span className="obs-histogram-mode-pill">
            {mode === "session" ? "活跃时段聚簇" : "连续时间轴"}
          </span>
          {selected && (
            <button
              type="button"
              className="obs-histogram-clear-filter"
              onClick={() => onSelectBucket(null)}
            >
              <span>已锁定：{selected.fullRangeLabel}</span>
              <X size={11} />
            </button>
          )}
        </div>
        <div className="obs-histogram-legend">
          {hovered ? (
            <div className="obs-histogram-hover-readout">
              <Clock size={11} />
              <span>{hovered.fullRangeLabel}</span>
              <b>共 {hovered.total} 条</b>
              {hovered.success > 0 && <em className="t-success">成功 {hovered.success}</em>}
              {hovered.info > 0 && <em className="t-info">过程 {hovered.info}</em>}
              {hovered.warning > 0 && <em className="t-warning">告警 {hovered.warning}</em>}
              {hovered.error > 0 && <em className="t-error">异常 {hovered.error}</em>}
            </div>
          ) : (
            <>
              <span><i className="h-success" />成功</span>
              <span><i className="h-info" />过程</span>
              <span><i className="h-warning" />告警</span>
              <span><i className="h-error" />异常</span>
              <small>点击柱条按时段过滤</small>
            </>
          )}
        </div>
      </header>

      {buckets.length > 0 ? (
        <div className="obs-histogram-chart">
          <div className="obs-histogram-gridlines" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="obs-histogram-bars">
            {buckets.map((bucket) => {
              const heightPct = bucket.total > 0 ? Math.max(10, Math.round((bucket.total / maxTotal) * 100)) : 0;
              const isSelected = selectedBucketIndex === bucket.index;
              const isDimmed = selectedBucketIndex !== null && !isSelected;
              return (
                <button
                  key={bucket.index}
                  type="button"
                  className={`obs-hist-col ${isSelected ? "selected" : ""} ${isDimmed ? "dimmed" : ""} ${bucket.total === 0 ? "empty" : ""}`}
                  onMouseEnter={() => setHoveredIndex(bucket.index)}
                  onMouseLeave={() => setHoveredIndex((cur) => (cur === bucket.index ? null : cur))}
                  onClick={() => onSelectBucket(isSelected ? null : bucket.index)}
                  aria-label={`${bucket.fullRangeLabel}，共 ${bucket.total} 条日志`}
                >
                  <div className="obs-hist-stack-track">
                    {bucket.total > 0 ? (
                      <div className="obs-hist-stack" style={{ height: `${heightPct}%` }}>
                        {bucket.error > 0 && (
                          <span className="h-error" style={{ flexGrow: bucket.error }} />
                        )}
                        {bucket.warning > 0 && (
                          <span className="h-warning" style={{ flexGrow: bucket.warning }} />
                        )}
                        {bucket.info > 0 && (
                          <span className="h-info" style={{ flexGrow: bucket.info }} />
                        )}
                        {bucket.success > 0 && (
                          <span className="h-success" style={{ flexGrow: bucket.success }} />
                        )}
                      </div>
                    ) : (
                      <div className="obs-hist-zero-dot" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
          <div className="obs-histogram-axis">
            <span>{buckets[0]?.label}</span>
            {buckets.length >= 3 && <span>{buckets[Math.floor(buckets.length / 2)]?.label}</span>}
            <span>{buckets[buckets.length - 1]?.label}</span>
          </div>
        </div>
      ) : (
        <div className="obs-histogram-empty">暂无时间分布数据</div>
      )}
    </section>
  );
}

/* ============================================================================
 * Mode 1: 普通用户视角 · 实况视图（面向一线物理教师，图形化、零机器黑话）
 * ========================================================================== */

function UserLiveView({
  traces,
  metrics,
  activeOperations,
  liveModelStreams = [],
  query,
  stoppingId,
  onForceStop,
  onInspectInEngineerMode
}: {
  traces: TraceGroup[];
  metrics: ObservatoryMetrics;
  activeOperations: ActiveOperation[];
  liveModelStreams?: LiveModelStreamTelemetry[];
  query: string;
  stoppingId: string | null;
  onForceStop: (operationId: string, label: string, scope: SystemLogEntry["scope"]) => void;
  onInspectInEngineerMode: (operationId: string) => void;
}) {
  const [filter, setFilter] = useState<UserFilter>("all");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const visibleTraces = useMemo(() => {
    const q = query.trim().toLowerCase();
    return traces.filter((trace) => {
      if (!trace.conciseRelevant && !q) return false;
      if (filter === "attention" && trace.status !== "failed" && trace.status !== "warning" && trace.status !== "stopped") {
        return false;
      }
      if (filter === "grading" && trace.category !== "grading" && trace.category !== "analytics" && trace.category !== "rubric") {
        return false;
      }
      if (filter === "connection" && trace.category !== "connection" && trace.category !== "site") {
        return false;
      }
      if (q && !trace.searchIndex.includes(q)) return false;
      return true;
    });
  }, [traces, filter, query]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const attentionCount = metrics.failedCount + metrics.warningCount + metrics.stoppedCount;
  const activeTrace = traces.find((t) => t.status === "running");
  const activeStreams = liveModelStreams.filter((s) => !isTerminalModelStreamPhase(s.phase));
  const leadStream = activeStreams[0];
  const llm = metrics.modelCalls;
  const llmTone =
    activeStreams.length > 0 || activeOperations.length > 0
      ? "running"
      : llm.failedCount > 0
        ? "degraded"
        : llm.count > 0
          ? "healthy"
          : "unknown";
  const llmPhaseTiming: ThreePhaseTiming | null =
    llm.avgHeadersMs + llm.avgThinkingMs + llm.avgStreamMs > 0
      ? {
          totalMs: llm.avgHeadersMs + llm.avgThinkingMs + llm.avgStreamMs,
          headersMs: llm.avgHeadersMs,
          thinkingMs: llm.avgThinkingMs,
          streamMs: llm.avgStreamMs,
          charsPerSec: llm.avgCharsPerSec || undefined
        }
      : null;

  return (
    <div className="obs-user-view">
      {/* Top 3-Card Visual Health Bento Strip */}
      <section className="obs-user-bento" aria-label="系统运行实况总览">
        {/* Card 1: Health Ring & Clickable Status Counters */}
        <article className="obs-bento-card obs-health-card">
          <div className="obs-bento-eyebrow">
            <Activity size={13} />
            <span>本轮运行健康度</span>
          </div>
          <div className="obs-health-body">
            <HealthRingGauge
              rate={metrics.healthRate}
              completed={metrics.completedCount}
              warning={metrics.warningCount}
              failed={metrics.failedCount}
              stopped={metrics.stoppedCount}
            />
            <div className="obs-health-pills">
              <button
                type="button"
                className={`obs-stat-pill ok ${filter === "all" ? "selected" : ""}`}
                onClick={() => setFilter("all")}
              >
                <span className="dot" />
                <small>已顺利完成</small>
                <strong>{metrics.completedCount}</strong>
              </button>
              <button
                type="button"
                className={`obs-stat-pill warn ${filter === "attention" ? "selected" : ""}`}
                onClick={() => setFilter(filter === "attention" ? "all" : "attention")}
              >
                <span className="dot" />
                <small>提醒 / 中止</small>
                <strong>{metrics.warningCount + metrics.stoppedCount}</strong>
              </button>
              <button
                type="button"
                className={`obs-stat-pill err ${filter === "attention" ? "selected" : ""}`}
                onClick={() => setFilter(filter === "attention" ? "all" : "attention")}
              >
                <span className="dot" />
                <small>需要处理</small>
                <strong>{metrics.failedCount}</strong>
              </button>
            </div>
          </div>
        </article>

        {/* Card 2: Active Live Pulse / Standby Radar */}
        <article className={`obs-bento-card obs-live-card ${activeOperations.length > 0 ? "active" : "idle"}`}>
          <div className="obs-bento-eyebrow">
            <span className={`obs-pulse-dot ${activeOperations.length > 0 ? "live" : "idle"}`} />
            <span>{activeOperations.length > 0 ? `正在执行 (${activeOperations.length})` : "实时运行脉搏"}</span>
          </div>
          {activeOperations.length > 0 ? (
            <div className="obs-active-list">
              {activeOperations.map((op) => {
                const progress = activeTrace?.operationId === op.id ? activeTrace.latestProgress : undefined;
                return (
                  <div key={op.id} className="obs-active-item">
                    <div className="obs-active-top">
                      <LoaderCircle className="spin" size={15} />
                      <div className="obs-active-copy">
                        <strong>{op.label}</strong>
                        <small>{progress ? `进度 ${progress.current} / ${progress.total}（${progress.percent}%）` : "正在有序处理中…"}</small>
                      </div>
                      {op.cancellable && (
                        <button
                          type="button"
                          className="obs-stop-btn"
                          disabled={stoppingId !== null}
                          onClick={() => onForceStop(op.id, op.label, op.scope)}
                        >
                          {stoppingId === op.id ? <LoaderCircle className="spin" size={12} /> : <Square size={10} />}
                          <span>{stoppingId === op.id ? "停止中" : "安全停止"}</span>
                        </button>
                      )}
                    </div>
                    <div className="obs-progress-track">
                      <div
                        className={`obs-progress-fill ${progress ? "" : "indeterminate"}`}
                        style={progress ? { width: `${Math.max(4, progress.percent)}%` } : undefined}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="obs-standby-body">
              <div className="obs-standby-icon" aria-hidden="true">
                <CheckCircle2 size={22} />
              </div>
              <div className="obs-standby-copy">
                <strong>工作台已就绪 · 当前空闲</strong>
                <p>
                  已自动整理 {metrics.traceCount} 项任务动态
                  {metrics.collapsedNoiseCount > 0 ? `，并为你折叠了 ${metrics.collapsedNoiseCount} 条重复轮询消息` : ""}。
                </p>
              </div>
            </div>
          )}
        </article>

        {/* Card 3: AI Model Engine Live Telemetry (LLM-first!) */}
        <article className={`obs-bento-card obs-llm-card ${llmTone}`}>
          <div className="obs-bento-eyebrow">
            <Cpu size={13} />
            <span>AI 模型运行状态</span>
            <em className={`obs-probe-badge ${llmTone === "running" ? "healthy" : llmTone}`}>
              {leadStream
                ? formatLiveStreamPhaseLabel(leadStream.phase)
                : llmTone === "running"
                  ? "正在推理"
                  : llmTone === "degraded"
                    ? `含 ${llm.failedCount} 次异常`
                    : llmTone === "healthy"
                      ? "响应顺畅"
                      : "等待调用"}
            </em>
          </div>
          <div className="obs-llm-model-strip">
            <strong title={leadStream?.model || llm.latestModelName || "当前默认阅卷模型"}>
              {leadStream?.model || llm.latestModelName || "当前已配置阅卷模型"}
            </strong>
            <span>
              {leadStream
                ? `已接收 ${leadStream.receivedChars ?? (leadStream.reasoningChars + leadStream.outputChars)} 字${leadStream.charsPerSec > 0 ? ` · ${leadStream.charsPerSec} 字/秒` : ""}`
                : llm.count > 0
                  ? `本轮调用 ${llm.count} 次`
                  : "就绪待命"}
            </span>
          </div>
          <div className="obs-llm-mini-grid">
            <div className="obs-llm-mini-tile">
              <small>平均耗时</small>
              <strong>{llm.p50Ms > 0 ? formatDurationChinese(llm.p50Ms) : "待采样"}</strong>
            </div>
            <div className="obs-llm-mini-tile">
              <small>成功率</small>
              <strong>{llm.count > 0 ? `${llm.successRate}%` : "100%"}</strong>
            </div>
            <div className="obs-llm-mini-tile">
              <small>自动重试</small>
              <strong>{llm.totalRetries} 次</strong>
            </div>
          </div>
          {llmPhaseTiming ? (
            <ThreePhaseBar timing={llmPhaseTiming} />
          ) : (
            <p className="obs-probe-caption">
              {llm.count > 0
                ? `累计消耗 ${formatTokenCount(metrics.tokens.total)} Token（深度思考占 ${metrics.tokens.reasoningRatio}%）。`
                : "开始批改或生成讲评后，这里会实时展示模型响应速度与思考进度。"}
            </p>
          )}
        </article>
      </section>

      {/* Filter Pills Bar */}
      <div className="obs-user-filter-bar">
        <div className="obs-filter-pills" role="tablist" aria-label="按任务分类筛选">
          <button type="button" className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>
            全部动态 <span>{traces.filter((t) => t.conciseRelevant).length}</span>
          </button>
          <button type="button" className={filter === "attention" ? "active" : ""} onClick={() => setFilter("attention")}>
            异常与提醒 <span>{attentionCount}</span>
          </button>
          <button type="button" className={filter === "grading" ? "active" : ""} onClick={() => setFilter("grading")}>
            批改与教研
          </button>
          <button type="button" className={filter === "connection" ? "active" : ""} onClick={() => setFilter("connection")}>
            连接与网页
          </button>
        </div>
        {metrics.collapsedNoiseCount > 0 && (
          <div className="obs-noise-shield">
            <Sparkles size={12} />
            <span>已自动降噪折叠 {metrics.collapsedNoiseCount} 条高频心跳</span>
          </div>
        )}
      </div>

      {/* Visual Story Cards Timeline */}
      <section className="obs-story-list" aria-label="任务进程时间线">
        {visibleTraces.length > 0 ? (
          visibleTraces.map((trace) => {
            const isExpanded = Boolean(expandedIds[trace.operationId]);
            return (
              <article key={trace.operationId} className={`obs-story-card status-${trace.status}`}>
                <div className="obs-story-main">
                  <div className={`obs-story-icon cat-${trace.category} status-${trace.status}`}>
                    {trace.status === "running" ? <LoaderCircle className="spin" size={16} /> : categoryIcon(trace.category)}
                  </div>

                  <div className="obs-story-content">
                    <header className="obs-story-header">
                      <div className="obs-story-title-row">
                        <h3>{trace.friendlyTitle}</h3>
                        <span className={`obs-status-badge status-${trace.status}`}>
                          {statusLabelChinese(trace.status)}
                        </span>
                        {trace.scoreSummary && (
                          <span className="obs-score-pill">
                            {trace.scoreSummary.score} / {trace.scoreSummary.maxScore} 分
                          </span>
                        )}
                      </div>
                      <div className="obs-story-meta">
                        {trace.durationMs > 0 && (
                          <span className="obs-meta-chip">
                            <Timer size={11} />
                            {formatDurationChinese(trace.durationMs)}
                          </span>
                        )}
                        <time title={formatShortDateTime(trace.endMs)}>{formatClockTime(trace.endMs)}</time>
                      </div>
                    </header>

                    <p className="obs-story-summary"><MathText value={trace.friendlySummary} detectUnwrappedLatex /></p>

                    {/* Visual Stage Stepper Track */}
                    {trace.stageNodes.length > 1 && (
                      <div className="obs-stage-track" aria-label="任务阶段进度">
                        {trace.stageNodes.map((node, index) => (
                          <div key={node.id} className={`obs-stage-node st-${node.status}`}>
                            {index > 0 && <span className={`obs-stage-connector st-${node.status}`} />}
                            <span className="obs-stage-dot">
                              {node.status === "completed" ? (
                                <Check size={10} />
                              ) : node.status === "failed" ? (
                                <X size={10} />
                              ) : node.status === "running" ? (
                                <LoaderCircle className="spin" size={10} />
                              ) : null}
                            </span>
                            <span className="obs-stage-label">{node.label}</span>
                            {node.detail && <em className="obs-stage-detail">{node.detail}</em>}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Visual Progress Bar for Batch Tasks */}
                    {trace.latestProgress && (
                      <div className="obs-story-progress">
                        <div className="obs-progress-track">
                          <div
                            className={`obs-progress-fill status-${trace.status}`}
                            style={{ width: `${Math.max(2, trace.latestProgress.percent)}%` }}
                          />
                        </div>
                        <span className="obs-progress-label">
                          {trace.latestProgress.current} / {trace.latestProgress.total} ({trace.latestProgress.percent}%)
                        </span>
                      </div>
                    )}

                    {/* Score Segments Visual Chips */}
                    {trace.scoreSummary?.segments && trace.scoreSummary.segments.length > 0 && (
                      <div className="obs-subscore-row">
                        {trace.scoreSummary.segments.map((seg) => {
                          const ratio = seg.maxScore > 0 ? seg.score / seg.maxScore : 0;
                          const tone = ratio >= 1 ? "full" : ratio > 0 ? "part" : "zero";
                          return (
                            <span key={seg.id} className={`obs-subscore-chip ${tone}`}>
                              <b>({seg.id})</b> {seg.score}/{seg.maxScore} 分
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {/* Inline Visual Site Probes ONLY when probes actually fail */}
                    {trace.siteProbes && trace.siteProbes.some((p) => p.status === "missing") && (
                      <SiteProbeMatrix items={trace.siteProbes} compact />
                    )}

                    {/* Friendly Remediation Hint */}
                    {trace.remediationHint && (
                      <div className="obs-remediation-box">
                        <Lightbulb size={13} />
                        <span>{trace.remediationHint}</span>
                      </div>
                    )}

                    {/* Action Footer */}
                    <footer className="obs-story-footer">
                      <button
                        type="button"
                        className="obs-story-toggle"
                        aria-expanded={isExpanded}
                        onClick={() => toggleExpand(trace.operationId)}
                      >
                        {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>
                          查看过程节点（{trace.foldedCount} 步
                          {trace.collapsedNoiseCount > 0 ? `，已折叠 ${trace.collapsedNoiseCount} 条重复检测` : ""}）
                        </span>
                      </button>
                      <button
                        type="button"
                        className="obs-story-drill"
                        onClick={() => onInspectInEngineerMode(trace.operationId)}
                      >
                        <span>在工程观测台查看</span>
                        <ArrowRight size={12} />
                      </button>
                    </footer>
                  </div>
                </div>

                {/* Optional Clean Step Timeline */}
                {isExpanded && (
                  <ol className="obs-story-timeline">
                    {trace.spans.map((span) => (
                      <li key={span.id} className={`lv-${span.level}`}>
                        <span className="obs-tl-dot" />
                        <time>{formatClockTime(span.endMs)}</time>
                        <strong>{span.friendlyStep}</strong>
                        <span className="obs-tl-msg">
                          <MathText
                            value={span.repeatCount > 1
                              ? `${formatTeacherLogText(span.cleanMessage)}（连续执行 ${span.repeatCount} 次）`
                              : formatTeacherLogText(span.cleanMessage)}
                            detectUnwrappedLatex
                          />
                        </span>
                        {span.durationMs > 0 && <em>{formatDurationCompact(span.durationMs)}</em>}
                      </li>
                    ))}
                  </ol>
                )}
              </article>
            );
          })
        ) : (
          <div className="obs-empty-card">
            <Sparkles size={24} />
            <strong>当前没有匹配的运行动态</strong>
            <span>开始阅卷、保存评分标准或生成学情讲评后，进度卡片会自动出现在这里。</span>
          </div>
        )}
      </section>
    </div>
  );
}

/* ============================================================================
 * Mode 2: 专业工程师视角 · 工程观测台（Langfuse + Vercel + Playwright + DevTools）
 * ========================================================================== */

function SpanInspector({
  trace,
  span,
  stoppingId,
  onForceStop
}: {
  trace: TraceGroup | null;
  span: FoldedSpan | null;
  stoppingId: string | null;
  onForceStop: (operationId: string, label: string, scope: SystemLogEntry["scope"]) => void;
}) {
  const [tab, setTab] = useState<InspectorTab>("summary");
  const [showRawBurst, setShowRawBurst] = useState(false);

  const activeSpan = span ?? trace?.spans[trace.spans.length - 1] ?? null;
  const modelDetails: ModelCallLogDetails | undefined = activeSpan?.modelDetails;
  const hasReasoningTab = Boolean(modelDetails?.response?.reasoningContent);
  const hasPromptTab = Boolean(modelDetails);
  const effectiveTab: InspectorTab =
    (tab === "reasoning" && !hasReasoningTab) || (tab === "prompt" && !hasPromptTab)
      ? "summary"
      : tab;

  const rawJsonString = useMemo(() => {
    if (effectiveTab !== "raw") return "";
    if (modelDetails?.response?.raw) {
      try {
        return JSON.stringify(JSON.parse(modelDetails.response.raw), null, 2);
      } catch {
        return modelDetails.response.raw;
      }
    }
    if (activeSpan?.embeddedPayload) return activeSpan.embeddedPayload;
    if (activeSpan?.primaryEntry) return JSON.stringify(activeSpan.primaryEntry, null, 2);
    return "";
  }, [effectiveTab, modelDetails, activeSpan]);

  if (!trace && !span) {
    return (
      <aside className="obs-inspector empty" aria-label="Span 检视抽屉">
        <TerminalSquare size={22} />
        <strong>选择左侧任意链路或 Span</strong>
        <span>点击左侧 Trace 节点或甘特条，在此查看三段网络耗时、Token 拆解、思维链与原始载荷。</span>
      </aside>
    );
  }

  const structuredResult = modelDetails ? extractStructuredModelResult(modelDetails) : null;
  const activeOp = trace?.activeOperation;

  return (
    <aside className="obs-inspector" aria-label="Span 检视抽屉">
      <header className="obs-inspector-header">
        <div className="obs-inspector-title-group">
          <div className="obs-inspector-eyebrow">
            <span className={`obs-scope-tag scope-${activeSpan?.scope ?? trace?.scope ?? "system"}`}>
              {logScopeLabel(activeSpan?.scope ?? trace?.scope ?? "system")}
            </span>
            <code>{activeSpan?.step ?? trace?.category}</code>
            {modelDetails?.model && <span className="obs-model-pill"><Cpu size={11} />{modelDetails.model}</span>}
          </div>
          <h3><MathText value={activeSpan ? activeSpan.cleanMessage : (trace?.title ?? "")} detectUnwrappedLatex /></h3>
          <div className="obs-inspector-ids">
            <span>Trace: <code>{(trace?.operationId ?? activeSpan?.operationId ?? "").slice(0, 12)}</code></span>
            <CopyButton text={trace?.operationId ?? activeSpan?.operationId ?? ""} label="复制 ID" />
            {activeSpan && <span>{formatShortDateTime(activeSpan.endMs)}</span>}
          </div>
        </div>
        {activeOp?.cancellable && (
          <button
            type="button"
            className="obs-stop-btn"
            disabled={stoppingId !== null}
            onClick={() => onForceStop(activeOp.id, activeOp.label, activeOp.scope)}
          >
            {stoppingId === activeOp.id ? <LoaderCircle className="spin" size={12} /> : <Square size={10} />}
            <span>强制停止</span>
          </button>
        )}
      </header>

      {/* Graphical Telemetry Cards inside Inspector */}
      <div className="obs-inspector-visuals">
        {activeSpan?.modelTiming && (
          <div className="obs-insp-card">
            <div className="obs-insp-card-head">
              <strong>三段网络时序（Network Waterfall）</strong>
              <span className="obs-mono-strong">{formatDurationCompact(activeSpan.modelTiming.totalMs)}</span>
            </div>
            <ThreePhaseBar timing={activeSpan.modelTiming} showLegend />
          </div>
        )}

        {(activeSpan?.tokenUsage || (trace && trace.totalTokens.total > 0)) && (
          <div className="obs-insp-card">
            <div className="obs-insp-card-head">
              <strong>{activeSpan?.tokenUsage ? "本次调用 Token 构成" : "整条链路 Token 累计"}</strong>
              <span className="obs-mono-strong">
                {formatTokenCount((activeSpan?.tokenUsage ?? trace!.totalTokens).total)} tokens
              </span>
            </div>
            <TokenStackedBar tokens={activeSpan?.tokenUsage ?? trace!.totalTokens} showLegend />
          </div>
        )}

        {activeSpan?.siteProbes && activeSpan.siteProbes.some((p) => p.status === "missing") && (
          <div className="obs-insp-card">
            <div className="obs-insp-card-head">
              <strong>站点控件异常诊断</strong>
              <span>{activeSpan.siteProbes.filter((p) => p.status === "missing").length} 项缺失</span>
            </div>
            <SiteProbeMatrix items={activeSpan.siteProbes} />
          </div>
        )}

        {activeSpan && activeSpan.repeatCount > 1 && (
          <div className="obs-insp-card obs-burst-card">
            <div className="obs-insp-card-head">
              <strong>已折叠高频脉冲（×{activeSpan.repeatCount}）</strong>
              <span>
                {formatClockTime(activeSpan.startMs)} → {formatClockTime(activeSpan.endMs)}（{formatDurationCompact(activeSpan.durationMs)}）
              </span>
            </div>
            {activeSpan.progress && (
              <div className="obs-story-progress">
                <div className="obs-progress-track">
                  <div className="obs-progress-fill" style={{ width: `${Math.max(2, activeSpan.progress.percent)}%` }} />
                </div>
                <span className="obs-progress-label">
                  {activeSpan.progress.current} / {activeSpan.progress.total} ({activeSpan.progress.percent}%)
                </span>
              </div>
            )}
            <button
              type="button"
              className="obs-burst-toggle"
              onClick={() => setShowRawBurst((v) => !v)}
            >
              {showRawBurst ? "收起逐条原始心跳" : `展开全部 ${activeSpan.repeatCount} 条原始心跳`}
            </button>
            {showRawBurst && (
              <ul className="obs-burst-list">
                {activeSpan.entries.slice().reverse().map((raw) => (
                  <li key={raw.id}>
                    <code>{formatClockTime(Date.parse(raw.timestamp))}</code>
                    <span>{raw.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Inspector Tabs */}
      <div className="obs-inspector-tabs" role="tablist">
        <button type="button" className={effectiveTab === "summary" ? "active" : ""} onClick={() => setTab("summary")}>
          结构化摘要
        </button>
        {hasReasoningTab && (
          <button type="button" className={effectiveTab === "reasoning" ? "active" : ""} onClick={() => setTab("reasoning")}>
            思维链 CoT
          </button>
        )}
        {hasPromptTab && (
          <button type="button" className={effectiveTab === "prompt" ? "active" : ""} onClick={() => setTab("prompt")}>
            Prompt & 图像 ({modelDetails!.request.images.length})
          </button>
        )}
        <button type="button" className={effectiveTab === "raw" ? "active" : ""} onClick={() => setTab("raw")}>
          原始 JSON
        </button>
      </div>

      {/* Inspector Body */}
      <div className="obs-inspector-body">
        {effectiveTab === "summary" && (
          <div className="obs-insp-pane">
            {modelDetails?.error && (
              <div className="obs-insp-error">
                <AlertTriangle size={14} />
                <span>{modelDetails.error}</span>
              </div>
            )}
            {modelDetails ? (
              <>
                <div className="obs-kv-grid">
                  {modelDetails.callId && <div><small>Call ID</small><code>{modelDetails.callId.slice(0, 10)}</code></div>}
                  <div><small>Schema</small><code>{modelDetails.schemaName}</code></div>
                  <div><small>输出协议</small><code>{modelDetails.outputMode}</code></div>
                  <div><small>请求次数</small><code>{modelDetails.attempt} / {modelDetails.maxAttempts}</code></div>
                  {modelDetails.retryDelayMs !== undefined && <div><small>重试等待</small><code>{modelDetails.retryDelayMs === 0 ? "立即" : `${modelDetails.retryDelayMs} 毫秒`}</code></div>}
                  {modelDetails.response && <div><small>HTTP</small><code>{modelDetails.response.status}</code></div>}
                  {modelDetails.errorClass && <div><small>错误类</small><code className="err">{modelDetails.errorClass}</code></div>}
                </div>
                <ModelResultSummary result={structuredResult} />
              </>
            ) : activeSpan ? (
              <>
                <div className="obs-kv-grid">
                  <div><small>级别</small><code>{activeSpan.level}</code></div>
                  <div><small>状态</small><code>{activeSpan.status}</code></div>
                  <div><small>步骤</small><code>{activeSpan.step}</code></div>
                  <div><small>耗时</small><code>{formatDurationCompact(activeSpan.durationMs)}</code></div>
                </div>
                <LogDetailsSummary details={activeSpan.primaryEntry.details} />
                {activeSpan.embeddedPayload && (
                  <div className="obs-code-block">
                    <header>
                      <strong>提取出的服务端返回体</strong>
                      <CopyButton text={activeSpan.embeddedPayload} />
                    </header>
                    <pre>{activeSpan.embeddedPayload}</pre>
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}

        {effectiveTab === "reasoning" && modelDetails?.response?.reasoningContent && (
          <div className="obs-insp-pane">
            <div className="obs-code-block">
              <header>
                <strong>Reasoning CoT</strong>
                <CopyButton text={modelDetails.response.reasoningContent} />
              </header>
              <div className="obs-prose-pre obs-reasoning-rich">
                <RichFormulaText
                  value={modelDetails.response.reasoningContent}
                  streaming={Boolean(activeOp)}
                />
              </div>
            </div>
          </div>
        )}

        {effectiveTab === "prompt" && modelDetails && (
          <div className="obs-insp-pane">
            {modelDetails.request.images.length > 0 && (
              <div className="obs-image-meta-list">
                {modelDetails.request.images.map((img, i) => (
                  <div key={`${img.sha256}-${i}`} className="obs-image-meta-chip">
                    <strong>{img.label || `输入图 #${i + 1}`}</strong>
                    <span>{img.mimeType} · {(img.bytes / 1024).toFixed(1)} KB</span>
                    <code>sha256:{img.sha256.slice(0, 10)}</code>
                  </div>
                ))}
              </div>
            )}
            <div className="obs-code-block">
              <header>
                <strong>System Prompt</strong>
                <CopyButton text={modelDetails.request.systemPrompt} />
              </header>
              <pre className="obs-prose-pre">{modelDetails.request.systemPrompt}</pre>
            </div>
            <div className="obs-code-block">
              <header>
                <strong>User Prompt</strong>
                <CopyButton text={modelDetails.request.userPrompt} />
              </header>
              <pre className="obs-prose-pre">{modelDetails.request.userPrompt}</pre>
            </div>
          </div>
        )}

        {effectiveTab === "raw" && (
          <div className="obs-insp-pane">
            <div className="obs-code-block">
              <header>
                <strong>Raw Payload</strong>
                <CopyButton text={rawJsonString} />
              </header>
              <pre>{rawJsonString || "无原始载荷"}</pre>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function EngineerObservatoryView({
  traces,
  foldedStream,
  metrics,
  liveModelStreams = [],
  query,
  initialSelectedTraceId,
  stoppingId,
  onForceStop
}: {
  traces: TraceGroup[];
  foldedStream: FoldedSpan[];
  metrics: ObservatoryMetrics;
  liveModelStreams?: LiveModelStreamTelemetry[];
  query: string;
  initialSelectedTraceId: string | null;
  stoppingId: string | null;
  onForceStop: (operationId: string, label: string, scope: SystemLogEntry["scope"]) => void;
}) {
  const [layout, setLayout] = useState<EngineerViewLayout>("traces");
  const [scopeFilter, setScopeFilter] = useState<EngineerScopeFilter>("all");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [selectedBucketIndex, setSelectedBucketIndex] = useState<number | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>(() =>
    initialSelectedTraceId ? { [initialSelectedTraceId]: true } : {}
  );
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(
    initialSelectedTraceId ?? traces[0]?.operationId ?? null
  );
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  useEffect(() => {
    if (!initialSelectedTraceId) return;
    setSelectedTraceId(initialSelectedTraceId);
    setSelectedSpanId(null);
    setExpandedTraces((prev) =>
      prev[initialSelectedTraceId] ? prev : { ...prev, [initialSelectedTraceId]: true }
    );
  }, [initialSelectedTraceId]);

  const selectedBucket = selectedBucketIndex !== null ? metrics.histogram[selectedBucketIndex] : null;

  const filteredTraces = useMemo(() => {
    const q = query.trim().toLowerCase();
    return traces.filter((trace) => {
      if (scopeFilter !== "all" && !trace.spans.some((s) => s.scope === scopeFilter)) return false;
      if (onlyIssues && trace.status !== "failed" && trace.status !== "warning" && trace.status !== "stopped") return false;
      if (selectedBucket && (trace.endMs < selectedBucket.startMs || trace.startMs > selectedBucket.endMs)) return false;
      if (q && !trace.searchIndex.includes(q)) return false;
      return true;
    });
  }, [traces, scopeFilter, onlyIssues, selectedBucket, query]);

  const filteredSpans = useMemo(() => {
    const q = query.trim().toLowerCase();
    return foldedStream.filter((span) => {
      if (scopeFilter !== "all" && span.scope !== scopeFilter) return false;
      if (onlyIssues && span.level !== "error" && span.level !== "warning" && span.status !== "failed") return false;
      if (selectedBucket && (span.endMs < selectedBucket.startMs || span.startMs > selectedBucket.endMs)) return false;
      if (q && !`${span.scope} ${span.step} ${span.message} ${span.operationId}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [foldedStream, scopeFilter, onlyIssues, selectedBucket, query]);

  const activeTrace = useMemo(() => {
    const direct = filteredTraces.find((t) => t.operationId === selectedTraceId) ?? traces.find((t) => t.operationId === selectedTraceId);
    return direct ?? filteredTraces[0] ?? null;
  }, [filteredTraces, traces, selectedTraceId]);

  const activeSpan = useMemo(() => {
    if (selectedSpanId) {
      return foldedStream.find((s) => s.id === selectedSpanId) ?? null;
    }
    return activeTrace?.spans[activeTrace.spans.length - 1] ?? null;
  }, [selectedSpanId, foldedStream, activeTrace]);

  const toggleTraceExpand = (opId: string) => {
    setExpandedTraces((prev) => ({ ...prev, [opId]: !(prev[opId] ?? opId === activeTrace?.operationId) }));
  };

  const avgPhaseTiming: ThreePhaseTiming | null =
    metrics.modelCalls.avgHeadersMs + metrics.modelCalls.avgThinkingMs + metrics.modelCalls.avgStreamMs > 0
      ? {
          totalMs:
            metrics.modelCalls.avgHeadersMs +
            metrics.modelCalls.avgThinkingMs +
            metrics.modelCalls.avgStreamMs,
          headersMs: metrics.modelCalls.avgHeadersMs,
          thinkingMs: metrics.modelCalls.avgThinkingMs,
          streamMs: metrics.modelCalls.avgStreamMs
        }
      : null;

  return (
    <div className="obs-eng-view">
      {/* Row 1: 4-Card High-Density Telemetry KPI Strip */}
      <section className="obs-kpi-strip" aria-label="关键遥测指标">
        <article className="obs-kpi-card">
          <header>
            <span>链路与调用健康</span>
            <Activity size={13} />
          </header>
          <div className="obs-kpi-value-row">
            <strong>{metrics.traceCount}</strong>
            <small>Traces · {metrics.modelCalls.count} LLM</small>
            <em className={`obs-kpi-badge ${metrics.healthRate >= 85 ? "ok" : "warn"}`}>{metrics.healthRate}%</em>
          </div>
          <div className="obs-seg-bar">
            {metrics.completedCount > 0 && <span className="s-ok" style={{ flexGrow: metrics.completedCount }} />}
            {metrics.warningCount + metrics.stoppedCount > 0 && (
              <span className="s-warn" style={{ flexGrow: metrics.warningCount + metrics.stoppedCount }} />
            )}
            {metrics.failedCount > 0 && <span className="s-err" style={{ flexGrow: metrics.failedCount }} />}
            {metrics.traceCount === 0 && <span className="s-empty" style={{ flexGrow: 1 }} />}
          </div>
          <div className="obs-kpi-foot">
            <span>成功 {metrics.completedCount}</span>
            <span>告警/中止 {metrics.warningCount + metrics.stoppedCount}</span>
            <span>异常 {metrics.failedCount}</span>
          </div>
        </article>

        <article className="obs-kpi-card">
          <header>
            <span>延迟分位（P50 / P95）</span>
            <Timer size={13} />
          </header>
          <div className="obs-kpi-value-row">
            <strong>{metrics.modelCalls.p50Ms > 0 ? formatDurationCompact(metrics.modelCalls.p50Ms) : "--"}</strong>
            <small>
              P95 {metrics.modelCalls.p95Ms > 0 ? formatDurationCompact(metrics.modelCalls.p95Ms) : "--"} · Max{" "}
              {metrics.modelCalls.maxMs > 0 ? formatDurationCompact(metrics.modelCalls.maxMs) : "--"}
            </small>
          </div>
          {avgPhaseTiming ? (
            <ThreePhaseBar timing={avgPhaseTiming} />
          ) : (
            <div className="obs-seg-bar"><span className="s-empty" style={{ flexGrow: 1 }} /></div>
          )}
          <div className="obs-kpi-foot">
            <span><i className="dot-headers" />TTFB {avgPhaseTiming ? formatDurationCompact(avgPhaseTiming.headersMs) : "--"}</span>
            <span><i className="dot-thinking" />TTFT {avgPhaseTiming ? formatDurationCompact(avgPhaseTiming.thinkingMs) : "--"}</span>
            <span><i className="dot-stream" />Stream {avgPhaseTiming ? formatDurationCompact(avgPhaseTiming.streamMs) : "--"}</span>
          </div>
        </article>

        <article className="obs-kpi-card">
          <header>
            <span>Token 消耗构成</span>
            <Cpu size={13} />
          </header>
          <div className="obs-kpi-value-row">
            <strong>{metrics.tokens.total > 0 ? formatTokenCount(metrics.tokens.total) : "--"}</strong>
            <small>思考链占比 {metrics.tokens.reasoningRatio}%</small>
          </div>
          {metrics.tokens.total > 0 ? (
            <TokenStackedBar tokens={metrics.tokens} />
          ) : (
            <div className="obs-seg-bar"><span className="s-empty" style={{ flexGrow: 1 }} /></div>
          )}
          <div className="obs-kpi-foot">
            <span>入 {formatTokenCount(metrics.tokens.prompt)}</span>
            <span>思 {formatTokenCount(metrics.tokens.reasoning)}</span>
            <span>出 {formatTokenCount(metrics.tokens.completion)}</span>
          </div>
        </article>

        <article className="obs-kpi-card">
          <header>
            <span>LLM 路由与吞吐 / 重试</span>
            <Wrench size={13} />
          </header>
          {(() => {
            const activeStreams = liveModelStreams.filter((s) => !isTerminalModelStreamPhase(s.phase));
            const lead = activeStreams[0];
            const liveCharsPerSec = activeStreams.reduce((acc, s) => acc + Math.max(0, s.charsPerSec), 0);
            const liveTokPerSec = liveCharsPerSec > 0 ? Number((liveCharsPerSec / 2.2).toFixed(1)) : 0;
            return (
              <>
                <div className="obs-kpi-value-row">
                  <strong>{lead ? `${liveTokPerSec.toFixed(1)}` : metrics.modelCalls.avgTokPerSec > 0 ? `${metrics.modelCalls.avgTokPerSec}` : "0.0"}</strong>
                  <small>
                    {lead
                      ? `实时 tok/s · ${formatLiveStreamPhaseLabel(lead.phase)} · ${liveCharsPerSec} 字/秒`
                      : `tok/s · 重试 ${metrics.modelCalls.totalRetries} 次 · 传图 ${metrics.modelCalls.totalImagesSent} 张`}
                  </small>
                </div>
                <div className="obs-kpi-probe-mini">
                  {lead ? (
                    <span className="obs-compress-pill">
                      {lead.model} · 思 {lead.reasoningChars} / 出 {lead.outputChars} 字{activeStreams.length > 1 ? ` ×${activeStreams.length}` : ""}
                    </span>
                  ) : metrics.modelCalls.byRoute.length > 0 ? (
                    metrics.modelCalls.byRoute.slice(0, 2).map((rt) => (
                      <span key={rt.routeKey} className="obs-compress-pill">
                        {rt.label} ×{rt.calls}
                      </span>
                    ))
                  ) : (
                    <span className="obs-compress-pill">
                      {metrics.modelCalls.latestModelName || "等待模型调用"}
                    </span>
                  )}
                </div>
              </>
            );
          })()}
          <div className="obs-kpi-foot">
            {metrics.modelCalls.errorClasses.length > 0 ? (
              metrics.modelCalls.errorClasses.slice(0, 2).map((ec) => (
                <span key={ec.key} className="obs-err-class-chip">{ec.label} ×{ec.count}</span>
              ))
            ) : (
              <span>已折叠 {metrics.collapsedNoiseCount} 条高频心跳 · 零协议异常</span>
            )}
          </div>
        </article>
      </section>

      {/* Row 2: Interactive Time-Series Stacked Histogram */}
      <InteractiveHistogram
        buckets={metrics.histogram}
        mode={metrics.histogramMode}
        selectedBucketIndex={selectedBucketIndex}
        onSelectBucket={setSelectedBucketIndex}
      />

      {/* Row 3: Split-Pane Langfuse/LangSmith Workspace */}
      <section className="obs-split-workspace">
        <div className="obs-waterfall-pane">
          <header className="obs-pane-toolbar">
            <div className="obs-layout-switch" role="tablist">
              <button type="button" className={layout === "traces" ? "active" : ""} onClick={() => setLayout("traces")}>
                链路瀑布流 ({filteredTraces.length})
              </button>
              <button type="button" className={layout === "stream" ? "active" : ""} onClick={() => setLayout("stream")}>
                折叠时序流 ({filteredSpans.length})
              </button>
            </div>
            <div className="obs-scope-filters">
              {(["all", "model", "grading", "scoring", "rubric", "storage", "system"] as EngineerScopeFilter[]).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  className={scopeFilter === sc ? "active" : ""}
                  onClick={() => setScopeFilter(sc)}
                >
                  {sc === "all" ? "全部" : logScopeLabel(sc)}
                </button>
              ))}
              <button
                type="button"
                className={`obs-issue-toggle ${onlyIssues ? "active" : ""}`}
                onClick={() => setOnlyIssues((v) => !v)}
              >
                <ShieldAlert size={11} />
                <span>仅看异常</span>
              </button>
            </div>
          </header>

          {layout === "traces" ? (
            <div className="obs-trace-tree" role="tree" aria-label="链路瀑布流列表">
              {filteredTraces.length > 0 ? (
                filteredTraces.map((trace) => {
                  const isSelected = activeTrace?.operationId === trace.operationId;
                  const isOpen = expandedTraces[trace.operationId] ?? isSelected;
                  const traceSpanMs = Math.max(trace.durationMs, 1);

                  return (
                    <div key={trace.operationId} className={`obs-trace-group status-${trace.status} ${isSelected ? "selected" : ""}`}>
                      <div className="obs-trace-row">
                        <button
                          type="button"
                          className="obs-trace-expand"
                          aria-expanded={isOpen}
                          onClick={() => toggleTraceExpand(trace.operationId)}
                        >
                          {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </button>
                        <button
                          type="button"
                          className="obs-trace-select"
                          onClick={() => {
                            setSelectedTraceId(trace.operationId);
                            setSelectedSpanId(trace.spans[trace.spans.length - 1]?.id ?? null);
                            setExpandedTraces((prev) => ({ ...prev, [trace.operationId]: true }));
                          }}
                        >
                          <span className={`obs-status-dot status-${trace.status}`} />
                          <div className="obs-trace-label">
                            <strong>{trace.friendlyTitle}</strong>
                            <small>
                              <code>{trace.operationId.slice(0, 8)}</code>
                              <span>{trace.foldedCount} spans</span>
                              {trace.collapsedNoiseCount > 0 && <em>-{trace.collapsedNoiseCount} 噪音</em>}
                              {trace.retryCount > 0 && <em className="warn">重试 ×{trace.retryCount}</em>}
                            </small>
                          </div>
                          <div className="obs-trace-right">
                            {trace.totalTokens.total > 0 && (
                              <span className="obs-micro-tok">{formatTokenCount(trace.totalTokens.total)} tok</span>
                            )}
                            <span className="obs-micro-dur">{formatDurationCompact(trace.durationMs)}</span>
                            <time>{formatClockTime(trace.endMs)}</time>
                          </div>
                        </button>
                      </div>

                      {isOpen && (
                        <div className="obs-span-list">
                          {trace.spans.map((span) => {
                            const spanSelected = activeSpan?.id === span.id;
                            const offsetPct =
                              trace.durationMs > 0
                                ? Math.max(0, Math.min(92, ((span.startMs - trace.startMs) / traceSpanMs) * 100))
                                : 0;
                            const widthPct =
                              trace.durationMs > 0 && span.durationMs > 0
                                ? Math.max(4, Math.min(100 - offsetPct, (span.durationMs / traceSpanMs) * 100))
                                : 6;

                            return (
                              <button
                                key={span.id}
                                type="button"
                                className={`obs-span-row lv-${span.level} ${spanSelected ? "selected" : ""}`}
                                onClick={() => {
                                  setSelectedTraceId(trace.operationId);
                                  setSelectedSpanId(span.id);
                                }}
                              >
                                <div className="obs-span-info">
                                  <span className={`obs-scope-dot scope-${span.scope}`} />
                                  <span className="obs-span-step">{span.friendlyStep}</span>
                                  {span.repeatCount > 1 && <em className="obs-burst-pill">×{span.repeatCount}</em>}
                                  {span.progress && (
                                    <em className="obs-prog-pill">
                                      {span.progress.current}/{span.progress.total}
                                    </em>
                                  )}
                                  {span.modelDetails && span.modelDetails.attempt > 1 && (
                                    <em className="obs-retry-pill">
                                      Retry {span.modelDetails.attempt}/{span.modelDetails.maxAttempts}
                                    </em>
                                  )}
                                </div>
                                <div className="obs-gantt-track" aria-hidden="true">
                                  {span.modelTiming ? (
                                    <div
                                      className="obs-gantt-bar phased"
                                      style={{ left: `${offsetPct}%`, width: `${widthPct}%` }}
                                    >
                                      <span
                                        className="seg-headers"
                                        style={{ flexGrow: Math.max(0.05, span.modelTiming.headersMs) }}
                                      />
                                      <span
                                        className="seg-thinking"
                                        style={{ flexGrow: Math.max(0.05, span.modelTiming.thinkingMs) }}
                                      />
                                      <span
                                        className="seg-stream"
                                        style={{ flexGrow: Math.max(0.05, span.modelTiming.streamMs) }}
                                      />
                                    </div>
                                  ) : (
                                    <div
                                      className={`obs-gantt-bar lv-${span.level}`}
                                      style={{ left: `${offsetPct}%`, width: `${widthPct}%` }}
                                    />
                                  )}
                                </div>
                                <span className="obs-span-dur">
                                  {span.durationMs > 0 ? formatDurationCompact(span.durationMs) : formatClockTime(span.endMs)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="obs-empty-card compact">
                  <TerminalSquare size={20} />
                  <strong>当前筛选条件下无匹配链路</strong>
                </div>
              )}
            </div>
          ) : (
            <div className="obs-stream-table">
              {filteredSpans.length > 0 ? (
                filteredSpans.map((span) => {
                  const spanSelected = activeSpan?.id === span.id;
                  return (
                    <button
                      key={span.id}
                      type="button"
                      className={`obs-stream-row lv-${span.level} ${spanSelected ? "selected" : ""}`}
                      onClick={() => {
                        setSelectedTraceId(span.operationId);
                        setSelectedSpanId(span.id);
                      }}
                    >
                      <time>{formatClockTime(span.endMs)}</time>
                      <span className={`obs-scope-tag scope-${span.scope}`}>{logScopeLabel(span.scope)}</span>
                      <span className="obs-stream-msg">{span.cleanMessage}</span>
                      {span.repeatCount > 1 && <em className="obs-burst-pill">×{span.repeatCount}</em>}
                      <span className="obs-span-dur">
                        {span.durationMs > 0 ? formatDurationCompact(span.durationMs) : "--"}
                      </span>
                    </button>
                  );
                })
              ) : (
                <div className="obs-empty-card compact">
                  <TerminalSquare size={20} />
                  <strong>无匹配日志事件</strong>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Pane: Deep Span Inspector */}
        <SpanInspector
          trace={activeTrace}
          span={activeSpan}
          stoppingId={stoppingId}
          onForceStop={onForceStop}
        />
      </section>
    </div>
  );
}

/* ============================================================================
 * Top-Level Dual-Mode Logs Observatory Container
 * ========================================================================== */

export function LogsObservatory({
  snapshot,
  mode,
  onModeChange,
  autoRefresh,
  onToggleAutoRefresh,
  onReload,
  onForceStop,
  stoppingId,
  loadError,
  stopError,
  browserConnected,
  pluginStatus,
  liveModelStreams,
  liveStreamConnected,
  onOpenAmbientFullscreen
}: LogsObservatoryProps) {
  const [query, setQuery] = useState("");
  const [drillTraceId, setDrillTraceId] = useState<string | null>(() => {
    try {
      const pending = sessionStorage.getItem("hengzhun.inspectTraceId");
      if (pending) {
        sessionStorage.removeItem("hengzhun.inspectTraceId");
        return pending;
      }
    } catch {
      // ignore
    }
    return null;
  });

  const model = useMemo(() => buildLogsObservatoryModel(snapshot), [snapshot]);
  const activeOps = snapshot?.activeOperations ?? [];

  const handleInspectInEngineerMode = (operationId: string) => {
    setDrillTraceId(operationId);
    onModeChange("detailed");
  };

  return (
    <div className="desktop-page-body obs-logs-page">
      {/* Unified Command Bar */}
      <section className="obs-command-bar" aria-label="运行日志视图切换与检索">
        <div className="obs-persona-tabs" role="tablist" aria-label="日志视图模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "concise"}
            className={mode === "concise" ? "active" : ""}
            onClick={() => onModeChange("concise")}
          >
            <Sparkles size={14} />
            <div>
              <strong>实况视图</strong>
              <small>面向普通用户</small>
            </div>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "detailed"}
            className={mode === "detailed" ? "active" : ""}
            onClick={() => onModeChange("detailed")}
          >
            <TerminalSquare size={14} />
            <div>
              <strong>工程观测台</strong>
              <small>面向专业工程师</small>
            </div>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "ambient"}
            className={mode === "ambient" ? "active" : ""}
            onClick={() => (onOpenAmbientFullscreen ? onOpenAmbientFullscreen() : onModeChange("ambient"))}
            title="以独立全屏视图打开氛围工坊"
          >
            <Compass size={14} />
            <div>
              <strong>氛围工坊 ↗</strong>
              <small>全屏精密计量台</small>
            </div>
          </button>
        </div>

        {mode !== "ambient" && (
          <label className="obs-search-field">
            <Search size={14} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={mode === "concise" ? "搜索任务名称、结果或异常说明…" : "搜索 Trace ID、模型名、步骤或日志消息…"}
            />
            {query && (
              <button type="button" className="obs-search-clear" onClick={() => setQuery("")} aria-label="清空搜索">
                <X size={12} />
              </button>
            )}
          </label>
        )}

        <div className="obs-bar-actions" style={mode === "ambient" ? { marginLeft: "auto" } : undefined}>
          {(() => {
            const activeStreamCount = (liveModelStreams ?? []).filter((s) => !isTerminalModelStreamPhase(s.phase)).length;
            const busyCount = activeOps.length + activeStreamCount;
            return (
              <span className={`obs-live-badge ${busyCount > 0 ? "running" : "idle"}`}>
                <i />
                {activeStreamCount > 0
                  ? `流式推理 ${activeStreamCount}`
                  : activeOps.length > 0
                    ? `运行中 ${activeOps.length}`
                    : "待命"}
              </span>
            );
          })()}
          <button
            type="button"
            className={`obs-bar-btn ${autoRefresh ? "active" : ""}`}
            onClick={onToggleAutoRefresh}
          >
            <RefreshCw size={13} />
            <span>自动刷新</span>
          </button>
          <button type="button" className="obs-bar-btn icon-only" title="立即刷新" onClick={onReload}>
            <RefreshCw size={14} />
          </button>
        </div>
      </section>

      {loadError && (
        <div className="obs-alert-banner">
          <AlertTriangle size={14} />
          <span>日志刷新失败：{loadError}</span>
          <button type="button" onClick={onReload}>重试</button>
        </div>
      )}
      {stopError && (
        <div className="obs-alert-banner">
          <AlertTriangle size={14} />
          <span>{stopError}</span>
        </div>
      )}

      {mode === "concise" ? (
        <UserLiveView
          traces={model.traces}
          metrics={model.metrics}
          activeOperations={activeOps}
          liveModelStreams={liveModelStreams}
          query={query}
          stoppingId={stoppingId}
          onForceStop={onForceStop}
          onInspectInEngineerMode={handleInspectInEngineerMode}
        />
      ) : mode === "ambient" ? (
        <AmbientMonitorView
          traces={model.traces}
          foldedStream={model.foldedStream}
          metrics={model.metrics}
          activeOperations={activeOps}
          liveModelStreams={liveModelStreams}
          pluginStatus={pluginStatus}
          browserConnected={browserConnected}
          liveStreamConnected={liveStreamConnected}
          stoppingId={stoppingId}
          onForceStop={onForceStop}
          onInspectTrace={handleInspectInEngineerMode}
        />
      ) : (
        <EngineerObservatoryView
          key={drillTraceId ?? "default"}
          traces={model.traces}
          foldedStream={model.foldedStream}
          metrics={model.metrics}
          liveModelStreams={liveModelStreams}
          query={query}
          initialSelectedTraceId={drillTraceId}
          stoppingId={stoppingId}
          onForceStop={onForceStop}
        />
      )}
    </div>
  );
}
