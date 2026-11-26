import { ipcRenderer } from "electron";
import { MAX_IMAGE_BYTES as MAX_EXTRACTED_IMAGE_BYTES } from "../../shared/uiConstants.js";

export type AnswerImageContext = {
  card: HTMLElement | null;
  image: HTMLImageElement | null;
};

export type ExtractedImage = {
  dataUrl: string;
  mimeType: string;
  sha256: string;
  source: string;
  bytes: number;
};

type ImageCandidate = {
  source: string;
  url: string;
};

type RemoteImageResult = ExtractedImage;

const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const MIN_BACKGROUND_IMAGE_WIDTH = 100;
const MIN_BACKGROUND_IMAGE_HEIGHT = 30;

function detectImageMagicMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.byteLength >= 6) {
    const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  }
  if (bytes.byteLength >= 12
    && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF"
    && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP") {
    return "image/webp";
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  const sampleLength = Math.min(bytes.byteLength, 512);
  let head = "";
  for (let i = 0; i < sampleLength; i += 1) {
    head += String.fromCharCode(bytes[i]);
  }
  const trimmedHead = head.replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if ((trimmedHead.startsWith("<svg") || trimmedHead.startsWith("<?xml"))
    && trimmedHead.includes("<svg")
    && !trimmedHead.includes("<html")
    && !trimmedHead.includes("<!doctype html")) {
    return "image/svg+xml";
  }
  return null;
}

function isCanvasBlank(canvas: HTMLCanvasElement): boolean {
  if (canvas.width < MIN_BACKGROUND_IMAGE_WIDTH || canvas.height < MIN_BACKGROUND_IMAGE_HEIGHT) {
    return true;
  }
  try {
    const context = canvas.getContext("2d");
    if (!context || typeof context.getImageData !== "function") return false;
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const totalPixels = canvas.width * canvas.height;
    // Sample up to ~20,000 pixels evenly to keep main-thread work fast on high-DPI canvases.
    const stepPixels = Math.max(1, Math.floor(totalPixels / 20_000));
    let hasVisiblePixel = false;
    for (let pixel = 0; pixel < totalPixels; pixel += stepPixels) {
      const alpha = data[pixel * 4 + 3];
      if (alpha > 0) {
        hasVisiblePixel = true;
        break;
      }
    }
    return !hasVisiblePixel;
  } catch {
    // Tainted canvas cannot be read via getImageData; toBlob will fail explicitly if cross-origin.
    return false;
  }
}

function normalizeUrl(value: string | undefined, baseUrl = document.baseURI) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:image/") || trimmed.startsWith("blob:")) return trimmed;
  try {
    return new URL(trimmed, baseUrl).href;
  } catch {
    return null;
  }
}

function addCandidate(candidates: ImageCandidate[], source: string, value: string | undefined, baseUrl: string) {
  const url = normalizeUrl(value, baseUrl);
  if (!url || candidates.some((candidate) => candidate.url === url)) return;
  candidates.push({ source, url });
}

function srcSetUrls(value: string | undefined) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim().split(/\s+/)[0])
    .filter(Boolean);
}

function collectImageCandidates(context: AnswerImageContext) {
  const candidates: ImageCandidate[] = [];
  const scope: ParentNode = context.card ?? document;
  const image = context.image;
  const baseUrl = image?.ownerDocument.baseURI ?? context.card?.ownerDocument.baseURI ?? document.baseURI;
  if (image) {
    addCandidate(candidates, "img.currentSrc", image.currentSrc, baseUrl);
    addCandidate(candidates, "img.src", image.src, baseUrl);
    addCandidate(candidates, "img.data-src", image.dataset.src, baseUrl);
    addCandidate(candidates, "img.data-original", image.dataset.original, baseUrl);
    addCandidate(candidates, "img.data-image", image.dataset.image, baseUrl);
    srcSetUrls(image.getAttribute("srcset") ?? undefined).forEach((url) => addCandidate(candidates, "img.srcset", url, baseUrl));
    image.parentElement?.querySelectorAll<HTMLSourceElement>("source").forEach((source) => {
      srcSetUrls(source.srcset).forEach((url) => addCandidate(candidates, "picture.source", url, baseUrl));
    });
  }

  scope.querySelectorAll<HTMLElement>("[data-answer-image],[data-image],[data-src]").forEach((element) => {
    addCandidate(candidates, `${element.tagName.toLowerCase()}.data-image`, element.dataset.image, baseUrl);
    addCandidate(candidates, `${element.tagName.toLowerCase()}.data-src`, element.dataset.src, baseUrl);
  });

  scope.querySelectorAll<HTMLElement>("[style*='background']").forEach((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < MIN_BACKGROUND_IMAGE_WIDTH || rect.height < MIN_BACKGROUND_IMAGE_HEIGHT) return;
    const view = element.ownerDocument.defaultView ?? window;
    const background = view.getComputedStyle(element).backgroundImage;
    for (const match of background.matchAll(/url\(["']?(.*?)["']?\)/g)) {
      addCandidate(candidates, `${element.tagName.toLowerCase()}.background-image`, match[1], baseUrl);
    }
  });
  return candidates;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("答卷图片转换失败"));
    reader.readAsDataURL(blob);
  });
}

async function canvasToBlob(canvas: HTMLCanvasElement) {
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("答卷图片无法转换为 PNG")), "image/png");
  });
}

async function rasterizeSvg(dataUrl: string) {
  const image = new Image();
  image.decoding = "async";
  image.src = dataUrl;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("SVG 答卷图片无法渲染"));
  });
  const width = image.naturalWidth || 900;
  const height = image.naturalHeight || 1200;
  const scale = Math.min(1, 1800 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建答卷图片转换画布");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvasToBlob(canvas);
}

async function imageElementToBlob(image: HTMLImageElement) {
  if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
    throw new Error("答卷图片尚未加载完成");
  }
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建答卷图片转换画布");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvasToBlob(canvas);
}

async function candidateToBlob(candidate: ImageCandidate, image: HTMLImageElement | null) {
  try {
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS)
      : undefined;
    const response = await fetch(candidate.url, { credentials: "include", signal });
    if (!response.ok) throw new Error(`图片请求返回 ${response.status}`);
    const contentLengthHeader = response.headers?.get("content-length");
    if (contentLengthHeader) {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_EXTRACTED_IMAGE_BYTES) {
        assertExtractedImageSize(declaredBytes);
      }
    }
    const contentType = response.headers?.get("content-type")?.toLowerCase() ?? "";
    if (contentType && (contentType.includes("text/html") || contentType.includes("application/json"))) {
      throw new Error(`图片请求返回了非图片内容（${contentType}）`);
    }
    const blob = await response.blob();
    if (blob.size > MAX_EXTRACTED_IMAGE_BYTES) {
      assertExtractedImageSize(blob.size);
    }
    const headBytes = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
    const detectedMime = detectImageMagicMime(headBytes);
    if (!detectedMime) {
      throw new Error("图片请求返回内容未通过图像文件头校验");
    }
    return blob;
  } catch (error) {
    const imageBaseUrl = image?.ownerDocument.baseURI ?? document.baseURI;
    if (image && candidate.url === normalizeUrl(image.currentSrc || image.src, imageBaseUrl)) {
      try {
        return await imageElementToBlob(image);
      } catch {
        // Some sites prevent canvas extraction; continue to the next source.
      }
    }
    throw error;
  }
}

async function extractRemoteImage(candidate: ImageCandidate, context: AnswerImageContext) {
  if (!/^https?:/i.test(candidate.url)) return null;
  const documentUrl = context.image?.ownerDocument.location.href
    ?? context.card?.ownerDocument.location.href
    ?? window.location.href;
  const result = await ipcRenderer.invoke("pipeline:read-target-image", {
    url: candidate.url,
    documentUrl
  }) as RemoteImageResult;
  if (
    !result?.dataUrl?.startsWith("data:image/")
    || /^data:image\/svg/i.test(result.dataUrl)
    || !/^[a-f0-9]{64}$/i.test(result.sha256)
    || !Number.isFinite(result.bytes)
    || result.bytes <= 0
  ) {
    throw new Error("主进程返回的答卷图片无效");
  }
  assertExtractedImageSize(result.bytes);
  return { ...result, source: `electron.network:${candidate.source}` };
}

async function sha256Bytes(bytes: Uint8Array) {
  try {
    if (window.crypto?.subtle) {
      const digest = await window.crypto.subtle.digest("SHA-256", bytes as BufferSource);
      return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // Non-secure HTTP pages use the isolated Electron main-process fallback.
  }
  return String(await ipcRenderer.invoke("pipeline:sha256", { bytes }));
}

function assertExtractedImageSize(bytes: number) {
  if (bytes > MAX_EXTRACTED_IMAGE_BYTES) {
    throw new Error(`答卷图片超过 ${Math.round(MAX_EXTRACTED_IMAGE_BYTES / 1024 / 1024)} MB 安全上限`);
  }
}

function selectFallbackAnswerCanvas(context: AnswerImageContext): HTMLCanvasElement | null {
  const scope: ParentNode = context.card ?? document;
  const explicitCanvas = scope.querySelector<HTMLCanvasElement>("canvas[data-answer-canvas], canvas[data-grading-answer-canvas]");
  if (explicitCanvas) return explicitCanvas;
  // 存在 <img> 答卷元素时严禁静默回退到未标注的覆盖批注 <canvas>，防止网络抖动时误把空白批注层当答卷批改。
  if (context.image) return null;
  return scope.querySelector<HTMLCanvasElement>("canvas");
}

export async function extractAnswerImage(context: AnswerImageContext): Promise<ExtractedImage> {
  const candidates = collectImageCandidates(context);
  let lastFailure: string | undefined;
  for (const candidate of candidates) {
    try {
      let blob = await candidateToBlob(candidate, context.image);
      let bytes = new Uint8Array(await blob.arrayBuffer());
      if (!bytes.length) throw new Error("提取出的答卷图片为空");
      let detectedMime = detectImageMagicMime(bytes);
      const sourceMimeType = (detectedMime || blob.type).toLowerCase();
      if (sourceMimeType === "image/svg+xml" || sourceMimeType === "image/svg") {
        blob = await rasterizeSvg(await blobToDataUrl(blob));
        bytes = new Uint8Array(await blob.arrayBuffer());
        detectedMime = detectImageMagicMime(bytes);
      }
      if (!detectedMime || detectedMime === "image/svg+xml") {
        throw new Error("提取出的答卷图片不是受支持的位图格式");
      }
      assertExtractedImageSize(bytes.byteLength);
      return {
        dataUrl: await blobToDataUrl(blob),
        mimeType: detectedMime,
        sha256: await sha256Bytes(bytes),
        source: candidate.source,
        bytes: bytes.byteLength
      };
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
      try {
        const remote = await extractRemoteImage(candidate, context);
        if (remote) return remote;
      } catch (remoteError) {
        // A target site may expose the same image through several channels.
        lastFailure = remoteError instanceof Error ? remoteError.message : String(remoteError);
      }
    }
  }

  const canvas = selectFallbackAnswerCanvas(context);
  if (canvas) {
    if (isCanvasBlank(canvas)) {
      lastFailure = lastFailure || "候选答卷画布为空白或尺寸过小";
    } else {
      const blob = await canvasToBlob(canvas);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!bytes.length) throw new Error("提取出的答卷画布图片为空");
      assertExtractedImageSize(bytes.byteLength);
      return {
        dataUrl: await blobToDataUrl(blob),
        mimeType: "image/png",
        sha256: await sha256Bytes(bytes),
        source: "canvas.toBlob",
        bytes: bytes.byteLength
      };
    }
  }
  const reason = lastFailure ? `；最后一次尝试失败原因：${lastFailure}` : "（页面上没有出现候选答卷图片来源）";
  throw new Error(`未找到可提取的学生作答图片（已尝试 ${candidates.length} 个候选来源${reason}）`);
}
