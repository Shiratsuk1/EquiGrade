/** Decode before changing the displayed record, so its image and score switch together. */
export function prepareAnswerImage(url: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const image = new Image();
    const abort = () => { image.src = ""; reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    image.src = url;
    void image.decode().then(resolve, () => reject(new Error("答卷图片加载失败，请重试")))
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
