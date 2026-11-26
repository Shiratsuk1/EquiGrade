import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  getPhysicsDiagramTemplate,
  matchPhysicsDiagramTemplate,
  PHYSICS_DIAGRAM_TEMPLATES
} from "./registry";
import { solveConveyorBelt } from "./templates/conveyorBelt";
import { solveEmRailInduction } from "./templates/emRailInduction";
import { solveMagneticDeflection } from "./templates/magneticDeflection";
import { solveProjectileArc } from "./templates/projectileArc";
import { solveSpringBlockCoupling } from "./templates/springBlockCoupling";
import { PhysicsDiagramStage } from "./PhysicsDiagramStage";
import { getDefaultParams } from "./types";

describe("Parameterized Physics Diagram Templates — Registry & Auto-matching", () => {
  it("registers all 5 core high-school physics templates with valid parameter ranges", () => {
    expect(PHYSICS_DIAGRAM_TEMPLATES).toHaveLength(5);
    const ids = PHYSICS_DIAGRAM_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual([
      "conveyor-belt",
      "projectile-arc",
      "magnetic-deflection",
      "spring-block-coupling",
      "em-rail-induction"
    ]);
    for (const tpl of PHYSICS_DIAGRAM_TEMPLATES) {
      expect(tpl.params.length).toBeGreaterThanOrEqual(4);
      expect(tpl.presets.length).toBeGreaterThanOrEqual(3);
      for (const spec of tpl.params) {
        expect(spec.max).toBeGreaterThan(spec.min);
        expect(spec.defaultValue).toBeGreaterThanOrEqual(spec.min);
        expect(spec.defaultValue).toBeLessThanOrEqual(spec.max);
      }
    }
  });

  it("matches question stems to the corresponding physics template", () => {
    expect(matchPhysicsDiagramTemplate({ title: "倾斜传送带与相对划痕计算" }).templateId).toBe("conveyor-belt");
    expect(matchPhysicsDiagramTemplate({ questionText: "小球水平抛出后沿切线进入竖直光滑圆弧轨道求最低点支持力" }).templateId).toBe("projectile-arc");
    expect(matchPhysicsDiagramTemplate({ questionText: "带电粒子垂直进入有界匀强磁场，求轨道半径和偏转角" }).templateId).toBe("magnetic-deflection");
    expect(matchPhysicsDiagramTemplate({ questionText: "光滑水平面上滑块压缩轻弹簧与另一滑块达到共速，求最大弹性势能" }).templateId).toBe("spring-block-coupling");
    expect(matchPhysicsDiagramTemplate({ questionText: "平行光滑金属双轨上导体棒切割磁感线，求感应电动势、安培力与焦耳热" }).templateId).toBe("em-rail-induction");
  });

  it("produces finite, NaN-free readouts and states across all min/max parameter extremes for every template", () => {
    for (const tpl of PHYSICS_DIAGRAM_TEMPLATES) {
      const minParams: Record<string, number> = {};
      const maxParams: Record<string, number> = {};
      for (const spec of tpl.params) {
        minParams[spec.key] = spec.min;
        maxParams[spec.key] = spec.max;
      }

      for (const paramSet of [getDefaultParams(tpl.params), minParams, maxParams, ...tpl.presets.map((p) => p.values)]) {
        const sim = tpl.solve(paramSet);
        expect(Number.isFinite(sim.totalTime)).toBe(true);
        expect(sim.totalTime).toBeGreaterThan(0);
        expect(sim.landmarks.length).toBeGreaterThanOrEqual(2);

        for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
          const t = sim.totalTime * ratio;
          const readouts = sim.readoutsAt(t);
          expect(readouts.length).toBe(5);
          for (const item of readouts) {
            expect(item.value).not.toContain("NaN");
            expect(item.value).not.toContain("Infinity");
            expect(item.detail).not.toContain("NaN");
          }
          const phase = sim.phaseAt(t);
          expect(phase.phaseLabel.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("renders cleanly via SSR without browser globals", () => {
    const html = renderToStaticMarkup(
      createElement(PhysicsDiagramStage, {
        questionContext: { title: "导体棒双轨切割磁感线综合题" }
      })
    );
    expect(html).toContain("电磁感应双轨切割磁感线");
    expect(html).toContain("pds-readout-strip");
    expect(html).not.toContain("NaN");
  });
});

describe("1. Conveyor Belt Physics Engine", () => {
  it("computes exact horizontal acceleration-to-common-speed kinematics and frictional heat", () => {
    // theta = 0, v0 = 0, vBelt = 6, mu = 0.4, L = 10 => a = 4 m/s^2
    // t_common = 6/4 = 1.5 s, s_common = 0.5*4*1.5^2 = 4.5 m <= 10 m
    // s_belt = 6 * 1.5 = 9.0 m => deltaX = 4.5 m, Q = mu*m*g*deltaX = 4 * 4.5 = 18 J
    const sim = solveConveyorBelt({ theta: 0, vBelt: 6, v0: 0, mu: 0.4, L: 10 });
    expect(sim.reachedCommon).toBe(true);
    expect(sim.commonTime).toBeCloseTo(1.5, 5);
    expect(sim.commonPos).toBeCloseTo(4.5, 5);
    expect(sim.finalScratchLength).toBeCloseTo(4.5, 5);
    expect(sim.finalHeatQ).toBeCloseTo(18.0, 5);

    const mid = sim.stateAt(0.75);
    expect(mid.phase).toBe("accel-slip");
    expect(mid.v).toBeCloseTo(3.0, 5);

    const after = sim.stateAt(2.0);
    expect(after.phase).toBe("common");
    expect(after.v).toBeCloseTo(6.0, 5);
    expect(after.friction).toBeCloseTo(0, 5);
    expect(after.heatQ).toBeCloseTo(18.0, 5);
  });

  it("handles high-speed injection (v0 > vBelt) and steep incline where mu < tan(theta)", () => {
    // Steep incline: theta = 30 deg (sin=0.5, cos=0.866), mu = 0.2 => mu*cos = 0.1732 < 0.5
    const steep = solveConveyorBelt({ theta: 30, vBelt: 4, v0: 8, mu: 0.2, L: 12 });
    expect(steep.canLockAtCommon).toBe(false);
    expect(steep.reachedCommon).toBe(true);
    expect(steep.finalHeatQ).toBeGreaterThan(0);
    // Scratch length <= total relative path when friction flips direction
    expect(steep.finalScratchLength).toBeLessThanOrEqual(steep.finalRelPath + 1e-6);

    // Zero initial velocity on steep low-mu incline (stalled hold without NaN)
    const hold = solveConveyorBelt({ theta: 30, vBelt: 5, v0: 0, mu: 0.15, L: 8 });
    expect(hold.stateAt(1.0).phase).toBe("hold");
    expect(Number.isFinite(hold.totalTime)).toBe(true);
  });
});

describe("2. Projectile + Circular Arc Physics Engine", () => {
  it("satisfies tangential entry geometry, energy conservation, and lowest-point support force", () => {
    // v0 = 4 m/s, entryAngle = 45 deg, R = 3 m, m = 1 kg
    // vyB = 4 * tan(45) = 4 m/s => t1 = 0.4 s, x1 = 1.6 m, h1 = 0.8 m, vB = 4*sqrt(2)
    // vD^2 = vB^2 + 2*g*R*(1 - cos45) = 32 + 60*(1 - sqrt(2)/2)
    const sim = solveProjectileArc({ v0: 4, entryAngle: 45, R: 3, mass: 1 });
    expect(sim.flightTime).toBeCloseTo(0.4, 5);
    expect(sim.flightRangeX).toBeCloseTo(1.6, 5);
    expect(sim.flightDropY).toBeCloseTo(0.8, 5);
    expect(sim.entrySpeed).toBeCloseTo(4 * Math.SQRT2, 5);

    const expectedVdSq = 32 + 60 * (1 - Math.SQRT1_2);
    expect(sim.bottomSpeed ** 2).toBeCloseTo(expectedVdSq, 4);
    expect(sim.bottomNormalForce).toBeCloseTo(10 + expectedVdSq / 3, 4);

    // Verify tan(velocity angle) == 2 * tan(displacement angle) during flight
    const midFlight = sim.stateAt(0.2);
    const tanVel = Math.tan((midFlight.angleDeg * Math.PI) / 180);
    const tanDisp = Math.tan((midFlight.dispAngleDeg * Math.PI) / 180);
    expect(tanVel).toBeCloseTo(2 * tanDisp, 4);

    // Verify support force peaks at bottom D
    const atBottom = sim.stateAt(sim.bottomTime);
    expect(atBottom.normalForce).toBeCloseTo(sim.bottomNormalForce, 1);
  });
});

describe("3. Magnetic Deflection Physics Engine", () => {
  it("computes cyclotron radius R = mv/(qB), right-boundary penetration, and left-boundary reflection", () => {
    // v0 = 6 (x10^5), B = 0.5 T, q/m = 1.0 (x10^7), d = 10 cm => R = 6 / (1*0.5) = 12 cm > 10 cm
    const pen = solveMagneticDeflection({ v0: 6, B: 0.5, qm: 1.0, d: 10 });
    expect(pen.radiusCm).toBeCloseTo(12.0, 5);
    expect(pen.penetratesRight).toBe(true);
    expect(pen.totalDeflectionRad).toBeCloseTo(Math.asin(10 / 12), 5);
    expect(pen.exitXCm).toBeCloseTo(10, 5);
    expect(pen.exitYCm).toBeCloseTo(12 - Math.sqrt(144 - 100), 5);

    // R = 6 cm < d = 12 cm => semicircular reflection (180 deg) exiting at (0, 2R)
    const ret = solveMagneticDeflection({ v0: 4.5, B: 0.75, qm: 1.0, d: 12 });
    expect(ret.radiusCm).toBeCloseTo(6.0, 5);
    expect(ret.penetratesRight).toBe(false);
    expect(ret.totalDeflectionDeg).toBeCloseTo(180, 5);
    expect(ret.exitXCm).toBeCloseTo(0, 5);
    expect(ret.exitYCm).toBeCloseTo(12.0, 5);
    expect(ret.tFieldUs).toBeCloseTo(ret.periodUs / 2, 5);

    // Extreme minimum B = 0.20, minimum qm = 0.5, maximum v0 = 12 => R = 120 cm (no NaN)
    const extreme = solveMagneticDeflection({ v0: 12, B: 0.2, qm: 0.5, d: 4 });
    expect(extreme.radiusCm).toBeCloseTo(120, 4);
    expect(extreme.penetratesRight).toBe(true);
    expect(Number.isFinite(extreme.totalDeflectionDeg)).toBe(true);
  });
});

describe("4. Spring-Block Coupling Physics Engine", () => {
  it("conserves momentum and total mechanical energy at every instant and hits exact common-speed Ep peak", () => {
    // m1 = 2, m2 = 4, v0 = 6, k = 120
    // vCommon = 12/6 = 2 m/s; E_total = 0.5*2*36 = 36 J; Ep_max = 0.5*(8/6)*36 = 24 J
    // v1After = (2-4)/6 * 6 = -2 m/s, v2After = (4/6)*6 = 4 m/s
    const sim = solveSpringBlockCoupling({ m1: 2, m2: 4, v0: 6, k: 120 });
    expect(sim.vCommon).toBeCloseTo(2.0, 5);
    expect(sim.eTotal).toBeCloseTo(36.0, 5);
    expect(sim.epMax).toBeCloseTo(24.0, 5);
    expect(sim.v1After).toBeCloseTo(-2.0, 5);
    expect(sim.v2After).toBeCloseTo(4.0, 5);

    const atCommon = sim.stateAt(sim.tCommon);
    expect(atCommon.v1).toBeCloseTo(2.0, 4);
    expect(atCommon.v2).toBeCloseTo(2.0, 4);
    expect(atCommon.ep).toBeCloseTo(24.0, 4);

    // Verify invariants across 20 sample timestamps
    for (let i = 0; i <= 20; i += 1) {
      const st = sim.stateAt((sim.totalTime * i) / 20);
      expect(st.momentum).toBeCloseTo(12.0, 4);
      expect(st.ekTotal + st.ep).toBeCloseTo(36.0, 4);
    }

    // Equal mass velocity swap
    const equal = solveSpringBlockCoupling({ m1: 3, m2: 3, v0: 8, k: 100 });
    expect(equal.v1After).toBeCloseTo(0, 5);
    expect(equal.v2After).toBeCloseTo(8, 5);
  });
});

describe("5. Electromagnetic Rail Induction Physics Engine", () => {
  it("satisfies E = BLv, F_amp = B^2 L^2 v / R, asymptotic terminal velocity, and W_F = dEk + Q", () => {
    // B = 1, L = 1, R = 2, F = 4, v0 = 0, m = 1 => gamma = 0.5 s^-1, v_terminal = 8 m/s
    const sim = solveEmRailInduction({ B: 1.0, L: 1.0, R: 2.0, F: 4.0, v0: 0.0 });
    expect(sim.gamma).toBeCloseTo(0.5, 5);
    expect(sim.vTerminal).toBeCloseTo(8.0, 5);

    const atTau = sim.stateAt(sim.tau);
    expect(atTau.v).toBeCloseTo(8 * (1 - Math.exp(-1)), 4);
    expect(atTau.emf).toBeCloseTo(atTau.v, 4);
    expect(atTau.current).toBeCloseTo(atTau.emf / 2, 4);
    expect(atTau.ampereForce).toBeCloseTo(atTau.current, 4);
    expect(atTau.workPull).toBeCloseTo(atTau.deltaEk + atTau.jouleHeatQ, 4);
    expect(atTau.jouleHeatQ).toBeGreaterThan(0);

    // Zero force damping: W_F = 0 => Q == -deltaEk == 0.5*m*(v0^2 - v^2)
    const damp = solveEmRailInduction({ B: 1.2, L: 1.0, R: 2.0, F: 0, v0: 8.0 });
    const end = damp.stateAt(damp.totalTime);
    expect(end.workPull).toBeCloseTo(0, 5);
    expect(end.jouleHeatQ).toBeCloseTo(0.5 * (64 - end.v * end.v), 4);

    // Zero force & zero initial speed: stationary, no NaN
    const rest = solveEmRailInduction({ B: 1.0, L: 1.0, R: 2.0, F: 0, v0: 0 });
    expect(rest.stateAt(1.0).phase).toBe("rest");
    expect(rest.stateAt(1.0).jouleHeatQ).toBe(0);
  });

  it("falls back safely when requesting an unknown template id", () => {
    // @ts-expect-error runtime fallback verification
    const fallback = getPhysicsDiagramTemplate("unknown-id");
    expect(fallback.id).toBe("conveyor-belt");
  });
});
