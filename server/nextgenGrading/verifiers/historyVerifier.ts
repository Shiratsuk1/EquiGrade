import type { FinalAnswerRule, NextGenConflictTrigger, ScorePoint } from "../../../shared/types.js";
import { HISTORY_SUBJECT_PACK } from "../../../shared/subjectPacks/packs/history.js";
import type { PhysicsAnswerComparisonStatus } from "../../physicsAnswerEquivalence.js";
import type { SymbolicPrecheckSummary, SymbolicValueRelation } from "../types.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

type HistoryScorePoint = ScorePoint & {
  sourceRequirement?: "from_material" | "from_knowledge" | "combined";
  antiVerbatimCopy?: boolean;
};

type ExtendedTrigger =
  | NextGenConflictTrigger
  | "keypoint_hallucination_audit"
  | "band_score_inconsistency"
  | "word_count_threshold_audit";

function asConflictTrigger(trigger: ExtendedTrigger): NextGenConflictTrigger {
  return trigger as NextGenConflictTrigger;
}

const CJK_REGEX = /[\u4e00-\u9fff]/g;

export function normalizeCjkText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\s\u3000"'“”‘’《》〈〉「」『』()（）[\]【】{}<>.,，。、;；:：!！?？·—–\-…~]/g, "")
    .trim();
}

export function countCjkChars(raw: string): number {
  const matches = raw.match(CJK_REGEX);
  return matches ? matches.length : 0;
}

/**
 * Computes longest common contiguous substring length between two normalized strings.
 */
export function longestCommonSubstringLength(a: string, b: string): number {
  if (!a || !b) return 0;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  const prev = new Uint16Array(shorter.length + 1);
  let maxLen = 0;

  for (let i = 1; i <= longer.length; i += 1) {
    const chL = longer.charCodeAt(i - 1);
    for (let j = shorter.length; j >= 1; j -= 1) {
      if (chL === shorter.charCodeAt(j - 1)) {
        const nextLen = prev[j - 1]! + 1;
        prev[j] = nextLen;
        if (nextLen > maxLen) maxLen = nextLen;
      } else {
        prev[j] = 0;
      }
    }
  }
  return maxLen;
}

/**
 * Computes character n-gram containment of `query` inside `source`:
 * fraction of n-grams in `query` that appear in `source`.
 */
export function computeNgramContainment(query: string, source: string, n = 4): number {
  const q = normalizeCjkText(query);
  const s = normalizeCjkText(source);
  if (!q || !s) return 0;
  if (q.length < n) {
    return s.includes(q) ? 1 : 0;
  }
  const sourceGrams = new Set<string>();
  for (let i = 0; i <= s.length - n; i += 1) {
    sourceGrams.add(s.slice(i, i + n));
  }
  let hits = 0;
  const total = q.length - n + 1;
  for (let i = 0; i < total; i += 1) {
    if (sourceGrams.has(q.slice(i, i + n))) {
      hits += 1;
    }
  }
  return total > 0 ? hits / total : 0;
}

/**
 * Extracts historical source material passages from the question stem.
 * Strips question instructions such as "（1）根据材料一，概括……" so only source passages are compared.
 */
export function extractMaterialPassages(questionText?: string): string {
  if (!questionText || !questionText.trim()) return "";
  const lines = questionText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const kept: string[] = [];
  let inMaterialBlock = false;
  for (const line of lines) {
    if (/^材料[一二三四五六七八九十\d]?[:：]?/.test(line)) {
      inMaterialBlock = true;
      kept.push(line.replace(/^材料[一二三四五六七八九十\d]?[:：]?\s*/, ""));
      continue;
    }
    if (/^(?:[(（]\d+[)）]|\d+[.、])\s*(?:根据材料|结合所学|简述|概括|分析|指出|说明|评析|围绕|阅读材料)/.test(line)) {
      inMaterialBlock = false;
      continue;
    }
    if (inMaterialBlock || line.length >= 28) {
      if (!/(?:分[)）]|任答|据此|结合所学知识|概括|简析|说明理由)/.test(line)) {
        kept.push(line);
      }
    }
  }
  return kept.join("\n").trim();
}

export interface MaterialVerbatimCopyAudit {
  isVerbatimCopy: boolean;
  severity: "none" | "moderate" | "severe";
  longestContiguousChars: number;
  ngramContainment: number;
  studentNormalizedLength: number;
  reason: string;
}

/**
 * Detects mechanical verbatim copying of exam source materials on `from_material` summarization items.
 * Preserves legitimate short proper-noun citations and concise paraphrases.
 */
export function detectMaterialVerbatimCopy(
  studentText: string,
  materialText: string
): MaterialVerbatimCopyAudit {
  const normStudent = normalizeCjkText(studentText);
  const normMaterial = normalizeCjkText(materialText);
  if (normStudent.length < 12 || normMaterial.length < 20) {
    return {
      isVerbatimCopy: false,
      severity: "none",
      longestContiguousChars: 0,
      ngramContainment: 0,
      studentNormalizedLength: normStudent.length,
      reason: "文本长度不足以构成大段机械照抄判定。"
    };
  }

  const lcsLen = longestCommonSubstringLength(normStudent, normMaterial);
  const containment4 = computeNgramContainment(normStudent, normMaterial, 4);
  const contiguousRatio = lcsLen / normStudent.length;

  // Severe mechanical copying: long contiguous verbatim span (>=18 chars) or high ratio over a substantial answer
  if (
    (lcsLen >= 18 && containment4 >= 0.65)
    || (normStudent.length >= 20 && containment4 >= 0.78 && lcsLen >= 12)
    || (normStudent.length >= 16 && contiguousRatio >= 0.85 && lcsLen >= 14)
  ) {
    return {
      isVerbatimCopy: true,
      severity: "severe",
      longestContiguousChars: lcsLen,
      ngramContainment: Number(containment4.toFixed(3)),
      studentNormalizedLength: normStudent.length,
      reason: `检测到高度疑似机械照抄材料原文（连续重合 ${lcsLen} 字，4-gram 重合度 ${(containment4 * 100).toFixed(1)}%），未完成有效归纳概括。`
    };
  }

  // Moderate copy warning: partial long verbatim span without full synthesis
  if (
    (lcsLen >= 14 && containment4 >= 0.45)
    || (normStudent.length >= 24 && containment4 >= 0.58)
  ) {
    return {
      isVerbatimCopy: true,
      severity: "moderate",
      longestContiguousChars: lcsLen,
      ngramContainment: Number(containment4.toFixed(3)),
      studentNormalizedLength: normStudent.length,
      reason: `存在较长原句摘抄（连续重合 ${lcsLen} 字，4-gram 重合度 ${(containment4 * 100).toFixed(1)}%），需核查是否完成概括提炼。`
    };
  }

  return {
    isVerbatimCopy: false,
    severity: "none",
    longestContiguousChars: lcsLen,
    ngramContainment: Number(containment4.toFixed(3)),
    studentNormalizedLength: normStudent.length,
    reason: "未检测到机械大段照抄材料原文。"
  };
}

/**
 * Fine-grained historical event groups that frequently cause chronological anachronisms
 * even within the same broad era (e.g. 洋务运动 vs 戊戌变法 vs 辛亥革命).
 */
const DISTINCT_EVENT_SUBSCOPES: ReadonlyArray<{
  id: string;
  label: string;
  moduleId: string;
  markers: readonly string[];
}> = [
  {
    id: "yangwu_movement",
    label: "洋务运动（19世纪60-90年代）",
    moduleId: "modern_china_late_qing",
    markers: ["洋务运动", "中体西用", "自强求富", "江南制造总局", "轮船招商局", "汉阳铁厂", "北洋水师", "京师同文馆", "洋务派"]
  },
  {
    id: "wuxu_reform",
    label: "戊戌变法（1898年）",
    moduleId: "modern_china_late_qing",
    markers: ["戊戌变法", "百日维新", "维新变法", "康有为", "梁启超", "公车上书", "维新派", "君主立宪", "京师大学堂"]
  },
  {
    id: "xinhai_revolution",
    label: "辛亥革命（1911年）",
    moduleId: "modern_china_late_qing",
    markers: ["辛亥革命", "武昌起义", "同盟会", "三民主义", "资产阶级革命派", "推翻清政府", "中华民国成立", "临时约法"]
  },
  {
    id: "renaissance",
    label: "文艺复兴（14-17世纪）",
    moduleId: "world_modern_early",
    markers: ["文艺复兴", "人文主义", "但丁", "薄伽丘", "彼特拉克", "莎士比亚"]
  },
  {
    id: "reformation",
    label: "宗教改革（16世纪）",
    moduleId: "world_modern_early",
    markers: ["宗教改革", "马丁路德", "马丁·路德", "因信称义", "九十五条论纲", "加尔文"]
  },
  {
    id: "enlightenment",
    label: "启蒙运动（17-18世纪）",
    moduleId: "world_modern_early",
    markers: ["启蒙运动", "理性主义", "孟德斯鸠", "卢梭", "伏尔泰", "社会契约", "人民主权", "三权分立"]
  }
];

export interface HistoricalEraMatch {
  moduleIds: string[];
  moduleLabels: string[];
  eventSubscopeIds: string[];
  eventSubscopeLabels: string[];
  matchedKeywords: string[];
}

/**
 * Extracts chronological era/dynasty modules and fine-grained historical event subscopes from text.
 */
export function detectHistoricalEras(text: string): HistoricalEraMatch {
  const modules = HISTORY_SUBJECT_PACK.curriculumModules ?? [];
  const moduleIds: string[] = [];
  const moduleLabels: string[] = [];
  const matchedKeywords: string[] = [];

  for (const mod of modules) {
    const hits = mod.keywords.filter((kw) => text.includes(kw));
    if (hits.length > 0 || text.includes(mod.label)) {
      moduleIds.push(mod.id);
      moduleLabels.push(mod.label);
      matchedKeywords.push(...hits);
    }
  }

  const eventSubscopeIds: string[] = [];
  const eventSubscopeLabels: string[] = [];
  for (const sub of DISTINCT_EVENT_SUBSCOPES) {
    const hits = sub.markers.filter((m) => text.includes(m));
    if (hits.length > 0) {
      eventSubscopeIds.push(sub.id);
      eventSubscopeLabels.push(sub.label);
      matchedKeywords.push(...hits);
    }
  }

  return {
    moduleIds: [...new Set(moduleIds)],
    moduleLabels: [...new Set(moduleLabels)],
    eventSubscopeIds: [...new Set(eventSubscopeIds)],
    eventSubscopeLabels: [...new Set(eventSubscopeLabels)],
    matchedKeywords: [...new Set(matchedKeywords)]
  };
}

export interface ChronologyConsistencyResult {
  consistent: boolean;
  targetLabels: string[];
  studentLabels: string[];
  reason: string;
}

/**
 * Strips parenthetical illustrative examples such as "（如汉代张骞通西域、唐代玄奘…）"
 * so rubric examples are never misread as exclusive single-dynasty hard boundaries.
 */
export function stripIllustrativeExamples(text: string): string {
  return text
    .replace(/[（(]\s*(?:如|例如|比如|诸如|譬如|包括但不限于|例)[^）)]*[）)]/g, "")
    .replace(/(?:例如|比如|诸如)[:：]?[^。；;\n]+/g, "")
    .trim();
}

function isBroadOpenSurveyScope(text: string): boolean {
  return /(?:中国古代史|古代史|中国近代史|中国现代史|中国史|世界史|中外历史|中外史实|古今中外)/.test(text);
}

/**
 * Verifies whether student historical facts align with the rubric's chronological/spatial scope.
 * Flags clear cross-dynasty / cross-period anachronisms (e.g. citing Tang Three-Departments for Ming-Qing,
 * or citing Yangwu Movement for Wuxu Reform).
 */
export function auditHistoricalChronologyConsistency(params: {
  targetScopeText: string;
  studentEvidenceText: string;
}): ChronologyConsistencyResult {
  const cleanedTargetScope = stripIllustrativeExamples(params.targetScopeText);
  const target = detectHistoricalEras(cleanedTargetScope);
  const student = detectHistoricalEras(params.studentEvidenceText);

  if (
    (target.moduleIds.length === 0 && target.eventSubscopeIds.length === 0)
    || (student.moduleIds.length === 0 && student.eventSubscopeIds.length === 0)
    || (isBroadOpenSurveyScope(cleanedTargetScope) && target.moduleIds.length === 0 && target.eventSubscopeIds.length === 0)
  ) {
    return {
      consistent: true,
      targetLabels: target.moduleLabels,
      studentLabels: student.moduleLabels,
      reason: "未触发明确跨时空朝代冲突。"
    };
  }

  // Fine-grained event mismatch within the same broad era (e.g. 洋务运动 vs 戊戌变法)
  if (target.eventSubscopeIds.length === 1 && student.eventSubscopeIds.length > 0) {
    const targetSub = target.eventSubscopeIds[0]!;
    const hasTargetSub = student.eventSubscopeIds.includes(targetSub);
    if (!hasTargetSub) {
      return {
        consistent: false,
        targetLabels: target.eventSubscopeLabels,
        studentLabels: student.eventSubscopeLabels,
        reason: `史实时空事件张冠李戴：目标指向「${target.eventSubscopeLabels.join("、")}」，卷面证据落入「${student.eventSubscopeLabels.join("、")}」。`
      };
    }
  }

  // Broad dynasty/period mismatch: student exclusively cites incompatible era(s)
  if (target.moduleIds.length > 0 && student.moduleIds.length > 0) {
    const overlap = student.moduleIds.filter((id) => target.moduleIds.includes(id));
    if (overlap.length === 0) {
      return {
        consistent: false,
        targetLabels: target.moduleLabels,
        studentLabels: student.moduleLabels,
        reason: `时空朝代错位：题目/评分点限定「${target.moduleLabels.join("、")}」，卷面所引史实属于「${student.moduleLabels.join("、")}」。`
      };
    }
  }

  return {
    consistent: true,
    targetLabels: target.moduleLabels,
    studentLabels: student.moduleLabels,
    reason: "时空朝代与史实归属一致。"
  };
}

export interface HistoryEssayStructureAudit {
  hasExplicitThesis: boolean;
  thesisIsVagueTopicOnly: boolean;
  thesisSentence: string;
  historicalFactAnchors: string[];
  analysisConnectorCount: number;
  hasConclusion: boolean;
  conclusionRepeatsThesis: boolean;
  wordCount: number;
  recommendedCapScore?: number;
  issues: Array<{
    code:
      | "missing_thesis"
      | "vague_thesis"
      | "pure_facts_no_analysis"
      | "pure_slogans_no_facts"
      | "single_dimension_evidence"
      | "missing_conclusion"
      | "repetitive_conclusion"
      | "word_count_boundary"
      | "word_count_floor";
    severity: "warning" | "review_required" | "cap_score";
    message: string;
    capMaxScore?: number;
  }>;
}

const THESIS_MARKER_REGEX = /^(?:论题|观点|主题|立论|中心论点|标题)\s*[:：]\s*(.+)$/;
const THESIS_JUDGEMENT_VERB_REGEX =
  /(?:推动|促进|加速|决定|影响|反映|体现|表明|说明|源于|导致|重塑|奠定|演变|转型|交互|互动|顺应|制约|打破|确立|形成|塑造|深化|离不开|密不可分|是.+的(?:必然|重要|关键|根本|产物|体现|动力|基础))/;
const VAGUE_TOPIC_ONLY_REGEX = /^(?:论|谈|浅析|浅谈|简论|关于)?[\u4e00-\u9fff]{2,14}(?:的?(?:交流|发展|演变|变迁|影响|历史|进程|关系|制度|经济|文化|思想|改革|战争))?$/;

const HISTORICAL_ANALYSIS_CONNECTORS = [
  "因此", "因而", "从而", "可见", "由此可见", "这说明", "表明", "反映了", "体现了",
  "推动了", "促进了", "加速了", "导致了", "奠定了", "打破了", "顺应了", "根源在于",
  "一方面", "另一方面", "不仅", "而且", "从本质上看", "实质上", "综上", "归根结底"
] as const;

const CONCLUSION_MARKERS = [
  "综上所述", "总之", "由此可见", "综上", "总而言之", "因此可以说", "概而言之", "历史表明", "历史告诉我们", "放眼当下", "启示"
] as const;

export interface HistoryEssayAuditOptions {
  /** Whether the rubric declares an explicit word_count_shortfall global deduction rule. */
  hasExplicitWordCountRule?: boolean;
  minWords?: number;
  auditMarginWords?: number;
  floorCapWords?: number;
  floorCapMaxScore?: number;
}

/**
 * Audits the 3-part structure of an open-ended history essay (typically 12-point 历史小论文 / 观点论述题):
 * 1) Explicit defensible thesis (vs missing or vague topic-only title -> hard cap)
 * 2) Multi-dimensional evidence-analysis coupling (史论结合: >=2 distinct facts + causal analysis)
 * 3) Conclusion elevation (not mechanically duplicating the opening thesis)
 */
export function auditHistoryEssayStructure(
  transcription: string,
  maxScore = 12,
  options?: HistoryEssayAuditOptions
): HistoryEssayStructureAudit {
  const trimmed = transcription.trim();
  const wordCount = countCjkChars(trimmed);
  const paragraphs = trimmed
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const sentences = trimmed
    .split(/[。！？!?\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const firstSegment = paragraphs[0] ?? sentences[0] ?? "";
  let thesisSentence = "";
  let hasExplicitThesis = false;
  let thesisIsVagueTopicOnly = false;

  const markerMatch = THESIS_MARKER_REGEX.exec(firstSegment);
  if (markerMatch) {
    thesisSentence = markerMatch[1]!.trim();
    if (THESIS_JUDGEMENT_VERB_REGEX.test(thesisSentence) && countCjkChars(thesisSentence) >= 8) {
      hasExplicitThesis = true;
    } else if (thesisSentence.length > 0) {
      thesisIsVagueTopicOnly = true;
    }
  } else if (sentences.length > 0) {
    const opening = sentences[0]!;
    if (THESIS_JUDGEMENT_VERB_REGEX.test(opening) && countCjkChars(opening) >= 8 && countCjkChars(opening) <= 65) {
      thesisSentence = opening;
      hasExplicitThesis = true;
    } else if (VAGUE_TOPIC_ONLY_REGEX.test(normalizeCjkText(opening)) && countCjkChars(opening) <= 18) {
      thesisSentence = opening;
      thesisIsVagueTopicOnly = true;
    }
  }

  // Detect concrete historical fact anchors across curriculum modules + explicit year/century citations
  const eraMatches = detectHistoricalEras(trimmed);
  const yearMatches = trimmed.match(/(?:公元前?\d{1,4}年|\d{1,2}世纪(?:前期|中期|后期|末|初)?)/g) ?? [];
  const historicalFactAnchors = [...new Set([...eraMatches.matchedKeywords, ...yearMatches])];

  // Count distinct analytical connectors
  let analysisConnectorCount = 0;
  for (const conn of HISTORICAL_ANALYSIS_CONNECTORS) {
    if (trimmed.includes(conn)) {
      analysisConnectorCount += 1;
    }
  }

  // Detect conclusion & check mechanical repetition of opening thesis
  const lastSegment = paragraphs.length >= 2
    ? paragraphs[paragraphs.length - 1]!
    : sentences.length >= 3
      ? sentences[sentences.length - 1]!
      : "";
  const hasConclusion = Boolean(
    lastSegment
    && lastSegment !== firstSegment
    && CONCLUSION_MARKERS.some((marker) => lastSegment.includes(marker))
  );
  let conclusionRepeatsThesis = false;
  if (hasConclusion && thesisSentence) {
    const cleanedConclusion = lastSegment
      .replace(/^(?:结论|总结|结语)\s*[:：]\s*/, "")
      .replace(/^(?:综上所述|总之|由此可见|综上|总而言之|因此可以说|因此|可见)[，,：:\s]*/, "");
    const containment = computeNgramContainment(cleanedConclusion, thesisSentence, 3);
    const reverseContainment = computeNgramContainment(thesisSentence, cleanedConclusion, 3);
    if (containment >= 0.8 && reverseContainment >= 0.75) {
      conclusionRepeatsThesis = true;
    }
  }

  const issues: HistoryEssayStructureAudit["issues"] = [];
  let recommendedCapScore: number | undefined;
  const applyCap = (cap: number) => {
    recommendedCapScore = recommendedCapScore === undefined ? cap : Math.min(recommendedCapScore, cap);
  };

  if (!hasExplicitThesis && !thesisIsVagueTopicOnly) {
    const cap = Math.floor(maxScore * 0.5);
    applyCap(cap);
    issues.push({
      code: "missing_thesis",
      severity: "cap_score",
      capMaxScore: cap,
      message: `历史小论文未检测到明确可辩护论题，按评分门禁总分封顶至 ${cap}/${maxScore} 分并需人工复核。`
    });
  } else if (thesisIsVagueTopicOnly) {
    const cap = Math.floor(maxScore * 0.6);
    applyCap(cap);
    issues.push({
      code: "vague_thesis",
      severity: "cap_score",
      capMaxScore: cap,
      message: `论题「${thesisSentence}」仅为宽泛话题词、缺乏明确可辩护判断，论证与论题分受限（建议封顶 ${cap}/${maxScore} 分）。`
    });
  }

  if (wordCount >= 40 && historicalFactAnchors.length === 0) {
    const cap = Math.floor(maxScore * 0.35);
    applyCap(cap);
    issues.push({
      code: "pure_slogans_no_facts",
      severity: "cap_score",
      capMaxScore: cap,
      message: `未检测到具体历史史实锚点（空谈观点无史实），按史论结合门禁封顶至 ${cap}/${maxScore} 分。`
    });
  } else if (historicalFactAnchors.length >= 2 && analysisConnectorCount === 0) {
    const cap = Math.floor(maxScore * 0.5);
    applyCap(cap);
    issues.push({
      code: "pure_facts_no_analysis",
      severity: "cap_score",
      capMaxScore: cap,
      message: `仅见史实罗列（命中 ${historicalFactAnchors.length} 项史实）而缺乏围绕论题的因果阐释分析，按史论结合门禁封顶至 ${cap}/${maxScore} 分。`
    });
  } else if (historicalFactAnchors.length === 1 && wordCount >= 40) {
    issues.push({
      code: "single_dimension_evidence",
      severity: "warning",
      message: `仅检测到单一史实锚点（${historicalFactAnchors[0]}），需核查是否满足至少 2 个独立维度/时期的史论结合要求。`
    });
  }

  if (!hasConclusion && wordCount >= 60) {
    issues.push({
      code: "missing_conclusion",
      severity: "warning",
      message: "未检测到明确结论段或升华标志语，需核查结论升华分是否应予扣除。"
    });
  } else if (conclusionRepeatsThesis) {
    issues.push({
      code: "repetitive_conclusion",
      severity: "warning",
      message: "结尾段与开头论题高度雷同（机械重复开头），不应给予结论升华分。"
    });
  }

  const defaultWordRule = HISTORY_SUBJECT_PACK.defaultWordCountRules?.history_essay_12;
  const floorCapWords = options?.floorCapWords ?? defaultWordRule?.floorCapWords;
  const floorCapMaxScore = options?.floorCapMaxScore ?? defaultWordRule?.floorCapMaxScore;
  const minWords = options?.minWords ?? defaultWordRule?.minWords;
  const auditMarginWords = options?.auditMarginWords ?? defaultWordRule?.auditMarginWords ?? 15;

  if (floorCapWords && wordCount > 0 && wordCount < floorCapWords) {
    const cap = Math.min(maxScore, floorCapMaxScore ?? Math.floor(maxScore * 0.35));
    applyCap(cap);
    issues.push({
      code: "word_count_floor",
      severity: "cap_score",
      capMaxScore: cap,
      message: `有效汉字数仅 ${wordCount} 字（低于底线 ${floorCapWords} 字），触发小论文篇幅硬封顶（≤ ${cap} 分）。`
    });
  } else if (
    options?.hasExplicitWordCountRule
    && minWords !== undefined
    && auditMarginWords > 0
    && Math.abs(wordCount - minWords) <= auditMarginWords
  ) {
    issues.push({
      code: "word_count_boundary",
      severity: "review_required",
      message: `有效汉字数 ${wordCount} 字落入评分标准字数扣分临界区间（${minWords}±${auditMarginWords} 字），建议复核字数统计。`
    });
  }

  return {
    hasExplicitThesis,
    thesisIsVagueTopicOnly,
    thesisSentence,
    historicalFactAnchors,
    analysisConnectorCount,
    hasConclusion,
    conclusionRepeatsThesis,
    wordCount,
    recommendedCapScore,
    issues
  };
}

function checkConfusableTerms(
  studentExpr: string,
  rules: readonly FinalAnswerRule[]
): { vetoed: boolean; correct: string; wrong: string; note?: string } | null {
  const entries = HISTORY_SUBJECT_PACK.confusableCharacters ?? [];
  const ruleText = rules.map((r) => r.expression).join(" ");
  for (const entry of entries) {
    if (!ruleText.includes(entry.correct)) continue;
    for (const wrong of entry.confusables) {
      if (studentExpr.includes(wrong) && !studentExpr.includes(entry.correct)) {
        return { vetoed: true, correct: entry.correct, wrong, note: entry.note };
      }
    }
  }
  return null;
}

function normalizeChoice(raw: string, patternStr: string): string | null {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .toUpperCase();
  if (!cleaned) return null;
  let regex: RegExp;
  try {
    regex = new RegExp(patternStr, "i");
  } catch {
    regex = /^[A-F]{1,6}$/i;
  }
  if (!regex.test(cleaned)) return null;
  return [...new Set(cleaned.split(""))].sort().join("");
}

function buildAtomicSummary(params: {
  subquestionId: string;
  effectiveExpression: string;
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  valueRelation: SymbolicValueRelation;
  matchingCandidates?: string[];
  nonMatchingCandidates?: string[];
}): SymbolicPrecheckSummary {
  return {
    subquestionId: params.subquestionId,
    effectiveExpression: params.effectiveExpression,
    effectiveMatchStatus: params.status,
    effectiveReason: params.reason,
    valueRelation: params.valueRelation,
    precisionRelation: "not_applicable",
    significantFiguresExpected: null,
    significantFiguresObserved: null,
    significantFiguresSatisfied: null,
    matchingCandidates: params.matchingCandidates ?? [],
    nonMatchingCandidates: params.nonMatchingCandidates ?? [],
    promptDigest: `[${params.subquestionId}] 历史确定性预检="${params.effectiveExpression || "(空)"}" -> ${params.status}（${params.reason}）`
  };
}

export function verifyHistoryAtomicAnswer(
  input: AtomicAnswerVerifyInput
): AtomicAnswerVerifyOutput | null {
  const trimmed = input.studentExpr.trim();
  if (!trimmed || input.rules.length === 0) return null;

  // 1. Confusable historical proper-noun veto (e.g. 戊戍 vs 戊戌, 赢政 vs 嬴政)
  const confusable = checkConfusableTerms(trimmed, input.rules);
  if (confusable) {
    const vetoReason = `历史专名高频错别字一票否决：卷面作答含「${confusable.wrong}」，正确规范书写为「${confusable.correct}」${confusable.note ? `（${confusable.note}）` : ""}。`;
    return {
      summary: buildAtomicSummary({
        subquestionId: input.subquestion.id,
        effectiveExpression: trimmed,
        status: "contradictory",
        reason: vetoReason,
        valueRelation: "unequal",
        nonMatchingCandidates: [trimmed]
      }),
      vetoReason,
      extraConflictTriggers: ["score_sensitive_ambiguity"]
    };
  }

  // 2. Choice question verification
  const domainPattern = input.subquestion.choiceDomainPattern
    ?? HISTORY_SUBJECT_PACK.verifierPolicy.defaultChoiceDomainPattern;
  const normalizedRules = input.rules
    .map((r) => normalizeChoice(r.expression, domainPattern))
    .filter((v): v is string => Boolean(v));
  if (normalizedRules.length === input.rules.length) {
    const studentChoice = normalizeChoice(trimmed, domainPattern);
    if (studentChoice) {
      const matched = normalizedRules.includes(studentChoice);
      return {
        summary: buildAtomicSummary({
          subquestionId: input.subquestion.id,
          effectiveExpression: studentChoice,
          status: matched ? "equivalent" : "contradictory",
          reason: matched ? `选项匹配（${studentChoice}）。` : `选项不匹配（卷面 ${studentChoice}，标答 ${normalizedRules.join("/")}）。`,
          valueRelation: matched ? "exact_equal" : "unequal",
          matchingCandidates: matched ? [studentChoice] : [],
          nonMatchingCandidates: matched ? [] : [studentChoice]
        })
      };
    }
  }

  // 3. Exact normalized literal match on short proper-noun blanks
  const normStudent = normalizeCjkText(trimmed);
  for (const rule of input.rules) {
    const normRule = normalizeCjkText(rule.expression);
    if (normRule && normStudent === normRule) {
      return {
        summary: buildAtomicSummary({
          subquestionId: input.subquestion.id,
          effectiveExpression: trimmed,
          status: "equivalent",
          reason: `历史专名精确匹配「${rule.expression}」。`,
          valueRelation: "exact_equal",
          matchingCandidates: [trimmed]
        })
      };
    }
  }

  return null;
}

function isFromMaterialPoint(point: HistoryScorePoint, subquestionTitle: string): boolean {
  if (point.sourceRequirement === "from_material" || point.antiVerbatimCopy === true) return true;
  if (point.sourceRequirement === "from_knowledge") return false;
  const meta = `${point.title} ${point.description} ${subquestionTitle}`;
  return /(?:根据材料|据材料|材料概括|从材料中)/.test(meta) && !/结合所学/.test(point.title);
}

function isFromKnowledgePoint(point: HistoryScorePoint, subquestionTitle: string): boolean {
  if (point.sourceRequirement === "from_knowledge" || point.sourceRequirement === "combined") return true;
  if (point.sourceRequirement === "from_material") return false;
  const meta = `${point.title} ${point.description} ${subquestionTitle}`;
  return /(?:结合所学|所学知识|史实|阶段特征|时代背景)/.test(meta);
}

function isHistoryEssaySubquestion(input: SubjectivePointAuditInput): boolean {
  if (input.gradingParadigm === "rubric_band_essay") return true;
  const meta = `${input.rubric.title} ${input.subquestion.title}`;
  return /(?:小论文|观点论述|拟定论题|自拟论题|论述题|阐释观点)/.test(meta);
}

export function auditHistorySubjectiveResponse(
  input: SubjectivePointAuditInput
): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraReviewReasons: string[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();

  const questionText = input.questionText ?? input.rubric.recognizedQuestionText ?? "";
  const transcription = input.studentTranscription.trim();
  const computedWordCount = countCjkChars(transcription);
  const materialText = extractMaterialPassages(questionText);
  const pointMap = new Map<string, HistoryScorePoint>(
    input.subquestion.scorePoints.map((pt) => [pt.id, pt as HistoryScorePoint])
  );

  // 1. Keypoint quote grounding (anti-hallucination) + per-point sourceRequirement audits
  for (const decision of input.pointDecisions) {
    const point = pointMap.get(decision.pointId);
    if (!point) continue;

    // 1a. Quote hallucination check: satisfied decision claiming a quote not grounded in transcription
    if (
      (decision.status === "satisfied" || decision.awardedScore > 0)
      && decision.evidenceQuote.trim().length >= 6
      && transcription.length >= 6
    ) {
      const grounding = computeNgramContainment(decision.evidenceQuote, transcription, 3);
      if (grounding < 0.3) {
        const trigger = asConflictTrigger("keypoint_hallucination_audit");
        extraConflictTriggers.add(trigger);
        findings.push({
          kind: "keypoint_hallucination",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "review_required",
          reason: `采分点「${point.title}」引用的 evidenceQuote 与卷面转录重合度过低（${(grounding * 100).toFixed(0)}%），疑似模型幻觉采信。`,
          conflictTrigger: trigger,
          requiresHumanReview: true
        });
        extraReviewReasons.push(`历史采分点「${point.title}」引文与卷面转录不符，需人工复核。`);
      }
    }

    const evidenceText = decision.evidenceQuote.trim() || transcription;

    // 1b. `from_material` anti-verbatim-copy audit
    if (
      isFromMaterialPoint(point, input.subquestion.title)
      && materialText.length >= 20
      && (decision.status === "satisfied" || decision.awardedScore > 0)
    ) {
      const copyAudit = detectMaterialVerbatimCopy(evidenceText, materialText);
      if (copyAudit.isVerbatimCopy) {
        const trigger = asConflictTrigger("keypoint_hallucination_audit");
        extraConflictTriggers.add(trigger);
        if (copyAudit.severity === "severe") {
          const halfCap = Math.floor(point.score * 0.5);
          findings.push({
            kind: "verbatim_copy_warning",
            subquestionId: input.subquestion.id,
            pointId: decision.pointId,
            severity: "cap_score",
            reason: `采分点「${point.title}」要求根据材料概括，但${copyAudit.reason}`,
            conflictTrigger: trigger,
            requiresHumanReview: true,
            pointScoreCap: { pointId: decision.pointId, maxScore: halfCap }
          });
          extraReviewReasons.push(`历史材料概括点「${point.title}」疑似大段机械照抄材料，需复核。`);
        } else {
          findings.push({
            kind: "verbatim_copy_warning",
            subquestionId: input.subquestion.id,
            pointId: decision.pointId,
            severity: "warning",
            reason: `采分点「${point.title}」存在较长材料原句摘抄，${copyAudit.reason}`
          });
        }
      }
    }

    // 1c. `from_knowledge` chronological / spatial dynasty consistency audit
    // Open-ended general history essays without an explicit `requiredModuleScope` must NOT be
    // forced into single-dynasty hard isolation from illustrative examples like "（如汉代…、唐代…）".
    const explicitModuleScope = (point.requiredModuleScope ?? input.subquestion.requiredModuleScope ?? "").trim();
    const isOpenEssayWithoutScope = isHistoryEssaySubquestion(input) && !explicitModuleScope;
    const isBroadSurveyWithoutScope = !explicitModuleScope && isBroadOpenSurveyScope(questionText);
    if (
      !isOpenEssayWithoutScope
      && !isBroadSurveyWithoutScope
      && isFromKnowledgePoint(point, input.subquestion.title)
      && (decision.status === "satisfied" || decision.awardedScore > 0)
    ) {
      const targetScopeText = explicitModuleScope
        ? [explicitModuleScope, stripIllustrativeExamples(point.title)].join(" ")
        : stripIllustrativeExamples(
            [point.title, point.description, input.subquestion.title].join(" ")
          );
      const chrono = auditHistoricalChronologyConsistency({
        targetScopeText,
        studentEvidenceText: evidenceText
      });
      if (!chrono.consistent) {
        const trigger = asConflictTrigger("keypoint_hallucination_audit");
        extraConflictTriggers.add(trigger);
        findings.push({
          kind: "module_boundary_violation",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "cap_score",
          reason: `采分点「${point.title}」${chrono.reason}`,
          conflictTrigger: trigger,
          requiresHumanReview: true,
          pointScoreCap: { pointId: decision.pointId, maxScore: 0 }
        });
        extraReviewReasons.push(`历史采分点「${point.title}」出现时空朝代错位，已封顶 0 分并转复核。`);
      }
    }
  }

  // 2. `any_k_cap` point-matching audit
  if (
    input.subquestion.scoringAggregation === "any_k_cap"
    || input.subquestion.pointCapCount !== undefined
  ) {
    const awardedDecisions = input.pointDecisions.filter((d) => d.awardedScore > 0 || d.status === "satisfied");
    const capK = input.subquestion.pointCapCount;
    if (capK !== undefined && awardedDecisions.length > capK) {
      findings.push({
        kind: "custom_audit",
        subquestionId: input.subquestion.id,
        severity: "info",
        reason: `any_k_cap 采点审计：模型命中 ${awardedDecisions.length} 个采分点，超过任答 ${capK} 点封顶阈值，由后端确定性计分引擎按前 ${capK} 高分点截断。`
      });
    }
    const rawSum = awardedDecisions.reduce((acc, d) => acc + d.awardedScore, 0);
    if (rawSum > input.subquestion.maxScore) {
      findings.push({
        kind: "custom_audit",
        subquestionId: input.subquestion.id,
        severity: "info",
        reason: `any_k_cap 满分截断审计：命中采分点原始累计 ${rawSum} 分超过小问满分 ${input.subquestion.maxScore} 分，后端将严格封顶。`
      });
    }
  }

  // 3. 12-point History Essay (小论文) structural gate + band consistency audit
  if (isHistoryEssaySubquestion(input) && transcription.length > 0) {
    const wordDeductionRule = input.subquestion.globalDeductions?.find(
      (rule) => rule.kind === "word_count_shortfall"
    );
    const ruleMinWords = typeof wordDeductionRule?.params?.minWords === "number"
      ? wordDeductionRule.params.minWords
      : undefined;
    const ruleFloorWords = typeof wordDeductionRule?.params?.floorCapWords === "number"
      ? wordDeductionRule.params.floorCapWords
      : undefined;
    const ruleFloorMaxScore = typeof wordDeductionRule?.params?.floorCapMaxScore === "number"
      ? wordDeductionRule.params.floorCapMaxScore
      : undefined;
    const essayAudit = auditHistoryEssayStructure(transcription, input.subquestion.maxScore, {
      hasExplicitWordCountRule: Boolean(wordDeductionRule),
      ...(ruleMinWords !== undefined ? { minWords: ruleMinWords } : {}),
      ...(ruleFloorWords !== undefined ? { floorCapWords: ruleFloorWords } : {}),
      ...(ruleFloorMaxScore !== undefined ? { floorCapMaxScore: ruleFloorMaxScore } : {})
    });

    // Check if model explicitly scored thesis point as 0/not_present while essay still scored high
    const thesisPoint = input.subquestion.scorePoints.find((pt) =>
      /(?:论题|观点|立论|主题)/.test(pt.title)
    );
    const thesisDecision = thesisPoint
      ? input.pointDecisions.find((d) => d.pointId === thesisPoint.id)
      : undefined;
    const rawTotal = input.pointDecisions.reduce((acc, d) => acc + d.awardedScore, 0);

    if (
      thesisPoint
      && thesisDecision
      && (thesisDecision.status === "not_present" || thesisDecision.awardedScore === 0)
      && rawTotal > Math.floor(input.subquestion.maxScore * 0.5)
    ) {
      const cap = Math.floor(input.subquestion.maxScore * 0.5);
      const trigger = asConflictTrigger("band_score_inconsistency");
      extraConflictTriggers.add(trigger);
      findings.push({
        kind: "band_inconsistency",
        subquestionId: input.subquestion.id,
        pointId: thesisPoint.id,
        severity: "cap_score",
        reason: `历史小论文论题项得 0 分（无明确论题），但总分累计达 ${rawTotal}/${input.subquestion.maxScore} 分，触发无明确论题硬封顶（≤ ${cap} 分）。`,
        conflictTrigger: trigger,
        requiresHumanReview: true,
        capMaxScore: cap
      });
      extraReviewReasons.push(`历史小论文无明确论题触发封顶（≤${cap}分），需人工复核。`);
    }

    for (const issue of essayAudit.issues) {
      // Avoid duplicating thesis cap if thesisDecision already explicitly awarded full thesis credit
      if (
        (issue.code === "missing_thesis" || issue.code === "vague_thesis")
        && thesisDecision
        && thesisDecision.status === "satisfied"
        && thesisDecision.awardedScore >= (thesisPoint?.score ?? 2)
      ) {
        findings.push({
          kind: "band_inconsistency",
          subquestionId: input.subquestion.id,
          severity: "review_required",
          reason: `本地结构审计提示论题不明确（${issue.message}），但模型给予论题满分，需复核论题是否成立。`,
          conflictTrigger: asConflictTrigger("band_score_inconsistency"),
          requiresHumanReview: true
        });
        extraConflictTriggers.add(asConflictTrigger("band_score_inconsistency"));
        extraReviewReasons.push("历史小论文论题明确度存在机审与模型分歧，需人工复核。");
        continue;
      }

      if (issue.code === "word_count_boundary" || issue.code === "word_count_floor") {
        const trigger = asConflictTrigger("word_count_threshold_audit");
        extraConflictTriggers.add(trigger);
        findings.push({
          kind: "word_count_boundary",
          subquestionId: input.subquestion.id,
          severity: issue.severity,
          reason: issue.message,
          conflictTrigger: trigger,
          requiresHumanReview: true,
          ...(issue.capMaxScore !== undefined ? { capMaxScore: issue.capMaxScore } : {})
        });
        extraReviewReasons.push(issue.message);
      } else if (issue.code === "repetitive_conclusion") {
        const conclusionPoint = input.subquestion.scorePoints.find((pt) =>
          /(?:结论|总结|升华|收尾)/.test(pt.title)
        );
        findings.push({
          kind: "custom_audit",
          subquestionId: input.subquestion.id,
          ...(conclusionPoint ? { pointId: conclusionPoint.id } : {}),
          severity: conclusionPoint ? "cap_score" : "warning",
          reason: issue.message,
          ...(conclusionPoint
            ? { pointScoreCap: { pointId: conclusionPoint.id, maxScore: Math.max(0, Math.floor(conclusionPoint.score * 0.5)) } }
            : {})
        });
      } else {
        const isGap =
          issue.code === "pure_facts_no_analysis"
          || issue.code === "pure_slogans_no_facts"
          || issue.code === "single_dimension_evidence";
        findings.push({
          kind: isGap ? "causal_chain_gap" : "band_inconsistency",
          subquestionId: input.subquestion.id,
          severity: issue.severity,
          reason: issue.message,
          ...(issue.severity === "cap_score"
            ? {
                conflictTrigger: asConflictTrigger("band_score_inconsistency"),
                requiresHumanReview: true,
                capMaxScore: issue.capMaxScore
              }
            : {})
        });
        if (issue.severity === "cap_score") {
          extraConflictTriggers.add(asConflictTrigger("band_score_inconsistency"));
          extraReviewReasons.push(issue.message);
        }
      }
    }

    // Band matrix interval consistency check
    if (input.bandAssessment?.selectedBandId && input.subquestion.bandDefinitions?.length) {
      const band = input.subquestion.bandDefinitions.find(
        (b) => b.bandId === input.bandAssessment?.selectedBandId
      );
      if (band && (rawTotal < band.minScore || rawTotal > band.maxScore)) {
        const trigger = asConflictTrigger("band_score_inconsistency");
        extraConflictTriggers.add(trigger);
        findings.push({
          kind: "band_inconsistency",
          subquestionId: input.subquestion.id,
          severity: "review_required",
          reason: `所选档位「${band.label}」（${band.minScore}–${band.maxScore}分）与各维累计得分（${rawTotal}分）越界冲突。`,
          conflictTrigger: trigger,
          requiresHumanReview: true
        });
        extraReviewReasons.push(`历史小论文分档「${band.label}」与累计得分 ${rawTotal} 分不一致，需人工复核。`);
      }
    }
  }

  return {
    findings,
    computedWordCount,
    extraReviewReasons: [...new Set(extraReviewReasons)],
    extraConflictTriggers: [...extraConflictTriggers]
  };
}

export const historyVerifierPlugin: SubjectVerifierPlugin = {
  subject: "history",
  displayName: "历史学科 Pika 确定性校验与审计插件",
  verifyAtomicAnswer: verifyHistoryAtomicAnswer,
  auditSubjectiveResponse: auditHistorySubjectiveResponse
};

export default historyVerifierPlugin;
