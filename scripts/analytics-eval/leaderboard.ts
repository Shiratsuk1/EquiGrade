import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

interface SummaryCard {
  sliceId: string;
  suite: string;
  adversarialType?: string;
  systemId: string;
  ablationTag?: string;
  composite: number;
  dimensions: {
    d1_grounding: number;
    d2_cognitiveDepth: number;
    d3_antiFluffDensity: number;
    d4_teacherActionability: number;
    d5_stability: number | null;
  };
  totalPenaltyPoints: number;
  adversarialVerdict?: {
    scenario: string;
    passed: boolean;
    score: number;
    reasons: string[];
  };
}

interface SummaryFile {
  scorecards: SummaryCard[];
  stabilityReport?: { d5StabilityScore: number } | null;
  stabilityReports?: Array<{ sliceIdA: string; sliceIdB: string; d5StabilityScore: number }>;
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
}

function classifyDelta(baseVal: number, compVal: number): string {
  if (baseVal <= 0) return "N/A";
  const rel = ((compVal - baseVal) / baseVal) * 100;
  const absRel = Math.abs(rel);
  const sign = rel >= 0 ? "+" : "";
  const dir = rel >= 0 ? "提升" : "下降";
  const tier = absRel < 3.0
    ? "微小差异/基本相当"
    : absRel < 10.0
      ? `小幅${dir}/轻微差异`
      : absRel < 25.0
        ? `明显${dir}/较显著差异`
        : `大幅${dir}/显著跨档`;
  return `${sign}${rel.toFixed(1)}%（${tier}）`;
}

async function main() {
  const args = process.argv.slice(2);
  let outPath = "";
  const summaryPaths: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) {
      outPath = args[i + 1]!;
      i += 1;
    } else {
      summaryPaths.push(args[i]!);
    }
  }
  if (summaryPaths.length === 0) {
    throw new Error("Usage: tsx scripts/analytics-eval/leaderboard.ts <summary1.json> [summary2.json ...] [--out <board.md>]");
  }

  const bySystem = new Map<string, { cards: SummaryCard[]; d5Scores: number[] }>();
  for (const p of summaryPaths) {
    const parsed = JSON.parse(await readFile(path.resolve(p), "utf8")) as SummaryFile;
    for (const c of parsed.scorecards ?? []) {
      const key = c.ablationTag ? `${c.systemId} [${c.ablationTag}]` : c.systemId;
      const entry = bySystem.get(key) ?? { cards: [], d5Scores: [] };
      entry.cards.push(c);
      bySystem.set(key, entry);
    }
    const d5s: number[] = [];
    if (parsed.stabilityReport) d5s.push(parsed.stabilityReport.d5StabilityScore);
    for (const r of parsed.stabilityReports ?? []) d5s.push(r.d5StabilityScore);
    if (d5s.length > 0 && parsed.scorecards?.length) {
      const first = parsed.scorecards[0]!;
      const key = first.ablationTag ? `${first.systemId} [${first.ablationTag}]` : first.systemId;
      const entry = bySystem.get(key);
      if (entry) entry.d5Scores.push(...d5s);
    }
  }

  const lines: string[] = [];
  lines.push("# 学情诊断多架构盲评总排行榜（Leaderboard）");
  lines.push("");
  lines.push("| 系统 / 变体 | 主基准均分 | D1 忠实度 | D2 认知深度 | D3 反套话 | D4 可执行性 | D5 稳定性 | 均扣分 | 对抗通过率 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");

  const rows: Array<{
    sys: string;
    mainAvg: number;
    d1: number;
    d2: number;
    d3: number;
    d4: number;
    d5: string;
    pen: number;
    advPass: string;
  }> = [];

  for (const [sys, { cards, d5Scores }] of bySystem.entries()) {
    const mainCards = cards.filter((c) => c.suite === "benchmark_main");
    const advCards = cards.filter((c) => c.suite === "adversarial");
    const useCards = mainCards.length > 0 ? mainCards : cards;
    const advPassed = advCards.filter((c) => c.adversarialVerdict?.passed).length;
    rows.push({
      sys,
      mainAvg: avg(useCards.map((c) => c.composite)),
      d1: avg(useCards.map((c) => c.dimensions.d1_grounding)),
      d2: avg(useCards.map((c) => c.dimensions.d2_cognitiveDepth)),
      d3: avg(useCards.map((c) => c.dimensions.d3_antiFluffDensity)),
      d4: avg(useCards.map((c) => c.dimensions.d4_teacherActionability)),
      d5: d5Scores.length > 0 ? String(avg(d5Scores)) : "—",
      pen: avg(cards.map((c) => c.totalPenaltyPoints)),
      advPass: advCards.length > 0 ? `${advPassed}/${advCards.length} (${Math.round((advPassed / advCards.length) * 100)}%)` : "—"
    });
  }

  rows.sort((a, b) => b.mainAvg - a.mainAvg);
  for (const r of rows) {
    lines.push(`| ${r.sys} | **${r.mainAvg}** | ${r.d1} | ${r.d2} | ${r.d3} | ${r.d4} | ${r.d5} | -${r.pen} | ${r.advPass} |`);
  }

  // Delta vs Baseline if baseline exists
  const baseRow = rows.find((r) => /baseline-cached-deepseek|baseline-live/i.test(r.sys));
  if (baseRow && rows.length > 1) {
    lines.push("");
    lines.push("## 相对基线定量增幅分析");
    lines.push("");
    lines.push(`基准参照：\`${baseRow.sys}\`（综合均分 ${baseRow.mainAvg}）`);
    lines.push("");
    for (const r of rows) {
      if (r.sys === baseRow.sys) continue;
      const delta = Number((r.mainAvg - baseRow.mainAvg).toFixed(2));
      lines.push(`- **${r.sys}**：${r.mainAvg} vs ${baseRow.mainAvg}（Δ = ${delta >= 0 ? "+" : ""}${delta}，${classifyDelta(baseRow.mainAvg, r.mainAvg)}）`);
    }
  }

  const md = lines.join("\n") + "\n";
  if (outPath) {
    await writeFile(path.resolve(outPath), md, "utf8");
  }
  console.log(md);
}

main().catch((err) => {
  console.error("[leaderboard] Failed:", err);
  process.exit(1);
});
