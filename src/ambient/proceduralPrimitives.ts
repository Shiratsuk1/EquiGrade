/**
 * Procedural industrial-drafting and physical-materiality primitives for HiDPI Canvas2D.
 *
 * Aesthetic grammar distilled from precision laboratory metrology & CrommaCode study:
 * - 95% warm matte ivory ceramic / brushed anodized aluminum / graphite hairlines
 * - 5% functional optical signal spectrum (only illuminated by real live events)
 * - Consistent top-left 135° soft directional lighting + grounded contact shadows
 * - Three-tier geometric density: monumental frame -> machined flanges/clamps -> micro ticks & slotted screws
 */

export const METROLOGY_PALETTE = {
  paperBg: "#f8f6f1",
  paperEdge: "#efeae0",
  dotGrid: "rgba(130, 122, 108, 0.24)",
  crossGrid: "rgba(130, 122, 108, 0.14)",
  ceramicLight: "#fdfcf9",
  ceramicMid: "#f4f1ea",
  ceramicDeep: "#e6e1d7",
  aluHighlight: "#ffffff",
  aluMid: "#ece8df",
  aluShade: "#d4cec2",
  aluDark: "#b5aea0",
  lineSoft: "#dcd6ca",
  lineMid: "#bfb8aa",
  lineCrisp: "#8c8578",
  inkPrimary: "#1e293b",
  inkSecondary: "#4b5563",
  inkMuted: "#7a7468",
  inkSubtle: "#9e978a",
  shadowAmbient: "rgba(44, 38, 28, 0.085)",
  shadowContact: "rgba(38, 32, 22, 0.16)",
  // 5% functional optical signal spectrum
  signalTeal: "#0d9488",
  signalCobalt: "#3b5bdb",
  signalEmerald: "#0ca678",
  signalAmber: "#d97706",
  signalCrimson: "#dc2626"
} as const;

export const MONO_FONT =
  '"Cascadia Mono", "Consolas", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';
export const SANS_FONT =
  '"Noto Sans SC", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif';

export function polar(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Warm ivory laboratory drafting surface with 16px precision dot matrix and
 * subtle architectural corner registration hairlines.
 */
export function drawDraftingPaper(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const bgGrad = ctx.createRadialGradient(w * 0.45, h * 0.35, 30, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
  bgGrad.addColorStop(0, "#fbfaf6");
  bgGrad.addColorStop(0.68, METROLOGY_PALETTE.paperBg);
  bgGrad.addColorStop(1, "#f2eee6");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // 16px crisp dot grid
  const step = 16;
  ctx.fillStyle = METROLOGY_PALETTE.dotGrid;
  for (let y = 10; y < h; y += step) {
    for (let x = 10; x < w; x += step) {
      ctx.fillRect(x, y, 1.15, 1.15);
    }
  }

  // Subtle major 80px calibration crosses
  ctx.strokeStyle = "rgba(130, 122, 108, 0.16)";
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  for (let y = 10; y < h; y += step * 5) {
    for (let x = 10; x < w; x += step * 5) {
      ctx.moveTo(x - 3, y + 0.5);
      ctx.lineTo(x + 4, y + 0.5);
      ctx.moveTo(x + 0.5, y - 3);
      ctx.lineTo(x + 0.5, y + 4);
    }
  }
  ctx.stroke();
}

/**
 * Counter-sunk machined slotted screw with subtle chamfer and directional shadow.
 */
export function drawSlottedScrew(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  slotAngleDeg = -32
): void {
  ctx.save();
  // Outer recessed chamfer ring
  ctx.beginPath();
  ctx.arc(cx, cy, r + 1, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(120, 112, 98, 0.18)";
  ctx.fill();

  // Screw head dome
  const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.55, "#ebe6dc");
  grad.addColorStop(1, "#c8c1b4");
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "#a8a091";
  ctx.lineWidth = 0.65;
  ctx.stroke();

  // Slotted groove
  const p1 = polar(cx, cy, r * 0.68, slotAngleDeg);
  const p2 = polar(cx, cy, r * 0.68, slotAngleDeg + 180);
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.strokeStyle = "#8a8274";
  ctx.lineWidth = Math.max(0.7, r * 0.24);
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
}

/**
 * Machined ceramic/anodized-aluminum housing panel with dual-layer contact shadow,
 * directional top-left bevel, recessed inner well, and optional corner screws.
 */
export function drawMachinedPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  opts?: {
    screws?: boolean;
    recessed?: boolean;
    elevation?: number;
    fillTop?: string;
    fillBottom?: string;
  }
): void {
  const elev = opts?.elevation ?? 1;
  ctx.save();

  // Soft ambient shadow + tight contact shadow
  if (!opts?.recessed && elev > 0) {
    ctx.save();
    ctx.shadowColor = "rgba(42, 36, 26, 0.10)";
    ctx.shadowBlur = 12 * elev;
    ctx.shadowOffsetX = 2 * elev;
    ctx.shadowOffsetY = 5 * elev;
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = "#f9f7f2";
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = "rgba(38, 32, 22, 0.14)";
    ctx.shadowBlur = 3 * elev;
    ctx.shadowOffsetX = 0.5;
    ctx.shadowOffsetY = 1.5 * elev;
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = "#f9f7f2";
    ctx.fill();
    ctx.restore();
  }

  // Main surface gradient
  const grad = ctx.createLinearGradient(x, y, x + w * 0.35, y + h);
  if (opts?.recessed) {
    grad.addColorStop(0, opts.fillTop ?? "#ebe7de");
    grad.addColorStop(0.22, "#f3f0e8");
    grad.addColorStop(1, opts.fillBottom ?? "#f8f6f0");
  } else {
    grad.addColorStop(0, opts?.fillTop ?? "#fefdfb");
    grad.addColorStop(0.55, "#f6f3ec");
    grad.addColorStop(1, opts?.fillBottom ?? "#eae5db");
  }
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = grad;
  ctx.fill();

  // Inner top-left specular bevel hairline
  if (!opts?.recessed) {
    roundRectPath(ctx, x + 0.8, y + 0.8, w - 1.6, h - 1.6, Math.max(1, r - 0.8));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
    ctx.lineWidth = 1;
    ctx.stroke();
  } else {
    // Inner top recess shadow
    ctx.save();
    roundRectPath(ctx, x, y, w, h, r);
    ctx.clip();
    ctx.strokeStyle = "rgba(70, 62, 48, 0.18)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x, y + 0.8);
    ctx.lineTo(x + w, y + 0.8);
    ctx.moveTo(x + 0.8, y);
    ctx.lineTo(x + 0.8, y + h);
    ctx.stroke();
    ctx.restore();
  }

  // Crisp outer machined graphite border
  roundRectPath(ctx, x, y, w, h, r);
  ctx.strokeStyle = opts?.recessed ? "#c7c0b3" : "#bab2a3";
  ctx.lineWidth = 0.9;
  ctx.stroke();

  if (opts?.screws) {
    const pad = Math.max(7, r * 0.85);
    drawSlottedScrew(ctx, x + pad, y + pad, 2.6, -28);
    drawSlottedScrew(ctx, x + w - pad, y + pad, 2.6, 35);
    drawSlottedScrew(ctx, x + pad, y + h - pad, 2.6, 48);
    drawSlottedScrew(ctx, x + w - pad, y + h - pad, 2.6, -15);
  }

  ctx.restore();
}

/**
 * Cylindrical machined barrel with multi-stop metallic/ceramic shading,
 * directional specular band, core shadow, rim bounce, and contact shadow.
 */
export function drawCylindricalBarrel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  opts?: {
    orientation?: "horizontal" | "vertical";
    flanges?: boolean;
    ribs?: number;
    castShadow?: boolean;
    radius?: number;
  }
): void {
  const horizontal = (opts?.orientation ?? "horizontal") === "horizontal";
  const r = opts?.radius ?? 3;
  ctx.save();

  if (opts?.castShadow !== false) {
    ctx.save();
    ctx.shadowColor = "rgba(42, 36, 26, 0.14)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 6;
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = "#ece8df";
    ctx.fill();
    ctx.restore();
  }

  const grad = horizontal
    ? ctx.createLinearGradient(x, y, x, y + h)
    : ctx.createLinearGradient(x, y, x + w, y);

  // Classic machined aluminum / matte ceramic cylindrical lighting profile
  grad.addColorStop(0.0, "#e5e0d6");
  grad.addColorStop(0.16, "#fdfcf9");
  grad.addColorStop(0.28, "#ffffff");
  grad.addColorStop(0.46, "#f4f1ea");
  grad.addColorStop(0.72, "#dfd9ce");
  grad.addColorStop(0.88, "#c8c1b4");
  grad.addColorStop(1.0, "#dcd6ca");

  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = grad;
  ctx.fill();

  // Optional cooling/machining ribs
  if (opts?.ribs && opts.ribs > 0) {
    ctx.strokeStyle = "rgba(130, 122, 108, 0.35)";
    ctx.lineWidth = 0.8;
    for (let i = 1; i <= opts.ribs; i += 1) {
      if (horizontal) {
        const rx = x + (w * i) / (opts.ribs + 1);
        ctx.beginPath();
        ctx.moveTo(rx, y + 1);
        ctx.lineTo(rx, y + h - 1);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(rx + 1, y + 2);
        ctx.lineTo(rx + 1, y + h - 2);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.65)";
        ctx.stroke();
        ctx.strokeStyle = "rgba(130, 122, 108, 0.35)";
      } else {
        const ry = y + (h * i) / (opts.ribs + 1);
        ctx.beginPath();
        ctx.moveTo(x + 1, ry);
        ctx.lineTo(x + w - 1, ry);
        ctx.stroke();
      }
    }
  }

  // Crisp outer stroke
  roundRectPath(ctx, x, y, w, h, r);
  ctx.strokeStyle = "#a9a193";
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // Optional end flanges (machined collars protruding slightly past barrel)
  if (opts?.flanges) {
    const fw = 6;
    const protrude = 4;
    if (horizontal) {
      drawCylindricalBarrel(ctx, x - 2, y - protrude, fw, h + protrude * 2, {
        orientation: "horizontal",
        castShadow: false,
        radius: 2
      });
      drawCylindricalBarrel(ctx, x + w - fw + 2, y - protrude, fw, h + protrude * 2, {
        orientation: "horizontal",
        castShadow: false,
        radius: 2
      });
    } else {
      drawCylindricalBarrel(ctx, x - protrude, y - 2, w + protrude * 2, fw, {
        orientation: "vertical",
        castShadow: false,
        radius: 2
      });
      drawCylindricalBarrel(ctx, x - protrude, y + h - fw + 2, w + protrude * 2, fw, {
        orientation: "vertical",
        castShadow: false,
        radius: 2
      });
    }
  }

  ctx.restore();
}

/**
 * Monumental cropped concentric vernier phase dial (CrommaCode-inspired structural depth,
 * tailored to Hengzhun's real PluginPhase + 6-probe verification ring).
 */
export function drawMonumentalVernierArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startDeg: number,
  endDeg: number,
  slots: Array<{ angleDeg: number; shortCode: string; label: string }>
): void {
  ctx.save();
  const startRad = (startDeg * Math.PI) / 180;
  const endRad = (endDeg * Math.PI) / 180;

  // 1. Floating directional cast shadow off outer ring onto drafting paper
  ctx.save();
  ctx.shadowColor = "rgba(44, 38, 28, 0.16)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetX = 9;
  ctx.shadowOffsetY = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, startRad, endRad);
  ctx.arc(cx, cy, rInner, endRad, startRad, true);
  ctx.closePath();
  ctx.fillStyle = "#faf8f4";
  ctx.fill();
  ctx.restore();

  // 2. Main dial body ring with subtle ceramic radial gradient
  const ringGrad = ctx.createRadialGradient(cx, cy, rInner, cx, cy, rOuter);
  ringGrad.addColorStop(0, "#f2eee6");
  ringGrad.addColorStop(0.12, "#fdfcf9");
  ringGrad.addColorStop(0.76, "#faf8f4");
  ringGrad.addColorStop(0.84, "#eeeae1");
  ringGrad.addColorStop(0.95, "#fbfaf7");
  ringGrad.addColorStop(1, "#dfd9cd");

  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, startRad, endRad);
  ctx.arc(cx, cy, rInner, endRad, startRad, true);
  ctx.closePath();
  ctx.fillStyle = ringGrad;
  ctx.fill();

  // 3. Concentric machined groove rings
  const rings = [
    { r: rOuter, color: "#9e9688", width: 1.15 },
    { r: rOuter - 5, color: "#ccc5b8", width: 0.7 },
    { r: rOuter - 36, color: "#c2bbb0", width: 0.9 },
    { r: rInner + 28, color: "#cdc6b9", width: 0.85 },
    { r: rInner + 8, color: "#d8d2c6", width: 0.7 },
    { r: rInner, color: "#aba395", width: 1.05 }
  ];
  for (const ring of rings) {
    ctx.beginPath();
    ctx.arc(cx, cy, ring.r, startRad, endRad);
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = ring.width;
    ctx.stroke();
  }

  // 4. Three-tier radial precision graduation ticks (every 0.5 deg fine, 2.5 deg med, 5 deg major)
  for (let deg = startDeg; deg <= endDeg; deg += 0.5) {
    const isMajor = Math.abs(deg % 5) < 0.01;
    const isMed = !isMajor && Math.abs(deg % 2.5) < 0.01;
    const tOuter = rOuter - 6;
    const tInner = isMajor ? rOuter - 20 : isMed ? rOuter - 14 : rOuter - 10.5;
    const p1 = polar(cx, cy, tInner, deg);
    const p2 = polar(cx, cy, tOuter, deg);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = isMajor ? "#7d7669" : isMed ? "#a8a092" : "#cbc4b7";
    ctx.lineWidth = isMajor ? 1.0 : 0.6;
    ctx.stroke();
  }

  // 5. Inner rivet ring along rInner + 18 (machined micro-screws every 4 degrees)
  for (let deg = startDeg + 2; deg <= endDeg - 2; deg += 4) {
    const rp = polar(cx, cy, rInner + 18, deg);
    drawSlottedScrew(ctx, rp.x, rp.y, 2.1, deg + 25);
  }

  // 6. Radial divider flanges & engraved phase labels inside the dial track
  const rLabel = (rInner + 28 + (rOuter - 36)) / 2;
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    // Divider midway between slots
    if (i > 0) {
      const midDeg = (slots[i - 1].angleDeg + slot.angleDeg) / 2;
      const d1 = polar(cx, cy, rInner + 28, midDeg);
      const d2 = polar(cx, cy, rOuter - 36, midDeg);
      ctx.beginPath();
      ctx.moveTo(d1.x, d1.y);
      ctx.lineTo(d2.x, d2.y);
      ctx.strokeStyle = "#d4cec3";
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }

    // Tangential code & label
    const lp = polar(cx, cy, rLabel, slot.angleDeg);
    ctx.save();
    ctx.translate(lp.x, lp.y);
    ctx.rotate((slot.angleDeg * Math.PI) / 180);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `600 9px ${MONO_FONT}`;
    ctx.fillStyle = "#938b7d";
    ctx.fillText(slot.shortCode, 0, -7);
    ctx.font = `600 10.5px ${SANS_FONT}`;
    ctx.fillStyle = "#524c42";
    ctx.fillText(slot.label, 0, 6);
    ctx.restore();
  }

  // 7. Outer concentric collector guide rail (subtle detached precision track)
  const collectorR = rOuter + 28;
  ctx.beginPath();
  ctx.arc(cx, cy, collectorR, startRad, endRad);
  ctx.strokeStyle = "#c9c2b5";
  ctx.lineWidth = 4.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, collectorR, startRad, endRad);
  ctx.strokeStyle = "#f7f4ee";
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, collectorR - 2.1, startRad, endRad);
  ctx.strokeStyle = "#a8a092";
  ctx.lineWidth = 0.7;
  ctx.stroke();

  ctx.restore();
}

/**
 * Machined double-walled capillary conduit with mounting clamps.
 */
export function drawCapillaryConduit(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  opts?: {
    active?: boolean;
    color?: string;
    pulsePos?: number; // 0..1 when a real beat pulse is traveling
    clamps?: boolean;
  }
): void {
  if (points.length < 2) return;
  const tracePath = () => {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i].x, points[i].y);
    }
  };

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Soft grounded shadow under pipe
  ctx.save();
  ctx.translate(1, 2.5);
  tracePath();
  ctx.strokeStyle = "rgba(44, 38, 28, 0.09)";
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.restore();

  // Outer metallic sheath
  tracePath();
  ctx.strokeStyle = "#b5ada0";
  ctx.lineWidth = 4.6;
  ctx.stroke();

  // Inner pale bore
  tracePath();
  ctx.strokeStyle = opts?.active ? "#ffffff" : "#f5f2eb";
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Active translucent fluid/light core (only when real active)
  if (opts?.active && opts.color) {
    tracePath();
    ctx.strokeStyle = opts.color;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.9;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Traveling signal bead along path segments if pulsePos provided
  if (opts?.pulsePos !== undefined && opts.pulsePos > 0 && opts.pulsePos < 1 && opts.color) {
    let totalLen = 0;
    const segLens: number[] = [];
    for (let i = 1; i < points.length; i += 1) {
      const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
      segLens.push(len);
      totalLen += len;
    }
    let target = opts.pulsePos * totalLen;
    let px = points[0].x;
    let py = points[0].y;
    for (let i = 0; i < segLens.length; i += 1) {
      if (target <= segLens[i] || i === segLens.length - 1) {
        const frac = segLens[i] > 0 ? Math.max(0, Math.min(1, target / segLens[i])) : 0;
        px = points[i].x + (points[i + 1].x - points[i].x) * frac;
        py = points[i].y + (points[i + 1].y - points[i].y) * frac;
        break;
      }
      target -= segLens[i];
    }
    const glow = ctx.createRadialGradient(px, py, 0.5, px, py, 9);
    glow.addColorStop(0, opts.color);
    glow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(px, py, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Optional tiny machined pipe clamps at midpoints
  if (opts?.clamps) {
    for (let i = 1; i < points.length; i += 1) {
      const mx = (points[i - 1].x + points[i].x) / 2;
      const my = (points[i - 1].y + points[i].y) / 2;
      const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
      if (len < 36) continue;
      const angle = Math.atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x);
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(angle);
      ctx.fillStyle = "#e8e3d9";
      ctx.strokeStyle = "#9c9487";
      ctx.lineWidth = 0.7;
      roundRectPath(ctx, -2.5, -4.5, 5, 9, 1);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
}

/**
 * Transparent graduated laboratory glass column vessel (empty when fillRatio === 0).
 */
export function drawGlassVessel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fillRatio: number,
  liquidColor: string,
  opts?: {
    label?: string;
    readout?: string;
    secondarySegments?: Array<{ share: number; color: string }>;
    waveAmp?: number;
    wavePhase?: number;
  }
): void {
  ctx.save();

  // Top and bottom machined flange caps
  drawCylindricalBarrel(ctx, x - 3, y - 5, w + 6, 7, { orientation: "vertical", castShadow: false, radius: 2 });
  drawCylindricalBarrel(ctx, x - 3, y + h - 2, w + 6, 7, { orientation: "vertical", castShadow: false, radius: 2 });

  // Glass body background + shadow
  ctx.save();
  ctx.shadowColor = "rgba(42, 36, 26, 0.10)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 4;
  roundRectPath(ctx, x, y, w, h, 4);
  ctx.fillStyle = "rgba(252, 251, 248, 0.92)";
  ctx.fill();
  ctx.restore();

  // Clip interior for liquid fill
  ctx.save();
  roundRectPath(ctx, x + 1, y + 1, w - 2, h - 2, 3);
  ctx.clip();

  const waveAmp = opts?.waveAmp ?? 0;
  const wavePhase = opts?.wavePhase ?? 0;

  if (opts?.secondarySegments && opts.secondarySegments.length > 0) {
    let cursorY = y + h - 1;
    const usableH = h - 6;
    const validSegs = opts.secondarySegments.filter((s) => s.share > 0);
    validSegs.forEach((seg, segIdx) => {
      const segH = Math.max(2, seg.share * usableH);
      const topY = cursorY - segH;
      const isTopSeg = segIdx === validSegs.length - 1;
      ctx.fillStyle = seg.color;
      ctx.globalAlpha = 0.78;
      if (isTopSeg && waveAmp > 0.1) {
        ctx.beginPath();
        ctx.moveTo(x + 1, cursorY);
        ctx.lineTo(x + 1, topY + Math.sin(wavePhase) * waveAmp);
        for (let sx = 0; sx <= w - 2; sx += 4) {
          const wy = topY + Math.sin(wavePhase + (sx / Math.max(1, w)) * Math.PI * 2.2) * waveAmp;
          ctx.lineTo(x + 1 + sx, wy);
        }
        ctx.lineTo(x + w - 1, cursorY);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(x + 1, topY, w - 2, segH);
      }
      ctx.globalAlpha = 1;
      cursorY = topY;
    });
  } else {
    const clamped = Math.max(0, Math.min(1, fillRatio));
    if (clamped > 0.005) {
      const liqH = Math.max(3, clamped * (h - 6));
      const topY = y + h - 2 - liqH;
      ctx.fillStyle = liquidColor;
      ctx.globalAlpha = 0.76;
      if (waveAmp > 0.1) {
        ctx.beginPath();
        ctx.moveTo(x + 1, y + h - 1);
        ctx.lineTo(x + 1, topY + Math.sin(wavePhase) * waveAmp);
        for (let sx = 0; sx <= w - 2; sx += 4) {
          const wy = topY + Math.sin(wavePhase + (sx / Math.max(1, w)) * Math.PI * 2.2) * waveAmp;
          ctx.lineTo(x + 1 + sx, wy);
        }
        ctx.lineTo(x + w - 1, y + h - 1);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(x + 1, topY, w - 2, liqH);
      }
      ctx.globalAlpha = 1;

      // Crisp meniscus bright edge
      ctx.strokeStyle = "rgba(255, 255, 255, 0.75)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let sx = 0; sx <= w - 2; sx += 4) {
        const wy = topY + (waveAmp > 0.1 ? Math.sin(wavePhase + (sx / Math.max(1, w)) * Math.PI * 2.2) * waveAmp : 0);
        if (sx === 0) ctx.moveTo(x + 1, wy);
        else ctx.lineTo(x + 1 + sx, wy);
      }
      ctx.stroke();
    }
  }

  // Vertical glass cylindrical specular highlight band
  const glassSheen = ctx.createLinearGradient(x, y, x + w, y);
  glassSheen.addColorStop(0, "rgba(180, 172, 158, 0.18)");
  glassSheen.addColorStop(0.22, "rgba(255, 255, 255, 0.72)");
  glassSheen.addColorStop(0.36, "rgba(255, 255, 255, 0.05)");
  glassSheen.addColorStop(0.84, "rgba(255, 255, 255, 0.22)");
  glassSheen.addColorStop(1, "rgba(140, 132, 118, 0.22)");
  ctx.fillStyle = glassSheen;
  ctx.fillRect(x, y, w, h);

  // Recessed graduation tick marks on both inner glass walls
  ctx.strokeStyle = "rgba(100, 94, 84, 0.45)";
  ctx.lineWidth = 0.7;
  const ticks = 10;
  for (let i = 1; i < ticks; i += 1) {
    const ty = y + (h * i) / ticks;
    const major = i % 5 === 0;
    const len = major ? 6.5 : 3.5;
    ctx.beginPath();
    ctx.moveTo(x + 1.5, ty);
    ctx.lineTo(x + 1.5 + len, ty);
    ctx.moveTo(x + w - 1.5, ty);
    ctx.lineTo(x + w - 1.5 - len, ty);
    ctx.stroke();
  }
  ctx.restore();

  // Glass outline
  roundRectPath(ctx, x, y, w, h, 4);
  ctx.strokeStyle = "#aca496";
  ctx.lineWidth = 0.9;
  ctx.stroke();

  if (opts?.label) {
    ctx.font = `600 9.5px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(opts.label, x + w / 2, y + h + 9);
  }
  if (opts?.readout) {
    ctx.font = `700 10.5px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(opts.readout, x + w / 2, y - 9);
  }

  ctx.restore();
}

/**
 * Faceted triangular optical glass dispersion prism mounted on a machined bracket
 * (represents the Anti-Washout Conflict Arbiter bypass).
 */
export function drawOpticalPrism(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  active: boolean,
  accentColor: string
): void {
  const h = size * 0.866;
  const top = { x: cx, y: cy - h * 0.58 };
  const bl = { x: cx - size * 0.55, y: cy + h * 0.42 };
  const br = { x: cx + size * 0.55, y: cy + h * 0.42 };

  ctx.save();

  // Machined mounting pedestal under prism
  drawCylindricalBarrel(ctx, cx - size * 0.62, br.y + 1, size * 1.24, 7, {
    orientation: "horizontal",
    castShadow: true,
    radius: 2
  });

  // Soft shadow
  ctx.save();
  ctx.shadowColor = active ? "rgba(217, 119, 6, 0.25)" : "rgba(44, 38, 28, 0.14)";
  ctx.shadowBlur = active ? 16 : 9;
  ctx.shadowOffsetY = 4;
  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fillStyle = "#fbfaf6";
  ctx.fill();
  ctx.restore();

  // Faceted glass body
  const pGrad = ctx.createLinearGradient(bl.x, top.y, br.x, br.y);
  pGrad.addColorStop(0, active ? "rgba(255, 250, 235, 0.96)" : "rgba(254, 253, 250, 0.96)");
  pGrad.addColorStop(0.48, active ? "rgba(253, 230, 178, 0.88)" : "rgba(235, 231, 222, 0.88)");
  pGrad.addColorStop(1, active ? "rgba(245, 194, 107, 0.82)" : "rgba(218, 212, 200, 0.85)");

  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fillStyle = pGrad;
  ctx.fill();

  // Internal glass facet bevel line
  ctx.beginPath();
  ctx.moveTo(top.x, top.y + 3);
  ctx.lineTo(cx - size * 0.1, cy + h * 0.08);
  ctx.lineTo(br.x - 4, br.y - 2);
  ctx.moveTo(cx - size * 0.1, cy + h * 0.08);
  ctx.lineTo(bl.x + 4, bl.y - 2);
  ctx.strokeStyle = active ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.72)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Crisp outer edge
  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.strokeStyle = active ? accentColor : "#9c9487";
  ctx.lineWidth = active ? 1.35 : 0.95;
  ctx.stroke();

  ctx.restore();
}
