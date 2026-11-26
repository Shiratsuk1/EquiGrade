import type express from "express";
import { z } from "zod";
import {
  resolveEffectiveTotalScore,
  selectEffectiveRecords
} from "../../shared/recordVersionChain.js";
import { getTemplateForAnalytics } from "../historyStore.js";
import { readBatchCustomNames, readCachedL2Briefing } from "../learningAnalytics.js";
import { generateClassMisconceptionDeck } from "./classMisconceptionDeck.js";
import {
  buildDownloadContentDisposition,
  collectRecordEvidenceAnnotations
} from "./reportCommon.js";
import { generateStudentDiagnosisReport } from "./studentDiagnosisReport.js";

const templateIdParamSchema = z.string().trim().min(1).max(120);

const studentDiagnosisQuerySchema = z.object({
  recordId: z.string().trim().min(1).max(160).optional(),
  institutionName: z.string().trim().max(120).optional(),
  className: z.string().trim().max(120).optional(),
  examTitle: z.string().trim().max(160).optional(),
  teacherNote: z.string().trim().max(600).optional(),
  download: z.enum(["0", "1", "true", "false"]).optional()
});

const classDeckQuerySchema = z.object({
  institutionName: z.string().trim().max(120).optional(),
  className: z.string().trim().max(120).optional(),
  deckTitle: z.string().trim().max(160).optional(),
  batchId: z.string().trim().max(120).optional(),
  batchIds: z.string().trim().max(600).optional(),
  maxFocusSlides: z.coerce.number().int().min(1).max(20).optional(),
  download: z.enum(["0", "1", "true", "false"]).optional()
});

function shouldForceDownload(flag: string | undefined): boolean {
  return flag === "1" || flag === "true";
}

function asyncRoute(handler: (req: express.Request, res: express.Response) => Promise<void>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req, res).catch(next);
  };
}

/**
 * 挂载衡准商业交付报告导出路由（逐生原图红框诊断单 & 班级匿名错题投屏包）。
 * 所有路由挂载在 `/api/templates/:id/reports/...` 下，自动继承本地 API 令牌鉴权。
 */
export function registerReportRoutes(app: express.Express): void {
  app.get("/api/templates/:id/reports/student-diagnosis/records", asyncRoute(async (req, res) => {
    const templateId = templateIdParamSchema.parse(req.params.id);
    const snapshot = await getTemplateForAnalytics(templateId);
    if (!snapshot) {
      res.status(404).json({ error: "找不到对应的评分标准或批改批次" });
      return;
    }

    const { effectiveRecords } = selectEffectiveRecords(snapshot.template.records);
    const items = effectiveRecords.map((rec, idx) => {
      const rubric = rec.rubricSnapshot ?? snapshot.template.rubric;
      const annotations = collectRecordEvidenceAnnotations(rec, rubric.subquestions);
      const rawStudent = (rec.result.studentId ?? "").trim()
        .replace(/^手动上传\s+/, "")
        .replace(/^网页答卷\s+/, "")
        .replace(/\.(?:png|jpe?g|webp|bmp)$/i, "")
        .trim();
      return {
        recordId: rec.id,
        studentLabel: rawStudent || `考生 #${String(idx + 1).padStart(3, "0")}`,
        score: resolveEffectiveTotalScore(rec),
        maxScore: rec.result.maxScore || rubric.totalScore,
        status: rec.result.status,
        createdAt: rec.createdAt,
        evidenceBoxCount: annotations.length
      };
    });

    res.json({
      templateId: snapshot.template.id,
      templateTitle: snapshot.template.title,
      totalRecords: items.length,
      records: items
    });
  }));

  app.get("/api/templates/:id/reports/student-diagnosis", asyncRoute(async (req, res) => {
    const templateId = templateIdParamSchema.parse(req.params.id);
    const query = studentDiagnosisQuerySchema.parse(req.query);
    const snapshot = await getTemplateForAnalytics(templateId);
    if (!snapshot) {
      res.status(404).json({ error: "找不到对应的评分标准或批改批次" });
      return;
    }

    const { model, html, suggestedFileName } = await generateStudentDiagnosisReport(snapshot.template, {
      recordId: query.recordId,
      institutionName: query.institutionName,
      className: query.className,
      examTitle: query.examTitle,
      teacherNote: query.teacherNote
    });

    if (query.recordId && model.sheets.length === 0) {
      res.status(404).json({ error: "找不到指定学生的有效批改记录" });
      return;
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Hengzhun-Suggested-Filename", encodeURIComponent(suggestedFileName));
    if (shouldForceDownload(query.download)) {
      res.setHeader("Content-Disposition", buildDownloadContentDisposition(suggestedFileName));
    }
    res.send(html);
  }));

  app.get("/api/templates/:id/reports/class-misconception-deck", asyncRoute(async (req, res) => {
    const templateId = templateIdParamSchema.parse(req.params.id);
    const query = classDeckQuerySchema.parse(req.query);
    const snapshot = await getTemplateForAnalytics(templateId);
    if (!snapshot) {
      res.status(404).json({ error: "找不到对应的评分标准或批改批次" });
      return;
    }

    const rawBatchParam = query.batchIds ?? query.batchId;
    const selectedBatchIds = rawBatchParam
      ? rawBatchParam.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;
    const [l2Briefing, customBatchNames] = await Promise.all([
      readCachedL2Briefing(templateId).catch(() => null),
      readBatchCustomNames(templateId).catch(() => ({}))
    ]);
    const { html, suggestedFileName } = await generateClassMisconceptionDeck(snapshot.template, {
      institutionName: query.institutionName,
      className: query.className,
      deckTitle: query.deckTitle,
      maxFocusSlides: query.maxFocusSlides,
      batchIds: selectedBatchIds,
      customBatchNames,
      l2Briefing
    });

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Hengzhun-Suggested-Filename", encodeURIComponent(suggestedFileName));
    if (shouldForceDownload(query.download)) {
      res.setHeader("Content-Disposition", buildDownloadContentDisposition(suggestedFileName));
    }
    res.send(html);
  }));
}
