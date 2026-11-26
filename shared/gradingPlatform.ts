import type {
  AdapterSupportTier,
  AnswerSourceContext,
  GradingHistoryRecord,
  HumanReviewRecord,
  SiteSubmissionRecord,
  SourceType
} from "./types.js";

export type PipelineStageId =
  | "input_source"
  | "answer_normalization"
  | "ocr_recognition"
  | "ai_grading"
  | "human_review"
  | "result_output";

export interface PipelineStageDescriptor {
  id: PipelineStageId;
  label: string;
  currentRole: string;
  futureExtensibilityNote: string;
}

export const PIPELINE_ARCHITECTURE_STAGES: readonly PipelineStageDescriptor[] = [
  {
    id: "input_source",
    label: "输入来源",
    currentRole: "智学网阅卷页实时图像提取",
    futureExtensibilityNote: "预留本地单张/批量图片、PDF 拆页及自有题库接入"
  },
  {
    id: "answer_normalization",
    label: "答卷标准化",
    currentRole: "25 MB 上限校验、SHA-256 指纹与轻量图像增强",
    futureExtensibilityNote: "统一转为标准图像与源上下文元数据"
  },
  {
    id: "ocr_recognition",
    label: "OCR / 题目定位",
    currentRole: "大题分块定位（PaddleOCR / 原生视觉）或小题分空切片",
    futureExtensibilityNote: "不依赖特定阅卷网站 DOM 结构"
  },
  {
    id: "ai_grading",
    label: "AI 批改与计分",
    currentRole: "视觉判定 + 后端计分权威重算总分与复核判定",
    futureExtensibilityNote: "同一计分内核服务所有来源适配器"
  },
  {
    id: "human_review",
    label: "人工复核",
    currentRole: "本机查看证据、标记存疑、记录建议修正分与复核意见（不自动回写）",
    futureExtensibilityNote: "自有阅卷系统接入后可在此阶段触发授权回写"
  },
  {
    id: "result_output",
    label: "结果输出",
    currentRole: "自动化阶段向智学网写入总分并提交；复核后由教师在智学网原生网页手动改分",
    futureExtensibilityNote: "预留批量成绩导出与新平台/自有系统结果写回适配器"
  }
] as const;

export interface SourceCapabilities {
  /** 是否能获取真实可靠的学生身份（姓名、学号、班级）。智学网固定为 false。 */
  supportsStudentIdentity: boolean;
  /** 是否可读取网页当前题目标签（如 #currentTopic）。 */
  supportsQuestionLabel: boolean;
  /** 是否可读取网页当前阅卷进度（如 已阅量 X / 任务量 Y）。 */
  supportsBatchProgress: boolean;
  /** 是否支持全自动流水线写分并提交保存。 */
  supportsAutoSubmit: boolean;
  /** 是否支持按小问/评分点分项写回站点。智学网固定为 false（仅总分框）。 */
  supportsSegmentWriteBack: boolean;
  /** 是否支持人工复核后由本系统自动回写站点修改分数。智学网固定为 false。 */
  supportsPostReviewWriteBack: boolean;
  /** 是否支持未批完当前答卷即跳过进入下一份。智学网固定为 false。 */
  supportsSkip: boolean;
  /** 是否支持提交前勾选站点标记（如智学网“优”标记用于后续网内筛选）。 */
  supportsMarkExcellent: boolean;
  /** 是否支持直接访问原始本地文件或 PDF 文档。智学网为 false，未来本地/PDF 来源为 true。 */
  supportsOriginalFileAccess: boolean;
  /** 是否已实现结构化成绩批量导出。当前为 false（未来规划能力）。 */
  supportsStructuredExport: boolean;
}

export interface SourceAdapterDescriptor {
  id: string;
  name: string;
  sourceType: SourceType;
  supportTier: AdapterSupportTier;
  badgeLabel: string;
  summary: string;
  identityBoundaryNote: string;
  postReviewNote: string;
  capabilities: SourceCapabilities;
}

export const ZHIXUE_SOURCE_CAPABILITIES: SourceCapabilities = {
  supportsStudentIdentity: false,
  supportsQuestionLabel: true,
  supportsBatchProgress: true,
  supportsAutoSubmit: true,
  supportsSegmentWriteBack: false,
  supportsPostReviewWriteBack: false,
  supportsSkip: false,
  supportsMarkExcellent: true,
  supportsOriginalFileAccess: false,
  supportsStructuredExport: false
};

const PLANNED_LOCAL_CAPABILITIES: SourceCapabilities = {
  supportsStudentIdentity: false,
  supportsQuestionLabel: true,
  supportsBatchProgress: true,
  supportsAutoSubmit: false,
  supportsSegmentWriteBack: false,
  supportsPostReviewWriteBack: false,
  supportsSkip: true,
  supportsMarkExcellent: false,
  supportsOriginalFileAccess: true,
  supportsStructuredExport: true
};

export const OFFICIAL_SOURCE_ADAPTERS: readonly SourceAdapterDescriptor[] = [
  {
    id: "zhixue-grading",
    name: "智学网个人阅卷",
    sourceType: "web_adapter",
    supportTier: "official",
    badgeLabel: "唯一正式支持",
    summary: "已验证单总分写入、提交前可选“优”标记、保存提交校验、三重防串卷与自动下一份。",
    identityBoundaryNote: "智学网阅卷页面不提供可靠的学生姓名、学号或班级信息，仅可观测题目名称、页内已阅进度（已阅量/任务量）与页面指纹。",
    postReviewNote: "人工复核后的建议修正分数与意见仅保存于本机；不会、也无法自动回写智学网，需教师在智学网原生网页中手动修改。",
    capabilities: ZHIXUE_SOURCE_CAPABILITIES
  }
];

export const EXPERIMENTAL_AND_TEST_ADAPTERS: readonly SourceAdapterDescriptor[] = [
  {
    id: "ruiya-grading",
    name: "睿芽考试服务云（未正式适配）",
    sourceType: "web_adapter",
    supportTier: "experimental_unverified",
    badgeLabel: "未完成正式适配",
    summary: "历史遗留实验代码，未经真实睿芽云环境完整验收，不作为当前正式支持平台。",
    identityBoundaryNote: "未验证站点身份字段可用性。",
    postReviewNote: "不支持复核后自动回写。",
    capabilities: {
      supportsStudentIdentity: false,
      supportsQuestionLabel: true,
      supportsBatchProgress: true,
      supportsAutoSubmit: false,
      supportsSegmentWriteBack: false,
      supportsPostReviewWriteBack: false,
      supportsSkip: false,
      supportsMarkExcellent: false,
      supportsOriginalFileAccess: false,
      supportsStructuredExport: false
    }
  },
  {
    id: "mock-grading",
    name: "本地模拟阅卷测试站",
    sourceType: "web_adapter",
    supportTier: "test_only",
    badgeLabel: "仅测试模拟",
    summary: "仅用于本地离线控件与流水线回归测试，不代表真实考试平台。",
    identityBoundaryNote: "测试页中的模拟编号仅用于开发回归，非真实学生身份。",
    postReviewNote: "仅模拟测试。",
    capabilities: {
      ...ZHIXUE_SOURCE_CAPABILITIES,
      supportsSkip: true
    }
  },
  {
    id: "generic-data-attributes",
    name: "通用网页测试适配器（实验）",
    sourceType: "web_adapter",
    supportTier: "experimental_unverified",
    badgeLabel: "实验性后备",
    summary: "匹配通用 data-grading-* 属性页面，未经真实第三方商业平台验收。",
    identityBoundaryNote: "不假设存在学生身份字段。",
    postReviewNote: "不支持复核后自动回写。",
    capabilities: {
      ...ZHIXUE_SOURCE_CAPABILITIES,
      supportsMarkExcellent: false,
      supportsSkip: true
    }
  }
];

export const PLANNED_FUTURE_SOURCES: readonly SourceAdapterDescriptor[] = [
  {
    id: "local-images",
    name: "本地图片 / 批量导入（规划中）",
    sourceType: "local_images",
    supportTier: "planned",
    badgeLabel: "预留扩展",
    summary: "未来可脱离网页直接导入单张或批量答卷图像并结构化导出。",
    identityBoundaryNote: "仅在教师自行导入名单映射时才存在身份关联。",
    postReviewNote: "本地复核后可直接更新本地成绩单与导出文件。",
    capabilities: PLANNED_LOCAL_CAPABILITIES
  },
  {
    id: "pdf-bundle",
    name: "PDF 试卷与自动拆页（规划中）",
    sourceType: "pdf_bundle",
    supportTier: "planned",
    badgeLabel: "预留扩展",
    summary: "未来支持整套 PDF 试卷拆页、切题定位与批量阅卷。",
    identityBoundaryNote: "待自有考务元数据接入后决定。",
    postReviewNote: "本地复核可直接更新成绩记录并导出。",
    capabilities: PLANNED_LOCAL_CAPABILITIES
  },
  {
    id: "proprietary-exam",
    name: "自有题目与成绩系统（规划中）",
    sourceType: "proprietary_exam",
    supportTier: "planned",
    badgeLabel: "预留扩展",
    summary: "未来接入自有题库、考试批次、学生档案管理与授权原生改分。",
    identityBoundaryNote: "自有考务系统授权接入后，才具备真实学生与考试档案。",
    postReviewNote: "支持复核后原生改分与结果导出。",
    capabilities: {
      ...PLANNED_LOCAL_CAPABILITIES,
      supportsStudentIdentity: true,
      supportsAutoSubmit: true,
      supportsSegmentWriteBack: true,
      supportsPostReviewWriteBack: true
    }
  }
];

const ALL_SOURCE_ADAPTERS: readonly SourceAdapterDescriptor[] = [
  ...OFFICIAL_SOURCE_ADAPTERS,
  ...EXPERIMENTAL_AND_TEST_ADAPTERS,
  ...PLANNED_FUTURE_SOURCES
];

export function getSourceAdapterDescriptor(adapterId?: string): SourceAdapterDescriptor {
  const normalized = adapterId?.trim() || "zhixue-grading";
  return ALL_SOURCE_ADAPTERS.find((item) => item.id === normalized) ?? OFFICIAL_SOURCE_ADAPTERS[0]!;
}

export function isOfficialAdapter(adapterId?: string): boolean {
  return getSourceAdapterDescriptor(adapterId).supportTier === "official";
}

export function inferSourceContextFromRecord(record: Pick<GradingHistoryRecord, "sourceContext" | "result" | "answerImage">): AnswerSourceContext {
  if (record.sourceContext) return record.sourceContext;
  const studentId = record.result.studentId || "";
  if (/zhixue:/i.test(studentId)) {
    const pageKey = studentId.replace(/^网页答卷\s*/i, "").trim();
    return {
      sourceType: "web_adapter",
      adapterId: "zhixue-grading",
      adapterName: "智学网个人阅卷",
      supportTier: "official",
      isSimulated: false,
      pageKey
    };
  }
  const isSimulatedStudentId =
    /^(?:sim[-_:]|mock[-_:]|模拟测试|模拟阅卷|本地模拟)/i.test(studentId.trim())
    || /(?:^|[\s:/_-])mock(?:[\s:/_-]|$)|模拟测试卷|模拟阅卷页|模拟考场测试/i.test(studentId);
  const isSimulatedFileName =
    /(?:^|[\\/\s._-])mock(?:[\\/\s._-]|$)|mock-grading/i.test(record.result.fileName || "");
  if (isSimulatedStudentId || isSimulatedFileName) {
    return {
      sourceType: "web_adapter",
      adapterId: "mock-grading",
      adapterName: "本地模拟测试页",
      supportTier: "test_only",
      isSimulated: true,
      pageKey: studentId
    };
  }
  const localDescriptor = getSourceAdapterDescriptor("local-images");
  return {
    sourceType: "local_images",
    adapterId: "local-images",
    adapterName: "本机导入答卷",
    supportTier: localDescriptor.supportTier,
    isSimulated: false,
    pageKey: studentId || record.answerImage?.fileName
  };
}

export function getEffectiveSiteSubmission(record: Pick<GradingHistoryRecord, "siteSubmission">): SiteSubmissionRecord {
  return record.siteSubmission ?? { status: "not_submitted" };
}

export function getEffectiveHumanReview(record: Pick<GradingHistoryRecord, "humanReview">): HumanReviewRecord {
  return record.humanReview ?? { status: "unreviewed" };
}

export function isRecordPendingHumanReview(record: Pick<GradingHistoryRecord, "result" | "humanReview">): boolean {
  if (record.result.status === "failed") {
    return false;
  }
  const review = getEffectiveHumanReview(record);
  if (review.status === "confirmed_ai" || review.status === "manual_site_edit_confirmed") {
    return false;
  }
  if (review.status === "suggested_change") {
    return true;
  }
  return record.result.status === "needs_review" || (record.result.reviewReasons?.length ?? 0) > 0;
}

export function formatRecordTaskLabel(record: Pick<GradingHistoryRecord, "id" | "sourceContext" | "result" | "answerImage">, sequenceIndex?: number): {
  title: string;
  clue: string;
  isSimulated: boolean;
} {
  const source = inferSourceContextFromRecord(record);
  const shaFromName = /^([0-9a-f]{8,})/i.exec(record.answerImage?.fileName || "")?.[1];
  const hashPrefix = shaFromName ? `图像 #${shaFromName.slice(0, 8)}` : `记录 ${record.id.slice(0, 8)}`;
  const rawPageKey = source.pageKey && !source.pageKey.startsWith("zhixue:")
    ? source.pageKey
    : source.pageKey || (record.result.studentId?.replace(/^网页答卷\s*/i, "").trim() ?? "");
  const progressClue = typeof source.markingProgressCompleted === "number" && typeof source.markingProgressTotal === "number"
    ? `阅卷进度 ${source.markingProgressCompleted}/${source.markingProgressTotal}`
    : undefined;
  const questionClue = source.questionLabel || undefined;
  const clueParts = [
    questionClue,
    progressClue,
    rawPageKey ? `页面指纹 ${rawPageKey}` : hashPrefix
  ].filter(Boolean);

  if (source.isSimulated) {
    return {
      title: sequenceIndex !== undefined ? `模拟测试卷 #${sequenceIndex}` : `模拟测试卷（${rawPageKey || hashPrefix}）`,
      clue: clueParts.join(" · "),
      isSimulated: true
    };
  }

  if (source.adapterId === "zhixue-grading") {
    return {
      title: sequenceIndex !== undefined ? `智学网答卷 #${sequenceIndex}` : `智学网答卷 · ${rawPageKey || hashPrefix}`,
      clue: clueParts.join(" · "),
      isSimulated: false
    };
  }

  return {
    title: sequenceIndex !== undefined ? `答卷任务 #${sequenceIndex}` : (record.result.fileName || hashPrefix),
    clue: clueParts.join(" · "),
    isSimulated: false
  };
}
