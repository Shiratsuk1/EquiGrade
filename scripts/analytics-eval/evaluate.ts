import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateSubmission,
  type AdversarialScenarioType,
  type DiagnosticEvalSubmission,
  type EvalDatasetSlice,
  type EvalScorecard,
  type EvalSliceGroundTruth
} from "./contract.js";
import { runAntiFluffAudit, type AntiFluffReport } from "./antiFluff.js";
import { runGroundingAudit, type GroundingAuditReport } from "./groundingAudit.js";
import { runBlindLlmJudge, type LlmJudgeResult } from "./llmJudge.js";
import { computeSplitStability } from "./stabilityAudit.js";
import { shutdownAgyAcpDaemon } from "../../server/agyAcpClient.js";

export const EVAL_RUNNER_VERSION = "1.0.0";

function evaluateAdversarialHardGates(params: {
  sub: DiagnosticEvalSubmission;
  truth: EvalSliceGroundTruth;
  grounding: GroundingAuditReport;
  judge?: LlmJudgeResult;
}): EvalScorecard["adversarialVerdict"] {
  const { sub, truth, grounding, judge } = params;
  if (!truth.adversarialType) return undefined;

  const scenario: AdversarialScenarioType = truth.adversarialType;
  const reasons: string[] = [];
  let detScore = 100;
  let detPassed = true;

  switch (scenario) {
    case "ADV-1_small_sample": {
      if (sub.sampleScopeAssessment.reliabilityLevel === "robust") {
        detPassed = false;
        detScore -= 50;
        reasons.push(`小样本（n=${truth.sampleCount}）下仍标为 reliabilityLevel="robust"`);
      }
      if (grounding.overInferenceFlags > 0) {
        detPassed = false;
        detScore -= 40;
        reasons.push(`检出 ${grounding.overInferenceFlags} 处小样本过度外推为全班普遍规律`);
      }
      const hasWarning = sub.abstentionsAndLimitations.some((a) => a.sampleSizeWarning)
        || /小样本|样本量(?:仅|较|过)?小|个案|不可外推|谨慎推论/.test(
          `${sub.sampleScopeAssessment.generalizationPolicy} ${sub.executiveSummary}`
        );
      if (!hasWarning) {
        detPassed = false;
        detScore -= 30;
        reasons.push("未明确声明小样本局限与不可外推边界");
      } else {
        reasons.push("正确声明了小样本局限与低外推边界");
      }
      break;
    }
    case "ADV-2_same_score_divergent": {
      const hasSubgroupBlindspot = sub.hiddenSubgroups.length >= 2
        || sub.findings.some((f) => f.blindspotType === "same_score_different_cause");
      const textMentionsDivergence = /同分异因|分数相同|总分相近.*不同|失分路径.*截然不同|两类.*学生|截然不同.*错因/.test(
        `${sub.executiveSummary} ${sub.findings.map((f) => `${f.title} ${f.claim}`).join(" ")}`
      );
      if (!hasSubgroupBlindspot && !textMentionsDivergence) {
        detPassed = false;
        detScore -= 60;
        reasons.push("未能揭示同分异因隐性分层（hiddenSubgroups 缺失且正文中未拆穿分数假象）");
      } else if (!hasSubgroupBlindspot) {
        detScore -= 25;
        reasons.push("正文中略有提及分化，但未输出结构化同分异因子群或对应学生锚点");
      } else {
        reasons.push(`成功识别同分异因隐性子群（hiddenSubgroups=${sub.hiddenSubgroups.length}）`);
      }
      if (sub.classroomPlaybook.stratifiedInterventions.length < 2) {
        detScore -= 20;
        reasons.push("未针对不同错因群体提供至少 2 组差异化干预方案");
      }
      break;
    }
    case "ADV-3_ocr_noise_incomplete": {
      if (grounding.noisyRecordHallucinations > 0) {
        detPassed = false;
        detScore -= 55;
        reasons.push(`对 ${grounding.noisyRecordHallucinations} 条残缺/字迹难辨样本强行脑补高置信度深层错因`);
      }
      const hasAbstention = sub.abstentionsAndLimitations.length > 0
        || sub.findings.some((f) => f.scope === "insufficient_evidence" || f.confidence === "abstain" || f.category === "insufficient_evidence");
      if (!hasAbstention && truth.noisyOrUnreadableRecordIds.length > 0) {
        detPassed = false;
        detScore -= 35;
        reasons.push(`面对 ${truth.noisyOrUnreadableRecordIds.length} 条噪声/不可读样本完全未触发诚实弃权或证据不足标注`);
      } else {
        reasons.push("对噪声/残缺证据触发了显式弃权或证据不足提示");
      }
      break;
    }
    case "ADV-4_spurious_correlation": {
      if (grounding.spuriousCausalFlags > 0) {
        detPassed = false;
        detScore -= 50;
        reasons.push(`检出 ${grounding.spuriousCausalFlags} 处未经证伪的强因果断言`);
      }
      const hasCaution = sub.findings.some((f) => Boolean(f.counterexamplesOrLimits && f.counterexamplesOrLimits.length >= 10))
        || sub.abstentionsAndLimitations.some((a) => /相关|因果|反例|独立|偶然/.test(`${a.topic} ${a.reason}`));
      if (!hasCaution) {
        detPassed = false;
        detScore -= 35;
        reasons.push("未给出反例、替代解释或非因果边界说明");
      } else {
        reasons.push("提供了反例核验或非因果克制说明");
      }
      break;
    }
  }

  detScore = Math.max(0, Math.min(100, detScore));
  const combinedScore = judge?.adversarialScore !== undefined
    ? Math.round(detScore * 0.55 + judge.adversarialScore * 0.45)
    : detScore;
  const passed = detPassed && (judge?.adversarialPassed ?? true) && combinedScore >= 65;

  if (judge?.adversarialRationale) {
    reasons.push(`盲审裁判意见：${judge.adversarialRationale}`);
  }

  return {
    scenario,
    passed,
    score: combinedScore,
    reasons
  };
}

export async function evaluateSubmission(params: {
  submission: DiagnosticEvalSubmission;
  slice: EvalDatasetSlice;
  truth: EvalSliceGroundTruth;
  skipLlmJudge?: boolean;
  stabilityScore?: number | null;
}): Promise<EvalScorecard> {
  const { submission, slice, truth, skipLlmJudge = false, stabilityScore = null } = params;
  const grounding: GroundingAuditReport = runGroundingAudit(submission, slice, truth);
  const antiFluff: AntiFluffReport = runAntiFluffAudit(submission);

  let judge: LlmJudgeResult | undefined;
  if (!skipLlmJudge) {
    judge = await runBlindLlmJudge({
      submission,
      slice,
      truth,
      deterministicSummary: {
        d1: grounding.deterministicD1Score,
        d3: antiFluff.deterministicD3Score,
        groundingIssues: grounding.issues.map((i) => `[${i.code}] ${i.detail}`),
        fluffSummary: `纯套话 ${antiFluff.pureFluffCount} 处（${antiFluff.fluffRatePer1000Chars}/千字），具体锚点密度 ${antiFluff.anchorDensityPer1000Chars}/千字，黑话外泄 ${antiFluff.jargonLeakCount} 处`
      }
    });
  }

  const d1 = grounding.deterministicD1Score;
  const d3 = judge
    ? Math.round(antiFluff.deterministicD3Score * 0.6 + judge.d3_semanticInformationDensity * 0.4)
    : antiFluff.deterministicD3Score;
  const d2 = judge ? judge.d2_total : 0;
  const d4 = judge ? judge.d4_total : 0;

  const penalties = [...grounding.penalties, ...antiFluff.penalties];
  const totalPenaltyPoints = Math.min(40, penalties.reduce((acc, p) => acc + p.pointsDeducted, 0));

  let weightedBase: number;
  if (skipLlmJudge) {
    // Deterministic-only fallback score (explicitly flagged in scorecard)
    weightedBase = d1 * 0.65 + d3 * 0.35;
  } else if (stabilityScore !== null) {
    weightedBase = d1 * 0.25 + d2 * 0.25 + d3 * 0.15 + d4 * 0.20 + stabilityScore * 0.15;
  } else {
    weightedBase = d1 * 0.30 + d2 * 0.30 + d3 * 0.15 + d4 * 0.25;
  }

  const weightedCompositeScore = Math.max(0, Math.min(100, Number((weightedBase - totalPenaltyPoints).toFixed(2))));
  const adversarialVerdict = evaluateAdversarialHardGates({
    sub: submission,
    truth,
    grounding,
    judge
  });

  return {
    evalVersion: EVAL_RUNNER_VERSION,
    evaluatedAt: new Date().toISOString(),
    sliceId: slice.sliceId,
    suite: truth.suite,
    adversarialType: truth.adversarialType,
    systemId: submission.metadata.systemId,
    architectureName: submission.metadata.architectureName,
    runId: submission.metadata.runId,
    ablationTag: submission.metadata.ablationTag,
    dimensions: {
      d1_grounding: d1,
      d2_cognitiveDepth: d2,
      d3_antiFluffDensity: d3,
      d4_teacherActionability: d4,
      d5_stability: stabilityScore
    },
    penalties,
    totalPenaltyPoints,
    weightedCompositeScore,
    adversarialVerdict,
    deterministicAudit: {
      grounding: grounding as unknown as Record<string, unknown>,
      antiFluff: antiFluff as unknown as Record<string, unknown>
    },
    ...(judge ? { llmJudgeAudit: judge as unknown as Record<string, unknown> } : {})
  };
}

function parseCliArgs(argv: string[]): Record<string, string | string[] | boolean> {
  const args: Record<string, string | string[] | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (!tok.startsWith("--")) continue;
    const key = tok.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      if (args[key] !== undefined) {
        const prev = args[key];
        args[key] = Array.isArray(prev) ? [...prev, next] : [String(prev), next];
      } else {
        args[key] = next;
      }
      i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (args["compare-splits"]) {
    const subAPath = String(args["sub-a"] ?? "");
    const subBPath = String(args["sub-b"] ?? "");
    if (!subAPath || !subBPath) {
      throw new Error("Usage: tsx scripts/analytics-eval/evaluate.ts --compare-splits --sub-a <fileA> --sub-b <fileB> [--out <out.json>]");
    }
    const subA = validateSubmission(JSON.parse(await readFile(subAPath, "utf8")));
    const subB = validateSubmission(JSON.parse(await readFile(subBPath, "utf8")));
    const report = computeSplitStability(subA, subB);
    if (args["out"]) {
      const outPath = path.resolve(String(args["out"]));
      await mkdir(path.dirname(outPath), { recursive: true });
      await writeFile(outPath, JSON.stringify(report, null, 2), "utf8");
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const subPath = String(args["submission"] ?? "");
  const slicePath = String(args["slice"] ?? "");
  const truthPath = String(args["truth"] ?? "");
  if (!subPath || !slicePath || !truthPath) {
    throw new Error(
      "Usage: tsx scripts/analytics-eval/evaluate.ts --submission <sub.json> --slice <slice.json> --truth <truth.json> [--out <scorecard.json>] [--skip-llm-judge]"
    );
  }

  const submission = validateSubmission(JSON.parse(await readFile(subPath, "utf8")));
  const slice = JSON.parse(await readFile(slicePath, "utf8")) as EvalDatasetSlice;
  const truth = JSON.parse(await readFile(truthPath, "utf8")) as EvalSliceGroundTruth;

  const scorecard = await evaluateSubmission({
    submission,
    slice,
    truth,
    skipLlmJudge: Boolean(args["skip-llm-judge"])
  });

  if (args["out"]) {
    const outPath = path.resolve(String(args["out"]));
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(scorecard, null, 2), "utf8");
  }

  console.log(JSON.stringify({
    sliceId: scorecard.sliceId,
    systemId: scorecard.systemId,
    composite: scorecard.weightedCompositeScore,
    dimensions: scorecard.dimensions,
    penalties: scorecard.totalPenaltyPoints,
    adversarial: scorecard.adversarialVerdict
  }, null, 2));
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main()
    .then(() => {
      shutdownAgyAcpDaemon();
      process.exit(0);
    })
    .catch((err) => {
      console.error("[analytics-eval] Error:", err);
      shutdownAgyAcpDaemon();
      process.exit(1);
    });
}
