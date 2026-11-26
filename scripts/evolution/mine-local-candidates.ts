import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { requireModelConfig } from "../../server/configStore.js";
import { rubricSchema } from "../../server/schemas.js";
import { releaseOperationModelCalls } from "../../server/systemLog.js";
import { gradeStudentAnswer } from "../../server/workflows.js";
import type { GradingHistoryRecord, GradingResult, Rubric } from "../../shared/types.js";
import { importExternalFormulaTraps } from "./import-external-traps.js";
import type {
  EvolutionDatasetManifest,
  EvolutionSample,
  GroundTruthSubquestion,
  ScreeningBucket,
  SubquestionPredictionSummary
} from "./schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");
const benchDir = path.join(projectRoot, ".data", "evolution_bench");
const localImgDir = path.join(benchDir, "images", "local");
const tplImgDir = path.join(benchDir, "images", "templates");
const cropsRootDir = path.join(benchDir, "crops");
const fullCachePath = path.join(benchDir, "full_nextgen_cache.jsonl");
const manifestOutPath = path.join(benchDir, "manifest.json");

interface TemplateAssetRef {
  diskName: string;
  mimeType: string;
}

interface RawCandidate {
  sampleId: string;
  source: "local_physics_messy" | "local_physics_history";
  templateId: string;
  templateTitle: string;
  questionText: string;
  referenceText: string;
  questionAssets: TemplateAssetRef[];
  referenceAssets: TemplateAssetRef[];
  rubric: Rubric;
  absImagePath: string;
  imageMimeType: string;
  imageSha256: string;
  legacyResult: GradingHistoryRecord["result"] | any;
  categoryNote?: string;
}

interface CachedFullNextGenRun {
  sampleId: string;
  model: string;
  result: GradingResult;
  anchorFileName?: string;
  cropFileMap: Record<string, string>;
  createdAt: string;
}

async function loadFullNextGenCache(): Promise<Map<string, CachedFullNextGenRun>> {
  const map = new Map<string, CachedFullNextGenRun>();
  if (!existsSync(fullCachePath)) return map;
  const raw = await readFile(fullCachePath, "utf8");
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as CachedFullNextGenRun;
      if (parsed.sampleId && parsed.result) {
        map.set(parsed.sampleId, parsed);
      }
    } catch {
      // ignore partial line
    }
  }
  return map;
}

function parseCliOptions(argv: string[]) {
  let localLimit = 100;
  let externalLimit = 60;
  let concurrency = 5;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--local-limit" && argv[i + 1]) {
      localLimit = Math.max(11, Number(argv[++i]));
    } else if (argv[i] === "--external-limit" && argv[i + 1]) {
      externalLimit = Math.max(0, Number(argv[++i]));
    } else if (argv[i] === "--concurrency" && argv[i + 1]) {
      concurrency = Math.max(1, Math.min(8, Number(argv[++i])));
    }
  }
  return { localLimit, externalLimit, concurrency };
}

async function collectStratifiedLocalCandidates(maxTotal: number): Promise<RawCandidate[]> {
  const seenSha = new Set<string>();
  const selected: RawCandidate[] = [];

  const historyPath = path.join(projectRoot, ".data", "history.json");
  const historyAssetsDir = path.join(projectRoot, ".data", "history-assets");
  const historyDb = existsSync(historyPath)
    ? (JSON.parse(await readFile(historyPath, "utf8")) as { templates: any[] })
    : { templates: [] };
  const tplById = new Map<string, any>((historyDb.templates ?? []).map((t) => [t.id, t]));

  // 1. Always include the 11 curated messy small test samples (attaching template questionImages + referenceImages!)
  const messyManifestPath = path.join(projectRoot, ".data", "messy_small_test_set", "manifest.json");
  if (existsSync(messyManifestPath)) {
    const messyDir = path.dirname(messyManifestPath);
    const messyItems = JSON.parse(await readFile(messyManifestPath, "utf8")) as any[];
    for (const item of messyItems) {
      const absImg = path.resolve(messyDir, item.copiedImageFile);
      if (!existsSync(absImg)) continue;
      const sha = String(item.answerImageSha256 || item.recordId);
      if (seenSha.has(sha)) continue;
      seenSha.add(sha);
      const rubric = rubricSchema.parse(item.rubric);
      const tpl = tplById.get(item.templateId);
      selected.push({
        sampleId: `messy-${String(item.index).padStart(2, "0")}`,
        source: "local_physics_messy",
        templateId: item.templateId,
        templateTitle: item.templateTitle || tpl?.title || rubric.title,
        questionText: item.questionText || tpl?.questionText || "",
        referenceText: item.referenceText || tpl?.referenceText || "",
        questionAssets: (tpl?.questionImages ?? []).map((im: any) => ({
          diskName: im.diskName,
          mimeType: im.mimeType || "image/png"
        })),
        referenceAssets: (tpl?.referenceImages ?? []).map((im: any) => ({
          diskName: im.diskName,
          mimeType: im.mimeType || "image/png"
        })),
        rubric,
        absImagePath: absImg,
        imageMimeType: absImg.endsWith(".png") ? "image/png" : "image/jpeg",
        imageSha256: sha,
        legacyResult: item.resultSummary,
        categoryNote: `${item.category ?? ""} | ${item.visualNote ?? ""}`.trim()
      });
    }
  }

  if (selected.length >= maxTotal) return selected.slice(0, maxTotal);

  const validTemplates = (historyDb.templates ?? []).filter((t) => !t.builtIn && (t.records?.length ?? 0) > 0);
  const remainingBudget = Math.max(0, maxTotal - selected.length);
  const weights = validTemplates.map((t) => Math.sqrt(t.records.length));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

  for (let tIdx = 0; tIdx < validTemplates.length; tIdx += 1) {
    const tpl = validTemplates[tIdx]!;
    const quota = Math.max(
      Math.min(tpl.records.length, 3),
      Math.round((weights[tIdx]! / weightSum) * remainingBudget)
    );
    let parsedRubric: Rubric;
    try {
      parsedRubric = rubricSchema.parse({
        ...tpl.rubric,
        questionType: tpl.rubric?.questionType ?? "large"
      });
    } catch {
      continue;
    }

    const qAssets: TemplateAssetRef[] = (tpl.questionImages ?? []).map((im: any) => ({
      diskName: im.diskName,
      mimeType: im.mimeType || "image/png"
    }));
    const rAssets: TemplateAssetRef[] = (tpl.referenceImages ?? []).map((im: any) => ({
      diskName: im.diskName,
      mimeType: im.mimeType || "image/png"
    }));

    const reviewBucket: RawCandidate[] = [];
    const partialBucket: RawCandidate[] = [];
    const fullBucket: RawCandidate[] = [];
    const zeroBucket: RawCandidate[] = [];

    for (const rec of tpl.records as any[]) {
      const ai = rec.answerImage ?? {};
      const diskName = ai.diskName;
      if (!diskName) continue;
      const absImg = path.join(historyAssetsDir, tpl.id, diskName);
      if (!existsSync(absImg)) continue;
      const sha = String(ai.sha256 || rec.id);
      if (seenSha.has(sha)) continue;

      const res = rec.result ?? {};
      const sqa = res.smallQuestionAudit ?? {};
      const isFlagged =
        res.status === "needs_review" ||
        (res.reviewReasons?.length ?? 0) > 0 ||
        (sqa.escalatedBlankIds?.length ?? 0) > 0 ||
        (res.evidence?.ambiguities?.length ?? 0) > 0;

      let recordRubric = parsedRubric;
      if (rec.rubricSnapshot) {
        try {
          recordRubric = rubricSchema.parse({
            ...rec.rubricSnapshot,
            questionType: rec.rubricSnapshot.questionType ?? parsedRubric.questionType
          });
        } catch {
          // keep template rubric
        }
      }

      const candidate: RawCandidate = {
        sampleId: `hist-${String(rec.id).slice(0, 8)}`,
        source: "local_physics_history",
        templateId: tpl.id,
        templateTitle: tpl.title,
        questionText: tpl.questionText || "",
        referenceText: tpl.referenceText || "",
        questionAssets: qAssets,
        referenceAssets: rAssets,
        rubric: recordRubric,
        absImagePath: absImg,
        imageMimeType: ai.mimeType || "image/png",
        imageSha256: sha,
        legacyResult: res
      };

      if (isFlagged) reviewBucket.push(candidate);
      else if (res.score === 0) zeroBucket.push(candidate);
      else if (res.score >= res.maxScore) fullBucket.push(candidate);
      else partialBucket.push(candidate);
    }

    const pickFrom = (arr: RawCandidate[], count: number, out: RawCandidate[]) => {
      if (count <= 0 || arr.length === 0) return;
      const step = Math.max(1, Math.floor(arr.length / count));
      for (let i = 0; i < arr.length && count > 0; i += step) {
        const item = arr[i]!;
        if (!seenSha.has(item.imageSha256)) {
          seenSha.add(item.imageSha256);
          out.push(item);
          count -= 1;
        }
      }
      for (const item of arr) {
        if (count <= 0) break;
        if (!seenSha.has(item.imageSha256)) {
          seenSha.add(item.imageSha256);
          out.push(item);
          count -= 1;
        }
      }
    };

    const tplPicked: RawCandidate[] = [];
    pickFrom(reviewBucket, Math.min(reviewBucket.length, Math.ceil(quota * 0.6)), tplPicked);
    const leftAfterFlagged = Math.max(0, quota - tplPicked.length);
    const targetFull = Math.max(1, Math.round(leftAfterFlagged * 0.18));
    const targetZero = Math.max(1, Math.round(leftAfterFlagged * 0.14));
    const targetPartial = Math.max(0, leftAfterFlagged - targetFull - targetZero);

    pickFrom(partialBucket, targetPartial, tplPicked);
    pickFrom(fullBucket, targetFull, tplPicked);
    pickFrom(zeroBucket, targetZero, tplPicked);
    pickFrom(partialBucket, quota - tplPicked.length, tplPicked);
    pickFrom(fullBucket, quota - tplPicked.length, tplPicked);
    pickFrom(zeroBucket, quota - tplPicked.length, tplPicked);

    selected.push(...tplPicked);
  }

  return selected.slice(0, maxTotal);
}

const templateAssetMemo = new Map<
  string,
  Promise<{ relPath: string; mimeType: string; base64: string } | null>
>();

function ensureTemplateAssetCopied(
  templateId: string,
  asset: TemplateAssetRef
): Promise<{ relPath: string; mimeType: string; base64: string } | null> {
  const key = `${templateId}::${asset.diskName}`;
  const existing = templateAssetMemo.get(key);
  if (existing) return existing;
  const p = (async () => {
    const srcPath = path.join(projectRoot, ".data", "history-assets", templateId, asset.diskName);
    if (!existsSync(srcPath)) return null;
    const destDir = path.join(tplImgDir, templateId);
    await mkdir(destDir, { recursive: true });
    const destPath = path.join(destDir, asset.diskName);
    if (!existsSync(destPath)) {
      await copyFile(srcPath, destPath);
    }
    const buf = await readFile(destPath);
    return {
      relPath: path.posix.join("images", "templates", templateId, asset.diskName),
      mimeType: asset.mimeType,
      base64: buf.toString("base64")
    };
  })();
  templateAssetMemo.set(key, p);
  return p;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const opts = parseCliOptions(process.argv.slice(2));
  await mkdir(localImgDir, { recursive: true });
  await mkdir(tplImgDir, { recursive: true });
  await mkdir(cropsRootDir, { recursive: true });

  // Preserve any human labels already locked in manifest.json!
  const existingTruthMap = new Map<string, EvolutionSample["groundTruth"]>();
  if (existsSync(manifestOutPath)) {
    try {
      const prev = JSON.parse(await readFile(manifestOutPath, "utf8")) as EvolutionDatasetManifest;
      for (const s of prev.samples ?? []) {
        if (s.groundTruth) existingTruthMap.set(s.sampleId, s.groundTruth);
      }
    } catch {
      // ignore
    }
  }

  const storedConfig = await requireModelConfig();
  // STRICT USER INVARIANT: Only call gpt-6.2-sol; NEVER call local Gemini models!
  const teacherModel = "gpt-6.2-sol";
  const nextgenConfig = {
    ...storedConfig,
    baseUrl: storedConfig.baseUrl.replace(/^(https?:)\/([^/])/, "$1//$2"),
    visionModel: teacherModel,
    textModel: teacherModel,
    gradingWorkflowVersion: "nextgen" as const,
    teacherReasoningEffort: "medium" as const,
    maxConcurrency: Math.max(storedConfig.maxConcurrency ?? 4, opts.concurrency * 2),
    modelRoutes: {
      ...storedConfig.modelRoutes,
      nextgen_blind_perception: {
        endpoint: "teacher" as const,
        model: teacherModel,
        reasoningEffort: "medium" as const
      },
      nextgen_rubric_judge: {
        endpoint: "teacher" as const,
        model: teacherModel,
        reasoningEffort: "medium" as const
      },
      nextgen_conflict_arbiter: {
        endpoint: "teacher" as const,
        model: teacherModel,
        reasoningEffort: "high" as const
      }
    }
  };

  console.log(`[EvolutionMiner] 锁定唯一教师模型: ${teacherModel} (完整双视野 NextGen + 原题图 + 完整评分标准)`);

  const candidates = await collectStratifiedLocalCandidates(opts.localLimit);
  console.log(`[EvolutionMiner] 已分层抽取 ${candidates.length} 份本地真实物理卷`);

  const runCache = await loadFullNextGenCache();
  console.log(`[EvolutionMiner] 本地完整判分缓存已有 ${runCache.size} 条记录`);

  let completed = 0;
  const rawLocalSamples = await mapWithConcurrency(
    candidates,
    opts.concurrency,
    async (cand): Promise<EvolutionSample | null> => {
      const ext = path.extname(cand.absImagePath) || ".png";
      const copiedFileName = `${cand.sampleId}${ext}`;
      const copiedAbsPath = path.join(localImgDir, copiedFileName);
      if (!existsSync(copiedAbsPath)) {
        await copyFile(cand.absImagePath, copiedAbsPath);
      }
      const rawImgBuf = await readFile(copiedAbsPath);
      try {
        const meta = await sharp(rawImgBuf).metadata();
        if (
          !meta.width ||
          !meta.height ||
          meta.width < 32 ||
          meta.height < 20 ||
          !["png", "jpeg", "jpg", "webp"].includes(meta.format ?? "")
        ) {
          console.warn(`[EvolutionMiner] 跳过非标准或过小历史图 ${cand.sampleId}`);
          return null;
        }
      } catch {
        console.warn(`[EvolutionMiner] 跳过损坏图像 ${cand.sampleId}`);
        return null;
      }

      // Copy & load template questionImages and referenceImages!
      const loadedQ = (
        await Promise.all(cand.questionAssets.map((a) => ensureTemplateAssetCopied(cand.templateId, a)))
      ).filter((x): x is NonNullable<typeof x> => x !== null);
      const loadedR = (
        await Promise.all(cand.referenceAssets.map((a) => ensureTemplateAssetCopied(cand.templateId, a)))
      ).filter((x): x is NonNullable<typeof x> => x !== null);

      const sampleCropDir = path.join(cropsRootDir, cand.sampleId);
      await mkdir(sampleCropDir, { recursive: true });

      let cached = runCache.get(cand.sampleId);
      if (!cached) {
        const retryDelays = [5000, 12000, 25000, 45000];
        let opId = "";
        try {
          let graded: Awaited<ReturnType<typeof gradeStudentAnswer>> | null = null;
          for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
            try {
              graded = await gradeStudentAnswer(nextgenConfig, {
                id: `mine-${cand.sampleId}-a${attempt}`,
                studentId: cand.sampleId,
                fileName: copiedFileName,
                mimeType: cand.imageMimeType,
                imageBuffer: rawImgBuf,
                rubric: cand.rubric,
                questionText: cand.questionText || undefined,
                referenceText: cand.referenceText || undefined,
                questionImages: loadedQ.map((q) => ({
                  mimeType: q.mimeType,
                  base64: q.base64,
                  label: "原题完整图片（含题干预印单位与实验图）"
                })),
                referenceImages: loadedR.map((r) => ({
                  mimeType: r.mimeType,
                  base64: r.base64,
                  label: "参考答案图片"
                }))
              });
              break;
            } catch (err) {
              if (attempt >= retryDelays.length) {
                console.warn(
                  `[EvolutionMiner] 样本 ${cand.sampleId} 上游多次拥塞跳过: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`
                );
                return null;
              }
              await new Promise((r) => setTimeout(r, retryDelays[attempt]));
            }
          }
          if (!graded) return null;
          opId = graded.operationId;

          const cropFileMap: Record<string, string> = {};
          let anchorFileName: string | undefined;

          for (const crop of graded.artifactSource.subquestionCrops ?? []) {
            await writeFile(path.join(sampleCropDir, crop.fileName), crop.buffer);
            // Match back to subquestionId via nextgen-subquestion-<safeId>-crop.webp
            for (const sq of cand.rubric.subquestions) {
              const safeId = sq.id.replace(/[^a-zA-Z0-9._-]/g, "_");
              if (crop.fileName === `nextgen-subquestion-${safeId}-crop.webp`) {
                cropFileMap[sq.id] = crop.fileName;
              }
            }
          }
          for (const art of graded.artifactSource.agentArtifacts ?? []) {
            await writeFile(path.join(sampleCropDir, art.fileName), art.buffer);
            if (art.fileName === "nextgen-anchor-map.webp") {
              anchorFileName = art.fileName;
            }
          }

          cached = {
            sampleId: cand.sampleId,
            model: teacherModel,
            result: graded.result,
            anchorFileName,
            cropFileMap,
            createdAt: new Date().toISOString()
          };
          runCache.set(cand.sampleId, cached);
          await appendFile(fullCachePath, `${JSON.stringify(cached)}\n`, "utf8");
        } finally {
          if (opId) releaseOperationModelCalls(opId);
        }
      }

      const ngResult = cached.result;
      const ngAudit = ngResult.nextgenAudit;
      const anchorRelPath = cached.anchorFileName
        ? path.posix.join("crops", cand.sampleId, cached.anchorFileName)
        : undefined;

      const disagreementReasons: string[] = [];
      let severityScore = 0;

      if (cand.categoryNote) {
        disagreementReasons.push(`涂改基准集说明: ${cand.categoryNote}`);
        severityScore += 25;
      }
      if (ngResult.status === "needs_review") {
        disagreementReasons.push(`NextGen 标记待复核: ${(ngResult.reviewReasons ?? []).join("；") || "笔迹难辨"}`);
        severityScore += 45;
      }
      if ((ngAudit?.arbiterSubquestionIds?.length ?? 0) > 0) {
        disagreementReasons.push(
          `触发 Stage 3 冲突仲裁小问: ${ngAudit!.arbiterSubquestionIds.join(", ")}`
        );
        severityScore += 30;
      }

      const sqSummaries: SubquestionPredictionSummary[] = [];
      const suggestedSubquestions: GroundTruthSubquestion[] = [];

      for (const sq of cand.rubric.subquestions) {
        const ngSq = ngResult.subquestions.find((s) => s.id === sq.id);
        const subAudit = ngAudit?.subquestions.find((s) => s.subquestionId === sq.id);
        const legacySq = (cand.legacyResult?.subquestions ?? []).find((s: any) => s.id === sq.id);

        const ngStatus = (ngSq?.finalAnswerStatus ?? "missing") as NonNullable<
          SubquestionPredictionSummary["nextgenStatus"]
        >;
        const ngScore = Number(ngSq?.score ?? 0);
        const ngAns = String(ngSq?.studentFinalAnswer ?? "").trim();
        const ngReason = String(ngSq?.finalAnswerReason ?? "").trim();

        const legacyStatus = (legacySq?.finalAnswerStatus ?? "") as SubquestionPredictionSummary["legacyStatus"];
        const legacyScore = Number(legacySq?.score ?? 0);
        const legacyAnswer = String(legacySq?.studentFinalAnswer ?? "").trim();

        const struckSegments = (subAudit?.stage1Blind.inkSegments ?? [])
          .filter((s) => s.layer === "struck_out" || s.layer === "overwritten")
          .map((s) => (s.latex || s.text || s.visualNote || "").trim())
          .filter(Boolean);
        const ambig = subAudit?.stage1Blind.ambiguousCandidates ?? [];

        let sqDisagree = false;
        const notes: string[] = [];

        // Genuine disagreement ONLY when full NextGen score/status differs from Legacy score/status, or uncertain/arbiter!
        if (legacyStatus && ngStatus !== legacyStatus) {
          sqDisagree = true;
          severityScore += 50;
          const msg = `${sq.title}: NextGen(${ngStatus}·${ngScore}分: "${ngAns || "空白"}") ≠ 旧链路(${legacyStatus}·${legacyScore}分: "${legacyAnswer || "空白"}")`;
          notes.push(msg);
          disagreementReasons.push(msg);
        } else if (Math.abs(ngScore - legacyScore) > 1e-6) {
          sqDisagree = true;
          severityScore += 45;
          const msg = `${sq.title}: 分值差异 NextGen(${ngScore}分) ≠ 旧链路(${legacyScore}分)`;
          notes.push(msg);
          disagreementReasons.push(msg);
        }

        if (ngStatus === "uncertain" || subAudit?.resolutionStage === "stage3_arbiter") {
          sqDisagree = true;
          severityScore += 25;
          notes.push(`${sq.title}: 经过扩视野冲突仲裁或待确认 (${subAudit?.resolutionStage ?? ngStatus})`);
        }

        const cropFileName = cached.cropFileMap[sq.id];
        const cropRel = cropFileName ? path.posix.join("crops", cand.sampleId, cropFileName) : undefined;

        const acceptedEquiv = [...new Set(sq.scorePoints.flatMap((p) => p.acceptedEquivalents ?? []))];
        const ruleSummary = sq.scorePoints
          .map((p) => p.description?.trim())
          .filter(Boolean)
          .join("；");

        const pointDecisions = (ngSq?.decisions ?? []).map((d) => {
          const sp = sq.scorePoints.find((p) => p.id === d.pointId);
          return {
            pointId: d.pointId,
            title: sp?.title || d.pointId,
            maxScore: d.maxScore,
            awardedScore: d.awardedScore,
            status: d.status,
            reason: d.reason
          };
        });

        sqSummaries.push({
          subquestionId: sq.id,
          title: sq.title,
          maxScore: sq.maxScore,
          referenceAnswers: sq.finalAnswers.map((a) => a.expression),
          acceptedEquivalents: acceptedEquiv,
          rubricRuleSummary: ruleSummary,
          pointDecisions,
          legacyAnswer,
          legacyStatus,
          legacyScore,
          nextgenFinalAnswer: ngAns,
          nextgenStatus: ngStatus,
          nextgenScore: ngScore,
          nextgenReason: ngReason,
          resolutionStage: subAudit?.resolutionStage,
          blindEffectiveAnswer: subAudit?.stage1Blind.effectiveTranscription ?? ngAns,
          blindPresence: subAudit?.stage1Blind.presence ?? "confirmed_answer",
          blindClarity: subAudit?.stage1Blind.visualClarity ?? "crystal_clear",
          blindConfidence: subAudit?.stage1Blind.confidence ?? 1,
          struckOutSegments: struckSegments,
          ambiguousCandidates: ambig,
          symbolicStatus: subAudit?.symbolicPrecheck?.effectiveMatchStatus ?? "skipped",
          symbolicReason: subAudit?.symbolicPrecheck?.effectiveReason ?? "",
          inferredBlindStatus: ngStatus,
          inferredBlindScore: ngScore,
          cropFile: cropRel,
          hasDisagreement: sqDisagree,
          disagreementNote: notes.join("；")
        });

        const defaultStatus: "correct" | "incorrect" | "missing" =
          ngStatus === "correct" || ngStatus === "incorrect" || ngStatus === "missing"
            ? ngStatus
            : legacyStatus === "correct" || legacyStatus === "incorrect" || legacyStatus === "missing"
              ? legacyStatus
              : "incorrect";

        suggestedSubquestions.push({
          subquestionId: sq.id,
          actualStudentText: ngAns || legacyAnswer || "",
          hasStruckOutInk: struckSegments.length > 0,
          isPriorTrap: legacyStatus === "correct" && ngStatus === "incorrect",
          expectedStatus: defaultStatus,
          awardedScore: ngScore,
          maxScore: sq.maxScore
        });
      }

      const bucket: ScreeningBucket =
        severityScore > 0 ? "contested_priority" : "consensus_fast";

      completed += 1;
      if (completed % 5 === 0 || completed === candidates.length) {
        console.log(`[EvolutionMiner] 已完成完整双视野判分筛查: ${completed}/${candidates.length}`);
      }

      const prevTruth = existingTruthMap.get(cand.sampleId) ?? null;

      return {
        sampleId: cand.sampleId,
        source: cand.source,
        split: "unassigned",
        questionType: cand.rubric.questionType ?? "large",
        templateId: cand.templateId,
        templateTitle: cand.templateTitle,
        questionText: cand.questionText,
        referenceText: cand.referenceText,
        questionImageRelPaths: loadedQ.map((q) => q.relPath),
        referenceImageRelPaths: loadedR.map((r) => r.relPath),
        rubric: cand.rubric,
        imageRelPath: path.posix.join("images", "local", copiedFileName),
        anchorMapRelPath: anchorRelPath,
        imageMimeType: cand.imageMimeType,
        imageSha256: cand.imageSha256,
        screening: {
          bucket,
          severityScore,
          disagreementReasons: [...new Set(disagreementReasons)],
          legacyTotalScore: Number(cand.legacyResult?.score ?? 0),
          legacyMaxScore: Number(cand.legacyResult?.maxScore ?? cand.rubric.totalScore),
          legacyStatus: String(cand.legacyResult?.status ?? "completed"),
          probeModel: teacherModel,
          subquestions: sqSummaries
        },
        suggestedTruth: {
          totalScore: ngResult.score,
          maxScore: cand.rubric.totalScore,
          subquestions: suggestedSubquestions
        },
        groundTruth: prevTruth
      };
    }
  );

  const localSamples = rawLocalSamples.filter((s): s is EvolutionSample => s !== null);
  localSamples.sort((a, b) => {
    if (a.screening.bucket !== b.screening.bucket) {
      return a.screening.bucket === "contested_priority" ? -1 : 1;
    }
    return b.screening.severityScore - a.screening.severityScore;
  });

  const externalSamples = opts.externalLimit > 0 ? await importExternalFormulaTraps(opts.externalLimit) : [];
  const allSamples = [...localSamples, ...externalSamples];

  const manifest: EvolutionDatasetManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    samples: allSamples
  };

  await writeFile(manifestOutPath, JSON.stringify(manifest, null, 2), "utf8");

  const contestedCount = localSamples.filter((s) => s.screening.bucket === "contested_priority").length;
  const consensusCount = localSamples.filter((s) => s.screening.bucket === "consensus_fast").length;
  console.log(
    `\n[EvolutionMiner] 完整双视野对账筛矿完成！总计 ${allSamples.length} 条样本写入 ${manifestOutPath}：\n` +
      `  🔥 真分歧必审物理卷 (contested_priority): ${contestedCount} 份\n` +
      `  ✅ 双引擎一致快审卷 (consensus_fast):     ${consensusCount} 份\n` +
      `  🧪 外部精标防脑补陷阱集 (external_gold):  ${externalSamples.length} 份`
  );
}

main().catch((err) => {
  console.error("[EvolutionMiner] 失败:", err);
  process.exit(1);
});
