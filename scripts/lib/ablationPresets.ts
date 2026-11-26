import type { NextGenAblationOptions, NextGenAblationPresetId } from "../../server/nextgenGrading/types.js";

export type { NextGenAblationOptions, NextGenAblationPresetId };

export const ABLATION_PRESET_ORDER: readonly NextGenAblationPresetId[] = [
  "B1",
  "B2",
  "A1",
  "A2",
  "A3",
  "Full"
] as const;

export const LOCKED_ABLATION_TEMPERATURE = 0 as const;

export interface AblationPresetDefinition {
  id: NextGenAblationPresetId;
  paperLabel: string;
  shortLabel: string;
  zhName: string;
  architectureSummary: string;
  researchPurpose: string;
  executionMode: "nextgen_direct" | "ocr_text_pipeline" | "nextgen_staged";
  ablationOptions: NextGenAblationOptions;
  /** Publication-grade colorblind-safe chart stroke color. */
  chartColor: string;
  chartDash?: string;
}

export const ABLATION_PRESETS: Record<NextGenAblationPresetId, AblationPresetDefinition> = {
  B1: {
    id: "B1",
    paperLabel: "B1: Single-Pass VLM",
    shortLabel: "B1 (Single-Pass)",
    zhName: "单轮 VLM 裸直批基线",
    architectureSummary: "整图 + 参考答案 + 评分细则单次直出各小问判定与得分，无盲读与冲突仲裁",
    researchPurpose: "度量裸调多模态大模型的基准误差与标答先验脑补率 (PDE)",
    executionMode: "nextgen_direct",
    ablationOptions: {
      preset: "B1",
      singlePassDirect: true,
      leakReferenceToStage1: false,
      disableInkLayering: false,
      disableReconcilerAndSymbolic: true
    },
    chartColor: "#c0392b",
    chartDash: "6 4"
  },
  B2: {
    id: "B2",
    paperLabel: "B2: OCR/HMER + LLM",
    shortLabel: "B2 (OCR+LLM)",
    zhName: "OCR/转录串联基线",
    architectureSummary: "先经外部 OCR/公式转录钩子提取纯文本，再交纯文本 LLM（不带原图）按 Rubric 判分",
    researchPurpose: "度量传统串联管线在物理涂改与图文混排卷上的级联失真",
    executionMode: "ocr_text_pipeline",
    ablationOptions: {
      preset: "B2",
      singlePassDirect: false,
      leakReferenceToStage1: false,
      disableInkLayering: true,
      disableReconcilerAndSymbolic: true
    },
    chartColor: "#d35400",
    chartDash: "3 3"
  },
  A1: {
    id: "A1",
    paperLabel: "A1: w/o Zero-Prior",
    shortLabel: "A1 (w/o Zero-Prior)",
    zhName: "消融零先验物理隔离",
    architectureSummary: "在 Stage 1 盲读中提前暴露参考答案与评分标准，其余双视野与仲裁同完整系统",
    researchPurpose: "剥离「零先验物理隔离」对抑制先验脑补率 (PDE) 的净边际贡献",
    executionMode: "nextgen_staged",
    ablationOptions: {
      preset: "A1",
      singlePassDirect: false,
      leakReferenceToStage1: true,
      disableInkLayering: false,
      disableReconcilerAndSymbolic: false
    },
    chartColor: "#8e44ad",
    chartDash: "8 3 2 3"
  },
  A2: {
    id: "A2",
    paperLabel: "A2: w/o Ink Layering",
    shortLabel: "A2 (w/o Ink Layer)",
    zhName: "消融空间墨迹分层与结构槽",
    architectureSummary: "Stage 1 仅输出单一扁平转录字符串，取消 active/struck_out/overwritten 图层与 Tree-CoT 结构槽位",
    researchPurpose: "剥离「空间墨迹分层 + 结构拆槽」对抑制涂改洗白假阳性率 (Washout FPR) 的净贡献",
    executionMode: "nextgen_staged",
    ablationOptions: {
      preset: "A2",
      singlePassDirect: false,
      leakReferenceToStage1: false,
      disableInkLayering: true,
      disableReconcilerAndSymbolic: false
    },
    chartColor: "#2980b9",
    chartDash: "10 3"
  },
  A3: {
    id: "A3",
    paperLabel: "A3: w/o Reconciler & Sym",
    shortLabel: "A3 (w/o Reconciler)",
    zhName: "消融符号预检与反洗白仲裁",
    architectureSummary: "取消本地物理符号预检、InkReconciler 反洗白门禁与 Stage 3 仲裁，直接采信 Stage 2 判分",
    researchPurpose: "剥离「神经–符号解耦与反洗白门禁」对消除算术/洗白错误的净贡献",
    executionMode: "nextgen_staged",
    ablationOptions: {
      preset: "A3",
      singlePassDirect: false,
      leakReferenceToStage1: false,
      disableInkLayering: false,
      disableReconcilerAndSymbolic: true
    },
    chartColor: "#16a085",
    chartDash: "4 2"
  },
  Full: {
    id: "Full",
    paperLabel: "Ours: Full NextGen",
    shortLabel: "Full (Ours)",
    zhName: "完整 NextGen 三阶段系统",
    architectureSummary: "完整零先验空间墨迹分层 + 双视野超分切片 + 本地符号预检与反洗白门禁 + 按需 Stage 3 仲裁",
    researchPurpose: "验证完整系统准确率上限、按需触发 Stage 3 的 Token 经济性与风险–覆盖率帕累托前沿",
    executionMode: "nextgen_staged",
    ablationOptions: {
      preset: "Full",
      singlePassDirect: false,
      leakReferenceToStage1: false,
      disableInkLayering: false,
      disableReconcilerAndSymbolic: false
    },
    chartColor: "#0f172a"
  }
};

export interface TokenPricingConfig {
  currency: "CNY" | "USD";
  /** Primary VLM/LLM input token price per 1,000,000 tokens. */
  inputPricePerMillion: number;
  /** Primary VLM/LLM output token price per 1,000,000 tokens. */
  outputPricePerMillion: number;
  /** Optional Stage 3 arbiter input price per 1,000,000 tokens (defaults to inputPricePerMillion). */
  arbiterInputPricePerMillion?: number;
  /** Optional Stage 3 arbiter output price per 1,000,000 tokens (defaults to outputPricePerMillion). */
  arbiterOutputPricePerMillion?: number;
}

/**
 * Default transparent pricing aligned with `docs/research-and-commercialization-roadmap.md`
 * (Scheme B hybrid domestic VLM + flagship Stage 3 arbiter, CNY per 1M tokens).
 */
export const DEFAULT_TOKEN_PRICING: TokenPricingConfig = {
  currency: "CNY",
  inputPricePerMillion: 2.0,
  outputPricePerMillion: 6.0,
  arbiterInputPricePerMillion: 18.0,
  arbiterOutputPricePerMillion: 72.0
};

export function parsePresetList(raw?: string | readonly string[] | null): NextGenAblationPresetId[] {
  if (!raw || (Array.isArray(raw) && raw.length === 0)) {
    return [...ABLATION_PRESET_ORDER];
  }
  const tokens = typeof raw === "string"
    ? raw.split(",")
    : raw.flatMap((item) => item.split(","));
  const aliasMap = new Map<string, NextGenAblationPresetId>([
    ["b1", "B1"],
    ["b2", "B2"],
    ["a1", "A1"],
    ["a2", "A2"],
    ["a3", "A3"],
    ["full", "Full"],
    ["ours", "Full"]
  ]);
  const selected: NextGenAblationPresetId[] = [];
  const seen = new Set<NextGenAblationPresetId>();
  for (const token of tokens) {
    const key = token.trim().toLowerCase();
    if (!key) continue;
    const mapped = aliasMap.get(key);
    if (!mapped) {
      throw new Error(`未知消融预设 "${token.trim()}"，支持：${ABLATION_PRESET_ORDER.join(", ")}`);
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      selected.push(mapped);
    }
  }
  if (selected.length === 0) {
    throw new Error(`消融预设列表为空，支持：${ABLATION_PRESET_ORDER.join(", ")}`);
  }
  return selected;
}

export function assertLockedTemperature(temperature: number): void {
  if (temperature !== LOCKED_ABLATION_TEMPERATURE) {
    throw new Error(
      `论文消融实验必须严格锁定 temperature = ${LOCKED_ABLATION_TEMPERATURE}，收到非法值 ${temperature}`
    );
  }
}
