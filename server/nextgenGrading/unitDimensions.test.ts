import { describe, expect, it } from "vitest";
import {
  comparePhysicalUnitValues,
  parsePhysicalUnitExpression,
  sameDimensionVector
} from "./unitDimensions.js";

describe("SI 7-dimension unitDimensions engine", () => {
  it("parses SI prefixes, derived units, exponents, and composite expressions into exact SI scale and 7D vector", () => {
    const accel1 = parsePhysicalUnitExpression("m/s^2");
    const accel2 = parsePhysicalUnitExpression("m·s^{-2}");
    const accel3 = parsePhysicalUnitExpression("\\mathrm{m}\\cdot\\mathrm{s}^{-2}");
    expect(accel1).not.toBeNull();
    expect(accel2).not.toBeNull();
    expect(accel3).not.toBeNull();
    expect(accel1!.dim).toEqual([0, 1, -2, 0, 0, 0, 0]);
    expect(sameDimensionVector(accel1!.dim, accel2!.dim)).toBe(true);
    expect(sameDimensionVector(accel1!.dim, accel3!.dim)).toBe(true);
    expect(accel1!.scaleToSI).toBeCloseTo(1, 12);

    const force = parsePhysicalUnitExpression("N");
    const kgms2 = parsePhysicalUnitExpression("kg·m/s^2");
    expect(force!.dim).toEqual([1, 1, -2, 0, 0, 0, 0]);
    expect(sameDimensionVector(force!.dim, kgms2!.dim)).toBe(true);
    expect(kgms2!.scaleToSI).toBeCloseTo(1, 12);

    const ohm = parsePhysicalUnitExpression("k\\Omega");
    expect(ohm!.dim).toEqual([1, 2, -3, -2, 0, 0, 0]);
    expect(ohm!.scaleToSI).toBeCloseTo(1000, 12);

    const microFarad = parsePhysicalUnitExpression("uF");
    const muFarad = parsePhysicalUnitExpression("μF");
    expect(microFarad!.dim).toEqual([-1, -2, 4, 2, 0, 0, 0]);
    expect(microFarad!.scaleToSI).toBeCloseTo(1e-6, 18);
    expect(muFarad!.scaleToSI).toBeCloseTo(1e-6, 18);

    const tesla = parsePhysicalUnitExpression("mT");
    expect(tesla!.dim).toEqual([1, 0, -2, -1, 0, 0, 0]);
    expect(tesla!.scaleToSI).toBeCloseTo(1e-3, 12);

    const weber = parsePhysicalUnitExpression("Wb");
    expect(weber!.dim).toEqual([1, 2, -2, -1, 0, 0, 0]);
  });

  it("converts equivalent physical values across units and returns scale ratios", () => {
    const speed = comparePhysicalUnitValues(36, "km/h", 10, "m/s");
    expect(speed.status).toBe("equivalent");
    expect(speed.scaleRatio).toBeCloseTo(1 / 3.6, 9);

    const length = comparePhysicalUnitValues(20, "cm", 0.2, "m");
    expect(length.status).toBe("equivalent");
    expect(length.scaleRatio).toBeCloseTo(0.01, 9);

    const eField = comparePhysicalUnitValues(1.5, "N/C", 1.5, "V/m");
    expect(eField.status).toBe("equivalent");
    expect(eField.scaleRatio).toBeCloseTo(1, 9);

    const energy = comparePhysicalUnitValues(2.0, "eV", 3.2e-19, "J");
    expect(energy.status).toBe("equivalent");
    expect(energy.scaleRatio).toBeCloseTo(1.6e-19, 25);

    const kwh = comparePhysicalUnitValues(1, "kW·h", 3.6e6, "J");
    expect(kwh.status).toBe("equivalent");

    const vol = comparePhysicalUnitValues(500, "mL", 0.5, "L");
    expect(vol.status).toBe("equivalent");

    const time = comparePhysicalUnitValues(2, "min", 120, "s");
    expect(time.status).toBe("equivalent");

    const angular = comparePhysicalUnitValues(10, "rad/s", 10, "1/s");
    expect(angular.status).toBe("equivalent");
  });

  it("returns deterministic dimension_mismatch or value_mismatch and rejects non-unit tokens", () => {
    expect(comparePhysicalUnitValues(48, "m", 48, "J").status).toBe("dimension_mismatch");
    expect(comparePhysicalUnitValues(10, "m/s", 10, "m/s^2").status).toBe("dimension_mismatch");
    expect(comparePhysicalUnitValues(5, "N", 5, "Pa").status).toBe("dimension_mismatch");
    expect(comparePhysicalUnitValues(20, "cm", 2, "m").status).toBe("value_mismatch");

    // Case sensitivity prevents swallowing uppercase physics variables (e.g. M, S, t)
    expect(parsePhysicalUnitExpression("M")).toBeNull();
    expect(parsePhysicalUnitExpression("t")).toBeNull();
    expect(parsePhysicalUnitExpression("v")).toBeNull();
    expect(parsePhysicalUnitExpression("xyz")).toBeNull();
    expect(parsePhysicalUnitExpression("2m")).toBeNull();
  });
});
