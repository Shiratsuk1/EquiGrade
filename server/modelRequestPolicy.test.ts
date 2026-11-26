import { describe, expect, it, vi } from "vitest";
import {
  createModelRequestDeadline,
  isInsufficientQuotaError,
  isRetryableModelStatus,
  isRetryableModelTransport,
  modelRequestAttempts,
  modelRetryDelay,
  ModelRequestTimeout,
  ModelStreamProviderError
} from "./modelRequestPolicy.js";

describe("modelRequestPolicy (生产级大模型重试退避与故障识别矩阵)", () => {
  describe("isRetryableModelStatus", () => {
    it("正确识别标准瞬态 HTTP 状态码为可重试", () => {
      expect(isRetryableModelStatus(408, "")).toBe(true);
      expect(isRetryableModelStatus(409, "")).toBe(true);
      expect(isRetryableModelStatus(425, "")).toBe(true);
      expect(isRetryableModelStatus(500, "")).toBe(true);
      expect(isRetryableModelStatus(502, "")).toBe(true);
      expect(isRetryableModelStatus(503, "")).toBe(true);
      expect(isRetryableModelStatus(504, "")).toBe(true);
    });

    it("正确识别 Cloudflare 与 Anthropic 专属过载/网关故障状态码", () => {
      expect(isRetryableModelStatus(520, "")).toBe(true);
      expect(isRetryableModelStatus(521, "")).toBe(true);
      expect(isRetryableModelStatus(522, "")).toBe(true);
      expect(isRetryableModelStatus(523, "")).toBe(true);
      expect(isRetryableModelStatus(529, "")).toBe(true);
    });

    it("确定性客户端错误不可重试", () => {
      expect(isRetryableModelStatus(400, "")).toBe(false);
      expect(isRetryableModelStatus(401, "")).toBe(false);
      expect(isRetryableModelStatus(403, "")).toBe(false);
      expect(isRetryableModelStatus(404, "")).toBe(false);
      expect(isRetryableModelStatus(422, "")).toBe(false);
    });

    it("429 速率限制（Rate Limit / TPM / RPM）判定为可重试", () => {
      const rateLimitBody = JSON.stringify({
        error: { message: "Rate limit reached for requests", type: "requests", code: "rate_limit_exceeded" }
      });
      expect(isRetryableModelStatus(429, rateLimitBody)).toBe(true);
      expect(isRetryableModelStatus(429, "")).toBe(true);
    });

    it("429 明确配额用尽（insufficient_quota / 余额不足）立即判定为不可重试，避免无效重试空耗", () => {
      const openAiQuota = JSON.stringify({
        error: { message: "You exceeded your current quota", type: "insufficient_quota", code: "insufficient_quota" }
      });
      expect(isRetryableModelStatus(429, openAiQuota)).toBe(false);

      const gatewayQuota = JSON.stringify({
        error: { message: "账户额度不足，请充值后重试", code: "quota_exceeded" }
      });
      expect(isRetryableModelStatus(429, gatewayQuota)).toBe(false);
    });
  });

  describe("isRetryableModelTransport", () => {
    it("识别常见网络传输与断开异常", () => {
      expect(isRetryableModelTransport(new Error("fetch failed"))).toBe(true);
      expect(isRetryableModelTransport(new Error("read ECONNRESET"))).toBe(true);
      expect(isRetryableModelTransport(new Error("connect ETIMEDOUT"))).toBe(true);
      expect(isRetryableModelTransport(new Error("stream disconnected abruptly"))).toBe(true);
    });

    it("识别 Node.js undici 内部错误码与 DNS 瞬态故障", () => {
      const undiciError = new TypeError("fetch failed");
      (undiciError as any).cause = new Error("UND_ERR_SOCKET");
      expect(isRetryableModelTransport(undiciError)).toBe(true);

      const dnsError = new Error("getaddrinfo ENOTFOUND api.openai.com");
      expect(isRetryableModelTransport(dnsError)).toBe(true);

      const eaiError = new Error("getaddrinfo EAI_AGAIN");
      expect(isRetryableModelTransport(eaiError)).toBe(true);
    });

    it("解包并递归识别 AggregateError 中的瞬态异常", () => {
      const aggError = new AggregateError([
        new Error("something unrelated"),
        new Error("connect ECONNREFUSED 127.0.0.1:8080")
      ], "All promises were rejected");
      expect(isRetryableModelTransport(aggError)).toBe(true);
    });

    it("超时异常区分：首段与间隔超时可重试，整次流式超时不可重试", () => {
      expect(isRetryableModelTransport(new ModelRequestTimeout("首段输出", 10_000))).toBe(true);
      expect(isRetryableModelTransport(new ModelRequestTimeout("连续输出间隔", 10_000))).toBe(true);
      expect(isRetryableModelTransport(new ModelRequestTimeout("整次流式请求", 600_000))).toBe(false);
    });

    it("业务逻辑与语法错误绝不可重试", () => {
      expect(isRetryableModelTransport(new SyntaxError("Unexpected token in JSON"))).toBe(false);
      expect(isRetryableModelTransport(new Error("Invalid schema structure"))).toBe(false);
    });
  });

  describe("modelRetryDelay (动态 Jitter 与退避窗口)", () => {
    it("随着 attempt 递增呈现指数增长，并包含抖动", () => {
      const delays: number[] = [];
      for (let attempt = 1; attempt <= 4; attempt++) {
        const delay = modelRetryDelay(attempt);
        expect(delay).toBeDefined();
        delays.push(delay!);
      }
      // 第 1 次基准 500ms (0.5x~1.2x: 250~600ms)
      expect(delays[0]).toBeGreaterThanOrEqual(250);
      expect(delays[0]).toBeLessThanOrEqual(650);

      // 第 4 次基准 4000ms (0.5x~1.2x: 2000~4800ms)
      expect(delays[3]).toBeGreaterThanOrEqual(1800);
      expect(delays[3]).toBeLessThanOrEqual(5200);
    });

    it("正确采纳服务端返回的 Retry-After 秒数（含小数秒）与时间戳", () => {
      const delayFromSeconds = modelRetryDelay(1, "12");
      expect(delayFromSeconds).toBeGreaterThanOrEqual(12_000);

      const delayFromFractionalSeconds = modelRetryDelay(1, "1.5");
      expect(delayFromFractionalSeconds).toBeGreaterThanOrEqual(1_500);
      expect(delayFromFractionalSeconds).toBeLessThanOrEqual(15_000);

      // 超过合理上限（15秒内联等待窗口）时果断返回 undefined 终止重试，保护系统不被永久挂起
      const delayTooLong = modelRetryDelay(1, "30");
      expect(delayTooLong).toBeUndefined();
    });
  });

  describe("createModelRequestDeadline", () => {
    it("dispose 后调用 progress() 不会重建幽灵定时器", async () => {
      vi.useFakeTimers();
      try {
        const deadline = createModelRequestDeadline(1_000, undefined, true);
        deadline.dispose();
        deadline.progress();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(deadline.signal.aborted).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("modelRequestAttempts", () => {
    it("限制最大尝试次数在 1 ~ 6 之间", () => {
      expect(modelRequestAttempts(0)).toBe(1);
      expect(modelRequestAttempts(2)).toBe(3);
      expect(modelRequestAttempts(10)).toBe(6); // 1 + MAX_MODEL_RETRIES(5)
      expect(modelRequestAttempts(NaN)).toBe(1);
    });
  });
});
