import type { DiagnosticEvalSubmission, DiagnosticFinding } from "./contract.js";

export interface StabilityReport {
  runIdA: string;
  runIdB: string;
  sliceIdA: string;
  sliceIdB: string;
  subquestionTargetJaccard: number;
  categorySignatureJaccard: number;
  physicsConceptCosine: number;
  playbookFocusAgreement: number;
  contradictionCount: number;
  d5StabilityScore: number;
  contradictions: string[];
}

function extractPhysicsConcepts(text: string): Map<string, number> {
  const cleaned = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$/g, " ")
    .replace(/[，,。.;；:：()（）[\]{}「」『』""''!?！？\n\r\t]/g, " ");
  const counts = new Map<string, number>();
  // Capture domain-meaningful 2-4 char Chinese terms and LaTeX / physics tokens
  const matches = cleaned.match(/\\[a-z]+|[a-z]+_[a-z0-9]+|[\u4e00-\u9fff]{2,4}/g) ?? [];
  const stopWords = new Set([
    "学生", "同学", "本题", "小问", "得分", "失分", "错误", "正确", "问题", "方法",
    "过程", "步骤", "答案", "结果", "需要", "应该", "可以", "没有", "已经", "通过",
    "进行", "分析", "计算", "课堂", "讲评", "教学", "建议", "样本", "全班", "人数",
    "比例", "部分", "主要", "原因", "导致", "出现", "情况", "方面", "核心", "关键"
  ]);
  for (const m of matches) {
    if (stopWords.has(m)) continue;
    counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  return counts;
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of a.values()) normA += v * v;
  for (const v of b.values()) normB += v * v;
  if (normA === 0 || normB === 0) return 0;
  for (const [k, va] of a.entries()) {
    const vb = b.get(k);
    if (vb) dot += va * vb;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function jaccard(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 && setB.size === 0) return 1;
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 1 : inter / union;
}

function findingSignatures(findings: DiagnosticFinding[]): {
  subqTargets: Set<string>;
  categorySigs: Set<string>;
  stepCategoryMap: Map<string, Set<string>>;
} {
  const subqTargets = new Set<string>();
  const categorySigs = new Set<string>();
  const stepCategoryMap = new Map<string, Set<string>>();

  for (const f of findings) {
    if (f.scope === "insufficient_evidence" || f.confidence === "abstain") continue;
    for (const sq of f.subquestionIds) {
      subqTargets.add(sq);
      categorySigs.add(`${sq}::${f.category}`);
      if (f.scorePointIds.length > 0) {
        for (const pt of f.scorePointIds) {
          const key = `${sq}::${pt}`;
          const set = stepCategoryMap.get(key) ?? new Set<string>();
          set.add(f.category);
          stepCategoryMap.set(key, set);
        }
      } else {
        const key = `${sq}::*`;
        const set = stepCategoryMap.get(key) ?? new Set<string>();
        set.add(f.category);
        stepCategoryMap.set(key, set);
      }
    }
  }
  return { subqTargets, categorySigs, stepCategoryMap };
}

export function computeSplitStability(
  subA: DiagnosticEvalSubmission,
  subB: DiagnosticEvalSubmission
): StabilityReport {
  const sigA = findingSignatures(subA.findings);
  const sigB = findingSignatures(subB.findings);

  const subquestionTargetJaccard = jaccard(sigA.subqTargets, sigB.subqTargets);
  const categorySignatureJaccard = jaccard(sigA.categorySigs, sigB.categorySigs);

  const textA = [
    subA.executiveSummary,
    ...subA.findings.map((f) => `${f.title} ${f.claim} ${f.mechanismAnalysis}`)
  ].join(" ");
  const textB = [
    subB.executiveSummary,
    ...subB.findings.map((f) => `${f.title} ${f.claim} ${f.mechanismAnalysis}`)
  ].join(" ");
  const physicsConceptCosine = cosineSimilarity(
    extractPhysicsConcepts(textA),
    extractPhysicsConcepts(textB)
  );

  // Compare classroom playbook opening & critical lecture focus
  const playA = [
    subA.classroomPlaybook.openingEntryPoint,
    ...subA.classroomPlaybook.lectureSteps.filter((s) => s.priority === "critical").map((s) => `${s.title} ${s.boardAction}`)
  ].join(" ");
  const playB = [
    subB.classroomPlaybook.openingEntryPoint,
    ...subB.classroomPlaybook.lectureSteps.filter((s) => s.priority === "critical").map((s) => `${s.title} ${s.boardAction}`)
  ].join(" ");
  const playbookFocusAgreement = cosineSimilarity(
    extractPhysicsConcepts(playA),
    extractPhysicsConcepts(playB)
  );

  // Detect direct surface-vs-deep contradictions on the same step
  const contradictions: string[] = [];
  for (const [key, catsA] of sigA.stepCategoryMap.entries()) {
    const catsB = sigB.stepCategoryMap.get(key);
    if (!catsB) continue;
    const aSurfaceOnly = catsA.has("surface_execution") && !catsA.has("deep_cognitive") && !catsA.has("mixed");
    const bDeepOnly = catsB.has("deep_cognitive") && !catsB.has("surface_execution") && !catsB.has("mixed");
    const aDeepOnly = catsA.has("deep_cognitive") && !catsA.has("surface_execution") && !catsA.has("mixed");
    const bSurfaceOnly = catsB.has("surface_execution") && !catsB.has("deep_cognitive") && !catsB.has("mixed");
    if ((aSurfaceOnly && bDeepOnly) || (aDeepOnly && bSurfaceOnly)) {
      contradictions.push(`步骤 ${key} 在折半子集上归因矛盾（一边判纯表面失误，另一边判纯深层缺陷）`);
    }
  }

  let score =
    subquestionTargetJaccard * 25 +
    categorySignatureJaccard * 25 +
    physicsConceptCosine * 30 +
    playbookFocusAgreement * 20 -
    contradictions.length * 10;

  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    runIdA: subA.metadata.runId,
    runIdB: subB.metadata.runId,
    sliceIdA: subA.metadata.datasetSliceId,
    sliceIdB: subB.metadata.datasetSliceId,
    subquestionTargetJaccard: Number(subquestionTargetJaccard.toFixed(3)),
    categorySignatureJaccard: Number(categorySignatureJaccard.toFixed(3)),
    physicsConceptCosine: Number(physicsConceptCosine.toFixed(3)),
    playbookFocusAgreement: Number(playbookFocusAgreement.toFixed(3)),
    contradictionCount: contradictions.length,
    d5StabilityScore: score,
    contradictions
  };
}
