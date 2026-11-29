import type { AgyAcpPoolConfig } from "./agyAcpPool.js";

export const AGY_ACP_STRIPPED_ENV_KEYS = [
  "AGY_ACP_FORCE_FILE_STORAGE",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
  "GEMINI_HOME"
] as const;

const STRIPPED_ENV_KEY_SET = new Set<string>(
  AGY_ACP_STRIPPED_ENV_KEYS.map((key) => key.toUpperCase())
);

/**
 * Returns a sanitized copy of the host environment for spawning `agy.exe acp --stdio`.
 * Strips host-injected SSH / storage / home override variables case-insensitively
 * (important on Windows where env keys may vary in casing) while preserving normal
 * runtime variables such as PATH, LOCALAPPDATA, USERPROFILE, and APPDATA.
 */
export function buildSanitizedAgyAcpEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (STRIPPED_ENV_KEY_SET.has(key.toUpperCase())) {
      continue;
    }
    if (value !== undefined) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export type AgyAcpDaemonState = "stopped" | "starting" | "ready" | "restarting" | "degraded";

export interface AgyAcpLatencyBucket {
  count: number;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  lastMs: number | null;
}

export interface AgyAcpLatencyTelemetry {
  warmAcquireMs: AgyAcpLatencyBucket;
  coldAcquireMs: AgyAcpLatencyBucket;
  warmFirstContentMs: AgyAcpLatencyBucket;
  coldFirstContentMs: AgyAcpLatencyBucket;
}

const DEFAULT_LATENCY_WINDOW_SIZE = 64;

class RollingLatencySeries {
  private readonly samples: number[] = [];
  private totalCount = 0;
  private lastSample: number | null = null;

  constructor(private readonly maxSamples = DEFAULT_LATENCY_WINDOW_SIZE) {}

  record(valueMs: number): void {
    if (!Number.isFinite(valueMs) || valueMs < 0) return;
    const rounded = Math.round(valueMs);
    this.totalCount += 1;
    this.lastSample = rounded;
    if (this.samples.length >= this.maxSamples) {
      this.samples.shift();
    }
    this.samples.push(rounded);
  }

  snapshot(): AgyAcpLatencyBucket {
    if (this.samples.length === 0) {
      return {
        count: this.totalCount,
        avgMs: null,
        p50Ms: null,
        p95Ms: null,
        lastMs: this.lastSample
      };
    }
    const sorted = [...this.samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, item) => acc + item, 0);
    const avgMs = Math.round(sum / sorted.length);
    const p50Index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.5));
    const p95Index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.95));
    return {
      count: this.totalCount,
      avgMs,
      p50Ms: sorted[p50Index] ?? null,
      p95Ms: sorted[p95Index] ?? null,
      lastMs: this.lastSample
    };
  }

  reset(): void {
    this.samples.length = 0;
    this.totalCount = 0;
    this.lastSample = null;
  }
}

export function computeRespawnBackoffMs(
  consecutiveFailures: number,
  config: Pick<AgyAcpPoolConfig, "respawnInitialBackoffMs" | "respawnMaxBackoffMs" | "respawnJitterRatio">,
  randomFn: () => number = Math.random
): number {
  const attempt = Math.max(1, Math.floor(consecutiveFailures));
  const exponent = Math.min(20, attempt - 1);
  const baseDelay = Math.min(
    config.respawnMaxBackoffMs,
    config.respawnInitialBackoffMs * Math.pow(2, exponent)
  );
  const jitterRatio = Math.max(0, Math.min(0.5, config.respawnJitterRatio));
  if (jitterRatio === 0 || baseDelay <= 0) {
    return Math.max(0, Math.round(baseDelay));
  }
  const offset = (randomFn() * 2 - 1) * jitterRatio * baseDelay;
  return Math.max(0, Math.min(config.respawnMaxBackoffMs, Math.round(baseDelay + offset)));
}

export class AgyAcpDaemonHealthTracker {
  state: AgyAcpDaemonState = "stopped";
  startedAt: number | null = null;
  restartCount = 0;
  consecutiveFailures = 0;
  lastError: string | null = null;
  lastCrashAt: number | null = null;
  lastRestartRecoveryMs: number | null = null;
  lastHealthCheckAt: number | null = null;
  lastProbeAt: number | null = null;
  lastProbeLatencyMs: number | null = null;
  lastProbeOk: boolean | null = null;
  degradedProbeCount = 0;
  nextDegradedProbeAt: number | null = null;
  lastWarmupMs: number | null = null;
  totalRequests = 0;

  readonly warmAcquireMs = new RollingLatencySeries();
  readonly coldAcquireMs = new RollingLatencySeries();
  readonly warmFirstContentMs = new RollingLatencySeries();
  readonly coldFirstContentMs = new RollingLatencySeries();

  markStarting(isRestart: boolean): void {
    this.state = isRestart ? "restarting" : "starting";
  }

  markReady(now = Date.now()): void {
    this.state = "ready";
    this.startedAt = now;
    this.consecutiveFailures = 0;
    this.lastError = null;
    this.nextDegradedProbeAt = null;
    if (this.lastCrashAt !== null) {
      this.lastRestartRecoveryMs = Math.max(0, now - this.lastCrashAt);
      this.lastCrashAt = null;
    }
  }

  markUnexpectedFailure(errorMessage: string, willRespawn: boolean, circuitBreakerTripped: boolean, now = Date.now()): void {
    this.startedAt = null;
    this.lastError = errorMessage;
    this.consecutiveFailures += 1;
    if (this.lastCrashAt === null) {
      this.lastCrashAt = now;
    }
    if (circuitBreakerTripped) {
      this.state = "degraded";
    } else if (willRespawn) {
      this.state = "restarting";
    } else {
      this.state = "stopped";
    }
  }

  markStopped(): void {
    this.state = "stopped";
    this.startedAt = null;
    this.lastCrashAt = null;
    this.nextDegradedProbeAt = null;
  }

  recordHealthCheck(now = Date.now()): void {
    this.lastHealthCheckAt = now;
  }

  recordHealthProbeResult(ok: boolean, latencyMs?: number, now = Date.now()): void {
    this.lastProbeAt = now;
    this.lastProbeOk = ok;
    if (latencyMs !== undefined && Number.isFinite(latencyMs) && latencyMs >= 0) {
      this.lastProbeLatencyMs = Math.round(latencyMs);
    }
  }

  recordDegradedProbeScheduled(nextAt: number | null): void {
    this.nextDegradedProbeAt = nextAt;
  }

  recordDegradedProbeAttempt(): void {
    this.degradedProbeCount += 1;
    this.nextDegradedProbeAt = null;
  }

  recordWarmup(durationMs: number): void {
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      this.lastWarmupMs = Math.round(durationMs);
    }
  }

  recordRequestStarted(): void {
    this.totalRequests += 1;
  }

  recordAcquireLatency(poolHit: boolean, acquireMs: number): void {
    if (poolHit) {
      this.warmAcquireMs.record(acquireMs);
    } else {
      this.coldAcquireMs.record(acquireMs);
    }
  }

  recordFirstContent(poolHit: boolean, firstContentMs: number | undefined): void {
    if (firstContentMs === undefined) return;
    if (poolHit) {
      this.warmFirstContentMs.record(firstContentMs);
    } else {
      this.coldFirstContentMs.record(firstContentMs);
    }
  }

  getUptimeMs(isAlive: boolean, now = Date.now()): number {
    if (!isAlive || this.startedAt === null) return 0;
    return Math.max(0, now - this.startedAt);
  }

  getLatencySnapshot(): AgyAcpLatencyTelemetry {
    return {
      warmAcquireMs: this.warmAcquireMs.snapshot(),
      coldAcquireMs: this.coldAcquireMs.snapshot(),
      warmFirstContentMs: this.warmFirstContentMs.snapshot(),
      coldFirstContentMs: this.coldFirstContentMs.snapshot()
    };
  }

  resetAll(): void {
    this.state = "stopped";
    this.startedAt = null;
    this.restartCount = 0;
    this.consecutiveFailures = 0;
    this.lastError = null;
    this.lastCrashAt = null;
    this.lastRestartRecoveryMs = null;
    this.lastHealthCheckAt = null;
    this.lastProbeAt = null;
    this.lastProbeLatencyMs = null;
    this.lastProbeOk = null;
    this.degradedProbeCount = 0;
    this.nextDegradedProbeAt = null;
    this.lastWarmupMs = null;
    this.totalRequests = 0;
    this.warmAcquireMs.reset();
    this.coldAcquireMs.reset();
    this.warmFirstContentMs.reset();
    this.coldFirstContentMs.reset();
  }
}
