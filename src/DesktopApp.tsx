import { isAnswerImageDecoded, prepareAnswerImage } from "./answerImage";
import { RecordDetailCache } from "./recordDetailCache";
import {
  evictCachedAuditDetail,
  evictCachedModelCalls,
  fetchHistoryOverview,
  fetchHistoryRevision,
  fetchRecordAuditDetail,
  fetchRecordDetailLight,
  fetchRecordModelCalls,
  getCachedAuditDetail,
  getCachedHistoryList,
  getCachedHistoryOverview,
  getCachedModelCalls,
  getHistoryNavigationOrder,
  getOrComputeHistoryDerived,
  getSharedRecordDetailCache,
  hasRecordHeavyAudit,
  invalidateHistoryServiceCaches,
  isCachedOcrReplayAvailable,
  loadHistoryListIfChanged,
  mergeAuditDetailIntoRecord,
  patchCachedHistoryRecord,
  prefetchAdjacentRecordDetails,
  prefetchRecordDetail,
  primeSharedRecordDetail,
  refreshSingleHistoryRecord,
  refreshTemplateHistoryRecords,
  resolveRecordArtifactCount,
  resolveTemplateRecordCount,
  setHistoryNavigationOrder,
  subscribeSharedRecordDetail,
  type GradingRecordAuditDetailPayload,
  type HistoryUpdatedEventDetail
} from "./historyRecordsService";
import { useVirtualHistoryList } from "./useVirtualHistoryList";
import { nextPendingReview, summarizeTeacherRecords, teacherRecordStatus } from "./teacherWorkspace";
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  AlertOctagon, AlertTriangle, ArrowLeft, ArrowRight, BarChart3, Bell, BookOpenCheck, Bot,
  Camera, Check, ChevronDown, ChevronLeft, ChevronRight, CirclePause, CirclePlay,
  Code2, Command, Compass, Eye, FileCheck2, FileClock, FileText, Globe2, History, Home, ImageDown, ImagePlus,
  LayoutDashboard, Link2, ListChecks, LoaderCircle, Lock, Monitor, Moon, PanelLeftClose, PanelLeftOpen,
  Plug, Plus, RefreshCw, RotateCcw, Save, Search, Settings, ShieldCheck, SkipForward,
  SlidersHorizontal, Sparkles, Square, Star, Sun, TerminalSquare, Trash2, Unplug, Upload, Volume2, Wifi, X, XCircle
} from "lucide-react";
import {
  GlassControl,
  GlassNavBar,
  GlassPopover,
  GlassProvider,
  GlassSheet,
  GlassSurface,
  GlassToolbar,
  ScrollEdgeVeil,
  getScrollMaskStyle,
  useGlassContext,
  useScrollEdgeState,
  type GlassThemeMode,
  type PopoverRect
} from "./design-system";
import { DesktopCommandPalette } from "./DesktopCommandPalette";
import type {
  BrowserAction, EmbeddedBrowserState, ElectronHostBridge, PipelineControl,
  ModelConnectionTestResult, ModelSetupStatus, PipelineDryRunResult,
  PipelineEvent, PipelineQuestionAlignment, PipelineScoreAlignment, PluginDiagnosticAction, PluginDiagnosticResult,
  PluginAccent, PluginPhase, PluginPosition, PluginUiPreferences, TargetPageInspection,
  UiFontFamily, UiMonoFontFamily
} from "../shared/electron";
import type { MotionIntensity, WindowMaterial } from "../shared/electron";
import { EMPTY_PLUGIN_STATUS } from "../shared/electron";
import {
  resolveCommercialUiCapabilities,
  resolveEffectiveDesktopRoute,
  resolveProductMode,
  type ResolvedProductMode
} from "../shared/productMode";
import { buildPipelineScoreAlignment, parseQuestionNumber, verifyQuestionAlignment } from "../shared/pipelineSetup";
import { composeCanonicalRubricTitle, isCanonicalRubricTitle, isPlaceholderMaterialText, parseLooseQuestionNumber } from "../shared/rubricTitle";
import { MAX_IMAGE_BYTES, MAX_RUBRIC_MATERIAL_IMAGES, pluginFontStacks, pluginMonoFontStacks, teacherUiTokens } from "../shared/uiConstants";
import {
  DEFAULT_MODEL_TIMEOUT_MS, DEFAULT_QUESTION_TYPE,
  DEFAULT_REVIEW_REASONING_EFFORT, DEFAULT_TEACHER_REASONING_EFFORT, DEFAULT_UNREADABLE_REVIEW_THRESHOLD,
  GRADING_PARADIGMS, PAPER_STYLES,
  isTerminalModelStreamPhase
} from "../shared/types";
import type {
  ExtractedQuestionFigure, FinalAnswerPrecisionPolicy, FinalAnswerRule, FinalAnswerSignPolicy,
  GradingArtifact, GradingHistoryRecord, GradingParadigm, GradingResult, GradingTemplateDetail, GradingTemplateSummary,
  LiveModelStreamTelemetry, ModelConfigInput, ModelCallHistoryEntry,
  PaperBatchImportItemOverride, PaperBatchImportResult, PaperStyle, ParsedExamPaperQuestion, ParsedExamPaperResult,
  PublicModelConfig, QuestionType, Rubric,
  SavedAsset, StructuredRubricResult, SubjectId, SystemLogEntry, SystemLogSnapshot, SystemLogStreamEvent
} from "../shared/types";
import {
  HUMANITIES_SUBJECT_IDS,
  PAPER_STYLE_UI_META,
  PARADIGM_UI_META,
  STEM_SUBJECT_IDS,
  SUBJECT_UI_META,
  applyDefaultEssayBandsToRubric,
  filterTemplatesByCriteria,
  getParadigmUiMeta,
  getRecommendedPaperStyle,
  getRecommendedParadigm,
  getSupportedParadigmsForSubject,
  hasMissingEssayBandMatrix,
  shouldShowPaperStyleSelector,
  type ParadigmSelection,
  type SubjectSelection
} from "../shared/multiSubjectHelpers";
import {
  EssayBandMatrixMissingBanner,
  PaperStyleBadge,
  ParadigmBadge,
  SubjectBadge,
  SubjectParadigmSelector,
  SubquestionPolicyBar,
  SubquestionResultMultiSubjectMeta
} from "./MultiSubjectComponents";
import { api, subscribeAuthorizedSse, uploadDocument } from "./api";
import {
  formatRejectedClipboardHint,
  hasNativeClipboardFileReader,
  isSupportedDocumentFile,
  isSupportedImageFile,
  markPasteEventHandled,
  resolvePastedFiles,
  useWindowFilePaste
} from "./clipboardFiles";
import { importedMaterialImages, materialImageFromBase64 } from "./materialImages";
import emptyRecordsIllustration from "./assets/illustrations/empty-records.svg";
import emptyTemplatesIllustration from "./assets/illustrations/empty-templates.svg";
import reviewAllClearIllustration from "./assets/illustrations/review-all-clear.svg";
import { cleanPipelineError, getCriticalNotificationDetails, pipelineEventLabel, pipelineEventTone } from "../shared/pipelineEvents";
import { playUniqueNotificationSound } from "./notificationSound";
import { detectHighRiskDeductions } from "../shared/reviewSignals";
import { GradingArtifactList, GradingArtifactPreview, ResultDetail } from "./App";
import { ModelCallHistory } from "./logPresentation";
import { LogsObservatory } from "./LogsObservatory";
import { WorkbenchPageBoundary } from "./WorkbenchPageBoundary";
import { AmbientMonitorView } from "./AmbientMonitorView";
import { buildLogsObservatoryModel } from "./logsObservatoryModel";
import { MaterialFormulaPreview, MathText, RichFormulaText } from "./Formula";
import { buildReadableFallbackText, formulaWithUnit, prettifyInlinePhysicsLabel } from "./math";
import { ScorePointGuidance } from "./ScorePointGuidance";
import { directionFromPopState, pushRoute, replaceRoute, runRouteTransition } from "./navigation";
import {
  buildHistoryRouteWithFilters,
  buildRecordRouteWithHistoryFilters,
  formatHistoryScorePresetLabel,
  getTemplateParam,
  HISTORY_SORT_LABELS,
  compareHistoryDurations,
  formatHistoryDuration,
  hasActiveDrawerHistoryFilters,
  hasActiveHistoryFilters,
  hasHistoryFilterQueryParams,
  hasReviewPendingParam,
  hasSubFiltersBeyondTemplate,
  matchesHistoryScorePreset,
  parseHistoryFiltersFromSearch,
  patchHistoryFilters,
  readHistoryFilterState,
  resetHistoryFilters,
  stripReviewPendingFromSearch,
  writeHistoryFilterState,
  type HistoryFilterState,
  type HistoryScorePreset,
  type HistorySortOption,
  type HistoryStatusOption,
  type HistoryTimeOption
} from "./historyFilters";
import {
  buildHistoryTemplateCards,
  collectSupersededRecordIds,
  computeHistoryCompactStats,
  formatHistoryPct,
  humanizeTeacherPendingReason,
  selectDisplayedHistoryTemplateCards,
  type HistoryStatsInputRow
} from "./historyStats";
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
  OpticalEvidenceStage,
  cleanRecordDisplayTitle,
  formatSubquestionShortLabel,
  formatTeacherPointCode,
  humanReviewBadge,
  siteSubmissionBadge,
  stripRawFingerprintClue,
  type HistoryRecordDetailRow
} from "./HumanReviewPanel";
import { ModelCredentialsHub, type AutoSaveStatus } from "./ModelCredentialsHub";
import { prepareModelConfigSavePayload } from "./modelConfigAutoSave";
import { LearningAnalyticsPage } from "./LearningAnalyticsPage";
import { GradingFlowDemo } from "./GradingFlowDemo";
import {
  ComplianceStatusChip,
  ProductModeSettingsCard,
  StandaloneCommercialWorkbench
} from "./CommercialComplianceWorkbench";

type DesktopRoute = {
  id: "dashboard" | "jobs" | "job" | "templates" | "template" | "analytics" | "history" | "record" | "logs" | "ambient" | "models" | "browser-debug" | "plugins-debug" | "settings";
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
  source: "paste" | "upload" | "extracted";
};

function extractedFigureToMaterialImage(figure: ExtractedQuestionFigure): TemplateMaterialImage {
  return materialImageFromBase64({ ...figure, mimeType: figure.mimeType || "image/webp", fileName: figure.fileName || "题图.webp" }, figure.id);
}

function questionTypeLabel(questionType: QuestionType | undefined): string {
  return questionType === "small" ? "小题" : "大题";
}

function formatPrecisionPolicyTag(
  policy?: FinalAnswerPrecisionPolicy
): { label: string; tone: "amber" | "teal" | "neutral" } | null {
  if (!policy) return null;
  switch (policy) {
    case "strict_decimals":
      return { label: "严格小数位/尾零", tone: "amber" };
    case "strict_sigfigs":
      return { label: "严格有效数字", tone: "amber" };
    case "value_only":
      return { label: "仅核对数值", tone: "teal" };
    case "auto_from_context":
      return { label: "按题干语境判精度", tone: "neutral" };
  }
}

function formatSignPolicyTag(
  answer: Pick<FinalAnswerRule, "signPolicy" | "positiveDirection">
): { label: string; tone: "blue" | "teal" | "amber" } | null {
  const signPolicy: FinalAnswerSignPolicy | undefined = answer.signPolicy;
  if (!signPolicy || signPolicy === "unspecified") return null;
  switch (signPolicy) {
    case "magnitude_only":
      return { label: "只看大小", tone: "teal" };
    case "fixed_convention":
      return {
        label: answer.positiveDirection?.trim()
          ? `按正方向约定（${answer.positiveDirection.trim()}）`
          : "按正方向约定",
        tone: "blue"
      };
    case "direction_dependent":
      return { label: "正负随所设正方向", tone: "blue" };
    case "role_reversal":
      return { label: "施受对象反号等价", tone: "blue" };
    case "physically_signed":
      return { label: "严格区分正负号", tone: "amber" };
  }
}

function FinalAnswerRulesDisplay({
  finalAnswers,
  subject,
  compact = false
}: {
  finalAnswers: FinalAnswerRule[];
  subject?: SubjectId;
  compact?: boolean;
}) {
  if (!finalAnswers?.length) return null;
  return (
    <div className={`desktop-template-final-answers ${compact ? "compact" : ""}`}>
      <span className="final-answers-eyebrow">参考结果</span>
      <div className="final-answers-list">
        {finalAnswers.map((answer, index) => {
          const precisionTag = formatPrecisionPolicyTag(answer.precisionPolicy);
          const signTag = formatSignPolicyTag(answer);
          return (
            <div className="final-answer-rule-item" key={`${answer.expression}-${index}`}>
              <div className="final-answer-formula-surface">
                <MathText value={formulaWithUnit(answer.expression, answer.unit)} formulaByDefault subject={subject} />
              </div>
              {(precisionTag || signTag) && (
                <div className="final-answer-policy-group">
                  {precisionTag && (
                    <em className={`final-answer-policy-pill ${precisionTag.tone}`}>{precisionTag.label}</em>
                  )}
                  {signTag && (
                    <em className={`final-answer-policy-pill ${signTag.tone}`}>{signTag.label}</em>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const TRIAL_GRADING_BATCH_SIZE = 5;
type StartGradingMode = "trial_5" | "full_pipeline";

function StartGradingConfirmModal({
  open,
  submitting,
  isPaused,
  processedCount,
  template,
  onClose,
  onConfirm
}: {
  open: boolean;
  submitting: boolean;
  isPaused: boolean;
  processedCount: number;
  template?: TemplateContext | null;
  onClose: () => void;
  onConfirm: (mode: StartGradingMode) => void | Promise<void>;
}) {
  const defaultMode: StartGradingMode = isPaused || processedCount > 0 ? "full_pipeline" : "trial_5";
  const [mode, setMode] = useState<StartGradingMode>(defaultMode);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setMode(isPaused || processedCount > 0 ? "full_pipeline" : "trial_5");
    const timer = window.setTimeout(() => {
      dialogRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, isPaused, processedCount]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  if (!open || typeof document === "undefined") return null;

  const portalTarget = document.querySelector(".desktop-shell") ?? document.body;
  const rubricTitle = template?.rubric.title || template?.title || "当前已绑定评分标准";
  const totalScore = template?.rubric.totalScore;

  return createPortal(
    <GlassSheet
      open={open}
      onClose={submitting ? undefined : onClose}
      placement="center"
      scrim
      closeOnEscape={!submitting}
      closeOnScrimClick={!submitting}
      scrimClassName="pipeline-start-modal-backdrop"
      className="pipeline-start-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pipeline-start-modal-title"
      debugLabel="StartGradingConfirmModal"
    >
      <div ref={dialogRef} className="pipeline-start-modal-inner" tabIndex={-1}>
        <header className="pipeline-start-modal-head">
          <div>
            <span className="pipeline-start-modal-eyebrow">
              <ShieldCheck size={13} />
              真实写分确认
            </span>
            <h3 id="pipeline-start-modal-title">
              {isPaused ? "选择继续批改方式" : "选择开始批改方式"}
            </h3>
          </div>
          <GlassControl
            as="button"
            size="sm"
            compact
            className="pipeline-start-modal-close"
            aria-label="关闭弹窗"
            disabled={submitting}
            onClick={onClose}
          >
            <X size={16} />
          </GlassControl>
        </header>

        <div className="pipeline-start-modal-context">
          <div>
            <span>当前标准</span>
            <strong title={buildReadableFallbackText(rubricTitle)}><MathText value={rubricTitle} detectUnwrappedLatex /></strong>
          </div>
          {totalScore !== undefined && <b>满分 {totalScore} 分</b>}
        </div>

        <p className="pipeline-start-modal-notice">
          启动后将向阅卷网页写入并提交真实分数，请选择运行方式：
        </p>

        <div className="pipeline-start-mode-grid" role="radiogroup" aria-label="批改启动方式">
          <label className={`pipeline-start-mode-card ${mode === "trial_5" ? "selected" : ""}`}>
            <input
              type="radio"
              name="pipeline-start-mode"
              value="trial_5"
              checked={mode === "trial_5"}
              disabled={submitting}
              onChange={() => setMode("trial_5")}
            />
            <span className="pipeline-start-mode-radio" aria-hidden="true" />
            <div className="pipeline-start-mode-body">
              <div className="pipeline-start-mode-title">
                <strong>先试批改 {TRIAL_GRADING_BATCH_SIZE} 份</strong>
                {!isPaused && processedCount === 0 && (
                  <em className="pipeline-start-mode-badge">首轮推荐</em>
                )}
              </div>
              <small>
                连续批改前 {TRIAL_GRADING_BATCH_SIZE} 份答卷后自动暂停，方便抽查给分后再继续。
              </small>
            </div>
          </label>

          <label className={`pipeline-start-mode-card ${mode === "full_pipeline" ? "selected" : ""}`}>
            <input
              type="radio"
              name="pipeline-start-mode"
              value="full_pipeline"
              checked={mode === "full_pipeline"}
              disabled={submitting}
              onChange={() => setMode("full_pipeline")}
            />
            <span className="pipeline-start-mode-radio" aria-hidden="true" />
            <div className="pipeline-start-mode-body">
              <div className="pipeline-start-mode-title">
                <strong>直接开始流水线批改</strong>
              </div>
              <small>
                连续自动批改并提交本批次答卷，期间可随时手动暂停或停止。
              </small>
            </div>
          </label>
        </div>

        <footer className="pipeline-start-modal-foot">
          <button
            type="button"
            className="desktop-secondary-action"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="desktop-save-button pipeline-start-confirm-btn"
            disabled={submitting}
            onClick={() => void onConfirm(mode)}
          >
            {submitting ? <LoaderCircle className="spin" size={15} /> : <CirclePlay size={15} />}
            {mode === "trial_5" ? `确认试批改 ${TRIAL_GRADING_BATCH_SIZE} 份` : "直接开始流水线批改"}
          </button>
        </footer>
      </div>
    </GlassSheet>,
    portalTarget
  );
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
  themeMode: GlassThemeMode;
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
  themeMode: "light",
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
  defaultCollapsed: true,
  position: "bottom-right",
  confirmBeforeStart: true
};

function readDesktopPreferences(): DesktopPreferences {
  const legacyFontSize = localStorage.getItem("hengzhun.desktopFontSize");
  try {
    const saved = JSON.parse(localStorage.getItem("hengzhun.desktopPreferences") || "{}") as Partial<DesktopPreferences>;
    const themeModes: GlassThemeMode[] = ["light", "dark", "system"];
    const urlThemeParam = typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("theme")
      : null;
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
    const resolvedThemeMode: GlassThemeMode = themeModes.includes(urlThemeParam as GlassThemeMode)
      ? (urlThemeParam as GlassThemeMode)
      : themeModes.includes(saved.themeMode as GlassThemeMode)
      ? (saved.themeMode as GlassThemeMode)
      : "light";
    const normalized: DesktopPreferences = {
      ...defaultDesktopPreferences,
      ...saved,
      themeMode: resolvedThemeMode,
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
  analytics: { eyebrow: "批后教研", title: "学情与讲评台", description: "汇总全班问题处理共性薄弱环节、典型错例原卷投屏与当堂巩固变式讲义。" },
  history: { eyebrow: "自动阅卷", title: "批改记录", description: "查看自动批改结果，对照答卷检查判分依据。" },
  record: { eyebrow: "批改记录", title: "自动批改结果", description: "原始答卷与 AI 判分依据并列展示。" },
  logs: { eyebrow: "开发工具", title: "运行日志", description: "查看模型、评分、存储和网页自动化的详细过程。" },
  ambient: { eyebrow: "精密计量", title: "氛围工坊", description: "全屏实时物理光学审验与计量观测台。" },
  models: { eyebrow: "模型与凭据", title: "模型凭据与渠道调度", description: "统一导入管理多服务商 API 凭据，一键切换全局主凭据或按批改阶段自由混搭。" },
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
  gradingWorkflowVersion: "nextgen",
  largeQuestionWorkflow: "staged",
  stagedLayoutEngine: "model_native",
  smallQuestionBlindReviewEnabled: true,
  nextgenBlindPerceptionEnabled: true,
  teacherReasoningEffort: DEFAULT_TEACHER_REASONING_EFFORT,
  reviewReasoningEffort: DEFAULT_REVIEW_REASONING_EFFORT,
  supportsJsonSchema: true,
  supportsJsonObject: false,
  supportsBase64Images: true,
  enabled: true
};

function getHost() {
  const win = window as Window & { electronHost?: ElectronHostBridge; electronAPI?: ElectronHostBridge };
  return win.electronHost ?? win.electronAPI;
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
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map((value) => decodeURIComponent(value));
  } catch {
    return { id: "dashboard" };
  }
  if (!parts.length) return { id: "dashboard" };
  if (parts[0] === "jobs" && parts[1]) return { id: "job", parameter: parts[1] };
  if (parts[0] === "jobs") return { id: "jobs" };
  if (parts[0] === "templates" && parts[1]) return { id: "template", parameter: parts[1] };
  if (parts[0] === "templates") return { id: "templates" };
  if (parts[0] === "analytics" && parts[1]) return { id: "analytics", parameter: parts[1] };
  if (parts[0] === "analytics") return { id: "analytics" };
  if (parts[0] === "history" && parts[1]) return { id: "record", parameter: parts[1] };
  if (parts[0] === "history") return { id: "history" };
  if (parts[0] === "logs") return { id: "logs" };
  if (parts[0] === "ambient") return { id: "ambient" };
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
    case "analytics": return route.parameter ? `/analytics/${encodeURIComponent(route.parameter)}` : "/analytics";
    case "history": return "/history";
    case "record": return `/history/${encodeURIComponent(route.parameter || "")}`;
    case "logs": return "/logs";
    case "ambient": return "/ambient";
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

function appendPipelineEvent(previous: PipelineSummary, event: PipelineEvent): PipelineSummary {
  const nextEvents = [...previous.events, event].slice(-50);
  if (event.type === "pipeline_started") {
    return {
      processed: 0,
      reviewed: 0,
      skipped: 0,
      failures: 0,
      events: nextEvents
    };
  }
  const next: PipelineSummary = { ...previous, events: nextEvents };
  if (event.type === "page_completed") {
    next.processed += 1;
    if (event.requiresReview) next.reviewed += 1;
    next.lastScore = event.score;
    next.lastMaxScore = event.maxScore;
  }
  if (event.type === "page_skipped") next.skipped += 1;
  if (event.type === "page_failed") next.failures += 1;
  return next;
}

function reducePipelineEvents(events: PipelineEvent[]): PipelineSummary {
  return events.reduce<PipelineSummary>(
    (summary, event) => appendPipelineEvent(summary, event),
    { processed: 0, reviewed: 0, skipped: 0, failures: 0, events: [] }
  );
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
    const removePipeline = host.onPipelineEvent((event) => setSummary((previous) => appendPipelineEvent(previous, event)));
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
    <GlassControl
      as="a"
      active={active}
      tone={active ? "accent" : "default"}
      size="md"
      className={active ? "optical-top-tab active" : "optical-top-tab"}
      href={navigatePath(route)}
      aria-current={active ? "page" : undefined}
    >
      {icon}
      <span>{label}</span>
      {badge}
    </GlassControl>
  );
}

function DesktopTopChrome({
  route,
  browser,
  productMode,
  pendingReviewCount,
  diagOpen,
  onDiagOpenChange,
  floating,
  scrolled,
  themeMode,
  onToggleTheme,
  onOpenCommandPalette
}: {
  route: DesktopRoute;
  browser: EmbeddedBrowserState;
  productMode: ResolvedProductMode;
  pendingReviewCount: number;
  diagOpen: boolean;
  onDiagOpenChange: (next: boolean) => void;
  floating: boolean;
  scrolled: boolean;
  themeMode: GlassThemeMode;
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
}) {
  const { resolvedTheme } = useGlassContext();
  const diagTriggerRef = useRef<HTMLButtonElement>(null);
  const diagPopoverRef = useRef<HTMLDivElement>(null);
  const [diagAnchorRect, setDiagAnchorRect] = useState<PopoverRect | null>(null);
  const uiCapabilities = resolveCommercialUiCapabilities(productMode);
  const official = isOfficialAdapter(browser.plugin.adapterId);
  const isPipelineActive = Boolean(
    uiCapabilities.showExternalWebConnector
    && browser.plugin.connected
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
    const syncRect = () => {
      const rect = diagTriggerRef.current?.getBoundingClientRect();
      if (rect) {
        setDiagAnchorRect({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height
        });
      }
    };
    syncRect();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!diagTriggerRef.current?.contains(target) && !diagPopoverRef.current?.contains(target)) {
        onDiagOpenChange(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("resize", syncRect);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("resize", syncRect);
    };
  }, [diagOpen, onDiagOpenChange]);

  const portalTarget = typeof document !== "undefined"
    ? (document.querySelector(".desktop-shell") ?? document.body)
    : null;
  const wordmarkSrc = resolvedTheme === "dark"
    ? "/brand/hengzhun-wordmark-dark.svg"
    : "/brand/hengzhun-wordmark-light.svg";
  const themeTooltip = themeMode === "system"
    ? `当前主题：跟随系统（${resolvedTheme === "dark" ? "暗色" : "浅色"}），点击切换`
    : resolvedTheme === "dark"
    ? "当前主题：暗色 Obsidian Champagne，点击切回浅色"
    : "当前主题：浅色 Platinum Pearl，点击切换暗色";

  return (
    <GlassNavBar
      as="header"
      className="optical-top-chrome"
      position={floating ? "fixed" : "relative"}
      shape="capsule"
      refraction="optical"
      scrolled={scrolled}
      sheen
      debugLabel="DesktopTopChrome"
    >
      <a className="optical-brand" href="/?electron=1">
        <img src={wordmarkSrc} width={114} height={26} alt="衡准 · EquiGrade" />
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
          label="批改记录"
          badge={pendingReviewCount > 0 ? <em className="optical-tab-count">{pendingReviewCount}</em> : undefined}
        />
        <TopNavLink
          route={{ id: "analytics" }}
          active={route.id === "analytics"}
          icon={<BarChart3 size={14} />}
          label="学情讲评"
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
          label="设置"
        />
      </nav>

      <div className="optical-top-right">
        {uiCapabilities.showExternalWebConnector ? (
          <span className={`optical-adapter-chip ${browser.plugin.connected ? "official" : "idle"}`}>
            <span className={browser.plugin.connected ? "desktop-live-dot online" : "desktop-live-dot"} />
            <b>{browser.plugin.connected ? (official ? "智学网已连接" : "网页已连接") : "等待智学网页面"}</b>
          </span>
        ) : (
          <ComplianceStatusChip productMode={productMode} />
        )}

        {uiCapabilities.showExternalWebConnector && browser.plugin.questionLabel && !workbenchActive && route.id !== "ambient" && (
          <span className="optical-question-chip">
            {browser.plugin.questionLabel}
          </span>
        )}

        <GlassControl
          as="button"
          size="sm"
          compact
          className="optical-cmd-trigger"
          shortcut="Ctrl+K"
          title="打开快速命令与跳转面板 (Ctrl+K)"
          aria-label="打开快速命令面板"
          onClick={onOpenCommandPalette}
        >
          <Command size={13} />
          <span className="optical-cmd-label">命令</span>
        </GlassControl>

        <GlassControl
          as="button"
          size="sm"
          compact
          className="optical-theme-trigger"
          title={themeTooltip}
          aria-label={themeTooltip}
          onClick={onToggleTheme}
        >
          {resolvedTheme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </GlassControl>

        <GlassControl
          as="a"
          size="sm"
          active={route.id === "ambient"}
          tone={route.id === "ambient" ? "accent" : "default"}
          className={route.id === "ambient" ? "optical-ambient-trigger active" : "optical-ambient-trigger"}
          href={route.id === "ambient" ? "/logs?electron=1" : "/ambient?electron=1"}
          title={route.id === "ambient" ? "退出氛围工坊并返回运行日志" : "打开全屏氛围工坊（精密光学计量台）"}
        >
          <Compass size={14} />
          <span className="optical-ambient-label">{route.id === "ambient" ? "退出氛围工坊" : "氛围工坊"}</span>
        </GlassControl>

        <div className="optical-diag-menu">
          <button
            ref={diagTriggerRef}
            type="button"
            className={diagActive || diagOpen ? "lg-control optical-diag-trigger active" : "lg-control optical-diag-trigger"}
            data-lg-control="true"
            data-active={diagActive || diagOpen ? "true" : "false"}
            data-size="sm"
            onClick={() => onDiagOpenChange(!diagOpen)}
            aria-expanded={diagOpen}
          >
            <TerminalSquare size={14} />
            <span className="optical-diag-label">诊断与日志</span>
            <ChevronDown size={13} />
          </button>
          {diagOpen && portalTarget && createPortal(
            <div ref={diagPopoverRef}>
              <GlassPopover
                open={diagOpen}
                onClose={() => onDiagOpenChange(false)}
                anchorRect={diagAnchorRect}
                estimatedSize={{ width: 204, height: 176 }}
                placement="bottom-end"
                className="optical-diag-popover"
                role="menu"
                debugLabel="DiagPopover"
              >
                <GlassControl as="a" size="sm" className="optical-diag-item" href="/ambient?electron=1" role="menuitem"><Compass size={14} />氛围工坊（全屏仪表）</GlassControl>
                <GlassControl as="a" size="sm" className="optical-diag-item" href="/logs?electron=1" role="menuitem"><FileClock size={14} />运行日志</GlassControl>
                {uiCapabilities.showBrowserDebugRoutes && (
                  <GlassControl as="a" size="sm" className="optical-diag-item" href="/debug/browser?electron=1" role="menuitem"><Globe2 size={14} />浏览器诊断</GlassControl>
                )}
                {uiCapabilities.showPluginDebugRoutes && (
                  <GlassControl as="a" size="sm" className="optical-diag-item" href="/debug/plugins?electron=1" role="menuitem"><Plug size={14} />插件与能力矩阵</GlassControl>
                )}
              </GlassPopover>
            </div>,
            portalTarget
          )}
        </div>
      </div>
    </GlassNavBar>
  );
}

function DesktopTelemetryBar({
  browser,
  summary,
  productMode,
  floating,
  scrolled,
  onOpenCommandPalette
}: {
  browser: EmbeddedBrowserState;
  summary: PipelineSummary;
  productMode: ResolvedProductMode;
  floating: boolean;
  scrolled: boolean;
  onOpenCommandPalette: () => void;
}) {
  const uiCapabilities = resolveCommercialUiCapabilities(productMode);
  return (
    <GlassToolbar
      as="footer"
      edge={floating ? "bottom" : "floating"}
      shape="capsule"
      refraction="vibrancy"
      scrolled={scrolled}
      compact
      className="optical-telemetry-bar"
      aria-label="系统运行状态栏"
      debugLabel="DesktopTelemetryBar"
    >
      <div className="optical-telemetry-left">
        {uiCapabilities.isCommercialStandalone ? (
          <>
            <span className="optical-telemetry-pill">
              <i className="ok" />
              {productMode.displayName}
            </span>
            <span>{productMode.complianceBannerText}</span>
            <span>零第三方网页注入 · 零自动提交</span>
          </>
        ) : (
          <>
            <span className="optical-telemetry-pill">
              <i className={browser.plugin.connected ? "ok" : ""} />
              {browser.plugin.connected ? "阅卷页面已连接" : "未连接阅卷页面"}
            </span>
            <span>阶段：{phaseLabel(browser.plugin.phase)}</span>
            <span>本轮已批 <b>{summary.processed}</b></span>
            {summary.reviewed > 0 && <a className="teacher-exception-link" href="/history?electron=1&review=pending">待处理异常 <b>{summary.reviewed}</b></a>}
            <span>连续失败 <b>{browser.plugin.consecutiveFailures} / 3</b></span>
          </>
        )}
      </div>
      <div className="optical-telemetry-right">
        <GlassControl as="button" size="sm" compact className="optical-telemetry-action" onClick={onOpenCommandPalette}>快速跳转 Ctrl+K</GlassControl>
        <GlassControl as="a" size="sm" compact className="optical-telemetry-action" href="/ambient?electron=1">氛围工坊</GlassControl>
        <GlassControl as="a" size="sm" compact className="optical-telemetry-action" href="/logs?electron=1">运行日志</GlassControl>
      </div>
    </GlassToolbar>
  );
}

function PageHeader({ route }: { route: DesktopRoute; browser: EmbeddedBrowserState }) {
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
          <a className={route.id === "models" ? "active" : ""} href="/models?electron=1">模型服务</a>
          <a className={route.id === "settings" ? "active" : ""} href="/settings?electron=1">应用设置</a>
        </div>
      )}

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
  const [template, setTemplate] = useState<TemplateContext | null>();
  const [error, setError] = useState("");
  const reload = useCallback(() => {
    setError("");
    const host = getHost();
    const request = host?.getTemplateContext() ?? api<TemplateContext>("/api/pipeline/fixture");
    void request.then(setTemplate).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "模板读取失败"));
  }, []);
  const bind = useCallback(async (templateId: string) => {
    const host = getHost();
    if (!host) throw new Error("当前环境无法绑定真实批改任务");
    const [detail, browserState] = await Promise.all([
      api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(templateId)}?includeRecords=0`),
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
      rubricTitle: detail.rubric.title || detail.title,
      recognizedQuestionText: detail.rubric.recognizedQuestionText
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
  return { template: template ?? null, loading: template === undefined && !error, error, reload, bind, enterTest };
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
      <button title="返回阅卷首页" onClick={() => void action("home")}><Home size={16} /></button>
    </div>
    <form className="desktop-address" onSubmit={submit}>
      <span title={browser.security === "secure" ? "HTTPS 安全连接" : browser.security === "local" ? "本机网页" : "非安全连接"}>{browser.security === "secure" || browser.security === "local" ? <Lock size={13} /> : <AlertTriangle size={13} />}</span>
      <input aria-label="目标阅卷网站地址" value={address} onChange={(event) => { setAddress(event.target.value); setMessage(""); }} onKeyDown={handleAddressKeyDown} spellCheck={false} enterKeyHint="go" />
    </form>
    {!compact && <span className={browser.plugin.connected ? "desktop-plugin-pill online" : "desktop-plugin-pill"}>{browser.plugin.connected ? <Plug size={13} /> : <Unplug size={13} />}{getSourceAdapterDescriptor(browser.plugin.adapterId).name}</span>}
    {!compact && <div className="desktop-browser-tools">
      <button title="保存网页截图" onClick={() => void action("capture_screenshot")}><Camera size={16} /></button>
      <button title="打开目标网页开发者工具" onClick={() => void action("open_devtools")}><Code2 size={16} /></button>
      <button title="重新加载插件" onClick={() => void action("reload_plugin")}><RotateCcw size={16} /></button>
    </div>
    }
    {message && <span className="desktop-toolbar-message" role="status" aria-live="polite">{message}</span>}
  </div>;
}

function PipelineControls({
  browser,
  template,
  summary,
  startModalOpen,
  onStartModalOpenChange,
  externalStartSeq = 0
}: {
  browser: EmbeddedBrowserState;
  template?: TemplateContext | null;
  summary: PipelineSummary;
  startModalOpen: boolean;
  onStartModalOpenChange: (open: boolean) => void;
  externalStartSeq?: number;
}) {
  const [pending, setPending] = useState<PipelineControl | null>(null);
  const [error, setError] = useState("");
  const handledExternalSeq = useRef(externalStartSeq);
  const pendingTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  }, []);
  const clearPendingSoon = useCallback(() => {
    if (pendingTimerRef.current !== null) window.clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = window.setTimeout(() => {
      pendingTimerRef.current = null;
      setPending(null);
    }, 280);
  }, []);
  const questionAlignment = useMemo(() => {
    if (!template) return null;
    return verifyQuestionAlignment({
      pageQuestionLabel: browser.plugin.questionLabel,
      pageTitle: browser.title,
      rubricTitle: template.rubric?.title || template.title,
      recognizedQuestionText: template.rubric?.recognizedQuestionText
    });
  }, [template, browser.plugin.questionLabel, browser.title]);

  const active = ["extracting", "grading", "writing_score", "submitting", "verifying", "navigating_next", "preflight"].includes(browser.plugin.phase);
  const questionMismatch = Boolean(questionAlignment && !questionAlignment.ok);
  const pageReady = Boolean(template?.ready) && hasCompletePluginCapabilities(browser.plugin.capabilities) && (browser.plugin.phase === "ready" || browser.plugin.phase === "paused") && !questionMismatch;

  const requestStartDialog = useCallback(() => {
    if (active || pending !== null) return;
    if (questionAlignment && !questionAlignment.ok) {
      setError(questionAlignment.issues[0] || "题目不一致");
      return;
    }
    if (!template?.ready) {
      setError("请先选择并绑定可用于真实任务的评分标准");
      return;
    }
    if (!pageReady) return;
    setError("");
    onStartModalOpenChange(true);
  }, [active, pending, questionAlignment, template?.ready, pageReady, onStartModalOpenChange]);

  useEffect(() => {
    if (externalStartSeq === handledExternalSeq.current) return;
    handledExternalSeq.current = externalStartSeq;
    requestStartDialog();
  }, [externalStartSeq, requestStartDialog]);

  const confirmStart = async (mode: StartGradingMode) => {
    if (questionAlignment && !questionAlignment.ok) {
      onStartModalOpenChange(false);
      setError(questionAlignment.issues[0] || "题目不一致");
      return;
    }
    setPending("start");
    setError("");
    onStartModalOpenChange(false);
    try {
      const host = getHost();
      if (!host) throw new Error("桌面端控制桥接尚未就绪");
      if (mode === "trial_5") {
        await host.controlPipeline("start", { pauseAfterCount: TRIAL_GRADING_BATCH_SIZE });
      } else {
        await host.controlPipeline("start");
      }
    } catch (reason) {
      setError(cleanPipelineError(reason instanceof Error ? reason.message : reason) || "流水线控制失败");
    } finally {
      clearPendingSoon();
    }
  };

  const send = async (control: Exclude<PipelineControl, "start">) => {
    setPending(control); setError("");
    try {
      const host = getHost();
      if (!host) throw new Error("桌面端控制桥接尚未就绪");
      await host.controlPipeline(control);
    } catch (reason) {
      setError(cleanPipelineError(reason instanceof Error ? reason.message : reason) || "流水线控制失败");
    }
    finally { clearPendingSoon(); }
  };

  const statusMessage = error || (questionMismatch ? questionAlignment!.issues[0] : !template?.ready ? "请先选择并绑定可用于真实任务的评分标准" : browser.plugin.message);
  return <>
    <div id="desktop-pipeline-controls" className="desktop-pipeline-controls" data-phase={browser.plugin.phase} data-readiness={error || questionMismatch ? "error" : !template?.ready ? "setup" : "configured"}>
      <div><span className={active ? "desktop-live-dot online pulse" : questionMismatch ? "desktop-live-dot offline" : "desktop-live-dot"} /><div><strong>{error ? "启动失败" : questionMismatch ? "题目不匹配" : !template?.ready ? "待配置评分标准" : phaseLabel(browser.plugin.phase)}</strong><small title={statusMessage}>{statusMessage}</small></div></div>
      {(active || summary.processed > 0) && <div className="teacher-run-progress" aria-label="本轮自动阅卷进度"><span>本轮已提交 <b>{summary.processed}</b> 份</span>{summary.lastScore !== undefined && <small>最近提交 <strong>{summary.lastScore}</strong> / {summary.lastMaxScore ?? "--"} 分</small>}</div>}
      <button className="primary" disabled={active || pending !== null || !pageReady} title={questionMismatch ? questionAlignment!.issues[0] : undefined} onClick={requestStartDialog}>{pending === "start" ? <LoaderCircle className="spin" size={15} /> : <CirclePlay size={15} />}{browser.plugin.phase === "paused" ? "继续批改" : "开始批改"}</button>
      <button title="暂停流水线" disabled={!active || pending !== null} onClick={() => void send("pause")}><CirclePause size={16} /></button>
      <button title="停止流水线" disabled={!active || pending !== null} onClick={() => void send("stop")}><Square size={15} /></button>
      <button title={browser.plugin.capabilities.skip ? "记录异常并跳过当前答卷" : "当前页面不支持跳过（批完当前份前无法进入下一份）"} disabled={pending !== null || !browser.plugin.capabilities.skip} onClick={() => void send("skip")}><SkipForward size={16} /></button>
    </div>
    <StartGradingConfirmModal
      open={startModalOpen}
      submitting={pending === "start"}
      isPaused={browser.plugin.phase === "paused"}
      processedCount={summary.processed}
      template={template}
      onClose={() => onStartModalOpenChange(false)}
      onConfirm={confirmStart}
    />
  </>;
}

const TemplateInspector = memo(function TemplateInspector({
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
  onJumpToBrowser,
  onSelectArtifact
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
  onSelectArtifact?: (artifact: GradingArtifact) => void;
}) {
  const inspectorScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (inspectorScroll.current) inspectorScroll.current.scrollTop = 0; }, [inspectedRow?.record.id]);
  const emptyState = <div className="desktop-inspector-empty teacher-setup-empty"><BookOpenCheck size={26} /><strong>开始一次自动阅卷</strong><span>选择本次题目的评分标准，在左侧打开阅卷页面即可连续批改。</span><a className="desktop-save-button" href="/templates?electron=1">选择评分标准<ChevronRight size={15} /></a><a href="/jobs/new?electron=1">首次使用？进入任务配置</a></div>;
  return <aside id="workbench-rubric-anchor" className="desktop-template-inspector">
    <div className="desktop-inspector-head"><div><span>{activeTab === "review" && inspectedRow ? `评分标准 v${inspectedRow.record.result.rubricVersion}` : "当前评分标准"}</span><strong title={buildReadableFallbackText((activeTab === "review" && inspectedRow ? inspectedRow.templateTitle : template?.title) ?? "")}><MathText value={activeTab === "review" && inspectedRow ? inspectedRow.templateTitle : template?.title || "未选择评分标准"} detectUnwrappedLatex subject={activeTab === "review" && inspectedRow ? inspectedRow.rubric.subject : template?.rubric.subject} /></strong></div>{activeTab !== "review" && <b>{template?.rubric.totalScore ?? "--"} 分</b>}</div>
    <div className="desktop-segmented" role="tablist">
      <button type="button" className={activeTab === "rubric" ? "active" : ""} onClick={() => onTabChange("rubric")}>题目与标准</button>
      <button type="button" className={activeTab === "review" ? "active" : ""} onClick={() => onTabChange("review")}>判分与复核</button>
      <button type="button" className={activeTab === "capabilities" ? "active" : ""} onClick={() => onTabChange("capabilities")}>运行动态</button>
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
            key={inspectedRow.record.id}
            row={inspectedRow}
            onUpdated={onRecordUpdated}
            onJumpToBrowser={onJumpToBrowser}
            onSelectArtifact={onSelectArtifact}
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
          <a href="/debug/plugins?electron=1">查看平台连接与诊断<ChevronRight size={13} /></a>
          <RecentEvents events={summary.events} limit={8} />
          <a href="/logs?electron=1">查看完整运行日志<ChevronRight size={13} /></a>
        </div>
      ) : !template ? emptyState : (
        <div className="optical-rubric-bundle">
          {template.questionText && (
            <details className="optical-question-fold">
              <summary><span>题目原文（点击展开）</span><ChevronDown size={14} /></summary>
              <div className="desktop-question-copy"><RichFormulaText value={template.questionText} subject={template.rubric.subject} /></div>
            </details>
          )}
          <div className="desktop-rubric-copy">
            {template.rubric.subquestions.map((question, subIdx) => (
              <details className="rubric-subq-card" key={question.id} open>
                <summary className="rubric-subq-summary">
                  <div className="rubric-subq-title-group">
                    <strong><MathText value={prettifyInlinePhysicsLabel(formatSubquestionShortLabel(question.title, question.id, template.rubric.questionType))} detectUnwrappedLatex subject={template.rubric.subject} /></strong>
                    <span className="rubric-subq-meta">{question.scorePoints.length} 个评分点</span>
                  </div>
                  <b className="rubric-subq-score">{question.maxScore} 分</b>
                  <ChevronDown className="rubric-subq-chevron" size={14} />
                </summary>
                <FinalAnswerRulesDisplay finalAnswers={question.finalAnswers} compact />
                <ol className="rubric-point-list">
                  {question.scorePoints.map((point, ptIdx) => (
                    <li className="rubric-point-card" key={point.id}>
                      <div className="rubric-point-head">
                        <span className="rubric-point-code">{formatTeacherPointCode(point.id, subIdx, ptIdx)}</span>
                        <strong className="rubric-point-title"><MathText value={prettifyInlinePhysicsLabel(point.title)} detectUnwrappedLatex subject={template.rubric.subject} /></strong>
                        <b className="rubric-point-score">{point.score} 分</b>
                      </div>
                      {point.description && (
                        <div className="rubric-point-desc">
                          <RichFormulaText value={point.description} subject={template.rubric.subject} />
                        </div>
                      )}
                      {point.expected && (
                        <div className="desktop-rubric-expected">
                          <span className="rubric-expected-label">判分依据</span>
                          <div className="rubric-expected-formula">
                            <MathText value={point.expected} formulaByDefault subject={template.rubric.subject} />
                          </div>
                        </div>
                      )}
                      <ScorePointGuidance point={point} subject={template.rubric.subject} />
                    </li>
                  ))}
                </ol>
              </details>
            ))}
          </div>
        </div>
      )}
    </div>
    {showSwitchStatus && inspectedRow && activeTab === "review" && <span className="desktop-answer-switch-status" role="status">正在切换答卷…</span>}
    {activeTab !== "review" && <div className="desktop-inspector-foot"><BookOpenCheck size={13} /><span>{template?.ready ? `本次任务使用评分标准 v${template.rubric.version}` : "尚未选择评分标准"}</span><div className="desktop-inspector-foot-links"><a href="/templates?electron=1">切换</a><a href="/templates/new?electron=1">新建</a></div></div>}
  </aside>;
});

function ActiveJobPage({ browser, summary, template, diagOpen, commandPaletteOpen = false, startRequestSeq = 0 }: { browser: EmbeddedBrowserState; summary: PipelineSummary; template: TemplateContext | null; diagOpen: boolean; commandPaletteOpen?: boolean; startRequestSeq?: number }) {
  const [view, setView] = useState<"split" | "focus" | "inspector">("split");
  const [stageView, setStageView] = useState<"browser" | "evidence">("browser");
  const [inspectorTab, setInspectorTab] = useState<"rubric" | "review" | "capabilities">("rubric");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const railListRef = useRef<HTMLDivElement>(null);
  const railEdge = useScrollEdgeState(railListRef);
  const [startModalOpen, setStartModalOpen] = useState(false);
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
  const lastDirectUpdateRef = useRef<{ id: string; at: number } | null>(null);
  const detailCache = useRef<RecordDetailCache<HistoryRecordDetailRow> | null>(null);
  if (!detailCache.current) detailCache.current = new RecordDetailCache({
    revision: (signal) => fetchHistoryRevision(signal),
    load: (id, signal) => fetchRecordDetailLight(id, signal),
    prepare: (row, signal) => prepareAnswerImage(row.record.answerImage.url, signal),
    isPrepared: (row) => !row.record.answerImage.url || isAnswerImageDecoded(row.record.answerImage.url),
    publish: ({ row, loading, error }) => {
      setInspectedRow(row);
      setDetailLoading(loading);
      setDetailError(error);
    }
  });


  const loadStream = useCallback(async () => {
    try {
      const payload = await api<{ records: Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }> }>(
        "/api/history-records?limit=200&summary=true&dedupeRubrics=1"
      );
      setStreamRows(payload.records ?? []);
    } catch {
      // Keep previous stream rows if transient network error occurs.
    }
  }, []);

  useEffect(() => {
    void loadStream();
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<HistoryUpdatedEventDetail>).detail;
      const detailId = detail?.recordId;
      if (detail?.updatedRow) {
        const updatedRow = detail.updatedRow;
        const rev = detail.revision ?? updatedRow.revision;
        detailCache.current!.prime(updatedRow.record.id, updatedRow, rev);
        setStreamRows((current) => {
          let hit = false;
          const next = current.map((item) => {
            if (item.record.id === updatedRow.record.id) {
              hit = true;
              return { ...item, record: updatedRow.record };
            }
            return item;
          });
          return hit ? next : current;
        });
        if (selectedRecordRef.current === updatedRow.record.id) {
          setInspectedRow(updatedRow);
        }
        return;
      }
      const recentDirect = lastDirectUpdateRef.current;
      const isDuplicateDirectUpdate = Boolean(
        recentDirect
        && Date.now() - recentDirect.at < 800
        && (!detailId || detailId === recentDirect.id)
        && selectedRecordRef.current === recentDirect.id
      );
      if (!isDuplicateDirectUpdate) {
        if (detailId) detailCache.current!.invalidate(detailId);
        else detailCache.current!.invalidate();
        if (selectedRecordRef.current) void detailCache.current!.select(selectedRecordRef.current);
      }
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

  useEffect(() => () => { detailCache.current!.cancel({ silent: true }); }, []);

  useEffect(() => {
    if (stageView !== "evidence" || !selectedRecordId) return;
    const refresh = () => { void detailCache.current!.refresh(); };
    const timer = window.setInterval(refresh, 2000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [stageView, selectedRecordId]);

  const visibleStreamRowsRef = useRef<Array<{ record: GradingHistoryRecord; templateId: string; templateTitle: string }>>([]);

  const selectRecord = useCallback((recordId: string) => {
    selectedRecordRef.current = recordId;
    setSelectedRecordId(recordId);
    setStageView("evidence");
    setInspectorTab("review");
    const rows = visibleStreamRowsRef.current;
    const idx = rows.findIndex((row) => row.record.id === recordId);
    if (idx >= 0) {
      detailCache.current!.prefetch([
        rows[idx + 1]?.record.id,
        rows[idx - 1]?.record.id
      ]);
    }
    return detailCache.current!.select(recordId);
  }, []);

  const handleReturnToBrowser = useCallback(() => setStageView("browser"), []);
  const handleSelectArtifact = useCallback(() => setStageView("evidence"), []);
  const handleOpenFullRecord = useCallback((id: string) => pushRoute(`/history/${encodeURIComponent(id)}?electron=1`), []);
  const handleRetryDetail = useCallback(() => {
    if (selectedRecordRef.current) void selectRecord(selectedRecordRef.current);
  }, [selectRecord]);
  const handleActiveJobRecordUpdated = useCallback((updatedRow: HistoryRecordDetailRow) => {
    lastDirectUpdateRef.current = { id: updatedRow.record.id, at: Date.now() };
    detailCache.current!.prime(updatedRow.record.id, updatedRow);
    patchCachedHistoryRecord(updatedRow.record);
    setStreamRows((prev) =>
      prev.map((item) =>
        item.record.id === updatedRow.record.id
          ? { ...item, record: updatedRow.record }
          : item
      )
    );
  }, []);

  const questionAlignment = useMemo(() => {
    if (!template) return null;
    return verifyQuestionAlignment({
      pageQuestionLabel: browser.plugin.questionLabel,
      pageTitle: browser.title,
      rubricTitle: template.rubric?.title || template.title,
      recognizedQuestionText: template.rubric?.recognizedQuestionText
    });
  }, [template, browser.plugin.questionLabel, browser.title]);

  const recentStreamRows = useMemo(() => streamRows.slice(0, 40), [streamRows]);

  const visibleStreamRows = useMemo(() => {
    if (streamFilter === "pending_review") {
      return streamRows.filter((row) => isRecordPendingHumanReview(row.record));
    }
    return recentStreamRows;
  }, [streamRows, recentStreamRows, streamFilter]);
  visibleStreamRowsRef.current = visibleStreamRows;

  const pendingCount = useMemo(
    () => streamRows.filter((row) => isRecordPendingHumanReview(row.record)).length,
    [streamRows]
  );

  useEffect(() => {
    if (stageView !== "evidence" || visibleStreamRows.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      const currentIdx = visibleStreamRows.findIndex((row) => row.record.id === selectedRecordRef.current);
      if (currentIdx < 0) return;
      const nextIdx = event.key === "ArrowLeft" ? currentIdx - 1 : currentIdx + 1;
      const targetRow = visibleStreamRows[nextIdx];
      if (!targetRow) return;
      event.preventDefault();
      void selectRecord(targetRow.record.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stageView, visibleStreamRows, selectRecord]);

  const selectedSequenceIndex = useMemo(() => {
    const idx = streamRows.findIndex((row) => row.record.id === inspectedRow?.record.id);
    return idx >= 0 ? streamRows.length - idx : undefined;
  }, [streamRows, inspectedRow?.record.id]);

  return <div className="desktop-job-page" data-view={view} data-rail-collapsed={railCollapsed ? "true" : "false"}>
    <header className="desktop-workbench-cockpit">
      <div className="desktop-workbench-identity">
        <span>当前阅卷任务</span>
        <strong><MathText value={template?.title || browser.plugin.questionLabel || "选择评分标准并打开智学网阅卷题目"} detectUnwrappedLatex subject={template?.rubric.subject} /></strong>
        {template && <small>
          {browser.plugin.questionLabel ? `题目：${browser.plugin.questionLabel}` : "等待识别网页题目"}
          {template ? ` · 满分 ${template.rubric.totalScore} 分 (v${template.rubric.version})` : ""}
        </small>}
      </div>
      <div className="desktop-workbench-actions">
        <div className="desktop-workbench-view stage-mode" role="group" aria-label="阅卷内容切换">
          <button type="button" aria-pressed={stageView === "browser"} onClick={() => setStageView("browser")}>实时阅卷</button>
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
            已批答卷
          </button>
        </div>
        <button id="workbench-config-guide" className="desktop-workbench-guide-link" type="button" onClick={() => pushRoute("/jobs/new?electron=1")} title="配置模型、评分标准和阅卷任务">
          <ListChecks size={14} />配置任务
        </button>
        <div className="desktop-workbench-view" role="group" aria-label="工作台布局">
          <button type="button" aria-pressed={view === "split"} onClick={() => setView("split")}>分屏</button>
          <button type="button" aria-pressed={view === "focus"} onClick={() => setView("focus")}>专注答卷</button>
          <button type="button" aria-pressed={view === "inspector"} onClick={() => setView("inspector")}>展开依据</button>
        </div>
      </div>
    </header>
    <div className="optical-control-ribbon">
      <PipelineControls
        browser={browser}
        template={template}
        summary={summary}
        startModalOpen={startModalOpen}
        onStartModalOpenChange={setStartModalOpen}
        externalStartSeq={startRequestSeq}
      />
    </div>
    {questionAlignment && !questionAlignment.ok && (
      <div className="desktop-callout desktop-question-mismatch-callout" role="alert">
        <AlertTriangle size={18} />
        <div>
          <strong>防串题保护拦截：网页题目与当前评分标准不一致</strong>
          <p>{questionAlignment.issues[0]}</p>
        </div>
        <div className="desktop-mismatch-actions">
          <a className="desktop-secondary-action" href="/templates?electron=1">切换评分标准</a>
          <a className="desktop-save-button" href="/templates/new?electron=1"><Plus size={14} />新建本题标准</a>
        </div>
      </div>
    )}
    <div className="desktop-workbench optical-workbench-grid">
      <GlassSurface
        as="aside"
        shape="panel"
        refraction="vibrancy"
        elevation="float"
        className={railCollapsed ? "optical-stream-rail collapsed" : "optical-stream-rail"}
        aria-label="答卷任务与近期复核流"
        debugLabel="OpticalStreamRail"
      >
        <header className="optical-rail-header">
          {!railCollapsed && (
            <div>
              <strong>最近批改</strong>
              <small>自动保存的最近 40 份答卷</small>
            </div>
          )}
          <GlassControl
            as="button"
            size="sm"
            compact
            className="optical-rail-collapse"
            title={railCollapsed ? "展开最近批改" : "收起最近批改"}
            onClick={() => setRailCollapsed((prev) => !prev)}
          >
            {railCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </GlassControl>
        </header>
        {!railCollapsed && (
          <>
            <div className="optical-rail-filters">
              <GlassControl
                as="button"
                size="sm"
                active={streamFilter === "all"}
                tone={streamFilter === "all" ? "accent" : "default"}
                className={streamFilter === "all" ? "active" : ""}
                onClick={() => setStreamFilter("all")}
              >
                全部 ({recentStreamRows.length})
              </GlassControl>
              <GlassControl
                as="button"
                size="sm"
                active={streamFilter === "pending_review"}
                tone={streamFilter === "pending_review" ? "accent" : "default"}
                className={streamFilter === "pending_review" ? "active" : ""}
                onClick={() => setStreamFilter("pending_review")}
              >
                需人工复核 ({pendingCount})
              </GlassControl>
            </div>
            <div className="optical-rail-list-wrap">
              <div className="optical-rail-list" ref={railListRef}>
                {visibleStreamRows.length === 0 ? (
                  <div className="optical-rail-empty">
                    <img className="brand-rail-illustration" src={streamFilter === "pending_review" ? reviewAllClearIllustration : emptyRecordsIllustration} width={140} height={84} alt="" />
                    <span>{streamFilter === "pending_review" ? "近期答卷均已自动完成，无待处理异常" : "等待自动批改产生答卷记录"}</span>
                  </div>
                ) : (
                  visibleStreamRows.map(({ record }, index) => {
                    const seq = streamRows.length - streamRows.findIndex((r) => r.record.id === record.id);
                    const clueLabel = formatRecordTaskLabel(record, seq);
                    const siteBadge = siteSubmissionBadge(record);
                    const revBadge = humanReviewBadge(record);
                    const selected = selectedRecordId === record.id && stageView === "evidence";
                    const showSiteTag = siteBadge.tone === "uncertain" || siteBadge.tone === "unsubmitted";
                    const showReviewTag = revBadge.tone !== "auto";
                    return (
                      <button
                        key={record.id}
                        type="button"
                        className={`optical-stream-card ${selected ? "selected" : ""} ${revBadge.tone}`}
                        title={clueLabel.clue}
                        onMouseEnter={() => detailCache.current?.prefetch([record.id])}
                        onClick={() => void selectRecord(record.id)}
                      >
                        <div className="optical-stream-top">
                          <strong>{cleanRecordDisplayTitle(clueLabel.title)}</strong>
                          <b className="optical-stream-score" aria-label={`${record.result.score} 分，满分 ${record.result.maxScore}`}><span className="teacher-score-value">{record.result.score}</span><span className="teacher-score-max">/{record.result.maxScore}</span></b>
                        </div>
                        {stripRawFingerprintClue(clueLabel.clue) && (
                          <small className="optical-stream-clue">{stripRawFingerprintClue(clueLabel.clue)}</small>
                        )}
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
              <ScrollEdgeVeil
                edge="both"
                placement="absolute"
                mode="scrim"
                activeStart={railEdge.scrolledTop}
                activeEnd={railEdge.canScrollBottom}
                size={20}
                className="optical-rail-edge-veil"
              />
            </div>
          </>
        )}
      </GlassSurface>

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
              onReturnToBrowser={handleReturnToBrowser}
              onOpenFullRecord={handleOpenFullRecord}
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
            <BrowserSurface visible={!diagOpen && !startModalOpen && !commandPaletteOpen && stageView === "browser"} />
          </>
        )}
        {stageView === "evidence" && detailLoading && showSwitchStatus && inspectedRow && <span className="desktop-answer-switch-status" role="status">正在切换答卷…</span>}
      </section>

      <TemplateInspector
        template={template}
        browser={browser}
        summary={summary}
        inspectedRow={stageView === "evidence" ? inspectedRow : null}
        detailLoading={detailLoading}
        detailError={detailError}
        showSwitchStatus={detailLoading && showSwitchStatus}
        onRetryDetail={handleRetryDetail}
        activeTab={inspectorTab}
        onTabChange={setInspectorTab}
        onRecordUpdated={handleActiveJobRecordUpdated}
        onJumpToBrowser={handleReturnToBrowser}
        onSelectArtifact={handleSelectArtifact}
      />
    </div>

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
    const controller = new AbortController();
    const host = getHost();
    void host?.getModelSetupStatus()
      .then((next) => { if (!controller.signal.aborted) setModel(next); })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "模型配置读取失败"); });
    void api<GradingTemplateSummary[]>("/api/templates", { signal: controller.signal })
      .then((next) => { if (!controller.signal.aborted) setTemplates(next); })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "评分模板读取失败"); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    localStorage.setItem("hengzhun.guideDraft.v1", JSON.stringify({ step, templateId, verifyWrite } satisfies GuideDraft));
  }, [step, templateId, verifyWrite]);

  useEffect(() => {
    if (!templateId) { setTemplate(null); return; }
    const controller = new AbortController();
    setDryRun(null);
    void api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(templateId)}?includeRecords=0`, { signal: controller.signal })
      .then((next) => { if (!controller.signal.aborted) setTemplate(next); })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "模板详情读取失败"); });
    return () => controller.abort();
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
      rubricTitle: template.rubric.title || template.title,
      recognizedQuestionText: template.rubric.recognizedQuestionText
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

function TemplateTable({ activeTemplateId, onBind, onEmpty, commercialStandalone = false }: {
  activeTemplateId?: string;
  onBind: (templateId: string) => Promise<TemplateContext>;
  onEmpty?: () => void;
  commercialStandalone?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [questionType, setQuestionType] = useState<"all" | "large" | "small">("all");
  const [subjectFilter, setSubjectFilter] = useState<"all" | SubjectId>("all");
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
  const visibleTemplates = filterTemplatesByCriteria(templates, {
    query,
    questionType,
    subject: subjectFilter,
    parseLooseQuestionNumber,
    parseQuestionNumber
  });
  const selectableIds = visibleTemplates.filter((item) => item.id !== activeTemplateId).map((item) => item.id);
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
    <div className="teacher-template-tools">
      <label><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="查找题目、学科或评分标准" aria-label="搜索评分标准" /></label>
      <select aria-label="按学科筛选评分标准" value={subjectFilter} onChange={(event) => setSubjectFilter(event.target.value as "all" | SubjectId)}>
        <option value="all">全部学科</option>
        <optgroup label="理科">
          {STEM_SUBJECT_IDS.map((id) => <option key={id} value={id}>{SUBJECT_UI_META[id].displayName}</option>)}
        </optgroup>
        <optgroup label="文科">
          {HUMANITIES_SUBJECT_IDS.map((id) => <option key={id} value={id}>{SUBJECT_UI_META[id].displayName}</option>)}
        </optgroup>
      </select>
      <select aria-label="按题型筛选评分标准" value={questionType} onChange={(event) => setQuestionType(event.target.value as "all" | "large" | "small")}><option value="all">全部题型</option><option value="large">大题</option><option value="small">小题</option></select>
      <span>{visibleTemplates.length} 项评分标准</span>
    </div>
    {selectedIds.size > 0 && <div className="desktop-bulk-toolbar"><label><input type="checkbox" checked={allSelected} disabled={!selectableIds.length || deleting} onChange={toggleAll} /><span>全选可删除项</span></label><span>已选择 {selectedIds.size} 项</span><button className="desktop-danger-action" disabled={!selectedIds.size || deleting} onClick={() => void removeSelected()}>{deleting ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}{deleting ? "正在删除" : "删除所选"}</button></div>}
    <div className="desktop-table-wrap"><table className="desktop-table desktop-template-table"><thead><tr><th className="desktop-selection-cell"><input type="checkbox" aria-label="全选当前评分标准列表" checked={allSelected} disabled={!selectableIds.length || deleting} onChange={toggleAll} /></th><th className="col-title">题目 / 评分标准</th><th className="col-subject">学科 / 评分方式</th><th className="col-score">满分</th><th className="col-assets">题目素材</th><th className="col-records">批改记录</th><th className="col-updated">更新时间</th>{!commercialStandalone && <th className="col-action">当前任务</th>}<th className="col-link" /></tr></thead><tbody>
    {visibleTemplates.map((item) => {
      const active = !commercialStandalone && activeTemplateId === item.id;
      const paradigmMeta = getParadigmUiMeta(item.gradingParadigm, item.questionType, item.subject);
      return <tr className={`${active ? "bound" : ""} ${selectedIds.has(item.id) ? "selected" : ""}`} key={item.id}><td className="desktop-selection-cell"><input type="checkbox" aria-label={`选择评分标准 ${item.title}`} checked={selectedIds.has(item.id)} disabled={active || deleting} title={active ? "当前任务正在使用此评分标准，不能删除" : "选择评分标准"} onChange={() => toggle(item.id)} /></td><td><strong style={sharedElementStyle(sharedElementName("prism-template-title", item.id))}><MathText value={item.title} detectUnwrappedLatex subject={item.subject} /></strong></td><td><div className="ms-template-meta-cell"><SubjectBadge subject={item.subject} size="compact" /><span className="ms-badge ms-paradigm-badge compact" title={`${questionTypeLabel(item.questionType)} · ${paradigmMeta.label}：${paradigmMeta.description}`}>{questionTypeLabel(item.questionType)} · {paradigmMeta.shortLabel}</span></div></td><td><span style={sharedElementStyle(sharedElementName("prism-template-score", item.id))}>{item.totalScore} 分</span></td><td>{item.imageStorageKind === "figures_only" || item.questionImageCount + item.referenceImageCount === 0 ? (item.questionImageCount > 0 ? `题图 ${item.questionImageCount} 张` : "纯文本") : `旧版图 ${item.questionImageCount + item.referenceImageCount} 张`}</td><td>{item.gradingCount > 0 ? <a className="history-count-link" title="在批改记录中一键筛选本题答卷" href={`/history?template=${encodeURIComponent(item.id)}&electron=1`}>{item.gradingCount} 份</a> : "0"}</td><td>{new Date(item.updatedAt).toLocaleString("zh-CN", { hour12: false })}</td>{!commercialStandalone && <td>{active ? <span className="desktop-status-label locked"><Link2 size={12} />已绑定</span> : <button className="desktop-template-bind-button" disabled={Boolean(pendingId) || deleting} onClick={() => void bind(item.id)}>{pendingId === item.id ? <LoaderCircle className="spin" size={13} /> : <Link2 size={13} />}{pendingId === item.id ? "正在匹配" : "用于当前阅卷"}</button>}</td>}<td><a title="打开模板" href={`/templates/${encodeURIComponent(item.id)}?electron=1`}><ChevronRight size={16} /></a></td></tr>;
    })}
    {!visibleTemplates.length && <tr><td colSpan={commercialStandalone ? 8 : 9} className="desktop-empty-cell">{templates.length ? "没有符合条件的评分标准" : (
      <div className="brand-table-empty">
        <img src={emptyTemplatesIllustration} width={132} height={79} alt="" />
        <span>还没有评分标准，先新建本次阅卷题目的标准。</span>
      </div>
    )}</td></tr>}
  </tbody></table></div></>;
}

function TemplatesPage({ template, onBindTemplate, commercialStandalone = false }: {
  template: TemplateContext | null;
  onBindTemplate: (templateId: string) => Promise<TemplateContext>;
  commercialStandalone?: boolean;
}) {
  return <div className="desktop-page-body"><section className="desktop-section"><div className="desktop-section-heading"><div><span>本地模板库</span><h2>已保存的评分标准</h2><p className="desktop-section-description">{commercialStandalone ? "在独立商业合规模式下，点击任意评分标准即可直接上传本地答卷执行 AI 证据级预判分。" : "评分标准可以继续修改；绑定后流水线固定使用当时选定的版本。"}</p></div><div className="desktop-heading-actions"><a className="desktop-secondary-action" href="/templates/new?electron=1&mode=paper"><FileText size={15} />整卷批量导入</a><a className="desktop-save-button" href="/templates/new?electron=1"><Plus size={15} />新建评分标准</a></div></div><TemplateTable activeTemplateId={template?.templateId} onBind={onBindTemplate} commercialStandalone={commercialStandalone} /></section></div>;
}

function TemplateMaterialInput({ title, icon, text, images, placeholder, busy, subject, onText, onImages, onDocument, onNotice }: {
  title: string;
  icon: React.ReactNode;
  text: string;
  images: TemplateMaterialImage[];
  placeholder: string;
  busy: boolean;
  subject?: SubjectId;
  onText: (value: string) => void;
  onImages: (value: TemplateMaterialImage[]) => void;
  onDocument: (file: File) => void;
  onNotice?: (message: string) => void;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const documentInput = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const pasteSeqRef = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [previewLightbox, setPreviewLightbox] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!previewLightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPreviewLightbox(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewLightbox]);

  const appendImages = (files: File[], source: TemplateMaterialImage["source"]) => {
    const imageFiles = files.filter((file) => isSupportedImageFile(file));
    if (!imageFiles.length) return;
    const oversized = imageFiles.find((file) => file.size > MAX_IMAGE_BYTES);
    if (oversized) {
      onNotice?.(`图片“${oversized.name}”超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 上限，请压缩或裁剪后重试`);
      return;
    }
    const available = Math.max(0, MAX_RUBRIC_MATERIAL_IMAGES - images.length);
    if (available <= 0) {
      onNotice?.(`${title}最多添加 ${MAX_RUBRIC_MATERIAL_IMAGES} 张图片`);
      return;
    }
    if (imageFiles.length > available) {
      onNotice?.(`${title}最多支持 ${MAX_RUBRIC_MATERIAL_IMAGES} 张图片，已自动保留前 ${available} 张`);
    }
    const next = imageFiles.slice(0, available).map((rawFile) => {
      let file = rawFile;
      if (source === "paste" && (!rawFile.name || /^image\.(png|jpe?g|webp)$/i.test(rawFile.name))) {
        pasteSeqRef.current += 1;
        const ext = rawFile.type === "image/jpeg" ? "jpg" : rawFile.type === "image/webp" ? "webp" : "png";
        file = new File([rawFile], `${title}-截图-${pasteSeqRef.current}.${ext}`, { type: rawFile.type });
      }
      return {
        id: crypto.randomUUID(),
        file,
        preview: URL.createObjectURL(file),
        source
      };
    });
    if (next.length) onImages([...images, ...next]);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const domHasFiles = (event.clipboardData.files?.length ?? 0) > 0
      || Array.from(event.clipboardData.items || []).some((item) => item.kind === "file");
    const plainText = event.clipboardData.getData("text/plain") ?? "";
    if (!domHasFiles && plainText.length > 0) return;
    if (domHasFiles) {
      event.preventDefault();
      markPasteEventHandled(event);
    } else if (!hasNativeClipboardFileReader()) {
      return;
    } else {
      markPasteEventHandled(event);
    }
    void resolvePastedFiles(event.clipboardData, {
      accept: "all",
      allowMultiple: true,
      target: event.target
    }).then(({ files, rejectedNames }) => {
      if (!mountedRef.current) return;
      const imageFiles = files.filter(isSupportedImageFile);
      const docFile = files.find(isSupportedDocumentFile);
      if (imageFiles.length) appendImages(imageFiles, "paste");
      if (docFile && !busy) onDocument(docFile);
      if (!imageFiles.length && !docFile && rejectedNames.length) {
        onNotice?.(formatRejectedClipboardHint(rejectedNames, "all"));
      }
    });
  };

  const handleDrop = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragActive(false);
    const dropped = Array.from(event.dataTransfer.files || []);
    if (!dropped.length) return;
    const imageFiles = dropped.filter(isSupportedImageFile);
    const docFile = dropped.find(isSupportedDocumentFile);
    if (imageFiles.length) appendImages(imageFiles, "upload");
    if (docFile && !busy) onDocument(docFile);
    if (!imageFiles.length && !docFile) {
      onNotice?.("请拖入 PNG/JPG/WEBP 图片，或 TXT/MD/DOCX/文本型 PDF 文档");
    }
  };

  const removeImage = (id: string) => {
    const target = images.find((image) => image.id === id);
    if (target) URL.revokeObjectURL(target.preview);
    onImages(images.filter((image) => image.id !== id));
  };

  return <section
    className={`desktop-template-material ${dragActive ? "drag-active" : ""}`}
    onPaste={handlePaste}
    onDragOver={(event) => { event.preventDefault(); if (!dragActive) setDragActive(true); }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false); }}
    onDrop={handleDrop}
  >
    <header><div>{icon}<strong>{title}</strong></div><div><button type="button" title={`为${title}添加图片`} onClick={() => imageInput.current?.click()}><ImagePlus size={15} />添加图片</button><button type="button" title={`导入${title}文档`} disabled={busy} onClick={() => documentInput.current?.click()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}导入文档</button></div></header>
    <textarea value={text} onChange={(event) => onText(event.target.value)} placeholder={placeholder} />
    <MaterialFormulaPreview text={text} subject={subject} />
    <input ref={imageInput} hidden type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(event) => { appendImages(Array.from(event.target.files || []), "upload"); event.currentTarget.value = ""; }} />
    <input ref={documentInput} hidden type="file" accept=".txt,.md,.docx,.pdf,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => { const file = event.target.files?.[0]; if (file) onDocument(file); event.currentTarget.value = ""; }} />
    {images.length > 0 && <div className="desktop-template-image-list">{images.map((image) => <article key={image.id}><button type="button" className="desktop-template-thumb-btn" title="点击放大核对截图" onClick={() => setPreviewLightbox({ url: image.preview, name: image.file.name })}><img src={image.preview} alt={`${title}附图`} /></button><div><strong>{image.file.name}</strong><span>{image.source === "paste" ? "剪贴板截图 · 点击缩略图放大" : "本地图片 · 点击缩略图放大"}</span></div><button type="button" className="desktop-template-remove-img" title="移除图片" onClick={() => removeImage(image.id)}><Trash2 size={14} /></button></article>)}</div>}
    <footer><span>{text.length ? `${text.length} 个字符` : "可留空（传图即可）"}</span><span>{images.length} / {MAX_RUBRIC_MATERIAL_IMAGES} 张图片</span><span><ImagePlus size={12} />支持拖拽或 Ctrl+V 粘贴图片/文档</span></footer>
    {previewLightbox && createPortal(
      <div className="desktop-material-lightbox" role="dialog" aria-modal="true" aria-label="素材原图预览" onClick={() => setPreviewLightbox(null)}>
        <div className="desktop-material-lightbox-card" onClick={(event) => event.stopPropagation()}>
          <header><strong>{previewLightbox.name}</strong><button type="button" onClick={() => setPreviewLightbox(null)} aria-label="关闭预览"><X size={16} /></button></header>
          <div className="desktop-material-lightbox-body"><img src={previewLightbox.url} alt={previewLightbox.name} /></div>
        </div>
      </div>,
      document.body
    )}
  </section>;
}

function QuestionFiguresStrip({
  title = "纯题图（供阅卷与讲评识图）",
  subtitle = "仅保留物理装置图、受力图、电路/光路或坐标图；整页题目与答案截图不入库。",
  existingAssets = [],
  images,
  busy = false,
  enableWindowPaste = false,
  onRemoveExisting,
  onAddFiles,
  onRemoveImage,
  onNotice
}: {
  title?: string;
  subtitle?: string;
  existingAssets?: SavedAsset[];
  images: TemplateMaterialImage[];
  busy?: boolean;
  enableWindowPaste?: boolean;
  onRemoveExisting?: (id: string) => void;
  onAddFiles: (files: File[], source: "upload" | "paste") => void;
  onRemoveImage: (id: string) => void;
  onNotice?: (message: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const [dragActive, setDragActive] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const totalCount = existingAssets.length + images.length;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLightbox(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightbox]);

  const validateAndForward = (files: File[], source: "upload" | "paste") => {
    const valid = files.filter(isSupportedImageFile);
    if (!valid.length) {
      if (source === "upload") onNotice?.("请选择 PNG、JPG 或 WEBP 格式的纯题图");
      return;
    }
    const oversized = valid.find((file) => file.size > MAX_IMAGE_BYTES);
    if (oversized) {
      onNotice?.(`题图“${oversized.name}”超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 上限`);
      return;
    }
    const available = Math.max(0, 10 - totalCount);
    if (available <= 0) {
      onNotice?.("最多支持 10 张纯题图");
      return;
    }
    if (valid.length > available) {
      onNotice?.(`最多支持 10 张纯题图，已保留前 ${available} 张`);
    }
    onAddFiles(valid.slice(0, available), source);
  };

  useWindowFilePaste({
    enabled: Boolean(enableWindowPaste && !busy),
    accept: "image",
    allowMultiple: true,
    onFiles: (files) => validateAndForward(files, "paste"),
    onRejected: (message) => onNotice?.(message)
  });

  return (
    <div
      className={`desktop-figure-strip ${dragActive ? "drag-active" : ""}`}
      tabIndex={0}
      onPaste={(event) => {
        if (busy) return;
        const domHasFiles = (event.clipboardData.files?.length ?? 0) > 0
          || Array.from(event.clipboardData.items || []).some((item) => item.kind === "file");
        const plainText = event.clipboardData.getData("text/plain") ?? "";
        if (!domHasFiles && plainText.length > 0) return;
        if (domHasFiles) {
          event.preventDefault();
          markPasteEventHandled(event);
        } else if (!hasNativeClipboardFileReader()) {
          return;
        } else {
          markPasteEventHandled(event);
        }
        void resolvePastedFiles(event.clipboardData, {
          accept: "image",
          allowMultiple: true,
          target: event.target
        }).then(({ files, rejectedNames }) => {
          if (!mountedRef.current || busy) return;
          if (files.length > 0) {
            validateAndForward(files, "paste");
          } else if (rejectedNames.length > 0) {
            onNotice?.(formatRejectedClipboardHint(rejectedNames, "image"));
          }
        });
      }}
      onDragOver={(event) => { event.preventDefault(); if (!dragActive) setDragActive(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setDragActive(false);
        validateAndForward(Array.from(event.dataTransfer.files || []), "upload");
      }}
    >
      <header>
        <div>
          <strong><ImagePlus size={15} />{title}</strong>
          <span>{subtitle}</span>
        </div>
        <button type="button" className="desktop-secondary-action" disabled={busy || totalCount >= 10} onClick={() => inputRef.current?.click()}>
          <ImagePlus size={14} />添加纯题图（{totalCount}/10）
        </button>
        <input
          ref={inputRef}
          hidden
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => {
            validateAndForward(Array.from(event.target.files || []), "upload");
            event.currentTarget.value = "";
          }}
        />
      </header>
      {totalCount > 0 ? (
        <div className="desktop-template-image-list">
          {existingAssets.map((asset) => (
            <article key={asset.id}>
              <button type="button" className="desktop-template-thumb-btn" title="点击放大查看题图" onClick={() => setLightbox({ url: asset.url, name: asset.fileName })}>
                <img src={asset.url} alt={asset.fileName} />
              </button>
              <div>
                <strong>{asset.fileName}</strong>
                <span>已存纯题图 · 点击放大</span>
              </div>
              {onRemoveExisting && (
                <button type="button" className="desktop-template-remove-img" title="移除题图" disabled={busy} onClick={() => onRemoveExisting(asset.id)}>
                  <Trash2 size={14} />
                </button>
              )}
            </article>
          ))}
          {images.map((image) => (
            <article key={image.id}>
              <button type="button" className="desktop-template-thumb-btn" title="点击放大查看题图" onClick={() => setLightbox({ url: image.preview, name: image.file.name })}>
                <img src={image.preview} alt={image.file.name} />
              </button>
              <div>
                <strong>{image.file.name}</strong>
                <span>{image.source === "extracted" ? "自动裁剪纯题图 · 点击放大" : image.source === "paste" ? "粘贴纯题图 · 点击放大" : "手动上传纯题图 · 点击放大"}</span>
              </div>
              <button type="button" className="desktop-template-remove-img" title="移除题图" disabled={busy} onClick={() => onRemoveImage(image.id)}>
                <Trash2 size={14} />
              </button>
            </article>
          ))}
        </div>
      ) : (
        <div className="desktop-figure-strip-empty">暂无纯题图；点击右侧上传或聚焦此处按 Ctrl+V 粘贴（如纯文字题可不传图）。</div>
      )}
      {lightbox && createPortal(
        <div className="desktop-material-lightbox" role="dialog" aria-modal="true" aria-label="纯题图预览" onClick={() => setLightbox(null)}>
          <div className="desktop-material-lightbox-card" onClick={(event) => event.stopPropagation()}>
            <header><strong>{lightbox.name}</strong><button type="button" onClick={() => setLightbox(null)} aria-label="关闭预览"><X size={16} /></button></header>
            <div className="desktop-material-lightbox-body"><img src={lightbox.url} alt={lightbox.name} /></div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function RubricRefinement({ busy, message, allowStructureAdjustment = false, onRefine }: {
  busy: boolean;
  message: string;
  allowStructureAdjustment?: boolean;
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
    <div className="desktop-rubric-refinement-heading"><Sparkles size={16} /><div><strong>补充或调整评分要求</strong><span>{allowStructureAdjustment ? "草稿尚未锁定：可直接用自然语言调整各空分值、拆分空格、完善命名或补充等价解法。" : "已保存模板：将补充等价解法、有效数字尺度或判分说明；总分、小问与评分点分值保持锁定。"}</span></div></div>
    <textarea value={instruction} maxLength={4000} disabled={busy} onChange={(event) => setInstruction(event.target.value)} placeholder={allowStructureAdjustment ? "例如：改为每空 2 分、总分 6 分；把第(2)问拆成两空；补充用动量定理求解的替代给分点。" : "例如：补充使用动量定理的替代解法；说明第三小问可接受的等价形式；明确有效数字要求。"} />
    <footer><span>{message || `${instruction.length} / 4000`}</span><button type="button" className="desktop-save-button" disabled={!instruction.trim() || busy} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}{busy ? "正在更新评分标准" : "交给模型更新"}</button></footer>
  </div>;
}

function roundRubricScore(value: number): number {
  return Math.round(value * 100) / 100;
}

type TemplateCreateMode = "single" | "paper";

function readTemplateCreateMode(): TemplateCreateMode {
  if (typeof window === "undefined") return "single";
  return new URLSearchParams(window.location.search).get("mode") === "paper" ? "paper" : "single";
}

function buildTemplateCreateUrl(mode: TemplateCreateMode): string {
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "electron=1");
  if (!params.has("electron")) params.set("electron", "1");
  if (mode === "paper") params.set("mode", "paper");
  else params.delete("mode");
  const qs = params.toString();
  return `/templates/new${qs ? `?${qs}` : ""}`;
}

function formatPaperFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function formatQuestionNumberSummary(numbers: number[]): string {
  if (!numbers.length) return "无";
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    if (current === prev + 1) {
      prev = current;
      continue;
    }
    ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = current;
    prev = current;
  }
  ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
  return `第 ${ranges.join("、")} 题`;
}

function isSupportedExamPaperFile(file: File): boolean {
  if (/\.(docx|txt|md|pdf)$/i.test(file.name)) return true;
  return [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/pdf",
    "text/plain",
    "text/markdown"
  ].includes(file.type);
}

type PaperQuestionDraft = {
  questionType: QuestionType;
  subject: SubjectId;
  gradingParadigm: GradingParadigm;
  paperStyle?: PaperStyle;
  expectedTotalScore: string;
  questionText: string;
  referenceText: string;
  editingText: boolean;
  expanded: boolean;
};

function ExamPaperBatchImportPanel() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [paperSubject, setPaperSubject] = useState<SubjectSelection>("physics");
  const [questionNumbers, setQuestionNumbers] = useState("");
  const [parsed, setParsed] = useState<ParsedExamPaperResult | null>(null);
  const [drafts, setDrafts] = useState<Record<number, PaperQuestionDraft>>({});
  const [importResult, setImportResult] = useState<PaperBatchImportResult | null>(null);
  const [busy, setBusy] = useState<"parse" | "import" | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState("");
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    if (!busy) {
      setElapsedSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLightbox(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightbox]);

  const selectPaperFile = (next: File | undefined) => {
    if (!next) return;
    setError("");
    if (!isSupportedExamPaperFile(next)) {
      setError("请上传 Word（.docx）、PDF（.pdf）或纯文本（.txt / .md）格式的整卷文档");
      return;
    }
    if (next.size <= 0) {
      setError(`试卷文档“${next.name}”为空文件，请检查后重新选择`);
      return;
    }
    if (next.size > MAX_IMAGE_BYTES) {
      setError(`试卷文档“${next.name}”超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 上限，请精简后重试`);
      return;
    }
    setFile(next);
    setParsed(null);
    setDrafts({});
    setImportResult(null);
  };

  useWindowFilePaste({
    enabled: busy === null,
    accept: "document",
    allowMultiple: false,
    onFiles: (files) => {
      if (files[0]) selectPaperFile(files[0]);
    },
    onRejected: (message) => setError(message)
  });

  const clearPaperFile = () => {
    if (busy) return;
    setFile(null);
    setParsed(null);
    setDrafts({});
    setImportResult(null);
    setError("");
  };

  const cancelActiveRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(null);
    setError("已取消当前请求，试卷文件与已填内容仍完整保留");
  };

  const updateDraft = (questionNumber: number, patch: Partial<PaperQuestionDraft>) => {
    setDrafts((current) => {
      const existing = current[questionNumber];
      if (!existing) return current;
      return { ...current, [questionNumber]: { ...existing, ...patch } };
    });
  };

  const parsePaper = async () => {
    if (!file || !questionNumbers.trim() || busy || abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy("parse");
    setError("");
    setImportResult(null);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("questionNumbers", questionNumbers.trim());
      if (paperSubject) form.append("subject", paperSubject);
      form.append("resolveFloatingFigures", "true");
      const result = await api<ParsedExamPaperResult>("/api/documents/parse-paper", {
        method: "POST",
        body: form,
        signal: controller.signal
      });
      const nextDrafts: Record<number, PaperQuestionDraft> = {};
      for (const question of result.questions) {
        const resolvedSubject: SubjectId =
          question.detectedSubject
          ?? (paperSubject === "auto" ? (result.detectedSubject ?? "physics") : paperSubject);
        const resolvedParadigm: GradingParadigm =
          question.detectedParadigm
          ?? getRecommendedParadigm(resolvedSubject, question.questionType);
        const resolvedPaperStyle: PaperStyle | undefined =
          shouldShowPaperStyleSelector(resolvedSubject, resolvedParadigm)
            ? (question.detectedPaperStyle ?? getRecommendedPaperStyle(resolvedSubject, resolvedParadigm))
            : undefined;
        nextDrafts[question.questionNumber] = {
          questionType: question.questionType,
          subject: resolvedSubject,
          gradingParadigm: resolvedParadigm,
          paperStyle: resolvedPaperStyle,
          expectedTotalScore: question.inferredTotalScore !== undefined ? String(question.inferredTotalScore) : "",
          questionText: question.questionText,
          referenceText: question.referenceText,
          editingText: false,
          expanded: true
        };
      }
      setParsed(result);
      setDrafts(nextDrafts);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "整卷文档解析失败");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(null);
      }
    }
  };

  const runBatchImport = async () => {
    if (!file || !parsed || parsed.questions.length === 0 || busy || abortRef.current) return;
    for (const question of parsed.questions) {
      const rawScore = drafts[question.questionNumber]?.expectedTotalScore.trim() ?? "";
      if (rawScore !== "") {
        const numericScore = Number(rawScore);
        if (!Number.isFinite(numericScore) || numericScore <= 0 || numericScore > 500) {
          setError(`第 ${question.questionNumber} 题的满分设置「${rawScore}」无效，请输入 0.5 至 500 之间的正数（或留空自动识别）`);
          return;
        }
      }
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy("import");
    setError("");
    try {
      let hasExplicitMultiSubject = paperSubject !== "physics";
      const overrides: PaperBatchImportItemOverride[] = parsed.questions.map((question) => {
        const draft = drafts[question.questionNumber];
        const rawScore = draft?.expectedTotalScore.trim() ?? "";
        const numericScore = rawScore ? Number(rawScore) : undefined;
        const effectiveType = draft?.questionType ?? question.questionType;
        const effectiveSubject: SubjectId = draft?.subject ?? (paperSubject === "auto" ? (parsed.detectedSubject ?? "physics") : paperSubject);
        const effectiveParadigm: GradingParadigm = draft?.gradingParadigm ?? getRecommendedParadigm(effectiveSubject, effectiveType);
        const isDefaultPhysicsItem =
          effectiveSubject === "physics"
          && effectiveParadigm === getRecommendedParadigm("physics", effectiveType)
          && !draft?.paperStyle;
        if (!isDefaultPhysicsItem) {
          hasExplicitMultiSubject = true;
        }
        const override: PaperBatchImportItemOverride = {
          questionNumber: question.questionNumber,
          questionType: effectiveType,
          ...(!isDefaultPhysicsItem || paperSubject !== "physics"
            ? {
                subject: effectiveSubject,
                gradingParadigm: effectiveParadigm,
                ...(draft?.paperStyle ? { paperStyle: draft.paperStyle } : {})
              }
            : {})
        };
        if (numericScore !== undefined && Number.isFinite(numericScore) && numericScore > 0) {
          override.expectedTotalScore = roundRubricScore(numericScore);
        }
        if (draft && draft.questionText !== question.questionText) {
          override.questionText = draft.questionText;
        }
        if (draft && draft.referenceText !== question.referenceText) {
          override.referenceText = draft.referenceText;
        }
        return override;
      });

      const form = new FormData();
      form.append("file", file, file.name);
      form.append(
        "questionNumbers",
        parsed.questions.map((item) => item.questionNumber).join("、")
      );
      if (hasExplicitMultiSubject) {
        form.append("subject", paperSubject);
      }
      form.append("overrides", JSON.stringify(overrides));
      const result = await api<PaperBatchImportResult>("/api/templates/import-paper", {
        method: "POST",
        body: form,
        signal: controller.signal
      });
      setImportResult(result);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "批量生成评分标准失败");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(null);
      }
    }
  };

  const step1Done = Boolean(parsed);
  const step2Done = Boolean(importResult && importResult.importedCount > 0);
  const canParse = Boolean(file && questionNumbers.trim()) && busy === null;
  const matchedCount = parsed?.questions.length ?? 0;

  return (
    <div className="paper-import-flow">
      <nav className="desktop-template-create-progress" aria-label="整卷批量导入进度">
        <span className={step1Done ? "complete" : "active"}>
          {step1Done ? <Check size={14} /> : "1"} 上传整卷并输入题号
        </span>
        <i />
        <span className={step2Done ? "complete" : step1Done ? "active" : ""}>
          {step2Done ? <Check size={14} /> : "2"} 核对拆题与纯题图
        </span>
        <i />
        <span className={step2Done ? "complete" : matchedCount > 0 ? "active" : ""}>
          {step2Done ? <Check size={14} /> : "3"} 一键生成并入库
        </span>
      </nav>

      {error && (
        <div className="desktop-error-state" role="alert">
          <AlertTriangle size={17} />
          <span>{error}</span>
          {/模型配置|API Key|模型/.test(error) && <a href="/models?electron=1">检查教师模型</a>}
        </div>
      )}

      <section className="desktop-section">
        <div className="desktop-section-heading">
          <div>
            <span>步骤 1</span>
            <h2>上传整卷文档并输入题号</h2>
            <p className="desktop-section-description">
              上传同时包含原题与参考答案、赋分细则的整份试卷，指定需要批改的题号后，系统会自动拆出各题公式、答案并匹配对应纯题图。
            </p>
          </div>
          <span className="desktop-status-label">支持拖拽 · 点击 · Ctrl+V 粘贴 DOCX / PDF / TXT / MD</span>
        </div>

        <div className="paper-import-setup-grid">
          <div
            className={`paper-dropzone ${file ? "has-file" : "empty"} ${dragActive ? "drag-active" : ""}`}
            onClick={() => { if (!file && !busy) fileInputRef.current?.click(); }}
            onDragOver={(event) => {
              event.preventDefault();
              if (!dragActive) setDragActive(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragActive(false);
              if (busy) return;
              const dropped = event.dataTransfer.files?.[0];
              if (dropped) selectPaperFile(dropped);
            }}
          >
            <input
              ref={fileInputRef}
              hidden
              type="file"
              accept=".docx,.txt,.md,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf,text/plain,text/markdown"
              onChange={(event) => {
                selectPaperFile(event.target.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
            {file ? (
              <>
                <div className="paper-selected-file">
                  <div className="paper-dropzone-icon"><FileText size={20} /></div>
                  <div className="paper-selected-file-meta">
                    <strong>{file.name}</strong>
                    <span>
                      <span>{formatPaperFileSize(file.size)}</span>
                      <span>·</span>
                      <span>已就绪，可按题号解析（也可按 Ctrl+V 直接替换）</span>
                    </span>
                  </div>
                </div>
                <div className="paper-selected-file-actions">
                  <button
                    type="button"
                    className="desktop-secondary-action"
                    disabled={busy !== null}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} />更换试卷文档
                  </button>
                  <button
                    type="button"
                    className="desktop-secondary-action"
                    disabled={busy !== null}
                    onClick={clearPaperFile}
                  >
                    <Trash2 size={14} />移除
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="paper-dropzone-icon"><Upload size={20} /></div>
                <div className="paper-dropzone-empty-title">拖拽、点击选择，或选中窗口后按 Ctrl+V 粘贴整卷文档</div>
                <div className="paper-dropzone-empty-hint">
                  推荐使用含原题与参考答案的 Word（.docx）文档，数学公式与浮动插图可自动还原并匹配到对应题号。
                </div>
              </>
            )}
          </div>

          <div className="paper-qnum-panel">
            <div className="paper-subject-field">
              <label className="paper-qnum-label" htmlFor="paper-import-subject">
                <span>整卷所属学科</span>
                <small>支持 9 科或自动识别</small>
              </label>
              <select
                id="paper-import-subject"
                className="paper-subject-select"
                aria-label="选择整卷所属学科"
                value={paperSubject}
                disabled={busy !== null}
                onChange={(event) => setPaperSubject(event.target.value as SubjectSelection)}
              >
                <option value="auto">自动识别（按试卷关键词）</option>
                <optgroup label="理科">
                  {STEM_SUBJECT_IDS.map((id) => <option key={id} value={id}>{SUBJECT_UI_META[id].displayName}</option>)}
                </optgroup>
                <optgroup label="文科">
                  {HUMANITIES_SUBJECT_IDS.map((id) => <option key={id} value={id}>{SUBJECT_UI_META[id].displayName}</option>)}
                </optgroup>
              </select>
            </div>
            <label className="paper-qnum-label" htmlFor="paper-import-qnums">
              <span>目标题号</span>
              <small>支持多题与区间</small>
            </label>
            <input
              id="paper-import-qnums"
              className="paper-qnum-input"
              value={questionNumbers}
              disabled={busy !== null}
              placeholder="例如：9、10、11、16 或 9-11、16"
              onChange={(event) => setQuestionNumbers(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && canParse) {
                  event.preventDefault();
                  void parsePaper();
                }
              }}
            />
            <p className="paper-qnum-help">
              可用顿号、逗号、空格分隔单个题号，或用短横线表示连续区间；仅拆取你指定的题目，不影响卷内其他题。
            </p>
            <div className="paper-qnum-actions">
              {busy === "parse" && (
                <button type="button" className="desktop-secondary-action" onClick={cancelActiveRequest}>
                  <X size={14} />取消
                </button>
              )}
              <button
                type="button"
                className="desktop-save-button"
                disabled={!canParse}
                onClick={() => void parsePaper()}
              >
                {busy === "parse" ? <LoaderCircle className="spin" size={15} /> : <Search size={15} />}
                {busy === "parse"
                  ? `正在解析试卷与匹配题图 · ${elapsedSeconds}s`
                  : parsed
                    ? "重新解析试卷与匹配题图"
                    : "解析试卷与匹配题图"}
              </button>
            </div>
          </div>
        </div>
      </section>

      {parsed && (
        <section className="desktop-section">
          <div className="desktop-section-heading">
            <div>
              <span>步骤 2</span>
              <h2>核对拆题结果（题干公式、参考答案、纯题图与分值）</h2>
              <p className="desktop-section-description">
                请核对各题题型、满分与纯题图归属；如需微调题干或参考答案文字，可点击对应卡片右上角的“编辑文本”。
              </p>
            </div>
            <span className="desktop-status-label active">
              已识别试卷共 {parsed.availableQuestionNumbers.length} 题 · 本次选中 {parsed.questions.length} 题
            </span>
          </div>

          <div className="paper-review-summary-strip">
            <strong className="paper-review-title"><MathText value={parsed.paperTitle || parsed.fileName} detectUnwrappedLatex /></strong>
            <span className="paper-review-stat-pill">
              卷内题号：{formatQuestionNumberSummary(parsed.availableQuestionNumbers)}
            </span>
            <span className="paper-review-stat-pill primary">
              本次核对 {parsed.questions.length} 题
            </span>
          </div>

          {parsed.missingQuestionNumbers.length > 0 && (
            <div className="desktop-template-warning">
              <AlertTriangle size={17} />
              <div>
                <strong>部分指定题号未在试卷中找到</strong>
                <p>
                  未找到：第 {parsed.missingQuestionNumbers.join("、")} 题。当前文档已识别的题号为 {formatQuestionNumberSummary(parsed.availableQuestionNumbers)}，请检查题号后重新解析。
                </p>
              </div>
            </div>
          )}

          {(() => {
            const visibleWarnings =
              parsed.missingQuestionNumbers.length > 0
                ? parsed.warnings.filter((warning) => !/以下题号未在试卷中找到/.test(warning))
                : parsed.warnings;
            if (visibleWarnings.length === 0) return null;
            return (
              <div className="desktop-template-warning">
                <AlertTriangle size={17} />
                <div>
                  <strong>试卷解析提示</strong>
                  {visibleWarnings.map((warning, idx) => (
                    <p key={`${warning}-${idx}`}><MathText value={warning} detectUnwrappedLatex /></p>
                  ))}
                </div>
              </div>
            );
          })()}

          {parsed.questions.length === 0 ? (
            <div className="desktop-figure-strip-empty" style={{ marginTop: 14, borderRadius: 8, border: "1px solid var(--desktop-line)" }}>
              未匹配到任何可导入的题目，请核对上方输入的目标题号并重新解析。
            </div>
          ) : (
            <>
              <div className="paper-question-list">
                {parsed.questions.map((question: ParsedExamPaperQuestion) => {
                  const fallbackSubj: SubjectId = question.detectedSubject ?? (paperSubject === "auto" ? (parsed.detectedSubject ?? "physics") : paperSubject);
                  const fallbackParadigm: GradingParadigm = question.detectedParadigm ?? getRecommendedParadigm(fallbackSubj, question.questionType);
                  const draft = drafts[question.questionNumber] ?? {
                    questionType: question.questionType,
                    subject: fallbackSubj,
                    gradingParadigm: fallbackParadigm,
                    paperStyle: question.detectedPaperStyle,
                    expectedTotalScore: question.inferredTotalScore !== undefined ? String(question.inferredTotalScore) : "",
                    questionText: question.questionText,
                    referenceText: question.referenceText,
                    editingText: false,
                    expanded: true
                  };
                  const supportedParadigms = getSupportedParadigmsForSubject(draft.subject);
                  const extraParadigms = GRADING_PARADIGMS.filter((p) => !supportedParadigms.includes(p));
                  const showPaperStyle = shouldShowPaperStyleSelector(draft.subject, draft.gradingParadigm);
                  return (
                    <article key={question.questionNumber} className="paper-question-card">
                      <header className="paper-question-card-header">
                        <div className="paper-question-card-title-group">
                          <span className="paper-qnum-badge">第 {question.questionNumber} 题</span>
                          <SubjectBadge subject={draft.subject} size="compact" />
                          {question.sectionTitle && (
                            <span className="paper-meta-tag" title={question.sectionTitle}>
                              {question.sectionTitle}
                            </span>
                          )}
                          <span className={`paper-meta-tag ${question.figures.length > 0 ? "figure" : ""}`}>
                            <ImagePlus size={12} />
                            {question.figures.length > 0 ? `${question.figures.length} 张纯题图` : "无配图"}
                          </span>
                          <span className={`paper-meta-tag ${question.hasReferenceAnswer ? "ok" : "warn"}`}>
                            {question.hasReferenceAnswer ? "已匹配参考答案" : "未匹配参考答案"}
                          </span>
                          {question.inferredPerBlankScore !== undefined && (
                            <span className="paper-meta-tag">
                              每空 {question.inferredPerBlankScore} 分
                            </span>
                          )}
                        </div>

                        <div className="paper-question-card-controls">
                          <div className="paper-type-toggle" role="group" aria-label={`第 ${question.questionNumber} 题题型`}>
                            <button
                              type="button"
                              className={draft.questionType === "small" ? "active" : ""}
                              disabled={busy !== null}
                              onClick={() => {
                                const nextParadigm = getRecommendedParadigm(draft.subject, "small");
                                updateDraft(question.questionNumber, {
                                  questionType: "small",
                                  gradingParadigm: nextParadigm,
                                  paperStyle: shouldShowPaperStyleSelector(draft.subject, nextParadigm)
                                    ? getRecommendedPaperStyle(draft.subject, nextParadigm)
                                    : undefined
                                });
                              }}
                            >
                              小题
                            </button>
                            <button
                              type="button"
                              className={draft.questionType === "large" ? "active" : ""}
                              disabled={busy !== null}
                              onClick={() => {
                                const nextParadigm = getRecommendedParadigm(draft.subject, "large");
                                updateDraft(question.questionNumber, {
                                  questionType: "large",
                                  gradingParadigm: nextParadigm,
                                  paperStyle: shouldShowPaperStyleSelector(draft.subject, nextParadigm)
                                    ? getRecommendedPaperStyle(draft.subject, nextParadigm)
                                    : undefined
                                });
                              }}
                            >
                              大题
                            </button>
                          </div>

                          <label className="paper-score-input">
                            <span>满分</span>
                            <input
                              type="number"
                              min={0.5}
                              max={500}
                              step={0.5}
                              disabled={busy !== null}
                              aria-label={`第 ${question.questionNumber} 题满分`}
                              value={draft.expectedTotalScore}
                              placeholder="自动"
                              onChange={(event) => updateDraft(question.questionNumber, { expectedTotalScore: event.target.value })}
                            />
                            <em>分</em>
                          </label>

                          <button
                            type="button"
                            className={`paper-card-icon-btn ${draft.editingText ? "active" : ""}`}
                            disabled={busy !== null}
                            onClick={() => updateDraft(question.questionNumber, { editingText: !draft.editingText, expanded: true })}
                          >
                            {draft.editingText ? <Eye size={13} /> : <SlidersHorizontal size={13} />}
                            {draft.editingText ? "公式预览" : "编辑文本"}
                          </button>

                          <button
                            type="button"
                            className="paper-card-icon-btn"
                            aria-expanded={draft.expanded}
                            onClick={() => updateDraft(question.questionNumber, { expanded: !draft.expanded })}
                          >
                            <span>{draft.expanded ? "收起" : "展开"}</span>
                            <ChevronDown size={13} className={`chevron ${draft.expanded ? "open" : ""}`} />
                          </button>
                        </div>
                      </header>

                      <div className="paper-question-subject-bar">
                        <label className="paper-subject-bar-field">
                          <span>学科</span>
                          <select
                            className="paper-inline-select"
                            aria-label={`第 ${question.questionNumber} 题所属学科`}
                            value={draft.subject}
                            disabled={busy !== null}
                            onChange={(event) => {
                              const nextSubject = event.target.value as SubjectId;
                              const nextParadigm = getRecommendedParadigm(nextSubject, draft.questionType);
                              const nextPaperStyle = shouldShowPaperStyleSelector(nextSubject, nextParadigm)
                                ? getRecommendedPaperStyle(nextSubject, nextParadigm)
                                : undefined;
                              updateDraft(question.questionNumber, {
                                subject: nextSubject,
                                gradingParadigm: nextParadigm,
                                paperStyle: nextPaperStyle
                              });
                            }}
                          >
                            <optgroup label="理科">
                              {STEM_SUBJECT_IDS.map((id) => <option key={id} value={id}>{SUBJECT_UI_META[id].displayName}</option>)}
                            </optgroup>
                            <optgroup label="文科">
                              {HUMANITIES_SUBJECT_IDS.map((id) => <option key={id} value={id}>{SUBJECT_UI_META[id].displayName}</option>)}
                            </optgroup>
                          </select>
                        </label>

                        <label className="paper-subject-bar-field">
                          <span>评分方式</span>
                          <select
                            className="paper-inline-select"
                            aria-label={`第 ${question.questionNumber} 题评分方式`}
                            value={draft.gradingParadigm}
                            disabled={busy !== null}
                            onChange={(event) => {
                              const nextParadigm = event.target.value as GradingParadigm;
                              const nextPaperStyle = shouldShowPaperStyleSelector(draft.subject, nextParadigm)
                                ? (draft.paperStyle ?? getRecommendedPaperStyle(draft.subject, nextParadigm))
                                : undefined;
                              updateDraft(question.questionNumber, {
                                gradingParadigm: nextParadigm,
                                paperStyle: nextPaperStyle
                              });
                            }}
                          >
                            <optgroup label={`${SUBJECT_UI_META[draft.subject].displayName}常用方式`}>
                              {supportedParadigms.map((p) => <option key={p} value={p}>{PARADIGM_UI_META[p].label}</option>)}
                            </optgroup>
                            {extraParadigms.length > 0 && (
                              <optgroup label="其他方式">
                                {extraParadigms.map((p) => <option key={p} value={p}>{PARADIGM_UI_META[p].label}</option>)}
                              </optgroup>
                            )}
                          </select>
                        </label>

                        {showPaperStyle && (
                          <label className="paper-subject-bar-field">
                            <span>答题纸样式</span>
                            <select
                              className="paper-inline-select"
                              aria-label={`第 ${question.questionNumber} 题答题纸样式`}
                              value={draft.paperStyle ?? getRecommendedPaperStyle(draft.subject, draft.gradingParadigm)}
                              disabled={busy !== null}
                              onChange={(event) => updateDraft(question.questionNumber, { paperStyle: event.target.value as PaperStyle })}
                            >
                              {PAPER_STYLES.map((style) => (
                                <option key={style} value={style}>{PAPER_STYLE_UI_META[style].label}</option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>

                      {question.warnings.length > 0 && (
                        <div className="paper-question-warnings">
                          {question.warnings.map((warning, idx) => (
                            <span key={`${warning}-${idx}`}>提示：<MathText value={warning} detectUnwrappedLatex /></span>
                          ))}
                        </div>
                      )}

                      {draft.expanded && (
                        <div className="paper-question-card-body">
                          <div className="paper-question-columns">
                            <div className="paper-question-pane">
                              <div className="paper-question-pane-label">
                                <span>题目原文</span>
                              </div>
                              {draft.editingText ? (
                                <>
                                  <textarea
                                    value={draft.questionText}
                                    disabled={busy !== null}
                                    placeholder="在此修正或补充题干文字（数学公式使用 $...$ 或 $$...$$）"
                                    onChange={(event) => updateDraft(question.questionNumber, { questionText: event.target.value })}
                                  />
                                  <MaterialFormulaPreview text={draft.questionText} subject={draft.subject} />
                                </>
                              ) : (
                                <div className={`paper-formula-surface ${draft.questionText.trim() ? "" : "is-empty"}`}>
                                  <RichFormulaText value={draft.questionText.trim() || "（暂未提取到题干文字）"} subject={draft.subject} />
                                </div>
                              )}
                            </div>

                            <div className="paper-question-pane">
                              <div className="paper-question-pane-label">
                                <span>参考答案与赋分</span>
                              </div>
                              {draft.editingText ? (
                                <>
                                  <textarea
                                    value={draft.referenceText}
                                    disabled={busy !== null}
                                    placeholder="在此修正或补充参考答案与给分细则"
                                    onChange={(event) => updateDraft(question.questionNumber, { referenceText: event.target.value })}
                                  />
                                  <MaterialFormulaPreview text={draft.referenceText} subject={draft.subject} />
                                </>
                              ) : (
                                <div className={`paper-formula-surface ${draft.referenceText.trim() ? "" : "is-empty"}`}>
                                  <RichFormulaText value={draft.referenceText.trim() || "（未匹配到参考答案，可点击右上角“编辑文本”手动补充）"} subject={draft.subject} />
                                </div>
                              )}
                            </div>
                          </div>

                          {question.figures.length > 0 && (
                            <div className="paper-figures-strip">
                              <div className="paper-figures-strip-header">
                                <ImagePlus size={14} />
                                <strong>本题纯题图（{question.figures.length} 张）</strong>
                                <span>点击缩略图放大核对装置与坐标标注</span>
                              </div>
                              <div className="paper-figure-grid">
                                {question.figures.map((figure, idx) => {
                                  const dataUrl = `data:${figure.mimeType || "image/png"};base64,${figure.base64}`;
                                  const caption = `第 ${question.questionNumber} 题 · 图 ${idx + 1}`;
                                  return (
                                    <button
                                      key={`${question.questionNumber}-${figure.fileName}-${idx}`}
                                      type="button"
                                      className="paper-figure-thumb"
                                      title="点击放大查看纯题图"
                                      onClick={() => setLightbox({ url: dataUrl, name: caption })}
                                    >
                                      <img src={dataUrl} alt={caption} />
                                      <span>{caption}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              <div className="paper-import-commit-bar">
                <div className="paper-import-commit-info">
                  <strong>
                    {busy === "import"
                      ? `正在批量生成并保存 ${matchedCount} 道题的评分标准 · 已用时 ${elapsedSeconds}s`
                      : `已核对 ${matchedCount} 道题，准备一键生成并保存到模板库`}
                  </strong>
                  <span>
                    {busy === "import"
                      ? "系统正在逐题整理规范命名、拆分小问得分点、校验总分并写入本地模板库，请稍候…"
                      : "生成过程会自动采用你上方核对后的题型、满分、文本与纯题图，全部完成后即可直接用于阅卷。"}
                  </span>
                </div>
                <div className="paper-import-commit-actions">
                  {busy === "import" && (
                    <button type="button" className="desktop-secondary-action" onClick={cancelActiveRequest}>
                      <X size={14} />取消
                    </button>
                  )}
                  <button
                    type="button"
                    className="desktop-save-button"
                    disabled={matchedCount === 0 || busy !== null}
                    onClick={() => void runBatchImport()}
                  >
                    {busy === "import" ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}
                    {busy === "import"
                      ? `正在生成并保存（${elapsedSeconds}s）…`
                      : `一键生成并保存 ${matchedCount} 题评分标准`}
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {importResult && (
        <section className="desktop-section">
          <div className="desktop-section-heading">
            <div>
              <span>步骤 3</span>
              <h2>批量导入结果</h2>
              <p className="desktop-section-description">
                已保存的评分标准已同步进入本地模板库，可点击下方链接逐题查看细则，或直接前往模板库开始批改。
              </p>
            </div>
            <div className="desktop-heading-actions">
              <a className="desktop-save-button" href="/templates?electron=1">
                <BookOpenCheck size={15} />前往模板库
              </a>
            </div>
          </div>

          <div className="paper-result-metrics">
            <div className="paper-result-metric ok">
              <span>成功保存</span>
              <strong>{importResult.importedCount} 题</strong>
            </div>
            <div className={`paper-result-metric ${importResult.failedCount > 0 ? "fail" : ""}`}>
              <span>导入失败</span>
              <strong>{importResult.failedCount} 题</strong>
            </div>
            <div className={`paper-result-metric ${importResult.missingQuestionNumbers.length > 0 ? "warn" : ""}`}>
              <span>未找到题号</span>
              <strong>{importResult.missingQuestionNumbers.length} 题</strong>
            </div>
          </div>

          {importResult.warnings.length > 0 && (
            <div className="desktop-template-warning">
              <AlertTriangle size={17} />
              <div>
                <strong>批量导入提示</strong>
                {importResult.warnings.map((warning, idx) => (
                  <p key={`${warning}-${idx}`}>{warning}</p>
                ))}
              </div>
            </div>
          )}

          <div className="paper-result-list">
            {importResult.items.map((item) => (
              <div key={item.questionNumber} className={`paper-result-item ${item.status === "failed" ? "failed" : ""}`}>
                <div className="paper-result-item-main">
                  <span className={`paper-result-status-icon ${item.status === "imported" ? "ok" : "fail"}`}>
                    {item.status === "imported" ? <Check size={14} /> : <XCircle size={14} />}
                  </span>
                  <div className="paper-result-item-body">
                    <strong>
                      {item.status === "imported" && item.template
                        ? <MathText value={item.template.title} detectUnwrappedLatex subject={item.template.subject} />
                        : `第 ${item.questionNumber} 题导入失败`}
                    </strong>
                    {item.status === "imported" && item.template ? (
                      <div className="paper-result-item-meta">
                        <SubjectBadge subject={item.template.subject} size="compact" />
                        <ParadigmBadge paradigm={item.template.gradingParadigm} questionType={item.template.questionType} subject={item.template.subject} size="compact" />
                        <span>第 {item.questionNumber} 题</span>
                        <span>·</span>
                        <span>{questionTypeLabel(item.template.questionType)}</span>
                        <span>·</span>
                        <span>满分 {item.template.totalScore} 分</span>
                        <span>·</span>
                        <span>{item.template.questionImageCount} 张纯题图</span>
                      </div>
                    ) : (
                      <p className="paper-result-item-error">{item.error || "生成或保存评分标准时出现异常"}</p>
                    )}
                    {item.warnings.length > 0 && (
                      <p className="paper-result-item-warnings">提示：<MathText value={item.warnings.join("；")} detectUnwrappedLatex /></p>
                    )}
                  </div>
                </div>
                {item.status === "imported" && item.template && (
                  <a
                    className="desktop-secondary-action"
                    href={`/templates/${encodeURIComponent(item.template.id)}?electron=1`}
                  >
                    <Eye size={14} />查看评分标准
                  </a>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {lightbox && createPortal(
        <div
          className="desktop-material-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="纯题图放大预览"
          onClick={() => setLightbox(null)}
        >
          <div className="desktop-material-lightbox-card" onClick={(event) => event.stopPropagation()}>
            <header>
              <strong>{lightbox.name}</strong>
              <button type="button" onClick={() => setLightbox(null)} aria-label="关闭预览">
                <X size={16} />
              </button>
            </header>
            <div className="desktop-material-lightbox-body">
              <img src={lightbox.url} alt={lightbox.name} />
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function TemplateCreatePage({ browser, onBindTemplate }: {
  browser?: EmbeddedBrowserState;
  onBindTemplate?: (templateId: string) => Promise<TemplateContext>;
}) {
  const [createMode, setCreateMode] = useState<TemplateCreateMode>(readTemplateCreateMode);
  const [questionText, setQuestionText] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [questionType, setQuestionType] = useState<QuestionType>(DEFAULT_QUESTION_TYPE);
  const [subject, setSubject] = useState<SubjectSelection>("physics");
  const [gradingParadigm, setGradingParadigm] = useState<ParadigmSelection>(() => getRecommendedParadigm("physics", DEFAULT_QUESTION_TYPE));
  const [paperStyle, setPaperStyle] = useState<PaperStyle | undefined>(undefined);
  const [questionNumberHint, setQuestionNumberHint] = useState("");
  const [expectedScoreInput, setExpectedScoreInput] = useState("");
  const [questionImages, setQuestionImages] = useState<TemplateMaterialImage[]>([]);
  const [referenceImages, setReferenceImages] = useState<TemplateMaterialImage[]>([]);
  const [figureImages, setFigureImages] = useState<TemplateMaterialImage[]>([]);
  const [storedQuestionText, setStoredQuestionText] = useState("");
  const [storedReferenceText, setStoredReferenceText] = useState("");
  const [previewStoredText, setPreviewStoredText] = useState(true);
  const [docWarnings, setDocWarnings] = useState<string[]>([]);
  const [rubric, setRubric] = useState<Rubric | null>(null);
  const [rubricJson, setRubricJson] = useState("");
  const [editingJson, setEditingJson] = useState(false);
  const [quickScoreEdit, setQuickScoreEdit] = useState(false);
  const [busy, setBusy] = useState<"question-document" | "reference-document" | "structure" | "refine" | "save" | "save-bind" | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState("");
  const [refinementMessage, setRefinementMessage] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const questionImagesRef = useRef<TemplateMaterialImage[]>([]);
  const referenceImagesRef = useRef<TemplateMaterialImage[]>([]);
  const figureImagesRef = useRef<TemplateMaterialImage[]>([]);
  questionImagesRef.current = questionImages;
  referenceImagesRef.current = referenceImages;
  figureImagesRef.current = figureImages;

  const pageQuestionLabel = browser?.plugin.questionLabel?.trim() || "";
  const detectedPageNumber = useMemo(() => parseQuestionNumber(pageQuestionLabel), [pageQuestionLabel]);
  const detectedPageMaxScore = browser?.plugin.maxScore;
  const canBindCurrentPage = Boolean(onBindTemplate && browser?.url && browser.url !== "about:blank");

  const hasQuestionSide = Boolean(questionText.trim() || questionImages.length > 0 || figureImages.length > 0);
  const hasReferenceSide = Boolean(referenceText.trim() || referenceImages.length > 0);
  const materialReady = hasQuestionSide || hasReferenceSide;

  useEffect(() => {
    if (busy !== "structure" && busy !== "refine") {
      setElapsedSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => () => {
    abortRef.current?.abort();
    questionImagesRef.current.forEach((image) => URL.revokeObjectURL(image.preview));
    referenceImagesRef.current.forEach((image) => URL.revokeObjectURL(image.preview));
    figureImagesRef.current.forEach((image) => URL.revokeObjectURL(image.preview));
  }, []);

  useEffect(() => {
    const syncModeFromUrl = () => {
      setCreateMode(readTemplateCreateMode());
    };
    window.addEventListener("popstate", syncModeFromUrl);
    return () => window.removeEventListener("popstate", syncModeFromUrl);
  }, []);

  const switchCreateMode = (nextMode: TemplateCreateMode) => {
    if (nextMode === createMode) return;
    setCreateMode(nextMode);
    replaceRoute(buildTemplateCreateUrl(nextMode));
  };

  const syncDraftRubric = (next: Rubric) => {
    const draft: Rubric = { ...next, questionType, status: "draft" };
    setRubric(draft);
    setRubricJson(JSON.stringify(draft, null, 2));
  };

  const invalidateRubric = () => {
    setRubric(null);
    setRubricJson("");
    setEditingJson(false);
    setQuickScoreEdit(false);
    setRefinementMessage("");
    setStoredQuestionText("");
    setStoredReferenceText("");
    setFigureImages((prev) => {
      prev.filter((image) => image.source === "extracted").forEach((image) => URL.revokeObjectURL(image.preview));
      return prev.filter((image) => image.source !== "extracted");
    });
  };

  const addFigureFiles = (files: File[], source: "upload" | "paste") => {
    const appended: TemplateMaterialImage[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      preview: URL.createObjectURL(file),
      source
    }));
    setFigureImages((prev) => [...prev, ...appended]);
  };

  const removeFigureImage = (id: string) => {
    setFigureImages((prev) => {
      const target = prev.find((image) => image.id === id);
      if (target) URL.revokeObjectURL(target.preview);
      return prev.filter((image) => image.id !== id);
    });
  };

  const changeQuestionType = (next: QuestionType) => {
    if (next === questionType) return;
    setQuestionType(next);
    if (subject !== "auto") {
      const nextParadigm = getRecommendedParadigm(subject, next);
      setGradingParadigm(nextParadigm);
      setPaperStyle(
        shouldShowPaperStyleSelector(subject, nextParadigm)
          ? getRecommendedPaperStyle(subject, nextParadigm)
          : undefined
      );
    }
    if (rubric) invalidateRubric();
  };
  const changeSubjectProfile = (next: {
    subject: SubjectSelection;
    gradingParadigm: ParadigmSelection;
    paperStyle?: PaperStyle;
  }) => {
    setSubject(next.subject);
    setGradingParadigm(next.gradingParadigm);
    setPaperStyle(next.paperStyle);
    if (rubric && next.subject !== "auto") {
      const resolvedParadigm = next.gradingParadigm === "auto"
        ? getRecommendedParadigm(next.subject, rubric.questionType)
        : next.gradingParadigm;
      const updatedRubric: Rubric = {
        ...rubric,
        subject: next.subject,
        gradingParadigm: resolvedParadigm,
        ...(next.paperStyle ? { paperStyle: next.paperStyle } : { paperStyle: undefined })
      };
      if (!next.paperStyle) delete updatedRubric.paperStyle;
      syncDraftRubric(updatedRubric);
    }
  };
  const updateQuestionText = (value: string) => { setQuestionText(value); if (rubric) invalidateRubric(); };
  const updateReferenceText = (value: string) => { setReferenceText(value); if (rubric) invalidateRubric(); };
  const updateQuestionImages = (value: TemplateMaterialImage[]) => { setQuestionImages(value); if (rubric) invalidateRubric(); };
  const updateReferenceImages = (value: TemplateMaterialImage[]) => { setReferenceImages(value); if (rubric) invalidateRubric(); };

  const cancelActiveModelCall = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(null);
    setError("已取消当前生成请求，材料仍完整保留");
  };

  const extractDocument = async (file: File, target: "question" | "reference") => {
    setBusy(target === "question" ? "question-document" : "reference-document");
    setError("");
    try {
      const result = await uploadDocument(file);
      const images = target === "question" ? questionImages : referenceImages;
      const imported = importedMaterialImages(result.images, images.length);
      if (result.warnings.length) {
        setDocWarnings((prev) => [...new Set([...prev, ...result.warnings])]);
      }
      if (target === "question") {
        if (result.text) updateQuestionText([questionText.trim(), result.text].filter(Boolean).join("\n\n"));
        if (imported.length) updateQuestionImages([...images, ...imported]);
      } else {
        if (result.text) updateReferenceText([referenceText.trim(), result.text].filter(Boolean).join("\n\n"));
        if (imported.length) updateReferenceImages([...images, ...imported]);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "文档内容提取失败");
    } finally {
      setBusy(null);
    }
  };

  useWindowFilePaste({
    enabled: createMode === "single" && busy === null && !editingJson,
    accept: "all",
    allowMultiple: true,
    onFiles: (files) => {
      const docFile = files.find(isSupportedDocumentFile);
      const imgFiles = files.filter(isSupportedImageFile);
      if (docFile) {
        const target: "question" | "reference" = questionText.trim() && !referenceText.trim() ? "reference" : "question";
        void extractDocument(docFile, target);
      }
      if (imgFiles.length > 0) {
        const oversized = imgFiles.find((item) => item.size > MAX_IMAGE_BYTES);
        if (oversized) {
          setError(`图片“${oversized.name}”超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 安全上限`);
          return;
        }
        if (rubric) {
          const available = Math.max(0, 10 - figureImages.length);
          if (available <= 0) {
            setError("纯题图已达 10 张上限");
          } else {
            addFigureFiles(imgFiles.slice(0, available), "paste");
          }
          return;
        }
        const available = Math.max(0, MAX_RUBRIC_MATERIAL_IMAGES - questionImages.length);
        if (available <= 0) {
          setError(`题目原文图片已达 ${MAX_RUBRIC_MATERIAL_IMAGES} 张上限`);
          return;
        }
        const appended: TemplateMaterialImage[] = imgFiles.slice(0, available).map((file) => ({
          id: crypto.randomUUID(),
          file,
          preview: URL.createObjectURL(file),
          source: "paste"
        }));
        updateQuestionImages([...questionImages, ...appended]);
      }
    },
    onRejected: (message) => setError(message)
  });

  const structure = async () => {
    if (!materialReady) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy("structure");
    setError("");
    try {
      const form = new FormData();
      form.append("questionText", questionText.trim());
      form.append("referenceText", referenceText.trim());
      form.append("questionType", questionType);
      const isDefaultLegacyPhysics =
        subject === "physics"
        && gradingParadigm === getRecommendedParadigm("physics", questionType)
        && !paperStyle;
      if (!isDefaultLegacyPhysics) {
        form.append("subject", subject);
        form.append("gradingParadigm", gradingParadigm);
        if (paperStyle) form.append("paperStyle", paperStyle);
      }
      if (questionNumberHint.trim()) form.append("questionNumberHint", questionNumberHint.trim());
      if (pageQuestionLabel) form.append("pageQuestionLabel", pageQuestionLabel);
      if (expectedScoreInput.trim()) form.append("expectedTotalScore", expectedScoreInput.trim());
      questionImages.forEach((image) => form.append("questionImages", image.file, image.file.name));
      referenceImages.forEach((image) => form.append("referenceImages", image.file, image.file.name));
      figureImages.forEach((image) => form.append("figureImages", image.file, image.file.name));
      const generated = await api<StructuredRubricResult>("/api/rubrics/structure", {
        method: "POST",
        body: form,
        signal: controller.signal
      });
      const { extractedFigures = [], ...rubricOnly } = generated;
      if (rubricOnly.subject) setSubject(rubricOnly.subject);
      if (rubricOnly.gradingParadigm) setGradingParadigm(rubricOnly.gradingParadigm);
      setPaperStyle(rubricOnly.paperStyle);
      syncDraftRubric(rubricOnly);
      const nextQuestionText = !isPlaceholderMaterialText(rubricOnly.recognizedQuestionText)
        ? rubricOnly.recognizedQuestionText!.trim()
        : (!isPlaceholderMaterialText(questionText) ? questionText.trim() : "");
      const nextReferenceText = !isPlaceholderMaterialText(rubricOnly.recognizedReferenceText)
        ? rubricOnly.recognizedReferenceText!.trim()
        : (!isPlaceholderMaterialText(referenceText) ? referenceText.trim() : "");
      setStoredQuestionText(nextQuestionText);
      setStoredReferenceText(nextReferenceText);
      setPreviewStoredText(Boolean(nextQuestionText || nextReferenceText));
      const nextExtracted = extractedFigures.map(extractedFigureToMaterialImage);
      setFigureImages((prev) => {
        prev.filter((image) => image.source === "extracted").forEach((image) => URL.revokeObjectURL(image.preview));
        const manual = prev.filter((image) => image.source !== "extracted");
        const combined = [...manual, ...nextExtracted];
        if (combined.length > 10) {
          combined.slice(10).forEach((overflow) => URL.revokeObjectURL(overflow.preview));
        }
        return combined.slice(0, 10);
      });
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "评分标准生成失败");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(null);
      }
    }
  };

  const normalizeDraftTitle = () => {
    if (!rubric) return;
    const nextTitle = composeCanonicalRubricTitle({
      explicitQuestionNumber: questionNumberHint,
      rawTitle: rubric.title,
      recognizedQuestionText: rubric.recognizedQuestionText,
      questionText,
      referenceText,
      subquestionHints: rubric.subquestions.flatMap((sq) => [sq.id, sq.title]),
      pageQuestionLabel,
      questionType,
      totalScore: rubric.totalScore,
      subquestions: rubric.subquestions
    });
    syncDraftRubric({ ...rubric, title: nextTitle });
  };

  const updatePointScore = (subIdx: number, ptIdx: number, rawValue: string) => {
    if (!rubric) return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 200) return;
    const score = roundRubricScore(parsed);
    const nextSubquestions = rubric.subquestions.map((sub, sIndex) => {
      if (sIndex !== subIdx) return sub;
      const nextPoints = sub.scorePoints.map((pt, pIndex) => (pIndex === ptIdx ? { ...pt, score } : pt));
      const nextMax = roundRubricScore(nextPoints.reduce((sum, pt) => sum + pt.score, 0));
      return { ...sub, maxScore: nextMax, scorePoints: nextPoints };
    });
    const nextTotal = roundRubricScore(nextSubquestions.reduce((sum, sub) => sum + sub.maxScore, 0));
    syncDraftRubric({
      ...rubric,
      totalScore: nextTotal,
      subquestions: nextSubquestions,
      warnings: rubric.warnings.filter((w) => !/(?:满分合计|评分点合计).*不一致/.test(w))
    });
  };

  const applyJson = () => {
    try {
      const next = JSON.parse(rubricJson) as Rubric;
      if (!next.title || !Array.isArray(next.subquestions) || !Number.isFinite(next.totalScore)) throw new Error("评分标准缺少标题、总分或小问");
      if (next.questionType !== questionType) throw new Error("JSON 中的题型与上方选择不一致，请先切换题型后再应用");
      syncDraftRubric(next);
      setEditingJson(false);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "JSON 格式无效");
    }
  };

  const refine = async (instruction: string) => {
    if (!rubric) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy("refine");
    setError("");
    setRefinementMessage("");
    try {
      const next = await api<Rubric>("/api/rubrics/refine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rubric,
          instruction,
          allowStructureAdjustment: true,
          pageQuestionLabel: pageQuestionLabel || undefined
        }),
        signal: controller.signal
      });
      syncDraftRubric(next);
      setEditingJson(false);
      setRefinementMessage("已按补充要求更新草稿，请核对后保存");
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "评分细节补充失败");
      throw reason;
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(null);
      }
    }
  };

  const saveTemplate = async (bindAfterSave = false) => {
    if (!rubric) return;
    setBusy(bindAfterSave ? "save-bind" : "save");
    setError("");
    try {
      const effectiveQuestionText = storedQuestionText.trim()
        || (!isPlaceholderMaterialText(questionText) ? questionText.trim() : "");
      const effectiveReferenceText = storedReferenceText.trim()
        || (!isPlaceholderMaterialText(referenceText) ? referenceText.trim() : "");
      const isExplicitMultiSubject =
        rubric.subject !== undefined
        || rubric.gradingParadigm !== undefined
        || rubric.paperStyle !== undefined
        || (subject !== "auto" && subject !== "physics")
        || (gradingParadigm !== "auto" && gradingParadigm !== getRecommendedParadigm("physics", questionType))
        || Boolean(paperStyle);
      const savedRubric: Rubric = {
        ...rubric,
        questionType,
        ...(isExplicitMultiSubject
          ? {
              subject: rubric.subject ?? (subject !== "auto" ? subject : "physics"),
              gradingParadigm: rubric.gradingParadigm ?? (gradingParadigm !== "auto" ? gradingParadigm : getRecommendedParadigm(subject !== "auto" ? subject : "physics", questionType)),
              ...(rubric.paperStyle ?? paperStyle ? { paperStyle: rubric.paperStyle ?? paperStyle } : {})
            }
          : {}),
        status: "saved",
        ...(effectiveQuestionText ? { recognizedQuestionText: effectiveQuestionText } : {}),
        ...(effectiveReferenceText ? { recognizedReferenceText: effectiveReferenceText } : {})
      };
      const form = new FormData();
      form.append("questionText", effectiveQuestionText);
      form.append("referenceText", effectiveReferenceText);
      form.append("rubric", JSON.stringify(savedRubric));
      figureImages.forEach((image) => form.append("figureImages", image.file, image.file.name));
      const saved = await api<GradingTemplateSummary>("/api/templates", { method: "POST", body: form });
      if (bindAfterSave && onBindTemplate) {
        try {
          await onBindTemplate(saved.id);
          pushRoute("/jobs/current?electron=1");
          return;
        } catch (bindErr) {
          const msg = bindErr instanceof Error ? bindErr.message : "自动绑定当前阅卷页未通过";
          window.alert(`评分标准已成功保存，但尚未绑定当前阅卷页：\n${msg}\n\n即将进入模板详情页。`);
        }
      }
      pushRoute(`/templates/${encodeURIComponent(saved.id)}?electron=1`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "评分标准保存失败");
      setBusy(null);
    }
  };

  const titleIsCanonical = rubric ? isCanonicalRubricTitle(rubric.title) : false;
  const extractedRubricNumber = rubric ? parseQuestionNumber(rubric.title) : undefined;

  return <div className="desktop-page-body desktop-template-create">
    <div className="paper-mode-switcher" role="tablist" aria-label="评分标准录入方式">
      <div className="paper-mode-segmented">
        <button
          type="button"
          role="tab"
          aria-selected={createMode === "single"}
          className={createMode === "single" ? "active" : ""}
          onClick={() => switchCreateMode("single")}
        >
          <FileCheck2 size={15} />
          <span>单题录入</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={createMode === "paper"}
          className={createMode === "paper" ? "active" : ""}
          onClick={() => switchCreateMode("paper")}
        >
          <ListChecks size={15} />
          <span>整卷按题号批量导入</span>
        </button>
      </div>
      <p className="paper-mode-switcher-hint">
        {createMode === "paper"
          ? "上传整份试卷与参考答案文档，按题号一次拆题、核对公式与题图并批量入库。"
          : "支持单题文字、整页截图或文档导入，生成并微调单道题的评分标准。"}
      </p>
    </div>
    {createMode === "paper" ? <ExamPaperBatchImportPanel /> : <>
    <nav className="desktop-template-create-progress" aria-label="新建评分标准进度"><span className="complete"><Check size={14} />1 导入材料</span><i /><span className={rubric ? "complete" : materialReady ? "active" : ""}>{rubric ? <Check size={14} /> : "2"} 生成与核对命名/细则</span><i /><span className={rubric ? "active" : ""}>3 保存{canBindCurrentPage ? "并用于阅卷" : ""}</span></nav>
    {error && <div className="desktop-error-state"><AlertTriangle size={17} /><span>{error}</span>{/模型配置|API Key|模型/.test(error) && <a href="/models?electron=1">检查教师模型</a>}</div>}
    {docWarnings.length > 0 && <div className="desktop-template-warning desktop-doc-warning"><AlertTriangle size={17} /><div><strong>文档导入提示</strong>{docWarnings.map((warning) => <p key={warning}><MathText value={warning} detectUnwrappedLatex /></p>)}</div><button type="button" className="desktop-secondary-action" onClick={() => setDocWarnings([])}>知道了</button></div>}
    <section className="desktop-section desktop-template-import-section">
      <div className="desktop-section-heading"><div><span>步骤 1</span><h2>导入题目与评分依据</h2><p className="desktop-section-description">系统自动提取题号并生成规范名称（格式：<strong>题号.题目考察内容的简要总结</strong>，如 <code>11.悬绳摆动、传送带传动与平抛落圆弧综合问题</code>）。</p></div><span className="desktop-status-label">支持单张综合图 · 拖拽 · Ctrl+V 截图</span></div>
      <div className="desktop-template-meta-bar">
        <fieldset className="desktop-question-type-picker"><legend>评分标准题型</legend><div className="desktop-question-type-options"><label className={questionType === "large" ? "selected" : ""}><input type="radio" name="template-question-type" checked={questionType === "large"} onChange={() => changeQuestionType("large")} /><span><strong>大题（解答 / 推导 / 简答 / 作文）</strong><small>支持分步推导、材料采点、作图或分档作文评分</small></span></label><label className={questionType === "small" ? "selected" : ""}><input type="radio" name="template-question-type" checked={questionType === "small"} onChange={() => changeQuestionType("small")} /><span><strong>小题（选择 / 填空 / 实验 / 默写）</strong><small>一空一问原子拆分，精准核对字词、化学式与数值</small></span></label></div></fieldset>
        <SubjectParadigmSelector
          idPrefix="create-template-ms"
          subject={subject}
          gradingParadigm={gradingParadigm}
          paperStyle={paperStyle}
          questionType={questionType}
          allowAuto
          disabled={busy !== null}
          onChange={changeSubjectProfile}
        />
        <div className="desktop-template-context-hints">
          <div className="desktop-template-hint-field">
            <label htmlFor="rubric-qnum-hint">题号补充（选填）</label>
            <div className="desktop-template-hint-input-row">
              <input id="rubric-qnum-hint" value={questionNumberHint} maxLength={12} placeholder={detectedPageNumber ? `截图无题号时默认用 ${detectedPageNumber}` : "原图含题号会自动识别"} onChange={(event) => { setQuestionNumberHint(event.target.value); if (rubric) invalidateRubric(); }} />
              {detectedPageNumber !== undefined && questionNumberHint.trim() !== String(detectedPageNumber) && (
                <button type="button" className="desktop-hint-fill-btn" onClick={() => { setQuestionNumberHint(String(detectedPageNumber)); if (rubric) invalidateRubric(); }}>用网页第 {detectedPageNumber} 题</button>
              )}
            </div>
            <small>{pageQuestionLabel ? `已识别当前阅卷页：${pageQuestionLabel}` : "若截图裁掉了题号，可在此直接指定（如 11）"}</small>
          </div>
          <div className="desktop-template-hint-field">
            <label htmlFor="rubric-score-hint">总分约束（选填）</label>
            <div className="desktop-template-hint-input-row">
              <input id="rubric-score-hint" type="number" min={0.5} max={500} step={0.5} value={expectedScoreInput} placeholder={detectedPageMaxScore ? `可填 ${detectedPageMaxScore}` : "未标注分值时可指定总分"} onChange={(event) => { setExpectedScoreInput(event.target.value); if (rubric) invalidateRubric(); }} />
              {detectedPageMaxScore !== undefined && expectedScoreInput.trim() !== String(detectedPageMaxScore) && (
                <button type="button" className="desktop-hint-fill-btn" onClick={() => { setExpectedScoreInput(String(detectedPageMaxScore)); if (rubric) invalidateRubric(); }}>用网页满分 {detectedPageMaxScore} 分</button>
              )}
            </div>
            <small>仅传无分值的纯答案截图时，填写总分可自动均分各空分值</small>
          </div>
        </div>
      </div>
      <div className="desktop-template-material-grid">
        <TemplateMaterialInput title="题目原文" icon={<FileText size={18} />} text={questionText} images={questionImages} subject={subject === "auto" ? rubric?.subject : subject} placeholder="粘贴题目文字或 Word/PDF 内容；若直接 Ctrl+V 粘贴整页题目截图或综合截图，生成标准时会自动转为统一文本并裁出纯题图，不保存整页截图。" busy={busy === "question-document"} onText={updateQuestionText} onImages={updateQuestionImages} onDocument={(file) => void extractDocument(file, "question")} onNotice={setError} />
        <TemplateMaterialInput title="参考答案与评分标准" icon={<FileCheck2 size={18} />} text={referenceText} images={referenceImages} subject={subject === "auto" ? rubric?.subject : subject} placeholder="粘贴参考答案与赋分细则文字；若直接 Ctrl+V 粘贴答案截图，生成标准时会自动转录为统一文本，不保存答案整图。" busy={busy === "reference-document"} onText={updateReferenceText} onImages={updateReferenceImages} onDocument={(file) => void extractDocument(file, "reference")} onNotice={setError} />
      </div>
      <QuestionFiguresStrip title="纯题图（可选，直接保存并供阅卷识图）" subtitle="可提前上传/粘贴已裁好的物理装置图、电路/光路或坐标图；若上方上传整页题目截图，生成标准时会自动裁出题图供下方核对。" images={figureImages} busy={busy !== null} onAddFiles={addFigureFiles} onRemoveImage={removeFigureImage} onNotice={setError} />
      <div className="desktop-template-generate-action">
        <div>
          <strong>
            {busy === "structure"
              ? `正在识别材料并生成结构化评分标准 · 已用时 ${elapsedSeconds}s`
              : rubric
                ? "材料已就绪，如需重跑可点击重新生成"
                : hasQuestionSide && hasReferenceSide
                  ? "题目与参考答案材料均已就绪"
                  : materialReady
                    ? "单侧材料已就绪，可直接生成（补充完整题干与赋分细则更佳）"
                    : "请至少上传一张题目/答案截图或输入文字"}
          </strong>
          <span>{busy === "structure" ? "正在转录统一文本、定位裁剪纯题图并校验各得分点分值合计…" : "截图将自动转录为统一文本并裁剪纯题图；生成后可在下方核对、调整分值与细则。"}</span>
        </div>
        <div className="desktop-template-generate-buttons">
          {busy === "structure" && <button type="button" className="desktop-secondary-action" onClick={cancelActiveModelCall}><X size={14} />取消</button>}
          <button type="button" className="desktop-save-button" disabled={!materialReady || busy !== null} onClick={() => void structure()}>{busy === "structure" ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}{busy === "structure" ? "正在生成评分标准…" : rubric ? "重新生成评分标准" : "生成评分标准"}</button>
        </div>
      </div>
    </section>
    {rubric && <section className="desktop-section desktop-template-review-section">
      <div className="desktop-section-heading">
        <div><span>步骤 2</span><h2>核对评分标准草稿</h2></div>
        <div className="desktop-template-review-actions">
          {!editingJson && <button type="button" className="desktop-secondary-action" disabled={busy !== null} onClick={() => setQuickScoreEdit((v) => !v)}><SlidersHorizontal size={14} />{quickScoreEdit ? "完成调分" : "快速调分"}</button>}
          <button type="button" className="desktop-secondary-action" disabled={busy !== null} onClick={() => setEditingJson((value) => !value)}><Code2 size={14} />{editingJson ? "返回预览" : "高级 JSON"}</button>
          <button type="button" className={canBindCurrentPage ? "desktop-secondary-action" : "desktop-save-button"} disabled={busy !== null || editingJson} onClick={() => void saveTemplate(false)}>{busy === "save" ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{busy === "save" ? "正在保存" : "保存评分标准"}</button>
          {canBindCurrentPage && <button type="button" className="desktop-save-button" disabled={busy !== null || editingJson} onClick={() => void saveTemplate(true)}>{busy === "save-bind" ? <LoaderCircle className="spin" size={15} /> : <Link2 size={15} />}{busy === "save-bind" ? "正在保存并绑定" : "保存并用于当前阅卷"}</button>}
        </div>
      </div>
      <div className="desktop-template-name-field">
        <label>
          <div className="desktop-template-name-label-row">
            <span>评分标准名称（严格格式：题号.题目考察内容的简要总结）</span>
            {titleIsCanonical ? (
              <em className="desktop-title-badge ok"><ShieldCheck size={12} />标准命名 · 第 {extractedRubricNumber} 题</em>
            ) : (
              <span className="desktop-title-fix-wrap">
                <em className="desktop-title-badge warn">建议格式：题号.简要总结</em>
                <button type="button" className="desktop-hint-fill-btn" onClick={normalizeDraftTitle}>一键规范命名</button>
              </span>
            )}
          </div>
          <input value={rubric.title} placeholder="例如：11.悬绳摆动、传送带传动与平抛落圆弧综合问题" onChange={(event) => syncDraftRubric({ ...rubric, title: event.target.value })} />
        </label>
        <div><span>总分</span><strong>{rubric.totalScore} 分</strong></div>
        <div><span>{rubric.questionType === "small" ? "拆分空数" : "小问"}</span><strong>{rubric.subquestions.length}</strong></div>
        <div><span>评分点</span><strong>{rubric.subquestions.reduce((total, item) => total + item.scorePoints.length, 0)}</strong></div>
      </div>
      <div className="ms-draft-badge-strip">
        <SubjectBadge subject={rubric.subject} />
        <ParadigmBadge paradigm={rubric.gradingParadigm} questionType={rubric.questionType} subject={rubric.subject} />
        <PaperStyleBadge paperStyle={rubric.paperStyle} />
        <span className="ms-draft-badge-note">如需调整学科、评分方式或答题纸样式，可在上方步骤 1 直接切换。</span>
      </div>
      <EssayBandMatrixMissingBanner
        rubric={rubric}
        disabled={busy !== null}
        onApplyDefaultTemplate={() => {
          const applied = applyDefaultEssayBandsToRubric(rubric);
          syncDraftRubric(applied.rubric);
          setPaperStyle(applied.rubric.paperStyle);
          setRefinementMessage(`已一键套用${applied.templateLabel}，请在下方核对各档区间与扣分项`);
        }}
        onEditCustom={() => setEditingJson(true)}
      />
      <section className="desktop-stored-materials-card">
        <header className="desktop-stored-materials-header">
          <div>
            <strong><FileText size={15} />统一存储文本与纯题图（实际输入阅卷模型）</strong>
            <p>题目与评分标准已统一转为文字存储，后续批改与学情讲评不再发送整页题目/答案截图；仅下列纯题图会随文本传给模型。</p>
          </div>
          <button type="button" className="desktop-secondary-action" disabled={busy !== null} onClick={() => setPreviewStoredText((value) => !value)}>
            {previewStoredText ? <SlidersHorizontal size={14} /> : <Eye size={14} />}
            {previewStoredText ? "编辑统一文本" : "公式渲染预览"}
          </button>
        </header>
        <div className="desktop-stored-text-grid">
          <div className="desktop-stored-text-pane">
            <span>统一题干文本</span>
            {previewStoredText ? (
              <RichFormulaText value={storedQuestionText || "（未识别到题干文本，可点击右上角切换编辑补充）"} subject={rubric.subject} />
            ) : (
              <>
                <textarea value={storedQuestionText} placeholder="在此核对或修正统一存储的题干文字（公式用 $...$ 或 $$...$$）" onChange={(event) => setStoredQuestionText(event.target.value)} />
                <MaterialFormulaPreview text={storedQuestionText} subject={rubric.subject} />
              </>
            )}
          </div>
          <div className="desktop-stored-text-pane">
            <span>统一参考答案与评分标准文本</span>
            {previewStoredText ? (
              <RichFormulaText value={storedReferenceText || "（未识别到参考答案文本，可点击右上角切换编辑补充）"} subject={rubric.subject} />
            ) : (
              <>
                <textarea value={storedReferenceText} placeholder="在此核对或修正统一存储的参考答案与评分细则文字" onChange={(event) => setStoredReferenceText(event.target.value)} />
                <MaterialFormulaPreview text={storedReferenceText} subject={rubric.subject} />
              </>
            )}
          </div>
        </div>
        <QuestionFiguresStrip
          title="将随文本保存的纯题图"
          subtitle="由截图自动裁出或手动补充；若误裁到文字区域可直接删除，也可继续粘贴/上传更清晰的纯题图。"
          images={figureImages}
          busy={busy !== null}
          onAddFiles={addFigureFiles}
          onRemoveImage={removeFigureImage}
          onNotice={setError}
        />
      </section>
      <details className="teacher-rubric-refinement"><summary><Sparkles size={14} />补充或调整评分要求（支持自然语言改分值、拆空与增补解法）<ChevronDown size={14} /></summary><RubricRefinement busy={busy === "refine"} allowStructureAdjustment message={busy === "refine" ? `正在按要求更新草稿 · 已用时 ${elapsedSeconds}s` : refinementMessage} onRefine={refine} /></details>
      {rubric.warnings.length > 0 && <div className="desktop-template-warning"><AlertTriangle size={17} /><div><strong>保存前请检查以下提示</strong>{rubric.warnings.map((warning) => <p key={warning}><MathText value={warning} detectUnwrappedLatex subject={rubric.subject} /></p>)}</div></div>}
      {editingJson ? <div className="desktop-template-json-editor"><textarea value={rubricJson} onChange={(event) => setRubricJson(event.target.value)} spellCheck={false} /><footer><button type="button" className="desktop-secondary-action" onClick={() => { setRubricJson(JSON.stringify(rubric, null, 2)); setEditingJson(false); }}>取消修改</button><button type="button" className="desktop-save-button" onClick={applyJson}><Check size={15} />应用修改</button></footer></div> : <div className="desktop-rubric-table desktop-template-rubric-preview">{rubric.subquestions.map((question, subIdx) => <div key={question.id}><header><div><strong><MathText value={prettifyInlinePhysicsLabel(formatSubquestionShortLabel(question.title, question.id, rubric.questionType))} detectUnwrappedLatex subject={rubric.subject} /></strong><span>{question.scorePoints.length} 个评分点</span></div><b>{question.maxScore} 分</b></header><FinalAnswerRulesDisplay finalAnswers={question.finalAnswers} subject={rubric.subject} /><SubquestionPolicyBar subquestion={question} rubric={rubric} />{question.scorePoints.map((point, ptIdx) => <article key={point.id}><span className="rubric-point-code">{formatTeacherPointCode(point.id, subIdx, ptIdx)}</span><div className="rubric-table-point-body"><strong><MathText value={prettifyInlinePhysicsLabel(point.title)} detectUnwrappedLatex subject={rubric.subject} /></strong>{point.description && <div className="rubric-point-desc"><RichFormulaText value={point.description} subject={rubric.subject} /></div>}{point.expected && <div className="desktop-rubric-expected"><span className="rubric-expected-label">判分依据</span><div className="rubric-expected-formula"><MathText value={point.expected} formulaByDefault subject={rubric.subject} /></div></div>}<ScorePointGuidance point={point} subject={rubric.subject} defaultOpen /></div>{quickScoreEdit ? <label className="desktop-inline-score-edit"><input type="number" min={0.5} max={200} step={0.5} aria-label={`${point.title}分值`} value={point.score} onChange={(event) => updatePointScore(subIdx, ptIdx, event.target.value)} /><span>分</span></label> : <b>{point.score} 分</b>}</article>)}</div>)}</div>}
    </section>}
    </>}
  </div>;
}

function ManualTemplateGrade({ templateId, disableWindowPaste = false }: {
  templateId: string;
  disableWindowPaste?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [studentId, setStudentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const selectFile = (next: File | undefined) => {
    setError("");
    if (!next) return;
    if (!isSupportedImageFile(next)) {
      setError("请选择 JPG、PNG 或 WEBP 格式的试卷图片");
      return;
    }
    if (next.size > MAX_IMAGE_BYTES) {
      setError(`试卷图片不能超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`);
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(next);
    setPreview(URL.createObjectURL(next));
    if (!studentId) setStudentId(next.name.replace(/\.[^.]+$/, ""));
  };

  useWindowFilePaste({
    enabled: !busy && !disableWindowPaste,
    accept: "image",
    allowMultiple: false,
    onFiles: (files) => {
      if (!files[0]) return;
      setOpen(true);
      selectFile(files[0]);
    },
    onRejected: (message) => {
      setOpen(true);
      setError(message);
    }
  });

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

  if (!open) {
    return (
      <div className="desktop-template-grade-launch">
        <span className="desktop-template-grade-paste-hint">选中窗口后可直接按 Ctrl+V 粘贴试卷图片</span>
        <button type="button" className="desktop-save-button" onClick={() => setOpen(true)}><Upload size={14} />上传试卷评分</button>
      </div>
    );
  }

  return <div className="desktop-template-grade-panel">
    <div className="desktop-template-grade-heading"><div><strong>手动上传试卷评分</strong><span>使用当前已保存版本评分，支持点击选择、拖入图片或选中窗口后直接按 Ctrl+V 粘贴。</span></div><button type="button" title="收起上传区" onClick={() => setOpen(false)}><X size={15} /></button></div>
    <div className="desktop-template-grade-content">
      <button
        type="button"
        className={`desktop-template-grade-preview ${preview ? "selected" : ""} ${dragActive ? "drag-active" : ""}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          if (!dragActive) setDragActive(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          if (busy) return;
          selectFile(event.dataTransfer.files?.[0]);
        }}
      >
        {preview ? <img src={preview} alt="待评分试卷预览" /> : <><ImagePlus size={24} /><strong>点击选择、拖入或按 Ctrl+V 粘贴试卷图片</strong><span>支持 JPG、PNG、WEBP 或剪贴板截图，最大 {Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB</span></>}
      </button>
      <div className="desktop-template-grade-fields">
        <label><span>本机测试备注（选填）</span><input value={studentId} maxLength={100} placeholder="例如：实验补测样卷 #01（非平台身份）" onChange={(event) => setStudentId(event.target.value)} /></label>
        <div className="desktop-template-grade-file"><span>答卷文件</span><strong>{file?.name || "尚未选择（可直接按 Ctrl+V 粘贴）"}</strong>{file && <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>}</div>
        {error && <div className="desktop-template-grade-error"><AlertTriangle size={14} />{error}</div>}
        <div className="desktop-template-grade-actions"><button type="button" className="desktop-secondary-action" disabled={busy} onClick={() => inputRef.current?.click()}><ImagePlus size={14} />{file ? "更换图片" : "选择图片"}</button><button type="button" className="desktop-save-button" disabled={!file || busy} onClick={() => void grade()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}{busy ? "正在调用模型评分" : "开始评分"}</button></div>
      </div>
    </div>
    <input ref={inputRef} className="desktop-visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { selectFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />
  </div>;
}

function TemplateDetailPage({ templateId, activeTemplateId, browser, onBindTemplate }: {
  templateId?: string;
  activeTemplateId?: string;
  browser?: EmbeddedBrowserState;
  onBindTemplate?: (templateId: string) => Promise<TemplateContext>;
}) {
  const [template, setTemplate] = useState<GradingTemplateDetail | null>(null);
  const [rubric, setRubric] = useState<Rubric | null>(null);
  const [rubricJson, setRubricJson] = useState("");
  const [editingJson, setEditingJson] = useState(false);
  const [busy, setBusy] = useState<"refine" | "save" | "bind" | null>(null);
  const [changed, setChanged] = useState(false);
  const [refinementMessage, setRefinementMessage] = useState("");
  const [error, setError] = useState("");
  const [editingMaterials, setEditingMaterials] = useState(false);
  const [materialsBusy, setMaterialsBusy] = useState(false);
  const [editQuestionText, setEditQuestionText] = useState("");
  const [editReferenceText, setEditReferenceText] = useState("");
  const [keepFigureIds, setKeepFigureIds] = useState<string[]>([]);
  const [editNewFigures, setEditNewFigures] = useState<TemplateMaterialImage[]>([]);
  const editNewFiguresRef = useRef<TemplateMaterialImage[]>([]);
  editNewFiguresRef.current = editNewFigures;

  useEffect(() => () => {
    editNewFiguresRef.current.forEach((image) => URL.revokeObjectURL(image.preview));
  }, []);

  const syncMaterialDraft = (next: GradingTemplateDetail) => {
    setEditNewFigures((prev) => {
      prev.forEach((image) => URL.revokeObjectURL(image.preview));
      return [];
    });
    setEditQuestionText(
      !isPlaceholderMaterialText(next.questionText)
        ? next.questionText.trim()
        : (next.rubric.recognizedQuestionText?.trim() || "")
    );
    setEditReferenceText(
      !isPlaceholderMaterialText(next.referenceText)
        ? next.referenceText.trim()
        : (next.rubric.recognizedReferenceText?.trim() || "")
    );
    setKeepFigureIds(next.imageStorageKind === "figures_only" ? next.questionImages.map((img) => img.id) : []);
  };

  const templateAbortRef = useRef<AbortController | null>(null);
  const [templateReloadNonce, setTemplateReloadNonce] = useState(0);

  useEffect(() => {
    if (!templateId) return;
    templateAbortRef.current?.abort();
    const controller = new AbortController();
    templateAbortRef.current = controller;
    setError("");
    void api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(templateId)}?includeRecords=0`, { signal: controller.signal }).then((next) => {
      if (controller.signal.aborted) return;
      setTemplate(next);
      setRubric(next.rubric);
      setRubricJson(JSON.stringify(next.rubric, null, 2));
      syncMaterialDraft(next);
      setEditingMaterials(false);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "模板读取失败");
      }
    });
    return () => {
      controller.abort();
      if (templateAbortRef.current === controller) templateAbortRef.current = null;
    };
  }, [templateId, templateReloadNonce]);

  const addEditFigureFiles = (files: File[], source: "upload" | "paste") => {
    const appended: TemplateMaterialImage[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      preview: URL.createObjectURL(file),
      source
    }));
    setEditNewFigures((prev) => [...prev, ...appended]);
  };

  const removeEditNewFigure = (id: string) => {
    setEditNewFigures((prev) => {
      const target = prev.find((image) => image.id === id);
      if (target) URL.revokeObjectURL(target.preview);
      return prev.filter((image) => image.id !== id);
    });
  };

  const saveMaterials = async () => {
    if (!template) return;
    setMaterialsBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("questionText", editQuestionText);
      form.append("referenceText", editReferenceText);
      form.append("keepFigureIds", JSON.stringify(keepFigureIds));
      editNewFigures.forEach((image) => form.append("figureImages", image.file, image.file.name));
      const updated = await api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(template.id)}/materials`, {
        method: "PUT",
        body: form
      });
      setTemplate(updated);
      if (!changed) {
        setRubric(updated.rubric);
        setRubricJson(JSON.stringify(updated.rubric, null, 2));
      }
      syncMaterialDraft(updated);
      setEditingMaterials(false);
      setRefinementMessage("题目统一文本与纯题图已更新，后续批改与讲评将直接使用新素材");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "题目文本与纯题图保存失败");
    } finally {
      setMaterialsBusy(false);
    }
  };
  const applyRubric = (next: Rubric, message = "") => {
    const draft = { ...next, status: "draft" as const };
    setRubric(draft); setRubricJson(JSON.stringify(draft, null, 2)); setEditingJson(false); setChanged(true); setRefinementMessage(message);
  };
  const normalizeExistingTitle = () => {
    if (!rubric || !template) return;
    const normalized = composeCanonicalRubricTitle({
      rawTitle: rubric.title,
      recognizedQuestionText: rubric.recognizedQuestionText,
      questionText: template.questionText,
      referenceText: template.referenceText,
      subquestionHints: rubric.subquestions.flatMap((sq) => [sq.id, sq.title]),
      pageQuestionLabel: browser?.plugin.questionLabel,
      questionType: rubric.questionType,
      totalScore: rubric.totalScore,
      subquestions: rubric.subquestions
    });
    if (normalized && normalized !== rubric.title) {
      applyRubric({ ...rubric, title: normalized }, "已按「题号.考察内容简要总结」生成规范标题，点击右上角保存生效");
    }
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
        body: JSON.stringify({
          rubric,
          instruction,
          pageQuestionLabel: browser?.plugin.questionLabel || undefined
        })
      });
      applyRubric(next, "已按补充要求更新草稿，保存后将生成新版本");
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
  const bindCurrent = async () => {
    if (!template || !onBindTemplate) return;
    setBusy("bind"); setError("");
    try {
      if (changed && rubric) {
        const saved = await api<GradingTemplateDetail>(`/api/templates/${encodeURIComponent(template.id)}/rubric`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rubric })
        });
        setTemplate(saved); setRubric(saved.rubric); setRubricJson(JSON.stringify(saved.rubric, null, 2));
        setChanged(false);
      }
      await onBindTemplate(template.id);
      pushRoute("/jobs/current?electron=1");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "绑定当前阅卷任务失败");
    } finally {
      setBusy(null);
    }
  };
  if (error && !template) {
    return (
      <div className="desktop-page-body">
        <div className="desktop-error-state desktop-error-banner" role="alert">
          <AlertTriangle size={18} />
          <span>{error}</span>
          <div className="desktop-error-banner-actions">
            <button type="button" className="desktop-secondary-action" onClick={() => setTemplateReloadNonce((n) => n + 1)}>
              <RefreshCw size={13} />重试
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!template || !rubric) return <DesktopLoading label="正在读取模板详情" />;
  const isBound = activeTemplateId === template.id;
  const detailTitleCanonical = isCanonicalRubricTitle(rubric.title);
  const templateRecordCount = resolveTemplateRecordCount(template);
  return <div className="desktop-page-body desktop-template-detail">

    {error && (
      <div className="desktop-error-state desktop-error-banner" role="alert">
        <AlertTriangle size={17} />
        <span>{error}</span>
        <div className="desktop-error-banner-actions">
          <button type="button" className="desktop-secondary-action" onClick={() => setTemplateReloadNonce((n) => n + 1)}>
            <RefreshCw size={13} />重试
          </button>
          <button type="button" className="desktop-secondary-action" onClick={() => setError("")} aria-label="关闭错误提示">
            <X size={13} />
          </button>
        </div>
      </div>
    )}
    <section className="desktop-section">
      <div className="desktop-section-heading">
        <div className="desktop-template-detail-title-wrap">
          <div className="desktop-template-detail-eyebrow">
            <SubjectBadge subject={rubric.subject} size="compact" />
            <ParadigmBadge paradigm={rubric.gradingParadigm} questionType={rubric.questionType} subject={rubric.subject} size="compact" />
            <PaperStyleBadge paperStyle={rubric.paperStyle} />
            <span>{questionTypeLabel(rubric.questionType)} · 评分标准 v{template.rubric.version}</span>
            {detailTitleCanonical ? (
              <em className="desktop-title-badge ok"><ShieldCheck size={12} />标准命名</em>
            ) : (
              <button type="button" className="desktop-hint-fill-btn" onClick={normalizeExistingTitle}>一键规范为「题号.简要总结」</button>
            )}
          </div>
          <input
            className="desktop-template-detail-title-input"
            aria-label="评分标准名称"
            style={sharedElementStyle(sharedElementName("prism-template-title", template.id))}
            value={rubric.title}
            onChange={(event) => applyRubric({ ...rubric, title: event.target.value })}
          />
        </div>
        <div className="desktop-template-review-actions">
          {templateRecordCount > 0 && <a className="desktop-secondary-action" href={`/history?template=${encodeURIComponent(template.id)}&electron=1`}><History size={14} />批改记录（{templateRecordCount}）</a>}
          {templateRecordCount > 0 && <a className="desktop-secondary-action" href={`/analytics/${encodeURIComponent(template.id)}?electron=1`}><BarChart3 size={14} />学情讲评（{template.gradingCount}）</a>}
          <button type="button" className="desktop-secondary-action" disabled={busy !== null} onClick={() => setEditingJson((value) => !value)}><Code2 size={14} />{editingJson ? "返回预览" : "高级 JSON"}</button>
          <button type="button" className={onBindTemplate && !isBound ? "desktop-secondary-action" : "desktop-save-button"} disabled={!changed || busy !== null || editingJson} onClick={() => void save()}>{busy === "save" ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{busy === "save" ? "正在保存" : changed ? `保存为 v${template.rubric.version + 1}` : "已保存"}</button>
          {onBindTemplate && (isBound && !changed ? <span className="desktop-status-label locked"><Link2 size={13} />已绑定当前阅卷</span> : <button type="button" className="desktop-save-button" disabled={busy !== null || editingJson} onClick={() => void bindCurrent()}>{busy === "bind" ? <LoaderCircle className="spin" size={15} /> : <Link2 size={15} />}{busy === "bind" ? "正在匹配绑定" : changed ? "保存并用于当前阅卷" : "用于当前阅卷"}</button>)}
        </div>
      </div>
      <div className="desktop-template-summary"><div><span>满分</span><strong style={sharedElementStyle(sharedElementName("prism-template-score", template.id))}>{rubric.totalScore} 分</strong></div><div><span>{rubric.questionType === "small" ? "拆分空数" : "小问"}</span><strong>{rubric.subquestions.length}</strong></div><div><span>历史答卷</span><strong>{templateRecordCount}</strong></div><div><span>素材</span><strong>{template.imageStorageKind === "figures_only" || template.questionImageCount + template.referenceImageCount === 0 ? (template.questionImageCount > 0 ? `题图 ${template.questionImageCount} 张` : "纯文本") : `旧版图 ${template.questionImageCount + template.referenceImageCount} 张`}</strong></div></div>
      <div className="ms-detail-editor-bar">
        <SubjectParadigmSelector
          idPrefix={`detail-ms-${template.id}`}
          subject={rubric.subject ?? "physics"}
          gradingParadigm={rubric.gradingParadigm ?? getRecommendedParadigm(rubric.subject ?? "physics", rubric.questionType)}
          paperStyle={rubric.paperStyle}
          questionType={rubric.questionType}
          allowAuto={false}
          compact
          disabled={busy !== null || Boolean(template.builtIn)}
          onChange={(next) => {
            if (next.subject === "auto") return;
            const nextParadigm = next.gradingParadigm === "auto"
              ? getRecommendedParadigm(next.subject, rubric.questionType)
              : next.gradingParadigm;
            const updated: Rubric = {
              ...rubric,
              subject: next.subject,
              gradingParadigm: nextParadigm,
              ...(next.paperStyle ? { paperStyle: next.paperStyle } : {})
            };
            if (!next.paperStyle) delete updated.paperStyle;
            const missingBands = hasMissingEssayBandMatrix(updated);
            applyRubric(
              updated,
              missingBands
                ? "已切换为分档作文评分，当前细则缺少分档评分矩阵，请先套用默认分档模板或补充档位后再保存"
                : "已更新学科与评分方式，点击右上角保存为新版本后生效"
            );
          }}
        />
        <EssayBandMatrixMissingBanner
          rubric={rubric}
          disabled={busy !== null || Boolean(template.builtIn)}
          onApplyDefaultTemplate={() => {
            const applied = applyDefaultEssayBandsToRubric(rubric);
            applyRubric(
              applied.rubric,
              `已套用${applied.templateLabel}（含分档评分矩阵与全局扣分项），核对无误后点击右上角保存为新版本`
            );
          }}
          onEditCustom={() => setEditingJson(true)}
        />
      </div>
      {changed && <div className="desktop-template-unsaved"><AlertTriangle size={14} />当前修改尚未保存；上传评分仍使用已保存的 v{template.rubric.version}。</div>}
      <ManualTemplateGrade templateId={template.id} disableWindowPaste={editingMaterials || editingJson} />
    </section>
    {(() => {
      const displayQuestionText = !isPlaceholderMaterialText(template.questionText)
        ? template.questionText.trim()
        : (template.rubric.recognizedQuestionText?.trim() || rubric.recognizedQuestionText?.trim() || "");
      const displayReferenceText = !isPlaceholderMaterialText(template.referenceText)
        ? template.referenceText.trim()
        : (template.rubric.recognizedReferenceText?.trim() || rubric.recognizedReferenceText?.trim() || "");
      const isFiguresOnly = template.imageStorageKind === "figures_only";
      const isLegacyFullPages = !isFiguresOnly && (template.questionImages.length > 0 || template.referenceImages.length > 0);
      const keptExistingFigures = isFiguresOnly ? template.questionImages.filter((img) => keepFigureIds.includes(img.id)) : [];
      return (
        <details className="teacher-template-materials" open={editingMaterials ? true : undefined}>
          <summary><FileText size={15} />题目与参考材料<ChevronDown size={14} /></summary>
          {isLegacyFullPages && (
            <div className="teacher-template-legacy-notice">
              当前为旧版完整截图档案：批改与学情讲评已自动拦截完整题目/答案截图，仅向模型传入下方整理后的文字；可点击「整理为纯文本与纯题图」补充纯题图并清理旧版大图。
            </div>
          )}
          <div className="teacher-template-materials-toolbar">
            <span>
              {isFiguresOnly
                ? (template.questionImages.length > 0 ? `统一文本 + 纯题图（${template.questionImages.length} 张）` : "统一纯文本（无题图）")
                : isLegacyFullPages
                  ? "旧版完整截图档案（已自动拦截整图传参）"
                  : "统一纯文本（无题图）"}
            </span>
            <div>
              {!editingMaterials && (
                <button
                  type="button"
                  className="desktop-secondary-action"
                  onClick={() => { syncMaterialDraft(template); setEditingMaterials(true); }}
                >
                  {isLegacyFullPages ? "整理为纯文本与纯题图" : "编辑文本与纯题图"}
                </button>
              )}
            </div>
          </div>
          {editingMaterials ? (
            <div className="teacher-template-materials-edit">
              <div className="desktop-stored-text-grid">
                <div className="desktop-stored-text-pane">
                  <span>统一题干文本</span>
                  <textarea
                    value={editQuestionText}
                    disabled={materialsBusy}
                    placeholder="填写或修正统一存储的题干文字（公式用 $...$ 或 $$...$$）"
                    onChange={(event) => setEditQuestionText(event.target.value)}
                  />
                  <MaterialFormulaPreview text={editQuestionText} subject={rubric.subject} />
                </div>
                <div className="desktop-stored-text-pane">
                  <span>统一参考答案与评分标准文本</span>
                  <textarea
                    value={editReferenceText}
                    disabled={materialsBusy}
                    placeholder="填写或修正统一存储的参考答案与评分细则文字"
                    onChange={(event) => setEditReferenceText(event.target.value)}
                  />
                  <MaterialFormulaPreview text={editReferenceText} subject={rubric.subject} />
                </div>
              </div>
              <QuestionFiguresStrip
                title="纯题图（供阅卷与讲评识图）"
                subtitle={isLegacyFullPages ? "保存后将替换为下方保留/新增的纯题图，并自动清理旧版题目/答案整页截图。" : "仅保留题干插图/装置图/坐标图；点击右上角上传、拖入或选中窗口后直接按 Ctrl+V 粘贴。"}
                existingAssets={keptExistingFigures}
                images={editNewFigures}
                busy={materialsBusy}
                enableWindowPaste={editingMaterials}
                onRemoveExisting={(id) => setKeepFigureIds((prev) => prev.filter((item) => item !== id))}
                onAddFiles={addEditFigureFiles}
                onRemoveImage={removeEditNewFigure}
                onNotice={setError}
              />
              <div className="teacher-template-materials-edit-actions">
                <button
                  type="button"
                  className="desktop-secondary-action"
                  disabled={materialsBusy}
                  onClick={() => { syncMaterialDraft(template); setEditingMaterials(false); }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="desktop-save-button"
                  disabled={materialsBusy}
                  onClick={() => void saveMaterials()}
                >
                  {materialsBusy ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
                  {materialsBusy ? "正在保存素材" : "保存统一文本与纯题图"}
                </button>
              </div>
            </div>
          ) : (
            <div className="desktop-two-columns">
              <section>
                {displayQuestionText ? <RichFormulaText value={displayQuestionText} subject={rubric.subject} /> : <p className="teacher-template-archive-note">暂无题干文字</p>}
                {isFiguresOnly
                  ? template.questionImages.map((image) => <img key={image.id} src={image.url} alt={`纯题图 ${image.fileName}`} />)
                  : template.questionImages.map((image) => (
                    <figure key={image.id}>
                      <img src={image.url} alt="旧版题目存档图" />
                      <figcaption className="teacher-template-archive-note">旧版存档图（不发送给批改模型）</figcaption>
                    </figure>
                  ))}
              </section>
              <section>
                {displayReferenceText ? <RichFormulaText value={displayReferenceText} subject={rubric.subject} /> : <p className="teacher-template-archive-note">暂无参考答案文字</p>}
                {isLegacyFullPages && template.referenceImages.map((image) => (
                  <figure key={image.id}>
                    <img src={image.url} alt="旧版参考答案存档图" />
                    <figcaption className="teacher-template-archive-note">旧版存档图（不发送给批改模型）</figcaption>
                  </figure>
                ))}
              </section>
            </div>
          )}
        </details>
      );
    })()}

    <section className="desktop-section"><div className="desktop-section-heading"><div><span>逐点给分</span><h2>评分标准</h2></div></div><details className="teacher-rubric-refinement"><summary><Sparkles size={14} />补充或调整评分要求<ChevronDown size={14} /></summary><RubricRefinement busy={busy === "refine"} message={refinementMessage} onRefine={refine} /></details>{editingJson ? <div className="desktop-template-json-editor"><textarea value={rubricJson} onChange={(event) => setRubricJson(event.target.value)} spellCheck={false} /><footer><button type="button" className="desktop-secondary-action" onClick={() => { setRubricJson(JSON.stringify(rubric, null, 2)); setEditingJson(false); }}>取消修改</button><button type="button" className="desktop-save-button" onClick={applyJson}><Check size={15} />应用修改</button></footer></div> : <div className="desktop-rubric-table">{rubric.subquestions.map((question, subIdx) => <div key={question.id}><header><div><strong><MathText value={prettifyInlinePhysicsLabel(formatSubquestionShortLabel(question.title, question.id, rubric.questionType))} detectUnwrappedLatex subject={rubric.subject} /></strong><span>{question.scorePoints.length} 个评分点</span></div><b>{question.maxScore} 分</b></header><FinalAnswerRulesDisplay finalAnswers={question.finalAnswers} subject={rubric.subject} /><SubquestionPolicyBar subquestion={question} rubric={rubric} />{question.scorePoints.map((point, ptIdx) => <article key={point.id}><span className="rubric-point-code">{formatTeacherPointCode(point.id, subIdx, ptIdx)}</span><div className="rubric-table-point-body"><strong><MathText value={prettifyInlinePhysicsLabel(point.title)} detectUnwrappedLatex subject={rubric.subject} /></strong>{point.description && <div className="rubric-point-desc"><RichFormulaText value={point.description} subject={rubric.subject} /></div>}{point.expected && <div className="desktop-rubric-expected"><span className="rubric-expected-label">判分依据</span><div className="rubric-expected-formula"><MathText value={point.expected} formulaByDefault subject={rubric.subject} /></div></div>}<ScorePointGuidance point={point} subject={rubric.subject} /></div><b>{point.score} 分</b></article>)}</div>)}</div>}</section>
  </div>;
}

function HistoryPage({
  browser,
  filters,
  onFiltersChange
}: {
  browser?: EmbeddedBrowserState;
  filters: HistoryFilterState;
  onFiltersChange: (updater: HistoryFilterState | ((current: HistoryFilterState) => HistoryFilterState)) => void;
}) {
  const initialCachedList = useMemo(() => getCachedHistoryList(), []);
  const [rows, setRows] = useState<HistoryStatsInputRow[]>(() => initialCachedList?.rows ?? []);
  const [templates, setTemplates] = useState<GradingTemplateSummary[]>(() => initialCachedList?.templates ?? []);
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [loading, setLoading] = useState(() => !initialCachedList);
  const [newlyAddedIds, setNewlyAddedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const cohortStripRef = useRef<HTMLDivElement>(null);
  const cohortStripEdge = useScrollEdgeState(cohortStripRef);
  const [cohortOverflow, setCohortOverflow] = useState({ left: false, right: false });

  const {
    query,
    showFilters,
    templateFilter,
    statusFilter,
    scorePreset,
    customMinScore,
    customMaxScore,
    timeFilter,
    sortOption,
    page,
    pageSize
  } = filters;
  const deferredQuery = useDeferredValue(query);

  const updateFilters = useCallback((patch: Partial<HistoryFilterState>) => {
    onFiltersChange((current) => patchHistoryFilters(current, patch));
  }, [onFiltersChange]);

  // 分页状态与防抖节流
  const lastFocusReloadRef = useRef(0);

  const isMountedRef = useRef(true);
  const clearingTimersRef = useRef<Set<number>>(new Set());
  const reloadAbortRef = useRef<AbortController | null>(null);
  const reloadSeqRef = useRef(0);
  const prevRowIdsRef = useRef<Set<string>>(
    new Set((initialCachedList?.rows ?? []).map((row) => row.record.id))
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      reloadAbortRef.current?.abort();
      reloadAbortRef.current = null;
      clearingTimersRef.current.forEach((t) => window.clearTimeout(t));
      clearingTimersRef.current.clear();
    };
  }, []);

  const reload = useCallback(async (quiet = false, force = false) => {
    reloadAbortRef.current?.abort();
    const controller = new AbortController();
    reloadAbortRef.current = controller;
    const seq = ++reloadSeqRef.current;
    if (!quiet && !getCachedHistoryList()) setLoading(true);
    try {
      const { changed, snapshot } = await loadHistoryListIfChanged({
        signal: controller.signal,
        force
      });
      if (!isMountedRef.current || controller.signal.aborted || seq !== reloadSeqRef.current) return;
      if (!changed && quiet) {
        setError("");
        return;
      }
      const nextRows = snapshot.rows;
      const prevIds = prevRowIdsRef.current;
      const freshIds = quiet && prevIds.size > 0
        ? nextRows.map((r) => r.record.id).filter((id) => !prevIds.has(id))
        : [];
      const nextIdSet = new Set(nextRows.map((row) => row.record.id));
      prevRowIdsRef.current = nextIdSet;

      setTemplates(snapshot.templates);
      setRows(nextRows);
      if (freshIds.length > 0) {
        setNewlyAddedIds((prev) => new Set([...prev, ...freshIds]));
        const timer = window.setTimeout(() => {
          clearingTimersRef.current.delete(timer);
          if (isMountedRef.current) {
            setNewlyAddedIds((prev) => {
              const next = new Set(prev);
              freshIds.forEach((id) => next.delete(id));
              return next;
            });
          }
        }, 3500);
        clearingTimersRef.current.add(timer);
      }
      setSelectedIds((current) => {
        if (current.size === 0) return current;
        const filteredSelected = [...current].filter((id) => nextIdSet.has(id));
        return filteredSelected.length === current.size ? current : new Set(filteredSelected);
      });
      setError("");
    } catch (reason) {
      if (!isMountedRef.current || controller.signal.aborted || seq !== reloadSeqRef.current) return;
      if (!quiet) {
        setError(reason instanceof Error ? reason.message : "批改记录读取失败");
      }
    } finally {
      if (reloadAbortRef.current === controller) {
        reloadAbortRef.current = null;
      }
      if (isMountedRef.current && seq === reloadSeqRef.current && !quiet) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => { void reload(Boolean(initialCachedList), false); }, [reload, initialCachedList]);

  useEffect(() => {
    if (window.location.pathname !== "/history") return;
    if (hasReviewPendingParam(window.location.search) || getTemplateParam(window.location.search)) return;
    const targetUrl = buildHistoryRouteWithFilters(filters, { electron: true });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (targetUrl !== currentUrl) {
      replaceRoute(targetUrl);
    }
  }, [filters]);

  useEffect(() => {
    const host = getHost();
    const removePipeline = host?.onPipelineEvent ? host.onPipelineEvent((event) => {
      if (event.type === "page_completed" || event.type === "page_review_flagged") {
        void reload(true, false);
      }
    }) : undefined;
    const handleHistoryUpdated = (event: Event) => {
      const detail = (event as CustomEvent<HistoryUpdatedEventDetail>).detail;
      if (detail?.updatedRow) {
        primeSharedRecordDetail(detail.updatedRow, detail.revision ?? detail.updatedRow.revision);
        const cached = getCachedHistoryList();
        if (cached) {
          prevRowIdsRef.current = new Set(cached.rows.map((row) => row.record.id));
          setRows(cached.rows);
        } else {
          setRows((current) =>
            current.map((row) =>
              row.record.id === detail.updatedRow!.record.id
                ? { ...row, record: detail.updatedRow!.record }
                : row
            )
          );
        }
        return;
      }
      if (detail?.templateId && getCachedHistoryList()) {
        void refreshTemplateHistoryRecords(detail.templateId)
          .then(({ snapshot }) => {
            if (!isMountedRef.current || !snapshot) return;
            prevRowIdsRef.current = new Set(snapshot.rows.map((row) => row.record.id));
            setRows(snapshot.rows);
          })
          .catch(() => {
            if (isMountedRef.current) void reload(true, false);
          });
        return;
      }
      if (detail?.recordId && getCachedHistoryList()) {
        void refreshSingleHistoryRecord(detail.recordId)
          .then(({ snapshot }) => {
            if (!isMountedRef.current || !snapshot) return;
            prevRowIdsRef.current = new Set(snapshot.rows.map((row) => row.record.id));
            setRows(snapshot.rows);
          })
          .catch(() => {
            if (isMountedRef.current) void reload(true, false);
          });
        return;
      }
      void reload(true, false);
    };
    const handleWindowFocus = () => {
      const now = Date.now();
      if (now - lastFocusReloadRef.current >= 15000) {
        lastFocusReloadRef.current = now;
        void reload(true, false);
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
    const interval = window.setInterval(() => { void reload(true, false); }, 3000);
    return () => window.clearInterval(interval);
  }, [isPipelineActive, reload]);

  // 跨路由复用的全量派生索引：当列表 revision 未变时，从详情返回 /history 零重算
  const derivedIndex = useMemo(
    () =>
      getOrComputeHistoryDerived(rows, templates, () => {
        const templateCards = buildHistoryTemplateCards(rows, templates);
        const allOverviewStats = computeHistoryCompactStats(rows, null);
        const supersededRecordIds = collectSupersededRecordIds(rows);
        const rowsByTemplateId = new Map<string, HistoryStatsInputRow[]>();
        const activeRows: HistoryStatsInputRow[] = [];
        const activeRowsByTemplateId = new Map<string, HistoryStatsInputRow[]>();
        const rowMetaMap = new Map<string, {
          effectiveRubric: Rubric | undefined;
          highRisk: ReturnType<typeof detectHighRiskDeductions>;
          pendingReview: boolean;
          taskLabel: ReturnType<typeof formatRecordTaskLabel>;
          cleanTitle: string;
          cleanClue: string;
          isSimulated: boolean;
          siteBadge: ReturnType<typeof siteSubmissionBadge>;
          revBadge: ReturnType<typeof humanReviewBadge>;
          effectiveReview: ReturnType<typeof getEffectiveHumanReview>;
          searchText: string;
          createdAtMs: number;
          createdAtLabel: string;
        }>();

        for (const row of rows) {
          const { record } = row;
          let tplBucket = rowsByTemplateId.get(row.templateId);
          if (!tplBucket) {
            tplBucket = [];
            rowsByTemplateId.set(row.templateId, tplBucket);
          }
          tplBucket.push(row);

          if (!supersededRecordIds.has(record.id)) {
            activeRows.push(row);
            let activeBucket = activeRowsByTemplateId.get(row.templateId);
            if (!activeBucket) {
              activeBucket = [];
              activeRowsByTemplateId.set(row.templateId, activeBucket);
            }
            activeBucket.push(row);
          }

          const effectiveRubric = record.rubricSnapshot ?? row.rubric;
          const taskLabel = formatRecordTaskLabel(record);
          const cleanClue = stripRawFingerprintClue(taskLabel.clue);
          const createdAtDate = new Date(record.createdAt);
          rowMetaMap.set(record.id, {
            effectiveRubric,
            highRisk: detectHighRiskDeductions(record.result, effectiveRubric, record.siteSubmission),
            pendingReview: teacherRecordStatus(record) === "pending",
            taskLabel,
            cleanTitle: cleanRecordDisplayTitle(taskLabel.title),
            cleanClue,
            isSimulated: Boolean(inferSourceContextFromRecord(record).isSimulated),
            siteBadge: siteSubmissionBadge(record),
            revBadge: humanReviewBadge(record),
            effectiveReview: getEffectiveHumanReview(record),
            searchText: `${record.result.fileName} ${taskLabel.title} ${cleanClue} ${row.templateTitle}`.toLowerCase(),
            createdAtMs: createdAtDate.getTime(),
            createdAtLabel: createdAtDate.toLocaleString("zh-CN", { hour12: false })
          });
        }

        const templateStatsCache = new Map<string, ReturnType<typeof computeHistoryCompactStats>>();
        const activeHistorySummary = summarizeTeacherRecords(activeRows.map((row) => row.record));
        const allHistorySummary = summarizeTeacherRecords(rows.map((row) => row.record));
        return {
          templateCards,
          allOverviewStats,
          supersededRecordIds,
          rowsByTemplateId,
          activeRows,
          activeRowsByTemplateId,
          rowMetaMap,
          templateStatsCache,
          activeHistorySummary,
          allHistorySummary
        };
      }),
    [rows, templates]
  );

  const {
    templateCards,
    allOverviewStats,
    supersededRecordIds,
    rowsByTemplateId,
    activeRows,
    activeRowsByTemplateId,
    rowMetaMap,
    templateStatsCache
  } = derivedIndex;

  const { displayedCards, primaryCount, hiddenMinorCount } = useMemo(
    () => selectDisplayedHistoryTemplateCards(templateCards, templateFilter, showAllTemplates),
    [templateCards, templateFilter, showAllTemplates]
  );

  const selectedTemplateCard = useMemo(
    () => (templateFilter === "all" ? null : templateCards.find((c) => c.templateId === templateFilter) ?? null),
    [templateCards, templateFilter]
  );

  const includeSuperseded = Boolean(filters.includeSuperseded);
  const baseRows = includeSuperseded ? rows : activeRows;

  const hasActiveFilters = useMemo(() => hasActiveHistoryFilters(filters), [filters]);
  const hasSubFilters = useMemo(() => hasSubFiltersBeyondTemplate(filters), [filters]);
  const hasDrawerFilters = useMemo(() => hasActiveDrawerHistoryFilters(filters), [filters]);

  const resetFilters = useCallback((clearQuery = false) => {
    onFiltersChange((current) => resetHistoryFilters(current, { clearQuery }));
  }, [onFiltersChange]);

  // 统计面板基准行集：按当前模板预分桶直接切片，避免切模板时全库扫描 1,895 行
  const scopedStatsSourceRows = useMemo(
    () => (selectedTemplateCard ? (rowsByTemplateId.get(selectedTemplateCard.templateId) ?? []) : rows),
    [rows, rowsByTemplateId, selectedTemplateCard]
  );

  const statsBaseRows = useMemo(() => {
    const now = Date.now();
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const q = deferredQuery.trim().toLowerCase();
    if (!q && timeFilter === "all") return scopedStatsSourceRows;
    return scopedStatsSourceRows.filter((row) => {
      const meta = rowMetaMap.get(row.record.id);
      if (q) {
        const text = meta?.searchText ?? `${row.record.result.fileName} ${row.templateTitle}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      if (timeFilter !== "all") {
        const itemTime = meta?.createdAtMs ?? new Date(row.record.createdAt).getTime();
        const diffMs = now - itemTime;
        if (timeFilter === "today") {
          const itemDay = new Date(itemTime).setHours(0, 0, 0, 0);
          if (itemDay !== todayStart) return false;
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
  }, [scopedStatsSourceRows, rowMetaMap, deferredQuery, timeFilter]);

  const cohortStats = useMemo(() => {
    if (!deferredQuery.trim() && timeFilter === "all") {
      if (!selectedTemplateCard) return allOverviewStats;
      const cached = templateStatsCache.get(selectedTemplateCard.templateId);
      if (cached) return cached;
      const computed = computeHistoryCompactStats(scopedStatsSourceRows, selectedTemplateCard);
      templateStatsCache.set(selectedTemplateCard.templateId, computed);
      return computed;
    }
    return computeHistoryCompactStats(statsBaseRows, selectedTemplateCard);
  }, [statsBaseRows, scopedStatsSourceRows, selectedTemplateCard, deferredQuery, timeFilter, allOverviewStats, templateStatsCache]);

  const scopedBaseRows = useMemo(() => {
    if (templateFilter === "all") return baseRows;
    return includeSuperseded
      ? (rowsByTemplateId.get(templateFilter) ?? [])
      : (activeRowsByTemplateId.get(templateFilter) ?? []);
  }, [baseRows, includeSuperseded, rowsByTemplateId, activeRowsByTemplateId, templateFilter]);

  // 复合定向筛选与排序（先按模板分桶缩小扫描集，再执行条件筛选与排序）
  const filtered = useMemo(() => {
    const now = Date.now();
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const q = deferredQuery.trim().toLowerCase();
    const minS = customMinScore.trim() !== "" ? Number(customMinScore) : null;
    const maxS = customMaxScore.trim() !== "" ? Number(customMaxScore) : null;

    const result = scopedBaseRows.filter((row) => {
      const meta = rowMetaMap.get(row.record.id);
      // 1. 关键字搜索
      if (q) {
        const text = meta?.searchText ?? `${row.record.result.fileName} ${row.templateTitle}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      // 2. 状态（high_risk 严格与 historyStats.ts 统计口径保持一致：仅计入待复核且命中高风险信号的记录）
      if (statusFilter !== "all") {
        const pending = meta ? meta.pendingReview : teacherRecordStatus(row.record) === "pending";
        const highRisk = meta
          ? meta.highRisk
          : detectHighRiskDeductions(row.record.result, row.record.rubricSnapshot ?? row.rubric, row.record.siteSubmission);
        if (
          statusFilter === "high_risk"
          && (row.record.result.status === "failed" || !pending || !highRisk.isHighRisk)
        ) {
          return false;
        }
        if (statusFilter === "needs_review" && !pending) return false;
        if (statusFilter === "completed" && teacherRecordStatus(row.record) !== "completed") return false;
        if (statusFilter === "failed" && row.record.result.status !== "failed") return false;
      }
      // 3. 得分区间与能力档位（排除批改失败记录，与有效样本统计口径对齐）
      const score = row.record.result.score;
      const maxScore = row.record.result.maxScore;
      if (!matchesHistoryScorePreset(score, maxScore, scorePreset, row.record.result.status)) return false;
      if (minS !== null && !Number.isNaN(minS)) {
        if (row.record.result.status === "failed" || score < minS) return false;
      }
      if (maxS !== null && !Number.isNaN(maxS)) {
        if (row.record.result.status === "failed" || score > maxS) return false;
      }
      // 4. 时间范围
      if (timeFilter !== "all") {
        const itemTime = meta?.createdAtMs ?? new Date(row.record.createdAt).getTime();
        const diffMs = now - itemTime;
        if (timeFilter === "today") {
          const itemDay = new Date(itemTime).setHours(0, 0, 0, 0);
          if (itemDay !== todayStart) return false;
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

    // 5. 排序（默认 time_desc 时输入已按时间倒序，无须重复 O(N log N) 比较）
    if (sortOption === "time_desc") {
      return result;
    }
    return [...result].sort((a, b) => {
      if (sortOption === "time_asc") return a.record.createdAt.localeCompare(b.record.createdAt);
      if (sortOption === "score_desc") return b.record.result.score - a.record.result.score;
      if (sortOption === "score_asc") return a.record.result.score - b.record.result.score;
      if (sortOption === "duration_asc" || sortOption === "duration_desc") {
        const durationOrder = compareHistoryDurations(
          a.record.result.metrics?.durationMs,
          b.record.result.metrics?.durationMs,
          sortOption
        );
        if (durationOrder !== 0) return durationOrder;
      }
      return b.record.createdAt.localeCompare(a.record.createdAt);
    });
  }, [scopedBaseRows, rowMetaMap, deferredQuery, statusFilter, scorePreset, customMinScore, customMaxScore, timeFilter, sortOption]);

  useEffect(() => {
    if (filtered.length > 0) {
      setHistoryNavigationOrder(filtered.map((row) => row.record));
    }
  }, [filtered]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedRows = useMemo(
    () => filtered.slice(startIndex, startIndex + pageSize),
    [filtered, startIndex, pageSize]
  );
  const virtualRange = useVirtualHistoryList({
    totalCount: paginatedRows.length,
    estimatedRowHeight: 68,
    overscan: 8,
    threshold: 80,
    containerRef: tableWrapRef
  });
  const renderedRows = useMemo(
    () => paginatedRows.slice(virtualRange.startIndex, virtualRange.endIndex),
    [paginatedRows, virtualRange.startIndex, virtualRange.endIndex]
  );

  const historySummary = includeSuperseded ? derivedIndex.allHistorySummary : derivedIndex.activeHistorySummary;
  const scopedHistorySummary = useMemo(
    () => (templateFilter === "all" ? historySummary : summarizeTeacherRecords(scopedBaseRows.map((row) => row.record))),
    [templateFilter, historySummary, scopedBaseRows]
  );
  const reviewCount = scopedHistorySummary.pending;

  const toggleScorePresetQuick = useCallback((target: HistoryScorePreset) => {
    updateFilters(
      scorePreset === target
        ? { scorePreset: "all", customMinScore: "", customMaxScore: "" }
        : { scorePreset: target, customMinScore: "", customMaxScore: "" }
    );
  }, [scorePreset, updateFilters]);

  const activeTemplateCount = useMemo(
    () => templateCards.filter((c) => c.sampleCount > 0).length,
    [templateCards]
  );

  const statsScopeHint = useMemo(() => {
    const parts: string[] = [];
    if (timeFilter !== "all") {
      parts.push(timeFilter === "today" ? "今天" : timeFilter === "24h" ? "近24小时" : timeFilter === "3d" ? "近3天" : "近7天");
    }
    if (query.trim()) {
      parts.push("搜索子集");
    }
    return parts.length > 0 ? ` · ${parts.join(" / ")}` : "";
  }, [timeFilter, query]);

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
    // 先中止在途静默刷新并推进序号，防止旧列表响应回写覆盖已删除记录
    reloadAbortRef.current?.abort();
    reloadAbortRef.current = null;
    reloadSeqRef.current += 1;
    try {
      await api("/api/history-records", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selectedIds] })
      });
      setSelectedIds(new Set());
      invalidateHistoryServiceCaches();
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated"));
      await reload(false, true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "批改记录删除失败");
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => {
    const el = cohortStripRef.current;
    if (!el || showAllTemplates) {
      setCohortOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const measure = () => {
      const left = el.scrollLeft > 4;
      const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
      setCohortOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const rafId = window.requestAnimationFrame(measure);
    el.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [templateCards.length, displayedCards.length, showAllTemplates]);

  return <div className="desktop-page-body desktop-history-page teacher-history-page">
    {error && (
      <div className="desktop-error-state desktop-error-banner" role="alert">
        <AlertTriangle size={18} />
        <span>{error}</span>
        <div className="desktop-error-banner-actions">
          <button type="button" className="desktop-secondary-action" onClick={() => void reload(false)}>
            <RefreshCw size={13} />重试
          </button>
          <button type="button" className="desktop-secondary-action" onClick={() => setError("")} aria-label="关闭错误提示">
            <X size={13} />
          </button>
        </div>
      </div>
    )}
    <header className="teacher-history-header">
      <div>
        <h1>批改记录</h1>
        <span>
          有效答卷 {historySummary.total} 份 · 已完成 {historySummary.completed} 份
          {historySummary.pending > 0 ? ` · 待人工核对 ${historySummary.pending} 份` : ""}
          {historySummary.failed > 0 ? ` · 批改失败 ${historySummary.failed} 份` : ""}
        </span>
      </div>
      <a className="desktop-secondary-action" href="/?electron=1"><CirclePlay size={14} />返回阅卷</a>
    </header>

    {/* 顶部评分标准导引卡片条（对齐学情分析导引交互与视觉层级） */}
    {templateCards.length > 0 && (
      <section className="desktop-section analytics-cohort-selector history-cohort-selector">
        <div className="analytics-selector-header">
          <div className="analytics-selector-title-inline">
            <span>按题归档导引</span>
            <strong>
              点击评分标准一键筛选批改记录（{primaryCount} 个主力批次
              {hiddenMinorCount > 0 ? ` · 已收起 ${hiddenMinorCount} 个小样本/未批模板` : ""}）
            </strong>
          </div>
          <div className="analytics-selector-tools">
            {selectedTemplateCard && (
              <>
                <a
                  className="desktop-secondary-action history-jump-analytics"
                  href={`/analytics/${encodeURIComponent(selectedTemplateCard.templateId)}?electron=1`}
                >
                  <BarChart3 size={13} />
                  本题学情讲评
                </a>
                <a
                  className="desktop-secondary-action"
                  href={`/templates/${encodeURIComponent(selectedTemplateCard.templateId)}?electron=1`}
                >
                  <BookOpenCheck size={13} />
                  评分细则
                </a>
              </>
            )}
            {hiddenMinorCount > 0 && (
              <button
                type="button"
                className="desktop-secondary-action"
                onClick={() => setShowAllTemplates((v) => !v)}
              >
                {showAllTemplates ? "仅正式批次" : `全部模板 (+${hiddenMinorCount})`}
              </button>
            )}
            <button type="button" className="desktop-secondary-action" onClick={() => void reload(false, true)}>
              <RefreshCw size={13} />
              刷新
            </button>
          </div>
        </div>

        <div
          ref={cohortStripRef}
          className={`analytics-cohort-strip ${showAllTemplates ? "is-expanded-grid" : ""}`}
          style={
            showAllTemplates
              ? undefined
              : getScrollMaskStyle({
                  axis: "horizontal",
                  sizePx: 28,
                  fadeStart: cohortStripEdge.canScrollLeft || cohortOverflow.left,
                  fadeEnd: cohortStripEdge.canScrollRight || cohortOverflow.right
                })
          }
          role="tablist"
          aria-label="按评分标准筛选批改记录"
        >
          <button
            type="button"
            role="tab"
            aria-selected={templateFilter === "all"}
            className={`analytics-cohort-pill ${templateFilter === "all" ? "active" : ""}`}
            onClick={() => updateFilters({ templateFilter: "all" })}
          >
            <div className="top-row">
              <span className="qtype all">全库汇总</span>
              {allOverviewStats.pendingReviewCount > 0 && (
                <em className="pending-ready">待核 {allOverviewStats.pendingReviewCount}</em>
              )}
              <b>{allOverviewStats.sampleCount} 份</b>
            </div>
            <strong>全部评分标准</strong>
            <div className="bottom-row">
              <span>
                {allOverviewStats.sampleCount > 0
                  ? `${activeTemplateCount} 题有答卷 · 平均得分率 ${formatHistoryPct(allOverviewStats.scoreRate)}`
                  : "暂无有效批改答卷"}
              </span>
            </div>
          </button>

          {displayedCards.map((item) => {
            const active = item.templateId === templateFilter;
            return (
              <button
                key={item.templateId}
                type="button"
                role="tab"
                aria-selected={active}
                className={`analytics-cohort-pill ${active ? "active" : ""} ${item.sampleCount === 0 ? "empty" : ""}`}
                onClick={() => updateFilters({ templateFilter: active ? "all" : item.templateId })}
                title={active ? `再次点击返回全部评分标准（${item.title}）` : `点击筛选「${item.title}」的批改记录`}
              >
                <div className="top-row">
                  <span className={`qtype ${item.questionType}`}>
                    {item.questionType === "small" ? "小题" : "大题"}
                  </span>
                  {item.pendingReviewCount > 0 && (
                    <em className="pending-ready">待核 {item.pendingReviewCount}</em>
                  )}
                  <b>{item.sampleCount > 0 ? `${item.sampleCount} 份` : "0 份"}</b>
                </div>
                <strong title={item.title}>{item.title}</strong>
                <div className="bottom-row">
                  <span>
                    {item.meanScore !== null
                      ? `均分 ${item.meanScore}/${item.totalScore} · 得分率 ${formatHistoryPct(item.scoreRate)}`
                      : `满分 ${item.totalScore} 分 · 待批改`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    )}

    {/* 精简版批改数据统计学信息面板 */}
    {!loading && cohortStats.sampleCount > 0 && (
      <section className="desktop-section history-stats-strip" aria-label="批改数据统计概览">
        <div className="history-stats-grid">
          <article className="history-stat-cell">
            <div className="stat-head">
              <span className="stat-label">
                {selectedTemplateCard ? "本题有效答卷" : "全库有效答卷"}{statsScopeHint}
              </span>
              {cohortStats.supersededCount > 0 && (
                <small className="stat-muted-tag" title="重评更新前的历史旧记录已默认折叠，可在筛选与排序中开启查看">
                  默认收起重评旧版 {cohortStats.supersededCount} 份
                </small>
              )}
            </div>
            <div className="stat-main-row">
              <strong className="stat-primary-num">{cohortStats.sampleCount} 份</strong>
              <span className="stat-inline-sub">已完成 {cohortStats.completedCount} 份</span>
            </div>
            <div className="stat-foot">
              {cohortStats.pendingReviewCount > 0 ? (
                <button
                  type="button"
                  className={`history-stat-chip warn ${statusFilter === "needs_review" ? "active" : ""}`}
                  onClick={() => updateFilters({ statusFilter: statusFilter === "needs_review" ? "all" : "needs_review" })}
                  title="点击一键筛选待人工核对的异常答卷"
                >
                  <AlertTriangle size={11} />
                  待人工核对 {cohortStats.pendingReviewCount} 份
                </button>
              ) : (
                <span className="stat-foot-ok">
                  <Check size={11} />
                  全批已定分 · 0 份待核
                </span>
              )}
              {cohortStats.highRiskCount > 0 && (
                <button
                  type="button"
                  className={`history-stat-chip danger ${statusFilter === "high_risk" ? "active" : ""}`}
                  onClick={() => updateFilters({ statusFilter: statusFilter === "high_risk" ? "all" : "high_risk" })}
                  title="点击筛选存疑已扣分答卷"
                >
                  存疑扣分 {cohortStats.highRiskCount}
                </button>
              )}
            </div>
          </article>

          <article className="history-stat-cell">
            <div className="stat-head">
              <span className="stat-label">
                {cohortStats.mode === "single_template"
                  ? `均分 · 得分率 ${formatHistoryPct(cohortStats.scoreRate)}`
                  : "跨题平均得分率 · 中位数"}
              </span>
              {cohortStats.difficultyLabel && (
                <span className="stat-diff-badge">{cohortStats.difficultyLabel}</span>
              )}
            </div>
            <div className="stat-main-row">
              {cohortStats.mode === "single_template" ? (
                <>
                  <strong className="stat-primary-num">
                    {cohortStats.meanScore} <small>/ {cohortStats.totalScore}</small>
                  </strong>
                  <span className="stat-inline-sub">中位 {cohortStats.medianScore} 分</span>
                </>
              ) : (
                <>
                  <strong className="stat-primary-num">{formatHistoryPct(cohortStats.scoreRate)}</strong>
                  <span className="stat-inline-sub">中位 {formatHistoryPct(cohortStats.medianScoreRate)}</span>
                </>
              )}
            </div>
            <div className="stat-foot">
              {cohortStats.mode === "single_template" ? (
                <span className="stat-foot-text" title={cohortStats.discriminationLabel}>
                  σ = {cohortStats.stdDev} · {cohortStats.minScore}~{cohortStats.maxScoreObserved}分 ·{" "}
                  <em className={`stat-disc-inline disc-tone-${cohortStats.discriminationTone}`}>
                    {cohortStats.discriminationIndex !== null
                      ? `区分度 D=${cohortStats.discriminationIndex.toFixed(2)}`
                      : "样本<10"}
                  </em>
                </span>
              ) : (
                <span className="stat-foot-text">
                  覆盖 {cohortStats.templateCount} 套评分标准 · 离散度 σ = {formatHistoryPct(cohortStats.scoreRateStdDev)}
                </span>
              )}
            </div>
          </article>

          <article className="history-stat-cell">
            <div className="stat-head">
              <span className="stat-label">得失分构成</span>
              <span className="stat-muted-tag">点击胶囊快筛</span>
            </div>
            <div className="history-stat-pills" role="group" aria-label="按满分扣分零分快速筛选">
              <button
                type="button"
                disabled={cohortStats.fullScoreCount === 0 && scorePreset !== "full"}
                className={`history-stat-pill full ${scorePreset === "full" ? "active" : ""} ${cohortStats.fullScoreCount === 0 && scorePreset !== "full" ? "is-zero" : ""}`}
                onClick={() => toggleScorePresetQuick("full")}
                title={cohortStats.fullScoreCount > 0 ? "点击筛选满分答卷（再次点击恢复全部）" : "当前无满分答卷"}
              >
                <span>满分</span>
                <strong>{cohortStats.fullScoreCount}</strong>
                <em>{formatHistoryPct(cohortStats.fullScoreRate, 0)}</em>
              </button>
              <button
                type="button"
                disabled={cohortStats.partialScoreCount === 0 && scorePreset !== "partial"}
                className={`history-stat-pill partial ${scorePreset === "partial" ? "active" : ""} ${cohortStats.partialScoreCount === 0 && scorePreset !== "partial" ? "is-zero" : ""}`}
                onClick={() => toggleScorePresetQuick("partial")}
                title={cohortStats.partialScoreCount > 0 ? "点击筛选有扣分的答卷（再次点击恢复全部）" : "当前无部分扣分答卷"}
              >
                <span>有扣分</span>
                <strong>{cohortStats.partialScoreCount}</strong>
                <em>{formatHistoryPct(cohortStats.partialScoreRate, 0)}</em>
              </button>
              <button
                type="button"
                disabled={cohortStats.zeroScoreCount === 0 && scorePreset !== "zero"}
                className={`history-stat-pill zero ${scorePreset === "zero" ? "active" : ""} ${cohortStats.zeroScoreCount === 0 && scorePreset !== "zero" ? "is-zero" : ""}`}
                onClick={() => toggleScorePresetQuick("zero")}
                title={cohortStats.zeroScoreCount > 0 ? "点击筛选零分答卷（再次点击恢复全部）" : "当前无零分答卷"}
              >
                <span>零分</span>
                <strong>{cohortStats.zeroScoreCount}</strong>
                <em>{formatHistoryPct(cohortStats.zeroScoreRate, 0)}</em>
              </button>
            </div>
          </article>

          <article className="history-stat-cell">
            <div className="stat-head">
              <span className="stat-label">能力四档分布</span>
              <span className="stat-muted-tag">点击档位快筛</span>
            </div>
            <div className="history-band-bar" aria-hidden="true">
              {cohortStats.proficiencyBands.map((band) => (
                band.count > 0 ? (
                  <i
                    key={band.band}
                    className={band.band}
                    style={{ width: `${Math.max(4, band.rate * 100)}%` }}
                    title={`${band.label}（${band.rangeText}${band.scoreRangeHint ? ` · ${band.scoreRangeHint}` : ""}）：${band.count} 份（${formatHistoryPct(band.rate)}）`}
                  />
                ) : null
              ))}
            </div>
            <div className="history-band-chips" role="group" aria-label="按得分率能力档位筛选">
              {cohortStats.proficiencyBands.map((band) => {
                const isZero = band.count === 0 && scorePreset !== band.preset;
                return (
                  <button
                    key={band.band}
                    type="button"
                    disabled={isZero}
                    className={`history-band-btn ${band.band} ${scorePreset === band.preset ? "active" : ""} ${isZero ? "is-zero" : ""}`}
                    onClick={() => toggleScorePresetQuick(band.preset)}
                    title={
                      isZero
                        ? `${band.label}（得分率 ${band.rangeText}${band.scoreRangeHint ? ` · ${band.scoreRangeHint}` : ""}）：当前 0 份`
                        : `${band.label}（得分率 ${band.rangeText}${band.scoreRangeHint ? ` · ${band.scoreRangeHint}` : ""}）：${band.count} 份（${formatHistoryPct(band.rate)}），点击筛选该档答卷`
                    }
                  >
                    <span>{band.shortLabel}</span>
                    <strong>{band.count}</strong>
                  </button>
                );
              })}
            </div>
          </article>
        </div>
      </section>
    )}

    {!loading && selectedTemplateCard && cohortStats.sampleCount === 0 && (
      <section className="desktop-section history-empty-cohort-bar">
        <span>
          当前选定评分标准「<strong><MathText value={selectedTemplateCard.title} detectUnwrappedLatex /></strong>」（满分 {selectedTemplateCard.totalScore} 分）暂无有效批改答卷
          {statsScopeHint ? `（受限于${statsScopeHint.replace(/^ · /, "")}条件）` : ""}。
        </span>
        <div>
          {(query.trim() || timeFilter !== "all") && (
            <button type="button" className="desktop-secondary-action" onClick={() => updateFilters({ query: "", timeFilter: "all" })}>
              清除时间/搜索限制
            </button>
          )}
          <a className="desktop-secondary-action" href={`/templates/${encodeURIComponent(selectedTemplateCard.templateId)}?electron=1`}>
            打开评分标准试评
          </a>
        </div>
      </section>
    )}

    <section className="desktop-section teacher-history-table-panel">
      {/* 单行紧凑统一工具栏：状态页签 + 搜索 + 筛选与排序 + 计数（保障 1180×720 首屏密度） */}
      <div className="teacher-history-unified-bar">
        <div className="teacher-history-tabs" role="tablist" aria-label="批改记录状态">
          <button type="button" role="tab" aria-selected={statusFilter === "all"} onClick={() => updateFilters({ statusFilter: "all" })}>
            全部答卷 <span>{scopedHistorySummary.total}</span>
          </button>
          <button type="button" role="tab" aria-selected={statusFilter === "completed"} onClick={() => updateFilters({ statusFilter: "completed" })}>
            已完成 <span>{scopedHistorySummary.completed}</span>
          </button>
          <button type="button" role="tab" aria-selected={statusFilter === "needs_review"} onClick={() => updateFilters({ statusFilter: "needs_review" })}>
            待处理异常 <span>{reviewCount}</span>
          </button>
        </div>

        <div className="teacher-history-toolbar-right">
          {isPipelineActive && (
            <small className="history-live-pill">
              <span className="desktop-live-dot online pulse" />
              实时批改中
            </small>
          )}
          <label className="desktop-history-search-input">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => updateFilters({ query: event.target.value })}
              placeholder={selectedTemplateCard ? "查找本题答卷尾号或线索" : "查找答卷或评分标准"}
            />
            {query && (
              <button
                type="button"
                className="desktop-input-clear"
                title="清空搜索词"
                onClick={() => updateFilters({ query: "" })}
              >
                <X size={12} />
              </button>
            )}
          </label>

          <button
            type="button"
            className={`desktop-filter-toggle-btn ${showFilters || hasDrawerFilters ? "active" : ""}`}
            onClick={() => updateFilters({ showFilters: !showFilters })}
            title="展开或折叠筛选与排序面板"
          >
            <SlidersHorizontal size={14} />
            <span>筛选与排序</span>
            {hasDrawerFilters && <span className="desktop-filter-active-dot" />}
            <ChevronDown size={13} className={showFilters ? "rotate-180" : ""} />
          </button>

          <span className="desktop-history-count-meta">
            {filtered.length === scopedBaseRows.length
              ? `共 ${scopedBaseRows.length} 份`
              : `已筛 ${filtered.length} / ${scopedBaseRows.length} 份`}
          </span>
        </div>
      </div>

      {/* 筛选与排序展开面板 */}
      {showFilters && (
        <div className="desktop-filter-panel">
          <div className="desktop-filter-grid">
            <div className="desktop-filter-item">
              <label>批改状态</label>
              <select value={statusFilter} onChange={(e) => updateFilters({ statusFilter: e.target.value as HistoryStatusOption })}>
                <option value="all">全部状态</option>
                <option value="high_risk">存疑已扣分（高风险）</option>
                <option value="needs_review">待人工核对</option>
                <option value="completed">已完成</option>
                <option value="failed">批改失败</option>
              </select>
            </div>

            <div className="desktop-filter-item">
              <label>得分筛选</label>
              <div className="desktop-filter-score-inputs">
                <select
                  value={scorePreset}
                  onChange={(e) => {
                    const next = e.target.value as HistoryScorePreset;
                    updateFilters(next === "custom" ? { scorePreset: next } : { scorePreset: next, customMinScore: "", customMaxScore: "" });
                  }}
                >
                  <option value="all">全部得分</option>
                  <option value="full">满分答卷</option>
                  <option value="zero">零分答卷</option>
                  <option value="partial">扣分答卷</option>
                  <option value="band_excellent">优秀档（≥85%）</option>
                  <option value="band_good">良好档（70%–84.9%）</option>
                  <option value="band_pass">及格档（60%–69.9%）</option>
                  <option value="band_weak">待强化档（&lt;60%）</option>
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
                      onChange={(e) => updateFilters({ customMinScore: e.target.value, scorePreset: "custom" })}
                    />
                    <span>~</span>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      placeholder="最高"
                      value={customMaxScore}
                      onChange={(e) => updateFilters({ customMaxScore: e.target.value, scorePreset: "custom" })}
                    />
                    <span>分</span>
                  </div>
                )}
              </div>
            </div>

            <div className="desktop-filter-item">
              <label>批改时间</label>
              <select value={timeFilter} onChange={(e) => updateFilters({ timeFilter: e.target.value as HistoryTimeOption })}>
                <option value="all">全部时间</option>
                <option value="today">今天</option>
                <option value="24h">过去 24 小时</option>
                <option value="3d">过去 3 天</option>
                <option value="7d">过去 7 天</option>
              </select>
            </div>

            <div className="desktop-filter-item">
              <label>排序方式</label>
              <select value={sortOption} onChange={(e) => updateFilters({ sortOption: e.target.value as HistorySortOption })}>
                {Object.entries(HISTORY_SORT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="desktop-filter-panel-footer">
            <label className="history-superseded-toggle">
              <input
                type="checkbox"
                checked={includeSuperseded}
                onChange={(e) => updateFilters({ includeSuperseded: e.target.checked })}
              />
              <span>显示已被重评替换的历史旧版记录（全库共 {supersededRecordIds.size} 条）</span>
            </label>
            {hasActiveFilters && (
              <button type="button" className="desktop-filter-reset-btn" onClick={() => resetFilters()}>
                <RotateCcw size={13} />
                重置筛选与排序
              </button>
            )}
          </div>
        </div>
      )}

      {/* 已生效细分筛选标签栏（仅在除顶部评分标准卡片之外有细分过滤时显示，避免重复占高） */}
      {hasSubFilters && (
        <div className="desktop-active-filter-tags">
          <span className="desktop-tags-title">细分筛选：</span>
          {statusFilter !== "all" && (
            <span className="desktop-filter-tag">
              状态: {statusFilter === "high_risk" ? "存疑已扣分" : statusFilter === "needs_review" ? "待人工核对" : statusFilter === "completed" ? "已完成" : "批改失败"}
              <button type="button" title="移除该筛选" onClick={() => updateFilters({ statusFilter: "all" })}><X size={12} /></button>
            </span>
          )}
          {scorePreset !== "all" && (
            <span className="desktop-filter-tag">
              得分: {formatHistoryScorePresetLabel(scorePreset, customMinScore, customMaxScore)}
              <button type="button" title="移除该筛选" onClick={() => updateFilters({ scorePreset: "all", customMinScore: "", customMaxScore: "" })}><X size={12} /></button>
            </span>
          )}
          {timeFilter !== "all" && (
            <span className="desktop-filter-tag">
              时间: {timeFilter === "today" ? "今天" : timeFilter === "24h" ? "24小时内" : timeFilter === "3d" ? "3天内" : "7天内"}
              <button type="button" title="移除该筛选" onClick={() => updateFilters({ timeFilter: "all" })}><X size={12} /></button>
            </span>
          )}
          {sortOption !== "time_desc" && (
            <span className="desktop-filter-tag">
              {HISTORY_SORT_LABELS[sortOption]}
              <button type="button" title="恢复默认排序" onClick={() => updateFilters({ sortOption: "time_desc" })}><X size={12} /></button>
            </span>
          )}
          {includeSuperseded && (
            <span className="desktop-filter-tag">
              含重评历史旧版
              <button type="button" title="隐藏重评旧版" onClick={() => updateFilters({ includeSuperseded: false })}><X size={12} /></button>
            </span>
          )}
          <button
            type="button"
            className="desktop-filter-clear-all"
            onClick={() => updateFilters({
              statusFilter: "all",
              scorePreset: "all",
              customMinScore: "",
              customMaxScore: "",
              timeFilter: "all",
              sortOption: "time_desc",
              includeSuperseded: false
            })}
          >
            清空细分条件
          </button>
        </div>
      )}

      {/* 批量操作工具栏 */}
      {selectedIds.size > 0 && <GlassToolbar edge="floating" shape="capsule" refraction="optical" className="desktop-bulk-toolbar" debugLabel="HistoryBulkToolbar">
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
          <GlassControl
            as="button"
            size="sm"
            className="desktop-secondary-action"
            onClick={toggleAllFiltered}
          >
            {allFilteredSelected ? "取消跨页全选" : `全选所有匹配结果 (${filtered.length})`}
          </GlassControl>
        )}
        <span>已选择 {selectedIds.size} 条</span>
        <GlassControl
          as="button"
          size="sm"
          tone="danger"
          className="desktop-danger-action"
          disabled={!selectedIds.size || deleting}
          onClick={() => void removeSelected()}
        >
          {deleting ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}
          {deleting ? "正在删除" : "删除所选"}
        </GlassControl>
      </GlassToolbar>}
      <div className="desktop-table-wrap" ref={tableWrapRef}>
        <table className="desktop-table desktop-history-table">
          <thead>
            <tr>
              <th className="desktop-selection-cell"><input type="checkbox" aria-label="全选本页答卷" checked={allPageSelected} disabled={!pageIds.length || deleting} onChange={togglePageSelection} /></th>
              <th>答卷</th>
              <th>{selectedTemplateCard ? "逐问得分明细" : "评分标准"}</th>
              <th>自动得分</th>
              <th>状态</th>
              <th>批改时间</th>
              <th className="desktop-history-duration" aria-sort={sortOption === "duration_asc" ? "ascending" : sortOption === "duration_desc" ? "descending" : undefined}>批改耗时</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {virtualRange.topSpacerPx > 0 && (
              <tr aria-hidden="true" className="desktop-virtual-spacer">
                <td colSpan={8} style={{ height: virtualRange.topSpacerPx, padding: 0, border: 0 }} />
              </tr>
            )}
            {renderedRows.map(({ record, templateTitle, rubric }) => {
              const meta = rowMetaMap.get(record.id);
              const effectiveRubric = meta?.effectiveRubric ?? (record.rubricSnapshot ?? rubric);
              const highRisk = meta?.highRisk ?? detectHighRiskDeductions(record.result, effectiveRubric, record.siteSubmission);
              const pendingReview = meta?.pendingReview ?? (teacherRecordStatus(record) === "pending");
              const isNewlyAdded = newlyAddedIds.has(record.id);
              const isSupersededRow = supersededRecordIds.has(record.id);
              const cleanTitle = meta?.cleanTitle ?? cleanRecordDisplayTitle(formatRecordTaskLabel(record).title);
              const cleanClue = meta?.cleanClue ?? stripRawFingerprintClue(formatRecordTaskLabel(record).clue);
              const isSimulated = meta?.isSimulated ?? inferSourceContextFromRecord(record).isSimulated;
              const siteBadge = meta?.siteBadge ?? siteSubmissionBadge(record);
              const revBadge = meta?.revBadge ?? humanReviewBadge(record);
              const effectiveReview = meta?.effectiveReview ?? getEffectiveHumanReview(record);
              const createdAtLabel = meta?.createdAtLabel ?? new Date(record.createdAt).toLocaleString("zh-CN", { hour12: false });
              const showSitePill = siteBadge.tone === "uncertain" || siteBadge.tone === "unsubmitted";
              const showRevPill = revBadge.tone !== "auto" && revBadge.tone !== "pending";
              const rowClasses = [
                selectedIds.has(record.id) ? "selected" : "",
                isNewlyAdded ? "desktop-history-row-new" : "",
                isSupersededRow ? "desktop-history-row-superseded" : "",
                pendingReview && highRisk.isHighRisk ? "desktop-history-row-high-risk" : "",
                pendingReview && highRisk.hasExtractedMatchRisk ? "critical" : ""
              ].filter(Boolean).join(" ");
              const recordHref = buildRecordRouteWithHistoryFilters(record.id, filters, { electron: true });
              return <tr
                className={rowClasses}
                key={record.id}
                onMouseEnter={() => prefetchRecordDetail(record.id)}
                onClick={(event) => { if (!(event.target as Element).closest("a,button,input,label")) pushRoute(recordHref); }}
              >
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
                  <a className="desktop-history-filename teacher-record-title" href={recordHref} title="查看本份答卷原图切图与判分依据">
                    {cleanTitle}
                    {isSimulated && (
                      <span className="optical-sim-pill">模拟</span>
                    )}
                    {isSupersededRow && (
                      <span className="optical-sim-pill is-superseded-pill" title="该记录已被后续重评的新版本替代">已重评旧版</span>
                    )}
                    {isNewlyAdded && (
                      <span className="desktop-history-badge-new" title="刚刚完成批改">
                        <Sparkles size={11} />NEW
                      </span>
                    )}
                  </a>
                  {(() => {
                    const artifactCount = resolveRecordArtifactCount(record);
                    return (cleanClue || artifactCount > 0) && (
                      <small className="desktop-history-submeta">
                        {[
                          cleanClue,
                          artifactCount > 0 ? `${artifactCount} 份切图证据` : ""
                        ].filter(Boolean).join(" · ")}
                      </small>
                    );
                  })()}
                </td>
                <td>
                  {selectedTemplateCard && record.result.subquestions && record.result.subquestions.length > 0 ? (
                    <div className="history-subq-mini-strip">
                      {record.result.subquestions.map((sq, sqIdx) => {
                        const isFull = sq.maxScore > 0 && Math.abs(sq.score - sq.maxScore) < 1e-6;
                        const isZero = sq.score <= 0;
                        const qType = effectiveRubric?.questionType ?? selectedTemplateCard.questionType;
                        const shortTitle = formatSubquestionShortLabel(sq.title, sq.id, qType) || `(${sqIdx + 1})`;
                        const readableShortLen = buildReadableFallbackText(shortTitle).length;
                        return (
                          <span
                            key={sq.id || sqIdx}
                            className={`history-subq-mini-chip ${isFull ? "full" : isZero ? "zero" : "partial"}`}
                            title={`${buildReadableFallbackText(sq.title || `第(${sqIdx + 1})问`)}：${sq.score} / ${sq.maxScore} 分`}
                          >
                            <em>{readableShortLen > 6 ? `(${sqIdx + 1})` : <MathText value={shortTitle} detectUnwrappedLatex />}</em>
                            <b>{sq.score}/{sq.maxScore}</b>
                          </span>
                        );
                      })}
                    </div>
                  ) : (
                    <span><MathText value={templateTitle} detectUnwrappedLatex /></span>
                  )}
                </td>
                <td>
                  <b className="desktop-history-score" aria-label={`自动判分 ${record.result.score} 分，满分 ${record.result.maxScore}`}>
                    <span className="teacher-score-value">{record.result.score}</span><span className="teacher-score-max"> / {record.result.maxScore}</span>
                  </b>
                  {effectiveReview.suggestedScore !== undefined && (
                    <span className="desktop-score-lost-tag" title="本机人工建议修正分数（不会自动回写智学网）">
                      建议改 {effectiveReview.suggestedScore} 分
                    </span>
                  )}
                </td>
                <td>
                  <div className="desktop-history-status">
                    {pendingReview && highRisk.isHighRisk ? (
                      <span className={`desktop-status-label ${highRisk.hasExtractedMatchRisk ? "critical" : "danger"}`}>
                        {highRisk.hasExtractedMatchRisk ? <AlertOctagon size={12} /> : <AlertTriangle size={12} />}
                        {highRisk.hasExtractedMatchRisk ? "提取命中但存疑 0分" : `存疑已扣分 -${highRisk.totalLostScore}分`}
                      </span>
                    ) : (
                      <span className={`desktop-status-label ${!pendingReview && record.result.status !== "failed" ? "locked" : "warning"}`}>
                        {!pendingReview && record.result.status !== "failed" ? <Check size={12} /> : <AlertTriangle size={12} />}
                        {record.result.status === "failed" ? "批改失败" : pendingReview ? "待人工核对" : "已完成"}
                      </span>
                    )}
                    {(showSitePill || showRevPill) && (
                      <div className="optical-history-dual-pills">
                        {showSitePill && (
                          <span className={`optical-mini-pill site-${siteBadge.tone}`}>
                            {siteBadge.label}
                          </span>
                        )}
                        {showRevPill && (
                          <span className={`optical-mini-pill rev-${revBadge.tone}`}>
                            {revBadge.label}
                          </span>
                        )}
                      </div>
                    )}
                    {pendingReview && highRisk.isHighRisk ? (
                      <small className="desktop-history-high-risk-summary" title={highRisk.items.map((i: { reason: string }) => buildReadableFallbackText(i.reason)).join("\n")}>
                        <MathText value={highRisk.shortSummary} detectUnwrappedLatex />
                      </small>
                    ) : pendingReview ? (
                      <small><MathText value={humanizeTeacherPendingReason(record.result.reviewReasons)} detectUnwrappedLatex /></small>
                    ) : null}
                  </div>
                </td>
                <td>{createdAtLabel}</td>
                <td className="desktop-history-duration">{formatHistoryDuration(record.result.metrics?.durationMs)}</td>
                <td>
                  <div className="desktop-history-actions">
                    <a
                      className="desktop-history-open"
                      title="查看自动判分与答卷证据"
                      aria-label={`打开批改记录 ${record.result.fileName}`}
                      href={recordHref}
                    >
                      <ChevronRight size={16} />
                    </a>
                  </div>
                </td>
              </tr>;
            })}
            {virtualRange.bottomSpacerPx > 0 && (
              <tr aria-hidden="true" className="desktop-virtual-spacer">
                <td colSpan={8} style={{ height: virtualRange.bottomSpacerPx, padding: 0, border: 0 }} />
              </tr>
            )}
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
                        onClick={() => resetFilters(true)}
                      >
                        清空筛选条件
                      </button>
                    </div>
                  ) : (
                    <div className="brand-table-empty">
                      <img src={emptyRecordsIllustration} width={132} height={79} alt="" />
                      <span>暂无批改记录</span>
                    </div>
                  )}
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
                onChange={(e) => updateFilters({ pageSize: Number(e.target.value) })}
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
              onClick={() => updateFilters({ page: 1 })}
              title="第一页"
            >
              首页
            </button>
            <button
              type="button"
              className="desktop-pagination-btn"
              disabled={currentPage <= 1}
              onClick={() => updateFilters({ page: Math.max(1, currentPage - 1) })}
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
              onClick={() => updateFilters({ page: Math.min(totalPages, currentPage + 1) })}
              title="下一页"
            >
              下一页
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="desktop-pagination-btn"
              disabled={currentPage >= totalPages}
              onClick={() => updateFilters({ page: totalPages })}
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

function RecordPage({
  recordId,
  commercialStandalone = false,
  historyFilters
}: {
  recordId?: string;
  commercialStandalone?: boolean;
  historyFilters?: HistoryFilterState;
}) {
  const returnHistoryFilters = useMemo(() => {
    const search = typeof window !== "undefined" ? window.location.search : "";
    if (hasHistoryFilterQueryParams(search)) {
      return parseHistoryFiltersFromSearch(search, historyFilters);
    }
    return historyFilters ?? readHistoryFilterState(typeof window !== "undefined" ? window.sessionStorage : undefined, "");
  }, [historyFilters, recordId]);
  const backToHistoryHref = useMemo(
    () => buildHistoryRouteWithFilters(returnHistoryFilters, { electron: true }),
    [returnHistoryFilters]
  );
  const buildSiblingRecordHref = useCallback(
    (targetId: string) => buildRecordRouteWithHistoryFilters(targetId, returnHistoryFilters, { electron: true }),
    [returnHistoryFilters]
  );

  const [recordOrder, setRecordOrder] = useState<GradingHistoryRecord[]>(() => getHistoryNavigationOrder());
  const orderAbortRef = useRef<AbortController | null>(null);
  const reloadRecordOrder = useCallback((force = false) => {
    orderAbortRef.current?.abort();
    const controller = new AbortController();
    orderAbortRef.current = controller;
    void loadHistoryListIfChanged({ signal: controller.signal, force })
      .then(({ snapshot }) => {
        if (controller.signal.aborted) return;
        const navOrder = getHistoryNavigationOrder();
        setRecordOrder(navOrder.length > 0 ? navOrder : snapshot.rows.map((row) => row.record));
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (getHistoryNavigationOrder().length === 0) {
      reloadRecordOrder(false);
    }
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<HistoryUpdatedEventDetail>).detail;
      if (detail?.updatedRow) {
        const updatedRow = detail.updatedRow;
        primeSharedRecordDetail(updatedRow, detail.revision ?? updatedRow.revision);
        setRecordOrder((items) => {
          let hit = false;
          const next = items.map((item) => {
            if (item.id === updatedRow.record.id) {
              hit = true;
              return updatedRow.record;
            }
            return item;
          });
          return hit ? next : items;
        });
        return;
      }
      if (detail?.templateId && getCachedHistoryList()) {
        void refreshTemplateHistoryRecords(detail.templateId)
          .then(({ snapshot }) => {
            if (!snapshot) return;
            const navOrder = getHistoryNavigationOrder();
            setRecordOrder(navOrder.length > 0 ? navOrder : snapshot.rows.map((row) => row.record));
          })
          .catch(() => reloadRecordOrder(false));
        return;
      }
      if (detail?.recordId) {
        void refreshSingleHistoryRecord(detail.recordId)
          .then(({ row }) => {
            if (!row) return;
            setRecordOrder((items) => {
              let hit = false;
              const next = items.map((item) => {
                if (item.id === row.record.id) {
                  hit = true;
                  return row.record;
                }
                return item;
              });
              return hit ? next : items;
            });
          })
          .catch(() => reloadRecordOrder(false));
        return;
      }
      reloadRecordOrder(false);
    };
    window.addEventListener("hengzhun:history-updated", onUpdated);
    return () => {
      orderAbortRef.current?.abort();
      orderAbortRef.current = null;
      window.removeEventListener("hengzhun:history-updated", onUpdated);
    };
  }, [reloadRecordOrder, recordId]);

  const initialRow = recordId ? getSharedRecordDetailCache().getCached(recordId) ?? null : null;
  const [detailRow, setDetailRow] = useState<HistoryRecordDetailRow | null>(initialRow);
  const [detailLoading, setDetailLoading] = useState<boolean>(() => Boolean(recordId && !initialRow));
  const [detailError, setDetailError] = useState("");
  const [actionError, setActionError] = useState("");
  const [showSwitchStatus, setShowSwitchStatus] = useState(false);

  const [auditPanelOpen, setAuditPanelOpen] = useState(false);
  const [modelCallsState, setModelCallsState] = useState<{
    recordId: string;
    calls: ModelCallHistoryEntry[] | null;
    loading: boolean;
    error: string;
  }>({ recordId: "", calls: null, loading: false, error: "" });
  const [auditDetailState, setAuditDetailState] = useState<{
    recordId: string;
    detail: GradingRecordAuditDetailPayload | null;
    loading: boolean;
    error: string;
  }>({ recordId: "", detail: null, loading: false, error: "" });
  const [auditRetryNonce, setAuditRetryNonce] = useState(0);
  const [modelCallsRetryNonce, setModelCallsRetryNonce] = useState(0);
  const heavyLoadGenRef = useRef(0);
  const heavyLoadAbortRef = useRef<AbortController | null>(null);

  const [artifactPreview, setArtifactPreview] = useState<GradingArtifact | null>(null);
  const [regrading, setRegrading] = useState(false);
  const [cachedReplaying, setCachedReplaying] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    setShowSwitchStatus(false);
    if (!detailLoading) return;
    const timer = window.setTimeout(() => setShowSwitchStatus(true), 150);
    return () => window.clearTimeout(timer);
  }, [detailLoading, recordId]);

  useEffect(() => {
    const cache = getSharedRecordDetailCache();
    const unsubscribe = subscribeSharedRecordDetail(({ row, loading, error: nextError }) => {
      setDetailRow(row);
      setDetailLoading(loading);
      setDetailError(nextError);
    });
    return () => {
      unsubscribe();
      cache.cancel({ silent: true });
    };
  }, []);

  useEffect(() => {
    if (!recordId) return;
    setActionError("");
    setArtifactPreview(null);
    const cache = getSharedRecordDetailCache();
    if (reloadNonce > 0) {
      cache.invalidate(recordId);
    }
    void cache.select(recordId);
  }, [recordId, reloadNonce]);

  const record = detailRow?.record ?? null;
  const templateId = detailRow?.templateId ?? "";
  const templateTitle = detailRow?.templateTitle ?? "";
  const rubric = detailRow?.rubric ?? null;

  const activeRecordId = record?.id ?? "";
  const activeHasHeavyAudit = record ? hasRecordHeavyAudit(record) : false;

  useEffect(() => {
    heavyLoadAbortRef.current?.abort();
    heavyLoadAbortRef.current = null;
    if (!auditPanelOpen || !activeRecordId) {
      return;
    }

    const gen = ++heavyLoadGenRef.current;
    const controller = new AbortController();
    heavyLoadAbortRef.current = controller;

    const cachedCalls = getCachedModelCalls(activeRecordId);
    if (cachedCalls !== undefined) {
      setModelCallsState({ recordId: activeRecordId, calls: cachedCalls, loading: false, error: "" });
    } else {
      setModelCallsState({ recordId: activeRecordId, calls: null, loading: true, error: "" });
      void fetchRecordModelCalls(activeRecordId, controller.signal)
        .then((calls) => {
          if (controller.signal.aborted || gen !== heavyLoadGenRef.current) return;
          setModelCallsState({ recordId: activeRecordId, calls, loading: false, error: "" });
        })
        .catch((reason) => {
          if (controller.signal.aborted || gen !== heavyLoadGenRef.current) return;
          setModelCallsState({
            recordId: activeRecordId,
            calls: null,
            loading: false,
            error: reason instanceof Error ? reason.message : "模型调用记录读取失败，请稍后重试"
          });
        });
    }

    if (activeHasHeavyAudit) {
      const cachedAudit = getCachedAuditDetail(activeRecordId);
      if (cachedAudit !== undefined) {
        setAuditDetailState({ recordId: activeRecordId, detail: cachedAudit, loading: false, error: "" });
      } else {
        setAuditDetailState({ recordId: activeRecordId, detail: null, loading: true, error: "" });
        void fetchRecordAuditDetail(activeRecordId, controller.signal)
          .then((detail) => {
            if (controller.signal.aborted || gen !== heavyLoadGenRef.current) return;
            setAuditDetailState({ recordId: activeRecordId, detail, loading: false, error: "" });
          })
          .catch((reason) => {
            if (controller.signal.aborted || gen !== heavyLoadGenRef.current) return;
            setAuditDetailState({
              recordId: activeRecordId,
              detail: null,
              loading: false,
              error: reason instanceof Error ? reason.message : "重型 OCR 与多轮审计记录读取失败，请稍后重试"
            });
          });
      }
    } else {
      setAuditDetailState({ recordId: activeRecordId, detail: null, loading: false, error: "" });
    }

    return () => {
      controller.abort();
      if (heavyLoadAbortRef.current === controller) {
        heavyLoadAbortRef.current = null;
      }
    };
  }, [auditPanelOpen, activeRecordId, activeHasHeavyAudit, auditRetryNonce, modelCallsRetryNonce]);

  const effectiveRecord = useMemo(() => {
    if (!record) return null;
    if (auditDetailState.recordId === record.id && auditDetailState.detail) {
      return mergeAuditDetailIntoRecord(record, auditDetailState.detail);
    }
    return record;
  }, [record, auditDetailState]);

  const activeModelCalls = record && modelCallsState.recordId === record.id ? modelCallsState.calls : null;
  const activeModelCallsLoading = Boolean(record && modelCallsState.recordId === record.id && modelCallsState.loading);
  const activeModelCallsError = record && modelCallsState.recordId === record.id ? modelCallsState.error : "";
  const activeAuditDetailLoading = Boolean(record && auditDetailState.recordId === record.id && auditDetailState.loading);
  const activeAuditDetailError = record && auditDetailState.recordId === record.id ? auditDetailState.error : "";

  const retryAuditDetail = useCallback(() => {
    if (!activeRecordId) return;
    evictCachedAuditDetail(activeRecordId);
    setAuditRetryNonce((n) => n + 1);
  }, [activeRecordId]);

  const retryModelCalls = useCallback(() => {
    if (!activeRecordId) return;
    evictCachedModelCalls(activeRecordId);
    setModelCallsRetryNonce((n) => n + 1);
  }, [activeRecordId]);

  const regrade = useCallback(async (resultId: string) => {
    if (!templateId || regrading || cachedReplaying) return;
    setRegrading(true);
    setActionError("");
    try {
      const next = await api<GradingResult>(`/api/templates/${encodeURIComponent(templateId)}/regrade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resultId, reason: "从批改记录发起重新批改" })
      });
      if (getCachedHistoryList()) {
        await refreshTemplateHistoryRecords(templateId).catch(() => {
          invalidateHistoryServiceCaches();
        });
      } else {
        invalidateHistoryServiceCaches();
      }
      window.dispatchEvent(new CustomEvent<HistoryUpdatedEventDetail>("hengzhun:history-updated", {
        detail: { recordId: next.id, templateId, kind: "regrade" }
      }));
      pushRoute(buildSiblingRecordHref(next.id));
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "历史答卷重新批改失败");
    } finally {
      setRegrading(false);
    }
  }, [templateId, regrading, cachedReplaying, buildSiblingRecordHref]);

  const replayCachedOcr = useCallback(async (resultId: string) => {
    if (!templateId || regrading || cachedReplaying) return;
    setCachedReplaying(true);
    setActionError("");
    try {
      const next = await api<GradingResult>(`/api/templates/${encodeURIComponent(templateId)}/replay-cached-ocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resultId, reason: "从批改记录详情发起缓存 OCR 完整链路回放" })
      });
      if (getCachedHistoryList()) {
        await refreshTemplateHistoryRecords(templateId).catch(() => {
          invalidateHistoryServiceCaches();
        });
      } else {
        invalidateHistoryServiceCaches();
      }
      window.dispatchEvent(new CustomEvent<HistoryUpdatedEventDetail>("hengzhun:history-updated", {
        detail: { recordId: next.id, templateId, kind: "regrade" }
      }));
      pushRoute(buildSiblingRecordHref(next.id));
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "缓存 OCR 回放失败");
    } finally {
      setCachedReplaying(false);
    }
  }, [templateId, regrading, cachedReplaying, buildSiblingRecordHref]);

  const activeNavId = recordId || record?.id || "";
  const recordIndex = useMemo(
    () => (activeNavId ? recordOrder.findIndex((item) => item.id === activeNavId || item.result.id === activeNavId) : -1),
    [recordOrder, activeNavId]
  );
  const previous = recordIndex > 0 ? recordOrder[recordIndex - 1] : undefined;
  const next = recordIndex >= 0 ? recordOrder[recordIndex + 1] : undefined;
  const nextTwo = recordIndex >= 0 ? recordOrder[recordIndex + 2] : undefined;
  const nextException = useMemo(
    () => (activeNavId ? nextPendingReview(recordOrder, activeNavId) : undefined),
    [recordOrder, activeNavId]
  );

  // Silent adjacent prefetch (next, prev, next+2, nextPendingReview) for 0ms consecutive switching.
  useEffect(() => {
    if (!activeNavId) return;
    prefetchAdjacentRecordDetails([next?.id, previous?.id, nextTwo?.id, nextException]);
  }, [activeNavId, next?.id, previous?.id, nextTwo?.id, nextException]);

  useEffect(() => {
    if (!activeNavId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      const targetRecord = event.key === "ArrowLeft" ? previous : next;
      if (!targetRecord) return;
      event.preventDefault();
      pushRoute(buildSiblingRecordHref(targetRecord.id));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeNavId, previous, next, buildSiblingRecordHref]);

  const handleRecordUpdated = useCallback((updated: HistoryRecordDetailRow) => {
    primeSharedRecordDetail(updated, updated.revision);
    setDetailRow(updated);
    setRecordOrder((items) => items.map((item) => (item.id === updated.record.id ? updated.record : item)));
  }, []);

  const handleJumpToBrowser = useMemo(
    () => (commercialStandalone ? undefined : () => pushRoute("/jobs/current?electron=1")),
    [commercialStandalone]
  );

  const error = actionError || detailError;

  if (error && !record) {
    return (
      <div className="desktop-page-body">
        <div className="desktop-error-state desktop-error-banner" role="alert">
          <AlertTriangle size={18} />
          <span>{error}</span>
          <div className="desktop-error-banner-actions">
            <button type="button" className="desktop-secondary-action" onClick={() => setReloadNonce((n) => n + 1)}>
              <RefreshCw size={13} />重试
            </button>
            <a className="desktop-secondary-action" href={backToHistoryHref}><ArrowLeft size={13} />返回批改记录</a>
          </div>
        </div>
      </div>
    );
  }
  if (!record || !effectiveRecord) return <DesktopLoading label="正在检索批改记录" />;
  const cachedReplayAvailable = isCachedOcrReplayAvailable(effectiveRecord);
  return <div className="desktop-page-body desktop-record-detail-page teacher-record-page" data-record-id={record.id} aria-busy={detailLoading}>
    {error && (
      <div className="desktop-error-state desktop-error-banner" role="alert">
        <AlertTriangle size={17} />
        <span>{error}</span>
        <div className="desktop-error-banner-actions">
          <button type="button" className="desktop-secondary-action" onClick={() => setReloadNonce((n) => n + 1)}>
            <RefreshCw size={13} />重试
          </button>
          <button type="button" className="desktop-secondary-action" onClick={() => { setActionError(""); setDetailError(""); }} aria-label="关闭错误提示">
            <X size={13} />
          </button>
        </div>
      </div>
    )}
    <GlassToolbar
      as="nav"
      edge="floating"
      shape="capsule"
      refraction="vibrancy"
      className="teacher-record-navigation"
      aria-label="答卷浏览"
      debugLabel="RecordNavigation"
    >
      <GlassControl as="a" size="sm" className="desktop-secondary-action" href={backToHistoryHref}><ArrowLeft size={15} />返回批改记录</GlassControl>
      <span>
        {recordIndex >= 0 ? `第 ${recordIndex + 1} / ${recordOrder.length} 份` : "自动批改结果"}
        {detailLoading && showSwitchStatus ? " · 正在切换答卷…" : ""}
      </span>
      <div>
        <GlassControl as="button" size="sm" className="desktop-secondary-action" disabled={!previous} onClick={() => previous && pushRoute(buildSiblingRecordHref(previous.id))}><ChevronLeft size={15} />上一份</GlassControl>
        <GlassControl as="button" size="sm" className="desktop-secondary-action" disabled={!next} onClick={() => next && pushRoute(buildSiblingRecordHref(next.id))}>下一份<ChevronRight size={15} /></GlassControl>
        {nextException && <GlassControl as="button" size="sm" tone="accent" className="desktop-secondary-action teacher-exception-link" onClick={() => pushRoute(buildSiblingRecordHref(nextException))}>下一份待复核</GlassControl>}
      </div>
    </GlassToolbar>
    <div className="teacher-record-context">
      <div className="ms-detail-meta-strip">
        <SubjectBadge subject={rubric?.subject ?? effectiveRecord.result.nextgenAudit?.subject} size="compact" />
        <ParadigmBadge paradigm={rubric?.gradingParadigm ?? effectiveRecord.result.nextgenAudit?.gradingParadigm} questionType={rubric?.questionType ?? effectiveRecord.result.nextgenAudit?.questionType} subject={rubric?.subject} size="compact" />
        <strong><MathText value={templateTitle} detectUnwrappedLatex subject={rubric?.subject} /></strong>
      </div>
      <span>{new Date(record.createdAt).toLocaleString("zh-CN", { hour12: false })} · {(record.result.metrics.durationMs / 1000).toFixed(1)} 秒 · 评分标准 v{record.result.rubricVersion}</span>
    </div>
    {effectiveRecord.result.subquestions.some((sq) => Boolean(sq.bandResult) || (sq.pathScores?.length ?? 0) > 0 || Boolean(sq.anyKCapApplied?.cappedPointIds.length)) && (
      <section className="ms-record-highlights" aria-label="多学科评分亮点（分档、扣分与择优路径）">
        {effectiveRecord.result.subquestions.map((sq) => {
          const hasMeta = Boolean(sq.bandResult) || (sq.pathScores?.length ?? 0) > 0 || Boolean(sq.anyKCapApplied?.cappedPointIds.length);
          if (!hasMeta) return null;
          return (
            <div className="ms-record-highlight-item" key={sq.id}>
              <div className="ms-record-highlight-head">
                <strong><MathText value={sq.title || sq.id} detectUnwrappedLatex subject={rubric?.subject} /></strong>
                <span>{sq.score} / {sq.maxScore} 分</span>
              </div>
              <SubquestionResultMultiSubjectMeta subquestion={sq} subject={rubric?.subject} compact />
            </div>
          );
        })}
      </section>
    )}
    <div className="teacher-record-grid-shell">
      {detailLoading && showSwitchStatus && (
        <div className="teacher-record-switch-hint" role="status" aria-live="polite">
          <LoaderCircle size={14} className="spin" />
          <span>正在切换答卷并加载卷面图像，请稍候…</span>
        </div>
      )}
      <div className={`teacher-record-grid${detailLoading && showSwitchStatus ? " is-switching" : ""}`} inert={detailLoading}>
        <section className="teacher-record-evidence" aria-label="原始答卷与局部证据"><OpticalEvidenceStage record={record} /></section>
        <section className="teacher-record-decisions" aria-label="AI 自动判分依据">{rubric && detailRow && <AiDecisionProcessPanel key={record.id} row={detailRow} commercialStandalone={commercialStandalone} onUpdated={handleRecordUpdated} onJumpToBrowser={handleJumpToBrowser} />}</section>
      </div>
    </div>
    <details
      className="teacher-technical-audit"
      open={auditPanelOpen}
      onToggle={(event) => setAuditPanelOpen(event.currentTarget.open)}
    >
      <summary><FileText size={15} /><div><strong>完整报告与调用记录</strong><span>重新批改、逐点评分、模型调用与历史证据文件</span></div><ChevronDown size={15} /></summary>
      {auditPanelOpen && (
        <>
          {activeAuditDetailLoading && (
            <div className="record-audit-loading-bar" role="status" aria-live="polite">
              <LoaderCircle size={14} className="spin" />
              <span>正在按需加载 OCR 原始识别与多轮审计详情…</span>
            </div>
          )}
          {activeAuditDetailError && (
            <div className="record-audit-error-bar" role="alert">
              <AlertTriangle size={15} />
              <span>重型 OCR / 多轮审计加载失败：{activeAuditDetailError}</span>
              <button type="button" className="desktop-secondary-action" onClick={retryAuditDetail}>
                <RefreshCw size={13} />重试加载
              </button>
            </div>
          )}
          <section className="desktop-section desktop-record-audit">
            <ResultDetail
              result={effectiveRecord.result}
              rubric={rubric ?? undefined}
              answerImageUrl={effectiveRecord.answerImage.url}
              artifacts={effectiveRecord.artifacts}
              canRegrade={Boolean(templateId)}
              regrading={regrading}
              scoreViewTransitionName={sharedElementName("prism-record-score", effectiveRecord.id)}
              onRegrade={regrade}
              onPreviewArtifact={(artifact) => setArtifactPreview(artifact)}
              onCachedReplay={cachedReplayAvailable ? replayCachedOcr : undefined}
              cachedReplaying={cachedReplaying}
              cachedReplayUnavailable={effectiveRecord.result.gradingPipeline === "large_question" && !cachedReplayAvailable}
            />
          </section>
          {activeModelCallsError ? (
            <section className="model-call-history">
              <div className="record-audit-error-bar" role="alert">
                <AlertTriangle size={15} />
                <span>模型调用记录加载失败：{activeModelCallsError}</span>
                <button type="button" className="desktop-secondary-action" onClick={retryModelCalls}>
                  <RefreshCw size={13} />重试加载
                </button>
              </div>
            </section>
          ) : activeModelCalls ? (
            <ModelCallHistory calls={activeModelCalls} />
          ) : (
            <section className="model-call-history">
              <div className="model-call-history-empty">
                {activeModelCallsLoading ? "正在读取本题模型原始调用…" : "暂无本题模型调用记录"}
              </div>
            </section>
          )}
          {effectiveRecord.artifacts && <GradingArtifactList resultId={effectiveRecord.result.id} artifacts={effectiveRecord.artifacts} onPreview={(artifact) => setArtifactPreview(artifact)} />}
          {artifactPreview && <GradingArtifactPreview artifact={artifactPreview} onClose={() => setArtifactPreview(null)} />}
        </>
      )}
    </details>
  </div>;
}

function useRealtimeSystemLogs() {
  const [snapshot, setSnapshot] = useState<SystemLogSnapshot | null>(null);
  const [liveModelStreams, setLiveModelStreams] = useState<LiveModelStreamTelemetry[]>([]);
  const [liveStreamConnected, setLiveStreamConnected] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState("");
  const [loadError, setLoadError] = useState("");
  const reloadSequence = useRef(0);
  const pipelineEntriesRef = useRef<SystemLogEntry[]>([]);
  const pipelineIndexRef = useRef(0);

  const mergeEntries = useCallback((serverEntries: SystemLogEntry[], pipelineEntries: SystemLogEntry[]) => {
    const byId = new Map<string, SystemLogEntry>();
    for (const entry of serverEntries) byId.set(entry.id, entry);
    for (const entry of pipelineEntries) byId.set(entry.id, entry);
    return [...byId.values()]
      .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
      .slice(-500);
  }, []);

  const reload = useCallback(() => {
    const sequence = reloadSequence.current + 1;
    reloadSequence.current = sequence;
    const host = getHost();
    void Promise.all([
      api<SystemLogSnapshot>("/api/logs?limit=400"),
      host?.getPipelineEvents().catch(() => [] as PipelineEvent[]) ?? Promise.resolve([] as PipelineEvent[])
    ]).then(([next, pipelineEvents]) => {
      if (sequence !== reloadSequence.current) return;
      const pipelineEntries = pipelineEvents.map(pipelineEventLogEntry);
      pipelineEntriesRef.current = pipelineEntries;
      pipelineIndexRef.current = pipelineEntries.length;
      setSnapshot({
        ...next,
        entries: mergeEntries(next.entries, pipelineEntries)
      });
      setLoadError("");
    }).catch((error) => {
      if (sequence === reloadSequence.current) setLoadError(error instanceof Error ? error.message : "日志读取失败");
    });
  }, [mergeEntries]);

  useEffect(() => {
    const host = getHost();
    if (!host?.onPipelineEvent) return;
    return host.onPipelineEvent((event) => {
      const entry = pipelineEventLogEntry(event, pipelineIndexRef.current);
      pipelineIndexRef.current += 1;
      pipelineEntriesRef.current = [...pipelineEntriesRef.current, entry].slice(-200);
      setSnapshot((prev) => {
        if (!prev) {
          return {
            activeOperations: [],
            entries: [entry],
            serverTime: new Date().toISOString()
          };
        }
        return {
          ...prev,
          entries: mergeEntries(prev.entries, [entry])
        };
      });
    });
  }, [mergeEntries]);

  useEffect(() => {
    reload();
    if (!autoRefresh) {
      setLiveStreamConnected(false);
      setLiveModelStreams([]);
      return;
    }

    let disposed = false;
    let unsubscribeSse: (() => void) | null = null;
    let reconnectTimer: number | null = null;
    let fallbackPollTimer: number | null = null;

    const startFallbackPoll = () => {
      if (fallbackPollTimer !== null) return;
      fallbackPollTimer = window.setInterval(reload, 2500);
    };

    const stopFallbackPoll = () => {
      if (fallbackPollTimer !== null) {
        window.clearInterval(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    };

    const connectSse = () => {
      if (disposed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      unsubscribeSse?.();
      unsubscribeSse = subscribeAuthorizedSse<SystemLogStreamEvent>("/api/logs/stream?limit=400", {
        onOpen: () => {
          if (disposed) return;
          if (reconnectTimer !== null) {
            window.clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          setLiveStreamConnected(true);
          setLoadError("");
          stopFallbackPoll();
        },
        onMessage: (event) => {
          if (disposed) return;
          if (event.kind === "snapshot") {
            setSnapshot({
              ...event.snapshot,
              entries: mergeEntries(event.snapshot.entries, pipelineEntriesRef.current)
            });
            setLiveModelStreams(
              (event.liveModelStreams ?? []).filter((item) => !isTerminalModelStreamPhase(item.phase))
            );
            return;
          }
          if (event.kind === "entry") {
            setSnapshot((prev) => ({
              activeOperations: event.activeOperations,
              serverTime: event.serverTime,
              entries: mergeEntries(prev ? [...prev.entries, event.entry] : [event.entry], [])
            }));
            return;
          }
          if (event.kind === "model_stream") {
            const telemetry = event.telemetry;
            setLiveModelStreams((prev) => {
              const filtered = prev.filter((item) => item.callId !== telemetry.callId);
              if (isTerminalModelStreamPhase(telemetry.phase)) {
                return filtered;
              }
              return [telemetry, ...filtered];
            });
            return;
          }
          if (event.kind === "cleared") {
            setSnapshot((prev) => ({
              activeOperations: prev?.activeOperations ?? [],
              entries: [...pipelineEntriesRef.current],
              serverTime: event.serverTime
            }));
          }
        },
        onError: () => {
          if (disposed) return;
          setLiveStreamConnected(false);
          setLiveModelStreams([]);
          startFallbackPoll();
          reconnectTimer = window.setTimeout(connectSse, 3000);
        }
      });
    };

    connectSse();

    return () => {
      disposed = true;
      unsubscribeSse?.();
      stopFallbackPoll();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    };
  }, [autoRefresh, reload, mergeEntries]);

  const forceStop = useCallback(async (operationId: string, label: string, scope: SystemLogEntry["scope"]) => {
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
  }, [reload]);

  return {
    snapshot,
    liveModelStreams,
    liveStreamConnected,
    autoRefresh,
    toggleAutoRefresh: () => setAutoRefresh((v) => !v),
    reload,
    forceStop,
    stoppingId,
    loadError,
    stopError
  };
}

function LogsPage({ browser }: { browser?: EmbeddedBrowserState }) {
  const logs = useRealtimeSystemLogs();
  const [mode, setMode] = useState<"concise" | "detailed" | "ambient">(() => {
    try {
      const pendingTrace = sessionStorage.getItem("hengzhun.inspectTraceId");
      if (pendingTrace) return "detailed";
      const saved = localStorage.getItem("hengzhun.logViewMode");
      if (saved === "concise" || saved === "detailed") return saved;
      return "concise";
    } catch {
      return "concise";
    }
  });

  const toggleMode = (next: "concise" | "detailed" | "ambient") => {
    if (next === "ambient") {
      pushRoute("/ambient?electron=1");
      return;
    }
    setMode(next);
    try {
      localStorage.setItem("hengzhun.logViewMode", next);
    } catch {
      // ignore
    }
  };

  return (
    <LogsObservatory
      snapshot={logs.snapshot}
      mode={mode}
      onModeChange={toggleMode}
      autoRefresh={logs.autoRefresh}
      onToggleAutoRefresh={logs.toggleAutoRefresh}
      onReload={logs.reload}
      onForceStop={(operationId, label, scope) => void logs.forceStop(operationId, label, scope)}
      stoppingId={logs.stoppingId}
      loadError={logs.loadError}
      stopError={logs.stopError}
      browserConnected={Boolean(browser?.url && !browser?.crashed)}
      browserUrl={browser?.url}
      pluginStatus={browser?.plugin}
      liveModelStreams={logs.liveModelStreams}
      liveStreamConnected={logs.liveStreamConnected}
      onOpenAmbientFullscreen={() => pushRoute("/ambient?electron=1")}
    />
  );
}

function AmbientWorkshopPage({ browser }: { browser?: EmbeddedBrowserState }) {
  const logs = useRealtimeSystemLogs();
  const model = useMemo(() => buildLogsObservatoryModel(logs.snapshot), [logs.snapshot]);
  const activeOps = logs.snapshot?.activeOperations ?? [];

  const handleInspectTrace = useCallback((operationId: string) => {
    try {
      sessionStorage.setItem("hengzhun.inspectTraceId", operationId);
    } catch {
      // ignore
    }
    pushRoute("/logs?electron=1");
  }, []);

  return (
    <AmbientMonitorView
      traces={model.traces}
      foldedStream={model.foldedStream}
      metrics={model.metrics}
      activeOperations={activeOps}
      liveModelStreams={logs.liveModelStreams}
      pluginStatus={browser?.plugin}
      browserConnected={Boolean(browser?.url && !browser?.crashed)}
      liveStreamConnected={logs.liveStreamConnected}
      autoRefresh={logs.autoRefresh}
      onToggleAutoRefresh={logs.toggleAutoRefresh}
      onReload={logs.reload}
      fullViewport
      stoppingId={logs.stoppingId}
      onForceStop={(operationId, label, scope) => void logs.forceStop(operationId, label, scope)}
      onInspectTrace={handleInspectTrace}
    />
  );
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

function CurrentGradingFlow({
  workflow,
  stagedLayoutEngine,
  gradingWorkflowVersion,
  nextgenBlindPerceptionEnabled
}: {
  workflow?: ModelConfigInput["largeQuestionWorkflow"];
  stagedLayoutEngine?: ModelConfigInput["stagedLayoutEngine"];
  gradingWorkflowVersion?: ModelConfigInput["gradingWorkflowVersion"];
  nextgenBlindPerceptionEnabled?: ModelConfigInput["nextgenBlindPerceptionEnabled"];
}) {
  return (
    <GradingFlowDemo
      workflow={workflow}
      stagedLayoutEngine={stagedLayoutEngine}
      gradingWorkflowVersion={gradingWorkflowVersion}
      nextgenBlindPerceptionEnabled={nextgenBlindPerceptionEnabled}
    />
  );
}

function ModelsPage() {
  const [form, setForm] = useState<ModelConfigInput>(defaultModelConfig);
  const [current, setCurrent] = useState<PublicModelConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState<AutoSaveStatus>("idle");
  const [autoSaveMessage, setAutoSaveMessage] = useState("");
  const [lastSavedSeq, setLastSavedSeq] = useState(0);
  const [savedPlainKeys, setSavedPlainKeys] = useState<{ primary?: string; endpoints: Record<string, string> }>({
    endpoints: {}
  });

  const loadedRef = useRef(false);
  const mountedRef = useRef(true);
  const latestFormRef = useRef<ModelConfigInput>(defaultModelConfig);
  const dirtyRef = useRef(false);
  const editVersionRef = useRef(0);
  const inFlightRef = useRef<Promise<PublicModelConfig | null> | null>(null);
  const queuedRef = useRef(false);
  const pendingOverrideFormRef = useRef<ModelConfigInput | undefined>(undefined);
  const autoSaveTimerRef = useRef<number | null>(null);
  const activeKeyFieldRef = useRef<string | null>(null);
  const savedPlainKeysRef = useRef<{ primary?: string; endpoints: Record<string, string> }>({ endpoints: {} });
  const lastSaveErrorRef = useRef("");

  const syncFromSaved = useCallback((value: PublicModelConfig | null) => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    queuedRef.current = false;
    pendingOverrideFormRef.current = undefined;
    setCurrent(value);
    setDirty(false);
    dirtyRef.current = false;
    savedPlainKeysRef.current = { endpoints: {} };
    setSavedPlainKeys({ endpoints: {} });
    if (value) {
      const hydrated: ModelConfigInput = {
        ...value,
        gradingWorkflowVersion: "nextgen",
        largeQuestionWorkflow: "staged",
        stagedLayoutEngine: "model_native",
        apiKey: "",
        reviewApiKey: "",
        customEndpoints: (value.customEndpoints ?? []).map((ep) => ({
          id: ep.id,
          name: ep.name,
          baseUrl: ep.baseUrl,
          defaultModel: ep.defaultModel ?? "",
          apiKey: "",
          apiKeyMasked: ep.apiKeyMasked,
          hasApiKey: ep.hasApiKey
        })),
        responsesAgent: value.responsesAgent ? normalizeResponsesAgentFormConfig(value.responsesAgent) : undefined
      };
      latestFormRef.current = hydrated;
      setForm(hydrated);
      setAutoSaveStatus("saved");
      setAutoSaveMessage("");
    }
  }, []);

  useEffect(() => {
    let active = true;
    void api<PublicModelConfig | null>("/api/model-config")
      .then((value) => {
        if (!active) return;
        loadedRef.current = true;
        syncFromSaved(value);
      })
      .catch(() => {
        if (active) loadedRef.current = true;
      });
    return () => {
      active = false;
    };
  }, [syncFromSaved]);

  const executeAutoSave = useCallback(async (overrideForm?: ModelConfigInput): Promise<PublicModelConfig | null> => {
    if (!loadedRef.current && !overrideForm) return null;
    if (overrideForm) {
      pendingOverrideFormRef.current = overrideForm;
    }
    if (inFlightRef.current) {
      queuedRef.current = true;
      const result = await inFlightRef.current;
      if (pendingOverrideFormRef.current || (dirtyRef.current && mountedRef.current && !inFlightRef.current)) {
        return executeAutoSave();
      }
      return result;
    }

    // Register the save before validation can return and release it.
    const run = Promise.resolve().then(async (): Promise<PublicModelConfig | null> => {
      let lastSaved: PublicModelConfig | null = null;
      if (mountedRef.current) {
        setSaving(true);
      }
      try {
        while (true) {
          queuedRef.current = false;
          const nextOverride = pendingOverrideFormRef.current;
          pendingOverrideFormRef.current = undefined;
          const snapshot = nextOverride ?? latestFormRef.current;
          const versionAtSend = editVersionRef.current;
          const prepared = prepareModelConfigSavePayload(snapshot);
          if (!prepared.ok) {
            lastSaveErrorRef.current = prepared.reason;
            if (mountedRef.current) {
              setAutoSaveStatus("pending");
              setAutoSaveMessage(prepared.reason);
            }
            return null;
          }

          const sentPrimaryKey = snapshot.apiKey?.trim() || undefined;
          const sentEndpointKeys: Record<string, string> = {};
          for (const ep of prepared.payload.customEndpoints ?? []) {
            const k = ep.apiKey?.trim();
            if (k) sentEndpointKeys[ep.id] = k;
          }

          if (mountedRef.current) {
            setAutoSaveStatus("saving");
            setAutoSaveMessage("");
          }

          try {
            const saved = await api<PublicModelConfig>("/api/model-config", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(prepared.payload)
            });
            lastSaved = saved;

            const nextPlainKeys = {
              primary: sentPrimaryKey ?? savedPlainKeysRef.current.primary,
              endpoints: { ...savedPlainKeysRef.current.endpoints, ...sentEndpointKeys }
            };
            savedPlainKeysRef.current = nextPlainKeys;

            const savedEndpointsById = new Map((saved.customEndpoints ?? []).map((ep) => [ep.id, ep] as const));
            const activeKeyField = activeKeyFieldRef.current;
            const mergeSavedMetadata = (prev: ModelConfigInput): ModelConfigInput => {
              const shouldClearPrimary = activeKeyField !== "primary" && (prev.apiKey?.trim() || undefined) === sentPrimaryKey;
              return {
                ...prev,
                ...(shouldClearPrimary ? { apiKey: "" } : {}),
                customEndpoints: (prev.customEndpoints ?? []).map((ep) => {
                  const savedEp = savedEndpointsById.get(ep.id);
                  const sentKey = sentEndpointKeys[ep.id];
                  const shouldClearEpKey = activeKeyField !== ep.id && sentKey !== undefined && (ep.apiKey?.trim() || undefined) === sentKey;
                  return {
                    ...ep,
                    ...(shouldClearEpKey ? { apiKey: "" } : {}),
                    ...(savedEp ? { apiKeyMasked: savedEp.apiKeyMasked, hasApiKey: savedEp.hasApiKey } : {})
                  };
                })
              };
            };

            const merged = mergeSavedMetadata(latestFormRef.current);
            latestFormRef.current = merged;

            if (editVersionRef.current === versionAtSend) {
              dirtyRef.current = false;
              lastSaveErrorRef.current = "";
            }

            if (mountedRef.current) {
              setCurrent(saved);
              setSavedPlainKeys(nextPlainKeys);
              setForm(mergeSavedMetadata);
              if (editVersionRef.current === versionAtSend) {
                setDirty(false);
                setAutoSaveStatus("saved");
                setAutoSaveMessage("");
              }
              setLastSavedSeq((seq) => seq + 1);
            }
          } catch (reason) {
            const msg = reason instanceof Error ? reason.message : "自动保存失败";
            lastSaveErrorRef.current = msg;
            if (mountedRef.current) {
              setAutoSaveStatus("error");
              setAutoSaveMessage(msg);
            }
            return null;
          }

          const hasMore = Boolean(pendingOverrideFormRef.current) || queuedRef.current || editVersionRef.current !== versionAtSend;
          if (!hasMore || !mountedRef.current) {
            break;
          }
        }
        return lastSaved;
      } finally {
        inFlightRef.current = null;
        if (mountedRef.current) {
          setSaving(false);
        }
      }
    });

    inFlightRef.current = run;
    return run;
  }, []);

  const scheduleAutoSave = useCallback((delayMs: number) => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (mountedRef.current) {
        void executeAutoSave();
      }
    }, delayMs);
  }, [executeAutoSave]);

  const flushAutoSave = useCallback(async (): Promise<PublicModelConfig | null> => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (!dirtyRef.current && !inFlightRef.current) {
      return current;
    }
    return executeAutoSave();
  }, [current, executeAutoSave]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const flushLatestOnUnmount = () => {
        if (!dirtyRef.current || !loadedRef.current) return;
        const prepared = prepareModelConfigSavePayload(latestFormRef.current);
        if (!prepared.ok) return;
        dirtyRef.current = false;
        void api<PublicModelConfig>("/api/model-config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(prepared.payload)
        }).catch(() => undefined);
      };
      if (inFlightRef.current) {
        void inFlightRef.current.finally(flushLatestOnUnmount);
      } else {
        flushLatestOnUnmount();
      }
    };
  }, []);

  const update = useCallback(<K extends keyof ModelConfigInput>(
    key: K,
    value: ModelConfigInput[K],
    options?: { immediate?: boolean }
  ) => {
    const next = { ...latestFormRef.current, [key]: value };
    latestFormRef.current = next;
    editVersionRef.current += 1;
    dirtyRef.current = true;
    setDirty(true);
    setForm((previous) => ({ ...previous, [key]: value }));
    if (options?.immediate) {
      scheduleAutoSave(0);
    } else {
      setAutoSaveStatus((prev) => (prev === "pending" || prev === "error" ? "idle" : prev));
      setAutoSaveMessage("");
      scheduleAutoSave(800);
    }
  }, [scheduleAutoSave]);

  const handleKeyFieldFocus = useCallback((keyId: string) => {
    activeKeyFieldRef.current = keyId;
  }, []);

  const handleKeyFieldBlur = useCallback((keyId: string) => {
    if (activeKeyFieldRef.current === keyId) {
      activeKeyFieldRef.current = null;
    }
    if (dirtyRef.current) {
      void flushAutoSave();
      return;
    }
    if (keyId === "primary") {
      const currentKey = latestFormRef.current.apiKey?.trim();
      if (currentKey && currentKey === savedPlainKeysRef.current.primary) {
        const cleared = { ...latestFormRef.current, apiKey: "" };
        latestFormRef.current = cleared;
        setForm((prev) => ({ ...prev, apiKey: "" }));
      }
      return;
    }
    const ep = (latestFormRef.current.customEndpoints ?? []).find((item) => item.id === keyId);
    const savedKey = savedPlainKeysRef.current.endpoints[keyId];
    if (ep?.apiKey?.trim() && savedKey && ep.apiKey.trim() === savedKey) {
      const nextEndpoints = (latestFormRef.current.customEndpoints ?? []).map((item) =>
        item.id === keyId ? { ...item, apiKey: "" } : item
      );
      latestFormRef.current = { ...latestFormRef.current, customEndpoints: nextEndpoints };
      setForm((prev) => ({
        ...prev,
        customEndpoints: (prev.customEndpoints ?? []).map((item) =>
          item.id === keyId ? { ...item, apiKey: "" } : item
        )
      }));
    }
  }, [flushAutoSave]);

  const saveConfig = useCallback(async (overrideForm?: ModelConfigInput): Promise<PublicModelConfig> => {
    const saved = await executeAutoSave(overrideForm);
    if (!saved) {
      throw new Error(lastSaveErrorRef.current || "模型配置校验未通过或保存失败");
    }
    return saved;
  }, [executeAutoSave]);

  return (
    <ModelCredentialsHub
      form={form}
      current={current}
      dirty={dirty}
      saving={saving}
      autoSaveStatus={autoSaveStatus}
      autoSaveMessage={autoSaveMessage}
      lastSavedSeq={lastSavedSeq}
      savedPlainKeys={savedPlainKeys}
      update={update}
      onFlushSave={flushAutoSave}
      onKeyFieldFocus={handleKeyFieldFocus}
      onKeyFieldBlur={handleKeyFieldBlur}
      onSaveConfig={saveConfig}
      onConfigReplaced={syncFromSaved}
      renderFlowDiagram={() => (
        <CurrentGradingFlow
          workflow={form.largeQuestionWorkflow}
          stagedLayoutEngine={form.stagedLayoutEngine}
          gradingWorkflowVersion={form.gradingWorkflowVersion}
          nextgenBlindPerceptionEnabled={form.nextgenBlindPerceptionEnabled}
        />
      )}
    />
  );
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
      if (recordResult) appendRecord({ ok: false, title: "页面检测", message: cleanPipelineError(error instanceof Error ? error.message : error) || "页面检测失败" });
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
      appendRecord({ ok: false, title: titles[action], message: cleanPipelineError(error instanceof Error ? error.message : error) || "插件行为测试失败" });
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
  const pendingTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  }, []);
  const preflight = async () => {
    setPending(true);
    try {
      await getHost()?.controlPipeline("preflight");
    } finally {
      if (pendingTimerRef.current !== null) window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = null;
        setPending(false);
      }, 300);
    }
  };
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

function SettingsPage({
  preferences,
  productMode,
  onPreferencesChange,
  onProductModeChanged
}: {
  preferences: DesktopPreferences;
  productMode: ResolvedProductMode;
  onPreferencesChange: (patch: Partial<DesktopPreferences>) => void;
  onProductModeChanged: (next: ResolvedProductMode) => void;
}) {
  const uiCapabilities = resolveCommercialUiCapabilities(productMode);
  const [settingsTab, setSettingsTab] = useState<"workspace" | "appearance" | "notifications">("workspace");
  const [startUrl, setStartUrl] = useState(() => readStartUrl(localStorage));
  const [urlSaveState, setUrlSaveState] = useState<"idle" | "saved">("idle");
  const [prefSavedNotice, setPrefSavedNotice] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openMessage, setOpenMessage] = useState("");
  const [testNoticeMessage, setTestNoticeMessage] = useState("");
  const latestStartUrlRef = useRef(startUrl);
  const lastSavedStartUrlRef = useRef(startUrl.trim());
  const urlFeedbackTimerRef = useRef<number | null>(null);
  const prefFeedbackTimerRef = useRef<number | null>(null);
  const testNoticeTimerRef = useRef<number | null>(null);
  const showTestNotice = useCallback((message: string, durationMs: number) => {
    setTestNoticeMessage(message);
    if (testNoticeTimerRef.current !== null) {
      window.clearTimeout(testNoticeTimerRef.current);
    }
    testNoticeTimerRef.current = window.setTimeout(() => {
      testNoticeTimerRef.current = null;
      setTestNoticeMessage("");
    }, durationMs);
  }, []);

  const notifyPrefSaved = useCallback(() => {
    setPrefSavedNotice(true);
    if (prefFeedbackTimerRef.current !== null) {
      window.clearTimeout(prefFeedbackTimerRef.current);
    }
    prefFeedbackTimerRef.current = window.setTimeout(() => {
      prefFeedbackTimerRef.current = null;
      setPrefSavedNotice(false);
    }, 2400);
  }, []);

  const updatePreferences = useCallback((patch: Partial<DesktopPreferences>, options?: { silent?: boolean }) => {
    onPreferencesChange(patch);
    if (!options?.silent) {
      notifyPrefSaved();
    }
  }, [notifyPrefSaved, onPreferencesChange]);

  const commitStartUrl = useCallback((raw: string, feedbackText?: string) => {
    const savedValue = saveStartUrl(localStorage, raw);
    lastSavedStartUrlRef.current = savedValue;
    setUrlSaveState("saved");
    if (feedbackText !== undefined) {
      setOpenMessage(feedbackText);
    }
    if (urlFeedbackTimerRef.current !== null) {
      window.clearTimeout(urlFeedbackTimerRef.current);
    }
    urlFeedbackTimerRef.current = window.setTimeout(() => {
      urlFeedbackTimerRef.current = null;
      setUrlSaveState("idle");
    }, 2400);
  }, []);

  const handleStartUrlChange = (next: string) => {
    latestStartUrlRef.current = next;
    setStartUrl(next);
  };

  useEffect(() => {
    return () => {
      if (latestStartUrlRef.current.trim() !== lastSavedStartUrlRef.current) {
        saveStartUrl(localStorage, latestStartUrlRef.current);
      }
      if (urlFeedbackTimerRef.current !== null) {
        window.clearTimeout(urlFeedbackTimerRef.current);
      }
      if (prefFeedbackTimerRef.current !== null) {
        window.clearTimeout(prefFeedbackTimerRef.current);
      }
      if (testNoticeTimerRef.current !== null) {
        window.clearTimeout(testNoticeTimerRef.current);
      }
    };
  }, []);

  const handleSelectPreset = (presetId: StartUrlPresetId) => {
    const preset = OFFICIAL_START_URL_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    latestStartUrlRef.current = preset.url;
    setStartUrl(preset.url);
    commitStartUrl(preset.url, `已切换为${preset.name}正式平台地址并自动保存`);
  };
  const activePreset = detectStartUrlPreset(startUrl);
  const openNow = async () => {
    const host = getHost();
    if (!host) { setOpenMessage("当前环境不支持打开网页（仅桌面工作台可用）"); return; }
    if (latestStartUrlRef.current.trim() !== lastSavedStartUrlRef.current) {
      commitStartUrl(latestStartUrlRef.current);
    }
    setOpening(true); setOpenMessage("");
    try {
      await host.navigateBrowser(latestStartUrlRef.current);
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
  const themeOptions: Array<{ value: GlassThemeMode; label: string; description: string; icon: React.ReactNode }> = [
    { value: "light", label: "浅色 · Platinum Pearl", description: "明亮冷铂金画布与纯净液态玻璃悬浮控制层", icon: <Sun size={14} /> },
    { value: "dark", label: "暗色 · Obsidian Champagne", description: "低眩光深石墨画布与香槟金微高光控制层", icon: <Moon size={14} /> },
    { value: "system", label: "跟随系统", description: "自动同步 Windows 系统的浅色或暗色主题偏好", icon: <Monitor size={14} /> }
  ];
  const materialOptions: Array<{ value: WindowMaterial; label: string; description: string }> = [
    { value: "solid", label: "纯色降级", description: "关闭透明与折射，高对比不透明浮层" },
    { value: "mica", label: "Liquid / Mica", description: "推荐光学折射与流畅 GPU 合成控制层" },
    { value: "acrylic", label: "通透 Acrylic", description: "更高通透度与环境提亮的悬浮控制层" }
  ];
  const motionOptions: Array<{ value: MotionIntensity; label: string; description: string }> = [
    { value: "off", label: "关闭", description: "只保留必要的短淡入" },
    { value: "comfortable", label: "舒适", description: "适合长时间阅卷" },
    { value: "lively", label: "绚丽", description: "加强关键状态反馈" }
  ];
  const showWorkspace = settingsTab === "workspace";
  const showAppearance = settingsTab === "appearance";
  const showNotifications = settingsTab === "notifications";
  return <div className="desktop-page-body desktop-settings-page">
    <div className="desktop-settings-toolbar">
      <div className="desktop-settings-tabs" role="tablist" aria-label="应用设置分类">
        <button type="button" role="tab" aria-selected={settingsTab === "workspace"} className={settingsTab === "workspace" ? "active" : ""} onClick={() => setSettingsTab("workspace")}>阅卷运行</button>
        <button type="button" role="tab" aria-selected={settingsTab === "appearance"} className={settingsTab === "appearance" ? "active" : ""} onClick={() => setSettingsTab("appearance")}>显示与字体</button>
        <button type="button" role="tab" aria-selected={settingsTab === "notifications"} className={settingsTab === "notifications" ? "active" : ""} onClick={() => setSettingsTab("notifications")}>通知与声音</button>
      </div>
    </div>
    {showWorkspace && <ProductModeSettingsCard productMode={productMode} onProductModeChanged={onProductModeChanged} />}
    {showWorkspace && uiCapabilities.showExternalSiteSettings && <section className="desktop-section"><div className="desktop-section-heading"><div><span>工作区</span><h2>启动与任务信息</h2></div><span className="desktop-status-label locked">核心运行</span></div>
      <label className="desktop-setting-switch"><div><strong>显示实时任务消息</strong><span>在当前批改页面顶部展示最近四条流水线状态。</span></div><input type="checkbox" checked={preferences.showLiveMessages} onChange={(event) => updatePreferences({ showLiveMessages: event.target.checked })} /><i /></label>
      <label className="desktop-setting-switch"><div><strong>启动时打开默认阅卷网站</strong><span>关闭后保留嵌入式浏览器当前状态，只有手动操作才会导航。</span></div><input type="checkbox" checked={preferences.autoOpenStartUrl} onChange={(event) => updatePreferences({ autoOpenStartUrl: event.target.checked })} /><i /></label>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>阅卷平台：智学网</strong><span>修改下方网址后会自动保存。</span></div><button className="desktop-secondary-action" onClick={() => handleSelectPreset("zhixue")}>恢复默认地址</button></div>
      <div className="desktop-setting-block vertical">
        <div className="desktop-setting-copy">
          <strong>默认阅卷网站</strong>
          <span>用于主页按钮和启用自动打开时的启动地址，支持填入学校实际的智学网具体任务网址。</span>
        </div>
        <div className="desktop-form-grid">
          <label className="wide">
            <span>启动地址</span>
            <input
              value={startUrl}
              onChange={(event) => handleStartUrlChange(event.target.value)}
              onBlur={() => {
                if (latestStartUrlRef.current.trim() !== lastSavedStartUrlRef.current) {
                  commitStartUrl(latestStartUrlRef.current);
                }
              }}
            />
          </label>
        </div>
        <div className="desktop-form-actions">
          <button className="desktop-save-button" disabled={opening} onClick={() => void openNow()}>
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
    {showWorkspace && uiCapabilities.showExternalSiteSettings && <section className="desktop-section"><div className="desktop-section-heading"><div><span>网页插件</span><h2>浮动控制器</h2></div><span className="desktop-status-label locked">跟随全局配色</span></div>
      <label className="desktop-setting-switch"><div><strong>在阅卷网页中显示插件</strong><span>隐藏后仍可从工作台控制批改流程。</span></div><input type="checkbox" checked={preferences.visible} onChange={(event) => updatePreferences({ visible: event.target.checked })} /><i /></label>
      <label className="desktop-setting-switch"><div><strong>插件默认折叠</strong><span>只保留标题栏，减少对答卷和评分区的遮挡。</span></div><input type="checkbox" checked={preferences.defaultCollapsed} onChange={(event) => updatePreferences({ defaultCollapsed: event.target.checked })} /><i /></label>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>插件位置</strong><span>固定在网页底部，选择避开目标阅卷网站操作区的一侧。</span></div><div className="desktop-segment-control" role="group" aria-label="网页插件位置"><button className={preferences.position === "bottom-left" ? "active" : ""} aria-pressed={preferences.position === "bottom-left"} onClick={() => updatePreferences({ position: "bottom-left" })}>左下角</button><button className={preferences.position === "bottom-right" ? "active" : ""} aria-pressed={preferences.position === "bottom-right"} onClick={() => updatePreferences({ position: "bottom-right" })}>右下角</button></div></div>
    </section>}
    {showAppearance && <section className="desktop-section"><div className="desktop-section-heading"><div><span>外观</span><h2>界面显示</h2></div><span className="desktop-status-label active">即时生效</span></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>外观主题</strong><span>支持浅色 Platinum Pearl 与暗色 Obsidian Champagne 双态，原卷、公式与得分数据始终保持高对比清晰可读。</span></div><div className="desktop-font-size-picker prism-theme-picker" role="group" aria-label="外观主题">{themeOptions.map((option) => <button key={option.value} className={preferences.themeMode === option.value ? "active" : ""} aria-pressed={preferences.themeMode === option.value} onClick={() => updatePreferences({ themeMode: option.value })}><strong><span className="prism-theme-option-head">{option.icon}{option.label}</span></strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>强调色</strong><span>同步应用到工作台和目标阅卷页面内的阅卷插件。</span></div><div className="desktop-accent-picker" role="group" aria-label="界面强调色">{accentOptions.map((option) => <button key={option.value} className={preferences.accent === option.value ? "active" : ""} aria-pressed={preferences.accent === option.value} onClick={() => updatePreferences({ accent: option.value })}><i style={{ background: option.color }} /><span>{option.label}</span>{preferences.accent === option.value && <Check size={13} />}</button>)}</div></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>材质模式</strong><span>液态玻璃仅作用于顶部导航、悬浮工具栏、队列轨与弹窗（L2）；原卷暗井、公式与表格永不模糊。</span></div><div className="desktop-font-size-picker prism-material-picker" role="group" aria-label="材质模式">{materialOptions.map((option) => <button key={option.value} className={preferences.materialMode === option.value ? "active" : ""} aria-pressed={preferences.materialMode === option.value} onClick={() => updatePreferences({ materialMode: option.value })}><strong>{option.label}</strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>动效强度</strong><span>动效集中在页面切换、状态变化和关键操作反馈，不改变控件尺寸。</span></div><div className="desktop-font-size-picker prism-motion-picker" role="group" aria-label="动效强度">{motionOptions.map((option) => <button key={option.value} className={preferences.motionIntensity === option.value ? "active" : ""} aria-pressed={preferences.motionIntensity === option.value} onClick={() => updatePreferences({ motionIntensity: option.value })}><strong>{option.label}</strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block prism-range-grid"><label><span>悬浮层不透明度</span><input type="range" min="50" max="100" step="1" value={preferences.surfaceOpacity} disabled={preferences.materialMode === "solid"} title={preferences.materialMode === "solid" ? "纯色模式下不启用透明效果" : undefined} style={{ "--prism-range-fill": `${((preferences.surfaceOpacity - 50) / 50) * 100}%` } as CSSProperties} onChange={(event) => updatePreferences({ surfaceOpacity: Number(event.target.value) }, { silent: true })} onPointerUp={notifyPrefSaved} onBlur={notifyPrefSaved} /><output>{preferences.surfaceOpacity}%</output></label><label><span>悬浮层折射/模糊强度</span><input type="range" min="12" max="28" step="2" value={preferences.blurStrength} disabled={preferences.materialMode === "solid"} title={preferences.materialMode === "solid" ? "纯色模式下不启用模糊效果" : undefined} style={{ "--prism-range-fill": `${((preferences.blurStrength - 12) / 16) * 100}%` } as CSSProperties} onChange={(event) => updatePreferences({ blurStrength: Number(event.target.value) }, { silent: true })} onPointerUp={notifyPrefSaved} onBlur={notifyPrefSaved} /><output>{preferences.blurStrength}px</output></label>{preferences.materialMode === "solid" ? <p className="desktop-setting-hint">当前为纯色降级模式，悬浮层保持不透明高对比；切换为 Liquid / Mica 或 Acrylic 后启用液态玻璃。</p> : <p className="desktop-setting-hint">仅作用于悬浮导航、悬浮工具栏与浮层面板（L2），底层内容滚过时平滑穿底折射；原卷、公式与数据表始终保持 100% 高对比不透明。</p>}</div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>字体大小</strong><span>按屏幕尺寸和阅读习惯选择，不会缩放网页答卷。</span></div><div className="desktop-font-size-picker" role="group" aria-label="界面字体大小">{fontOptions.map((option) => <button key={option.value} className={preferences.fontSize === option.value ? "active" : ""} aria-pressed={preferences.fontSize === option.value} onClick={() => updatePreferences({ fontSize: option.value })}><strong>{option.label}</strong><span>{option.description}</span></button>)}</div></div>
      <div className="desktop-setting-block vertical"><div className="desktop-setting-copy"><strong>字体族</strong><span>只使用本机已经安装的字体；未安装时会自动按字体栈回退，不会影响程序启动。</span></div><div className="desktop-font-family-picker" role="group" aria-label="界面字体族">{fontFamilyOptions.map((option) => <button key={option.value} className={preferences.fontFamily === option.value ? "active" : ""} aria-pressed={preferences.fontFamily === option.value} onClick={() => updatePreferences({ fontFamily: option.value })} style={{ fontFamily: fontFamilyStacks[option.value] }}><strong>{option.preview}</strong><span>{option.label} · {option.description}</span></button>)}</div></div>
      <div className="desktop-typography-grid">
        <label><span>正文粗细</span><select value={preferences.fontWeight} onChange={(event) => updatePreferences({ fontWeight: Number(event.target.value) as DesktopFontWeight })}>{fontWeightOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label><span>等宽字体</span><select value={preferences.monoFontFamily} onChange={(event) => updatePreferences({ monoFontFamily: event.target.value as UiMonoFontFamily })}>{monoFontOptions.map((option) => <option key={option.value} value={option.value}>{option.label} · {option.description}</option>)}</select></label>
        <label><span>细节缩放</span><input type="range" min="0.9" max="1.2" step="0.05" value={preferences.fontScale} onChange={(event) => updatePreferences({ fontScale: Number(event.target.value) }, { silent: true })} onPointerUp={notifyPrefSaved} onBlur={notifyPrefSaved} /><output>{Math.round(preferences.fontScale * 100)}%</output></label>
        <label><span>正文行高</span><input type="range" min="1.3" max="1.9" step="0.05" value={preferences.lineHeight} onChange={(event) => updatePreferences({ lineHeight: Number(event.target.value) }, { silent: true })} onPointerUp={notifyPrefSaved} onBlur={notifyPrefSaved} /><output>{preferences.lineHeight.toFixed(2)}</output></label>
        <label><span>字间距</span><input type="range" min="-0.02" max="0.06" step="0.01" value={preferences.letterSpacing} onChange={(event) => updatePreferences({ letterSpacing: Number(event.target.value) }, { silent: true })} onPointerUp={notifyPrefSaved} onBlur={notifyPrefSaved} /><output>{preferences.letterSpacing > 0 ? "+" : ""}{preferences.letterSpacing.toFixed(2)}em</output></label>
      </div>
      <div className="desktop-font-preview" style={{ fontFamily: fontFamilyStacks[preferences.fontFamily], fontWeight: preferences.fontWeight, lineHeight: preferences.lineHeight, letterSpacing: `${preferences.letterSpacing}em` }}><div><span>字体实时预览</span><strong>衡准自动改卷工作台</strong><p>高中物理 · 评分标准 · Newton's second law: F = ma</p></div><code style={{ fontFamily: monoFontStacks[preferences.monoFontFamily] }}>score = 8 / 10</code></div>
      <div className="desktop-form-actions desktop-typography-actions"><button className="desktop-secondary-action" onClick={() => updatePreferences({ fontFamily: "noto-sans-sc", monoFontFamily: "cascadia", fontWeight: 400, fontScale: 1, lineHeight: 1.5, letterSpacing: 0 })}><RotateCcw size={14} />恢复字体默认</button><span className="desktop-setting-hint">字体设置会同时作用于工作台和网页中的衡准控制插件；答卷网页自身的字体不被修改。</span></div>
      <div className="desktop-setting-block"><div className="desktop-setting-copy"><strong>界面密度</strong><span>控制页面留白和列表行高，字体大小保持不变。</span></div><div className="desktop-segment-control" role="group" aria-label="界面密度"><button className={preferences.density === "comfortable" ? "active" : ""} aria-pressed={preferences.density === "comfortable"} onClick={() => updatePreferences({ density: "comfortable" })}>舒适</button><button className={preferences.density === "compact" ? "active" : ""} aria-pressed={preferences.density === "compact"} onClick={() => updatePreferences({ density: "compact" })}>紧凑</button></div></div>
      <label className="desktop-setting-switch"><div><strong>减少界面动效</strong><span>关闭状态脉冲和非必要过渡，适合长时间阅卷；也会自动跟随 Windows 的减少动态效果设置。</span></div><input type="checkbox" checked={preferences.reduceMotion} onChange={(event) => updatePreferences({ reduceMotion: event.target.checked })} /><i /></label>
      <GlassSurface shape="panel" refraction="vibrancy" sheen className="prism-preview-card" data-material={preferences.materialMode} data-motion={preferences.motionIntensity} debugLabel="SettingsPreviewCard"><div><span>实时预览</span><strong>铂金光学检视台 · Liquid Glass</strong><p>原卷、公式与数据表严守 100% 不透明高对比；顶部导航与悬浮工具层保留物理光学折射层次。</p></div><div className="prism-preview-actions"><i /><i /><i /></div></GlassSurface>
    </section>}
    {showNotifications && <section className="desktop-section"><div className="desktop-section-heading"><div><span>系统通知</span><h2>Windows 关键信息提示</h2></div><span className="desktop-status-label active">即时生效</span></div>
      <label className="desktop-setting-switch"><div><strong>启用 Windows 关键信息桌面通知</strong><span>在流水线需要人工复核、出现阻断暂停或整批完成等关键时刻，向 Windows 操作中心发送桌面通知横幅。</span></div><input type="checkbox" checked={preferences.windowsNotificationEnabled} onChange={(event) => updatePreferences({ windowsNotificationEnabled: event.target.checked })} /><i /></label>
      <label className="desktop-setting-switch"><div><strong>播放专属独特提示音</strong><span>使用晶透双重奏专属音频（而非 Windows 默认通用提示音），在后台静音或窗口最小化时清晰辨识。</span></div><input type="checkbox" checked={preferences.notificationSoundEnabled} onChange={(event) => updatePreferences({ notificationSoundEnabled: event.target.checked })} /><i /></label>
      <div className="desktop-setting-block vertical">
        <div className="desktop-setting-copy"><strong>提示音试听与通知测试</strong><span>测试当前音频设备输出是否正常，并在 Windows 屏幕右下角预览通知横幅。</span></div>
        <div className="desktop-form-actions">
          <button type="button" className="desktop-secondary-action" onClick={() => {
            playUniqueNotificationSound(true);
            showTestNotice("正在播放「晶透双重奏」专属提示音...", 2500);
          }}><Volume2 size={14} />试听专属提示音</button>
          <button type="button" className="desktop-secondary-action" onClick={async () => {
            playUniqueNotificationSound(true);
            const host = getHost();
            let feedback = "";
            if (host?.showNotification) {
              await host.showNotification({
                title: "衡准 · 通知与声音测试",
                body: "Windows 系统通知已成功就绪，当前专属提示音正常播放。",
                silent: true
              });
              feedback = "已发送测试通知，请查看 Windows 屏幕右下角通知横幅";
            } else if (typeof Notification !== "undefined") {
              if (Notification.permission === "granted") {
                new Notification("衡准 · 通知与声音测试", {
                  body: "Windows 系统通知已成功就绪，当前专属提示音正常播放。",
                  silent: true
                });
                feedback = "已发送系统测试通知";
              } else {
                const perm = await Notification.requestPermission();
                if (perm === "granted") {
                  new Notification("衡准 · 通知与声音测试", {
                    body: "Windows 系统通知已成功就绪，当前专属提示音正常播放。",
                    silent: true
                  });
                  feedback = "已授权并发送系统测试通知";
                } else {
                  feedback = "通知权限未被系统授予";
                }
              }
            } else {
              feedback = "当前系统环境未支持桌面通知 API";
            }
            showTestNotice(feedback, 3500);
          }}><Bell size={14} />发送测试通知</button>
          {testNoticeMessage && <span className="desktop-setting-hint">{testNoticeMessage}</span>}
        </div>
        <div className="desktop-setting-hint">仅在“答卷需存疑复核”、“流水线安全暂停/阻断”、“处理失败”以及“整批答卷批改完成”等关键节点发出提示，普通正常批改不打扰。</div>
      </div>
    </section>}
    {showWorkspace && <section className="desktop-section"><div className="desktop-section-heading"><div><span>{uiCapabilities.isCommercialStandalone ? "运行与数据安全" : "异常策略"}</span><h2>{uiCapabilities.isCommercialStandalone ? "本地安全边界" : "流水线保护"}</h2></div></div><div className="desktop-policy-list">{uiCapabilities.isCommercialStandalone ? (<><div><span>成绩裁定边界</span><strong>AI 仅作证据级预判分与风险分流，最终成绩由教师本地终审放行</strong></div><div><span>异常卷保护</span><strong>涂抹不清或存疑答卷自动进入待教师终审队列，不自动越权定分</strong></div></>) : (<><div><span>提交前失败</span><strong>记录原因；连续 3 次失败后自动暂停</strong></div><div><span>写分或提交后失败</span><strong>停留在当前答卷，等待人工核对</strong></div></>)}<div><span>本地数据</span><strong>模板、历史、日志与模型配置保存在本机</strong></div><div><span>本地服务</span><strong>仅监听本机回环地址，并在启动时分配受保护端口</strong></div></div></section>}
    {(prefSavedNotice || urlSaveState === "saved") && (
      <div className="cred-autosave-toast-slot">
        <GlassSurface shape="pill" refraction="optical" className="cred-banner-notice cred-autosave-toast ok" role="status" debugLabel="SettingsAutosaveToast">
          <Check size={15} />
          <span>修改成功，已自动保存</span>
        </GlassSurface>
      </div>
    )}

  </div>;
}

function DesktopLoading({ label }: { label: string }) {
  return <div className="desktop-page-body"><div className="desktop-loading"><LoaderCircle className="spin" size={20} /><span>{label}</span></div></div>;
}

function DesktopPage({ route, browser, summary, template, preferences, productMode, diagOpen, commandPaletteOpen, startRequestSeq, historyFilters, onHistoryFiltersChange, onPreferencesChange, onProductModeChanged, onBindTemplate }: {
  route: DesktopRoute;
  browser: EmbeddedBrowserState;
  summary: PipelineSummary;
  template: TemplateContext | null;
  preferences: DesktopPreferences;
  productMode: ResolvedProductMode;
  diagOpen: boolean;
  commandPaletteOpen: boolean;
  startRequestSeq: number;
  historyFilters: HistoryFilterState;
  onHistoryFiltersChange: (updater: HistoryFilterState | ((current: HistoryFilterState) => HistoryFilterState)) => void;
  onPreferencesChange: (patch: Partial<DesktopPreferences>) => void;
  onProductModeChanged: (next: ResolvedProductMode) => void;
  onBindTemplate: (templateId: string) => Promise<TemplateContext>;
}) {
  const uiCapabilities = resolveCommercialUiCapabilities(productMode);
  const { route: effectiveRoute } = resolveEffectiveDesktopRoute(route, productMode);
  const effectiveBindTemplate = uiCapabilities.showExternalWebConnector ? onBindTemplate : undefined;
  switch (effectiveRoute.id) {
    case "dashboard":
      return uiCapabilities.showEmbeddedBrowser
        ? <ActiveJobPage browser={browser} summary={summary} template={template} diagOpen={diagOpen} commandPaletteOpen={commandPaletteOpen} startRequestSeq={startRequestSeq} />
        : <StandaloneCommercialWorkbench productMode={productMode} />;
    case "jobs":
      return uiCapabilities.showEmbeddedBrowser
        ? <ActiveJobPage browser={browser} summary={summary} template={template} diagOpen={diagOpen} commandPaletteOpen={commandPaletteOpen} startRequestSeq={startRequestSeq} />
        : <StandaloneCommercialWorkbench productMode={productMode} />;
    case "job":
      if (!uiCapabilities.showEmbeddedBrowser) {
        return <StandaloneCommercialWorkbench productMode={productMode} />;
      }
      return effectiveRoute.parameter === "new"
        ? <GuidedSetupPage browser={browser} />
        : <ActiveJobPage browser={browser} summary={summary} template={template} diagOpen={diagOpen} commandPaletteOpen={commandPaletteOpen} startRequestSeq={startRequestSeq} />;
    case "templates":
      return <TemplatesPage template={template} onBindTemplate={onBindTemplate} commercialStandalone={uiCapabilities.isCommercialStandalone} />;
    case "template":
      return effectiveRoute.parameter === "new"
        ? <TemplateCreatePage browser={uiCapabilities.showExternalWebConnector ? browser : undefined} onBindTemplate={effectiveBindTemplate} />
        : <TemplateDetailPage templateId={effectiveRoute.parameter} activeTemplateId={uiCapabilities.showExternalWebConnector ? template?.templateId : undefined} browser={uiCapabilities.showExternalWebConnector ? browser : undefined} onBindTemplate={effectiveBindTemplate} />;
    case "analytics": return <LearningAnalyticsPage templateId={effectiveRoute.parameter} activeTemplateId={template?.templateId} />;
    case "history": return <HistoryPage browser={browser} filters={historyFilters} onFiltersChange={onHistoryFiltersChange} />;
    case "record": return <RecordPage recordId={effectiveRoute.parameter} commercialStandalone={uiCapabilities.isCommercialStandalone} historyFilters={historyFilters} />;
    case "logs": return <LogsPage browser={browser} />;
    case "ambient": return <AmbientWorkshopPage browser={browser} />;
    case "models": return <ModelsPage />;
    case "browser-debug": return <BrowserDebugPage browser={browser} />;
    case "plugins-debug": return <PluginsDebugPage browser={browser} />;
    case "settings":
      return (
        <SettingsPage
          preferences={preferences}
          productMode={productMode}
          onPreferencesChange={onPreferencesChange}
          onProductModeChanged={onProductModeChanged}
        />
      );
  }
}

function DesktopAppShell({
  route,
  effectiveRoute,
  browser,
  summary,
  template,
  templateError,
  preferences,
  productMode,
  uiCapabilities,
  pendingReviewCount,
  diagOpen,
  onDiagOpenChange,
  commandPaletteOpen,
  onCommandPaletteOpenChange,
  startRequestSeq,
  historyFilters,
  onHistoryFiltersChange,
  onPreferencesChange,
  onProductModeChanged,
  onBindTemplate,
  reduceMotion
}: {
  route: DesktopRoute;
  effectiveRoute: DesktopRoute;
  browser: EmbeddedBrowserState;
  summary: PipelineSummary;
  template: TemplateContext | null;
  templateError: string;
  preferences: DesktopPreferences;
  productMode: ResolvedProductMode;
  uiCapabilities: ReturnType<typeof resolveCommercialUiCapabilities>;
  pendingReviewCount: number;
  diagOpen: boolean;
  onDiagOpenChange: (next: boolean) => void;
  commandPaletteOpen: boolean;
  onCommandPaletteOpenChange: (next: boolean) => void;
  startRequestSeq: number;
  historyFilters: HistoryFilterState;
  onHistoryFiltersChange: (updater: HistoryFilterState | ((current: HistoryFilterState) => HistoryFilterState)) => void;
  onPreferencesChange: (patch: Partial<DesktopPreferences>) => void;
  onProductModeChanged: (next: ResolvedProductMode) => void;
  onBindTemplate: (templateId: string) => Promise<TemplateContext>;
  reduceMotion: boolean;
}) {
  const { resolvedTheme } = useGlassContext();
  const mainRef = useRef<HTMLElement>(null);
  const mainScrollEdge = useScrollEdgeState(mainRef);

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
  }, [route.id, route.parameter]);

  const workbenchPage = effectiveRoute.id === "dashboard" || effectiveRoute.id === "jobs" || (effectiveRoute.id === "job" && effectiveRoute.parameter !== "new");
  const browserPage = uiCapabilities.showEmbeddedBrowser && (workbenchPage || effectiveRoute.id === "browser-debug");
  const isAmbientFullscreen = route.id === "ambient";
  const floatingChrome = !browserPage && !isAmbientFullscreen;
  const motionFactor = preferences.motionIntensity === "off" ? 0 : preferences.motionIntensity === "lively" ? 0.85 : 1;

  // Color tokens from teacherUiTokens are intentionally delegated to CSS [data-theme="light"|"dark"]
  // so inline styles never override dark mode; only scale/dimension tokens remain inline.
  const l2OpacityScale = Number((0.68 + ((preferences.surfaceOpacity - 50) / 50) * 0.32).toFixed(3));
  const l2BlurScale = Number((preferences.blurStrength / 20).toFixed(3));
  const prismStyle = {
    "--teacher-score-xl": teacherUiTokens["--teacher-score-xl"],
    "--teacher-score-md": teacherUiTokens["--teacher-score-md"],
    "--teacher-score-list": teacherUiTokens["--teacher-score-list"],
    "--teacher-task-title": teacherUiTokens["--teacher-task-title"],
    "--teacher-control-height": teacherUiTokens["--teacher-control-height"],
    "--lg-surface-opacity": String(l2OpacityScale),
    "--lg-blur-scale": String(l2BlurScale),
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

  const toggleTheme = useCallback(() => {
    const nextTheme: GlassThemeMode = resolvedTheme === "dark" ? "light" : "dark";
    onPreferencesChange({ themeMode: nextTheme });
  }, [resolvedTheme, onPreferencesChange]);

  const shellClass = [
    "desktop-shell",
    browserPage ? "browser-active" : "",
    floatingChrome ? "floating-chrome" : "",
    isAmbientFullscreen ? "ambient-fullscreen" : ""
  ].filter(Boolean).join(" ");

  return (
    <div
      className={shellClass}
      data-theme={resolvedTheme}
      data-theme-mode={preferences.themeMode}
      data-product-mode={productMode.mode}
      data-font-size={preferences.fontSize}
      data-density={preferences.density}
      data-accent={preferences.accent}
      data-material={preferences.materialMode}
      data-motion={preferences.motionIntensity}
      data-reduce-motion={reduceMotion ? "true" : "false"}
      style={prismStyle}
    >
      <DesktopTopChrome
        route={effectiveRoute}
        browser={browser}
        productMode={productMode}
        pendingReviewCount={pendingReviewCount}
        diagOpen={diagOpen}
        onDiagOpenChange={onDiagOpenChange}
        floating={floatingChrome}
        scrolled={floatingChrome && mainScrollEdge.scrolledTop}
        themeMode={preferences.themeMode}
        onToggleTheme={toggleTheme}
        onOpenCommandPalette={() => {
          onDiagOpenChange(false);
          onCommandPaletteOpenChange(true);
        }}
      />
      {floatingChrome && (
        <>
          <ScrollEdgeVeil
            edge="top"
            placement="fixed"
            mode="scrim"
            active={true}
            size={44}
            className="desktop-shell-edge-veil-top"
          />
          <ScrollEdgeVeil
            edge="bottom"
            placement="fixed"
            mode="scrim"
            active={true}
            size={36}
            className="desktop-shell-edge-veil-bottom"
          />
        </>
      )}
      <main ref={mainRef} className="desktop-main">
        {!workbenchPage && effectiveRoute.id !== "history" && effectiveRoute.id !== "record" && !isAmbientFullscreen && (
          <PageHeader route={effectiveRoute} browser={browser} />
        )}
        {templateError && uiCapabilities.showExternalWebConnector && !isAmbientFullscreen && (
          <div className="desktop-global-error"><AlertTriangle size={15} />评分模板读取失败：{templateError}</div>
        )}
        <div className="desktop-route-stage">
          <WorkbenchPageBoundary pageKey={routePath(effectiveRoute)}>
            <DesktopPage
              route={effectiveRoute}
              browser={browser}
              summary={summary}
              template={template}
              preferences={preferences}
              productMode={productMode}
              diagOpen={diagOpen}
              commandPaletteOpen={commandPaletteOpen}
              startRequestSeq={startRequestSeq}
              historyFilters={historyFilters}
              onHistoryFiltersChange={onHistoryFiltersChange}
              onPreferencesChange={onPreferencesChange}
              onProductModeChanged={onProductModeChanged}
              onBindTemplate={onBindTemplate}
            />
          </WorkbenchPageBoundary>
        </div>
      </main>
      <DesktopTelemetryBar
        browser={browser}
        summary={summary}
        productMode={productMode}
        floating={floatingChrome}
        scrolled={floatingChrome && mainScrollEdge.canScrollBottom}
        onOpenCommandPalette={() => {
          onDiagOpenChange(false);
          onCommandPaletteOpenChange(true);
        }}
      />
      <DesktopCommandPalette
        open={commandPaletteOpen}
        onClose={() => onCommandPaletteOpenChange(false)}
        currentRouteId={effectiveRoute.id}
        themeMode={preferences.themeMode}
        materialMode={preferences.materialMode}
        uiCapabilities={uiCapabilities}
        onNavigate={(path) => pushRoute(path)}
        onThemeChange={(mode) => onPreferencesChange({ themeMode: mode })}
        onMaterialChange={(mode) => onPreferencesChange({ materialMode: mode })}
      />
    </div>
  );
}

export default function DesktopApp() {
  const [route, setRoute] = useState(() => parseDesktopRoute(window.location.pathname));
  const [productMode, setProductMode] = useState<ResolvedProductMode>(
    () => getHost()?.initialProductMode ?? resolveProductMode()
  );
  const uiCapabilities = useMemo(() => resolveCommercialUiCapabilities(productMode), [productMode]);
  const [historyFilters, setHistoryFilters] = useState<HistoryFilterState>(() => {
    const initialRoute = parseDesktopRoute(window.location.pathname);
    return readHistoryFilterState(
      typeof window !== "undefined" ? window.sessionStorage : undefined,
      initialRoute.id === "history" ? window.location.search : ""
    );
  });
  const [preferences, setPreferences] = useState<DesktopPreferences>(readDesktopPreferences);
  const [diagOpen, setDiagOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [startRequestSeq, setStartRequestSeq] = useState(0);
  const startupNavigationStarted = useRef(false);
  const systemReducedMotion = useSystemReducedMotion();
  const { browser, summary } = useElectronState();
  const { template, loading: templateLoading, error: templateError, bind: bindTemplate } = useTemplateContext();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setDiagOpen(false);
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    let active = true;
    const host = getHost();
    const loader = host?.getProductMode
      ? host.getProductMode().catch(() => api<ResolvedProductMode>("/api/product-mode"))
      : api<ResolvedProductMode>("/api/product-mode");
    void loader.then((resolved) => {
      if (active && resolved) setProductMode(resolved);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!uiCapabilities.showExternalWebConnector) return;
    const host = getHost();
    if (!host?.onPipelineStartRequest) return;
    return host.onPipelineStartRequest(() => {
      const current = parseDesktopRoute(window.location.pathname);
      const onWorkbench = current.id === "dashboard" || current.id === "jobs" || (current.id === "job" && current.parameter !== "new");
      if (!onWorkbench) {
        pushRoute("/jobs/current?electron=1");
      }
      setStartRequestSeq((prev) => prev + 1);
    });
  }, [uiCapabilities.showExternalWebConnector]);
  useEffect(() => {
    writeHistoryFilterState(typeof window !== "undefined" ? window.sessionStorage : undefined, historyFilters);
  }, [historyFilters]);
  useEffect(() => {
    if (route.id !== "history") return;
    const cleaned = stripReviewPendingFromSearch(window.location.pathname, window.location.search, window.location.hash);
    if (cleaned) replaceRoute(cleaned);
  }, [route.id]);
  useEffect(() => {
    if (startupNavigationStarted.current || templateLoading) return;
    startupNavigationStarted.current = true;
    if (!uiCapabilities.showEmbeddedBrowser) return;
    const startUrl = readStartUrl(localStorage);
    const host = getHost();
    if (!preferences.autoOpenStartUrl || !host) return;
    if (template?.ready) {
      // 恢复批改任务时，主进程已打开该任务的阅卷页。
      pushRoute("/jobs/current?electron=1");
      return;
    }
    void host.getBrowserState().then((state) => {
      const alreadyThere = state.url && state.url !== "about:blank" && state.url === startUrl;
      const navigate = alreadyThere ? Promise.resolve(state) : host.navigateBrowser(startUrl);
      return navigate.then(() => {
        // 打开默认阅卷网站后自动进入“当前批改”页。
        pushRoute("/jobs/current?electron=1");
      });
    }).catch(() => undefined);
  }, [preferences.autoOpenStartUrl, template, templateLoading, uiCapabilities.showEmbeddedBrowser]);
  useEffect(() => {
    if (!uiCapabilities.showExternalWebConnector) return;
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
    void getHost()?.setPluginPreferences(pluginPreferences).catch(() => undefined);
  }, [uiCapabilities.showExternalWebConnector, preferences.accent, preferences.visible, preferences.defaultCollapsed, preferences.position, preferences.confirmBeforeStart, preferences.materialMode, preferences.motionIntensity, preferences.reduceMotion, preferences.fontFamily, preferences.monoFontFamily, preferences.fontWeight, preferences.fontScale, preferences.lineHeight, preferences.letterSpacing, preferences.windowsNotificationEnabled, preferences.notificationSoundEnabled, systemReducedMotion]);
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
  const routeRef = useRef(route);
  routeRef.current = route;
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const nextRoute = parseDesktopRoute(window.location.pathname);
      if (nextRoute.id === "history") {
        const search = window.location.search;
        const reviewPending = hasReviewPendingParam(search);
        const tplParam = getTemplateParam(search);
        if (hasHistoryFilterQueryParams(search)) {
          const parsed = parseHistoryFiltersFromSearch(search);
          if (reviewPending || tplParam) {
            setHistoryFilters(patchHistoryFilters(parsed, {
              ...(tplParam ? { templateFilter: tplParam } : {}),
              ...(reviewPending ? { statusFilter: "needs_review" as const } : {})
            }));
            const cleaned = stripReviewPendingFromSearch(window.location.pathname, search, window.location.hash);
            if (cleaned) replaceRoute(cleaned);
          } else {
            setHistoryFilters(parsed);
          }
        } else if (reviewPending || tplParam) {
          setHistoryFilters((current) => patchHistoryFilters(current, {
            ...(tplParam ? { templateFilter: tplParam } : {}),
            ...(reviewPending ? { statusFilter: "needs_review" as const } : {})
          }));
          const cleaned = stripReviewPendingFromSearch(window.location.pathname, search, window.location.hash);
          if (cleaned) replaceRoute(cleaned);
        }
      }
      // Avoid compositor-blocking ViewTransition snapshots when rapidly stepping between records.
      if (routeRef.current.id === "record" && nextRoute.id === "record") {
        setRoute(nextRoute);
        return;
      }
      runRouteTransition(() => setRoute(nextRoute), directionFromPopState(event));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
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
      pushRoute(`${target.pathname}${target.search}${target.hash}`);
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
  const effectiveRoute = resolveEffectiveDesktopRoute(route, productMode).route;
  const [pendingReviewCount, setPendingReviewCount] = useState(
    () => getCachedHistoryOverview()?.pendingReviewCount ?? 0
  );
  useEffect(() => {
    let active = true;
    let currentController: AbortController | null = null;
    const refreshPending = async (force = false) => {
      currentController?.abort();
      const controller = new AbortController();
      currentController = controller;
      try {
        const overview = await fetchHistoryOverview({ signal: controller.signal, force });
        if (!active || controller.signal.aborted) return;
        setPendingReviewCount(overview.pendingReviewCount);
      } catch {
        // Ignore transient fetch failure for badge counter.
      }
    };
    void refreshPending(false);
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<HistoryUpdatedEventDetail>).detail;
      if (detail?.updatedRow) {
        primeSharedRecordDetail(detail.updatedRow, detail.revision ?? detail.updatedRow.revision);
      } else if (!(detail?.kind === "regrade" && detail.templateId)) {
        invalidateHistoryServiceCaches(detail?.recordId, { keepDisplayed: true });
      }
      void refreshPending(true);
    };
    window.addEventListener("hengzhun:history-updated", onUpdated);
    return () => {
      active = false;
      currentController?.abort();
      window.removeEventListener("hengzhun:history-updated", onUpdated);
    };
  }, [summary.processed]);

  const reduceMotion = preferences.reduceMotion || systemReducedMotion || preferences.motionIntensity === "off";

  return (
    <GlassProvider
      theme={preferences.themeMode}
      materialMode={preferences.materialMode}
      motion={reduceMotion ? "off" : preferences.motionIntensity}
    >
      <DesktopAppShell
        route={route}
        effectiveRoute={effectiveRoute}
        browser={browser}
        summary={summary}
        template={template}
        templateError={templateError}
        preferences={preferences}
        productMode={productMode}
        uiCapabilities={uiCapabilities}
        pendingReviewCount={pendingReviewCount}
        diagOpen={diagOpen}
        onDiagOpenChange={setDiagOpen}
        commandPaletteOpen={commandPaletteOpen}
        onCommandPaletteOpenChange={setCommandPaletteOpen}
        startRequestSeq={startRequestSeq}
        historyFilters={historyFilters}
        onHistoryFiltersChange={setHistoryFilters}
        onPreferencesChange={changePreferences}
        onProductModeChanged={setProductMode}
        onBindTemplate={bindTemplate}
        reduceMotion={reduceMotion}
      />
    </GlassProvider>
  );
}
