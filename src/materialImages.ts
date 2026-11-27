import type { ExtractedDocumentImage } from "../shared/types";
import { MAX_RUBRIC_MATERIAL_IMAGES } from "../shared/uiConstants";

export function materialImageFromBase64(image: ExtractedDocumentImage, id: string = crypto.randomUUID()) {
  const bytes = Uint8Array.from(atob(image.base64), (character) => character.charCodeAt(0));
  const file = new File([bytes], image.fileName, { type: image.mimeType });
  return { id, file, preview: URL.createObjectURL(file), source: "extracted" as const };
}

export function importedMaterialImages(images: ExtractedDocumentImage[], existingCount: number) {
  if (images.length && existingCount + images.length > MAX_RUBRIC_MATERIAL_IMAGES) {
    throw new Error(`每栏最多 ${MAX_RUBRIC_MATERIAL_IMAGES} 张图片。请移除多余图片或拆分文档，再重新导入。`);
  }
  return images.map((image) => materialImageFromBase64(image));
}
