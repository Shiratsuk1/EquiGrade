import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Pause, Play, RotateCcw, X } from "lucide-react";
import { createMotion, motionConstants, optimalBeltSpeed } from "./swingBeltFlight";

export interface MotionSimRequest {
  preset?: "8" | "10" | "opt";
  landmark?: "A" | "B" | "common" | "C" | "land";
  graphMode?: "vt" | "ek";
  contextLabel?: string;
}

const THETA_START = Math.acos(0.8);
const PHASE_LABELS = { swing: "悬绳下摆", slip: "相对滑动", common: "共速匀速", flight: "平抛运动" } as const;

const EK_CURVE_SAMPLES: ReadonlyArray<{ v: number; ek: number }> = (() => {
  const out: Array<{ v: number; ek: number }> = [];
  for (let v = 0.5; v <= 10.001; v += 0.125) {
    out.push({ v, ek: createMotion(v).landingEnergy });
  }
  return out;
})();

interface LivePhysicsSnapshot {
  phase: "swing" | "slip" | "common" | "flight";
  landed: boolean;
  t: number;
  x: number;
  y: number;
  theta: number;
  speed: number;
  vx: number;
  vy: number;
  tension: number;
  friction: number;
  liveBlockSlip: number;
  liveBeltSlip: number;
  liveRelSlip: number;
  liveMotorWork: number;
  liveHeat: number;
  liveDeltaEk: number;
  ekNow: number;
  flightX: number;
  flightY: number;
  distFromC: number;
}

function computeLiveSnapshot(motion: ReturnType<typeof createMotion>, beltSpeed: number, rawTime: number): LivePhysicsSnapshot {
  const t = Math.max(0, Math.min(motion.totalTime, rawTime));
  const base = motion.stateAt(t);
  const { length, gravity, acceleration, entrySpeed } = motionConstants;
  const signedAcc = Math.sign(beltSpeed - entrySpeed) * acceleration;

  if (base.phase === "swing") {
    const cosTheta = Math.max(0.8, Math.min(1, base.y + 1));
    const theta = Math.acos(cosTheta);
    const tension = gravity * (3 * cosTheta - 1.6);
    return {
      phase: "swing",
      landed: false,
      t,
      x: base.x,
      y: base.y,
      theta,
      speed: base.speed,
      vx: base.speed * Math.cos(theta),
      vy: base.speed * Math.sin(theta),
      tension,
      friction: 0,
      liveBlockSlip: 0,
      liveBeltSlip: 0,
      liveRelSlip: 0,
      liveMotorWork: 0,
      liveHeat: 0,
      liveDeltaEk: 0,
      ekNow: 0.5 * base.speed * base.speed,
      flightX: 0,
      flightY: 0,
      distFromC: 0
    };
  }

  if (base.phase === "slip") {
    const tau = Math.max(0, t - motion.swingEnd);
    const liveBlockSlip = base.x;
    const liveBeltSlip = beltSpeed * tau;
    const liveRelSlip = Math.abs(liveBeltSlip - liveBlockSlip);
    const liveMotorWork = signedAcc * beltSpeed * tau;
    const liveHeat = Math.abs(signedAcc) * liveRelSlip;
    const liveDeltaEk = 0.5 * (base.speed * base.speed - entrySpeed * entrySpeed);
    return {
      phase: "slip",
      landed: false,
      t,
      x: base.x,
      y: 0,
      theta: 0,
      speed: base.speed,
      vx: base.speed,
      vy: 0,
      tension: 0,
      friction: signedAcc,
      liveBlockSlip,
      liveBeltSlip,
      liveRelSlip,
      liveMotorWork,
      liveHeat,
      liveDeltaEk,
      ekNow: 0.5 * base.speed * base.speed,
      flightX: 0,
      flightY: 0,
      distFromC: 0
    };
  }

  const beltSlip = motion.beltDistanceWhileSlipping;
  const relTotal = Math.abs(beltSlip - motion.slipDistance);
  const heatTotal = Math.abs(signedAcc) * relTotal;
  const dEkTotal = 0.5 * (motion.exitSpeed * motion.exitSpeed - entrySpeed * entrySpeed);

  if (base.phase === "common") {
    return {
      phase: "common",
      landed: false,
      t,
      x: base.x,
      y: 0,
      theta: 0,
      speed: base.speed,
      vx: base.speed,
      vy: 0,
      tension: 0,
      friction: 0,
      liveBlockSlip: motion.slipDistance,
      liveBeltSlip: beltSlip,
      liveRelSlip: relTotal,
      liveMotorWork: motion.motorWork,
      liveHeat: heatTotal,
      liveDeltaEk: dEkTotal,
      ekNow: 0.5 * base.speed * base.speed,
      flightX: 0,
      flightY: 0,
      distFromC: 0
    };
  }

  const tauAir = Math.max(0, t - motion.beltEnd);
  const flightX = Math.max(0, base.x - length);
  const flightY = Math.max(0, base.y);
  const vy = gravity * tauAir;
  return {
    phase: "flight",
    landed: t >= motion.totalTime - 0.0005,
    t,
    x: base.x,
    y: base.y,
    theta: 0,
    speed: base.speed,
    vx: motion.exitSpeed,
    vy,
    tension: 0,
    friction: 0,
    liveBlockSlip: motion.slipDistance,
    liveBeltSlip: beltSlip,
    liveRelSlip: relTotal,
    liveMotorWork: motion.motorWork,
    liveHeat: heatTotal,
    liveDeltaEk: dEkTotal,
    ekNow: 0.5 * base.speed * base.speed,
    flightX,
    flightY,
    distFromC: Math.hypot(flightX, flightY)
  };
}

function drawArrow(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width = 2.2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 3) return;
  const ux = dx / len;
  const uy = dy / len;
  const head = Math.min(9, len * 0.38);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - ux * head - uy * head * 0.45, y2 - uy * head + ux * head * 0.45);
  ctx.lineTo(x2 - ux * head + uy * head * 0.45, y2 - uy * head - ux * head * 0.45);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMainApparatus(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  t: number,
  motion: ReturnType<typeof createMotion>,
  beltSpeed: number,
  st: LivePhysicsSnapshot
) {
  ctx.save();
  ctx.setTransform(canvasWidth / 760, 0, 0, canvasHeight / 400, 0, 0);

  const scale = 42;
  const b = 114;
  const top = 84;
  const c = b + motionConstants.length * scale;
  const radius = motionConstants.radius * scale;
  const px = b + st.x * scale;
  const py = top + st.y * scale;

  const line = (x1: number, y1: number, x2: number, y2: number, color: string, dash: number[] = [], lw = 2) => {
    ctx.beginPath();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const label = (txt: string, x: number, y: number, color = "#334155", font = '600 13.5px "Segoe UI", "Microsoft YaHei UI", sans-serif') => {
    ctx.fillStyle = color;
    ctx.font = font;
    ctx.fillText(txt, x, y);
  };

  ctx.fillStyle = "#f6f8fc";
  ctx.fillRect(0, 0, 760, 400);
  ctx.strokeStyle = "rgba(15, 23, 42, 0.035)";
  ctx.lineWidth = 1;
  for (let gx = b % 21; gx < 760; gx += 21) {
    ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, 400); ctx.stroke();
  }
  for (let gy = top % 21; gy < 400; gy += 21) {
    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(760, gy); ctx.stroke();
  }

  ctx.beginPath();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 1.5;
  ctx.arc(b, top - scale, scale, Math.PI / 2, Math.PI / 2 + THETA_START);
  ctx.stroke();
  ctx.setLineDash([]);
  line(b, top - scale, b, top, "#94a3b8", [4, 4], 1.5);

  const pulleyY = top + 12;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(b - 12, top, c - b + 24, 24, 12);
  ctx.fill();
  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  const rotAngle = (t * beltSpeed * scale) / 10;
  for (const x of [b, c]) {
    ctx.beginPath();
    ctx.arc(x, pulleyY, 8, 0, 2 * Math.PI);
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.stroke();
    line(x - 6 * Math.cos(rotAngle), pulleyY - 6 * Math.sin(rotAngle), x + 6 * Math.cos(rotAngle), pulleyY + 6 * Math.sin(rotAngle), "#64748b", [], 1.5);
    line(x + 6 * Math.sin(rotAngle), pulleyY - 6 * Math.cos(rotAngle), x - 6 * Math.sin(rotAngle), pulleyY + 6 * Math.cos(rotAngle), "#64748b", [], 1.5);
  }

  const offset = (t * beltSpeed * scale) % 18;
  for (let x = b + 12 + offset; x < c - 10; x += 18) {
    line(x, top + 4.5, x + 7, top + 4.5, "#6c86f0", [], 2);
  }
  drawArrow(ctx, b + 88, top - 16, b + 162, top - 16, "#3b5bdb", 2.2);
  label(`v = ${beltSpeed.toFixed(2)} m/s`, b + 92, top - 23, "#3b5bdb", '700 12.5px "Segoe UI", sans-serif');

  ctx.beginPath();
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 2.8;
  ctx.arc(c, top, radius, 0, Math.PI / 2);
  ctx.stroke();
  line(c, top, c + radius, top, "#cbd5e1", [5, 5], 1.6);
  line(c, top, c, top + radius, "#cbd5e1", [5, 5], 1.6);

  label("A", b - 42, top - 13);
  label("B", b - 6, top + 42);
  label("O", b + 8, top - scale - 6);
  label("C", c - 6, top - 10);
  label("D", c - 17, top + radius + 18);
  label("E", c + radius + 7, top + 4);
  label("BC = 6 m", (b + c) / 2 - 26, top + 40, "#475569", '600 12px "Segoe UI", sans-serif');

  ctx.fillStyle = "#0f172a";
  ctx.beginPath();
  ctx.arc(b, top - scale, 4, 0, Math.PI * 2);
  ctx.fill();

  if (st.liveBeltSlip > 0.01 || st.liveBlockSlip > 0.01) {
    const barTop = top + 56;
    const xObjEnd = Math.min(c, b + st.liveBlockSlip * scale);
    const xBeltEnd = b + st.liveBeltSlip * scale;
    line(b, barTop, xObjEnd, barTop, "#3b5bdb", [], 5);
    label(`物块 x_物 = ${st.liveBlockSlip.toFixed(2)} m`, b, barTop - 7, "#3b5bdb", '700 12px "Segoe UI", sans-serif');
    line(b, barTop + 20, xBeltEnd, barTop + 20, "#087b58", [], 5);
    label(`皮带 x_传 = ${st.liveBeltSlip.toFixed(2)} m`, b, barTop + 36, "#087b58", '700 12px "Segoe UI", sans-serif');
    const dxStart = Math.min(xObjEnd, xBeltEnd);
    const dxEnd = Math.max(xObjEnd, xBeltEnd);
    if (dxEnd - dxStart > 4) {
      line(dxStart, barTop + 10, dxEnd, barTop + 10, "#b7791f", [3, 2], 2);
      label(`Δx = ${st.liveRelSlip.toFixed(2)} m`, (dxStart + dxEnd) / 2 - 22, barTop + 53, "#b7791f", '700 12px "Segoe UI", sans-serif');
    }
  }

  if (st.phase === "swing") {
    line(b, top - scale, px, py - 4, "#1e293b", [], 2.2);
    const ux = b - px;
    const uy = top - scale - (py - 4);
    const uLen = Math.hypot(ux, uy) || 1;
    const fLen = 18 + (st.tension / 14) * 24;
    drawArrow(ctx, px, py - 6, px + (ux / uLen) * fLen, py - 6 + (uy / uLen) * fLen, "#b33643", 2.3);
    label(`F = ${st.tension.toFixed(1)} N`, px + 14, py - 24, "#b33643", '700 12.5px "Segoe UI", sans-serif');
    drawArrow(ctx, px, py - 6, px, py + 24, "#475569", 2);
    label("mg", px + 5, py + 24, "#475569", '600 11.5px "Segoe UI", sans-serif');
  }

  if (st.phase === "slip" && Math.abs(st.friction) > 0.1) {
    const dir = Math.sign(st.friction);
    drawArrow(ctx, px, py - 7, px + dir * 34, py - 7, "#b33643", 2.4);
    label(`f = ${Math.abs(st.friction).toFixed(0)} N`, px + (dir > 0 ? 8 : -54), py - 15, "#b33643", '700 12px "Segoe UI", sans-serif');
  }

  if (st.phase === "flight") {
    ctx.beginPath();
    ctx.moveTo(c, top);
    ctx.strokeStyle = "#3b5bdb";
    ctx.lineWidth = 2.5;
    for (let i = 1; i <= 36; i++) {
      const tm = motion.beltEnd + ((t - motion.beltEnd) * i) / 36;
      const p = motion.stateAt(tm);
      ctx.lineTo(b + p.x * scale, top + p.y * scale);
    }
    ctx.stroke();

    line(c, top, px, top, "#3b5bdb", [4, 4], 1.6);
    line(px, top, px, py, "#087b58", [4, 4], 1.8);
    line(c, top, px, py, st.landed ? "#087b58" : "#b7791f", st.landed ? [] : [6, 4], st.landed ? 2.4 : 1.9);
    label(`x = ${st.flightX.toFixed(2)} m`, (c + px) / 2 - 22, top - 7, "#3b5bdb", '700 12px "Segoe UI", sans-serif');
    label(`y = ${st.flightY.toFixed(2)} m`, px + 8, (top + py) / 2, "#087b58", '700 12px "Segoe UI", sans-serif');
    label(
      st.landed ? "r = R = 6.93 m" : `r = ${st.distFromC.toFixed(2)} m`,
      (c + px) / 2 - 36,
      (top + py) / 2 + 16,
      st.landed ? "#087b58" : "#b7791f",
      '700 12.5px "Segoe UI", sans-serif'
    );

    drawArrow(ctx, px, py - 6, px + st.vx * 3.8, py - 6, "#3b5bdb", 2);
    drawArrow(ctx, px, py - 6, px, py - 6 + st.vy * 3.8, "#087b58", 2);
    drawArrow(ctx, px, py - 6, px + st.vx * 3.8, py - 6 + st.vy * 3.8, "#b33643", 2.2);
  }

  ctx.fillStyle = "#d97706";
  ctx.strokeStyle = "#78350f";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(px - 8, py - 14, 16, 14, 3);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

function drawCompanionGraph(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  graphMode: "vt" | "ek",
  t: number,
  motion: ReturnType<typeof createMotion>,
  beltSpeed: number
) {
  ctx.save();
  ctx.setTransform(canvasWidth / 440, 0, 0, canvasHeight / 270, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 440, 270);

  const padL = 48;
  const padR = 20;
  const padT = 28;
  const padB = 38;
  const gw = 440 - padL - padR;
  const gh = 270 - padT - padB;

  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padL, padT);
  ctx.lineTo(padL, padT + gh);
  ctx.lineTo(padL + gw, padT + gh);
  ctx.stroke();

  if (graphMode === "vt") {
    const beltDur = Math.max(0.4, motion.beltEnd - motion.swingEnd);
    const maxV = 11;
    const toX = (tau: number) => padL + (tau / beltDur) * gw;
    const toY = (v: number) => padT + gh - (v / maxV) * gh;

    ctx.font = '600 11px "Segoe UI", sans-serif';
    ctx.fillStyle = "#64748b";
    for (const tickV of [2, 6, 8, 10]) {
      const yy = toY(tickV);
      ctx.strokeStyle = "rgba(15,23,42,0.06)";
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + gw, yy); ctx.stroke();
      ctx.fillText(`${tickV}`, 24, yy + 4);
    }
    ctx.fillText("v (m/s)", 10, 16);
    ctx.fillText(`t_带 (总 ${beltDur.toFixed(2)} s)`, padL + gw - 74, padT + gh + 26);

    const x0 = toX(0);
    const xSlip = toX(motion.slipTime);
    const yVb = toY(motionConstants.entrySpeed);
    const yBelt = toY(beltSpeed);
    const yExit = toY(motion.exitSpeed);
    const yZero = toY(0);

    ctx.fillStyle = "rgba(183, 121, 31, 0.16)";
    ctx.beginPath();
    ctx.moveTo(x0, yBelt);
    ctx.lineTo(xSlip, yBelt);
    ctx.lineTo(xSlip, yExit);
    ctx.lineTo(x0, yVb);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "rgba(59, 91, 219, 0.16)";
    ctx.beginPath();
    ctx.moveTo(x0, yZero);
    ctx.lineTo(x0, yVb);
    ctx.lineTo(xSlip, yExit);
    ctx.lineTo(toX(beltDur), yExit);
    ctx.lineTo(toX(beltDur), yZero);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#087b58";
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(x0, yBelt);
    ctx.lineTo(toX(beltDur), yBelt);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = "#3b5bdb";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(x0, yVb);
    ctx.lineTo(xSlip, yExit);
    ctx.lineTo(toX(beltDur), yExit);
    ctx.stroke();

    const tauNow = Math.max(0, Math.min(beltDur, t - motion.swingEnd));
    if (t >= motion.swingEnd) {
      const cx = toX(tauNow);
      ctx.strokeStyle = "#b33643";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + gh); ctx.stroke();
    }

    ctx.fillStyle = "#087b58";
    ctx.fillText(`皮带 ${beltSpeed.toFixed(1)} m/s`, x0 + 6, Math.max(padT + 12, yBelt - 6));
    ctx.fillStyle = "#b7791f";
    ctx.fillText(`Δx = ${Math.abs(motion.beltDistanceWhileSlipping - motion.slipDistance).toFixed(2)} m`, x0 + 8, (yBelt + yVb) / 2 + 4);
    ctx.fillStyle = "#3b5bdb";
    ctx.fillText(`x_物 = ${motion.slipDistance.toFixed(2)} m`, x0 + 8, yZero - 10);
  } else {
    const minV = 0.5;
    const maxV = 10;
    const minEk = 50;
    const maxEk = 86;
    const toX = (v: number) => padL + ((v - minV) / (maxV - minV)) * gw;
    const toY = (ek: number) => padT + gh - ((ek - minEk) / (maxEk - minEk)) * gh;

    ctx.font = '600 11px "Segoe UI", sans-serif';
    ctx.fillStyle = "#64748b";
    for (const ekTick of [55, 60, 70, 80]) {
      const yy = toY(ekTick);
      ctx.strokeStyle = "rgba(15,23,42,0.06)";
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + gw, yy); ctx.stroke();
      ctx.fillText(`${ekTick}`, 20, yy + 4);
    }
    for (const vTick of [2, 4, 6, 8, 10]) {
      ctx.fillText(`${vTick}`, toX(vTick) - 5, padT + gh + 16);
    }
    ctx.fillText("E_k (J)", 10, 16);
    ctx.fillText("传送带速度 v (m/s)", padL + gw - 98, padT + gh + 30);

    ctx.strokeStyle = "#3b5bdb";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    EK_CURVE_SAMPLES.forEach((pt, idx) => {
      const xx = toX(pt.v);
      const yy = toY(Math.min(maxEk, pt.ek));
      if (idx === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    });
    ctx.stroke();

    const optX = toX(optimalBeltSpeed);
    const optY = toY(60);
    ctx.fillStyle = "#087b58";
    ctx.beginPath(); ctx.arc(optX, optY, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillText("极小值 (6.32, 60 J)", optX - 46, optY + 18);

    const curX = toX(beltSpeed);
    const curY = toY(Math.min(maxEk, motion.landingEnergy));
    ctx.strokeStyle = "rgba(179, 54, 67, 0.35)";
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(curX, padT + gh); ctx.lineTo(curX, curY); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#b33643";
    ctx.beginPath(); ctx.arc(curX, curY, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillText(`当前 ${motion.landingEnergy.toFixed(1)} J`, Math.min(padL + gw - 74, curX + 8), Math.max(padT + 14, curY - 8));
  }

  ctx.restore();
}

function resolveSpeedFromPreset(preset?: "8" | "10" | "opt"): number {
  if (preset === "8") return 8;
  if (preset === "10") return 10;
  return optimalBeltSpeed;
}

function resolveLandmarkTime(motion: ReturnType<typeof createMotion>, landmark?: MotionSimRequest["landmark"]): number {
  if (landmark === "B") return motion.swingEnd;
  if (landmark === "common") return motion.reachesBeltSpeed ? motion.slipEnd : motion.beltEnd;
  if (landmark === "C") return motion.beltEnd;
  if (landmark === "land") return motion.totalTime;
  return 0;
}

function PhysicsSimulationCore({
  initialRequest,
  compactHeader,
  onOpenModal
}: {
  initialRequest?: MotionSimRequest | null;
  compactHeader?: boolean;
  onOpenModal?: (req: MotionSimRequest) => void;
}) {
  const [beltSpeed, setBeltSpeed] = useState(() => resolveSpeedFromPreset(initialRequest?.preset));
  const [graphMode, setGraphMode] = useState<"vt" | "ek">(() => initialRequest?.graphMode ?? (initialRequest?.preset === "opt" || !initialRequest?.preset ? "ek" : "vt"));
  const motion = useMemo(() => createMotion(beltSpeed), [beltSpeed]);
  const [time, setTime] = useState(() => resolveLandmarkTime(createMotion(resolveSpeedFromPreset(initialRequest?.preset)), initialRequest?.landmark));
  const [playing, setPlaying] = useState(false);

  const timeRef = useRef(time);
  timeRef.current = time;
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const graphCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!initialRequest) return;
    const nextSpeed = resolveSpeedFromPreset(initialRequest.preset);
    const nextMotion = createMotion(nextSpeed);
    const nextTime = resolveLandmarkTime(nextMotion, initialRequest.landmark);
    setBeltSpeed(nextSpeed);
    setPlaying(false);
    timeRef.current = nextTime;
    setTime(nextTime);
    if (initialRequest.graphMode) setGraphMode(initialRequest.graphMode);
  }, [initialRequest]);

  const live = useMemo(() => computeLiveSnapshot(motion, beltSpeed, time), [motion, beltSpeed, time]);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(now - last, 50) / 1650;
      last = now;
      const next = Math.min(motion.totalTime, timeRef.current + dt);
      timeRef.current = next;
      setTime(next);
      if (next >= motion.totalTime - 0.0005) {
        setPlaying(false);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, motion.totalTime]);

  useEffect(() => {
    const mainCtx = mainCanvasRef.current?.getContext("2d");
    if (mainCtx && mainCanvasRef.current) {
      drawMainApparatus(mainCtx, mainCanvasRef.current.width, mainCanvasRef.current.height, time, motion, beltSpeed, live);
    }
    const graphCtx = graphCanvasRef.current?.getContext("2d");
    if (graphCtx && graphCanvasRef.current) {
      drawCompanionGraph(graphCtx, graphCanvasRef.current.width, graphCanvasRef.current.height, graphMode, time, motion, beltSpeed);
    }
  }, [time, motion, beltSpeed, live, graphMode]);

  const selectPreset = (preset: "8" | "10" | "opt") => {
    const nextSpeed = resolveSpeedFromPreset(preset);
    setBeltSpeed(nextSpeed);
    setTime(0);
    setPlaying(false);
    setGraphMode(preset === "opt" ? "ek" : "vt");
  };

  const landmarks: ReadonlyArray<readonly [string, number]> = [
    ["A 释放", 0],
    ["B 断绳", motion.swingEnd],
    ...(motion.reachesBeltSpeed && motion.slipTime > 0 ? [["达到共速", motion.slipEnd] as const] : []),
    ["C 抛出", motion.beltEnd],
    ["落圆弧", motion.totalTime]
  ];

  const isOptHit = Math.abs(beltSpeed - optimalBeltSpeed) < 0.08;
  const stageLabel = live.landed ? "已落圆弧" : PHASE_LABELS[live.phase];
  const forceTitle = live.phase === "swing" ? "悬绳实时拉力 F"
    : live.phase === "slip" ? "滑动摩擦力 f"
    : live.phase === "common" ? "传送带摩擦力"
    : "空中重力 G";
  const forceMain = live.phase === "swing" ? `${live.tension.toFixed(1)} N`
    : live.phase === "slip" ? `${Math.abs(live.friction).toFixed(1)} N`
    : live.phase === "common" ? "0.0 N"
    : "10.0 N";
  const forceSub = live.phase === "swing"
    ? `距 B 高度 h = ${(1 - Math.cos(live.theta)).toFixed(2)} m`
    : live.phase === "slip"
      ? (live.friction > 0 ? "方向向右 · 推动加速" : "方向向左 · 阻碍减速")
      : live.phase === "common" ? "共速无相对滑动" : "水平抛体 · 不计阻力";
  const vSub = live.phase === "flight"
    ? <>v<sub>x</sub> = {live.vx.toFixed(2)} · v<sub>y</sub> = {live.vy.toFixed(2)} m/s</>
    : live.phase === "swing" ? "最低点可达 2.00 m/s" : `带速 v = ${beltSpeed.toFixed(2)} m/s`;

  const graphHint = graphMode === "vt"
    ? `梯形面积为物块滑动位移 ${motion.slipDistance.toFixed(2)} m；上方三角形为相对打滑 ${Math.abs(motion.beltDistanceWhileSlipping - motion.slipDistance).toFixed(2)} m；总矩形为皮带位移 ${motion.beltDistanceWhileSlipping.toFixed(2)} m。`
    : "落点动能先随带速增大而减小、再随带速过大而回升；当 v = 2√10 ≈ 6.32 m/s 时取全局极小值 60.0 J。";

  return (
    <div className="motion-lab-core">
      {!compactHeader && (
        <div className="motion-lab-head">
          <div>
            <h3>交互运动演示与实时物理量监控</h3>
            <p>实时绘制受力矢量、物块/皮带位移对照条、v-t 面积与落点动能极值曲线。</p>
          </div>
          <div className="motion-presets">
            <button type="button" aria-pressed={Math.abs(beltSpeed - 8) < 0.02} onClick={() => selectPreset("8")}>第(2)问 · 8 m/s</button>
            <button type="button" aria-pressed={Math.abs(beltSpeed - 10) < 0.02} onClick={() => selectPreset("10")}>未共速对照 · 10 m/s</button>
            <button type="button" aria-pressed={isOptHit} onClick={() => selectPreset("opt")}>第(3)问 · 最优 2√10</button>
            {onOpenModal && (
              <button
                type="button"
                className="motion-pop-btn"
                onClick={() => onOpenModal({
                  preset: Math.abs(beltSpeed - 8) < 0.02 ? "8" : Math.abs(beltSpeed - 10) < 0.02 ? "10" : "opt",
                  graphMode,
                  contextLabel: "中央大屏演示"
                })}
              >
                <Maximize2 size={13} /> 中央大屏演示
              </button>
            )}
          </div>
        </div>
      )}

      {compactHeader && (
        <div className="motion-presets" style={{ marginBottom: 10 }}>
          <button type="button" aria-pressed={Math.abs(beltSpeed - 8) < 0.02} onClick={() => selectPreset("8")}>第(2)问 · 8 m/s</button>
          <button type="button" aria-pressed={Math.abs(beltSpeed - 10) < 0.02} onClick={() => selectPreset("10")}>未共速 · 10 m/s</button>
          <button type="button" aria-pressed={isOptHit} onClick={() => selectPreset("opt")}>第(3)问 · 最优 2√10</button>
        </div>
      )}

      <div className="sim-stage-grid">
        <div className="sim-canvas-card">
          <canvas ref={mainCanvasRef} width={1520} height={800} role="img" aria-label="悬绳下摆、传送带运动与平抛落圆弧动态示意图" />
        </div>
        <div className="sim-graph-card">
          <div className="sim-graph-tabs">
            <button type="button" aria-pressed={graphMode === "vt"} onClick={() => setGraphMode("vt")}>传送带 v-t 面积</button>
            <button type="button" aria-pressed={graphMode === "ek"} onClick={() => setGraphMode("ek")}>落点动能曲线</button>
          </div>
          <canvas ref={graphCanvasRef} width={880} height={540} role="img" aria-label="伴随物理动态图像" />
          <div className="sim-graph-hint">{graphHint}</div>
        </div>
      </div>

      <div className="motion-controls">
        <button type="button" onClick={() => { if (live.landed) { timeRef.current = 0; setTime(0); } setPlaying((p) => !p); }}>
          {playing ? <Pause size={14} /> : <Play size={14} />}
          {playing ? "暂停" : "播放"}
        </button>
        <button type="button" onClick={() => { setPlaying(false); setTime(0); }}>
          <RotateCcw size={14} /> 重置
        </button>
        <label className="motion-slider">
          <span>时间进度</span>
          <input
            type="range"
            min={0}
            max={motion.totalTime}
            step="any"
            value={time}
            onChange={(event) => { setPlaying(false); setTime(Number(event.target.value)); }}
          />
        </label>
      </div>

      <div className="motion-landmarks" aria-label="跳到运动节点">
        {landmarks.map(([labelText, point]) => (
          <button key={labelText} type="button" onClick={() => { setPlaying(false); setTime(point); }}>
            {labelText}
          </button>
        ))}
      </div>

      <label className="motion-speed">
        <span>调节传送带速度 v</span>
        <input
          type="range"
          min={0.5}
          max={10}
          step={0.05}
          value={beltSpeed}
          onChange={(event) => {
            setBeltSpeed(Number(event.target.value));
            setTime(0);
            setPlaying(false);
          }}
        />
        <output>{beltSpeed.toFixed(2)} m/s</output>
      </label>

      <div className="telemetry-grid">
        <div className="tele-card is-live-active">
          <div className="tele-label"><span>当前运动阶段</span><span className="tele-badge">{stageLabel}</span></div>
          <div className="tele-value">t = {live.t.toFixed(2)} s</div>
          <div className="tele-sub">全程耗时 {motion.totalTime.toFixed(2)} s</div>
        </div>
        <div className="tele-card">
          <div className="tele-label"><span>物块瞬时速率</span><span className="tele-badge">v</span></div>
          <div className="tele-value">{live.speed.toFixed(2)} m/s</div>
          <div className="tele-sub">{vSub}</div>
        </div>
        <div className="tele-card">
          <div className="tele-label"><span>{forceTitle}</span><span className="tele-badge">受力</span></div>
          <div className="tele-value">{forceMain}</div>
          <div className="tele-sub">{forceSub}</div>
        </div>
        <div className={`tele-card ${live.phase === "slip" ? "is-live-active" : ""}`}>
          <div className="tele-label"><span>滑动位移（物 vs 带）</span><span className="tele-badge">Δx = {live.liveRelSlip.toFixed(2)} m</span></div>
          <div className="tele-value">{live.liveBlockSlip.toFixed(2)} / {live.liveBeltSlip.toFixed(2)} m</div>
          <div className="tele-sub">总滑移：物 {motion.slipDistance.toFixed(2)} m · 带 {motion.beltDistanceWhileSlipping.toFixed(2)} m</div>
        </div>
        <div className={`tele-card ${live.phase === "slip" ? "is-live-active" : ""}`}>
          <div className="tele-label"><span>实时能量账本 W<sub>电</sub></span><span className="tele-badge">ΔE<sub>k</sub> + Q</span></div>
          <div className="tele-value">{live.liveMotorWork.toFixed(1)} J</div>
          <div className="tele-sub">ΔE<sub>k</sub> {live.liveDeltaEk.toFixed(1)} J ＋ 生热 Q {live.liveHeat.toFixed(1)} J</div>
        </div>
        <div className={`tele-card ${isOptHit ? "is-optimal-hit" : ""}`}>
          <div className="tele-label"><span>瞬时动能 / 落点预测</span><span className="tele-badge">{isOptHit ? "★ 极小值" : <>E<sub>k</sub></>}</span></div>
          <div className="tele-value">
            {live.ekNow.toFixed(1)} J <small>→ 落 {motion.landingEnergy.toFixed(1)} J</small>
          </div>
          <div className="tele-sub">
            {live.phase === "flight"
              ? `距 C 距离 r = ${live.distFromC.toFixed(2)} m (R = 6.93 m)`
              : <>出带速度 v<sub>C</sub> = {motion.exitSpeed.toFixed(2)} m/s</>}
          </div>
        </div>
      </div>
    </div>
  );
}

export function SwingBeltFlightAnimation({ onOpenModal }: { onOpenModal?: (req: MotionSimRequest) => void }) {
  return (
    <section className="motion-lab" aria-label="本题运动动画">
      <PhysicsSimulationCore onOpenModal={onOpenModal} />
    </section>
  );
}

export function SwingBeltFlightModal({
  open,
  request,
  onClose
}: {
  open: boolean;
  request: MotionSimRequest | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="motion-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="中央物理运动仿真控制台"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="motion-modal-dialog">
        <header className="motion-modal-head">
          <div>
            <h3>
              随堂运动仿真控制台
              {request?.contextLabel && <span> · {request.contextLabel}</span>}
            </h3>
          </div>
          <button type="button" className="desktop-secondary-action" onClick={onClose}>
            <X size={14} /> 关闭 (Esc)
          </button>
        </header>
        <div className="motion-modal-body">
          <PhysicsSimulationCore initialRequest={request} compactHeader />
        </div>
      </div>
    </div>,
    document.body
  );
}
