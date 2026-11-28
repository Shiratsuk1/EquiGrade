import {
  hasConfirmedManualScoreOverride,
  resolveEffectiveTotalScore,
  selectEffectiveRecords
} from "../../shared/recordVersionChain.js";
import {
  WRONG_ANSWER_CATEGORY_LABELS,
  type CohortAnalyticsL2Briefing,
  type DeepDiagnosisHiddenSubgroup,
  type DeepDiagnosisStratifiedIntervention,
  type DeepDiagnosisVerifiedFinding,
  type ScorePoint,
  type SubquestionResult,
  type SubquestionRubric,
  type WrongAnswerCategory
} from "../../shared/types.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../historyStore.js";
import { classifySubquestionLossCategory } from "../learningAnalytics.js";
import {
  collectRecordEvidenceAnnotations,
  defaultReportImageResolver,
  escapeHtml,
  formatCleanPointTitle,
  formatCleanSubquestionTitle,
  formatPercent,
  formatReportDate,
  formatScoreNumber,
  humanizeDecisionStatus,
  humanizeFinalAnswerStatus,
  renderEvidenceOverlaySvg,
  renderOfflineMathHtml,
  reportCoverCrestHtml,
  sanitizeReportProse,
  sanitizeStudentDisplayLabel,
  type EvidenceBoxAnnotation,
  type ReportImageResolver
} from "./reportCommon.js";

export interface StudentDiagnosisOptions {
  /** 自定义机构/学校抬头，如 "启明理科培优中心" */
  institutionName?: string;
  /** 班级名称，如 "高三(2)班 · 物理强化组" */
  className?: string;
  /** 诊断单题目标题覆盖（默认使用评分模板标题） */
  examTitle?: string;
  /** 教师/学管统一寄语 */
  teacherNote?: string;
  /** 仅导出指定单条记录（不传则导出全班全部有效答卷，每生独立 A4 分页） */
  recordId?: string;
  /** 生成日期覆盖（便于稳定排版与单测） */
  generatedDate?: string;
  /** 可选传入已缓存的 L2/V3 深度诊断包，命中真实卷面分叉机理与隐性分层处方 */
  l2Briefing?: CohortAnalyticsL2Briefing | null;
  /** 可选图片解析器注入（默认读取本地磁盘转 Base64 Data URI 离线内嵌） */
  imageResolver?: ReportImageResolver;
}

export interface StudentDiagnosisPointItem {
  order: number;
  title: string;
  awardedScore: number;
  maxScore: number;
  statusLabel: string;
  statusTone: "ok" | "partial" | "loss" | "warn";
  studentQuote?: string;
  expectedFormula?: string;
  lossReason?: string;
}

export interface StudentDiagnosisSubquestionItem {
  subquestionId: string;
  badge: string;
  title: string;
  score: number;
  maxScore: number;
  statusLabel: string;
  statusTone: "ok" | "partial" | "loss" | "warn";
  studentFinalAnswer?: string;
  referenceAnswer?: string;
  lossCategoryLabel?: string;
  summaryReason: string;
  improvementAdvice: string;
  points: StudentDiagnosisPointItem[];
}

export interface StudentDiagnosisSheetModel {
  recordId: string;
  studentDisplayName: string;
  sheetIndex: number;
  totalSheets: number;
  score: number;
  maxScore: number;
  scoreRate: number;
  manualOverrideApplied: boolean;
  isFullScore: boolean;
  isZeroOrBlank: boolean;
  performanceBandLabel: string;
  performanceBandTone: "excellent" | "good" | "partial" | "focus";
  cohortMeanScore?: number;
  cohortSampleCount: number;
  imageSrc?: string;
  imageMissing: boolean;
  annotations: EvidenceBoxAnnotation[];
  missingBoxFallbackNotice?: string;
  overallDiagnosis: string;
  strengths: string[];
  lossHighlights: string[];
  improvementSteps: string[];
  subquestions: StudentDiagnosisSubquestionItem[];
  teacherReviewNote?: string;
}

export interface StudentDiagnosisReportModel {
  templateId: string;
  institutionName: string;
  className: string;
  examTitle: string;
  teacherNote: string;
  generatedDate: string;
  cohortSampleCount: number;
  cohortMeanScore: number | null;
  totalScore: number;
  sheets: StudentDiagnosisSheetModel[];
}

const DEFAULT_INSTITUTION_NAME = "衡准 · 精准学情诊断中心";

function buildAdviceForLossCategory(category: WrongAnswerCategory, expectedHint?: string): string {
  const formulaTip = expectedHint ? `，重点核对关键关系式 ${expectedHint}` : "";
  switch (category) {
    case "precision_or_sigfigs":
      return "测量与计算收尾阶段养成“先看最小分度值或题干有效数字要求，再补足估读尾零”的检查习惯。";
    case "unit_scale_or_order_of_magnitude":
      return "列式代入数值前先统一换算为国际单位制（m、kg、s），并复核坐标轴数量级倍率。";
    case "sign_unit_or_direction":
      return "解题前在草稿区明确标出正方向、做功正负或电势高低约定，代回方程后二次核对正负号。";
    case "choice_omission":
      return "对多选题逐项写出物理前提与临界反例，确保把握充分的正确选项不再漏选。";
    case "choice_commission":
      return "把易混概念对应的适用条件列成对照表，排除明显违背守恒律或边界条件的干扰项。";
    case "graph_drawing_defect":
      return "描点后用直尺贴合大多数数据点拟合直线，核实纵横轴截距物理意义，切勿强行连过原点。";
    case "algebraic_slip_after_modeling":
      return `核心物理方程已基本建立，建议分步消元并用量纲法检验最终表达式${formulaTip}。`;
    case "mid_derivation_breakdown":
      return `已写出前置公式，建议用“已知量—中间量—目标量”清单梳理联立消元路径，补全最终结论${formulaTip}。`;
    case "core_law_misapplied":
      return `先画出受力/运动过程分段草图，逐段核对适用物理规律与几何约束条件${formulaTip}。`;
    case "blank_abandoned":
      return `遇到综合题切勿整问留白，可先从审题条件写出最确定的基础定义式或守恒方程争取过程分${formulaTip}。`;
    case "unreadable_or_uncertain":
      return "关键方程与最终结果请保持字迹清晰工整，修改时用单横线规范划去并在空白处重写，避免叠写涂黑。";
    case "specific_relation_error":
    default:
      return `复盘本题从题干条件到待求量的物理逻辑链，重点巩固关键定量关系推导${formulaTip}。`;
  }
}

function resolvePerformanceBand(
  score: number,
  maxScore: number
): { label: string; tone: "excellent" | "good" | "partial" | "focus" } {
  const rate = maxScore > 0 ? score / maxScore : 0;
  if (maxScore > 0 && score >= maxScore - 1e-6) {
    return { label: "满分达成", tone: "excellent" };
  }
  if (rate >= 0.8) {
    return { label: "优良掌握", tone: "good" };
  }
  if (rate >= 0.5) {
    return { label: "部分掌握 · 重点提分", tone: "partial" };
  }
  return { label: "薄弱待突破", tone: "focus" };
}

function buildStudentDisplayName(record: AnalyticsTemplateRecordSnapshot, index0: number): string {
  return sanitizeStudentDisplayLabel(record.result.studentId, index0);
}

interface RecordDeepDiagnosisHits {
  findings: DeepDiagnosisVerifiedFinding[];
  subgroups: DeepDiagnosisHiddenSubgroup[];
  interventions: DeepDiagnosisStratifiedIntervention[];
}

function resolveDeepDiagnosisHitsForRecord(
  recordId: string,
  l2Briefing: CohortAnalyticsL2Briefing | null | undefined
): RecordDeepDiagnosisHits {
  const dd = l2Briefing?.deepDiagnosis;
  if (!dd) return { findings: [], subgroups: [], interventions: [] };
  const findings = dd.verifiedFindings.filter(
    (f) => f.verdict !== "insufficient_evidence" && f.affectedRecordIds.includes(recordId)
  );
  const subgroups = dd.hiddenSubgroups.filter((sg) => sg.recordIds.includes(recordId));
  const interventions = dd.stratifiedInterventions.filter((inv) => inv.targetRecordIds.includes(recordId));
  return { findings, subgroups, interventions };
}

function buildSubquestionDiagnosis(params: {
  record: AnalyticsTemplateRecordSnapshot;
  sqRubric: SubquestionRubric;
  sqResult: SubquestionResult | undefined;
  index0: number;
  questionType: "large" | "small";
  deepFindings?: readonly DeepDiagnosisVerifiedFinding[];
  deepInterventions?: readonly DeepDiagnosisStratifiedIntervention[];
}): StudentDiagnosisSubquestionItem {
  const { record, sqRubric, sqResult, index0, questionType, deepFindings = [], deepInterventions = [] } = params;
  const heading = formatCleanSubquestionTitle(sqRubric.title || sqResult?.title, index0);
  const maxScore = sqResult?.maxScore ?? sqRubric.maxScore;
  const score = sqResult?.score ?? 0;
  const finalStatus = sqResult?.finalAnswerStatus ?? "missing";
  const statusInfo = humanizeFinalAnswerStatus(finalStatus, score, maxScore);
  const isFull = maxScore > 0 && score >= maxScore - 1e-6;
  const referenceAnswer = sqRubric.finalAnswers
    .map((f) => [f.expression, f.unit].filter(Boolean).join(" ").trim())
    .filter(Boolean)
    .join(" / ") || sqResult?.referenceFinalAnswer || undefined;

  const rubricPointMap = new Map<string, ScorePoint>(
    (sqRubric.scorePoints ?? []).map((p) => [p.id, p])
  );
  const decisionMap = new Map(
    (sqResult?.decisions ?? []).map((d) => [d.pointId, d])
  );

  const orderedPoints: Array<{ rubricPoint?: ScorePoint; decision?: SubquestionResult["decisions"][number] }> =
    sqRubric.scorePoints.length > 0
      ? sqRubric.scorePoints.map((rp) => ({ rubricPoint: rp, decision: decisionMap.get(rp.id) }))
      : (sqResult?.decisions ?? []).map((dec) => ({ rubricPoint: rubricPointMap.get(dec.pointId), decision: dec }));

  const points: StudentDiagnosisPointItem[] = orderedPoints.map(({ rubricPoint, decision }, pIdx) => {
    const ptMax = decision?.maxScore ?? rubricPoint?.score ?? 0;
    const ptAwarded = decision?.awardedScore ?? (isFull ? ptMax : 0);
    const ptStatus = decision?.status ?? (isFull ? "satisfied" : "not_present");
    const humanized = humanizeDecisionStatus(ptStatus, ptAwarded, ptMax);
    const cleanedReason = sanitizeReportProse(decision?.reason);
    const cleanedQuote = sanitizeReportProse(decision?.evidenceQuote);
    const isPointLost = ptMax > 0 && ptAwarded < ptMax - 1e-6;
    return {
      order: pIdx + 1,
      title: formatCleanPointTitle(rubricPoint?.title, pIdx),
      awardedScore: ptAwarded,
      maxScore: ptMax,
      statusLabel: humanized.label,
      statusTone: humanized.tone,
      ...(cleanedQuote ? { studentQuote: cleanedQuote } : {}),
      ...(rubricPoint?.expected?.trim() ? { expectedFormula: rubricPoint.expected.trim() } : {}),
      ...(isPointLost
        ? {
            lossReason:
              cleanedReason
              || (ptStatus === "not_present"
                ? "卷面未体现该关键得分步骤，建议对照标准解析补齐对应列式。"
                : ptStatus === "unreadable"
                  ? "该处字迹或涂改影响辨认，建议书写更清晰规范。"
                  : ptStatus === "insufficient_evidence"
                    ? "该步骤卷面关键推导待任课教师结合原卷笔迹进一步核定。"
                    : "该步骤列式、符号或数值推导与题意要求存在偏差。")
          }
        : {})
    };
  });

  if (isFull) {
    return {
      subquestionId: sqRubric.id,
      badge: heading.badge,
      title: heading.title,
      score,
      maxScore,
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      ...(sqResult?.studentFinalAnswer?.trim()
        ? { studentFinalAnswer: sanitizeReportProse(sqResult.studentFinalAnswer) }
        : {}),
      ...(referenceAnswer ? { referenceAnswer } : {}),
      summaryReason: "本问核心规律应用准确、结果完整规范，已拿到全部得分。",
      improvementAdvice: "保持当前的规范列式与结果核验习惯，可尝试总结一题多解以提升综合题解题速度。",
      points
    };
  }

  const lossCategory: WrongAnswerCategory = sqResult
    ? classifySubquestionLossCategory({
        sqResult,
        sqRubric,
        record,
        questionType
      })
    : "blank_abandoned";
  const lossCategoryLabel = WRONG_ANSWER_CATEGORY_LABELS[lossCategory];

  const firstLostPoint = points.find((p) => p.maxScore > 0 && p.awardedScore < p.maxScore - 1e-6);
  const cleanedFinalReason = sanitizeReportProse(sqResult?.finalAnswerReason);
  const matchedFinding = deepFindings.find((f) => f.subquestionIds.includes(sqRubric.id));
  const matchedIntervention = deepInterventions[0];

  const summaryReason = matchedFinding
    ? sanitizeReportProse(`【卷面机理诊断 · ${matchedFinding.title}】${matchedFinding.mechanismAnalysis}`)
    : cleanedFinalReason
      || firstLostPoint?.lossReason
      || `本问主要失分类型为「${lossCategoryLabel}」，实际得 ${formatScoreNumber(score)} / ${formatScoreNumber(maxScore)} 分。`;

  const expectedHint = firstLostPoint?.expectedFormula || referenceAnswer;
  const improvementAdvice = matchedIntervention
    ? sanitizeReportProse(
        `【分层靶向处方】${matchedIntervention.interventionGoal}${matchedIntervention.expectedCheck ? `（自检门槛：${matchedIntervention.expectedCheck}）` : ""}`
      )
    : matchedFinding
      ? sanitizeReportProse(
          `聚焦本问「${matchedFinding.title}」：${matchedFinding.surfaceVsDeepDistinction || matchedFinding.claim}${expectedHint ? `，对照关键关系式 ${expectedHint} 逐项核验。` : "。"}`
        )
      : buildAdviceForLossCategory(lossCategory, expectedHint);

  return {
    subquestionId: sqRubric.id,
    badge: heading.badge,
    title: heading.title,
    score,
    maxScore,
    statusLabel: statusInfo.label,
    statusTone: statusInfo.tone,
    ...(sqResult?.studentFinalAnswer?.trim()
      ? { studentFinalAnswer: sanitizeReportProse(sqResult.studentFinalAnswer) }
      : {}),
    ...(referenceAnswer ? { referenceAnswer } : {}),
    lossCategoryLabel,
    summaryReason,
    improvementAdvice,
    points
  };
}

/**
 * 构建逐生原图红框证据诊断单结构化数据模型（支持单生导出或全班批量导出）。
 */
export async function buildStudentDiagnosisModel(
  template: AnalyticsTemplateSnapshot,
  options: StudentDiagnosisOptions = {}
): Promise<StudentDiagnosisReportModel> {
  const institutionName = options.institutionName?.trim() || DEFAULT_INSTITUTION_NAME;
  const className = options.className?.trim() || "";
  const examTitle = options.examTitle?.trim() || template.title || "学科综合题诊断";
  const teacherNote = options.teacherNote?.trim() || "";
  const generatedDate = formatReportDate(options.generatedDate);
  const resolver = options.imageResolver ?? defaultReportImageResolver;

  const { effectiveRecords } = selectEffectiveRecords(template.records);
  const cohortSampleCount = effectiveRecords.length;
  const totalScore = template.rubric.totalScore;
  const cohortMeanScore = cohortSampleCount > 0
    ? Math.round(
        (effectiveRecords.reduce((sum, rec) => sum + resolveEffectiveTotalScore(rec), 0) / cohortSampleCount) * 100
      ) / 100
    : null;

  const targetRecords = options.recordId
    ? effectiveRecords.filter(
        (rec) => rec.id === options.recordId || rec.result.id === options.recordId
      )
    : effectiveRecords;

  const sheets: StudentDiagnosisSheetModel[] = [];
  for (let idx = 0; idx < targetRecords.length; idx += 1) {
    const rec = targetRecords[idx]!;
    const rubric = rec.rubricSnapshot ?? template.rubric;
    const effectiveScore = resolveEffectiveTotalScore(rec);
    const maxScore = rec.result.maxScore || rubric.totalScore || totalScore;
    const scoreRate = maxScore > 0 ? Math.max(0, Math.min(1, effectiveScore / maxScore)) : 0;
    const manualOverrideApplied = hasConfirmedManualScoreOverride(rec);
    const isFullScore = maxScore > 0 && effectiveScore >= maxScore - 1e-6;
    const isZeroOrBlank = effectiveScore <= 1e-6;
    const band = resolvePerformanceBand(effectiveScore, maxScore);

    const deepHits = resolveDeepDiagnosisHitsForRecord(rec.id, options.l2Briefing);
    const sqResMap = new Map(rec.result.subquestions.map((sq) => [sq.id, sq]));
    const subquestions: StudentDiagnosisSubquestionItem[] = rubric.subquestions.length > 0
      ? rubric.subquestions.map((sqRubric, sqIdx) =>
          buildSubquestionDiagnosis({
            record: rec,
            sqRubric,
            sqResult: sqResMap.get(sqRubric.id),
            index0: sqIdx,
            questionType: rubric.questionType ?? "large",
            deepFindings: deepHits.findings,
            deepInterventions: deepHits.interventions
          })
        )
      : rec.result.subquestions.map((sqRes, sqIdx) =>
          buildSubquestionDiagnosis({
            record: rec,
            sqRubric: {
              id: sqRes.id,
              title: sqRes.title,
              maxScore: sqRes.maxScore,
              finalAnswerPolicy: "full_credit",
              finalAnswers: sqRes.referenceFinalAnswer ? [{ expression: sqRes.referenceFinalAnswer }] : [],
              scorePoints: [],
              deductions: []
            },
            sqResult: sqRes,
            index0: sqIdx,
            questionType: rubric.questionType ?? "large",
            deepFindings: deepHits.findings,
            deepInterventions: deepHits.interventions
          })
        );

    const annotations = collectRecordEvidenceAnnotations(rec, rubric.subquestions);
    const imageAsset = await resolver({ templateId: template.id, record: rec });
    const imageSrc = imageAsset.dataUri ?? imageAsset.fallbackUrl;

    const missingBoxFallbackNotice = annotations.length === 0
      ? "本次答卷未记录局部坐标框，已完整展示整张作答原卷，请结合右侧分步评分明细逐项对照。"
      : undefined;

    const commentaryStrengths = (rec.result.teacherCommentary?.strengths ?? [])
      .map((s) => sanitizeReportProse(s))
      .filter(Boolean);
    const derivedStrengths = subquestions
      .filter((sq) => sq.maxScore > 0 && sq.score >= sq.maxScore - 1e-6)
      .map((sq) => `${sq.badge} ${sq.title}（满分 ${formatScoreNumber(sq.maxScore)} 分）`);
    const strengths = commentaryStrengths.length > 0
      ? commentaryStrengths.slice(0, 4)
      : derivedStrengths.length > 0
        ? derivedStrengths.slice(0, 4)
        : isZeroOrBlank
          ? []
          : ["已尝试切入题干条件并保留了可追溯的作答过程。"];

    const lossHighlights: string[] = [];
    for (const sq of subquestions) {
      if (sq.maxScore > 0 && sq.score < sq.maxScore - 1e-6) {
        const lost = formatScoreNumber(sq.maxScore - sq.score);
        lossHighlights.push(`${sq.badge} ${sq.title}（失 ${lost} 分）：${sq.summaryReason}`);
      }
    }

    const improvementSet = new Set<string>();
    for (const sg of deepHits.subgroups.slice(0, 2)) {
      const strat = sg.stratifiedStrategy ? `；建议：${sg.stratifiedStrategy}` : "";
      improvementSet.add(
        sanitizeReportProse(`【隐性分层定位 · ${sg.label}】${sg.distinguishingMechanism}${strat}`)
      );
    }
    for (const inv of deepHits.interventions.slice(0, 2)) {
      improvementSet.add(
        sanitizeReportProse(`【分层变式微练 · ${inv.targetGroupLabel}】${inv.variantTaskPrompt}（验收门槛：${inv.expectedCheck}）`)
      );
    }
    for (const sq of subquestions) {
      if (sq.maxScore > 0 && sq.score < sq.maxScore - 1e-6 && sq.improvementAdvice) {
        improvementSet.add(`${sq.badge}：${sq.improvementAdvice}`);
      }
    }
    if (improvementSet.size === 0) {
      improvementSet.add("本题作答质量优秀，建议继续保持审题细致、方程规范与结果复核的良好习惯。");
    }

    const rawOverall = sanitizeReportProse(rec.result.teacherCommentary?.overallComment);
    const deepSubgroupLead = deepHits.subgroups[0]
      ? sanitizeReportProse(`在同分/同梯队学生中，该生属于「${deepHits.subgroups[0].label}」（${deepHits.subgroups[0].distinguishingMechanism}）。`)
      : deepHits.findings[0]
        ? sanitizeReportProse(`结合班级卷面分叉诊断，该生核心卡点位于「${deepHits.findings[0].title}」：${deepHits.findings[0].claim}`)
        : "";
    const overallDiagnosis = rawOverall
      ? (deepSubgroupLead ? `${rawOverall} ${deepSubgroupLead}` : rawOverall)
      : (
          isFullScore
            ? `本题获满分 ${formatScoreNumber(effectiveScore)}/${formatScoreNumber(maxScore)} 分，建模准确、过程书写完整规范，表现非常出色。`
            : isZeroOrBlank
              ? `本题实得 0/${formatScoreNumber(maxScore)} 分，尚未形成有效得分步骤。建议先回归题干条件与基础定律，从第 1 步核心公式重新建立思路。`
              : `${`本题实得 ${formatScoreNumber(effectiveScore)}/${formatScoreNumber(maxScore)} 分（得分率 ${formatPercent(scoreRate)}），`}${deepSubgroupLead || "已掌握部分关键步骤，聚焦下方红框标示的失分环节即可快速提分。"}`
        );

    const teacherReviewNote = sanitizeReportProse(rec.humanReview?.reviewNote) || undefined;

    sheets.push({
      recordId: rec.id,
      studentDisplayName: buildStudentDisplayName(rec, idx),
      sheetIndex: idx + 1,
      totalSheets: targetRecords.length,
      score: effectiveScore,
      maxScore,
      scoreRate,
      manualOverrideApplied,
      isFullScore,
      isZeroOrBlank,
      performanceBandLabel: band.label,
      performanceBandTone: band.tone,
      cohortMeanScore: cohortMeanScore ?? undefined,
      cohortSampleCount,
      imageSrc,
      imageMissing: imageAsset.missing,
      annotations,
      missingBoxFallbackNotice,
      overallDiagnosis,
      strengths,
      lossHighlights,
      improvementSteps: [...improvementSet].slice(0, 5),
      subquestions,
      teacherReviewNote
    });
  }

  return {
    templateId: template.id,
    institutionName,
    className,
    examTitle,
    teacherNote,
    generatedDate,
    cohortSampleCount,
    cohortMeanScore,
    totalScore,
    sheets
  };
}

function renderStudentSheetSection(
  sheet: StudentDiagnosisSheetModel,
  report: StudentDiagnosisReportModel
): string {
  const meanCompare = sheet.cohortMeanScore !== undefined
    ? `班级均分 ${formatScoreNumber(sheet.cohortMeanScore)} 分（共 ${sheet.cohortSampleCount} 份）`
    : "单卷独立诊断";

  const hasLossBox = sheet.annotations.some((a) => a.tone === "loss");
  const hasAwardedBox = sheet.annotations.some((a) => a.tone === "awarded");
  const hasReviewBox = sheet.annotations.some((a) => a.tone === "review");

  const imageStageHtml = sheet.imageSrc
    ? `
      <div class="sheet-image-stage">
        <div class="sheet-image-wrapper">
          <img class="sheet-answer-img" src="${escapeHtml(sheet.imageSrc)}" alt="学生作答原卷证据图" />
          ${renderEvidenceOverlaySvg(sheet.annotations)}
        </div>
        <div class="evidence-legend">
          ${hasLossBox ? '<span class="legend-chip loss"><i></i>红框：失分 / 待改进证据区</span>' : ""}
          ${hasReviewBox ? '<span class="legend-chip review"><i></i>琥珀框：字迹待核实区</span>' : ""}
          ${hasAwardedBox ? '<span class="legend-chip awarded"><i></i>绿框：规范得分证据区</span>' : ""}
          ${sheet.missingBoxFallbackNotice ? `<span class="legend-fallback">${escapeHtml(sheet.missingBoxFallbackNotice)}</span>` : ""}
        </div>
      </div>
    `
    : `
      <div class="sheet-image-missing">
        <strong>原卷图片暂不可用</strong>
        <p>${escapeHtml(sheet.missingBoxFallbackNotice ?? "未读取到原卷扫描图，以下诊断结论基于完整批改评分明细生成。")}</p>
      </div>
    `;

  const subqRowsHtml = sheet.subquestions
    .map((sq) => {
      const pointRows = sq.points.length > 0
        ? `
          <table class="point-table">
            <thead>
              <tr>
                <th style="width: 11%;">步骤</th>
                <th style="width: 31%;">核心考查点</th>
                <th style="width: 13%;">得分</th>
                <th style="width: 13%;">状态</th>
                <th style="width: 32%;">卷面诊断与标准参照</th>
              </tr>
            </thead>
            <tbody>
              ${sq.points.map((pt) => `
                <tr class="row-tone-${pt.statusTone}">
                  <td>步骤 ${pt.order}</td>
                  <td>${renderOfflineMathHtml(pt.title)}</td>
                  <td class="num-cell"><strong>${formatScoreNumber(pt.awardedScore)}</strong> / ${formatScoreNumber(pt.maxScore)}</td>
                  <td><span class="status-pill tone-${pt.statusTone}">${escapeHtml(pt.statusLabel)}</span></td>
                  <td>
                    ${pt.lossReason ? `<div class="pt-loss-text">${renderOfflineMathHtml(pt.lossReason)}</div>` : '<div class="pt-ok-text">符合评分标准要求</div>'}
                    ${pt.studentQuote ? `<div class="pt-meta">卷面摘录：${renderOfflineMathHtml(pt.studentQuote, { preferFormula: true })}</div>` : ""}
                    ${pt.expectedFormula && pt.statusTone !== "ok" ? `<div class="pt-meta">参考要点：${renderOfflineMathHtml(pt.expectedFormula, { preferFormula: true })}</div>` : ""}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        `
        : "";

      return `
        <div class="subq-card tone-${sq.statusTone}">
          <div class="subq-card-head">
            <div class="subq-title-group">
              <span class="subq-badge">${escapeHtml(sq.badge)}</span>
              <strong>${renderOfflineMathHtml(sq.title)}</strong>
              ${sq.lossCategoryLabel ? `<span class="loss-cat-tag">${escapeHtml(sq.lossCategoryLabel)}</span>` : ""}
            </div>
            <div class="subq-score-group">
              <span class="status-pill tone-${sq.statusTone}">${escapeHtml(sq.statusLabel)}</span>
              <span class="subq-score-num">${formatScoreNumber(sq.score)} / ${formatScoreNumber(sq.maxScore)} 分</span>
            </div>
          </div>
          <div class="subq-compare-row">
            <span><strong>卷面结果：</strong>${sq.studentFinalAnswer ? renderOfflineMathHtml(sq.studentFinalAnswer, { preferFormula: true }) : "未写出最终结果"}</span>
            ${sq.referenceAnswer ? `<span><strong>参考答案：</strong>${renderOfflineMathHtml(sq.referenceAnswer, { preferFormula: true })}</span>` : ""}
          </div>
          <p class="subq-reason"><strong>诊断说明：</strong>${renderOfflineMathHtml(sq.summaryReason)}</p>
          ${pointRows}
        </div>
      `;
    })
    .join("");

  return `
    <article class="diagnosis-sheet" id="sheet-${sheet.sheetIndex}" data-record-id="${escapeHtml(sheet.recordId)}">
      <header class="sheet-masthead">
        <div class="masthead-brand">
          <div class="institution-heading">
            ${reportCoverCrestHtml}
            <span class="institution-badge">${escapeHtml(report.institutionName)}</span>
          </div>
          <h1>${renderOfflineMathHtml(report.examTitle)} · 逐生原卷红框诊断单</h1>
          <div class="masthead-sub">
            ${report.className ? `<span>班级：<strong>${escapeHtml(report.className)}</strong></span>` : ""}
            <span>姓名 / 编号：<strong>${escapeHtml(sheet.studentDisplayName)}</strong></span>
            <span>生成日期：${escapeHtml(report.generatedDate)}</span>
            ${sheet.totalSheets > 1 ? `<span>第 ${sheet.sheetIndex} / ${sheet.totalSheets} 份</span>` : ""}
          </div>
        </div>
        <div class="score-hero tone-${sheet.performanceBandTone}">
          <div class="score-hero-num">
            <strong>${formatScoreNumber(sheet.score)}</strong>
            <span>/ ${formatScoreNumber(sheet.maxScore)} 分</span>
          </div>
          <div class="score-hero-meta">
            <span class="band-pill">${escapeHtml(sheet.performanceBandLabel)}</span>
            <span>得分率 ${formatPercent(sheet.scoreRate)}</span>
          </div>
          <div class="score-hero-sub">${escapeHtml(meanCompare)}${sheet.manualOverrideApplied ? " · 已含教师复核定分" : ""}</div>
        </div>
      </header>

      <section class="summary-callout">
        <div class="summary-title">学情总评</div>
        <p>${renderOfflineMathHtml(sheet.overallDiagnosis)}</p>
        ${sheet.teacherReviewNote ? `<p class="teacher-note-line"><strong>教师复核备注：</strong>${renderOfflineMathHtml(sheet.teacherReviewNote)}</p>` : ""}
        ${report.teacherNote ? `<p class="teacher-note-line"><strong>学管 / 教师寄语：</strong>${renderOfflineMathHtml(report.teacherNote)}</p>` : ""}
      </section>

      <section class="evidence-section">
        <div class="section-heading">
          <h2>一、原卷手写证据与红框标注</h2>
          <span>精准对应各小问得分与失分位置</span>
        </div>
        ${imageStageHtml}
      </section>

      <section class="detail-section">
        <div class="section-heading">
          <h2>二、逐问与评分点得分明细</h2>
          <span>按标准得分步骤拆解，清晰定位丢分环节</span>
        </div>
        ${subqRowsHtml}
      </section>

      <section class="advice-grid">
        <div class="advice-card strengths">
          <h3>已掌握亮点</h3>
          ${sheet.strengths.length > 0
            ? `<ul>${sheet.strengths.map((item) => `<li>${renderOfflineMathHtml(item)}</li>`).join("")}</ul>`
            : "<p class='muted-note'>本次作答尚未形成完整得分步骤，建议从基础定义与审题拆解起步。</p>"}
        </div>
        <div class="advice-card improvements">
          <h3>针对性提分与改进建议</h3>
          <ol>${sheet.improvementSteps.map((step) => `<li>${renderOfflineMathHtml(step)}</li>`).join("")}</ol>
        </div>
      </section>

      <footer class="sheet-footer">
        <span>${escapeHtml(report.institutionName)}${report.className ? ` · ${escapeHtml(report.className)}` : ""}</span>
        <span>衡准 AI 证据级学情诊断辅助生成 · 最终成绩以任课教师复核为准</span>
      </footer>
    </article>
  `;
}

/**
 * 渲染完全自包含、支持 @media print A4 分页及 Electron printToPDF 的逐生诊断单 HTML。
 */
export function renderStudentDiagnosisHtml(model: StudentDiagnosisReportModel): string {
  const docTitle = `${model.institutionName} - ${model.examTitle} - 逐生原图红框诊断单`;

  const styles = `
    @page { size: A4; margin: 11mm 13mm; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #f1f5f9;
      color: #0f172a;
      font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.55;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .print-toolbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 20px;
      background: #0f172a;
      color: #f8fafc;
      border-bottom: 1px solid #334155;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.18);
    }
    .toolbar-left { display: flex; align-items: center; gap: 10px; flex: 1 1 320px; min-width: 0; flex-wrap: wrap; }
    .toolbar-left strong { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .toolbar-left span { font-size: 12px; color: #cbd5e1; white-space: nowrap; }
    .toolbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex-shrink: 0; }
    .toolbar-select {
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid #475569;
      background: #1e293b;
      color: #f8fafc;
      font-size: 12.5px;
    }
    .toolbar-btn {
      padding: 7px 14px;
      border-radius: 6px;
      border: 1px solid #2563eb;
      background: #2563eb;
      color: #ffffff;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .toolbar-btn:hover { background: #1d4ed8; }
    .sheets-container {
      max-width: 860px;
      margin: 20px auto 40px;
      padding: 0 12px;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .diagnosis-sheet {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      padding: 22px 24px 18px;
      box-shadow: 0 4px 18px rgba(15, 23, 42, 0.06);
      break-after: page;
      page-break-after: always;
    }
    .diagnosis-sheet:last-child {
      break-after: auto;
      page-break-after: auto;
    }
    .sheet-masthead {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 14px;
      border-bottom: 2px solid #0f172a;
      margin-bottom: 14px;
    }
    .institution-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .report-cover-crest { width: 32px; height: 32px; flex: 0 0 auto; }
    .masthead-brand { flex: 1 1 0; min-width: 0; }
    .institution-badge {
      display: inline-block;
      max-width: 100%;
      padding: 3px 10px;
      border-radius: 6px;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-size: 12px;
      font-weight: 700;
      line-height: 1.4;
      margin-bottom: 6px;
      word-break: break-word;
    }
    .masthead-brand h1 {
      margin: 0 0 6px;
      font-size: 19px;
      line-height: 1.3;
      color: #0f172a;
    }
    .masthead-sub {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      font-size: 12.5px;
      color: #334155;
    }
    .score-hero {
      min-width: 190px;
      padding: 10px 14px;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      text-align: right;
    }
    .score-hero.tone-excellent { background: #f0fdf4; border-color: #86efac; }
    .score-hero.tone-good { background: #eff6ff; border-color: #93c5fd; }
    .score-hero.tone-partial { background: #fffbeb; border-color: #fcd34d; }
    .score-hero.tone-focus { background: #fef2f2; border-color: #fca5a5; }
    .score-hero-num strong { font-size: 28px; color: #0f172a; line-height: 1.1; }
    .score-hero-num span { font-size: 13px; color: #475569; margin-left: 3px; }
    .score-hero-meta {
      margin-top: 4px;
      display: flex;
      justify-content: flex-end;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: #334155;
    }
    .band-pill {
      padding: 1px 7px;
      border-radius: 999px;
      background: #0f172a;
      color: #ffffff;
      font-weight: 600;
      font-size: 11px;
    }
    .score-hero-sub { margin-top: 4px; font-size: 11.5px; color: #64748b; }
    .summary-callout {
      background: #f8fafc;
      border-left: 4px solid #2563eb;
      border-radius: 6px;
      padding: 10px 14px;
      margin-bottom: 16px;
      font-size: 13px;
    }
    .summary-title { font-weight: 700; font-size: 12.5px; color: #1d4ed8; margin-bottom: 4px; }
    .summary-callout p { margin: 4px 0; }
    .teacher-note-line { color: #334155; }
    .section-heading {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      margin: 14px 0 8px;
      padding-bottom: 4px;
      border-bottom: 1px solid #e2e8f0;
    }
    .section-heading h2 { margin: 0; font-size: 15px; color: #0f172a; }
    .section-heading span { font-size: 11.5px; color: #64748b; }
    .sheet-image-stage {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      padding: 12px;
      text-align: center;
      break-inside: avoid;
    }
    .sheet-image-wrapper {
      position: relative;
      display: inline-block;
      max-width: 100%;
      line-height: 0;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      overflow: hidden;
      vertical-align: top;
    }
    .sheet-answer-img {
      display: block;
      max-width: 100%;
      width: auto;
      height: auto;
      max-height: 480px;
      background: #ffffff;
    }
    .evidence-overlay-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .evidence-badge-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      line-height: 1.2;
    }
    .evidence-box-badge {
      position: absolute;
      display: inline-block;
      padding: 2px 7px;
      border-radius: 4px;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      white-space: nowrap;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.25);
    }
    .evidence-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
      justify-content: flex-start;
      text-align: left;
      margin-top: 8px;
      font-size: 11.5px;
      color: #475569;
    }
    .legend-chip { display: inline-flex; align-items: center; gap: 5px; }
    .legend-chip i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; border: 2px solid currentColor; }
    .legend-chip.loss i { color: #dc2626; background: rgba(220, 38, 38, 0.14); }
    .legend-chip.review i { color: #d97706; background: rgba(217, 119, 6, 0.16); }
    .legend-chip.awarded i { color: #16a34a; background: rgba(22, 163, 74, 0.12); }
    .legend-fallback { color: #475569; font-style: italic; }
    .sheet-image-missing {
      border: 1px dashed #94a3b8;
      border-radius: 8px;
      padding: 16px;
      text-align: center;
      background: #f8fafc;
      color: #475569;
      font-size: 13px;
    }
    .sheet-image-missing p { margin: 6px 0 0; font-size: 12px; }
    .subq-card {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 10px 12px;
      margin-bottom: 10px;
      break-inside: avoid;
    }
    .subq-card.tone-loss { border-left: 4px solid #dc2626; }
    .subq-card.tone-partial { border-left: 4px solid #d97706; }
    .subq-card.tone-warn { border-left: 4px solid #d97706; }
    .subq-card.tone-ok { border-left: 4px solid #16a34a; }
    .subq-card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 6px;
    }
    .subq-title-group { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 13.5px; }
    .subq-badge {
      padding: 1px 7px;
      border-radius: 5px;
      background: #e2e8f0;
      color: #0f172a;
      font-weight: 700;
      font-size: 12px;
    }
    .loss-cat-tag {
      padding: 1px 7px;
      border-radius: 999px;
      background: #fee2e2;
      color: #991b1b;
      font-size: 11px;
      font-weight: 600;
    }
    .subq-score-group { display: flex; align-items: center; gap: 8px; }
    .subq-score-num { font-weight: 700; font-size: 13.5px; color: #0f172a; }
    .status-pill {
      display: inline-block;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
    }
    .status-pill.tone-ok { background: #dcfce7; color: #166534; }
    .status-pill.tone-partial { background: #fef3c7; color: #92400e; }
    .status-pill.tone-loss { background: #fee2e2; color: #991b1b; }
    .status-pill.tone-warn { background: #ffedd5; color: #9a3412; }
    .subq-compare-row {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      font-size: 12.5px;
      color: #334155;
      background: #f8fafc;
      padding: 6px 9px;
      border-radius: 5px;
      margin-bottom: 6px;
    }
    .subq-reason { margin: 4px 0 8px; font-size: 12.5px; color: #1e293b; }
    .point-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      margin-top: 6px;
    }
    .point-table th, .point-table td {
      border: 1px solid #e2e8f0;
      padding: 5px 7px;
      text-align: left;
      vertical-align: top;
    }
    .point-table th { background: #f1f5f9; font-weight: 700; color: #334155; }
    .point-table .num-cell { white-space: nowrap; }
    .pt-loss-text { color: #991b1b; }
    .pt-ok-text { color: #166534; }
    .pt-meta { margin-top: 3px; font-size: 11.5px; color: #475569; }
    .advice-grid {
      display: grid;
      grid-template-columns: 1fr 1.35fr;
      gap: 12px;
      margin-top: 12px;
      break-inside: avoid;
    }
    .advice-card {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 10px 13px;
      font-size: 12.5px;
    }
    .advice-card.strengths { background: #f0fdf4; border-color: #bbf7d0; }
    .advice-card.improvements { background: #fffbeb; border-color: #fde68a; }
    .advice-card h3 { margin: 0 0 6px; font-size: 13.5px; color: #0f172a; }
    .advice-card ul, .advice-card ol { margin: 0; padding-left: 18px; }
    .advice-card li { margin-bottom: 4px; }
    .muted-note { margin: 0; color: #64748b; }
    .sheet-footer {
      margin-top: 14px;
      padding-top: 8px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      gap: 10px;
      font-size: 11px;
      color: #64748b;
    }
    .empty-state-card {
      max-width: 680px;
      margin: 48px auto;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      padding: 32px;
      text-align: center;
    }
    .empty-state-card h1 { font-size: 20px; margin: 0 0 8px; }
    .empty-state-card p { font-size: 13.5px; color: #475569; margin: 0; }
    @media print {
      html, body { background: #ffffff; }
      .print-toolbar { display: none !important; }
      .sheets-container { max-width: none; margin: 0; padding: 0; gap: 0; }
      .diagnosis-sheet {
        border: none;
        border-radius: 0;
        box-shadow: none;
        padding: 0;
        margin: 0;
      }
      .sheet-answer-img { max-height: 360px; }
    }
    @media (max-width: 720px) {
      .sheet-masthead { flex-direction: column; }
      .score-hero { width: 100%; text-align: left; }
      .score-hero-meta { justify-content: flex-start; }
      .advice-grid { grid-template-columns: 1fr; }
    }
  `;

  if (model.sheets.length === 0) {
    return `<!DOCTYPE html><html lang="zh-CN" data-pdf-ready="true" data-pdf-title="${escapeHtml(docTitle)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(docTitle)}</title><style>${styles}</style></head><body>
      <div class="empty-state-card">
        <div class="institution-badge">${escapeHtml(model.institutionName)}</div>
        <h1>${escapeHtml(model.examTitle)} · 逐生原卷红框诊断单</h1>
        <p>当前模板暂无有效批改记录可生成诊断单，请先完成至少一份答卷批改后再导出。</p>
      </div>
    </body></html>`;
  }

  const sheetSelectorHtml = model.sheets.length > 1
    ? `
      <select class="toolbar-select" aria-label="快速定位学生诊断单" onchange="if(this.value){var el=document.getElementById(this.value);if(el)el.scrollIntoView({behavior:'smooth'});}">
        <option value="">快速跳转学生（共 ${model.sheets.length} 份）…</option>
        ${model.sheets.map((s) => `<option value="sheet-${s.sheetIndex}">${escapeHtml(`${s.sheetIndex}. ${s.studentDisplayName}（${formatScoreNumber(s.score)}/${formatScoreNumber(s.maxScore)}分）`)}</option>`).join("")}
      </select>
    `
    : "";

  return `<!DOCTYPE html><html lang="zh-CN" data-pdf-ready="true" data-pdf-title="${escapeHtml(docTitle)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(docTitle)}</title><style>${styles}</style></head><body>
    <div class="print-toolbar">
      <div class="toolbar-left">
        <strong>${escapeHtml(model.institutionName)} · ${escapeHtml(model.examTitle)}</strong>
        <span>共 ${model.sheets.length} 份逐生原卷红框诊断单 · 支持 A4 打印与另存为 PDF</span>
      </div>
      <div class="toolbar-actions">
        ${sheetSelectorHtml}
        <button type="button" class="toolbar-btn" onclick="window.print()">打印 / 另存为 A4 PDF</button>
      </div>
    </div>
    <main class="sheets-container">
      ${model.sheets.map((sheet) => renderStudentSheetSection(sheet, model)).join("")}
    </main>
  </body></html>`;
}

export async function generateStudentDiagnosisReport(
  template: AnalyticsTemplateSnapshot,
  options: StudentDiagnosisOptions = {}
): Promise<{
  model: StudentDiagnosisReportModel;
  html: string;
  suggestedFileName: string;
}> {
  const model = await buildStudentDiagnosisModel(template, options);
  const html = renderStudentDiagnosisHtml(model);
  const safeExam = (model.examTitle || "诊断单").replace(/[\\/:*?"<>|]/g, "_").slice(0, 36);
  const suffix = model.sheets.length === 1
    ? `${model.sheets[0]!.studentDisplayName.replace(/[\\/:*?"<>|]/g, "_").slice(0, 20)}_原卷红框诊断单.html`
    : `全班逐生原卷红框诊断单_${model.sheets.length}份.html`;
  return {
    model,
    html,
    suggestedFileName: `${safeExam}_${suffix}`
  };
}
