import { useEffect, useState } from "react";
import { ChevronDown, KeyRound, Plus, Server, ShieldCheck, Trash2 } from "lucide-react";
import { ACTIVE_MODEL_ROUTE_DEFINITIONS } from "../shared/modelRouting";
import { getBuiltInSystemPrompt, getBuiltInSystemPromptVariants } from "../shared/modelPrompts";
import {
  DEFAULT_RESPONSES_AGENT_MAX_OUTPUT_TOKENS,
  DEFAULT_RESPONSES_AGENT_MAX_REGIONS,
  DEFAULT_RESPONSES_AGENT_REASONING_EFFORT,
  DEFAULT_RESPONSES_AGENT_MAX_TOOL_ROUNDS,
  DEFAULT_RESPONSES_AGENT_TIMEOUT_MS,
  MAX_MODEL_SYSTEM_PROMPT_LENGTH,
  MODEL_SYSTEM_PROMPT_MODES,
  TEACHER_REASONING_EFFORTS
} from "../shared/types";
import { AGY_ACP_PROVIDER_PRESET } from "./credentialImportParser";
import type {
  ModelConfigInput,
  ModelRouteConfig,
  ModelRouteKey,
  ModelSystemPromptMode,
  NamedModelEndpointInput,
  PublicNamedModelEndpoint,
  ResponsesAgentConfigInput,
  TeacherReasoningEffort
} from "../shared/types";

type SettingsVariant = "web" | "desktop";
type UpdateModelConfig = <K extends keyof ModelConfigInput>(key: K, value: ModelConfigInput[K]) => void;
type FormCustomEndpoint = NamedModelEndpointInput & Partial<Pick<PublicNamedModelEndpoint, "apiKeyMasked" | "hasApiKey">>;
/**
 * The guardrail flag is optional here so this settings panel stays compatible
 * with configs written by older clients while the shared contract rolls out.
 * The server normalizes it to true when it is absent.
 */
type ResponsesAgentFormConfig = ResponsesAgentConfigInput & { backendGuardrailsEnabled?: boolean };

const reasoningLabels: Record<TeacherReasoningEffort, string> = {
  low: "低（low）",
  medium: "中（medium）",
  high: "高（high）"
};

const endpointLabels: Record<ModelRouteConfig["endpoint"], string> = {
  teacher: "教师 API",
  review: "审验 API"
};

const systemPromptModeLabels: Record<ModelSystemPromptMode, string> = {
  append: "追加到内置提示词（推荐）",
  replace: "替换内置提示词（高风险）"
};

const MODEL_ROUTE_GROUPS: ReadonlyArray<{
  key: string;
  label: string;
  description: string;
  routeKeys: readonly ModelRouteKey[];
}> = [
  {
    key: "rubric",
    label: "评分标准结构化与校准",
    description: "生成和完善当前题目的评分标准与采分细则",
    routeKeys: ["rubric_structure_vision", "rubric_structure_text", "rubric_refinement"]
  },
  {
    key: "post-grading-analytics",
    label: "学情讲评与逐卷聚类（一键端到端流水线）",
    description: "批改完成后按环节指定不同渠道与模型：先逐卷标注并归纳典型错因聚类，再生成卷面证据讲评与当堂微练",
    routeKeys: ["history_answer_annotation", "history_annotation_synthesis", "cohort_learning_analytics"]
  },
  {
    key: "nextgen",
    label: "新一代零先验分层引擎（大题 / 小题统一底座）",
    description: "首轮无参考答案卷面墨迹识别 → 高清局部特写 → 教师模型细则判分 → 按教师模型报告的风险复查",
    routeKeys: ["nextgen_blind_perception", "nextgen_rubric_judge", "nextgen_conflict_arbiter"]
  },
  {
    key: "large-question",
    label: "大题批改（稳定分阶段）",
    description: "首轮判定后，按需进入视觉复核和评分点审验",
    routeKeys: ["large_question_answer_triage", "large_question_visual_review", "large_question_point_review"]
  },
  {
    key: "small-question",
    label: "小题批改（切片双路核验）",
    description: "原生分空定位后，独立双路并发核验，初检分歧按需深度复查",
    routeKeys: [
      "small_question_blank_layout",
      "small_question_blind_transcription",
      "small_question_skeptic_assessment",
      "small_question_escalated_review"
    ]
  }
];

const routeTriggerLabels: Partial<Record<ModelRouteKey, string>> = {
  rubric_structure_vision: "有题目或参考答案图片时",
  rubric_structure_text: "题目和参考答案均为文字时",
  rubric_refinement: "教师提交完善或样卷校准时",
  history_answer_annotation: "一键讲评阶段 1 · 增量逐卷标注（空白卷本地自动跳过）",
  history_annotation_synthesis: "一键讲评阶段 2 · 全班典型错因聚类与跨问追踪",
  cohort_learning_analytics: "一键讲评阶段 3 · 输出卷面证据讲评、板书对照与微练",
  nextgen_blind_perception: "第一阶段必经 · 无参考答案墨迹清点 · 默认低思考",
  nextgen_rubric_judge: "第二阶段判分 · 高清特写与细则核对 · 默认低思考",
  nextgen_conflict_arbiter: "涂改重叠或字形存疑时按需启动 · 默认高思考",
  large_question_layout_detection: "选用模型原生定位时，第一阶段必经",
  large_question_answer_triage: "稳定大题批改首轮，必经",
  large_question_visual_review: "首轮判错、判空或不确定时，按需",
  large_question_point_review: "首轮未满分且已动笔的小问，按需",
  small_question_blank_layout: "小题整卷初检与定位，第一阶段必经",
  small_question_blind_transcription: "存疑小空独立转录（不知参考答案），按需",
  small_question_skeptic_assessment: "存疑小空对照参考答案核查，按需",
  small_question_escalated_review: "双路核验存在分歧时深度复查，按需"
};

function routeFallback(_form: ModelConfigInput, key: ModelRouteKey): ModelRouteConfig {
  const definition = ACTIVE_MODEL_ROUTE_DEFINITIONS.find((item) => item.key === key);
  return {
    endpoint: definition?.endpoint ?? "teacher",
    model: ""
  };
}

function routeValue(form: ModelConfigInput, key: ModelRouteKey): ModelRouteConfig {
  const configured = form.modelRoutes?.[key];
  if (configured) {
    return {
      ...configured,
      model: configured.model ?? ""
    };
  }
  return routeFallback(form, key);
}

function defaultReasoning(form: ModelConfigInput, endpoint: ModelRouteConfig["endpoint"]): TeacherReasoningEffort {
  const configured = endpoint === "review" ? form.reviewReasoningEffort : form.teacherReasoningEffort;
  return configured ?? "low";
}

function modelPlaceholder(modelField: "visionModel" | "textModel" | "reviewModel", form: ModelConfigInput): string {
  const inherited = form[modelField]?.trim();
  const name = inherited ? `当前：${inherited}` : "未配置";
  if (modelField === "reviewModel") return `留空继承默认审验模型（${name}）`;
  if (modelField === "textModel") return `留空继承默认文本模型（${name}）`;
  return `留空继承默认视觉模型（${name}）`;
}

function createAgentDefaults(form: ModelConfigInput): ResponsesAgentFormConfig {
  return {
    baseUrl: form.baseUrl || "https://api.openai.com/v1",
    apiKey: "",
    model: form.visionModel || "",
    reasoningEffort: DEFAULT_RESPONSES_AGENT_REASONING_EFFORT,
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
}

function agentValue(form: ModelConfigInput): ResponsesAgentFormConfig {
  return { ...createAgentDefaults(form), ...(form.responsesAgent ?? {}) };
}

function StaticAgentContract({ variant }: { variant: SettingsVariant }) {
  return <div className={`responses-agent-contract ${variant === "desktop" ? "desktop-responses-agent-contract" : ""}`}>
    <div className="responses-agent-contract-heading"><strong>本链路固定安全边界</strong><span>不可由页面关闭</span></div>
    <div className="responses-agent-contract-list">
      <span><b>Responses API</b> 强制传输，失败不会回退到 Chat Completions</span>
      <span><b>store:false</b>，完整回放记录只保存在本机</span>
      <span><b>严格 JSON Schema</b>，模型只能请求只读局部图工具</span>
      <span><b>无 PaddleOCR</b>，整页视觉判断后按需局部放大</span>
      <span><b>所有模型输入图片 WebP q90</b>，原图仍保留用于审计</span>
    </div>
  </div>;
}

export function ResponsesAgentSettings({ form, update, variant }: { form: ModelConfigInput; update: UpdateModelConfig; variant: SettingsVariant }) {
  const agent = agentValue(form);
  const setAgent = (patch: Partial<ResponsesAgentFormConfig>) => {
    const nextAgent: ResponsesAgentFormConfig = { ...agent, ...patch };
    update("responsesAgent", nextAgent);
  };
  const backendGuardrailsEnabled = agent.backendGuardrailsEnabled !== false;
  const fieldClass = variant === "desktop" ? "desktop-form-grid" : "model-route-fields responses-agent-form-grid";
  return <div className={`responses-agent-settings ${variant === "desktop" ? "desktop-responses-agent-settings" : ""}`}>
    <div className="responses-agent-heading">
      <div><span>新链路专用配置</span><strong>Responses Agent · 单主教师模型</strong><small>大题首轮由同一个教师 Agent 看整页、按需读取局部图并继续判断；本轮不启用多子 Agent。</small></div>
      <span className="responses-agent-badge">实验链路</span>
    </div>
    <StaticAgentContract variant={variant} />
    <div className={fieldClass}>
      <label className="wide"><span>Responses API Base URL</span><input value={agent.baseUrl} onChange={(event) => setAgent({ baseUrl: event.target.value })} placeholder="https://api.openai.com/v1" /></label>
      <label className="wide"><span>独立 Responses API Key</span><input type="password" value={agent.apiKey ?? ""} onChange={(event) => setAgent({ apiKey: event.target.value })} placeholder="填写 Agent 专用密钥；留空保留已保存密钥" /></label>
      <label><span>Agent 模型</span><input value={agent.model} onChange={(event) => setAgent({ model: event.target.value })} placeholder="支持视觉和 Responses API 的模型" /></label>
      <label><span>推理强度</span><select value={agent.reasoningEffort ?? "low"} onChange={(event) => setAgent({ reasoningEffort: event.target.value as ResponsesAgentConfigInput["reasoningEffort"] })}>
        {TEACHER_REASONING_EFFORTS.map((effort) => <option value={effort} key={effort}>{effort}</option>)}
      </select></label>
      <label><span title="等待第一段推理、正文或工具调用参数的时限。">首段等待时限（毫秒）</span><input type="number" min={1000} max={300000} value={agent.timeoutMs} onChange={(event) => setAgent({ timeoutMs: Number(event.target.value) })} /></label>
      <label><span>最大输出 Token</span><input type="number" min={256} max={65536} value={agent.maxOutputTokens} onChange={(event) => setAgent({ maxOutputTokens: Number(event.target.value) })} /></label>
    </div>
    <div className="responses-agent-budget">
      <div className="responses-agent-budget-heading"><div><strong>自主局部复核额度</strong><small>模型可自主决定是否放大；达到上限后仍不清晰就返回 uncertain / needs_review。</small></div><span>后端同时强制校验</span></div>
      <div className={fieldClass}>
        <label><span>最多工具轮数</span><input type="number" min={0} max={3} value={agent.maxToolRounds} onChange={(event) => setAgent({ maxToolRounds: Number(event.target.value) })} /><small>允许 0–3，系统上限 3 轮</small></label>
        <label><span>最多局部区域</span><input type="number" min={0} max={6} value={agent.maxRegions} onChange={(event) => setAgent({ maxRegions: Number(event.target.value) })} /><small>允许 0–6，重复区域自动去重</small></label>
      </div>
    </div>
    <div className={`responses-agent-guardrails ${backendGuardrailsEnabled ? "enabled" : "disabled"}`}>
      <div className="responses-agent-guardrails-copy"><strong>后端高风险兜底</strong><small>{backendGuardrailsEnabled ? "已开启：模型先自主判断，后端再对语义高风险结果强制升级，并按设置触发独立审验。" : "已关闭：保留模型自主判断，不再对 incorrect / missing 等语义风险额外强制升级或触发独立审验。"}</small></div>
      <label className="responses-agent-guardrails-toggle"><input aria-label="启用后端高风险兜底" type="checkbox" checked={backendGuardrailsEnabled} onChange={(event) => setAgent({ backendGuardrailsEnabled: event.target.checked })} /><span>{backendGuardrailsEnabled ? "已启用" : "已关闭"}</span></label>
      <small className="responses-agent-guardrails-invariant">无论开关状态，来源与坐标证据、区域合法性、防串卷、后端重算计分，以及写分/提交安全校验都不可关闭。</small>
    </div>
    <div className="responses-agent-tools"><strong>只读工具（固定）</strong><span><code>inspect_page_tiles</code> 按网格查看局部</span><span><code>inspect_page_region</code> 按归一化矩形查看局部</span><small>工具不能修改分数、写网页或提交；每轮可批量请求，所有区域和结果进入审计。</small></div>
    <details className="responses-agent-verifier-settings" open={agent.independentVerifierEnabled}>
      <summary><span><strong>独立高风险审验模型（可选）</strong><small>{agent.independentVerifierEnabled ? (backendGuardrailsEnabled ? "已启用：后端识别到语义高风险时使用全新上下文独立复核" : "已配置但暂不触发：后端高风险兜底已关闭") : "未启用：冲突保留 needs_review，不追加模型调用"}</small></span><input aria-label="启用独立高风险审验模型" type="checkbox" checked={agent.independentVerifierEnabled} onChange={(event) => setAgent({ independentVerifierEnabled: event.target.checked })} /></summary>
      {agent.independentVerifierEnabled && <div className={fieldClass}>
        <label className="wide"><span>独立审验 Responses Base URL</span><input value={agent.verifierBaseUrl ?? ""} onChange={(event) => setAgent({ verifierBaseUrl: event.target.value })} placeholder="留空则使用 Agent Base URL" /></label>
        <label className="wide"><span>独立审验 API Key</span><input type="password" value={agent.verifierApiKey ?? ""} onChange={(event) => setAgent({ verifierApiKey: event.target.value })} placeholder="填写独立审验密钥；留空保留已保存密钥" /></label>
        <label><span>独立审验模型</span><input value={agent.verifierModel ?? ""} onChange={(event) => setAgent({ verifierModel: event.target.value })} placeholder="留空则使用 Agent 模型" /></label>
        <label><span>独立审验推理强度</span><select value={agent.verifierReasoningEffort ?? "low"} onChange={(event) => setAgent({ verifierReasoningEffort: event.target.value as ResponsesAgentConfigInput["verifierReasoningEffort"] })}>
          {TEACHER_REASONING_EFFORTS.map((effort) => <option value={effort} key={effort}>{effort}</option>)}
        </select></label>
        <small className="responses-agent-verifier-note">独立审验只能提出 agree / conflict / uncertain，不会直接改变教师模型分数；冲突仍由后端计分和人工复核规则处理。</small>
      </div>}
    </details>
  </div>;
}

export function AgentRoutePromptSettings({ form, update }: { form: ModelConfigInput; update: UpdateModelConfig }) {
  const routeKey: ModelRouteKey = "large_question_responses_agent";
  const route = routeValue(form, routeKey);
  const promptVariants = getBuiltInSystemPromptVariants(routeKey);
  const [promptVariantKey, setPromptVariantKey] = useState(promptVariants[0]?.key ?? "default");
  const selectedPrompt = promptVariants.find((item) => item.key === promptVariantKey) ?? promptVariants[0] ?? { key: "default", label: "当前步骤", prompt: getBuiltInSystemPrompt(routeKey) };
  const isReplacingPrompt = route.systemPromptMode === "replace";
  const promptEditorValue = isReplacingPrompt ? route.systemPrompt ?? selectedPrompt.prompt : route.systemPrompt ?? "";
  const updateRoute = (patch: Partial<ModelRouteConfig>) => update("modelRoutes", { ...(form.modelRoutes ?? {}), [routeKey]: { ...route, ...patch } });
  return <article className="model-route-card responses-agent-prompt-card">
    <div className="model-route-card-heading"><div><span className="model-route-step-label">实际 Responses 步骤</span><strong>大题 Responses Agent 主教师</strong><small>这是新链路实际使用的 System Prompt；连接地址和模型由上方 Agent 专用配置负责。</small></div><div className="model-route-card-meta"><span>大题 Agent 首轮及工具续接</span><code>{routeKey}</code></div></div>
    <div className="responses-agent-prompt-baseline"><div><strong>内置 Prompt 基线</strong><span>{selectedPrompt.label} · 系统始终保留严格 JSON Schema、证据和安全约束</span></div><pre>{selectedPrompt.prompt}</pre></div>
    <details className="model-route-advanced" open><summary><span>调整本步骤 System Prompt</span><small>{route.systemPrompt?.trim() ? (isReplacingPrompt ? "已替换基线" : "已追加指令") : "使用内置基线"}</small></summary><div className="model-route-fields model-route-advanced-fields"><label><span>调整方式</span><select value={route.systemPromptMode ?? "append"} onChange={(event) => updateRoute({ systemPromptMode: event.target.value as ModelSystemPromptMode })}>{MODEL_SYSTEM_PROMPT_MODES.map((mode) => <option value={mode} key={mode}>{systemPromptModeLabels[mode]}</option>)}</select></label>{promptVariants.length > 1 && <label><span>内置版本</span><select value={selectedPrompt.key} onChange={(event) => setPromptVariantKey(event.target.value)}>{promptVariants.map((item) => <option value={item.key} key={item.key}>{item.label}</option>)}</select></label>}<label className="model-route-system-prompt-field"><div className="model-route-system-prompt-heading"><span>{isReplacingPrompt ? "替换后的完整 System Prompt" : "追加指令"}</span><button type="button" className="model-route-reset-prompt" disabled={!route.systemPrompt?.trim()} onClick={() => updateRoute({ systemPrompt: undefined, systemPromptMode: undefined })}>恢复内置基线</button></div><textarea value={promptEditorValue} maxLength={MAX_MODEL_SYSTEM_PROMPT_LENGTH} rows={7} onChange={(event) => updateRoute({ systemPrompt: event.target.value })} placeholder={isReplacingPrompt ? "内置基线会显示在这里，可直接修改" : "不追加时留空"} /><small>{isReplacingPrompt ? "高风险：保存的内容将替换完整内置 Prompt；系统仍会追加 LaTeX 安全协议。" : "推荐追加模式：只保存补充要求，实际调用会自动拼接在内置 Prompt 后。"}</small></label></div></details>
  </article>;
}

export function StablePaddleOcrSettings({ form, update }: { form: ModelConfigInput; update: UpdateModelConfig }) {
  return <details className="model-ocr-settings">
    <summary className="model-ocr-settings-summary">
      <div><strong>卷面识别服务（PaddleOCR）</strong><small>{form.paddleOcr?.model?.trim() || "PaddleOCR-VL-1.6"} · 稳定大题/小题链路的整页分块和 bbox 定位</small></div>
      <span>稳定链路专用</span>
    </summary>
    <div className="model-ocr-settings-body">
      <small className="model-ocr-settings-note">Responses Agent 模式完全不读取这里的 PaddleOCR 配置；访问 Token 继续只由后端读取环境变量或 .data/paddleocr.token。</small>
      <div className="model-route-fields model-ocr-fields">
        <label className="model-route-model-field model-ocr-url-field"><span>任务 API 地址</span><input value={form.paddleOcr?.jobUrl ?? ""} onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), jobUrl: event.target.value })} placeholder="https://paddleocr.aistudio-app.com/api/v2/ocr/jobs" /></label>
        <label><span>OCR 模型</span><input value={form.paddleOcr?.model ?? ""} onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), model: event.target.value })} placeholder="PaddleOCR-VL-1.6" /></label>
        <label><span>轮询间隔（毫秒）</span><input type="number" min={0} max={60000} value={form.paddleOcr?.pollIntervalMs ?? ""} placeholder="5000" onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), pollIntervalMs: event.target.value.trim() === "" ? undefined : Number(event.target.value) })} /></label>
        <label><span>OCR 超时（毫秒）</span><input type="number" min={1000} max={1800000} value={form.paddleOcr?.timeoutMs ?? ""} placeholder="600000" onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), timeoutMs: event.target.value.trim() === "" ? undefined : Number(event.target.value) })} /></label>
      </div>
      <div className="model-ocr-toggles">
        <label><input type="checkbox" checked={form.paddleOcr?.useDocOrientationClassify === true} onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), useDocOrientationClassify: event.target.checked })} /><span>文档方向分类</span></label>
        <label><input type="checkbox" checked={form.paddleOcr?.useDocUnwarping === true} onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), useDocUnwarping: event.target.checked })} /><span>文档去畸变</span></label>
        <label><input type="checkbox" checked={form.paddleOcr?.useChartRecognition === true} onChange={(event) => update("paddleOcr", { ...(form.paddleOcr ?? {}), useChartRecognition: event.target.checked })} /><span>图表识别</span></label>
      </div>
    </div>
  </details>;
}

export function StagedLayoutEngineSettings({ form, update }: { form: ModelConfigInput; update: UpdateModelConfig }) {
  const engine = form.stagedLayoutEngine ?? "paddleocr";
  const isModelNative = engine === "model_native";
  return <div className="staged-layout-engine-card">
    <div className="staged-layout-engine-header">
      <div className="staged-layout-engine-title">
        <strong>大题分块与作答定位引擎</strong>
        <small>选择大题第一阶段是调用 PaddleOCR 服务提取版面与文本，还是直接由多模态大模型视觉定位作答区域</small>
      </div>
    </div>
    <div className="staged-layout-engine-switcher" role="radiogroup" aria-label="大题分块定位引擎">
      <button
        type="button"
        role="radio"
        aria-checked={!isModelNative}
        className={!isModelNative ? "selected" : ""}
        onClick={() => update("stagedLayoutEngine", "paddleocr")}
      >
        <span className="workflow-option-kicker">成熟稳定</span>
        <strong>PaddleOCR 独立服务</strong>
        <small>调用 PaddleOCR 识别全页文字与 bbox，生成分块；需配置下方 PaddleOCR 服务与密钥</small>
        <em>{!isModelNative ? "当前选用" : "点击切换"}</em>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={isModelNative}
        className={isModelNative ? "selected native" : "native"}
        onClick={() => update("stagedLayoutEngine", "model_native")}
      >
        <span className="workflow-option-kicker">免外部服务</span>
        <strong>大模型原生定位（免 PaddleOCR）</strong>
        <small>由多模态大模型视觉分析版面与作答区域并定位 bbox；完全绕过 PaddleOCR 服务与 Token</small>
        <em>{isModelNative ? "当前选用" : "点击切换"}</em>
      </button>
    </div>
    {isModelNative ? (
      <div className="staged-layout-native-callout">
        <div className="staged-layout-native-copy">
          <strong>已选用模型原生视觉分块定位</strong>
          <span>大题第一阶段将直接由多模态大模型识别作答区域与边界框，并自动生成首轮定位索引图，完全绕过 PaddleOCR 服务与 Token。在下方“大题批改（稳定分阶段）”路由列表中，可为“大题模型原生视觉分块”单独指定使用的模型、推理强度及 System Prompt。</span>
        </div>
        <details className="staged-layout-paddleocr-fallback">
          <summary>小题仍需 PaddleOCR 时点此展开配置</summary>
          <div className="staged-layout-paddleocr-fallback-body">
            <StablePaddleOcrSettings form={form} update={update} />
          </div>
        </details>
      </div>
    ) : (
      <StablePaddleOcrSettings form={form} update={update} />
    )}
  </div>;
}

function generateCustomEndpointId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ep-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `ep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function CustomEndpointPoolCard({
  form,
  update,
  variant
}: {
  form: ModelConfigInput;
  update: UpdateModelConfig;
  variant: SettingsVariant;
}) {
  const endpoints = (form.customEndpoints ?? []) as FormCustomEndpoint[];
  const canAddMore = endpoints.length < 20;

  const countBoundRoutes = (endpointId: string): number => {
    const routes = form.modelRoutes ?? {};
    let count = 0;
    for (const definition of ACTIVE_MODEL_ROUTE_DEFINITIONS) {
      if (routes[definition.key]?.customEndpointId?.trim() === endpointId) {
        count += 1;
      }
    }
    return count;
  };

  const addEndpoint = () => {
    if (!canAddMore) return;
    const next: FormCustomEndpoint[] = [
      ...endpoints,
      {
        id: generateCustomEndpointId(),
        name: "",
        baseUrl: "",
        apiKey: ""
      }
    ];
    update("customEndpoints", next);
  };

  const addAgyCliEndpoint = () => {
    if (!canAddMore) return;
    const next: FormCustomEndpoint[] = [
      ...endpoints,
      {
        id: generateCustomEndpointId(),
        name: AGY_ACP_PROVIDER_PRESET.name,
        baseUrl: AGY_ACP_PROVIDER_PRESET.baseUrl,
        defaultModel: AGY_ACP_PROVIDER_PRESET.defaultModel,
        apiKey: ""
      }
    ];
    update("customEndpoints", next);
  };

  const patchEndpoint = (id: string, patch: Partial<FormCustomEndpoint>) => {
    const next = endpoints.map((ep) => (ep.id === id ? { ...ep, ...patch } : ep));
    update("customEndpoints", next);
  };

  const removeEndpoint = (id: string) => {
    const nextEndpoints = endpoints.filter((ep) => ep.id !== id);
    update("customEndpoints", nextEndpoints);

    if (form.modelRoutes) {
      let changed = false;
      const nextRoutes = { ...form.modelRoutes };
      for (const [routeKey, route] of Object.entries(nextRoutes) as Array<[ModelRouteKey, ModelRouteConfig | undefined]>) {
        if (route?.customEndpointId?.trim() === id) {
          nextRoutes[routeKey] = {
            ...route,
            endpoint: "teacher",
            customEndpointId: undefined
          };
          changed = true;
        }
      }
      if (changed) {
        update("modelRoutes", nextRoutes);
      }
    }
  };

  const fieldGridClass = variant === "desktop" ? "desktop-form-grid" : "model-route-fields model-route-basic-fields";

  return (
    <div className="staged-layout-engine-card" style={{ margin: variant === "desktop" ? "0" : "14px 0" }}>
      <div
        className="staged-layout-engine-header"
        style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap" }}
      >
        <div className="staged-layout-engine-title">
          <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <Server size={15} />
            扩展 API 渠道池（多模型服务商混搭）
          </strong>
          <small>
            可添加多家兼容服务商（如 Google Gemini 官方、DeepSeek 官方、本地代理），在下方步骤路由中按环节自由指派最擅长的模型渠道
          </small>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", flexShrink: 0 }}>
          <button
            type="button"
            className={variant === "desktop" ? "desktop-secondary-action" : "model-route-reset-prompt"}
            style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
            disabled={!canAddMore}
            onClick={addAgyCliEndpoint}
          >
            <Plus size={14} />
            添加{AGY_ACP_PROVIDER_PRESET.name}
          </button>
          <button
            type="button"
            className={variant === "desktop" ? "desktop-secondary-action" : "model-route-reset-prompt"}
            style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
            disabled={!canAddMore}
            onClick={addEndpoint}
          >
            <Plus size={14} />
            添加 API 渠道
          </button>
        </div>
      </div>

      {endpoints.length === 0 ? (
        <div
          style={{
            marginTop: "10px",
            padding: "10px 12px",
            borderRadius: "8px",
            border: "1px dashed #cbd5e1",
            background: "#f8fafc",
            color: "#475569",
            fontSize: "12px",
            lineHeight: 1.55
          }}
        >
          当前未添加扩展 API 渠道，所有步骤默认走上方「教师 API」或「审验 API」。如需跨服务商混搭（例如卷面识别走 Google Gemini 官方、学情教研走 DeepSeek），请点击右上角「添加 API 渠道」。
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "12px" }}>
          {endpoints.map((ep, index) => {
            const boundCount = countBoundRoutes(ep.id);
            const keyPlaceholder = ep.hasApiKey
              ? (ep.apiKeyMasked ? `已保存密钥 ${ep.apiKeyMasked}（留空不覆盖）` : "已保存密钥（留空不覆盖）")
              : "输入该渠道 API Key（本地无密代理可留空）";
            return (
              <article
                className="model-route-card"
                key={ep.id}
                style={{ padding: "12px", background: "#ffffff" }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "8px",
                    marginBottom: "8px"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "12px" }}>
                      {ep.name.trim() || `扩展渠道 ${index + 1}`}
                    </strong>
                    <span
                      style={{
                        padding: "1px 7px",
                        borderRadius: "999px",
                        fontSize: "11px",
                        background: boundCount > 0 ? "#ecfdf5" : "#f1f5f9",
                        color: boundCount > 0 ? "#047857" : "#64748b",
                        border: `1px solid ${boundCount > 0 ? "#a7f3d0" : "#e2e8f0"}`
                      }}
                    >
                      {boundCount > 0 ? `已绑定 ${boundCount} 个步骤` : "暂未绑定步骤"}
                    </span>
                    {ep.hasApiKey && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "3px",
                          fontSize: "11px",
                          color: "#0f766e"
                        }}
                      >
                        <KeyRound size={11} />
                        密钥已加密保存
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="model-route-reset-prompt"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      padding: "2px 8px",
                      fontSize: "11px",
                      height: "auto",
                      color: "#b91c1c"
                    }}
                    title="删除该扩展 API 渠道，并将已绑定步骤恢复为教师 API"
                    onClick={() => removeEndpoint(ep.id)}
                  >
                    <Trash2 size={12} />
                    删除渠道
                  </button>
                </div>

                <div className={fieldGridClass} style={{ marginTop: "4px" }}>
                  <label>
                    <span>渠道名称</span>
                    <input
                      value={ep.name}
                      maxLength={120}
                      onChange={(event) => patchEndpoint(ep.id, { name: event.target.value })}
                      placeholder="如：Google Gemini 官方 / 本地代理"
                    />
                  </label>
                  <label>
                    <span>Base URL</span>
                    <input
                      value={ep.baseUrl}
                      onChange={(event) => patchEndpoint(ep.id, { baseUrl: event.target.value })}
                      placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
                    />
                  </label>
                  <label className="wide" style={{ gridColumn: "1 / -1" }}>
                    <span>API Key</span>
                    <input
                      type="password"
                      value={ep.apiKey ?? ""}
                      onChange={(event) => patchEndpoint(ep.id, { apiKey: event.target.value })}
                      placeholder={keyPlaceholder}
                    />
                  </label>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StableRouteGroups({ form, update, includeLargeQuestion }: { form: ModelConfigInput; update: UpdateModelConfig; includeLargeQuestion: boolean }) {
  const [promptPreviewKeys, setPromptPreviewKeys] = useState<Partial<Record<ModelRouteKey, string>>>({});
  const updateRoute = (key: ModelRouteKey, patch: Partial<ModelRouteConfig>) => update("modelRoutes", { ...(form.modelRoutes ?? {}), [key]: { ...routeValue(form, key), ...patch } });
  const setNumber = (key: ModelRouteKey, field: "timeoutMs" | "maxRetries" | "maxOutputTokens", value: string) => updateRoute(key, { [field]: value.trim() === "" ? undefined : Number(value) });
  const isModelNative = form.stagedLayoutEngine === "model_native";
  const isNextGen = form.gradingWorkflowVersion === "nextgen";
  const nextgenBlindEnabled = form.nextgenBlindPerceptionEnabled !== false;
  const blindReviewEnabled = form.smallQuestionBlindReviewEnabled !== false;
  const customEndpoints = (form.customEndpoints ?? []) as FormCustomEndpoint[];

  const resolveChannelDisplayName = (route: ModelRouteConfig): string => {
    const customId = route.customEndpointId?.trim();
    if (!customId) return endpointLabels[route.endpoint];
    const matched = customEndpoints.find((ep) => ep.id === customId);
    if (!matched) return "扩展渠道（已失效）";
    return matched.name.trim() ? `扩展渠道 · ${matched.name.trim()}` : "扩展渠道 · 未命名";
  };

  const groups = MODEL_ROUTE_GROUPS.filter((group) => {
    if (group.key === "rubric" || group.key === "post-grading-analytics") return true;
    if (isNextGen) return group.key === "nextgen";
    if (group.key === "nextgen") return false;
    return includeLargeQuestion || group.key !== "large-question";
  }).map((group) => {
    if (group.key !== "large-question") return group;
    const routeKeys: readonly ModelRouteKey[] = isModelNative
      ? ["large_question_layout_detection", "large_question_answer_triage", "large_question_visual_review", "large_question_point_review"]
      : ["large_question_answer_triage", "large_question_visual_review", "large_question_point_review"];
    return {
      ...group,
      routeKeys,
      description: isModelNative
        ? "模型原生分块后，进入首轮答案判定、按需视觉复核和评分点审验"
        : "首轮判定后，按需进入视觉复核和评分点审验"
    };
  });
  return <div className="model-route-groups">
    {groups.map((group) => {
      const definitions = group.routeKeys.map((key) => ACTIVE_MODEL_ROUTE_DEFINITIONS.find((definition) => definition.key === key)).filter((definition): definition is typeof ACTIVE_MODEL_ROUTE_DEFINITIONS[number] => Boolean(definition));
      return <div className="model-route-group" key={group.key}>
        <div className="model-route-group-heading">
          <div>
            <span>{group.label}</span>
            <strong>{group.description}</strong>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <small>{definitions.length} 条业务路由</small>
            {definitions.some((d) => {
              const r = routeValue(form, d.key);
              return r.model.trim() !== "" || Boolean(r.customEndpointId?.trim());
            }) && (
              <button
                type="button"
                className="model-route-reset-prompt"
                style={{ padding: "2px 8px", fontSize: "11px", height: "auto" }}
                title="将本组所有步骤清空，恢复继承默认渠道与主模型"
                onClick={() => {
                  const nextRoutes = { ...(form.modelRoutes ?? {}) };
                  for (const d of definitions) {
                    nextRoutes[d.key] = { ...routeValue(form, d.key), endpoint: d.endpoint, customEndpointId: undefined, model: "" };
                  }
                  update("modelRoutes", nextRoutes);
                }}
              >
                恢复继承主模型
              </button>
            )}
          </div>
        </div>
        {group.key === "post-grading-analytics" && (
          <div className="small-question-blind-switch disabled" aria-disabled="true">
            <div className="small-question-blind-switch-info">
              <strong>动态物理交互图自动生成（未来功能）</strong>
              <small>
                后续版本将支持根据任意题目自动生成可交互的物理过程演示与实时参数仪表盘；当前版本暂未开放开启，已内置物理演示模型的考题仍可正常使用。
              </small>
            </div>
            <label className="responses-agent-guardrails-toggle" title="未来功能，当前版本暂不可开启" style={{ opacity: 0.65, cursor: "not-allowed" }}>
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
        )}
        {group.key === "nextgen" && (
          <div className={`small-question-blind-switch ${nextgenBlindEnabled ? "enabled" : "disabled"}`}>
            <div className="small-question-blind-switch-info">
              <strong>NextGen 首轮零先验盲审（Stage 1 可选开关）</strong>
              <small>
                {nextgenBlindEnabled
                  ? "已启用（标准双阶段）：第一轮隔离参考答案识别卷面墨迹与涂改，再入阶段 2 双视野细则判分，争议项进 Stage 3 仲裁。"
                  : "已关闭（高效一轮直评）：首轮直接提供评分标准与学生原卷一轮完成定位、涂改剥离与判分，仅单空置信度 < 0.85 或存疑时拉起 Stage 3 微距复审。"}
              </small>
            </div>
            <label className="responses-agent-guardrails-toggle" title="切换 NextGen 是否启用首轮零先验独立盲审">
              <input
                type="checkbox"
                checked={nextgenBlindEnabled}
                onChange={(event) => update("nextgenBlindPerceptionEnabled", event.target.checked)}
              />
              <span>{nextgenBlindEnabled ? "盲审已启用" : "已切一轮直评"}</span>
            </label>
          </div>
        )}
        {group.key === "small-question" && (
          <div className={`small-question-blind-switch ${blindReviewEnabled ? "enabled" : "disabled"}`}>
            <div className="small-question-blind-switch-info">
              <strong>盲审与深度终审机制</strong>
              <small>
                {blindReviewEnabled
                  ? "已启用：存疑小空切片同时发起盲审 A（不知参考答案）与挑刺 B（对照参考答案）双路核验；产生分歧或疑点时调起深度终审 C（标准高可靠方案）。"
                  : "已关闭：存疑小空切片仅调用挑刺审查 B，并直接采信 B 的判定结论，彻底绕过盲审 A 与深度终审 C（极速放行方案）。"}
              </small>
            </div>
            <label className="responses-agent-guardrails-toggle" title="切换是否使用盲审双路与深度终审">
              <input
                type="checkbox"
                checked={blindReviewEnabled}
                onChange={(event) => update("smallQuestionBlindReviewEnabled", event.target.checked)}
              />
              <span>{blindReviewEnabled ? "盲审已启用" : "已绕过 A/C"}</span>
            </label>
          </div>
        )}
        <div className="model-route-list">
          {definitions.map((definition) => {
            const isSmallBypassed = group.key === "small-question" && !blindReviewEnabled && (definition.key === "small_question_blind_transcription" || definition.key === "small_question_escalated_review");
            const isNextGenBlindBypassed = group.key === "nextgen" && !nextgenBlindEnabled && definition.key === "nextgen_blind_perception";
            const isBypassed = isSmallBypassed || isNextGenBlindBypassed;
            const isDirectSingle = group.key === "small-question" && !blindReviewEnabled && definition.key === "small_question_skeptic_assessment";
            const isNextGenDirectJudge = group.key === "nextgen" && !nextgenBlindEnabled && definition.key === "nextgen_rubric_judge";
            const triggerLabel = isNextGenBlindBypassed
              ? "盲审已关闭，由一轮直评直接处理"
              : isBypassed
                ? "盲审已关闭，直接绕过不调用"
                : isNextGenDirectJudge
                  ? "一轮直评：仅低置信度 < 0.85 时拉起 Stage 3"
                  : isDirectSingle
                    ? "存疑切片挑刺审查，直接采信结案"
                    : (routeTriggerLabels[definition.key] ?? "按当前流程调用");
            const route = routeValue(form, definition.key);
            const customId = route.customEndpointId?.trim();
            const hasMatchingCustom = customId ? customEndpoints.some((ep) => ep.id === customId) : false;
            const channelSelectValue = customId ? `custom:${customId}` : `builtin:${route.endpoint}`;
            const inheritedReasoning = defaultReasoning(form, customId ? "teacher" : route.endpoint);
            const effectiveReasoning = route.reasoningEffort ?? inheritedReasoning;
            const promptVariants = getBuiltInSystemPromptVariants(definition.key, { blindPerceptionEnabled: nextgenBlindEnabled });
            const selectedPromptVariant = promptVariants.find((item) => item.key === promptPreviewKeys[definition.key]) ?? promptVariants[0]!;
            const isReplacingPrompt = route.systemPromptMode === "replace";
            const promptEditorValue = isReplacingPrompt ? route.systemPrompt ?? selectedPromptVariant.prompt : route.systemPrompt ?? "";
            const handleChannelChange = (rawValue: string) => {
              if (rawValue === "builtin:review") {
                updateRoute(definition.key, { endpoint: "review", customEndpointId: undefined });
                return;
              }
              if (rawValue === "builtin:teacher") {
                updateRoute(definition.key, { endpoint: "teacher", customEndpointId: undefined });
                return;
              }
              if (rawValue.startsWith("custom:")) {
                const targetId = rawValue.slice("custom:".length);
                updateRoute(definition.key, { endpoint: "teacher", customEndpointId: targetId });
              }
            };
            return <article className={`model-route-card ${isBypassed ? "model-route-card-bypassed" : ""}`} key={definition.key}>
              <div className="model-route-card-heading">
                <div>
                  <span className="model-route-step-label">实际步骤</span>
                  <strong>{definition.label}</strong>
                  <small>{definition.description}</small>
                </div>
                <div className="model-route-card-meta">
                  <span>{triggerLabel}</span>
                </div>
              </div>
              {isBypassed && (
                <div className="model-route-bypassed-banner">
                  <span>
                    {isNextGenBlindBypassed
                      ? "此步骤已在上方 NextGen 开关中关闭（切换为一轮直评模式），流水线运行时将跳过独立盲审。"
                      : "此步骤已在上方小题双路设置中关闭，流水线运行时不会调用此模型。"}
                  </span>
                </div>
              )}
              <div className="model-route-fields model-route-basic-fields">
                <label>
                  <span>调用接口 / 渠道</span>
                  <select value={channelSelectValue} onChange={(event) => handleChannelChange(event.target.value)}>
                    <option value="builtin:teacher">{endpointLabels.teacher}</option>
                    <option value="builtin:review">{endpointLabels.review}</option>
                    {customEndpoints.map((ep, idx) => (
                      <option value={`custom:${ep.id}`} key={ep.id}>
                        {ep.name.trim() ? `扩展渠道 · ${ep.name.trim()}` : `扩展渠道 ${idx + 1}（未命名）`}
                      </option>
                    ))}
                    {customId && !hasMatchingCustom && (
                      <option value={`custom:${customId}`} disabled>
                        已删除渠道（请重新选择）
                      </option>
                    )}
                  </select>
                </label>
                <label><span>本步骤推理强度</span><select value={route.reasoningEffort ?? "inherit"} onChange={(event) => updateRoute(definition.key, { reasoningEffort: event.target.value === "inherit" ? undefined : event.target.value as ModelRouteConfig["reasoningEffort"] })}><option value="inherit">跟随默认（{reasoningLabels[inheritedReasoning]}）</option>{TEACHER_REASONING_EFFORTS.map((effort) => <option value={effort} key={effort}>{reasoningLabels[effort]}</option>)}</select><small className="model-route-effective-note">当前生效：{reasoningLabels[effectiveReasoning]}</small></label>
                <label className="model-route-model-field" style={{ gridColumn: "1 / -1" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>本步骤使用模型</span>
                    {route.model.trim() !== "" && (
                      <button
                        type="button"
                        className="model-route-reset-prompt"
                        style={{ padding: "1px 6px", fontSize: "11px", height: "auto" }}
                        title="清空此项以继承主模型"
                        onClick={() => updateRoute(definition.key, { model: "" })}
                      >
                        清空继承
                      </button>
                    )}
                  </div>
                  <input
                    value={route.model}
                    onChange={(event) => updateRoute(definition.key, { model: event.target.value })}
                    placeholder={customId ? "输入该渠道提供的模型标识（留空继承主模型名）" : modelPlaceholder(definition.modelField, form)}
                  />
                </label>
              </div>
              <details className="model-route-advanced"><summary><span>System Prompt 与超时重试参数</span><small>{resolveChannelDisplayName(route)} · {route.systemPrompt?.trim() ? (route.systemPromptMode === "replace" ? "已替换提示词" : "已追加提示词") : "使用内置提示词"}</small></summary><div className="model-route-fields model-route-advanced-fields"><label><span>超时（毫秒）</span><input type="number" min={1000} max={300000} value={route.timeoutMs ?? ""} placeholder="继承全局" onChange={(event) => setNumber(definition.key, "timeoutMs", event.target.value)} /></label><label><span>最大输出 Token</span><input type="number" min={256} max={65536} value={route.maxOutputTokens ?? ""} placeholder="继承全局" onChange={(event) => setNumber(definition.key, "maxOutputTokens", event.target.value)} /></label><label><span>本链路重试上限</span><input type="number" min={0} max={5} value={route.maxRetries ?? ""} placeholder="不超过全局" onChange={(event) => setNumber(definition.key, "maxRetries", event.target.value)} /></label><label><span>System Prompt 调整方式</span><select value={route.systemPromptMode ?? "append"} onChange={(event) => updateRoute(definition.key, { systemPromptMode: event.target.value as ModelSystemPromptMode })}>{MODEL_SYSTEM_PROMPT_MODES.map((mode) => <option value={mode} key={mode}>{systemPromptModeLabels[mode]}</option>)}</select></label>{promptVariants.length > 1 && <label className="model-route-prompt-variant-field"><span>替换模式内置版本</span><select value={selectedPromptVariant.key} onChange={(event) => setPromptPreviewKeys((current) => ({ ...current, [definition.key]: event.target.value }))}>{promptVariants.map((item) => <option value={item.key} key={item.key}>{item.label}</option>)}</select></label>}<label className="model-route-system-prompt-field"><div className="model-route-system-prompt-heading"><span>{isReplacingPrompt ? "本步骤完整 System Prompt（可直接编辑）" : "本步骤追加指令"}</span><button type="button" className="model-route-reset-prompt" disabled={!route.systemPrompt?.trim()} onClick={() => updateRoute(definition.key, { systemPrompt: undefined, systemPromptMode: undefined })}>恢复内置提示词</button></div><textarea value={promptEditorValue} maxLength={MAX_MODEL_SYSTEM_PROMPT_LENGTH} rows={6} onChange={(event) => updateRoute(definition.key, { systemPrompt: event.target.value })} placeholder={isReplacingPrompt ? "当前内置提示词会显示在这里，可直接修改" : "不追加时留空"} /><small>{isReplacingPrompt ? "替换模式下这里直接显示并保存完整提示词；恢复内置提示词会清除本步骤覆盖。" : "追加模式只保存你补充的内容；需要查看或编辑完整内置提示词时切换为替换模式。"} LaTeX 安全协议仍由系统追加。</small></label></div></details>
            </article>;
          })}
        </div>
      </div>;
    })}
  </div>;
}

export function ModelRoutingSettings({ form, update, variant }: { form: ModelConfigInput; update: UpdateModelConfig; variant: SettingsVariant }) {
  useEffect(() => {
    if (form.largeQuestionWorkflow !== "staged") {
      update("largeQuestionWorkflow", "staged");
    }
    if (form.stagedLayoutEngine !== "model_native") {
      update("stagedLayoutEngine", "model_native");
    }
  }, [form.largeQuestionWorkflow, form.stagedLayoutEngine, update]);

  const sectionClass = variant === "desktop" ? "desktop-section model-routing-section desktop-model-routing-section" : "settings-section model-routing-section";
  const headingClass = variant === "desktop" ? "desktop-section-heading" : "section-heading";
  const isNextGen = form.gradingWorkflowVersion === "nextgen";
  const customEndpointCount = form.customEndpoints?.length ?? 0;

  return <section className={`${sectionClass} stable-staged-mode`}>
    {variant !== "desktop" && (
      <>
        <div className={headingClass}>
          <div>
            <h2>批改引擎与步骤路由</h2>
            <p>可在传统稳定分阶段引擎与新一代零先验分层引擎之间切换，总分始终由本地权威计分引擎重算。</p>
          </div>
        </div>

        <div className="staged-layout-engine-card" style={{ margin: "14px 0" }}>
          <div className="staged-layout-engine-header">
            <div className="staged-layout-engine-title">
              <strong>批改引擎选择（大题与小题同步生效）</strong>
              <small>零先验分层引擎首轮隔离参考答案识别笔迹并自动剥离划改作废项，清晰全对小题支持一步快速满分</small>
            </div>
          </div>
          <div className="staged-layout-engine-switcher" role="radiogroup" aria-label="批改引擎选择">
            <button
              type="button"
              role="radio"
              aria-checked={!isNextGen}
              className={!isNextGen ? "selected" : ""}
              onClick={() => update("gradingWorkflowVersion", "stable")}
            >
              <span className="workflow-option-kicker">经典基线</span>
              <strong>稳定分阶段引擎</strong>
              <small>传统大题分阶段核验与小题双路并发核查</small>
              <em>{!isNextGen ? "当前选用" : "点击切换"}</em>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isNextGen}
              className={isNextGen ? "selected native" : "native"}
              onClick={() => update("gradingWorkflowVersion", "nextgen")}
            >
              <span className="workflow-option-kicker">新一代推荐</span>
              <strong>NextGen 零先验分层引擎</strong>
              <small>无先验墨迹分层识别 → 超清局部特写 → 教师模型判分及按需复查</small>
              <em>{isNextGen ? "当前选用" : "点击切换"}</em>
            </button>
          </div>
        </div>
      </>
    )}

    <div className="model-route-policy" style={{ margin: variant === "desktop" ? "0 0 14px" : "14px 0", display: "flex", gap: "10px", alignItems: "flex-start" }}>
      <ShieldCheck size={18} style={{ color: "var(--desktop-green)", flexShrink: 0, marginTop: "2px" }} />
      <div>
        <strong>{isNextGen ? "当前生效引擎：NextGen v2.0 零先验墨迹分层引擎" : "当前生效引擎：稳定分阶段视觉批改引擎"}</strong>
        <span>
          {isNextGen
            ? "首轮独立识别有效作答与划改笔迹，再由教师模型对照超清局部特写和评分标准判分。教师模型报告判分不确定或卷面风险时，才进行局部复查。"
            : "大题由多模态视觉定位作答区域，首轮核对最终答案后按需局部复核与过程评分；小题由整卷定位结合局部高清切片进行独立双路核查。最终总分一律由本地计分引擎重算。"}
        </span>
      </div>
    </div>

    {variant !== "desktop" && <CustomEndpointPoolCard form={form} update={update} variant={variant} />}

    {variant === "desktop" ? (
      <StableRouteGroups form={form} update={update} includeLargeQuestion={true} />
    ) : (
      <details className="desktop-model-settings-details desktop-model-substeps-details" open={customEndpointCount > 0 ? true : undefined}>
        <summary>
          <div>
            <strong>各业务步骤单独模型与渠道设置（可选微调）</strong>
            <span>
              {customEndpointCount > 0
                ? `已配置 ${customEndpointCount} 个扩展 API 渠道 · 可在下方各步骤「调用接口 / 渠道」中按环节指派不同服务商与模型`
                : "默认已折叠 · 评分标准、大题与小题各步骤均自动继承上方主视觉/文本模型，无需单独配置"}
            </span>
          </div>
          <ChevronDown size={15} />
        </summary>
        <div className="desktop-model-settings-content" style={{ padding: "14px" }}>
          <StableRouteGroups form={form} update={update} includeLargeQuestion={true} />
        </div>
      </details>
    )}

    <details className="model-route-compatibility" style={{ marginTop: "14px" }}>
      <summary>本地调试与实验性历史链路说明</summary>
      <small>
        实测效果不佳的 Responses Agent 链路与 PaddleOCR 独立服务已从主界面废除；其完整源代码已在工程中保留，以便未来本地调试与实验。
      </small>
    </details>
  </section>;
}
