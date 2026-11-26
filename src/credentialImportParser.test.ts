import { describe, expect, it } from "vitest";
import { inferProviderMeta, normalizeImportedBaseUrl, parseCredentialImportText } from "./credentialImportParser";

describe("credentialImportParser", () => {
  it("strips /chat/completions and /responses suffixes from pasted endpoint URLs", () => {
    expect(normalizeImportedBaseUrl("https://api.openai.com/v1/chat/completions")).toBe("https://api.openai.com/v1");
    expect(normalizeImportedBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai/models?key=abc")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai"
    );
  });

  it("parses JSON objects and arrays of provider credentials", () => {
    const drafts = parseCredentialImportText(JSON.stringify([
      {
        name: "Gemini 渠道",
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
        api_key: "AQ.test_token_1234567890",
        model: "gemini-4-hydrogen"
      },
      {
        provider: "GPT Sol",
        apiBase: "https://sol.example.com/v1/chat/completions",
        key: "sk-sol-1234567890",
        defaultModel: "gpt-6.2-sol"
      }
    ]));

    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toEqual({
      name: "Gemini 渠道",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "AQ.test_token_1234567890",
      defaultModel: "gemini-4-hydrogen"
    });
    expect(drafts[1]).toEqual({
      name: "GPT Sol",
      baseUrl: "https://sol.example.com/v1",
      apiKey: "sk-sol-1234567890",
      defaultModel: "gpt-6.2-sol"
    });
  });

  it("parses multi-provider .env blocks and auto-fills official URLs when omitted", () => {
    const envText = `
      export GEMINI_API_KEY="AQ.Ab8RN_mock_token_12345678"
      export GEMINI_MODEL="gemini-4-hydrogen"
      DEEPSEEK_API_KEY=sk-deepseekmock12345678
    `;
    const drafts = parseCredentialImportText(envText);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({
      name: "Google Gemini 官方",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "AQ.Ab8RN_mock_token_12345678",
      defaultModel: "gemini-4-hydrogen"
    });
    expect(drafts[1]).toMatchObject({
      name: "DeepSeek 官方",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-deepseekmock12345678"
    });
  });

  it("parses curl commands and freeform chat snippets", () => {
    const curl = `curl https://generativelanguage.googleapis.com/v1beta/openai/chat/completions \\
      -H "Authorization: Bearer AQ.curl_mock_token_987654" \\
      -d '{"model": "gemini-4-hydrogen"}'`;
    const parsedCurl = parseCredentialImportText(curl);
    expect(parsedCurl).toEqual([
      {
        name: "Google Gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: "AQ.curl_mock_token_987654",
        defaultModel: "gemini-4-hydrogen"
      }
    ]);

    const chatText = `接口地址：https://opencode.ai/zen/go/v1
密钥：oc_sk_mock_9988776655
模型：deepseek-v4.1-flash`;
    const parsedChat = parseCredentialImportText(chatText);
    expect(parsedChat[0]).toMatchObject({
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "oc_sk_mock_9988776655",
      defaultModel: "deepseek-v4.1-flash"
    });
    expect(inferProviderMeta(parsedChat[0]!.baseUrl).code).toBe("OC");
  });

  it("supports agy-cli://local, strips markdown )/] around URLs, removes .env inline # comments, preserves trailing - in keys, merges GOOGLE into GEMINI, and filters pure JSON models lists", () => {
    // 1. agy-cli://local
    const agyDrafts = parseCredentialImportText("本地常驻地址：agy-cli://local\n模型：gemini-4-neon-low");
    expect(agyDrafts).toHaveLength(1);
    expect(agyDrafts[0]).toMatchObject({
      baseUrl: "agy-cli://local",
      defaultModel: "gemini-4-neon-low"
    });

    // 2. URL inside markdown parentheses / brackets + key ending with `-`
    const mdSnippet = "文档见 [入口](https://api.openai.com/v1/chat/completions) 密钥 AIzaSy1234567890abcd- 模型 gpt-4.1";
    const mdDrafts = parseCredentialImportText(mdSnippet);
    expect(mdDrafts).toHaveLength(1);
    expect(mdDrafts[0]?.baseUrl).toBe("https://api.openai.com/v1");
    expect(mdDrafts[0]?.apiKey).toBe("AIzaSy1234567890abcd-");

    // 3. .env inline # comments and GOOGLE merged into GEMINI bucket
    const envMerged = `
      GOOGLE_API_KEY="AIzaSyInlineComment123456-" # production key
      GEMINI_MODEL=gemini-2.5-pro # default model
    `;
    const mergedDrafts = parseCredentialImportText(envMerged);
    expect(mergedDrafts).toHaveLength(1);
    expect(mergedDrafts[0]).toMatchObject({
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "AIzaSyInlineComment123456-",
      defaultModel: "gemini-2.5-pro"
    });

    // 4. JSON with pure `models` catalog list must NOT create fake credentials
    const jsonWithModels = JSON.stringify({
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-relay-1234567890",
      models: [
        { id: "gpt-4.1", name: "GPT 4.1", key: "m-1", url: "https://docs.example.com" },
        { id: "deepseek-chat", name: "DeepSeek" }
      ]
    });
    const jsonDrafts = parseCredentialImportText(jsonWithModels);
    expect(jsonDrafts).toHaveLength(1);
    expect(jsonDrafts[0]?.baseUrl).toBe("https://relay.example.com/v1");
  });
});
