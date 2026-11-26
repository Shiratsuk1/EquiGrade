import { describe, expect, it } from "vitest";
import type { PipelineEvent } from "./electron.js";
import type { SystemLogEntry } from "./types.js";
import {
  cleanPipelineError,
  getCriticalNotificationDetails,
  isConciseLogEntry,
  isConcisePipelineEvent,
  pipelineEventLabel,
  pipelineEventTone
} from "./pipelineEvents.js";

describe("pipelineEvents", () => {
  describe("cleanPipelineError", () => {
    it("strips remote IPC error prefixes and whitespace", () => {
      expect(cleanPipelineError("Error invoking remote method 'controlPipeline': Error: 批改已停止")).toBe("批改已停止");
      expect(cleanPipelineError("Error: 未找到题目标题")).toBe("未找到题目标题");
      expect(cleanPipelineError("普通网络连接超时")).toBe("普通网络连接超时");
      expect(cleanPipelineError(undefined)).toBe("");
    });
  });

  describe("pipelineEventTone", () => {
    it("classifies error events as error", () => {
      expect(pipelineEventTone({ type: "plugin_preflight_failed" })).toBe("error");
      expect(pipelineEventTone({ type: "page_failed" })).toBe("error");
      expect(pipelineEventTone({ type: "pipeline_question_mismatch_rejected" })).toBe("error");
      expect(pipelineEventTone({ type: "pipeline_paused_commit_uncertain" })).toBe("error");
      expect(pipelineEventTone({ type: "host_window_load_failed" })).toBe("error");
    });

    it("classifies warning and retry events as warning", () => {
      expect(pipelineEventTone({ type: "page_review_flagged" })).toBe("warning");
      expect(pipelineEventTone({ type: "page_marked_excellent" })).toBe("warning");
      expect(pipelineEventTone({ type: "page_retry" })).toBe("warning");
      expect(pipelineEventTone({ type: "pipeline_paused" })).toBe("warning");
      expect(pipelineEventTone({ type: "pipeline_stopped" })).toBe("warning");
    });

    it("classifies completion events and calibration pause as success", () => {
      expect(pipelineEventTone({ type: "page_completed" })).toBe("success");
      expect(pipelineEventTone({ type: "pipeline_completed" })).toBe("success");
      expect(pipelineEventTone({ type: "pipeline_calibration_paused" })).toBe("success");
    });

    it("classifies ongoing process events as active", () => {
      expect(pipelineEventTone({ type: "image_extracted" })).toBe("active");
      expect(pipelineEventTone({ type: "grading_completed" })).toBe("active");
      expect(pipelineEventTone({ type: "score_writing" })).toBe("active");
    });
  });

  describe("pipelineEventLabel", () => {
    it("formats grading_completed with detailed summary and subquestion scores", () => {
      const event: PipelineEvent = {
        type: "grading_completed",
        score: 4,
        maxScore: 6,
        summary: "得分 4/6分 ((1):「C」✓ [2/2分]，(2):「2.4」✓ [2/2分]，(3):「A」✗ [0/2分])"
      };
      expect(pipelineEventLabel(event)).toBe("智能批改结果：得分 4/6分 ((1):「C」✓ [2/2分]，(2):「2.4」✓ [2/2分]，(3):「A」✗ [0/2分])");
    });

    it("formats score_writing with local recomputed score and segment scores", () => {
      const event: PipelineEvent = {
        type: "score_writing",
        score: 4,
        maxScore: 6,
        segments: [
          { id: "1", title: "(1)", score: 2, maxScore: 2, points: [] },
          { id: "2", title: "(2)", score: 2, maxScore: 2, points: [] },
          { id: "3", title: "(3)", score: 0, maxScore: 2, points: [] }
        ]
      };
      expect(pipelineEventLabel(event)).toBe("本地计分确认 4 / 6 分 ((1) 2/2分，(2) 2/2分，(3) 0/2分)，写入网页评分框");
    });

    it("formats page_completed with subquestion breakdown, verification result and review flag note", () => {
      const event: PipelineEvent = {
        type: "page_completed",
        score: 3,
        maxScore: 4,
        requiresReview: true,
        verified: true,
        segments: [
          { id: "1", title: "(1)", score: 2, maxScore: 2, points: [] },
          { id: "2", title: "(2)", score: 1, maxScore: 2, points: [] }
        ]
      };
      expect(pipelineEventLabel(event)).toBe("已提交 3 / 4 分 ((1) 2/2分，(2) 1/2分) · 回读核验一致（已标记复核）");
    });

    it("formats pipeline_calibration_paused with completed sample count and clear teacher guidance", () => {
      expect(pipelineEventLabel({
        type: "pipeline_calibration_paused",
        completedCount: 5,
        pauseAfterCount: 5
      })).toBe("试评定标已完成：已完成前 5 份试评样本批改并自动暂停，可核对校准评分标准后点击继续完成剩余全部答卷");
    });

    it("formats commit-uncertain, pipeline_stopped, and host_window_load_failed labels", () => {
      expect(pipelineEventLabel({
        type: "pipeline_paused_commit_uncertain",
        reason: "提交超时"
      })).toBe("已暂停（提交状态待核对）：提交超时");
      expect(pipelineEventLabel({ type: "pipeline_stopped" })).toBe("流水线已停止");
      expect(pipelineEventLabel({
        type: "host_window_load_failed",
        reason: "ERR_CONNECTION_REFUSED"
      })).toBe("工作台窗口加载失败：ERR_CONNECTION_REFUSED");
    });
  });

  describe("isConcisePipelineEvent - concise lifecycle & noise filtering", () => {
    it("preserves key milestones (extract -> grade result -> submit with verification) and excludes redundant score_writing", () => {
      const questionLifecycle: PipelineEvent[] = [
        { type: "image_extracted", pageKey: "page-1" },
        { type: "grading_completed", score: 4, maxScore: 4, summary: "得分 4/4分" },
        { type: "score_writing", score: 4, maxScore: 4 },
        { type: "page_completed", score: 4, maxScore: 4 }
      ];

      const retained = questionLifecycle.filter(isConcisePipelineEvent);
      expect(retained).toHaveLength(3);
      expect(retained.map((e) => e.type)).toEqual([
        "image_extracted",
        "grading_completed",
        "page_completed"
      ]);
    });

    it("filters out noisy micro-phase steps and heartbeat preflight successes", () => {
      expect(isConcisePipelineEvent({ type: "pipeline_phase", phase: "extracting" })).toBe(false);
      expect(isConcisePipelineEvent({ type: "plugin_preflight_completed" })).toBe(false);
      expect(isConcisePipelineEvent({ type: "pipeline_template_bound" })).toBe(false);
      expect(isConcisePipelineEvent({ type: "pipeline_template_restored" })).toBe(false);
    });

    it("unconditionally preserves errors, warnings, retries, and review signals", () => {
      expect(isConcisePipelineEvent({ type: "plugin_preflight_failed", reason: "控件未找到" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "page_failed", reason: "写分超时" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "page_retry", attempt: 1, maxAttempts: 3 })).toBe(true);
      expect(isConcisePipelineEvent({ type: "page_review_flagged", score: 2, maxScore: 4 })).toBe(true);
      expect(isConcisePipelineEvent({ type: "page_marked_excellent" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "pipeline_paused" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "pipeline_paused_commit_uncertain", reason: "状态不明" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "pipeline_stopped" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "host_window_load_failed", reason: "加载失败" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "pipeline_calibration_paused", completedCount: 5 })).toBe(true);
      expect(isConcisePipelineEvent({ type: "pipeline_started" })).toBe(true);
      expect(isConcisePipelineEvent({ type: "pipeline_completed" })).toBe(true);
    });
  });

  describe("isConciseLogEntry", () => {
    it("retains any entry with error/warning level or failed status", () => {
      const errorEntry: SystemLogEntry = {
        id: "log-1",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "error",
        status: "failed",
        scope: "model",
        step: "call:completion",
        message: "API Key 无效"
      };
      expect(isConciseLogEntry(errorEntry)).toBe(true);

      const warningEntry: SystemLogEntry = {
        id: "log-2",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "warning",
        status: "completed",
        scope: "system",
        step: "network_jitter",
        message: "检测到网络轻微波动"
      };
      expect(isConciseLogEntry(warningEntry)).toBe(true);

      const discrepancyProgressEntry: SystemLogEntry = {
        id: "log-2b",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "warning",
        status: "progress",
        scope: "grading",
        step: "small_question_discrepancy_detected",
        message: "(3)初检出现分歧或疑点，正在调起思考预算拉满的深度终审模型(同时传入切片与全景)"
      };
      expect(isConciseLogEntry(discrepancyProgressEntry)).toBe(false);
    });

    it("delegates pipeline:* entries to isConcisePipelineEvent", () => {
      const milestoneEntry: SystemLogEntry = {
        id: "log-3",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "info",
        status: "progress",
        scope: "system",
        step: "pipeline:grading_completed",
        message: "智能批改完成",
        details: { type: "grading_completed", score: 4, maxScore: 4 }
      };
      expect(isConciseLogEntry(milestoneEntry)).toBe(true);

      const noiseEntry: SystemLogEntry = {
        id: "log-4",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "info",
        status: "progress",
        scope: "system",
        step: "pipeline:plugin_preflight_completed",
        message: "站点控件检查通过",
        details: { type: "plugin_preflight_completed" }
      };
      expect(isConciseLogEntry(noiseEntry)).toBe(false);
    });

    it("hides normal internal model calls and scoring logs", () => {
      const normalModelCall: SystemLogEntry = {
        id: "log-5",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "info",
        status: "completed",
        scope: "model",
        step: "call:model_call",
        message: "POST /chat/completions 200 OK"
      };
      expect(isConciseLogEntry(normalModelCall)).toBe(false);

      const internalScoring: SystemLogEntry = {
        id: "log-6",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "info",
        status: "progress",
        scope: "scoring",
        step: "subquestion_score",
        message: "(1)：2/2分"
      };
      expect(isConciseLogEntry(internalScoring)).toBe(false);
    });

    it("retains template save/update entries and hides server grading completions/replays from concise mode", () => {
      const templateSaved: SystemLogEntry = {
        id: "log-7",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "info",
        status: "completed",
        scope: "storage",
        step: "template_saved",
        message: "评分标准已保存"
      };
      expect(isConciseLogEntry(templateSaved)).toBe(true);

      const serverGradingCompleted: SystemLogEntry = {
        id: "log-8",
        operationId: "op-1",
        timestamp: new Date().toISOString(),
        level: "info",
        status: "completed",
        scope: "grading",
        step: "grading_completed",
        message: "网页答卷 zhixue:69220964 批改完成：6/6分 ((1)「C」 [2/2分]，(2)「2.4」 [2/2分]，(3)「B」 [2/2分])"
      };
      expect(isConciseLogEntry(serverGradingCompleted)).toBe(false);
    });
  });

  describe("getCriticalNotificationDetails - key alerts & notification filters", () => {
    it("extracts details for review flagged answers", () => {
      const details = getCriticalNotificationDetails({
        type: "page_review_flagged",
        score: 3,
        maxScore: 6,
        reviewCount: 2
      });
      expect(details).not.toBeNull();
      expect(details?.title).toContain("存疑复核");
      expect(details?.body).toContain("3/6 分");
      expect(details?.body).toContain("2 项疑点");
    });

    it("extracts details for safety pause events", () => {
      const paused = getCriticalNotificationDetails({
        type: "pipeline_paused",
        reason: "连续写分失败超过阈值"
      });
      expect(paused).not.toBeNull();
      expect(paused?.title).toContain("流水线已安全暂停");
      expect(paused?.body).toContain("连续写分失败超过阈值");

      const stalePaused = getCriticalNotificationDetails({
        type: "pipeline_paused_stale_answer"
      });
      expect(stalePaused).not.toBeNull();
      expect(stalePaused?.title).toContain("流水线已安全暂停");

      const commitUncertain = getCriticalNotificationDetails({
        type: "pipeline_paused_commit_uncertain",
        reason: "已点击提交但未收到回读确认"
      });
      expect(commitUncertain).not.toBeNull();
      expect(commitUncertain?.title).toContain("提交状态待人工核对");
      expect(commitUncertain?.body).toContain("已点击提交但未收到回读确认");
      expect(commitUncertain?.eventType).toBe("pipeline_paused_commit_uncertain");
    });

    it("extracts details for pipeline failure and rejection events", () => {
      const failed = getCriticalNotificationDetails({
        type: "page_failed",
        reason: "网络超时"
      });
      expect(failed).not.toBeNull();
      expect(failed?.title).toContain("异常阻断");
      expect(failed?.body).toContain("网络超时");

      const hostLoadFailed = getCriticalNotificationDetails({
        type: "host_window_load_failed",
        reason: "本地端口不可达"
      });
      expect(hostLoadFailed).not.toBeNull();
      expect(hostLoadFailed?.title).toContain("异常阻断");
      expect(hostLoadFailed?.body).toContain("本地端口不可达");
    });

    it("extracts details for batch completion and calibration sample completion", () => {
      const completed = getCriticalNotificationDetails({
        type: "pipeline_completed"
      });
      expect(completed).not.toBeNull();
      expect(completed?.title).toContain("批次阅卷完成");

      const calibrated = getCriticalNotificationDetails({
        type: "pipeline_calibration_paused",
        completedCount: 5,
        pauseAfterCount: 5
      });
      expect(calibrated).not.toBeNull();
      expect(calibrated?.title).toContain("试评样本批改完成");
      expect(calibrated?.body).toContain("前 5 份试评样本");
      expect(calibrated?.body).toContain("点击继续完成剩余全部答卷");
    });

    it("returns null for normal automated progression events to prevent spam", () => {
      expect(getCriticalNotificationDetails({ type: "image_extracted" })).toBeNull();
      expect(getCriticalNotificationDetails({ type: "grading_completed", score: 6, maxScore: 6 })).toBeNull();
      expect(getCriticalNotificationDetails({ type: "score_writing", score: 6, maxScore: 6 })).toBeNull();
      expect(getCriticalNotificationDetails({ type: "page_completed", score: 6, maxScore: 6 })).toBeNull();
      expect(getCriticalNotificationDetails({ type: "pipeline_started" })).toBeNull();
    });
  });
});
