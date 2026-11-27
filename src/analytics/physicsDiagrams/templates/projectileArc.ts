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

const GRAVITY = 10; // m/s^2

export interface ProjectileArcState {
  t: number;
  phase: "projectile" | "arc";
  /** World coordinates: origin at launch point A(0, 0), +x right, +y downward */
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  /** Velocity deflection angle below horizontal (deg) in flight, or radius angle from vertical (deg) on arc */
  angleDeg: number;
  /** Displacement angle below horizontal during projectile phase */
  dispAngleDeg: number;
  /** Normal support force F_N (N); 0 during flight */
  normalForce: number;
  /** Centripetal acceleration v^2 / R on arc */
  centripetalAcc: number;
  flightX: number;
  flightY: number;
  reachedBottom: boolean;
}

export interface ProjectileArcSimulation extends PhysicsSimulationResult<ProjectileArcState> {
  v0: number;
  entryAngleDeg: number;
  entryAngleRad: number;
  radius: number;
  mass: number;
  flightTime: number;
  flightRangeX: number;
  flightDropY: number;
  entrySpeed: number;
  bottomTime: number;
  bottomSpeed: number;
  bottomNormalForce: number;
  centerX: number;
  centerY: number;
  entryX: number;
  entryY: number;
  bottomX: number;
  bottomY: number;
}

const PROJECTILE_ARC_PARAMS: PhysicsParamSpec[] = [
  { key: "v0", label: "平抛初速度", symbol: "v", subscript: "0", unit: "m/s", min: 2.0, max: 10.0, step: 0.5, defaultValue: 4.5, decimals: 1 },
  { key: "entryAngle", label: "切入圆弧倾角", symbol: "θ", subscript: "0", unit: "°", min: 25, max: 65, step: 1, defaultValue: 45, decimals: 0 },
  { key: "R", label: "圆弧轨道半径", symbol: "R", unit: "m", min: 1.5, max: 6.0, step: 0.5, defaultValue: 3.0, decimals: 1 },
  { key: "mass", label: "小球质量", symbol: "m", unit: "kg", min: 0.5, max: 4.0, step: 0.5, defaultValue: 1.0, decimals: 1 }
];

export function solveProjectileArc(rawParams: Record<string, number>): ProjectileArcSimulation {
  const p = sanitizeParams(PROJECTILE_ARC_PARAMS, rawParams);
  const v0 = p.v0!;
  const entryAngleDeg = p.entryAngle!;
  const entryAngleRad = (entryAngleDeg * Math.PI) / 180;
  const radius = p.R!;
  const mass = p.mass!;

  // Stage 1: Horizontal projectile launching from A(0,0), entering smooth arc tangentially at B
  // Tangent angle at B equals theta_0 => vy_B = v0 * tan(theta_0)
  const vyB = v0 * Math.tan(entryAngleRad);
  const flightTime = vyB / GRAVITY;
  const flightRangeX = v0 * flightTime;
  const flightDropY = 0.5 * GRAVITY * flightTime * flightTime;
  const entrySpeed = v0 / Math.cos(entryAngleRad);

  // Arc center O: B is at angle -theta_0 from downward vertical =>
  // x_B = x_O - R sin(theta_0), y_B = y_O + R cos(theta_0)
  const entryX = flightRangeX;
  const entryY = flightDropY;
  const centerX = entryX + radius * Math.sin(entryAngleRad);
  const centerY = entryY - radius * Math.cos(entryAngleRad);
  const bottomX = centerX;
  const bottomY = centerY + radius;

  // Stage 2: Exact RK4 integration along smooth circular arc from phi = -theta_0 through 0 (bottom D) to +theta_0 (E)
  // Equation: d^2(phi)/dt^2 = -(g / R) * sin(phi)
  const dtStep = 0.002;
  const arcTimes: number[] = [0];
  const arcPhis: number[] = [-entryAngleRad];
  const arcOmegas: number[] = [entrySpeed / radius];

  let phi = -entryAngleRad;
  let omega = entrySpeed / radius;
  let tArc = 0;
  let bottomArcTime = 0;
  let crossedBottom = false;

  const maxSteps = 20000;
  for (let step = 0; step < maxSteps && phi < entryAngleRad; step += 1) {
    const acc = (ang: number) => -(GRAVITY / radius) * Math.sin(ang);
    const k1p = omega;
    const k1w = acc(phi);
    const k2p = omega + 0.5 * dtStep * k1w;
    const k2w = acc(phi + 0.5 * dtStep * k1p);
    const k3p = omega + 0.5 * dtStep * k2w;
    const k3w = acc(phi + 0.5 * dtStep * k2p);
    const k4p = omega + dtStep * k3w;
    const k4w = acc(phi + dtStep * k3p);

    const prevPhi = phi;
    phi += (dtStep / 6) * (k1p + 2 * k2p + 2 * k3p + k4p);
    omega += (dtStep / 6) * (k1w + 2 * k2w + 2 * k3w + k4w);
    tArc += dtStep;

    if (!crossedBottom && prevPhi <= 0 && phi >= 0) {
      const ratio = Math.abs(phi - prevPhi) > 1e-9 ? -prevPhi / (phi - prevPhi) : 0;
      bottomArcTime = (tArc - dtStep) + ratio * dtStep;
      crossedBottom = true;
    }

    if (phi >= entryAngleRad) {
      const overshoot = phi - entryAngleRad;
      const span = phi - prevPhi;
      const frac = span > 1e-9 ? clampNumber(1 - overshoot / span, 0, 1) : 1;
      tArc = (tArc - dtStep) + frac * dtStep;
      phi = entryAngleRad;
      omega = entrySpeed / radius;
    }
    arcTimes.push(tArc);
    arcPhis.push(phi);
    arcOmegas.push(omega);
  }

  const arcDuration = Math.max(0.05, tArc);
  const bottomTime = flightTime + bottomArcTime;
  const totalTime = flightTime + arcDuration;

  // Analytic lowest-point speed & support force from energy conservation
  const bottomSpeed = Math.sqrt(entrySpeed * entrySpeed + 2 * GRAVITY * radius * (1 - Math.cos(entryAngleRad)));
  const bottomNormalForce = mass * GRAVITY + (mass * bottomSpeed * bottomSpeed) / radius;

  const sampleArc = (tau: number): { phi: number; speed: number } => {
    const tClamped = clampNumber(tau, 0, arcDuration);
    // Binary search in arcTimes
    let lo = 0;
    let hi = arcTimes.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (arcTimes[mid]! <= tClamped) lo = mid;
      else hi = mid;
    }
    const t0 = arcTimes[lo]!;
    const t1 = arcTimes[hi]!;
    const frac = t1 > t0 ? (tClamped - t0) / (t1 - t0) : 0;
    const phiInterp = arcPhis[lo]! * (1 - frac) + arcPhis[hi]! * frac;
    // Exact energy conservation for instantaneous speed (zero numerical drift!)
    const speedSq = Math.max(0, entrySpeed * entrySpeed + 2 * GRAVITY * radius * (Math.cos(phiInterp) - Math.cos(entryAngleRad)));
    return { phi: phiInterp, speed: Math.sqrt(speedSq) };
  };

  const stateAt = (rawTime: number): ProjectileArcState => {
    const t = clampNumber(rawTime, 0, totalTime);
    if (t <= flightTime) {
      const x = v0 * t;
      const y = 0.5 * GRAVITY * t * t;
      const vy = GRAVITY * t;
      const speed = Math.hypot(v0, vy);
      const velAngleDeg = (Math.atan2(vy, v0) * 180) / Math.PI;
      const dispAngleDeg = x > 1e-6 ? (Math.atan2(y, x) * 180) / Math.PI : 0;
      return {
        t,
        phase: "projectile",
        x,
        y,
        vx: v0,
        vy,
        speed,
        angleDeg: velAngleDeg,
        dispAngleDeg,
        normalForce: 0,
        centripetalAcc: 0,
        flightX: x,
        flightY: y,
        reachedBottom: false
      };
    }

    const { phi: curPhi, speed } = sampleArc(t - flightTime);
    const x = centerX + radius * Math.sin(curPhi);
    const y = centerY + radius * Math.cos(curPhi);
    // Tangent along increasing phi: dx/dphi = R cos(phi), dy/dphi = -R sin(phi)
    const vx = speed * Math.cos(curPhi);
    const vy = -speed * Math.sin(curPhi);
    const normalForce = mass * GRAVITY * Math.cos(curPhi) + (mass * speed * speed) / radius;
    const centripetalAcc = (speed * speed) / radius;
    return {
      t,
      phase: "arc",
      x,
      y,
      vx,
      vy,
      speed,
      angleDeg: (Math.abs(curPhi) * 180) / Math.PI,
      dispAngleDeg: (Math.atan2(flightDropY, Math.max(1e-6, flightRangeX)) * 180) / Math.PI,
      normalForce,
      centripetalAcc,
      flightX: flightRangeX,
      flightY: flightDropY,
      reachedBottom: t >= bottomTime - 1e-3
    };
  };

  const landmarks: PhysicsLandmark[] = [
    { id: "launch", label: "A 水平抛出", time: 0, description: `以 v₀ = ${v0.toFixed(1)} m/s 水平抛出` },
    { id: "entry", label: "B 切入圆弧", time: flightTime, description: `速度偏角 θ₀ = ${entryAngleDeg}°，无撞击切入轨道` },
    { id: "bottom", label: "D 圆弧最低点", time: bottomTime, description: `速率峰值 vD = ${bottomSpeed.toFixed(2)} m/s，支持力峰值 ${bottomNormalForce.toFixed(1)} N` },
    { id: "exit", label: "E 右端对称点", time: totalTime, description: "机械能守恒，回到与 B 等高位置" }
  ];

  const phaseAt = (t: number) => {
    const st = stateAt(t);
    if (st.phase === "projectile") {
      return {
        phaseLabel: "平抛运动阶段（A → B）",
        tone: "primary" as const,
        formula: "x = v₀t，y = ½gt²，tanθ = 2tanα",
        note: `水平分速恒为 ${v0.toFixed(1)} m/s，切入圆弧时速度与水平夹角恰好等于圆心角 θ₀ = ${entryAngleDeg}°。`
      };
    }
    const nearBottom = Math.abs(st.t - bottomTime) < 0.08;
    return {
      phaseLabel: nearBottom ? "最低点 D · 支持力峰值" : "光滑圆弧轨道滑行（B → D → E）",
      tone: nearBottom ? "warn" as const : "success" as const,
      formula: "FN − mg cosθ = mv²/R",
      note: nearBottom
        ? `小球通过最低点 D，速率达最大 ${bottomSpeed.toFixed(2)} m/s，轨道支持力达峰值 ${bottomNormalForce.toFixed(1)} N。`
        : "支持力不做功，机械能守恒，向心力由支持力与重力法向分量共同提供。"
    };
  };

  const readoutsAt = (t: number) => {
    const st = stateAt(t);
    return [
      {
        id: "speed",
        label: "瞬时速率",
        symbol: "v",
        value: st.speed.toFixed(2),
        unit: "m/s",
        detail: `vₓ = ${st.vx.toFixed(2)} · vᵧ = ${Math.abs(st.vy).toFixed(2)} m/s`,
        tone: "primary" as const,
        highlight: true
      },
      {
        id: "normalForce",
        label: "轨道支持力",
        symbol: "F",
        subscript: "N",
        value: st.normalForce.toFixed(1),
        unit: "N",
        detail: st.phase === "projectile"
          ? `未入轨 · 最低点峰值 ${bottomNormalForce.toFixed(1)} N`
          : `最低点峰值 ${bottomNormalForce.toFixed(1)} N`,
        tone: st.phase === "arc" ? "danger" as const : "default" as const,
        highlight: st.phase === "arc"
      },
      {
        id: "angle",
        label: st.phase === "projectile" ? "速度偏角" : "圆心夹角",
        symbol: "θ",
        value: st.angleDeg.toFixed(1),
        unit: "°",
        detail: st.phase === "projectile"
          ? `位移偏角 α = ${st.dispAngleDeg.toFixed(1)}°`
          : `切入角 θ₀ = ${entryAngleDeg}°`,
        tone: "warn" as const
      },
      {
        id: "flightGeom",
        label: "平抛落差 / 射程",
        symbol: "h",
        value: st.flightY.toFixed(2),
        unit: "m",
        detail: `水平位移 x = ${st.flightX.toFixed(2)} m`,
        tone: "default" as const
      },
      {
        id: "bottomPred",
        label: "最低点速度",
        symbol: "v",
        subscript: "D",
        value: bottomSpeed.toFixed(2),
        unit: "m/s",
        detail: `向心加速度 ${((bottomSpeed * bottomSpeed) / radius).toFixed(1)} m/s²`,
        tone: "success" as const
      }
    ];
  };

  return {
    totalTime,
    landmarks,
    summaryNote: `平抛水平射程 ${flightRangeX.toFixed(2)} m、下落 ${flightDropY.toFixed(2)} m 后以 ${entryAngleDeg}° 切入圆弧，最低点速度 ${bottomSpeed.toFixed(2)} m/s、支持力 ${bottomNormalForce.toFixed(1)} N。`,
    stateAt,
    readoutsAt,
    phaseAt,
    v0,
    entryAngleDeg,
    entryAngleRad,
    radius,
    mass,
    flightTime,
    flightRangeX,
    flightDropY,
    entrySpeed,
    bottomTime,
    bottomSpeed,
    bottomNormalForce,
    centerX,
    centerY,
    entryX,
    entryY,
    bottomX,
    bottomY
  };
}

function renderProjectileArc(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sim: PhysicsSimulationResult<ProjectileArcState>,
  _params: Record<string, number>,
  time: number,
  options: PhysicsRenderOptions
): void {
  const pSim = sim as ProjectileArcSimulation;
  const st = pSim.stateAt(time);
  clearLabCanvas(ctx, w, h, 28);

  // Compute tight bounding box of the entire apparatus so extreme params never overflow canvas!
  const rightX = pSim.centerX + pSim.radius * Math.sin(pSim.entryAngleRad);
  const minWorldX = -0.3;
  const maxWorldX = rightX + 0.5;
  const minWorldY = Math.min(0, pSim.centerY) - 0.4;
  const maxWorldY = pSim.bottomY + 0.55;

  const padL = 72;
  const padR = 72;
  const padT = 56;
  const padB = 54;
  const availW = Math.max(120, w - padL - padR);
  const availH = Math.max(120, h - padT - padB);

  const scale = Math.min(availW / Math.max(1, maxWorldX - minWorldX), availH / Math.max(1, maxWorldY - minWorldY));
  const contentW = (maxWorldX - minWorldX) * scale;
  const contentH = (maxWorldY - minWorldY) * scale;
  const offsetX = padL + (availW - contentW) / 2 - minWorldX * scale;
  const offsetY = padT + (availH - contentH) / 2 - minWorldY * scale;

  const toX = (wx: number) => offsetX + wx * scale;
  const toY = (wy: number) => offsetY + wy * scale;

  const ax = toX(0);
  const ay = toY(0);
  const bx = toX(pSim.entryX);
  const by = toY(pSim.entryY);
  const ox = toX(pSim.centerX);
  const oy = toY(pSim.centerY);
  const dx = toX(pSim.bottomX);
  const dy = toY(pSim.bottomY);
  const rPx = pSim.radius * scale;

  // Launch platform at A
  ctx.fillStyle = "#e2e8f0";
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(Math.max(12, ax - 54), ay + 6, Math.min(54, ax - 12), 14, 3);
  ctx.fill();
  ctx.stroke();

  // Reference lines: horizontal from A, vertical drop at B, vertical OD, radius OB
  drawLine(ctx, ax, ay, bx, ay, "#94a3b8", 1.4, [5, 4]);
  drawLine(ctx, bx, ay, bx, by, "#94a3b8", 1.4, [5, 4]);
  drawLine(ctx, ox, oy, dx, dy, "#94a3b8", 1.5, [5, 4]);
  drawLine(ctx, ox, oy, bx, by, "#94a3b8", 1.5, [5, 4]);

  // Circular arc track (thick refined groove from -theta_0 to +theta_0 around downward vertical pi/2)
  const startAng = Math.PI / 2 - pSim.entryAngleRad;
  const endAng = Math.PI / 2 + pSim.entryAngleRad;
  ctx.save();
  ctx.strokeStyle = "rgba(15, 23, 42, 0.12)";
  ctx.lineWidth = 10;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(ox, oy, rPx, startAng, endAng);
  ctx.stroke();

  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(ox, oy, rPx, startAng, endAng);
  ctx.stroke();
  ctx.restore();

  // Angle arc for theta_0 at center O
  const angleArcR = Math.min(38, rPx * 0.35);
  if (angleArcR > 12) {
    ctx.save();
    ctx.strokeStyle = LAB_PALETTE.amber;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(ox, oy, angleArcR, Math.PI / 2, Math.PI / 2 + pSim.entryAngleRad);
    ctx.stroke();
    ctx.restore();
    drawTagPill(ctx, `θ₀ = ${pSim.entryAngleDeg}°`, ox - angleArcR * 0.9 - 14, oy + angleArcR + 8, {
      color: LAB_PALETTE.amber,
      bg: "rgba(255,251,235,0.92)",
      border: "rgba(183,121,31,0.3)",
      fontSize: 11.5,
      canvasW: w,
      canvasH: h
    });
  }

  // Full ghost parabola A -> B
  ctx.save();
  ctx.strokeStyle = "rgba(59, 91, 219, 0.32)";
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  const nPara = 36;
  for (let i = 0; i <= nPara; i += 1) {
    const ti = (pSim.flightTime * i) / nPara;
    const px = toX(pSim.v0 * ti);
    const py = toY(0.5 * GRAVITY * ti * ti);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // Active traveled trajectory
  ctx.save();
  ctx.strokeStyle = LAB_PALETTE.primary;
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  const activeFlightT = Math.min(st.t, pSim.flightTime);
  for (let i = 0; i <= 36; i += 1) {
    const ti = (activeFlightT * i) / 36;
    const px = toX(pSim.v0 * ti);
    const py = toY(0.5 * GRAVITY * ti * ti);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // Key landmark dots O, A, B, D
  for (const [lx, ly, lbl, dxLbl, dyLbl] of [
    [ox, oy, "O", 0, -18],
    [ax, ay, "A", -18, -14],
    [bx, by, "B", -24, 6],
    [dx, dy, "D（最低点）", 0, 32]
  ] as const) {
    ctx.fillStyle = lbl === "O" ? LAB_PALETTE.rail : LAB_PALETTE.ink;
    ctx.beginPath();
    ctx.arc(lx, ly, lbl === "O" ? 4 : 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = LAB_PALETTE.ink;
    ctx.font = `700 12.5px ${CANVAS_FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(lbl, clampNumber(lx + dxLbl, 34, w - 34), clampNumber(ly + dyLbl, 16, h - 14));
  }

  // Live ball position
  const ballX = toX(st.x);
  const ballY = toY(st.y);

  // Instantaneous radius line OP when on arc
  if (st.phase === "arc") {
    drawLine(ctx, ox, oy, ballX, ballY, LAB_PALETTE.success, 1.8, [4, 3]);
  }

  // Vectors on ball
  if (options.showVectors) {
    const vScale = clampNumber(46 / Math.max(4, pSim.bottomSpeed), 3.2, 7.5);
    drawArrow(ctx, ballX, ballY, ballX + st.vx * vScale, ballY + st.vy * vScale, LAB_PALETTE.primary, 2.5, 9);

    if (st.phase === "projectile") {
      drawArrow(ctx, ballX, ballY, ballX + st.vx * vScale, ballY, "rgba(59,91,219,0.55)", 1.6, 6);
      if (st.vy > 0.3) {
        drawArrow(ctx, ballX, ballY, ballX, ballY + st.vy * vScale, LAB_PALETTE.success, 1.8, 7);
      }
      drawPhysicsLabelPill(
        ctx,
        { base: "v", suffix: ` = ${st.speed.toFixed(2)} m/s` },
        ballX + st.vx * vScale + 34,
        ballY + st.vy * vScale - 14,
        { color: LAB_PALETTE.primary, border: "rgba(59,91,219,0.28)", canvasW: w, canvasH: h }
      );
    } else {
      // Normal support force pointing toward O
      const nx = ox - ballX;
      const ny = oy - ballY;
      const nLen = Math.hypot(nx, ny) || 1;
      const fnLen = clampNumber(28 + (st.normalForce / Math.max(10, pSim.bottomNormalForce)) * 42, 26, 72);
      const fnEndX = ballX + (nx / nLen) * fnLen;
      const fnEndY = ballY + (ny / nLen) * fnLen;
      drawArrow(ctx, ballX, ballY, fnEndX, fnEndY, LAB_PALETTE.danger, 2.6, 9);
      drawPhysicsLabelPill(
        ctx,
        { base: "F", sub: "N", suffix: ` = ${st.normalForce.toFixed(1)} N` },
        fnEndX + (nx >= 0 ? 48 : -48),
        fnEndY - 8,
        { color: LAB_PALETTE.danger, border: "rgba(179,54,67,0.3)", canvasW: w, canvasH: h }
      );
      // Gravity arrow downward
      drawArrow(ctx, ballX, ballY, ballX, ballY + 28, "#64748b", 1.9, 7);
      // Place velocity pill above-right of tip so it never covers 'D（最低点）' beneath the arc
      const vTipX = ballX + st.vx * vScale;
      const vTipY = ballY + st.vy * vScale;
      drawPhysicsLabelPill(
        ctx,
        { base: "v", suffix: ` = ${st.speed.toFixed(2)} m/s` },
        vTipX + 14,
        Math.min(vTipY - 14, dy - 16),
        { align: "left", color: LAB_PALETTE.primary, border: "rgba(59,91,219,0.28)", canvasW: w, canvasH: h }
      );
    }
  }

  // Ball body
  ctx.save();
  ctx.fillStyle = "#d97706";
  ctx.strokeStyle = "#78350f";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(ballX, ballY, 8.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.beginPath();
  ctx.arc(ballX - 2.5, ballY - 2.5, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Clean geometry callout pills (top-left & top-right, away from trajectory)
  drawTagPill(
    ctx,
    `平抛 x = ${pSim.flightRangeX.toFixed(2)} m · h = ${pSim.flightDropY.toFixed(2)} m`,
    18,
    22,
    { align: "left", color: LAB_PALETTE.primary, border: "rgba(59,91,219,0.24)", fontSize: 12, canvasW: w, canvasH: h }
  );
  drawTagPill(
    ctx,
    `圆弧 R = ${pSim.radius.toFixed(1)} m · 最低点支持力 ${pSim.bottomNormalForce.toFixed(1)} N`,
    w - 18,
    22,
    { align: "right", color: LAB_PALETTE.danger, border: "rgba(179,54,67,0.24)", fontSize: 12, canvasW: w, canvasH: h }
  );

  void options.reduceMotion;
}

export const projectileArcTemplate: PhysicsDiagramTemplate<ProjectileArcState> = {
  id: "projectile-arc",
  name: "平抛与圆弧轨道综合",
  shortName: "平抛与圆弧",
  category: "曲线运动 · 机械能与向心力",
  subtitle: "小球水平抛出后沿切线无撞击进入光滑圆弧轨道，实时展示几何夹角、速度分解与最低点支持力峰值。",
  keywords: ["平抛", "圆弧", "轨道", "最低点", "支持力", "向心力", "抛体", "切线进入", "机械能守恒"],
  formulaChips: [
    { label: "切入条件", text: "tanθ₀ = gt / v₀" },
    { label: "机械能守恒", text: "½mvD² = ½mvB² + mgR(1−cosθ₀)" },
    { label: "最低点支持力", text: "FN = mg + mvD²/R" }
  ],
  params: PROJECTILE_ARC_PARAMS,
  presets: [
    {
      id: "classic-45",
      label: "经典 45° 切入",
      description: "v₀ = 4.5 m/s，θ₀ = 45° 切入半径 3.0 m 圆弧",
      values: { v0: 4.5, entryAngle: 45, R: 3.0, mass: 1.0 },
      focusTimeRatio: 0.62
    },
    {
      id: "steep-entry",
      label: "高落差 60° 切入",
      description: "大偏角切入，显著抬升最低点支持力",
      values: { v0: 4.0, entryAngle: 60, R: 2.5, mass: 1.5 },
      focusTimeRatio: 0.68
    },
    {
      id: "high-speed",
      label: "高速平抛大半径",
      description: "大初速配大半径圆弧，观察向心加速度变化",
      values: { v0: 7.5, entryAngle: 37, R: 5.0, mass: 1.0 },
      focusTimeRatio: 0.55
    }
  ],
  defaultFocusRatio: 0.62,
  solve: solveProjectileArc,
  render: renderProjectileArc
};
