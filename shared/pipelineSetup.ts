import type { Rubric } from "./types.js";
import type {
  PipelineQuestionAlignment,
  PipelineScoreAlignment,
  PipelineScoreAlignmentRow,
  PipelineScoreAlignmentSource,
  TargetScoreField
} from "./electron.js";

type AlignmentCandidate = {
  id: string;
  label: string;
  maxScore: number;
};

const EPSILON = 1e-6;

function closeEnough(left: number | undefined, right: number | undefined) {
  return left !== undefined && right !== undefined && Math.abs(left - right) <= EPSILON;
}

function normalizeSemanticLabel(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\s+/g, "")
    .trim();
}

function isGenericSlotLabel(raw: string): boolean {
  return /^(?:评分栏|得分栏|给分栏|栏位|输入框|field|score[-_]?field)\s*[-_#]?\d+$/i.test(raw.trim());
}

/**
 * Extracts a canonical subquestion/blank tag from a label or id (e.g. "(2)" -> "2",
 * "第(2)问第1空" -> "2-1", "sub_2_1" -> "2-1"), while ignoring generic labels like "评分栏 1".
 */
function extractSemanticSlotTag(label: string, id?: string): string | null {
  const candidates = [label, id ?? ""].filter((s) => s.trim() && !isGenericSlotLabel(s));
  for (const raw of candidates) {
    const trimmed = raw.trim();
    const cnCompound = trimmed.match(/第\s*[（(]?\s*(\d{1,2})\s*[)）]?\s*小?[问题]?\s*(?:第\s*(\d{1,2})\s*空|[（(]\s*(\d{1,2})\s*[)）])/);
    if (cnCompound) {
      return `${cnCompound[1]}-${cnCompound[2] ?? cnCompound[3]}`;
    }
    const parenCompound = trimmed.match(/[（(]\s*(\d{1,2})\s*[)）]\s*(?:[-_]\s*(\d{1,2})|第\s*(\d{1,2})\s*空)/);
    if (parenCompound) {
      return `${parenCompound[1]}-${parenCompound[2] ?? parenCompound[3]}`;
    }
    const subCompound = trimmed.match(/^(?:sub[_-]?)?(\d{1,2})[_-](\d{1,2})(?:\b|$)/i);
    if (subCompound) {
      return `${subCompound[1]}-${subCompound[2]}`;
    }
    const cnSingle = trimmed.match(/第\s*[（(]?\s*(\d{1,2})\s*[)）]?\s*(?:小?[问空]|步)/);
    if (cnSingle) {
      return cnSingle[1]!;
    }
    const parenSingle = trimmed.match(/^[（(]\s*(\d{1,2})\s*[)）]/);
    if (parenSingle) {
      return parenSingle[1]!;
    }
    const subSingle = trimmed.match(/^sub[_-]?(\d{1,2})$/i);
    if (subSingle) {
      return subSingle[1]!;
    }
    const bareId = trimmed.match(/^(\d{1,2})$/);
    if (bareId) {
      return bareId[1]!;
    }
  }
  return null;
}

function scoreSemanticPair(field: TargetScoreField, candidate: AlignmentCandidate): number {
  if (isGenericSlotLabel(field.label)) {
    // Generic field labels only match if field.id explicitly matches candidate.id
    const normFieldId = normalizeSemanticLabel(field.id);
    const normCandId = normalizeSemanticLabel(candidate.id);
    return normFieldId && normFieldId === normCandId ? 95 : 0;
  }

  const normFieldLabel = normalizeSemanticLabel(field.label);
  const normCandLabel = normalizeSemanticLabel(candidate.label);
  const normFieldId = normalizeSemanticLabel(field.id);
  const normCandId = normalizeSemanticLabel(candidate.id);

  if (normFieldLabel && normCandLabel && normFieldLabel === normCandLabel) return 100;
  if (normFieldId && normCandId && normFieldId === normCandId) return 95;
  if (
    normFieldLabel.length >= 2
    && normCandLabel.length >= 2
    && (normFieldLabel.includes(normCandLabel) || normCandLabel.includes(normFieldLabel))
  ) {
    return 80;
  }

  const fieldTag = extractSemanticSlotTag(field.label, field.id);
  const candTag = extractSemanticSlotTag(candidate.label, candidate.id);
  if (fieldTag && candTag && fieldTag === candTag) {
    return 60;
  }

  return 0;
}

/**
 * Attempts to find a unique, complete 1-to-1 semantic assignment between webpage fields
 * and rubric candidates. Returns `undefined` when labels are generic or ambiguous.
 */
function findUniqueSemanticAlignment(
  fields: TargetScoreField[],
  candidates: AlignmentCandidate[]
): AlignmentCandidate[] | undefined {
  if (fields.length !== candidates.length || fields.length === 0) return undefined;

  const assigned: Array<AlignmentCandidate | undefined> = Array.from({ length: fields.length });
  const usedCandidateIndices = new Set<number>();

  // Rank all positive semantic pairs by score descending, preferring exact maxScore match on ties
  const pairs: Array<{ fieldIdx: number; candIdx: number; score: number; maxMatch: number }> = [];
  for (let fi = 0; fi < fields.length; fi += 1) {
    for (let ci = 0; ci < candidates.length; ci += 1) {
      const score = scoreSemanticPair(fields[fi]!, candidates[ci]!);
      if (score > 0) {
        pairs.push({
          fieldIdx: fi,
          candIdx: ci,
          score,
          maxMatch: closeEnough(fields[fi]!.maxScore, candidates[ci]!.maxScore) ? 1 : 0
        });
      }
    }
  }

  pairs.sort((a, b) => b.score - a.score || b.maxMatch - a.maxMatch || a.fieldIdx - b.fieldIdx || a.candIdx - b.candIdx);

  for (const pair of pairs) {
    if (assigned[pair.fieldIdx] !== undefined || usedCandidateIndices.has(pair.candIdx)) continue;
    assigned[pair.fieldIdx] = candidates[pair.candIdx]!;
    usedCandidateIndices.add(pair.candIdx);
  }

  if (assigned.some((item) => item === undefined)) return undefined;
  return assigned as AlignmentCandidate[];
}

function candidateRows(fields: TargetScoreField[], candidates: AlignmentCandidate[]) {
  return fields.map<PipelineScoreAlignmentRow>((field, index) => {
    const candidate = candidates[index];
    return {
      targetId: field.id,
      targetLabel: field.label,
      targetMaxScore: field.maxScore,
      sourceId: candidate?.id,
      sourceLabel: candidate?.label,
      sourceMaxScore: candidate?.maxScore,
      matched: Boolean(candidate && closeEnough(field.maxScore, candidate.maxScore))
    };
  });
}

function tryCandidate(
  fields: TargetScoreField[],
  candidates: AlignmentCandidate[],
  source: PipelineScoreAlignmentSource
) {
  if (fields.length !== candidates.length) return undefined;

  // 优先按语义标签对齐；一旦语义标签形成完整双射，严格校验对应满分（绝不退回位置硬配导致错位写分）
  const semanticOrdered = findUniqueSemanticAlignment(fields, candidates);
  if (semanticOrdered) {
    const rows = candidateRows(fields, semanticOrdered);
    return rows.every((row) => row.matched) ? { source, rows } : undefined;
  }

  const rows = candidateRows(fields, candidates);
  if (!rows.every((row) => row.matched)) return undefined;
  return { source, rows };
}

export function buildPipelineScoreAlignment(rubric: Rubric, fields: TargetScoreField[]): PipelineScoreAlignment {
  if (!fields.length) return { ok: false, rows: [], issues: ["阅卷页面没有可识别的评分栏"] };
  const unknownMaximums = fields.filter((field) => field.maxScore === undefined);
  if (unknownMaximums.length) {
    return {
      ok: false,
      rows: fields.map((field) => ({
        targetId: field.id,
        targetLabel: field.label,
        targetMaxScore: field.maxScore,
        matched: false
      })),
      issues: [`${unknownMaximums.length} 个网页评分栏缺少明确满分，无法安全匹配`]
    };
  }

  if (fields.length === 1) {
    const matched = closeEnough(fields[0].maxScore, rubric.totalScore);
    return {
      ok: matched,
      source: "total",
      issues: matched
        ? []
        : [`网页满分 ${fields[0].maxScore} 与评分标准总分 ${rubric.totalScore} 不一致`],
      rows: [{
        targetId: fields[0].id,
        targetLabel: fields[0].label,
        targetMaxScore: fields[0].maxScore,
        sourceId: rubric.title,
        sourceLabel: "模板总分",
        sourceMaxScore: rubric.totalScore,
        matched
      }]
    };
  }

  const subquestions = rubric.subquestions.map((item) => ({
    id: item.id,
    label: item.title,
    maxScore: item.maxScore
  }));
  const subquestionMatch = tryCandidate(fields, subquestions, "subquestions");
  if (subquestionMatch) return { ok: true, issues: [], ...subquestionMatch };

  const points = rubric.subquestions.flatMap((subquestion) => subquestion.scorePoints.map((point) => ({
    id: `${subquestion.id}:${point.id}`,
    label: point.title,
    maxScore: point.score
  })));
  const pointMatch = tryCandidate(fields, points, "points");
  if (pointMatch) return { ok: true, issues: [], ...pointMatch };

  const candidates = fields.length === subquestions.length ? subquestions : points;
  const semanticFallback = findUniqueSemanticAlignment(fields, candidates);
  return {
    ok: false,
    rows: candidateRows(fields, semanticFallback ?? candidates),
    issues: [
      `网页有 ${fields.length} 个评分栏；模板有 ${subquestions.length} 个小问、${points.length} 个评分点，数量、顺序或满分不一致`
    ]
  };
}

const CHINESE_DIGITS: Record<string, number> = {
  "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
  "五": 5, "六": 6, "七": 7, "八": 8, "九": 9
};

export function parseChineseNumber(raw: string): number | undefined {
  if (!raw) return undefined;
  if (raw === "十") return 10;
  if (raw.length === 1 && CHINESE_DIGITS[raw] !== undefined) return CHINESE_DIGITS[raw];
  if (raw.startsWith("十") && raw.length === 2 && CHINESE_DIGITS[raw[1]] !== undefined) {
    return 10 + CHINESE_DIGITS[raw[1]];
  }
  const parts = raw.split("十");
  if (parts.length === 2) {
    const tens = parts[0] ? CHINESE_DIGITS[parts[0]] : 1;
    const ones = parts[1] ? CHINESE_DIGITS[parts[1]] : 0;
    if (tens !== undefined && ones !== undefined) {
      return tens * 10 + ones;
    }
  }
  return undefined;
}

const NON_QUESTION_FOLLOWING_RE = /^(?:(?:m\/s\^?2?|m\/s|km\/h|cm\/s|N\/m|kg|mg|cm|mm|km|ms|us|ns|kV|mV|kA|mA|kW|mW|kJ|mJ|kN|mN|kPa|MPa|Pa|Hz|kHz|MHz|GHz|eV|MeV|rad|mol|Wb|Ω|°C|℃|m|s|g|N|J|W|V|A|C|T|K|L|h|min)(?![A-Za-z])|(?:月|日|号|年|届|班|级|分|秒|米|厘米|毫米|千米|克|千克|牛|焦|瓦|伏|安|欧|赫|度|倍|个|次|名|人|组|套|份|空|问|步|条|项|页|张))/u;

export function parseQuestionNumber(text: string | undefined): number | undefined {
  if (!text || typeof text !== "string") return undefined;
  const cleaned = text.trim();
  if (!cleaned) return undefined;

  const valid = (n: number) => (Number.isInteger(n) && n >= 1 && n <= 200 ? n : undefined);

  // 1. "第\s*(\d+)\s*题" (例如 "第12题", "共3题 第12题", "第 12 题", "第12题 实验题")
  const arabicMatch = cleaned.match(/第\s*(\d{1,3})\s*题/);
  if (arabicMatch) return valid(parseInt(arabicMatch[1], 10));

  // 2. 中文数字: "第\s*([一二两三四五六七八九十]+)\s*题" (例如 "第十二题")
  const chineseMatch = cleaned.match(/第\s*([一二两三四五六七八九十]+)\s*题/);
  if (chineseMatch) {
    const parsed = parseChineseNumber(chineseMatch[1]);
    if (parsed !== undefined) return valid(parsed);
  }

  // 3. "题号[：:\s]*(\d+)"
  const qNumMatch = cleaned.match(/题号\s*[：:\s]\s*(\d{1,3})\b/);
  if (qNumMatch) return valid(parseInt(qNumMatch[1], 10));

  // 4. "T(\d+)" or "Q(\d+)" or "No\.?\s*(\d+)"
  const tqMatch = cleaned.match(/\b(?:T|Q|No\.?)\s*(\d{1,3})\b/i);
  if (tqMatch) return valid(parseInt(tqMatch[1], 10));

  // 5. 行首/分隔符后题号: "11.悬绳摆动..."、"16．（16分）"、"12、动力学"、"15(1)"、"学科：物理 · 15(1)"
  //    严格排除小数（如 3.14）、物理单位（10 m/s、5 kg）与日期/班级量词（月/日/年/届/班）
  const leadingMatch = cleaned.match(/^(\d{1,3})(?:(\.(?!\d)|[．、])|(\s+)|(?=[（(]\s*\d+\s*[）)]))/);
  if (leadingMatch) {
    const afterNumber = cleaned.slice(leadingMatch[1].length).trimStart();
    if (!leadingMatch[3] || (afterNumber.length > 0 && !NON_QUESTION_FOLLOWING_RE.test(afterNumber))) {
      const parsed = valid(parseInt(leadingMatch[1], 10));
      if (parsed !== undefined) return parsed;
    }
  }

  const segmentedMatch = cleaned.match(/[·•｜|]\s*(\d{1,3})(?:(\.(?!\d)|[．、])|(\s+)|(?=[（(]\s*\d+\s*[）)])|$)/);
  if (segmentedMatch) {
    const numEnd = (segmentedMatch.index ?? 0) + segmentedMatch[0].length;
    const afterSep = cleaned.slice(numEnd).trimStart();
    if (!segmentedMatch[3] || (afterSep.length > 0 && !NON_QUESTION_FOLLOWING_RE.test(afterSep))) {
      const parsed = valid(parseInt(segmentedMatch[1], 10));
      if (parsed !== undefined) return parsed;
    }
  }

  return undefined;
}

/**
 * 提取显式附着在题号上的小问号（如 "第15题(1)"、"15(2)"、"15-1"、"第15题第2问"），
 * 排除 "(共3题)"、"（16分）" 等非小问括号标注。
 */
export function parseSubquestionNumber(text: string | undefined): number | undefined {
  if (!text || typeof text !== "string") return undefined;
  const cleaned = text.trim();
  if (!cleaned) return undefined;

  const valid = (n: number) => (Number.isInteger(n) && n >= 1 && n <= 30 ? n : undefined);

  const patterns = [
    /第\s*\d{1,3}\s*题\s*[（(]\s*(\d{1,2})\s*[）)]/,
    /第\s*\d{1,3}\s*题\s*第\s*(\d{1,2})\s*小?[问空]/,
    /(?:^|[·•｜|\s])\d{1,3}\s*[（(]\s*(\d{1,2})\s*[）)]/,
    /(?:^|[·•｜|\s])\d{1,3}\s*-\s*(\d{1,2})(?!\d|\s*分)/
  ];
  for (const re of patterns) {
    const match = cleaned.match(re);
    if (match) {
      const parsed = valid(parseInt(match[1]!, 10));
      if (parsed !== undefined) return parsed;
    }
  }
  return undefined;
}

export function verifyQuestionAlignment(options: {
  pageQuestionLabel?: string;
  rubricTitle?: string;
  recognizedQuestionText?: string;
  pageTitle?: string;
}): PipelineQuestionAlignment {
  const { pageQuestionLabel, rubricTitle = "", recognizedQuestionText, pageTitle } = options;
  const candidatePageText = pageQuestionLabel?.trim() || pageTitle?.trim() || "";
  const pageNumber = parseQuestionNumber(candidatePageText);
  const rubricNumber = parseQuestionNumber(rubricTitle) ?? parseQuestionNumber(recognizedQuestionText);
  const labelDesc = pageQuestionLabel?.trim() ? `【${pageQuestionLabel.trim()}】` : "";

  if (pageNumber !== undefined && rubricNumber !== undefined && pageNumber !== rubricNumber) {
    return {
      ok: false,
      pageQuestion: candidatePageText,
      rubricTitle,
      extractedPageNumber: pageNumber,
      extractedRubricNumber: rubricNumber,
      issues: [
        `阅卷页面题目为${labelDesc}（第 ${pageNumber} 题），而当前绑定的评分标准为【${rubricTitle}】（第 ${rubricNumber} 题），题号不一致！为杜绝串题误判，已阻止批改。请先在工作台切换为对应的评分标准。`
      ]
    };
  }

  if (pageNumber !== undefined && rubricNumber !== undefined && pageNumber === rubricNumber) {
    const pageSubNumber = parseSubquestionNumber(candidatePageText);
    const rubricSubNumber = parseSubquestionNumber(rubricTitle);
    if (pageSubNumber !== undefined && rubricSubNumber !== undefined && pageSubNumber !== rubricSubNumber) {
      return {
        ok: false,
        pageQuestion: candidatePageText,
        rubricTitle,
        extractedPageNumber: pageNumber,
        extractedRubricNumber: rubricNumber,
        issues: [
          `阅卷页面题目为${labelDesc}（第 ${pageNumber} 题第 ${pageSubNumber} 小问），而当前绑定的评分标准为【${rubricTitle}】（第 ${rubricNumber} 题第 ${rubricSubNumber} 小问），小问号不一致！为杜绝串题误判，已阻止批改。请先在工作台切换为对应的评分标准。`
        ]
      };
    }
  }

  return {
    ok: true,
    pageQuestion: candidatePageText || undefined,
    rubricTitle,
    extractedPageNumber: pageNumber,
    extractedRubricNumber: rubricNumber,
    issues: []
  };
}
