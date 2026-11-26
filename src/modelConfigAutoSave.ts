import {
  DEFAULT_TEACHER_REASONING_EFFORT,
  isAgyCliBaseUrl,
  normalizeTeacherReasoningEffort,
  type ModelConfigInput,
  type ModelRouteConfig,
  type ModelRouteKey,
  type NamedModelEndpointInput,
  type PublicNamedModelEndpoint
} from "../shared/types";
import { normalizeImportedBaseUrl } from "./credentialImportParser";

export type FormCustomEndpoint = NamedModelEndpointInput &
  Partial<Pick<PublicNamedModelEndpoint, "apiKeyMasked" | "hasApiKey">>;

export type PreparedModelConfigSave =
  | {
      ok: true;
      payload: ModelConfigInput;
      draftEndpointIds: string[];
    }
  | {
      ok: false;
      reason: string;
      focusPrimary?: boolean;
      focusEndpointId?: string;
    };

/**
 * Normalize an endpoint Base URL by stripping trailing API paths, adding a
 * default scheme, and appending `/v1` when the endpoint has no version path.
 */
export function normalizeModelUrlScheme(raw: string): string {
  const cleaned = normalizeImportedBaseUrl(raw);
  if (!cleaned || isAgyCliBaseUrl(cleaned)) return cleaned;

  let normalized = cleaned;
  if (!/^(?:https?):\/\//i.test(normalized)) {
    if (/^(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(normalized)) normalized = `http://${normalized}`;
    else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(normalized)) normalized = `https://${normalized}`;
  }

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return normalized;
    const hasVersionPath = parsed.pathname.split("/").some((segment) => /^v\d+(?:beta\d*)?$/i.test(segment));
    if (!hasVersionPath) parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/v1`;
    return parsed.toString().replace(/\/$/, hasVersionPath && parsed.pathname.endsWith("/") ? "/" : "");
  } catch {
    return normalized;
  }
}

/** Return true when `raw` normalizes to a valid HTTP, HTTPS, or agy-cli URL. */
export function isValidModelEndpointUrl(raw: string): boolean {
  const normalized = normalizeModelUrlScheme(raw);
  if (!normalized) return false;
  if (isAgyCliBaseUrl(normalized)) return true;
  try {
    const parsed = new URL(normalized);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * A newly added endpoint card that has no URL, key, or model yet is kept locally
 * as an unpersisted draft so editing other settings does not discard it.
 */
export function isBlankCustomEndpoint(ep: FormCustomEndpoint): boolean {
  return (
    !ep.baseUrl.trim() &&
    !ep.apiKey?.trim() &&
    !ep.defaultModel?.trim() &&
    !ep.hasApiKey
  );
}

function isIntegerInRange(value: number | undefined, min: number, max: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Validate and build the `PUT /api/model-config` payload for auto-saving.
 * Returns a gentle user-facing validation message while intermediate input is incomplete.
 */
export function prepareModelConfigSavePayload(form: ModelConfigInput): PreparedModelConfigSave {
  const name = form.name.trim();
  if (!name) {
    return {
      ok: false,
      reason: "请填写主凭据名称，填好后将自动保存",
      focusPrimary: true
    };
  }

  const baseUrl = normalizeModelUrlScheme(form.baseUrl);
  if (!isValidModelEndpointUrl(baseUrl)) {
    return {
      ok: false,
      reason: "主凭据接口 Base URL 待完善（须以 https://、http:// 或 agy-cli://local 开头）",
      focusPrimary: true
    };
  }

  const visionModel = form.visionModel.trim();
  const textModel = form.textModel.trim();
  if (!visionModel || !textModel) {
    return {
      ok: false,
      reason: "主凭据默认视觉模型与默认文本模型不能为空，填好后将自动保存",
      focusPrimary: true
    };
  }

  if (!isIntegerInRange(form.timeoutMs, 1_000, 300_000)) {
    return { ok: false, reason: "全局超时须为 1000 ~ 300000 毫秒之间的整数" };
  }
  if (!isIntegerInRange(form.maxRetries, 0, 5)) {
    return { ok: false, reason: "失败自动重试次数须为 0 ~ 5 之间的整数" };
  }
  if (!isIntegerInRange(form.maxConcurrency, 1, 20)) {
    return { ok: false, reason: "模型调用最大并发须为 1 ~ 20 之间的整数" };
  }
  if (!isIntegerInRange(form.maxOutputTokens, 256, 65_536)) {
    return { ok: false, reason: "全局最大输出 Token 须为 256 ~ 65536 之间的整数" };
  }
  const threshold = form.unreadableReviewThreshold;
  if (
    typeof threshold !== "number" ||
    !Number.isFinite(threshold) ||
    threshold < 0.5 ||
    threshold > 100 ||
    Math.abs(threshold * 2 - Math.round(threshold * 2)) > 1e-6
  ) {
    return { ok: false, reason: "人工复核分值阈值须为 0.5 ~ 100 之间、步长 0.5 的数值" };
  }

  const customEndpoints = (form.customEndpoints ?? []) as FormCustomEndpoint[];
  const draftEndpointIds: string[] = [];
  const validEndpoints: NamedModelEndpointInput[] = [];

  for (const ep of customEndpoints) {
    if (isBlankCustomEndpoint(ep)) {
      draftEndpointIds.push(ep.id);
      continue;
    }
    const epName = ep.name.trim();
    if (!epName) {
      return {
        ok: false,
        reason: "请为候选凭据填写名称，填好后将自动保存",
        focusEndpointId: ep.id
      };
    }
    const epUrl = normalizeModelUrlScheme(ep.baseUrl);
    if (!isValidModelEndpointUrl(epUrl)) {
      return {
        ok: false,
        reason: `「${epName}」的接口 Base URL 待完善（须以 https://、http:// 或 agy-cli://local 开头）`,
        focusEndpointId: ep.id
      };
    }
    const defaultModel = ep.defaultModel?.trim();
    const apiKey = ep.apiKey?.trim();
    validEndpoints.push({
      id: ep.id,
      name: epName,
      baseUrl: epUrl,
      ...(defaultModel ? { defaultModel } : {}),
      ...(apiKey ? { apiKey } : {})
    });
  }

  const validIdSet = new Set(validEndpoints.map((ep) => ep.id));
  const cleanedRoutes: Partial<Record<ModelRouteKey, ModelRouteConfig>> | undefined = form.modelRoutes
    ? { ...form.modelRoutes }
    : undefined;

  if (cleanedRoutes) {
    for (const [k, route] of Object.entries(cleanedRoutes) as Array<[ModelRouteKey, ModelRouteConfig | undefined]>) {
      if (!route) continue;
      if (route.timeoutMs !== undefined && !isIntegerInRange(route.timeoutMs, 1_000, 300_000)) {
        return { ok: false, reason: "环节单步超时须为 1000 ~ 300000 毫秒之间的整数" };
      }
      if (route.maxOutputTokens !== undefined && !isIntegerInRange(route.maxOutputTokens, 256, 65_536)) {
        return { ok: false, reason: "环节最大输出 Token 须为 256 ~ 65536 之间的整数" };
      }
      const normalizedEffort = normalizeTeacherReasoningEffort(route.reasoningEffort);
      const customEndpointId = route.customEndpointId?.trim();
      const keptCustomId = customEndpointId && validIdSet.has(customEndpointId) ? customEndpointId : undefined;
      cleanedRoutes[k] = {
        ...route,
        endpoint: keptCustomId ? "teacher" : route.endpoint,
        customEndpointId: keptCustomId,
        reasoningEffort: normalizedEffort
      };
    }
  }

  const normalizedReviewUrl = form.reviewBaseUrl?.trim() ? normalizeModelUrlScheme(form.reviewBaseUrl) : "";

  return {
    ok: true,
    draftEndpointIds,
    payload: {
      ...form,
      name,
      baseUrl,
      visionModel,
      textModel,
      reviewBaseUrl: normalizedReviewUrl,
      teacherReasoningEffort:
        normalizeTeacherReasoningEffort(form.teacherReasoningEffort) ?? DEFAULT_TEACHER_REASONING_EFFORT,
      reviewReasoningEffort:
        normalizeTeacherReasoningEffort(form.reviewReasoningEffort) ?? "low",
      largeQuestionWorkflow: "staged",
      stagedLayoutEngine: "model_native",
      customEndpoints: validEndpoints,
      modelRoutes: cleanedRoutes,
      supportsJsonSchema: true,
      supportsJsonObject: false
    }
  };
}
