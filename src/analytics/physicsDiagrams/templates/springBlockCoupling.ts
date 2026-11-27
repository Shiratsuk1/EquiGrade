import {
  CANVAS_FONT_SANS,
  LAB_PALETTE,
  clearLabCanvas,
  drawArrow,
  drawHatchSurface,
  drawLine,
  drawPhysicsBlock,
  drawPhysicsLabelPill,
  drawSpringCoil,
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

export interface SpringBlockState {
  t: number;
  phase: "approach" | "compress" | "restore" | "separated";
  /** 1D coordinates along smooth rail (m): block A center x1, block B center x2 */
  x1: number;
  x2: number;
  v1: number;
  v2: number;
  /** Spring compression x >= 0 (m) */
  compression: number;
  /** Elastic force magnitude k*x (N) */
  springForce: number;
  ek1: number;
  ek2: number;
  ekTotal: number;
  ep: number;
  eTotal: number;
  momentum: number;
  inContact: boolean;
}

export interface SpringBlockSimulation extends PhysicsSimulationResult<SpringBlockState> {
  m1: number;
  m2: number;
  v0: number;
  k: number;
  vCommon: number;
  reducedMass: number;
  omega: number;
  xMax: number;
  epMax: number;
  eTotal: number;
  v1After: number;
  v2After: number;
  tContact: number;
  tCommon: number;
  tSeparate: number;
  restSpringLen: number;
}

const SPRING_BLOCK_PARAMS: PhysicsParamSpec[] = [
  { key: "m1", label: "滑块 A 质量", symbol: "m", subscript: "1", unit: "kg", min: 0.5, max: 6.0, step: 0.5, defaultValue: 2.0, decimals: 1 },
  { key: "m2", label: "滑块 B 质量", symbol: "m", subscript: "2", unit: "kg", min: 0.5, max: 6.0, step: 0.5, defaultValue: 4.0, decimals: 1 },
  { key: "v0", label: "滑块 A 初速度", symbol: "v", subscript: "0", unit: "m/s", min: 2.0, max: 12.0, step: 0.5, defaultValue: 6.0, decimals: 1 },
  { key: "k", label: "弹簧劲度系数", symbol: "k", unit: "N/m", min: 20, max: 300, step: 10, defaultValue: 120, decimals: 0 }
];

export function solveSpringBlockCoupling(rawParams: Record<string, number>): SpringBlockSimulation {
  const p = sanitizeParams(SPRING_BLOCK_PARAMS, rawParams);
  const m1 = p.m1!;
  const m2 = p.m2!;
  const v0 = p.v0!;
  const k = p.k!;

  const totalMass = m1 + m2;
  const vCommon = (m1 * v0) / totalMass;
  const reducedMass = (m1 * m2) / totalMass;
  const omega = Math.sqrt(k / reducedMass);
  const xMax = v0 / omega;
  const epMax = 0.5 * k * xMax * xMax; // equals 0.5 * reducedMass * v0^2
  const eTotal = 0.5 * m1 * v0 * v0;
  const v1After = ((m1 - m2) / totalMass) * v0;
  const v2After = ((2 * m1) / totalMass) * v0;

  // Natural visual spring length large enough to stay non-overlapping even at max compression
  const restSpringLen = Math.max(1.35, xMax * 1.48);

  const halfPeriod = Math.PI / omega;
  const tContact = clampNumber(0.45 / Math.max(1.5, v0 / 4), 0.16, 0.42);
  const tCommon = tContact + halfPeriod / 2;
  const tSeparate = tContact + halfPeriod;
  const tPost = clampNumber(halfPeriod * 0.65, 0.25, 0.85);
  const totalTime = tSeparate + tPost;

  // Contact positions: at t = tContact, x1 = 0, x2 = restSpringLen
  const sepTau = halfPeriod;
  const x1Sep = vCommon * sepTau;
  const x2Sep = restSpringLen + vCommon * sepTau;

  const stateAt = (rawTime: number): SpringBlockState => {
    const t = clampNumber(rawTime, 0, totalTime);
    let phase: SpringBlockState["phase"];
    let x1: number;
    let x2: number;
    let v1: number;
    let v2: number;
    let compression = 0;
    let inContact = false;

    if (t < tContact) {
      phase = "approach";
      const dtPre = t - tContact; // negative
      x1 = v0 * dtPre;
      x2 = restSpringLen;
      v1 = v0;
      v2 = 0;
    } else if (t <= tSeparate) {
      const tau = t - tContact;
      inContact = true;
      phase = tau <= halfPeriod / 2 ? "compress" : "restore";
      const sOsc = Math.sin(omega * tau);
      const cOsc = Math.cos(omega * tau);
      compression = Math.max(0, xMax * sOsc);
      v1 = vCommon + (m2 / totalMass) * v0 * cOsc;
      v2 = vCommon - (m1 / totalMass) * v0 * cOsc;
      x1 = vCommon * tau + (m2 / totalMass) * xMax * sOsc;
      x2 = restSpringLen + vCommon * tau - (m1 / totalMass) * xMax * sOsc;
    } else {
      phase = "separated";
      const dtAfter = t - tSeparate;
      x1 = x1Sep + v1After * dtAfter;
      x2 = x2Sep + v2After * dtAfter;
      v1 = v1After;
      v2 = v2After;
    }

    const springForce = k * compression;
    const ek1 = 0.5 * m1 * v1 * v1;
    const ek2 = 0.5 * m2 * v2 * v2;
    const ekTotal = ek1 + ek2;
    const ep = 0.5 * k * compression * compression;
    const momentum = m1 * v1 + m2 * v2;

    return {
      t,
      phase,
      x1,
      x2,
      v1,
      v2,
      compression,
      springForce,
      ek1,
      ek2,
      ekTotal,
      ep,
      eTotal,
      momentum,
      inContact
    };
  };

  const landmarks: PhysicsLandmark[] = [
    { id: "contact", label: "接触弹簧瞬间", time: tContact, description: "A 刚接触轻弹簧，弹簧尚处原长" },
    { id: "common", label: "共速最大压缩", time: tCommon, description: `v共 = ${vCommon.toFixed(2)} m/s，最大压缩量 ${xMax.toFixed(3)} m，Ep 达峰值 ${epMax.toFixed(1)} J` },
    { id: "separate", label: "原长分离点", time: tSeparate, description: `弹簧恢复原长，vA = ${v1After.toFixed(2)} m/s，vB = ${v2After.toFixed(2)} m/s` }
  ];

  const phaseAt = (t: number) => {
    const st = stateAt(t);
    if (st.phase === "approach") {
      return {
        phaseLabel: "接近阶段（未接触）",
        tone: "default" as const,
        formula: "p = m₁v₀，Ek = ½m₁v₀²",
        note: "光滑水平轨道上滑块 A 匀速接近静止的滑块 B 与轻质弹簧。"
      };
    }
    if (st.phase === "compress") {
      const nearPeak = Math.abs(st.t - tCommon) < Math.max(0.03, halfPeriod * 0.08);
      return {
        phaseLabel: nearPeak ? "共速最大压缩点（Ep 峰值）" : "弹性压缩阶段（动能转势能）",
        tone: nearPeak ? "warn" as const : "primary" as const,
        formula: "m₁v₀ = (m₁+m₂)v共，Ep,max = ½μv₀²",
        note: nearPeak
          ? `两滑块此刻共速 v共 = ${vCommon.toFixed(2)} m/s，弹簧压缩量达极大值 ${xMax.toFixed(3)} m，弹性势能达峰值 ${epMax.toFixed(1)} J。`
          : "vA > vB，弹簧持续被压缩，系统动能不断转化为弹性势能，总动量与总机械能严格守恒。"
      };
    }
    if (st.phase === "restore") {
      return {
        phaseLabel: "弹性恢复阶段（势能转动能）",
        tone: "success" as const,
        formula: "vB > vA，弹性势能释放回动能",
        note: "过共速点后 B 速度超过 A，弹簧逐渐恢复原长，弹性势能完全转化为滑块动能。"
      };
    }
    return {
      phaseLabel: "原长分离 · 弹性碰撞完成",
      tone: "success" as const,
      formula: "vA' = (m₁−m₂)/(m₁+m₂)·v₀，vB' = 2m₁/(m₁+m₂)·v₀",
      note: v1After < -0.05
        ? `因 m₁ < m₂，滑块 A 反弹向左（${v1After.toFixed(2)} m/s），滑块 B 以 ${v2After.toFixed(2)} m/s 向右匀速。`
        : Math.abs(v1After) <= 0.05
          ? `因 m₁ = m₂，滑块 A 静止交出全部动能，滑块 B 以 ${v2After.toFixed(2)} m/s 向右匀速。`
          : `因 m₁ > m₂，两滑块同向分离，vA = ${v1After.toFixed(2)} m/s，vB = ${v2After.toFixed(2)} m/s。`
    };
  };

  const readoutsAt = (t: number) => {
    const st = stateAt(t);
    return [
      {
        id: "ep",
        label: "弹性势能",
        symbol: "E",
        subscript: "p",
        value: st.ep.toFixed(2),
        unit: "J",
        detail: `峰值 Ep,max = ${epMax.toFixed(2)} J（总能 ${eTotal.toFixed(1)} J）`,
        tone: "warn" as const,
        highlight: st.ep > epMax * 0.75
      },
      {
        id: "ek",
        label: "系统总动能",
        symbol: "E",
        subscript: "k",
        value: st.ekTotal.toFixed(2),
        unit: "J",
        detail: `EkA ${st.ek1.toFixed(1)} J + EkB ${st.ek2.toFixed(1)} J`,
        tone: "primary" as const,
        highlight: !st.inContact
      },
      {
        id: "compression",
        label: "弹簧压缩量",
        symbol: "x",
        value: st.compression.toFixed(3),
        unit: "m",
        detail: `最大压缩量 ${xMax.toFixed(3)} m`,
        tone: st.inContact ? "danger" as const : "default" as const,
        highlight: st.inContact
      },
      {
        id: "velocities",
        label: "滑块速率 A / B",
        symbol: "v",
        subscript: "A/B",
        value: `${st.v1.toFixed(2)} / ${st.v2.toFixed(2)}`,
        unit: "m/s",
        detail: `共速点 v共 = ${vCommon.toFixed(2)} m/s`,
        tone: "success" as const
      },
      {
        id: "force",
        label: "弹簧弹力",
        symbol: "F",
        subscript: "弹",
        value: st.springForce.toFixed(1),
        unit: "N",
        detail: `总动量 p = ${st.momentum.toFixed(1)} kg·m/s（守恒）`,
        tone: "default" as const
      }
    ];
  };

  return {
    totalTime,
    landmarks,
    summaryNote: `共速点速度 v共 = ${vCommon.toFixed(2)} m/s，最大压缩量 ${xMax.toFixed(3)} m，最大弹性势能 ${epMax.toFixed(2)} J；分离后 vA = ${v1After.toFixed(2)} m/s、vB = ${v2After.toFixed(2)} m/s。`,
    stateAt,
    readoutsAt,
    phaseAt,
    m1,
    m2,
    v0,
    k,
    vCommon,
    reducedMass,
    omega,
    xMax,
    epMax,
    eTotal,
    v1After,
    v2After,
    tContact,
    tCommon,
    tSeparate,
    restSpringLen
  };
}

function renderSpringBlock(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sim: PhysicsSimulationResult<SpringBlockState>,
  _params: Record<string, number>,
  time: number,
  options: PhysicsRenderOptions
): void {
  const sSim = sim as SpringBlockSimulation;
  const st = sSim.stateAt(time);
  clearLabCanvas(ctx, w, h, 28);

  // Compute global x range across the whole animation so the camera stays rock-steady!
  const s0 = sSim.stateAt(0);
  const sEnd = sSim.stateAt(sSim.totalTime);
  const sCom = sSim.stateAt(sSim.tCommon);
  const minX = Math.min(s0.x1, sEnd.x1, sCom.x1) - 0.85;
  const maxX = Math.max(s0.x2, sEnd.x2, sCom.x2) + 0.95;

  const padL = 72;
  const padR = 72;
  const availW = Math.max(200, w - padL - padR);
  const scale = availW / Math.max(2.2, maxX - minX);
  const toX = (wx: number) => padL + (wx - minX) * scale;

  const railY = h * 0.68;
  const blockH = 56;
  const blockW1 = clampNumber(58 + sSim.m1 * 4.2, 60, 82);
  const blockW2 = clampNumber(58 + sSim.m2 * 4.2, 60, 82);

  // Top embedded mechanical energy conservation bar
  const barX = 28;
  const barY = 20;
  const barW = w - 56;
  const barH = 72;
  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW, barH, 9);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = LAB_PALETTE.ink;
  ctx.font = `700 12px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`实时机械能分配（总机械能守恒 E总 = ${st.eTotal.toFixed(1)} J · 总动量 p = ${st.momentum.toFixed(1)} kg·m/s）`, barX + 14, barY + 18);

  const trackX = barX + 14;
  const trackY = barY + 34;
  const trackW = barW - 28;
  const trackH = 18;
  ctx.fillStyle = "#e2e8f0";
  ctx.beginPath();
  ctx.roundRect(trackX, trackY, trackW, trackH, 6);
  ctx.fill();

  const totalE = Math.max(1e-6, st.eTotal);
  const wEk1 = (st.ek1 / totalE) * trackW;
  const wEp = (st.ep / totalE) * trackW;
  const wEk2 = Math.max(0, trackW - wEk1 - wEp);

  // Stacked segments: EkA (indigo) | Ep (amber) | EkB (emerald)
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(trackX, trackY, trackW, trackH, 6);
  ctx.clip();
  ctx.fillStyle = LAB_PALETTE.primary;
  ctx.fillRect(trackX, trackY, wEk1, trackH);
  ctx.fillStyle = LAB_PALETTE.amberFill;
  ctx.fillRect(trackX + wEk1, trackY, wEp, trackH);
  ctx.fillStyle = LAB_PALETTE.success;
  ctx.fillRect(trackX + wEk1 + wEp, trackY, wEk2, trackH);
  ctx.restore();

  // Legend below bar
  const legY = barY + 61;
  ctx.font = `600 11.5px ${CANVAS_FONT_SANS}`;
  const legends: Array<[string, string, number]> = [
    [`滑块 A 动能 ${st.ek1.toFixed(1)} J`, LAB_PALETTE.primary, trackX],
    [`弹簧弹性势能 ${st.ep.toFixed(1)} J`, LAB_PALETTE.amber, trackX + trackW * 0.36],
    [`滑块 B 动能 ${st.ek2.toFixed(1)} J`, LAB_PALETTE.success, trackX + trackW * 0.72]
  ];
  for (const [txt, col, lx] of legends) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(lx + 5, legY, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = LAB_PALETTE.body;
    ctx.textAlign = "left";
    ctx.fillText(txt, lx + 14, legY + 0.5);
  }
  ctx.restore();

  // Smooth horizontal rail with hatching
  drawHatchSurface(ctx, 28, railY, w - 28, railY, 1, "#94a3b8");
  ctx.fillStyle = LAB_PALETTE.muted;
  ctx.font = `600 11.5px ${CANVAS_FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.fillText("光滑水平轨道（无摩擦）", 34, railY + 24);

  // Reference marker for common-speed position
  const comMidX = toX((sCom.x1 + sCom.x2) / 2);
  drawLine(ctx, comMidX, railY - blockH - 52, comMidX, railY + 8, LAB_PALETTE.amber, 1.5, [4, 4]);
  drawTagPill(ctx, `共速最大压缩点（v共 = ${sSim.vCommon.toFixed(2)} m/s）`, comMidX, railY - blockH - 64, {
    color: LAB_PALETTE.amber,
    bg: "rgba(255,251,235,0.95)",
    border: "rgba(183,121,31,0.34)",
    fontSize: 11.5,
    canvasW: w,
    canvasH: h
  });

  // Compute block centers & spring endpoints cleanly (ensure blocks never visually overlap even at extreme k)
  const rawX1 = toX(st.x1);
  const rawX2 = toX(st.x2);
  const blockCy = railY - blockH / 2 - 1;
  const minVisualGap = 24;
  const halfSumW = (blockW1 + blockW2) / 2;

  // Spring is attached to left face of B, natural length in px = restPx
  const desiredGap = rawX2 - rawX1 - halfSumW;
  const actualSep = Math.max(halfSumW + minVisualGap, rawX2 - rawX1);
  const midCenter = (rawX1 + rawX2) / 2;
  const bx1 = desiredGap < minVisualGap ? midCenter - actualSep / 2 : rawX1;
  const bx2 = desiredGap < minVisualGap ? midCenter + actualSep / 2 : rawX2;

  const b2LeftFace = bx2 - blockW2 / 2;
  const b1RightFace = bx1 + blockW1 / 2;
  const naturalSpringPx = Math.max(minVisualGap + 24, sSim.restSpringLen * scale - halfSumW);
  const springLeftX = st.inContact ? b1RightFace : Math.max(b1RightFace + 4, b2LeftFace - naturalSpringPx);

  // Draw helical spring attached to B's left face
  const springColor = st.compression > 1e-4 ? LAB_PALETTE.amber : "#475569";
  drawSpringCoil(ctx, springLeftX, blockCy, b2LeftFace, blockCy, 9, 13, springColor, st.inContact ? 2.6 : 2.1);

  // Small end plate on free tip of spring
  drawLine(ctx, springLeftX, blockCy - 14, springLeftX, blockCy + 14, springColor, 3);

  // Draw compression indicator below spring when compressed
  if (st.compression > 0.004) {
    const dimY = railY + 34;
    const natLeft = b2LeftFace - naturalSpringPx;
    drawLine(ctx, natLeft, railY + 14, natLeft, dimY + 6, LAB_PALETTE.amber, 1.3, [3, 2]);
    drawLine(ctx, springLeftX, railY + 14, springLeftX, dimY + 6, LAB_PALETTE.amber, 1.3, [3, 2]);
    drawArrow(ctx, natLeft, dimY, springLeftX, dimY, LAB_PALETTE.amber, 2, 7);
    drawTagPill(ctx, `压缩量 x = ${st.compression.toFixed(3)} m`, (natLeft + springLeftX) / 2, dimY + 24, {
      color: LAB_PALETTE.amber,
      border: "rgba(183,121,31,0.3)",
      fontSize: 12,
      canvasW: w,
      canvasH: h
    });
  }

  // Draw Block A and Block B with clean two-line labels so text never clips block borders
  drawPhysicsBlock(ctx, bx1, blockCy, blockW1, blockH, {
    fill: LAB_PALETTE.primary,
    stroke: "#1e3a8a",
    label: "A",
    subLabel: `${sSim.m1.toFixed(1)} kg`
  });
  drawPhysicsBlock(ctx, bx2, blockCy, blockW2, blockH, {
    fill: LAB_PALETTE.success,
    stroke: "#064e3b",
    label: "B",
    subLabel: `${sSim.m2.toFixed(1)} kg`
  });

  // Velocity & elastic force vectors
  if (options.showVectors) {
    const vScale = clampNumber(46 / Math.max(4, sSim.v0, Math.abs(sSim.v2After)), 3.5, 9);
    if (Math.abs(st.v1) > 0.05) {
      const len1 = clampNumber(Math.abs(st.v1) * vScale, 18, 72) * Math.sign(st.v1);
      drawArrow(ctx, bx1, blockCy - blockH / 2 - 12, bx1 + len1, blockCy - blockH / 2 - 12, LAB_PALETTE.primary, 2.4, 8);
      drawPhysicsLabelPill(ctx, { base: "v", sub: "A", suffix: ` = ${st.v1.toFixed(2)}` }, bx1 + len1 * 0.5, blockCy - blockH / 2 - 34, {
        color: LAB_PALETTE.primary,
        border: "rgba(59,91,219,0.28)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    } else {
      drawPhysicsLabelPill(ctx, { base: "v", sub: "A", suffix: " = 0" }, bx1, blockCy - blockH / 2 - 26, {
        color: LAB_PALETTE.muted,
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }

    if (Math.abs(st.v2) > 0.05) {
      const len2 = clampNumber(Math.abs(st.v2) * vScale, 18, 72) * Math.sign(st.v2);
      drawArrow(ctx, bx2, blockCy - blockH / 2 - 12, bx2 + len2, blockCy - blockH / 2 - 12, LAB_PALETTE.success, 2.4, 8);
      drawPhysicsLabelPill(ctx, { base: "v", sub: "B", suffix: ` = ${st.v2.toFixed(2)}` }, bx2 + len2 * 0.5, blockCy - blockH / 2 - 34, {
        color: LAB_PALETTE.success,
        border: "rgba(8,123,88,0.28)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    } else {
      drawPhysicsLabelPill(ctx, { base: "v", sub: "B", suffix: " = 0" }, bx2, blockCy - blockH / 2 - 26, {
        color: LAB_PALETTE.muted,
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }

    if (st.springForce > 0.5) {
      const fLen = clampNumber(20 + (st.springForce / Math.max(10, sSim.k * sSim.xMax)) * 34, 20, 54);
      drawArrow(ctx, bx1 - blockW1 / 2, blockCy, bx1 - blockW1 / 2 - fLen, blockCy, LAB_PALETTE.danger, 2.3, 8);
      drawArrow(ctx, bx2 + blockW2 / 2, blockCy, bx2 + blockW2 / 2 + fLen, blockCy, LAB_PALETTE.danger, 2.3, 8);
      drawPhysicsLabelPill(ctx, { base: "F", sub: "弹", suffix: ` = ${st.springForce.toFixed(0)} N` }, bx2 + blockW2 / 2 + fLen + 14, blockCy, {
        align: "left",
        color: LAB_PALETTE.danger,
        border: "rgba(179,54,67,0.3)",
        fontSize: 11.5,
        canvasW: w,
        canvasH: h
      });
    }
  }

  void options.reduceMotion;
}

export const springBlockCouplingTemplate: PhysicsDiagramTemplate<SpringBlockState> = {
  id: "spring-block-coupling",
  name: "弹簧-滑块耦合模型",
  shortName: "弹簧-滑块耦合",
  category: "动量守恒 · 机械能转化",
  subtitle: "滑块 A 撞击与滑块 B 相连的轻质弹簧，实时呈现动量守恒、共速最大压缩点（Ep 峰值）与原长弹性分离。",
  keywords: ["弹簧", "滑块", "板块", "弹性势能", "压缩量", "共速", "动量守恒", "弹性碰撞", "劲度系数"],
  formulaChips: [
    { label: "共速动量", text: "m₁v₀ = (m₁ + m₂)v共" },
    { label: "最大势能", text: "Ep,max = ½[m₁m₂/(m₁+m₂)]v₀²" },
    { label: "机械能守恒", text: "EkA + EkB + Ep = ½m₁v₀²" }
  ],
  params: SPRING_BLOCK_PARAMS,
  presets: [
    {
      id: "light-hits-heavy",
      label: "轻撞重（A 反弹）",
      description: "m₁ = 2 kg 撞击 m₂ = 4 kg，分离后 A 反向弹回",
      values: { m1: 2.0, m2: 4.0, v0: 6.0, k: 120 },
      focusTimeRatio: 0.48
    },
    {
      id: "equal-mass",
      label: "等质量（速度交换）",
      description: "m₁ = m₂ = 2 kg，分离瞬间 A 速度恰好归零",
      values: { m1: 2.0, m2: 2.0, v0: 6.0, k: 100 },
      focusTimeRatio: 0.50
    },
    {
      id: "heavy-hits-light",
      label: "重撞轻（同向分离）",
      description: "m₁ = 4 kg 撞击 m₂ = 1.5 kg，分离后两滑块同向右行",
      values: { m1: 4.0, m2: 1.5, v0: 5.0, k: 160 },
      focusTimeRatio: 0.48
    }
  ],
  defaultFocusRatio: 0.48,
  solve: solveSpringBlockCoupling,
  render: renderSpringBlock
};
