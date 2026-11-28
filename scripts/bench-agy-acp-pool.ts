import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agyClient from "../server/agyAcpClient.js";
import type {
  AgyAcpStructuredAttemptResult
} from "../server/agyAcpClient.js";

type BenchMode = "before" | "after";

interface AgyProcessInfo {
  pid: number;
  parentPid: number;
  commandLine: string;
}

interface RequestMeasurement {
  label: string;
  idx: number;
  ok: boolean;
  validJson: boolean;
  parsedValue?: unknown;
  error?: string;
  wallMs: number;
  durationMs?: number;
  responseHeadersMs?: number;
  firstContentMs?: number;
  streamDurationMs?: number;
  streamEventCount?: number;
  resolvedModel?: string;
  usage?: AgyAcpStructuredAttemptResult["usage"];
  acquireMeta?: Record<string, unknown>;
}

interface LatencySummary {
  count: number;
  successCount: number;
  minMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  meanMs: number | null;
}

const POLLUTED_ENV_KEYS = [
  "AGY_ACP_FORCE_FILE_STORAGE",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
  "GEMINI_HOME"
] as const;

const INJECTED_POLLUTION_VALUES: Record<(typeof POLLUTED_ENV_KEYS)[number], string> = {
  AGY_ACP_FORCE_FILE_STORAGE: "1",
  SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
  SSH_CLIENT: "127.0.0.1 0 22",
  SSH_TTY: "/dev/pts/0",
  GEMINI_HOME: "C:\\Users\\Yumemizuki\\.t3\\bench-polluted-gemini-home"
};

const BENCH_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["ok", "n"],
  properties: {
    ok: { type: "boolean", const: true },
    n: { type: "integer", minimum: 0 }
  }
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseCliArgs(argv: string[]): {
  mode: BenchMode;
  model: string;
  timeoutMs: number;
  outPath?: string;
  sequentialCount: number;
  burstSize: number;
  settleMs: number;
} {
  let mode: BenchMode = "before";
  let model = "gemini-4-neon-low";
  let timeoutMs = 45_000;
  let outPath: string | undefined;
  let sequentialCount = 3;
  let burstSize = 3;
  let settleMs = 3_000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) {
      const v = argv[++i];
      if (v !== "before" && v !== "after") {
        throw new Error(`Invalid --mode "${v}", expected "before" or "after"`);
      }
      mode = v;
    } else if (arg === "--model" && argv[i + 1]) {
      model = argv[++i];
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      timeoutMs = Number(argv[++i]);
    } else if (arg === "--out" && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === "--seq" && argv[i + 1]) {
      sequentialCount = Number(argv[++i]);
    } else if (arg === "--burst" && argv[i + 1]) {
      burstSize = Number(argv[++i]);
    } else if (arg === "--settle-ms" && argv[i + 1]) {
      settleMs = Number(argv[++i]);
    }
  }

  return { mode, model, timeoutMs, outPath, sequentialCount, burstSize, settleMs };
}

function listHengzhunAgyProcesses(): AgyProcessInfo[] {
  if (process.platform !== "win32") {
    return [];
  }
  const psScript = [
    "$procs = Get-CimInstance Win32_Process -Filter \"Name='agy.exe'\" | Where-Object { $_.CommandLine -like '*hengzhun-agy*' } | Select-Object ProcessId,ParentProcessId,CommandLine;",
    "if ($null -eq $procs) { '[]' } else { @($procs) | ConvertTo-Json -Compress }"
  ].join(" ");
  try {
    const raw = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 }
    ).trim();
    if (!raw || raw === "[]") return [];
    const parsed = JSON.parse(raw) as unknown;
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const results: AgyProcessInfo[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const rec = row as { ProcessId?: unknown; ParentProcessId?: unknown; CommandLine?: unknown };
      if (typeof rec.ProcessId !== "number") continue;
      results.push({
        pid: rec.ProcessId,
        parentPid: typeof rec.ParentProcessId === "number" ? rec.ParentProcessId : -1,
        commandLine: typeof rec.CommandLine === "string" ? rec.CommandLine : ""
      });
    }
    return results;
  } catch (error) {
    console.warn(`[bench] Failed to inspect Win32_Process: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

function getOwnedHengzhunAgyProcesses(preRunExternalPids: ReadonlySet<number>): {
  owned: AgyProcessInfo[];
  unexpectedNew: AgyProcessInfo[];
  allHengzhun: AgyProcessInfo[];
} {
  const allHengzhun = listHengzhunAgyProcesses();
  const owned = allHengzhun.filter((p) => p.parentPid === process.pid);
  const unexpectedNew = allHengzhun.filter((p) => p.parentPid !== process.pid && !preRunExternalPids.has(p.pid));
  return { owned, unexpectedNew, allHengzhun };
}

function forceKillPid(pid: number): { method: string; killed: boolean; error?: string } {
  try {
    process.kill(pid, "SIGKILL");
    return { method: "process.kill(SIGKILL)", killed: true };
  } catch (err) {
    if (process.platform === "win32") {
      try {
        execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", `Stop-Process -Id ${pid} -Force -ErrorAction Stop`],
          { encoding: "utf8", windowsHide: true, timeout: 10_000 }
        );
        return { method: "Stop-Process -Force", killed: true };
      } catch (psErr) {
        return {
          method: "Stop-Process -Force",
          killed: false,
          error: psErr instanceof Error ? psErr.message : String(psErr)
        };
      }
    }
    return {
      method: "process.kill(SIGKILL)",
      killed: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return roundMs(sorted[low]);
  const weight = rank - low;
  return roundMs(sorted[low] + (sorted[high] - sorted[low]) * weight);
}

function summarizeLatency(values: Array<number | undefined>, totalCount: number): LatencySummary {
  const valid = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) {
    return {
      count: totalCount,
      successCount: 0,
      minMs: null,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      meanMs: null
    };
  }
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return {
    count: totalCount,
    successCount: valid.length,
    minMs: roundMs(Math.min(...valid)),
    p50Ms: percentile(valid, 50),
    p95Ms: percentile(valid, 95),
    maxMs: roundMs(Math.max(...valid)),
    meanMs: roundMs(sum / valid.length)
  };
}

function getOptionalDaemonStatus(): Record<string, unknown> | null {
  const fn = (agyClient as Record<string, unknown>).getAgyAcpDaemonStatus;
  if (typeof fn !== "function") return null;
  try {
    return (fn as () => Record<string, unknown>)();
  } catch {
    return null;
  }
}

function extractPoolStats(status: Record<string, unknown> | null): {
  state?: string;
  pid?: number | null;
  generation?: number;
  restartCount?: number;
  targetSize?: number;
  readyCount?: number;
  inFlightReplenishCount?: number;
  activeSessionCount?: number;
  poolHits?: number;
  poolExactModelHits?: number;
  poolModelSwitchHits?: number;
  poolMisses?: number;
  hitRate?: number;
} | null {
  if (!status || typeof status !== "object") return null;
  const daemon = (status.daemon && typeof status.daemon === "object"
    ? status.daemon
    : status) as Record<string, unknown>;
  const pool = (status.pool && typeof status.pool === "object"
    ? status.pool
    : status) as Record<string, unknown>;
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  return {
    state: str(daemon.state ?? status.state),
    pid: typeof daemon.pid === "number" ? daemon.pid : typeof status.pid === "number" ? status.pid : null,
    generation: num(daemon.generation ?? status.generation),
    restartCount: num(daemon.restartCount ?? status.restartCount),
    targetSize: num(pool.targetSize ?? status.targetSize),
    readyCount: num(pool.readyCount ?? status.readyCount),
    inFlightReplenishCount: num(pool.inFlightReplenishCount ?? status.inFlightReplenishCount),
    activeSessionCount: num(pool.activeSessionCount ?? status.activeSessionCount),
    poolHits: num(pool.poolHits ?? status.poolHits),
    poolExactModelHits: num(pool.poolExactModelHits ?? status.poolExactModelHits),
    poolModelSwitchHits: num(pool.poolModelSwitchHits ?? status.poolModelSwitchHits),
    poolMisses: num(pool.poolMisses ?? status.poolMisses),
    hitRate: num(pool.hitRate ?? status.hitRate)
  };
}

function snapshotPollutedEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const key of POLLUTED_ENV_KEYS) {
    out[key] = process.env[key];
  }
  return out;
}

function injectPollutedEnv(): void {
  for (const key of POLLUTED_ENV_KEYS) {
    if (!process.env[key]) {
      process.env[key] = INJECTED_POLLUTION_VALUES[key];
    }
  }
}

function stripPollutedEnv(): void {
  for (const key of POLLUTED_ENV_KEYS) {
    delete process.env[key];
  }
}

async function runStructuredProbe(
  label: string,
  idx: number,
  model: string,
  timeoutMs: number
): Promise<RequestMeasurement> {
  const startedAt = performance.now();
  try {
    const result = await agyClient.callAgyAcpStructuredAttempt({
      model,
      reasoningEffort: "low",
      system: "Return strictly the requested JSON object with no markdown fences or extra text.",
      prompt: `Return exactly {"ok":true,"n":${idx}}.`,
      schemaName: "BenchEcho",
      schema: BENCH_SCHEMA,
      timeoutMs
    });
    const wallMs = roundMs(performance.now() - startedAt);
    let parsedValue: unknown;
    let validJson = false;
    try {
      const trimmed = result.content.trim().replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      parsedValue = JSON.parse(trimmed);
      const violations = agyClient.validateStrictJsonSchema(parsedValue, BENCH_SCHEMA);
      validJson = violations.length === 0
        && typeof parsedValue === "object"
        && parsedValue !== null
        && (parsedValue as { ok?: unknown; n?: unknown }).ok === true
        && (parsedValue as { ok?: unknown; n?: unknown }).n === idx;
    } catch {
      validJson = false;
    }
    const acquireMeta = (result as unknown as { acquireMeta?: Record<string, unknown> }).acquireMeta;
    return {
      label,
      idx,
      ok: true,
      validJson,
      parsedValue,
      wallMs,
      durationMs: result.durationMs,
      responseHeadersMs: result.responseHeadersMs,
      firstContentMs: result.firstContentMs,
      streamDurationMs: result.streamDurationMs,
      streamEventCount: result.streamEventCount,
      resolvedModel: result.resolvedModel,
      usage: result.usage,
      ...(acquireMeta ? { acquireMeta } : {})
    };
  } catch (error) {
    return {
      label,
      idx,
      ok: false,
      validJson: false,
      error: error instanceof Error ? error.message : String(error),
      wallMs: roundMs(performance.now() - startedAt)
    };
  }
}

async function waitForPoolReady(
  minReady: number,
  maxWaitMs: number
): Promise<{ reached: boolean; waitedMs: number; status: Record<string, unknown> | null }> {
  const start = performance.now();
  while (performance.now() - start < maxWaitMs) {
    const status = getOptionalDaemonStatus();
    const stats = extractPoolStats(status);
    if (!stats) {
      return { reached: false, waitedMs: roundMs(performance.now() - start), status: null };
    }
    const target = stats.targetSize ?? minReady;
    const needed = Math.min(minReady, target);
    if (stats.state === "ready" && (stats.readyCount ?? 0) >= needed && (stats.inFlightReplenishCount ?? 0) === 0) {
      return { reached: true, waitedMs: roundMs(performance.now() - start), status };
    }
    await sleep(100);
  }
  return {
    reached: false,
    waitedMs: roundMs(performance.now() - start),
    status: getOptionalDaemonStatus()
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const rawShellEnv = snapshotPollutedEnv();
  const preRunProcs = listHengzhunAgyProcesses();
  const preRunExternalPids = new Set(preRunProcs.map((p) => p.pid));

  const hasStatusApi = typeof (agyClient as Record<string, unknown>).getAgyAcpDaemonStatus === "function";
  const hasSanitizerApi = typeof (agyClient as Record<string, unknown>).buildSanitizedAgyAcpEnv === "function";

  console.log(`[bench] Mode=${args.mode} | Model=${args.model} | PID=${process.pid}`);
  console.log(`[bench] Exports detected: getAgyAcpDaemonStatus=${hasStatusApi}, buildSanitizedAgyAcpEnv=${hasSanitizerApi}`);
  console.log(`[bench] Pre-existing external .hengzhun-agy PIDs (will NEVER be touched): [${[...preRunExternalPids].join(", ")}]`);
  console.log(`[bench] Raw shell polluted env:`, JSON.stringify(rawShellEnv));

  const report: Record<string, unknown> = {
    meta: {
      timestamp: new Date().toISOString(),
      mode: args.mode,
      model: args.model,
      timeoutMs: args.timeoutMs,
      sequentialCount: args.sequentialCount,
      burstSize: args.burstSize,
      settleMs: args.settleMs,
      benchPid: process.pid,
      hasStatusApi,
      hasSanitizerApi,
      rawShellEnv,
      preRunExternalHengzhunPids: [...preRunExternalPids]
    }
  };

  try {
    // -------------------------------------------------------------------------
    // Stage 1: Env Pollution Auth Probe
    // -------------------------------------------------------------------------
    console.log("\n=== Stage 1: Env Pollution Auth Probe ===");
    injectPollutedEnv();
    const pollutedEnvUsed = snapshotPollutedEnv();
    const probeResult = await runStructuredProbe("env-pollution-probe", 0, args.model, args.timeoutMs);
    const probeStatus = getOptionalDaemonStatus();
    console.log(
      `[bench] Stage 1 result: ok=${probeResult.ok}, validJson=${probeResult.validJson}, wallMs=${probeResult.wallMs}`
      + (probeResult.error ? `, error=${probeResult.error}` : `, resolvedModel=${probeResult.resolvedModel}`)
    );

    agyClient.shutdownAgyAcpDaemon();
    await sleep(1_200);
    const afterStage1Procs = getOwnedHengzhunAgyProcesses(preRunExternalPids);
    report.stage1_env_pollution_probe = {
      pollutedEnvUsed,
      result: probeResult,
      statusBeforeShutdown: probeStatus,
      ownedRemainingAfterShutdown: afterStage1Procs.owned.map((p) => p.pid),
      unexpectedNewRemainingAfterShutdown: afterStage1Procs.unexpectedNew.map((p) => p.pid)
    };

    // Configure parent env for Stages 2-6
    let runnerSanitizedForBeforeBaseline = false;
    if (args.mode === "before") {
      stripPollutedEnv();
      runnerSanitizedForBeforeBaseline = true;
      console.log("[bench] Mode=before: stripped 5 polluted env vars in runner ONLY for baseline latency/concurrency/recovery measurement.");
    } else {
      injectPollutedEnv();
      console.log("[bench] Mode=after: KEEPING all 5 polluted env vars injected in parent process for Stages 2-6 to prove in-client sanitization.");
    }

    // -------------------------------------------------------------------------
    // Stage 2: Daemon Warmup Latency
    // -------------------------------------------------------------------------
    console.log("\n=== Stage 2: Daemon Warmup Latency ===");
    const warmupStart = performance.now();
    const warmupOk = await agyClient.warmupAgyAcpDaemon();
    const warmupCallMs = roundMs(performance.now() - warmupStart);
    const statusRightAfterWarmup = getOptionalDaemonStatus();
    let poolFullReadyWaitMs: number | null = null;
    let statusAfterPoolReady: Record<string, unknown> | null = statusRightAfterWarmup;

    if (hasStatusApi) {
      const targetSize = extractPoolStats(statusRightAfterWarmup)?.targetSize ?? args.burstSize;
      const waitRes = await waitForPoolReady(targetSize, 20_000);
      poolFullReadyWaitMs = roundMs(performance.now() - warmupStart);
      statusAfterPoolReady = waitRes.status;
    }

    const afterWarmupProcs = getOwnedHengzhunAgyProcesses(preRunExternalPids);
    const daemonPidAfterWarmup = afterWarmupProcs.owned[0]?.pid ?? extractPoolStats(statusAfterPoolReady)?.pid ?? null;
    console.log(
      `[bench] Stage 2 warmupOk=${warmupOk}, warmupCallMs=${warmupCallMs}ms`
      + (poolFullReadyWaitMs !== null ? `, poolFullReadyTotalMs=${poolFullReadyWaitMs}ms` : "")
      + `, daemonPid=${daemonPidAfterWarmup}`
    );

    report.stage2_warmup = {
      runnerSanitizedForBeforeBaseline,
      parentEnvDuringBenchmark: snapshotPollutedEnv(),
      warmupOk,
      warmupCallMs,
      poolFullReadyTotalMs: poolFullReadyWaitMs,
      daemonPid: daemonPidAfterWarmup,
      ownedProcessCount: afterWarmupProcs.owned.length,
      statusRightAfterWarmup,
      statusAfterPoolReady
    };

    // -------------------------------------------------------------------------
    // Stage 3: 1-Concurrency Sequential Warm Requests
    // -------------------------------------------------------------------------
    console.log("\n=== Stage 3: 1-Concurrency Sequential Warm Requests ===");
    const seqResults: RequestMeasurement[] = [];
    const seqStatusBefore = getOptionalDaemonStatus();
    for (let i = 1; i <= args.sequentialCount; i += 1) {
      if (i > 1) {
        if (hasStatusApi) {
          await waitForPoolReady(1, 10_000);
        }
        await sleep(args.settleMs);
      }
      const res = await runStructuredProbe(`seq-${i}`, i, args.model, args.timeoutMs);
      seqResults.push(res);
      console.log(
        `[bench] seq-${i}: ok=${res.ok}, validJson=${res.validJson}, durationMs=${res.durationMs}, `
        + `headersMs=${res.responseHeadersMs}, ttftMs=${res.firstContentMs}, acquireMeta=${JSON.stringify(res.acquireMeta ?? null)}`
      );
    }
    const seqStatusAfter = getOptionalDaemonStatus();

    report.stage3_sequential_warm = {
      interRequestSettleMs: args.settleMs,
      requests: seqResults,
      durationSummary: summarizeLatency(seqResults.map((r) => r.durationMs), seqResults.length),
      ttftSummary: summarizeLatency(seqResults.map((r) => r.firstContentMs), seqResults.length),
      headersSummary: summarizeLatency(seqResults.map((r) => r.responseHeadersMs), seqResults.length),
      statusBefore: seqStatusBefore,
      statusAfter: seqStatusAfter
    };

    // -------------------------------------------------------------------------
    // Stage 4: 3-Concurrency Burst
    // -------------------------------------------------------------------------
    console.log(`\n=== Stage 4: ${args.burstSize}-Concurrency Burst ===`);
    let burstSettleWaitedMs = 0;
    if (hasStatusApi) {
      const waitRes = await waitForPoolReady(args.burstSize, 20_000);
      burstSettleWaitedMs = waitRes.waitedMs;
    } else {
      const s = performance.now();
      await sleep(args.settleMs);
      burstSettleWaitedMs = roundMs(performance.now() - s);
    }
    const burstStatusBefore = getOptionalDaemonStatus();
    const burstStatsBefore = extractPoolStats(burstStatusBefore);

    const burstStart = performance.now();
    const burstResults = await Promise.all(
      Array.from({ length: args.burstSize }, (_, index) =>
        runStructuredProbe(`burst-${index + 1}`, 100 + index + 1, args.model, args.timeoutMs)
      )
    );
    const burstWallMs = roundMs(performance.now() - burstStart);
    const burstStatusAfter = getOptionalDaemonStatus();
    const burstStatsAfter = extractPoolStats(burstStatusAfter);

    let burstPoolHits: number | null = null;
    let burstPoolExactModelHits: number | null = null;
    let burstPoolMisses: number | null = null;
    let burstHitRate: number | null = null;

    if (burstResults.every((r) => r.acquireMeta && typeof r.acquireMeta.poolHit === "boolean")) {
      burstPoolHits = burstResults.filter((r) => r.acquireMeta?.poolHit === true).length;
      burstPoolExactModelHits = burstResults.filter(
        (r) => r.acquireMeta?.poolHit === true && r.acquireMeta?.modelMatched === true
      ).length;
      burstPoolMisses = burstResults.length - burstPoolHits;
      burstHitRate = roundMs((burstPoolHits / burstResults.length) * 100);
    } else if (
      burstStatsBefore?.poolHits !== undefined
      && burstStatsAfter?.poolHits !== undefined
      && burstStatsBefore?.poolMisses !== undefined
      && burstStatsAfter?.poolMisses !== undefined
    ) {
      burstPoolHits = burstStatsAfter.poolHits - burstStatsBefore.poolHits;
      burstPoolMisses = burstStatsAfter.poolMisses - burstStatsBefore.poolMisses;
      const total = burstPoolHits + burstPoolMisses;
      burstHitRate = total > 0 ? roundMs((burstPoolHits / total) * 100) : null;
    }

    for (const r of burstResults) {
      console.log(
        `[bench] ${r.label}: ok=${r.ok}, validJson=${r.validJson}, durationMs=${r.durationMs}, `
        + `headersMs=${r.responseHeadersMs}, ttftMs=${r.firstContentMs}, acquireMeta=${JSON.stringify(r.acquireMeta ?? null)}`
      );
    }
    console.log(
      `[bench] Burst wallMs=${burstWallMs}ms, poolHits=${burstPoolHits ?? "n/a (baseline single-slot max 1/3)"}, `
      + `hitRate=${burstHitRate !== null ? `${burstHitRate}%` : "n/a"}`
    );

    report.stage4_concurrency_burst = {
      burstSize: args.burstSize,
      preBurstSettleWaitedMs: burstSettleWaitedMs,
      burstWallMs,
      requests: burstResults,
      durationSummary: summarizeLatency(burstResults.map((r) => r.durationMs), burstResults.length),
      ttftSummary: summarizeLatency(burstResults.map((r) => r.firstContentMs), burstResults.length),
      headersSummary: summarizeLatency(burstResults.map((r) => r.responseHeadersMs), burstResults.length),
      poolHits: burstPoolHits,
      poolExactModelHits: burstPoolExactModelHits,
      poolMisses: burstPoolMisses,
      poolHitRatePct: burstHitRate,
      statusBefore: burstStatusBefore,
      statusAfter: burstStatusAfter
    };

    // -------------------------------------------------------------------------
    // Stage 5: SIGKILL Crash & Auto-Recovery Test
    // -------------------------------------------------------------------------
    console.log("\n=== Stage 5: SIGKILL Crash & Auto-Recovery Test ===");
    if (hasStatusApi) {
      await waitForPoolReady(1, 15_000);
    } else {
      await sleep(2_000);
    }

    const preKillStatus = getOptionalDaemonStatus();
    const preKillStats = extractPoolStats(preKillStatus);
    const preKillProcs = getOwnedHengzhunAgyProcesses(preRunExternalPids);
    const preKillPid = preKillProcs.owned[0]?.pid ?? preKillStats?.pid ?? null;

    if (!preKillPid) {
      throw new Error("Stage 5 aborted: unable to locate owned .hengzhun-agy child PID before SIGKILL");
    }
    console.log(`[bench] Killing owned .hengzhun-agy PID=${preKillPid} (generation=${preKillStats?.generation ?? "n/a"})`);

    const killStart = performance.now();
    const killResult = forceKillPid(preKillPid);
    let deadConfirmedMs: number | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (!isPidAlive(preKillPid)) {
        deadConfirmedMs = roundMs(performance.now() - killStart);
        break;
      }
      await sleep(50);
    }
    console.log(`[bench] Kill result: ${JSON.stringify(killResult)}, deadConfirmedMs=${deadConfirmedMs}ms`);

    if (!hasStatusApi) {
      // Before baseline: verify NO background auto-respawn while idle, then measure passive recovery on next request
      await sleep(1_500);
      const idleProcsAfterKill = getOwnedHengzhunAgyProcesses(preRunExternalPids);
      const autoRespawnedWhileIdle = idleProcsAfterKill.owned.length > 0;
      console.log(`[bench] Baseline idle check after 1500ms: autoRespawnedWhileIdle=${autoRespawnedWhileIdle}`);

      const passiveStart = performance.now();
      const recoveryReq = await runStructuredProbe("recovery-passive", 201, args.model, args.timeoutMs);
      const passiveRecoveryWallMs = roundMs(performance.now() - passiveStart);
      const postRecoveryProcs = getOwnedHengzhunAgyProcesses(preRunExternalPids);
      const postRecoveryPid = postRecoveryProcs.owned[0]?.pid ?? null;
      console.log(
        `[bench] Passive recovery request: ok=${recoveryReq.ok}, wallMs=${passiveRecoveryWallMs}ms, `
        + `durationMs=${recoveryReq.durationMs}, ttftMs=${recoveryReq.firstContentMs}, newPid=${postRecoveryPid}`
      );

      report.stage5_sigkill_recovery = {
        preKillPid,
        killResult,
        deadConfirmedMs,
        autoRespawnedWhileIdle,
        autoDaemonReadyMs: null,
        autoPoolFirstSlotReadyMs: null,
        autoPoolFullReadyMs: null,
        postRecoveryPid,
        pidChanged: postRecoveryPid !== null && postRecoveryPid !== preKillPid,
        recoveryRequest: recoveryReq,
        passiveRecoveryWallMs
      };
    } else {
      // After mode: wait WITHOUT sending any user request to prove background auto-respawn + pool replenish
      const preGen = preKillStats?.generation ?? 0;
      const preRestarts = preKillStats?.restartCount ?? 0;
      const targetSize = preKillStats?.targetSize ?? args.burstSize;

      let autoDaemonReadyMs: number | null = null;
      let autoPoolFirstSlotReadyMs: number | null = null;
      let autoPoolFullReadyMs: number | null = null;
      let recoveredStatus: Record<string, unknown> | null = null;

      while (performance.now() - killStart < 30_000) {
        const st = getOptionalDaemonStatus();
        const stats = extractPoolStats(st);
        const nowElapsed = roundMs(performance.now() - killStart);
        const respawned = Boolean(
          stats
          && stats.state === "ready"
          && ((stats.generation ?? 0) > preGen || (stats.restartCount ?? 0) > preRestarts)
          && stats.pid !== null
          && stats.pid !== preKillPid
        );
        if (respawned) {
          recoveredStatus = st;
          if (autoDaemonReadyMs === null) {
            autoDaemonReadyMs = nowElapsed;
            console.log(`[bench] Auto-respawn daemon ready in ${autoDaemonReadyMs}ms (pid=${stats?.pid}, gen=${stats?.generation}, restarts=${stats?.restartCount})`);
          }
          if (autoPoolFirstSlotReadyMs === null && (stats?.readyCount ?? 0) >= 1) {
            autoPoolFirstSlotReadyMs = nowElapsed;
            console.log(`[bench] Auto-respawn first pool slot ready in ${autoPoolFirstSlotReadyMs}ms (readyCount=${stats?.readyCount})`);
          }
          if (autoPoolFullReadyMs === null && (stats?.readyCount ?? 0) >= targetSize && (stats?.inFlightReplenishCount ?? 0) === 0) {
            autoPoolFullReadyMs = nowElapsed;
            console.log(`[bench] Auto-respawn full pool (${stats?.readyCount}/${targetSize}) ready in ${autoPoolFullReadyMs}ms`);
            break;
          }
        }
        await sleep(100);
      }

      const postRecoveryProcs = getOwnedHengzhunAgyProcesses(preRunExternalPids);
      const postRecoveryPid = postRecoveryProcs.owned[0]?.pid ?? extractPoolStats(recoveredStatus)?.pid ?? null;

      // Now send a real user request and verify it hits the auto-recovered warm pool
      const recoveryReq = await runStructuredProbe("recovery-post-auto-respawn", 201, args.model, args.timeoutMs);
      const statusAfterRecoveryReq = getOptionalDaemonStatus();
      console.log(
        `[bench] Post-auto-respawn user request: ok=${recoveryReq.ok}, validJson=${recoveryReq.validJson}, `
        + `durationMs=${recoveryReq.durationMs}, ttftMs=${recoveryReq.firstContentMs}, acquireMeta=${JSON.stringify(recoveryReq.acquireMeta ?? null)}`
      );

      report.stage5_sigkill_recovery = {
        preKillPid,
        preKillStatus,
        killResult,
        deadConfirmedMs,
        autoRespawnedWhileIdle: autoDaemonReadyMs !== null,
        autoDaemonReadyMs,
        autoPoolFirstSlotReadyMs,
        autoPoolFullReadyMs,
        postRecoveryPid,
        pidChanged: postRecoveryPid !== null && postRecoveryPid !== preKillPid,
        recoveredStatusBeforeRequest: recoveredStatus,
        recoveryRequest: recoveryReq,
        statusAfterRecoveryRequest: statusAfterRecoveryReq
      };
    }

    // -------------------------------------------------------------------------
    // Stage 6: Graceful Shutdown & Zero-Orphan Check
    // -------------------------------------------------------------------------
    console.log("\n=== Stage 6: Graceful Shutdown & Zero-Orphan Check ===");
    const shutdownStart = performance.now();
    agyClient.shutdownAgyAcpDaemon();
    const shutdownCallMs = roundMs(performance.now() - shutdownStart);
    await sleep(1_500);

    const finalProcs = getOwnedHengzhunAgyProcesses(preRunExternalPids);
    const statusAfterShutdown = getOptionalDaemonStatus();
    const zeroOrphanPass = finalProcs.owned.length === 0 && finalProcs.unexpectedNew.length === 0;
    console.log(
      `[bench] Shutdown done (${shutdownCallMs}ms): ownedRemaining=${finalProcs.owned.length}, `
      + `unexpectedNewRemaining=${finalProcs.unexpectedNew.length}, zeroOrphanPass=${zeroOrphanPass}`
    );

    report.stage6_shutdown_zero_orphan = {
      shutdownCallMs,
      ownedRemainingPids: finalProcs.owned.map((p) => p.pid),
      unexpectedNewRemainingPids: finalProcs.unexpectedNew.map((p) => p.pid),
      preRunExternalPidsStillPresent: finalProcs.allHengzhun
        .filter((p) => preRunExternalPids.has(p.pid))
        .map((p) => p.pid),
      zeroOrphanPass,
      statusAfterShutdown
    };

    if (args.outPath) {
      const resolved = path.resolve(args.outPath);
      mkdirSync(path.dirname(resolved), { recursive: true });
      writeFileSync(resolved, `${JSON.stringify(report, null, 2)}\n`, "utf8");
      console.log(`\n[bench] Saved JSON report to ${resolved}`);
    }

    console.log("\n=== BENCHMARK_JSON_START ===");
    console.log(JSON.stringify(report, null, 2));
    console.log("=== BENCHMARK_JSON_END ===");

    if (!zeroOrphanPass) {
      process.exitCode = 2;
    }
  } finally {
    try {
      agyClient.shutdownAgyAcpDaemon();
    } catch {
      // Ignore shutdown errors in finally.
    }
  }
}

void main().catch((error) => {
  console.error("[bench] Fatal error:", error);
  try {
    agyClient.shutdownAgyAcpDaemon();
  } catch {
    // Ignore.
  }
  process.exitCode = 1;
});
