import { describe, expect, it } from "vitest";
import { createMotion, motionConstants, optimalBeltSpeed } from "./swingBeltFlight";

describe("swing, conveyor and flight animation", () => {
  it("continues from the bottom of the swing at the given entry speed", () => {
    const motion = createMotion(8);
    expect(motion.stateAt(0).x).toBeCloseTo(-0.6);
    expect(motion.stateAt(motion.swingEnd - 1e-6).speed).toBeCloseTo(2);
    expect(motion.stateAt(motion.swingEnd)).toMatchObject({ x: 0, speed: 2, phase: "slip" });
    expect(motion.slipDistance).toBeCloseTo(5);
    expect(motion.beltDistanceWhileSlipping).toBeCloseTo(8);
    expect(motion.motorWork).toBeCloseTo(48);
    expect(motion.stateAt(motion.beltEnd).x).toBeCloseTo(6);
  });

  it("limits the exit speed when the block cannot catch the belt", () => {
    const motion = createMotion(10);
    expect(motion.reachesBeltSpeed).toBe(false);
    expect(motion.exitSpeed).toBeCloseTo(Math.sqrt(76));
    expect(motion.slipEnd).toBe(motion.beltEnd);
  });

  it("stops at the arc and reproduces the analytic energy minimum", () => {
    const motion = createMotion(optimalBeltSpeed);
    const landing = motion.stateAt(motion.totalTime);
    expect(Math.hypot(landing.x - motionConstants.length, landing.y)).toBeCloseTo(motionConstants.radius);
    expect(motion.landingEnergy).toBeCloseTo(60);
    expect(createMotion(4).landingEnergy).toBeGreaterThan(motion.landingEnergy);
    expect(createMotion(8).landingEnergy).toBeGreaterThan(motion.landingEnergy);
  });

  it("brakes the block before coasting when the belt is slower than entry", () => {
    const motion = createMotion(1);
    expect(motion.reachesBeltSpeed).toBe(true);
    expect(motion.stateAt(motion.slipEnd).speed).toBeCloseTo(1);
    expect(motion.motorWork).toBeLessThan(0);
  });
});
