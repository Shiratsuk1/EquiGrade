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

const ROD_MASS = 1.0; // kg

export interface EmRailState {
  t: number;
  x: number; // rod displacement (m)
  v: number; // rod velocity (m/s)
  acc: number; // rod acceleration (m/s^2)
  emf: number; // E = B L v (V)
  current: number; // I = E / R (A)
  ampereForce: number; // F_安 = B I L (N)
  charge: number; // q = B L x / R (C)
  workPull: number; // W_F = F * x (J)
  deltaEk: number; // 0.5 * m * (v^2 - v0^2) (J)
  jouleHeatQ: number; // Q = W_F - deltaEk (J)
  powerElectric: number; // P = I^2 * R (W)
  phase: "accel" | "decel" | "steady" | "rest";
}

export interface EmRailSimulation extends PhysicsSimulationResult<EmRailState> {
  B: number;
  L: number;
  R: number;
  F: number;
  v0: number;
  mass: number;
  gamma: number; // B^2 L^2 / (m R)
  tau: number; // 1 / gamma
  vTerminal: number; // F R / (B^2 L^2)
  maxX: number;
  maxV: number;
}

const EM_RAIL_PARAMS: PhysicsParamSpec[] = [
  { key: "B", label: "磁感应强度", symbol: "B", unit: "T", min: 0.2, max: 3.0, step: 0.1, defaultValue: 1.0, decimals: 1 },
  { key: "L", label: "双轨间距", symbol: "L", unit: "m", min: 0.4, max: 2.0, step: 0.1, defaultValue: 1.0, decimals: 1 },
  { key: "R", label: "回路总电阻", symbol: "R", unit: "Ω", min: 0.5, max: 8.0, step: 0.5, defaultValue: 2.0, decimals: 1 },
  { key: "F", label: "恒定外拉力", symbol: "F", unit: "N", min: 0.0, max: 12.0, step: 0.5, defaultValue: 4.0, decimals: 1 },
  { key: "v0", label: "导体棒初速", symbol: "v", subscript: "0", unit: "m/s", min: 0.0, max: 10.0, step: 0.5, defaultValue: 0.0, decimals: 1 }
];

export function solveEmRailInduction(rawParams: Record<string, number>): EmRailSimulation {
  const p = sanitizeParams(EM_RAIL_PARAMS, rawParams);
  const B = p.B!;
  const L = p.L!;
  const R = p.R!;
  const F = p.F!;
  const v0 = p.v0!;

  const bl = B * L;
  const blSqOverR = (bl * bl) / R;
  const gamma = Math.max(1e-6, blSqOverR / ROD_MASS);
  const tau = 1 / gamma;
  const vTerminal = F / blSqOverR;

  const isRest = F <= 1e-6 && v0 <= 1e-6;
  const totalTime = isRest ? 3.0 : clampNumber(3.8 * tau, 1.8, 7.5);

  const stateAt = (rawTime: number): EmRailState => {
    const t = clampNumber(rawTime, 0, totalTime);
    if (isRest) {
      return {
        t,
        x: 0,
        v: 0,
        acc: 0,
        emf: 0,
        current: 0,
        ampereForce: 0,
        charge: 0,
        workPull: 0,
        deltaEk: 0,
        jouleHeatQ: 0,
        powerElectric: 0,
        phase: "rest"
      };
    }

    const expTerm = Math.exp(-gamma * t);
    const v = vTerminal + (v0 - vTerminal) * expTerm;
    const acc = -gamma * (v0 - vTerminal) * expTerm;
    const x = vTerminal * t + ((v0 - vTerminal) / gamma) * (1 - expTerm);
    const emf = bl * v;
    const current = emf / R;
    const ampereForce = bl * current;
    const charge = (bl * x) / R;
    const workPull = F * x;
    const deltaEk = 0.5 * ROD_MASS * (v * v - v0 * v0);
    const jouleHeatQ = Math.max(0, workPull - deltaEk);
    const powerElectric = current * current * R;

    let phase: EmRailState["phase"];
    if (Math.abs(acc) < 0.08 * Math.max(1, Math.abs(gamma * (v0 - vTerminal))) && Math.abs(v - vTerminal) < Math.max(0.08, vTerminal * 0.05)) {
      phase = "steady";
    } else if (acc > 0) {
      phase = "accel";
    } else {
      phase = "decel";
    }

    return {
      t,
      x,
      v,
      acc,
      emf,
      current,
      ampereForce,
      charge,
      workPull,
      deltaEk,
      jouleHeatQ,
      powerElectric,
      phase
    };
  };

  const endState = stateAt(totalTime);
  const maxX = Math.max(1.0, endState.x);
  const maxV = Math.max(1.0, v0, vTerminal, endState.v);

  const landmarks: PhysicsLandmark[] = [
    { id: "start", label: "初始时刻", time: 0, description: `t = 0，v₀ = ${v0.toFixed(1)} m/s，F = ${F.toFixed(1)} N` },
    { id: "tau", label: "特征时间 τ", time: Math.min(totalTime * 0.85, tau), description: `经过 τ = mR/(B²L²) = ${tau.toFixed(2)} s，速度变化完成 63.2%` },
    { id: "steady", label: "渐近收尾态", time: totalTime, description: F > 0 ? `渐近收尾速度 vₘ = FR/(B²L²) = ${vTerminal.toFixed(2)} m/s` : "安培阻力消耗动能，焦耳热 Q 趋近初动能" }
  ];

  const phaseAt = (t: number) => {
    const st = stateAt(t);
    if (st.phase === "rest") {
      return {
        phaseLabel: "静止状态（无外力且初速为零）",
        tone: "default" as const,
        formula: "E = BLv = 0，I = 0",
        note: "请增大恒定外拉力 F 或导体棒初速 v₀，观察切割磁感线产生的感应电流与焦耳热。"
      };
    }
    if (st.phase === "steady") {
      return {
        phaseLabel: F > 0 ? "渐近收尾匀速（F ≈ F安）" : "电磁阻尼趋近静止",
        tone: "success" as const,
        formula: F > 0 ? "vₘ = FR / (B²L²)，F外 = F安" : "Q → ½mv₀²，q = mv₀ / (BL)",
        note: F > 0
          ? `安培力已与外拉力基本平衡，导体棒趋近收尾速度 vₘ = ${vTerminal.toFixed(2)} m/s，外力功率全部转化为焦耳热。`
          : `电磁阻尼使导体棒速度指数衰减，初动能 ${(0.5 * ROD_MASS * v0 * v0).toFixed(1)} J 逐步转化为回路焦耳热。`
      };
    }
    if (st.phase === "accel") {
      return {
        phaseLabel: "加速度减小的加速运动",
        tone: "primary" as const,
        formula: "F − B²L²v/R = ma（a 随 v 增大而减小）",
        note: "外力大于安培力，速率上升带动感应电动势 E、电流 I 与安培力同步增长，加速度逐渐趋零。"
      };
    }
    return {
      phaseLabel: "安培阻尼减速阶段",
      tone: "warn" as const,
      formula: F > 0 ? "F安 > F，减速趋近收尾速度 vₘ" : "−B²L²v/R = ma，指数阻尼减速",
      note: "安培力大于外拉力，导体棒做加速度减小的减速运动，动能不断转化为电阻焦耳热 Q。"
    };
  };

  const readoutsAt = (t: number) => {
    const st = stateAt(t);
    return [
      {
        id: "emf",
        label: "感应电动势",
        symbol: "E",
        value: st.emf.toFixed(2),
        unit: "V",
        detail: `E = BLv（BL = ${bl.toFixed(2)} T·m）`,
        tone: "primary" as const,
        highlight: st.emf > 0.05
      },
      {
        id: "current",
        label: "回路电流",
        symbol: "I",
        value: st.current.toFixed(2),
        unit: "A",
        detail: `方向 b→a（流过电荷 q = ${st.charge.toFixed(2)} C）`,
        tone: "warn" as const
      },
      {
        id: "ampere",
        label: "安培力",
        symbol: "F",
        subscript: "安",
        value: st.ampereForce.toFixed(2),
        unit: "N",
        detail: `向左阻碍 · 外力 F = ${F.toFixed(1)} N`,
        tone: "danger" as const,
        highlight: st.ampereForce > 0.05
      },
      {
        id: "heatQ",
        label: "回路焦耳热",
        symbol: "Q",
        value: st.jouleHeatQ.toFixed(2),
        unit: "J",
        detail: `瞬时电功率 P = ${st.powerElectric.toFixed(1)} W`,
        tone: "danger" as const
      },
      {
        id: "velocity",
        label: "导体棒速率",
        symbol: "v",
        value: st.v.toFixed(2),
        unit: "m/s",
        detail: F > 0 ? `收尾速度 vₘ = ${vTerminal.toFixed(2)} m/s` : `加速度 a = ${st.acc.toFixed(2)} m/s²`,
        tone: st.phase === "steady" ? "success" as const : "default" as const
      }
    ];
  };

  return {
    totalTime,
    landmarks,
    summaryNote: F > 0
      ? `特征时间 τ = ${tau.toFixed(2)} s，收尾速度 vₘ = ${vTerminal.toFixed(2)} m/s，全过程焦耳热 Q = ${endState.jouleHeatQ.toFixed(2)} J。`
      : `无外力阻尼减速，流过电荷量 q = ${endState.charge.toFixed(2)} C，转化焦耳热 Q = ${endState.jouleHeatQ.toFixed(2)} J。`,
    stateAt,
    readoutsAt,
    phaseAt,
    B,
    L,
    R,
    F,
    v0,
    mass: ROD_MASS,
    gamma,
    tau,
    vTerminal,
    maxX,
    maxV
  };
}

function renderEmRailInduction(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sim: PhysicsSimulationResult<EmRailState>,
  _params: Record<string, number>,
  time: number,
  options: PhysicsRenderOptions
): void {
  const eSim = sim as EmRailSimulation;
  const st = eSim.stateAt(time);
  clearLabCanvas(ctx, w, h, 28);

  // Twin horizontal rails occupy left-to-center; compact v-t inset occupies top-right
  const railLeft = 104;
  const railRight = w - 284;
  const railCenterY = h * 0.56;
  const railSpanPx = clampNumber(110 + (eSim.L - 0.4) * 52, 118, 190);
  const railTopY = railCenterY - railSpanPx / 2;
  const railBotY = railCenterY + railSpanPx / 2;
  const railLenPx = Math.max(220, railRight - railLeft);

  // Magnetic field background box across the rails
  ctx.save();
  ctx.fillStyle = "rgba(59, 91, 219, 0.048)";
  ctx.fillRect(railLeft + 10, railTopY - 18, railLenPx - 10, railSpanPx + 36);

  // Uniform B field × symbols
  ctx.strokeStyle = "rgba(59, 91, 219, 0.28)";
  ctx.lineWidth = 1.4;
  const cols = 7;
  const rows = 4;
  for (let c = 0; c < cols; c += 1) {
    const cx = railLeft + 34 + ((c + 0.5) / cols) * (railLenPx - 48);
    for (let r = 0; r < rows; r += 1) {
      const cy = railTopY + ((r + 0.5) / rows) * railSpanPx;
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

  // Top & Bottom metallic rails
  drawLine(ctx, railLeft, railTopY, railRight, railTopY, "#1e293b", 4);
  drawLine(ctx, railLeft, railBotY, railRight, railBotY, "#1e293b", 4);

  // Left closed circuit wire + IEC resistor box R
  const resW = 24;
  const resH = Math.min(64, railSpanPx * 0.48);
  const resTop = railCenterY - resH / 2;
  const resBot = railCenterY + resH / 2;
  drawLine(ctx, railLeft, railTopY, railLeft, resTop, "#1e293b", 3);
  drawLine(ctx, railLeft, resBot, railLeft, railBotY, "#1e293b", 3);

  // Resistor body (subtle amber tint scaling softly with electric heating power)
  const heatGlow = clampNumber(st.powerElectric / 40, 0, 1);
  ctx.save();
  ctx.fillStyle = `rgba(217, 119, 6, ${0.08 + heatGlow * 0.28})`;
  ctx.strokeStyle = heatGlow > 0.15 ? LAB_PALETTE.amber : "#1e293b";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.roundRect(railLeft - resW / 2, resTop, resW, resH, 4);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  drawTagPill(ctx, `R = ${eSim.R.toFixed(1)} Ω`, railLeft - 14, railCenterY, {
    align: "right",
    color: LAB_PALETTE.ink,
    fontSize: 12,
    canvasW: w,
    canvasH: h
  });

  // Conductor rod ab position along rails
  const travelMin = railLeft + 62;
  const travelMax = railRight - 58;
  const fracX = clampNumber(st.x / eSim.maxX, 0, 1);
  const rodX = travelMin + fracX * (travelMax - travelMin);

  // Swept flux area shading between starting line and rod
  ctx.save();
  ctx.fillStyle = "rgba(8, 123, 88, 0.08)";
  ctx.fillRect(travelMin, railTopY + 2, Math.max(0, rodX - travelMin), railSpanPx - 4);
  ctx.restore();
  drawLine(ctx, travelMin, railTopY, travelMin, railBotY, "#94a3b8", 1.3, [4, 4]);

  // Induced current flow indicators around closed loop (counter-clockwise: b -> a -> left top -> R down -> right bottom)
  if (st.current > 0.03) {
    const loopMidX = (railLeft + rodX) / 2;
    if (rodX - railLeft > 70) {
      drawArrow(ctx, loopMidX + 18, railTopY - 12, loopMidX - 18, railTopY - 12, LAB_PALETTE.amber, 2, 7);
      drawArrow(ctx, loopMidX - 18, railBotY + 12, loopMidX + 18, railBotY + 12, LAB_PALETTE.amber, 2, 7);
      drawPhysicsLabelPill(ctx, { base: "I", suffix: ` = ${st.current.toFixed(2)} A` }, loopMidX, railTopY - 30, {
        color: LAB_PALETTE.amber,
        border: "rgba(183,121,31,0.3)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }
  }

  // Conductor rod ab
  ctx.save();
  ctx.fillStyle = "#334155";
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.roundRect(rodX - 6, railTopY - 12, 12, railSpanPx + 24, 4);
  ctx.fill();
  ctx.stroke();

  // Right-hand rule current arrow inside rod (upward: b -> a)
  if (st.current > 0.03) {
    drawArrow(ctx, rodX, railCenterY + 24, rodX, railCenterY - 24, "#fbbf24", 2.2, 7);
  }
  ctx.restore();

  // Labels a, b and spacing L
  ctx.fillStyle = LAB_PALETTE.ink;
  ctx.font = `700 13px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("a", rodX, railTopY - 24);
  ctx.fillText("b", rodX, railBotY + 24);

  // Spacing L dimension line near right end of rails
  const dimLX = railRight - 16;
  drawArrow(ctx, dimLX, railCenterY, dimLX, railTopY + 4, LAB_PALETTE.muted, 1.5, 6);
  drawArrow(ctx, dimLX, railCenterY, dimLX, railBotY - 4, LAB_PALETTE.muted, 1.5, 6);
  drawTagPill(ctx, `L = ${eSim.L.toFixed(1)} m`, dimLX - 10, railCenterY, {
    align: "right",
    color: LAB_PALETTE.muted,
    fontSize: 11.5,
    canvasW: w,
    canvasH: h
  });

  // Forces & velocity vectors on rod
  if (options.showVectors) {
    const maxForceRef = Math.max(eSim.F, eSim.B * eSim.L * eSim.B * eSim.L * eSim.maxV / eSim.R, 2);
    if (eSim.F > 0.05) {
      const fPullLen = clampNumber(28 + (eSim.F / maxForceRef) * 44, 24, 72);
      drawArrow(ctx, rodX + 8, railCenterY - 10, rodX + 8 + fPullLen, railCenterY - 10, LAB_PALETTE.primary, 2.6, 9);
      drawPhysicsLabelPill(ctx, { base: "F", suffix: ` = ${eSim.F.toFixed(1)} N` }, rodX + 12 + fPullLen, railCenterY - 26, {
        align: "left",
        color: LAB_PALETTE.primary,
        border: "rgba(59,91,219,0.28)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }
    if (st.ampereForce > 0.05) {
      const fAmpLen = clampNumber(24 + (st.ampereForce / maxForceRef) * 44, 22, 72);
      drawArrow(ctx, rodX - 8, railCenterY + 12, rodX - 8 - fAmpLen, railCenterY + 12, LAB_PALETTE.danger, 2.6, 9);
      drawPhysicsLabelPill(ctx, { base: "F", sub: "安", suffix: ` = ${st.ampereForce.toFixed(1)} N` }, rodX - 12 - fAmpLen, railCenterY + 28, {
        align: "right",
        color: LAB_PALETTE.danger,
        border: "rgba(179,54,67,0.3)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }
    if (st.v > 0.05) {
      const vLen = clampNumber(22 + (st.v / eSim.maxV) * 40, 20, 62);
      drawArrow(ctx, rodX + 8, railBotY + 38, rodX + 8 + vLen, railBotY + 38, LAB_PALETTE.success, 2.2, 8);
      drawPhysicsLabelPill(ctx, { base: "v", suffix: ` = ${st.v.toFixed(2)} m/s` }, rodX + 12 + vLen, railBotY + 38, {
        align: "left",
        color: LAB_PALETTE.success,
        border: "rgba(8,123,88,0.28)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }
  }

  // Top-left B badge
  drawTagPill(ctx, `匀强磁场 B = ${eSim.B.toFixed(1)} T（⊗ 垂直轨面向里）`, 18, 22, {
    align: "left",
    color: LAB_PALETTE.primary,
    border: "rgba(59,91,219,0.26)",
    fontSize: 12,
    canvasW: w,
    canvasH: h
  });

  // Right-side v-t asymptotic curve inset
  const insetW = 248;
  const insetH = 198;
  const insetX = w - insetW - 18;
  const insetY = 20;

  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(insetX, insetY, insetW, insetH, 9);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = LAB_PALETTE.ink;
  ctx.font = `700 12px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("v–t 指数渐近曲线", insetX + 12, insetY + 18);

  const gx = insetX + 38;
  const gy = insetY + 36;
  const gw = insetW - 52;
  const gh = insetH - 74;

  const vCeiling = Math.max(0.25, Math.max(eSim.v0, eSim.vTerminal, eSim.stateAt(eSim.totalTime).v) * 1.24);
  const toGX = (ti: number) => gx + (ti / eSim.totalTime) * gw;
  const toGY = (vi: number) => gy + gh - (vi / vCeiling) * gh;

  drawLine(ctx, gx, gy, gx, gy + gh, "#94a3b8", 1.3);
  drawLine(ctx, gx, gy + gh, gx + gw, gy + gh, "#94a3b8", 1.3);

  // Asymptote v_terminal
  if (eSim.F > 0.05) {
    const yTerm = toGY(eSim.vTerminal);
    drawLine(ctx, gx, yTerm, gx + gw, yTerm, LAB_PALETTE.success, 1.6, [4, 3]);
    ctx.fillStyle = LAB_PALETTE.success;
    ctx.font = `700 10.5px ${CANVAS_FONT_SANS}`;
    ctx.textAlign = "right";
    ctx.fillText(`vₘ=${eSim.vTerminal.toFixed(1)}`, gx + gw, Math.max(gy + 10, yTerm - 8));
  }

  // Full curve
  ctx.strokeStyle = LAB_PALETTE.primary;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  for (let i = 0; i <= 60; i += 1) {
    const ti = (eSim.totalTime * i) / 60;
    const vi = eSim.stateAt(ti).v;
    const px = toGX(ti);
    const py = toGY(vi);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  // Current cursor
  const curX = toGX(st.t);
  const curY = toGY(st.v);
  drawLine(ctx, curX, gy, curX, gy + gh, LAB_PALETTE.danger, 1.3, [3, 2]);
  ctx.fillStyle = LAB_PALETTE.danger;
  ctx.beginPath();
  ctx.arc(curX, curY, 4.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = LAB_PALETTE.muted;
  ctx.font = `600 10.5px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "right";
  ctx.fillText("0", gx - 6, gy + gh + 1);
  ctx.fillText(vCeiling < 2 ? vCeiling.toFixed(2) : vCeiling.toFixed(0), gx - 6, gy + 3);
  ctx.textAlign = "left";
  ctx.fillText(`位移 x = ${st.x.toFixed(2)} m`, gx, gy + gh + 18);
  ctx.textAlign = "right";
  ctx.fillStyle = LAB_PALETTE.danger;
  ctx.fillText(`Q = ${st.jouleHeatQ.toFixed(1)} J`, gx + gw, gy + gh + 18);
  ctx.restore();

  // Energy ledger pill below v-t card
  drawTagPill(
    ctx,
    `能量守恒：W外 ${st.workPull.toFixed(1)} J = ΔEk ${st.deltaEk.toFixed(1)} J + Q ${st.jouleHeatQ.toFixed(1)} J`,
    insetX + insetW / 2,
    insetY + insetH + 22,
    {
      color: LAB_PALETTE.ink,
      border: "rgba(15,23,42,0.14)",
      fontSize: 11.5,
      canvasW: w,
      canvasH: h
    }
  );

  void options.reduceMotion;
}

export const emRailInductionTemplate: PhysicsDiagramTemplate<EmRailState> = {
  id: "em-rail-induction",
  name: "电磁感应双轨切割磁感线",
  shortName: "双轨电磁感应",
  category: "电磁感应 · 动力学与焦耳热",
  subtitle: "导体棒在匀强磁场双轨上切割磁感线，实时演算感应电动势 E = BLv、电流 I、安培力 F安 与焦耳热 Q。",
  keywords: ["电磁感应", "导轨", "双轨", "导体棒", "切割磁感线", "感应电动势", "安培力", "焦耳热", "收尾速度", "磁通量"],
  formulaChips: [
    { label: "感应电动势", text: "E = BLv" },
    { label: "安培力", text: "F安 = B²L²v / R" },
    { label: "能量守恒", text: "W外 = ΔEk + Q" }
  ],
  params: EM_RAIL_PARAMS,
  presets: [
    {
      id: "const-force",
      label: "恒力启动趋近收尾",
      description: "v₀ = 0，恒力 F = 4 N 拉动导体棒，加速度减小直至收尾匀速",
      values: { B: 1.0, L: 1.0, R: 2.0, F: 4.0, v0: 0.0 },
      focusTimeRatio: 0.38
    },
    {
      id: "damping-brake",
      label: "无外力电磁阻尼",
      description: "F = 0，v₀ = 8 m/s 滑入磁场，动能全部转化为焦耳热",
      values: { B: 1.2, L: 1.0, R: 2.0, F: 0.0, v0: 8.0 },
      focusTimeRatio: 0.35
    },
    {
      id: "high-field",
      label: "强磁场快速收尾",
      description: "B = 2.0 T 增大电磁阻尼，显著降低收尾速度 vₘ",
      values: { B: 2.0, L: 1.2, R: 2.0, F: 6.0, v0: 0.0 },
      focusTimeRatio: 0.42
    }
  ],
  defaultFocusRatio: 0.38,
  solve: solveEmRailInduction,
  render: renderEmRailInduction
};
