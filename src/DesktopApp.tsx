import { prepareAnswerImage } from "./answerImage";
import { RecordDetailCache } from "./recordDetailCache";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Activity, AlertOctagon, AlertTriangle, ArrowLeft, ArrowRight, Bell, BookOpenCheck, Bot,
  Camera, Check, ChevronDown, ChevronLeft, ChevronRight, CirclePause, CirclePlay,
  Code2, Eye, FileCheck2, FileClock, FileText, Globe2, History, Home, ImageDown, ImagePlus, KeyRound,
  Layers, LayoutDashboard, Link2, ListChecks, LoaderCircle, Lock, PanelLeftClose, PanelLeftOpen,
  Plug, Plus, RefreshCw, RotateCcw, Save, Search, Settings, ShieldCheck, SkipForward,
  SlidersHorizontal, Sparkles, Square, Star, TerminalSquare, Trash2, Unplug, Upload, Volume2, Wifi, WifiOff, X, XCircle
} from "lucide-react";
import type {
  BrowserAction, EmbeddedBrowserState, ElectronHostBridge, PipelineControl,
  ModelConnectionTestResult, ModelSetupStatus, PipelineDryRunResult,
  PipelineEvent, PipelineQuestionAlignment, PipelineScoreAlignment, PluginDiagnosticAction, PluginDiagnosticResult,
  PluginAccent, PluginPhase, PluginPosition, PluginUiPreferences, TargetPageInspection,
  UiFontFamily, UiMonoFontFamily
} from "../shared/electron";
import type { MotionIntensity, WindowMaterial } from "../shared/electron";
import { EMPTY_PLUGIN_STATUS } from "../shared/electron";
import { buildPipelineScoreAlignment, verifyQuestionAlignment } from "../shared/pipelineSetup";
import { pluginFontStacks, pluginMonoFontStacks } from "../shared/uiConstants";
import {
  DEFAULT_MODEL_TIMEOUT_MS, DEFAULT_QUESTION_TYPE, DEFAULT_RESPONSES_AGENT_MAX_OUTPUT_TOKENS,
  DEFAULT_RESPONSES_AGENT_MAX_REGIONS, DEFAULT_RESPONSES_AGENT_MAX_TOOL_ROUNDS, DEFAULT_RESPONSES_AGENT_TIMEOUT_MS,
  DEFAULT_REVIEW_REASONING_EFFORT, DEFAULT_TEACHER_REASONING_EFFORT, DEFAULT_UNREADABLE_REVIEW_THRESHOLD
} from "../shared/types";
import type {
  GradingArtifact, GradingHistoryRecord, GradingResult, GradingTemplateDetail, GradingTemplateSummary, ModelConfigInput,
  ModelCallHistoryEntry, ModelCallLogDetails, PublicModelConfig, QuestionType, Rubric, SystemLogEntry, SystemLogSnapshot
} from "../shared/types";
import { api, uploadDocument } from "./api";
import { cleanPipelineError, getCriticalNotificationDetails, isConciseLogEntry, pipelineEventLabel, pipelineEventTone } from "../shared/pipelineEvents";
import { playUniqueNotificationSound } from "./notificationSound";
import { detectHighRiskDeductions, summarizeReviewSignals } from "../shared/reviewSignals";
import { GradingArtifactList, GradingArtifactPreview, ResultDetail } from "./App";
import { LogDetailsSummary, ModelCallDetails, ModelCallHistory, logScopeLabel, logStatusLabel } from "./logPresentation";
import { MathText } from "./Formula";
import { formulaWithUnit } from "./math";
import { ScorePointGuidance } from "./ScorePointGuidance";
import { directionFromPopState, pushRoute, runRouteTransition } from "./navigation";
import {
  detectStartUrlPreset,
  OFFICIAL_START_URL_PRESETS,
  readStartUrl,
  saveStartUrl,
  type StartUrlPresetId
} from "../shared/startUrl";
import {
  EXPERIMENTAL_AND_TEST_ADAPTERS,
  OFFICIAL_SOURCE_ADAPTERS,
  PIPELINE_ARCHITECTURE_STAGES,
  PLANNED_FUTURE_SOURCES,
  formatRecordTaskLabel,
  getEffectiveHumanReview,
  getSourceAdapterDescriptor,
  inferSourceContextFromRecord,
  isOfficialAdapter,
  isRecordPendingHumanReview
} from "../shared/gradingPlatform";
import {
  AiDecisionProcessPanel,
  HumanReviewPanel,
  OpticalEvidenceStage,
  humanReviewBadge,
  siteSubmissionBadge,
  type HistoryRecordDetailRow
} from "./HumanReviewPanel";
import { ModelRoutingSettings } from "./ModelRoutingSettings";

type DesktopRoute = {
  id: "dashboard" | "jobs" | "job" | "templates" | "template" | "history" | "record" | "logs" | "models" | "browser-debug" | "plugins-debug" | "settings";
  parameter?: string;
};

type TemplateContext = {
  templateId: string;
  title: string;
  ready: boolean;
  questionText: string;
  referenceText: string;
  rubric: Rubric;
};

type PipelineSummary = {
  processed: number;
  reviewed: number;
  skipped: number;
  failures: number;
  lastScore?: number;
  lastMaxScore?: number;
  events: PipelineEvent[];
};

type TemplateMaterialImage = {
  id: string;
  file: File;
  preview: string;
  source: "paste" | "upload";
};

function questionTypeLabel(questionType: QuestionType | undefined): string {
  return questionType === "small" ? "小题" : "大题";
}

const desktopFontSizes = ["compact", "comfortable", "large"] as const;
type DesktopFontSize = typeof desktopFontSizes[number];
type DesktopDensity = "comfortable" | "compact";
const desktopFontWeights = [400, 500, 600, 700] as const;
type DesktopFontWeight = typeof desktopFontWeights[number];

const fontFamilyStacks = pluginFontStacks;
const monoFontStacks = pluginMonoFontStacks;
const typographyDefaultsVersionKey = "hengzhun.typographyDefaultsVersion";
const typographyDefaultsVersion = "platinum-optical-v2";

type DesktopPreferences = PluginUiPreferences & {
  fontSize: DesktopFontSize;
  density: DesktopDensity;
  fontFamily: UiFontFamily;
  monoFontFamily: UiMonoFontFamily;
  fontWeight: DesktopFontWeight;
  fontScale: number;
  lineHeight: number;
  letterSpacing: number;
  reduceMotion: boolean;
  materialMode: WindowMaterial;
  motionIntensity: MotionIntensity;
  surfaceOpacity: number;
  blurStrength: number;
  showLiveMessages: boolean;
  autoOpenStartUrl: boolean;
  windowsNotificationEnabled: boolean;
  notificationSoundEnabled: boolean;
};

const defaultDesktopPreferences: DesktopPreferences = {
  fontSize: "comfortable",
  density: "comfortable",
  fontFamily: "noto-sans-sc",
  monoFontFamily: "cascadia",
  fontWeight: 400,
  fontScale: 1,
  lineHeight: 1.5,
  letterSpacing: 0,
  accent: "blue",
  reduceMotion: false,
  materialMode: "mica",
  motionIntensity: "comfortable",
  surfaceOpacity: 94,
  blurStrength: 20,
  showLiveMessages: true,
  autoOpenStartUrl: true,
  windowsNotificationEnabled: true,
  notificationSoundEnabled: true,
  visible: true,
  defaultCollapsed: false,
  position: "bottom-right",
  confirmBeforeStart: true
};

function readDesktopPreferences(): DesktopPreferences {
  const legacyFontSize = localStorage.getItem("hengzhun.desktopFontSize");
  try {
    const saved = JSON.parse(localStorage.getItem("hengzhun.desktopPreferences") || "{}") as Partial<DesktopPreferences>;
    const accents: PluginAccent[] = ["teal", "blue", "green", "graphite"];
    const positions: PluginPosition[] = ["bottom-right", "bottom-left"];
    const materials: WindowMaterial[] = ["solid", "mica", "acrylic"];
    const motionIntensities: MotionIntensity[] = ["off", "comfortable", "lively"];
    const fontFamilies: UiFontFamily[] = ["system", "inter", "noto-sans-sc", "source-han-sans", "microsoft-yahei"];
    const monoFontFamilies: UiMonoFontFamily[] = ["cascadia", "consolas", "system"];
    const numericPreference = (value: unknown, fallback: number, min: number, max: number) => {
      const numberValue = typeof value === "number" ? value : Number(value);
      return Number.isFinite(numberValue) ? Math.min(max, Math.max(min, numberValue)) : fallback;
    };
    const hasOwn = (key: string) => Object.prototype.hasOwnProperty.call(saved, key);
    const hasTypographyPreferences = ["fontFamily", "monoFontFamily", "fontWeight", "fontScale", "lineHeight", "letterSpacing"].some(hasOwn);
    const hasLegacyTypographyDefaults = (!hasOwn("fontFamily") || saved.fontFamily === "system" || saved.fontFamily === "noto-sans-sc")
      && (!hasOwn("monoFontFamily") || saved.monoFontFamily === "cascadia")
      && (!hasOwn("fontWeight") || Number(saved.fontWeight) === 500)
      && (!hasOwn("fontScale") || Number(saved.fontScale) === 1 || Number(saved.fontScale) === 1.1)
      && (!hasOwn("lineHeight") || Number(saved.lineHeight) === 1.5)
      && (!hasOwn("letterSpacing") || Number(saved.letterSpacing) === 0);
    const shouldMigrateTypographyDefaults = localStorage.getItem(typographyDefaultsVersionKey) !== typographyDefaultsVersion
      && (!hasTypographyPreferences || hasLegacyTypographyDefaults);
    const hasLegacyTealAccent = !hasOwn("accent") || saved.accent === "teal";
    const shouldMigrateThemeDefaults = localStorage.getItem(typographyDefaultsVersionKey) !== typographyDefaultsVersion
      && hasLegacyTealAccent;
    const normalized: DesktopPreferences = {
      ...defaultDesktopPreferences,
      ...saved,
      fontSize: desktopFontSizes.includes((saved.fontSize || legacyFontSize) as DesktopFontSize) ? (saved.fontSize || legacyFontSize) as DesktopFontSize : "comfortable",
      density: saved.density === "compact" ? "compact" : "comfortable",
      fontFamily: shouldMigrateTypographyDefaults ? "noto-sans-sc" : fontFamilies.includes(saved.fontFamily as UiFontFamily) ? saved.fontFamily as UiFontFamily : "noto-sans-sc",
      monoFontFamily: monoFontFamilies.includes(saved.monoFontFamily as UiMonoFontFamily) ? saved.monoFontFamily as UiMonoFontFamily : "cascadia",
      fontWeight: shouldMigrateTypographyDefaults ? 400 : desktopFontWeights.includes(Number(saved.fontWeight) as DesktopFontWeight) ? Number(saved.fontWeight) as DesktopFontWeight : 400,
      fontScale: shouldMigrateTypographyDefaults ? 1 : numericPreference(saved.fontScale, 1, 0.9, 1.2),
      lineHeight: numericPreference(saved.lineHeight, 1.5, 1.3, 1.9),
      letterSpacing: numericPreference(saved.letterSpacing, 0, -0.02, 0.06),
      accent: shouldMigrateThemeDefaults ? "blue" : accents.includes(saved.accent as PluginAccent) ? saved.accent as PluginAccent : "blue",
      position: positions.includes(saved.position as PluginPosition) ? saved.position as PluginPosition : "bottom-right",
      materialMode: materials.includes(saved.materialMode as WindowMaterial) ? saved.materialMode as WindowMaterial : "mica",
      motionIntensity: motionIntensities.includes(saved.motionIntensity as MotionIntensity) ? saved.motionIntensity as MotionIntensity : "comfortable",
      surfaceOpacity: shouldMigrateTypographyDefaults ? 94 : numericPreference(saved.surfaceOpacity, 94, 50, 100),
      blurStrength: numericPreference(saved.blurStrength, 20, 12, 28),
      windowsNotificationEnabled: saved.windowsNotificationEnabled !== false,
      notificationSoundEnabled: saved.notificationSoundEnabled !== false
    };
    localStorage.setItem(typographyDefaultsVersionKey, typographyDefaultsVersion);
    if (shouldMigrateTypographyDefaults || shouldMigrateThemeDefaults) {
      localStorage.setItem("hengzhun.desktopPreferences", JSON.stringify(normalized));
    }
    return normalized;
  } catch {
    return { ...defaultDesktopPreferences };
  }
}

function useSystemReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined"
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  return reduced;
}

const routeTitles: Record<DesktopRoute["id"], { eyebrow: string; title: string; description: string }> = {
  dashboard: { eyebrow: "工作台", title: "智能阅卷", description: "查看当前任务、运行状态和需要处理的答卷。" },
  jobs: { eyebrow: "批改任务", title: "任务管理", description: "创建任务并连接已经打开的目标阅卷页面。" },
  job: { eyebrow: "当前任务", title: "实时批改", description: "对照评分标准查看网页，并控制连续批改进度。" },
  templates: { eyebrow: "评分资料", title: "评分标准", description: "管理已保存且可继续修改的题目、答案和逐点评分规则。" },
  template: { eyebrow: "评分资料", title: "评分标准详情", description: "核对题目、参考答案和每一个评分点。" },
  history: { eyebrow: "批改记录", title: "历史记录", description: "查找本机保存的答卷结果和人工复核记录。" },
  record: { eyebrow: "批改记录", title: "答卷详情", description: "查看单份答卷的得分、依据和教师评语。" },
  logs: { eyebrow: "开发工具", title: "运行日志", description: "查看模型、评分、存储和网页自动化的详细过程。" },
  models: { eyebrow: "应用设置", title: "教师模型", description: "配置视觉模型服务、连接参数和批改策略。" },
  "browser-debug": { eyebrow: "开发工具", title: "浏览器诊断", description: "检查网页导航、登录状态、学生图像和页面控件。" },
  "plugins-debug": { eyebrow: "开发工具", title: "插件诊断", description: "检查站点适配、网页能力和批改流程连接状态。" },
  settings: { eyebrow: "应用设置", title: "应用设置", description: "管理启动页面、异常处理和本地数据。" }
};

const defaultBrowserState: EmbeddedBrowserState = {
  url: "",
  title: "目标阅卷网站",
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
  security: "unknown",
  visible: false,
  crashed: false,
  plugin: { ...EMPTY_PLUGIN_STATUS, capabilities: { ...EMPTY_PLUGIN_STATUS.capabilities } }
};

type ResponsesAgentFormConfig = NonNullable<ModelConfigInput["responsesAgent"]> & { backendGuardrailsEnabled?: boolean };

const defaultResponsesAgentConfig: ResponsesAgentFormConfig = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "",
  reasoningEffort: "disabled",
  timeoutMs: DEFAULT_RESPONSES_AGENT_TIMEOUT_MS,
  maxOutputTokens: DEFAULT_RESPONSES_AGENT_MAX_OUTPUT_TOKENS,
  maxToolRounds: DEFAULT_RESPONSES_AGENT_MAX_TOOL_ROUNDS,
  maxRegions: DEFAULT_RESPONSES_AGENT_MAX_REGIONS,
  backendGuardrailsEnabled: true,
  independentVerifierEnabled: false,
  verifierBaseUrl: "",
  verifierApiKey: "",
  verifierModel: "",
  verifierReasoningEffort: "low"
};

function normalizeResponsesAgentFormConfig(value: NonNullable<ModelConfigInput["responsesAgent"]>): ResponsesAgentFormConfig {
  const config = value as ResponsesAgentFormConfig;
  return {
    ...config,
    backendGuardrailsEnabled: config.backendGuardrailsEnabled !== false,
    apiKey: "",
    verifierApiKey: ""
  };
}

const defaultModelConfig: ModelConfigInput = {
  name: "默认 OpenAI 兼容服务",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  visionModel: "",
  textModel: "",
  reviewBaseUrl: "",
  reviewApiKey: "",
  reviewModel: "",
  timeoutMs: DEFAULT_MODEL_TIMEOUT_MS,
  maxRetries: 1,
  maxConcurrency: 2,
  maxOutputTokens: 4096,
  unreadableReviewThreshold: DEFAULT_UNREADABLE_REVIEW_THRESHOLD,
  largeQuestionWorkflow: "staged",
  stagedLayoutEngine: "paddleocr",
  responsesAgent: defaultResponsesAgentConfig,
  smallQuestionBlindReviewEnabled: true,
  teacherReasoningEffort: DEFAULT_TEACHER_REASONING_EFFORT,
  reviewReasoningEffort: DEFAULT_REVIEW_REASONING_EFFORT,
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

function getHost() {
  return (window as Window & { electronHost?: ElectronHostBridge }).electronHost;
}

function normalizeBrowserAddress(value: string, currentUrl: string) {
  const input = value.trim();
  if (!input) throw new Error("请输入目标阅卷网站地址");

  // When the user enters a path while viewing a local test site, keep that
  // path on the current local origin instead of turning it into an HTTPS
  // hostname. The Electron session performs the same validation again.
  if (input.startsWith("/")) {
    try {
      const current = new URL(currentUrl);
      if (current.protocol === "http:" || current.protocol === "https:") {
        return new URL(input, current.origin).href;
      }
    } catch {
      // Fall through to the normal URL error below.
    }
    throw new Error("相对地址只能在已打开的网页中使用");
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(input)) {
    const url = new URL(input);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("目标地址仅支持 HTTP 或 HTTPS 网页");
    }
    return url.href;
  }

  const localInput = /^(localhost|127\.0\.0\.1)(:\d+)?(?:\/|$)/i.test(input);
  return new URL(`${localInput ? "http" : "https"}://${input}`).href;
}

function parseDesktopRoute(pathname: string): DesktopRoute {
  const parts = pathname.split("/").filter(Boolean).map((value) => decodeURIComponent(value));
  if (!parts.length) return { id: "dashboard" };
  if (parts[0] === "jobs" && parts[1]) return { id: "job", parameter: parts[1] };
  if (parts[0] === "jobs") return { id: "jobs" };
  if (parts[0] === "templates" && parts[1]) return { id: "template", parameter: parts[1] };
  if (parts[0] === "templates") return { id: "templates" };
  if (parts[0] === "history" && parts[1]) return { id: "record", parameter: parts[1] };
  if (parts[0] === "history") return { id: "history" };
  if (parts[0] === "logs") return { id: "logs" };
  if (parts[0] === "models") return { id: "models" };
  if (parts[0] === "debug" && parts[1] === "browser") return { id: "browser-debug" };
  if (parts[0] === "debug" && parts[1] === "plugins") return { id: "plugins-debug" };
  if (parts[0] === "settings") return { id: "settings" };
  return { id: "dashboard" };
}

function routePath(route: DesktopRoute) {
  switch (route.id) {
    case "jobs": return "/jobs";
    case "job": return `/jobs/${encodeURIComponent(route.parameter || "current")}`;
    case "templates": return "/templates";
    case "template": return `/templates/${encodeURIComponent(route.parameter || "")}`;
    case "history": return "/history";
    case "record": return `/history/${encodeURIComponent(route.parameter || "")}`;
    case "logs": return "/logs";
    case "models": return "/models";
    case "browser-debug": return "/debug/browser";
    case "plugins-debug": return "/debug/plugins";
    case "settings": return "/settings";
    default: return "/";
  }
}

function navigatePath(route: DesktopRoute) {
  return `${routePath(route)}?electron=1`;
}

function sharedElementName(prefix: string, value: string) {
  return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function sharedElementStyle(name: string) {
  return { viewTransitionName: name } as CSSProperties;
}

function reducePipelineEvents(events: PipelineEvent[]): PipelineSummary {
  return events.reduce<PipelineSummary>((summary, event) => {
    const next = { ...summary, events: [...summary.events, event].slice(-50) };
    if (event.type === "page_completed") {
      next.processed += 1;
      if (event.requiresReview) next.reviewed += 1;
      next.lastScore = event.score;
      next.lastMaxScore = event.maxScore;
    }
    if (event.type === "page_skipped") next.skipped += 1;
    if (event.type === "page_failed") next.failures += 1;
    return next;
  }, { processed: 0, reviewed: 0, skipped: 0, failures: 0, events: [] });
}

function phaseLabel(phase: PluginPhase) {
  const labels: Record<PluginPhase, string> = {
    disconnected: "未连接", handshaking: "连接中", idle: "待机", preflight: "页面检查",
    ready: "已就绪", extracting: "读取答卷", grading: "模型批改", writing_score: "写入分数",
    submitting: "提交分数", verifying: "校验提交", navigating_next: "进入下一份",
    completed: "批次完成", skipped: "跳过当前", paused: "已暂停", failed: "异常"
  };
  return labels[phase];
}

function hasCompletePluginCapabilities(capabilities: EmbeddedBrowserState["plugin"]["capabilities"]) {
  return capabilities.answerImage
    && capabilities.scoreInput
    && capabilities.submit
    && capabilities.next;
}

function formatTime(value: unknown) {
  if (typeof value !== "string") return "--:--:--";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "--:--:--" : date.toLocaleTimeString("zh-CN", { hour12: false });
}

function useElectronState() {
  const [browser, setBrowser] = useState(defaultBrowserState);
  const [summary, setSummary] = useState<PipelineSummary>({ processed: 0, reviewed: 0, skipped: 0, failures: 0, events: [] });
  useEffect(() => {
    const host = getHost();
    if (!host) return;
    const removeBrowser = host.onBrowserState(setBrowser);
    const removePipeline = host.onPipelineEvent((event) => setSummary((previous) => reducePipelineEvents([...previous.events, event])));
    void host.getBrowserState().then(setBrowser);
    void host.getPipelineEvents().then((events) => setSummary(reducePipelineEvents(events)));
    return () => {
      removeBrowser();
      removePipeline();
    };
  }, []);
  return { browser, summary };
}

function TopNavLink({
  route,
  active,
  icon,
  label,
  badge
}: {
  route: DesktopRoute;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  badge?: React.ReactNode;
}) {
  return (
    <a
      className={active ? "optical-top-tab active" : "optical-top-tab"}
      href={navigatePath(route)}
      aria-current={active ? "page" : undefined}
    >
      {icon}
      <span>{label}</span>
      {badge}
    </a>
  );
}

function DesktopTopChrome({
  route,
  browser,
  pendingReviewCount,
  diagOpen,
  onDiagOpenChange
}: {
  route: DesktopRoute;
  browser: EmbeddedBrowserState;
  pendingReviewCount: number;
  diagOpen: boolean;
  onDiagOpenChange: (next: boolean) => void;
}) {
  const diagRef = useRef<HTMLDivElement>(null);
  const official = isOfficialAdapter(browser.plugin.adapterId);
  const isPipelineActive = Boolean(
    browser.plugin.connected
    && ["extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next", "preflight"].includes(browser.plugin.phase)
  );
  const workbenchActive = route.id === "dashboard" || route.id === "jobs" || route.id === "job";
  const recordsActive = route.id === "history" || route.id === "record";
  const templatesActive = route.id === "templates" || route.id === "template";
  const settingsActive = route.id === "models" || route.id === "settings";
  const diagActive = route.id === "logs" || route.id === "browser-debug" || route.id === "plugins-debug";

  useEffect(() => {
    onDiagOpenChange(false);
  }, [route.id, route.parameter, onDiagOpenChange]);

  useEffect(() => {
    if (!diagOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!diagRef.current?.contains(event.target as Node)) {
        onDiagOpenChange(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [diagOpen, onDiagOpenChange]);

  return (
    <header className="optical-top-chrome">
      <a className="optical-brand" href="/?electron=1">
        <span className="optical-brand-emblem"><ShieldCheck size={16} /></span>
        <div>
          <strong>衡准</strong>
          <small>智学网物理评分台</small>
        </div>
      </a>

      <nav className="optical-top-tabs" aria-label="主工作区导航">
        <TopNavLink
          route={{ id: "dashboard" }}
          active={workbenchActive}
          icon={<LayoutDashboard size={14} />}
          label="阅卷工作台"
          badge={isPipelineActive ? <span className="desktop-live-dot online pulse" title="自动批改运行中" /> : undefined}
        />
        <TopNavLink
          route={{ id: "history" }}
          active={recordsActive}
          icon={<History size={14} />}
          label="记录与复核"
          badge={pendingReviewCount > 0 ? <em className="optical-tab-count">{pendingReviewCount}</em> : undefined}
        />
        <TopNavLink
          route={{ id: "templates" }}
          active={templatesActive}
          icon={<BookOpenCheck size={14} />}
          label="评分标准"
        />
        <TopNavLink
          route={{ id: "models" }}
          active={settingsActive}
          icon={<Bot size={14} />}
          label="模型与设置"
        />
      </nav>

      <div className="optical-top-right">
        <span className={`optical-adapter-chip ${browser.plugin.connected ? "official" : "idle"}`}>
          <span className={browser.plugin.connected ? "desktop-live-dot online" : "desktop-live-dot"} />
          <b>{browser.plugin.connected ? (official ? "智学网已连接" : "网页已连接") : "等待智学网页面"}</b>
        </span>

        {browser.plugin.questionLabel && (
          <span className="optical-question-chip">
            {browser.plugin.questionLabel}
          </span>
        )}

        <div className="optical-diag-menu" ref={diagRef}>
          <button
            type="button"
            className={diagActive || diagOpen ? "optical-diag-trigger active" : "optical-diag-trigger"}
            onClick={() => onDiagOpenChange(!diagOpen)}
            aria-expanded={diagOpen}
          >
            <TerminalSquare size={14} />
            <span>诊断与日志</span>
            <ChevronDown size={13} />
          </button>
          {diagOpen && (
            <div className="optical-diag-popover" role="menu">
              <a href="/logs?electron=1" role="menuitem"><FileClock size={14} />运行日志</a>
              <a href="/debug/browser?electron=1" role="menuitem"><Globe2 size={14} />浏览器诊断</a>
              <a href="/debug/plugins?electron=1" role="menuitem"><Plug size={14} />插件与能力矩阵</a>
              <a href="/settings?electron=1" role="menuitem"><Settings size={14} />应用与外观设置</a>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function DesktopTelemetryBar({
  browser,
  summary
}: {
  browser: EmbeddedBrowserState;
  summary: PipelineSummary;
}) {
  return (
    <footer className="optical-telemetry-bar" aria-label="系统运行状态栏">
      <div className="optical-telemetry-left">
        <span className="optical-telemetry-pill">
          <i className={browser.plugin.connected ? "ok" : ""} />
          {browser.plugin.connected ? "阅卷页面已连接" : "未连接阅卷页面"}
        </span>
        <span>阶段：{phaseLabel(browser.plugin.phase)}</span>
        <span>本轮已批 <b>{summary.processed}</b></span>
        <span>需人工复核 <b>{summary.reviewed}</b></span>
        <span>连续失败 <b>{browser.plugin.consecutiveFailures} / 3</b></span>
      </div>
      <div className="optical-telemetry-right">
        <a href="/logs?electron=1">运行日志</a>
      </div>
    </footer>
  );
}

function PageHeader({ route, browser }: { route: DesktopRoute; browser: EmbeddedBrowserState }) {
  const details = route.id === "template" && route.parameter === "new"
    ? { eyebrow: "评分标准", title: "新建评分标准", description: "导入题目和参考答案，生成、核对并保存新的评分规则。" }
    : route.id === "job" && route.parameter === "new"
    ? { eyebrow: "批改任务", title: "新建批改任务", description: "按照引导完成模型、评分标准、阅卷页面和安全试运行检查。" }
    : routeTitles[route.id];
  const isSettingsPair = route.id === "models" || route.id === "settings";
  return <header className="desktop-page-header">
    <div><span>{details.eyebrow}</span><h1>{details.title}</h1><p>{details.description}</p></div>
    <div className="desktop-header-status">
      {isSettingsPair && (
        <div className="optical-subroute-switch" role="navigation" aria-label="模型与应用设置切换">
          <a className={route.id === "models" ? "active" : ""} href="/models?electron=1">教师与审验模型</a>
          <a className={route.id === "settings" ? "active" : ""} href="/settings?electron=1">平台与外观设置</a>
        </div>
      )}
      <span className={browser.plugin.connected ? "connected" : "disconnected"}>{browser.plugin.connected ? <Wifi size={14} /> : <WifiOff size={14} />}{browser.plugin.connected ? "页面已连接" : "页面未连接"}</span>
      <span><Activity size={14} />{phaseLabel(browser.plugin.phase)}</span>
    </div>
  </header>;
}

function RecentEvents({ events, limit = 8 }: { events: PipelineEvent[]; limit?: number }) {
  const visible = events.slice(-limit).reverse();
  return <ol className="desktop-event-list">
    {visible.length === 0 ? <li className="empty"><span>--:--:--</span><div><strong>等待批改记录</strong><p>打开实时批改并检查目标阅卷页面。</p></div></li> : visible.map((event, index) => <li key={`${event.timestamp || "event"}-${index}`}>
      <span>{formatTime(event.timestamp)}</span><div><strong>{pipelineEventLabel(event)}</strong><p>{event.phase ? phaseLabel(event.phase) : String(event.adapterId || "系统")}</p></div>
    </li>)}
  </ol>;
}

function useTemplateContext() {
  const [template, setTemplate] = useState<TemplateContext | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(() => {
    setError("");
    const host = getHost();
    const request = host?.getTemplateContext() ?? api<TemplateContext>("/api/pipeline/fixture");
    void request.then((value) => setTemplate(value as TemplateContext)).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "模板读取失败"));
  }, []);
  const bind = useCallback(async (templateId: string) => {
    const host = getHost();
    if (!host) throw new Error("当前环境无法绑定真实批改任务");
    const [detail, browserState] = await Promise.all([
      api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(templateId)}`),
      host.getBrowserState()
    ]);
    if (!browserState.url || browserState.url === "about:blank") {
      throw new Error("请先打开当前目标阅卷页面，再绑定评分标准");
    }
    const inspection = await host.inspectTargetPage();
    if (!inspection.scoreFields.length) throw new Error("当前阅卷页面没有可用于匹配的最终总分框");
    const alignment = buildPipelineScoreAlignment(detail.rubric, inspection.scoreFields);
    if (!alignment.ok) throw new Error(alignment.issues.join("；") || "网页总分与评分标准不匹配");
    const questionAlignment = verifyQuestionAlignment({
      pageQuestionLabel: inspection.questionLabel,
      pageTitle: inspection.pageTitle,
      rubricTitle: detail.rubric.title || detail.title
    });
    if (!questionAlignment.ok) {
      throw new Error(questionAlignment.issues.join("；"));
    }
    const context = await host.selectPipelineTask({
      mode: "production",
      templateId: detail.id,
      targetUrl: browserState.url
    });
    setTemplate(context);
    return context;
  }, []);
  const enterTest = useCallback(async () => {
    const host = getHost();
    if (!host) throw new Error("当前环境无法打开本地测试页面");
    const context = await host.selectPipelineTask({ mode: "test" });
    setTemplate(context);
    return context;
  }, []);
  useEffect(reload, [reload]);
  return { template, error, reload, bind, enterTest };
}

function BrowserSurface({ className = "", visible = true }: { className?: string; visible?: boolean }) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = getHost();
    const element = surfaceRef.current;
    if (!host || !element) return;
    let frame = 0;
    const report = () => {
      if (!visible) {
        host.setBrowserVisible(false);
        return;
      }
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        if (rect.width > 1 && rect.height > 1) {
          host.setBrowserSurface({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
          host.setBrowserVisible(true);
        }
      });
    };
    const observer = new ResizeObserver(report);
    observer.observe(element);
    const removeRequest = host.onBrowserSurfaceRequest(report);
    window.addEventListener("resize", report);
    window.addEventListener("scroll", report, true);
    report();
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      removeRequest();
      window.removeEventListener("resize", report);
      window.removeEventListener("scroll", report, true);
      host.setBrowserVisible(false);
    };
  }, [visible]);
  return <div ref={surfaceRef} className={`desktop-browser-surface ${className}`} aria-label="真实阅卷网页浏览器窗口">
    <div><Globe2 size={24} /><span>正在连接内嵌浏览器窗口</span></div>
  </div>;
}

function BrowserToolbar({ browser, compact = false }: { browser: EmbeddedBrowserState; compact?: boolean }) {
  const [address, setAddress] = useState(browser.url);
  const [message, setMessage] = useState("");
  useEffect(() => setAddress(browser.url), [browser.url]);
  const action = async (value: BrowserAction) => {
    try {
      const host = getHost();
      if (!host) throw new Error("桌面端控制桥接尚未就绪，请稍后重试");
      const result = await host.runBrowserAction(value);
      setMessage(result?.message || "");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "浏览器操作失败");
    }
  };
  const navigate = async () => {
    try {
      const host = getHost();
      if (!host) throw new Error("桌面端控制桥接尚未就绪，请稍后重试");
      const normalized = normalizeBrowserAddress(address, browser.url);
      setAddress(normalized);
      setMessage("正在打开网页…");
      await host.navigateBrowser(normalized);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "网页地址无效");
    }
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void navigate();
  };
  const handleAddressKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    // Some embedded Electron layouts can consume the native form submit
    // event. Handle Enter directly as well, while preventing a duplicate
    // submit from the browser's implicit form behavior.
    event.preventDefault();
    event.stopPropagation();
    void navigate();
  };
  return <div className={compact ? "desktop-browser-toolbar compact" : "desktop-browser-toolbar"}>
    <div className="desktop-browser-nav">
      <button title="后退" disabled={!browser.canGoBack} onClick={() => void action("back")}><ArrowLeft size={16} /></button>
      <button title="前进" disabled={!browser.canGoForward} onClick={() => void action("forward")}><ArrowRight size={16} /></button>
      <button title={browser.isLoading ? "停止加载" : "刷新"} onClick={() => void action(browser.isLoading ? "stop" : "reload")}>{browser.isLoading ? <XCircle size={16} /> : <RefreshCw className={browser.isLoading ? "spin" : ""} size={16} />}</button>
      <button title="返回内置测试站" onClick={() => void action("home")}><Home size={16} /></button>
    </div>
    <form className="desktop-address" onSubmit={submit}>
      <span title={browser.security === "secure" ? "HTTPS 安全连接" : browser.security === "local" ? "本机网页" : "非安全连接"}>{browser.security === "secure" || browser.security === "local" ? <Lock size={13} /> : <AlertTriangle size={13} />}</span>
      <input aria-label="目标阅卷网站地址" value={address} onChange={(event) => { setAddress(event.target.value); setMessage(""); }} onKeyDown={handleAddressKeyDown} spellCheck={false} enterKeyHint="go" />
    </form>
    <span className={browser.plugin.connected ? "desktop-plugin-pill online" : "desktop-plugin-pill"}>{browser.plugin.connected ? <Plug size={13} /> : <Unplug size={13} />}{compact ? phaseLabel(browser.plugin.phase) : browser.plugin.adapterId}</span>
    <div className="desktop-browser-tools">
      <button title="保存网页截图" onClick={() => void action("capture_screenshot")}><Camera size={16} /></button>
      <button title="打开目标网页开发者工具" onClick={() => void action("open_devtools")}><Code2 size={16} /></button>
      <button title="重新加载插件" onClick={() => void action("reload_plugin")}><RotateCcw size={16} /></button>
    </div>
    {message && <span className="desktop-toolbar-message" role="status" aria-live="polite">{message}</span>}
  </div>;
}

function PipelineControls({
  browser,
  confirmBeforeStart,
  template
}: {
  browser: EmbeddedBrowserState;
  confirmBeforeStart: boolean;
  template?: TemplateContext | null;
}) {
  const [pending, setPending] = useState<PipelineControl | null>(null);
  const [error, setError] = useState("");
  const questionAlignment = useMemo(() => {
    if (!template) return null;
    return verifyQuestionAlignment({
      pageQuestionLabel: browser.plugin.questionLabel,
      pageTitle: browser.title,
      rubricTitle: template.rubric?.title || template.title
    });
  }, [template, browser.plugin.questionLabel, browser.title]);

  const send = async (control: PipelineControl) => {
    if (control === "start" && questionAlignment && !questionAlignment.ok) {
      setError(questionAlignment.issues[0] || "题目不一致");
      return;
    }
    if (control === "start" && confirmBeforeStart && !window.confirm("开始批改会向当前阅卷网站写入并提交真实分数，确定继续吗？")) return;
    setPending(control); setError("");
    try {
      const host = getHost();
      if (!host) throw new Error("桌面端控制桥接尚未就绪");
      await host.controlPipeline(control);
    } catch (reason) {
      setError(cleanPipelineError(reason instanceof Error ? reason.message : reason) || "流水线控制失败");
    }
    finally { window.setTimeout(() => setPending(null), 280); }
  };
  const active = ["extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next", "preflight"].includes(browser.plugin.phase);
  const questionMismatch = Boolean(questionAlignment && !questionAlignment.ok);
  const pageReady = Boolean(template?.ready) && hasCompletePluginCapabilities(browser.plugin.capabilities) && browser.plugin.phase === "ready" && !questionMismatch;
  const statusMessage = error || (questionMismatch ? questionAlignment!.issues[0] : !template?.ready ? "请先选择并绑定可用于真实任务的评分标准" : browser.plugin.message);
  return <div id="desktop-pipeline-controls" className="desktop-pipeline-controls">
    <div><span className={active ? "desktop-live-dot online pulse" : questionMismatch ? "desktop-live-dot offline" : "desktop-live-dot"} /><div><strong>{error ? "启动失败" : questionMismatch ? "题目不匹配" : phaseLabel(browser.plugin.phase)}</strong><small title={statusMessage}>{statusMessage}</small></div></div>
    <button className="primary" disabled={active || pending !== null || !pageReady} title={questionMismatch ? questionAlignment!.issues[0] : undefined} onClick={() => void send("start")}>{pending === "start" ? <LoaderCircle className="spin" size={15} /> : <CirclePlay size={15} />}开始批改</button>
    <button title="暂停流水线" disabled={!active || pending !== null} onClick={() => void send("pause")}><CirclePause size={16} /></button>
    <button title="停止流水线" disabled={!active || pending !== null} onClick={() => void send("stop")}><Square size={15} /></button>
    <button title={browser.plugin.capabilities.skip ? "记录异常并跳过当前答卷" : "当前页面不支持跳过（批完当前份前无法进入下一份）"} disabled={pending !== null || !browser.plugin.capabilities.skip} onClick={() => void send("skip")}><SkipForward size={16} /></button>
  </div>;
}

const pipelineStageDefinitions = [
  { id: "extracting", label: "读取答卷" },
  { id: "grading", label: "模型批改" },
  { id: "writing_score", label: "写入分数" },
  { id: "verifying", label: "校验提交" },
  { id: "navigating_next", label: "下一份" }
] as const;

function pipelineStageIndex(phase: PluginPhase) {
  if (phase === "completed" || phase === "skipped") return pipelineStageDefinitions.length - 1;
  const index = pipelineStageDefinitions.findIndex((stage) => stage.id === phase);
  return index >= 0 ? index : -1;
}

function PipelineStageRail({ phase }: { phase: PluginPhase }) {
  const activeIndex = pipelineStageIndex(phase);
  const terminalTone = phase === "failed" ? "error" : phase === "skipped" ? "warning" : phase === "completed" ? "success" : "active";
  return <div className={`desktop-pipeline-rail ${terminalTone}`} aria-label="当前批改阶段">
    {pipelineStageDefinitions.map((stage, index) => {
      const completed = activeIndex >= 0 && index < activeIndex;
      const active = index === activeIndex && ["extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next"].includes(phase);
      return <div className={completed ? "complete" : active ? "active" : ""} key={stage.id}>
        <span className="desktop-pipeline-rail-dot" />
        <strong>{stage.label}</strong>
        {index < pipelineStageDefinitions.length - 1 && <i />}
      </div>;
    })}
  </div>;
}

function CapabilityMatrixList({ adapterId }: { adapterId?: string }) {
  const descriptor = getSourceAdapterDescriptor(adapterId);
  const items = [
    { label: "自动读取真实学生姓名 / 学号", supported: descriptor.capabilities.supportsStudentIdentity, note: descriptor.identityBoundaryNote },
    { label: "读取当前题目名称与页内进度", supported: descriptor.capabilities.supportsQuestionLabel && descriptor.capabilities.supportsBatchProgress, note: "从网页可观测控件读取，不推算学生档案" },
    { label: "自动写入总分并提交校验", supported: descriptor.capabilities.supportsAutoSubmit, note: descriptor.capabilities.supportsSegmentWriteBack ? "支持分小问写分" : "智学网仅支持写入最终总分框（可选“优”标记）" },
    { label: "人工复核后自动回写智学网", supported: descriptor.capabilities.supportsPostReviewWriteBack, note: descriptor.postReviewNote },
    { label: "未批完跳过当前答卷", supported: descriptor.capabilities.supportsSkip, note: "智学网规则：未保存当前份前禁用“下一份”" }
  ];
  return (
    <div className="optical-capabilities-tab">
      <div className="optical-capability-banner">
        <strong>{descriptor.name}</strong>
        <span>{descriptor.badgeLabel}</span>
        <p>{descriptor.summary}</p>
      </div>
      <ul className="optical-capability-list">
        {items.map((item) => (
          <li key={item.label} className={item.supported ? "yes" : "no"}>
            <div>
              <strong>{item.label}</strong>
              <b>{item.supported ? "支持" : "不支持"}</b>
            </div>
            <small>{item.note}</small>
          </li>
        ))}
      </ul>
      <div className="optical-architecture-strip">
        <span>解耦流水线（已预留本地图片 / PDF / 自有系统扩展）</span>
        <ol>
          {PIPELINE_ARCHITECTURE_STAGES.map((stage, idx) => (
            <li key={stage.id}>
              <i>0{idx + 1}</i>
              <div>
                <strong>{stage.label}</strong>
                <small>{stage.currentRole}</small>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function TemplateInspector({
  template,
  browser,
  summary,
  inspectedRow,
  detailLoading,
  detailError,
  showSwitchStatus,
  onRetryDetail,
  activeTab,
  onTabChange,
  onRecordUpdated,
  onJumpToBrowser
}: {
  template: TemplateContext | null;
  browser: EmbeddedBrowserState;
  summary: PipelineSummary;
  inspectedRow: HistoryRecordDetailRow | null;
  detailLoading: boolean;
  detailError: string;
  showSwitchStatus: boolean;
  onRetryDetail: () => void;
  activeTab: "rubric" | "review" | "capabilities";
  onTabChange: (tab: "rubric" | "review" | "capabilities") => void;
  onRecordUpdated: (row: HistoryRecordDetailRow) => void;
  onJumpToBrowser: () => void;
}) {
  const inspectorScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (inspectorScroll.current) inspectorScroll.current.scrollTop = 0; }, [inspectedRow?.record.id]);
  const emptyState = <div className="desktop-inspector-empty" role="status"><BookOpenCheck size={24} /><strong>尚未加载评分标准</strong><span>选择或绑定评分标准后，这里会显示题目原文与逐点判分依据。</span></div>;
  return <aside id="workbench-rubric-anchor" className="desktop-template-inspector">
    <div className="desktop-inspector-head"><div><span>当前评分标准</span><strong>{template?.title || "正在读取模板"}</strong></div><b>{template?.rubric.totalScore ?? "--"} 分</b></div>
    <div className="desktop-segmented" role="tablist">
      <button type="button" className={activeTab === "rubric" ? "active" : ""} onClick={() => onTabChange("rubric")}>题目与标准</button>
      <button type="button" className={activeTab === "review" ? "active" : ""} onClick={() => onTabChange("review")}>判分与复核</button>
      <button type="button" className={activeTab === "capabilities" ? "active" : ""} onClick={() => onTabChange("capabilities")}>动态与能力</button>
    </div>
    <div className="desktop-inspector-scroll" ref={inspectorScroll} inert={detailLoading && activeTab === "review"} aria-busy={detailLoading && activeTab === "review"}>
      {activeTab === "review" ? (
        (detailLoading && !inspectedRow) || detailError ? (
          <div className="desktop-inspector-empty" role={detailError ? "alert" : "status"}>
            {detailLoading && <LoaderCircle className="spin" size={24} />}
            <strong>{detailError || "正在加载所选答卷的判分详情…"}</strong>
            {detailError && <button type="button" onClick={onRetryDetail}>重新加载</button>}
          </div>
        ) : inspectedRow ? (
          <AiDecisionProcessPanel
            row={inspectedRow}
            onUpdated={onRecordUpdated}
            onJumpToBrowser={onJumpToBrowser}
          />
        ) : (
          <div className="desktop-inspector-empty" role="status">
            <Eye size={24} />
            <strong>尚未选择待核查答卷</strong>
            <span>从左侧「答卷任务流」点击任意一条答卷，即可立即查看 AI 逐小问判分过程、公式推导依据与扣分明细。</span>
          </div>
        )
      ) : activeTab === "capabilities" ? (
        <div className="desktop-workbench-activity">
          <section className="desktop-workbench-latest">
            <span>最近自动提交</span>
            <strong>{summary.lastScore === undefined ? "等待首份答卷" : `${summary.lastScore} / ${summary.lastMaxScore ?? "--"} 分`}</strong>
            <small>本轮已提交 {summary.processed} 份 · AI 标复核 {summary.reviewed} 份</small>
            <small className="desktop-workbench-current-state">当前网页：{browser.plugin.connected ? browser.plugin.adapterName || "已连接" : "未连接"} · {phaseLabel(browser.plugin.phase)}</small>
          </section>
          <CapabilityMatrixList adapterId={browser.plugin.adapterId} />
          <RecentEvents events={summary.events} limit={8} />
          <a href="/logs?electron=1">查看完整运行日志<ChevronRight size={13} /></a>
        </div>
      ) : !template ? emptyState : (
        <div className="optical-rubric-bundle">
          {template.questionText && (
            <details className="optical-question-fold">
              <summary><span>题目原文（点击展开）</span><ChevronDown size={14} /></summary>
              <div className="desktop-question-copy"><MathText value={template.questionText} formulaByDefault /></div>
            </details>
          )}
          <div className="desktop-rubric-copy">
            {template.rubric.subquestions.map((question) => <details key={question.id} open>
              <summary><div><strong>{question.id} · {question.title}</strong><span>{question.scorePoints.length} 个评分点</span></div><b>{question.maxScore} 分</b><ChevronDown size={14} /></summary>
              <ol>{question.scorePoints.map((point) => <li key={point.id}><div><span>{point.id}</span><b>{point.score} 分</b></div><strong>{point.title}</strong>{point.description && <MathText value={point.description} formulaByDefault />}{point.expected && <div className="desktop-rubric-expected"><span>判分依据</span><MathText value={point.expected} formulaByDefault /></div>}<ScorePointGuidance point={point} /></li>)}</ol>
            </details>)}
          </div>
        </div>
      )}
    </div>
    {showSwitchStatus && inspectedRow && activeTab === "review" && <span className="desktop-answer-switch-status" role="status">正在切换答卷…</span>}
    <div className="desktop-inspector-foot"><BookOpenCheck size={13} /><span>{template?.ready ? `本次任务使用评分标准 v${template.rubric.version}` : "尚未选择评分标准"}</span></div>
  </aside>;
}

function ActiveJobPage({ browser, summary, template, preferences, diagOpen }: { browser: EmbeddedBrowserState; summary: PipelineSummary; template: TemplateContext | null; preferences: DesktopPreferences; diagOpen: boolean }) {
  const [view, setView] = useState<"split" | "focus" | "inspector">("split");
  const [stageView, setStageView] = useState<"browser" | "evidence">("browser");
  const [inspectorTab, setInspectorTab] = useState<"rubric" | "review" | "capabilities">("rubric");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [streamFilter, setStreamFilter] = useState<"all" | "pending_review">("all");
  const [streamRows, setStreamRows] = useState<Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }>>([]);
  const [selectedRecordId, setSelectedRecordId] = useState<string>("");
  const [inspectedRow, setInspectedRow] = useState<HistoryRecordDetailRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [showSwitchStatus, setShowSwitchStatus] = useState(false);
  useEffect(() => {
    setShowSwitchStatus(false);
    if (!detailLoading) return;
    const timer = window.setTimeout(() => setShowSwitchStatus(true), 150);
    return () => window.clearTimeout(timer);
  }, [detailLoading, selectedRecordId]);
  const selectedRecordRef = useRef("");
  const detailCache = useRef<RecordDetailCache<HistoryRecordDetailRow> | null>(null);
  if (!detailCache.current) detailCache.current = new RecordDetailCache({
    revision: async (signal) => (await api<{ revision: string }>("/api/history-revision", { signal, cache: "no-store" })).revision,
    load: async (id, signal) => {
      const data = await api<{ records: HistoryRecordDetailRow[]; revision: string }>(
        `/api/history-records?recordId=${encodeURIComponent(id)}`, { signal, cache: "no-store" });
      const row = data.records[0];
      if (!row || row.record.id !== id) throw new Error("找不到所选答卷，请刷新任务流后重试");
      return { row, revision: data.revision };
    },
    prepare: (row, signal) => prepareAnswerImage(row.record.answerImage.url, signal),
    publish: ({ row, loading, error }) => {
      setInspectedRow(row);
      setDetailLoading(loading);
      setDetailError(error);
    }
  });
  const [setupTourOpen, setSetupTourOpen] = useState(false);

  const loadStream = useCallback(async () => {
    try {
      const payload = await api<{ records: Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }> }>(
        "/api/history-records?limit=200&summary=true"
      );
      setStreamRows(payload.records ?? []);
    } catch {
      // Keep previous stream rows if transient network error occurs.
    }
  }, []);

  useEffect(() => {
    void loadStream();
    const onUpdated = () => {
      detailCache.current!.invalidate();
      if (selectedRecordRef.current) void detailCache.current!.select(selectedRecordRef.current);
      void loadStream();
    };
    window.addEventListener("hengzhun:history-updated", onUpdated);
    return () => window.removeEventListener("hengzhun:history-updated", onUpdated);
  }, [loadStream]);

  useEffect(() => {
    if (summary.processed > 0 || summary.events.length > 0) {
      void loadStream();
    }
  }, [summary.processed, loadStream]);

  useEffect(() => () => { detailCache.current!.cancel(); }, []);

  useEffect(() => {
    if (stageView !== "evidence" || !selectedRecordId) return;
    const refresh = () => { void detailCache.current!.refresh(); };
    const timer = window.setInterval(refresh, 2000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [stageView, selectedRecordId]);

  const selectRecord = useCallback((recordId: string) => {
    selectedRecordRef.current = recordId;
    setSelectedRecordId(recordId);
    setStageView("evidence");
    setInspectorTab("review");
    return detailCache.current!.select(recordId);
  }, []);

  const questionAlignment = useMemo(() => {
    if (!template) return null;
    return verifyQuestionAlignment({
      pageQuestionLabel: browser.plugin.questionLabel,
      pageTitle: browser.title,
      rubricTitle: template.rubric?.title || template.title
    });
  }, [template, browser.plugin.questionLabel, browser.title]);

  const recentStreamRows = useMemo(() => streamRows.slice(0, 40), [streamRows]);

  const visibleStreamRows = useMemo(() => {
    if (streamFilter === "pending_review") {
      return streamRows.filter((row) => isRecordPendingHumanReview(row.record));
    }
    return recentStreamRows;
  }, [streamRows, recentStreamRows, streamFilter]);

  const pendingCount = useMemo(
    () => streamRows.filter((row) => isRecordPendingHumanReview(row.record)).length,
    [streamRows]
  );

  const pageReady = Boolean(template?.ready) && hasCompletePluginCapabilities(browser.plugin.capabilities) && browser.plugin.phase === "ready" && (!questionAlignment || questionAlignment.ok);
  const selectedSequenceIndex = useMemo(() => {
    const idx = streamRows.findIndex((row) => row.record.id === inspectedRow?.record.id);
    return idx >= 0 ? streamRows.length - idx : undefined;
  }, [streamRows, inspectedRow?.record.id]);

  return <div className="desktop-job-page" data-view={view} data-rail-collapsed={railCollapsed ? "true" : "false"}>
    <header className="desktop-workbench-cockpit">
      <div className="desktop-workbench-identity">
        <span>当前阅卷任务</span>
        <strong>{template?.title || browser.plugin.questionLabel || "选择评分标准并打开智学网阅卷题目"}</strong>
        <small>
          {browser.plugin.questionLabel ? `题目：${browser.plugin.questionLabel}` : "等待识别网页题目"}
          {template ? ` · 满分 ${template.rubric.totalScore} 分 (v${template.rubric.version})` : ""}
        </small>
      </div>
      <div className="desktop-workbench-status" aria-live="polite">
        <span className={browser.plugin.connected ? "connected" : ""}><i />{browser.plugin.connected ? "智学网已连接" : "未连接"}</span>
        <span className={questionAlignment && !questionAlignment.ok ? "warning" : pageReady ? "connected" : ""}><i />{questionAlignment && !questionAlignment.ok ? "题目不匹配" : !template?.ready ? "请先绑定评分标准" : pageReady ? "就绪可批改" : phaseLabel(browser.plugin.phase)}</span>
      </div>
      <div className="desktop-workbench-actions">
        <div className="desktop-workbench-view stage-mode" role="group" aria-label="中心光学舞台模式">
          <button type="button" aria-pressed={stageView === "browser"} onClick={() => setStageView("browser")}>智学网实时网页</button>
          <button
            type="button"
            aria-pressed={stageView === "evidence"}
            disabled={!inspectedRow && !streamRows.length}
            onClick={() => {
              if (!inspectedRow && streamRows[0]) {
                void selectRecord(streamRows[0].record.id);
              } else {
                setStageView("evidence");
                setInspectorTab("review");
              }
            }}
          >
            答卷图像与复核
          </button>
        </div>
        <button id="workbench-config-guide" className="desktop-workbench-guide-link" type="button" onClick={() => setSetupTourOpen(true)} title="查看配置步骤并进入六步安全向导">
          <ListChecks size={14} />引导
        </button>
        <div className="desktop-workbench-view" role="group" aria-label="工作台布局">
          <button type="button" aria-pressed={view === "split"} onClick={() => setView("split")}>三栏</button>
          <button type="button" aria-pressed={view === "focus"} onClick={() => setView("focus")}>专注</button>
          <button type="button" aria-pressed={view === "inspector"} onClick={() => setView("inspector")}>核对</button>
        </div>
      </div>
    </header>
    <div className="optical-control-ribbon">
      <PipelineControls browser={browser} confirmBeforeStart={preferences.confirmBeforeStart} template={template} />
      <PipelineStageRail phase={browser.plugin.phase} />
    </div>
    {questionAlignment && !questionAlignment.ok && (
      <div className="desktop-callout desktop-question-mismatch-callout" role="alert">
        <AlertTriangle size={18} />
        <div>
          <strong>防串题保护拦截：网页题目与当前评分标准不一致</strong>
          <p>{questionAlignment.issues[0]}</p>
        </div>
      </div>
    )}
    <div className="desktop-workbench optical-workbench-grid">
      <aside className={railCollapsed ? "optical-stream-rail collapsed" : "optical-stream-rail"} aria-label="答卷任务与近期复核流">
        <header className="optical-rail-header">
          {!railCollapsed && (
            <div>
              <strong>答卷任务流</strong>
              <small>按时间倒序 · 仅异常需复核打标</small>
            </div>
          )}
          <button
            type="button"
            className="optical-rail-collapse"
            title={railCollapsed ? "展开左侧答卷流" : "收起左侧答卷流"}
            onClick={() => setRailCollapsed((prev) => !prev)}
          >
            {railCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>
        </header>
        {!railCollapsed && (
          <>
            <div className="optical-rail-filters">
              <button
                type="button"
                className={streamFilter === "all" ? "active" : ""}
                onClick={() => setStreamFilter("all")}
              >
                全部 ({recentStreamRows.length})
              </button>
              <button
                type="button"
                className={streamFilter === "pending_review" ? "active" : ""}
                onClick={() => setStreamFilter("pending_review")}
              >
                需人工复核 ({pendingCount})
              </button>
            </div>
            <div className="optical-rail-list">
              {visibleStreamRows.length === 0 ? (
                <div className="optical-rail-empty">
                  <Layers size={18} />
                  <span>{streamFilter === "pending_review" ? "近期记录均为 AI 自动决断，暂无待复核项" : "等待自动批改产生答卷记录"}</span>
                </div>
              ) : (
                visibleStreamRows.map(({ record }, index) => {
                  const seq = streamRows.length - streamRows.findIndex((r) => r.record.id === record.id);
                  const clueLabel = formatRecordTaskLabel(record, seq);
                  const siteBadge = siteSubmissionBadge(record);
                  const revBadge = humanReviewBadge(record);
                  const selected = (inspectedRow?.record.id || selectedRecordId) === record.id && stageView === "evidence";
                  const showSiteTag = siteBadge.tone === "uncertain" || siteBadge.tone === "unsubmitted";
                  const showReviewTag = revBadge.tone !== "auto";
                  return (
                    <button
                      key={record.id}
                      type="button"
                      className={`optical-stream-card ${selected ? "selected" : ""} ${revBadge.tone}`}
                      onClick={() => void selectRecord(record.id)}
                    >
                      <div className="optical-stream-top">
                        <strong>{clueLabel.title}</strong>
                        <b className="optical-stream-score">{record.result.score}/{record.result.maxScore}</b>
                      </div>
                      <small className="optical-stream-clue">{clueLabel.clue}</small>
                      {(clueLabel.isSimulated || showSiteTag || showReviewTag) && (
                        <div className="optical-stream-tags">
                          {clueLabel.isSimulated && <i className="sim">模拟</i>}
                          {showSiteTag && <i className={`site-${siteBadge.tone}`}>{siteBadge.compactLabel}</i>}
                          {showReviewTag && <i className={`rev-${revBadge.tone}`}>{revBadge.label}</i>}
                        </div>
                      )}
                      <span className="optical-stream-time">{formatTime(record.createdAt)} · #{index + 1}</span>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </aside>

      <section
        id="workbench-browser-anchor"
        className={stageView === "evidence" ? "desktop-browser-pane evidence-mode" : "desktop-browser-pane"}
        aria-busy={stageView === "evidence" && detailLoading}
      >
        {stageView === "evidence" ? (inspectedRow ? (
          <div className="desktop-evidence-content" inert={detailLoading}>
            <OpticalEvidenceStage
              record={inspectedRow.record}
              sequenceIndex={selectedSequenceIndex}
              onReturnToBrowser={() => setStageView("browser")}
              onOpenFullRecord={(id) => pushRoute(`/history/${encodeURIComponent(id)}?electron=1`)}
            />
          </div>
        ) : (
          <div className="desktop-answer-loading" role={detailError ? "alert" : "status"}>
            {detailLoading && <LoaderCircle className="spin" size={28} />}
            <strong>{detailError || "正在加载所选答卷…"}</strong>
            {detailError && <button type="button" onClick={() => void selectRecord(selectedRecordId)}>重新加载</button>}
            <button type="button" onClick={() => setStageView("browser")}>返回阅卷网页</button>
          </div>
        )) : (
          <>
            <BrowserToolbar browser={browser} compact />
            <BrowserSurface visible={!setupTourOpen && !diagOpen && stageView === "browser"} />
            <footer className="desktop-workbench-footer">
              <span>已批改 <b>{summary.processed}</b></span>
              <span>跳过 <b>{summary.skipped}</b></span>
              <span>连续失败 <b>{browser.plugin.consecutiveFailures} / 3</b></span>
            </footer>
          </>
        )}
        {stageView === "evidence" && detailLoading && showSwitchStatus && inspectedRow && <span className="desktop-answer-switch-status" role="status">正在切换答卷…</span>}
      </section>

      <TemplateInspector
        template={template}
        browser={browser}
        summary={summary}
        inspectedRow={inspectedRow}
        detailLoading={detailLoading}
        detailError={detailError}
        showSwitchStatus={detailLoading && showSwitchStatus}
        onRetryDetail={() => void selectRecord(selectedRecordId)}
        activeTab={inspectorTab}
        onTabChange={setInspectorTab}
        onRecordUpdated={(updatedRow) => {
          detailCache.current!.invalidate();
          if (selectedRecordRef.current) void detailCache.current!.select(selectedRecordRef.current);
          setStreamRows((prev) =>
            prev.map((item) =>
              item.record.id === updatedRow.record.id
                ? { ...item, record: updatedRow.record }
                : item
            )
          );
        }}
        onJumpToBrowser={() => setStageView("browser")}
      />
    </div>
    {setupTourOpen && <WorkbenchSetupTour onClose={() => setSetupTourOpen(false)} onEnter={() => pushRoute("/jobs/new?electron=1")} />}
  </div>;
}

function WorkbenchSetupTour({ onClose, onEnter }: { onClose: () => void; onEnter: () => void }) {
  const steps = [
    { anchor: null, badge: "开始", title: "欢迎来到阅卷工作台", body: "从这里完成模型、评分标准和目标阅卷页面配置，再回到工作台核对题目与安全状态。导览会指向当前真实界面，不会替你提交成绩。" },
    { anchor: "desktop-pipeline-controls", badge: "1 / 3", title: "先完成模型与任务配置", body: "启动操作会在模型、评分标准和网页条件满足后解锁。点“进入配置向导”可逐项填写并检查必要设置。" },
    { anchor: "workbench-rubric-anchor", badge: "2 / 3", title: "核对本次评分标准", body: "右侧面板展示当前选中的题目与评分点。开始批改前，请确认题目、满分和评分依据与目标任务一致。" },
    { anchor: "workbench-browser-anchor", badge: "3 / 3", title: "连接并核对阅卷网页", body: "在内嵌网页中登录并打开待批改题目；工作台会检查答卷、评分控件和题目匹配状态。只有安全条件满足后才能启动。" }
  ] as const;
  const [stepIndex, setStepIndex] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [bubble, setBubble] = useState<{ left: number; top: number; width: number }>({ left: 16, top: 16, width: 390 });
  const step = steps[stepIndex];

  useEffect(() => {
    const update = () => {
      const target = step.anchor ? document.getElementById(step.anchor) : null;
      const width = Math.min(390, window.innerWidth - 32);
      if (!target) {
        setAnchor(null);
        setBubble({ left: (window.innerWidth - width) / 2, top: Math.max(16, (window.innerHeight - 300) / 2), width });
        return;
      }
      const rect = target.getBoundingClientRect();
      const left = Math.max(16, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 16));
      let top = rect.bottom + 16;
      if (top + 300 > window.innerHeight - 16) top = rect.top - 300 - 16;
      if (top < 16) top = Math.max(16, (window.innerHeight - 300) / 2);
      setAnchor({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
      setBubble({ left, top, width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observer = new ResizeObserver(update);
    observer.observe(document.documentElement);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer.disconnect();
    };
  }, [stepIndex]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return <div className="desktop-workbench-tour">
    <svg className="desktop-workbench-tour-mask" aria-hidden="true">
      <defs><mask id="workbench-tour-mask"><rect width="100%" height="100%" fill="white" />{anchor && <rect x={anchor.left - 10} y={anchor.top - 10} width={anchor.width + 20} height={anchor.height + 20} rx="12" fill="black" />}</mask></defs>
      <rect width="100%" height="100%" fill="rgba(23, 33, 38, .72)" mask="url(#workbench-tour-mask)" />
    </svg>
    {anchor && <div className="desktop-workbench-tour-aura" style={{ left: anchor.left - 10, top: anchor.top - 10, width: anchor.width + 20, height: anchor.height + 20 }} />}
    <section className="desktop-workbench-tour-bubble" style={{ left: bubble.left, top: bubble.top, width: bubble.width }} role="dialog" aria-modal="true" aria-labelledby="workbench-tour-title">
      <header><span>{step.badge} · 配置引导</span><button type="button" onClick={onClose} aria-label="关闭配置引导" title="关闭"><X size={16} /></button></header>
      <h2 id="workbench-tour-title">{step.title}</h2>
      <p>{step.body}</p>
      <footer>
        {stepIndex > 0 && <button type="button" className="desktop-secondary-action" onClick={() => setStepIndex((value) => value - 1)}>上一步</button>}
        {stepIndex < steps.length - 1
          ? <button type="button" className="desktop-save-button" onClick={() => setStepIndex((value) => value + 1)}>下一步<ChevronRight size={15} /></button>
          : <button type="button" className="desktop-save-button" onClick={onEnter}><ListChecks size={15} />进入配置向导<ChevronRight size={15} /></button>}
      </footer>
    </section>
  </div>;
}

const guideSteps = ["模型服务", "评分标准", "阅卷页面", "分值匹配", "安全试运行", "启动确认"] as const;

type GuideDraft = {
  step: number;
  templateId: string;
  verifyWrite: boolean;
};

function readGuideDraft(): GuideDraft {
  try {
    const parsed = JSON.parse(localStorage.getItem("hengzhun.guideDraft.v1") || "{}") as Partial<GuideDraft>;
    return {
      step: Math.max(0, Math.min(5, Number(parsed.step) || 0)),
      templateId: typeof parsed.templateId === "string" ? parsed.templateId : "",
      verifyWrite: parsed.verifyWrite === true
    };
  } catch {
    return { step: 0, templateId: "", verifyWrite: false };
  }
}

function GuideCheck({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <span className={ok ? "desktop-guide-check ok" : "desktop-guide-check"}>{ok ? <Check size={14} /> : <AlertTriangle size={14} />}{children}</span>;
}

function GuidedSetupPage({ browser }: { browser: EmbeddedBrowserState }) {
  const draft = useMemo(readGuideDraft, []);
  const [step, setStep] = useState(draft.step);
  const [model, setModel] = useState<ModelSetupStatus | null>(null);
  const [modelTest, setModelTest] = useState<ModelConnectionTestResult | null>(null);
  const [templates, setTemplates] = useState<GradingTemplateSummary[]>([]);
  const [templateId, setTemplateId] = useState(draft.templateId);
  const [template, setTemplate] = useState<GradingTemplateDetail | null>(null);
  const [inspection, setInspection] = useState<TargetPageInspection | null>(null);
  const [inspectedUrl, setInspectedUrl] = useState("");
  const [allowCompletedBatch, setAllowCompletedBatch] = useState(false);
  const [verifyWrite, setVerifyWrite] = useState(draft.verifyWrite);
  const [dryRun, setDryRun] = useState<PipelineDryRunResult | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const host = getHost();
    void host?.getModelSetupStatus().then(setModel).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "模型配置读取失败"));
    void api<GradingTemplateSummary[]>("/api/templates").then(setTemplates).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "评分模板读取失败"));
  }, []);

  useEffect(() => {
    localStorage.setItem("hengzhun.guideDraft.v1", JSON.stringify({ step, templateId, verifyWrite } satisfies GuideDraft));
  }, [step, templateId, verifyWrite]);

  useEffect(() => {
    if (!templateId) { setTemplate(null); return; }
    setDryRun(null);
    void api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(templateId)}`)
      .then(setTemplate)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "模板详情读取失败"));
  }, [templateId]);

  useEffect(() => {
    if (!inspection) return;
    const pageChanged = inspectedUrl !== browser.url
      || (inspection.pageKey !== undefined
        && browser.plugin.pageKey !== undefined
        && inspection.pageKey !== browser.plugin.pageKey);
    if (!pageChanged) return;
    setInspection(null);
    setInspectedUrl("");
    setDryRun(null);
    setAllowCompletedBatch(false);
  }, [browser.plugin.pageKey, browser.url, inspectedUrl, inspection]);

  const modelReady = Boolean(model?.configured && model.enabled && model.hasApiKey && model.visionModel && modelTest?.ok);
  const templateReady = Boolean(template);
  const inspectionIssues = inspection?.issues ?? [];
  const inspectionAccepted = Boolean(inspection?.ok && (!inspection.batchComplete || allowCompletedBatch));
  const inspectionMatchesCurrentPage = Boolean(inspection?.pageKey && browser.plugin.pageKey && inspection.pageKey === browser.plugin.pageKey);
  const pageCapabilitiesReady = hasCompletePluginCapabilities(browser.plugin.capabilities)
    || Boolean(inspection?.batchComplete && allowCompletedBatch);
  const targetReady = Boolean(
    inspectionAccepted
    && inspectedUrl === browser.url
    && inspectionMatchesCurrentPage
    && pageCapabilitiesReady
    && inspection?.autoSubmit !== true
  );
  const alignment = useMemo<PipelineScoreAlignment | null>(() => (
    template && inspection ? buildPipelineScoreAlignment(template.rubric, inspection.scoreFields) : null
  ), [inspection, template]);
  const questionAlignment = useMemo<PipelineQuestionAlignment | null>(() => (
    template && inspection ? verifyQuestionAlignment({
      pageQuestionLabel: inspection.questionLabel,
      pageTitle: inspection.pageTitle,
      rubricTitle: template.rubric.title || template.title
    }) : null
  ), [inspection, template]);
  const alignmentReady = Boolean(targetReady && alignment?.ok && (!questionAlignment || questionAlignment.ok));
  const dryRunReady = Boolean(dryRun
    && dryRun.maxScore === template?.rubric.totalScore
    && (!verifyWrite || dryRun.writeTest?.rolledBack));
  const readiness = [modelReady, templateReady, targetReady, alignmentReady, dryRunReady];

  const runAction = async (name: string, operation: () => Promise<void>) => {
    setPending(name);
    setError("");
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "配置步骤执行失败"); }
    finally { setPending(""); }
  };

  const testModel = () => runAction("model", async () => {
    const result = await getHost()!.testModelConnection();
    setModelTest(result);
  });

  const inspectTarget = () => runAction("inspect", async () => {
    const result = await getHost()!.inspectTargetPage();
    setInspection(result);
    setInspectedUrl(browser.url);
    setAllowCompletedBatch(false);
    setDryRun(null);
  });

  const bindTask = async () => {
    if (!template || !alignmentReady || !browser.url) throw new Error("评分模板与阅卷页面尚未完成安全匹配");
    await getHost()!.selectPipelineTask({ mode: "production", templateId: template.id, targetUrl: browser.url });
  };

  const runDryRun = () => runAction("dry-run", async () => {
    await bindTask();
    const result = await getHost()!.dryRunCurrentAnswer({ verifyWrite });
    setDryRun(result);
  });

  const next = () => runAction("next", async () => {
    if (!readiness[step]) throw new Error("请先完成当前步骤的检查");
    if (step === 3) await bindTask();
    setStep((value) => Math.min(5, value + 1));
  });

  const finish = () => runAction("finish", async () => {
    if (!dryRunReady) throw new Error("请先完成不提交试运行");
    await bindTask();
    localStorage.removeItem("hengzhun.guideDraft.v1");
    pushRoute("/jobs/current?electron=1");
  });

  let content: React.ReactNode;
  if (step === 0) {
    content = <>
      <div className="desktop-guide-heading"><span>步骤 1</span><h2>确认教师模型可用</h2><p>使用已保存配置进行一次视觉连接测试，不会发送学生答卷。</p></div>
      <div className="desktop-guide-status-list">
        <div><GuideCheck ok={Boolean(model?.configured)}>已保存模型配置</GuideCheck><strong>{model?.name || "尚未配置"}</strong></div>
        <div><GuideCheck ok={Boolean(model?.enabled && model.hasApiKey)}>配置已启用并包含密钥</GuideCheck><strong>{model?.visionModel || "未选择视觉模型"}</strong></div>
        <div><GuideCheck ok={Boolean(modelTest?.ok)}>视觉连接测试</GuideCheck><strong>{modelTest?.message || "本次任务尚未测试"}</strong></div>
      </div>
      <div className="desktop-form-actions"><button className="desktop-save-button" disabled={pending !== "" || !model?.configured} onClick={() => void testModel()}>{pending === "model" ? <LoaderCircle className="spin" size={15} /> : <Wifi size={15} />}测试视觉模型</button><a className="desktop-secondary-action" href="/models?electron=1"><Settings size={14} />打开模型配置</a></div>
    </>;
  } else if (step === 1) {
    content = <>
      <div className="desktop-guide-heading"><span>步骤 2</span><h2>选择评分标准</h2><p>这里只显示已保存的真实评分标准；内置测试模板不能用于生产任务。</p></div>
      <div className="desktop-guide-template-list">
        {templates.map((item) => <label key={item.id} className={templateId === item.id ? "selected" : ""}><input type="radio" name="guide-template" checked={templateId === item.id} onChange={() => setTemplateId(item.id)} /><div><strong>{item.title}</strong><span>{questionTypeLabel(item.questionType)} · {item.totalScore} 分 · 可编辑 · {item.gradingCount} 条历史记录</span></div><BookOpenCheck size={15} /></label>)}
        {!templates.length && <div className="desktop-guide-empty"><AlertTriangle size={18} /><strong>还没有可用于真实任务的评分标准</strong><span>请先在评分标准编辑器中导入题目和评分依据。</span></div>}
      </div>
      <a className="desktop-secondary-action" href="/templates/new?electron=1"><Plus size={14} />新建评分标准</a>
    </>;
  } else if (step === 2) {
    content = <>
      <div className="desktop-guide-heading"><span>步骤 3</span><h2>识别当前阅卷页面</h2><p>在下方完成登录并打开具体题目，然后让系统读取题号、满分和评分栏结构。</p></div>
      <BrowserToolbar browser={browser} compact />
      <div className="desktop-guide-browser"><BrowserSurface /></div>
      <div className="desktop-form-actions"><button className="desktop-save-button" disabled={pending !== "" || !browser.url || browser.isLoading} onClick={() => void inspectTarget()}>{pending === "inspect" ? <LoaderCircle className="spin" size={15} /> : <ListChecks size={15} />}识别当前页面</button></div>
      {inspection && <div className="desktop-guide-inspection"><div><span>站点适配</span><strong>{inspection.adapterName}</strong></div><div><span>题目</span><strong>{inspection.questionLabel || inspection.pageTitle}</strong></div><div><span>评分栏</span><strong>{inspection.scoreFields.length} 个 / 满分 {inspection.fullScore ?? "--"}</strong></div><div><span>自动提交</span><strong className={inspection.autoSubmit ? "warning" : ""}>{inspection.autoSubmit === undefined ? "未检测到" : inspection.autoSubmit ? "已开启，必须关闭" : "已关闭"}</strong></div>{inspection.progress && <div><span>阅卷进度</span><strong>{inspection.progress.completed} / {inspection.progress.total}</strong></div>}</div>}
      {inspectionIssues.map((issue) => <p className="desktop-guide-warning" key={issue}><AlertTriangle size={14} />{issue}</p>)}
      {inspection?.batchComplete && <div className="desktop-guide-caution desktop-guide-complete-override"><AlertTriangle size={17} /><div><strong>目标阅卷网站报告当前批改任务已完成</strong><span>仍可继续做图像、字段和页面控制测试；正式流水线会把已完成状态视为批次终点。</span></div><button className="desktop-secondary-action" disabled={allowCompletedBatch} onClick={() => setAllowCompletedBatch(true)}>{allowCompletedBatch ? <Check size={14} /> : <ChevronRight size={14} />}{allowCompletedBatch ? "已允许继续" : "忽略完成状态，继续配置"}</button></div>}
    </>;
  } else if (step === 3) {
    content = <>
      <div className="desktop-guide-heading"><span>步骤 4</span><h2>核对网页总分与模板</h2><p>智学网（当前唯一正式支持平台）只写入总分框中的最终总分；小问逐点评审保留在本机批改记录与复核台中，不会分项回写网站。</p></div>
      {alignment && <div className="desktop-table-wrap"><table className="desktop-table desktop-guide-alignment"><thead><tr><th>网页输入</th><th>网页满分</th><th>本地匹配项</th><th>模板满分</th><th>状态</th></tr></thead><tbody>{alignment.rows.map((row) => <tr key={row.targetId}><td>{row.targetLabel}<small>{row.targetId}</small></td><td>{row.targetMaxScore ?? "--"}</td><td>{row.sourceLabel || "未匹配"}<small>{row.sourceId || "--"}</small></td><td>{row.sourceMaxScore ?? "--"}</td><td><GuideCheck ok={row.matched}>{row.matched ? "匹配" : "不一致"}</GuideCheck></td></tr>)}</tbody></table></div>}
      {alignment?.issues.map((issue) => <p className="desktop-guide-warning" key={issue}><AlertTriangle size={14} />{issue}</p>)}
      {questionAlignment?.issues.map((issue) => <p className="desktop-guide-warning" key={issue}><AlertTriangle size={14} />{issue}</p>)}
      {alignment?.ok && (!questionAlignment || questionAlignment.ok) && <div className="desktop-guide-success"><ShieldCheck size={17} /><div><strong>分值与题目匹配通过</strong><span>网页只写入各小问最终总分；题目与评分标准一致。</span></div></div>}
    </>;
  } else if (step === 4) {
    content = <>
      <div className="desktop-guide-heading"><span>步骤 5</span><h2>执行不提交试运行</h2><p>读取当前答卷并请求教师模型。可选的写入测试会校验网页字段后立即恢复原值，绝不点击提交。</p></div>
      <label className="desktop-guide-toggle"><input type="checkbox" checked={verifyWrite} onChange={(event) => { setVerifyWrite(event.target.checked); setDryRun(null); }} /><span><strong>同时验证最终总分写入并回滚</strong><small>只操作总分框；多评页面按小问顺序写入；仅在网页自动提交关闭时使用</small></span></label>
      <button className="desktop-save-button" disabled={pending !== ""} onClick={() => void runDryRun()}>{pending === "dry-run" ? <LoaderCircle className="spin" size={15} /> : <CirclePlay size={15} />}开始安全试运行</button>
      {dryRun && <div className="desktop-guide-dry-result"><div><span>模型得分</span><strong>{dryRun.score} / {dryRun.maxScore}</strong></div><div><span>原图</span><strong>{Math.round(dryRun.imageBytes / 1024)} KB</strong><small>{dryRun.imageHash.slice(0, 12)}…</small></div><div><span>人工复核</span><strong className={dryRun.requiresReview ? "warning" : ""}>{dryRun.requiresReview ? "需要复核" : "无需复核"}</strong></div><div><span>网页最终总分</span><strong>{dryRun.writeTest ? dryRun.writeTest.message : "未执行"}</strong></div></div>}
    </>;
  } else {
    content = <>
      <div className="desktop-guide-heading"><span>步骤 6</span><h2>任务已通过启动检查</h2><p>进入实时批改页面后仍需由教师点击“开始批改”，此时才会写入并提交真实成绩。</p></div>
      <div className="desktop-guide-review"><div><span>评分模板</span><strong>{template?.title}</strong><small>版本 {template?.rubric.version} · 满分 {template?.rubric.totalScore}</small></div><div><span>阅卷页面</span><strong>{inspection?.questionLabel || inspection?.pageTitle}</strong><small>{inspection?.scoreFields.length} 个评分栏 · {inspection?.adapterName}</small></div><div><span>试运行</span><strong>{dryRun?.score} / {dryRun?.maxScore}</strong><small>{dryRun?.writeTest ? "写入与回滚已验证" : "已完成只读评分"}</small></div></div>
      <div className="desktop-guide-caution"><AlertTriangle size={17} /><div><strong>“开始批改”会提交真实成绩</strong><span>首次运行应由教师观察至少一份答卷的写分、提交成功和自动翻页结果。</span></div></div>
    </>;
  }

  return <div className="desktop-guide-page">
    <aside className="desktop-guide-steps" aria-label="任务配置步骤">{guideSteps.map((label, index) => <button key={label} className={index === step ? "active" : index < step && readiness[index] ? "complete" : ""} onClick={() => index <= step && setStep(index)}><span>{index < step && readiness[index] ? <Check size={14} /> : index + 1}</span><strong>{label}</strong></button>)}</aside>
    <section className="desktop-guide-content">{error && <div className="desktop-global-error"><AlertTriangle size={15} />{error}</div>}{content}<footer className="desktop-guide-actions"><button className="desktop-secondary-action" disabled={step === 0 || pending !== ""} onClick={() => setStep((value) => Math.max(0, value - 1))}>上一步</button>{step < 5 ? <button className="desktop-save-button" disabled={!readiness[step] || pending !== ""} onClick={() => void next()}>{pending === "next" ? <LoaderCircle className="spin" size={15} /> : null}下一步<ChevronRight size={15} /></button> : <button className="desktop-save-button" disabled={!dryRunReady || pending !== ""} onClick={() => void finish()}>{pending === "finish" ? <LoaderCircle className="spin" size={15} /> : <CirclePlay size={15} />}进入实时批改</button>}</footer></section>
  </div>;
}

function TemplateTable({ activeTemplateId, onBind, onEmpty }: {
  activeTemplateId?: string;
  onBind: (templateId: string) => Promise<TemplateContext>;
  onEmpty?: () => void;
}) {
  const [templates, setTemplates] = useState<GradingTemplateSummary[]>([]);
  const [error, setError] = useState("");
  const [pendingId, setPendingId] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const reload = useCallback(async () => {
    try {
      const items = await api<GradingTemplateSummary[]>("/api/templates");
      setTemplates(items);
      setSelectedIds((current) => new Set([...current].filter((id) => items.some((item) => item.id === id && item.id !== activeTemplateId))));
      if (!items.length) onEmpty?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "模板读取失败");
    }
  }, [activeTemplateId, onEmpty]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const bind = async (templateId: string) => {
    setPendingId(templateId);
    setError("");
    try { await onBind(templateId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "评分标准绑定失败"); }
    finally { setPendingId(""); }
  };
  const selectableIds = templates.filter((item) => item.id !== activeTemplateId).map((item) => item.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.has(id));
  const toggle = (id: string) => setSelectedIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => setSelectedIds(allSelected ? new Set() : new Set(selectableIds));
  const removeSelected = async () => {
    const selected = templates.filter((item) => selectedIds.has(item.id));
    if (!selected.length) return;
    const recordCount = selected.reduce((total, item) => total + item.gradingCount, 0);
    if (!window.confirm(`确定永久删除选中的 ${selected.length} 个评分标准吗？\n\n将同时删除其下 ${recordCount} 条批改记录和全部相关图片，此操作无法恢复。`)) return;
    setDeleting(true);
    setError("");
    try {
      await api("/api/templates", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selected.map((item) => item.id) })
      });
      setSelectedIds(new Set());
      await reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "评分标准删除失败");
    } finally {
      setDeleting(false);
    }
  };
  return <>{error && <div className="desktop-error-state desktop-template-bind-error"><AlertTriangle size={18} />{error}</div>}
    <div className="desktop-bulk-toolbar"><label><input type="checkbox" checked={allSelected} disabled={!selectableIds.length || deleting} onChange={toggleAll} /><span>全选可删除项</span></label><span>已选择 {selectedIds.size} 项</span><button className="desktop-danger-action" disabled={!selectedIds.size || deleting} onClick={() => void removeSelected()}>{deleting ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}{deleting ? "正在删除" : "删除所选"}</button></div>
    <div className="desktop-table-wrap"><table className="desktop-table desktop-template-table"><thead><tr><th className="desktop-selection-cell"><span className="desktop-visually-hidden">选择</span></th><th>模板</th><th>状态</th><th>满分</th><th>题目素材</th><th>批改记录</th><th>更新时间</th><th>当前任务</th><th /></tr></thead><tbody>
    {templates.map((item) => {
      const active = activeTemplateId === item.id;
      return <tr className={`${active ? "bound" : ""} ${selectedIds.has(item.id) ? "selected" : ""}`} key={item.id}><td className="desktop-selection-cell"><input type="checkbox" aria-label={`选择评分标准 ${item.title}`} checked={selectedIds.has(item.id)} disabled={active || deleting} title={active ? "当前任务正在使用此评分标准，不能删除" : "选择评分标准"} onChange={() => toggle(item.id)} /></td><td><strong style={sharedElementStyle(sharedElementName("prism-template-title", item.id))}>{item.title}</strong><small>{item.id}</small></td><td><span className="desktop-status-label locked"><BookOpenCheck size={12} />{questionTypeLabel(item.questionType)} · 可编辑</span></td><td><span style={sharedElementStyle(sharedElementName("prism-template-score", item.id))}>{item.totalScore} 分</span></td><td>{item.questionImageCount + item.referenceImageCount} 张</td><td>{item.gradingCount}</td><td>{new Date(item.updatedAt).toLocaleString("zh-CN", { hour12: false })}</td><td>{active ? <span className="desktop-status-label locked"><Link2 size={12} />已绑定</span> : <button className="desktop-template-bind-button" disabled={Boolean(pendingId) || deleting} onClick={() => void bind(item.id)}>{pendingId === item.id ? <LoaderCircle className="spin" size={13} /> : <Link2 size={13} />}{pendingId === item.id ? "正在匹配" : "绑定到当前任务"}</button>}</td><td><a title="打开模板" href={`/templates/${encodeURIComponent(item.id)}?electron=1`}><ChevronRight size={16} /></a></td></tr>;
    })}
    {!templates.length && <tr><td colSpan={9} className="desktop-empty-cell">暂无评分模板</td></tr>}
  </tbody></table></div></>;
}

function TemplatesPage({ template, onBindTemplate }: { template: TemplateContext | null; onBindTemplate: (templateId: string) => Promise<TemplateContext> }) {
  return <div className="desktop-page-body"><section className="desktop-section"><div className="desktop-section-heading"><div><span>本地模板库</span><h2>已保存的评分标准</h2><p className="desktop-section-description">评分标准可以继续修改；绑定后流水线固定使用当时选定的版本。</p></div><a className="desktop-save-button" href="/templates/new?electron=1"><Plus size={15} />新建评分标准</a></div><TemplateTable activeTemplateId={template?.templateId} onBind={onBindTemplate} /></section></div>;
}

function TemplateMaterialInput({ title, icon, text, images, placeholder, busy, onText, onImages, onDocument }: {
  title: string;
  icon: React.ReactNode;
  text: string;
  images: TemplateMaterialImage[];
  placeholder: string;
  busy: boolean;
  onText: (value: string) => void;
  onImages: (value: TemplateMaterialImage[]) => void;
  onDocument: (file: File) => void;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const documentInput = useRef<HTMLInputElement>(null);
  const appendImages = (files: File[], source: TemplateMaterialImage["source"]) => {
    const available = Math.max(0, 10 - images.length);
    const next = files.filter((file) => file.type.startsWith("image/")).slice(0, available).map((file) => ({
      id: crypto.randomUUID(), file, preview: URL.createObjectURL(file), source
    }));
    if (next.length) onImages([...images, ...next]);
  };
  const paste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.items).filter((item) => item.kind === "file" && item.type.startsWith("image/")).map((item) => item.getAsFile()).filter((file): file is File => Boolean(file));
    if (!files.length) return;
    event.preventDefault();
    appendImages(files, "paste");
  };
  const removeImage = (id: string) => {
    const target = images.find((image) => image.id === id);
    if (target) URL.revokeObjectURL(target.preview);
    onImages(images.filter((image) => image.id !== id));
  };
  return <section className="desktop-template-material">
    <header><div>{icon}<strong>{title}</strong></div><div><button title={`为${title}添加图片`} onClick={() => imageInput.current?.click()}><ImagePlus size={15} />添加图片</button><button title={`导入${title}文档`} disabled={busy} onClick={() => documentInput.current?.click()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}导入文档</button></div></header>
    <textarea value={text} onChange={(event) => onText(event.target.value)} onPaste={paste} placeholder={placeholder} />
    <input ref={imageInput} hidden type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(event) => { appendImages(Array.from(event.target.files || []), "upload"); event.currentTarget.value = ""; }} />
    <input ref={documentInput} hidden type="file" accept=".txt,.md,.docx,.pdf,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => { const file = event.target.files?.[0]; if (file) onDocument(file); event.currentTarget.value = ""; }} />
    {images.length > 0 && <div className="desktop-template-image-list">{images.map((image) => <article key={image.id}><img src={image.preview} alt={`${title}附图`} /><div><strong>{image.file.name}</strong><span>{image.source === "paste" ? "剪贴板粘贴" : "本地添加"}</span></div><button title="移除图片" onClick={() => removeImage(image.id)}><Trash2 size={14} /></button></article>)}</div>}
    <footer><span>{text.length ? `${text.length} 个字符` : "尚未输入文字"}</span><span>{images.length} / 10 张图片</span><span><ImagePlus size={12} />可在输入框按 Ctrl+V 粘贴截图</span></footer>
  </section>;
}

function RubricRefinement({ busy, message, onRefine }: {
  busy: boolean;
  message: string;
  onRefine: (instruction: string) => Promise<void>;
}) {
  const [instruction, setInstruction] = useState("");
  const submit = async () => {
    const value = instruction.trim();
    if (!value || busy) return;
    try {
      await onRefine(value);
      setInstruction("");
    } catch {
      // Keep the teacher instruction available for correction and retry.
    }
  };
  return <div className="desktop-rubric-refinement">
    <div className="desktop-rubric-refinement-heading"><Sparkles size={16} /><div><strong>补充评分细节</strong><span>当前完整 JSON 会交给教师模型修改；总分、题号、评分点 ID 和分值保持不变。</span></div></div>
    <textarea value={instruction} maxLength={4000} disabled={busy} onChange={(event) => setInstruction(event.target.value)} placeholder="例如：补充使用动量定理的替代解法；说明第三小问可接受的等价形式；明确单位错误时的判分说明。" />
    <footer><span>{message || `${instruction.length} / 4000`}</span><button className="desktop-save-button" disabled={!instruction.trim() || busy} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}{busy ? "教师模型正在修改" : "交给教师模型完善"}</button></footer>
  </div>;
}

function TemplateCreatePage() {
  const [questionText, setQuestionText] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [questionType, setQuestionType] = useState<QuestionType>(DEFAULT_QUESTION_TYPE);
  const [questionImages, setQuestionImages] = useState<TemplateMaterialImage[]>([]);
  const [referenceImages, setReferenceImages] = useState<TemplateMaterialImage[]>([]);
  const [rubric, setRubric] = useState<Rubric | null>(null);
  const [rubricJson, setRubricJson] = useState("");
  const [editingJson, setEditingJson] = useState(false);
  const [busy, setBusy] = useState<"question-document" | "reference-document" | "structure" | "refine" | "save" | null>(null);
  const [error, setError] = useState("");
  const [refinementMessage, setRefinementMessage] = useState("");
  const materialReady = Boolean((questionText.trim() || questionImages.length) && (referenceText.trim() || referenceImages.length));
  const invalidateRubric = () => { setRubric(null); setRubricJson(""); setEditingJson(false); setRefinementMessage(""); };
  const changeQuestionType = (next: QuestionType) => {
    if (next === questionType) return;
    setQuestionType(next);
    if (rubric) invalidateRubric();
  };
  const updateQuestionText = (value: string) => { setQuestionText(value); if (rubric) invalidateRubric(); };
  const updateReferenceText = (value: string) => { setReferenceText(value); if (rubric) invalidateRubric(); };
  const updateQuestionImages = (value: TemplateMaterialImage[]) => { setQuestionImages(value); if (rubric) invalidateRubric(); };
  const updateReferenceImages = (value: TemplateMaterialImage[]) => { setReferenceImages(value); if (rubric) invalidateRubric(); };
  const extractDocument = async (file: File, target: "question" | "reference") => {
    setBusy(target === "question" ? "question-document" : "reference-document"); setError("");
    try {
      const result = await uploadDocument(file);
      if (target === "question") updateQuestionText(questionText.trim() ? `${questionText.trim()}\n\n${result.text}` : result.text);
      else updateReferenceText(referenceText.trim() ? `${referenceText.trim()}\n\n${result.text}` : result.text);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "文档内容提取失败"); }
    finally { setBusy(null); }
  };
  const structure = async () => {
    if (!materialReady) return;
    setBusy("structure"); setError("");
    try {
      const form = new FormData();
      form.append("questionText", questionText.trim() || "题目文字见题目图片");
      form.append("referenceText", referenceText.trim() || "参考答案与评分标准见图片");
      form.append("questionType", questionType);
      questionImages.forEach((image) => form.append("questionImages", image.file, image.file.name));
      referenceImages.forEach((image) => form.append("referenceImages", image.file, image.file.name));
      const generated = await api<Rubric>("/api/rubrics/structure", { method: "POST", body: form });
      setRubric({ ...generated, status: "draft" });
      setRubricJson(JSON.stringify({ ...generated, status: "draft" }, null, 2));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "评分标准生成失败"); }
    finally { setBusy(null); }
  };
  const applyJson = () => {
    try {
      const next = JSON.parse(rubricJson) as Rubric;
      if (!next.title || !Array.isArray(next.subquestions) || !Number.isFinite(next.totalScore)) throw new Error("评分标准缺少标题、总分或小问");
      if (next.questionType !== questionType) throw new Error("JSON 中的题型与上方选择不一致，请先切换题型后再应用");
      setRubric({ ...next, status: "draft" }); setEditingJson(false); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "JSON 格式无效"); }
  };
  const refine = async (instruction: string) => {
    if (!rubric) return;
    setBusy("refine"); setError(""); setRefinementMessage("");
    try {
      const next = await api<Rubric>("/api/rubrics/refine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rubric, instruction })
      });
      setRubric(next); setRubricJson(JSON.stringify(next, null, 2)); setEditingJson(false);
      setRefinementMessage("教师模型已更新草稿，请核对后保存");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "评分细节补充失败"); throw reason; }
    finally { setBusy(null); }
  };
  const saveTemplate = async () => {
    if (!rubric) return;
    setBusy("save"); setError("");
    try {
      const savedRubric: Rubric = { ...rubric, questionType, status: "saved" };
      const form = new FormData();
      form.append("questionText", questionText);
      form.append("referenceText", referenceText);
      form.append("rubric", JSON.stringify(savedRubric));
      questionImages.forEach((image) => form.append("questionImages", image.file, image.file.name));
      referenceImages.forEach((image) => form.append("referenceImages", image.file, image.file.name));
      const saved = await api<GradingTemplateSummary>("/api/templates", { method: "POST", body: form });
      pushRoute(`/templates/${encodeURIComponent(saved.id)}?electron=1`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "评分标准保存失败"); setBusy(null); }
  };
  return <div className="desktop-page-body desktop-template-create">
    <nav className="desktop-template-create-progress" aria-label="新建评分标准进度"><span className="complete"><Check size={14} />导入材料</span><i /><span className={rubric ? "complete" : materialReady ? "active" : ""}>{rubric ? <Check size={14} /> : "2"}生成与核对</span><i /><span className={rubric ? "active" : ""}>3 保存</span></nav>
    {error && <div className="desktop-error-state"><AlertTriangle size={17} />{error}{/模型配置|API Key|模型/.test(error) && <a href="/models?electron=1">检查教师模型</a>}</div>}
    <section className="desktop-section desktop-template-import-section">
      <div className="desktop-section-heading"><div><span>步骤 1</span><h2>导入题目与评分依据</h2></div><span className="desktop-status-label">TXT · MD · DOCX · 文本型 PDF · 图片</span></div>
      <fieldset className="desktop-question-type-picker"><legend>评分标准题型</legend><div className="desktop-question-type-options"><label className={questionType === "large" ? "selected" : ""}><input type="radio" name="template-question-type" checked={questionType === "large"} onChange={() => changeQuestionType("large")} /><span><strong>大题</strong><small>沿用现有教师模型批改链路</small></span></label><label className={questionType === "small" ? "selected" : ""}><input type="radio" name="template-question-type" checked={questionType === "small"} onChange={() => changeQuestionType("small")} /><span><strong>小题</strong><small>分空高清切片 → 盲审/挑刺双路核验 → 深度复检（免 OCR）</small></span></label></div></fieldset>
      <div className="desktop-template-material-grid">
        <TemplateMaterialInput title="题目原文" icon={<FileText size={18} />} text={questionText} images={questionImages} placeholder="粘贴题目文字；有题图时可以添加图片或直接粘贴截图。" busy={busy === "question-document"} onText={updateQuestionText} onImages={updateQuestionImages} onDocument={(file) => void extractDocument(file, "question")} />
        <TemplateMaterialInput title="参考答案与评分标准" icon={<FileCheck2 size={18} />} text={referenceText} images={referenceImages} placeholder="粘贴参考答案和逐点给分要求；公式可以使用 LaTeX。" busy={busy === "reference-document"} onText={updateReferenceText} onImages={updateReferenceImages} onDocument={(file) => void extractDocument(file, "reference")} />
      </div>
      <div className="desktop-template-generate-action"><div><strong>{rubric ? "材料发生修改后需要重新生成" : materialReady ? "材料已准备完成" : "题目和评分依据都需要提供文字或图片"}</strong><span>模型先生成评分标准草稿，保存后仍可继续修改。</span></div><button className="desktop-save-button" disabled={!materialReady || busy !== null} onClick={() => void structure()}>{busy === "structure" ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}{busy === "structure" ? "正在生成评分标准" : rubric ? "重新生成评分标准" : "生成评分标准"}</button></div>
    </section>
    {rubric && <section className="desktop-section desktop-template-review-section">
      <div className="desktop-section-heading"><div><span>步骤 2</span><h2>核对评分标准草稿</h2></div><div className="desktop-template-review-actions"><button className="desktop-secondary-action" onClick={() => setEditingJson((value) => !value)}><Code2 size={14} />{editingJson ? "返回预览" : "高级编辑"}</button><button className="desktop-save-button" disabled={busy !== null || editingJson} onClick={() => void saveTemplate()}>{busy === "save" ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{busy === "save" ? "正在保存" : "保存评分标准"}</button></div></div>
      <div className="desktop-template-name-field"><label><span>评分标准名称</span><input value={rubric.title} onChange={(event) => { const next = { ...rubric, title: event.target.value, status: "draft" as const }; setRubric(next); setRubricJson(JSON.stringify(next, null, 2)); }} /></label><div><span>总分</span><strong>{rubric.totalScore} 分</strong></div><div><span>小问</span><strong>{rubric.subquestions.length}</strong></div><div><span>评分点</span><strong>{rubric.subquestions.reduce((total, item) => total + item.scorePoints.length, 0)}</strong></div></div>
      <RubricRefinement busy={busy === "refine"} message={refinementMessage} onRefine={refine} />
      {rubric.warnings.length > 0 && <div className="desktop-template-warning"><AlertTriangle size={17} /><div><strong>保存前请检查以下提示</strong>{rubric.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div></div>}
      {editingJson ? <div className="desktop-template-json-editor"><textarea value={rubricJson} onChange={(event) => setRubricJson(event.target.value)} spellCheck={false} /><footer><button className="desktop-secondary-action" onClick={() => { setRubricJson(JSON.stringify(rubric, null, 2)); setEditingJson(false); }}>取消修改</button><button className="desktop-save-button" onClick={applyJson}><Check size={15} />应用修改</button></footer></div> : <div className="desktop-rubric-table desktop-template-rubric-preview">{rubric.subquestions.map((question) => <div key={question.id}><header><div><strong>{question.id} · {question.title}</strong><span>{question.scorePoints.length} 个评分点</span></div><b>{question.maxScore} 分</b></header>{question.finalAnswers.length > 0 && <div className="desktop-template-final-answers"><span>参考结果</span><div>{question.finalAnswers.map((answer, index) => <span key={`${answer.expression}-${index}`}><MathText value={formulaWithUnit(answer.expression, answer.unit)} formulaByDefault /></span>)}</div></div>}{question.scorePoints.map((point) => <article key={point.id}><span>{point.id}</span><div><strong>{point.title}</strong><MathText value={point.description} formulaByDefault /><div className="desktop-rubric-expected"><span>判分依据</span><MathText value={point.expected} formulaByDefault /></div><ScorePointGuidance point={point} defaultOpen /></div><b>{point.score} 分</b></article>)}</div>)}</div>}
    </section>}
  </div>;
}

function ManualTemplateGrade({ templateId }: { templateId: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [studentId, setStudentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const selectFile = (next: File | undefined) => {
    setError("");
    if (!next) return;
    if (!next.type.startsWith("image/")) {
      setError("请选择 JPG、PNG 或 WEBP 格式的试卷图片");
      return;
    }
    if (next.size > 15 * 1024 * 1024) {
      setError("试卷图片不能超过 15 MB");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(next);
    setPreview(URL.createObjectURL(next));
    if (!studentId) setStudentId(next.name.replace(/\.[^.]+$/, ""));
  };

  const grade = async () => {
    if (!file || busy) return;
    setBusy(true); setError("");
    try {
      const form = new FormData();
      form.append("image", file, file.name);
      if (studentId.trim()) form.append("studentId", studentId.trim());
      const result = await api<GradingResult>(`/api/templates/${encodeURIComponent(templateId)}/grade`, { method: "POST", body: form });
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", { detail: { recordId: result.id } }));
      pushRoute(`/history/${encodeURIComponent(result.id)}?electron=1`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "试卷评分失败");
    } finally {
      setBusy(false);
    }
  };

  if (!open) return <div className="desktop-template-grade-launch"><button className="desktop-save-button" onClick={() => setOpen(true)}><Upload size={14} />上传试卷评分</button></div>;

  return <div className="desktop-template-grade-panel">
    <div className="desktop-template-grade-heading"><div><strong>手动上传试卷评分</strong><span>使用当前已保存版本评分，完成后自动保存到批改记录。</span></div><button title="收起上传区" onClick={() => setOpen(false)}><X size={15} /></button></div>
    <div className="desktop-template-grade-content">
      <button className={`desktop-template-grade-preview ${preview ? "selected" : ""}`} onClick={() => inputRef.current?.click()}>
        {preview ? <img src={preview} alt="待评分试卷预览" /> : <><ImagePlus size={24} /><strong>选择试卷图片</strong><span>JPG、PNG、WEBP，最大 15 MB</span></>}
      </button>
      <div className="desktop-template-grade-fields">
        <label><span>本机测试备注（选填）</span><input value={studentId} maxLength={100} placeholder="例如：实验补测样卷 #01（非平台身份）" onChange={(event) => setStudentId(event.target.value)} /></label>
        <div className="desktop-template-grade-file"><span>答卷文件</span><strong>{file?.name || "尚未选择"}</strong>{file && <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>}</div>
        {error && <div className="desktop-template-grade-error"><AlertTriangle size={14} />{error}</div>}
        <div className="desktop-template-grade-actions"><button className="desktop-secondary-action" disabled={busy} onClick={() => inputRef.current?.click()}><ImagePlus size={14} />{file ? "更换图片" : "选择图片"}</button><button className="desktop-save-button" disabled={!file || busy} onClick={() => void grade()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}{busy ? "正在调用模型评分" : "开始评分"}</button></div>
      </div>
    </div>
    <input ref={inputRef} className="desktop-visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { selectFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />
  </div>;
}

function TemplateDetailPage({ templateId }: { templateId?: string }) {
  const [template, setTemplate] = useState<GradingTemplateDetail | null>(null);
  const [rubric, setRubric] = useState<Rubric | null>(null);
  const [rubricJson, setRubricJson] = useState("");
  const [editingJson, setEditingJson] = useState(false);
  const [busy, setBusy] = useState<"refine" | "save" | null>(null);
  const [changed, setChanged] = useState(false);
  const [refinementMessage, setRefinementMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!templateId) return;
    void api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(templateId)}`).then((next) => {
      setTemplate(next); setRubric(next.rubric); setRubricJson(JSON.stringify(next.rubric, null, 2));
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "模板读取失败"));
  }, [templateId]);
  const applyRubric = (next: Rubric, message = "") => {
    const draft = { ...next, status: "draft" as const };
    setRubric(draft); setRubricJson(JSON.stringify(draft, null, 2)); setEditingJson(false); setChanged(true); setRefinementMessage(message);
  };
  const applyJson = () => {
    try {
      const next = JSON.parse(rubricJson) as Rubric;
      if (!next.title || !Array.isArray(next.subquestions) || !Number.isFinite(next.totalScore)) throw new Error("评分标准缺少标题、总分或小问");
      if (next.questionType !== rubric?.questionType) throw new Error("已保存评分标准的题型不可修改，请新建评分标准");
      applyRubric(next); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "JSON 格式无效"); }
  };
  const refine = async (instruction: string) => {
    if (!rubric) return;
    setBusy("refine"); setError(""); setRefinementMessage("");
    try {
      const next = await api<Rubric>("/api/rubrics/refine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rubric, instruction })
      });
      applyRubric(next, "教师模型已更新草稿，保存后将生成新版本");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "评分细节补充失败"); throw reason; }
    finally { setBusy(null); }
  };
  const save = async () => {
    if (!template || !rubric || !changed) return;
    setBusy("save"); setError("");
    try {
      const next = await api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(template.id)}/rubric`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rubric })
      });
      setTemplate(next); setRubric(next.rubric); setRubricJson(JSON.stringify(next.rubric, null, 2));
      setChanged(false); setEditingJson(false); setRefinementMessage(`已保存为 v${next.rubric.version}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "评分标准保存失败"); }
    finally { setBusy(null); }
  };
  if (error && !template) return <div className="desktop-page-body"><div className="desktop-error-state"><AlertTriangle size={18} />{error}</div></div>;
  if (!template || !rubric) return <DesktopLoading label="正在读取模板详情" />;
  return <div className="desktop-page-body desktop-template-detail">
    <div className="desktop-template-type-banner"><BookOpenCheck size={14} /><strong>{questionTypeLabel(rubric.questionType)}</strong><span>{rubric.questionType === "small" ? "采用原生分空切片、正交双路核验与深度复检链路，完全脱离外部 OCR" : "沿用现有教师模型批改链路"}</span></div>
    {error && <div className="desktop-error-state"><AlertTriangle size={17} />{error}</div>}
    <section className="desktop-section"><div className="desktop-section-heading"><div><span>{template.id}</span><h2 style={sharedElementStyle(sharedElementName("prism-template-title", template.id))}>{rubric.title}</h2></div><div className="desktop-template-review-actions"><span className="desktop-status-label locked"><BookOpenCheck size={13} />评分标准 v{template.rubric.version} · 可编辑</span><button className="desktop-secondary-action" disabled={busy !== null} onClick={() => setEditingJson((value) => !value)}><Code2 size={14} />{editingJson ? "返回预览" : "高级编辑"}</button><button className="desktop-save-button" disabled={!changed || busy !== null || editingJson} onClick={() => void save()}>{busy === "save" ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{busy === "save" ? "正在保存" : changed ? `保存为 v${template.rubric.version + 1}` : "已保存"}</button></div></div><div className="desktop-template-summary"><div><span>满分</span><strong style={sharedElementStyle(sharedElementName("prism-template-score", template.id))}>{rubric.totalScore} 分</strong></div><div><span>小问</span><strong>{rubric.subquestions.length}</strong></div><div><span>历史答卷</span><strong>{template.records.length}</strong></div><div><span>素材</span><strong>{template.questionImageCount + template.referenceImageCount} 张</strong></div></div>{changed && <div className="desktop-template-unsaved"><AlertTriangle size={14} />当前修改尚未保存；上传评分仍使用已保存的 v{template.rubric.version}。</div>}<ManualTemplateGrade templateId={template.id} /></section>
    <div className="desktop-two-columns"><section className="desktop-section"><div className="desktop-section-heading"><div><span>题目</span><h2>识别原文</h2></div></div><div className="desktop-document-copy"><MathText value={template.questionText} formulaByDefault /></div></section><section className="desktop-section"><div className="desktop-section-heading"><div><span>参考答案</span><h2>标准解答</h2></div></div><div className="desktop-document-copy"><MathText value={template.referenceText} formulaByDefault /></div></section></div>
    <section className="desktop-section"><div className="desktop-section-heading"><div><span>逐点给分</span><h2>评分标准</h2></div></div><RubricRefinement busy={busy === "refine"} message={refinementMessage} onRefine={refine} />{editingJson ? <div className="desktop-template-json-editor"><textarea value={rubricJson} onChange={(event) => setRubricJson(event.target.value)} spellCheck={false} /><footer><button className="desktop-secondary-action" onClick={() => { setRubricJson(JSON.stringify(rubric, null, 2)); setEditingJson(false); }}>取消修改</button><button className="desktop-save-button" onClick={applyJson}><Check size={15} />应用修改</button></footer></div> : <div className="desktop-rubric-table">{rubric.subquestions.map((question) => <div key={question.id}><header><strong>{question.id} · {question.title}</strong><b>{question.maxScore} 分</b></header>{question.scorePoints.map((point) => <article key={point.id}><span>{point.id}</span><div><strong>{point.title}</strong>{point.description && <MathText value={point.description} formulaByDefault />}{point.expected && <div className="desktop-rubric-expected"><span>判分依据</span><MathText value={point.expected} formulaByDefault /></div>}<ScorePointGuidance point={point} /></div><b>{point.score} 分</b></article>)}</div>)}</div>}</section>
  </div>;
}

type HistorySortOption = "time_desc" | "time_asc" | "score_desc" | "score_asc";
type HistoryStatusOption = "all" | "high_risk" | "needs_review" | "completed" | "failed";
type HistoryScorePreset = "all" | "full" | "zero" | "partial" | "custom";
type HistoryTimeOption = "all" | "today" | "24h" | "3d" | "7d";

function HistoryPage({ browser }: { browser?: EmbeddedBrowserState }) {
  const [rows, setRows] = useState<Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }>>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [newlyAddedIds, setNewlyAddedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  // 高级定向筛选与排序状态
  const [showFilters, setShowFilters] = useState(false);
  const [templateFilter, setTemplateFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<HistoryStatusOption>("all");
  const [scorePreset, setScorePreset] = useState<HistoryScorePreset>("all");
  const [customMinScore, setCustomMinScore] = useState("");
  const [customMaxScore, setCustomMaxScore] = useState("");
  const [timeFilter, setTimeFilter] = useState<HistoryTimeOption>("all");
  const [sortOption, setSortOption] = useState<HistorySortOption>("time_desc");

  // 分页状态与防抖节流
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const lastFocusReloadRef = useRef(0);

  const isMountedRef = useRef(true);
  const clearingTimersRef = useRef<number[]>([]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearingTimersRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  const reload = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      // 传入 limit=0 解除后端默认截断，拉取全量批改记录
      const { records } = await api<{ records: Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }> }>("/api/history-records?limit=0");
      if (!isMountedRef.current) return;
      const nextRows = records.map((row) => ({ record: row.record, templateId: row.templateId, templateTitle: row.templateTitle }));
      setRows((currentRows) => {
        if (quiet && currentRows.length > 0) {
          const currentIdSet = new Set(currentRows.map((r) => r.record.id));
          const freshIds = nextRows.map((r) => r.record.id).filter((id) => !currentIdSet.has(id));
          if (freshIds.length > 0) {
            setNewlyAddedIds((prev) => new Set([...prev, ...freshIds]));
            const timer = window.setTimeout(() => {
              if (isMountedRef.current) {
                setNewlyAddedIds((prev) => {
                  const next = new Set(prev);
                  freshIds.forEach((id) => next.delete(id));
                  return next;
                });
              }
            }, 3500);
            clearingTimersRef.current.push(timer);
          }
        }
        return nextRows;
      });
      setSelectedIds((current) => new Set([...current].filter((id) => nextRows.some((row) => row.record.id === id))));
      setError("");
    } catch (reason) {
      if (!isMountedRef.current) return;
      if (!quiet) {
        setError(reason instanceof Error ? reason.message : "批改记录读取失败");
      }
    } finally {
      if (isMountedRef.current && !quiet) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => { void reload(false); }, [reload]);

  useEffect(() => {
    const host = getHost();
    const removePipeline = host?.onPipelineEvent ? host.onPipelineEvent((event) => {
      if (event.type === "page_completed" || event.type === "page_review_flagged") {
        void reload(true);
      }
    }) : undefined;
    const handleHistoryUpdated = () => { void reload(true); };
    const handleWindowFocus = () => {
      const now = Date.now();
      if (now - lastFocusReloadRef.current >= 15000) {
        lastFocusReloadRef.current = now;
        void reload(true);
      }
    };
    window.addEventListener("hengzhun:history-updated", handleHistoryUpdated);
    window.addEventListener("focus", handleWindowFocus);
    return () => {
      removePipeline?.();
      window.removeEventListener("hengzhun:history-updated", handleHistoryUpdated);
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, [reload]);

  const isPipelineActive = Boolean(browser?.plugin?.connected && ["extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next", "preflight"].includes(browser.plugin.phase));
  useEffect(() => {
    if (!isPipelineActive) return;
    const interval = window.setInterval(() => { void reload(true); }, 3000);
    return () => window.clearInterval(interval);
  }, [isPipelineActive, reload]);

  // 动态收集历史数据中出现过的所有评分标准
  const templateOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of rows) {
      if (row.templateId && !map.has(row.templateId)) {
        map.set(row.templateId, row.templateTitle || row.templateId);
      }
    }
    return Array.from(map.entries());
  }, [rows]);

  const hasActiveFilters = useMemo(() => {
    return templateFilter !== "all"
      || statusFilter !== "all"
      || scorePreset !== "all"
      || customMinScore.trim() !== ""
      || customMaxScore.trim() !== ""
      || timeFilter !== "all"
      || sortOption !== "time_desc";
  }, [templateFilter, statusFilter, scorePreset, customMinScore, customMaxScore, timeFilter, sortOption]);

  const resetFilters = useCallback(() => {
    setTemplateFilter("all");
    setStatusFilter("all");
    setScorePreset("all");
    setCustomMinScore("");
    setCustomMaxScore("");
    setTimeFilter("all");
    setSortOption("time_desc");
  }, []);

  // 复合定向筛选与排序
  const filtered = useMemo(() => {
    const now = Date.now();
    const q = query.trim().toLowerCase();
    const minS = customMinScore.trim() !== "" ? Number(customMinScore) : null;
    const maxS = customMaxScore.trim() !== "" ? Number(customMaxScore) : null;

    let result = rows.filter((row) => {
      // 1. 关键字搜索
      if (q) {
        const clue = formatRecordTaskLabel(row.record);
        const text = `${row.record.result.fileName} ${clue.title} ${clue.clue} ${row.templateTitle}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      // 2. 评分标准
      if (templateFilter !== "all" && row.templateId !== templateFilter) {
        return false;
      }
      // 3. 状态
      if (statusFilter !== "all") {
        if (statusFilter === "high_risk" && !detectHighRiskDeductions(row.record.result, row.record.rubricSnapshot).isHighRisk) return false;
        if (statusFilter === "needs_review" && row.record.result.status !== "needs_review") return false;
        if (statusFilter === "completed" && row.record.result.status !== "completed") return false;
        if (statusFilter === "failed" && row.record.result.status !== "failed") return false;
      }
      // 4. 得分区间
      const score = row.record.result.score;
      const maxScore = row.record.result.maxScore;
      if (scorePreset === "full" && score !== maxScore) return false;
      if (scorePreset === "zero" && score !== 0) return false;
      if (scorePreset === "partial" && (score <= 0 || score >= maxScore)) return false;
      if (minS !== null && !Number.isNaN(minS) && score < minS) return false;
      if (maxS !== null && !Number.isNaN(maxS) && score > maxS) return false;
      // 5. 时间范围
      if (timeFilter !== "all") {
        const itemTime = new Date(row.record.createdAt).getTime();
        const diffMs = now - itemTime;
        if (timeFilter === "today") {
          const itemDay = new Date(row.record.createdAt).setHours(0, 0, 0, 0);
          const today = new Date().setHours(0, 0, 0, 0);
          if (itemDay !== today) return false;
        } else if (timeFilter === "24h" && diffMs > 24 * 3600 * 1000) {
          return false;
        } else if (timeFilter === "3d" && diffMs > 3 * 24 * 3600 * 1000) {
          return false;
        } else if (timeFilter === "7d" && diffMs > 7 * 24 * 3600 * 1000) {
          return false;
        }
      }
      return true;
    });

    // 6. 排序
    return [...result].sort((a, b) => {
      if (sortOption === "time_asc") return a.record.createdAt.localeCompare(b.record.createdAt);
      if (sortOption === "score_desc") return b.record.result.score - a.record.result.score;
      if (sortOption === "score_asc") return a.record.result.score - b.record.result.score;
      return b.record.createdAt.localeCompare(a.record.createdAt);
    });
  }, [rows, query, templateFilter, statusFilter, scorePreset, customMinScore, customMaxScore, timeFilter, sortOption]);

  useEffect(() => {
    setPage(1);
  }, [query, templateFilter, statusFilter, scorePreset, customMinScore, customMaxScore, timeFilter, sortOption]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedRows = filtered.slice(startIndex, startIndex + pageSize);

  const reviewCount = rows.filter((row) => row.record.result.status !== "completed").length;
  const highRiskRows = useMemo(() => rows.filter((row) => detectHighRiskDeductions(row.record.result, row.record.rubricSnapshot).isHighRisk), [rows]);
  const highRiskCount = highRiskRows.length;
  const criticalMatchCount = useMemo(() => highRiskRows.filter((row) => detectHighRiskDeductions(row.record.result, row.record.rubricSnapshot).hasExtractedMatchRisk).length, [highRiskRows]);
  const filteredIds = filtered.map((row) => row.record.id);
  const pageIds = paginatedRows.map((row) => row.record.id);
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every((id) => selectedIds.has(id));
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));

  const toggleRecord = (id: string) => setSelectedIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const togglePageSelection = () => setSelectedIds((current) => {
    const next = new Set(current);
    if (allPageSelected) pageIds.forEach((id) => next.delete(id));
    else pageIds.forEach((id) => next.add(id));
    return next;
  });
  const toggleAllFiltered = () => setSelectedIds((current) => {
    const next = new Set(current);
    if (allFilteredSelected) filteredIds.forEach((id) => next.delete(id));
    else filteredIds.forEach((id) => next.add(id));
    return next;
  });
  const removeSelected = async () => {
    if (!selectedIds.size) return;
    if (!window.confirm(`确定永久删除选中的 ${selectedIds.size} 条批改记录吗？\n\n相关评分结果、模型原始返回和不再使用的答卷图片将一并删除，此操作无法恢复。`)) return;
    setDeleting(true);
    setError("");
    try {
      await api("/api/history-records", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selectedIds] })
      });
      setSelectedIds(new Set());
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated"));
      await reload(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "批改记录删除失败");
    } finally {
      setDeleting(false);
    }
  };

  if (error) return <div className="desktop-page-body"><div className="desktop-error-state"><AlertTriangle size={18} />{error}</div></div>;

  return <div className="desktop-page-body desktop-history-page">
    {/* 概览卡片：支持点击快捷筛选联动 */}
    <section className={`desktop-history-overview ${highRiskCount > 0 ? "has-high-risk" : ""}`}>
      <div
        className={`interactive ${!hasActiveFilters && !query ? "active" : ""}`}
        title="点击查看全部答卷"
        onClick={() => { resetFilters(); setQuery(""); }}
      >
        <span>全部答卷</span>
        <strong>{rows.length}</strong>
      </div>
      <div
        className={`interactive ${statusFilter === "completed" ? "active" : ""}`}
        title="点击筛选已完成答卷"
        onClick={() => setStatusFilter((current) => current === "completed" ? "all" : "completed")}
      >
        <span>已完成</span>
        <strong>{rows.length - reviewCount}</strong>
      </div>
      <div
        className={`interactive ${reviewCount ? "warning" : ""} ${statusFilter === "needs_review" ? "active" : ""}`}
        title="点击筛选待复核答卷"
        onClick={() => setStatusFilter((current) => current === "needs_review" ? "all" : "needs_review")}
      >
        <span>待复核</span>
        <strong>{reviewCount}</strong>
      </div>
      {highRiskCount > 0 && (
        <div
          className={`interactive danger ${statusFilter === "high_risk" ? "active" : ""}`}
          title="点击筛选因机器存疑已扣分的高风险已提交答卷（需优先核对是否误扣）"
          onClick={() => setStatusFilter((current) => current === "high_risk" ? "all" : "high_risk")}
        >
          <span>⚠️ 存疑已扣分</span>
          <strong>{highRiskCount}{criticalMatchCount > 0 ? <small style={{ fontSize: 11, marginLeft: 4, color: "#dc2626" }}>({criticalMatchCount}疑似误扣)</small> : ""}</strong>
        </div>
      )}
      <div>
        <span>评分标准</span>
        <strong>{templateOptions.length}</strong>
      </div>
    </section>

    <section className="desktop-section">
      <div className="desktop-section-heading">
        <div><span>任务证据与复核队列</span><h2>批改记录与人工复核</h2><p className="desktop-section-description">智学网不提供学生姓名或学号，列表以页面指纹、题目线索与图像哈希组织；人工复核仅在本机保存建议分，不会自动回写智学网。</p></div>
        <div className="desktop-history-heading-status">
          {isPipelineActive && (
            <span className="desktop-status-label active" title="全自动流水线正在执行，答卷提交后将立即自动更新此列表">
              <span className="desktop-live-dot online pulse" />
              流水线批改中 · 实时监听
            </span>
          )}
          <span className="desktop-status-label"><FileClock size={13} />自动保存</span>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="desktop-history-toolbar">
        <label className="desktop-history-search-input">
          <Search size={15} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索页面线索、图像哈希或评分标准"
          />
          {query && (
            <button
              type="button"
              className="desktop-input-clear"
              title="清空搜索词"
              onClick={() => setQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </label>

        {/* 存疑已扣分高风险胶囊 */}
        {highRiskCount > 0 && (
          <button
            type="button"
            className={`desktop-filter-quick-pill high-risk ${statusFilter === "high_risk" ? "active" : ""}`}
            onClick={() => setStatusFilter((current) => current === "high_risk" ? "all" : "high_risk")}
            title="一键筛选因机器存疑已扣分的高风险答卷（包含提取命中但判0分）"
          >
            <AlertOctagon size={13} />
            <span>存疑已扣分</span>
            <span className="desktop-filter-pill-count danger">{highRiskCount}</span>
          </button>
        )}

        {/* 仅看待复核快捷胶囊 */}
        <button
          type="button"
          className={`desktop-filter-quick-pill ${statusFilter === "needs_review" ? "active" : ""}`}
          onClick={() => setStatusFilter((current) => current === "needs_review" ? "all" : "needs_review")}
          title="一键筛选待复核答卷"
        >
          <AlertTriangle size={13} />
          <span>仅看待复核</span>
          {reviewCount > 0 && <span className="desktop-filter-pill-count">{reviewCount}</span>}
        </button>

        {/* 高级筛选展开按钮 */}
        <button
          type="button"
          className={`desktop-filter-toggle-btn ${showFilters || hasActiveFilters ? "active" : ""}`}
          onClick={() => setShowFilters((value) => !value)}
          title="展开或折叠高级筛选面板"
        >
          <SlidersHorizontal size={14} />
          <span>高级筛选</span>
          {hasActiveFilters && <span className="desktop-filter-active-dot" />}
          <ChevronDown size={13} className={showFilters ? "rotate-180" : ""} />
        </button>

        <span className="desktop-history-count-meta">
          {filtered.length === rows.length ? `共 ${rows.length} 条记录` : `已筛选 ${filtered.length} / ${rows.length} 条`}
        </span>
      </div>

      {/* 高级筛选展开面板 */}
      {showFilters && (
        <div className="desktop-filter-panel">
          <div className="desktop-filter-grid">
            <div className="desktop-filter-item">
              <label>评分标准</label>
              <select value={templateFilter} onChange={(e) => setTemplateFilter(e.target.value)}>
                <option value="all">全部评分标准 ({templateOptions.length})</option>
                {templateOptions.map(([id, title]) => (
                  <option key={id} value={id}>{title}</option>
                ))}
              </select>
            </div>

            <div className="desktop-filter-item">
              <label>批改状态</label>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as HistoryStatusOption)}>
                <option value="all">全部状态</option>
                <option value="high_risk">⚠️ 存疑已扣分 (高风险)</option>
                <option value="needs_review">待复核 (needs_review)</option>
                <option value="completed">已完成 (completed)</option>
                <option value="failed">批改失败 (failed)</option>
              </select>
            </div>

            <div className="desktop-filter-item">
              <label>得分筛选</label>
              <div className="desktop-filter-score-inputs">
                <select
                  value={scorePreset}
                  onChange={(e) => {
                    const next = e.target.value as HistoryScorePreset;
                    setScorePreset(next);
                    if (next !== "custom") {
                      setCustomMinScore("");
                      setCustomMaxScore("");
                    }
                  }}
                >
                  <option value="all">全部得分</option>
                  <option value="full">满分答卷</option>
                  <option value="zero">零分答卷</option>
                  <option value="partial">扣分答卷</option>
                  <option value="custom">自定义区间</option>
                </select>
                {(scorePreset === "custom" || customMinScore || customMaxScore) && (
                  <div className="desktop-filter-range-fields">
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      placeholder="最低"
                      value={customMinScore}
                      onChange={(e) => { setCustomMinScore(e.target.value); setScorePreset("custom"); }}
                    />
                    <span>~</span>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      placeholder="最高"
                      value={customMaxScore}
                      onChange={(e) => { setCustomMaxScore(e.target.value); setScorePreset("custom"); }}
                    />
                    <span>分</span>
                  </div>
                )}
              </div>
            </div>

            <div className="desktop-filter-item">
              <label>批改时间</label>
              <select value={timeFilter} onChange={(e) => setTimeFilter(e.target.value as HistoryTimeOption)}>
                <option value="all">全部时间</option>
                <option value="today">今天</option>
                <option value="24h">过去 24 小时</option>
                <option value="3d">过去 3 天</option>
                <option value="7d">过去 7 天</option>
              </select>
            </div>

            <div className="desktop-filter-item">
              <label>排序方式</label>
              <select value={sortOption} onChange={(e) => setSortOption(e.target.value as HistorySortOption)}>
                <option value="time_desc">批改时间（最新优先）</option>
                <option value="time_asc">批改时间（最早优先）</option>
                <option value="score_desc">得分（从高到低）</option>
                <option value="score_asc">得分（从低到高）</option>
              </select>
            </div>
          </div>

          {hasActiveFilters && (
            <div className="desktop-filter-panel-footer">
              <span className="desktop-filter-summary">
                已匹配 {filtered.length} 条记录（总共 {rows.length} 条）
              </span>
              <button type="button" className="desktop-filter-reset-btn" onClick={resetFilters}>
                <RotateCcw size={13} />
                重置全部筛选
              </button>
            </div>
          )}
        </div>
      )}

      {/* 已生效筛选标签栏 */}
      {hasActiveFilters && (
        <div className="desktop-active-filter-tags">
          <span className="desktop-tags-title">生效筛选：</span>
          {templateFilter !== "all" && (
            <span className="desktop-filter-tag">
              评分标准: {templateOptions.find(([id]) => id === templateFilter)?.[1] || templateFilter}
              <button type="button" title="移除该筛选" onClick={() => setTemplateFilter("all")}><X size={12} /></button>
            </span>
          )}
          {statusFilter !== "all" && (
            <span className="desktop-filter-tag">
              状态: {statusFilter === "high_risk" ? "存疑已扣分(高风险)" : statusFilter === "needs_review" ? "待复核" : statusFilter === "completed" ? "已完成" : "失败"}
              <button type="button" title="移除该筛选" onClick={() => setStatusFilter("all")}><X size={12} /></button>
            </span>
          )}
          {scorePreset !== "all" && (
            <span className="desktop-filter-tag">
              得分: {scorePreset === "full" ? "满分" : scorePreset === "zero" ? "零分" : scorePreset === "partial" ? "有扣分" : `${customMinScore || 0}~${customMaxScore || "不限"}分`}
              <button type="button" title="移除该筛选" onClick={() => { setScorePreset("all"); setCustomMinScore(""); setCustomMaxScore(""); }}><X size={12} /></button>
            </span>
          )}
          {timeFilter !== "all" && (
            <span className="desktop-filter-tag">
              时间: {timeFilter === "today" ? "今天" : timeFilter === "24h" ? "24小时内" : timeFilter === "3d" ? "3天内" : "7天内"}
              <button type="button" title="移除该筛选" onClick={() => setTimeFilter("all")}><X size={12} /></button>
            </span>
          )}
          {sortOption !== "time_desc" && (
            <span className="desktop-filter-tag">
              排序: {sortOption === "time_asc" ? "最早优先" : sortOption === "score_desc" ? "分高优先" : "分低优先"}
              <button type="button" title="恢复默认排序" onClick={() => setSortOption("time_desc")}><X size={12} /></button>
            </span>
          )}
          <button type="button" className="desktop-filter-clear-all" onClick={resetFilters}>清空全部条件</button>
        </div>
      )}

      {/* 批量操作工具栏 */}
      <div className="desktop-bulk-toolbar">
        <label>
          <input
            type="checkbox"
            checked={allPageSelected}
            disabled={!paginatedRows.length || deleting}
            onChange={togglePageSelection}
          />
          <span>本页全选 ({paginatedRows.length})</span>
        </label>
        {filtered.length > paginatedRows.length && (
          <button
            type="button"
            className="desktop-secondary-action"
            style={{ fontSize: "12px", padding: "4px 8px", height: "auto" }}
            onClick={toggleAllFiltered}
          >
            {allFilteredSelected ? "取消跨页全选" : `全选所有匹配结果 (${filtered.length})`}
          </button>
        )}
        <span>已选择 {selectedIds.size} 条</span>
        <button
          className="desktop-danger-action"
          disabled={!selectedIds.size || deleting}
          onClick={() => void removeSelected()}
        >
          {deleting ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}
          {deleting ? "正在删除" : "删除所选"}
        </button>
      </div>

      <div className="desktop-table-wrap">
        <table className="desktop-table desktop-history-table">
          <thead>
            <tr>
              <th className="desktop-selection-cell"><span className="desktop-visually-hidden">选择</span></th>
              <th>答卷</th>
              <th>评分标准</th>
              <th>得分</th>
              <th>状态</th>
              <th>模型</th>
              <th>批改时间</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {paginatedRows.map(({ record, templateTitle }) => {
              const reviewSignals = summarizeReviewSignals(record.result);
              const highRisk = detectHighRiskDeductions(record.result, record.rubricSnapshot);
              const isNewlyAdded = newlyAddedIds.has(record.id);
              const rowClasses = [
                selectedIds.has(record.id) ? "selected" : "",
                isNewlyAdded ? "desktop-history-row-new" : "",
                highRisk.isHighRisk ? "desktop-history-row-high-risk" : "",
                highRisk.hasExtractedMatchRisk ? "critical" : ""
              ].filter(Boolean).join(" ");
              return <tr className={rowClasses} key={record.id}>
                <td className="desktop-selection-cell">
                  <input
                    type="checkbox"
                    aria-label={`选择批改记录 ${record.result.fileName}`}
                    checked={selectedIds.has(record.id)}
                    disabled={deleting}
                    onChange={() => toggleRecord(record.id)}
                  />
                </td>
                <td>
                  <strong className="desktop-history-filename" title={record.result.fileName}>
                    {formatRecordTaskLabel(record).title}
                    {inferSourceContextFromRecord(record).isSimulated && (
                      <span className="optical-sim-pill">模拟</span>
                    )}
                    {isNewlyAdded && (
                      <span className="desktop-history-badge-new" title="刚刚完成批改">
                        <Sparkles size={11} />NEW
                      </span>
                    )}
                  </strong>
                  <small className="desktop-history-submeta" title={formatRecordTaskLabel(record).clue}>
                    {formatRecordTaskLabel(record).clue}
                    {record.artifacts ? ` · ${record.artifacts.length} 产物` : ""}
                  </small>
                </td>
                <td>
                  <span>
                    {templateTitle}
                  </span>
                </td>
                <td>
                  <b className="desktop-history-score">
                    AI {record.result.score} / {record.result.maxScore}
                  </b>
                  {getEffectiveHumanReview(record).suggestedScore !== undefined && (
                    <span className="desktop-score-lost-tag" title="本机人工建议修正分数（不会自动回写智学网）">
                      建议改 {getEffectiveHumanReview(record).suggestedScore} 分
                    </span>
                  )}
                  {highRisk.totalLostScore > 0 && (
                    <span className="desktop-score-lost-tag" title="因机器无法确认作答而暂扣、待人工核实的分值">
                      待核 -{highRisk.totalLostScore}分
                    </span>
                  )}
                </td>
                <td>
                  <div className="desktop-history-status">
                    {highRisk.isHighRisk ? (
                      <span className={`desktop-status-label ${highRisk.hasExtractedMatchRisk ? "critical" : "danger"}`}>
                        {highRisk.hasExtractedMatchRisk ? <AlertOctagon size={12} /> : <AlertTriangle size={12} />}
                        {highRisk.hasExtractedMatchRisk ? "🚨 提取命中但存疑 0分" : `⚠️ 存疑已扣分 -${highRisk.totalLostScore}分`}
                      </span>
                    ) : (
                      <span className={`desktop-status-label ${record.result.status === "completed" ? "locked" : "warning"}`}>
                        {record.result.status === "completed" ? <Check size={12} /> : <AlertTriangle size={12} />}
                        {record.result.status === "completed" ? "AI 已完成" : record.result.status === "needs_review" ? "AI 建议复核" : "失败"}
                      </span>
                    )}
                    {(siteSubmissionBadge(record).tone === "uncertain" || siteSubmissionBadge(record).tone === "unsubmitted" || humanReviewBadge(record).tone !== "auto") && (
                      <div className="optical-history-dual-pills">
                        {(siteSubmissionBadge(record).tone === "uncertain" || siteSubmissionBadge(record).tone === "unsubmitted") && (
                          <span className={`optical-mini-pill site-${siteSubmissionBadge(record).tone}`}>
                            {siteSubmissionBadge(record).label}
                          </span>
                        )}
                        {humanReviewBadge(record).tone !== "auto" && (
                          <span className={`optical-mini-pill rev-${humanReviewBadge(record).tone}`}>
                            {humanReviewBadge(record).label}
                          </span>
                        )}
                      </div>
                    )}
                    {highRisk.isHighRisk ? (
                      <small className="desktop-history-high-risk-summary" title={highRisk.items.map((i: { reason: string }) => i.reason).join("\n")}>
                        {highRisk.shortSummary}
                      </small>
                    ) : record.result.status === "needs_review" ? (
                      <small>低置信 {reviewSignals.totalLowConfidence} 项 · {reviewSignals.reviewReasons} 个原因</small>
                    ) : null}
                  </div>
                </td>
                <td>
                  {record.result.modelName}
                  <small>{record.modelCallCount} 次调用</small>
                </td>
                <td>{new Date(record.createdAt).toLocaleString("zh-CN", { hour12: false })}</td>
                <td>
                  <div className="desktop-history-actions">
                    <a
                      className="desktop-history-open"
                      title="打开批改记录，在详情中进行重新批改或 OCR 回放"
                      aria-label={`打开批改记录 ${record.result.fileName}`}
                      href={`/history/${encodeURIComponent(record.id)}?electron=1`}
                    >
                      <ChevronRight size={16} />
                    </a>
                  </div>
                </td>
              </tr>;
            })}
            {!filtered.length && (
              <tr>
                <td colSpan={8} className="desktop-empty-cell">
                  {loading ? "正在读取批改记录" : hasActiveFilters || query ? (
                    <div>
                      <span>没有符合筛选条件的批改记录</span>
                      <button
                        type="button"
                        className="desktop-filter-clear-all"
                        style={{ marginLeft: 8 }}
                        onClick={() => { resetFilters(); setQuery(""); }}
                      >
                        清空筛选条件
                      </button>
                    </div>
                  ) : "暂无批改记录"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {filtered.length > 0 && (
        <div className="desktop-pagination-bar">
          <div className="desktop-pagination-info">
            <span>
              显示第 {filtered.length === 0 ? 0 : startIndex + 1} - {Math.min(startIndex + pageSize, filtered.length)} 条，共 {filtered.length} 条
            </span>
            <label className="desktop-pagination-size">
              <span>每页</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                <option value={25}>25 条</option>
                <option value={50}>50 条</option>
                <option value={100}>100 条</option>
              </select>
            </label>
          </div>
          <div className="desktop-pagination-actions">
            <button
              type="button"
              className="desktop-pagination-btn"
              disabled={currentPage <= 1}
              onClick={() => setPage(1)}
              title="第一页"
            >
              首页
            </button>
            <button
              type="button"
              className="desktop-pagination-btn"
              disabled={currentPage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              title="上一页"
            >
              <ChevronLeft size={14} />
              上一页
            </button>
            <span className="desktop-pagination-page-indicator">
              第 {currentPage} / {totalPages} 页
            </span>
            <button
              type="button"
              className="desktop-pagination-btn"
              disabled={currentPage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              title="下一页"
            >
              下一页
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="desktop-pagination-btn"
              disabled={currentPage >= totalPages}
              onClick={() => setPage(totalPages)}
              title="末页"
            >
              末页
            </button>
          </div>
        </div>
      )}
    </section>
  </div>;
}

function RecordPage({ recordId }: { recordId?: string }) {
  const [record, setRecord] = useState<GradingHistoryRecord | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [templateTitle, setTemplateTitle] = useState("");
  const [rubric, setRubric] = useState<Rubric | null>(null);
  const [modelCalls, setModelCalls] = useState<ModelCallHistoryEntry[] | null>(null);
  const [artifactPreview, setArtifactPreview] = useState<GradingArtifact | null>(null);
  const [regrading, setRegrading] = useState(false);
  const [cachedReplaying, setCachedReplaying] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!recordId) return;
    void (async () => {
      try {
        const { records } = await api<{ records: Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string; rubric: Rubric }> }>(
          `/api/history-records?recordId=${encodeURIComponent(recordId)}`
        );
        const found = records[0];
        if (!found) throw new Error("找不到该批改记录");
        setRecord(found.record); setTemplateId(found.templateId); setTemplateTitle(found.templateTitle); setRubric(found.rubric);
        try {
          setModelCalls(await api<ModelCallHistoryEntry[]>(`/api/history-records/${encodeURIComponent(found.record.id)}/model-calls`));
        } catch {
          setModelCalls([]);
        }
      } catch (reason) { setError(reason instanceof Error ? reason.message : "记录读取失败"); }
    })();
  }, [recordId]);
  const regrade = async (resultId: string) => {
    if (!templateId || regrading || cachedReplaying) return;
    setRegrading(true);
    setError("");
    try {
      const next = await api<GradingResult>(`/api/templates/${encodeURIComponent(templateId)}/regrade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resultId, reason: "从批改记录发起重新批改" })
      });
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", { detail: { recordId: next.id } }));
      pushRoute(`/history/${encodeURIComponent(next.id)}?electron=1`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "历史答卷重新批改失败");
    } finally {
      setRegrading(false);
    }
  };
  const replayCachedOcr = async (resultId: string) => {
    if (!templateId || regrading || cachedReplaying) return;
    setCachedReplaying(true);
    setError("");
    try {
      const next = await api<GradingResult>(`/api/templates/${encodeURIComponent(templateId)}/replay-cached-ocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resultId, reason: "从批改记录详情发起缓存 OCR 完整链路回放" })
      });
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", { detail: { recordId: next.id } }));
      pushRoute(`/history/${encodeURIComponent(next.id)}?electron=1`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "缓存 OCR 回放失败");
    } finally {
      setCachedReplaying(false);
    }
  };
  if (error) return <div className="desktop-page-body"><div className="desktop-error-state"><AlertTriangle size={18} />{error}</div></div>;
  if (!record) return <DesktopLoading label="正在检索批改记录" />;
  const cachedReplayAvailable = record.result.gradingPipeline === "large_question" && Boolean(record.result.ocrAudit?.rawJsonl?.trim());
  return <div className="desktop-page-body desktop-record-detail-page">
    <section className="desktop-record-overview">
      <div><span>评分标准</span><strong style={sharedElementStyle(sharedElementName("prism-record-template", record.id))}>{templateTitle}</strong></div>
      <div><span>页面与来源线索</span><strong>{formatRecordTaskLabel(record).clue}</strong></div>
      <div><span>批改时间</span><strong>{new Date(record.createdAt).toLocaleString("zh-CN", { hour12: false })}</strong></div>
      <div><span>规则覆盖率</span><strong>{Math.round(record.result.metrics.ruleCoverage * 100)}%</strong></div>
      <div><span>证据可追溯</span><strong>{Math.round(record.result.metrics.evidenceTraceability * 100)}%</strong></div>
      <div><span>批改耗时</span><strong>{(record.result.metrics.durationMs / 1000).toFixed(1)} 秒</strong></div>
    </section>
    <HumanReviewPanel
      record={record}
      onUpdated={(updated) => {
        setRecord(updated.record);
        setRubric(updated.rubric);
      }}
      onJumpToBrowser={() => pushRoute("/jobs/current?electron=1")}
    />
    <section className="desktop-section desktop-record-audit">
      <ResultDetail
        result={record.result}
        rubric={rubric ?? undefined}
        answerImageUrl={record.answerImage.url}
        artifacts={record.artifacts}
        canRegrade={Boolean(templateId)}
        regrading={regrading}
        scoreViewTransitionName={sharedElementName("prism-record-score", record.id)}
        onRegrade={regrade}
        onPreviewArtifact={(artifact) => setArtifactPreview(artifact)}
        onCachedReplay={cachedReplayAvailable ? replayCachedOcr : undefined}
        cachedReplaying={cachedReplaying}
        cachedReplayUnavailable={record.result.gradingPipeline === "large_question" && !cachedReplayAvailable}
      />
    </section>
    {modelCalls ? <ModelCallHistory calls={modelCalls} /> : <section className="model-call-history"><div className="model-call-history-empty">正在读取本题模型原始调用...</div></section>}
    {record.artifacts && <GradingArtifactList resultId={record.result.id} artifacts={record.artifacts} onPreview={(artifact) => setArtifactPreview(artifact)} />}
    {artifactPreview && <GradingArtifactPreview artifact={artifactPreview} onClose={() => setArtifactPreview(null)} />}
  </div>;
}

function LogsPage() {
  const [snapshot, setSnapshot] = useState<SystemLogSnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"concise" | "detailed">(() => {
    try {
      return (localStorage.getItem("hengzhun.logViewMode") as "concise" | "detailed") || "concise";
    } catch {
      return "concise";
    }
  });
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState("");
  const [loadError, setLoadError] = useState("");
  const reloadSequence = useRef(0);

  const toggleMode = (next: "concise" | "detailed") => {
    setMode(next);
    try {
      localStorage.setItem("hengzhun.logViewMode", next);
    } catch {
      // ignore
    }
  };

  const reload = useCallback(() => {
    const sequence = reloadSequence.current + 1;
    reloadSequence.current = sequence;
    const host = getHost();
    void Promise.all([
      api<SystemLogSnapshot>("/api/logs?limit=400"),
      host?.getPipelineEvents().catch(() => [] as PipelineEvent[]) ?? Promise.resolve([] as PipelineEvent[])
    ]).then(([next, pipelineEvents]) => {
      const pipelineEntries = pipelineEvents.map(pipelineEventLogEntry);
      setSnapshot({
        ...next,
        entries: [...next.entries, ...pipelineEntries]
          .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
          .slice(-500)
      });
      if (sequence === reloadSequence.current) setLoadError("");
    }).catch((error) => {
      if (sequence === reloadSequence.current) setLoadError(error instanceof Error ? error.message : "日志读取失败");
    });
  }, []);
  useEffect(() => { reload(); if (!autoRefresh) return; const timer = window.setInterval(reload, 2000); return () => window.clearInterval(timer); }, [autoRefresh, reload]);
  const forceStop = async (operationId: string, label: string, scope: SystemLogEntry["scope"]) => {
    if (!window.confirm(`确定强制停止“${label}”吗？\n\n当前模型请求会立即中断，当前答卷不会写分、提交或跳到下一份。`)) return;
    setStoppingId(operationId);
    setStopError("");
    try {
      if (scope === "grading") await getHost()?.controlPipeline("stop").catch(() => undefined);
      await api(`/api/operations/${encodeURIComponent(operationId)}/force-stop`, { method: "POST" });
      reload();
    } catch (error) {
      setStopError(error instanceof Error ? error.message : "强制停止失败");
    } finally {
      setStoppingId(null);
    }
  };
  const entries = useMemo(() => {
    const raw = snapshot?.entries || [];
    return raw
      .filter((entry) => {
        if (mode === "concise" && !isConciseLogEntry(entry)) return false;
        if (!query.trim()) return true;
        return `${entry.scope} ${entry.step} ${entry.message}`.toLowerCase().includes(query.toLowerCase());
      })
      .slice()
      .reverse();
  }, [query, snapshot, mode]);
  return <div className="desktop-page-body desktop-logs-page">
    <section className="desktop-log-toolbar">
      <div className="desktop-log-mode-tabs" role="tablist">
        <button
          type="button"
          className={mode === "concise" ? "active" : ""}
          onClick={() => toggleMode("concise")}
          title="简洁版（默认推荐）：只展示题目批改关键里程碑与报错，单题周期控制在4条以内"
        >
          简洁版（推荐）
        </button>
        <button
          type="button"
          className={mode === "detailed" ? "active" : ""}
          onClick={() => toggleMode("detailed")}
          title="详细版：展示微观阶段变换、探针与底层模型调用"
        >
          详细版
        </button>
      </div>
      <label><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="筛选消息、步骤或范围" /></label>
      <button className={autoRefresh ? "active" : ""} onClick={() => setAutoRefresh((value) => !value)}><RefreshCw className={autoRefresh ? "spin-slow" : ""} size={14} />自动刷新</button>
      <button title="立即刷新" onClick={reload}><RefreshCw size={15} /></button>
    </section>
    {loadError && <div className="desktop-log-load-error"><AlertTriangle size={13} /><span>日志刷新失败：{loadError}</span><button type="button" onClick={reload}>重试</button></div>}
    {stopError && <div className="desktop-log-stop-error"><AlertTriangle size={13} />{stopError}</div>}
    <section className="desktop-log-layout"><aside><span>活动操作</span>{snapshot?.activeOperations.length ? snapshot.activeOperations.map((operation) => <div key={operation.id}><LoaderCircle className="spin" size={14} /><strong>{operation.label}</strong><small>{operation.step}</small>{operation.cancellable && <button className="desktop-force-stop" title="强制停止任务" disabled={stoppingId !== null} onClick={() => void forceStop(operation.id, operation.label, operation.scope)}>{stoppingId === operation.id ? <LoaderCircle className="spin" size={12} /> : <Square size={11} />}<span>{stoppingId === operation.id ? "正在停止" : "强制停止"}</span></button>}</div>) : <p>当前没有运行中的模型调用</p>}</aside><div className="desktop-log-stream">{entries.map((entry) => <LogEntry key={entry.id} entry={entry} />)}{!entries.length && <div className="desktop-empty-state"><TerminalSquare size={22} /><strong>暂无匹配日志</strong><span>运行任务后，模型调用和流水线步骤会显示在这里。</span></div>}</div></section>
  </div>;
}

function pipelineEventLogEntry(event: PipelineEvent, index: number): SystemLogEntry {
  const tone = pipelineEventTone(event);
  const timestamp = typeof event.timestamp === "string" ? event.timestamp : new Date(0).toISOString();
  return {
    id: `pipeline-${timestamp}-${event.type}-${index}`,
    operationId: String(event.pageKey || event.sourcePageKey || "pipeline"),
    timestamp,
    level: tone === "error" ? "error" : tone === "warning" ? "warning" : tone === "success" ? "success" : "info",
    status: tone === "error" ? "failed" : tone === "success" ? "completed" : "progress",
    scope: "system",
    step: `pipeline:${event.type}`,
    message: pipelineEventLabel(event),
    details: { ...event, reason: cleanPipelineError(event.reason) || event.reason }
  };
}

function LogEntry({ entry }: { entry: SystemLogEntry }) {
  const [open, setOpen] = useState(false);
  const modelCall = entry.scope === "model" && entry.details?.kind === "model_call";
  return <article className={`desktop-log-entry ${entry.level}`}><button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}><span>{formatTime(entry.timestamp)}</span><i>{logScopeLabel(entry.scope)}</i><strong>{entry.message}</strong><em>{logStatusLabel(entry.status)}</em><ChevronDown className={open ? "open" : ""} size={15} /></button>{open && (modelCall ? <div className="desktop-model-call-detail"><ModelCallDetails details={entry.details as unknown as ModelCallLogDetails} compact /></div> : <LogDetailsSummary details={entry.details} />)}</article>;
}

type ModelConfigUpdater = <K extends keyof ModelConfigInput>(key: K, value: ModelConfigInput[K]) => void;

function CurrentGradingFlow({ workflow, stagedLayoutEngine }: { workflow?: ModelConfigInput["largeQuestionWorkflow"]; stagedLayoutEngine?: ModelConfigInput["stagedLayoutEngine"] }) {
  const isAgent = workflow === "responses_agent";
  const isModelNative = stagedLayoutEngine === "model_native";
  return <div className={`desktop-grading-flow-card ${isAgent ? "responses-agent-flow" : "stable-staged-flow"}`}>
    <div className="desktop-grading-flow-heading">
      <div><span>当前应用批改流程</span><strong>纯多模态原生视觉批改（全链路免外部 OCR · 免 Agent）</strong></div>
      <span className="desktop-status-label locked"><Activity size={12} />原生视觉链路</span>
    </div>
    <small className="desktop-grading-flow-caption">大题使用视觉大模型原生版面分析与作答区域定位，首轮核验后按需提取局部高清切图复核；小题使用整卷全景初检结合靶向高清切片进行双路核验，全链路彻底免除 PaddleOCR 与 Agent 依赖，总分由后端权威重算。</small>
    <div className="desktop-grading-flow">
      <div className="desktop-grading-flow-standards"><BookOpenCheck size={14} /><div><span>评分标准</span><strong>结构化 / 完善 → 锁定当前版本</strong></div></div>
      <div className="desktop-grading-flow-connector"><ChevronDown size={13} /></div>
      {isAgent ? <div className="desktop-grading-flow-node"><ImageDown size={14} /><div><span>按题型准备输入</span><strong>大题：灰度增强 → WebP q90</strong><small>全链路完全禁用 PaddleOCR；小题走原生分空高清大图切片</small></div></div> : (isModelNative ? <div className="desktop-grading-flow-node"><ImageDown size={14} /><div><span>答卷输入与定位</span><strong>大题/小题：模型原生视觉定位 · 免 PaddleOCR</strong><small>视觉大模型定位作答区域与 bbox；大题提取答案切图，小题分空独立切片</small></div></div> : <div className="desktop-grading-flow-node"><ImageDown size={14} /><div><span>共同前置</span><strong>答卷图像预处理 → 整页视觉分析与定位</strong><small>保留原图与高清切片，小题直接分空裁切进入双路核验</small></div></div>)}
      <div className="desktop-grading-flow-connector labeled"><span>按题型分流</span><ChevronDown size={13} /></div>
      <div className="desktop-grading-flow-branches">
        <article className={`desktop-grading-flow-branch large ${isAgent ? "agent" : ""}`}>
          <header><span>大题</span><strong>{isAgent ? "整页视觉 → 自主局部工具" : (isModelNative ? "模型原生分块 → 教师首轮答案判定与切图" : "教师模型首轮判定与逐小问切图")}</strong></header>
          <p>{isAgent ? "无 OCR 的视觉转录和最终答案判定" : "首轮转录、作答存在性归一化并提取小问答案切图；全对直接快速满分提交"}</p>
          <div><b>{isAgent ? "之后" : "按需"}</b><span>{isAgent ? "可选独立审验（全新上下文）" : "含手写过程或真实错误的小问并行进入小分审验与复核；纯空白无作答小问跳过审验"}</span></div>
        </article>
        <article className="desktop-grading-flow-branch small">
          <header><span>小题</span><strong>整卷初检定位 · 满分/空卷极速放行</strong></header>
          <p>全景初检结合本地硬规则防御，全对/空卷秒级直接放行；争议/错误小空靶向高清切片进入盲审/挑刺/终审</p>
          <div><b>结构化门禁</b><span>结构化风险点（标“无”不复核）· 初审与挑刺冲突时终审仲裁 · 本地权威重算</span></div>
        </article>
      </div>
      <div className="desktop-grading-flow-connector"><ChevronDown size={13} /></div>
      <div className="desktop-grading-flow-node final"><ShieldCheck size={14} /><div><span>后端计分与提交</span><strong>重算总分 → 标记复核 → 写分、提交、回读</strong><small>模型不能改分或提交；复核标记不替代分数权威，提交状态不明时停止翻页</small></div></div>
    </div>
  </div>;
}

function ReviewServiceSettings({ form, current, update }: { form: ModelConfigInput; current: PublicModelConfig | null; update: ModelConfigUpdater }) {
  return <details className="desktop-model-settings-details desktop-model-review-settings-details">
    <summary><div><strong>独立审验 API</strong><span>{current?.hasReviewApiKey ? "已配置独立密钥 · 仅在复核步骤触发" : "未配置独立密钥 · 复核失败时保留人工复核"}</span></div><span className="desktop-model-review-settings-label">低频设置<ChevronDown size={14} /></span></summary>
    <div className="desktop-model-settings-content desktop-model-review-settings-content">
      <div className="desktop-form-grid"><label><span>默认审验模型</span><input value={form.reviewModel || ""} onChange={(event) => update("reviewModel", event.target.value)} placeholder="留空则保留人工复核标记" /></label><label className="wide"><span>API Base URL</span><input value={form.reviewBaseUrl || ""} onChange={(event) => update("reviewBaseUrl", event.target.value)} placeholder="留空则复用教师 API Base URL" /></label><label className="wide"><span>API Key</span><div className="desktop-input-with-icon"><ShieldCheck size={14} /><input type="password" value={form.reviewApiKey || ""} onChange={(event) => update("reviewApiKey", event.target.value)} placeholder={current?.hasReviewApiKey ? `保留现有审验密钥 ${current.reviewApiKeyMasked}` : "输入独立审验服务密钥"} /></div></label></div>
      <small className="desktop-model-service-note">审验 API 只用于大题局部视觉复核和评分点审验，不会复用教师 API Key。</small>
    </div>
  </details>;
}

function ModelsPage() {
  const [form, setForm] = useState<ModelConfigInput>(defaultModelConfig);
  const [current, setCurrent] = useState<PublicModelConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<"text" | "vision" | "review" | "agent" | null>(null);
  const [message, setMessage] = useState("");
  const [testResult, setTestResult] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  useEffect(() => { void api<PublicModelConfig | null>("/api/model-config").then((value) => { setCurrent(value); if (value) setForm({ ...value, apiKey: "", reviewApiKey: "", responsesAgent: value.responsesAgent ? normalizeResponsesAgentFormConfig(value.responsesAgent) : undefined }); }); }, []);
  const update = <K extends keyof ModelConfigInput>(key: K, value: ModelConfigInput[K]) => setForm((previous) => ({ ...previous, [key]: value }));
  const applyCurrentConfig = async () => {
    const saved = await api<PublicModelConfig>("/api/model-config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, supportsJsonSchema: true, supportsJsonObject: false }) });
    setCurrent(saved);
    setForm((value) => ({ ...value, apiKey: "", reviewApiKey: "", responsesAgent: value.responsesAgent ? { ...value.responsesAgent, apiKey: "", verifierApiKey: "" } : undefined }));
  };
  const save = async () => {
    setSaving(true); setMessage(""); setTestResult(null);
    try {
      await applyCurrentConfig();
      setMessage("配置已应用到全局模型调用");
    } catch (error) { setMessage(error instanceof Error ? error.message : "配置保存失败"); }
    finally { setSaving(false); }
  };
  const test = async (mode: "text" | "vision" | "review" | "agent") => {
    setTesting(mode); setMessage(""); setTestResult(null);
    let applied = false;
    try {
      await applyCurrentConfig();
      applied = true;
      const result = await api<ModelConnectionTestResult>("/api/model-config/test", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode })
      });
      const duration = result.durationMs === undefined ? "" : `，${result.durationMs} ms`;
      setTestResult({ type: result.ok ? "ok" : "error", text: `${result.model || "模型"}：${result.message}${duration}` });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "连接失败";
      setTestResult({ type: "error", text: applied ? `配置已全局应用，但连接测试失败：${reason}` : `配置保存失败：${reason}` });
    } finally { setTesting(null); }
  };
  const canTest = Boolean(form.baseUrl.trim() && form.visionModel.trim() && form.textModel.trim() && (form.apiKey?.trim() || current?.hasApiKey));
  const canTestReview = Boolean(form.reviewModel?.trim() && (form.reviewApiKey?.trim() || current?.hasReviewApiKey));
  const teacherDefaultReasoning = form.teacherReasoningEffort ?? DEFAULT_TEACHER_REASONING_EFFORT;
  const reviewDefaultReasoning = form.reviewReasoningEffort ?? DEFAULT_REVIEW_REASONING_EFFORT;
  const reasoningSummary = (value: ModelConfigInput["teacherReasoningEffort"]) => value === "disabled" ? "不发送" : value || "未设置";
  return <div className="desktop-page-body desktop-model-page">
    <section className="desktop-section desktop-model-connection-section"><div className="desktop-section-heading"><div><span>服务连接与流程</span><h2>教师模型 API 与批改流程</h2><p className="desktop-section-description">教师模型名称是高频配置；右侧展示当前应用实际链路，审验服务在下方低频设置中调整。</p></div><span className={current?.enabled && current.hasApiKey ? "desktop-status-label locked" : "desktop-status-label warning"}>{current?.enabled && current.hasApiKey ? <Wifi size={13} /> : <WifiOff size={13} />}{current?.enabled && current.hasApiKey ? "教师 API 已配置" : "教师 API 待配置"}</span></div>
      <div className="desktop-model-connection-grid">
        <div className="desktop-model-service-panel desktop-model-teacher-service">
          <div className="desktop-model-service-heading"><div><span>主服务</span><h3>教师模型 API</h3><p>用于评分标准、答案判定、作答还原和小题评分。</p></div><KeyRound size={16} /></div>
          <div className="desktop-form-grid"><label><span>配置名称</span><input value={form.name} onChange={(event) => update("name", event.target.value)} /></label><label className="wide"><span>API Base URL</span><input value={form.baseUrl} onChange={(event) => update("baseUrl", event.target.value)} placeholder="https://api.example.com/v1" /></label><label className="wide"><span>API Key</span><div className="desktop-input-with-icon"><KeyRound size={14} /><input type="password" value={form.apiKey || ""} onChange={(event) => update("apiKey", event.target.value)} placeholder={current?.hasApiKey ? `保留现有密钥 ${current.apiKeyMasked}` : "输入教师服务密钥"} /></div></label><label><span>默认视觉模型</span><input value={form.visionModel} onChange={(event) => update("visionModel", event.target.value)} placeholder="用于视觉路由的默认模型" /></label><label><span>默认文本模型</span><input value={form.textModel} onChange={(event) => update("textModel", event.target.value)} placeholder="用于文字路由的默认模型" /></label></div>
          <div className="desktop-model-inline-actions">
            <div className="desktop-model-inline-buttons">
              <button type="button" className="desktop-secondary-action" disabled={!canTest || saving || Boolean(testing)} onClick={() => void test("text")}>{testing === "text" ? <LoaderCircle className="spin" size={14} /> : <Code2 size={14} />}测试文本</button>
              <button type="button" className="desktop-secondary-action" disabled={!canTest || saving || Boolean(testing)} onClick={() => void test("vision")}>{testing === "vision" ? <LoaderCircle className="spin" size={14} /> : <Wifi size={14} />}测试连接（多模态）</button>
              <button type="button" className="desktop-save-button" disabled={saving || Boolean(testing)} onClick={() => void save()}>{saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}保存并全局应用</button>
            </div>
            <small className="desktop-model-inline-hint">快捷保存或验证主服务连通性；测试前会自动应用当前填写的配置。</small>
          </div>
        </div>
        <CurrentGradingFlow workflow={form.largeQuestionWorkflow} stagedLayoutEngine={form.stagedLayoutEngine} />
      </div>
    </section>
    <ModelRoutingSettings form={form} update={update} variant="desktop" />
    <section className="desktop-section desktop-model-strategy-section"><div className="desktop-section-heading"><div><span>低频策略</span><h2>全局兜底与运行参数</h2><p className="desktop-section-description">只有路由没有单独覆盖时，这里的默认值才会生效。</p></div></div><details className="desktop-model-settings-details"><summary><div><strong>展开全局兜底、运行限制和接口能力</strong><span>教师默认：{reasoningSummary(teacherDefaultReasoning)} · 审验默认：{reasoningSummary(reviewDefaultReasoning)} · 超时：{form.timeoutMs} ms · 并发：{form.maxConcurrency}</span></div><ChevronDown size={15} /></summary><div className="desktop-model-settings-content"><div className="desktop-model-parameter-groups"><div className="desktop-model-parameter-group"><div className="desktop-model-parameter-heading"><strong>未单独配置路由时的默认推理</strong><small>只作为教师 API / 审验 API 路由的兜底值。</small></div><div className="desktop-form-grid"><label><span>教师 API 路由默认推理强度</span><select value={form.teacherReasoningEffort ?? DEFAULT_TEACHER_REASONING_EFFORT} onChange={(event) => update("teacherReasoningEffort", event.target.value as ModelConfigInput["teacherReasoningEffort"])}><option value="disabled">不发送 reasoning_effort</option><option value="low">low</option><option value="medium">medium</option><option value="high">high</option><option value="xhigh">xhigh</option><option value="max">max</option><option value="ultra">ultra</option></select></label><label><span>审验 API 路由默认推理强度</span><select value={form.reviewReasoningEffort ?? DEFAULT_REVIEW_REASONING_EFFORT} onChange={(event) => update("reviewReasoningEffort", event.target.value as ModelConfigInput["reviewReasoningEffort"])}><option value="disabled">不发送 reasoning_effort</option><option value="low">low</option><option value="medium">medium</option><option value="high">high</option><option value="xhigh">xhigh</option><option value="max">max</option><option value="ultra">ultra</option></select></label><label><span>全局最大输出 Token</span><input type="number" min={256} max={65536} value={form.maxOutputTokens} onChange={(event) => update("maxOutputTokens", Number(event.target.value))} /></label></div></div><div className="desktop-model-parameter-group"><div className="desktop-model-parameter-heading"><strong>模型调用与复核限制</strong><small>路由级限制不能超过这里的全局上限。</small></div><div className="desktop-form-grid"><label><span>全局超时（毫秒）</span><input type="number" min={1000} max={300000} value={form.timeoutMs} onChange={(event) => update("timeoutMs", Number(event.target.value))} /></label><label><span>全局失败重试</span><input type="number" min={0} max={5} value={form.maxRetries} onChange={(event) => update("maxRetries", Number(event.target.value))} /></label><label><span>模型调用最大并发</span><input type="number" min={1} max={20} value={form.maxConcurrency} onChange={(event) => update("maxConcurrency", Number(event.target.value))} /></label><label><span>人工复核分值阈值</span><input type="number" step={0.5} min={0.5} value={form.unreadableReviewThreshold} onChange={(event) => update("unreadableReviewThreshold", Number(event.target.value))} /></label></div></div></div><div className="desktop-model-capabilities"><div className="desktop-model-parameter-heading"><strong>接口能力</strong><small>JSON 输出格式为系统固定约束。</small></div><div className="desktop-toggle-row"><label><input type="checkbox" checked={true} disabled /><span>JSON Schema（强制）</span></label><label><input type="checkbox" checked={false} disabled /><span>JSON Object（已禁用）</span></label><label><input type="checkbox" checked={form.supportsBase64Images} onChange={(event) => update("supportsBase64Images", event.target.checked)} /><span>Base64 图像</span></label><label><input type="checkbox" checked={form.enabled} onChange={(event) => update("enabled", event.target.checked)} /><span>启用此配置</span></label></div></div></div></details></section>
    <ReviewServiceSettings form={form} current={current} update={update} />
    {testResult && <div className={`desktop-model-test-result ${testResult.type}`} role="status">{testResult.type === "ok" ? <Check size={15} /> : <AlertTriangle size={15} />}<span>{testResult.text}</span></div>}
    <div className="desktop-form-actions desktop-model-actions desktop-model-action-bar"><div className="desktop-model-test-copy"><strong>连接测试</strong><span>测试前请先保存配置；可分别测试基础文本调用、多模态视觉连接与独立审验服务。</span></div><button className="desktop-secondary-action" disabled={!canTest || saving || Boolean(testing)} onClick={() => void test("text")}>{testing === "text" ? <LoaderCircle className="spin" size={14} /> : <Code2 size={14} />}测试文本</button><button className="desktop-secondary-action" disabled={!canTest || saving || Boolean(testing)} onClick={() => void test("vision")}>{testing === "vision" ? <LoaderCircle className="spin" size={14} /> : <Wifi size={14} />}测试连接（多模态）</button><button className="desktop-secondary-action" disabled={!canTestReview || saving || Boolean(testing)} onClick={() => void test("review")}>{testing === "review" ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}测试审验模型</button><button className="desktop-save-button" disabled={saving || Boolean(testing)} onClick={() => void save()}>{saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}保存并全局应用</button>{message && <span className="desktop-model-action-message">{message}</span>}</div>
  </div>;
}

function BrowserDebugPage({ browser }: { browser: EmbeddedBrowserState }) {
  const [inspection, setInspection] = useState<TargetPageInspection | null>(null);
  const [score, setScore] = useState("");
  const [pending, setPending] = useState<"inspect" | PluginDiagnosticAction | null>(null);
  const [records, setRecords] = useState<Array<{ id: string; ok: boolean; title: string; message: string; detail?: string }>>([]);
  const host = getHost();
  const diagnosticsAvailable = typeof host?.runPluginDiagnostic === "function";
  const independentNavigation = browser.plugin.adapterId !== "ruiya-grading";
  useEffect(() => {
    setInspection(null);
  }, [browser.url]);
  useEffect(() => {
    if (!inspection || inspection.pageKey === undefined) return;
    if (browser.plugin.pageKey === undefined || inspection.pageKey === browser.plugin.pageKey) return;
    setInspection(null);
  }, [browser.plugin.pageKey, inspection]);
  const appendRecord = (record: Omit<(typeof records)[number], "id">) => {
    setRecords((current) => [{ ...record, id: `${Date.now()}-${Math.random()}` }, ...current].slice(0, 8));
  };
  const inspect = async (recordResult = true) => {
    if (!host) return;
    setPending("inspect");
    try {
      const result = await host.inspectTargetPage();
      setInspection(result);
      if (recordResult) appendRecord({
        ok: result.ok,
        title: "页面检测",
        message: result.ok ? `已识别 ${result.scoreFields.length} 个最终总分框` : result.issues.join("；") || "页面检查未通过",
        detail: result.pageKey
      });
    } catch (error) {
      if (recordResult) appendRecord({ ok: false, title: "页面检测", message: error instanceof Error ? error.message : "页面检测失败" });
    } finally {
      setPending(null);
    }
  };
  const runDiagnostic = async (action: PluginDiagnosticAction) => {
    if (!host?.runPluginDiagnostic) return;
    const numericScore = score.trim() === "" ? undefined : Number(score);
    if (action === "write-score" && !Number.isFinite(numericScore)) {
      appendRecord({ ok: false, title: "写入测试分数", message: "请输入有效的测试分数" });
      return;
    }
    setPending(action);
    const titles: Record<PluginDiagnosticAction, string> = {
      "extract-image": "提取学生图像",
      "previous-page": "进入上一份",
      "next-page": "进入下一份",
      "write-score": "写入测试分数",
      "clear-score": "清空总分框",
      "mark-excellent": "测试“优”控件"
    };
    try {
      const result: PluginDiagnosticResult = await host.runPluginDiagnostic({ action, score: numericScore });
      appendRecord({
        ok: true,
        title: titles[action],
        message: result.message,
        detail: result.savedImage?.path || result.pageKey || (result.fieldId ? `${result.fieldId}${result.score === undefined ? "" : ` = ${result.score}`}` : undefined)
      });
      if (action === "previous-page" || action === "next-page") await inspect(false);
    } catch (error) {
      appendRecord({ ok: false, title: titles[action], message: error instanceof Error ? error.message : "插件行为测试失败" });
    } finally {
      setPending(null);
    }
  };
  const busy = pending !== null;
  const inspectionMatchesCurrentPage = browser.plugin.phase === "ready"
    && inspection?.pageKey !== undefined
    && inspection.pageKey === browser.plugin.pageKey;
  const capabilities = inspectionMatchesCurrentPage && inspection ? inspection.capabilities : browser.plugin.capabilities;
  const diagnosticsReady = browser.plugin.phase === "ready" && hasCompletePluginCapabilities(capabilities);
  const singleDiagnosticScore = !inspectionMatchesCurrentPage || !inspection || inspection.scoreFields.length <= 1;
  return <div className="desktop-debug-browser-page"><BrowserToolbar browser={browser} /><div className="desktop-debug-browser-layout"><aside className="desktop-browser-diagnostics">
    <div className="desktop-browser-facts"><div><span>页面标题</span><strong>{browser.title || "--"}</strong></div><div><span>连接安全</span><strong>{browser.security}</strong></div><div><span>加载状态</span><strong>{browser.crashed ? "渲染进程异常" : browser.isLoading ? "正在加载" : "加载完成"}</strong></div><div><span>浏览器引擎</span><strong>Electron {host?.version || "--"}</strong></div><div><span>插件适配器</span><strong>{browser.plugin.adapterId}</strong></div><div><span>页面线索（非学生 ID）</span><strong title="由答卷图像地址和当前题目文字生成，只用于判断网页是否切换">{inspection?.pageKey || browser.plugin.pageKey || "--"}</strong></div></div>
    <p className="desktop-browser-fingerprint-note"><AlertTriangle size={13} /><span><b>site:xxxxxxxx</b> 是网页切换线索，不代表学生身份。提取答卷后系统会改用图像内容的 SHA-256 校验，作为真正的答卷唯一标识。</span></p>
    <section className="desktop-plugin-test-panel">
      <div className="desktop-plugin-test-heading"><div><span>插件行为测试</span><strong>{inspection?.questionLabel || "当前答卷"}</strong></div><button title="重新检测当前页面" disabled={busy} onClick={() => void inspect()}>{pending === "inspect" ? <LoaderCircle className="spin" size={15} /> : <ListChecks size={15} />}</button></div>
      {!diagnosticsAvailable && <p className="desktop-plugin-test-notice"><AlertTriangle size={14} />主程序组件尚未载入本次更新，重启工作台后可执行下列动作。</p>}
      <div className="desktop-plugin-test-actions">
        <button disabled={busy || !diagnosticsAvailable || !diagnosticsReady} onClick={() => void runDiagnostic("extract-image")}><ImageDown size={15} />提取并保存图像</button>
        <button title="尝试调用并勾选网页上的“优”控件（存疑卷标记）" disabled={busy || !diagnosticsAvailable || !diagnosticsReady} onClick={() => void runDiagnostic("mark-excellent")}><Star size={15} />测试“优”控件</button>
        <div className="desktop-plugin-page-actions"><button title={independentNavigation ? "测试独立翻页控件" : "当前站点提交后自动装载下一份，不支持独立翻页"} disabled={busy || !diagnosticsAvailable || !diagnosticsReady || !independentNavigation} onClick={() => void runDiagnostic("previous-page")}><ArrowLeft size={15} />上一份</button><button title={independentNavigation ? "测试独立翻页控件" : "当前站点提交后自动装载下一份，不支持独立翻页"} disabled={busy || !diagnosticsAvailable || !diagnosticsReady || !independentNavigation} onClick={() => void runDiagnostic("next-page")}>下一份<ArrowRight size={15} /></button></div>
      </div>
      <div className="desktop-plugin-score-test"><label><span>测试总分{inspection?.fullScore !== undefined ? `（满分 ${inspection.fullScore}）` : ""}</span><input type="number" min={0} max={inspection?.fullScore} step="0.5" value={score} onChange={(event) => setScore(event.target.value)} placeholder="输入分数" /></label><div><button disabled={busy || !diagnosticsAvailable || !diagnosticsReady || !singleDiagnosticScore || !score.trim()} onClick={() => void runDiagnostic("write-score")}>写入</button><button title="清空网页最终总分框" disabled={busy || !diagnosticsAvailable || !diagnosticsReady || !singleDiagnosticScore} onClick={() => void runDiagnostic("clear-score")}><XCircle size={14} /></button></div><small>{singleDiagnosticScore ? "只修改最终总分框，不点击提交。" : "当前是多评页面，诊断写分需在安全试运行中按小问结果验证，不使用单一总分。"}</small></div>
      <div className="desktop-plugin-test-log"><span>最近操作</span>{records.length ? records.map((record) => <article className={record.ok ? "ok" : "failed"} key={record.id}><div>{record.ok ? <Check size={13} /> : <XCircle size={13} />}<strong>{record.title}</strong></div><p>{record.message}</p>{record.detail && <code>{record.detail}</code>}</article>) : <p className="empty">尚未执行插件行为测试</p>}</div>
    </section>
    <p className="desktop-browser-session-note">目标站点使用独立持久化会话；诊断图像保存到项目的 <code>tmp/plugin-diagnostics</code> 目录。</p>
  </aside><BrowserSurface /></div></div>;
}

function PluginsDebugPage({ browser }: { browser: EmbeddedBrowserState }) {
  const capabilities = browser.plugin.capabilities;
  const isZhixue = browser.plugin.adapterId === "zhixue-grading";
  const isRuiya = browser.plugin.adapterId === "ruiya-grading";
  const descriptor = getSourceAdapterDescriptor(browser.plugin.adapterId);
  const specialized = isZhixue || isRuiya;
  const imageSelector = isZhixue ? "#topicImgContent 原始作答图" : isRuiya ? "#imageFullScreen（未正式验收）" : "[data-grading-answer-image] / img / canvas";
  const scoreSelector = isZhixue ? "可见总分/满分输入框（只写最终总分）" : isRuiya ? "#panelKey .ipt_score（未正式验收）" : "[data-grading-score]";
  const submitSelector = isZhixue ? "#bnt_save" : isRuiya ? "#submitMark（未正式验收）" : "[data-grading-submit]";
  const nextSelector = isZhixue ? "a[title='下一份']" : isRuiya ? "未正式验收" : "[data-grading-next]";
  const skipSelector = specialized ? "不支持（批完当前份前无法进入下一份）" : "未批完可翻页即支持";
  const nextLabel = isRuiya ? "提交后续接（实验）" : "下一份按钮";
  const [pending, setPending] = useState(false);
  const preflight = async () => { setPending(true); try { await getHost()?.controlPipeline("preflight"); } finally { window.setTimeout(() => setPending(false), 300); } };
  const allRegistryAdapters = [...OFFICIAL_SOURCE_ADAPTERS, ...EXPERIMENTAL_AND_TEST_ADAPTERS, ...PLANNED_FUTURE_SOURCES];
  return <div className="desktop-page-body desktop-plugin-debug">
    <section className="desktop-section"><div className="desktop-section-heading"><div><span>当前适配器</span><h2>{browser.plugin.adapterName}（{descriptor.badgeLabel}）</h2></div><span className={browser.plugin.connected ? "desktop-status-label locked" : "desktop-status-label warning"}>{browser.plugin.connected ? <Plug size={13} /> : <Unplug size={13} />}{phaseLabel(browser.plugin.phase)}</span></div><div className="desktop-plugin-meta"><div><span>ID</span><strong>{browser.plugin.adapterId}</strong></div><div><span>版本</span><strong>{browser.plugin.adapterVersion}</strong></div><div><span>页面线索</span><strong title="非学生 ID，仅用于判断阅卷页面是否切换">{browser.plugin.pageKey || "未识别"}</strong></div><div><span>更新时间</span><strong>{formatTime(browser.plugin.updatedAt)}</strong></div></div><div className="desktop-form-actions"><button className="desktop-save-button" disabled={pending} onClick={() => void preflight()}>{pending ? <LoaderCircle className="spin" size={15} /> : <ListChecks size={15} />}重新执行页面检查</button><button className="desktop-secondary-action" onClick={() => void getHost()?.runBrowserAction("reload_plugin")}><RotateCcw size={14} />重载插件</button></div></section>
    <section className="desktop-section"><div className="desktop-section-heading"><div><span>DOM 能力</span><h2>自动化控件检查</h2></div></div><div className="desktop-capability-grid"><Capability label="答卷原始图像" value={capabilities.answerImage} selector={imageSelector} /><Capability label="最终总分输入框" value={capabilities.scoreInput} selector={scoreSelector} /><Capability label="提交按钮" value={capabilities.submit} selector={submitSelector} /><Capability label={nextLabel} value={capabilities.next} selector={nextSelector} /><Capability label="跳过当前答卷" value={capabilities.skip} selector={skipSelector} />{isZhixue && <Capability label="“优”存疑标记控件" value={Boolean(capabilities.markExcellent)} selector="智学网工具栏 [★ 优] 控件（存疑卷自动勾选）" />}</div></section>
    <section className="desktop-section"><div className="desktop-section-heading"><div><span>支持级别与可扩展源</span><h2>来源与输出适配器注册表</h2><p className="desktop-section-description">当前仅「智学网个人阅卷」经过完整实测与正式支持；其余实验适配器与未来规划来源均明确标注能力边界。</p></div></div><div className="desktop-adapter-list">{allRegistryAdapters.map((item, idx) => <div key={item.id}><span>{String(idx + 1).padStart(2, "0")}</span><div><strong>{item.id} · {item.name}</strong><p>{item.summary}</p></div><b>{item.badgeLabel}</b></div>)}</div></section>
  </div>;
}

function Capability({ label, value, selector }: { label: string; value: boolean; selector: string }) {
  return <article className={value ? "ok" : "failed"}>{value ? <Check size={17} /> : <XCircle size={17} />}<div><strong>{label}</strong><code>{selector}</code></div><span>{value ? "已找到" : "缺失"}</span></article>;
}

function SettingsPage({ preferences, onPreferencesChange }: { preferences: DesktopPreferences; onPreferencesChange: (patch: Partial<DesktopPreferences>) => void }) {
  const [settingsTab, setSettingsTab] = useState<"all" | "workspace" | "appearance" | "notifications">("all");
  const [startUrl, setStartUrl] = useState(() => readStartUrl(localStorage));
  const [saved, setSaved] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openMessage, setOpenMessage] = useState("");
  const [testNoticeMessage, setTestNoticeMessage] = useState("");
  const save = () => {
    saveStartUrl(localStorage, startUrl);
    setSaved(true);
    setOpenMessage("已保存启动地址");
    window.setTimeout(() => setSaved(false), 1800);
  };
  const handleSelectPreset = (presetId: StartUrlPresetId) => {
    const preset = OFFICIAL_START_URL_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    setStartUrl(preset.url);
    saveStartUrl(localStorage, preset.url);
    setSaved(true);
    setOpenMessage(`已切换为${preset.name}正式平台地址并保存`);
    window.setTimeout(() => setSaved(false), 1800);
  };
  const activePreset = detectStartUrlPreset(startUrl);
  const openNow = async () => {
    const host = getHost();
    if (!host) { setOpenMessage("当前环境不支持打开网页（仅桌面工作台可用）"); return; }
    setOpening(true); setOpenMessage("");
    try {
      await host.navigateBrowser(startUrl);
      // 打开阅卷网站后自动进入“当前批改”页。
      pushRoute("/jobs/current?electron=1");
    } catch (error) {
      setOpenMessage(error instanceof Error ? `打开失败：${error.message}` : "打开失败，请检查地址或网络");
    } finally {
      setOpening(false);
    }
  };
  const fontOptions: Array<{ value: DesktopFontSize; label: string; description: string }> = [
    { value: "compact", label: "紧凑", description: "适合较小窗口" },
    { value: "comfortable", label: "舒适", description: "推荐的默认大小" },
    { value: "large", label: "大号", description: "更易阅读" }
  ];
  const fontFamilyOptions: Array<{ value: UiFontFamily; label: string; description: string; preview: string }> = [
    { value: "system", label: "Windows 系统", description: "Segoe UI + 微软雅黑 UI", preview: "衡准 · Segoe UI" },
    { value: "inter", label: "Inter", description: "现代、清晰的中性无衬线", preview: "衡准 · Inter" },
    { value: "noto-sans-sc", label: "复合光学排版", description: "Segoe UI Variable × Noto Sans SC", preview: "衡准 · 28.5/30" },
    { value: "source-han-sans", label: "思源黑体", description: "中文笔画稳定、信息密度高", preview: "衡准 · 思源黑体" },
    { value: "microsoft-yahei", label: "微软雅黑 UI", description: "Windows 中文界面风格", preview: "衡准 · 微软雅黑" }
  ];
  const monoFontOptions: Array<{ value: UiMonoFontFamily; label: string; description: string }> = [
    { value: "cascadia", label: "Cascadia", description: "Windows 现代等宽字体" },
    { value: "consolas", label: "Consolas", description: "经典、紧凑的代码字体" },
    { value: "system", label: "系统等宽", description: "跟随操作系统的等宽字体" }
  ];
  const fontWeightOptions: Array<{ value: DesktopFontWeight; label: string }> = [
    { value: 400, label: "常规 400" },
    { value: 500, label: "中等 500" },
    { value: 600, label: "半粗 600" },
    { value: 700, label: "粗体 700" }
  ];
  const accentOptions: Array<{ value: PluginAccent; label: string; color: string }> = [
    { value: "blue", label: "蓝宝石", color: "#3b5bdb" },
    { value: "teal", label: "翡翠绿", color: "#0ca678" },
    { value: "green", label: "松石绿", color: "#12b886" },
    { value: "graphite", label: "钛晶灰", color: "#334155" }
  ];
  const materialOptions: Array<{ value: WindowMaterial; label: string; description: string }> = [
    { value: "solid", label: "纯色", description: "稳定、低占用的纯色回退" },
    { value: "mica", label: "Mica", description: "Windows 11 推荐材质" },
    { value: "acrylic", label: "Acrylic", description: "更通透的局部玻璃层" }
  ];
  const motionOptions: Array<{ value: MotionIntensity; label: string; description: string }> = [
    { value: "off", label: "关闭", description: "只保留必要的短淡入" },
    { value: "comfortable", label: "舒适", description: "适合长时间阅卷" },
    { value: "lively", label: "绚丽", description: "加强关键状态反馈" }
  ];
  const showWorkspace = settingsTab === "all" || settingsTab === "workspace";
  const showAppearance = settingsTab === "all" || settingsTab === "appearance";
  const showNotifications = settingsTab === "all" || settingsTab === "notifications";
  return <div className="desktop-page-body desktop-settings-page">
    <div className="desktop-settings-toolbar">
      <div className="desktop-settings-tabs" role="tablist" aria-label="应用设置分类">
        <button type="button" role="tab" aria-selected={settingsTab === "all"} className={settingsTab === "all" ? "active" : ""} onClick={() => setSettingsTab("all")}>全部设置</button>
        <button type="button" role="tab" aria-selected={settingsTab === "workspace"} className={settingsTab === "workspace" ? "active" : ""} onClick={() => setSettingsTab("workspace")}>工作区与安全</button>
        <button type="button" role="tab" aria-selected={settingsTab === "appearance"} className={settingsTab === "appearance" ? "active" : ""} onClick={() => setSettingsTab("appearance")}>轻奢外观与字体</button>
        <button type="button" role="tab" aria-selected={settingsTab === "notifications"} className={settingsTab === "notifications" ? "active" : ""} onClick={() => setSettingsTab("notifications")}>通知与声音</button>
      </div>
    </div>
    {showWorkspace && <section className="desktop-section"><div className="desktop-section-heading"><div><span>工作区</span><h2>启动与任务信息</h2></div><span className="desktop-status-label locked">核心运行</span></div>
      <label className="desktop-setting-switch"><div><strong>显示实时任务消息</strong><span>在当前批改页面顶部展示最近四条流水线状态。</span></div><input type="checkbox" checked={preferences.showLiveMessages} onChange={(event) => onPreferencesChange({ showLiveMessages: event.target.checked })} /><i /></label>
      <label className="desktop-setting-switch"><div><strong>启动时打开默认阅卷网站</strong><span>关闭后保留嵌入式浏览器当前状态，只有手动操作才会导航。</span></div><input type="checkbox" checked={preferences.autoOpenStartUrl} onChange={(event) => onPreferencesChange({ autoOpenStartUrl: event.target.checked })} /><i /></label>
      <div className="desktop-setting-block">
        <div className="desktop-setting-copy">
          <strong>正式支持平台预设</strong>
          <span>当前仅正式支持「智学网」阅卷流程；恢复默认预设后点击「立即打开」即可载入。</span>
        </div>
        <div className="desktop-segment-control" role="group" aria-label="正式支持平台预设">
          {OFFICIAL_START_URL_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={activePreset === preset.id ? "active" : ""}
              aria-pressed={activePreset === preset.id}
              onClick={() => handleSelectPreset(preset.id)}
            >
              {preset.name}（唯一正式支持）
            </button>
          ))}
        </div>
      </div>
      <div className="desktop-setting-block vertical">
        <div className="desktop-setting-copy">
          <strong>默认阅卷网站</strong>
          <span>用于主页按钮和启用自动打开时的启动地址，支持填入学校实际的智学网具体任务网址。</span>
        </div>
        <div className="desktop-form-grid">
          <label className="wide">
            <span>启动地址</span>
            <input value={startUrl} onChange={(event) => setStartUrl(event.target.value)} />
          </label>
        </div>
        <div className="desktop-form-actions">
          <button className="desktop-save-button" onClick={save}>
            {saved ? <Check size={15} /> : <Save size={15} />}
            {saved ? "已保存" : "保存地址"}
          </button>
          <button className="desktop-secondary-action" disabled={opening} onClick={() => void openNow()}>
            {opening ? <LoaderCircle className="spin" size={14} /> : <Globe2 size={14} />}
            {opening ? "正在打开" : "立即打开"}
          </button>
          {openMessage && <span className="desktop-setting-hint">{openMessage}</span>}
        </div>
        <div className="desktop-setting-hint">
          {activePreset === "zhixue" && "当前匹配：智学网唯一正式适配器（zhixue-grading）— 仅自动写入最终总分、可选标“优”并提交翻页；无法获取学生姓名，人工复核需在智学网原生页手动改分。"}
          {activePreset !== "zhixue" && "当前为自定义或非正式平台地址，系统未对该地址做正式阅卷流程验收。"}
        </div>
      </div>
    </section>}
    {showWorkspace && <section className="desktop-section"><div className="desktop-section-heading"><div><span>网页插件</span><h2>浮动控制器</h2></div><span className="desktop-status-label locked">跟随全局配色</span></div>
      <label className="desktop-setting-switch"><div><strong>在阅卷网页中显示插件</strong><span>隐藏后仍可从工作台控制批改流程。</span></div><input type="checkbox" checked={preferences.visible} onChange={(event) => onPreferencesChange({ visible: event.target.checked })} /><i /></label>
      <label className="desktop-setting-switch"><div><strong>插件默认折叠</strong><span>只保留标题栏，减少对答卷和评分区的遮挡。</span></div><input type="checkbox" checked={preferences.defaultCollapsed} onChange={(event) => onPreferencesChange({ defaultCollapsed: event.target.checked })} /><i /></label>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>插件位置</strong><span>固定在网页底部，选择避开目标阅卷网站操作区的一侧。</span></div><div className="desktop-segment-control" role="group" aria-label="网页插件位置"><button className={preferences.position === "bottom-left" ? "active" : ""} aria-pressed={preferences.position === "bottom-left"} onClick={() => onPreferencesChange({ position: "bottom-left" })}>左下角</button><button className={preferences.position === "bottom-right" ? "active" : ""} aria-pressed={preferences.position === "bottom-right"} onClick={() => onPreferencesChange({ position: "bottom-right" })}>右下角</button></div></div>
      <label className="desktop-setting-switch"><div><strong>开始批改前再次确认</strong><span>同时作用于工作台和网页插件，防止误触后提交真实分数。</span></div><input type="checkbox" checked={preferences.confirmBeforeStart} onChange={(event) => onPreferencesChange({ confirmBeforeStart: event.target.checked })} /><i /></label>
    </section>}
    {showAppearance && <section className="desktop-section"><div className="desktop-section-heading"><div><span>外观</span><h2>界面显示</h2></div><span className="desktop-status-label active">即时生效</span></div>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>强调色</strong><span>同步应用到工作台和目标阅卷页面内的阅卷插件。</span></div><div className="desktop-accent-picker" role="group" aria-label="界面强调色">{accentOptions.map((option) => <button key={option.value} className={preferences.accent === option.value ? "active" : ""} aria-pressed={preferences.accent === option.value} onClick={() => onPreferencesChange({ accent: option.value })}><i style={{ background: option.color }} /><span>{option.label}</span>{preferences.accent === option.value && <Check size={13} />}</button>)}</div></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>材质模式</strong><span>Windows 11 优先使用原生 Mica；不支持时自动保持不透明浅灰回退。</span></div><div className="desktop-font-size-picker prism-material-picker" role="group" aria-label="材质模式">{materialOptions.map((option) => <button key={option.value} className={preferences.materialMode === option.value ? "active" : ""} aria-pressed={preferences.materialMode === option.value} onClick={() => onPreferencesChange({ materialMode: option.value })}><strong>{option.label}</strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>动效强度</strong><span>动效集中在页面切换、状态变化和关键操作反馈，不改变控件尺寸。</span></div><div className="desktop-font-size-picker prism-motion-picker" role="group" aria-label="动效强度">{motionOptions.map((option) => <button key={option.value} className={preferences.motionIntensity === option.value ? "active" : ""} aria-pressed={preferences.motionIntensity === option.value} onClick={() => onPreferencesChange({ motionIntensity: option.value })}><strong>{option.label}</strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block prism-range-grid"><label><span>透明度</span><input type="range" min="50" max="100" step="1" value={preferences.surfaceOpacity} disabled={preferences.materialMode === "solid"} title={preferences.materialMode === "solid" ? "纯色模式下不启用透明效果" : undefined} style={{ "--prism-range-fill": `${((preferences.surfaceOpacity - 50) / 50) * 100}%` } as CSSProperties} onChange={(event) => onPreferencesChange({ surfaceOpacity: Number(event.target.value) })} /><output>{preferences.surfaceOpacity}%</output></label><label><span>模糊强度</span><input type="range" min="12" max="28" step="2" value={preferences.blurStrength} disabled={preferences.materialMode === "solid"} title={preferences.materialMode === "solid" ? "纯色模式下不启用模糊效果" : undefined} style={{ "--prism-range-fill": `${((preferences.blurStrength - 12) / 16) * 100}%` } as CSSProperties} onChange={(event) => onPreferencesChange({ blurStrength: Number(event.target.value) })} /><output>{preferences.blurStrength}px</output></label>{preferences.materialMode === "solid" ? <p className="desktop-setting-hint">当前为纯色模式，透明与模糊不生效；切换为 Mica 或 Acrylic 后启用。</p> : <p className="desktop-setting-hint">透明度与模糊作用于整个页面（侧栏、页头、内容卡片与表格），向下拖动可透出背景光斑。</p>}</div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>字体大小</strong><span>按屏幕尺寸和阅读习惯选择，不会缩放网页答卷。</span></div><div className="desktop-font-size-picker" role="group" aria-label="界面字体大小">{fontOptions.map((option) => <button key={option.value} className={preferences.fontSize === option.value ? "active" : ""} aria-pressed={preferences.fontSize === option.value} onClick={() => onPreferencesChange({ fontSize: option.value })}><strong>{option.label}</strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>字体族</strong><span>只使用本机已经安装的字体；未安装时会自动按字体栈回退，不会影响程序启动。</span></div><div className="desktop-font-family-picker" role="group" aria-label="界面字体族">{fontFamilyOptions.map((option) => <button key={option.value} className={preferences.fontFamily === option.value ? "active" : ""} aria-pressed={preferences.fontFamily === option.value} onClick={() => onPreferencesChange({ fontFamily: option.value })} style={{ fontFamily: fontFamilyStacks[option.value] }}><strong>{option.preview}</strong><span>{option.label} · {option.description}</span></button>)}</div></div>
      <div className="desktop-typography-grid">
        <label><span>正文粗细</span><select value={preferences.fontWeight} onChange={(event) => onPreferencesChange({ fontWeight: Number(event.target.value) as DesktopFontWeight })}>{fontWeightOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label><span>等宽字体</span><select value={preferences.monoFontFamily} onChange={(event) => onPreferencesChange({ monoFontFamily: event.target.value as UiMonoFontFamily })}>{monoFontOptions.map((option) => <option key={option.value} value={option.value}>{option.label} · {option.description}</option>)}</select></label>
        <label><span>细节缩放</span><input type="range" min="0.9" max="1.2" step="0.05" value={preferences.fontScale} onChange={(event) => onPreferencesChange({ fontScale: Number(event.target.value) })} /><output>{Math.round(preferences.fontScale * 100)}%</output></label>
        <label><span>正文行高</span><input type="range" min="1.3" max="1.9" step="0.05" value={preferences.lineHeight} onChange={(event) => onPreferencesChange({ lineHeight: Number(event.target.value) })} /><output>{preferences.lineHeight.toFixed(2)}</output></label>
        <label><span>字间距</span><input type="range" min="-0.02" max="0.06" step="0.01" value={preferences.letterSpacing} onChange={(event) => onPreferencesChange({ letterSpacing: Number(event.target.value) })} /><output>{preferences.letterSpacing > 0 ? "+" : ""}{preferences.letterSpacing.toFixed(2)}em</output></label>
      </div>
      <div className="desktop-font-preview" style={{ fontFamily: fontFamilyStacks[preferences.fontFamily], fontWeight: preferences.fontWeight, lineHeight: preferences.lineHeight, letterSpacing: `${preferences.letterSpacing}em` }}><div><span>字体实时预览</span><strong>衡准自动改卷工作台</strong><p>高中物理 · 评分标准 · Newton's second law: F = ma</p></div><code style={{ fontFamily: monoFontStacks[preferences.monoFontFamily] }}>score = 8 / 10</code></div>
      <div className="desktop-form-actions desktop-typography-actions"><button className="desktop-secondary-action" onClick={() => onPreferencesChange({ fontFamily: "noto-sans-sc", monoFontFamily: "cascadia", fontWeight: 400, fontScale: 1, lineHeight: 1.5, letterSpacing: 0 })}><RotateCcw size={14} />恢复字体默认</button><span className="desktop-setting-hint">字体设置会同时作用于工作台和网页中的衡准控制插件；答卷网页自身的字体不被修改。</span></div>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>界面密度</strong><span>控制页面留白和列表行高，字体大小保持不变。</span></div><div className="desktop-segment-control" role="group" aria-label="界面密度"><button className={preferences.density === "comfortable" ? "active" : ""} aria-pressed={preferences.density === "comfortable"} onClick={() => onPreferencesChange({ density: "comfortable" })}>舒适</button><button className={preferences.density === "compact" ? "active" : ""} aria-pressed={preferences.density === "compact"} onClick={() => onPreferencesChange({ density: "compact" })}>紧凑</button></div></div>
      <label className="desktop-setting-switch"><div><strong>减少界面动效</strong><span>关闭状态脉冲和非必要过渡，适合长时间阅卷；也会自动跟随 Windows 的减少动态效果设置。</span></div><input type="checkbox" checked={preferences.reduceMotion} onChange={(event) => onPreferencesChange({ reduceMotion: event.target.checked })} /><i /></label>
      <div className="prism-preview-card" data-material={preferences.materialMode} data-motion={preferences.motionIntensity}><div className="prism-preview-sheen" /><div><span>实时预览</span><strong>铂金光学检视台 · Prism Mica</strong><p>页面内容保持近乎不透明，导航与浮层保留适度材质层次。</p></div><div className="prism-preview-actions"><i /><i /><i /></div></div>
    </section>}
    {showNotifications && <section className="desktop-section"><div className="desktop-section-heading"><div><span>系统通知</span><h2>Windows 关键信息提示</h2></div><span className="desktop-status-label active">即时生效</span></div>
      <label className="desktop-setting-switch"><div><strong>启用 Windows 关键信息桌面通知</strong><span>在流水线需要人工复核、出现阻断暂停或整批完成等关键时刻，向 Windows 操作中心发送桌面通知横幅。</span></div><input type="checkbox" checked={preferences.windowsNotificationEnabled} onChange={(event) => onPreferencesChange({ windowsNotificationEnabled: event.target.checked })} /><i /></label>
      <label className="desktop-setting-switch"><div><strong>播放专属独特提示音</strong><span>使用晶透双重奏专属音频（而非 Windows 默认通用提示音），在后台静音或窗口最小化时清晰辨识。</span></div><input type="checkbox" checked={preferences.notificationSoundEnabled} onChange={(event) => onPreferencesChange({ notificationSoundEnabled: event.target.checked })} /><i /></label>
      <div className="desktop-setting-block vertical">
        <div className="desktop-setting-copy"><strong>提示音试听与通知测试</strong><span>测试当前音频设备输出是否正常，并在 Windows 屏幕右下角预览通知横幅。</span></div>
        <div className="desktop-form-actions">
          <button type="button" className="desktop-secondary-action" onClick={() => {
            playUniqueNotificationSound(true);
            setTestNoticeMessage("正在播放「晶透双重奏」专属提示音...");
            window.setTimeout(() => setTestNoticeMessage(""), 2500);
          }}><Volume2 size={14} />试听专属提示音</button>
          <button type="button" className="desktop-secondary-action" onClick={async () => {
            playUniqueNotificationSound(true);
            const host = getHost();
            if (host?.showNotification) {
              await host.showNotification({
                title: "衡准 · 通知与声音测试",
                body: "Windows 系统通知已成功就绪，当前专属提示音正常播放。",
                silent: true
              });
              setTestNoticeMessage("已发送测试通知，请查看 Windows 屏幕右下角通知横幅");
            } else if (typeof Notification !== "undefined") {
              if (Notification.permission === "granted") {
                new Notification("衡准 · 通知与声音测试", {
                  body: "Windows 系统通知已成功就绪，当前专属提示音正常播放。",
                  silent: true
                });
                setTestNoticeMessage("已发送系统测试通知");
              } else {
                const perm = await Notification.requestPermission();
                if (perm === "granted") {
                  new Notification("衡准 · 通知与声音测试", {
                    body: "Windows 系统通知已成功就绪，当前专属提示音正常播放。",
                    silent: true
                  });
                  setTestNoticeMessage("已授权并发送系统测试通知");
                } else {
                  setTestNoticeMessage("通知权限未被系统授予");
                }
              }
            } else {
              setTestNoticeMessage("当前系统环境未支持桌面通知 API");
            }
            window.setTimeout(() => setTestNoticeMessage(""), 3500);
          }}><Bell size={14} />发送测试通知</button>
          {testNoticeMessage && <span className="desktop-setting-hint">{testNoticeMessage}</span>}
        </div>
        <div className="desktop-setting-hint">仅在“答卷需存疑复核”、“流水线安全暂停/阻断”、“处理失败”以及“整批答卷批改完成”等关键节点发出提示，普通正常批改不打扰。</div>
      </div>
    </section>}
    {showWorkspace && <section className="desktop-section"><div className="desktop-section-heading"><div><span>异常策略</span><h2>流水线保护</h2></div></div><div className="desktop-policy-list"><div><span>提交前失败</span><strong>记录原因；连续 3 次失败后自动暂停</strong></div><div><span>写分或提交后失败</span><strong>停留在当前答卷，等待人工核对</strong></div><div><span>本地数据</span><strong>模板、历史、日志与模型配置保存在本机</strong></div><div><span>本地服务</span><strong>仅监听回环地址，并在启动时分配受保护端口</strong></div></div></section>}
    {showWorkspace && <section className="desktop-section"><div className="desktop-section-heading"><div><span>安全边界</span><h2>进程隔离</h2></div></div><div className="desktop-callout"><ShieldCheck size={17} /><div><strong>目标网页仅运行站点插件</strong><p>模型 URL、API Key、评分模板和历史数据均由本地主进程与 API 服务持有，不注入真实阅卷网站的 JavaScript 上下文。</p></div></div></section>}
  </div>;
}

function DesktopLoading({ label }: { label: string }) {
  return <div className="desktop-page-body"><div className="desktop-loading"><LoaderCircle className="spin" size={20} /><span>{label}</span></div></div>;
}

function DesktopPage({ route, browser, summary, template, preferences, diagOpen, onPreferencesChange, onBindTemplate }: {
  route: DesktopRoute;
  browser: EmbeddedBrowserState;
  summary: PipelineSummary;
  template: TemplateContext | null;
  preferences: DesktopPreferences;
  diagOpen: boolean;
  onPreferencesChange: (patch: Partial<DesktopPreferences>) => void;
  onBindTemplate: (templateId: string) => Promise<TemplateContext>;
}) {
  switch (route.id) {
    case "dashboard": return <ActiveJobPage browser={browser} summary={summary} template={template} preferences={preferences} diagOpen={diagOpen} />;
    case "jobs": return <ActiveJobPage browser={browser} summary={summary} template={template} preferences={preferences} diagOpen={diagOpen} />;
    case "job": return route.parameter === "new" ? <GuidedSetupPage browser={browser} /> : <ActiveJobPage browser={browser} summary={summary} template={template} preferences={preferences} diagOpen={diagOpen} />;
    case "templates": return <TemplatesPage template={template} onBindTemplate={onBindTemplate} />;
    case "template": return route.parameter === "new" ? <TemplateCreatePage /> : <TemplateDetailPage templateId={route.parameter} />;
    case "history": return <HistoryPage browser={browser} />;
    case "record": return <RecordPage recordId={route.parameter} />;
    case "logs": return <LogsPage />;
    case "models": return <ModelsPage />;
    case "browser-debug": return <BrowserDebugPage browser={browser} />;
    case "plugins-debug": return <PluginsDebugPage browser={browser} />;
    case "settings": return <SettingsPage preferences={preferences} onPreferencesChange={onPreferencesChange} />;
  }
}

export default function DesktopApp() {
  const [route, setRoute] = useState(() => parseDesktopRoute(window.location.pathname));
  const [preferences, setPreferences] = useState<DesktopPreferences>(readDesktopPreferences);
  const [diagOpen, setDiagOpen] = useState(false);
  const startupNavigationStarted = useRef(false);
  const systemReducedMotion = useSystemReducedMotion();
  const { browser, summary } = useElectronState();
  const { template, error: templateError, bind: bindTemplate } = useTemplateContext();
  useEffect(() => {
    if (startupNavigationStarted.current) return;
    startupNavigationStarted.current = true;
    const startUrl = readStartUrl(localStorage);
    const host = getHost();
    if (!preferences.autoOpenStartUrl || !host) return;
    void host.getBrowserState().then((state) => {
      const alreadyThere = state.url && state.url !== "about:blank" && state.url === startUrl;
      const navigate = alreadyThere ? Promise.resolve(state) : host.navigateBrowser(startUrl);
      return navigate.then(() => {
        // 打开默认阅卷网站后自动进入“当前批改”页。
        pushRoute("/jobs/current?electron=1");
      });
    });
  }, [preferences.autoOpenStartUrl]);
  useEffect(() => {
    const pluginPreferences: PluginUiPreferences = {
      accent: preferences.accent,
      visible: preferences.visible,
      defaultCollapsed: preferences.defaultCollapsed,
      position: preferences.position,
      confirmBeforeStart: preferences.confirmBeforeStart,
      material: preferences.materialMode,
      motionIntensity: preferences.motionIntensity,
      reduceMotion: preferences.reduceMotion || systemReducedMotion,
      fontFamily: preferences.fontFamily,
      monoFontFamily: preferences.monoFontFamily,
      fontWeight: preferences.fontWeight,
      fontScale: preferences.fontScale,
      lineHeight: preferences.lineHeight,
      letterSpacing: preferences.letterSpacing,
      windowsNotificationEnabled: preferences.windowsNotificationEnabled,
      notificationSoundEnabled: preferences.notificationSoundEnabled
    };
    void getHost()?.setPluginPreferences(pluginPreferences);
  }, [preferences.accent, preferences.visible, preferences.defaultCollapsed, preferences.position, preferences.confirmBeforeStart, preferences.materialMode, preferences.motionIntensity, preferences.reduceMotion, preferences.fontFamily, preferences.monoFontFamily, preferences.fontWeight, preferences.fontScale, preferences.lineHeight, preferences.letterSpacing, preferences.windowsNotificationEnabled, preferences.notificationSoundEnabled, systemReducedMotion]);
  useEffect(() => {
    document.documentElement.dataset.reduceMotion = preferences.reduceMotion || systemReducedMotion || preferences.motionIntensity === "off"
      ? "true"
      : "false";
    return () => {
      delete document.documentElement.dataset.reduceMotion;
    };
  }, [preferences.reduceMotion, preferences.motionIntensity, systemReducedMotion]);
  useEffect(() => {
    const host = getHost();
    if (!host) return;
    void host.setWindowMaterial(preferences.materialMode).catch(() => undefined);
  }, [preferences.materialMode]);
  useEffect(() => {
    const host = getHost();
    if (!host?.onPipelineEvent) return;
    const remove = host.onPipelineEvent((event) => {
      const critical = getCriticalNotificationDetails(event);
      if (!critical) return;
      if (preferences.notificationSoundEnabled) {
        playUniqueNotificationSound();
      }
      if (preferences.windowsNotificationEnabled) {
        void host.showNotification?.({
          title: critical.title,
          body: critical.body,
          silent: true
        });
      }
    });
    return remove;
  }, [preferences.windowsNotificationEnabled, preferences.notificationSoundEnabled]);
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      runRouteTransition(() => setRoute(parseDesktopRoute(window.location.pathname)), directionFromPopState(event));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  useEffect(() => {
    const main = document.querySelector(".desktop-main");
    if (main) main.scrollTop = 0;
  }, [route.id, route.parameter]);
  useEffect(() => {
    const handler = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.target || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = new URL(anchor.href, window.location.href);
      if (target.origin === window.location.origin && target.pathname.startsWith("/api/grading-artifacts/") && !anchor.hasAttribute("download")) {
        event.preventDefault();
        return;
      }
      if (target.origin !== window.location.origin || target.searchParams.get("electron") !== "1") return;
      event.preventDefault();
      pushRoute(`${target.pathname}?electron=1`);
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, []);
  const changePreferences = useCallback((patch: Partial<DesktopPreferences>) => {
    setPreferences((current) => {
      const next = { ...current, ...patch };
      localStorage.setItem("hengzhun.desktopPreferences", JSON.stringify(next));
      localStorage.setItem("hengzhun.desktopFontSize", next.fontSize);
      return next;
    });
  }, []);
  const workbenchPage = route.id === "dashboard" || route.id === "jobs" || (route.id === "job" && route.parameter !== "new");
  const browserPage = workbenchPage || route.id === "browser-debug";
  const motionFactor = preferences.motionIntensity === "off" ? 0 : preferences.motionIntensity === "lively" ? 0.85 : 1;
  const prismStyle = {
    "--prism-surface-opacity": String(preferences.surfaceOpacity / 100),
    "--prism-blur": `${preferences.blurStrength}px`,
    "--prism-motion-factor": String(motionFactor),
    "--desktop-font-family": fontFamilyStacks[preferences.fontFamily],
    "--desktop-mono-font-family": monoFontStacks[preferences.monoFontFamily],
    "--desktop-font-weight": String(preferences.fontWeight),
    "--desktop-font-scale": String(preferences.fontScale),
    "--desktop-line-height": String(preferences.lineHeight),
    "--desktop-letter-spacing": `${preferences.letterSpacing}em`
  } as CSSProperties;
  const [pendingReviewCount, setPendingReviewCount] = useState(0);
  useEffect(() => {
    let active = true;
    const refreshPending = async () => {
      try {
        const data = await api<{ records: Array<{ record: GradingHistoryRecord }> }>("/api/history-records?limit=200&summary=true");
        if (!active) return;
        setPendingReviewCount((data.records ?? []).filter((row) => isRecordPendingHumanReview(row.record)).length);
      } catch {
        // Ignore transient fetch failure for badge counter.
      }
    };
    void refreshPending();
    const onUpdated = () => { void refreshPending(); };
    window.addEventListener("hengzhun:history-updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("hengzhun:history-updated", onUpdated);
    };
  }, [summary.processed]);

  const reduceMotion = preferences.reduceMotion || systemReducedMotion || preferences.motionIntensity === "off";
  return <div className={browserPage ? "desktop-shell browser-active" : "desktop-shell"} data-font-size={preferences.fontSize} data-density={preferences.density} data-accent={preferences.accent} data-material={preferences.materialMode} data-motion={preferences.motionIntensity} data-reduce-motion={reduceMotion ? "true" : "false"} style={prismStyle}>
    <DesktopTopChrome route={route} browser={browser} pendingReviewCount={pendingReviewCount} diagOpen={diagOpen} onDiagOpenChange={setDiagOpen} />
    <main className="desktop-main">
      {!workbenchPage && <PageHeader route={route} browser={browser} />}
      {templateError && <div className="desktop-global-error"><AlertTriangle size={15} />评分模板读取失败：{templateError}</div>}
      <div className="desktop-route-stage">
        <DesktopPage route={route} browser={browser} summary={summary} template={template} preferences={preferences} diagOpen={diagOpen} onPreferencesChange={changePreferences} onBindTemplate={bindTemplate} />
      </div>
    </main>
    <DesktopTelemetryBar browser={browser} summary={summary} />
  </div>;
}
