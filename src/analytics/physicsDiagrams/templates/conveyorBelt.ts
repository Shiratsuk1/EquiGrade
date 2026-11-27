import {
  CANVAS_FONT_SANS,
  LAB_PALETTE,
  clearLabCanvas,
  drawArrow,
  drawLine,
  drawPhysicsBlock,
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

const GRAVITY = 10; // m/s^2
const MASS = 1.0; // kg

export interface ConveyorSegment {
  tStart: number;
  tEnd: number;
  sStart: number;
  vStart: number;
  acc: number;
  phase: "accel-slip" | "decel-slip" | "common" | "reverse-slip" | "hold";
  friction: number; // signed along +s (upward along belt)
  relSpeedSign: number; // sign of (vBlock - vBelt) inside segment
}

export interface ConveyorState {
  t: number;
  s: number; // position along belt [0, L]
  v: number; // velocity along belt
  vBelt: number;
  acc: number;
  friction: number;
  phase: ConveyorSegment["phase"];
  sBelt: number;
  deltaX: number; // signed s - sBelt
  relPath: number; // integral |v - vBelt| dt
  scratchLength: number; // max(deltaX) - min(deltaX)
  scratchMin: number; // min deltaX (relative to belt starting mark)
  scratchMax: number; // max deltaX
  heatQ: number; // mu*m*g*cos(theta) * relPath
  reachedCommon: boolean;
  exited: boolean;
  commonTime: number | null;
  commonPos: number | null;
}

export interface ConveyorSimulation extends PhysicsSimulationResult<ConveyorState> {
  segments: ConveyorSegment[];
  reachedCommon: boolean;
  commonTime: number | null;
  commonPos: number | null;
  canLockAtCommon: boolean;
  thetaDeg: number;
  thetaRad: number;
  vBelt: number;
  v0: number;
  mu: number;
  length: number;
  finalHeatQ: number;
  finalScratchLength: number;
  finalRelPath: number;
}

const CONVEYOR_PARAMS: PhysicsParamSpec[] = [
  { key: "theta", label: "传送带倾角", symbol: "θ", unit: "°", min: 0, max: 30, step: 1, defaultValue: 0, decimals: 0 },
  { key: "vBelt", label: "传送带速度", symbol: "v", subscript: "带", unit: "m/s", min: 1.0, max: 12.0, step: 0.5, defaultValue: 6.0, decimals: 1 },
  { key: "v0", label: "物块初速度", symbol: "v", subscript: "0", unit: "m/s", min: 0.0, max: 10.0, step: 0.5, defaultValue: 0.0, decimals: 1 },
  { key: "mu", label: "动摩擦因数", symbol: "μ", unit: "", min: 0.15, max: 0.90, step: 0.05, defaultValue: 0.40, decimals: 2 },
  { key: "L", label: "传送带长度", symbol: "L", unit: "m", min: 4.0, max: 16.0, step: 0.5, defaultValue: 10.0, decimals: 1 }
];

function solvePositiveRoot(a: number, b: number, c: number): number | null {
  // Solve 0.5 * a * t^2 + b * t + c = 0 for smallest positive t
  if (Math.abs(a) < 1e-9) {
    if (Math.abs(b) < 1e-9) return null;
    const t = -c / b;
    return t > 1e-9 ? t : null;
  }
  const disc = b * b - 2 * a * c;
  if (disc < -1e-9) return null;
  const sqrtD = Math.sqrt(Math.max(0, disc));
  const r1 = (-b - sqrtD) / a;
  const r2 = (-b + sqrtD) / a;
  const candidates = [r1, r2].filter((r) => Number.isFinite(r) && r > 1e-9).sort((x, y) => x - y);
  return candidates[0] ?? null;
}

export function solveConveyorBelt(rawParams: Record<string, number>): ConveyorSimulation {
  const p = sanitizeParams(CONVEYOR_PARAMS, rawParams);
  const thetaDeg = p.theta!;
  const thetaRad = (thetaDeg * Math.PI) / 180;
  const vBelt = p.vBelt!;
  const v0 = p.v0!;
  const mu = p.mu!;
  const length = p.L!;

  const gSin = GRAVITY * Math.sin(thetaRad);
  const muGCos = mu * GRAVITY * Math.cos(thetaRad);
  const canLockAtCommon = muGCos >= gSin - 1e-7;

  const segments: ConveyorSegment[] = [];
  let tCur = 0;
  let sCur = 0;
  let vCur = v0;
  let commonTime: number | null = null;
  let commonPos: number | null = null;
  let reachedCommon = false;

  const pushSeg = (
    dt: number,
    acc: number,
    phase: ConveyorSegment["phase"],
    friction: number,
    relSpeedSign: number
  ) => {
    const safeDt = Math.max(0, dt);
    if (safeDt <= 1e-9) return;
    segments.push({
      tStart: tCur,
      tEnd: tCur + safeDt,
      sStart: sCur,
      vStart: vCur,
      acc,
      phase,
      friction,
      relSpeedSign
    });
    sCur = sCur + vCur * safeDt + 0.5 * acc * safeDt * safeDt;
    vCur = vCur + acc * safeDt;
    tCur += safeDt;
  };

  const EPS = 1e-6;

  if (v0 < vBelt - EPS) {
    // Friction points UPWARD along belt (+mu*m*g*cos)
    const a1 = muGCos - gSin;
    if (a1 > EPS) {
      const tEq = (vBelt - v0) / a1;
      const sEq = v0 * tEq + 0.5 * a1 * tEq * tEq;
      if (sEq <= length + EPS) {
        pushSeg(tEq, a1, "accel-slip", +MASS * muGCos, -1);
        sCur = Math.min(length, sCur);
        vCur = vBelt;
        reachedCommon = true;
        commonTime = tCur;
        commonPos = sCur;
        const rem = Math.max(0, length - sCur);
        if (rem > EPS) {
          pushSeg(rem / vBelt, 0, "common", MASS * gSin, 0);
        }
      } else {
        const dtExit = solvePositiveRoot(a1, v0, -length) ?? 0;
        pushSeg(dtExit, a1, "accel-slip", +MASS * muGCos, -1);
      }
    } else if (Math.abs(a1) <= EPS) {
      if (v0 > EPS) {
        pushSeg(length / v0, 0, "accel-slip", +MASS * muGCos, -1);
      } else {
        // Stalled at bottom while belt slips upward
        pushSeg(2.4, 0, "hold", +MASS * muGCos, -1);
      }
    } else {
      // a1 < 0: steep incline with low friction; decelerates even with upward friction
      if (v0 > EPS) {
        const tPeak = -v0 / a1;
        const sPeak = v0 * tPeak + 0.5 * a1 * tPeak * tPeak;
        if (sPeak >= length) {
          const dtExit = solvePositiveRoot(a1, v0, -length) ?? tPeak;
          pushSeg(dtExit, a1, "decel-slip", +MASS * muGCos, -1);
        } else {
          pushSeg(tPeak, a1, "decel-slip", +MASS * muGCos, -1);
          const dtBack = Math.sqrt(Math.max(0, (2 * sPeak) / Math.abs(a1)));
          pushSeg(dtBack, a1, "reverse-slip", +MASS * muGCos, -1);
        }
      } else {
        pushSeg(2.4, 0, "hold", +MASS * muGCos, -1);
      }
    }
  } else if (v0 > vBelt + EPS) {
    // Friction points DOWNWARD along belt (-mu*m*g*cos)
    const a1 = -(muGCos + gSin);
    const tEq = (vBelt - v0) / a1; // positive since both numerator & denominator < 0
    const sEq = v0 * tEq + 0.5 * a1 * tEq * tEq;
    if (sEq >= length - EPS) {
      const dtExit = solvePositiveRoot(a1, v0, -length) ?? tEq;
      pushSeg(dtExit, a1, "decel-slip", -MASS * muGCos, +1);
    } else {
      pushSeg(tEq, a1, "decel-slip", -MASS * muGCos, +1);
      vCur = vBelt;
      reachedCommon = true;
      commonTime = tCur;
      commonPos = sCur;
      if (canLockAtCommon) {
        const rem = Math.max(0, length - sCur);
        if (rem > EPS) {
          pushSeg(rem / vBelt, 0, "common", MASS * gSin, 0);
        }
      } else {
        // Steep slope: cannot lock at vBelt! Friction flips upward, block still decelerates with a2 < 0
        const a2 = muGCos - gSin; // negative
        const rem = Math.max(0, length - sCur);
        const sStopExtra = (vCur * vCur) / (2 * Math.abs(a2));
        if (sStopExtra >= rem) {
          const dtExit = solvePositiveRoot(a2, vCur, -rem) ?? 0;
          pushSeg(dtExit, a2, "decel-slip", +MASS * muGCos, -1);
        } else {
          const dtStop = vCur / Math.abs(a2);
          pushSeg(dtStop, a2, "decel-slip", +MASS * muGCos, -1);
          const dtBack = Math.sqrt(Math.max(0, (2 * sCur) / Math.abs(a2)));
          pushSeg(dtBack, a2, "reverse-slip", +MASS * muGCos, -1);
        }
      }
    }
  } else {
    // Starts at common speed
    reachedCommon = true;
    commonTime = 0;
    commonPos = 0;
    if (canLockAtCommon) {
      pushSeg(length / vBelt, 0, "common", MASS * gSin, 0);
    } else {
      const a2 = muGCos - gSin;
      const sStop = (v0 * v0) / (2 * Math.abs(a2));
      if (sStop >= length) {
        const dtExit = solvePositiveRoot(a2, v0, -length) ?? 0;
        pushSeg(dtExit, a2, "decel-slip", +MASS * muGCos, -1);
      } else {
        const dtStop = v0 / Math.abs(a2);
        pushSeg(dtStop, a2, "decel-slip", +MASS * muGCos, -1);
        const dtBack = Math.sqrt(Math.max(0, (2 * sStop) / Math.abs(a2)));
        pushSeg(dtBack, a2, "reverse-slip", +MASS * muGCos, -1);
      }
    }
  }

  const totalTime = Math.max(0.2, tCur);

  const stateAt = (rawTime: number): ConveyorState => {
    const t = clampNumber(rawTime, 0, totalTime);
    let relPath = 0;
    let deltaMin = 0;
    let deltaMax = 0;
    let activeSeg = segments[0];

    for (const seg of segments) {
      const dtSeg = Math.max(0, Math.min(t, seg.tEnd) - seg.tStart);
      if (t >= seg.tStart) {
        activeSeg = seg;
      }
      if (dtSeg <= 0) break;

      const sEndLocal = seg.sStart + seg.vStart * dtSeg + 0.5 * seg.acc * dtSeg * dtSeg;
      const tEndLocal = seg.tStart + dtSeg;
      const deltaStart = seg.sStart - vBelt * seg.tStart;
      const deltaEnd = sEndLocal - vBelt * tEndLocal;
      deltaMin = Math.min(deltaMin, deltaStart, deltaEnd);
      deltaMax = Math.max(deltaMax, deltaStart, deltaEnd);

      // Inside each segment, (v - vBelt) does not change sign
      const segRelDisp = Math.abs((sEndLocal - seg.sStart) - vBelt * dtSeg);
      relPath += segRelDisp;
    }

    if (!activeSeg) {
      return {
        t,
        s: 0,
        v: v0,
        vBelt,
        acc: 0,
        friction: 0,
        phase: "hold",
        sBelt: vBelt * t,
        deltaX: -vBelt * t,
        relPath: vBelt * t,
        scratchLength: vBelt * t,
        scratchMin: -vBelt * t,
        scratchMax: 0,
        heatQ: MASS * muGCos * vBelt * t,
        reachedCommon: false,
        exited: false,
        commonTime,
        commonPos
      };
    }

    const dt = clampNumber(t - activeSeg.tStart, 0, activeSeg.tEnd - activeSeg.tStart);
    const s = clampNumber(activeSeg.sStart + activeSeg.vStart * dt + 0.5 * activeSeg.acc * dt * dt, 0, length);
    const v = activeSeg.vStart + activeSeg.acc * dt;
    const sBelt = vBelt * t;
    const deltaX = s - sBelt;
    deltaMin = Math.min(deltaMin, deltaX);
    deltaMax = Math.max(deltaMax, deltaX);
    const scratchLength = Math.max(0, deltaMax - deltaMin);
    const heatQ = MASS * muGCos * relPath;

    return {
      t,
      s,
      v,
      vBelt,
      acc: activeSeg.acc,
      friction: activeSeg.friction,
      phase: activeSeg.phase,
      sBelt,
      deltaX,
      relPath,
      scratchLength,
      scratchMin: deltaMin,
      scratchMax: deltaMax,
      heatQ,
      reachedCommon: reachedCommon && commonTime !== null && t >= commonTime - 1e-4,
      exited: t >= totalTime - 1e-4,
      commonTime,
      commonPos
    };
  };

  const endState = stateAt(totalTime);
  const landmarks: PhysicsLandmark[] = [
    { id: "start", label: "初始上带", time: 0, description: `物块以 v₀ = ${v0.toFixed(1)} m/s 进入传送带` }
  ];
  if (reachedCommon && commonTime !== null && commonTime > 0.02 && commonTime < totalTime - 0.02) {
    landmarks.push({
      id: "common",
      label: "共速突变点",
      time: commonTime,
      description: canLockAtCommon
        ? `t = ${commonTime.toFixed(2)} s 时物带共速，摩擦力突变为静摩擦`
        : `t = ${commonTime.toFixed(2)} s 时物带共速，因 μ < tanθ 摩擦力反向但继续减速`
    });
  } else {
    landmarks.push({
      id: "mid",
      label: "滑动中段",
      time: totalTime * 0.5,
      description: "观察相对滑动、划痕累积与摩擦生热"
    });
  }
  landmarks.push({
    id: "end",
    label: endState.s >= length - 0.05 ? "离带瞬间" : "末态边界",
    time: totalTime,
    description: `全程相对路程 ${endState.relPath.toFixed(2)} m，摩擦生热 Q = ${endState.heatQ.toFixed(1)} J`
  });

  const phaseAt = (t: number) => {
    const st = stateAt(t);
    if (st.phase === "common") {
      return {
        phaseLabel: "共速匀速阶段",
        tone: "success" as const,
        formula: thetaDeg > 0 ? "v物 = v带，f静 = mg sinθ" : "v物 = v带，f = 0",
        note: "共速后无相对滑动，划痕长度与摩擦生热 Q 不再增加。"
      };
    }
    if (st.phase === "accel-slip") {
      return {
        phaseLabel: "相对滑动 · 加速追赶",
        tone: "primary" as const,
        formula: thetaDeg > 0 ? "a = μg cosθ − g sinθ" : "a = μg",
        note: "物块速度小于带速，滑动摩擦力沿传送带向上做正功。"
      };
    }
    if (st.phase === "decel-slip") {
      return {
        phaseLabel: st.friction < 0 ? "相对滑动 · 高速减速" : "共速后继续减速",
        tone: "warn" as const,
        formula: st.friction < 0 ? "a = −(μg cosθ + g sinθ)" : "μ < tanθ，a = μg cosθ − g sinθ < 0",
        note: st.friction < 0 ? "物块初速高于带速，滑动摩擦力沿斜面向下阻碍运动。" : "倾角偏大且 μ < tanθ，共速瞬间摩擦力反向向上但仍无法锁住物块。"
      };
    }
    if (st.phase === "reverse-slip") {
      return {
        phaseLabel: "减速折返下滑",
        tone: "danger" as const,
        formula: "μ < tanθ，物块向下回滑",
        note: "动摩擦力不足以平衡重力分力，物块速度过零后沿传送带向下滑出。"
      };
    }
    return {
      phaseLabel: "底端打滑滞留",
      tone: "danger" as const,
      formula: "μg cosθ ≤ g sinθ",
      note: "摩擦因数过小，传送带无法将静止物块带上斜面，持续打滑生热。"
    };
  };

  const readoutsAt = (t: number) => {
    const st = stateAt(t);
    const fLabel = st.phase === "common" ? "静摩擦力" : "滑动摩擦力";
    const fDir = Math.abs(st.friction) < 0.05 ? "无摩擦" : st.friction > 0 ? "沿带向上" : "沿带向下";
    return [
      {
        id: "vBlock",
        label: "物块速度",
        symbol: "v",
        subscript: "物",
        value: st.v.toFixed(2),
        unit: "m/s",
        detail: `加速度 a = ${st.acc >= 0 ? "+" : ""}${st.acc.toFixed(2)} m/s²`,
        tone: st.phase === "common" ? "success" as const : "primary" as const,
        highlight: st.phase !== "common"
      },
      {
        id: "vBelt",
        label: "传送带速度",
        symbol: "v",
        subscript: "带",
        value: st.vBelt.toFixed(2),
        unit: "m/s",
        detail: reachedCommon && commonTime !== null
          ? (st.reachedCommon ? `已于 ${commonTime.toFixed(2)} s 共速` : `将于 ${commonTime.toFixed(2)} s 共速`)
          : "本组参数未共速",
        tone: "default" as const
      },
      {
        id: "deltaX",
        label: "相对路程 / 划痕",
        symbol: "Δx",
        value: st.relPath.toFixed(2),
        unit: "m",
        detail: `皮带划痕 l = ${st.scratchLength.toFixed(2)} m`,
        tone: "warn" as const,
        highlight: st.phase !== "common" && st.relPath > 0.01
      },
      {
        id: "heatQ",
        label: "摩擦生热",
        symbol: "Q",
        value: st.heatQ.toFixed(1),
        unit: "J",
        detail: `Q = f·s相对（m = ${MASS.toFixed(0)} kg）`,
        tone: "danger" as const
      },
      {
        id: "friction",
        label: fLabel,
        symbol: "f",
        value: Math.abs(st.friction).toFixed(2),
        unit: "N",
        detail: `${fDir} · 位移 x = ${st.s.toFixed(2)} m`,
        tone: st.phase === "common" ? "success" as const : "default" as const
      }
    ];
  };

  return {
    totalTime,
    landmarks,
    summaryNote: reachedCommon && commonPos !== null
      ? `物块在 x = ${commonPos.toFixed(2)} m 处达到共速，全程划痕 ${endState.scratchLength.toFixed(2)} m，生热 ${endState.heatQ.toFixed(1)} J。`
      : `物块全程相对传送带滑动，最终划痕 ${endState.scratchLength.toFixed(2)} m，生热 ${endState.heatQ.toFixed(1)} J。`,
    stateAt,
    readoutsAt,
    phaseAt,
    segments,
    reachedCommon,
    commonTime,
    commonPos,
    canLockAtCommon,
    thetaDeg,
    thetaRad,
    vBelt,
    v0,
    mu,
    length,
    finalHeatQ: endState.heatQ,
    finalScratchLength: endState.scratchLength,
    finalRelPath: endState.relPath
  };
}

function renderConveyorBelt(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sim: PhysicsSimulationResult<ConveyorState>,
  _params: Record<string, number>,
  time: number,
  options: PhysicsRenderOptions
): void {
  const cSim = sim as ConveyorSimulation;
  const st = cSim.stateAt(time);
  clearLabCanvas(ctx, w, h, 28);

  const beltPxLen = Math.min(w * 0.56, 490);
  const cosT = Math.cos(cSim.thetaRad);
  const sinT = Math.sin(cSim.thetaRad);
  const beltThick = 28;
  const pulleyR = beltThick / 2;

  // Center belt cleanly in the left-to-center region leaving room for v-t inset on top-right
  const spanX = beltPxLen * cosT;
  const spanY = beltPxLen * sinT;
  const startX = clampNumber((w * 0.44) - spanX / 2, 74, w * 0.32);
  const startY = clampNumber(h * 0.64 + spanY / 2, h * 0.46, h - 76);
  const endX = startX + spanX;
  const endY = startY - spanY;

  const pxPerMeter = beltPxLen / cSim.length;

  // Horizontal ground reference line & angle arc when inclined
  drawLine(ctx, startX - 34, startY + pulleyR + 12, Math.min(w - 28, endX + 46), startY + pulleyR + 12, "#94a3b8", 1.6, [5, 5]);
  if (cSim.thetaDeg > 0) {
    const arcR = 56;
    ctx.save();
    ctx.strokeStyle = LAB_PALETTE.primary;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(startX, startY + pulleyR + 12, arcR, -cSim.thetaRad, 0);
    ctx.stroke();
    ctx.restore();
    drawTagPill(ctx, `θ = ${cSim.thetaDeg}°`, startX + arcR + 36, startY + pulleyR + 2, {
      color: LAB_PALETTE.primary,
      fontSize: 12,
      canvasW: w,
      canvasH: h
    });
  }

  // Draw inclined belt frame in rotated local coordinates (origin = lower-left pulley center, +x along belt up, -y upward normal)
  ctx.save();
  ctx.translate(startX, startY);
  ctx.rotate(-cSim.thetaRad);

  // Support legs to ground
  ctx.fillStyle = "#e2e8f0";
  ctx.strokeStyle = "#64748b";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(-pulleyR, -pulleyR, beltPxLen + beltThick, beltThick, pulleyR);
  ctx.fill();
  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Animated belt cleats along top and bottom tracks
  const cleatSpacing = 26;
  const shift = ((st.sBelt * pxPerMeter) % cleatSpacing + cleatSpacing) % cleatSpacing;
  ctx.strokeStyle = "#4f6ef2";
  ctx.lineWidth = 2.2;
  for (let cx = shift; cx <= beltPxLen; cx += cleatSpacing) {
    ctx.beginPath();
    ctx.moveTo(cx, -pulleyR + 3);
    ctx.lineTo(cx + 8, -pulleyR + 3);
    ctx.stroke();
  }
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 1.6;
  for (let cx = beltPxLen - shift; cx >= 0; cx -= cleatSpacing) {
    ctx.beginPath();
    ctx.moveTo(cx, pulleyR - 3);
    ctx.lineTo(cx - 7, pulleyR - 3);
    ctx.stroke();
  }

  // Scratch mark on top surface of belt (moves with belt!)
  if (st.scratchLength > 0.02) {
    const markStart = (st.sBelt + st.scratchMin) * pxPerMeter;
    const markEnd = (st.sBelt + st.scratchMax) * pxPerMeter;
    const visStart = clampNumber(markStart, 0, beltPxLen);
    const visEnd = clampNumber(markEnd, 0, beltPxLen);
    if (visEnd - visStart > 2) {
      ctx.save();
      ctx.strokeStyle = LAB_PALETTE.amberFill;
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(visStart, -pulleyR + 1.5);
      ctx.lineTo(visEnd, -pulleyR + 1.5);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Rotating pulleys at 0 and beltPxLen
  const rotAngle = (st.sBelt * pxPerMeter) / (pulleyR * 0.85);
  for (const px of [0, beltPxLen]) {
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px, 0, pulleyR - 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const rSpoke = pulleyR - 6;
    drawLine(ctx, px - rSpoke * Math.cos(rotAngle), -rSpoke * Math.sin(rotAngle), px + rSpoke * Math.cos(rotAngle), rSpoke * Math.sin(rotAngle), "#64748b", 1.5);
    drawLine(ctx, px + rSpoke * Math.sin(rotAngle), -rSpoke * Math.cos(rotAngle), px - rSpoke * Math.sin(rotAngle), rSpoke * Math.cos(rotAngle), "#64748b", 1.5);
  }

  // Common-speed transition marker on belt
  if (cSim.reachedCommon && cSim.commonPos !== null && cSim.commonPos > 0.05 && cSim.commonPos < cSim.length - 0.05) {
    const cxCommon = cSim.commonPos * pxPerMeter;
    drawLine(ctx, cxCommon, -pulleyR - 36, cxCommon, pulleyR + 18, LAB_PALETTE.success, 1.8, [4, 4]);
    ctx.fillStyle = LAB_PALETTE.success;
    ctx.beginPath();
    ctx.arc(cxCommon, -pulleyR, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Block sitting on top of the belt
  const bx = st.s * pxPerMeter;
  const blockW = 36;
  const blockH = 26;
  const by = -pulleyR - blockH / 2 - 1;
  drawPhysicsBlock(ctx, bx, by, blockW, blockH, {
    fill: st.phase === "common" ? "#0d9488" : "#d97706",
    stroke: st.phase === "common" ? "#115e59" : "#78350f",
    label: "m"
  });

  // Vectors in belt local frame
  if (options.showVectors) {
    if (Math.abs(st.v) > 0.08) {
      const vLen = clampNumber(Math.abs(st.v) * 6.5, 18, 66) * Math.sign(st.v);
      drawArrow(ctx, bx, by - blockH / 2 - 9, bx + vLen, by - blockH / 2 - 9, LAB_PALETTE.primary, 2.4, 8);
    }
    if (Math.abs(st.friction) > 0.08) {
      const fLen = clampNumber(Math.abs(st.friction) * 5.2, 20, 56) * Math.sign(st.friction);
      drawArrow(ctx, bx, -pulleyR - 3, bx + fLen, -pulleyR - 3, st.phase === "common" ? LAB_PALETTE.success : LAB_PALETTE.danger, 2.4, 8);
    }
  }

  // Belt direction velocity arrow underneath the belt
  const midBelt = beltPxLen * 0.5;
  drawArrow(ctx, midBelt - 44, pulleyR + 22, midBelt + 44, pulleyR + 22, LAB_PALETTE.primary, 2.2, 8);

  ctx.restore();

  // Compact crisp v-t graph inset in top-right corner (drawn before moving labels and kept clear of belt)
  const insetW = Math.min(244, w * 0.28);
  const insetH = 144;
  const insetX = w - insetW - 18;
  const insetY = 16;

  // World-space crisp annotations (avoiding both v-t inset and common-speed marker!)
  const blockWorldX = startX + st.s * pxPerMeter * cosT - (pulleyR + 14) * sinT;
  const blockWorldY = startY - st.s * pxPerMeter * sinT - (pulleyR + 14) * cosT;

  const hasCommonMarker = cSim.reachedCommon && cSim.commonPos !== null && cSim.commonPos > 0.05 && cSim.commonPos < cSim.length - 0.05;
  const cxW = hasCommonMarker ? startX + cSim.commonPos! * pxPerMeter * cosT : -999;
  const cyW = hasCommonMarker ? startY - cSim.commonPos! * pxPerMeter * sinT : -999;

  if (hasCommonMarker) {
    // Keep common-speed label well above the block velocity pill and strictly left of the v-t inset
    const commonPillX = Math.min(cxW, insetX - 78);
    const commonPillY = Math.max(24, cyW - 96);
    drawTagPill(ctx, `共速点 x = ${cSim.commonPos!.toFixed(2)} m`, commonPillX, commonPillY, {
      color: LAB_PALETTE.success,
      border: "rgba(8,123,88,0.34)",
      bg: "rgba(236,253,245,0.95)",
      fontSize: 12,
      canvasW: w,
      canvasH: h
    });
  }

  if (options.showVectors) {
    // Place v_物 safely left of v-t inset when block rises near top-right on steep inclines
    const nearInset = blockWorldX > insetX - 96 && blockWorldY - 40 < insetY + insetH + 22;
    const nearCommon = hasCommonMarker && Math.abs(blockWorldX - cxW) < 110;
    const vPillX = nearInset ? Math.min(blockWorldX - 24, insetX - 18) : (nearCommon ? blockWorldX - 28 : blockWorldX);
    const vPillY = nearInset ? blockWorldY - 26 : blockWorldY - 40;
    drawPhysicsLabelPill(
      ctx,
      { base: "v", sub: "物", suffix: ` = ${st.v.toFixed(2)} m/s` },
      vPillX,
      vPillY,
      {
        align: nearInset ? "right" : "center",
        color: LAB_PALETTE.primary,
        border: "rgba(59,91,219,0.28)",
        canvasW: nearInset ? insetX - 6 : w,
        canvasH: h
      }
    );
    if (Math.abs(st.friction) > 0.08) {
      // Avoid colliding with the θ angle badge near the bottom pulley on inclined belts
      const nearInclineBase = cSim.thetaDeg > 0 && st.s < 1.8;
      const fPillX = nearInclineBase
        ? clampNumber(blockWorldX + 68, 56, insetX - 22)
        : clampNumber(blockWorldX + (st.friction > 0 ? 44 : -44), 56, insetX - 22);
      const fPillY = nearInclineBase ? blockWorldY - 10 : blockWorldY + 38;
      drawPhysicsLabelPill(
        ctx,
        {
          base: "f",
          sub: st.phase === "common" ? "静" : "滑",
          suffix: ` = ${Math.abs(st.friction).toFixed(1)} N`
        },
        fPillX,
        fPillY,
        {
          color: st.phase === "common" ? LAB_PALETTE.success : LAB_PALETTE.danger,
          border: st.phase === "common" ? "rgba(8,123,88,0.28)" : "rgba(179,54,67,0.28)",
          canvasW: w,
          canvasH: h
        }
      );
    }
  }

  // Belt speed & length label below midpoint
  const midX = (startX + endX) / 2 + 12 * sinT;
  const midY = (startY + endY) / 2 + pulleyR + 48;
  drawPhysicsLabelPill(
    ctx,
    { base: "v", sub: "带", suffix: ` = ${cSim.vBelt.toFixed(1)} m/s  ·  L = ${cSim.length.toFixed(1)} m` },
    midX,
    midY,
    { color: LAB_PALETTE.body, canvasW: w, canvasH: h }
  );

  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(insetX, insetY, insetW, insetH, 8);
  ctx.fill();
  ctx.stroke();

  const gx = insetX + 34;
  const gy = insetY + 24;
  const gw = insetW - 48;
  const gh = insetH - 50;

  // Title
  ctx.fillStyle = LAB_PALETTE.ink;
  ctx.font = `700 11.5px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("v–t 图像（阴影面积 = 相对位移 Δx）", insetX + 10, insetY + 13);

  // Axes
  let vMinPlot = 0;
  let vMaxPlot = Math.max(cSim.vBelt, cSim.v0, 4) * 1.18;
  const sampleCount = 60;
  const pts: Array<{ t: number; v: number }> = [];
  for (let i = 0; i <= sampleCount; i += 1) {
    const ti = (cSim.totalTime * i) / sampleCount;
    const vi = cSim.stateAt(ti).v;
    vMinPlot = Math.min(vMinPlot, vi * 1.15);
    vMaxPlot = Math.max(vMaxPlot, vi * 1.15);
    pts.push({ t: ti, v: vi });
  }
  const vRange = Math.max(1, vMaxPlot - vMinPlot);
  const toGX = (ti: number) => gx + (ti / cSim.totalTime) * gw;
  const toGY = (vi: number) => gy + gh - ((vi - vMinPlot) / vRange) * gh;

  const yZero = toGY(0);
  drawLine(ctx, gx, gy, gx, gy + gh, "#94a3b8", 1.3);
  drawLine(ctx, gx, yZero, gx + gw, yZero, "#94a3b8", 1.3);

  // Shaded relative displacement area up to current time
  const yBeltLine = toGY(cSim.vBelt);
  ctx.fillStyle = "rgba(183, 121, 31, 0.22)";
  ctx.beginPath();
  ctx.moveTo(toGX(0), yBeltLine);
  for (const pt of pts) {
    if (pt.t <= st.t) ctx.lineTo(toGX(pt.t), toGY(pt.v));
  }
  ctx.lineTo(toGX(st.t), toGY(st.v));
  ctx.lineTo(toGX(st.t), yBeltLine);
  ctx.closePath();
  ctx.fill();

  // vBelt dashed line
  drawLine(ctx, gx, yBeltLine, gx + gw, yBeltLine, LAB_PALETTE.success, 1.8, [4, 3]);

  // Full v(t) curve
  ctx.strokeStyle = LAB_PALETTE.primary;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  pts.forEach((pt, idx) => {
    const px = toGX(pt.t);
    const py = toGY(pt.v);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Current time cursor
  const curX = toGX(st.t);
  drawLine(ctx, curX, gy, curX, gy + gh, LAB_PALETTE.danger, 1.4, [3, 2]);
  ctx.fillStyle = LAB_PALETTE.danger;
  ctx.beginPath();
  ctx.arc(curX, toGY(st.v), 4, 0, Math.PI * 2);
  ctx.fill();

  // Axis ticks
  ctx.fillStyle = LAB_PALETTE.muted;
  ctx.font = `600 10.5px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "right";
  ctx.fillText(cSim.vBelt.toFixed(0), gx - 5, yBeltLine + 1);
  ctx.fillText("0", gx - 5, yZero + 1);
  ctx.textAlign = "right";
  ctx.fillText(`t = ${st.t.toFixed(2)} s`, gx + gw, gy + gh + 16);
  ctx.textAlign = "left";
  ctx.fillStyle = LAB_PALETTE.amber;
  ctx.fillText(`划痕 ${st.scratchLength.toFixed(2)} m`, gx, gy + gh + 16);
  ctx.restore();

  // Suppress unused warning for reduceMotion (rendering is pure state-driven for static keyframes too)
  void options.reduceMotion;
}

export const conveyorBeltTemplate: PhysicsDiagramTemplate<ConveyorState> = {
  id: "conveyor-belt",
  name: "传送带动力学",
  shortName: "传送带动力学",
  category: "牛顿动力学 · 相对滑动与生热",
  subtitle: "支持水平与倾斜传送带，实时追踪物块/皮带速度、相对划痕长度、共速突变点与摩擦生热 Q。",
  keywords: ["传送带", "皮带", "共速", "划痕", "动摩擦因数", "相对滑动", "摩擦生热", "斜传送带"],
  formulaChips: [
    { label: "加速度", text: "a = μg cosθ ± g sinθ" },
    { label: "相对划痕", text: "Δx = |x物 − x带|" },
    { label: "摩擦生热", text: "Q = μmg cosθ · s相对" }
  ],
  params: CONVEYOR_PARAMS,
  presets: [
    {
      id: "horiz-common",
      label: "水平先加速后共速",
      description: "静止释放在水平传送带左端，中途达到共速后匀速",
      values: { theta: 0, vBelt: 6.0, v0: 0.0, mu: 0.40, L: 10.0 },
      focusTimeRatio: 0.48
    },
    {
      id: "horiz-fast-entry",
      label: "高速入带先减后共",
      description: "v₀ > v带，摩擦力反向阻碍至共速",
      values: { theta: 0, vBelt: 4.0, v0: 9.0, mu: 0.45, L: 12.0 },
      focusTimeRatio: 0.36
    },
    {
      id: "incline-up",
      label: "倾斜传送带上滑",
      description: "θ = 18° 倾斜传送带，直观对比静摩擦突变",
      values: { theta: 18, vBelt: 5.5, v0: 0.0, mu: 0.60, L: 10.0 },
      focusTimeRatio: 0.55
    }
  ],
  defaultFocusRatio: 0.48,
  solve: solveConveyorBelt,
  render: renderConveyorBelt
};
