import { createHash } from "node:crypto";
import type {
  GradingArtifact,
  GradingHistoryRecord,
  GradingRecordAuditDetail,
  GradingResult,
  GradingTemplateSummary,
  Rubric,
  SavedAsset,
  TemplateImageStorageKind
} from "../shared/types.js";
import { LOW_CONFIDENCE_THRESHOLD } from "../shared/reviewSignals.js";

export interface StoredAsset extends SavedAsset {
  diskName: string;
  sha256?: string;
}

export interface StoredHistoryRecord extends Omit<GradingHistoryRecord, "answerImage" | "modelCallCount" | "modelCalls"> {
  answerImage: StoredAsset;
  modelCalls?: GradingHistoryRecord["modelCalls"];
}

export interface StoredTemplate {
  id: string;
  title: string;
  totalScore: number;
  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
  questionText: string;
  referenceText: string;
  rubric: Rubric;
  questionImages: StoredAsset[];
  referenceImages: StoredAsset[];
  imageStorageKind?: TemplateImageStorageKind;
  records: StoredHistoryRecord[];
  /** 按模板拆分的批改记录分片文件相对路径（兼容历史 JSON 格式）。 */
  recordsShardFile?: string;
  cachedGradingCount?: number;
  cachedRecordCount?: number;
  cachedShardSize?: string;
  cachedShardMtimeNs?: string;
}

export interface StoredTemplateRecordsShard {
  version: 1;
  templateId: string;
  records: StoredHistoryRecord[];
}

export interface HistoryDatabase {
  templates: StoredTemplate[];
}

export type LegacyRubric = Omit<Rubric, "questionType"> & { questionType?: Rubric["questionType"] };

/** 在历史存储读取边界补齐新增题型字段，避免业务层反复处理旧数据。 */
export function migrateLegacyRubric(rubric: LegacyRubric): Rubric {
  return { ...rubric, questionType: rubric.questionType ?? "large" };
}

export function migrateStoredRecord(record: StoredHistoryRecord): StoredHistoryRecord {
  return {
    ...record,
    rubricSnapshot: record.rubricSnapshot
      ? migrateLegacyRubric(record.rubricSnapshot as LegacyRubric)
      : record.rubricSnapshot
  };
}

export function migrateHistoryDatabase(database: HistoryDatabase): HistoryDatabase {
  return {
    ...database,
    templates: database.templates.map((template) => ({
      ...template,
      rubric: migrateLegacyRubric(template.rubric as LegacyRubric),
      records: (template.records ?? []).map(migrateStoredRecord)
    }))
  };
}

export function normalizeUploadedFileName(value: string): string {
  const bytes = Array.from(value, (character) => character.charCodeAt(0));
  if (!bytes.some((byte) => byte >= 0x80) || bytes.some((byte) => byte > 0xff)) return value;
  const decoded = Buffer.from(bytes).toString("utf8");
  return decoded.includes("\uFFFD") ? value : decoded;
}

export function countCurrentGradingResults(results: Array<Pick<GradingResult, "id" | "previousResultId">>): number {
  const supersededIds = new Set(results.flatMap((result) => result.previousResultId ? [result.previousResultId] : []));
  return results.filter((result) => !supersededIds.has(result.id)).length;
}

export function matchesStoredRecordId(record: { id: string; result: Pick<GradingResult, "id"> }, ids: ReadonlySet<string>): boolean {
  return ids.has(record.id) || ids.has(record.result.id);
}

export function shouldDeleteAnswerAsset(diskName: string, remainingRecords: Array<{ answerImage: Pick<StoredAsset, "diskName"> }>): boolean {
  return !remainingRecords.some((record) => record.answerImage.diskName === diskName);
}

export function normalizeLegacyReviewState(result: GradingResult): GradingResult {
  const staleReasons = new Set<string>();
  let changed = false;
  const subquestions = result.subquestions.map((subquestion) => {
    const decisions = subquestion.decisions.map((decision) => {
      const isClearDecision = decision.status === "satisfied"
        || decision.status === "not_satisfied"
        || decision.status === "not_present"
        || decision.status === "not_required";
      if (!isClearDecision || decision.decisionSource === "synthetic_missing" || !decision.requiresReview) return decision;
      if (decision.reviewReason) staleReasons.add(decision.reviewReason);
      changed = true;
      return { ...decision, requiresReview: false, reviewReason: undefined };
    });
    return {
      ...subquestion,
      decisions,
      processAuditSummary: subquestion.processAuditSummary
        ? { ...subquestion.processAuditSummary, reviewRequired: decisions.filter((decision) => decision.requiresReview).length }
        : subquestion.processAuditSummary
    };
  });
  if (!changed) return result;

  const retainedDecisionReasons = new Set(subquestions.flatMap((subquestion) => subquestion.decisions
    .filter((decision) => decision.requiresReview && decision.reviewReason)
    .map((decision) => decision.reviewReason as string)));
  const reviewReasons = result.reviewReasons.filter((reason) => !staleReasons.has(reason) || retainedDecisionReasons.has(reason));
  const teacherCommentary = result.teacherCommentary
    ? {
        ...result.teacherCommentary,
        reviewItems: result.teacherCommentary.reviewItems.filter((reason) => !staleReasons.has(reason) || retainedDecisionReasons.has(reason))
      }
    : result.teacherCommentary;
  return {
    ...result,
    status: reviewReasons.length ? "needs_review" : "completed",
    reviewReasons,
    subquestions,
    teacherCommentary
  };
}

export function publicAsset(asset: StoredAsset): SavedAsset {
  const { diskName: _diskName, sha256: _sha256, ...publicFields } = asset;
  return { ...publicFields, fileName: normalizeUploadedFileName(publicFields.fileName) };
}

export function hashRubricSnapshot(rubric: Rubric): { hash: string; json: string } {
  const migrated = migrateLegacyRubric(rubric as LegacyRubric);
  const json = JSON.stringify(migrated);
  const hash = createHash("sha256").update(json).digest("hex");
  return { hash, json };
}

export function toTemplateSummaryFromMeta(input: {
  id: string;
  title: string;
  questionType: Rubric["questionType"];
  subject?: Rubric["subject"];
  gradingParadigm?: Rubric["gradingParadigm"];
  paperStyle?: Rubric["paperStyle"];
  totalScore: number;
  builtIn: boolean;
  createdAt: string;
  updatedAt: string;
  gradingCount: number;
  questionImages: StoredAsset[];
  referenceImages: StoredAsset[];
  imageStorageKind?: TemplateImageStorageKind;
}): GradingTemplateSummary {
  return {
    id: input.id,
    title: input.title,
    questionType: input.questionType,
    ...(input.subject ? { subject: input.subject } : {}),
    ...(input.gradingParadigm ? { gradingParadigm: input.gradingParadigm } : {}),
    ...(input.paperStyle ? { paperStyle: input.paperStyle } : {}),
    totalScore: input.totalScore,
    builtIn: input.builtIn,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    gradingCount: input.gradingCount,
    questionImageCount: input.questionImages.length,
    referenceImageCount: input.referenceImages.length,
    imageStorageKind: input.imageStorageKind ?? (input.referenceImages.length === 0 && input.questionImages.length === 0 ? "figures_only" : "legacy_full_pages")
  };
}

export interface ResponsesAgentRawResponsesPayload {
  rounds: Array<{ round: number; rawResponse: string }>;
  localReviewRawResponse?: string;
  independentVerifierRawResponse?: string;
}

export interface SplitRecordPayloads {
  summaryResultJson: string;
  detailResultJson: string;
  modelCallsJson: string | null;
  modelCallCount: number;
  ocrRawJsonl: string | null;
  ocrMarkdownText: string | null;
  heavyAuditJson: string | null;
  hasOcrRawJsonl: number;
  hasHeavyAudit: number;
}

/**
 * 为列表页预投影轻量级结果摘要，剥离巨型 OCR 原文/Markdown/思考日志与完整标准快照，
 * 与既有 `toSummaryHistoryRecord` 字段口径 100% 一致。
 */
export function buildSummaryResultProjection(result: GradingResult): GradingResult {
  const minimalSubquestions = (result.subquestions || []).map((sq) => ({
    id: sq.id,
    title: sq.title,
    score: sq.score,
    maxScore: sq.maxScore,
    finalAnswerStatus: sq.finalAnswerStatus,
    finalAnswerConfidence: sq.finalAnswerConfidence,
    decisions: (sq.decisions || []).map((d) => ({
      subquestionId: d.subquestionId,
      pointId: d.pointId,
      status: d.status,
      decisionSource: d.decisionSource,
      confidence: d.confidence,
      awardedScore: d.awardedScore,
      maxScore: d.maxScore
    })),
    deductions: []
  }));
  const minimalEvidenceLines = (result.evidence?.lines || [])
    .filter((l) => typeof l.confidence === "number" && l.confidence < LOW_CONFIDENCE_THRESHOLD)
    .map((l) => ({ id: l.id, text: "", confidence: l.confidence, status: l.status }));

  return {
    id: result.id,
    previousResultId: result.previousResultId,
    duplicateOfResultId: result.duplicateOfResultId,
    fileName: normalizeUploadedFileName(result.fileName),
    studentId: result.studentId,
    score: result.score,
    maxScore: result.maxScore,
    status: result.status,
    modelName: result.modelName,
    reviewReasons: result.reviewReasons || [],
    rubricVersion: result.rubricVersion,
    metrics: {
      ruleCoverage: result.metrics?.ruleCoverage ?? 0,
      evidenceTraceability: result.metrics?.evidenceTraceability ?? 0,
      autoDecisionRate: result.metrics?.autoDecisionRate ?? 0,
      ambiguityRate: result.metrics?.ambiguityRate ?? 0,
      durationMs: result.metrics?.durationMs ?? 0
    },
    subquestions: minimalSubquestions as unknown as GradingResult["subquestions"],
    evidence: {
      lines: minimalEvidenceLines as unknown as GradingResult["evidence"]["lines"],
      finalAnswers: [],
      ambiguities: []
    }
  };
}

export function buildSummaryArtifactsProjection(artifacts: GradingArtifact[] | undefined): GradingArtifact[] | undefined {
  if (!artifacts) return undefined;
  return artifacts.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    mimeType: a.mimeType,
    bytes: a.bytes,
    category: a.category,
    url: ""
  }));
}

/**
 * 将单条记录无损拆分为「热表首屏载荷」与「冷表重型载荷」：
 * - `modelCalls` 整体剥离至冷表；
 * - `ocrAudit.rawJsonl` 与 `ocrAudit.markdownText` 剥离至冷表，热表保留 `""` 占位确保类型安全；
 * - `responsesAgentAudit` 中的 `rawResponse` 剥离至冷表，热表保留全部结构化审计字段。
 */
export function splitRecordPayloads(record: StoredHistoryRecord): SplitRecordPayloads {
  const result = record.result;
  let detailResult: GradingResult = result;
  let ocrRawJsonl: string | null = null;
  let ocrMarkdownText: string | null = null;
  let heavyAuditPayload: ResponsesAgentRawResponsesPayload | null = null;

  if (result.ocrAudit) {
    ocrRawJsonl = result.ocrAudit.rawJsonl;
    ocrMarkdownText = result.ocrAudit.markdownText;
    detailResult = {
      ...detailResult,
      ocrAudit: {
        ...result.ocrAudit,
        rawJsonl: "",
        markdownText: ""
      }
    };
  }

  if (result.responsesAgentAudit) {
    const rawRounds: Array<{ round: number; rawResponse: string }> = [];
    let hasStrippedRound = false;
    const strippedRounds = result.responsesAgentAudit.rounds.map((roundItem) => {
      if (typeof roundItem.rawResponse === "string") {
        hasStrippedRound = true;
        rawRounds.push({ round: roundItem.round, rawResponse: roundItem.rawResponse });
        const { rawResponse: _removed, ...rest } = roundItem;
        return rest;
      }
      return roundItem;
    });

    let localReviewRawResponse: string | undefined;
    let strippedLocalReview = result.responsesAgentAudit.localReview;
    if (strippedLocalReview && typeof strippedLocalReview.rawResponse === "string") {
      localReviewRawResponse = strippedLocalReview.rawResponse;
      const { rawResponse: _removed, ...rest } = strippedLocalReview;
      strippedLocalReview = rest;
    }

    let independentVerifierRawResponse: string | undefined;
    let strippedVerifier = result.responsesAgentAudit.independentVerifier;
    if (strippedVerifier && typeof strippedVerifier.rawResponse === "string") {
      independentVerifierRawResponse = strippedVerifier.rawResponse;
      const { rawResponse: _removed, ...rest } = strippedVerifier;
      strippedVerifier = rest;
    }

    if (hasStrippedRound || localReviewRawResponse !== undefined || independentVerifierRawResponse !== undefined) {
      heavyAuditPayload = {
        rounds: rawRounds,
        ...(localReviewRawResponse !== undefined ? { localReviewRawResponse } : {}),
        ...(independentVerifierRawResponse !== undefined ? { independentVerifierRawResponse } : {})
      };
      detailResult = {
        ...detailResult,
        responsesAgentAudit: {
          ...result.responsesAgentAudit,
          rounds: strippedRounds,
          ...(strippedLocalReview ? { localReview: strippedLocalReview } : {}),
          ...(strippedVerifier ? { independentVerifier: strippedVerifier } : {})
        }
      };
    }
  }

  const hasOcrRawJsonl = Boolean(ocrRawJsonl?.trim()) ? 1 : 0;
  const heavyAuditJson = heavyAuditPayload ? JSON.stringify(heavyAuditPayload) : null;
  const hasHeavyAudit = (
    hasOcrRawJsonl === 1
    || Boolean(ocrMarkdownText?.trim())
    || heavyAuditJson !== null
  ) ? 1 : 0;

  return {
    summaryResultJson: JSON.stringify(buildSummaryResultProjection(result)),
    detailResultJson: JSON.stringify(detailResult),
    modelCallsJson: record.modelCalls !== undefined ? JSON.stringify(record.modelCalls) : null,
    modelCallCount: record.modelCalls?.length ?? 0,
    ocrRawJsonl,
    ocrMarkdownText,
    heavyAuditJson,
    hasOcrRawJsonl,
    hasHeavyAudit
  };
}

export interface HeavyPayloadColumns {
  ocr_raw_jsonl: string | null;
  ocr_markdown_text: string | null;
  heavy_audit_json: string | null;
}

/**
 * 将冷表重型字段 100% 无损回填至 `detailResult`，确保完整读取/重判/学情分析与原 JSON 语义完全一致。
 */
export function rehydrateFullResult(
  detailResult: GradingResult,
  heavy: HeavyPayloadColumns | null | undefined
): GradingResult {
  if (!heavy) return detailResult;
  let next = detailResult;

  if (next.ocrAudit && (heavy.ocr_raw_jsonl !== null || heavy.ocr_markdown_text !== null)) {
    next = {
      ...next,
      ocrAudit: {
        ...next.ocrAudit,
        rawJsonl: heavy.ocr_raw_jsonl ?? next.ocrAudit.rawJsonl,
        markdownText: heavy.ocr_markdown_text ?? next.ocrAudit.markdownText
      }
    };
  }

  if (next.responsesAgentAudit && heavy.heavy_audit_json) {
    const parsed = JSON.parse(heavy.heavy_audit_json) as ResponsesAgentRawResponsesPayload;
    const rawByRound = new Map(parsed.rounds.map((item) => [item.round, item.rawResponse]));
    next = {
      ...next,
      responsesAgentAudit: {
        ...next.responsesAgentAudit,
        rounds: next.responsesAgentAudit.rounds.map((roundItem) => {
          const restored = rawByRound.get(roundItem.round);
          return restored !== undefined ? { ...roundItem, rawResponse: restored } : roundItem;
        }),
        ...(next.responsesAgentAudit.localReview && parsed.localReviewRawResponse !== undefined
          ? {
              localReview: {
                ...next.responsesAgentAudit.localReview,
                rawResponse: parsed.localReviewRawResponse
              }
            }
          : {}),
        ...(next.responsesAgentAudit.independentVerifier && parsed.independentVerifierRawResponse !== undefined
          ? {
              independentVerifier: {
                ...next.responsesAgentAudit.independentVerifier,
                rawResponse: parsed.independentVerifierRawResponse
              }
            }
          : {})
      }
    };
  }

  return next;
}

export function buildAuditDetailResponse(input: {
  recordId: string;
  resultId: string;
  hasOcrRawJsonl: boolean;
  detailResult: GradingResult;
  heavy: HeavyPayloadColumns | null | undefined;
}): GradingRecordAuditDetail {
  const fullResult = rehydrateFullResult(input.detailResult, input.heavy);
  const responsesAgentRawResponses = input.heavy?.heavy_audit_json
    ? JSON.parse(input.heavy.heavy_audit_json) as ResponsesAgentRawResponsesPayload
    : undefined;
  return {
    recordId: input.recordId,
    resultId: input.resultId,
    hasCachedOcrReplay: input.hasOcrRawJsonl,
    ...(fullResult.ocrAudit ? { ocrAudit: fullResult.ocrAudit } : {}),
    ...(responsesAgentRawResponses ? { responsesAgentRawResponses } : {})
  };
}
