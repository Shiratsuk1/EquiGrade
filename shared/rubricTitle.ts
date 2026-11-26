import { parseChineseNumber, parseQuestionNumber } from "./pipelineSetup.js";
import type { QuestionType } from "./types.js";

export interface RubricTitleMaterialSources {
  /** 教师在新建页显式填写的题号提示（最高优先级）。 */
  explicitQuestionNumber?: string | number;
  /** 模型从题干/答案原图或文本中提取的题号。 */
  modelQuestionNumber?: string | number;
  /** 模型忠实转录的完整题干原文。 */
  recognizedQuestionText?: string;
  /** 教师输入的题目原文。 */
  questionText?: string;
  /** 教师输入的参考答案与评分标准文本。 */
  referenceText?: string;
  /** 小问 ID 或标题列表（用于从如 "11-1"、"第11题第1空"、"16(1)" 中兜底提取主题号）。 */
  subquestionHints?: readonly string[];
  /** 当前内嵌阅卷网页（智学网/睿芽云）识别到的题号上下文（当裁剪图缺失题号时兜底）。 */
  pageQuestionLabel?: string;
}

export interface FallbackTopicSummaryInput {
  recognizedQuestionText?: string;
  questionText?: string;
  referenceText?: string;
  questionType?: QuestionType;
  totalScore?: number;
  subquestions?: ReadonlyArray<{
    id?: string;
    title?: string;
    finalAnswers?: ReadonlyArray<{ label?: string; expression?: string }>;
    scorePoints?: ReadonlyArray<{ title?: string; description?: string }>;
  }>;
}

export interface ComposeCanonicalRubricTitleInput extends RubricTitleMaterialSources, FallbackTopicSummaryInput {
  /** 模型输出的考察内容简要总结（不含题号）。 */
  modelTopicSummary?: string;
  /** 模型或现有草稿中的原始标题。 */
  rawTitle?: string;
}

const VALID_QUESTION_NUMBER_MIN = 1;
const VALID_QUESTION_NUMBER_MAX = 200;
const MAX_TOPIC_SUMMARY_LENGTH = 48;

const PLACEHOLDER_INPUT_TEXTS = new Set([
  "略",
  "无",
  "暂无",
  "见图",
  "见图片",
  "题目见图",
  "答案见图",
  "题目文字见题目图片",
  "参考答案与评分标准见图片",
  "（无补充题目文字，请直接读取题目图片）",
  "（以当前评分标准为准）"
]);

const DEGENERATE_SUMMARY_EXACT = new Set([
  "",
  "略",
  "无",
  "暂无",
  "未知",
  "未命名",
  "物理",
  "物理题",
  "物理试题",
  "物理题目",
  "物理试卷",
  "物理综合题",
  "物理解答题",
  "物理计算题",
  "物理实验题",
  "物理选择题",
  "物理填空题",
  "高中物理",
  "高中物理题",
  "高中物理试题",
  "高中物理题目",
  "高一物理",
  "高一物理题",
  "高一物理试题",
  "高二物理",
  "高二物理题",
  "高二物理试题",
  "高三物理",
  "高三物理题",
  "高三物理试题",
  "试题",
  "题目",
  "解答题",
  "计算题",
  "实验题",
  "选择题",
  "单选题",
  "多选题",
  "填空题",
  "综合题",
  "评分标准",
  "物理评分标准",
  "参考答案",
  "参考答案与评分标准",
  "原子评分规则",
  "题目文字见题目图片",
  "参考答案与评分标准见图片"
]);

const GENERIC_POINT_OR_LABEL_TERMS = new Set([
  "",
  "略",
  "无",
  "结果",
  "最终结果",
  "计算结果",
  "答案",
  "最终答案",
  "参考答案",
  "选项",
  "选择题答案",
  "选择题判断",
  "选项选择",
  "公式",
  "列式",
  "代入",
  "代入数据",
  "过程",
  "说明",
  "文字说明",
  "作图",
  "作出图像"
]);

function toValidQuestionNumber(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isInteger(value)) return undefined;
  if (value < VALID_QUESTION_NUMBER_MIN || value > VALID_QUESTION_NUMBER_MAX) return undefined;
  return value;
}

export function isPlaceholderMaterialText(text: string | undefined): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_INPUT_TEXTS.has(trimmed)) return true;
  // 诸如“两分一空”、“每空2分”、“共6分”等纯赋分备注，属于分值提示而非题干物理内容
  if (/^(?:每空|一空|各)?\s*[0-9一二两三四五六七八九十.]+\s*分(?:\s*[一每]?\s*[空问])?$/u.test(trimmed)) {
    return true;
  }
  if (/^[0-9一二两三四五六七八九十.]+\s*分\s*[一每]\s*[空问]$/u.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * 解析纯数字、中文题号或带“第X题/11.”外壳的题号字符串（排除4位年份与越界数字）。
 */
export function parseLooseQuestionNumber(raw: string | number | undefined): number | undefined {
  if (typeof raw === "number") return toValidQuestionNumber(Math.trunc(raw));
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim();
  if (!cleaned) return undefined;

  if (/^\d{1,3}$/.test(cleaned)) {
    return toValidQuestionNumber(parseInt(cleaned, 10));
  }
  const chinesePure = parseChineseNumber(cleaned);
  if (chinesePure !== undefined) {
    return toValidQuestionNumber(chinesePure);
  }
  return toValidQuestionNumber(parseQuestionNumber(cleaned));
}

const LEADING_NON_QUESTION_FOLLOWING_RE = /^(?:(?:m\/s\^?2?|m\/s|km\/h|cm\/s|N\/m|kg|mg|cm|mm|km|ms|us|ns|kV|mV|kA|mA|kW|mW|kJ|mJ|kN|mN|kPa|MPa|Pa|Hz|kHz|MHz|GHz|eV|MeV|rad|mol|Wb|Ω|°C|℃|m|s|g|N|J|W|V|A|C|T|K|L|h|min)(?![A-Za-z])|(?:月|日|号|年|届|班|级|分|秒|米|厘米|毫米|千米|克|千克|牛|焦|瓦|伏|安|欧|赫|度|倍|个|次|名|人|组|套|份|空|问|步|条|项|页|张))/u;

/**
 * 从多行题干或参考答案正文中提取主大题/小题题号：
 * - 自动跳过“一、单项选择题”“三、解答题（28分）”等大题分栏标题；
 * - 排除小数（如 3.14）、物理单位（如 10 m/s、5 kg）与日期/年级量词（月/日/年/届/班）；
 * - 拒绝将多行“1. xxx \n 2. xxx”采分步序号误判为“第 1 题”。
 */
export function extractQuestionNumberFromBodyText(
  text: string | undefined,
  options: { isReferenceText?: boolean } = {}
): number | undefined {
  if (!text || isPlaceholderMaterialText(text)) return undefined;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;

  // 若是参考答案文本且出现了从 1 开始递增的列表（1. ... / 2. ...），通常是评分细则条目而非试卷第 1 题
  const leadingNumbers = lines
    .map((line) => line.match(/^(\d{1,3})\s*(?:\.(?!\d)|[．、])/)?.[1])
    .filter((item): item is string => Boolean(item))
    .map((item) => parseInt(item, 10));
  const looksLikeSequentialStepList = Boolean(
    options.isReferenceText
    && leadingNumbers.length >= 2
    && leadingNumbers[0] === 1
    && leadingNumbers[1] === 2
  );

  for (const line of lines.slice(0, 6)) {
    // 跳过“一、选择题”“三、解答题（28分）”等试卷大栏标题
    if (/^[一二三四五六七八九十]+\s*[、.．]\s*(?:本题|单选|多选|选择|实验|填空|解答|计算|选考|非选择)/u.test(line)) {
      continue;
    }

    const explicitMatch = line.match(/第\s*(\d{1,3})\s*题/)
      ?? line.match(/题号\s*[：:\s]\s*(\d{1,3})\b/);
    if (explicitMatch) {
      const parsed = toValidQuestionNumber(parseInt(explicitMatch[1], 10));
      if (parsed !== undefined) return parsed;
    }

    const chineseExplicit = line.match(/第\s*([一二两三四五六七八九十]+)\s*题/);
    if (chineseExplicit) {
      const parsed = toValidQuestionNumber(parseChineseNumber(chineseExplicit[1]));
      if (parsed !== undefined) return parsed;
    }

    if (!looksLikeSequentialStepList) {
      // 匹配行首 "11. 如图所示"、"16．（16分）"、"15（10分）"、"11(1)"，严格排除小数、物理单位与月/日/年/届/班
      const lineStartMatch = line.match(/^(\d{1,3})(?:\s*(?:\.(?!\d)|[．、])|\s*(?=[（(]\s*\d+\s*[分）)]))/)
        ?? line.match(/^(?:【\s*)?(\d{1,3})\s*】/);
      if (lineStartMatch) {
        const afterNumber = line.slice(lineStartMatch[1].length).trimStart();
        if (!LEADING_NON_QUESTION_FOLLOWING_RE.test(afterNumber)) {
          const parsed = toValidQuestionNumber(parseInt(lineStartMatch[1], 10));
          if (parsed !== undefined) return parsed;
        }
      }
    }
  }
  return undefined;
}

function extractQuestionNumberFromSubquestionHints(hints: readonly string[] | undefined): number | undefined {
  if (!hints?.length) return undefined;
  const extracted = new Set<number>();
  const compoundHints: Array<{ prefix: number; sep: string; raw: string }> = [];

  for (const raw of hints) {
    const text = raw.trim();
    if (!text) continue;
    // 明确带“第11题”字样
    const explicit = text.match(/第\s*(\d{1,3})\s*题/);
    if (explicit) {
      const num = toValidQuestionNumber(parseInt(explicit[1], 10));
      if (num !== undefined) return num;
    }
    // 形如 "11-1", "11_1", "16(1)", "16（1）"
    const compound = text.match(/^(\d{1,3})\s*([-_]|[（(])\s*\d+\s*(?:[）)])?$/);
    if (compound) {
      const sep = compound[2]!;
      const hasParen = sep === "(" || sep === "（";
      if (hasParen && !/[）)]$/.test(text)) continue;
      if (!hasParen && /[）)]$/.test(text)) continue;
      const num = toValidQuestionNumber(parseInt(compound[1]!, 10));
      if (num !== undefined) {
        extracted.add(num);
        compoundHints.push({ prefix: num, sep, raw: text });
      }
    }
  }

  // 兼容 [id, title] 混合列表（仅统计符合复合题号形态的提示项），
  // 同时保护 1_1 / 2_1 / 2_2 / 3_1 / 4_1 等小问分空编号（prefix < 5 不误判为试卷第 2 题）。
  if (extracted.size === 1 && compoundHints.length >= 2) {
    const candidate = [...extracted][0]!;
    if (candidate >= 5) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * 按严格优先级解析本题题号：
 * 1. 教师手动填写的题号提示 -> 2. 原题/答案材料自身印刷题号（模型提取 + 正则核实）
 * -> 3. 小问复合题号前缀 -> 4. 内嵌阅卷网页当前题号兜底（适配裁掉题号的截图）。
 */
export function resolveRubricQuestionNumber(sources: RubricTitleMaterialSources): number | undefined {
  const fromExplicit = parseLooseQuestionNumber(sources.explicitQuestionNumber);
  if (fromExplicit !== undefined) return fromExplicit;

  const fromRecognized = extractQuestionNumberFromBodyText(sources.recognizedQuestionText);
  const fromQuestionText = extractQuestionNumberFromBodyText(sources.questionText);
  const fromModel = parseLooseQuestionNumber(sources.modelQuestionNumber);

  // 原题正文明确印刷的题号优先（防止模型偶发把“(20分)”或大题号填进 modelQuestionNumber）
  if (fromRecognized !== undefined) return fromRecognized;
  if (fromQuestionText !== undefined) return fromQuestionText;
  if (fromModel !== undefined) return fromModel;

  const fromReferenceText = extractQuestionNumberFromBodyText(sources.referenceText, { isReferenceText: true });
  if (fromReferenceText !== undefined) return fromReferenceText;

  const fromSubquestions = extractQuestionNumberFromSubquestionHints(sources.subquestionHints);
  if (fromSubquestions !== undefined) return fromSubquestions;

  return parseQuestionNumber(sources.pageQuestionLabel);
}

function stripInlineLatexForPlainTitle(value: string): string {
  let out = value
    .replace(/\$\$([^$]+)\$\$/g, "$1")
    .replace(/\$([^$]+)\$/g, "$1")
    .replace(/\\(?:left|right|,|;|!|quad|qquad)\b/g, "");

  const wrapComposite = (part: string) => {
    const t = part.trim();
    return /[+\-\s]/.test(t) && !(t.startsWith("(") && t.endsWith(")")) ? `(${t})` : t;
  };

  for (let pass = 0; pass < 4; pass += 1) {
    const prev = out;
    out = out
      .replace(/\\(?:mathrm|text|mathbf|mathit|mathsf|textrm)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_m, num: string, den: string) => `${wrapComposite(num)}/${wrapComposite(den)}`)
      .replace(/\\sqrt\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, (_m, idx: string, body: string) => `${idx.trim()}√(${body.trim()})`)
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_m, body: string) => {
        const inner = body.trim();
        return /^[A-Za-z0-9]+$/.test(inner) ? `√${inner}` : `√(${inner})`;
      });
    if (out === prev) break;
  }

  return out
    .replace(/\\times\b/g, "×")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\Delta\b/g, "Δ")
    .replace(/\\mu\b/g, "μ")
    .replace(/\\theta\b/g, "θ")
    .replace(/\\alpha\b/g, "α")
    .replace(/\\beta\b/g, "β")
    .replace(/\\gamma\b/g, "γ")
    .replace(/\\omega\b/g, "ω")
    .replace(/\\pi\b/g, "π")
    .replace(/\\lambda\b/g, "λ")
    .replace(/\\rho\b/g, "ρ")
    .replace(/\\sigma\b/g, "σ")
    .replace(/\\(?:varphi|phi)\b/g, "φ")
    .replace(/\\(?:varepsilon|epsilon)\b/g, "ε")
    .replace(/\\circ\b/g, "°")
    .replace(/\\pm\b/g, "±")
    .replace(/[{}]/g, "");
}

/**
 * 清洗题目考察内容简要总结：剥离重复题号、年级/学科/题型套话前缀、裸 LaTeX 命令与首尾标点。
 */
export function sanitizeRubricTopicSummary(raw: string | undefined): string {
  if (!raw) return "";
  let text = stripInlineLatexForPlainTitle(raw)
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  if (!text) return "";

  for (let pass = 0; pass < 5; pass += 1) {
    const previous = text;
    // 1. 剥离包裹式或前置题号（如 "【第11题】"、"第11题："、"11."、"11．"、"11、"、"题号：11"、"Q11"）
    text = text
      .replace(/^(?:【\s*第?\s*[0-9一二两三四五六七八九十]+\s*题?\s*】|\[\s*\d{1,3}\s*\])\s*[：:·•\-—\s]*/u, "")
      .replace(/^第\s*[0-9一二两三四五六七八九十]+\s*题\s*[：:·•\-—.．、\s]*/u, "")
      .replace(/^题号\s*[：:]?\s*\d{1,3}\s*[：:·•\-—.．、\s]*/u, "")
      .replace(/^(?:No\.?|Q|T)\s*\d{1,3}\b\s*[：:·•\-—.．、\s]*/iu, "")
      .replace(/^\d{1,3}\s*(?:\.(?!\d)|[．、:：·•])\s*/u, "")
      .trim();

    // 2. 剥离带冒号/破折号/间隔号的年级学科题型废话前缀（如“高三物理解答题：”、“物理实验题 · ”、“计算题——”）
    text = text
      .replace(
        /^(?:(?:高[一二三中]|初[一二三中])\s*)?(?:物理(?:学科|科)?\s*)?(?:解答题|计算题|综合计算题|压轴题|实验题|实验探究题|选择题|单选题|单项选择题|多选题|多项选择题|填空题|选考题|非选择题|综合题|试题|题目|评分标准|参考答案)\s*[：:·•—－-]+/u,
        ""
      )
      .trim();

    // 3. 剥离无冒号但带明确学段前缀的“高一物理 / 高三物理 / 高中物理”（仅当剩余核心总结 >= 4 个字符时剥离）
    const gradePrefixMatch = text.match(/^(?:高[一二三中]|初[一二三中])\s*物理(?:学科)?\s*(.+)$/u);
    if (gradePrefixMatch && gradePrefixMatch[1].trim().length >= 4) {
      text = gradePrefixMatch[1].trim();
    }

    // 4. 剥离末尾冗余“评分标准 / 评分细则 / 参考答案”尾巴
    const suffixCleaned = text.replace(/(?:的)?(?:原子化规则|原子评分规则|评分标准|评分细则|赋分标准|参考答案)$/u, "").trim();
    if (suffixCleaned.length >= 4) {
      text = suffixCleaned;
    }

    if (text === previous) break;
  }

  // 收敛中文标点两侧多余空格并移除首尾标点
  text = text
    .replace(/\s*([、，,与及和])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/^[：:·•\-—.．、，,；;。]+|[：:·•\-—.．、，,；;。]+$/gu, "")
    .trim();

  if (text.length > MAX_TOPIC_SUMMARY_LENGTH) {
    const windowSlice = text.slice(0, MAX_TOPIC_SUMMARY_LENGTH);
    const boundaryMatch = windowSlice.match(/^(.{14,})[、，,与及和][^、，,与及和]*$/u);
    const truncated = boundaryMatch
      ? boundaryMatch[1]
      : windowSlice.replace(/[、，,与及和\s]+$/u, "");
    text = truncated || windowSlice;
  }

  return text;
}

/**
 * 判断考察内容简要总结是否退化为空泛套话、提示词复读或空串。
 */
export function isDegenerateTopicSummary(summary: string | undefined): boolean {
  if (!summary) return true;
  if (/拆成原子评分规则|原子化规则|原子评分规则|评分标准结构化工具/.test(summary)) return true;
  const cleaned = sanitizeRubricTopicSummary(summary);
  if (!cleaned || cleaned.length < 2) return true;
  if (DEGENERATE_SUMMARY_EXACT.has(cleaned)) return true;
  if (isPlaceholderMaterialText(cleaned)) return true;
  if (/^(?:第\s*[0-9一二两三四五六七八九十]+\s*题|\d{1,3})$/u.test(cleaned)) return true;
  if (/^(?:高[一二三中]|初[一二三中])?\s*物理\s*(?:试题|题目|试卷|综合题|解答题|实验题|选择题|填空题)?$/u.test(cleaned)) {
    return true;
  }
  if (/^(?:题目|试题|试卷|原题|参考|答案|评分|标准|细则|[与及和的\s])+$/u.test(cleaned)) {
    return true;
  }
  return false;
}

function cleanSemanticPhrase(raw: string | undefined): string {
  if (!raw) return "";
  const cleaned = sanitizeRubricTopicSummary(raw)
    .replace(/^(?:\(\d+\)|（\d+）|第\s*\d+\s*[问空])\s*[：:·•\s]*/u, "")
    .replace(/^(?:第\s*\d+\s*空|第\s*\(\d+\)\s*空)\s*[：:·•\s]*/u, "")
    .replace(/(?:大小|数值|的值|计算结果|结果|表达式|公式|答案)$/u, "")
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 18) return "";
  if (GENERIC_POINT_OR_LABEL_TERMS.has(cleaned)) return "";
  if (/^第\s*\d+\s*[空问]/u.test(cleaned) || /^\(\d+\)$/.test(cleaned)) return "";
  return cleaned;
}

/**
 * 当模型未给出有效考察总结（或仅上传纯答案窄条图）时，从题干引号主题、小问物理量标签或结构特征确定性提炼总结。
 */
export function deriveFallbackTopicSummary(input: FallbackTopicSummaryInput): string {
  const stemCandidates = [input.recognizedQuestionText, input.questionText]
    .filter((item): item is string => Boolean(item && !isPlaceholderMaterialText(item)));

  for (const stem of stemCandidates) {
    // 1. 实验题常见“探究……” / “测定……” / “验证……” / “研究……”书名号或双引号主题
    const quotedExp = stem.match(/[“"《]((?:探究|测定|测量|验证|研究|描绘|观察|用)[^”"》]{3,22})[”"》]/u);
    if (quotedExp) {
      const core = sanitizeRubricTopicSummary(quotedExp[1]);
      if (!isDegenerateTopicSummary(core)) {
        return core.endsWith("实验") ? core : `${core}实验`;
      }
    }
  }

  // 2. 从各小问的物理量 label / 评分点标题提炼核心考查物理量
  const phrases: string[] = [];
  const seen = new Set<string>();
  const pushPhrase = (candidate: string | undefined) => {
    const phrase = cleanSemanticPhrase(candidate);
    if (!phrase || seen.has(phrase)) return;
    seen.add(phrase);
    phrases.push(phrase);
  };

  for (const sub of input.subquestions ?? []) {
    pushPhrase(sub.title);
    for (const ans of sub.finalAnswers ?? []) {
      pushPhrase(ans.label);
    }
    for (const pt of sub.scorePoints ?? []) {
      pushPhrase(pt.title);
    }
  }

  if (phrases.length >= 2) {
    const joined = `${phrases.slice(0, 3).join("、")}综合计算`;
    const sanitized = sanitizeRubricTopicSummary(joined);
    if (!isDegenerateTopicSummary(sanitized)) return sanitized;
  } else if (phrases.length === 1) {
    const single = sanitizeRubricTopicSummary(`${phrases[0]}分析与计算`);
    if (!isDegenerateTopicSummary(single)) return single;
  }

  // 3. 从题干首句提取关键物理对象与运动/场特征词
  if (stemCandidates.length > 0) {
    const plainStem = stripInlineLatexForPlainTitle(stemCandidates[0])
      .replace(/^(?:[一二三四五六七八九十]+[、.．][^\n]*\n)?\s*(?:第\s*\d+\s*题|\d{1,3}\s*[.．、])?\s*(?:[（(]\s*\d+\s*分\s*[）)])?\s*/u, "");
    const physicsKeywords = [
      "平抛运动", "圆周运动", "圆弧轨道", "传送带", "弹簧", "单摆", "悬绳", "板块模型", "弹性碰撞", "动量守恒",
      "机械能守恒", "动能定理", "牛顿运动定律", "万有引力", "天体运动", "人造卫星", "静电场", "带电粒子",
      "电容器", "恒定电流", "闭合电路", "磁场", "洛伦兹力", "安培力", "电磁感应", "导体棒", "交变电流",
      "理想变压器", "光电效应", "核反应", "半衰期", "理想气体", "热力学", "机械波", "简谐运动", "光的折射", "双缝干涉"
    ].filter((kw) => plainStem.includes(kw));
    if (physicsKeywords.length >= 2) {
      return `${physicsKeywords.slice(0, 3).join("、")}综合问题`;
    }
    if (physicsKeywords.length === 1) {
      return `${physicsKeywords[0]}分析与计算`;
    }
  }

  // 4. 终极结构化兜底（仅上传了无题干纯答案条如“11. 2:1 6 18”时，生成含空数与总分的区分性描述，杜绝重名“第11题”）
  const subCount = input.subquestions?.length ?? 0;
  const scoreSuffix = typeof input.totalScore === "number" && input.totalScore > 0 ? `·${input.totalScore}分` : "";
  if (input.questionType === "small") {
    const allChoice = Boolean(
      subCount > 0
      && input.subquestions?.every((sub) =>
        sub.finalAnswers?.length
        && sub.finalAnswers.every((ans) => /^[A-D]{1,4}$/i.test((ans.expression ?? "").trim()))
      )
    );
    if (allChoice) {
      return `客观选择小题（共${subCount}问${scoreSuffix}）`;
    }
    return subCount > 0 ? `填空小题（共${subCount}空${scoreSuffix}）` : "物理填空与实验小题";
  }
  return subCount > 0 ? `物理综合解答题（共${subCount}问${scoreSuffix}）` : "物理综合解答题";
}

/**
 * 合成严格符合规范的题目/评分标准名称：`题号.题目考察内容的简要总结`
 * 例如：`11.悬绳摆动、传送带传动与平抛落圆弧综合问题`
 */
export function composeCanonicalRubricTitle(input: ComposeCanonicalRubricTitleInput): string {
  const rawTitleNum = extractQuestionNumberFromBodyText(input.rawTitle);
  const questionNumber = resolveRubricQuestionNumber({
    ...input,
    modelQuestionNumber: input.modelQuestionNumber ?? rawTitleNum
  });

  const fromTopicField = sanitizeRubricTopicSummary(input.modelTopicSummary);
  const fromRawTitle = sanitizeRubricTopicSummary(input.rawTitle);

  const summary = !isDegenerateTopicSummary(fromTopicField)
    ? fromTopicField
    : !isDegenerateTopicSummary(fromRawTitle)
      ? fromRawTitle
      : deriveFallbackTopicSummary(input);

  if (questionNumber !== undefined) {
    return `${questionNumber}.${summary}`;
  }
  return summary;
}

/**
 * 规范化用户在输入框手动编辑或保存时的标题格式（如将全角点“11．xxx”或“第11题：xxx”一键转为“11.xxx”）。
 */
export function normalizeUserEditedRubricTitle(rawTitle: string, fallbackSources?: ComposeCanonicalRubricTitleInput): string {
  const trimmed = rawTitle.trim();
  if (!trimmed) {
    return fallbackSources ? composeCanonicalRubricTitle(fallbackSources) : "";
  }
  const directLeading = trimmed.match(/^(\d{1,3})\s*(?:\.(?!\d)|[．、:：])\s*(.+)$/u)
    ?? trimmed.match(/^第\s*(\d{1,3})\s*题\s*[.．、:：·•\-—\s]+(.+)$/u);
  if (directLeading) {
    const qNum = toValidQuestionNumber(parseInt(directLeading[1], 10));
    const summary = sanitizeRubricTopicSummary(directLeading[2]);
    if (qNum !== undefined && summary) {
      return `${qNum}.${summary}`;
    }
  }
  return fallbackSources
    ? composeCanonicalRubricTitle({ ...fallbackSources, rawTitle: trimmed })
    : trimmed;
}

/**
 * 校验当前标题是否严格满足 `题号.题目考察内容的简要总结`（如 `11.悬绳摆动、传送带传动与平抛落圆弧综合问题`）。
 */
export function isCanonicalRubricTitle(title: string | undefined): boolean {
  if (!title) return false;
  const trimmed = title.trim();
  const match = trimmed.match(/^(\d{1,3})\.([^\s.．、:：].+)$/u);
  if (!match) return false;
  const qNum = toValidQuestionNumber(parseInt(match[1], 10));
  if (qNum === undefined) return false;
  return !isDegenerateTopicSummary(match[2]);
}
