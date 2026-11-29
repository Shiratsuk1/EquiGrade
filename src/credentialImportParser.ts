import { AGY_CLI_BASE_URL, isAgyCliBaseUrl } from "../shared/types";

export interface ImportedCredentialDraft {
  name: string;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
}

export interface ProviderBrandMeta {
  code: string;
  label: string;
  shortHost: string;
  tone: "sapphire" | "emerald" | "violet" | "amber" | "slate";
  suggestedModels: string[];
}

export interface ProviderPreset {
  id: string;
  name: string;
  badge: string;
  baseUrl: string;
  defaultModel: string;
  keyHint: string;
  tone: ProviderBrandMeta["tone"];
}

export const AGY_ACP_PROVIDER_PRESET: ProviderPreset = {
  id: "agy-cli",
  name: "本机 AGY（ACP）",
  badge: "AG",
  baseUrl: AGY_CLI_BASE_URL,
  defaultModel: "gemini-4-neon-low",
  keyHint: "复用本机独立登录目录（~/.hengzhun-agy）中的 AGY 登录状态，无需填写 API Key",
  tone: "emerald"
};

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "gemini",
    name: "Google Gemini 官方",
    badge: "GM",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    keyHint: "输入 Google AI Studio / Vertex 兼容密钥（AIza... 或 AQ....）",
    tone: "sapphire"
  },
  {
    id: "openai-compat",
    name: "OpenAI / 兼容中转",
    badge: "OA",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    keyHint: "输入 sk-... 密钥（兼容任意 /v1 OpenAI 协议网关）",
    tone: "emerald"
  },
  {
    id: "opencode",
    name: "OpenCode Go",
    badge: "OC",
    baseUrl: "https://opencode.ai/zen/go/v1",
    defaultModel: "deepseek-v4.1-flash",
    keyHint: "输入 oc_... 密钥",
    tone: "violet"
  },
  {
    id: "deepseek",
    name: "DeepSeek 官方",
    badge: "DS",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    keyHint: "输入 DeepSeek 官方 sk-... 密钥",
    tone: "sapphire"
  },
  {
    id: "local",
    name: "本地网关 · Ollama",
    badge: "LC",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5-vl:32b",
    keyHint: "本地免密服务可留空",
    tone: "amber"
  },
  AGY_ACP_PROVIDER_PRESET
] as const;

export function normalizeImportedBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || "")
    .trim()
    .replace(/^['"`(\[]+|['"`,;)\]]+$/g, "")
    .replace(/\?.*$/, "")
    .replace(/\/+$/, "");
  if (!trimmed) return "";
  if (isAgyCliBaseUrl(trimmed)) return trimmed;
  return trimmed
    .replace(/\/(?:chat\/completions|completions|responses|embeddings|models)$/i, "")
    .replace(/\/+$/, "");
}

export function inferProviderMeta(baseUrl: string, name?: string): ProviderBrandMeta {
  const combined = `${baseUrl || ""} ${name || ""}`.toLowerCase();
  let shortHost = "未填地址";
  try {
    if (baseUrl?.trim()) {
      const parsed = new URL(baseUrl.trim());
      shortHost = parsed.host;
    }
  } catch {
    shortHost = baseUrl?.trim().slice(0, 28) || "待完善地址";
  }

  if (isAgyCliBaseUrl(baseUrl) || combined.includes("agy-cli") || combined.includes("agy cli")) {
    return {
      code: "AG",
      label: AGY_ACP_PROVIDER_PRESET.name,
      shortHost: isAgyCliBaseUrl(baseUrl) ? baseUrl.trim() : AGY_CLI_BASE_URL,
      tone: "emerald",
      suggestedModels: [
        "gemini-4-neon-low",
        "gemini-4-neon-medium",
        "gemini-4-neon-high",
        "gemini-4-neon-xhigh",
        "gemini-4-hydrogen-low",
        "claude-sonnet-5-5-low"
      ]
    };
  }
  if (combined.includes("googleapis.com") || combined.includes("gemini")) {
    return {
      code: "GM",
      label: "Google Gemini",
      shortHost,
      tone: "sapphire",
      suggestedModels: ["gemini-4-hydrogen", "gemini-2.5-pro", "gemini-2.5-flash"]
    };
  }
  if (combined.includes("opencode.ai") || combined.includes("opencode")) {
    return {
      code: "OC",
      label: "OpenCode",
      shortHost,
      tone: "violet",
      suggestedModels: ["deepseek-v4.1-flash"]
    };
  }
  if (combined.includes("deepseek")) {
    return {
      code: "DS",
      label: "DeepSeek",
      shortHost,
      tone: "sapphire",
      suggestedModels: ["deepseek-chat", "deepseek-reasoner"]
    };
  }
  if (combined.includes("127.0.0.1") || combined.includes("localhost") || combined.includes("ollama")) {
    return {
      code: "LC",
      label: "本地推理网关",
      shortHost,
      tone: "amber",
      suggestedModels: ["qwen2.5-vl:32b"]
    };
  }
  if (combined.includes("openai.com") || combined.includes("gpt")) {
    return {
      code: "OA",
      label: "OpenAI 协议",
      shortHost,
      tone: "emerald",
      suggestedModels: ["gpt-6.2-sol", "gpt-4.1", "o4-mini"]
    };
  }
  return {
    code: "API",
    label: name?.trim() || "兼容接口",
    shortHost,
    tone: "slate",
    suggestedModels: []
  };
}

function inferProviderDefaultUrlFromKeyOrEnv(hintKey: string, secretValue: string): { name: string; baseUrl: string; defaultModel: string } | null {
  const upperKey = hintKey.toUpperCase();
  const val = secretValue.trim();
  if (upperKey.includes("GEMINI") || upperKey.includes("GOOGLE") || /^AIza[0-9A-Za-z_-]{16,}/.test(val) || /^AQ\.[0-9A-Za-z_-]{16,}/.test(val)) {
    return {
      name: "Google Gemini 官方",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      defaultModel: "gemini-2.5-pro"
    };
  }
  if (upperKey.includes("OPENCODE") || /^oc_(?:sk_)?[0-9A-Za-z_-]{10,}/.test(val)) {
    return {
      name: "OpenCode Go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      defaultModel: "deepseek-v4.1-flash"
    };
  }
  if (upperKey.includes("DEEPSEEK")) {
    return {
      name: "DeepSeek 官方",
      baseUrl: "https://api.deepseek.com/v1",
      defaultModel: "deepseek-chat"
    };
  }
  if (upperKey.includes("OPENAI")) {
    return {
      name: "OpenAI 官方",
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1"
    };
  }
  return null;
}

function extractFromJsonCandidate(obj: Record<string, unknown>, indexHint: number): ImportedCredentialDraft | null {
  const pickStr = (...keys: string[]): string => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  };

  const rawUrl = pickStr("baseUrl", "base_url", "apiBase", "api_base", "endpoint", "url", "host");
  const apiKey = pickStr("apiKey", "api_key", "key", "token", "secret");
  const defaultModel = pickStr("defaultModel", "default_model", "visionModel", "vision_model", "model", "modelName", "textModel");
  const explicitName = pickStr("name", "label", "title", "provider");

  let baseUrl = normalizeImportedBaseUrl(rawUrl);
  let inferredName = explicitName;
  let inferredModel = defaultModel;

  if (!baseUrl && apiKey) {
    const inferred = inferProviderDefaultUrlFromKeyOrEnv(explicitName, apiKey);
    if (inferred) {
      baseUrl = inferred.baseUrl;
      if (!inferredName) inferredName = inferred.name;
      if (!inferredModel) inferredModel = inferred.defaultModel;
    }
  }

  if (!baseUrl && !apiKey) return null;
  const meta = inferProviderMeta(baseUrl, inferredName);
  return {
    name: inferredName || (meta.label !== "兼容接口" ? meta.label : `导入凭据 ${indexHint + 1}`),
    baseUrl,
    apiKey,
    defaultModel: inferredModel
  };
}

function hasExplicitEndpointCredentialField(obj: Record<string, unknown>): boolean {
  const keys = ["baseUrl", "base_url", "apiBase", "api_base", "endpoint", "apiKey", "api_key"];
  return keys.some((k) => typeof obj[k] === "string" && obj[k].trim().length > 0);
}

function parseEnvValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return "";
  const quote = trimmed[0];
  if (quote === '"' || quote === "'" || quote === "`") {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i]!;
      if (quote === '"' && ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) {
        return trimmed.slice(1, i).trim();
      }
      escaped = false;
    }
    return trimmed.slice(1).trim();
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
}

/**
 * 智能解析用户粘贴或文件导入的 LLM 凭据文本：
 * 原生支持 JSON（单对象 / 数组 / 包含 customEndpoints 或 providers 的配置包）、
 * `.env` 环境变量、`curl` 命令行，以及微信/飞书随手复制的“地址 + Key + 模型名”多行文本。
 */
export function parseCredentialImportText(rawText: string): ImportedCredentialDraft[] {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return [];

  // 1. 尝试 JSON 解析（含 ```json 代码块包裹）
  const unwrappedJson = trimmed
    .replace(/^```(?:json|jsonc)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (unwrappedJson.startsWith("{") || unwrappedJson.startsWith("[")) {
    try {
      const parsed = JSON.parse(unwrappedJson) as unknown;
      const results: ImportedCredentialDraft[] = [];
      if (Array.isArray(parsed)) {
        parsed.forEach((item, idx) => {
          if (item && typeof item === "object") {
            const draft = extractFromJsonCandidate(item as Record<string, unknown>, idx);
            if (draft) results.push(draft);
          }
        });
      } else if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>;
        const primary = extractFromJsonCandidate(rec, 0);
        if (primary) results.push(primary);
        for (const listKey of ["customEndpoints", "endpoints", "providers", "channels", "models"]) {
          const arr = rec[listKey];
          if (Array.isArray(arr)) {
            arr.forEach((item, idx) => {
              if (item && typeof item === "object") {
                const itemObj = item as Record<string, unknown>;
                // 过滤纯 `"models"` 目录列表（仅当条目自身显式携带端点/密钥字段时才视为凭据配置，兼容 Continue.dev）
                if (listKey === "models" && !hasExplicitEndpointCredentialField(itemObj)) {
                  return;
                }
                const draft = extractFromJsonCandidate(itemObj, results.length + idx);
                if (draft) results.push(draft);
              }
            });
          }
        }
      }
      if (results.length > 0) return deduplicateDrafts(results);
    } catch {
      // 非严格 JSON，继续走键值 / curl / 自由文本解析
    }
  }

  // 2. 检查是否包含多组独立 .env 变量（如同时贴了 GEMINI_API_KEY 与 DEEPSEEK_API_KEY）
  const envPairs: Array<{ key: string; value: string }> = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const cleanLine = line.trim().replace(/^export\s+/i, "");
    if (!cleanLine || cleanLine.startsWith("#")) continue;
    const m = /^([A-Z][A-Z0-9_]{1,60})\s*=\s*(.+)$/.exec(cleanLine);
    if (m) {
      const val = parseEnvValue(m[2]!);
      if (val) envPairs.push({ key: m[1]!, value: val });
    }
  }
  if (envPairs.length > 0) {
    const grouped = parseEnvPairs(envPairs);
    if (grouped.length > 0) return deduplicateDrafts(grouped);
  }

  // 3. 自由文本 / curl 命令解析（提取 URL（含 agy-cli://local）、Bearer/Key Token、模型名）
  const urlMatches = [...trimmed.matchAll(/(?:https?:\/\/|agy-cli:\/\/)[^\s'"`<>，。；）】)\]]+/gi)].map((m) =>
    normalizeImportedBaseUrl(m[0])
  );
  const validUrls = [...new Set(urlUrlsFilter(urlMatches))];

  let extractedKey = "";
  const bearerMatch = /Authorization\s*:\s*Bearer\s+([^\s'"`\\]+)/i.exec(trimmed);
  const queryKeyMatch = /[?&]key=([A-Za-z0-9._-]{12,})/i.exec(trimmed);
  const knownTokenMatch = /(?<![A-Za-z0-9._-])((?:oc_sk_|oc_|sk-|AIza|AQ\.)[A-Za-z0-9._-]{10,})(?![A-Za-z0-9._-])/.exec(trimmed);
  const labeledKeyMatch = /(?:api[_-\s]*key|密钥|key|token)\s*[:=：]\s*['"`]?([A-Za-z0-9._-]{10,})['"`]?/i.exec(trimmed);
  extractedKey = (bearerMatch?.[1] || queryKeyMatch?.[1] || knownTokenMatch?.[1] || labeledKeyMatch?.[1] || "").trim();

  let extractedModel = "";
  const jsonModelMatch = /"model"\s*:\s*"([^"\s]+)"/i.exec(trimmed);
  const labeledModelMatch = /(?:default[_-\s]*model|vision[_-\s]*model|model|模型(?:名称|名)?)\s*[:=：]\s*['"`]?([A-Za-z0-9._:/-]{2,80})['"`]?/i.exec(trimmed);
  const knownModelToken = /\b((?:gemini|gpt|deepseek|claude|qwen|o1|o3|o4|glm|doubao)-[A-Za-z0-9._:-]+)\b/i.exec(trimmed);
  extractedModel = (jsonModelMatch?.[1] || labeledModelMatch?.[1] || knownModelToken?.[1] || "").trim();

  const labeledNameMatch = /(?:配置名称|渠道名称|名称|provider|name)\s*[:=：]\s*['"`]?([^\r\n'"`]{2,40})['"`]?/i.exec(trimmed);
  const explicitName = labeledNameMatch?.[1]?.trim() || "";

  let baseUrl = validUrls[0] || "";
  let inferredName = explicitName;
  let inferredModel = extractedModel;

  if (!baseUrl && extractedKey) {
    const inferred = inferProviderDefaultUrlFromKeyOrEnv(explicitName, extractedKey);
    if (inferred) {
      baseUrl = inferred.baseUrl;
      if (!inferredName) inferredName = inferred.name;
      if (!inferredModel) inferredModel = inferred.defaultModel;
    }
  }

  if (!baseUrl && !extractedKey) return [];
  const meta = inferProviderMeta(baseUrl, inferredName);
  return [
    {
      name: inferredName || (meta.label !== "兼容接口" ? meta.label : "导入凭据"),
      baseUrl,
      apiKey: extractedKey,
      defaultModel: inferredModel || meta.suggestedModels[0] || ""
    }
  ];
}

function urlUrlsFilter(urls: string[]): string[] {
  return urls.filter((u) => isAgyCliBaseUrl(u) || /^https?:\/\/.+/i.test(u));
}

function parseEnvPairs(pairs: Array<{ key: string; value: string }>): ImportedCredentialDraft[] {
  const buckets = new Map<string, { name?: string; baseUrl?: string; apiKey?: string; defaultModel?: string }>();
  const detectPrefix = (k: string): string => {
    const m = /^(GEMINI|GOOGLE|OPENAI|DEEPSEEK|OPENCODE|ANTHROPIC|CUSTOM|VLLM|OLLAMA)_/.exec(k);
    if (!m) return "DEFAULT";
    return m[1] === "GOOGLE" ? "GEMINI" : m[1]!;
  };

  for (const { key, value } of pairs) {
    const prefix = detectPrefix(key);
    const bucket = buckets.get(prefix) ?? {};
    if (/(?:BASE_URL|API_BASE|ENDPOINT|HOST|URL)$/.test(key)) {
      bucket.baseUrl = normalizeImportedBaseUrl(value);
    } else if (/(?:API_KEY|SECRET_KEY|TOKEN|KEY)$/.test(key)) {
      bucket.apiKey = value;
    } else if (/(?:MODEL|VISION_MODEL|TEXT_MODEL)$/.test(key)) {
      bucket.defaultModel = bucket.defaultModel || value;
    } else if (/NAME$/.test(key)) {
      bucket.name = value;
    }
    buckets.set(prefix, bucket);
  }

  const out: ImportedCredentialDraft[] = [];
  for (const [prefix, b] of buckets.entries()) {
    let baseUrl = b.baseUrl || "";
    let name = b.name || "";
    let defaultModel = b.defaultModel || "";
    if (!baseUrl && b.apiKey) {
      const inferred = inferProviderDefaultUrlFromKeyOrEnv(prefix, b.apiKey);
      if (inferred) {
        baseUrl = inferred.baseUrl;
        if (!name) name = inferred.name;
        if (!defaultModel) defaultModel = inferred.defaultModel;
      }
    }
    if (!baseUrl && !b.apiKey) continue;
    const meta = inferProviderMeta(baseUrl, name);
    out.push({
      name: name || (meta.label !== "兼容接口" ? meta.label : "环境变量凭据"),
      baseUrl,
      apiKey: b.apiKey || "",
      defaultModel: defaultModel || meta.suggestedModels[0] || ""
    });
  }
  return out;
}

function deduplicateDrafts(drafts: ImportedCredentialDraft[]): ImportedCredentialDraft[] {
  const seen = new Set<string>();
  const result: ImportedCredentialDraft[] = [];
  for (const d of drafts) {
    const sig = `${d.baseUrl.toLowerCase()}|${d.apiKey}|${d.defaultModel}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    result.push(d);
  }
  return result;
}
