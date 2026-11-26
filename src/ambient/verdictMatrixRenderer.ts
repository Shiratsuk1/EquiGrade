import type { AmbientWorldSnapshot } from "./ambientWorldModel";
import type { InteractiveHitRegion } from "./opticalBenchRenderer";
import {
  METROLOGY_PALETTE,
  MONO_FONT,
  SANS_FONT,
  drawCylindricalBarrel,
  drawDraftingPaper,
  drawMachinedPanel,
  roundRectPath
} from "./proceduralPrimitives";

interface VerdictLayout {
  w: number;
  h: number;
  frameX: number;
  frameY: number;
  frameW: number;
  frameH: number;
  bedX: number;
  bedY: number;
  bedW: number;
  bedH: number;
}

function computeVerdictLayout(w: number, h: number): VerdictLayout {
  const frameX = 24;
  const frameY = 58;
  const frameW = w - 48;
  const frameH = h - 78;
  const bedX = frameX + 54;
  const bedY = frameY + 34;
  const bedW = frameW - 76;
  const bedH = frameH - 72;
  return { w, h, frameX, frameY, frameW, frameH, bedX, bedY, bedW, bedH };
}

/**
 * Layer 1 (Cached Offscreen): Precision machined coordinate caliper table for batch grading verdicts.
 */
export function renderVerdictMatrixStatic(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const L = computeVerdictLayout(w, h);
  ctx.clearRect(0, 0, w, h);
  drawDraftingPaper(ctx, w, h);

  // Main machined instrument chassis
  drawMachinedPanel(ctx, L.frameX, L.frameY, L.frameW, L.frameH, 10, { screws: true, elevation: 1.15 });

  // Recessed precision slot bed
  drawMachinedPanel(ctx, L.bedX, L.bedY, L.bedW, L.bedH, 6, { recessed: true });

  // Top cylindrical guide rail & bottom datum rail along bed
  drawCylindricalBarrel(ctx, L.bedX - 4, L.bedY - 7, L.bedW + 8, 5, { orientation: "horizontal", castShadow: false, radius: 2 });
  drawCylindricalBarrel(ctx, L.bedX - 4, L.bedY + L.bedH + 2, L.bedW + 8, 5, { orientation: "horizontal", castShadow: false, radius: 2 });

  // Left vertical percentage graduation rail (0%, 25%, 50%, 75%, 100%)
  ctx.save();
  const marks = [0, 0.25, 0.5, 0.75, 1];
  for (const m of marks) {
    const y = L.bedY + L.bedH - m * (L.bedH - 22) - 10;
    ctx.strokeStyle = m === 0 || m === 1 ? "#c2bbb0" : "rgba(176, 168, 154, 0.35)";
    ctx.lineWidth = m === 0 ? 1 : 0.75;
    ctx.setLineDash(m === 0 || m === 1 ? [] : [4, 4]);
    ctx.beginPath();
    ctx.moveTo(L.bedX + 2, y);
    ctx.lineTo(L.bedX + L.bedW - 2, y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Left tick & tabular label
    ctx.strokeStyle = "#8c8578";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(L.bedX - 6, y);
    ctx.lineTo(L.bedX, y);
    ctx.stroke();

    ctx.font = `600 9px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${Math.round(m * 100)}%`, L.bedX - 10, y);
  }

  // Chassis header inscription
  ctx.font = `700 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("VERDICT CALIPER MATRIX · 实卷得分与质量标尺", L.bedX, L.frameY + 15);

  ctx.font = `600 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText("HENGZHUN · BATCH QUALITY METROLOGY", 16, h - 10);
  ctx.restore();
}

/**
 * Layer 2 (Dynamic): Renders real machined physical caliper blocks for every real grading trace.
 */
export function renderVerdictMatrixDynamic(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  world: AmbientWorldSnapshot,
  hoveredHitId: string | null
): InteractiveHitRegion[] {
  const L = computeVerdictLayout(w, h);
  const hits: InteractiveHitRegion[] = [];
  ctx.clearRect(0, 0, w, h);

  const items = world.verdictItems;

  // Legend & summary readout top-right of chassis
  ctx.save();
  ctx.font = `600 9.5px ${SANS_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const reviewedCount = items.filter((it) => it.requiresReview).length;
  const arbiterCount = items.filter((it) => it.arbiterTriggered).length;
  ctx.fillStyle = METROLOGY_PALETTE.inkSecondary;
  ctx.fillText(
    `展示最近 ${items.length} 份实卷 · 仲裁 ${arbiterCount} · 存疑 ${reviewedCount}`,
    L.bedX + L.bedW,
    L.frameY + 15
  );
  ctx.restore();

  if (items.length === 0) {
    // Honest, dignified calibrated empty bed — zero fabricated bars
    ctx.save();
    ctx.font = `600 13px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("标尺测绘台就绪 · 尚无已批改实卷记录", L.bedX + L.bedW / 2, L.bedY + L.bedH / 2 - 10);
    ctx.font = `500 11px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
    ctx.fillText(
      "启动自动阅卷或单卷试评后，每份真实答卷将按得分率与小问切分在此刻录实体游标",
      L.bedX + L.bedW / 2,
      L.bedY + L.bedH / 2 + 14
    );
    ctx.restore();
    return hits;
  }

  const slotCount = Math.max(8, items.length);
  const padX = 16;
  const usableW = L.bedW - padX * 2;
  const gap = Math.max(6, Math.min(12, Math.floor(usableW * 0.015)));
  const colW = Math.max(20, Math.min(44, (usableW - gap * (slotCount - 1)) / slotCount));
  const totalBlockW = items.length * colW + (items.length - 1) * gap;
  const startX = L.bedX + padX + Math.max(0, (usableW - totalBlockW) / 2);
  const baseY = L.bedY + L.bedH - 10;
  const maxBarH = L.bedH - 36;

  items.forEach((item, idx) => {
    const bx = Math.round(startX + idx * (colW + gap));
    const hitId = `verdict-${item.operationId}`;
    const isHovered = hoveredHitId === hitId;

    const accent =
      item.status === "failed"
        ? METROLOGY_PALETTE.signalCrimson
        : item.status === "running"
          ? METROLOGY_PALETTE.signalCobalt
          : item.requiresReview || item.arbiterTriggered
            ? METROLOGY_PALETTE.signalAmber
            : METROLOGY_PALETTE.signalEmerald;

    // 1. Machined full-height recessed slot track behind each caliper
    roundRectPath(ctx, bx, L.bedY + 12, colW, maxBarH + 14, 4);
    ctx.fillStyle = isHovered ? "rgba(59, 91, 219, 0.06)" : "rgba(218, 212, 200, 0.24)";
    ctx.fill();
    ctx.strokeStyle = isHovered ? METROLOGY_PALETTE.signalCobalt : "rgba(182, 174, 160, 0.45)";
    ctx.lineWidth = isHovered ? 1.2 : 0.7;
    ctx.stroke();

    // 2. Physical caliper score block proportional to real scoreRatio
    const barH = item.score !== undefined ? Math.max(14, Math.round(item.scoreRatio * maxBarH)) : 18;
    const by = baseY - barH;

    drawCylindricalBarrel(ctx, bx + 2, by, colW - 4, barH, {
      orientation: "vertical",
      castShadow: true,
      radius: 3
    });

    // Translucent semantic glaze band on left edge of caliper block
    ctx.save();
    roundRectPath(ctx, bx + 3, by + 1, 4.5, barH - 2, 2);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.85;
    ctx.fill();
    ctx.restore();

    // Subquestion score division notches engraved across the caliper block
    if (item.segments.length > 1 && barH >= 24) {
      ctx.save();
      ctx.strokeStyle = "rgba(92, 86, 76, 0.42)";
      ctx.lineWidth = 0.8;
      for (let s = 1; s < item.segments.length; s += 1) {
        const sy = by + Math.round((barH * s) / item.segments.length);
        ctx.beginPath();
        ctx.moveTo(bx + 8, sy);
        ctx.lineTo(bx + colW - 4, sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Status pin indicator on top cap of caliper
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx + colW / 2, by - 6, 3, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Numeric score readout above pin
    if (item.score !== undefined && item.maxScore !== undefined) {
      ctx.font = `700 9px ${MONO_FONT}`;
      ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${item.score}`, bx + colW / 2, by - 11);
    }

    // Short label below bottom rail
    ctx.font = `600 8.5px ${MONO_FONT}`;
    ctx.fillStyle = isHovered ? METROLOGY_PALETTE.signalCobalt : METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(item.shortLabel.slice(0, 6), bx + colW / 2, L.bedY + L.bedH + 11);
    ctx.restore();

    const segSummary = item.segments.length
      ? `（${item.segments.map((s) => `${s.id}:${s.score}/${s.maxScore}`).join(" · ")}）`
      : "";
    hits.push({
      id: hitId,
      x: bx - 2,
      y: L.bedY + 8,
      w: colW + 4,
      h: L.bedH,
      operationId: item.operationId,
      tooltipTitle: item.title,
      tooltipBody:
        item.score !== undefined && item.maxScore !== undefined
          ? `得分 ${item.score}/${item.maxScore} 分${segSummary}${item.arbiterTriggered ? " · 已触发冲突仲裁" : ""}${item.requiresReview ? " · 存疑复核" : ""} · 点击查看详情`
          : `状态：${item.status} · 点击查看详情`
    });
  });

  return hits;
}
