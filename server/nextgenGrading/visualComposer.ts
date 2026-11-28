import sharp from "sharp";
import { MAX_IMAGE_BYTES } from "../../shared/uiConstants.js";
import { getSubjectPack, resolveRubricProfile } from "../../shared/types.js";
import type { PaperStyle, Rubric, SubquestionRubric } from "../../shared/types.js";
import type { NextGenBlindPerception, NextGenBlindRegion } from "./schemas.js";
import type {
  ComposedSubquestionVisual,
  ComposedVisualBundle,
  NextGenImageAsset,
  Stage1ViewportPreparation,
  StrikeThroughAnalysis
} from "./types.js";

const FLAT_STRIP_MAX_HEIGHT_PX = 240;
const MIN_TARGET_CROP_SHORT_SIDE_PX = 245;
const MAX_UPSCALED_WIDTH_PX = 1600;
const MAX_UPSCALED_HEIGHT_PX = 1200;
const ANCHOR_MAP_MAX_DIMENSION_PX = 1600;
const COLLAGE_MAX_WIDTH_PX = 1600;
const MAX_BATCH_PRIOR_ENTRIES = 32;
const MAX_SAMPLES_PER_SLOT = 15;

type NormalizedBox = [number, number, number, number];

interface BatchTemplateEntry {
  updatedAt: number;
  samplesBySubquestion: Map<string, NormalizedBox[]>;
}

const batchSlotPriorStore = new Map<string, BatchTemplateEntry>();

function batchKey(rubric: Rubric, width: number, height: number): string {
  const aspectBucket = Math.round((width / Math.max(1, height)) * 10);
  return `${rubric.title.trim()}::v${rubric.version}::${rubric.questionType}::ar${aspectBucket}`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]!
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export function clearBatchSlotPriorCacheForTests(): void {
  batchSlotPriorStore.clear();
}

function isValidNormalizedBox(box: NormalizedBox | undefined | null): box is NormalizedBox {
  if (!box) return false;
  const [x1, y1, x2, y2] = box;
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  return Number.isFinite(w) && Number.isFinite(h) && w >= 12 && h >= 8;
}

function normalizeBoxOrder(box: NormalizedBox): NormalizedBox {
  const x1 = Math.max(0, Math.min(1000, Math.min(box[0], box[2])));
  const y1 = Math.max(0, Math.min(1000, Math.min(box[1], box[3])));
  const x2 = Math.max(0, Math.min(1000, Math.max(box[0], box[2])));
  const y2 = Math.max(0, Math.min(1000, Math.max(box[1], box[3])));
  return [x1, y1, x2, y2];
}

function transposeNormalizedBox(box: NormalizedBox): NormalizedBox {
  return [box[1], box[0], box[3], box[2]];
}

export function resolveEffectivePaperStyle(rubric: Rubric): PaperStyle {
  if (rubric.paperStyle) return rubric.paperStyle;
  const subStyle = rubric.subquestions.find((sq) => Boolean(sq.paperStyle))?.paperStyle;
  if (subStyle) return subStyle;
  const profile = resolveRubricProfile(rubric);
  if (profile.isExplicitMultiSubject) {
    return profile.subjectPack.defaultPaperStyleByParadigm?.[profile.gradingParadigm] ?? "blank";
  }
  return "blank";
}

function isDiagramSubquestion(
  sq: SubquestionRubric,
  region?: NextGenBlindRegion,
  rubric?: Rubric
): boolean {
  if (rubric?.gradingParadigm === "visual_diagram") return true;
  if (region?.structureSlots?.kind === "diagram") return true;
  if (sq.scorePoints.some((p) => p.pointKind === "diagram_feature")) return true;
  const joinedRef = sq.finalAnswers.map((a) => a.expression).join(" ");
  const joinedDesc = `${sq.title} ${sq.scorePoints.map((p) => `${p.title} ${p.description} ${p.expected}`).join(" ")}`;
  if (/图像|作图|连线|描点|光路|力图|电路图/.test(joinedDesc) && !/^[A-G\s]+$/i.test(joinedRef.trim())) {
    return true;
  }
  if (rubric?.subject && rubric.subject !== "physics") {
    const keywords = getSubjectPack(rubric.subject).diagramKeywords ?? [];
    if (keywords.length > 0 && keywords.some((kw) => joinedDesc.includes(kw)) && !/^[A-G\s]+$/i.test(joinedRef.trim())) {
      return true;
    }
  }
  return false;
}

function resolveChoiceDomainRegex(sq: SubquestionRubric, rubric?: Rubric): RegExp {
  const patternStr =
    sq.choiceDomainPattern
    ?? (rubric?.subject && rubric.subject !== "physics"
      ? getSubjectPack(rubric.subject).verifierPolicy.defaultChoiceDomainPattern
      : undefined);
  if (patternStr) {
    try {
      return new RegExp(patternStr, "i");
    } catch {
      // Fall back to default physics choice regex
    }
  }
  return /^[A-F]{1,6}$/i;
}

function isChoiceSubquestion(
  sq: SubquestionRubric,
  region?: NextGenBlindRegion,
  rubric?: Rubric
): boolean {
  if (isDiagramSubquestion(sq, region, rubric)) return false;
  if (
    rubric?.gradingParadigm === "visual_diagram"
    || rubric?.gradingParadigm === "point_matching"
    || rubric?.gradingParadigm === "rubric_band_essay"
  ) {
    return false;
  }
  if (region?.structureSlots?.kind === "choice_set") return true;
  const choiceRegex = resolveChoiceDomainRegex(sq, rubric);
  return sq.finalAnswers.length > 0 && sq.finalAnswers.every((a) => choiceRegex.test(a.expression.trim()));
}

function recordHighConfidenceSlotBox(key: string, subquestionId: string, box: NormalizedBox): void {
  let entry = batchSlotPriorStore.get(key);
  if (!entry) {
    if (batchSlotPriorStore.size >= MAX_BATCH_PRIOR_ENTRIES) {
      const oldestKey = [...batchSlotPriorStore.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0]?.[0];
      if (oldestKey) batchSlotPriorStore.delete(oldestKey);
    }
    entry = { updatedAt: Date.now(), samplesBySubquestion: new Map() };
    batchSlotPriorStore.set(key, entry);
  }
  entry.updatedAt = Date.now();
  const list = entry.samplesBySubquestion.get(subquestionId) ?? [];
  list.push(normalizeBoxOrder(box));
  if (list.length > MAX_SAMPLES_PER_SLOT) list.shift();
  entry.samplesBySubquestion.set(subquestionId, list);
}

function getMedianPriorSlotBox(key: string, subquestionId: string): NormalizedBox | null {
  const list = batchSlotPriorStore.get(key)?.samplesBySubquestion.get(subquestionId);
  if (!list || list.length === 0) return null;
  return [
    median(list.map((b) => b[0])),
    median(list.map((b) => b[1])),
    median(list.map((b) => b[2])),
    median(list.map((b) => b[3]))
  ];
}

function unionNormalizedBoxes(boxes: NormalizedBox[]): NormalizedBox {
  const ordered = boxes.map(normalizeBoxOrder);
  return [
    Math.min(...ordered.map((b) => b[0])),
    Math.min(...ordered.map((b) => b[1])),
    Math.max(...ordered.map((b) => b[2])),
    Math.max(...ordered.map((b) => b[3]))
  ];
}

function evenPartitionFallbackBox(index: number, total: number, isFlatStrip: boolean): NormalizedBox {
  if (total <= 1) return [0, 0, 1000, 1000];
  if (isFlatStrip) {
    const step = 1000 / total;
    const x1 = Math.max(0, Math.round(index * step - step * 0.08));
    const x2 = Math.min(1000, Math.round((index + 1) * step + step * 0.08));
    return [x1, 0, x2, 1000];
  }
  const step = 1000 / total;
  const y1 = Math.max(0, Math.round(index * step - step * 0.08));
  const y2 = Math.min(1000, Math.round((index + 1) * step + step * 0.08));
  return [0, y1, 1000, y2];
}

export function normalizedBoxToPixelRegion(
  box: NormalizedBox,
  imageWidth: number,
  imageHeight: number
): [number, number, number, number] {
  const [nx1, ny1, nx2, ny2] = normalizeBoxOrder(box);
  const left = Math.max(0, Math.min(imageWidth - 1, Math.round((nx1 / 1000) * imageWidth)));
  const top = Math.max(0, Math.min(imageHeight - 1, Math.round((ny1 / 1000) * imageHeight)));
  const right = Math.max(left + 1, Math.min(imageWidth, Math.round((nx2 / 1000) * imageWidth)));
  const bottom = Math.max(top + 1, Math.min(imageHeight, Math.round((ny2 / 1000) * imageHeight)));
  return [left, top, right - left, bottom - top];
}

function hasStackedMultiRowSlots(
  allBoxes: ReadonlyArray<{ subquestionId: string; box: NormalizedBox }>,
  imageHeight: number
): boolean {
  if (imageHeight < 115 || allBoxes.length < 2) return false;
  const ordered = allBoxes.map((item) => normalizeBoxOrder(item.box));
  for (let i = 0; i < ordered.length; i += 1) {
    const a = ordered[i]!;
    const aW = a[2] - a[0];
    const aH = a[3] - a[1];
    if (aW < 20 || aH > 620) continue;
    const aCenterY = (a[1] + a[3]) / 2;
    for (let j = i + 1; j < ordered.length; j += 1) {
      const b = ordered[j]!;
      const bW = b[2] - b[0];
      const bH = b[3] - b[1];
      if (bW < 20 || bH > 620) continue;
      const overlapX = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
      if (overlapX < Math.min(aW, bW) * 0.35) continue;
      const bCenterY = (b[1] + b[3]) / 2;
      if (Math.abs(aCenterY - bCenterY) >= 260) {
        return true;
      }
    }
  }
  return false;
}

export function computeSafeNextGenPixelBox(params: {
  targetBox: NormalizedBox;
  allBoxes: ReadonlyArray<{ subquestionId: string; box: NormalizedBox }>;
  subquestionId: string;
  imageWidth: number;
  imageHeight: number;
  expansionMultiplier?: number;
}): { left: number; top: number; width: number; height: number } {
  const { targetBox, allBoxes, subquestionId, imageWidth, imageHeight } = params;
  const mult = params.expansionMultiplier ?? 1;
  const isFlatStrip =
    imageHeight <= FLAT_STRIP_MAX_HEIGHT_PX
    && !hasStackedMultiRowSlots(allBoxes, imageHeight);
  const [nx1, ny1, nx2, ny2] = normalizeBoxOrder(targetBox);

  const rawLeft = (nx1 / 1000) * imageWidth;
  const rawRight = (nx2 / 1000) * imageWidth;
  const rawTop = (ny1 / 1000) * imageHeight;
  const rawBottom = (ny2 / 1000) * imageHeight;

  const padX = Math.round(Math.max(52, imageWidth * (isFlatStrip ? 0.065 : 0.055)) * mult);
  const padY = Math.round(Math.max(28, imageHeight * 0.045) * mult);

  let left = Math.max(0, Math.floor(rawLeft - padX));
  let right = Math.min(imageWidth, Math.ceil(rawRight + padX));

  // Neighbor-aware horizontal guard for subquestions on the same visual row
  const targetCenterY = (ny1 + ny2) / 2;
  const targetHeightN = Math.max(40, ny2 - ny1);
  const sameRowNeighbors = allBoxes
    .filter((other) => other.subquestionId !== subquestionId)
    .map((other) => ({ id: other.subquestionId, box: normalizeBoxOrder(other.box) }))
    .filter((other) => {
      const otherCenterY = (other.box[1] + other.box[3]) / 2;
      return Math.abs(otherCenterY - targetCenterY) <= Math.max(targetHeightN, other.box[3] - other.box[1]) * 0.75;
    });

  const leftNeighbors = sameRowNeighbors.filter((n) => n.box[2] <= nx1 + 25);
  if (leftNeighbors.length > 0 && mult <= 1.1) {
    const nearestLeftRightPx = (Math.max(...leftNeighbors.map((n) => n.box[2])) / 1000) * imageWidth;
    if (nearestLeftRightPx < rawLeft) {
      const safeFence = Math.floor((nearestLeftRightPx + rawLeft) / 2) - 8;
      left = Math.max(left, Math.max(0, Math.min(Math.floor(rawLeft) - 12, safeFence)));
    }
  }

  const rightNeighbors = sameRowNeighbors.filter((n) => n.box[0] >= nx2 - 25);
  if (rightNeighbors.length === 0 && isFlatStrip) {
    // Last blank on a flat strip: extend generously toward right edge to prevent clipping trailing digits/units
    right = Math.min(imageWidth, Math.max(right, Math.ceil(rawRight + imageWidth * 0.14 * mult)));
  } else if (rightNeighbors.length > 0 && mult <= 1.1) {
    const nearestRightLeftPx = (Math.min(...rightNeighbors.map((n) => n.box[0])) / 1000) * imageWidth;
    if (nearestRightLeftPx > rawRight) {
      const safeFence = Math.ceil((rawRight + nearestRightLeftPx) / 2) + 10;
      right = Math.min(right, Math.min(imageWidth, Math.max(Math.ceil(rawRight) + 20, safeFence)));
    }
  }

  let top: number;
  let bottom: number;
  if (isFlatStrip) {
    // Hard invariant: flat answer strips ALWAYS keep 100% vertical height (0..imageHeight)
    top = 0;
    bottom = imageHeight;
  } else {
    top = Math.max(0, Math.floor(rawTop - padY));
    bottom = Math.min(imageHeight, Math.ceil(rawBottom + padY));

    // Neighbor-aware vertical guard for stacked subquestions sharing a column on multi-row cards
    const targetWidthN = Math.max(40, nx2 - nx1);
    const sameColNeighbors = allBoxes
      .filter((other) => other.subquestionId !== subquestionId)
      .map((other) => ({ id: other.subquestionId, box: normalizeBoxOrder(other.box) }))
      .filter((other) => {
        const overlapX = Math.min(nx2, other.box[2]) - Math.max(nx1, other.box[0]);
        return overlapX >= Math.min(targetWidthN, Math.max(40, other.box[2] - other.box[0])) * 0.3;
      });

    if (mult <= 1.1) {
      const aboveNeighbors = sameColNeighbors.filter((n) => n.box[3] <= ny1 + 25);
      if (aboveNeighbors.length > 0) {
        const nearestAboveBottomPx = (Math.max(...aboveNeighbors.map((n) => n.box[3])) / 1000) * imageHeight;
        if (nearestAboveBottomPx < rawTop) {
          const safeTopFence = Math.floor((nearestAboveBottomPx + rawTop) / 2) - 4;
          top = Math.max(top, Math.max(0, Math.min(Math.floor(rawTop) - 10, safeTopFence)));
        }
      }

      const belowNeighbors = sameColNeighbors.filter((n) => n.box[1] >= ny2 - 25);
      if (belowNeighbors.length > 0) {
        const nearestBelowTopPx = (Math.min(...belowNeighbors.map((n) => n.box[1])) / 1000) * imageHeight;
        if (nearestBelowTopPx > rawBottom) {
          const safeBottomFence = Math.ceil((rawBottom + nearestBelowTopPx) / 2) + 4;
          bottom = Math.min(bottom, Math.min(imageHeight, Math.max(Math.ceil(rawBottom) + 12, safeBottomFence)));
        }
      }

      // Preserve at least 86px height on multi-row cards when space permits so crops stay in clean 2x Lanczos3 band
      if (bottom - top < 86 && imageHeight >= 180) {
        if (belowNeighbors.length > 0 && aboveNeighbors.length === 0) {
          top = Math.max(0, bottom - 86);
        } else if (aboveNeighbors.length > 0 && belowNeighbors.length === 0) {
          bottom = Math.min(imageHeight, top + 86);
        }
      }
    }
  }

  const width = Math.max(16, Math.min(imageWidth - left, right - left));
  const height = Math.max(16, Math.min(imageHeight - top, bottom - top));
  return { left, top, width, height };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const ANCHOR_PALETTE = [
  "#0e9f98",
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#dc2626",
  "#059669"
] as const;

interface AnchorRenderBox {
  index: number;
  subquestionId: string;
  printedPixelBox?: { left: number; top: number; width: number; height: number };
  inkPixelBox?: { left: number; top: number; width: number; height: number };
}

function normalizedBoxToExactPixelBox(
  box: NormalizedBox,
  imageWidth: number,
  imageHeight: number
): { left: number; top: number; width: number; height: number } {
  const [left, top, width, height] = normalizedBoxToPixelRegion(box, imageWidth, imageHeight);
  return { left, top, width, height };
}

function computeTightSmallCropPixelBox(params: {
  printedSlotBox?: NormalizedBox;
  inkBoundingBox?: NormalizedBox;
  fallbackSourceBox: NormalizedBox;
  allBoxes: ReadonlyArray<{ subquestionId: string; box: NormalizedBox }>;
  subquestionId: string;
  imageWidth: number;
  imageHeight: number;
  isFlatStrip: boolean;
  isDiagram: boolean;
  usedBatchPriorFallback: boolean;
}): { left: number; top: number; width: number; height: number } {
  const {
    printedSlotBox,
    inkBoundingBox,
    fallbackSourceBox,
    allBoxes,
    subquestionId,
    imageWidth,
    imageHeight,
    isFlatStrip,
    isDiagram,
    usedBatchPriorFallback
  } = params;

  const anchorBox = (!isDiagram && inkBoundingBox && isValidNormalizedBox(inkBoundingBox))
    ? normalizeBoxOrder(inkBoundingBox)
    : normalizeBoxOrder(printedSlotBox && isValidNormalizedBox(printedSlotBox) ? printedSlotBox : fallbackSourceBox);
  const anchorHeightNorm = anchorBox[3] - anchorBox[1];

  // Keep protective full-height strip expansion when coordinates are fallback priors or degenerate thin lines (<22% height)
  if (usedBatchPriorFallback || (isFlatStrip && anchorHeightNorm < 220)) {
    return computeSafeNextGenPixelBox({
      targetBox: fallbackSourceBox,
      allBoxes,
      subquestionId,
      imageWidth,
      imageHeight,
      expansionMultiplier: 1
    });
  }

  const rawLeft = (anchorBox[0] / 1000) * imageWidth;
  const rawTop = (anchorBox[1] / 1000) * imageHeight;
  const rawRight = (anchorBox[2] / 1000) * imageWidth;
  const rawBottom = (anchorBox[3] / 1000) * imageHeight;

  const padX = Math.max(16, Math.round(imageWidth * 0.02));
  const padY = Math.max(8, Math.round(imageHeight * 0.06));

  let left = Math.max(0, Math.floor(rawLeft - padX));
  let right = Math.min(imageWidth, Math.ceil(rawRight + padX));
  let top = Math.max(0, Math.floor(rawTop - padY));
  let bottom = Math.min(imageHeight, Math.ceil(rawBottom + padY));

  if (isFlatStrip && bottom - top >= imageHeight * 0.88) {
    top = 0;
    bottom = imageHeight;
  }

  // Neighbor fence guard so tight crops never swallow adjacent subquestions
  const targetCenterY = (anchorBox[1] + anchorBox[3]) / 2;
  const targetHeightN = Math.max(40, anchorBox[3] - anchorBox[1]);
  const sameRowNeighbors = allBoxes
    .filter((other) => other.subquestionId !== subquestionId)
    .map((other) => normalizeBoxOrder(other.box))
    .filter((box) => Math.abs((box[1] + box[3]) / 2 - targetCenterY) <= Math.max(targetHeightN, box[3] - box[1]) * 0.75);

  const leftNeighbors = sameRowNeighbors.filter((b) => b[2] <= anchorBox[0] + 15);
  if (leftNeighbors.length > 0) {
    const nearestLeftRightPx = (Math.max(...leftNeighbors.map((b) => b[2])) / 1000) * imageWidth;
    if (nearestLeftRightPx < rawLeft) {
      const safeFence = Math.floor((nearestLeftRightPx + rawLeft) / 2);
      left = Math.max(left, Math.max(0, Math.min(Math.floor(rawLeft), safeFence)));
    }
  }

  const rightNeighbors = sameRowNeighbors.filter((b) => b[0] >= anchorBox[2] - 15);
  if (rightNeighbors.length > 0) {
    const nearestRightLeftPx = (Math.min(...rightNeighbors.map((b) => b[0])) / 1000) * imageWidth;
    if (nearestRightLeftPx > rawRight) {
      const safeFence = Math.ceil((rawRight + nearestRightLeftPx) / 2);
      right = Math.min(right, Math.min(imageWidth, Math.max(Math.ceil(rawRight), safeFence)));
    }
  }

  return {
    left,
    top,
    width: Math.max(16, Math.min(imageWidth - left, right - left)),
    height: Math.max(16, Math.min(imageHeight - top, bottom - top))
  };
}

export interface DecodedPageContext {
  rawBuffer: Buffer;
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
  inkMask: ForegroundInkMask | null;
}

function sharpFromDecodedOrBuffer(
  imageBuffer: Buffer,
  decodedPage?: DecodedPageContext | null
): ReturnType<typeof sharp> {
  if (decodedPage) {
    return sharp(decodedPage.rawBuffer, {
      raw: {
        width: decodedPage.width,
        height: decodedPage.height,
        channels: decodedPage.channels
      }
    });
  }
  return sharp(imageBuffer);
}

async function renderAnchorMapWebp(params: {
  imageBuffer: Buffer;
  decodedPage?: DecodedPageContext | null;
  imageWidth: number;
  imageHeight: number;
  boxes: ReadonlyArray<AnchorRenderBox>;
  showLegend?: boolean;
}): Promise<Buffer> {
  const { imageBuffer, decodedPage, imageWidth, imageHeight, boxes, showLegend = true } = params;
  const hasVisibleBoxes = boxes.some((b) => b.printedPixelBox || b.inkPixelBox);
  if (!hasVisibleBoxes) {
    return imageBuffer;
  }

  const slotStrokeWidth = Math.max(1.5, Math.min(2.5, Math.round(Math.min(imageWidth, imageHeight) * 0.004 * 10) / 10));
  const inkStrokeWidth = Math.max(2, Math.min(3, slotStrokeWidth + 0.5));
  const legendH = showLegend ? 24 : 0;
  const tagFontSize = Math.max(10, Math.min(13, Math.round(Math.min(imageWidth, imageHeight) * 0.08)));
  const tagHeight = tagFontSize + 5;
  const hasTopRedLabel = boxes.some((b) => Boolean(b.inkPixelBox));
  const needsExtraTopPad = !showLegend
    ? boxes.some((b) => Math.min(b.printedPixelBox?.top ?? imageHeight, b.inkPixelBox?.top ?? imageHeight) < tagHeight + 2)
    : false;
  const extraRedBadgeBand = showLegend && hasTopRedLabel ? tagHeight + 2 : 0;
  const headerPad = legendH > 0 ? legendH + extraRedBadgeBand : (needsExtraTopPad ? tagHeight + 4 : 0);
  const canvasHeight = imageHeight + headerPad;

  const svgParts: string[] = [];
  if (legendH > 0) {
    const legendFontSize = Math.max(10, Math.min(12, Math.round(imageWidth * 0.018)));
    svgParts.push(
      `<rect x="0" y="0" width="${imageWidth}" height="${legendH}" fill="#0f172a" />`,
      `<text x="10" y="${Math.round(legendH * 0.68)}" font-family="Arial, sans-serif" font-size="${legendFontSize}" font-weight="bold" fill="#f8fafc">Blue dashed = printedSlotBox | Red solid = inkBoundingBox</text>`
    );
    if (extraRedBadgeBand > 0) {
      svgParts.push(`<rect x="0" y="${legendH}" width="${imageWidth}" height="${extraRedBadgeBand}" fill="#ffffff" />`);
    }
  }

  for (const { subquestionId, printedPixelBox, inkPixelBox } of boxes) {
    if (printedPixelBox) {
      const sx = printedPixelBox.left;
      const sy = printedPixelBox.top + headerPad;
      const sw = Math.max(4, printedPixelBox.width);
      const sh = Math.max(4, printedPixelBox.height);
      const sLabel = `S:${subquestionId}`;
      const sTagW = Math.max(26, sLabel.length * Math.round(tagFontSize * 0.62) + 8);
      const sTagX = Math.max(1, Math.min(imageWidth - sTagW - 1, sx));
      const sTagY = Math.max(headerPad + 1, sy);
      svgParts.push(
        `<rect x="${sx + 0.5}" y="${sy + 0.5}" width="${Math.max(3, sw - 1)}" height="${Math.max(3, sh - 1)}" fill="none" stroke="#2563eb" stroke-width="${slotStrokeWidth}" stroke-dasharray="6,3" />`,
        `<rect x="${sTagX}" y="${sTagY}" width="${sTagW}" height="${tagHeight}" fill="#2563eb" fill-opacity="0.92" />`,
        `<text x="${sTagX + 4}" y="${sTagY + tagFontSize + 1}" font-family="Arial, sans-serif" font-size="${tagFontSize}" font-weight="bold" fill="#ffffff">${escapeXml(sLabel)}</text>`
      );
    }

    if (inkPixelBox) {
      const ix = inkPixelBox.left;
      const iy = inkPixelBox.top + headerPad;
      const iw = Math.max(4, inkPixelBox.width);
      const ih = Math.max(4, inkPixelBox.height);
      const iLabel = `${subquestionId}`;
      const iTagW = Math.max(18, iLabel.length * Math.round(tagFontSize * 0.62) + 8);
      const iTagX = Math.max(1, Math.min(imageWidth - iTagW - 1, ix));
      const iTagY = Math.max(legendH + 1, iy - tagHeight);
      svgParts.push(
        `<rect x="${ix}" y="${iy}" width="${iw}" height="${ih}" fill="none" stroke="#dc2626" stroke-width="${inkStrokeWidth}" />`,
        `<rect x="${iTagX}" y="${iTagY}" width="${iTagW}" height="${tagHeight}" fill="#dc2626" fill-opacity="0.95" />`,
        `<text x="${iTagX + 4}" y="${iTagY + tagFontSize + 1}" font-family="Arial, sans-serif" font-size="${tagFontSize}" font-weight="bold" fill="#ffffff">${escapeXml(iLabel)}</text>`
      );
    }
  }

  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${canvasHeight}" viewBox="0 0 ${imageWidth} ${canvasHeight}">${svgParts.join("")}</svg>`,
    "utf8"
  );

  const basePipeline = headerPad > 0
    ? sharpFromDecodedOrBuffer(imageBuffer, decodedPage).extend({
        top: headerPad,
        bottom: 0,
        left: 0,
        right: 0,
        background: { r: 255, g: 255, b: 255 }
      })
    : sharpFromDecodedOrBuffer(imageBuffer, decodedPage);

  let rendered: Buffer;
  if (imageWidth > ANCHOR_MAP_MAX_DIMENSION_PX || canvasHeight > ANCHOR_MAP_MAX_DIMENSION_PX) {
    const composited = await basePipeline
      .composite([{ input: svg, top: 0, left: 0 }])
      .raw()
      .toBuffer({ resolveWithObject: true });
    rendered = await sharp(composited.data, {
      raw: { width: composited.info.width, height: composited.info.height, channels: composited.info.channels }
    })
      .resize({
        width: ANCHOR_MAP_MAX_DIMENSION_PX,
        height: ANCHOR_MAP_MAX_DIMENSION_PX,
        fit: "inside",
        withoutEnlargement: true
      })
      .webp({ quality: 85 })
      .toBuffer();
  } else {
    rendered = await basePipeline
      .composite([{ input: svg, top: 0, left: 0 }])
      .webp({ quality: 85 })
      .toBuffer();
  }

  return rendered.length <= MAX_IMAGE_BYTES ? rendered : imageBuffer;
}

async function extractAndUpscaleCrop(params: {
  imageBuffer: Buffer;
  decodedPage?: DecodedPageContext | null;
  pixelBox: { left: number; top: number; width: number; height: number };
  skipUpscale?: boolean;
}): Promise<{ buffer: Buffer; upscaleFactor: number; outputWidth: number; outputHeight: number }> {
  const { imageBuffer, decodedPage, pixelBox, skipUpscale = false } = params;
  const shortSide = Math.min(pixelBox.width, pixelBox.height);
  let upscaleFactor = 1;
  if (!skipUpscale) {
    if (shortSide < 85) upscaleFactor = 3;
    else if (shortSide < MIN_TARGET_CROP_SHORT_SIDE_PX) upscaleFactor = 2;

    while (
      upscaleFactor > 1
      && (pixelBox.width * upscaleFactor > MAX_UPSCALED_WIDTH_PX || pixelBox.height * upscaleFactor > MAX_UPSCALED_HEIGHT_PX)
    ) {
      upscaleFactor -= 1;
    }
  }

  let outputWidth = pixelBox.width * upscaleFactor;
  let outputHeight = pixelBox.height * upscaleFactor;

  let pipeline = sharpFromDecodedOrBuffer(imageBuffer, decodedPage).extract({
    left: pixelBox.left,
    top: pixelBox.top,
    width: pixelBox.width,
    height: pixelBox.height
  });

  if (upscaleFactor > 1) {
    pipeline = pipeline.resize(outputWidth, outputHeight, {
      kernel: sharp.kernel.lanczos3,
      fit: "fill"
    }).sharpen({ sigma: 0.7 });
  } else if (outputWidth > MAX_UPSCALED_WIDTH_PX || outputHeight > MAX_UPSCALED_HEIGHT_PX) {
    const scaleDown = Math.min(MAX_UPSCALED_WIDTH_PX / outputWidth, MAX_UPSCALED_HEIGHT_PX / outputHeight);
    outputWidth = Math.max(1, Math.round(outputWidth * scaleDown));
    outputHeight = Math.max(1, Math.round(outputHeight * scaleDown));
    pipeline = pipeline.resize(outputWidth, outputHeight, {
      kernel: sharp.kernel.lanczos3,
      fit: "inside",
      withoutEnlargement: true
    });
  }

  const buffer = await pipeline.webp({ quality: 88 }).toBuffer();
  if (buffer.length > MAX_IMAGE_BYTES) {
    const fallback = await sharpFromDecodedOrBuffer(imageBuffer, decodedPage)
      .extract(pixelBox)
      .webp({ quality: 82 })
      .toBuffer();
    return {
      buffer: fallback,
      upscaleFactor: 1,
      outputWidth: pixelBox.width,
      outputHeight: pixelBox.height
    };
  }
  return { buffer, upscaleFactor, outputWidth, outputHeight };
}

function resolveRegionTargetBox(params: {
  subquestionId: string;
  subquestionIndex: number;
  totalSubquestions: number;
  region: NextGenBlindRegion | undefined;
  priorKey: string;
  isFlatStrip: boolean;
}): { box: NormalizedBox; usedBatchPriorFallback: boolean } {
  const { subquestionId, subquestionIndex, totalSubquestions, region, priorKey, isFlatStrip } = params;
  const candidateBoxes: NormalizedBox[] = [];

  if (region) {
    if (isValidNormalizedBox(region.printedSlotBox)) {
      candidateBoxes.push(region.printedSlotBox);
    }
    if (region.hasHandwrittenInk && isValidNormalizedBox(region.inkBoundingBox)) {
      candidateBoxes.push(region.inkBoundingBox);
    }
    for (const seg of region.inkSegments) {
      if (seg.layer !== "printed_artifact" && isValidNormalizedBox(seg.box)) {
        candidateBoxes.push(seg.box);
      }
    }
  }

  if (candidateBoxes.length > 0) {
    return {
      box: unionNormalizedBoxes(candidateBoxes),
      usedBatchPriorFallback: false
    };
  }

  const priorBox = getMedianPriorSlotBox(priorKey, subquestionId);
  if (priorBox) {
    return {
      box: priorBox,
      usedBatchPriorFallback: true
    };
  }

  return {
    box: evenPartitionFallbackBox(subquestionIndex, totalSubquestions, isFlatStrip),
    usedBatchPriorFallback: true
  };
}

interface ForegroundInkMask {
  width: number;
  height: number;
  grid: Uint8Array;
  avgBg: number;
  inkThreshold: number;
  rawGray: Uint8Array;
}

interface PageMajorInkStats {
  majorInkPixels: number;
  contentBox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

interface PrintedUnderlineSlot {
  lineY: number;
  x1: number;
  x2: number;
  box: NormalizedBox;
  inkAbove: number;
}

function buildForegroundInkMaskFromRaw(
  rawBuffer: Buffer,
  width: number,
  height: number,
  channels: number,
  paperStyle?: PaperStyle
): ForegroundInkMask | null {
  if (!width || !height || width < 32 || height < 24) return null;
  const totalPixels = width * height;
  const rawGray = new Uint8Array(totalPixels);
  const suppressChromaticGrid = paperStyle === "grid_800" || paperStyle === "four_line_english";
  let sumGray = 0;

  if (channels >= 3) {
    for (let i = 0; i < totalPixels; i += 1) {
      const off = i * channels;
      const r = rawBuffer[off]!;
      const g = rawBuffer[off + 1]!;
      const b = rawBuffer[off + 2]!;
      let val = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
      if (suppressChromaticGrid) {
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        // Suppress colored printed grid/four-line guide strokes (red/green/pink/cyan) while keeping dark carbon/blue-black handwriting
        const isWarmOrGreenGuide = chroma >= 26 && val >= 95 && (r >= b + 20 || g >= b + 18 || (g >= r + 18 && b >= r + 12));
        if (isWarmOrGreenGuide) {
          val = 248;
        }
      }
      rawGray[i] = val;
      sumGray += val;
    }
  } else {
    for (let i = 0; i < totalPixels; i += 1) {
      const val = rawBuffer[i * channels]!;
      rawGray[i] = val;
      sumGray += val;
    }
  }

  const avgBg = sumGray / totalPixels;
  const inkThreshold = Math.max(135, Math.min(210, avgBg * 0.84));

  const marginX = Math.min(Math.floor(width * 0.12), Math.max(4, Math.round(width * 0.018)));
  const marginY = Math.min(Math.floor(height * 0.12), Math.max(4, Math.round(height * 0.014)));
  const grid = new Uint8Array(totalPixels);
  const colCounts = new Int32Array(width);
  const rowCounts = new Int32Array(height);

  for (let y = marginY; y < height - marginY; y += 1) {
    const rowOffset = y * width;
    for (let x = marginX; x < width - marginX; x += 1) {
      if (rawGray[rowOffset + x]! < inkThreshold) {
        grid[rowOffset + x] = 1;
        colCounts[x] += 1;
        rowCounts[y] += 1;
      }
    }
  }

  // Suppress full-span scanner frame lines or printed border rules (>65% density)
  const maxColRule = Math.round(height * 0.65);
  for (let x = marginX; x < width - marginX; x += 1) {
    if (colCounts[x]! > maxColRule) {
      for (let y = 0; y < height; y += 1) {
        grid[y * width + x] = 0;
      }
    }
  }
  const maxRowRule = Math.round(width * 0.65);
  for (let y = marginY; y < height - marginY; y += 1) {
    if (rowCounts[y]! > maxRowRule) {
      grid.fill(0, y * width, (y + 1) * width);
    }
  }

  return { width, height, grid, avgBg, inkThreshold, rawGray };
}

/**
 * Decodes a student answer image ONCE into raw RGB pixels + ForegroundInkMask
 * so Stage 1 viewport cropping, Stage 2 dual-view composition, and Stage 3 arbiter crops
 * reuse the decoded pixels without repeated image decoding.
 */
export async function decodeStudentPageContext(
  imageBuffer: Buffer,
  options?: { paperStyle?: PaperStyle }
): Promise<DecodedPageContext | null> {
  try {
    const { data, info } = await sharp(imageBuffer)
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .toColorspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    if (!width || !height) return null;
    const validChannels = (channels === 1 || channels === 2 || channels === 3 || channels === 4 ? channels : 3) as 1 | 2 | 3 | 4;
    const inkMask = buildForegroundInkMaskFromRaw(data, width, height, validChannels, options?.paperStyle);
    return {
      rawBuffer: data,
      width,
      height,
      channels: validChannels,
      inkMask
    };
  } catch {
    return null;
  }
}

async function buildForegroundInkMask(imageBuffer: Buffer): Promise<ForegroundInkMask | null> {
  const ctx = await decodeStudentPageContext(imageBuffer);
  return ctx?.inkMask ?? null;
}

function computePageMajorInkStats(mask: ForegroundInkMask): PageMajorInkStats {
  const { width, height, grid } = mask;
  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const allComponents: Array<{ minX: number; minY: number; maxX: number; maxY: number; area: number }> = [];

  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width;
    for (let x = 0; x < width; x += 1) {
      const startIdx = rowBase + x;
      if (!grid[startIdx] || visited[startIdx]) continue;
      const queue = [startIdx];
      visited[startIdx] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      while (queue.length > 0) {
        const cur = queue.pop()!;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          const nRow = ny * width;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = nRow + nx;
            if (grid[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }
      }
      if (area >= 3) {
        allComponents.push({ minX, minY, maxX, maxY, area });
      }
    }
  }

  const majorComps = allComponents.filter((c) => c.area >= 14);
  if (majorComps.length === 0) {
    return { majorInkPixels: 0, contentBox: null };
  }

  let majorInkPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (const c of majorComps) {
    majorInkPixels += c.area;
    if (c.minX < minX) minX = c.minX;
    if (c.minY < minY) minY = c.minY;
    if (c.maxX > maxX) maxX = c.maxX;
    if (c.maxY > maxY) maxY = c.maxY;
  }

  // Keep small punctuation / decimal dots within 30px of any major component
  for (const c of allComponents) {
    if (c.area >= 14) continue;
    const nearMajor = majorComps.some(
      (m) =>
        c.minX <= m.maxX + 30
        && c.maxX >= m.minX - 30
        && c.minY <= m.maxY + 30
        && c.maxY >= m.minY - 30
    );
    if (nearMajor) {
      if (c.minX < minX) minX = c.minX;
      if (c.minY < minY) minY = c.minY;
      if (c.maxX > maxX) maxX = c.maxX;
      if (c.maxY > maxY) maxY = c.maxY;
    }
  }

  return {
    majorInkPixels,
    contentBox: { minX, minY, maxX, maxY }
  };
}

function countInkInPixelBox(
  mask: ForegroundInkMask,
  pixelBox: { left: number; top: number; width: number; height: number }
): number {
  const xStart = Math.max(0, pixelBox.left);
  const yStart = Math.max(0, pixelBox.top);
  const xEnd = Math.min(mask.width - 1, pixelBox.left + pixelBox.width - 1);
  const yEnd = Math.min(mask.height - 1, pixelBox.top + pixelBox.height - 1);
  let total = 0;
  for (let y = yStart; y <= yEnd; y += 1) {
    const base = y * mask.width;
    for (let x = xStart; x <= xEnd; x += 1) {
      total += mask.grid[base + x]!;
    }
  }
  return total;
}

export async function prepareStage1ContentViewport(
  imageBuffer: Buffer,
  fallbackImage: NextGenImageAsset,
  decodedPage?: DecodedPageContext | null,
  options?: { paperStyle?: PaperStyle }
): Promise<Stage1ViewportPreparation> {
  const resolvedPage = decodedPage ?? (await decodeStudentPageContext(imageBuffer, options));
  const mask = resolvedPage?.inkMask ?? null;
  if (!mask) {
    return {
      applied: false,
      cropRect: { left: 0, top: 0, width: resolvedPage?.width ?? 1, height: resolvedPage?.height ?? 1 },
      fullWidth: resolvedPage?.width ?? 1,
      fullHeight: resolvedPage?.height ?? 1,
      image: fallbackImage
    };
  }
  const { width: fullWidth, height: fullHeight } = mask;
  const fallback: Stage1ViewportPreparation = {
    applied: false,
    cropRect: { left: 0, top: 0, width: fullWidth, height: fullHeight },
    fullWidth,
    fullHeight,
    image: fallbackImage
  };

  // Grid essay sheets (800-char grid) and English 4-line sheets disable tight foreground-valley cropping
  // so uniform printed grid borders never truncate margins or distort essay layout.
  if (options?.paperStyle === "grid_800" || options?.paperStyle === "four_line_english") {
    return fallback;
  }

  const stats = computePageMajorInkStats(mask);
  if (stats.majorInkPixels < 100 || !stats.contentBox) {
    return fallback;
  }

  const padX = Math.max(24, Math.round(fullWidth * 0.04));
  const padY = Math.max(18, Math.round(fullHeight * 0.04));
  const left = Math.max(0, stats.contentBox.minX - padX);
  const top = Math.max(0, stats.contentBox.minY - padY);
  const right = Math.min(fullWidth, stats.contentBox.maxX + 1 + padX);
  const bottom = Math.min(fullHeight, stats.contentBox.maxY + 1 + padY);
  const cropWidth = right - left;
  const cropHeight = bottom - top;

  const areaRatio = (cropWidth * cropHeight) / (fullWidth * fullHeight);
  if (areaRatio > 0.86 || cropWidth < 160 || cropHeight < 48) {
    return fallback;
  }

  try {
    const croppedWebp = await sharpFromDecodedOrBuffer(imageBuffer, resolvedPage)
      .extract({ left, top, width: cropWidth, height: cropHeight })
      .webp({ quality: 90 })
      .toBuffer();
    if (croppedWebp.length > MAX_IMAGE_BYTES) {
      return fallback;
    }
    return {
      applied: true,
      cropRect: { left, top, width: cropWidth, height: cropHeight },
      fullWidth,
      fullHeight,
      image: {
        mimeType: "image/webp",
        base64: croppedWebp.toString("base64"),
        label: fallbackImage.label
      }
    };
  } catch {
    return fallback;
  }
}

function mapViewportBoxToFull(
  box: NormalizedBox,
  viewport: Stage1ViewportPreparation
): NormalizedBox {
  if (!viewport.applied) return box;
  if (box[0] === 0 && box[1] === 0 && box[2] === 0 && box[3] === 0) return box;
  const [vx1, vy1, vx2, vy2] = normalizeBoxOrder(box);
  const { cropRect, fullWidth, fullHeight } = viewport;
  const mapX = (nx: number) =>
    Math.max(0, Math.min(1000, Math.round(((cropRect.left + (nx / 1000) * cropRect.width) / fullWidth) * 1000)));
  const mapY = (ny: number) =>
    Math.max(0, Math.min(1000, Math.round(((cropRect.top + (ny / 1000) * cropRect.height) / fullHeight) * 1000)));
  return [mapX(vx1), mapY(vy1), mapX(vx2), mapY(vy2)];
}

export function mapViewportBlindPerceptionToFullImage(
  blindPerception: NextGenBlindPerception,
  viewport: Stage1ViewportPreparation
): NextGenBlindPerception {
  if (!viewport.applied) return blindPerception;
  return {
    ...blindPerception,
    regions: blindPerception.regions.map((region) => ({
      ...region,
      printedSlotBox: mapViewportBoxToFull(region.printedSlotBox, viewport),
      inkBoundingBox: mapViewportBoxToFull(region.inkBoundingBox, viewport),
      inkSegments: region.inkSegments.map((seg) => ({
        ...seg,
        box: mapViewportBoxToFull(seg.box, viewport)
      }))
    }))
  };
}

function detectPrintedUnderlineSlots(mask: ForegroundInkMask): PrintedUnderlineSlot[] {
  const { width, height, rawGray, inkThreshold } = mask;
  const minLineLen = Math.max(55, Math.round(width * 0.075));
  // Scan directly on rawGray (ignoring only top/bottom <4% scanner black borders)
  // so wide single-blank underlines (>65% page width) are NEVER erased by the frame-rule filter.
  const borderTopY = Math.max(1, Math.floor(height * 0.04));
  const borderBottomY = Math.min(height - 2, Math.ceil(height * 0.96));
  const marginX = Math.min(Math.floor(width * 0.08), Math.max(2, Math.round(width * 0.012)));
  const rawLines: Array<{ y: number; x1: number; x2: number }> = [];

  for (let y = borderTopY; y <= borderBottomY; y += 1) {
    let runStart = -1;
    let gap = 0;
    const xEndScan = width - marginX;
    for (let x = marginX; x <= xEndScan; x += 1) {
      const dark =
        x < xEndScan
        && (rawGray[y * width + x]! < inkThreshold
          || rawGray[(y - 1) * width + x]! < inkThreshold
          || rawGray[(y + 1) * width + x]! < inkThreshold);
      if (dark) {
        if (runStart < 0) runStart = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap += 1;
        if (gap > 3 || x === xEndScan) {
          const endX = x - gap;
          if (endX - runStart + 1 >= minLineLen) {
            rawLines.push({ y, x1: runStart, x2: endX });
          }
          runStart = -1;
          gap = 0;
        }
      }
    }
  }

  const merged: Array<{ y1: number; y2: number; x1: number; x2: number }> = [];
  for (const line of rawLines) {
    const match = merged.find(
      (m) =>
        Math.abs(m.y2 - line.y) <= 4
        && Math.min(m.x2, line.x2) - Math.max(m.x1, line.x1) >= Math.min(m.x2 - m.x1, line.x2 - line.x1) * 0.5
    );
    if (match) {
      match.y2 = line.y;
      match.x1 = Math.min(match.x1, line.x1);
      match.x2 = Math.max(match.x2, line.x2);
    } else {
      merged.push({ y1: line.y, y2: line.y, x1: line.x1, x2: line.x2 });
    }
  }

  const thinLines = merged.filter((m) => m.y2 - m.y1 <= 8);
  // Exclude coordinate grid / table frame clusters (>=4 vertically stacked parallel lines)
  const excluded = new Set<number>();
  for (let i = 0; i < thinLines.length; i += 1) {
    if (excluded.has(i)) continue;
    const base = thinLines[i]!;
    const cluster = [i];
    let lastY = base.y2;
    for (let j = i + 1; j < thinLines.length; j += 1) {
      const cand = thinLines[j]!;
      const overlap = Math.min(base.x2, cand.x2) - Math.max(base.x1, cand.x1);
      const minSpan = Math.min(base.x2 - base.x1, cand.x2 - cand.x1);
      if (cand.y1 - lastY <= 38 && overlap >= minSpan * 0.55) {
        cluster.push(j);
        lastY = cand.y2;
      }
    }
    if (cluster.length >= 4) {
      for (const idx of cluster) excluded.add(idx);
    }
  }

  const slots: PrintedUnderlineSlot[] = [];
  for (let i = 0; i < thinLines.length; i += 1) {
    if (excluded.has(i)) continue;
    const l = thinLines[i]!;
    const topPx = Math.max(0, l.y1 - 46);
    const bottomPx = Math.min(height, l.y2 + 8);
    const leftPx = Math.max(0, l.x1 - 10);
    const rightPx = Math.min(width, l.x2 + 10);
    const inkAbove = countInkInPixelBox(mask, {
      left: l.x1,
      top: Math.max(0, l.y1 - 42),
      width: Math.max(1, l.x2 - l.x1 + 1),
      height: Math.max(1, l.y1 - 3 - Math.max(0, l.y1 - 42))
    });
    slots.push({
      lineY: l.y1,
      x1: l.x1,
      x2: l.x2,
      inkAbove,
      box: [
        Math.round((leftPx / width) * 1000),
        Math.round((topPx / height) * 1000),
        Math.round((rightPx / width) * 1000),
        Math.round((bottomPx / height) * 1000)
      ]
    });
  }

  slots.sort((a, b) => {
    if (Math.abs(a.lineY - b.lineY) > 22) return a.lineY - b.lineY;
    return a.x1 - b.x1;
  });
  return slots;
}

interface ChoiceGlyphComponent {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cw: number;
  ch: number;
  area: number;
  denseCross: number;
}

function extractChoiceGlyphComponents(
  mask: ForegroundInkMask,
  pixelBox: { left: number; top: number; width: number; height: number }
): { w: number; h: number; g: Uint8Array; components: ChoiceGlyphComponent[] } | null {
  const x0 = Math.max(0, pixelBox.left);
  const y0 = Math.max(0, pixelBox.top);
  const w = Math.min(mask.width - x0, pixelBox.width);
  const h = Math.min(mask.height - y0, pixelBox.height);
  if (w < 16 || h < 16) return null;

  const thr = Math.max(135, Math.min(205, mask.avgBg * 0.80));
  const g = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const srcRow = (y0 + y) * mask.width + x0;
    const dstRow = y * w;
    for (let x = 0; x < w; x += 1) {
      if (mask.rawGray[srcRow + x]! < thr) {
        g[dstRow + x] = 1;
      }
    }
  }

  // Suppress printed answer underline in bottom 45% of crop and record underline left anchor
  const bottomStart = Math.floor(h * 0.55);
  const minUnderlineRun = Math.max(36, Math.round(w * 0.35));
  const underlineRuns: Array<{ y: number; x1: number; x2: number }> = [];
  for (let y = bottomStart; y < h; y += 1) {
    let runStart = -1;
    let gap = 0;
    for (let x = 0; x <= w; x += 1) {
      const dark = x < w && g[y * w + x]! > 0;
      if (dark) {
        if (runStart < 0) runStart = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap += 1;
        if (gap > 2 || x === w) {
          const endX = x - gap;
          if (endX - runStart + 1 >= minUnderlineRun) {
            underlineRuns.push({ y, x1: runStart, x2: endX });
          }
          runStart = -1;
          gap = 0;
        }
      }
    }
  }

  const mergedUnderlines: Array<{ y1: number; y2: number; x1: number; x2: number }> = [];
  for (const run of underlineRuns) {
    const m = mergedUnderlines.find((u) => Math.abs(u.y2 - run.y) <= 3);
    if (m) {
      m.y2 = run.y;
      m.x1 = Math.min(m.x1, run.x1);
      m.x2 = Math.max(m.x2, run.x2);
    } else {
      mergedUnderlines.push({ y1: run.y, y2: run.y, x1: run.x1, x2: run.x2 });
    }
  }

  let underlineLeftX: number | null = null;
  for (const u of mergedUnderlines) {
    if (u.y2 - u.y1 > 6) continue;
    underlineLeftX = underlineLeftX === null ? u.x1 : Math.min(underlineLeftX, u.x1);
    const eraseTop = Math.max(0, u.y1 - 2);
    const eraseBottom = Math.min(h - 1, u.y2 + 2);
    for (let y = eraseTop; y <= eraseBottom; y += 1) {
      for (let x = u.x1; x <= u.x2; x += 1) {
        g[y * w + x] = 0;
      }
    }
  }

  const visited = new Uint8Array(w * h);
  const components: ChoiceGlyphComponent[] = [];

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = y * w + x;
      if (!g[idx] || visited[idx]) continue;
      const queue = [idx];
      visited[idx] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      let denseCross = 0;

      while (queue.length > 0) {
        const cur = queue.pop()!;
        const cx = cur % w;
        const cy = (cur - cx) / w;
        area += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        let neighbors = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = ny * w + nx;
            if (g[nIdx]) {
              neighbors += 1;
              if (!visited[nIdx]) {
                visited[nIdx] = 1;
                queue.push(nIdx);
              }
            }
          }
        }
        if (neighbors >= 7) denseCross += 1;
      }

      const cw = maxX - minX + 1;
      const ch = maxY - minY + 1;
      if (area < 18) continue;
      if (underlineLeftX !== null && underlineLeftX > 12 && maxX < underlineLeftX - 4) {
        continue;
      }
      components.push({ minX, maxX, minY, maxY, cw, ch, area, denseCross });
    }
  }

  return { w, h, g, components };
}

export function analyzeChoiceCropStrikeThrough(
  mask: ForegroundInkMask,
  pixelBox: { left: number; top: number; width: number; height: number }
): StrikeThroughAnalysis {
  const extracted = extractChoiceGlyphComponents(mask, pixelBox);
  if (!extracted) return { suspectedStrikeThrough: false };

  const { w, g, components } = extracted;
  let componentCount = 0;
  let maxDiagonalCoverageY = 0;
  let maxDiagonalCoverageX = 0;
  let maxCrossRatio = 0;
  let suspected = false;
  let dominantDirection: "diagonal_tl_br" | "diagonal_tr_bl" | "scribble" | undefined;
  let bestTriggeredScore = 0;

  const slopes = [0.55, 0.7, 0.85, 1.0, 1.2];

  for (const comp of components) {
    const { minX, maxX, minY, cw, ch, area, denseCross } = comp;
    if (area < 40 || cw < 8 || ch < 10) continue;

    componentCount += 1;
    const crossRatio = denseCross / area;
    const density = area / (cw * ch);
    if (crossRatio > maxCrossRatio) maxCrossRatio = crossRatio;

    let bestTLCovY = 0;
    let bestTLCovX = 0;
    let bestTRCovY = 0;
    let bestTRCovX = 0;

    // Scan TL -> BR (\) diagonals
    for (const slope of slopes) {
      const xEndSearch = minX + Math.round(cw * 0.30);
      for (let sx = minX - 2; sx <= xEndSearch; sx += 1) {
        let run = 0;
        let bestRun = 0;
        let runStartY = 0;
        let bestStartY = 0;
        let bestEndY = 0;
        let bestStartX = 0;
        let bestEndX = 0;
        for (let t = 0; t < ch; t += 1) {
          const py = minY + t;
          const px = Math.round(sx + t * slope);
          let hit = false;
          for (let d = -1; d <= 1 && !hit; d += 1) {
            const xx = px + d;
            if (xx >= minX && xx <= maxX && g[py * w + xx]) hit = true;
          }
          if (hit) {
            if (run === 0) runStartY = t;
            run += 1;
            if (run > bestRun) {
              bestRun = run;
              bestStartY = runStartY;
              bestEndY = t;
              bestStartX = sx + runStartY * slope;
              bestEndX = sx + t * slope;
            }
          } else {
            run = 0;
          }
        }
        const covY = bestRun / ch;
        const covX = Math.abs(bestEndX - bestStartX) / cw;
        const tlToBr =
          bestStartY <= ch * 0.22
          && bestEndY >= ch * 0.78
          && bestStartX - minX <= cw * 0.28
          && bestEndX - minX >= cw * 0.72;
        if (tlToBr && covY > bestTLCovY) {
          bestTLCovY = covY;
          bestTLCovX = covX;
        }
      }
    }

    // Scan TR -> BL (/) diagonals
    for (const slope of slopes) {
      const xStartSearch = minX + Math.round(cw * 0.70);
      for (let sx = xStartSearch; sx <= maxX + 2; sx += 1) {
        let run = 0;
        let bestRun = 0;
        let runStartY = 0;
        let bestStartY = 0;
        let bestEndY = 0;
        let bestStartX = 0;
        let bestEndX = 0;
        for (let t = 0; t < ch; t += 1) {
          const py = minY + t;
          const px = Math.round(sx - t * slope);
          let hit = false;
          for (let d = -1; d <= 1 && !hit; d += 1) {
            const xx = px + d;
            if (xx >= minX && xx <= maxX && g[py * w + xx]) hit = true;
          }
          if (hit) {
            if (run === 0) runStartY = t;
            run += 1;
            if (run > bestRun) {
              bestRun = run;
              bestStartY = runStartY;
              bestEndY = t;
              bestStartX = sx - runStartY * slope;
              bestEndX = sx - t * slope;
            }
          } else {
            run = 0;
          }
        }
        const covY = bestRun / ch;
        const covX = Math.abs(bestEndX - bestStartX) / cw;
        const trToBl =
          bestStartY <= ch * 0.22
          && bestEndY >= ch * 0.78
          && bestStartX - minX >= cw * 0.72
          && bestEndX - minX <= cw * 0.28;
        if (trToBl && covY > bestTRCovY) {
          bestTRCovY = covY;
          bestTRCovX = covX;
        }
      }
    }

    const bestCompCovY = Math.max(bestTLCovY, bestTRCovY);
    const bestCompCovX = bestTLCovY >= bestTRCovY ? bestTLCovX : bestTRCovX;
    if (bestCompCovY > maxDiagonalCoverageY) {
      maxDiagonalCoverageY = bestCompCovY;
      maxDiagonalCoverageX = bestCompCovX;
    }

    const tlTriggered = bestTLCovY >= 0.8 && bestTLCovX >= 0.55 && crossRatio >= 0.42;
    const trTriggered = bestTRCovY >= 0.8 && bestTRCovX >= 0.55 && crossRatio >= 0.42;
    const denseScribble = density >= 0.48 && crossRatio >= 0.62 && area >= 120;
    if (tlTriggered && bestTLCovY > bestTriggeredScore) {
      suspected = true;
      bestTriggeredScore = bestTLCovY;
      dominantDirection = "diagonal_tl_br";
    }
    if (trTriggered && bestTRCovY > bestTriggeredScore) {
      suspected = true;
      bestTriggeredScore = bestTRCovY;
      dominantDirection = "diagonal_tr_bl";
    }
    if (denseScribble && !tlTriggered && !trTriggered) {
      suspected = true;
      if (bestTriggeredScore === 0) {
        dominantDirection = "scribble";
      }
    }
  }

  return {
    suspectedStrikeThrough: suspected,
    ...(componentCount > 0
      ? {
          metrics: {
            componentCount,
            maxDiagonalCoverageY: Number(maxDiagonalCoverageY.toFixed(3)),
            maxDiagonalCoverageX: Number(maxDiagonalCoverageX.toFixed(3)),
            maxCrossRatio: Number(maxCrossRatio.toFixed(3)),
            ...(dominantDirection ? { dominantDirection } : {})
          }
        }
      : {})
  };
}

function countRowInkInSpan(mask: ForegroundInkMask, y: number, xStart: number, xEnd: number): number {
  if (y < 0 || y >= mask.height) return 0;
  const lo = Math.max(0, xStart);
  const hi = Math.min(mask.width - 1, xEnd);
  const base = y * mask.width;
  let count = 0;
  for (let x = lo; x <= hi; x += 1) {
    count += mask.grid[base + x]!;
  }
  return count;
}

function countColInkInSpan(mask: ForegroundInkMask, x: number, yStart: number, yEnd: number): number {
  if (x < 0 || x >= mask.width) return 0;
  const lo = Math.max(0, yStart);
  const hi = Math.min(mask.height - 1, yEnd);
  let count = 0;
  for (let y = lo; y <= hi; y += 1) {
    count += mask.grid[y * mask.width + x]!;
  }
  return count;
}

function snapLargeSubquestionBoxToForegroundInk(params: {
  mask: ForegroundInkMask;
  subquestionId: string;
  seedBox: NormalizedBox;
  inkedSeeds: ReadonlyArray<{ subquestionId: string; box: NormalizedBox }>;
}): NormalizedBox {
  const { mask, subquestionId, seedBox, inkedSeeds } = params;
  const { width, height } = mask;
  const [nx1, ny1, nx2, ny2] = normalizeBoxOrder(seedBox);

  let curLeft = Math.max(0, Math.floor((nx1 / 1000) * width));
  let curTop = Math.max(0, Math.floor((ny1 / 1000) * height));
  let curRight = Math.min(width - 1, Math.ceil((nx2 / 1000) * width));
  let curBottom = Math.min(height - 1, Math.ceil((ny2 / 1000) * height));

  const marginX = Math.max(6, Math.round(width * 0.015));
  const marginY = Math.max(6, Math.round(height * 0.012));
  let corridorLeft = marginX;
  let corridorTop = marginY;
  let corridorRight = width - 1 - marginX;
  let corridorBottom = height - 1 - marginY;

  const seedW = Math.max(24, curRight - curLeft);
  const seedH = Math.max(24, curBottom - curTop);

  for (const other of inkedSeeds) {
    if (other.subquestionId === subquestionId) continue;
    const [ox1, oy1, ox2, oy2] = normalizeBoxOrder(other.box);
    const oLeft = Math.floor((ox1 / 1000) * width);
    const oTop = Math.floor((oy1 / 1000) * height);
    const oRight = Math.ceil((ox2 / 1000) * width);
    const oBottom = Math.ceil((oy2 / 1000) * height);
    const oW = Math.max(24, oRight - oLeft);
    const oH = Math.max(24, oBottom - oTop);

    const overlapX = Math.min(curRight, oRight) - Math.max(curLeft, oLeft);
    if (overlapX >= Math.min(seedW, oW) * 0.25) {
      if (oBottom <= curTop + 28) {
        corridorTop = Math.max(corridorTop, Math.min(curTop, oBottom + 4));
      }
      if (oTop >= curBottom - 28) {
        corridorBottom = Math.min(corridorBottom, Math.max(curBottom, oTop - 4));
      }
    }

    const overlapY = Math.min(curBottom, oBottom) - Math.max(curTop, oTop);
    if (overlapY >= Math.min(seedH, oH) * 0.25) {
      if (oRight <= curLeft + 28) {
        corridorLeft = Math.max(corridorLeft, Math.min(curLeft, oRight + 6));
      }
      if (oLeft >= curRight - 28) {
        corridorRight = Math.min(corridorRight, Math.max(curRight, oLeft - 6));
      }
    }
  }

  const maxVertBlankGap = Math.max(42, Math.round(height * 0.062));
  const maxUpBlankGap = Math.max(12, Math.round(height * 0.018));
  const maxRightBlankGap = Math.max(48, Math.round(width * 0.055));
  const maxLeftBlankGap = Math.max(16, Math.round(width * 0.02));
  const upExpandCap = Math.max(corridorTop, curTop - Math.round(height * 0.03));
  const leftExpandCap = Math.max(corridorLeft, curLeft - Math.round(width * 0.03));

  const expandDown = () => {
    // Probe strictly within current [curLeft, curRight] (+small anti-jitter margin)
    // so right-column ink never leaks in before expandRight() validates column continuity.
    const probeLeft = Math.max(corridorLeft, curLeft - 8);
    const probeRight = Math.min(corridorRight, curRight + 8);
    let blankRun = 0;
    let bestBottom = curBottom;
    for (let y = Math.max(curTop, curBottom - 16); y <= corridorBottom; y += 1) {
      if (countRowInkInSpan(mask, y, probeLeft, probeRight) >= 3) {
        blankRun = 0;
        if (y > bestBottom) bestBottom = y;
      } else if (y > curBottom) {
        blankRun += 1;
        if (blankRun > maxVertBlankGap) break;
      }
    }
    curBottom = bestBottom;
  };

  const expandUp = () => {
    const probeLeft = Math.max(corridorLeft, curLeft - 12);
    const probeRight = Math.min(corridorRight, curRight + 16);
    let blankRun = 0;
    let bestTop = curTop;
    for (let y = Math.min(curBottom, curTop + 12); y >= upExpandCap; y -= 1) {
      if (countRowInkInSpan(mask, y, probeLeft, probeRight) >= 3) {
        blankRun = 0;
        if (y < bestTop) bestTop = y;
      } else if (y < curTop) {
        blankRun += 1;
        if (blankRun > maxUpBlankGap) break;
      }
    }
    curTop = bestTop;
  };

  const expandRight = () => {
    let blankRun = 0;
    let bestRight = curRight;
    for (let x = Math.max(curLeft, curRight - 16); x <= corridorRight; x += 1) {
      if (countColInkInSpan(mask, x, curTop, curBottom) >= 2) {
        blankRun = 0;
        if (x > bestRight) bestRight = x;
      } else if (x > curRight) {
        blankRun += 1;
        if (blankRun > maxRightBlankGap) break;
      }
    }
    curRight = bestRight;
  };

  const expandLeft = () => {
    let blankRun = 0;
    let bestLeft = curLeft;
    for (let x = Math.min(curRight, curLeft + 12); x >= leftExpandCap; x -= 1) {
      if (countColInkInSpan(mask, x, curTop, curBottom) >= 2) {
        blankRun = 0;
        if (x < bestLeft) bestLeft = x;
      } else if (x < curLeft) {
        blankRun += 1;
        if (blankRun > maxLeftBlankGap) break;
      }
    }
    curLeft = bestLeft;
  };

  expandDown();
  expandUp();
  expandRight();
  expandLeft();
  // Final downward check in case rightward expansion uncovered a second column extending slightly lower
  expandDown();

  return normalizeBoxOrder([
    Math.round((curLeft / width) * 1000),
    Math.round((curTop / height) * 1000),
    Math.round(((curRight + 1) / width) * 1000),
    Math.round(((curBottom + 1) / height) * 1000)
  ]);
}

function extractInkRowBands(
  mask: ForegroundInkMask | null,
  pixelBox: { left: number; top: number; width: number; height: number }
): Array<[number, number, number, number]> {
  if (!mask) return [];
  const xStart = pixelBox.left;
  const xEnd = pixelBox.left + pixelBox.width - 1;
  const yStart = pixelBox.top;
  const yEnd = pixelBox.top + pixelBox.height - 1;

  const bands: Array<[number, number, number, number]> = [];
  let inBand = false;
  let bandTop = yStart;
  let lastInkY = yStart;
  let gap = 0;

  const commitBand = (topY: number, bottomY: number) => {
    if (bottomY - topY + 1 < 8) return;
    let minX = xEnd;
    let maxX = xStart;
    for (let y = topY; y <= bottomY; y += 1) {
      const base = y * mask.width;
      for (let x = xStart; x <= xEnd; x += 1) {
        if (mask.grid[base + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    if (maxX >= minX) {
      const left = Math.max(pixelBox.left, minX - 6);
      const right = Math.min(pixelBox.left + pixelBox.width, maxX + 7);
      const top = Math.max(pixelBox.top, topY - 3);
      const bottom = Math.min(pixelBox.top + pixelBox.height, bottomY + 4);
      bands.push([left, top, Math.max(12, right - left), Math.max(10, bottom - top)]);
    }
  };

  for (let y = yStart; y <= yEnd; y += 1) {
    const hasInk = countRowInkInSpan(mask, y, xStart, xEnd) >= 3;
    if (hasInk) {
      if (!inBand) {
        inBand = true;
        bandTop = y;
      }
      lastInkY = y;
      gap = 0;
    } else if (inBand) {
      gap += 1;
      if (gap > 6) {
        commitBand(bandTop, lastInkY);
        inBand = false;
        gap = 0;
      }
    }
  }
  if (inBand) {
    commitBand(bandTop, lastInkY);
  }
  return bands;
}

function extractTightInkRegion(
  mask: ForegroundInkMask | null,
  pixelBox: { left: number; top: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
  padX: number,
  padY: number
): { left: number; top: number; width: number; height: number } {
  if (!mask) return pixelBox;
  const xStart = Math.max(0, pixelBox.left);
  const yStart = Math.max(0, pixelBox.top);
  const xEnd = Math.min(imageWidth - 1, pixelBox.left + pixelBox.width - 1);
  const yEnd = Math.min(imageHeight - 1, pixelBox.top + pixelBox.height - 1);

  let minX = xEnd;
  let maxX = xStart;
  let minY = yEnd;
  let maxY = yStart;
  let inkCount = 0;

  for (let y = yStart; y <= yEnd; y += 1) {
    const rowBase = y * mask.width;
    for (let x = xStart; x <= xEnd; x += 1) {
      if (mask.grid[rowBase + x]) {
        inkCount += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (inkCount < 10 || maxX < minX || maxY < minY) {
    return pixelBox;
  }

  const boundLeft = Math.max(0, Math.max(pixelBox.left - 6, minX - padX));
  const boundTop = Math.max(0, Math.max(pixelBox.top - 6, minY - padY));
  const boundRight = Math.min(imageWidth, Math.min(pixelBox.left + pixelBox.width + 6, maxX + 1 + padX));
  const boundBottom = Math.min(imageHeight, Math.min(pixelBox.top + pixelBox.height + 6, maxY + 1 + padY));

  return {
    left: boundLeft,
    top: boundTop,
    width: Math.max(16, boundRight - boundLeft),
    height: Math.max(16, boundBottom - boundTop)
  };
}

function nudgeSmallCropEdgesForInk(params: {
  mask: ForegroundInkMask;
  pixelBox: { left: number; top: number; width: number; height: number };
  neighborBoxes: ReadonlyArray<{ left: number; top: number; width: number; height: number }>;
}): { left: number; top: number; width: number; height: number } {
  const { mask, pixelBox, neighborBoxes } = params;
  const maxNudge = 16;
  let left = pixelBox.left;
  let top = pixelBox.top;
  let right = pixelBox.left + pixelBox.width;
  let bottom = pixelBox.top + pixelBox.height;

  const yOverlap = (b: { left: number; top: number; width: number; height: number }) =>
    Math.min(bottom, b.top + b.height) - Math.max(top, b.top) >= Math.min(bottom - top, b.height) * 0.3;
  const xOverlap = (b: { left: number; top: number; width: number; height: number }) =>
    Math.min(right, b.left + b.width) - Math.max(left, b.left) >= Math.min(right - left, b.width) * 0.3;

  let minLeft = Math.max(0, left - maxNudge);
  let maxRight = Math.min(mask.width, right + maxNudge);
  let minTop = Math.max(0, top - maxNudge);
  let maxBottom = Math.min(mask.height, bottom + maxNudge);

  for (const nb of neighborBoxes) {
    if (yOverlap(nb)) {
      const nbRight = nb.left + nb.width;
      if (nbRight <= left + 4) {
        // Symmetric midpoint fence so two adjacent boxes nudging toward each other never overlap
        const gap = Math.max(0, left - nbRight);
        const midFence = nbRight + Math.floor(gap / 2) + (gap >= 2 ? 1 : 0);
        minLeft = Math.max(minLeft, Math.min(left, midFence));
      } else if (nbRight >= left - maxNudge && nb.left < left) {
        minLeft = Math.max(minLeft, left);
      }
      if (nb.left >= right - 4) {
        const gap = Math.max(0, nb.left - right);
        const midFence = right + Math.floor(gap / 2) - (gap >= 2 ? 1 : 0);
        maxRight = Math.min(maxRight, Math.max(right, midFence));
      } else if (nb.left <= right + maxNudge && nbRight > right) {
        maxRight = Math.min(maxRight, Math.max(right, nb.left));
      }
    }
    if (xOverlap(nb)) {
      const nbBottom = nb.top + nb.height;
      if (nbBottom <= top + 4) {
        const gap = Math.max(0, top - nbBottom);
        const midFence = nbBottom + Math.floor(gap / 2) + (gap >= 2 ? 1 : 0);
        minTop = Math.max(minTop, Math.min(top, midFence));
      } else if (nbBottom >= top - maxNudge && nb.top < top) {
        minTop = Math.max(minTop, top);
      }
      if (nb.top >= bottom - 4) {
        const gap = Math.max(0, nb.top - bottom);
        const midFence = bottom + Math.floor(gap / 2) - (gap >= 2 ? 1 : 0);
        maxBottom = Math.min(maxBottom, Math.max(bottom, midFence));
      } else if (nb.top <= bottom + maxNudge && nbBottom > bottom) {
        maxBottom = Math.min(maxBottom, Math.max(bottom, nb.top));
      }
    }
  }

  // Check if ink touches within <=2px of each edge and nudge outward up to boundary
  if (countInkInPixelBox(mask, { left, top, width: Math.min(3, right - left), height: bottom - top }) > 0 && left > minLeft) {
    left = minLeft;
  }
  if (countInkInPixelBox(mask, { left: Math.max(left, right - 3), top, width: Math.min(3, right - left), height: bottom - top }) > 0 && right < maxRight) {
    right = maxRight;
  }
  if (countInkInPixelBox(mask, { left, top, width: right - left, height: Math.min(3, bottom - top) }) > 0 && top > minTop) {
    top = minTop;
  }
  if (countInkInPixelBox(mask, { left, top: Math.max(top, bottom - 3), width: right - left, height: Math.min(3, bottom - top) }) > 0 && bottom < maxBottom) {
    bottom = maxBottom;
  }

  return {
    left,
    top,
    width: Math.max(16, right - left),
    height: Math.max(16, bottom - top)
  };
}

export async function composeNextGenVisuals(params: {
  imageBuffer: Buffer;
  rubric: Rubric;
  blindPerception: NextGenBlindPerception;
  decodedPage?: DecodedPageContext | null;
  skipUpscale?: boolean;
}): Promise<ComposedVisualBundle> {
  const start = performance.now();
  const effectivePaperStyle = resolveEffectivePaperStyle(params.rubric);
  const rubricProfile = resolveRubricProfile(params.rubric);
  const disableGridValleySnap =
    effectivePaperStyle === "grid_800"
    || effectivePaperStyle === "four_line_english"
    || rubricProfile.gradingParadigm === "rubric_band_essay";
  const decodedPage = params.decodedPage ?? (await decodeStudentPageContext(params.imageBuffer, { paperStyle: effectivePaperStyle }));
  let imageWidth = decodedPage?.width ?? 0;
  let imageHeight = decodedPage?.height ?? 0;
  if (!imageWidth || !imageHeight) {
    const metadata = await sharp(params.imageBuffer).metadata();
    imageWidth = metadata.width ?? 0;
    imageHeight = metadata.height ?? 0;
  }
  if (!imageWidth || !imageHeight) {
    throw new Error("NextGen 视觉合成失败：无法读取学生答卷图像像素尺寸");
  }

  const isFlatStrip = imageHeight <= FLAT_STRIP_MAX_HEIGHT_PX;
  const priorKey = batchKey(params.rubric, imageWidth, imageHeight);
  const inkMask = decodedPage?.inkMask ?? null;
  const pageInkStats = inkMask ? computePageMajorInkStats(inkMask) : null;
  const hasSubstantialInk = (pageInkStats?.majorInkPixels ?? 0) >= 100;

  // Guard against Gemini vision models occasionally emitting native [ymin, xmin, ymax, xmax]
  // instead of [xmin, ymin, xmax, ymax] on true single-row horizontal answer strips.
  // Never transpose stacked multi-row short strips (height <= 240px), and verify against foreground ink when ink exists.
  let normalizedRegions = params.blindPerception.regions;
  const rawValidBoxEntries: Array<{ subquestionId: string; box: NormalizedBox }> = [];
  for (const sq of params.rubric.subquestions) {
    const reg = normalizedRegions.find((r) => r.subquestionId === sq.id);
    const b = reg && isValidNormalizedBox(reg.printedSlotBox)
      ? reg.printedSlotBox
      : (reg && isValidNormalizedBox(reg.inkBoundingBox) ? reg.inkBoundingBox : null);
    if (b) rawValidBoxEntries.push({ subquestionId: sq.id, box: normalizeBoxOrder(b) });
  }
  const isTrueFlatStrip = isFlatStrip && !hasStackedMultiRowSlots(rawValidBoxEntries, imageHeight);

  if (isTrueFlatStrip && params.rubric.subquestions.length >= 2 && rawValidBoxEntries.length >= 2) {
    const orderedValidBoxes = rawValidBoxEntries.map((e) => e.box);
    const xCenters = orderedValidBoxes.map((b) => (b[0] + b[2]) / 2);
    const yCenters = orderedValidBoxes.map((b) => (b[1] + b[3]) / 2);
    const hasBackwardX = xCenters.some((xc, idx) => idx > 0 && xc < xCenters[idx - 1]! - 35);
    const strictlyIncreasingY = yCenters.every((yc, idx) => idx === 0 || yc > yCenters[idx - 1]! + 35);
    if (hasBackwardX && strictlyIncreasingY) {
      let allowTranspose = true;
      if (inkMask && hasSubstantialInk) {
        let origInk = 0;
        let transposedInk = 0;
        for (const box of orderedValidBoxes) {
          const [ox, oy, ow, oh] = normalizedBoxToPixelRegion(box, imageWidth, imageHeight);
          origInk += countInkInPixelBox(inkMask, { left: ox, top: oy, width: ow, height: oh });
          const [tx, ty, tw, th] = normalizedBoxToPixelRegion(transposeNormalizedBox(box), imageWidth, imageHeight);
          transposedInk += countInkInPixelBox(inkMask, { left: tx, top: ty, width: tw, height: th });
        }
        allowTranspose = transposedInk >= 30 && transposedInk > origInk * 1.5;
      }
      if (allowTranspose) {
        normalizedRegions = normalizedRegions.map((reg) => ({
          ...reg,
          printedSlotBox: transposeNormalizedBox(reg.printedSlotBox),
          inkBoundingBox: transposeNormalizedBox(reg.inkBoundingBox),
          inkSegments: reg.inkSegments.map((seg) => ({ ...seg, box: transposeNormalizedBox(seg.box) }))
        }));
      }
    }
  }

  const regionMap = new Map<string, NextGenBlindRegion>(
    normalizedRegions.map((r) => [r.subquestionId, r])
  );

  const rawResolvedTargets = params.rubric.subquestions.map((sq, idx) => {
    const region = regionMap.get(sq.id);
    const resolved = resolveRegionTargetBox({
      subquestionId: sq.id,
      subquestionIndex: idx,
      totalSubquestions: params.rubric.subquestions.length,
      region,
      priorKey,
      isFlatStrip: isTrueFlatStrip
    });
    const hasStudentInk = Boolean(
      region
      && region.hasHandwrittenInk
      && region.presence !== "no_effective_answer"
      && !resolved.usedBatchPriorFallback
    );
    const printedSlotBox: NormalizedBox | undefined =
      region && isValidNormalizedBox(region.printedSlotBox)
        ? normalizeBoxOrder(region.printedSlotBox)
        : resolved.box;
    const inkBoundingBox: NormalizedBox | undefined =
      hasStudentInk && region && isValidNormalizedBox(region.inkBoundingBox)
        ? normalizeBoxOrder(region.inkBoundingBox)
        : undefined;
    const shouldShowPrintedAnchorBox = Boolean(
      !params.blindPerception.isSheetEntirelyBlank
      && (!region || region.hasHandwrittenInk || region.presence !== "no_effective_answer" || isValidNormalizedBox(region.printedSlotBox))
    );
    return {
      index: idx,
      subquestion: sq,
      sourceBox: resolved.box,
      printedSlotBox,
      inkBoundingBox,
      usedBatchPriorFallback: resolved.usedBatchPriorFallback,
      autoRecoveredFromMisalignment: false,
      hasStudentInk,
      shouldShowPrintedAnchorBox
    };
  });

  const inkedSeedBoxes = rawResolvedTargets
    .filter((item) => item.hasStudentInk)
    .map((item) => ({
      subquestionId: item.subquestion.id,
      box: item.sourceBox
    }));

  const resolvedTargets = rawResolvedTargets.map((item) => {
    if (!isFlatStrip && !disableGridValleySnap && params.rubric.questionType === "large" && inkMask && item.hasStudentInk) {
      const snapped = snapLargeSubquestionBoxToForegroundInk({
        mask: inkMask,
        subquestionId: item.subquestion.id,
        seedBox: item.sourceBox,
        inkedSeeds: inkedSeedBoxes
      });
      return {
        ...item,
        sourceBox: snapped,
        inkBoundingBox: snapped
      };
    }
    return item;
  });

  let allBoxes = resolvedTargets.map((item) => ({
    subquestionId: item.subquestion.id,
    box: item.sourceBox
  }));

  const buildTargetPixelBox = (
    item: (typeof resolvedTargets)[number],
    boxesForFence: ReadonlyArray<{ subquestionId: string; box: NormalizedBox }>
  ) => {
    if (params.rubric.questionType === "small") {
      const region = regionMap.get(item.subquestion.id);
      return computeTightSmallCropPixelBox({
        printedSlotBox: item.printedSlotBox,
        inkBoundingBox: item.inkBoundingBox,
        fallbackSourceBox: item.sourceBox,
        allBoxes: boxesForFence,
        subquestionId: item.subquestion.id,
        imageWidth,
        imageHeight,
        isFlatStrip: isTrueFlatStrip,
        isDiagram: isDiagramSubquestion(item.subquestion, region, params.rubric),
        usedBatchPriorFallback: item.usedBatchPriorFallback
      });
    }
    return computeSafeNextGenPixelBox({
      targetBox: item.sourceBox,
      allBoxes: boxesForFence,
      subquestionId: item.subquestion.id,
      imageWidth,
      imageHeight,
      expansionMultiplier: 1
    });
  };

  let pixelTargets = resolvedTargets.map((item) => ({
    ...item,
    pixelBox: buildTargetPixelBox(item, allBoxes)
  }));

  // All-question-type crop ink verification & misalignment recovery
  if (inkMask && hasSubstantialInk) {
    const misalignedItems = pixelTargets.filter(
      (item) => item.hasStudentInk && countInkInPixelBox(inkMask, item.pixelBox) < 24
    );

    if (misalignedItems.length > 0) {
      const underlineSlots = params.rubric.questionType === "small"
        ? detectPrintedUnderlineSlots(inkMask).filter((slot) => slot.inkAbove >= 30)
        : [];
      const claimedUnderlineIndices = new Set<number>();

      const markClaimedUnderlinesBySourceBox = (box: NormalizedBox) => {
        const [sLeft, sTop, sW, sH] = normalizedBoxToPixelRegion(box, imageWidth, imageHeight);
        const sRight = sLeft + sW;
        const sBottom = sTop + sH + 6;
        const sTopPad = Math.max(0, sTop - 6);
        underlineSlots.forEach((slot, sIdx) => {
          const overlapX = Math.min(sRight, slot.x2) - Math.max(sLeft, slot.x1);
          const slotTop = Math.max(0, slot.lineY - 40);
          const overlapY = Math.min(sBottom, slot.lineY + 6) - Math.max(sTopPad, slotTop);
          if (overlapX >= (slot.x2 - slot.x1) * 0.4 && overlapY >= 10) {
            claimedUnderlineIndices.add(sIdx);
          }
        });
      };

      // Mark underline slots already covered by healthy subquestion source boxes
      for (const target of pixelTargets) {
        if (countInkInPixelBox(inkMask, target.pixelBox) < 24) continue;
        markClaimedUnderlinesBySourceBox(target.sourceBox);
      }

      let anyRecovered = false;
      for (const misItem of misalignedItems) {
        const targetRef = resolvedTargets[misItem.index]!;
        const initialInk = countInkInPixelBox(inkMask, misItem.pixelBox);
        let recovered = false;

        // Step 1: Single-box transpose probe (fixes Gemini mid-array [ymin, xmin, ymax, xmax] drift)
        const transposedBox = normalizeBoxOrder(transposeNormalizedBox(targetRef.sourceBox));
        const tWidth = transposedBox[2] - transposedBox[0];
        if (
          isValidNormalizedBox(transposedBox)
          && (params.rubric.questionType !== "small" || tWidth <= 550)
        ) {
          const probeAll = allBoxes.map((b) =>
            b.subquestionId === targetRef.subquestion.id ? { ...b, box: transposedBox } : b
          );
          const tPixelBox = computeSafeNextGenPixelBox({
            targetBox: transposedBox,
            allBoxes: probeAll,
            subquestionId: targetRef.subquestion.id,
            imageWidth,
            imageHeight,
            expansionMultiplier: 1
          });
          const tInk = countInkInPixelBox(inkMask, tPixelBox);
          if (tInk >= 45 && tInk >= initialInk * 3) {
            targetRef.sourceBox = transposedBox;
            targetRef.printedSlotBox = transposedBox;
            if (targetRef.inkBoundingBox) {
              targetRef.inkBoundingBox = normalizeBoxOrder(transposeNormalizedBox(targetRef.inkBoundingBox));
            }
            targetRef.autoRecoveredFromMisalignment = true;
            recovered = true;
            markClaimedUnderlinesBySourceBox(transposedBox);
          }
        }

        // Step 2: Batch median slot prior cache probe
        if (!recovered) {
          const priorBox = getMedianPriorSlotBox(priorKey, targetRef.subquestion.id);
          if (priorBox) {
            const probeAll = allBoxes.map((b) =>
              b.subquestionId === targetRef.subquestion.id ? { ...b, box: priorBox } : b
            );
            const pPixelBox = computeSafeNextGenPixelBox({
              targetBox: priorBox,
              allBoxes: probeAll,
              subquestionId: targetRef.subquestion.id,
              imageWidth,
              imageHeight,
              expansionMultiplier: 1
            });
            if (countInkInPixelBox(inkMask, pPixelBox) >= 45) {
              targetRef.sourceBox = priorBox;
              targetRef.printedSlotBox = priorBox;
              targetRef.inkBoundingBox = undefined;
              targetRef.usedBatchPriorFallback = true;
              targetRef.autoRecoveredFromMisalignment = true;
              recovered = true;
              markClaimedUnderlinesBySourceBox(priorBox);
            }
          }
        }

        // Step 3: Printed underline slot matching (for non-diagram small subquestions)
        // Match by nearest spatial center distance (preferring same-row proximity), falling back to reading order.
        if (!recovered && params.rubric.questionType === "small") {
          const region = regionMap.get(targetRef.subquestion.id);
          if (!isDiagramSubquestion(targetRef.subquestion, region, params.rubric)) {
            const unclaimedIndices: number[] = [];
            for (let idx = 0; idx < underlineSlots.length; idx += 1) {
              if (!claimedUnderlineIndices.has(idx)) unclaimedIndices.push(idx);
            }
            if (unclaimedIndices.length > 0) {
              let bestIdx = unclaimedIndices[0]!;
              if (isValidNormalizedBox(targetRef.sourceBox)) {
                const [sx1, sy1, sx2, sy2] = normalizeBoxOrder(targetRef.sourceBox);
                const srcCx = (sx1 + sx2) / 2;
                const srcCy = (sy1 + sy2) / 2;
                let bestDist = Number.POSITIVE_INFINITY;
                for (const candIdx of unclaimedIndices) {
                  const candBox = underlineSlots[candIdx]!.box;
                  const candCx = (candBox[0] + candBox[2]) / 2;
                  const candCy = (candBox[1] + candBox[3]) / 2;
                  const dist = Math.hypot((candCx - srcCx) * 0.7, (candCy - srcCy) * 1.3);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = candIdx;
                  }
                }
              }
              claimedUnderlineIndices.add(bestIdx);
              targetRef.sourceBox = underlineSlots[bestIdx]!.box;
              targetRef.printedSlotBox = underlineSlots[bestIdx]!.box;
              targetRef.inkBoundingBox = undefined;
              targetRef.autoRecoveredFromMisalignment = true;
              recovered = true;
            }
          }
        }

        if (recovered) {
          anyRecovered = true;
          allBoxes = resolvedTargets.map((t) => ({
            subquestionId: t.subquestion.id,
            box: t.sourceBox
          }));
        }
      }

      if (anyRecovered) {
        pixelTargets = resolvedTargets.map((item) => ({
          ...item,
          pixelBox: buildTargetPixelBox(item, allBoxes)
        }));
      }
    }

    // Nudge small non-flat crop edges outward slightly if ink strokes graze the boundary
    if (params.rubric.questionType === "small" && !isTrueFlatStrip) {
      pixelTargets = pixelTargets.map((item) => {
        if (countInkInPixelBox(inkMask, item.pixelBox) < 24) return item;
        const neighborBoxes = pixelTargets
          .filter((other) => other.subquestion.id !== item.subquestion.id)
          .map((other) => other.pixelBox);
        return {
          ...item,
          pixelBox: nudgeSmallCropEdgesForInk({
            mask: inkMask,
            pixelBox: item.pixelBox,
            neighborBoxes
          })
        };
      });
    }
  }

  // Record high-confidence slot priors ONLY AFTER foreground ink verification passes
  for (const item of pixelTargets) {
    if (item.usedBatchPriorFallback || item.autoRecoveredFromMisalignment) continue;
    const region = regionMap.get(item.subquestion.id);
    if (!region || !isValidNormalizedBox(region.printedSlotBox) || region.confidence < 0.78) continue;
    const inkVerified =
      !inkMask
      || !hasSubstantialInk
      || !item.hasStudentInk
      || countInkInPixelBox(inkMask, item.pixelBox) >= 24;
    if (inkVerified) {
      recordHighConfidenceSlotBox(priorKey, item.subquestion.id, region.printedSlotBox);
    }
  }

  const anchorMapFileName = "nextgen-anchor-map.webp";
  const anchorBoxesToRender: AnchorRenderBox[] = pixelTargets
    .filter((item) => item.shouldShowPrintedAnchorBox || Boolean(item.inkBoundingBox))
    .map((item) => ({
      index: item.index,
      subquestionId: item.subquestion.id,
      ...(item.shouldShowPrintedAnchorBox && item.printedSlotBox
        ? { printedPixelBox: normalizedBoxToExactPixelBox(item.printedSlotBox, imageWidth, imageHeight) }
        : {}),
      ...(item.hasStudentInk && item.inkBoundingBox
        ? { inkPixelBox: normalizedBoxToExactPixelBox(item.inkBoundingBox, imageWidth, imageHeight) }
        : {})
    }));

  const crops = new Map<string, ComposedSubquestionVisual>();
  const [anchorMapBuffer] = await Promise.all([
    renderAnchorMapWebp({
      imageBuffer: params.imageBuffer,
      decodedPage,
      imageWidth,
      imageHeight,
      boxes: anchorBoxesToRender,
      showLegend: !params.blindPerception.isSheetEntirelyBlank
    }),
    ...pixelTargets.map(async (item) => {
      const safeId = item.subquestion.id.replace(/[^a-zA-Z0-9._-]/g, "_");
      const artifactFileName = `nextgen-subquestion-${safeId}-crop.webp`;
      const extracted = await extractAndUpscaleCrop({
        imageBuffer: params.imageBuffer,
        decodedPage,
        pixelBox: item.pixelBox,
        skipUpscale: params.skipUpscale
      });
      const inkRowBands = extractInkRowBands(inkMask, item.pixelBox);
      const foregroundInkPixels = inkMask ? countInkInPixelBox(inkMask, item.pixelBox) : undefined;
      const cropEmptyOrMisaligned = Boolean(
        inkMask
        && hasSubstantialInk
        && item.hasStudentInk
        && (foregroundInkPixels ?? 0) < 24
      );

      const region = regionMap.get(item.subquestion.id);
      const isDiagramSlot = isDiagramSubquestion(item.subquestion, region, params.rubric);
      const strikeAnalysis =
        inkMask
        && hasSubstantialInk
        && (foregroundInkPixels ?? 0) >= 24
        && params.rubric.questionType === "small"
        && !isDiagramSlot
        && rubricProfile.gradingParadigm !== "visual_diagram"
        && isChoiceSubquestion(item.subquestion, region, params.rubric)
          ? analyzeChoiceCropStrikeThrough(inkMask, item.pixelBox)
          : undefined;

      crops.set(item.subquestion.id, {
        subquestionId: item.subquestion.id,
        title: item.subquestion.title,
        cropAudit: {
          subquestionId: item.subquestion.id,
          title: item.subquestion.title,
          sourceBox: item.sourceBox,
          ...(item.printedSlotBox ? { printedSlotBox: item.printedSlotBox } : {}),
          ...(item.inkBoundingBox ? { inkBoundingBox: item.inkBoundingBox } : {}),
          pixelBox: item.pixelBox,
          upscaleFactor: extracted.upscaleFactor,
          outputWidth: extracted.outputWidth,
          outputHeight: extracted.outputHeight,
          usedBatchPriorFallback: item.usedBatchPriorFallback,
          artifactFileName,
          ...(foregroundInkPixels !== undefined ? { foregroundInkPixels } : {}),
          ...(cropEmptyOrMisaligned ? { cropEmptyOrMisaligned: true } : {}),
          ...(item.autoRecoveredFromMisalignment ? { autoRecoveredFromMisalignment: true } : {}),
          ...(strikeAnalysis?.suspectedStrikeThrough ? { suspectedStrikeThrough: true } : {}),
          ...(strikeAnalysis?.suspectedStrikeThrough && strikeAnalysis.metrics
            ? { strikeThroughMetrics: strikeAnalysis.metrics }
            : {})
        },
        cropBuffer: extracted.buffer,
        cropImage: {
          mimeType: "image/webp",
          base64: extracted.buffer.toString("base64"),
          label: `小问 ${item.subquestion.id} (${item.subquestion.title}) 局部高清切片`
        },
        ...(inkRowBands.length > 0 ? { inkRowBands } : {})
      });
    })
  ]);

  return {
    imageWidth,
    imageHeight,
    anchorMapFileName,
    anchorMapBuffer,
    anchorMapImage: {
      mimeType: "image/webp",
      base64: anchorMapBuffer.toString("base64"),
      label: "学生答卷全局带框定位锚点图"
    },
    crops,
    durationMs: Math.round(performance.now() - start)
  };
}

export async function composeExpandedArbiterCrop(params: {
  imageBuffer: Buffer;
  decodedPage?: DecodedPageContext | null;
  imageWidth: number;
  imageHeight: number;
  subquestionId: string;
  title: string;
  sourceBox: NormalizedBox;
  allBoxes: ReadonlyArray<{ subquestionId: string; box: NormalizedBox }>;
}): Promise<{ fileName: string; buffer: Buffer; image: { mimeType: string; base64: string; label: string } }> {
  const expandedBox = computeSafeNextGenPixelBox({
    targetBox: params.sourceBox,
    allBoxes: params.allBoxes,
    subquestionId: params.subquestionId,
    imageWidth: params.imageWidth,
    imageHeight: params.imageHeight,
    expansionMultiplier: 1.85
  });
  const extracted = await extractAndUpscaleCrop({
    imageBuffer: params.imageBuffer,
    decodedPage: params.decodedPage,
    pixelBox: expandedBox
  });
  const safeId = params.subquestionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const fileName = `nextgen-arbiter-${safeId}-expanded.webp`;
  return {
    fileName,
    buffer: extracted.buffer,
    image: {
      mimeType: "image/webp",
      base64: extracted.buffer.toString("base64"),
      label: `小问 ${params.subquestionId} (${params.title}) 冲突仲裁扩视野超清图`
    }
  };
}

function extractHandwrittenGlyphMacroBox(
  mask: ForegroundInkMask | null,
  pixelBox: { left: number; top: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number
): { left: number; top: number; width: number; height: number } {
  if (!mask) return pixelBox;
  const extracted = extractChoiceGlyphComponents(mask, pixelBox);
  if (!extracted || extracted.components.length === 0) {
    return extractTightInkRegion(mask, pixelBox, imageWidth, imageHeight, 10, 8);
  }

  const { h, components } = extracted;
  const largeComps = components.filter((c) => c.area >= 45);
  let filtered = components;

  if (largeComps.length > 0) {
    const centersY = largeComps.map((c) => (c.minY + c.maxY) / 2);
    const medianCenterY = median(centersY);
    const kept = components.filter((c) => {
      const touchesBoundary = c.minY <= 1 || c.maxY >= h - 2;
      if (!touchesBoundary) return true;
      const cy = (c.minY + c.maxY) / 2;
      return Math.abs(cy - medianCenterY) <= 16;
    });
    if (kept.length > 0) filtered = kept;
  }

  let minX = filtered[0]!.minX;
  let maxX = filtered[0]!.maxX;
  let minY = filtered[0]!.minY;
  let maxY = filtered[0]!.maxY;
  for (const c of filtered) {
    if (c.minX < minX) minX = c.minX;
    if (c.maxX > maxX) maxX = c.maxX;
    if (c.minY < minY) minY = c.minY;
    if (c.maxY > maxY) maxY = c.maxY;
  }

  const absX0 = Math.max(0, pixelBox.left);
  const absY0 = Math.max(0, pixelBox.top);
  const padX = 10;
  const padY = 8;
  const left = Math.max(0, absX0 + minX - padX);
  const top = Math.max(0, absY0 + minY - padY);
  const right = Math.min(imageWidth, absX0 + maxX + 1 + padX);
  const bottom = Math.min(imageHeight, absY0 + maxY + 1 + padY);

  return {
    left,
    top,
    width: Math.max(16, right - left),
    height: Math.max(16, bottom - top)
  };
}

export async function composeStrokeCalibrationCollage(params: {
  imageBuffer: Buffer;
  decodedPage?: DecodedPageContext | null;
  imageWidth: number;
  imageHeight: number;
  targetSubquestionId: string;
  targetTitle: string;
  targetPixelBox: { left: number; top: number; width: number; height: number };
  peerCrops: ReadonlyArray<{
    subquestionId: string;
    title: string;
    pixelBox: { left: number; top: number; width: number; height: number };
  }>;
}): Promise<{ fileName: string; buffer: Buffer; image: NextGenImageAsset }> {
  const resolvedPage = params.decodedPage ?? (await decodeStudentPageContext(params.imageBuffer));
  const inkMask = resolvedPage?.inkMask ?? null;
  const targetTight = extractHandwrittenGlyphMacroBox(
    inkMask,
    params.targetPixelBox,
    params.imageWidth,
    params.imageHeight
  );
  const peers = params.peerCrops
    .filter((p) => p.subquestionId !== params.targetSubquestionId)
    .slice(0, 2)
    .map((peer) => ({
      subquestionId: peer.subquestionId,
      title: peer.title,
      box: extractHandwrittenGlyphMacroBox(inkMask, peer.pixelBox, params.imageWidth, params.imageHeight)
    }));

  const safeId = params.targetSubquestionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const fileName = `nextgen-arbiter-${safeId}-calibration.png`;
  let scale = Math.max(4, Math.min(8, Math.floor(300 / Math.max(24, targetTight.height))));

  while (scale >= 1) {
    const margin = 16;
    const headerH = 30;
    const peerGap = 24;
    const targetUpW = targetTight.width * scale;
    const targetUpH = targetTight.height * scale;
    const peerUps = peers.map((p) => ({
      subquestionId: p.subquestionId,
      box: p.box,
      w: p.box.width * scale,
      h: p.box.height * scale
    }));
    const peersRowW = peerUps.reduce((sum, p) => sum + p.w, 0) + Math.max(0, peerUps.length - 1) * peerGap;
    const peersRowH = peerUps.length > 0 ? Math.max(...peerUps.map((p) => p.h)) : 0;

    if (scale > 2 && (targetUpW > COLLAGE_MAX_WIDTH_PX || peersRowW > COLLAGE_MAX_WIDTH_PX)) {
      scale -= 1;
      continue;
    }

    const canvasWidth = Math.max(640, targetUpW + margin * 2, peersRowW + margin * 2);
    const targetTop = headerH + 12;
    const peersHeaderTop = peerUps.length > 0 ? targetTop + targetUpH + 16 : 0;
    const peersTop = peerUps.length > 0 ? peersHeaderTop + headerH + 12 : 0;
    const canvasHeight = peerUps.length > 0 ? peersTop + peersRowH + 16 : targetTop + targetUpH + 16;

    const targetBuf = await sharpFromDecodedOrBuffer(params.imageBuffer, resolvedPage)
      .extract(targetTight)
      .resize(targetUpW, targetUpH, { kernel: sharp.kernel.nearest, fit: "fill" })
      .png({ compressionLevel: 3 })
      .toBuffer();

    const peerBufs = await Promise.all(
      peerUps.map((p) =>
        sharpFromDecodedOrBuffer(params.imageBuffer, resolvedPage)
          .extract(p.box)
          .resize(p.w, p.h, { kernel: sharp.kernel.nearest, fit: "fill" })
          .png({ compressionLevel: 3 })
          .toBuffer()
      )
    );

    const targetLabel = `TARGET ${params.targetSubquestionId} (${scale}x PIXEL-EXACT NEAREST)`;
    const peerLabel = `SAME-STUDENT CALIBRATION (${peerUps.map((p) => p.subquestionId).join(", ")})`;

    const svgParts: string[] = [
      `<rect x="0" y="0" width="${canvasWidth}" height="${canvasHeight}" fill="#ffffff" />`,
      `<rect x="0" y="0" width="${canvasWidth}" height="${headerH}" fill="#0f172a" />`,
      `<text x="14" y="21" font-family="Arial, sans-serif" font-size="14" font-weight="bold" fill="#ffffff">${escapeXml(targetLabel)}</text>`,
      `<rect x="${margin - 1}" y="${targetTop - 1}" width="${targetUpW + 2}" height="${targetUpH + 2}" fill="none" stroke="#94a3b8" stroke-width="1" />`
    ];

    const composites: Array<{ input: Buffer; left: number; top: number }> = [
      { input: targetBuf, left: margin, top: targetTop }
    ];

    if (peerUps.length > 0) {
      svgParts.push(
        `<rect x="0" y="${peersHeaderTop}" width="${canvasWidth}" height="${headerH}" fill="#1e293b" />`,
        `<text x="14" y="${peersHeaderTop + 21}" font-family="Arial, sans-serif" font-size="14" font-weight="bold" fill="#ffffff">${escapeXml(peerLabel)}</text>`
      );
      let cursorX = margin;
      for (let i = 0; i < peerUps.length; i += 1) {
        const p = peerUps[i]!;
        svgParts.push(
          `<rect x="${cursorX - 1}" y="${peersTop - 1}" width="${p.w + 2}" height="${p.h + 2}" fill="none" stroke="#cbd5e1" stroke-width="1" />`
        );
        composites.push({ input: peerBufs[i]!, left: cursorX, top: peersTop });
        cursorX += p.w;
        if (i < peerUps.length - 1) {
          const dividerX = cursorX + Math.floor(peerGap / 2);
          svgParts.push(
            `<line x1="${dividerX}" y1="${peersTop}" x2="${dividerX}" y2="${peersTop + peersRowH}" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="4,4" />`
          );
          cursorX += peerGap;
        }
      }
    }

    const bgSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${canvasHeight}" viewBox="0 0 ${canvasWidth} ${canvasHeight}">${svgParts.join("")}</svg>`,
      "utf8"
    );

    const buffer = await sharp(bgSvg)
      .composite(composites)
      .png({ compressionLevel: 9 })
      .toBuffer();

    if (buffer.length <= MAX_IMAGE_BYTES || scale === 1) {
      return {
        fileName,
        buffer,
        image: {
          mimeType: "image/png",
          base64: buffer.toString("base64"),
          label: `小问 ${params.targetSubquestionId} (${params.targetTitle}) 无损 ${scale}x 最近邻像素微距与同卷笔迹校准拼版`
        }
      };
    }
    scale -= 1;
  }

  throw new Error("无法生成同卷笔迹校准拼版");
}
