import {
  assertExternalWebGradingAllowed,
  isExternalWebGradingDisabled,
  type ResolvedProductMode
} from "../shared/productMode.js";
import type { AnswerSourceContext } from "../shared/types.js";

const THIRD_PARTY_WEB_ADAPTER_IDS = new Set([
  "zhixue-grading",
  "ruiya-grading",
  "mock-grading",
  "generic-data-attributes"
]);

export function isThirdPartyWebPipelineSource(
  sourceContext?: Pick<AnswerSourceContext, "sourceType" | "adapterId"> | null
): boolean {
  if (!sourceContext) {
    // `/api/pipeline/grade` without explicit local sourceContext originates from legacy web-adapter DOM extraction.
    return true;
  }
  if (sourceContext.sourceType === "web_adapter") return true;
  const adapterId = sourceContext.adapterId?.trim().toLowerCase();
  if (adapterId && THIRD_PARTY_WEB_ADAPTER_IDS.has(adapterId)) return true;
  return false;
}

export function guardServerSiteSubmission(resolvedMode: ResolvedProductMode): void {
  assertExternalWebGradingAllowed(
    resolvedMode,
    "server:site-submission",
    "第三方网阅平台自动写分回执写入"
  );
}

export function guardServerPipelineGrade(
  resolvedMode: ResolvedProductMode,
  sourceContext?: Pick<AnswerSourceContext, "sourceType" | "adapterId"> | null
): void {
  if (!isExternalWebGradingDisabled(resolvedMode)) return;
  if (isThirdPartyWebPipelineSource(sourceContext)) {
    assertExternalWebGradingAllowed(
      resolvedMode,
      "server:pipeline-grade:web_adapter",
      "第三方网阅页面提取自动批改链路"
    );
  }
}
