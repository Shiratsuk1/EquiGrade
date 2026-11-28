import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  resolveEffectiveTotalScore,
  selectEffectiveRecords
} from "../../../shared/recordVersionChain.ts";
import type {
  LoadedTemplateCohort,
  NormalizedStudentRecord,
  NormalizedSubquestionRecord,
  NormalizedTranscriptLine,
  RawDecision,
  RawSubquestionResult,
  RawSubquestionRubric
} from "./types.ts";

const DATA_DIR = path.resolve(process.env.APP_DATA_DIR || ".data");

function isSyntheticLine(id: string, text: string): boolean {
  if (/missing-audit/i.test(id)) return true;
  if (/^\s*缺失审验锚点[：:]/u.test(text)) return true;
  if (/^\s*区块\s+block-\d+\s+作答\s*$/u.test(text)) return true;
  if (/^\[?题目示意图\]?$|^涂黑笔迹$|^未作答$/.test(text.trim())) return true;
  return false;
}

function isPureBlankSubq(sq: RawSubquestionResult): boolean {
  if (sq.finalAnswerStatus !== "missing") return false;
  if (sq.answerPresence === "no_effective_answer") return true;
  if (sq.answerPresence === "confirmed_answer" || sq.answerPresence === "probable_answer") {
    const allBlankReason = Boolean(sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason));
    const anyAwarded = (sq.decisions ?? []).some((d) => d.awardedScore > 0 || d.status === "satisfied");
    return allBlankReason && !anyAwarded;
  }
  const decisions = sq.decisions ?? [];
  if (decisions.length > 0 && decisions.every((d) => d.decisionSource === "synthetic_missing")) {
    return true;
  }
  if (sq.finalAnswerReason && /未作答|未见任何有效手写|空白/.test(sq.finalAnswerReason)) {
    return true;
  }
  return false;
}

function pickBestText(text?: string, latex?: string): string {
  const t = (text ?? "").trim();
  const l = (latex ?? "").trim();
  if (!t) return l;
  if (!l) return t;
  return t.length >= l.length ? t : l;
}

/**
 * Extracts all verbatim ground-truth quotes per subquestion from a raw record,
 * preserving exact raw strings for 100% programmatic quote-verification compliance.
 */
function extractLinesForRecord(rec: any): {
  activeLines: NormalizedTranscriptLine[];
  struckOutCount: number;
  uncertainCount: number;
  linesBySubq: Map<string, string[]>;
  verbatimPoolBySubq: Map<string, string[]>;
} {
  const activeLines: NormalizedTranscriptLine[] = [];
  let struckOutCount = 0;
  let uncertainCount = 0;
  const linesBySubq = new Map<string, string[]>();
  const verbatimPoolBySubq = new Map<string, string[]>();

  const pushVerbatim = (sqId: string, rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || isSyntheticLine("", trimmed)) return;
    let pool = verbatimPoolBySubq.get(sqId);
    if (!pool) {
      pool = [];
      verbatimPoolBySubq.set(sqId, pool);
    }
    if (!pool.includes(trimmed)) pool.push(trimmed);
  };

  const pushSubqSnippet = (sqId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isSyntheticLine("", trimmed)) return;
    pushVerbatim(sqId, trimmed);
    let arr = linesBySubq.get(sqId);
    if (!arr) {
      arr = [];
      linesBySubq.set(sqId, arr);
    }
    if (!arr.includes(trimmed)) arr.push(trimmed);
  };

  // 1. NextGen inkSegments
  const ngSubs = rec.result?.nextgenAudit?.subquestions ?? [];
  for (const ngSub of ngSubs) {
    const sqId = String(ngSub.subquestionId ?? "");
    const segments = ngSub.stage1Blind?.inkSegments ?? [];
    for (const seg of segments) {
      const txt = String(seg.text ?? "").trim();
      if (!txt) continue;
      if (seg.layer === "struck_out" || seg.layer === "overwritten") {
        struckOutCount += 1;
        continue;
      }
      const lineId = `NG-${sqId}-${seg.segmentId ?? activeLines.length + 1}`;
      activeLines.push({
        lineId,
        originalId: `${sqId}::${seg.segmentId ?? ""}`,
        subquestionId: sqId,
        text: txt,
        status: ngSub.stage1Blind?.visualClarity === "illegible" ? "uncertain" : "active",
        confidence: ngSub.stage1Blind?.confidence
      });
      pushSubqSnippet(sqId, txt);
    }
    const effTrans = String(ngSub.stage1Blind?.effectiveTranscription ?? "").trim();
    if (effTrans) pushSubqSnippet(sqId, effTrans);
  }

  // 2. OCR Transcription lines
  const ocrLines = rec.result?.ocrTranscription?.lines ?? [];
  if (ocrLines.length > 0) {
    for (const l of ocrLines) {
      if (l.blockLabel === "image") continue;
      if (l.status === "crossed_out") {
        struckOutCount += 1;
        continue;
      }
      if (l.status === "uncertain") uncertainCount += 1;
      const txt = pickBestText(l.text, l.latex);
      if (!txt || isSyntheticLine(l.id ?? "", txt)) continue;
      activeLines.push({
        lineId: `OCR-${activeLines.length + 1}`,
        originalId: String(l.id ?? ""),
        text: txt,
        status: l.status === "uncertain" ? "uncertain" : "active",
        confidence: l.confidence
      });
    }
  }

  // 3. Evidence lines fallback
  const evLines = rec.result?.evidence?.lines ?? [];
  if (activeLines.length === 0 && evLines.length > 0) {
    const seen = new Set<string>();
    for (const l of evLines) {
      if (l.status === "crossed_out") {
        struckOutCount += 1;
        continue;
      }
      if (l.status === "uncertain") uncertainCount += 1;
      const txt = pickBestText(l.latex, l.text);
      if (!txt || isSyntheticLine(l.id ?? "", txt)) continue;
      if (seen.has(txt)) continue;
      seen.add(txt);
      const sqMatch = String(l.id ?? "").match(/^([^:]+)::/);
      const sqId = sqMatch ? sqMatch[1] : undefined;
      activeLines.push({
        lineId: `EV-${activeLines.length + 1}`,
        originalId: String(l.id ?? ""),
        subquestionId: sqId,
        text: txt,
        status: l.status === "uncertain" ? "uncertain" : "active",
        confidence: l.confidence
      });
      if (sqId) pushSubqSnippet(sqId, txt);
    }
  }

  // 4. Decision evidenceQuotes & studentFinalAnswer & finalAnswerReason
  for (const sq of rec.result?.subquestions ?? []) {
    const sqId = String(sq.id);
    for (const d of sq.decisions ?? []) {
      if (d.evidenceQuote?.trim()) {
        pushSubqSnippet(sqId, d.evidenceQuote);
      }
    }
    const fa = (sq.studentFinalAnswer ?? "").trim();
    if (fa && fa !== "未写出最终答案") {
      pushSubqSnippet(sqId, fa);
    }
    if (sq.finalAnswerReason?.trim()) {
      pushVerbatim(sqId, sq.finalAnswerReason);
    }
  }

  // Map OCR lines to subquestions via lineId/blockId
  if (ocrLines.length > 0) {
    const ocrById = new Map<string, string>();
    const ocrByBlock = new Map<string, string[]>();
    for (const l of ocrLines) {
      if (l.status === "crossed_out" || l.blockLabel === "image") continue;
      const txt = pickBestText(l.text, l.latex);
      if (!txt || isSyntheticLine(l.id ?? "", txt)) continue;
      ocrById.set(String(l.id), txt);
      if (l.blockId) {
        const key = String(l.blockId).toLowerCase();
        const arr = ocrByBlock.get(key) ?? [];
        arr.push(txt);
        ocrByBlock.set(key, arr);
      }
    }
    for (const sq of rec.result?.subquestions ?? []) {
      const sqId = String(sq.id);
      const refIds = [
        ...(sq.finalAnswerEvidenceLineIds ?? []),
        ...(sq.decisions ?? []).flatMap((d: any) => d.evidenceLineIds ?? [])
      ];
      for (const rid of refIds) {
        const direct = ocrById.get(rid);
        if (direct) pushSubqSnippet(sqId, direct);
        const bm = String(rid).match(/block-\d+/i);
        if (bm) {
          for (const bt of ocrByBlock.get(bm[0].toLowerCase()) ?? []) {
            pushSubqSnippet(sqId, bt);
          }
        }
      }
    }
  }

  // Small question audit
  const sqRecs = rec.result?.smallQuestionAudit?.recognitions ?? [];
  for (const r of sqRecs) {
    const issues = r.skepticAssessor?.issues ?? [];
    if (issues.some((iss: string) => /划掉|划去|涂改|涂黑|废弃|改写/.test(iss))) {
      struckOutCount += 1;
    }
    const rawT = r.blindTranscriber?.rawText?.trim() || r.blindTranscriber?.extractedAnswer?.trim();
    if (rawT) pushSubqSnippet(String(r.subquestionId), rawT);
    const finA = r.finalAnswer?.trim();
    if (finA) pushSubqSnippet(String(r.subquestionId), finA);
  }

  return { activeLines, struckOutCount, uncertainCount, linesBySubq, verbatimPoolBySubq };
}

function buildCohortFromRaw(params: {
  templateId: string;
  title: string;
  questionType: "large" | "small";
  subject: string;
  questionText: string;
  referenceText: string;
  rubric: any;
  rawRecords: any[];
  alreadyEffective?: boolean;
}): LoadedTemplateCohort {
  const { templateId, title, questionType, subject, questionText, referenceText, rubric, rawRecords, alreadyEffective } = params;
  const selection = alreadyEffective
    ? { effectiveRecords: rawRecords, supersededCount: 0, failedCount: 0 }
    : selectEffectiveRecords(rawRecords);
  const effective = selection.effectiveRecords as any[];

  const totalScore = Number(rubric?.totalScore ?? 0);
  const padDigits = Math.max(3, String(effective.length).length);
  const subquestionsRubric: RawSubquestionRubric[] = (rubric?.subquestions ?? []).map((sq: any) => ({
    id: String(sq.id),
    title: String(sq.title ?? `(${sq.id})`),
    maxScore: Number(sq.maxScore ?? 0),
    finalAnswers: (sq.finalAnswers ?? []).map((fa: any) => ({
      expression: String(fa.expression ?? ""),
      unit: fa.unit ? String(fa.unit) : undefined,
      label: fa.label ? String(fa.label) : undefined
    })),
    scorePoints: (sq.scorePoints ?? []).map((pt: any) => ({
      id: String(pt.id),
      title: String(pt.title ?? pt.id),
      description: pt.description ? String(pt.description) : undefined,
      score: Number(pt.score ?? 0),
      type: String(pt.type ?? "formula"),
      expected: pt.expected ? String(pt.expected) : undefined,
      alternativeMethods: Array.isArray(pt.alternativeMethods) ? pt.alternativeMethods : undefined,
      acceptedEquivalents: Array.isArray(pt.acceptedEquivalents) ? pt.acceptedEquivalents : undefined
    }))
  }));

  const normalizedRecords: NormalizedStudentRecord[] = effective.map((rec, idx) => {
    const anonCode = `样本 #${String(idx + 1).padStart(padDigits, "0")}`;
    const effScore = resolveEffectiveTotalScore(rec);
    const { activeLines, struckOutCount, uncertainCount, linesBySubq } = extractLinesForRecord(rec);

    const ngBySq = new Map<string, any>(
      (rec.result?.nextgenAudit?.subquestions ?? []).map((s: any) => [String(s.subquestionId), s])
    );
    const sqAuditBySq = new Map<string, any>(
      (rec.result?.smallQuestionAudit?.recognitions ?? []).map((s: any) => [String(s.subquestionId), s])
    );

    const subMap: Record<string, NormalizedSubquestionRecord> = {};
    let lowConfCount = 0;

    for (const sqRes of (rec.result?.subquestions ?? []) as RawSubquestionResult[]) {
      const sqId = String(sqRes.id);
      const ngSub = ngBySq.get(sqId);
      const sqAudit = sqAuditBySq.get(sqId);
      const clarity = String(ngSub?.stage1Blind?.visualClarity ?? "clear");
      const hasStruckOutInk =
        Boolean(ngSub?.stage1Blind?.inkSegments?.some((seg: any) => seg.layer === "struck_out" || seg.layer === "overwritten"))
        || Boolean(sqAudit?.skepticAssessor?.issues?.some((iss: string) => /划掉|划去|涂改|涂黑|废弃|改写/.test(iss)))
        || Boolean(sqRes.finalAnswerReason && /划掉|划去|涂改|涂黑|废弃|改写/.test(sqRes.finalAnswerReason));
      const hasHeavyAlteration =
        clarity === "heavy_alteration"
        || clarity === "illegible"
        || Boolean(sqAudit?.finalRiskPoints?.some((r: string) => /严重涂改|字迹难辨|切片截断/.test(r)));
      const conf = typeof sqRes.finalAnswerConfidence === "number" ? sqRes.finalAnswerConfidence : 0.85;
      const hasUnreadableDecision = (sqRes.decisions ?? []).some(
        (d) => d.status === "unreadable" || d.status === "insufficient_evidence"
      );
      if (conf < 0.75 || sqRes.finalAnswerStatus === "uncertain" || hasUnreadableDecision) {
        lowConfCount += 1;
      }

      const snippets = linesBySubq.get(sqId) ?? [];
      const charCount = snippets.reduce((sum, s) => sum + s.length, 0);

      subMap[sqId] = {
        subquestionId: sqId,
        score: Number(sqRes.score ?? 0),
        maxScore: Number(sqRes.maxScore ?? 0),
        finalAnswerStatus: String(sqRes.finalAnswerStatus ?? "missing"),
        answerPresence: String(sqRes.answerPresence ?? ""),
        studentFinalAnswer: String(sqRes.studentFinalAnswer ?? "").trim(),
        finalAnswerReason: String(sqRes.finalAnswerReason ?? "").trim(),
        finalAnswerConfidence: conf,
        isPureBlank: isPureBlankSubq(sqRes),
        hasStruckOutInk,
        hasHeavyAlteration,
        visualClarity: clarity,
        decisions: (sqRes.decisions ?? []) as RawDecision[],
        transcriptSnippets: snippets,
        transcriptCharCount: charCount
      };
    }

    const totalTranscriptChars = activeLines.reduce((s, l) => s + l.text.length, 0)
      || Object.values(subMap).reduce((s, sq) => s + sq.transcriptCharCount, 0);

    const pipeline = rec.result?.nextgenAudit
      ? "nextgen"
      : rec.result?.smallQuestionAudit
        ? "small_staged"
        : rec.result?.ocrTranscription
          ? "large_ocr"
          : "other";

    return {
      recordId: String(rec.id),
      resultId: String(rec.result?.id ?? ""),
      anonymousCode: anonCode,
      createdAt: String(rec.createdAt ?? ""),
      totalScore: effScore,
      totalMaxScore: totalScore,
      scoreRate: totalScore > 0 ? effScore / totalScore : 0,
      status: String(rec.result?.status ?? "completed"),
      requiresHumanReview: rec.result?.status === "needs_review" && rec.humanReview?.status !== "confirmed",
      pipeline,
      subquestions: subMap,
      allActiveLines: activeLines,
      totalTranscriptChars,
      struckOutLineCount: struckOutCount,
      uncertainLineCount: uncertainCount,
      lowConfidenceSubqCount: lowConfCount,
      teacherSummary: String(rec.result?.teacherCommentary?.summary ?? "")
    };
  });

  return {
    templateId,
    title,
    questionType,
    subject,
    totalScore,
    questionText: String(rubric?.recognizedQuestionText || questionText || "").trim(),
    referenceText: String(rubric?.recognizedReferenceText || referenceText || "").trim(),
    subquestions: subquestionsRubric,
    rawRecordCount: rawRecords.length,
    supersededCount: selection.supersededCount,
    failedCount: selection.failedCount,
    effectiveRecords: normalizedRecords
  };
}

/**
 * Loads an EvalDatasetSlice JSON directly from eval-redteam's frozen blind input directory.
 */
export async function loadEvalSliceCohort(sliceInputPath: string): Promise<{
  sliceId: string;
  cohort: LoadedTemplateCohort;
  rawRecordsById: Map<string, any>;
}> {
  const raw = JSON.parse(await readFile(path.resolve(sliceInputPath), "utf8"));
  const rawRecords: any[] = Array.isArray(raw.records) ? raw.records : [];
  const cohort = buildCohortFromRaw({
    templateId: String(raw.templateId),
    title: String(raw.templateTitle ?? raw.rubric?.title ?? ""),
    questionType: raw.questionType === "small" || raw.rubric?.questionType === "small" ? "small" : "large",
    subject: String(raw.subject ?? raw.rubric?.subject ?? "physics"),
    questionText: String(raw.questionText ?? ""),
    referenceText: String(raw.referenceText ?? ""),
    rubric: raw.rubric,
    rawRecords,
    alreadyEffective: true
  });
  const rawRecordsById = new Map<string, any>(rawRecords.map((r) => [String(r.id), r]));
  return {
    sliceId: String(raw.sliceId),
    cohort,
    rawRecordsById
  };
}

export async function loadTemplateCohort(
  templateId: string,
  options?: { maxRecords?: number; sliceRecordIds?: string[] }
): Promise<LoadedTemplateCohort> {
  const hist = JSON.parse(await readFile(path.join(DATA_DIR, "history.json"), "utf8"));
  const t = (hist.templates ?? []).find((item: any) => item.id === templateId);
  if (!t) {
    throw new Error(`Template not found in .data/history.json: ${templateId}`);
  }
  let rawRecords: any[] = t.records ?? [];
  if (t.recordsShardFile) {
    const shard = JSON.parse(await readFile(path.join(DATA_DIR, t.recordsShardFile), "utf8"));
    rawRecords = Array.isArray(shard) ? shard : (shard.records ?? []);
  }
  if (options?.sliceRecordIds && options.sliceRecordIds.length > 0) {
    const keep = new Set(options.sliceRecordIds);
    rawRecords = rawRecords.filter((r) => keep.has(r.id));
  }
  const cohort = buildCohortFromRaw({
    templateId: String(t.id),
    title: String(t.title ?? ""),
    questionType: t.rubric?.questionType === "small" ? "small" : "large",
    subject: String(t.rubric?.subject ?? "physics"),
    questionText: String(t.questionText ?? ""),
    referenceText: String(t.referenceText ?? ""),
    rubric: t.rubric,
    rawRecords
  });
  if (options?.maxRecords && options.maxRecords > 0 && cohort.effectiveRecords.length > options.maxRecords) {
    cohort.effectiveRecords = cohort.effectiveRecords.slice(0, options.maxRecords);
  }
  return cohort;
}
