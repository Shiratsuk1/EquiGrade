import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(scriptPath), "..");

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

/**
 * 12 Representative Historical Large-Question Benchmark Cases:
 * - #L01..#L06: Key `needs_review` anchors (covering genuine ink blotches, coefficient alterations,
 *   legacy OCR protocol false-alarms, sign/equivalence conflicts, and multi-line crossed-out derivations)
 * - #L07..#L12: Stratified `completed` controls (covering untouched blank 0/20, low 1/10 formula credit,
 *   mid 6/10 partial process credit, 10/10 full credit, 12/20 3-subquestion mixed process credit, and 20/20 full credit)
 */
const LARGE_BENCHMARK_COHORT = [
  {
    index: 1,
    tag: "待复核锚点·根号内涂改粘连",
    cohortRole: "needs_review_anchor",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "ee1843ff-12af-4201-9821-873439af8a1f",
    caseNote: "第(1)问最终式根号内首字符重叠涂改难辨(3/2/划除)，第(2)问仅写题号触发旧链路区块纠偏复核"
  },
  {
    index: 2,
    tag: "待复核锚点·分式分子系数涂改",
    cohortRole: "needs_review_anchor",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "83db11d9-dcad-4697-93fa-f18407b27243",
    caseNote: "第(2)问F_N分式分子前上方存在形似7/8或连写涂改结构，旧链路局部视觉复核仍无法确认"
  },
  {
    index: 3,
    tag: "待复核锚点·旧OCR缺失证据伪复核",
    cohortRole: "needs_review_anchor",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "88a07802-6773-4a23-83c8-ec12e8110b55",
    caseNote: "高分推导卷(旧7/10)，仅因旧小分审验对not_present未绑定有效OCR区块而被协议强挂待复核"
  },
  {
    index: 4,
    tag: "待复核锚点·作答存在性冲突复核",
    cohortRole: "needs_review_anchor",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "ad0d5478-7201-4337-b883-99e6325df35b",
    caseNote: "第(1)问全对(3/3)，第(2)问旧链路首轮判无作答但绑定了手写区块触发强制纠偏待复核"
  },
  {
    index: 5,
    tag: "待复核锚点·复核降级吞没过程分",
    cohortRole: "needs_review_anchor",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "9ef321af-3540-4f23-b31e-7a6f8d7e0bad",
    caseNote: "第(1)问方程全对但末步系数涂改算错为√2/2√(μ0gx0)，旧链路因视觉复核与小分审验未闭环吞没全部过程分(旧0/10待复核)"
  },
  {
    index: 6,
    tag: "待复核锚点·跳步等价满分与分式涂抹",
    cohortRole: "needs_review_anchor",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "52672d7f-730e-4195-b3e8-d2888a944609",
    caseNote: "第(1)问中间漏1/2但终答√(x0μ0g)乘法交换等价满分(3/3)，第(2)问写对向心力方程但末行分子涂黑(旧漏给2-6判3/10待复核)"
  },
  {
    index: 7,
    tag: "正常对照·20分压轴纯白卷",
    cohortRole: "completed_control",
    templateId: "43de5ef4-e0e6-4f25-aa04-976a52f889ea",
    recordId: "e9ef665d-a60d-4cb1-8749-8970e71950ee",
    caseNote: "高三20分三问综合题完全空白卷(旧0/20)，检验NextGen大题1步零先验极速结卷能力"
  },
  {
    index: 8,
    tag: "正常对照·低分基础公式残卷",
    cohortRole: "completed_control",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "05527cb1-1730-4034-9968-c9637732fd83",
    caseNote: "高一10分题低分卷(旧1/10)，第(1)问结果错仅得1分公式分，第(2)问空白"
  },
  {
    index: 9,
    tag: "正常对照·中档过程方程得分卷",
    cohortRole: "completed_control",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "7dff4052-5c42-4959-9b02-b0c3b697b042",
    caseNote: "高一10分题典型过程分卷(旧6/10)，第(1)问3/3全对，第(2)问最终结果错但获3/7中间方程分"
  },
  {
    index: 10,
    tag: "正常对照·10分标准满分卷",
    cohortRole: "completed_control",
    templateId: "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb",
    recordId: "75897dbe-5ecb-4292-9ecd-a71b802f68fd",
    caseNote: "高一10分题两问全对标准满分卷(旧10/10)，检验大题grantsFullCredit满分权威与2步直结"
  },
  {
    index: 11,
    tag: "正常对照·20分三问混合步骤分卷",
    cohortRole: "completed_control",
    templateId: "43de5ef4-e0e6-4f25-aa04-976a52f889ea",
    recordId: "458d07df-42df-4102-bb94-5bae621bbf24",
    caseNote: "高三20分压轴题混合过程分卷(旧12/20：6/6 + 3/7 + 3/7)，覆盖全对、算错给步骤分与未完结给步骤分"
  },
  {
    index: 12,
    tag: "正常对照·20分压轴三问全满卷",
    cohortRole: "completed_control",
    templateId: "43de5ef4-e0e6-4f25-aa04-976a52f889ea",
    recordId: "46e155eb-e8ff-4ae0-97a7-01e21c600180",
    caseNote: "高三20分压轴题三问15个评分点全对满分卷(旧20/20)"
  }
];

function parseCliArgs(argv) {
  const options = {
    indices: null,
    concurrency: 3,
    reasoning: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--indices" && argv[i + 1]) {
      options.indices = new Set(
        argv[++i]
          .split(",")
          .map((token) => Number(token.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      );
    } else if (arg === "--concurrency" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1 && n <= 8) options.concurrency = n;
    } else if (arg === "--reasoning" && argv[i + 1]) {
      options.reasoning = argv[++i].trim();
    }
  }
  return options;
}

function guessMimeType(filePath, fallback) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  return fallback || "image/png";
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
  const historyPath = path.join(projectRoot, ".data", "history.json");
  if (!existsSync(historyPath)) {
    throw new Error(`未找到历史记录文件: ${historyPath}`);
  }

  const db = JSON.parse(await readFile(historyPath, "utf8"));
  const templatesById = new Map((db.templates ?? []).map((t) => [t.id, t]));

  const selectedSpecs = cli.indices
    ? LARGE_BENCHMARK_COHORT.filter((item) => cli.indices.has(item.index))
    : LARGE_BENCHMARK_COHORT;
  if (selectedSpecs.length === 0) {
    throw new Error("按 --indices 筛选后没有匹配的大题评测样本");
  }

  const sharpMod = (await import("sharp")).default;
  const { rubricSchema } = await import("../server/schemas.ts");
  const { requireModelConfig } = await import("../server/configStore.ts");
  const { gradeStudentAnswer } = await import("../server/workflows.ts");
  const { getOperationModelCalls, releaseOperationModelCalls } = await import("../server/systemLog.ts");

  async function detectImageMime(buffer, filePath, fallback) {
    try {
      const meta = await sharpMod(buffer).metadata();
      if (meta.format === "jpeg") return "image/jpeg";
      if (meta.format === "webp") return "image/webp";
      if (meta.format === "png") return "image/png";
    } catch {
      // fall through
    }
    return guessMimeType(filePath, fallback);
  }

  const storedConfig = await requireModelConfig();
  const baseModel = storedConfig.visionModel;
  const effectiveReasoning = cli.reasoning || "low";

  const benchmarkConfig = {
    ...storedConfig,
    maxOutputTokens: Math.max(storedConfig.maxOutputTokens ?? 32768, 32768),
    gradingWorkflowVersion: "nextgen",
    teacherReasoningEffort: effectiveReasoning,
    maxConcurrency: Math.max(storedConfig.maxConcurrency ?? 4, cli.concurrency * 2),
    modelRoutes: {
      ...storedConfig.modelRoutes,
      nextgen_blind_perception: {
        ...storedConfig.modelRoutes?.nextgen_blind_perception,
        model: baseModel,
        reasoningEffort: effectiveReasoning
      },
      nextgen_rubric_judge: {
        ...storedConfig.modelRoutes?.nextgen_rubric_judge,
        model: baseModel,
        reasoningEffort: effectiveReasoning
      },
      nextgen_conflict_arbiter: {
        ...storedConfig.modelRoutes?.nextgen_conflict_arbiter,
        model: baseModel,
        reasoningEffort: "high"
      }
    }
  };

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(projectRoot, "tmp", "nextgen-large-benchmark", timestamp);
  await mkdir(outDir, { recursive: true });

  console.log(
    `[NextGen Large Benchmark] 共 ${selectedSpecs.length} 份大题样本 | 端点: ${benchmarkConfig.baseUrl} | 模型: ${baseModel} (reasoning=${effectiveReasoning}, arbiter=high) | 并发=${cli.concurrency}`
  );

  const sampleSummaries = await mapWithConcurrency(selectedSpecs, cli.concurrency, async (spec) => {
    const padIdx = String(spec.index).padStart(2, "0");
    const sampleDir = path.join(outDir, `large-${padIdx}`);
    await mkdir(sampleDir, { recursive: true });

    const tpl = templatesById.get(spec.templateId);
    if (!tpl) throw new Error(`未找到模板 ${spec.templateId}`);
    const rec = (tpl.records ?? []).find((r) => r.id === spec.recordId);
    if (!rec) throw new Error(`未找到记录 ${spec.recordId}`);

    const assetDir = path.join(projectRoot, ".data", "history-assets", spec.templateId);
    const answerImagePath = path.join(assetDir, rec.answerImage.diskName);
    if (!existsSync(answerImagePath)) {
      throw new Error(`样本 #L${padIdx} 原卷图片不存在: ${answerImagePath}`);
    }
    const imageBuffer = await readFile(answerImagePath);
    const answerMime = await detectImageMime(imageBuffer, answerImagePath, rec.answerImage.mimeType);

    const questionImages = [];
    for (const qImg of tpl.questionImages ?? []) {
      const p = path.join(assetDir, qImg.diskName);
      if (existsSync(p)) {
        const buf = await readFile(p);
        questionImages.push({
          mimeType: await detectImageMime(buf, p, qImg.mimeType),
          base64: buf.toString("base64"),
          label: `题目图: ${qImg.fileName || qImg.diskName}`
        });
      }
    }

    const referenceImages = [];
    for (const rImg of tpl.referenceImages ?? []) {
      const p = path.join(assetDir, rImg.diskName);
      if (existsSync(p)) {
        const buf = await readFile(p);
        referenceImages.push({
          mimeType: await detectImageMime(buf, p, rImg.mimeType),
          base64: buf.toString("base64"),
          label: `参考解答图: ${rImg.fileName || rImg.diskName}`
        });
      }
    }

    const rawRubric = rec.rubricSnapshot ?? tpl.rubric;
    const rubric = rubricSchema.parse({
      ...rawRubric,
      questionType: "large"
    });

    const legacyCalls = rec.modelCalls ?? [];
    const legacyCallDurationSumMs = legacyCalls.reduce(
      (sum, c) => sum + (Number(c?.details?.durationMs) || 0),
      0
    );
    const legacyDurationMs =
      Number(rec.result?.metrics?.durationMs)
      || Number(rec.result?.durationMs)
      || legacyCallDurationSumMs
      || null;

    const started = performance.now();
    let graded = null;
    let lastError = null;
    const retryDelaysMs = [4000, 10000];
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      try {
        graded = await gradeStudentAnswer(benchmarkConfig, {
          id: `bench-large-${padIdx}-${Date.now()}`,
          studentId: `大题样本#L${padIdx}`,
          fileName: rec.answerImage.diskName,
          mimeType: answerMime,
          imageBuffer,
          rubric,
          questionText: tpl.questionText ?? "",
          referenceText: tpl.referenceText ?? "",
          questionImages,
          referenceImages
        });
        break;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /\b(?:429|500|502|503|504|524)\b|fetch failed|timeout|terminated|流式响应.*中断/i.test(msg);
        if (!isTransient || attempt === retryDelaysMs.length) {
          throw err;
        }
        const waitMs = retryDelaysMs[attempt];
        console.warn(`  [Retry ${attempt + 1}/${retryDelaysMs.length}] #L${padIdx} 遇到瞬时网关异常，等待 ${waitMs / 1000}s 后重试: ${msg.slice(0, 140)}`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    if (!graded) throw lastError ?? new Error(`#L${padIdx} 评测未返回结果`);

    const wallDurationMs = Math.round(performance.now() - started);
    const modelCalls = getOperationModelCalls(graded.operationId);
    releaseOperationModelCalls(graded.operationId);

    for (const crop of graded.artifactSource.subquestionCrops ?? []) {
      await writeFile(path.join(sampleDir, crop.fileName), crop.buffer);
    }
    for (const art of graded.artifactSource.agentArtifacts ?? []) {
      await writeFile(path.join(sampleDir, art.fileName), art.buffer);
    }
    await writeFile(path.join(sampleDir, "grading-result.json"), JSON.stringify(graded.result, null, 2), "utf8");
    await writeFile(path.join(sampleDir, "model-calls.json"), JSON.stringify(modelCalls, null, 2), "utf8");

    const promptTokens = modelCalls.reduce((sum, c) => sum + (c.details?.usage?.promptTokens ?? 0), 0);
    const completionTokens = modelCalls.reduce((sum, c) => sum + (c.details?.usage?.completionTokens ?? 0), 0);
    const reasoningTokens = modelCalls.reduce((sum, c) => sum + (c.details?.usage?.reasoningTokens ?? 0), 0);

    const subComparison = graded.result.subquestions.map((sq) => {
      const legacySq = rec.result?.subquestions?.find((item) => item.id === sq.id);
      const nextgenSqAudit = graded.result.nextgenAudit?.subquestions?.find((item) => item.subquestionId === sq.id);
      return {
        id: sq.id,
        title: sq.title,
        maxScore: sq.maxScore,
        legacyScore: legacySq ? `${legacySq.score}/${legacySq.maxScore}` : "?",
        legacyNumericScore: legacySq?.score ?? null,
        legacyFinalStatus: legacySq?.finalAnswerStatus ?? "?",
        legacyStudentAnswer: legacySq?.studentFinalAnswer ?? "",
        nextgenScore: `${sq.score}/${sq.maxScore}`,
        nextgenNumericScore: sq.score,
        nextgenFinalStatus: sq.finalAnswerStatus,
        nextgenStudentAnswer: sq.studentFinalAnswer ?? "",
        stage1Blind: nextgenSqAudit?.stage1Blind?.effectiveTranscription ?? "",
        conflictTriggers: nextgenSqAudit?.conflictTriggers ?? [],
        resolutionStage: nextgenSqAudit?.resolutionStage ?? "unknown",
        pointSummary: (sq.decisions ?? []).map((d) => `${d.pointId}:${d.status}(${d.awardedScore ?? (d.status === "satisfied" ? "full" : 0)})`)
      };
    });

    const summary = {
      index: spec.index,
      label: `#L${padIdx}`,
      cohortRole: spec.cohortRole,
      tag: spec.tag,
      caseNote: spec.caseNote,
      templateId: spec.templateId,
      templateTitle: tpl.title,
      recordId: spec.recordId,
      answerImagePath,
      maxScore: graded.result.maxScore,
      legacyScore: `${rec.result?.score ?? "?"}/${rec.result?.maxScore ?? graded.result.maxScore}`,
      legacyNumericScore: rec.result?.score ?? null,
      legacyStatus: rec.result?.status ?? "unknown",
      legacyReviewReasons: rec.result?.reviewReasons ?? [],
      legacyModelCallCount: legacyCalls.length || null,
      legacyDurationMs,
      nextgenScore: `${graded.result.score}/${graded.result.maxScore}`,
      nextgenNumericScore: graded.result.score,
      nextgenStatus: graded.result.status,
      nextgenScoreResolved: graded.result.scoreResolved,
      nextgenReviewReasons: graded.result.reviewReasons,
      modelCallCount: modelCalls.length,
      fastBlankExit: graded.result.nextgenAudit?.fastBlankExit ?? false,
      arbiterSubquestionIds: graded.result.nextgenAudit?.arbiterSubquestionIds ?? [],
      stage1DurationMs: graded.result.nextgenAudit?.stage1DurationMs ?? 0,
      visualComposeDurationMs: graded.result.nextgenAudit?.visualComposeDurationMs ?? 0,
      stage2DurationMs: graded.result.nextgenAudit?.stage2DurationMs ?? 0,
      stage3DurationMs: graded.result.nextgenAudit?.stage3DurationMs ?? 0,
      durationMs: wallDurationMs,
      tokens: {
        promptTokens,
        completionTokens,
        reasoningTokens,
        totalTokens: promptTokens + completionTokens
      },
      subquestions: subComparison
    };

    console.log(
      `  #L${padIdx} [${spec.tag}] 旧=${summary.legacyScore}(${summary.legacyStatus}) -> 新=${summary.nextgenScore}(${summary.nextgenStatus}) | calls=${summary.modelCallCount} | ${(wallDurationMs / 1000).toFixed(1)}s | tokens=${summary.tokens.totalTokens} | sub=${subComparison.map((s) => `${s.id}:${s.nextgenScore}[${s.nextgenFinalStatus}]`).join(" , ")}`
    );

    return summary;
  });

  const avgDurationMs = Math.round(sampleSummaries.reduce((a, b) => a + b.durationMs, 0) / sampleSummaries.length);
  const avgModelCalls = Number((sampleSummaries.reduce((a, b) => a + b.modelCallCount, 0) / sampleSummaries.length).toFixed(2));
  const avgTotalTokens = Math.round(sampleSummaries.reduce((a, b) => a + b.tokens.totalTokens, 0) / sampleSummaries.length);

  const reportPayload = {
    generatedAt: new Date().toISOString(),
    endpoint: benchmarkConfig.baseUrl,
    model: baseModel,
    reasoningEffort: effectiveReasoning,
    arbiterReasoningEffort: "high",
    concurrency: cli.concurrency,
    sampleCount: sampleSummaries.length,
    avgDurationMs,
    avgModelCalls,
    avgTotalTokens,
    samples: sampleSummaries
  };

  await writeFile(path.join(outDir, "summary.json"), JSON.stringify(reportPayload, null, 2), "utf8");
  console.log(`\n[NextGen Large Benchmark] 评测完成，产物目录: ${outDir}`);
}

run().catch((error) => {
  console.error("[NextGen Large Benchmark] 运行失败:", error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
