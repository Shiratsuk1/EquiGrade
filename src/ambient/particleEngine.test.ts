import { describe, expect, it } from "vitest";
import {
  clearParticleSystem,
  createParticleSystemState,
  emitApertureImpactBurst,
  emitDirectionalFanBurst,
  emitPhotonPacket,
  exciteLiquidWave,
  stepParticleSystem
} from "./particleEngine";

describe("particleEngine", () => {
  it("starts strictly dormant with zero particles and returns false from step", () => {
    const state = createParticleSystemState();
    expect(state.particles.length).toBe(0);
    expect(state.shockwaves.length).toBe(0);
    expect(state.packets.length).toBe(0);
    expect(stepParticleSystem(state, 0.016)).toBe(false);
  });

  it("spawns high-contrast two-tone particles, shockwaves, and photon packets and decays cleanly to 0-frame sleep", () => {
    const state = createParticleSystemState();
    let arrived = false;

    emitDirectionalFanBurst(state, 100, 200, 0, 1.2, "#3b5bdb", "#60a5fa", 1.2);
    emitApertureImpactBurst(state, 400, 220, "#0d9488", "#2dd4bf", 1.2, 110);
    emitPhotonPacket(
      state,
      [
        { x: 100, y: 200 },
        { x: 400, y: 200 }
      ],
      "#0ca678",
      { speed: 2.5, onArrive: () => { arrived = true; } }
    );
    exciteLiquidWave(state, 1.2);

    expect(state.particles.length).toBeGreaterThan(50);
    expect(state.particles.some((p) => p.darkAccent)).toBe(true);
    expect(state.particles.some((p) => !p.darkAccent)).toBe(true);
    expect(state.shockwaves.length).toBe(2);
    expect(state.packets.length).toBe(1);

    // Advance 3 seconds in 60fps steps -> packet arrives and all transient effects settle to 0
    let alive = true;
    for (let i = 0; i < 180; i += 1) {
      alive = stepParticleSystem(state, 1 / 60);
    }

    expect(arrived).toBe(true);
    expect(alive).toBe(false);
    expect(state.particles.length).toBe(0);
    expect(state.shockwaves.length).toBe(0);
    expect(state.packets.length).toBe(0);
    expect(state.liquidWaveAmp).toBe(0);
  });

  it("clears all kinetic state immediately when motion is disabled", () => {
    const state = createParticleSystemState();
    emitApertureImpactBurst(state, 200, 200, "#d97706", "#fbbf24", 1.5, 120);
    exciteLiquidWave(state, 2);
    clearParticleSystem(state);
    expect(stepParticleSystem(state, 0.016)).toBe(false);
  });
});
