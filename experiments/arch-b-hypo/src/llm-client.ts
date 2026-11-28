import { readModelConfig } from "../../../server/configStore.ts";
import { callStructured } from "../../../server/modelClient.ts";
import type { ModelConfigInput, TeacherReasoningEffort } from "../../../shared/types.ts";

export interface ResolvedExperimentEndpoint {
  endpointId: string;
  endpointName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort?: TeacherReasoningEffort;
  baseModelConfig: ModelConfigInput;
}

export interface LlmCallResult<T> {
  data: T;
  rawText: string;
  durationMs: number;
  modelUsed: string;
  endpointName: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
  };
}

/**
 * Resolves verified HTTP endpoints using the project's native `readModelConfig()`.
 * Strictly follows data-auditor #7 findings:
 *  1. ep-abfe3408 (ECPA, gpt-6.2-sol) — ultra-clean JSON, ~2.85s
 *  2. ep-477c9489 (OpenCode Go, deepseek-v4.1-flash) — zero-cost, ~2.5s (do NOT disable thinking!)
 */
export async function resolveExperimentEndpoint(preferredEndpointIdOrName?: string): Promise<ResolvedExperimentEndpoint[]> {
  const cfg = await readModelConfig();
  if (!cfg) {
    throw new Error("Model config not found in .data/model-config.enc.json");
  }

  const custom = cfg.customEndpoints ?? [];
  const httpEndpoints: ResolvedExperimentEndpoint[] = [];

  for (const ep of custom) {
    const baseUrl = String(ep.baseUrl ?? "").trim().replace(/\/+$/, "");
    const apiKey = String(ep.apiKey ?? "").trim();
    const model = String(ep.defaultModel ?? "").trim();
    if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) continue;
    if (!apiKey || !model) continue;
    httpEndpoints.push({
      endpointId: String(ep.id ?? ""),
      endpointName: String(ep.name ?? ""),
      baseUrl,
      apiKey,
      model,
      reasoningEffort: "low",
      baseModelConfig: {
        ...cfg,
        name: String(ep.name ?? cfg.name),
        baseUrl,
        apiKey,
        visionModel: model,
        textModel: model,
        timeoutMs: 120_000,
        maxRetries: 1,
        maxOutputTokens: 16_384,
        maxConcurrency: 4
      }
    });
  }

  if (preferredEndpointIdOrName) {
    const q = preferredEndpointIdOrName.toLowerCase();
    const matched = httpEndpoints.filter(
      (e) =>
        e.endpointId.toLowerCase() === q
        || e.endpointName.toLowerCase().includes(q)
        || e.model.toLowerCase().includes(q)
    );
    if (matched.length > 0) return matched;
  }

  const rank = (e: ResolvedExperimentEndpoint): number => {
    if (e.endpointId === "ep-abfe3408") return 110;
    if (e.endpointId === "ep-477c9489") return 100;
    const n = `${e.endpointName} ${e.baseUrl} ${e.model}`.toLowerCase();
    if (n.includes("ecpa") || n.includes("18317")) return 95;
    if (n.includes("opencode") || n.includes("deepseek")) return 90;
    return 10;
  };

  return [...httpEndpoints]
    .filter((e) => rank(e) >= 50)
    .sort((a, b) => rank(b) - rank(a));
}

export async function callRealLlmJson<T>(params: {
  endpoint: ResolvedExperimentEndpoint;
  system: string;
  prompt: string;
  schemaName?: string;
  schema?: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  validate?: (parsed: unknown) => T;
}): Promise<LlmCallResult<T>> {
  const {
    endpoint,
    system,
    prompt,
    schemaName = "arch_b_structured_output",
    schema = { type: "object", additionalProperties: true },
    maxTokens = 12_000,
    timeoutMs = 120_000,
    validate
  } = params;

  const effCfg: ModelConfigInput = {
    ...endpoint.baseModelConfig,
    timeoutMs,
    maxOutputTokens: maxTokens,
    supportsJsonSchema: true,
    supportsJsonObject: false
  };

  const res = await callStructured<T>(effCfg, {
    model: endpoint.model,
    routeKey: "cohort_learning_analytics",
    system,
    prompt,
    schemaName,
    schema,
    validate,
    reasoningEffort: endpoint.reasoningEffort ?? "low"
  });

  return {
    data: res.data,
    rawText: res.raw,
    durationMs: res.durationMs,
    modelUsed: endpoint.model,
    endpointName: endpoint.endpointName,
    usage: {
      promptTokens: res.usage?.promptTokens ?? 0,
      completionTokens: res.usage?.completionTokens ?? 0
    }
  };
}
