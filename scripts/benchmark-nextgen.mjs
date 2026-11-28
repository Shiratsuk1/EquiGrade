import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(scriptPath), "..");

// Re-exec under tsx automatically if run via plain `node scripts/benchmark-nextgen.mjs`
if (!process.env.HENGZHUN_BENCHMARK_TSX_ACTIVE) {
  const tsxCli = path.join(projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const child = spawnSync(
    process.execPath,
    [tsxCli, scriptPath, ...process.argv.slice(2)],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_ENV: "test",
        HENGZHUN_BENCHMARK_TSX_ACTIVE: "1"
      },
      stdio: "inherit"
    }
  );
  process.exit(child.status ?? 1);
}

process.env.NODE_ENV = "test";

function printHelp() {
  console.log(`
衡准 (EquiGrade) 论文 6 组受控消融实验与心理测量统计管线

用法:
  node scripts/benchmark-nextgen.mjs [options]

核心参数:
  --presets <list>              消融预设组，逗号分隔（默认: B1,B2,A1,A2,A3,Full）
  --dry-run                     离线模拟运行（零外部 API 调用），完整跑通统计与图表产物
  --synthetic                   使用内置确定性物理答卷合成夹具（可配合 --synthetic-count <N>）
  --synthetic-count <N>         合成样本数量（默认: 24）
  --manifest <path>             评测清单 JSON 路径（默认: .data/messy_small_test_set/manifest.json）
  --indices <list>              仅评测指定序号样本，逗号分隔（如 1,2,5）
  --model <name>                指定主视觉/评判模型
  --arbiter-model <name>        指定 Stage 3 冲突仲裁模型
  --reasoning <effort>          指定推理深度（none|low|medium|high，默认: low）
  --concurrency <n>             并发执行度（1~12，默认: 3）
  --seed <int>                  确定性随机种子（默认: 42，控制 Bootstrap 与干跑模拟）
  --bootstrap <int>             Bootstrap 重采样次数（默认: 1000）
  --out-dir <dir>               产物输出目录（默认: tmp/paper-ablation/<timestamp>）
  --cache <file>                断点续跑 JSONL 缓存路径（默认: <outDir>/ablation-cache.jsonl）
  --no-resume                   忽略已有缓存强制重跑（默认启用断点续跑）
  --ocr-cmd <command>           B2 组外部 OCR 命令钩子（{image} 会替换为图片绝对路径）
  --currency <CNY|USD>          费用核算币种（默认: CNY）
  --input-price-per-m <num>     主模型百万输入 Token 单价（默认: 2.0）
  --output-price-per-m <num>    主模型百万输出 Token 单价（默认: 6.0）
  --arbiter-input-price-per-m   仲裁模型百万输入 Token 单价（默认: 18.0）
  --arbiter-output-price-per-m  仲裁模型百万输出 Token 单价（默认: 72.0）
  --help                        显示本帮助信息

说明:
  - 采样温度严格硬锁定为 temperature = 0。
  - 输出产物: ablation-report.md, ablation-summary.json, ablation-details.csv,
    risk-coverage-curve.svg, risk-coverage-curve.html, ablation-cache.jsonl。
`.trim());
}

function parseCliArgs(argv) {
  const options = {
    help: false,
    presetsRaw: null,
    manifestPath: null,
    useSynthetic: false,
    syntheticCount: 24,
    indices: null,
    model: null,
    arbiterModel: null,
    reasoning: null,
    concurrency: 3,
    dryRun: false,
    seed: 42,
    bootstrapIterations: 1000,
    outDir: null,
    cachePath: null,
    resume: true,
    ocrCommand: null,
    currency: "CNY",
    inputPricePerMillion: 2.0,
    outputPricePerMillion: 6.0,
    arbiterInputPricePerMillion: 18.0,
    arbiterOutputPricePerMillion: 72.0
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--synthetic") {
      options.useSynthetic = true;
    } else if (arg === "--no-resume") {
      options.resume = false;
    } else if (arg === "--resume") {
      options.resume = true;
    } else if (arg === "--presets" && argv[i + 1]) {
      options.presetsRaw = argv[++i];
    } else if (arg === "--manifest" && argv[i + 1]) {
      options.manifestPath = path.resolve(projectRoot, argv[++i]);
    } else if (arg === "--synthetic-count" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 2 && n <= 2000) options.syntheticCount = n;
    } else if (arg === "--indices" && argv[i + 1]) {
      options.indices = new Set(
        argv[++i]
          .split(",")
          .map((token) => Number(token.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      );
    } else if (arg === "--model" && argv[i + 1]) {
      options.model = argv[++i].trim();
    } else if (arg === "--arbiter-model" && argv[i + 1]) {
      options.arbiterModel = argv[++i].trim();
    } else if (arg === "--reasoning" && argv[i + 1]) {
      options.reasoning = argv[++i].trim();
    } else if (arg === "--concurrency" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1 && n <= 12) options.concurrency = n;
    } else if (arg === "--seed" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) options.seed = Math.trunc(n);
    } else if (arg === "--bootstrap" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 10 && n <= 20000) options.bootstrapIterations = n;
    } else if (arg === "--out-dir" && argv[i + 1]) {
      options.outDir = argv[++i];
    } else if (arg === "--cache" && argv[i + 1]) {
      options.cachePath = argv[++i];
    } else if (arg === "--ocr-cmd" && argv[i + 1]) {
      options.ocrCommand = argv[++i];
    } else if (arg === "--currency" && argv[i + 1]) {
      const c = argv[++i].trim().toUpperCase();
      if (c === "CNY" || c === "USD") options.currency = c;
    } else if (arg === "--input-price-per-m" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) options.inputPricePerMillion = n;
    } else if (arg === "--output-price-per-m" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) options.outputPricePerMillion = n;
    } else if (arg === "--arbiter-input-price-per-m" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) options.arbiterInputPricePerMillion = n;
    } else if (arg === "--arbiter-output-price-per-m" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) options.arbiterOutputPricePerMillion = n;
    }
  }
  return options;
}

async function run() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    return;
  }

  const [{ parsePresetList, runAblationBenchmark }, { shutdownAgyAcpDaemon }] = await Promise.all([
    import("./lib/ablationRunner.ts"),
    import("../server/agyAcpClient.ts")
  ]);
  const presets = parsePresetList(cli.presetsRaw);

  try {
    const output = await runAblationBenchmark({
      projectRoot,
      presets,
      manifestPath: cli.manifestPath,
      useSynthetic: cli.useSynthetic,
      syntheticCount: cli.syntheticCount,
      indices: cli.indices,
      model: cli.model,
      arbiterModel: cli.arbiterModel,
      reasoningEffort: cli.reasoning,
      concurrency: cli.concurrency,
      dryRun: cli.dryRun,
      seed: cli.seed,
      temperature: 0,
      bootstrapIterations: cli.bootstrapIterations,
      outDir: cli.outDir,
      cachePath: cli.cachePath,
      resume: cli.resume,
      ocrCommand: cli.ocrCommand,
      pricing: {
        currency: cli.currency,
        inputPricePerMillion: cli.inputPricePerMillion,
        outputPricePerMillion: cli.outputPricePerMillion,
        arbiterInputPricePerMillion: cli.arbiterInputPricePerMillion,
        arbiterOutputPricePerMillion: cli.arbiterOutputPricePerMillion
      }
    });

    console.log("产出文件:");
    console.log(`  - Markdown 论文报告: ${output.reportMarkdownPath}`);
    console.log(`  - JSON 汇总指标:     ${output.summaryJsonPath}`);
    console.log(`  - CSV 逐卷明细:      ${output.detailsCsvPath}`);
    console.log(`  - SVG 风险覆盖曲线:  ${output.riskCoverageSvgPath}`);
    console.log(`  - HTML 自包含报告:   ${output.riskCoverageHtmlPath}`);
    console.log(`  - JSONL 续跑缓存:    ${output.cachePath}`);
  } finally {
    shutdownAgyAcpDaemon();
  }
}

run().catch((err) => {
  console.error("[EquiGrade Paper Ablation] 执行失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
