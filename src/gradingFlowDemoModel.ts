import type { ModelConfigInput } from "../shared/types";

export type GradingFlowEngineMode =
  | "nextgen_direct"
  | "nextgen_blind"
  | "stable_staged"
  | "responses_agent";

export type GradingFlowQuestionType = "small" | "large";

export type GradingFlowScenarioId = "escalation" | "fast_pass";

export type GradingFlowStageStatus = "active" | "done" | "pending" | "skipped";

export type GradingFlowStageIcon = "scan" | "crop" | "loupe" | "shield";

export interface GradingFlowStageSpec {
  index: number;
  code: "01" | "02" | "03" | "04";
  title: string;
  tag: string;
  caption: string;
  icon: GradingFlowStageIcon;
}

export interface GradingFlowScenarioSpec {
  id: GradingFlowScenarioId;
  label: string;
  shortLabel: string;
  modelCallsLabel: string;
  zoomedSlotsLabel: string;
  totalScoreLabel: string;
  skipStageIndices: readonly number[];
  slot2HasAlteration: boolean;
  slot3Answered?: boolean;
  slot3AnswerText?: string;
  isFastPass?: boolean;
  bypassBannerText?: string;
  bypassBannerTone?: "emerald" | "cobalt";
  slot1ScoreLabel?: string;
  slot2ScoreLabel?: string;
  slot3ScoreLabel?: string;
}

export interface GradingFlowPreset {
  mode: GradingFlowEngineMode;
  questionType: GradingFlowQuestionType;
  badge: string;
  title: string;
  accent: "emerald" | "cobalt" | "slate" | "indigo";
  sheetBannerTag: string;
  stage1FooterNote: string;
  stage2CropButtonLabel: string;
  stage3InspectorTitle: string;
  stage3InspectorBadge: string;
  stage3VerdictChips: readonly [string, string, string];
  fastPassSealTitle: string;
  fastPassSealSub: string;
  stages: readonly [
    GradingFlowStageSpec,
    GradingFlowStageSpec,
    GradingFlowStageSpec,
    GradingFlowStageSpec
  ];
  scenarios: Record<GradingFlowScenarioId, GradingFlowScenarioSpec>;
}

export function resolveGradingFlowEngineMode(input: {
  gradingWorkflowVersion?: ModelConfigInput["gradingWorkflowVersion"];
  nextgenBlindPerceptionEnabled?: ModelConfigInput["nextgenBlindPerceptionEnabled"];
  workflow?: ModelConfigInput["largeQuestionWorkflow"];
}): GradingFlowEngineMode {
  if (input.gradingWorkflowVersion === "nextgen") {
    return input.nextgenBlindPerceptionEnabled === false ? "nextgen_direct" : "nextgen_blind";
  }
  if (input.workflow === "responses_agent") {
    return "responses_agent";
  }
  return "stable_staged";
}

export function getDefaultQuestionTypeForMode(mode: GradingFlowEngineMode): GradingFlowQuestionType {
  return mode === "responses_agent" ? "large" : "small";
}

const SMALL_PRESETS: Record<GradingFlowEngineMode, GradingFlowPreset> = {
  nextgen_direct: {
    mode: "nextgen_direct",
    questionType: "small",
    badge: "NextGen · 一轮直评",
    title: "一轮直评 + 按需微距复核",
    accent: "emerald",
    sheetBannerTag: "原卷 + 标准同步直评",
    stage1FooterNote: "首轮即完成框定定位、划改剥离与各空初判",
    stage2CropButtonLabel: "送入 4× 微距复核",
    stage3InspectorTitle: "4× 微距复核镜（仅第 2 空）",
    stage3InspectorBadge: "4× 高清微距",
    stage3VerdictChips: ["有效数字 ✓", "等价核对 ✓", "本空满分"],
    fastPassSealTitle: "清晰与未答空一次定案",
    fastPassSealSub: "全空已就地锁定 · 无需二次放大调用",
    stages: [
      {
        index: 0,
        code: "01",
        title: "一轮直评定位",
        tag: "同时出框与初判",
        caption: "对照评分标准一次标出印刷作答区、手写墨迹框与各空正误",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "明晰空位锁定",
        tag: "清晰空与空答即锁",
        caption: "清晰无误与确认未答的空位就地锁定，仅裁剪划改存疑单空",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "4× 微距复核",
        tag: "仅放大存疑单空",
        caption: "对存疑单空 4× 高清放大，剥离划改废笔并核准有效作答",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "本地计分引擎重算总分并留存高清切片，三重核验后安全写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "划改存疑卷（按需放大）",
        shortLabel: "划改存疑卷",
        modelCallsLabel: "2 次",
        zoomedSlotsLabel: "仅 1 空",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [],
        slot2HasAlteration: true
      },
      fast_pass: {
        id: "fast_pass",
        label: "清晰卷（1 轮极速）",
        shortLabel: "清晰卷极速",
        modelCallsLabel: "1 次",
        zoomedSlotsLabel: "0 空",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "极速通道已激活：第 02 步全空锁定后直接跨过第 03 步复核 → 直达第 04 步计分回写",
        bypassBannerTone: "emerald"
      }
    }
  },
  nextgen_blind: {
    mode: "nextgen_blind",
    questionType: "small",
    badge: "NextGen · 独立盲审",
    title: "先屏蔽答案识字 + 双视野按需复核",
    accent: "cobalt",
    sheetBannerTag: "已屏蔽参考答案 · 盲读",
    stage1FooterNote: "先屏蔽参考答案独立认字，排除错划废笔后再对表",
    stage2CropButtonLabel: "送入 4× 微距仲裁",
    stage3InspectorTitle: "双视野微距复核（仅第 2 空）",
    stage3InspectorBadge: "4× 微距仲裁",
    stage3VerdictChips: ["字形剥离 ✓", "同卷笔迹 ✓", "本空满分"],
    fastPassSealTitle: "全空答对 · 一步核准满分",
    fastPassSealSub: "全部非作图空字迹清晰且通过本地预检 · 免二次细则判分",
    stages: [
      {
        index: 0,
        code: "01",
        title: "屏蔽答案盲读",
        tag: "隔离答案纯识字",
        caption: "先屏蔽参考答案独立标出双层框，剥离划改废笔再纯客观读字",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "波谷超分与本地预检",
        tag: "波谷对齐超分 · 符号精度预检",
        caption: "本地波谷对齐超分裁切并执行确定性符号/精度预检；全空答对直接满分，存疑空送判",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "双视野核验",
        tag: "分歧升 4× 微距",
        caption: "仅送未锁定切片对照细则判分；出现分歧时拉起 4× 微距定案",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "本地计分引擎重算总分并留存高清切片，三重核验后安全写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "划改分歧卷（按需复核）",
        shortLabel: "划改分歧卷",
        modelCallsLabel: "2–3 次",
        zoomedSlotsLabel: "仅 1 空",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [],
        slot2HasAlteration: true
      },
      fast_pass: {
        id: "fast_pass",
        label: "全对清晰卷（1 步直结）",
        shortLabel: "全对清晰卷",
        modelCallsLabel: "1 次",
        zoomedSlotsLabel: "0 空",
        totalScoreLabel: "6 / 6 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        slot3Answered: true,
        slot3AnswerText: "AC",
        slot3ScoreLabel: "(3) 2 分",
        isFastPass: true,
        bypassBannerText: "极速通道已激活：全部非作图空清晰答对并通过本地符号/精度预检，跨过第 03 步复核 → 直达第 04 步满分回写",
        bypassBannerTone: "emerald"
      }
    }
  },
  stable_staged: {
    mode: "stable_staged",
    questionType: "small",
    badge: "经典稳定版",
    title: "整卷识图 + 分阶段按需复核",
    accent: "slate",
    sheetBannerTag: "整卷初检与分空切片",
    stage1FooterNote: "识别全卷题号与作答区域，过滤纯空白无需复核项",
    stage2CropButtonLabel: "送入高清局部复核",
    stage3InspectorTitle: "双路 / 步骤审验窗（第 2 空）",
    stage3InspectorBadge: "高清局部复核",
    stage3VerdictChips: ["独立识字 ✓", "细则核验 ✓", "本空确认"],
    fastPassSealTitle: "首轮全清极速放行",
    fastPassSealSub: "各空无争议或全空白 · 跳过二次并行复核",
    stages: [
      {
        index: 0,
        code: "01",
        title: "整卷识图定位",
        tag: "分题 / 分空切片",
        caption: "识别各小问与填空位置，提取局部高清切片并过滤纯白空位",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "首轮初检分流",
        tag: "全对 / 空卷直通",
        caption: "全对或纯空白卷快速放行，含手写过程或存疑空位进入复核",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "双路 / 步骤审验",
        tag: "并行核查与仲裁",
        caption: "小题独立识字与细则复核并行把关，大题逐采分点核查推导步骤",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "本地计分引擎重算总分并留存切图证据，三重核验后安全写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "存疑卷（双路复核）",
        shortLabel: "存疑卷复核",
        modelCallsLabel: "2–4 次",
        zoomedSlotsLabel: "存疑空",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [],
        slot2HasAlteration: true
      },
      fast_pass: {
        id: "fast_pass",
        label: "全清卷（首轮直通）",
        shortLabel: "全清卷直通",
        modelCallsLabel: "1 次",
        zoomedSlotsLabel: "0 空",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "极速通道已激活：第 02 步全空锁定后直接跨过第 03 步复核 → 直达第 04 步计分回写",
        bypassBannerTone: "emerald"
      }
    }
  },
  responses_agent: {
    mode: "responses_agent",
    questionType: "small",
    badge: "自主局部链路",
    title: "整页视觉 + 自主局部放大",
    accent: "indigo",
    sheetBannerTag: "灰度整页单主教师",
    stage1FooterNote: "先建立全页推导上下文，再按需请求局部切图",
    stage2CropButtonLabel: "送入只读切图核实",
    stage3InspectorTitle: "局部放大与独立核验（第 2 空）",
    stage3InspectorBadge: "只读切图核实",
    stage3VerdictChips: ["细微笔画 ✓", "步骤核实 ✓", "本空确认"],
    fastPassSealTitle: "整页视觉一轮直结",
    fastPassSealSub: "全页清晰可辨 · 未额外请求局部切片",
    stages: [
      {
        index: 0,
        code: "01",
        title: "整页灰度阅卷",
        tag: "全页通览判分",
        caption: "通览灰度增强整页答卷，直接建立全卷解答上下文理解",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "自主局部放大",
        tag: "只读局部切片",
        caption: "按需请求局部高清切图，只读核实细微字迹与物理公式",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "高风险独立复核",
        tag: "全新视角核验",
        caption: "命中高风险项时启用全新视角独立复核，防单视角误判",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "本地计分引擎重算总分并归档全链路证据，三重核验后安全写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "细微字迹卷（自主放大）",
        shortLabel: "细微字迹卷",
        modelCallsLabel: "2 轮",
        zoomedSlotsLabel: "局部 1 区",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [],
        slot2HasAlteration: true
      },
      fast_pass: {
        id: "fast_pass",
        label: "清晰答卷（整页直结）",
        shortLabel: "清晰整页卷",
        modelCallsLabel: "1 轮",
        zoomedSlotsLabel: "0 区",
        totalScoreLabel: "4 / 6 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "极速通道已激活：第 02 步全空锁定后直接跨过第 03 步复核 → 直达第 04 步计分回写",
        bypassBannerTone: "emerald"
      }
    }
  }
};

const LARGE_PRESETS: Record<GradingFlowEngineMode, GradingFlowPreset> = {
  nextgen_direct: {
    mode: "nextgen_direct",
    questionType: "large",
    badge: "NextGen · 一轮直评",
    title: "一轮逐点直评 + 存疑扩视野复核",
    accent: "emerald",
    sheetBannerTag: "题图 + 标答 + 采分点直评",
    stage1FooterNote: "首轮即定位各问推导区并评定全部采分点",
    stage2CropButtonLabel: "送入 1.85× 扩视野",
    stage3InspectorTitle: "1.85× 扩视野逐点核分（第 2 问）",
    stage3InspectorBadge: "1.85× 扩视野",
    stage3VerdictChips: ["行波谷护边 ✓", "等价公式 ✓", "步骤 +5 分"],
    fastPassSealTitle: "清晰全对 1 轮极速结卷",
    fastPassSealSub: "各问结论清晰正确 · 无需切出扩视野复核",
    stages: [
      {
        index: 0,
        code: "01",
        title: "一轮直评定位",
        tag: "分问框定与逐点判分",
        caption: "对照题干、参考答案与采分点，一轮标出各问推导区并评定步骤分",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "满分直通与分流",
        tag: "行波谷对齐 · 结论满分",
        caption: "按行间波谷自动对齐公式框；结论正确直接满分，存疑点再扩视野",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "1.85× 扩视野复核",
        tag: "仅重审涂改 / 存疑问",
        caption: "仅对涂改或模糊采分点切出 1.85× 宽视野上下文，重核推导步骤分",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "按采分点与结论满分规则本地重算总分，三重核验后安全写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "含过程分与涂改卷",
        shortLabel: "含过程分与涂改卷",
        modelCallsLabel: "2 次",
        zoomedSlotsLabel: "仅第 (2) 问",
        totalScoreLabel: "9 / 12 分",
        skipStageIndices: [],
        slot2HasAlteration: true,
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "5 / 8 分"
      },
      fast_pass: {
        id: "fast_pass",
        label: "清晰全对卷（1 轮极速）",
        shortLabel: "清晰全对卷",
        modelCallsLabel: "1 次",
        zoomedSlotsLabel: "0 问",
        totalScoreLabel: "12 / 12 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "极速通道已激活：两问结论清晰正确且无划改，跨过第 03 步扩视野复核 → 直达第 04 步计分",
        bypassBannerTone: "emerald",
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "8 / 8 分"
      }
    }
  },
  nextgen_blind: {
    mode: "nextgen_blind",
    questionType: "large",
    badge: "NextGen · 独立盲审",
    title: "先屏蔽答案抄式 + 双视野逐点核分",
    accent: "cobalt",
    sheetBannerTag: "屏蔽标答抄录关键推导",
    stage1FooterNote: "先屏蔽标答独立抄录算式，防止主观凑对",
    stage2CropButtonLabel: "送入双视野核分",
    stage3InspectorTitle: "双视野逐点核分（第 2 问）",
    stage3InspectorBadge: "1.85× 宽视野",
    stage3VerdictChips: ["行波谷护边 ✓", "等价公式 ✓", "步骤 +5 分"],
    fastPassSealTitle: "行间波谷完整切图就绪",
    fastPassSealSub: "两问首轮结论已提取 · 下一轮双视野确认满分",
    stages: [
      {
        index: 0,
        code: "01",
        title: "屏蔽答案抄式",
        tag: "隔离答案提取推导",
        caption: "先屏蔽参考答案独立框出各问多行推导，剥离划改废式并抄录结论",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "行波谷切图",
        tag: "完整保留上下公式行",
        caption: "沿行间空白波谷自动校准区块上下缘，避免截断上下标与末尾算式",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "双视野逐点核分",
        tag: "等价给分 · 分歧扩视野",
        caption: "对照采分点核定步骤分；结论正确直接满分，涂改分歧升 1.85× 复查",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "按采分点与结论满分规则本地重算总分，三重核验后安全写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "含过程分与涂改卷",
        shortLabel: "含过程分与涂改卷",
        modelCallsLabel: "2–3 次",
        zoomedSlotsLabel: "仅第 (2) 问",
        totalScoreLabel: "9 / 12 分",
        skipStageIndices: [],
        slot2HasAlteration: true,
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "5 / 8 分"
      },
      fast_pass: {
        id: "fast_pass",
        label: "清晰全对卷（免扩视野）",
        shortLabel: "清晰全对卷",
        modelCallsLabel: "2 次",
        zoomedSlotsLabel: "免扩视野",
        totalScoreLabel: "12 / 12 分",
        skipStageIndices: [],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "双视野直认满分：两问结论清晰无划改，第 03 步直接确认满分 · 免追加 1.85× 扩视野仲裁",
        bypassBannerTone: "cobalt",
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "8 / 8 分"
      }
    }
  },
  stable_staged: {
    mode: "stable_staged",
    questionType: "large",
    badge: "经典稳定版",
    title: "大题整卷分块 + 按需步骤审验",
    accent: "slate",
    sheetBannerTag: "整卷分块与按需步骤审验",
    stage1FooterNote: "划分各小问多行推导区块并提取高清局部切图",
    stage2CropButtonLabel: "送入步骤审验",
    stage3InspectorTitle: "局部复核与步骤审验（第 2 问）",
    stage3InspectorBadge: "逐点步骤核分",
    stage3VerdictChips: ["行波谷护边 ✓", "等价公式 ✓", "步骤 +5 分"],
    fastPassSealTitle: "全问首轮满分直接放行",
    fastPassSealSub: "各问最终结论均正确 · 跳过二次步骤审验",
    stages: [
      {
        index: 0,
        code: "01",
        title: "整卷分块定位",
        tag: "划分各小问手写区",
        caption: "识别各小问多行手写区块并提取局部高清切片，跳过纯空白小问",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "首轮结论初检",
        tag: "全对直通 · 未满进入审验",
        caption: "最终结论正确的小问直接满分放行，未满分但已动笔小问送步骤审验",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "并行步骤审验",
        tag: "局部复核 + 逐点给分",
        caption: "对未满分小问并行复核最终答案与各采分点，支持等价推导给步骤分",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "本地计分引擎按满分直通与采分点规则重算总分，防串卷安全提交",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "含过程分卷（触发审验）",
        shortLabel: "含过程分卷",
        modelCallsLabel: "2–3 次",
        zoomedSlotsLabel: "仅第 (2) 问",
        totalScoreLabel: "9 / 12 分",
        skipStageIndices: [],
        slot2HasAlteration: true,
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "5 / 8 分"
      },
      fast_pass: {
        id: "fast_pass",
        label: "清晰全对卷（首轮直通）",
        shortLabel: "清晰全对卷",
        modelCallsLabel: "1 次",
        zoomedSlotsLabel: "0 问",
        totalScoreLabel: "12 / 12 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "极速通道已激活：两问最终结论均正确，跳过第 03 步局部与步骤审验 → 直达第 04 步计分",
        bypassBannerTone: "emerald",
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "8 / 8 分"
      }
    }
  },
  responses_agent: {
    mode: "responses_agent",
    questionType: "large",
    badge: "自主局部链路",
    title: "灰度整页视觉 + 自主局部放大",
    accent: "indigo",
    sheetBannerTag: "灰度整页单主教师",
    stage1FooterNote: "通览整页推导上下文，按需放大局部关键公式",
    stage2CropButtonLabel: "请求只读局部切片",
    stage3InspectorTitle: "局部放大与独立核验（第 2 问）",
    stage3InspectorBadge: "只读局部核实",
    stage3VerdictChips: ["细微式子 ✓", "等价步骤 ✓", "步骤 +5 分"],
    fastPassSealTitle: "整页视觉一轮直结",
    fastPassSealSub: "推导与结论清晰无误 · 未额外请求局部切片",
    stages: [
      {
        index: 0,
        code: "01",
        title: "整页灰度阅卷",
        tag: "全页通览判分",
        caption: "单主模型通览灰度增强整页答卷，建立全题推导上下文",
        icon: "scan"
      },
      {
        index: 1,
        code: "02",
        title: "自主局部放大",
        tag: "按需只读切图",
        caption: "遇划改或细微指数时自主请求局部切图，只读核实关键算式",
        icon: "crop"
      },
      {
        index: 2,
        code: "03",
        title: "逐点核查与复核",
        tag: "全新视角可选把关",
        caption: "核定每道采分点得分，命中高风险项时启用全新视角独立复核",
        icon: "loupe"
      },
      {
        index: 3,
        code: "04",
        title: "权威计分回写",
        tag: "重算 · 防串卷提交",
        caption: "按本地计分引擎重算总分并归档全链路证据，三重核验后写分",
        icon: "shield"
      }
    ],
    scenarios: {
      escalation: {
        id: "escalation",
        label: "涂改过程卷（自主放大）",
        shortLabel: "涂改过程卷",
        modelCallsLabel: "2 轮",
        zoomedSlotsLabel: "局部 1 区",
        totalScoreLabel: "9 / 12 分",
        skipStageIndices: [],
        slot2HasAlteration: true,
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "5 / 8 分"
      },
      fast_pass: {
        id: "fast_pass",
        label: "清晰全对卷（整页直结）",
        shortLabel: "清晰全对卷",
        modelCallsLabel: "1 轮",
        zoomedSlotsLabel: "0 区",
        totalScoreLabel: "12 / 12 分",
        skipStageIndices: [2],
        slot2HasAlteration: false,
        isFastPass: true,
        bypassBannerText: "极速通道已激活：整页推导清晰且两问均满分，跳过局部放大与复核 → 直达第 04 步计分",
        bypassBannerTone: "emerald",
        slot1ScoreLabel: "4 / 4 分",
        slot2ScoreLabel: "8 / 8 分"
      }
    }
  }
};

export function getGradingFlowPreset(
  mode: GradingFlowEngineMode,
  questionType: GradingFlowQuestionType = "small"
): GradingFlowPreset {
  return questionType === "large" ? LARGE_PRESETS[mode] : SMALL_PRESETS[mode];
}

export function getStageStatus(
  stageIndex: number,
  activeStep: number,
  skipStageIndices: readonly number[]
): GradingFlowStageStatus {
  if (skipStageIndices.includes(stageIndex)) {
    return "skipped";
  }
  if (stageIndex === activeStep) {
    return "active";
  }
  if (stageIndex < activeStep) {
    return "done";
  }
  return "pending";
}

function stepPlayableIndex(
  currentStep: number,
  skipStageIndices: readonly number[],
  delta: 1 | -1,
  totalSteps = 4
): number {
  if (totalSteps <= 0) return 0;
  const skipSet = new Set(skipStageIndices);
  for (let offset = 1; offset <= totalSteps; offset += 1) {
    const candidate = (((currentStep + offset * delta) % totalSteps) + totalSteps) % totalSteps;
    if (!skipSet.has(candidate)) {
      return candidate;
    }
  }
  return 0;
}

export function getNextPlayableStep(
  currentStep: number,
  skipStageIndices: readonly number[],
  totalSteps = 4
): number {
  return stepPlayableIndex(currentStep, skipStageIndices, 1, totalSteps);
}

export function getPrevPlayableStep(
  currentStep: number,
  skipStageIndices: readonly number[],
  totalSteps = 4
): number {
  return stepPlayableIndex(currentStep, skipStageIndices, -1, totalSteps);
}

export function getInitialStepForMode(skipStageIndices: readonly number[]): number {
  return skipStageIndices.includes(0) ? getNextPlayableStep(0, skipStageIndices) : 0;
}
