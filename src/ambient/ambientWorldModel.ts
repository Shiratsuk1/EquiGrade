import type { PluginPhase, PluginStatus } from "../../shared/electron";
import {
  isTerminalModelStreamPhase,
  type ActiveOperation,
  type LiveModelStreamPhase,
  type LiveModelStreamTelemetry,
  type SystemLogEntry
} from "../../shared/types";
import type {
  FoldedSpan,
  ObservatoryMetrics,
  ScoreSegmentSummary,
  SiteProbeItem,
  TraceGroup
} from "../logsObservatoryModel";

export type AmbientViewId = "optical-bench" | "verdict-matrix" | "metrology-strip";

export type OpticalChamberId = "standby" | "preflight" | "perceive" | "judge" | "arbiter" | "seal" | "error";

export type OpticalPathMode = "idle" | "standard" | "arbiter" | "fast_blank" | "fast_full" | "error";

export interface PhaseArcSlot {
  id: string;
  label: string;
  shortCode: string;
  angleDeg: number;
  phases: PluginPhase[];
}

export const PHASE_ARC_SLOTS: PhaseArcSlot[] = [
  { id: "standby", label: "待命", shortCode: "00", angleDeg: -27, phases: ["disconnected", "idle", "paused", "completed", "skipped"] },
  { id: "preflight", label: "预检", shortCode: "01", angleDeg: -18, phases: ["handshaking", "preflight", "ready"] },
  { id: "extract", label: "取像", shortCode: "02", angleDeg: -9, phases: ["extracting"] },
  { id: "grade", label: "审阅", shortCode: "03", angleDeg: 0, phases: ["grading"] },
  { id: "write", label: "写分", shortCode: "04", angleDeg: 9, phases: ["writing_score", "submitting"] },
  { id: "verify", label: "回读", shortCode: "05", angleDeg: 18, phases: ["verifying"] },
  { id: "next", label: "翻页", shortCode: "06", angleDeg: 27, phases: ["navigating_next"] }
];

export interface ChamberTelemetry {
  id: "perceive" | "judge" | "arbiter" | "seal";
  code: string;
  title: string;
  subtitle: string;
  eventCount: number;
  active: boolean;
  activeStreamCount: number;
  lastStepLabel?: string;
  lastDurationMs?: number;
  lastModelName?: string;
  liveStream?: LiveModelStreamTelemetry;
}

export function formatLiveStreamPhaseLabel(phase: LiveModelStreamPhase): string {
  switch (phase) {
    case "connecting":
      return "连接中";
    case "headers":
      return "首包就绪";
    case "thinking":
      return "深度思考";
    case "streaming":
      return "流式生成";
    case "done":
    case "completed":
      return "已完成";
    case "error":
    case "failed":
      return "已中断";
    default:
      return "待命";
  }
}

export interface SealedVerdictSnapshot {
  operationId: string;
  title: string;
  score: number;
  maxScore: number;
  verified?: boolean;
  requiresReview?: boolean;
  arbiterTriggered: boolean;
  fastPath: "none" | "blank" | "full_credit";
  segments: ScoreSegmentSummary[];
  timestampMs: number;
}

export interface VerdictMatrixItem {
  operationId: string;
  title: string;
  shortLabel: string;
  status: TraceGroup["status"];
  score?: number;
  maxScore?: number;
  scoreRatio: number;
  verified?: boolean;
  requiresReview?: boolean;
  arbiterTriggered: boolean;
  durationMs: number;
  modelCallCount: number;
  segments: ScoreSegmentSummary[];
  timestampMs: number;
}

export interface EventPulsePoint {
  id: string;
  operationId: string;
  tNorm: number;
  timestampMs: number;
  repeatCount: number;
  level: SystemLogEntry["level"];
  scope: SystemLogEntry["scope"];
  label: string;
}

export interface ModelLatencyBarPoint {
  id: string;
  operationId: string;
  timestampMs: number;
  model: string;
  routeLabel: string;
  headersMs: number;
  thinkingMs: number;
  streamMs: number;
  totalMs: number;
  failed: boolean;
  retries: number;
  isLive?: boolean;
  livePhase?: LiveModelStreamPhase;
  receivedChars?: number;
  charsPerSec?: number;
}

export interface TokenRatePoint {
  id: string;
  operationId: string;
  timestampMs: number;
  tokPerSec: number;
  totalTokens: number;
  reasoningTokens: number;
  isLive: boolean;
}

export interface ChoreographyBeat {
  id: string;
  operationId: string;
  chamber: OpticalChamberId;
  pathMode: OpticalPathMode;
  level: SystemLogEntry["level"];
  label: string;
  repeatCount: number;
  createdAtMs: number;
}

export interface AmbientWorldSnapshot {
  isRunning: boolean;
  liveStreamConnected: boolean;
  activeChamber: OpticalChamberId;
  pathMode: OpticalPathMode;
  phaseSlotIndex: number;
  phaseAngleDeg: number;
  phaseLabel: string;
  adapterLabel: string;
  pageKeyLabel?: string;
  questionLabel?: string;
  siteProbes: SiteProbeItem[];
  chambers: {
    perceive: ChamberTelemetry;
    judge: ChamberTelemetry;
    arbiter: ChamberTelemetry;
    seal: ChamberTelemetry;
  };
  latestVerdict: SealedVerdictSnapshot | null;
  liveModelStreams: LiveModelStreamTelemetry[];
  activeModelName?: string;
  activeOperationLabel?: string;
  activeProgressPercent?: number;
  /** 0..1 ratio of reasoning tokens vs total output+reasoning, strictly from real usage/streams */
  reasoningFillRatio: number;
  /** Real 3-phase timing proportions (sum to 1 when hasTimingData is true, all 0 when false) */
  hasTimingData: boolean;
  avgTotalTimingMs: number;
  timingShares: {
    headers: number;
    thinking: number;
    stream: number;
  };
  /** Live throughput in tok/s — strictly 0 when no model stream is active. */
  currentTokPerSec: number;
  /** Historical average throughput in tok/s from completed model calls. */
  historicalAvgTokPerSec: number;
  /** Aggregate live stream metrics across all active in-flight model streams (strictly 0 when idle). */
  liveCharsPerSec: number;
  liveReceivedChars: number;
  liveReasoningChars: number;
  liveOutputChars: number;
  liveTtfbMs?: number;
  liveElapsedMs?: number;
  livePhase?: LiveModelStreamPhase;
  verdictItems: VerdictMatrixItem[];
  eventPulses: EventPulsePoint[];
  modelLatencyBars: ModelLatencyBarPoint[];
  tokenRatePoints: TokenRatePoint[];
  timeWindowLabel: string;
  counters: {
    traces: number;
    gradingCompleted: number;
    modelCalls: number;
    arbiterCount: number;
    collapsedNoise: number;
    reasoningTokens: number;
    completionTokens: number;
    activeOps: number;
  };
}

const PERCEIVE_PATTERNS = [
  "student_image_preprocess",
  "nextgen_blind_perception",
  "small_question_blank_layout",
  "small_question_blind_transcription",
  "small_question_reconstruction",
  "large_question_layout_detection",
  "rubric_structure",
  "rubric_model_call",
  "prepare_materials",
  "pipeline:image_extracted",
  "legacy_evidence_extraction"
];

const ARBITER_PATTERNS = [
  "nextgen_conflict_arbiter",
  "nextgen_arbiter",
  "small_question_escalated_review",
  "unreadable_local_review",
  "local_numeric_answer_review",
  "local_numeric_review",
  "large_question_visual_review",
  "pipeline:page_review_flagged",
  "pipeline:page_marked_excellent",
  "legacy_unreadable_review",
  "legacy_numeric_review"
];

const JUDGE_PATTERNS = [
  "nextgen_rubric_judge",
  "score_point_audit",
  "final_answer_authority_decision",
  "small_question_skeptic_assessment",
  "small_question_grading",
  "large_question_answer_triage",
  "large_question_point_review",
  "large_question_responses_agent",
  "rubric_validation",
  "rubric_refinement",
  "rubric_calibration",
  "process_audit",
  "history_answer_annotation",
  "cohort_learning_analytics",
  "legacy_direct_visual_grading",
  "legacy_final_answer",
  "legacy_process_review"
];

const SEAL_PATTERNS = [
  "subquestion_score",
  "grading_completed",
  "pipeline:grading_completed",
  "pipeline:score_writing",
  "pipeline:page_completed",
  "regraded_record_saved",
  "rubric_ready",
  "rubric_refined",
  "template_saved",
  "template_updated"
];

const PREFLIGHT_PATTERNS = [
  "pipeline:plugin_preflight",
  "pipeline:pipeline_phase",
  "pipeline:pipeline_started",
  "connection_test",
  "connection_ready"
];

function matchesAny(value: string, patterns: string[]): boolean {
  const lower = value.toLowerCase();
  return patterns.some((p) => lower.includes(p));
}

export function classifyStepToChamber(step: string, routeKey?: string, level?: SystemLogEntry["level"]): OpticalChamberId {
  if (level === "error" || step.includes("_failed") || step.includes("rejected")) {
    return "error";
  }
  const probe = `${step} ${routeKey ?? ""}`;
  if (matchesAny(probe, ARBITER_PATTERNS)) return "arbiter";
  if (matchesAny(probe, SEAL_PATTERNS)) return "seal";
  if (matchesAny(probe, PERCEIVE_PATTERNS)) return "perceive";
  if (matchesAny(probe, JUDGE_PATTERNS)) return "judge";
  if (matchesAny(probe, PREFLIGHT_PATTERNS)) return "preflight";
  return "standby";
}

function detectFastPath(message: string): "none" | "blank" | "full_credit" {
  if (/空白卷|白卷/.test(message)) return "blank";
  if (/满分快通|精确满分/.test(message)) return "full_credit";
  return "none";
}

function resolveSiteProbes(
  pluginStatus: PluginStatus | undefined,
  metrics: ObservatoryMetrics
): SiteProbeItem[] {
  if (pluginStatus?.connected) {
    const caps = pluginStatus.capabilities;
    const isDisconnected = pluginStatus.phase === "disconnected" || pluginStatus.phase === "handshaking";
    const statusOf = (flag: boolean): SiteProbeItem["status"] => (isDisconnected ? "unknown" : flag ? "ok" : "missing");
    return [
      { key: "container", label: "答卷容器", status: statusOf(caps.answerImage) },
      { key: "pageKey", label: "页面标识", status: pluginStatus.pageKey ? "ok" : isDisconnected ? "unknown" : "missing" },
      { key: "canvas", label: "答卷画布", status: statusOf(caps.answerImage) },
      { key: "scoreInput", label: "评分框", status: statusOf(caps.scoreInput) },
      { key: "submitBtn", label: "提交按钮", status: statusOf(caps.submit) },
      { key: "nextBtn", label: "翻页按钮", status: statusOf(caps.next) }
    ];
  }
  return metrics.latestSiteProbes.items;
}

function resolvePhaseSlot(
  pluginStatus: PluginStatus | undefined,
  activeChamber: OpticalChamberId,
  isRunning: boolean
): { index: number; angleDeg: number; label: string } {
  if (pluginStatus?.connected && pluginStatus.phase !== "disconnected" && pluginStatus.phase !== "idle") {
    const idx = PHASE_ARC_SLOTS.findIndex((slot) => slot.phases.includes(pluginStatus.phase));
    if (idx >= 0) {
      return {
        index: idx,
        angleDeg: PHASE_ARC_SLOTS[idx].angleDeg,
        label: PHASE_ARC_SLOTS[idx].label
      };
    }
  }
  if (!isRunning) {
    return { index: 0, angleDeg: PHASE_ARC_SLOTS[0].angleDeg, label: "待命" };
  }
  switch (activeChamber) {
    case "preflight":
      return { index: 1, angleDeg: PHASE_ARC_SLOTS[1].angleDeg, label: "预检" };
    case "perceive":
      return { index: 2, angleDeg: PHASE_ARC_SLOTS[2].angleDeg, label: "感知" };
    case "judge":
    case "arbiter":
      return { index: 3, angleDeg: PHASE_ARC_SLOTS[3].angleDeg, label: activeChamber === "arbiter" ? "仲裁" : "审阅" };
    case "seal":
      return { index: 4, angleDeg: PHASE_ARC_SLOTS[4].angleDeg, label: "定分" };
    default:
      return { index: 0, angleDeg: PHASE_ARC_SLOTS[0].angleDeg, label: "运行中" };
  }
}

export function buildAmbientWorldSnapshot(input: {
  traces: TraceGroup[];
  foldedStream: FoldedSpan[];
  metrics: ObservatoryMetrics;
  activeOperations: ActiveOperation[];
  liveModelStreams: LiveModelStreamTelemetry[];
  pluginStatus?: PluginStatus;
  browserConnected?: boolean;
  liveStreamConnected?: boolean;
}): AmbientWorldSnapshot {
  const {
    traces,
    foldedStream,
    metrics,
    activeOperations,
    liveModelStreams,
    pluginStatus,
    browserConnected = false,
    liveStreamConnected = false
  } = input;

  const activeStreams = liveModelStreams.filter((stream) => !isTerminalModelStreamPhase(stream.phase));

  const pluginBusy = Boolean(
    pluginStatus?.connected &&
      ["preflight", "extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next"].includes(
        pluginStatus.phase
      )
  );
  const isRunning = activeOperations.length > 0 || activeStreams.length > 0 || pluginBusy;

  const chambers: AmbientWorldSnapshot["chambers"] = {
    perceive: {
      id: "perceive",
      code: "CH-I",
      title: "光学感知 · 盲读",
      subtitle: "零先验墨迹分层",
      eventCount: 0,
      active: false,
      activeStreamCount: 0
    },
    judge: {
      id: "judge",
      code: "CH-II",
      title: "标尺比对 · 判分",
      subtitle: "双视野与采分点",
      eventCount: 0,
      active: false,
      activeStreamCount: 0
    },
    arbiter: {
      id: "arbiter",
      code: "PRISM",
      title: "反洗白仲裁旁路",
      subtitle: "涂改 / 歧义独立复审",
      eventCount: 0,
      active: false,
      activeStreamCount: 0
    },
    seal: {
      id: "seal",
      code: "CH-III",
      title: "定分封印 · 回读",
      subtitle: "后端权威与防串卷",
      eventCount: 0,
      active: false,
      activeStreamCount: 0
    }
  };

  let arbiterCount = 0;

  for (const span of foldedStream) {
    const c = classifyStepToChamber(span.step, span.modelDetails?.routeKey, span.level);
    if (c === "perceive" || c === "judge" || c === "arbiter" || c === "seal") {
      const target = chambers[c];
      target.eventCount += span.repeatCount;
      if (!target.lastStepLabel) {
        target.lastStepLabel = span.friendlyStep;
        target.lastDurationMs = span.durationMs > 0 ? span.durationMs : undefined;
        target.lastModelName = span.modelDetails?.model;
      }
      if (c === "arbiter") arbiterCount += span.repeatCount;
    }
  }

  // Bind all real in-flight model streams directly to their corresponding chamber
  for (const stream of activeStreams) {
    const classified = classifyStepToChamber(stream.schemaName, stream.routeKey, "info");
    const targetChamber: "perceive" | "judge" | "arbiter" =
      classified === "perceive" || classified === "arbiter" ? classified : "judge";
    chambers[targetChamber].active = true;
    chambers[targetChamber].activeStreamCount += 1;
    if (!chambers[targetChamber].liveStream) {
      chambers[targetChamber].liveStream = stream;
      chambers[targetChamber].lastModelName = stream.model;
    }
  }

  // Determine real active chamber strictly from live state (or latest real event if idle)
  let activeChamber: OpticalChamberId = "standby";
  if (activeStreams.length > 0) {
    const lead = activeStreams[0];
    const classified = classifyStepToChamber(lead.schemaName, lead.routeKey, "info");
    activeChamber = classified === "perceive" || classified === "arbiter" ? classified : "judge";
  } else if (activeOperations.length > 0) {
    const leadOp = activeOperations[0];
    activeChamber = classifyStepToChamber(leadOp.step, undefined, "info");
    if (activeChamber === "standby") {
      activeChamber = leadOp.scope === "grading" ? "judge" : leadOp.scope === "rubric" ? "perceive" : "preflight";
    }
  } else if (pluginBusy && pluginStatus) {
    if (pluginStatus.phase === "preflight") activeChamber = "preflight";
    else if (pluginStatus.phase === "extracting") activeChamber = "perceive";
    else if (pluginStatus.phase === "grading") activeChamber = "judge";
    else if (
      pluginStatus.phase === "writing_score" ||
      pluginStatus.phase === "submitting" ||
      pluginStatus.phase === "verifying" ||
      pluginStatus.phase === "navigating_next"
    ) {
      activeChamber = "seal";
    }
  } else if (pluginStatus?.phase === "failed") {
    activeChamber = "error";
  }

  if (activeChamber === "perceive" || activeChamber === "judge" || activeChamber === "arbiter" || activeChamber === "seal") {
    chambers[activeChamber].active = true;
  }

  // Latest real sealed verdict from grading traces
  const gradingTraces = traces.filter((t) => t.category === "grading");
  let latestVerdict: SealedVerdictSnapshot | null = null;
  for (const trace of gradingTraces) {
    if (trace.scoreSummary) {
      const arbiterTriggered = trace.spans.some(
        (s) => classifyStepToChamber(s.step, s.modelDetails?.routeKey, s.level) === "arbiter"
      );
      const fastPath = trace.spans.reduce<"none" | "blank" | "full_credit">((acc, s) => {
        if (acc !== "none") return acc;
        return detectFastPath(s.message);
      }, "none");
      latestVerdict = {
        operationId: trace.operationId,
        title: trace.friendlyTitle,
        score: trace.scoreSummary.score,
        maxScore: trace.scoreSummary.maxScore,
        verified: trace.scoreSummary.verified,
        requiresReview: trace.scoreSummary.requiresReview,
        arbiterTriggered,
        fastPath,
        segments: trace.scoreSummary.segments ?? [],
        timestampMs: trace.endMs
      };
      break;
    }
  }

  // Determine real optical light path mode
  let pathMode: OpticalPathMode = "idle";
  if (activeChamber === "error") {
    pathMode = "error";
  } else if (isRunning) {
    if (activeChamber === "arbiter") pathMode = "arbiter";
    else pathMode = "standard";
  } else if (latestVerdict) {
    if (latestVerdict.fastPath === "blank") pathMode = "fast_blank";
    else if (latestVerdict.fastPath === "full_credit") pathMode = "fast_full";
    else if (latestVerdict.arbiterTriggered) pathMode = "arbiter";
    else pathMode = "idle";
  }

  const phaseSlot = resolvePhaseSlot(pluginStatus, activeChamber, isRunning);
  const siteProbes = resolveSiteProbes(pluginStatus, metrics);

  // Real reasoning ratio & 3-phase timing shares (zero fabrication when no data)
  const leadLive = activeStreams[0];
  const liveReasoningChars = activeStreams.reduce((acc, s) => acc + Math.max(0, s.reasoningChars), 0);
  const liveOutputChars = activeStreams.reduce((acc, s) => acc + Math.max(0, s.outputChars), 0);
  const liveReceivedChars = activeStreams.reduce(
    (acc, s) => acc + Math.max(0, s.receivedChars ?? (s.reasoningChars + s.outputChars)),
    0
  );
  const liveCharsPerSec = activeStreams.reduce((acc, s) => acc + Math.max(0, s.charsPerSec), 0);
  const liveTtfbMs = leadLive ? (leadLive.ttfbMs ?? leadLive.headersMs) : undefined;
  const liveElapsedMs = leadLive ? leadLive.elapsedMs : undefined;
  const livePhase = leadLive?.phase;

  let reasoningFillRatio = 0;
  if (activeStreams.length > 0 && liveReasoningChars + liveOutputChars > 0) {
    reasoningFillRatio = liveReasoningChars / (liveReasoningChars + liveOutputChars);
  } else if (metrics.tokens.completion + metrics.tokens.reasoning > 0) {
    reasoningFillRatio = metrics.tokens.reasoning / (metrics.tokens.completion + metrics.tokens.reasoning);
  }

  const computeLiveTimingBreakdown = (stream: LiveModelStreamTelemetry) => {
    const totalMs = Math.max(1, stream.elapsedMs);
    const ttfb = stream.ttfbMs ?? stream.headersMs;
    const headersMs = ttfb !== undefined ? Math.min(totalMs, Math.max(0, ttfb)) : totalMs;
    const afterHeaders = Math.max(0, totalMs - headersMs);
    let thinkingMs = 0;
    let streamMs = 0;
    if (stream.firstContentMs !== undefined) {
      thinkingMs = Math.min(afterHeaders, Math.max(0, stream.firstContentMs - headersMs));
      streamMs = Math.max(0, afterHeaders - thinkingMs);
    } else if (stream.phase === "thinking" || stream.reasoningChars > 0) {
      thinkingMs = afterHeaders;
      streamMs = 0;
    } else if (stream.phase === "streaming" || stream.outputChars > 0) {
      thinkingMs = 0;
      streamMs = afterHeaders;
    }
    return { headersMs, thinkingMs, streamMs, totalMs };
  };

  let sumTimingMs = metrics.modelCalls.avgHeadersMs + metrics.modelCalls.avgThinkingMs + metrics.modelCalls.avgStreamMs;
  let timingShares = { headers: 0, thinking: 0, stream: 0 };
  if (leadLive && leadLive.elapsedMs > 0) {
    const liveTiming = computeLiveTimingBreakdown(leadLive);
    sumTimingMs = liveTiming.totalMs;
    timingShares = {
      headers: liveTiming.headersMs / liveTiming.totalMs,
      thinking: liveTiming.thinkingMs / liveTiming.totalMs,
      stream: liveTiming.streamMs / liveTiming.totalMs
    };
  } else if (sumTimingMs > 0) {
    timingShares = {
      headers: metrics.modelCalls.avgHeadersMs / sumTimingMs,
      thinking: metrics.modelCalls.avgThinkingMs / sumTimingMs,
      stream: metrics.modelCalls.avgStreamMs / sumTimingMs
    };
  }
  const hasTimingData = sumTimingMs > 0;

  // Real Verdict Matrix items (chronological left-to-right, up to 24 recent real grading traces)
  const verdictItems: VerdictMatrixItem[] = gradingTraces
    .slice(0, 24)
    .reverse()
    .map((trace, idx) => {
      const score = trace.scoreSummary?.score;
      const maxScore = trace.scoreSummary?.maxScore;
      const scoreRatio = score !== undefined && maxScore && maxScore > 0 ? Math.max(0, Math.min(1, score / maxScore)) : 0;
      const arbiterTriggered = trace.spans.some(
        (s) => classifyStepToChamber(s.step, s.modelDetails?.routeKey, s.level) === "arbiter"
      );
      const shortMatch = trace.friendlyTitle.match(/·\s*(.+)$/);
      const shortLabel = shortMatch ? shortMatch[1].slice(-6) : `#${String(idx + 1).padStart(2, "0")}`;
      return {
        operationId: trace.operationId,
        title: trace.friendlyTitle,
        shortLabel,
        status: trace.status,
        score,
        maxScore,
        scoreRatio,
        verified: trace.scoreSummary?.verified,
        requiresReview: trace.scoreSummary?.requiresReview,
        arbiterTriggered,
        durationMs: trace.durationMs,
        modelCallCount: trace.modelCallCount,
        segments: trace.scoreSummary?.segments ?? [],
        timestampMs: trace.endMs
      };
    });

  // Real Metrology Strip Track 1: Event impulse comb (up to 80 recent spans, chronological)
  const recentSpansChron = foldedStream.slice(0, 80).reverse();
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = 0;
  for (const s of recentSpansChron) {
    if (s.endMs > 0) {
      if (s.endMs < minTs) minTs = s.endMs;
      if (s.endMs > maxTs) maxTs = s.endMs;
    }
  }
  const timeSpanMs = maxTs > minTs ? maxTs - minTs : 1;
  const eventPulses: EventPulsePoint[] = recentSpansChron.map((s, idx) => ({
    id: s.id,
    operationId: s.operationId,
    tNorm:
      maxTs > minTs && s.endMs > 0
        ? (s.endMs - minTs) / timeSpanMs
        : recentSpansChron.length > 1
          ? idx / (recentSpansChron.length - 1)
          : 0.5,
    timestampMs: s.endMs,
    repeatCount: s.repeatCount,
    level: s.level,
    scope: s.scope,
    label: s.friendlyStep
  }));

  // Real Metrology Strip Track 2: Model call 3-phase latency bars (up to 28 chronological)
  const modelSpansChron = foldedStream
    .filter((s) => Boolean(s.modelDetails))
    .slice(0, 28)
    .reverse();

  const modelLatencyBars: ModelLatencyBarPoint[] = modelSpansChron.map((s) => ({
    id: s.id,
    operationId: s.operationId,
    timestampMs: s.endMs,
    model: s.modelDetails?.model || "unknown",
    routeLabel: s.friendlyStep,
    headersMs: s.modelTiming?.headersMs ?? 0,
    thinkingMs: s.modelTiming?.thinkingMs ?? 0,
    streamMs: s.modelTiming?.streamMs ?? s.durationMs,
    totalMs: s.modelTiming?.totalMs ?? s.durationMs,
    failed: s.level === "error" || s.status === "failed",
    retries: Math.max(0, (s.modelDetails?.attempt ?? 1) - 1)
  }));

  for (const stream of activeStreams) {
    const liveTiming = computeLiveTimingBreakdown(stream);
    modelLatencyBars.push({
      id: `live-bar-${stream.callId}`,
      operationId: stream.operationId,
      timestampMs: Date.parse(stream.updatedAt) || Date.now(),
      model: stream.model,
      routeLabel: `${formatLiveStreamPhaseLabel(stream.phase)} · ${stream.routeKey ?? stream.schemaName}`,
      headersMs: liveTiming.headersMs,
      thinkingMs: liveTiming.thinkingMs,
      streamMs: liveTiming.streamMs,
      totalMs: liveTiming.totalMs,
      failed: false,
      retries: Math.max(0, stream.attempt - 1),
      isLive: true,
      livePhase: stream.phase,
      receivedChars: stream.receivedChars ?? (stream.reasoningChars + stream.outputChars),
      charsPerSec: stream.charsPerSec
    });
  }

  // Real Metrology Strip Track 3: Real token throughput steps (strictly from real model calls + live streams)
  const tokenRatePoints: TokenRatePoint[] = modelSpansChron.flatMap((s) => {
    if (!s.tokenUsage || s.durationMs <= 0) return [];
    const outputTok = s.tokenUsage.completion + s.tokenUsage.reasoning;
    const tokPerSec = Number((outputTok / (s.durationMs / 1000)).toFixed(1));
    return [
      {
        id: s.id,
        operationId: s.operationId,
        timestampMs: s.endMs,
        tokPerSec,
        totalTokens: s.tokenUsage.total,
        reasoningTokens: s.tokenUsage.reasoning,
        isLive: false
      }
    ];
  });

  if (activeStreams.length > 0 && liveCharsPerSec > 0 && leadLive) {
    // Approximate real chars/s -> display only as live telemetry tip (conservative 2.2 chars/tok for CJK+LaTeX)
    tokenRatePoints.push({
      id: `live-${leadLive.callId}`,
      operationId: leadLive.operationId,
      timestampMs: Date.parse(leadLive.updatedAt) || Date.now(),
      tokPerSec: Number((liveCharsPerSec / 2.2).toFixed(1)),
      totalTokens: Math.round(liveReceivedChars / 2.2),
      reasoningTokens: Math.round(liveReasoningChars / 2.2),
      isLive: true
    });
  }

  // Strict zero-when-idle live throughput; historical average is kept separate for caption reference.
  const currentTokPerSec = activeStreams.length > 0 && liveCharsPerSec > 0
    ? Number((liveCharsPerSec / 2.2).toFixed(1))
    : 0;
  const historicalAvgTokPerSec = metrics.modelCalls.avgTokPerSec;

  const activeTrace = traces.find((t) => t.status === "running");
  const activeOp = activeOperations[0];

  const timeWindowLabel =
    minTs < maxTs
      ? `${new Date(minTs).toLocaleTimeString("zh-CN", { hour12: false })} — ${new Date(maxTs).toLocaleTimeString("zh-CN", { hour12: false })}`
      : recentSpansChron.length > 0 && recentSpansChron[0].endMs > 0
        ? new Date(recentSpansChron[0].endMs).toLocaleTimeString("zh-CN", { hour12: false })
        : "静默待命 · 尚无采样窗口";

  return {
    isRunning,
    liveStreamConnected,
    activeChamber,
    pathMode,
    phaseSlotIndex: phaseSlot.index,
    phaseAngleDeg: phaseSlot.angleDeg,
    phaseLabel: phaseSlot.label,
    adapterLabel: pluginStatus?.connected
      ? pluginStatus.adapterName
      : browserConnected
        ? "内置阅卷页已连接"
        : "本地引擎待命",
    pageKeyLabel: pluginStatus?.pageKey
      ? pluginStatus.pageKey.includes(":")
        ? pluginStatus.pageKey.split(":").pop() || pluginStatus.pageKey
        : pluginStatus.pageKey
      : undefined,
    questionLabel: pluginStatus?.questionLabel,
    siteProbes,
    chambers,
    latestVerdict,
    liveModelStreams: activeStreams,
    activeModelName: leadLive?.model || metrics.modelCalls.latestModelName,
    activeOperationLabel: activeOp?.label || activeTrace?.friendlyTitle,
    activeProgressPercent: activeTrace?.latestProgress?.percent,
    reasoningFillRatio,
    hasTimingData,
    avgTotalTimingMs: sumTimingMs,
    timingShares,
    currentTokPerSec,
    historicalAvgTokPerSec,
    liveCharsPerSec,
    liveReceivedChars,
    liveReasoningChars,
    liveOutputChars,
    liveTtfbMs,
    liveElapsedMs,
    livePhase,
    verdictItems,
    eventPulses,
    modelLatencyBars,
    tokenRatePoints,
    timeWindowLabel,
    counters: {
      traces: metrics.traceCount,
      gradingCompleted: gradingTraces.filter((t) => t.status === "completed").length,
      modelCalls: metrics.modelCalls.count,
      arbiterCount,
      collapsedNoise: metrics.collapsedNoiseCount,
      reasoningTokens: metrics.tokens.reasoning,
      completionTokens: metrics.tokens.completion,
      activeOps: activeOperations.length
    }
  };
}

/**
 * Deterministic visual beat choreographer inspired by CrommaCode's single-landing queue.
 * - Initial historical entries are seeded silently (no fake startup fireworks).
 * - Newly arriving real events enter an ordered queue, fold consecutive identical steps into ×N,
 *   and play one clean beat at a time so parallel bursts never blur together.
 */
export class AmbientChoreographyQueue {
  private seenIds = new Set<string>();
  private initialized = false;
  private queue: ChoreographyBeat[] = [];
  private activeBeat: ChoreographyBeat | null = null;
  private beatStartedAtMs = 0;
  private readonly minBeatDurationMs: number;
  private readonly maxQueueSize: number;

  constructor(minBeatDurationMs = 260, maxQueueSize = 40) {
    this.minBeatDurationMs = minBeatDurationMs;
    this.maxQueueSize = maxQueueSize;
  }

  ingest(spans: FoldedSpan[], nowMs: number): ChoreographyBeat | null {
    if (!this.initialized) {
      for (const s of spans) this.seenIds.add(s.id);
      this.initialized = true;
      return null;
    }

    const incoming: FoldedSpan[] = [];
    for (const span of spans) {
      if (!this.seenIds.has(span.id)) {
        this.seenIds.add(span.id);
        incoming.push(span);
      }
    }
    if (this.seenIds.size > 1500) {
      const keep = new Set(spans.slice(0, 600).map((s) => s.id));
      this.seenIds = keep;
    }

    // Spans are newest-first; enqueue oldest-new first for chronological playback
    incoming.reverse();
    for (const span of incoming) {
      const chamber = classifyStepToChamber(span.step, span.modelDetails?.routeKey, span.level);
      const fastPath = detectFastPath(span.message);
      const pathMode: OpticalPathMode =
        chamber === "error"
          ? "error"
          : chamber === "arbiter"
            ? "arbiter"
            : fastPath === "blank"
              ? "fast_blank"
              : fastPath === "full_credit"
                ? "fast_full"
                : "standard";

      const tail = this.queue[this.queue.length - 1];
      if (tail && tail.chamber === chamber && tail.label === span.friendlyStep && tail.level === span.level) {
        tail.repeatCount += span.repeatCount;
      } else {
        this.queue.push({
          id: span.id,
          operationId: span.operationId,
          chamber,
          pathMode,
          level: span.level,
          label: span.friendlyStep,
          repeatCount: span.repeatCount,
          createdAtMs: nowMs
        });
        if (this.queue.length > this.maxQueueSize) {
          this.queue.shift();
        }
      }
    }

    return this.tick(nowMs);
  }

  tick(nowMs: number): ChoreographyBeat | null {
    // Dynamically accelerate cadence under high real queue backlog (like CrommaCode's lively burst replay)
    const adaptiveInterval =
      this.queue.length >= 12
        ? Math.max(95, Math.round(this.minBeatDurationMs * 0.42))
        : this.queue.length >= 4
          ? Math.max(145, Math.round(this.minBeatDurationMs * 0.65))
          : this.minBeatDurationMs;
    if (this.activeBeat && nowMs - this.beatStartedAtMs >= adaptiveInterval) {
      this.activeBeat = null;
    }
    if (!this.activeBeat && this.queue.length > 0) {
      this.activeBeat = this.queue.shift() ?? null;
      this.beatStartedAtMs = nowMs;
      return this.activeBeat;
    }
    return null;
  }

  get currentBeat(): ChoreographyBeat | null {
    return this.activeBeat;
  }

  get backlogCount(): number {
    return this.queue.length;
  }

  beatProgress(nowMs: number): number {
    if (!this.activeBeat) return 0;
    return Math.max(0, Math.min(1, (nowMs - this.beatStartedAtMs) / this.minBeatDurationMs));
  }

  hasPendingMotion(): boolean {
    return this.activeBeat !== null || this.queue.length > 0;
  }

  drainSilent(): void {
    this.queue.length = 0;
    this.activeBeat = null;
  }
}
