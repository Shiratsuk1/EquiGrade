/**
 * @deprecated [FROZEN LEGACY PIPELINE]
 * 旧版小题分区切片模块已正式废弃，禁止做进一步改动和调用。
 * 所有大题与小题批改与切图请统一走 NextGen 引擎 (`server/nextgenGrading/visualComposer.ts`)。
 */
import sharp from "sharp";
import { assertLegacyPipelineDisabled } from "./legacyPipelineDeprecation.js";

export interface SubquestionBlankConfig {
  subquestionId: string;
  title: string;
  coordinate: [number, number, number, number];
}

export interface PartitionedCropResult {
  subquestionId: string;
  title: string;
  left: number;
  top: number;
  width: number;
  height: number;
  isBlank: boolean;
  totalSlotInk: number;
  slotLeft: number;
  slotRight: number;
}

/** @deprecated 旧版小题分区切片已正式废弃，禁止调用和进一步改动，请统一使用 NextGen visualComposer。 */
export async function robustPartitionedCrop(
  imageBuffer: Buffer,
  blanksConfig: SubquestionBlankConfig[]
): Promise<Record<string, PartitionedCropResult>> {
  assertLegacyPipelineDisabled("旧版小题分区切片 (robustPartitionedCrop)");
  if (!imageBuffer || imageBuffer.length === 0 || !Array.isArray(blanksConfig) || blanksConfig.length === 0) {
    return {};
  }
  const { data, info } = await sharp(imageBuffer)
    .rotate()
    .toColorspace("srgb")
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  if (!width || !height) return {};
  const stride = info.channels || 1;

  // 1. 全图自适应亮度与二值化
  let sumBrightness = 0;
  for (let i = 0; i < width * height; i++) {
    sumBrightness += data[i * stride]!;
  }
  const avgBg = sumBrightness / (width * height);
  const inkThreshold = Math.max(120, Math.min(195, avgBg * 0.78));

  const rowInk = new Array<number>(height).fill(0);
  const inkGrid: Uint8Array[] = [];

  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(width);
    for (let x = 0; x < width; x++) {
      const b = data[(y * width + x) * stride]!;
      if (b < inkThreshold) {
        row[x] = 1;
        rowInk[y]++;
      }
    }
    inkGrid.push(row);
  }

  // 2. 将小题坐标归一化并按垂直行进行自然聚类 (Row Grouping)
  const normalizedBlanks = blanksConfig.map(b => {
    const c = b.coordinate;
    const isNorm = Math.max(...c) <= 1000;
    const x1 = isNorm ? Math.round((Math.min(c[0], c[2]) / 1000) * width) : Math.min(c[0], c[2]);
    const x2 = isNorm ? Math.round((Math.max(c[0], c[2]) / 1000) * width) : Math.max(c[0], c[2]);
    const y1 = isNorm ? Math.round((Math.min(c[1], c[3]) / 1000) * height) : Math.min(c[1], c[3]);
    const y2 = isNorm ? Math.round((Math.max(c[1], c[3]) / 1000) * height) : Math.max(c[1], c[3]);
    return {
      ...b,
      pxLeft: x1,
      pxRight: x2,
      pxTop: y1,
      pxBottom: y2,
      pxCenterX: (x1 + x2) / 2,
      pxCenterY: (y1 + y2) / 2,
      pxWidth: x2 - x1,
      pxHeight: y2 - y1
    };
  });

  interface BlankRow {
    blanks: typeof normalizedBlanks;
    top?: number;
    bottom?: number;
    height?: number;
  }

  const rows: BlankRow[] = [];
  const sortedByY = [...normalizedBlanks].sort((a, b) => a.pxCenterY - b.pxCenterY);

  for (const b of sortedByY) {
    let matchedRow: BlankRow | null = null;
    for (const r of rows) {
      const avgY = r.blanks.reduce((sum, item) => sum + item.pxCenterY, 0) / r.blanks.length;
      const avgH = r.blanks.reduce((sum, item) => sum + item.pxHeight, 0) / r.blanks.length;
      if (Math.abs(b.pxCenterY - avgY) < Math.max(25, avgH * 0.45)) {
        matchedRow = r;
        break;
      }
    }
    if (matchedRow) {
      matchedRow.blanks.push(b);
    } else {
      rows.push({ blanks: [b] });
    }
  }

  // 3. 确定每行的上下垂直边界（利用行间波谷，防止上下行文字相互侵入）
  rows.sort((r1, r2) => {
    const y1 = r1.blanks.reduce((s, b) => s + b.pxCenterY, 0) / r1.blanks.length;
    const y2 = r2.blanks.reduce((s, b) => s + b.pxCenterY, 0) / r2.blanks.length;
    return y1 - y2;
  });

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const r = rows[rIdx];
    const prevRow = rIdx > 0 ? rows[rIdx - 1] : null;
    const nextRow = rIdx < rows.length - 1 ? rows[rIdx + 1] : null;

    const rowMinY = Math.min(...r.blanks.map(b => b.pxTop));
    const rowMaxY = Math.max(...r.blanks.map(b => b.pxBottom));
    const rowHeight = Math.max(20, rowMaxY - rowMinY);

    let safeTop = Math.max(0, rowMinY - Math.round(rowHeight * 0.25));
    if (prevRow) {
      const prevBottom = Math.max(...prevRow.blanks.map(b => b.pxBottom));
      safeTop = Math.max(safeTop, Math.round((prevBottom + rowMinY) / 2));
    }

    let safeBottom = Math.min(height, rowMaxY + Math.round(rowHeight * 0.25));
    if (nextRow) {
      const nextTop = Math.min(...nextRow.blanks.map(b => b.pxTop));
      safeBottom = Math.min(safeBottom, Math.round((rowMaxY + nextTop) / 2));
    }

    safeTop = Math.max(0, Math.min(height - 1, safeTop));
    safeBottom = Math.max(safeTop + 1, Math.min(height, safeBottom));

    r.top = safeTop;
    r.bottom = safeBottom;
    r.height = safeBottom - safeTop;
  }

  // 4. 对每行内各小题建立严格排他的专属槽位 [slotLeft, slotRight]
  const cropResults: Record<string, PartitionedCropResult> = {};

  for (const r of rows) {
    const lineH = r.height ?? 30;
    const sortedInRow = [...r.blanks].sort((a, b) => a.pxCenterX - b.pxCenterX);

    for (let i = 0; i < sortedInRow.length; i++) {
      const cur = sortedInRow[i];
      const prev = i > 0 ? sortedInRow[i - 1] : null;
      const next = i < sortedInRow.length - 1 ? sortedInRow[i + 1] : null;

      let slotLeft: number;
      let slotRight: number;

      if (prev) {
        slotLeft = Math.round((prev.pxRight + cur.pxLeft) / 2);
      } else {
        slotLeft = Math.max(0, cur.pxLeft - Math.max(24, Math.round(cur.pxWidth * 0.25)));
      }

      if (next) {
        slotRight = Math.round((cur.pxRight + next.pxLeft) / 2);
      } else {
        slotRight = Math.min(width, cur.pxRight + Math.max(36, Math.round(cur.pxWidth * 0.35)));
      }

      slotLeft = Math.max(0, Math.min(width, Math.round(slotLeft)));
      slotRight = Math.max(0, Math.min(width, Math.round(slotRight)));
      if (slotRight < slotLeft) {
        const mid = Math.max(0, Math.min(width, Math.round((slotLeft + slotRight) / 2)));
        slotLeft = mid;
        slotRight = mid;
      }

      // 扫描该专属槽位内的纯手写笔迹
      const scanTop = Math.max(0, Math.min(height - 1, (r.top ?? 0) + Math.max(2, Math.round(lineH * 0.10))));
      const scanBottom = Math.max(scanTop, Math.min(height - 1, (r.top ?? 0) + Math.round(lineH * 0.78)));

      const colInk = new Array<number>(slotRight - slotLeft).fill(0);
      let totalSlotInk = 0;

      for (let x = slotLeft; x < slotRight; x++) {
        let count = 0;
        for (let y = scanTop; y <= scanBottom; y++) {
          if (inkGrid[y]?.[x]) {
            count++;
          }
        }
        colInk[x - slotLeft] = count;
        totalSlotInk += count;
      }

      const minInkThreshold = Math.max(12, Math.round(lineH * 0.28));
      const hasHandwriting = totalSlotInk >= minInkThreshold;

      let finalLeft: number;
      let finalRight: number;

      if (!hasHandwriting) {
        // 留白防借调：仅保留极小安全边距，避免冗余白边膨胀
        const blankPadX = Math.min(16, Math.max(8, Math.round(cur.pxWidth * 0.05)));
        finalLeft = Math.max(slotLeft, cur.pxLeft - blankPadX);
        finalRight = Math.min(slotRight, cur.pxRight + blankPadX);
      } else {
        let inkMinX = slotRight;
        let inkMaxX = slotLeft;

        for (let x = slotLeft; x < slotRight; x++) {
          if (colInk[x - slotLeft] >= 1) {
            if (x < inkMinX) inkMinX = x;
            if (x > inkMaxX) inkMaxX = x;
          }
        }

        const inkW = Math.max(1, inkMaxX - inkMinX);
        const inkCenterX = (inkMinX + inkMaxX) / 2;

        const padX = Math.round(Math.max(lineH * 0.25, Math.min(lineH * 0.50, inkW * 0.22)));
        let wantLeft = Math.round(inkCenterX - (inkW / 2 + padX));
        let wantRight = Math.round(inkCenterX + (inkW / 2 + padX));

        const minSafeMargin = Math.max(12, Math.round(lineH * 0.16));
        wantLeft = Math.min(wantLeft, inkMinX - minSafeMargin);
        wantRight = Math.max(wantRight, inkMaxX + minSafeMargin);

        finalLeft = Math.max(0, Math.max(slotLeft, wantLeft));
        finalRight = Math.min(width, Math.min(slotRight, wantRight));

        if (finalRight - finalLeft < inkW + minSafeMargin * 2) {
          finalLeft = Math.max(0, inkMinX - minSafeMargin);
          finalRight = Math.min(width, inkMaxX + minSafeMargin);
        }
      }

      const clampedLeft = Math.max(0, Math.min(width - 1, Math.round(finalLeft)));
      const maxCropW = width - clampedLeft;
      const minCropW = Math.min(10, maxCropW);
      const cropW = Math.max(minCropW, Math.min(maxCropW, Math.round(finalRight - clampedLeft)));

      const clampedTop = Math.max(0, Math.min(height - 1, Math.round(r.top ?? 0)));
      const maxCropH = height - clampedTop;
      const minCropH = Math.min(10, maxCropH);
      const cropH = Math.max(minCropH, Math.min(maxCropH, Math.round(r.height ?? 30)));

      cropResults[cur.subquestionId] = {
        subquestionId: cur.subquestionId,
        title: cur.title,
        left: clampedLeft,
        top: clampedTop,
        width: cropW,
        height: cropH,
        isBlank: !hasHandwriting,
        totalSlotInk,
        slotLeft,
        slotRight
      };
    }
  }

  return cropResults;
}
