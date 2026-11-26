import type {
  ModelConfigInput,
  ModelRouteConfig,
  ModelRouteEndpoint,
  ModelRouteKey,
  TeacherReasoningEffort
} from "../shared/types.js";
import { mergeModelRoutes } from "../shared/modelRouting.js";
import { resolveReviewModelConfig } from "./modelClient.js";

export interface ResolvedModelRoute {
  routeKey: ModelRouteKey;
  endpoint: ModelRouteEndpoint;
  customEndpointId?: string;
  model: string;
  reasoningEffort: TeacherReasoningEffort | undefined;
  systemPrompt: string | undefined;
  systemPromptMode: ModelRouteConfig["systemPromptMode"];
  config: ModelConfigInput;
}

function boundedNumber(value: number | undefined, fallback: number, minimum: number, maximum: number, integer = false): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const normalized = integer ? Math.floor(value) : value;
  return Math.min(maximum, Math.max(minimum, normalized));
}

export function resolveModelRoute(config: ModelConfigInput, routeKey: ModelRouteKey): ResolvedModelRoute {
  const mergedRoutes = mergeModelRoutes(config);
  const merged = mergedRoutes[routeKey];
  const explicitRouteModel = config.modelRoutes?.[routeKey]?.model?.trim() || "";
  const customEndpointId = merged?.customEndpointId?.trim() || undefined;
  let resolvedModel = merged?.model?.trim() || "";
  let baseConfig: ModelConfigInput;
  if (customEndpointId) {
    const ep = config.customEndpoints?.find((item) => item.id.trim() === customEndpointId);
    if (!ep || !ep.baseUrl.trim()) {
      throw new Error(`批改路由 ${routeKey} 绑定的扩展 API 渠道不存在，请在模型路由设置中重新选择`);
    }
    resolvedModel = explicitRouteModel || ep.defaultModel?.trim() || resolvedModel;
    if (!resolvedModel) {
      throw new Error(`批改链路 ${routeKey} 未配置模型`);
    }
    baseConfig = {
      ...config,
      name: ep.name.trim() || config.name,
      baseUrl: ep.baseUrl.trim().replace(/\/+$/, ""),
      apiKey: ep.apiKey?.trim() || undefined
    };
  } else {
    if (!merged || !resolvedModel) {
      throw new Error(`批改链路 ${routeKey} 未配置模型`);
    }
    baseConfig = merged.endpoint === "review" ? resolveReviewModelConfig(config, resolvedModel) : config;
  }
  const route = merged;
  const fallbackReasoning = !customEndpointId && route.endpoint === "review"
    ? config.reviewReasoningEffort
    : config.teacherReasoningEffort;
  const effectiveMaxRetries = route.maxRetries === undefined
    ? config.maxRetries
    : Math.min(config.maxRetries, boundedNumber(route.maxRetries, config.maxRetries, 0, 5, true));
  const effectiveConfig: ModelConfigInput = {
    ...baseConfig,
    timeoutMs: boundedNumber(route.timeoutMs, config.timeoutMs, 1_000, 300_000, true),
    maxRetries: effectiveMaxRetries,
    maxOutputTokens: boundedNumber(route.maxOutputTokens, config.maxOutputTokens, 256, 65_536, true)
  };
  return {
    routeKey,
    endpoint: route.endpoint,
    ...(customEndpointId ? { customEndpointId } : {}),
    model: resolvedModel,
    reasoningEffort: route.reasoningEffort ?? fallbackReasoning,
    systemPrompt: route.systemPrompt?.trim() || undefined,
    systemPromptMode: route.systemPromptMode,
    config: effectiveConfig
  };
}
