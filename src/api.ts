import type { ExtractedDocumentResult } from "../shared/types";

function authenticatedOptions(options?: RequestInit): RequestInit | undefined {
  const apiToken = (window as Window & { electronHost?: { apiToken?: string } }).electronHost?.apiToken;
  if (!apiToken) return options;
  const headers = new Headers(options?.headers);
  headers.set("X-Hengzhun-Token", apiToken);
  return { ...options, headers };
}

export async function authorizedFetch(path: string, options?: RequestInit): Promise<Response> {
  return fetch(path, authenticatedOptions(options));
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await authorizedFetch(path, options);
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(body.error || `请求失败：${response.status}`);
  return body as T;
}

export async function uploadDocument(file: File): Promise<ExtractedDocumentResult & { fileName: string }> {
  const data = new FormData();
  data.append("file", file);
  return api("/api/documents/extract", { method: "POST", body: data });
}

/**
 * Subscribe to a local authenticated Server-Sent Events endpoint using fetch()
 * so X-Hengzhun-Token is sent in headers (never in URL query strings).
 */
export function subscribeAuthorizedSse<T>(
  path: string,
  handlers: {
    onMessage: (payload: T) => void;
    onOpen?: () => void;
    onError?: (error: Error) => void;
  }
): () => void {
  const controller = new AbortController();
  let closed = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  void (async () => {
    try {
      const response = await authorizedFetch(path, {
        method: "GET",
        headers: { Accept: "text/event-stream" },
        signal: controller.signal
      });
      if (closed) return;
      if (!response.ok || !response.body) {
        throw new Error(`实时日志流连接失败：${response.status}`);
      }
      handlers.onOpen?.();
      if (closed) return;
      const reader = response.body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = "";
      let dataLines: string[] = [];

      const flushEvent = () => {
        if (closed || dataLines.length === 0) return;
        const raw = dataLines.join("\n").trim();
        dataLines = [];
        if (!raw) return;
        try {
          handlers.onMessage(JSON.parse(raw) as T);
        } catch {
          // Ignore malformed keepalive or partial frame
        }
      };

      while (!closed) {
        const { value, done } = await reader.read();
        if (done || closed) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx >= 0 && !closed) {
          const rawLine = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
          if (line === "") {
            flushEvent();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).replace(/^ /, ""));
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }
      if (!closed) {
        handlers.onError?.(new Error("实时日志流已断开"));
      }
    } catch (error) {
      if (closed || controller.signal.aborted) return;
      handlers.onError?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      activeReader = null;
    }
  })();

  return () => {
    closed = true;
    controller.abort();
    void activeReader?.cancel().catch(() => undefined);
    activeReader = null;
  };
}
