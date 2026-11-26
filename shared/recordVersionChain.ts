import type { AnswerSourceContext, GradingResult, HumanReviewRecord } from "./types.js";

/**
 * Minimal structural contract shared by frontend (`GradingHistoryRecord`) and
 * backend (`AnalyticsTemplateRecordSnapshot`) grading records for version-chain
 * superseding, duplicate collapsing, and effective total-score resolution.
 */
export interface VersionChainRecordLike {
  id: string;
  createdAt?: string;
  answerImageSha256?: string;
  sourceContext?: Pick<AnswerSourceContext, "isSimulated" | "pageKey">;
  humanReview?: Pick<HumanReviewRecord, "status" | "suggestedScore">;
  result: {
    id: string;
    score: number;
    status: GradingResult["status"];
    previousResultId?: string;
    duplicateOfResultId?: string;
  };
}

/**
 * 判断该条记录是否已由教师人工确认在阅卷站点完成原生改分，且携带合法有限分值。
 * 注意：`suggested_change`（仅本机建议改分、尚未回写确认）绝不覆写生效总分。
 */
export function hasConfirmedManualScoreOverride(
  record: Pick<VersionChainRecordLike, "humanReview">
): boolean {
  return (
    record.humanReview?.status === "manual_site_edit_confirmed"
    && typeof record.humanReview.suggestedScore === "number"
    && Number.isFinite(record.humanReview.suggestedScore)
  );
}

/**
 * 解析一条历史批改记录的唯一生效总分：
 * 仅当 `humanReview.status === "manual_site_edit_confirmed"` 且 `suggestedScore` 为有限数字时采用人工改分值，
 * 否则回落到后端计分权威给出的 `record.result.score`。
 */
export function resolveEffectiveTotalScore(
  record: Pick<VersionChainRecordLike, "result" | "humanReview">
): number {
  if (hasConfirmedManualScoreOverride(record)) {
    return record.humanReview!.suggestedScore!;
  }
  return record.result.score;
}

/**
 * 沿 `previousResultId` 版本链收集已被**非失败新版记录**取代的所有历史前驱 `record.id`。
 *
 * 关键不变量：
 * 1. `v1(completed) <- v2(failed)`：失败重评绝不作废 `v1`，保留 `v1` 有效；
 * 2. `v1(completed) <- v2(failed) <- v3(completed)`：由非失败的 `v3` 向上追溯整条链，同时作废 `v2` 与 `v1`；
 * 3. 对异常环状引用使用 `visited` 防死循环。
 */
export function collectSupersededRecordIds<T extends VersionChainRecordLike>(
  records: readonly T[]
): Set<string> {
  const byResultId = new Map<string, T[]>();
  for (const record of records) {
    const resId = record.result.id;
    let list = byResultId.get(resId);
    if (!list) {
      list = [];
      byResultId.set(resId, list);
    }
    list.push(record);
  }

  const supersededRecordIds = new Set<string>();
  for (const record of records) {
    if (record.result.status === "failed") continue;
    const firstPrev = record.result.previousResultId?.trim();
    if (!firstPrev) continue;

    const visitedResultIds = new Set<string>([record.result.id]);
    const stack: string[] = [firstPrev];

    while (stack.length > 0) {
      const targetResultId = stack.pop()!;
      if (!targetResultId || visitedResultIds.has(targetResultId)) continue;
      visitedResultIds.add(targetResultId);

      const predecessors = byResultId.get(targetResultId);
      if (!predecessors) continue;
      for (const pred of predecessors) {
        supersededRecordIds.add(pred.id);
        const nextPrev = pred.result.previousResultId?.trim();
        if (nextPrev && !visitedResultIds.has(nextPrev)) {
          stack.push(nextPrev);
        }
      }
    }
  }

  return supersededRecordIds;
}

function resolveDuplicateRootResultId(
  resultId: string,
  dupTargetByResultId: ReadonlyMap<string, string>
): string {
  let cursor = resultId;
  const visited = new Set<string>([cursor]);
  while (true) {
    const parent = dupTargetByResultId.get(cursor);
    if (!parent || visited.has(parent)) break;
    visited.add(parent);
    cursor = parent;
  }
  return cursor;
}

function collectIdentityKeys(
  record: VersionChainRecordLike,
  dupTargetByResultId: ReadonlyMap<string, string>,
  referencedDupRoots: ReadonlySet<string>
): string[] {
  const keys: string[] = [];

  const sha = record.answerImageSha256?.trim();
  if (sha) {
    keys.push(`sha256:${sha}`);
  }

  if (!record.sourceContext?.isSimulated) {
    const pageKey = record.sourceContext?.pageKey?.trim();
    if (pageKey && !/^sim[-_:]/i.test(pageKey) && !/simulated/i.test(pageKey)) {
      keys.push(`page:${pageKey}`);
    }
  }

  const dupRoot = resolveDuplicateRootResultId(record.result.id, dupTargetByResultId);
  if (dupRoot !== record.result.id || referencedDupRoots.has(dupRoot)) {
    keys.push(`dup:${dupRoot}`);
  }

  return keys;
}

export interface EffectiveRecordSelection<T extends VersionChainRecordLike> {
  /** 按创建时间升序排列的最终有效参评记录（不含旧版、重复卷与失败记录）。 */
  effectiveRecords: T[];
  /** 因 `previousResultId` 版本链被非失败新版取代的旧版 `record.id`。 */
  supersededRecordIds: Set<string>;
  /** 因同卷去重（`duplicateOfResultId` / `sha256` / 非模拟 `pageKey`）被较新有效卷折叠的旧记录 `record.id`。 */
  duplicateExcludedRecordIds: Set<string>;
  /** 未被新版取代且状态为 `failed` 的失败记录 `record.id`。 */
  failedRecordIds: Set<string>;
  /** 被新版或同卷去重替代的历史旧记录总数（不含独立失败记录）。 */
  supersededCount: number;
  /** 独立批改失败记录数（与 `supersededCount` 严格分离）。 */
  failedCount: number;
}

/**
 * 跨端唯一真源：从同一模板的批改记录中筛选有效参评卷。
 * 保证不变量：`effectiveRecords.length + supersededCount + failedCount === records.length`。
 */
export function selectEffectiveRecords<T extends VersionChainRecordLike>(
  records: readonly T[]
): EffectiveRecordSelection<T> {
  const supersededRecordIds = collectSupersededRecordIds(records);
  const failedRecordIds = new Set<string>();
  const duplicateExcludedRecordIds = new Set<string>();

  const candidates: Array<{ record: T; originalIndex: number }> = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    if (supersededRecordIds.has(rec.id)) continue;
    if (rec.result.status === "failed") {
      failedRecordIds.add(rec.id);
      continue;
    }
    candidates.push({ record: rec, originalIndex: i });
  }

  // 构建 duplicateOfResultId 映射（基于全量记录，确保链式重复可追溯到同一根 resultId）
  const dupTargetByResultId = new Map<string, string>();
  for (const rec of records) {
    const dupTarget = rec.result.duplicateOfResultId?.trim();
    if (dupTarget && dupTarget !== rec.result.id) {
      dupTargetByResultId.set(rec.result.id, dupTarget);
    }
  }
  const referencedDupRoots = new Set<string>();
  for (const { record } of candidates) {
    if (dupTargetByResultId.has(record.result.id)) {
      referencedDupRoots.add(resolveDuplicateRootResultId(record.result.id, dupTargetByResultId));
    }
  }

  // 按时间升序稳定排序；从新到旧保留同一原卷的最新一次有效批改
  const chronological = [...candidates].sort((a, b) => {
    const cmp = (a.record.createdAt ?? "").localeCompare(b.record.createdAt ?? "");
    return cmp !== 0 ? cmp : a.originalIndex - b.originalIndex;
  });

  const seenKeys = new Set<string>();
  const keptDesc: T[] = [];
  for (let idx = chronological.length - 1; idx >= 0; idx -= 1) {
    const rec = chronological[idx]!.record;
    const identityKeys = collectIdentityKeys(rec, dupTargetByResultId, referencedDupRoots);
    if (identityKeys.some((key) => seenKeys.has(key))) {
      duplicateExcludedRecordIds.add(rec.id);
      continue;
    }
    for (const key of identityKeys) {
      seenKeys.add(key);
    }
    keptDesc.push(rec);
  }

  const effectiveRecords = keptDesc.reverse();
  const supersededCount = supersededRecordIds.size + duplicateExcludedRecordIds.size;
  const failedCount = failedRecordIds.size;

  return {
    effectiveRecords,
    supersededRecordIds,
    duplicateExcludedRecordIds,
    failedRecordIds,
    supersededCount,
    failedCount
  };
}
