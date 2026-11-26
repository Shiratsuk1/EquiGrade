import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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

function parseCliArgs(argv) {
  const options = {
    manifestPath: path.join(projectRoot, ".data", "messy_small_test_set", "manifest.json"),
    indices: null,
    model: null,
    arbiterModel: null,
    reasoning: null,
    concurrency: 3,
    dryRun: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--manifest" && argv[i + 1]) {
      options.manifestPath = path.resolve(projectRoot, argv[++i]);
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
    }
  }
  return options;
}

function guessMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "image/png";
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function loop() {
    while (true) {
      const currentIndex = cursor++;
      if (currentIndex >= items.length) return;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => loop());
  await Promise.all(workers);
  return results;
}

async function run() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!existsSync(cli.manifestPath)) {
    throw new Error(`未找到评测清单文件: ${cli.manifestPath}`);
  }

  const manifestDir = path.dirname(cli.manifestPath);
  const rawEntries = JSON.parse(await readFile(cli.manifestPath, "utf8"));
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new Error("评测清单为空或格式非法");
  }

  const entries = cli.indices
    ? rawEntries.filter((entry) => cli.indices.has(Number(entry.index)))
    : rawEntries;
  if (entries.length === 0) {
    throw new Error("按 --indices 筛选后没有匹配的评测样本");
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(projectRoot, "tmp", "nextgen-benchmark", timestamp);
  await mkdir(outDir, { recursive: true });

  const { rubricSchema } = await import("../server/schemas.ts");

  if (cli.dryRun) {
    const validated = [];
    for (const item of entries) {
      const parsedRubric = rubricSchema.parse(item.rubric);
      const imagePath = path.resolve(manifestDir, item.copiedImageFile);
      if (!existsSync(imagePath)) {
        throw new Error(`样本 #${item.index} 图片不存在: ${imagePath}`);
      }
      const imgBuf = await readFile(imagePath);
      validated.push({
        index: item.index,
        category: item.category ?? "",
        templateTitle: parsedRubric.title,
        questionType: parsedRubric.questionType,
        subquestionCount: parsedRubric.subquestions.length,
        totalScore: parsedRubric.totalScore,
        imageBytes: imgBuf.length
      });
    }
    const drySummaryPath = path.join(outDir, "dry-run-summary.json");
    await writeFile(drySummaryPath, JSON.stringify({ mode: "dry-run", sampleCount: validated.length, samples: validated }, null, 2), "utf8");
    console.log(`[NextGen Benchmark · Dry Run] 已校验 ${validated.length} 份样本与评分标准，输出目录: ${outDir}`);
    return;
  }

  const { requireModelConfig } = await import("../server/configStore.ts");
  const { gradeStudentAnswer } = await import("../server/workflows.ts");
  const { getOperationModelCalls, releaseOperationModelCalls } = await import("../server/systemLog.ts");

  const storedConfig = await requireModelConfig();
  const normalizedBaseUrl = storedConfig.baseUrl.replace(/^(https?:)\/([^/])/, "$1//$2");
  const baseModel = cli.model || storedConfig.visionModel;
  const arbiterModel = cli.arbiterModel || cli.model || storedConfig.modelRoutes?.nextgen_conflict_arbiter?.model || baseModel;
  const effectiveReasoning = cli.reasoning || "low";

  const benchmarkConfig = {
    ...storedConfig,
    baseUrl: normalizedBaseUrl,
    maxOutputTokens: Math.max(storedConfig.maxOutputTokens ?? 16384, 16384),
    visionModel: baseModel,
    textModel: cli.model || storedConfig.textModel,
    teacherReasoningEffort: effectiveReasoning,
    maxConcurrency: Math.max(storedConfig.maxConcurrency ?? 2, cli.concurrency * 2),
    gradingWorkflowVersion: "nextgen",
    modelRoutes: {
      ...storedConfig.modelRoutes,
      nextgen_blind_perception: {
        endpoint: "teacher",
        ...storedConfig.modelRoutes?.nextgen_blind_perception,
        model: baseModel,
        reasoningEffort: effectiveReasoning
      },
      nextgen_rubric_judge: {
        endpoint: "teacher",
        ...storedConfig.modelRoutes?.nextgen_rubric_judge,
        model: baseModel,
        reasoningEffort: effectiveReasoning
      },
      nextgen_conflict_arbiter: {
        endpoint: "teacher",
        ...storedConfig.modelRoutes?.nextgen_conflict_arbiter,
        model: arbiterModel,
        reasoningEffort: "high"
      }
    }
  };

  console.log(
    `[NextGen Benchmark] 共 ${entries.length} 份样本 | 主模型: ${baseModel} (reasoning=${effectiveReasoning}) | 冲突仲裁模型: ${arbiterModel} (reasoning=high) | 并发=${cli.concurrency}`
  );

  const sampleReports = await mapWithConcurrency(entries, cli.concurrency, async (item) => {
    const sampleTag = String(item.index).padStart(2, "0");
    const sampleDir = path.join(outDir, `sample-${sampleTag}`);
    await mkdir(sampleDir, { recursive: true });

    const parsedRubric = rubricSchema.parse(item.rubric);
    const imagePath = path.resolve(manifestDir, item.copiedImageFile);
    const imageBuffer = await readFile(imagePath);

    const started = performance.now();
    let operationId = "";
    try {
      let graded;
      const retryDelaysMs = [4000, 10000, 20000];
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        try {
          graded = await gradeStudentAnswer(benchmarkConfig, {
            id: attempt === 0 ? `bench-${sampleTag}` : `bench-${sampleTag}-r${attempt}`,
            studentId: `SAMPLE-${sampleTag}`,
            fileName: path.basename(imagePath),
            mimeType: guessMimeType(imagePath),
            imageBuffer,
            rubric: parsedRubric,
            questionText: item.questionText || undefined,
            referenceText: item.referenceText || undefined
          });
          break;
        } catch (err) {
          if (attempt >= retryDelaysMs.length) throw err;
          const waitMs = retryDelaysMs[attempt];
          console.warn(
            `  #${sampleTag} 第 ${attempt + 1} 次请求受网关波动影响，${waitMs / 1000}s 后重试: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`
          );
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
      operationId = graded.operationId;
      const elapsedMs = Math.round(performance.now() - started);
      const modelCalls = getOperationModelCalls(operationId);

      for (const crop of graded.artifactSource.subquestionCrops ?? []) {
        await writeFile(path.join(sampleDir, crop.fileName), crop.buffer);
      }
      for (const art of graded.artifactSource.agentArtifacts ?? []) {
        await writeFile(path.join(sampleDir, art.fileName), art.buffer);
      }
      await writeFile(path.join(sampleDir, "result.json"), JSON.stringify(graded.result, null, 2), "utf8");
      await writeFile(path.join(sampleDir, "model-calls.json"), JSON.stringify(modelCalls, null, 2), "utf8");

      const tokenSummary = modelCalls.reduce(
        (acc, call) => {
          const usage = call.details?.usage;
          const p = Number(usage?.promptTokens ?? 0);
          const c = Number(usage?.completionTokens ?? 0);
          const r = Number(usage?.reasoningTokens ?? 0);
          acc.promptTokens += p;
          acc.completionTokens += c;
          acc.reasoningTokens += r;
          acc.totalTokens += Number(usage?.totalTokens ?? (p + c));
          return acc;
        },
        { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, totalTokens: 0 }
      );

      const legacyAudit = item.resultSummary?.smallQuestionAudit;
      const legacyDurationMs = legacyAudit
        ? Number(legacyAudit.layoutDurationMs ?? 0) + Number(legacyAudit.dualRecognitionDurationMs ?? 0) + Number(legacyAudit.escalatedReviewDurationMs ?? 0)
        : null;

      const row = {
        index: item.index,
        category: item.category ?? "",
        visualNote: item.visualNote ?? "",
        legacyScore: item.resultSummary ? `${item.resultSummary.score}/${item.resultSummary.maxScore}` : "N/A",
        legacyNumericScore: item.resultSummary?.score ?? null,
        legacyStatus: item.resultSummary?.status ?? "N/A",
        legacyDurationMs,
        nextgenScore: `${graded.result.score}/${graded.result.maxScore}`,
        nextgenNumericScore: graded.result.score,
        maxScore: graded.result.maxScore,
        nextgenStatus: graded.result.status,
        reviewReasons: graded.result.reviewReasons,
        modelCallCount: modelCalls.length,
        arbiterSubquestionIds: graded.result.nextgenAudit?.arbiterSubquestionIds ?? [],
        stage1DurationMs: graded.result.nextgenAudit?.stage1DurationMs ?? 0,
        visualComposeDurationMs: graded.result.nextgenAudit?.visualComposeDurationMs ?? 0,
        stage2DurationMs: graded.result.nextgenAudit?.stage2DurationMs ?? 0,
        stage3DurationMs: graded.result.nextgenAudit?.stage3DurationMs ?? 0,
        durationMs: elapsedMs,
        tokens: tokenSummary,
        subquestions: graded.result.subquestions.map((sq) => {
          const subAudit = graded.result.nextgenAudit?.subquestions.find((s) => s.subquestionId === sq.id);
          const legacySq = item.resultSummary?.subquestions?.find((lsq) => lsq.id === sq.id);
          return {
            id: sq.id,
            title: sq.title,
            legacyAnswer: legacySq?.studentFinalAnswer ?? "",
            legacyStatus: legacySq?.finalAnswerStatus ?? "",
            stage1Blind: subAudit?.stage1Blind.effectiveTranscription ?? "",
            stage1Segments: (subAudit?.stage1Blind.inkSegments ?? []).map((seg) => `${seg.layer}:${seg.text || seg.latex}`),
            finalStudentAnswer: sq.studentFinalAnswer ?? "",
            referenceAnswer: sq.referenceFinalAnswer ?? "",
            status: sq.finalAnswerStatus,
            score: `${sq.score}/${sq.maxScore}`,
            conflictTriggers: subAudit?.conflictTriggers ?? [],
            resolutionStage: subAudit?.resolutionStage ?? ""
          };
        })
      };
      console.log(
        `  #${sampleTag} [${row.category}] -> ${row.nextgenScore} (${row.nextgenStatus}) | calls=${row.modelCallCount} | ${(elapsedMs / 1000).toFixed(1)}s | tokens=${row.tokens.totalTokens} | sub=${row.subquestions.map((s) => `${s.title}:${s.finalStudentAnswer || "∅"}(${s.status})`).join(" ; ")}`
      );
      return row;
    } finally {
      if (operationId) releaseOperationModelCalls(operationId);
    }
  });

  sampleReports.sort((a, b) => a.index - b.index);

  const totalDurationMs = sampleReports.reduce((s, r) => s + r.durationMs, 0);
  const avgDurationMs = Math.round(totalDurationMs / sampleReports.length);
  const legacyValid = sampleReports.filter((r) => typeof r.legacyDurationMs === "number" && r.legacyDurationMs > 0);
  const avgLegacyDurationMs = legacyValid.length > 0
    ? Math.round(legacyValid.reduce((s, r) => s + r.legacyDurationMs, 0) / legacyValid.length)
    : null;
  const avgCalls = Number((sampleReports.reduce((s, r) => s + r.modelCallCount, 0) / sampleReports.length).toFixed(2));
  const avgTokens = Math.round(sampleReports.reduce((s, r) => s + r.tokens.totalTokens, 0) / sampleReports.length);

  const summary = {
    generatedAt: new Date().toISOString(),
    model: baseModel,
    reasoningEffort: effectiveReasoning,
    arbiterModel,
    concurrency: cli.concurrency,
    sampleCount: sampleReports.length,
    avgLegacyDurationMs,
    avgDurationMs,
    avgModelCalls: avgCalls,
    avgTotalTokens: avgTokens,
    samples: sampleReports
  };

  await writeFile(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2), "utf8");

  const mdLines = [
    "# NextGen SOTA 批改引擎离线评测报告",
    "",
    `- **主模型**: \`${baseModel}\` (reasoning=\`${effectiveReasoning}\`)`,
    `- **冲突仲裁模型**: \`${arbiterModel}\` (reasoning=\`high\`)`,
    `- **样本总数**: ${sampleReports.length}`,
    `- **平均单卷模型调用数**: ${avgCalls}`,
    `- **平均单卷总 Token**: ${avgTokens}`,
    `- **平均单卷端到端耗时**: ${(avgDurationMs / 1000).toFixed(2)}s` + (avgLegacyDurationMs ? `（旧链路历史均值 ${(avgLegacyDurationMs / 1000).toFixed(2)}s）` : ""),
    "",
    "| # | 场景分类 | 旧链路得分/状态 (耗时) | NextGen 得分/状态 | 调用数 | 耗时 | Token | 逐空识别结果 (盲读 -> 终判) |",
    "|---|---|---|---|---:|---:|---:|---|",
    ...sampleReports.map((r) => {
      const detail = r.subquestions
        .map((s) => `${s.title}: \`${s.stage1Blind || "∅"}\`→\`${s.finalStudentAnswer || "∅"}\` (${s.status}${s.conflictTriggers.length ? `, 仲裁:${s.conflictTriggers.join("+")}` : ""})`)
        .join("<br>");
      const legTime = r.legacyDurationMs ? ` (${(r.legacyDurationMs / 1000).toFixed(1)}s)` : "";
      return `| #${String(r.index).padStart(2, "0")} | ${r.category} | ${r.legacyScore} / ${r.legacyStatus}${legTime} | **${r.nextgenScore}** / ${r.nextgenStatus} | ${r.modelCallCount} | ${(r.durationMs / 1000).toFixed(1)}s | ${r.tokens.totalTokens} | ${detail} |`;
    })
  ];
  await writeFile(path.join(outDir, "report.md"), mdLines.join("\n") + "\n", "utf8");
  console.log(`\n[NextGen Benchmark] 评测完成，产物与报告位于: ${outDir}`);
}

run().catch((err) => {
  console.error("[NextGen Benchmark] 执行失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
