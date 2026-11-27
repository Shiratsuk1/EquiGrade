import type {
  ModelConfigInput,
  ModelRouteConfig,
  ModelRouteEndpoint,
  ModelRouteKey
} from "./types.js";

export interface ModelRouteDefinition {
  key: ModelRouteKey;
  label: string;
  description: string;
  endpoint: ModelRouteEndpoint;
  modelField: "visionModel" | "textModel" | "reviewModel";
  modality: "vision" | "text";
  active: boolean;
}

/**
 * The list is shared by the UI and the server so a selectable route always
 * corresponds to a real call-site key. Legacy routes remain defined for
 * migration/audit, but are not shown in the normal settings page.
 */
export const MODEL_ROUTE_DEFINITIONS: readonly ModelRouteDefinition[] = [
  {
    key: "rubric_structure_vision",
    label: "评分标准结构化（含图片）",
    description: "读取题目图片和参考答案图片并生成评分标准",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: true
  },
  {
    key: "rubric_structure_text",
    label: "评分标准结构化（纯文字）",
    description: "没有题目图片时使用题目和参考答案文字",
    endpoint: "teacher",
    modelField: "textModel",
    modality: "text",
    active: true
  },
  {
    key: "rubric_refinement",
    label: "评分标准完善",
    description: "根据教师补充要求修改评分标准草稿",
    endpoint: "teacher",
    modelField: "textModel",
    modality: "text",
    active: true
  },
  {
    key: "cohort_learning_analytics",
    label: "讲评教案与靶向微练生成",
    description: "综合锁定全班统计与错因聚类，生成卷面证据讲评、板书对照与当堂 5 分钟变式微练",
    endpoint: "teacher",
    modelField: "textModel",
    modality: "text",
    active: true
  },
  {
    key: "history_answer_annotation",
    label: "逐卷作答标注",
    description: "逐份读取已批答卷有效笔迹，定位成立步骤、首次偏离与卷面行号；空白卷自动本地跳过",
    endpoint: "teacher",
    modelField: "textModel",
    modality: "text",
    active: true
  },
  {
    key: "history_annotation_synthesis",
    label: "全题典型错因聚类",
    description: "通读全班逐卷标注，按物理机理归组典型错误、识别跨问传导并挑选代表原卷切片",
    endpoint: "teacher",
    modelField: "textModel",
    modality: "text",
    active: true
  },
  {
    key: "nextgen_blind_perception",
    label: "NextGen 阶段1 · 零先验空间墨迹分层盲读",
    description: "物理隔离参考答案与题干数值，逐区域清点有效/划除墨迹并执行 Tree-CoT 公式结构拆槽",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: true
  },
  {
    key: "nextgen_rubric_judge",
    label: "NextGen 阶段2 · 双视野准则判分与符号审验",
    description: "结合全局带框锚点图、Lanczos3 高清切片、盲读清单与本地符号等价预检完成准则判分",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: true
  },
  {
    key: "nextgen_conflict_arbiter",
    label: "NextGen 阶段3 · 反洗白与深度冲突仲裁",
    description: "仅在盲读与判分发生先验冲突、涂改复活争议或关键候选分歧时按需启动高思考预算裁决",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: true
  },
  {
    key: "large_question_answer_triage",
    label: "大题首轮最终答案判定（已废弃）",
    description: "已废弃的旧版稳定大题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "large_question_layout_detection",
    label: "大题模型原生视觉分块（已废弃）",
    description: "已废弃的旧版稳定大题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "large_question_responses_agent",
    label: "大题 Responses Agent 主教师（已废弃）",
    description: "已废弃的旧版 Responses Agent 链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "large_question_visual_review",
    label: "大题最终答案局部复核（已废弃）",
    description: "已废弃的旧版稳定大题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "review",
    modelField: "reviewModel",
    modality: "vision",
    active: false
  },
  {
    key: "large_question_point_review",
    label: "大题评分点审验（已废弃）",
    description: "已废弃的旧版稳定大题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "review",
    modelField: "reviewModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_blank_layout",
    label: "小题整卷初检与定位（已废弃）",
    description: "已废弃的旧版双路小题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_blind_transcription",
    label: "小题切片盲审转录（已废弃）",
    description: "已废弃的旧版双路小题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_skeptic_assessment",
    label: "小题切片挑刺审查（已废弃）",
    description: "已废弃的旧版双路小题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_escalated_review",
    label: "小题切片深度终审（已废弃）",
    description: "已废弃的旧版双路小题链路路由，禁止调用与进一步改动，仅保留用于历史日志兼容",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_reconstruction",
    label: "小题卷面作答还原（旧版）",
    description: "旧版小题兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_grading_vision",
    label: "小题评分（旧版含图）",
    description: "旧版小题兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "small_question_grading_text",
    label: "小题评分（旧版纯文字）",
    description: "旧版小题兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "textModel",
    modality: "text",
    active: false
  },
  {
    key: "legacy_direct_visual_grading",
    label: "旧版整题视觉直批",
    description: "旧版兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "legacy_evidence_extraction",
    label: "旧版卷面证据提取",
    description: "旧版兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "legacy_final_answer",
    label: "旧版最终答案判定",
    description: "旧版兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "legacy_process_review",
    label: "旧版过程评分审验",
    description: "旧版兼容实现，不在新版设置页显示",
    endpoint: "teacher",
    modelField: "visionModel",
    modality: "vision",
    active: false
  },
  {
    key: "legacy_unreadable_review",
    label: "旧版无法辨认局部复核",
    description: "旧版兼容实现，不在新版设置页显示",
    endpoint: "review",
    modelField: "reviewModel",
    modality: "vision",
    active: false
  },
  {
    key: "legacy_numeric_review",
    label: "旧版数值答案复核",
    description: "旧版兼容实现，不在新版设置页显示",
    endpoint: "review",
    modelField: "reviewModel",
    modality: "vision",
    active: false
  }
] as const;

export const ACTIVE_MODEL_ROUTE_DEFINITIONS = MODEL_ROUTE_DEFINITIONS.filter((item) => item.active);

/**
 * Apply an optional per-route prompt adjustment while preserving the built-in
 * prompt by default. Appending is the safe default because it keeps the
 * workflow's role, evidence and output constraints intact.
 */
export function applyModelRouteSystemPrompt(
  defaultPrompt: string,
  route: Pick<ModelRouteConfig, "systemPrompt" | "systemPromptMode"> | undefined
): string {
  const customPrompt = route?.systemPrompt?.trim();
  if (!customPrompt) return defaultPrompt;
  if (route?.systemPromptMode === "replace") return customPrompt;
  const suffix = `\n\n【教师模型设置·本步骤追加指令】\n${customPrompt}`;
  if (defaultPrompt.endsWith(suffix)) return defaultPrompt;
  return `${defaultPrompt}${suffix}`;
}

export function createDefaultModelRoutes(input: Pick<ModelConfigInput, "visionModel" | "textModel" | "reviewModel" | "teacherReasoningEffort" | "reviewReasoningEffort">): Record<ModelRouteKey, ModelRouteConfig> {
  return Object.fromEntries(MODEL_ROUTE_DEFINITIONS.map((definition) => {
    const model = input[definition.modelField]?.trim() ?? "";
    return [definition.key, {
      endpoint: definition.endpoint,
      model
    } satisfies ModelRouteConfig];
  })) as Record<ModelRouteKey, ModelRouteConfig>;
}

export function mergeModelRoutes(
  input: Pick<ModelConfigInput, "visionModel" | "textModel" | "reviewModel" | "teacherReasoningEffort" | "reviewReasoningEffort"> & { modelRoutes?: Partial<Record<ModelRouteKey, ModelRouteConfig>> }
): Record<ModelRouteKey, ModelRouteConfig> {
  const defaults = createDefaultModelRoutes(input);
  for (const definition of MODEL_ROUTE_DEFINITIONS) {
    const configured = input.modelRoutes?.[definition.key];
    if (!configured) continue;
    defaults[definition.key] = {
      ...defaults[definition.key],
      ...configured,
      // An empty per-route field means "inherit the legacy/global default".
      // This also keeps a deliberately unconfigured review route serializable;
      // the resolver will mark it for review only if that route is needed.
      model: configured.model.trim() || defaults[definition.key].model
    };
  }
  return defaults;
}
