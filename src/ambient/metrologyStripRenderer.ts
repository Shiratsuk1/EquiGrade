import { formatLiveStreamPhaseLabel, type AmbientWorldSnapshot } from "./ambientWorldModel";
import type { InteractiveHitRegion } from "./opticalBenchRenderer";
import {
  METROLOGY_PALETTE,
  MONO_FONT,
  SANS_FONT,
  drawDraftingPaper,
  drawMachinedPanel,
  roundRectPath
} from "./proceduralPrimitives";

interface StripTrackRect {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface StripLayout {
  w: number;
  h: number;
  frameX: number;
  frameY: number;
  frameW: number;
  frameH: number;
  tracks: [StripTrackRect, StripTrackRect, StripTrackRect];
}

function computeStripLayout(w: number, h: number): StripLayout {
  const frameX = 24;
  const frameY = 58;
  const frameW = w - 48;
  const frameH = h - 78;

  const innerX = frameX + 20;
  const innerW = frameW - 40;
  const topPad = 30;
  const gap = 12;
  const trackH = Math.floor((frameH - topPad - 16 - gap * 2) / 3);

  const t1: StripTrackRect = {
    id: "tr-events",
    label: "CH-01 · 真实事件脉冲梳（按实测时间戳与 ×N 折叠高度）",
    x: innerX,
    y: frameY + topPad,
    w: innerW,
    h: trackH
  };
  const t2: StripTrackRect = {
    id: "tr-latency",
    label: "CH-02 · 模型调用三段瀑布柱（TTFB 响应头 / 深度思考 / 流式生成）",
    x: innerX,
    y: t1.y + trackH + gap,
    w: innerW,
    h: trackH
  };
  const t3: StripTrackRect = {
    id: "tr-tokens",
    label: "CH-03 · 实测 Token 吞吐包络（零调用归零基线 · 无伪波形）",
    x: innerX,
    y: t2.y + trackH + gap,
    w: innerW,
    h: trackH
  };

  return { w, h, frameX, frameY, frameW, frameH, tracks: [t1, t2, t3] };
}

/**
 * Layer 1 (Cached Offscreen): Three-track laboratory strip-chart recorder chassis & millimeter grid.
 */
export function renderMetrologyStripStatic(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const L = computeStripLayout(w, h);
  ctx.clearRect(0, 0, w, h);
  drawDraftingPaper(ctx, w, h);

  drawMachinedPanel(ctx, L.frameX, L.frameY, L.frameW, L.frameH, 10, { screws: true, elevation: 1.15 });

  ctx.save();
  ctx.font = `700 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("METROLOGY STRIP RECORDER · 三轨精密工程时序纸带", L.frameX + 20, L.frameY + 15);

  for (const track of L.tracks) {
    drawMachinedPanel(ctx, track.x, track.y, track.w, track.h, 5, { recessed: true });

    // Subtle millimeter grid inside each strip window
    ctx.save();
    roundRectPath(ctx, track.x + 1, track.y + 1, track.w - 2, track.h - 2, 4);
    ctx.clip();
    ctx.strokeStyle = "rgba(164, 156, 142, 0.18)";
    ctx.lineWidth = 0.65;
    for (let gx = track.x + 24; gx < track.x + track.w; gx += 24) {
      ctx.beginPath();
      ctx.moveTo(gx, track.y);
      ctx.lineTo(gx, track.y + track.h);
      ctx.stroke();
    }
    const midY = track.y + Math.round(track.h * 0.56);
    ctx.beginPath();
    ctx.moveTo(track.x, midY);
    ctx.lineTo(track.x + track.w, midY);
    ctx.stroke();

    // Baseline ruling near bottom of track
    ctx.strokeStyle = "#cbc4b7";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(track.x + 8, track.y + track.h - 10);
    ctx.lineTo(track.x + track.w - 8, track.y + track.h - 10);
    ctx.stroke();
    ctx.restore();

    // Track header caption
    ctx.font = `600 9px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(track.label, track.x + 10, track.y + 6);
  }

  ctx.font = `600 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText("HENGZHUN · ZERO-SYNTHETIC TELEMETRY STRIP", 16, h - 10);
  ctx.restore();
}

/**
 * Layer 2 (Dynamic): Draws strictly real timestamps, real 3-phase model calls, and real token rates.
 */
export function renderMetrologyStripDynamic(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  world: AmbientWorldSnapshot,
  hoveredHitId: string | null
): InteractiveHitRegion[] {
  const L = computeStripLayout(w, h);
  const hits: InteractiveHitRegion[] = [];
  ctx.clearRect(0, 0, w, h);

  // Top-right time window badge
  ctx.save();
  ctx.font = `600 9.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSecondary;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(world.timeWindowLabel, L.frameX + L.frameW - 20, L.frameY + 15);
  ctx.restore();

  const [trEvents, trLatency, trTokens] = L.tracks;

  // ── Track 1: Real Event Impulse Comb ──
  const pulses = world.eventPulses;
  ctx.save();
  ctx.font = `700 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSecondary;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(`${pulses.length} spans`, trEvents.x + trEvents.w - 10, trEvents.y + 6);

  const t1BaseY = trEvents.y + trEvents.h - 10;
  const t1PlotH = Math.max(18, trEvents.h - 32);
  if (pulses.length === 0) {
    ctx.font = `500 10px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("静待真实事件脉冲写入", trEvents.x + trEvents.w / 2, trEvents.y + trEvents.h / 2 + 4);
  } else {
    const maxRepeat = Math.max(1, ...pulses.map((p) => p.repeatCount));
    const pad = 16;
    const spanW = trEvents.w - pad * 2;
    pulses.forEach((p) => {
      const px = Math.round(trEvents.x + pad + p.tNorm * spanW);
      const normH = Math.max(0.24, Math.log1p(p.repeatCount) / Math.log1p(maxRepeat));
      const stemH = Math.round(normH * t1PlotH);
      const color =
        p.level === "error"
          ? METROLOGY_PALETTE.signalCrimson
          : p.level === "warning"
            ? METROLOGY_PALETTE.signalAmber
            : p.level === "success"
              ? METROLOGY_PALETTE.signalEmerald
              : METROLOGY_PALETTE.signalCobalt;
      ctx.strokeStyle = color;
      ctx.lineWidth = p.repeatCount > 1 ? 2.1 : 1.3;
      ctx.beginPath();
      ctx.moveTo(px, t1BaseY);
      ctx.lineTo(px, t1BaseY - stemH);
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(px, t1BaseY - stemH, p.repeatCount > 1 ? 2.6 : 1.9, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.restore();

  // ── Track 2: Real 3-Phase Model Latency Stacked Bars ──
  const bars = world.modelLatencyBars;
  ctx.save();
  const maxMs = Math.max(1000, ...bars.map((b) => b.totalMs));
  ctx.font = `700 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSecondary;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(
    bars.length > 0 ? `${bars.length} calls · peak ${(maxMs / 1000).toFixed(1)}s` : "0 calls",
    trLatency.x + trLatency.w - 10,
    trLatency.y + 6
  );

  const t2BaseY = trLatency.y + trLatency.h - 10;
  const t2PlotH = Math.max(18, trLatency.h - 32);
  if (bars.length === 0) {
    ctx.font = `500 10px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("暂无模型调用耗时样本（TTFB / 思考 / 流式均为真实实测值）", trLatency.x + trLatency.w / 2, trLatency.y + trLatency.h / 2 + 4);
  } else {
    const pad = 16;
    const spanW = trLatency.w - pad * 2;
    const gap = 5;
    const barW = Math.max(8, Math.min(24, (spanW - gap * (bars.length - 1)) / bars.length));
    const totalW = bars.length * barW + (bars.length - 1) * gap;
    const startX = trLatency.x + pad + Math.max(0, spanW - totalW);

    bars.forEach((b, idx) => {
      const bx = Math.round(startX + idx * (barW + gap));
      const hitId = `lat-${b.id}`;
      const hovered = hoveredHitId === hitId;
      const totalH = Math.max(6, Math.round((b.totalMs / maxMs) * t2PlotH));
      const denom = Math.max(1, b.headersMs + b.thinkingMs + b.streamMs);
      const hHead = Math.round((b.headersMs / denom) * totalH);
      const hThink = Math.round((b.thinkingMs / denom) * totalH);
      const hStream = Math.max(2, totalH - hHead - hThink);

      let cursorY = t2BaseY;
      // Headers (sky cyan)
      if (hHead > 0) {
        ctx.fillStyle = b.failed ? METROLOGY_PALETTE.signalCrimson : "#0ea5e9";
        ctx.fillRect(bx, cursorY - hHead, barW, hHead);
        cursorY -= hHead;
      }
      // Thinking (cobalt indigo)
      if (hThink > 0) {
        ctx.fillStyle = b.failed ? "#ef4444" : METROLOGY_PALETTE.signalCobalt;
        ctx.fillRect(bx, cursorY - hThink, barW, hThink);
        cursorY -= hThink;
      }
      // Streaming (emerald)
      if (hStream > 0 && (!b.isLive || b.streamMs > 0 || (b.headersMs === 0 && b.thinkingMs === 0))) {
        ctx.fillStyle = b.failed ? "#f87171" : METROLOGY_PALETTE.signalEmerald;
        ctx.fillRect(bx, cursorY - hStream, barW, hStream);
      }

      if (b.isLive) {
        ctx.strokeStyle = METROLOGY_PALETTE.signalCobalt;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(bx - 1, t2BaseY - totalH - 1, barW + 2, totalH + 2);
        ctx.fillStyle = METROLOGY_PALETTE.signalCobalt;
        ctx.beginPath();
        ctx.arc(bx + barW / 2, Math.max(trLatency.y + 22, t2BaseY - totalH - 5), 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (hovered) {
        ctx.strokeStyle = METROLOGY_PALETTE.inkPrimary;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(bx - 1, t2BaseY - totalH - 1, barW + 2, totalH + 2);
      }

      hits.push({
        id: hitId,
        x: bx - 2,
        y: trLatency.y + 18,
        w: barW + 4,
        h: trLatency.h - 22,
        operationId: b.operationId || undefined,
        tooltipTitle: b.isLive ? `进行中 · ${b.routeLabel} · ${b.model}` : `${b.routeLabel} · ${b.model}`,
        tooltipBody: b.isLive
          ? `阶段 ${b.livePhase ? formatLiveStreamPhaseLabel(b.livePhase) : "流式"} · 已耗时 ${(b.totalMs / 1000).toFixed(2)}s（响应头 ${b.headersMs}ms / 思考 ${b.thinkingMs}ms / 流式 ${b.streamMs}ms）· 已收 ${b.receivedChars ?? 0} 字 · ${b.charsPerSec ?? 0} 字/秒`
          : `总计 ${(b.totalMs / 1000).toFixed(2)}s（响应头 ${b.headersMs}ms / 思考 ${b.thinkingMs}ms / 流式 ${b.streamMs}ms）${b.failed ? " · 失败" : ""}`
      });
    });
  }
  ctx.restore();

  // ── Track 3: Real Token Throughput Step Envelope (Zero Fake Sine Waves!) ──
  const rates = world.tokenRatePoints;
  ctx.save();
  const peakTok = Math.max(10, ...rates.map((r) => r.tokPerSec));
  const scaleMaxTok = peakTok * 1.18;
  ctx.font = `700 9px ${MONO_FONT}`;
  ctx.fillStyle = world.currentTokPerSec > 0
    ? METROLOGY_PALETTE.signalCobalt
    : rates.length > 0
      ? METROLOGY_PALETTE.signalEmerald
      : METROLOGY_PALETTE.inkSubtle;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(
    world.liveModelStreams.length > 0
      ? `实时 ${world.currentTokPerSec.toFixed(1)} tok/s（${world.liveCharsPerSec} 字/秒）· 峰值 ${peakTok.toFixed(1)} tok/s`
      : rates.length > 0
        ? `峰值 ${peakTok.toFixed(1)} tok/s · 实时 0.0 tok/s`
        : "实时 0.0 tok/s · 空闲归零",
    trTokens.x + trTokens.w - 10,
    trTokens.y + 6
  );

  const t3BaseY = trTokens.y + trTokens.h - 10;
  const t3PlotH = Math.max(18, trTokens.h - 32);

  if (rates.length === 0) {
    // True flat zero baseline when idle
    ctx.strokeStyle = METROLOGY_PALETTE.signalEmerald;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(trTokens.x + 14, t3BaseY);
    ctx.lineTo(trTokens.x + trTokens.w - 14, t3BaseY);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.font = `500 10px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("空闲归零基线 · 模型流式输出时实时描记真实吞吐速率", trTokens.x + trTokens.w / 2, trTokens.y + trTokens.h / 2 + 2);
  } else {
    const pad = 16;
    const spanW = trTokens.w - pad * 2;
    const pts = rates.map((r, i) => ({
      x: trTokens.x + pad + (rates.length === 1 ? spanW : (i / (rates.length - 1)) * spanW),
      y: t3BaseY - Math.round((r.tokPerSec / scaleMaxTok) * t3PlotH),
      rate: r
    }));

    // Step-envelope shaded area
    const leadX = trTokens.x + pad;
    const singleStartX = Math.max(leadX, pts[0].x - Math.min(180, spanW * 0.22));
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.moveTo(leadX, t3BaseY);
      ctx.lineTo(singleStartX, t3BaseY);
      ctx.lineTo(singleStartX, pts[0].y);
      ctx.lineTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[0].x, t3BaseY);
    } else {
      ctx.moveTo(pts[0].x, t3BaseY);
      ctx.lineTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        const midX = (pts[i - 1].x + pts[i].x) / 2;
        ctx.lineTo(midX, pts[i - 1].y);
        ctx.lineTo(midX, pts[i].y);
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.lineTo(pts[pts.length - 1].x, t3BaseY);
    }
    ctx.closePath();
    const fillGrad = ctx.createLinearGradient(0, trTokens.y + 18, 0, t3BaseY);
    fillGrad.addColorStop(0, "rgba(12, 166, 120, 0.22)");
    fillGrad.addColorStop(1, "rgba(12, 166, 120, 0.02)");
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Crisp recorder ink line
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.moveTo(leadX, t3BaseY);
      ctx.lineTo(singleStartX, t3BaseY);
      ctx.lineTo(singleStartX, pts[0].y);
      ctx.lineTo(pts[0].x, pts[0].y);
    } else {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        const midX = (pts[i - 1].x + pts[i].x) / 2;
        ctx.lineTo(midX, pts[i - 1].y);
        ctx.lineTo(midX, pts[i].y);
        ctx.lineTo(pts[i].x, pts[i].y);
      }
    }
    ctx.strokeStyle = pts.length === 1 && pts[0].rate.isLive ? METROLOGY_PALETTE.signalCobalt : METROLOGY_PALETTE.signalEmerald;
    ctx.lineWidth = 1.9;
    ctx.stroke();

    // Real data point nodes
    pts.forEach((pt) => {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.rate.isLive ? 4.2 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = pt.rate.isLive ? METROLOGY_PALETTE.signalCobalt : METROLOGY_PALETTE.signalEmerald;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.1;
      ctx.stroke();
    });
  }
  ctx.restore();

  return hits;
}
