import {
  PHASE_ARC_SLOTS,
  formatLiveStreamPhaseLabel,
  type AmbientWorldSnapshot,
  type ChoreographyBeat,
  type OpticalChamberId
} from "./ambientWorldModel";
import {
  clearParticleSystem,
  createParticleSystemState,
  emitApertureImpactBurst,
  emitDirectionalFanBurst,
  emitPhotonPacket,
  exciteLiquidWave,
  renderParticleSystem,
  stepParticleSystem,
  type ParticleSystemState
} from "./particleEngine";
import {
  METROLOGY_PALETTE,
  MONO_FONT,
  SANS_FONT,
  drawCapillaryConduit,
  drawCylindricalBarrel,
  drawDraftingPaper,
  drawGlassVessel,
  drawMachinedPanel,
  drawMonumentalVernierArc,
  drawOpticalPrism,
  drawSlottedScrew,
  polar,
  roundRectPath
} from "./proceduralPrimitives";

export interface OpticalBenchKinematics {
  needleAngleDeg: number;
  needleVelocity: number;
  reasoningLevel: number;
  beamIntensity: number;
  arbiterIntensity: number;
  fastPathIntensity: number;
  pulsePhase: number;
  particles: ParticleSystemState;
  lastBeatId: string | null;
  lastLiveCharTotal: number;
  chamberFlash: {
    perceive: number;
    judge: number;
    arbiter: number;
    seal: number;
  };
}

export interface InteractiveHitRegion {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  operationId?: string;
  tooltipTitle: string;
  tooltipBody: string;
}

export function createInitialOpticalKinematics(world: AmbientWorldSnapshot): OpticalBenchKinematics {
  const initialChars = world.liveModelStreams.reduce((acc, s) => acc + s.reasoningChars + s.outputChars, 0);
  return {
    needleAngleDeg: world.phaseAngleDeg,
    needleVelocity: 0,
    reasoningLevel: world.reasoningFillRatio,
    beamIntensity: world.isRunning ? 1 : 0,
    arbiterIntensity: world.pathMode === "arbiter" && world.isRunning ? 1 : 0,
    fastPathIntensity: 0,
    pulsePhase: 0,
    particles: createParticleSystemState(),
    lastBeatId: null,
    lastLiveCharTotal: initialChars,
    chamberFlash: { perceive: 0, judge: 0, arbiter: 0, seal: 0 }
  };
}

interface OpticalBenchLayout {
  w: number;
  h: number;
  dialCx: number;
  dialCy: number;
  dialRInner: number;
  dialROuter: number;
  collectorR: number;
  railY: number;
  railLeft: number;
  railRight: number;
  ch1: { x: number; y: number; w: number; h: number; cx: number; cy: number };
  ch2: { x: number; y: number; w: number; h: number; cx: number; cy: number };
  ch3: { x: number; y: number; w: number; h: number; cx: number; cy: number };
  prism: { cx: number; cy: number; size: number; boxX: number; boxY: number; boxW: number; boxH: number };
  fastY: number;
  calBay: { x: number; y: number; w: number; h: number };
  nameplate: { x: number; y: number; w: number; h: number };
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : "";
}

function computeLayout(w: number, h: number): OpticalBenchLayout {
  // Monumental left vernier arc scaled harmoniously to full-viewport height
  const dialRInner = Math.max(250, Math.min(520, h * 0.62));
  const dialBandW = Math.max(116, Math.min(158, w * 0.105));
  const dialROuter = dialRInner + dialBandW;
  const collectorR = dialROuter + 28;
  const dialEdgeX = Math.max(168, Math.min(256, w * 0.165));
  const dialCx = dialEdgeX - dialROuter;
  const dialCy = h * 0.51;

  const railY = Math.round(h * 0.56);
  const railLeft = Math.round(dialEdgeX + 74);
  const calW = Math.max(176, Math.min(232, Math.round(w * 0.155)));
  const calX = Math.round(w - calW - 24);
  const railRight = calX - 24;
  const usableW = Math.max(460, railRight - railLeft);

  const chW = Math.max(146, Math.min(212, Math.round(usableW * 0.255)));
  const chH = Math.max(132, Math.min(182, Math.round(h * 0.275)));
  const sealW = Math.max(176, Math.min(256, Math.round(usableW * 0.305)));
  const sealH = Math.max(152, Math.min(206, Math.round(h * 0.32)));

  const ch1X = Math.round(railLeft + usableW * 0.025);
  const ch2X = Math.round(railLeft + usableW * 0.34);
  const ch3X = Math.round(railRight - sealW - usableW * 0.015);

  const ch1 = { x: ch1X, y: Math.round(railY - chH / 2), w: chW, h: chH, cx: ch1X + chW / 2, cy: railY };
  const ch2 = { x: ch2X, y: Math.round(railY - chH / 2), w: chW, h: chH, cx: ch2X + chW / 2, cy: railY };
  const ch3 = { x: ch3X, y: Math.round(railY - sealH / 2), w: sealW, h: sealH, cx: ch3X + sealW / 2, cy: railY };

  const prismCx = Math.round((ch2.cx + ch3.cx) / 2);
  const prismBoxW = Math.max(198, Math.min(264, Math.round(usableW * 0.32)));
  const prismBoxH = Math.max(70, Math.min(84, Math.round(h * 0.125)));
  const prismCy = Math.round(Math.max(108, Math.min(ch2.y - prismBoxH * 0.85, h * 0.24)));

  const fastY = Math.round(Math.min(h - 46, railY + sealH / 2 + Math.max(42, h * 0.085)));

  const calTop = Math.max(66, Math.round(h * 0.11));
  const calBot = Math.max(24, Math.round(h * 0.055));

  return {
    w,
    h,
    dialCx,
    dialCy,
    dialRInner,
    dialROuter,
    collectorR,
    railY,
    railLeft,
    railRight,
    ch1,
    ch2,
    ch3,
    prism: {
      cx: prismCx,
      cy: prismCy,
      size: 32,
      boxX: Math.round(prismCx - prismBoxW / 2),
      boxY: Math.round(prismCy - prismBoxH / 2),
      boxW: prismBoxW,
      boxH: prismBoxH
    },
    fastY,
    calBay: {
      x: calX,
      y: calTop,
      w: calW,
      h: h - calTop - calBot
    },
    nameplate: {
      x: railLeft,
      y: Math.max(68, prismCy - prismBoxH / 2),
      w: Math.max(176, Math.min(242, ch1.w + 36)),
      h: 58
    }
  };
}

/**
 * Draws a subtle engraved optical schematic icon inside a chamber (lens doublet or comparison reticle).
 */
function drawOpticalSchematic(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  kind: "lens" | "reticle"
): void {
  ctx.save();
  ctx.strokeStyle = "rgba(136, 128, 114, 0.42)";
  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = 0.9;

  if (kind === "lens") {
    // Bi-convex precision optical lens doublet
    ctx.beginPath();
    ctx.moveTo(cx - 8, cy - 13);
    ctx.quadraticCurveTo(cx - 14, cy, cx - 8, cy + 13);
    ctx.quadraticCurveTo(cx - 2, cy, cx - 8, cy - 13);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx + 5, cy - 11);
    ctx.quadraticCurveTo(cx + 11, cy, cx + 5, cy + 11);
    ctx.quadraticCurveTo(cx + 1, cy, cx + 5, cy - 11);
    ctx.fill();
    ctx.stroke();

    // Principal optical axis hairline
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(cx - 20, cy);
    ctx.lineTo(cx + 18, cy);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    // Precision comparator reticle (concentric rings + crosshairs)
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 16, cy);
    ctx.lineTo(cx + 16, cy);
    ctx.moveTo(cx, cy - 15);
    ctx.lineTo(cx, cy + 15);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Layer 1 (Cached Offscreen): Static precision machined hardware.
 * Re-rendered ONLY when container dimensions change — costs 0 frames while idle.
 */
export function renderOpticalBenchStatic(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const L = computeLayout(w, h);
  ctx.clearRect(0, 0, w, h);

  // 1. Warm ivory laboratory drafting paper + precision dot/crosshair matrix
  drawDraftingPaper(ctx, w, h);

  // 2. Subtle architectural registration axis hairlines
  ctx.save();
  ctx.strokeStyle = "rgba(155, 146, 132, 0.24)";
  ctx.lineWidth = 0.8;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(L.railLeft - 24, L.railY);
  ctx.lineTo(L.railRight + 10, L.railY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // 3. Monumental left vernier phase arc (cropped grandly off left edge, all 7 slots visible)
  drawMonumentalVernierArc(ctx, L.dialCx, L.dialCy, L.dialRInner, L.dialROuter, -33, 33, PHASE_ARC_SLOTS);

  // Degree numerals engraved along outer rim
  ctx.save();
  ctx.font = `600 8.5px ${MONO_FONT}`;
  ctx.fillStyle = "#8a8275";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const deg of [-30, -20, -10, 0, 10, 20, 30]) {
    const np = polar(L.dialCx, L.dialCy, L.dialROuter - 23, deg);
    ctx.save();
    ctx.translate(np.x, np.y);
    ctx.rotate((deg * Math.PI) / 180);
    const code = deg === 0 ? "000" : deg > 0 ? `+${deg}` : `${deg}`;
    ctx.fillText(code, 0, 0);
    ctx.restore();
  }
  ctx.restore();

  // 4. Precision optical double guide rail + grounded mounting footings
  const railSpanW = L.railRight - L.railLeft;
  const railTopY = L.railY - 13;
  const railBotY = L.railY + 8;

  const stanchions = [
    L.railLeft + 14,
    (L.ch1.x + L.ch1.w + L.ch2.x) / 2,
    (L.ch2.x + L.ch2.w + L.ch3.x) / 2
  ];
  for (const sx of stanchions) {
    drawMachinedPanel(ctx, sx - 9, railTopY - 8, 18, 42, 3, { elevation: 0.75 });
    drawSlottedScrew(ctx, sx, railTopY - 2, 2.2, 18);
    drawSlottedScrew(ctx, sx, railBotY + 12, 2.2, -24);
  }

  drawCylindricalBarrel(ctx, L.railLeft, railTopY, railSpanW, 6, { orientation: "horizontal", castShadow: true, radius: 2 });
  drawCylindricalBarrel(ctx, L.railLeft, railBotY, railSpanW, 6, { orientation: "horizontal", castShadow: true, radius: 2 });

  // Fine millimeter graduation ticks along bottom optical rail
  ctx.save();
  ctx.strokeStyle = "rgba(128, 120, 108, 0.44)";
  ctx.lineWidth = 0.75;
  for (let rx = L.railLeft + 10; rx < L.railRight - 10; rx += 10) {
    const major = (rx - L.railLeft) % 50 < 10;
    ctx.beginPath();
    ctx.moveTo(rx, railBotY + 8);
    ctx.lineTo(rx, railBotY + (major ? 15 : 11.5));
    ctx.stroke();
  }
  ctx.restore();

  // 5. Static capillary conduit routes
  const dialPickup = polar(L.dialCx, L.dialCy, L.collectorR, 0);
  drawCapillaryConduit(
    ctx,
    [
      { x: dialPickup.x, y: dialPickup.y },
      { x: L.railLeft - 14, y: dialPickup.y },
      { x: L.railLeft - 14, y: L.railY },
      { x: L.ch1.x, y: L.railY }
    ],
    { clamps: true }
  );

  // Upper Anti-Washout Arbiter bypass capillary pipes (CH-II -> Prism -> CH-III)
  drawCapillaryConduit(
    ctx,
    [
      { x: L.ch2.cx, y: L.ch2.y },
      { x: L.ch2.cx, y: L.prism.cy },
      { x: L.prism.boxX, y: L.prism.cy }
    ],
    { clamps: true }
  );
  drawCapillaryConduit(
    ctx,
    [
      { x: L.prism.boxX + L.prism.boxW, y: L.prism.cy },
      { x: L.ch3.cx, y: L.prism.cy },
      { x: L.ch3.cx, y: L.ch3.y }
    ],
    { clamps: true }
  );

  // Lower Fast-Path micro-conduit (CH-I -> under CH-II -> CH-III)
  drawCapillaryConduit(
    ctx,
    [
      { x: L.ch1.cx, y: L.ch1.y + L.ch1.h },
      { x: L.ch1.cx, y: L.fastY },
      { x: L.ch3.cx, y: L.fastY },
      { x: L.ch3.cx, y: L.ch3.y + L.ch3.h }
    ],
    { clamps: true }
  );

  ctx.save();
  ctx.font = `600 10px ${SANS_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText("极速快通光路 · 空白卷 0 分直出 / 零先验精确满分", (L.ch1.cx + L.ch3.cx) / 2, L.fastY - 7);
  ctx.restore();

  // 6. Clean Machined Adapter / Session Nameplate (top-left of optical bench, zero overlap with dial!)
  drawMachinedPanel(ctx, L.nameplate.x, L.nameplate.y, L.nameplate.w, L.nameplate.h, 7, { screws: true, elevation: 0.85 });
  ctx.save();
  ctx.font = `700 8.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("BENCH TARGET · ADAPTER", L.nameplate.x + 14, L.nameplate.y + 10);
  ctx.restore();

  // Capillary link from nameplate down into CH-I top collar
  drawCapillaryConduit(
    ctx,
    [
      { x: L.ch1.cx, y: L.nameplate.y + L.nameplate.h },
      { x: L.ch1.cx, y: L.ch1.y }
    ],
    { clamps: false }
  );

  // 7. Optical Chamber Housings (CH-I & CH-II)
  const drawOpticalChamberShell = (
    box: { x: number; y: number; w: number; h: number; cy: number },
    code: string,
    title: string,
    subtitle: string,
    schematic: "lens" | "reticle"
  ) => {
    drawCylindricalBarrel(ctx, box.x - 11, box.cy - 20, 13, 40, { orientation: "horizontal", castShadow: true, radius: 2.5 });
    drawCylindricalBarrel(ctx, box.x + box.w - 2, box.cy - 20, 13, 40, { orientation: "horizontal", castShadow: true, radius: 2.5 });

    drawMachinedPanel(ctx, box.x, box.y, box.w, box.h, 9, { screws: true, elevation: 1.2 });
    drawMachinedPanel(ctx, box.x + 13, box.y + 11, box.w - 26, 22, 4.5, { recessed: true });

    ctx.save();
    ctx.font = `700 9px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(code, box.x + 30, box.y + 22);

    ctx.font = `700 12px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(title, box.x + 15, box.y + 42);

    ctx.font = `500 10px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.fillText(subtitle, box.x + 15, box.y + 60);

    // Subtle engraved optical diagram in middle band when chamber is tall enough
    if (box.h >= 152) {
      drawOpticalSchematic(ctx, box.x + box.w - 30, box.y + 56, schematic);
    }

    drawMachinedPanel(ctx, box.x + 13, box.y + box.h - 46, box.w - 26, 33, 5, { recessed: true });
    ctx.restore();
  };

  drawOpticalChamberShell(L.ch1, "CH-I", "光学感知 · 盲读", "图像增强与零先验墨迹分层", "lens");
  drawOpticalChamberShell(L.ch2, "CH-II", "标尺比对 · 判分", "波谷超分与双视野采分", "reticle");

  // 8. Upper Anti-Washout Prism Housing
  drawMachinedPanel(ctx, L.prism.boxX, L.prism.boxY, L.prism.boxW, L.prism.boxH, 9, { screws: true, elevation: 1 });
  ctx.save();
  ctx.font = `700 8.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("PRISM · ANTI-WASHOUT", L.prism.boxX + 58, L.prism.boxY + 12);
  ctx.font = `700 12px ${SANS_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
  ctx.fillText("反洗白冲突仲裁", L.prism.boxX + 58, L.prism.boxY + 28);
  ctx.font = `500 10px ${SANS_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.fillText("涂改 / 歧义 / 锚点反转复审", L.prism.boxX + 58, L.prism.boxY + 46);
  ctx.restore();

  // 9. Chamber III: Verdict Sealing & Readback Authority Station
  drawCylindricalBarrel(ctx, L.ch3.x - 11, L.ch3.cy - 22, 13, 44, { orientation: "horizontal", castShadow: true, radius: 2.5 });
  drawMachinedPanel(ctx, L.ch3.x, L.ch3.y, L.ch3.w, L.ch3.h, 10, { screws: true, elevation: 1.3 });
  drawMachinedPanel(ctx, L.ch3.x + 14, L.ch3.y + 11, L.ch3.w - 28, 22, 4.5, { recessed: true });
  ctx.save();
  ctx.font = `700 9px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("CH-III · AUTHORITY", L.ch3.x + 30, L.ch3.y + 22);
  ctx.restore();
  drawMachinedPanel(ctx, L.ch3.x + 14, L.ch3.y + 42, L.ch3.w - 28, Math.max(66, L.ch3.h - 102), 6, { recessed: true });

  // 10. Right Calibrator Bay (Static chassis)
  drawMachinedPanel(ctx, L.calBay.x, L.calBay.y, L.calBay.w, L.calBay.h, 11, { screws: true, elevation: 1.15 });
  ctx.save();
  ctx.font = `700 9.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText("METROLOGY CALIBRATOR", L.calBay.x + L.calBay.w / 2, L.calBay.y + 14);
  ctx.strokeStyle = "#dfd9ce";
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.moveTo(L.calBay.x + 16, L.calBay.y + 32);
  ctx.lineTo(L.calBay.x + L.calBay.w - 16, L.calBay.y + 32);
  ctx.stroke();
  ctx.restore();

  drawCapillaryConduit(
    ctx,
    [
      { x: L.ch3.x + L.ch3.w, y: L.railY - 16 },
      { x: L.calBay.x, y: L.railY - 16 }
    ],
    { clamps: false }
  );
  drawCapillaryConduit(
    ctx,
    [
      { x: L.ch3.x + L.ch3.w, y: L.railY + 16 },
      { x: L.calBay.x, y: L.railY + 16 }
    ],
    { clamps: false }
  );

  // Subtle bottom-left technical title engraving
  ctx.save();
  ctx.font = `600 9.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText("HENGZHUN · OPTICAL METROLOGY BENCH", L.railLeft, h - 12);
  ctx.restore();
}

function livePhaseBeamColor(world: AmbientWorldSnapshot, fallback: string): string {
  if (world.activeChamber === "arbiter") return METROLOGY_PALETTE.signalAmber;
  if (world.activeChamber === "error") return METROLOGY_PALETTE.signalCrimson;
  switch (world.livePhase) {
    case "connecting":
      return "#64748b";
    case "headers":
      return "#0ea5e9";
    case "thinking":
      return METROLOGY_PALETTE.signalCobalt;
    case "streaming":
      return METROLOGY_PALETTE.signalEmerald;
    default:
      return fallback;
  }
}

function chamberColor(chamber: OpticalChamberId): string {
  switch (chamber) {
    case "preflight":
    case "perceive":
      return METROLOGY_PALETTE.signalCobalt;
    case "judge":
      return METROLOGY_PALETTE.signalTeal;
    case "arbiter":
      return METROLOGY_PALETTE.signalAmber;
    case "seal":
      return METROLOGY_PALETTE.signalEmerald;
    case "error":
      return METROLOGY_PALETTE.signalCrimson;
    default:
      return METROLOGY_PALETTE.inkMuted;
  }
}

function chamberAccentPair(chamber: OpticalChamberId): { primary: string; secondary: string } {
  switch (chamber) {
    case "preflight":
    case "perceive":
      return { primary: METROLOGY_PALETTE.signalCobalt, secondary: "#60a5fa" };
    case "judge":
      return { primary: METROLOGY_PALETTE.signalTeal, secondary: "#2dd4bf" };
    case "arbiter":
      return { primary: METROLOGY_PALETTE.signalAmber, secondary: "#fbbf24" };
    case "seal":
      return { primary: METROLOGY_PALETTE.signalEmerald, secondary: "#f59e0b" };
    case "error":
      return { primary: METROLOGY_PALETTE.signalCrimson, secondary: "#fb7185" };
    default:
      return { primary: METROLOGY_PALETTE.signalCobalt, secondary: "#94a3b8" };
  }
}

export function stepOpticalBenchKinematics(
  kin: OpticalBenchKinematics,
  world: AmbientWorldSnapshot,
  activeBeat: ChoreographyBeat | null,
  dtSec: number,
  w: number,
  h: number,
  motionEnabled: boolean
): boolean {
  const L = computeLayout(w, h);
  const dt = Math.min(0.05, Math.max(0.001, dtSec));

  if (!motionEnabled) {
    kin.needleAngleDeg = world.phaseAngleDeg;
    kin.needleVelocity = 0;
    kin.reasoningLevel = world.reasoningFillRatio;
    kin.beamIntensity = world.isRunning ? 1 : 0;
    kin.arbiterIntensity = world.pathMode === "arbiter" && world.isRunning ? 1 : 0;
    kin.fastPathIntensity = 0;
    kin.chamberFlash = { perceive: 0, judge: 0, arbiter: 0, seal: 0 };
    clearParticleSystem(kin.particles);
    return false;
  }

  const stiffness = 68;
  const damping = 16.5;
  const diff = world.phaseAngleDeg - kin.needleAngleDeg;
  const acc = stiffness * diff - damping * kin.needleVelocity;
  kin.needleVelocity += acc * dt;
  kin.needleAngleDeg += kin.needleVelocity * dt;
  if (Math.abs(diff) < 0.04 && Math.abs(kin.needleVelocity) < 0.04) {
    kin.needleAngleDeg = world.phaseAngleDeg;
    kin.needleVelocity = 0;
  }

  const liqDiff = world.reasoningFillRatio - kin.reasoningLevel;
  if (Math.abs(liqDiff) > 0.002) {
    kin.reasoningLevel += liqDiff * Math.min(1, dt * 6.5);
  } else {
    kin.reasoningLevel = world.reasoningFillRatio;
  }

  // Decay chamber aperture flashes smoothly
  const decay = Math.min(1, dt * 4.2);
  kin.chamberFlash.perceive = Math.max(0, kin.chamberFlash.perceive - decay);
  kin.chamberFlash.judge = Math.max(0, kin.chamberFlash.judge - decay);
  kin.chamberFlash.arbiter = Math.max(0, kin.chamberFlash.arbiter - decay);
  kin.chamberFlash.seal = Math.max(0, kin.chamberFlash.seal - decay);

  const hasRealMotion = world.isRunning || activeBeat !== null;
  const targetBeam = hasRealMotion ? 1 : 0;
  const targetArbiter =
    (world.isRunning && world.activeChamber === "arbiter") || activeBeat?.chamber === "arbiter" ? 1 : 0;
  const targetFast =
    activeBeat && (activeBeat.pathMode === "fast_blank" || activeBeat.pathMode === "fast_full") ? 1 : 0;

  const approach = (cur: number, target: number, rate: number) => {
    const d = target - cur;
    if (Math.abs(d) < 0.008) return target;
    return cur + d * Math.min(1, dt * rate);
  };
  kin.beamIntensity = approach(kin.beamIntensity, targetBeam, 7);
  kin.arbiterIntensity = approach(kin.arbiterIntensity, targetArbiter, 7);
  kin.fastPathIntensity = approach(kin.fastPathIntensity, targetFast, 6);

  if (hasRealMotion) {
    kin.pulsePhase = (kin.pulsePhase + dt * 0.92) % 1;
  } else {
    kin.pulsePhase = 0;
  }

  const dialPickup = polar(L.dialCx, L.dialCy, L.collectorR, 0);
  const dialShoe = polar(L.dialCx, L.dialCy, L.dialROuter + 12, kin.needleAngleDeg);

  // ── Trigger multi-stage high-contrast optical choreography on EVERY new real beat ──
  if (activeBeat && activeBeat.id !== kin.lastBeatId) {
    kin.lastBeatId = activeBeat.id;
    const { primary, secondary } = chamberAccentPair(activeBeat.chamber);
    const burstScale = Math.min(2.2, 0.95 + Math.log2(activeBeat.repeatCount + 1) * 0.36);

    // 1. Dramatic directional spark fan across the open left dial-to-collector gap!
    const shoeDirRad = (kin.needleAngleDeg * Math.PI) / 180;
    emitDirectionalFanBurst(
      kin.particles,
      dialShoe.x,
      dialShoe.y,
      shoeDirRad,
      1.25,
      primary,
      secondary,
      burstScale * 1.1
    );

    // 2. Stage-specific collimated photon packet + open-aperture shockwave burst!
    if (activeBeat.chamber === "perceive" || activeBeat.chamber === "preflight") {
      kin.chamberFlash.perceive = 1;
      const lensExit = { x: L.ch1.x + L.ch1.w + 10, y: L.railY };
      emitApertureImpactBurst(kin.particles, lensExit.x, lensExit.y, primary, secondary, burstScale, 108);
      emitPhotonPacket(
        kin.particles,
        [
          dialPickup,
          { x: L.railLeft - 14, y: dialPickup.y },
          { x: L.railLeft - 14, y: L.railY },
          { x: L.ch1.x, y: L.railY }
        ],
        primary,
        { speed: 2.4 }
      );
      emitPhotonPacket(
        kin.particles,
        [lensExit, { x: L.ch2.x - 10, y: L.railY }],
        primary,
        {
          speed: 2.1,
          onArrive: () => {
            emitDirectionalFanBurst(kin.particles, L.ch2.x - 10, L.railY, -Math.PI * 0.5, 1.8, primary, secondary, 0.85);
          }
        }
      );
    } else if (activeBeat.chamber === "judge") {
      kin.chamberFlash.judge = 1;
      const lensEntry = { x: L.ch2.x - 10, y: L.railY };
      const lensExit = { x: L.ch2.x + L.ch2.w + 10, y: L.railY };
      emitApertureImpactBurst(kin.particles, lensExit.x, lensExit.y, primary, secondary, burstScale * 1.05, 120);
      emitDirectionalFanBurst(kin.particles, L.ch2.cx, L.ch2.y - 4, -Math.PI / 2, 1.65, primary, secondary, burstScale * 0.9);
      emitPhotonPacket(
        kin.particles,
        [
          { x: L.ch1.x + L.ch1.w + 8, y: L.railY },
          lensEntry
        ],
        METROLOGY_PALETTE.signalCobalt,
        { speed: 2.4 }
      );
      emitPhotonPacket(
        kin.particles,
        [lensExit, { x: L.ch3.x - 10, y: L.railY }],
        primary,
        {
          speed: 2.0,
          onArrive: () => {
            exciteLiquidWave(kin.particles, 0.75);
          }
        }
      );
    } else if (activeBeat.chamber === "arbiter") {
      kin.chamberFlash.arbiter = 1;
      const prismTop = { x: L.prism.boxX + 30, y: L.prism.cy };
      emitApertureImpactBurst(kin.particles, prismTop.x, prismTop.y, primary, secondary, burstScale * 1.25, 134);
      emitDirectionalFanBurst(kin.particles, L.prism.cx, L.prism.boxY, -Math.PI / 2, 2.1, primary, "#fef08a", burstScale * 1.15);
      emitPhotonPacket(
        kin.particles,
        [
          { x: L.ch2.cx, y: L.ch2.y },
          { x: L.ch2.cx, y: L.prism.cy },
          { x: L.prism.boxX, y: L.prism.cy }
        ],
        primary,
        {
          speed: 2.1,
          onArrive: () => {
            emitPhotonPacket(
              kin.particles,
              [
                { x: L.prism.boxX + L.prism.boxW, y: L.prism.cy },
                { x: L.ch3.cx, y: L.prism.cy },
                { x: L.ch3.cx, y: L.ch3.y }
              ],
              primary,
              {
                speed: 2.2,
                onArrive: () => {
                  emitApertureImpactBurst(kin.particles, L.ch3.cx, L.ch3.y, primary, secondary, 1.0, 92);
                  exciteLiquidWave(kin.particles, 1.1);
                }
              }
            );
          }
        }
      );
    } else if (activeBeat.chamber === "seal") {
      kin.chamberFlash.seal = 1;
      const sealOrigin = { x: L.ch3.cx, y: L.ch3.y };
      emitApertureImpactBurst(kin.particles, sealOrigin.x, sealOrigin.y, primary, secondary, burstScale * 1.35, 146);
      emitDirectionalFanBurst(kin.particles, L.ch3.x + L.ch3.w, L.railY, 0, 1.4, primary, "#fbbf24", burstScale);
      if (activeBeat.pathMode === "fast_blank" || activeBeat.pathMode === "fast_full") {
        emitPhotonPacket(
          kin.particles,
          [
            { x: L.ch1.cx, y: L.ch1.y + L.ch1.h },
            { x: L.ch1.cx, y: L.fastY },
            { x: L.ch3.cx, y: L.fastY },
            { x: L.ch3.cx, y: L.ch3.y + L.ch3.h }
          ],
          METROLOGY_PALETTE.signalTeal,
          { speed: 1.9 }
        );
      }
      // Inject kinetic pulse into right metrology calibrator glass vessels
      emitPhotonPacket(
        kin.particles,
        [
          { x: L.ch3.x + L.ch3.w, y: L.railY - 16 },
          { x: L.calBay.x + 28, y: L.railY - 16 }
        ],
        primary,
        {
          speed: 2.6,
          onArrive: () => exciteLiquidWave(kin.particles, 1.45)
        }
      );
    } else {
      // Fault / Error sharp crimson arc discharge
      emitApertureImpactBurst(kin.particles, L.ch2.cx, L.ch2.y, primary, secondary, burstScale * 1.15, 118);
    }
  } else if (!activeBeat) {
    kin.lastBeatId = null;
  }

  // ── Real in-flight model stream byte-arrival emissions (zero fake ticks when stalled!) ──
  const liveCharTotal = world.liveModelStreams.reduce((acc, s) => acc + s.reasoningChars + s.outputChars, 0);
  if (liveCharTotal > kin.lastLiveCharTotal && world.liveModelStreams.length > 0) {
    const delta = liveCharTotal - kin.lastLiveCharTotal;
    const { primary, secondary } = chamberAccentPair(world.activeChamber);
    const liveScale = Math.min(1.5, 0.7 + Math.log10(delta + 10) * 0.35);
    emitDirectionalFanBurst(kin.particles, dialShoe.x, dialShoe.y, (kin.needleAngleDeg * Math.PI) / 180, 0.9, primary, secondary, liveScale);
    emitPhotonPacket(
      kin.particles,
      [
        { x: L.ch1.x + L.ch1.w + 8, y: L.railY },
        { x: L.ch2.x - 8, y: L.railY }
      ],
      primary,
      {
        speed: 2.2,
        onArrive: () => exciteLiquidWave(kin.particles, 0.55)
      }
    );
  }
  kin.lastLiveCharTotal = liveCharTotal;

  const particlesAlive = stepParticleSystem(kin.particles, dt);
  const flashAlive =
    kin.chamberFlash.perceive > 0.01 ||
    kin.chamberFlash.judge > 0.01 ||
    kin.chamberFlash.arbiter > 0.01 ||
    kin.chamberFlash.seal > 0.01;

  return (
    hasRealMotion ||
    particlesAlive ||
    flashAlive ||
    Math.abs(world.phaseAngleDeg - kin.needleAngleDeg) > 0.04 ||
    Math.abs(kin.needleVelocity) > 0.04 ||
    Math.abs(world.reasoningFillRatio - kin.reasoningLevel) > 0.002 ||
    kin.beamIntensity > 0.008 ||
    kin.arbiterIntensity > 0.008 ||
    kin.fastPathIntensity > 0.008
  );
}

const PROBE_SHORT_LABELS: Record<string, string> = {
  container: "容器",
  pageKey: "标识",
  canvas: "画布",
  scoreInput: "评分",
  submitBtn: "提交",
  nextBtn: "翻页"
};

export function renderOpticalBenchDynamic(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  world: AmbientWorldSnapshot,
  kin: OpticalBenchKinematics,
  activeBeat: ChoreographyBeat | null,
  backlogCount: number
): InteractiveHitRegion[] {
  const L = computeLayout(w, h);
  const hits: InteractiveHitRegion[] = [];
  ctx.clearRect(0, 0, w, h);

  const primaryColor = livePhaseBeamColor(world, chamberColor(activeBeat?.chamber ?? world.activeChamber));

  // 1. Active arc highlight & critically-damped vernier pointer on monumental left dial
  ctx.save();
  const activeSpanStart = ((kin.needleAngleDeg - 4.4) * Math.PI) / 180;
  const activeSpanEnd = ((kin.needleAngleDeg + 4.4) * Math.PI) / 180;

  ctx.beginPath();
  ctx.arc(L.dialCx, L.dialCy, L.dialROuter - 36, activeSpanStart, activeSpanEnd);
  ctx.strokeStyle = world.isRunning ? primaryColor : "rgba(59, 91, 219, 0.38)";
  ctx.lineWidth = world.isRunning ? 3.6 : 2.4;
  ctx.lineCap = "round";
  ctx.stroke();

  const tipInner = polar(L.dialCx, L.dialCy, L.dialROuter - 38, kin.needleAngleDeg);
  const tipOuter = polar(L.dialCx, L.dialCy, L.collectorR - 3, kin.needleAngleDeg);
  ctx.beginPath();
  ctx.moveTo(tipInner.x, tipInner.y);
  ctx.lineTo(tipOuter.x, tipOuter.y);
  ctx.strokeStyle = METROLOGY_PALETTE.inkPrimary;
  ctx.lineWidth = 1.7;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(tipOuter.x, tipOuter.y, 4.4, 0, Math.PI * 2);
  ctx.fillStyle = world.isRunning ? primaryColor : "#64748b";
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();

  // 2. Clean Machined Nameplate Content (Adapter, Phase & PageKey — zero dial overlap!)
  ctx.save();
  const np = L.nameplate;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = `700 11.5px ${SANS_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
  ctx.fillText(fitText(ctx, world.adapterLabel, np.w - 28), np.x + 14, np.y + 23);

  ctx.font = `600 9.5px ${MONO_FONT}`;
  ctx.fillStyle = world.isRunning ? primaryColor : METROLOGY_PALETTE.inkMuted;
  const subInfo = world.pageKeyLabel
    ? `PHASE ${world.phaseLabel} · PAGE ${world.pageKeyLabel.slice(-10)}`
    : `PHASE · ${world.phaseLabel}`;
  ctx.fillText(fitText(ctx, subInfo, np.w - 28), np.x + 14, np.y + 40);
  ctx.restore();

  // 3. Six real Site Probe status nodes + clean micro-labels along outer collector rail
  const probeAngles = [-23, -14.5, -6, 6, 14.5, 23];
  world.siteProbes.slice(0, 6).forEach((probe, idx) => {
    const ang = probeAngles[idx];
    const p = polar(L.dialCx, L.dialCy, L.collectorR, ang);
    const dotColor =
      probe.status === "ok"
        ? METROLOGY_PALETTE.signalEmerald
        : probe.status === "missing"
          ? METROLOGY_PALETTE.signalAmber
          : "#b5aea0";
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4.6, 0, Math.PI * 2);
    ctx.fillStyle = "#fdfcf9";
    ctx.fill();
    ctx.strokeStyle = "#a8a092";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();

    // Subtle micro-label right beside each jewel node
    ctx.font = `600 9px ${SANS_FONT}`;
    ctx.fillStyle = probe.status === "missing" ? METROLOGY_PALETTE.signalAmber : METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(PROBE_SHORT_LABELS[probe.key] ?? probe.label.slice(0, 2), p.x + 9, p.y + 0.5);
    ctx.restore();

    hits.push({
      id: `probe-${probe.key}`,
      x: p.x - 8,
      y: p.y - 9,
      w: 38,
      h: 18,
      tooltipTitle: `网页控件探针 · ${probe.label}`,
      tooltipBody:
        probe.status === "ok"
          ? "已实时检测到该控件，可安全自动操作"
          : probe.status === "missing"
            ? probe.detail || "当前阅卷页面未检测到该控件"
            : "尚未连接到阅卷网页或等待首轮预检"
    });
  });

  // 4. Active Optical Light Beams & Capillary Pulses (ONLY illuminated when real activity occurs)
  const dialPickup = polar(L.dialCx, L.dialCy, L.collectorR, 0);
  if (kin.beamIntensity > 0.01) {
    ctx.save();
    ctx.globalAlpha = kin.beamIntensity;

    drawCapillaryConduit(
      ctx,
      [
        { x: dialPickup.x, y: dialPickup.y },
        { x: L.railLeft - 14, y: dialPickup.y },
        { x: L.railLeft - 14, y: L.railY },
        { x: L.ch1.x, y: L.railY }
      ],
      { active: true, color: primaryColor, pulsePos: kin.pulsePhase }
    );

    const beamY = L.railY;
    const beamGrad = ctx.createLinearGradient(L.ch1.x + L.ch1.w, beamY, L.ch3.x, beamY);
    beamGrad.addColorStop(0, METROLOGY_PALETTE.signalCobalt);
    beamGrad.addColorStop(0.5, METROLOGY_PALETTE.signalTeal);
    beamGrad.addColorStop(1, METROLOGY_PALETTE.signalEmerald);

    ctx.strokeStyle = beamGrad;
    ctx.lineWidth = 6.5;
    ctx.globalAlpha = kin.beamIntensity * 0.16;
    ctx.beginPath();
    ctx.moveTo(L.ch1.x + L.ch1.w + 9, beamY);
    ctx.lineTo(L.ch2.x - 9, beamY);
    ctx.moveTo(L.ch2.x + L.ch2.w + 9, beamY);
    ctx.lineTo(L.ch3.x - 9, beamY);
    ctx.stroke();

    ctx.globalAlpha = kin.beamIntensity * 0.88;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(L.ch1.x + L.ch1.w + 9, beamY);
    ctx.lineTo(L.ch2.x - 9, beamY);
    ctx.moveTo(L.ch2.x + L.ch2.w + 9, beamY);
    ctx.lineTo(L.ch3.x - 9, beamY);
    ctx.stroke();
    ctx.restore();
  }

  const arbiterLit = kin.arbiterIntensity > 0.01 || world.chambers.arbiter.active;
  if (arbiterLit) {
    drawCapillaryConduit(
      ctx,
      [
        { x: L.ch2.cx, y: L.ch2.y },
        { x: L.ch2.cx, y: L.prism.cy },
        { x: L.prism.boxX, y: L.prism.cy }
      ],
      { active: true, color: METROLOGY_PALETTE.signalAmber, pulsePos: kin.pulsePhase }
    );
    drawCapillaryConduit(
      ctx,
      [
        { x: L.prism.boxX + L.prism.boxW, y: L.prism.cy },
        { x: L.ch3.cx, y: L.prism.cy },
        { x: L.ch3.cx, y: L.ch3.y }
      ],
      { active: true, color: METROLOGY_PALETTE.signalAmber, pulsePos: (kin.pulsePhase + 0.45) % 1 }
    );
  }

  if (kin.fastPathIntensity > 0.01) {
    drawCapillaryConduit(
      ctx,
      [
        { x: L.ch1.cx, y: L.ch1.y + L.ch1.h },
        { x: L.ch1.cx, y: L.fastY },
        { x: L.ch3.cx, y: L.fastY },
        { x: L.ch3.cx, y: L.ch3.y + L.ch3.h }
      ],
      { active: true, color: METROLOGY_PALETTE.signalTeal, pulsePos: kin.pulsePhase }
    );
  }

  // 5. Dynamic Chamber Status LEDs, Real Counters & In-Flight Stream Readouts
  const drawChamberLiveContent = (
    box: { x: number; y: number; w: number; h: number; cy: number },
    chamber: AmbientWorldSnapshot["chambers"]["perceive"],
    accent: string,
    flash: number
  ) => {
    const isLit = chamber.active || activeBeat?.chamber === chamber.id || flash > 0.05;
    ctx.save();
    if (flash > 0.02) {
      // Crisp luminous optical aperture flash at chamber exit lens collar
      const flareX = box.x + box.w + 8;
      const flareY = box.cy;
      const flare = ctx.createRadialGradient(flareX, flareY, 1, flareX, flareY, 44 * flash + 12);
      flare.addColorStop(0, "#ffffff");
      flare.addColorStop(0.28, accent);
      flare.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalAlpha = Math.min(0.9, flash * 0.85);
      ctx.fillStyle = flare;
      ctx.beginPath();
      ctx.arc(flareX, flareY, 44 * flash + 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(box.x + 21, box.y + 22, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = isLit ? accent : chamber.eventCount > 0 ? "#8c9a92" : "#cbc4b7";
    ctx.fill();
    if (isLit) {
      ctx.beginPath();
      ctx.arc(box.x + 21, box.y + 22, 7 + flash * 4, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.22 + flash * 0.28;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.font = `700 9.5px ${MONO_FONT}`;
    ctx.fillStyle = chamber.activeStreamCount > 0
      ? accent
      : chamber.eventCount > 0
        ? METROLOGY_PALETTE.inkSecondary
        : METROLOGY_PALETTE.inkSubtle;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(
      chamber.activeStreamCount > 1
        ? `×${chamber.activeStreamCount} 流`
        : `×${chamber.eventCount}`,
      box.x + box.w - 18,
      box.y + 22
    );

    if (isLit) {
      roundRectPath(ctx, box.x + 1, box.y + 1, box.w - 2, box.h - 2, 8.5);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const winX = box.x + 20;
    const winY = box.y + box.h - 40;
    const winMaxW = box.w - 40;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    if (chamber.liveStream) {
      const st = chamber.liveStream;
      const ttfb = st.ttfbMs ?? st.headersMs;
      const phaseText =
        st.phase === "connecting"
          ? `连接中 · ${(st.elapsedMs / 1000).toFixed(1)}s`
          : st.phase === "headers"
            ? `首包 ${ttfb ?? 0}ms`
            : st.phase === "thinking"
              ? `深度思考 ${st.reasoningChars} 字`
              : `流式生成 ${st.outputChars} 字`;
      ctx.font = `700 10px ${MONO_FONT}`;
      ctx.fillStyle = accent;
      ctx.fillText(fitText(ctx, phaseText, winMaxW), winX, winY + 1);
      ctx.font = `500 9px ${MONO_FONT}`;
      ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
      const rateSuffix = st.charsPerSec > 0 ? `${st.charsPerSec} 字/秒` : ttfb !== undefined ? `TTFB ${ttfb}ms` : `${st.elapsedMs}ms`;
      ctx.fillText(fitText(ctx, `${rateSuffix} · ${st.model}`, winMaxW), winX, winY + 14);
    } else if (chamber.lastStepLabel) {
      ctx.font = `600 10px ${SANS_FONT}`;
      ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
      ctx.fillText(fitText(ctx, chamber.lastStepLabel, winMaxW), winX, winY + 1);
      ctx.font = `500 9px ${MONO_FONT}`;
      ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
      const durText = chamber.lastDurationMs
        ? chamber.lastDurationMs >= 1000
          ? `${(chamber.lastDurationMs / 1000).toFixed(1)}s`
          : `${Math.round(chamber.lastDurationMs)}ms`
        : "已记录";
      ctx.fillText(
        fitText(ctx, chamber.lastModelName ? `${chamber.lastModelName} · ${durText}` : durText, winMaxW),
        winX,
        winY + 14
      );
    } else {
      ctx.font = `500 10px ${SANS_FONT}`;
      ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
      ctx.fillText("静默待命", winX, winY + 7);
    }
    ctx.restore();

    hits.push({
      id: `chamber-${chamber.id}`,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      tooltipTitle: `${chamber.code} · ${chamber.title}`,
      tooltipBody: chamber.liveStream
        ? `实时调用 ${chamber.liveStream.model}（${formatLiveStreamPhaseLabel(chamber.liveStream.phase)}，已收 ${chamber.liveStream.receivedChars ?? (chamber.liveStream.reasoningChars + chamber.liveStream.outputChars)} 字 · ${chamber.liveStream.charsPerSec} 字/秒）`
        : chamber.eventCount > 0
          ? `累计经过 ${chamber.eventCount} 次真实事件 · 最近：${chamber.lastStepLabel ?? "已完成"}`
          : "当前无运行中任务，等待真实阅卷事件进入"
    });
  };

  drawChamberLiveContent(L.ch1, world.chambers.perceive, METROLOGY_PALETTE.signalCobalt, kin.chamberFlash.perceive);
  drawChamberLiveContent(L.ch2, world.chambers.judge, METROLOGY_PALETTE.signalTeal, kin.chamberFlash.judge);

  // 6. Dynamic Faceted Prism inside Upper Anti-Washout Arbiter Housing
  drawOpticalPrism(ctx, L.prism.boxX + 30, L.prism.cy + 2, 28, arbiterLit, METROLOGY_PALETTE.signalAmber);
  ctx.save();
  ctx.font = `700 10px ${MONO_FONT}`;
  ctx.fillStyle = arbiterLit ? METROLOGY_PALETTE.signalAmber : METROLOGY_PALETTE.inkMuted;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  const arbiterLive = world.chambers.arbiter.liveStream;
  ctx.fillText(
    arbiterLive
      ? `${formatLiveStreamPhaseLabel(arbiterLive.phase)} · ${arbiterLive.charsPerSec > 0 ? `${arbiterLive.charsPerSec} 字/秒` : `${arbiterLive.elapsedMs}ms`}`
      : `×${world.chambers.arbiter.eventCount}`,
    L.prism.boxX + L.prism.boxW - 14,
    L.prism.boxY + 12
  );
  if (arbiterLive) {
    ctx.font = `600 9px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.signalAmber;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      fitText(
        ctx,
        `思考 ${arbiterLive.reasoningChars} / 输出 ${arbiterLive.outputChars} 字`,
        L.prism.boxW - 72
      ),
      L.prism.boxX + L.prism.boxW - 14,
      L.prism.boxY + L.prism.boxH - 10
    );
  }
  ctx.restore();
  hits.push({
    id: "chamber-arbiter",
    x: L.prism.boxX,
    y: L.prism.boxY,
    w: L.prism.boxW,
    h: L.prism.boxH,
    tooltipTitle: "反洗白冲突仲裁旁路（Prism）",
    tooltipBody: arbiterLive
      ? `实时仲裁 ${arbiterLive.model}（${formatLiveStreamPhaseLabel(arbiterLive.phase)}，思考 ${arbiterLive.reasoningChars} / 输出 ${arbiterLive.outputChars} 字，${arbiterLive.charsPerSec} 字/秒）`
      : world.chambers.arbiter.eventCount > 0
        ? `累计触发 ${world.chambers.arbiter.eventCount} 次独立仲裁/复审（盲读与判分冲突、涂改或存疑项）`
        : "尚未触发冲突仲裁；仅在真实发生先验反转或高风险涂改时偏折激活"
  });

  // 7. Chamber III: Real Sealed Score & Readback Verification Stamp
  const sealLit = world.chambers.seal.active || activeBeat?.chamber === "seal";
  ctx.save();
  ctx.beginPath();
  ctx.arc(L.ch3.x + 21, L.ch3.y + 22, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = sealLit || world.latestVerdict ? METROLOGY_PALETTE.signalEmerald : "#cbc4b7";
  ctx.fill();

  ctx.font = `700 9.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkSecondary;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(`结卷 ${world.counters.gradingCompleted}`, L.ch3.x + L.ch3.w - 18, L.ch3.y + 22);

  const wellX = L.ch3.x + 22;
  const wellY = L.ch3.y + 48;
  const wellW = L.ch3.w - 44;
  const wellH = Math.max(66, L.ch3.h - 102);

  if (world.latestVerdict) {
    const v = world.latestVerdict;
    ctx.font = `800 26px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(`${v.score}`, wellX, wellY + 4);
    const scoreW = ctx.measureText(`${v.score}`).width;
    ctx.font = `600 13px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.fillText(`/ ${v.maxScore} 分`, wellX + scoreW + 6, wellY + 14);

    const badgeText = v.requiresReview ? "存疑标记" : v.verified === false ? "待核验" : "权威定分";
    const badgeColor = v.requiresReview ? METROLOGY_PALETTE.signalAmber : METROLOGY_PALETTE.signalEmerald;
    ctx.font = `700 9.5px ${SANS_FONT}`;
    const bw = ctx.measureText(badgeText).width + 12;
    roundRectPath(ctx, wellX + wellW - bw, wellY + 8, bw, 19, 4.5);
    ctx.fillStyle = v.requiresReview ? "rgba(217, 119, 6, 0.12)" : "rgba(12, 166, 120, 0.12)";
    ctx.fill();
    ctx.strokeStyle = badgeColor;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = badgeColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeText, wellX + wellW - bw / 2, wellY + 17.5);

    const barY = wellY + wellH - 16;
    if (v.segments.length > 0) {
      const segGap = 4;
      const segW = (wellW - segGap * (v.segments.length - 1)) / v.segments.length;
      v.segments.forEach((seg, i) => {
        const sx = wellX + i * (segW + segGap);
        const ratio = seg.maxScore > 0 ? Math.max(0, Math.min(1, seg.score / seg.maxScore)) : 0;
        roundRectPath(ctx, sx, barY, segW, 7, 2.5);
        ctx.fillStyle = "#e3ddd2";
        ctx.fill();
        if (ratio > 0) {
          roundRectPath(ctx, sx, barY, Math.max(4, segW * ratio), 7, 2.5);
          ctx.fillStyle = ratio >= 1 ? METROLOGY_PALETTE.signalEmerald : METROLOGY_PALETTE.signalCobalt;
          ctx.fill();
        }
      });
    } else {
      const ratio = v.maxScore > 0 ? Math.max(0, Math.min(1, v.score / v.maxScore)) : 0;
      roundRectPath(ctx, wellX, barY, wellW, 7, 2.5);
      ctx.fillStyle = "#e3ddd2";
      ctx.fill();
      if (ratio > 0) {
        roundRectPath(ctx, wellX, barY, Math.max(4, wellW * ratio), 7, 2.5);
        ctx.fillStyle = METROLOGY_PALETTE.signalEmerald;
        ctx.fill();
      }
    }

    const capY = L.ch3.y + 42 + wellH + 10;
    ctx.font = `500 10.5px ${SANS_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(fitText(ctx, v.title, L.ch3.w - 30), L.ch3.x + 15, capY);
    ctx.font = `600 9.5px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.signalCobalt;
    ctx.fillText("点击检视完整证据链 →", L.ch3.x + 15, capY + 17);

    hits.push({
      id: "sealed-verdict",
      x: L.ch3.x,
      y: L.ch3.y,
      w: L.ch3.w,
      h: L.ch3.h,
      operationId: v.operationId,
      tooltipTitle: `最近结卷 · ${v.title}`,
      tooltipBody: `得分 ${v.score}/${v.maxScore} 分 · 点击跳转至工程观测台检视完整证据链`
    });
  } else {
    ctx.font = `700 22px ${MONO_FONT}`;
    ctx.fillStyle = METROLOGY_PALETTE.inkSubtle;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("-- / --", wellX + wellW / 2, wellY + wellH / 2 - 4);
    ctx.font = `500 10.5px ${SANS_FONT}`;
    ctx.fillText("等待首份真实答卷定分封印", L.ch3.x + L.ch3.w / 2, L.ch3.y + 42 + wellH + 22);
  }
  ctx.restore();

  // 8. Right Metrology Calibrator Bay: Two Tall Real Laboratory Glass Columns
  const vesselW = Math.max(36, Math.min(46, Math.round(L.calBay.w * 0.22)));
  const plateH = 58;
  const vesselY = L.calBay.y + 64;
  const vesselH = Math.max(130, L.calBay.h - 64 - plateH - 54);
  const colGap = Math.max(24, Math.min(44, L.calBay.w - vesselW * 2 - 48));
  const v1X = Math.round(L.calBay.x + (L.calBay.w - vesselW * 2 - colGap) / 2);
  const v2X = v1X + vesselW + colGap;

  const reasonPct = Math.round(kin.reasoningLevel * 100);
  drawGlassVessel(ctx, v1X, vesselY, vesselW, vesselH, kin.reasoningLevel, METROLOGY_PALETTE.signalCobalt, {
    label: "思考占比",
    readout: kin.reasoningLevel > 0 ? `${reasonPct}%` : "0%",
    waveAmp: kin.particles.liquidWaveAmp,
    wavePhase: kin.particles.liquidWavePhase
  });

  const timingReadout = !world.hasTimingData
    ? "--"
    : world.avgTotalTimingMs >= 1000
      ? `${(world.avgTotalTimingMs / 1000).toFixed(world.avgTotalTimingMs >= 10_000 ? 0 : 1)}s`
      : `${Math.round(world.avgTotalTimingMs)}ms`;

  drawGlassVessel(ctx, v2X, vesselY, vesselW, vesselH, 0, METROLOGY_PALETTE.signalEmerald, {
    label: "三段时序",
    readout: timingReadout,
    secondarySegments: world.hasTimingData
      ? [
          { share: world.timingShares.headers, color: "#0ea5e9" },
          { share: world.timingShares.thinking, color: METROLOGY_PALETTE.signalCobalt },
          { share: world.timingShares.stream, color: METROLOGY_PALETTE.signalEmerald }
        ]
      : undefined,
    waveAmp: kin.particles.liquidWaveAmp * 0.85,
    wavePhase: kin.particles.liquidWavePhase + 1.2
  });

  const plateY = L.calBay.y + L.calBay.h - plateH - 14;
  const plateMaxW = L.calBay.w - 40;
  drawMachinedPanel(ctx, L.calBay.x + 14, plateY, L.calBay.w - 28, plateH, 6, { recessed: true });
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = `700 8.5px ${MONO_FONT}`;
  ctx.fillStyle = world.liveModelStreams.length > 0
    ? primaryColor
    : world.liveStreamConnected
      ? METROLOGY_PALETTE.signalEmerald
      : METROLOGY_PALETTE.inkMuted;
  ctx.fillText(
    world.liveModelStreams.length > 0 && world.livePhase
      ? `LIVE · ${formatLiveStreamPhaseLabel(world.livePhase)}${world.liveModelStreams.length > 1 ? ` ×${world.liveModelStreams.length}` : ""}`
      : world.liveStreamConnected
        ? "SSE · 实时直连"
        : "SNAPSHOT",
    L.calBay.x + 22,
    plateY + 9
  );
  ctx.font = `700 10.5px ${MONO_FONT}`;
  ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
  ctx.fillText(fitText(ctx, world.activeModelName || "待命模型", plateMaxW), L.calBay.x + 22, plateY + 23);
  ctx.font = `600 9.5px ${MONO_FONT}`;
  ctx.fillStyle = world.currentTokPerSec > 0 ? METROLOGY_PALETTE.signalCobalt : METROLOGY_PALETTE.inkSubtle;
  ctx.fillText(
    fitText(
      ctx,
      world.liveModelStreams.length > 0
        ? `${world.currentTokPerSec.toFixed(1)} tok/s · ${world.liveCharsPerSec} 字/s`
        : `流速 0.0 tok/s · 队列 ${backlogCount}`,
      plateMaxW
    ),
    L.calBay.x + 22,
    plateY + 39
  );
  ctx.restore();

  // 9. High-Contrast Industrial-Optical Particles, Shockwaves & Collimated Photon Packets
  // Rendered ABOVE the machined chambers so velocity-stretched needles and diffraction rings
  // burst dramatically across the open warm ivory drafting space (zero idle emissions).
  renderParticleSystem(ctx, kin.particles);

  // 10. Active choreography beat caption pill (ONLY when live beat is landing)
  if (activeBeat) {
    const beatText =
      activeBeat.repeatCount > 1 ? `${activeBeat.label} ×${activeBeat.repeatCount}` : activeBeat.label;
    ctx.save();
    ctx.font = `600 11px ${SANS_FONT}`;
    const tw = ctx.measureText(beatText).width + 28;
    const bx = (L.ch1.x + L.ch3.x + L.ch3.w) / 2 - tw / 2;
    const by = h - 34;
    drawMachinedPanel(ctx, bx, by, tw, 24, 6, { elevation: 0.65 });
    ctx.beginPath();
    ctx.arc(bx + 12, by + 12, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = chamberColor(activeBeat.chamber);
    ctx.fill();
    ctx.fillStyle = METROLOGY_PALETTE.inkPrimary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(beatText, bx + 21, by + 12);
    ctx.restore();
  }

  return hits;
}
