export const motionConstants = { length: 6, radius: 4 * Math.sqrt(3), gravity: 10, acceleration: 6, entrySpeed: 2 };
export const optimalBeltSpeed = Math.sqrt(40);

const thetaStart = Math.acos(0.8);
const swingStep = 0.002;
const swingAngles = [thetaStart];
let angularSpeed = 0;
while (swingAngles.at(-1)! > 0) {
  const angle = swingAngles.at(-1)!;
  const half = swingStep / 2;
  const acceleration = (theta: number) => -motionConstants.gravity * Math.sin(theta);
  const k1 = angularSpeed;
  const a1 = acceleration(angle);
  const k2 = angularSpeed + a1 * half;
  const a2 = acceleration(angle + k1 * half);
  const k3 = angularSpeed + a2 * half;
  const a3 = acceleration(angle + k2 * half);
  const k4 = angularSpeed + a3 * swingStep;
  const a4 = acceleration(angle + k3 * swingStep);
  swingAngles.push(angle + swingStep * (k1 + 2 * k2 + 2 * k3 + k4) / 6);
  angularSpeed += swingStep * (a1 + 2 * a2 + 2 * a3 + a4) / 6;
}
const lastAngle = swingAngles.at(-2)!;
const swingEnd = (swingAngles.length - 2 + lastAngle / (lastAngle - swingAngles.at(-1)!)) * swingStep;

export function createMotion(rawBeltSpeed: number) {
  const { length, radius, gravity, acceleration, entrySpeed } = motionConstants;
  const beltSpeed = Number.isFinite(rawBeltSpeed) ? Math.max(0.1, rawBeltSpeed) : optimalBeltSpeed;
  const signedAcceleration = Math.sign(beltSpeed - entrySpeed) * acceleration;
  const potentialSlipTime = Math.abs(beltSpeed - entrySpeed) / acceleration;
  const potentialSlipDistance = (entrySpeed + beltSpeed) / 2 * potentialSlipTime;
  const reachesBeltSpeed = potentialSlipDistance <= length;
  const exitSpeed = reachesBeltSpeed
    ? beltSpeed
    : Math.sqrt(Math.max(0.01, entrySpeed ** 2 + 2 * signedAcceleration * length));
  const slipTime = reachesBeltSpeed ? potentialSlipTime : 2 * length / Math.max(0.01, entrySpeed + exitSpeed);
  const slipDistance = reachesBeltSpeed ? potentialSlipDistance : length;
  const commonTime = Math.max(0, length - slipDistance) / Math.max(0.01, exitSpeed);
  const slipEnd = swingEnd + slipTime;
  const beltEnd = slipEnd + commonTime;
  const flightTime = Math.sqrt(2 * radius ** 2 / (exitSpeed ** 2 + Math.hypot(exitSpeed ** 2, gravity * radius)));
  const totalTime = beltEnd + flightTime;
  return {
    swingEnd, slipEnd, beltEnd, totalTime, slipTime, slipDistance, exitSpeed, reachesBeltSpeed,
    beltDistanceWhileSlipping: beltSpeed * slipTime,
    motorWork: signedAcceleration * beltSpeed * slipTime,
    landingEnergy: (exitSpeed ** 2 + (gravity * flightTime) ** 2) / 2,
    stateAt(rawTime: number) {
      const time = Number.isFinite(rawTime) ? Math.min(totalTime, Math.max(0, rawTime)) : 0;
      if (time < swingEnd) {
        const maxIndex = Math.max(0, swingAngles.length - 2);
        const index = Math.min(maxIndex, Math.max(0, Math.floor(time / swingStep)));
        const ratio = Math.min(1, Math.max(0, time / swingStep - index));
        const theta = swingAngles[index]! * (1 - ratio) + swingAngles[index + 1]! * ratio;
        return { phase: "swing" as const, x: -Math.sin(theta), y: Math.cos(theta) - 1, speed: Math.sqrt(Math.max(0, 2 * gravity * (Math.cos(theta) - 0.8))) };
      }
      if (time < slipEnd) {
        const t = time - swingEnd;
        return { phase: "slip" as const, x: entrySpeed * t + signedAcceleration * t ** 2 / 2, y: 0, speed: entrySpeed + signedAcceleration * t };
      }
      if (time < beltEnd) return { phase: "common" as const, x: slipDistance + exitSpeed * (time - slipEnd), y: 0, speed: exitSpeed };
      const t = Math.min(flightTime, Math.max(0, time - beltEnd));
      return { phase: "flight" as const, x: length + exitSpeed * t, y: gravity * t ** 2 / 2, speed: Math.hypot(exitSpeed, gravity * t) };
    }
  };
}
