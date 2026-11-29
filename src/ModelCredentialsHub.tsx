import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FileUp,
  FolderKey,
  KeyRound,
  Layers,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Wifi
} from "lucide-react";
import type { ModelConnectionTestResult } from "../shared/electron";
import { ACTIVE_MODEL_ROUTE_DEFINITIONS } from "../shared/modelRouting";
import { getBuiltInSystemPromptVariants } from "../shared/modelPrompts";
import {
  DEFAULT_TEACHER_REASONING_EFFORT,
  MAX_MODEL_SYSTEM_PROMPT_LENGTH,
  MODEL_SYSTEM_PROMPT_MODES,
  TEACHER_REASONING_EFFORTS,
  isAgyCliBaseUrl,
  normalizeTeacherReasoningEffort
} from "../shared/types";
import type {
  ModelConfigInput,
  ModelRouteConfig,
  ModelRouteKey,
  ModelSystemPromptMode,
  PublicModelConfig,
  TeacherReasoningEffort
} from "../shared/types";
import { api } from "./api";
import {
  AGY_ACP_PROVIDER_PRESET,
  inferProviderMeta,
  parseCredentialImportText,
  PROVIDER_PRESETS,
  type ImportedCredentialDraft,
  type ProviderPreset
} from "./credentialImportParser";
import {
  isValidModelEndpointUrl,
  normalizeModelUrlScheme,
  type FormCustomEndpoint
} from "./modelConfigAutoSave";

export type AutoSaveStatus = "idle" | "saving" | "saved" | "pending" | "error";

type UpdateModelConfig = <K extends keyof ModelConfigInput>(
  key: K,
  value: ModelConfigInput[K],
  options?: { immediate?: boolean }
) => void;

type CardTestState = {
  status: "testing" | "ok" | "error";
  text: string;
};

type AgyAcpDaemonHealthState = "stopped" | "starting" | "ready" | "restarting" | "degraded";

export interface AgyAcpDaemonHealthPayload {
  ok?: boolean;
  restarted?: boolean;
  time?: string;
  state: AgyAcpDaemonHealthState;
  pid: number | null;
  authDir?: string;
  generation?: number;
  uptimeMs?: number;
  restartCount?: number;
  consecutiveFailures?: number;
  lastError: string | null;
  lastHealthCheckAt?: number | null;
  lastProbeAt?: number | null;
  lastProbeLatencyMs?: number | null;
  lastProbeOk?: boolean | null;
  degradedProbeCount?: number;
  nextDegradedProbeAt?: number | null;
  targetSize: number;
  readyCount: number;
  inFlightReplenishCount?: number;
  activeSessionCount?: number;
}

function resolveAgyStatusPresentation(
  health: AgyAcpDaemonHealthPayload | null,
  restarting: boolean,
  fetchError: string
): {
  tone: "ready" | "warming" | "degraded" | "stopped";
  label: string;
  shortCardText: string;
  cardKeyClass: "key-ok" | "key-empty" | "key-error";
} {
  if (restarting) {
    return {
      tone: "warming",
      label: "正在重启",
      shortCardText: "常驻进程重启中…",
      cardKeyClass: "key-empty"
    };
  }
  if (fetchError && !health) {
    return {
      tone: "degraded",
      label: "状态获取失败",
      shortCardText: "无法读取常驻池状态",
      cardKeyClass: "key-error"
    };
  }
  if (!health) {
    return {
      tone: "warming",
      label: "检测中",
      shortCardText: "正在读取常驻池状态…",
      cardKeyClass: "key-empty"
    };
  }
  const slotRatio = `${health.readyCount}/${health.targetSize}`;
  if (health.state === "degraded") {
    return {
      tone: "degraded",
      label: "异常熔断",
      shortCardText: `常驻异常熔断（${slotRatio}）`,
      cardKeyClass: "key-error"
    };
  }
  if (health.state === "starting" || health.state === "restarting") {
    return {
      tone: "warming",
      label: health.state === "restarting" ? "重启预热中" : "预热中",
      shortCardText: `常驻预热中（${slotRatio}）`,
      cardKeyClass: "key-empty"
    };
  }
  if (health.state === "ready") {
    if (health.readyCount >= health.targetSize && health.targetSize > 0) {
      return {
        tone: "ready",
        label: "运行中",
        shortCardText: `常驻运行中（热槽 ${slotRatio}）`,
        cardKeyClass: "key-ok"
      };
    }
    return {
      tone: "warming",
      label: "预热中",
      shortCardText: `常驻预热中（热槽 ${slotRatio}）`,
      cardKeyClass: "key-ok"
    };
  }
  return {
    tone: "stopped",
    label: "未启动",
    shortCardText: "常驻未启动（按需拉起）",
    cardKeyClass: "key-empty"
  };
}

const REASONING_LABELS: Record<TeacherReasoningEffort, string> = {
  low: "低（low）",
  medium: "中（medium）",
  high: "高（high）"
};

const PROMPT_MODE_LABELS: Record<ModelSystemPromptMode, string> = {
  append: "追加补充指令（推荐）",
  replace: "替换完整内置提示词"
};

const STAGE_DISPLAY_META: Partial<
  Record<ModelRouteKey, { title: string; subtitle: string; group: "common" | "nextgen" | "large" | "small" }>
> = {
  rubric_structure_vision: {
    title: "评分标准生成（含题图）",
    subtitle: "识别题目与参考答案图片生成细则",
    group: "common"
  },
  rubric_structure_text: {
    title: "评分标准生成（纯文字）",
    subtitle: "根据纯文字题干与答案生成细则",
    group: "common"
  },
  rubric_refinement: {
    title: "评分细则调整与样卷定标",
    subtitle: "按教师补充要求或试评样卷校准细则",
    group: "common"
  },
  history_answer_annotation: {
    title: "学情 · 逐卷作答标注",
    subtitle: "逐份定位成立步骤、首次偏离与卷面行号（空白卷自动跳过）",
    group: "common"
  },
  history_annotation_synthesis: {
    title: "学情 · 全题典型错因聚类",
    subtitle: "通读全班逐卷标注，按物理机理归组典型错误与跨问传导",
    group: "common"
  },
  cohort_learning_analytics: {
    title: "学情 · 讲评教案与靶向微练生成",
    subtitle: "综合锁定统计与错因聚类，输出卷面证据讲评、板书对照与微练",
    group: "common"
  },
  nextgen_blind_perception: {
    title: "阶段 1 · 独立读卷与去噪",
    subtitle: "先屏蔽参考答案清点手写与划改笔迹（默认低思考）",
    group: "nextgen"
  },
  nextgen_rubric_judge: {
    title: "阶段 2 · 双视野细则判分",
    subtitle: "结合局部超清特写与公式预检核对得分（默认低思考）",
    group: "nextgen"
  },
  nextgen_conflict_arbiter: {
    title: "阶段 3 · 涂改争议深度复查",
    subtitle: "涂改重叠或字形存疑时扩视野复查（默认高思考）",
    group: "nextgen"
  },
  large_question_layout_detection: {
    title: "大题 · 卷面分块定位",
    subtitle: "多模态视觉划分各小问手写区域",
    group: "large"
  },
  large_question_answer_triage: {
    title: "大题 · 首轮最终答案核对",
    subtitle: "核对各小问最终结论并提取切图",
    group: "large"
  },
  large_question_visual_review: {
    title: "大题 · 最终答案局部复核",
    subtitle: "首轮未满分时对局部切片二次核实",
    group: "large"
  },
  large_question_point_review: {
    title: "大题 · 过程得分点审验",
    subtitle: "逐点核查物理公式与推导步骤得分",
    group: "large"
  },
  small_question_blank_layout: {
    title: "小题 · 整卷定位与初检",
    subtitle: "定位各填空位置并完成首轮核对",
    group: "small"
  },
  small_question_blind_transcription: {
    title: "小题 · 独立切片转录",
    subtitle: "存疑填空在不看标准答案下独立抄录",
    group: "small"
  },
  small_question_skeptic_assessment: {
    title: "小题 · 标准答案细节核查",
    subtitle: "核查有效数字、尾零、单位与正负方向",
    group: "small"
  },
  small_question_escalated_review: {
    title: "小题 · 分歧深度复查",
    subtitle: "双路结果不一致时启用高思考复查",
    group: "small"
  }
};

function generateEndpointId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ep-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `ep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function humanizeModelApiError(reason: unknown, fallback = "操作失败"): string {
  const raw = reason instanceof Error ? reason.message.trim() : String(reason ?? "").trim();
  if (!raw) return fallback;
  if (raw.startsWith("[") && raw.includes('"code"')) {
    try {
      const issues = JSON.parse(raw) as Array<{ path?: Array<string | number>; message?: string }>;
      if (Array.isArray(issues) && issues.length > 0) {
        const mapped = issues.slice(0, 2).map((item) => {
          const p = (item.path ?? []).map(String).join(".");
          if (/^customEndpoints\.\d+\.baseUrl$/.test(p)) {
            const n = Number(item.path?.[1] ?? 0) + 1;
            return `候选凭据 ${n} 的接口 Base URL 格式不正确（须以 https://、http:// 或 agy-cli://local 开头）`;
          }
          if (p === "baseUrl") return "主凭据接口 Base URL 格式不正确（须以 https://、http:// 或 agy-cli://local 开头）";
          if (p === "visionModel" || p === "textModel") return "请填写默认模型名称";
          return item.message || "输入参数格式不正确";
        });
        return [...new Set(mapped)].join("；");
      }
    } catch {
      return "部分凭据的接口地址格式不正确，请检查 Base URL 是否以 https://、http:// 或 agy-cli://local 开头。";
    }
  }
  return raw;
}

function shortCredentialName(rawName: string, fallback: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return fallback;
  const stripped = trimmed.replace(/\s*[（(][A-Za-z0-9._:/-]{3,}[）)]\s*$/, "").trim();
  return stripped || trimmed;
}

function formatToolbarPrimaryHeadline(rawName: string, fallbackLabel: string, visionModel: string): string {
  const name = rawName.trim() || fallbackLabel;
  const model = visionModel.trim();
  if (!model) return `主凭据：${name}`;
  if (name.toLowerCase().includes(model.toLowerCase())) {
    return `主凭据：${name}`;
  }
  return `主凭据：${name} · ${model}`;
}

export interface ModelCredentialsHubProps {
  form: ModelConfigInput;
  current: PublicModelConfig | null;
  dirty: boolean;
  saving: boolean;
  autoSaveStatus: AutoSaveStatus;
  autoSaveMessage: string;
  lastSavedSeq: number;
  savedPlainKeys: {
    primary?: string;
    endpoints: Record<string, string>;
  };
  update: UpdateModelConfig;
  onFlushSave: () => Promise<PublicModelConfig | null>;
  onKeyFieldFocus: (keyId: string) => void;
  onKeyFieldBlur: (keyId: string) => void;
  onSaveConfig: (overrideForm?: ModelConfigInput) => Promise<PublicModelConfig>;
  onConfigReplaced: (saved: PublicModelConfig) => void;
  renderFlowDiagram: () => React.ReactNode;
}

export function ModelCredentialsHub({
  form,
  current,
  dirty,
  saving,
  autoSaveStatus,
  autoSaveMessage,
  lastSavedSeq,
  savedPlainKeys,
  update,
  onFlushSave,
  onKeyFieldFocus,
  onKeyFieldBlur,
  onSaveConfig,
  onConfigReplaced,
  renderFlowDiagram
}: ModelCredentialsHubProps) {
  const isUnconfigured = !form.baseUrl.trim() && !current?.hasApiKey;
  const [importOpen, setImportOpen] = useState<boolean>(isUnconfigured);
  const [importText, setImportText] = useState("");
  const [importFeedback, setImportFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [editingPrimary, setEditingPrimary] = useState<boolean>(isUnconfigured);
  const [editingIds, setEditingIds] = useState<Set<string>>(() => new Set());
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [cardTests, setCardTests] = useState<Record<string, CardTestState>>({});
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [expandedPromptRoute, setExpandedPromptRoute] = useState<ModelRouteKey | null>(null);
  const [flowDemoOpen, setFlowDemoOpen] = useState<boolean>(false);
  const [agyHealth, setAgyHealth] = useState<AgyAcpDaemonHealthPayload | null>(null);
  const [agyHealthError, setAgyHealthError] = useState<string>("");
  const [agyRefreshing, setAgyRefreshing] = useState<boolean>(false);
  const [agyRestarting, setAgyRestarting] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showBanner = (notice: { tone: "ok" | "error"; text: string }, autoHideMs?: number) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setBannerNotice(notice);
    if (autoHideMs) {
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        setBannerNotice(null);
      }, autoHideMs);
    }
  };

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (lastSavedSeq <= 0) return;
    showBanner({ tone: "ok", text: "修改成功，已自动加密保存并生效" }, 2800);
  }, [lastSavedSeq]);

  useEffect(() => {
    if (autoSaveStatus === "error" && autoSaveMessage) {
      showBanner({ tone: "error", text: autoSaveMessage });
    }
  }, [autoSaveStatus, autoSaveMessage]);

  useEffect(() => {
    if (!current?.hasApiKey && !form.baseUrl.trim()) {
      setEditingPrimary(true);
    }
  }, [current?.hasApiKey, form.baseUrl]);

  const fetchAgyHealth = async (manual = false) => {
    if (manual) setAgyRefreshing(true);
    try {
      const payload = await api<AgyAcpDaemonHealthPayload>("/api/health/agy-acp");
      setAgyHealth(payload);
      setAgyHealthError("");
    } catch (reason) {
      setAgyHealthError(humanizeModelApiError(reason, "无法读取本机 AGY 常驻池状态"));
    } finally {
      if (manual) setAgyRefreshing(false);
    }
  };

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const payload = await api<AgyAcpDaemonHealthPayload>("/api/health/agy-acp");
        if (!active) return;
        setAgyHealth(payload);
        setAgyHealthError("");
      } catch (reason) {
        if (!active) return;
        setAgyHealthError(humanizeModelApiError(reason, "无法读取本机 AGY 常驻池状态"));
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const handleRestartAgyDaemon = async () => {
    if (agyRestarting) return;
    setAgyRestarting(true);
    setAgyHealthError("");
    try {
      const result = await api<AgyAcpDaemonHealthPayload>("/api/health/agy-acp/restart", {
        method: "POST"
      });
      setAgyHealth(result);
      if (result.state === "ready") {
        showBanner(
          {
            tone: "ok",
            text: `本机 AGY 常驻进程已重启就绪（热槽 ${result.readyCount}/${result.targetSize}）`
          },
          3200
        );
      } else {
        showBanner({
          tone: "error",
          text: result.lastError
            ? `常驻进程重启未就绪：${result.lastError}`
            : "常驻进程已触发重启，但当前尚未进入就绪状态，请检查本机 AGY 登录状态。"
        });
      }
    } catch (reason) {
      const msg = humanizeModelApiError(reason, "重启本机 AGY 常驻进程失败");
      setAgyHealthError(msg);
      showBanner({ tone: "error", text: msg });
    } finally {
      setAgyRestarting(false);
    }
  };

  const agyPresentation = resolveAgyStatusPresentation(agyHealth, agyRestarting, agyHealthError);
  const agyAuthDirDisplay = agyHealth?.authDir?.trim() || "~/.hengzhun-agy";
  const agyErrorSummary = agyHealth?.lastError?.trim() || agyHealthError;

  const customEndpoints = (form.customEndpoints ?? []) as FormCustomEndpoint[];
  const parsedImportDrafts = parseCredentialImportText(importText);
  const primaryMeta = inferProviderMeta(form.baseUrl, form.name);
  // Legacy "stable" pipelines are deprecated; NextGen is the sole active engine.
  const isNextGen = true;
  const nextgenBlindEnabled = form.nextgenBlindPerceptionEnabled !== false;
  const teacherDefaultReasoning =
    normalizeTeacherReasoningEffort(form.teacherReasoningEffort) ?? DEFAULT_TEACHER_REASONING_EFFORT;

  const toggleRevealKey = (cardKey: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(cardKey)) next.delete(cardKey);
      else next.add(cardKey);
      return next;
    });
  };

  const toggleEditCard = (id: string, force?: boolean) => {
    setEditingIds((prev) => {
      const next = new Set(prev);
      const shouldOpen = force ?? !next.has(id);
      if (shouldOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const countBoundStages = (endpointId: string): number => {
    const routes = form.modelRoutes ?? {};
    let count = 0;
    for (const def of ACTIVE_MODEL_ROUTE_DEFINITIONS) {
      if (routes[def.key]?.customEndpointId?.trim() === endpointId) {
        count += 1;
      }
    }
    return count;
  };

  const applyDraftsToVault = (drafts: ImportedCredentialDraft[], makeFirstPrimary: boolean) => {
    if (!drafts.length) {
      setImportFeedback({ tone: "error", text: "未能从输入内容中识别出有效的接口地址或 API Key，请检查格式。" });
      return;
    }

    const primaryEmpty = !form.baseUrl.trim() && !(form.apiKey?.trim() || current?.hasApiKey);
    const useFirstAsPrimary = makeFirstPrimary || primaryEmpty;
    const nextPool = [...customEndpoints];
    const newlyOpened = new Set(editingIds);

    let startIdx = 0;
    let archivedOldPrimary = false;
    if (useFirstAsPrimary) {
      const first = drafts[0]!;
      const oldBaseUrl = form.baseUrl.trim();
      const oldPlainKey = form.apiKey?.trim() || savedPlainKeys.primary?.trim() || "";
      const oldAlreadyInPool = Boolean(
        oldBaseUrl &&
        nextPool.some(
          (ep) =>
            normalizeModelUrlScheme(ep.baseUrl) === normalizeModelUrlScheme(oldBaseUrl) &&
            (ep.defaultModel?.trim() || "") === (form.visionModel.trim() || form.textModel.trim())
        )
      );
      const oldHasUnreadableEncryptedKey = Boolean(
        !primaryEmpty &&
        oldBaseUrl &&
        current?.hasApiKey &&
        !oldPlainKey &&
        !isAgyCliBaseUrl(oldBaseUrl) &&
        !oldAlreadyInPool
      );
      if (oldHasUnreadableEncryptedKey && typeof window !== "undefined") {
        const proceed = window.confirm(
          `当前主凭据「${form.name.trim() || primaryMeta.label}」已加密保存 API Key，前端无法读取旧密钥明文。\n\n直接替换将把旧主凭据地址与模型归档至候选池（需后续补填密钥），或建议先点「加入凭据池」再用卡片上的「设为主凭据」按钮完成服务端无损互换。\n\n是否仍继续直接替换主凭据？`
        );
        if (!proceed) return;
      }
      if (!primaryEmpty && oldBaseUrl && !oldAlreadyInPool && nextPool.length < 20) {
        const archivedId = generateEndpointId();
        nextPool.push({
          id: archivedId,
          name: form.name.trim() || primaryMeta.label,
          baseUrl: oldBaseUrl,
          apiKey: oldPlainKey,
          defaultModel: form.visionModel.trim() || form.textModel.trim() || ""
        });
        archivedOldPrimary = true;
      }
      update("name", first.name || "默认模型凭据", { immediate: true });
      update("baseUrl", first.baseUrl, { immediate: true });
      if (first.apiKey) update("apiKey", first.apiKey, { immediate: true });
      if (first.defaultModel) {
        update("visionModel", first.defaultModel, { immediate: true });
        update("textModel", first.defaultModel, { immediate: true });
      }
      setEditingPrimary(true);
      startIdx = 1;
    }

    for (let i = startIdx; i < drafts.length; i += 1) {
      if (nextPool.length >= 20) break;
      const d = drafts[i]!;
      const id = generateEndpointId();
      nextPool.push({
        id,
        name: d.name || `凭据 ${nextPool.length + 1}`,
        baseUrl: d.baseUrl,
        apiKey: d.apiKey || "",
        defaultModel: d.defaultModel || ""
      });
      newlyOpened.add(id);
    }

    if (archivedOldPrimary || startIdx < drafts.length) {
      update("customEndpoints", nextPool, { immediate: true });
      setEditingIds(newlyOpened);
    }

    setImportText("");
    setImportOpen(false);
    setImportFeedback(null);
    showBanner({
      tone: "ok",
      text: `已成功导入 ${drafts.length} 组凭据，正在自动加密保存。`
    }, 3000);
  };

  const handlePresetClick = (preset: ProviderPreset) => {
    const isLocalAgy = isAgyCliBaseUrl(preset.baseUrl);
    const primaryEmpty = !(form.apiKey?.trim() || current?.hasApiKey) && (
      !form.baseUrl.trim() ||
      (isLocalAgy && !current && !form.visionModel.trim() && !form.textModel.trim())
    );
    if (primaryEmpty) {
      update("name", preset.name, { immediate: true });
      update("baseUrl", preset.baseUrl, { immediate: true });
      if (isLocalAgy || !form.visionModel.trim()) update("visionModel", preset.defaultModel, { immediate: true });
      if (isLocalAgy || !form.textModel.trim()) update("textModel", preset.defaultModel, { immediate: true });
      setEditingPrimary(true);
      setImportOpen(false);
      showBanner({ tone: "ok", text: `已套用「${preset.name}」预设，修改后将自动保存。` }, 2800);
      return;
    }
    if (customEndpoints.length >= 20) return;
    const id = generateEndpointId();
    const next: FormCustomEndpoint[] = [
      ...customEndpoints,
      {
        id,
        name: preset.name,
        baseUrl: preset.baseUrl,
        apiKey: "",
        defaultModel: preset.defaultModel
      }
    ];
    update("customEndpoints", next, { immediate: true });
    toggleEditCard(id, true);
    setImportOpen(false);
    showBanner({
      tone: "ok",
      text: isLocalAgy
        ? `已向凭据池添加「${preset.name}」并自动保存，可直接设为主凭据或分阶段调用。`
        : `已向凭据池添加「${preset.name}」并自动保存，填入密钥后将自动加密更新。`
    }, 3000);
  };

  const handleFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const drafts = parseCredentialImportText(text);
      if (!drafts.length) {
        setImportFeedback({ tone: "error", text: `文件「${file.name}」中未识别到有效凭据字段。` });
        return;
      }
      applyDraftsToVault(drafts, false);
    } catch (reason) {
      setImportFeedback({ tone: "error", text: reason instanceof Error ? reason.message : "读取凭据文件失败" });
    }
  };

  const addBlankEndpoint = () => {
    if (customEndpoints.length >= 20) return;
    const id = generateEndpointId();
    const next: FormCustomEndpoint[] = [
      ...customEndpoints,
      {
        id,
        name: `新模型凭据 ${customEndpoints.length + 1}`,
        baseUrl: "",
        apiKey: "",
        defaultModel: ""
      }
    ];
    update("customEndpoints", next);
    toggleEditCard(id, true);
  };

  const patchEndpoint = (id: string, patch: Partial<FormCustomEndpoint>, immediate = false) => {
    clearCardTest(id);
    const next = customEndpoints.map((ep) => (ep.id === id ? { ...ep, ...patch } : ep));
    update("customEndpoints", next, immediate ? { immediate: true } : undefined);
  };

  const removeEndpoint = (id: string) => {
    const nextEndpoints = customEndpoints.filter((ep) => ep.id !== id);
    update("customEndpoints", nextEndpoints, { immediate: true });
    if (form.modelRoutes) {
      let changed = false;
      const nextRoutes = { ...form.modelRoutes };
      for (const [key, route] of Object.entries(nextRoutes) as Array<[ModelRouteKey, ModelRouteConfig | undefined]>) {
        if (route?.customEndpointId?.trim() === id) {
          nextRoutes[key] = { ...route, endpoint: "teacher", customEndpointId: undefined };
          changed = true;
        }
      }
      if (changed) update("modelRoutes", nextRoutes, { immediate: true });
    }
  };

  const clearCardTest = (id: string) => {
    setCardTests((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const updatePrimaryCredential = (
    key: "name" | "baseUrl" | "apiKey" | "visionModel" | "textModel",
    value: string,
    options?: { immediate?: boolean }
  ) => {
    clearCardTest("primary");
    update(key, value, options);
  };

  const startCardTest = (id: string) => {
    const running: CardTestState = { status: "testing", text: "正在测速验证…" };
    setCardTests((prev) => ({ ...prev, [id]: running }));
    return (result: CardTestState) => {
      setCardTests((prev) => prev[id] === running ? { ...prev, [id]: result } : prev);
    };
  };

  const testPrimaryCard = async () => {
    if (!isValidModelEndpointUrl(form.baseUrl)) {
      setEditingPrimary(true);
      setCardTests((prev) => ({
        ...prev,
        primary: { status: "error", text: "请先填写有效的接口 Base URL（以 https://、http:// 或 agy-cli://local 开头）" }
      }));
      return;
    }
    const finishTest = startCardTest("primary");
    setBannerNotice(null);
    try {
      const primaryChanged =
        !current ||
        Boolean(form.apiKey?.trim()) ||
        normalizeModelUrlScheme(form.baseUrl) !== normalizeModelUrlScheme(current.baseUrl) ||
        form.visionModel.trim() !== current.visionModel.trim() ||
        form.textModel.trim() !== current.textModel.trim() ||
        form.name.trim() !== current.name.trim();
      if (primaryChanged || dirty) {
        await onSaveConfig();
      }
      const res = await api<ModelConnectionTestResult>("/api/model-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "vision" })
      });
      const ms = res.durationMs !== undefined ? ` · ${res.durationMs} ms` : "";
      finishTest({
        status: res.ok ? "ok" : "error",
        text: res.ok ? `连通正常（${res.model || form.visionModel}${ms}）` : res.message
      });
    } catch (reason) {
      finishTest({ status: "error", text: humanizeModelApiError(reason, "连接测试失败") });
    }
  };

  const testPoolCard = async (ep: FormCustomEndpoint) => {
    if (!isValidModelEndpointUrl(ep.baseUrl)) {
      toggleEditCard(ep.id, true);
      setCardTests((prev) => ({
        ...prev,
        [ep.id]: { status: "error", text: "请先填写有效的接口 Base URL（以 https://、http:// 或 agy-cli://local 开头）" }
      }));
      return;
    }
    const finishTest = startCardTest(ep.id);
    setBannerNotice(null);
    try {
      const savedMatch = current?.customEndpoints?.find((saved) => saved.id === ep.id);
      const cardChanged =
        !savedMatch ||
        Boolean(ep.apiKey?.trim()) ||
        normalizeModelUrlScheme(ep.baseUrl) !== normalizeModelUrlScheme(savedMatch.baseUrl) ||
        (ep.defaultModel?.trim() || "") !== (savedMatch.defaultModel?.trim() || "");
      if (cardChanged || dirty) {
        await onSaveConfig();
      }
      const res = await api<ModelConnectionTestResult>("/api/model-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customEndpointId: ep.id,
          mode: isAgyCliBaseUrl(ep.baseUrl) ? "vision" : "text",
          ...(ep.defaultModel?.trim() ? { model: ep.defaultModel.trim() } : {})
        })
      });
      const ms = res.durationMs !== undefined ? ` · ${res.durationMs} ms` : "";
      finishTest({
        status: res.ok ? "ok" : "error",
        text: res.ok ? `连通正常（${res.model || ep.defaultModel || "默认模型"}${ms}）` : res.message
      });
    } catch (reason) {
      finishTest({ status: "error", text: humanizeModelApiError(reason, "连接测试失败") });
    }
  };

  const promoteToPrimary = async (ep: FormCustomEndpoint) => {
    if (!isValidModelEndpointUrl(ep.baseUrl) || !ep.name.trim()) {
      showBanner({ tone: "error", text: "请先填写有效的凭据名称与接口 Base URL 后再设为主凭据。" });
      toggleEditCard(ep.id, true);
      return;
    }
    setActivatingId(ep.id);
    setBannerNotice(null);
    try {
      const needsSave = dirty || !current?.customEndpoints?.some((saved) => saved.id === ep.id);
      if (needsSave) {
        await onSaveConfig();
      }
      const swapped = await api<PublicModelConfig>("/api/model-config/activate-endpoint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpointId: ep.id })
      });
      onConfigReplaced(swapped);
      setEditingPrimary(false);
      setEditingIds(new Set());
      showBanner({
        tone: "ok",
        text: `已将「${swapped.name}」切换为全局主凭据（默认模型：${swapped.visionModel}），原主凭据已自动归档至下方凭据池。`
      }, 3200);
    } catch (reason) {
      showBanner({ tone: "error", text: humanizeModelApiError(reason, "切换主凭据失败") });
    } finally {
      setActivatingId(null);
    }
  };

  // 路由设置辅助
  const routeValue = (key: ModelRouteKey): ModelRouteConfig => {
    const configured = form.modelRoutes?.[key];
    const def = ACTIVE_MODEL_ROUTE_DEFINITIONS.find((d) => d.key === key);
    if (configured) {
      return { ...configured, model: configured.model ?? "" };
    }
    return { endpoint: def?.endpoint ?? "teacher", model: "" };
  };

  const updateRoute = (key: ModelRouteKey, patch: Partial<ModelRouteConfig>, immediate = false) => {
    update("modelRoutes", {
      ...(form.modelRoutes ?? {}),
      [key]: { ...routeValue(key), ...patch }
    }, immediate ? { immediate: true } : undefined);
  };

  const visibleStageKeys: ModelRouteKey[] = isNextGen
    ? [
        "nextgen_blind_perception",
        "nextgen_rubric_judge",
        "nextgen_conflict_arbiter",
        "rubric_structure_vision",
        "rubric_refinement",
        "history_answer_annotation",
        "history_annotation_synthesis",
        "cohort_learning_analytics"
      ]
    : [
        "rubric_structure_vision",
        "rubric_refinement",
        "large_question_layout_detection",
        "large_question_answer_triage",
        "large_question_point_review",
        "small_question_blank_layout",
        "small_question_skeptic_assessment",
        "small_question_escalated_review",
        "history_answer_annotation",
        "history_annotation_synthesis",
        "cohort_learning_analytics"
      ];

  const primaryKeyReady = Boolean(form.apiKey?.trim() || current?.hasApiKey || isAgyCliBaseUrl(form.baseUrl));
  const primaryKeyUnsaved = Boolean(
    form.apiKey?.trim() && form.apiKey.trim() !== savedPlainKeys.primary
  );

  return (
    <div className="desktop-page-body cred-hub-page">
      {/* 1. 顶部操作与全局状态条 */}
      <header className="cred-hub-toolbar">
        <div className="cred-hub-status">
          <span className={`cred-status-dot ${form.enabled && primaryKeyReady ? "ready" : "warn"}`} />
          <div className="cred-status-copy">
            <strong>
              {primaryKeyReady
                ? formatToolbarPrimaryHeadline(form.name, primaryMeta.label, form.visionModel)
                : "尚未完成模型凭据配置"}
            </strong>
            <span>
              {saving
                ? "正在自动保存更改…"
                : autoSaveStatus === "pending" && autoSaveMessage
                  ? autoSaveMessage
                  : `凭据池共 ${ (form.baseUrl.trim() || current?.hasApiKey ? 1 : 0) + customEndpoints.filter((ep) => Boolean(ep.baseUrl.trim())).length } 组已就绪 · 修改后自动加密保存`}
            </span>
          </div>
        </div>

        <div className="cred-hub-actions">
          <label className={`cred-service-switch ${form.enabled ? "on" : "off"}`}>
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => update("enabled", e.target.checked, { immediate: true })}
            />
            <span>{form.enabled ? "自动批改已启用" : "服务已暂停"}</span>
          </label>

          <button
            type="button"
            className={`desktop-secondary-action cred-btn ${importOpen ? "active" : ""}`}
            onClick={() => setImportOpen((prev) => !prev)}
          >
            <Upload size={14} />
            智能导入凭据
          </button>

          <button
            type="button"
            className="desktop-secondary-action cred-btn"
            disabled={customEndpoints.length >= 20}
            onClick={() => handlePresetClick(AGY_ACP_PROVIDER_PRESET)}
            title={AGY_ACP_PROVIDER_PRESET.keyHint}
          >
            <Server size={14} />
            添加{AGY_ACP_PROVIDER_PRESET.name}
          </button>

          <button
            type="button"
            className="desktop-secondary-action cred-btn"
            disabled={customEndpoints.length >= 20}
            onClick={addBlankEndpoint}
          >
            <Plus size={14} />
            新增凭据
          </button>
        </div>
      </header>

      {/* 2. 智能导入工作舱（支持预设芯片、自由文本/ENV/JSON/curl 粘贴识别与文件导入） */}
      {importOpen && (
        <section className="cred-import-studio" aria-label="智能导入模型凭据">
          <div className="cred-import-head">
            <div>
              <span className="cred-eyebrow">快速接入</span>
              <h3>一键套用服务商预设，或粘贴任意格式凭据自动拆解</h3>
            </div>
            <button type="button" className="cred-text-btn" onClick={() => setImportOpen(false)}>
              收起导入面板
            </button>
          </div>

          <div className="cred-preset-strip" role="list" aria-label="常用服务商模板">
            {PROVIDER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`cred-preset-chip tone-${preset.tone}`}
                onClick={() => handlePresetClick(preset)}
              >
                <i className="cred-monogram">{preset.badge}</i>
                <div>
                  <strong>{preset.name}</strong>
                  <small>{preset.defaultModel}</small>
                </div>
                <Plus size={13} />
              </button>
            ))}
          </div>

          <div className="cred-paste-box">
            <textarea
              rows={4}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                if (importFeedback) setImportFeedback(null);
              }}
              placeholder={
                "直接粘贴 .env 环境变量、JSON 配置、curl 命令，或任意包含「地址 + API Key + 模型名」的文本，例如：\nhttps://generativelanguage.googleapis.com/v1beta/openai\nAQ.xxxx...\ngemini-4-hydrogen"
              }
              spellCheck={false}
            />
            <div className="cred-paste-footer">
              <div className="cred-parse-preview">
                {importText.trim() ? (
                  parsedImportDrafts.length > 0 ? (
                    <span className="ok">
                      <Sparkles size={13} />
                      已识别 {parsedImportDrafts.length} 组凭据：
                      {parsedImportDrafts
                        .map((d) => `${d.name}${d.defaultModel ? ` (${d.defaultModel})` : ""}`)
                        .join(" 、 ")}
                    </span>
                  ) : (
                    <span className="warn">未识别到 URL 或 API Key，请检查粘贴内容</span>
                  )
                ) : (
                  <span className="muted">自动过滤尾部 /chat/completions 后缀，密钥仅在本地加密落盘</span>
                )}
              </div>

              <div className="cred-paste-actions">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".env,.json,.txt,application/json,text/plain"
                  style={{ display: "none" }}
                  onChange={(e) => void handleFileUpload(e)}
                />
                <button
                  type="button"
                  className="desktop-secondary-action cred-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileUp size={14} />
                  从文件导入 (.env / .json)
                </button>
                {parsedImportDrafts.length === 1 && (
                  <button
                    type="button"
                    className="desktop-secondary-action cred-btn"
                    onClick={() => applyDraftsToVault(parsedImportDrafts, true)}
                  >
                    <Star size={14} />
                    导入并设为主凭据
                  </button>
                )}
                <button
                  type="button"
                  className="desktop-save-button cred-btn"
                  disabled={parsedImportDrafts.length === 0}
                  onClick={() => applyDraftsToVault(parsedImportDrafts, false)}
                >
                  <Check size={14} />
                  加入凭据池
                </button>
              </div>
            </div>
            {importFeedback && (
              <p className={`cred-inline-msg ${importFeedback.tone}`}>{importFeedback.text}</p>
            )}
          </div>
        </section>
      )}

      {/* 2.5 本机 AGY 常驻进程池实时状态与控制卡 */}
      <section className={`cred-agy-pool-card tone-${agyPresentation.tone}`} aria-label="本机 AGY 常驻进程状态">
        <div className="cred-agy-pool-head">
          <div className="cred-agy-pool-title">
            <span className={`cred-agy-status-dot tone-${agyPresentation.tone}`} aria-hidden="true" />
            <div>
              <div className="cred-agy-pool-headline">
                <strong>本机 AGY 常驻进程池</strong>
                <span className={`cred-agy-state-badge tone-${agyPresentation.tone}`}>
                  {agyPresentation.label}
                </span>
                {agyHealth && (
                  <span className="cred-agy-slot-pill" title="已预热的空闲会话槽位 / 目标热槽上限">
                    <Activity size={12} />
                    热槽就绪 {agyHealth.readyCount}/{agyHealth.targetSize}
                  </span>
                )}
              </div>
              <div className="cred-agy-pool-meta">
                <span className="cred-agy-auth-dir" title={agyAuthDirDisplay}>
                  <FolderKey size={12} />
                  独立登录目录：<code>{agyAuthDirDisplay}</code>
                </span>
                {agyHealth?.pid ? <span>PID {agyHealth.pid}</span> : null}
                {agyHealth?.lastProbeLatencyMs !== null && agyHealth?.lastProbeLatencyMs !== undefined ? (
                  <span>
                    应用层探活 {agyHealth.lastProbeOk === false ? "异常" : `${agyHealth.lastProbeLatencyMs} ms`}
                  </span>
                ) : null}
                {agyHealth?.state === "degraded" && agyHealth.nextDegradedProbeAt ? (
                  <span>已开启熔断低频自动试探</span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="cred-agy-pool-actions">
            <button
              type="button"
              className="cred-icon-btn"
              disabled={agyRefreshing || agyRestarting}
              onClick={() => void fetchAgyHealth(true)}
              title="刷新本机 AGY 常驻池状态"
            >
              <RefreshCw size={13} className={agyRefreshing ? "spin" : ""} />
              刷新
            </button>
            <button
              type="button"
              className="desktop-secondary-action cred-agy-restart-btn"
              disabled={agyRestarting}
              onClick={() => void handleRestartAgyDaemon()}
            >
              {agyRestarting ? <LoaderCircle size={13} className="spin" /> : <RotateCcw size={13} />}
              {agyRestarting ? "正在重启…" : "一键重启常驻进程"}
            </button>
          </div>
        </div>

        {agyErrorSummary && (
          <div className="cred-agy-error-box" role="alert">
            <AlertTriangle size={14} />
            <span>最近错误：{agyErrorSummary}</span>
          </div>
        )}
      </section>

      {/* 3. 核心区：统一模型凭据池卡片矩阵（全局主凭据 + 候选/分阶段混搭凭据） */}
      <section className="cred-vault-section" aria-label="模型凭据池">
        <div className="cred-section-head">
          <div>
            <span className="cred-eyebrow">LLM 凭据中心</span>
            <h2>已接入服务商与模型凭据池</h2>
            <p>任意候选卡片均可一键「设为主凭据」全局接管，或在下方矩阵中按批改阶段自由混搭不同服务商。</p>
          </div>
        </div>

        <div className="cred-vault-grid">
          {/* 全局主凭据卡片 */}
          <article className={`cred-card is-primary tone-${primaryMeta.tone} ${editingPrimary ? "is-editing" : ""}`}>
            <div className="cred-card-top">
              <div className="cred-card-identity">
                <span className={`cred-avatar tone-${primaryMeta.tone}`}>{primaryMeta.code}</span>
                <div className="cred-card-titles">
                  <div className="cred-card-title-row">
                    <strong>{form.name.trim() || primaryMeta.label}</strong>
                    <span className="cred-role-pill primary">
                      <Star size={11} />
                      全局主凭据
                    </span>
                  </div>
                  <span className="cred-host-line">{primaryMeta.shortHost}</span>
                </div>
              </div>

              <div className="cred-card-actions">
                <button
                  type="button"
                  className="cred-icon-btn"
                  disabled={cardTests.primary?.status === "testing" || !form.baseUrl.trim()}
                  onClick={() => void testPrimaryCard()}
                  title="测试主凭据连通性与响应耗时"
                >
                  {cardTests.primary?.status === "testing" ? (
                    <LoaderCircle className="spin" size={13} />
                  ) : (
                    <Wifi size={13} />
                  )}
                  测速
                </button>
                <button
                  type="button"
                  className={`cred-icon-btn ${editingPrimary ? "active" : ""}`}
                  onClick={() => setEditingPrimary((prev) => !prev)}
                >
                  <KeyRound size={13} />
                  {editingPrimary ? "收起" : "编辑"}
                </button>
              </div>
            </div>

            <div className="cred-card-summary">
              <div className="cred-kv-chip">
                <span>视觉主模型</span>
                <b>{form.visionModel.trim() || "待填写"}</b>
              </div>
              <div className="cred-kv-chip">
                <span>文本主模型</span>
                <b>{form.textModel.trim() || "待填写"}</b>
              </div>
              <div className="cred-kv-chip">
                <span>{isAgyCliBaseUrl(form.baseUrl) ? "常驻池与登录状态" : "密钥状态"}</span>
                <b className={isAgyCliBaseUrl(form.baseUrl) ? agyPresentation.cardKeyClass : (primaryKeyReady ? "key-ok" : "key-empty")}>
                  {isAgyCliBaseUrl(form.baseUrl)
                    ? agyPresentation.shortCardText
                    : primaryKeyUnsaved
                      ? saving ? "正在保存新密钥…" : "新密钥尚未保存"
                      : current?.hasApiKey
                        ? `已加密 ${current.apiKeyMasked}`
                        : "未填写密钥"}
                </b>
              </div>
            </div>

            {cardTests.primary && (
              <div className={`cred-test-pill ${cardTests.primary.status}`}>
                {cardTests.primary.status === "ok" ? (
                  <Check size={13} />
                ) : cardTests.primary.status === "error" ? (
                  <AlertTriangle size={13} />
                ) : (
                  <LoaderCircle className="spin" size={13} />
                )}
                <span>{cardTests.primary.text}</span>
              </div>
            )}

            {editingPrimary && (
              <div className="cred-card-editor">
                <div className="cred-editor-grid">
                  <label>
                    <span>凭据名称</span>
                    <input
                      value={form.name}
                      onChange={(e) => updatePrimaryCredential("name", e.target.value)}
                      onBlur={() => void onFlushSave()}
                      placeholder="如：OpenCode Go / Google Gemini 官方"
                    />
                  </label>
                  <label>
                    <span>接口 Base URL</span>
                    <input
                      value={form.baseUrl}
                      onChange={(e) => updatePrimaryCredential("baseUrl", e.target.value)}
                      onBlur={() => {
                        const normalized = normalizeModelUrlScheme(form.baseUrl);
                        if (normalized !== form.baseUrl) update("baseUrl", normalized);
                        void onFlushSave();
                      }}
                      placeholder="https://api.openai.com/v1"
                    />
                  </label>
                  {isAgyCliBaseUrl(form.baseUrl) ? (
                    <small className="span-2 cred-host-line">{AGY_ACP_PROVIDER_PRESET.keyHint}</small>
                  ) : <label className="span-2">
                    <span>API Key（留空自动保留已存加密密钥）</span>
                    <div className="cred-secret-field">
                      <input
                        type={revealedKeys.has("primary") ? "text" : "password"}
                        value={form.apiKey ?? ""}
                        onFocus={() => onKeyFieldFocus("primary")}
                        onChange={(e) => updatePrimaryCredential("apiKey", e.target.value)}
                        onBlur={() => onKeyFieldBlur("primary")}
                        placeholder={
                          current?.hasApiKey
                            ? `已加密保存 ${current.apiKeyMasked}（不修改请留空）`
                            : "粘贴服务商密钥（如 sk-... / AQ.... / oc_...）"
                        }
                      />
                      {form.apiKey && (
                        <button
                          type="button"
                          className="cred-eye-btn"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => toggleRevealKey("primary")}
                          title={revealedKeys.has("primary") ? "隐藏密钥" : "查看当前输入的密钥"}
                        >
                          {revealedKeys.has("primary") ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      )}
                    </div>
                  </label>}
                  <label>
                    <span>默认视觉模型</span>
                    <input
                      value={form.visionModel}
                      onChange={(e) => updatePrimaryCredential("visionModel", e.target.value)}
                      onBlur={() => void onFlushSave()}
                      placeholder="如：gemini-4-hydrogen"
                    />
                  </label>
                  <label>
                    <div className="cred-label-with-link">
                      <span>默认文本模型</span>
                      {form.visionModel.trim() && form.textModel !== form.visionModel && (
                        <button
                          type="button"
                          onClick={() => updatePrimaryCredential("textModel", form.visionModel, { immediate: true })}
                        >
                          同视觉模型
                        </button>
                      )}
                    </div>
                    <input
                      value={form.textModel}
                      onChange={(e) => updatePrimaryCredential("textModel", e.target.value)}
                      onBlur={() => void onFlushSave()}
                      placeholder="如：deepseek-v4.1-flash"
                    />
                  </label>
                </div>

                {primaryMeta.suggestedModels.length > 0 && (
                  <div className="cred-model-suggestions">
                    <span>快捷填入模型：</span>
                    {primaryMeta.suggestedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          updatePrimaryCredential("visionModel", m, { immediate: true });
                          updatePrimaryCredential("textModel", m, { immediate: true });
                        }}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </article>

          {/* 候选与混搭凭据卡片列表 */}
          {customEndpoints.map((ep, idx) => {
            const meta = inferProviderMeta(ep.baseUrl, ep.name);
            const boundStages = countBoundStages(ep.id);
            const isEditing = editingIds.has(ep.id) || !ep.baseUrl.trim();
            const hasKey = Boolean(ep.apiKey?.trim() || ep.hasApiKey || isAgyCliBaseUrl(ep.baseUrl));
            const epKeyUnsaved = Boolean(
              ep.apiKey?.trim() && ep.apiKey.trim() !== savedPlainKeys.endpoints[ep.id]
            );
            const testInfo = cardTests[ep.id];
            const isActivating = activatingId === ep.id;

            return (
              <article className={`cred-card tone-${meta.tone} ${isEditing ? "is-editing" : ""}`} key={ep.id}>
                <div className="cred-card-top">
                  <div className="cred-card-identity">
                    <span className={`cred-avatar tone-${meta.tone}`}>{meta.code}</span>
                    <div className="cred-card-titles">
                      <div className="cred-card-title-row">
                        <strong>{ep.name.trim() || `候选凭据 ${idx + 1}`}</strong>
                        {boundStages > 0 ? (
                          <span className="cred-role-pill routed">已指派 {boundStages} 个环节</span>
                        ) : (
                          <span className="cred-role-pill standby">候选待命</span>
                        )}
                      </div>
                      <span className="cred-host-line">{meta.shortHost}</span>
                    </div>
                  </div>

                  <div className="cred-card-actions">
                    <button
                      type="button"
                      className="cred-promote-btn"
                      disabled={Boolean(activatingId) || saving}
                      onClick={() => void promoteToPrimary(ep)}
                      title="将该凭据一键切换为全局主凭据，原主凭据自动保留在池中"
                    >
                      {isActivating ? <LoaderCircle className="spin" size={12} /> : <Star size={12} />}
                      设为主凭据
                    </button>
                    <button
                      type="button"
                      className="cred-icon-btn"
                      disabled={testInfo?.status === "testing" || !ep.baseUrl.trim()}
                      onClick={() => void testPoolCard(ep)}
                      title="测试该凭据连通性与延迟"
                    >
                      {testInfo?.status === "testing" ? (
                        <LoaderCircle className="spin" size={13} />
                      ) : (
                        <Wifi size={13} />
                      )}
                      测速
                    </button>
                    <button
                      type="button"
                      className={`cred-icon-btn ${isEditing ? "active" : ""}`}
                      onClick={() => toggleEditCard(ep.id)}
                    >
                      <KeyRound size={13} />
                      {isEditing ? "收起" : "编辑"}
                    </button>
                    <button
                      type="button"
                      className="cred-icon-btn danger"
                      onClick={() => removeEndpoint(ep.id)}
                      title="从凭据池移除，已指派环节自动恢复跟随主凭据"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <div className="cred-card-summary">
                  <div className="cred-kv-chip">
                    <span>渠道默认模型</span>
                    <b>{ep.defaultModel?.trim() || "未指定（跟随主模型）"}</b>
                  </div>
                  <div className="cred-kv-chip">
                    <span>{isAgyCliBaseUrl(ep.baseUrl) ? "常驻池与登录状态" : "密钥状态"}</span>
                    <b className={isAgyCliBaseUrl(ep.baseUrl) ? agyPresentation.cardKeyClass : (hasKey ? "key-ok" : "key-muted")}>
                      {isAgyCliBaseUrl(ep.baseUrl)
                        ? agyPresentation.shortCardText
                        : epKeyUnsaved
                          ? saving ? "正在保存新密钥…" : "新密钥尚未保存"
                          : ep.hasApiKey
                            ? `已加密 ${ep.apiKeyMasked || ""}`
                            : "未填密钥（本地免密可留空）"}
                    </b>
                  </div>
                </div>

                {testInfo && (
                  <div className={`cred-test-pill ${testInfo.status}`}>
                    {testInfo.status === "ok" ? (
                      <Check size={13} />
                    ) : testInfo.status === "error" ? (
                      <AlertTriangle size={13} />
                    ) : (
                      <LoaderCircle className="spin" size={13} />
                    )}
                    <span>{testInfo.text}</span>
                  </div>
                )}

                {isEditing && (
                  <div className="cred-card-editor">
                    <div className="cred-editor-grid">
                      <label>
                        <span>凭据名称</span>
                        <input
                          value={ep.name}
                          maxLength={120}
                          onChange={(e) => patchEndpoint(ep.id, { name: e.target.value })}
                          onBlur={() => void onFlushSave()}
                          placeholder="如：Google Gemini 官方"
                        />
                      </label>
                      <label>
                        <span>渠道默认模型</span>
                        <input
                          value={ep.defaultModel ?? ""}
                          maxLength={200}
                          onChange={(e) => patchEndpoint(ep.id, { defaultModel: e.target.value })}
                          onBlur={() => void onFlushSave()}
                          placeholder="如：gemini-4-hydrogen"
                        />
                      </label>
                      <label className="span-2">
                        <span>接口 Base URL</span>
                        <input
                          value={ep.baseUrl}
                          onChange={(e) => patchEndpoint(ep.id, { baseUrl: e.target.value })}
                          onBlur={() => {
                            const normalized = normalizeModelUrlScheme(ep.baseUrl);
                            if (normalized !== ep.baseUrl) patchEndpoint(ep.id, { baseUrl: normalized });
                            void onFlushSave();
                          }}
                          placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
                        />
                      </label>
                      {isAgyCliBaseUrl(ep.baseUrl) ? (
                        <small className="span-2 cred-host-line">{AGY_ACP_PROVIDER_PRESET.keyHint}</small>
                      ) : <label className="span-2">
                        <span>API Key</span>
                        <div className="cred-secret-field">
                          <input
                            type={revealedKeys.has(ep.id) ? "text" : "password"}
                            value={ep.apiKey ?? ""}
                            onFocus={() => onKeyFieldFocus(ep.id)}
                            onChange={(e) => patchEndpoint(ep.id, { apiKey: e.target.value })}
                            onBlur={() => onKeyFieldBlur(ep.id)}
                            placeholder={
                              ep.hasApiKey
                                ? `已加密保存 ${ep.apiKeyMasked || ""}（留空不覆盖）`
                                : "粘贴该渠道密钥（本地无密网关可留空）"
                            }
                          />
                          {ep.apiKey && (
                            <button
                              type="button"
                              className="cred-eye-btn"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => toggleRevealKey(ep.id)}
                            >
                              {revealedKeys.has(ep.id) ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                          )}
                        </div>
                      </label>}
                    </div>

                    {meta.suggestedModels.length > 0 && (
                      <div className="cred-model-suggestions">
                        <span>快捷填入模型：</span>
                        {meta.suggestedModels.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => patchEndpoint(ep.id, { defaultModel: m }, true)}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {/* 快速补卡引导位 */}
          {customEndpoints.length === 0 && (
            <button
              type="button"
              className="cred-empty-slot"
              onClick={() => setImportOpen(true)}
            >
              <div className="cred-empty-slot-icon">
                <Server size={18} />
              </div>
              <strong>导入或添加第二组模型凭据</strong>
              <span>支持粘贴 Gemini / GPT / DeepSeek 密钥，实现一键切换主凭据或按阶段混搭调用</span>
            </button>
          )}
        </div>
      </section>

      {/* 4. 批改引擎选择与分阶段凭据指派矩阵 */}
      <section className="cred-stage-section" aria-label="批改引擎与分阶段凭据分配">
        <div className="cred-engine-bar">
          <div className="cred-section-head compact">
            <div>
              <span className="cred-eyebrow">引擎与阶段调度</span>
              <h2>批改引擎架构与分阶段凭据指派</h2>
            </div>
          </div>

          <div className="staged-layout-engine-switcher" role="group" aria-label="唯一现役批改引擎">
            <button
              type="button"
              className="selected native"
              onClick={() => update("gradingWorkflowVersion", "nextgen", { immediate: true })}
            >
              <span className="workflow-option-kicker">唯一现役引擎 · 旧链路已退役</span>
              <strong>NextGen 智能分层引擎</strong>
              <small>自动剥离划改作废笔迹 + 清晰卷一步直结 + 公式等价与有效数字校验</small>
            </button>
          </div>

          {isNextGen && (
            <div className={`small-question-blind-switch ${nextgenBlindEnabled ? "enabled" : "disabled"}`} style={{ marginTop: "10px", marginBottom: 0 }}>
              <div className="small-question-blind-switch-info">
                <strong>首轮独立读卷（先屏蔽参考答案）</strong>
                <small>
                  {nextgenBlindEnabled
                    ? "已启用 · 双阶段复核：先屏蔽参考答案清点手写与涂改，再对照细则判分；涂改分歧时拉起高清放大复查。"
                    : "已关闭 · 一轮直评模式：对照题干与评分标准一次完成定位、涂改剥离与判分；仅涂改重叠或字迹难辨的空位拉起局部放大复核。"}
                </small>
              </div>
              <label className="responses-agent-guardrails-toggle" title="切换是否先屏蔽参考答案执行首轮独立读卷">
                <input
                  type="checkbox"
                  checked={nextgenBlindEnabled}
                  onChange={(e) => update("nextgenBlindPerceptionEnabled", e.target.checked, { immediate: true })}
                />
                <span>{nextgenBlindEnabled ? "独立读卷已启用" : "启用首轮独立读卷"}</span>
              </label>
            </div>
          )}

          <details
            className="teacher-process-help cred-flow-disclosure"
            open={flowDemoOpen}
            onToggle={(e) => setFlowDemoOpen(e.currentTarget.open)}
          >
            <summary>
              <span className="cred-flow-summary-lead">
                <Sparkles size={14} />
                <span>查看当前引擎批改流程动态演示</span>
                <span className="cred-flow-summary-pill">动态演示</span>
              </span>
              <ChevronDown size={14} className="cred-flow-summary-chevron" />
            </summary>
            {flowDemoOpen && (
              <div className="cred-flow-disclosure-body">
                {renderFlowDiagram()}
              </div>
            )}
          </details>
        </div>

        <div className="cred-stage-matrix">
          <div className="cred-matrix-head">
            <div>
              <strong>
                <Layers size={14} />
                各业务环节凭据与模型指派
              </strong>
              <span>不单独指定时默认全部走「全局主凭据」；也可为识图、判分、学情分别指派池中不同渠道。</span>
            </div>
            {Object.values(form.modelRoutes ?? {}).some(
              (r) => Boolean(r?.customEndpointId?.trim()) || Boolean(r?.model?.trim())
            ) && (
              <button
                type="button"
                className="cred-reset-routes-btn"
                onClick={() => update("modelRoutes", {}, { immediate: true })}
              >
                <RotateCcw size={12} />
                全部恢复跟随主凭据
              </button>
            )}
          </div>

          <div className="cred-stage-rows">
            {visibleStageKeys.map((routeKey) => {
              const def = ACTIVE_MODEL_ROUTE_DEFINITIONS.find((d) => d.key === routeKey);
              const meta = STAGE_DISPLAY_META[routeKey];
              if (!def || !meta) return null;

              const route = routeValue(routeKey);
              const customId = route.customEndpointId?.trim();
              const matchedCustom = customId
                ? customEndpoints.find((ep) => ep.id === customId)
                : undefined;
              const selectVal = customId ? `custom:${customId}` : "primary";

              const inheritedModelName = matchedCustom
                ? matchedCustom.defaultModel?.trim() ||
                  (def.modality === "vision" ? form.visionModel : form.textModel) ||
                  "未设置"
                : (def.modality === "vision" ? form.visionModel : form.textModel) || "未设置";

              const promptVariants = getBuiltInSystemPromptVariants(routeKey, { blindPerceptionEnabled: nextgenBlindEnabled });
              const selectedVariant = promptVariants[0]!;
              const isReplacing = route.systemPromptMode === "replace";
              const promptEditorVal = isReplacing
                ? route.systemPrompt ?? selectedVariant.prompt
                : route.systemPrompt ?? "";
              const isPromptExpanded = expandedPromptRoute === routeKey;
              const isBypassed = isNextGen && !nextgenBlindEnabled && routeKey === "nextgen_blind_perception";
              const isDirectJudge = isNextGen && !nextgenBlindEnabled && routeKey === "nextgen_rubric_judge";
              const stageTitle = isDirectJudge ? "阶段 1 · 一轮直评与定位" : meta.title;
              const stageSubtitle = isBypassed
                ? "已选择一轮直评模式 · 本步骤自动跳过不调用"
                : isDirectJudge
                  ? "对照题干与评分标准一轮定位、剥离涂改与判分（存疑空位才进入放大复核）"
                  : meta.subtitle;

              return (
                <div
                  className={`cred-stage-row ${customId || route.model.trim() ? "customized" : ""}`}
                  key={routeKey}
                  style={isBypassed ? { opacity: 0.6 } : undefined}
                >
                  <div className="cred-stage-main">
                    <div className="cred-stage-info">
                      <strong>{stageTitle}</strong>
                      <small>{stageSubtitle}</small>
                    </div>

                    <label className="cred-stage-cell">
                      <span>调用凭据</span>
                      <select
                        value={selectVal}
                        title={
                          matchedCustom
                            ? `${matchedCustom.name} (${matchedCustom.baseUrl})`
                            : `${form.name.trim() || primaryMeta.label} (${form.baseUrl})`
                        }
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === "primary") {
                            updateRoute(routeKey, { endpoint: "teacher", customEndpointId: undefined }, true);
                          } else if (v.startsWith("custom:")) {
                            updateRoute(routeKey, {
                              endpoint: "teacher",
                              customEndpointId: v.slice("custom:".length)
                            }, true);
                          }
                        }}
                      >
                        <option value="primary">
                          跟随主凭据（{shortCredentialName(form.name, primaryMeta.label)}）
                        </option>
                        {customEndpoints
                          .filter((ep) => Boolean(ep.baseUrl.trim()) || ep.id === customId)
                          .map((ep, i) => (
                            <option value={`custom:${ep.id}`} key={ep.id}>
                              {shortCredentialName(ep.name, `候选凭据 ${i + 1}`)}
                              {ep.defaultModel?.trim() ? ` · ${ep.defaultModel.trim()}` : ""}
                            </option>
                          ))}
                        {customId && !matchedCustom && (
                          <option value={`custom:${customId}`} disabled>
                            原指派凭据已移除（请重选）
                          </option>
                        )}
                      </select>
                    </label>

                    <label className="cred-stage-cell">
                      <span>模型覆盖（可选）</span>
                      <input
                        value={route.model}
                        onChange={(e) => updateRoute(routeKey, { model: e.target.value })}
                        onBlur={() => void onFlushSave()}
                        placeholder={`默认：${inheritedModelName}`}
                      />
                    </label>

                    <label className="cred-stage-cell narrow">
                      <span>思考强度</span>
                      <select
                        value={normalizeTeacherReasoningEffort(route.reasoningEffort) ?? "inherit"}
                        onChange={(e) =>
                          updateRoute(routeKey, {
                            reasoningEffort:
                              e.target.value === "inherit"
                                ? undefined
                                : (e.target.value as TeacherReasoningEffort)
                          }, true)
                        }
                      >
                        <option value="inherit">
                          跟随默认 · {REASONING_LABELS[teacherDefaultReasoning].replace(/\s*（[^）]+）$/, "")}
                        </option>
                        {TEACHER_REASONING_EFFORTS.map((eff) => (
                          <option value={eff} key={eff}>
                            {REASONING_LABELS[eff]}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="cred-stage-more">
                      <button
                        type="button"
                        className={`cred-more-btn ${isPromptExpanded || route.systemPrompt?.trim() ? "active" : ""}`}
                        onClick={() => setExpandedPromptRoute(isPromptExpanded ? null : routeKey)}
                        title="调整本环节超时、重试或附加提示词"
                      >
                        <SlidersHorizontal size={13} />
                        {isPromptExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      </button>
                    </div>
                  </div>

                  {isPromptExpanded && (
                    <div className="cred-stage-drawer">
                      <div className="cred-stage-limits">
                        <label>
                          <span title="流式请求等待第一段推理或正文的时限。非流式请求按整次计时。">单步等待时限（毫秒）</span>
                          <input
                            type="number"
                            min={1000}
                            max={300000}
                            value={route.timeoutMs ?? ""}
                            placeholder={`继承全局 (${form.timeoutMs})`}
                            onChange={(e) =>
                              updateRoute(routeKey, {
                                timeoutMs: e.target.value.trim() === "" ? undefined : Number(e.target.value)
                              })
                            }
                            onBlur={() => void onFlushSave()}
                          />
                        </label>
                        <label>
                          <span>最大输出 Token</span>
                          <input
                            type="number"
                            min={256}
                            max={65536}
                            value={route.maxOutputTokens ?? ""}
                            placeholder={`继承全局 (${form.maxOutputTokens})`}
                            onChange={(e) =>
                              updateRoute(routeKey, {
                                maxOutputTokens:
                                  e.target.value.trim() === "" ? undefined : Number(e.target.value)
                              })
                            }
                            onBlur={() => void onFlushSave()}
                          />
                        </label>
                        <label>
                          <span>提示词调整方式</span>
                          <select
                            value={route.systemPromptMode ?? "append"}
                            onChange={(e) =>
                              updateRoute(routeKey, {
                                systemPromptMode: e.target.value as ModelSystemPromptMode
                              }, true)
                            }
                          >
                            {MODEL_SYSTEM_PROMPT_MODES.map((m) => (
                              <option value={m} key={m}>
                                {PROMPT_MODE_LABELS[m]}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <label className="cred-stage-prompt-box">
                        <div className="cred-label-with-link">
                          <span>{isReplacing ? "本环节完整提示词" : "本环节补充要求（可选）"}</span>
                          {route.systemPrompt?.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                updateRoute(routeKey, { systemPrompt: undefined, systemPromptMode: undefined }, true)
                              }
                            >
                              恢复内置提示词
                            </button>
                          )}
                        </div>
                        <textarea
                          rows={4}
                          maxLength={MAX_MODEL_SYSTEM_PROMPT_LENGTH}
                          value={promptEditorVal}
                          onChange={(e) => updateRoute(routeKey, { systemPrompt: e.target.value })}
                          onBlur={() => void onFlushSave()}
                          placeholder="留空即使用系统内置提示词"
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}

            <div className="cred-stage-row" aria-disabled="true" style={{ opacity: 0.68, background: "var(--desktop-soft, #f6f8fc)" }}>
              <div className="cred-stage-main">
                <div className="cred-stage-info">
                  <strong>学情 · 动态物理交互图自动生成（未来功能）</strong>
                  <small>后续版本支持按任意物理题自动生成可交互演示与实时遥测仪表盘；当前暂未开放，内置演示题不受影响。</small>
                </div>
                <label className="responses-agent-guardrails-toggle" title="未来功能，当前版本暂不可开启" style={{ cursor: "not-allowed", marginLeft: "auto" }}>
                  <input
                    type="checkbox"
                    checked={false}
                    disabled
                    readOnly
                    aria-label="动态物理交互图自动生成（未来功能，暂不可开启）"
                  />
                  <span>未来功能 · 暂未开放</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 5. 低频运行限额折叠抽屉 */}
      <details className="cred-global-limits-fold">
        <summary>
          <div>
            <ShieldCheck size={15} />
            <strong>全局运行限额与默认推理兜底</strong>
            <span>
              默认思考：{REASONING_LABELS[teacherDefaultReasoning]} · 等待时限 {Math.round(form.timeoutMs / 1000)}s ·
              最大并发 {form.maxConcurrency} · 严格结构化输出已强制锁定
            </span>
          </div>
          <ChevronDown size={14} />
        </summary>
        <div className="cred-global-limits-body">
          <label>
            <span>全局默认思考强度</span>
            <select
              value={teacherDefaultReasoning}
              onChange={(e) =>
                update("teacherReasoningEffort", e.target.value as TeacherReasoningEffort, { immediate: true })
              }
            >
              {TEACHER_REASONING_EFFORTS.map((eff) => (
                <option value={eff} key={eff}>
                  {REASONING_LABELS[eff]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span title="流式请求等待第一段推理或正文的时限。非流式请求按整次计时。">全局等待时限（毫秒）</span>
            <input
              type="number"
              min={1000}
              max={300000}
              value={form.timeoutMs}
              onChange={(e) => update("timeoutMs", Number(e.target.value))}
              onBlur={() => void onFlushSave()}
            />
          </label>
          <label>
            <span>模型调用最大并发</span>
            <input
              type="number"
              min={1}
              max={20}
              value={form.maxConcurrency}
              onChange={(e) => update("maxConcurrency", Number(e.target.value))}
              onBlur={() => void onFlushSave()}
            />
          </label>
          <label>
            <span>最多自动重试次数</span>
            <input
              type="number"
              min={0}
              max={5}
              value={form.maxRetries}
              onChange={(e) => update("maxRetries", Number(e.target.value))}
              onBlur={() => void onFlushSave()}
            />
          </label>
          <label>
            <span>全局最大输出 Token</span>
            <input
              type="number"
              min={256}
              max={65536}
              value={form.maxOutputTokens}
              onChange={(e) => update("maxOutputTokens", Number(e.target.value))}
              onBlur={() => void onFlushSave()}
            />
          </label>
          <label>
            <span>人工复核分值阈值</span>
            <input
              type="number"
              step={0.5}
              min={0.5}
              value={form.unreadableReviewThreshold}
              onChange={(e) => update("unreadableReviewThreshold", Number(e.target.value))}
              onBlur={() => void onFlushSave()}
            />
          </label>
        </div>
      </details>

      {bannerNotice && (
        <div className="cred-autosave-toast-slot">
          <div className={`cred-banner-notice cred-autosave-toast ${bannerNotice.tone}`} role="status">
            {bannerNotice.tone === "ok" ? <Check size={15} /> : <AlertTriangle size={15} />}
            <span>{bannerNotice.text}</span>
          </div>
        </div>
      )}
    </div>
  );
}
