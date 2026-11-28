import { useEffect, useRef } from "react";
import type {
  ClipboardFileAccept,
  ClipboardFilePayload,
  ElectronHostBridge,
  ReadClipboardFilesResult
} from "../shared/electron.js";

function getNativeClipboardFileReader() {
  if (typeof window === "undefined") return undefined;
  const win = window as Window & { electronHost?: ElectronHostBridge; electronAPI?: ElectronHostBridge };
  const host = win.electronHost ?? win.electronAPI;
  return host?.readClipboardFiles;
}

export function hasNativeClipboardFileReader(): boolean {
  return typeof getNativeClipboardFileReader() === "function";
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp"
};

const DOCUMENT_MIME_BY_EXT: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown"
};

const handledNativePasteEvents = new WeakSet<Event>();

export function markPasteEventHandled(event: Event | { nativeEvent?: Event }): void {
  const native = "nativeEvent" in event && event.nativeEvent ? event.nativeEvent : (event as Event);
  handledNativePasteEvents.add(native);
}

export function isPasteEventHandled(event: Event): boolean {
  return event.defaultPrevented || handledNativePasteEvents.has(event);
}

export function inferFileExtension(fileName: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return match ? match[1]!.toLowerCase() : "";
}

export function isSupportedImageFile(file: File): boolean {
  if (file.type === "image/png" || file.type === "image/jpeg" || file.type === "image/webp") {
    return true;
  }
  const ext = inferFileExtension(file.name);
  return ext in IMAGE_MIME_BY_EXT;
}

export function isSupportedDocumentFile(file: File): boolean {
  const ext = inferFileExtension(file.name);
  if (ext in DOCUMENT_MIME_BY_EXT) return true;
  return (
    file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    || file.type === "application/pdf"
    || file.type === "text/plain"
    || file.type === "text/markdown"
  );
}

export function normalizeClipboardFile(file: File): File {
  const ext = inferFileExtension(file.name);
  const inferredType = IMAGE_MIME_BY_EXT[ext] ?? DOCUMENT_MIME_BY_EXT[ext];
  if (file.type && file.type !== "application/octet-stream") {
    return file;
  }
  if (!inferredType) return file;
  return new File([file], file.name, { type: inferredType, lastModified: file.lastModified });
}

export function filterFilesByAccept(
  rawFiles: File[],
  accept: ClipboardFileAccept,
  allowMultiple = true
): { files: File[]; rejectedNames: string[] } {
  const files: File[] = [];
  const rejectedNames: string[] = [];
  for (const raw of rawFiles) {
    const file = normalizeClipboardFile(raw);
    const allowed =
      accept === "image"
        ? isSupportedImageFile(file)
        : accept === "document"
          ? isSupportedDocumentFile(file)
          : isSupportedImageFile(file) || isSupportedDocumentFile(file);
    if (allowed) {
      files.push(file);
      if (!allowMultiple && files.length >= 1) break;
    } else {
      rejectedNames.push(file.name || "未命名文件");
    }
  }
  return { files, rejectedNames };
}

export function extractFilesFromDataTransfer(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return [];
  const collected: File[] = [];
  const seen = new Set<string>();
  const add = (file: File | null | undefined) => {
    if (!file) return;
    const key = `${file.name}:${file.size}:${file.lastModified}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(normalizeClipboardFile(file));
  };

  if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (const file of Array.from(dataTransfer.files)) {
      add(file);
    }
  }
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind === "file") {
        add(item.getAsFile());
      }
    }
  }
  return collected;
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const input = target as HTMLInputElement;
    const nonTextTypes = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
    return !nonTextTypes.has((input.type || "text").toLowerCase());
  }
  return false;
}

function clipboardPayloadToFile(payload: ClipboardFilePayload): File {
  const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], payload.name, { type: payload.mimeType });
}

export async function resolvePastedFiles(
  clipboardData: DataTransfer | null | undefined,
  options: {
    accept: ClipboardFileAccept;
    allowMultiple?: boolean;
    target?: EventTarget | null;
    readNativeClipboardFiles?: (request: {
      accept: ClipboardFileAccept;
      allowMultiple?: boolean;
    }) => Promise<ReadClipboardFilesResult>;
  }
): Promise<{ files: File[]; rejectedNames: string[]; fromNativeClipboard: boolean }> {
  const allowMultiple = options.allowMultiple ?? true;
  const domFiles = extractFilesFromDataTransfer(clipboardData);
  if (domFiles.length > 0) {
    const filtered = filterFilesByAccept(domFiles, options.accept, allowMultiple);
    return { ...filtered, fromNativeClipboard: false };
  }

  const plainText = clipboardData?.getData("text/plain") ?? "";
  if (plainText && isEditableElement(options.target ?? null)) {
    return { files: [], rejectedNames: [], fromNativeClipboard: false };
  }
  // If user is pasting plain text outside an input, there is no file in clipboard either unless empty.
  if (plainText.trim().length > 0) {
    return { files: [], rejectedNames: [], fromNativeClipboard: false };
  }

  const reader = options.readNativeClipboardFiles ?? getNativeClipboardFileReader();
  if (!reader) {
    return { files: [], rejectedNames: [], fromNativeClipboard: false };
  }

  try {
    const nativeResult = await reader({ accept: options.accept, allowMultiple });
    const files = (nativeResult.files ?? []).map(clipboardPayloadToFile);
    return {
      files: allowMultiple ? files : files.slice(0, 1),
      rejectedNames: nativeResult.rejectedNames ?? [],
      fromNativeClipboard: true
    };
  } catch {
    return { files: [], rejectedNames: [], fromNativeClipboard: true };
  }
}

export function formatRejectedClipboardHint(rejectedNames: string[], accept: ClipboardFileAccept): string {
  const names = rejectedNames.slice(0, 2).join("、");
  const suffix = rejectedNames.length > 2 ? ` 等 ${rejectedNames.length} 个文件` : "";
  if (accept === "image") {
    return `剪贴板中的「${names}${suffix}」不是支持的答卷图片格式（仅支持 PNG、JPG、WEBP，且不超过 25 MB）`;
  }
  if (accept === "document") {
    return `剪贴板中的「${names}${suffix}」不是支持的试卷文档格式（仅支持 DOCX、PDF、TXT、MD）`;
  }
  return `剪贴板中的「${names}${suffix}」格式不受支持（支持 PNG/JPG/WEBP 图片或 DOCX/PDF/TXT/MD 文档）`;
}

export interface UseWindowFilePasteOptions {
  enabled: boolean;
  accept: ClipboardFileAccept;
  allowMultiple?: boolean;
  shouldIgnoreEvent?: (event: ClipboardEvent) => boolean;
  onFiles: (files: File[]) => void;
  onRejected?: (message: string, rejectedNames: string[]) => void;
}

/**
 * Listens for window-level Ctrl+V paste events so teachers can simply click the window
 * and paste files copied in File Explorer or screenshots without focusing a tiny dropzone.
 * Plain text paste inside inputs/textareas is never intercepted.
 */
export function useWindowFilePaste(options: UseWindowFilePasteOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!options.enabled) return;
    let active = true;

    const handleWindowPaste = (event: ClipboardEvent) => {
      const current = optionsRef.current;
      if (!active || !current.enabled) return;
      if (isPasteEventHandled(event)) return;
      if (current.shouldIgnoreEvent?.(event)) return;

      const domFiles = extractFilesFromDataTransfer(event.clipboardData);
      if (domFiles.length > 0) {
        const { files, rejectedNames } = filterFilesByAccept(domFiles, current.accept, current.allowMultiple ?? true);
        if (files.length > 0) {
          event.preventDefault();
          markPasteEventHandled(event);
          current.onFiles(files);
        } else if (rejectedNames.length > 0) {
          queueMicrotask(() => {
            if (!active || !optionsRef.current.enabled || isPasteEventHandled(event)) return;
            markPasteEventHandled(event);
            optionsRef.current.onRejected?.(
              formatRejectedClipboardHint(rejectedNames, optionsRef.current.accept),
              rejectedNames
            );
          });
        }
        return;
      }

      const plainText = event.clipboardData?.getData("text/plain") ?? "";
      if (plainText.length > 0) {
        return;
      }

      if (!hasNativeClipboardFileReader()) {
        return;
      }

      markPasteEventHandled(event);
      void resolvePastedFiles(event.clipboardData, {
        accept: current.accept,
        allowMultiple: current.allowMultiple ?? true,
        target: event.target
      }).then(({ files, rejectedNames }) => {
        if (!active || !optionsRef.current.enabled) return;
        if (files.length > 0) {
          optionsRef.current.onFiles(files);
        } else if (rejectedNames.length > 0) {
          optionsRef.current.onRejected?.(
            formatRejectedClipboardHint(rejectedNames, optionsRef.current.accept),
            rejectedNames
          );
        }
      });
    };

    window.addEventListener("paste", handleWindowPaste);
    return () => {
      active = false;
      window.removeEventListener("paste", handleWindowPaste);
    };
  }, [options.enabled]);
}
