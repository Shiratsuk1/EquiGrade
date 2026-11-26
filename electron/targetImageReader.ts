import type { Session } from "electron";
import { MAX_IMAGE_BYTES } from "../shared/uiConstants.js";
import { assertAllowedImageResource } from "./targetImagePolicy.js";

type CachedImageReader = () => Promise<Buffer>;

const SESSION_FETCH_TIMEOUT_MS = 20_000;

export type TargetImageReadResult = {
  bytes: Buffer;
  source: "electron.resource-cache" | "electron.session-fetch";
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function assertImageBytes(bytes: Buffer) {
  if (!bytes.byteLength) throw new Error("提取出的答卷图片为空");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("答卷图片超过 25 MB 安全上限");
}

async function readBoundedResponseBytes(response: Response): Promise<Buffer> {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_IMAGE_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error("答卷图片超过 25 MB 安全上限");
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      const bytes = Buffer.concat(chunks, totalBytes);
      assertImageBytes(bytes);
      return bytes;
    } finally {
      reader.releaseLock();
    }
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  assertImageBytes(bytes);
  return bytes;
}

async function fetchImageBytes(session: Pick<Session, "fetch">, resourceUrl: URL, documentUrl: URL) {
  const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(SESSION_FETCH_TIMEOUT_MS)
    : undefined;
  const response = await session.fetch(resourceUrl.href, {
    credentials: "include",
    referrer: documentUrl.href,
    referrerPolicy: "strict-origin-when-cross-origin",
    headers: {
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
    },
    ...(signal ? { signal } : {})
  });
  if (!response.ok) throw new Error(`图片网络请求返回 ${response.status}`);

  // 重定向后必须对最终落点 URL 二次执行白名单策略检查，防止借由受信任域名 302 跳转至内网或外部任意地址。
  if (typeof response.url === "string" && response.url.trim()) {
    const finalUrl = new URL(response.url);
    if (!/^https?:$/.test(finalUrl.protocol)) {
      throw new Error("答卷图片重定向目标仅支持 HTTP 或 HTTPS 资源");
    }
    assertAllowedImageResource(finalUrl, documentUrl);
  }

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
    if (response.body && typeof response.body.cancel === "function") {
      await response.body.cancel().catch(() => undefined);
    }
    throw new Error("答卷图片超过 25 MB 安全上限");
  }
  return readBoundedResponseBytes(response);
}

/**
 * Page.getResourceContent only sees resources registered in a frame's resource
 * tree. Some target sites display an image that is not exposed there, so use
 * the same persistent Electron session as a network fallback.
 */
export async function readTargetImageBytes(
  session: Pick<Session, "fetch">,
  resourceUrl: URL,
  documentUrl: URL,
  readCached: CachedImageReader
): Promise<TargetImageReadResult> {
  let cacheError: unknown;
  try {
    const bytes = await readCached();
    assertImageBytes(bytes);
    return { bytes, source: "electron.resource-cache" };
  } catch (error) {
    cacheError = error;
  }

  try {
    return {
      bytes: await fetchImageBytes(session, resourceUrl, documentUrl),
      source: "electron.session-fetch"
    };
  } catch (networkError) {
    throw new Error(
      `读取答卷图片失败：页面资源缓存读取失败（${errorMessage(cacheError)}）；会话网络读取失败（${errorMessage(networkError)}）`
    );
  }
}
