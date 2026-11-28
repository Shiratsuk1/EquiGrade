import path from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import { z } from "zod";
import { normalizeUserEditedRubricTitle } from "../shared/rubricTitle.js";
import type {
  ExtractedDocumentImage,
  GradeLevel,
  GradingParadigm,
  ModelConfigInput,
  PaperBatchImportItemOverride,
  PaperBatchImportItemResult,
  PaperBatchImportResult,
  PaperStyle,
  ParsedExamPaperQuestion,
  ParsedExamPaperResult,
  QuestionType,
  Rubric,
  SubjectId
} from "../shared/types.js";
import {
  detectSubjectAndParadigm,
  type ParadigmSelection,
  type SubjectSelection
} from "../shared/multiSubjectHelpers.js";
import { resolveMultiSubjectRequestOptions } from "./multiSubjectRequest.js";
import { readModelConfig } from "./configStore.js";
import {
  extractDocumentContent,
  extractStructuredWordDocument,
  type StructuredWordBlock,
  type StructuredWordDocument,
  type StructuredWordFigure
} from "./documentExtractor.js";
import {
  normalizeUploadedFileName,
  resolveTemplateGradingText,
  saveTemplate
} from "./historyStore.js";
import { callStructured } from "./modelClient.js";
import { resolveModelRoute } from "./modelRouting.js";
import { assertRubricIntegrity } from "./schemas.js";
import {
  beginOperation,
  completeOperation,
  failOperation,
  isOperationCancelled,
  logProgress,
  releaseOperationModelCalls,
  throwIfOperationCancelled
} from "./systemLog.js";
import { structureRubric } from "./workflows.js";

const MIN_QUESTION_NUMBER = 1;
const MAX_QUESTION_NUMBER = 200;
const MAX_FIGURES_PER_QUESTION = 10;
const MAX_FLOATING_FIGURES_PER_VISION_CALL = 10;
const LARGE_FLOAT_OFFSET_Y_EMU = 360_000; // ~1 cm in OOXML EMUs

export class ExamPaperImportInputError extends Error {
  readonly code = "EXAM_PAPER_IMPORT_INPUT_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "ExamPaperImportInputError";
  }
}

const ANSWER_BOUNDARY_RE = /^(?:(?:高[一二三]|初[一二三]|[0-9一二三四五六七八九十届年度周月期中末模拟联考调研质量检测验收物理化学数学语文英语生物政治历史地理试题试卷卷第\s])+)?(?:参考答案与评分标准|参考答案及评分标准|参考答案与评分细则|参考答案及评分细则|参考答案与解析|参考答案及解析|答案与评分标准|答案及评分标准|答案与解析|答案及解析|参考答案|标准答案|评分标准|评分细则|评分参考|试题解析|参考解析)$/;

const SECTION_HEADER_RE = /^\s*(?:([一二三四五六七八九十]+)\s*[、.．]|第\s*([一二三四五六七八九十]+)\s*部分\s*[：:、.\s]*)\s*(.+)$/;

const LARGE_SECTION_RE = /(?:解答题|计算题|综合计算|论述题|证明题|简答题|问答题|分析计算|压轴题|应用题|主观题|写作|作文|书面表达|读后续写|现代文阅读|文言文阅读|古代诗歌阅读|材料分析题|综合题)/;
const SMALL_SECTION_RE = /(?:单选题|单项选择题|多选题|多项选择题|选择题|填空题|实验题|实验探究|判断题|作图题|客观题|名篇名句默写|默写|语法填空|完形填空)/;
const BLANK_INHERITING_SECTION_RE = /(?:实验题|实验探究|填空题|填空与实验)/;

const TOP_LEVEL_QUESTION_START_RE = /^\s*([0-9０-９]{1,3})\s*(?:[．、]|\.(?!\d))([\s\S]*)$/;
const INLINE_ANSWER_MARKER_RE = /(?:^|\s+)([0-9０-９]{1,3})\s*(?:[．、]|\.(?!\d))/g;
const STEM_OPENING_SCORE_RE = /^\s*[（(\[【]\s*(\d+(?:\.\d+)?)\s*分\s*[）)\]】]/;
const BLANK_SLOT_RE = /(?:_{2,}|＿{2,}|（\s*）|\(\s*\)|\\underline\{\s*(?:\\quad|\\qquad|\\hspace\{[^}]*\})?\s*\})/g;
const FIGURE_CUE_RE = /(?:如图|图中|图[甲乙丙丁\d]|见图|下图|上图|所示的?图|示意图|装置图|图像|图象|曲线图|电路图|光路图|受力图)/;

function toHalfWidthDigits(text: string): string {
  return text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/**
 * 解析教师输入的自然语言题号列表，例如：
 * "9、10、11、16"、"9, 10, 11, 16"、"9-11、16"、"第9、10、11、16题"、"9~11 16"
 * 返回去重且保持输入顺序的正整数数组（1..200）。
 */
export function parseQuestionNumberSpec(spec: string): number[] {
  const normalized = toHalfWidthDigits(spec ?? "").trim();
  if (!normalized) return [];

  if (/(?:^|[\s、,，;；第])[-－−]\s*\d/.test(normalized)) {
    throw new ExamPaperImportInputError(`题号格式无效（不支持负数题号）：${spec.trim()}`);
  }
  if (/\d+\.\d+/.test(normalized)) {
    throw new ExamPaperImportInputError(`题号格式无效（题号必须为正整数，不支持小数）：${spec.trim()}`);
  }
  if (/(?:[-－−~～—–至到]\s*){2,}/.test(normalized)) {
    throw new ExamPaperImportInputError(`题号范围格式无效（存在连续范围符号）：${spec.trim()}`);
  }

  const rangeNormalized = normalized
    .replace(/(?<=\d)\s*(?:小?题)?\s*[-－−~～—–至到]\s*第?\s*(?=\d)/g, "-");

  if (/\d+-\d+-/.test(rangeNormalized)) {
    throw new ExamPaperImportInputError(`题号范围格式无效（不支持连续区间）：${spec.trim()}`);
  }

  const tokenRe = /(\d+)(?:-(\d+))?/g;
  const result: number[] = [];
  const seen = new Set<number>();

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(rangeNormalized)) !== null) {
    const start = Number(match[1]);
    const end = match[2] !== undefined ? Number(match[2]) : start;
    if (!Number.isInteger(start) || start < MIN_QUESTION_NUMBER || start > MAX_QUESTION_NUMBER) {
      throw new ExamPaperImportInputError(`题号 ${start} 超出有效范围（${MIN_QUESTION_NUMBER}~${MAX_QUESTION_NUMBER}）`);
    }
    if (!Number.isInteger(end) || end < MIN_QUESTION_NUMBER || end > MAX_QUESTION_NUMBER) {
      throw new ExamPaperImportInputError(`题号 ${end} 超出有效范围（${MIN_QUESTION_NUMBER}~${MAX_QUESTION_NUMBER}）`);
    }
    if (start > end) {
      throw new ExamPaperImportInputError(`题号范围 ${start}-${end} 无效，起始题号不能大于结束题号`);
    }
    for (let num = start; num <= end; num += 1) {
      if (!seen.has(num)) {
        seen.add(num);
        result.push(num);
      }
    }
  }

  if (result.length === 0) {
    throw new ExamPaperImportInputError(`无法从“${spec.trim()}”中识别有效题号，请输入如“9、10、11、16”或“9-11、16”`);
  }

  return result;
}

function normalizeQuestionNumbersInput(input: number[] | string): number[] {
  if (typeof input === "string") {
    return parseQuestionNumberSpec(input);
  }
  const result: number[] = [];
  const seen = new Set<number>();
  for (const raw of input) {
    const num = Math.trunc(raw);
    if (!Number.isInteger(raw) || num < MIN_QUESTION_NUMBER || num > MAX_QUESTION_NUMBER) {
      throw new ExamPaperImportInputError(`题号 ${String(raw)} 超出有效范围（${MIN_QUESTION_NUMBER}~${MAX_QUESTION_NUMBER}）`);
    }
    if (!seen.has(num)) {
      seen.add(num);
      result.push(num);
    }
  }
  return result;
}

interface ParsedSectionMeta {
  title: string;
  questionType?: QuestionType;
  perQuestionScore?: number;
  perBlankScore?: number;
  explicitQuestionScores: Map<number, number>;
}

function parseSectionHeader(rawText: string, inheritedPerBlankScore?: number): ParsedSectionMeta | null {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 220) return null;
  const match = SECTION_HEADER_RE.exec(trimmed);
  if (!match) return null;

  const rest = match[3].trim();
  const hasKnownSectionCue =
    LARGE_SECTION_RE.test(rest)
    || SMALL_SECTION_RE.test(rest)
    || /(?:非选择题|题[（(\s]|每(?:小?题|空)\s*\d|共\s*\d+\s*小?题)/.test(rest);
  if (!hasKnownSectionCue) return null;

  let questionType: QuestionType | undefined;
  if (LARGE_SECTION_RE.test(rest)) {
    questionType = "large";
  } else if (SMALL_SECTION_RE.test(rest)) {
    questionType = "small";
  }

  const normalizedRest = toHalfWidthDigits(rest);
  const perBlankMatch = /每空\s*(\d+(?:\.\d+)?)\s*分/.exec(normalizedRest);
  const perQuestionMatch = /每(?:小)?题\s*(\d+(?:\.\d+)?)\s*分/.exec(normalizedRest);

  const explicitQuestionScores = new Map<number, number>();
  // Pattern: 14、15题各8分 / 第14、15题每题8分
  for (const m of normalizedRest.matchAll(/第?\s*(\d{1,3})\s*[、,，]\s*(\d{1,3})\s*题\s*(?:各|每题)\s*(\d+(?:\.\d+)?)\s*分/g)) {
    const q1 = Number(m[1]);
    const q2 = Number(m[2]);
    const score = Number(m[3]);
    if (score > 0 && q1 >= MIN_QUESTION_NUMBER && q1 <= MAX_QUESTION_NUMBER) explicitQuestionScores.set(q1, score);
    if (score > 0 && q2 >= MIN_QUESTION_NUMBER && q2 <= MAX_QUESTION_NUMBER) explicitQuestionScores.set(q2, score);
  }
  // Pattern: 14-15题各8分 / 14~15题每题8分
  for (const m of normalizedRest.matchAll(/第?\s*(\d{1,3})\s*[-－−~～—–至到]\s*(\d{1,3})\s*题\s*(?:各|每题)\s*(\d+(?:\.\d+)?)\s*分/g)) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    const score = Number(m[3]);
    if (score > 0 && start >= MIN_QUESTION_NUMBER && end <= MAX_QUESTION_NUMBER && start <= end) {
      for (let q = start; q <= end; q += 1) explicitQuestionScores.set(q, score);
    }
  }
  // Pattern: 14题8分 / 第16题12分 / 16题：12分
  for (const m of normalizedRest.matchAll(/第?\s*(\d{1,3})\s*题\s*[：:]?\s*(\d+(?:\.\d+)?)\s*分/g)) {
    const q = Number(m[1]);
    const score = Number(m[2]);
    if (score > 0 && q >= MIN_QUESTION_NUMBER && q <= MAX_QUESTION_NUMBER) {
      explicitQuestionScores.set(q, score);
    }
  }

  let perBlankScore = perBlankMatch ? Number(perBlankMatch[1]) : undefined;
  const perQuestionScore = perQuestionMatch ? Number(perQuestionMatch[1]) : undefined;
  if (
    perBlankScore === undefined
    && perQuestionScore === undefined
    && explicitQuestionScores.size === 0
    && inheritedPerBlankScore !== undefined
    && BLANK_INHERITING_SECTION_RE.test(rest)
  ) {
    perBlankScore = inheritedPerBlankScore;
  }

  const titleCore = rest.replace(/[（(].*$/, "").trim() || rest;
  return {
    title: titleCore,
    questionType,
    ...(perQuestionScore !== undefined && perQuestionScore > 0 ? { perQuestionScore } : {}),
    ...(perBlankScore !== undefined && perBlankScore > 0 ? { perBlankScore } : {}),
    explicitQuestionScores
  };
}

function isAnswerSectionBoundary(block: StructuredWordBlock): boolean {
  if (block.kind !== "paragraph") return false;
  const trimmed = block.text.trim();
  if (!trimmed || trimmed.length > 60) return false;
  const cleaned = trimmed
    .replace(/^[【\[\(（《—\-=*★☆·\s]+/, "")
    .replace(/[】\]\)）》—\-=*★☆·：:\s]+$/, "")
    .replace(/\s+/g, "");
  if (!cleaned || cleaned.length > 40) return false;
  return ANSWER_BOUNDARY_RE.test(cleaned);
}

function isPaperMetaLine(text: string): boolean {
  const trimmed = text.trim();
  return /^(?:考试时间|满分|注意事项|姓名|班级|考号|准考证号|命题|审题|本试卷|第[一二ⅠⅡ]卷)/.test(trimmed);
}

function isAnswerSectionSubheader(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 70 || trimmed.includes("【详解】")) return false;
  const match = SECTION_HEADER_RE.exec(trimmed);
  if (!match) return false;
  const rest = match[3].trim();
  return LARGE_SECTION_RE.test(rest) || SMALL_SECTION_RE.test(rest) || /非选择题/.test(rest);
}

interface InternalQuestionChunk {
  questionNumber: number;
  sectionTitle?: string;
  sectionQuestionType?: QuestionType;
  sectionPerQuestionScore?: number;
  sectionPerBlankScore?: number;
  sectionExplicitScore?: number;
  lines: string[];
  blockIndices: number[];
  inlineFigureIds: string[];
  floatingFigureIds: string[];
}

interface FigureWithAnchor {
  figure: StructuredWordFigure;
  anchoredQuestionNumber: number | null;
  documentOrder: number;
}

function countQuestionBlanks(questionText: string): number {
  const matches = questionText.match(BLANK_SLOT_RE);
  return matches ? matches.length : 0;
}

function countAnswerSegmentsFallback(rawAnswer: string): number {
  const lines = rawAnswer
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^【(?:详解|解析|点睛|分析)】/.test(line) && !/^解[：:]/.test(line));
  if (!lines.length) return 0;
  const firstLine = lines[0];
  const segments = firstLine
    .split(/(?:\s{2,}|\t|[；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  return segments.length;
}

function inferLargeQuestionScoreFromAnswer(rawAnswer: string): number | undefined {
  const normalized = toHalfWidthDigits(rawAnswer);
  const scores: number[] = [];
  for (const m of normalized.matchAll(/[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/g)) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0 && val <= 50) {
      scores.push(val);
    }
  }
  if (!scores.length) return undefined;
  const sum = scores.reduce((acc, v) => acc + v, 0);
  return sum > 0 && sum <= 100 ? sum : undefined;
}

function inferQuestionTypeFallback(questionText: string): QuestionType {
  if (countQuestionBlanks(questionText) > 0) return "small";
  if (/(?:^|\n)\s*A\s*[．.、]/.test(questionText) && /(?:^|\n|\s)B\s*[．.、]/.test(questionText)) {
    return "small";
  }
  return "large";
}

function parseAnswerTable(tableText: string, tableAnswers: Map<number, string>): void {
  const rows = tableText
    .split(/\r?\n/)
    .map((row) => row.split("\t").map((cell) => cell.trim()));
  if (rows.length < 2) return;

  // Horizontal layout: row i has question numbers, row i+1 has corresponding answers
  let parsedHorizontal = false;
  for (let r = 0; r < rows.length - 1; r += 1) {
    const numRow = rows[r];
    const ansRow = rows[r + 1];
    const numericCols: Array<{ col: number; num: number }> = [];
    for (let c = 0; c < numRow.length; c += 1) {
      const cell = toHalfWidthDigits(numRow[c]);
      if (/^\d{1,3}$/.test(cell)) {
        const num = Number(cell);
        if (num >= MIN_QUESTION_NUMBER && num <= MAX_QUESTION_NUMBER) {
          numericCols.push({ col: c, num });
        }
      }
    }
    if (numericCols.length >= 2 || (numericCols.length === 1 && /题号/.test(numRow[0] ?? ""))) {
      for (const { col, num } of numericCols) {
        const ans = (ansRow[col] ?? "").trim();
        if (ans && !/^(?:答案|参考答案)$/.test(ans)) {
          tableAnswers.set(num, ans);
        }
      }
      parsedHorizontal = true;
      r += 1;
    }
  }

  // Vertical layout fallback: each row is [questionNumber, answer]
  if (!parsedHorizontal) {
    for (const row of rows) {
      if (row.length < 2) continue;
      const cell0 = toHalfWidthDigits(row[0]);
      if (!/^\d{1,3}$/.test(cell0)) continue;
      const num = Number(cell0);
      const ans = row[1].trim();
      if (num >= MIN_QUESTION_NUMBER && num <= MAX_QUESTION_NUMBER && ans && !/^(?:答案|参考答案)$/.test(ans)) {
        tableAnswers.set(num, ans);
      }
    }
  }
}

function splitInlineMultiAnswerParagraph(
  text: string,
  availableQuestionSet: ReadonlySet<number>,
  detailedAnswers: ReadonlyMap<number, string[]>
): Array<{ questionNumber: number; content: string }> | null {
  const firstMatch = TOP_LEVEL_QUESTION_START_RE.exec(text);
  if (!firstMatch) return null;
  const firstNum = Number(toHalfWidthDigits(firstMatch[1]));
  if (!Number.isInteger(firstNum) || firstNum < MIN_QUESTION_NUMBER || firstNum > MAX_QUESTION_NUMBER) {
    return null;
  }

  const candidates: Array<{ num: number; markerStart: number; contentStart: number }> = [];
  INLINE_ANSWER_MARKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_ANSWER_MARKER_RE.exec(text)) !== null) {
    const num = Number(toHalfWidthDigits(m[1]));
    if (!Number.isInteger(num) || num < MIN_QUESTION_NUMBER || num > MAX_QUESTION_NUMBER) continue;
    const digitOffset = m[0].indexOf(m[1]);
    candidates.push({
      num,
      markerStart: m.index + Math.max(0, digitOffset),
      contentStart: m.index + m[0].length
    });
  }

  if (candidates.length === 0) return null;
  const accepted = [candidates[0]];
  for (let i = 1; i < candidates.length; i += 1) {
    const prev = accepted[accepted.length - 1];
    const curr = candidates[i];
    if (curr.num <= prev.num) continue;
    if (detailedAnswers.has(curr.num)) continue;
    const isKnownOrConsecutive = availableQuestionSet.size > 0
      ? availableQuestionSet.has(curr.num)
      : curr.num === prev.num + 1;
    if (!isKnownOrConsecutive) continue;

    const between = text.slice(prev.contentStart, curr.markerStart).trim();
    if (between.length > 60 || /【详解】|【解析】/.test(between)) continue;
    accepted.push(curr);
  }

  const segments: Array<{ questionNumber: number; content: string }> = [];
  for (let i = 0; i < accepted.length; i += 1) {
    const curr = accepted[i];
    const nextStart = i + 1 < accepted.length ? accepted[i + 1].markerStart : text.length;
    const content = text.slice(curr.contentStart, nextStart).trim();
    segments.push({ questionNumber: curr.num, content });
  }
  return segments;
}

function sortFiguresDeterministically(figures: ReadonlyArray<FigureWithAnchor>): FigureWithAnchor[] {
  return [...figures].sort((a, b) => {
    if (a.figure.paragraphIndex !== b.figure.paragraphIndex) {
      return a.figure.paragraphIndex - b.figure.paragraphIndex;
    }
    const ay = a.figure.posOffsetY ?? 0;
    const by = b.figure.posOffsetY ?? 0;
    if (ay !== by) return ay - by;
    return a.documentOrder - b.documentOrder;
  });
}

function toExtractedDocumentImage(figure: StructuredWordFigure, seq: number): ExtractedDocumentImage {
  const fallbackExt = figure.mimeType === "image/jpeg"
    ? "jpg"
    : figure.mimeType === "image/webp"
      ? "webp"
      : "png";
  return {
    fileName: figure.fileName?.trim() || `题图-${seq}.${fallbackExt}`,
    mimeType: figure.mimeType || "image/png",
    base64: figure.base64
  };
}

const floatingFigureAttributionSchema = z.object({
  assignments: z.array(z.object({
    figureId: z.string().trim().min(1),
    questionNumber: z.number().int(),
    reason: z.string().default("")
  }))
});

const floatingFigureAttributionJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["assignments"],
  properties: {
    assignments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["figureId", "questionNumber", "reason"],
        properties: {
          figureId: { type: "string" },
          questionNumber: { type: "integer" },
          reason: { type: "string" }
        }
      }
    }
  }
} as const;

async function prepareFigureForVisionAttribution(
  figure: StructuredWordFigure,
  label: string
): Promise<{ mimeType: string; base64: string; label: string }> {
  const rawBuffer = Buffer.from(figure.base64, "base64");
  try {
    const pipeline = sharp(rawBuffer, { failOn: "none" })
      .rotate()
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .resize({
        width: 1200,
        height: 1200,
        fit: "inside",
        withoutEnlargement: true
      })
      .png({ compressionLevel: 6 });
    const normalized = await pipeline.toBuffer();
    return {
      mimeType: "image/png",
      base64: normalized.toString("base64"),
      label
    };
  } catch {
    return {
      mimeType: figure.mimeType || "image/png",
      base64: figure.base64,
      label
    };
  }
}

interface FloatingCluster {
  candidateQuestionNumbers: number[];
  floatingFigures: FigureWithAnchor[];
}

function detectFloatingAmbiguityClusters(
  availableQuestionNumbers: number[],
  requestedSet: ReadonlySet<number>,
  chunksByNumber: ReadonlyMap<number, InternalQuestionChunk>,
  questionFiguresById: ReadonlyMap<string, FigureWithAnchor>
): FloatingCluster[] {
  if (!availableQuestionNumbers.length || !requestedSet.size) return [];

  const markedPositions = new Set<number>();
  for (let idx = 0; idx < availableQuestionNumbers.length; idx += 1) {
    const qNum = availableQuestionNumbers[idx];
    if (!requestedSet.has(qNum)) continue;

    const sliceStart = Math.max(0, idx - 2);
    const sliceEnd = Math.min(availableQuestionNumbers.length - 1, idx + 2);
    let questionsWithFloating = 0;
    let hasMultiFloating = false;
    let hasLargeOffsetY = false;

    for (let j = sliceStart; j <= sliceEnd; j += 1) {
      const neighbor = chunksByNumber.get(availableQuestionNumbers[j]);
      if (!neighbor) continue;
      if (neighbor.floatingFigureIds.length > 0) {
        questionsWithFloating += 1;
      }
      if (neighbor.floatingFigureIds.length > 1) {
        hasMultiFloating = true;
      }
      for (const fid of neighbor.floatingFigureIds) {
        const fig = questionFiguresById.get(fid);
        if (fig && Math.abs(fig.figure.posOffsetY ?? 0) > LARGE_FLOAT_OFFSET_Y_EMU) {
          hasLargeOffsetY = true;
        }
      }
    }

    if (questionsWithFloating === 0) continue;

    const chunk = chunksByNumber.get(qNum);
    const stemText = chunk?.lines.join("\n") ?? "";
    const totalFiguresOnSelf = (chunk?.inlineFigureIds.length ?? 0) + (chunk?.floatingFigureIds.length ?? 0);
    const mentionsFigureWithZeroAttached = FIGURE_CUE_RE.test(stemText) && totalFiguresOnSelf === 0;

    if (hasMultiFloating || mentionsFigureWithZeroAttached || questionsWithFloating >= 2 || hasLargeOffsetY) {
      markedPositions.add(idx);
    }
  }

  if (markedPositions.size === 0) return [];

  // Expand each marked question by ±1 neighbor (and extend 1 more if boundary shows drift)
  const ranges: Array<[number, number]> = [];
  for (const pos of [...markedPositions].sort((a, b) => a - b)) {
    let start = Math.max(0, pos - 1);
    let end = Math.min(availableQuestionNumbers.length - 1, pos + 1);
    if (start > 0) {
      const prevChunk = chunksByNumber.get(availableQuestionNumbers[start - 1]);
      if (prevChunk && prevChunk.floatingFigureIds.length > 1) {
        start -= 1;
      }
    }
    if (end + 1 < availableQuestionNumbers.length) {
      const currChunk = chunksByNumber.get(availableQuestionNumbers[end]);
      const nextChunk = chunksByNumber.get(availableQuestionNumbers[end + 1]);
      if (currChunk && currChunk.floatingFigureIds.length > 1 && nextChunk && nextChunk.floatingFigureIds.length === 0) {
        end += 1;
      }
    }
    if (ranges.length > 0 && start <= ranges[ranges.length - 1][1] + 1) {
      ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const clusters: FloatingCluster[] = [];
  for (const [start, end] of ranges) {
    const candidateQuestionNumbers = availableQuestionNumbers.slice(start, end + 1);
    const floatingFigures: FigureWithAnchor[] = [];
    for (const qNum of candidateQuestionNumbers) {
      const chunk = chunksByNumber.get(qNum);
      if (!chunk) continue;
      for (const fid of chunk.floatingFigureIds) {
        const fig = questionFiguresById.get(fid);
        if (fig) floatingFigures.push(fig);
      }
    }
    if (floatingFigures.length > 0) {
      clusters.push({
        candidateQuestionNumbers,
        floatingFigures: sortFiguresDeterministically(floatingFigures)
      });
    }
  }

  return clusters;
}

async function resolveFloatingFigureClusterWithVision(
  config: ModelConfigInput,
  cluster: FloatingCluster,
  chunksByNumber: ReadonlyMap<number, InternalQuestionChunk>,
  operationId: string
): Promise<Map<string, number | null>> {
  const assignments = new Map<string, number | null>();
  const route = resolveModelRoute(config, "rubric_structure_vision");
  const candidateSet = new Set(cluster.candidateQuestionNumbers);

  const questionListing = cluster.candidateQuestionNumbers
    .map((qNum) => {
      const chunk = chunksByNumber.get(qNum);
      const rawText = chunk?.lines.join("\n").trim() ?? "";
      const clipped = rawText.length > 900 ? `${rawText.slice(0, 900)}…` : rawText;
      return `【第 ${qNum} 题】\n${clipped}`;
    })
    .join("\n\n");

  // Chunk into batches of MAX_FLOATING_FIGURES_PER_VISION_CALL if a huge cluster occurs
  for (let offset = 0; offset < cluster.floatingFigures.length; offset += MAX_FLOATING_FIGURES_PER_VISION_CALL) {
    const batch = cluster.floatingFigures.slice(offset, offset + MAX_FLOATING_FIGURES_PER_VISION_CALL);
    const preparedImages = await Promise.all(
      batch.map((item, idx) =>
        prepareFigureForVisionAttribution(
          item.figure,
          `[待归属题图 ${idx + 1} · figureId=${item.figure.id}（文档初始锚定于第 ${item.anchoredQuestionNumber ?? "?"} 题，纵向偏移=${item.figure.posOffsetY ?? 0}）]`
        )
      )
    );
    const figureListing = batch
      .map((item, idx) => `- 图 ${idx + 1}: figureId="${item.figure.id}"（初始锚定第 ${item.anchoredQuestionNumber ?? "?"} 题）`)
      .join("\n");

    const validIds = new Set(batch.map((item) => item.figure.id));

    const response = await callStructured<z.infer<typeof floatingFigureAttributionSchema>>(route.config, {
      model: route.model,
      routeKey: route.routeKey,
      system: `你是高中物理试卷排版与题图核对专家。Word 试卷中的浮动图片（wp:anchor）经常在 XML 中错误锚定到相邻题目的段落上。
你的唯一任务是：仔细观察每张待归属题图的物理内容（图形装置、字母标注、坐标轴、图甲/图乙编号、电路元件、光路/力学/热学/振动图像等），将其精确匹配到唯一正确的候选题目编号。
规则：
1. 必须仅根据图片真实视觉内容与题干描述的对应关系做判断，切勿盲从“初始锚定题号”。
2. 每张图（每个 figureId）必须输出一条归属记录：questionNumber 填候选列表中的整数题号；若该图不属于任何候选题目，questionNumber 填 0。
3. 同一道题可以包含 0 张、1 张或多张题图；严禁把属于相邻题的图强行归入不需要图的题目。`,
      prompt: `请为以下 ${batch.length} 张待归属题图判断各自真正属于哪一道候选题目：

候选题目列表（允许的 questionNumber：${cluster.candidateQuestionNumbers.join("、")}；若均不匹配填 0）：
${questionListing}

待归属题图清单（与下方图片按顺序一一对应）：
${figureListing}`,
      images: preparedImages,
      schemaName: "exam_paper_floating_figure_attribution",
      schema: floatingFigureAttributionJsonSchema,
      validate: (value) => floatingFigureAttributionSchema.parse(value),
      reasoningEffort: "low",
      operationId
    });

    for (const entry of response.data.assignments) {
      if (!validIds.has(entry.figureId)) continue;
      if (entry.questionNumber === 0) {
        assignments.set(entry.figureId, null);
      } else if (candidateSet.has(entry.questionNumber)) {
        assignments.set(entry.figureId, entry.questionNumber);
      }
    }
  }

  return assignments;
}

export async function parseStructuredExamPaper(
  doc: StructuredWordDocument,
  options: {
    fileName: string;
    questionNumbers: number[] | string;
    subject?: SubjectSelection;
    resolveFloatingFigures?: boolean;
    config?: ModelConfigInput | null;
    parentOperationId?: string;
  }
): Promise<ParsedExamPaperResult> {
  const requestedQuestionNumbers = normalizeQuestionNumbersInput(options.questionNumbers);
  const warnings: string[] = [...doc.warnings];
  const figuresById = new Map<string, StructuredWordFigure>(doc.figures.map((fig) => [fig.id, fig]));

  // 1. Locate Answer Section Boundary (must appear after at least one question)
  let seenAnyQuestionBeforeBoundary = false;
  let answerBoundaryBlockPos = -1;
  for (let i = 0; i < doc.blocks.length; i += 1) {
    const block = doc.blocks[i];
    if (block.kind === "paragraph" && seenAnyQuestionBeforeBoundary && isAnswerSectionBoundary(block)) {
      answerBoundaryBlockPos = i;
      break;
    }
    if (block.kind === "paragraph" && TOP_LEVEL_QUESTION_START_RE.test(block.text)) {
      const m = TOP_LEVEL_QUESTION_START_RE.exec(block.text);
      const num = m ? Number(toHalfWidthDigits(m[1])) : 0;
      if (num >= MIN_QUESTION_NUMBER && num <= MAX_QUESTION_NUMBER) {
        seenAnyQuestionBeforeBoundary = true;
      }
    }
  }

  const questionBlocks = answerBoundaryBlockPos >= 0 ? doc.blocks.slice(0, answerBoundaryBlockPos) : doc.blocks;
  const answerBlocks = answerBoundaryBlockPos >= 0 ? doc.blocks.slice(answerBoundaryBlockPos + 1) : [];

  // 2. Parse Question Part: title, section headers, questions, and anchored figures
  let paperTitle: string | undefined;
  let currentSection: ParsedSectionMeta | undefined;
  let lastPerBlankScore: number | undefined;
  let currentQuestion: InternalQuestionChunk | undefined;
  let lastQuestionNum = 0;
  let pendingSectionFloatingIds: string[] = [];
  const chunksByNumber = new Map<number, InternalQuestionChunk>();
  const availableQuestionNumbers: number[] = [];
  const questionFiguresById = new Map<string, FigureWithAnchor>();
  let figureDocumentOrder = 0;

  const attachFiguresToChunk = (chunk: InternalQuestionChunk, figureIds: string[]) => {
    for (const fid of figureIds) {
      const fig = figuresById.get(fid);
      if (!fig) continue;
      if (!questionFiguresById.has(fid)) {
        questionFiguresById.set(fid, {
          figure: fig,
          anchoredQuestionNumber: chunk.questionNumber,
          documentOrder: figureDocumentOrder++
        });
      }
      if (fig.isFloating) {
        if (!chunk.floatingFigureIds.includes(fid)) chunk.floatingFigureIds.push(fid);
      } else {
        if (!chunk.inlineFigureIds.includes(fid)) chunk.inlineFigureIds.push(fid);
      }
    }
  };

  for (const block of questionBlocks) {
    const trimmed = block.text.trim();

    if (block.kind === "paragraph" && trimmed) {
      const section = parseSectionHeader(trimmed, lastPerBlankScore);
      if (section) {
        currentSection = section;
        if (section.perBlankScore !== undefined) {
          lastPerBlankScore = section.perBlankScore;
        }
        currentQuestion = undefined;
        if (block.figureIds.length > 0) {
          pendingSectionFloatingIds.push(...block.figureIds);
        }
        continue;
      }

      if (!currentSection && availableQuestionNumbers.length === 0 && !paperTitle && !isPaperMetaLine(trimmed)) {
        const startsLikeQuestion = TOP_LEVEL_QUESTION_START_RE.test(trimmed);
        if (!startsLikeQuestion) {
          paperTitle = trimmed;
          continue;
        }
      }

      const qMatch = TOP_LEVEL_QUESTION_START_RE.exec(trimmed);
      if (qMatch) {
        const num = Number(toHalfWidthDigits(qMatch[1]));
        const isMonotonicNew = num >= MIN_QUESTION_NUMBER
          && num <= MAX_QUESTION_NUMBER
          && !chunksByNumber.has(num)
          && (lastQuestionNum === 0 || num > lastQuestionNum);

        if (isMonotonicNew) {
          const chunk: InternalQuestionChunk = {
            questionNumber: num,
            sectionTitle: currentSection?.title,
            sectionQuestionType: currentSection?.questionType,
            sectionPerQuestionScore: currentSection?.perQuestionScore,
            sectionPerBlankScore: currentSection?.perBlankScore,
            sectionExplicitScore: currentSection?.explicitQuestionScores.get(num),
            lines: [trimmed],
            blockIndices: [block.index],
            inlineFigureIds: [],
            floatingFigureIds: []
          };
          chunksByNumber.set(num, chunk);
          availableQuestionNumbers.push(num);
          currentQuestion = chunk;
          lastQuestionNum = num;

          if (pendingSectionFloatingIds.length > 0) {
            attachFiguresToChunk(chunk, pendingSectionFloatingIds);
            pendingSectionFloatingIds = [];
          }
          attachFiguresToChunk(chunk, block.figureIds);
          continue;
        }
      }
    }

    if (currentQuestion) {
      if (trimmed) {
        currentQuestion.lines.push(trimmed);
      }
      currentQuestion.blockIndices.push(block.index);
      attachFiguresToChunk(currentQuestion, block.figureIds);
    } else if (block.figureIds.length > 0) {
      pendingSectionFloatingIds.push(...block.figureIds);
    }
  }

  // 3. Parse Answer Section
  const availableQuestionSet = new Set(availableQuestionNumbers);
  const tableAnswers = new Map<number, string>();
  const detailedAnswers = new Map<number, string[]>();
  let currentAnswerQuestion: number | null = null;

  for (const block of answerBlocks) {
    const trimmed = block.text.trim();
    if (!trimmed) continue;

    if (block.kind === "table") {
      parseAnswerTable(trimmed, tableAnswers);
      continue;
    }

    if (isAnswerSectionSubheader(trimmed)) {
      currentAnswerQuestion = null;
      continue;
    }

    const qMatch = TOP_LEVEL_QUESTION_START_RE.exec(trimmed);
    if (qMatch) {
      const firstNum = Number(toHalfWidthDigits(qMatch[1]));
      const validTopLevel = firstNum >= MIN_QUESTION_NUMBER
        && firstNum <= MAX_QUESTION_NUMBER
        && (availableQuestionSet.size === 0 || availableQuestionSet.has(firstNum))
        && !((detailedAnswers.has(firstNum) || tableAnswers.has(firstNum)) && currentAnswerQuestion !== null && firstNum <= currentAnswerQuestion);

      if (validTopLevel) {
        const inlineSegments = splitInlineMultiAnswerParagraph(trimmed, availableQuestionSet, detailedAnswers);
        if (inlineSegments && inlineSegments.length > 0) {
          for (const seg of inlineSegments) {
            const list = detailedAnswers.get(seg.questionNumber) ?? [];
            if (seg.content) list.push(seg.content);
            detailedAnswers.set(seg.questionNumber, list);
            currentAnswerQuestion = seg.questionNumber;
          }
          continue;
        }
      }
    }

    if (currentAnswerQuestion !== null) {
      const list = detailedAnswers.get(currentAnswerQuestion) ?? [];
      list.push(trimmed);
      detailedAnswers.set(currentAnswerQuestion, list);
    }
  }

  // 4. Determine target requested questions
  const effectiveRequested = requestedQuestionNumbers.length > 0
    ? requestedQuestionNumbers
    : [...availableQuestionNumbers];
  const missingQuestionNumbers = effectiveRequested.filter((num) => !chunksByNumber.has(num));
  const matchedRequestedNumbers = effectiveRequested.filter((num) => chunksByNumber.has(num));
  const requestedSet = new Set(matchedRequestedNumbers);

  if (answerBoundaryBlockPos < 0) {
    warnings.push("未在试卷中检测到“参考答案/评分标准”分界标题，参考答案内容可能为空，建议核对或手动补充。");
  }
  if (missingQuestionNumbers.length > 0) {
    warnings.push(`以下题号未在试卷中找到：第 ${missingQuestionNumbers.join("、")} 题。`);
  }

  // 5. Floating figure attribution (deterministic baseline + optional vision disambiguation)
  const finalFloatingOwnerById = new Map<string, number | null>();
  for (const [fid, item] of questionFiguresById.entries()) {
    if (item.figure.isFloating) {
      finalFloatingOwnerById.set(fid, item.anchoredQuestionNumber);
    }
  }

  const clusters = detectFloatingAmbiguityClusters(
    availableQuestionNumbers,
    requestedSet,
    chunksByNumber,
    questionFiguresById
  );

  if (clusters.length > 0) {
    const shouldResolveWithVision = options.resolveFloatingFigures !== false;
    const effectiveConfig = shouldResolveWithVision
      ? (options.config !== undefined ? options.config : await readModelConfig())
      : null;

    if (shouldResolveWithVision && effectiveConfig) {
      const ownOperation = !options.parentOperationId;
      const operationId = options.parentOperationId ?? beginOperation(
        "rubric",
        `正在识别并校准试卷浮动题图归属（${clusters.length} 组）`,
        "resolve_floating_figures",
        { fileName: options.fileName, clusterCount: clusters.length }
      );
      try {
        for (const cluster of clusters) {
          throwIfOperationCancelled(operationId);
          const resolved = await resolveFloatingFigureClusterWithVision(
            effectiveConfig,
            cluster,
            chunksByNumber,
            operationId
          );
          for (const [fid, targetQ] of resolved.entries()) {
            finalFloatingOwnerById.set(fid, targetQ);
          }
        }
        if (ownOperation) {
          completeOperation(operationId, "rubric", "floating_figures_resolved", "浮动题图归属校准完成", {
            clusterCount: clusters.length
          });
        }
      } catch (error) {
        if (ownOperation) {
          failOperation(operationId, "rubric", "floating_figures_resolve_failed", error);
        }
        if (isOperationCancelled(error)) {
          throw error;
        }
        warnings.push(
          `视觉校准浮动题图归属失败，已回退为文档锚点顺序（${error instanceof Error ? error.message : String(error)}）。请在导入前核对各题配图。`
        );
      } finally {
        if (ownOperation) {
          releaseOperationModelCalls(operationId);
        }
      }
    } else if (!shouldResolveWithVision) {
      warnings.push("检测到部分题目存在浮动排版题图，当前未启用视觉校准，已按文档原始锚点顺序归属。");
    } else {
      warnings.push("检测到部分题目存在浮动排版题图，因尚未配置视觉模型已按文档原始锚点顺序归属，建议核对各题配图。");
    }
  }

  // Build final figure list per question
  const finalFiguresByQuestion = new Map<number, FigureWithAnchor[]>();
  for (const item of questionFiguresById.values()) {
    const owner = item.figure.isFloating
      ? (finalFloatingOwnerById.get(item.figure.id) ?? null)
      : item.anchoredQuestionNumber;
    if (owner === null) continue;
    const list = finalFiguresByQuestion.get(owner) ?? [];
    list.push(item);
    finalFiguresByQuestion.set(owner, list);
  }

  // 6. Assemble ParsedExamPaperQuestion list in requested order
  const paperDetection = options.subject === "auto"
    ? detectSubjectAndParadigm({
        paperTitle,
        fileName: options.fileName,
        questionText: matchedRequestedNumbers
          .slice(0, 6)
          .map((qNum) => chunksByNumber.get(qNum)?.lines.join("\n") ?? "")
          .join("\n"),
        questionType: "large"
      })
    : undefined;
  const effectivePaperSubject: SubjectId | undefined = options.subject === "auto"
    ? paperDetection?.subject
    : options.subject;
  if (paperDetection?.warning) {
    warnings.push(paperDetection.warning);
  }

  const questions: ParsedExamPaperQuestion[] = [];
  for (const qNum of matchedRequestedNumbers) {
    const chunk = chunksByNumber.get(qNum)!;
    const qWarnings: string[] = [];
    const questionText = chunk.lines.join("\n").trim();

    const detailLines = detailedAnswers.get(qNum) ?? [];
    const tableAns = tableAnswers.get(qNum);
    let rawReference = "";
    if (detailLines.length > 0) {
      const joined = detailLines.join("\n").trim();
      if (tableAns && !joined.includes(tableAns)) {
        rawReference = `参考答案：${tableAns}\n${joined}`;
      } else {
        rawReference = joined;
      }
    } else if (tableAns) {
      rawReference = tableAns;
    }
    const hasReferenceAnswer = rawReference.length > 0;
    if (!hasReferenceAnswer) {
      qWarnings.push(`第 ${qNum} 题未匹配到参考答案，建标前建议补充参考答案与赋分说明。`);
    }

    const questionType: QuestionType = chunk.sectionQuestionType ?? inferQuestionTypeFallback(questionText);
    const inferredPerBlankScore = chunk.sectionPerBlankScore;

    // Score inference priority: stem opening -> section explicit -> section per-question -> per-blank * blanks -> large answer sum
    const firstLineAfterNumber = (TOP_LEVEL_QUESTION_START_RE.exec(chunk.lines[0] ?? "")?.[2] ?? "");
    const stemScoreMatch = STEM_OPENING_SCORE_RE.exec(toHalfWidthDigits(firstLineAfterNumber));
    let inferredTotalScore: number | undefined = stemScoreMatch ? Number(stemScoreMatch[1]) : undefined;

    if (inferredTotalScore === undefined && chunk.sectionExplicitScore !== undefined) {
      inferredTotalScore = chunk.sectionExplicitScore;
    }
    if (inferredTotalScore === undefined && chunk.sectionPerQuestionScore !== undefined) {
      inferredTotalScore = chunk.sectionPerQuestionScore;
    }
    if (inferredTotalScore === undefined && questionType === "small" && inferredPerBlankScore !== undefined) {
      let blankCount = countQuestionBlanks(questionText);
      if (blankCount === 0 && hasReferenceAnswer) {
        blankCount = countAnswerSegmentsFallback(rawReference);
      }
      if (blankCount > 0) {
        inferredTotalScore = Number((blankCount * inferredPerBlankScore).toFixed(2));
      }
    }
    if (inferredTotalScore === undefined && questionType === "large" && hasReferenceAnswer) {
      inferredTotalScore = inferLargeQuestionScoreFromAnswer(rawReference);
    }

    const scoringHint = (() => {
      if (inferredPerBlankScore !== undefined && inferredTotalScore !== undefined) {
        return `【卷面赋分规则】每空 ${inferredPerBlankScore} 分，共 ${inferredTotalScore} 分`;
      }
      if (inferredPerBlankScore !== undefined) {
        return `【卷面赋分规则】每空 ${inferredPerBlankScore} 分`;
      }
      if (inferredTotalScore !== undefined) {
        return `【卷面赋分规则】第 ${qNum} 题共 ${inferredTotalScore} 分`;
      }
      return "";
    })();

    const referenceText = scoringHint
      ? (rawReference ? `${rawReference}\n\n${scoringHint}` : scoringHint)
      : rawReference;

    const sortedFigs = sortFiguresDeterministically(finalFiguresByQuestion.get(qNum) ?? []);
    if (sortedFigs.length > MAX_FIGURES_PER_QUESTION) {
      qWarnings.push(`第 ${qNum} 题匹配到 ${sortedFigs.length} 张题图，已按上限保留前 ${MAX_FIGURES_PER_QUESTION} 张。`);
    }
    const figures = sortedFigs
      .slice(0, MAX_FIGURES_PER_QUESTION)
      .map((item, idx) => toExtractedDocumentImage(item.figure, idx + 1));

    if (FIGURE_CUE_RE.test(questionText) && figures.length === 0) {
      qWarnings.push(`第 ${qNum} 题题干提及图示，但当前未匹配到纯题图，建议检查原卷配图。`);
    }

    const questionDetection = effectivePaperSubject
      ? detectSubjectAndParadigm({
          questionText,
          referenceText: rawReference,
          paperTitle,
          sectionTitle: chunk.sectionTitle,
          fileName: options.fileName,
          questionType,
          explicitSubject: effectivePaperSubject
        })
      : undefined;

    questions.push({
      questionNumber: qNum,
      ...(chunk.sectionTitle ? { sectionTitle: chunk.sectionTitle } : {}),
      questionType,
      ...(inferredTotalScore !== undefined ? { inferredTotalScore } : {}),
      ...(inferredPerBlankScore !== undefined ? { inferredPerBlankScore } : {}),
      ...(questionDetection ? { detectedSubject: questionDetection.subject, detectedParadigm: questionDetection.gradingParadigm } : {}),
      ...(questionDetection?.paperStyle ? { detectedPaperStyle: questionDetection.paperStyle } : {}),
      questionText,
      referenceText,
      hasReferenceAnswer,
      figures,
      warnings: qWarnings
    });
  }

  return {
    fileName: options.fileName,
    ...(paperTitle ? { paperTitle } : {}),
    ...(effectivePaperSubject ? { detectedSubject: effectivePaperSubject } : {}),
    availableQuestionNumbers,
    requestedQuestionNumbers: effectiveRequested,
    missingQuestionNumbers,
    questions,
    warnings
  };
}

async function extractExamPaperDocument(file: Express.Multer.File): Promise<StructuredWordDocument> {
  const fileName = normalizeUploadedFileName(file.originalname || "试卷文档");
  const extension = path.extname(fileName).slice(1).toLowerCase();
  if (extension === "docx") {
    return extractStructuredWordDocument(file.buffer);
  }
  const extracted = await extractDocumentContent(file);
  const blocks: StructuredWordBlock[] = extracted.text
    .split(/\r?\n/)
    .map((line, index) => ({
      index,
      kind: "paragraph" as const,
      text: line,
      figureIds: []
    }));
  return {
    blocks,
    figures: [],
    warnings: extracted.warnings
  };
}

export async function parseExamPaper(
  file: Express.Multer.File,
  options: {
    questionNumbers: number[] | string;
    subject?: SubjectSelection;
    resolveFloatingFigures?: boolean;
    config?: ModelConfigInput | null;
    parentOperationId?: string;
  }
): Promise<ParsedExamPaperResult> {
  const fileName = normalizeUploadedFileName(file.originalname || "试卷文档");
  const doc = await extractExamPaperDocument(file);
  return parseStructuredExamPaper(doc, {
    fileName,
    questionNumbers: options.questionNumbers,
    subject: options.subject,
    resolveFloatingFigures: options.resolveFloatingFigures,
    config: options.config,
    parentOperationId: options.parentOperationId
  });
}

function toMulterFigureFile(figure: ExtractedDocumentImage, questionNumber: number, index: number): Express.Multer.File {
  const buffer = Buffer.from(figure.base64, "base64");
  const ext = figure.mimeType === "image/jpeg"
    ? "jpg"
    : figure.mimeType === "image/webp"
      ? "webp"
      : "png";
  const safeName = figure.fileName?.trim() || `第${questionNumber}题-图${index + 1}.${ext}`;
  return {
    fieldname: "figureImages",
    originalname: safeName,
    encoding: "7bit",
    mimetype: figure.mimeType || "image/png",
    size: buffer.length,
    buffer,
    stream: Readable.from(buffer),
    destination: "",
    filename: "",
    path: ""
  };
}

export async function importExamPaperTemplates(
  config: ModelConfigInput,
  file: Express.Multer.File,
  options: {
    questionNumbers: number[] | string;
    subject?: SubjectSelection;
    gradeLevel?: GradeLevel;
    gradingParadigm?: ParadigmSelection;
    paperStyle?: PaperStyle;
    overrides?: PaperBatchImportItemOverride[];
    resolveFloatingFigures?: boolean;
    concurrency?: number;
  }
): Promise<PaperBatchImportResult> {
  const fileName = normalizeUploadedFileName(file.originalname || "试卷文档");
  const requested = normalizeQuestionNumbersInput(options.questionNumbers);
  if (requested.length === 0) {
    throw new ExamPaperImportInputError("请至少填写一个要导入的题号（例如：9、10、11、16）");
  }
  for (const override of options.overrides ?? []) {
    if (
      override.expectedTotalScore !== undefined
      && (!Number.isFinite(override.expectedTotalScore) || override.expectedTotalScore <= 0 || override.expectedTotalScore > 500)
    ) {
      throw new ExamPaperImportInputError(`第 ${override.questionNumber} 题满分覆盖值无效（必须为 0~500 之间的正数）`);
    }
  }

  const operationId = beginOperation(
    "rubric",
    `开始批量导入整卷评分标准（${fileName} · ${requested.length} 题）`,
    "import_exam_paper",
    {
      fileName,
      requestedQuestionNumbers: requested,
      ...(options.subject ? { subject: options.subject } : {})
    }
  );

  try {
    const parsed = await parseExamPaper(file, {
      questionNumbers: requested,
      subject: options.subject,
      resolveFloatingFigures: options.resolveFloatingFigures ?? true,
      config,
      parentOperationId: operationId
    });
    throwIfOperationCancelled(operationId);

    const overridesByNumber = new Map<number, PaperBatchImportItemOverride>(
      (options.overrides ?? []).map((item) => [item.questionNumber, item])
    );

    const items: Array<PaperBatchImportItemResult | undefined> = new Array(parsed.questions.length);
    const maxWorkers = Math.max(
      1,
      Math.min(options.concurrency ?? 2, config.maxConcurrency || 2, parsed.questions.length || 1)
    );
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const currentIndex = cursor;
        cursor += 1;
        if (currentIndex >= parsed.questions.length) return;
        throwIfOperationCancelled(operationId);

        const q = parsed.questions[currentIndex];
        const override = overridesByNumber.get(q.questionNumber);
        const questionType = override?.questionType ?? q.questionType;
        const expectedTotalScore = override?.expectedTotalScore ?? q.inferredTotalScore;
        const questionText = override?.questionText !== undefined ? override.questionText : q.questionText;
        const referenceText = override?.referenceText !== undefined ? override.referenceText : q.referenceText;
        const effectiveSubjectSelection: SubjectSelection | undefined =
          override?.subject
          ?? (options.subject === "auto" ? (parsed.detectedSubject ?? "auto") : options.subject);
        const effectiveParadigmSelection: ParadigmSelection | undefined =
          override?.gradingParadigm
          ?? options.gradingParadigm
          ?? (effectiveSubjectSelection ? (q.detectedParadigm ?? "auto") : undefined);
        const effectivePaperStyle: PaperStyle | undefined =
          override?.paperStyle
          ?? options.paperStyle
          ?? (effectiveSubjectSelection ? q.detectedPaperStyle : undefined);
        const resolvedMultiSubject = resolveMultiSubjectRequestOptions({
          subject: effectiveSubjectSelection,
          gradeLevel: options.gradeLevel,
          gradingParadigm: effectiveParadigmSelection,
          paperStyle: effectivePaperStyle,
          questionType,
          questionText,
          referenceText,
          paperTitle: parsed.paperTitle,
          sectionTitle: q.sectionTitle,
          fileName: parsed.fileName
        });
        const figureFiles = q.figures
          .slice(0, MAX_FIGURES_PER_QUESTION)
          .map((fig, idx) => toMulterFigureFile(fig, q.questionNumber, idx));

        logProgress(operationId, "rubric", "import_exam_paper_question", `正在为第 ${q.questionNumber} 题生成结构化评分标准`, {
          questionNumber: q.questionNumber,
          questionType,
          ...(resolvedMultiSubject.subject ? { subject: resolvedMultiSubject.subject } : {}),
          ...(resolvedMultiSubject.gradingParadigm ? { gradingParadigm: resolvedMultiSubject.gradingParadigm } : {}),
          expectedTotalScore,
          figureCount: figureFiles.length
        });

        try {
          if (!questionText.trim() && !referenceText.trim() && figureFiles.length === 0) {
            throw new ExamPaperImportInputError(`第 ${q.questionNumber} 题题目原文、参考答案与题图均为空，无法生成评分标准`);
          }
          const structured = await structureRubric(config, {
            questionText,
            referenceText,
            questionImages: [],
            referenceImages: [],
            figureImages: figureFiles,
            questionType,
            ...(resolvedMultiSubject.subject ? { subject: resolvedMultiSubject.subject } : {}),
            ...(resolvedMultiSubject.gradeLevel ? { gradeLevel: resolvedMultiSubject.gradeLevel } : {}),
            ...(resolvedMultiSubject.gradingParadigm ? { gradingParadigm: resolvedMultiSubject.gradingParadigm } : {}),
            ...(resolvedMultiSubject.paperStyle ? { paperStyle: resolvedMultiSubject.paperStyle } : {}),
            questionNumberHint: String(q.questionNumber),
            ...(expectedTotalScore !== undefined ? { expectedTotalScore } : {})
          });
          throwIfOperationCancelled(operationId);

          const { extractedFigures: _unusedExtractedFigures, ...rubricCore } = structured;
          const resolvedText = resolveTemplateGradingText({
            questionText,
            referenceText,
            rubric: rubricCore
          });
          const normalizedTitle = normalizeUserEditedRubricTitle(rubricCore.title, {
            recognizedQuestionText: rubricCore.recognizedQuestionText,
            questionText: resolvedText.questionText,
            referenceText: resolvedText.referenceText,
            subquestionHints: rubricCore.subquestions.flatMap((sq) => [sq.id, sq.title]),
            questionType: rubricCore.questionType,
            totalScore: rubricCore.totalScore,
            subquestions: rubricCore.subquestions
          });
          const savedRubric: Rubric = {
            ...rubricCore,
            title: normalizedTitle || rubricCore.title,
            status: "saved",
            warnings: [...new Set([...rubricCore.warnings, ...resolvedMultiSubject.warnings])],
            ...(resolvedText.questionText ? { recognizedQuestionText: resolvedText.questionText } : {}),
            ...(resolvedText.referenceText ? { recognizedReferenceText: resolvedText.referenceText } : {})
          };
          assertRubricIntegrity(savedRubric);

          const templateSummary = await saveTemplate({
            questionText: resolvedText.questionText,
            referenceText: resolvedText.referenceText,
            rubric: savedRubric,
            questionImages: figureFiles,
            referenceImages: [],
            imageStorageKind: "figures_only",
            operationId
          });

          items[currentIndex] = {
            questionNumber: q.questionNumber,
            status: "imported",
            template: templateSummary,
            warnings: [...q.warnings, ...savedRubric.warnings]
          };
        } catch (error) {
          if (isOperationCancelled(error)) {
            throw error;
          }
          items[currentIndex] = {
            questionNumber: q.questionNumber,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
            warnings: [...q.warnings]
          };
        }
      }
    };

    await Promise.all(Array.from({ length: maxWorkers }, () => worker()));
    const finalizedItems = items.filter((item): item is PaperBatchImportItemResult => Boolean(item));
    const importedCount = finalizedItems.filter((item) => item.status === "imported").length;
    const failedCount = finalizedItems.filter((item) => item.status === "failed").length;

    completeOperation(
      operationId,
      "rubric",
      "import_exam_paper_ready",
      `整卷批量导入完成：成功 ${importedCount} 题，失败 ${failedCount} 题`,
      { fileName, importedCount, failedCount, missingCount: parsed.missingQuestionNumbers.length }
    );

    return {
      fileName: parsed.fileName,
      requestedQuestionNumbers: parsed.requestedQuestionNumbers,
      missingQuestionNumbers: parsed.missingQuestionNumbers,
      importedCount,
      failedCount,
      items: finalizedItems,
      warnings: parsed.warnings
    };
  } catch (error) {
    failOperation(operationId, "rubric", "import_exam_paper_failed", error, { fileName });
    throw error;
  } finally {
    releaseOperationModelCalls(operationId);
  }
}
