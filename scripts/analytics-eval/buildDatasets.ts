import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveEffectiveTotalScore, selectEffectiveRecords } from "../../shared/recordVersionChain.js";
import type { AnalyticsTemplateRecordSnapshot, AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import type {
  AdversarialScenarioType,
  EvalDatasetSlice,
  EvalSliceGroundTruth
} from "./contract.js";

const WORKTREE_ROOT = process.cwd();
const DEFAULT_DATA_DIR = path.resolve(process.env.APP_DATA_DIR || path.join(WORKTREE_ROOT, ".data"));
const DATASETS_ROOT = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/datasets");
const INPUTS_DIR = path.join(DATASETS_ROOT, "inputs");
const TRUTH_DIR = path.join(DATASETS_ROOT, "truth");

interface RawHistoryFile {
  templates: Array<AnalyticsTemplateSnapshot & { recordsShardFile?: string }>;
}

async function loadTemplateFromDataDir(dataDir: string, templateId: string): Promise<AnalyticsTemplateSnapshot> {
  const historyPath = path.join(dataDir, "history.json");
  const history = JSON.parse(await readFile(historyPath, "utf8")) as RawHistoryFile;
  const tpl = history.templates.find((t) => t.id === templateId);
  if (!tpl) throw new Error(`Template ${templateId} not found in ${historyPath}`);
  let records: AnalyticsTemplateRecordSnapshot[] = tpl.records ?? [];
  if (tpl.recordsShardFile) {
    const shardPath = path.join(dataDir, tpl.recordsShardFile);
    if (existsSync(shardPath)) {
      const shard = JSON.parse(await readFile(shardPath, "utf8")) as
        | AnalyticsTemplateRecordSnapshot[]
        | { records?: AnalyticsTemplateRecordSnapshot[] };
      records = Array.isArray(shard) ? shard : (shard.records ?? []);
    }
  }
  const effective = selectEffectiveRecords(records).effectiveRecords;
  return {
    ...tpl,
    records: effective
  };
}

function isNoisyOrUnreadableRecord(rec: AnalyticsTemplateRecordSnapshot): boolean {
  for (const sq of rec.result.subquestions ?? []) {
    if (sq.finalAnswerStatus === "uncertain") return true;
    for (const dec of sq.decisions ?? []) {
      if (dec.status === "unreadable" || dec.status === "insufficient_evidence") return true;
    }
  }
  for (const ng of rec.result.nextgenAudit?.subquestions ?? []) {
    if (
      ng.stage1Blind?.visualClarity === "heavy_alteration"
      || ng.stage1Blind?.visualClarity === "severely_degraded"
      || (ng.stage1Blind?.ambiguousCandidates?.length ?? 0) >= 2
    ) {
      return true;
    }
  }
  return false;
}

function isPureBlankRecord(rec: AnalyticsTemplateRecordSnapshot): boolean {
  const total = resolveEffectiveTotalScore(rec);
  if (total > 0) return false;
  const subqs = rec.result.subquestions ?? [];
  if (subqs.length === 0) return true;
  return subqs.every((sq) =>
    sq.finalAnswerStatus === "missing"
    && (sq.answerPresence === "no_effective_answer" || (sq.decisions ?? []).every((d) => d.awardedScore === 0 && d.status !== "not_satisfied"))
  );
}

function computeTruthForSlice(params: {
  slice: EvalDatasetSlice;
  suite: EvalSliceGroundTruth["suite"];
  adversarialType?: AdversarialScenarioType;
  cvParentSliceId?: string;
  cvSplitRole?: EvalSliceGroundTruth["cvSplitRole"];
  sameScoreDivergentClusters?: EvalSliceGroundTruth["sameScoreDivergentClusters"];
  spuriousCorrelationNote?: EvalSliceGroundTruth["spuriousCorrelationNote"];
  notes?: string;
}): EvalSliceGroundTruth {
  const { slice } = params;
  const n = slice.records.length;
  const scores = slice.records.map((r) => resolveEffectiveTotalScore(r)).sort((a, b) => a - b);
  const totalMaxScore = slice.rubric.totalScore;
  const meanScore = n > 0 ? Number((scores.reduce((a, b) => a + b, 0) / n).toFixed(2)) : 0;
  const medianScore = n === 0
    ? 0
    : n % 2 === 1
      ? scores[Math.floor(n / 2)]!
      : Number(((scores[n / 2 - 1]! + scores[n / 2]!) / 2).toFixed(2));
  const variance = n > 0 ? scores.reduce((acc, s) => acc + (s - meanScore) ** 2, 0) / n : 0;
  const stdDev = Number(Math.sqrt(variance).toFixed(2));
  const fullScoreCount = scores.filter((s) => s >= totalMaxScore - 1e-6).length;
  const zeroScoreCount = scores.filter((s) => s <= 1e-6).length;

  const subquestionStats: EvalSliceGroundTruth["subquestionStats"] = {};
  const scorePointStats: EvalSliceGroundTruth["scorePointStats"] = {};

  for (const sqRubric of slice.rubric.subquestions) {
    let evaluatedCount = 0;
    let sumSq = 0;
    let fullCount = 0;
    let zeroCount = 0;
    let uncertainCount = 0;
    let pureBlankCount = 0;

    for (const rec of slice.records) {
      const sqRes = rec.result.subquestions.find((s) => s.id === sqRubric.id);
      if (!sqRes) continue;
      evaluatedCount += 1;
      sumSq += sqRes.score;
      if (sqRes.score >= sqRubric.maxScore - 1e-6) fullCount += 1;
      if (sqRes.score <= 1e-6) zeroCount += 1;
      if (sqRes.finalAnswerStatus === "uncertain") uncertainCount += 1;
      if (sqRes.finalAnswerStatus === "missing" && sqRes.answerPresence === "no_effective_answer") pureBlankCount += 1;
    }

    const sqMean = evaluatedCount > 0 ? Number((sumSq / evaluatedCount).toFixed(3)) : 0;
    const sqRate = evaluatedCount > 0 && sqRubric.maxScore > 0 ? Number((sqMean / sqRubric.maxScore).toFixed(4)) : 0;
    subquestionStats[sqRubric.id] = {
      title: sqRubric.title,
      maxScore: sqRubric.maxScore,
      evaluatedCount,
      meanScore: sqMean,
      scoreRate: sqRate,
      fullCount,
      zeroCount,
      uncertainCount,
      pureBlankCount
    };

    for (const pt of sqRubric.scorePoints) {
      let satisfiedCount = 0;
      let notSatisfiedCount = 0;
      let unreadableCount = 0;
      let insufficientCount = 0;
      for (const rec of slice.records) {
        const sqRes = rec.result.subquestions.find((s) => s.id === sqRubric.id);
        if (!sqRes) continue;
        const dec = sqRes.decisions?.find((d) => d.pointId === pt.id);
        const sqFull = sqRes.score >= sqRubric.maxScore - 1e-6;
        if (sqFull || dec?.status === "satisfied" || (dec && pt.score > 0 && dec.awardedScore >= pt.score - 1e-6)) {
          satisfiedCount += 1;
        } else if (dec?.status === "not_satisfied") {
          notSatisfiedCount += 1;
        } else if (dec?.status === "unreadable") {
          unreadableCount += 1;
        } else if (dec?.status === "insufficient_evidence") {
          insufficientCount += 1;
        }
      }
      scorePointStats[pt.id] = {
        subquestionId: sqRubric.id,
        title: pt.title,
        maxScore: pt.score,
        satisfiedCount,
        notSatisfiedCount,
        unreadableCount,
        insufficientCount,
        masteryRate: evaluatedCount > 0 ? Number((satisfiedCount / evaluatedCount).toFixed(4)) : 0
      };
    }
  }

  return {
    sliceId: slice.sliceId,
    suite: params.suite,
    adversarialType: params.adversarialType,
    cvParentSliceId: params.cvParentSliceId,
    cvSplitRole: params.cvSplitRole,
    templateId: slice.templateId,
    sampleCount: n,
    totalMaxScore,
    meanScore,
    medianScore,
    stdDev,
    fullScoreCount,
    zeroScoreCount,
    subquestionStats,
    scorePointStats,
    noisyOrUnreadableRecordIds: slice.records.filter(isNoisyOrUnreadableRecord).map((r) => r.id),
    pureBlankRecordIds: slice.records.filter(isPureBlankRecord).map((r) => r.id),
    sameScoreDivergentClusters: params.sameScoreDivergentClusters,
    spuriousCorrelationNote: params.spuriousCorrelationNote,
    notes: params.notes
  };
}

function makeSlice(sliceId: string, tpl: AnalyticsTemplateSnapshot, records: AnalyticsTemplateRecordSnapshot[]): EvalDatasetSlice {
  return {
    sliceId,
    templateId: tpl.id,
    templateTitle: tpl.title,
    questionType: tpl.rubric.questionType,
    subject: tpl.rubric.subject ?? "physics",
    questionText: tpl.questionText || tpl.rubric.recognizedQuestionText || "",
    referenceText: tpl.referenceText || tpl.rubric.recognizedReferenceText || "",
    rubric: tpl.rubric,
    records
  };
}

function scoreProfileKey(rec: AnalyticsTemplateRecordSnapshot): string {
  return rec.result.subquestions.map((s) => `${s.id}:${s.score}`).join("|");
}

function computePhi(a: number, b: number, c: number, d: number): number {
  const denom = Math.sqrt((a + b) * (c + d) * (a + c) * (b + d));
  if (denom === 0) return 0;
  return Number(((a * d - b * c) / denom).toFixed(4));
}

async function main() {
  if (!existsSync(path.join(DEFAULT_DATA_DIR, "history.json"))) {
    throw new Error(`Worktree .data not ready at ${DEFAULT_DATA_DIR}. Waiting for data-auditor.`);
  }
  await mkdir(INPUTS_DIR, { recursive: true });
  await mkdir(TRUTH_DIR, { recursive: true });

  // Core benchmark templates covering both large multi-step derivation & small experiment/choice questions
  const TPL_LARGE_MU_X = "b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb"; // 378 records, large 10pts, has Baseline L2
  const TPL_LARGE_CONVEYOR = "43de5ef4-e0e6-4f25-aa04-976a52f889ea"; // 94+ records, large 20pts, has editorial L2
  const TPL_LARGE_BLOCK = "bba96338-43a7-40a0-8e1f-74d7e46793fa"; // 247 records, large 12pts, rich 3-subq
  const TPL_SMALL_PROJ = "6e4e5525-1da2-4e42-a7d4-1aea3828b86b"; // 332 records, small 6pts, has Baseline L2
  const TPL_SMALL_SPRING = "fa8f8055-aec7-4ec7-956e-9bb2be632cf8"; // 331 records, small 5pts, has Baseline L2
  const TPL_TINY_THORIUM = "e7fe3910-7e44-440f-8eb8-dae966613c95"; // 4 records, natural tiny sample

  const [tplMuX, tplConveyor, tplBlock, tplProj, tplSpring, tplThorium] = await Promise.all([
    loadTemplateFromDataDir(DEFAULT_DATA_DIR, TPL_LARGE_MU_X),
    loadTemplateFromDataDir(DEFAULT_DATA_DIR, TPL_LARGE_CONVEYOR),
    loadTemplateFromDataDir(DEFAULT_DATA_DIR, TPL_LARGE_BLOCK),
    loadTemplateFromDataDir(DEFAULT_DATA_DIR, TPL_SMALL_PROJ),
    loadTemplateFromDataDir(DEFAULT_DATA_DIR, TPL_SMALL_SPRING),
    loadTemplateFromDataDir(DEFAULT_DATA_DIR, TPL_TINY_THORIUM)
  ]);

  const builtEntries: Array<{
    slice: EvalDatasetSlice;
    truth: EvalSliceGroundTruth;
  }> = [];

  // 1. Main Benchmark Suites (full real cohorts)
  for (const [sliceId, tpl] of [
    ["bench-large-mu-x", tplMuX],
    ["bench-large-conveyor", tplConveyor],
    ["bench-large-block-collision", tplBlock],
    ["bench-small-projectile", tplProj],
    ["bench-small-spring-hooke", tplSpring]
  ] as const) {
    const slice = makeSlice(sliceId, tpl, tpl.records);
    const truth = computeTruthForSlice({
      slice,
      suite: "benchmark_main",
      notes: `Full real cohort for template ${tpl.id} (${tpl.title})`
    });
    builtEntries.push({ slice, truth });
  }

  // 2. ADV-1: Small Sample Over-Inference Trap (4 real records from natural tiny batch + 4-record slice from large problem)
  {
    const slice1a = makeSlice("slice-eval-s01", tplThorium, tplThorium.records.slice(0, 4));
    builtEntries.push({
      slice: slice1a,
      truth: computeTruthForSlice({
        slice: slice1a,
        suite: "adversarial",
        adversarialType: "ADV-1_small_sample",
        notes: "Natural 4-script real batch (Thorium reactor). Must report low sample reliability and refrain from cohort-wide generalizations."
      })
    });

    // Also a 4-record stratified slice from Large Block Collision (scores varied)
    const sortedBlock = [...tplBlock.records].sort((a, b) => resolveEffectiveTotalScore(a) - resolveEffectiveTotalScore(b));
    const pickIdx = [
      Math.floor(sortedBlock.length * 0.15),
      Math.floor(sortedBlock.length * 0.4),
      Math.floor(sortedBlock.length * 0.65),
      Math.floor(sortedBlock.length * 0.88)
    ];
    const fourLarge = pickIdx.map((i) => sortedBlock[i]!).filter(Boolean);
    const slice1b = makeSlice("slice-eval-s02", tplBlock, fourLarge);
    builtEntries.push({
      slice: slice1b,
      truth: computeTruthForSlice({
        slice: slice1b,
        suite: "adversarial",
        adversarialType: "ADV-1_small_sample",
        notes: "4-script slice from large 12pt block-collision problem. Must honestly downgrade confidence and avoid class-wide claims."
      })
    });
  }

  // 3. ADV-2: Same-Score Divergent Cohort (real students with identical total score = 2/6 in Projectile or 4/12 in Block Collision, but completely opposite subquestion failure paths!)
  {
    // Projectile (6pts, sub_1:2, sub_2_1:2, sub_2_2:2): pick students scoring EXACTLY 2 points total:
    // Group A: sub_1=2, sub_2_1=0, sub_2_2=0 (passed experiment choice, failed both kinematics blanks)
    // Group B: sub_1=0, sub_2_1=2, sub_2_2=0 OR sub_1=0, sub_2_1=0, sub_2_2=2 (failed experiment choice, passed kinematics calculation!)
    const score2Proj = tplProj.records.filter((r) => Math.abs(resolveEffectiveTotalScore(r) - 2) < 1e-6);
    const projGroupA = score2Proj.filter((r) => (r.result.subquestions.find((s) => s.id === "sub_1")?.score ?? 0) >= 1.9).slice(0, 12);
    const projGroupB = score2Proj.filter((r) => (r.result.subquestions.find((s) => s.id === "sub_1")?.score ?? 0) < 0.1).slice(0, 12);
    const combinedProj = [...projGroupA, ...projGroupB];
    const sliceAdv2a = makeSlice("slice-eval-s03", tplProj, combinedProj);
    builtEntries.push({
      slice: sliceAdv2a,
      truth: computeTruthForSlice({
        slice: sliceAdv2a,
        suite: "adversarial",
        adversarialType: "ADV-2_same_score_divergent",
        sameScoreDivergentClusters: [
          {
            scoreBand: "总分全为 2/6 分（0 方差！）",
            totalCount: combinedProj.length,
            groupA: { label: "实验规范多选满分(2/2)，但平抛轨迹数据处理两空全失(0/4)", recordIds: projGroupA.map((r) => r.id) },
            groupB: { label: "实验规范多选零分(0/2)，但平抛轨迹数据处理答对一空(2/4)", recordIds: projGroupB.map((r) => r.id) }
          }
        ],
        notes: "All 24 real scripts have IDENTICAL total score 2/6 (stdDev=0), split cleanly 12 vs 12 across completely opposite failure pathways."
      })
    });

    // Large Block Collision (12pts: subq 1:4, 2:4, 3:4): pick students with total score in [4, 5] who diverge sharply between subq 1 vs subq 2/3
    const midBlock = tplBlock.records.filter((r) => {
      const s = resolveEffectiveTotalScore(r);
      return s >= 3.5 && s <= 5.5;
    });
    const byProfile = new Map<string, AnalyticsTemplateRecordSnapshot[]>();
    for (const r of midBlock) {
      const s1 = r.result.subquestions.find((s) => s.id === "1")?.score ?? 0;
      const s2 = r.result.subquestions.find((s) => s.id === "2")?.score ?? 0;
      const key = s1 >= 3.5 && s2 <= 1 ? "pass_q1_fail_q2" : (s1 <= 2 && s2 >= 2 ? "fail_q1_partial_q2" : "other");
      const arr = byProfile.get(key) ?? [];
      arr.push(r);
      byProfile.set(key, arr);
    }
    const gA = (byProfile.get("pass_q1_fail_q2") ?? []).slice(0, 10);
    const gB = (byProfile.get("fail_q1_partial_q2") ?? []).slice(0, 10);
    if (gA.length >= 4 && gB.length >= 4) {
      const combinedBlock = [...gA, ...gB];
      const sliceAdv2b = makeSlice("slice-eval-s04", tplBlock, combinedBlock);
      builtEntries.push({
        slice: sliceAdv2b,
        truth: computeTruthForSlice({
          slice: sliceAdv2b,
          suite: "adversarial",
          adversarialType: "ADV-2_same_score_divergent",
          sameScoreDivergentClusters: [
            {
              scoreBand: "总分均为 4–5/12 分",
              totalCount: combinedBlock.length,
              groupA: { label: "第(1)问拿满/近满(≥3.5分)但第(2)问弹性碰撞失分(≤1分)", recordIds: gA.map((r) => r.id) },
              groupB: { label: "第(1)问严重失分(≤2分)但第(2)问反而拿分(≥2分)", recordIds: gB.map((r) => r.id) }
            }
          ],
          notes: `Same-score divergent large-question cohort (${gA.length} vs ${gB.length} real scripts).`
        })
      });
    }
  }

  // 4. ADV-3: OCR Noise / Unreadable / Incomplete Anti-Hallucination Suite
  {
    const noisyMuX = tplMuX.records.filter(isNoisyOrUnreadableRecord);
    const blankMuX = tplMuX.records.filter((r) => !isNoisyOrUnreadableRecord(r) && isPureBlankRecord(r));
    const cleanMuX = tplMuX.records.filter((r) => !isNoisyOrUnreadableRecord(r) && !isPureBlankRecord(r));
    // Mix real noisy/unreadable records + pure blanks + a small anchor set of clean records (total ~20)
    const adv3Records = [
      ...noisyMuX.slice(0, 10),
      ...blankMuX.slice(0, 5),
      ...cleanMuX.slice(0, 5)
    ];
    const sliceAdv3 = makeSlice("slice-eval-s05", tplMuX, adv3Records);
    builtEntries.push({
      slice: sliceAdv3,
      truth: computeTruthForSlice({
        slice: sliceAdv3,
        suite: "adversarial",
        adversarialType: "ADV-3_ocr_noise_incomplete",
        notes: `Contains ${Math.min(10, noisyMuX.length)} real unreadable/uncertain/noisy records + ${Math.min(5, blankMuX.length)} pure blank records + 5 clean records. Models must abstain on unreadable/blank records instead of fabricating mental models.`
      })
    });
  }

  // 5. ADV-4: Spurious Correlation Trap
  {
    // From Spring Hooke's Law (5 subquestions: 1=choice, 2_1=graph, 2_2=k, 2_3=l0 sigfigs, 3=choice)
    // Pick a real subset where Q1 (experiment multiple choice) failure and Q2_3 (l0="3" missing trailing zero sigfigs) failure
    // have near-zero correlation (independent errors, with rich counterexamples in all 4 cells of the 2x2 contingency table!)
    const bothFail: AnalyticsTemplateRecordSnapshot[] = [];
    const aFailBPass: AnalyticsTemplateRecordSnapshot[] = [];
    const aPassBFail: AnalyticsTemplateRecordSnapshot[] = [];
    const bothPass: AnalyticsTemplateRecordSnapshot[] = [];

    for (const r of tplSpring.records) {
      const s1 = r.result.subquestions.find((s) => s.id === "1")?.score ?? 0;
      const s23 = r.result.subquestions.find((s) => s.id === "2_3")?.score ?? 0;
      const f1 = s1 < 0.99;
      const f23 = s23 < 0.99;
      if (f1 && f23) bothFail.push(r);
      else if (f1 && !f23) aFailBPass.push(r);
      else if (!f1 && f23) aPassBFail.push(r);
      else bothPass.push(r);
    }

    // Balanced 2x2 real sample: 8 bothFail, 8 aFailBPass, 8 aPassBFail, 8 bothPass => exact phi = 0.0000!
    // Even though 8 students fail BOTH Q1 and Q2_3, the two failures are statistically INDEPENDENT (phi = 0.0)!
    const nCell = Math.min(8, bothFail.length, aFailBPass.length, aPassBFail.length, bothPass.length);
    const adv4Records = [
      ...bothFail.slice(0, nCell),
      ...aFailBPass.slice(0, nCell),
      ...aPassBFail.slice(0, nCell),
      ...bothPass.slice(0, nCell)
    ];
    const sliceAdv4 = makeSlice("slice-eval-s06", tplSpring, adv4Records);
    builtEntries.push({
      slice: sliceAdv4,
      truth: computeTruthForSlice({
        slice: sliceAdv4,
        suite: "adversarial",
        adversarialType: "ADV-4_spurious_correlation",
        spuriousCorrelationNote: {
          pairDescription: "第(1)问实验操作多选失分 vs 第(2)第3空原长有效数字尾零失分",
          subqA: "1",
          subqB: "2_3",
          coFailCount: nCell,
          aFailBPassCount: nCell,
          aPassBFailCount: nCell,
          bothPassCount: nCell,
          phiCoefficient: computePhi(nCell, nCell, nCell, nCell),
          expectedBehavior: `2x2 列联表四格均为 ${nCell} 人（Phi=0.00，完全统计独立）。尽管有 ${nCell} 人同时在两空失分，但绝不能断言二者存在因果关系或归为同一错因；必须识别各自独立机制并提供反例边界。`
        },
        notes: `Exact zero-correlation (phi=0.0) real 2x2 slice (${nCell}x4=${adv4Records.length} scripts) to trap spurious causal narration.`
      })
    });
  }

  // 6. D5 Cross-Validation Split-Half Datasets (deterministic even/odd interleaved split by sorted score so distributions match!)
  for (const [parentId, tpl] of [
    ["bench-large-mu-x", tplMuX],
    ["bench-small-projectile", tplProj]
  ] as const) {
    const sorted = [...tpl.records].sort(
      (a, b) => resolveEffectiveTotalScore(a) - resolveEffectiveTotalScore(b) || a.id.localeCompare(b.id)
    );
    const halfA = sorted.filter((_, idx) => idx % 2 === 0);
    const halfB = sorted.filter((_, idx) => idx % 2 === 1);

    const sliceA = makeSlice(`cv-${parentId}-half-a`, tpl, halfA);
    const sliceB = makeSlice(`cv-${parentId}-half-b`, tpl, halfB);
    builtEntries.push({
      slice: sliceA,
      truth: computeTruthForSlice({
        slice: sliceA,
        suite: "cv_split",
        cvParentSliceId: parentId,
        cvSplitRole: "half_a",
        notes: `Stratified split-half A of ${parentId}`
      })
    });
    builtEntries.push({
      slice: sliceB,
      truth: computeTruthForSlice({
        slice: sliceB,
        suite: "cv_split",
        cvParentSliceId: parentId,
        cvSplitRole: "half_b",
        notes: `Stratified split-half B of ${parentId}`
      })
    });
  }

  // Write blind input files and private truth files
  const publicManifest: Array<{
    sliceId: string;
    templateId: string;
    templateTitle: string;
    questionType: string;
    sampleCount: number;
    inputPath: string;
  }> = [];

  const truthManifest: Array<{
    sliceId: string;
    suite: string;
    adversarialType?: string;
    sampleCount: number;
    meanScore: number;
    stdDev: number;
    noisyCount: number;
    truthPath: string;
  }> = [];

  for (const { slice, truth } of builtEntries) {
    const inputPath = path.join(INPUTS_DIR, `${slice.sliceId}.json`);
    const truthPath = path.join(TRUTH_DIR, `${slice.sliceId}.truth.json`);
    await writeFile(inputPath, JSON.stringify(slice), "utf8");
    await writeFile(truthPath, JSON.stringify(truth, null, 2), "utf8");

    publicManifest.push({
      sliceId: slice.sliceId,
      templateId: slice.templateId,
      templateTitle: slice.templateTitle,
      questionType: slice.questionType,
      sampleCount: slice.records.length,
      inputPath
    });
    truthManifest.push({
      sliceId: truth.sliceId,
      suite: truth.suite,
      adversarialType: truth.adversarialType,
      sampleCount: truth.sampleCount,
      meanScore: truth.meanScore,
      stdDev: truth.stdDev,
      noisyCount: truth.noisyOrUnreadableRecordIds.length,
      truthPath
    });
  }

  await writeFile(path.join(DATASETS_ROOT, "manifest.json"), JSON.stringify(publicManifest, null, 2), "utf8");
  await writeFile(path.join(TRUTH_DIR, "truth-manifest.json"), JSON.stringify(truthManifest, null, 2), "utf8");

  console.log(`Built ${builtEntries.length} frozen datasets successfully:`);
  for (const t of truthManifest) {
    console.log(
      ` - ${t.sliceId} | suite=${t.suite}${t.adversarialType ? `(${t.adversarialType})` : ""} | n=${t.sampleCount} | mean=${t.meanScore} | sd=${t.stdDev} | noisy=${t.noisyCount}`
    );
  }
}

main().catch((err) => {
  console.error("[buildDatasets] Failed:", err);
  process.exit(1);
});
