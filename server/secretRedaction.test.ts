import { describe, expect, it } from "vitest";
import { redactSecrets, redactSecretsDeep } from "./secretRedaction.js";

describe("secretRedaction", () => {
  it("redacts Bearer tokens, provider key prefixes, URL query credentials, JSON key-values, and long base64 images", () => {
    const longBase64 = "A".repeat(160);
    const sample = [
      "Authorization: Bearer top-secret-bearer-token",
      "keys: sk-proj-abc123456789 oc_sk_opencode_9999",
      "google: AQ.AbCdEfGhIjKlMnOpQrStUvWxYz123456 AIzaSyD1234567890abcdefghijKLMNOP",
      "url: https://generativelanguage.googleapis.com/v1beta/models?key=my-query-key&api_key=my-api-key&token=my-url-token#frag",
      'json: {"api_key":"secret-1","x-api-key":"secret-2","x-goog-api-key":"secret-3","cf-access-client-secret":"secret-4","token":"secret-5","authorization":"Bearer secret-6","promptTokens":120}',
      `img: data:image/png;base64,${longBase64}`
    ].join("\n");

    const redacted = redactSecrets(sample);

    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).not.toContain("top-secret-bearer-token");
    expect(redacted).not.toContain("sk-proj-abc123456789");
    expect(redacted).not.toContain("oc_sk_opencode_9999");
    expect(redacted).not.toContain("AQ.AbCdEfGhIjKlMnOpQrStUvWxYz123456");
    expect(redacted).not.toContain("AIzaSyD1234567890abcdefghijKLMNOP");
    expect(redacted).not.toContain("my-query-key");
    expect(redacted).not.toContain("my-api-key");
    expect(redacted).not.toContain("my-url-token");
    expect(redacted).toContain("?key=[REDACTED]&api_key=[REDACTED]&token=[REDACTED]#frag");
    expect(redacted).not.toContain("secret-1");
    expect(redacted).not.toContain("secret-2");
    expect(redacted).not.toContain("secret-3");
    expect(redacted).not.toContain("secret-4");
    expect(redacted).not.toContain("secret-5");
    expect(redacted).not.toContain("secret-6");
    expect(redacted).toContain('"promptTokens":120');
    expect(redacted).toContain("data:image/png;base64,[REDACTED_BASE64]");
    expect(redacted).not.toContain(longBase64);
    // Redaction must be strictly idempotent.
    expect(redactSecrets(redacted)).toBe(redacted);
  });

  it("deeply redacts nested objects, sensitive keys, arrays, and circular structures without mutating input", () => {
    const payload: Record<string, unknown> = {
      message: "request to https://api.test/v1?key=abc123 failed with AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ",
      headers: {
        "x-api-key": "raw-header-secret",
        "cf-access-client-secret": "cf-secret-val",
        authorization: "Bearer raw-auth-val"
      },
      items: ["sk-array-item-999", 42, true, null],
      usage: { promptTokens: 512, cachedPromptTokens: 256 }
    };
    payload.self = payload;

    const result = redactSecretsDeep(payload);

    expect(result).not.toBe(payload);
    expect(result.message).toContain("?key=[REDACTED]");
    expect(result.message).not.toContain("AIzaSy");
    expect((result.headers as Record<string, string>)["x-api-key"]).toBe("[REDACTED]");
    expect((result.headers as Record<string, string>)["cf-access-client-secret"]).toBe("[REDACTED]");
    expect((result.headers as Record<string, string>).authorization).toBe("Bearer [REDACTED]");
    expect(result.items).toEqual(["[REDACTED]", 42, true, null]);
    expect(result.usage).toEqual({ promptTokens: 512, cachedPromptTokens: 256 });
    expect(result.self).toBe(result);
    // Input must remain untouched.
    expect((payload.headers as Record<string, string>)["x-api-key"]).toBe("raw-header-secret");
  });
});
