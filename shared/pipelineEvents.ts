import type { PipelineEvent } from "./electron.js";
import type { SystemLogEntry } from "./types.js";

/**
 * 流水线事件的共享文案与风险色调映射。
 * 事件类型由 electron/plugins/runtime.ts 产生，桌面端在此统一消费；
 * 新增事件类型时只需在此表补充，避免产生端/文案端多处散落。
 */

export type PipelineEventTone = "error" | "warning" | "success" | "active";

/** 清理 IPC 错误前缀（"Error invoking remote method ..." / "Error: "），得到可读原因。 */
export function cleanPipelineError(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();
}

const errorEvents = new Set([
  "pipeline_start_rejected",
  "pipeline_question_mismatch_rejected",
  "pipeline_paused_commit_uncertain",
  "page_failed",
  "plugin_preflight_failed",
  "browser_load_failed",
  "host_window_load_failed"
]);

const warningEvents = new Set([
  "page_skipped",
  "page_retry",
  "page_review_flagged",
  "page_marked_excellent",
  "pipeline_paused",
  "pipeline_paused_stale_answer",
  "pipeline_question_mismatch_stopped",
  "pipeline_stopped",
  "pipeline_force_stopped",
  "pipeline_skip_rejected"
]);

const successEvents = new Set([
  "page_completed",
  "pipeline_completed",
  "pipeline_completed_after_skip",
  "pipeline_calibration_paused"
]);

/** 流水线事件的风险色调：错误 / 警告 / 成功 / 进行中。 */
export function pipelineEventTone(event: PipelineEvent): PipelineEventTone {
  const type = event.type ?? "";
  if (errorEvents.has(type)) return "error";
  if (warningEvents.has(type)) return "warning";
  if (successEvents.has(type)) return "success";
  return "active";
}

/** 事件的中文展示文案；未收录的事件显示 message 或原始类型。 */
export function pipelineEventLabel(event: PipelineEvent): string {
  const reason = cleanPipelineError(event.reason);
  switch (event.type) {
    case "pipeline_started": return "流水线已启动";
    case "pipeline_template_bound": return "评分标准已绑定到当前任务";
    case "pipeline_template_restored": return "已恢复当前评分标准绑定";
    case "plugin_preflight_completed": return "站点控件检查通过";
    case "plugin_preflight_failed": return "站点控件检查失败";
    case "image_extracted": return `已提取答卷 ${event.sourcePageKey || event.pageKey || "当前页"}`;
    case "page_review_flagged": return `已标记复核，继续写分 ${event.score ?? "--"} / ${event.maxScore ?? "--"} 分（${event.reviewCount ?? "?"} 项）`;
    case "page_marked_excellent": return "已在卷面勾选“优”控件作为存疑标记，方便人工回评";
    case "page_completed": {
      const segmentSummary = event.segments?.length
        ? ` (${event.segments.map((s) => `(${s.id}) ${s.score}/${s.maxScore}分`).join("，")})`
        : "";
      const verificationText = event.verified === false ? "回读核验未确认" : "回读核验一致";
      return `已提交 ${event.score ?? "--"} / ${event.maxScore ?? "--"} 分${segmentSummary} · ${verificationText}${event.requiresReview ? "（已标记复核）" : ""}`;
    }
    case "grading_completed": return event.summary ? `智能批改结果：${event.summary}` : `智能批改完成，初判得分 ${event.score ?? "--"} / ${event.maxScore ?? "--"} 分`;
    case "score_writing": {
      const segmentSummary = event.segments?.length
        ? ` (${event.segments.map((s) => `(${s.id}) ${s.score}/${s.maxScore}分`).join("，")})`
        : "";
      return `本地计分确认 ${event.score ?? "--"} / ${event.maxScore ?? "--"} 分${segmentSummary}，写入网页评分框`;
    }
    case "pipeline_start_rejected": return `启动失败：${reason || "尚未选择批改任务"}`;
    case "pipeline_question_mismatch_rejected": return `启动被阻断：${reason || "网页题目与评分标准不一致"}`;
    case "pipeline_question_mismatch_stopped": return `已安全暂停：${reason || "检测到网页题目切换，与当前评分标准不一致"}`;
    case "page_failed": return `处理失败：${reason || "未知异常"}`;
    case "page_retry": return `自动重试 ${event.attempt ?? "?"}/${event.maxAttempts ?? "?"}：${reason || "正在重试当前答卷"}`;
    case "page_skipped": return `已跳过：${reason || "当前答卷"}`;
    case "pipeline_paused": return `已暂停：${reason || "等待人工处理"}`;
    case "pipeline_calibration_paused": {
      const completedCount = typeof event.completedCount === "number" && event.completedCount > 0
        ? event.completedCount
        : typeof event.pauseAfterCount === "number" && event.pauseAfterCount > 0
          ? event.pauseAfterCount
          : undefined;
      return completedCount !== undefined
        ? `试评定标已完成：已完成前 ${completedCount} 份试评样本批改并自动暂停，可核对校准评分标准后点击继续完成剩余全部答卷`
        : (reason || "试评定标已完成：已完成试评样本批改并自动暂停，可核对校准评分标准后点击继续完成剩余全部答卷");
    }
    case "pipeline_paused_stale_answer": return "已暂停：检测到答卷在模型批改期间发生切换";
    case "pipeline_paused_commit_uncertain": return `已暂停（提交状态待核对）：${reason || "网页写分或提交确认未完成，请立即人工核对当前答卷"}`;
    case "pipeline_stopped": return "流水线已停止";
    case "pipeline_force_stopped": return "流水线已被用户强制停止";
    case "pipeline_completed": return "当前批次已完成";
    case "pipeline_completed_after_skip": return "跳过异常答卷后批次完成";
    case "browser_load_failed": return `网页加载失败：${reason || "未知异常"}`;
    case "host_window_load_failed": return `工作台窗口加载失败：${reason || "未知异常"}`;
    case "pipeline_skip_rejected": return `跳过被拒绝：${reason || "当前页面不支持跳过"}`;
    default: return String(event.message || event.type || "流水线事件");
  }
}

/**
 * 简洁版运行日志过滤器：
 * 正常情况下一份小题（或大题）的全生命周期严格控制在核心关键消息：
 * 1. image_extracted (提取答卷)
 * 2. grading_completed (作答识别、各小题得分与判定结论)
 * 3. page_completed (提交成功、各小题最终得分与回读核验一致)
 * 
 * 异常、报错与存疑事件（无条件透出展示）：
 * - 错误级别：plugin_preflight_failed, page_failed, pipeline_question_mismatch_rejected, browser_load_failed 等
 * - 警告/存疑级别：page_review_flagged, page_marked_excellent, pipeline_paused*, page_skipped 等
 * - 批次生命周期：pipeline_started, pipeline_completed
 * 
 * 过滤掉琐碎的高频微观阶段转换（pipeline_phase）、中间写入探针（score_writing）与成功的周期性预检心跳。
 */
export function isConcisePipelineEvent(event: PipelineEvent): boolean {
  const type = event.type ?? "";
  if (errorEvents.has(type) || warningEvents.has(type) || successEvents.has(type)) return true;
  if (type === "image_extracted" || type === "grading_completed" || type === "pipeline_started") return true;
  return false;
}

export interface CriticalNotificationDetails {
  title: string;
  body: string;
  eventType: string;
}

/**
 * 关键信息通知过滤器：
 * 仅在需要人工介入（存疑复核）、出现异常/阻断暂停、或整批阅卷完成时触发 Windows 桌面通知与专属提示音，
 * 避免对正常的批量全自动批改过程造成持续弹窗与声音轰炸。
 */
export function getCriticalNotificationDetails(event: PipelineEvent): CriticalNotificationDetails | null {
  const reason = cleanPipelineError(event.reason);
  switch (event.type) {
    case "page_review_flagged": {
      const scoreText = event.score != null && event.maxScore != null ? `（${event.score}/${event.maxScore} 分）` : "";
      const countText = event.reviewCount ? `，共 ${event.reviewCount} 项疑点` : "";
      return {
        title: "衡准 · 存疑复核标记",
        body: `答卷已标记复核${scoreText}${countText}，流水线继续进行，请留存人工审计。`,
        eventType: event.type
      };
    }
    case "pipeline_paused_commit_uncertain":
      return {
        title: "衡准 · 提交状态待人工核对",
        body: reason
          ? `流水线已立即暂停，请立即人工核对当前答卷分数是否已正确提交：${reason}`
          : "网页写分或提交确认状态不明确，流水线已立即暂停，请立即人工核对当前答卷。",
        eventType: event.type
      };
    case "pipeline_paused":
    case "pipeline_paused_stale_answer":
    case "pipeline_question_mismatch_stopped":
    case "pipeline_force_stopped":
      return {
        title: "衡准 · 流水线已安全暂停",
        body: reason ? `流水线已暂停：${reason}` : "检测到需人工核对的情况，流水线已安全暂停等待处理。",
        eventType: event.type
      };
    case "page_failed":
    case "plugin_preflight_failed":
    case "pipeline_start_rejected":
    case "pipeline_question_mismatch_rejected":
    case "browser_load_failed":
    case "host_window_load_failed":
      return {
        title: "衡准 · 异常阻断提醒",
        body: reason ? `发生异常：${reason}` : "批改流水线遇到阻断异常，已停止自动处理。",
        eventType: event.type
      };
    case "pipeline_completed":
    case "pipeline_completed_after_skip":
      return {
        title: "衡准 · 批次阅卷完成",
        body: "目标任务批次答卷已全部处理完毕，已提交保存。",
        eventType: event.type
      };
    case "pipeline_calibration_paused": {
      const completedCount = typeof event.completedCount === "number" && event.completedCount > 0
        ? event.completedCount
        : typeof event.pauseAfterCount === "number" && event.pauseAfterCount > 0
          ? event.pauseAfterCount
          : undefined;
      return {
        title: "衡准 · 试评样本批改完成",
        body: completedCount !== undefined
          ? `已完成前 ${completedCount} 份试评样本批改并自动暂停，可核对校准评分标准后点击继续完成剩余全部答卷。`
          : (reason || "已完成试评样本批改并自动暂停，可核对校准评分标准后点击继续完成剩余全部答卷。"),
        eventType: event.type
      };
    }
    default:
      return null;
  }
}


/**
 * 简洁版系统日志过滤器（用于运行日志全量流筛选）：
 * 1. 严格过滤任何非流水线的中间过程/进行中探针（如内部调起终审、正在评分等，绝不流入简洁版）
 * 2. 真实错误与失败无条件透出
 * 3. 流水线核心事件严格按照简洁生命周期（提取答卷 -> 批改结论与小题得分 -> 提交与回读核验一致）把控
 * 4. 隐藏内部常规模型调用明细、逐点打分演算、服务端历史回放与独立批改记录
 */
export function isConciseLogEntry(entry: SystemLogEntry): boolean {
  // 过滤内部进行中探针（中间演算、调起终审模型等一律不流入简洁版）
  if (entry.status === "progress" || entry.status === "started") {
    if (!entry.step.startsWith("pipeline:")) {
      return false;
    }
  }

  // 错误与失败无条件展示
  if (entry.level === "error" || entry.status === "failed") {
    return true;
  }

  // 流水线事件：严格通过 isConcisePipelineEvent 门禁
  if (entry.step.startsWith("pipeline:")) {
    const event = (entry.details || {}) as PipelineEvent;
    return isConcisePipelineEvent(event);
  }

  // 评分标准关键管理变更保留
  if (entry.scope === "storage" && (entry.step === "template_saved" || entry.step === "template_updated")) {
    return true;
  }

  // 其它内部非流水线告警（如模型、评分内部演算提示）在简洁版中隐藏，放入详细版
  if (entry.level === "warning") {
    if (entry.scope === "grading" || entry.scope === "scoring" || entry.scope === "model") {
      return false;
    }
    return true;
  }

  return false;
}

