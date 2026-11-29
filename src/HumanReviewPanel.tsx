import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  FileWarning,
  Globe2,
  LoaderCircle,
  Maximize2,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles,
  ZoomIn,
  ZoomOut
} from "lucide-react";
import type {
  GradingArtifact,
  GradingHistoryRecord,
  GradingResult,
  HumanReviewStatus,
  QuestionType,
  Rubric,
  SubjectId,
  SubquestionResult
} from "../shared/types";
import {
  formatRecordTaskLabel,
  getEffectiveHumanReview,
  getSourceAdapterDescriptor,
  inferSourceContextFromRecord
} from "../shared/gradingPlatform";
import { api } from "./api";
import { prefetchAnswerImage } from "./answerImage";
import { MaterialFormulaPreview, MathText, RichFormulaText } from "./Formula";
import { buildReadableFallbackText, prettifyInlinePhysicsLabel } from "./math";
import { subquestionDeductionOverview } from "./teacherWorkspace";

export type HistoryRecordDetailRow = {
  record: GradingHistoryRecord;
  templateId: string;
  templateTitle: string;
  rubric: Rubric;
  revision?: string;
};

export const SELECT_OPTICAL_ARTIFACT_EVENT = "hengzhun:select-optical-artifact";

export type SelectOpticalArtifactDetail = {
  recordId: string;
  artifactId: string;
  artifactFileName: string;
};

function toSafeArtifactId(subquestionId: string): string {
  return String(subquestionId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function unwrapAuditVerdictPrefix(input: string): string {
  let text = input;
  const marker = /终审裁决\s*([（(])/;
  for (let guard = 0; guard < 3; guard += 1) {
    const match = marker.exec(text);
    if (!match || match.index === undefined) break;
    const openChar = match[1];
    const openIdx = match.index + match[0].length - 1;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "(" || ch === "（") depth += 1;
      else if (ch === ")" || ch === "）") {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx > openIdx && (openChar === "(" || openChar === "（")) {
      const inner = text.slice(openIdx + 1, closeIdx).trim();
      const tail = text.slice(closeIdx + 1).replace(/^[。；;\s]+/, "");
      text = `${text.slice(0, match.index)}${inner}${tail ? ` ${tail}` : ""}`.trim();
    } else {
      break;
    }
  }
  return text;
}

/**
 * 将小问标题或 ID 规范化为适合胶囊与标题栏展示的简短中文标识，避免暴露内部键名或重复包裹“第…空”。
 */
export function formatSubquestionShortLabel(
  rawTitle?: string,
  rawId?: string,
  questionType?: QuestionType
): string {
  const cleanMachineId = (val: string) =>
    val
      .replace(/^(?:sub|sq|blank|q)[_-]+/i, "")
      .replace(/^(\d+)_(\d+)$/, "($1)第$2空")
      .trim();
  const title = (rawTitle || "")
    .replace(/^(?:sub_\w+|\d+_\d+)\s*[·•]\s*/i, "")
    .trim();
  const id = cleanMachineId((rawId || "").trim());
  const primary = title || id;
  if (!primary) return "当前小问";
  if (/[问空题]/.test(primary)) return primary;
  if (/^\(\d+\)$|^（\d+）$/.test(primary)) {
    const normalized = primary.replace(/^（(\d+)）$/, "($1)");
    return questionType === "small" ? `第${normalized}空` : `第${normalized}问`;
  }
  if (/^\d+$/.test(primary)) {
    return questionType === "small" ? `第(${primary})空` : `第(${primary})问`;
  }
  return primary;
}

/**
 * 将机器生成的评分点键名（如 `sp_1_1`、`2_1`）转换为教师可读的 `1-1` 编号。
 */
export function formatTeacherPointCode(rawPointId: string, subIndex: number, pointIndex: number): string {
  const trimmed = (rawPointId || "").trim();
  if (!trimmed) return `${subIndex + 1}-${pointIndex + 1}`;
  if (/^(?:sp|point|pt|sub|score|item|p)[_-]/i.test(trimmed) || /^\d+_\d+$/.test(trimmed) || /^q\d+[-_]p\d+$/i.test(trimmed)) {
    return `${subIndex + 1}-${pointIndex + 1}`;
  }
  return trimmed;
}

/**
 * 隐藏主标题与卡片副标题中的十六进制页面指纹（如 `zhixue:9123bc8b`），保留在悬浮提示中供排障核查。
 */
export function cleanRecordDisplayTitle(rawTitle: string): string {
  return (rawTitle || "")
    .replace(/\s*·\s*zhixue:([0-9a-f]{4,})/gi, (_, hex: string) => `（尾号 ${hex.slice(-4)}）`)
    .replace(/\s*（zhixue:([0-9a-f]{4,})）/gi, (_, hex: string) => `（尾号 ${hex.slice(-4)}）`)
    .trim();
}

export function stripRawFingerprintClue(rawClue: string): string {
  return (rawClue || "")
    .split(/\s*·\s*/)
    .filter((part) => part && !/^(?:页面指纹|图像\s*#|记录\s*[0-9a-f])/i.test(part))
    .join(" · ")
    .trim();
}

/**
 * 清洗后端或大模型判分说明中可能残留的内部阶段名、审计外壳、英文字段名与判决书套话，
 * 确保教师端界面严格遵守「零机器黑话」与「反同义反复」红线。
 */
export function sanitizeTeacherCopy(raw?: string): string {
  if (!raw) return "";
  let text = unwrapAuditVerdictPrefix(raw.trim());
  text = text
    .replace(/NextGen\s*阶段\s*1\s*零先验盲读确认/gi, "卷面扫描确认")
    .replace(/零先验盲读确认/g, "卷面扫描确认")
    .replace(/Stage\s*1\s*(?:零先验)?(?:盲读)?/gi, "初轮卷面识别")
    .replace(/Stage\s*2\s*(?:判分)?/gi, "评分细则核对")
    .replace(/Stage\s*3\s*(?:仲裁)?/gi, "扩视野复查")
    .replace(/阶段\s*1\s*(?:零先验)?(?:盲读)?/g, "初轮卷面识别")
    .replace(/阶段\s*2/g, "评分细则核对")
    .replace(/阶段\s*3/g, "扩视野复查")
    .replace(/^初检确认正确并通过本地硬校验\s*[:：]\s*/g, "")
    .replace(/通过本地硬校验\s*[:：]?\s*/g, "")
    .replace(/首轮已确认该小问最终答案正确[，,]\s*按规则直接满分[；;，,]\s*本次未执行小分审验。?/g, "最终结论与标准一致，按规则直接赋满分。")
    .replace(/[；;，,\s]*本次未执行小分审验。?/g, "")
    .replace(/首轮识别为[^；;。]*[；;]\s*局部视觉复核确认最终答案为[“"]?未写出最终答案[”"]?。?/g, "卷面未写出最终结果。")
    .replace(/首轮识别为[^；;。]*[；;]\s*局部视觉复核确认最终答案为/g, "核对卷面作答为")
    .replace(/局部视觉复核确认最终答案为[“"]?未写出最终答案[”"]?。?/g, "卷面未写出最终结果。")
    .replace(/局部视觉复核确认最终答案为/g, "卷面作答为")
    .replace(/经比对高清局部切片与整页全景图[，,]\s*该空视野完整无截断[，,]\s*/g, "")
    .replace(/全景图视野完整[^，。]*[，。]\s*/g, "")
    .replace(/盲审将[^。]*?(?:挑刺审查|整卷初检)[^。]*?终审判定为正确。?/g, "经复查确认该空作答正确。")
    .replace(/盲审[^。]*?挑刺审查[^。]*?[，,]\s*/g, "")
    .replace(/[，,；;\s]*前期存疑已消解[，,]\s*打分可靠性无风险。?/g, "")
    .replace(/[（(]\s*(?:incorrect|correct|missing|partial|uncertain|satisfied|not_satisfied|not_present)\s*[）)]/gi, "")
    .replace(
      /考生(?:确切手写)?作答为[“"]([^”"]+)[”"][，,]\s*([^。]+?)。\s*参考答案为[“"]([^”"]+)[”"][，,]\s*故判定为(?:错误|不正确)。?/g,
      "作答为“$1”（标准答案 $3），$2。"
    )
    .replace(
      /参考答案为[“"]([^”"]+)[”"][，,]\s*考生(?:确切手写)?(?:选|填|作答为?)[“"]?([^”"，。]+)[”"]?[，,]\s*([^。]+?)[，,]\s*故判定为(?:错误|不正确)。?/g,
      "作答为“$2”（标准答案 $1），$3。"
    )
    .replace(
      /考生(?:确切手写)?作答为[“"]([^”"]+)[”"][，,]\s*与参考答案[“"]?([^”"，。]*)[”"]?一致[，,]\s*故判定为正确。?/g,
      "作答为“$1”，与标准答案一致。"
    )
    .replace(/\banti_washout\b/gi, "划改笔迹复查")
    .replace(/\bstroke_alteration_audit\b/gi, "疑似划改笔迹复查")
    .replace(/\bprior_anchor_flip\b/gi, "初判与复核不一致")
    .replace(/\bscore_sensitive_ambiguity\b/gi, "关键符号字形相近")
    .replace(/\blow_confidence_review\b/gi, "字迹存疑扩视野复核")
    .replace(/\bcrop_truncation\b|\bcrop_truncated\b/gi, "边缘笔迹贴近框线")
    .replace(/\bjudge_uncertain_or_risk\b/gi, "字迹存在疑问")
    .replace(/\bambiguous_glyph\b/gi, "字符近似难辨")
    .replace(/\balteration_conflict\b/gi, "多处涂改重叠")
    .replace(/\billegible_handwriting\b/gi, "字迹潦草难辨")
    .replace(/\bstruck_out\b/gi, "已划除笔迹")
    .replace(/\boverwritten\b/gi, "重描覆盖笔迹")
    .replace(/\bmarginal_draft\b/gi, "边缘草稿")
    .replace(/\bprinted_artifact\b/gi, "印刷底纹")
    .replace(/\bactive\b/gi, "有效作答")
    .replace(/[，,；;\s]*置信度\s*(?:[01](?:\.\d+)?|\d{1,3}(?:\.\d+)?%)/g, "")
    .replace(/（\s*）/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/。。+/g, "。")
    .trim();
  return text;
}

/**
 * 将缓存图像产物映射为一线物理教师 1 秒可读的中文语义标签，杜绝暴露英文缓存文件名。
 */
export function formatArtifactTeacherLabel(artifact: GradingArtifact, result: GradingResult): string {
  const fileName = (artifact.fileName || "").trim();
  const id = (artifact.id || "").trim();
  const qType = result.nextgenAudit?.questionType;

  if (
    artifact.category === "preprocessed_answer" ||
    /^(preprocessed-answer|student-answer-preprocessed|学生答卷-预处理后)/i.test(fileName) ||
    /^(preprocessed-answer|student-answer-preprocessed)/i.test(id)
  ) {
    return "预处理整卷";
  }

  if (
    (result.nextgenAudit?.anchorMapArtifactFileName && fileName === result.nextgenAudit.anchorMapArtifactFileName) ||
    /^nextgen-anchor-map\./i.test(fileName)
  ) {
    return "全卷题号定位图";
  }

  const exactCrop = result.nextgenAudit?.crops.find((c) => c.artifactFileName === fileName);
  if (exactCrop) {
    const matchedSub = result.subquestions.find((s) => s.id === exactCrop.subquestionId);
    const label = formatSubquestionShortLabel(exactCrop.title || matchedSub?.title, exactCrop.subquestionId, qType);
    return `${label} 超清特写`;
  }

  const exactExpanded = result.nextgenAudit?.crops.find((c) => c.expandedArtifactFileName === fileName);
  if (exactExpanded) {
    const matchedSub = result.subquestions.find((s) => s.id === exactExpanded.subquestionId);
    const label = formatSubquestionShortLabel(exactExpanded.title || matchedSub?.title, exactExpanded.subquestionId, qType);
    return `${label} 涂改扩视野图`;
  }

  const resolveSubLabelBySlug = (slug: string, fallbackType?: QuestionType): string => {
    const cleanSlug = slug.trim();
    const fromNextgenCrop = result.nextgenAudit?.crops.find(
      (c) => c.subquestionId === cleanSlug || toSafeArtifactId(c.subquestionId) === cleanSlug
    );
    const fromSub = result.subquestions.find(
      (s) => s.id === cleanSlug || toSafeArtifactId(s.id) === cleanSlug
    );
    return formatSubquestionShortLabel(
      fromNextgenCrop?.title || fromSub?.title,
      fromNextgenCrop?.subquestionId || fromSub?.id || cleanSlug.replace(/^_+|_+$/g, ""),
      fallbackType ?? qType
    );
  };

  const nextgenCropMatch = /^nextgen-subquestion-(.+)-crop\.[^.]+$/i.exec(fileName);
  if (nextgenCropMatch) {
    return `${resolveSubLabelBySlug(nextgenCropMatch[1])} 超清特写`;
  }

  const nextgenExpandedMatch = /^nextgen-arbiter-(.+)-expanded\.[^.]+$/i.exec(fileName);
  if (nextgenExpandedMatch) {
    return `${resolveSubLabelBySlug(nextgenExpandedMatch[1])} 涂改扩视野图`;
  }

  const smallAuditCrop = result.smallQuestionAudit?.crops.find((c) => c.artifactFileName === fileName);
  if (smallAuditCrop) {
    const label = formatSubquestionShortLabel(smallAuditCrop.title, smallAuditCrop.subquestionId, "small");
    return `${label} 超清特写`;
  }

  const smallBlankMatch = /^small-blank-(.+)-crop\.[^.]+$/i.exec(fileName);
  if (smallBlankMatch) {
    return `${resolveSubLabelBySlug(smallBlankMatch[1], "small")} 超清特写`;
  }

  const stagedSubMatch = /^subquestion-(.+)-crop\.[^.]+$/i.exec(fileName);
  if (stagedSubMatch) {
    return `${resolveSubLabelBySlug(stagedSubMatch[1])} 作答特写`;
  }

  const localReviewMatch = /^responses-agent-local-review-(.+)\.[^.]+$/i.exec(fileName);
  if (localReviewMatch) {
    return `${resolveSubLabelBySlug(localReviewMatch[1])} 局部复查图`;
  }

  if (/grid/i.test(fileName)) return "全卷定位网格图";
  if (/^responses-agent-/i.test(fileName)) return "局部放大检视图";

  const questionImgMatch = /^题目图片[-_]?(\d+)/.exec(fileName);
  if (questionImgMatch) return `题目配图 ${Number(questionImgMatch[1])}`;

  const refImgMatch = /^参考答案图片[-_]?(\d+)/.exec(fileName);
  if (refImgMatch) return `参考答案图 ${Number(refImgMatch[1])}`;

  const stripped = fileName.replace(/\.(webp|png|jpe?g|gif|bmp)$/i, "");
  if (/[\u4e00-\u9fa5]/.test(stripped) && !/(nextgen|arbiter|preprocessed|stage)/i.test(stripped)) {
    return stripped;
  }
  if (artifact.category === "material") return "题目参考配图";
  if (artifact.category === "agent_region") return "局部细节切图";
  return "卷面辅助视图";
}

export interface NextGenSubquestionEvidenceView {
  cropArtifact?: GradingArtifact;
  expandedArtifact?: GradingArtifact;
  effectiveAnswer: string;
  ignoredAlterations: string[];
  deepReviewLabel?: string;
  forensicNote?: string;
}

/**
 * 提取单个小问在 NextGen 双视野与墨迹分层下的可视证据与涂改对照摘要。
 */
export function extractNextGenSubquestionEvidence(
  result: GradingResult,
  artifacts: GradingArtifact[] | undefined,
  sub: SubquestionResult
): NextGenSubquestionEvidenceView | null {
  const audit = result.nextgenAudit;
  if (!audit) return null;

  const imageArtifacts = (artifacts ?? []).filter(
    (item) => item.mimeType.toLowerCase().startsWith("image/") && !/\.json(l)?$/i.test(item.fileName) && Boolean(item.url)
  );
  const byFileName = new Map(imageArtifacts.map((item) => [item.fileName, item]));
  const safeId = toSafeArtifactId(sub.id);

  const cropMeta =
    audit.crops.find((c) => c.subquestionId === sub.id) ??
    audit.crops.find((c) => toSafeArtifactId(c.subquestionId) === safeId);

  const cropArtifact =
    (cropMeta ? byFileName.get(cropMeta.artifactFileName) : undefined) ??
    imageArtifacts.find((item) => item.fileName === `nextgen-subquestion-${safeId}-crop.webp`);

  const expandedArtifact =
    (cropMeta?.expandedArtifactFileName ? byFileName.get(cropMeta.expandedArtifactFileName) : undefined) ??
    imageArtifacts.find((item) => item.fileName === `nextgen-arbiter-${safeId}-expanded.webp`);

  const subAudit =
    audit.subquestions.find((s) => s.subquestionId === sub.id) ??
    audit.subquestions.find((s) => toSafeArtifactId(s.subquestionId) === safeId);

  const inkSegments = subAudit?.stage1Blind.inkSegments ?? [];
  const rawAlterations = inkSegments
    .filter((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")
    .map((seg) => sanitizeTeacherCopy(seg.text || seg.latex || seg.visualNote))
    .filter(Boolean);
  const ignoredAlterations = [...new Set(rawAlterations)];

  const activeSnippets = inkSegments
    .filter((seg) => seg.layer === "active")
    .map((seg) => (seg.latex || seg.text || "").trim())
    .filter(Boolean);

  const effectiveAnswer = (
    sub.studentFinalAnswer ||
    subAudit?.stage3Arbiter?.resolvedExpression ||
    subAudit?.stage2Judge?.cropObservedAnswer ||
    subAudit?.stage1Blind.effectiveTranscription ||
    activeSnippets.join("；") ||
    ""
  ).trim();

  let deepReviewLabel: string | undefined;
  const triggeredDeepReview =
    Boolean(subAudit?.stage3Arbiter) ||
    subAudit?.resolutionStage === "stage3_arbiter" ||
    audit.arbiterSubquestionIds.includes(sub.id);

  if (triggeredDeepReview) {
    if (ignoredAlterations.length > 1) {
      deepReviewLabel = "发现多处涂改已剥离作废项";
    } else if (subAudit?.conflictTriggers.includes("stroke_alteration_audit")) {
      deepReviewLabel = "经微距与同卷笔迹对照复查涂改";
    } else if (ignoredAlterations.length === 1 || subAudit?.conflictTriggers.includes("anti_washout")) {
      deepReviewLabel = "经扩视野复查涂改笔迹";
    } else if (subAudit?.conflictTriggers.includes("low_confidence_review")) {
      deepReviewLabel = "字迹存疑扩视野复核";
    } else if (subAudit?.conflictTriggers.includes("crop_truncation")) {
      deepReviewLabel = "经扩视野复查边缘完整笔迹";
    } else {
      deepReviewLabel = "经扩视野复查字迹细节";
    }
  }

  const forensicNote = subAudit?.stage3Arbiter?.visualForensicSummary
    ? sanitizeTeacherCopy(subAudit.stage3Arbiter.visualForensicSummary)
    : undefined;

  return {
    cropArtifact,
    expandedArtifact,
    effectiveAnswer,
    ignoredAlterations,
    deepReviewLabel,
    forensicNote
  };
}

export function siteSubmissionBadge(
  record: Pick<GradingHistoryRecord, "siteSubmission" | "sourceContext" | "result" | "answerImage">
): {
  tone: "verified" | "uncertain" | "legacy" | "local" | "unsubmitted";
  label: string;
  compactLabel: string;
} {
  const explicit = record.siteSubmission;
  if (explicit?.status === "submitted_verified") {
    return {
      tone: "verified",
      label: `智学网已提交 ${explicit.submittedScore ?? "--"} 分${explicit.markedExcellent ? " · 已标优" : ""}`,
      compactLabel: `已交 ${explicit.submittedScore ?? "--"}分`
    };
  }
  if (explicit?.status === "submit_uncertain") {
    return {
      tone: "uncertain",
      label: "提交待核对（流水线已阻断）",
      compactLabel: "提交受阻"
    };
  }

  const source = inferSourceContextFromRecord(record);
  if (source.sourceType === "local_images") {
    return {
      tone: "local",
      label: "本机试批（不写智学网）",
      compactLabel: "本机试批"
    };
  }
  if (!explicit) {
    return {
      tone: "legacy",
      label: "已完成批改（早期批量记录）",
      compactLabel: "自动批改完成"
    };
  }
  return {
    tone: "unsubmitted",
    label: "未写回智学网（已阻断）",
    compactLabel: "未写回"
  };
}

export function humanReviewBadge(record: Pick<GradingHistoryRecord, "result" | "humanReview">): {
  tone: "auto" | "confirmed" | "suggested" | "done" | "pending";
  label: string;
  needsAttention: boolean;
} {
  const review = getEffectiveHumanReview(record);
  if (review.status === "manual_site_edit_confirmed") {
    return {
      tone: "done",
      label: review.suggestedScore !== undefined ? `已在智学网改分 (${review.suggestedScore})` : "已在智学网改分",
      needsAttention: false
    };
  }
  if (review.status === "suggested_change") {
    return {
      tone: "suggested",
      label: `建议改分 ${review.suggestedScore ?? "--"} 分（仅本机）`,
      needsAttention: true
    };
  }
  if (review.status === "confirmed_ai") {
    return { tone: "confirmed", label: "人工确认无误", needsAttention: false };
  }
  if (record.result.status === "needs_review" || (record.result.reviewReasons?.length ?? 0) > 0) {
    return { tone: "pending", label: "需人工复核", needsAttention: true };
  }
  return { tone: "auto", label: "自动批改完成", needsAttention: false };
}

function isUnattemptedBlankSubquestion(sub: SubquestionResult): boolean {
  if (sub.score > 0 || sub.finalAnswerStatus === "correct") return false;
  if (sub.finalAnswerStatus === "missing") return true;
  const answer = (sub.studentFinalAnswer || "").trim();
  const hasWrittenAnswer = Boolean(answer) && !/^(未写出|未作答|空白|无作答|\[空白\])$/i.test(answer);
  if (hasWrittenAnswer) return false;
  return sub.decisions.length > 0 && sub.decisions.every(
    (d) =>
      d.awardedScore === 0 &&
      (d.status === "not_present" ||
        d.decisionSource === "synthetic_missing" ||
        /未作答|空白|未提供|未写出|仅写有题号/.test(d.reason || ""))
  );
}

/**
 * 清晰展示“AI 计算分 / 智学网提交状态 / 人工建议修正分 / 教师原生改分确认”四重分离状态，
 * 避免将本地复核记录误认为已经回写智学网。
 */
export function FourStateScoreCard({
  record,
  commercialStandalone = false
}: {
  record: GradingHistoryRecord;
  commercialStandalone?: boolean;
}) {
  const siteBadge = siteSubmissionBadge(record);
  const submission = record.siteSubmission;
  const review = getEffectiveHumanReview(record);
  const source = inferSourceContextFromRecord(record);
  const descriptor = getSourceAdapterDescriptor(source.adapterId);
  const submittedText = commercialStandalone
    ? "仅本地预判"
    : submission?.status === "submitted_verified"
      ? `${submission.submittedScore ?? "--"} / ${submission.submittedMaxScore ?? record.result.maxScore}`
      : siteBadge.compactLabel;

  return (
    <section className="optical-four-state-card" aria-label={commercialStandalone ? "预判与教师终审状态对照" : "判分与站点状态分离对照"}>
      <div className="optical-four-state-grid">
        <article className="state-ai">
          <span>{commercialStandalone ? "AI 预判分数" : "AI 计算分数"}</span>
          <strong>{record.result.score} <small>/ {record.result.maxScore}</small></strong>
          <small>{record.result.status === "needs_review" ? "风险分流 · 待复核" : "高置信预判"}</small>
        </article>
        <article className={`state-site ${commercialStandalone ? "local" : (submission?.status ?? siteBadge.tone)}`}>
          <span>{commercialStandalone ? "合规隔离边界" : "智学网提交状态"}</span>
          <strong>{submittedText}</strong>
          <small>
            {commercialStandalone
              ? "独立商业模式 · 零第三方网阅回写"
              : submission?.status === "submitted_verified"
                ? `${submission.markedExcellent ? "已标“优” · " : ""}${submission.submittedAt ? new Date(submission.submittedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "已校验"}`
                : siteBadge.label}
          </small>
        </article>
        <article className={`state-suggested ${review.suggestedScore !== undefined ? "has-value" : ""}`}>
          <span>人工建议修正分数</span>
          <strong>{review.suggestedScore !== undefined ? `${review.suggestedScore} / ${record.result.maxScore}` : "未修改"}</strong>
          <small>仅本机记录 · 不自动回写</small>
        </article>
        <article className={`state-manual ${review.status === "manual_site_edit_confirmed" ? "confirmed" : ""}`}>
          <span>{commercialStandalone ? "教师终审放行状态" : "智学网手动改分确认"}</span>
          <strong>
            {review.status === "manual_site_edit_confirmed"
              ? (commercialStandalone ? "教师已终审放行" : "教师已确认修改")
              : (commercialStandalone ? "待教师终审" : "无改分登记")}
          </strong>
          <small>
            {review.manualSiteEditConfirmedAt
              ? new Date(review.manualSiteEditConfirmedAt).toLocaleString("zh-CN", { hour12: false })
              : commercialStandalone
                ? "核对原卷证据后由教师本地终审放行"
                : descriptor.capabilities.supportsPostReviewWriteBack
                  ? "等待回写"
                  : "如需改分请在智学网原生页操作"}
          </small>
        </article>
      </div>
    </section>
  );
}

/**
 * 本地人工复核表单：仅保留本机复核意见、建议分与“我已在智学网原生页手动改分”显式确认。
 */
export function HumanReviewPanel({
  record,
  subject,
  onUpdated,
  onJumpToBrowser,
  compact = false,
  commercialStandalone = false
}: {
  record: GradingHistoryRecord;
  subject?: SubjectId;
  onUpdated: (row: HistoryRecordDetailRow) => void;
  onJumpToBrowser?: () => void;
  compact?: boolean;
  commercialStandalone?: boolean;
}) {
  const effectiveSubject = subject ?? record.rubricSnapshot?.subject;
  const existing = getEffectiveHumanReview(record);
  const source = inferSourceContextFromRecord(record);
  const descriptor = getSourceAdapterDescriptor(source.adapterId);
  const [suggestedScoreInput, setSuggestedScoreInput] = useState(
    existing.suggestedScore !== undefined ? String(existing.suggestedScore) : ""
  );
  const [flaggedIds, setFlaggedIds] = useState<Set<string>>(
    () => new Set(existing.flaggedSubquestionIds ?? [])
  );
  const [reviewNote, setReviewNote] = useState(existing.reviewNote ?? "");
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const activeRecordIdRef = useRef(record.id);
  activeRecordIdRef.current = record.id;

  useEffect(() => {
    const next = getEffectiveHumanReview(record);
    setSuggestedScoreInput(next.suggestedScore !== undefined ? String(next.suggestedScore) : "");
    setFlaggedIds(new Set(next.flaggedSubquestionIds ?? []));
    setReviewNote(next.reviewNote ?? "");
    setSaving(null);
    setError("");
    setNotice("");
  }, [record.id, record.humanReview?.reviewedAt, record.humanReview?.status]);

  const toggleSubquestionFlag = (id: string) => {
    setFlaggedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const saveReview = async (mode: HumanReviewStatus, confirmManualSiteEdit = false) => {
    if (saving) return;
    const targetRecordId = record.id;
    setError("");
    setNotice("");
    const parsedScore = suggestedScoreInput.trim() === "" ? undefined : Number(suggestedScoreInput);
    if (parsedScore !== undefined && (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > record.result.maxScore)) {
      setError(`建议修正分数必须在 0 到 ${record.result.maxScore} 之间`);
      return;
    }
    if (mode === "suggested_change" && parsedScore === undefined && !reviewNote.trim()) {
      setError("请至少填写人工建议修正分数或复核意见");
      return;
    }

    setSaving(confirmManualSiteEdit ? "manual" : mode);
    try {
      const updated = await api<HistoryRecordDetailRow>(
        `/api/history-records/${encodeURIComponent(targetRecordId)}/review`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: mode,
            ...(parsedScore !== undefined ? { suggestedScore: parsedScore } : {}),
            flaggedSubquestionIds: [...flaggedIds],
            reviewNote: reviewNote.trim(),
            confirmManualSiteEdit
          })
        }
      );
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", {
        detail: {
          recordId: updated.record.id,
          kind: "review",
          updatedRow: updated,
          revision: updated.revision
        }
      }));
      if (activeRecordIdRef.current !== targetRecordId) return;
      onUpdated(updated);
      setNotice(
        confirmManualSiteEdit
          ? (commercialStandalone
              ? "已记录「教师终审放行」（成绩修改仅本地归档，不触发任何外部网阅写分）"
              : "已记录“教师已在智学网原生页手动完成改分”（本系统未向网页自动写分）")
          : mode === "confirmed_ai"
            ? "已在本机确认 AI 预判无误并放行"
            : (commercialStandalone
                ? "已保存教师终审修正建议（本地归档）"
                : "已保存本机复核建议（如需改分请在智学网原生页手动修改）")
      );
    } catch (reason) {
      if (activeRecordIdRef.current !== targetRecordId) return;
      setError(reason instanceof Error ? reason.message : "复核记录保存失败");
    } finally {
      if (activeRecordIdRef.current === targetRecordId) {
        setSaving(null);
      }
    }
  };

  return (
    <section className={`optical-review-panel ${compact ? "compact" : ""}`} aria-label="人工复核与改分登记">
      {!compact && (
        <>
          <header className="optical-review-header">
            <div>
              <span>人工复核记录 · 仅本机留痕</span>
              <h4>改分登记与人工确认</h4>
            </div>
            <span className={`optical-review-tier ${descriptor.supportTier}`}>
              {descriptor.badgeLabel}
            </span>
          </header>
          <FourStateScoreCard record={record} commercialStandalone={commercialStandalone} />
        </>
      )}

      <div className="optical-review-form">
        <div className="optical-review-row">
          <label>
            <span>人工建议修正分数（满分 {record.result.maxScore}）</span>
            <input
              type="number"
              min={0}
              max={record.result.maxScore}
              step="0.5"
              value={suggestedScoreInput}
              placeholder={`AI 计算 ${record.result.score}`}
              onChange={(event) => setSuggestedScoreInput(event.target.value)}
            />
          </label>
          {record.result.subquestions.length > 0 && (
            <div className="optical-review-flags">
              <span>标记存疑小问</span>
              <div>
                {record.result.subquestions.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    className={flaggedIds.has(sub.id) ? "active" : ""}
                    onClick={() => toggleSubquestionFlag(sub.id)}
                  >
                    <MathText value={prettifyInlinePhysicsLabel(formatSubquestionShortLabel(sub.title, sub.id, record.result.nextgenAudit?.questionType))} /> ({sub.score}/{sub.maxScore})
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="optical-review-note-wrap">
          <label className="optical-review-note">
            <span>人工复核意见 / 误扣说明</span>
            <textarea
              rows={2}
              value={reviewNote}
              maxLength={2000}
              placeholder="例如：第 (2) 问末尾单位书写涂改后仍可辨认为 m/s，建议从 14 分手动调至 16 分。"
              onChange={(event) => setReviewNote(event.target.value)}
            />
          </label>
          <MaterialFormulaPreview
            text={reviewNote}
            subject={effectiveSubject}
            defaultOpen
            summaryLabel="实时公式预览"
            className="review-note-formula-preview"
          />
        </div>

        {error && <div className="optical-review-feedback error"><AlertTriangle size={14} />{error}</div>}
        {notice && <div className="optical-review-feedback success"><CheckCircle2 size={14} />{notice}</div>}

        <div className="optical-review-actions">
          <button
            type="button"
            className="desktop-secondary-action"
            disabled={saving !== null}
            onClick={() => void saveReview("confirmed_ai", false)}
          >
            {saving === "confirmed_ai" ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
            确认 AI 无误
          </button>
          <button
            type="button"
            className="desktop-save-button"
            disabled={saving !== null}
            onClick={() => void saveReview("suggested_change", false)}
          >
            {saving === "suggested_change" ? <LoaderCircle className="spin" size={14} /> : <FileWarning size={14} />}
            保存本机建议
          </button>
          <button
            type="button"
            className={`optical-manual-confirm-btn ${existing.status === "manual_site_edit_confirmed" ? "confirmed" : ""}`}
            disabled={saving !== null}
            onClick={() => void saveReview("manual_site_edit_confirmed", true)}
          >
            {saving === "manual" ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}
            {commercialStandalone
              ? (existing.status === "manual_site_edit_confirmed" ? "已终审放行" : "教师终审确认放行")
              : (existing.status === "manual_site_edit_confirmed" ? "已确认原生改分" : "我已在智学网手动改分")}
          </button>
          {onJumpToBrowser && !commercialStandalone && (
            <button
              type="button"
              className="desktop-secondary-action"
              onClick={onJumpToBrowser}
            >
              <Globe2 size={14} />
              切到智学网网页
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * 工作台右侧「判分与复核」主视图：
 * 优先高亮展示 AI 的逐小问判分过程、局部超清笔迹特写、涂改双态对照与扣分点，
 * 使教师 3 秒内即可确认判分是否可靠；本机人工复核表单默认收纳在底部抽屉中按需展开。
 */
export const AiDecisionProcessPanel = memo(function AiDecisionProcessPanel({
  row,
  onUpdated,
  onJumpToBrowser,
  onSelectArtifact,
  commercialStandalone = false
}: {
  row: HistoryRecordDetailRow;
  onUpdated: (row: HistoryRecordDetailRow) => void;
  onJumpToBrowser?: () => void;
  onSelectArtifact?: (artifact: GradingArtifact) => void;
  commercialStandalone?: boolean;
}) {
  const { record, rubric } = row;
  const revBadge = humanReviewBadge(record);
  const siteBadge = siteSubmissionBadge(record);
  const review = getEffectiveHumanReview(record);
  const hasCustomReview = review.status === "suggested_change" || review.status === "manual_site_edit_confirmed";
  const allBlank = record.result.subquestions.length > 0 && record.result.subquestions.every(isUnattemptedBlankSubquestion);
  const partialQuestionCount = record.result.subquestions.filter((sub) => sub.score < sub.maxScore && !isUnattemptedBlankSubquestion(sub)).length;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [wideViewSubqIds, setWideViewSubqIds] = useState<Set<string>>(() => new Set());
  const [expandedSubqIds, setExpandedSubqIds] = useState<Set<string>>(() => new Set());
  const [brokenCropUrls, setBrokenCropUrls] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const activeRecordIdRef = useRef(record.id);
  activeRecordIdRef.current = record.id;
  const confirmingRef = useRef(false);

  useEffect(() => {
    setDrawerOpen(false);
    setWideViewSubqIds(new Set());
    setExpandedSubqIds(new Set());
    setBrokenCropUrls(new Set());
    confirmingRef.current = false;
    setConfirming(false);
  }, [record.id, record.humanReview?.status]);

  const rubricSubqMap = useMemo(() => {
    const map = new Map<string, { title: string; points: Map<string, { title: string; expected: string }> }>();
    for (const item of rubric?.subquestions ?? []) {
      const pointMap = new Map<string, { title: string; expected: string }>();
      for (const p of item.scorePoints ?? []) {
        pointMap.set(p.id, { title: p.title, expected: p.expected });
      }
      map.set(item.id, { title: item.title, points: pointMap });
    }
    return map;
  }, [rubric]);

  const syncOpticalStageToArtifact = (artifact: GradingArtifact) => {
    onSelectArtifact?.(artifact);
    window.dispatchEvent(
      new CustomEvent<SelectOpticalArtifactDetail>(SELECT_OPTICAL_ARTIFACT_EVENT, {
        detail: {
          recordId: record.id,
          artifactId: artifact.id,
          artifactFileName: artifact.fileName
        }
      })
    );
  };

  const toggleWideView = (subquestionId: string, nextWide: boolean, targetArtifact?: GradingArtifact) => {
    setWideViewSubqIds((prev) => {
      const next = new Set(prev);
      if (nextWide) next.add(subquestionId);
      else next.delete(subquestionId);
      return next;
    });
    if (targetArtifact) {
      syncOpticalStageToArtifact(targetArtifact);
    }
  };

  const quickConfirmAi = async () => {
    if (confirmingRef.current) return;
    const targetRecordId = record.id;
    confirmingRef.current = true;
    setConfirming(true);
    try {
      const updated = await api<HistoryRecordDetailRow>(
        `/api/history-records/${encodeURIComponent(targetRecordId)}/review`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "confirmed_ai" })
        }
      );
      window.dispatchEvent(new CustomEvent("hengzhun:history-updated", {
        detail: {
          recordId: updated.record.id,
          kind: "review",
          updatedRow: updated,
          revision: updated.revision
        }
      }));
      if (activeRecordIdRef.current !== targetRecordId) return;
      onUpdated(updated);
    } catch {
      if (activeRecordIdRef.current === targetRecordId) {
        setDrawerOpen(true);
      }
    } finally {
      if (activeRecordIdRef.current === targetRecordId) {
        confirmingRef.current = false;
        setConfirming(false);
      }
    }
  };

  const cleanedReviewReasons = useMemo(
    () => (record.result.reviewReasons ?? []).map((item) => sanitizeTeacherCopy(item)).filter(Boolean),
    [record.result.reviewReasons]
  );

  const effectiveQuestionType = record.result.nextgenAudit?.questionType ?? rubric?.questionType;

  return (
    <div className="ai-process-inspector" data-point-overview={partialQuestionCount === 1 ? "true" : "false"}>
      {/* 1. 一眼总览头 */}
      <header className={`ai-verdict-hero ${revBadge.needsAttention ? "attention" : "clean"}`}>
        <div className="ai-verdict-top">
          <div className="ai-verdict-score" aria-label={`自动判分 ${record.result.score} 分，满分 ${record.result.maxScore}`}>
            <strong>{record.result.score}</strong>
            <span>/ {record.result.maxScore} 分</span>
          </div>
          <div className="ai-verdict-badges">
            <span className={`ai-verdict-pill rev-${revBadge.tone}`}>
              {revBadge.tone === "pending" ? <AlertTriangle size={12} /> : <Sparkles size={12} />}
              {revBadge.label}
            </span>
            {(siteBadge.tone === "verified" || siteBadge.tone === "uncertain" || siteBadge.tone === "unsubmitted") && (
              <span className={`ai-verdict-pill site-${siteBadge.tone}`}>
                {siteBadge.compactLabel}
              </span>
            )}
          </div>
        </div>

        {/* 极少数需人工复核时高亮原因 */}
        {revBadge.needsAttention && cleanedReviewReasons.length > 0 && (
          <div className="ai-review-reason-banner" role="alert">
            <AlertTriangle size={15} />
            <div>
              <strong>AI 标记需人工复核原因</strong>
              <p><MathText value={cleanedReviewReasons.join("；")} detectUnwrappedLatex subject={rubric.subject} /></p>
            </div>
          </div>
        )}

        {hasCustomReview && (
          <div className="ai-local-review-summary">
            <span>
              本机复核记录：{review.suggestedScore !== undefined ? `建议 ${review.suggestedScore} 分` : "已填写意见"}
              {review.status === "manual_site_edit_confirmed" ? "（教师已确认在智学网改分）" : "（未自动回写智学网）"}
            </span>
            {review.reviewNote && <small><MathText value={review.reviewNote} detectUnwrappedLatex subject={rubric.subject} /></small>}
          </div>
        )}

        {allBlank && <p className="ai-compact-summary">{record.result.subquestions.length} 个小问均未作答，自动判为 0 分。</p>}
      </header>

      {/* 2. 核心区：逐小问 AI 判分过程、原位超清特写与涂改双态对照 */}
      <div className="ai-subq-process-list">
        {record.result.subquestions.map((sub, subIndex) => {
          const rubricSub = rubricSubqMap.get(sub.id);
          const isFull = sub.score >= sub.maxScore;
          const isBlank = !isFull && isUnattemptedBlankSubquestion(sub);
          const deducted = Math.max(0, Number((sub.maxScore - sub.score).toFixed(2)));
          const answerText = (sub.studentFinalAnswer || "").trim();
          const deductionOverview = subquestionDeductionOverview(sub, rubricSub?.points);
          const nextgenEvidence = extractNextGenSubquestionEvidence(record.result, record.artifacts, sub);
          const hasDualInkStrip = Boolean(nextgenEvidence && nextgenEvidence.ignoredAlterations.length > 0);
          const showingWide = wideViewSubqIds.has(sub.id) && Boolean(nextgenEvidence?.expandedArtifact);
          const activeInlineCrop = showingWide
            ? nextgenEvidence?.expandedArtifact
            : nextgenEvidence?.cropArtifact;
          const displayHeading = formatSubquestionShortLabel(sub.title, sub.id, effectiveQuestionType);
          const cleanedFinalReason = sanitizeTeacherCopy(sub.finalAnswerReason);
          const singlePointNormalizedReason = sub.decisions.length === 1
            ? sanitizeTeacherCopy(sub.decisions[0]?.reason)
            : "";
          const hideDuplicateFinalReason = Boolean(
            cleanedFinalReason &&
            singlePointNormalizedReason &&
            cleanedFinalReason.replace(/[。.\s]/g, "") === singlePointNormalizedReason.replace(/[。.\s]/g, "")
          );
          const allDirectFullCreditPass =
            isFull &&
            sub.decisions.length > 1 &&
            sub.decisions.every((d) => /直接赋?满分/.test(sanitizeTeacherCopy(d.reason)));

          return (
            <section
              key={sub.id}
              id={`ai-subq-${sub.id}`}
              className={`ai-subq-card ${isFull ? "is-full" : isBlank ? "is-blank" : "is-partial"}`}
            >
              <header className="ai-subq-card-head">
                <div className="ai-subq-title-wrap">
                  <strong><MathText value={prettifyInlinePhysicsLabel(displayHeading)} /></strong>
                  {isFull ? (
                    <span className="ai-subq-tag full">✓ 满分</span>
                  ) : isBlank ? (
                    <span className="ai-subq-tag blank">未作答</span>
                  ) : (
                    <span className="ai-subq-tag partial">扣 {deducted} 分</span>
                  )}
                  {nextgenEvidence?.deepReviewLabel && (
                    <span className="ai-subq-recheck-tag">{nextgenEvidence.deepReviewLabel}</span>
                  )}
                </div>
                <b className="ai-subq-card-score"><span className="teacher-score-value">{sub.score}</span><span className="teacher-score-max"> / {sub.maxScore} 分</span></b>
              </header>

              {activeInlineCrop && (
                <div className="ai-nextgen-crop-box">
                  <div className="ai-nextgen-crop-bar">
                    <span>{showingWide ? "涂改扩视野图" : "原卷笔迹超清特写"}</span>
                    <div className="ai-nextgen-crop-actions">
                      {nextgenEvidence?.expandedArtifact && nextgenEvidence.cropArtifact && (
                        <button
                          type="button"
                          className={`ai-wide-view-btn ${showingWide ? "active" : ""}`}
                          onClick={() =>
                            toggleWideView(
                              sub.id,
                              !showingWide,
                              !showingWide ? nextgenEvidence.expandedArtifact : nextgenEvidence.cropArtifact
                            )
                          }
                        >
                          {showingWide ? "返回超清特写" : "查看宽视野图"}
                        </button>
                      )}
                    </div>
                  </div>
                  {brokenCropUrls.has(activeInlineCrop.url) ? (
                    <div className="ai-nextgen-crop-fallback" role="status">
                      <FileWarning size={14} />
                      <span>笔迹特写图像暂不可用（原文件缺失或已清理）</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="ai-nextgen-crop-stage"
                      title="点击联动左侧画布放大检视该处笔迹"
                      onClick={() => syncOpticalStageToArtifact(activeInlineCrop)}
                    >
                      <img
                        src={activeInlineCrop.url}
                        alt={`${displayHeading} 原卷笔迹特写`}
                        loading="lazy"
                        onError={() =>
                          setBrokenCropUrls((prev) => {
                            if (prev.has(activeInlineCrop.url)) return prev;
                            const next = new Set(prev);
                            next.add(activeInlineCrop.url);
                            return next;
                          })
                        }
                      />
                      <span className="ai-nextgen-crop-hint">
                        <Maximize2 size={11} />联动左栏放大
                      </span>
                    </button>
                  )}
                </div>
              )}

              {!isBlank && !hasDualInkStrip && <div className="ai-subq-answer-box">
                <span>卷面答案</span>
                <div>
                  {answerText ? (
                    <MathText value={answerText} formulaByDefault subject={rubric.subject} />
                  ) : (
                    <em className="muted-answer">{isBlank ? "卷面无作答" : "未写出最终答案（按过程评分点给分）"}</em>
                  )}
                </div>
              </div>}

              {nextgenEvidence && hasDualInkStrip && (
                <div className="ai-ink-dual-strip" aria-label="有效作答与划改笔迹对照">
                  <span className="ai-ink-pill accepted">
                    <b>采信有效作答：</b>
                    {nextgenEvidence.effectiveAnswer ? (
                      <MathText value={nextgenEvidence.effectiveAnswer} formulaByDefault subject={rubric.subject} />
                    ) : (
                      <em>未保留有效结果</em>
                    )}
                  </span>
                  <span className="ai-ink-pill ignored">
                    <b>已忽略划改笔迹：</b>
                    <del className="ai-ink-struck-value">
                      {nextgenEvidence.ignoredAlterations.map((alt, altIdx) => (
                        <span key={`${altIdx}-${alt}`}>
                          {altIdx > 0 ? " ； " : ""}
                          <MathText value={alt} formulaByDefault subject={rubric.subject} />
                        </span>
                      ))}
                    </del>
                  </span>
                </div>
              )}

              {!isFull && !isBlank && sub.decisions.length > 0 && <div className="ai-point-scan" aria-label="评分点得失分概览">{sub.decisions.slice(0, 5).map((decision, ptIdx) => <div key={decision.pointId}><span><MathText value={prettifyInlinePhysicsLabel(rubricSub?.points.get(decision.pointId)?.title || `要点 ${formatTeacherPointCode(decision.pointId, subIndex, ptIdx)}`)} detectUnwrappedLatex subject={rubric.subject} /></span><b className={decision.awardedScore >= decision.maxScore ? "awarded" : "deducted"}>{decision.awardedScore} / {decision.maxScore}</b></div>)}</div>}
              <details
                className="ai-subq-fold"
                open={expandedSubqIds.has(sub.id)}
                onToggle={(event) => {
                  const isOpen = event.currentTarget.open;
                  setExpandedSubqIds((prev) => {
                    if (isOpen === prev.has(sub.id)) return prev;
                    const next = new Set(prev);
                    if (isOpen) next.add(sub.id);
                    else next.delete(sub.id);
                    return next;
                  });
                }}
              >
                <summary title="点击展开全部评分点、扣分原因和最终答案判定">{!isFull && !isBlank && sub.decisions.length > 0 && <span className="ai-fold-detail-label">展开全部 {sub.decisions.length} 个评分点的详细依据</span>}<span className="ai-fold-compact-label">{!isFull && !isBlank && deductionOverview.count > 0 ? <>扣分项：{deductionOverview.labels.map((label, idx) => <span key={`${label}-${idx}`}>{idx > 0 ? "、" : ""}<MathText value={prettifyInlinePhysicsLabel(label)} detectUnwrappedLatex subject={rubric.subject} /></span>)}{deductionOverview.remaining > 0 ? ` 等 ${deductionOverview.count} 项` : ""}</> : <>查看 {sub.decisions.length} 个评分点与判分依据</>}</span><ChevronDown size={15} /></summary>
                {expandedSubqIds.has(sub.id) && (
                  <>
                    {cleanedFinalReason && !hideDuplicateFinalReason && (
                      <div className="ai-subq-final-reason">
                        <strong>判分说明</strong>
                        <RichFormulaText value={cleanedFinalReason} subject={rubric.subject} />
                      </div>
                    )}
                    {allDirectFullCreditPass && !cleanedFinalReason && (
                      <div className="ai-subq-final-reason">
                        <strong>判分说明</strong>
                        <span>最终结论与标准一致，本问各得分点直接赋满分。</span>
                      </div>
                    )}
                    <ul className="ai-decision-points">
                      {sub.decisions.map((decision, ptIdx) => {
                        const rubricPoint = rubricSub?.points.get(decision.pointId);
                        const fullPoint = decision.awardedScore >= decision.maxScore;
                        const zeroPoint = decision.awardedScore === 0;
                        const tone = fullPoint ? "awarded" : zeroPoint ? "zero" : "partial";
                        const cleanedDecisionReason = allDirectFullCreditPass ? "" : sanitizeTeacherCopy(decision.reason);
                        const displayPointCode = formatTeacherPointCode(decision.pointId, subIndex, ptIdx);
                        return <li key={decision.pointId} className={tone}>
                          <div className="ai-decision-point-head"><div><code>{displayPointCode}</code><strong><MathText value={prettifyInlinePhysicsLabel(rubricPoint?.title || "评分要点")} detectUnwrappedLatex subject={rubric.subject} /></strong></div><span className={"point-score " + tone}>{(fullPoint ? "+" : "") + decision.awardedScore + "/" + decision.maxScore}</span></div>
                          {cleanedDecisionReason && <div className="ai-decision-reason"><RichFormulaText value={cleanedDecisionReason} subject={rubric.subject} /></div>}
                          {!fullPoint && rubricPoint?.expected && <div className="ai-decision-expected"><span>评分依据：</span><MathText value={rubricPoint.expected} formulaByDefault subject={rubric.subject} /></div>}
                        </li>;
                      })}
                    </ul>
                  </>
                )}
              </details>
            </section>
          );
        })}
      </div>

      {/* 3. 底部按需展开的复核登记抽屉（不挤占主视野） */}
      <footer className="ai-review-drawer">
        <div className="ai-review-drawer-bar">
          <button
            type="button"
            className="ai-review-drawer-toggle"
            onClick={() => setDrawerOpen((prev) => !prev)}
            aria-expanded={drawerOpen}
          >
            <MessageSquarePlus size={14} />
            <span>{drawerOpen ? "收起异常处理" : "需要人工处理？"}</span>
            {drawerOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {revBadge.tone === "pending" && (
            <button type="button" className="ai-quick-confirm-btn" disabled={confirming} onClick={() => void quickConfirmAi()}>
              {confirming ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />}
              {confirming ? "确认中" : "确认 AI 无误"}
            </button>
          )}
          {onJumpToBrowser && !commercialStandalone && (revBadge.needsAttention || hasCustomReview) && (
            <button type="button" className="ai-quick-browser-btn" onClick={onJumpToBrowser} title="切回智学网网页">
              <Globe2 size={13} />去智学网
            </button>
          )}
        </div>
        {drawerOpen && (
          <div className="ai-review-drawer-body">
            <HumanReviewPanel
              record={record}
              subject={rubric.subject}
              onUpdated={onUpdated}
              onJumpToBrowser={commercialStandalone ? undefined : onJumpToBrowser}
              compact
              commercialStandalone={commercialStandalone}
            />
          </div>
        )}
      </footer>
    </div>
  );
});

/**
 * 暗钛金光学答卷检视井 (#141a26)：用于离线/非切页状态高对比查验答卷原图、局部裁剪与识别摘要，
 * 避免与原生 Electron WebContentsView 视觉冲突。
 */
export const OpticalEvidenceStage = memo(function OpticalEvidenceStage({
  record,
  sequenceIndex,
  onReturnToBrowser,
  onOpenFullRecord
}: {
  record: GradingHistoryRecord;
  sequenceIndex?: number;
  onReturnToBrowser?: () => void;
  onOpenFullRecord?: (recordId: string) => void;
}) {
  const [viewer, setViewer] = useState<{ recordId: string; zoom: number; artifact: GradingArtifact | null }>(
    { recordId: record.id, zoom: 1, artifact: null }
  );
  const currentViewer = viewer.recordId === record.id ? viewer : { recordId: record.id, zoom: 1, artifact: null };
  const canvas = useRef<HTMLDivElement>(null);
  const stripScrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    setViewer((prev) => (prev.recordId === record.id ? prev : { recordId: record.id, zoom: 1, artifact: null }));
  }, [record.id]);

  useLayoutEffect(() => {
    if (canvas.current) {
      canvas.current.scrollTop = 0;
      canvas.current.scrollLeft = 0;
    }
  }, [record.id]);

  const previewArtifacts = useMemo(
    () =>
      (record.artifacts ?? []).filter(
        (item) =>
          item.mimeType.toLowerCase().startsWith("image/") &&
          !/\.json(l)?$/i.test(item.fileName) &&
          Boolean(item.url)
      ),
    [record.artifacts]
  );

  useEffect(() => {
    const onSelect = (event: Event) => {
      const detail = (event as CustomEvent<SelectOpticalArtifactDetail>).detail;
      if (!detail || detail.recordId !== record.id) return;
      const matched = previewArtifacts.find(
        (item) => item.id === detail.artifactId || item.fileName === detail.artifactFileName
      );
      if (!matched) return;
      setViewer({ recordId: record.id, zoom: 1, artifact: matched });
      if (canvas.current) {
        canvas.current.scrollTop = 0;
        canvas.current.scrollLeft = 0;
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const activeBtn = stripScrollRef.current?.querySelector<HTMLButtonElement>(
          `button[data-artifact-id="${CSS.escape(matched.id)}"]`
        );
        activeBtn?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      });
    };
    window.addEventListener(SELECT_OPTICAL_ARTIFACT_EVENT, onSelect);
    return () => {
      window.removeEventListener(SELECT_OPTICAL_ARTIFACT_EVENT, onSelect);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [record.id, previewArtifacts]);

  const { zoom, artifact: activeArtifact } = currentViewer;
  const setZoom = (update: (zoom: number) => number) => setViewer({ ...currentViewer, zoom: update(zoom) });
  const setActiveArtifact = (artifact: GradingArtifact | null) => {
    setViewer({ ...currentViewer, zoom: 1, artifact });
    if (canvas.current) {
      canvas.current.scrollTop = 0;
      canvas.current.scrollLeft = 0;
    }
  };
  const label = formatRecordTaskLabel(record, sequenceIndex);
  const cleanTitle = cleanRecordDisplayTitle(label.title);
  const cleanClue = stripRawFingerprintClue(label.clue);
  const displayUrl = activeArtifact?.url || record.answerImage.url;
  const [brokenImageUrl, setBrokenImageUrl] = useState<string | null>(null);
  useEffect(() => {
    setBrokenImageUrl((prev) => (prev && prev !== displayUrl ? null : prev));
  }, [displayUrl]);
  const activeViewLabel = activeArtifact
    ? formatArtifactTeacherLabel(activeArtifact, record.result)
    : "原图";
  const imageUnavailable = !displayUrl || brokenImageUrl === displayUrl;

  return (
    <div className="optical-evidence-well">
      <header className="optical-evidence-bar">
        <div className="optical-evidence-meta" title={label.clue}>
          {label.isSimulated && (
            <span className="optical-clue-pill sim">模拟测试</span>
          )}
          <strong>{cleanTitle}</strong>
          <small>{activeArtifact ? `当前视图：${activeViewLabel}` : (cleanClue || `原始答卷 · 满分 ${record.result.maxScore} 分`)}</small>
        </div>
        <div className="optical-evidence-controls">
          <button type="button" title="缩小" onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(1))))}>
            <ZoomOut size={14} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" title="放大" onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(1))))}>
            <ZoomIn size={14} />
          </button>
          {onOpenFullRecord && (
            <button type="button" className="text-btn" onClick={() => onOpenFullRecord(record.id)}>
              <Eye size={13} />完整报告
            </button>
          )}
          {onReturnToBrowser && (
            <button type="button" className="primary-btn" onClick={onReturnToBrowser}>
              <Globe2 size={13} />返回智学网网页
            </button>
          )}
        </div>
      </header>

      <div className="optical-evidence-canvas" ref={canvas}>
        {imageUnavailable ? (
          <div className="optical-evidence-fallback" role="status">
            <FileWarning size={24} />
            <strong>答卷图像暂不可用</strong>
            <p>当前记录对应的图像文件已缺失或尚未生成（{activeViewLabel}）。</p>
            {activeArtifact && (
              <button type="button" onClick={() => setActiveArtifact(null)}>
                返回查看原图
              </button>
            )}
          </div>
        ) : (
          <img
            src={displayUrl}
            alt={`${label.title} · ${activeViewLabel}`}
            style={{ transform: `scale(${zoom})`, transformOrigin: "top center" }}
            onError={() => setBrokenImageUrl(displayUrl)}
          />
        )}
      </div>

      <footer className="optical-evidence-strip">
        <div className="optical-evidence-capsules" ref={stripScrollRef} role="tablist" aria-label="答卷与局部切片切换">
          <button
            type="button"
            className={!activeArtifact ? "active" : ""}
            onClick={() => setActiveArtifact(null)}
            title="查看学生原始答卷整图"
          >
            原图
          </button>
          {previewArtifacts.map((artifact) => {
            const semanticLabel = formatArtifactTeacherLabel(artifact, record.result);
            return (
              <button
                key={artifact.id}
                type="button"
                data-artifact-id={artifact.id}
                className={activeArtifact?.id === artifact.id ? "active" : ""}
                onMouseEnter={() => { void prefetchAnswerImage(artifact.url); }}
                onFocus={() => { void prefetchAnswerImage(artifact.url); }}
                onClick={() => setActiveArtifact(artifact)}
                title={`切换查看：${buildReadableFallbackText(semanticLabel)}`}
              >
                <MathText value={semanticLabel} detectUnwrappedLatex />
              </button>
            );
          })}
        </div>
        {record.result.subquestions.length > 0 && (
          <span className="optical-evidence-answers">
            识别作答：
            {record.result.subquestions.map((sub, idx) => (
              <b key={sub.id}>
                {idx > 0 ? " · " : ""}
                <MathText value={prettifyInlinePhysicsLabel(formatSubquestionShortLabel(sub.title, sub.id, record.result.nextgenAudit?.questionType))} detectUnwrappedLatex />: <MathText value={sub.studentFinalAnswer || "未写出"} formulaByDefault />
              </b>
            ))}
          </span>
        )}
      </footer>
    </div>
  );
});
