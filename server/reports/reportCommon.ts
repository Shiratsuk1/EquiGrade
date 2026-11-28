import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import katex from "katex";
import { splitFormulaTextBlocks } from "../../shared/formulaProtocol.js";
import type {
  DecisionStatus,
  FinalAnswerStatus,
  GradingArtifact,
  SubquestionResult,
  SubquestionRubric
} from "../../shared/types.js";
import { resolveGradingArtifactPath } from "../gradingArtifactStore.js";
import { resolveAssetPath, type AnalyticsTemplateRecordSnapshot } from "../historyStore.js";

const sourceCrest = new URL("../../src/assets/illustrations/report-cover-crest.svg", import.meta.url);
const builtCrest = new URL("../../../src/assets/illustrations/report-cover-crest.svg", import.meta.url);
const reportCrest = readFileSync(existsSync(sourceCrest) ? sourceCrest : builtCrest).toString("base64");
export const reportCoverCrestHtml = `<img class="report-cover-crest" width="40" height="40" alt="" src="data:image/svg+xml;base64,${reportCrest}">`;
import {
  normalizeCjkScriptsInLatex,
  sanitizeAnalyticsProse,
  translateLeakedAnalyticsKeysAndEnums
} from "../learningAnalyticsProse.js";

/** 归一化坐标框 [xmin, ymin, xmax, ymax]，值域 0..1000 */
export type NormalizedEvidenceBox = [number, number, number, number];

export interface EvidenceBoxAnnotation {
  index: number;
  subquestionId: string;
  subquestionLabel: string;
  /** loss: 失分/待改进（红框）；awarded: 得分/已达成（绿框）；review: 待核实（琥珀框） */
  tone: "loss" | "awarded" | "review";
  box: NormalizedEvidenceBox;
  caption: string;
}

export interface ReportImageAsset {
  dataUri?: string;
  fallbackUrl?: string;
  missing: boolean;
}

export type ReportImageResolver = (params: {
  templateId: string;
  record: AnalyticsTemplateRecordSnapshot;
  preferredArtifactFileName?: string;
  cropImageUrl?: string;
}) => Promise<ReportImageAsset>;

const EXTENSION_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp"
};

const SAFE_IMAGE_SRC_RE = /^(?:data:image\/(?:png|jpe?g|webp|gif|bmp);base64,[A-Za-z0-9+/=]+|\/(?!\/)[^\s"'<>]+|https?:\/\/[^\s"'<>]+)$/i;

const MACHINE_JARGON_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:focusBoxNormalized|normalizedBox|normalizedRegion|sourceBox|inkBoundingBox|printedSlotBox)\b/gi, "原卷标注区域"],
  [/\b(?:bbox|bounding\s*box)\b/gi, "原卷标注区域"],
  [/\b(?:confidence|ocrScore|finalConfidence)\b\s*(?:[=:：]\s*\d+(?:\.\d+)?%?)?/gi, ""],
  [/\b(?:decisionSource|scoringDisposition|answerPresence|finalAnswerStatus)\b\s*(?:[=:：]\s*[a-z_]+)?/gi, ""],
  [/\b(?:final_answer_authority|synthetic_missing|normalized_uncertain|large_question_point_review|unreadable_local_review|local_numeric_review|visual_local_review|small_question_risk_guard|consensus_ab|escalated_review_c|local_rule_override|blank_missing|skeptic_direct)\b/gi, ""],
  [/\b(?:stage1Blind|stage2Judge|stage3Arbiter|nextgenAudit|smallQuestionAudit|responsesAgentAudit|ocrAudit|paddleocr|model_native)\b/gi, ""],
  [/\bnot_satisfied\b/gi, "未达成"],
  [/\bnot_present\b/gi, "未写出"],
  [/\binsufficient_evidence\b/gi, "卷面依据不足"],
  [/\bunreadable\b/gi, "字迹难以辨认"],
  [/\bsatisfied\b/gi, "已达成"],
  [/\bnot_required\b/gi, "本步免扣"],
  [/\bno_effective_answer\b/gi, "未见有效作答"],
  [/\bconfirmed_answer\b/gi, "已确认作答"],
  [/\bprobable_answer\b/gi, "疑似作答"],
  [/\bunreadable_answer\b/gi, "字迹难以辨认"],
  [/\bimage_unreliable\b/gi, "卷面拍摄不清"],
  [/\bpointId\b/gi, "评分点"],
  [/\bsubquestionId\b/gi, "小问"],
  [/\brecordIdA\b/gi, "对照样本甲"],
  [/\brecordIdB\b/gi, "对照样本乙"],
  [/\brecordId\b/gi, "答卷编号"],
  [/\bresultId\b/gi, "批改编号"],
  [/\b(?:deepDiagnosis|verifiedFindings|hiddenSubgroups|contrastPairs|affectedRecordIds|fisherPValue|pFailGivenFail|pFailGivenPass|isZeroVariance|blindspotType|engineMeta)\b/gi, ""],
  [/\b(?:same_score_different_cause|same_score_divergence)\b/gi, "同分异因分层"],
  [/\b(?:cross_subq_propagation|cross_step_propagation)\b/gi, "跨问关联传导"],
  [/\b(?:high_scorer_bottleneck|high_scorer_blindspot)\b/gi, "高分段隐性盲区"],
  [/\b(?:low_scorer_high_leverage|low_scorer_leverage)\b/gi, "低分段高杠杆提分点"],
  [/\bsurface_execution\b/gi, "表层执行失误"],
  [/\bdeep_cognitive\b/gi, "深层概念与建模缺陷"],
  [/\bstrategy_divergence\b/gi, "解法路径分化"],
  [/\bstructural_blindspot\b/gi, "结构性隐性盲区"],
  [/\blow_sample_exploratory\b/gi, "小样本探索范围"],
  [/\bindividual_case\b/gi, "个案观察"],
  [/\b(?:near_miss_vs_full|tier_watershed|cross_question_transfer|error_vs_exemplar)\b/gi, "并排对照"],
  [/\b(?:needs_review|low_confidence_review|prior_anchor_flip)\b/gi, "待人工复核"]
];

export function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function sanitizeImageSrc(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return SAFE_IMAGE_SRC_RE.test(trimmed) ? trimmed : undefined;
}

export function clampNormalizedBox(
  raw: readonly number[] | undefined | null
): NormalizedEvidenceBox | undefined {
  if (!Array.isArray(raw) || raw.length < 4) return undefined;
  const nums = raw.slice(0, 4).map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  let [x1, y1, x2, y2] = nums as [number, number, number, number];
  // 若坐标处于 0..1 归一化区间，自动换算为 0..1000
  if (x1 >= 0 && y1 >= 0 && x2 <= 1 && y2 <= 1 && (x2 > 0 || y2 > 0)) {
    x1 *= 1000;
    y1 *= 1000;
    x2 *= 1000;
    y2 *= 1000;
  }
  const cx1 = Math.max(0, Math.min(1000, Math.round(x1)));
  const cy1 = Math.max(0, Math.min(1000, Math.round(y1)));
  const cx2 = Math.max(0, Math.min(1000, Math.round(x2)));
  const cy2 = Math.max(0, Math.min(1000, Math.round(y2)));
  if (cx2 <= cx1 || cy2 <= cy1) return undefined;
  // 过滤极端畸形噪点（宽或高不足 4‰）
  if (cx2 - cx1 < 4 || cy2 - cy1 < 4) return undefined;
  return [cx1, cy1, cx2, cy2];
}

export function formatScoreNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function formatPercent(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "--";
  const pct = Math.max(0, Math.min(100, rate * 100));
  const fixed = pct.toFixed(digits);
  return `${fixed.replace(/\.0+$/, "")}%`;
}

/**
 * 清除模型与后端内部术语，确保面向教师与家长的全部展示文本零机器黑话。
 */
export function sanitizeReportProse(raw: string | undefined | null): string {
  if (!raw) return "";
  let text = sanitizeAnalyticsProse(String(raw));
  text = translateLeakedAnalyticsKeysAndEnums(text);
  for (const [pattern, replacement] of MACHINE_JARGON_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }
  text = text
    .replace(/\bsub_(\d+)(?:_(\d+))?\b/gi, (_m: string, a: string, b?: string) => (b ? `第(${a})问第${b}空` : `第(${a})问`))
    .replace(/\bpt_(\d+)(?:_(\d+))?\b/gi, (_m: string, a: string, b?: string) => (b ? `步骤 ${a}-${b}` : `步骤 ${a}`));
  return text
    .replace(/首轮识别为[“"][\s\S]*?[”"]；?\s*/g, "")
    .replace(/局部视觉复核确认(?:最终答案)?为[“"][\s\S]*?[”"][。.]?\s*/g, "")
    .replace(/未配置独立(?:局部视觉|小分|终审)?(?:复核|审验)?模型[，,；;：:]?\s*(?:已?保留(?:第一次评分|当前分数)并标记人工复核)?[。.]?\s*/g, "")
    .replace(/已?保留(?:第一次评分|当前分数)并标记人工复核[。.]?\s*/g, "")
    .replace(/本次作答当前确定得分为[^。.]*[。.]?\s*/g, "")
    .replace(/待复核项目当前不计分[，,；;]?\s*(?:复核状态不形成分数区间)?[。.]?\s*/g, "")
    .replace(/复核状态不形成分数区间[。.]?\s*/g, "")
    .replace(/缺失审验锚点[：:]?\s*/g, "")
    .replace(/\(\s*\)|（\s*）/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([，。；：、！？])/g, "$1")
    .trim();
}

/**
 * 清洗面向教师/家长的学生展示称谓，屏蔽 zhixue:xxxx / ruiya:xxxx 等第三方站点指纹前缀与纯哈希。
 */
export function sanitizeStudentDisplayLabel(
  rawStudentId: string | undefined | null,
  index0: number
): string {
  const fallback = `考生 #${String(index0 + 1).padStart(3, "0")}`;
  const raw = (rawStudentId ?? "").trim();
  if (!raw || /^样本\s*#?\d+$/i.test(raw)) {
    return fallback;
  }
  const cleaned = raw
    .replace(/^手动上传\s+/, "")
    .replace(/^网页答卷\s+/, "")
    .replace(/\.(?:png|jpe?g|webp|bmp)$/i, "")
    .trim();
  if (!cleaned) return fallback;
  // 屏蔽内部第三方网阅站点指纹（如 zhixue:33c2acbc、ruiya:abcd1234、mock:xxxx）及纯长十六进制哈希
  if (/^(?:zhixue|ruiya|mock|web|page|task)[:：_-]/i.test(cleaned)) {
    return fallback;
  }
  if (/^[a-f0-9]{8,}$/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

/**
 * 格式化面向教师/家长的小问标题，彻底杜绝 sub_1、sub_2_1、2_1 等内部 ID 裸露。
 */
export function formatCleanSubquestionTitle(
  rawTitle: string | undefined,
  index0: number
): { badge: string; title: string; fullLabel: string } {
  const fallbackBadge = `(${index0 + 1})`;
  const trimmed = (rawTitle ?? "").trim();
  if (!trimmed || /^(?:sub[_-]?)?\d+(?:[_-]\d+)*$/i.test(trimmed)) {
    return {
      badge: fallbackBadge,
      title: `第 ${index0 + 1} 小问`,
      fullLabel: `${fallbackBadge} 第 ${index0 + 1} 小问`
    };
  }

  const sanitized = sanitizeReportProse(trimmed);
  const parenHead = sanitized.match(
    /^[（(](\d+)[)）]\s*(?:[-—·]?\s*(?:[（(](\d+)[)）]|([①②③④⑤⑥])|第\s*(\d+)\s*空))?\s*[:：.、．]?\s*(.*)$/
  );
  if (parenHead) {
    const major = parenHead[1]!;
    const minor = parenHead[2] || parenHead[3] || parenHead[4] || "";
    const rest = (parenHead[5] ?? "").trim();
    const badge = minor
      ? (/^[①②③④⑤⑥]$/.test(minor) ? `(${major})${minor}` : `(${major})-${minor}`)
      : `(${major})`;
    const title = rest || `第 ${major}${minor ? `-${minor}` : ""} 小问`;
    return { badge, title, fullLabel: `${badge} ${title}` };
  }

  const cnHead = sanitized.match(
    /^第\s*[（(]?(\d+)[)）]?\s*(?:小?问|题)?\s*(?:第\s*(\d+)\s*空|[（(](\d+)[)）]|([①②③④⑤⑥]))?\s*[:：.、．\-—]?\s*(.*)$/
  );
  if (cnHead) {
    const major = cnHead[1]!;
    const minor = cnHead[2] || cnHead[3] || cnHead[4] || "";
    const rest = (cnHead[5] ?? "").trim();
    const badge = minor
      ? (/^[①②③④⑤⑥]$/.test(minor) ? `(${major})${minor}` : `(${major})-${minor}`)
      : `(${major})`;
    const title = rest || `第 ${major}${minor ? `-${minor}` : ""} 小问`;
    return { badge, title, fullLabel: `${badge} ${title}` };
  }

  const circled = sanitized.match(/^([①②③④⑤⑥⑦⑧])\s*[:：.、．]?\s*(.*)$/);
  if (circled) {
    const badge = circled[1]!;
    const title = (circled[2] ?? "").trim() || `第 ${index0 + 1} 空`;
    return { badge, title, fullLabel: `${badge} ${title}` };
  }

  return {
    badge: fallbackBadge,
    title: sanitized,
    fullLabel: `${fallbackBadge} ${sanitized}`
  };
}

/**
 * 格式化评分点名称，屏蔽 pt_1_2 等内部编码。
 */
export function formatCleanPointTitle(
  rawTitle: string | undefined,
  index0: number
): string {
  const trimmed = (rawTitle ?? "").trim();
  if (!trimmed || /^(?:pt|point|sp|p)[_-]?\d+(?:[_-]\d+)*$/i.test(trimmed)) {
    return `核心步骤 ${index0 + 1}`;
  }
  const cleaned = sanitizeReportProse(trimmed);
  return cleaned || `核心步骤 ${index0 + 1}`;
}

export function humanizeDecisionStatus(
  status: DecisionStatus,
  awardedScore: number,
  maxScore: number
): { label: string; tone: "ok" | "partial" | "loss" | "warn" } {
  if (maxScore > 0 && awardedScore >= maxScore - 1e-6) {
    return { label: "已达成", tone: "ok" };
  }
  if (awardedScore > 0 && awardedScore < maxScore) {
    return { label: "部分得分", tone: "partial" };
  }
  switch (status) {
    case "satisfied":
    case "not_required":
      return { label: "已达成", tone: "ok" };
    case "not_satisfied":
      return { label: "存在偏差", tone: "loss" };
    case "not_present":
      return { label: "未写出", tone: "loss" };
    case "unreadable":
      return { label: "字迹待核", tone: "warn" };
    case "insufficient_evidence":
      return { label: "依据不足", tone: "warn" };
  }
}

export function humanizeFinalAnswerStatus(
  status: FinalAnswerStatus,
  score: number,
  maxScore: number
): { label: string; tone: "ok" | "partial" | "loss" | "warn" } {
  if (maxScore > 0 && score >= maxScore - 1e-6) {
    return { label: "满分达成", tone: "ok" };
  }
  if (score > 0 && score < maxScore) {
    return { label: "部分得分", tone: "partial" };
  }
  switch (status) {
    case "correct":
      return { label: "结果正确", tone: "ok" };
    case "incorrect":
      return { label: "结果有误", tone: "loss" };
    case "missing":
      return { label: "未写结果", tone: "loss" };
    case "uncertain":
      return { label: "字迹待核", tone: "warn" };
  }
}

/**
 * 离线安全渲染中文+LaTeX 文本为含 MathML 的 HTML，无需外部 KaTeX 字体或 CDN，
 * 且严格转义所有非公式文本，彻底防范 XSS。
 */
export function renderOfflineMathHtml(
  raw: string | undefined | null,
  options?: { preferFormula?: boolean }
): string {
  const cleaned = normalizeCjkScriptsInLatex(sanitizeReportProse(raw));
  if (!cleaned) return "";

  const looksPureFormula = Boolean(
    options?.preferFormula
    && !cleaned.includes("$")
    && !/[\u3400-\u9fff]/.test(cleaned.replace(/\\text\{[^{}]*\}/g, ""))
    && !cleaned.includes("\n")
    && /\\[A-Za-z]+|[_^=+\-*/]/.test(cleaned)
  );
  if (looksPureFormula) {
    const bare = normalizeCjkScriptsInLatex(cleaned.replace(/^\$+|\$+$/g, "").trim());
    try {
      return katex.renderToString(bare, {
        displayMode: false,
        throwOnError: false,
        strict: "ignore",
        trust: false,
        output: "mathml"
      });
    } catch {
      return `<code>${escapeHtml(cleaned)}</code>`;
    }
  }

  const blocks = splitFormulaTextBlocks(cleaned);
  return blocks
    .map((block) => {
      if (block.type === "math") {
        try {
          return katex.renderToString(normalizeCjkScriptsInLatex(block.value), {
            displayMode: block.display,
            throwOnError: false,
            strict: "ignore",
            trust: false,
            output: "mathml"
          });
        } catch {
          return `<code>${escapeHtml(block.value)}</code>`;
        }
      }
      return escapeHtml(block.value).replace(/\r?\n/g, "<br/>");
    })
    .join("");
}

function getBoxFromLines(
  record: AnalyticsTemplateRecordSnapshot,
  subquestionId: string,
  evidenceLineIds?: readonly string[]
): NormalizedEvidenceBox | undefined {
  const imgW = record.result.imagePreprocessAudit?.width ?? record.result.ocrAudit?.imageWidth ?? 0;
  const imgH = record.result.imagePreprocessAudit?.height ?? record.result.ocrAudit?.imageHeight ?? 0;
  const allLines = record.result.evidence?.lines ?? [];
  const targetIds = new Set((evidenceLineIds ?? []).filter(Boolean));
  let matched = targetIds.size > 0
    ? allLines.filter((l) => targetIds.has(l.id) && l.region)
    : [];
  if (matched.length === 0) {
    matched = allLines.filter(
      (l) => l.region && (l.id.includes(`-${subquestionId}-`) || l.id.startsWith(`${subquestionId}-`) || l.id.startsWith(`${subquestionId}::`))
    );
  }
  if (matched.length === 0) return undefined;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let allNormalizedZeroOne = true;

  for (const line of matched) {
    if (!line.region || line.region.length < 4) continue;
    const [rx, ry, rw, rh] = line.region;
    if (![rx, ry, rw, rh].every(Number.isFinite)) continue;
    if (rx > 1 || ry > 1 || rw > 1 || rh > 1) allNormalizedZeroOne = false;
    minX = Math.min(minX, rx);
    minY = Math.min(minY, ry);
    maxX = Math.max(maxX, rx + Math.max(0, rw));
    maxY = Math.max(maxY, ry + Math.max(0, rh));
  }

  if (!(minX < maxX && minY < maxY)) return undefined;
  if (allNormalizedZeroOne) {
    return clampNormalizedBox([minX * 1000, minY * 1000, maxX * 1000, maxY * 1000]);
  }
  if (imgW > 0 && imgH > 0) {
    return clampNormalizedBox([
      (minX / imgW) * 1000,
      (minY / imgH) * 1000,
      (maxX / imgW) * 1000,
      (maxY / imgH) * 1000
    ]);
  }
  // 若缺失图片像素宽高，仅当区域本身就在 0..1000 且像归一化框时兜底，否则安全返回 undefined
  if (maxX <= 1000 && maxY <= 1000 && minX >= 0 && minY >= 0 && imgW === 0 && imgH === 0) {
    return clampNormalizedBox([minX, minY, maxX, maxY]);
  }
  return undefined;
}

/**
 * 为单条批改记录的指定小问提取归一化原卷证据框（0..1000）。
 * 与 `server/learningAnalytics.ts` 的坐标提取真源保持 100% 对齐，缺失坐标时返回 undefined。
 */
export function resolveSubquestionEvidenceBox(
  record: AnalyticsTemplateRecordSnapshot,
  subquestionId: string,
  evidenceLineIds?: readonly string[]
): { box?: NormalizedEvidenceBox; cropArtifactFileName?: string } {
  const ngCrop = record.result.nextgenAudit?.crops.find((c) => c.subquestionId === subquestionId);
  if (ngCrop) {
    const box = clampNormalizedBox(ngCrop.inkBoundingBox)
      ?? clampNormalizedBox(ngCrop.sourceBox)
      ?? clampNormalizedBox(ngCrop.printedSlotBox);
    const cropArtifactFileName = ngCrop.expandedArtifactFileName ?? ngCrop.artifactFileName;
    if (box || cropArtifactFileName) {
      return { box, cropArtifactFileName };
    }
  }

  const ngSub = record.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === subquestionId);
  if (ngSub?.stage1Blind.inkSegments.length) {
    const boxes = ngSub.stage1Blind.inkSegments
      .map((seg) => clampNormalizedBox(seg.normalizedBox))
      .filter((b): b is NormalizedEvidenceBox => Boolean(b));
    if (boxes.length > 0) {
      const merged = clampNormalizedBox([
        Math.min(...boxes.map((b) => b[0])),
        Math.min(...boxes.map((b) => b[1])),
        Math.max(...boxes.map((b) => b[2])),
        Math.max(...boxes.map((b) => b[3]))
      ]);
      if (merged) return { box: merged };
    }
  }

  const smCrop = record.result.smallQuestionAudit?.crops.find((c) => c.subquestionId === subquestionId);
  if (smCrop) {
    const box = clampNormalizedBox(smCrop.coordinate);
    if (box || smCrop.artifactFileName) {
      return { box, cropArtifactFileName: smCrop.artifactFileName };
    }
  }

  const lineBox = getBoxFromLines(record, subquestionId, evidenceLineIds);
  if (lineBox) {
    return { box: lineBox };
  }

  const agentRegions = record.result.responsesAgentAudit?.rounds
    .flatMap((round) => round.toolCalls)
    .flatMap((call) => call.regions) ?? [];
  if (agentRegions.length > 0) {
    const box = clampNormalizedBox(agentRegions[0]?.normalizedRegion);
    if (box) {
      return { box, cropArtifactFileName: agentRegions[0]?.artifactFileName };
    }
  }

  return {};
}

/**
 * 提取某条记录用于在整卷原图上绘制的所有矢量红框/绿框标注（去重、防越界）。
 */
export function collectRecordEvidenceAnnotations(
  record: AnalyticsTemplateRecordSnapshot,
  rubricSubquestions: readonly SubquestionRubric[]
): EvidenceBoxAnnotation[] {
  const annotations: EvidenceBoxAnnotation[] = [];
  const subqMap = new Map<string, SubquestionResult>(
    (record.result.subquestions ?? []).map((sq) => [sq.id, sq])
  );
  const orderedSubqs: Array<{ id: string; title: string; result?: SubquestionResult }> =
    rubricSubquestions.length > 0
      ? rubricSubquestions.map((sq) => ({
          id: sq.id,
          title: sq.title,
          result: subqMap.get(sq.id)
        }))
      : (record.result.subquestions ?? []).map((sq) => ({
          id: sq.id,
          title: sq.title,
          result: sq
        }));

  const seenBoxKeys = new Set<string>();

  orderedSubqs.forEach((entry, idx) => {
    const sqRes = entry.result;
    const lineIds = [
      ...(sqRes?.finalAnswerEvidenceLineIds ?? []),
      ...((sqRes?.decisions ?? []).flatMap((d) => d.evidenceLineIds ?? []))
    ];
    const resolved = resolveSubquestionEvidenceBox(record, entry.id, lineIds);
    if (!resolved.box) return;
    const key = `${entry.id}:${resolved.box.join(",")}`;
    if (seenBoxKeys.has(key)) return;
    seenBoxKeys.add(key);

    const heading = formatCleanSubquestionTitle(entry.title, idx);
    const maxScore = sqRes?.maxScore ?? rubricSubquestions[idx]?.maxScore ?? 0;
    const score = sqRes?.score ?? 0;
    let tone: EvidenceBoxAnnotation["tone"] = "loss";
    if (sqRes?.finalAnswerStatus === "uncertain" || (sqRes?.decisions ?? []).some((d) => d.status === "unreadable")) {
      tone = "review";
    } else if (maxScore > 0 && score >= maxScore - 1e-6) {
      tone = "awarded";
    }
    const caption = sqRes
      ? `${heading.badge} ${formatScoreNumber(score)}/${formatScoreNumber(maxScore)}分`
      : heading.badge;

    annotations.push({
      index: annotations.length + 1,
      subquestionId: entry.id,
      subquestionLabel: heading.fullLabel,
      tone,
      box: resolved.box,
      caption
    });
  });

  return annotations;
}

function guessMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_TO_MIME[ext] ?? "image/jpeg";
}

async function readDiskImageAsDataUri(diskPath: string): Promise<string | undefined> {
  if (!existsSync(diskPath)) return undefined;
  try {
    const buf = await readFile(diskPath);
    if (buf.byteLength === 0) return undefined;
    const mime = guessMimeTypeFromPath(diskPath);
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return undefined;
  }
}

function findMatchingArtifact(
  artifacts: readonly GradingArtifact[] | undefined,
  fileName: string | undefined
): GradingArtifact | undefined {
  if (!fileName || !artifacts?.length) return undefined;
  return artifacts.find(
    (a) => a.fileName === fileName || a.id === fileName || a.url.endsWith(`/${fileName}`)
  );
}

/**
 * 默认离线图片解析器：将本地答卷原图或切片读取为 Base64 Data URI，保证导出的 HTML 脱离服务器后 100% 离线可见。
 */
export async function defaultReportImageResolver(params: {
  templateId: string;
  record: AnalyticsTemplateRecordSnapshot;
  preferredArtifactFileName?: string;
  cropImageUrl?: string;
}): Promise<ReportImageAsset> {
  const { templateId, record, preferredArtifactFileName, cropImageUrl } = params;

  // 1. 优先尝试读取指定高清切片产物
  if (preferredArtifactFileName) {
    const hit = findMatchingArtifact(record.artifacts, preferredArtifactFileName);
    const candidateNames = [hit?.id, preferredArtifactFileName].filter((v): v is string => Boolean(v));
    for (const diskName of candidateNames) {
      const diskPath = resolveGradingArtifactPath(record.result.id, diskName);
      if (diskPath) {
        const dataUri = await readDiskImageAsDataUri(diskPath);
        if (dataUri) return { dataUri, fallbackUrl: sanitizeImageSrc(hit?.url), missing: false };
      }
    }
  }

  // 2. 若显式传入 cropImageUrl（例如 /api/grading-artifacts/:resultId/:fileName）
  if (cropImageUrl && cropImageUrl.startsWith("/api/grading-artifacts/")) {
    const parts = cropImageUrl.slice("/api/grading-artifacts/".length).split("/");
    const resultId = parts[0] ? decodeURIComponent(parts[0]) : record.result.id;
    const diskName = parts[1] ? decodeURIComponent(parts[1]) : "";
    const diskPath = diskName ? resolveGradingArtifactPath(resultId, diskName) : null;
    if (diskPath) {
      const dataUri = await readDiskImageAsDataUri(diskPath);
      if (dataUri) return { dataUri, fallbackUrl: sanitizeImageSrc(cropImageUrl), missing: false };
    }
  }

  // 3. 回落到整卷答卷原图（通过 answerImageDiskName 或 URL 解析）
  let diskName = record.answerImageDiskName;
  if (!diskName && record.answerImageUrl.startsWith("/api/history-assets/")) {
    const parts = record.answerImageUrl.slice("/api/history-assets/".length).split("/");
    diskName = parts[1] ? decodeURIComponent(parts[1]) : undefined;
  }
  if (diskName) {
    const diskPath = resolveAssetPath(templateId, diskName);
    if (diskPath) {
      const dataUri = await readDiskImageAsDataUri(diskPath);
      if (dataUri) {
        return { dataUri, fallbackUrl: sanitizeImageSrc(record.answerImageUrl), missing: false };
      }
    }
  }

  // 4. 磁盘不可读时，若存在安全的 data: 或 URL 则保留为 fallback，否则标记 missing
  const safeFallback = sanitizeImageSrc(cropImageUrl) ?? sanitizeImageSrc(record.answerImageUrl);
  if (safeFallback?.startsWith("data:image/")) {
    return { dataUri: safeFallback, missing: false };
  }
  return {
    fallbackUrl: safeFallback,
    missing: !safeFallback
  };
}

export function buildDownloadContentDisposition(fileName: string): string {
  const safeBase = fileName
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 96) || "report.html";
  const asciiFallback = safeBase
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_")
    || "report.html";
  const encodedUtf8 = encodeURIComponent(safeBase);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export function formatReportDate(isoOrDate?: string): string {
  const date = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 渲染叠加在紧贴原卷图片像素盒之上的 SVG 矢量红框/绿框层 + 防畸变 HTML 编号角标（0..1000 归一化坐标系）。
 */
export function renderEvidenceOverlaySvg(annotations: readonly EvidenceBoxAnnotation[]): string {
  if (!annotations.length) return "";
  const shapes = annotations
    .map((ann) => {
      const [x1, y1, x2, y2] = ann.box;
      const w = Math.max(4, x2 - x1);
      const h = Math.max(4, y2 - y1);
      const stroke = ann.tone === "loss" ? "#dc2626" : ann.tone === "review" ? "#d97706" : "#16a34a";
      const fill = ann.tone === "loss"
        ? "rgba(220, 38, 38, 0.10)"
        : ann.tone === "review"
          ? "rgba(217, 119, 6, 0.12)"
          : "rgba(22, 163, 74, 0.08)";
      return [
        `<g class="evidence-box tone-${ann.tone}">`,
        `<rect x="${x1}" y="${y1}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2.5" stroke-dasharray="${ann.tone === "awarded" ? "8 4" : "none"}" vector-effect="non-scaling-stroke"/>`,
        `</g>`
      ].join("");
    })
    .join("");

  const badges = annotations
    .map((ann) => {
      const [x1, y1] = ann.box;
      const leftPct = Math.max(0.5, Math.min(82, x1 / 10)).toFixed(2);
      const topPct = (y1 >= 42 ? (y1 - 36) / 10 : Math.min(92, (y1 + 6) / 10)).toFixed(2);
      const bg = ann.tone === "loss" ? "#dc2626" : ann.tone === "review" ? "#d97706" : "#16a34a";
      return `<span class="evidence-box-badge tone-${ann.tone}" style="left:${leftPct}%;top:${topPct}%;background:${bg};">${escapeHtml(`${ann.index}. ${ann.caption}`)}</span>`;
    })
    .join("");

  return `<svg class="evidence-overlay-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="原卷红框证据标注层">${shapes}</svg><div class="evidence-badge-layer" aria-hidden="true">${badges}</div>`;
}
