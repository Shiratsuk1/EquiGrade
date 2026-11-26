/**
 * High-contrast industrial-optical particle, shockwave, and photon-packet engine
 * designed specifically for warm ivory drafting paper (#f8f6f1).
 *
 * Key visual insight from CrommaCode motion study:
 * On light ivory paper, pale translucent particles wash out. Combining crisp
 * dark graphite/charcoal velocity-stretched needles (#26221c) with vivid
 * chromatic cores and bright white-hot leading tips produces unmistakable,
 * razor-sharp kinetic punch without dirtying the 95/5 material discipline.
 *
 * Strict invariant: ZERO idle/synthetic emissions. Every particle, shockwave,
 * and photon packet is spawned strictly by real arriving events or real
 * in-flight model stream throughput, and decays cleanly to 0 for 0-frame sleep.
 */

export type ParticleKind = "needle" | "ember" | "shard";

export interface KineticParticle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  secondaryColor: string;
  size: number;
  drag: number;
  gravity: number;
  angle: number;
  spin: number;
  darkAccent: boolean;
}

export interface OpticalShockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: string;
  lineWidth: number;
}

export interface PhotonPacket {
  points: Array<{ x: number; y: number }>;
  progress: number;
  speed: number; // fraction of path per second
  color: string;
  tailLength: number;
  onArrive?: () => void;
}

export interface ParticleSystemState {
  particles: KineticParticle[];
  shockwaves: OpticalShockwave[];
  packets: PhotonPacket[];
  /** Damped harmonic liquid surface oscillation in glass calibrator vessels */
  liquidWaveAmp: number;
  liquidWavePhase: number;
}

const MAX_PARTICLES = 360;
const MAX_SHOCKWAVES = 16;
const MAX_PACKETS = 18;

export function createParticleSystemState(): ParticleSystemState {
  return {
    particles: [],
    shockwaves: [],
    packets: [],
    liquidWaveAmp: 0,
    liquidWavePhase: 0
  };
}

export function clearParticleSystem(state: ParticleSystemState): void {
  state.particles.length = 0;
  state.shockwaves.length = 0;
  state.packets.length = 0;
  state.liquidWaveAmp = 0;
  state.liquidWavePhase = 0;
}

function pushParticle(state: ParticleSystemState, p: KineticParticle): void {
  if (state.particles.length >= MAX_PARTICLES) {
    state.particles.shift();
  }
  state.particles.push(p);
}

/**
 * High-velocity directional spark fan (inspired by Westworld dial-gap discharge).
 * Sprays crisp two-tone graphite + chromatic velocity-stretched needles across open paper.
 */
export function emitDirectionalFanBurst(
  state: ParticleSystemState,
  x: number,
  y: number,
  dirRad: number,
  spreadRad: number,
  color: string,
  secondaryColor: string,
  intensity = 1
): void {
  const scale = Math.max(0.7, Math.min(2.4, intensity));
  const needleCount = Math.round(18 * scale);
  const emberCount = Math.round(10 * scale);
  const shardCount = Math.round(6 * scale);

  for (let i = 0; i < needleCount; i += 1) {
    const t = needleCount > 1 ? i / (needleCount - 1) - 0.5 : 0;
    const ang = dirRad + t * spreadRad + (Math.random() - 0.5) * 0.24;
    const spd = (240 + Math.random() * 460) * (0.85 + scale * 0.22);
    pushParticle(state, {
      kind: "needle",
      x: x + (Math.random() - 0.5) * 6,
      y: y + (Math.random() - 0.5) * 6,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      life: 0,
      maxLife: 0.42 + Math.random() * 0.44,
      color,
      secondaryColor,
      size: 1.15 + Math.random() * 1.45,
      drag: 0.935 + Math.random() * 0.03,
      gravity: 48 + Math.random() * 60,
      angle: ang,
      spin: 0,
      darkAccent: i % 3 === 0
    });
  }

  for (let i = 0; i < emberCount; i += 1) {
    const ang = dirRad + (Math.random() - 0.5) * (spreadRad * 1.25);
    const spd = (90 + Math.random() * 240) * (0.85 + scale * 0.18);
    pushParticle(state, {
      kind: "ember",
      x: x + (Math.random() - 0.5) * 8,
      y: y + (Math.random() - 0.5) * 8,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 24,
      life: 0,
      maxLife: 0.65 + Math.random() * 0.65,
      color,
      secondaryColor,
      size: 2.2 + Math.random() * 2.6,
      drag: 0.955,
      gravity: 95,
      angle: 0,
      spin: 0,
      darkAccent: false
    });
  }

  for (let i = 0; i < shardCount; i += 1) {
    const ang = dirRad + (Math.random() - 0.5) * (spreadRad * 1.4);
    const spd = (140 + Math.random() * 260) * scale;
    pushParticle(state, {
      kind: "shard",
      x,
      y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 35,
      life: 0,
      maxLife: 0.55 + Math.random() * 0.5,
      color,
      secondaryColor,
      size: 2.5 + Math.random() * 2.5,
      drag: 0.945,
      gravity: 165,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 14,
      darkAccent: i % 2 === 0
    });
  }
}

/**
 * Full 360° optical aperture impact burst + dual expanding diffraction shockwave.
 * Ideal for lens focus impacts, anti-washout prism refraction, and CH-III verdict sealing.
 */
export function emitApertureImpactBurst(
  state: ParticleSystemState,
  x: number,
  y: number,
  color: string,
  secondaryColor: string,
  intensity = 1,
  maxShockRadius = 112
): void {
  const scale = Math.max(0.75, Math.min(2.4, intensity));

  if (state.shockwaves.length >= MAX_SHOCKWAVES) state.shockwaves.shift();
  state.shockwaves.push({
    x,
    y,
    radius: 10,
    maxRadius: maxShockRadius * (0.85 + scale * 0.2),
    life: 0,
    maxLife: 0.52 + scale * 0.08,
    color,
    lineWidth: 2.2
  });

  // Secondary tight inner harmonic ring
  if (state.shockwaves.length < MAX_SHOCKWAVES) {
    state.shockwaves.push({
      x,
      y,
      radius: 4,
      maxRadius: maxShockRadius * 0.58 * (0.85 + scale * 0.2),
      life: 0,
      maxLife: 0.36,
      color: secondaryColor,
      lineWidth: 1.3
    });
  }

  const radialNeedles = Math.round(24 * scale);
  for (let i = 0; i < radialNeedles; i += 1) {
    const baseAng = (i / radialNeedles) * Math.PI * 2;
    const ang = baseAng + (Math.random() - 0.5) * 0.22;
    const spd = (190 + Math.random() * 380) * (0.85 + scale * 0.2);
    pushParticle(state, {
      kind: "needle",
      x: x + Math.cos(ang) * 8,
      y: y + Math.sin(ang) * 8,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 18,
      life: 0,
      maxLife: 0.45 + Math.random() * 0.42,
      color,
      secondaryColor,
      size: 1.1 + Math.random() * 1.5,
      drag: 0.935,
      gravity: 64,
      angle: ang,
      spin: 0,
      darkAccent: i % 3 === 0
    });
  }

  const embers = Math.round(14 * scale);
  for (let i = 0; i < embers; i += 1) {
    const ang = Math.random() * Math.PI * 2;
    const spd = (60 + Math.random() * 210) * scale;
    pushParticle(state, {
      kind: "ember",
      x,
      y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 30,
      life: 0,
      maxLife: 0.65 + Math.random() * 0.7,
      color,
      secondaryColor,
      size: 2.0 + Math.random() * 2.8,
      drag: 0.955,
      gravity: 85,
      angle: 0,
      spin: 0,
      darkAccent: false
    });
  }

  const shards = Math.round(8 * scale);
  for (let i = 0; i < shards; i += 1) {
    const ang = Math.random() * Math.PI * 2;
    const spd = (110 + Math.random() * 240) * scale;
    pushParticle(state, {
      kind: "shard",
      x,
      y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 45,
      life: 0,
      maxLife: 0.55 + Math.random() * 0.55,
      color,
      secondaryColor,
      size: 2.4 + Math.random() * 2.6,
      drag: 0.945,
      gravity: 170,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 16,
      darkAccent: i % 2 === 0
    });
  }
}

/**
 * Enqueues a high-energy collimated photon packet along a polyline optical path.
 */
export function emitPhotonPacket(
  state: ParticleSystemState,
  points: Array<{ x: number; y: number }>,
  color: string,
  opts?: { speed?: number; tailLength?: number; onArrive?: () => void }
): void {
  if (points.length < 2) return;
  if (state.packets.length >= MAX_PACKETS) state.packets.shift();
  state.packets.push({
    points,
    progress: 0,
    speed: opts?.speed ?? 1.85,
    color,
    tailLength: opts?.tailLength ?? 58,
    onArrive: opts?.onArrive
  });
}

export function exciteLiquidWave(state: ParticleSystemState, impulse = 1): void {
  state.liquidWaveAmp = Math.min(7.5, state.liquidWaveAmp + 3.4 * impulse);
}

/**
 * Advances all particles, shockwaves, photon packets, and liquid ripples by dtSec.
 * Returns true if any visual entity is still active.
 */
export function stepParticleSystem(state: ParticleSystemState, dtSec: number): boolean {
  const dt = Math.min(0.05, Math.max(0.001, dtSec));
  const dragStep = dt * 60;

  for (let i = state.particles.length - 1; i >= 0; i -= 1) {
    const p = state.particles[i];
    p.life += dt;
    if (p.life >= p.maxLife) {
      state.particles.splice(i, 1);
      continue;
    }
    const factor = Math.pow(p.drag, dragStep);
    p.vx *= factor;
    p.vy = p.vy * factor + p.gravity * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.angle += p.spin * dt;
  }

  for (let i = state.shockwaves.length - 1; i >= 0; i -= 1) {
    const sw = state.shockwaves[i];
    sw.life += dt;
    if (sw.life >= sw.maxLife) {
      state.shockwaves.splice(i, 1);
      continue;
    }
    const t = sw.life / sw.maxLife;
    const easeOut = 1 - Math.pow(1 - t, 3);
    sw.radius = 6 + (sw.maxRadius - 6) * easeOut;
  }

  for (let i = state.packets.length - 1; i >= 0; i -= 1) {
    const pk = state.packets[i];
    pk.progress += pk.speed * dt;
    if (pk.progress >= 1) {
      const cb = pk.onArrive;
      state.packets.splice(i, 1);
      cb?.();
    }
  }

  if (state.liquidWaveAmp > 0.08) {
    state.liquidWavePhase += dt * 11;
    state.liquidWaveAmp *= Math.pow(0.94, dragStep);
  } else {
    state.liquidWaveAmp = 0;
  }

  return (
    state.particles.length > 0 ||
    state.shockwaves.length > 0 ||
    state.packets.length > 0 ||
    state.liquidWaveAmp > 0.08
  );
}

function samplePolyline(
  points: Array<{ x: number; y: number }>,
  t: number
): { x: number; y: number; dx: number; dy: number } {
  let total = 0;
  const lens: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    lens.push(len);
    total += len;
  }
  const clamped = Math.max(0, Math.min(1, t));
  let dist = clamped * total;
  for (let i = 0; i < lens.length; i += 1) {
    if (dist <= lens[i] || i === lens.length - 1) {
      const len = Math.max(0.0001, lens[i]);
      const frac = Math.max(0, Math.min(1, dist / len));
      const p0 = points[i];
      const p1 = points[i + 1];
      return {
        x: p0.x + (p1.x - p0.x) * frac,
        y: p0.y + (p1.y - p0.y) * frac,
        dx: (p1.x - p0.x) / len,
        dy: (p1.y - p0.y) / len
      };
    }
    dist -= lens[i];
  }
  const last = points[points.length - 1];
  return { x: last.x, y: last.y, dx: 1, dy: 0 };
}

/**
 * Renders shockwaves, collimated photon packets, and high-contrast two-tone particles.
 */
export function renderParticleSystem(ctx: CanvasRenderingContext2D, state: ParticleSystemState): void {
  // 1. Expanding optical diffraction shockwaves
  if (state.shockwaves.length > 0) {
    ctx.save();
    for (const sw of state.shockwaves) {
      const t = sw.life / sw.maxLife;
      const alpha = Math.max(0, (1 - t) * (1 - t));
      // Soft halo ring
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = alpha * 0.24;
      ctx.lineWidth = sw.lineWidth * 3.2;
      ctx.stroke();

      // Razor-crisp leading ring
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = alpha * 0.82;
      ctx.lineWidth = sw.lineWidth * (1 - t * 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. High-energy collimated photon packets with glowing comet wake
  if (state.packets.length > 0) {
    ctx.save();
    ctx.lineCap = "round";
    for (const pk of state.packets) {
      const head = samplePolyline(pk.points, pk.progress);
      const tailT = Math.max(0, pk.progress - 0.16);
      const tail = samplePolyline(pk.points, tailT);

      const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      grad.addColorStop(0, "rgba(255,255,255,0)");
      grad.addColorStop(0.55, pk.color);
      grad.addColorStop(1, "#ffffff");

      // Outer atmospheric glow along wake
      ctx.strokeStyle = pk.color;
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Crisp beam core
      ctx.strokeStyle = grad;
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Radiant photon head flare
      const flare = ctx.createRadialGradient(head.x, head.y, 0.5, head.x, head.y, 14);
      flare.addColorStop(0, "#ffffff");
      flare.addColorStop(0.32, pk.color);
      flare.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = flare;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 3. High-contrast two-tone particles (needles, embers, shards)
  if (state.particles.length > 0) {
    ctx.save();
    for (const p of state.particles) {
      const t = p.life / p.maxLife;
      const alpha = Math.max(0, 1 - Math.pow(t, 1.45));

      if (p.kind === "needle") {
        const spd = Math.hypot(p.vx, p.vy);
        const travelWindow = Math.min(0.135, p.life + 0.028);
        const streakLen = Math.max(8, Math.min(82, spd * travelWindow * (0.55 + alpha * 0.65)));
        const inv = spd > 0.001 ? 1 / spd : 0;
        const tx = p.x - p.vx * inv * streakLen;
        const ty = p.y - p.vy * inv * streakLen;

        const strokeColor = p.darkAccent ? "#27231d" : p.color;
        const grad = ctx.createLinearGradient(tx, ty, p.x, p.y);
        grad.addColorStop(0, "rgba(39, 35, 29, 0)");
        grad.addColorStop(0.65, strokeColor);
        grad.addColorStop(1, p.darkAccent ? p.secondaryColor : "#ffffff");

        ctx.globalAlpha = alpha * (p.darkAccent ? 0.82 : 0.94);
        ctx.strokeStyle = grad;
        ctx.lineWidth = p.size * (0.5 + alpha * 0.6);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();

        // Crisp glowing tip pinpoint on chromatic streaks
        if (!p.darkAccent && alpha > 0.35) {
          ctx.globalAlpha = alpha * 0.9;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (p.kind === "ember") {
        const r = p.size * (0.45 + alpha * 0.65);
        const halo = ctx.createRadialGradient(p.x, p.y, 0.3, p.x, p.y, r * 3.4);
        halo.addColorStop(0, "#ffffff");
        halo.addColorStop(0.3, p.color);
        halo.addColorStop(1, "rgba(255,255,255,0)");
        ctx.globalAlpha = alpha * 0.88;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 3.4, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.secondaryColor;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 0.75, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Tumbling precision diamond/rectangular ink shard
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.globalAlpha = alpha * 0.85;
        ctx.fillStyle = p.darkAccent ? "#2f2a23" : p.color;
        const sw = p.size * (0.55 + alpha * 0.45);
        const sh = sw * 0.55;
        ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
        ctx.restore();
      }
    }
    ctx.restore();
  }
}
