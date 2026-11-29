import {
  DEFAULT_SUBJECT_ID,
  GRADE_LEVELS,
  PAPER_STYLES,
  SUBJECT_IDS,
  getSubjectPack,
  isSubjectId,
  normalizeGradingParadigm,
  type BandDefinition,
  type GlobalDeductionRule,
  type GradeLevel,
  type GradingParadigm,
  type PaperStyle,
  type QuestionType,
  type Rubric,
  type ScoringAggregation,
  type SubjectId,
  type SubquestionRubric
} from "./types.js";
import { CHINESE_ESSAY_FOUR_BAND_MATRIX } from "./subjectPacks/packs/chinese.js";
import {
  ENGLISH_APPLICATION_FIVE_BAND_MATRIX,
  ENGLISH_CONTINUATION_FIVE_BAND_MATRIX
} from "./subjectPacks/packs/english.js";

export type SubjectSelection = SubjectId | "auto";
export type ParadigmSelection = GradingParadigm | "auto";

export interface SubjectUiMeta {
  id: SubjectId;
  displayName: string;
  shortName: string;
  group: "stem" | "humanities";
  groupLabel: "理科" | "文科";
  tone: "blue" | "indigo" | "teal" | "emerald" | "rose" | "amber" | "violet" | "sky" | "orange";
  summary: string;
}

export const SUBJECT_UI_META: Readonly<Record<SubjectId, SubjectUiMeta>> = {
  physics: {
    id: "physics",
    displayName: "物理",
    shortName: "物理",
    group: "stem",
    groupLabel: "理科",
    tone: "blue",
    summary: "力学/电磁推导、实验有效数字与终值核验"
  },
  math: {
    id: "math",
    displayName: "数学",
    shortName: "数学",
    group: "stem",
    groupLabel: "理科",
    tone: "indigo",
    summary: "区间集合、代数等价与分步证明前提核验"
  },
  chemistry: {
    id: "chemistry",
    displayName: "化学",
    shortName: "化学",
    group: "stem",
    groupLabel: "理科",
    tone: "teal",
    summary: "方程式配平守恒、化学用语零容错与工艺流程采点"
  },
  biology: {
    id: "biology",
    displayName: "生物",
    shortName: "生物",
    group: "stem",
    groupLabel: "理科",
    tone: "emerald",
    summary: "专业名词字形零容错、基因型大小写与实验因果链"
  },
  chinese: {
    id: "chinese",
    displayName: "语文",
    shortName: "语文",
    group: "humanities",
    groupLabel: "文科",
    tone: "rose",
    summary: "古诗文字符零容错、阅读采点封顶与 800 字分档作文"
  },
  english: {
    id: "english",
    displayName: "英语",
    shortName: "英语",
    group: "humanities",
    groupLabel: "文科",
    tone: "amber",
    summary: "语法填空拼写大小写与四线三格应用文/读后续写分档"
  },
  history: {
    id: "history",
    displayName: "历史",
    shortName: "历史",
    group: "humanities",
    groupLabel: "文科",
    tone: "orange",
    summary: "材料概括反照抄、时空史实锚定与观点论证"
  },
  politics: {
    id: "politics",
    displayName: "政治",
    shortName: "政治",
    group: "humanities",
    groupLabel: "文科",
    tone: "violet",
    summary: "模块边界硬隔离、教材原理与材料分析双层绑定"
  },
  geography: {
    id: "geography",
    displayName: "地理",
    shortName: "地理",
    group: "humanities",
    groupLabel: "文科",
    tone: "sky",
    summary: "区位因果链采点、等值线读图与底图作图核验"
  }
};

export interface ParadigmUiMeta {
  id: GradingParadigm;
  label: string;
  shortLabel: string;
  description: string;
  defaultAggregation: ScoringAggregation;
}

export const PARADIGM_UI_META: Readonly<Record<GradingParadigm, ParadigmUiMeta>> = {
  atomic_blank: {
    id: "atomic_blank",
    label: "精准填空 / 单空",
    shortLabel: "精准填空",
    description: "逐空精准比对数值、选项、化学式或字词拼写，一空一问独立计分。",
    defaultAggregation: "sum_points"
  },
  stepwise_derivation: {
    id: "stepwise_derivation",
    label: "分步推导 / 证明",
    shortLabel: "分步推导",
    description: "拆解公式列式、代入演算与证明前提，支持多解法路径择优取高分。",
    defaultAggregation: "sum_points"
  },
  point_matching: {
    id: "point_matching",
    label: "踩点给分 / 材料简答",
    shortLabel: "踩点给分",
    description: "按采分要点核验卷面原文依据，支持「任答对 K 点封顶」防超分。",
    defaultAggregation: "any_k_cap"
  },
  rubric_band_essay: {
    id: "rubric_band_essay",
    label: "分档作文评分",
    shortLabel: "分档作文",
    description: "先按档位矩阵整体定档，再叠加欠字数、缺标题、错别字与跑题封顶规则。",
    defaultAggregation: "band_matrix"
  },
  visual_diagram: {
    id: "visual_diagram",
    label: "看图 / 作图评分",
    shortLabel: "看图作图",
    description: "核查作图规范、关键几何线/箭头/符号与坐标标注，保留完整手绘笔迹。",
    defaultAggregation: "sum_points"
  }
};

export interface PaperStyleUiMeta {
  id: PaperStyle;
  label: string;
  description: string;
}

export const PAPER_STYLE_UI_META: Readonly<Record<PaperStyle, PaperStyleUiMeta>> = {
  lined: {
    id: "lined",
    label: "普通横线答题卡",
    description: "标准横线主观题答题区"
  },
  grid_800: {
    id: "grid_800",
    label: "800 字作文方格纸",
    description: "适配 800 字方格纸作答并按格统计中文作文字数"
  },
  four_line_english: {
    id: "four_line_english",
    label: "英语横线 / 四线纸",
    description: "适配英语写作横线与词数核查"
  },
  blank: {
    id: "blank",
    label: "空白答题卡 / 底图作图区",
    description: "保留完整底图与作图笔迹，不做过紧裁边"
  }
};

export const STEM_SUBJECT_IDS: readonly SubjectId[] = ["physics", "math", "chemistry", "biology"];
export const HUMANITIES_SUBJECT_IDS: readonly SubjectId[] = ["chinese", "english", "history", "politics", "geography"];

export function getSubjectDisplayName(subject?: SubjectId): string {
  return SUBJECT_UI_META[subject ?? DEFAULT_SUBJECT_ID].displayName;
}

export function getParadigmUiMeta(paradigm?: GradingParadigm, questionType: QuestionType = "large", subject?: SubjectId): ParadigmUiMeta {
  const effective: GradingParadigm = paradigm ?? getSubjectPack(subject).defaultParadigmByQuestionType[questionType];
  return PARADIGM_UI_META[effective];
}

export function getRecommendedParadigm(subject: SubjectId, questionType: QuestionType): GradingParadigm {
  return getSubjectPack(subject).defaultParadigmByQuestionType[questionType];
}

export function getSupportedParadigmsForSubject(subject: SubjectId): readonly GradingParadigm[] {
  return getSubjectPack(subject).supportedParadigms;
}

export function getRecommendedPaperStyle(subject: SubjectId, paradigm: GradingParadigm): PaperStyle {
  return getSubjectPack(subject).defaultPaperStyleByParadigm?.[paradigm]
    ?? (paradigm === "rubric_band_essay"
      ? (subject === "english" ? "four_line_english" : "grid_800")
      : paradigm === "visual_diagram"
        ? "blank"
        : "lined");
}

/**
 * Only show the paper style selector for essay/writing or visual diagram tasks
 * so ordinary STEM / short-answer forms stay uncluttered.
 */
export function shouldShowPaperStyleSelector(subject: SubjectSelection, paradigm: ParadigmSelection): boolean {
  if (paradigm === "rubric_band_essay" || paradigm === "visual_diagram") return true;
  if (paradigm === "auto" && (subject === "chinese" || subject === "english")) return false;
  return false;
}

export function normalizeSubjectSelection(value: unknown): SubjectSelection | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === "auto") return "auto";
  if (isSubjectId(trimmed)) return trimmed;
  return undefined;
}

export function normalizeGradeLevelInput(value: unknown): GradeLevel | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if ((GRADE_LEVELS as readonly string[]).includes(trimmed)) {
    return trimmed as GradeLevel;
  }
  if (trimmed === "high_school" || trimmed === "senior_high" || trimmed === "gaokao") return "high";
  if (trimmed === "middle_school" || trimmed === "junior_high" || trimmed === "zhongkao") return "middle";
  if (trimmed === "college" || trimmed === "undergraduate") return "university";
  return undefined;
}

export function normalizeParadigmSelection(value: unknown): ParadigmSelection | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === "auto") return "auto";
  return normalizeGradingParadigm(trimmed);
}

export function normalizePaperStyleInput(value: unknown): PaperStyle | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if ((PAPER_STYLES as readonly string[]).includes(trimmed)) {
    return trimmed as PaperStyle;
  }
  if (trimmed === "plain") return "lined";
  if (trimmed === "diagram_sheet" || trimmed === "diagram") return "blank";
  return undefined;
}

export interface AutoSubjectDetectionResult {
  subject: SubjectId;
  gradingParadigm: GradingParadigm;
  paperStyle?: PaperStyle;
  confidence: "high" | "medium" | "fallback";
  matchedSignals: string[];
  warning?: string;
}

interface SubjectSignalRule {
  subject: SubjectId;
  strongHeaders: RegExp;
  domainPatterns: Array<{ pattern: RegExp; weight: number; label: string }>;
}

const SUBJECT_DETECTION_RULES: readonly SubjectSignalRule[] = [
  {
    subject: "chemistry",
    strongHeaders: /(?:化学试卷|化学试题|化学模拟|高[一二三]化学|初[一二三]化学)/,
    domainPatterns: [
      { pattern: /\\ce\{/, weight: 5, label: "化学式 \\ce{}" },
      { pattern: /(?:离子方程式|化学方程式|热化学方程式|电极反应式|结构简式|官能团|同分异构体|氧化还原|水解平衡)/, weight: 4, label: "化学核心术语" },
      { pattern: /(?:mol\/L|mol\cdot L|K_\{\\text\{sp\}\}|Ksp|ΔH|\\Delta H|pH\s*[=<>≈]|⇌|催化剂|滴定|沉淀转化|溶液配制)/, weight: 3, label: "化学定量与反应符号" },
      { pattern: /\b(?:NaOH|H2SO4|HCl|Na2CO3|NaHCO3|FeCl3|CuSO4|KMnO4|NH3|CH4|C2H5OH|CO2|SO2|NO2|Fe2\+|Fe3\+|Cu2\+)\b/, weight: 3, label: "常见化学物质式" }
    ]
  },
  {
    subject: "biology",
    strongHeaders: /(?:生物试卷|生物试题|生物模拟|高[一二三]生物|初[一二三]生物)/,
    domainPatterns: [
      { pattern: /(?:基因型|表现型|减数分裂|有丝分裂|光合作用|细胞呼吸|遗传图解|伴性遗传|自由组合定律|神经递质|突触|生态系统|种群密度)/, weight: 4, label: "生物核心概念" },
      { pattern: /(?:mRNA|tRNA|rRNA|DNA复制|转录|翻译|ATP|酶活性|叶绿体|线粒体|核糖体|染色体|等位基因|对照组|实验组|单克隆抗体)/, weight: 3, label: "分子与细胞生物术语" },
      { pattern: /(?:F_?1|F_?2|杂交|自交|测交|显性|隐性|性状分离比)/, weight: 3, label: "遗传学表述" }
    ]
  },
  {
    subject: "chinese",
    strongHeaders: /(?:语文试卷|语文试题|语文模拟|高[一二三]语文|初[一二三]语文)/,
    domainPatterns: [
      { pattern: /(?:不少于\s*800\s*字|800\s*字作文|作文|微写作|立意自定|文体不限|自拟标题)/, weight: 5, label: "语文写作要求" },
      { pattern: /(?:名篇名句|补写出下列句子中的空缺部分|文言文阅读|把文中画横线的句子翻译成现代汉语|古代诗歌阅读|诗歌鉴赏|现代文阅读)/, weight: 5, label: "语文经典题型" },
      { pattern: /(?:修辞手法|表达效果|赏析|思想感情|人物形象|论证思路|句意通顺|实词|虚词|古今异义)/, weight: 3, label: "语文阅读分析词" }
    ]
  },
  {
    subject: "english",
    strongHeaders: /(?:英语试卷|英语试题|英语模拟|高[一二三]英语|初[一二三]英语)/,
    domainPatterns: [
      { pattern: /(?:读后续写|应用文写作|书面表达|语法填空|完形填空|短文改错|假定你是李华|词数\s*(?:80|100|120|150)\s*左右)/, weight: 5, label: "英语高考题型" },
      { pattern: /(?:Paragraph\s*1|Paragraph\s*2|Dear\s+[A-Z][a-z]+|Yours\s*,|Sincerely\s*,)/, weight: 4, label: "英语写作格式" },
      { pattern: /(?:阅读下面短文|在空白处填入\s*1\s*个适当的单词|括号内单词的正确形式)/, weight: 4, label: "英语语填提示" }
    ]
  },
  {
    subject: "history",
    strongHeaders: /(?:历史试卷|历史试题|历史模拟|高[一二三]历史|初[一二三]历史)/,
    domainPatterns: [
      { pattern: /(?:根据材料并结合所学知识|历史背景|历史意义|史料|史实|简析.*变化|评析.*观点|自拟论题.*阐述)/, weight: 4, label: "历史设问与史料特征" },
      { pattern: /(?:唐朝|宋代|明清|洋务运动|辛亥革命|五四运动|改革开放|工业革命|文艺复兴|启蒙运动|殖民扩张|冷战|春秋战国|秦汉)/, weight: 3, label: "历史时空节点" }
    ]
  },
  {
    subject: "politics",
    strongHeaders: /(?:政治试卷|思想政治|政治试题|政治模拟|高[一二三]政治|道德与法治)/,
    domainPatterns: [
      { pattern: /(?:经济与社会|政治与法治|哲学与文化|法律与生活|当代国际政治与经济|逻辑与思维|中国特色社会主义)/, weight: 5, label: "思政教材模块" },
      { pattern: /(?:唯物辩证法|辩证唯物主义|历史唯物主义|人民代表大会制度|全过程人民民主|宏观调控|依法治国|民事权利|侵权责任|三段论|国家利益)/, weight: 4, label: "政治学科原理" }
    ]
  },
  {
    subject: "geography",
    strongHeaders: /(?:地理试卷|地理试题|地理模拟|高[一二三]地理|初[一二三]地理)/,
    domainPatterns: [
      { pattern: /(?:等高线|等压线|等温线|地形剖面图|气候类型|洋流|季风|流域|区位条件|区位因素|产业转移|水循环|经纬度|太阳高度角)/, weight: 4, label: "地理核心概念" },
      { pattern: /(?:降水量|气温年较差|地貌|冲积扇|三角洲|风向|气压带|风带|生态环境问题|农业区位|工业区位)/, weight: 3, label: "自然与人文地理特征" }
    ]
  },
  {
    subject: "math",
    strongHeaders: /(?:数学试卷|数学试题|数学模拟|高[一二三]数学|初[一二三]数学)/,
    domainPatterns: [
      { pattern: /(?:求证|证明[：:]|等差数列|等比数列|通项公式|单调区间|极值点|二面角|线面平行|线面垂直|分布列|数学期望)/, weight: 4, label: "数学证明与大题术语" },
      { pattern: /(?:椭圆|双曲线|抛物线|离心率|导数|切线方程|正弦定理|余弦定理|三角函数|不等式恒成立|定义域|值域|集合)/, weight: 3, label: "数学知识模块" },
      { pattern: /(?:\\int|\\lim|\\sum|\\forall|\\exists|\\in\s*\\mathbb|\\triangle|f'\(x\)|f\(x\))/, weight: 3, label: "数学符号记法" }
    ]
  },
  {
    subject: "physics",
    strongHeaders: /(?:物理试卷|物理试题|物理模拟|高[一二三]物理|初[一二三]物理)/,
    domainPatterns: [
      { pattern: /(?:牛顿第[一二三]定律|动量守恒|动能定理|机械能守恒|法拉第电磁感应|安培力|洛伦兹力|感应电动势|匀加速直线运动|平抛运动|圆周运动)/, weight: 4, label: "物理核心定律与模型" },
      { pattern: /(?:滑动摩擦力|传送带|光电效应|理想气体|受力分析|电路图|滑动变阻器|电流表|电压表|打点计时器|重力加速度)/, weight: 3, label: "物理实验与情境" },
      { pattern: /(?:\d\s*m\/s(?:\^2|²)?|\d\s*N\/C|\d\s*T\b|Ω|欧姆|焦耳|瓦特)/, weight: 2, label: "物理量单位" }
    ]
  }
];

function inferParadigmForDetectedSubject(
  subject: SubjectId,
  questionType: QuestionType,
  combinedText: string
): { gradingParadigm: GradingParadigm; paperStyle?: PaperStyle } {
  const pack = getSubjectPack(subject);

  if (
    subject === "chinese"
    && questionType === "large"
    && /(?:不少于\s*(?:600|700|800)\s*字|800\s*字|大作文|微写作|写作[（(]60分|立意自定|自拟标题)/.test(combinedText)
  ) {
    return { gradingParadigm: "rubric_band_essay", paperStyle: "grid_800" };
  }

  if (
    subject === "english"
    && questionType === "large"
    && /(?:读后续写|应用文写作|书面表达|假定你是李华|Paragraph\s*1|词数\s*(?:80|100|120|150))/.test(combinedText)
  ) {
    return { gradingParadigm: "rubric_band_essay", paperStyle: "four_line_english" };
  }

  if (pack.supportedParadigms.includes("visual_diagram")) {
    const diagramKeywords = pack.diagramKeywords ?? [];
    const hasDiagramKeyword = diagramKeywords.some((kw) => kw && combinedText.includes(kw));
    const hasGenericDrawVerb = /(?:请画出|作出.*图|补全.*图|绘制.*图|在图中标出|作图题)/.test(combinedText);
    if (hasDiagramKeyword || hasGenericDrawVerb) {
      return { gradingParadigm: "visual_diagram", paperStyle: "blank" };
    }
  }

  const defaultParadigm = pack.defaultParadigmByQuestionType[questionType];
  return {
    gradingParadigm: defaultParadigm,
    paperStyle: pack.defaultPaperStyleByParadigm?.[defaultParadigm]
  };
}

/**
 * Lightweight, deterministic high-precision subject & paradigm detector.
 * Used when `subject === "auto"` (or `gradingParadigm === "auto"`).
 * Falls back safely to `physics` with a clear verification warning when ambiguous.
 */
export function detectSubjectAndParadigm(input: {
  questionText?: string;
  referenceText?: string;
  paperTitle?: string;
  sectionTitle?: string;
  fileName?: string;
  questionType?: QuestionType;
  explicitSubject?: SubjectId;
}): AutoSubjectDetectionResult {
  const questionType: QuestionType = input.questionType ?? "large";
  const headerText = [input.paperTitle, input.sectionTitle, input.fileName].filter(Boolean).join("\n");
  const bodyText = [input.questionText, input.referenceText].filter(Boolean).join("\n");
  const combined = `${headerText}\n${bodyText}`.trim();

  if (input.explicitSubject) {
    const inferred = inferParadigmForDetectedSubject(input.explicitSubject, questionType, combined);
    return {
      subject: input.explicitSubject,
      gradingParadigm: inferred.gradingParadigm,
      ...(inferred.paperStyle ? { paperStyle: inferred.paperStyle } : {}),
      confidence: "high",
      matchedSignals: [`已指定学科：${getSubjectDisplayName(input.explicitSubject)}`]
    };
  }

  if (!combined) {
    const fallbackParadigm = getRecommendedParadigm(DEFAULT_SUBJECT_ID, questionType);
    return {
      subject: DEFAULT_SUBJECT_ID,
      gradingParadigm: fallbackParadigm,
      confidence: "fallback",
      matchedSignals: [],
      warning: "未提供可识别的题干或答案文字，自动识别已安全回落为「物理」，请核对并按需手动切换学科。"
    };
  }

  const scores = new Map<SubjectId, { score: number; signals: string[] }>();
  for (const id of SUBJECT_IDS) {
    scores.set(id, { score: 0, signals: [] });
  }

  for (const rule of SUBJECT_DETECTION_RULES) {
    const entry = scores.get(rule.subject)!;
    if (headerText && rule.strongHeaders.test(headerText)) {
      entry.score += 8;
      entry.signals.push("试卷标题显式标明学科");
    } else if (rule.strongHeaders.test(bodyText)) {
      entry.score += 5;
      entry.signals.push("材料包含学科标题");
    }
    for (const item of rule.domainPatterns) {
      if (item.pattern.test(combined)) {
        entry.score += item.weight;
        entry.signals.push(item.label);
      }
    }
  }

  // English prose density heuristic (ignoring LaTeX commands like \frac, \text)
  const strippedLatex = bodyText.replace(/\\[a-zA-Z]+/g, " ");
  const englishWords = strippedLatex.match(/\b[A-Za-z]{3,}\b/g) ?? [];
  const cjkChars = strippedLatex.match(/[\u3400-\u9fff]/g) ?? [];
  if (englishWords.length >= 18 && englishWords.length * 3 > cjkChars.length) {
    const engEntry = scores.get("english")!;
    engEntry.score += 6;
    engEntry.signals.push(`高占比英文语篇（${englishWords.length} 词）`);
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score);
  const [topSubject, topData] = ranked[0];
  const runnerUpScore = ranked[1]?.[1].score ?? 0;

  if (topData.score >= 3 && (topData.score - runnerUpScore >= 2 || topData.score >= runnerUpScore * 1.5)) {
    const inferred = inferParadigmForDetectedSubject(topSubject, questionType, combined);
    const confidence = topData.score >= 6 ? "high" : "medium";
    const subjectLabel = getSubjectDisplayName(topSubject);
    const paradigmLabel = PARADIGM_UI_META[inferred.gradingParadigm].label;
    return {
      subject: topSubject,
      gradingParadigm: inferred.gradingParadigm,
      ...(inferred.paperStyle ? { paperStyle: inferred.paperStyle } : {}),
      confidence,
      matchedSignals: topData.signals,
      warning: `已自动识别学科为「${subjectLabel}」（推荐评分方式：${paradigmLabel}），如与实际学科不符请在页面上方手动切换。`
    };
  }

  const fallbackParadigm = getRecommendedParadigm(DEFAULT_SUBJECT_ID, questionType);
  return {
    subject: DEFAULT_SUBJECT_ID,
    gradingParadigm: fallbackParadigm,
    confidence: "fallback",
    matchedSignals: topData.signals,
    warning: "自动识别学科特征不明确（或跨科信号接近），已安全回落为「物理」，请核对并在必要时手动切换学科。"
  };
}

export interface SubquestionPolicyDescription {
  policyBadge: string;
  aggregationBadge?: string;
  ruleText: string;
  isProcessRequired: boolean;
}

/**
 * Pure presentation helper describing how a subquestion is graded across all 5 paradigms.
 */
export function describeSubquestionPolicy(
  subquestion: Pick<SubquestionRubric, "finalAnswerPolicy" | "scoringAggregation" | "pointCapCount" | "alternativePaths" | "bandDefinitions">,
  rubric?: Pick<Rubric, "subject" | "gradingParadigm" | "questionType">
): SubquestionPolicyDescription {
  const aggregation = subquestion.scoringAggregation ?? "sum_points";
  const isProcessRequired = subquestion.finalAnswerPolicy === "process_required"
    || aggregation === "band_matrix"
    || aggregation === "any_k_cap"
    || rubric?.gradingParadigm === "rubric_band_essay"
    || rubric?.gradingParadigm === "point_matching"
    || rubric?.gradingParadigm === "visual_diagram";

  if (aggregation === "band_matrix" || rubric?.gradingParadigm === "rubric_band_essay") {
    return {
      policyBadge: "分档矩阵定档",
      aggregationBadge: subquestion.bandDefinitions?.length ? `${subquestion.bandDefinitions.length} 档矩阵` : "分档评分",
      ruleText: "按分档矩阵综合定档并核验子维度一致性，叠加全局扣分/封顶规则（欠字数、缺标题、错别字、跑题封顶）。",
      isProcessRequired: true
    };
  }

  if (aggregation === "best_of_paths") {
    const pathCount = subquestion.alternativePaths?.length ?? 0;
    return {
      policyBadge: isProcessRequired ? "过程必检" : "终值优先",
      aggregationBadge: pathCount > 0 ? `${pathCount} 条互斥路径择优` : "多解法择优",
      ruleText: isProcessRequired
        ? "必须核验过程/要点；多解法择优取最高分路径，不同解法得分不重复叠加。"
        : "多解法择优取高分，不重复叠加；最终答案确认正确时按标准满分。",
      isProcessRequired
    };
  }

  if (aggregation === "any_k_cap") {
    const capText = subquestion.pointCapCount ? `任答对 ${subquestion.pointCapCount} 点封顶` : "任答 K 点封顶";
    return {
      policyBadge: "过程/要点必检",
      aggregationBadge: capText,
      ruleText: `必须核验卷面过程与采分要点，不可仅凭结论给满分；${capText}，超出要点不重复累计。`,
      isProcessRequired: true
    };
  }

  if (isProcessRequired) {
    const isDiagram = rubric?.gradingParadigm === "visual_diagram";
    return {
      policyBadge: isDiagram ? "作图要素必检" : "过程/要点必检",
      ruleText: isDiagram
        ? "必须逐项核验作图规范、关键线条与标注要素，不可仅凭文字结论给满分。"
        : "必须核验过程/要点，不可仅凭结论给满分。",
      isProcessRequired: true
    };
  }

  return {
    policyBadge: "终值正确满分",
    ruleText: "教师模型判定最终答案正确时直接满分；过程审验仅作审计。",
    isProcessRequired: false
  };
}

export function formatGlobalDeductionKindLabel(kind: "word_count_shortfall" | "missing_title" | "typo_per_char" | "off_topic_cap" | "custom"): string {
  switch (kind) {
    case "word_count_shortfall": return "欠字数扣分 / 封顶";
    case "missing_title": return "缺标题扣分";
    case "typo_per_char": return "错别字扣分";
    case "off_topic_cap": return "跑题 / 偏题封顶";
    case "custom": return "其他全局扣分";
  }
}

export function filterTemplatesByCriteria<T extends {
  title: string;
  questionType?: QuestionType;
  subject?: SubjectId;
}>(
  templates: readonly T[],
  criteria: {
    query: string;
    questionType: "all" | QuestionType;
    subject: "all" | SubjectId;
    parseLooseQuestionNumber?: (value: string) => number | undefined;
    parseQuestionNumber?: (value: string) => number | undefined;
  }
): T[] {
  const trimmedQuery = criteria.query.trim().toLowerCase();
  const queriedNumber = trimmedQuery && criteria.parseLooseQuestionNumber
    ? criteria.parseLooseQuestionNumber(trimmedQuery)
    : undefined;

  return templates.filter((item) => {
    if (criteria.questionType !== "all" && (item.questionType ?? "large") !== criteria.questionType) {
      return false;
    }
    const effectiveSubject: SubjectId = item.subject ?? DEFAULT_SUBJECT_ID;
    if (criteria.subject !== "all" && effectiveSubject !== criteria.subject) {
      return false;
    }
    if (!trimmedQuery) return true;
    if (item.title.toLowerCase().includes(trimmedQuery)) return true;
    const subjectName = getSubjectDisplayName(effectiveSubject).toLowerCase();
    if (subjectName.includes(trimmedQuery)) return true;
    if (
      queriedNumber !== undefined
      && criteria.parseQuestionNumber
      && criteria.parseQuestionNumber(item.title) === queriedNumber
    ) {
      return true;
    }
    return false;
  });
}

export interface DefaultEssayBandTemplate {
  templateLabel: string;
  paperStyle: PaperStyle;
  bandDefinitions: BandDefinition[];
  globalDeductions: GlobalDeductionRule[];
}

function buildScaledFourBandMatrix(
  maxScore: number,
  sourceBands: readonly BandDefinition[]
): BandDefinition[] {
  const safeMax = Number.isFinite(maxScore) && maxScore > 0 ? Math.round(maxScore * 2) / 2 : 60;
  if (safeMax === 60 && sourceBands === CHINESE_ESSAY_FOUR_BAND_MATRIX) {
    return sourceBands.map((b) => ({ ...b }));
  }

  if (safeMax < 4) {
    const step = 0.5;
    const b1Min = Math.max(0, Math.round(safeMax * 0.75 * 2) / 2);
    const b2Max = Math.max(0, b1Min - step);
    const b2Min = Math.max(0, Math.min(b2Max, Math.round(safeMax * 0.5 * 2) / 2));
    const b3Max = Math.max(0, b2Min - step);
    const b3Min = Math.max(0, Math.min(b3Max, Math.round(safeMax * 0.25 * 2) / 2));
    const b4Max = Math.max(0, b3Min - step);
    const ranges: Array<[number, number]> = [
      [Math.min(b1Min, safeMax), safeMax],
      [b2Min, b2Max],
      [b3Min, b3Max],
      [0, b4Max]
    ];
    return sourceBands.slice(0, 4).map((b, idx) => ({
      ...b,
      minScore: ranges[idx]![0],
      maxScore: Math.max(ranges[idx]![0], ranges[idx]![1])
    }));
  }

  const t1 = Math.max(3, Math.min(safeMax, Math.round(safeMax * 0.85)));
  const t2 = Math.max(2, Math.min(t1 - 1, Math.round(safeMax * 0.70)));
  const t3 = Math.max(1, Math.min(t2 - 1, Math.round(safeMax * 0.55)));
  const ranges: Array<[number, number]> = [
    [t1, safeMax],
    [t2, Math.max(t2, t1 - 1)],
    [t3, Math.max(t3, t2 - 1)],
    [0, Math.max(0, t3 - 1)]
  ];
  return sourceBands.slice(0, 4).map((b, idx) => ({
    ...b,
    minScore: ranges[idx]![0],
    maxScore: ranges[idx]![1]
  }));
}

function buildScaledEnglishFiveBandMatrix(
  maxScore: number,
  sourceBands: readonly BandDefinition[]
): BandDefinition[] {
  const safeMax = Number.isFinite(maxScore) && maxScore > 0 ? Math.round(maxScore * 2) / 2 : 15;
  if (safeMax === 15 && sourceBands === ENGLISH_APPLICATION_FIVE_BAND_MATRIX) {
    return sourceBands.map((b) => ({ ...b }));
  }
  if (safeMax === 25 && sourceBands === ENGLISH_CONTINUATION_FIVE_BAND_MATRIX) {
    return sourceBands.map((b) => ({ ...b }));
  }
  if (safeMax < 5) {
    return buildScaledFourBandMatrix(safeMax, sourceBands.slice(0, 4));
  }
  const t5 = Math.max(4, Math.min(safeMax, Math.round(safeMax * 0.82)));
  const t4 = Math.max(3, Math.min(t5 - 1, Math.round(safeMax * 0.62)));
  const t3 = Math.max(2, Math.min(t4 - 1, Math.round(safeMax * 0.42)));
  const t2 = Math.max(1, Math.min(t3 - 1, Math.round(safeMax * 0.22)));
  const ranges: Array<[number, number]> = [
    [t5, safeMax],
    [t4, Math.max(t4, t5 - 1)],
    [t3, Math.max(t3, t4 - 1)],
    [t2, Math.max(t2, t3 - 1)],
    [1, Math.max(1, t2 - 1)],
    [0, 0]
  ];
  return sourceBands.slice(0, 6).map((b, idx) => ({
    ...b,
    minScore: Math.min(ranges[idx]![0], safeMax),
    maxScore: Math.min(Math.max(ranges[idx]![0], ranges[idx]![1]), safeMax)
  }));
}

/**
 * Returns true when a rubric uses `rubric_band_essay` yet lacks a valid four-band (or multi-band) matrix
 * on at least one subquestion.
 */
export function hasMissingEssayBandMatrix(
  rubric: Pick<Rubric, "gradingParadigm" | "subquestions"> | null | undefined
): boolean {
  if (!rubric || rubric.gradingParadigm !== "rubric_band_essay") return false;
  if (rubric.subquestions.length === 0) return true;
  return rubric.subquestions.some((sq) => !sq.bandDefinitions || sq.bandDefinitions.length < 4);
}

/**
 * Builds the subject-appropriate default essay band matrix and global deduction rules,
 * automatically scaled to `maxScore` so rubric integrity checks always pass.
 */
export function buildDefaultEssayBandTemplate(
  subject: SubjectId = DEFAULT_SUBJECT_ID,
  maxScore = 60
): DefaultEssayBandTemplate {
  if (subject === "chinese") {
    const isFullEssay = maxScore >= 40;
    const minWords = isFullEssay ? 800 : 150;
    const stepWords = isFullEssay ? 50 : 30;
    return {
      templateLabel: "语文默认四档作文模板",
      paperStyle: "grid_800",
      bandDefinitions: buildScaledFourBandMatrix(maxScore, CHINESE_ESSAY_FOUR_BAND_MATRIX),
      globalDeductions: [
        {
          id: "gd_missing_title",
          kind: "missing_title",
          description: "未写标题扣 2 分",
          maxDeduct: 2
        },
        {
          id: "gd_word_count",
          kind: "word_count_shortfall",
          description: `不足 ${minWords} 字每少 ${stepWords} 字扣 1 分，严重不足封顶四类档`,
          params: { minWords, stepWords, deductPerStep: 1 },
          maxDeduct: isFullEssay ? 8 : 4
        },
        {
          id: "gd_typo",
          kind: "typo_per_char",
          description: "错别字每字扣 1 分，重复不计，最多扣 3 分",
          maxDeduct: 3
        },
        {
          id: "gd_off_topic",
          kind: "off_topic_cap",
          description: "偏离题意或套作按四类文封顶",
          params: { capScore: Math.round(maxScore * 0.55) }
        }
      ]
    };
  }

  if (subject === "english") {
    const isContinuation = maxScore >= 20;
    const minWords = isContinuation ? 130 : 60;
    return {
      templateLabel: isContinuation ? "英语读后续写五档模板" : "英语应用文五档模板",
      paperStyle: "four_line_english",
      bandDefinitions: buildScaledEnglishFiveBandMatrix(
        maxScore,
        isContinuation ? ENGLISH_CONTINUATION_FIVE_BAND_MATRIX : ENGLISH_APPLICATION_FIVE_BAND_MATRIX
      ),
      globalDeductions: [
        {
          id: "gd_word_count",
          kind: "word_count_shortfall",
          description: `词数少于 ${minWords} 词酌情扣 2 分`,
          params: { minWords },
          maxDeduct: 2
        },
        {
          id: "gd_off_topic",
          kind: "off_topic_cap",
          description: isContinuation ? "偏离所给段落首句主线或抄袭原文降档封顶" : "偏离写作任务要点降档封顶",
          params: { capScore: Math.round(maxScore * 0.4) }
        }
      ]
    };
  }

  const subjectName = SUBJECT_UI_META[subject].displayName;
  const genericFourBands: readonly BandDefinition[] = [
    {
      bandId: "band_1",
      label: "一档（优秀）",
      minScore: 85,
      maxScore: 100,
      criteriaSummary: "紧扣题意与学科核心观点，论据充实准确，逻辑严密，表达规范流畅。"
    },
    {
      bandId: "band_2",
      label: "二档（良好）",
      minScore: 70,
      maxScore: 84,
      criteriaSummary: "符合题意，观点明确，结合材料较充分，结构完整，表述较清晰。"
    },
    {
      bandId: "band_3",
      label: "三档（一般）",
      minScore: 55,
      maxScore: 69,
      criteriaSummary: "基本符合题意，观点较浅或论证不够充分，结构基本完整。"
    },
    {
      bandId: "band_4",
      label: "四档（偏弱）",
      minScore: 0,
      maxScore: 54,
      criteriaSummary: "偏离题意或要点严重缺失，论证空洞，表述混乱。"
    }
  ];
  return {
    templateLabel: `${subjectName}默认四档模板`,
    paperStyle: "grid_800",
    bandDefinitions: buildScaledFourBandMatrix(maxScore, genericFourBands),
    globalDeductions: [
      {
        id: "gd_word_count",
        kind: "word_count_shortfall",
        description: "作答字数明显不足按档下调或酌情扣分",
        maxDeduct: Math.min(4, Math.max(1, Math.round(maxScore * 0.15)))
      },
      {
        id: "gd_off_topic",
        kind: "off_topic_cap",
        description: "明显偏题按四档封顶",
        params: { capScore: Math.round(maxScore * 0.5) }
      }
    ]
  };
}

/**
 * Applies the subject's default essay band matrix and global deductions onto all subquestions
 * missing a four-band matrix, preserving existing scorePoints so rubric score integrity holds.
 */
export function applyDefaultEssayBandsToRubric(rubric: Rubric): {
  rubric: Rubric;
  templateLabel: string;
} {
  const effectiveSubject: SubjectId = rubric.subject ?? DEFAULT_SUBJECT_ID;
  const firstMax = rubric.subquestions[0]?.maxScore ?? rubric.totalScore;
  const primaryTemplate = buildDefaultEssayBandTemplate(effectiveSubject, firstMax);
  const nextSubquestions: SubquestionRubric[] = rubric.subquestions.map((sq) => {
    if (sq.bandDefinitions && sq.bandDefinitions.length >= 4) {
      return {
        ...sq,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "band_matrix"
      };
    }
    const tpl = buildDefaultEssayBandTemplate(effectiveSubject, sq.maxScore);
    return {
      ...sq,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      bandDefinitions: tpl.bandDefinitions,
      globalDeductions: sq.globalDeductions && sq.globalDeductions.length > 0
        ? sq.globalDeductions
        : tpl.globalDeductions
    };
  });

  return {
    templateLabel: primaryTemplate.templateLabel,
    rubric: {
      ...rubric,
      subject: effectiveSubject,
      gradingParadigm: "rubric_band_essay",
      paperStyle: rubric.paperStyle ?? primaryTemplate.paperStyle,
      subquestions: nextSubquestions
    }
  };
}
