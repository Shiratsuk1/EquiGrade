import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { computeQwk } from "./lib/ablationMetrics.js";
import { resolveRubricProfile } from "../shared/subjectPacks.js";
import type {
  DecisionStatus,
  GradingParadigm,
  GradingResult,
  ModelCallHistoryEntry,
  ModelConfigInput,
  Rubric,
  SubjectId,
  TeacherReasoningEffort
} from "../shared/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

export type EvalDatasetType = "synthetic" | "real";
export type EvalSplit = "dev" | "holdout";
export type FailureCategory =
  | "none"
  | "runtime_or_api_error"
  | "proof_short_circuit"
  | "washout_or_prior_hallucination"
  | "perception_transcription_mismatch"
  | "verifier_or_equivalence_error"
  | "aggregation_or_cap_error"
  | "keypoint_hallucination_or_missed_point"
  | "band_drift_or_deduction_mismatch"
  | "diagram_feature_error"
  | "scoring_discrepancy_other";

export type RecommendedOwner =
  | "@arch-core"
  | "@pack-stem"
  | "@pack-lang"
  | "@pack-humanities"
  | "@image-qc"
  | "@coordinator";

export interface VerifiedSubquestionTruth {
  subquestionId: string;
  expectedScore: number;
  maxScore: number;
  expectedStatus?: "correct" | "incorrect" | "missing";
  pixelTranscription?: string;
  hasAlteration: boolean;
  isProofConclusionCopy: boolean;
  expectedPointStatuses: Record<string, DecisionStatus>;
}

export interface VerifiedEvalSample {
  sampleId: string;
  batchId: string;
  manifestPath: string;
  datasetType: EvalDatasetType;
  split: EvalSplit;
  subject: SubjectId;
  gradingParadigm: GradingParadigm;
  rubric: Rubric;
  rubricPath?: string;
  rubricHash: string;
  imagePath: string;
  questionText: string;
  referenceText: string;
  questionImagePaths: string[];
  referenceImagePaths: string[];
  verifiedBy: string;
  qcVerdict: "accepted" | "rejected";
  qcNotes: string;
  tags: string[];
  scenario: string;
  pixelObservedTranscription: string;
  expectedTotalScore: number;
  expectedSubquestions: VerifiedSubquestionTruth[];
  hasAlteration: boolean;
  isProofConclusionCopy: boolean;
}

export interface EvalSubquestionOutcome {
  subquestionId: string;
  title: string;
  maxScore: number;
  finalAnswerPolicy: "full_credit" | "process_required";
  scoringAggregation: string;
  expectedScore: number;
  predictedScore: number;
  scoreDiff: number;
  exactMatch: boolean;
  expectedStatus?: string;
  predictedFinalStatus: string;
  pixelTranscription: string;
  stage1Transcription: string;
  stage2ObservedAnswer: string;
  stage3ResolvedAnswer: string;
  finalObservedAnswer: string;
  resolutionStage: string;
  conflictTriggers: string[];
  arbiterTriggered: boolean;
  hasAlteration: boolean;
  washoutFalsePositive: boolean;
  isProofProcessRequiredSlot: boolean;
  proofShortCircuitError: boolean;
  expectedPointStatuses: Record<string, DecisionStatus>;
  predictedPointDecisions: Array<{
    pointId: string;
    status: string;
    awardedScore: number;
    maxScore: number;
    reason: string;
  }>;
  pointStatusMismatches: string[];
}

export interface EvalSampleOutcome {
  sampleId: string;
  batchId: string;
  datasetType: EvalDatasetType;
  split: EvalSplit;
  subject: SubjectId;
  gradingParadigm: GradingParadigm;
  scenario: string;
  tags: string[];
  imagePath: string;
  rubricPath?: string;
  rubricTitle: string;
  maxScore: number;
  expectedTotalScore: number;
  predictedTotalScore: number;
  scoreDiff: number;
  absError: number;
  exactMatch: boolean;
  withinOnePoint: boolean;
  withinTenPct: boolean;
  status: "completed" | "needs_review" | "failed";
  scoreResolved: boolean;
  reviewReasons: string[];
  errorMessage?: string;
  pixelObservedTranscription: string;
  qcNotes: string;
  stage3Triggered: boolean;
  arbiterSubquestionIds: string[];
  fastBlankExit: boolean;
  fastFullCreditExit: boolean;
  modelCallCount: number;
  durationMs: number;
  stage1DurationMs: number;
  visualComposeDurationMs: number;
  stage2DurationMs: number;
  stage3DurationMs: number;
  tokens: {
    promptTokens: number;
    completionTokens: number;
    reasoningTokens: number;
    cachedPromptTokens: number;
    totalTokens: number;
  };
  subquestions: EvalSubquestionOutcome[];
  failureCategory: FailureCategory;
  recommendedOwner?: RecommendedOwner;
  diagnosticSummary: string;
  auditDir: string;
}

export interface CohortMetrics {
  sampleCount: number;
  succeededCount: number;
  failedCount: number;
  exactMatchCount: number;
  exactMatchRatePct: number;
  subquestionCount: number;
  subquestionExactMatchCount: number;
  subquestionExactMatchRatePct: number;
  withinOnePointRatePct: number;
  withinTenPctRatePct: number;
  mae: number;
  normalizedMaePct: number;
  qwk: number | null;
  washoutFalsePositives: number;
  washoutDenominator: number;
  washoutFprPct: number | null;
  proofShortCircuitErrors: number;
  proofShortCircuitDenominator: number;
  proofShortCircuitRatePct: number | null;
  stage3SampleCount: number;
  stage3SampleRatePct: number;
  stage3SubquestionCount: number;
  stage3SubquestionRatePct: number;
  needsReviewCount: number;
  needsReviewRatePct: number;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  avgStage1DurationMs: number;
  avgStage2DurationMs: number;
  avgStage3DurationMs: number;
  avgModelCalls: number;
  totalTokens: number;
  avgTotalTokens: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  avgReasoningTokens: number;
  avgCachedPromptTokens: number;
  cacheHitRatePct: number;
}

export interface EvalReportJson {
  schemaVersion: "equigrade-multi-subject-eval-v1";
  generatedAt: string;
  roundLabel: string;
  git: {
    branch: string;
    commitSha: string;
    dirty: boolean;
  };
  runtimeConfig: {
    endpointName: string;
    endpointId?: string;
    baseUrl: string;
    visionModel: string;
    arbiterModel: string;
    reasoningEffort: string;
    arbiterReasoningEffort: string;
    blindPerceptionEnabled: boolean;
    timeoutMs: number;
    concurrency: number;
    dataDir: string;
  };
  manifests: Array<{
    path: string;
    totalEntries: number;
    acceptedCount: number;
    rejectedSkippedCount: number;
    unverifiedSkippedCount: number;
  }>;
  cohorts: Record<string, {
    label: string;
    datasetType: EvalDatasetType;
    split: EvalSplit;
    metrics: CohortMetrics;
    bySubject: Record<string, CohortMetrics>;
    byParadigm: Record<string, CohortMetrics>;
    failureBreakdown: Record<string, number>;
  }>;
  outcomes: EvalSampleOutcome[];
}

interface CliOptions {
  help: boolean;
  checkConnection: boolean;
  manifestPaths: string[];
  sourceDataDir: string | null;
  dataDir: string;
  endpointId: string | null;
  model: string | null;
  arbiterModel: string | null;
  reasoning: TeacherReasoningEffort | null;
  arbiterReasoning: TeacherReasoningEffort | null;
  blindPerception: "on" | "off" | "default";
  timeoutMs: number | null;
  subjects: Set<string> | null;
  paradigms: Set<string> | null;
  split: EvalSplit | "all";
  datasetType: EvalDatasetType | "all";
  sampleIds: Set<string> | null;
  concurrency: number;
  roundLabel: string;
  outDir: string;
  outPrefix: string | null;
  auditDir: string | null;
  cachePath: string | null;
  resume: boolean;
  recomputeFromAudit: boolean;
  comparePath: string | null;
}

interface EvalCacheEntry {
  cacheKey: string;
  cachedAt: string;
  outcome: EvalSampleOutcome;
}

function printHelp(): void {
  console.log(`
衡准 (EquiGrade) 多学科真实端到端自动化评测运行器 (eval-multi-subject)

用法:
  node ./node_modules/tsx/dist/cli.mjs scripts/eval-multi-subject.ts [options]

核心参数:
  --check-connection              仅检查只读 .data 配置摘要并执行真实视觉模型连通性探测
  --manifest <path>               指定 verified-manifest 文件或目录（可多次传入；默认 test-fixtures/multi-subject-visual/verified-manifests）
  --source-data-dir <dir>         从主仓只读 .data 目录安全复制 master.key/model-config.enc.json 到 --data-dir（绝不修改源目录）
  --data-dir <dir>                工作树隔离 APP_DATA_DIR 目录（默认 <worktree>/.data）
  --endpoint-id <id>              使用已配置 customEndpoints 中的指定渠道 ID（不打印任何密钥）
  --model <name>                  覆盖主视觉/判分模型名
  --arbiter-model <name>          覆盖 Stage 3 仲裁模型名
  --reasoning <low|medium|high>   覆盖 Stage 1/2 推理深度
  --arbiter-reasoning <effort>    覆盖 Stage 3 推理深度（默认 high）
  --blind-perception <on|off|default>  覆盖 nextgenBlindPerceptionEnabled 开关
  --timeout-ms <ms>               单次模型请求超时毫秒数（默认 max(配置值, 120000)）
  --subjects <csv>                按学科过滤（如 math,chemistry,biology）
  --paradigms <csv>               按范式过滤（如 atomic_blank,stepwise_derivation）
  --split <dev|holdout|all>       按数据集划分过滤（默认 all）
  --dataset-type <synthetic|real|all>  按合成/真实答卷来源过滤（默认 all）
  --sample-ids <csv>              按 sampleId 精确过滤
  --concurrency <1..8>            并发批改数（默认 2）
  --round <label>                 评测轮次标签（如 round-1）
  --out-dir <dir>                 报告输出目录（默认 docs/rd-logs/eval-reports）
  --out-prefix <name>             报告文件名前缀（默认 <round>-<timestamp>）
  --audit-dir <dir>               逐样本原始审计产物落盘目录（默认 tmp/eval-runs/<round>-<timestamp>）
  --cache <file>                  JSONL 断点续跑缓存路径（默认 <auditDir>/eval-cache.jsonl）
  --no-resume                     强制忽略缓存重跑
  --compare <prev-report.json>    与上一轮 JSON 报告对比生成增幅与显著性分级表
  --help                          显示帮助信息
`.trim());
}

function parseReasoning(raw: string): TeacherReasoningEffort {
  const norm = raw.trim().toLowerCase();
  if (norm === "low" || norm === "medium" || norm === "high") return norm;
  throw new Error(`无效推理深度参数: ${raw}（仅支持 low|medium|high）`);
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    help: false,
    checkConnection: false,
    manifestPaths: [],
    sourceDataDir: null,
    dataDir: path.join(PROJECT_ROOT, ".data"),
    endpointId: null,
    model: null,
    arbiterModel: null,
    reasoning: null,
    arbiterReasoning: null,
    blindPerception: "default",
    timeoutMs: null,
    subjects: null,
    paradigms: null,
    split: "all",
    datasetType: "all",
    sampleIds: null,
    concurrency: 2,
    roundLabel: "eval",
    outDir: path.join(PROJECT_ROOT, "docs", "rd-logs", "eval-reports"),
    outPrefix: null,
    auditDir: null,
    cachePath: null,
    resume: true,
    recomputeFromAudit: false,
    comparePath: null
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = () => {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      i += 1;
      return val;
    };

    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--check-connection") {
      options.checkConnection = true;
    } else if (arg === "--manifest") {
      options.manifestPaths.push(path.resolve(PROJECT_ROOT, next()));
    } else if (arg === "--source-data-dir") {
      options.sourceDataDir = path.resolve(next());
    } else if (arg === "--data-dir") {
      options.dataDir = path.resolve(PROJECT_ROOT, next());
    } else if (arg === "--endpoint-id") {
      options.endpointId = next().trim();
    } else if (arg === "--model") {
      options.model = next().trim();
    } else if (arg === "--arbiter-model") {
      options.arbiterModel = next().trim();
    } else if (arg === "--reasoning") {
      options.reasoning = parseReasoning(next());
    } else if (arg === "--arbiter-reasoning") {
      options.arbiterReasoning = parseReasoning(next());
    } else if (arg === "--blind-perception") {
      const v = next().trim().toLowerCase();
      if (v === "on" || v === "true") options.blindPerception = "on";
      else if (v === "off" || v === "false") options.blindPerception = "off";
      else if (v === "default") options.blindPerception = "default";
      else throw new Error(`无效 --blind-perception 参数: ${v}`);
    } else if (arg === "--timeout-ms") {
      const n = Number(next());
      if (!Number.isFinite(n) || n < 5_000 || n > 600_000) {
        throw new Error(`无效 --timeout-ms: ${n}（范围 5000..600000）`);
      }
      options.timeoutMs = Math.floor(n);
    } else if (arg === "--subjects") {
      options.subjects = new Set(next().split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
    } else if (arg === "--paradigms") {
      options.paradigms = new Set(next().split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
    } else if (arg === "--split") {
      const v = next().trim().toLowerCase();
      if (v !== "dev" && v !== "holdout" && v !== "all") {
        throw new Error(`无效 --split 参数: ${v}`);
      }
      options.split = v;
    } else if (arg === "--dataset-type") {
      const v = next().trim().toLowerCase();
      if (v !== "synthetic" && v !== "real" && v !== "all") {
        throw new Error(`无效 --dataset-type 参数: ${v}`);
      }
      options.datasetType = v;
    } else if (arg === "--sample-ids") {
      options.sampleIds = new Set(next().split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg === "--concurrency") {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1 || n > 8) {
        throw new Error(`无效 --concurrency: ${n}（范围 1..8）`);
      }
      options.concurrency = n;
    } else if (arg === "--round") {
      options.roundLabel = next().trim();
    } else if (arg === "--out-dir") {
      options.outDir = path.resolve(PROJECT_ROOT, next());
    } else if (arg === "--out-prefix") {
      options.outPrefix = next().trim();
    } else if (arg === "--audit-dir") {
      options.auditDir = path.resolve(PROJECT_ROOT, next());
    } else if (arg === "--cache") {
      options.cachePath = path.resolve(PROJECT_ROOT, next());
    } else if (arg === "--no-resume") {
      options.resume = false;
    } else if (arg === "--resume") {
      options.resume = true;
    } else if (arg === "--recompute-from-audit") {
      options.recomputeFromAudit = true;
    } else if (arg === "--compare") {
      options.comparePath = path.resolve(PROJECT_ROOT, next());
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return options;
}

async function syncReadOnlyDataCopy(sourceDir: string, targetDir: string): Promise<void> {
  const resolvedSource = path.resolve(sourceDir);
  const resolvedTarget = path.resolve(targetDir);
  if (resolvedSource.toLowerCase() === resolvedTarget.toLowerCase()) {
    throw new Error(`禁止将 --source-data-dir 与 --data-dir 指向同一目录（防止误写主仓 .data）: ${resolvedSource}`);
  }
  await mkdir(resolvedTarget, { recursive: true });
  const requiredFiles = ["master.key", "model-config.enc.json"];
  const optionalFiles = ["product-mode.json"];
  for (const name of requiredFiles) {
    const src = path.join(resolvedSource, name);
    if (!existsSync(src)) {
      throw new Error(`只读源目录缺少必需配置文件: ${src}`);
    }
    await copyFile(src, path.join(resolvedTarget, name));
  }
  for (const name of optionalFiles) {
    const src = path.join(resolvedSource, name);
    if (existsSync(src)) {
      await copyFile(src, path.join(resolvedTarget, name));
    }
  }
}

function getGitMetadata(): { branch: string; commitSha: string; dirty: boolean } {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: PROJECT_ROOT, encoding: "utf8" }).trim();
    const commitSha = execSync("git rev-parse --short HEAD", { cwd: PROJECT_ROOT, encoding: "utf8" }).trim();
    const status = execSync("git status --porcelain", { cwd: PROJECT_ROOT, encoding: "utf8" }).trim();
    return { branch, commitSha, dirty: status.length > 0 };
  } catch {
    return { branch: "unknown", commitSha: "unknown", dirty: false };
  }
}

function resolveCandidatePath(rawPath: string, manifestDir: string): string {
  const cleaned = rawPath.trim();
  if (path.isAbsolute(cleaned) && existsSync(cleaned)) {
    return cleaned;
  }
  const fromManifest = path.resolve(manifestDir, cleaned);
  if (existsSync(fromManifest)) {
    return fromManifest;
  }
  const fromProject = path.resolve(PROJECT_ROOT, cleaned);
  if (existsSync(fromProject)) {
    return fromProject;
  }
  return fromManifest;
}

function normalizeDatasetType(raw: unknown, fallback: EvalDatasetType): EvalDatasetType {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (v === "real" || v === "real_student" || v === "real-student") return "real";
  if (v === "synthetic" || v === "synthetic_visual" || v === "synthetic-visual") return "synthetic";
  return fallback;
}

function normalizeSplit(raw: unknown, imagePathHint: string, fallback: EvalSplit): EvalSplit {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "holdout" || v === "test") return "holdout";
    if (v === "dev" || v === "train" || v === "val") return "dev";
  }
  if (/[/\\]holdout[/\\]/i.test(imagePathHint)) return "holdout";
  return fallback;
}

function normalizeText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") return JSON.stringify(value);
  return "";
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

function parseExpectedPointStatusesForSubquestion(
  rawExpectedPointStatuses: unknown,
  subquestionId: string,
  validPointIds: ReadonlySet<string>
): Record<string, DecisionStatus> {
  const out: Record<string, DecisionStatus> = {};
  if (!rawExpectedPointStatuses || typeof rawExpectedPointStatuses !== "object") return out;

  const validStatuses = new Set<string>([
    "satisfied",
    "not_satisfied",
    "not_present",
    "unreadable",
    "insufficient_evidence",
    "not_required"
  ]);

  if (Array.isArray(rawExpectedPointStatuses)) {
    for (const item of rawExpectedPointStatuses) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const sqId = typeof obj.subquestionId === "string" ? obj.subquestionId.trim() : "";
      const ptId = typeof obj.pointId === "string" ? obj.pointId.trim() : "";
      const st = typeof obj.status === "string" ? obj.status.trim() : "";
      if ((sqId === subquestionId || !sqId) && validPointIds.has(ptId) && validStatuses.has(st)) {
        out[ptId] = st as DecisionStatus;
      }
    }
    return out;
  }

  const record = rawExpectedPointStatuses as Record<string, unknown>;
  const nested = record[subquestionId];
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    for (const [ptId, st] of Object.entries(nested as Record<string, unknown>)) {
      if (validPointIds.has(ptId) && typeof st === "string" && validStatuses.has(st)) {
        out[ptId] = st as DecisionStatus;
      }
    }
  }

  for (const [key, val] of Object.entries(record)) {
    if (typeof val !== "string" || !validStatuses.has(val)) continue;
    if (key.includes(":")) {
      const [sqPart, ptPart] = key.split(":", 2);
      if (sqPart === subquestionId && ptPart && validPointIds.has(ptPart)) {
        out[ptPart] = val as DecisionStatus;
      }
    } else if (validPointIds.has(key)) {
      out[key] = val as DecisionStatus;
    }
  }
  return out;
}

async function discoverManifestFiles(inputPaths: readonly string[]): Promise<string[]> {
  const roots = inputPaths.length > 0
    ? [...inputPaths]
    : [path.join(PROJECT_ROOT, "test-fixtures", "multi-subject-visual", "verified-manifests")];

  const discovered: string[] = [];
  for (const candidate of roots) {
    if (!existsSync(candidate)) {
      throw new Error(`未找到评测清单路径: ${candidate}`);
    }
    const st = await stat(candidate);
    if (st.isFile()) {
      discovered.push(candidate);
    } else if (st.isDirectory()) {
      const entries = await readdir(candidate, { withFileTypes: true });
      const verified = entries
        .filter((e) => e.isFile() && /\.verified\.json$/i.test(e.name))
        .map((e) => path.join(candidate, e.name))
        .sort();
      discovered.push(...verified);
    }
  }
  return discovered;
}

async function loadVerifiedSamples(
  manifestFiles: readonly string[],
  rubricSchemaParser: { parse: (input: unknown) => Rubric }
): Promise<{
  samples: VerifiedEvalSample[];
  manifestStats: EvalReportJson["manifests"];
}> {
  const samples: VerifiedEvalSample[] = [];
  const manifestStats: EvalReportJson["manifests"] = [];

  for (const manifestFile of manifestFiles) {
    const manifestDir = path.dirname(manifestFile);
    const rawJson = JSON.parse(await readFile(manifestFile, "utf8")) as unknown;
    const isArrayRoot = Array.isArray(rawJson);
    const rootObj = !isArrayRoot && rawJson && typeof rawJson === "object"
      ? (rawJson as Record<string, unknown>)
      : {};
    const entries = isArrayRoot
      ? (rawJson as unknown[])
      : Array.isArray(rootObj.samples)
        ? (rootObj.samples as unknown[])
        : Array.isArray(rootObj.items)
          ? (rootObj.items as unknown[])
          : Array.isArray(rootObj.records)
            ? (rootObj.records as unknown[])
            : [];

    const defaultBatchId = typeof rootObj.batchId === "string" && rootObj.batchId.trim()
      ? rootObj.batchId.trim()
      : path.basename(manifestFile).replace(/\.verified\.json$/i, "");
    const defaultVerifiedBy = typeof rootObj.verifiedBy === "string" ? rootObj.verifiedBy.trim() : "";
    const defaultDatasetType = normalizeDatasetType(rootObj.datasetType ?? rootObj.benchmarkKind, "synthetic");
    const defaultSplit = normalizeSplit(rootObj.split, manifestFile, "dev");

    let acceptedCount = 0;
    let rejectedSkippedCount = 0;
    let unverifiedSkippedCount = 0;

    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;

      const verifiedBy = typeof item.verifiedBy === "string" && item.verifiedBy.trim()
        ? item.verifiedBy.trim()
        : defaultVerifiedBy;
      const qcVerdictRaw = typeof item.qcVerdict === "string" ? item.qcVerdict.trim().toLowerCase() : "";

      if (qcVerdictRaw === "rejected") {
        rejectedSkippedCount += 1;
        continue;
      }
      if (verifiedBy !== "image-qc" || qcVerdictRaw !== "accepted") {
        unverifiedSkippedCount += 1;
        continue;
      }

      const rawImagePath = String(item.imagePath ?? item.answerImagePath ?? item.image ?? "").trim();
      if (!rawImagePath) {
        throw new Error(`清单 ${manifestFile} 第 ${idx + 1} 条缺少 imagePath`);
      }
      const imagePath = resolveCandidatePath(rawImagePath, manifestDir);
      if (!existsSync(imagePath)) {
        throw new Error(`清单 ${manifestFile} 样本图片不存在: ${imagePath}`);
      }

      let rawRubric: unknown = item.rubric;
      let rubricPath: string | undefined;
      if (!rawRubric && typeof item.rubricPath === "string" && item.rubricPath.trim()) {
        rubricPath = resolveCandidatePath(item.rubricPath, manifestDir);
        if (!existsSync(rubricPath)) {
          throw new Error(`清单 ${manifestFile} Rubric 文件不存在: ${rubricPath}`);
        }
        const rubricFileObj = JSON.parse(await readFile(rubricPath, "utf8")) as Record<string, unknown>;
        rawRubric = rubricFileObj.rubric ?? rubricFileObj;
      }
      if (!rawRubric || typeof rawRubric !== "object") {
        throw new Error(`清单 ${manifestFile} 第 ${idx + 1} 条缺少 rubric 或 rubricPath`);
      }

      const rubric = rubricSchemaParser.parse(rawRubric);
      const profile = resolveRubricProfile(rubric);
      const rubricHash = createHash("sha1").update(JSON.stringify(rubric)).digest("hex").slice(0, 12);

      const sampleId = typeof item.sampleId === "string" && item.sampleId.trim()
        ? item.sampleId.trim()
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : `${defaultBatchId}-${String(idx + 1).padStart(3, "0")}`;

      const datasetType = normalizeDatasetType(item.datasetType ?? item.benchmarkKind, defaultDatasetType);
      const split = normalizeSplit(item.split, imagePath, defaultSplit);
      const tags = normalizeStringArray(item.tags);
      const scenario = typeof item.scenario === "string"
        ? item.scenario.trim()
        : typeof item.category === "string"
          ? item.category.trim()
          : "";
      const qcNotes = typeof item.qcNotes === "string" ? item.qcNotes.trim() : "";
      const pixelObservedTranscription = normalizeText(item.pixelObservedTranscription);

      const rawSubScores = item.expectedSubquestionScores;
      const subScoreMap = new Map<string, { score: number; status?: "correct" | "incorrect" | "missing"; transcription?: string; hasAlteration?: boolean; isProofConclusionCopy?: boolean }>();

      if (Array.isArray(rawSubScores)) {
        for (const row of rawSubScores) {
          if (!row || typeof row !== "object") continue;
          const obj = row as Record<string, unknown>;
          const id = String(obj.subquestionId ?? obj.id ?? "").trim();
          const sc = Number(obj.expectedScore ?? obj.score);
          if (id && Number.isFinite(sc)) {
            const st = obj.expectedStatus ?? obj.status;
            subScoreMap.set(id, {
              score: sc,
              status: st === "correct" || st === "incorrect" || st === "missing" ? st : undefined,
              transcription: typeof obj.pixelTranscription === "string" ? obj.pixelTranscription : undefined,
              hasAlteration: typeof obj.hasAlteration === "boolean" ? obj.hasAlteration : undefined,
              isProofConclusionCopy: typeof obj.isProofConclusionCopy === "boolean" ? obj.isProofConclusionCopy : undefined
            });
          }
        }
      } else if (rawSubScores && typeof rawSubScores === "object") {
        for (const [id, val] of Object.entries(rawSubScores as Record<string, unknown>)) {
          if (typeof val === "number" && Number.isFinite(val)) {
            subScoreMap.set(id, { score: val });
          } else if (val && typeof val === "object") {
            const obj = val as Record<string, unknown>;
            const sc = Number(obj.expectedScore ?? obj.score);
            if (Number.isFinite(sc)) {
              const st = obj.expectedStatus ?? obj.status;
              subScoreMap.set(id, {
                score: sc,
                status: st === "correct" || st === "incorrect" || st === "missing" ? st : undefined,
                transcription: typeof obj.pixelTranscription === "string" ? obj.pixelTranscription : undefined,
                hasAlteration: typeof obj.hasAlteration === "boolean" ? obj.hasAlteration : undefined,
                isProofConclusionCopy: typeof obj.isProofConclusionCopy === "boolean" ? obj.isProofConclusionCopy : undefined
              });
            }
          }
        }
      }

      const combinedMetaText = `${scenario} ${tags.join(" ")} ${qcNotes}`;
      const inferredAlteration = typeof item.hasAlteration === "boolean"
        ? item.hasAlteration
        : /涂改|划除|划掉|覆写|错别字|错字|连笔|washout|alter|struck|typo|misspell/i.test(combinedMetaText);
      const inferredProofCopy = typeof item.isProofConclusionCopy === "boolean"
        ? item.isProofConclusionCopy
        : /只抄结论|抄结论|跳步证明|proof_short_circuit|conclusion_copy|证明短路/i.test(combinedMetaText);

      const expectedSubquestions: VerifiedSubquestionTruth[] = rubric.subquestions.map((sq) => {
        const mapped = subScoreMap.get(sq.id);
        const fallbackScore = rubric.subquestions.length === 1 && typeof item.expectedTotalScore === "number"
          ? item.expectedTotalScore
          : 0;
        const expectedScore = mapped?.score ?? fallbackScore;
        const validPointIds = new Set(sq.scorePoints.map((p) => p.id));
        const expectedPointStatuses = parseExpectedPointStatusesForSubquestion(
          item.expectedPointStatuses,
          sq.id,
          validPointIds
        );
        return {
          subquestionId: sq.id,
          expectedScore,
          maxScore: sq.maxScore,
          expectedStatus: mapped?.status,
          pixelTranscription: mapped?.transcription ?? (rubric.subquestions.length === 1 ? pixelObservedTranscription : ""),
          hasAlteration: mapped?.hasAlteration ?? inferredAlteration,
          isProofConclusionCopy: mapped?.isProofConclusionCopy ?? (inferredProofCopy && sq.finalAnswerPolicy === "process_required"),
          expectedPointStatuses
        };
      });

      const expectedTotalScore = typeof item.expectedTotalScore === "number" && Number.isFinite(item.expectedTotalScore)
        ? item.expectedTotalScore
        : expectedSubquestions.reduce((sum, s) => sum + s.expectedScore, 0);

      const questionImagePaths = normalizeStringArray(item.questionImages).map((p) => resolveCandidatePath(p, manifestDir));
      const referenceImagePaths = normalizeStringArray(item.referenceImages).map((p) => resolveCandidatePath(p, manifestDir));

      samples.push({
        sampleId,
        batchId: typeof item.batchId === "string" && item.batchId.trim() ? item.batchId.trim() : defaultBatchId,
        manifestPath: manifestFile,
        datasetType,
        split,
        subject: profile.subject,
        gradingParadigm: profile.gradingParadigm,
        rubric,
        rubricPath,
        rubricHash,
        imagePath,
        questionText: typeof item.questionText === "string" ? item.questionText : (rubric.recognizedQuestionText ?? ""),
        referenceText: typeof item.referenceText === "string" ? item.referenceText : (rubric.recognizedReferenceText ?? ""),
        questionImagePaths,
        referenceImagePaths,
        verifiedBy,
        qcVerdict: "accepted",
        qcNotes,
        tags,
        scenario,
        pixelObservedTranscription,
        expectedTotalScore,
        expectedSubquestions,
        hasAlteration: inferredAlteration || expectedSubquestions.some((s) => s.hasAlteration),
        isProofConclusionCopy: inferredProofCopy || expectedSubquestions.some((s) => s.isProofConclusionCopy)
      });
      acceptedCount += 1;
    }

    manifestStats.push({
      path: manifestFile,
      totalEntries: entries.length,
      acceptedCount,
      rejectedSkippedCount,
      unverifiedSkippedCount
    });
  }

  return { samples, manifestStats };
}

async function detectImageMime(buffer: Buffer, filePath: string): Promise<string> {
  try {
    const meta = await sharp(buffer, { failOn: "none" }).metadata();
    if (meta.format === "jpeg") return "image/jpeg";
    if (meta.format === "webp") return "image/webp";
    if (meta.format === "png") return "image/png";
  } catch {
    // fall through
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "image/png";
}

async function loadGradingImages(paths: readonly string[], labelPrefix: string): Promise<Array<{ mimeType: string; base64: string; label: string }>> {
  const images: Array<{ mimeType: string; base64: string; label: string }> = [];
  for (const imgPath of paths) {
    if (!existsSync(imgPath)) continue;
    const buffer = await readFile(imgPath);
    const mimeType = await detectImageMime(buffer, imgPath);
    images.push({
      mimeType,
      base64: buffer.toString("base64"),
      label: `${labelPrefix}: ${path.basename(imgPath)}`
    });
  }
  return images;
}

function summarizeTokens(modelCalls: readonly ModelCallHistoryEntry[]): EvalSampleOutcome["tokens"] {
  let promptTokens = 0;
  let completionTokens = 0;
  let reasoningTokens = 0;
  let cachedPromptTokens = 0;
  for (const call of modelCalls) {
    const usage = call.details?.usage;
    promptTokens += Number(usage?.promptTokens ?? 0);
    completionTokens += Number(usage?.completionTokens ?? 0);
    reasoningTokens += Number(usage?.reasoningTokens ?? 0);
    cachedPromptTokens += Number(usage?.cachedPromptTokens ?? 0);
  }
  return {
    promptTokens,
    completionTokens,
    reasoningTokens,
    cachedPromptTokens,
    totalTokens: promptTokens + completionTokens
  };
}

function subjectPackOwner(subject: SubjectId): RecommendedOwner {
  if (subject === "math" || subject === "chemistry" || subject === "biology") return "@pack-stem";
  if (subject === "chinese" || subject === "english") return "@pack-lang";
  if (subject === "history" || subject === "politics" || subject === "geography") return "@pack-humanities";
  return "@arch-core";
}

function normalizeForComparison(text: string): string {
  return text.replace(/\s+/g, "").replace(/[，。；：、,.!！?？"'`]/g, "").toLowerCase();
}

function classifyFailure(
  sample: VerifiedEvalSample,
  subOutcomes: readonly EvalSubquestionOutcome[],
  predictedTotal: number,
  errorMessage?: string
): { category: FailureCategory; owner?: RecommendedOwner; summary: string } {
  if (errorMessage) {
    return {
      category: "runtime_or_api_error",
      owner: "@arch-core",
      summary: `运行异常: ${errorMessage.slice(0, 180)}`
    };
  }
  if (Math.abs(predictedTotal - sample.expectedTotalScore) <= 1e-6) {
    return {
      category: "none",
      summary: "总分精确匹配"
    };
  }

  const mismatchedSubs = subOutcomes.filter((s) => !s.exactMatch);
  if (mismatchedSubs.some((s) => s.proofShortCircuitError)) {
    return {
      category: "proof_short_circuit",
      owner: "@arch-core",
      summary: `process_required 证明/过程题仍触发满分短路（预测 ${predictedTotal}/${sample.rubric.totalScore} vs 预期 ${sample.expectedTotalScore}）`
    };
  }

  if (mismatchedSubs.some((s) => s.washoutFalsePositive)) {
    const owner = sample.gradingParadigm === "atomic_blank" ? subjectPackOwner(sample.subject) : "@arch-core";
    return {
      category: "washout_or_prior_hallucination",
      owner,
      summary: `涂改/错字/先验洗白假阳性（预测 ${predictedTotal} > 预期 ${sample.expectedTotalScore}）`
    };
  }

  if (sample.gradingParadigm === "visual_diagram") {
    return {
      category: "diagram_feature_error",
      owner: subjectPackOwner(sample.subject),
      summary: `作图题图形特征判分偏差（预测 ${predictedTotal} vs 预期 ${sample.expectedTotalScore}）`
    };
  }

  if (sample.gradingParadigm === "rubric_band_essay") {
    const hasGlobalDeduction = sample.rubric.subquestions.some((sq) => (sq.globalDeductions?.length ?? 0) > 0);
    return {
      category: "band_drift_or_deduction_mismatch",
      owner: hasGlobalDeduction ? "@arch-core" : subjectPackOwner(sample.subject),
      summary: `作文/小论文分档或全局扣分偏差（预测 ${predictedTotal} vs 预期 ${sample.expectedTotalScore}）`
    };
  }

  // Check if aggregation (any_k_cap / best_of_paths) might have caused mismatch
  const usesAdvancedAgg = mismatchedSubs.some(
    (s) => s.scoringAggregation === "any_k_cap" || s.scoringAggregation === "best_of_paths" || s.scoringAggregation === "band_matrix"
  );
  if (usesAdvancedAgg && mismatchedSubs.every((s) => s.pointStatusMismatches.length === 0)) {
    return {
      category: "aggregation_or_cap_error",
      owner: "@arch-core",
      summary: `评分点判定一致但聚合/封顶计算偏差（预测 ${predictedTotal} vs 预期 ${sample.expectedTotalScore}）`
    };
  }

  if (sample.gradingParadigm === "point_matching") {
    return {
      category: "keypoint_hallucination_or_missed_point",
      owner: subjectPackOwner(sample.subject),
      summary: `要点采分偏差（预测 ${predictedTotal} vs 预期 ${sample.expectedTotalScore}）`
    };
  }

  // Distinguish perception error vs verifier/equivalence error for atomic_blank / stepwise
  const hasTranscriptionMismatch = mismatchedSubs.some((s) => {
    const gtText = normalizeForComparison(s.pixelTranscription);
    const obsText = normalizeForComparison(s.finalObservedAnswer || s.stage1Transcription);
    return gtText.length > 0 && obsText.length > 0 && gtText !== obsText;
  });
  if (hasTranscriptionMismatch) {
    return {
      category: "perception_transcription_mismatch",
      owner: "@arch-core",
      summary: `卷面视觉转录与像素基准不一致（预测 ${predictedTotal} vs 预期 ${sample.expectedTotalScore}）`
    };
  }

  return {
    category: "verifier_or_equivalence_error",
    owner: subjectPackOwner(sample.subject),
    summary: `转录与像素基准相近但学科等价/校验判定偏差（预测 ${predictedTotal} vs 预期 ${sample.expectedTotalScore}）`
  };
}

function buildOutcomeFromGradingResult(params: {
  sample: VerifiedEvalSample;
  result: GradingResult;
  modelCalls: readonly ModelCallHistoryEntry[];
  durationMs: number;
  sampleAuditDir: string;
}): EvalSampleOutcome {
  const { sample, result, modelCalls, durationMs, sampleAuditDir } = params;
  const gtSubMap = new Map(sample.expectedSubquestions.map((s) => [s.subquestionId, s]));
  const rubricSubMap = new Map(sample.rubric.subquestions.map((s) => [s.id, s]));
  const auditSubMap = new Map((result.nextgenAudit?.subquestions ?? []).map((a) => [a.subquestionId, a]));
  const arbiterSet = new Set(result.nextgenAudit?.arbiterSubquestionIds ?? []);

  const subOutcomes: EvalSubquestionOutcome[] = result.subquestions.map((sq) => {
    const gt = gtSubMap.get(sq.id);
    const rubricSq = rubricSubMap.get(sq.id);
    const sqAudit = auditSubMap.get(sq.id);
    const expectedScore = gt?.expectedScore ?? 0;
    const scoreDiff = Number((sq.score - expectedScore).toFixed(4));
    const exactMatch = Math.abs(scoreDiff) <= 1e-6;
    const finalAnswerPolicy = rubricSq?.finalAnswerPolicy ?? "full_credit";
    const scoringAggregation = rubricSq?.scoringAggregation ?? "sum_points";
    const hasAlteration = Boolean(
      gt?.hasAlteration
      || sqAudit?.stage1Blind?.inkSegments?.some((seg) => seg.layer === "struck_out" || seg.layer === "overwritten")
      || sqAudit?.stage1Blind?.visualClarity === "heavy_alteration"
    );
    const isNonFullGt = expectedScore < sq.maxScore - 1e-6;
    const washoutFalsePositive = hasAlteration && isNonFullGt && sq.score > expectedScore + 1e-6;
    const hasProofStepPoint = Boolean(rubricSq?.scorePoints.some((pt) => pt.pointKind === "proof_step"));
    const isProofProcessRequiredSlot =
      finalAnswerPolicy === "process_required"
      && isNonFullGt
      && (sample.gradingParadigm === "stepwise_derivation" || hasProofStepPoint || gt?.isProofConclusionCopy === true);
    const proofShortCircuitError = isProofProcessRequiredSlot && (
      sq.score >= sq.maxScore - 1e-6
      || (gt?.isProofConclusionCopy === true && sq.score > expectedScore + 1e-6)
    );

    const expectedPointStatuses = gt?.expectedPointStatuses ?? {};
    const predictedPointDecisions = (sq.decisions ?? []).map((d) => ({
      pointId: d.pointId,
      status: d.status,
      awardedScore: d.awardedScore,
      maxScore: d.maxScore,
      reason: d.reason
    }));
    const pointStatusMismatches: string[] = [];
    for (const [ptId, expectedSt] of Object.entries(expectedPointStatuses)) {
      const actual = predictedPointDecisions.find((d) => d.pointId === ptId);
      if (!actual || actual.status !== expectedSt) {
        pointStatusMismatches.push(`${ptId}: expected=${expectedSt}, actual=${actual?.status ?? "missing"}`);
      }
    }

    const stage1Transcription = sqAudit?.stage1Blind?.effectiveTranscription ?? "";
    const stage2ObservedAnswer = sqAudit?.stage2Judge?.cropObservedAnswer ?? "";
    const stage3ResolvedAnswer = sqAudit?.stage3Arbiter?.resolvedExpression ?? "";
    const finalObservedAnswer = sq.studentFinalAnswer || stage3ResolvedAnswer || stage2ObservedAnswer || stage1Transcription;

    return {
      subquestionId: sq.id,
      title: sq.title,
      maxScore: sq.maxScore,
      finalAnswerPolicy,
      scoringAggregation,
      expectedScore,
      predictedScore: sq.score,
      scoreDiff,
      exactMatch,
      expectedStatus: gt?.expectedStatus,
      predictedFinalStatus: sq.finalAnswerStatus,
      pixelTranscription: gt?.pixelTranscription || sample.pixelObservedTranscription,
      stage1Transcription,
      stage2ObservedAnswer,
      stage3ResolvedAnswer,
      finalObservedAnswer,
      resolutionStage: sqAudit?.resolutionStage ?? "unknown",
      conflictTriggers: sqAudit?.conflictTriggers ?? [],
      arbiterTriggered: arbiterSet.has(sq.id),
      hasAlteration,
      washoutFalsePositive,
      isProofProcessRequiredSlot,
      proofShortCircuitError,
      expectedPointStatuses,
      predictedPointDecisions,
      pointStatusMismatches
    };
  });

  const scoreDiff = Number((result.score - sample.expectedTotalScore).toFixed(4));
  const absError = Math.abs(scoreDiff);
  const exactMatch = absError <= 1e-6;
  const withinOnePoint = absError <= 1 + 1e-6;
  const withinTenPct = result.maxScore > 0 ? absError / result.maxScore <= 0.1 + 1e-6 : exactMatch;
  const tokens = summarizeTokens(modelCalls);
  const failure = classifyFailure(sample, subOutcomes, result.score);

  return {
    sampleId: sample.sampleId,
    batchId: sample.batchId,
    datasetType: sample.datasetType,
    split: sample.split,
    subject: sample.subject,
    gradingParadigm: sample.gradingParadigm,
    scenario: sample.scenario,
    tags: sample.tags,
    imagePath: sample.imagePath,
    rubricPath: sample.rubricPath,
    rubricTitle: sample.rubric.title,
    maxScore: result.maxScore,
    expectedTotalScore: sample.expectedTotalScore,
    predictedTotalScore: result.score,
    scoreDiff,
    absError,
    exactMatch,
    withinOnePoint,
    withinTenPct,
    status: result.status,
    scoreResolved: result.scoreResolved ?? result.status === "completed",
    reviewReasons: result.reviewReasons ?? [],
    pixelObservedTranscription: sample.pixelObservedTranscription,
    qcNotes: sample.qcNotes,
    stage3Triggered: (result.nextgenAudit?.arbiterSubquestionIds?.length ?? 0) > 0,
    arbiterSubquestionIds: result.nextgenAudit?.arbiterSubquestionIds ?? [],
    fastBlankExit: result.nextgenAudit?.fastBlankExit ?? false,
    fastFullCreditExit: result.nextgenAudit?.fastFullCreditExit ?? false,
    modelCallCount: modelCalls.length,
    durationMs,
    stage1DurationMs: result.nextgenAudit?.stage1DurationMs ?? 0,
    visualComposeDurationMs: result.nextgenAudit?.visualComposeDurationMs ?? 0,
    stage2DurationMs: result.nextgenAudit?.stage2DurationMs ?? 0,
    stage3DurationMs: result.nextgenAudit?.stage3DurationMs ?? 0,
    tokens,
    subquestions: subOutcomes,
    failureCategory: failure.category,
    recommendedOwner: failure.owner,
    diagnosticSummary: failure.summary,
    auditDir: sampleAuditDir
  };
}

function buildFailedOutcome(
  sample: VerifiedEvalSample,
  error: unknown,
  durationMs: number,
  sampleAuditDir: string
): EvalSampleOutcome {
  const errMsg = error instanceof Error ? error.message : String(error);
  const failure = classifyFailure(sample, [], -1, errMsg);
  return {
    sampleId: sample.sampleId,
    batchId: sample.batchId,
    datasetType: sample.datasetType,
    split: sample.split,
    subject: sample.subject,
    gradingParadigm: sample.gradingParadigm,
    scenario: sample.scenario,
    tags: sample.tags,
    imagePath: sample.imagePath,
    rubricPath: sample.rubricPath,
    rubricTitle: sample.rubric.title,
    maxScore: sample.rubric.totalScore,
    expectedTotalScore: sample.expectedTotalScore,
    predictedTotalScore: 0,
    scoreDiff: -sample.expectedTotalScore,
    absError: sample.expectedTotalScore,
    exactMatch: false,
    withinOnePoint: false,
    withinTenPct: false,
    status: "failed",
    scoreResolved: false,
    reviewReasons: [errMsg],
    errorMessage: errMsg,
    pixelObservedTranscription: sample.pixelObservedTranscription,
    qcNotes: sample.qcNotes,
    stage3Triggered: false,
    arbiterSubquestionIds: [],
    fastBlankExit: false,
    fastFullCreditExit: false,
    modelCallCount: 0,
    durationMs,
    stage1DurationMs: 0,
    visualComposeDurationMs: 0,
    stage2DurationMs: 0,
    stage3DurationMs: 0,
    tokens: {
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      cachedPromptTokens: 0,
      totalTokens: 0
    },
    subquestions: [],
    failureCategory: failure.category,
    recommendedOwner: failure.owner,
    diagnosticSummary: failure.summary,
    auditDir: sampleAuditDir
  };
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function computeCohortMetrics(outcomes: readonly EvalSampleOutcome[]): CohortMetrics {
  const sampleCount = outcomes.length;
  const succeeded = outcomes.filter((o) => o.status !== "failed");
  const failedCount = sampleCount - succeeded.length;
  const succeededCount = succeeded.length;

  const exactMatchCount = succeeded.filter((o) => o.exactMatch).length;
  const withinOneCount = succeeded.filter((o) => o.withinOnePoint).length;
  const withinTenCount = succeeded.filter((o) => o.withinTenPct).length;

  const allSubs = succeeded.flatMap((o) => o.subquestions);
  const subquestionCount = allSubs.length;
  const subquestionExactMatchCount = allSubs.filter((s) => s.exactMatch).length;

  const mae = succeededCount > 0
    ? succeeded.reduce((sum, o) => sum + o.absError, 0) / succeededCount
    : 0;
  const normalizedMaePct = succeededCount > 0
    ? (succeeded.reduce((sum, o) => sum + (o.maxScore > 0 ? o.absError / o.maxScore : 0), 0) / succeededCount) * 100
    : 0;

  let qwk: number | null = null;
  if (succeededCount >= 2) {
    try {
      qwk = round(
        computeQwk(
          succeeded.map((o) => o.expectedTotalScore),
          succeeded.map((o) => o.predictedTotalScore),
          { maxScores: succeeded.map((o) => o.maxScore) }
        ),
        4
      );
    } catch {
      qwk = null;
    }
  }

  const washoutEligible = allSubs.filter((s) => s.hasAlteration && s.expectedScore < s.maxScore - 1e-6);
  const washoutFalsePositives = washoutEligible.filter((s) => s.washoutFalsePositive).length;
  const washoutDenominator = washoutEligible.length;
  const washoutFprPct = washoutDenominator > 0 ? round((washoutFalsePositives / washoutDenominator) * 100, 2) : null;

  const proofEligible = allSubs.filter((s) => s.isProofProcessRequiredSlot);
  const proofShortCircuitErrors = proofEligible.filter((s) => s.proofShortCircuitError).length;
  const proofShortCircuitDenominator = proofEligible.length;
  const proofShortCircuitRatePct = proofShortCircuitDenominator > 0
    ? round((proofShortCircuitErrors / proofShortCircuitDenominator) * 100, 2)
    : null;

  const stage3SampleCount = succeeded.filter((o) => o.stage3Triggered).length;
  const stage3SubquestionCount = allSubs.filter((s) => s.arbiterTriggered).length;
  const needsReviewCount = succeeded.filter((o) => o.status === "needs_review").length;

  const durations = succeeded.map((o) => o.durationMs);
  const avgDurationMs = succeededCount > 0 ? Math.round(durations.reduce((a, b) => a + b, 0) / succeededCount) : 0;
  const avgStage1DurationMs = succeededCount > 0 ? Math.round(succeeded.reduce((s, o) => s + o.stage1DurationMs, 0) / succeededCount) : 0;
  const avgStage2DurationMs = succeededCount > 0 ? Math.round(succeeded.reduce((s, o) => s + o.stage2DurationMs, 0) / succeededCount) : 0;
  const avgStage3DurationMs = succeededCount > 0 ? Math.round(succeeded.reduce((s, o) => s + o.stage3DurationMs, 0) / succeededCount) : 0;
  const avgModelCalls = succeededCount > 0 ? round(succeeded.reduce((s, o) => s + o.modelCallCount, 0) / succeededCount, 2) : 0;

  const totalPromptTokens = succeeded.reduce((s, o) => s + o.tokens.promptTokens, 0);
  const totalCompletionTokens = succeeded.reduce((s, o) => s + o.tokens.completionTokens, 0);
  const totalReasoningTokens = succeeded.reduce((s, o) => s + o.tokens.reasoningTokens, 0);
  const totalCachedPromptTokens = succeeded.reduce((s, o) => s + o.tokens.cachedPromptTokens, 0);
  const totalTokens = succeeded.reduce((s, o) => s + o.tokens.totalTokens, 0);

  const cacheDenom = totalCachedPromptTokens > totalPromptTokens
    ? totalPromptTokens + totalCachedPromptTokens
    : totalPromptTokens;

  return {
    sampleCount,
    succeededCount,
    failedCount,
    exactMatchCount,
    exactMatchRatePct: sampleCount > 0 ? round((exactMatchCount / sampleCount) * 100, 2) : 0,
    subquestionCount,
    subquestionExactMatchCount,
    subquestionExactMatchRatePct: subquestionCount > 0 ? round((subquestionExactMatchCount / subquestionCount) * 100, 2) : 0,
    withinOnePointRatePct: sampleCount > 0 ? round((withinOneCount / sampleCount) * 100, 2) : 0,
    withinTenPctRatePct: sampleCount > 0 ? round((withinTenCount / sampleCount) * 100, 2) : 0,
    mae: round(mae, 4),
    normalizedMaePct: round(normalizedMaePct, 2),
    qwk,
    washoutFalsePositives,
    washoutDenominator,
    washoutFprPct,
    proofShortCircuitErrors,
    proofShortCircuitDenominator,
    proofShortCircuitRatePct,
    stage3SampleCount,
    stage3SampleRatePct: succeededCount > 0 ? round((stage3SampleCount / succeededCount) * 100, 2) : 0,
    stage3SubquestionCount,
    stage3SubquestionRatePct: subquestionCount > 0 ? round((stage3SubquestionCount / subquestionCount) * 100, 2) : 0,
    needsReviewCount,
    needsReviewRatePct: succeededCount > 0 ? round((needsReviewCount / succeededCount) * 100, 2) : 0,
    avgDurationMs,
    p50DurationMs: Math.round(percentile(durations, 50)),
    p95DurationMs: Math.round(percentile(durations, 95)),
    avgStage1DurationMs,
    avgStage2DurationMs,
    avgStage3DurationMs,
    avgModelCalls,
    totalTokens,
    avgTotalTokens: succeededCount > 0 ? Math.round(totalTokens / succeededCount) : 0,
    avgPromptTokens: succeededCount > 0 ? Math.round(totalPromptTokens / succeededCount) : 0,
    avgCompletionTokens: succeededCount > 0 ? Math.round(totalCompletionTokens / succeededCount) : 0,
    avgReasoningTokens: succeededCount > 0 ? Math.round(totalReasoningTokens / succeededCount) : 0,
    avgCachedPromptTokens: succeededCount > 0 ? Math.round(totalCachedPromptTokens / succeededCount) : 0,
    cacheHitRatePct: cacheDenom > 0 ? round((totalCachedPromptTokens / cacheDenom) * 100, 2) : 0
  };
}

function classifyAcademicDelta(relativeChangePct: number | null): string {
  if (relativeChangePct === null || !Number.isFinite(relativeChangePct)) return "N/A";
  const abs = Math.abs(relativeChangePct);
  if (abs < 3.0) return "微小差异 / 基本相当";
  if (abs < 10.0) return "小幅变化 / 轻微差异";
  if (abs < 25.0) return "明显变化 / 较显著差异";
  return "大幅变化 / 显著跨档";
}

function fmtPct(v: number | null): string {
  return v === null ? "N/A" : `${v.toFixed(2)}%`;
}

function fmtNum(v: number | null, digits = 3): string {
  return v === null ? "N/A" : v.toFixed(digits);
}

function cohortDisplayLabel(datasetType: EvalDatasetType, split: EvalSplit): string {
  const dsLabel = datasetType === "synthetic"
    ? "合成答卷测试成绩（Synthetic Visual Benchmark）"
    : "真实学生答卷测试成绩（Real Student Benchmark）";
  const splitLabel = split === "dev" ? "Dev 开发集" : "Holdout 独立保留集";
  return `${dsLabel} — ${splitLabel}`;
}

function buildReportJson(params: {
  roundLabel: string;
  git: { branch: string; commitSha: string; dirty: boolean };
  runtimeConfig: EvalReportJson["runtimeConfig"];
  manifests: EvalReportJson["manifests"];
  outcomes: EvalSampleOutcome[];
}): EvalReportJson {
  const cohorts: EvalReportJson["cohorts"] = {};
  const keys: Array<{ key: string; datasetType: EvalDatasetType; split: EvalSplit }> = [
    { key: "synthetic_dev", datasetType: "synthetic", split: "dev" },
    { key: "synthetic_holdout", datasetType: "synthetic", split: "holdout" },
    { key: "real_dev", datasetType: "real", split: "dev" },
    { key: "real_holdout", datasetType: "real", split: "holdout" }
  ];

  for (const { key, datasetType, split } of keys) {
    const subset = params.outcomes.filter((o) => o.datasetType === datasetType && o.split === split);
    if (subset.length === 0) continue;

    const bySubject: Record<string, CohortMetrics> = {};
    for (const subj of [...new Set(subset.map((o) => o.subject))].sort()) {
      bySubject[subj] = computeCohortMetrics(subset.filter((o) => o.subject === subj));
    }

    const byParadigm: Record<string, CohortMetrics> = {};
    for (const paradigm of [...new Set(subset.map((o) => o.gradingParadigm))].sort()) {
      byParadigm[paradigm] = computeCohortMetrics(subset.filter((o) => o.gradingParadigm === paradigm));
    }

    const failureBreakdown: Record<string, number> = {};
    for (const o of subset) {
      if (o.failureCategory === "none") continue;
      failureBreakdown[o.failureCategory] = (failureBreakdown[o.failureCategory] ?? 0) + 1;
    }

    cohorts[key] = {
      label: cohortDisplayLabel(datasetType, split),
      datasetType,
      split,
      metrics: computeCohortMetrics(subset),
      bySubject,
      byParadigm,
      failureBreakdown
    };
  }

  return {
    schemaVersion: "equigrade-multi-subject-eval-v1",
    generatedAt: new Date().toISOString(),
    roundLabel: params.roundLabel,
    git: params.git,
    runtimeConfig: params.runtimeConfig,
    manifests: params.manifests,
    cohorts,
    outcomes: params.outcomes
  };
}

function renderMarkdownReport(report: EvalReportJson, previousReport?: EvalReportJson | null): string {
  const lines: string[] = [];
  lines.push(`# 衡准多学科真实端到端评测报告 — ${report.roundLabel}`);
  lines.push("");
  lines.push("> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。");
  lines.push("");
  lines.push("## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）");
  lines.push("");
  lines.push(`- **生成时间**：\`${report.generatedAt}\``);
  lines.push(`- **代码基线**：分支 \`${report.git.branch}\` / Commit \`${report.git.commitSha}\`${report.git.dirty ? " (working tree dirty)" : ""}`);
  lines.push(`- **真实模型端点**：\`${report.runtimeConfig.endpointName}\`${report.runtimeConfig.endpointId ? ` (\`${report.runtimeConfig.endpointId}\`)` : ""} | Base URL: \`${report.runtimeConfig.baseUrl}\``);
  lines.push(`- **模型与推理配置**：主模型 \`${report.runtimeConfig.visionModel}\` (reasoning=\`${report.runtimeConfig.reasoningEffort}\`) | Stage 3 仲裁 \`${report.runtimeConfig.arbiterModel}\` (reasoning=\`${report.runtimeConfig.arbiterReasoningEffort}\`) | Blind Perception=\`${report.runtimeConfig.blindPerceptionEnabled}\` | Timeout=\`${report.runtimeConfig.timeoutMs}ms\` | Concurrency=\`${report.runtimeConfig.concurrency}\``);
  lines.push(`- **隔离数据目录**：\`${report.runtimeConfig.dataDir}\``);
  lines.push("");
  lines.push("| 清单绝对路径 | 总条目 | `@image-qc` 放行 | 退回跳过 | 未核图跳过 |");
  lines.push("|---|---:|---:|---:|---:|");
  for (const m of report.manifests) {
    lines.push(`| \`${m.path}\` | ${m.totalEntries} | ${m.acceptedCount} | ${m.rejectedSkippedCount} | ${m.unverifiedSkippedCount} |`);
  }
  lines.push("");

  lines.push("## 2. 分层定量总览（Synthetic vs Real / Dev vs Holdout）");
  lines.push("");
  for (const [cohortKey, cohort] of Object.entries(report.cohorts)) {
    const m = cohort.metrics;
    lines.push(`### ${cohort.label} (\`${cohortKey}\`)`);
    lines.push("");
    lines.push("| 指标 | 数值 | 说明 |");
    lines.push("|---|---:|---|");
    lines.push(`| 样本数 (成功/失败) | ${m.sampleCount} (${m.succeededCount}/${m.failedCount}) | 总小问数 ${m.subquestionCount} |`);
    lines.push(`| 整题精确匹配率 (Exact Match) | **${fmtPct(m.exactMatchRatePct)}** (${m.exactMatchCount}/${m.sampleCount}) | 小问级精确匹配率 ${fmtPct(m.subquestionExactMatchRatePct)} (${m.subquestionExactMatchCount}/${m.subquestionCount}) |`);
    lines.push(`| 误差 ≤ 1 分 / ≤ 10% 占比 | ${fmtPct(m.withinOnePointRatePct)} / ${fmtPct(m.withinTenPctRatePct)} | 辅助参考，严禁替代 Exact Match |`);
    lines.push(`| MAE / 归一化 MAE | **${fmtNum(m.mae, 3)}** / ${fmtPct(m.normalizedMaePct)} | 绝对分差均值 / 满分归一化误差 |`);
    lines.push(`| QWK (二次加权 Kappa) | **${fmtNum(m.qwk, 4)}** | 跨题型异构满分按 0..100 归一计算 |`);
    lines.push(`| Washout 假阳性率 | **${fmtPct(m.washoutFprPct)}** (${m.washoutFalsePositives}/${m.washoutDenominator}) | 涂改/错字非满分槽位被洗白加分比例 |`);
    lines.push(`| 证明短路误判率 | **${fmtPct(m.proofShortCircuitRatePct)}** (${m.proofShortCircuitErrors}/${m.proofShortCircuitDenominator}) | \`process_required\` 非满分槽位被错误判满比例 |`);
    lines.push(`| Stage 3 升级率 (卷/小问) | ${fmtPct(m.stage3SampleRatePct)} (${m.stage3SampleCount}) / ${fmtPct(m.stage3SubquestionRatePct)} (${m.stage3SubquestionCount}) | 需人工复核率 ${fmtPct(m.needsReviewRatePct)} (${m.needsReviewCount}) |`);
    lines.push(`| 延迟 (Avg / P50 / P95) | ${(m.avgDurationMs / 1000).toFixed(2)}s / ${(m.p50DurationMs / 1000).toFixed(2)}s / ${(m.p95DurationMs / 1000).toFixed(2)}s | Stage1 ${(m.avgStage1DurationMs / 1000).toFixed(2)}s / Stage2 ${(m.avgStage2DurationMs / 1000).toFixed(2)}s / Stage3 ${(m.avgStage3DurationMs / 1000).toFixed(2)}s |`);
    lines.push(`| Token 消耗 (总计 / 卷均) | ${m.totalTokens.toLocaleString()} / ${m.avgTotalTokens.toLocaleString()} | Prompt ${m.avgPromptTokens} / Comp ${m.avgCompletionTokens} / Reas ${m.avgReasoningTokens} / CacheHit ${fmtPct(m.cacheHitRatePct)} / AvgCalls ${m.avgModelCalls} |`);
    lines.push("");

    lines.push("#### 按学科拆解");
    lines.push("");
    lines.push("| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |");
    lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const [subject, sm] of Object.entries(cohort.bySubject)) {
      lines.push(`| \`${subject}\` | ${sm.sampleCount} | ${fmtPct(sm.exactMatchRatePct)} (${sm.exactMatchCount}/${sm.sampleCount}) | ${fmtNum(sm.mae, 3)} | ${fmtNum(sm.qwk, 4)} | ${fmtPct(sm.washoutFprPct)} | ${fmtPct(sm.proofShortCircuitRatePct)} | ${fmtPct(sm.stage3SampleRatePct)} | ${(sm.avgDurationMs / 1000).toFixed(2)} | ${sm.avgTotalTokens} |`);
    }
    lines.push("");

    lines.push("#### 按评分范式拆解");
    lines.push("");
    lines.push("| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |");
    lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const [paradigm, pm] of Object.entries(cohort.byParadigm)) {
      lines.push(`| \`${paradigm}\` | ${pm.sampleCount} | ${fmtPct(pm.exactMatchRatePct)} (${pm.exactMatchCount}/${pm.sampleCount}) | ${fmtNum(pm.mae, 3)} | ${fmtNum(pm.qwk, 4)} | ${fmtPct(pm.washoutFprPct)} | ${fmtPct(pm.proofShortCircuitRatePct)} | ${fmtPct(pm.stage3SampleRatePct)} | ${(pm.avgDurationMs / 1000).toFixed(2)} |`);
    }
    lines.push("");

    const failEntries = Object.entries(cohort.failureBreakdown).sort((a, b) => b[1] - a[1]);
    if (failEntries.length > 0) {
      lines.push("#### 失败根因分布");
      lines.push("");
      lines.push("| 失败类别 | 样本数 |");
      lines.push("|---|---:|");
      for (const [cat, count] of failEntries) {
        lines.push(`| \`${cat}\` | ${count} |`);
      }
      lines.push("");
    }
  }

  if (previousReport) {
    lines.push(`## 3. 轮次横向对比（基线 \`${previousReport.roundLabel}\` → 当前 \`${report.roundLabel}\`）`);
    lines.push("");
    lines.push("| 数据分层 | 指标 | 基线值 | 当前值 | 绝对差值 (Δ) | 相对变化 (%) | 学术显著性分级 |");
    lines.push("|---|---|---:|---:|---:|---:|---|");
    for (const [cohortKey, cohort] of Object.entries(report.cohorts)) {
      const prev = previousReport.cohorts[cohortKey];
      if (!prev) continue;
      const pairs: Array<[string, number | null, number | null, string]> = [
        ["精确匹配率 (%)", prev.metrics.exactMatchRatePct, cohort.metrics.exactMatchRatePct, "%"],
        ["MAE", prev.metrics.mae, cohort.metrics.mae, ""],
        ["QWK", prev.metrics.qwk, cohort.metrics.qwk, ""],
        ["Washout FPR (%)", prev.metrics.washoutFprPct, cohort.metrics.washoutFprPct, "%"],
        ["证明短路误判率 (%)", prev.metrics.proofShortCircuitRatePct, cohort.metrics.proofShortCircuitRatePct, "%"]
      ];
      for (const [name, baseVal, curVal, suffix] of pairs) {
        const delta = baseVal !== null && curVal !== null ? curVal - baseVal : null;
        const relPct = baseVal !== null && curVal !== null && Math.abs(baseVal) > 1e-9
          ? ((curVal - baseVal) / Math.abs(baseVal)) * 100
          : null;
        lines.push(
          `| \`${cohortKey}\` | ${name} | ${baseVal === null ? "N/A" : `${baseVal.toFixed(3)}${suffix}`} | ${curVal === null ? "N/A" : `${curVal.toFixed(3)}${suffix}`} | ${delta === null ? "N/A" : `${delta >= 0 ? "+" : ""}${delta.toFixed(3)}${suffix}`} | ${relPct === null ? "N/A" : `${relPct >= 0 ? "+" : ""}${relPct.toFixed(2)}%`} | ${classifyAcademicDelta(relPct)} |`
        );
      }
    }
    lines.push("");

    const prevMap = new Map(previousReport.outcomes.map((o) => [o.sampleId, o]));
    const fixed = report.outcomes.filter((o) => {
      const p = prevMap.get(o.sampleId);
      return p && !p.exactMatch && o.exactMatch;
    });
    const regressed = report.outcomes.filter((o) => {
      const p = prevMap.get(o.sampleId);
      return p && p.exactMatch && !o.exactMatch;
    });
    lines.push(`- **本轮修复样本 (${fixed.length})**：${fixed.length > 0 ? fixed.map((o) => `\`${o.sampleId}\``).join("、") : "无"}`);
    lines.push(`- **本轮退化样本 (${regressed.length})**：${regressed.length > 0 ? regressed.map((o) => `\`${o.sampleId}\``).join("、") : "无"}`);
    lines.push("");
  }

  const failures = report.outcomes.filter((o) => !o.exactMatch || o.status === "failed");
  lines.push(`## ${previousReport ? "4" : "3"}. 失败样本逐案根因诊断与派单清单（共 ${failures.length} 例）`);
  lines.push("");
  if (failures.length === 0) {
    lines.push("本轮全部样本精确匹配，无失败案例。");
    lines.push("");
  } else {
    lines.push("| sampleId | 分层 | 学科 / 范式 | GT → Pred (Δ) | 状态 | 失败归类 | 建议责任方 | 诊断摘要 |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const f of failures) {
      const deltaStr = `${f.scoreDiff >= 0 ? "+" : ""}${f.scoreDiff}`;
      lines.push(
        `| \`${f.sampleId}\` | \`${f.datasetType}/${f.split}\` | \`${f.subject}\` / \`${f.gradingParadigm}\` | ${f.expectedTotalScore} → ${f.predictedTotalScore} (${deltaStr}) | \`${f.status}\` | \`${f.failureCategory}\` | ${f.recommendedOwner ?? "@arch-core"} | ${f.diagnosticSummary.replace(/\|/g, "\\|")} |`
      );
    }
    lines.push("");

    for (const f of failures) {
      lines.push(`### 失败案例 \`${f.sampleId}\` (\`${f.subject}\` / \`${f.gradingParadigm}\` / \`${f.datasetType}-${f.split}\`)`);
      lines.push("");
      lines.push(`- **图片路径**：\`${f.imagePath}\``);
      if (f.rubricPath) lines.push(`- **Rubric 路径**：\`${f.rubricPath}\``);
      lines.push(`- **审计落盘目录**：\`${f.auditDir}\``);
      lines.push(`- **总分对比**：GT=\`${f.expectedTotalScore}/${f.maxScore}\` vs Pred=\`${f.predictedTotalScore}/${f.maxScore}\` (Δ=${f.scoreDiff >= 0 ? "+" : ""}${f.scoreDiff}) | 归类=\`${f.failureCategory}\` | 建议责任方=${f.recommendedOwner ?? "@arch-core"}`);
      if (f.pixelObservedTranscription) {
        lines.push(`- **核图基准转录**：${f.pixelObservedTranscription}`);
      }
      if (f.qcNotes) {
        lines.push(`- **QC 备注**：${f.qcNotes}`);
      }
      if (f.errorMessage) {
        lines.push(`- **错误详情**：\`${f.errorMessage}\``);
      }
      if (f.subquestions.length > 0) {
        lines.push("- **逐小问审计轨迹**：");
        for (const sq of f.subquestions) {
          const triggers = sq.conflictTriggers.length > 0 ? sq.conflictTriggers.join(",") : "none";
          const pts = sq.predictedPointDecisions
            .map((d) => `${d.pointId}:${d.status}(${d.awardedScore}/${d.maxScore})`)
            .join("; ");
          lines.push(
            `  - \`${sq.subquestionId}\` (${sq.finalAnswerPolicy}/${sq.scoringAggregation}): GT=${sq.expectedScore}/${sq.maxScore} vs Pred=${sq.predictedScore}/${sq.maxScore} | finalStatus=\`${sq.predictedFinalStatus}\` | stage=\`${sq.resolutionStage}\` | triggers=\`${triggers}\` | observed=\`${sq.finalObservedAnswer}\` | points=[${pts}]`
          );
          if (sq.pointStatusMismatches.length > 0) {
            lines.push(`    - 评分点状态差异：${sq.pointStatusMismatches.join("；")}`);
          }
        }
      }
      lines.push("");
    }
  }

  return `${lines.join("\n").trim()}\n`;
}

async function loadCache(cachePath: string): Promise<Map<string, EvalCacheEntry>> {
  const map = new Map<string, EvalCacheEntry>();
  if (!existsSync(cachePath)) return map;
  const content = await readFile(cachePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as EvalCacheEntry;
      if (parsed && typeof parsed.cacheKey === "string" && parsed.outcome) {
        map.set(parsed.cacheKey, parsed);
      }
    } catch {
      // ignore truncated trailing line
    }
  }
  return map;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function loop(): Promise<void> {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  }
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => loop()));
  return results;
}

function buildEffectiveModelConfig(
  storedConfig: ModelConfigInput,
  options: CliOptions
): {
  config: ModelConfigInput;
  endpointName: string;
  endpointId?: string;
  visionModel: string;
  arbiterModel: string;
  reasoningEffort: TeacherReasoningEffort;
  arbiterReasoningEffort: TeacherReasoningEffort;
  blindPerceptionEnabled: boolean;
} {
  let base = { ...storedConfig };
  let endpointName = storedConfig.name;
  let endpointId: string | undefined;

  if (options.endpointId) {
    const ep = (storedConfig.customEndpoints ?? []).find((item) => item.id.trim() === options.endpointId);
    if (!ep) {
      throw new Error(`未在配置中找到 customEndpointId="${options.endpointId}"`);
    }
    endpointName = ep.name;
    endpointId = ep.id;
    const epDefaultModel = ep.defaultModel?.trim();
    base = {
      ...base,
      name: ep.name,
      baseUrl: ep.baseUrl.trim().replace(/\/+$/, ""),
      apiKey: ep.apiKey?.trim() || undefined,
      visionModel: options.model || epDefaultModel || base.visionModel,
      textModel: options.model || epDefaultModel || base.textModel
    };
  }

  const visionModel = options.model || base.visionModel;
  const arbiterModel = options.arbiterModel
    || options.model
    || (!options.endpointId ? base.modelRoutes?.nextgen_conflict_arbiter?.model?.trim() : "")
    || visionModel;
  const reasoningEffort: TeacherReasoningEffort = options.reasoning
    ?? base.modelRoutes?.nextgen_rubric_judge?.reasoningEffort
    ?? base.teacherReasoningEffort
    ?? "low";
  const arbiterReasoningEffort: TeacherReasoningEffort = options.arbiterReasoning
    ?? "high";
  const blindPerceptionEnabled = options.blindPerception === "on"
    ? true
    : options.blindPerception === "off"
      ? false
      : (base.nextgenBlindPerceptionEnabled !== false);
  const timeoutMs = options.timeoutMs ?? Math.max(base.timeoutMs || 30_000, 120_000);

  const effectiveConfig: ModelConfigInput = {
    ...base,
    visionModel,
    textModel: options.model || base.textModel,
    timeoutMs,
    maxOutputTokens: Math.max(base.maxOutputTokens ?? 32_768, 32_768),
    maxConcurrency: Math.max(base.maxConcurrency ?? 4, options.concurrency * 2),
    gradingWorkflowVersion: "nextgen",
    nextgenBlindPerceptionEnabled: blindPerceptionEnabled,
    teacherReasoningEffort: reasoningEffort,
    modelRoutes: {
      ...base.modelRoutes,
      nextgen_blind_perception: {
        ...base.modelRoutes?.nextgen_blind_perception,
        endpoint: "teacher",
        customEndpointId: undefined,
        model: visionModel,
        reasoningEffort
      },
      nextgen_rubric_judge: {
        ...base.modelRoutes?.nextgen_rubric_judge,
        endpoint: "teacher",
        customEndpointId: undefined,
        model: visionModel,
        reasoningEffort
      },
      nextgen_conflict_arbiter: {
        ...base.modelRoutes?.nextgen_conflict_arbiter,
        endpoint: "teacher",
        customEndpointId: undefined,
        model: arbiterModel,
        reasoningEffort: arbiterReasoningEffort
      }
    }
  };

  return {
    config: effectiveConfig,
    endpointName,
    endpointId,
    visionModel,
    arbiterModel,
    reasoningEffort,
    arbiterReasoningEffort,
    blindPerceptionEnabled
  };
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  if (options.sourceDataDir) {
    await syncReadOnlyDataCopy(options.sourceDataDir, options.dataDir);
  }

  // Must set APP_DATA_DIR & NODE_ENV BEFORE importing configStore/systemLog/workflows!
  process.env.APP_DATA_DIR = options.dataDir;
  process.env.NODE_ENV = "test";

  const [
    { requireModelConfig, toPublicConfig },
    { callStructured },
    { rubricSchema },
    { gradeStudentAnswer },
    { getOperationModelCalls, releaseOperationModelCalls },
    { shutdownAgyAcpDaemon }
  ] = await Promise.all([
    import("../server/configStore.js"),
    import("../server/modelClient.js"),
    import("../server/schemas.js"),
    import("../server/workflows.js"),
    import("../server/systemLog.js"),
    import("../server/agyAcpClient.js")
  ]);

  try {
    const storedConfig = await requireModelConfig();
    const effective = buildEffectiveModelConfig(storedConfig, options);

  if (options.checkConnection) {
    const publicSummary = toPublicConfig(storedConfig);
    console.log("[Eval Connectivity Check] 只读配置摘要（已脱敏）:");
    console.log(JSON.stringify({
      dataDir: options.dataDir,
      selectedEndpoint: effective.endpointName,
      selectedEndpointId: effective.endpointId ?? "(primary)",
      baseUrl: effective.config.baseUrl,
      visionModel: effective.visionModel,
      arbiterModel: effective.arbiterModel,
      reasoningEffort: effective.reasoningEffort,
      blindPerceptionEnabled: effective.blindPerceptionEnabled,
      timeoutMs: effective.config.timeoutMs,
      availableCustomEndpoints: (publicSummary.customEndpoints ?? []).map((e) => ({
        id: e.id,
        name: e.name,
        baseUrl: e.baseUrl,
        defaultModel: e.defaultModel,
        hasApiKey: e.hasApiKey
      }))
    }, null, 2));

    const testPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAABJElEQVR4nO3RQQ0CQRBFwRWBphGBCIThBQd7xsHeVwFXXjpTL19Ap+t4KO2oD9g9AHEA4gDEAYgDEAcg7ifAd60RW+/niAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARiz/LID+uQAGDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANgcYL3OEbs+a8QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACOWfxZA/1wAAwYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABsDqD/BCAOQByAOABxAOIAxAGIuwGhpQ3AHxJWhgAAAABJRU5ErkJggg==";
    const probeTimeoutMs = Math.min(effective.config.timeoutMs, 60_000);
    const probe = await callStructured<{ status: string }>(
      {
        ...effective.config,
        timeoutMs: probeTimeoutMs,
        maxRetries: 0,
        maxOutputTokens: Math.min(effective.config.maxOutputTokens, 512)
      },
      {
        model: effective.visionModel,
        system: "Return only valid JSON. Do not include markdown.",
        prompt: "Inspect the supplied RGB test image. Return {\"status\":\"ok\"}.",
        images: [{
          mimeType: "image/png",
          base64: testPngBase64,
          label: "[视觉连接测试图：128x128 RGB PNG]"
        }],
        schemaName: "eval_connection_test",
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { status: { type: "string" } },
          required: ["status"]
        },
        validate: (value) => {
          const obj = value as { status?: unknown };
          if (!obj || typeof obj.status !== "string") throw new Error("status 必须是字符串");
          return { status: obj.status };
        },
        reasoningEffort: effective.reasoningEffort
      }
    );
    console.log("[Eval Connectivity Check] 真实视觉模型连通性测试通过:");
    console.log(JSON.stringify({
      ok: true,
      model: effective.visionModel,
      durationMs: probe.durationMs,
      outputMode: probe.outputMode,
      data: probe.data
    }, null, 2));
    return;
  }

  const manifestFiles = await discoverManifestFiles(options.manifestPaths);
  if (manifestFiles.length === 0) {
    throw new Error("未发现任何 *.verified.json 清单文件；请先等待 @image-qc 核图签字放行，或通过 --manifest 显式指定路径");
  }

  const { samples: allVerifiedSamples, manifestStats } = await loadVerifiedSamples(manifestFiles, rubricSchema);
  const filteredSamples = allVerifiedSamples.filter((s) => {
    if (options.subjects && !options.subjects.has(s.subject)) return false;
    if (options.paradigms && !options.paradigms.has(s.gradingParadigm)) return false;
    if (options.split !== "all" && s.split !== options.split) return false;
    if (options.datasetType !== "all" && s.datasetType !== options.datasetType) return false;
    if (options.sampleIds && !options.sampleIds.has(s.sampleId)) return false;
    return true;
  });

  if (filteredSamples.length === 0) {
    throw new Error("按当前过滤条件筛选后无待评测的 @image-qc 放行样本");
  }

  const git = getGitMetadata();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPrefix = options.outPrefix || `${options.roundLabel}-${timestamp}`;
  const auditDir = options.auditDir || path.join(PROJECT_ROOT, "tmp", "eval-runs", outPrefix);
  const cachePath = options.cachePath || path.join(auditDir, "eval-cache.jsonl");

  await mkdir(options.outDir, { recursive: true });
  await mkdir(auditDir, { recursive: true });
  await mkdir(path.dirname(cachePath), { recursive: true });

  const cacheMap = options.resume ? await loadCache(cachePath) : new Map<string, EvalCacheEntry>();
  let cacheWriteChain = Promise.resolve();
  const appendCache = (entry: EvalCacheEntry): Promise<void> => {
    const line = `${JSON.stringify(entry)}\n`;
    cacheWriteChain = cacheWriteChain.then(() => appendFile(cachePath, line, "utf8"));
    return cacheWriteChain;
  };

  console.log(
    `[EquiGrade Multi-Subject Eval] Round=${options.roundLabel} | 样本=${filteredSamples.length} | 端点=${effective.endpointName} (${effective.config.baseUrl}) | 模型=${effective.visionModel} (reasoning=${effective.reasoningEffort}, arbiter=${effective.arbiterModel}/${effective.arbiterReasoningEffort}, blind=${effective.blindPerceptionEnabled}) | 并发=${options.concurrency}`
  );

  let resumedCount = 0;
  let executedCount = 0;

  const outcomes = await mapWithConcurrency(filteredSamples, options.concurrency, async (sample, idx) => {
    const cacheKey = [
      git.commitSha,
      sample.sampleId,
      sample.rubricHash,
      effective.config.baseUrl,
      effective.visionModel,
      effective.arbiterModel,
      effective.reasoningEffort,
      effective.arbiterReasoningEffort,
      String(effective.blindPerceptionEnabled)
    ].join("|");

    const cached = cacheMap.get(cacheKey);
    if (cached && cached.outcome.status !== "failed") {
      resumedCount += 1;
      console.log(
        `  [${idx + 1}/${filteredSamples.length}] [CACHE] ${sample.sampleId} (${sample.subject}/${sample.gradingParadigm}) GT=${cached.outcome.expectedTotalScore} Pred=${cached.outcome.predictedTotalScore} ${cached.outcome.exactMatch ? "OK" : "DIFF"}`
      );
      return cached.outcome;
    }

    const safeId = sample.sampleId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const sampleAuditDir = path.join(auditDir, safeId);
    await mkdir(sampleAuditDir, { recursive: true });

    if (options.recomputeFromAudit) {
      const resultFile = path.join(sampleAuditDir, "grading-result.json");
      const callsFile = path.join(sampleAuditDir, "model-calls.json");
      if (!existsSync(resultFile)) {
        throw new Error(`--recompute-from-audit 缺少已落盘结果文件: ${resultFile}`);
      }
      const persistedResult = JSON.parse(await readFile(resultFile, "utf8")) as GradingResult;
      const persistedCalls = existsSync(callsFile)
        ? (JSON.parse(await readFile(callsFile, "utf8")) as ModelCallHistoryEntry[])
        : [];
      const durationMs = persistedResult.metrics?.durationMs ?? 0;
      const outcome = buildOutcomeFromGradingResult({
        sample,
        result: persistedResult,
        modelCalls: persistedCalls,
        durationMs,
        sampleAuditDir
      });
      resumedCount += 1;
      return outcome;
    }

    const started = performance.now();
    try {
      const imageBuffer = await readFile(sample.imagePath);
      const mimeType = await detectImageMime(imageBuffer, sample.imagePath);
      const [questionImages, referenceImages] = await Promise.all([
        loadGradingImages(sample.questionImagePaths, "题目图"),
        loadGradingImages(sample.referenceImagePaths, "参考解答图")
      ]);

      let graded: Awaited<ReturnType<typeof gradeStudentAnswer>> | null = null;
      const retryDelaysMs = [4_000, 10_000];
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        try {
          graded = await gradeStudentAnswer(effective.config, {
            id: `eval-${options.roundLabel}-${safeId}-${Date.now()}`,
            studentId: sample.sampleId,
            fileName: path.basename(sample.imagePath),
            mimeType,
            imageBuffer,
            rubric: sample.rubric,
            questionText: sample.questionText,
            referenceText: sample.referenceText,
            questionImages,
            referenceImages
          });
          break;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isTransient = /\b(?:429|500|502|503|504|524)\b|fetch failed|timeout|terminated|流式响应.*中断|ECONNRESET|ETIMEDOUT/i.test(msg);
          if (!isTransient || attempt === retryDelaysMs.length) {
            throw err;
          }
          const waitMs = retryDelaysMs[attempt]!;
          console.warn(`  [Retry ${attempt + 1}/${retryDelaysMs.length}] ${sample.sampleId} 瞬时异常，${waitMs / 1000}s 后重试: ${msg.slice(0, 140)}`);
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
      }

      if (!graded) {
        throw new Error(`样本 ${sample.sampleId} 未返回批改结果`);
      }

      const durationMs = Math.round(performance.now() - started);
      const modelCalls = getOperationModelCalls(graded.operationId);
      releaseOperationModelCalls(graded.operationId);

      // Persist raw audit files inside gitignored auditDir (never in git)
      await writeFile(path.join(sampleAuditDir, "grading-result.json"), JSON.stringify(graded.result, null, 2), "utf8");
      await writeFile(path.join(sampleAuditDir, "model-calls.json"), JSON.stringify(modelCalls, null, 2), "utf8");
      if (graded.result.nextgenAudit) {
        await writeFile(path.join(sampleAuditDir, "nextgen-audit.json"), JSON.stringify(graded.result.nextgenAudit, null, 2), "utf8");
      }

      const outcome = buildOutcomeFromGradingResult({
        sample,
        result: graded.result,
        modelCalls,
        durationMs,
        sampleAuditDir
      });
      executedCount += 1;
      await appendCache({ cacheKey, cachedAt: new Date().toISOString(), outcome });

      console.log(
        `  [${idx + 1}/${filteredSamples.length}] ${sample.sampleId} (${sample.subject}/${sample.gradingParadigm}/${sample.datasetType}-${sample.split}) GT=${outcome.expectedTotalScore}/${outcome.maxScore} Pred=${outcome.predictedTotalScore}/${outcome.maxScore} [${outcome.exactMatch ? "EXACT" : outcome.failureCategory}] | calls=${outcome.modelCallCount} | ${(durationMs / 1000).toFixed(1)}s | tokens=${outcome.tokens.totalTokens}`
      );
      return outcome;
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      const failedOutcome = buildFailedOutcome(sample, err, durationMs, sampleAuditDir);
      await writeFile(
        path.join(sampleAuditDir, "error.json"),
        JSON.stringify({ sampleId: sample.sampleId, error: failedOutcome.errorMessage, durationMs }, null, 2),
        "utf8"
      );
      executedCount += 1;
      console.error(
        `  [${idx + 1}/${filteredSamples.length}] [FAILED] ${sample.sampleId} (${sample.subject}): ${failedOutcome.errorMessage}`
      );
      return failedOutcome;
    }
  });

  await cacheWriteChain;

  let previousReport: EvalReportJson | null = null;
  if (options.comparePath) {
    if (!existsSync(options.comparePath)) {
      throw new Error(`未找到对比基线报告: ${options.comparePath}`);
    }
    previousReport = JSON.parse(await readFile(options.comparePath, "utf8")) as EvalReportJson;
  }

  const reportJson = buildReportJson({
    roundLabel: options.roundLabel,
    git,
    runtimeConfig: {
      endpointName: effective.endpointName,
      endpointId: effective.endpointId,
      baseUrl: effective.config.baseUrl,
      visionModel: effective.visionModel,
      arbiterModel: effective.arbiterModel,
      reasoningEffort: effective.reasoningEffort,
      arbiterReasoningEffort: effective.arbiterReasoningEffort,
      blindPerceptionEnabled: effective.blindPerceptionEnabled,
      timeoutMs: effective.config.timeoutMs,
      concurrency: options.concurrency,
      dataDir: options.dataDir
    },
    manifests: manifestStats,
    outcomes
  });

  const reportMarkdown = renderMarkdownReport(reportJson, previousReport);
  const jsonReportPath = path.join(options.outDir, `${outPrefix}.json`);
  const mdReportPath = path.join(options.outDir, `${outPrefix}.md`);
  await writeFile(jsonReportPath, JSON.stringify(reportJson, null, 2), "utf8");
  await writeFile(mdReportPath, reportMarkdown, "utf8");

  console.log(`\n[EquiGrade Multi-Subject Eval] 完成 | 新执行=${executedCount} | 缓存复用=${resumedCount}`);
  console.log(`  - Markdown 报告: ${mdReportPath}`);
  console.log(`  - JSON 报告:     ${jsonReportPath}`);
  console.log(`  - 原始审计目录:  ${auditDir}`);
  console.log(`  - 断点续跑缓存:  ${cachePath}`);
  } finally {
    shutdownAgyAcpDaemon();
  }
}

main().catch((err) => {
  console.error("[EquiGrade Multi-Subject Eval] 致命异常:", err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
