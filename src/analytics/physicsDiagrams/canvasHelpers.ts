import { clampNumber } from "./types";

export const LAB_PALETTE = {
  bg: "#f8fafd",
  bgCard: "#ffffff",
  grid: "rgba(15, 23, 42, 0.04)",
  gridStrong: "rgba(15, 23, 42, 0.08)",
  ink: "#0f172a",
  body: "#1e293b",
  muted: "#55637a",
  rail: "#334155",
  railLight: "#cbd5e1",
  primary: "#3b5bdb",
  primarySoft: "rgba(59, 91, 219, 0.12)",
  success: "#087b58",
  successSoft: "rgba(8, 123, 88, 0.12)",
  amber: "#b7791f",
  amberFill: "#d97706",
  amberStroke: "#78350f",
  amberSoft: "rgba(183, 121, 31, 0.14)",
  danger: "#b33643",
  dangerSoft: "rgba(179, 54, 67, 0.12)",
  teal: "#0f766e",
  violet: "#5b21b6"
} as const;

export const CANVAS_FONT_SANS = '"Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Microsoft YaHei UI", sans-serif';
export const CANVAS_FONT_MONO = '"Cascadia Code", "Consolas", "Segoe UI", monospace';

export function clearLabCanvas(ctx: CanvasRenderingContext2D, w: number, h: number, gridStep = 28): void {
  ctx.fillStyle = LAB_PALETTE.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.strokeStyle = LAB_PALETTE.grid;
  ctx.lineWidth = 1;
  for (let x = gridStep; x < w; x += gridStep) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
    ctx.stroke();
  }
  for (let y = gridStep; y < h; y += gridStep) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  lineWidth = 2,
  dash: number[] = []
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

export function drawArrow(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  lineWidth = 2.4,
  headSize = 9
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 3) return;
  const ux = dx / len;
  const uy = dy / len;
  const head = Math.min(headSize, len * 0.42);
  const shaftEndX = x2 - ux * (head * 0.72);
  const shaftEndY = y2 - uy * (head * 0.72);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - ux * head - uy * head * 0.46, y2 - uy * head + ux * head * 0.46);
  ctx.lineTo(x2 - ux * head + uy * head * 0.46, y2 - uy * head - ux * head * 0.46);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export interface TagPillOptions {
  color?: string;
  bg?: string;
  border?: string;
  fontSize?: number;
  align?: "center" | "left" | "right";
  canvasW?: number;
  canvasH?: number;
  padX?: number;
  padY?: number;
}

/**
 * Draws a crisp, readable pill tag clamped inside canvas bounds so text never clips off-screen.
 */
export function drawTagPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts: TagPillOptions = {}
): { x: number; y: number; w: number; h: number } {
  const fontSize = opts.fontSize ?? 12.5;
  const padX = opts.padX ?? 8;
  const padY = opts.padY ?? 4;
  const canvasW = opts.canvasW ?? 920;
  const canvasH = opts.canvasH ?? 460;
  const margin = 8;

  ctx.save();
  ctx.font = `700 ${fontSize}px ${CANVAS_FONT_SANS}`;
  const textW = ctx.measureText(text).width;
  const boxW = textW + padX * 2;
  const boxH = fontSize + padY * 2 + 2;

  let left = x - boxW / 2;
  if (opts.align === "left") left = x;
  else if (opts.align === "right") left = x - boxW;
  let top = y - boxH / 2;

  left = clampNumber(left, margin, Math.max(margin, canvasW - boxW - margin));
  top = clampNumber(top, margin, Math.max(margin, canvasH - boxH - margin));

  ctx.fillStyle = opts.bg ?? "rgba(255, 255, 255, 0.94)";
  ctx.strokeStyle = opts.border ?? "rgba(15, 23, 42, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(left, top, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = opts.color ?? LAB_PALETTE.ink;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, left + padX, top + boxH / 2 + 0.5);
  ctx.restore();

  return { x: left, y: top, w: boxW, h: boxH };
}

/**
 * Draws a subscripted physics quantity inside a frosted pill, e.g. `v` + sub `物` + ` = 4.20 m/s`.
 */
export function drawPhysicsLabelPill(
  ctx: CanvasRenderingContext2D,
  parts: { base: string; sub?: string; suffix?: string },
  x: number,
  y: number,
  opts: TagPillOptions = {}
): { x: number; y: number; w: number; h: number } {
  const fontSize = opts.fontSize ?? 12.5;
  const subSize = Math.max(9.5, Math.round(fontSize * 0.74));
  const padX = opts.padX ?? 8;
  const padY = opts.padY ?? 4;
  const canvasW = opts.canvasW ?? 920;
  const canvasH = opts.canvasH ?? 460;
  const margin = 8;

  ctx.save();
  ctx.font = `700 ${fontSize}px ${CANVAS_FONT_SANS}`;
  const baseW = ctx.measureText(parts.base).width;
  const suffixW = parts.suffix ? ctx.measureText(parts.suffix).width : 0;
  ctx.font = `700 ${subSize}px ${CANVAS_FONT_SANS}`;
  const subW = parts.sub ? ctx.measureText(parts.sub).width : 0;

  const boxW = baseW + subW + suffixW + padX * 2;
  const boxH = fontSize + padY * 2 + 2;

  let left = x - boxW / 2;
  if (opts.align === "left") left = x;
  else if (opts.align === "right") left = x - boxW;
  let top = y - boxH / 2;

  left = clampNumber(left, margin, Math.max(margin, canvasW - boxW - margin));
  top = clampNumber(top, margin, Math.max(margin, canvasH - boxH - margin));

  ctx.fillStyle = opts.bg ?? "rgba(255, 255, 255, 0.94)";
  ctx.strokeStyle = opts.border ?? "rgba(15, 23, 42, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(left, top, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();

  const cy = top + boxH / 2;
  ctx.fillStyle = opts.color ?? LAB_PALETTE.ink;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${fontSize}px ${CANVAS_FONT_SANS}`;
  let curX = left + padX;
  ctx.fillText(parts.base, curX, cy);
  curX += baseW;

  if (parts.sub) {
    ctx.font = `700 ${subSize}px ${CANVAS_FONT_SANS}`;
    ctx.fillText(parts.sub, curX, cy + fontSize * 0.24);
    curX += subW;
  }

  if (parts.suffix) {
    ctx.font = `700 ${fontSize}px ${CANVAS_FONT_SANS}`;
    ctx.fillText(parts.suffix, curX, cy);
  }
  ctx.restore();

  return { x: left, y: top, w: boxW, h: boxH };
}

export function drawHatchSurface(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  hatchSide: 1 | -1 = 1,
  color = "#64748b"
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 4) return;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy * hatchSide;
  const ny = ux * hatchSide;

  ctx.save();
  ctx.strokeStyle = LAB_PALETTE.rail;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.15;
  const spacing = 11;
  const hatchLen = 8;
  for (let d = 6; d <= len - 4; d += spacing) {
    const sx = x1 + ux * d;
    const sy = y1 + uy * d;
    const ex = sx + (nx - ux * 0.65) * hatchLen;
    const ey = sy + (ny - uy * 0.65) * hatchLen;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawSpringCoil(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  coils = 9,
  amplitude = 12,
  color = "#334155",
  lineWidth = 2.2
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 10) {
    drawLine(ctx, x1, y1, x2, y2, color, lineWidth);
    return;
  }
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const lead = Math.min(14, len * 0.12);
  const bodyLen = Math.max(4, len - lead * 2);
  const segCount = coils * 2;
  const amp = Math.min(amplitude, Math.max(6, bodyLen / (coils * 0.9)));

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 + ux * lead, y1 + uy * lead);
  for (let i = 1; i < segCount; i += 1) {
    const frac = i / segCount;
    const side = i % 2 === 1 ? 1 : -1;
    const px = x1 + ux * (lead + frac * bodyLen) + nx * amp * side;
    const py = y1 + uy * (lead + frac * bodyLen) + ny * amp * side;
    ctx.lineTo(px, py);
  }
  ctx.lineTo(x2 - ux * lead, y2 - uy * lead);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

export function drawPhysicsBlock(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  opts: {
    fill?: string;
    stroke?: string;
    label?: string;
    subLabel?: string;
    labelColor?: string;
    rotation?: number;
  } = {}
): void {
  ctx.save();
  ctx.translate(cx, cy);
  if (opts.rotation) ctx.rotate(opts.rotation);
  ctx.fillStyle = opts.fill ?? "#f59e0b";
  ctx.strokeStyle = opts.stroke ?? "#78350f";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, 5);
  ctx.fill();
  ctx.stroke();

  if (opts.label && opts.subLabel) {
    ctx.fillStyle = opts.labelColor ?? "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 14px ${CANVAS_FONT_SANS}`;
    ctx.fillText(opts.label, 0, -8);
    ctx.font = `650 11px ${CANVAS_FONT_SANS}`;
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fillText(opts.subLabel, 0, 9);
  } else if (opts.label) {
    ctx.fillStyle = opts.labelColor ?? "#ffffff";
    ctx.font = `800 13.5px ${CANVAS_FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(opts.label, 0, 0.5);
  }
  ctx.restore();
}
