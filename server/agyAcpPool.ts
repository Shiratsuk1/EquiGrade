export interface AgyAcpPoolConfig {
  poolSize: number;
  sessionTtlMs: number;
  maxConcurrentReplenish: number;
  keepaliveIntervalMs: number;
  healthProbeTimeoutMs: number;
  degradedProbeIntervalMs: number;
  autoRespawn: boolean;
  respawnInitialBackoffMs: number;
  respawnMaxBackoffMs: number;
  respawnMaxConsecutiveFailures: number;
  respawnJitterRatio: number;
}

export type AgyAcpPoolConfigOverrides = Partial<AgyAcpPoolConfig>;

export interface AgyAcpPooledSession {
  sessionId: string;
  modelId?: string;
  createdAt: number;
  generation: number;
}

export interface AgyAcpAcquireMeta {
  poolHit: boolean;
  modelMatched: boolean;
  acquireMs: number;
  sessionId?: string;
}

export interface AgyAcpPoolTakeResult {
  session: AgyAcpPooledSession | null;
  matchedModel: boolean;
  expiredSessionIds: string[];
}

export interface AgyAcpPoolMetricsSnapshot {
  poolHits: number;
  poolExactModelHits: number;
  poolModelSwitchHits: number;
  poolMisses: number;
  hitRate: number;
  ttlEvictions: number;
}

const DEFAULT_POOL_SIZE = 3;
const MIN_POOL_SIZE = 1;
const MAX_POOL_SIZE = 8;

const DEFAULT_SESSION_TTL_MS = 5 * 60_000;
const MIN_ENV_SESSION_TTL_MS = 1_000;
const MAX_ENV_SESSION_TTL_MS = 60 * 60_000;

const DEFAULT_MAX_CONCURRENT_REPLENISH = 2;
const MIN_CONCURRENT_REPLENISH = 1;
const MAX_CONCURRENT_REPLENISH = 4;

const DEFAULT_KEEPALIVE_INTERVAL_MS = 30_000;
const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_DEGRADED_PROBE_INTERVAL_MS = 60_000;
const DEFAULT_RESPAWN_INITIAL_BACKOFF_MS = 500;
const DEFAULT_RESPAWN_MAX_BACKOFF_MS = 30_000;
const DEFAULT_RESPAWN_MAX_FAILURES = 5;
const DEFAULT_RESPAWN_JITTER_RATIO = 0.2;

function parseClampedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function parseBooleanEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no") {
    return false;
  }
  if (normalized === "1" || normalized === "true" || normalized === "on" || normalized === "yes") {
    return true;
  }
  return fallback;
}

export function resolveAgyAcpPoolConfig(
  overrides: AgyAcpPoolConfigOverrides | null = null,
  env: NodeJS.ProcessEnv = process.env
): AgyAcpPoolConfig {
  const isTestEnv = Boolean(env.VITEST) || env.NODE_ENV === "test";

  const envPoolSize = parseClampedInt(env.HENGZHUN_AGY_POOL_SIZE, DEFAULT_POOL_SIZE, MIN_POOL_SIZE, MAX_POOL_SIZE);
  const envSessionTtlMs = parseClampedInt(
    env.HENGZHUN_AGY_SESSION_TTL_MS,
    DEFAULT_SESSION_TTL_MS,
    MIN_ENV_SESSION_TTL_MS,
    MAX_ENV_SESSION_TTL_MS
  );
  const envMaxConcurrentReplenish = parseClampedInt(
    env.HENGZHUN_AGY_MAX_CONCURRENT_REPLENISH,
    DEFAULT_MAX_CONCURRENT_REPLENISH,
    MIN_CONCURRENT_REPLENISH,
    MAX_CONCURRENT_REPLENISH
  );
  const envKeepaliveIntervalMs = parseClampedInt(
    env.HENGZHUN_AGY_KEEPALIVE_INTERVAL_MS,
    isTestEnv ? 0 : DEFAULT_KEEPALIVE_INTERVAL_MS,
    0,
    10 * 60_000
  );
  const envHealthProbeTimeoutMs = parseClampedInt(
    env.HENGZHUN_AGY_HEALTH_PROBE_TIMEOUT_MS,
    DEFAULT_HEALTH_PROBE_TIMEOUT_MS,
    0,
    60_000
  );
  const envDegradedProbeIntervalMs = parseClampedInt(
    env.HENGZHUN_AGY_DEGRADED_PROBE_INTERVAL_MS,
    DEFAULT_DEGRADED_PROBE_INTERVAL_MS,
    0,
    30 * 60_000
  );
  const envAutoRespawn = parseBooleanEnv(env.HENGZHUN_AGY_AUTO_RESPAWN, true);
  const envRespawnInitialBackoffMs = parseClampedInt(
    env.HENGZHUN_AGY_RESPAWN_INITIAL_BACKOFF_MS,
    DEFAULT_RESPAWN_INITIAL_BACKOFF_MS,
    10,
    60_000
  );
  const envRespawnMaxBackoffMs = parseClampedInt(
    env.HENGZHUN_AGY_RESPAWN_MAX_BACKOFF_MS,
    DEFAULT_RESPAWN_MAX_BACKOFF_MS,
    envRespawnInitialBackoffMs,
    300_000
  );
  const envRespawnMaxFailures = parseClampedInt(
    env.HENGZHUN_AGY_RESPAWN_MAX_FAILURES,
    DEFAULT_RESPAWN_MAX_FAILURES,
    1,
    50
  );

  const poolSize = overrides?.poolSize !== undefined && Number.isFinite(overrides.poolSize)
    ? Math.max(MIN_POOL_SIZE, Math.min(MAX_POOL_SIZE, Math.floor(overrides.poolSize)))
    : envPoolSize;

  const sessionTtlMs = overrides?.sessionTtlMs !== undefined && Number.isFinite(overrides.sessionTtlMs)
    ? Math.max(10, Math.floor(overrides.sessionTtlMs))
    : envSessionTtlMs;

  const rawMaxConcurrentReplenish =
    overrides?.maxConcurrentReplenish !== undefined && Number.isFinite(overrides.maxConcurrentReplenish)
      ? Math.max(MIN_CONCURRENT_REPLENISH, Math.min(MAX_CONCURRENT_REPLENISH, Math.floor(overrides.maxConcurrentReplenish)))
      : envMaxConcurrentReplenish;
  const maxConcurrentReplenish = Math.min(poolSize, rawMaxConcurrentReplenish);

  const keepaliveIntervalMs =
    overrides?.keepaliveIntervalMs !== undefined && Number.isFinite(overrides.keepaliveIntervalMs)
      ? Math.max(0, Math.floor(overrides.keepaliveIntervalMs))
      : envKeepaliveIntervalMs;

  const healthProbeTimeoutMs =
    overrides?.healthProbeTimeoutMs !== undefined && Number.isFinite(overrides.healthProbeTimeoutMs)
      ? Math.max(0, Math.floor(overrides.healthProbeTimeoutMs))
      : envHealthProbeTimeoutMs;

  const degradedProbeIntervalMs =
    overrides?.degradedProbeIntervalMs !== undefined && Number.isFinite(overrides.degradedProbeIntervalMs)
      ? Math.max(0, Math.floor(overrides.degradedProbeIntervalMs))
      : envDegradedProbeIntervalMs;

  const autoRespawn = overrides?.autoRespawn !== undefined ? Boolean(overrides.autoRespawn) : envAutoRespawn;

  const respawnInitialBackoffMs =
    overrides?.respawnInitialBackoffMs !== undefined && Number.isFinite(overrides.respawnInitialBackoffMs)
      ? Math.max(1, Math.floor(overrides.respawnInitialBackoffMs))
      : envRespawnInitialBackoffMs;

  const respawnMaxBackoffMs =
    overrides?.respawnMaxBackoffMs !== undefined && Number.isFinite(overrides.respawnMaxBackoffMs)
      ? Math.max(respawnInitialBackoffMs, Math.floor(overrides.respawnMaxBackoffMs))
      : Math.max(respawnInitialBackoffMs, envRespawnMaxBackoffMs);

  const respawnMaxConsecutiveFailures =
    overrides?.respawnMaxConsecutiveFailures !== undefined && Number.isFinite(overrides.respawnMaxConsecutiveFailures)
      ? Math.max(1, Math.floor(overrides.respawnMaxConsecutiveFailures))
      : envRespawnMaxFailures;

  const respawnJitterRatio =
    overrides?.respawnJitterRatio !== undefined && Number.isFinite(overrides.respawnJitterRatio)
      ? Math.max(0, Math.min(0.5, overrides.respawnJitterRatio))
      : DEFAULT_RESPAWN_JITTER_RATIO;

  return {
    poolSize,
    sessionTtlMs,
    maxConcurrentReplenish,
    keepaliveIntervalMs,
    healthProbeTimeoutMs,
    degradedProbeIntervalMs,
    autoRespawn,
    respawnInitialBackoffMs,
    respawnMaxBackoffMs,
    respawnMaxConsecutiveFailures,
    respawnJitterRatio
  };
}

interface InFlightSlotRecord {
  generation: number;
  sessionId?: string;
}

export class AgyAcpSessionPool {
  private readonly slots: AgyAcpPooledSession[] = [];
  private readonly inFlight = new Map<symbol, InFlightSlotRecord>();

  private poolHits = 0;
  private poolExactModelHits = 0;
  private poolModelSwitchHits = 0;
  private poolMisses = 0;
  private ttlEvictions = 0;

  /**
   * Evicts stale slots: drops wrong-generation entries silently, removes TTL-expired
   * entries of the current generation, increments `ttlEvictions`, and returns their
   * session IDs so the caller can close them in the background.
   */
  evictExpired(currentGeneration: number, ttlMs: number, now = Date.now()): string[] {
    const expiredSessionIds: string[] = [];
    for (let i = this.slots.length - 1; i >= 0; i -= 1) {
      const slot = this.slots[i]!;
      if (slot.generation !== currentGeneration) {
        this.slots.splice(i, 1);
        continue;
      }
      if (now - slot.createdAt > ttlMs) {
        this.slots.splice(i, 1);
        this.ttlEvictions += 1;
        expiredSessionIds.push(slot.sessionId);
      }
    }
    return expiredSessionIds;
  }

  /**
   * Atomically (synchronously) takes one fresh pooled session.
   * Prefers an exact `modelId` match (FIFO); falls back to any fresh slot (FIFO).
   * Never shares a slot across concurrent callers.
   */
  take(
    preferredModelId: string | undefined,
    currentGeneration: number,
    ttlMs: number,
    now = Date.now()
  ): AgyAcpPoolTakeResult {
    const expiredSessionIds = this.evictExpired(currentGeneration, ttlMs, now);
    const normalizedPreferred = preferredModelId?.trim() || undefined;

    if (normalizedPreferred) {
      const exactIndex = this.slots.findIndex((slot) => slot.modelId === normalizedPreferred);
      if (exactIndex >= 0) {
        const [session] = this.slots.splice(exactIndex, 1);
        this.poolHits += 1;
        this.poolExactModelHits += 1;
        return { session: session!, matchedModel: true, expiredSessionIds };
      }
    }

    if (this.slots.length > 0) {
      const session = this.slots.shift()!;
      const matchedModel = Boolean(normalizedPreferred && session.modelId === normalizedPreferred);
      this.poolHits += 1;
      if (matchedModel) {
        this.poolExactModelHits += 1;
      } else {
        this.poolModelSwitchHits += 1;
      }
      return { session, matchedModel, expiredSessionIds };
    }

    this.poolMisses += 1;
    return { session: null, matchedModel: false, expiredSessionIds };
  }

  registerInFlight(token: symbol, generation: number): void {
    this.inFlight.set(token, { generation });
  }

  setInFlightSessionId(token: symbol, sessionId: string): void {
    const record = this.inFlight.get(token);
    if (record) {
      record.sessionId = sessionId;
    }
  }

  unregisterInFlight(token: symbol): void {
    this.inFlight.delete(token);
  }

  hasReadySessionId(sessionId: string): boolean {
    return this.slots.some((slot) => slot.sessionId === sessionId);
  }

  tryStore(session: AgyAcpPooledSession, maxSize: number): "stored" | "duplicate" | "full" {
    if (this.hasReadySessionId(session.sessionId)) {
      return "duplicate";
    }
    if (this.slots.length >= maxSize) {
      return "full";
    }
    this.slots.push(session);
    return "stored";
  }

  getReadyCount(currentGeneration: number, ttlMs: number, now = Date.now()): number {
    let count = 0;
    for (const slot of this.slots) {
      if (slot.generation === currentGeneration && now - slot.createdAt <= ttlMs) {
        count += 1;
      }
    }
    return count;
  }

  getInFlightCount(currentGeneration?: number): number {
    if (currentGeneration === undefined) {
      return this.inFlight.size;
    }
    let count = 0;
    for (const record of this.inFlight.values()) {
      if (record.generation === currentGeneration) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Collects all pooled + in-flight session IDs belonging to `currentGeneration`
   * so graceful shutdown can send best-effort `session/close` to each of them,
   * and clears all runtime pool state.
   */
  drainRuntimeSessionIds(currentGeneration: number): string[] {
    const ids = new Set<string>();
    for (const slot of this.slots) {
      if (slot.generation === currentGeneration && slot.sessionId) {
        ids.add(slot.sessionId);
      }
    }
    for (const record of this.inFlight.values()) {
      if (record.generation === currentGeneration && record.sessionId) {
        ids.add(record.sessionId);
      }
    }
    this.slots.length = 0;
    this.inFlight.clear();
    return [...ids];
  }

  clearRuntimeState(): void {
    this.slots.length = 0;
    this.inFlight.clear();
  }

  getMetricsSnapshot(): AgyAcpPoolMetricsSnapshot {
    const totalLookups = this.poolHits + this.poolMisses;
    const hitRate = totalLookups > 0
      ? Math.round((this.poolHits / totalLookups) * 10_000) / 10_000
      : 0;
    return {
      poolHits: this.poolHits,
      poolExactModelHits: this.poolExactModelHits,
      poolModelSwitchHits: this.poolModelSwitchHits,
      poolMisses: this.poolMisses,
      hitRate,
      ttlEvictions: this.ttlEvictions
    };
  }

  resetMetrics(): void {
    this.poolHits = 0;
    this.poolExactModelHits = 0;
    this.poolModelSwitchHits = 0;
    this.poolMisses = 0;
    this.ttlEvictions = 0;
  }
}
