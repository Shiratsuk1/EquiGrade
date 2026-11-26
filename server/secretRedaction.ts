const REDACTED = "[REDACTED]";
const REDACTED_BASE64 = "[REDACTED_BASE64]";
const SENSITIVE_OBJECT_KEY_PATTERN = /^(?:api[_-]?key|x-api-key|x-goog-api-key|cf-access-client-secret|token|authorization)$/i;

/**
 * Redact API keys, bearer tokens, sensitive JSON/header key-value pairs,
 * query-string credentials, and embedded large base64 images from strings
 * before logging, persisting, or returning error diagnostics.
 */
export function redactSecrets(value: string): string {
  if (!value) return value;
  return value
    // Truncate long embedded base64 images so raw student/reference images never leak into logs.
    .replace(/(data:image\/[^;\s"'<>]+;base64,)[A-Za-z0-9+/=]{128,}/gi, `$1${REDACTED_BASE64}`)
    // Bearer tokens in Authorization headers or error echoes (idempotent on already-redacted tokens).
    .replace(
      /(Bearer\s+)(\[REDACTED(?:_BASE64)?\]|[^\s"',;}\]<>]+)/gi,
      (match, prefix: string, secretValue: string) => (secretValue === REDACTED || secretValue === REDACTED_BASE64 ? match : `${prefix}${REDACTED}`)
    )
    // Known provider secret prefixes (OpenAI / OpenCode / Google AQ. / AIza).
    .replace(/\b(?:oc_)?sk[-_][A-Za-z0-9_-]+\b/g, REDACTED)
    .replace(/\b(?:AQ\.[A-Za-z0-9._-]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g, REDACTED)
    // URL query parameters (?key= / &api_key= / &api-key= / &token=).
    .replace(
      /([?&](?:api[_-]?key|key|token)=)(\[REDACTED(?:_BASE64)?\]|[^&#\s"'<>]+)/gi,
      (match, prefix: string, secretValue: string) => (secretValue === REDACTED || secretValue === REDACTED_BASE64 ? match : `${prefix}${REDACTED}`)
    )
    // JSON quoted sensitive key-value pairs.
    .replace(
      /(["'](?:api[_-]?key|x-api-key|x-goog-api-key|cf-access-client-secret|token|authorization)["']\s*:\s*["'])((?:Bearer\s+)?)([^"']*)(["'])/gi,
      (match, prefix: string, bearer: string, secretValue: string, suffix: string) => {
        if (!secretValue.trim() || secretValue.trim() === REDACTED || secretValue.trim() === REDACTED_BASE64) return match;
        return `${prefix}${bearer}${REDACTED}${suffix}`;
      }
    )
    // Unquoted header/log/env key-value pairs (idempotent on already-redacted values).
    .replace(
      /\b((?:api[_-]?key|x-api-key|x-goog-api-key|cf-access-client-secret|authorization)\s*[:=]\s*)((?:Bearer\s+)?)(\[REDACTED(?:_BASE64)?\]|[^\s,}\]"'&]+)/gi,
      (match, prefix: string, bearer: string, secretValue: string) => {
        if (!secretValue.trim() || secretValue === REDACTED || secretValue === REDACTED_BASE64) return match;
        return `${prefix}${bearer}${REDACTED}`;
      }
    );
}

function redactDeepInternal(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);

  if (Array.isArray(value)) {
    const next: unknown[] = [];
    seen.set(value, next);
    for (const item of value) {
      next.push(redactDeepInternal(item, seen));
    }
    return next;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  const next: Record<string, unknown> = {};
  seen.set(value, next);
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_OBJECT_KEY_PATTERN.test(key) && typeof entryValue === "string" && entryValue.trim()) {
      const bearerMatch = /^(Bearer\s+)/i.exec(entryValue);
      next[key] = bearerMatch ? `${bearerMatch[1]}${REDACTED}` : REDACTED;
      continue;
    }
    next[key] = redactDeepInternal(entryValue, seen);
  }
  return next;
}

/**
 * Recursively redact secret strings and sensitive object fields while returning
 * a detached copy safe for persistence and SSE broadcast.
 */
export function redactSecretsDeep<T>(value: T): T {
  return redactDeepInternal(value, new WeakMap<object, unknown>()) as T;
}
