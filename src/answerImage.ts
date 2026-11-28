const DEFAULT_DECODED_IMAGE_CACHE_CAPACITY = 64;

type ImageCtor = typeof Image;

type DecodedImageEntry = {
  image: HTMLImageElement;
  ctor: ImageCtor;
};

type InFlightDecode = {
  image: HTMLImageElement;
  ctor: ImageCtor;
  promise: Promise<void>;
  waiters: number;
};

const decodedImageCache = new Map<string, DecodedImageEntry>();
const inFlightDecodes = new Map<string, InFlightDecode>();

function currentImageCtor(): ImageCtor {
  return globalThis.Image;
}

function touchDecodedCache(url: string, entry: DecodedImageEntry, capacity = DEFAULT_DECODED_IMAGE_CACHE_CAPACITY): void {
  decodedImageCache.delete(url);
  decodedImageCache.set(url, entry);
  while (decodedImageCache.size > capacity) {
    const oldest = decodedImageCache.keys().next().value;
    if (oldest === undefined) break;
    decodedImageCache.delete(oldest);
  }
}

function getDecodedEntry(url: string): DecodedImageEntry | undefined {
  const entry = decodedImageCache.get(url);
  if (!entry) return undefined;
  if (entry.ctor !== currentImageCtor()) {
    decodedImageCache.delete(url);
    return undefined;
  }
  touchDecodedCache(url, entry);
  return entry;
}

export function isAnswerImageDecoded(url: string | undefined | null): boolean {
  if (!url) return false;
  return Boolean(getDecodedEntry(url));
}

export function clearDecodedAnswerImageCache(): void {
  decodedImageCache.clear();
  for (const entry of inFlightDecodes.values()) {
    entry.image.src = "";
  }
  inFlightDecodes.clear();
}

function acquireDecode(url: string): InFlightDecode {
  const ctor = currentImageCtor();
  const existing = inFlightDecodes.get(url);
  if (existing && existing.ctor === ctor) {
    existing.waiters += 1;
    return existing;
  }

  const image = new ctor();
  const entry: InFlightDecode = {
    image,
    ctor,
    waiters: 1,
    promise: Promise.resolve()
  };

  image.src = url;
  entry.promise = Promise.resolve(image.decode()).then(
    () => {
      if (inFlightDecodes.get(url) === entry) {
        inFlightDecodes.delete(url);
      }
      if (entry.ctor === currentImageCtor()) {
        touchDecodedCache(url, { image, ctor: entry.ctor });
      }
    },
    () => {
      if (inFlightDecodes.get(url) === entry) {
        inFlightDecodes.delete(url);
      }
      throw new Error("答卷图片加载失败，请重试");
    }
  );
  // Prevent unhandled rejection when all waiters abort before decode settles.
  void entry.promise.catch(() => undefined);

  inFlightDecodes.set(url, entry);
  return entry;
}

/** Decode before changing the displayed record, so its image and score switch together. */
export function prepareAnswerImage(url: string, signal: AbortSignal): Promise<void> {
  if (!url) return Promise.resolve();
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  if (getDecodedEntry(url)) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const shared = acquireDecode(url);
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      shared.waiters = Math.max(0, shared.waiters - 1);
      if (shared.waiters === 0 && inFlightDecodes.get(url) === shared) {
        inFlightDecodes.delete(url);
        shared.image.src = "";
      }
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };

    signal.addEventListener("abort", onAbort, { once: true });

    shared.promise.then(
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        shared.waiters = Math.max(0, shared.waiters - 1);
        resolve();
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        shared.waiters = Math.max(0, shared.waiters - 1);
        reject(error);
      }
    );
  });
}

/** Silently warm and decode an image into the bounded LRU without surfacing errors. */
export function prefetchAnswerImage(url: string | undefined | null, signal?: AbortSignal): Promise<void> {
  if (!url) return Promise.resolve();
  if (signal?.aborted) return Promise.resolve();
  if (getDecodedEntry(url)) return Promise.resolve();
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", forwardAbort, { once: true });
  return prepareAnswerImage(url, controller.signal)
    .catch(() => undefined)
    .finally(() => {
      signal?.removeEventListener("abort", forwardAbort);
    });
}
