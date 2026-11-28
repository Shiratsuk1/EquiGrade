import { ipcRenderer } from "electron";
import type {
  PipelineControl,
  PipelineDryRunOptions,
  PipelineDryRunResult,
  PipelineStartOptions,
  PluginDiagnosticRequest,
  PluginDiagnosticTargetResult,
  PluginCapabilities,
  PluginPhase,
  PluginRequest,
  PluginResponse,
  PluginStatus,
  PluginUiPreferences,
  TargetPageInspection,
  UiFontFamily,
  UiMonoFontFamily
} from "../../shared/electron.js";
import { EMPTY_PLUGIN_STATUS } from "../../shared/electron.js";
import { getSourceAdapterDescriptor } from "../../shared/gradingPlatform.js";
import type { AnswerSourceContext, GradingResult } from "../../shared/types.js";
import {
  pluginFontStacks,
  pluginMonoFontStacks,
  pluginPhaseLabels,
  pluginThemes
} from "../../shared/uiConstants.js";
import { verifyQuestionAlignment } from "../../shared/pipelineSetup.js";
import { isTargetPluginRuntimeBlocked } from "../complianceGuard.js";
import { createGenericDataAdapter } from "./genericDataAdapter.js";
import { createMockAdapter } from "./mockAdapter.js";
import { createRuiyaAdapter } from "./ruiyaAdapter.js";
import { createZhixueAdapter } from "./zhixueAdapter.js";
import {
  assertSameAnswer,
  canCommitGradingResult,
  commitFailureMessage,
  failureRequiresPause,
  isStaleAnswerError,
  StaleAnswerError,
  type PipelineCommitStage
} from "./pipelineSafety.js";
import {
  emptyPluginCapabilities,
  hasRequiredPluginCapabilities,
  samePreflightTarget,
  sanitizePreflightResult,
  type PreflightTarget
} from "./preflightSafety.js";
import type { ExtractedAnswer, ScoreWritePayload, SiteAdapter } from "./types.js";

type GradingResponse = {
  jobId?: string;
  score: number;
  maxScore: number;
  status: string;
  requiresReview: boolean;
  scoreResolved?: boolean;
  imageHash?: string;
  result?: GradingResult;
};

type RuntimeSiteAdapter = Omit<SiteAdapter, "submitScore"> & {
  submitScore(payload: ScoreWritePayload): Promise<void | { markedExcellent?: boolean }>;
};

type BusyOperation = "pipeline" | "dry-run" | "diagnostic" | "skip";

function busyOperationLabel(operation: BusyOperation): string {
  switch (operation) {
    case "pipeline": return "自动批改流水线";
    case "dry-run": return "安全试运行";
    case "diagnostic": return "插件行为诊断";
    case "skip": return "手动跳过答卷";
  }
}

const adapters: RuntimeSiteAdapter[] = [createMockAdapter(), createZhixueAdapter(), createRuiyaAdapter(), createGenericDataAdapter()];
let adapter: RuntimeSiteAdapter = selectAdapter();
let status: PluginStatus = {
  ...EMPTY_PLUGIN_STATUS,
  connected: true,
  adapterId: adapter.manifest.id,
  adapterName: adapter.manifest.name,
  adapterVersion: adapter.manifest.version,
  phase: "handshaking",
  message: "正在检查目标网页结构",
  updatedAt: new Date().toISOString()
};
let running = false;
let busyOperation: BusyOperation | null = null;
let pauseRequested = false;
let stopRequested = false;
let skipRequested = false;
let pageGeneration = 0;
let lastObservedUrl = window.location.href;
let preflightRun: { target: PreflightTarget; promise: Promise<boolean> } | null = null;

/** 单卷写分与提交之间毫秒级同页已核验答卷快照复用窗口（绝不跨越模型批改耗时阶段、绝不跨越页面切换）。 */
const RECENT_VERIFIED_ANSWER_TTL_MS = 600;
/** 预检通过后同页背靠背启动/复检快照复用窗口。 */
const RECENT_PREFLIGHT_TTL_MS = 800;
/** 同页短时间内 inspectSetup 元数据快照复用窗口。 */
const RECENT_INSPECTION_TTL_MS = 1000;

let recentVerifiedAnswer: {
  target: PreflightTarget;
  livePageKey: string | undefined;
  answer: ExtractedAnswer;
  verifiedAt: number;
} | null = null;

let recentPreflightSnapshot: {
  target: PreflightTarget;
  adapterId: string;
  pageKey: string;
  questionLabel?: string;
  capabilities: PluginCapabilities;
  verifiedAt: number;
} | null = null;

let recentInspectionSnapshot: {
  target: PreflightTarget;
  adapterId: string;
  pageKey: string;
  inspection: TargetPageInspection;
  cachedAt: number;
} | null = null;

function clearTransientPageSnapshots() {
  recentVerifiedAnswer = null;
  recentPreflightSnapshot = null;
  recentInspectionSnapshot = null;
}

export type SubmissionRecordPayload = {
  resultId: string;
  status: "submitted_verified" | "submit_uncertain";
  adapterId: string;
  submittedScore?: number;
  submittedMaxScore?: number;
  markedExcellent?: boolean;
  pageKey?: string;
  imageHash?: string;
  verificationSummary?: string;
};

/**
 * 轻量有序异步提交审计队列：
 * - `submitted_verified` 在验证成功后入队即返回，不阻塞自动翻页热路径；
 * - 严格按入队顺序串行调用 `pipeline:record-submission`，避免并发覆写历史分片；
 * - 单条失败仅记录可审计错误事件，绝不污染后续队列；
 * - 在暂停、停止、批次完成与异常收尾时通过 `flush()` 完整排空，不丢失任何审计记录。
 */
export function createSubmissionRecordQueue(
  send: (payload: SubmissionRecordPayload) => Promise<unknown>,
  onError?: (payload: SubmissionRecordPayload, error: unknown) => void
) {
  let tail: Promise<void> = Promise.resolve();
  let pendingCount = 0;

  const enqueue = (payload: SubmissionRecordPayload): Promise<void> => {
    pendingCount += 1;
    const task = tail.then(async () => {
      try {
        await send(payload);
      } catch (error) {
        try {
          onError?.(payload, error);
        } catch {
          // Swallow telemetry errors so queue draining cannot break.
        }
      } finally {
        pendingCount -= 1;
      }
    });
    tail = task.catch(() => undefined);
    return task;
  };

  const flush = async (): Promise<void> => {
    await tail;
  };

  return {
    enqueue,
    flush,
    pendingCount: () => pendingCount
  };
}

const submissionRecordQueue = createSubmissionRecordQueue(
  (payload) => ipcRenderer.invoke("pipeline:record-submission", payload),
  (payload, error) => {
    const reason = readableRemoteError(error, "提交审计记录回写失败");
    record({
      type: "submission_record_failed",
      message: `提交审计记录回写失败：${reason}`,
      resultId: payload.resultId,
      status: payload.status,
      pageKey: payload.pageKey,
      reason
    });
  }
);

export function normalizeCalibrationLimit(options?: PipelineStartOptions): number | undefined {
  const raw = options?.pauseAfterCount;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const normalized = Math.floor(raw);
  return normalized >= 1 ? normalized : undefined;
}
let pluginPreferences: PluginUiPreferences = {
  accent: "teal",
  visible: true,
  defaultCollapsed: true,
  position: "bottom-right",
  confirmBeforeStart: true,
  material: "mica",
  motionIntensity: "comfortable",
  reduceMotion: false,
  fontFamily: "noto-sans-sc",
  monoFontFamily: "cascadia",
  fontWeight: 500,
  fontScale: 1.1,
  lineHeight: 1.5,
  letterSpacing: 0
};

function selectAdapter() {
  const currentUrl = new URL(window.location.href);
  return adapters.find((candidate) => candidate.matches(currentUrl)) ?? adapters.at(-1)!;
}

function invalidatePage(message = "正在重新检查阅卷页面") {
  pageGeneration += 1;
  lastObservedUrl = window.location.href;
  preflightRun = null;
  clearTransientPageSnapshots();
  if (running) return;
  adapter = selectAdapter();
  phase("preflight", message, {
    adapterId: adapter.manifest.id,
    adapterName: adapter.manifest.name,
    adapterVersion: adapter.manifest.version,
    capabilities: emptyPluginCapabilities(),
    pageKey: undefined
  });
}

function currentPreflightTarget() {
  const url = window.location.href;
  if (url !== lastObservedUrl) invalidatePage();
  return { generation: pageGeneration, url: window.location.href };
}

function isCurrentPreflight(target: PreflightTarget) {
  return samePreflightTarget(target, currentPreflightTarget());
}

function record(event: Record<string, unknown>) {
  ipcRenderer.send("pipeline:event", {
    adapterId: adapter.manifest.id,
    phase: status.phase,
    ...event
  });
}

function publish(patch: Partial<PluginStatus>) {
  status = {
    ...status,
    ...patch,
    capabilities: patch.capabilities ? { ...patch.capabilities } : status.capabilities,
    updatedAt: new Date().toISOString()
  };
  ipcRenderer.send("plugin:status", status);
  if (document.body && document.documentElement) updateWidget();
}

function phase(next: PluginPhase, message: string, patch: Partial<PluginStatus> = {}) {
  publish({ ...patch, phase: next, message });
  record({ type: "pipeline_phase", nextPhase: next, message, pageKey: patch.pageKey });
}

function statusLabel(value: PluginPhase) {
  return pluginPhaseLabels[value];
}

function ensureWidget() {
  let widget = document.getElementById("hengzhun-grading-plugin");
  if (widget) return widget;
  widget = document.createElement("aside");
  widget.id = "hengzhun-grading-plugin";
  widget.innerHTML = `
    <div class="hz-plugin-head"><span class="hz-plugin-mark">衡准</span><strong>阅卷插件</strong><button data-hz-collapse title="折叠插件">−</button></div>
    <div class="hz-plugin-body">
      <div class="hz-plugin-state"><i></i><span data-hz-state>连接中</span><b data-hz-score>-- / --</b></div>
      <p data-hz-message>正在连接当前网页</p>
      <div class="hz-plugin-actions"><button data-hz-start>开始批改</button><button data-hz-pause disabled>暂停</button></div>
    </div>`;
  const style = document.createElement("style");
  style.textContent = `
    #hengzhun-grading-plugin{--hz-accent:#13a8a2;--hz-accent-hover:#0d8c88;--hz-accent-soft:#e8f8f6;--hz-accent-ring:rgba(19,168,162,.14);--hz-surface:#f6fafa;--hz-filter:blur(10px) saturate(115%);--hz-font-family:"Noto Sans SC","Noto Sans CJK SC","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;--hz-mono-font-family:"Cascadia Code","Cascadia Mono",Consolas,monospace;--hz-font-weight:500;--hz-font-scale:1.1;--hz-line-height:1.5;--hz-letter-spacing:0em;position:fixed;z-index:2147483647;right:16px;bottom:16px;width:236px;border:1px solid rgba(255,255,255,.72);border-radius:9px;background:var(--hz-surface);backdrop-filter:var(--hz-filter);-webkit-backdrop-filter:var(--hz-filter);box-shadow:0 8px 20px rgba(32,41,51,.14),0 1px 2px rgba(32,41,51,.08);font-family:var(--hz-font-family);font-size:calc(12px * var(--hz-font-scale));font-weight:var(--hz-font-weight);line-height:var(--hz-line-height);color:#202933;letter-spacing:var(--hz-letter-spacing);transition:transform .22s cubic-bezier(.22,1,.36,1),box-shadow .22s cubic-bezier(.22,1,.36,1)}
    #hengzhun-grading-plugin *{box-sizing:border-box;letter-spacing:inherit}
    .hz-plugin-head{height:38px;display:flex;align-items:center;gap:7px;padding:0 9px;border-bottom:1px solid #e2e8ec}.hz-plugin-mark{padding:3px 5px;border-radius:3px;background:var(--hz-accent);color:#fff;font-size:9px;font-weight:800}.hz-plugin-head strong{font-size:12px}.hz-plugin-head button{margin-left:auto;width:25px;height:25px;border:0;background:transparent;color:#66717d;font-size:17px;cursor:pointer}
    .hz-plugin-body{padding:10px}.hz-plugin-state{display:flex;align-items:center;gap:6px}.hz-plugin-state i{width:7px;height:7px;border-radius:50%;background:var(--hz-accent);box-shadow:0 0 0 3px var(--hz-accent-ring)}.hz-plugin-state span{color:#66717d;font-size:10px}.hz-plugin-state b{margin-left:auto;color:var(--hz-accent);font-size:13px}.hz-plugin-body p{min-height:30px;margin:8px 0;color:#66717d;font-size:10px;line-height:1.5}.hz-plugin-actions{display:grid;grid-template-columns:1fr 64px;gap:6px}.hz-plugin-actions button{height:30px;border:1px solid #cfd9de;border-radius:4px;background:#fff;color:#202933;font:inherit;font-size:10px;font-weight:750;cursor:pointer}.hz-plugin-actions button:first-child{border-color:var(--hz-accent);background:var(--hz-accent);color:#fff}.hz-plugin-actions button:first-child:hover{border-color:var(--hz-accent-hover);background:var(--hz-accent-hover)}.hz-plugin-actions button:disabled{opacity:.45;cursor:default}
    #hengzhun-grading-plugin.hz-solid{--hz-surface:#f5f8f8;--hz-filter:none}.hz-acrylic{--hz-surface:rgba(255,255,255,.92);--hz-filter:blur(8px) saturate(110%)}.hz-collapsed{width:154px}.hz-collapsed .hz-plugin-body{display:none}.hz-collapsed .hz-plugin-head{border-bottom:0}.hz-motion-off,.hz-motion-off *{animation:none!important;transition:none!important}
    #hengzhun-grading-plugin.hz-left{right:auto;left:16px}
  `;
  document.documentElement.appendChild(style);
  document.body.appendChild(widget);
  widget.querySelector<HTMLButtonElement>("[data-hz-collapse]")!.addEventListener("click", () => {
    widget!.classList.toggle("hz-collapsed");
    widget!.querySelector<HTMLButtonElement>("[data-hz-collapse]")!.textContent = widget!.classList.contains("hz-collapsed") ? "+" : "−";
  });
  widget.querySelector<HTMLButtonElement>("[data-hz-start]")!.addEventListener("click", () => {
    ipcRenderer.send("plugin:request-start");
  });
  widget.querySelector<HTMLButtonElement>("[data-hz-pause]")!.addEventListener("click", () => void control("pause"));
  applyPluginPreferences(widget);
  return widget;
}

function applyPluginPreferences(widget = document.getElementById("hengzhun-grading-plugin")) {
  if (!widget) return;
  const theme = pluginThemes[pluginPreferences.accent];
  const material = pluginPreferences.material ?? "mica";
  const motionOff = pluginPreferences.reduceMotion === true || pluginPreferences.motionIntensity === "off";
  widget.style.setProperty("--hz-accent", theme.accent);
  widget.style.setProperty("--hz-accent-hover", theme.hover);
  widget.style.setProperty("--hz-accent-soft", theme.soft);
  widget.style.setProperty("--hz-accent-ring", theme.ring);
  widget.style.setProperty("--hz-font-family", pluginFontStacks[pluginPreferences.fontFamily ?? "noto-sans-sc"]);
  widget.style.setProperty("--hz-mono-font-family", pluginMonoFontStacks[pluginPreferences.monoFontFamily ?? "cascadia"]);
  widget.style.setProperty("--hz-font-weight", String(pluginPreferences.fontWeight ?? 500));
  widget.style.setProperty("--hz-font-scale", String(pluginPreferences.fontScale ?? 1.1));
  widget.style.setProperty("--hz-line-height", String(pluginPreferences.lineHeight ?? 1.5));
  widget.style.setProperty("--hz-letter-spacing", `${pluginPreferences.letterSpacing ?? 0}em`);
  widget.style.display = pluginPreferences.visible ? "block" : "none";
  widget.classList.toggle("hz-left", pluginPreferences.position === "bottom-left");
  widget.classList.toggle("hz-collapsed", pluginPreferences.defaultCollapsed);
  widget.classList.toggle("hz-solid", material === "solid");
  widget.classList.toggle("hz-acrylic", material === "acrylic");
  widget.classList.toggle("hz-motion-off", motionOff);
  const collapse = widget.querySelector<HTMLButtonElement>("[data-hz-collapse]");
  if (collapse) collapse.textContent = pluginPreferences.defaultCollapsed ? "+" : "−";
}

function updateWidget() {
  if (!document.body || !document.documentElement) return;
  const widget = ensureWidget();
  widget.querySelector("[data-hz-state]")!.textContent = statusLabel(status.phase);
  widget.querySelector("[data-hz-message]")!.textContent = status.message;
  widget.querySelector("[data-hz-score]")!.textContent = status.lastScore === undefined ? "-- / --" : `${status.lastScore} / ${status.maxScore ?? "--"}`;
  widget.querySelector<HTMLButtonElement>("[data-hz-start]")!.disabled = running
    || busyOperation !== null
    || (status.phase !== "ready" && status.phase !== "paused")
    || !hasRequiredPluginCapabilities(status.capabilities);
  widget.querySelector<HTMLButtonElement>("[data-hz-pause]")!.disabled = !running;
}

async function runPreflight() {
  const target = currentPreflightTarget();
  if (preflightRun && samePreflightTarget(preflightRun.target, target)) return preflightRun.promise;

  const candidateAdapter = selectAdapter();
  adapter = candidateAdapter;
  if (
    recentPreflightSnapshot
    && Date.now() - recentPreflightSnapshot.verifiedAt <= RECENT_PREFLIGHT_TTL_MS
    && recentPreflightSnapshot.adapterId === candidateAdapter.manifest.id
    && samePreflightTarget(recentPreflightSnapshot.target, target)
    && !candidateAdapter.isBatchComplete()
    && candidateAdapter.currentPageKey() === recentPreflightSnapshot.pageKey
    && hasRequiredPluginCapabilities(recentPreflightSnapshot.capabilities)
  ) {
    if (status.phase !== "ready" || status.pageKey !== recentPreflightSnapshot.pageKey) {
      phase("ready", "站点适配完成，可以开始自动批改", {
        adapterId: candidateAdapter.manifest.id,
        adapterName: candidateAdapter.manifest.name,
        adapterVersion: candidateAdapter.manifest.version,
        capabilities: recentPreflightSnapshot.capabilities,
        pageKey: recentPreflightSnapshot.pageKey,
        questionLabel: recentPreflightSnapshot.questionLabel
      });
    }
    return true;
  }

  const promise = (async () => {
    phase("preflight", "正在检查答卷图片、评分框和翻页控件", {
      adapterId: candidateAdapter.manifest.id,
      adapterName: candidateAdapter.manifest.name,
      adapterVersion: candidateAdapter.manifest.version,
      capabilities: emptyPluginCapabilities(),
      pageKey: undefined
    });
    const deadline = Date.now() + 12_000;
    let rawResult = await candidateAdapter.preflight();
    while (!rawResult.ok && Date.now() < deadline) {
      if (!isCurrentPreflight(target)) return false;
      await new Promise<void>((resolve) => window.setTimeout(resolve, 120));
      rawResult = await candidateAdapter.preflight();
    }
    if (!isCurrentPreflight(target)) return false;

    const batchDone = candidateAdapter.isBatchComplete();
    const result = sanitizePreflightResult(rawResult, batchDone);
    publish({
      adapterId: candidateAdapter.manifest.id,
      adapterName: candidateAdapter.manifest.name,
      adapterVersion: candidateAdapter.manifest.version,
      capabilities: result.capabilities,
      pageKey: result.pageKey,
      questionLabel: result.questionLabel
    });
    if (!result.ok) {
      clearTransientPageSnapshots();
      phase("failed", result.issues.join("；"));
      record({ type: "plugin_preflight_failed", issues: result.issues, capabilities: result.capabilities });
      return false;
    }
    if (result.pageKey && !batchDone && hasRequiredPluginCapabilities(result.capabilities)) {
      recentPreflightSnapshot = {
        target,
        adapterId: candidateAdapter.manifest.id,
        pageKey: result.pageKey,
        questionLabel: result.questionLabel,
        capabilities: { ...result.capabilities },
        verifiedAt: Date.now()
      };
    } else {
      recentPreflightSnapshot = null;
    }
    phase("ready", "站点适配完成，可以开始自动批改", { pageKey: result.pageKey });
    record({ type: "plugin_preflight_completed", capabilities: result.capabilities, pageKey: result.pageKey });
    return true;
  })();
  const currentRun = { target, promise };
  preflightRun = currentRun;
  try {
    return await promise;
  } finally {
    if (preflightRun === currentRun) preflightRun = null;
  }
}

/** 流水线内部中断信号。使用带 code 的错误类而非魔法字符串，避免错误被包装/改写后控制流失效。 */
type PipelineInterruptCode = "stopped" | "paused" | "skip";

class PipelineInterruptError extends Error {
  readonly code: PipelineInterruptCode;

  constructor(code: PipelineInterruptCode, message: string) {
    super(message);
    this.name = "PipelineInterruptError";
    this.code = code;
  }
}

/**
 * 无副作用阶段（提取答卷图、模型调用、分数/哈希校验、写分前确认）失败时的前端自动重试次数。
 * 大模型瞬时失败（网络抖动、超时、限流）是常态，先自动重试再考虑暂停；
 * 有副作用阶段（写分/提交/验证/翻页）的失败不在此列，仍必须人工核对。
 */
const MAX_UNSAFE_RETRIES = 2;

/** 重试前等待（退避），分段轮询以便及时响应用户暂停/停止请求。返回 false 表示等待期间用户请求中断。 */
async function waitBeforeRetry(totalMs: number): Promise<boolean> {
  const deadline = Date.now() + totalMs;
  while (Date.now() < deadline) {
    if (pauseRequested || stopRequested) return false;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
  }
  return true;
}

function checkInterruption() {
  if (stopRequested) throw new PipelineInterruptError("stopped", "流水线已停止");
  if (pauseRequested) throw new PipelineInterruptError("paused", "流水线已暂停");
  if (skipRequested) throw new PipelineInterruptError("skip", "用户跳过当前答卷");
}

function readableRemoteError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : String(error || fallback);
  return message
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim() || fallback;
}

async function buildAnswerSourceContext(answer: ExtractedAnswer): Promise<AnswerSourceContext> {
  const descriptor = getSourceAdapterDescriptor(adapter.manifest.id);
  const target = currentPreflightTarget();
  const expectedKey = answer.sourcePageKey ?? adapter.currentPageKey();
  let inspected: TargetPageInspection | null = null;
  if (
    expectedKey
    && recentInspectionSnapshot
    && Date.now() - recentInspectionSnapshot.cachedAt <= RECENT_INSPECTION_TTL_MS
    && recentInspectionSnapshot.adapterId === adapter.manifest.id
    && samePreflightTarget(recentInspectionSnapshot.target, target)
    && recentInspectionSnapshot.pageKey === expectedKey
    && adapter.currentPageKey() === expectedKey
  ) {
    inspected = recentInspectionSnapshot.inspection;
  } else {
    inspected = await adapter.inspectSetup().catch(() => null);
    if (inspected?.ok && inspected.pageKey && isCurrentPreflight(target)) {
      recentInspectionSnapshot = {
        target,
        adapterId: adapter.manifest.id,
        pageKey: inspected.pageKey,
        inspection: inspected,
        cachedAt: Date.now()
      };
    }
  }
  return {
    sourceType: descriptor.sourceType,
    adapterId: adapter.manifest.id,
    adapterName: descriptor.name,
    supportTier: descriptor.supportTier,
    isSimulated: descriptor.supportTier === "test_only",
    pageKey: answer.sourcePageKey ?? answer.pageKey,
    questionLabel: inspected?.questionLabel || status.questionLabel || adapter.currentQuestionLabel?.(),
    markingProgressCompleted: inspected?.progress?.completed,
    markingProgressTotal: inspected?.progress?.total,
    targetUrl: window.location.href
  };
}

async function gradeCurrent(answer: ExtractedAnswer, sourceContext: AnswerSourceContext) {
  phase("grading", "教师模型正在直接查看学生答卷图片", { pageKey: answer.sourcePageKey ?? answer.pageKey });
  return await ipcRenderer.invoke("pipeline:grade-image", {
    pageKey: answer.pageKey,
    imageHash: answer.imageHash,
    sourcePageKey: answer.sourcePageKey,
    imageDataUrl: answer.imageDataUrl,
    sourceContext
  }) as GradingResponse;
}

function scorePayload(grading: GradingResponse, answer: ExtractedAnswer, requiresReview?: boolean): ScoreWritePayload {
  return {
    score: grading.score,
    maxScore: grading.maxScore,
    expectedPageKey: answer.sourcePageKey ?? answer.pageKey,
    expectedPageToken: answer.pageToken,
    expectedImageHash: answer.imageHash,
    requiresReview: Boolean(requiresReview),
    segments: (grading.result?.subquestions ?? []).map((subquestion) => ({
      id: subquestion.id,
      title: subquestion.title,
      score: subquestion.score,
      maxScore: subquestion.maxScore,
      points: subquestion.decisions.map((decision) => ({
        id: decision.pointId,
        score: decision.awardedScore,
        maxScore: decision.maxScore
      }))
    }))
  };
}

function formatGradingSummary(grading: GradingResponse): string {
  const subquestions = grading.result?.subquestions ?? [];
  if (!subquestions.length) {
    return `得分 ${grading.score} / ${grading.maxScore} 分`;
  }
  const parts = subquestions.map((sub) => {
    const rawAnswer = sub.studentFinalAnswer
      || (sub as unknown as { finalAnswer?: string; studentAnswer?: string }).finalAnswer
      || (sub as unknown as { finalAnswer?: string; studentAnswer?: string }).studentAnswer
      || "";
    const statusMark = sub.finalAnswerStatus === "correct"
      ? "✓"
      : sub.finalAnswerStatus === "incorrect"
        ? "✗"
        : sub.finalAnswerStatus === "missing"
          ? "未作答"
          : "";
    const answerDisplay = rawAnswer
      ? `「${rawAnswer}」${statusMark ? ` ${statusMark}` : ""}`
      : (statusMark || "");
    const answerPart = answerDisplay ? `: ${answerDisplay}` : "";
    return `(${sub.id})${answerPart} [${sub.score}/${sub.maxScore}分]`;
  });
  return `得分 ${grading.score}/${grading.maxScore}分 (${parts.join("，")})`;
}

async function confirmCurrentAnswer(expected: ExtractedAnswer, options?: { bypassCache?: boolean }) {
  const target = currentPreflightTarget();
  const currentPageKey = adapter.currentPageKey();
  if (expected.sourcePageKey && currentPageKey !== expected.sourcePageKey) {
    recentVerifiedAnswer = null;
    throw new StaleAnswerError("模型批改期间阅卷页面已经切换，已拒绝写入旧答卷分数");
  }
  if (
    !options?.bypassCache
    && recentVerifiedAnswer
    && Boolean(currentPageKey)
    && Date.now() - recentVerifiedAnswer.verifiedAt <= RECENT_VERIFIED_ANSWER_TTL_MS
    && samePreflightTarget(recentVerifiedAnswer.target, target)
    && recentVerifiedAnswer.livePageKey === currentPageKey
    && (!expected.sourcePageKey || recentVerifiedAnswer.answer.sourcePageKey === expected.sourcePageKey)
  ) {
    assertSameAnswer(expected, recentVerifiedAnswer.answer);
    return recentVerifiedAnswer.answer;
  }
  const current = await adapter.getCurrentAnswer();
  assertSameAnswer(expected, current);
  if (isCurrentPreflight(target)) {
    recentVerifiedAnswer = {
      target,
      livePageKey: adapter.currentPageKey(),
      answer: current,
      verifiedAt: Date.now()
    };
  }
  return current;
}

async function skipAnswer(previousPageKey: string) {
  clearTransientPageSnapshots();
  phase("skipped", "正在记录异常并跳过当前答卷", { pageKey: previousPageKey });
  await adapter.goToNext();
  return await adapter.detectPageChange(previousPageKey);
}

async function runPipeline(explicitRubricTitle?: string, options?: PipelineStartOptions) {
  if (running) return;
  running = true;
  pauseRequested = false;
  stopRequested = false;
  skipRequested = false;
  recentVerifiedAnswer = null;
  const calibrationLimit = normalizeCalibrationLimit(options);
  let completedInSession = 0;
  publish({ consecutiveFailures: 0 });
  record({
    type: "pipeline_started",
    mode: "teacher_model_direct_vision",
    adapterId: adapter.manifest.id,
    ...(calibrationLimit !== undefined ? { pauseAfterCount: calibrationLimit } : {})
  });

  let activeRubricTitle = explicitRubricTitle;
  if (!activeRubricTitle) {
    const taskInfo = await ipcRenderer.invoke("pipeline:assert-task").catch(() => null) as {
      templateId?: string;
      templateTitle?: string;
      rubricTitle?: string;
    } | null;
    activeRubricTitle = taskInfo?.rubricTitle || taskInfo?.templateTitle;
  }

  try {
    if (!(await runPreflight())) return;
    let unsafeRetryAttempt = 0;
    let lastHandledPageKey: string | undefined;
    while (!stopRequested && !pauseRequested) {
      if (adapter.isBatchComplete()) {
        await submissionRecordQueue.flush();
        phase("completed", "本批次答卷已全部提交");
        record({ type: "pipeline_completed" });
        return;
      }

      // 防串题实时检查：在读取每份答卷前，核验网页题目是否发生切换
      const currentQuestionLabel = adapter.currentQuestionLabel?.();
      if (activeRubricTitle && currentQuestionLabel) {
        const alignment = verifyQuestionAlignment({
          pageQuestionLabel: currentQuestionLabel,
          rubricTitle: activeRubricTitle
        });
        if (!alignment.ok) {
          await submissionRecordQueue.flush();
          const reason = alignment.issues[0] || "检测到网页题目切换，与当前评分标准不一致";
          phase("paused", reason, { pageKey: adapter.currentPageKey() });
          record({
            type: "pipeline_question_mismatch_stopped",
            reason,
            pageQuestion: currentQuestionLabel,
            rubricTitle: activeRubricTitle
          });
          return;
        }
      }

      let answer: ExtractedAnswer | null = null;
      let commitStage: PipelineCommitStage = "untouched";
      let gradedResultId: string | undefined;
      const fallbackPageKey = adapter.currentPageKey() ?? "unknown";
      try {
        checkInterruption();
        recentVerifiedAnswer = null;
        phase("extracting", "正在读取当前答卷原始图像", { pageKey: fallbackPageKey });
        answer = await adapter.getCurrentAnswer();
        const currentAnswerPageKey = answer.sourcePageKey ?? answer.pageKey;
        if (currentAnswerPageKey !== lastHandledPageKey) {
          unsafeRetryAttempt = 0;
          lastHandledPageKey = currentAnswerPageKey;
        }
        const transitionKey = currentAnswerPageKey;
        record({
          type: "image_extracted",
          pageKey: answer.pageKey,
          sourcePageKey: answer.sourcePageKey,
          imageHash: answer.imageHash,
          imageSource: answer.imageSource,
          imageBytes: answer.imageBytes,
          imageMimeType: answer.imageMimeType
        });
        checkInterruption();
        const sourceContext = await buildAnswerSourceContext(answer);
        const grading = await gradeCurrent(answer, sourceContext);
        gradedResultId = grading.jobId ?? grading.result?.id;
        checkInterruption();
        if (!canCommitGradingResult(grading)) throw new Error("教师模型未返回可写入的有效分数");
        if (grading.imageHash && grading.imageHash !== answer.imageHash) throw new Error("批改结果与当前答卷图像哈希不一致");
        record({
          type: "grading_completed",
          pageKey: answer.pageKey,
          sourcePageKey: answer.sourcePageKey,
          score: grading.score,
          maxScore: grading.maxScore,
          summary: formatGradingSummary(grading)
        });
        const reviewRequired = grading.requiresReview || grading.status === "needs_review";
        if (reviewRequired) {
          const reviewReasons = grading.result?.reviewReasons ?? [];
          phase("grading", `本份已标记复核，仍继续写入 ${grading.score} 分`, { pageKey: transitionKey });
          record({
            type: "page_review_flagged",
            pageKey: answer.pageKey,
            sourcePageKey: answer.sourcePageKey,
            imageHash: grading.imageHash ?? answer.imageHash,
            score: grading.score,
            maxScore: grading.maxScore,
            reviewCount: reviewReasons.length,
            reviewReasons: reviewReasons.slice(0, 20)
          });
        }
        await confirmCurrentAnswer(answer);
        const score = scorePayload(grading, answer, reviewRequired);

        phase("writing_score", `正在写入 ${grading.score} 分`, { pageKey: transitionKey });
        record({
          type: "score_writing",
          pageKey: answer.pageKey,
          sourcePageKey: answer.sourcePageKey,
          score: grading.score,
          maxScore: grading.maxScore,
          segments: score.segments
        });
        commitStage = "write_started";
        await adapter.writeScore(score);
        commitStage = "score_written";
        checkInterruption();
        await confirmCurrentAnswer(answer);
        recentVerifiedAnswer = null;
        phase("submitting", "正在提交当前答卷分数", { pageKey: transitionKey });
        commitStage = "submit_started";
        const submitResult = await adapter.submitScore(score);
        const markedExcellent = Boolean(submitResult && typeof submitResult === "object" && submitResult.markedExcellent);
        phase("verifying", "正在验证网页已接收分数", { pageKey: transitionKey });
        await adapter.verifySubmission(score);
        commitStage = "verified";
        if (markedExcellent) {
          record({ type: "page_marked_excellent", pageKey: transitionKey });
        }
        if (gradedResultId) {
          void submissionRecordQueue.enqueue({
            resultId: gradedResultId,
            status: "submitted_verified",
            adapterId: adapter.manifest.id,
            submittedScore: grading.score,
            submittedMaxScore: grading.maxScore,
            markedExcellent,
            pageKey: answer.sourcePageKey ?? answer.pageKey,
            imageHash: grading.imageHash ?? answer.imageHash,
            verificationSummary: "目标网页保存提交与变更已通过校验"
          });
        }
        record({
          type: "page_completed",
          resultId: gradedResultId,
          pageKey: answer.pageKey,
          sourcePageKey: answer.sourcePageKey,
          imageHash: grading.imageHash ?? answer.imageHash,
          score: grading.score,
          maxScore: grading.maxScore,
          requiresReview: reviewRequired,
          reviewCount: grading.result?.reviewReasons.length ?? (reviewRequired ? 1 : 0),
          segments: score.segments,
          verified: true
        });
        publish({ consecutiveFailures: 0, lastScore: grading.score, maxScore: grading.maxScore });
        completedInSession += 1;
        if (stopRequested) {
          await submissionRecordQueue.flush();
          phase("idle", "当前答卷已确认提交，流水线已停止", { pageKey: transitionKey });
          record({ type: "pipeline_stopped", pageKey: transitionKey });
          return;
        }
        if (pauseRequested) {
          await submissionRecordQueue.flush();
          phase("paused", "当前答卷已确认提交，流水线已按要求暂停", { pageKey: transitionKey });
          record({ type: "pipeline_paused", pageKey: transitionKey, reason: "用户暂停", consecutiveFailures: 0 });
          return;
        }
        clearTransientPageSnapshots();
        phase("navigating_next", "当前答卷已提交，正在进入下一份", { pageKey: transitionKey });
        await adapter.goToNext();
        const transition = await adapter.detectPageChange(transitionKey);
        if (transition === "completed") {
          await submissionRecordQueue.flush();
          phase("completed", "本批次答卷已全部提交");
          record({ type: "pipeline_completed" });
          return;
        }
        unsafeRetryAttempt = 0;
        lastHandledPageKey = undefined;
        if (stopRequested) {
          await submissionRecordQueue.flush();
          phase("idle", "流水线已停止");
          record({ type: "pipeline_stopped" });
          return;
        }
        if (pauseRequested) {
          await submissionRecordQueue.flush();
          phase("paused", "流水线已按要求暂停");
          record({ type: "pipeline_paused", reason: "用户暂停", consecutiveFailures: status.consecutiveFailures });
          return;
        }
        if (!(await runPreflight())) return;
        if (calibrationLimit !== undefined && completedInSession >= calibrationLimit) {
          await submissionRecordQueue.flush();
          const calibrationReason = `已完成前 ${completedInSession} 份试批改并自动暂停，抽查确认无误后点击开始批改即可继续流水线批改`;
          const nextPageKey = adapter.currentPageKey();
          phase("paused", calibrationReason, { pageKey: nextPageKey });
          record({
            type: "pipeline_calibration_paused",
            completedCount: completedInSession,
            pauseAfterCount: calibrationLimit,
            reason: calibrationReason,
            pageKey: nextPageKey
          });
          return;
        }
      } catch (error) {
        const reason = readableRemoteError(error, "当前答卷处理失败");
        // 仅在完全未触碰网页得分框（untouched）前被阻断/中断的运行才清理未提交本地记录；
        // 一旦进入写分/提交阶段，必须保留记录并标为 submit_uncertain 供人工核对。
        if (gradedResultId && commitStage === "untouched") {
          await ipcRenderer.invoke("pipeline:discard-unsubmitted", { resultId: gradedResultId }).catch(() => null);
        }
        if (failureRequiresPause(commitStage)) {
          const currentKey = answer?.sourcePageKey ?? answer?.pageKey ?? fallbackPageKey;
          const message = commitFailureMessage(commitStage, reason);
          if (gradedResultId && commitStage !== "verified") {
            await submissionRecordQueue.enqueue({
              resultId: gradedResultId,
              status: "submit_uncertain",
              adapterId: adapter.manifest.id,
              pageKey: currentKey,
              imageHash: answer?.imageHash,
              verificationSummary: message
            });
          } else {
            await submissionRecordQueue.flush();
          }
          phase("paused", message, { pageKey: currentKey });
          record({
            type: "pipeline_paused_commit_uncertain",
            pageKey: currentKey,
            imageHash: answer?.imageHash,
            commitStage,
            reason
          });
          return;
        }
        if (stopRequested || reason === "任务已被用户强制停止") {
          await submissionRecordQueue.flush();
          phase("idle", "流水线已强制停止");
          record({ type: "pipeline_force_stopped", pageKey: answer?.sourcePageKey ?? answer?.pageKey ?? fallbackPageKey });
          return;
        }
        if (isStaleAnswerError(error)) {
          await submissionRecordQueue.flush();
          const currentKey = adapter.currentPageKey() ?? answer?.sourcePageKey ?? answer?.pageKey ?? fallbackPageKey;
          const message = `检测到当前答卷已变化，已停止写分：${reason}`;
          phase("paused", message, { pageKey: currentKey });
          record({
            type: "pipeline_paused_stale_answer",
            pageKey: currentKey,
            expectedPageKey: answer?.sourcePageKey ?? answer?.pageKey,
            imageHash: answer?.imageHash,
            reason
          });
          return;
        }
        const skipped = error instanceof PipelineInterruptError && error.code === "skip";
        if (error instanceof PipelineInterruptError) {
          switch (error.code) {
            case "stopped":
              await submissionRecordQueue.flush();
              phase("idle", "流水线已停止");
              record({ type: "pipeline_stopped" });
              return;
            case "paused":
              await submissionRecordQueue.flush();
              phase("paused", "流水线已按要求暂停");
              record({ type: "pipeline_paused", reason: "用户暂停", consecutiveFailures: status.consecutiveFailures });
              return;
            case "skip":
              skipRequested = false;
              break;
          }
        }
        // 无副作用阶段失败（提取/模型调用/校验/写分前确认）：自动重试，避免模型瞬时抖动中断整批。
        // 手动 skip 中断不走重试；有副作用失败（写分/提交/验证/翻页）已在 failureRequiresPause 分支处理。
        if (!skipped && unsafeRetryAttempt < MAX_UNSAFE_RETRIES) {
          const expectedKey = answer?.sourcePageKey ?? answer?.pageKey;
          const currentPageKey = adapter.currentPageKey();
          const samePage = expectedKey === undefined || currentPageKey === undefined || currentPageKey === expectedKey;
          if (samePage && await waitBeforeRetry(3000 + unsafeRetryAttempt * 1000)) {
            unsafeRetryAttempt += 1;
            record({
              type: "page_retry",
              pageKey: expectedKey ?? currentPageKey ?? fallbackPageKey,
              attempt: unsafeRetryAttempt,
              maxAttempts: MAX_UNSAFE_RETRIES,
              reason
            });
            continue;
          }
          if (pauseRequested || stopRequested) {
            await submissionRecordQueue.flush();
            // 等待退避期间用户请求暂停/停止：直接按对应状态收尾。
            if (pauseRequested) {
              phase("paused", "流水线已按要求暂停");
              record({ type: "pipeline_paused", reason: "用户暂停", consecutiveFailures: status.consecutiveFailures });
            } else {
              phase("idle", "流水线已停止");
              record({ type: "pipeline_stopped" });
            }
            return;
          }
          // 等待退避期间页面已切换：不重试旧卷，重置计数后按新答卷正常继续。
          unsafeRetryAttempt = 0;
          lastHandledPageKey = undefined;
          continue;
        }
        unsafeRetryAttempt = 0;
        lastHandledPageKey = undefined;
        const currentKey = answer?.sourcePageKey ?? answer?.pageKey ?? fallbackPageKey;
        const failures = skipped ? status.consecutiveFailures : status.consecutiveFailures + 1;
        publish({ consecutiveFailures: failures });
        record({ type: "page_failed", pageKey: currentKey, reason: skipped ? "用户跳过当前答卷" : reason, consecutiveFailures: failures });
        if (failures >= 3) {
          await submissionRecordQueue.flush();
          phase("paused", "连续 3 份答卷处理失败，已自动暂停", { pageKey: currentKey });
          record({ type: "pipeline_paused", pageKey: currentKey, reason: "连续 3 次失败", consecutiveFailures: failures });
          return;
        }
        if (!status.capabilities.skip) {
          await submissionRecordQueue.flush();
          // 当前阅卷页面批完前无法进入下一份（如智学网、睿芽云）：跳过不可行，直接暂停等人工，
          // 避免一次注定失败的翻页尝试。
          const message = `当前答卷处理失败且页面不支持跳过，请人工处理：${reason}`;
          phase("paused", message, { pageKey: currentKey });
          record({ type: "pipeline_paused", pageKey: currentKey, reason: `处理失败且页面不支持跳过：${reason}`, consecutiveFailures: failures });
          return;
        }
        try {
          const transition = await skipAnswer(currentKey);
          record({ type: "page_skipped", pageKey: currentKey, reason });
          if (transition === "completed") {
            await submissionRecordQueue.flush();
            phase("completed", "异常答卷已跳过，本批次处理完成");
            record({ type: "pipeline_completed_after_skip" });
            return;
          }
          if (stopRequested) {
            await submissionRecordQueue.flush();
            phase("idle", "流水线已停止");
            record({ type: "pipeline_stopped" });
            return;
          }
          if (pauseRequested) {
            await submissionRecordQueue.flush();
            phase("paused", "流水线已按要求暂停");
            record({ type: "pipeline_paused", reason: "用户暂停", consecutiveFailures: status.consecutiveFailures });
            return;
          }
          if (!(await runPreflight())) return;
        } catch (skipError) {
          await submissionRecordQueue.flush();
          const skipReason = readableRemoteError(skipError, "异常答卷跳过失败");
          phase("paused", skipReason, { pageKey: currentKey });
          record({ type: "pipeline_paused", pageKey: currentKey, reason: skipReason, consecutiveFailures: failures });
          return;
        }
      }
    }
  } finally {
    await submissionRecordQueue.flush();
    running = false;
    if (busyOperation === "pipeline") busyOperation = null;
    updateWidget();
  }
}

async function inspectSetup() {
  if (running || busyOperation) {
    throw new Error(`${busyOperation ? busyOperationLabel(busyOperation) : "流水线"}运行中，无法重新检查任务配置`);
  }
  adapter = selectAdapter();
  const target = currentPreflightTarget();
  const preflightOk = await runPreflight();
  const inspection = await adapter.inspectSetup();
  if (preflightOk) {
    if (inspection.ok && inspection.pageKey && isCurrentPreflight(target)) {
      recentInspectionSnapshot = {
        target,
        adapterId: adapter.manifest.id,
        pageKey: inspection.pageKey,
        inspection,
        cachedAt: Date.now()
      };
    }
    return inspection;
  }
  return {
    ...inspection,
    ok: false,
    pageKey: undefined,
    capabilities: emptyPluginCapabilities()
  };
}

async function runDryRun(options: PipelineDryRunOptions): Promise<PipelineDryRunResult> {
  if (running || busyOperation) {
    throw new Error(`${busyOperation ? busyOperationLabel(busyOperation) : "流水线"}运行中，无法执行试运行`);
  }
  busyOperation = "dry-run";
  updateWidget();
  try {
    adapter = selectAdapter();
    recentVerifiedAnswer = null;
    if (!(await runPreflight())) throw new Error(status.message || "目标页面检查未通过");
    phase("extracting", "试运行：正在读取当前答卷原图");
    const answer = await adapter.getCurrentAnswer();
    record({
      type: "dry_run_image_extracted",
      pageKey: answer.pageKey,
      sourcePageKey: answer.sourcePageKey,
      imageHash: answer.imageHash,
      imageBytes: answer.imageBytes,
      imageMimeType: answer.imageMimeType
    });
    phase("grading", "试运行：教师模型正在评分，不会提交成绩", { pageKey: answer.sourcePageKey ?? answer.pageKey });
    const grading = await gradeCurrent(answer, await buildAnswerSourceContext(answer));
    if (!canCommitGradingResult(grading)) throw new Error("教师模型未返回可写入的有效分数");
    if (grading.imageHash && grading.imageHash !== answer.imageHash) throw new Error("批改结果与当前答卷图像哈希不一致");
    await confirmCurrentAnswer(answer, { bypassCache: true });
    const payload = scorePayload(grading, answer);
    const writeTest = options.verifyWrite ? await adapter.testScoreWrite(payload) : undefined;
    phase("ready", options.verifyWrite
      ? `试运行完成：${grading.requiresReview ? "结果已标记复核；" : ""}评分栏写入校验成功并已恢复原值，未提交成绩`
      : "试运行完成：原图与模型评分正常，未写入或提交成绩", {
      pageKey: answer.sourcePageKey ?? answer.pageKey,
      lastScore: grading.score,
      maxScore: grading.maxScore
    });
    record({
      type: "pipeline_dry_run_completed",
      pageKey: answer.pageKey,
      sourcePageKey: answer.sourcePageKey,
      score: grading.score,
      maxScore: grading.maxScore,
      requiresReview: grading.requiresReview,
      writeVerified: Boolean(writeTest),
      segments: payload.segments
    });
    return {
      pageKey: answer.pageKey,
      sourcePageKey: answer.sourcePageKey,
      imageHash: answer.imageHash,
      imageBytes: answer.imageBytes,
      imageMimeType: answer.imageMimeType,
      imageSource: answer.imageSource,
      score: grading.score,
      maxScore: grading.maxScore,
      status: grading.status,
      requiresReview: grading.requiresReview,
      segments: payload.segments,
      writeTest
    };
  } finally {
    if (busyOperation === "dry-run") busyOperation = null;
    updateWidget();
  }
}

async function runPluginDiagnostic(request: PluginDiagnosticRequest): Promise<PluginDiagnosticTargetResult> {
  if (running || busyOperation) {
    throw new Error(`${busyOperation ? busyOperationLabel(busyOperation) : "流水线"}运行中，无法执行插件行为测试`);
  }
  busyOperation = "diagnostic";
  updateWidget();
  try {
    adapter = selectAdapter();
    if (!(await runPreflight())) throw new Error(status.message || "目标页面检查未通过");
    switch (request.action) {
      case "extract-image": {
        phase("extracting", "诊断：正在提取当前学生答卷图像");
        const answer = await adapter.getCurrentAnswer();
        phase("ready", "诊断：学生答卷图像提取成功", { pageKey: answer.sourcePageKey ?? answer.pageKey });
        record({
          type: "plugin_diagnostic_image_extracted",
          pageKey: answer.pageKey,
          sourcePageKey: answer.sourcePageKey,
          imageHash: answer.imageHash,
          imageBytes: answer.imageBytes,
          imageMimeType: answer.imageMimeType,
          imageSource: answer.imageSource
        });
        return {
          action: request.action,
          message: "学生答卷图像提取成功",
          pageKey: answer.sourcePageKey ?? answer.pageKey,
          imageDataUrl: answer.imageDataUrl,
          imageMimeType: answer.imageMimeType,
          imageBytes: answer.imageBytes,
          imageHash: answer.imageHash,
          imageSource: answer.imageSource
        };
      }
      case "write-score":
      case "clear-score": {
        const score = request.action === "clear-score" ? undefined : request.score;
        if (request.action === "write-score" && !Number.isFinite(score)) throw new Error("请输入有效的测试分数");
        phase("writing_score", score === undefined ? "诊断：正在清空最终总分框" : `诊断：正在写入 ${score} 分`);
        const result = await adapter.setDiagnosticScore(score);
        const message = score === undefined
          ? "最终总分框已清空；没有点击提交"
          : `已向最终总分框写入 ${score} 分；没有点击提交`;
        phase("ready", message, { pageKey: adapter.currentPageKey() });
        record({ type: "plugin_diagnostic_score_changed", action: request.action, score, fieldId: result.fieldId, pageKey: adapter.currentPageKey() });
        return { action: request.action, message, pageKey: adapter.currentPageKey(), fieldId: result.fieldId, score: result.score };
      }
      case "previous-page":
      case "next-page": {
        const direction = request.action === "previous-page" ? "previous" : "next";
        const label = direction === "previous" ? "上一份" : "下一份";
        clearTransientPageSnapshots();
        phase("navigating_next", `诊断：正在进入${label}`);
        const result = await adapter.navigateForDiagnostic(direction);
        if (!(await runPreflight())) throw new Error(status.message || "进入下一份后页面检查未通过");
        const message = `插件已控制网页进入${label}；没有填写或提交分数`;
        phase("ready", message, { pageKey: result.pageKey });
        record({ type: "plugin_diagnostic_page_changed", direction, previousPageKey: result.previousPageKey, pageKey: result.pageKey });
        return { action: request.action, message, previousPageKey: result.previousPageKey, pageKey: result.pageKey };
      }
      case "mark-excellent": {
        phase("writing_score", "诊断：正在测试调用页面“优”控件");
        if (!adapter.setExcellentMark) throw new Error(`${adapter.manifest.name} 尚未支持“优”控件操作`);
        await adapter.setExcellentMark(true);
        const message = "已成功触发“优”控件勾选，页面处于存疑标记激活状态";
        phase("ready", message, { pageKey: adapter.currentPageKey() });
        record({ type: "page_marked_excellent", pageKey: adapter.currentPageKey() });
        return { action: request.action, message, pageKey: adapter.currentPageKey() };
      }
      default: {
        const unexpectedAction: never = request.action;
        throw new Error(`未知插件诊断动作：${String(unexpectedAction)}`);
      }
    }
  } finally {
    if (busyOperation === "diagnostic") busyOperation = null;
    updateWidget();
  }
}

async function handlePluginRequest(request: PluginRequest) {
  switch (request.kind) {
    case "inspect-setup":
      return inspectSetup();
    case "dry-run":
      return runDryRun(request.options);
    case "plugin-diagnostic": {
      try {
        return await runPluginDiagnostic(request.diagnostic);
      } catch (error) {
        const reason = readableRemoteError(error, "插件行为测试失败");
        phase("failed", `诊断失败：${reason}`, { pageKey: adapter.currentPageKey() });
        record({ type: "plugin_diagnostic_failed", action: request.diagnostic.action, reason, pageKey: adapter.currentPageKey() });
        throw error;
      }
    }
  }
}

async function skipWhenIdle() {
  if (running || busyOperation) {
    record({
      type: "pipeline_skip_rejected",
      reason: `${busyOperation ? busyOperationLabel(busyOperation) : "流水线"}正在执行，无法手动跳过`,
      pageKey: adapter.currentPageKey()
    });
    return;
  }
  if (!status.capabilities.skip) {
    record({ type: "pipeline_skip_rejected", reason: "当前阅卷页面批完前无法进入下一份，不支持跳过", pageKey: adapter.currentPageKey() });
    return;
  }
  busyOperation = "skip";
  updateWidget();
  try {
    if (!(await runPreflight())) return;
    const pageKey = adapter.currentPageKey() ?? "unknown";
    try {
      clearTransientPageSnapshots();
      await adapter.goToNext();
      await adapter.detectPageChange(pageKey);
      record({ type: "page_skipped", pageKey, reason: "用户手动跳过" });
      await runPreflight();
    } catch (error) {
      const reason = readableRemoteError(error, "当前答卷跳过失败");
      phase("failed", reason, { pageKey });
    }
  } finally {
    if (busyOperation === "skip") busyOperation = null;
    updateWidget();
  }
}

async function control(command: PipelineControl, options?: PipelineStartOptions) {
  switch (command) {
    case "preflight":
      if (!running && !busyOperation) await runPreflight();
      break;
    case "start":
      if (running || busyOperation) {
        if (busyOperation && busyOperation !== "pipeline") {
          const reason = `${busyOperationLabel(busyOperation)}正在执行，请稍后再启动批改`;
          record({ type: "pipeline_start_rejected", reason });
        }
        break;
      }
      busyOperation = "pipeline";
      updateWidget();
      try {
        const taskInfo = await ipcRenderer.invoke("pipeline:assert-task") as {
          templateId: string;
          templateTitle: string;
          rubricTitle?: string;
        };
        const activeRubricTitle = taskInfo.rubricTitle || taskInfo.templateTitle;
        const pageLabel = adapter.currentQuestionLabel?.();
        const alignment = verifyQuestionAlignment({
          pageQuestionLabel: pageLabel,
          rubricTitle: activeRubricTitle
        });
        if (!alignment.ok) {
          const reason = alignment.issues[0];
          phase("failed", reason);
          record({
            type: "pipeline_question_mismatch_rejected",
            reason,
            pageQuestion: pageLabel,
            rubricTitle: activeRubricTitle
          });
          return;
        }
        await runPipeline(activeRubricTitle, options);
      } catch (error) {
        const reason = readableRemoteError(error, "批改任务启动失败");
        phase("failed", reason);
        record({ type: "pipeline_start_rejected", reason });
      } finally {
        if (!running && busyOperation === "pipeline") {
          busyOperation = null;
          updateWidget();
        }
      }
      break;
    case "pause":
      pauseRequested = true;
      publish({ message: running ? "将在当前原子步骤结束后暂停" : "流水线已暂停", phase: "paused" });
      break;
    case "stop":
      stopRequested = true;
      publish({ message: running ? "将在当前原子步骤结束后停止" : "流水线已停止", phase: "idle" });
      break;
    case "skip":
      if (!status.capabilities.skip) {
        // 页面不支持跳过：拒绝并记录原因，避免教师误以为已跳过当前答卷。
        record({ type: "pipeline_skip_rejected", reason: "当前阅卷页面批完前无法进入下一份，不支持跳过", pageKey: adapter.currentPageKey() });
        break;
      }
      if (running) skipRequested = true;
      else await skipWhenIdle();
      break;
  }
}

export function bootPluginRuntime() {
  if (isTargetPluginRuntimeBlocked(
    typeof process !== "undefined" ? process.env : undefined,
    typeof process !== "undefined" ? process.argv : []
  )) {
    return;
  }
  status = {
    ...status,
    phase: "handshaking",
    message: "插件已注入，正在识别站点适配器",
    updatedAt: new Date().toISOString()
  };
  ipcRenderer.send("plugin:status", status);
  ipcRenderer.on("plugin:command", (_event, payload: { control?: PipelineControl; options?: PipelineStartOptions }) => {
    if (payload?.control) void control(payload.control, payload.options);
  });
  ipcRenderer.on("plugin:preferences", (_event, preferences: PluginUiPreferences) => {
    pluginPreferences = preferences;
    applyPluginPreferences(ensureWidget());
  });
  ipcRenderer.on("plugin:request", (_event, request: PluginRequest) => {
    void (async () => {
      let response: PluginResponse;
      try {
        response = { requestId: request.requestId, ok: true, result: await handlePluginRequest(request) };
      } catch (error) {
        response = {
          requestId: request.requestId,
          ok: false,
          error: readableRemoteError(error, "插件请求执行失败")
        };
      }
      ipcRenderer.send("plugin:response", response);
    })();
  });
  ipcRenderer.on("pipeline:page-invalidated", () => {
    invalidatePage();
  });
  ipcRenderer.on("pipeline:page-ready", () => {
    invalidatePage();
    if (!running && !busyOperation) void runPreflight();
  });
  window.addEventListener("DOMContentLoaded", () => {
    ensureWidget();
    publish({ phase: "handshaking", message: "网页已加载，正在执行站点预检" });
    void runPreflight();
  }, { once: true });
}
