import { cleanPipelineError, isConciseLogEntry } from "../shared/pipelineEvents";
import type {
  ActiveOperation,
  ModelCallLogDetails,
  SystemLogEntry,
  SystemLogLevel,
  SystemLogSnapshot
} from "../shared/types";
import { systemLogScopeLabels } from "../shared/uiConstants";

export type LogViewMode = "concise" | "detailed" | "ambient";

export type TraceCategory =
  | "grading"
  | "analytics"
  | "rubric"
  | "connection"
  | "site"
  | "storage"
  | "other";

export type TraceStatus = "running" | "completed" | "failed" | "warning" | "stopped";

export interface SiteProbeItem {
  key: "container" | "pageKey" | "canvas" | "scoreInput" | "submitBtn" | "nextBtn";
  label: string;
  status: "ok" | "missing" | "unknown";
  detail?: string;
}

export interface SiteProbeSnapshot {
  updatedAt?: string;
  overall: "healthy" | "degraded" | "unknown";
  items: SiteProbeItem[];
  sourceMessage?: string;
}

export interface ThreePhaseTiming {
  totalMs: number;
  headersMs: number;
  thinkingMs: number;
  streamMs: number;
  charsPerSec?: number;
}

export interface TokenBreakdown {
  prompt: number;
  reasoning: number;
  completion: number;
  total: number;
}

export interface ProgressSnapshot {
  current: number;
  total: number;
  percent: number;
  stageText?: string;
}

export interface ScoreSegmentSummary {
  id: string;
  score: number;
  maxScore: number;
}

export interface ScoreSummary {
  score: number;
  maxScore: number;
  verified?: boolean;
  requiresReview?: boolean;
  segments?: ScoreSegmentSummary[];
}

export interface FoldedSpan {
  id: string;
  operationId: string;
  scope: SystemLogEntry["scope"];
  step: string;
  friendlyStep: string;
  level: SystemLogLevel;
  status: SystemLogEntry["status"];
  message: string;
  cleanMessage: string;
  embeddedPayload?: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  repeatCount: number;
  isPollingBurst: boolean;
  entries: SystemLogEntry[];
  primaryEntry: SystemLogEntry;
  modelDetails?: ModelCallLogDetails;
  modelTiming?: ThreePhaseTiming;
  tokenUsage?: TokenBreakdown;
  progress?: ProgressSnapshot;
  siteProbes?: SiteProbeItem[];
}

export interface TraceStageNode {
  id: string;
  label: string;
  status: "completed" | "running" | "warning" | "failed" | "pending";
  detail?: string;
  durationMs?: number;
}

export interface TraceGroup {
  operationId: string;
  title: string;
  friendlyTitle: string;
  friendlySummary: string;
  remediationHint?: string;
  category: TraceCategory;
  scope: SystemLogEntry["scope"];
  status: TraceStatus;
  startMs: number;
  endMs: number;
  durationMs: number;
  spans: FoldedSpan[];
  rawCount: number;
  foldedCount: number;
  collapsedNoiseCount: number;
  modelCallCount: number;
  retryCount: number;
  errorCount: number;
  warningCount: number;
  totalTokens: TokenBreakdown;
  latestProgress?: ProgressSnapshot;
  scoreSummary?: ScoreSummary;
  siteProbes?: SiteProbeItem[];
  stageNodes: TraceStageNode[];
  activeOperation?: ActiveOperation;
  conciseRelevant: boolean;
  searchIndex: string;
}

export interface HistogramBucket {
  index: number;
  startMs: number;
  endMs: number;
  label: string;
  fullRangeLabel: string;
  success: number;
  info: number;
  warning: number;
  error: number;
  total: number;
}

export interface ModelBreakdownItem {
  model: string;
  calls: number;
  successCount: number;
  failedCount: number;
  avgDurationMs: number;
  totalTokens: number;
}

export interface RouteBreakdownItem {
  routeKey: string;
  label: string;
  calls: number;
  failedCount: number;
  avgDurationMs: number;
}

export interface ObservatoryMetrics {
  totalRawEntries: number;
  totalFoldedSpans: number;
  collapsedNoiseCount: number;
  traceCount: number;
  activeCount: number;
  completedCount: number;
  failedCount: number;
  warningCount: number;
  stoppedCount: number;
  healthRate: number;
  modelCalls: {
    count: number;
    successCount: number;
    failedCount: number;
    successRate: number;
    totalRetries: number;
    totalImagesSent: number;
    latestModelName?: string;
    avgTokPerSec: number;
    avgCharsPerSec: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    avgHeadersMs: number;
    avgThinkingMs: number;
    avgStreamMs: number;
    byModel: ModelBreakdownItem[];
    byRoute: RouteBreakdownItem[];
    errorClasses: Array<{ key: string; label: string; count: number }>;
  };
  tokens: TokenBreakdown & { reasoningRatio: number };
  latestSiteProbes: SiteProbeSnapshot;
  histogram: HistogramBucket[];
  histogramMode: "linear" | "session";
}

export interface ObservatoryModel {
  traces: TraceGroup[];
  foldedStream: FoldedSpan[];
  metrics: ObservatoryMetrics;
}

const SITE_PROBE_DEFINITIONS: Array<{
  key: SiteProbeItem["key"];
  label: string;
  pattern: RegExp;
}> = [
  { key: "container", label: "答卷容器", pattern: /答卷容器/ },
  { key: "pageKey", label: "页面标识", pattern: /页面标识/ },
  { key: "canvas", label: "答卷画布", pattern: /答卷图片|画布/ },
  { key: "scoreInput", label: "分数输入框", pattern: /分数输入框|评分框/ },
  { key: "submitBtn", label: "提交按钮", pattern: /提交按钮/ },
  { key: "nextBtn", label: "翻页按钮", pattern: /下一份按钮|翻页/ }
];

const ERROR_CLASS_LABELS: Record<string, string> = {
  transport_failure: "网络传输失败",
  timeout: "请求超时",
  terminated: "连接中断",
  http_error: "HTTP 状态异常",
  invalid_json: "非合法 JSON",
  schema_mismatch: "结构校验不匹配",
  latex_protocol_error: "公式协议异常",
  missing_evidence: "缺少卷面证据",
  unknown: "未分类异常"
};

const STEP_FRIENDLY_LABELS: Record<string, string> = {
  model_call: "模型推理调用",
  connection_test: "测试模型连通性",
  connection_ready: "模型连接就绪",
  connection_failed: "模型连接异常",
  cohort_learning_analytics: "班级学情讲评生成",
  history_answer_annotation: "批量答卷逐份分析",
  operation_force_stopped: "已手动安全中止",
  template_saved: "保存评分标准",
  template_updated: "更新评分标准",
  grading_started: "开始批改答卷",
  grading_completed: "答卷批改完成",
  rubric_parse: "识别评分标准",
  "pipeline:pipeline_started": "启动自动阅卷流水线",
  "pipeline:pipeline_completed": "本批答卷全部完成",
  "pipeline:pipeline_completed_after_skip": "跳过异常卷后完成批次",
  "pipeline:pipeline_paused": "流水线已安全暂停",
  "pipeline:pipeline_calibration_paused": "试评定标样本已完成",
  "pipeline:pipeline_force_stopped": "已手动停止流水线",
  "pipeline:plugin_preflight_completed": "阅卷网页控件检测通过",
  "pipeline:plugin_preflight_failed": "阅卷网页控件未就绪",
  "pipeline:image_extracted": "提取当前学生答卷图像",
  "pipeline:grading_completed": "完成智能评分",
  "pipeline:score_writing": "写入网页评分框",
  "pipeline:page_completed": "写分并回读核验通过",
  "pipeline:page_review_flagged": "标记存疑复核项",
  "pipeline:page_marked_excellent": "卷面标记回评记号",
  "pipeline:page_retry": "自动重试当前答卷",
  "pipeline:page_failed": "当前答卷处理失败",
  "pipeline:page_skipped": "已跳过当前答卷",
  "pipeline:browser_load_failed": "阅卷网页加载失败",
  "pipeline:pipeline_phase": "检测阅卷页面与控件"
};

const MODEL_ROUTE_LABELS: Record<string, string> = {
  rubric_structure_vision: "视觉建标识别",
  rubric_structure_text: "文本建标解析",
  rubric_refinement: "评分标准完善",
  cohort_learning_analytics: "批次学情教研",
  history_answer_annotation: "逐卷作答标注",
  history_annotation_synthesis: "典型错因聚类",
  nextgen_blind_perception: "独立读卷与去噪",
  nextgen_rubric_judge: "双视野细则判分",
  nextgen_conflict_arbiter: "涂改争议复查",
  large_question_layout_detection: "大题卷面分块定位",
  large_question_answer_triage: "大题答案核验",
  large_question_responses_agent: "大题视觉批改",
  large_question_visual_review: "整页视觉复核",
  large_question_point_review: "评分点审验",
  small_question_blank_layout: "小题整卷定位初检",
  small_question_blind_transcription: "小题切片独立抄录",
  small_question_skeptic_assessment: "小题细节严格核查",
  small_question_escalated_review: "小题分歧深度复查",
  small_question_reconstruction: "小题作答还原",
  small_question_grading_vision: "小题视觉评分",
  small_question_grading_text: "小题文字评分"
};

/**
 * 将面向一线教师的日志文案中的平台哈希（如 `zhixue:9123bc8b`、`zhixue:1001`）
 * 转换为人类可读的答卷序号/尾号，严禁向教师裸露内部页面哈希。
 */
export function formatTeacherLogText(rawText: string): string {
  if (!rawText) return "";
  return rawText.replace(
    /\b(?:zhixue|ruiya|site|generic):([0-9a-zA-Z_-]{2,})\b/gi,
    (_match, token: string) => (token.length <= 6 ? `#${token}` : `尾号 ${token.slice(-4)}`)
  );
}

function parseTimestampMs(timestamp?: string): number {
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isModelCallEntry(entry: SystemLogEntry): boolean {
  return entry.scope === "model" && entry.details?.kind === "model_call";
}

export function getModelCallDetails(entry: SystemLogEntry): ModelCallLogDetails | undefined {
  if (!isModelCallEntry(entry) || !isRecord(entry.details)) return undefined;
  return entry.details as unknown as ModelCallLogDetails;
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "<0.1s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
}

export function formatDurationChinese(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "瞬间完成";
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min} 分 ${sec} 秒` : `${min} 分钟`;
}

export function formatClockTime(ms: number): string {
  if (!ms) return "--:--:--";
  return new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });
}

export function formatShortDateTime(ms: number): string {
  if (!ms) return "--";
  const d = new Date(ms);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const time = d.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
  return `${month}-${day} ${time}`;
}

export function formatTokenCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count >= 1_000) return `${(count / 1000).toFixed(2)}k`;
  return String(Math.round(count));
}

/**
 * Splits raw embedded payload (e.g. `原始响应：{...}`) out of a log message so
 * user-facing mode stays spotless while engineer mode renders formatted JSON.
 */
export function splitMessageAndPayload(rawMessage: string): {
  cleanMessage: string;
  embeddedPayload?: string;
} {
  const cleaned = cleanPipelineError(rawMessage) || rawMessage.trim();
  const markers = ["原始响应：", "原始响应:", "Raw response:"];
  for (const marker of markers) {
    const idx = cleaned.indexOf(marker);
    if (idx > 0) {
      const head = cleaned.slice(0, idx).replace(/[：:；;。\s]+$/, "").trim();
      const tail = cleaned.slice(idx + marker.length).trim();
      if (!tail) return { cleanMessage: head };
      try {
        const parsed = JSON.parse(tail);
        return { cleanMessage: head, embeddedPayload: JSON.stringify(parsed, null, 2) };
      } catch {
        return { cleanMessage: head, embeddedPayload: tail };
      }
    }
  }
  return { cleanMessage: cleaned };
}

/**
 * Extracts structured 6-probe site health status from preflight messages or events.
 */
export function parseSiteProbesFromText(
  text: string,
  allPassed = false
): SiteProbeItem[] | undefined {
  if (allPassed) {
    return SITE_PROBE_DEFINITIONS.map((def) => ({
      key: def.key,
      label: def.label,
      status: "ok"
    }));
  }
  const normalized = text.trim();
  if (!normalized) return undefined;
  const segments = normalized.split(/[；;\n]+/).map((s) => s.trim()).filter(Boolean);
  let matchedAny = false;
  const items: SiteProbeItem[] = SITE_PROBE_DEFINITIONS.map((def) => {
    const hit = segments.find((seg) => def.pattern.test(seg));
    if (hit) {
      matchedAny = true;
      const isMissing = /未找到|缺少|未检测|不可用|失败|不存在/.test(hit);
      return {
        key: def.key,
        label: def.label,
        status: isMissing ? "missing" : "ok",
        detail: hit
      };
    }
    return {
      key: def.key,
      label: def.label,
      status: "unknown"
    };
  });
  return matchedAny ? items : undefined;
}

/**
 * Parses `completed / total` progress accurately, avoiding stage prefixes like `阶段 1/3 ... 4/379`.
 */
export function extractProgressSnapshot(entry: SystemLogEntry): ProgressSnapshot | undefined {
  const details = entry.details;
  const explicitCompleted =
    details && typeof details.completed === "number" && Number.isFinite(details.completed)
      ? details.completed
      : undefined;
  const explicitTotal =
    details && typeof details.total === "number" && Number.isFinite(details.total) && details.total > 0
      ? details.total
      : undefined;

  const stageMatch = entry.message.match(/阶段\s*(\d+\s*\/\s*\d+)/);
  const stageText = stageMatch ? `阶段 ${stageMatch[1].replace(/\s+/g, "")}` : undefined;

  if (explicitCompleted !== undefined && explicitTotal !== undefined) {
    const percent = Math.max(0, Math.min(100, Math.round((explicitCompleted / explicitTotal) * 100)));
    return { current: explicitCompleted, total: explicitTotal, percent, stageText };
  }

  const ratioMatches = [...entry.message.matchAll(/(\d+)\s*\/\s*(\d+)/g)].map((m) => ({
    index: m.index ?? 0,
    current: Number(m[1]),
    total: Number(m[2])
  })).filter((item) => item.total > 0 && item.current <= item.total);

  if (!ratioMatches.length) return undefined;

  // Exclude "阶段 X/Y" when selecting item progress if another ratio exists or explicitCompleted matches.
  let chosen = ratioMatches[ratioMatches.length - 1];
  if (explicitCompleted !== undefined) {
    const exact = ratioMatches.find((m) => m.current === explicitCompleted);
    if (exact) chosen = exact;
  } else if (stageMatch && ratioMatches.length === 1) {
    // Only stage progress exists (e.g. "阶段 1/3")
    chosen = ratioMatches[0];
  }

  const percent = Math.max(0, Math.min(100, Math.round((chosen.current / chosen.total) * 100)));
  return { current: chosen.current, total: chosen.total, percent, stageText };
}

export function extractThreePhaseTiming(details?: ModelCallLogDetails): ThreePhaseTiming | undefined {
  if (!details) return undefined;
  const total = typeof details.durationMs === "number" && details.durationMs > 0 ? details.durationMs : 0;
  if (total <= 0) return undefined;

  const headersMs = Math.max(
    0,
    Math.min(total, typeof details.responseHeadersMs === "number" ? details.responseHeadersMs : 0)
  );
  const firstContent = typeof details.firstContentMs === "number" ? details.firstContentMs : headersMs;
  const thinkingMs = Math.max(0, Math.min(total - headersMs, firstContent - headersMs));
  const explicitStream = typeof details.streamDurationMs === "number" ? details.streamDurationMs : 0;
  const remaining = Math.max(0, total - headersMs - thinkingMs);
  const streamMs = explicitStream > 0 ? Math.min(remaining || explicitStream, explicitStream) : remaining;
  const charsPerSec =
    typeof details.outputChars === "number" && details.outputChars > 0 && streamMs > 50
      ? Math.round((details.outputChars / streamMs) * 1000)
      : undefined;

  return {
    totalMs: total,
    headersMs,
    thinkingMs: headersMs === 0 && thinkingMs === 0 && streamMs === total ? 0 : thinkingMs,
    streamMs,
    charsPerSec
  };
}

export function extractTokenBreakdown(details?: ModelCallLogDetails): TokenBreakdown | undefined {
  const usage = details?.usage;
  if (!usage) return undefined;
  const prompt = Math.max(0, usage.promptTokens ?? 0);
  const reasoning = Math.max(0, usage.reasoningTokens ?? 0);
  const completion = Math.max(0, usage.completionTokens ?? 0);
  const total = prompt + reasoning + completion;
  if (total <= 0) return undefined;
  return { prompt, reasoning, completion, total };
}

function isPollingOrHeartbeatEntry(entry: SystemLogEntry): boolean {
  if (entry.level === "error" || entry.status === "failed") return false;
  if (entry.step === "history_answer_annotation") return true;
  if (entry.scope === "system" && entry.status === "progress") {
    if (/正在检查|正在重新检查|等待网页|检测阅卷/.test(entry.message)) return true;
    if (entry.step === "pipeline:pipeline_phase") return true;
  }
  return false;
}

function friendlyStepLabel(entry: SystemLogEntry): string {
  const modelDetails = getModelCallDetails(entry);
  if (modelDetails) {
    return MODEL_ROUTE_LABELS[modelDetails.routeKey ?? ""] ?? MODEL_ROUTE_LABELS[modelDetails.schemaName] ?? "模型推理调用";
  }
  if (STEP_FRIENDLY_LABELS[entry.step]) return STEP_FRIENDLY_LABELS[entry.step];
  if (entry.step.startsWith("pipeline:")) {
    return `网页流水线 · ${entry.step.slice("pipeline:".length)}`;
  }
  return systemLogScopeLabels[entry.scope] ?? entry.step;
}

function isProbeFailureText(text: string): boolean {
  return /未找到.*答卷容器|缺少稳定页面标识|未找到.*分数输入框|未找到.*提交按钮|未找到.*下一份按钮/.test(text);
}

/**
 * Folds consecutive polling heartbeats or same-step progress bursts inside an operation
 * into clean visual spans, preventing 12x or 30x repetitive text walls.
 */
function foldEntriesToSpans(sortedEntries: SystemLogEntry[]): FoldedSpan[] {
  const spans: FoldedSpan[] = [];

  for (const entry of sortedEntries) {
    const ts = parseTimestampMs(entry.timestamp);
    const modelDetails = getModelCallDetails(entry);
    const modelTiming = extractThreePhaseTiming(modelDetails);
    const tokenUsage = extractTokenBreakdown(modelDetails);
    const progress = extractProgressSnapshot(entry);
    const { cleanMessage, embeddedPayload } = splitMessageAndPayload(entry.message);
    const reasonText =
      entry.details && typeof entry.details.reason === "string" ? entry.details.reason : "";
    const siteProbes =
      entry.step === "pipeline:plugin_preflight_completed"
        ? parseSiteProbesFromText("", true)
        : isProbeFailureText(cleanMessage) || isProbeFailureText(reasonText) || entry.step === "pipeline:plugin_preflight_failed"
          ? parseSiteProbesFromText(`${cleanMessage}；${reasonText}`)
          : undefined;

    const prev = spans[spans.length - 1];
    const pollingNow = isPollingOrHeartbeatEntry(entry);

    const canFoldIntoPrev =
      prev &&
      prev.operationId === entry.operationId &&
      prev.isPollingBurst &&
      pollingNow &&
      prev.scope === entry.scope &&
      ((prev.step === entry.step) ||
        (entry.scope === "system" && prev.scope === "system" && ts - prev.endMs <= 15_000)) &&
      ts - prev.endMs <= 60_000;

    if (canFoldIntoPrev) {
      prev.entries.push(entry);
      prev.repeatCount += 1;
      prev.endMs = Math.max(prev.endMs, ts);
      prev.durationMs = Math.max(0, prev.endMs - prev.startMs);
      prev.primaryEntry = entry;
      prev.message = entry.message;
      prev.cleanMessage = cleanMessage;
      prev.status = entry.status;
      if (progress) prev.progress = progress;
      continue;
    }

    const explicitDuration =
      modelTiming?.totalMs ??
      (entry.details && typeof entry.details.durationMs === "number" && entry.details.durationMs > 0
        ? entry.details.durationMs
        : 0);
    const startMs = explicitDuration > 0 && ts > explicitDuration ? ts - explicitDuration : ts;

    spans.push({
      id: entry.id,
      operationId: entry.operationId,
      scope: entry.scope,
      step: entry.step,
      friendlyStep: friendlyStepLabel(entry),
      level: entry.level,
      status: entry.status,
      message: entry.message,
      cleanMessage,
      embeddedPayload,
      startMs,
      endMs: ts,
      durationMs: explicitDuration,
      repeatCount: 1,
      isPollingBurst: pollingNow,
      entries: [entry],
      primaryEntry: entry,
      modelDetails,
      modelTiming,
      tokenUsage,
      progress,
      siteProbes
    });
  }

  // Refine zero-duration non-model spans using next span timestamp inside same trace if tiny.
  return spans;
}

function classifyTraceCategory(entries: SystemLogEntry[], active?: ActiveOperation): TraceCategory {
  if (entries.some((e) => e.step.includes("cohort_learning_analytics") || e.step === "history_answer_annotation")) {
    return "analytics";
  }
  if (entries.some((e) => e.step.includes("connection_"))) {
    return "connection";
  }
  if (entries.some((e) => e.scope === "rubric" || e.step.includes("template_"))) {
    return "rubric";
  }
  if (
    entries.some(
      (e) =>
        e.step === "pipeline:page_completed" ||
        e.step === "pipeline:image_extracted" ||
        e.step === "pipeline:grading_completed" ||
        e.scope === "grading" ||
        e.scope === "scoring"
    ) ||
    active?.scope === "grading"
  ) {
    return "grading";
  }
  if (
    entries.some(
      (e) =>
        e.scope === "system" ||
        e.step.startsWith("pipeline:")
    )
  ) {
    return "site";
  }
  if (entries.some((e) => e.scope === "storage")) return "storage";
  return "other";
}

function extractScoreSummary(entries: SystemLogEntry[]): ScoreSummary | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const details = entries[i].details;
    if (!details) continue;
    const score = typeof details.score === "number" ? details.score : undefined;
    const maxScore = typeof details.maxScore === "number" ? details.maxScore : undefined;
    if (score !== undefined && maxScore !== undefined && maxScore > 0) {
      const segments = Array.isArray(details.segments)
        ? details.segments
            .filter(isRecord)
            .flatMap((seg) =>
              typeof seg.score === "number" && typeof seg.maxScore === "number"
                ? [{ id: String(seg.id ?? ""), score: seg.score, maxScore: seg.maxScore }]
                : []
            )
        : undefined;
      return {
        score,
        maxScore,
        verified: typeof details.verified === "boolean" ? details.verified : undefined,
        requiresReview: typeof details.requiresReview === "boolean" ? details.requiresReview : undefined,
        segments: segments?.length ? segments : undefined
      };
    }
  }
  return undefined;
}

function buildFriendlyCopy(
  category: TraceCategory,
  status: TraceStatus,
  spans: FoldedSpan[],
  latestProgress: ProgressSnapshot | undefined,
  scoreSummary: ScoreSummary | undefined,
  siteProbes: SiteProbeItem[] | undefined,
  activeOperation: ActiveOperation | undefined
): { title: string; summary: string; hint?: string } {
  const lastSpan = spans[spans.length - 1];
  const firstSpan = spans[0];
  const failedSpan = [...spans].reverse().find((s) => s.level === "error" || s.status === "failed");

  if (category === "analytics") {
    const title = "班级学情讲评教案";
    if (status === "running") {
      const progressPart = latestProgress
        ? `正在分析答卷（${latestProgress.current} / ${latestProgress.total} 份，${latestProgress.percent}%）`
        : "正在整理班级作答共性与讲评教案";
      return { title, summary: progressPart };
    }
    if (status === "stopped") {
      const progressPart = latestProgress
        ? `已在处理到 ${latestProgress.current} / ${latestProgress.total} 份时按你的要求安全中止`
        : "已按你的要求安全中止生成";
      return {
        title,
        summary: progressPart,
        hint: "未影响既有批改记录，可随时在「学情讲评」重新生成。"
      };
    }
    if (status === "completed") {
      const sampleCount = lastSpan?.primaryEntry.details?.sampleCount;
      const sampleText = typeof sampleCount === "number" ? `（基于 ${sampleCount} 份有效答卷）` : "";
      return { title, summary: `班级讲评教案已生成就绪${sampleText}` };
    }
    return {
      title,
      summary: failedSpan?.cleanMessage || "学情讲评生成中途遇到异常",
      hint: "建议检查模型网络连接后，在「学情讲评」页面重试。"
    };
  }

  if (category === "connection") {
    const title = "AI 模型连通性体检";
    const modelName =
      typeof lastSpan?.primaryEntry.details?.model === "string"
        ? lastSpan.primaryEntry.details.model
        : undefined;
    if (status === "completed") {
      return {
        title,
        summary: modelName ? `模型「${modelName}」握手正常，可以开始阅卷` : "多模态模型连接正常，可以开始阅卷"
      };
    }
    if (status === "running") {
      return { title, summary: "正在向模型服务发送连通性测试请求…" };
    }
    const rawMsg = failedSpan?.message || "";
    const is404 = /404|端点不存在|knows no model/i.test(rawMsg);
    const isAuth = /401|403|api key|unauthorized/i.test(rawMsg);
    return {
      title,
      summary: is404
        ? "模型名称或接口地址未匹配（服务返回 404）"
        : isAuth
          ? "模型凭据鉴权未通过，请核对 API 密钥"
          : failedSpan?.cleanMessage || "模型服务连接测试失败",
      hint: is404
        ? "请前往「设置 → 模型凭据」确认所选模型名称与服务商地址一致。"
        : isAuth
          ? "请前往「设置 → 模型凭据」重新核对或导入可用密钥。"
          : "请检查当前网络或代理连通性后重新测试。"
    };
  }

  if (category === "site") {
    const title = "阅卷网页控件检测";
    if (siteProbes) {
      const missing = siteProbes.filter((p) => p.status === "missing");
      if (missing.length > 0) {
        return {
          title,
          summary: `检测到 ${missing.length} 项阅卷控件未就绪：${missing.map((p) => p.label).join("、")}`,
          hint: "请确认内置浏览器已登录并打开具体题目的批改作答画面，系统会自动恢复识别。"
        };
      }
      return { title, summary: "阅卷网页 6 项关键控件全部就绪，可安全自动写分" };
    }
    return {
      title,
      summary: failedSpan?.cleanMessage || lastSpan?.cleanMessage || "阅卷网页状态更新"
    };
  }

  if (category === "grading") {
    const pageTag =
      typeof firstSpan?.primaryEntry.details?.sourcePageKey === "string"
        ? firstSpan.primaryEntry.details.sourcePageKey
        : typeof firstSpan?.primaryEntry.details?.pageKey === "string"
          ? firstSpan.primaryEntry.details.pageKey
          : undefined;
    const questionLabel =
      typeof firstSpan?.primaryEntry.details?.questionLabel === "string"
        ? firstSpan.primaryEntry.details.questionLabel.trim()
        : undefined;
    const readablePageTag = questionLabel || (pageTag ? formatTeacherLogText(pageTag) : undefined);
    const title = readablePageTag ? `答卷批改 · ${readablePageTag}` : activeOperation?.label || "学生答卷自动批改";

    if (status === "running") {
      return { title, summary: lastSpan?.friendlyStep ? `当前步骤：${lastSpan.friendlyStep}` : "正在自动阅卷中…" };
    }
    if (status === "stopped") {
      return {
        title,
        summary: "已按指令安全停止，当前答卷未写入或提交分数",
        hint: "核对无误后可在阅卷工作台重新启动自动批改。"
      };
    }
    if (scoreSummary) {
      const reviewTag = scoreSummary.requiresReview ? "（已标记存疑复核）" : "";
      const verifyTag = scoreSummary.verified === false ? " · 写分待确认" : " · 写分回读一致";
      return {
        title,
        summary: `最终给分 ${scoreSummary.score} / ${scoreSummary.maxScore} 分${verifyTag}${reviewTag}`
      };
    }
    if (status === "failed") {
      return {
        title,
        summary: failedSpan?.cleanMessage || "该答卷批改未完成，已自动保护未写分",
        hint: "可切换到「工程观测台」查看模型调用耗时或失败原因。"
      };
    }
    return { title, summary: lastSpan?.cleanMessage || "答卷批改已完成" };
  }

  if (category === "rubric") {
    const title = "评分标准管理";
    return {
      title,
      summary: failedSpan?.cleanMessage || lastSpan?.cleanMessage || "评分标准已更新"
    };
  }

  return {
    title: activeOperation?.label || firstSpan?.friendlyStep || "系统运行任务",
    summary: failedSpan?.cleanMessage || lastSpan?.cleanMessage || "任务状态已记录"
  };
}

function buildStageNodes(
  category: TraceCategory,
  status: TraceStatus,
  spans: FoldedSpan[]
): TraceStageNode[] {
  if (category === "grading") {
    const hasExtract = spans.some((s) => s.step === "pipeline:image_extracted" || s.scope === "grading");
    const hasModel = spans.some((s) => s.scope === "model" || s.step.includes("grading"));
    const hasWrite = spans.some(
      (s) => s.step === "pipeline:score_writing" || s.step === "pipeline:page_completed"
    );
    const completed = status === "completed";
    const failed = status === "failed" || status === "stopped";
    return [
      { id: "extract", label: "提取答卷", status: hasExtract ? "completed" : "pending" },
      {
        id: "grade",
        label: "智能判分",
        status: completed || hasWrite ? "completed" : failed && hasModel ? "failed" : hasModel ? "running" : "pending"
      },
      {
        id: "submit",
        label: "写分核验",
        status: completed ? "completed" : failed && hasWrite ? "failed" : hasWrite ? "running" : "pending"
      }
    ];
  }

  if (category === "analytics") {
    const hasAnnotation = spans.some((s) => s.step === "history_answer_annotation");
    const hasSynthesis = spans.some(
      (s) => s.step === "cohort_learning_analytics" && s.status !== "started"
    );
    const annotationSpan = spans.find((s) => s.step === "history_answer_annotation");
    const done = status === "completed";
    const failed = status === "failed" || status === "stopped";
    return [
      {
        id: "annotate",
        label: "逐卷标注",
        status:
          done || hasSynthesis
            ? "completed"
            : failed && hasAnnotation
              ? "failed"
              : hasAnnotation
                ? "running"
                : "pending",
        detail: annotationSpan?.progress
          ? `${annotationSpan.progress.current}/${annotationSpan.progress.total}`
          : undefined
      },
      {
        id: "synthesize",
        label: "聚合教研",
        status: done ? "completed" : failed && hasSynthesis ? "failed" : hasSynthesis ? "running" : "pending"
      },
      {
        id: "ready",
        label: "讲评就绪",
        status: done ? "completed" : "pending"
      }
    ];
  }

  if (category === "connection") {
    return [
      { id: "send", label: "发起握手", status: "completed" },
      {
        id: "verify",
        label: "多模态响应",
        status: status === "completed" ? "completed" : status === "running" ? "running" : "failed"
      }
    ];
  }

  if (category === "site") {
    const failed = status === "failed";
    return [
      { id: "connect", label: "读取阅卷页", status: "completed" },
      {
        id: "probe",
        label: "6 项控件核验",
        status: failed ? "failed" : status === "running" ? "running" : "completed"
      }
    ];
  }

  // Fallback: map up to 4 distinct meaningful spans
  const deduped = spans.slice(-4);
  return deduped.map((span) => ({
    id: span.id,
    label: span.friendlyStep,
    status:
      span.status === "failed" || span.level === "error"
        ? "failed"
        : span.level === "warning"
          ? "warning"
          : span.status === "completed" || status === "completed"
            ? "completed"
            : "running",
    durationMs: span.durationMs || undefined
  }));
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

function buildHistogram(entries: SystemLogEntry[]): {
  buckets: HistogramBucket[];
  mode: "linear" | "session";
} {
  const dated = entries
    .map((entry) => ({ entry, ts: parseTimestampMs(entry.timestamp) }))
    .filter((item) => item.ts > 0)
    .sort((a, b) => a.ts - b.ts);

  if (!dated.length) return { buckets: [], mode: "linear" };

  const minTs = dated[0].ts;
  const maxTs = dated[dated.length - 1].ts;
  const spanMs = maxTs - minTs;
  const bucketCount = Math.min(32, Math.max(8, Math.min(28, dated.length)));

  // If logs span <= 90 minutes, use uniform linear time buckets (Vercel / Axiom style).
  if (spanMs <= 90 * 60 * 1000) {
    const effectiveSpan = spanMs > 0 ? Math.max(spanMs, 1000) : 60_000;
    const width = effectiveSpan / bucketCount;
    const buckets: HistogramBucket[] = Array.from({ length: bucketCount }, (_, index) => {
      const startMs = minTs + Math.floor(index * width);
      const endMs = index === bucketCount - 1 ? Math.max(maxTs, startMs + Math.ceil(width)) : minTs + Math.floor((index + 1) * width);
      return {
        index,
        startMs,
        endMs,
        label: formatClockTime(startMs).slice(0, 5),
        fullRangeLabel: `${formatClockTime(startMs)} – ${formatClockTime(endMs)}`,
        success: 0,
        info: 0,
        warning: 0,
        error: 0,
        total: 0
      };
    });

    for (const { entry, ts } of dated) {
      const rawIdx = spanMs === 0 ? bucketCount - 1 : Math.floor(((ts - minTs) / effectiveSpan) * bucketCount);
      const idx = Math.min(bucketCount - 1, Math.max(0, rawIdx));
      const b = buckets[idx];
      if (entry.level === "error" || entry.status === "failed") b.error += 1;
      else if (entry.level === "warning") b.warning += 1;
      else if (entry.level === "success" || entry.status === "completed") b.success += 1;
      else b.info += 1;
      b.total += 1;
    }

    return { buckets, mode: "linear" };
  }

  // Multi-hour / multi-day sparse desktop sessions: cluster into active minute-windows
  // so the histogram stays dense, informative, and interactive without 95% empty dead bars.
  const clusterGapMs = 5 * 60 * 1000;
  const clusters: Array<{ startMs: number; endMs: number; items: typeof dated }> = [];
  for (const item of dated) {
    const last = clusters[clusters.length - 1];
    if (last && item.ts - last.endMs <= clusterGapMs && last.items.length < 35) {
      last.endMs = item.ts;
      last.items.push(item);
    } else {
      clusters.push({ startMs: item.ts, endMs: item.ts, items: [item] });
    }
  }

  // Cap at 30 most recent active session clusters.
  const trimmed = clusters.slice(-30);
  const buckets: HistogramBucket[] = trimmed.map((cluster, index) => {
    let success = 0;
    let info = 0;
    let warning = 0;
    let error = 0;
    for (const { entry } of cluster.items) {
      if (entry.level === "error" || entry.status === "failed") error += 1;
      else if (entry.level === "warning") warning += 1;
      else if (entry.level === "success" || entry.status === "completed") success += 1;
      else info += 1;
    }
    return {
      index,
      startMs: cluster.startMs,
      endMs: Math.max(cluster.endMs, cluster.startMs + 1000),
      label: formatClockTime(cluster.startMs).slice(0, 5),
      fullRangeLabel: `${formatShortDateTime(cluster.startMs)} – ${formatClockTime(cluster.endMs)}`,
      success,
      info,
      warning,
      error,
      total: cluster.items.length
    };
  });

  return { buckets, mode: "session" };
}

/**
 * Transforms a raw `SystemLogSnapshot` into a rich dual-mode Observatory model:
 * - Trace-grouped trees (`operationId`) with folded polling/progress spans
 * - 3-phase model network timings (`headers` / `thinking` / `stream`)
 * - Token economy breakdown (`prompt` / `reasoning` / `completion`)
 * - Site probe 6-item health matrix
 * - Interactive time-bucket histogram
 */
export function buildLogsObservatoryModel(snapshot: SystemLogSnapshot | null): ObservatoryModel {
  const rawEntries = (snapshot?.entries ?? [])
    .slice()
    .sort((a, b) => parseTimestampMs(a.timestamp) - parseTimestampMs(b.timestamp));

  const activeById = new Map<string, ActiveOperation>();
  for (const op of snapshot?.activeOperations ?? []) {
    activeById.set(op.id, op);
  }

  // Group entries by operationId while also folding contiguous identical system/pipeline polls.
  const grouped = new Map<string, SystemLogEntry[]>();
  for (const entry of rawEntries) {
    const key = entry.operationId || "system";
    const bucket = grouped.get(key) ?? [];
    bucket.push(entry);
    grouped.set(key, bucket);
  }

  // Ensure active operations without entries yet still appear as live traces.
  for (const [opId, op] of activeById.entries()) {
    if (!grouped.has(opId)) {
      grouped.set(opId, [
        {
          id: `active-${opId}`,
          operationId: opId,
          timestamp: op.updatedAt || op.startedAt,
          level: "info",
          status: "progress",
          scope: op.scope,
          step: op.step,
          message: op.label,
          details: op.details
        }
      ]);
    }
  }

  const traces: TraceGroup[] = [];
  const allFoldedSpans: FoldedSpan[] = [];

  let latestSiteProbes: SiteProbeSnapshot = {
    overall: "unknown",
    items: SITE_PROBE_DEFINITIONS.map((def) => ({
      key: def.key,
      label: def.label,
      status: "unknown"
    }))
  };

  for (const [operationId, opEntries] of grouped.entries()) {
    const activeOp = activeById.get(operationId);
    const spans = foldEntriesToSpans(opEntries);
    allFoldedSpans.push(...spans);

    const startMs = Math.min(...spans.map((s) => s.startMs).filter((t) => t > 0), parseTimestampMs(activeOp?.startedAt) || Infinity);
    const endMs = Math.max(...spans.map((s) => s.endMs), parseTimestampMs(activeOp?.updatedAt) || 0);
    const safeStart = Number.isFinite(startMs) ? startMs : endMs;
    const spanDurationSum = spans.reduce((acc, s) => acc + s.durationMs, 0);
    const durationMs = Math.max(0, endMs - safeStart, spans.length === 1 ? spanDurationSum : 0);

    const isStopped = opEntries.some(
      (e) => e.step === "operation_force_stopped" || e.step === "pipeline:pipeline_force_stopped"
    );
    const hasError = opEntries.some((e) => e.level === "error" || (e.status === "failed" && !isStopped));
    const hasWarning = opEntries.some((e) => e.level === "warning");
    const lastEntry = opEntries[opEntries.length - 1];

    let status: TraceStatus;
    if (activeOp) {
      status = "running";
    } else if (isStopped) {
      status = "stopped";
    } else if (hasError) {
      status = "failed";
    } else if (lastEntry?.status === "completed" || lastEntry?.level === "success") {
      status = hasWarning ? "warning" : "completed";
    } else if (hasWarning) {
      status = "warning";
    } else {
      status = "completed";
    }

    const category = classifyTraceCategory(opEntries, activeOp);
    const primaryScope = activeOp?.scope ?? opEntries[0]?.scope ?? "system";

    let prompt = 0;
    let reasoning = 0;
    let completion = 0;
    let modelCallCount = 0;
    let retryCount = 0;
    let errorCount = 0;
    let warningCount = 0;
    let latestProgress: ProgressSnapshot | undefined;
    let traceSiteProbes: SiteProbeItem[] | undefined;

    for (const span of spans) {
      if (span.tokenUsage) {
        prompt += span.tokenUsage.prompt;
        reasoning += span.tokenUsage.reasoning;
        completion += span.tokenUsage.completion;
      }
      if (span.modelDetails) {
        modelCallCount += 1;
        if (span.modelDetails.attempt > 1) retryCount += 1;
      }
      if (span.step === "pipeline:page_retry") retryCount += 1;
      if (span.level === "error" || span.status === "failed") errorCount += 1;
      if (span.level === "warning") warningCount += 1;
      if (span.progress) latestProgress = span.progress;
      if (span.siteProbes) {
        traceSiteProbes = span.siteProbes;
        const missingCount = span.siteProbes.filter((p) => p.status === "missing").length;
        latestSiteProbes = {
          updatedAt: span.primaryEntry.timestamp,
          overall: missingCount > 0 ? "degraded" : "healthy",
          items: span.siteProbes,
          sourceMessage: span.cleanMessage
        };
      }
    }

    const scoreSummary = extractScoreSummary(opEntries);
    const friendly = buildFriendlyCopy(
      category,
      status,
      spans,
      latestProgress,
      scoreSummary,
      traceSiteProbes,
      activeOp
    );
    const stageNodes = buildStageNodes(category, status, spans);

    const conciseRelevant =
      Boolean(activeOp) ||
      opEntries.some((entry) => isConciseLogEntry(entry)) ||
      category === "analytics" ||
      category === "connection" ||
      Boolean(traceSiteProbes);

    const rawTitle =
      activeOp?.label ||
      opEntries.find((e) => e.status === "started")?.message ||
      opEntries[opEntries.length - 1]?.message ||
      friendly.title;
    const { cleanMessage: cleanRawTitle } = splitMessageAndPayload(rawTitle);

    const collapsedNoiseCount = Math.max(0, opEntries.length - spans.length);

    traces.push({
      operationId,
      title: cleanRawTitle,
      friendlyTitle: friendly.title,
      friendlySummary: friendly.summary,
      remediationHint: friendly.hint,
      category,
      scope: primaryScope,
      status,
      startMs: safeStart,
      endMs,
      durationMs,
      spans,
      rawCount: opEntries.length,
      foldedCount: spans.length,
      collapsedNoiseCount,
      modelCallCount,
      retryCount,
      errorCount,
      warningCount,
      totalTokens: {
        prompt,
        reasoning,
        completion,
        total: prompt + reasoning + completion
      },
      latestProgress,
      scoreSummary,
      siteProbes: traceSiteProbes,
      stageNodes,
      activeOperation: activeOp,
      conciseRelevant,
      searchIndex: [
        operationId,
        friendly.title,
        friendly.summary,
        cleanRawTitle,
        ...opEntries.map((e) => `${e.scope} ${e.step} ${e.message}`)
      ]
        .join(" ")
        .toLowerCase()
    });
  }

  // Sort newest trace first, with active running traces always pinned on top.
  traces.sort((a, b) => {
    if (a.status === "running" && b.status !== "running") return -1;
    if (b.status === "running" && a.status !== "running") return 1;
    return b.endMs - a.endMs;
  });

  // Sort flat folded stream newest first.
  allFoldedSpans.sort((a, b) => b.endMs - a.endMs);

  // Aggregate telemetry KPIs (LLM-first)
  const latencies: number[] = [];
  let modelCallCount = 0;
  let modelSuccess = 0;
  let modelFailed = 0;
  let totalRetries = 0;
  let totalImagesSent = 0;
  let latestModelName: string | undefined;
  let sumHeaders = 0;
  let sumThinking = 0;
  let sumStream = 0;
  let phasedCount = 0;
  let sumOutputTokens = 0;
  let sumOutputSec = 0;
  let sumCharsPerSec = 0;
  let charsPerSecCount = 0;
  const errorClassMap = new Map<string, number>();
  const modelMap = new Map<string, { calls: number; successCount: number; failedCount: number; sumDur: number; totalTokens: number }>();
  const routeMap = new Map<string, { calls: number; failedCount: number; sumDur: number }>();

  let totalPrompt = 0;
  let totalReasoning = 0;
  let totalCompletion = 0;

  for (const span of allFoldedSpans) {
    if (!latestModelName && typeof span.primaryEntry.details?.model === "string" && span.primaryEntry.details.model.trim()) {
      latestModelName = span.primaryEntry.details.model.trim();
    }
    if (span.modelDetails) {
      modelCallCount += 1;
      const md = span.modelDetails;
      if (!latestModelName && md.model) latestModelName = md.model;
      const isFailed = span.level === "error" || span.status === "failed" || Boolean(md.error);
      if (isFailed) {
        modelFailed += 1;
        const ec = md.errorClass || "unknown";
        errorClassMap.set(ec, (errorClassMap.get(ec) ?? 0) + 1);
      } else {
        modelSuccess += 1;
      }
      if (md.attempt > 1) totalRetries += md.attempt - 1;
      totalImagesSent += md.request?.images?.length ?? 0;

      const dur = span.modelTiming?.totalMs ?? md.durationMs ?? 0;
      const mKey = md.model || "unknown";
      const mStat = modelMap.get(mKey) ?? { calls: 0, successCount: 0, failedCount: 0, sumDur: 0, totalTokens: 0 };
      mStat.calls += 1;
      if (isFailed) mStat.failedCount += 1;
      else mStat.successCount += 1;
      mStat.sumDur += dur;
      mStat.totalTokens += span.tokenUsage?.total ?? 0;
      modelMap.set(mKey, mStat);

      const rKey = md.routeKey || md.schemaName || "model_call";
      const rStat = routeMap.get(rKey) ?? { calls: 0, failedCount: 0, sumDur: 0 };
      rStat.calls += 1;
      if (isFailed) rStat.failedCount += 1;
      rStat.sumDur += dur;
      routeMap.set(rKey, rStat);

      if (span.modelTiming && span.modelTiming.totalMs > 0) {
        latencies.push(span.modelTiming.totalMs);
        if (span.modelTiming.headersMs > 0 || span.modelTiming.thinkingMs > 0) {
          sumHeaders += span.modelTiming.headersMs;
          sumThinking += span.modelTiming.thinkingMs;
          sumStream += span.modelTiming.streamMs;
          phasedCount += 1;
        }
        if (span.modelTiming.charsPerSec) {
          sumCharsPerSec += span.modelTiming.charsPerSec;
          charsPerSecCount += 1;
        }
      }
      if (span.tokenUsage) {
        totalPrompt += span.tokenUsage.prompt;
        totalReasoning += span.tokenUsage.reasoning;
        totalCompletion += span.tokenUsage.completion;
        if (dur > 0) {
          sumOutputTokens += span.tokenUsage.completion + span.tokenUsage.reasoning;
          sumOutputSec += dur / 1000;
        }
      }
    } else if (span.durationMs > 0 && !span.isPollingBurst) {
      latencies.push(span.durationMs);
    }
  }

  // Fallback model name extraction from recent Chinese model progress messages (e.g. `阶段 1/3 · deepseek-v4.1-flash 逐卷标注`)
  if (!latestModelName) {
    for (const span of allFoldedSpans) {
      const m = span.message.match(/·\s*([a-zA-Z0-9._/-]{3,})\s+/);
      if (m?.[1]) {
        latestModelName = m[1];
        break;
      }
    }
  }

  latencies.sort((a, b) => a - b);

  const completedCount = traces.filter((t) => t.status === "completed").length;
  const failedCount = traces.filter((t) => t.status === "failed").length;
  const warningCount = traces.filter((t) => t.status === "warning").length;
  const stoppedCount = traces.filter((t) => t.status === "stopped").length;
  const activeCount = traces.filter((t) => t.status === "running").length;

  const settledTraces = completedCount + warningCount + failedCount;
  const healthRate =
    settledTraces > 0 ? Math.round(((completedCount + warningCount) / settledTraces) * 100) : 100;

  const totalTokens = totalPrompt + totalReasoning + totalCompletion;
  const reasoningRatio = totalTokens > 0 ? Math.round((totalReasoning / totalTokens) * 100) : 0;
  const modelSuccessRate = modelCallCount > 0 ? Math.round((modelSuccess / modelCallCount) * 100) : 100;
  const avgTokPerSec = sumOutputSec > 0 ? Number((sumOutputTokens / sumOutputSec).toFixed(1)) : 0;
  const avgCharsPerSec = charsPerSecCount > 0 ? Math.round(sumCharsPerSec / charsPerSecCount) : 0;

  const byModel: ModelBreakdownItem[] = [...modelMap.entries()]
    .sort((a, b) => b[1].calls - a[1].calls)
    .map(([model, stat]) => ({
      model,
      calls: stat.calls,
      successCount: stat.successCount,
      failedCount: stat.failedCount,
      avgDurationMs: stat.calls > 0 ? Math.round(stat.sumDur / stat.calls) : 0,
      totalTokens: stat.totalTokens
    }));

  const byRoute: RouteBreakdownItem[] = [...routeMap.entries()]
    .sort((a, b) => b[1].calls - a[1].calls)
    .map(([routeKey, stat]) => ({
      routeKey,
      label: MODEL_ROUTE_LABELS[routeKey] ?? routeKey.replace(/[_-]+/g, " "),
      calls: stat.calls,
      failedCount: stat.failedCount,
      avgDurationMs: stat.calls > 0 ? Math.round(stat.sumDur / stat.calls) : 0
    }));

  const { buckets: histogram, mode: histogramMode } = buildHistogram(rawEntries);

  return {
    traces,
    foldedStream: allFoldedSpans,
    metrics: {
      totalRawEntries: rawEntries.length,
      totalFoldedSpans: allFoldedSpans.length,
      collapsedNoiseCount: Math.max(0, rawEntries.length - allFoldedSpans.length),
      traceCount: traces.length,
      activeCount,
      completedCount,
      failedCount,
      warningCount,
      stoppedCount,
      healthRate,
      modelCalls: {
        count: modelCallCount,
        successCount: modelSuccess,
        failedCount: modelFailed,
        successRate: modelSuccessRate,
        totalRetries,
        totalImagesSent,
        latestModelName,
        avgTokPerSec,
        avgCharsPerSec,
        p50Ms: percentile(latencies, 0.5),
        p95Ms: percentile(latencies, 0.95),
        maxMs: latencies[latencies.length - 1] ?? 0,
        avgHeadersMs: phasedCount > 0 ? Math.round(sumHeaders / phasedCount) : 0,
        avgThinkingMs: phasedCount > 0 ? Math.round(sumThinking / phasedCount) : 0,
        avgStreamMs: phasedCount > 0 ? Math.round(sumStream / phasedCount) : 0,
        byModel,
        byRoute,
        errorClasses: [...errorClassMap.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([key, count]) => ({
            key,
            label: ERROR_CLASS_LABELS[key] ?? key,
            count
          }))
      },
      tokens: {
        prompt: totalPrompt,
        reasoning: totalReasoning,
        completion: totalCompletion,
        total: totalTokens,
        reasoningRatio
      },
      latestSiteProbes,
      histogram,
      histogramMode
    }
  };
}
