import {
  CANVAS_FONT_SANS,
  LAB_PALETTE,
  clearLabCanvas,
  drawArrow,
  drawLine,
  drawPhysicsLabelPill,
  drawTagPill
} from "../canvasHelpers";
import {
  clampNumber,
  sanitizeParams,
  type PhysicsDiagramTemplate,
  type PhysicsLandmark,
  type PhysicsParamSpec,
  type PhysicsRenderOptions,
  type PhysicsSimulationResult
} from "../types";

export interface MagneticState {
  t: number; // microseconds (μs)
  phase: "lead-in" | "in-field" | "exit";
  /** Coordinates in cm: entry point is (0, 0), +x right, +y upward */
  xCm: number;
  yCm: number;
  vxUnit: number; // unit vector x
  vyUnit: number; // unit vector y
  deflectionDeg: number;
  timeInFieldUs: number;
  inField: boolean;
}

export interface MagneticSimulation extends PhysicsSimulationResult<MagneticState> {
  v0Scale: number; // ×10^5 m/s
  B: number; // T
  qmScale: number; // ×10^7 C/kg
  widthCm: number; // cm
  radiusCm: number; // R = mv/(qB) in cm
  omegaRadPerUs: number; // rad / μs
  periodUs: number; // T = 2πm/(qB) in μs
  penetratesRight: boolean;
  isCriticalTangent: boolean;
  totalDeflectionRad: number;
  totalDeflectionDeg: number;
  exitXCm: number;
  exitYCm: number;
  tEnterUs: number;
  tFieldUs: number;
  tLeaveUs: number;
  lorentzAccScale: number; // a_L = (q/m) * v0 * B in 10^12 m/s^2
}

const MAGNETIC_PARAMS: PhysicsParamSpec[] = [
  { key: "v0", label: "入射速度", symbol: "v", subscript: "0", unit: "×10⁵ m/s", min: 2.0, max: 12.0, step: 0.5, defaultValue: 6.0, decimals: 1 },
  { key: "B", label: "磁感应强度", symbol: "B", unit: "T", min: 0.20, max: 2.00, step: 0.05, defaultValue: 0.50, decimals: 2 },
  { key: "qm", label: "粒子比荷", symbol: "q/m", unit: "×10⁷ C/kg", min: 0.5, max: 4.0, step: 0.1, defaultValue: 1.0, decimals: 1 },
  { key: "d", label: "磁场区域宽度", symbol: "d", unit: "cm", min: 4.0, max: 24.0, step: 1.0, defaultValue: 10.0, decimals: 0 }
];

export function solveMagneticDeflection(rawParams: Record<string, number>): MagneticSimulation {
  const p = sanitizeParams(MAGNETIC_PARAMS, rawParams);
  const v0Scale = p.v0!; // ×10^5 m/s = 10 cm/μs (since 10^5 m/s = 10^7 cm/s = 10 cm/μs!)
  const B = p.B!;
  const qmScale = p.qm!; // ×10^7 C/kg
  const widthCm = p.d!;

  // Exact unit verification:
  // v_SI = v0Scale * 1e5 m/s = v0Scale * 10 cm/μs
  // (q/m)_SI = qmScale * 1e7 C/kg
  // omega_SI = (q/m)_SI * B = qmScale * B * 1e7 rad/s = qmScale * B * 10 rad/μs
  // R_SI = v_SI / omega_SI = (v0Scale * 1e5) / (qmScale * B * 1e7) = v0Scale / (100 * qmScale * B) m = v0Scale / (qmScale * B) cm!
  const speedCmPerUs = v0Scale * 10;
  const omegaRadPerUs = Math.max(1e-6, qmScale * B * 10);
  const radiusCm = speedCmPerUs / omegaRadPerUs; // equals v0Scale / (qmScale * B)
  const periodUs = (2 * Math.PI) / omegaRadPerUs;

  const isCriticalTangent = Math.abs(radiusCm - widthCm) <= 0.15;
  const penetratesRight = radiusCm > widthCm + 1e-6;

  const totalDeflectionRad = penetratesRight
    ? Math.asin(clampNumber(widthCm / radiusCm, 0, 1))
    : Math.PI;
  const totalDeflectionDeg = (totalDeflectionRad * 180) / Math.PI;

  const exitXCm = penetratesRight ? widthCm : 0;
  const exitYCm = penetratesRight
    ? radiusCm - Math.sqrt(Math.max(0, radiusCm * radiusCm - widthCm * widthCm))
    : 2 * radiusCm;

  const tFieldUs = totalDeflectionRad / omegaRadPerUs;
  const leadDistCm = clampNumber(widthCm * 0.28, 1.8, 5.5);
  const exitDistCm = clampNumber(widthCm * 0.34, 2.0, 6.0);
  const tEnterUs = leadDistCm / speedCmPerUs;
  const tExitDriftUs = exitDistCm / speedCmPerUs;
  const tLeaveUs = tEnterUs + tFieldUs;
  const totalTime = Math.max(0.05, tLeaveUs + tExitDriftUs);

  const exitDirX = Math.cos(totalDeflectionRad);
  const exitDirY = Math.sin(totalDeflectionRad);

  const stateAt = (rawTime: number): MagneticState => {
    const t = clampNumber(rawTime, 0, totalTime);
    if (t < tEnterUs) {
      const rem = tEnterUs - t;
      return {
        t,
        phase: "lead-in",
        xCm: -rem * speedCmPerUs,
        yCm: 0,
        vxUnit: 1,
        vyUnit: 0,
        deflectionDeg: 0,
        timeInFieldUs: 0,
        inField: false
      };
    }
    if (t <= tLeaveUs) {
      const tau = t - tEnterUs;
      const phi = clampNumber(omegaRadPerUs * tau, 0, totalDeflectionRad);
      return {
        t,
        phase: "in-field",
        xCm: radiusCm * Math.sin(phi),
        yCm: radiusCm * (1 - Math.cos(phi)),
        vxUnit: Math.cos(phi),
        vyUnit: Math.sin(phi),
        deflectionDeg: (phi * 180) / Math.PI,
        timeInFieldUs: tau,
        inField: true
      };
    }
    const tauExit = t - tLeaveUs;
    return {
      t,
      phase: "exit",
      xCm: exitXCm + exitDirX * speedCmPerUs * tauExit,
      yCm: exitYCm + exitDirY * speedCmPerUs * tauExit,
      vxUnit: exitDirX,
      vyUnit: exitDirY,
      deflectionDeg: totalDeflectionDeg,
      timeInFieldUs: tFieldUs,
      inField: false
    };
  };

  const landmarks: PhysicsLandmark[] = [
    { id: "enter", label: "进入磁场边界", time: tEnterUs, description: "带正电粒子垂直左边界水平射入匀强磁场" },
    { id: "mid", label: "磁场偏转中段", time: tEnterUs + tFieldUs * 0.55, description: "观察圆心、半径 R 与指向圆心的洛伦兹力" },
    {
      id: "leave",
      label: penetratesRight ? "穿出右边界" : "左边界折返出射",
      time: tLeaveUs,
      description: penetratesRight
        ? `偏转角 θ = ${totalDeflectionDeg.toFixed(1)}°，竖直侧移 y = ${exitYCm.toFixed(2)} cm`
        : `R ≤ d，沿半圆折返左边界，出射点 y = 2R = ${exitYCm.toFixed(2)} cm`
    }
  ];

  const phaseAt = (t: number) => {
    const st = stateAt(t);
    if (st.phase === "lead-in") {
      return {
        phaseLabel: "入射前匀速直线段",
        tone: "default" as const,
        formula: "R = mv / (qB)",
        note: "带正电粒子水平射入垂直纸面向里（⊗）的有界匀强磁场。"
      };
    }
    if (st.phase === "in-field") {
      return {
        phaseLabel: penetratesRight ? "匀强磁场 · 圆弧偏转" : "匀强磁场 · 半圆折返",
        tone: "primary" as const,
        formula: penetratesRight ? "sinθ = d / R，t = (θ/2π)T" : "R ≤ d，θ = 180°，t = T/2",
        note: "洛伦兹力始终与速度垂直且不做功，仅改变速度方向，粒子做匀速圆周运动。"
      };
    }
    return {
      phaseLabel: penetratesRight ? "已穿出右边界 · 直线出射" : "已从左边界折返出射",
      tone: penetratesRight ? "success" as const : "warn" as const,
      formula: penetratesRight
        ? `出射偏移 y = R(1 − cosθ) = ${exitYCm.toFixed(2)} cm`
        : `出射偏移 y = 2R = ${exitYCm.toFixed(2)} cm`,
      note: isCriticalTangent
        ? "当前处于 R ≈ d 的临界相切态，微小调小 B 或增大 v₀ 即可穿透右边界。"
        : "离开磁场后不受洛伦兹力，沿出射切线方向做匀速直线运动。"
    };
  };

  const lorentzAccScale = qmScale * v0Scale * B; // ×10^12 m/s^2

  const readoutsAt = (t: number) => {
    const st = stateAt(t);
    return [
      {
        id: "radius",
        label: "轨道半径",
        symbol: "R",
        value: radiusCm.toFixed(2),
        unit: "cm",
        detail: penetratesRight ? `R > d (${widthCm.toFixed(0)} cm) · 穿透右边界` : `R ≤ d (${widthCm.toFixed(0)} cm) · 左边界返回`,
        tone: "primary" as const,
        highlight: true
      },
      {
        id: "theta",
        label: "实时偏转角",
        symbol: "θ",
        value: st.deflectionDeg.toFixed(1),
        unit: "°",
        detail: `最终偏转角 ${totalDeflectionDeg.toFixed(1)}°`,
        tone: "warn" as const,
        highlight: st.inField
      },
      {
        id: "exitY",
        label: "纵坐标 / 出射偏移",
        symbol: "y",
        value: st.yCm.toFixed(2),
        unit: "cm",
        detail: `出射位置 (${exitXCm.toFixed(1)}, ${exitYCm.toFixed(2)}) cm`,
        tone: "success" as const
      },
      {
        id: "timeInField",
        label: "磁场运动时间",
        symbol: "t",
        subscript: "B",
        value: st.timeInFieldUs.toFixed(3),
        unit: "μs",
        detail: `满周期 T = ${periodUs.toFixed(3)} μs`,
        tone: "default" as const
      },
      {
        id: "lorentz",
        label: "向心加速度",
        symbol: "a",
        subscript: "n",
        value: (st.inField ? lorentzAccScale : 0).toFixed(2),
        unit: "×10¹² m/s²",
        detail: st.inField ? "洛伦兹力指向圆心 Oc" : "磁场外无洛伦兹力",
        tone: st.inField ? "danger" as const : "default" as const
      }
    ];
  };

  return {
    totalTime,
    landmarks,
    summaryNote: penetratesRight
      ? `轨道半径 R = ${radiusCm.toFixed(2)} cm > d = ${widthCm.toFixed(0)} cm，粒子穿出右边界，偏转角 ${totalDeflectionDeg.toFixed(1)}°。`
      : `轨道半径 R = ${radiusCm.toFixed(2)} cm ≤ d = ${widthCm.toFixed(0)} cm，粒子在磁场中偏转 180° 从左边界返回。`,
    stateAt,
    readoutsAt,
    phaseAt,
    v0Scale,
    B,
    qmScale,
    widthCm,
    radiusCm,
    omegaRadPerUs,
    periodUs,
    penetratesRight,
    isCriticalTangent,
    totalDeflectionRad,
    totalDeflectionDeg,
    exitXCm,
    exitYCm,
    tEnterUs,
    tFieldUs,
    tLeaveUs,
    lorentzAccScale
  };
}

function renderMagneticDeflection(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sim: PhysicsSimulationResult<MagneticState>,
  _params: Record<string, number>,
  time: number,
  options: PhysicsRenderOptions
): void {
  const mSim = sim as MagneticSimulation;
  const st = mSim.stateAt(time);
  clearLabCanvas(ctx, w, h, 28);

  // Adaptive world-to-canvas framing so both tiny R (e.g. 0.5 cm) and huge R (e.g. 120 cm) look balanced & clean!
  const endState = mSim.stateAt(mSim.totalTime);
  const startState = mSim.stateAt(0);
  const showCenterInside = mSim.radiusCm <= mSim.widthCm * 2.4;

  const worldMinX = Math.min(startState.xCm, endState.xCm, -mSim.widthCm * 0.35);
  const worldMaxX = Math.max(mSim.widthCm * 1.38, endState.xCm + 1.2);
  const worldMinY = -Math.max(1.8, mSim.widthCm * 0.22);
  const worldMaxY = Math.max(
    mSim.exitYCm + Math.max(2.2, mSim.widthCm * 0.35),
    showCenterInside ? mSim.radiusCm * 1.16 : mSim.widthCm * 0.95,
    endState.yCm + 1.5
  );

  const padL = 68;
  const padR = 68;
  const padT = 56;
  const padB = 56;
  const availW = Math.max(120, w - padL - padR);
  const availH = Math.max(120, h - padT - padB);

  const scale = Math.min(availW / Math.max(1, worldMaxX - worldMinX), availH / Math.max(1, worldMaxY - worldMinY));
  const contentW = (worldMaxX - worldMinX) * scale;
  const contentH = (worldMaxY - worldMinY) * scale;
  const originX = padL + (availW - contentW) / 2 - worldMinX * scale;
  // +y is UPWARD on screen
  const originY = padT + (availH - contentH) / 2 + worldMaxY * scale;

  const toX = (xCm: number) => originX + xCm * scale;
  const toY = (yCm: number) => originY - yCm * scale;

  const leftEdgeX = toX(0);
  const rightEdgeX = toX(mSim.widthCm);
  const fieldTop = 44;
  const fieldBottom = h - 42;

  // Shaded uniform magnetic field strip [0, d]
  ctx.save();
  ctx.fillStyle = "rgba(59, 91, 219, 0.055)";
  ctx.fillRect(leftEdgeX, fieldTop, Math.max(2, rightEdgeX - leftEdgeX), fieldBottom - fieldTop);

  // Subtle × (into-screen magnetic field) symbols inside strip
  ctx.strokeStyle = "rgba(59, 91, 219, 0.28)";
  ctx.lineWidth = 1.4;
  const stripW = rightEdgeX - leftEdgeX;
  const cols = clampNumber(Math.floor(stripW / 44), 2, 7);
  const rows = 6;
  for (let c = 0; c < cols; c += 1) {
    const cx = leftEdgeX + ((c + 0.5) / cols) * stripW;
    for (let r = 0; r < rows; r += 1) {
      const cy = fieldTop + 26 + ((r + 0.5) / rows) * (fieldBottom - fieldTop - 44);
      const s = 4.5;
      ctx.beginPath();
      ctx.moveTo(cx - s, cy - s);
      ctx.lineTo(cx + s, cy + s);
      ctx.moveTo(cx + s, cy - s);
      ctx.lineTo(cx - s, cy + s);
      ctx.stroke();
    }
  }
  ctx.restore();

  // Left & Right magnetic boundary dashed lines
  drawLine(ctx, leftEdgeX, fieldTop, leftEdgeX, fieldBottom, LAB_PALETTE.primary, 2, [6, 4]);
  drawLine(ctx, rightEdgeX, fieldTop, rightEdgeX, fieldBottom, LAB_PALETTE.primary, 2, [6, 4]);

  // Width dimension line `d` at bottom of field
  const dimY = fieldBottom + 16;
  drawArrow(ctx, (leftEdgeX + rightEdgeX) / 2, dimY, leftEdgeX + 2, dimY, LAB_PALETTE.muted, 1.5, 6);
  drawArrow(ctx, (leftEdgeX + rightEdgeX) / 2, dimY, rightEdgeX - 2, dimY, LAB_PALETTE.muted, 1.5, 6);
  drawTagPill(ctx, `d = ${mSim.widthCm.toFixed(0)} cm`, (leftEdgeX + rightEdgeX) / 2, dimY, {
    color: LAB_PALETTE.ink,
    fontSize: 11.5,
    padX: 7,
    padY: 2,
    canvasW: w,
    canvasH: h
  });

  // Entry axis dashed reference
  const entryX = toX(0);
  const entryY = toY(0);
  drawLine(ctx, Math.max(18, toX(startState.xCm) - 10), entryY, Math.min(w - 18, rightEdgeX + 54), entryY, "#94a3b8", 1.3, [4, 4]);

  // Center of curvature O_c = (0, R)
  const centerX = toX(0);
  const centerY = toY(mSim.radiusCm);
  const rPx = mSim.radiusCm * scale;

  const curX = toX(st.xCm);
  const curY = toY(st.yCm);

  if (showCenterInside && centerY >= 24) {
    // Draw dashed full circle ghost & radii
    ctx.save();
    ctx.strokeStyle = "rgba(183, 121, 31, 0.25)";
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(centerX, centerY, rPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Radius from O_c to entry (0,0) and from O_c to current/exit point
    drawLine(ctx, centerX, centerY, entryX, entryY, LAB_PALETTE.amber, 1.7, [5, 4]);
    if (st.inField || st.phase === "exit") {
      const targetArcX = st.inField ? curX : toX(mSim.exitXCm);
      const targetArcY = st.inField ? curY : toY(mSim.exitYCm);
      drawLine(ctx, centerX, centerY, targetArcX, targetArcY, LAB_PALETTE.amber, 1.8, [5, 4]);

      // Deflection central angle arc at O_c
      const angRad = (st.deflectionDeg * Math.PI) / 180;
      const aR = clampNumber(rPx * 0.28, 16, 40);
      if (angRad > 0.04) {
        ctx.save();
        ctx.strokeStyle = LAB_PALETTE.amber;
        ctx.lineWidth = 2;
        ctx.beginPath();
        // Canvas angle: downward is +pi/2; sweeping counter-clockwise toward right is decreasing angle
        ctx.arc(centerX, centerY, aR, Math.PI / 2 - angRad, Math.PI / 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Center dot O_c — place label to the LEFT of left boundary so it never overlaps Lorentz force inside the field!
    ctx.fillStyle = LAB_PALETTE.amber;
    ctx.beginPath();
    ctx.arc(centerX, centerY, 4.5, 0, Math.PI * 2);
    ctx.fill();
    drawPhysicsLabelPill(ctx, { base: "O", sub: "c", suffix: ` (R = ${mSim.radiusCm.toFixed(1)} cm)` }, centerX - 12, centerY, {
      align: "right",
      color: LAB_PALETTE.amber,
      border: "rgba(183,121,31,0.32)",
      fontSize: 11.5,
      canvasW: w,
      canvasH: h
    });
  } else {
    // Huge radius: clean upward indicator so nothing clips off canvas
    drawArrow(ctx, entryX, entryY, entryX, fieldTop + 26, LAB_PALETTE.amber, 1.6, 7);
    drawTagPill(ctx, `圆心在上方 · R = ${mSim.radiusCm.toFixed(1)} cm`, entryX + 12, fieldTop + 18, {
      align: "left",
      color: LAB_PALETTE.amber,
      border: "rgba(183,121,31,0.3)",
      fontSize: 11.5,
      canvasW: w,
      canvasH: h
    });
  }

  // Full ghost path
  ctx.save();
  ctx.strokeStyle = "rgba(59, 91, 219, 0.26)";
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  for (let i = 0; i <= 72; i += 1) {
    const ti = (mSim.totalTime * i) / 72;
    const pt = mSim.stateAt(ti);
    const px = toX(pt.xCm);
    const py = toY(pt.yCm);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // Active traveled trajectory
  ctx.save();
  ctx.strokeStyle = LAB_PALETTE.primary;
  ctx.lineWidth = 3;
  ctx.beginPath();
  const steps = 64;
  for (let i = 0; i <= steps; i += 1) {
    const ti = (st.t * i) / steps;
    const pt = mSim.stateAt(ti);
    const px = toX(pt.xCm);
    const py = toY(pt.yCm);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // Exit point marker
  const exPx = toX(mSim.exitXCm);
  const eyPx = toY(mSim.exitYCm);
  ctx.fillStyle = LAB_PALETTE.success;
  ctx.beginPath();
  ctx.arc(exPx, eyPx, 4.5, 0, Math.PI * 2);
  ctx.fill();

  // Vectors on charged particle
  if (options.showVectors) {
    const vLen = 46;
    const vEndX = curX + st.vxUnit * vLen;
    const vEndY = curY - st.vyUnit * vLen;
    drawArrow(ctx, curX, curY, vEndX, vEndY, LAB_PALETTE.primary, 2.5, 9);
    drawPhysicsLabelPill(ctx, { base: "v" }, vEndX + st.vxUnit * 14, vEndY - st.vyUnit * 14, {
      color: LAB_PALETTE.primary,
      border: "rgba(59,91,219,0.28)",
      fontSize: 12,
      canvasW: w,
      canvasH: h
    });

    if (st.inField) {
      // Lorentz force points radially toward center (-vyUnit, +vxUnit in world => (-vyUnit, -vxUnit) on canvas!)
      const fLen = 44;
      const fx = -st.vyUnit;
      const fy = st.vxUnit; // upward in world
      const fEndX = curX + fx * fLen;
      const fEndY = curY - fy * fLen;
      drawArrow(ctx, curX, curY, fEndX, fEndY, LAB_PALETTE.danger, 2.4, 8);
      drawPhysicsLabelPill(ctx, { base: "F", sub: "洛" }, fEndX + fx * 18, fEndY - fy * 16, {
        color: LAB_PALETTE.danger,
        border: "rgba(179,54,67,0.3)",
        fontSize: 12,
        canvasW: w,
        canvasH: h
      });
    }
  }

  // Particle (+q) body
  ctx.save();
  ctx.fillStyle = LAB_PALETTE.danger;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(curX, curY, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 13px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("+", curX, curY + 0.5);
  ctx.restore();

  // Top corner badges
  drawTagPill(ctx, `匀强磁场 B = ${mSim.B.toFixed(2)} T（⊗ 垂直纸面向里）`, 18, 20, {
    align: "left",
    color: LAB_PALETTE.primary,
    border: "rgba(59,91,219,0.26)",
    fontSize: 12,
    canvasW: w,
    canvasH: h
  });
  drawTagPill(
    ctx,
    mSim.penetratesRight
      ? `右边界出射 · 偏转角 θ = ${mSim.totalDeflectionDeg.toFixed(1)}°`
      : `左边界折返 · 出射偏移 2R = ${(2 * mSim.radiusCm).toFixed(1)} cm`,
    w - 18,
    20,
    {
      align: "right",
      color: mSim.penetratesRight ? LAB_PALETTE.success : LAB_PALETTE.amber,
      border: mSim.penetratesRight ? "rgba(8,123,88,0.28)" : "rgba(183,121,31,0.3)",
      fontSize: 12,
      canvasW: w,
      canvasH: h
    }
  );

  void options.reduceMotion;
}

export const magneticDeflectionTemplate: PhysicsDiagramTemplate<MagneticState> = {
  id: "magnetic-deflection",
  name: "带电粒子在磁场中的圆周偏转",
  shortName: "磁场圆周偏转",
  category: "磁场与洛伦兹力 · 几何定圆心",
  subtitle: "动态调节 v₀、B、比荷 q/m 与磁场宽度 d，实时绘制圆心、轨道半径 R、偏转角 θ 与出射边界切换。",
  keywords: ["磁场", "洛伦兹力", "带电粒子", "偏转", "比荷", "磁感应强度", "有界磁场", "圆周运动", "偏转角"],
  formulaChips: [
    { label: "轨道半径", text: "R = mv / (qB)" },
    { label: "偏转周期", text: "T = 2πm / (qB)" },
    { label: "穿出几何", text: "sinθ = d / R" }
  ],
  params: MAGNETIC_PARAMS,
  presets: [
    {
      id: "penetrate",
      label: "穿出右边界",
      description: "R = 12.0 cm > d = 10 cm，观察锐角偏转与圆心定位",
      values: { v0: 6.0, B: 0.50, qm: 1.0, d: 10.0 },
      focusTimeRatio: 0.52
    },
    {
      id: "critical-tangent",
      label: "临界相切 (R = d)",
      description: "R = 10.0 cm 恰好与右边界相切，演示 90° 临界态",
      values: { v0: 5.0, B: 0.50, qm: 1.0, d: 10.0 },
      focusTimeRatio: 0.54
    },
    {
      id: "return-left",
      label: "左边界半圆返回",
      description: "R = 6.0 cm < d = 12 cm，半圆偏转 180° 返回",
      values: { v0: 4.5, B: 0.75, qm: 1.0, d: 12.0 },
      focusTimeRatio: 0.56
    }
  ],
  defaultFocusRatio: 0.52,
  solve: solveMagneticDeflection,
  render: renderMagneticDeflection
};
